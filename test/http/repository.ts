// Status, diffs, staging and commits. Every state change is checked against
// what Git itself reports, not only against the API response.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { suite, test } from "node:test";
import {
  fakeBin,
  listed,
  remoteAndClone,
  Repo,
  Server,
  tempDir,
  PORT_ONLY,
} from "../harness.ts";

suite("status", () => {
  test("no repository open", async () => {
    await using server = await Server.start();
    const status = await server.status();
    assert.equal(status.open, false);
    assert.equal(status.gitAvailable, true);
    assert.equal(status.repoPath, null);
    assert.equal(status.push.allowed, false);
    assert.equal(status.pull.allowed, false);
    assert.equal(status.home, homedir());
  });

  test("empty repository without commits", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const status = await server.open(Repo.init(dir.path));
    assert.equal(status.http, 200);
    assert.equal(status.open, true);
    assert.equal(status.branch.unborn, true);
    assert.deepEqual(status.files, []);
  });

  test("clean repository", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const status = await server.open(
      Repo.init(dir.path, "trunk").write("a.txt", "a\n").commit("one"),
    );
    assert.equal(status.branch.head, "trunk");
    assert.equal(status.branch.unborn, false);
    assert.equal(status.branch.detached, false);
    assert.deepEqual(status.files, []);
    assert.equal(status.stagedCount + status.unstagedCount, 0);
  });

  test("modified, deleted, untracked and staged files", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path)
      .write("modified.txt", "1\n")
      .write("deleted.txt", "1\n")
      .write("staged.txt", "1\n")
      .commit("one")
      .write("modified.txt", "2\n")
      .write("staged.txt", "2\n")
      .write("new/untracked.txt", "1\n");
    repo.git("add", "staged.txt");
    rmSync(repo.path("deleted.txt"));
    const status = await server.open(repo);
    assert.deepEqual(listed(status).toSorted(), [
      "staged modified staged.txt",
      "unstaged deleted deleted.txt",
      "unstaged modified modified.txt",
      "unstaged untracked new/untracked.txt",
    ]);
    assert.equal(status.stagedCount, 1);
    assert.equal(status.unstagedCount, 3);
  });

  test("partially staged file appears in both sections with its own diff", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("f", "base\n").commit("one");
    repo.write("f", "base\nstaged line\n").git("add", "f");
    repo.write("f", "base\nstaged line\nunstaged line\n");
    const status = await server.open(repo);
    assert.deepEqual(listed(status).toSorted(), [
      "staged modified f",
      "unstaged modified f",
    ]);
    const staged = await server.diff("f", true);
    const unstaged = await server.diff("f", false);
    assert.match(staged.diff, /^\+staged line$/m);
    assert.doesNotMatch(staged.diff, /unstaged line/);
    assert.match(unstaged.diff, /^\+unstaged line$/m);
    assert.deepEqual([staged.added, unstaged.added], [1, 1]);
  });

  test("renamed file: staged as a rename, and both halves unstaged together", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path)
      .write("old name.txt", "same content\n".repeat(20))
      .commit("one");
    renameSync(repo.path("old name.txt"), repo.path("new name.txt"));
    await server.open(repo);
    await server.api("POST", "/api/stage", { path: "old name.txt" });
    const status = await server.api("POST", "/api/stage", {
      path: "new name.txt",
    });
    assert.deepEqual(repo.porcelain(), ["R  new name.txt", "old name.txt"]);
    const [file] = status.files;
    assert.equal(file?.kind, "renamed");
    assert.equal(file?.path, "new name.txt");
    assert.equal(file?.oldPath, "old name.txt");
    assert.equal(file?.similarity, 100);

    const { path, oldPath } = file!;
    const after = await server.api("POST", "/api/unstage", { path, oldPath });
    assert.equal(after.stagedCount, 0);
    assert.deepEqual(repo.porcelain().toSorted(), [
      " D old name.txt",
      "?? new name.txt",
    ]);
    // Staging the pair again records one rename.
    await server.api("POST", "/api/stage", { path, oldPath });
    assert.deepEqual(repo.porcelain(), ["R  new name.txt", "old name.txt"]);
  });

  test("detached HEAD", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("a", "1").commit("one");
    repo.git("checkout", "--quiet", "--detach");
    const status = await server.open(repo);
    assert.equal(status.branch.detached, true);
    assert.equal(status.branch.head, null);
    assert.equal(status.push.allowed, false);
  });

  test("merge conflict is listed as unmerged", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("f", "base\n").commit("base");
    repo.git("checkout", "--quiet", "-b", "other");
    repo.write("f", "theirs\n").commit("theirs");
    repo.git("checkout", "--quiet", "main");
    repo.write("f", "ours\n").commit("ours");
    assert.throws(() => repo.git("merge", "other"));
    assert.deepEqual(listed(await server.open(repo)), ["unstaged unmerged f"]);
  });

  test("thousands of files", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("base", "1").commit("one");
    for (let i = 0; i < 3000; i++) repo.write(`d${i % 40}/file-${i}.txt`, "x");
    const status = await server.open(repo);
    assert.equal(status.files.length, 3000);
    assert.equal(status.unstagedCount, 3000);
  });

  test("a subdirectory opens the repository that contains it", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("a/b/c.txt", "1").commit("one");
    assert.equal((await server.open(repo.path("a/b"))).repoPath, repo.dir);
  });
});

suite("invalid repositories", () => {
  test("a directory that is not a repository", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const reply = await server.open(dir.path);
    assert.equal(reply.http, 422);
    assert.equal(reply.code, "not_repo");
    assert.equal((await server.status()).open, false);
  });

  test("a path that does not exist, and no path", async () => {
    await using server = await Server.start();
    const missing = await server.open("/no/such/directory");
    assert.deepEqual([missing.http, missing.code], [422, "no_path"]);
    const none = await server.api("POST", "/api/open", {});
    assert.deepEqual([none.http, none.code], [422, "no_path"]);
  });

  test(
    "a refresh on a repository with a remote is one Git process",
    { skip: !PORT_ONLY },
    async () => {
      using dir = tempDir();
      const log = join(dir.path, "calls");
      const PATH = fakeBin(join(dir.path, "bin"), {
        // One write per call: Git runs several times in parallel.
        git: `call=$(printf '%s|' "$@")
printf '%s\\n' "$call" >> '${log}'
PATH='${process.env.PATH}' exec git "$@"`,
      });
      const { clone } = remoteAndClone(dir.path);
      await using server = await Server.start({ env: { PATH } });
      await server.open(clone);
      // Opening resolves the work-tree root and the remote list; every refresh
      // after that is the one `git status` scan the UI waits for.
      await server.status();
      writeFileSync(log, "");
      for (let i = 0; i < 3; i++) await server.status();
      const calls = readFileSync(log, "utf8").trim().split("\n");
      assert.equal(calls.length, 3, calls.join("\n"));
      for (const call of calls)
        assert.match(call, /^--literal-pathspecs\|status\|/, call);
    },
  );

  test(
    "a repository without a remote re-reads the remote list",
    { skip: !PORT_ONLY },
    async () => {
      using dir = tempDir();
      const log = join(dir.path, "calls");
      const PATH = fakeBin(join(dir.path, "bin"), {
        git: `call=$(printf '%s|' "$@")
printf '%s\\n' "$call" >> '${log}'
PATH='${process.env.PATH}' exec git "$@"`,
      });
      const repo = Repo.init(join(dir.path, "repo"))
        .write("a", "1")
        .commit("1");
      await using server = await Server.start({ env: { PATH } });
      await server.open(repo);
      await server.status();
      writeFileSync(log, "");
      await server.status();
      // The status, and `git remote` — an empty remote list is deliberately not
      // cached, so a remote added in a terminal is noticed at the next refresh.
      // What no refresh does is resolve the work-tree root again.
      const calls = readFileSync(log, "utf8").trim().split("\n");
      assert.ok(
        calls.every((call) => !call.includes("rev-parse")),
        calls.join("\n"),
      );
      assert.ok(
        calls.some((call) => /\|status\|/.test(call)),
        calls.join("\n"),
      );
      assert.ok(
        calls.some((call) => /\|remote\|$/.test(call)),
        calls.join("\n"),
      );
    },
  );

  test("a repository deleted while it is open", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(join(dir.path, "gone")).write("a", "1").commit("1");
    await server.open(repo);
    rmSync(repo.dir, { recursive: true });
    const gone = "The folder no longer exists.";
    const stage = await server.api("POST", "/api/stage", { path: "a" });
    assert.deepEqual([stage.http, stage.error], [400, gone]);
    const status = await server.status();
    assert.deepEqual([status.open, status.error], [false, gone]);
  });

  test("a repository of another user", async () => {
    using dir = tempDir();
    const env = { GIT_TEST_ASSUME_DIFFERENT_OWNER: "1" };
    await using server = await Server.start({ env });
    const status = await server.open(Repo.init(dir.path));
    assert.equal(status.http, 422);
    assert.match(status.error ?? "", /another user owns it/);
  });

  test("file operations without an open repository", async () => {
    await using server = await Server.start();
    for (const path of [
      "stage",
      "unstage",
      "commit",
      "fetch",
      "pull",
      "push",
    ]) {
      const reply = await server.api("POST", `/api/${path}`, { path: "a" });
      assert.deepEqual([path, reply.http, reply.code], [path, 409, "no_repo"]);
    }
  });
});

suite("diffs", () => {
  test(
    "a diff asks Git about that path, not the whole tree",
    { skip: !PORT_ONLY },
    async () => {
      using dir = tempDir();
      const log = join(dir.path, "calls");
      const PATH = fakeBin(join(dir.path, "bin"), {
        git: `call=$(printf '%s|' "$@")
printf '%s\\n' "$call" >> '${log}'
PATH='${process.env.PATH}' exec git "$@"`,
      });
      const repo = Repo.init(join(dir.path, "repo"))
        .write("a", "1")
        .commit("first")
        .write("a", "2");
      await using server = await Server.start({ env: { PATH } });
      await server.open(repo);
      writeFileSync(log, "");
      const diff = await server.diff("a");
      assert.equal(diff.http, 200);
      const calls = readFileSync(log, "utf8").trim().split("\n");
      const status = calls.filter((call) => call.includes("|status|"));
      assert.equal(status.length, 1, calls.join("\n"));
      // The path is a literal pathspec after `--`, so no tree scan happens.
      assert.match(status[0]!, /\|--\|a\|$/);
      assert.ok(
        calls.some((call) => call.includes("|diff|")),
        calls.join("\n"),
      );
    },
  );

  test("modified and untracked text files", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("a", "1\n2\n3\n").commit("one");
    repo.write("a", "1\ntwo\n3\n4\n").write("ünï cödé 日本.txt", "héllo 🎉\n");
    await server.open(repo);
    const tracked = await server.diff("a");
    assert.deepEqual([tracked.added, tracked.removed], [2, 1]);
    assert.match(tracked.diff, /^-2$\n^\+two$/m);
    const untracked = await server.diff("ünï cödé 日本.txt");
    assert.equal(untracked.kind, "untracked");
    assert.match(untracked.diff, /^\+héllo 🎉$/m);
  });

  test("binary files: tracked and untracked", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path)
      .write("tracked.bin", randomBytes(5000))
      .commit("one")
      .write("tracked.bin", randomBytes(6000))
      .write(
        "untracked.bin",
        Buffer.concat([Buffer.from("text"), Buffer.alloc(9)]),
      );
    await server.open(repo);
    for (const name of ["tracked.bin", "untracked.bin"]) {
      const diff = await server.diff(name);
      assert.deepEqual([name, diff.isBinary, diff.diff], [name, true, ""]);
    }
  });

  test("a large diff is skipped when its line count is already known", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const lines = (word: string) => `${word}\n`.repeat(5000);
    const repo = Repo.init(dir.path).write("big", lines("a")).commit("one");
    repo.write("big", lines("b"));
    await server.open(repo);
    const diff = await server.diff("big");
    assert.equal(diff.tooLarge, true);
    assert.equal(diff.diff, "");
    assert.deepEqual([diff.added, diff.removed], [5000, 5000]);
    assert.ok(diff.truncatedNote);
  });

  test("the line limit stops an untracked file with many lines", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("rows", "row\n".repeat(400_000));
    await server.open(repo);
    const diff = await server.diff("rows");
    assert.equal(diff.truncated, true);
    assert.equal(diff.diff.split("\n").length, 2001, "2000 whole lines");
    assert.ok(diff.truncatedNote);
    assert.deepEqual(server.children(), [], "git was stopped");
  });

  test("the byte limit stops a tracked diff with few long lines", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const long = (c: string) => `${c.repeat(100_000)}\n`.repeat(60);
    const repo = Repo.init(dir.path).write("wide", long("a")).commit("one");
    repo.write("wide", long("b"));
    await server.open(repo);
    const diff = await server.diff("wide");
    assert.equal(diff.truncated, true);
    assert.ok(diff.diff.length <= 2 * 1024 * 1024);
    assert.deepEqual(server.children(), [], "git was stopped");
  });

  test("an untracked file above 2 MB is not read", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("huge.txt", "z".repeat(3 << 20));
    await server.open(repo);
    const diff = await server.diff("huge.txt");
    assert.equal(diff.tooLarge, true);
    assert.match(diff.truncatedNote ?? "", /3\.0 MB/);
  });

  test("an empty untracked file", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    await server.open(Repo.init(dir.path).write("empty", ""));
    const diff = await server.diff("empty");
    assert.deepEqual([diff.http, diff.isBinary, diff.added], [200, false, 0]);
  });
});

suite("staging", () => {
  test("stage and unstage one file, leaving others alone", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path)
      .write("a", "1")
      .write("b", "1")
      .commit("1");
    repo.write("a", "2").write("b", "2");
    await server.open(repo);
    const staged = await server.api("POST", "/api/stage", { path: "a" });
    assert.deepEqual([staged.stagedCount, staged.unstagedCount], [1, 1]);
    assert.deepEqual(repo.porcelain(), ["M  a", " M b"]);
    const unstaged = await server.api("POST", "/api/unstage", { path: "a" });
    assert.deepEqual([unstaged.stagedCount, unstaged.unstagedCount], [0, 2]);
    assert.deepEqual(repo.porcelain(), [" M a", " M b"]);
  });

  test("unstage a file before the first commit", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("a", "1").write("b", "1");
    repo.git("add", "a", "b");
    repo.write("a", "2");
    await server.open(repo);
    const reply = await server.api("POST", "/api/unstage", { path: "a" });
    assert.deepEqual([reply.http, reply.stagedCount], [200, 1]);
    assert.deepEqual(repo.porcelain(), ["A  b", "?? a"]);
    assert.equal(repo.read("a"), "2");
  });

  test("stage a deletion", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("a", "1").commit("one");
    rmSync(repo.path("a"));
    await server.open(repo);
    await server.api("POST", "/api/stage", { path: "a" });
    assert.deepEqual(repo.porcelain(), ["D  a"]);
  });

  test("paths are literal: globs, option-like and odd names", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const names = [
      "[ab].txt",
      "*.txt",
      ":(top)x",
      "--all",
      "-A",
      "a  b\tc",
      "new\nline",
      "$(touch pwned)",
      "`id`;'\"\\",
      "日本 é.txt",
    ];
    for (const name of names) {
      mkdirSync(join(dir.path, "r"), { recursive: true });
      const repo = Repo.init(join(dir.path, "r")).write("a.txt", "x");
      repo.write("b.txt", "x").write(name, "x");
      await server.open(repo);
      const status = await server.api("POST", "/api/stage", { path: name });
      assert.deepEqual(
        [status.http, listed(status).filter((f) => f.startsWith("staged"))],
        [200, [`staged added ${name}`]],
        name,
      );
      assert.deepEqual(
        repo.porcelain().filter((line) => line.startsWith("A")),
        [`A  ${name}`],
      );
      assert.match((await server.diff(name, true)).diff, /^\+x$/m);
      rmSync(repo.dir, { recursive: true });
    }
  });

  test("a file that does not exist, and no path", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    await server.open(Repo.init(dir.path));
    const missing = await server.api("POST", "/api/stage", { path: "nope" });
    assert.equal(missing.http, 400);
    assert.ok(missing.error);
    const none = await server.api("POST", "/api/stage", {});
    assert.deepEqual([none.http, none.code], [422, "no_path"]);
  });
});

suite("commits", () => {
  test("initial commit", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("a", "1");
    await server.open(repo);
    await server.api("POST", "/api/stage", { path: "a" });
    const status = await server.api("POST", "/api/commit", {
      message: "First",
    });
    assert.equal(status.http, 200);
    assert.equal(status.branch.unborn, false);
    assert.deepEqual(status.files, []);
    assert.deepEqual(repo.subjects(), ["First"]);
  });

  test("later commit contains only what is staged", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("a", "1\n").write("b", "1\n");
    repo.commit("one").write("a", "2\n").write("b", "2\n").git("add", "a");
    repo.write("a", "2\nnot staged\n");
    await server.open(repo);
    const status = await server.api("POST", "/api/commit", { message: "two" });
    assert.equal(status.http, 200);
    assert.equal(repo.git("show", "HEAD:a"), "2\n");
    assert.equal(repo.git("show", "HEAD:b"), "1\n");
    assert.equal(repo.read("a"), "2\nnot staged\n");
    assert.deepEqual(repo.porcelain(), [" M a", " M b"]);
  });

  test("the message reaches Git unchanged through stdin", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("a", "1");
    repo.git("add", "a");
    await server.open(repo);
    const message = `Ünïcode 日本 🎉 "quotes" $(id) \`id\`\n\n-m not an option\n${"long line ".repeat(20_000)}`;
    const reply = await server.api("POST", "/api/commit", { message });
    assert.equal(reply.http, 200);
    assert.equal(repo.git("log", "-1", "--format=%B").trim(), message.trim());
  });

  test("an empty message and nothing staged are refused", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("a", "1");
    await server.open(repo);
    const nothing = await server.api("POST", "/api/commit", { message: "x" });
    assert.deepEqual([nothing.http, nothing.code], [422, "nothing_staged"]);
    repo.git("add", "a");
    const empty = await server.api("POST", "/api/commit", { message: " \n " });
    assert.deepEqual([empty.http, empty.code], [422, "empty_message"]);
    assert.throws(() => repo.head(), "nothing was committed");
  });

  test("a rejecting hook is reported and leaves the index alone", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("a", "1");
    repo.git("add", "a");
    fakeBin(repo.path(".git/hooks"), {
      "pre-commit": "echo 'policy says no' >&2; exit 1",
    });
    await server.open(repo);
    const reply = await server.api("POST", "/api/commit", { message: "x" });
    assert.equal(reply.http, 400);
    assert.match(reply.error ?? "", /policy says no/);
    assert.deepEqual(repo.porcelain(), ["A  a"]);
  });
});
