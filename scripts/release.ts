/**
 * Cuts a release version locally: bumps the shared semver, optionally builds
 * one desktop bundle, commits the version change, tags `v<semver>`, and pushes
 * both. Pushing the tag triggers `.github/workflows/release.yml`, which builds
 * installers and publishes (CI never invents version commits on main).
 *
 * Usage:
 *   bun run release:patch                                 # bump, commit, tag, push
 *   bun scripts/release.ts <major|minor|patch>            # same, skip local bundle
 *   bun scripts/release.ts <major|minor|patch> <platform> # local smoke build too
 *   bun run release:<major|minor|patch>:<macos|windows|linux>
 *
 * `package.json` is the single source of truth for the version. This script
 * mirrors it into `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`.
 *
 * Tags are always `vMAJOR.MINOR.PATCH` (no platform suffix).
 *
 * Flags / env
 * -----------
 *   - `RELEASE_DRY_RUN=1` / `--dry-run`: no writes, commit, tag, or push.
 *   - `RELEASE_SKIP_BUILD=1` / `--skip-build`: skip the local bundle build
 *     (default for `bun run release:*`).
 *   - `RELEASE_NO_PUSH=1` / `--no-push`: commit and tag locally only; you must
 *     push the commit and tag yourself to start CI.
 *   - Refuses to cut a release when the branch is behind its upstream.
 *   - Prints `RELEASE_VERSION=<semver>` and `RELEASE_TAG=<tag>`.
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

/** Fail closed when local main would diverge from a newer origin tip. */
function assertNotBehindUpstream(): void {
  run('git', ['fetch', 'origin'], 'Fetching origin…')
  const upstream = spawnSync('git', ['rev-parse', '--abbrev-ref', '@{upstream}'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  if (upstream.status !== 0) {
    console.log('  ! No upstream configured; skipping behind-check.')
    return
  }
  const counts = spawnSync('git', ['rev-list', '--left-right', '--count', '@{upstream}...HEAD'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  if (counts.status !== 0) {
    exitWithError('Could not compare this branch to its upstream.')
  }
  const [behindRaw, aheadRaw] = (counts.stdout ?? '').trim().split(/\s+/)
  const behind = Number(behindRaw)
  const ahead = Number(aheadRaw)
  if (!Number.isFinite(behind) || !Number.isFinite(ahead)) {
    exitWithError(`Unexpected ahead/behind output: ${(counts.stdout ?? '').trim()}`)
  }
  if (behind > 0) {
    exitWithError(
      `Branch is ${behind} commit(s) behind upstream (${ahead} ahead). ` +
        'Pull or rebase before releasing so CI is not cut from a divergent tip.',
    )
  }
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
    assertNotBehindUpstream()
    run('git', ['add', ...relativeVersionPaths], 'Staging version files…')
    run('git', ['commit', '-m', `Release ${tag}`], 'Committing release…')
    run('git', ['tag', '-a', tag, '-m', `Release ${tag}`], `Tagging ${tag}…`)
    if (noPush) {
      console.log(
        '  ! Skipping push (RELEASE_NO_PUSH); commit and tag are local only.\n' +
          '    Push the commit, then the tag, to start the Release workflow.',
      )
    } else {
      run('git', ['push'], 'Pushing commit…')
      run('git', ['push', 'origin', tag], `Pushing tag ${tag}…`)
      console.log('  → Tag push starts the Release workflow (build + Polar + public source).')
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
