# Releasing Kilt

Development stays on private **geoidesic/kilt** (full history, `ai-harness`, CI).  
Public **arc2digital/kilt** gets **filtered source** as a normal, append-only `main` history, plus a **notes-only GitHub Release** per tag.  
**Pre-built installers** are sold as a once-off convenience buy on **Polar** — they are never attached as free GitHub Release assets.

Version bumps happen **on your machine**. CI never invents commits on geoidesic `main` (that used to diverge from unpushed local work).

```text
local: bump+commit+tag+push  --tag vX.Y.Z-->  matrix build
        |                                        |
        |                                        +--> Polar File Downloads (paid binaries)
        +--> (same tagged SHA) filtered append --> arc2digital/kilt main
                                                 +--> GitHub Release (notes only, no assets)
```

## Cut a release

1. Ensure `main` is clean, green, and **in sync with `origin/main`** (push your work first).
2. From the repo root:
   ```sh
   bun run release:patch   # or release:minor / release:major
   ```
   This bumps version files, commits `Release vX.Y.Z`, tags it, and pushes the commit **and** the tag.
3. The tag push starts **Actions → Release**, which:
   - builds macOS / Windows / Linux bundles
   - appends a filtered `Release vX.Y.Z` commit on [arc2digital/kilt](https://github.com/arc2digital/kilt) `main`, pushes the tag, and creates a **notes-only** GitHub Release (changelog from geoidesic commits since the previous tag; issue links kept)
   - uploads installers to the Polar downloadables benefit

To re-run publish for an existing tag (failed Polar upload, etc.): **Actions → Release → Run workflow** and enter the tag (e.g. `v0.1.4`).

Buyers get installers from Polar’s customer portal. Builders clone arc2digital and run `bun run desktop:build`. Collaborators open PRs against **arc2digital/kilt** `main`.

## Public history model

| Facility | Role |
| --- | --- |
| **Polar** | Paid installers only (never free on GitHub) |
| **Tag `vX.Y.Z`** | Pins exact source on geoidesic **and** arc2digital |
| **GitHub Release on arc2digital** | Changelog (“what’s new”) — **no** installer assets |
| **arc2digital `main`** | Normal growing history that accepts PRs |

geoidesic does **not** get notes-only GitHub Releases; the public face for changelogs is arc2digital.

### Force-push recovery (rare)

Normal publishes use a fast-forward / append push of `main`. Force-push is **not** part of the happy path.

If public `main` must be rewritten (botched sync, accidental junk commit):

```sh
PUBLISH_FORCE_MAIN=1 PUBLISH_FORCE_TAG=1 \
  RELEASE_TAG=vX.Y.Z PUBLISH_TOKEN=... \
  bun scripts/sync-public-source.ts
```

Document why in the PR / issue that triggered recovery. Do not use these flags for routine releases — collaborators’ forks and open PRs will fight rewritten history.

## Secrets and vars (geoidesic/kilt)

| Name | Where | Purpose |
| --- | --- | --- |
| `PUBLISH_TOKEN` | Actions secret | Fine-grained PAT (or classic) with **Contents: write** on `arc2digital/kilt` only. Used to push sanitized source, tags, and create notes-only Releases. |
| `POLAR_ACCESS_TOKEN` | Actions secret | Polar organization access token (`polar_oat_…`) with **`files:write`** and **`benefits:write`**. |
| `POLAR_BENEFIT_ID` | Actions secret | UUID of the **File Downloads** benefit attached to the Kilt binary product. |
| `POLAR_API_BASE` | Actions variable (optional) | Defaults in script to `https://api.polar.sh`. Use `https://sandbox-api.polar.sh` for sandbox. |

### Create `PUBLISH_TOKEN`

1. GitHub → Settings → Developer settings → Fine-grained tokens.
2. Resource owner: **arc2digital** (or your user with admin on the repo).
3. Repository access: only **kilt**.
4. Permissions: **Contents: Read and write** (covers commits, tags, and Releases).
5. Add the token as `PUBLISH_TOKEN` on **geoidesic/kilt** → Settings → Secrets and variables → Actions.

### Create Polar credentials

1. Polar dashboard → Settings → Access Tokens → create OAT with `files:write` + `benefits:write`.
2. Catalog → Benefits → create (or open) a **File Downloads** benefit for the binary product; copy its id → `POLAR_BENEFIT_ID`.
3. Attach that benefit to the Kilt binary product checkout.
4. Store `POLAR_ACCESS_TOKEN` and `POLAR_BENEFIT_ID` on geoidesic/kilt.

## What is stripped from the public tree

See `scripts/public-export-lib.ts`. Always excluded:

- `ai-harness/`
- `.github/` (private CI and agent config)
- `AGENTS.md`
- `plans/`, `repo`
- build outputs (`node_modules`, `dist`, `src-tauri/target`)

Public `README.md` is replaced with [`docs/public-readme.md`](./public-readme.md).

## Release notes

`scripts/sync-public-source.ts` generates the arc2digital Release body from **geoidesic** commits between the previous `v*` tag and the current one:

1. Group commits by `#N` / `/issues/N` (titles looked up on `geoidesic/kilt` when `gh` can see them).
2. Prefer a local **Ollama** summary (`OLLAMA_HOST` / `OLLAMA_MODEL`, default `qwen2.5:7b`).
3. Fall back to cleaned commit subjects when Ollama is unavailable (typical in CI).

Notes intentionally keep issue links. Installer binaries stay on Polar only.

## Local helpers

```sh
# Preview bump without writing (no commit/tag/push)
RELEASE_DRY_RUN=1 bun scripts/release.ts patch --skip-build

# Bump+tag locally without pushing (you must push commit then tag to start CI)
RELEASE_NO_PUSH=1 bun run release:patch

# Preview public export + release notes without pushing
PUBLISH_DRY_RUN=1 RELEASE_TAG=v0.1.6 bun scripts/sync-public-source.ts

# Preview Polar upload
POLAR_DRY_RUN=1 RELEASE_VERSION=0.0.0 RELEASE_ASSETS_DIR=./some-dir bun scripts/upload-polar.ts

# Archive placeholder benefit files only (CI: Actions → Polar archive placeholders)
POLAR_ARCHIVE_PLACEHOLDERS_ONLY=1 bun scripts/upload-polar.ts
```

Each Polar upload **archives** prior benefit files (including placeholders) so
customers only see the latest installer set. Old files remain on the benefit
disabled — re-enable from the Polar UI if needed.

## Signing / notarization

Not wired yet. Unsigned CI artifacts are enough to prove the pipe; add Apple notarization and Windows Authenticode secrets later without changing the Polar vs source split.
