// Run the unit tests under Node.js and as native executables, and fail when
// the two reports differ.
//
// @scriptc/experimental has a reporter for this, but version 0.6.0 starts
// Node.js with --experimental-transform-types, an option Node.js 26 no longer
// has. This makes the same comparison without it.
import { spawnSync } from "node:child_process";
import { globSync } from "node:fs";
import { basename, join } from "node:path";
import { CACHE, ROOT } from "./paths.ts";
import { scriptc } from "./scriptc.ts";

/** The Node.js the native build is compared against. */
const NODE = process.env.NODE ?? "node";

/** Node.js must be able to run TypeScript, which needs 26 or newer. A CI
 *  runner's own `node` is often older, and the comparison then means nothing:
 *  say so instead of printing two reports that differ for the wrong reason. */
function checkNode(): void {
  const { stdout, status } = spawnSync(NODE, ["--version"], {
    encoding: "utf8",
  });
  const version = stdout?.trim() ?? "";
  if (status !== 0)
    throw new Error(
      `Cannot run \`${NODE}\`: it is the reference, so it must exist.`,
    );
  const major = Number(/^v(\d+)/.exec(version)?.[1]);
  if (!(major >= 26))
    throw new Error(
      `\`${NODE}\` is ${version}; the unit tests need Node.js 26 or newer ` +
        `(it runs TypeScript directly). Set NODE to one that does.`,
    );
}

/** Run a program and drop what differs by nature: durations and stack traces. */
function report(command: string, args: string[]): string {
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const { stdout, status, signal } = spawnSync(command, args, {
    cwd: ROOT,
    env: { ...env, TZ: "UTC", LANG: "C" },
    encoding: "utf8",
    timeout: 120_000,
  });
  const text = stdout
    .replaceAll(/\(\d+(\.\d+)?ms\)/g, "(time)")
    .replaceAll(/^ℹ duration_ms .*$/gm, "ℹ duration_ms (time)")
    .replaceAll(/^\s+at .*\n/gm, "");
  return `${text}exit ${status ?? signal}`;
}

checkNode();
let failures = 0;
for (const file of globSync("test/unit/*.ts", { cwd: ROOT }).toSorted()) {
  const binary = join(CACHE, "dual-run", basename(file, ".ts"));
  const build = scriptc(["build", file, "--out", binary, "--no-keep-llvm"], {
    capture: true,
  });
  if (build.status !== 0) {
    failures++;
    console.log(`✖ ${file}: does not compile\n${build.stderr}`);
    continue;
  }
  // Node.js is the reference, so name it rather than using `process.execPath`:
  // this script runs under Bun, whose executable is not Node.js.
  const node = report(NODE, [file]);
  const native = report(binary, []);
  const passed = /ℹ pass (\d+)/.exec(node)?.[1] ?? 0;
  if (node === native && node.endsWith("exit 0")) {
    console.log(`✔ ${file}: ${passed} passed, same report both ways`);
    continue;
  }
  failures++;
  console.log(`✖ ${file}\n--- Node.js\n${node}\n--- native\n${native}`);
}
process.exitCode = failures > 0 ? 1 : 0;
