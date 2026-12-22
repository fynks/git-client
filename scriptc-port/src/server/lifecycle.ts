// Leaving no server behind: exit when the last browser tab that had the app
// open has gone away.
//
// A local app that stays resident after its window closed keeps memory, the
// single-instance lock and a listening port for nothing. A page cannot be
// relied on for a final word (a crash, a killed browser), so this is a
// best-effort protocol with a fallback:
//
//   1. The page announces itself once (`POST /api/hello`, a tab id it makes up).
//   2. When it is unloaded it sends `POST /api/bye` with the same id, through
//      `navigator.sendBeacon`, which the browser delivers even as the page
//      goes away.
//   3. When no tab is left, the server waits a grace period (a reload sends
//      its bye before its hello) and exits, unless a tab announces itself in
//      the meantime or any authenticated request arrives.
//   4. Optionally, a server that hears nothing at all for a long time exits
//      too, which covers a browser that crashed without a chance to send
//      anything. Off by default: a tab may stay open and idle for hours
//      without meaning the user is gone.
//
// Nothing here polls or sends heartbeats: two messages per page lifetime, and
// no traffic while the page just sits there.
export interface PresenceOptions {
  /** How long to wait with no tab left before exiting. */
  graceMs: number;
  /** Exit after this much silence, 0 (the default) never. */
  idleMs: number;
  /** Called once, when the server should exit; `reason` is for the log. */
  onExit: (reason: string) => void;
}

export interface Presence {
  /** An authenticated request arrived: the app is still in use. */
  touch(): void;
  /** A tab announced itself. */
  hello(id: string): void;
  /** A tab is going away. */
  bye(id: string): void;
  /** Tabs currently open. */
  count(): number;
  /** Stop on purpose, from the page's dashboard: takes the exit path at once. */
  stop(reason: string): void;
}

function environmentNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

/** The defaults, overridable from the environment for tests and operators. */
export const EXIT_DEFAULTS = {
  /** 8 s: long enough for a reload, short enough not to be noticed. */
  graceMs: environmentNumber("GIT_CLIENT_EXIT_GRACE_MS", 8_000),
  /** 0: never exit for silence alone. */
  idleMs: environmentNumber("GIT_CLIENT_IDLE_EXIT_MS", 0),
} as const;

export function createPresence(
  options: PresenceOptions = {
    graceMs: EXIT_DEFAULTS.graceMs,
    idleMs: EXIT_DEFAULTS.idleMs,
    onExit: () => {},
  },
): Presence {
  const tabs = new Set<string>();
  let graceTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let exited = false;

  const fire = (reason: string): void => {
    if (exited) return;
    exited = true;
    if (graceTimer !== null) clearTimeout(graceTimer);
    if (idleTimer !== null) clearTimeout(idleTimer);
    graceTimer = null;
    idleTimer = null;
    options.onExit(reason);
  };

  const cancelGrace = (): void => {
    if (graceTimer === null) return;
    clearTimeout(graceTimer);
    graceTimer = null;
  };

  const armIdle = (): void => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = null;
    if (options.idleMs <= 0 || exited) return;
    idleTimer = setTimeout(
      () => fire(`nothing heard for ${Math.round(options.idleMs / 1000)} s`),
      options.idleMs,
    );
  };

  const touch = (): void => {
    cancelGrace();
    armIdle();
  };

  armIdle();

  return {
    touch,
    stop: (reason: string) => fire(reason),
    count: () => tabs.size,
    hello(id: string): void {
      if (!id) return;
      tabs.add(id);
      touch();
    },
    bye(id: string): void {
      tabs.delete(id);
      armIdle();
      if (tabs.size > 0 || exited) return;
      cancelGrace();
      const grace = options.graceMs;
      if (grace <= 0) {
        fire("the last browser tab closed");
        return;
      }
      graceTimer = setTimeout(() => fire("the last browser tab closed"), grace);
    },
  };
}

/** A presence that never exits anything: what the tests and dev mode use. */
export function noPresence(): Presence {
  return {
    touch: () => {},
    hello: () => {},
    bye: () => {},
    stop: () => {},
    count: () => 0,
  };
}
