import { CloneIcon, FolderIcon, LogoIcon } from "./Icons";

export function Welcome({ onOpen, onClone }: { onOpen: () => void; onClone: () => void }) {
  return (
    <div className="welcome">
      <div className="welcome-inner">
        <span className="welcome-mark" aria-hidden="true">
          <LogoIcon width={48} height={48} />
        </span>
        <h1>Open a repository to get started</h1>
        <div className="welcome-actions">
          <button className="btn primary" onClick={onOpen} aria-label="Open Repository">
            <FolderIcon />
            <span>Open Repository</span>
          </button>
          <button className="btn" onClick={onClone} aria-label="Clone Repository">
            <CloneIcon />
            <span>Clone Repository</span>
          </button>
        </div>
      </div>
    </div>
  );
}
