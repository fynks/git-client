import { useEffect, useState } from "preact/hooks";
import { Modal } from "./Modal";
import { FolderBrowser } from "./FolderBrowser";

function repoNameFromUrl(url: string): string {
  const cleaned = url.replace(/\.git$/, "").replace(/\/$/, "");
  const last = cleaned.split(/[/:]/).pop() ?? "repository";
  return last || "repository";
}

interface CloneModalProps {
  initialParent: string;
  onClone: (url: string, destination: string) => void;
  onClose: () => void;
}

export function CloneModal({
  initialParent,
  onClone,
  onClose,
}: CloneModalProps) {
  const [url, setUrl] = useState("");
  const [parent, setParent] = useState(initialParent || "/");
  const [destination, setDestination] = useState("");
  const [browsing, setBrowsing] = useState(false);

  useEffect(() => {
    if (url.trim())
      setDestination(
        `${parent.replace(/\/$/, "")}/${repoNameFromUrl(url.trim())}`,
      );
    else setDestination(parent);
  }, [url, parent]);

  return (
    <>
      <Modal title="Clone repository" onClose={onClose}>
        <div className="form">
          <label className="field">
            <span>Repository URL</span>
            <input
              type="text"
              placeholder="https://github.com/user/repo.git"
              value={url}
              autoFocus
              aria-label="Repository URL"
              onInput={(e) => setUrl(e.currentTarget.value)}
            />
          </label>
          <label className="field">
            <span>Destination</span>
            <div className="field-row">
              <input
                type="text"
                className="mono"
                value={destination}
                aria-label="Destination directory"
                onInput={(e) => setDestination(e.currentTarget.value)}
              />
              <button
                className="btn"
                type="button"
                onClick={() => setBrowsing(true)}
              >
                Browse
              </button>
            </div>
          </label>
          <div className="form-actions">
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button
              className="btn primary"
              disabled={!url.trim() || !destination.trim()}
              onClick={() => onClone(url.trim(), destination.trim())}
            >
              Clone
            </button>
          </div>
        </div>
      </Modal>
      {browsing && (
        <FolderBrowser
          initialPath={parent}
          onClose={() => setBrowsing(false)}
          onSelect={(p) => {
            setParent(p);
            setBrowsing(false);
          }}
        />
      )}
    </>
  );
}
