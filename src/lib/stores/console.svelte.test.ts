/**
 * Tests for the console record store: event rendering state (success,
 * failure, cancelled), output capture, and the entry cap.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import type { GitCommandRecord, KiltError } from '../types'
import { consoleStore } from './console.svelte'

function makeRecord(id = 'cmd-1'): GitCommandRecord {
  return {
    id,
    operation: 'status',
    repositoryId: 'repo-1',
    repositoryPath: '/tmp/repo-1',
    executable: '/usr/bin/git',
    args: ['status', '--porcelain=v2'],
    startedAt: new Date().toISOString(),
    durationMs: 42,
  }
}

describe('consoleStore', () => {
  beforeEach(() => {
    consoleStore.clear()
  })

  it('appends a succeeded entry by default', () => {
    consoleStore.append(makeRecord())
    expect(consoleStore.count).toBe(1)
    const entry = consoleStore.entries[0]
    expect(entry.state).toBe('succeeded')
    expect(entry.exitCode).toBeNull()
    expect(entry.stdout).toBe('')
    expect(entry.stderr).toBe('')
    expect(entry.error).toBeNull()
  })

  it('appends a failed entry with output and error details', () => {
    const error: KiltError = { kind: 'git-failed', message: 'boom', detail: 'fatal: x', hint: null }
    consoleStore.append(makeRecord(), {
      state: 'failed',
      stdout: 'partial output',
      stderr: 'fatal: x',
      exitCode: 128,
      error,
    })
    const entry = consoleStore.entries[0]
    expect(entry.state).toBe('failed')
    expect(entry.exitCode).toBe(128)
    expect(entry.stdout).toBe('partial output')
    expect(entry.stderr).toBe('fatal: x')
    // Store state is a Svelte $state proxy; compare structurally.
    expect(entry.error).toStrictEqual(error)
  })

  it('appends a cancelled entry', () => {
    consoleStore.append(makeRecord(), { state: 'cancelled', exitCode: null })
    expect(consoleStore.entries[0].state).toBe('cancelled')
  })

  it('preserves insertion order and keeps the record', () => {
    consoleStore.append(makeRecord('cmd-1'))
    consoleStore.append(makeRecord('cmd-2'))
    expect(consoleStore.entries.map((entry) => entry.record.id)).toEqual(['cmd-1', 'cmd-2'])
  })

  it('caps entries at 200, dropping the oldest', () => {
    for (let i = 0; i < 210; i += 1) {
      consoleStore.append(makeRecord(`cmd-${i}`))
    }
    expect(consoleStore.count).toBe(200)
    expect(consoleStore.entries[0].record.id).toBe('cmd-10')
    expect(consoleStore.entries[199].record.id).toBe('cmd-209')
  })

  it('clears all entries', () => {
    consoleStore.append(makeRecord())
    consoleStore.clear()
    expect(consoleStore.count).toBe(0)
  })
})
