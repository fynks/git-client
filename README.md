# Rune Git

A small native Git source-control desktop app built with Rune. It uses the installed `git` executable; no webview or embedded browser is involved.

## Build

Install Rust/Cargo, Git, and (on Linux) Wayland, xkbcommon, and a working GPU/software-renderer stack. Then run:

```sh
cargo run
cargo test
cargo run -- --snap target/rune-git.png
cargo run -- --tree
```

Rune is pinned to upstream dev commit `916a158fc4b5f99784fc7a3c992f4734f0e991bd`, as required by Rune's documented integration guidance. No additional Rust dependencies are introduced. The optimized release profile enables level-3 optimization, thin LTO, one codegen unit, and symbol stripping.

GitHub Actions uses cached dependencies and runs the test suite plus a quick optimized CI-profile executable build on stable Rust. It avoids redundant `cargo check`/Clippy compilations and keeps expensive Rune headless rendering as an opt-in `workflow_dispatch` job; the rendered snapshot is uploaded as a short-lived artifact.

The current initial implementation supports opening a repository with Rune's native folder picker, listing changed paths, reviewing text diffs, per-path stage/unstage, commits, guarded fast-forward pull, and push restricted to the remote default branch. This project is an early functional slice; clone flow, persisted last-opened repository, asynchronous Git work, and richer split staged/unstaged status are not implemented yet.
