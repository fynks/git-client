// Compile the server to an optimized native executable.
// Extra arguments go to `scriptc build`, e.g. `npm run build:server -- --optimization speed`.
import { execFileSync } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import { ENTRY, PORT_BINARY, RELEASE, ROOT } from "./paths.ts";
import { patchRuntime } from "./runtime-patch.ts";
import { scriptc, TARGET } from "./scriptc.ts";

// ScriptC 0.6.0 loses pipelined requests; the runtime pack carries the fix
// (see native/README.md). Building without it silently changes behaviour.
const patched = patchRuntime().filter((report) => report.changed);
for (const report of patched)
  console.log(`runtime: ${report.variant} rebuilt with the pipelining fix`);

mkdirSync(RELEASE, { recursive: true });
const started = performance.now();
const { status } = scriptc([
  "build",
  ENTRY,
  "--out",
  PORT_BINARY,
  "--optimization",
  "release",
  "--strip",
  "--no-keep-llvm",
  // Fail instead of running a package in an embedded Node.js.
  "--node-islands=off",
  ...process.argv.slice(2),
]);
if (status !== 0) process.exit(status ?? 1);

const seconds = ((performance.now() - started) / 1000).toFixed(1);
const version = execFileSync(PORT_BINARY, ["--version"], { encoding: "utf8" });
console.log(
  `${PORT_BINARY.slice(ROOT.length + 1)} ${version.trim()}: ${statSync(PORT_BINARY).size} bytes for ${TARGET}, built in ${seconds} s`,
);
