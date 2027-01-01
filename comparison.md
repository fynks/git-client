# Comparison: file editor branch vs. `main` (`a0291c1`)

This is the second review of the editor work on `arena/0f1496b5-git-client`, after the
performance pass, the design-system pass and the test trim. Everything below is measured
from CI on this branch (last run `53144748779`, green) against the last `main` build
(`53110642548`), or is a direct code-level comparison. Nothing here is estimated unless it says
so. Section 5a is the second pass: the file tree and hunk staging, which came after the
measurements in sections 3 and 4 and updates their numbers.

## 1. What the branch adds

| | `main` | this branch |
| --- | --- | --- |
| Viewing changes | diff only | diff, plus a real text editor in the same panel |
| Opening a file | — | `Edit` on the diff title row, or `Ctrl+P` over a repo-wide picker |
| Saving | — | `Ctrl+S`, plus a 700 ms debounce that can be switched off |
| Unsaved work | — | never dropped: switching file, closing the editor, closing the repo all ask first |
| Outside change | — | detected before the write; offered Reload / Overwrite / Cancel |
| File types | — | regular UTF-8 files inside the repo, ≤ 1 MiB, symlinks refused |
| Finding a file | filter over changed files | a foldable tree of every file Git knows, plus `Ctrl+P` |
| Staging | whole file | whole file, or one hunk from its header row |

The editor is `pkg/ui`'s own editor (`ui.SharedDocument` + `v.editor`); no text buffer,
caret, selection or clipboard code was added to this repository.

## 2. Code

```
 README.md          |   12 +-
 diff.blood         |   41 ++
 editor.blood       |  475 +++++++++++++
 editor_tests.blood |  279 +++++++++++++
 gui.blood          | 1164 ++++++++++++++++++++++++++++++++++++-----
 ops.blood          |   38 ++
 ops_tests.blood    |  108 +++++
 package.blood      |    2 +
 tree.blood         |  201 ++++++++
 9 files changed, 2205 insertions(+), 115 deletions(-)
```

* `tree.blood` (201 lines) is the sidebar's tree: it folds Git's sorted file list into rows, keeps
  the expanded set, and reports the change Git has for each path. Pure, so its tests need no
  window and no repository.
* `editor.blood` (475 lines) holds every decision about loading and saving: path containment,
  binary/oversize refusal, newline and BOM detection, serialization, conflict stamps, the save
  itself and the file enumeration for the picker. `gui.blood` only routes messages and draws.
* Two new direct dependencies, `ui.doc` and `ui.authority`, both pinned in `package.lock` to
  `refs/tags/v0.0.30` so `blood pkg fetch` is reproducible.
* `gui.blood` grew by more than the feature strictly needs because the update and draw paths
  were split while adding it: `apply_editor_change`, `arm_autosave`, `dismiss_overlays`,
  `open_repo_guarded`, `close_repo_guarded`, `close_editor_guarded`, `refresh_gui`,
  `leave_edit_mode`, `refilter_picker`, `draw_status_bar`, `draw_editor_overlays`. That is why
  `gui_update` and `gui_draw` did not get harder to review even though they gained 20 messages.

## 3. Binary size

| build | bytes | MB (10⁶) | MiB (2²⁰) |
| --- | --- | --- | --- |
| `main` CI artifact (`53110642548`) | 3,964,818 | 3.965 MB | 3.781 MiB |
| this branch CI artifact (`53144748779`) | 4,014,503 | **4.015 MB** | **3.828 MiB** |
| delta | +49,685 | **+0.050 MB (+1.25 %)** | +0.047 MiB |

The executable is still 4 MB: the editor widget, the document history, the file tree and the
hunk staging cost about 1 % of it. Of the 49,685 bytes, the editor is 41,491 (measured before the
tree landed) and the file tree plus hunk staging are the remaining 8,194. For reference the last
release artifact of `main` measured 3,965,211 bytes (3.965 MB).

## 4. CI wall time

Same workflow, same runner class, warm object cache.

| step | `main` | this branch | delta |
| --- | --- | --- | --- |
| Check | 4 s | 3–5 s | 0 to +1 s |
| Lint (`blood lint --dead`) | < 1 s | 1 s | 0 |
| Bandage | < 1 s | < 1 s | 0 |
| Test | 9 s | 16–40 s (object cache decides) | **+7 to +31 s** |
| Build | 12 s | 8–12 s | −4 to 0 s |
| Headless GUI smoke (Xvfb) | 12 s | 12 s | 0 |
| Install the window libraries | 19–33 s | 23–31 s | 0 |
| **job total** | **~1 m 37 s** | **1 m 35 s – 1 m 51 s** | **0, inside run-to-run noise** |

### The Ubuntu 26.04 runner

The obvious question is whether a newer image makes the apt step cheaper, since it is the
second largest step. CI was run on `ubuntu-26.04` twice, with a probe step first:

```
os: Ubuntu 26.04.1 LTS
apt lists: 102 entries                          <- 24.04 ships no usable index
clang: Ubuntu clang version 21.1.8 (6ubuntu1)   <- 24.04 ships Clang 18
clang-19: MISSING, but a candidate in the index
unzip, xvfb, libvulkan1: installed
libxcb1-dev, libxcb-randr0-dev, libxkbcommon(-x11)-dev, libwayland-dev,
libfreetype-dev, libharfbuzz-dev, libfontconfig-dev, mesa-vulkan-drivers: MISSING
```

So the answer to the apt question is yes: on 26.04 the index is populated, the install
resolves against it, and the `apt-get update` round trip is skipped. The window libraries
are still absent, though, so the install itself cannot go away. And the job is not faster:

| image | apt step | Build (release link) | Test | job total |
| --- | --- | --- | --- | --- |
| `ubuntu-24.04` (5 runs) | 19–35 s | 6–12 s | 16–40 s | 1 m 35 s – 1 m 51 s |
| `ubuntu-26.04` (1 run) | 29 s | 20 s | 21 s | 1 m 39 s |
| `ubuntu-26.04`, no `clang-19`, image's Clang 21 (1 run) | 38 s | 24 s | 23 s | 1 m 53 s |

Read that table against itself before drawing a conclusion: the same workflow on the same
image ranges over 16 s of job total (1 m 35 s to 1 m 51 s, `53126276507` and
`53126495091`), and the apt step alone ranges 19–35 s, because apt and the runner's disk
are what they are. **The only difference larger than that noise is the release link**: 20–24 s
on 26.04 in both runs against 6–12 s on 24.04 in five. The Test step is the noisiest (16–40 s
on 24.04 depending on whether its objects came back from the cache) and is not evidence either
way.

So: no gain from 26.04, and the step that should have got cheaper (the apt refresh) is worth
less than what the link costs there. Two runs against five is thin, so this is reported as
*no gain observed* with one consistent regression, not as a general claim that 26.04 is slow.
`runs-on` stays `ubuntu-24.04`, and the apt script keeps the index-first order so that the
same file is correct on either image. Dropping `clang-19` (the image already has Clang 21 and
`pkg/ui` asks for "Clang 19 or newer") measured worse still, and a compiler that comes with
the image changes with the image's weekly update, so `clang-19` stays installed and pinned
with `update-alternatives`.

## 4a. Where the test time actually goes

CI now prints `slowest tests` (`blood test --slowest 10`), which settles the question:

```
ok listed=0 picked=31 executed=31 passed=31
slowest tests:
  35 ms  stage, unstage, commit and diff against a temporary repository
  27 ms  branches can be created and switched
  ...
   3 ms  a save keeps the mode and never overwrites an external change
```

**All 31 tests together execute in about 160 ms.** The rest of the 16–27 s step is compiling and
linking the native test binary, and Blood says so itself:
`test verdict cache disabled for .: native link inputs could not be proved`.

That has three consequences, and two of them contradict what an earlier draft of this file
claimed:

1. **Cutting tests does not cut CI time.** The editor suite was trimmed from 18 tests to 5 for
   readability and because the rest were duplicating each other; it saved about 0 s of CI.
2. **Merging the four test modules into one makes it worse**, not better. Measured with cold test
   objects: four modules 19 s, one module 27 s. `blood test` links one binary per test module, and
   one big link costs more than four smaller ones. The experiment was reverted; the modules stay.
3. **The only real lever is the linked graph**, which is `pkg/ui` plus this package. It is not
   something this branch can shrink, so the step is left at what the code costs and the numbers
   are published instead of guessed at.

The suite itself: five editor tests, each able to fail on its own — line endings and a BOM
round-trip; paths outside the repository are refused; non-text/oversized/missing files are
refused with a reason; a save keeps the mode and never overwrites an external change; stale
auto-saves are rejected and the picker stays bounded. Pure helpers are asserted inside those
five rather than becoming separate test functions.

## 4b. Other CI work

* `blood test --slowest 10` stays in the step: it costs nothing and turns this analysis into
  something the next person can read from the job log.
* The apt step tries to install from the image's own package index first and only refreshes the
  index when that cannot resolve. **No gain on 24.04**: that image ships no usable index, so the
  fallback path runs every time. It does pay off on 26.04, which ships one — but 26.04 loses more
  in the link than it gains there (see "The Ubuntu 26.04 runner" above). Left in because it is
  correct on both images and costs nothing when the index works.
* The apt cache key names the image (`apt-ubuntu-24.04-<workflow hash>`) instead of the codename:
  a `.deb` cached against another Ubuntu release is not the archive the image asks for.
* `blood test --engine vm` was tried and dropped. The VM engine cannot run 11 of the 31 tests at
  all — `host effects require native execution`, which is every test that touches the filesystem
  or Git — and the tests it *can* run are slower there (about 250 ms each against 3 ms native).
  A step that refuses a third of the suite is worse than a step that takes 20 s.
* Not done on purpose: `blood check` stays a separate step (the test binary does not link
  `main.blood`'s entry path, so it is not redundant); the smoke test stays at 12 s (it is the
  only end-to-end check that the window opens); the three caches stay separate (merging them
  would invalidate the immutable tooling cache whenever application code changes).

## 5. Hot paths

What a keystroke, a save and a picker filter now cost. These are code-level statements, not
timings: the sandbox has no Blood toolchain, so per-frame numbers are measured only by the
12 s headless smoke run passing, not by a profiler.

**Opening a file.** Read (one buffer), `Bytes.into_str` (validate in place, **no copy**),
`binary_bytes` (one pass), `detect_newlines` (one pass), `normalize_to_lf` (one SIMD `find_byte`,
returns the same buffer when the file is already LF). A file without a BOM is therefore opened
with zero copies; previously it was copied twice, up to 2 MiB of `memcpy` for a 1 MiB file. A BOM
costs the one copy that strips it.

**A keystroke in the editor.** `GuiMsg.EditorChanged` → `apply_editor_change` →
`doc.apply_change` (the `pkg/ui` document, O(edit)) → set three fields → arm one timer.
No `git` process, no document copy, no diff rebuild. Previously the same message arm held the
body inline, so it re-tested the same conditions twice.

**A save.** One owned copy of the buffer (`doc.text().to_owned()`), one serialization pass, and
one `git status` **only for explicit saves**. The text is serialized in place — `write_all` takes
the `str` itself, so there is no intermediate `Bytes` copy — and the serializers were rewritten
to make one allocation for the whole file:

* LF without a BOM: no byte pass at all,
* LF with a BOM: one string build,
* CRLF or CR: a single `Vec<u8>` pass with `push_bytes([13,10])` per line break, instead of the
  previous `split`/`join` that allocated once per line.

`refresh_after_save` also replaced `reload_gui` on the four save paths: a save updates the Git
status and only reloads the diff when the patch is actually on screen. **Auto-saves no longer run
`git status` at all** — an auto-save fires on every typing pause, and a status subprocess plus a
full status parse on each pause is a visible hitch; the header is updated from the save result
instead, and the tree is refreshed when the patch comes back on screen (`leave_edit_mode` now
calls `reload_gui`). Editing therefore costs one `git status` per explicit save, and none while
typing.

**Selecting a file while editing.** `.Select` no longer runs `git diff` while the editor fills
the panel; leaving Edit mode loads the patch. Clicking through the sidebar in Edit mode is now
free of subprocesses.

**A picker keystroke.** `filter_repo_files` borrows the enumerated file list instead of
receiving a deep copy of up to 2,000 strings, so a keystroke copies only the matches. Rows are
capped at 24 (down from 60), icons/rows drawn from the same helpers as the sidebar.

**Idle.** Editing does not pay for the diff view at all: `draw_editor_panel` returns before the
2,000-row diff rebuild, so scrolling and typing never touch the patch parser.

## 5a. The workbench pass: every file, and hunks

The editor could only be reached from a change or from `Ctrl+P`. The sidebar now carries the
repository itself, and the diff can be staged a hunk at a time.

**The file tree.** `git ls-files -z --cached --others --exclude-standard` is the list: tracked
files plus untracked files Git does not ignore. Git decides what a repository file is, so
`.gitignore` is honoured without this app parsing it, and the directory-walking enumerator the
picker used (`list_repo_files`, 40 lines) is gone. Both the tree and `Ctrl+P` read the one list.

`tree.blood` folds that sorted list into rows: a directory becomes one row and contributes its
children only when its path is in the expanded set. The fold is a stack of open directory paths
plus one remembered collapsed prefix, so a folded directory costs one row and one `continue` per
file under it — no per-file ancestor walk, and no recursion. It is pure, so the tests cover
expansion, the collapsed-subtree skip, the row cap and the status badges without a window.

The tree is bounded twice: 4000 files are read, 400 rows are drawn, and the panel says so
instead of truncating silently. Each row is a view per frame, which is why the row cap exists.

A changed file shows the same letter the Source Control list uses, work-tree kind first: a path
that is both staged and modified shows the modification, because that is what the file is now.
The git state is one lookup over `status.files` while folding, so the two views cannot disagree.

The tree is refolded on a refresh, on an expand click and on a filter keystroke — all in memory.
Only a refresh asks Git for the list; a save refolds the list it already has, so an explicit save
still costs one `git status` and no more than before.

**Hunk staging.** Every hunk header in the diff carries one button: *Stage hunk* on the unstaged
diff, *Unstage hunk* on the staged one. `hunk_patch` rebuilds a patch from the file header Git
wrote plus that one hunk, and `apply_index_patch` runs a single
`git apply --cached [--reverse] --whitespace=nowarn`, so Git decides whether the hunk still fits
and the working tree keeps its own copy of the change either way. After the command the selection
is re-pointed at the same path in the section the hunk moved into, so the panel does not jump to
another file.

The button is offered only when it is honest: a modified tracked file, with a complete diff (not
truncated, not a binary preview). A new file has no index entry to patch piecewise, and a deleted
or renamed path is a whole-file change; those keep the file-level button. Line-level staging is
not implemented and is not claimed.

Cost: `+8,194 B` of executable (4.015 MB in total, `+0.050 MB` over `main`), one `git ls-files`
per refresh (~10 ms on this repository), and no new test-module link.

## 6. Design system

Every new element is built from the components the app already had; nothing new was styled
from scratch, and the only new colours are the existing `color_ok/warn/bad/muted` roles.

| element | built from |
| --- | --- |
| editor header | the diff panel's own two-row anatomy: a `COMPACT_H` title row (`single_line_title_style`, `single_line_style`, `spacer`, `action_btn`, `icon_btn`) and a `COMPACT_H` meta row (`text_style`, `action_btn`, `spacer`) |
| line count | muted meta text, the same slot the diff meta row uses for kind, side and counts |
| save state | `save_state_label` words + `save_state_color` role colour, never an icon alone |
| Save button | `action_btn` when the buffer is dirty, `draw_button(.Disabled)` when it is not |
| conflict notice | `notice(...)` with the warn tint, plus `action_btn` row |
| empty state | `lucide_icon` + muted label + `button`, same shape as the clean-tree and no-selection states |
| file picker | `ui.kit.dialog` + `field` + `scroll` + `list_btn` + `empty_row` |
| unsaved guard | `ui.kit.dialog` + `button(.Secondary/.Danger/.Primary)` |
| status bar | `draw_status_bar`, extracted so the key hint can name `Ctrl+P` |

Deliberate consistency choices: 28 px compact actions inside the panel and 32 px controls in
dialogs (matching the existing diff header and dialogs), muted secondary text for the folder
and hints, and the state spelled out in words because the header is where a user looks after a
save. The header was first written as one crowded row; the review pass split it into the same
two rows the diff panel uses, so the primary action (Save) and the close button sit with the
file's identity while auto-save, reload and the view switch sit in the meta row.

## 7. Behaviour that changed on purpose

* A save now checks the working tree **before** containment. A file deleted behind the app's
  back is reported as a conflict with Reload/Overwrite/Cancel instead of a plain failure with no
  way out. (This was found by a test, not by hand.)
* `EditorModeEdit` disappeared; the diff title row's `Edit` action goes through the same
  `enter_edit_mode` as the toggle, which is what always happened in practice.
* The status bar names `Ctrl+P` whenever a repository is open.
* `Ctrl+W` closes the file and `Ctrl+Q` quits, both through the unsaved-changes guard; `Ctrl+P`
  now closes the picker when it is already open instead of walking the tree again.

## 8. What is still not done

* No syntax highlighting, and `pkg/ui` does not route wheel or Page Up/Page Down into the
  editor. The editor is therefore sized to the panel and follows the caret, so every line is
  reachable by click and keyboard but not by wheel. Documented in `README.md` under
  *Known limitations*.
* Closing the window with the title-bar button exits without the unsaved-changes guard: the
  window runner exposes no close hook (`run` has draw and update only). `Ctrl+Q` is guarded, and
  auto-save bounds the exposure to the last 700 ms.
* Saving is atomic and durable for explicit saves (fsync of file and directory) and fast
  (rename only) for auto-saves. There is no crash-recovery journal beyond that.
* The test step now dominates CI. If that becomes annoying, the next step is to share one
  temporary directory across the five editor tests rather than to cut coverage.
* Verification gap: the editor's draw and input routing (the `pkg/ui` editor attached to the
  right window, panes armed, changes arriving as messages) is not asserted by a test. The
  editor's own state machine is tested; the wiring is covered only by the 12 s window smoke,
  which draws but does not type. Closing that gap properly needs a headless scene harness for
  `GuiApp`, which this branch does not add.
* The sidebar's Files section shares the free height with the Changes list, so on a short window
  neither is tall. The row cap (400) and the filter are the way through a large repository; a
  drag handle between the two sections is not implemented.
* Hunk staging handles modified tracked files only. A new file, a deletion, a rename and a binary
  change are staged whole, and line-level staging does not exist.
* Entering Edit mode does not move keyboard focus into the text; the first click does. `pkg/ui`
  builds widget ids from the tree path, so the app cannot name the editor's id for `Cmds.focus`
  without depending on an internal path.
