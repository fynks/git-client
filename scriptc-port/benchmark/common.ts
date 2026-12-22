// What every part of the benchmark shares: the two executables, statistics and
// readings from /proc.
import { readdirSync, readFileSync } from "node:fs";
import { ORIGINAL_BINARY, PORT_BINARY } from "../scripts/paths.ts";

export type Name = "original" | "port";
export interface Subject {
  name: Name;
  binary: string;
}

const SUBJECTS: Subject[] = [
  { name: "original", binary: ORIGINAL_BINARY },
  { name: "port", binary: PORT_BINARY },
];

/** Both executables, in alternating order so that drift hits them equally. */
export const subjects = (round = 0): Subject[] =>
  round % 2 ? SUBJECTS.toReversed() : SUBJECTS;

/** A list per executable. */
export const perSubject = <T>(): Record<Name, T[]> => ({
  original: [],
  port: [],
});

export interface Settings {
  /** Repetitions with fresh processes. */
  rounds: number;
  /** Runs per round that are discarded, and that count. */
  warmup: number;
  measured: number;
  /** Length of one HTTP load run. */
  seconds: number;
}

// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

export interface Summary {
  n: number;
  median: number;
  p95: number;
  p99: number;
  min: number;
  max: number;
}

function quantile(sorted: readonly number[], q: number): number {
  const at = (sorted.length - 1) * q;
  const low = sorted[Math.floor(at)] ?? Number.NaN;
  return low + ((sorted[Math.ceil(at)] ?? low) - low) * (at % 1);
}

const sort = (samples: readonly number[]) => samples.toSorted((a, b) => a - b);
export const median = (samples: readonly number[]): number =>
  quantile(sort(samples), 0.5);

export function summarize(samples: readonly number[]): Summary {
  const sorted = sort(samples);
  return {
    n: sorted.length,
    median: quantile(sorted, 0.5),
    p95: quantile(sorted, 0.95),
    p99: quantile(sorted, 0.99),
    min: quantile(sorted, 0),
    max: quantile(sorted, 1),
  };
}

export interface Difference {
  /** Median of the port relative to the original's, in %. */
  percent: number;
  /** 95% of 2000 bootstrap resamples fall in this range. When it includes 0,
   *  the measurements show no difference. */
  range: [number, number];
}

export function difference(
  samples: Record<Name, readonly number[]>,
): Difference {
  // mulberry32 with a fixed seed: the same samples always give the same range.
  let state = 1;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const resample = (a: readonly number[]) =>
    median(a.map(() => a[Math.floor(random() * a.length)]!));
  const change = (port: number, original: number) =>
    (port / original - 1) * 100;
  const changes = sort(
    Array.from({ length: 2000 }, () =>
      change(resample(samples.port), resample(samples.original)),
    ),
  );
  return {
    percent: change(median(samples.port), median(samples.original)),
    range: [quantile(changes, 0.025), quantile(changes, 0.975)],
  };
}

// ---------------------------------------------------------------------------
// Processes
// ---------------------------------------------------------------------------

/** CPU time a process and its finished children have used, in ms. The kernel
 *  counts in ticks of 10 ms. */
export function cpuTime(pid: number): { own: number; children: number } {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  // utime, stime, cutime and cstime, counted from the end of the name.
  const [user = 0, system = 0, childUser = 0, childSystem = 0] = stat
    .slice(stat.lastIndexOf(")") + 2)
    .split(" ")
    .slice(11, 15)
    .map(Number);
  return {
    own: (user + system) * 10,
    children: (childUser + childSystem) * 10,
  };
}

/** The same for an idle process, from its threads' schedstat, in ms with
 *  nanosecond resolution. */
export function threadTime(pid: number): number {
  let total = 0;
  for (const thread of readdirSync(`/proc/${pid}/task`))
    total += Number(
      readFileSync(`/proc/${pid}/task/${thread}/schedstat`, "utf8").split(
        " ",
      )[0],
    );
  return total / 1e6;
}

export interface Memory {
  /** Resident memory, which includes the used part of the executable. */
  rss: number;
  /** The part that is not backed by a file, so it cannot be shared or dropped. */
  anonymous: number;
}

/** Current memory use of a process, in MiB. */
export function memory(pid: number): Memory {
  const rollup = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
  const read = (name: string) =>
    Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(rollup)?.[1]) / 1024;
  return { rss: read("Rss"), anonymous: read("Anonymous") };
}

export const threads = (pid: number): number =>
  readdirSync(`/proc/${pid}/task`).length;
