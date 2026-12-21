# Git Client

A small, local Git GUI. It runs a native backend that serves a browser-based
UI and opens it in your **system browser** — no Electron, no Tauri, no bundled
Chromium. The backend is compiled ahead-of-time with [Bun](https://bun.sh) into
a single standalone Linux x64 executable (no runtime VM, no JIT).

Designed for KDE Plasma 6 / Wayland on Arch/EndeavourOS, but it runs anywhere
with a recent `git` and a browser.

## Features

- **Stage / unstage** individual files, **commit** staged changes only.
- **Diff** viewer with binary detection and a size cap (~2 MB / 2000 lines).
- **Fetch** to update remote-tracking refs, **push** (guarded to the remote's
  default branch — resolved by fetch, never guessed, so an unknown default
  branch blocks push) and **pull** (`--ff-only`, blocked while the tree is
  dirty).
- **Clone** over `https://`, `ssh://`, `git://`, `file://`, and `git@`/`scp`-style URLs.
- **Open** an existing repository via a folder picker (`kdialog` → `zenity` →
  in-app browser fallback).
- **Auto-refresh**: the status re-reads itself when the window regains focus,
  so commits made in a terminal show up without clicking refresh.
- Single-instance: a second launch hands off to the running instance.

## Architecture

```
┌─────────────────┐      HTTP (127.0.0.1 only)      ┌──────────────────────────┐
│  System browser │ ◀──────── token cookie ───────▶ │  Bun AOT server          │
│  (Vite-built UI)│                                 │  - Hono API (/api/*)     │
└─────────────────┘                                 │  - git CLI via Bun.spawn │
                                                    │  - embedded dist/ assets │
                                                    └──────────────────────────┘
```

- **Backend**: `src/server/` — Hono app, git execution, status parser, diff,
  security, preferences, folder picker, static asset serving.
- **UI**: `src/ui/` — plain React + CSS variables, no component library. Icons
  are [Lucide](https://lucide.dev) components imported by name, so the bundler
  ships only the icons the app actually renders.
- **Shared**: `src/shared/types.ts` — types shared across the HTTP boundary.

The git CLI is always invoked as an **argument array** (`Bun.spawn([...])`),
never as a shell string. No libgit2, no simple-git.

## Security model

The app binds **only** to `127.0.0.1`. On startup it mints a random launcher
token and opens the system browser at `/?token=...`. The first request carrying
that token exchanges it for an `HttpOnly`, `SameSite=Strict` session cookie and
then the launcher token is rotated, so the URL cannot be replayed from browser
history. The token is never placed in a redirect or any response.

- Every `/api/*` call requires the session cookie.
- Unauthenticated requests without a valid token are refused (401).
- Mutating requests require a matching `Origin` header (same-origin); a missing
  `Origin` on a mutation is rejected.
- A strict `Content-Security-Policy` is applied to served UI.
- Path traversal in asset/fs requests is rejected.
- `GIT_TERMINAL_PROMPT=0` prevents the backend from hanging on credentials.

### Development / preview mode

`--dev` (alias `--no-auth`) disables authentication and origin checks. It exists
**only** so the UI can be exercised behind a preview proxy that cannot carry the
launcher token; it is never enabled by default and prints a warning at startup.
Never run it on an untrusted network.

## Requirements

- Linux x64
- `git` >= 2.30 on `PATH`
- A browser (opened via `xdg-open` / `kde-open`)

## Build

```sh
bun install
bun run build           # build the UI into ./dist with Vite
bun run build:server    # compile the AOT standalone executable
```

`build:server` runs:

```sh
bun build ./src/server/index.ts --compile --aot --minify --asset ./dist \
  --trim-locales en --no-compile-function-source --no-compile-autoload-dotenv \
  --no-compile-autoload-bunfig --outfile ./release/git-client-server
```

`--trim-locales en` (which implies `--trim`) drops the Bun/Node APIs and the
non-English Intl locale data the app never uses, cutting the binary from
~71 MB to ~43 MB on disk (~18 MB as the gzip-compressed CI artifact). All
locale-sensitive code pins `"en"`, so trimming other locales is safe.

The resulting `release/git-client-server` is a self-contained binary (~43 MB on
disk, ~18 MB as the gzip-compressed CI artifact) with the UI embedded. Run it:

```sh
./release/git-client-server          # opens your browser automatically
./release/git-client-server --no-open # don't launch a browser
./release/git-client-server --healthcheck # one-shot health check (exit code)
./release/git-client-server --dev    # dev/preview only: disable auth + origin checks
```

## Development

```sh
bun run dev          # Vite dev server (5173) + API server proxying to it
```

Other scripts:

```sh
bun run check        # type check (bun check)
bun run lint         # alias of bun check
bun run fmt:check    # verify formatting
bun test             # unit + integration tests
bun run start        # run the server in dev mode (no AOT)
bun run release      # build + build:server
```

## Configuration & single-instance lock

- Preferences persist at `$XDG_CONFIG_HOME/git-client/config.json`
  (last opened repository).
- The single-instance lock lives in `$XDG_RUNTIME_DIR` (falling back to
  `$XDG_CACHE_HOME`) as `git-client.lock`.

## Packaging

`packaging/` contains optional, non-auto-installing integration files:

- `git-client.service` — a systemd user service.
- `git-client.desktop` — a desktop entry.

Point their `Exec=` paths at wherever you install the binary.

## Testing & CI

`bun test` covers the porcelain-v2 parser, diff caps, push guard, and an
end-to-end integration suite that drives the real API against real git
repositories.

CI (`.github/workflows/ci.yml`) runs on `ubuntu-latest` with pinned Bun
1.5.x: type checks (`bun check` and `tsc`), a formatting check, tests, UI
build, AOT server build, a smoke test of the compiled binary, and uploads the
artifact.

The manual Release workflow (`.github/workflows/release.yml`) repeats the
type checks and tests, smoke-tests both compiled binaries, and publishes a
`SHA256SUMS` file alongside the release assets.

## Not in scope

This is deliberately small. It does **not** include: branch graphs, history
exploration, PR management, GitHub integration, conflict resolution, rebase,
stash, cherry-pick, submodules, hooks, a terminal, an editor, plugins,
multi-repository views, settings beyond the last repository, telemetry, or
auto-update.
