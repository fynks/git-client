// Everything in front of the user: the UI (embedded in the executable, a folder
// on disk, or the Vite dev server) and the desktop folder dialog. No routes.
import { spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { UI_ASSETS } from "../generated/ui-assets.ts";
import { text, type Headers, type Reply } from "./http.ts";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".map": "application/json",
};

/** Embedded assets live below a virtual root, so path handling and the
 *  traversal check do not care where a file comes from. */
const EMBEDDED_ROOT = "/$embedded/dist";
const STREAM_ABOVE = 1024 * 1024;

// Decoded once, on first use, then shared by every response.
let embedded: Map<string, Buffer> | null = null;

function embeddedFile(path: string): Buffer | null {
  if (!embedded) {
    embedded = new Map(
      UI_ASSETS.map((asset) => [
        `${EMBEDDED_ROOT}/${asset.path}`,
        Buffer.from(asset.data, asset.encoding),
      ]),
    );
  }
  return embedded.get(path) ?? null;
}

export const embeddedUiRoot = (): string | null =>
  UI_ASSETS.length > 0 ? EMBEDDED_ROOT : null;

/** A file below a UI root: bytes, a stream, or null when it is not there. */
function uiFile(
  path: string,
  contentType: string,
  cache: string,
): Reply | null {
  const headers: Headers = {
    "content-type": contentType,
    "cache-control": cache,
  };
  if (path.startsWith(`${EMBEDDED_ROOT}/`)) {
    const body = embeddedFile(path);
    return body ? { type: "bytes", status: 200, headers, body } : null;
  }
  // One `stat` decides existence, kind and size: a page load asks for a dozen
  // files, and `existsSync` would add a syscall each.
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return null;
    return stat.size > STREAM_ABOVE
      ? { type: "file", status: 200, headers, path, size: stat.size }
      : { type: "bytes", status: 200, headers, body: readFileSync(path) };
  } catch {
    return null;
  }
}

const hashedAsset = (path: string): boolean =>
  /\/assets\/[^/]+-[\w-]{8}\.[^/]+$/.test(path);

/** The page and its assets: from Vite in development, else from the UI root. */
export async function serveUi(
  root: string | null,
  viteUrl: string | null,
  urlPath: string,
): Promise<Reply> {
  if (viteUrl) {
    try {
      const upstream = await fetch(
        viteUrl.replace(/\/+$/, "") + (urlPath || "/"),
      );
      return {
        type: "bytes",
        status: upstream.status,
        headers: {
          "content-type": upstream.headers.get("content-type") ?? "",
          "cache-control": upstream.headers.get("cache-control") ?? "no-cache",
        },
        body: Buffer.from(await upstream.arrayBuffer()),
      };
    } catch {
      return text("Vite dev server unavailable", 503);
    }
  }
  if (!root) return text("UI not available", 503);

  let path = urlPath;
  try {
    path = decodeURIComponent(urlPath);
  } catch {
    /* keep it raw; the checks below still apply */
  }
  if (path === "/" || path === "") path = "/index.html";
  const target = normalize(join(root, path));
  if (
    (target !== root && !target.startsWith(root + sep)) ||
    target.includes("\0")
  )
    return text("Forbidden", 403);

  return (
    uiFile(
      target,
      MIME[extname(target)] ?? "application/octet-stream",
      hashedAsset(path) ? "public, max-age=31536000, immutable" : "no-cache",
    ) ??
    // Single-page app: an unknown path is the page itself.
    uiFile(join(root, "index.html"), "text/html; charset=utf-8", "no-cache") ??
    text("Not Found", 404)
  );
}

// ---------------------------------------------------------------------------
// The folder dialog: browsers cannot hand back absolute paths, so the native
// dialog is preferred and the page's own browser is the fallback.
// ---------------------------------------------------------------------------

export interface PickerResult {
  path?: string;
  needsBrowserPicker?: boolean;
  cancelled?: boolean;
  error?: string;
}

function which(command: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (!dir) continue;
    // Absolute: a child runs in another working directory, so a relative PATH
    // entry could pick up a program that ships inside a repository.
    const candidate = resolve(dir, command);
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      /* not in this directory */
    }
  }
  return null;
}

/** Run one dialog; `found: false` means the program is not installed. */
function runDialog(
  command: string,
  args: string[],
): Promise<{ found: boolean; cancelled: boolean; path?: string }> {
  const bin = which(command);
  if (!bin) return Promise.resolve({ found: false, cancelled: false });
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr?.resume(); // drained, so a chatty toolkit cannot block it
    child.on("error", () => resolve({ found: false, cancelled: false }));
    child.on("close", (code) => {
      const path = Buffer.concat(chunks).toString("utf8").trim();
      resolve(
        code === 0
          ? { found: true, cancelled: false, path: path || undefined }
          : { found: true, cancelled: true },
      );
    });
  });
}

export async function openFolderPicker(
  startPath: string,
): Promise<PickerResult> {
  // KDE first, then GTK; a dismissal ends the search instead of falling through
  // to the page's own picker.
  const dialogs: [string, string[]][] = [
    ["kdialog", ["--getexistingdirectory", startPath]],
    [
      "zenity",
      ["--file-selection", "--directory", "--filename", `${startPath}/`],
    ],
  ];
  for (const [command, args] of dialogs) {
    const outcome = await runDialog(command, args);
    if (outcome.found && outcome.path) return { path: outcome.path };
    if (outcome.cancelled) return { cancelled: true };
  }
  return { needsBrowserPicker: true };
}
