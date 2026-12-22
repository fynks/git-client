// Pack the executable with its desktop entry and service file, and write the
// checksums. Run `npm run build` first.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { CACHE, PORT_BINARY, RELEASE, ROOT } from "./paths.ts";

const version = execFileSync(PORT_BINARY, ["--version"], {
  encoding: "utf8",
}).trim();
const name = `git-client-scriptc-${version}-linux-x64`;
const staging = join(CACHE, "package", name);
rmSync(staging, { recursive: true, force: true });
mkdirSync(staging, { recursive: true });
cpSync(PORT_BINARY, join(staging, basename(PORT_BINARY)));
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
const sums = [PORT_BINARY, archive].map(
  (file) =>
    `${createHash("sha256").update(readFileSync(file)).digest("hex")}  ${basename(file)}\n`,
);
writeFileSync(join(RELEASE, "SHA256SUMS"), sums.join(""));
console.log(`release/${basename(archive)}: ${statSync(archive).size} bytes`);
