// Latency, throughput and CPU time of HTTP requests with 1, 5 and 10 clients.
import { Server, tempDir } from "../test/harness.ts";
import {
  cpuTime,
  median,
  perSubject,
  subjects,
  summarize,
  type Name,
  type Settings,
  type Summary,
} from "./common.ts";
import { FIXTURES, folders, lines, sourcePath } from "./fixtures.ts";
import { get, load } from "./load.ts";

export interface HttpResult {
  /** Latency in ms over the requests of all rounds. */
  latency: Summary;
  /** Requests per second: median and extremes of the rounds. */
  rate: { median: number; min: number; max: number };
  /** Server CPU time per request in µs, without Git's. */
  cpuPerRequest: number;
  /** CPU use of the load generator, 1 being one full CPU. */
  clientCpu: number;
  bytes: number;
  errors: number;
  /** The rounds behind these figures, each with fresh servers. */
  rounds: { rate: number; cpuPerRequest: number; latency: Summary }[];
}

export interface HttpRow {
  endpoint: string;
  clients: number;
  original: HttpResult;
  port: HttpResult;
  /** Median rate of the port relative to the original's, in %. */
  ratePercent: number;
  /** Whether the slowest round of one is faster than the fastest of the other. */
  separated: boolean;
}

interface Round {
  latencies: number[];
  rate: number;
  cpu: number;
  clientCpu: number;
  bytes: number;
  errors: number;
}

export async function http(settings: Settings): Promise<HttpRow[]> {
  using root = tempDir();
  const fixture = FIXTURES.medium(root.path);
  const listed = folders(root.path);
  for (const repo of Object.values(fixture.work))
    repo.write(sourcePath(7), `${lines(7, 40)}// changed\n`);

  const endpoints = [
    { name: "health", path: "/api/health" },
    { name: "status, no repository open", path: "/api/status" },
    { name: "page (index.html)", path: "/" },
    { name: "script (JavaScript bundle)", path: "" },
    {
      name: "folder list, 200 folders",
      path: `/api/fs/list?path=${encodeURIComponent(listed)}`,
    },
    { name: "status, 500 files, 1 changed", path: "/api/status", repo: true },
    {
      name: "diff of one file",
      path: `/api/diff?path=${sourcePath(7)}&staged=0`,
      repo: true,
    },
  ];
  const clientCounts = [1, 5, 10];
  const results = new Map<string, Record<Name, Round[]>>();

  for (let round = 0; round < settings.rounds; round++)
    for (const { name, binary } of subjects(round)) {
      await using server = await Server.start({ binary });
      const page = await server.request("GET", "/");
      const script = /src="(\/assets\/[^"]+\.js)"/.exec(page.text)![1]!;
      let open = false;
      for (const endpoint of endpoints) {
        if (endpoint.repo && !open) await server.open(fixture.work[name]);
        open ||= endpoint.repo ?? false;
        const request = get(server, endpoint.path || script);
        await load(
          server.port,
          request,
          2,
          settings.seconds / 3,
          settings.warmup,
        );
        for (const clients of clientCounts) {
          const before = cpuTime(server.child.pid!).own;
          const run = await load(
            server.port,
            request,
            clients,
            settings.seconds,
            settings.measured,
          );
          const cpu = cpuTime(server.child.pid!).own - before;
          const key = JSON.stringify([endpoint.name, clients]);
          const entry = results.get(key) ?? perSubject<Round>();
          results.set(key, entry);
          entry[name].push({ ...run, cpu });
        }
      }
    }

  const combine = (rounds: Round[]): HttpResult => {
    const rates = rounds.map((round) => round.rate);
    const requests = rounds.reduce(
      (sum, round) => sum + round.latencies.length,
      0,
    );
    return {
      latency: summarize(rounds.flatMap((round) => round.latencies)),
      rate: {
        median: median(rates),
        min: Math.min(...rates),
        max: Math.max(...rates),
      },
      cpuPerRequest:
        (rounds.reduce((sum, round) => sum + round.cpu, 0) / requests) * 1000,
      clientCpu: median(rounds.map((round) => round.clientCpu)),
      bytes: rounds[0]!.bytes,
      errors: rounds.reduce((sum, round) => sum + round.errors, 0),
      rounds: rounds.map(({ rate, cpu, latencies }) => ({
        rate,
        cpuPerRequest: (cpu / latencies.length) * 1000,
        latency: summarize(latencies),
      })),
    };
  };
  return [...results].map(([key, rounds]) => {
    const [endpoint, clients] = JSON.parse(key) as [string, number];
    const original = combine(rounds.original);
    const port = combine(rounds.port);
    return {
      endpoint,
      clients,
      original,
      port,
      ratePercent: (port.rate.median / original.rate.median - 1) * 100,
      separated:
        port.rate.min > original.rate.max || port.rate.max < original.rate.min,
    };
  });
}
