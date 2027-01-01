# AGENTS.md

Handoff for the next agent. Read this before you change anything.

## What this repository is

A Linux desktop Git client written in Blood 0.0.30. It is the only program here. The earlier TypeScript app was removed.

Git is the source of truth. Run `git` and show its results. Do not reimplement repository semantics.

## Current state

- `main` is the base. All work is on `arena/0f1496b5-git-client`, in PR #15 (open until merged).
- CI (`.github/workflows/ci.yml`) is green. It runs check, lint, Bandage, test, build, a headless window smoke test, and uploads the build.
- Release (`.github/workflows/release.yml`) is manual. It reuses CI, then publishes `YYYY-MM-DD-vN`.
- Features: open, clone, branches, file filter, a file tree of every file Git knows, a native text
  editor for repository files, stage, unstage (whole file or one hunk), discard, commit, amend,
  undo last commit, diff (inline and side by side), fetch, pull, push, keyboard shortcuts.
- Removed on purpose: command palette (Ctrl+Shift+P), History, and Stash, with all their code.
  The file tree is the navigation; it is not a command palette and does not grow into one.

## Layout

| Path | Contents |
| --- | --- |
| `main.blood` | Entry point. Opens the window. |
| `gui.blood` | Window state, messages (`GuiMsg`), update (`gui_update`), drawing (`gui_draw`), buttons, the activity bar and its two sidebar tabs, diff panel and its hunk buttons, editor panel and its find bar, dialogs. |
| `ops.blood` | Git operations (`stage_file`, `apply_index_patch`, `list_git_files`, `commit_message`, `undo_last_commit`, `push_branch`, and others). |
| `git.blood` | Runs Git. Byte-safe arguments, timeouts, output caps. |
| `model.blood` | Types: `FileChange`, `RepoStatus`, `DiffRow`, `BranchInfo`. |
| `status.blood` | Parses `git status --porcelain=v2 -z`. |
| `diff.blood` | Parses unified diffs, and builds a one-hunk patch. Caps at `MAX_DIFF_LINES`. |
| `editor.blood` | Editor document state, bounded loading, atomic saving. |
| `tree.blood` | The sidebar's file tree: Git's file list folded into rows (pure). |
| `icons.blood`, `icons/` | Lucide icons as SVG. Add a name to `icon_svg` and a file to `icons/`. |
| `prefs.blood` | Last repository, stored in `~/.config/git-client/config.json`. |
| `*_tests.blood` | Unit and temp-repo tests. |
| `package.blood`, `package.lock` | Manifest and locked dependencies. Toolchain 0.0.30. |
| `docs/screenshots/` | Images for the README. |

## Build, test, and check

Blood is not installed in the sandbox, and the install script is blocked. CI is the only compile loop.

```sh
blood check
blood lint --dead --entry git_client.main
blood test
blood build --release --lto=thin --strip-blame -o bin/git-client
```

- Lint treats advice as a failure. Fix these: `needless_clone`, `clone_in_loop`, `bool_param_flag` (use enums), dead code.
- The runner is `ubuntu-26.04` and the compiler is the image's own Clang: the workflow takes the
  newest of `/usr/bin/clang-{22,21,20,19}`, asserts major ≥ 19 and exports `BLOOD_CC`. Runs post
  the compiler, the image and the test counts as `::notice` annotations, which is how you read them
  back on a green run (`gh api repos/<owner>/<repo>/check-runs/<job id>/annotations`).
- apt runs `update` first, every run, and takes no `.deb` from a cache: a stale index names
  package versions the mirror has dropped, and the install then dies on `404 Not Found`.
- Bandage runs in CI: `bandage lint --fail-on warn`, and `bandage audit` on pull requests (needs full history).

## Blood rules that bit us

- No `let mut`. Any `let` can be reassigned.
- Use `.len()` for collections. Use `.len` only for `std.sys.Stat`.
- No `as` casts. Write `x.to_u64()` and similar.
- Match closed enums exhaustively. No `_ =>`.
- Read parameters are borrowed. Return owned data with `.clone()` or a `move` parameter.
- `s[a..b]` on a `str` can split a character. Slice only at ASCII bytes.
- Copy enums (`@derive(Copy, Eq)`) can be read from a `Vec` index. Structs cannot be moved out of one.
- In CI YAML, `a && 0 || 1` gives `1`, because `0` is falsy.

## UI rules that bit us

- **Dialogs live in the root stack, never in the workbench column.** A dialog is a `Fill` child.
  Two `Fill` siblings in a column split the free height, so an open dialog used to halve the
  panes and push the status bar up the window mid-layout. `gui_draw` is a stack:
  `draw_workbench` (the column) plus `draw_dialogs` (the overlays, same box, drawn on top).
- **One `Fill` per column, and it is the scroll.** Source Control scrolls its two lists as one
  (`scm-sections`) so a long change list scrolls instead of pushing the commit box out of the
  window. Fixed-height lists inside a column cannot absorb a short window.
- **The sidebar is two tabs behind an activity bar** (`SidebarTab`, `draw_activity`): Explorer is
  the file tree and nothing else, Source Control is the commit box plus the change lists. There is
  no path filter and no path picker any more: a file is opened from the tree or with `Edit` on
  the diff title row, and `Ctrl+F` searches the file that is open. The tab
  already open closes the panel (`sidebar_open`, `Ctrl+B`) and the strip stays one icon wide, so
  the code can have the whole width; the active tab is only marked when the panel is open.
- **There is one chrome bar.** The header holds the repository, the branch and the git verbs as
  `icon_btn`s; a second full-width band of verbs cost 40 pt of height for four words. Controls are
  30 pt, compact controls and list rows 26, and a row action uses `Tone.Muted` so it does not
  compete with the row's text. `draw_file_row` uses the status letter as its gutter column: an icon
  beside it said the same thing twice.
- **Every icon has a name.** An icon-only button takes a `name` and calls `describe_label` with it;
  the header's git verbs draw that name as 9 pt text under the glyph (`nav_btn`), because a
  refresh arrow and a fetch arrow are not distinguishable at 14 pt. `draw_button` marks a disabled
  tone with `describe(DISABLED, "")`, section heads report `EXPANDED`, change and tree rows report
  `SELECTED`, a tree row names its whole path, and `notice`/the toast are polite live regions.
  There is no tooltip API in `pkg/ui` 0.0.30, so a hover reveal is not available.
- **A row has one action unless it is selected.** Two icon buttons on every change row cost the
  file name its last characters at 288 pt; discard appears on the selected row only.
- **A frame never scans the document.** In-file search runs in the update path (`refresh_find`)
  into `find_hits`; `draw_find_bar` only reads them. `find_matches` is pure and tested.
- **The find bar is one row, and the editor is the highlight.** `pkg/ui` 0.0.30 paints one
  selection range and has no decoration or multi-range API, so the app cannot tint every match
  without re-implementing the editor's soft-wrap layout. The bar is the query, the count
  (`3 of 16`) and the three buttons, flush right and nothing else: no list and no snippet. The
  arrows and `Enter` move the selection, which is the highlight.
- **The app owns the wheel, and a focused editor owns its own scroll.** `pkg/ui` does not route
  the wheel into `View.editor`, so the editor node asks for `Wheel` and sends `EditorScroll` with
  the node's own rect height as the viewport; the update clamps and writes `pane.scroll_y`. A
  focused editable pane ignores that value and scrolls by its caret instead, so `EditorScroll`
  clears the focus (`ui.Id.none()`) once, on the strength of `editor_focused`, which the click
  handlers on the text and on the query field keep honest. Do not send on `Down` or `Up` from
  `on_input`: `Reply.Send` consumes the press and the field loses its caret placement.
- **A selection is painted only on a focused editor.** `slab/editor/chrome.blood` returns early
  for an unfocused pane, so a find jump focuses the pane (`jump_to_hit` with `grab`). Typing a
  query must not: the next character would land in the file instead of the field.
- **A find jump moves the view itself.** `SharedDocument.position` writes the pane's selection and
  its `scroll_y` in one call, and only the scroll moves the view, so `jump_to_hit` passes
  `scroll_for_line` rather than the scroll it found. That function multiplies by
  `EDITOR_LINE_H`, the same constant `editor_style` sets as the font's `line_height`: the pitch
  the editor lays out with is the pitch the jump scrolls by, with no estimate in between.

## Workflow rules

- Commit to the Arena-provided current branch, push only to it, and do not create other branches.
- Compile checks and tests run in CI only. Watch the run for the HEAD SHA. `gh run watch` can pick a cancelled run.
- To merge: `gh pr merge <n> --merge`. Do not use `--auto`.
- `gh pr edit` fails on the Projects-classic deprecation. Use `gh api -X PATCH repos/<owner>/<repo>/pulls/<n> -F body=@file`.
- Job logs are not readable through the API. For failure text, the CI's "Report failure output" step writes every `/tmp/*.log` to check-run annotations.

## Open items, in priority order

1. **Visual check.** One screenshot has been seen: it showed the file tree rendering empty and a
   dialog squeezing the layout, both traced to dialogs being `Fill` children of the workbench
   column (see UI rules). That, the sidebar's single scroll and the shorter commit box have not
   been re-checked on screen. The screenshots in `docs/screenshots/` predate the tree, and
   `README.md` says so. Ask for a screenshot after each UI change.
2. **Background Git.** Git commands still run from the update path, so a slow network operation can make the window wait. Move them behind a worker and poll with `Cmds.after` when Blood's task API is stable enough for the app.
3. **Mouse wheel over the open file.** `pkg/ui` 0.0.30 wires no wheel, Page Up or Page Down into
   `View.editor`, so the text follows the caret only. There is no app-level route: wheel events
   are readable (`Input.Wheel`, `on_input`), but `SharedDocument.position` writes `scroll_y`
   which the editor takes only on focus and re-derives from the caret while focused. Re-check on
   a toolchain bump; do not fake it by moving the caret.
4. **Byte-exact diff previews.** Stage, unstage, and discard preserve raw filename bytes; the diff preview still uses the lossy display path for invalid UTF-8 names.
5. **Hunk staging breadth.** `git apply --cached` is exercised on a modified tracked file only.
   New-file, deletion and rename hunks are refused in the UI (the file-level button handles
   them), and line-level staging does not exist.
6. **Remote default-branch tests.** The implementation asks Git for the remote HEAD, but the fallback paths need an integration test against a remote with a non-`main` default branch.

## Research sources

- Blood docs in the v0.0.30 source: `docs/guide/traps.md`, `docs/style.md`, `docs/guide/ui.md`, `docs/guide/perf.md`.
- Bandage: `anveld-dev/bandage` (dead code, unused dependencies, cycles, duplication, audit).
- Community list: `govard108/awesome-blood`.

## Style

Keep copy short and direct. No filler. Use one button helper (`draw_button`) and its enums for every button. Use the spacing, radius, and icon-size constants in `gui.blood`.
