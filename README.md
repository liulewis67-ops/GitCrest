# GitCrest

GitCrest is a cross-platform native desktop Git workbench (**v0.2.1**) built with **Rust + GPUI (`nsh-platform-gpui` / `gpui-kit`)**, **NSH (QuickJS bytecode UI)**, and the shared **`gitcrest-core`** Rust Git engine.

## Architecture

- **`crates/gitcrest-core/`**: Shared Rust Git engine (SQLite persistence, libgit2 + Git CLI command runner, durable operations, pipelines/hooks, credentials/OAuth, AI providers, 3-way conflict buffer, Tree-sitter syntax & AST outline).
- **`ext/gitcrest-nshm/`**: Native NSH bridge (`bridge.rs`), capability-enforced multi-window security (`WindowCapability`), atomic `preferences.json` / `appearance.json` persistence, and 120Hz GPUI native views (`NativeDiffView`, `NativeCommitGraph`, `NativeConflictView`, `NativeLogConsole`).
- **`crates/gitcrest-desktop/`**: Standalone native desktop host binary with embedded QuickJS bytecode (`bundle.nshc`), single-instance IPC lock, frameless titlebar, multi-window Diff/Conflict management, and v0.1.13 SQLite upgrade compatibility.
- **`nsh-app/`**: Active NSH TypeScript UI shell compiled directly at Cargo build time via `build.rs` + `nsh-bundler`.
- **`website/` & `src/`**: Project website (`pnpm website:dev` / `pnpm website:build`); the interactive web demo in `website/demo.tsx` currently reuses the legacy web workbench under `src/`.

## Download and updates

Install GitCrest from [GitHub Releases](https://github.com/liulewis67-ops/GitCrest/releases). In **Settings → Updates**, you can check for new releases directly; Linux update manifests are verified with Ed25519 signatures, and Windows/macOS direct to official GitHub Releases downloads.

To publish, push a `v` tag matching the version in `package.json`. The [desktop release workflow](.github/workflows/release.yml) builds, verifies, and uploads installers and update metadata to GitHub Releases.

## Development

- Install JS tooling dependencies with `pnpm install`.
- Start the native GPUI desktop app in dev mode with `pnpm dev` (`cargo run --manifest-path crates/gitcrest-desktop/Cargo.toml`).
- Build the optimized release desktop binary with `pnpm desktop:build` (or full typecheck + release build with `pnpm build`).
- Typecheck the active NSH UI with `pnpm nsh:typecheck`.
- Run desktop & bridge unit tests with `pnpm desktop:test`, and full workspace checks with `pnpm check`.
- Package platform release artifacts with `pnpm desktop:package:windows-release`, `pnpm desktop:package:macos-release`, or `pnpm desktop:package:linux-release`.

## Development guidelines

- [设计语言与视觉规范](DESIGN.md)
- [产品与技术文档索引](doc/00-README.md)
- [前端开发规范](doc/15-frontend-development-guidelines.md)

## License

Copyright 2026 the GitCrest contributors.

GitCrest is licensed under the [Apache License 2.0](LICENSE). Third-party components and assets are subject to their respective licenses.
