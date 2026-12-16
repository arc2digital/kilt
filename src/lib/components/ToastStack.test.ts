/**
 * Tests for the toast stack: it must announce a failed push assertively, show
 * the force-push shortcut and safety verdict, and never trap the user behind
 * a dialog.
 */
import { render, screen } from '@testing-library/svelte'
import userEvent from '@testing-library/user-event'
import { tick } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toastStore } from '../stores/toasts.svelte'
import ToastStack from './ToastStack.svelte'

describe('ToastStack', () => {
  beforeEach(() => {
    toastStore.dismissAll()
  })

  afterEach(() => {
    toastStore.dismissAll()
  })

  it('renders nothing when there are no toasts', () => {
    render(ToastStack)
    expect(screen.queryByLabelText('Notifications')).not.toBeInTheDocument()
  })

  it('announces a failed push assertively with its body', async () => {
    render(ToastStack)
    toastStore.show({
      severity: 'error',
      title: 'Push rejected: local history was rewritten',
      body: 'Local history looks rewritten. Nothing to lose on the remote.',
    })
    await tick()

    const alert = screen.getByRole('alert')
    expect(alert).toHaveAttribute('aria-live', 'assertive')
    expect(alert).toHaveTextContent('Push rejected: local history was rewritten')
    expect(alert).toHaveTextContent('Nothing to lose on the remote.')
  })

  it('shows the force-push shortcut when the toast carries one', async () => {
    render(ToastStack)
    toastStore.show({
      severity: 'error',
      title: 'Push rejected',
      shortcut: '⌘ + Click Push',
      shortcutLabel: 'Force push',
      shortcutHint: 'on the Push button',
    })
    await tick()

    expect(screen.getByText('⌘ + Click Push')).toBeInTheDocument()
    expect(screen.getByText('Force push')).toBeInTheDocument()
    expect(screen.getByText('on the Push button')).toBeInTheDocument()
  })

  it('shows a rebase-pull shortcut with its own label', async () => {
    render(ToastStack)
    toastStore.show({
      severity: 'error',
      title: 'Pull failed: branches diverged',
      shortcut: '⌘ + Click Pull',
      shortcutLabel: 'Rebase pull',
      shortcutHint: 'on the Pull button',
    })
    await tick()

    expect(screen.getByText('⌘ + Click Pull')).toBeInTheDocument()
    expect(screen.getByText('Rebase pull')).toBeInTheDocument()
    expect(screen.getByText('on the Pull button')).toBeInTheDocument()
  })

  it('omits the shortcut row when no shortcut is supplied', async () => {
    render(ToastStack)
    toastStore.show({ severity: 'error', title: 'Push could not reach the remote' })
    await tick()

    expect(screen.queryByText('on the Push button')).not.toBeInTheDocument()
  })

  it('runs a toast action and dismisses the toast', async () => {
    const run = vi.fn()
    render(ToastStack)
    toastStore.show({ severity: 'error', title: 'Push rejected', action: { label: 'Force push', run } })
    await tick()

    await userEvent.click(screen.getByRole('button', { name: 'Force push' }))
    await tick()

    expect(run).toHaveBeenCalledOnce()
    expect(screen.queryByText('Push rejected')).not.toBeInTheDocument()
  })

  it('dismisses a toast without acting when closed', async () => {
    render(ToastStack)
    toastStore.show({ severity: 'error', title: 'Push rejected' })
    await tick()

    await userEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }))
    await tick()

    expect(screen.queryByText('Push rejected')).not.toBeInTheDocument()
    expect(toastStore.toasts).toHaveLength(0)
  })

  it('uses a polite live region for non-error toasts', async () => {
    render(ToastStack)
    toastStore.show({ severity: 'info', title: 'Fetched 12 objects' })
    await tick()

    const status = screen.getByRole('status')
    expect(status).toHaveAttribute('aria-live', 'polite')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('renders the newest toast above older ones', async () => {
    render(ToastStack)
    toastStore.show({ severity: 'info', title: 'Older' })
    toastStore.show({ severity: 'error', title: 'Newest' })
    await tick()

    const titles = screen.getAllByText(/Older|Newest/)
    expect(titles[0]).toHaveTextContent('Newest')
  })
})
