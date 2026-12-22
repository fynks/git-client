// How long the executables take to start: warm, and with an empty page cache.
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { launch, LAUNCH_URL, tempDir } from "../test/harness.ts";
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
import { Connection } from "./load.ts";

export interface StartupRow {
  what: string;
  cache: "warm" | "cold";
  original: Summary;
  port: Summary;
  difference: Difference;
  samples: Record<Name, number[]>;
}

/** Drop the page cache, so executables are read from disk again. */
function dropCaches(): boolean {
  const { status } = spawnSync(
    "sudo",
    ["-n", "sh", "-c", "sync; echo 3 > /proc/sys/vm/drop_caches"],
    { stdio: "ignore" },
  );
  // Load what this process and every program need again, so it is not counted.
  spawnSync("true");
  return status === 0;
}

async function versionTime(subject: Subject, home: string): Promise<number> {
  const start = performance.now();
  const { child } = launch({
    binary: subject.binary,
    home,
    args: ["--version"],
  });
  await once(child, "exit");
  return performance.now() - start;
}

/** From the launch until the server listens, and until its first reply. */
async function serverTimes(
  subject: Subject,
  home: string,
): Promise<{ ready: number; reply: number }> {
  const start = performance.now();
  const { child, exit, output } = launch({
    binary: subject.binary,
    home,
    args: ["--no-open"],
  });
  let port: string | undefined;
  while (!(port = LAUNCH_URL.exec(output.stdout)?.[1]))
    await once(child.stdout!, "data");
  const ready = performance.now() - start;
  const connection = new Connection(Number(port));
  const { status } = await connection.send(
    Buffer.from("GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"),
  );
  const reply = performance.now() - start;
  if (status !== 200) throw new Error(`Health check failed with ${status}.`);
  connection.close();
  child.kill();
  await exit;
  return { ready, reply };
}

export async function startup(settings: Settings): Promise<{
  rows: StartupRow[];
  /** Starting `true`, which is what this process adds to every figure. */
  floor: Summary;
}> {
  using home = tempDir();
  const rows: StartupRow[] = [];
  const floor: number[] = [];

  const measure = async (
    cache: "warm" | "cold",
    runs: number,
    warmup: number,
  ) => {
    const version = perSubject<number>();
    const ready = perSubject<number>();
    const reply = perSubject<number>();
    for (let run = -warmup; run < runs; run++)
      for (const subject of subjects(Math.abs(run))) {
        if (cache === "cold" && !dropCaches()) return;
        const versionMs = await versionTime(subject, home.path);
        if (cache === "cold") dropCaches();
        const server = await serverTimes(subject, home.path);
        if (run < 0) continue;
        version[subject.name].push(versionMs);
        ready[subject.name].push(server.ready);
        reply[subject.name].push(server.reply);
      }
    const parts = {
      "--version, until exit": version,
      "server, until it listens": ready,
      "server, until the first reply": reply,
    };
    for (const [what, samples] of Object.entries(parts))
      rows.push({
        what,
        cache,
        original: summarize(samples.original),
        port: summarize(samples.port),
        difference: difference(samples),
        samples,
      });
  };

  for (let run = -settings.warmup; run < settings.measured; run++) {
    const start = performance.now();
    await once(launch({ binary: "/bin/true", home: home.path }).child, "exit");
    if (run >= 0) floor.push(performance.now() - start);
  }
  await measure("warm", settings.measured * settings.rounds, settings.warmup);
  await measure("cold", settings.measured, 1);
  return { rows, floor: summarize(floor) };
}
