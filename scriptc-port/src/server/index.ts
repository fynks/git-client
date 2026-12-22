// CLI entry point: token generation, single-instance lock, server bootstrap,
// and system-browser launch.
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
import { buildApp, type ServerContext } from "./app.ts";
import { isGitAvailable } from "./git.ts";
import { listen } from "./http.ts";
import { createPresence, EXIT_DEFAULTS, noPresence } from "./lifecycle.ts";
import { readPreferences } from "./preferences.ts";
import { generateToken, isLocalHostName, parseHostList } from "./security.ts";
import { embeddedUiRoot } from "./ui-assets.ts";
import { APP_VERSION } from "./version.ts";
import { which } from "./which.ts";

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

function readRaw(): string | null {
  try {
    return readFileSync(lockPath(), "utf8");
  } catch {
    return null; // no lock
  }
}

function parseLock(raw: string | null): LockData | null {
  if (raw == null) return null;
  try {
    const data = JSON.parse(raw) as Partial<LockData>;
    if (typeof data.pid === "number" && typeof data.port === "number")
      return {
        pid: data.pid,
        port: data.port,
        instanceId: data.instanceId ?? "",
      };
  } catch {
    /* corrupt lock */
  }
  return null;
}

const readLock = (): LockData | null => parseLock(readRaw());

async function isInstanceAlive(lock: LockData): Promise<boolean> {
  // PID must still be alive.
  if (!existsSync(`/proc/${lock.pid}`)) return false;
  // port 0 means the owning instance is still starting up (it writes the real
  // port once its server binds) — alive as long as its process exists.
  if (lock.port === 0) return true;
  // Port must answer the public health endpoint.
  try {
    const res = await fetch(`http://127.0.0.1:${lock.port}/api/health`, {
      signal: AbortSignal.timeout(800),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** The instanceId of the lock this process currently holds (if any). */
let heldLockId: string | null = null;

/**
 * Atomically acquire the lock via exclusive creation (`wx`): only one process
 * can create the file, so two simultaneous launches can never both pass a
 * check-then-write sequence. Stale locks (dead pid / unreadable content) are
 * removed — but only when the file still holds exactly the content we read,
 * so a lock freshly created by another process is never deleted.
 * Returns false when a live instance already owns the lock.
 */
async function acquireLock(data: LockData): Promise<boolean> {
  const path = lockPath();
  try {
    mkdirSync(lockDir(), { recursive: true });
  } catch {
    /* exists */
  }
  for (let attempt = 0; attempt < 8; attempt++) {
    const raw = readRaw();
    try {
      writeFileSync(path, JSON.stringify(data), { flag: "wx" });
      heldLockId = data.instanceId;
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
      const owner = parseLock(raw);
      if (owner && (await isInstanceAlive(owner))) return false;
      // Stale or unreadable lock: remove it only if unchanged since we read it,
      // so a lock freshly created by another process is never deleted.
      if (readRaw() === raw) rmSync(path, { force: true });
    }
  }
  return false;
}

/** Publish the bound port into the lock we own, verifying it is still ours. */
function finalizeLock(data: LockData): void {
  try {
    const existing = readLock();
    if (existing && existing.instanceId !== data.instanceId) {
      process.stderr.write(
        "Warning: another instance replaced the lock; not publishing port.\n",
      );
      return;
    }
    writeFileSync(lockPath(), JSON.stringify(data));
  } catch {
    /* best effort */
  }
}

/** Wait briefly for a starting instance to publish its port. */
async function waitForOwnerPort(): Promise<LockData | null> {
  for (let i = 0; i < 20; i++) {
    const lock = readLock();
    if (lock && lock.port > 0) return lock;
    await new Promise((r) => setTimeout(r, 150));
  }
  return readLock();
}

/** Remove the lock on shutdown, but only if it still belongs to this process. */
function removeLock(): void {
  try {
    const existing = readLock();
    if (existing && heldLockId && existing.instanceId === heldLockId) {
      rmSync(lockPath(), { force: true });
    }
  } catch {
    /* ignore */
  }
}

async function openBrowser(url: string): Promise<void> {
  const handlers = [["xdg-open"], ["kde-open"], ["kioclient", "exec"]];
  for (const [command = "", ...args] of handlers) {
    const bin = which(command);
    if (bin && (await launch(bin, [...args, url]))) return;
  }
}

/** Start a URL handler. True when it exits with 0 or is still running after
 *  1.5 s; an immediate nonzero exit (e.g. no display) means it cannot open the
 *  URL and the next handler should be tried. */
function launch(bin: string, args: string[]): Promise<boolean> {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const child = spawn(bin, args, { stdio: "ignore" });
  const timer = setTimeout(() => {
    resolve(true);
  }, 1500);
  child.on("error", () => {
    clearTimeout(timer);
    resolve(false);
  });
  child.on("exit", (code: number | null) => {
    clearTimeout(timer);
    resolve(code === 0);
  });
  return promise;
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

  // Start a fresh server.
  const token = generateToken();
  const session = generateToken();
  const instanceId = token.slice(0, 12);

  // Atomically claim the single-instance lock before booting the server: the
  // exclusive create guarantees only one of two simultaneous launches wins.
  const acquired = await acquireLock({
    pid: process.pid,
    port: 0,
    instanceId,
  });
  if (!acquired) {
    // A live instance owns the lock — defer to it.
    if (args.noOpen) {
      // Another instance is running; nothing to do.
      return 0;
    }
    const owner = await waitForOwnerPort();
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

  const devMode = args.dev || process.env.GIT_CLIENT_DEV === "1";
  if (devMode) {
    console.warn(
      "WARNING: dev mode is on — authentication and origin checks are disabled.",
    );
  }
  // Default to the loopback only. GIT_CLIENT_HOST=0.0.0.0 may be set to expose
  // the server behind a local reverse proxy / preview tunnel; never the default.
  const host = process.env.GIT_CLIENT_HOST || "127.0.0.1";
  // Names the server answers to on purpose, for a reverse proxy or a preview
  // tunnel: `GIT_CLIENT_TRUSTED_HOSTS=git.example,preview.example`. Loopback
  // names are always answered; nothing is trusted by default.
  const trustedHosts = parseHostList(process.env.GIT_CLIENT_TRUSTED_HOSTS);
  const prefs = readPreferences();
  const ctx: ServerContext = {
    token,
    session,
    viteUrl: process.env.GIT_CLIENT_VITE_URL || null,
    uiRoot: process.env.GIT_CLIENT_UI_DIR || embeddedUiRoot(),
    defaultRemote: "origin",
    repoPath: prefs.lastRepositoryPath ?? null,
    devMode,
    // A server bound to a loopback address can only be reached locally (or
    // through DNS rebinding, which the Host check refuses). Binding anywhere
    // else is an explicit decision, so the check then accepts other names.
    localOnly: isLocalHostName(host),
    allowedHosts: trustedHosts,
    port: 0,
    toplevel: null,
    // Replaced below, once the server is listening and can be shut down.
    presence: noPresence(),
    features: [],
    repoMeta: null,
  };

  // Exit when the last browser tab has closed, so a closed window leaves no
  // process, lock file or port behind. The grace period covers a reload.
  let shutDown = false;
  const shutdown = (reason?: string): void => {
    if (shutDown) return;
    shutDown = true;
    if (reason) console.log(`Git Client is exiting: ${reason}.`);
    // Stop accepting, let in-flight answers finish, then end the rest. The
    // close callback runs as soon as the last connection is gone — usually a
    // few milliseconds, since the answer to the request that asked us to exit
    // is the last thing on the wire — and 250 ms is the ceiling for a client
    // that lingers.
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      server.closeAllConnections();
      process.exit(0); // removes the lock through the "exit" handler
    };
    server.close(finish);
    server.closeIdleConnections();
    // A reply that was still being written a moment ago is on the wire; by the
    // next turn its socket is idle, and this closes it.
    setTimeout(() => server.closeIdleConnections(), 10).unref();
    setTimeout(finish, 250).unref();
  };
  const presence = createPresence({ ...EXIT_DEFAULTS, onExit: shutdown });
  ctx.presence = presence;
  // What the shared UI may use: the page may say goodbye (exit-on-close), stop
  // the server on purpose, and ask it about itself for its dashboard.
  ctx.features = ["exit-on-close", "shutdown", "server-info"];

  const app = buildApp(ctx);
  const portArg = process.env.GIT_CLIENT_PORT
    ? Number.parseInt(process.env.GIT_CLIENT_PORT, 10)
    : 0;
  const { server, port } = await listen(
    app,
    Number.isFinite(portArg) ? portArg : 0,
    host,
  );
  // Mutating requests are checked against origins derived from this port.
  ctx.port = port;

  // Publish the bound port into the lock we already own.
  finalizeLock({ pid: process.pid, port, instanceId });

  console.log(
    `Git Client is running at http://127.0.0.1:${port}/?token=${token}`,
  );

  process.on("SIGINT", () => shutdown());
  process.on("SIGTERM", () => shutdown());

  if (args.openOnly || !args.noOpen) {
    void openBrowser(`http://127.0.0.1:${port}/?token=${token}`);
  }

  // Keep the event loop alive.
  await new Promise<void>(() => {});
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    const message = Error.isError(err) ? err.message : String(err);
    process.stderr.write(`Fatal: ${message}\n`);
    process.exit(1);
  });
