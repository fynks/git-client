// API routes, authentication, and Git orchestration.
import type {
  ApiError,
  ChangeKind,
  DiffResult,
  PullInfo,
  PushInfo,
  RepoStatus,
} from "../../../src/shared/types.ts";
import {
  GitError,
  classifyGitError,
  ensureOk,
  gitErrorFrom,
  isGitAvailable,
  runGit,
  withRepoLock,
  type RunResult,
} from "./git.ts";
import {
  MAX_BODY_BYTES,
  plainText,
  Router,
  SERVER_LIMITS,
  type Context,
  type Reply,
} from "./http.ts";
import { parseStatus } from "./status-parser.ts";
import { getDiff } from "./diff.ts";
import {
  COOKIE_NAME,
  CSP,
  buildCookie,
  generateToken,
  hostAccepted,
  type HostPolicy,
  originAccepted,
  parseCookies,
} from "./security.ts";
import { readPreferences, writePreferences } from "./preferences.ts";
import { openFolderPicker } from "./folder-picker.ts";
import { serveUi } from "./static.ts";
import type { Presence } from "./lifecycle.ts";
import { join } from "node:path";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { APP_VERSION } from "./version.ts";

export interface RepoMeta {
  repoPath: string;
  remotes: string[];
  defaultRemote: string;
  /** The remote's default branch, or null while it is not yet known. */
  remoteDefaultBranch: string | null;
}

export interface ServerContext {
  /** Launcher handshake token, embedded in the browser-launch URL. */
  token: string;
  /** Session secret stored in the HttpOnly cookie. Rotates independently. */
  session: string;
  viteUrl: string | null;
  uiRoot: string | null;
  defaultRemote: string;
  repoPath: string | null;
  /** Development/preview mode: skip auth + origin checks (never the default). */
  devMode: boolean;
  /** Listening on the loopback only: refuse requests for any other host name. */
  localOnly: boolean;
  /** Further Host names to answer to, from `GIT_CLIENT_TRUSTED_HOSTS`. */
  allowedHosts: ReadonlySet<string>;
  /** The port actually bound, filled in once `listen` returns; 0 before. */
  port: number;
  /** `repoPath` as Git names it (the work-tree root), once known. Refreshes
   *  use it instead of asking Git again: one process fewer per refresh. */
  toplevel: string | null;
  /** Which browser tabs have the app open; empty-and-idle means exit. */
  presence: Presence;
  /** Features this server has that the shared UI may use (see /api/health). */
  features: readonly string[];
  /** Cached, rarely-changing repository metadata. Invalidated on open/close/clone/pull/fetch. */
  repoMeta: RepoMeta | null;
}

/** Resident memory of this process, from /proc/self/statm (4 KiB pages). */
/** When this process started, for the dashboard's uptime. */
const STARTED_AT = Date.now();

function selfMemoryBytes(): number {
  try {
    const pages = Number(
      readFileSync("/proc/self/statm", "utf8").split(" ")[1],
    );
    return pages * 4096;
  } catch {
    return 0;
  }
}

function welcomeStatus(gitAvailable: boolean, error?: string): RepoStatus {
  return {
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
  };
}

/** Why git does not accept a folder as a repository. */
function openError(r: RunResult): string {
  return r.ok
    ? "Not a Git repository."
    : gitErrorFrom("Opening the repository", ["rev-parse"], r).message;
}

/** The changes Git reports for one path, without scanning the whole tree. */
async function statusForPath(
  repoPath: string,
  path: string,
): Promise<RepoStatus["files"]> {
  const r = await runGit(
    repoPath,
    ["status", "--porcelain=v2", "-z", "--untracked-files=all", "--", path],
    { readOnly: true, timeoutMs: 15000, maxBytes: 1024 * 1024 },
  );
  return r.ok ? parseStatus(r.stdout).files : [];
}

async function computeStatus(ctx: ServerContext): Promise<RepoStatus> {
  const gitAvailable = await isGitAvailable();
  if (!gitAvailable) return welcomeStatus(false, "Git is not installed.");

  const repoPath = ctx.repoPath;
  if (!repoPath) return welcomeStatus(true);

  // The work-tree root is resolved once (on open, on clone, or on the first
  // refresh after a launch) and cached: `git status` reports the same failures
  // as `git rev-parse` for a folder that vanished, so a refresh needs no
  // second process. That matters on a spinning disk, where every process means
  // more seeks.
  let repoRoot = ctx.toplevel;
  if (!repoRoot) {
    const top = await runGit(repoPath, ["rev-parse", "--show-toplevel"], {
      readOnly: true,
      timeoutMs: 5000,
    });
    if (!top.ok || !top.stdout.trim()) {
      ctx.repoPath = null;
      ctx.toplevel = null;
      persistLastRepo(null);
      return welcomeStatus(true, openError(top));
    }
    repoRoot = top.stdout.trim();
    ctx.toplevel = repoRoot;
  }

  // Status is always required. The remote list is independent of it and changes
  // rarely, so cache it (and the resolved default-branch) and run it alongside
  // status only on a cache miss. This drops a normal refresh from 4 git
  // processes to 1-2. "No remotes" is not cached: fetching is off then, so
  // nothing would ever notice a remote that is added in a terminal.
  const cached =
    ctx.repoMeta?.repoPath === repoRoot && ctx.repoMeta.remotes.length > 0
      ? ctx.repoMeta
      : null;

  const statusTask = runGit(
    repoRoot,
    ["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all"],
    { readOnly: true, timeoutMs: 15000, maxBytes: 16 * 1024 * 1024 },
  );
  const remotesTask: Promise<RunResult | null> = cached
    ? Promise.resolve(null)
    : runGit(repoRoot, ["remote"], { readOnly: true, timeoutMs: 5000 });
  const [statusRaw, remotesR] = await Promise.all([statusTask, remotesTask]);

  // A truncated, timed-out or failed status must never be presented as a
  // complete (clean) working tree — fail explicitly instead.
  if (!statusRaw.ok) {
    if (statusRaw.cause === "missing-folder") {
      ctx.repoPath = null;
      ctx.toplevel = null;
      persistLastRepo(null);
    }
    const msg =
      statusRaw.cause === "truncated"
        ? "The working tree has too many changes to display (status exceeded the output limit)."
        : statusRaw.cause === "timeout"
          ? "Reading the repository status timed out. Try refreshing."
          : statusRaw.cause === "missing-git"
            ? "Git is not installed."
            : statusRaw.cause === "missing-folder"
              ? "The folder no longer exists."
              : classifyGitError(["status"], statusRaw.stderr, statusRaw.code);
    return welcomeStatus(statusRaw.cause !== "missing-git", msg);
  }

  let remotes: string[];
  let defaultRemote: string;
  let remoteDefaultBranch: string | null;
  if (cached) {
    remotes = cached.remotes;
    defaultRemote = cached.defaultRemote;
    remoteDefaultBranch = cached.remoteDefaultBranch;
  } else {
    remotes = (remotesR?.stdout ?? "")
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    const remote = remotes.includes(ctx.defaultRemote)
      ? ctx.defaultRemote
      : (remotes[0] ?? "");
    defaultRemote = remote || ctx.defaultRemote;
    // Only read the already-resolved local symref here — status must never hit
    // the network. An unknown default branch stays unknown (push is disabled
    // until a fetch resolves it); it is never guessed as "main".
    remoteDefaultBranch = null;
    if (remote) {
      const sref = await runGit(
        repoRoot,
        ["symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`],
        { readOnly: true, timeoutMs: 5000 },
      );
      if (sref.ok && sref.stdout.trim()) {
        remoteDefaultBranch = sref.stdout.trim().replace(/^[^/]+\//, "");
      }
    }
    ctx.repoMeta = {
      repoPath: repoRoot,
      remotes,
      defaultRemote,
      remoteDefaultBranch,
    };
  }

  const parsed = parseStatus(statusRaw.stdout);
  // defaultRemote was derived from this same remote list, so it is either a
  // member of it or there are no remotes at all.
  const remote = remotes.includes(defaultRemote) ? defaultRemote : "";

  const branchName = parsed.branch.head;

  const push = computePushInfo(parsed.branch, remoteDefaultBranch);
  push.remote = remote;
  if (!remote) {
    push.allowed = false;
    push.reason = "No remote repository is configured.";
  }

  const pull: PullInfo = { allowed: false };
  if (!branchName) pull.reason = "No branch is checked out.";
  else if (parsed.unstagedCount > 0 || parsed.stagedCount > 0)
    pull.reason = "Cannot pull while uncommitted changes exist.";
  else if (!parsed.branch.upstream)
    pull.reason = "This branch has no upstream configured.";
  else pull.allowed = true;

  return {
    open: true,
    repoPath: repoRoot,
    isGitRepo: true,
    gitAvailable: true,
    branch: parsed.branch,
    files: parsed.files,
    stagedCount: parsed.stagedCount,
    unstagedCount: parsed.unstagedCount,
    remotes,
    defaultRemote,
    remoteDefaultBranch: remoteDefaultBranch ?? undefined,
    push,
    pull,
  };
}

function persistLastRepo(path: string | null): void {
  const prefs = readPreferences();
  prefs.lastRepositoryPath = path ?? undefined;
  try {
    writePreferences(prefs);
  } catch {
    /* best effort */
  }
}

/** Drop the cached repository metadata so it is recomputed on the next status. */
function invalidateRepoMeta(ctx: ServerContext): void {
  ctx.repoMeta = null;
}

/** Pure push-guard logic: push is only enabled on the remote's default branch.
 *  An unknown default branch (null) blocks push until a fetch resolves it. */
export function computePushInfo(
  branch: { head: string | null; unborn: boolean; detached: boolean },
  remoteDefaultBranch: string | null,
): PushInfo {
  const push: PushInfo = { allowed: false };
  if (remoteDefaultBranch != null) push.defaultBranch = remoteDefaultBranch;
  if (!branch.head) {
    push.reason = branch.unborn
      ? "Create an initial commit before pushing."
      : "Detached HEAD: check out a branch to push.";
  } else if (remoteDefaultBranch == null) {
    push.reason =
      "The remote's default branch is not known yet. Fetch to resolve it.";
  } else if (branch.head === remoteDefaultBranch) {
    push.allowed = true;
  } else {
    push.reason = `Push is enabled only on the default branch '${remoteDefaultBranch}'.`;
  }
  return push;
}

async function doStage(
  repoPath: string,
  path: string,
  oldPath?: string,
): Promise<void> {
  // For a rename the working tree holds "new added + old deleted"; staging only
  // the new path leaves the deletion unstaged. Stage both so Git records R100.
  // Pathspecs are interpreted literally (see runGit), so names containing glob
  // characters such as "[" stage exactly that file.
  const args = ["add", "-A", "--"];
  if (oldPath) args.push(oldPath);
  args.push(path);
  const r = await runGit(repoPath, args, { timeoutMs: 30000 });
  ensureOk("Staging the file", ["add", path], r);
}

async function doUnstage(
  repoPath: string,
  path: string,
  oldPath?: string,
): Promise<void> {
  // Before the first commit there is no HEAD to restore from; unstaging then
  // means taking the file out of the index. (`git restore` exists since git
  // 2.23; the README requires git >= 2.30.)
  const head = await runGit(
    repoPath,
    ["rev-parse", "--verify", "--quiet", "HEAD"],
    { readOnly: true, timeoutMs: 5000 },
  );
  const args = head.ok
    ? ["restore", "--staged", "--"]
    : ["rm", "--cached", "--force", "--quiet", "--"];
  if (oldPath) args.push(oldPath);
  args.push(path);
  const r = await runGit(repoPath, args, { timeoutMs: 30000 });
  ensureOk("Unstaging the file", ["restore"], r);
}

async function doCommit(repoPath: string, message: string): Promise<void> {
  const r = await runGit(repoPath, ["commit", "-F", "-"], {
    stdin: message,
    timeoutMs: 30000,
  });
  // Git reports an empty index on stdout ("nothing to commit, working tree
  // clean") and still exits 1; both streams are checked.
  if (
    !r.ok &&
    r.cause === "git" &&
    /nothing (added )?to commit|no changes added to commit|nothing staged/i.test(
      `${r.stdout}\n${r.stderr}`,
    )
  )
    throw new GitError("No changes are staged to commit.", "nothing_staged");
  ensureOk("Committing", ["commit"], r);
}

/**
 * Resolve and persist the remote's default branch
 * (`refs/remotes/<remote>/HEAD`). Called after fetch/pull, when the remote is
 * known to be reachable:
 *
 *  1. `git remote set-head <remote> --auto` queries the remote's HEAD.
 *  2. An empty remote advertises no refs, so it has no default branch to
 *     report yet — the first push establishes it, so fall back to the current
 *     branch. Without this, a fresh repository could never push at all.
 *     (`remote set-head <remote> <branch>` refuses while the tracking ref
 *     does not exist yet, so write the symref directly — that is exactly what
 *     it would create, and git accepts an unborn target.)
 *
 * Best effort: on failure the default branch stays unknown and push stays
 * disabled until a later fetch resolves it. Never guesses "main".
 */
async function refreshRemoteHead(
  repoPath: string,
  remote: string,
): Promise<void> {
  const auto = await runGit(
    repoPath,
    ["remote", "set-head", remote, "--auto"],
    { timeoutMs: 10000 },
  );
  if (auto.ok) return;
  // Distinguish "empty remote" (fallback applies) from offline/broken HEAD
  // (leave unknown): only an unadvertised-ref remote gets the local branch.
  const ls = await runGit(repoPath, ["ls-remote", remote], {
    timeoutMs: 10000,
    maxBytes: 64 * 1024,
  });
  if (!ls.ok || ls.stdout.trim()) return;
  const head = await runGit(repoPath, ["symbolic-ref", "--short", "HEAD"], {
    readOnly: true,
    timeoutMs: 5000,
  });
  const branch = head.stdout.trim();
  if (!head.ok || !branch) return;
  await runGit(
    repoPath,
    [
      "symbolic-ref",
      `refs/remotes/${remote}/HEAD`,
      `refs/remotes/${remote}/${branch}`,
    ],
    { timeoutMs: 5000 },
  );
}

async function doFetch(repoPath: string, remote: string): Promise<void> {
  const r = await runGit(repoPath, ["fetch", "--prune", remote], {
    timeoutMs: 180000,
  });
  ensureOk("Fetching", ["fetch"], r);
  await refreshRemoteHead(repoPath, remote);
}

async function doPull(repoPath: string, remote: string): Promise<void> {
  const r = await runGit(repoPath, ["pull", "--ff-only"], {
    timeoutMs: 180000,
  });
  if (
    !r.ok &&
    r.cause === "git" &&
    /not possible to fast-forward|non-fast-forward|rejected|diverg|fetch first/i.test(
      r.stderr,
    )
  ) {
    throw new GitError(
      "Pull rejected: your branch has diverged from the remote.",
    );
  }
  ensureOk("Pulling changes", ["pull"], r);
  await refreshRemoteHead(repoPath, remote);
}

async function doPush(
  repoPath: string,
  remote: string,
  branchName: string,
  hasUpstream: boolean,
): Promise<void> {
  // Always target the explicit default remote + branch so a branch whose
  // upstream points at a fork is never pushed there. Set upstream (-u) only
  // when none exists yet.
  const args = hasUpstream
    ? ["push", remote, branchName]
    : ["push", "-u", remote, branchName];
  const r = await runGit(repoPath, args, { timeoutMs: 180000 });
  ensureOk("Pushing commits", args, r);
}

async function doClone(url: string, destination: string): Promise<string> {
  const r = await runGit(
    process.cwd(),
    ["clone", "--progress", "--", url, destination],
    { timeoutMs: 300000 },
  );
  ensureOk("Cloning the repository", ["clone"], r);
  const top = await runGit(destination, ["rev-parse", "--show-toplevel"], {
    readOnly: true,
    timeoutMs: 5000,
  });
  if (!top.ok)
    throw new GitError(
      "Clone finished but the directory is not a Git repository.",
    );
  return top.stdout.trim();
}

// ---------------------------------------------------------------------------

function apiJson(data: unknown, status = 200): Reply {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "content-security-policy": "default-src 'none'",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  };
  return { status, headers, body: Buffer.from(JSON.stringify(data)) };
}

function apiError(message: string, status = 400, code?: string): Reply {
  const body: ApiError = { error: message, code };
  return apiJson(body, status);
}

function requireAuth(c: Context, session: string, devMode: boolean): boolean {
  if (devMode) return true;
  const cookies = parseCookies(c.req.header("cookie") ?? null);
  return cookies[COOKIE_NAME] === session;
}

export function buildApp(ctx: ServerContext): Router {
  const app = new Router();

  const policy = (): HostPolicy => ({
    localOnly: ctx.localOnly,
    allowedHosts: ctx.allowedHosts,
  });

  /** Every request must name a Host this server answers to, before any other
   *  check runs: a name that the policy refuses can never reach the API, even
   *  with a valid session (DNS rebinding). */
  app.use((c) => {
    if (ctx.devMode) return null; // --dev lifts the check, as it lifts the rest
    if (!hostAccepted(c.req.url.hostname, policy()))
      return apiError(
        "Git Client only answers at 127.0.0.1 and localhost.",
        403,
        "bad_host",
      );
    return null;
  });

  const mutateGuard = (c: Context): Reply | null => {
    if (ctx.devMode) {
      // Even the bypass counts as activity, so a preview does not exit.
      ctx.presence.touch();
      return null;
    }
    if (!requireAuth(c, ctx.session, ctx.devMode))
      return apiError("Authentication required.", 401, "unauthorized");
    // The page is still using the app: cancel any pending exit.
    ctx.presence.touch();
    // Mutations must carry an Origin this server answers as; same-origin GETs
    // may omit it. The accepted origins come from the server's own
    // configuration and the port it bound, never from the request.
    const isMutation = c.req.method !== "GET";
    const origin = c.req.header("origin");
    if (!originAccepted(origin, policy(), ctx.port, !isMutation))
      return apiError("Cross-origin request rejected.", 403, "bad_origin");
    return null;
  };

  /** Serialize a repository switch against outstanding mutations: wait for
   *  queued/running operations on the previous repository to drain first, so
   *  switching repositories can never interleave with an in-flight operation.
   *  (Operations themselves capture their repo path as an immutable snapshot
   *  when the request starts.) */
  const switchRepo = async (next: string | null): Promise<void> => {
    const prev = ctx.repoPath;
    if (prev && prev !== next) {
      await withRepoLock(prev, async () => {
        /* drain queued operations on the previous repository */
      });
    }
    ctx.repoPath = next;
    ctx.toplevel = null;
  };

  /** Authorize the request and snapshot the open repository path once. */
  const authorize = (
    c: Context,
  ): { ok: true; repo: string } | { ok: false; response: Reply } => {
    const guard = mutateGuard(c);
    if (guard) return { ok: false, response: guard };
    const repo = ctx.repoPath;
    if (!repo)
      return {
        ok: false,
        response: apiError("No repository is open.", 409, "no_repo"),
      };
    return { ok: true, repo };
  };

  /** Run a mutation under the repository lock; null means success. */
  const locked = async (
    repo: string,
    fn: () => Promise<void>,
  ): Promise<Reply | null> => {
    try {
      await withRepoLock(repo, fn);
    } catch (e) {
      return apiError((e as Error).message, 400);
    }
    return null;
  };

  const freshStatus = async (): Promise<Reply> =>
    apiJson(await computeStatus(ctx));

  /** File path arguments shared by the stage/unstage routes. */
  const fileArgs = async (c: Context) => {
    const body = await c.req.json();
    return {
      path: typeof body.path === "string" ? body.path : "",
      oldPath: typeof body.oldPath === "string" ? body.oldPath : undefined,
    };
  };

  app.get("/api/health", async () => {
    const gitAvailable = await isGitAvailable();
    return apiJson({
      ok: true,
      version: APP_VERSION,
      git: { available: gitAvailable },
      // What this backend can do that another one may not: the shared UI asks
      // once per page and uses only what is listed (see src/ui/api.ts).
      features: ctx.features,
    });
  });

  /** A page announced itself; the app is open in this tab. */
  app.post("/api/hello", async (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    const { client } = await c.req.json();
    ctx.presence.hello(typeof client === "string" ? client : "");
    return apiJson({ ok: true, tabs: ctx.presence.count() });
  });

  /** The page is going away (sent with navigator.sendBeacon on pagehide). */
  app.post("/api/bye", async (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    const { client } = await c.req.json();
    ctx.presence.bye(typeof client === "string" ? client : "");
    return apiJson({ ok: true, tabs: ctx.presence.count() });
  });

  /** The dashboard: what this process is, how long it has been up, what it is
   *  using, and the limits it applies. Authenticated like everything else. */
  app.get("/api/server", async (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    return apiJson({
      ok: true,
      name: "Git Client (ScriptC)",
      version: APP_VERSION,
      pid: process.pid,
      port: ctx.port,
      // Measured here rather than through process.uptime(), which ScriptC does
      // not provide; one subtraction is all it is.
      uptimeSeconds: Math.round((Date.now() - STARTED_AT) / 1000),
      // Resident set from /proc/self/statm: pages of 4 KiB on x86-64.
      memoryKiB: Math.round(selfMemoryBytes() / 1024),
      tabs: ctx.presence.count(),
      repoPath: ctx.repoPath,
      host: {
        localOnly: ctx.localOnly,
        trustedHosts: [...ctx.allowedHosts],
        features: ctx.features,
      },
      limits: {
        maxBodyBytes: MAX_BODY_BYTES,
        maxHeaders: SERVER_LIMITS.maxHeadersCount,
        headersTimeoutMs: SERVER_LIMITS.headersTimeout,
        requestTimeoutMs: SERVER_LIMITS.requestTimeout,
        keepAliveMs: SERVER_LIMITS.keepAliveTimeout,
      },
    });
  });

  /** Stop the server on purpose, from the page's dashboard. The reply goes out
   *  first: the page needs to know that the stop was accepted, and the exit is
   *  the same path a closed tab or a signal takes (lock removed, connections
   *  drained). Refused on a backend whose presence cannot stop it. */
  app.post("/api/shutdown", async (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    if (!ctx.features.includes("shutdown"))
      return apiError("This backend cannot be stopped from the page.", 409);
    // 30 ms: by then the reply is on the wire and the socket is idle, which the
    // exit path closes before it ends the process.
    setTimeout(() => ctx.presence.stop("asked to stop from the page"), 30);
    return apiJson({ ok: true, stopping: true });
  });

  app.get("/api/status", async (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    return apiJson(await computeStatus(ctx));
  });

  app.post("/api/open", async (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    const body = await c.req.json();
    const rawPath = typeof body.path === "string" ? body.path : "";
    if (!rawPath)
      return apiError("A repository path is required.", 422, "no_path");
    // No `stat` first: Git reports a missing folder itself (spawning in it
    // fails with ENOENT, which runGit names), so this is one syscall fewer and
    // there is no window between the check and the use.
    const top = await runGit(rawPath, ["rev-parse", "--show-toplevel"], {
      readOnly: true,
      timeoutMs: 5000,
    });
    if (!top.ok && top.cause === "missing-folder")
      return apiError("That path does not exist.", 422, "no_path");
    if (!top.ok || !top.stdout.trim())
      return apiError(openError(top), 422, "not_repo");
    const repoRoot = top.stdout.trim();
    await switchRepo(repoRoot);
    persistLastRepo(repoRoot);
    invalidateRepoMeta(ctx);
    return apiJson(await computeStatus(ctx));
  });

  app.post("/api/close", async (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    await switchRepo(null);
    persistLastRepo(null);
    invalidateRepoMeta(ctx);
    return apiJson(await computeStatus(ctx));
  });

  app.post("/api/stage", async (c) => {
    const a = authorize(c);
    if (!a.ok) return a.response;
    const { path, oldPath } = await fileArgs(c);
    if (!path) return apiError("A file path is required.", 422, "no_path");
    return (
      (await locked(a.repo, () => doStage(a.repo, path, oldPath))) ??
      (await freshStatus())
    );
  });

  app.post("/api/unstage", async (c) => {
    const a = authorize(c);
    if (!a.ok) return a.response;
    const { path, oldPath } = await fileArgs(c);
    if (!path) return apiError("A file path is required.", 422, "no_path");
    return (
      (await locked(a.repo, () => doUnstage(a.repo, path, oldPath))) ??
      (await freshStatus())
    );
  });

  app.post("/api/commit", async (c) => {
    const a = authorize(c);
    if (!a.ok) return a.response;
    const body = await c.req.json();
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message)
      return apiError("Commit message cannot be empty.", 422, "empty_message");
    // Git refuses an empty index by itself, so no status scan comes first: on
    // a large repository that scan costs far more than the commit it guards.
    const refused = await withRepoLock(a.repo, () => doCommit(a.repo, message))
      .then(() => null)
      .catch((error: unknown) =>
        error instanceof GitError && error.code === "nothing_staged"
          ? apiError("No changes are staged to commit.", 422, "nothing_staged")
          : apiError((error as Error).message, 400),
      );
    return refused ?? (await freshStatus());
  });

  app.post("/api/fetch", async (c) => {
    const a = authorize(c);
    if (!a.ok) return a.response;
    const status = await computeStatus(ctx);
    if (status.remotes.length === 0)
      return apiError("No remote repository is configured.", 409, "no_remote");
    const err = await locked(a.repo, () =>
      doFetch(a.repo, status.defaultRemote),
    );
    if (err) return err;
    invalidateRepoMeta(ctx);
    return freshStatus();
  });

  app.post("/api/pull", async (c) => {
    const a = authorize(c);
    if (!a.ok) return a.response;
    const status = await computeStatus(ctx);
    if (!status.pull.allowed)
      return apiError(
        status.pull.reason ?? "Cannot pull right now.",
        409,
        "pull_blocked",
      );
    const err = await locked(a.repo, () =>
      doPull(a.repo, status.defaultRemote),
    );
    if (err) return err;
    invalidateRepoMeta(ctx);
    return freshStatus();
  });

  app.post("/api/push", async (c) => {
    const a = authorize(c);
    if (!a.ok) return a.response;
    const status = await computeStatus(ctx);
    if (!status.push.allowed)
      return apiError(
        status.push.reason ?? "Push is not allowed right now.",
        409,
        "push_blocked",
      );
    const branchName = status.branch.head;
    if (!branchName)
      return apiError("No branch is checked out.", 409, "no_branch");
    const upstream = await runGit(
      a.repo,
      ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
      { readOnly: true, timeoutMs: 5000 },
    );
    const hasUpstream = upstream.ok && !!upstream.stdout.trim();
    return (
      (await locked(a.repo, () =>
        doPush(a.repo, status.defaultRemote, branchName, hasUpstream),
      )) ?? (await freshStatus())
    );
  });

  app.post("/api/clone", async (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    const body = await c.req.json();
    const url = typeof body.url === "string" ? body.url.trim() : "";
    const destination =
      typeof body.destination === "string" ? body.destination.trim() : "";
    if (!url) return apiError("A repository URL is required.", 422, "no_url");
    if (!destination)
      return apiError("A destination directory is required.", 422, "no_dest");
    const looksLikeUrl =
      /^(https?:\/\/|ssh:\/\/|git:\/\/|git@|file:\/\/)/.test(url) ||
      url.endsWith(".git") ||
      /^[a-zA-Z0-9_-]+@[^:/]+:/.test(url);
    if (!looksLikeUrl)
      return apiError("Unsupported repository URL.", 422, "bad_url");
    if (existsSync(destination))
      return apiError(
        "Destination directory already exists.",
        422,
        "dest_exists",
      );
    try {
      const root = await withRepoLock(destination, () =>
        doClone(url, destination),
      );
      await switchRepo(root);
      persistLastRepo(root);
      invalidateRepoMeta(ctx);
    } catch (e) {
      return apiError((e as Error).message, 400);
    }
    return freshStatus();
  });

  app.post("/api/picker", async (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    const body = await c.req.json();
    const start =
      typeof body.startPath === "string" && body.startPath
        ? body.startPath
        : (ctx.repoPath ?? homedir());
    const result = await openFolderPicker(start);
    return apiJson(result);
  });

  app.get("/api/fs/list", async (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    const requested = c.req.query("path") ?? homedir();
    const entries: { name: string; path: string; isDirectory: boolean }[] = [];
    try {
      // One directory read answers everything: `withFileTypes` avoids a `stat`
      // per entry, and the read itself reports a path that is not there, so no
      // separate existence check is needed either.
      for (const entry of readdirSync(requested, { withFileTypes: true })) {
        if (entry.isDirectory())
          entries.push({
            name: entry.name,
            path: join(requested, entry.name),
            isDirectory: true,
          });
      }
      // ScriptC only supports the one-argument form. It never reads the host
      // locale; names sort as with "en", except that emoji come last.
      entries.sort((a, b) => a.name.localeCompare(b.name));
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT"
        ? apiError("Path does not exist.", 404, "no_path")
        : apiError("Could not read the directory.", 500, "read_error");
    }
    return apiJson({ path: requested, entries });
  });

  app.get("/api/diff", async (c) => {
    const a = authorize(c);
    if (!a.ok) return a.response;
    const path = c.req.query("path") ?? "";
    const staged = c.req.query("staged") === "1";
    if (!path) return apiError("A file path is required.", 422, "no_path");
    // Only this path's change is needed, so the working tree is not scanned:
    // `git status -- <path>` answers from the index entry and the file itself,
    // which is what makes opening a diff on a large repository feel slow on a
    // spinning disk. A path that is not listed falls back to "modified", as a
    // full scan did.
    const files = await statusForPath(a.repo, path);
    const file = files.find((f) =>
      staged ? f.section === "staged" : f.section === "unstaged",
    );
    const kind: ChangeKind | "untracked" = file ? file.kind : "modified";
    let diff: DiffResult;
    try {
      diff = await getDiff(a.repo, path, staged, kind);
    } catch (e) {
      return apiError((e as Error).message, 400);
    }
    return apiJson(diff);
  });

  // Root / UI handling + token exchange.
  const serveRoot = async (pathname: string): Promise<Reply> => {
    const resp = await serveUi(ctx.uiRoot, ctx.viteUrl, pathname);
    if (!ctx.viteUrl) resp.headers["content-security-policy"] = CSP;
    resp.headers["x-content-type-options"] = "nosniff";
    resp.headers["referrer-policy"] = "no-referrer";
    resp.headers["x-frame-options"] = "DENY";
    return resp;
  };

  app.get("*", async (c) => {
    const url = c.req.url;
    const cookies = parseCookies(c.req.header("cookie") ?? null);
    const authed = cookies[COOKIE_NAME] === ctx.session;
    const token = url.searchParams.get("token") ?? "";

    // Development/preview mode: serve directly and drop a session cookie. This is
    // an explicit escape hatch (--dev / GIT_CLIENT_DEV) used only for the in-
    // session preview and is never enabled by default.
    if (ctx.devMode) {
      const resp = await serveRoot(url.pathname);
      resp.headers["set-cookie"] = buildCookie(ctx.session);
      return resp;
    }

    if (authed) {
      ctx.presence.touch();
      return serveRoot(url.pathname);
    }

    // First contact must carry the launcher token. Exchange it for a session
    // cookie (HttpOnly / SameSite=Strict) and then rotate the launcher token so
    // the URL cannot be replayed from browser history. The token is never placed
    // in a redirect or any response, so a local snooper cannot harvest it.
    if (token && token === ctx.token) {
      const resp = await serveRoot(url.pathname);
      resp.headers["set-cookie"] = buildCookie(ctx.session);
      ctx.token = generateToken();
      return resp;
    }

    return plainText("Open Git Client from the launcher.", 401);
  });

  return app;
}
