// What a repository looks like to the API: porcelain-v2 parsing, the status a
// refresh returns, diffs, preferences, and the push/pull rules. Git does the work.
import {
  closeSync,
  mkdirSync,
  openSync,
  readSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  BranchInfo,
  ChangeKind,
  DiffResult,
  FileChange,
  PullInfo,
  PushInfo,
  RepoStatus,
} from "../shared/types.ts";
import { classifyGitError, ensureOk, isGitAvailable, runGit } from "./git.ts";

// ---------------------------------------------------------------------------
// `git status --porcelain=v2 -z --branch --untracked-files=all`
// ---------------------------------------------------------------------------

const KIND: Record<string, ChangeKind> = {
  M: "modified",
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "copied",
  T: "typechange",
  U: "unmerged",
};
const kindOf = (code: string): ChangeKind => KIND[code] ?? "modified";
const unchanged = (code: string): boolean => code === "." || code === " ";

/** The path of a record: the remainder after its N space-separated fields, so
 *  names with spaces, tabs or newlines survive. */
function rest(record: string, fields: number): string {
  let at = -1;
  for (let i = 0; i < fields; i++) {
    at = record.indexOf(" ", at + 1);
    if (at === -1) return "";
  }
  return record.slice(at + 1);
}

export interface ParsedStatus {
  branch: BranchInfo;
  files: FileChange[];
  stagedCount: number;
  unstagedCount: number;
}

export function parseStatus(raw: string): ParsedStatus {
  const branch: BranchInfo = { head: null, unborn: false, detached: false };
  const files: FileChange[] = [];
  const parsed: ParsedStatus = {
    branch,
    files,
    stagedCount: 0,
    unstagedCount: 0,
  };
  const tokens = raw.split("\0");

  const add = (
    path: string,
    section: "staged" | "unstaged",
    kind: ChangeKind,
    extra: Partial<FileChange>,
  ): void => {
    if (section === "staged") parsed.stagedCount++;
    else parsed.unstagedCount++;
    files.push({ id: `${section}:${path}`, path, kind, section, ...extra });
  };

  for (let i = 0; i < tokens.length; i++) {
    const record = tokens[i] ?? "";
    if (!record) continue;
    switch (record[0]) {
      case "#": {
        const body = record.slice(2);
        if (body.startsWith("branch.head ")) {
          const name = body.slice(12);
          if (name === "(initial)") branch.unborn = true;
          else if (name === "(detached)") branch.detached = true;
          else branch.head = name;
        } else if (body.startsWith("branch.upstream "))
          branch.upstream = body.slice(16);
        else if (body.startsWith("branch.ab ")) {
          const ahead = /\+(\d+)/.exec(body);
          const behind = /-(\d+)/.exec(body);
          if (ahead) branch.ahead = Number(ahead[1]);
          if (behind) branch.behind = Number(behind[1]);
        }
        break;
      }
      case "?":
        add(record.slice(2), "unstaged", "untracked", {});
        break;
      case "1": {
        const xy = record.split(" ")[1] ?? "..";
        const path = rest(record, 8);
        if (!unchanged(xy[0] ?? "."))
          add(path, "staged", kindOf(xy[0] ?? "M"), { indexStatus: xy[0] });
        if (!unchanged(xy[1] ?? "."))
          add(path, "unstaged", kindOf(xy[1] ?? "M"), {
            worktreeStatus: xy[1],
          });
        break;
      }
      case "2": {
        const fields = record.split(" ");
        const xy = fields[1] ?? "..";
        const scoreRaw = fields[8] ?? "R100";
        const path = rest(record, 9);
        const oldPath = tokens[++i] ?? path;
        const score = Number.parseInt(scoreRaw.slice(1), 10);
        const similarity = Number.isNaN(score) ? undefined : score;
        if (!unchanged(xy[0] ?? "."))
          add(path, "staged", xy[0] === "C" ? "copied" : "renamed", {
            oldPath,
            indexStatus: xy[0],
            similarity,
          });
        if (!unchanged(xy[1] ?? "."))
          add(path, "unstaged", kindOf(xy[1] ?? "M"), {
            oldPath,
            worktreeStatus: xy[1],
            similarity,
          });
        break;
      }
      case "u":
        add(rest(record, 10), "unstaged", "unmerged", {
          worktreeStatus: record.split(" ")[1]?.[1],
        });
        break;
    }
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// The open repository and the status a refresh returns
// ---------------------------------------------------------------------------

export interface RepoMeta {
  root: string;
  remotes: string[];
  defaultRemote: string;
  /** Browser-facing URL of the default remote, when it has a web address. */
  remoteUrl: string | null;
  /** The remote's default branch, or null while it is unknown. */
  remoteDefaultBranch: string | null;
}

/** The open repository, as the handlers share it. It is one object for the life
 *  of the process: `statusOf` writes to it (a repository that has gone away is
 *  closed), so it is never copied. */
export interface RepoState {
  repoPath: string | null;
  /** The work-tree root, resolved once and cached: one process fewer. */
  toplevel: string | null;
  /** Cached remote list and default branch; null when it must be re-read. */
  meta: RepoMeta | null;
  defaultRemote: string;
}

export const createRepoState = (
  repoPath: string | null,
  defaultRemote = "origin",
): RepoState => ({
  repoPath,
  toplevel: null,
  meta: null,
  defaultRemote,
});

/**
 * The login name this process runs as: `USER`, then `LOGNAME`, then the last
 * part of the home folder. Resolved once and cached — an environment lookup
 * and (at most) one `homedir()`, never a child process, so showing it costs
 * nothing on any request after the first.
 */
let cachedUser: string | null = null;

export function usernameFromEnv(
  env: Record<string, string | undefined>,
  home: string,
): string {
  return (
    env.USER?.trim() ||
    env.LOGNAME?.trim() ||
    home.replace(/\/+$/, "").split("/").pop() ||
    "user"
  );
}

export function localUsername(): string {
  if (cachedUser === null) cachedUser = usernameFromEnv(process.env, homedir());
  return cachedUser;
}

export const noRepo = (gitAvailable: boolean, error?: string): RepoStatus => ({
  open: false,
  repoPath: null,
  isGitRepo: false,
  gitAvailable,
  error,
  branch: { head: null, unborn: false, detached: false },
  files: [],
  stagedCount: 0,
  unstagedCount: 0,
  remotes: [],
  defaultRemote: "origin",
  push: { allowed: false, reason: "No repository is open." },
  pull: { allowed: false, reason: "No repository is open." },
  home: homedir(),
  user: localUsername(),
});

/** Push only on the remote's default branch; unknown (null) blocks it. */
export function pushInfo(
  branch: BranchInfo,
  remoteDefaultBranch: string | null,
): PushInfo {
  const push: PushInfo = {
    allowed: false,
    defaultBranch: remoteDefaultBranch ?? undefined,
  };
  if (!branch.head)
    push.reason = branch.unborn
      ? "Create an initial commit before pushing."
      : "Detached HEAD: check out a branch to push.";
  else if (remoteDefaultBranch == null)
    push.reason =
      "The remote's default branch is not known yet. Fetch to resolve it.";
  else if (branch.head !== remoteDefaultBranch)
    push.reason = `Push is enabled only on the default branch '${remoteDefaultBranch}'.`;
  else push.allowed = true;
  return push;
}

const REASONS: Record<string, string> = {
  truncated:
    "The working tree has too many changes to display (status exceeded the output limit).",
  timeout: "Reading the repository status timed out. Try refreshing.",
  "missing-git": "Git is not installed.",
  "missing-folder": "The folder no longer exists.",
};

/** Turn a Git remote into a page a browser can open. SSH and git:// remotes
 *  become https URLs; local filesystem remotes have no web address. */
export function webUrlForRemote(remote: string): string | undefined {
  const raw = remote.trim();
  if (!raw) return undefined;

  let host: string;
  let pathname: string;
  let scheme = "https:";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return undefined;
    }
    if (url.protocol === "file:") return undefined;
    if (url.protocol === "http:" || url.protocol === "https:") {
      host = url.host;
      pathname = url.pathname;
      scheme = url.protocol;
    } else if (url.protocol === "ssh:" || url.protocol === "git:") {
      host = url.hostname;
      pathname = url.pathname;
    } else {
      return undefined;
    }
  } else {
    // SCP-like syntax: git@github.com:owner/repo.git
    const match = /^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/.exec(raw);
    if (!match) return undefined;
    const hostPart = match[1] ?? "";
    const pathPart = match[2] ?? "";
    // A single letter before the colon is a Windows drive, not a host.
    if (/^[a-z]$/i.test(hostPart)) return undefined;
    host = hostPart;
    pathname = `/${pathPart.replace(/^\/+/, "")}`;
  }

  pathname = pathname
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
  if (!pathname) return undefined;
  return `${scheme}//${host}${pathname}`;
}

/** The remote list, and the remote's default branch, from a `git remote` output
 *  already in hand. Never touches the network: an unknown default stays unknown
 *  and push is disabled until a fetch resolves it, it is never guessed. */
async function readRemotes(
  root: string,
  preferred: string,
  list: string,
): Promise<RepoMeta> {
  const remotes = list
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const found = remotes.includes(preferred) ? preferred : (remotes[0] ?? "");
  let remoteDefaultBranch: string | null = null;
  let remoteUrl: string | null = null;
  if (found) {
    const [head, url] = await Promise.all([
      runGit(root, ["symbolic-ref", "--short", `refs/remotes/${found}/HEAD`], {
        readOnly: true,
        timeoutMs: 5000,
      }),
      runGit(root, ["remote", "get-url", found], {
        readOnly: true,
        timeoutMs: 5000,
      }),
    ]);
    if (head.ok && head.stdout.trim())
      remoteDefaultBranch = head.stdout.trim().replace(/^[^/]+\//, "");
    if (url.ok) remoteUrl = webUrlForRemote(url.stdout) ?? null;
  }
  return {
    root,
    remotes,
    defaultRemote: found || preferred,
    remoteUrl,
    remoteDefaultBranch,
  };
}

/** The status a refresh returns. `persist` records the open repository (or its
 *  loss) so the next launch reopens it. */
export async function statusOf(
  state: RepoState,
  persist: (path: string | null) => void,
): Promise<RepoStatus> {
  if (!(await isGitAvailable())) return noRepo(false, "Git is not installed.");
  if (!state.repoPath) return noRepo(true);

  if (!state.toplevel) {
    const top = await runGit(state.repoPath, ["rev-parse", "--show-toplevel"], {
      readOnly: true,
      timeoutMs: 5000,
    });
    if (!top.ok || !top.stdout.trim()) {
      state.repoPath = null;
      state.toplevel = null;
      persist(null);
      return noRepo(
        true,
        top.ok
          ? "Not a Git repository."
          : (REASONS[top.cause] ??
              classifyGitError(["rev-parse"], top.stderr, top.code)),
      );
    }
    state.toplevel = top.stdout.trim();
  }
  const root = state.toplevel;

  // The remote list changes rarely and is independent of status, so it is
  // cached; "no remotes" is not, so a remote added in a terminal is noticed.
  const cached =
    state.meta?.root === root && state.meta.remotes.length > 0
      ? state.meta
      : null;
  const [status, remoteList] = await Promise.all([
    runGit(
      root,
      ["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all"],
      {
        readOnly: true,
        timeoutMs: 15000,
        maxBytes: 16 * 1024 * 1024,
      },
    ),
    cached
      ? null
      : runGit(root, ["remote"], { readOnly: true, timeoutMs: 5000 }),
  ]);

  if (!status.ok) {
    if (status.cause === "missing-folder") {
      state.repoPath = null;
      state.toplevel = null;
      persist(null);
    }
    return noRepo(
      status.cause !== "missing-git",
      REASONS[status.cause] ??
        classifyGitError(["status"], status.stderr, status.code),
    );
  }

  state.meta =
    cached ??
    (await readRemotes(root, state.defaultRemote, remoteList?.stdout ?? ""));
  const remotes = state.meta;
  const parsed = parseStatus(status.stdout);
  const remote = remotes.remotes.includes(remotes.defaultRemote)
    ? remotes.defaultRemote
    : "";
  const push = pushInfo(parsed.branch, remotes.remoteDefaultBranch);
  push.remote = remote;
  if (!remote) {
    push.allowed = false;
    push.reason = "No remote repository is configured.";
  }
  const pull: PullInfo = { allowed: false };
  if (!parsed.branch.head) pull.reason = "No branch is checked out.";
  else if (parsed.stagedCount > 0 || parsed.unstagedCount > 0)
    pull.reason = "Cannot pull while uncommitted changes exist.";
  else if (!parsed.branch.upstream)
    pull.reason = "This branch has no upstream configured.";
  else pull.allowed = true;

  return {
    open: true,
    repoPath: root,
    isGitRepo: true,
    gitAvailable: true,
    user: localUsername(),
    branch: parsed.branch,
    files: parsed.files,
    stagedCount: parsed.stagedCount,
    unstagedCount: parsed.unstagedCount,
    remotes: remotes.remotes,
    defaultRemote: remotes.defaultRemote,
    remoteUrl: remotes.remoteUrl ?? undefined,
    remoteDefaultBranch: remotes.remoteDefaultBranch ?? undefined,
    push,
    pull,
  };
}

/** The changes of one path, without scanning the whole tree. */
export async function changesOf(
  repoPath: string,
  path: string,
): Promise<FileChange[]> {
  const result = await runGit(
    repoPath,
    ["status", "--porcelain=v2", "-z", "--untracked-files=all", "--", path],
    {
      readOnly: true,
      timeoutMs: 15000,
      maxBytes: 1024 * 1024,
    },
  );
  return result.ok ? parseStatus(result.stdout).files : [];
}

// ---------------------------------------------------------------------------
// Preferences: the repository to reopen on the next launch
// ---------------------------------------------------------------------------

const configDir = (): string => {
  const xdg = process.env.XDG_CONFIG_HOME;
  return xdg
    ? join(xdg, "git-client")
    : join(homedir(), ".config", "git-client");
};

/** Read one own property of untrusted parsed JSON without assuming its type. */
export function jsonField(data: unknown, name: string): unknown {
  return typeof data === "object" && data !== null && Object.hasOwn(data, name)
    ? Object.getOwnPropertyDescriptor(data, name)?.value
    : undefined;
}

export function readPreferences(): { lastRepositoryPath?: string } {
  try {
    const path = jsonField(
      JSON.parse(readFileSync(join(configDir(), "config.json"), "utf8")),
      "lastRepositoryPath",
    );
    return typeof path === "string" ? { lastRepositoryPath: path } : {};
  } catch {
    return {};
  }
}

/** Record the open repository for the next launch; best effort. */
export function saveRepository(path: string | null): void {
  try {
    const dir = configDir();
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `.config.${process.pid}.${Date.now()}.tmp`);
    writeFileSync(
      tmp,
      JSON.stringify(
        { schemaVersion: 1, lastRepositoryPath: path ?? undefined },
        null,
        2,
      ),
    );
    renameSync(tmp, join(dir, "config.json")); // atomic: a crash never leaves half a file
  } catch {
    /* best effort */
  }
}

// ---------------------------------------------------------------------------
// Diffs
// ---------------------------------------------------------------------------

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_LINES = 2000;
const BINARY_SAMPLE = 8192;
const TRUNCATED_NOTE = `Diff truncated to the first ${MAX_LINES} lines (2.0 MB cap). Open the file in an editor to see the rest.`;

const sizeLabel = (bytes: number): string =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${(bytes / 1024).toFixed(1)} KB`;

/** Changed lines, counted from the hunks of a unified diff. */
function countLines(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  let inHunk = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("@@")) inHunk = true;
    else if (!inHunk) continue;
    else if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { added, removed };
}

/** A NUL byte in the first 8 KiB marks a file as binary, as Git does. */
function sampleUntracked(
  repoPath: string,
  filePath: string,
): { binary: boolean; size: number } {
  try {
    const path = join(repoPath, filePath);
    const stat = statSync(path);
    if (!stat.isFile() || stat.size === 0) return { binary: false, size: 0 };
    const sample = Buffer.alloc(Math.min(BINARY_SAMPLE, stat.size));
    const fd = openSync(path, "r");
    try {
      const read = readSync(fd, sample, 0, sample.length, 0);
      return { binary: sample.subarray(0, read).includes(0), size: stat.size };
    } finally {
      closeSync(fd);
    }
  } catch {
    return { binary: false, size: 0 };
  }
}

export async function diffOf(
  repoPath: string,
  filePath: string,
  staged: boolean,
  kind: ChangeKind | "untracked",
): Promise<DiffResult> {
  const base: DiffResult = {
    path: filePath,
    staged,
    kind,
    isBinary: false,
    truncated: false,
    tooLarge: false,
    added: 0,
    removed: 0,
    diff: "",
  };

  if (kind === "untracked") {
    const { binary, size } = sampleUntracked(repoPath, filePath);
    if (binary) return { ...base, isBinary: true };
    if (size > MAX_BYTES)
      return {
        ...base,
        tooLarge: true,
        truncatedNote: `This untracked file is ${sizeLabel(size)}; the diff is not shown here.`,
      };
    const result = await runGit(
      repoPath,
      ["diff", "--no-index", "--no-color", "--", "/dev/null", filePath],
      {
        maxBytes: MAX_BYTES,
        maxLines: MAX_LINES,
        timeoutMs: 20000,
      },
    );
    // `git diff --no-index` exits 1 when the files differ; anything else failed.
    const truncated = !result.ok && result.cause === "truncated";
    if (
      !result.ok &&
      !truncated &&
      !(result.cause === "git" && result.code === 1)
    )
      ensureOk("Reading the file's diff", ["diff"], result);
    return truncated
      ? {
          ...base,
          diff: result.stdout,
          ...countLines(result.stdout),
          truncated: true,
          truncatedNote: TRUNCATED_NOTE,
        }
      : { ...base, diff: result.stdout, ...countLines(result.stdout) };
  }

  // Tracked: let numstat say whether it is binary and how big the change is.
  const stats = await runGit(
    repoPath,
    [
      "diff",
      ...(staged ? ["--cached"] : []),
      "--numstat",
      "-z",
      "--",
      filePath,
    ],
    {
      readOnly: true,
      timeoutMs: 20000,
    },
  );
  ensureOk("Reading diff stats", ["diff"], stats);
  let added = 0;
  let removed = 0;
  let binary = false;
  for (const record of stats.stdout.split("\0")) {
    if (!record) continue;
    const [a, d] = record.split("\t");
    if (a === "-" && d === "-") binary = true;
    added += Number.parseInt(a ?? "0", 10) || 0;
    removed += Number.parseInt(d ?? "0", 10) || 0;
  }
  if (binary) return { ...base, isBinary: true };
  // numstat undercounts (it leaves out context), so a count already above the
  // cap means the full diff certainly is: do not spawn git diff for it.
  if (added + removed > MAX_LINES)
    return {
      ...base,
      added,
      removed,
      tooLarge: true,
      truncated: true,
      truncatedNote: `Diff has ${added + removed} changed lines; preview skipped. Open the file in an editor to see the changes.`,
    };

  const result = await runGit(
    repoPath,
    [
      "diff",
      ...(staged ? ["--cached"] : []),
      "--no-ext-diff",
      "--no-color",
      "--unified=3",
      "--",
      filePath,
    ],
    { maxBytes: MAX_BYTES, maxLines: MAX_LINES, timeoutMs: 30000 },
  );
  const truncated = !result.ok && result.cause === "truncated";
  if (!result.ok && !truncated) ensureOk("Reading the diff", ["diff"], result);
  return truncated
    ? {
        ...base,
        diff: result.stdout,
        added,
        removed,
        truncated: true,
        truncatedNote: TRUNCATED_NOTE,
      }
    : { ...base, diff: result.stdout, added, removed };
}
