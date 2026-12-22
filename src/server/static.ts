// Embedded-safe static asset handler.
//
// In the AOT binary, the `dist/` directory is embedded and mounted at the
// bundle root (`/$bunfs/root/dist`). `import.meta.dir` resolves to the
// source-mirrored path of *this* module (`/$bunfs/root/src/server`), so we
// probe a few candidate locations and pick the one that actually contains the
// built UI. `Bun.embeddedFiles` lets us detect AOT mode at all. In dev we proxy
// UI requests to the Vite dev server instead.
import { join, normalize, extname, sep } from "node:path";
import { existsSync } from "node:fs";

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

/** Returns the embedded UI root, or null when running without embedded assets. */
export function embeddedUiRoot(): string | null {
  const embedded = (
    globalThis as unknown as { Bun?: { embeddedFiles?: unknown[] } }
  ).Bun?.embeddedFiles;
  if (!embedded || embedded.length === 0) return null;

  const here = import.meta.dir;
  const candidates = [
    join(here, "..", "..", "dist"),
    join(here, "..", "dist"),
    join(here, "dist"),
    "/$bunfs/root/dist",
  ];
  for (const c of candidates) {
    if (existsSync(join(c, "index.html"))) return c;
  }
  return null;
}

export async function serveUi(
  root: string | null,
  viteUrl: string | null,
  urlPath: string,
): Promise<Response> {
  // Development: proxy to Vite.
  if (viteUrl) {
    const base = viteUrl.replace(/\/+$/, "");
    const target = base + (urlPath === "" ? "/" : urlPath);
    try {
      const upstream = await fetch(target);
      const headers = new Headers(upstream.headers);
      // Avoid passing compression / length headers we cannot honor while re-streaming.
      headers.delete("content-encoding");
      headers.delete("transfer-encoding");
      headers.delete("content-length");
      return new Response(upstream.body, { status: upstream.status, headers });
    } catch {
      return new Response("Vite dev server unavailable", { status: 503 });
    }
  }

  if (!root) {
    return new Response("UI not available", { status: 503 });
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
    return new Response("Forbidden", { status: 403 });
  }

  const file = Bun.file(target);
  if (await file.exists()) {
    // Vite's hashed assets are content-addressed and safe to cache forever;
    // everything else (notably index.html) must stay revalidated.
    const isHashedAsset = /\/assets\/[^/]+-[\w-]{8}\.[^/]+$/.test(p);
    const cacheControl = isHashedAsset
      ? "public, max-age=31536000, immutable"
      : "no-cache";
    return new Response(file, {
      headers: {
        "content-type": mimeFor(extname(target)),
        "cache-control": cacheControl,
      },
    });
  }

  // SPA fallback to index.html.
  const idx = Bun.file(join(root, "index.html"));
  if (await idx.exists()) {
    return new Response(await idx.text(), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-cache",
      },
    });
  }
  return new Response("Not Found", { status: 404 });
}
