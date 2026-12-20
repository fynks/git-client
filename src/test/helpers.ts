// Test helpers: temporary Git repositories and a thin in-process API client.
import { runGit } from "../server/git";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerContext } from "../server/app";

// Use a fixed author identity so cloned/secondary repos can commit without
// consulting the (unconfigured) global git identity.
process.env.GIT_AUTHOR_NAME = "Git Client Test";
process.env.GIT_AUTHOR_EMAIL = "test@example.com";
process.env.GIT_COMMITTER_NAME = "Git Client Test";
process.env.GIT_COMMITTER_EMAIL = "test@example.com";

// Keep preference writes inside a throwaway config dir during tests.
process.env.XDG_CONFIG_HOME = tmpDir("gitclient-config-");

export function tmpDir(prefix = "gitclient-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function cleanup(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

export async function git(cwd: string, args: string[]): Promise<void> {
  const r = await runGit(cwd, args, { timeoutMs: 30000 });
  if (r.code !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed (${r.code}): ${r.stderr.trim()}`,
    );
  }
}

export async function initRepo(dir: string): Promise<string> {
  mkdirSync(dir, { recursive: true });
  await git(dir, ["init", "-q"]);
  // Pin the default branch to "main" regardless of the system git config.
  await git(dir, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
  await git(dir, ["config", "user.name", "Test"]);
  await git(dir, ["config", "commit.gpgsign", "false"]);
  return dir;
}

export async function commitFile(
  dir: string,
  name: string,
  content: string,
  message?: string,
): Promise<string> {
  writeFileSync(join(dir, name), content);
  await git(dir, ["add", "-A", "--", name]);
  await git(dir, ["commit", "-q", "-m", message ?? `add ${name}`]);
  return name;
}

export async function makeBareRemote(dir: string): Promise<string> {
  mkdirSync(dir, { recursive: true });
  await git(dir, ["init", "--bare", "-q"]);
  await git(dir, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  return dir;
}

export function makeCtx(repoPath: string | null = null): ServerContext {
  return {
    token: "test-token",
    viteUrl: null,
    uiRoot: null,
    defaultRemote: "origin",
    repoPath,
  };
}

export interface Client {
  get: (path: string) => Promise<Response>;
  post: (path: string, body?: unknown) => Promise<Response>;
}

export interface ClientOptions {
  /** Override the session cookie token (defaults to ctx.token). */
  cookieToken?: string;
  /** Set the Origin header; pass null to omit it. */
  origin?: string | null;
}

/** In-process API client that exercises auth + origin checks like the browser. */
export function makeClient(
  ctx: ServerContext,
  opts: ClientOptions = {},
): Client {
  // Lazy import to avoid a circular reference at module init.
  const { buildApp } =
    require("../server/app") as typeof import("../server/app");
  const app = buildApp(ctx);

  const base = "http://127.0.0.1:1";
  const cookie = `git_client_session=${opts.cookieToken ?? ctx.token}`;
  const origin = opts.origin === undefined ? base : opts.origin;

  const headers = () => {
    const h = new Headers({
      "content-type": "application/json",
      cookie,
    });
    if (origin !== null) h.set("origin", origin);
    return h;
  };

  return {
    async get(path: string) {
      return app.fetch(
        new Request(base + path, { method: "GET", headers: headers() }),
      );
    },
    async post(path: string, body?: unknown) {
      return app.fetch(
        new Request(base + path, {
          method: "POST",
          headers: headers(),
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      );
    },
  };
}
