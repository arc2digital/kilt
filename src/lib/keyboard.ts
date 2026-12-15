/**
 * Shared keyboard-navigation helpers for accessible widget behavior
 * (roving tabindex across tab lists, menus, and lists).
 */

export type Direction = 'next' | 'prev'

/** Matches Cmd/Ctrl+R for refreshing the current view. */
export function isRefreshShortcut(event: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'code'>): boolean {
  return (event.ctrlKey || event.metaKey) && event.code === 'KeyR'
}

/** Matches the platform-independent Option/Alt+` shortcut for the console. */
export function isConsoleToggleShortcut(event: Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'code'>): boolean {
  return event.altKey && event.code === 'Backquote' && !event.ctrlKey && !event.metaKey
}

/**
 * Matches the platform's primary modifier plus ` for toggling the centre panel
 * between commit history and working tree changes: Cmd+` on macOS, Ctrl+`
 * elsewhere.
 *
 * Requiring exactly one of Ctrl/Meta is what makes a single implementation
 * serve both platforms -- holding both, or neither, is some other chord and
 * must fall through rather than toggle. Alt is excluded outright so the
 * existing Option/Alt+` console shortcut keeps working.
 */
export function isCenterViewToggleShortcut(
  event: Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'code'>,
): boolean {
  if (event.altKey || event.ctrlKey === event.metaKey) return false
  return event.code === 'Backquote'
}

export type CenterViewShortcutHint = {
  /** Value for `aria-keyshortcuts`, using the platform's own modifier token. */
  ariaKeyShortcuts: string
  /** Human-readable label for the button's tooltip. */
  label: string
}

/**
 * Describes how the centre-view toggle is invoked on the current platform, for
 * `aria-keyshortcuts` and the button tooltip.
 *
 * This is presentation only. `isCenterViewToggleShortcut` deliberately accepts
 * either modifier on every platform, so a mislabelled hint can mislead but
 * never break the shortcut. That asymmetry is intentional: a wrong label
 * costs a confused user, whereas rejecting Cmd on Linux would cost the user
 * their working shortcut.
 *
 * `navigator.platform` is deprecated and is the empty string under jsdom, so
 * it is read defensively and the caller passes the value in rather than this
 * function touching the global.
 */
export function describeCenterViewShortcut(platform: string | undefined): CenterViewShortcutHint {
  return /mac/i.test(platform ?? '')
    ? { ariaKeyShortcuts: 'Meta+Backquote', label: '⌘ + `' }
    : { ariaKeyShortcuts: 'Control+Backquote', label: 'Ctrl + `' }
}

export type UiScaleShortcut = 'increase' | 'decrease' | 'reset'

/** Matches Cmd/Ctrl plus, minus, or zero without intercepting other modifiers. */
export function getUiScaleShortcut(
  event: Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'key' | 'code'>,
): UiScaleShortcut | null {
  if (event.altKey || event.ctrlKey === event.metaKey) return null

  if (event.key === '+' || event.key === '=' || event.code === 'NumpadAdd') return 'increase'
  if (event.key === '-' || event.code === 'NumpadSubtract') return 'decrease'
  if (event.key === '0' || event.code === 'Numpad0') return 'reset'
  return null
}

/** Returns the index that arrow navigation should move to, wrapping at the ends. */
export function wrapIndex(current: number, direction: Direction, length: number): number {
  if (length === 0) return current
  const step = direction === 'next' ? 1 : -1
  return (current + step + length) % length
}

/**
 * Keydown handler for an individual item in a roving-tabindex list.
 * Arrow Up/Left moves focus to the previous item, Down/Right to the next,
 * Home/End jump to the ends. `items` is the DOM-ordered element list and
 * `event.currentTarget` is the focused item.
 */
export function createItemKeydownHandler(getItems: () => (HTMLElement | null)[]) {
  return (event: KeyboardEvent) => {
    const items = getItems()
    const current = event.currentTarget as HTMLElement
    const currentIndex = items.findIndex((item) => item === current)
    if (currentIndex === -1) return

    let target: HTMLElement | undefined
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowRight':
        target = items[wrapIndex(currentIndex, 'next', items.length)] ?? undefined
        break
      case 'ArrowUp':
      case 'ArrowLeft':
        target = items[wrapIndex(currentIndex, 'prev', items.length)] ?? undefined
        break
      case 'Home':
        target = items[0] ?? undefined
        break
      case 'End':
        target = items[items.length - 1] ?? undefined
        break
      default:
        return
    }
    if (target) {
      event.preventDefault()
      target.focus()
    }
  }
}
