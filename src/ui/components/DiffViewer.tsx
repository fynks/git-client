import type { DiffResult, FileChange } from "../../shared/types";

interface DiffRow {
  type: "add" | "del" | "context" | "hunk" | "header";
  oldNo: number | null;
  newNo: number | null;
  text: string;
}

const HEADER_RE =
  /^(diff --git|---|\+\+\+|index |new file|deleted file|similarity|dissimilarity|rename|copy|old mode|new mode|Binary|\\ No newline)/;

function parseDiff(diff: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let oldNo = 0;
  let newNo = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("@@")) {
      const m = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (m) {
        oldNo = parseInt(m[1], 10);
        newNo = parseInt(m[2], 10);
      }
      rows.push({ type: "hunk", oldNo: null, newNo: null, text: line });
      continue;
    }
    if (HEADER_RE.test(line)) {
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

interface DiffViewerProps {
  diff: DiffResult | null;
  selected: FileChange | null;
  loading: boolean;
}

export function DiffViewer({ diff, selected, loading }: DiffViewerProps) {
  if (loading) {
    return (
      <div className="diff-viewer">
        <div className="diff-skeleton">
          <div className="sk-line" style={{ width: "40%" }} />
          <div className="sk-line" style={{ width: "80%" }} />
          <div className="sk-line" style={{ width: "65%" }} />
          <div className="sk-line" style={{ width: "72%" }} />
          <div className="sk-line" style={{ width: "55%" }} />
        </div>
      </div>
    );
  }

  if (!selected) {
    return (
      <div className="diff-viewer">
        <div className="diff-empty">Select a file to view changes.</div>
      </div>
    );
  }

  const headerText = selected.oldPath && selected.kind === "renamed" ? `${selected.oldPath} → ${selected.path}` : selected.path;

  return (
    <div className="diff-viewer">
      <div className="diff-header">
        <span className="diff-path" title={headerText}>
          {headerText}
        </span>
        <span className="diff-tags">
          {selected.kind !== "untracked" && (
            <span className={`badge ${selected.kind === "added" ? "add" : selected.kind === "deleted" ? "del" : ""}`}>
              {selected.kind}
            </span>
          )}
          <span className="diff-context">{selected.section === "staged" ? "Staged" : "Unstaged"}</span>
          {diff && (
            <span className="diff-stats">
              +{diff.added} −{diff.removed}
            </span>
          )}
        </span>
      </div>

      {diff?.isBinary && (
        <div className="diff-empty">Binary file changed; diff preview is not available.</div>
      )}

      {diff && !diff.isBinary && (
        <>
          {diff.truncated && (
            <div className="diff-banner">Diff truncated. {diff.truncatedNote}</div>
          )}
          {diff.tooLarge && !diff.truncated && (
            <div className="diff-banner">This file is too large to preview. {diff.truncatedNote}</div>
          )}
          <div className="diff-body">
            {parseDiff(diff.diff).map((row, i) => (
              <div key={i} className={`diff-row ${row.type}`}>
                <span className="gutter old">{row.oldNo ?? ""}</span>
                <span className="gutter new">{row.newNo ?? ""}</span>
                <span className="code">{row.text || " "}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
