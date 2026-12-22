// Local stand-ins for real Git transports, so every kind of clone URL is
// exercised without a network: smart HTTP(S) through `git http-backend`,
// `git daemon` for git://, and an ssh command that runs the remote side here.
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect, createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fakeBin } from "./harness.ts";

/** A minimal CGI bridge to `git http-backend`. */
function httpBackend(root: string, authorize: boolean) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    if (authorize) {
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="git"' }).end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    const cgi = spawn("git", ["http-backend"], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: decodeURIComponent(url.pathname),
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: req.method,
        CONTENT_TYPE: req.headers["content-type"] ?? "",
        HTTP_CONTENT_ENCODING: req.headers["content-encoding"] ?? "",
        GIT_PROTOCOL: String(req.headers["git-protocol"] ?? ""),
      },
      stdio: ["pipe", "pipe", "ignore"],
    });
    req.pipe(cgi.stdin);
    const chunks: Buffer[] = [];
    cgi.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    cgi.on("close", () => {
      const output = Buffer.concat(chunks);
      const end = output.indexOf("\r\n\r\n");
      for (const line of output.subarray(0, end).toString().split("\r\n")) {
        const [name = "", value = ""] = line.split(": ");
        if (name === "Status") res.statusCode = Number.parseInt(value, 10);
        else res.setHeader(name, value);
      }
      res.end(output.subarray(end + 4));
    });
  };
}

interface Transport extends AsyncDisposable {
  url: string;
}

/** Serve `root` over http or https (self-signed). `authorize` demands
 *  credentials that nobody has. */
export async function serveHttp(
  root: string,
  options: { tls?: boolean; authorize?: boolean } = {},
): Promise<Transport> {
  const handler = httpBackend(root, options.authorize ?? false);
  let server;
  if (options.tls) {
    const key = join(root, "key.pem");
    const cert = join(root, "cert.pem");
    // prettier-ignore
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
    server = createHttpsServer(
      { key: readFileSync(key), cert: readFileSync(cert) },
      handler,
    );
  } else server = createHttpServer(handler);
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const { port } = server.address() as AddressInfo;
  return {
    url: `${options.tls ? "https" : "http"}://127.0.0.1:${port}`,
    [Symbol.asyncDispose]: async () => {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}

/** `git daemon` on a free port. */
export async function serveGit(root: string): Promise<Transport> {
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((done) => probe.once("listening", done));
  const { port } = probe.address() as AddressInfo;
  await new Promise((done) => probe.close(done));
  const daemon = spawn(
    "git",
    // prettier-ignore
    ["daemon", "--export-all", "--reuseaddr", "--listen=127.0.0.1", `--port=${port}`, `--base-path=${root}`, root],
    { stdio: "ignore", detached: true },
  );
  for (let up = false; !up; await sleep(10)) {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const socket = connect(port, "127.0.0.1", () => resolve(true));
    socket.on("error", () => resolve(false));
    up = await promise;
    socket.destroy();
  }
  return {
    url: `git://127.0.0.1:${port}`,
    // `git daemon` runs as a child of `git`, so stop the whole group.
    [Symbol.asyncDispose]: async () => {
      process.kill(-daemon.pid!, "SIGKILL");
    },
  };
}

/** PATH with an `ssh` that records its arguments and runs the command it is
 *  given on this machine, as sshd would on the remote one. */
export function fakeSsh(dir: string): { PATH: string; log: string } {
  const log = join(dir, "ssh.log");
  const PATH = fakeBin(dir, {
    ssh: `echo "$@" >> '${log}'
while [ $# -gt 1 ]; do shift; done
exec sh -c "$1"`,
  });
  return { PATH, log };
}
