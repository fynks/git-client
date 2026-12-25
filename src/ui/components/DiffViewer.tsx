import { useMemo } from "preact/hooks";
import type { DiffResult, FileChange } from "../../shared/types";
import { parseDiff } from "../parseDiff";
import { CheckCircleIcon, CopyPathIcon } from "./Icons";

interface DiffViewerProps {
  diff: DiffResult | null;
  selected: FileChange | null;
  loading: boolean;
  fileCount?: number;
  /** Copy the selected file's path to the clipboard (with a toast). */
  onCopyPath?: (path: string) => void;
}

export function DiffViewer({
  diff,
  selected,
  loading,
  fileCount = 0,
  onCopyPath,
}: DiffViewerProps) {
  // Only re-parse when the diff itself changes; unrelated UI state does not.
  const rows = useMemo(() => (diff ? parseDiff(diff.diff) : []), [diff]);

  if (loading) {
    return (
      <div className="diff-viewer">
        <div className="diff-loading">
          <span className="spinner" aria-hidden="true" />
          <span>Loading diff…</span>
        </div>
      </div>
    );
  }

  // Nothing to show and nothing changed: a calm "clean tree" state.
  if (!selected && fileCount === 0) {
    return (
      <div className="diff-viewer">
        <div className="empty-state">
          <div className="empty-state-inner">
            <span className="empty-state-mark" aria-hidden="true">
              <CheckCircleIcon width={22} height={22} />
            </span>
            <h2>Working tree is clean</h2>
            <p>There are no staged or unstaged changes in this repository.</p>
          </div>
        </div>
      </div>
    );
  }

  if (!selected) {
    return (
      <div className="diff-viewer">
        <div className="diff-empty">Select a file to view its changes.</div>
      </div>
    );
  }

  const headerText =
    selected.oldPath && selected.kind === "renamed"
      ? `${selected.oldPath} → ${selected.path}`
      : selected.path;

  const kindBadge =
    selected.kind === "untracked"
      ? null
      : selected.kind === "added"
        ? "added"
        : selected.kind === "deleted"
          ? "deleted"
          : selected.kind;

  return (
    <div className="diff-viewer">
      <div className="diff-header">
        <span className="diff-path" title={headerText}>
          {headerText}
        </span>
        <span className="diff-tags">
          {kindBadge && (
            <span
              className={`badge diff-badge ${selected.kind === "added" ? "add" : selected.kind === "deleted" ? "del" : ""}`}
            >
              {kindBadge}
            </span>
          )}
          <span className="diff-context">
            {selected.section === "staged" ? "Staged" : "Unstaged"}
          </span>
          {diff && (
            <span className="diff-stats">
              <span className="plus">+{diff.added}</span>
              <span className="minus">−{diff.removed}</span>
            </span>
          )}
          <button
            className="diff-copy"
            aria-label="Copy file path"
            title="Copy file path"
            onClick={() => onCopyPath?.(selected.path)}
          >
            <CopyPathIcon width={14} height={14} />
          </button>
        </span>
      </div>

      {diff?.isBinary && (
        <div className="diff-empty">
          Binary file changed; diff preview is not available.
        </div>
      )}

      {diff && !diff.isBinary && (
        <>
          {diff.truncated && (
            <div className="diff-banner">
              Diff truncated. {diff.truncatedNote}
            </div>
          )}
          {diff.tooLarge && !diff.truncated && (
            <div className="diff-banner">
              This file is too large to preview. {diff.truncatedNote}
            </div>
          )}
          {diff.diff.trim() ? (
            <div className="diff-body">
              {rows.map((row, i) => (
                <div key={i} className={`diff-row ${row.type}`}>
                  <span className="gutter">
                    <span className="ln-old">{row.oldNo ?? ""}</span>
                    <span className="ln-new">{row.newNo ?? ""}</span>
                  </span>
                  <span className="code">{row.text || " "}</span>
                </div>
              ))}
            </div>
          ) : (
            !diff.truncated &&
            !diff.tooLarge && (
              <div className="diff-empty">No textual changes to display.</div>
            )
          )}
        </>
      )}
    </div>
  );
}
