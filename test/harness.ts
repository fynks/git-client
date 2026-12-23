// Drives the compiled executable over real HTTP against real Git repositories.
// The executable is a black box: set GIT_CLIENT_BIN to test another build.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { request, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { DiffResult, RepoStatus } from "../src/shared/types.ts";
import { BINARY as BUILT } from "../scripts/paths.ts";

export const BINARY = resolve(process.env.GIT_CLIENT_BIN ?? BUILT);

/** Isolates Git from the machine's configuration and fixes the author. */
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

export const tempDir = () => mkdtempDisposableSync(join(tmpdir(), "gcs-"));

/** A real repository. Assertions compare against what Git itself reports. */
export class Repo {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }

  static init(dir: string, branch = "main"): Repo {
    mkdirSync(dir, { recursive: true });
    const repo = new Repo(dir);
    repo.git("init", "--quiet", "--initial-branch", branch);
    return repo;
  }

  git(...args: string[]): string {
    return execFileSync("git", args, {
      cwd: this.dir,
      env: { ...process.env, ...GIT_ENV },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 256 * 1024 * 1024,
    });
  }

  path(name: string): string {
    return join(this.dir, name);
  }

  write(name: string, content: string | Uint8Array): this {
    mkdirSync(dirname(this.path(name)), { recursive: true });
    writeFileSync(this.path(name), content);
    return this;
  }

  read(name: string): string {
    return readFileSync(this.path(name), "utf8");
  }

  commit(message: string): this {
    this.git("add", "--all");
    this.git("commit", "--quiet", "--message", message);
    return this;
  }

  head(ref = "HEAD"): string {
    return this.git("rev-parse", ref).trim();
  }

  /** Every commit subject, newest first. */
  subjects(ref = "HEAD"): string[] {
    return this.git("log", "--format=%s", ref).trim().split("\n");
  }

  /** Git's own view of the work tree, for asserting on what the API reports. */
  porcelain(): string[] {
    return this.git("status", "--porcelain=v1", "-z", "--untracked-files=all")
      .split("\0")
      .filter(Boolean);
  }
}

/** A bare remote with one commit on `branch`, and a clone of it. */
export function remoteAndClone(
  root: string,
  branch = "main",
): { bare: Repo; clone: Repo } {
  const seed = Repo.init(join(root, "seed"), branch);
  seed.write("README.md", "# Example\n").commit("Initial commit");
  seed.git("clone", "--quiet", "--bare", seed.dir, join(root, "remote.git"));
  const bare = new Repo(join(root, "remote.git"));
  seed.git("remote", "add", "origin", bare.dir);
  seed.git("fetch", "--quiet", "origin");
  seed.git("clone", "--quiet", bare.dir, join(root, "clone"));
  return { bare, clone: new Repo(join(root, "clone")) };
}

/** A directory of fake programs to put on PATH. */
export function fakeBin(dir: string, scripts: Record<string, string>): string {
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(scripts)) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  }
  return `${dir}:${process.env.PATH}`;
}

/** The line a server prints once it listens. */
const LAUNCH_URL = /http:\/\/127\.0\.0\.1:(\d+)\/\?token=([0-9a-f]+)/;

export interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
  bytes: Buffer;
}

export interface RequestOptions {
  headers?: Record<string, string>;
  body?: unknown;
  raw?: Uint8Array;
  /** Session cookie; `null` sends none. */
  cookie?: string | null;
  /** Origin header; `null` sends none. This server's own origin by default on
   *  everything except GET, as a browser sends it. */
  origin?: string | null;
}

export interface StartOptions {
  args?: string[];
  env?: NodeJS.ProcessEnv;
  /** Holds the lock and the configuration; shared by relaunches. */
  home?: string;
  /** Let it open the browser; put a fake `xdg-open` on PATH first. */
  open?: boolean;
}

/** Start the executable; the caller decides whether to wait for its URL. */
export function spawnServer(options: StartOptions = {}): {
  child: ChildProcess;
  output: { stdout: string; stderr: string };
} {
  const home = options.home ?? tempDir().path;
  const output = { stdout: "", stderr: "" };
  const args = [
    ...(options.open ? [] : ["--no-open"]),
    ...(options.args ?? []),
  ];
  const child = spawn(BINARY, args, {
    env: {
      ...process.env,
      ...GIT_ENV,
      XDG_RUNTIME_DIR: home,
      XDG_CONFIG_HOME: home,
      ...options.env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
    output.stdout += chunk;
  });
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    output.stderr += chunk;
  });
  return { child, output };
}

export class Server implements AsyncDisposable {
  readonly child: ChildProcess;
  readonly exit: Promise<{
    code: number | null;
    stdout: string;
    stderr: string;
  }>;
  readonly port: number;
  readonly token: string;
  readonly origin: string;
  cookie = "";
  readonly output: { stdout: string; stderr: string };

  private constructor(
    child: ChildProcess,
    output: { stdout: string; stderr: string },
    port: number,
    token: string,
  ) {
    this.child = child;
    this.output = output;
    this.port = port;
    this.token = token;
    this.origin = `http://127.0.0.1:${port}`;
    this.exit = new Promise((done, fail) => {
      child.on("error", fail);
      child.on("close", (code) => done({ code, ...output }));
    });
    this.exit.catch(() => {});
  }

  /** Start a server and sign in the way the browser does. */
  static async start(options: StartOptions = {}): Promise<Server> {
    const server = await Server.boot(options);
    const reply = await server.request("GET", `/?token=${server.token}`, {
      cookie: null,
    });
    server.cookie = reply.headers["set-cookie"]?.[0]?.split(";")[0] ?? "";
    return server;
  }

  /** Start a server without exchanging the token. */
  static async boot(options: StartOptions = {}): Promise<Server> {
    const { child, output } = spawnServer(options);
    for (;;) {
      if (child.exitCode !== null)
        throw new Error(
          `The server exited with ${child.exitCode}: ${output.stderr}`,
        );
      const match = LAUNCH_URL.exec(output.stdout);
      if (match) return new Server(child, output, Number(match[1]), match[2]!);
      await sleep(2);
    }
  }

  request(
    method: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<Reply> {
    const headers: Record<string, string> = { ...options.headers };
    const cookie = options.cookie === undefined ? this.cookie : options.cookie;
    if (cookie) headers.cookie = cookie;
    const origin =
      options.origin === undefined && method !== "GET"
        ? this.origin
        : options.origin;
    if (origin) headers.origin = origin;
    let payload = options.raw;
    if (options.body !== undefined) {
      payload = new TextEncoder().encode(JSON.stringify(options.body));
      headers["content-type"] ??= "application/json";
    }
    if (payload !== undefined)
      headers["content-length"] ??= String(payload.length);
    return new Promise((done, fail) => {
      const req = request(
        { host: "127.0.0.1", port: this.port, method, path, headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("error", fail);
          res.on("end", () => {
            const bytes = Buffer.concat(chunks);
            done({
              status: res.statusCode ?? 0,
              headers: res.headers,
              text: bytes.toString(),
              bytes,
            });
          });
        },
      );
      req.on("error", fail);
      req.end(payload);
    });
  }

  /** Call the JSON API; the body is parsed and the status kept as `http`. */
  async api<T = RepoStatus & { error?: string; code?: string }>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<T & { http: number }> {
    const reply = await this.request(method, path, { body });
    return { ...(JSON.parse(reply.text) as T), http: reply.status };
  }

  open = (repo: Repo | string) =>
    this.api("POST", "/api/open", {
      path: typeof repo === "string" ? repo : repo.dir,
    });
  status = () => this.api("GET", "/api/status");
  diff = (path: string, staged = false) =>
    this.api<DiffResult & { error?: string }>(
      "GET",
      `/api/diff?${new URLSearchParams({ path, staged: staged ? "1" : "0" })}`,
    );

  async stop(
    signal: NodeJS.Signals = "SIGTERM",
  ): Promise<{ code: number | null }> {
    this.child.kill(signal);
    return this.exit;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    if (this.child.exitCode === null && this.child.signalCode === null)
      await this.stop("SIGKILL");
  }
}
