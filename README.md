# Kilt

Kilt is a desktop-first, open-source Git client built with Tauri 2, Svelte 5, TypeScript, and Rust.

<img alt="kilt-graph" src="docs/images/kilt-graph.jpg" />

Built with Tauri 2 for macOS, Windows, and Linux. CI produces installers for all three; day-to-day testing is on macOS.

**Source** lives here under the [MIT License](./LICENSE). Clone and build it yourself.

**Pre-built installers** (macOS / Windows / Linux) are a once-off convenience purchase via [Polar](https://buy.polar.sh/polar_cl_wDx6Au1QIcoSOw9xnW7ZySJCFd5QsjQ0ObPZX1zlNq9) — see [arc2.co.uk/products/kilt](https://arc2.co.uk/products/kilt/). Installers are **not** attached to GitHub Releases.

The AI coding harness used to build Kilt is a separate product and is **not** included in this repository.

## Features

[docs/features](./docs/features/index.md) documents each feature.

## Contribute

Open pull requests against this repository’s `main` branch ([arc2digital/kilt](https://github.com/arc2digital/kilt)). Normal Git history is kept here so collaborators can fork and PR without fighting force-pushed snapshots.

Occasional `Release vX.Y.Z` commits are publishes from the private development tree (filtered source). Prefer topic branches and squash-merge **per PR** when contributing.

See [CONTRIBUTING.md](./CONTRIBUTING.md) for checks and conventions.

## Build from source

Requirements: [Bun](https://bun.sh), a Rust toolchain (`rustup`), and system Git.

```sh
bun install
bun run desktop:dev    # development
bun run desktop:build  # production bundle for the host OS
```

## Keyboard shortcuts

See [docs/features/keyboard.md](./docs/features/keyboard.md).

## Releases vs Polar

| Where | What |
| --- | --- |
| **[Releases](https://github.com/arc2digital/kilt/releases)** | Changelog for each `vX.Y.Z` (what’s new, with issue links). **No** `.dmg` / `.exe` / AppImage attachments. |
| **[Polar](https://buy.polar.sh/polar_cl_wDx6Au1QIcoSOw9xnW7ZySJCFd5QsjQ0ObPZX1zlNq9)** | Paid pre-built installers for macOS, Windows, and Linux. |
| **Tags `vX.Y.Z`** | Exact source pin for that release. |

Day-to-day development of private tooling happens elsewhere; this public tree is the contribution and changelog surface.
