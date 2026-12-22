// Ask ScriptC how much of the server it compiles statically. Prints a summary,
// writes the full report to .cache/coverage.json, and fails on blockers.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CACHE, ENTRY } from "./paths.ts";
import { scriptc } from "./scriptc.ts";

interface Report {
  stats: Record<string, number>;
  diagnostics: {
    code: string;
    severity: string;
    scope: string;
    file: string;
    line: number;
    message: string;
  }[];
}

const { stdout, stderr } = scriptc(["coverage", ENTRY, "--print=diagnostics"], {
  capture: true,
});
if (!stdout.startsWith("{")) throw new Error(`No report: ${stderr || stdout}`);
const { stats, diagnostics } = JSON.parse(stdout) as Report;
const file = join(CACHE, "coverage.json");
mkdirSync(CACHE, { recursive: true });
writeFileSync(file, stdout);

console.log(
  `${stats.statementsStatic} of ${stats.statementsTotal} statements compile statically, ${stats.statementsDynamic} of them use dynamic values.`,
);
const blockers = diagnostics.filter(
  (d) => d.severity === "error" && d.scope === "reached",
);
for (const d of diagnostics)
  console.log(`${d.severity} ${d.code} ${d.file}:${d.line} ${d.message}`);
console.log(`${blockers.length} blockers. Full report: ${file}`);
process.exitCode = blockers.length > 0 ? 1 : 0;
