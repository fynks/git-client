import { useEffect, useState } from "preact/hooks";
import { listFs } from "../api";
import type { FsEntry } from "../../shared/types";
import { FolderIcon, WarningIcon } from "./Icons";
import { Modal } from "./Modal";

interface FolderBrowserProps {
  initialPath: string;
  onSelect: (path: string) => void;
  onClose: () => void;
}

export function FolderBrowser({
  initialPath,
  onSelect,
  onClose,
}: FolderBrowserProps) {
  const [path, setPath] = useState(initialPath || "/");
  const [entries, setEntries] = useState<FsEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    listFs(path)
      .then((res) => {
        if (cancelled) return;
        setEntries(res.entries);
        setError(null);
      })
      .catch((e) => {
        if (cancelled) return;
        setError(e.message);
        setEntries([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [path]);

  const parent = path.includes("/") ? path.replace(/\/[^/]*$/, "") || "/" : "/";

  return (
    <Modal title="Choose a folder" onClose={onClose}>
      <div className="folder-browser">
        <div className="fb-path" title={path}>
          <FolderIcon width={14} height={14} />
          <span>{path}</span>
        </div>
        {error && (
          <div className="error-banner" role="alert">
            <WarningIcon width={16} height={16} />
            <span>{error}</span>
          </div>
        )}
        <ul className="fb-list" role="listbox" aria-label="Folders">
          <li>
            <button
              className="fb-row up"
              onClick={() => setPath(parent)}
              aria-label="Go up one level"
            >
              <FolderIcon className="fb-icon" width={15} height={15} />
              <span>..</span>
            </button>
          </li>
          {loading && (
            <li className="fb-empty" role="status">
              Reading folder…
            </li>
          )}
          {!loading &&
            entries.map((e) => (
              <li key={e.path}>
                <button
                  className="fb-row"
                  onClick={() => setPath(e.path)}
                  aria-label={`Open ${e.name}`}
                >
                  <FolderIcon className="fb-icon" width={15} height={15} />
                  <span>{e.name}</span>
                </button>
              </li>
            ))}
          {!loading && entries.length === 0 && !error && (
            <li className="fb-empty">No subfolders.</li>
          )}
        </ul>
        <div className="fb-manual">
          <label className="fb-manual-label" htmlFor="manual-path">
            Or enter a path
          </label>
          <input
            id="manual-path"
            type="text"
            placeholder="Paste a path… (Enter to select)"
            value={manual}
            aria-label="Manual path"
            onInput={(e) => setManual(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onSelect(manual.trim() || path);
              }
            }}
          />
        </div>
        <div className="fb-actions">
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn primary"
            onClick={() => onSelect(manual.trim() || path)}
          >
            Select
          </button>
        </div>
      </div>
    </Modal>
  );
}
