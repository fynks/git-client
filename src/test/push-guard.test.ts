import { describe, it, expect } from "bun:test";
import { computePushInfo } from "../server/app";

describe("computePushInfo (push guard)", () => {
  it("allows push on the remote default branch", () => {
    const r = computePushInfo(
      { head: "main", unborn: false, detached: false },
      "main",
    );
    expect(r.allowed).toBe(true);
    expect(r.reason).toBeUndefined();
  });

  it("blocks push on a non-default branch with a clear reason", () => {
    const r = computePushInfo(
      { head: "feature", unborn: false, detached: false },
      "main",
    );
    expect(r.allowed).toBe(false);
    expect(r.reason).toContain("default branch");
  });

  it("blocks push on an unborn HEAD", () => {
    const r = computePushInfo(
      { head: null, unborn: true, detached: false },
      "main",
    );
    expect(r.allowed).toBe(false);
    expect(r.reason).toContain("initial commit");
  });

  it("blocks push on a detached HEAD", () => {
    const r = computePushInfo(
      { head: null, unborn: false, detached: true },
      "main",
    );
    expect(r.allowed).toBe(false);
    expect(r.reason).toContain("Detached");
  });

  it("blocks push while the default branch is unknown (never guesses main)", () => {
    const r = computePushInfo(
      { head: "main", unborn: false, detached: false },
      null,
    );
    expect(r.allowed).toBe(false);
    expect(r.reason).toContain("Fetch");
    expect(r.defaultBranch).toBeUndefined();
  });
});
