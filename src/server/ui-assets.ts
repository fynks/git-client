// Access to the built UI: embedded in the executable, or a directory on disk.
//
// ScriptC cannot embed files, so `npm run build:ui` turns dist/ into the
// generated module src/generated/ui-assets.ts, whose strings are compiled into
// the executable. Embedded files are mounted below a virtual root, the same
// idea as Bun's `/$bunfs/root`, so path handling and traversal checks do not
// need to know where a file comes from.
import { readFileSync, statSync } from "node:fs";
import { UI_ASSETS } from "../generated/ui-assets.ts";
import type { Reply } from "./http.ts";

const EMBEDDED_ROOT = "/$embedded/dist";
/** Files on disk above this size are streamed instead of read whole. */
const STREAM_THRESHOLD = 1024 * 1024;

/** The embedded UI root, or null when the executable was built without a UI. */
export function embeddedUiRoot(): string | null {
  return UI_ASSETS.length > 0 ? EMBEDDED_ROOT : null;
}

// Decoded once, on first use, then shared by every response.
let embedded: Map<string, Buffer> | null = null;
function embeddedFiles(): Map<string, Buffer> {
  if (embedded) return embedded;
  embedded = new Map();
  for (const asset of UI_ASSETS)
    embedded.set(
      `${EMBEDDED_ROOT}/${asset.path}`,
      Buffer.from(asset.data, asset.encoding),
    );
  return embedded;
}

/** A reply with a file below a UI root; null when it does not exist. */
export function uiFileReply(
  path: string,
  contentType: string,
  cacheControl: string,
): Reply | null {
  const headers = {
    "content-type": contentType,
    "cache-control": cacheControl,
  };
  if (path.startsWith(`${EMBEDDED_ROOT}/`)) {
    const body = embeddedFiles().get(path);
    return body ? { status: 200, headers, body } : null;
  }
  // One `stat` decides existence, kind and size: `existsSync` would add a
  // syscall per request, and a page load asks for a dozen files.
  let size: number;
  try {
    const st = statSync(path);
    if (!st.isFile()) return null;
    size = st.size;
  } catch {
    return null;
  }
  const file = { path, size };
  return file.size > STREAM_THRESHOLD
    ? { status: 200, headers, body: Buffer.alloc(0), file }
    : { status: 200, headers, body: readFileSync(path) };
}
