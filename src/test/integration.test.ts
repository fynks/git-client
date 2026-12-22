// Integration tests: drive the full API surface (auth, status, stage, diff,
// commit, push-guard, push, pull, clone) against a real Git repository using
// the in-process Hono app. These exercise the real git CLI via Bun.spawn.
import { describe, expect, it } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { buildApp, type ServerContext } from "../server/app";
import { runGit } from "../server/git";
import {
  cleanup,
  commitFile,
  git,
  initRepo,
  makeBareRemote,
  makeClient,
  makeCtx,
  tmpDir,
  type Client,
} from "./helpers";

function client(ctx: ServerContext): Client {
  return makeClient(ctx);
}

async function openRepo(c: Client, path: string): Promise<void> {
  const r = await c.post("/api/open", { path });
  expect(r.status).toBe(200);
}

describe("auth + origin guard", () => {
  it("rejects API calls without the session cookie", async () => {
    const ctx = makeCtx();
    const app = buildApp(ctx);
    const res = await app.fetch(
      new Request("http://127.0.0.1:1/api/status", { method: "GET" }),
    );
    expect(res.status).toBe(401);
  });

  it("rejects API calls with the wrong token", async () => {
    const ctx = makeCtx();
    const c = client(ctx);
    const res = await c.get("/api/status"); // correct cookie by default
    expect(res.status).toBe(200);
    const bad = await (
      await import("./helpers")
    )
      .makeClient(ctx, { cookieToken: "nope" })
      .get("/api/status");
    expect(bad.status).toBe(401);
  });

  it("rejects cross-origin mutating requests", async () => {
    const ctx = makeCtx();
    const c = (await import("./helpers")).makeClient(ctx, {
      origin: "http://evil.example.com",
    });
    const res = await c.post("/api/close", {});
    expect(res.status).toBe(403);
  });

  it("refuses requests for a foreign host name, unless exposed on purpose", async () => {
    const ctx = makeCtx();
    const get = (host: string) =>
      buildApp(ctx).fetch(
        new Request(`http://${host}/api/status`, {
          headers: { cookie: `git_client_session=${ctx.session}` },
        }),
      );
    for (const host of ["127.0.0.1:1", "localhost:1", "[::1]:1"])
      expect((await get(host)).status).toBe(200);
    for (const host of ["evil.example:1", "127.0.0.1.evil.example"])
      expect((await get(host)).status).toBe(403);
    ctx.localOnly = false;
    expect((await get("proxy.example")).status).toBe(200);
  });

  it("treats a JSON body of null as empty", async () => {
    const r = await client(makeCtx()).post("/api/open", null);
    expect(r.status).toBe(422);
  });
});

describe("open + status lifecycle", () => {
  it("shows a welcome state with no repository open", async () => {
    const ctx = makeCtx();
    const c = client(ctx);
    const res = await c.get("/api/status");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { open: boolean };
    expect(body.open).toBe(false);
  });

  it("rejects opening a non-repository path", async () => {
    const dir = tmpDir("gc-nonrepo-");
    const ctx = makeCtx();
    const c = client(ctx);
    const res = await c.post("/api/open", { path: dir });
    expect(res.status).toBe(422);
    cleanup(dir);
  });

  it("opens a real repository and reports its status", async () => {
    const repo = tmpDir("gc-repo-");
    await initRepo(repo);
    await commitFile(repo, "README.md", "# hi\n");
    const ctx = makeCtx();
    const c = client(ctx);
    await openRepo(c, repo);
    const body = (await (await c.get("/api/status")).json()) as {
      open: boolean;
      repoPath: string;
      stagedCount: number;
      unstagedCount: number;
    };
    expect(body.open).toBe(true);
    expect(body.repoPath).toBe(repo);
    expect(body.stagedCount).toBe(0);
    expect(body.unstagedCount).toBe(0);
    cleanup(repo);
  });
});

describe("stage / unstage / commit", () => {
  it("stages a modified file, unstages it, then commits it", async () => {
    const repo = tmpDir("gc-stage-");
    await initRepo(repo);
    await commitFile(repo, "a.txt", "v1\n");

    writeFileSync(join(repo, "a.txt"), "v2\n");
    const ctx = makeCtx();
    const c = client(ctx);
    await openRepo(c, repo);

    // Modified file shows as unstaged.
    let status = (await (await c.get("/api/status")).json()) as {
      stagedCount: number;
      unstagedCount: number;
    };
    expect(status.unstagedCount).toBe(1);

    // Stage it.
    let r = await c.post("/api/stage", { path: "a.txt" });
    expect(r.status).toBe(200);
    status = (await r.json()) as { stagedCount: number; unstagedCount: number };
    expect(status.stagedCount).toBe(1);
    expect(status.unstagedCount).toBe(0);

    // Diff is available for the staged file.
    const diffRes = await c.get("/api/diff?path=a.txt&staged=1");
    expect(diffRes.status).toBe(200);
    const diff = (await diffRes.json()) as { diff: string };
    expect(diff.diff).toContain("v2");

    // Unstage it again.
    r = await c.post("/api/unstage", { path: "a.txt" });
    expect(r.status).toBe(200);
    status = (await r.json()) as { stagedCount: number; unstagedCount: number };
    expect(status.stagedCount).toBe(0);

    // Stage and commit.
    await c.post("/api/stage", { path: "a.txt" });
    r = await c.post("/api/commit", { message: "bump a" });
    expect(r.status).toBe(200);
    status = (await r.json()) as { stagedCount: number; unstagedCount: number };
    expect(status.stagedCount).toBe(0);
    expect(status.unstagedCount).toBe(0);
    cleanup(repo);
  });

  it("rejects an empty commit message", async () => {
    const repo = tmpDir("gc-commit-");
    await initRepo(repo);
    await commitFile(repo, "a.txt", "v1\n");
    writeFileSync(join(repo, "a.txt"), "v2\n");
    const ctx = makeCtx();
    const c = client(ctx);
    await openRepo(c, repo);
    await c.post("/api/stage", { path: "a.txt" });
    const r = await c.post("/api/commit", { message: "   " });
    expect(r.status).toBe(422);
    cleanup(repo);
  });

  it("stages a rename so Git records it as R100 old -> new", async () => {
    const repo = tmpDir("gc-rename-");
    await initRepo(repo);
    await commitFile(repo, "a.txt", "v1\n");
    // Manual rename in the working tree (not `git mv`): old deleted, new added.
    writeFileSync(join(repo, "b.txt"), "v1\n");
    rmSync(join(repo, "a.txt"));
    const ctx = makeCtx();
    const c = client(ctx);
    await openRepo(c, repo);

    const status = (await (await c.get("/api/status")).json()) as {
      unstagedCount: number;
    };
    // git status porcelain v2 does not collapse the rename, so the working tree
    // shows a deletion (a.txt) and an addition (b.txt) as separate entries.
    expect(status.unstagedCount).toBeGreaterThanOrEqual(1);

    const r = await c.post("/api/stage", { path: "b.txt", oldPath: "a.txt" });
    expect(r.status).toBe(200);

    const ns = await runGit(repo, ["diff", "--cached", "--name-status"], {
      readOnly: true,
    });
    expect(ns.stdout).toContain("R100");
    expect(ns.stdout).toContain("a.txt");
    expect(ns.stdout).toContain("b.txt");
    cleanup(repo);
  });
});

describe("repositories in unusual states", () => {
  it("unstages a file before the first commit", async () => {
    const repo = tmpDir("gc-unborn-");
    await initRepo(repo);
    writeFileSync(join(repo, "a.txt"), "v1\n");
    const c = client(makeCtx());
    await openRepo(c, repo);
    await c.post("/api/stage", { path: "a.txt" });
    writeFileSync(join(repo, "a.txt"), "v2\n");
    const r = await c.post("/api/unstage", { path: "a.txt" });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ stagedCount: 0, unstagedCount: 1 });
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("v2\n");
    cleanup(repo);
  });

  it("notices a remote that is added while the repository is open", async () => {
    const repo = tmpDir("gc-late-remote-");
    await initRepo(repo);
    const c = client(makeCtx());
    await openRepo(c, repo);
    await git(repo, ["remote", "add", "origin", "/nowhere"]);
    const status = await (await c.get("/api/status")).json();
    expect(status).toMatchObject({ remotes: ["origin"] });
  });

  it("says that the folder of an open repository is gone", async () => {
    const repo = tmpDir("gc-gone-");
    await initRepo(repo);
    const c = client(makeCtx());
    await openRepo(c, repo);
    cleanup(repo);
    const gone = { error: "The folder no longer exists." };
    const stage = await c.post("/api/stage", { path: "a.txt" });
    expect(await stage.json()).toMatchObject(gone);
    const status = await c.get("/api/status");
    expect(await status.json()).toMatchObject({ open: false, ...gone });
  });

  it("reports the home folder while no repository is open", async () => {
    const status = await (await client(makeCtx()).get("/api/status")).json();
    expect(status).toMatchObject({ open: false, home: homedir() });
  });
});

describe("push guard + push", () => {
  it("allows push on the remote default branch and blocks on others", async () => {
    const remote = tmpDir("gc-remote-");
    await makeBareRemote(remote);
    const repo = tmpDir("gc-push-");
    await initRepo(repo);
    await commitFile(repo, "a.txt", "v1\n");

    const ctx = makeCtx();
    const c = client(ctx);
    await openRepo(c, repo);

    // No remote yet: push is blocked.
    let status = (await (await c.get("/api/status")).json()) as {
      push: { allowed: boolean; reason?: string; defaultBranch?: string };
      defaultRemote?: string;
      remoteDefaultBranch?: string;
    };
    expect(status.push.allowed).toBe(false);

    // Add the remote. Nothing has been fetched yet, so the remote's default
    // branch is unknown — push stays disabled instead of guessing "main".
    await runGit(repo, ["remote", "add", "origin", remote], {
      timeoutMs: 30000,
    });
    // Re-open to refresh cached repo metadata after the external remote add.
    await openRepo(c, repo);
    status = (await (await c.get("/api/status")).json()) as {
      push: { allowed: boolean; defaultBranch?: string; reason?: string };
      defaultRemote: string;
      remoteDefaultBranch?: string;
    };
    expect(status.push.allowed).toBe(false);
    expect(status.push.reason ?? "").toContain("Fetch");
    expect(status.remoteDefaultBranch).toBeUndefined();

    // A fetch resolves the default branch (the remote is empty, so the first
    // push establishes it — the current branch is used as the target).
    const fetched = await c.post("/api/fetch", {});
    expect(fetched.status).toBe(200);
    status = (await fetched.json()) as typeof status;
    expect(status.push.allowed).toBe(true);
    expect(status.defaultRemote).toBe("origin");
    expect(status.remoteDefaultBranch).toBe("main");

    let r = await c.post("/api/push", {});
    expect(r.status).toBe(200);

    // Create a non-default branch; push must now be blocked.
    await runGit(repo, ["checkout", "-q", "-b", "feature"], {
      timeoutMs: 30000,
    });
    status = (await (await c.get("/api/status")).json()) as {
      push: { allowed: boolean; reason?: string };
    };
    expect(status.push.allowed).toBe(false);
    expect(status.push.reason ?? "").toContain("main");

    r = await c.post("/api/push", {});
    expect(r.status).toBe(409);
    expect((await r.json()).code).toBe("push_blocked");
    cleanup(repo);
    cleanup(remote);
  });
});

describe("push targets the default remote", () => {
  it("pushes to origin even when upstream points at a fork", async () => {
    const origin = tmpDir("gc-origin-");
    await makeBareRemote(origin);
    const fork = tmpDir("gc-fork-");
    await makeBareRemote(fork);
    const repo = tmpDir("gc-repo-");
    await initRepo(repo);
    await commitFile(repo, "a.txt", "v1\n");

    const ctx = makeCtx();
    const c = client(ctx);
    await openRepo(c, repo);

    await runGit(repo, ["remote", "add", "origin", origin], {
      timeoutMs: 30000,
    });
    await runGit(repo, ["remote", "add", "fork", fork], { timeoutMs: 30000 });
    // Re-open to refresh cached repo metadata after the external remote adds.
    await openRepo(c, repo);
    await runGit(repo, ["push", "-u", "origin", "main"], { timeoutMs: 30000 });
    // Resolve origin's default branch through the app (fetch → set-head), as a
    // user would after adding a remote externally.
    const fetched = await c.post("/api/fetch", {});
    expect(fetched.status).toBe(200);
    // Repoint the branch's upstream at the fork, not origin.
    await runGit(repo, ["branch", "--set-upstream-to", "fork/main"], {
      timeoutMs: 30000,
    });

    const beforeFork = (
      await runGit(repo, ["rev-parse", "fork/main"], {
        readOnly: true,
        timeoutMs: 5000,
      })
    ).stdout.trim();

    const r = await c.post("/api/push", {});
    expect(r.status).toBe(200);

    const afterOrigin = (
      await runGit(repo, ["rev-parse", "origin/main"], {
        readOnly: true,
        timeoutMs: 5000,
      })
    ).stdout.trim();
    const afterFork = (
      await runGit(repo, ["rev-parse", "fork/main"], {
        readOnly: true,
        timeoutMs: 5000,
      })
    ).stdout.trim();
    const local = (
      await runGit(repo, ["rev-parse", "main"], {
        readOnly: true,
        timeoutMs: 5000,
      })
    ).stdout.trim();

    // Local commit reached origin, but the fork upstream was left untouched.
    expect(afterOrigin).toBe(local);
    expect(afterFork).toBe(beforeFork);
    cleanup(repo);
    cleanup(origin);
    cleanup(fork);
  });
});

describe("pull --ff-only", () => {
  it("pulls a fast-forward update from the remote", async () => {
    const remote = tmpDir("gc-remote-");
    await makeBareRemote(remote);
    const repo = tmpDir("gc-pull-");
    await initRepo(repo);
    await commitFile(repo, "a.txt", "v1\n");
    await runGit(repo, ["remote", "add", "origin", remote], {
      timeoutMs: 30000,
    });
    await runGit(repo, ["push", "-u", "origin", "main"], { timeoutMs: 30000 });

    // Second clone pushes a new commit upstream.
    const other = tmpDir("gc-other-");
    await runGit(other, ["clone", "-q", remote, other], { timeoutMs: 30000 });
    await commitFile(other, "b.txt", "hello\n");
    await runGit(other, ["push", "-q", "origin", "main"], { timeoutMs: 30000 });

    const ctx = makeCtx();
    const c = client(ctx);
    await openRepo(c, repo);

    const status = (await (await c.get("/api/status")).json()) as {
      pull: { allowed: boolean };
    };
    expect(status.pull.allowed).toBe(true);

    const r = await c.post("/api/pull", {});
    expect(r.status).toBe(200);

    const has = await runGit(repo, ["ls-files", "b.txt"], {
      readOnly: true,
      timeoutMs: 5000,
    });
    expect(has.stdout.trim()).toBe("b.txt");

    // Both sides move on: no fast-forward is possible any more.
    await commitFile(other, "c.txt", "theirs\n");
    await git(other, ["push", "-q", "origin", "main"]);
    await commitFile(repo, "d.txt", "ours\n");
    const diverged = await c.post("/api/pull", {});
    expect(diverged.status).toBe(400);
    expect((await diverged.json()).error).toContain("diverged");
    cleanup(repo);
    cleanup(other);
    cleanup(remote);
  });
});

describe("clone", () => {
  it("clones a file:// repository", async () => {
    const remote = tmpDir("gc-remote-");
    await makeBareRemote(remote);
    const src = tmpDir("gc-src-");
    await initRepo(src);
    await commitFile(src, "x.txt", "data\n");
    await runGit(src, ["remote", "add", "origin", remote], {
      timeoutMs: 30000,
    });
    await runGit(src, ["push", "-q", "origin", "main"], { timeoutMs: 30000 });

    const dest = join(tmpDir("gc-dest-base-"), "clone-out");
    const ctx = makeCtx();
    const c = client(ctx);
    const r = await c.post("/api/clone", {
      url: `file://${remote}`,
      destination: dest,
    });
    expect(r.status).toBe(200);
    const body = (await r.json()) as { open: boolean; repoPath: string };
    expect(body.open).toBe(true);
    expect(body.repoPath).toBe(dest);
    const ls = await runGit(dest, ["ls-files"], {
      readOnly: true,
      timeoutMs: 5000,
    });
    expect(ls.stdout).toContain("x.txt");

    // A failure names the reason, not the progress line before it.
    const failed = await c.post("/api/clone", {
      url: `file://${remote}/missing.git`,
      destination: `${dest}-2`,
    });
    expect(failed.status).toBe(400);
    expect((await failed.json()).error).toContain("fatal: ");
    cleanup(remote);
    cleanup(src);
    cleanup(dest);
  });
});

describe("literal pathspecs", () => {
  it("stages a file whose name looks like a glob without touching others", async () => {
    const repo = tmpDir("gc-glob-");
    await initRepo(repo);
    await commitFile(repo, "base.txt", "base\n");
    // "report[1].txt" is a pathspec-looking name: without --literal-pathspecs
    // `git add -A -- 'report[1].txt'` would also stage "report1.txt".
    writeFileSync(join(repo, "report[1].txt"), "one\n");
    writeFileSync(join(repo, "report1.txt"), "two\n");

    const ctx = makeCtx();
    const c = client(ctx);
    await openRepo(c, repo);

    const r = await c.post("/api/stage", { path: "report[1].txt" });
    expect(r.status).toBe(200);
    const status = (await r.json()) as {
      stagedCount: number;
      files: { path: string; section: string }[];
    };
    expect(status.stagedCount).toBe(1);
    const staged = status.files
      .filter((f) => f.section === "staged")
      .map((f) => f.path);
    expect(staged).toEqual(["report[1].txt"]);
    const unstaged = status.files
      .filter((f) => f.section === "unstaged")
      .map((f) => f.path);
    expect(unstaged).toContain("report1.txt");

    // The diff endpoint resolves the exact file, not the glob.
    const diffRes = await c.get(
      `/api/diff?path=${encodeURIComponent("report[1].txt")}&staged=1`,
    );
    expect(diffRes.status).toBe(200);
    const diff = (await diffRes.json()) as { path: string; diff: string };
    expect(diff.path).toBe("report[1].txt");
    expect(diff.diff).toContain("+one");
    cleanup(repo);
  });
});

describe("remote default-branch detection", () => {
  it("resolves a non-main default branch via fetch and guards push until then", async () => {
    // Bare remote whose HEAD points at master.
    const remote = tmpDir("gc-master-remote-");
    await git(remote, ["init", "--bare", "-q"]);
    await git(remote, ["symbolic-ref", "HEAD", "refs/heads/master"]);

    // Seed the remote with a master branch so its HEAD is determinable.
    const seed = tmpDir("gc-seed-");
    await initRepo(seed);
    await git(seed, ["checkout", "-q", "-b", "master"]);
    await commitFile(seed, "a.txt", "v1\n");
    await git(seed, ["remote", "add", "origin", remote]);
    await git(seed, ["push", "-q", "origin", "master"]);

    // Fresh local repository on main with the same remote.
    const repo = tmpDir("gc-master-");
    await initRepo(repo);
    await commitFile(repo, "a.txt", "v1\n");
    await git(repo, ["remote", "add", "origin", remote]);

    const ctx = makeCtx();
    const c = client(ctx);
    await openRepo(c, repo);

    // Not fetched yet: the default branch is unknown, so push is disabled —
    // never guessed as "main".
    let status = (await (await c.get("/api/status")).json()) as {
      remoteDefaultBranch?: string;
      push: { allowed: boolean; reason?: string; defaultBranch?: string };
    };
    expect(status.remoteDefaultBranch).toBeUndefined();
    expect(status.push.allowed).toBe(false);
    expect(status.push.reason ?? "").toContain("Fetch");

    // Fetch resolves it from the remote's own HEAD.
    const fetched = await c.post("/api/fetch", {});
    expect(fetched.status).toBe(200);
    status = (await fetched.json()) as typeof status;
    expect(status.remoteDefaultBranch).toBe("master");
    expect(status.push.defaultBranch).toBe("master");
    expect(status.push.allowed).toBe(false);
    expect(status.push.reason ?? "").toContain("master");

    // Pushing main is blocked...
    expect((await c.post("/api/push", {})).status).toBe(409);

    // ...but allowed once the local branch matches the remote default.
    await git(repo, ["checkout", "-q", "-b", "master"]);
    const pushed = await c.post("/api/push", {});
    expect(pushed.status).toBe(200);

    cleanup(repo);
    cleanup(seed);
    cleanup(remote);
  });

  it("rejects fetch when no remote is configured", async () => {
    const repo = tmpDir("fetch-norem-");
    await initRepo(repo);
    await commitFile(repo, "a.txt", "v1\n");
    const ctx = makeCtx();
    const c = client(ctx);
    await openRepo(c, repo);
    const r = await c.post("/api/fetch", {});
    expect(r.status).toBe(409);
    expect((await r.json()).code).toBe("no_remote");
    cleanup(repo);
  });
});
