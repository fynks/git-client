// The HTTP layer, on node:http: exact routes, a fallback for every other GET,
// JSON bodies with a size limit, and replies.
//
// It replaces Hono and Bun.serve and keeps the parts of `app` and `c.req` that
// app.ts uses. Hono 5.0.3 is outside the native subset of ScriptC 0.6.0: the
// build refuses it with `--node-islands=off` (SC8002), and without that flag
// its default router and `c.json`/`c.text` fail at run time.
import { createReadStream } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";

/** The default `maxRequestBodySize` of Bun.serve; node:http has no limit. */
const MAX_BODY_BYTES = 128 * 1024 * 1024;

export interface Reply {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  /** A file to stream instead of `body`, and its size. */
  file?: { path: string; size: number };
}

export function plainText(message: string, status: number): Reply {
  const headers = { "content-type": "text/plain; charset=UTF-8" };
  return { status, headers, body: Buffer.from(message) };
}

class BodyTooLargeError extends Error {}

function parseObject(text: string): Record<string, unknown> {
  try {
    return (JSON.parse(text) as Record<string, unknown> | null) ?? {};
  } catch {
    return {};
  }
}

class RouteRequest {
  readonly method: string;
  readonly url: URL;
  readonly #message: IncomingMessage;

  constructor(message: IncomingMessage, url: URL) {
    this.method = message.method ?? "GET";
    this.url = url;
    this.#message = message;
  }

  header(name: "cookie" | "origin" | "content-length"): string | undefined {
    return this.#message.headers[name];
  }

  query(name: string): string | undefined {
    return this.url.searchParams.get(name) ?? undefined;
  }

  /** The JSON object in the body, or `{}` when it is absent or malformed. */
  json(): Promise<Record<string, unknown>> {
    const { promise, resolve, reject } =
      Promise.withResolvers<Record<string, unknown>>();
    let chunks: Buffer[] = [];
    // The declared size counts first, so an oversized upload is not read.
    let size = Number(this.header("content-length") ?? "0");
    if (size > MAX_BODY_BYTES) {
      reject(new BodyTooLargeError());
      return promise;
    }
    size = 0;
    this.#message.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
      else {
        chunks = [];
        reject(new BodyTooLargeError());
      }
    });
    this.#message.on("end", () => {
      resolve(parseObject(Buffer.concat(chunks).toString("utf8")));
    });
    // The client went away. After "end" the promise is settled and this does
    // nothing.
    this.#message.on("error", reject);
    this.#message.on("close", () => {
      reject(new Error("The request was aborted."));
    });
    return promise;
  }
}

export interface Context {
  req: RouteRequest;
}

type Handler = (c: Context) => Promise<Reply>;
type Guard = (c: Context) => Reply | null;

/** Escapes are decoded before matching, so `/api/%73tatus` is `/api/status`
 *  and cannot slip past a route's own checks. */
function decodePath(path: string): string {
  if (!path.includes("%")) return path;
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

export class Router {
  readonly #routes = new Map<string, Handler>();
  #fallback: Handler | null = null;
  #guard: Guard = () => null;

  /** Runs before every request; a reply from it ends the request there. */
  use(guard: Guard): void {
    this.#guard = guard;
  }

  /** Register a GET route; "*" handles every GET without a route of its own. */
  get(path: string, handler: Handler): void {
    if (path === "*") this.#fallback = handler;
    else this.#routes.set(`GET ${path}`, handler);
  }

  post(path: string, handler: Handler): void {
    this.#routes.set(`POST ${path}`, handler);
  }

  async handle(req: RouteRequest): Promise<Reply> {
    // HEAD runs the GET route; `send` drops the body.
    const method = req.method === "HEAD" ? "GET" : req.method;
    const refused = this.#guard({ req });
    if (refused) return refused;
    const handler =
      this.#routes.get(`${method} ${decodePath(req.url.pathname)}`) ??
      (method === "GET" ? this.#fallback : null);
    if (!handler) return plainText("404 Not Found", 404);
    try {
      return await handler({ req });
    } catch (err) {
      if (err instanceof BodyTooLargeError)
        return {
          status: 413,
          headers: { connection: "close" },
          body: Buffer.alloc(0),
        };
      console.error(err);
      return plainText("Internal Server Error", 500);
    }
  }
}

function send(res: ServerResponse, reply: Reply, withBody: boolean): void {
  res.statusCode = reply.status;
  for (const name of Object.keys(reply.headers))
    res.setHeader(name, reply.headers[name] ?? "");
  const file = reply.file;
  res.setHeader("content-length", file ? file.size : reply.body.length);
  if (!withBody) res.end();
  else if (!file) res.end(reply.body);
  else sendFile(res, file.path);
}

/** Stream a file no faster than the client reads it, so memory use does not
 *  grow with its size. (ScriptC cannot `pipe` into a ServerResponse.) */
function sendFile(res: ServerResponse, path: string): void {
  const stream = createReadStream(path);
  stream.on("data", (chunk: string | Buffer) => {
    if (!res.write(chunk)) stream.pause();
  });
  res.on("drain", () => {
    stream.resume();
  });
  stream.on("end", () => {
    res.end();
  });
  // The status is already sent, so a failed read can only cut the reply off.
  stream.on("error", () => {
    res.destroy();
  });
  res.on("close", () => {
    stream.destroy();
  });
}

/** Serve the routes; port 0 asks the system for a free one. */
export function listen(
  app: Router,
  port: number,
  hostname: string,
): Promise<{ server: Server; port: number }> {
  const { promise, resolve, reject } = Promise.withResolvers<{
    server: Server;
    port: number;
  }>();
  const server = createServer((message, res) => {
    const target = message.url ?? "/";
    // HTTP/1.0 clients may omit Host; proxies may send an absolute URL.
    const url = URL.parse(
      target.startsWith("/")
        ? `http://${message.headers.host ?? hostname}${target}`
        : target,
    );
    const withBody = message.method !== "HEAD";
    // Two Host headers are ambiguous; RFC 9112 requires 400, node:http does not
    // check.
    const hosts = message.headersDistinct.host?.length ?? 0;
    if (!url || hosts > 1)
      send(res, plainText("400 Bad Request", 400), withBody);
    else
      void app
        .handle(new RouteRequest(message, url))
        .then((reply) => send(res, reply, withBody));
  });
  server.on("error", reject);
  server.listen(port, hostname, () => {
    const address = server.address();
    const bound = typeof address === "object" && address ? address.port : port;
    resolve({ server, port: bound });
  });
  return promise;
}
