// Build times of both projects with their own commands, in copies, so the
// executables under test stay as they are.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { REPO, ROOT } from "../scripts/paths.ts";
import { tempDir } from "../test/harness.ts";
import { sha256 } from "./size.ts";
import {
  perSubject,
  subjects,
  summarize,
  type Name,
  type Settings,
  type Summary,
} from "./common.ts";

const PROJECTS = {
  original: {
    dir: REPO,
    ui: ["bun", "run", "build"],
    server: ["bun", "run", "build:server"],
    install: ["bun", "install", "--frozen-lockfile"],
  },
  port: {
    dir: ROOT,
    ui: ["npm", "run", "build:ui"],
    server: ["npm", "run", "build:server"],
    install: ["npm", "ci", "--prefer-offline", "--no-audit", "--no-fund"],
  },
};
const LEAVE_OUT = [
  ".git",
  ".cache",
  "node_modules",
  "dist",
  "release",
  "scriptc-port",
  "comparison",
];

export interface BuildRow {
  what: string;
  original: Summary;
  port: Summary;
  samples: Record<Name, number[]>;
}

/** ScriptC keeps compiler processes running for later builds, which a clean
 *  build must not find. They are recognized by the cache they were given. */
function stopCompilers(cache: string): void {
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name)))
    try {
      const environ = readFileSync(`/proc/${pid}/environ`, "utf8");
      if (environ.split("\0").includes(`XDG_CACHE_HOME=${cache}`))
        process.kill(Number(pid));
    } catch {
      // Gone already, or another user's.
    }
}

export async function builds(settings: Settings): Promise<{
  rows: BuildRow[];
  /** Whether clean builds of the same source give the same bytes. */
  reproducible: Record<Name, boolean>;
}> {
  using root = tempDir();
  const times = new Map<string, Record<Name, number[]>>();
  const hashes = { original: new Set<string>(), port: new Set<string>() };

  const run = (
    name: Name,
    what: string,
    command: string[],
    dir: string,
    cache?: string,
  ) => {
    const [program, ...args] = command;
    const start = performance.now();
    const { status, stderr } = spawnSync(program!, args, {
      cwd: dir,
      // Both ScriptC and zig keep their caches below this folder.
      env: cache ? { ...process.env, XDG_CACHE_HOME: cache } : process.env,
      encoding: "utf8",
    });
    const seconds = (performance.now() - start) / 1000;
    if (status !== 0) throw new Error(`${command.join(" ")} failed: ${stderr}`);
    const entry = times.get(what) ?? perSubject<number>();
    times.set(what, entry);
    entry[name].push(seconds);
  };

  for (let round = 0; round < settings.rounds; round++)
    for (const { name } of subjects(round)) {
      const project = PROJECTS[name];
      const dir = join(root.path, `${name}-${round}`);
      const cache = join(root.path, `${name}-${round}-cache`);
      mkdirSync(cache, { mode: 0o700 });
      cpSync(project.dir, dir, {
        recursive: true,
        filter: (path) =>
          path === project.dir || !LEAVE_OUT.includes(basename(path)),
      });
      const modules = join(dir, "node_modules");
      const source = join(dir, "src/server/app.ts");
      const original = readFileSync(source, "utf8");
      const edit = (text: string) =>
        writeFileSync(
          source,
          original.replace("Authentication required.", text),
        );

      symlinkSync(join(project.dir, "node_modules"), modules);
      run(name, "UI", project.ui, dir, cache);
      run(name, "server, clean", project.server, dir, cache);
      hashes[name].add(sha256(join(dir, "release/git-client-server")));
      run(name, "server, nothing changed", project.server, dir, cache);
      for (let i = 0; i < 3; i++) {
        edit(`Authentication required (${i}).`);
        run(name, "server, one line changed", project.server, dir, cache);
      }
      stopCompilers(cache);

      rmSync(modules);
      // Packages come from the package manager's own cache, not the network.
      run(name, "install, packages cached", project.install, dir);
      if (!existsSync(modules))
        throw new Error("The install created no node_modules.");
      rmSync(dir, { recursive: true, force: true });
      rmSync(cache, { recursive: true, force: true });
    }

  return {
    rows: [...times].map(([what, samples]) => ({
      what,
      original: summarize(samples.original),
      port: summarize(samples.port),
      samples,
    })),
    reproducible: {
      original: hashes.original.size === 1,
      port: hashes.port.size === 1,
    },
  };
}
