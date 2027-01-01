# AGENTS.md

Handoff for the next agent. Read this before you change anything.

## What this repository is

A Linux desktop Git client written in Blood 0.0.30. It is the only program here. The earlier TypeScript app was removed.

Git is the source of truth. Run `git` and show its results. Do not reimplement repository semantics.

## Current state

- `main` is the base. All work is on `arena/d84bed7d-git-client`, in PR #12 (open until merged).
- CI (`.github/workflows/ci.yml`) is green. It runs check, lint, Bandage, test, build, a headless window smoke test, and uploads the build.
- Release (`.github/workflows/release.yml`) is manual. It reuses CI, then publishes `YYYY-MM-DD-vN`.
- Features: open, clone, branches, file filter, stage, unstage, discard, commit, amend, undo last commit, diff (inline and side by side), fetch, pull, push, keyboard shortcuts.
- Removed on purpose: command palette (Ctrl+Shift+P), History, and Stash, with all their code.

## Layout

| Path | Contents |
| --- | --- |
| `main.blood` | Entry point. Opens the window. |
| `gui.blood` | Window state, messages (`GuiMsg`), update (`gui_update`), drawing (`gui_draw`), buttons, sidebar, diff panel, dialogs. |
| `ops.blood` | Git operations (`stage_file`, `commit_message`, `undo_last_commit`, `push_branch`, and others). |
| `git.blood` | Runs Git. Byte-safe arguments, timeouts, output caps. |
| `model.blood` | Types: `FileChange`, `RepoStatus`, `DiffRow`, `BranchInfo`. |
| `status.blood` | Parses `git status --porcelain=v2 -z`. |
| `diff.blood` | Parses unified diffs. Caps at `MAX_DIFF_LINES`. |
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

## Workflow rules

- Commit to the Arena-provided current branch, push only to it, and do not create other branches.
- Compile checks and tests run in CI only. Watch the run for the HEAD SHA. `gh run watch` can pick a cancelled run.
- To merge: `gh pr merge <n> --merge`. Do not use `--auto`.
- `gh pr edit` fails on the Projects-classic deprecation. Use `gh api -X PATCH repos/<owner>/<repo>/pulls/<n> -F body=@file`.
- Job logs are not readable through the API. For failure text, the CI's "Report failure output" step writes every `/tmp/*.log` to check-run annotations.

## Open items, in priority order

1. **Visual check.** Nothing visual has been verified since the last screenshots. Ask for a screenshot after each UI change.
2. **Background Git.** Git commands still run from the update path, so a slow network operation can make the window wait. Move them behind a worker and poll with `Cmds.after` when Blood's task API is stable enough for the app.
3. **Byte-exact diff previews.** Stage, unstage, and discard preserve raw filename bytes; the diff preview still uses the lossy display path for invalid UTF-8 names.
4. **Remote default-branch tests.** The implementation asks Git for the remote HEAD, but the fallback paths need an integration test against a remote with a non-`main` default branch.

## Research sources

- Blood docs in the v0.0.30 source: `docs/guide/traps.md`, `docs/style.md`, `docs/guide/ui.md`, `docs/guide/perf.md`.
- Bandage: `anveld-dev/bandage` (dead code, unused dependencies, cycles, duplication, audit).
- Community list: `govard108/awesome-blood`.

## Style

Keep copy short and direct. No filler. Use one button helper (`draw_button`) and its enums for every button. Use the spacing, radius, and icon-size constants in `gui.blood`.
