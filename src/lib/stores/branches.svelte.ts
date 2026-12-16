import type { Branch, RepositoryId } from '../types'

/**
 * Per-repository branch list, shared by every component that shows branches.
 *
 * The branch list used to be fetched independently by `RepositoryView` (for the
 * Switch modal) and `DetailsSidebar` (for the Branches tab), each keeping a
 * private copy. Creating a branch refreshed only the component that performed the
 * action, so a new branch did not appear in the other panel until its manual
 * refresh was pressed. Two copies of one fact cannot stay consistent; there is
 * now one.
 *
 * Keyed by repository id, as `syncStore` is, so switching repositories cannot
 * show one repository's branches under another's name.
 */
function createBranchStore() {
  let repositoryBranches = $state<Record<RepositoryId, Branch[]>>({})
  /**
   * In-flight request counter per repository, so a slow load cannot overwrite a
   * newer one and a superseded response cannot clear a fresh loading flag.
   *
   * Deliberately NOT `$state`: nothing renders this, and making it reactive
   * created an unbounded `$effect` cycle. `loadBranches` calls `beginRequest`
   * before its first `await`, so the write lands inside the caller's
   * synchronous body. A `$state` write there is tracked as a dependency of
   * whichever effect called the loader, so the effect re-ran, issued the load
   * again, wrote again, and the app froze with `effect_update_depth_exceeded`.
   * `loadStatus` and `loadHistory` do not loop because they await the IPC call
   * before touching any store state.
   *
   * A plain variable keeps the guard fully functional while removing it from the
   * reactive graph, so no component can depend on a value that only exists to
   * deduplicate requests.
   */
  const requests = new Map<RepositoryId, number>()

  function setBranches(repositoryId: RepositoryId, branches: Branch[]): void {
    repositoryBranches[repositoryId] = branches
  }

  /** Branches for a repository; `null` when none have been read yet. */
  function branchesFor(repositoryId: RepositoryId): Branch[] | null {
    return repositoryBranches[repositoryId] ?? null
  }

  /** Starts a load and returns its token, for `loadBranches` to compare against. */
  function beginRequest(repositoryId: RepositoryId): number {
    const token = (requests.get(repositoryId) ?? 0) + 1
    requests.set(repositoryId, token)
    return token
  }

  /** `true` while this is the most recent request for the repository. */
  function isCurrentRequest(repositoryId: RepositoryId, token: number): boolean {
    return requests.get(repositoryId) === token
  }

  function clear(repositoryId: RepositoryId): void {
    delete repositoryBranches[repositoryId]
    requests.delete(repositoryId)
  }

  return { setBranches, branchesFor, beginRequest, isCurrentRequest, clear }
}

export const branchStore = createBranchStore()