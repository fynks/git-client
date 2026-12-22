// Hono app: API routes, authentication, and Git orchestration.
import { Hono, type Context } from "hono";
import type {
  ApiError,
  ChangeKind,
  DiffResult,
  PullInfo,
  PushInfo,
  RepoStatus,
} from "../shared/types";
import {
  GitError,
  classifyGitError,
  ensureOk,
  gitErrorFrom,
  isGitAvailable,
  runGit,
  withRepoLock,
  type RunResult,
} from "./git";
import { parseStatus } from "./status-parser";
import { getDiff } from "./diff";
import {
  COOKIE_NAME,
  CSP,
  buildCookie,
  generateToken,
  isLocal,
  originOk,
  parseCookies,
} from "./security";
import { readPreferences, writePreferences } from "./preferences";
import { openFolderPicker } from "./folder-picker";
import { serveUi } from "./static";
import { join } from "node:path";
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { APP_VERSION } from "./version";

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
  /** Cached, rarely-changing repository metadata. Invalidated on open/close/clone/pull/fetch. */
  repoMeta: RepoMeta | null;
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

async function computeStatus(ctx: ServerContext): Promise<RepoStatus> {
  const gitAvailable = await isGitAvailable();
  if (!gitAvailable) return welcomeStatus(false, "Git is not installed.");

  const repoPath = ctx.repoPath;
  if (!repoPath) return welcomeStatus(true);

  const top = await runGit(repoPath, ["rev-parse", "--show-toplevel"], {
    readOnly: true,
    timeoutMs: 5000,
  });
  if (!top.ok || !top.stdout.trim()) {
    ctx.repoPath = null;
    persistLastRepo(null);
    return welcomeStatus(true, openError(top));
  }
  const repoRoot = top.stdout.trim();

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
    const msg =
      statusRaw.cause === "truncated"
        ? "The working tree has too many changes to display (status exceeded the output limit)."
        : statusRaw.cause === "timeout"
          ? "Reading the repository status timed out. Try refreshing."
          : statusRaw.cause === "missing-git"
            ? "Git is not installed."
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

function apiJson(data: unknown, status = 200): Response {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "content-security-policy": "default-src 'none'",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  });
  return new Response(JSON.stringify(data), { status, headers });
}

function apiError(message: string, status = 400, code?: string): Response {
  const body: ApiError = { error: message, code };
  return apiJson(body, status);
}

function requireAuth(c: Context, session: string, devMode: boolean): boolean {
  if (devMode) return true;
  const cookies = parseCookies(c.req.header("cookie") ?? null);
  return cookies[COOKIE_NAME] === session;
}

export function buildApp(ctx: ServerContext): Hono {
  const app = new Hono();

  app.use("*", async (c, next) => {
    if (ctx.localOnly && !isLocal(URL.parse(c.req.url)))
      return apiError(
        "Git Client only answers at 127.0.0.1 and localhost.",
        403,
        "bad_host",
      );
    await next();
  });

  const mutateGuard = (c: Context): Response | null => {
    if (ctx.devMode) return null;
    if (!requireAuth(c, ctx.session, ctx.devMode))
      return apiError("Authentication required.", 401, "unauthorized");
    // Mutations must carry a matching Origin; same-origin GETs may omit it.
    const isMutation = c.req.method !== "GET";
    if (!originOk(c.req.raw, !isMutation))
      return apiError("Cross-origin request rejected.", 403, "bad_origin");
    return null;
  };

  const readJson = async (c: Context): Promise<Record<string, unknown>> => {
    try {
      const body = (await c.req.json()) as Record<string, unknown> | null;
      return body ?? {};
    } catch {
      return {};
    }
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
  };

  /** Authorize the request and snapshot the open repository path once. */
  const authorize = (
    c: Context,
  ): { ok: true; repo: string } | { ok: false; response: Response } => {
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
  ): Promise<Response | null> => {
    try {
      await withRepoLock(repo, fn);
    } catch (e) {
      return apiError((e as Error).message, 400);
    }
    return null;
  };

  const freshStatus = async (): Promise<Response> =>
    apiJson(await computeStatus(ctx));

  /** File path arguments shared by the stage/unstage routes. */
  const fileArgs = async (c: Context) => {
    const body = await readJson(c);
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
    });
  });

  app.get("/api/status", async (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    return apiJson(await computeStatus(ctx));
  });

  app.post("/api/open", async (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    const body = await readJson(c);
    const rawPath = typeof body.path === "string" ? body.path : "";
    if (!rawPath)
      return apiError("A repository path is required.", 422, "no_path");
    if (!existsSync(rawPath))
      return apiError("That path does not exist.", 422, "no_path");
    const top = await runGit(rawPath, ["rev-parse", "--show-toplevel"], {
      readOnly: true,
      timeoutMs: 5000,
    });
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
    const body = await readJson(c);
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message)
      return apiError("Commit message cannot be empty.", 422, "empty_message");
    const status = await computeStatus(ctx);
    if (status.stagedCount === 0)
      return apiError(
        "No changes are staged to commit.",
        422,
        "nothing_staged",
      );
    return (
      (await locked(a.repo, () => doCommit(a.repo, message))) ??
      (await freshStatus())
    );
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
    const body = await readJson(c);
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
    const body = await readJson(c);
    const start =
      typeof body.startPath === "string" && body.startPath
        ? body.startPath
        : (ctx.repoPath ?? homedir());
    const result = await openFolderPicker(start);
    return apiJson(result);
  });

  app.get("/api/fs/list", (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    const requested = c.req.query("path") ?? homedir();
    if (!existsSync(requested))
      return apiError("Path does not exist.", 404, "no_path");
    let entries: { name: string; path: string; isDirectory: boolean }[] = [];
    try {
      const items = readdirSync(requested);
      for (const name of items) {
        try {
          const full = join(requested, name);
          const st = statSync(full);
          if (st.isDirectory())
            entries.push({ name, path: full, isDirectory: true });
        } catch {
          /* skip unreadable */
        }
      }
      // Pin the collation locale so trimming Intl data to "en" (via
      // --trim-locales en) can never fail on a non-English host locale.
      entries.sort((a, b) => a.name.localeCompare(b.name, "en"));
    } catch {
      return apiError("Could not read the directory.", 500, "read_error");
    }
    return apiJson({ path: requested, entries });
  });

  app.get("/api/diff", async (c) => {
    const a = authorize(c);
    if (!a.ok) return a.response;
    const path = c.req.query("path") ?? "";
    const staged = c.req.query("staged") === "1";
    if (!path) return apiError("A file path is required.", 422, "no_path");
    const status = await computeStatus(ctx);
    const file = status.files.find(
      (f) =>
        f.path === path &&
        (staged ? f.section === "staged" : f.section === "unstaged"),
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
  const serveRoot = async (pathname: string): Promise<Response> => {
    const resp = await serveUi(ctx.uiRoot, ctx.viteUrl, pathname);
    if (!ctx.viteUrl) resp.headers.set("content-security-policy", CSP);
    resp.headers.set("x-content-type-options", "nosniff");
    resp.headers.set("referrer-policy", "no-referrer");
    resp.headers.set("x-frame-options", "DENY");
    return resp;
  };

  app.get("*", async (c) => {
    const req = c.req.raw;
    const url = new URL(req.url);
    const cookies = parseCookies(req.headers.get("cookie"));
    const authed = cookies[COOKIE_NAME] === ctx.session;
    const token = url.searchParams.get("token") ?? "";

    // Development/preview mode: serve directly and drop a session cookie. This is
    // an explicit escape hatch (--dev / GIT_CLIENT_DEV) used only for the in-
    // session preview and is never enabled by default.
    if (ctx.devMode) {
      const resp = await serveRoot(url.pathname);
      resp.headers.append("Set-Cookie", buildCookie(ctx.session));
      return resp;
    }

    if (authed) return serveRoot(url.pathname);

    // First contact must carry the launcher token. Exchange it for a session
    // cookie (HttpOnly / SameSite=Strict) and then rotate the launcher token so
    // the URL cannot be replayed from browser history. The token is never placed
    // in a redirect or any response, so a local snooper cannot harvest it.
    if (token && token === ctx.token) {
      const resp = await serveRoot(url.pathname);
      resp.headers.append("Set-Cookie", buildCookie(ctx.session));
      ctx.token = generateToken();
      return resp;
    }

    return c.text("Open Git Client from the launcher.", 401);
  });

  return app;
}
