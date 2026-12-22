import {
  BranchIcon,
  CloneIcon,
  CommitIcon,
  DiffIcon,
  LogoIcon,
  OpenIcon,
  SyncAltIcon,
} from "./Icons";

export function Welcome({
  onOpen,
  onClone,
}: {
  onOpen: () => void;
  onClone: () => void;
}) {
  return (
    <div className="welcome">
      <div className="welcome-inner">
        <span className="brand-tile" aria-hidden="true">
          <LogoIcon width={32} height={32} />
        </span>
        <h1>Git Client</h1>
        <p className="welcome-sub">
          A fast, local Git GUI. Open a repository to review changes, craft
          commits, and sync with your remote — all from your machine.
        </p>
        <div className="welcome-actions">
          <button
            className="btn primary"
            onClick={onOpen}
            aria-label="Open Repository"
          >
            <OpenIcon />
            <span>Open Repository</span>
          </button>
          <button
            className="btn"
            onClick={onClone}
            aria-label="Clone Repository"
          >
            <CloneIcon />
            <span>Clone Repository</span>
          </button>
        </div>
        <div className="capabilities">
          <span className="capability">
            <DiffIcon width={15} height={15} />
            Review diffs
          </span>
          <span className="capability">
            <CommitIcon width={15} height={15} />
            Stage &amp; commit
          </span>
          <span className="capability">
            <SyncAltIcon width={15} height={15} />
            Pull / push, guarded
          </span>
          <span className="capability">
            <BranchIcon width={15} height={15} />
            Branch aware
          </span>
        </div>
      </div>
    </div>
  );
}
