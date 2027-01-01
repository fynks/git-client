#!/usr/bin/env python3
"""Choose the next Arch pkgrel from GitHub release asset records.

The release workflow feeds this program one compact JSON object per GitHub
release. GitHub returns releases newest first, but the timestamp is sorted
explicitly so pagination/order changes cannot make a retry choose a stale
package revision.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

PACKAGE_RE = re.compile(
    r"^git-client-([0-9]+(?:\.[0-9]+)+)-([1-9][0-9]*)-x86_64\.pkg\.tar\.zst$"
)


def version_tuple(text: str) -> tuple[int, ...]:
    if not re.fullmatch(r"[0-9]+(?:\.[0-9]+)+", text):
        raise ValueError(f"unsupported application version: {text}")
    parts = [int(part) for part in text.split(".")]
    # Treat 0.2 and 0.2.0 as the same application version for revision
    # purposes, while retaining the executable's spelling in the asset name.
    while len(parts) > 1 and parts[-1] == 0:
        parts.pop()
    return tuple(parts)


def release_time(release: dict[str, object]) -> str:
    # Published releases are the public release order. Drafts can still contain
    # assets while a manual run is being repaired, so use created_at for those.
    return str(release.get("published_at") or release.get("created_at") or "")


def package_records(path: Path) -> list[tuple[str, tuple[int, ...], int]]:
    records: list[tuple[str, tuple[int, ...], int]] = []
    for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            release = json.loads(line)
        except json.JSONDecodeError as error:
            raise ValueError(f"invalid release JSON on line {line_number}: {error}") from error
        if not isinstance(release, dict):
            raise ValueError(f"release JSON on line {line_number} is not an object")
        assets = release.get("assets", [])
        if not isinstance(assets, list):
            continue
        for asset_name in assets:
            if not isinstance(asset_name, str):
                continue
            match = PACKAGE_RE.fullmatch(asset_name)
            if match is None:
                continue
            records.append(
                (
                    release_time(release),
                    version_tuple(match.group(1)),
                    int(match.group(2)),
                )
            )
    return records


def choose_pkgrel(current_text: str, records: list[tuple[str, tuple[int, ...], int]]) -> int:
    current = version_tuple(current_text)
    if not records:
        return 1

    # A release can contain a duplicate asset name only through a broken or
    # repaired upload. Treat the highest revision in that release as the one
    # already published, then inspect the newest release that has any package.
    newest_time = max(time for time, _, _ in records)
    newest = [record for record in records if record[0] == newest_time]
    previous_version = max(version for _, version, _ in newest)
    previous_pkgrel = max(pkgrel for _, version, pkgrel in newest if version == previous_version)

    if current < previous_version:
        previous_text = ".".join(str(part) for part in previous_version)
        raise ValueError(
            f"application version {current_text} is older than the most recent "
            f"Arch package version {previous_text}"
        )
    if current == previous_version:
        return previous_pkgrel + 1
    return 1


def main() -> int:
    if len(sys.argv) != 4:
        print(f"usage: {sys.argv[0]} VERSION RELEASE_JSONL OUTPUT_FILE", file=sys.stderr)
        return 2
    current_text, records_path, output_path = sys.argv[1:]
    try:
        pkgrel = choose_pkgrel(current_text, package_records(Path(records_path)))
    except (OSError, ValueError) as error:
        print(str(error), file=sys.stderr)
        return 1

    package_name = f"git-client-{current_text}-{pkgrel}-x86_64.pkg.tar.zst"
    output = Path(output_path)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        f"pkgrel={pkgrel}\npackage_name={package_name}\n", encoding="utf-8"
    )
    print(f"Arch package version: {current_text}-{pkgrel}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
