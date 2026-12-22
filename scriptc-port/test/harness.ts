// Drives a compiled Git Client executable over real HTTP, against real Git
// repositories. The executable is a black box: set GIT_CLIENT_BIN to run the
// same tests against another build, such as the original Bun one.
import {
  execFileSync,
  spawn,
  spawnSync,
  type ChildProcess,
} from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { request, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { DiffResult, RepoStatus } from "../../src/shared/types.ts";
import { PORT_BINARY } from "../scripts/paths.ts";

export const BINARY = resolve(process.env.GIT_CLIENT_BIN ?? PORT_BINARY);
/** False when the suite runs against another build (`npm run test:original`). */
export const PORT_ONLY = process.env.GIT_CLIENT_BIN === undefined;
if (!existsSync(BINARY))
  throw new Error(`${BINARY} does not exist. Run \`npm run build\` first.`);

/** Isolates Git from the machine's configuration and fixes the author. */
export const GIT_ENV = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

export const tempDir = () => mkdtempDisposableSync(join(tmpdir(), "gcs-"));

// ---------------------------------------------------------------------------
// Repositories
// ---------------------------------------------------------------------------

export class Repo {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  /** `git init`, on a fixed branch name so host defaults do not matter. */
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

  /** What Git itself reports: the reference for every assertion on state. */
  porcelain(): string[] {
    return this.git("status", "--porcelain=v1", "-z", "--untracked-files=all")
      .split("\0")
      .filter(Boolean);
  }

  head(ref = "HEAD"): string {
    return this.git("rev-parse", ref).trim();
  }

  subjects(ref = "HEAD"): string[] {
    return this.git("log", "--format=%s", ref).trim().split("\n");
  }
}

/** A bare remote with one commit on `branch`, and a clone of it. */
export function remoteAndClone(
  root: string,
  branch = "main",
): { bare: Repo; seed: Repo; clone: Repo } {
  const seed = Repo.init(join(root, "seed"), branch);
  seed.write("README.md", "# Example\n").commit("Initial commit");
  seed.git("clone", "--quiet", "--bare", seed.dir, join(root, "remote.git"));
  const bare = new Repo(join(root, "remote.git"));
  seed.git("remote", "add", "origin", bare.dir);
  seed.git("fetch", "--quiet", "origin");
  seed.git("branch", "--quiet", "--set-upstream-to", `origin/${branch}`);
  seed.git("clone", "--quiet", bare.dir, join(root, "clone"));
  return { bare, seed, clone: new Repo(join(root, "clone")) };
}

// ---------------------------------------------------------------------------
// Server process
// ---------------------------------------------------------------------------

export interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
  bytes: Buffer;
}

export interface RequestOptions {
  headers?: Record<string, string>;
  body?: unknown;
  /** Send this exact body instead of JSON. */
  raw?: string | Uint8Array;
  /** Session cookie; `null` sends none. */
  cookie?: string | null;
  /** Origin header; `null` sends none. Defaults to the server's own origin on
   *  everything except GET, as a browser does. */
  origin?: string | null;
}

export interface StartOptions {
  /** The executable to run instead of BINARY. */
  binary?: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
  /** Directory for the lock and the configuration; shared by relaunches. */
  home?: string;
}

export interface Exit {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

/** The line a server prints once it listens. */
export const LAUNCH_URL = /http:\/\/127\.0\.0\.1:(\d+)\/\?token=([0-9a-f]+)/;

/** Run the executable to completion. */
export async function run(options: StartOptions = {}): Promise<Exit> {
  using home = tempDir();
  return await launch({ home: home.path, ...options }).exit;
}

export function launch(options: StartOptions): {
  child: ChildProcess;
  exit: Promise<Exit>;
  output: { stdout: string; stderr: string };
} {
  const child = spawn(options.binary ?? BINARY, options.args ?? [], {
    env: {
      ...process.env,
      ...GIT_ENV,
      XDG_RUNTIME_DIR: options.home,
      XDG_CONFIG_HOME: options.home,
      ...options.env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output = { stdout: "", stderr: "" };
  child.stdout.setEncoding("utf8").on("data", (s) => (output.stdout += s));
  child.stderr.setEncoding("utf8").on("data", (s) => (output.stderr += s));
  const { promise, resolve: done, reject } = Promise.withResolvers<Exit>();
  child.on("error", reject);
  child.on("close", (code, signal) => done({ code, signal, ...output }));
  return { child, exit: promise, output };
}

export class Server implements AsyncDisposable {
  readonly child: ChildProcess;
  readonly exit: Promise<Exit>;
  readonly output: { stdout: string; stderr: string };
  readonly port: number;
  readonly token: string;
  readonly origin: string;
  readonly home: string;
  cookie = "";
  readonly #cleanup: DisposableStack;

  private constructor(
    process: ReturnType<typeof launch>,
    home: string,
    port: number,
    token: string,
    cleanup: DisposableStack,
  ) {
    this.child = process.child;
    this.exit = process.exit;
    this.output = process.output;
    this.home = home;
    this.port = port;
    this.token = token;
    this.origin = `http://127.0.0.1:${port}`;
    this.#cleanup = cleanup;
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
    const cleanup = new DisposableStack();
    const home = options.home ?? cleanup.use(tempDir()).path;
    const process = launch({ args: ["--no-open"], ...options, home });
    const exited = process.exit.then(({ code, stderr }) => {
      throw new Error(`The server exited with ${code}: ${stderr}`);
    });
    exited.catch(() => {});
    for (;;) {
      const match = LAUNCH_URL.exec(process.output.stdout);
      if (match)
        return new Server(process, home, Number(match[1]), match[2]!, cleanup);
      await Promise.race([sleep(2), exited]);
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
      payload = JSON.stringify(options.body);
      headers["content-type"] ??= "application/json";
    }
    // Node.js sends the body of a DELETE unframed unless the length is given.
    if (payload !== undefined)
      headers["content-length"] ??= String(Buffer.byteLength(payload));
    const { promise, resolve: done, reject } = Promise.withResolvers<Reply>();
    const req = request(
      { host: "127.0.0.1", port: this.port, method, path, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => {
          const bytes = Buffer.concat(chunks);
          done({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: bytes.toString("utf8"),
            bytes,
          });
        });
      },
    );
    req.on("error", reject);
    req.end(payload);
    return promise;
  }

  /** Call the JSON API; the body is parsed and the status kept. */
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

  /** Child processes of the server that are still alive. */
  children(): string[] {
    // ps exits with 1 when there are none.
    const args = ["-o", "pid=,args=", "--ppid", `${this.child.pid}`];
    return spawnSync("ps", args, { encoding: "utf8" })
      .stdout.split("\n")
      .filter(Boolean);
  }

  /** The most memory the server has used so far, in MiB. */
  peakMemory(): number {
    const status = readFileSync(`/proc/${this.child.pid}/status`, "utf8");
    return Number(/VmHWM:\s+(\d+)/.exec(status)?.[1]) / 1024;
  }

  async stop(signal: NodeJS.Signals = "SIGTERM"): Promise<Exit> {
    this.child.kill(signal);
    return this.exit;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    if (this.child.exitCode === null && this.child.signalCode === null)
      await this.stop("SIGKILL");
    this.#cleanup.dispose();
  }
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

/** "section kind path" for every entry of a status, in the order returned. */
export const listed = (status: RepoStatus): string[] =>
  status.files.map((f) => `${f.section} ${f.kind} ${f.path}`);
