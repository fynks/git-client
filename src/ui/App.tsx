import { useCallback, useEffect, useRef, useState } from "react";
import type { DiffResult, FileChange, RepoStatus } from "../shared/types";
import {
  clone as apiClone,
  commit as apiCommit,
  getDiff,
  getStatus,
  openRepo as apiOpenRepo,
  pull as apiPull,
  push as apiPush,
  stageFile,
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
import { WarningIcon } from "./components/Icons";

function basename(p: string): string {
  const idx = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return idx === -1 ? p : p.slice(idx + 1);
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
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<ToastData | null>(null);
  const [showClone, setShowClone] = useState(false);
  const [showOpenBrowser, setShowOpenBrowser] = useState(false);
  const [openParent, setOpenParent] = useState("");

  const diffSeq = useRef(0);
  const home = typeof process !== "undefined" ? (process.env.HOME ?? "") : "";

  const showToast = useCallback((kind: ToastData["kind"], message: string) => {
    setToast({ kind, message, id: Date.now() });
  }, []);

  const applyStatus = useCallback(
    (next: RepoStatus, prevSelected: FileChange | null) => {
      setStatus(next);
      if (!next.open) {
        setSelected(null);
        setDiff(null);
        return;
      }
      const keep = resolveSelected(
        next.files,
        prevSelected?.path ?? null,
        prevSelected?.section === "staged",
      );
      if (keep) setSelected(keep);
      else setSelected(null);
    },
    [],
  );

  const loadDiff = useCallback(
    (file: FileChange | null) => {
      if (!file) {
        setDiff(null);
        return;
      }
      const seq = ++diffSeq.current;
      setDiffLoading(true);
      getDiff(file.path, file.section === "staged")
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
      applyStatus(next, selected);
      if (next.open && selected)
        loadDiff(
          resolveSelected(
            next.files,
            selected.path,
            selected.section === "staged",
          ),
        );
    } catch (e) {
      showToast("error", (e as Error).message ?? "Could not refresh status.");
    }
  }, [applyStatus, selected, loadDiff, showToast]);

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runOp = useCallback(
    async (fn: () => Promise<RepoStatus>, successMsg?: string) => {
      setBusy(true);
      try {
        const next = await fn();
        applyStatus(next, selected);
        if (successMsg) showToast("success", successMsg);
      } catch (e) {
        showToast("error", (e as Error).message ?? "Operation failed.");
      } finally {
        setBusy(false);
      }
    },
    [applyStatus, selected, showToast],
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
          `Unstaged ${file.path}`,
        );
      } else {
        runOp(() => stageFile(file.path, file.oldPath), `Staged ${file.path}`);
      }
    },
    [busy, runOp],
  );

  const onCommit = useCallback(
    (message: string) => {
      if (busy) return;
      runOp(() => apiCommit(message), "Committed.");
    },
    [busy, runOp],
  );

  const onPull = useCallback(() => {
    if (busy) return;
    runOp(() => apiPull(), "Pulled.");
  }, [busy, runOp]);

  const onPush = useCallback(() => {
    if (busy) return;
    runOp(() => apiPush(), "Pushed.");
  }, [busy, runOp]);

  const onOpenPicked = useCallback(
    (path: string) => {
      setShowOpenBrowser(false);
      runOp(() => apiOpenRepo(path));
    },
    [runOp],
  );

  const onClone = useCallback(
    (url: string, destination: string) => {
      setShowClone(false);
      runOp(() => apiClone(url, destination), "Repository cloned.");
    },
    [runOp],
  );

  const repoName = status?.repoPath ? basename(status.repoPath) : null;
  const openParentDir = status?.repoPath ?? home ?? "";

  return (
    <div className="app">
      <Toolbar
        repoName={repoName}
        branch={
          status?.branch ?? { head: null, unborn: false, detached: false }
        }
        push={status?.push ?? { allowed: false }}
        pull={status?.pull ?? { allowed: false }}
        busy={busy}
        onRefresh={refresh}
        onPull={onPull}
        onPush={onPush}
        onOpen={() => {
          setOpenParent(openParentDir);
          setShowOpenBrowser(true);
        }}
        onClone={() => setShowClone(true)}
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
            busy={busy}
            onSelect={onSelectFile}
            onToggle={onToggle}
          />
          <DiffViewer
            diff={diff}
            selected={selected}
            loading={diffLoading}
            fileCount={status.files.length}
          />
          <CommitArea
            stagedCount={status.stagedCount}
            branch={status.branch}
            busy={busy}
            onCommit={onCommit}
          />
        </main>
      ) : (
        !status?.error && (
          <Welcome
            onOpen={() => {
              setOpenParent(openParentDir);
              setShowOpenBrowser(true);
            }}
            onClone={() => setShowClone(true)}
          />
        )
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
          initialParent={openParentDir}
          onClose={() => setShowClone(false)}
          onClone={onClone}
        />
      )}

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
