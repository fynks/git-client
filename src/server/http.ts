// HTTP on node:http: JSON bodies with a cap, replies as a discriminated union,
// files streamed at the client's pace. No router class: `app.ts` dispatches.
import { createReadStream } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";

const num = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

/** Bodies are JSON commands (a path, a message): 1 MiB is far above any need. */
export const MAX_BODY_BYTES = num("GIT_CLIENT_MAX_BODY_BYTES", 1 << 20);

/** Socket limits for a local single-user server. */
export const LIMITS = {
  maxHeadersCount: num("GIT_CLIENT_MAX_HEADERS", 100),
  headersTimeout: num("GIT_CLIENT_HEADERS_TIMEOUT_MS", 10_000),
  requestTimeout: num("GIT_CLIENT_REQUEST_TIMEOUT_MS", 30_000),
  keepAliveTimeout: num("GIT_CLIENT_KEEP_ALIVE_MS", 5_000),
};

export type Headers = Readonly<Record<string, string>>;

/** Every reply the server can make; `send` is the only code that writes one. */
export type Reply = { status: number; headers?: Headers } & (
  | { type: "json"; data: unknown }
  | { type: "text"; text: string }
  | { type: "bytes"; body: Buffer }
  | { type: "file"; path: string; size: number }
);

/** The same reply with more headers: the UI adds its policy this way. */
export const withHeaders = (reply: Reply, headers: Headers): Reply => ({
  ...reply,
  headers: { ...reply.headers, ...headers },
});

const API_HEADERS: Headers = {
  "content-type": "application/json; charset=utf-8",
  "content-security-policy": "default-src 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

export const json = (data: unknown, status = 200): Reply => ({
  type: "json",
  status,
  data,
});
export const errorReply = (
  message: string,
  status = 400,
  code?: string,
): Reply => json({ error: message, code }, status);
export const text = (body: string, status: number): Reply => ({
  type: "text",
  status,
  text: body,
});
export const bytes = (
  body: Buffer,
  status: number,
  headers: Headers,
): Reply => ({
  type: "bytes",
  status,
  headers,
  body,
});

/** Thrown by a handler or by body reading; the dispatcher turns it into a reply. */
export class HttpError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface Req {
  readonly method: string;
  readonly url: URL;
  /** A request header, lower-cased; the first value when it repeats. */
  header(name: string): string | undefined;
  /** The JSON object in the body, or `{}` when absent or malformed. */
  json(): Promise<Record<string, unknown>>;
}

const tooLarge = (): HttpError =>
  new HttpError(
    413,
    `The request body is larger than ${MAX_BODY_BYTES} bytes.`,
    "body_too_large",
  );

function parseObject(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** A request body, read once, capped, and parsed as an object. */
function readJson(message: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    if (Number(message.headers["content-length"] ?? "0") > MAX_BODY_BYTES) {
      reject(tooLarge());
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    message.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) reject(tooLarge());
      else chunks.push(chunk);
    });
    message.on("end", () =>
      resolve(parseObject(Buffer.concat(chunks).toString("utf8"))),
    );
    message.on("error", reject);
    message.on("close", () => reject(new Error("The request was aborted.")));
  });
}

export function makeRequest(message: IncomingMessage, url: URL): Req {
  let body: Promise<Record<string, unknown>> | null = null;
  return {
    method: message.method ?? "GET",
    url,
    header: (name) => {
      const value = message.headers[name.toLowerCase()];
      return Array.isArray(value) ? value[0] : value;
    },
    json: () => (body ??= readJson(message)),
  };
}

/** Stream a file, and never faster than the client reads it. */
function sendFile(res: import("node:http").ServerResponse, path: string): void {
  const stream = createReadStream(path);
  stream.on("data", (chunk) => {
    if (!res.write(chunk)) {
      stream.pause();
      res.once("drain", () => stream.resume());
    }
  });
  stream.on("end", () => res.end());
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy());
}

function send(
  res: import("node:http").ServerResponse,
  reply: Reply,
  withBody: boolean,
): void {
  res.statusCode = reply.status;
  const headers =
    reply.type === "json"
      ? { ...API_HEADERS, ...reply.headers }
      : (reply.headers ?? {});
  for (const [name, value] of Object.entries(headers))
    res.setHeader(name, value);
  switch (reply.type) {
    case "json": {
      const body = JSON.stringify(reply.data);
      res.setHeader("content-length", Buffer.byteLength(body));
      res.end(withBody ? body : undefined);
      return;
    }
    case "text":
      res.setHeader("content-type", "text/plain; charset=UTF-8");
      res.setHeader("content-length", Buffer.byteLength(reply.text));
      res.end(withBody ? reply.text : undefined);
      return;
    case "bytes":
      res.setHeader("content-length", reply.body.length);
      res.end(withBody ? reply.body : undefined);
      return;
    case "file":
      res.setHeader("content-length", reply.size);
      if (withBody) sendFile(res, reply.path);
      else res.end();
      return;
  }
}

export type Handler = (req: Req) => Promise<Reply>;

/** Listen; port 0 asks the system for a free one. */
export function listen(
  handle: Handler,
  port: number,
  hostname: string,
): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createServer((message, res) => {
      const withBody = message.method !== "HEAD";
      const target = message.url ?? "/";
      const url = URL.parse(
        target.startsWith("/")
          ? `http://${message.headers.host ?? hostname}${target}`
          : target,
      );
      // Two Host headers are ambiguous, and RFC 9112 requires 400; node:http
      // does not check. A URL that does not parse is refused the same way.
      if (!url || (message.headersDistinct.host?.length ?? 0) > 1) {
        send(res, text("400 Bad Request", 400), withBody);
        return;
      }
      handle(makeRequest(message, url))
        .then((reply) => send(res, reply, withBody))
        .catch(() => {
          if (res.headersSent) res.destroy();
          else send(res, text("500 Internal Server Error", 500), withBody);
        });
    });
    // Read by the runtime's parser for every message on a kept-alive socket.
    server.maxHeadersCount = LIMITS.maxHeadersCount;
    server.headersTimeout = LIMITS.headersTimeout;
    server.requestTimeout = LIMITS.requestTimeout;
    server.keepAliveTimeout = LIMITS.keepAliveTimeout;
    server.on("error", reject);
    server.listen(port, hostname, () => {
      const address = server.address();
      resolve({
        server,
        port: typeof address === "object" && address ? address.port : port,
      });
    });
  });
}
