// Low-level git command execution via Bun.spawn.
// Never build a shell command string; always pass argument arrays.
import { spawn, type Subprocess } from "bun";

export interface RunOptions {
  readOnly?: boolean;
  stdin?: string;
  timeoutMs?: number;
  /**
   * For read-only commands, cap captured stdout at this many bytes. The process
   * is killed once the budget is exceeded and `truncated` is set, so a
   * pathological repository cannot blow up memory.
   */
  maxOutputBytes?: number;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** True if the git binary could not be found at all. */
  missingGit: boolean;
  /** True if stdout was cut short by `maxOutputBytes`. */
  truncated: boolean;
  /** True if stderr was cut short by the stderr cap. */
  stderrTruncated: boolean;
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

// Build the git environment lazily on first use (not at module load) so it
// captures environment variables that a test harness sets during its import
// phase. It is memoized thereafter, so we still avoid re-spreading process.env on
// every git invocation.
let BASE_ENV: Record<string, string> | null = null;
function getBaseEnv(): Record<string, string> {
  if (!BASE_ENV) {
    BASE_ENV = {
      ...(process.env as Record<string, string>),
      // Fail fast instead of hanging on a credential prompt.
      GIT_TERMINAL_PROMPT: "0",
      LC_ALL: "C",
    };
  }
  return BASE_ENV;
}

function envFor(readOnly: boolean): Record<string, string> {
  const base = getBaseEnv();
  if (!readOnly) return base;
  // Read-only ops never take a lock; let git skip optional locking.
  return { ...base, GIT_OPTIONAL_LOCKS: "0" };
}

let cachedGitAvailable: boolean | null = null;

/** Returns true if the `git` binary is resolvable and runnable. */
export async function isGitAvailable(): Promise<boolean> {
  if (cachedGitAvailable !== null) return cachedGitAvailable;
  if (!GIT_BIN) {
    cachedGitAvailable = false;
    return false;
  }
  try {
    const r = await runGit(process.cwd(), ["--version"], { timeoutMs: 5000 });
    cachedGitAvailable = !r.missingGit && r.code === 0;
  } catch {
    cachedGitAvailable = false;
  }
  return cachedGitAvailable;
}

// ---------------------------------------------------------------------------
// Concurrent stream draining.
//
// stdout and stderr MUST be drained at the same time: a child can fill its
// stderr pipe buffer (typically 64 KB — easy with clone/fetch/push progress
// output) while the parent is still waiting on stdout, which deadlocks both
// sides. Each stream gets an independent byte budget; once a budget is
// exceeded we stop buffering that stream but keep draining it so the child is
// never blocked on a full pipe.
// ---------------------------------------------------------------------------

/** Independent cap on captured stderr. Diagnostics only; killing the process
 *  over stderr volume would be wrong — we just stop buffering it. */
const STDERR_CAP_BYTES = 1024 * 1024;

interface DrainBudget {
  /** Return true when this chunk exceeds the budget (checked pre-buffering). */
  exceeded: (chunk: Uint8Array) => boolean;
  /** Invoked once when the budget is first exceeded. */
  onExceeded: () => void;
}

async function drainStream(
  stream: ReadableStream<Uint8Array>,
  budget: DrainBudget,
): Promise<{ text: string; truncated: boolean }> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let truncated = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (truncated) continue; // keep draining, but stop buffering
      if (budget.exceeded(value)) {
        truncated = true;
        budget.onExceeded();
        continue;
      }
      text += decoder.decode(value, { stream: true });
    }
    if (!truncated) text += decoder.decode();
  } catch {
    /* stream torn down by abort/kill */
  }
  return { text, truncated };
}

function stdoutBudget(maxBytes: number, onExceeded: () => void): DrainBudget {
  if (!maxBytes) return { exceeded: () => false, onExceeded: () => {} };
  let bytes = 0;
  return {
    exceeded: (chunk) => {
      bytes += chunk.byteLength;
      return bytes > maxBytes;
    },
    onExceeded,
  };
}

function stderrBudget(): DrainBudget {
  let bytes = 0;
  return {
    exceeded: (chunk) => {
      bytes += chunk.byteLength;
      return bytes > STDERR_CAP_BYTES;
    },
    onExceeded: () => {
      /* stop buffering only — never kill over diagnostics */
    },
  };
}

function killProc(proc: Subprocess): void {
  try {
    proc.kill();
  } catch {
    /* already gone */
  }
}

function missingGitResult(): RunResult {
  return {
    code: 127,
    stdout: "",
    stderr: "git not found",
    timedOut: false,
    missingGit: true,
    truncated: false,
    stderrTruncated: false,
  };
}

function isSpawnFailure(err: unknown): boolean {
  return (
    !!err &&
    !!(err as { message?: string }).message &&
    /ENOENT|spawn|not found|no such file/i.test(
      String((err as { message?: string }).message),
    )
  );
}

export async function runGit(
  cwd: string,
  args: string[],
  opts: RunOptions = {},
): Promise<RunResult> {
  if (!GIT_BIN) return missingGitResult();

  const env = envFor(!!opts.readOnly);

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (opts.timeoutMs && opts.timeoutMs > 0) {
    timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  }

  let proc: Subprocess<"ignore" | Uint8Array, "pipe", "pipe">;
  try {
    // `--literal-pathspecs` makes every path argument an exact filename:
    // characters such as "*", "?" or "[" in a file's name can never make git
    // stage, restore or diff other files by accident.
    proc = spawn([GIT_BIN, "--literal-pathspecs", ...args], {
      cwd,
      env,
      stdout: "pipe",
      stderr: "pipe",
      stdin:
        opts.stdin != null ? new TextEncoder().encode(opts.stdin) : "ignore",
      signal: controller.signal,
    });
  } catch (err) {
    if (timer) clearTimeout(timer);
    if (isSpawnFailure(err)) return missingGitResult();
    throw err;
  }

  const maxBytes =
    opts.maxOutputBytes && opts.maxOutputBytes > 0 ? opts.maxOutputBytes : 0;

  let out = { text: "", truncated: false };
  let err = { text: "", truncated: false };
  try {
    // Drain both streams concurrently so a full stderr pipe can never deadlock
    // an in-flight stdout read (and vice versa).
    [out, err] = await Promise.all([
      drainStream(
        proc.stdout,
        stdoutBudget(maxBytes, () => killProc(proc)),
      ),
      drainStream(proc.stderr, stderrBudget()),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }

  let code: number;
  try {
    code = await proc.exited;
  } catch {
    code = -1;
  }

  const timedOut = controller.signal.aborted && code !== 0;
  return {
    code,
    stdout: out.text,
    stderr: err.text,
    timedOut,
    missingGit: false,
    truncated: out.truncated,
    stderrTruncated: err.truncated,
  };
}

export interface CappedOptions {
  maxBytes: number;
  maxLines: number;
  timeoutMs?: number;
}

export interface CappedResult {
  code: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  stderrTruncated: boolean;
  timedOut: boolean;
  missingGit: boolean;
}

/**
 * Runs git and streams stdout, stopping as soon as either the byte or line
 * budget is exceeded (and killing the process). This bounds memory for large
 * diffs instead of buffering the entire output before truncating. stderr is
 * drained concurrently with its own independent cap.
 */
export async function runGitCapped(
  cwd: string,
  args: string[],
  opts: CappedOptions,
): Promise<CappedResult> {
  if (!GIT_BIN) {
    return {
      code: 127,
      stdout: "",
      stderr: "git not found",
      truncated: false,
      stderrTruncated: false,
      timedOut: false,
      missingGit: true,
    };
  }

  const env = envFor(true);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (opts.timeoutMs && opts.timeoutMs > 0) {
    timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  }

  let proc: Subprocess<"ignore", "pipe", "pipe">;
  try {
    // Literal pathspecs (see runGit): path arguments are exact filenames.
    proc = spawn([GIT_BIN, "--literal-pathspecs", ...args], {
      cwd,
      env,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      signal: controller.signal,
    });
  } catch (err) {
    if (timer) clearTimeout(timer);
    if (isSpawnFailure(err)) {
      return {
        code: 127,
        stdout: "",
        stderr: "git not found",
        truncated: false,
        stderrTruncated: false,
        timedOut: false,
        missingGit: true,
      };
    }
    throw err;
  }

  // Byte + line budget counted directly on the raw chunks.
  let bytes = 0;
  let lines = 0;
  const stdoutDrain: DrainBudget = {
    exceeded: (chunk) => {
      bytes += chunk.byteLength;
      // Count newlines (single byte 0x0A) directly on the raw chunk.
      for (let i = 0; i < chunk.length; i++) {
        if (chunk[i] === 10) lines++;
      }
      return bytes > opts.maxBytes || lines > opts.maxLines;
    },
    onExceeded: () => killProc(proc),
  };

  let out = { text: "", truncated: false };
  let err = { text: "", truncated: false };
  try {
    [out, err] = await Promise.all([
      drainStream(proc.stdout, stdoutDrain),
      drainStream(proc.stderr, stderrBudget()),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }

  let code = -1;
  try {
    code = await proc.exited;
  } catch {
    code = -1;
  }

  const timedOut = controller.signal.aborted && code !== 0;
  return {
    code,
    stdout: out.text,
    stderr: err.text,
    truncated: out.truncated,
    stderrTruncated: err.truncated,
    timedOut,
    missingGit: false,
  };
}

// ---------------------------------------------------------------------------
// Error normalization: distinguish infrastructure failures (missing git,
// timeout, truncated output) from ordinary git errors, so a timed-out or
// truncated run is never mistaken for a successful empty result.
// ---------------------------------------------------------------------------

export interface RunFailure {
  code: number;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
  missingGit: boolean;
}

/** Build a concise, user-facing error for a failed git run. */
export function gitErrorFrom(
  label: string,
  args: string[],
  r: RunFailure,
): GitError {
  if (r.missingGit) return new GitError("Git is not installed.", "git_missing");
  if (r.timedOut) return new GitError(`${label} timed out.`, "timeout");
  if (r.truncated)
    return new GitError(
      `${label} produced too much output and was stopped.`,
      "truncated",
    );
  return new GitError(classifyGitError(args, r.stderr, r.code));
}

/** Throw a GitError unless the run succeeded (exit 0, no timeout/truncation). */
export function ensureOk(label: string, args: string[], r: RunFailure): void {
  if (r.code === 0 && !r.timedOut && !r.truncated && !r.missingGit) return;
  throw gitErrorFrom(label, args, r);
}

// ---------------------------------------------------------------------------
// In-memory operation registry: identifies in-flight git operations, the
// repository they belong to, and when they complete. Observability only — no
// job framework, no persistence. Surfaced through /api/health.
// ---------------------------------------------------------------------------

export interface ActiveOperation {
  id: string;
  op: string;
  repoPath: string;
  startedAt: number;
}

let opCounter = 0;
const activeOperations = new Map<number, ActiveOperation>();

export function listActiveOperations(): ActiveOperation[] {
  return [...activeOperations.values()];
}

/**
 * Run a mutating git operation under the repository's operation queue while
 * registering it in the active-operation registry.
 */
export async function runOperation<T>(
  op: string,
  repoPath: string,
  fn: () => Promise<T>,
): Promise<T> {
  const seq = ++opCounter;
  const id = `${op}#${seq}`;
  activeOperations.set(seq, { id, op, repoPath, startedAt: Date.now() });
  try {
    return await withRepoLock(repoPath, fn);
  } finally {
    activeOperations.delete(seq);
  }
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
  if (s.includes("not a git repository")) return "Not a Git repository.";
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
  return `Git operation failed (${head || "git"}): ${stderr.trim().split("\n")[0] || "unknown error"}`;
}
