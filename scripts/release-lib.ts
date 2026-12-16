/**
 * Pure helpers for `scripts/release.ts` and its unit tests.
 * Keep this free of `import.meta` / filesystem side effects so Vitest can
 * import it under jsdom.
 */

export const relativeVersionPaths = [
  'package.json',
  'src-tauri/tauri.conf.json',
  'src-tauri/Cargo.toml',
] as const

export type Bump = 'major' | 'minor' | 'patch'
export type Platform = 'macos' | 'windows' | 'linux'

export const PLATFORM_CONFIG: Record<Platform, string | null> = {
  macos: null,
  windows: 'tauri.windows.conf.json',
  linux: 'tauri.linux.conf.json',
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/

export function fail(message: string): never {
  throw new Error(message)
}

export type ReleaseOptions = {
  bump: Bump
  platform: Platform | null
  dryRun: boolean
  skipBuild: boolean
  noPush: boolean
}

export type ParseEnv = {
  skipBuild?: boolean
  dryRun?: boolean
  noPush?: boolean
}

/**
 * Parses CLI args for the release script. Platform is required only when a
 * local bundle build will run; `bun run release:*` uses bump-only + skip-build.
 */
export function parseReleaseArgs(
  args: string[],
  env: ParseEnv = {},
): ReleaseOptions {
  if (args.length === 0) {
    fail(
      'Usage: bun scripts/release.ts <major|minor|patch> [macos|windows|linux] [--dry-run] [--skip-build] [--no-push]',
    )
  }

  const positional = args.filter((arg) => !arg.startsWith('--'))
  const [bumpArg, platformArg] = positional

  if (bumpArg !== 'major' && bumpArg !== 'minor' && bumpArg !== 'patch') {
    fail(`Invalid bump "${bumpArg}". Expected one of: major, minor, patch.`)
  }

  const skipBuild = args.includes('--skip-build') || env.skipBuild === true
  const dryRun = args.includes('--dry-run') || env.dryRun === true
  const noPush = args.includes('--no-push') || env.noPush === true

  let platform: Platform | null = null
  if (platformArg !== undefined) {
    if (!(platformArg in PLATFORM_CONFIG)) {
      fail(`Invalid platform "${platformArg}". Expected one of: macos, windows, linux.`)
    }
    platform = platformArg as Platform
  } else if (!skipBuild) {
    fail('Missing platform. Expected one of: macos, windows, linux.')
  }

  return {
    bump: bumpArg,
    platform,
    dryRun,
    skipBuild,
    noPush,
  }
}

export function bumpVersion(current: string, bump: Bump): string {
  const match = SEMVER.exec(current)
  if (!match) {
    fail(`Current version "${current}" is not a plain MAJOR.MINOR.PATCH semver.`)
  }
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])]
  switch (bump) {
    case 'major':
      return `${major + 1}.0.0`
    case 'minor':
      return `${major}.${minor + 1}.0`
    case 'patch':
      return `${major}.${minor}.${patch + 1}`
  }
}

/** One product tag per version — assets for every OS hang off this tag. */
export function formatReleaseTag(version: string): string {
  return `v${version}`
}

/**
 * Replaces the version on the `[package]` entry of Cargo.toml, leaving every
 * other version-looking line (e.g. dependency versions) untouched.
 */
export function setCargoVersion(contents: string, version: string): string {
  const pattern = /^(\[package\][\s\S]*?^version\s*=\s*)"[^"]*"/m
  if (!pattern.test(contents)) {
    fail('Could not locate the [package] version in src-tauri/Cargo.toml.')
  }
  return contents.replace(pattern, `$1"${version}"`)
}
