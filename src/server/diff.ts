// Diff generation, binary detection, and size capping.
import { join } from "node:path";
import { ensureOk, gitErrorFrom, runGit } from "./git";
import type { ChangeKind, DiffResult } from "../shared/types";

const MAX_BYTES = 2 * 1024 * 1024; // ~2 MB
const MAX_LINES = 2000;
const TRUNCATED_NOTE = `Diff truncated to the first ${MAX_LINES} lines (${fmtSize(MAX_BYTES)} cap). Open the file in an editor to see the rest.`;

function hasNulBytes(buf: ArrayBuffer): boolean {
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

function countDiffStats(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  let inHunk = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("@@")) {
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { added, removed };
}

function fmtSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

async function isUntrackedBinary(
  repoPath: string,
  filePath: string,
): Promise<{ binary: boolean; size: number }> {
  try {
    const f = Bun.file(join(repoPath, filePath));
    const size = f.size ?? 0;
    if (size === 0) return { binary: false, size };
    const sample = await f.slice(0, Math.min(8192, size)).arrayBuffer();
    return { binary: hasNulBytes(sample), size };
  } catch {
    return { binary: false, size: 0 };
  }
}

/** Returns a DiffResult for the given file, respecting the size cap. */
export async function getDiff(
  repoPath: string,
  filePath: string,
  staged: boolean,
  kind: ChangeKind | "untracked",
): Promise<DiffResult> {
  const base: DiffResult = {
    path: filePath,
    staged,
    kind,
    isBinary: false,
    truncated: false,
    tooLarge: false,
    added: 0,
    removed: 0,
    diff: "",
  };

  if (kind === "untracked") {
    const { binary, size } = await isUntrackedBinary(repoPath, filePath);
    if (binary) return { ...base, isBinary: true };
    if (size > MAX_BYTES)
      return {
        ...base,
        tooLarge: true,
        truncatedNote: `This untracked file is ${fmtSize(size)}; the diff is not shown here.`,
      };
    // Same streaming byte/line caps as tracked diffs: a small file with
    // hundreds of thousands of short lines must not flood the browser.
    const r = await runGit(
      repoPath,
      ["diff", "--no-index", "--no-color", "--", "/dev/null", filePath],
      { maxBytes: MAX_BYTES, maxLines: MAX_LINES, timeoutMs: 20000 },
    );
    if (!r.ok && r.cause === "truncated") {
      const { added, removed } = countDiffStats(r.stdout);
      return {
        ...base,
        diff: r.stdout,
        added,
        removed,
        truncated: true,
        truncatedNote: TRUNCATED_NOTE,
      };
    }
    // `git diff --no-index` exits 1 when files differ; anything else failed.
    if (!r.ok && !(r.cause === "git" && r.code === 1))
      throw gitErrorFrom("Reading the file's diff", ["diff"], r);
    const { added, removed } = countDiffStats(r.stdout);
    return { ...base, diff: r.stdout, added, removed };
  }

  // Tracked: probe binary + stats with numstat.
  const ns = await runGit(
    repoPath,
    staged
      ? ["diff", "--cached", "--numstat", "-z", "--", filePath]
      : ["diff", "--numstat", "-z", "--", filePath],
    { readOnly: true, timeoutMs: 20000 },
  );
  ensureOk("Reading diff stats", ["diff"], ns);

  let added = 0;
  let removed = 0;
  for (const rec of ns.stdout.split("\0")) {
    if (!rec) continue;
    const [a, d] = rec.split("\t");
    if (a === "-" && d === "-") base.isBinary = true;
    added += parseInt(a ?? "0", 10) || 0;
    removed += parseInt(d ?? "0", 10) || 0;
  }
  if (base.isBinary) return { ...base };

  // Early skip: added+removed undercounts total diff lines (it excludes
  // context), so if it already exceeds the cap the full diff certainly will.
  // Avoid spawning git diff for a diff we know we won't render.
  if (added + removed > MAX_LINES)
    return {
      ...base,
      added,
      removed,
      tooLarge: true,
      truncated: true,
      truncatedNote: `Diff has ${added + removed} changed lines; preview skipped. Open the file in an editor to see the changes.`,
    };

  // Stream the diff and stop at the byte/line budget so a multi-hundred-MB diff
  // can never be buffered into memory before truncation.
  const r = await runGit(
    repoPath,
    staged
      ? [
          "diff",
          "--cached",
          "--no-ext-diff",
          "--no-color",
          "--unified=3",
          "--",
          filePath,
        ]
      : ["diff", "--no-ext-diff", "--no-color", "--unified=3", "--", filePath],
    { maxBytes: MAX_BYTES, maxLines: MAX_LINES, timeoutMs: 30000 },
  );
  if (!r.ok && r.cause === "truncated")
    return {
      ...base,
      diff: r.stdout,
      added,
      removed,
      truncated: true,
      truncatedNote: TRUNCATED_NOTE,
    };
  ensureOk("Reading the diff", ["diff"], r);
  return { ...base, diff: r.stdout, added, removed };
}
