// Locations shared by the build, test and packaging scripts.
import { join } from "node:path";

export const ROOT = join(import.meta.dirname, "..");
export const DIST = join(ROOT, "dist");
export const GENERATED = join(ROOT, "src/generated");
export const RELEASE = join(ROOT, "release");
export const CACHE = join(ROOT, ".cache");
export const ENTRY = join(ROOT, "src/server/index.ts");
/** The ScriptC executable this project builds. */
export const BINARY = join(RELEASE, "git-client-server");
export const COMPARISON = join(ROOT, "comparison");
