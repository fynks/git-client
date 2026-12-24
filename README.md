# Git Client

A local Git client for the terminal: review changes, stage and commit, fetch, pull and push, with Git doing the work. It is one native Linux executable compiled with Blood — no Node.js, no Bun, no server, no browser — that talks to your system `git` and draws with its own terminal UI.

| | |
| --- | --- |
| ![Main view](https://github.com/fynks/git-client/blob/arena/5a471938-git-client/blood/docs/tui-main.png?raw=true) | ![Commit editor](https://github.com/fynks/git-client/blob/arena/5a471938-git-client/blood/docs/tui-commit.png?raw=true) |

## Requirements

- **To run:** Linux x64 with glibc 2.29 or newer, Git 2.30 or newer, and a UTF-8 terminal with 256 colours (`xterm-256color` and kitty are what it is tested in). Nothing else: the executable links only to the system libraries.
- **To build:** the Blood toolchain (0.0.22) and system `git`, `gzip` and `sha256sum` for the release script.

## Build and run

```sh
cd blood
blood build                    # development build, ~14 s cold, ~0.1 s warm
sh build-release.sh            # check + --release --opt s --lto full + gzip + SHA-256
./gitclient                    # open the current folder if it is a repository
./gitclient ~/some/repo        # or name one, or use --dir PATH
```

There is nothing to install: copy the one file `gitclient` to a folder on your `PATH`. The release script prints the stripped size and its gzip; the release build is about 1.08 MB (502 KB gzipped).

| Option           | Effect                                        |
| ---------------- | --------------------------------------------- |
| `PATH`           | Open the repository at `PATH` (positional)    |
| `-d, --dir PATH` | Open the repository at `PATH`                 |
| `-h, --help`     | Show the help                                 |
| `-V, --version`  | Print the version (about 1 ms to exec)        |

Without a repository the welcome screen opens: type a path to open the current folder's repo, or a URL to clone into it.

## Keys

| Key | Action |
| --- | --- |
| `r` | Refresh (`git status` + visible diff) |
| `f` / `p` / `P` | Fetch / pull / push |
| `s` / `u` | Stage / unstage the selected file |
| `S` / `U` | Stage / unstage all |
| `Enter` | Move the selection between panels |
| `c` | Write a commit message (editor overlay; Ctrl+Enter or Enter commits, Esc cancels) |
| `C` | Commit now, using the message already written |
| `e` | Edit the selected file in your default editor |
| `o` | Open the repository folder in your default editor/file manager |
| `?` | Help overlay |
| `q` | Quit |

Tab, the arrows and the mouse work everywhere. The default editor resolves `$VISUAL`, then `$EDITOR`, then `xdg-mime` for `text/plain`, then `xdg-open`; it is launched detached, so the TUI keeps running while you edit. Terminal editors such as vim cannot take over the tty from a spawned child and are not supported by this launch path.

## How it is built

`blood/src` is small on purpose — the model layer is UI-agnostic and the UI is one file:

- `tuiapp.blood` — the whole interface: layout, overlays, keyboard and mouse handling, and the view models it renders from.
- `ops.blood` — every mutation (stage, unstage, commit, fetch, pull, push, clone) as an `OpOutcome` the UI can show.
- `gitproc.blood` — the system `git` subprocess wrapper: one process per refresh, no daemon.
- `status.blood` — `git status --porcelain=v2` parsing, ahead/behind and push/pull gating.
- `diff.blood`, `difflines.blood` — unified diff parsing and the hunk/line model the right panel renders.
- `prefs.blood` — last repository, per-user preferences.
- `editor.blood` — default-editor resolution and the detached launch.
- `tuibench.blood` — `blood bench` targets for frame construction, diff and status parsing, and view-model rebuild.

The frames are rebuilt from precomputed view models (one pass per status refresh, not per frame): splitting paths, formatting badges and counts all happen when the repository state changes, and a warm frame allocates nothing — verified with `std.perf.heap_allocs()` at 400 files and again with an 800-line diff on screen. `comparison.md` has the numbers and the method.

## Tests and benchmarks

```sh
blood test        # 51 tests: porcelain and diff fixtures, the hunk parser, the
                  # view models, commit gates, input routing, and an end-to-end
                  # commit against a scratch repository
blood bench       # 5 release benchmarks (-O3); --save NAME keeps a baseline
blood lint        # clean on all package code
```

The UI is driven headlessly by the same runtime that draws it, so the tests cover the real frame construction and the real key routing, not a mock.

## History

This repository began as a Bun program serving a browser UI, became a ScriptC-compiled server serving the same UI, and is now a Blood-compiled terminal client with the server removed. [`comparison.md`](comparison.md) records both transitions with their measurements; the server-era packaging under `packaging/` and the runtime-patch notes under `native/` belong to the ScriptC build and are kept for reference.
