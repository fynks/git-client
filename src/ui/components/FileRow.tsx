import type { FileChange } from "../../shared/types";
import { MinusIcon, PlusIcon } from "./Icons";

function badgeFor(kind: FileChange["kind"]): string {
  switch (kind) {
    case "modified":
      return "M";
    case "added":
      return "A";
    case "deleted":
      return "D";
    case "renamed":
      return "R";
    case "copied":
      return "C";
    case "untracked":
      return "?";
    case "unmerged":
      return "U";
    case "typechange":
      return "T";
    default:
      return "?";
  }
}

function badgeClass(kind: FileChange["kind"]): string {
  switch (kind) {
    case "added":
    case "copied":
      return "badge add";
    case "deleted":
      return "badge del";
    case "renamed":
      return "badge rename";
    case "untracked":
      return "badge untracked";
    case "unmerged":
      return "badge unmerged";
    default:
      return "badge";
  }
}

function splitPath(p: string): { name: string; dir: string } {
  const idx = p.lastIndexOf("/");
  if (idx === -1) return { name: p, dir: "" };
  return { name: p.slice(idx + 1), dir: p.slice(0, idx) };
}

interface FileRowProps {
  file: FileChange;
  selected: boolean;
  onSelect: (file: FileChange) => void;
  onToggle: (file: FileChange) => void;
  busy: boolean;
}

export function FileRow({
  file,
  selected,
  onSelect,
  onToggle,
  busy,
}: FileRowProps) {
  const { name, dir } = splitPath(file.path);
  const isStaged = file.section === "staged";
  const toggleLabel = isStaged ? `Unstage ${file.path}` : `Stage ${file.path}`;
  const renameHint =
    file.oldPath && file.kind === "renamed"
      ? `renamed from ${file.oldPath}`
      : "";

  return (
    <div
      className={`file-row${selected ? " selected" : ""}`}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={`${file.path}, ${file.kind}`}
      onClick={() => onSelect(file)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(file);
        }
      }}
      title={renameHint || file.path}
    >
      <span className={badgeClass(file.kind)} aria-hidden="true">
        {badgeFor(file.kind)}
      </span>
      <span className="file-meta">
        <span className="file-name">{name}</span>
        {dir && <span className="file-dir">{dir}</span>}
        {renameHint && <span className="file-dir">{renameHint}</span>}
      </span>
      <button
        className="row-action"
        aria-label={toggleLabel}
        title={toggleLabel}
        disabled={busy}
        onClick={(e) => {
          e.stopPropagation();
          onToggle(file);
        }}
      >
        {isStaged ? <MinusIcon /> : <PlusIcon />}
      </button>
    </div>
  );
}
