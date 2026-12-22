// Sizes of what is shipped and of what is needed to build it, and what the
// executables link to.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync, zstdCompressSync } from "node:zlib";
import { REPO, ROOT } from "../scripts/paths.ts";
import { subjects, type Name, type Subject } from "./common.ts";

export const sha256 = (path: string): string =>
  createHash("sha256").update(readFileSync(path)).digest("hex");

/** Disk use of a folder's files, in bytes. */
function folderSize(dir: string): number {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => lstatSync(join(dir, name)))
    .reduce((sum, entry) => sum + (entry.isFile() ? entry.size : 0), 0);
}

export interface Size {
  sha256: string;
  bytes: number;
  gzip: number;
  zstd: number;
  /** Shared libraries, and the newest glibc version it asks for. */
  libraries: string[];
  glibc: string;
  /** Packages needed to build, in bytes, and how many there are. */
  packageBytes: number;
  packages: number;
}

function measure({ name, binary }: Subject): Size {
  const bytes = readFileSync(binary);
  const symbols = execFileSync("objdump", ["-T", binary], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const versions = [...symbols.matchAll(/GLIBC_([\d.]+)/g)].map(
    ([, version]) => version!,
  );
  const headers = execFileSync("objdump", ["-p", binary], { encoding: "utf8" });
  const modules = join(name === "original" ? REPO : ROOT, "node_modules");
  const packages = readdirSync(modules)
    .filter((entry) => !entry.startsWith("."))
    .flatMap((entry) =>
      entry.startsWith("@") ? readdirSync(join(modules, entry)) : [entry],
    );
  return {
    sha256: sha256(binary),
    bytes: bytes.length,
    gzip: gzipSync(bytes, { level: 9 }).length,
    zstd: zstdCompressSync(bytes, { params: { 100: 19 } }).length,
    libraries: [...headers.matchAll(/NEEDED\s+(\S+)/g)].map(
      ([, library]) => library!,
    ),
    glibc:
      versions
        .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
        .at(-1) ?? "",
    packageBytes: folderSize(modules),
    packages: packages.length,
  };
}

export function sizes(): Record<Name, Size> {
  const [original, port] = subjects().map(measure);
  return { original: original!, port: port! };
}
