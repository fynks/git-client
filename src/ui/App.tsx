import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { DiffResult, FileChange, RepoStatus } from "../shared/types";
import {
  announceTab,
  clone as apiClone,
  commit as apiCommit,
  fetchRemote as apiFetch,
  getDiff,
  getHealth,
  getStatus,
  openRepo as apiOpenRepo,
  pull as apiPull,
  push as apiPush,
  sendBye,
  stageAll,
  stageFile,
  type Health,
  unstageAll,
  unstageFile,
} from "./api";
import { Toolbar } from "./components/Toolbar";
import { Welcome } from "./components/Welcome";
import { ChangesPanel } from "./components/ChangesPanel";
import { DiffViewer } from "./components/DiffViewer";
import { CommitArea } from "./components/CommitArea";
import { Toast, type ToastData } from "./components/Toast";
import { FolderBrowser } from "./components/FolderBrowser";
import { CloneModal } from "./components/CloneModal";
import { ServerPanel } from "./components/ServerPanel";
import { ServerStopped } from "./components/ServerStopped";
import { WarningIcon } from "./components/Icons";

function basename(p: string): string {
  const idx = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return idx === -1 ? p : p.slice(idx + 1);
}

function dirname(p: string): string {
  return p.replace(/\/[^/]*$/, "") || "/";
}

function resolveSelected(
  files: FileChange[],
  path: string | null,
  preferStaged: boolean,
): FileChange | null {
  if (!path) return null;
  const matches = files.filter((f) => f.path === path);
  if (matches.length === 0) return null;
  const staged = matches.find((f) => f.section === "staged");
  const unstaged = matches.find((f) => f.section === "unstaged");
  if (preferStaged) return staged ?? unstaged ?? null;
  return unstaged ?? staged ?? null;
}

export function App() {
  const [status, setStatus] = useState<RepoStatus | null>(null);
  const [selected, setSelected] = useState<FileChange | null>(null);
  const [diff, setDiff] = useState<DiffResult | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  /** Operation-specific label while an operation runs (null = idle). */
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastData | null>(null);
  const [showClone, setShowClone] = useState(false);
  const [showOpenBrowser, setShowOpenBrowser] = useState(false);
  const [openParent, setOpenParent] = useState("");
  /** True once the first status request settled (success or failure). */
  const [booted, setBooted] = useState(false);
  /** What the backend says it can do; null until /api/health answers. */
  const [health, setHealth] = useState<Health | null>(null);
  const [showServer, setShowServer] = useState(false);
  /** The dashboard stopped this server: nothing on the page works any more. */
  const [serverStopped, setServerStopped] = useState(false);

  const diffSeq = useRef(0);

  const showToast = useCallback((kind: ToastData["kind"], message: string) => {
    setToast({ kind, message, id: Date.now() });
  }, []);

  /** Apply a fresh status; returns the selection resolved against it (or null).
   *  When the selection disappears, the visible diff is dropped and the diff
   *  sequence is bumped so an outstanding request cannot repopulate it. */
  const applyStatus = useCallback(
    (next: RepoStatus, prevSelected: FileChange | null): FileChange | null => {
      setStatus(next);
      if (!next.open) {
        setSelected(null);
        setDiff(null);
        diffSeq.current++;
        return null;
      }
      const keep = resolveSelected(
        next.files,
        prevSelected?.path ?? null,
        prevSelected?.section === "staged",
      );
      setSelected(keep);
      if (!keep) {
        setDiff(null);
        diffSeq.current++;
      }
      return keep;
    },
    [],
  );

  const loadDiff = useCallback(
    (file: FileChange | null) => {
      if (!file) {
        diffSeq.current++; // invalidate in-flight requests
        setDiff(null);
        setDiffLoading(false);
        return;
      }
      const seq = ++diffSeq.current;
      setDiffLoading(true);
      getDiff(file.path, file.section === "staged", file.kind)
        .then((d) => {
          if (seq !== diffSeq.current) return; // stale
          setDiff(d);
        })
        .catch((e) => {
          if (seq !== diffSeq.current) return;
          showToast("error", e.message ?? "Could not load diff.");
        })
        .finally(() => {
          if (seq === diffSeq.current) setDiffLoading(false);
        });
    },
    [showToast],
  );

  const refresh = useCallback(async () => {
    try {
      const next = await getStatus();
      const keep = applyStatus(next, selected);
      if (next.open && selected) loadDiff(keep);
    } catch (e) {
      showToast("error", (e as Error).message ?? "Could not refresh status.");
    }
  }, [applyStatus, selected, loadDiff, showToast]);

  // Always call the latest refresh/busy values from event handlers.
  const refreshRef = useRef(refresh);
  const busyRef = useRef(busy);
  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);
  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  useEffect(() => {
    refresh().finally(() => setBooted(true));
    // Intentionally keyed on the repository id only.
  }, []);

  /** Tell a backend that supports it that this tab is open, and say goodbye
   *  when the page goes away, so it can exit instead of lingering in the
   *  background (ScriptC port: src/server/lifecycle.ts). A backend that does
   *  not advertise the feature is never contacted, so both versions share
   *  this file unchanged. One request each way per page load, no heartbeats. */
  useEffect(() => {
    const client = crypto.randomUUID();
    let leave: (() => void) | null = null;
    let live = true;
    getHealth()
      .then((answer) => {
        if (!live) return;
        setHealth(answer);
        if (!answer.features?.includes("exit-on-close")) return;
        void announceTab(client).catch(() => {});
        leave = () => sendBye(client);
        window.addEventListener("pagehide", leave);
      })
      .catch(() => {
        /* an older backend without /api/health details */
      });
    return () => {
      live = false;
      if (leave) window.removeEventListener("pagehide", leave);
    };
  }, []);

  /** Re-read the status when the window regains focus, so changes made
   *  outside the app (a terminal commit, an editor save) appear without a
   *  manual refresh. Skipped while an operation runs and rate-limited, since
   *  `focus` and `visibilitychange` often fire together. */
  useEffect(() => {
    if (!status?.open) return;
    let last = 0;
    const maybeRefresh = () => {
      if (busyRef.current) return;
      const now = Date.now();
      if (now - last < 1000) return;
      last = now;
      void refreshRef.current();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") maybeRefresh();
    };
    window.addEventListener("focus", maybeRefresh);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", maybeRefresh);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [status?.open]);

  const runOp = useCallback(
    async (
      fn: () => Promise<RepoStatus>,
      opLabel: string,
      successMsg?: string,
      forceDiff = false,
    ) => {
      setBusy(opLabel);
      try {
        const previous = selected;
        const next = await fn();
        // Resolve the selection against the NEW status. Reload its diff only
        // when it actually changed (or a commit moved the base): staging other
        // files should not re-fetch a possibly large selected diff.
        const keep = applyStatus(next, previous);
        if (next.open && (forceDiff || keep?.id !== previous?.id))
          loadDiff(keep);
        if (successMsg) showToast("success", successMsg);
      } catch (e) {
        showToast("error", (e as Error).message ?? "Operation failed.");
      } finally {
        setBusy(null);
      }
    },
    [applyStatus, selected, loadDiff, showToast],
  );

  const onSelectFile = useCallback(
    (file: FileChange) => {
      setSelected(file);
      loadDiff(file);
    },
    [loadDiff],
  );

  const onToggle = useCallback(
    (file: FileChange) => {
      if (busy) return;
      if (file.section === "staged") {
        runOp(
          () => unstageFile(file.path, file.oldPath),
          "Unstaging…",
          `Unstaged ${file.path}`,
        );
      } else {
        runOp(
          () => stageFile(file.path, file.oldPath),
          "Staging…",
          `Staged ${file.path}`,
        );
      }
    },
    [busy, runOp],
  );

  const onStageAll = useCallback(() => {
    if (busy) return;
    runOp(() => stageAll(), "Staging all changes…", "Staged all changes.");
  }, [busy, runOp]);

  const onUnstageAll = useCallback(() => {
    if (busy) return;
    runOp(
      () => unstageAll(),
      "Unstaging all changes…",
      "Unstaged all changes.",
    );
  }, [busy, runOp]);

  const onCommit = useCallback(
    (message: string) => {
      if (busy) return;
      runOp(
        () => apiCommit(message),
        "Committing changes…",
        "Committed.",
        true,
      );
    },
    [busy, runOp],
  );

  const onPull = useCallback(() => {
    if (busy) return;
    runOp(() => apiPull(), "Pulling changes…", "Pulled.");
  }, [busy, runOp]);

  const onPush = useCallback(() => {
    if (busy) return;
    runOp(() => apiPush(), "Pushing commits…", "Pushed.");
  }, [busy, runOp]);

  const onFetch = useCallback(() => {
    if (busy) return;
    runOp(() => apiFetch(), "Fetching changes…", "Fetched.");
  }, [busy, runOp]);

  const onOpenPicked = useCallback(
    (path: string) => {
      setShowOpenBrowser(false);
      runOp(() => apiOpenRepo(path), "Opening repository…");
    },
    [runOp],
  );

  const onClone = useCallback(
    (url: string, destination: string) => {
      setShowClone(false);
      runOp(
        () => apiClone(url, destination),
        "Cloning repository…",
        "Repository cloned.",
      );
    },
    [runOp],
  );

  const copyPath = useCallback(
    (path: string) => {
      navigator.clipboard
        .writeText(path)
        .then(() => showToast("success", "Path copied."))
        .catch(() => showToast("error", "Could not copy the path."));
    },
    [showToast],
  );

  /** `r` refreshes, as in every other Git GUI, unless a field or dialog has
   *  the focus. No modifier keys, so it stays out of the browser's way. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "r" || e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.querySelector(".modal-backdrop")) return;
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (target?.isContentEditable) return;
      e.preventDefault();
      if (!busyRef.current) void refreshRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const serverAvailable = health?.features?.includes("server-info") ?? false;
  const repoName = status?.repoPath ? basename(status.repoPath) : null;
  const openParentDir = status?.repoPath ?? status?.home ?? "";

  // The tab title is always "Git Client" (index.html); it never names the
  // open repository, so a tab stays recognisable in any tab bar.

  if (serverStopped) return <ServerStopped />;

  return (
    <div className="app">
      <Toolbar
        repoName={repoName}
        branch={
          status?.branch ?? { head: null, unborn: false, detached: false }
        }
        push={status?.push ?? { allowed: false }}
        pull={status?.pull ?? { allowed: false }}
        busy={busy !== null}
        busyLabel={busy}
        canFetch={(status?.remotes.length ?? 0) > 0}
        onRefresh={refresh}
        onFetch={onFetch}
        onPull={onPull}
        onPush={onPush}
        onOpen={() => {
          setOpenParent(openParentDir);
          setShowOpenBrowser(true);
        }}
        onClone={() => setShowClone(true)}
        serverAvailable={serverAvailable}
        onServer={() => setShowServer(true)}
      />

      {status && !status.open && status.error && (
        <div className="error-banner" role="alert">
          <WarningIcon width={16} height={16} />
          <span>{status.error}</span>
        </div>
      )}

      {status?.open ? (
        <main className="workspace">
          <ChangesPanel
            files={status.files}
            selectedId={selected?.id ?? null}
            busy={busy !== null}
            onSelect={onSelectFile}
            onToggle={onToggle}
            onStageAll={onStageAll}
            onUnstageAll={onUnstageAll}
          />
          <DiffViewer
            diff={diff}
            selected={selected}
            loading={diffLoading}
            fileCount={status.files.length}
            onCopyPath={copyPath}
          />
          <CommitArea
            stagedCount={status.stagedCount}
            branch={status.branch}
            busy={busy !== null}
            onCommit={onCommit}
          />
        </main>
      ) : booted ? (
        !status?.error && (
          <Welcome
            onOpen={() => {
              setOpenParent(openParentDir);
              setShowOpenBrowser(true);
            }}
            onClone={() => setShowClone(true)}
          />
        )
      ) : (
        <div
          className="boot-splash"
          role="status"
          aria-label="Loading repository status"
        >
          <span className="spinner" aria-hidden="true" />
        </div>
      )}

      {showOpenBrowser && (
        <FolderBrowser
          initialPath={openParent}
          onClose={() => setShowOpenBrowser(false)}
          onSelect={onOpenPicked}
        />
      )}
      {showClone && (
        <CloneModal
          // Next to the open repository, not inside it.
          initialParent={
            status?.repoPath ? dirname(status.repoPath) : openParentDir
          }
          onClose={() => setShowClone(false)}
          onClone={onClone}
        />
      )}

      {showServer && (
        <ServerPanel
          origin={window.location.origin}
          onClose={() => setShowServer(false)}
          onStopped={() => {
            setShowServer(false);
            setServerStopped(true);
          }}
        />
      )}

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
