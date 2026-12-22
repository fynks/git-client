// XDG config persistence. Atomic writes via temp file + rename.
// We never store credentials.
import { homedir } from "node:os";
import { join } from "node:path";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import type { Preferences } from "../../../src/shared/types.ts";

export const SCHEMA_VERSION = 1;

export function configDir(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  const base = xdg
    ? join(xdg, "git-client")
    : join(homedir(), ".config", "git-client");
  return base;
}

export function configPath(): string {
  return join(configDir(), "config.json");
}

export function readPreferences(): Preferences {
  try {
    const p = configPath();
    if (!existsSync(p)) return { schemaVersion: SCHEMA_VERSION };
    const parsed = JSON.parse(readFileSync(p, "utf8"));
    return {
      schemaVersion: SCHEMA_VERSION,
      lastRepositoryPath:
        typeof parsed.lastRepositoryPath === "string"
          ? parsed.lastRepositoryPath
          : undefined,
    };
  } catch {
    return { schemaVersion: SCHEMA_VERSION };
  }
}

export function writePreferences(prefs: Preferences): void {
  const dir = configDir();
  mkdirSync(dir, { recursive: true });
  const p = configPath();
  const tmp = join(dir, `.config.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(tmp, JSON.stringify(prefs, null, 2));
  renameSync(tmp, p);
}
