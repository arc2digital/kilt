import { describe, expect, it } from 'vitest'
import {
  cleanCommitSubject,
  getIssueReferences,
  isNoiseCommit,
  summarizeFromCommits,
  type ReleaseCommit,
} from './public-release-notes-lib.ts'

function commit(partial: Partial<ReleaseCommit> & { subject: string }): ReleaseCommit {
  return {
    sha: partial.sha || 'abc123',
    subject: partial.subject,
    body: partial.body || '',
    author: partial.author || 'dev',
  }
}

describe('getIssueReferences', () => {
  it('extracts #N and /issues/N refs', () => {
    expect(
      getIssueReferences([
        commit({ subject: 'Fix push toast (#14)' }),
        commit({
          subject: 'Docs',
          body: 'See https://github.com/geoidesic/kilt/issues/17 for the plan.',
        }),
        commit({ subject: 'Also #14 again' }),
      ]),
    ).toEqual(['14', '17'])
  })
})

describe('isNoiseCommit', () => {
  it('filters release and chore bump commits', () => {
    expect(isNoiseCommit('Release v0.1.6')).toBe(true)
    expect(isNoiseCommit('chore: bump version to 0.1.6')).toBe(true)
    expect(isNoiseCommit('Fix force-push dialog')).toBe(false)
  })
})

describe('cleanCommitSubject', () => {
  it('strips conventional prefixes and issue refs from bullet text', () => {
    expect(cleanCommitSubject('fix: handle empty status (#12)')).toBe('handle empty status')
    expect(
      cleanCommitSubject('feat: sync public — https://github.com/geoidesic/kilt/issues/17'),
    ).toBe('sync public —')
  })
})

describe('summarizeFromCommits', () => {
  it('returns deduped bullets and preserves nothing that looks like a heading', () => {
    const bullets = summarizeFromCommits([
      commit({ subject: 'Fix push recovery (#15)' }),
      commit({ subject: 'fix: Fix push recovery (#15)' }),
      commit({ subject: 'Update docs' }),
    ])
    expect(bullets[0]).toMatch(/^- /)
    expect(bullets.some((b) => b.includes('#15'))).toBe(false)
    expect(bullets).toContain('- Update docs')
  })
})
