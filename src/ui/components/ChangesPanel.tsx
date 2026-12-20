import { useState } from "react";
import type { FileChange } from "../../shared/types";
import { ChevronRightIcon } from "./Icons";
import { FileRow } from "./FileRow";

interface ChangesPanelProps {
  files: FileChange[];
  selectedId: string | null;
  busy: boolean;
  onSelect: (file: FileChange) => void;
  onToggle: (file: FileChange) => void;
}

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section className="changes-section">
      <button
        className="section-head"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={`${title}, ${count} files`}
      >
        <span className={`chevron${open ? " open" : ""}`} aria-hidden="true">
          <ChevronRightIcon width={14} height={14} />
        </span>
        <span className="section-title">{title}</span>
        <span className="section-count">{count}</span>
      </button>
      {open && <div className="section-list">{children}</div>}
    </section>
  );
}

export function ChangesPanel(props: ChangesPanelProps) {
  const staged = props.files.filter((f) => f.section === "staged");
  const unstaged = props.files.filter((f) => f.section === "unstaged");

  return (
    <div className="changes-panel">
      <Section title="Staged Changes" count={staged.length}>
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

      <Section title="Changes" count={unstaged.length}>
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
