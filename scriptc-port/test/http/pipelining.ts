// Requests that arrive together on one connection must all be answered.
//
// ScriptC 0.6.0 answered only the first one, because its parser only runs
// from the socket's read path and stops while a response is unfinished: the
// bytes of the next requests were already read, so nothing ever parsed them
// when the handler answered asynchronously. This app answers every request
// asynchronously. The runtime pack in this project carries the fix (see
// native/README.md), and these tests are what keeps it there: they run
// against any binary, so the original Bun one proves the expectation.
import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";
import { Repo, Server, tempDir } from "../harness.ts";

const CLOSE = 650;

interface Answer {
  text: string;
  /** The connection was still open when the last answer arrived. */
  open: boolean;
}

/**
 * Write these chunks on one connection (`number` = wait that many ms, `string`
 * = write) and collect everything the server sends until nothing arrived for
 * `settle` ms.
 */
function exchange(
  port: number,
  chunks: (string | number)[],
  settle = 400,
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    let text = "";
    let open = true;
    // The answer is complete once nothing more arrives for `settle` ms. While
    // the chunks are still being written, an answer is expected but the
    // exchange is not over.
    let writing = true;
    let timer: NodeJS.Timeout | undefined;
    const armed = () => {
      clearTimeout(timer);
      timer = setTimeout(done, settle);
    };
    const done = () => {
      socket.destroy();
      resolve({ text, open });
    };
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      text += chunk;
      if (!writing) armed();
    });
    socket.on("error", reject);
    socket.on("close", () => {
      open = false;
    });
    socket.on("connect", () => {
      void (async () => {
        for (const chunk of chunks) {
          if (typeof chunk === "number")
            await new Promise((r) => setTimeout(r, chunk));
          else socket.write(chunk);
        }
        writing = false;
        armed();
      })();
    });
  });
}

const count = (text: string, needle: string): number =>
  text.split(needle).length - 1;

/** A GET with the Host a browser sends: the address and the port. */
function get(port: number, path: string, headers = ""): string {
  return `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${headers}\r\n`;
}

test("three requests in one packet get three answers", async () => {
  await using server = await Server.start();
  const { text } = await exchange(server.port, [
    get(server.port, "/api/health").repeat(3),
  ]);
  assert.equal(count(text, "HTTP/1.1 200"), 3, text);
  assert.equal(count(text, '"ok":true'), 3, text);
});

test("ten requests in one packet get ten answers", async () => {
  await using server = await Server.start();
  const { text } = await exchange(server.port, [
    get(server.port, "/api/health").repeat(10),
  ]);
  assert.equal(count(text, "HTTP/1.1 200"), 10, text);
});

test("requests spaced apart share one connection", async () => {
  await using server = await Server.start();
  const { text, open } = await exchange(server.port, [
    get(server.port, "/api/health"),
    40,
    get(server.port, "/api/health"),
    40,
    get(server.port, "/api/health"),
  ]);
  assert.equal(count(text, "HTTP/1.1 200"), 3, text);
  assert.ok(open, "the server kept the connection open");
});

test("a batch after an idle connection is answered", async () => {
  await using server = await Server.start();
  const { text } = await exchange(server.port, [
    get(server.port, "/api/health"),
    CLOSE,
    get(server.port, "/api/health").repeat(2),
  ]);
  assert.equal(count(text, "HTTP/1.1 200"), 3, text);
});

test("a request with a body followed by others is answered in order", async () => {
  using dir = tempDir();
  const repo = Repo.init(`${dir.path}/repo`)
    .write("a.txt", "1")
    .commit("first");
  await using server = await Server.start();
  const cookie = `cookie: ${server.cookie}\r\n`;
  const origin = `origin: ${server.origin}\r\n`;
  const body = JSON.stringify({ path: repo.dir });
  const post =
    `POST /api/open HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\n${cookie}${origin}` +
    `content-type: application/json\r\ncontent-length: ${body.length}\r\n\r\n${body}`;
  const { text } = await exchange(server.port, [
    post + get(server.port, "/api/status", cookie),
  ]);
  assert.equal(count(text, "HTTP/1.1 200"), 2, text);
  const bodies = [...text.matchAll(/\{"open":(true|false)/g)].map(
    (match) => match[1],
  );
  assert.deepEqual(bodies, ["true", "true"], text);
});

test("an unauthorised request in a batch is refused on its own", async () => {
  await using server = await Server.start();
  const cookie = `cookie: ${server.cookie}\r\n`;
  const { text } = await exchange(server.port, [
    get(server.port, "/api/health").repeat(2) +
      get(server.port, "/api/status") +
      get(server.port, "/api/status", cookie),
  ]);
  // Two health answers, one 401 without the cookie, one 200 with it, in order.
  assert.match(text, /200[\s\S]*200[\s\S]*401[\s\S]*200/, text.slice(0, 400));
});
