# Releasing Kilt

Development stays on private **geoidesic/kilt** (full history, `ai-harness`, CI).  
Public **arc2digital/kilt** gets a **filtered source snapshot** only.  
**Pre-built installers** are sold as a once-off convenience buy on **Polar** — they are not attached as free GitHub Release assets.

Version bumps happen **on your machine**. CI never invents commits on `main` (that used to diverge from unpushed local work).

```text
local: bump+commit+tag+push  --tag vX.Y.Z-->  matrix build
        |                                        |
        |                                        +--> Polar File Downloads (paid binaries)
        +--> (same tagged SHA) orphan filtered --> arc2digital/kilt (public source)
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
   - force-pushes a filtered `main` + tag on [arc2digital/kilt](https://github.com/arc2digital/kilt)
   - uploads installers to the Polar downloadables benefit

To re-run publish for an existing tag (failed Polar upload, etc.): **Actions → Release → Run workflow** and enter the tag (e.g. `v0.1.4`).

Buyers get installers from Polar’s customer portal. Builders clone arc2digital and run `bun run desktop:build`.

## Secrets and vars (geoidesic/kilt)

| Name | Where | Purpose |
| --- | --- | --- |
| `PUBLISH_TOKEN` | Actions secret | Fine-grained PAT (or classic) with **Contents: write** on `arc2digital/kilt` only. Used to force-push the sanitized orphan snapshot. |
| `POLAR_ACCESS_TOKEN` | Actions secret | Polar organization access token (`polar_oat_…`) with **`files:write`** and **`benefits:write`**. |
| `POLAR_BENEFIT_ID` | Actions secret | UUID of the **File Downloads** benefit attached to the Kilt binary product. |
| `POLAR_API_BASE` | Actions variable (optional) | Defaults in script to `https://api.polar.sh`. Use `https://sandbox-api.polar.sh` for sandbox. |

### Create `PUBLISH_TOKEN`

1. GitHub → Settings → Developer settings → Fine-grained tokens.
2. Resource owner: **arc2digital** (or your user with admin on the repo).
3. Repository access: only **kilt**.
4. Permissions: **Contents: Read and write**.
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

## Local helpers

```sh
# Preview bump without writing (no commit/tag/push)
RELEASE_DRY_RUN=1 bun scripts/release.ts patch --skip-build

# Bump+tag locally without pushing (you must push commit then tag to start CI)
RELEASE_NO_PUSH=1 bun run release:patch

# Preview public export without pushing
PUBLISH_DRY_RUN=1 RELEASE_TAG=v0.0.0 bun scripts/sync-public-source.ts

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
