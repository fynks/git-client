// CLI entry point: token generation, single-instance lock, server bootstrap,
// and system-browser launch.
import { join } from "node:path";
import { homedir } from "node:os";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { APP_VERSION } from "./version";
import { buildApp, type ServerContext } from "./app";
import { generateToken } from "./security";
import { readPreferences } from "./preferences";
import { embeddedUiRoot } from "./static";
import { isGitAvailable } from "./git";

interface CliFlags {
  version: boolean;
  healthcheck: boolean;
  noOpen: boolean;
  openOnly: boolean;
  dev: boolean;
}

function parseArgs(argv: string[]): CliFlags {
  const flags: CliFlags = {
    version: false,
    healthcheck: false,
    noOpen: false,
    openOnly: false,
    dev: false,
  };
  for (const a of argv) {
    if (a === "--version" || a === "-v") flags.version = true;
    else if (a === "--healthcheck") flags.healthcheck = true;
    else if (a === "--no-open") flags.noOpen = true;
    else if (a === "--open-only") flags.openOnly = true;
    else if (a === "--dev" || a === "--no-auth") flags.dev = true;
  }
  return flags;
}

function lockDir(): string {
  const base =
    process.env.XDG_RUNTIME_DIR ||
    process.env.XDG_CACHE_HOME ||
    join(homedir(), ".cache");
  return base;
}

function lockPath(): string {
  return join(lockDir(), "git-client.lock");
}

interface LockData {
  pid: number;
  port: number;
  instanceId: string;
}

function readLock(): LockData | null {
  try {
    const raw = readFileSync(lockPath(), "utf8");
    const data = JSON.parse(raw);
    if (typeof data.pid === "number" && typeof data.port === "number")
      return data as LockData;
  } catch {
    /* no lock */
  }
  return null;
}

async function isInstanceAlive(lock: LockData): Promise<boolean> {
  // PID must still be alive.
  if (!existsSync(`/proc/${lock.pid}`)) return false;
  // Port must answer the public health endpoint.
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 800);
    const res = await fetch(`http://127.0.0.1:${lock.port}/api/health`, {
      signal: ctrl.signal,
    });
    clearTimeout(t);
    return res.ok;
  } catch {
    return false;
  }
}

function writeLock(data: LockData): void {
  const dir = lockDir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(lockPath(), JSON.stringify(data));
}

function removeLock(): void {
  try {
    rmSync(lockPath(), { force: true });
  } catch {
    /* ignore */
  }
}

async function openBrowser(url: string): Promise<void> {
  const candidates = ["xdg-open", "kde-open", "kioclient exec"];
  for (const cmd of candidates) {
    const parts = cmd.split(" ");
    // Bun.spawn does not throw when the binary is missing; it returns a process
    // that exits with a nonzero code. Probe with Bun.which first.
    const bin = Bun.which(parts[0]);
    if (!bin) continue;
    try {
      const proc = Bun.spawn([bin, ...parts.slice(1), url], {
        stdout: "ignore",
        stderr: "ignore",
      });
      // A successful launch returns 0 (or keeps running); an immediate nonzero
      // exit (e.g. no display) means this handler can't open it — try the next.
      const code = await Promise.race([
        proc.exited,
        new Promise<number>((res) => setTimeout(() => res(-1), 1500)),
      ]);
      if (code === 0 || code === -1) return;
    } catch {
      /* try next */
    }
  }
}

async function printHealth(): Promise<number> {
  const gitAvailable = await isGitAvailable();
  const out = {
    ok: gitAvailable,
    version: APP_VERSION,
    git: { available: gitAvailable },
  };
  process.stdout.write(JSON.stringify(out, null, 2) + "\n");
  return gitAvailable ? 0 : 1;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));

  if (args.version) {
    process.stdout.write(`${APP_VERSION}\n`);
    return 0;
  }
  if (args.healthcheck) {
    return printHealth();
  }

  const existing = readLock();
  if (existing && (await isInstanceAlive(existing))) {
    if (args.noOpen) {
      // Another instance is running; nothing to do.
      return 0;
    }
    // Defer to the running instance.
    openBrowser(`http://127.0.0.1:${existing.port}/`);
    return 0;
  }

  // Start a fresh server.
  const token = generateToken();
  const session = generateToken();
  const devMode = args.dev || process.env.GIT_CLIENT_DEV === "1";
  if (devMode) {
    console.warn(
      "WARNING: dev mode is on — authentication and origin checks are disabled.",
    );
  }
  const prefs = readPreferences();
  const ctx: ServerContext = {
    token,
    session,
    viteUrl: process.env.GIT_CLIENT_VITE_URL || null,
    uiRoot: process.env.GIT_CLIENT_UI_DIR || embeddedUiRoot(),
    defaultRemote: "origin",
    repoPath: prefs.lastRepositoryPath ?? null,
    devMode,
    repoMeta: null,
  };

  const app = buildApp(ctx);
  // Default to the loopback only. GIT_CLIENT_HOST=0.0.0.0 may be set to expose
  // the server behind a local reverse proxy / preview tunnel; never the default.
  const host = process.env.GIT_CLIENT_HOST || "127.0.0.1";
  const portArg = process.env.GIT_CLIENT_PORT
    ? Number.parseInt(process.env.GIT_CLIENT_PORT, 10)
    : 0;
  const server = Bun.serve({
    port: Number.isFinite(portArg) ? portArg : 0,
    hostname: host,
    fetch: app.fetch,
  });
  const port = server.port ?? 0;

  const instanceId = token.slice(0, 12);
  writeLock({ pid: process.pid ?? 0, port, instanceId });

  console.log(
    `Git Client is running at http://127.0.0.1:${port}/?token=${token}`,
  );

  const shutdown = () => {
    removeLock();
    try {
      server.stop(true);
    } catch {
      /* ignore */
    }
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.on("exit", removeLock);

  if (args.openOnly || !args.noOpen) {
    void openBrowser(`http://127.0.0.1:${port}/?token=${token}`);
  }

  // Keep the event loop alive.
  await new Promise<void>(() => {});
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    process.stderr.write(`Fatal: ${err?.message ?? err}\n`);
    process.exit(1);
  });
