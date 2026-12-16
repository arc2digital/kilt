# Adopt Tauri and Svelte for the desktop Git client

- **Status:** Accepted
- **Date:** 2026-09-22

## Context

Kilt is an open-source replacement for desktop Git clients such as Sourcetree and GitKraken. The product is desktop-only, not a web or mobile application. Its initial goals are a single-window, VS Code-inspired interface with grouped repositories in a left sidebar, repository tabs in the center, tabbed sidebars, Git history, and a console showing the actual Git commands being executed.

The MVP must work with local repositories and support `switch`, `fetch`, `pull`, `push`, `checkout`, and `branch`. The native layer must be able to execute the system Git executable, access local files, persist application state, and later support host-specific integrations beginning with GitHub. The project should remain extensible to other hosts, `gh`, and MCP servers without coupling those concerns to the UI.

The project uses Bun for JavaScript package management. macOS is the first packaging target, with Windows and Linux retained as future targets.

## Decision

Use the following stack:

- **Tauri 2** as the desktop application shell
- **Svelte 5** for the renderer UI
- **TypeScript** for frontend code and typed service contracts
- **Vite** for frontend development and builds
- **Rust** for the native layer, Tauri commands, Git process execution, filesystem access, and persistence
- **Bun** for JavaScript dependency installation and scripts
- **The system Git executable** rather than a bundled Git executable

The renderer communicates with native functionality only through typed frontend services and explicit Tauri commands. Git arguments are passed as separate process arguments rather than shell command strings. The UI must not depend on whether the underlying Git service is implemented in Rust or replaced by another implementation later.

The application will remain a single-window desktop product. Web deployment, mobile applications, repository cloning, GitHub authentication, pull requests, issues, `gh`, MCP, and Bitbucket-specific functionality are deferred beyond the MVP.

## Options considered

### Tauri 2 with Svelte, TypeScript, Vite, and Rust

This was selected because Tauri provides the desktop window, webview, permissions, IPC boundary, and packaging while Svelte provides a concise UI model for the dense tabbed/sidebar layout. Rust provides the native process and filesystem layer with strong memory-safety guarantees and an established Tauri integration.

### Electron with Svelte or React

Electron was considered as a practical alternative. It would keep more of the implementation in TypeScript and has a larger JavaScript desktop ecosystem, but it generally has higher resource usage and would require careful preload and IPC security design. Tauri was preferred for the desktop-focused product because its native boundary and application footprint are a better fit.

### Expo and Next.js

Expo and Next.js were discussed but rejected because the product is desktop-only. Expo primarily targets mobile/native React platforms, while Next.js targets web applications and server rendering. Neither is needed for the local filesystem and Git process requirements of this desktop MVP.

### Zig with a custom webview host

Zig was considered because it has strong cross-compilation support, fast compilation, and explicit memory management. A pure Zig desktop host would require assembling or maintaining webview integration, window management, IPC, permissions, packaging, updates, and platform-specific behavior. That infrastructure risk was not justified for the MVP.

### Tauri with a separate Zig Git service

A separate Zig service behind Tauri was considered as a future arrangement. It could preserve Tauri's desktop infrastructure while using Zig for Git/domain logic, but it would add both Rust and Zig to the application and increase MVP complexity. The current decision is to keep the native implementation in Rust while maintaining a service boundary that could permit a future replacement.

### Ziex

Ziex was considered as a Zig full-stack web framework. It is closer to a Zig alternative to a web framework such as Next.js or SvelteKit than to a complete native desktop shell. Using it for Kilt would still require a desktop webview host and would introduce an experimental framework into the MVP. It was therefore not selected for the desktop application.

## Consequences

### Positive

- Kilt has a desktop-first architecture rather than web/mobile abstractions that do not fit the product.
- Svelte and Vite provide a lightweight, productive renderer for the tabbed workspace.
- Tauri supplies cross-platform desktop infrastructure, packaging, permissions, and IPC.
- Rust provides a clear native boundary for Git, filesystem, and persistence operations.
- Separate Tauri commands make native capabilities explicit and testable.
- Using system Git avoids bundling and maintaining another Git distribution.
- The service boundary leaves room for future host providers and a possible alternate native implementation.
- Bun is established as the JavaScript package manager for consistent project commands.

### Negative or accepted trade-offs

- The project requires maintaining Rust in addition to TypeScript and Svelte.
- Tauri's ecosystem is smaller than Electron's for some desktop integrations.
- The application depends on a system Git installation.
- A custom desktop shell or Zig-only implementation is not available without additional infrastructure work.
- macOS is prioritized first, so Windows and Linux behavior still require later verification.
- The current MVP does not include web, mobile, cloning, authentication, or host-specific collaboration features.

## Follow-up

- Complete the Tauri development-shell verification after ensuring the VS Code terminal inherits the Rust/Cargo PATH.
- Replace mock repositories and commits with native repository discovery and Git parsing.
- Implement persistence for repository groups, open tabs, and preferences.
- Implement the supported Git operations and stream structured command records to the console.
- Add Rust, frontend, integration, and desktop smoke tests.
- Configure and verify macOS packaging, then retain Windows/Linux packaging targets.
- Add the GitHub provider boundary before considering `gh`, MCP, or additional hosts.
