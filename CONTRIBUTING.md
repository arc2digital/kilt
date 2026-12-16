# Contributing to Kilt

Thanks for your interest in contributing! Kilt is a desktop-first, open-source Git client built with Tauri 2, Svelte 5, TypeScript, and Rust.

## Getting started

Prerequisites:

- [Bun](https://bun.sh) for JavaScript dependencies and scripts
- The Rust toolchain (`rustup`, `rustc`, `cargo`) for the native layer
- A system Git installation

```sh
bun install        # install frontend dependencies
bun run dev        # frontend-only development server
bun run desktop:dev  # full desktop app in development mode
```

## Checks before you push

Please make sure these pass locally:

```sh
bun run check                    # svelte-check + TypeScript
bun run check:modals             # modal/dialog policy guard (run when modal UI changes)
bun run build                    # frontend production build
bun run test                     # frontend unit/component tests (Vitest)
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
```

## Project conventions

- One main window; VS Code-inspired layout (sidebar, center tabs, bottom console).
- The renderer never touches Git directly. All native work goes through explicit Tauri commands in `src-tauri/src/`.
- Git arguments are always passed as separate process arguments — never interpolated into a shell string.
- Treat repository paths, remote URLs, branch names, and refs as untrusted input; validate in Rust.
- Never log or persist credentials, tokens, or authenticated remote URLs.
- Workspace state lives behind the `WorkspaceStore` trait (`src-tauri/src/workspace_store.rs`); keep it free of secrets.
- Significant architectural decisions are recorded as ADRs in `docs/adr/`.

## Submitting changes

Public contributions go to **[arc2digital/kilt](https://github.com/arc2digital/kilt)** — fork that repo and open a PR against `main`. Changelogs live in [GitHub Releases](https://github.com/arc2digital/kilt/releases); installers are sold on Polar (not Release assets).

1. Fork the repository and create a topic branch.
2. Keep changes focused; one logical change per pull request.
3. Add or update tests for behavior changes (Rust unit tests in `src-tauri/`, frontend tests in `src/**/*.test.ts`).
4. Write clear commit messages describing the *why*, not just the *what*.

## Scope

The MVP intentionally excludes cloning, GitHub authentication, pull requests/issues, `gh` integration, MCP servers, and mobile/web targets. Please open an issue before starting work on anything outside the current MVP plan.

## License

By contributing, you agree that your contributions are dedicated to the public domain under [CC0 1.0](./LICENSE), matching the project license.
