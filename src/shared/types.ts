// Shared types between the native server and the browser UI.

export type ChangeKind =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "copied"
  | "untracked"
  | "unmerged"
  | "typechange";

export type FileSection = "staged" | "unstaged";

/** A single appearance of a file in either the staged or unstaged section.
 *  A file with both staged and unstaged changes yields two FileChange objects. */
export interface FileChange {
  /** Stable id used for selection/diff keying. */
  id: string;
  /** Display path (the new path for renames). */
  path: string;
  /** Old path, present for renames/copies. */
  oldPath?: string;
  kind: ChangeKind;
  section: FileSection;
  /** Raw index status code (x) and worktree status code (y) from porcelain v2. */
  indexStatus?: string;
  worktreeStatus?: string;
  /** Rename/copy similarity percentage (0-100) when available. */
  similarity?: number;
}

export interface BranchInfo {
  /** Current branch name, or null for unborn/detached HEAD. */
  head: string | null;
  unborn: boolean;
  detached: boolean;
  upstream?: string;
  ahead?: number;
  behind?: number;
}

export interface PushInfo {
  allowed: boolean;
  reason?: string;
  remote?: string;
  /** The remote's resolved default branch, e.g. "main" or "origin/main". */
  defaultBranch?: string;
}

export interface PullInfo {
  allowed: boolean;
  reason?: string;
}

export interface RepoStatus {
  open: boolean;
  repoPath: string | null;
  isGitRepo: boolean;
  gitAvailable: boolean;
  error?: string;
  branch: BranchInfo;
  files: FileChange[];
  stagedCount: number;
  unstagedCount: number;
  remotes: string[];
  defaultRemote: string;
  /** Browser URL of the default remote, when it can be opened as a web page. */
  remoteUrl?: string;
  remoteDefaultBranch?: string;
  push: PushInfo;
  pull: PullInfo;
  /** The user's home folder, sent while no repository is open. */
  home?: string;
  /** The OS login name this server runs as (the `USER` of the process). */
  user?: string;
}

export interface DiffResult {
  path: string;
  staged: boolean;
  kind: ChangeKind | "untracked";
  isBinary: boolean;
  truncated: boolean;
  tooLarge: boolean;
  added: number;
  removed: number;
  /** Unified diff text (may be truncated). Empty for binary files. */
  diff: string;
  truncatedNote?: string;
}

export interface Preferences {
  schemaVersion: number;
  lastRepositoryPath?: string;
}

export interface FsEntry {
  name: string;
  path: string;
  isDirectory: boolean;
}

export interface ApiError {
  error: string;
  code?: string;
}
