// How long the programs take to go away, and what they leave behind.
//
// The Bun version exits on SIGINT/SIGTERM as well, so that is compared. The
// "last tab said goodbye" protocol is the port's own (the Bun version has no
// such endpoint), so those rows have no original figure — they are marked, not
// invented.
import { Server, tempDir } from "../test/harness.ts";
import {
  difference,
  perSubject,
  subjects,
  summarize,
  type Difference,
  type Name,
  type Settings,
  type Summary,
} from "./common.ts";
import { FIXTURES } from "./fixtures.ts";

export interface ShutdownRow {
  what: string;
  /** null: the Bun version has no such protocol, so there is nothing to compare. */
  original: Summary | null;
  port: Summary;
  difference: Difference | null;
  samples: Record<Name, number[]>;
  note?: string;
}

export async function shutdown(settings: Settings): Promise<ShutdownRow[]> {
  using root = tempDir();
  const repo = FIXTURES.dirty(root.path);
  const rows = new Map<string, Record<Name, number[]>>();
  const notes = new Map<string, string>();
  const record = (what: string, name: Name, ms: number) => {
    const entry = rows.get(what) ?? perSubject<number>();
    rows.set(what, entry);
    entry[name].push(ms);
  };

  for (let round = 0; round < settings.rounds; round++)
    for (const { name, binary } of subjects(round)) {
      // 1. An idle server, told to stop the way a service manager does.
      await using idle = await Server.start({ binary });
      let started = performance.now();
      idle.child.kill("SIGTERM");
      await idle.exit;
      record("SIGTERM, idle server", name, performance.now() - started);

      // 2. A server with a repository open and a dirty working tree.
      await using busy = await Server.start({ binary });
      await busy.open(repo.work[name]);
      started = performance.now();
      busy.child.kill("SIGTERM");
      await busy.exit;
      record("SIGTERM, repository open", name, performance.now() - started);

      // 3. The port's own protocol: the last tab says goodbye, nothing keeps
      //    the server alive. A zero grace period measures the shutdown itself;
      //    the default 8 s grace is a separate row because it dominates.
      if (name === "port") {
        for (const [what, grace] of [
          ["last tab, no grace period", "0"],
          ["last tab, default 8 s grace", undefined],
        ] as const) {
          // The default grace period is 8 s, so that row is measured once per
          // round; the zero-grace row can afford more runs.
          const runs = grace === undefined ? 1 : 5;
          for (let run = 0; run < runs; run++) {
            await using server = await Server.start({
              binary,
              env:
                grace === undefined ? {} : { GIT_CLIENT_EXIT_GRACE_MS: grace },
            });
            await server.api("POST", "/api/hello");
            const goodbye = await server.api("POST", "/api/bye");
            const end = performance.now();
            if (goodbye.http !== 200)
              throw new Error(`The goodbye was refused with ${goodbye.http}.`);
            await server.exit;
            record(what, name, performance.now() - end);
          }
          if (grace === undefined)
            notes.set(
              what,
              "The grace period is how long the server waits for another tab before it exits, so this row measures the grace period plus the shutdown.",
            );
        }
      }
    }

  return [...rows].map(([what, samples]) => {
    const port = summarize(samples.port);
    const original = samples.original.length
      ? summarize(samples.original)
      : null;
    return {
      what,
      original,
      port,
      difference: original ? difference(samples) : null,
      samples,
      note: notes.get(what),
    };
  });
}
