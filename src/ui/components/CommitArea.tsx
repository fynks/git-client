import { useEffect, useRef, useState } from "react";
import { CheckIcon } from "./Icons";

interface CommitAreaProps {
  stagedCount: number;
  busy: boolean;
  onCommit: (message: string) => void;
}

export function CommitArea({ stagedCount, busy, onCommit }: CommitAreaProps) {
  const [message, setMessage] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

  // Clear the message after a successful commit is handled by the parent
  // resetting stagedCount; we mirror that here.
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
      <textarea
        ref={ref}
        className="commit-message"
        placeholder="Commit message"
        rows={3}
        value={message}
        disabled={busy}
        aria-label="Commit message"
        onChange={(e) => setMessage(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="commit-footer">
        <span className="staged-count" aria-live="polite">
          {stagedCount} staged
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
