# Use versioned JSON persistence with atomic writes

- **Status:** Accepted
- **Date:** 2026-09-22

## Context

Kilt is a desktop-only Tauri application. The state it must persist in the MVP is small and single-process:

- Repository entries (path, display name, group)
- Repository groups
- Open workspace tabs and the active tab
- UI state (panel sizes, sidebar tabs, console visibility)

This amounts to hundreds of small records at most, written by one process and read once at startup. The MVP plan left the persistence technology open between SQLite and a small versioned JSON store.

Constraints established in the project:

- The native layer is Rust; `serde` and `serde_json` are already dependencies.
- Credentials must never be persisted in plaintext state.
- Missing or moved repositories must be handled with an explicit recovery state.
- The implementation should allow a future replacement without changing Tauri commands or UI code.

## Decision

Use a **versioned JSON store** as the persistence layer for the MVP, with the following safeguards:

1. **Atomic writes.** Persist by writing to a temporary file and renaming it over the target file, so a crash or power loss cannot leave a truncated or partially written state file.
2. **Schema versioning.** The state file carries a `version` field. Loading applies forward migrations version by version before deserializing into current domain types.
3. **Store abstraction.** Persistence sits behind a Rust trait (for example `WorkspaceStore`) consumed by Tauri commands. The JSON implementation is one implementation of that trait; SQLite can replace it later without touching command or UI code.
4. **Corrupt-file recovery.** If the state file cannot be parsed, back it up (for example `workspace.json.corrupt-<timestamp>`) and start from defaults rather than crashing, surfacing the situation to the user.
5. **No secrets in state.** Repository paths, names, groups, and layout only. No tokens, credentials, or host authentication data.

## Options considered

### Versioned JSON store (selected)

A single JSON file (for example `workspace.json`) in the app data directory with a `version` field, fully loaded at startup and rewritten on change.

- Pros: trivial to implement with existing `serde` dependencies; human-readable and easy to inspect or hand-edit during development; simple version-by-version migration; atomic rename is sufficient crash safety at this scale; the file is easy for users to back up or reset; no schema, SQL, or query layer to maintain.
- Cons: every save rewrites the whole file; no partial updates or queries; interrupted writes corrupt the file unless atomic rename is implemented; migration logic is hand-rolled.

### SQLite

An embedded database file accessed through a Rust crate such as `rusqlite`.

- Pros: transactional and crash-safe out of the box; partial updates, indexes, and queries if the data model grows (for example thousands of repositories or cached commit metadata); mature tooling and migration ecosystems.
- Cons: adds a new native dependency and compile-time cost; the file is binary and harder to inspect or recover by hand; schema and migration scaffolding are disproportionate for roughly six fields of state; its strengths (concurrency, querying, transactions at scale) do not apply to the MVP data volume.

## Consequences

### Positive

- No new dependencies; persistence is implemented with crates already in the build.
- State files remain inspectable, which helps debugging and user support.
- The `WorkspaceStore` trait keeps Tauri commands and UI independent of the storage technology.
- Atomic writes and corrupt-file recovery make the small state file robust without database machinery.
- The decision is explicit and revisitable with a defined trigger (see below).

### Negative or accepted trade-offs

- Every save rewrites the entire state file; acceptable at the current data volume.
- Migrations are hand-rolled per schema version.
- The approach does not scale to querying or caching large datasets locally.

**Trigger to revisit:** if Kilt later caches large Git history or other bulk data locally, or state grows beyond simple documents, re-evaluate SQLite behind the same `WorkspaceStore` trait.

## Follow-up

- Implement the `WorkspaceStore` trait and the JSON implementation in the Rust layer.
- Implement the atomic write utility (temp file + rename).
- Implement `version` handling and forward migration on load.
- Implement corrupt-file backup and default-state recovery.
- Add unit tests for round-trip persistence, version migration, atomic write behavior, and corrupt-file recovery.
- Update the MVP checklist to reflect the decision and remaining implementation work.
