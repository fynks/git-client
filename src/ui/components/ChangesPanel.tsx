import { useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type { FileChange } from "../../shared/types";
import { ChevronRightIcon, MinusIcon, PlusIcon } from "./Icons";
import { FileRow } from "./FileRow";

interface ChangesPanelProps {
  files: FileChange[];
  selectedId: string | null;
  busy: boolean;
  onSelect: (file: FileChange) => void;
  onToggle: (file: FileChange) => void;
  onStageAll: () => void;
  onUnstageAll: () => void;
}

function Section({
  title,
  count,
  action,
  children,
}: {
  title: string;
  count: number;
  action: ComponentChildren;
  children: ComponentChildren;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section className="changes-section">
      <div className="section-head">
        <button
          className="section-toggle"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-label={`${title}, ${count} files`}
        >
          <span className={`chevron${open ? " open" : ""}`} aria-hidden="true">
            <ChevronRightIcon width={14} height={14} />
          </span>
          <span className="section-title">{title}</span>
        </button>
        {action}
        <span className="section-count">{count}</span>
      </div>
      {open && <div className="section-list">{children}</div>}
    </section>
  );
}

export function ChangesPanel(props: ChangesPanelProps) {
  const staged = props.files.filter((f) => f.section === "staged");
  const unstaged = props.files.filter((f) => f.section === "unstaged");

  return (
    <div className="changes-panel">
      <Section
        title="Staged Changes"
        count={staged.length}
        action={
          <button
            className="section-action"
            aria-label="Unstage all changes"
            title="Unstage all changes"
            disabled={props.busy || staged.length === 0}
            onClick={props.onUnstageAll}
          >
            <MinusIcon />
          </button>
        }
      >
        {staged.length === 0 ? (
          <p className="empty-hint">No staged changes.</p>
        ) : (
          staged.map((f) => (
            <FileRow
              key={f.id}
              file={f}
              selected={props.selectedId === f.id}
              onSelect={props.onSelect}
              onToggle={props.onToggle}
              busy={props.busy}
            />
          ))
        )}
      </Section>

      <Section
        title="Changes"
        count={unstaged.length}
        action={
          <button
            className="section-action"
            aria-label="Stage all changes"
            title="Stage all changes"
            disabled={props.busy || unstaged.length === 0}
            onClick={props.onStageAll}
          >
            <PlusIcon />
          </button>
        }
      >
        {unstaged.length === 0 ? (
          <p className="empty-hint">Working tree clean.</p>
        ) : (
          unstaged.map((f) => (
            <FileRow
              key={f.id}
              file={f}
              selected={props.selectedId === f.id}
              onSelect={props.onSelect}
              onToggle={props.onToggle}
              busy={props.busy}
            />
          ))
        )}
      </Section>
    </div>
  );
}
