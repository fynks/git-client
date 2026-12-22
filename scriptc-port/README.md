# Git Client, compiled with ScriptC

The same Git Client as in the parent folder, compiled to a native executable with [ScriptC](https://scriptc.dev) instead of Bun. It has the same features, API, security rules and React UI.

This is an experiment. [`../comparison/`](../comparison/executive-summary.md) compares the two versions and recommends which one to use. Installing it on EndeavourOS is one page: [`packaging/INSTALL.md`](packaging/INSTALL.md).

## Requirements

- **To run:** Linux x64 with glibc 2.29 or newer, Git 2.30 or newer, and a browser. Node.js is not needed: the executable links to nothing but libc, libm, libdl and libpthread.
- **To build:** [Bun](https://bun.sh) 1.5 or newer, Node.js 26 (the reference the native code is compared against), and about 1.4 GB of disk space. ScriptC, TypeScript, Vite and the linker (zig) are pinned packages, so no C compiler is needed.

## Build and run

```sh
cd scriptc-port
bun install --frozen-lockfile
bun run build                 # UI first, then the executable; patches the runtime pack
./release/git-client-server
```

This opens the browser. To install it, copy the one file `release/git-client-server` to a folder on your `PATH`; `packaging/` has an optional desktop entry and systemd service, and `bun run package` writes a tarball with SHA-256 sums.

| Option          | Effect                                        |
| --------------- | --------------------------------------------- |
| `--no-open`     | Do not open the browser                       |
| `--healthcheck` | Check that the program works, then exit       |
| `--version`     | Print the version                             |
| `--dev`         | Turn authentication off. For development only |

| Variable                        | Default       | Effect                                                                                  |
| ------------------------------- | ------------- | --------------------------------------------------------------------------------------- |
| `GIT_CLIENT_PORT`               | a free port   | Port to use                                                                             |
| `GIT_CLIENT_HOST`               | `127.0.0.1`   | Address to listen on                                                                    |
| `GIT_CLIENT_UI_DIR`             | built-in copy | Serve the UI from this folder                                                           |
| `GIT_CLIENT_TRUSTED_HOSTS`      | none          | Host names (comma separated) this server answers to, for a reverse proxy in front of it |
| `GIT_CLIENT_MAX_BODY_BYTES`     | 1048576       | Largest JSON body accepted; bigger ones get 413                                         |
| `GIT_CLIENT_MAX_HEADERS`        | 100           | Header fields per request; more get 431                                                 |
| `GIT_CLIENT_HEADERS_TIMEOUT_MS` | 10000         | Time allowed to send the request head                                                   |
| `GIT_CLIENT_REQUEST_TIMEOUT_MS` | 30000         | Time allowed for a whole request                                                        |
| `GIT_CLIENT_KEEP_ALIVE_MS`      | 5000          | How long an idle kept-alive connection is kept                                          |
| `GIT_CLIENT_EXIT_GRACE_MS`      | 8000          | How long the server waits for another tab after the last one leaves                     |
| `GIT_CLIENT_IDLE_EXIT_MS`       | 0 (off)       | Exit after this much silence, as a fallback after a crash. Off unless you ask for it    |

The launcher token in the URL is exchanged for an HttpOnly `SameSite=Strict` cookie; every endpoint but `/api/health` needs it, and every mutation also needs an `Origin` this server answers as.

## Leaving when the browser has gone

A tab that loads the UI registers itself (`POST /api/hello`) and says goodbye when it is hidden (`navigator.sendBeacon("/api/bye")`). The server exits once the last tab is gone — after the grace period, which is cancelled by any authenticated request, so a reload or a new tab keeps it. There are no heartbeats and no polling: an idle server is silent.

The lock file is removed by the exit handler, so a crash leaves at most a lock that names a dead process, which the next start recognises as stale and replaces.

## The dashboard, and stopping the server

**Server** in the toolbar opens a panel that describes the running program: its address (with a copy button), version, pid, uptime, resident memory, open tabs, the open repository, and the request limits it enforces. It reads `GET /api/server`, which, like every endpoint but `/api/health`, needs the session cookie.

The same panel has the one control that ends the program from the page: **Stop server**, behind a second click, calls `POST /api/shutdown` — which also needs this server's own `Origin` — and the server answers `{"ok":true,"stopping":true}` before exiting, so the page learns that the stop was accepted rather than seeing a dropped connection. The exit is the ordinary one: the lock file is removed and the process ends with code 0. The page then shows a "server stopped" screen with the command to start it again.

Both capabilities are advertised in `/api/health` (`server-info`, `shutdown`), and the shared UI shows the button only when they are there, so a backend without them — the Bun build in the parent folder — has no button and no endpoint to call.

Set `GIT_CLIENT_IDLE_EXIT_MS` if you want the server to die on its own after a period without requests (for example after a browser crash that never sent the goodbye). It is off by default because a long session with a static page would otherwise be killed.

## What the port does for a slow disk and a small machine

The work is Git's, so the port avoids starting Git processes and avoidable reads:

- one `git status` per refresh. The work-tree root and the remote list (with the resolved default branch) are cached, so a repository with a remote costs exactly one process, where the original runs two — and four to open a diff against three here.
- opening a diff asks Git about that path (`git status -- <path>`), not the whole tree.
- committing no longer runs a status first; Git itself refuses an empty index.
- the folder picker reads directories with `withFileTypes`, so a listing needs no `stat` per entry, and a UI file needs one `stat` rather than three syscalls.
- the UI is embedded in the executable. Hashed assets are served `immutable` for a year; `index.html` is `no-cache`, so a reload picks up a new build.
- large files are streamed at the client's pace with backpressure, not read into memory.
- nothing polls: the UI refreshes on window focus and after a mutation.

Optional Git settings that help on a spinning disk, none of which the program changes for you:

```sh
git config core.untrackedCache true    # per repository: remember which folders have no untracked files
git config core.fsmonitor true         # per repository, Git 2.37+: a daemon reports changes
git config feature.manyFiles true      # per repository: tuning for very large trees
```

The program never reads or writes your global Git configuration and never touches these settings; run the commands yourself if you want them. `core.untrackedCache` writes an extension into that repository's index, which is why it stays your decision.

## Commands

| Command                     | What it does                                                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `bun run dev`               | Run the server from source in Node.js, with Vite for the UI. Nothing is compiled                                                |
| `bun run check`             | Type check, and ask ScriptC whether everything can be compiled                                                                  |
| `bun test` (`bun run test`) | Test the executable over HTTP, security and lifecycle cases included                                                            |
| `bun run test:unit`         | Unit tests in Node.js                                                                                                           |
| `bun run test:dual`         | Run the unit tests in Node.js and as native code, and compare                                                                   |
| `bun run test:browser`      | Click through the UI in Chromium                                                                                                |
| `bun run test:original`     | Run the same HTTP tests against the Bun executable (port-only cases skip)                                                       |
| `bun run coverage`          | Show how much of the code ScriptC compiles statically                                                                           |
| `bun run build`             | Build the UI, then the executable                                                                                               |
| `bun run build:server`      | Only the executable; `patch:runtime` is part of it                                                                              |
| `bun run patch:runtime`     | Apply the pipelining fix to the runtime pack, on its own                                                                        |
| `bun run package`           | Pack `release/*.tar.gz` and `release/SHA256SUMS`                                                                                |
| `bun run release`           | Install, check, build, test, and pack                                                                                           |
| `bun run clean`             | Delete everything the build creates                                                                                             |
| `bun run benchmark`         | Compare the two executables. About 15 minutes, or 2 with `-- --quick`; see [the method](../comparison/benchmark-methodology.md) |

Bun runs the build scripts and the tests; it is never the runtime of the server. The test files have no `.test` in their names, so `bun test` in the parent folder does not run them. `bunfig.toml` asks for a two-minute per-test timeout, but Bun ignores it for these files: the three cases that measure memory over thousands of Git calls or a 300 MB file set their own timeout, and the rest finish in the default five seconds.

## How it differs from the original

The UI, the status parser, the preferences and the shared types are **one copy**: both builds compile `../src/ui` and `../src/shared`. What depends on Bun or Hono was replaced:

| Original             | Port                                                                | Why                                        |
| -------------------- | ------------------------------------------------------------------- | ------------------------------------------ |
| Hono and `Bun.serve` | `src/server/http.ts`, about 200 lines on `node:http`                | ScriptC 0.6.0 cannot compile Hono natively |
| `Bun.spawn`          | `node:child_process` in `git.ts`, `index.ts` and `folder-picker.ts` | Bun API                                    |
| `Bun.which`          | `src/server/which.ts`                                               | Bun API                                    |
| `Bun.file`           | `node:fs`                                                           | Bun API                                    |
| `--asset ./dist`     | `scripts/embed-ui.ts` turns the built UI into a TypeScript module   | ScriptC cannot embed files                 |

The executable contains the UI. It is built with `--node-islands=off --strip --optimization release`, so the build fails rather than running any part in an embedded Node.js.

Two things are new rather than replaced: the exit protocol and dashboard described above (`/api/hello`, `/api/bye`, `/api/server`, `/api/shutdown`, all announced in `features` in `/api/health`) and a patch to ScriptC's runtime pack that makes it answer several requests on one connection. `native/README.md` explains the patch, how to verify it and how to remove it when a later ScriptC release contains the fix. The React sources gained a small, feature-gated effect for the exit protocol; a Bun build without the feature is left alone.

## Known limitations

- **Cookies ignore the port.** A browser sends the session cookie to every server on `127.0.0.1`, whatever port it uses, so another local program can read it if you point your browser at it. This is true of the Bun version too; the cookie is HttpOnly and `SameSite=Strict`, the server is loopback-only, and the token is single-use and rotates.
- **Range requests** for UI files return the whole file.
- **`HEAD`** answers with the headers of a `GET` but no body, without a `content-length`.
- **Charset spelling:** `charset=UTF-8` in the original, `charset=utf-8` here.
- **File names with emoji** sort last instead of by code point, because ScriptC's `localeCompare` does not read the host locale.
- **Idle exit** is off by default; see above if you want it.
- **Linux x64 only.** `SCRIPTC_TARGET` can name another target, but none has been tried.
- ScriptC leaves compiler processes and the LLVM cache behind after a build to speed up the next one. To clean up: `pkill -f 'scriptc.*--keep-llvm'` if a build was interrupted, and `bun run clean` removes this project's caches.

The [test results](../comparison/functional-test-results.md) list every difference found, and the [report](../comparison/detailed-report.md) explains each one.
