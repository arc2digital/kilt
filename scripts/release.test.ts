import { describe, expect, it } from 'vitest'
import {
  bumpVersion,
  formatReleaseTag,
  parseReleaseArgs,
  relativeVersionPaths,
} from './release-lib.ts'

describe('bumpVersion', () => {
  it('bumps major, minor, and patch', () => {
    expect(bumpVersion('1.2.3', 'major')).toBe('2.0.0')
    expect(bumpVersion('1.2.3', 'minor')).toBe('1.3.0')
    expect(bumpVersion('1.2.3', 'patch')).toBe('1.2.4')
  })

  it('rejects non-semver versions', () => {
    expect(() => bumpVersion('1.2', 'patch')).toThrow(/plain MAJOR.MINOR.PATCH/)
  })
})

describe('formatReleaseTag', () => {
  it('uses a single v-prefixed semver tag with no platform suffix', () => {
    expect(formatReleaseTag('0.2.0')).toBe('v0.2.0')
  })
})

describe('parseReleaseArgs', () => {
  it('accepts bump-only when build is skipped', () => {
    expect(parseReleaseArgs(['minor'], { skipBuild: true })).toEqual({
      bump: 'minor',
      platform: null,
      dryRun: false,
      skipBuild: true,
      noPush: false,
    })
  })

  it('requires a platform when a local bundle build will run', () => {
    expect(() => parseReleaseArgs(['patch'], { skipBuild: false })).toThrow(/Missing platform/)
  })

  it('accepts bump plus platform for local smoke builds', () => {
    expect(parseReleaseArgs(['patch', 'linux'], { skipBuild: false })).toMatchObject({
      bump: 'patch',
      platform: 'linux',
      skipBuild: false,
    })
  })

  it('honours --dry-run and --no-push flags', () => {
    expect(parseReleaseArgs(['minor', '--dry-run', '--no-push'], { skipBuild: true })).toMatchObject({
      dryRun: true,
      noPush: true,
      skipBuild: true,
    })
  })
})

describe('relativeVersionPaths', () => {
  it('lists the three version files relative to the repo root', () => {
    expect(relativeVersionPaths).toEqual([
      'package.json',
      'src-tauri/tauri.conf.json',
      'src-tauri/Cargo.toml',
    ])
  })
})
