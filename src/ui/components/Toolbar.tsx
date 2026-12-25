import type { BranchInfo, PushInfo, PullInfo } from "../../shared/types";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BranchIcon,
  CloneIcon,
  ExternalLinkIcon,
  LogoIcon,
  OpenIcon,
  PullIcon,
  PushIcon,
  RefreshIcon,
  ServerIcon,
  SyncIcon,
} from "./Icons";

interface ToolbarProps {
  repoName: string | null;
  /** Browser URL of the opened repository's default remote. */
  remoteUrl: string | null;
  branch: BranchInfo;
  push: PushInfo;
  pull: PullInfo;
  busy: boolean;
  /** Operation-specific label shown while busy (e.g. "Cloning repository…"). */
  busyLabel?: string | null;
  canFetch: boolean;
  onRefresh: () => void;
  onFetch: () => void;
  onPull: () => void;
  onPush: () => void;
  onOpen: () => void;
  onClone: () => void;
  /** The backend has a dashboard the page may open (see /api/health). */
  serverAvailable: boolean;
  onServer: () => void;
}

function branchLabel(branch: BranchInfo): string {
  if (branch.detached) return "detached HEAD";
  if (branch.unborn) return "unborn";
  return branch.head ?? "HEAD";
}

export function Toolbar(props: ToolbarProps) {
  const { branch, push, pull, busy } = props;
  const fetchDisabled = busy || !props.canFetch;
  const pullDisabled = busy || !pull.allowed;
  const pushDisabled = busy || !push.allowed;
  const fetchTitle = !props.canFetch
    ? "No remote repository is configured."
    : busy
      ? (props.busyLabel ?? "Working…")
      : "Fetch (update remote-tracking refs)";

  return (
    <header className="toolbar">
      <div className="toolbar-left">
        {props.remoteUrl ? (
          <a
            className="brand"
            href={props.remoteUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open upstream repository (opens in a new tab)"
            title="Open upstream repository"
          >
            <LogoIcon width={16} height={16} />
          </a>
        ) : (
          <span className="brand" aria-hidden="true">
            <LogoIcon width={16} height={16} />
          </span>
        )}
        <span className="app-name">Git Client</span>
        {props.repoName && (
          <>
            <span className="sep" aria-hidden="true">
              /
            </span>
            <span className="repo-name" title={props.repoName}>
              {props.repoName}
            </span>
            {props.remoteUrl && (
              <a
                className="repo-link"
                href={props.remoteUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Open repository upstream (opens in a new tab)"
                title="Open repository upstream"
              >
                <ExternalLinkIcon width={14} height={14} />
              </a>
            )}
          </>
        )}
        {props.repoName && (
          <span className="branch-pill" title={branchLabel(branch)}>
            <BranchIcon width={13} height={13} />
            <span className="b-name">{branchLabel(branch)}</span>
            {(branch.ahead || branch.behind) && (
              <span
                className="ab"
                aria-label={`${branch.ahead ?? 0} ahead, ${branch.behind ?? 0} behind`}
              >
                {branch.ahead ? (
                  <span className="up">
                    <ArrowUpIcon width={11} height={11} />
                    {branch.ahead}
                  </span>
                ) : null}
                {branch.behind ? (
                  <span className="down">
                    <ArrowDownIcon width={11} height={11} />
                    {branch.behind}
                  </span>
                ) : null}
              </span>
            )}
          </span>
        )}
      </div>

      <div className="toolbar-actions">
        <button
          className="icon-btn"
          onClick={props.onOpen}
          disabled={busy}
          aria-label="Open Repository"
          title="Open Repository"
        >
          <OpenIcon />
          <span>Open</span>
        </button>
        <button
          className="icon-btn"
          onClick={props.onClone}
          disabled={busy}
          aria-label="Clone Repository"
          title="Clone Repository"
        >
          <CloneIcon />
          <span>Clone</span>
        </button>

        <span className="toolbar-divider" aria-hidden="true" />

        {busy && (
          <span className="busy-label" role="status" aria-live="polite">
            <span className="spinner" aria-hidden="true" />
            {props.busyLabel ?? "Working…"}
          </span>
        )}

        <button
          className="icon-btn icon-only"
          onClick={props.onRefresh}
          disabled={busy}
          aria-label="Refresh"
          title={busy ? (props.busyLabel ?? "Working…") : "Refresh"}
        >
          <RefreshIcon className={busy ? "spin-slow" : undefined} />
        </button>
        <button
          className="icon-btn"
          onClick={props.onFetch}
          disabled={fetchDisabled}
          aria-label="Fetch"
          title={fetchTitle}
        >
          <SyncIcon />
          <span>Fetch</span>
        </button>
        <button
          className="icon-btn"
          onClick={props.onPull}
          disabled={pullDisabled}
          aria-label="Pull"
          title={
            pullDisabled
              ? (pull.reason ?? "Pull unavailable")
              : "Pull (fast-forward only)"
          }
        >
          <PullIcon />
          <span>Pull</span>
        </button>
        <button
          className="icon-btn primary"
          onClick={props.onPush}
          disabled={pushDisabled}
          aria-label="Push"
          title={pushDisabled ? (push.reason ?? "Push unavailable") : "Push"}
        >
          <PushIcon />
          <span>Push</span>
        </button>

        {props.serverAvailable && (
          <>
            <span className="toolbar-divider" aria-hidden="true" />
            <button
              className="icon-btn"
              onClick={props.onServer}
              aria-label="Server"
              title="Server: status, limits, and stopping it"
            >
              <ServerIcon />
              <span>Server</span>
            </button>
          </>
        )}
      </div>
    </header>
  );
}
