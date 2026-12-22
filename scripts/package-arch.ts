// Build the Arch Linux binary package (git-client-<version>-x86_64.pkg.tar.zst)
// from the already-built executable and the files in packaging/. This is the
// system-wide counterpart of `bun run package` (a user tarball): it installs
// to /usr/bin, /usr/share/applications and the hicolor icon theme, and ships
// the optional user systemd service. Needs `tar` and `zstd` on PATH.
// Run `bun run build` first; `bun run release` runs this after `package`.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CACHE, BINARY, RELEASE, ROOT } from "./paths.ts";

const version = execFileSync(BINARY, ["--version"], {
  encoding: "utf8",
}).trim();
const name = `git-client-${version}-x86_64`;
const output = join(RELEASE, `${name}.pkg.tar.zst`);
const staging = join(CACHE, "arch-pkg", name);
rmSync(staging, { recursive: true, force: true });

const place = (source: string, target: string, mode: number): void => {
  mkdirSync(join(staging, target, ".."), { recursive: true });
  copyFileSync(source, join(staging, target));
  chmodSync(join(staging, target), mode);
};

const pkg = (rel: string) => join(ROOT, "packaging", rel);
const iconSizes = [16, 32, 48, 64, 128, 256, 512];
for (const size of iconSizes) {
  if (!existsSync(pkg(`icons/git-client-${size}.png`)))
    throw new Error(
      `packaging/icons/git-client-${size}.png is missing. Run \`bun run icons\` first.`,
    );
}

place(BINARY, "usr/bin/git-client-server", 0o755);

// The shipped desktop entry launches %h/.local/bin; a system package uses
// /usr/bin, so rewrite that one line here (and in packaging/arch/PKGBUILD).
const desktop = join(staging, "usr/share/applications/git-client.desktop");
place(
  pkg("git-client.desktop"),
  "usr/share/applications/git-client.desktop",
  0o644,
);
writeFileSync(
  desktop,
  readFileSync(desktop, "utf8").replace(
    "%h/.local/bin/git-client-server",
    "/usr/bin/git-client-server",
  ),
);
for (const size of iconSizes)
  place(
    pkg(`icons/git-client-${size}.png`),
    `usr/share/icons/hicolor/${size}x${size}/apps/git-client.png`,
    0o644,
  );
place(
  pkg("icons/git-client.svg"),
  "usr/share/icons/hicolor/scalable/apps/git-client.svg",
  0o644,
);
place(
  pkg("git-client.service"),
  "usr/lib/systemd/user/git-client.service",
  0o644,
);
place(pkg("INSTALL.md"), "usr/share/doc/git-client/INSTALL.md", 0o644);

writeFileSync(
  join(staging, ".PKGINFO"),
  [
    "pkgname = git-client",
    `pkgver = ${version}`,
    "pkgdesc = Local native Git GUI: a ScriptC-compiled server serving a browser UI",
    "url = https://github.com/fynks/git-client",
    "builddate = " + Math.floor(Date.now() / 1000).toString(),
    "arch = x86_64",
    "license = custom",
    "depends = git",
    "optdepends = kdialog: native folder dialog in the web UI",
    "optdepends = zenity: fallback folder dialog in the web UI",
    "provides = git-client",
    "conflicts = git-client-bin",
    "",
  ].join("\n"),
);

// .MTREE: the checksums makepkg/pacman verify on install. Root-owned, as a
// system package must be; tar below is created with --owner=0 --group=0.
const mtree: string[] = [];
const entries: { path: string; file: string }[] = [];
const collect = (dir: string): void => {
  for (const name2 of execFileSync("find", [dir, "-mindepth", "1"], {
    encoding: "utf8",
  })
    .trim()
    .split("\n")) {
    if (name2)
      entries.push({ path: name2.slice(staging.length + 1), file: name2 });
  }
};
collect(staging);
entries.sort((a, b) => a.path.localeCompare(b.path));
const now = Math.floor(Date.now() / 1000);
for (const { path, file } of entries) {
  const stat = statSync(file);
  mtree.push(`./${path.split("/").map(encodeURIComponent).join("/")}`);
  mtree.push(`time=${now}`);
  mtree.push(`uid=0`);
  mtree.push(`gid=0`);
  if (stat.isFile()) {
    mtree.push(`size=${stat.size}`);
    mtree.push(
      `checksum=sha256:${createHash("sha256").update(readFileSync(file)).digest("hex")}`,
    );
  }
}
writeFileSync(join(staging, ".MTREE"), mtree.join("\n") + "\n");

const plain = join(CACHE, "arch-pkg", `${name}.tar`);
mkdirSync(RELEASE, { recursive: true });
execFileSync(
  "tar",
  [
    "--create",
    "--format=ustar",
    "--owner=0",
    "--group=0",
    "--numeric-owner",
    "--file",
    plain,
    "--directory",
    staging,
    ".",
  ],
  { stdio: "inherit" },
);
try {
  execFileSync("zstd", ["-q", "-f", plain, "-o", output], { stdio: "inherit" });
} catch {
  // Fallback for machines without the zstd binary (CI installs it, so this
  // path is only for local builds with Python's zstandard module).
  try {
    execFileSync(
      "python3",
      [
        "-c",
        [
          "import sys, zstandard",
          "with open(sys.argv[1], 'rb') as src, open(sys.argv[2], 'wb') as dst:",
          "    zstandard.ZstdCompressor().copy_stream(src, dst)",
        ].join("\n"),
        plain,
        output,
      ],
      { stdio: "inherit" },
    );
  } catch {
    throw new Error(
      "`zstd` is not installed and Python's zstandard module is missing. Install one (pacman -S zstd / apt install zstd) and re-run `bun run package:arch`.",
    );
  }
}
console.log(`release/${name}.pkg.tar.zst: ${statSync(output).size} bytes`);
