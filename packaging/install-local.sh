#!/bin/sh
# Installs a built git-client for the current user: the binary, the desktop entry and the
# icons. The desktop entry is what a taskbar matches to find the application's icon, so a
# binary started straight out of a download directory shows the desktop's fallback glyph
# instead of this app's icon. Run this once and the launcher and taskbar show the app.
#
#   packaging/install-local.sh ~/Downloads/git-client
#   packaging/install-local.sh /tmp/git-client --prefix /usr/local
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
prefix=$HOME/.local
src=

usage() {
    cat <<'TEXT'
usage: packaging/install-local.sh BINARY [--prefix DIR]

  BINARY        the git-client executable to install
  --prefix DIR  where to install (default: $HOME/.local). The binary lands in
                DIR/bin, the desktop entry in DIR/share/applications and the
                icons in DIR/share/icons/hicolor.
TEXT
}

while [ $# -gt 0 ]; do
    case $1 in
        --prefix)
            [ $# -ge 2 ] || { echo "--prefix needs a directory" >&2; exit 2; }
            prefix=$2
            shift 2
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        -*)
            echo "unknown option: $1" >&2
            usage >&2
            exit 2
            ;;
        *)
            [ -z "$src" ] || { echo "one binary at a time" >&2; exit 2; }
            src=$1
            shift
            ;;
    esac
done

[ -n "$src" ] || { usage >&2; exit 2; }
[ -f "$src" ] || { echo "no such file: $src" >&2; exit 2; }

bin=$prefix/bin
apps=$prefix/share/applications
hicolor=$prefix/share/icons/hicolor

install -Dm755 "$src" "$bin/git-client"

# The packaged entry points at ~/.local/bin; a different prefix needs its own Exec line.
sed "s|^Exec=.*|Exec=$bin/git-client|" "$root/packaging/git-client.desktop" \
    > /tmp/git-client.desktop.$$
install -Dm644 /tmp/git-client.desktop.$$ "$apps/git-client.desktop"
rm -f /tmp/git-client.desktop.$$

for size in 16 32 48 64 128 256 512; do
    install -Dm644 "$root/packaging/icons/git-client-$size.png" \
        "$hicolor/${size}x${size}/apps/git-client.png"
done
install -Dm644 "$root/packaging/icons/git-client.svg" "$hicolor/scalable/apps/git-client.svg"

# Best effort: some desktops cache both directories and only notice new files on a refresh.
if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$apps" >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -q -t -f "$hicolor" >/dev/null 2>&1 || true
fi

echo "installed $bin/git-client"
echo "installed $apps/git-client.desktop"
echo "installed icons into $hicolor"
case :$PATH: in
    *:$bin:*) ;;
    *) echo "note: $bin is not on PATH; add it to run git-client by name" ;;
esac
