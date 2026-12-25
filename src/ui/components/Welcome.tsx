import { CloneIcon, LogoIcon, OpenIcon } from "./Icons";

const loop = [
  {
    title: "Read the diff",
    detail: "Review staged and unstaged edits line by line.",
  },
  {
    title: "Shape the commit",
    detail: "Stage just what belongs, then write the message.",
  },
  {
    title: "Sync with care",
    detail: "Fetch, fast-forward pull, and push only when allowed.",
  },
  {
    title: "Change repositories",
    detail: "Open a local folder or clone a remote into place.",
  },
];

export function Welcome({
  onOpen,
  onClone,
}: {
  onOpen: () => void;
  onClone: () => void;
}) {
  return (
    <div className="welcome">
      <div className="welcome-sheet">
        <div className="welcome-copy">
          <p className="welcome-kicker">
            <span className="welcome-mark" aria-hidden="true">
              <LogoIcon width={15} height={15} />
            </span>
            Local Git workbench
          </p>
          <h1>Your repository, kept close.</h1>
          <p className="welcome-sub">
            Open a repository to review changes, craft commits, and sync with
            your remote. Git does the work, all on your machine.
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
        </div>

        <aside
          className="welcome-ledger"
          aria-label="What this workbench handles"
        >
          <p className="ledger-label">The working loop</p>
          <ul className="capabilities">
            {loop.map((item, index) => (
              <li className="capability" key={item.title}>
                <span className="capability-no" aria-hidden="true">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <span className="capability-text">
                  <strong>{item.title}</strong>
                  <span>{item.detail}</span>
                </span>
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </div>
  );
}
