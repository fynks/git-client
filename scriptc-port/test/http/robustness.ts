// Bad input, concurrency, limits and hung processes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { suite, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  fakeBin,
  listed,
  remoteAndClone,
  Repo,
  Server,
  tempDir,
} from "../harness.ts";

/** Send raw bytes and return the status line of the reply. */
function raw(port: number, text: string): Promise<string> {
  const { promise, resolve } = Promise.withResolvers<string>();
  const socket = connect(port, "127.0.0.1");
  let reply = "";
  socket.on("data", (chunk) => {
    reply += chunk;
    socket.end();
  });
  socket.on("error", () => resolve(reply));
  socket.on("close", () => resolve(reply.split("\r\n")[0] ?? ""));
  socket.write(text);
  return promise;
}

// Three cases below measure memory over thousands of Git calls or a 300 MB
// file: enough work to need more than the test runner's default five seconds.
const LONG = 120_000;

suite("malformed requests", () => {
  test("bodies that are not a JSON object count as empty", async () => {
    await using server = await Server.start();
    for (const body of [
      "",
      "{",
      "{oops",
      "[]",
      '"text"',
      "5",
      "null",
      '{"path":5}',
      '{"path":null}',
      "\u0000",
    ]) {
      const reply = await server.request("POST", "/api/open", { raw: body });
      assert.deepEqual([body, reply.status], [body, 422]);
      assert.equal(JSON.parse(reply.text).code, "no_path");
    }
  });

  test("invalid HTTP is refused and the server keeps working", async () => {
    await using server = await Server.start();
    for (const text of [
      "NOT HTTP\r\n\r\n",
      "GET /api/health HTTP/1.1\r\n\r\n",
      "GET /api/health HTTP/1.1\r\nHost: x\r\nContent-Length: abc\r\n\r\n",
      "GET /api/health HTTP/1.1\r\nHost: x\r\nHost: y\r\n\r\n",
    ])
      assert.doesNotMatch(await raw(server.port, text), / 200 /, text);
    assert.equal((await server.status()).http, 200);
  });

  test("unknown routes and methods", async () => {
    await using server = await Server.start();
    for (const [method, path] of [
      ["POST", "/api/nope"],
      ["PUT", "/api/status"],
      ["DELETE", "/"],
      ["PATCH", "/api/open"],
    ]) {
      const reply = await server.request(method!, path!, { body: {} });
      assert.deepEqual([method, path, reply.status], [method, path, 404]);
    }
    const page = await server.request("GET", "/some/client/route");
    assert.equal(page.status, 200);
    assert.match(page.headers["content-type"] ?? "", /text\/html/);
  });

  test("bodies above 128 MB are refused", async () => {
    await using server = await Server.start();
    const reply = await server
      .request("POST", "/api/open", { raw: Buffer.alloc(129 << 20, 32) })
      // The server may close the connection while the upload is still running.
      .catch((error: NodeJS.ErrnoException) => ({
        status: 413,
        text: error.code,
      }));
    assert.equal(reply.status, 413);
    assert.equal((await server.status()).http, 200);
  });

  test("a client that disconnects mid-request is harmless", async () => {
    await using server = await Server.start();
    for (let i = 0; i < 20; i++) {
      const socket = connect(server.port, "127.0.0.1");
      socket.on("error", () => {});
      socket.write(
        `POST /api/open HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nCookie: ${server.cookie}\r\nOrigin: ${server.origin}\r\nContent-Length: 1000\r\n\r\n{"path":`,
      );
      await new Promise((done) => setTimeout(done, 5));
      socket.destroy();
    }
    assert.equal((await server.status()).http, 200);
  });
});

suite("concurrency", () => {
  test("parallel reads all succeed", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("a", "1\n").commit("one");
    await server.open(repo.write("a", "2\n"));
    const replies = await Promise.all(
      Array.from({ length: 60 }, (_, i) =>
        i % 3 ? server.status() : server.diff("a"),
      ),
    );
    assert.ok(replies.every((reply) => reply.http === 200));
  });

  test("parallel stage and unstage requests never collide on the index lock", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("base", "1").commit("one");
    const names = Array.from({ length: 30 }, (_, i) => `file-${i}`);
    for (const name of names) repo.write(name, "x");
    await server.open(repo);
    const post = (action: string) => (path: string) =>
      server.api("POST", `/api/${action}`, { path });
    const staged = await Promise.all(names.map(post("stage")));
    assert.deepEqual(staged.map((r) => r.error).filter(Boolean), []);
    assert.equal((await server.status()).stagedCount, 30);
    const mixed = await Promise.all([
      ...names.slice(0, 15).map(post("unstage")),
      server.status(),
      ...names.slice(15).map(post("stage")),
    ]);
    assert.deepEqual(mixed.map((r) => r.error).filter(Boolean), []);
    assert.equal(repo.porcelain().filter((l) => l.startsWith("A ")).length, 15);
    assert.equal(existsSync(repo.path(".git/index.lock")), false);
  });

  test("switching repositories waits for a running operation", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const first = Repo.init(join(dir.path, "first")).write("a", "1");
    const second = Repo.init(join(dir.path, "second")).write("b", "1");
    first.git("add", "a");
    fakeBin(first.path(".git/hooks"), { "pre-commit": "sleep 0.5" });
    await server.open(first);
    const commit = server.api("POST", "/api/commit", { message: "slow" });
    await new Promise((done) => setTimeout(done, 150));
    const opened = await server.open(second);
    assert.deepEqual(first.subjects(), ["slow"], "the commit finished first");
    assert.equal(opened.repoPath, second.dir);
    await commit;
    assert.deepEqual(listed(await server.status()), ["unstaged untracked b"]);
  });

  test("a slow operation does not block other requests", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("a", "1");
    repo.git("add", "a");
    fakeBin(repo.path(".git/hooks"), { "pre-commit": "sleep 1" });
    await server.open(repo);
    const commit = server.api("POST", "/api/commit", { message: "slow" });
    await new Promise((done) => setTimeout(done, 100));
    const started = Date.now();
    assert.equal((await server.status()).http, 200);
    assert.ok(Date.now() - started < 500);
    assert.equal((await commit).http, 200);
  });
});

suite("limits", () => {
  test("Git that fills stderr while stdout is open does not deadlock", async () => {
    using dir = tempDir();
    const { clone } = remoteAndClone(dir.path);
    const PATH = fakeBin(join(dir.path, "bin"), {
      git: `case "$*" in *' fetch '*) head -c 3000000 /dev/zero | tr '\\0' 'e' >&2;; esac
PATH='${process.env.PATH}' exec git "$@"`,
    });
    await using server = await Server.start({ env: { PATH } });
    await server.open(clone);
    assert.equal((await server.api("POST", "/api/fetch")).http, 200);
  });

  test(
    "a hung Git is killed at its timeout and reported",
    { timeout: 120_000 },
    async () => {
      using dir = tempDir();
      const repo = Repo.init(join(dir.path, "repo"))
        .write("a", "1")
        .commit("1");
      const slow = join(dir.path, "slow");
      const PATH = fakeBin(join(dir.path, "bin"), {
        git: `case "$*" in *' rev-parse '*) [ -f '${slow}' ] && exec sleep 60;; esac
PATH='${process.env.PATH}' exec git "$@"`,
      });
      // Launched with the repository remembered, so the first refresh is the one
      // that has to resolve the work-tree root (`git rev-parse`) and can hang:
      // after a repository is opened the root is cached and refreshes skip it.
      const home = join(dir.path, "home");
      mkdirSync(join(home, "git-client"), { recursive: true });
      writeFileSync(
        join(home, "git-client", "config.json"),
        JSON.stringify({ lastRepositoryPath: repo.dir }),
      );
      await using server = await Server.start({ env: { PATH }, home });
      writeFileSync(slow, "");
      const started = Date.now();
      const status = await server.status(); // rev-parse has a 5 s timeout
      const seconds = (Date.now() - started) / 1000;
      assert.ok(seconds > 4 && seconds < 8, `${seconds} s`);
      assert.equal(status.open, false);
      assert.equal(status.error, "Opening the repository timed out.");
      assert.deepEqual(server.children(), []);
    },
  );

  test(
    "a helper that Git started ends with it",
    { timeout: 120_000 },
    async () => {
      using dir = tempDir();
      const repo = Repo.init(join(dir.path, "repo"));
      const helper = join(dir.path, "helper");
      // Like git-remote-https on a dead connection: it holds Git's pipes open.
      const PATH = fakeBin(join(dir.path, "bin"), {
        git: `case "$*" in *' rev-parse '*) sleep 60 & echo $! > '${helper}'; wait;; esac
PATH='${process.env.PATH}' exec git "$@"`,
      });
      await using server = await Server.start({ env: { PATH } });
      const started = Date.now();
      const status = await server.open(repo); // rev-parse has a 5 s timeout
      const seconds = (Date.now() - started) / 1000;
      assert.ok(seconds > 4 && seconds < 8, `${seconds} s`);
      assert.equal(status.error, "Opening the repository timed out.");
      const pid = Number(readFileSync(helper, "utf8"));
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    },
  );

  test("a status larger than 16 MB fails instead of looking clean", async () => {
    using dir = tempDir();
    const repo = Repo.init(join(dir.path, "repo")).write("a", "1").commit("1");
    const PATH = fakeBin(join(dir.path, "bin"), {
      git: `case "$*" in *' status '*) exec yes '? some/untracked/file';; esac
PATH='${process.env.PATH}' exec git "$@"`,
    });
    await using server = await Server.start({ env: { PATH } });
    const status = await server.open(repo);
    assert.equal(status.open, false);
    assert.match(status.error ?? "", /too many changes/);
    assert.deepEqual(server.children(), [], "git was stopped");
  });

  test(
    "memory stays bounded while a huge diff is cut off",
    { timeout: LONG },
    async () => {
      using dir = tempDir();
      await using server = await Server.start();
      const line = (c: string) => `${c.repeat(1000)}\n`;
      const repo = Repo.init(dir.path);
      execFileSync(
        "sh",
        ["-c", `yes '${line("a").trim()}' | head -n 200000 > big`],
        { cwd: dir.path },
      );
      repo.commit("one");
      // One changed line of 150 MB: numstat says 1 line, the diff is enormous.
      execFileSync(
        "sh",
        ["-c", "head -c 150000000 /dev/zero | tr '\\0' b > big"],
        { cwd: dir.path },
      );
      await server.open(repo);
      const before = server.peakMemory();
      const diff = await server.diff("big");
      assert.ok(diff.truncated || diff.tooLarge || diff.isBinary);
      const growth = server.peakMemory() - before;
      assert.ok(growth < 64, `grew by ${growth} MiB`);
    },
  );

  test(
    "memory does not grow with the number of Git calls",
    { timeout: LONG },
    async () => {
      using dir = tempDir();
      await using server = await Server.start();
      const repo = Repo.init(dir.path);
      repo.write("a", "one\n");
      repo.commit("one");
      repo.write("a", "two\n");
      await server.open(repo);
      const requests = async (batches: number) => {
        for (let i = 0; i < batches; i++)
          await Promise.all([
            ...Array.from({ length: 5 }, () => server.status()),
            ...Array.from({ length: 5 }, () => server.diff("a")),
          ]);
      };
      await requests(30);
      const before = server.peakMemory();
      await requests(100); // 3000 Git processes
      const growth = server.peakMemory() - before;
      assert.ok(growth < 10, `grew by ${growth} MiB`);
    },
  );

  test(
    "a large file is streamed at the client's pace, not buffered",
    { timeout: LONG },
    async () => {
      using dir = tempDir();
      const file = join(dir.path, "large.bin");
      const size = 300 << 20;
      writeFileSync(file, "");
      truncateSync(file, size);
      await using server = await Server.start({
        env: { GIT_CLIENT_UI_DIR: dir.path },
      });
      const before = server.peakMemory();
      /** Request the file without reading the reply. */
      const download = () => {
        const socket = connect(server.port, "127.0.0.1").pause();
        socket.on("error", () => {});
        socket.write(
          `GET /large.bin HTTP/1.1\r\nHost: x\r\nCookie: ${server.cookie}\r\n\r\n`,
        );
        return socket;
      };
      const stalled = [download(), download()];
      const leaving = download();
      leaving.resume();
      await once(leaving, "data");
      leaving.destroy();
      await sleep(500);
      for (const socket of stalled) socket.destroy();
      // And one that takes all of it.
      const reply = await server.request("GET", "/large.bin");
      assert.equal(reply.bytes.length, size);
      const growth = server.peakMemory() - before;
      assert.ok(growth < 64, `grew by ${growth} MiB`);
    },
  );

  test("no child processes or sockets are left behind", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path)
      .write("a", "1")
      .commit("one")
      .write("a", "2");
    await server.open(repo);
    const descriptors = () =>
      execFileSync("ls", [`/proc/${server.child.pid}/fd`], {
        encoding: "utf8",
      }).split("\n").length;
    await server.status();
    const before = descriptors();
    for (let i = 0; i < 100; i++) await server.diff("a");
    assert.deepEqual(server.children(), []);
    assert.ok(descriptors() <= before + 2, `${before} -> ${descriptors()}`);
  });
});
