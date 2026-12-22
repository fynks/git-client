// Parser for `git status --porcelain=v2 -z --branch --untracked-files=all`.
//
// Records are NUL-delimited. Header field counts per record type are fixed;
// the path is always "the remainder of the record", which preserves paths that
// contain spaces, tabs, newlines, Unicode, or a leading dash.
//
//   "1 <xy> <sub> <mH> <mI> <mW> <hH> <hI> <path>"
//   "2 <xy> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path> <oldPath>"
//   "u <xy> <sub> <m1> <m2> <m3> <mH> <h1> <h2> <h3> <path>"
//   "? <path>"
//   "! <path>"
//   "# branch.head <name>" | "# branch.upstream <name>"
//   "# branch.ab +<ahead> -<behind>" | "# branch.oid <sha>"
import type {
  BranchInfo,
  ChangeKind,
  FileChange,
} from "../../../src/shared/types.ts";

interface ParsedStatus {
  branch: BranchInfo;
  files: FileChange[];
  stagedCount: number;
  unstagedCount: number;
}

const KIND_BY_CODE: Record<string, ChangeKind> = {
  M: "modified",
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "copied",
  T: "typechange",
  U: "unmerged",
};

function codeToKind(code: string): ChangeKind {
  return KIND_BY_CODE[code] ?? "modified";
}

function isNoChange(code: string): boolean {
  return code === "." || code === " ";
}

/**
 * porcelain v2 -z records are space-delimited for the first N fixed fields, after
 * which the path is "the remainder of the record". Take the raw tail after the
 * Nth space so paths with consecutive spaces, tabs, or newlines survive intact.
 */
function remainderAfter(token: string, spaces: number): string {
  let idx = -1;
  for (let k = 0; k < spaces; k++) {
    const next = token.indexOf(" ", idx + 1);
    if (next === -1) return "";
    idx = next;
  }
  return token.slice(idx + 1);
}

export function parseStatus(raw: string): ParsedStatus {
  const branch: BranchInfo = { head: null, unborn: false, detached: false };
  const files: FileChange[] = [];
  let stagedCount = 0;
  let unstagedCount = 0;

  // NUL split: note that `2` records embed <oldPath> as a SEPARATE NUL token.
  const tokens = raw.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "") continue;

    if (token[0] === "#") {
      const body = token.slice(2); // skip "# "
      if (body.startsWith("branch.head ")) {
        const name = body.slice("branch.head ".length);
        if (name === "(initial)") {
          branch.unborn = true;
          branch.head = null;
        } else if (name === "(detached)") {
          branch.detached = true;
          branch.head = null;
        } else {
          branch.head = name;
        }
      } else if (body.startsWith("branch.upstream ")) {
        branch.upstream = body.slice("branch.upstream ".length);
      } else if (body.startsWith("branch.ab ")) {
        const ab = body.slice("branch.ab ".length).trim();
        const aheadMatch = ab.match(/\+(\d+)/);
        const behindMatch = ab.match(/-(\d+)/);
        if (aheadMatch) branch.ahead = parseInt(aheadMatch[1], 10);
        if (behindMatch) branch.behind = parseInt(behindMatch[1], 10);
      } else if (body.startsWith("branch.oid ")) {
        const oid = body.slice("branch.oid ".length).trim();
        if (oid === "(initial)") branch.unborn = true;
      }
      continue;
    }

    if (token[0] === "!") {
      // ignored — skip
      continue;
    }

    if (token[0] === "?") {
      const path = token.slice(2);
      unstagedCount++;
      files.push({
        id: `unstaged:${path}`,
        path,
        kind: "untracked",
        section: "unstaged",
      });
      continue;
    }

    const parts = token.split(" ");
    const type = parts[0];

    if (type === "1") {
      const xy = parts[1] ?? "..";
      const x = xy[0];
      const y = xy[1];
      const path = remainderAfter(token, 8);
      if (!isNoChange(x)) {
        stagedCount++;
        files.push({
          id: `staged:${path}`,
          path,
          kind: codeToKind(x),
          section: "staged",
          indexStatus: x,
        });
      }
      if (!isNoChange(y)) {
        unstagedCount++;
        files.push({
          id: `unstaged:${path}`,
          path,
          kind: codeToKind(y),
          section: "unstaged",
          worktreeStatus: y,
        });
      }
      continue;
    }

    if (type === "2") {
      const xy = parts[1] ?? "..";
      const x = xy[0];
      const y = xy[1];
      const xscore = parts[8] ?? "R100";
      const path = remainderAfter(token, 9);
      const oldPath = tokens[++i] ?? path;
      const score = parseInt(xscore.replace(/^[RC]/, ""), 10);
      const stagedKind: ChangeKind = x === "C" ? "copied" : "renamed";
      if (!isNoChange(x)) {
        stagedCount++;
        files.push({
          id: `staged:${path}`,
          path,
          oldPath,
          kind: stagedKind,
          section: "staged",
          indexStatus: x,
          similarity: Number.isNaN(score) ? undefined : score,
        });
      }
      if (!isNoChange(y)) {
        unstagedCount++;
        files.push({
          id: `unstaged:${path}`,
          path,
          oldPath,
          kind: codeToKind(y),
          section: "unstaged",
          worktreeStatus: y,
          similarity: Number.isNaN(score) ? undefined : score,
        });
      }
      continue;
    }

    if (type === "u") {
      const path = remainderAfter(token, 10);
      // Unmerged: surface under Changes. No conflict-resolution UI.
      unstagedCount++;
      files.push({
        id: `unstaged:${path}`,
        path,
        kind: "unmerged",
        section: "unstaged",
        worktreeStatus: parts[1]?.[1],
      });
      continue;
    }
  }

  return { branch, files, stagedCount, unstagedCount };
}
