/**
 * Git operation store.
 *
 * Tracks in-flight and completed Git operations with loading, error, and
 * success state, keyed by operation id.
 */
import type { GitCommandRecord, GitOperation, KiltError, OperationResult, RepositoryId } from '../types'

export type TrackedOperation = {
  id: string
  operation: GitOperation
  repositoryId: RepositoryId
  state: 'running' | 'succeeded' | 'failed'
  record: GitCommandRecord | null
  error: KiltError | null
  /** Serialized result payload for succeeded operations. */
  result: string | null
}

function createOperationStore() {
  let operations = $state<TrackedOperation[]>([])
  const MAX_HISTORY = 50

  function start(operation: GitOperation, repositoryId: RepositoryId, id: string): TrackedOperation {
    const tracked: TrackedOperation = {
      id,
      operation,
      repositoryId,
      state: 'running',
      record: null,
      error: null,
      result: null,
    }
    operations = [tracked, ...operations].slice(0, MAX_HISTORY)
    return tracked
  }

  function finish(id: string, result: OperationResult<string>) {
    operations = operations.map((tracked) =>
      tracked.id === id
        ? {
            ...tracked,
            state: result.state === 'ok' ? 'succeeded' : 'failed',
            record: result.record,
            error: result.state === 'error' ? result.error : null,
            result: result.state === 'ok' ? result.data : null,
          }
        : tracked,
    )
  }

  function latestFor(repositoryId: RepositoryId, operation: GitOperation): TrackedOperation | undefined {
    return operations.find((tracked) => tracked.repositoryId === repositoryId && tracked.operation === operation)
  }

  function clear() {
    operations = []
  }

  return {
    get operations() {
      return operations
    },
    start,
    finish,
    latestFor,
    clear,
  }
}

export const operationStore = createOperationStore()
