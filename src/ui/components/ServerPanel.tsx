import { useCallback, useEffect, useState } from "react";
import { getServerInfo, shutdownServer, type ServerInfo } from "../api";
import { Modal } from "./Modal";
import { CopyPathIcon, PowerIcon, ServerIcon } from "./Icons";

/** "5 s", "1.5 s", "250 ms" — a quiet way to show a millisecond budget. */
function duration(ms: number): string {
  if (ms >= 1000) return `${Number((ms / 1000).toFixed(ms % 1000 ? 1 : 0))} s`;
  return `${ms} ms`;
}

/** Bytes as a short unit, e.g. "1.0 MiB". */
function bytes(value: number): string {
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
  if (value >= 1024) return `${Math.round(value / 1024)} KiB`;
  return `${value} B`;
}

/** Uptime as "2 h 14 min", "14 min", "8 s". */
function uptime(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** A copy button that says it worked, without a toast that covers the panel. */
function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = useCallback(() => {
    navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      })
      .catch(() => {});
  }, [text]);
  return (
    <button
      type="button"
      className="ghost-btn"
      onClick={copy}
      aria-label={`Copy ${label}`}
      title={`Copy ${label}`}
    >
      <CopyPathIcon width={13} height={13} />
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="kv-row">
      <span className="kv-key">{label}</span>
      <span className="kv-value">{children}</span>
    </div>
  );
}

/**
 * The dashboard: what the server is, what it is using, and the one control
 * that stops it. A backend that does not advertise `server-info` never shows
 * the button that opens this, so the shared UI stays safe for both.
 */
export function ServerPanel({
  origin,
  onClose,
  onStopped,
}: {
  origin: string;
  onClose: () => void;
  onStopped: () => void;
}) {
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [stopping, setStopping] = useState(false);

  useEffect(() => {
    let live = true;
    getServerInfo()
      .then((next) => {
        if (live) setInfo(next);
      })
      .catch((e: Error) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, []);

  const stop = useCallback(async () => {
    setStopping(true);
    try {
      await shutdownServer();
      onStopped();
    } catch (e) {
      setStopping(false);
      setConfirming(false);
      // A refused or already-gone server is worth saying out loud.
      setError((e as Error).message);
    }
  }, [onStopped]);

  return (
    <Modal title="Server" onClose={onClose}>
      <div className="server-panel">
        <div className="server-head">
          <span className="status-dot running" aria-hidden="true" />
          <div className="server-head-text">
            <strong>{info?.name ?? "Git Client"}</strong>
            <span className="server-sub">
              {stopping
                ? "Stopping…"
                : error
                  ? error
                  : info
                    ? "Running"
                    : "Reading…"}
            </span>
          </div>
        </div>

        <div className="server-card">
          <Row label="Address">
            <span className="mono" title={origin}>
              {origin}
            </span>
            <CopyButton text={origin} label="address" />
          </Row>
          {info && (
            <>
              <Row label="Version">
                <span className="mono">{info.version}</span>
                <span className="muted nowrap">pid {info.pid}</span>
              </Row>
              <Row label="Uptime">
                <span className="mono">{uptime(info.uptimeSeconds)}</span>
                <span className="muted nowrap">
                  {info.memoryKiB >= 1024
                    ? `${(info.memoryKiB / 1024).toFixed(1)} MiB resident`
                    : `${info.memoryKiB} KiB resident`}
                </span>
              </Row>
              <Row label="Tabs">
                <span className="mono">
                  {info.tabs} {info.tabs === 1 ? "tab" : "tabs"}
                </span>
                <span className="muted">
                  {info.host.features.includes("exit-on-close")
                    ? info.tabs === 1
                      ? "the server leaves when it closes"
                      : "the server leaves when the last one closes"
                    : "the server keeps running"}
                </span>
              </Row>
              <Row label="Repository">
                {info.repoPath ? (
                  <>
                    <span className="mono ellipsis" title={info.repoPath}>
                      {info.repoPath}
                    </span>
                    <CopyButton text={info.repoPath} label="repository path" />
                  </>
                ) : (
                  <span className="muted">none open</span>
                )}
              </Row>
            </>
          )}
        </div>

        {info && (
          <div className="server-card">
            <Row label="Requests">
              <span className="muted">
                bodies to {bytes(info.limits.maxBodyBytes)}, up to{" "}
                {info.limits.maxHeaders} headers,{" "}
                {duration(info.limits.headersTimeoutMs)} to send the head,{" "}
                {duration(info.limits.requestTimeoutMs)} per request
              </span>
            </Row>
            <Row label="Connections">
              <span className="muted">
                idle kept-alive closed after {duration(info.limits.keepAliveMs)}
              </span>
            </Row>
            <Row label="Bound to">
              <span className="mono">
                {info.host.localOnly
                  ? "127.0.0.1 (this machine only)"
                  : "all addresses"}
              </span>
            </Row>
          </div>
        )}

        <div className="server-actions">
          {confirming ? (
            <>
              <span className="server-confirm" role="alert">
                Stop the server? The page stops working.
              </span>
              <button
                type="button"
                className="btn"
                onClick={() => setConfirming(false)}
                disabled={stopping}
              >
                Keep running
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={stop}
                disabled={stopping}
              >
                <PowerIcon width={14} height={14} />
                {stopping ? "Stopping…" : "Stop server"}
              </button>
            </>
          ) : (
            <>
              <span className="server-hint">
                <ServerIcon width={14} height={14} />
                Stopping ends this program cleanly and removes its lock file.
              </span>
              <button
                type="button"
                className="btn"
                onClick={onClose}
                disabled={stopping}
              >
                Close
              </button>
              <button
                type="button"
                className="btn danger-ghost"
                onClick={() => setConfirming(true)}
                disabled={stopping}
              >
                <PowerIcon width={14} height={14} />
                Stop server
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
