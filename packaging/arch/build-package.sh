#!/usr/bin/env bash
# Build a native Arch Linux package from the tested Blood executable.
#
# Usage:
#   build-package.sh BINARY PKGREL OUTPUT_DIR
#
# The package version is read from `BINARY --version`; PKGREL comes from the
# package assets in previous GitHub releases. Keeping this script independent of
# the compiler makes the package reproducible and easy to audit.
set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo "usage: $0 BINARY PKGREL OUTPUT_DIR" >&2
  exit 2
fi

binary=$1
pkgrel=$2
output_dir=$3

if [[ ! -f "$binary" ]]; then
  echo "package input does not exist: $binary" >&2
  exit 1
fi
if [[ ! -x "$binary" ]]; then
  chmod +x "$binary"
fi
version=$("$binary" --version | tr -d '\r\n')
if [[ ! "$version" =~ ^[0-9]+(\.[0-9]+)+$ ]]; then
  echo "unsupported application version from executable: $version" >&2
  exit 1
fi
if [[ ! "$pkgrel" =~ ^[1-9][0-9]*$ ]]; then
  echo "invalid Arch package release: $pkgrel" >&2
  exit 1
fi

for tool in install sed bsdtar tar zstd find sort awk stat touch tr; do
  command -v "$tool" >/dev/null || {
    echo "required tool is missing: $tool" >&2
    exit 1
  }
done

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=$(cd "$script_dir/../.." && pwd)
output_dir=$(mkdir -p "$output_dir" && cd "$output_dir" && pwd)
pkgname=git-client
package_name="${pkgname}-${version}-${pkgrel}-x86_64"
output="$output_dir/${package_name}.pkg.tar.zst"
source_date_epoch=${SOURCE_DATE_EPOCH:-$(date -u +%s)}

if [[ ! "$source_date_epoch" =~ ^[0-9]+$ ]]; then
  echo "SOURCE_DATE_EPOCH must be an integer" >&2
  exit 1
fi

work=$(mktemp -d "${TMPDIR:-/tmp}/git-client-arch.XXXXXX")
trap 'rm -rf "$work"' EXIT
staging="$work/$package_name"
mkdir -p "$staging"

install -Dm755 "$binary" "$staging/usr/bin/git-client"

# System installations must point the desktop entry at /usr/bin, not the
# developer's ~/.local/bin location.
mkdir -p "$staging/usr/share/applications"
sed 's|^Exec=.*$|Exec=/usr/bin/git-client|' \
  "$root/packaging/git-client.desktop" \
  > "$staging/usr/share/applications/git-client.desktop"
chmod 0644 "$staging/usr/share/applications/git-client.desktop"

for size in 16 32 48 64 128 256 512; do
  install -Dm644 "$root/packaging/icons/git-client-$size.png" \
    "$staging/usr/share/icons/hicolor/${size}x${size}/apps/git-client.png"
done
install -Dm644 "$root/packaging/icons/git-client.svg" \
  "$staging/usr/share/icons/hicolor/scalable/apps/git-client.svg"

install -Dm644 "$root/README.md" \
  "$staging/usr/share/doc/$pkgname/README.md"
install -Dm644 "$root/packaging/arch/INSTALL.md" \
  "$staging/usr/share/doc/$pkgname/INSTALL.md"
install -Dm644 "$root/icons/LICENSE" \
  "$staging/usr/share/licenses/$pkgname/Lucide.LICENSE"

installed_size=$(find "$staging" -type f -printf '%s\n' | awk '{ total += $1 } END { print total + 0 }')
cat > "$staging/.PKGINFO" <<EOF
pkgname = $pkgname
pkgbase = $pkgname
xdata = pkgtype=pkg
pkgver = ${version}-${pkgrel}
pkgdesc = Linux desktop Git client written in Blood
url = https://github.com/fynks/git-client
builddate = $source_date_epoch
packager = fynks
size = $installed_size
arch = x86_64
license = custom
depend = git
depend = glibc
depend = libxcb
depend = libxkbcommon
depend = libxkbcommon-x11
depend = wayland
depend = freetype2
depend = harfbuzz
depend = fontconfig
depend = vulkan-icd-loader
optdepend = kdialog: KDE native folder picker
optdepend = zenity: GTK folder picker fallback
provides = git-client
conflict = git-client-bin
EOF

# Keep archive metadata stable across repeated builds from the same input.
find "$staging" -exec touch -h -d "@$source_date_epoch" {} +

# Arch expects a gzip-compressed mtree manifest containing root-owned entries.
top_level=()
while IFS= read -r entry; do
  top_level+=("$entry")
done < <(find "$staging" -mindepth 1 -maxdepth 1 -printf '%f\n' | sort)
bsdtar \
  --format=mtree \
  --options='!all,use-set,type,uid,gid,mode,time,size,sha256,link' \
  --uid 0 --gid 0 \
  --exclude .MTREE \
  -czf "$staging/.MTREE" \
  -C "$staging" \
  "${top_level[@]}"

tar_entries=()
while IFS= read -r entry; do
  tar_entries+=("$entry")
done < <(find "$staging" -mindepth 1 -maxdepth 1 -printf '%f\n' | sort)
plain="$work/$package_name.tar"
tar \
  --create \
  --format=ustar \
  --owner=0 --group=0 --numeric-owner \
  --sort=name \
  --mtime="@$source_date_epoch" \
  --file "$plain" \
  --directory "$staging" \
  "${tar_entries[@]}"
zstd -q -f "$plain" -o "$output"

# Fail here rather than publishing an archive pacman cannot install.
"$root/packaging/arch/validate-package.sh" "$output" "$version" "$pkgrel"
printf '%s\n' "$output"
