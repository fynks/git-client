// The API: one dispatch function over a table of routes, and the handlers.
// Every check (Host, session, Origin, open repository) happens in one place,
// declared per route rather than repeated in each handler.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ChangeKind, RepoStatus } from "../shared/types.ts";
import {
  GitError,
  ensureOk,
  isGitAvailable,
  runGit,
  withRepoLock,
} from "./git.ts";
import {
  HttpError,
  LIMITS,
  MAX_BODY_BYTES,
  errorReply,
  json,
  text,
  withHeaders,
  type Handler,
  type Reply,
  type Req,
} from "./http.ts";
import {
  changesOf,
  diffOf,
  localUsername,
  saveRepository,
  statusOf,
  type RepoState,
} from "./repo.ts";
import {
  COOKIE_NAME,
  CSP,
  buildCookie,
  generateToken,
  hostAccepted,
  originAccepted,
  parseCookies,
  safeEqual,
} from "./security.ts";
import { openFolderPicker, serveUi } from "./ui.ts";

export const APP_VERSION = "0.1.0";

/** Open browser tabs, counted for the dashboard. */
export interface Presence {
  hello(id: string): void;
  bye(id: string): void;
  count(): number;
  stop(reason: string): void;
}

/** Everything a handler may need. The open repository lives in `state`, one
 *  object shared with `repo.ts`, which closes a repository that has gone. */
export interface Ctx {
  state: RepoState;
  /** Launcher handshake token, rotated after every exchange. */
  token: string;
  /** Called with the new token, so the next launch can sign a browser in. */
  onTokenRotated(token: string): void;
  /** Session secret behind the HttpOnly cookie. */
  session: string;
  /** `--dev`: no authentication, no Origin check. Never the default. */
  devMode: boolean;
  /** Bound to loopback: only loopback Host names are answered. */
  localOnly: boolean;
  allowedHosts: ReadonlySet<string>;
  uiRoot: string | null;
  viteUrl: string | null;
  /** The port actually bound, once listening. */
  port: number;
  presence: Presence;
  /** What the UI may use; see `/api/health`. */
  features: readonly string[];
}

interface Call {
  req: Req;
  ctx: Ctx;
  /** The open repository, snapshotted when the request arrived. */
  repo: string;
}

interface Route {
  /** Needs the session cookie. */
  auth: boolean;
  /** Needs this server's own Origin. */
  mutate: boolean;
  /** Needs an open repository. */
  repo: boolean;
  run(call: Call): Promise<Reply>;
}

const PAGE_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
};
const STARTED_AT = Date.now();

/** Resident bytes of this process, from /proc/self/statm (4 KiB pages). */
function residentBytes(): number {
  try {
    return (
      Number(readFileSync("/proc/self/statm", "utf8").split(" ")[1]) * 4096
    );
  } catch {
    return 0;
  }
}

const field = (body: Record<string, unknown>, name: string): string => {
  const value = body[name];
  return typeof value === "string" ? value : "";
};

/** Wait for operations on the previous repository, then switch. When the
 *  caller already resolved the work-tree root, pass it so status does not
 *  spend another `git rev-parse` on it. */
async function switchRepo(
  ctx: Ctx,
  next: string | null,
  toplevel: string | null = null,
): Promise<void> {
  const previous = ctx.state.repoPath;
  if (previous && previous !== next)
    await withRepoLock(previous, async () => {});
  ctx.state.repoPath = next;
  ctx.state.toplevel = toplevel;
  ctx.state.meta = null;
  saveRepository(next);
}

const status = (ctx: Ctx): Promise<Reply> =>
  statusOf(ctx.state, saveRepository).then(json);

/** Run a mutation under the repository lock, then answer with a fresh status. */
async function mutate(
  ctx: Ctx,
  repo: string,
  fn: () => Promise<void>,
): Promise<Reply> {
  await withRepoLock(repo, fn);
  return status(ctx);
}

/** Check a guard and run a remote mutation under one lock and one status scan.
 *  The guard sees the same repository state the operation acts on, and no
 *  extra `git status` is spent before the lock is acquired. */
async function mutateRemote(
  ctx: Ctx,
  repo: string,
  fn: (current: RepoStatus) => Promise<void>,
): Promise<Reply> {
  await withRepoLock(repo, async () => {
    const current = await statusOf(ctx.state, saveRepository);
    if (!current.open)
      throw new HttpError(409, "No repository is open.", "no_repo");
    await fn(current);
  });
  return status(ctx);
}

/** Both paths of a rename are needed; a plain change has one. */
async function paths(call: Call): Promise<string[]> {
  const body = await call.req.json();
  const path = field(body, "path");
  if (!path) throw new HttpError(422, "A file path is required.", "no_path");
  const oldPath = field(body, "oldPath");
  return oldPath && oldPath !== path ? [oldPath, path] : [path];
}

/** Before the first commit there is no HEAD to restore from. */
async function unstage(
  repo: string,
  list: string[],
  recursive = false,
): Promise<string[]> {
  const head = await runGit(
    repo,
    ["rev-parse", "--verify", "--quiet", "HEAD"],
    {
      readOnly: true,
      timeoutMs: 5000,
    },
  );
  return head.ok
    ? ["restore", "--staged", "--", ...list]
    : [
        "rm",
        "--cached",
        "--force",
        "--quiet",
        ...(recursive ? ["-r"] : []),
        "--",
        ...list,
      ];
}

/** Resolve the remote's default branch; best effort, and it never guesses. */
async function refreshRemoteHead(repo: string, remote: string): Promise<void> {
  if (
    (
      await runGit(repo, ["remote", "set-head", remote, "--auto"], {
        timeoutMs: 10000,
      })
    ).ok
  )
    return;
  // An empty remote advertises no refs and has no default branch yet: the first
  // push establishes it, so the current branch becomes the default.
  const listed = await runGit(repo, ["ls-remote", remote], {
    timeoutMs: 10000,
    maxBytes: 64 * 1024,
  });
  if (!listed.ok || listed.stdout.trim()) return;
  const head = await runGit(repo, ["symbolic-ref", "--short", "HEAD"], {
    readOnly: true,
    timeoutMs: 5000,
  });
  const branch = head.stdout.trim();
  if (!head.ok || !branch) return;
  await runGit(
    repo,
    [
      "symbolic-ref",
      `refs/remotes/${remote}/HEAD`,
      `refs/remotes/${remote}/${branch}`,
    ],
    {
      timeoutMs: 5000,
    },
  );
}

async function fetchRemote(repo: string, remote: string): Promise<void> {
  ensureOk(
    "Fetching",
    ["fetch"],
    await runGit(repo, ["fetch", "--prune", remote], { timeoutMs: 180000 }),
  );
  await refreshRemoteHead(repo, remote);
}

async function pullRemote(repo: string, remote: string): Promise<void> {
  const result = await runGit(repo, ["pull", "--ff-only"], {
    timeoutMs: 180000,
  });
  if (
    !result.ok &&
    result.cause === "git" &&
    /not possible to fast-forward|non-fast-forward|rejected|diverg|fetch first/i.test(
      result.stderr,
    )
  )
    throw new GitError(
      "Pull rejected: your branch has diverged from the remote.",
    );
  ensureOk("Pulling changes", ["pull"], result);
  await refreshRemoteHead(repo, remote);
}

/** Push to the default remote and branch, so a branch whose upstream points at
 *  a fork is never pushed there; the upstream is set only when there is none. */
async function pushBranch(
  repo: string,
  remote: string,
  branch: string,
): Promise<void> {
  const upstream = await runGit(
    repo,
    ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    {
      readOnly: true,
      timeoutMs: 5000,
    },
  );
  const args =
    upstream.ok && upstream.stdout.trim()
      ? ["push", remote, branch]
      : ["push", "-u", remote, branch];
  ensureOk(
    "Pushing commits",
    args,
    await runGit(repo, args, { timeoutMs: 180000 }),
  );
}

async function cloneRepo(url: string, destination: string): Promise<string> {
  ensureOk(
    "Cloning the repository",
    ["clone"],
    await runGit(
      process.cwd(),
      ["clone", "--progress", "--", url, destination],
      { timeoutMs: 300000 },
    ),
  );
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

/** `git://`, `ssh://`, `git@host:path`, a path ending in `.git`, or a path that
 *  exists on disk. */
const URL_SHAPE =
  /^(https?:\/\/|ssh:\/\/|git:\/\/|git@|file:\/\/)|^[\w.-]+@[^:/]+:|\.git$/;

const CHANGE_KINDS: readonly ChangeKind[] = [
  "modified",
  "added",
  "deleted",
  "renamed",
  "copied",
  "untracked",
  "unmerged",
  "typechange",
];

export function createApp(ctx: Ctx): Handler {
  // `get` and `post` carry the checks a route always needs; `open` is public.
  const route = (
    auth: boolean,
    mutate: boolean,
    repo: boolean,
    run: Route["run"],
  ): Route => ({
    auth,
    mutate,
    repo,
    run,
  });
  const get = (repo: boolean, run: Route["run"]): Route =>
    route(true, false, repo, run);
  const post = (repo: boolean, run: Route["run"]): Route =>
    route(true, true, repo, run);

  const routes: Record<string, Route> = {
    "GET /api/health": route(false, false, false, async () =>
      json({
        ok: true,
        version: APP_VERSION,
        git: { available: await isGitAvailable() },
        features: ctx.features,
      }),
    ),

    // Two messages per page lifetime: a tab announces itself, then says goodbye.
    "POST /api/hello": post(false, async (call) => {
      ctx.presence.hello(field(await call.req.json(), "client"));
      return json({ ok: true, tabs: ctx.presence.count() });
    }),
    "POST /api/bye": post(false, async (call) => {
      ctx.presence.bye(field(await call.req.json(), "client"));
      return json({ ok: true, tabs: ctx.presence.count() });
    }),

    "GET /api/server": get(false, async () =>
      json({
        ok: true,
        name: "Git Client",
        version: APP_VERSION,
        user: localUsername(),
        pid: process.pid,
        port: ctx.port,
        uptimeSeconds: Math.round((Date.now() - STARTED_AT) / 1000),
        memoryKiB: Math.round(residentBytes() / 1024),
        tabs: ctx.presence.count(),
        repoPath: ctx.state.repoPath,
        host: {
          localOnly: ctx.localOnly,
          trustedHosts: [...ctx.allowedHosts],
          features: ctx.features,
        },
        limits: {
          maxBodyBytes: MAX_BODY_BYTES,
          maxHeaders: LIMITS.maxHeadersCount,
          headersTimeoutMs: LIMITS.headersTimeout,
          requestTimeoutMs: LIMITS.requestTimeout,
          keepAliveMs: LIMITS.keepAliveTimeout,
        },
      }),
    ),

    "POST /api/shutdown": post(false, async () => {
      if (!ctx.features.includes("shutdown"))
        throw new HttpError(
          409,
          "This backend cannot be stopped from the page.",
        );
      // The reply goes out first: by then the socket is idle and the exit path
      // closes it.
      setTimeout(() => ctx.presence.stop("asked to stop from the page"), 30);
      return json({ ok: true, stopping: true });
    }),

    "GET /api/status": get(false, async () => status(ctx)),

    "POST /api/open": post(false, async (call) => {
      const path = field(await call.req.json(), "path");
      if (!path)
        throw new HttpError(422, "A repository path is required.", "no_path");
      // No `stat` first: Git reports a missing folder itself, which is one
      // syscall fewer and has no window between check and use.
      const top = await runGit(path, ["rev-parse", "--show-toplevel"], {
        readOnly: true,
        timeoutMs: 5000,
      });
      if (!top.ok && top.cause === "missing-folder")
        throw new HttpError(422, "That path does not exist.", "no_path");
      if (!top.ok || !top.stdout.trim())
        throw new HttpError(422, "Not a Git repository.", "not_repo");
      await switchRepo(ctx, top.stdout.trim(), top.stdout.trim());
      return status(ctx);
    }),

    "POST /api/close": post(false, async () => {
      await switchRepo(ctx, null);
      return status(ctx);
    }),

    "POST /api/stage": post(true, async (call) => {
      const list = await paths(call);
      return mutate(ctx, call.repo, async () =>
        ensureOk(
          "Staging the file",
          ["add"],
          await runGit(call.repo, ["add", "-A", "--", ...list], {
            timeoutMs: 30000,
          }),
        ),
      );
    }),

    "POST /api/unstage": post(true, async (call) => {
      const list = await paths(call);
      return mutate(ctx, call.repo, async () =>
        ensureOk(
          "Unstaging the file",
          ["restore"],
          await runGit(call.repo, await unstage(call.repo, list), {
            timeoutMs: 30000,
          }),
        ),
      );
    }),

    "POST /api/stage-all": post(true, async (call) =>
      mutate(ctx, call.repo, async () =>
        ensureOk(
          "Staging the changes",
          ["add"],
          await runGit(call.repo, ["add", "-A"], { timeoutMs: 30000 }),
        ),
      ),
    ),

    "POST /api/unstage-all": post(true, async (call) =>
      mutate(ctx, call.repo, async () =>
        ensureOk(
          "Unstaging the changes",
          ["restore"],
          await runGit(call.repo, await unstage(call.repo, ["."], true), {
            timeoutMs: 30000,
          }),
        ),
      ),
    ),

    "POST /api/commit": post(true, async (call) => {
      const message = field(await call.req.json(), "message").trim();
      if (!message)
        throw new HttpError(
          422,
          "Commit message cannot be empty.",
          "empty_message",
        );
      return mutate(ctx, call.repo, async () => {
        const result = await runGit(call.repo, ["commit", "-F", "-"], {
          stdin: message,
          timeoutMs: 30000,
        });
        // Git reports an empty index on stdout and exits 1; both streams count.
        if (
          !result.ok &&
          result.cause === "git" &&
          /nothing (added )?to commit|no changes added to commit|nothing staged/i.test(
            `${result.stdout}\n${result.stderr}`,
          )
        )
          throw new HttpError(
            422,
            "No changes are staged to commit.",
            "nothing_staged",
          );
        ensureOk("Committing", ["commit"], result);
      });
    }),

    "POST /api/fetch": post(true, async (call) =>
      mutateRemote(ctx, call.repo, async (current) => {
        if (current.remotes.length === 0)
          throw new HttpError(
            409,
            "No remote repository is configured.",
            "no_remote",
          );
        await fetchRemote(call.repo, current.defaultRemote);
      }),
    ),

    "POST /api/pull": post(true, async (call) =>
      mutateRemote(ctx, call.repo, async (current) => {
        if (!current.pull.allowed)
          throw new HttpError(
            409,
            current.pull.reason ?? "Pull is not allowed right now.",
            "pull_blocked",
          );
        await pullRemote(call.repo, current.defaultRemote);
      }),
    ),

    "POST /api/push": post(true, async (call) =>
      mutateRemote(ctx, call.repo, async (current) => {
        if (!current.push.allowed)
          throw new HttpError(
            409,
            current.push.reason ?? "Push is not allowed right now.",
            "push_blocked",
          );
        const branch = current.branch.head;
        if (!branch)
          throw new HttpError(409, "No branch is checked out.", "no_branch");
        await pushBranch(call.repo, current.defaultRemote, branch);
      }),
    ),

    "POST /api/clone": post(false, async (call) => {
      const body = await call.req.json();
      const url = field(body, "url").trim();
      const destination = field(body, "destination").trim();
      if (!url)
        throw new HttpError(422, "A repository URL is required.", "no_url");
      if (!destination)
        throw new HttpError(
          422,
          "A destination directory is required.",
          "no_dest",
        );
      if (!URL_SHAPE.test(url) && !existsSync(url))
        throw new HttpError(422, "Unsupported repository URL.", "bad_url");
      if (existsSync(destination))
        throw new HttpError(
          422,
          "Destination directory already exists.",
          "dest_exists",
        );
      const root = await withRepoLock(destination, () =>
        cloneRepo(url, destination),
      );
      await switchRepo(ctx, root, root);
      return status(ctx);
    }),

    "POST /api/picker": post(false, async (call) =>
      json(
        await openFolderPicker(
          field(await call.req.json(), "startPath") ||
            ctx.state.repoPath ||
            homedir(),
        ),
      ),
    ),

    "GET /api/fs/list": get(false, async (call) => {
      const requested = call.req.url.searchParams.get("path") || homedir();
      const entries: { name: string; path: string; isDirectory: boolean }[] =
        [];
      try {
        // `withFileTypes` avoids a `stat` per entry, and the read itself reports
        // a missing path.
        for (const entry of readdirSync(requested, { withFileTypes: true }))
          if (entry.isDirectory())
            entries.push({
              name: entry.name,
              path: join(requested, entry.name),
              isDirectory: true,
            });
        entries.sort((a, b) => a.name.localeCompare(b.name));
      } catch (error) {
        throw (error as NodeJS.ErrnoException).code === "ENOENT"
          ? new HttpError(404, "Path does not exist.", "no_path")
          : new HttpError(500, "Could not read the directory.", "read_error");
      }
      return json({ path: requested, entries });
    }),

    "GET /api/diff": get(true, async (call) => {
      const path = call.req.url.searchParams.get("path") ?? "";
      const staged = call.req.url.searchParams.get("staged") === "1";
      if (!path)
        throw new HttpError(422, "A file path is required.", "no_path");
      // The UI already knows the kind from its status; skip the extra status
      // scan when it passes one. Other callers still get the lookup.
      const requestedKind = call.req.url.searchParams.get("kind");
      let kind = CHANGE_KINDS.find((value) => value === requestedKind);
      if (!kind) {
        // Only this path's change is read, so a diff never scans the whole tree.
        const files = await changesOf(call.repo, path);
        const file = files.find(
          (change) => change.section === (staged ? "staged" : "unstaged"),
        );
        kind = (file?.kind ?? "modified") as ChangeKind;
      }
      return json(await diffOf(call.repo, path, staged, kind));
    }),
  };

  /** The page: a launcher token is exchanged, once, for a session cookie. */
  const page = async (req: Req): Promise<Reply> => {
    const reply = await serveUi(ctx.uiRoot, ctx.viteUrl, req.url.pathname);
    const served = (extra: Record<string, string>): Reply =>
      withHeaders(reply, {
        ...PAGE_HEADERS,
        ...(ctx.viteUrl ? {} : { "content-security-policy": CSP }),
        ...extra,
      });
    if (ctx.devMode) return served({ "set-cookie": buildCookie(ctx.session) });
    // Before the cookie: a token that was presented is spent even when the
    // browser is already signed in, and the cookie's lifetime starts over.
    if (safeEqual(req.url.searchParams.get("token") ?? "", ctx.token)) {
      // Rotated, so the URL cannot be replayed from browser history, and the
      // token never appears in a redirect or a body.
      ctx.token = generateToken();
      ctx.onTokenRotated(ctx.token);
      return served({ "set-cookie": buildCookie(ctx.session) });
    }
    if (
      safeEqual(
        parseCookies(req.header("cookie") ?? null)[COOKIE_NAME] ?? "",
        ctx.session,
      )
    ) {
      return served({});
    }
    return withHeaders(
      text("Open Git Client from the launcher.", 401),
      PAGE_HEADERS,
    );
  };

  return async (req) => {
    const method = req.method === "HEAD" ? "GET" : req.method;
    let path: string;
    try {
      path = decodeURI(req.url.pathname);
    } catch {
      path = req.url.pathname;
    }
    const found = routes[`${method} ${path}`];
    if (!found && !(method === "GET" && !path.startsWith("/api/")))
      return text("404 Not Found", 404);

    try {
      const policy = {
        localOnly: ctx.localOnly,
        allowedHosts: ctx.allowedHosts,
      };
      if (!ctx.devMode && !hostAccepted(req.url.hostname, policy))
        return errorReply(
          "Git Client only answers at 127.0.0.1 and localhost.",
          403,
          "bad_host",
        );
      if (found?.auth && !ctx.devMode) {
        if (
          !safeEqual(
            parseCookies(req.header("cookie") ?? null)[COOKIE_NAME] ?? "",
            ctx.session,
          )
        )
          return errorReply("Authentication required.", 401, "unauthorized");
      }
      if (found?.mutate && !ctx.devMode) {
        if (
          !originAccepted(
            req.header("origin"),
            policy,
            ctx.port,
            req.method === "GET",
          )
        )
          return errorReply(
            "Cross-origin request rejected.",
            403,
            "bad_origin",
          );
      }
      if (found?.repo && !ctx.state.repoPath)
        return errorReply("No repository is open.", 409, "no_repo");
      if (!found) return await page(req);
      return await found.run({ req, ctx, repo: ctx.state.repoPath ?? "" });
    } catch (error) {
      if (error instanceof HttpError)
        return errorReply(error.message, error.status, error.code);
      if (error instanceof GitError)
        return errorReply(
          error.message,
          error.code === "nothing_staged" ? 422 : 400,
          error.code,
        );
      console.error(error instanceof Error ? error.message : String(error));
      return text("Internal Server Error", 500);
    }
  };
}
