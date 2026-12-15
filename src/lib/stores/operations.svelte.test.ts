/**
 * Tests for the Git operation store: loading, error, and success states.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import type { GitCommandRecord, KiltError, OperationResult } from '../types'
import { operationStore } from './operations.svelte'

function makeRecord(id = 'cmd-1'): GitCommandRecord {
  return {
    id,
    operation: 'status',
    repositoryId: 'repo-1',
    repositoryPath: '/tmp/repo-1',
    executable: '/usr/bin/git',
    args: ['status'],
    startedAt: new Date().toISOString(),
    durationMs: null,
  }
}

function okResult(record: GitCommandRecord, data = ''): OperationResult<string> {
  return { state: 'ok', data, record }
}

function errorResult(record: GitCommandRecord | null, error: KiltError): OperationResult<string> {
  return { state: 'error', error, record }
}

describe('operationStore', () => {
  beforeEach(() => {
    operationStore.clear()
  })

  it('starts an operation in the running state', () => {
    const tracked = operationStore.start('status', 'repo-1', 'cmd-1')
    expect(tracked.state).toBe('running')
    expect(tracked.record).toBeNull()
    expect(tracked.error).toBeNull()
    expect(operationStore.operations).toHaveLength(1)
  })

  it('finishes an operation as succeeded with its result payload', () => {
    const record = makeRecord()
    operationStore.start('status', 'repo-1', 'cmd-1')
    operationStore.finish('cmd-1', okResult(record, 'branch main'))
    const tracked = operationStore.latestFor('repo-1', 'status')
    expect(tracked?.state).toBe('succeeded')
    // Store state is a Svelte $state proxy; compare structurally.
    expect(tracked?.record).toStrictEqual(record)
    expect(tracked?.result).toBe('branch main')
    expect(tracked?.error).toBeNull()
  })

  it('finishes an operation as failed with the structured error', () => {
    const record = makeRecord()
    const error: KiltError = { kind: 'git-failed', message: 'boom', detail: null, hint: null }
    operationStore.start('push', 'repo-1', 'cmd-2')
    operationStore.finish('cmd-2', errorResult(record, error))
    const tracked = operationStore.latestFor('repo-1', 'push')
    expect(tracked?.state).toBe('failed')
    expect(tracked?.error).toStrictEqual(error)
    expect(tracked?.result).toBeNull()
  })

  it('keeps the newest operation first in the list', () => {
    operationStore.start('status', 'repo-1', 'cmd-1')
    operationStore.start('fetch', 'repo-1', 'cmd-2')
    expect(operationStore.operations[0].id).toBe('cmd-2')
    expect(operationStore.operations[1].id).toBe('cmd-1')
  })

  it('finds the latest operation per repository and kind', () => {
    operationStore.start('status', 'repo-1', 'cmd-1')
    operationStore.start('status', 'repo-2', 'cmd-2')
    operationStore.start('fetch', 'repo-1', 'cmd-3')
    expect(operationStore.latestFor('repo-1', 'status')?.id).toBe('cmd-1')
    expect(operationStore.latestFor('repo-2', 'status')?.id).toBe('cmd-2')
    expect(operationStore.latestFor('repo-1', 'fetch')?.id).toBe('cmd-3')
    expect(operationStore.latestFor('repo-2', 'fetch')).toBeUndefined()
  })

  it('caps history at 50 operations', () => {
    for (let i = 0; i < 60; i += 1) {
      operationStore.start('status', 'repo-1', `cmd-${i}`)
    }
    expect(operationStore.operations).toHaveLength(50)
    expect(operationStore.operations[0].id).toBe('cmd-59')
  })

  it('clears all operations', () => {
    operationStore.start('status', 'repo-1', 'cmd-1')
    operationStore.clear()
    expect(operationStore.operations).toHaveLength(0)
  })
})
