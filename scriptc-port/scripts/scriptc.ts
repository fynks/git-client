// Run the pinned ScriptC with the pinned linker, both from node_modules.
//
// On glibc Linux ScriptC links with clang by default. Naming a target makes it
// use zig instead, which npm can install, so the build needs no system
// toolchain. The suffix is the oldest glibc the executable has to run on; 2.29
// is the lowest that links, because ScriptC's child_process needs a function
// (posix_spawn_file_actions_addchdir_np) added in that release.
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { delimiter, join } from "node:path";
import { ROOT } from "./paths.ts";

export const TARGET = process.env.SCRIPTC_TARGET ?? "x86_64-linux-gnu.2.29";

const MODULES = join(ROOT, "node_modules");
// The platform package directly: the `zig` command of @zigc/cli is a Node.js
// wrapper that would start an extra process for every link.
const ZIG = join(MODULES, `@zigc/${process.platform}-${process.arch}/bin`);

export function scriptc(
  args: string[],
  options: { capture?: boolean; env?: NodeJS.ProcessEnv } = {},
): SpawnSyncReturns<string> {
  return spawnSync(join(MODULES, ".bin/scriptc"), args, {
    cwd: ROOT,
    env: {
      ...process.env,
      SCRIPTC_TARGET: TARGET,
      PATH: [ZIG, process.env.PATH].join(delimiter),
      ...options.env,
    },
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: options.capture ? "pipe" : "inherit",
  });
}

if (import.meta.main) {
  const [command = "--help", ...args] = process.argv.slice(2);
  process.exitCode =
    scriptc([command, "src/server/index.ts", ...args]).status ?? 1;
}
