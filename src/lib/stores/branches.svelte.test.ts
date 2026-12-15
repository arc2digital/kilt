import { beforeEach, describe, expect, it } from 'vitest'
import { branchStore } from './branches.svelte'
import type { Branch } from '../types'

function branch(name: string, isCurrent = false): Branch {
  return {
    name,
    ref: `refs/heads/${name}`,
    type: 'local',
    head: 'abc1234',
    isCurrent,
    upstream: null,
    ahead: 0,
    behind: 0,
  }
}

describe('branchStore', () => {
  beforeEach(() => {
    branchStore.clear('repo-1')
    branchStore.clear('repo-2')
  })

  it('reports no branches before any load', () => {
    // `null` rather than `[]` so a caller can tell "not read yet" from
    // "read, and there are none".
    expect(branchStore.branchesFor('repo-1')).toBeNull()
  })

  it('keeps branches per repository', () => {
    branchStore.setBranches('repo-1', [branch('main', true)])
    branchStore.setBranches('repo-2', [branch('other', true)])

    expect(branchStore.branchesFor('repo-1')?.map((b) => b.name)).toEqual(['main'])
    expect(branchStore.branchesFor('repo-2')?.map((b) => b.name)).toEqual(['other'])
  })

  it('is the single source both components read', () => {
    // Regression guard for the bug this store was added to fix: the branch list
    // was fetched independently by two components, so a branch created in one
    // did not appear in the other until a manual refresh. With one store, a
    // write is visible to every reader.
    branchStore.setBranches('repo-1', [branch('main', true)])
    expect(branchStore.branchesFor('repo-1')).toHaveLength(1)

    branchStore.setBranches('repo-1', [branch('main', true), branch('feature/new')])
    expect(branchStore.branchesFor('repo-1')?.map((b) => b.name)).toEqual(['main', 'feature/new'])
  })

  it('lets only the newest request write', () => {
    // A slow earlier response must not overwrite fresher data.
    const first = branchStore.beginRequest('repo-1')
    const second = branchStore.beginRequest('repo-1')

    expect(branchStore.isCurrentRequest('repo-1', first)).toBe(false)
    expect(branchStore.isCurrentRequest('repo-1', second)).toBe(true)
  })

  it('tracks requests per repository', () => {
    const repoOne = branchStore.beginRequest('repo-1')
    const repoTwo = branchStore.beginRequest('repo-2')

    expect(branchStore.isCurrentRequest('repo-1', repoOne)).toBe(true)
    expect(branchStore.isCurrentRequest('repo-2', repoTwo)).toBe(true)
  })

  it('clears a repository without touching others', () => {
    branchStore.setBranches('repo-1', [branch('main', true)])
    branchStore.setBranches('repo-2', [branch('other', true)])

    branchStore.clear('repo-1')

    expect(branchStore.branchesFor('repo-1')).toBeNull()
    expect(branchStore.branchesFor('repo-2')).not.toBeNull()
  })
})
