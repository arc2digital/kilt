# Kilt

Kilt is a desktop-first, open-source Git client built with Tauri 2, Svelte 5, TypeScript, and Rust.

Built with Tauri 2 for macOS, Windows, and Linux. CI produces installers for all three; day-to-day testing is on macOS.

**Source** lives here under [CC0 1.0](./LICENSE). Clone and build it yourself.

**Pre-built installers** (macOS / Windows / Linux) are a once-off convenience purchase via [Polar](https://buy.polar.sh/polar_cl_wDx6Au1QIcoSOw9xnW7ZySJCFd5QsjQ0ObPZX1zlNq9) — see [arc2.co.uk/products/kilt](https://arc2.co.uk/products/kilt/). Installers are **not** attached to GitHub Releases.

The AI coding harness used to build Kilt is a separate product and is **not** included in this repository.

## Build from source

Requirements: [Bun](https://bun.sh), a Rust toolchain (`rustup`), and system Git.

```sh
bun install
bun run desktop:dev    # development
bun run desktop:build  # production bundle for the host OS
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for checks and conventions.

## Keyboard shortcuts

`⌘` is Command on macOS; use `Ctrl` on Windows and Linux.

| Shortcut | Action |
| --- | --- |
| `⌘/Ctrl` + `` ` `` | Toggle centre view (commit history ↔ working tree) |
| `⌥/Alt` + `` ` `` | Show / hide the console |
| `⌘/Ctrl` + `R` | Refresh the current view |
| `⌘/Ctrl` + `+` / `-` / `0` | Increase / decrease / reset UI scale |
| `⌘/Ctrl` + click **Push** | Force-push with lease (confirmation dialog) |
| `↑` in the commit message field | Fill from the latest commit message |

List and sidebar navigation also use arrow keys, Home, and End. Shortcuts are fixed today; remapping is tracked separately.

## Releases

Version tags (`vX.Y.Z`) mark sanitized source snapshots. Day-to-day development happens in a private repository. Each public cut **force-pushes** an orphan snapshot onto `main`, so this repo’s Git history is intentionally short (current tree + tags), not a full development log.

Once there are collaborators on the public project, we plan to open normal Git history here instead of orphan snapshots.
