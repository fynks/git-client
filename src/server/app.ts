// Hono app: API routes, authentication, and Git orchestration.
import { Hono, type Context } from "hono";
import type {
  ApiError,
  BranchInfo,
  ChangeKind,
  DiffResult,
  FileChange,
  PullInfo,
  PushInfo,
} from "../shared/types";
import {
  GitError,
  classifyGitError,
  isGitAvailable,
  runGit,
  type RunResult,
  withRepoLock,
} from "./git";
import { parseStatus } from "./status-parser";
import { getDiff } from "./diff";
import {
  COOKIE_NAME,
  CSP,
  buildCookie,
  generateToken,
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
  remoteDefaultBranch: string;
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
  /** Cached, rarely-changing repository metadata. Invalidated on open/close/clone/pull/fetch. */
  repoMeta: RepoMeta | null;
}

export interface StatusBody {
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
  remoteDefaultBranch?: string;
  push: PushInfo;
  pull: PullInfo;
}

function emptyBranch(): BranchInfo {
  return { head: null, unborn: false, detached: false };
}

function welcomeStatus(gitAvailable: boolean, error?: string): StatusBody {
  return {
    open: false,
    repoPath: null,
    isGitRepo: false,
    gitAvailable,
    error,
    branch: emptyBranch(),
    files: [],
    stagedCount: 0,
    unstagedCount: 0,
    remotes: [],
    defaultRemote: "origin",
    push: { allowed: false, reason: "No repository is open." },
    pull: { allowed: false, reason: "No repository is open." },
  };
}

async function computeStatus(ctx: ServerContext): Promise<StatusBody> {
  const gitAvailable = await isGitAvailable();
  if (!gitAvailable) return welcomeStatus(false, "Git is not installed.");

  const repoPath = ctx.repoPath;
  if (!repoPath) return welcomeStatus(true);

  const top = await runGit(repoPath, ["rev-parse", "--show-toplevel"], {
    readOnly: true,
    timeoutMs: 5000,
  });
  if (top.code !== 0 || !top.stdout.trim()) {
    ctx.repoPath = null;
    persistLastRepo(null);
    return welcomeStatus(true, "Not a Git repository.");
  }
  const repoRoot = top.stdout.trim();

  // Status is always required. The remote list is independent of it and changes
  // rarely, so cache it (and the resolved default-branch) and run it alongside
  // status only on a cache miss. This drops a normal refresh from 4 git
  // processes to 1-2.
  const cached =
    ctx.repoMeta && ctx.repoMeta.repoPath === repoRoot ? ctx.repoMeta : null;

  const tasks: Promise<RunResult | null>[] = [
    runGit(
      repoRoot,
      ["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all"],
      { readOnly: true, timeoutMs: 15000, maxOutputBytes: 16 * 1024 * 1024 },
    ),
  ];
  if (!cached) {
    tasks.push(runGit(repoRoot, ["remote"], { readOnly: true, timeoutMs: 5000 }));
  }
  const [statusRaw, remotesR] = await Promise.all(tasks);

  let remotes: string[];
  let defaultRemote: string;
  let remoteDefaultBranch: string;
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
    remoteDefaultBranch = "main";
    if (remote) {
      const sref = await runGit(
        repoRoot,
        ["symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`],
        { readOnly: true, timeoutMs: 5000 },
      );
      if (sref.code === 0 && sref.stdout.trim()) {
        remoteDefaultBranch = sref.stdout.trim().replace(/^[^/]+\//, "");
      }
    }
    ctx.repoMeta = { repoPath: repoRoot, remotes, defaultRemote, remoteDefaultBranch };
  }

  const parsed = parseStatus(statusRaw!.stdout);
  const remote = remotes.includes(defaultRemote)
    ? defaultRemote
    : (remotes[0] ?? "");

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
    defaultRemote: remote || ctx.defaultRemote,
    remoteDefaultBranch,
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

/** Pure push-guard logic: push is only enabled on the remote's default branch. */
export function computePushInfo(
  branch: { head: string | null; unborn: boolean; detached: boolean },
  remoteDefaultBranch: string,
): PushInfo {
  const push: PushInfo = { allowed: false, defaultBranch: remoteDefaultBranch };
  if (!branch.head) {
    push.reason = branch.unborn
      ? "Create an initial commit before pushing."
      : "Detached HEAD: check out a branch to push.";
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
  const args = ["add", "-A", "--"];
  if (oldPath) args.push(oldPath);
  args.push(path);
  const r = await runGit(repoPath, args, { timeoutMs: 30000 });
  if (r.code !== 0)
    throw new GitError(classifyGitError(["add", path], r.stderr, r.code));
}

async function doUnstage(
  repoPath: string,
  path: string,
  oldPath?: string,
): Promise<void> {
  const args = ["restore", "--staged", "--"];
  if (oldPath) args.push(oldPath);
  args.push(path);
  const restore = await runGit(repoPath, args, { timeoutMs: 30000 });
  if (restore.code === 0) return;
  // Fallback for git versions without `restore`.
  const rmArgs = ["rm", "--cached", "--"];
  if (oldPath) rmArgs.push(oldPath);
  rmArgs.push(path);
  const rm = await runGit(repoPath, rmArgs, { timeoutMs: 30000 });
  if (rm.code !== 0) {
    throw new GitError(
      classifyGitError(
        ["restore/unstage", path],
        restore.stderr || rm.stderr,
        rm.code,
      ),
    );
  }
}

async function doCommit(repoPath: string, message: string): Promise<void> {
  const r = await runGit(repoPath, ["commit", "-F", "-"], {
    stdin: message,
    timeoutMs: 30000,
  });
  if (r.code !== 0)
    throw new GitError(classifyGitError(["commit"], r.stderr, r.code));
}

async function doFetch(repoPath: string): Promise<void> {
  const r = await runGit(repoPath, ["fetch", "--prune"], { timeoutMs: 180000 });
  if (r.code !== 0)
    throw new GitError(classifyGitError(["fetch"], r.stderr, r.code));
}

async function doPull(repoPath: string): Promise<void> {
  const r = await runGit(repoPath, ["pull", "--ff-only"], {
    timeoutMs: 180000,
  });
  if (r.code !== 0) {
    if (/non-fast-forward|rejected|diverg|fetch first/i.test(r.stderr)) {
      throw new GitError(
        "Pull rejected: your branch has diverged from the remote.",
      );
    }
    throw new GitError(classifyGitError(["pull"], r.stderr, r.code));
  }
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
  if (r.code !== 0)
    throw new GitError(classifyGitError(args, r.stderr, r.code));
}

async function doClone(url: string, destination: string): Promise<string> {
  const r = await runGit(
    process.cwd(),
    ["clone", "--progress", "--", url, destination],
    { timeoutMs: 300000 },
  );
  if (r.code !== 0)
    throw new GitError(classifyGitError(["clone"], r.stderr, r.code));
  const top = await runGit(destination, ["rev-parse", "--show-toplevel"], {
    readOnly: true,
    timeoutMs: 5000,
  });
  if (top.code !== 0)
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
      return (await c.req.json()) as Record<string, unknown>;
    } catch {
      return {};
    }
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
    if (top.code !== 0 || !top.stdout.trim())
      return apiError("Not a Git repository.", 422, "not_repo");
    const repoRoot = top.stdout.trim();
    ctx.repoPath = repoRoot;
    persistLastRepo(repoRoot);
    invalidateRepoMeta(ctx);
    return apiJson(await computeStatus(ctx));
  });

  app.post("/api/close", async (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    ctx.repoPath = null;
    persistLastRepo(null);
    invalidateRepoMeta(ctx);
    return apiJson(await computeStatus(ctx));
  });

  app.post("/api/stage", async (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    if (!ctx.repoPath)
      return apiError("No repository is open.", 409, "no_repo");
    const body = await readJson(c);
    const path = typeof body.path === "string" ? body.path : "";
    const oldPath = typeof body.oldPath === "string" ? body.oldPath : undefined;
    if (!path) return apiError("A file path is required.", 422, "no_path");
    try {
      await withRepoLock(ctx.repoPath, () =>
        doStage(ctx.repoPath!, path, oldPath),
      );
    } catch (e) {
      return apiError((e as Error).message, 400);
    }
    return apiJson(await computeStatus(ctx));
  });

  app.post("/api/unstage", async (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    if (!ctx.repoPath)
      return apiError("No repository is open.", 409, "no_repo");
    const body = await readJson(c);
    const path = typeof body.path === "string" ? body.path : "";
    const oldPath = typeof body.oldPath === "string" ? body.oldPath : undefined;
    if (!path) return apiError("A file path is required.", 422, "no_path");
    try {
      await withRepoLock(ctx.repoPath, () =>
        doUnstage(ctx.repoPath!, path, oldPath),
      );
    } catch (e) {
      return apiError((e as Error).message, 400);
    }
    return apiJson(await computeStatus(ctx));
  });

  app.post("/api/commit", async (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    if (!ctx.repoPath)
      return apiError("No repository is open.", 409, "no_repo");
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
    try {
      await withRepoLock(ctx.repoPath, () => doCommit(ctx.repoPath!, message));
    } catch (e) {
      return apiError((e as Error).message, 400);
    }
    return apiJson(await computeStatus(ctx));
  });

  app.post("/api/fetch", async (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    if (!ctx.repoPath)
      return apiError("No repository is open.", 409, "no_repo");
    try {
      await withRepoLock(ctx.repoPath, () => doFetch(ctx.repoPath!));
    } catch (e) {
      return apiError((e as Error).message, 400);
    }
    invalidateRepoMeta(ctx);
    return apiJson(await computeStatus(ctx));
  });

  app.post("/api/pull", async (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    if (!ctx.repoPath)
      return apiError("No repository is open.", 409, "no_repo");
    const status = await computeStatus(ctx);
    if (!status.pull.allowed)
      return apiError(
        status.pull.reason ?? "Cannot pull right now.",
        409,
        "pull_blocked",
      );
    try {
      await withRepoLock(ctx.repoPath, () => doPull(ctx.repoPath!));
    } catch (e) {
      return apiError((e as Error).message, 400);
    }
    invalidateRepoMeta(ctx);
    return apiJson(await computeStatus(ctx));
  });

  app.post("/api/push", async (c) => {
    const guard = mutateGuard(c);
    if (guard) return guard;
    if (!ctx.repoPath)
      return apiError("No repository is open.", 409, "no_repo");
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

    const upstreamR = await runGit(
      ctx.repoPath,
      ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
      {
        readOnly: true,
        timeoutMs: 5000,
      },
    );
    const hasUpstream = upstreamR.code === 0 && !!upstreamR.stdout.trim();
    const remote = status.defaultRemote;
    try {
      await withRepoLock(ctx.repoPath, () =>
        doPush(ctx.repoPath!, remote, branchName, hasUpstream),
      );
    } catch (e) {
      return apiError((e as Error).message, 400);
    }
    return apiJson(await computeStatus(ctx));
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
      const root = await doClone(url, destination);
      ctx.repoPath = root;
      persistLastRepo(root);
      invalidateRepoMeta(ctx);
    } catch (e) {
      return apiError((e as Error).message, 400);
    }
    return apiJson(await computeStatus(ctx));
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
    const guard = mutateGuard(c);
    if (guard) return guard;
    if (!ctx.repoPath)
      return apiError("No repository is open.", 409, "no_repo");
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
      diff = await getDiff(ctx.repoPath, path, staged, kind);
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

export { computeStatus, welcomeStatus };
