# Git Client

A desktop Git client for reviewing changes, staging, committing, and syncing with a remote. Git does the work: the app runs Git commands and shows their results. It does not reimplement Git.

Written in [Blood](https://github.com/anomalyco/blood) 0.0.30, with Blood's `pkg/ui` for the window. Dark theme only, Breeze Dark colours, Lucide icons.

![Workbench: the file tree, staged and unstaged changes, and a diff](docs/screenshots/gui-workbench.png)


![Welcome screen](docs/screenshots/gui-welcome.png)

## Requirements

- Linux x86-64 (the only platform CI builds and tests)
- Blood 0.0.30 and Clang 19 or newer
- Git
- Window libraries: XCB, xkbcommon, Wayland, FreeType, HarfBuzz, Fontconfig
- wgpu-native v29.0.1.1 when building (CI links it statically into the executable)

The exact downloads and checksums are pinned in [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

## Build and run

```sh
blood check
blood lint --dead --entry git_client.main
blood test
blood build --release --opt=z --lto=full --strip-blame -o bin/git-client
./bin/git-client                 # reopens the last repository, if there is one
./bin/git-client /path/to/repo   # opens a repository
```

`bin/` holds the self-contained `git-client` executable. A CI artifact also carries `packaging/` — the desktop entry, the icons and `install-local.sh` — so a downloaded build installs, and shows its icon, with one command; release archives add `SHA256SUMS` beside it. No wgpu-native shared library is needed at runtime.

### Install a build for your user

A downloaded binary is just a file. A desktop finds a window's icon by matching its app id to an *installed* desktop entry, so running the archive's executable straight out of `~/Downloads` leaves the taskbar painting its own fallback glyph. `packaging/install-local.sh` puts the three pieces where the desktop looks:

```sh
packaging/install-local.sh ~/Downloads/git-client                 # into ~/.local
packaging/install-local.sh ~/Downloads/git-client --prefix /usr/local
```

It installs `git-client` into `PREFIX/bin`, the desktop entry into `PREFIX/share/applications` with `Exec=` pointing at that binary, and the PNG and SVG icons into `PREFIX/share/icons/hicolor`. The window's name is the app id (`Git Client` becomes `git-client` on Wayland, while the X11 class follows the executable), and the entry's `Icon=` and `StartupWMClass=` are what a taskbar matches to find the icon.

## Arch Linux installation

Each release publishes a native x86-64 Arch package alongside the portable Linux archive. Verify the downloaded assets, then install the package with pacman:

```sh
sha256sum -c SHA256SUMS
sudo pacman -U git-client-<pkgver>-<pkgrel>-x86_64.pkg.tar.zst
```

The package installs `/usr/bin/git-client`, a KDE-compatible desktop entry, hicolor icons, documentation, Git, and the required Linux window/graphics libraries. `kdialog` and `zenity` remain optional folder-picker integrations. Remove it with `sudo pacman -Rns git-client`.

The release workflow reads the version from the tested executable. When the application version is unchanged, it increments the Arch `pkgrel` from the package assets in previous releases; when the application version advances, `pkgrel` resets to `1`. This keeps pacman upgrades ordered without manually editing a release-only version.

| Option          | Effect                                 |
| --------------- | -------------------------------------- |
| `--version`     | Print the version                      |
| `--healthcheck` | Check that Git is available, then exit |
| `--help`        | Print usage                            |

## Accessibility

Every icon-only button carries an accessible name (`View.describe_label`), disabled ones report `DISABLED`, sections report whether they are expanded, the change list and the file tree report which row is selected, the file tree reports the whole path rather than the visible word, and the toast and the error notices are polite live regions.

## Keys

| Key          | Action                       |
| ------------ | ---------------------------- |
| `Ctrl+O`     | Open a repository            |
| `Ctrl+R`     | Refresh                      |
| `Ctrl+Enter` | Commit                       |
| `Ctrl+S`     | Save the file open in the editor |
| `Ctrl+F`     | Find in the open file        |
| `Ctrl+Shift+F` | Filter the file list       |
| `Ctrl+B`     | Show or hide the sidebar     |
| `Ctrl+Z`     | Undo in the editor           |
| `Ctrl+Shift+Z` | Redo in the editor         |
| `Ctrl+W`     | Close the file open in the editor |
| `Ctrl+Q`     | Quit                         |
| `?` or `Ctrl+/` | Keyboard shortcuts        |
| `Esc`        | Close the filter, then the find bar, then a dialog |

## What it does

- **Two bars, one band:** the pane tabs — **Explorer** and **Source Control**, two equal halves of the column — sit at the top of the panel column, directly above the lists they name, and the code pane's bar carries the repository in the middle of the window (name, dot, branch glyph, branch) with the actions that change what is open (Open, Clone, Close) borderless at its right. Both bars are the same height and the same surface, so the window keeps one band across its top edge. There is no activity strip: the window's left edge is the panel's own. Clicking the tab that is already open shuts the panel and the tabs move into the code pane's bar at the same height and the same side, so the switch is never lost — clicking either one brings the panel back. With nothing open the bar keeps only Open and Clone and the welcome screen takes the window. The ahead/behind counts belong to the git tab (the Commit button reads **Sync 2↓ 1↑**) and to the status bar, where the branch badge is also a second way into the branch list. The git verbs live in the Source Control panel they act on: the commit box, then Refresh, Fetch, Push and Pull as square icon buttons in one row — no captions, names announced — with the rule between the three that only read and Pull, the one that changes the working tree, and then the button that commits what was typed. Undo commit is not in the row: it is in the Commit button's caret, with the other ways to commit.
- **Sidebar:** two tabs, the way an editor puts them: **Explorer** and **Source Control**, splitting the column above the lists they name. The count of what is waiting is where the work is — the **Changes** head and the status bar's *n staged / n unstaged* — so the switch stays a switch. One pane at a time. Closing the panel moves the two tabs into the code pane's bar instead of hiding them, so the way back is always on screen; `Ctrl+B` does the same from the keyboard.
- **Files:** the Explorer tab lists every file Git knows about — tracked files and untracked files Git does not ignore — folded into folders. Click a folder to open it, click a file to edit it. A changed file carries the same letter the change lists use. `Ctrl+Shift+F`, or the magnifier beside the **Files** head, puts a filter bar above the list: it narrows the tree to the files whose path holds what you type, flattened and counted, with each match's change letter still on it, and `Esc` puts the tree back exactly as it was — folders open, scroll where it was.
- **Changes:** the Source Control tab has the staged and unstaged lists, the commit box and Stage all / Unstage all / Discard all. Stage, unstage, or discard each file, or all at once. Discard asks first, and it is named for what it does: **Discard all unstaged changes** restores the unstaged paths the list showed and leaves staged work and commits where they are.
- **A panel that keeps up:** on Linux the working tree is watched with `inotify`, so a file written by another program — or a commit made in a terminal — appears about half a second after the last write, and the change lists, the file tree and the diff are rebuilt only when that reading differs from the one on screen. `.git` and the folders builds fill (`node_modules`, `target`, `dist`, …) are never watched, a burst of writes is collapsed into one refresh, and the one-second timer still re-reads the tree every eighth beat as a backstop. On a host without `inotify` that timer is the mechanism. Nothing is reloaded while a dialog is open or a remote verb is running.
- **Smooth scrolling:** the code pane glides to where a wheel notch sent it instead of teleporting: VS Code's 125 ms cubic ease, with a way longer than two and a half screens cut short in the middle so the eye can follow it. Notches that land mid-glide are taken on from where the view is drawn, so they add up and a reversal turns around at once. A trackpad's own point deltas are passed straight through, `Alt` makes a notch five times as far, and every position is clamped to the document. The wheel lands on a plain wrap node around the field — `pkg/ui` does not route the wheel into the editor at all — and a notch takes the keyboard off the pane, because a focused field keeps its own scroll and would drop the write; a press in the text gives the keyboard back.
- **Find:** `Ctrl+F` opens a one-row find bar over the open file, right-aligned against its arrows: the query, where you are (`3 of 27`), and prev / next / close. `Enter` or an arrow walks the matches, each one selected and scrolled into view — an explicit move also puts the keyboard in the file, which is what paints the selection. There is no list of matches and no snippet to scan: `pkg/ui` paints one selection range and no decorations, so the editor is the highlight. The query is case-insensitive and the scan is bounded at 200 matches.
- **Commit:** one button, and it says what it will do. It reads **Commit** while there is staged work, becomes **Commit & push** or **Commit & sync** once the caret has been asked for that, and turns into **Sync** (with the ahead/behind counts) or **Publish branch** when there is nothing staged but the branch still owes its remote something. The button is only available when the commit can say something: something staged and a message typed, which is what VS Code waits for too — except when amending, where the box may be left empty because `git commit --amend --no-edit` keeps the message the commit already has. Sync and Publish ask for no message. The caret beside it lists every way to commit — Commit, Commit & push, Commit & sync, Amend the last commit — plus Stage all & commit, Discard all unstaged changes and Undo the last commit. The variant picked is remembered, so the button keeps its promise. Undo keeps the changes staged and puts the old message back in the box.
- **Diff:** shows the selected file, inline or side by side. Large diffs are capped, and the window says how many rows it shows. Every hunk header has a button — **Stage hunk** with **Revert hunk** on the unstaged diff, **Unstage hunk** on the staged one — and every changed line carries its own pair at the right edge: **Stage line** with **Revert line** on the unstaged diff, **Unstage line** on the staged one. **Revert hunk** runs that hunk's patch backwards over the file on disk, so the whole hunk leaves the working tree and the index is not touched; it asks first, because a hunk can be a hundred lines. `line_patch` rebuilds the hunk with every other change in it folded back into context, so one `git apply --cached [--reverse]` moves that line alone and its neighbours stay exactly where they were; a revert is the same patch run backwards over the file on disk, whole hunk or one line. A line a file ends on carries Git's `\ No newline at end of file` marker with it, so the last line of a file — with no trailing newline — stages and reverts like any other. In the split view the left cell's buttons name the removed line and the right cell's the added one, the way VS Code's gutter works. A reverted line does not ask first — it is one line, the toast says which — while a reverted hunk does, since a hunk is as big as the change made it; everything else in the file is untouched either way. Both are offered for a modified tracked file with a complete diff; a new, deleted, renamed or binary file is staged whole.
- **Edit:** open a file from the tree or with `Edit` on the diff title row, and close it again with `Ctrl+W`. Blood's native editor fills the diff panel and scrolls its own text to keep the caret in view: typing, selection, clipboard, undo and redo all come from `pkg/ui`. `Ctrl+S` saves to the working tree; auto-save writes a second after the last edit and can be switched off. The header always spells out the state: Saved, Unsaved changes, Saving, or Save failed. Files are opened only when they are regular UTF-8 files under the repository and at most 1 MiB; a symbolic link is refused. Line endings and a UTF-8 BOM are preserved, saves are atomic, and a file changed by something else is reported as a conflict instead of being overwritten. Unsaved edits are never dropped silently: switching files, closing the editor and closing the repository all ask first.
- **Sync:** fetch, pull (fast-forward only), and push (default branch only). The button that says Sync pulls only when the branch is behind and pushes only when it is ahead, so a branch that owes nothing costs no network wait. Every remote verb runs in a process of its own: `setsid` puts `git fetch`, `git pull` and `git push` in their own session, the window keeps drawing while the network answers, and a busy row says which verb is running and counts the seconds it has waited — one at a time. Its exit status comes back through a small hand-off folder a frame or two later, so a push that fails still says why. A sync is two of these, a pull and then a push. Five minutes of silence stops the count and says so rather than watching for ever, and closing the repository stops it at once.
- **Branches:** list, switch, and create.
- **Icons:** one Lucide glyph per concept, drawn from the vendored SVG paths at one of three sizes — `ICON_ROW` beside text, `ICON_BTN` inside a square button, `ICON_MARK` for the welcome mark — so a folder, a branch, a stage arrow or a close cross looks the same wherever it appears. `x` means close and nothing else; a switched-off toggle is a quiet label, not a cross.
- **Open and clone:** choose a folder with `kdialog` or `zenity`. Cancelling the dialog does nothing. The app's own folder browser opens only when neither is installed. In the clone dialog, typing a repository URL fills the destination with the repository name beside the last opened repository (for example `/home/ali/Github/git-client`); edit it freely or use **Browse destination**, and the manual path is kept.

The last opened repository is stored in `$XDG_CONFIG_HOME/git-client/config.json`, or `~/.config/git-client/config.json`.

## Project layout

| Path | Contents |
| --- | --- |
| `main.blood`, `gui.blood` | Entry point, window, update and draw code |
| `ops.blood`, `git.blood` | Git operations and command runner |
| `model.blood`, `status.blood`, `diff.blood` | Data types, status parsing, diff parsing, and the row text the diff pane draws |
| `editor.blood` | Editor document state, bounded loading, atomic saving, in-file search |
| `scroll.blood` | The code pane's smooth-scroll glide: the ease, the notch step, the clamp |
| `tree.blood` | The sidebar's file tree: Git's file list folded into rows |
| `icons.blood`, `icons/` | Lucide icons, embedded as SVG |
| `prefs.blood` | Stored preferences |
| `watch.blood` | The Linux `inotify` watcher over the working tree |
| `*_tests.blood` | Tests, run by `blood test` |
| `package.blood`, `package.lock` | Package manifest and locked dependencies |
| `packaging/` | Desktop entry, icons, the user-level installer, and the release-time Arch package builder |
| `docs/screenshots/` | Screenshots for this README |

## Continuous integration

[`CI`](.github/workflows/ci.yml) runs on every push to `main`, every pull request, and on demand. It:

1. Installs the pinned Blood, libraries, and Bandage, and checks the checksums.
2. Runs `blood check`, `blood lint --dead`, Bandage (`lint`, and `audit` on pull requests), and `blood test`.
3. Builds the release executable and runs `--version`, `--healthcheck`, and `--help`.
4. Starts the real window under Xvfb for 12 seconds.
5. Uploads `git-client-linux-x86_64`: the self-contained executable and `SHA256SUMS`.

A manual run can pass `bench: true`. That builds the same commit a second time at `--opt=3` instead of `--opt=z`, then times both from process start to the window's first painted frames — five runs each, same runner, same Xvfb, same software rasterizer — and reports the two means and the two sizes as run notices. `--bench-startup` is the flag that makes a binary do that: it opens the window, and the moment its first frame is drawn prints `startup_ms=<n>` on stderr and exits. Every CI run checks that this still works, so a broken benchmark cannot look like a slow build. The point is the ratio between the two builds of one commit, not the absolute number: a shared, virtualised runner says very little about how a window feels on a desk.

The first such run, on the commit that added it, reported `--opt=z` at 8,659,248 bytes and a 118 ms mean start, and `--opt=3` at 9,464,688 bytes and 110 ms: **9% more bytes for about 7% less wait**. Five runs each on a shared runner is a coarse instrument, so read the milliseconds as a ratio and the bytes as fact. `-Oz` stays the shipped configuration, because a 7% start on a runner that has no GPU is not worth 800 KB in every download.

[`Release`](.github/workflows/release.yml) runs on demand. It calls CI, then publishes the tested build as a tag named `YYYY-MM-DD-vN`, with `git-client-linux-x86_64.tar.gz`, a ready-to-install `git-client-<pkgver>-<pkgrel>-x86_64.pkg.tar.zst`, and `SHA256SUMS`. The package builder takes `pkgver` from the executable and derives `pkgrel` from the newest prior release package, even if newer releases contain only the portable archive.

## Known limitations

- Linux only. macOS and Windows are not built or tested.
- The editor is plain text: no syntax highlighting. `pkg/ui` does not route Page Up, Page Down or mouse-wheel events into its editor — the upstream `View.editor` doc for 0.0.30 says "internal wheel scrolling are not yet wired" — so the app handles the wheel itself: `scroll.blood` turns a mouse notch, which arrives as 120 points, into three lines and glides there over 125 ms, while trackpad deltas pass through point-for-point; every position is clamped to the document. A focused editor owns its scroll and ignores the pane's, so a wheel step clears the focus first — unconditionally, because the app cannot read which control holds the keyboard — and the glide's own tick retries the write until it lands, so a notch taken while the pane was focused still moves the view. Page Up and Page Down are still unwired upstream: clicking, the arrow keys and `Ctrl+Home`/`Ctrl+End` reach every line. IME composition works through the native shell, but the app cannot call `Scene.reconcile_document` from an app-level update, so a preedit in progress is settled by the next frame rather than remapped in place.
- `Ctrl+Q` asks before quitting with unsaved edits. Closing the window with the title-bar button still exits at once, because the window runner has no close hook to intercept; auto-save limits that to the last second of typing.
- The diff view clips very long lines at the pane edge so they do not wrap into the gutter. Open the file in an editor to read a line beyond the visible width.
- The working tree is watched with `inotify` on Linux, over the repository root and up to 512 directories below it, skipping `.git` and the build folders; events settle for half a second before `git status` is asked, and the timer re-reads the tree every eighth beat in case an event was missed. The watcher, and the timer behind it, begin on the window's first event: `pkg/ui` 0.0.30 has no startup message, so a window nobody has touched yet does not refresh on its own until the first pointer or key event. Remote verbs (`fetch`, `pull`, `push`) run in a process of their own, so the window keeps drawing while they wait on the network. Cloning still blocks, because it is creating the repository the window would be looking at.
- The file tree reads up to 4000 files and draws up to 400 rows at a time, and says when it stops. The Explorer tab is the tree's alone, so it gets the sidebar's whole height, while Source Control's two lists scroll together under the commit box.
- Hunk and line staging cover modified tracked files with a complete diff. A new file, a deletion, a rename and a binary change are staged whole. A truncated diff keeps the hunk button. A line that ends a file without a newline stages and reverts on its own, marker and all; the one line that still defers to the hunk button is the unpicked neighbour of such a line, where folding it would mean claiming the file ends in the middle. A line staged or reverted on its own is not undoable from the app: the line moves, and nothing keeps the version it replaced.
- Blood is pre-alpha and changes between releases. Pin the version.

## For contributors and agents

See [`AGENTS.md`](AGENTS.md) for the working rules, the review loop, and the open items.
