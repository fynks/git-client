// The program: flags, the single-instance lock, tab presence for the dashboard,
// and the browser launch.
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { APP_VERSION, createApp, type Ctx, type Presence } from "./app.ts";
import { isGitAvailable } from "./git.ts";
import { listen } from "./http.ts";
import { createRepoState, jsonField, readPreferences } from "./repo.ts";
import { generateToken, isLocalHostName, parseHostList } from "./security.ts";
import { embeddedUiRoot } from "./ui.ts";

const numberFrom = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return process.env[name] && Number.isFinite(value) && value >= 0
    ? value
    : fallback;
};

// ---------------------------------------------------------------------------
// Presence: counts open browser tabs for the dashboard. The server is a
// service, so closing every tab never stops it; only /api/shutdown or a signal
// ends the process.
// ---------------------------------------------------------------------------

function createPresence(onStop: (reason: string) => void): Presence {
  const tabs = new Set<string>();
  return {
    stop: (reason) => onStop(reason),
    count: () => tabs.size,
    hello: (id) => {
      if (id) tabs.add(id);
    },
    bye: (id) => {
      tabs.delete(id);
    },
  };
}

// ---------------------------------------------------------------------------
// Single instance: the lock is created exclusively (`wx`), so two launches can
// never both win, and a stale one is replaced only while it is unchanged. It
// also carries the current launcher token, so a later launch can sign a browser
// in again after its cookie is gone; hence it is readable by its owner only.
// ---------------------------------------------------------------------------

interface Lock {
  pid: number;
  port: number;
  instanceId: string;
  /** Unspent launcher token; empty until the server listens. */
  token: string;
}

const lockDir = (): string =>
  process.env.XDG_RUNTIME_DIR ||
  process.env.XDG_CACHE_HOME ||
  join(homedir(), ".cache");
const lockPath = (): string => join(lockDir(), "git-client.lock");

const readLockText = (): string | null => {
  try {
    return readFileSync(lockPath(), "utf8");
  } catch {
    return null;
  }
};

/** Validate the lock's fields before trusting their types. */
function parseLock(data: unknown): Lock | null {
  const pid = jsonField(data, "pid");
  const port = jsonField(data, "port");
  if (typeof pid !== "number" || typeof port !== "number") return null;
  const instanceId = jsonField(data, "instanceId");
  const token = jsonField(data, "token");
  return {
    pid,
    port,
    instanceId: typeof instanceId === "string" ? instanceId : "",
    token: typeof token === "string" ? token : "",
  };
}

function readLock(): Lock | null {
  const raw = readLockText();
  if (raw === null) return null;
  try {
    return parseLock(JSON.parse(raw));
  } catch {
    return null; // a corrupt lock is stale by definition
  }
}

/** The owner is alive if its process exists and its port answers health. */
async function alive(lock: Lock): Promise<boolean> {
  if (!existsSync(`/proc/${lock.pid}`)) return false;
  if (lock.port === 0) return true; // still starting
  try {
    return (
      await fetch(`http://127.0.0.1:${lock.port}/api/health`, {
        signal: AbortSignal.timeout(800),
      })
    ).ok;
  } catch {
    return false;
  }
}

let heldId: string | null = null;

async function acquireLock(lock: Lock): Promise<boolean> {
  mkdirSync(lockDir(), { recursive: true });
  for (let attempt = 0; attempt < 8; attempt++) {
    const before = readLockText();
    try {
      writeFileSync(lockPath(), JSON.stringify(lock), {
        flag: "wx",
        mode: 0o600,
      });
      heldId = lock.instanceId;
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const owner = readLock();
      if (owner && (await alive(owner))) return false;
      // Stale or unreadable: remove only if unchanged, so a lock another
      // process has just created is never deleted.
      if (readLockText() === before) rmSync(lockPath(), { force: true });
    }
  }
  return false;
}

/** Publish the bound port and the current token, as long as the lock is still
 *  ours. Renamed into place: a launch that read a half-written lock would take
 *  it for a stale one and delete it. */
function publishLock(port: number, token: string): void {
  try {
    const existing = readLock();
    if (existing && existing.instanceId !== heldId) return;
    const next = `${lockPath()}.${process.pid}`;
    rmSync(next, { force: true }); // `mode` applies only to a new file
    writeFileSync(
      next,
      JSON.stringify({ pid: process.pid, port, instanceId: heldId, token }),
      { flag: "wx", mode: 0o600 },
    );
    renameSync(next, lockPath());
  } catch {
    /* best effort */
  }
}

function removeLock(): void {
  const existing = readLock();
  if (existing && heldId && existing.instanceId === heldId)
    rmSync(lockPath(), { force: true });
}

/** Another instance owns the lock: wait briefly for its port. */
async function waitForPort(): Promise<Lock | null> {
  for (let i = 0; i < 20; i++) {
    const lock = readLock();
    if (lock && lock.port > 0) return lock;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return readLock();
}

// ---------------------------------------------------------------------------

const launchUrl = (port: number, token: string): string =>
  `http://127.0.0.1:${port}/${token ? `?token=${token}` : ""}`;

const HANDLERS: [string, string[]][] = [
  ["xdg-open", []],
  ["kde-open", []],
  ["kioclient", ["exec"]],
];

/** True when the handler exits 0 or is still running after 1.5 s; an immediate
 *  failure (no display) means the next one is tried. */
function startHandler(bin: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: "ignore" });
    const timer = setTimeout(() => resolve(true), 1500);
    child.on("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

async function openBrowser(url: string): Promise<void> {
  const path = (process.env.PATH ?? "").split(":");
  for (const [command, args] of HANDLERS) {
    const bin = path
      .map((dir) => join(dir, command))
      .find((file) => existsSync(file));
    if (bin && (await startHandler(bin, [...args, url]))) return;
  }
}

async function healthcheck(): Promise<number> {
  const available = await isGitAvailable();
  process.stdout.write(
    `${JSON.stringify({ ok: available, version: APP_VERSION, git: { available } }, null, 2)}\n`,
  );
  return available ? 0 : 1;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  if (argv.includes("--version") || argv.includes("-v")) {
    process.stdout.write(`${APP_VERSION}\n`);
    return 0;
  }
  if (argv.includes("--healthcheck")) return healthcheck();
  const noOpen = argv.includes("--no-open");
  const openOnly = argv.includes("--open-only");
  const devMode =
    argv.includes("--dev") ||
    argv.includes("--no-auth") ||
    process.env.GIT_CLIENT_DEV === "1";

  const token = generateToken();
  const session = generateToken();
  const instanceId = token.slice(0, 12);
  const lock: Lock = { pid: process.pid, port: 0, instanceId, token: "" };
  if (!(await acquireLock(lock))) {
    if (noOpen) return 0; // another instance is running: nothing to do
    const owner = await waitForPort();
    if (owner && owner.port > 0) {
      // With its token: the browser may have no valid cookie any more.
      await openBrowser(launchUrl(owner.port, owner.token));
      return 0;
    }
    process.stderr.write(
      "Another Git Client instance is starting; try again shortly.\n",
    );
    return 1;
  }
  process.on("exit", removeLock);

  if (devMode)
    console.warn(
      "WARNING: dev mode is on — authentication and origin checks are disabled.",
    );
  const host = process.env.GIT_CLIENT_HOST || "127.0.0.1";
  const port = numberFrom("GIT_CLIENT_PORT", 0);

  const ctx: Ctx = {
    token,
    onTokenRotated: (next) => publishLock(ctx.port, next),
    session,
    devMode,
    localOnly: isLocalHostName(host),
    allowedHosts: parseHostList(process.env.GIT_CLIENT_TRUSTED_HOSTS),
    uiRoot: process.env.GIT_CLIENT_UI_DIR || embeddedUiRoot(),
    viteUrl: process.env.GIT_CLIENT_VITE_URL || null,
    port: 0,
    presence: {
      hello: () => {},
      bye: () => {},
      stop: () => {},
      count: () => 0,
    },
    features: ["tab-presence", "shutdown", "server-info"],
    state: createRepoState(readPreferences().lastRepositoryPath ?? null),
  };

  // The exit path: stop accepting, let in-flight answers finish, then end. The
  // close callback runs as soon as the last connection is gone — usually a few
  // milliseconds, since the answer to the request that asked for the exit is the
  // last thing on the wire — and 250 ms is the ceiling for one that lingers.
  let shutDown = false;
  const shutdown = (reason?: string): void => {
    if (shutDown) return;
    shutDown = true;
    if (reason) console.log(`Git Client is exiting: ${reason}.`);
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      server.closeAllConnections();
      process.exit(0); // removes the lock through the "exit" handler
    };
    server.close(finish);
    server.closeIdleConnections();
    setTimeout(() => server.closeIdleConnections(), 10).unref();
    setTimeout(finish, 250).unref();
  };
  ctx.presence = createPresence((reason) => shutdown(reason));

  const { server, port: boundPort } = await listen(createApp(ctx), port, host);
  ctx.port = boundPort; // origins are derived from the port actually bound
  publishLock(boundPort, token);

  const url = launchUrl(boundPort, token);
  console.log(`Git Client is running at ${url}`);
  process.on("SIGINT", () => shutdown());
  process.on("SIGTERM", () => shutdown());
  if (openOnly || !noOpen) void openBrowser(url);

  await new Promise<void>(() => {}); // keep the event loop alive
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    process.stderr.write(
      `Fatal: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  });
