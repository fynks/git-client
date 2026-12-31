// The executable as a black box: real HTTP against real repositories. Every
// claim about state is checked against what Git itself reports.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { describe, test } from "bun:test";
import {
  Repo,
  Server,
  fakeBin,
  remoteAndClone,
  spawnServer,
  tempDir,
} from "./harness.ts";

const files = (status: {
  files: { section: string; kind: string; path: string }[];
}): string[] =>
  status.files.map((file) => `${file.section} ${file.kind} ${file.path}`);

/** A repository with one commit and a working tree full of changes. */
function workingTree(): Repo {
  const root = tempDir().path;
  const repo = Repo.init(join(root, "repo"))
    .write("README.md", "# Example\n")
    .commit("Initial");
  repo.write("README.md", "# Example changed\n");
  repo.write("staged.txt", "staged\n");
  repo.git("add", "staged.txt");
  repo.write("untracked.txt", "one\ntwo\n");
  repo.write("binary.bin", new Uint8Array([0, 1, 2, 3]));
  return repo;
}

describe("access", () => {
  test("health is public; everything else needs the session cookie", async () => {
    await using server = await Server.boot();
    assert.equal(
      (await server.api<{ ok: boolean }>("GET", "/api/health")).ok,
      true,
    );
    const denied = await server.request("GET", "/api/status", { cookie: null });
    assert.equal(denied.status, 401);
    assert.equal(JSON.parse(denied.text).code, "unauthorized");
    // The token in the launch URL is exchanged for an HttpOnly session cookie
    // and rotated, so the URL cannot be replayed from browser history.
    const page = await server.request("GET", `/?token=${server.token}`, {
      cookie: null,
    });
    assert.equal(page.status, 200);
    assert.match(
      page.headers["set-cookie"]?.[0] ?? "",
      /HttpOnly; SameSite=Strict/,
    );
    const reused = await server.request("GET", `/?token=${server.token}`, {
      cookie: null,
    });
    assert.equal(reused.status, 401);
    // The cookie that exchange set is what signs the API in from now on.
    const cookie = page.headers["set-cookie"]?.[0]?.split(";")[0] ?? "";
    const signedIn = await server.request("GET", "/api/status", { cookie });
    assert.equal(signedIn.status, 200);
    assert.equal(JSON.parse(signedIn.text).open, false);
    // A crafted cookie of equal character length but different byte length is
    // refused cleanly, not answered with a 500.
    const malformed = await server.request("GET", "/api/status", {
      cookie: `git_client_session=${"ÿ".repeat(64)}`,
    });
    assert.equal(malformed.status, 401);
  });

  test("a foreign Host or Origin is refused", async () => {
    await using server = await Server.start();
    const rebinding = await server.request("GET", "/api/status", {
      headers: { host: "evil.example" },
    });
    assert.equal(rebinding.status, 403);
    assert.equal(JSON.parse(rebinding.text).code, "bad_host");
    const crossOrigin = await server.request("POST", "/api/open", {
      body: { path: "/tmp" },
      origin: "https://evil.example",
    });
    assert.equal(crossOrigin.status, 403);
    assert.equal(JSON.parse(crossOrigin.text).code, "bad_origin");
    // A plain GET needs no Origin at all.
    assert.equal(
      (await server.request("GET", "/api/status", { origin: null })).status,
      200,
    );
  });

  test("an oversized body is refused, and HEAD is answered without one", async () => {
    await using server = await Server.start();
    const big = await server.request("POST", "/api/open", {
      raw: new Uint8Array((1 << 20) + 1),
    });
    assert.equal(big.status, 413);
    assert.equal(JSON.parse(big.text).code, "body_too_large");
    const head = await server.request("HEAD", "/api/health");
    assert.equal(head.status, 200);
    assert.equal(head.text, "");
  });

  test("the page carries its policy and refuses traversal", async () => {
    await using server = await Server.start();
    const page = await server.request("GET", "/");
    assert.equal(page.status, 200);
    const header = (name: string): string => String(page.headers[name] ?? "");
    assert.match(header("content-type"), /text\/html/);
    assert.match(header("content-security-policy"), /default-src 'self'/);
    assert.equal(header("x-frame-options"), "DENY");
    // An encoded slash hides a ".." from the URL parser: the only traversal
    // that survives to the handler, and it is refused.
    for (const path of [
      "/..%2f..%2fetc%2fpasswd",
      "/%2e%2e%2f%2e%2e%2fetc%2fpasswd",
    ])
      assert.equal((await server.request("GET", path)).status, 403, path);
    // The parser collapses a literal ".." first, so that request is merely an
    // unknown path: it gets the page, never a file from outside the root.
    const collapsed = await server.request("GET", "/../etc/passwd");
    assert.equal(collapsed.status, 200);
    assert.match(collapsed.headers["content-type"] as string, /text\/html/);
    assert.doesNotMatch(collapsed.text, /^root:/m);
    // Single page app: an unknown path is the page itself.
    assert.equal((await server.request("GET", "/some/deep/route")).status, 200);
  });
});

describe("pipelining", () => {
  test("requests sent in one packet on one connection all get an answer", async () => {
    // ScriptC 0.6.1 answers only the first of several requests that arrive
    // together when the handler answers asynchronously, and every route here
    // does: scripts/runtime-patch.ts fixes the runtime pack before each build.
    // This fails if the patch is ever missing from a build, and it is what to
    // check first when a later ScriptC release makes the patch removable.
    await using server = await Server.start();
    const socket = connect({ host: "127.0.0.1", port: server.port });
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    const request =
      "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n";
    const received = await new Promise<string>((resolve, reject) => {
      let text = "";
      const timer = setTimeout(
        () =>
          reject(
            new Error(
              `only ${text.split("HTTP/1.1").length - 1} of 3 requests were answered`,
            ),
          ),
        2000,
      );
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        text += chunk;
        if ((text.match(/HTTP\/1\.1 200 OK/g) ?? []).length === 3) {
          clearTimeout(timer);
          resolve(text);
        }
      });
      socket.on("error", (error: Error) => {
        clearTimeout(timer);
        reject(error);
      });
      socket.write(request.repeat(3));
    });
    socket.destroy();
    assert.equal((received.match(/"ok":true/g) ?? []).length, 3);
  });
});

describe("repository", () => {
  test("open reports what git reports, and close forgets it", async () => {
    await using server = await Server.start();
    const repo = workingTree();
    const opened = await server.open(repo);
    assert.equal(opened.http, 200);
    assert.equal(opened.repoPath, repo.dir);
    assert.equal(opened.branch.head, "main");
    assert.deepEqual(files(opened).sort(), [
      "staged added staged.txt",
      "unstaged modified README.md",
      "unstaged untracked binary.bin",
      "unstaged untracked untracked.txt",
    ]);
    assert.deepEqual([opened.stagedCount, opened.unstagedCount], [1, 3]);
    const closed = await server.api("POST", "/api/close");
    assert.equal(closed.open, false);
    assert.equal(closed.repoPath, null);
    const health = await server.api<{ git: { available: boolean } }>(
      "GET",
      "/api/health",
    );
    assert.equal(health.git.available, true);
  });

  test("opening something that is not a repository is refused", async () => {
    await using server = await Server.start();
    const plain = mkdirSync(join(tempDir().path, "plain"), { recursive: true });
    const notRepo = await server.open(plain!);
    assert.deepEqual([notRepo.http, notRepo.code], [422, "not_repo"]);
    const missing = await server.api("POST", "/api/open", {
      path: "/nope/nothing",
    });
    assert.deepEqual([missing.http, missing.code], [422, "no_path"]);
  });

  test("stage, commit and unstage leave git in the expected state", async () => {
    await using server = await Server.start();
    const repo = workingTree();
    await server.open(repo);

    for (const path of [
      "README.md",
      "staged.txt",
      "untracked.txt",
      "binary.bin",
    ]) {
      const staged = await server.api("POST", "/api/stage", { path });
      assert.equal(staged.http, 200);
    }
    assert.deepEqual(repo.porcelain().sort(), [
      "A  binary.bin",
      "A  staged.txt",
      "A  untracked.txt",
      "M  README.md",
    ]);

    const empty = await server.api("POST", "/api/commit", { message: "   " });
    assert.deepEqual([empty.http, empty.code], [422, "empty_message"]);
    const committed = await server.api("POST", "/api/commit", {
      message: "Two files",
    });
    assert.equal(committed.http, 200);
    assert.deepEqual(repo.subjects(), ["Two files", "Initial"]);
    assert.deepEqual(repo.porcelain(), []);
    assert.deepEqual([committed.stagedCount, committed.unstagedCount], [0, 0]);

    // Unstaging before the first commit has no HEAD to restore from.
    const fresh = Repo.init(join(tempDir().path, "fresh")).write(
      "a.txt",
      "a\n",
    );
    await server.open(fresh);
    await server.api("POST", "/api/stage", { path: "a.txt" });
    const unstaged = await server.api("POST", "/api/unstage", {
      path: "a.txt",
    });
    assert.equal(unstaged.http, 200);
    assert.deepEqual(fresh.porcelain(), ["?? a.txt"]);

    const nothing = await server.api("POST", "/api/commit", {
      message: "nothing",
    });
    assert.deepEqual([nothing.http, nothing.code], [422, "nothing_staged"]);
    const noPath = await server.api("POST", "/api/stage", {});
    assert.deepEqual([noPath.http, noPath.code], [422, "no_path"]);
  });

  test("stage-all and unstage-all handle working trees and unborn HEAD", async () => {
    await using server = await Server.start();
    const repo = workingTree();
    await server.open(repo);
    const staged = await server.api("POST", "/api/stage-all");
    assert.equal(staged.http, 200);
    assert.deepEqual([staged.stagedCount, staged.unstagedCount], [4, 0]);
    assert.deepEqual(repo.porcelain().sort(), [
      "A  binary.bin",
      "A  staged.txt",
      "A  untracked.txt",
      "M  README.md",
    ]);
    const unstaged = await server.api("POST", "/api/unstage-all");
    assert.equal(unstaged.http, 200);
    assert.deepEqual([unstaged.stagedCount, unstaged.unstagedCount], [0, 4]);
    assert.deepEqual(repo.porcelain().sort(), [
      " M README.md",
      "?? binary.bin",
      "?? staged.txt",
      "?? untracked.txt",
    ]);

    const fresh = Repo.init(join(tempDir().path, "fresh-bulk")).write(
      "nested/a.txt",
      "a\n",
    );
    await server.open(fresh);
    const freshStaged = await server.api("POST", "/api/stage-all");
    assert.equal(freshStaged.stagedCount, 1);
    const freshUnstaged = await server.api("POST", "/api/unstage-all");
    assert.equal(freshUnstaged.http, 200);
    assert.deepEqual(fresh.porcelain(), ["?? nested/a.txt"]);
  });

  test("diff: text, staged, binary and untracked", async () => {
    await using server = await Server.start();
    const repo = workingTree();
    await server.open(repo);

    const readme = await server.diff("README.md");
    assert.equal(readme.isBinary, false);
    assert.deepEqual([readme.added, readme.removed], [1, 1]);
    assert.match(readme.diff, /-# Example\n\+# Example changed/);

    const staged = await server.diff("staged.txt", true);
    assert.match(staged.diff, /^\+staged$/m);

    const binary = await server.diff("binary.bin");
    assert.equal(binary.isBinary, true);
    assert.equal(binary.diff, "");

    const untracked = await server.diff("untracked.txt");
    assert.deepEqual([untracked.kind, untracked.added], ["untracked", 2]);
    assert.match(untracked.diff, /\+one\n\+two/);

    // A file that is not in the working tree at all is not an error.
    const absent = await server.diff("missing.txt");
    assert.deepEqual([absent.http, absent.diff], [200, ""]);
  });

  test("a huge diff is reported, not shipped", async () => {
    await using server = await Server.start();
    const repo = Repo.init(join(tempDir().path, "big"))
      .write("small.txt", "a\n")
      .commit("First");
    repo.write(
      "huge.txt",
      Array.from({ length: 4000 }, (_, i) => `line ${i}`).join("\n"),
    );
    repo.git("add", "--all");
    await server.open(repo);
    const huge = await server.diff("huge.txt", true);
    assert.deepEqual([huge.http, huge.tooLarge, huge.diff], [200, true, ""]);
    assert.match(huge.truncatedNote ?? "", /4000 changed lines/);
  });

  test("the folder browser lists directories and refuses a missing path", async () => {
    await using server = await Server.start();
    const root = tempDir().path;
    mkdirSync(join(root, "one"), { recursive: true });
    writeFileSync(join(root, "file.txt"), "x");
    const listing = await server.api<{
      path: string;
      entries: { name: string; isDirectory: boolean }[];
    }>("GET", `/api/fs/list?path=${encodeURIComponent(root)}`);
    assert.deepEqual(
      listing.entries.map((entry) => entry.name),
      ["one"],
    );
    assert.equal(listing.entries[0]?.isDirectory, true);
    const missing = await server.api("GET", "/api/fs/list?path=/nope/nothing");
    assert.deepEqual([missing.http, missing.code], [404, "no_path"]);
  });

  test("the picker falls back to the page when no dialog exists", async () => {
    await using server = await Server.start({
      env: { PATH: fakeBin(join(tempDir().path, "bin"), {}) },
    });
    const reply = await server.api("POST", "/api/picker", {
      startPath: "/tmp",
    });
    assert.equal(reply.http, 200);
    assert.equal(
      (reply as unknown as { needsBrowserPicker?: boolean }).needsBrowserPicker,
      true,
    );
  });

  test("clone puts the new repository in place", async () => {
    await using server = await Server.start();
    const root = tempDir().path;
    const { bare } = remoteAndClone(root);
    const destination = join(root, "cloned");
    assert.equal(
      (await server.api("POST", "/api/clone", { url: bare.dir })).http,
      422,
    );
    const cloned = await server.api("POST", "/api/clone", {
      url: bare.dir,
      destination,
    });
    assert.equal(cloned.http, 200);
    assert.equal(cloned.repoPath, destination);
    assert.deepEqual(cloned.files, []);
    const again = await server.api("POST", "/api/clone", {
      url: bare.dir,
      destination,
    });
    assert.deepEqual([again.http, again.code], [422, "dest_exists"]);
  });
});

describe("remotes", () => {
  test("fetch, pull and push on the default branch", async () => {
    await using server = await Server.start();
    const root = tempDir().path;
    const { bare, clone } = remoteAndClone(root);
    await server.open(clone);
    const status = await server.status();
    assert.equal(status.push.allowed, true);
    assert.equal(status.pull.allowed, true);

    clone.write("work.txt", "work\n");
    await server.api("POST", "/api/stage", { path: "work.txt" });
    const blocked = await server.api("POST", "/api/pull");
    assert.deepEqual([blocked.http, blocked.code], [409, "pull_blocked"]);
    await server.api("POST", "/api/commit", { message: "Add work" });

    const pushed = await server.api("POST", "/api/push");
    assert.equal(pushed.http, 200);
    assert.equal(bare.git("rev-parse", "main").trim(), clone.head());

    // Another clone has the new commit.
    const other = new Repo(join(root, "other"));
    clone.git("clone", "--quiet", bare.dir, other.dir);
    assert.equal(other.head(), clone.head());
    assert.equal((await server.api("POST", "/api/fetch")).http, 200);
  });

  test("status exposes a browser URL for the default remote", async () => {
    await using server = await Server.start();
    const local = Repo.init(join(tempDir().path, "web"))
      .write("a.txt", "a\n")
      .commit("First");
    local.git("remote", "add", "origin", "git@github.com:owner/project.git");
    await server.open(local);
    const status = await server.status();
    assert.equal(status.remoteUrl, "https://github.com/owner/project");
  });

  test("push stays off the default branch, and off without a remote", async () => {
    await using server = await Server.start();
    const root = tempDir().path;
    const { clone } = remoteAndClone(root);
    await server.open(clone);
    clone.git("checkout", "--quiet", "-b", "feature");
    const onFeature = await server.status();
    assert.equal(onFeature.push.allowed, false);
    assert.match(onFeature.push.reason ?? "", /default branch 'main'/);
    const refused = await server.api("POST", "/api/push");
    assert.deepEqual([refused.http, refused.code], [409, "push_blocked"]);

    const local = Repo.init(join(root, "local"))
      .write("a.txt", "a\n")
      .commit("First");
    await server.open(local);
    const noRemote = await server.status();
    assert.equal(noRemote.push.allowed, false);
    assert.match(noRemote.push.reason ?? "", /No remote/);
    assert.deepEqual(
      [
        (await server.api("POST", "/api/fetch")).code,
        (await server.api("POST", "/api/pull")).code,
      ],
      ["no_remote", "pull_blocked"],
    );
  });
});

describe("lifecycle", () => {
  test("shutdown stops the process, and only with the session", async () => {
    await using server = await Server.start();
    const denied = await server.request("POST", "/api/shutdown", {
      cookie: null,
    });
    assert.equal(denied.status, 401);
    assert.equal(server.child.exitCode, null);
    const accepted = await server.api<{ ok: boolean; stopping: boolean }>(
      "POST",
      "/api/shutdown",
    );
    assert.deepEqual([accepted.ok, accepted.stopping], [true, true]);
    const exit = await server.exit;
    assert.equal(exit.code, 0);
  });

  test("the server keeps running when the last tab closes", async () => {
    await using server = await Server.start();
    await server.api("POST", "/api/hello", { client: "tab-1" });
    assert.equal(
      (await server.api<{ tabs: number }>("GET", "/api/server")).tabs,
      1,
    );
    await server.api("POST", "/api/bye", { client: "tab-1" });
    assert.equal(
      (await server.api<{ tabs: number }>("GET", "/api/server")).tabs,
      0,
    );
    assert.equal((await server.api("GET", "/api/status")).http, 200);
    assert.equal(server.child.exitCode, null);
  });

  test("a second launch defers to the running instance", async () => {
    const home = tempDir().path;
    await using server = await Server.start({ home });
    // The second launch exits at once; the first is undisturbed.
    const second = spawnServer({ home });
    const code = await new Promise((done) => second.child.on("close", done));
    assert.equal(code, 0);
    assert.equal((await server.api("GET", "/api/status")).http, 200);
  });

  test("a second launch signs in a browser that lost its cookie", async () => {
    const home = tempDir().path;
    const opened = join(home, "opened-url");
    const PATH = fakeBin(join(home, "bin"), {
      "xdg-open": `printf %s "$1" > '${opened}'`,
    });
    /** Launch again, and return the path the browser was sent to. */
    const relaunch = async (): Promise<string> => {
      const { child } = spawnServer({ home, open: true, env: { PATH } });
      assert.equal(await new Promise((done) => child.on("close", done)), 0);
      const url = readFileSync(opened, "utf8");
      assert.ok(url.startsWith(`${server.origin}/?token=`), url);
      return url.slice(server.origin.length);
    };
    await using server = await Server.start({ home });
    // The token of the first launch is spent; the lock holds its successor.
    const first = await relaunch();
    assert.notEqual(first, `/?token=${server.token}`);
    const restored = await server.request("GET", first, { cookie: null });
    assert.equal(restored.status, 200);
    assert.equal(
      restored.headers["set-cookie"]?.[0]?.split(";")[0],
      server.cookie,
      "the same session, so tabs that are still open keep working",
    );
    // The token in the lock is a way in, so only its owner may read it.
    const lock = join(home, "git-client.lock");
    assert.equal(statSync(lock).mode & 0o777, 0o600);

    // A browser that is still signed in spends the token too.
    const second = await relaunch();
    assert.notEqual(second, first);
    assert.equal((await server.request("GET", second)).status, 200);
    for (const spent of [first, second])
      assert.equal(
        (await server.request("GET", spent, { cookie: null })).status,
        401,
      );
  });
});

// Pin the process budget: a slow disk pays for every extra `git` spawn.
describe("efficiency", () => {
  /** PATH with a `git` wrapper that records each subcommand before exec'ing it. */
  function tracedGit(home: string): { PATH: string; log: string } {
    const log = join(home, "git-calls");
    const realGit = execFileSync("sh", ["-c", "command -v git"], {
      encoding: "utf8",
    }).trim();
    const PATH = fakeBin(join(home, "bin"), {
      // git.ts always prepends --literal-pathspecs, so $2 is the subcommand.
      git: `printf '%s\\n' "$2" >> '${log}'\nexec '${realGit}' "$@"`,
    });
    writeFileSync(log, "");
    return { PATH, log };
  }

  const calls = (log: string): string[] =>
    readFileSync(log, "utf8").trim().split("\n");

  test("opening a repository resolves its work-tree root only once", async () => {
    const home = tempDir().path;
    const { PATH, log } = tracedGit(home);
    await using server = await Server.start({ home, env: { PATH } });
    await server.api("GET", "/api/health"); // warm the git availability check
    writeFileSync(log, "");
    const opened = await server.open(workingTree());
    assert.equal(opened.http, 200);
    assert.equal(
      calls(log).filter((c) => c === "rev-parse").length,
      1,
      calls(log).join(", "),
    );
  });

  test("a remote fetch runs one status scan under the lock and one after", async () => {
    const home = tempDir().path;
    const { PATH, log } = tracedGit(home);
    await using server = await Server.start({ home, env: { PATH } });
    const { clone } = remoteAndClone(tempDir().path);
    assert.equal((await server.open(clone)).http, 200);
    writeFileSync(log, "");
    assert.equal((await server.api("POST", "/api/fetch")).http, 200);
    assert.equal(
      calls(log).filter((c) => c === "status").length,
      2,
      calls(log).join(", "),
    );
  });
});
