# GitCrest

GitCrest is a cross-platform native desktop Git workbench (**v0.2.4**) built with **Rust + GPUI (`nsh-platform-gpui` / `gpui-kit`)**, **NSH (QuickJS bytecode UI)**, and the shared **`gitcrest-core`** Rust Git engine.

## Architecture

- **`crates/gitcrest-core/`**: Shared Rust Git engine (SQLite persistence, libgit2 + Git CLI command runner, durable operations, pipelines/hooks, credentials/OAuth, AI providers, 3-way conflict buffer, Tree-sitter syntax & AST outline).
- **`ext/gitcrest-nshm/`**: Native NSH bridge (`bridge.rs`), capability-enforced multi-window security (`WindowCapability`), atomic `preferences.json` / `appearance.json` persistence, and 120Hz GPUI native views (`NativeDiffView`, `NativeCommitGraph`, `NativeConflictView`, `NativeLogConsole`).
- **`crates/gitcrest-desktop/`**: Standalone native desktop host binary with embedded QuickJS bytecode (`bundle.nshc`), single-instance IPC lock, frameless titlebar, multi-window Diff/Conflict management, and v0.1.13 SQLite upgrade compatibility.
- **`nsh-app/`**: Active NSH TypeScript UI shell compiled directly at Cargo build time via `build.rs` + `nsh-bundler`.
- **`website/` & `src/`**: Project website (`pnpm website:dev` / `pnpm website:build`); the interactive web demo in `website/demo.tsx` currently reuses the legacy web workbench under `src/`.

## Download and updates

Install GitCrest from [GitHub Releases](https://github.com/liulewis67-ops/GitCrest/releases). Existing versions that only link to Releases need one installation of a signed, updater-enabled build. The Windows installation, macOS app and Linux AppImage must be in a writable location.

**Settings → Updates** controls background updates. Signed builds check after startup and every six hours by default. You can turn off automatic checks, check manually, cancel a download, or retry. Downloads and installation leave the current workbench running. The new version starts on the next launch. **Restart now** reopens repository tabs after the Git engine shuts down. Finish active tasks, clear or save commit drafts, and close separate diff or conflict windows first.

The desktop verifies the Ed25519 signature, version, platform, CPU, expected filename, size and SHA-512 before unpacking. Windows extracts the NSIS payload without running the normal install or stopping processes, and retains `GitCrest.exe.previous` for recovery. macOS verifies and swaps the signed app bundle. Linux replaces the AppImage at its original path. Each platform probes the staged version before switching.

### Publishing updates

The [desktop release workflow](.github/workflows/release.yml) signs manifests using the GitHub Actions secret `GITCREST_UPDATE_SIGNING_KEY` (Ed25519 private key in PEM format, with `LINUX_UPDATE_SIGNING_KEY` as a fallback). The public key must match [the release key](packaging/update-public-key) embedded in v0.2.4. Keep the same signing key across releases so installed clients can verify new versions. The workflow tests each manifest against its packaged binary before publishing. Development builds without a key only check versions. Push a `v` tag matching the version in `package.json` to release.

## Development

- Install JS tooling dependencies with `pnpm install`.
- Start the native GPUI desktop app in dev mode with `pnpm dev` (`cargo run --manifest-path crates/gitcrest-desktop/Cargo.toml`).
- Build the optimized release desktop binary with `pnpm desktop:build` (or full typecheck + release build with `pnpm build`).
- Typecheck the active NSH UI with `pnpm nsh:typecheck`.
- Run desktop & bridge unit tests with `pnpm desktop:test`, and full workspace checks with `pnpm check`.
- On Windows with PowerShell 7.4+, run `pwsh -File scripts/performance/windows-nsh-scroll.ps1` after a release build. It opens an isolated offscreen window with a 10,000-line diff and 97 changed files. `Draws` counts GPUI redraws, `DiffMoves` counts changes in the rendered diff offset, and `OverBudget` counts CPU draw times above 8.33 ms. Add `-NoTrace` to compare draw times without offset logging. The printed temporary directory contains the fixture and raw logs. Verifying 120 Hz presentation requires a high-refresh display and a foreground measurement.
- Package platform release artifacts with `pnpm desktop:package:windows-release`, `pnpm desktop:package:macos-release`, or `pnpm desktop:package:linux-release`.
- To exercise Windows in-app installation in an isolated directory, set `GITCREST_TEST_NSIS` to the freshly built installer and run `cargo test --manifest-path crates/gitcrest-desktop/Cargo.toml -p gitcrest-nshm stage_real_windows_update -- --ignored`.

## Development guidelines

- [设计语言与视觉规范](DESIGN.md)
- [产品与技术文档索引](doc/00-README.md)
- [前端开发规范](doc/15-frontend-development-guidelines.md)

## License

Copyright 2026 the GitCrest contributors.

GitCrest is licensed under the [Apache License 2.0](LICENSE). Third-party components and assets are subject to their respective licenses.
