/**
 * Console record store.
 *
 * Holds the command records rendered by the console panel. Entries are
 * appended by the git service after each invocation with the full result
 * (output, exit code, duration, and lifecycle state).
 */
import type { GitCommandRecord, KiltError } from '../types'

export type ConsoleEntryState = 'succeeded' | 'failed' | 'cancelled'

export type ConsoleEntry = {
  record: GitCommandRecord
  state: ConsoleEntryState
  error: KiltError | null
  stdout: string
  stderr: string
  exitCode: number | null
}

const MAX_ENTRIES = 200

function createConsoleStore() {
  let entries = $state<ConsoleEntry[]>([])

  /** Appends a finished command record with its result details. */
  function append(
    record: GitCommandRecord,
    update: Partial<Omit<ConsoleEntry, 'record'>> = {},
  ) {
    entries = [
      ...entries,
      {
        record,
        state: 'succeeded' as ConsoleEntryState,
        error: null,
        stdout: '',
        stderr: '',
        exitCode: null,
        ...update,
      },
    ].slice(-MAX_ENTRIES)
  }

  function clear() {
    entries = []
  }

  return {
    get entries() {
      return entries
    },
    get count() {
      return entries.length
    },
    append,
    clear,
  }
}

export const consoleStore = createConsoleStore()
