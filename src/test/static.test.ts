import { describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { serveUi } from "../server/static";
import { cleanup, tmpDir } from "./helpers";

describe("static files", () => {
  it("lets the browser keep hashed files, and nothing else", async () => {
    const root = tmpDir();
    mkdirSync(join(root, "assets"));
    for (const name of ["index.html", "assets/index-B6yw7mbR.js"])
      writeFileSync(join(root, name), "x");
    const caching = async (path: string) =>
      (await serveUi(root, null, path)).headers.get("cache-control");
    expect(await caching("/assets/index-B6yw7mbR.js")).toContain("immutable");
    expect(await caching("/")).toBe("no-cache");
    // Not there, so the page is sent instead.
    expect(await caching("/assets/index-AAAAAAAA.js")).toBe("no-cache");
    cleanup(root);
  });

  it("refuses paths with a NUL byte", async () => {
    const root = tmpDir();
    expect((await serveUi(root, null, "/%00")).status).toBe(403);
    cleanup(root);
  });
});
