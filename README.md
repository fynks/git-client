# Rune Git

A small native Git source-control desktop app built with Rune. It uses the installed `git` executable; no webview or embedded browser is involved.

## Build

Install Rust/Cargo, Git, and (on Linux) Wayland, xkbcommon, and a working GPU/software-renderer stack. Then run:

```sh
cargo run --locked
cargo test --locked
cargo run --locked -- --snap target/rune-git.png
cargo run --locked -- --tree
```

Rune is pinned to upstream dev commit `916a158fc4b5f99784fc7a3c992f4734f0e991bd`, as required by Rune's documented integration guidance. Rune's broad default feature set is disabled; the app opts into only native folder dialogs, editable/system text, and accessibility. Headless CLI tooling is an opt-in `ci-headless` feature so it does not inflate normal app builds. No additional Rust dependencies are introduced. The default release profile enables level-3 optimization, thin LTO, 16 codegen units, and symbol stripping for a balance of runtime performance and build speed. Use `cargo build --profile release-quick --locked` for optimized builds without LTO; manual distribution packaging uses the slower fat-LTO `dist` profile.

GitHub Actions caches Cargo build artifacts and runs the test suite plus the normal executable build on `ubuntu-latest`. Both use Cargo's dev profile so the binary build reuses the test compilation outputs; redundant check/Clippy/release builds are omitted from each push. Manually dispatch the `CI` workflow to build an optimized Linux x86_64 binary artifact (available for 30 days) and run Rune's opt-in headless snapshot/tree checks. Download the `rune-git-linux-x86_64` artifact from that workflow run, extract it, and run `./git-client`.

The current initial implementation supports opening a repository with Rune's native folder picker, listing changed paths, reviewing text diffs, per-path stage/unstage, commits, guarded fast-forward pull, and push restricted to the remote default branch. This project is an early functional slice; clone flow, persisted last-opened repository, asynchronous Git work, and richer split staged/unstaged status are not implemented yet.
