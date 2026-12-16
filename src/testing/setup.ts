/**
 * Shared Vitest setup.
 *
 * - Registers jest-dom matchers for DOM assertions.
 * - Provides a `crypto.randomUUID` polyfill for jsdom (used by stores and
 *   the git service for command ids).
 */
import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/svelte'
import { afterEach } from 'vitest'
import './mock-tauri'

// @testing-library/svelte does not auto-cleanup under Vitest; unmount
// rendered components after every test so DOM queries stay isolated.
afterEach(() => cleanup())

if (typeof crypto.randomUUID !== 'function') {
  // jsdom lacks randomUUID in some Node versions; fall back to a counter.
  let counter = 0
  Object.defineProperty(crypto, 'randomUUID', {
    value: () => `test-uuid-${(counter += 1)}`,
    configurable: true,
  })
}
