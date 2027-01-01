# Comparison: file editor branch vs. `main` (`a0291c1`)

This is the second review of the editor work on `arena/0f1496b5-git-client`, after the
performance pass, the design-system pass and the test trim. Everything below is measured
from CI on this branch (`53120070010`, green) against the last `main` build (`53110642548`),
or is a direct code-level comparison. Nothing here is estimated unless it says so.

## 1. What the branch adds

| | `main` | this branch |
| --- | --- | --- |
| Viewing changes | diff only | diff, plus a real text editor in the same panel |
| Opening a file | — | `Edit` on the diff title row, or `Ctrl+P` over a repo-wide picker |
| Saving | — | `Ctrl+S`, plus a 700 ms debounce that can be switched off |
| Unsaved work | — | never dropped: switching file, closing the editor, closing the repo all ask first |
| Outside change | — | detected before the write; offered Reload / Overwrite / Cancel |
| File types | — | regular UTF-8 files inside the repo, ≤ 1 MiB, symlinks refused |

The editor is `pkg/ui`'s own editor (`ui.SharedDocument` + `v.editor`); no text buffer,
caret, selection or clipboard code was added to this repository.

## 2. Code

```
 README.md          |   9 +-
 editor.blood       | 517 ++++++++++++++++
 editor_tests.blood | 184 +++++++++
 gui.blood          | 780 ++++++++++++++++++++++++++-----
 package.blood      |   2 +
 package.lock       |   2 +
 6 files changed, 1421 insertions(+), 73 deletions(-)
```

* `editor.blood` (517 lines) holds every decision about loading and saving: path containment,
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

| build | bytes |
| --- | --- |
| `main` CI artifact (`53110642548`) | 3,964,818 |
| this branch CI artifact (`53122307759`) | 4,006,349 |
| delta | **+41,531 (+1.05 %)** |

For reference the last release artifact of `main` measured 3,965,211 bytes, so the branch costs
about 1 % of the executable, almost all of it the editor widget and the doc/history code it
pulls in.

## 4. CI wall time

Same workflow, warm caches, same runner class.

| step | `main` | this branch | delta |
| --- | --- | --- | --- |
| Check | 4 s | 3–5 s | 0 to +1 s |
| Lint (`blood lint --dead`) | < 1 s | 1 s | 0 |
| Bandage | < 1 s | < 1 s | 0 |
| Test | 9 s | 16–32 s | **+7 to +23 s** |
| Build | 12 s | 8–16 s | −4 to +4 s |
| Headless GUI smoke (Xvfb) | 12 s | 12 s | 0 |

The ranges are three consecutive green-ish runs on the same runner class: the object cache is
shared, so the first run after adding a module pays for the link and the later ones do not.

The build and smoke costs are what 1.4 k lines of GUI code costs. The test jump is not the
assertions themselves: `blood test` compiles and links a native binary per test module, and the
branch adds a module (`editor_tests.blood`) with 31 tests in total across the repo. The suite
was already trimmed hard — an earlier draft had 18 editor tests; the five kept are the ones
that can fail independently:

1. line endings and a BOM survive loading and saving,
2. paths outside the repository are refused,
3. a non-text, oversized or missing file is refused with a reason,
4. a save keeps the mode and never overwrites an external change,
5. stale auto-saves are rejected and the picker stays bounded.

Everything else (pure helpers such as `file_matches`, `save_state_label`, `detect_newlines`)
is covered as assertions inside those five rather than as separate test functions, which keeps
the link count down.

## 5. Hot paths

What a keystroke, a save and a picker filter now cost. These are code-level statements, not
timings: the sandbox has no Blood toolchain, so per-frame numbers are measured only by the
12 s headless smoke run passing, not by a profiler.

**A keystroke in the editor.** `GuiMsg.EditorChanged` → `apply_editor_change` →
`doc.apply_change` (the `pkg/ui` document, O(edit)) → set three fields → arm one timer.
No `git` process, no document copy, no diff rebuild. Previously the same message arm held the
body inline, so it re-tested the same conditions twice.

**A save.** One owned copy of the buffer (`doc.text().to_owned()`), one serialization pass and
one `git status` to refresh the sidebar. The text is serialized in place — `write_all` takes the
`str` itself, so there is no intermediate `Bytes` copy — and the serializers were rewritten to
make one allocation for the whole file:

* LF without a BOM: no byte pass at all,
* LF with a BOM: one string build,
* CRLF or CR: a single `Vec<u8>` pass with `push_bytes([13,10])` per line break, instead of the
  previous `split`/`join` that allocated once per line.

`refresh_after_save` also replaced `reload_gui` on the four save paths: a save updates the Git
status and only reloads the diff when the patch is actually on screen.

**Selecting a file while editing.** `.Select` no longer runs `git diff` while the editor fills
the panel; leaving Edit mode loads the patch. Clicking through the sidebar in Edit mode is now
free of subprocesses.

**A picker keystroke.** `filter_repo_files` borrows the enumerated file list instead of
receiving a deep copy of up to 2,000 strings, so a keystroke copies only the matches. Rows are
capped at 24 (down from 60), icons/rows drawn from the same helpers as the sidebar.

**Idle.** Editing does not pay for the diff view at all: `draw_editor_panel` returns before the
2,000-row diff rebuild, so scrolling and typing never touch the patch parser.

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
* Entering Edit mode does not move keyboard focus into the text; the first click does. `pkg/ui`
  builds widget ids from the tree path, so the app cannot name the editor's id for `Cmds.focus`
  without depending on an internal path.
