// Compare the Bun executable with the ScriptC one on this machine.
//
//   npm run benchmark                        everything, about 15 minutes
//   npm run benchmark -- --only http,memory  some parts; the others keep their
//                                            previous results
//   npm run benchmark -- --quick             a smoke test, not for quoting
//
// Both executables must be built first. The results are written after every
// part, to ../comparison/benchmark-results.json unless --out names a file.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { arch, availableParallelism, cpus, release, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { COMPARISON } from "../scripts/paths.ts";
import { builds } from "./build.ts";
import { machine, subjects, type Settings } from "./common.ts";
import { git } from "./git.ts";
import { http } from "./http.ts";
import { memoryUse } from "./memory.ts";
import { shutdown } from "./shutdown.ts";
import { sizes } from "./size.ts";
import { soak } from "./soak.ts";
import { startup } from "./startup.ts";

const PARTS: Record<string, (settings: Settings) => unknown> = {
  size: sizes,
  startup,
  http,
  git,
  memory: memoryUse,
  shutdown,
  soak,
  build: builds,
};

const { values } = parseArgs({
  options: {
    only: { type: "string" },
    quick: { type: "boolean" },
    out: { type: "string" },
  },
});
const settings: Record<string, Settings> = {
  // Builds and memory need fewer, longer runs than single requests.
  build: { rounds: 3, warmup: 0, measured: 1, seconds: 0 },
  memory: { rounds: 3, warmup: 10, measured: 0, seconds: 1 },
  http: { rounds: 3, warmup: 10, measured: 30, seconds: 1 },
  startup: { rounds: 3, warmup: 10, measured: 30, seconds: 0 },
  git: { rounds: 3, warmup: 10, measured: 30, seconds: 0 },
  size: { rounds: 1, warmup: 0, measured: 1, seconds: 0 },
  shutdown: { rounds: 3, warmup: 0, measured: 0, seconds: 0 },
  // 8 readings per phase, 5 seconds apart.
  soak: { rounds: 1, warmup: 0, measured: 8, seconds: 5 },
};
if (values.quick)
  for (const part of Object.values(settings))
    Object.assign(part, {
      rounds: 1,
      warmup: Math.min(part.warmup, 2),
      measured: Math.min(part.measured, 3),
      seconds: part.seconds / 5,
    });

for (const { binary } of subjects())
  if (!existsSync(binary))
    throw new Error(`${binary} is missing. Build it first.`);

const output = (command: string, ...args: string[]) =>
  execFileSync(command, args, { encoding: "utf8" }).trim();
const environment = {
  date: new Date().toISOString(),
  system: /^PRETTY_NAME="(.*)"/m.exec(
    readFileSync("/etc/os-release", "utf8"),
  )?.[1],
  kernel: `${release()} ${arch()}`,
  cpu: cpus()[0]?.model,
  cpus: availableParallelism(),
  memoryMiB: Math.round(totalmem() / 2 ** 20),
  git: output("git", "--version"),
  node: process.version,
  bun: output("bun", "--version"),
  machine: machine(),
  machineNote: process.env.GIT_CLIENT_BENCH_NOTE ?? "",
  scriptc: output(
    join(import.meta.dirname, "../node_modules/.bin/scriptc"),
    "--version",
  ),
};

/** The share of the CPUs that other programs are using, over one second. */
async function otherLoad(): Promise<number> {
  const read = () => {
    const times = cpus().map((cpu) => cpu.times);
    const all = times.flatMap((t) => Object.values(t)).reduce((a, b) => a + b);
    return { all, idle: times.reduce((sum, t) => sum + t.idle, 0) };
  };
  const before = read();
  await sleep(1000);
  const after = read();
  return 1 - (after.idle - before.idle) / (after.all - before.all);
}

const file = resolve(values.out ?? join(COMPARISON, "benchmark-results.json"));
mkdirSync(dirname(file), { recursive: true });
const results = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
const names = values.only?.split(",") ?? Object.keys(PARTS);
for (const name of names) {
  const part = PARTS[name];
  if (!part)
    throw new Error(
      `Unknown part ${name}. Known: ${Object.keys(PARTS).join(", ")}.`,
    );
  const busy = await otherLoad();
  console.log(`${name}…`);
  if (busy > 0.1)
    console.warn(
      `Other programs use ${(busy * 100).toFixed(0)}% of the CPUs, which distorts the results.`,
    );
  const started = performance.now();
  results[name] = {
    environment,
    settings: settings[name],
    quick: values.quick ?? false,
    otherLoad: busy,
    results: await part(settings[name]!),
    seconds: (performance.now() - started) / 1000,
  };
  // Five digits are more than the measurements support.
  const round = (_: string, value: unknown) =>
    typeof value === "number" && !Number.isInteger(value)
      ? Number(value.toPrecision(5))
      : value;
  writeFileSync(file, `${JSON.stringify(results, round, 1)}\n`);
  console.log(`${name} took ${results[name].seconds.toFixed(0)} s`);
}
console.log(file);
