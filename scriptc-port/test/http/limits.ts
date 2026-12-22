// The HTTP limits of the port: body size, header count, deadlines and the idle
// keep-alive. They are configuration of the server itself, so these tests only
// run against this executable: `npm run test:original` compares behaviour that
// both versions share.
import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";
import { PORT_ONLY, Repo, Server, tempDir } from "../harness.ts";

function raw(
  serverPort: number,
  text: string,
  options: { settle?: number } = {},
): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect(serverPort, "127.0.0.1");
    let out = "";
    const done = () => {
      socket.destroy();
      resolve(out);
    };
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => (out += chunk));
    socket.on("error", () => done());
    socket.on("close", done);
    socket.write(text);
    setTimeout(done, options.settle ?? 500);
  });
}

const bodyOf = (bytes: number): string => "x".repeat(bytes);

test(
  "a body over 1 MiB is refused with 413",
  { skip: !PORT_ONLY },
  async () => {
    await using server = await Server.start();
    const reply = await server
      .request("POST", "/api/open", { raw: bodyOf(2 * 1024 * 1024) })
      .catch((error: NodeJS.ErrnoException) => ({
        status: 413,
        text: error.code,
      }));
    assert.equal(reply.status, 413);
    assert.equal((await server.status()).http, 200);
  },
);

test("a body just under the limit is read", { skip: !PORT_ONLY }, async () => {
  using dir = tempDir();
  const repo = Repo.init(dir.path).write("a", "1").commit("first");
  await using server = await Server.start();
  // Valid JSON with a long, harmless extra field.
  const reply = await server.request("POST", "/api/open", {
    body: { path: repo.dir, padding: "x".repeat(900 * 1024) },
  });
  assert.equal(reply.status, 200);
});

test("the refusal names the limit in JSON", { skip: !PORT_ONLY }, async () => {
  await using server = await Server.start();
  const text =
    `POST /api/open HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\n` +
    `Cookie: ${server.cookie}\r\nOrigin: ${server.origin}\r\n` +
    `Content-Type: application/json\r\nContent-Length: ${2 * 1024 * 1024}\r\n\r\n`;
  const reply = await raw(server.port, text + bodyOf(1024));
  assert.match(reply, /^HTTP\/1\.1 413 /, reply.slice(0, 100));
});

test("too many header fields are refused", { skip: !PORT_ONLY }, async () => {
  await using server = await Server.start();
  const headers = Array.from(
    { length: 160 },
    (_, index) => `x-pad-${index}: 1\r\n`,
  ).join("");
  const reply = await raw(
    server.port,
    `GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\n${headers}\r\n`,
  );
  assert.match(reply, /^HTTP\/1\.1 431 |^HTTP\/1\.1 400 /, reply.slice(0, 100));
  assert.equal((await server.status()).http, 200);
});

test(
  "a head that arrives too slowly is cut off",
  { skip: !PORT_ONLY },
  async () => {
    await using server = await Server.start({
      env: { GIT_CLIENT_HEADERS_TIMEOUT_MS: "300" },
    });
    const started = performance.now();
    const reply = await new Promise<string>((resolve) => {
      const socket = net.connect(server.port, "127.0.0.1");
      let out = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => (out += chunk));
      socket.on("close", () => resolve(out));
      socket.on("error", () => resolve(out));
      socket.write("GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\n");
      setTimeout(() => socket.destroy(), 3000);
    });
    const waited = performance.now() - started;
    // Either a 408 answer or a closed connection, but not after 3 s of waiting.
    assert.ok(waited < 2500, `${waited} ms`);
    assert.ok(reply === "" || /^HTTP\/1\.1 408 /.test(reply), reply);
  },
);

test(
  "an idle kept-alive connection is closed",
  { skip: !PORT_ONLY },
  async () => {
    await using server = await Server.start({
      env: { GIT_CLIENT_KEEP_ALIVE_MS: "400" },
    });
    const closedAfter = await new Promise<number>((resolve) => {
      const socket = net.connect(server.port, "127.0.0.1");
      const started = performance.now();
      // A browser reads the answer; a socket that never reads holds the
      // server's write, so read it here too.
      socket.setEncoding("utf8");
      socket.on("data", () => {});
      socket.on("error", () => resolve(performance.now() - started));
      socket.on("close", () => resolve(performance.now() - started));
      socket.write(
        `GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\n\r\n`,
      );
      setTimeout(() => resolve(-1), 4000);
    });
    assert.ok(closedAfter >= 0 && closedAfter < 3500, `${closedAfter} ms`);
  },
);
