import { useEffect, useRef, useState } from "preact/hooks";
import type { BranchInfo } from "../../shared/types";
import { BranchIcon, CheckIcon } from "./Icons";

interface CommitAreaProps {
  stagedCount: number;
  branch: BranchInfo | null;
  busy: boolean;
  onCommit: (message: string) => void;
}

function branchLabel(branch: BranchInfo | null): string {
  if (!branch || branch.unborn) return "unborn branch";
  if (branch.detached) return "detached HEAD";
  return branch.head ?? "HEAD";
}

export function CommitArea({
  stagedCount,
  branch,
  busy,
  onCommit,
}: CommitAreaProps) {
  const [message, setMessage] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

  // Clear the message once the staged set empties (i.e. after a commit).
  useEffect(() => {
    if (stagedCount === 0) setMessage("");
  }, [stagedCount]);

  const trimmed = message.trim();
  const canCommit = !busy && stagedCount > 0 && trimmed.length > 0;
  const reason =
    stagedCount === 0
      ? "Stage at least one change to commit."
      : trimmed.length === 0
        ? "Enter a commit message."
        : busy
          ? "Working…"
          : "";

  const submit = () => {
    if (!canCommit) return;
    onCommit(trimmed);
  };

  return (
    <div className="commit-area">
      <label className="commit-label" htmlFor="commit-message">
        Commit message
      </label>
      <textarea
        id="commit-message"
        ref={ref}
        className="commit-message"
        placeholder="Commit message: what changed and why"
        rows={3}
        value={message}
        disabled={busy}
        aria-label="Commit message"
        onInput={(e) => setMessage(e.currentTarget.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="commit-footer">
        <span className="commit-context">
          <span className="staged-count">
            <b>{stagedCount}</b> {stagedCount === 1 ? "file" : "files"} staged
          </span>
          <span className="commit-branch">
            <BranchIcon width={12} height={12} />
            Committing to {branchLabel(branch)}
          </span>
        </span>
        <button
          className="btn primary"
          onClick={submit}
          disabled={!canCommit}
          aria-label="Commit"
          title={canCommit ? "Commit (Ctrl+Enter)" : reason}
        >
          <CheckIcon />
          <span>Commit</span>
        </button>
      </div>
    </div>
  );
}
