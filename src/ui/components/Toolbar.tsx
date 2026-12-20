import type { BranchInfo, PushInfo, PullInfo } from "../../shared/types";
import {
  BranchIcon,
  CloneIcon,
  LogoIcon,
  OpenIcon,
  PullIcon,
  PushIcon,
  RefreshIcon,
} from "./Icons";

interface ToolbarProps {
  repoName: string | null;
  branch: BranchInfo;
  push: PushInfo;
  pull: PullInfo;
  busy: boolean;
  onRefresh: () => void;
  onPull: () => void;
  onPush: () => void;
  onOpen: () => void;
  onClone: () => void;
}

function branchLabel(branch: BranchInfo): string {
  if (branch.unborn) return "unborn";
  if (branch.detached) return "detached";
  return branch.head ?? "—";
}

function aheadBehind(branch: BranchInfo): string {
  const parts: string[] = [];
  if (branch.ahead) parts.push(`↑${branch.ahead}`);
  if (branch.behind) parts.push(`↓${branch.behind}`);
  return parts.join(" ");
}

export function Toolbar(props: ToolbarProps) {
  const { branch, push, pull, busy } = props;
  const pullDisabled = busy || !pull.allowed;
  const pushDisabled = busy || !push.allowed;

  return (
    <header className="toolbar">
      <div className="toolbar-left">
        <span className="app-mark" aria-hidden="true">
          <LogoIcon />
        </span>
        <span className="app-name">Git Client</span>
        {props.repoName && (
          <>
            <span className="sep" aria-hidden="true">·</span>
            <span className="repo-name" title={props.repoName}>
              {props.repoName}
            </span>
          </>
        )}
        <span className="branch-pill" title={branchLabel(branch)}>
          <BranchIcon width={13} height={13} />
          <span>{branchLabel(branch)}</span>
          {aheadBehind(branch) && <span className="ab">{aheadBehind(branch)}</span>}
        </span>
      </div>

      <div className="toolbar-actions">
        <button
          className="icon-btn text"
          onClick={props.onRefresh}
          disabled={busy}
          aria-label="Refresh"
          title={busy ? "Working…" : "Refresh"}
        >
          <RefreshIcon />
          <span>Refresh</span>
        </button>
        <button
          className="icon-btn text"
          onClick={props.onPull}
          disabled={pullDisabled}
          aria-label="Pull"
          title={pullDisabled ? pull.reason ?? "Pull unavailable" : "Pull (fast-forward only)"}
        >
          <PullIcon />
          <span>Pull</span>
        </button>
        <button
          className="icon-btn text primary"
          onClick={props.onPush}
          disabled={pushDisabled}
          aria-label="Push"
          title={pushDisabled ? push.reason ?? "Push unavailable" : "Push"}
        >
          <PushIcon />
          <span>Push</span>
        </button>
        <button
          className="icon-btn text"
          onClick={props.onOpen}
          disabled={busy}
          aria-label="Open Repository"
          title="Open Repository"
        >
          <OpenIcon />
          <span>Open</span>
        </button>
        <button
          className="icon-btn text"
          onClick={props.onClone}
          disabled={busy}
          aria-label="Clone Repository"
          title="Clone Repository"
        >
          <CloneIcon />
          <span>Clone</span>
        </button>
      </div>
    </header>
  );
}
