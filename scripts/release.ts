/**
 * Cuts a release version: bumps the shared semver, optionally builds one
 * desktop bundle locally, commits the version change, and tags `v<semver>`.
 *
 * Product releases are owned by `.github/workflows/release.yml`: filtered
 * source → arc2digital/kilt, installers → Polar (not free GitHub assets).
 * This script is the bump/tag helper that workflow (and optional local smoke
 * builds) call.
 *
 * Usage:
 *   bun scripts/release.ts <major|minor|patch>              # bump only (CI)
 *   bun scripts/release.ts <major|minor|patch> <platform>   # local smoke build
 *   bun run release:<major|minor|patch>
 *   bun run release:<major|minor|patch>:<macos|windows|linux>
 *
 * `package.json` is the single source of truth for the version. This script
 * mirrors it into `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`.
 *
 * Tags are always `vMAJOR.MINOR.PATCH` (no platform suffix). One GitHub
 * Release carries every OS asset.
 *
 * arc2digital/kilt gets a filtered orphan source snapshot (no private history,
 * no ai-harness). Installers go to Polar as a paid convenience buy.
 *
 * CI compatibility
 * ----------------
 *   - `RELEASE_DRY_RUN=1` / `--dry-run`: no writes, commit, tag, or push.
 *   - `RELEASE_SKIP_BUILD=1` / `--skip-build`: skip the bundle build. When
 *     build is skipped, platform is optional (CI prepare job).
 *   - `RELEASE_NO_PUSH=1` / `--no-push`: commit and tag locally; leave push
 *     to the caller (CI pushes tags to geoidesic only).
 *   - Prints `RELEASE_VERSION=<semver>` and `RELEASE_TAG=<tag>` for
 *     `GITHUB_OUTPUT`.
 */

import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import {
  PLATFORM_CONFIG,
  bumpVersion,
  fail,
  formatReleaseTag,
  parseReleaseArgs,
  relativeVersionPaths,
  setCargoVersion,
  type ReleaseOptions,
} from './release-lib.ts'

export {
  PLATFORM_CONFIG,
  bumpVersion,
  fail,
  formatReleaseTag,
  parseReleaseArgs,
  relativeVersionPaths,
  setCargoVersion,
} from './release-lib.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

const TAURI_CONFIG = join(ROOT, 'src-tauri', 'tauri.conf.json')
const PACKAGE_JSON = join(ROOT, 'package.json')
const CARGO_TOML = join(ROOT, 'src-tauri', 'Cargo.toml')

/** Rewrites a JSON file, preserving its existing 2-space indentation. */
function writeJsonVersion(path: string, version: string): void {
  const raw = readFileSync(path, 'utf8')
  const json = JSON.parse(raw) as { version?: string }
  if (typeof json.version !== 'string') {
    fail(`No "version" field found in ${path}.`)
  }
  const indentMatch = /\n(\s+)"/.exec(raw)
  const indent = indentMatch ? indentMatch[1] : '  '
  writeFileSync(path, `${JSON.stringify({ ...json, version }, null, indent)}\n`, 'utf8')
}

function run(
  command: string,
  args: string[],
  label: string,
  env?: Record<string, string>,
): void {
  console.log(`  → ${label}`)
  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: 'inherit',
    ...(env ? { env: { ...process.env, ...env } } : {}),
  })
  if (result.error) fail(`${label} failed to start: ${result.error.message}`)
  if (result.status !== 0) fail(`${label} exited with code ${result.status}.`)
}

function gitAvailable(): boolean {
  const probe = spawnSync('git', ['rev-parse', '--git-dir'], { cwd: ROOT, stdio: 'ignore' })
  return probe.status === 0
}

function exitWithError(message: string): never {
  console.error(`\n  ✗ ${message}\n`)
  process.exit(1)
}

function main(): void {
  let options: ReleaseOptions
  try {
    options = parseReleaseArgs(process.argv.slice(2), {
      skipBuild: process.env.RELEASE_SKIP_BUILD === '1',
      dryRun: process.env.RELEASE_DRY_RUN === '1',
      noPush: process.env.RELEASE_NO_PUSH === '1',
    })
  } catch (caught) {
    exitWithError(caught instanceof Error ? caught.message : String(caught))
  }

  const { bump, platform, dryRun, skipBuild, noPush } = options

  const packageJson = JSON.parse(readFileSync(PACKAGE_JSON, 'utf8')) as { version?: string }
  const startVersion = packageJson.version
  if (typeof startVersion !== 'string') {
    exitWithError('No "version" field found in package.json.')
  }

  let newVersion: string
  try {
    newVersion = bumpVersion(startVersion, bump)
  } catch (caught) {
    exitWithError(caught instanceof Error ? caught.message : String(caught))
  }
  const tag = formatReleaseTag(newVersion)

  console.log(`\n  Kilt release — ${bump}${platform ? ` on ${platform}` : ' (version only)'}`)
  console.log(`    from  ${startVersion}`)
  console.log(`    to    ${newVersion}`)
  console.log(`    tag   ${tag}\n`)

  if (dryRun) {
    console.log('  ! Dry run: no files are written and nothing is committed, tagged, or pushed.\n')
  }

  if (dryRun) {
    console.log('  ! Dry run: would update tauri.conf.json, package.json, Cargo.toml')
  } else {
    try {
      writeJsonVersion(TAURI_CONFIG, newVersion)
      writeJsonVersion(PACKAGE_JSON, newVersion)
      writeFileSync(CARGO_TOML, setCargoVersion(readFileSync(CARGO_TOML, 'utf8'), newVersion), 'utf8')
    } catch (caught) {
      exitWithError(caught instanceof Error ? caught.message : String(caught))
    }
    console.log('  ✓ Version updated in tauri.conf.json, package.json, Cargo.toml')
  }

  if (skipBuild) {
    console.log('  ! Skipping bundle build (RELEASE_SKIP_BUILD).')
  } else {
    if (!platform) {
      exitWithError('Internal error: platform required when building.')
    }
    const configFlag = PLATFORM_CONFIG[platform]
    try {
      run(
        'bun',
        ['run', 'desktop:build', ...(configFlag ? ['--', '--config', configFlag] : [])],
        `Building ${platform} bundle…`,
        platform === 'macos' ? { KILT_SKIP_INSTALL: '1' } : undefined,
      )
    } catch (caught) {
      exitWithError(caught instanceof Error ? caught.message : String(caught))
    }
  }

  if (dryRun) {
    console.log(`\n  Dry run complete. Would tag ${tag}.\n`)
    console.log(`RELEASE_VERSION=${newVersion}`)
    console.log(`RELEASE_TAG=${tag}\n`)
    process.exit(0)
  }

  if (!gitAvailable()) {
    console.log(`\n  ! No git repository found; version updated but nothing was committed or tagged.`)
    console.log(`    Finished on ${newVersion} (tag would be ${tag}).\n`)
    console.log(`RELEASE_VERSION=${newVersion}`)
    console.log(`RELEASE_TAG=${tag}\n`)
    process.exit(0)
  }

  const status = spawnSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' })
  const dirty = (status.stdout ?? '')
    .split('\n')
    .filter(Boolean)
    .filter((line) => {
      const file = line.slice(3).trim()
      return !relativeVersionPaths.some((p: string) => file === p || file.endsWith(p))
    })

  if (dirty.length > 0) {
    exitWithError(
      `Working tree has unrelated changes:\n${dirty.map((l) => `      ${l}`).join('\n')}\n` +
        '    Commit or stash them before releasing.',
    )
  }

  try {
    run('git', ['add', ...relativeVersionPaths], 'Staging version files…')
    run('git', ['commit', '-m', `Release ${tag}`], 'Committing release…')
    run('git', ['tag', '-a', tag, '-m', `Release ${tag}`], `Tagging ${tag}…`)
    if (noPush) {
      console.log('  ! Skipping push (RELEASE_NO_PUSH); commit and tag are local only.')
    } else {
      run('git', ['push'], 'Pushing commit…')
      run('git', ['push', 'origin', tag], `Pushing tag ${tag}…`)
    }
  } catch (caught) {
    exitWithError(caught instanceof Error ? caught.message : String(caught))
  }

  console.log(`\n  ✓ Release complete — started on ${startVersion}, finished on ${newVersion} (${tag})\n`)
  console.log(`RELEASE_VERSION=${newVersion}`)
  console.log(`RELEASE_TAG=${tag}\n`)
}

const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]
if (isMain) {
  main()
}
