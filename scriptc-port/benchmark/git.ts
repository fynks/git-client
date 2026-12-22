// Git operations through the API, split into the time Git itself needs and what
// the application adds: starting the processes, reading and parsing their
// output, and answering.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Server, tempDir, type Repo } from "../test/harness.ts";
import {
  difference,
  perSubject,
  subjects,
  summarize,
  type Difference,
  type Name,
  type Settings,
  type Subject,
  type Summary,
} from "./common.ts";
import {
  BINARY,
  commitUpstream,
  FIXTURES,
  LARGE_DIFF,
  lines,
  MEDIUM_DIFF,
  sourcePath,
  type Fixture,
} from "./fixtures.ts";

interface Sample {
  /** From sending the request to having the whole reply, in ms. */
  total: number;
  /** Time during which at least one Git process was running. */
  git: number;
  /** Git processes started, including those Git starts itself. */
  processes: number;
}

export interface GitResult {
  total: Summary;
  git: Summary;
  /** `total` minus `git`, per request. */
  app: Summary;
  processes: number;
}

export interface GitRow {
  repository: string;
  operation: string;
  original: GitResult;
  port: GitResult;
  difference: { total: Difference; app: Difference };
  samples: Record<Name, { total: number[]; git: number[] }>;
}

/** Read and clear a GIT_TRACE2_EVENT file: the union of the periods in which
 *  Git processes ran. A period starts when Git's `main` does, so creating and
 *  loading the process counts as the application's. */
function gitTime(trace: string): { git: number; processes: number } {
  const time = (text: string) =>
    Date.parse(`${text.slice(0, 19)}Z`) + Number(text.slice(19, -1)) * 1000;
  const started = new Map<string, number>();
  const periods: [number, number][] = [];
  for (const line of readFileSync(trace, "utf8").split("\n")) {
    if (!line) continue;
    const event = JSON.parse(line) as {
      event: string;
      sid: string;
      time: string;
      t_abs: number;
    };
    if (event.event === "start")
      started.set(event.sid, time(event.time) - event.t_abs * 1000);
    else if (event.event === "atexit")
      periods.push([started.get(event.sid)!, time(event.time)]);
  }
  writeFileSync(trace, "");
  // A killed process logs no end, and its time would be taken for the app's.
  if (periods.length !== started.size)
    throw new Error("A Git process was killed.");
  let git = 0;
  let end = 0;
  for (const [from, to] of periods.sort((a, b) => a[0] - b[0])) {
    git += Math.max(0, to - Math.max(from, end));
    end = Math.max(end, to);
  }
  return { git, processes: periods.length };
}

/** A server whose Git processes are traced. */
class Traced {
  readonly server: Server;
  readonly #trace: string;

  private constructor(server: Server, trace: string) {
    this.server = server;
    this.#trace = trace;
  }

  static async start(subject: Subject, root: string): Promise<Traced> {
    const trace = join(root, `${subject.name}.trace`);
    writeFileSync(trace, "");
    const env = { GIT_TRACE2_EVENT: trace };
    return new Traced(
      await Server.start({ binary: subject.binary, env }),
      trace,
    );
  }

  async request(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<Sample> {
    const start = performance.now();
    const reply = await this.server.request(method, path, { body });
    const total = performance.now() - start;
    if (reply.status !== 200)
      throw new Error(
        `${method} ${path}: ${reply.status} ${reply.text.slice(0, 300)}`,
      );
    return { total, ...gitTime(this.#trace) };
  }
}

type Step = [
  operation: string,
  run: (server: Traced) => Promise<Sample>,
  prepare?: () => void,
];

const status: Step = ["status", (s) => s.request("GET", "/api/status")];
const diff = (operation: string, path: string, staged = false): Step => [
  operation,
  (s) =>
    s.request(
      "GET",
      `/api/diff?path=${encodeURIComponent(path)}&staged=${staged ? 1 : 0}`,
    ),
];
const post = (
  operation: string,
  body?: unknown,
  prepare?: () => void,
): Step => [
  operation,
  (s) => s.request("POST", `/api/${operation}`, body),
  prepare,
];

/** One change taken all the way to the remote, and two brought back from it. */
function workflow(work: Repo, remote: Repo, n: number): Step[] {
  const path = sourcePath(n % 10);
  return [
    [
      "status",
      status[1],
      () => work.write(path, `${lines(n % 10, 40)}// run ${n}\n`),
    ],
    diff("diff", path),
    post("stage", { path }),
    diff("diff, staged", path, true),
    post("unstage", { path }),
    ["stage", (s) => s.request("POST", "/api/stage", { path })],
    post("commit", { message: `Change ${n}` }),
    post("push"),
    post("fetch", {}, () => commitUpstream(remote, 2 * n)),
    post("pull", {}, () => commitUpstream(remote, 2 * n + 1)),
  ];
}

export async function git(settings: Settings): Promise<GitRow[]> {
  using root = tempDir();
  const results = new Map<string, Record<Name, Sample[]>>();

  /** Run the steps for both executables, alternating after every cycle. */
  const measure = async (
    fixture: Fixture,
    steps: (work: Repo, remote: Repo, n: number) => Step[],
  ) => {
    let n = 0;
    for (let round = 0; round < settings.rounds; round++) {
      const servers = {} as Record<Name, Traced>;
      for (const subject of subjects(round))
        servers[subject.name] = await Traced.start(subject, root.path);
      for (let run = -settings.warmup; run < settings.measured; run++, n++)
        for (const { name } of subjects(n)) {
          const open: Step = post("open", { path: fixture.work[name].dir });
          const all = [
            open,
            ...steps(fixture.work[name], fixture.remote[name], n),
          ];
          for (const [operation, request, prepare] of all) {
            prepare?.();
            const sample = await request(servers[name]);
            if (run < 0) continue;
            const key = JSON.stringify([fixture.name, operation]);
            const entry = results.get(key) ?? perSubject<Sample>();
            results.set(key, entry);
            entry[name].push(sample);
          }
        }
      for (const { server } of Object.values(servers))
        await server[Symbol.asyncDispose]();
    }
  };

  for (const make of [FIXTURES.small, FIXTURES.medium, FIXTURES.large])
    await measure(make(root.path), workflow);

  await measure(FIXTURES.dirty(root.path), () => [
    status,
    diff("diff, modified file", sourcePath(3)),
    diff("diff, untracked file", "new/0003.ts"),
    post("stage", { path: "new/0003.ts" }),
    post("unstage", { path: "new/0003.ts" }),
  ]);

  await measure(FIXTURES.heavy(root.path), () => [
    status,
    diff("diff, 900 changed lines", MEDIUM_DIFF),
    diff("diff, 50,000 changed lines", LARGE_DIFF),
    diff("diff, 5 MB binary file", BINARY),
    post("stage", { path: BINARY }),
    post("unstage", { path: BINARY }),
  ]);

  // Clones go to a new folder each time.
  const source = FIXTURES.medium(join(root.path, "clone"));
  let previous = "";
  await measure(source, (_, remote, n) => {
    const destination = join(root.path, `cloned-${n}`);
    const clean = () => {
      if (previous) rmSync(previous, { recursive: true, force: true });
      previous = destination;
    };
    return [post("clone", { url: `file://${remote.dir}`, destination }, clean)];
  });

  const combine = (samples: Sample[]): GitResult => ({
    total: summarize(samples.map((s) => s.total)),
    git: summarize(samples.map((s) => s.git)),
    app: summarize(samples.map((s) => s.total - s.git)),
    processes: summarize(samples.map((s) => s.processes)).median,
  });
  return [...results].map(([key, samples]) => {
    const [repository, operation] = JSON.parse(key) as [string, string];
    const each = (value: (s: Sample) => number) => ({
      original: samples.original.map(value),
      port: samples.port.map(value),
    });
    const total = each((s) => s.total);
    const gitOnly = each((s) => s.git);
    return {
      repository,
      operation,
      original: combine(samples.original),
      port: combine(samples.port),
      difference: {
        total: difference(total),
        app: difference(each((s) => s.total - s.git)),
      },
      samples: {
        original: { total: total.original, git: gitOnly.original },
        port: { total: total.port, git: gitOnly.port },
      },
    };
  });
}
