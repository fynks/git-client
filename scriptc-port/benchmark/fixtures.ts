// Repositories for the benchmark. Their content is fixed, and each executable
// gets its own working copy and its own local bare remote, so both do the same
// work and neither sees the other's changes.
import { execFileSync } from "node:child_process";
import { mkdirSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { GIT_ENV, Repo } from "../test/harness.ts";
import { subjects, type Name } from "./common.ts";

export interface Fixture {
  name: string;
  work: Record<Name, Repo>;
  remote: Record<Name, Repo>;
}

const OLD = new Date("2026-01-01");
const pad = (n: number) => String(n).padStart(4, "0");
export const sourcePath = (i: number): string =>
  `src/module-${pad(Math.floor(i / 50))}/file-${pad(i)}.ts`;

/** Lines that look like code, 40 bytes each on average. */
export const lines = (seed: number, count: number): string =>
  Array.from(
    { length: count },
    (_, n) =>
      `export const value_${seed}_${n} = ${(seed * 31 + n * 17) % 9973};\n`,
  ).join("");

/** Bytes without a pattern, but the same in every run. */
function binary(seed: number, size: number): Buffer {
  const bytes = Buffer.allocUnsafe(size);
  for (let i = 0, state = seed; i < size; i++) {
    state = (Math.imul(state, 1103515245) + 12345) | 0;
    bytes[i] = state >>> 16;
  }
  return bytes;
}

function create(
  root: string,
  name: string,
  fill: (repo: Repo) => void,
  change: (repo: Repo) => void = () => {},
): Fixture {
  const dir = join(root, name.replaceAll(/\W+/g, "-"));
  const seed = Repo.init(join(dir, "seed"));
  fill(seed);
  seed.commit("Initial commit");
  const fixture = { name, work: {}, remote: {} } as Fixture;
  for (const { name: subject } of subjects()) {
    const remote = new Repo(join(dir, `${subject}.git`));
    const work = new Repo(join(dir, subject));
    seed.git("clone", "--quiet", "--bare", seed.dir, remote.dir);
    seed.git("clone", "--quiet", remote.dir, work.dir);
    // Git repacks after enough commits, which would hit one of the two at random.
    for (const repo of [remote, work]) repo.git("config", "gc.auto", "0");
    change(work);
    // Git distrusts files that are as new as its index and reads them again on
    // every status. Older timestamps avoid that, so that it cannot happen to
    // one of the two copies only.
    const files = work
      .git("ls-files", "-z", "--cached", "--others")
      .split("\0");
    for (const file of files) if (file) utimesSync(work.path(file), OLD, OLD);
    work.git("status"); // stores the new timestamps in the index
    fixture.remote[subject] = remote;
    fixture.work[subject] = work;
  }
  return fixture;
}

const sources = (count: number) => (repo: Repo) => {
  for (let i = 0; i < count; i++) repo.write(sourcePath(i), lines(i, 40));
};

export const DIRTY = { modified: 300, untracked: 300 };
export const LARGE_DIFF = "large.txt";
export const MEDIUM_DIFF = "medium.txt";
export const BINARY = "image.bin";

export const FIXTURES = {
  small: (root: string) => create(root, "10 files", sources(10)),
  medium: (root: string) => create(root, "500 files", sources(500)),
  large: (root: string) => create(root, "5000 files", sources(5000)),
  /** Hundreds of modified and untracked files. */
  dirty: (root: string) =>
    create(root, "1000 files, 600 changed", sources(1000), (repo) => {
      for (let i = 0; i < DIRTY.modified; i++)
        repo.write(sourcePath(i), `${lines(i, 40)}// changed\n`);
      for (let i = 0; i < DIRTY.untracked; i++)
        repo.write(`new/${pad(i)}.ts`, lines(i, 20));
    }),
  /** 50,000 changed lines, 900 (nearly the 2000-line limit of the preview once
   *  old and new ones are counted), and a 5 MB binary file. */
  heavy: (root: string) =>
    create(
      root,
      "large diffs and binaries",
      (repo) => {
        sources(20)(repo);
        repo
          .write(LARGE_DIFF, lines(1, 50_000))
          .write(MEDIUM_DIFF, lines(1, 900));
        repo.write(BINARY, binary(1, 5_000_000));
      },
      (repo) => {
        repo
          .write(LARGE_DIFF, lines(2, 50_000))
          .write(MEDIUM_DIFF, lines(2, 900));
        repo.write(BINARY, binary(2, 5_000_000));
      },
    ),
};

/** Commit to a remote as another developer would, without a working copy. */
export function commitUpstream(remote: Repo, n: number): void {
  const text = `Upstream change ${n}\n`;
  execFileSync("git", ["fast-import", "--quiet"], {
    cwd: remote.dir,
    env: { ...process.env, ...GIT_ENV },
    input: `commit refs/heads/main
committer Other <other@example.com> ${1_700_000_000 + n} +0000
data ${text.length}
${text}
from refs/heads/main^0
M 100644 inline upstream.txt
data ${text.length}
${text}
`,
  });
}

/** A folder with 200 subfolders, for the folder list. */
export function folders(root: string): string {
  const dir = join(root, "folders");
  for (let i = 0; i < 200; i++)
    mkdirSync(join(dir, `folder ${i}`), { recursive: true });
  return dir;
}
