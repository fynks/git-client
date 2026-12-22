// Command line, single instance, signals, configuration, browser and pickers.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { suite, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import packageJson from "../../package.json" with { type: "json" };
import { fakeBin, PORT_ONLY, Repo, run, Server, tempDir } from "../harness.ts";

const LOCK = "git-client.lock";
const CONFIG = "git-client/config.json";
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

const readIfExists = (path: string) =>
  existsSync(path) ? readFileSync(path, "utf8") : null;

/** Wait until `check` returns something truthy. */
async function until<T>(check: () => T, ms = 3000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ; await sleep(10)) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error("timed out waiting");
  }
}

suite("command line", () => {
  test("--version and -v", async () => {
    for (const flag of ["--version", "-v"]) {
      const { code, stdout, stderr } = await run({ args: [flag] });
      assert.deepEqual(
        [code, stdout, stderr],
        [0, `${packageJson.version}\n`, ""],
      );
    }
  });

  test("--healthcheck with and without Git", async () => {
    const healthy = await run({ args: ["--healthcheck"] });
    assert.equal(healthy.code, 0);
    assert.deepEqual(JSON.parse(healthy.stdout), {
      ok: true,
      version: packageJson.version,
      git: { available: true },
    });
    using dir = tempDir();
    const missing = await run({
      args: ["--healthcheck"],
      env: { PATH: dir.path },
    });
    assert.equal(missing.code, 1);
    assert.equal(JSON.parse(missing.stdout).git.available, false);
  });

  test("the health endpoint answers without a session", async () => {
    await using server = await Server.boot();
    const reply = await server.request("GET", "/api/health", { cookie: null });
    // `features` is optional: this backend lists what it can do beyond the
    // original's protocol, and the shared UI uses only what it finds.
    const { features, ...health } = JSON.parse(reply.text);
    assert.ok(features === undefined || Array.isArray(features));
    assert.deepEqual(health, {
      ok: true,
      version: packageJson.version,
      git: { available: true },
    });
  });

  test("GIT_CLIENT_PORT picks the port; one in use is a clean failure", async () => {
    const blocker = createServer().listen(0, "127.0.0.1");
    await new Promise((done) => blocker.once("listening", done));
    const { port } = blocker.address() as AddressInfo;
    const env = { GIT_CLIENT_PORT: String(port) };
    using home = tempDir();
    const failed = await run({ args: ["--no-open"], env, home: home.path });
    assert.equal(failed.code, 1);
    assert.match(failed.stderr, /^Fatal: .*in use/);
    assert.ok(!existsSync(join(home.path, "git-client.lock")), "no lock left");
    await new Promise((done) => blocker.close(done));
    await using server = await Server.start({ env });
    assert.equal(server.port, port);
  });
});

suite("missing Git", () => {
  test("the server runs and says so", async () => {
    using dir = tempDir();
    await using server = await Server.start({ env: { PATH: dir.path } });
    const status = await server.status();
    assert.deepEqual(
      [status.http, status.open, status.gitAvailable],
      [200, false, false],
    );
    assert.equal(status.error, "Git is not installed.");
    const opened = await server.open(dir.path);
    assert.ok(opened.http >= 400);
  });

  test("a non-executable file named git does not count", async () => {
    using dir = tempDir();
    writeFileSync(join(dir.path, "git"), "not a program");
    const { code } = await run({
      args: ["--healthcheck"],
      env: { PATH: dir.path },
    });
    assert.equal(code, 1);
  });

  test("a git inside the repository is never run through a relative PATH", async () => {
    using dir = tempDir();
    const repo = Repo.init(join(dir.path, "repo")).write("a", "1").commit("1");
    fakeBin(repo.path("bin"), { git: `touch '${dir.path}/pwned'; exit 1` });
    await using server = await Server.start({
      env: { PATH: `bin:${process.env.PATH}` },
    });
    assert.equal((await server.open(repo)).open, true);
    assert.equal(existsSync(join(dir.path, "pwned")), false);
  });
});

suite("single instance", () => {
  test("the lock names the running server and disappears on exit", async () => {
    using dir = tempDir();
    await using server = await Server.start({ home: dir.path });
    const lock = readJson(join(dir.path, LOCK));
    assert.deepEqual([lock.pid, lock.port], [server.child.pid, server.port]);
    assert.ok(!JSON.stringify(lock).includes(server.token));
    await server.stop();
    assert.equal(existsSync(join(dir.path, LOCK)), false);
  });

  test("a second launch defers to the first and opens it in the browser", async () => {
    using dir = tempDir();
    const PATH = fakeBin(join(dir.path, "bin"), {
      "xdg-open": `echo "$@" > '${dir.path}/url'`,
    });
    await using server = await Server.start({ home: dir.path });
    const quiet = await run({ home: dir.path, args: ["--no-open"] });
    assert.deepEqual([quiet.code, quiet.stdout], [0, ""]);
    const second = await run({ home: dir.path, args: [], env: { PATH } });
    assert.equal(second.code, 0);
    const url = await until(() => readIfExists(`${dir.path}/url`));
    assert.equal(url.trim(), `${server.origin}/`, "no token in the URL");
    assert.equal((await server.status()).http, 200);
  });

  test("simultaneous launches leave exactly one server", async () => {
    using dir = tempDir();
    const launches = await Promise.allSettled(
      Array.from({ length: 8 }, () => Server.boot({ home: dir.path })),
    );
    const running = launches.filter((l) => l.status === "fulfilled");
    for (const { value } of running) await value[Symbol.asyncDispose]();
    assert.equal(running.length, 1);
  });

  test("stale and corrupt locks are replaced", async () => {
    using dir = tempDir();
    const lock = join(dir.path, LOCK);
    const killed = await Server.start({ home: dir.path });
    await killed.stop("SIGKILL");
    assert.equal(existsSync(lock), true);
    // A dead process, garbage, and a live process that is not a Git Client.
    const other = createHttpServer((_, res) => res.writeHead(500).end());
    await new Promise<void>((done) => other.listen(0, "127.0.0.1", done));
    const { port } = other.address() as AddressInfo;
    for (const content of [
      readFileSync(lock, "utf8"),
      "garbage",
      "",
      "null",
      '{"pid":"x"}',
      JSON.stringify({ pid: process.pid, port, instanceId: "x" }),
    ]) {
      writeFileSync(lock, content);
      await using server = await Server.start({ home: dir.path });
      assert.equal(readJson(lock).pid, server.child.pid, content);
    }
    other.close();
  });
});

suite("shutdown", () => {
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    test(`${signal} exits with 0 while connections are open`, async () => {
      await using server = await Server.start();
      await server.status(); // leaves a keep-alive connection behind
      const started = Date.now();
      const { code } = await server.stop(signal);
      assert.equal(code, 0);
      assert.ok(Date.now() - started < 1000);
    });
});

suite("configuration", () => {
  test("the last repository is stored under XDG_CONFIG_HOME and reopened", async () => {
    using dir = tempDir();
    const home = join(dir.path, "home");
    const repo = Repo.init(join(dir.path, "repo")).write("a", "1");
    {
      await using server = await Server.start({ home });
      await server.open(repo);
      const config = readJson(join(home, CONFIG));
      assert.equal(config.lastRepositoryPath, repo.dir);
      assert.deepEqual(readdirSync(join(home, "git-client")), ["config.json"]);
      await server.stop();
    }
    {
      await using server = await Server.start({ home });
      assert.equal((await server.status()).repoPath, repo.dir);
      const closed = await server.api("POST", "/api/close");
      assert.equal(closed.open, false);
      assert.equal("lastRepositoryPath" in readJson(join(home, CONFIG)), false);
      await server.stop();
    }
    await using server = await Server.start({ home });
    assert.equal((await server.status()).open, false);
  });

  test("a corrupt configuration is ignored", async () => {
    using dir = tempDir();
    mkdirSync(join(dir.path, "git-client"));
    for (const content of ["{", "null", "[]", '{"lastRepositoryPath":5}']) {
      writeFileSync(join(dir.path, CONFIG), content);
      await using server = await Server.start({ home: dir.path });
      assert.equal((await server.status()).open, false, content);
      await server.stop();
    }
  });

  test("the UI can be served from GIT_CLIENT_UI_DIR, large files included", async () => {
    using dir = tempDir();
    writeFileSync(join(dir.path, "index.html"), "CUSTOM UI");
    const large = Buffer.alloc(5_000_000, "large file ");
    writeFileSync(join(dir.path, "large.js"), large);
    await using server = await Server.start({
      env: { GIT_CLIENT_UI_DIR: dir.path },
    });
    assert.equal((await server.request("GET", "/")).text, "CUSTOM UI");
    assert.equal((await server.request("GET", "/route")).text, "CUSTOM UI");
    const reply = await server.request("GET", "/large.js");
    assert.ok(reply.bytes.equals(large));
    assert.equal(reply.headers["content-length"], String(large.length));
  });

  test("GIT_CLIENT_VITE_URL proxies the UI to a dev server", async () => {
    const vite = createHttpServer((req, res) => {
      res
        .writeHead(200, { "content-type": "text/x-vite" })
        .end(`VITE ${req.url}`);
    });
    await new Promise<void>((done) => vite.listen(0, "127.0.0.1", done));
    const { port } = vite.address() as AddressInfo;
    const env = { GIT_CLIENT_VITE_URL: `http://127.0.0.1:${port}/` };
    await using server = await Server.start({ env });
    const reply = await server.request("GET", "/src/main.tsx");
    assert.deepEqual([reply.status, reply.text], [200, "VITE /src/main.tsx"]);
    assert.equal(reply.headers["content-type"], "text/x-vite");
    vite.closeAllConnections();
    vite.close();
    assert.equal((await server.request("GET", "/")).status, 503);
  });
});

suite("browser and folder pickers", () => {
  test("a first launch opens the token URL; later handlers are tried on failure", async () => {
    using dir = tempDir();
    const PATH = fakeBin(join(dir.path, "bin"), {
      "xdg-open": "exit 3",
      "kde-open": `echo "$@" > '${dir.path}/url'`,
    });
    await using server = await Server.boot({ args: [], env: { PATH } });
    const url = await until(() => readIfExists(`${dir.path}/url`));
    assert.equal(url.trim(), `${server.origin}/?token=${server.token}`);
  });

  test("the native dialog's folder is returned, and cancelling is respected", async () => {
    using dir = tempDir();
    const bin = join(dir.path, "bin");
    const pick = async (scripts: Record<string, string>) => {
      const PATH = fakeBin(bin, {
        kdialog: "exit 127",
        zenity: "exit 127",
        ...scripts,
      });
      await using server = await Server.start({ env: { PATH } });
      const reply = await server.request("POST", "/api/picker", {
        body: { startPath: "/some where" },
      });
      return JSON.parse(reply.text);
    };
    const kdialog = `echo "$@" > '${dir.path}/args'; echo '/picked/ünï folder'`;
    assert.deepEqual(await pick({ kdialog }), { path: "/picked/ünï folder" });
    assert.equal(
      readFileSync(`${dir.path}/args`, "utf8").trim(),
      "--getexistingdirectory /some where",
    );
    assert.deepEqual(await pick({ kdialog: "exit 1" }), { cancelled: true });
  });

  test("zenity is used without kdialog, and the browser picker without both", async () => {
    using dir = tempDir();
    const git = fakeBin(join(dir.path, "git-only"), {
      git: `PATH='${process.env.PATH}' exec git "$@"`,
    }).split(":")[0]!;
    const pick = async (PATH: string) => {
      await using server = await Server.start({ env: { PATH } });
      return JSON.parse(
        (await server.request("POST", "/api/picker", { body: {} })).text,
      );
    };
    assert.deepEqual(await pick(git), { needsBrowserPicker: true });
    fakeBin(join(dir.path, "git-only"), { zenity: "echo /from/zenity" });
    assert.deepEqual(await pick(git), { path: "/from/zenity" });
  });

  test("the browser picker lists folders only, in order", async () => {
    using dir = tempDir();
    for (const name of ["b", "A", "a", "Zed", "éclair", "10", ".hidden"])
      mkdirSync(join(dir.path, name));
    writeFileSync(join(dir.path, "file.txt"), "");
    await using server = await Server.start();
    const list = (path: string) =>
      server.api<{ entries: { name: string; path: string }[] }>(
        "GET",
        `/api/fs/list?${new URLSearchParams({ path })}`,
      );
    const { entries } = await list(dir.path);
    assert.deepEqual(
      entries.map((e) => e.name),
      [".hidden", "10", "a", "A", "b", "éclair", "Zed"],
    );
    assert.ok(entries.every((e) => statSync(e.path).isDirectory()));
    assert.equal((await list("/no/such/path")).http, 404);
    assert.equal((await list(join(dir.path, "file.txt"))).http, 500);
  });
});

suite("exiting when the browser has gone", () => {
  const QUICK = { GIT_CLIENT_EXIT_GRACE_MS: "200" };

  test(
    "the health endpoint advertises the exit feature",
    { skip: !PORT_ONLY },
    async () => {
      await using server = await Server.start();
      const health = await server.api<{ features?: string[] }>(
        "GET",
        "/api/health",
      );
      assert.deepEqual(health.features, [
        "exit-on-close",
        "shutdown",
        "server-info",
      ]);
    },
  );

  test("the dashboard describes the server", { skip: !PORT_ONLY }, async () => {
    await using server = await Server.start();
    const info = await server.api<{
      name: string;
      pid: number;
      port: number;
      uptimeSeconds: number;
      memoryKiB: number;
      limits: { maxBodyBytes: number; keepAliveMs: number };
      host: { localOnly: boolean };
    }>("GET", "/api/server");
    assert.equal(info.http, 200);
    assert.equal(info.port, server.port);
    assert.equal(info.pid, server.child.pid);
    assert.equal(info.host.localOnly, true);
    assert.equal(info.limits.maxBodyBytes, 1024 * 1024);
    assert.equal(info.limits.keepAliveMs, 5000);
    assert.ok(info.memoryKiB > 1024, `${info.memoryKiB} KiB`);
    assert.ok(info.name.includes("Git Client"));
    // Like everything but /api/health, it needs the session.
    const anonymous = await server.request("GET", "/api/server", {
      cookie: null,
    });
    assert.equal(anonymous.status, 401);
  });

  test("the page can stop the server", { skip: !PORT_ONLY }, async () => {
    await using server = await Server.start();
    const lock = join(server.home, LOCK);
    assert.ok(existsSync(lock));
    const reply = await server.api<{ stopping: boolean }>(
      "POST",
      "/api/shutdown",
    );
    // The answer arrives before the process goes away: the page has to know
    // that the stop was accepted.
    assert.deepEqual([reply.http, reply.stopping], [200, true]);
    const exit = await Promise.race([
      server.exit,
      sleep(4000).then(() => null),
    ]);
    assert.ok(exit, "the process exited");
    assert.equal(exit.code, 0);
    assert.equal(readIfExists(lock), null, "the lock file is gone");
  });

  test(
    "a stop needs the session, and this server's origin",
    { skip: !PORT_ONLY },
    async () => {
      await using server = await Server.start();
      const anonymous = await server.request("POST", "/api/shutdown", {
        body: {},
        cookie: null,
      });
      assert.equal(anonymous.status, 401);
      const foreign = await server.request("POST", "/api/shutdown", {
        body: {},
        origin: "http://127.0.0.1:1",
      });
      assert.equal(foreign.status, 403);
      await sleep(200);
      assert.equal((await server.status()).http, 200, "it is still running");
    },
  );

  test("announcing a tab needs the session", { skip: !PORT_ONLY }, async () => {
    await using server = await Server.start({ env: QUICK });
    for (const path of ["/api/hello", "/api/bye"]) {
      const reply = await server.request("POST", path, {
        body: { client: "x" },
        cookie: null,
      });
      assert.deepEqual([path, reply.status], [path, 401]);
    }
    // Neither refusal may end the process.
    await sleep(400);
    assert.equal((await server.status()).http, 200);
  });

  test(
    "the server stays while another tab is open",
    { skip: !PORT_ONLY },
    async () => {
      await using server = await Server.start({ env: QUICK });
      await server.api("POST", "/api/hello", { client: "tab-1" });
      await server.api("POST", "/api/hello", { client: "tab-2" });
      assert.equal(
        (
          await server.api<{ tabs: number }>("POST", "/api/bye", {
            client: "tab-1",
          })
        ).tabs,
        1,
      );
      await sleep(600);
      assert.equal((await server.status()).http, 200, "one tab is still open");
    },
  );

  test(
    "the last tab leaving ends the server and its lock",
    { skip: !PORT_ONLY },
    async () => {
      await using server = await Server.start({ env: QUICK });
      const lock = join(server.home, LOCK);
      assert.ok(existsSync(lock));
      await server.api("POST", "/api/hello", { client: "only-tab" });
      await server.api("POST", "/api/bye", { client: "only-tab" });
      const exit = await Promise.race([
        server.exit,
        sleep(4000).then(() => null),
      ]);
      assert.ok(exit, "the process exited");
      assert.equal(exit.code, 0);
      assert.equal(readIfExists(lock), null, "the lock file is gone");
    },
  );

  test(
    "a request in the grace period keeps the server",
    { skip: !PORT_ONLY },
    async () => {
      await using server = await Server.start({
        env: { GIT_CLIENT_EXIT_GRACE_MS: "700" },
      });
      await server.api("POST", "/api/hello", { client: "tab" });
      await server.api("POST", "/api/bye", { client: "tab" });
      // A reload: the page asks for its status again before the grace is over.
      await sleep(200);
      assert.equal((await server.status()).http, 200);
      await sleep(900);
      assert.equal((await server.status()).http, 200, "the exit was cancelled");
    },
  );

  test(
    "a reload is covered by the grace period",
    { skip: !PORT_ONLY },
    async () => {
      await using server = await Server.start({
        env: { GIT_CLIENT_EXIT_GRACE_MS: "700" },
      });
      await server.api("POST", "/api/hello", { client: "tab" });
      await server.api("POST", "/api/bye", { client: "tab" });
      // The new page load announces itself right away.
      await server.api("POST", "/api/hello", { client: "tab" });
      await sleep(1000);
      assert.equal((await server.status()).http, 200);
    },
  );

  test(
    "silence alone ends it when configured",
    { skip: !PORT_ONLY },
    async () => {
      await using server = await Server.start({
        env: { GIT_CLIENT_IDLE_EXIT_MS: "400" },
      });
      const exit = await Promise.race([
        server.exit,
        sleep(4000).then(() => null),
      ]);
      assert.ok(exit, "the process exited");
      assert.equal(exit.code, 0);
    },
  );

  test(
    "no tab traffic keeps it alive by default",
    { skip: !PORT_ONLY },
    async () => {
      await using server = await Server.start({
        env: { GIT_CLIENT_IDLE_EXIT_MS: "0" },
      });
      await sleep(900);
      assert.equal((await server.status()).http, 200);
    },
  );
});
