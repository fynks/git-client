#!/usr/bin/env bash
# Validate the parts of an Arch package that this project promises to publish.
set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo "usage: $0 PACKAGE VERSION PKGREL" >&2
  exit 2
fi

package=$1
version=$2
pkgrel=$3
expected_name="git-client-${version}-${pkgrel}-x86_64.pkg.tar.zst"

if [[ ! -s "$package" ]]; then
  echo "package does not exist or is empty: $package" >&2
  exit 1
fi
if [[ "$(basename "$package")" != "$expected_name" ]]; then
  echo "unexpected package filename: $(basename "$package") (expected $expected_name)" >&2
  exit 1
fi
if [[ ! "$version" =~ ^[0-9]+(\.[0-9]+)+$ ]]; then
  echo "unsupported application version: $version" >&2
  exit 1
fi
if [[ ! "$pkgrel" =~ ^[1-9][0-9]*$ ]]; then
  echo "invalid Arch package release: $pkgrel" >&2
  exit 1
fi

for tool in tar zstd grep gzip mktemp; do
  command -v "$tool" >/dev/null || {
    echo "required validation tool is missing: $tool" >&2
    exit 1
  }
done

work=$(mktemp -d "${TMPDIR:-/tmp}/git-client-arch-validate.XXXXXX")
trap 'rm -rf "$work"' EXIT
root="$work/root"
mkdir -p "$root"
entries="$work/entries.txt"
tar --use-compress-program=zstd -tf "$package" > "$entries"

# Pacman package metadata must be at the archive root. Reject paths that could
# escape the install root if an archive is accidentally assembled incorrectly.
if grep -Eq '(^/|(^|/)\.\.?(/|$))' "$entries"; then
  echo "package contains an unsafe archive path" >&2
  exit 1
fi

required=(
  .PKGINFO
  .MTREE
  usr/bin/git-client
  usr/share/applications/git-client.desktop
  usr/share/doc/git-client/README.md
  usr/share/doc/git-client/INSTALL.md
  usr/share/licenses/git-client/Lucide.LICENSE
  usr/share/icons/hicolor/scalable/apps/git-client.svg
)
for entry in "${required[@]}"; do
  if ! grep -Fxq "$entry" "$entries"; then
    echo "package is missing required entry: $entry" >&2
    exit 1
  fi
done

for size in 16 32 48 64 128 256 512; do
  entry="usr/share/icons/hicolor/${size}x${size}/apps/git-client.png"
  if ! grep -Fxq "$entry" "$entries"; then
    echo "package is missing icon: $entry" >&2
    exit 1
  fi
done

tar --use-compress-program=zstd -xf "$package" -C "$root"
test -x "$root/usr/bin/git-client"
test -s "$root/usr/share/icons/hicolor/scalable/apps/git-client.svg"
for size in 16 32 48 64 128 256 512; do
  test -s "$root/usr/share/icons/hicolor/${size}x${size}/apps/git-client.png"
done

grep -Fxq "pkgname = git-client" "$root/.PKGINFO"
grep -Fxq "pkgver = ${version}-${pkgrel}" "$root/.PKGINFO"
grep -Fxq "arch = x86_64" "$root/.PKGINFO"
grep -Fxq "depend = git" "$root/.PKGINFO"
for dependency in glibc libxcb libxkbcommon libxkbcommon-x11 wayland freetype2 harfbuzz fontconfig vulkan-icd-loader; do
  grep -Fxq "depend = $dependency" "$root/.PKGINFO"
done

grep -Fxq "Type=Application" "$root/usr/share/applications/git-client.desktop"
grep -Fxq "Icon=git-client" "$root/usr/share/applications/git-client.desktop"
grep -Fxq "Exec=/usr/bin/git-client" "$root/usr/share/applications/git-client.desktop"
if grep -q '^Exec=%h/' "$root/usr/share/applications/git-client.desktop"; then
  echo "desktop entry still points at a user-local executable" >&2
  exit 1
fi

gzip -t "$root/.MTREE"
echo "Validated Arch package: $package"
