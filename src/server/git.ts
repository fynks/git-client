// Low-level git command execution via Bun.spawn.
// Never build a shell command string; always pass argument arrays.
import { spawn, type Subprocess } from "bun";
import { existsSync, readFileSync } from "node:fs";

/**
 * Result of a git invocation as a discriminated union: branch on `ok`, and on
 * `cause` when it is not. `ok` implies exit code 0 with complete output.
 * Infrastructure failures (timeout / truncated output / missing git) are
 * distinct from ordinary git errors so a failed run can never be mistaken for
 * a successful empty result.
 */
export type RunResult = { stdout: string; stderr: string } & (
  | { ok: true; code: 0 }
  | {
      ok: false;
      code: number;
      cause: FailureCause;
    }
);

type FailureCause =
  "git" | "timeout" | "truncated" | "missing-git" | "missing-folder";

export type FailedRun = Extract<RunResult, { ok: false }>;

export interface RunOptions {
  readOnly?: boolean;
  stdin?: string;
  timeoutMs?: number;
  /** Kill the process once stdout exceeds this many bytes (0 = unlimited). */
  maxBytes?: number;
  /** Kill the process once stdout exceeds this many lines (0 = unlimited). */
  maxLines?: number;
}

// Resolve the git binary once. Spawning by absolute path avoids any PATH
// resolution quirks in restricted environments.
const GIT_BIN: string | null = (() => {
  try {
    return Bun.which("git") ?? null;
  } catch {
    return null;
  }
})();

// Built lazily on first use so a test harness can set env vars during import;
// memoized thereafter.
let BASE_ENV: Record<string, string> | null = null;
function envFor(readOnly: boolean): Record<string, string> {
  if (!BASE_ENV) {
    BASE_ENV = {
      ...(process.env as Record<string, string>),
      // Fail fast instead of hanging on a credential prompt.
      GIT_TERMINAL_PROMPT: "0",
      LC_ALL: "C",
    };
  }
  return readOnly ? { ...BASE_ENV, GIT_OPTIONAL_LOCKS: "0" } : BASE_ENV;
}

let cachedGitAvailable: boolean | null = null;

/** Returns true if the `git` binary is resolvable and runnable. */
export async function isGitAvailable(): Promise<boolean> {
  if (cachedGitAvailable !== null) return cachedGitAvailable;
  try {
    const r = await runGit(process.cwd(), ["--version"], { timeoutMs: 5000 });
    cachedGitAvailable = r.ok;
  } catch {
    cachedGitAvailable = false;
  }
  return cachedGitAvailable;
}

// ---------------------------------------------------------------------------
// Stream draining.
//
// stdout and stderr MUST be drained concurrently: a child can fill its stderr
// pipe buffer (64 KB — easy with clone/fetch/push progress) while the parent
// waits on stdout, deadlocking both sides. Each stream gets an independent
// byte budget; once exceeded we stop buffering but keep draining so the child
// is never blocked on a full pipe.
// ---------------------------------------------------------------------------

/** Independent cap on captured stderr (diagnostics only; never kills). */
const STDERR_CAP_BYTES = 1024 * 1024;

interface DrainOpts {
  maxBytes: number;
  maxLines: number;
  /** Invoked once when a budget is exceeded. */
  onOver: () => void;
  /** Ends the reading, even if another process still holds the pipe open. */
  signal: AbortSignal;
}

async function drain(
  stream: ReadableStream<Uint8Array>,
  opts: DrainOpts,
): Promise<{ text: string; over: boolean }> {
  const reader = stream.getReader();
  opts.signal.addEventListener("abort", () => void reader.cancel());
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  let lines = 0;
  let over = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      if (over) continue; // keep draining, but stop buffering
      // Keep what still fits, so the cut is at the budget and not wherever the
      // output happened to be split into chunks.
      let end = value.length;
      if (opts.maxBytes) end = Math.min(end, opts.maxBytes - bytes);
      if (opts.maxLines)
        for (let i = 0; i < end; i++) {
          if (lines === opts.maxLines) end = i;
          else if (value[i] === 10) lines++;
        }
      bytes += end;
      text += decoder.decode(value.subarray(0, end), { stream: true });
      if (end < value.length) {
        over = true;
        opts.onOver();
      }
    }
    if (!over) text += decoder.decode();
  } catch {
    /* stream torn down by abort/kill */
  }
  return { text, over };
}

function spawnFailed(err: unknown): boolean {
  return /ENOENT|spawn|not found|no such file/i.test(
    String((err as { message?: string })?.message ?? ""),
  );
}

/**
 * Kill a process and everything it started. Git talks to a remote through
 * helpers (git-remote-https, ssh); when only git is killed, they live on and
 * keep its pipes open, so the operation would never end.
 */
function killTree(pid: number): void {
  let children = "";
  try {
    children = readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8");
  } catch {
    /* already gone */
  }
  for (const child of children.split(" ")) if (child) killTree(Number(child));
  try {
    process.kill(pid);
  } catch {
    /* already gone */
  }
}

/**
 * Run git with `--literal-pathspecs` (path arguments are exact filenames —
 * glob characters in a name can never match other files) and drain stdout and
 * stderr concurrently. Optional `maxBytes`/`maxLines` cap stdout: the process
 * is killed at the budget and `cause: "truncated"` is reported.
 */
export async function runGit(
  cwd: string,
  args: string[],
  opts: RunOptions = {},
): Promise<RunResult> {
  const failed = (
    cause: FailureCause,
    code: number,
    stdout = "",
    stderr = "",
  ): RunResult => ({ ok: false, cause, code, stdout, stderr });

  if (!GIT_BIN) return failed("missing-git", 127, "", "git not found");

  let proc: Subprocess<"ignore" | Uint8Array, "pipe", "pipe">;
  try {
    proc = spawn([GIT_BIN, "--literal-pathspecs", ...args], {
      cwd,
      env: envFor(!!opts.readOnly),
      stdout: "pipe",
      stderr: "pipe",
      stdin:
        opts.stdin != null ? new TextEncoder().encode(opts.stdin) : "ignore",
    });
  } catch (err) {
    // A missing working directory is an ENOENT too.
    if (!existsSync(cwd)) return failed("missing-folder", -1);
    if (spawnFailed(err))
      return failed("missing-git", 127, "", "git not found");
    throw err;
  }

  const stop = () => {
    if (proc.exitCode === null && proc.signalCode === null) killTree(proc.pid);
  };
  const controller = new AbortController();
  const timer = opts.timeoutMs
    ? setTimeout(() => {
        stop();
        controller.abort();
      }, opts.timeoutMs)
    : undefined;

  let out = { text: "", over: false };
  let err = { text: "", over: false };
  try {
    [out, err] = await Promise.all([
      drain(proc.stdout, {
        maxBytes: opts.maxBytes ?? 0,
        maxLines: opts.maxLines ?? 0,
        onOver: stop,
        signal: controller.signal,
      }),
      drain(proc.stderr, {
        maxBytes: STDERR_CAP_BYTES,
        maxLines: 0,
        onOver: () => {},
        signal: controller.signal,
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }

  let code = -1;
  try {
    code = await proc.exited;
  } catch {
    /* aborted */
  }

  const cause =
    controller.signal.aborted && code !== 0
      ? "timeout"
      : out.over
        ? "truncated"
        : code !== 0
          ? "git"
          : null;
  return cause
    ? failed(cause, code, out.text, err.text)
    : { ok: true, code: 0, stdout: out.text, stderr: err.text };
}

// ---------------------------------------------------------------------------
// Error normalization.
// ---------------------------------------------------------------------------

/** Build a concise, user-facing error for a failed git run. */
export function gitErrorFrom(
  label: string,
  args: string[],
  r: FailedRun,
): GitError {
  switch (r.cause) {
    case "missing-git":
      return new GitError("Git is not installed.", "git_missing");
    case "missing-folder":
      return new GitError("The folder no longer exists.", "no_folder");
    case "timeout":
      return new GitError(`${label} timed out.`, "timeout");
    case "truncated":
      return new GitError(
        `${label} produced too much output and was stopped.`,
        "truncated",
      );
    default:
      return new GitError(classifyGitError(args, r.stderr, r.code));
  }
}

/** Throw a GitError unless the run succeeded. */
export function ensureOk(label: string, args: string[], r: RunResult): void {
  if (!r.ok) throw gitErrorFrom(label, args, r);
}

// ---------------------------------------------------------------------------
// Per-repository operation queue: never run overlapping stage/commit/pull/push
// operations against the same working tree.
// ---------------------------------------------------------------------------
const locks = new Map<string, Promise<unknown>>();

export function withRepoLock<T>(
  repoPath: string,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = locks.get(repoPath) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  // Keep the chain alive but avoid retaining rejected state.
  locks.set(
    repoPath,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}

// ---------------------------------------------------------------------------
// High-level helpers
// ---------------------------------------------------------------------------

export class GitError extends Error {
  code: string;
  constructor(message: string, code = "git_error") {
    super(message);
    this.name = "GitError";
    this.code = code;
  }
}

/** Lines in which git says what it is doing, not what went wrong. */
const PROGRESS_LINE =
  /^(Cloning into |From |To |Receiving |Resolving |Updating |warning: |hint: |remote: (Enumerating|Counting|Compressing|Total) )|^ [^!] /;

/** Classify common git failures into concise, user-facing messages. */
export function classifyGitError(
  args: string[],
  stderr: string,
  code: number,
): string {
  const s = stderr.toLowerCase();
  const head = (args[0] ?? "").toLowerCase();

  if (code === 127 || s.includes("git not found"))
    return "Git is not installed.";
  if (
    s.includes("not a git repository") ||
    s.includes("must be run in a work tree")
  )
    return "Not a Git repository.";
  if (s.includes("dubious ownership") || s.includes("unsafe repository"))
    return "Git refuses this folder because another user owns it (see Git's safe.directory setting).";
  if (
    s.includes("authentication failed") ||
    s.includes("could not read username") ||
    s.includes("permission denied (publickey)") ||
    s.includes("terminal prompts disabled")
  )
    return "Authentication failed.";
  if (
    s.includes("non-fast-forward") ||
    (s.includes("rejected") && s.includes("fetch first")) ||
    (s.includes("rejected") && s.includes("non-fast"))
  )
    return "Push rejected: the remote contains newer commits.";
  if (
    s.includes("could not resolve host") ||
    s.includes("connection timed out") ||
    s.includes("unable to access") ||
    s.includes("unable to connect") ||
    s.includes("network is unreachable") ||
    s.includes("failed to connect")
  )
    return "Network error: could not reach the remote.";
  if (
    s.includes("no configured push destination") ||
    s.includes("no upstream") ||
    s.includes("there is no tracking information")
  )
    return "No upstream branch is configured for this branch.";
  if (s.includes("dst refspec") || s.includes("remote part of the refspec"))
    return "The remote does not have the requested branch.";
  if (head === "pull" && s.includes("you have unstaged changes"))
    return "Cannot pull while uncommitted changes exist.";
  if (s.includes("already up to date")) return "Already up to date.";
  const lines = stderr.split(/[\r\n]+/).filter((line) => line.trim());
  const reason = lines.find((line) => !PROGRESS_LINE.test(line)) ?? lines[0];
  return `Git operation failed (${head || "git"}): ${reason?.trim() ?? "unknown error"}`;
}
