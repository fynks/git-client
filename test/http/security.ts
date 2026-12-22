// Authentication, origin checks, path handling and response headers.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { suite, test } from "node:test";
import { fakeBin, Repo, Server, tempDir, PORT_ONLY } from "../harness.ts";

const READS = ["/api/status", "/api/fs/list?path=/", "/api/diff?path=a"];
const MUTATIONS = [
  "/api/open",
  "/api/close",
  "/api/stage",
  "/api/unstage",
  "/api/commit",
  "/api/fetch",
  "/api/pull",
  "/api/push",
  "/api/clone",
  "/api/picker",
];

suite("authentication", () => {
  test("every endpoint except health needs the session cookie", async () => {
    await using server = await Server.start();
    const attempts = [
      null,
      "git_client_session=",
      `git_client_session=${"0".repeat(64)}`,
      `other=${server.cookie.split("=")[1]}`,
    ];
    for (const cookie of attempts) {
      for (const path of READS)
        assert.equal(
          (await server.request("GET", path, { cookie })).status,
          401,
          path,
        );
      for (const path of MUTATIONS)
        assert.equal(
          (await server.request("POST", path, { cookie, body: {} })).status,
          401,
          path,
        );
    }
    assert.equal(
      (await server.request("GET", "/api/health", { cookie: null })).status,
      200,
    );
  });

  test("an unauthenticated mutation changes nothing", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("a", "1");
    await server.open(repo);
    await server.request("POST", "/api/stage", {
      cookie: null,
      body: { path: "a" },
    });
    assert.deepEqual(repo.porcelain(), ["?? a"]);
  });

  test("the launcher token becomes an HttpOnly, SameSite=Strict cookie once", async () => {
    await using server = await Server.boot();
    assert.match(server.token, /^[0-9a-f]{64}$/);
    const url = `/?token=${server.token}`;
    const first = await server.request("GET", url, { cookie: null });
    assert.equal(first.status, 200);
    const [cookie = ""] = first.headers["set-cookie"] ?? [];
    assert.match(cookie, /^git_client_session=[0-9a-f]{64}; /);
    for (const attribute of ["HttpOnly", "SameSite=Strict", "Path=/"])
      assert.ok(cookie.split("; ").includes(attribute), attribute);
    assert.ok(!cookie.includes(server.token), "the token is not the session");
    assert.ok(!first.text.includes(server.token));

    const replay = await server.request("GET", url, { cookie: null });
    assert.equal(replay.status, 401);
    assert.equal(replay.headers["set-cookie"], undefined);
  });

  test("a wrong token is refused, for the page and for assets", async () => {
    await using server = await Server.start();
    for (const path of [
      "/",
      "/?token=",
      "/?token=wrong",
      `/?token=${"0".repeat(64)}`,
      "/favicon.svg",
      "/assets/x.js",
    ]) {
      const reply = await server.request("GET", path, { cookie: null });
      assert.deepEqual([path, reply.status], [path, 401]);
      assert.equal(reply.headers["set-cookie"], undefined);
    }
  });

  test("tokens and sessions differ between launches", async () => {
    await using a = await Server.start();
    await using b = await Server.start();
    assert.notEqual(a.token, b.token);
    assert.notEqual(a.cookie, b.cookie);
    assert.equal(
      (await b.request("GET", "/api/status", { cookie: a.cookie })).status,
      401,
    );
  });

  test("reloading the page keeps the session and the open repository", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    await server.open(Repo.init(dir.path).write("a", "1"));
    for (let i = 0; i < 3; i++) {
      const page = await server.request("GET", "/");
      assert.equal(page.status, 200);
      assert.match(page.text, /<div id="root">/);
      const status = await server.status();
      assert.deepEqual([status.repoPath, status.files.length], [dir.path, 1]);
    }
  });
});

suite("cross-origin requests", () => {
  test(
    "the other loopback name is the same origin",
    { skip: !PORT_ONLY },
    async () => {
      // localhost and 127.0.0.1 reach the same server, so a mutation from the
      // other one is not cross-origin; a different port still is.
      using dir = tempDir();
      await using server = await Server.start();
      await server.open(Repo.init(dir.path).write("a", "1"));
      for (const origin of [
        `http://localhost:${server.port}`,
        `http://127.0.0.1:${server.port}`,
        `http://[::1]:${server.port}`,
      ]) {
        const reply = await server.request("POST", "/api/stage", {
          origin,
          body: { path: "a" },
        });
        assert.deepEqual([origin, reply.status], [origin, 200]);
      }
    },
  );

  test(
    "a trusted proxy name is the origin it forwards",
    { skip: !PORT_ONLY },
    async () => {
      // GIT_CLIENT_TRUSTED_HOSTS is the explicit configuration for a reverse
      // proxy: the proxy's name is answered, and its Origin is accepted.
      using dir = tempDir();
      await using server = await Server.start({
        env: { GIT_CLIENT_TRUSTED_HOSTS: "git.example, preview.example" },
      });
      await server.open(Repo.init(dir.path).write("a", "1"));
      const reply = await server.request("POST", "/api/stage", {
        origin: "https://git.example",
        headers: { host: "git.example" },
        body: { path: "a" },
      });
      assert.equal(reply.status, 200);
      // A name that is not trusted is still refused, with and without a session.
      const refused = await server.request("POST", "/api/stage", {
        origin: "https://other.example",
        headers: { host: "other.example" },
        body: { path: "a" },
      });
      assert.equal(refused.status, 403);
      assert.equal(JSON.parse(refused.text).code, "bad_host");
    },
  );

  test("mutations need this server's own Origin", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    const repo = Repo.init(dir.path).write("a", "1");
    await server.open(repo);
    const origins = [
      null,
      "null",
      "http://evil.example",
      `http://evil.example:${server.port}`,
      `http://127.0.0.1:${server.port + 1}`,
      `http://127.0.0.1:${server.port}.evil.example`,
      `http://localhost.evil.example:${server.port}`,
    ];
    for (const origin of origins) {
      for (const path of MUTATIONS) {
        const reply = await server.request("POST", path, {
          origin,
          body: { path: "a" },
        });
        assert.deepEqual([origin, path, reply.status], [origin, path, 403]);
      }
      if (origin === null) continue;
      const read = await server.request("GET", "/api/status", { origin });
      assert.equal(read.status, 403, `read from ${origin}`);
    }
    assert.deepEqual(repo.porcelain(), ["?? a"]);
    assert.equal((await server.status()).open, true);
  });

  test("no CORS headers are ever sent", async () => {
    await using server = await Server.start();
    for (const method of ["GET", "POST", "OPTIONS"]) {
      const reply = await server.request(method, "/api/status", {
        origin: "http://evil.example",
        headers: { "access-control-request-method": "POST" },
      });
      const cors = Object.keys(reply.headers).filter((h) =>
        h.startsWith("access-control"),
      );
      assert.deepEqual(cors, []);
      assert.notEqual(reply.status, 200);
    }
  });
});

suite("host names", () => {
  test("a foreign name is refused, even with a session and a matching Origin", async () => {
    await using server = await Server.start();
    const status = async (method: string, path: string, host: string) => {
      const origin = `http://${host}`;
      const headers = { host };
      const body = method === "POST" ? {} : undefined;
      const reply = await server.request(method, path, {
        headers,
        origin,
        body,
      });
      return reply.status;
    };
    for (const name of ["127.0.0.1", "localhost", "[::1]"])
      assert.equal(
        await status("GET", "/api/status", `${name}:${server.port}`),
        200,
        name,
      );
    for (const host of [
      "evil.example",
      `evil.example:${server.port}`,
      "127.0.0.1.evil.example",
      "x.localhost",
    ]) {
      for (const path of ["/", "/api/health", "/api/status"])
        assert.equal(await status("GET", path, host), 403, `${host} ${path}`);
      assert.equal(await status("POST", "/api/close", host), 403, host);
    }
  });

  test("any name is accepted when the server is exposed on purpose", async () => {
    const headers = { host: "proxy.example" };
    for (const options of [
      { env: { GIT_CLIENT_HOST: "0.0.0.0" } },
      { args: ["--no-open", "--dev"] },
    ]) {
      await using server = await Server.start(options);
      const reply = await server.request("GET", "/api/status", { headers });
      assert.equal(reply.status, 200, JSON.stringify(options));
    }
  });
});

suite("static files", () => {
  test("the page and its assets are served with security headers", async () => {
    await using server = await Server.start();
    const page = await server.request("GET", "/");
    const script = /src="(\/assets\/[^"]+\.js)"/.exec(page.text)![1]!;
    const style = /href="(\/assets\/[^"]+\.css)"/.exec(page.text)![1]!;
    for (const [path, type] of [
      ["/", "text/html"],
      [script, "text/javascript"],
      [style, "text/css"],
      ["/favicon.svg", "image/svg+xml"],
    ]) {
      const { status, headers, bytes } = await server.request("GET", path!);
      assert.equal(status, 200, path);
      assert.ok(headers["content-type"]?.startsWith(type!), path);
      assert.equal(Number(headers["content-length"]), bytes.length);
      const csp = String(headers["content-security-policy"]);
      assert.match(csp, /default-src 'self'/);
      assert.match(csp, /script-src 'self'(;|$)/);
      assert.match(csp, /frame-ancestors 'none'/);
      assert.equal(headers["x-content-type-options"], "nosniff");
      assert.equal(headers["x-frame-options"], "DENY");
      assert.equal(headers["referrer-policy"], "no-referrer");
      // Only names that contain a hash of the content may be kept for good.
      const immutable = path!.startsWith("/assets/");
      assert.equal(
        headers["cache-control"],
        immutable ? "public, max-age=31536000, immutable" : "no-cache",
      );
    }
  });

  test("API responses cannot be rendered or sniffed", async () => {
    await using server = await Server.start();
    const { headers } = await server.request("GET", "/api/status");
    assert.equal(headers["content-security-policy"], "default-src 'none'");
    assert.equal(headers["x-content-type-options"], "nosniff");
    assert.match(headers["content-type"] ?? "", /^application\/json/);
  });

  test("traversal never leaves the UI root, embedded or on disk", async () => {
    using dir = tempDir();
    const ui = join(dir.path, "ui");
    mkdirSync(ui);
    mkdirSync(join(dir.path, "ui-private"));
    writeFileSync(join(ui, "index.html"), "UI-INDEX");
    writeFileSync(join(dir.path, "secret.txt"), "TOP-SECRET");
    writeFileSync(join(dir.path, "ui-private/secret.txt"), "TOP-SECRET");
    const paths = [
      "/../secret.txt",
      "/%2e%2e/secret.txt",
      "/..%2fsecret.txt",
      "/%2e%2e%2fsecret.txt",
      "/..%2fui-private%2fsecret.txt",
      "/assets/..%2f..%2fsecret.txt",
      "/..%5csecret.txt",
      "/%252e%252e%252fsecret.txt",
      "//etc/passwd",
      "/..%2f..%2f..%2f..%2f..%2f..%2fetc%2fpasswd",
      "/%2fetc%2fpasswd",
      "/file:%2f%2f%2fetc%2fpasswd",
    ];
    for (const env of [{}, { GIT_CLIENT_UI_DIR: ui }]) {
      await using server = await Server.start({ env });
      for (const path of paths) {
        const { text } = await server.request("GET", path);
        assert.doesNotMatch(text, /TOP-SECRET|root:.*:0:0:/, path);
      }
    }
  });

  test("malformed escapes and NUL bytes do not crash the server", async () => {
    await using server = await Server.start();
    for (const path of ["/%zz", "/%", "/%c3%28"])
      assert.equal((await server.request("GET", path)).status, 200, path);
    for (const path of ["/%00", "/assets/%00.js"])
      assert.equal((await server.request("GET", path)).status, 403, path);
    assert.equal((await server.status()).http, 200);
  });
});

suite("malicious repository paths", () => {
  test("stage and diff cannot reach outside the repository", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    writeFileSync(join(dir.path, "secret.txt"), "TOP-SECRET");
    const repo = Repo.init(join(dir.path, "repo")).write("a", "1").commit("1");
    await server.open(repo);
    for (const path of [
      "../secret.txt",
      join(dir.path, "secret.txt"),
      "/etc/passwd",
      "a/../../secret.txt",
    ]) {
      const diff = await server.request(
        "GET",
        `/api/diff?${new URLSearchParams({ path })}`,
      );
      assert.doesNotMatch(diff.text, /TOP-SECRET|root:.*:0:0:/, path);
      const stage = await server.api("POST", "/api/stage", { path });
      assert.equal(stage.http, 400, path);
    }
    assert.deepEqual(repo.porcelain(), []);
  });

  test("an untracked symlink shows its target path, not the file behind it", async () => {
    using dir = tempDir();
    await using server = await Server.start();
    writeFileSync(join(dir.path, "secret.txt"), "TOP-SECRET");
    const repo = Repo.init(join(dir.path, "repo"));
    symlinkSync("../secret.txt", repo.path("link"));
    await server.open(repo);
    const { diff } = await server.diff("link");
    assert.doesNotMatch(diff, /TOP-SECRET/);
    assert.match(diff, /^\+\.\.\/secret\.txt$/m);
  });
});

suite("process and network exposure", () => {
  test("only the loopback interface accepts connections", async () => {
    await using server = await Server.start();
    const reachable = (host: string) => {
      const { promise, resolve } = Promise.withResolvers<boolean>();
      const socket = connect({ port: server.port, host, timeout: 1000 });
      socket.on("connect", () => resolve(true));
      for (const event of ["error", "timeout"])
        socket.on(event, () => resolve(false));
      return promise.finally(() => socket.destroy());
    };
    assert.equal(await reachable("127.0.0.1"), true);
    const others = Object.values(networkInterfaces())
      .flatMap((list) => list ?? [])
      .filter((address) => !address.internal && address.family === "IPv4");
    for (const { address } of others)
      assert.equal(await reachable(address), false, address);
  });

  test("Git runs with argument arrays, literal pathspecs and no prompts", async () => {
    using dir = tempDir();
    const log = join(dir.path, "calls");
    const PATH = fakeBin(join(dir.path, "bin"), {
      // One write per call: Git runs several times in parallel.
      git: `call=$(printf '%s|' "$GIT_TERMINAL_PROMPT" "$@")
printf '%s\\n' "$call" >> '${log}'
PATH='${process.env.PATH}' exec git "$@"`,
    });
    await using server = await Server.start({ env: { PATH } });
    const repo = Repo.init(join(dir.path, "repo")).write("a; echo b", "1");
    await server.open(repo);
    await server.api("POST", "/api/stage", { path: "a; echo b" });
    await server.api("POST", "/api/commit", { message: "secret message" });
    const calls = readFileSync(log, "utf8").trim().split("\n");
    for (const call of calls) assert.match(call, /^0\|--literal-pathspecs\|/);
    assert.ok(calls.includes("0|--literal-pathspecs|add|-A|--|a; echo b|"));
    assert.ok(calls.includes("0|--literal-pathspecs|commit|-F|-|"));
    assert.ok(!calls.some((call) => call.includes("secret message")));
  });

  test("the authentication bypass is opt-in and announces itself", async () => {
    await using normal = await Server.start();
    assert.equal(
      (await normal.request("GET", "/api/status", { cookie: null })).status,
      401,
    );
    await using dev = await Server.start({ args: ["--no-open", "--dev"] });
    assert.equal(
      (await dev.request("GET", "/api/status", { cookie: null })).status,
      200,
    );
    assert.match(dev.output.stderr, /WARNING: dev mode/);
  });
});
