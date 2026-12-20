import { describe, it, expect } from "bun:test";
import { parseStatus } from "../server/status-parser";

const NUL = "\0";

describe("parseStatus - porcelain v2 -z", () => {
  it("parses a single staged modified file", () => {
    const raw = `1 M. N... 100644 100644 100644 a b file.txt${NUL}`;
    const r = parseStatus(raw);
    expect(r.files).toHaveLength(1);
    expect(r.stagedCount).toBe(1);
    expect(r.unstagedCount).toBe(0);
    expect(r.files[0]).toMatchObject({
      path: "file.txt",
      kind: "modified",
      section: "staged",
    });
  });

  it("keeps a file in both sections when it has staged and unstaged changes", () => {
    const raw = `1 MM N... 100644 100644 100644 a b file.txt${NUL}`;
    const r = parseStatus(raw);
    expect(r.files).toHaveLength(2);
    expect(r.stagedCount).toBe(1);
    expect(r.unstagedCount).toBe(1);
    expect(r.files.map((f) => f.section).sort()).toEqual([
      "staged",
      "unstaged",
    ]);
    expect(new Set(r.files.map((f) => f.id)).size).toBe(2);
  });

  it("parses a rename appearing in both sections (staged R, unstaged M)", () => {
    const raw = `2 RM N... 100644 100644 100644 h1 h2 R100 new.txt${NUL}old.txt${NUL}`;
    const r = parseStatus(raw);
    const staged = r.files.find((f) => f.section === "staged");
    const unstaged = r.files.find((f) => f.section === "unstaged");
    expect(staged).toMatchObject({
      kind: "renamed",
      path: "new.txt",
      oldPath: "old.txt",
      similarity: 100,
    });
    expect(unstaged).toMatchObject({ kind: "modified", path: "new.txt" });
  });

  it("parses untracked files and ignores ignored files", () => {
    const raw = `! skip.txt${NUL}? keep.txt${NUL}`;
    const r = parseStatus(raw);
    expect(r.files).toHaveLength(1);
    expect(r.files[0]).toMatchObject({
      kind: "untracked",
      path: "keep.txt",
      section: "unstaged",
    });
  });

  it("parses deleted and added entries", () => {
    const raw = `1 D. N... 100644 100644 100644 a b gone.txt${NUL}1 A. N... 000000 100644 100644 0 abc new.txt${NUL}`;
    const r = parseStatus(raw);
    const kinds = r.files.map((f) => f.kind);
    expect(kinds).toContain("deleted");
    expect(kinds).toContain("added");
  });

  it("preserves difficult filenames (spaces, tab, newline, unicode, leading dash)", () => {
    const withSpace = `1 A. N... 100644 100644 100644 0 0 a file with space.txt${NUL}`;
    const withTab = `1 A. N... 100644 100644 100644 0 0 a\tb.txt${NUL}`;
    const withNewline = `1 A. N... 100644 100644 100644 0 0 li\nne.txt${NUL}`;
    const withUnicode = `1 A. N... 100644 100644 100644 0 0 café_文件名.txt${NUL}`;
    const withDash = `1 A. N... 100644 100644 100644 0 0 -weird.txt${NUL}`;
    const raw = withSpace + withTab + withNewline + withUnicode + withDash;
    const r = parseStatus(raw);
    const paths = r.files.map((f) => f.path);
    expect(paths).toContain("a file with space.txt");
    expect(paths).toContain("a\tb.txt");
    expect(paths).toContain("li\nne.txt");
    expect(paths).toContain("café_文件名.txt");
    expect(paths).toContain("-weird.txt");
  });

  it("parses branch headers with ahead/behind", () => {
    const raw = `# branch.oid abc123${NUL}# branch.head main${NUL}# branch.upstream origin/main${NUL}# branch.ab +3 -2${NUL}`;
    const r = parseStatus(raw);
    expect(r.branch).toMatchObject({
      head: "main",
      upstream: "origin/main",
      ahead: 3,
      behind: 2,
    });
  });

  it("parses an unborn HEAD", () => {
    const raw = `# branch.oid (initial)${NUL}# branch.head (initial)${NUL}`;
    const r = parseStatus(raw);
    expect(r.branch.unborn).toBe(true);
    expect(r.branch.head).toBeNull();
  });

  it("parses a detached HEAD", () => {
    const raw = `# branch.head (detached)${NUL}`;
    const r = parseStatus(raw);
    expect(r.branch.detached).toBe(true);
    expect(r.branch.head).toBeNull();
  });

  it("treats unmerged entries as changed", () => {
    const raw = `u UU N... 100644 100644 100644 100644 a b c conflict.txt${NUL}`;
    const r = parseStatus(raw);
    expect(r.files.some((f) => f.kind === "unmerged")).toBe(true);
  });

  it("preserves consecutive spaces in a path", () => {
    const raw = `1 M. N... 100644 100644 100644 0 0 a b  c.txt${NUL}`;
    const r = parseStatus(raw);
    expect(r.files[0].path).toBe("a b  c.txt");
  });

  it("preserves tabs and newlines in a path", () => {
    const raw = `1 M. N... 100644 100644 100644 0 0 a\tb\nc.txt${NUL}`;
    const r = parseStatus(raw);
    expect(r.files[0].path).toBe("a\tb\nc.txt");
  });

  it("preserves a path that begins with a dash", () => {
    const raw = `1 A. N... 100644 100644 100644 0 0 -weird.txt${NUL}`;
    const r = parseStatus(raw);
    expect(r.files[0].path).toBe("-weird.txt");
  });

  it("preserves a renamed path that contains consecutive spaces", () => {
    const raw = `2 RM N... 100644 100644 100644 h1 h2 R100 new  file.txt${NUL}old  file.txt${NUL}`;
    const r = parseStatus(raw);
    const staged = r.files.find((f) => f.section === "staged");
    expect(staged).toMatchObject({
      kind: "renamed",
      path: "new  file.txt",
      oldPath: "old  file.txt",
      similarity: 100,
    });
  });
});
