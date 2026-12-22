// Static asset handler: serves the built UI (see ui-assets.ts for where the
// files live) with an SPA fallback. In dev, UI requests are proxied to the Vite
// dev server instead.
import { join, normalize, extname, sep } from "node:path";
import { plainText, type Reply } from "./http.ts";
import { uiFileReply } from "./ui-assets.ts";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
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

export function mimeFor(ext: string): string {
  return MIME[ext] ?? "application/octet-stream";
}

export async function serveUi(
  root: string | null,
  viteUrl: string | null,
  urlPath: string,
): Promise<Reply> {
  // Development: proxy to Vite.
  if (viteUrl) {
    const base = viteUrl.replace(/\/+$/, "");
    const target = base + (urlPath === "" ? "/" : urlPath);
    try {
      const upstream = await fetch(target);
      return {
        status: upstream.status,
        headers: {
          "content-type": upstream.headers.get("content-type") ?? "",
          "cache-control": upstream.headers.get("cache-control") ?? "no-cache",
        },
        body: Buffer.from(await upstream.arrayBuffer()),
      };
    } catch {
      return plainText("Vite dev server unavailable", 503);
    }
  }

  if (!root) {
    return plainText("UI not available", 503);
  }

  let p = urlPath;
  try {
    p = decodeURIComponent(urlPath);
  } catch {
    /* keep raw */
  }
  if (p === "/" || p === "") p = "/index.html";

  const target = normalize(join(root, p));
  if (
    (target !== root && !target.startsWith(root + sep)) ||
    target.includes("\0")
  ) {
    return plainText("Forbidden", 403);
  }

  // Vite's hashed assets are content-addressed and safe to cache forever;
  // everything else (notably index.html) must stay revalidated.
  const isHashedAsset = /\/assets\/[^/]+-[\w-]{8}\.[^/]+$/.test(p);
  const file = uiFileReply(
    target,
    mimeFor(extname(target)),
    isHashedAsset ? "public, max-age=31536000, immutable" : "no-cache",
  );
  if (file) return file;

  // SPA fallback to index.html.
  const index = uiFileReply(
    join(root, "index.html"),
    "text/html; charset=utf-8",
    "no-cache",
  );
  return index ?? plainText("Not Found", 404);
}
