import { describe, expect, it } from "bun:test";
import { GitError, ensureOk, gitErrorFrom } from "../server/git";

describe("git error normalization", () => {
  it("distinguishes a timeout from an ordinary git error", () => {
    const e = gitErrorFrom("Fetching", ["fetch"], {
      code: -1,
      stderr: "",
      timedOut: true,
      truncated: false,
      missingGit: false,
    });
    expect(e).toBeInstanceOf(GitError);
    expect(e.message).toContain("timed out");
    expect(e.code).toBe("timeout");
  });

  it("distinguishes truncated output from an empty success", () => {
    const e = gitErrorFrom("Reading the repository status", ["status"], {
      code: 0,
      stderr: "",
      timedOut: false,
      truncated: true,
      missingGit: false,
    });
    expect(e.message).toContain("too much output");
    expect(e.code).toBe("truncated");
  });

  it("reports a missing git binary distinctly", () => {
    const e = gitErrorFrom("Staging the file", ["add", "x"], {
      code: 127,
      stderr: "git not found",
      timedOut: false,
      truncated: false,
      missingGit: true,
    });
    expect(e.message).toBe("Git is not installed.");
    expect(e.code).toBe("git_missing");
  });

  it("classifies ordinary git errors through classifyGitError", () => {
    const e = gitErrorFrom("Staging the file", ["add", "x"], {
      code: 128,
      stderr: "fatal: not a git repository (or any of the parent directories)",
      timedOut: false,
      truncated: false,
      missingGit: false,
    });
    expect(e.message).toBe("Not a Git repository.");
  });

  it("ensureOk passes on success and throws on any failure mode", () => {
    expect(() =>
      ensureOk("x", ["status"], {
        code: 0,
        stderr: "",
        timedOut: false,
        truncated: false,
        missingGit: false,
      }),
    ).not.toThrow();
    expect(() =>
      ensureOk("x", ["status"], {
        code: 1,
        stderr: "boom",
        timedOut: false,
        truncated: false,
        missingGit: false,
      }),
    ).toThrow();
    expect(() =>
      ensureOk("x", ["status"], {
        code: 0,
        stderr: "",
        timedOut: true,
        truncated: false,
        missingGit: false,
      }),
    ).toThrow(/timed out/);
  });
});
