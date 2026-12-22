// Print the results of run.ts as Markdown tables.
//
//   node benchmark/tables.ts [results.json]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMPARISON } from "../scripts/paths.ts";
import type { BuildRow } from "./build.ts";
import type { Difference, Name, Summary } from "./common.ts";
import type { GitRow } from "./git.ts";
import type { HttpRow } from "./http.ts";
import type { MemoryRow } from "./memory.ts";
import type { ShutdownRow } from "./shutdown.ts";
import type { Size } from "./size.ts";
import type { SoakPoint } from "./soak.ts";
import type { StartupRow } from "./startup.ts";

interface Results {
  size: { results: Record<Name, Size> };
  startup: { results: { rows: StartupRow[]; floor: Summary } };
  http: { results: HttpRow[] };
  git: { results: GitRow[] };
  memory: { results: MemoryRow[] };
  shutdown?: { results: ShutdownRow[] };
  soak?: { results: Record<Name, SoakPoint[]> };
  build: { results: { rows: BuildRow[]; reproducible: Record<Name, boolean> } };
}
const file = process.argv[2] ?? join(COMPARISON, "benchmark-results.json");
const data = JSON.parse(readFileSync(file, "utf8")) as Results;

/** Three significant digits, without an exponent. */
const number = (value: number): string =>
  value >= 1000
    ? Math.round(value).toLocaleString("en")
    : String(Number(value.toPrecision(3)));
const percent = (value: number): string =>
  `${value > 0 ? "+" : ""}${value.toFixed(Math.abs(value) < 10 ? 1 : 0)}%`;
/** A difference whose 95% range includes 0 is not one the data show. */
const change = ({ percent: value, range: [low, high] }: Difference): string =>
  low <= 0 && high >= 0
    ? `none measurable (${percent(low)} to ${percent(high)})`
    : `${percent(value)} (${percent(low)} to ${percent(high)})`;

const spread = (s: Summary) => [s.median, s.p95, s.p99, s.max].map(number);
const SPREAD = [
  "Original: median",
  "P95",
  "P99",
  "Max",
  "Port: median",
  "P95",
  "P99",
  "Max",
];

function table(
  title: string,
  head: string[],
  rows: (string | number)[][],
): void {
  const line = (cells: (string | number)[]) => `| ${cells.join(" | ")} |`;
  console.log(`\n### ${title}\n`);
  console.log(line(head));
  console.log(line(head.map((_, i) => (i === 0 ? "---" : "---:"))));
  for (const row of rows) console.log(line(row));
}

const { original, port } = data.size.results;
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;
const less = (a: number, b: number) => percent((b / a - 1) * 100);
table(
  "Size",
  ["", "Original", "Port", "Difference"],
  [
    [
      "Executable",
      mb(original.bytes),
      mb(port.bytes),
      less(original.bytes, port.bytes),
    ],
    [
      "Compressed with gzip -9",
      mb(original.gzip),
      mb(port.gzip),
      less(original.gzip, port.gzip),
    ],
    [
      "Compressed with zstd -19",
      mb(original.zstd),
      mb(port.zstd),
      less(original.zstd, port.zstd),
    ],
    [
      "Packages needed to build",
      mb(original.packageBytes),
      mb(port.packageBytes),
      less(original.packageBytes, port.packageBytes),
    ],
    ["Number of packages", original.packages, port.packages, ""],
    ["Oldest glibc", original.glibc, port.glibc, ""],
    ["Shared libraries", original.libraries.length, port.libraries.length, ""],
  ],
);

table(
  "Startup, in ms",
  ["", "Runs", ...SPREAD, "Difference"],
  data.startup.results.rows.map((r) => [
    `${r.what}, ${r.cache} cache`,
    r.original.n,
    ...spread(r.original),
    ...spread(r.port),
    change(r.difference),
  ]),
);
console.log(
  `\nStarting the program \`true\` the same way takes ${number(data.startup.results.floor.median)} ms. Every figure above includes that.`,
);

const http = data.http.results;
table(
  "HTTP requests: rate and CPU time",
  [
    "Request",
    "Clients",
    "Requests/s: original",
    "Port",
    "Difference",
    "Server CPU, µs per request: original",
    "Port",
    "Requests measured: original",
    "Port",
  ],
  http.map((r) => [
    r.endpoint,
    r.clients,
    number(r.original.rate.median),
    number(r.port.rate.median),
    r.separated
      ? percent(r.ratePercent)
      : `not clear (${percent(r.ratePercent)})`,
    number(r.original.cpuPerRequest),
    number(r.port.cpuPerRequest),
    number(r.original.latency.n),
    number(r.port.latency.n),
  ]),
);
table(
  "HTTP requests: latency, in ms",
  ["Request", "Clients", ...SPREAD],
  http.map((r) => [
    r.endpoint,
    r.clients,
    ...spread(r.original.latency),
    ...spread(r.port.latency),
  ]),
);

const git = data.git.results;
table(
  "Git operations through the API, in ms",
  ["Repository", "Operation", "Runs", ...SPREAD, "Difference"],
  git.map((r) => [
    r.repository,
    r.operation,
    r.original.total.n,
    ...spread(r.original.total),
    ...spread(r.port.total),
    change(r.difference.total),
  ]),
);
table(
  "Git operations: Git's part and the app's part, medians in ms",
  [
    "Repository",
    "Operation",
    "Git processes",
    "Git: original",
    "Port",
    "App: original",
    "Port",
    "Difference in the app's part",
  ],
  git.map((r) => {
    if (r.original.processes !== r.port.processes)
      throw new Error(`${r.operation}: different work.`);
    return [
      r.repository,
      r.operation,
      r.original.processes,
      number(r.original.git.median),
      number(r.port.git.median),
      number(r.original.app.median),
      number(r.port.app.median),
      change(r.difference.app),
    ];
  }),
);

if (data.shutdown)
  table(
    "Shutdown, in ms",
    ["What ends the server", "Runs", "Original", "Port", "Difference"],
    data.shutdown.results.map((r) => [
      r.what,
      r.port.n,
      // "—" where the Bun version has no such protocol, rather than a guess.
      r.original ? number(r.original.median) : "—",
      number(r.port.median),
      r.difference
        ? change(r.difference)
        : "no equivalent in the original",
    ]),
  );

table(
  "Memory, threads and idle CPU",
  ["Moment in the session", "Unit", "Original", "Port", "Difference"],
  data.memory.results.map((r) => [
    r.what,
    r.unit,
    number(r.original.median),
    number(r.port.median),
    r.original.median ? percent(r.difference.percent) : "",
  ]),
);

// Part of a full run, not of every results file.
const points = data.soak?.results;
if (points)
  table(
    "Resident memory under sustained load, in MiB",
    [
      "Phase",
      "Reading",
      "Original: requests so far",
      "Memory",
      "Port: requests so far",
      "Memory",
    ],
    points.original.map((point, i) => [
      point.phase,
      (i % (points.original.length / 2)) + 1,
      number(point.requests),
      number(point.rss),
      number(points.port[i]!.requests),
      number(points.port[i]!.rss),
    ]),
  );

table(
  "Build times, in seconds",
  ["", "Runs", "Original: median", "Min–max", "Port: median", "Min–max"],
  data.build.results.rows.map((r) => [
    r.what,
    r.original.n,
    ...[r.original, r.port].flatMap((s) => [
      number(s.median),
      `${number(s.min)}–${number(s.max)}`,
    ]),
  ]),
);
const { reproducible } = data.build.results;
console.log(
  `\nSame bytes from every clean build: original ${reproducible.original ? "yes" : "no"}, port ${reproducible.port ? "yes" : "no"}.`,
);
