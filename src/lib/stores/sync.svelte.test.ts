import { beforeEach, describe, expect, it } from 'vitest'
import { syncStore } from './sync.svelte'
import type { GitStatus } from '../types'

function status(overrides: Partial<GitStatus> = {}): GitStatus {
  return {
    repositoryId: 'repo-1',
    branch: 'feature/ui',
    upstream: null,
    ahead: 0,
    behind: 0,
    staged: [],
    unstaged: [],
    untracked: [],
    conflicts: [],
    operationInProgress: null,
    ...overrides,
  }
}

describe('syncStore.unpublishedBranchFor', () => {
  beforeEach(() => {
    syncStore.clear('repo-1')
    syncStore.clear('repo-2')
  })

  it('returns the branch name when it has no upstream', () => {
    syncStore.setStatus(status())

    expect(syncStore.unpublishedBranchFor('repo-1')).toBe('feature/ui')
  })

  it('returns null once the branch tracks a remote branch', () => {
    syncStore.setStatus(status({ upstream: 'origin/feature/ui' }))

    expect(syncStore.unpublishedBranchFor('repo-1')).toBeNull()
  })

  it('returns null before any status has been read', () => {
    expect(syncStore.unpublishedBranchFor('repo-1')).toBeNull()
  })

  it('returns null for a detached HEAD, which has no branch to publish', () => {
    syncStore.setStatus(status({ branch: null }))

    expect(syncStore.unpublishedBranchFor('repo-1')).toBeNull()
  })

  it('tracks repositories independently', () => {
    syncStore.setStatus(status())
    syncStore.setStatus(status({ repositoryId: 'repo-2', branch: 'main', upstream: 'origin/main' }))

    expect(syncStore.unpublishedBranchFor('repo-1')).toBe('feature/ui')
    expect(syncStore.unpublishedBranchFor('repo-2')).toBeNull()
  })

  it('follows the status after a push establishes an upstream', () => {
    syncStore.setStatus(status())
    expect(syncStore.unpublishedBranchFor('repo-1')).toBe('feature/ui')

    syncStore.setStatus(status({ upstream: 'origin/feature/ui' }))

    expect(syncStore.unpublishedBranchFor('repo-1')).toBeNull()
  })

  it('stops reporting a branch once the repository is removed', () => {
    syncStore.setStatus(status())
    syncStore.clear('repo-1')

    expect(syncStore.unpublishedBranchFor('repo-1')).toBeNull()
  })
})
