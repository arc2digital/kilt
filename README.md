# Kilt

Kilt is a desktop-first, open-source Git client built with Tauri 2, Svelte 5, TypeScript, and Rust.

**Source** lives here under [CC0 1.0](./LICENSE). Clone and build it yourself.

**Pre-built installers** (macOS / Windows / Linux) are a once-off convenience purchase via [Polar](https://polar.sh) — linked from [arc2.co.uk](https://arc2.co.uk) when the product page is live. Installers are **not** attached to GitHub Releases.

The AI coding harness used to build Kilt is a separate product and is **not** included in this repository.

## Build from source

Requirements: [Bun](https://bun.sh), a Rust toolchain (`rustup`), and system Git.

```sh
bun install
bun run desktop:dev    # development
bun run desktop:build  # production bundle for the host OS
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for checks and conventions.

## Releases

Version tags (`vX.Y.Z`) mark sanitized source snapshots. Day-to-day development happens in a private repository; this public tree does not carry that history.
