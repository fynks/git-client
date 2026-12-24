export interface DiffRow {
  type: "add" | "del" | "context" | "hunk" | "header";
  oldNo: number | null;
  newNo: number | null;
  text: string;
}

const HEADER_RE =
  /^(diff --git|--- |\+\+\+ |index |new file|deleted file|similarity|dissimilarity|rename|copy|old mode|new mode|Binary|\\ No newline)/;

/** Turn a unified diff into display rows with line numbers.
 *  Diff headers only occur before the first hunk: inside a hunk, a line
 *  starting with `+++` or `---` is added or removed source code, not a header. */
export function parseDiff(diff: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("@@")) {
      inHunk = true;
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (m) {
        oldNo = Number.parseInt(m[1] ?? "0", 10);
        newNo = Number.parseInt(m[2] ?? "0", 10);
      }
      rows.push({ type: "hunk", oldNo: null, newNo: null, text: line });
      continue;
    }
    if (line.startsWith("\\ No newline") || (!inHunk && HEADER_RE.test(line))) {
      rows.push({ type: "header", oldNo: null, newNo: null, text: line });
      continue;
    }
    if (line.startsWith("+")) {
      rows.push({ type: "add", oldNo: null, newNo, text: line });
      newNo++;
    } else if (line.startsWith("-")) {
      rows.push({ type: "del", oldNo, newNo: null, text: line });
      oldNo++;
    } else {
      rows.push({ type: "context", oldNo, newNo, text: line });
      oldNo++;
      newNo++;
    }
  }
  return rows;
}
