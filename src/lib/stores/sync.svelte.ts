import type { GitStatus, RepositoryId } from '../types'

function createSyncStore() {
  let repositoryStates = $state<Record<RepositoryId, GitStatus>>({})

  function setStatus(status: GitStatus): void {
    repositoryStates[status.repositoryId] = {
      ...status,
      staged: [...status.staged],
      unstaged: [...status.unstaged],
      untracked: [...status.untracked],
    }
  }

  function statusFor(repositoryId: RepositoryId): GitStatus | null {
    return repositoryStates[repositoryId] ?? null
  }

  /**
   * Returns the current branch's name when that branch exists only on this
   * machine, or `null` when it is published (or unknown).
   *
   * Git only reports `branch.upstream` once a branch has been pushed to, or
   * explicitly configured to track, a remote branch. A `null` upstream is
   * therefore the one reliable signal that pushing will *create* the remote
   * branch instead of updating it, which is the state the Details panel and
   * the Push button both need to warn about.
   *
   * A detached HEAD also has no upstream, but it has no branch name to publish,
   * so it is deliberately excluded. A configured-but-deleted upstream still
   * counts as published here: re-creating it is the normal recovery path and
   * Git reports it as tracked, not as an untracked local branch.
   *
   * `null` is also returned before any status has been read, so callers never
   * warn on an unexamined repository.
   */
  function unpublishedBranchFor(repositoryId: RepositoryId): string | null {
    const status = repositoryStates[repositoryId]
    if (!status?.branch || status.upstream) return null
    return status.branch
  }

  function clear(repositoryId: RepositoryId): void {
    delete repositoryStates[repositoryId]
  }

  return { setStatus, statusFor, unpublishedBranchFor, clear }
}

export const syncStore = createSyncStore()