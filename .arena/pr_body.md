A native text editor inside the Git client, the whole repository in the sidebar, and staging by hunk — built on Blood's `pkg/ui`, with the existing design language and no new dependencies. `comparison.md` in this branch is the full before/after review, including the measurements that went the wrong way.

## What it does

- **Files:** the sidebar lists every file Git knows about — tracked files plus untracked files Git does not ignore — folded into folders. Click a folder to open it, click a file to edit it. A changed file carries the same letter the change lists use.
- **Edit mode** replaces the patch in the diff panel with `pkg/ui`'s own editor (`ui.SharedDocument` + `v.editor`). Blood does typing, selection, clipboard, undo and redo; this repository adds no text engine. The editor is sized to the panel and `pkg/ui` scrolls its text to keep the caret in view, so typing never walks off screen.
- **`Ctrl+P`** opens a bounded in-app picker over the same file list that feeds the tree, and closes again when pressed a second time. **`Ctrl+W`** closes the file, **`Ctrl+Q`** quits, all through the unsaved-changes guard.
- **`Ctrl+S`** saves; a 700 ms debounce auto-saves and can be switched off. The header always spells the state out in words: *Saved*, *Unsaved changes*, *Saving*, *Save failed*.
- **Saving is safe.** Containment is re-checked on every save, the write goes through `AtomicFile` (explicit saves also fsync the file and its directory), the file's mode is kept, and line endings plus a UTF-8 BOM round-trip.
- **Outside changes win.** A file changed or deleted behind the app's back is reported as a conflict with Reload / Overwrite / Cancel instead of being overwritten. Stale auto-saves are rejected by document generation *and* revision.
- **Unsaved work is never dropped silently.** Switching file, closing the editor, closing the repository and quitting all ask first (only the title-bar close cannot be intercepted by this runner).
- **Staging by hunk.** Every hunk header in the diff has one button: *Stage hunk* on the unstaged diff, *Unstage hunk* on the staged one. It rebuilds a patch from Git's own file header plus that hunk and runs one `git apply --cached [--reverse]`, so Git decides whether the hunk still fits and the working tree keeps the rest. It is offered only for a modified tracked file with a complete diff; a new, deleted, renamed or binary file stays a whole-file stage.
- **Bounded loading.** 1 MiB, 16,000 lines, regular UTF-8 files only, symlinks refused, `binary`/`invalid_utf8`/`too_large`/`bad_path` each with their own reason. The tree reads 4,000 files and draws 400 rows, and says so when it stops.

## Performance

- **Opening a file copies nothing.** The read buffer is validated and taken over in place (`Bytes.into_str`); only a file with a BOM pays a copy to strip it. Previously a 1 MiB file was copied twice before it reached the editor.
- **A save copies once.** Serialization takes the buffer by value and `write_all` takes the `str` itself, so an LF file without a BOM is written back from the one owned copy, with no per-line work and no intermediate `Bytes`.
- **Auto-save no longer runs `git status`.** An auto-save fires on every typing pause; the header updates from the save result and the tree refreshes when the patch comes back on screen. Explicit `Ctrl+S` still refreshes.
- **One file list, no directory walk.** `git ls-files -z --cached --others --exclude-standard` feeds both the tree and the picker, so `.gitignore` is honoured by Git and the 40-line filesystem enumerator is gone. A refresh costs one `git ls-files` (~10 ms here); a save refolds the list in memory and spawns nothing.
- **The tree fold is linear:** a stack of open directories plus one collapsed prefix, so a folded directory costs one row and a `continue` per file beneath it — no recursion, no per-file ancestor walk.
- Cost of the whole branch: **4.015 MB against 3.965 MB on `main` (+0.050 MB, +1.25 %)**.

## Tests

Five editor tests, each able to fail on its own: line endings and a BOM round-trip; paths outside the repository are refused; non-text/oversized/missing files are refused with a reason; a save keeps the mode and never overwrites an external change; stale auto-saves are rejected. Four tree tests cover expansion, the collapsed-subtree skip, the row cap and the status badges — they are pure, so they need no window. Two hunk tests: the patch is built from the header plus one hunk, and staging one hunk of a two-hunk change leaves the other in the working tree (then unstaging restores the index). The file-list test proves `.gitignore` is honoured and untracked files appear. 38 tests in total.

### What the CI test step actually costs

CI prints `slowest tests`, which settled this: **the whole suite executes in about 200 ms**, and the rest of the step is compiling and linking the native test binary (`test verdict cache disabled: native link inputs could not be proved`). Consequences, all measured:

- Trimming the editor suite 18 → 5 does **not** shorten CI. It was done for readability; an earlier claim that it helped was wrong and is corrected in `comparison.md`.
- Merging the four test modules into one made it **worse** (19 s → 27 s with cold objects), so the modules stay.
- `--engine vm` was tried and dropped: it refuses 11 of the behavioural tests (`host effects require native execution`) and is ~80× slower on the ones it runs.
- The runner image was checked too. `ubuntu-26.04` ships a populated apt index (102 list files), so the `apt-get update` round trip is skipped there — but the job is not faster. Job totals overlap across images (1 m 35 s to 1 m 51 s on `ubuntu-24.04` alone); the one difference bigger than that noise is the release link, 20–24 s on 26.04 against 6–12 s on 24.04. `runs-on` stays `ubuntu-24.04`.

## Design system

No new styling and no new components. A tree row is the existing file row minus the per-row buttons: the same row style, `ICON_ROW`, `single_line_style`, `kind_color` and folder/chevron icons. The hunk action is `action_btn` on the diff's own hunk band, so it reads as part of the patch rather than as new chrome. The Files section head is `fold_head`, the fold that Changes and Staged already use. The picker, the unsaved guard and the conflict notice are unchanged.

## Self-review pass

1. The editor no longer guesses a line pitch for a canvas inside a scroll container — it fills the panel and follows the caret.
2. `Ctrl+W` / `Ctrl+Q` added with the unsaved guard; `Ctrl+P` toggles the picker instead of re-walking the tree; the help sheet lists them.
3. The editor header is the diff panel's two-row anatomy, with Save and close beside the file's identity.
4. Empty-state copy no longer claims a sidebar file picker that does not exist.
5. Auto-save is a ghost action with a check mark, so it never competes with the primary Save button.
6. A deleted file is a conflict with a way out, not a bare failure — found by a test, not by hand.
7. A staged hunk moves the selection to that file's row in its new section, so the panel does not jump to another file.
8. The tree asks Git for the file list instead of walking the directory, which also removes the enumerator the picker used.

## Verification

CI is green ([run 53144748779](https://github.com/fynks/git-client/actions/runs/53144748779)): `check`, `lint --dead`, Bandage `lint --fail-on warn` + `audit`, 38 tests, release build, and the 12 s Xvfb window smoke. The job is 1 m 44 s against 1 m 37 s on `main`, inside the run-to-run spread; the artifact is 4.015 MB (3.828 MiB).

`comparison.md` records the measurements, the deliberate behaviour changes, and the honest gaps: no syntax highlighting, `pkg/ui` does not route wheel/Page Up input into the editor, hunk staging covers modified tracked files only (no line-level staging), the sidebar's tree shares its height with the change lists, and the README screenshot predates the tree.
