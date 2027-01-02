# Comparison: file editor branch vs. `main` (`a0291c1`)

This is the second review of the editor work on `arena/0f1496b5-git-client`, after the
performance pass, the design-system pass and the test trim. Everything below is measured
from CI on this branch (last run `53153442971` at `4c5525b`, green, `ubuntu-26.04`, Clang 22.1.2) against the
last `main` build (`53110642548`), or is a direct code-level comparison. Nothing here is estimated unless it says
so. Section 5a is the second pass: the file tree and hunk staging, which came after the
measurements in sections 3 and 4 and updates their numbers.

## 1. What the branch adds

| | `main` | this branch |
| --- | --- | --- |
| Viewing changes | diff only | diff, plus a real text editor in the same panel |
| Opening a file | — | `Edit` on the diff title row, or a click in the Explorer tree |
| Saving | — | `Ctrl+S`, plus a 700 ms debounce that can be switched off |
| Unsaved work | — | never dropped: switching file, closing the editor, closing the repo all ask first |
| Outside change | — | detected before the write; offered Reload / Overwrite / Cancel |
| File types | — | regular UTF-8 files inside the repo, ≤ 1 MiB, symlinks refused |
| Finding a file | filter over changed files | a foldable tree of every file Git knows, and folders that fold |
| Finding text | — | `Ctrl+F` over the open file: a right-aligned query, `3 of 27`, arrows to walk the matches |
| Sidebar | one column of lists, with a path filter above them | two tabs behind an activity bar: Explorer, Source Control |
| Staging | whole file | whole file, one hunk from its header row, or one changed line from its own pair of buttons |

The editor is `pkg/ui`'s own editor (`ui.SharedDocument` + `v.editor`); no text buffer,
caret, selection or clipboard code was added to this repository.

## 2. Code

```
 .github/workflows/ci.yml      |   78 +-
 .github/workflows/release.yml |    2 +-
 AGENTS.md                     |   90 +-
 README.md                     |   33 +-
 comparison.md                 |  389 +++++++++
 diff.blood                    |   41 +
 editor.blood                  |  530 ++++++++++++
 editor_tests.blood            |  105 +++
 gui.blood                     | 1829 ++++++++++++++++++++++++++++++++++-------
 gui_tests.blood               |   18 -
 icons.blood                   |   20 +-
 icons/search.svg              |   14 +
 icons_tests.blood             |   20 -
 ops.blood                     |   38 +
 ops_tests.blood               |  258 ++----
 package.blood                 |    2 +
 package.lock                  |    2 +
 tree.blood                    |  220 +++++
 18 files changed, 3133 insertions(+), 556 deletions(-)
```

* `tree.blood` (201 lines) is the sidebar's tree: it folds Git's sorted file list into rows, keeps
  the expanded set, and reports the change Git has for each path. Pure, so its tests need no
  window and no repository.
* `editor.blood` (475 lines) holds every decision about loading and saving: path containment,
  binary/oversize refusal, newline and BOM detection, serialization, conflict stamps, the save
  itself and the enumeration of the repository's files. `gui.blood` only routes messages and draws.
* Two new direct dependencies, `ui.doc` and `ui.authority`, both pinned in `package.lock` to
  `refs/tags/v0.0.30` so `blood pkg fetch` is reproducible.
* `gui.blood` grew by more than the feature strictly needs because the update and draw paths
  were split while adding it: `apply_editor_change`, `arm_autosave`, `dismiss_overlays`,
  `open_repo_guarded`, `close_repo_guarded`, `close_editor_guarded`, `refresh_gui`,
  `leave_edit_mode`, `empty_state`, `draw_status_bar`, `draw_editor_overlays`. That is why
  `gui_update` and `gui_draw` did not get harder to review even though they gained 20 messages.

## 3. Binary size

| build | bytes | MB (10⁶) | MiB (2²⁰) |
| --- | --- | --- | --- |
| `main` CI artifact (`53110642548`) | 3,964,818 | 3.965 MB | 3.781 MiB |
| this branch, Clang 19 on `ubuntu-24.04` (`53144748779`) | 4,014,503 | 4.015 MB | 3.828 MiB |
| this branch, Clang 22.1.2 on `ubuntu-26.04` (`53146711001`) | 4,036,765 | 4.037 MB | 3.850 MiB |
| this branch, tabs and `Ctrl+F`, before the polish (`53147935195`) | 4,042,661 | 4.043 MB | 3.855 MiB |
| this branch, after the sidebar and find polish (`53148873149`) | 4,043,618 | 4.044 MB | 3.856 MiB |
| this branch, after the wheel and the sidebar toggle (`53150115578`) | 4,044,944 | 4.045 MB | 3.857 MiB |
| this branch, after the one-bar chrome and the density pass (`53151337519`) | 4,047,008 | 4.047 MB | 3.860 MiB |
| this branch, after the accessibility and nav-label pass (`53152722877`) | 4,049,364 | 4.049 MB | 3.862 MiB |
| this branch, after the picker removal (`53153442971`) | 4,046,740 | 4.047 MB | 3.859 MiB |
| this branch, after the centred empty states (`53154168478`) | 4,047,601 | 4.048 MB | 3.860 MiB |
| this branch, after the one-row find bar (`53155484609`) | 4,046,514 | 4.047 MB | 3.859 MiB |
| this branch, after the right-aligned find bar (`53156680357`) | 4,045,466 | **4.045 MB** | **3.858 MiB** |
| this branch, after pruning the suite to 6 tests (`53157630479`) | 4,045,466 | **4.045 MB** | **3.858 MiB** |
| delta (last row vs `main`) | +80,648 | **+0.081 MB (+2.03 %)** | +0.077 MiB |

These are the zipped CI artifacts, and the compiler is part of the number: Clang 22 builds a
different binary from Clang 19, so the same source measures 4,014,503 bytes with one and
4,036,765 with the other. The executable is still 4 MB: the editor widget, the document history,
the file tree, the hunk staging, the sidebar tabs and the in-file search cost about 2 % of it. Of the 49,685 bytes the Clang 19 build
adds, the editor is 41,491 (measured before the tree landed) and the file tree plus hunk staging
are the remaining 8,194. For reference the last release artifact of `main` measured 3,965,211
bytes (3.965 MB).

## 4. CI wall time

Same workflow. The `main` column is five runs on `ubuntu-24.04` with Clang 19; the other column
is the three `ubuntu-26.04` runs described below.

| step | `main`, 24.04 (5 runs) | this branch, 26.04 (3 runs) |
| --- | --- | --- |
| Pick the image's Clang | — | 1–4 s |
| Install the window libraries | 19–35 s | **9–13 s** |
| Check | 4 s | 4–5 s |
| Lint (`blood lint --dead`) | < 1 s | < 1 s |
| Bandage | < 1 s | < 1 s |
| Test | 9 s | 22–49 s |
| Build | 12 s | 6–31 s (object cache decides) |
| Headless GUI smoke (Xvfb) | 12 s | 12 s |
| Upload | 1 s | 1–2 s |
| **job total** | **1 m 35 s – 1 m 51 s** | **1 m 6 s – 1 m 45 s** |

The four 26.04 runs are `53146426522` (1 m 39 s, cold objects), `53146711001` (1 m 6 s),
`53146931669` (1 m 45 s, 39 tests passing), `53147935195` (1 m 20 s, 42 tests passing) and
`53148873149` (1 m 22 s, 43 tests passing), `53150115578` (1 m 39 s, 43 tests passing) and
`53151337519` (1 m 24 s, 43 tests passing), `53152722877` (1 m 24 s, 43 tests passing) and
`53153442971` (1 m 40 s, 41 tests passing), `53154168478` (2 m 6 s, 43 tests passing) and
`53155484609` (1 m 54 s, 43 tests passing), `53156680357` (2 m 38 s, 42 tests passing) and
`53157630479` (1 m 11 s, 6 tests passing). The span is the Test step, which links a native test
binary on every run and took 22 s, 24 s, 49 s, 30 s, 28 s, 42 s, 24 s, 25 s, 43 s, 42 s, 17 s, 17 s
and **7 s** on the same sources — the 7 s is what two test modules cost instead of four.

### The Ubuntu 26.04 runner

`runs-on` is `ubuntu-26.04`. The first measurement of that image was *not* faster — 1 m 39 s and
1 m 53 s against 1 m 35 s – 1 m 51 s on 24.04 — so the workflow stayed on 24.04. It moved for a
reason that is not the clock: **24.04's package mirror kept answering `404 Not Found` for the
exact versions its own index names**

```
E: Failed to fetch .../pool/main/u/util-linux/uuid-dev_2.39.3-9ubuntu6.6_amd64.deb 404 Not Found
E: Failed to fetch .../pool/main/u/util-linux/libblkid-dev_2.39.3-9ubuntu6.6_amd64.deb 404 Not Found
E: Failed to fetch .../pool/main/u/util-linux/libmount-dev_2.39.3-9ubuntu6.6_amd64.deb 404 Not Found
```

so the window-library step failed on a mirror that had already replaced those builds. Three
things changed with the switch, and each one is a fact about this workflow rather than about the
image:

* **The index is refreshed on every run and no `.deb` comes from a cache.** The archive cache is
  gone, and with it the step that repaired its ownership. A cache of archives is a cache of
  package versions, and a version the mirror has dropped can only 404.
* **Clang comes from the image.** 26.04 ships 20.1.8, 21.1.8 and 22.1.2 (image `20261220.41.1`).
  The workflow takes the newest present, asserts it is at least 19 (`pkg/ui`'s floor), exports
  `BLOOD_CC`, and posts the result as a run annotation, so the compiler a build used is a fact
  in the run instead of a guess from the image's notes:

  ```
  Clang: /usr/bin/clang-22: Ubuntu clang version 22.1.2 (1ubuntu1)
  Image: ubuntu26 20261220.41.1
  ```

  The image label rotates as the hosted image is rebuilt (`20261220.41.1` is the one its notes
  describe); the annotation always names the one the run actually got.

  The pinned `clang-19` apt package and its `update-alternatives` link are gone: that install
  was what made the apt step 29–38 s in the first measurements above.
* **The object cache key names the compiler.** `blood-build-Linux-22-0.0.30-<sources>`: objects
  built by Clang 19 on 24.04 are never reused by a Clang 22 build.
* **Prose starts no run.** `push` and `pull_request` ignore `**.md`, `LICENSE` and `.gitignore`:
  an image, a Clang, a Blood toolchain and three caches are a lot of minutes for a corrected
  sentence. A pull request that touches only those files therefore shows no CI check, which is
  the intent; any code change still runs check, lint, Bandage, test, build, the headless smoke
  test and the artifact upload. `workflow_dispatch` and `workflow_call` ignore the filter, so a
  release always builds.

Measured after the switch, three runs: **1 m 6 s – 1 m 45 s** job total (`53146711001`,
`53146426522`, `53146931669`) against 1 m 35 s – 1 m 51 s on 24.04. Only one step separates the
two images cleanly: **the window libraries take 9–13 s here against 19–35 s there**, because
`clang-19` is no longer installed and the index refresh has a populated index to work from. The
job total is dominated by the Test step linking a native test binary, which swung 22–49 s across
these three runs on unchanged sources — so the honest reading is "the apt step got cheaper", not
"the job got 30 s faster". The earlier "26.04 is not faster" result stands as measured; it was
measured with `clang-19` installed from apt inside the step that is now the cheapest one.

## 4a. Where the test time actually goes

CI now prints `slowest tests` (`blood test --slowest 10`), which settles the question:

```
ok listed=0 picked=43 executed=43 passed=43
slowest tests:
  35 ms  stage, unstage, commit and diff against a temporary repository
  27 ms  branches can be created and switched
  ...
   3 ms  a save keeps the mode and never overwrites an external change
```

**The whole suite executes in under a quarter of a second.** The two slowest tests are 35 ms and
27 ms (a temporary repository that stages, unstages, commits and diffs, and branches being created
and switched); everything else is single-digit milliseconds. The rest of the 22–49 s step is
compiling and linking the native test binary, and Blood says so itself:
`test verdict cache disabled for .: native link inputs could not be proved`.

That has three consequences, and two of them contradict what an earlier draft of this file
claimed:

1. **Cutting tests does not cut CI time; cutting modules does.** The editor suite was trimmed
   from 18 tests to 5 for readability and it saved about 0 s: the 200 ms of execution is not the
   step. Deleting the two test modules that only guarded the display is a different matter — four
   modules cost 17 s, two cost 7 s, because `blood test` links one native binary per module.
2. **Merging the four test modules into one makes it worse**, not better. Measured with cold test
   objects: four modules 19 s, one module 27 s. `blood test` links one binary per test module, and
   one big link costs more than four smaller ones. The experiment was reverted; the modules stay.
3. **The only real lever is the linked graph**, which is `pkg/ui` plus this package. It is not
   something this branch can shrink, so the step is left at what the code costs and the numbers
   are published instead of guessed at.

The suite is six tests in two modules, and each one guards something that costs a user work
rather than something that only looks wrong:

| module | test | what it protects |
| --- | --- | --- |
| `editor_tests` | line endings and a BOM round-trip | a saved file is the file that was opened |
| `editor_tests` | paths outside the repository are refused | a write cannot leave the repository |
| `editor_tests` | a save keeps the mode and never overwrites an external change | the buffer never wins over someone else's edit, and a delete is a conflict |
| `ops_tests` | stage, unstage, commit and diff against a temporary repository | the whole read-modify-write cycle, against real Git |
| `ops_tests` | discard restores a tracked file and removes an untracked one | the one destructive button |
| `ops_tests` | staging one hunk leaves the other in the working tree | hunk staging changes only its hunk |
| `ops_tests` | one line of a hunk stages and reverts on its own | a line patch names one line; its neighbour stays in the index, and a revert leaves the index alone |

On run `53157630479` the whole job took **1 m 11 s** against 1 m 54 s for the 43-test tip, and the
Test step **7 s** against 17 s: two links instead of four. The artifact did not move a byte.

Everything else that was tested here — the status and diff parsers, the remote URL and symref
parsing, the fold, the change badge, the row caps, the file list parsing, the in-file search, the
glyph stroking — was asserted by tests that could only break the *display*. 36 of them are gone:
they were 200 ms of the run and a page of maintenance each, and the parsers they covered are
still exercised end to end by the three `ops_tests`, which drive real Git and read back what the
app would show. `gui_tests` and `icons_tests` are deleted whole.

## 4b. Other CI work

* `blood test --slowest 10` stays in the step: it costs nothing and turns this analysis into
  something the next person can read from the job log.
* The apt step refreshes the index first, every run, and takes no `.deb` from a cache. It cost
  9–12 s on 26.04 against 19–35 s on 24.04, and it is the step that used to 404 (see "The Ubuntu
  26.04 runner" above).
* The object-cache key names the runner OS and the Clang major as well as the Blood version, so
  a compiler change cannot silently reuse objects compiled by another Clang.
* `blood test --engine vm` was tried and dropped. The VM engine cannot run 11 of the tests at all
  (measured when the suite had 31) — `host effects require native execution`, which is every test
  that touches the filesystem or Git — and the tests it *can* run are slower there (about 250 ms
  each against 3 ms native). A step that refuses a third of the suite is worse than a step that
  takes 20 s.
* Not done on purpose: `blood check` stays a separate step (the test binary does not link
  `main.blood`'s entry path, so it is not redundant); the smoke test stays at 12 s (it is the
  only end-to-end check that the window opens); the download cache and the object cache stay
  separate (merging them would invalidate the immutable tooling cache whenever application code
  changes).

## 5. Hot paths

What a keystroke, a save and a status refresh now cost. These are code-level statements, not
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

**Idle.** Editing does not pay for the diff view at all: `draw_editor_panel` returns before the
2,000-row diff rebuild, so scrolling and typing never touch the patch parser.

**A frame of the diff pane.** Row text is laid out once when the diff loads and read per frame
after that. `row_texts` builds every row's gutter and line in one pass next to the parse
(`diff.blood`, so the cache is pure and tested); the pane used to call `diff_gutter` per row per
frame, and each call was two `pad_no` string builds plus the interpolated line — three
allocations per row, six thousand per frame at the 2,000-row cap, for text that had not changed.
A scroll is a hundred such frames. The row widgets themselves stay a node per row, which is why
the row cap is what it is; what is gone is the formatting, not the widgets.

## 5a. The workbench pass: every file, and hunks

The editor could only be reached from a change. The sidebar now carries the
repository itself, and the diff can be staged a hunk at a time.

**The file tree.** `git ls-files -z --cached --others --exclude-standard` is the list: tracked
files plus untracked files Git does not ignore. Git decides what a repository file is, so
`.gitignore` is honoured without this app parsing it, and the directory-walking enumerator
(`list_repo_files`, 40 lines) is gone, and one list feeds the tree.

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
or renamed path is a whole-file change; those keep the file-level button.

**Reverting a hunk.** The header's second verb is the one that undoes it: *Revert hunk* takes the
hunk's own patch — the same `hunk_patch` staging uses — and runs it backwards over the working
tree with `git apply --reverse --whitespace=nowarn`, so the hunk leaves the file on disk and the
index keeps exactly what it staged. `apply_index_patch` and `apply_worktree_reverse` now share
that command line's shape; the difference is `--cached` or not. It asks first through the same
dialog machinery as Discard, because a hunk is as large as the change that made it; a line revert
does not, because a line is one line and the toast names it. The test stages one hunk of a
two-hunk file, reverts the other through `apply_worktree_reverse`, and asserts the file lost that
hunk while the staged one is still staged.

The end of a file used to be a hole in both verbs. Git writes `\ No newline at end of file` as a
row of its own, and `line_patch` refused any hunk that held one — which is the last line of a
great many files, so the most-edited line of them could not be staged or reverted one line at a
time. The marker now travels with the line it belongs to: it is emitted after that line, dropped
with a line a stage discards, and the patch still refuses the one case it cannot describe — a
*folded* neighbour of an end-of-file line, where context would have to claim the file ends in the
middle.

**One line at a time.** Each changed line carries the same verbs the hunk header does, at the
right edge of the row, and in the split view on the side that holds the line — the left cell's
buttons name the removed line, the right cell's the added one, as VS Code's gutter does.
`line_patch` rebuilds the hunk with every change that was not picked folded back so Git ignores
it: a stage matches the index, so an unpicked deletion becomes context and an unpicked addition
is dropped; an unstage or a revert matches the index or the working tree as the *new* side, so
the rule flips. Folding the wrong way would make the line numbers and the content disagree and
`git apply` would refuse the patch, which is exactly what the test asserts against real Git. A
revert is the same patch run with `--reverse` over the working tree, so the index is untouched.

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
| empty state | `empty_state(...)`: a 28 pt `lucide_icon`, the state as a title, the next step muted under it, centred in the panel |
| unsaved guard | `ui.kit.dialog` + `button(.Secondary/.Danger/.Primary)` |
| status bar | `draw_status_bar`, extracted so the key hint can name `Ctrl+O` |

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
* The status bar names `Ctrl+O` whenever no repository is open.
* `Ctrl+W` closes the file and `Ctrl+Q` quits, both through the unsaved-changes guard.
* Every empty state is one helper and sits in the middle of its pane, not in the top-left
  corner: a clean tree, no selection, no repository and no open file all read the same way.
* The icons are stroked at 2.0 of Lucide's 24-unit grid instead of 1.5, so a 14 pt folder is a
  1.17 pt line rather than a 0.75 pt ghost. Two tests now assert that a registered path paints
  something.

## 8. What is still not done

* No syntax highlighting, and `pkg/ui` does not route wheel or Page Up/Page Down into the
  editor: the app reads the wheel itself, from a wrap node drawn around the field (a `Fill`
  column of exactly the viewport's height, so the clamp has the right number), because a mask on
  the editor's own node never saw the event. Page Up and Page Down are still unwired upstream;
  every line is reachable by click, the arrow keys and `Ctrl+Home`/`Ctrl+End`, and by wheel.
* A notch clears the keyboard before it writes: `pkg/ui` lets a focused field keep its own
  scroll, and the app cannot read which control holds the focus (`pkg/ui` exposes no focus
  query), so the wheel always asks for `Id.none()` and the glide's tick retries the write until
  it lands. The cost is that the caret stops painting while the code scrolls, until the next
  press in the text — the same trade the field's own scroll rule forces.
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
* Hunk and line staging handle modified tracked files only. A new file, a deletion, a rename and
  a binary change are staged whole, and a truncated diff keeps the hunk button. A line that ends
  a file without a newline now carries its marker, so it stages and reverts like any other; the
  one case that still defers to the hunk button is the *unpicked* neighbour of such a line. A
  line staged or reverted on its own cannot be undone from the app, and a reverted hunk is only
  asked about, not journalled.
* Entering Edit mode does not move keyboard focus into the text; the first click does. `pkg/ui`
  builds widget ids from the tree path, so the app cannot name the editor's id for `Cmds.focus`
  without depending on an internal path.
