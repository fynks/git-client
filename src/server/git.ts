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

export async function runGit(
  cwd: string,
  args: string[],
  opts: RunOptions = {},
): Promise<RunResult> {
  if (!GIT_BIN) {
    return {
      code: 127,
      stdout: "",
      stderr: "git not found",
      timedOut: false,
      missingGit: true,
      truncated: false,
    };
  }

  const env = envFor(!!opts.readOnly);

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (opts.timeoutMs && opts.timeoutMs > 0) {
    timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  }

  let proc: Subprocess<"ignore" | Uint8Array, "pipe", "pipe">;
  try {
    proc = spawn([GIT_BIN, ...args], {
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
    if (
      err &&
      (err as any)?.message &&
      /ENOENT|spawn|not found|no such file/i.test(String((err as any).message))
    ) {
      return {
        code: 127,
        stdout: "",
        stderr: "git not found",
        timedOut: false,
        missingGit: true,
        truncated: false,
      };
    }
    throw err;
  }

  let stdout = "";
  let stderr = "";
  let truncated = false;
  const maxBytes = opts.maxOutputBytes && opts.maxOutputBytes > 0
    ? opts.maxOutputBytes
    : 0;
  try {
    if (maxBytes) {
      // Stream and abort once the budget is hit so pathological output can't be
      // buffered whole into memory.
      const reader = proc.stdout.getReader();
      const decoder = new TextDecoder();
      let bytes = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;
        bytes += value.byteLength;
        if (bytes > maxBytes) {
          truncated = true;
          try {
            proc.kill();
          } catch {
            /* already gone */
          }
          break;
        }
        stdout += decoder.decode(value, { stream: true });
      }
      stdout += decoder.decode();
    } else {
      stdout = await new Response(proc.stdout).text();
    }
    stderr = await new Response(proc.stderr as ReadableStream).text();
  } catch (err) {
    // Stream may already be torn down on abort.
    void err;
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
  return { code, stdout, stderr, timedOut, missingGit: false, truncated };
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
  timedOut: boolean;
  missingGit: boolean;
}

/**
 * Runs git and streams stdout, stopping as soon as either the byte or line
 * budget is exceeded (and killing the process). This bounds memory for large
 * diffs instead of buffering the entire output before truncating.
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
    proc = spawn([GIT_BIN, ...args], {
      cwd,
      env,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      signal: controller.signal,
    });
  } catch (err) {
    if (timer) clearTimeout(timer);
    if (
      err &&
      (err as any)?.message &&
      /ENOENT|spawn|not found|no such file/i.test(String((err as any).message))
    ) {
      return {
        code: 127,
        stdout: "",
        stderr: "git not found",
        truncated: false,
        timedOut: false,
        missingGit: true,
      };
    }
    throw err;
  }

  let stdout = "";
  let truncated = false;
  let bytes = 0;
  let lines = 0;
  const decoder = new TextDecoder();

  try {
    const reader = proc.stdout.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      bytes += value.byteLength;
      // Count newlines (single byte 0x0A) directly on the raw chunk.
      for (let i = 0; i < value.length; i++) {
        if (value[i] === 10) lines++;
      }
      if (bytes > opts.maxBytes || lines > opts.maxLines) {
        truncated = true;
        try {
          proc.kill();
        } catch {
          /* already gone */
        }
        break;
      }
      stdout += decoder.decode(value, { stream: true });
    }
    stdout += decoder.decode();
  } catch {
    /* stream torn down on abort */
  } finally {
    if (timer) clearTimeout(timer);
  }

  let stderr = "";
  try {
    stderr = await new Response(proc.stderr).text();
  } catch {
    /* ignore */
  }

  let code = -1;
  try {
    code = await proc.exited;
  } catch {
    code = -1;
  }

  const timedOut = controller.signal.aborted && code !== 0;
  return { code, stdout, stderr, truncated, timedOut, missingGit: false };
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
