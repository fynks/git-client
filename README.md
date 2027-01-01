# Git Client

A local Git GUI for the desktop: review changes, stage and commit, fetch, pull and push, all in the browser, with Git doing the work.

## Blood desktop client

The same workbench is also available as a native program written in [Blood](https://github.com/anomalyco/blood) 0.0.28. It lives in [`blood/`](blood/) and does not replace the browser client below. The TypeScript server and Preact UI stay, because they are the packaged desktop build this repository already ships.

The default front end is a desktop window built with Blood's `pkg/ui`. The terminal client remains available with `--tui`. The window uses the dark theme only, with Breeze Dark colours and Lucide icons.

![Blood desktop client showing staged and unstaged changes beside a diff](blood/gui-workbench.png)

![Blood desktop client welcome screen](blood/gui-welcome.png)

![Blood terminal client showing the same workbench](blood/screenshot.png)

### Build and run the Blood client

You need Blood 0.0.28, Clang 19 or newer, Git, and the Linux window libraries: XCB, xkbcommon, Wayland, FreeType, HarfBuzz, Fontconfig, and wgpu-native v29.

```sh
curl -fsSL https://blood-lang.org/install.sh | sh
export PATH="$HOME/.blood/bin:$PATH"

cd blood
blood check
blood lint
blood test
blood build --release --lto=thin -o bin/git-client
./bin/git-client              # desktop window; reopen the last repository if there is one
./bin/git-client /path/to/repo
./bin/git-client --tui        # terminal client
```

| Option          | Effect                                 |
| --------------- | -------------------------------------- |
| `--tui`         | Open the terminal client               |
| `--version`     | Print the version                      |
| `--healthcheck` | Check that Git is available, then exit |
| `--help`        | Print usage                            |

On Linux, **Open** asks `kdialog`, then `zenity`. If neither is installed, the window shows its own folder browser. Blood's `ui.desktop` file dialogs cover macOS and Windows only.

The window runs on X11, and on Wayland through the same Blood window host. If no window can be opened, the program says so and exits; `--tui` still works.

The last opened repository is stored in `$XDG_CONFIG_HOME/git-client/config.json`, or `~/.config/git-client/config.json`.

### Keys

| Key                | Action                                            |
| ------------------ | ------------------------------------------------- |
| `r`                | Refresh                                           |
| `o` / `c`          | Open or clone a repository                        |
| `f` / `p` / `P`    | Fetch, pull (fast-forward only), push             |
| `Enter` or `Space` | Stage or unstage the selected file                |
| `S` / `U`          | Stage all or unstage all                          |
| `d`                | Discard the selected change, after a confirmation |
| `m`                | Write the commit message; `Ctrl+Enter` commits    |
| `a`                | Amend the last commit                             |
| `b`                | Switch or create a branch                         |
| `h` / `z`          | Show history or the stash                         |
| `Ctrl+Shift+P`     | Command palette in the desktop window             |
| `Ctrl+P`           | Command palette in the terminal client            |
| `?`                | Shortcut list                                     |
| `q`                | Quit                                              |

Diffs are loaded only for the selected file, and Git output is capped so a large tree cannot fill memory. Status, remotes and the last repository are cached between refreshes.

---

The browser client follows. The server is one native Linux executable — compiled with [ScriptC](https://scriptc.dev), no Node.js or Bun inside it — that serves a Preact UI on `127.0.0.1` and keeps running until you stop it.

Installing it on EndeavourOS is one page: [`packaging/INSTALL.md`](packaging/INSTALL.md). [`comparison.md`](comparison.md) compares this build with the Bun one the repository started with, measured the same day, the same way.

## Requirements

- **To run:** Linux x64 with glibc 2.29 or newer, Git 2.30 or newer, and a browser. Nothing else: the executable links only to libc, libm, libdl and libpthread.
- **To build:** [Bun](https://bun.sh) 1.5 or newer (tooling only — it never runs the server) and about 1.4 GB of disk space. ScriptC, TypeScript, Vite and the linker (zig) are pinned packages, so no C compiler is needed.

## Build and run

```sh
bun install --frozen-lockfile
bun run build                 # UI first, then the executable; patches the runtime pack
./release/git-client
```

This opens the browser. To install it, copy the one file `release/git-client` to a folder on your `PATH`; `packaging/` has an optional desktop entry and systemd service, and `bun run package` writes a tarball with SHA-256 sums.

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

The launcher token in the URL is exchanged, once, for an HttpOnly `SameSite=Strict` cookie that lasts 7 days, and the page then drops it from the address bar. If the cookie expires or is deleted, run `git-client` again: the running server's lock file holds the next unspent token, readable only by you, and the new launch opens the browser with it. No restart is needed. Every endpoint but `/api/health` needs the cookie, and every mutation also needs an `Origin` this server answers as.

## Staying up like a service

The server does not exit when browser tabs close. A tab announces itself (`POST /api/hello`) and says goodbye when it is hidden (`navigator.sendBeacon("/api/bye")`) so the dashboard can show how many tabs are open, but the server keeps running until you stop it from the **Server** panel or send `SIGINT`/`SIGTERM` (for example with `systemctl --user stop git-client.service`). Closing the browser and opening the URL again just reconnects to the same server.

For a bookmark that survives restarts, use a fixed port: the systemd service in `packaging/` sets `GIT_CLIENT_PORT=4317`, while a plain `git-client` takes any free port.

The lock file is removed by the exit handler, so a crash leaves at most a lock that names a dead process, which the next start recognises as stale and replaces.

## The dashboard, and stopping the server

**Server** in the toolbar opens a panel that describes the running program: its address (with a copy button), version, pid, uptime, resident memory, open tabs and the open repository. It reads `GET /api/server`, which, like every endpoint but `/api/health`, needs the session cookie.

The same panel has the one control that ends the program from the page: **Stop server**, behind a second click, calls `POST /api/shutdown` — which also needs this server's own `Origin` — and the server answers `{"ok":true,"stopping":true}` before exiting, so the page learns that the stop was accepted rather than seeing a dropped connection. The exit is the ordinary one: the lock file is removed and the process ends with code 0. The page then shows a "server stopped" screen with the command to start it again.

Both capabilities are advertised in `/api/health` (`server-info`, `shutdown`), and the UI shows the button only when they are there.

## What it does for a slow disk and a small machine

The work is Git's, so the server avoids starting Git processes and avoidable reads:

- one `git status` per refresh. The work-tree root and the remote list (with the resolved default branch) are cached, so a repository with a remote costs exactly one process, and a diff three instead of four.
- opening a diff asks Git about that path (`git status -- <path>`), not the whole tree.
- committing does not run a status first; Git itself refuses an empty index.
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

| Command                 | What it does                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------ |
| `bun run dev`           | Run the server from source with Bun, with Vite for the UI. Nothing is compiled       |
| `bun run check`         | Type check, and ask ScriptC whether everything can be compiled                       |
| `bun run test`          | The unit rules and the executable driven over real HTTP: 39 cases, under a second    |
| `bun run test:browser`  | Click through the UI in Chromium: 7 cases, end to end                                |
| `bun run coverage`      | Show how much of the code ScriptC compiles statically                                |
| `bun run build`         | Build the UI, then the executable                                                    |
| `bun run build:server`  | Only the executable; `patch:runtime` is part of it                                   |
| `bun run patch:runtime` | Apply the pipelining fix to the runtime pack, on its own                             |
| `bun run package`       | Pack `release/*.tar.gz` and `release/SHA256SUMS`                                     |
| `bun run package:arch`  | Build the Arch Linux package `release/*-x86_64.pkg.tar.zst` (needs `bsdtar`, `zstd`) |
| `bun run icons`         | Regenerate every PNG icon from `src/ui/public/favicon.svg`                           |
| `bun run release`       | Install, check, build, test and pack                                                 |
| `bun run clean`         | Delete everything the build creates                                                  |

Bun runs the build scripts and the tests; it is never the runtime of the server. There are three test files and no more: `test/unit.ts` (the rules worth pinning down — Git output parsing, cookie and origin checks), `test/server.ts` (the compiled executable driven over real HTTP against real repositories) and `test/browser/ui.ts` (the real UI in Chromium). `test/harness.ts` is the launcher they share.

## How it is built

`src/server` is seven files: `http.ts` (node:http, replies as a discriminated union), `app.ts` (one dispatch function over a table of routes, and the handlers), `repo.ts` (porcelain parsing, status, diffs, preferences), `git.ts` (child processes, error messages, the per-repository queue), `security.ts` (token, cookie, Host and Origin rules, CSP), `ui.ts` (the embedded UI, the file server, the folder dialog) and `index.ts` (flags, the single-instance lock, presence, the browser launch). `src/ui` is the Preact front end; `src/shared` holds the types both use. ScriptC cannot compile Bun or Hono, so what those provided was replaced:

| Replaced             | With                                                              | Why                                        |
| -------------------- | ----------------------------------------------------------------- | ------------------------------------------ |
| Hono and `Bun.serve` | `src/server/http.ts`, about 200 lines on `node:http`              | ScriptC 0.6.1 cannot compile Hono natively |
| `Bun.spawn`          | `node:child_process` in `git.ts`, `index.ts` and `ui.ts`          | Bun API                                    |
| `Bun.which`          | a `PATH` scan in `git.ts` and `ui.ts`, run once per lookup        | Bun API                                    |
| `Bun.file`           | `node:fs`                                                         | Bun API                                    |
| `--asset ./dist`     | `scripts/embed-ui.ts` turns the built UI into a TypeScript module | ScriptC cannot embed files                 |

The executable contains the UI. It is built with `--node-islands=off --strip --optimization release`, so the build fails rather than running any part in an embedded Node.js. `bun run check` passes `--fail-on=type-claims` to ScriptC as well: untrusted JSON (preferences and the lock file) is validated field by field instead of cast, so 100% of statements compile statically with zero unverified type claims.

One thing is a patch rather than a replacement: ScriptC 0.6.1 still answers only the first of several requests that arrive on one connection. `scripts/runtime-patch.ts` fixes the runtime pack before every build, verifying the source hash before and the object hash after; `test/server.ts` puts three pipelined requests on one socket, so a build without the patch fails the suite; `native/README.md` explains the patch, how to verify it and how to remove it when a later ScriptC release contains the fix.

## Known limitations

- **Cookies ignore the port.** A browser sends the session cookie to every server on `127.0.0.1`, whatever port it uses, so another local program can read it if you point your browser at it. The cookie is HttpOnly and `SameSite=Strict`, the server is loopback-only, and the token is single-use and rotates.
- **Range requests** for UI files return the whole file.
- **`HEAD`** answers with the headers of a `GET`, `content-length` included, and no body.
- **Charset** is spelt `charset=utf-8`.
- **File names with emoji** sort last instead of by code point, because ScriptC's `localeCompare` does not read the host locale.
- **Linux x64 only.** `SCRIPTC_TARGET` can name another target, but none has been tried.
- ScriptC leaves compiler processes and the LLVM cache behind after a build to speed up the next one. To clean up: `pkill -f 'scriptc.*--keep-llvm'` if a build was interrupted, and `bun run clean` removes this project's caches.

## The Bun implementation

This repository began as a Bun program, compiled ahead of time with `bun build --compile --aot`. It was removed at the author's request and this build took its place; [`comparison.md`](comparison.md) is the one document that compares the two, and the Bun code is in the git history, up to the commit before this one.
