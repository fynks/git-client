#!/usr/bin/env sh
# Size-optimized release build of the Git Client TUI.
#
#   sh build-release.sh            check + release build + SHA-256
#   sh build-release.sh --test     also run the test suite first
#
# Produces blood/gitclient (~1.0 MB, gzips to ~0.5 MB) and prints the size
# numbers the PR table quotes. Start-up is a single exec; benchmarks for the
# render path live in src/tuibench.blood (`blood bench`, optionally
# `blood bench --save TAG` / `--compare TAG`).
set -eu
cd "$(dirname "$0")"

blood check

if [ "${1:-}" = "--test" ]; then
    blood test
fi

blood build --release --opt s --lto full

gzip -9 -c gitclient > gitclient.gz
mv gitclient.gz gitclient.gz.tmp && mv gitclient.gz.tmp gitclient.gz 2>/dev/null || true

echo
echo "gitclient:        $(stat -c%s gitclient) bytes"
echo "gitclient.gz:     $(stat -c%s gitclient.gz) bytes (gzip -9)"
sha256sum gitclient
rm -f gitclient.gz
