import { LogoIcon, PowerIcon } from "./Icons";

/**
 * What the page shows after the dashboard stopped the server. Nothing here
 * talks to the backend: it is gone on purpose, and the page says so instead of
 * showing failed requests.
 */
export function ServerStopped() {
  return (
    <div className="stopped" role="status">
      <div className="stopped-inner">
        <span className="stopped-mark" aria-hidden="true">
          <PowerIcon width={26} height={26} />
        </span>
        <h1>Server stopped</h1>
        <p>
          Git Client has exited and removed its lock file. This tab can be
          closed; start it again from your launcher or the desktop menu.
        </p>
        <span className="stopped-brand">
          <LogoIcon width={14} height={14} />
          Git Client
        </span>
      </div>
    </div>
  );
}
