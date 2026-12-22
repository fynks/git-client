// Replaces Bun.which: the absolute path of an executable on PATH, or null.
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, resolve } from "node:path";

export function which(command: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    // Always absolute: children run with the repository as their working
    // directory, so a relative PATH entry could otherwise pick up a program
    // that ships inside the repository.
    const candidate = resolve(dir, command);
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      /* not in this directory */
    }
  }
  return null;
}
