/**
 * Tests for the toast store: ordering, eviction, dismissal, and auto-dismiss.
 *
 * Uses fake timers so lifetime behavior is asserted deterministically instead
 * of waiting on real timeouts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toastStore } from './toasts.svelte'

describe('toastStore', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    toastStore.dismissAll()
  })

  afterEach(() => {
    toastStore.dismissAll()
    vi.useRealTimers()
  })

  it('renders nothing until a toast is shown', () => {
    expect(toastStore.toasts).toEqual([])
  })

  it('shows the newest toast first', () => {
    toastStore.show({ severity: 'info', title: 'First' })
    toastStore.show({ severity: 'info', title: 'Second' })

    expect(toastStore.toasts.map((toast) => toast.title)).toEqual(['Second', 'First'])
  })

  it('auto-dismisses timed toasts and keeps error toasts until closed', () => {
    toastStore.show({ severity: 'info', title: 'Info' })
    toastStore.show({ severity: 'error', title: 'Error' })

    vi.advanceTimersByTime(60_000)

    expect(toastStore.toasts.map((toast) => toast.title)).toEqual(['Error'])
  })

  it('evicts the oldest toast past the cap and drops its pending timer', () => {
    for (let index = 0; index < 6; index += 1) {
      toastStore.show({ severity: 'info', title: `Toast ${index}` })
    }

    expect(toastStore.toasts).toHaveLength(4)
    expect(toastStore.toasts.map((toast) => toast.title)).toEqual(['Toast 5', 'Toast 4', 'Toast 3', 'Toast 2'])

    // Evicted timers must not fire against ids the store no longer holds.
    expect(() => vi.advanceTimersByTime(30_000)).not.toThrow()
    expect(toastStore.toasts).toHaveLength(0)
  })

  it('honours an explicit duration override', () => {
    toastStore.show({ severity: 'error', title: 'Sticky', durationMs: 1_000 })

    vi.advanceTimersByTime(1_500)

    expect(toastStore.toasts).toHaveLength(0)
  })

  it('keeps a toast with no auto-dismiss duration', () => {
    toastStore.show({ severity: 'error', title: 'Sticky', durationMs: null })

    vi.advanceTimersByTime(600_000)

    expect(toastStore.toasts.map((toast) => toast.title)).toEqual(['Sticky'])
  })

  it('dismisses a single toast by id', () => {
    const id = toastStore.show({ severity: 'warning', title: 'Warning' })
    toastStore.show({ severity: 'info', title: 'Info' })

    toastStore.dismiss(id)

    expect(toastStore.toasts.map((toast) => toast.title)).toEqual(['Info'])
  })

  it('assigns unique ids so repeated failures do not collide', () => {
    const first = toastStore.show({ severity: 'error', title: 'Rejected' })
    const second = toastStore.show({ severity: 'error', title: 'Rejected' })

    expect(first).not.toBe(second)
    expect(toastStore.toasts).toHaveLength(2)
  })

  it('carries the repository, shortcut, and action through to the toast', () => {
    const run = vi.fn()
    toastStore.show({
      severity: 'error',
      repositoryId: 'repo-1',
      title: 'Push rejected',
      body: 'Force push is safe here.',
      shortcut: '⌘ + Click Push',
      action: { label: 'Force push', run },
    })

    const toast = toastStore.toasts[0]
    expect(toast.repositoryId).toBe('repo-1')
    expect(toast.shortcut).toBe('⌘ + Click Push')
    expect(toast.action?.label).toBe('Force push')

    toast.action?.run()
    expect(run).toHaveBeenCalledOnce()
  })
})
