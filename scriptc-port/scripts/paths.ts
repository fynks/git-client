// Locations shared by the build, test and benchmark scripts.
import { join } from "node:path";

export const ROOT = join(import.meta.dirname, "..");
export const REPO = join(ROOT, "..");
export const DIST = join(ROOT, "dist");
export const GENERATED = join(ROOT, "src/generated");
export const RELEASE = join(ROOT, "release");
export const CACHE = join(ROOT, ".cache");
export const ENTRY = join(ROOT, "src/server/index.ts");
/** The ScriptC executable, and the Bun one built by the parent project. */
export const PORT_BINARY = join(RELEASE, "git-client-server");
export const ORIGINAL_BINARY = join(REPO, "release/git-client-server");
export const COMPARISON = join(REPO, "comparison");
