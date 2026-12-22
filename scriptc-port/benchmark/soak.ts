// Does memory keep growing? Sustained load from 10 clients, first on requests
// that need no Git, then on ones that start Git processes.
import { Server, tempDir } from "../test/harness.ts";
import {
  memory,
  perSubject,
  subjects,
  type Name,
  type Settings,
} from "./common.ts";
import { FIXTURES, lines, sourcePath } from "./fixtures.ts";
import { get, load } from "./load.ts";

export interface SoakPoint {
  phase: "without Git" | "with Git";
  /** Requests answered since the start of the phase. */
  requests: number;
  /** MiB, after the requests. */
  rss: number;
  anonymous: number;
}

export async function soak(
  settings: Settings,
): Promise<Record<Name, SoakPoint[]>> {
  using root = tempDir();
  const fixture = FIXTURES.medium(root.path);
  const points = perSubject<SoakPoint>();
  for (const { name, binary } of subjects()) {
    const work = fixture.work[name];
    work.write(sourcePath(7), `${lines(7, 40)}// changed\n`);
    await using server = await Server.start({ binary });
    const phases = {
      "without Git": ["/api/health", "/api/status", "/"],
      "with Git": ["/api/status", `/api/diff?path=${sourcePath(7)}&staged=0`],
    } as const;
    for (const phase of ["without Git", "with Git"] as const) {
      if (phase === "with Git") await server.open(work);
      let requests = 0;
      for (let interval = 0; interval < settings.measured; interval++) {
        const paths = phases[phase];
        for (const path of paths) {
          const run = await load(
            server.port,
            get(server, path),
            10,
            settings.seconds / paths.length,
          );
          if (run.errors)
            throw new Error(`${name}: ${run.errors} errors on ${path}`);
          requests += run.latencies.length;
        }
        points[name].push({ phase, requests, ...memory(server.child.pid!) });
      }
    }
  }
  return points;
}
