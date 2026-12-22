import { describe, it, expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { getDiff } from "../server/diff";
import { commitFile, git, initRepo, tmpDir, cleanup } from "./helpers";

describe("getDiff - capping and binary detection", () => {
  it("detects a binary file as modified", async () => {
    const dir = tmpDir();
    try {
      await initRepo(dir);
      writeFileSync(join(dir, "img.bin"), Buffer.from([0, 1, 2, 0, 255, 7]));
      await git(dir, ["add", "-A", "--", "img.bin"]);
      await git(dir, ["commit", "-q", "-m", "add bin"]);
      writeFileSync(join(dir, "img.bin"), Buffer.from([9, 0, 0, 0, 1]));
      const d = await getDiff(dir, "img.bin", false, "modified");
      expect(d.isBinary).toBe(true);
      expect(d.diff).toBe("");
    } finally {
      cleanup(dir);
    }
  });

  it("detects an untracked binary file", async () => {
    const dir = tmpDir();
    try {
      await initRepo(dir);
      writeFileSync(join(dir, "raw.bin"), Buffer.from([0, 0, 0, 0, 1]));
      const d = await getDiff(dir, "raw.bin", false, "untracked");
      expect(d.isBinary).toBe(true);
    } finally {
      cleanup(dir);
    }
  });

  it("returns a unified diff for a normal change with line stats", async () => {
    const dir = tmpDir();
    try {
      await initRepo(dir);
      await commitFile(dir, "a.txt", "one\ntwo\nthree\n");
      writeFileSync(join(dir, "a.txt"), "one\ntwo-changed\nthree\nfour\n");
      const d = await getDiff(dir, "a.txt", false, "modified");
      expect(d.isBinary).toBe(false);
      expect(d.truncated).toBe(false);
      expect(d.added).toBeGreaterThan(0);
      expect(d.removed).toBeGreaterThan(0);
      expect(d.diff).toContain("@@");
    } finally {
      cleanup(dir);
    }
  });

  it("truncates a diff that exceeds the line cap", async () => {
    const dir = tmpDir();
    try {
      await initRepo(dir);
      const lines =
        Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\n") + "\n";
      await commitFile(dir, "big.txt", lines);
      // Rewrite with many new lines to produce a large diff.
      const big =
        Array.from({ length: 2600 }, (_, i) => `changed line ${i}`).join("\n") +
        "\n";
      writeFileSync(join(dir, "big.txt"), big);
      const d = await getDiff(dir, "big.txt", false, "modified");
      expect(d.truncated).toBe(true);
      expect(d.truncatedNote).toBeTruthy();
    } finally {
      cleanup(dir);
    }
  });

  it("applies the same line cap to untracked files", async () => {
    const dir = tmpDir();
    try {
      await initRepo(dir);
      // Small file (well under the byte cap) with far more lines than the
      // renderer limit — the untracked branch must cap it like tracked diffs.
      const lines =
        Array.from({ length: 5000 }, (_, i) => `row ${i}`).join("\n") + "\n";
      writeFileSync(join(dir, "fresh.txt"), lines);
      const d = await getDiff(dir, "fresh.txt", false, "untracked");
      expect(d.truncated).toBe(true);
      expect(d.truncatedNote).toBeTruthy();
      // Exactly the 2000 lines that the note promises.
      expect(d.diff.split("\n").length).toBe(2001);
      expect(d.diff).toEndWith("\n");
    } finally {
      cleanup(dir);
    }
  });
});
