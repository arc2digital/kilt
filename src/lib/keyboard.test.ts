import { describe, expect, it } from 'vitest'
import {
  describeCenterViewShortcut,
  getUiScaleShortcut,
  isCenterViewToggleShortcut,
  isConsoleToggleShortcut,
  isRefreshShortcut,
} from './keyboard'

describe('isRefreshShortcut', () => {
  it('matches Cmd/Ctrl+R', () => {
    expect(isRefreshShortcut({ metaKey: true, ctrlKey: false, code: 'KeyR' })).toBe(true)
    expect(isRefreshShortcut({ metaKey: false, ctrlKey: true, code: 'KeyR' })).toBe(true)
  })

  it('ignores bare R and other chords', () => {
    expect(isRefreshShortcut({ metaKey: false, ctrlKey: false, code: 'KeyR' })).toBe(false)
    expect(isRefreshShortcut({ metaKey: true, ctrlKey: false, code: 'KeyS' })).toBe(false)
  })
})

describe('isConsoleToggleShortcut', () => {
  it('matches Option/Alt+Backquote', () => {
    expect(isConsoleToggleShortcut({ altKey: true, code: 'Backquote', ctrlKey: false, metaKey: false })).toBe(true)
  })

  it('does not match Backquote without Alt or with another modifier', () => {
    expect(isConsoleToggleShortcut({ altKey: false, code: 'Backquote', ctrlKey: false, metaKey: false })).toBe(false)
    expect(isConsoleToggleShortcut({ altKey: true, code: 'Backquote', ctrlKey: true, metaKey: false })).toBe(false)
    expect(isConsoleToggleShortcut({ altKey: true, code: 'Backquote', ctrlKey: false, metaKey: true })).toBe(false)
    expect(isConsoleToggleShortcut({ altKey: true, code: 'KeyA', ctrlKey: false, metaKey: false })).toBe(false)
  })
})

describe('isCenterViewToggleShortcut', () => {
  const chord = (overrides: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean; code: string }> = {}) => ({
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    code: 'Backquote',
    ...overrides,
  })

  it('matches Command+` on macOS and Ctrl+` on other platforms', () => {
    expect(isCenterViewToggleShortcut(chord({ metaKey: true }))).toBe(true)
    expect(isCenterViewToggleShortcut(chord({ ctrlKey: true }))).toBe(true)
  })

  it('ignores the chord when both modifiers or neither is held', () => {
    // Cmd+Ctrl+` is a different chord; `ctrlKey === metaKey` rejects both the
    // "both held" and "neither held" shapes with one comparison.
    expect(isCenterViewToggleShortcut(chord({ metaKey: true, ctrlKey: true }))).toBe(false)
    expect(isCenterViewToggleShortcut(chord())).toBe(false)
  })

  it('leaves Option/Alt+` to the console shortcut and ignores other keys', () => {
    expect(isCenterViewToggleShortcut(chord({ altKey: true, metaKey: true }))).toBe(false)
    expect(isCenterViewToggleShortcut(chord({ altKey: true, ctrlKey: true }))).toBe(false)
    expect(isCenterViewToggleShortcut(chord({ metaKey: true, code: 'KeyH' }))).toBe(false)
  })
})

describe('describeCenterViewShortcut', () => {
  it('names Cmd on macOS and Ctrl elsewhere', () => {
    expect(describeCenterViewShortcut('MacIntel').ariaKeyShortcuts).toBe('Meta+Backquote')
    expect(describeCenterViewShortcut('MacIntel').label).toBe('⌘ + `')
    expect(describeCenterViewShortcut('Win32').ariaKeyShortcuts).toBe('Control+Backquote')
    expect(describeCenterViewShortcut('Linux x86_64').label).toBe('Ctrl + `')
  })

  it('falls back to Ctrl when the platform is unknown or absent', () => {
    // jsdom reports an empty `navigator.platform`, so this is the branch the
    // whole renderer test suite has always exercised. It must not fall through
    // to an undefined label or throw.
    expect(describeCenterViewShortcut('').ariaKeyShortcuts).toBe('Control+Backquote')
    expect(describeCenterViewShortcut(undefined).ariaKeyShortcuts).toBe('Control+Backquote')
    expect(describeCenterViewShortcut(undefined).label).toBe('Ctrl + `')
  })

  it('advertises a chord that the predicate actually accepts', () => {
    // The label and the behaviour must not drift apart: whichever modifier the
    // hint names has to be one the matcher honours.
    for (const platform of ['MacIntel', 'Win32', 'Linux x86_64', '']) {
      const { ariaKeyShortcuts } = describeCenterViewShortcut(platform)
      const isMac = ariaKeyShortcuts.startsWith('Meta')
      expect(
        isCenterViewToggleShortcut({
          altKey: false,
          ctrlKey: !isMac,
          metaKey: isMac,
          code: 'Backquote',
        }),
      ).toBe(true)
    }
  })
})

describe('getUiScaleShortcut', () => {
  const shortcut = (key: string, code = '') => ({
    key,
    code,
    altKey: false,
    ctrlKey: false,
    metaKey: true,
  })

  it('matches platform modifier plus and minus, including numpad keys', () => {
    expect(getUiScaleShortcut(shortcut('+'))).toBe('increase')
    expect(getUiScaleShortcut(shortcut('=', 'Equal'))).toBe('increase')
    expect(getUiScaleShortcut({ ...shortcut('', 'NumpadAdd'), key: '' })).toBe('increase')
    expect(getUiScaleShortcut(shortcut('-', 'Minus'))).toBe('decrease')
    expect(getUiScaleShortcut({ ...shortcut('', 'NumpadSubtract'), key: '' })).toBe('decrease')
    expect(getUiScaleShortcut(shortcut('0', 'Digit0'))).toBe('reset')
  })

  it('supports Ctrl on non-macOS platforms and ignores unrelated modifier combinations', () => {
    expect(getUiScaleShortcut({ ...shortcut('+'), metaKey: false, ctrlKey: true })).toBe('increase')
    expect(getUiScaleShortcut({ ...shortcut('+'), metaKey: false, ctrlKey: false })).toBeNull()
    expect(getUiScaleShortcut({ ...shortcut('+'), altKey: true })).toBeNull()
    expect(getUiScaleShortcut({ ...shortcut('+'), ctrlKey: true })).toBeNull()
  })
})