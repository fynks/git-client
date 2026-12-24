// Pack the executable with its desktop entry and service file, and write the
// checksums. Run `bun run build` first.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  createReadStream,
  mkdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { CACHE, BINARY, RELEASE, ROOT } from "./paths.ts";

const version = execFileSync(BINARY, ["--version"], {
  encoding: "utf8",
}).trim();
const name = `git-client-${version}-linux-x64`;
const staging = join(CACHE, "package", name);
rmSync(staging, { recursive: true, force: true });
mkdirSync(staging, { recursive: true });
cpSync(BINARY, join(staging, basename(BINARY)));
cpSync(join(ROOT, "packaging"), staging, { recursive: true });

const archive = join(RELEASE, `${name}.tar.gz`);
execFileSync("tar", [
  "--create",
  "--gzip",
  "--owner=0",
  "--group=0",
  "--file",
  archive,
  "--directory",
  join(staging, ".."),
  name,
]);
/** Hash in chunks so even a large build never needs to be buffered at once. */
async function sha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

const sums = await Promise.all(
  [BINARY, archive].map(
    async (file) => `${await sha256(file)}  ${basename(file)}\n`,
  ),
);
writeFileSync(join(RELEASE, "SHA256SUMS"), sums.join(""));
console.log(`release/${basename(archive)}: ${statSync(archive).size} bytes`);
