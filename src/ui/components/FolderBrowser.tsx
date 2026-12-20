import { useEffect, useState } from "react";
import { listFs } from "../api";
import type { FsEntry } from "../../shared/types";
import { Modal } from "./Modal";

interface FolderBrowserProps {
  initialPath: string;
  onSelect: (path: string) => void;
  onClose: () => void;
}

export function FolderBrowser({ initialPath, onSelect, onClose }: FolderBrowserProps) {
  const [path, setPath] = useState(initialPath || "/");
  const [entries, setEntries] = useState<FsEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState("");

  useEffect(() => {
    let cancelled = false;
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
          <span>{path}</span>
        </div>
        {error && <div className="error-banner">{error}</div>}
        <ul className="fb-list" role="listbox" aria-label="Folders">
          <li>
            <button className="fb-row up" onClick={() => setPath(parent)} aria-label="Go up one level">
              ..
            </button>
          </li>
          {entries.map((e) => (
            <li key={e.path}>
              <button className="fb-row" onClick={() => setPath(e.path)} aria-label={`Open ${e.name}`}>
                {e.name}
              </button>
            </li>
          ))}
          {entries.length === 0 && !error && <li className="fb-empty">No subfolders.</li>}
        </ul>
        <div className="fb-manual">
          <input
            type="text"
            placeholder="Paste a path…"
            value={manual}
            aria-label="Manual path"
            onChange={(e) => setManual(e.target.value)}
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
