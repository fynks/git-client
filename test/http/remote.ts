// Clone, fetch, push and pull against local remotes.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { suite, test } from "node:test";
import { remoteAndClone, Repo, Server, tempDir } from "../harness.ts";
import { fakeSsh, serveGit, serveHttp } from "../transports.ts";

const clone = (server: Server, url: string, destination: string) =>
  server.api("POST", "/api/clone", { url, destination });

suite("clone", () => {
  test("file:// URL: checks out the files and opens the repository", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const { bare } = remoteAndClone(dir.path);
    const target = join(dir.path, "a new", "directory");
    const status = await clone(server, `file://${bare.dir}`, target);
    assert.equal(status.http, 200);
    assert.equal(status.repoPath, target);
    assert.equal(status.branch.upstream, "origin/main");
    assert.equal(status.remoteDefaultBranch, "main");
    assert.equal(new Repo(target).read("README.md"), "# Example\n");
    assert.equal((await server.status()).repoPath, target);
  });

  test("local path ending in .git", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const { bare } = remoteAndClone(dir.path);
    const target = join(dir.path, "target");
    assert.equal((await clone(server, bare.dir, target)).http, 200);
    assert.ok(existsSync(join(target, "README.md")));
  });

  for (const tls of [false, true])
    test(`${tls ? "https" : "http"}:// URL`, async () => {
      using dir = tempDir();
      remoteAndClone(dir.path);
      await using remote = await serveHttp(dir.path, { tls });
      await using server = await Server.start({
        env: tls ? { GIT_SSL_CAINFO: join(dir.path, "cert.pem") } : {},
      });
      const target = join(dir.path, "target");
      const status = await clone(server, `${remote.url}/remote.git`, target);
      assert.deepEqual([status.http, status.error], [200, undefined]);
      assert.ok(existsSync(join(target, "README.md")));
    });

  test("git:// URL", async () => {
    using dir = tempDir();
    remoteAndClone(dir.path);
    await using remote = await serveGit(dir.path);
    await using server = await Server.start();
    const target = join(dir.path, "target");
    const status = await clone(server, `${remote.url}/remote.git`, target);
    assert.deepEqual([status.http, status.error], [200, undefined]);
    assert.ok(existsSync(join(target, "README.md")));
  });

  test("ssh:// and SCP-style URLs", async () => {
    using dir = tempDir();
    const { bare } = remoteAndClone(dir.path);
    const { PATH, log } = fakeSsh(join(dir.path, "bin"));
    await using server = await Server.start({ env: { PATH } });
    const urls = [
      `ssh://user@example.test${bare.dir}`,
      `git@example.test:${bare.dir}`,
      `deploy-user@example.test:${bare.dir}`,
    ];
    for (const [i, url] of urls.entries()) {
      const target = join(dir.path, `target-${i}`);
      const status = await clone(server, url, target);
      assert.deepEqual([url, status.http, status.error], [url, 200, undefined]);
      assert.ok(existsSync(join(target, "README.md")));
    }
    const calls = readFileSync(log, "utf8");
    assert.match(calls, /user@example\.test/);
    assert.match(calls, /deploy-user@example\.test/);
  });

  test("invalid URLs and destinations are refused before Git runs", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const target = join(dir.path, "target");
    for (const [url, destination, code] of [
      ["", target, "no_url"],
      ["https://example.test/x.git", "", "no_dest"],
      ["not a url", target, "bad_url"],
      ["ftp://example.test/x", target, "bad_url"],
      ["https://example.test/x.git", dir.path, "dest_exists"],
    ]) {
      const reply = await clone(server, url!, destination!);
      assert.deepEqual([url, reply.http, reply.code], [url, 422, code]);
    }
    assert.equal(existsSync(target), false);
  });

  test(
    "an option-like or command-running URL cannot execute anything",
    { timeout: 120_000 },
    async () => {
      using dir = tempDir();
      await using server = await Server.start();
      const marker = join(dir.path, "pwned");
      for (const url of [
        `--upload-pack=touch ${marker};.git`,
        `ext::sh -c touch% ${marker}.git`,
        `git@host:$(touch ${marker})`,
        `; touch ${marker} #.git`,
      ]) {
        const reply = await clone(server, url, join(dir.path, "target"));
        assert.ok(reply.http >= 400, url);
        assert.equal(existsSync(marker), false, url);
      }
    },
  );

  test("a missing remote repository fails and leaves the open one alone", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(join(dir.path, "open")).write("a", "1").commit("1");
    await server.open(repo);
    const target = join(dir.path, "target");
    const reply = await clone(server, `file://${dir.path}/nope.git`, target);
    assert.equal(reply.http, 400);
    assert.match(reply.error ?? "", /^Git operation failed \(clone\): fatal: /);
    assert.equal((await server.status()).repoPath, repo.dir);
  });

  test("a remote that wants credentials fails fast instead of prompting", async () => {
    using dir = tempDir();
    await using remote = await serveHttp(dir.path, { authorize: true });
    await using server = await Server.start();
    const started = Date.now();
    const reply = await clone(
      server,
      `${remote.url}/x.git`,
      join(dir.path, "t"),
    );
    assert.deepEqual(
      [reply.http, reply.error],
      [400, "Authentication failed."],
    );
    assert.ok(Date.now() - started < 5000);
  });
});

suite("push guard", () => {
  test("allowed on the default branch; the commit reaches the remote", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const { bare, clone } = remoteAndClone(dir.path, "trunk");
    clone.write("a", "1").commit("Second");
    const status = await server.open(clone);
    assert.deepEqual([status.push.allowed, status.branch.ahead], [true, 1]);
    assert.equal(status.push.defaultBranch, "trunk");
    const after = await server.api("POST", "/api/push");
    assert.deepEqual([after.http, after.branch.ahead], [200, 0]);
    assert.deepEqual(bare.subjects("trunk"), ["Second", "Initial commit"]);
  });

  test("refused on any other branch", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const { bare, clone } = remoteAndClone(dir.path);
    clone.git("checkout", "--quiet", "-b", "feature");
    clone.write("a", "1").commit("Feature");
    const status = await server.open(clone);
    assert.equal(status.push.allowed, false);
    const reply = await server.api("POST", "/api/push");
    assert.deepEqual([reply.http, reply.code], [409, "push_blocked"]);
    assert.equal(bare.git("branch", "--list", "feature"), "");
  });

  test("disabled while the remote's default branch is unknown; fetch resolves it", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const { clone } = remoteAndClone(dir.path);
    clone.git("remote", "set-head", "origin", "--delete");
    const status = await server.open(clone);
    assert.equal(status.remoteDefaultBranch, undefined);
    assert.equal(status.push.allowed, false);
    assert.match(status.push.reason ?? "", /not known/);
    const reply = await server.api("POST", "/api/push");
    assert.deepEqual([reply.http, reply.code], [409, "push_blocked"]);
    const fetched = await server.api("POST", "/api/fetch");
    assert.equal(fetched.remoteDefaultBranch, "main");
    assert.equal(fetched.push.allowed, true);
  });

  test("never guesses main when the remote's default is another branch", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const { clone } = remoteAndClone(dir.path, "develop");
    clone.git("checkout", "--quiet", "-b", "main");
    const status = await server.open(clone);
    assert.equal(status.remoteDefaultBranch, "develop");
    assert.equal(status.push.allowed, false);
  });

  test("first push to an empty remote sets the upstream", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(join(dir.path, "work")).write("a", "1").commit("1");
    repo.git("init", "--quiet", "--bare", join(dir.path, "empty.git"));
    repo.git("remote", "add", "origin", join(dir.path, "empty.git"));
    assert.equal((await server.open(repo)).push.allowed, false);
    assert.equal((await server.api("POST", "/api/fetch")).push.allowed, true);
    const pushed = await server.api("POST", "/api/push");
    assert.deepEqual(
      [pushed.http, pushed.branch.upstream],
      [200, "origin/main"],
    );
    assert.equal(
      new Repo(join(dir.path, "empty.git")).head("main"),
      repo.head(),
    );
  });

  test("rejected when the remote has newer commits; nothing is forced", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const { bare, seed, clone } = remoteAndClone(dir.path);
    seed.write("theirs", "1").commit("Theirs").git("push", "--quiet");
    clone.write("ours", "1").commit("Ours");
    await server.open(clone);
    const reply = await server.api("POST", "/api/push");
    assert.equal(reply.http, 400);
    assert.match(reply.error ?? "", /newer commits/);
    assert.deepEqual(bare.subjects("main"), ["Theirs", "Initial commit"]);
  });

  test("goes to the default remote even when the upstream is a fork", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const { bare, clone } = remoteAndClone(dir.path);
    clone.git(
      "clone",
      "--quiet",
      "--bare",
      bare.dir,
      join(dir.path, "fork.git"),
    );
    clone.git("remote", "add", "fork", join(dir.path, "fork.git"));
    clone.git("fetch", "--quiet", "fork");
    clone.git("branch", "--quiet", "--set-upstream-to", "fork/main");
    clone.write("a", "1").commit("Second");
    await server.open(clone);
    assert.equal((await server.api("POST", "/api/push")).http, 200);
    assert.equal(bare.head("main"), clone.head());
    assert.notEqual(
      new Repo(join(dir.path, "fork.git")).head("main"),
      clone.head(),
    );
  });
});

suite("fetch and pull", () => {
  test("fetch reports how far behind the branch is, without changing it", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const { seed, clone } = remoteAndClone(dir.path);
    await server.open(clone);
    seed.write("new", "1").commit("Second").git("push", "--quiet");
    const before = clone.head();
    const status = await server.api("POST", "/api/fetch");
    assert.deepEqual([status.http, status.branch.behind], [200, 1]);
    assert.equal(clone.head(), before);
  });

  test("fetch follows a changed default branch and prunes deleted ones", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const { bare, clone } = remoteAndClone(dir.path);
    bare.git("branch", "next", "main");
    clone.git("fetch", "--quiet");
    bare.git("symbolic-ref", "HEAD", "refs/heads/next");
    bare.git("branch", "--quiet", "gone", "main");
    clone.git("fetch", "--quiet");
    bare.git("branch", "--quiet", "-D", "gone");
    await server.open(clone);
    const status = await server.api("POST", "/api/fetch");
    assert.equal(status.remoteDefaultBranch, "next");
    assert.equal(status.push.allowed, false);
    assert.doesNotMatch(clone.git("branch", "--remotes"), /gone/);
  });

  test("pull fast-forwards a clean tree", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const { seed, clone } = remoteAndClone(dir.path);
    seed.write("new", "1").commit("Second").git("push", "--quiet");
    const status = await server.open(clone);
    assert.equal(status.pull.allowed, true);
    const after = await server.api("POST", "/api/pull");
    assert.deepEqual([after.http, after.branch.behind], [200, 0]);
    assert.equal(clone.head(), seed.head());
    assert.equal(clone.read("new"), "1");
  });

  test("pull is blocked by modified, staged and untracked files", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const { seed, clone } = remoteAndClone(dir.path);
    seed.write("new", "1").commit("Second").git("push", "--quiet");
    const before = clone.head();
    await server.open(clone);
    const blocked = async () => {
      assert.equal((await server.status()).pull.allowed, false);
      const reply = await server.api("POST", "/api/pull");
      assert.deepEqual([reply.http, reply.code], [409, "pull_blocked"]);
      assert.equal(clone.head(), before);
    };
    clone.write("README.md", "changed\n");
    await blocked();
    clone.git("add", "README.md");
    await blocked();
    clone.git("reset", "--quiet", "--hard");
    clone.write("untracked", "1");
    await blocked();
  });

  test("pull refuses diverged branches and never merges", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const { seed, clone } = remoteAndClone(dir.path);
    seed.write("theirs", "1").commit("Theirs").git("push", "--quiet");
    clone.write("ours", "1").commit("Ours");
    const before = clone.head();
    await server.open(clone);
    const reply = await server.api("POST", "/api/pull");
    assert.equal(reply.http, 400);
    assert.match(reply.error ?? "", /has diverged/);
    assert.equal(clone.head(), before);
    assert.deepEqual(clone.porcelain(), []);
  });

  test("a repository without a remote", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("a", "1").commit("one");
    const status = await server.open(repo);
    assert.deepEqual(status.remotes, []);
    assert.match(status.push.reason ?? "", /No remote/);
    for (const [path, code] of [
      ["fetch", "no_remote"],
      ["push", "push_blocked"],
      ["pull", "pull_blocked"],
    ]) {
      const reply = await server.api("POST", `/api/${path}`);
      assert.deepEqual([path, reply.http, reply.code], [path, 409, code]);
    }
  });

  test("a remote added while the repository is open", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const { bare } = remoteAndClone(dir.path);
    const repo = Repo.init(join(dir.path, "new")).write("a", "1").commit("1");
    await server.open(repo);
    repo.git("remote", "add", "origin", bare.dir);
    assert.deepEqual((await server.status()).remotes, ["origin"]);
    const fetched = await server.api("POST", "/api/fetch");
    assert.equal(fetched.remoteDefaultBranch, "main");
  });

  test("a remote that has disappeared", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const { clone } = remoteAndClone(dir.path);
    clone.git("remote", "set-url", "origin", join(dir.path, "gone.git"));
    await server.open(clone);
    const reply = await server.api("POST", "/api/fetch");
    assert.equal(reply.http, 400);
    assert.ok(reply.error);
    assert.equal((await server.status()).open, true);
  });
});
