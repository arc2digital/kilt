/**
 * Toast notification store.
 *
 * Holds transient, non-blocking notifications rendered by `ToastStack.svelte`
 * at the app shell level. Toasts carry a severity and an optional action, which
 * is how a failed push advertises the force-push shortcut together with the
 * safety verdict.
 *
 * Toasts are informational only: they never require the user to dismiss them
 * to continue, and every toast has a close control.
 */
import type { RepositoryId } from '../types'

export type ToastSeverity = 'info' | 'success' | 'warning' | 'error'

/** Renders as a button in the toast and performs the recovery in place. */
export type ToastAction = {
  label: string
  run: () => void | Promise<void>
}

export type Toast = {
  id: string
  severity: ToastSeverity
  title: string
  /** Supporting detail; kept short and factual. */
  body?: string
  /** Repository the toast concerns, for context and future filtering. */
  repositoryId?: RepositoryId
  /** Optional keyboard hint rendered as <kbd>, e.g. `⌘ + Click Push`. */
  shortcut?: string
  /** Short name for the shortcut action, e.g. `Force push` or `Rebase pull`. */
  shortcutLabel?: string
  /** Where to use the shortcut, e.g. `on the Push button`. */
  shortcutHint?: string
  /** Optional recovery affordance rendered as a real button. */
  action?: ToastAction
  /** Milliseconds before auto-dismiss; `null` keeps the toast until closed. */
  durationMs: number | null
}

/** Default lifetimes by severity. Warnings linger because they carry a decision. */
const DEFAULT_DURATION_MS: Record<ToastSeverity, number | null> = {
  info: 5_000,
  success: 4_000,
  warning: 12_000,
  error: null,
}

const MAX_TOASTS = 4

function createToastStore() {
  let toasts = $state<Toast[]>([])
  let nextId = 0
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  function dismiss(id: string): void {
    const timer = timers.get(id)
    if (timer !== undefined) {
      clearTimeout(timer)
      timers.delete(id)
    }
    toasts = toasts.filter((toast) => toast.id !== id)
  }

  function dismissAll(): void {
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    toasts = []
  }

  function show(toast: Omit<Toast, 'id' | 'durationMs'> & { durationMs?: number | null }): string {
    const id = `toast-${++nextId}`
    const durationMs =
      toast.durationMs === undefined ? DEFAULT_DURATION_MS[toast.severity] : toast.durationMs
    const entry: Toast = { ...toast, id, durationMs }
    // Newest first; the cap drops the oldest so repeated failures cannot bury
    // the screen under notifications.
    const next = [entry, ...toasts].slice(0, MAX_TOASTS)
    const retained = new Set(next.map((existing) => existing.id))
    // Timers are cleared by identity, not by index arithmetic: an evicted
    // toast must stop its timer, and a *surviving* toast must keep its own.
    for (const [timerId, timer] of timers) {
      if (!retained.has(timerId)) {
        clearTimeout(timer)
        timers.delete(timerId)
      }
    }
    toasts = next
    if (durationMs !== null) {
      timers.set(
        id,
        setTimeout(() => dismiss(id), durationMs),
      )
    }
    return id
  }

  return {
    get toasts() {
      return toasts
    },
    show,
    dismiss,
    dismissAll,
  }
}

export const toastStore = createToastStore()
