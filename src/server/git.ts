// Low-level git command execution via node:child_process.
// Never build a shell command string; always pass argument arrays.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import type { Readable } from "node:stream";
import { which } from "./which.ts";

/**
 * Result of a git invocation as a discriminated union: branch on `ok`, and on
 * `cause` when it is not. `ok` implies exit code 0 with complete output.
 * Infrastructure failures (timeout / truncated output / missing git) are
 * distinct from ordinary git errors so a failed run can never be mistaken for
 * a successful empty result.
 */
export type RunResult = { stdout: string; stderr: string } & (
  { ok: true; code: 0 } | { ok: false; code: number; cause: FailureCause }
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
const GIT_BIN = which("git");

// Built once per mode: copying the environment for every git call is wasted
// work, and it does not change while the server runs.
let baseEnv: NodeJS.ProcessEnv | null = null;
let readOnlyEnv: NodeJS.ProcessEnv | null = null;
function envFor(readOnly: boolean): NodeJS.ProcessEnv {
  // Fail fast instead of hanging on a credential prompt.
  baseEnv ??= { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
  if (!readOnly) return baseEnv;
  readOnlyEnv ??= { ...baseEnv, GIT_OPTIONAL_LOCKS: "0" };
  return readOnlyEnv;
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
const NEWLINE = 10;

interface Captured {
  text: string;
  over: boolean;
}

/** Collect a stream within a budget; `onOver` runs once when it is exceeded. */
function capture(
  stream: Readable | null,
  maxBytes: number,
  maxLines: number,
  onOver: () => void,
): Captured {
  const out: Captured = { text: "", over: false };
  const decoder = new TextDecoder();
  let bytes = 0;
  let lines = 0;
  stream?.on("data", (chunk: Buffer) => {
    if (out.over) return; // keep draining, but stop buffering
    // Keep what still fits, so the cut is at the budget and not wherever the
    // output happened to be split into chunks.
    let end = chunk.length;
    if (maxBytes) end = Math.min(end, maxBytes - bytes);
    if (maxLines)
      for (let i = 0; i < end; i++) {
        if (lines === maxLines) end = i;
        else if (chunk[i] === NEWLINE) lines++;
      }
    bytes += end;
    out.text += decoder.decode(chunk.subarray(0, end), { stream: true });
    if (end < chunk.length) {
      out.over = true;
      onOver();
    }
  });
  stream?.on("end", () => {
    if (!out.over) out.text += decoder.decode();
  });
  stream?.on("error", () => {
    /* stream torn down by kill */
  });
  return out;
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
export function runGit(
  cwd: string,
  args: string[],
  opts: RunOptions = {},
): Promise<RunResult> {
  const failed = (
    cause: FailureCause,
    code: number,
    stdout = "",
    stderr = "",
  ): RunResult => ({ stdout, stderr, ok: false, code, cause });

  if (!GIT_BIN)
    return Promise.resolve(failed("missing-git", 127, "", "git not found"));

  const { promise, resolve, reject } = Promise.withResolvers<RunResult>();
  const stdin = opts.stdin;
  const child = spawn(GIT_BIN, ["--literal-pathspecs", ...args], {
    cwd,
    env: envFor(opts.readOnly === true),
    stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });

  // Null once git has ended: its number may belong to another process by then.
  // `stop` refers to this and not to the child: when it referred to the child,
  // ScriptC 0.6.0 leaked 8 KB per call.
  let pid: number | null = child.pid ?? null;
  const stop = () => {
    if (pid !== null) killTree(pid);
  };
  const out = capture(
    child.stdout,
    opts.maxBytes ?? 0,
    opts.maxLines ?? 0,
    stop,
  );
  const err = capture(child.stderr, STDERR_CAP_BYTES, 0, () => {});

  let code = -1; // also when a signal ended git
  let timedOut = false;
  const finish = () => {
    clearTimeout(timer);
    if (timedOut && code !== 0)
      resolve(failed("timeout", code, out.text, err.text));
    else if (out.over) resolve(failed("truncated", code, out.text, err.text));
    else if (code !== 0) resolve(failed("git", code, out.text, err.text));
    else resolve({ stdout: out.text, stderr: err.text, ok: true, code: 0 });
  };
  const timer = opts.timeoutMs
    ? setTimeout(() => {
        timedOut = true;
        stop();
        // Another process may still hold the pipes open; do not wait for it.
        child.stdout?.destroy();
        child.stderr?.destroy();
        if (pid === null) finish();
      }, opts.timeoutMs)
    : undefined;

  // Emitted when the process could not be started. "close" may still follow;
  // by then the promise is settled.
  child.on("error", (e: NodeJS.ErrnoException) => {
    clearTimeout(timer);
    pid = null;
    // A missing working directory is an ENOENT too.
    if (!existsSync(cwd)) resolve(failed("missing-folder", -1));
    else if (e.code === "ENOENT")
      resolve(failed("missing-git", 127, "", "git not found"));
    else reject(e);
  });

  child.on("exit", (exitCode: number | null) => {
    pid = null;
    code = exitCode ?? -1;
    if (timedOut) finish();
  });
  // Fires once the process has exited AND both pipes are drained.
  child.on("close", finish);

  if (stdin !== undefined) {
    // Git may exit before reading everything (e.g. a rejecting hook); the exit
    // code carries that failure, so a broken pipe here is not an error.
    child.stdin?.on("error", () => {});
    child.stdin?.end(stdin);
  }
  return promise;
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
