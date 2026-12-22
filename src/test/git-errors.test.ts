import { describe, expect, it } from "bun:test";
import {
  GitError,
  ensureOk,
  gitErrorFrom,
  type RunResult,
} from "../server/git";

const fail = (
  cause: "git" | "timeout" | "truncated" | "missing-git",
  overrides: Partial<{ code: number; stderr: string }> = {},
): Extract<RunResult, { ok: false }> => ({
  ok: false,
  cause,
  code: overrides.code ?? 1,
  stdout: "",
  stderr: overrides.stderr ?? "",
});

const ok: RunResult = { ok: true, code: 0, stdout: "", stderr: "" };

describe("git error normalization", () => {
  it("distinguishes a timeout from an ordinary git error", () => {
    const e = gitErrorFrom(
      "Fetching",
      ["fetch"],
      fail("timeout", { code: -1 }),
    );
    expect(e).toBeInstanceOf(GitError);
    expect(e.message).toContain("timed out");
    expect(e.code).toBe("timeout");
  });

  it("distinguishes truncated output from an empty success", () => {
    const e = gitErrorFrom(
      "Reading the repository status",
      ["status"],
      fail("truncated"),
    );
    expect(e.message).toContain("too much output");
    expect(e.code).toBe("truncated");
  });

  it("reports a missing git binary distinctly", () => {
    const e = gitErrorFrom(
      "Staging the file",
      ["add", "x"],
      fail("missing-git", { code: 127 }),
    );
    expect(e.message).toBe("Git is not installed.");
    expect(e.code).toBe("git_missing");
  });

  it("classifies ordinary git errors through classifyGitError", () => {
    const e = gitErrorFrom(
      "Staging the file",
      ["add", "x"],
      fail("git", {
        code: 128,
        stderr:
          "fatal: not a git repository (or any of the parent directories)",
      }),
    );
    expect(e.message).toBe("Not a Git repository.");
  });

  it("skips progress lines to find the reason", () => {
    const message = (stderr: string) =>
      gitErrorFrom("x", ["clone"], fail("git", { stderr })).message;
    expect(
      message("Cloning into 'x'...\nHost key verification failed.\nfatal: y"),
    ).toBe("Git operation failed (clone): Host key verification failed.");
    expect(message("To /r.git\n ! [remote rejected] main -> main (no)")).toBe(
      "Git operation failed (clone): ! [remote rejected] main -> main (no)",
    );
    expect(message("From /r.git\n")).toBe(
      "Git operation failed (clone): From /r.git",
    );
    expect(message("fatal: detected dubious ownership in repository")).toMatch(
      /another user owns it/,
    );
  });

  it("ensureOk passes on success and throws on any failure mode", () => {
    expect(() => ensureOk("x", ["status"], ok)).not.toThrow();
    expect(() =>
      ensureOk("x", ["status"], fail("git", { stderr: "boom" })),
    ).toThrow();
    expect(() => ensureOk("x", ["status"], fail("timeout"))).toThrow(
      /timed out/,
    );
    expect(() => ensureOk("x", ["status"], fail("truncated"))).toThrow(
      /too much output/,
    );
  });
});
