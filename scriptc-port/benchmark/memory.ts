// Memory, threads and idle CPU time of a server over one session.
import { setTimeout as sleep } from "node:timers/promises";
import { Server, tempDir } from "../test/harness.ts";
import {
  difference,
  diskRead,
  memory,
  perSubject,
  subjects,
  summarize,
  threads,
  threadTime,
  type Difference,
  type Name,
  type Settings,
  type Summary,
} from "./common.ts";
import { FIXTURES, LARGE_DIFF } from "./fixtures.ts";
import { get, load } from "./load.ts";

export interface MemoryRow {
  what: string;
  unit: string;
  original: Summary;
  port: Summary;
  difference: Difference;
  samples: Record<Name, number[]>;
}

export async function memoryUse(settings: Settings): Promise<MemoryRow[]> {
  using root = tempDir();
  const large = FIXTURES.large(root.path);
  const dirty = FIXTURES.dirty(root.path);
  const heavy = FIXTURES.heavy(root.path);
  const results = new Map<string, Record<Name, number[]>>();

  for (let round = 0; round < settings.rounds; round++)
    for (const { name, binary } of subjects(round)) {
      const record = (what: string, unit: string, value: number) => {
        const key = JSON.stringify([what, unit]);
        const entry = results.get(key) ?? perSubject<number>();
        results.set(key, entry);
        entry[name].push(value);
      };
      await using server = await Server.start({ binary });
      const pid = server.child.pid!;
      const snapshot = (what: string) => {
        const { rss, anonymous } = memory(pid);
        record(what, "MiB resident", rss);
        record(what, "MiB not file-backed", anonymous);
        // Read from storage so far, and read in total: the difference is what
        // the page cache saved, which matters on a spinning disk.
        const io = diskRead(pid);
        record(what, "MiB read from storage", io.storage);
        record(what, "MiB read in total", io.total);
      };
      const repeat = async (
        times: number,
        request: () => Promise<{ http: number }>,
      ) => {
        for (let i = 0; i < times; i++)
          if ((await request()).http !== 200)
            throw new Error("A request failed.");
      };

      await sleep(1000);
      snapshot("1. idle after the start");
      record("threads, idle", "threads", threads(pid));
      const before = threadTime(pid);
      await sleep(settings.seconds * 10_000);
      record(
        "CPU time while idle",
        "ms per s",
        (threadTime(pid) - before) / settings.seconds / 10,
      );

      const page = await server.request("GET", "/");
      for (const [, asset] of page.text.matchAll(/(?:src|href)="(\/[^"]+)"/g))
        await server.request("GET", asset!);
      await server.open(large.work[name]);
      await repeat(settings.warmup, server.status);
      snapshot("2. 10 × status, 5000 files");
      await server.open(dirty.work[name]);
      await repeat(settings.warmup, server.status);
      snapshot("3. 10 × status, 600 changes");
      await server.open(heavy.work[name]);
      await repeat(settings.warmup, () => server.diff(LARGE_DIFF));
      snapshot("4. 10 × diff, 50,000 changed lines");
      await load(server.port, get(server, "/api/status"), 10, settings.seconds);
      await load(server.port, get(server, "/api/health"), 10, settings.seconds);
      snapshot("5. load from 10 clients");
      record("threads, after load", "threads", threads(pid));
      await sleep(settings.seconds * 5000);
      snapshot("6. idle again");
      record("peak of the session", "MiB resident", server.peakMemory());
      record("Git processes left over", "processes", server.children().length);
    }

  return [...results].map(([key, samples]) => {
    const [what, unit] = JSON.parse(key) as [string, string];
    return {
      what,
      unit,
      original: summarize(samples.original),
      port: summarize(samples.port),
      difference: difference(samples),
      samples,
    };
  });
}
