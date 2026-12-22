// The program: flags, the single-instance lock, the presence protocol that ends
// the server when the browser has gone, and the browser launch.
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { APP_VERSION, createApp, type Ctx, type Presence } from "./app.ts";
import { isGitAvailable } from "./git.ts";
import { listen } from "./http.ts";
import { createRepoState, readPreferences } from "./repo.ts";
import { generateToken, isLocalHostName, parseHostList } from "./security.ts";
import { embeddedUiRoot } from "./ui.ts";

const numberFrom = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return process.env[name] && Number.isFinite(value) && value >= 0
    ? value
    : fallback;
};

// ---------------------------------------------------------------------------
// Presence: the last browser tab closing ends the server.
//
//   1. A page announces itself (`POST /api/hello`) with an id it makes up.
//   2. It says goodbye with `navigator.sendBeacon("/api/bye")` when unloaded.
//   3. With no tab left, the server waits a grace period (a reload sends its
//      bye before its hello) and exits, unless a tab appears or any
//      authenticated request arrives first.
//   4. Optionally, silence for a long time also ends it (off by default).
//
// No polling, no heartbeats: two messages per page lifetime.
// ---------------------------------------------------------------------------

function createPresence(
  graceMs: number,
  idleMs: number,
  onExit: (reason: string) => void,
): Presence {
  const tabs = new Set<string>();
  let grace: ReturnType<typeof setTimeout> | null = null;
  let idle: ReturnType<typeof setTimeout> | null = null;
  let exited = false;

  const fire = (reason: string): void => {
    if (exited) return;
    exited = true;
    if (grace !== null) clearTimeout(grace);
    if (idle !== null) clearTimeout(idle);
    grace = idle = null;
    onExit(reason);
  };
  const armIdle = (): void => {
    if (idle !== null) clearTimeout(idle);
    idle = null;
    if (idleMs > 0 && !exited)
      idle = setTimeout(
        () => fire(`nothing heard for ${Math.round(idleMs / 1000)} s`),
        idleMs,
      );
  };
  const touch = (): void => {
    if (grace !== null) clearTimeout(grace);
    grace = null;
    armIdle();
  };
  armIdle();

  return {
    touch,
    stop: (reason) => fire(reason),
    count: () => tabs.size,
    hello: (id) => {
      if (!id) return;
      tabs.add(id);
      touch();
    },
    bye: (id) => {
      tabs.delete(id);
      armIdle();
      if (tabs.size > 0 || exited) return;
      if (grace !== null) clearTimeout(grace);
      if (graceMs <= 0) fire("the last browser tab closed");
      else
        grace = setTimeout(() => fire("the last browser tab closed"), graceMs);
    },
  };
}

// ---------------------------------------------------------------------------
// Single instance: the lock is created exclusively (`wx`), so two launches can
// never both win, and a stale one is replaced only while it is unchanged.
// ---------------------------------------------------------------------------

interface Lock {
  pid: number;
  port: number;
  instanceId: string;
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

function readLock(): Lock | null {
  const raw = readLockText();
  if (raw === null) return null;
  try {
    const data = JSON.parse(raw) as Partial<Lock>;
    if (typeof data.pid !== "number" || typeof data.port !== "number")
      return null;
    return {
      pid: data.pid,
      port: data.port,
      instanceId: data.instanceId ?? "",
    };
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
      writeFileSync(lockPath(), JSON.stringify(lock), { flag: "wx" });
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

/** Publish the bound port, as long as the lock is still ours. */
function publishPort(port: number): void {
  try {
    const existing = readLock();
    if (existing && existing.instanceId !== heldId) return;
    writeFileSync(
      lockPath(),
      JSON.stringify({ pid: process.pid, port, instanceId: heldId }),
    );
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
  if (!(await acquireLock({ pid: process.pid, port: 0, instanceId }))) {
    if (noOpen) return 0; // another instance is running: nothing to do
    const owner = await waitForPort();
    if (owner && owner.port > 0) {
      await openBrowser(`http://127.0.0.1:${owner.port}/`);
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
    session,
    devMode,
    localOnly: isLocalHostName(host),
    allowedHosts: parseHostList(process.env.GIT_CLIENT_TRUSTED_HOSTS),
    uiRoot: process.env.GIT_CLIENT_UI_DIR || embeddedUiRoot(),
    viteUrl: process.env.GIT_CLIENT_VITE_URL || null,
    port: 0,
    presence: {
      touch: () => {},
      hello: () => {},
      bye: () => {},
      stop: () => {},
      count: () => 0,
    },
    features: ["exit-on-close", "shutdown", "server-info"],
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
  ctx.presence = createPresence(
    numberFrom("GIT_CLIENT_EXIT_GRACE_MS", 8000),
    numberFrom("GIT_CLIENT_IDLE_EXIT_MS", 0),
    (reason) => shutdown(reason),
  );

  const { server, port: boundPort } = await listen(createApp(ctx), port, host);
  ctx.port = boundPort; // origins are derived from the port actually bound
  publishPort(boundPort);

  const url = `http://127.0.0.1:${boundPort}/?token=${token}`;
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
