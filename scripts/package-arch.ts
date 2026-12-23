// Build the Arch Linux binary package
// (git-client-<version>-<pkgrel>-x86_64.pkg.tar.zst) from the already-built
// executable and the files in packaging/. This is the system-wide counterpart
// of `bun run package` (a user tarball): it installs to /usr/bin,
// /usr/share/applications and the hicolor icon theme, and ships the optional
// user systemd service. Needs `tar` and `zstd` on PATH (or Python's
// zstandard as fallback). Run `bun run build` first; `bun run release` runs
// this after `package`.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { CACHE, BINARY, RELEASE, ROOT } from "./paths.ts";

const version = execFileSync(BINARY, ["--version"], {
  encoding: "utf8",
}).trim();
// Keep in sync with pkgrel in packaging/arch/PKGBUILD.
const pkgrel = "1";
const fullVersion = `${version}-${pkgrel}`;
const name = `git-client-${fullVersion}-x86_64`;
const output = join(RELEASE, `${name}.pkg.tar.zst`);
const staging = join(CACHE, "arch-pkg", name);
let installedSize = 0;
rmSync(staging, { recursive: true, force: true });

const place = (source: string, target: string, mode: number): void => {
  mkdirSync(join(staging, target, ".."), { recursive: true });
  copyFileSync(source, join(staging, target));
  chmodSync(join(staging, target), mode);
  installedSize += statSync(source).size;
};

const pkg = (rel: string) => join(ROOT, "packaging", rel);
const iconSizes = [16, 32, 48, 64, 128, 256, 512];
for (const size of iconSizes) {
  if (!existsSync(pkg(`icons/git-client-${size}.png`)))
    throw new Error(
      `packaging/icons/git-client-${size}.png is missing. Run \`bun run icons\` first.`,
    );
}

place(BINARY, "usr/bin/git-client", 0o755);

// The shipped desktop entry and service launch %h/.local/bin; a system package
// uses /usr/bin, so rewrite that line here (and in packaging/arch/PKGBUILD).
const placeLauncher = (source: string, target: string): void => {
  place(pkg(source), target, 0o644);
  const file = join(staging, target);
  writeFileSync(
    file,
    readFileSync(file, "utf8").replace(
      "%h/.local/bin/git-client",
      "/usr/bin/git-client",
    ),
  );
};
placeLauncher(
  "git-client.desktop",
  "usr/share/applications/git-client.desktop",
);
placeLauncher("git-client.service", "usr/lib/systemd/user/git-client.service");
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
place(pkg("INSTALL.md"), "usr/share/doc/git-client/INSTALL.md", 0o644);

// .PKGINFO uses the singular key names, and pkgver includes the pkgrel.
writeFileSync(
  join(staging, ".PKGINFO"),
  [
    "pkgname = git-client",
    "pkgbase = git-client",
    "xdata = pkgtype=pkg",
    `pkgver = ${fullVersion}`,
    "pkgdesc = Local native Git GUI: a ScriptC-compiled server serving a browser UI",
    "url = https://github.com/fynks/git-client",
    `builddate = ${Math.floor(Date.now() / 1000)}`,
    "packager = fynks",
    `size = ${installedSize}`,
    "arch = x86_64",
    "license = custom",
    "depend = git",
    "optdepend = kdialog: native folder dialog in the web UI",
    "optdepend = zenity: fallback folder dialog in the web UI",
    "provides = git-client",
    "conflict = git-client-bin",
    "",
  ].join("\n"),
);

// .MTREE: gzip-compressed mtree manifest generated the same way makepkg does,
// with root ownership and checksums pacman verifies on install. Generated in
// JS so CI does not need libarchive-tools (and its slow apt-get update).
const mtree = (dir: string, rel: string): string[] => {
  const full = join(dir, rel);
  const st = lstatSync(full);
  const mode = (st.mode & 0o777).toString(8).padStart(4, "0");
  const time = (st.mtimeMs / 1000).toFixed(9);
  const common = `uid=0 gid=0 mode=${mode} time=${time}`;
  if (st.isDirectory())
    return [
      `./${rel} type=dir ${common}`,
      ...readdirSync(full)
        .sort()
        .flatMap((entry) => mtree(dir, `${rel}/${entry}`)),
    ];
  if (st.isSymbolicLink())
    return [`./${rel} type=link ${common} link=${readlinkSync(full)}`];
  const hash = createHash("sha256").update(readFileSync(full)).digest("hex");
  return [`./${rel} type=file ${common} size=${st.size} sha256digest=${hash}`];
};
const manifest = [
  "#mtree",
  ...readdirSync(staging)
    .filter((entry) => entry !== ".MTREE")
    .sort()
    .flatMap((entry) => mtree(staging, entry)),
].join("\n");
writeFileSync(join(staging, ".MTREE"), gzipSync(Buffer.from(`${manifest}\n`)));

// Archive entries must live at the root of the tarball (no "./" prefix), or
// libalpm cannot find .PKGINFO. Root-owned, as a system package must be.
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
    ...readdirSync(staging).sort(),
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
      "`zstd` is not installed and Python's zstandard module is missing. Install one (pacman -S zstd / apt install zstandard zstd) and re-run `bun run package:arch`.",
    );
  }
}
console.log(`release/${name}.pkg.tar.zst: ${statSync(output).size} bytes`);
