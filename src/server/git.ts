// Git through node:child_process: argument arrays only, literal pathspecs, no
// terminal prompts, both streams drained, and a typed result.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, resolve } from "node:path";
import type { Readable } from "node:stream";

/** The absolute path of `git`, so a PATH entry cannot shadow it. */
const GIT_BIN = ((): string | null => {
  for (const dir of (process.env.PATH ?? "").split(delimiter))
    if (dir && existsSync(resolve(dir, "git"))) return resolve(dir, "git");
  return null;
})();

// Built on first use, not at module load: the native runtime only exposes the
// environment once `main` runs.
let baseEnv: NodeJS.ProcessEnv | null = null;
function envFor(readOnly: boolean): NodeJS.ProcessEnv {
  baseEnv ??= { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
  // A read-only run also leaves no optional lock files behind.
  return readOnly ? { ...baseEnv, GIT_OPTIONAL_LOCKS: "0" } : baseEnv;
}

export type Failure =
  "git" | "timeout" | "truncated" | "missing-git" | "missing-folder";
export type GitResult = { stdout: string; stderr: string } & (
  { ok: true; code: 0 } | { ok: false; code: number; cause: Failure }
);

export interface RunOptions {
  readOnly?: boolean;
  stdin?: string;
  timeoutMs?: number;
  maxBytes?: number;
  maxLines?: number;
}

const STDERR_CAP = 1024 * 1024;

/** Collect a stream within a budget; `onOver` runs once when it is exceeded. */
function capture(
  stream: Readable | null,
  maxBytes: number,
  maxLines: number,
  onOver: () => void,
): { text: string; over: boolean } {
  const out = { text: "", over: false };
  const decoder = new TextDecoder();
  let bytes = 0;
  let lines = 0;
  stream?.on("data", (chunk: Buffer) => {
    if (out.over) return; // still drained, just not buffered
    let end = maxBytes
      ? Math.min(chunk.length, maxBytes - bytes)
      : chunk.length;
    if (maxLines)
      for (let i = 0; i < end; i++) {
        if (lines === maxLines) {
          end = i;
          break;
        }
        if (chunk[i] === 10) lines++;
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
  stream?.on("error", () => {});
  return out;
}

/** Kill a process and everything it started: git's helpers keep its pipes open. */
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

export function runGit(
  cwd: string,
  args: string[],
  opts: RunOptions = {},
): Promise<GitResult> {
  const failed = (
    cause: Failure,
    code: number,
    stdout = "",
    stderr = "",
  ): GitResult => ({
    stdout,
    stderr,
    ok: false,
    code,
    cause,
  });
  if (!GIT_BIN)
    return Promise.resolve(failed("missing-git", 127, "", "git not found"));

  const child = spawn(GIT_BIN, ["--literal-pathspecs", ...args], {
    cwd,
    env: envFor(opts.readOnly === true),
    stdio: [opts.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
  // Null once git has ended: its pid may belong to another process by then.
  let pid: number | null = child.pid ?? null;
  const stop = (): void => {
    if (pid !== null) killTree(pid);
  };
  const out = capture(
    child.stdout,
    opts.maxBytes ?? 0,
    opts.maxLines ?? 0,
    stop,
  );
  const err = capture(child.stderr, STDERR_CAP, 0, () => {});

  return new Promise((resolve, reject) => {
    let code = -1;
    let timedOut = false;
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (out.over) resolve(failed("truncated", code, out.text, err.text));
      else if (code !== 0)
        resolve(failed(timedOut ? "timeout" : "git", code, out.text, err.text));
      else resolve({ stdout: out.text, stderr: err.text, ok: true, code: 0 });
    };
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          stop();
          child.stdout?.destroy();
          child.stderr?.destroy();
          if (pid === null) finish();
        }, opts.timeoutMs)
      : undefined;

    child.on("error", (error: NodeJS.ErrnoException) => {
      pid = null;
      done = true;
      clearTimeout(timer);
      if (!existsSync(cwd)) resolve(failed("missing-folder", -1));
      else if (error.code === "ENOENT") resolve(failed("missing-git", 127));
      else reject(error);
    });
    child.on("exit", (exitCode) => {
      pid = null;
      code = exitCode ?? -1;
      if (timedOut) finish();
    });
    child.on("close", finish);
    if (opts.stdin !== undefined) {
      // Git may exit before reading it all; the exit code carries that failure.
      child.stdin?.on("error", () => {});
      child.stdin?.end(opts.stdin);
    }
  });
}

export class GitError extends Error {
  code: string;
  constructor(message: string, code = "git_error") {
    super(message);
    this.code = code;
  }
}

/** Lines in which git says what it is doing, not what went wrong. */
const PROGRESS =
  /^(Cloning into |From |To |Receiving |Resolving |Updating |warning: |hint: |remote: (Enumerating|Counting|Compressing|Total) )|^ [^!] /;

const MESSAGES: readonly (readonly [RegExp, string])[] = [
  [/not a git repository|must be run in a work tree/, "Not a Git repository."],
  [
    /dubious ownership|unsafe repository/,
    "Git refuses this folder because another user owns it (see Git's safe.directory setting).",
  ],
  [
    /authentication failed|could not read username|permission denied \(publickey\)|terminal prompts disabled/,
    "Authentication failed.",
  ],
  [
    /non-fast-forward|rejected.*fetch first|rejected.*non-fast/,
    "Push rejected: the remote contains newer commits.",
  ],
  [
    /could not resolve host|connection timed out|unable to (access|connect)|network is unreachable|failed to connect/,
    "Network error: could not reach the remote.",
  ],
  [
    /no configured push destination|no upstream|there is no tracking information/,
    "No upstream branch is configured for this branch.",
  ],
  [
    /dst refspec|remote part of the refspec/,
    "The remote does not have the requested branch.",
  ],
  [/already up to date/, "Already up to date."],
];

/** The user-facing message for a git failure. */
export function classifyGitError(
  args: string[],
  stderr: string,
  code: number,
): string {
  const text = stderr.toLowerCase();
  const head = (args[0] ?? "").toLowerCase();
  if (code === 127 || text.includes("git not found"))
    return "Git is not installed.";
  for (const [pattern, message] of MESSAGES)
    if (pattern.test(text)) return message;
  if (head === "pull" && text.includes("you have unstaged changes"))
    return "Cannot pull while uncommitted changes exist.";
  const lines = stderr.split(/[\r\n]+/).filter((line) => line.trim());
  const reason = lines.find((line) => !PROGRESS.test(line)) ?? "";
  return `Git operation failed (${head || "git"}): ${reason.trim() || "unknown error"}`;
}

export function ensureOk(
  label: string,
  args: string[],
  result: GitResult,
): void {
  if (result.ok) return;
  switch (result.cause) {
    case "missing-git":
      throw new GitError("Git is not installed.", "git_missing");
    case "missing-folder":
      throw new GitError("The folder no longer exists.", "no_folder");
    case "timeout":
      throw new GitError(`${label} timed out.`, "timeout");
    case "truncated":
      throw new GitError(
        `${label} produced too much output and was stopped.`,
        "truncated",
      );
    case "git":
      throw new GitError(classifyGitError(args, result.stderr, result.code));
  }
}

let available: boolean | null = null;

export async function isGitAvailable(): Promise<boolean> {
  available ??= (
    await runGit(process.cwd(), ["--version"], { timeoutMs: 5000 })
  ).ok;
  return available;
}

// One queue per repository: stage, commit, pull and push never overlap on the
// same working tree, and switching repositories waits for them to drain.
const queues = new Map<string, Promise<unknown>>();

export function withRepoLock<T>(
  repoPath: string,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = queues.get(repoPath) ?? Promise.resolve();
  const next = previous.then(fn, fn);
  queues.set(
    repoPath,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}
