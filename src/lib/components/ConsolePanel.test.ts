/**
 * Component tests for the console panel: event rendering (success, failure,
 * cancelled), expandable records, and clear behavior.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/svelte'
import userEvent from '@testing-library/user-event'
import ConsolePanel from './ConsolePanel.svelte'
import { consoleStore } from '../stores/console.svelte'
import type { GitCommandRecord, KiltError } from '../types'

function makeRecord(overrides: Partial<GitCommandRecord> = {}): GitCommandRecord {
  return {
    id: 'cmd-1',
    operation: 'status',
    repositoryId: 'repo-1',
    repositoryPath: '/tmp/repo-1',
    executable: '/usr/bin/git',
    args: ['status', '--porcelain=v2'],
    startedAt: new Date().toISOString(),
    durationMs: 42,
    ...overrides,
  }
}

function renderPanel(open = true, onclear = () => {}, ontoggle = () => {}) {
  return render(ConsolePanel, { props: { open, onclear, ontoggle } })
}

describe('ConsolePanel', () => {
  beforeEach(() => {
    consoleStore.clear()
  })

  it('shows the empty state when there are no commands', () => {
    renderPanel()
    expect(screen.getByText(/No commands yet/i)).toBeInTheDocument()
    expect(screen.getByText(/0 commands/)).toBeInTheDocument()
  })

  it('renders a succeeded command with its full command line', () => {
    consoleStore.append(makeRecord(), { exitCode: 0 })
    renderPanel()
    expect(screen.getByText(/1 command/)).toBeInTheDocument()
    expect(screen.getByText(/git status --porcelain=v2/)).toBeInTheDocument()
    expect(screen.getByTitle('succeeded')).toBeInTheDocument()
  })

  it('renders failed and cancelled states', () => {
    const error: KiltError = { kind: 'git-failed', message: 'boom', detail: null, hint: null }
    consoleStore.append(makeRecord({ id: 'cmd-1' }), { state: 'failed', exitCode: 128, error })
    consoleStore.append(makeRecord({ id: 'cmd-2' }), { state: 'cancelled' })
    renderPanel()
    expect(screen.getByTitle('failed')).toBeInTheDocument()
    expect(screen.getByTitle('cancelled')).toBeInTheDocument()
    expect(screen.getByText(/2 commands/)).toBeInTheDocument()
  })

  it('expands a newly recorded failure when the console opens', async () => {
    const { rerender } = renderPanel(false)
    const error: KiltError = {
      kind: 'git-failed',
      message: 'branch switch failed',
      detail: 'fatal: bad ref',
      hint: null,
    }
    consoleStore.append(makeRecord(), {
      state: 'failed',
      exitCode: 1,
      error,
      stderr: 'fatal: bad ref',
    })

    await rerender({ open: true, onclear: () => {}, ontoggle: () => {} })

    expect(await screen.findByText(/branch switch failed/)).toBeInTheDocument()
    expect(screen.getAllByText(/fatal: bad ref/)).toHaveLength(2)
  })

  it('scrolls to the bottom whenever a command is appended', async () => {
    const { container } = renderPanel()
    const output = container.querySelector('.console-output') as HTMLDivElement
    Object.defineProperty(output, 'scrollHeight', { configurable: true, value: 640 })
    output.scrollTop = 0

    consoleStore.append(makeRecord(), { exitCode: 0 })

    await waitFor(() => expect(output.scrollTop).toBe(640))
  })

  it('expands a record to show details, output, and errors', async () => {
    const error: KiltError = { kind: 'git-failed', message: 'push rejected', detail: 'fatal: remote rejected', hint: null }
    consoleStore.append(makeRecord(), {
      state: 'failed',
      stdout: 'some stdout',
      stderr: 'fatal: remote rejected',
      exitCode: 128,
      error,
    })
    renderPanel()
    expect(screen.getByTitle('Collapse details')).toBeInTheDocument()
    expect(screen.getByText('Executable')).toBeInTheDocument()
    expect(screen.getByText('/usr/bin/git')).toBeInTheDocument()
    expect(screen.getByText('/tmp/repo-1')).toBeInTheDocument()
    expect(screen.getByText(/some stdout/)).toBeInTheDocument()
    expect(screen.getByText(/push rejected/)).toBeInTheDocument()
    // stderr and the error detail both contain the message.
    expect(screen.getAllByText(/fatal: remote rejected/)).toHaveLength(2)
  })

  it('collapses an expanded record when clicked again', async () => {
    const user = userEvent.setup()
    consoleStore.append(makeRecord())
    renderPanel()
    await user.click(screen.getByTitle('Expand details'))
    expect(screen.getByText('Executable')).toBeInTheDocument()
    await user.click(screen.getByTitle('Collapse details'))
    expect(screen.queryByText('Executable')).not.toBeInTheDocument()
  })

  it('clears all records from the clear button', async () => {
    const user = userEvent.setup()
    const onclear = vi.fn()
    consoleStore.append(makeRecord())
    renderPanel(true, onclear)
    await user.click(screen.getByRole('button', { name: 'Clear' }))
    expect(onclear).toHaveBeenCalledTimes(1)
  })

  it('hides the output area when collapsed', () => {
    consoleStore.append(makeRecord())
    renderPanel(false)
    expect(screen.queryByText(/No commands yet/i)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Expand console' })).toBeInTheDocument()
  })
})
