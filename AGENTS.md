# AGENTS.md

A native Git client for Linux (KDE Plasma / Wayland) written in **Blood** with Blood's `pkg/ui`.
One window, one executable, no Electron, no Node, no new dependencies.

## Blood
`package.blood`: name `git_client`, entry `git_client.main`, toolchain **0.0.30**, deps `ui`,
`ui.app`, `ui.doc`, `ui.authority`, `ui.tokens` (all `.Blood`, `allow_ffi` on `ui`/`ui.app`).
Caps: Clock, Env, Fs, Process, Stdio, Tty.

**Read before writing `.blood`:** `skills/blood/SKILL.md` in `github.com/anomalyco/blood`
(tag `v0.0.30`, 239 lines - the write/not table and the first-try rules are the whole language),
then `docs/{style,invariants}.md` and `blood guide <topic>` / `blood map --sig 'std.*<kw>*'` for one
signature. Do not dump the whole reference: grep the one section you need. Before hand-rolling a
helper, `blood pkg search <kw>` — much of it already exists (`std.text`, `std.bytes`, `std.Map`,
`std.sync`, `std.tasks`, `std.r#test`, `pkg/ui/kit`).

Rules that bite here, in the order they bit:
- `let` only, never `let mut` — `mut` goes on the parameter (`fn f(mut v: View<Msg>)`).
- No `as`; use `.to_u64()` / `.to_f32()`. No `.unwrap()` — `?`, `??`, `catch`, `try`.
- `s[a..b]` is a borrow of `s`; `.clone()` to own, `push` to append, never `+` on `str`.
  Build strings with `"name $x (${u.age + 1})"`.
- `is` only against a literal or enum (`x is .Some(v)`, `kind is .Renamed`); two runtime values
  need `==`.
- `match` stays exhaustive; `fails` calls need `?`/`??`/`catch` at every call site.
- `///` must touch the item it documents. Tests and `fn`s share one namespace, so keep the names
  distinct.

## Icons
A glyph is two files: the vendored Lucide SVG in `icons/`, and the arm of the same name in
`icons.blood`, which carries the markup again because the canvas strokes it
(`<path>`, `<circle>`, `<line>`, `<polyline>`, `<rect>`). Draw through `lucide_icon`, at
`ICON_ROW` beside text, `ICON_BTN` in a square button, or `ICON_MARK` for the welcome mark.
One concept, one glyph: `x` closes, `plus`/`minus` stage, `save` writes, `refresh-cw` refreshes.

## Packaging
`packaging/git-client.desktop` is the only desktop entry: both the Arch builder and
`packaging/install-local.sh` rewrite its `Exec=` line and install it with the icons, because a
taskbar finds the window's icon through it. `CI` runs `bash -n` over every script in
`packaging/`, since `blood lint` cannot see them.

## Build and test — locally first
Blood installs with `curl -fsSL https://blood-lang.org/install.sh | sh`; `blood update` moves it.
Linux needs Clang **19+** (that is what `pkg/ui` requires), a Vulkan driver, **wgpu-native v29 in
`/usr/local`** (headers + `libwgpu_native.a`, linked statically into the one executable), and the
dev packages for Wayland, XCB, xkbcommon, FreeType, HarfBuzz, Fontconfig. On Arch:
`clang libxcb libxkbcommon wayland freetype2 harfbuzz fontconfig vulkan-icd-loader mesa`.

```sh
blood pkg fetch                  # after package.lock changes; CI asserts the lock does not drift
blood check
blood lint --dead --entry git_client.main
blood test --timeout 60 --slowest 10
blood build --release --opt=z --lto=full --strip-blame -o bin/git-client
./bin/git-client /path/to/repo    # or the plain binary: reopens the last repository