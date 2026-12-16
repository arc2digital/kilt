/**
 * Tests for the workspace tab store: open, focus (activate), and close
 * behavior, plus debounced persistence scheduling.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tabStore } from './tabs.svelte'

describe('tabStore', () => {
  beforeEach(() => {
    tabStore.hydrate([], null)
  })

  describe('open', () => {
    it('opens a tab and makes it active', () => {
      tabStore.open('repo-a')
      expect(tabStore.openTabs).toEqual(['repo-a'])
      expect(tabStore.activeTab).toBe('repo-a')
    })

    it('does not duplicate an already-open tab', () => {
      tabStore.open('repo-a')
      tabStore.open('repo-b')
      tabStore.open('repo-a')
      expect(tabStore.openTabs).toEqual(['repo-a', 'repo-b'])
      expect(tabStore.activeTab).toBe('repo-a')
    })

    it('keeps insertion order across multiple opens', () => {
      tabStore.open('repo-a')
      tabStore.open('repo-b')
      tabStore.open('repo-c')
      expect(tabStore.openTabs).toEqual(['repo-a', 'repo-b', 'repo-c'])
    })
  })

  describe('activate', () => {
    it('focuses an already-open tab', () => {
      tabStore.open('repo-a')
      tabStore.open('repo-b')
      tabStore.activate('repo-a')
      expect(tabStore.activeTab).toBe('repo-a')
      expect(tabStore.openTabs).toEqual(['repo-a', 'repo-b'])
    })

    it('ignores activation of a tab that is not open', () => {
      tabStore.open('repo-a')
      tabStore.activate('repo-z')
      expect(tabStore.activeTab).toBe('repo-a')
    })
  })

  describe('close', () => {
    it('removes the tab', () => {
      tabStore.open('repo-a')
      tabStore.open('repo-b')
      tabStore.close('repo-a')
      expect(tabStore.openTabs).toEqual(['repo-b'])
    })

    it('activates the neighbor tab when closing the active tab', () => {
      tabStore.open('repo-a')
      tabStore.open('repo-b')
      tabStore.open('repo-c')
      tabStore.activate('repo-b')
      tabStore.close('repo-b')
      // The closed tab's index (1) now points at repo-c.
      expect(tabStore.activeTab).toBe('repo-c')
    })

    it('activates the previous tab when closing the last tab', () => {
      tabStore.open('repo-a')
      tabStore.open('repo-b')
      tabStore.activate('repo-b')
      tabStore.close('repo-b')
      expect(tabStore.activeTab).toBe('repo-a')
    })

    it('clears the active tab when the last open tab closes', () => {
      tabStore.open('repo-a')
      tabStore.close('repo-a')
      expect(tabStore.openTabs).toEqual([])
      expect(tabStore.activeTab).toBeNull()
    })

    it('keeps the active tab when closing an inactive tab', () => {
      tabStore.open('repo-a')
      tabStore.open('repo-b')
      tabStore.activate('repo-b')
      tabStore.close('repo-a')
      expect(tabStore.activeTab).toBe('repo-b')
    })
  })

  describe('schedulePersist', () => {
    it('debounces persistence and passes the current tab state', () => {
      vi.useFakeTimers()
      try {
        const persist = vi.fn().mockResolvedValue(undefined)
        tabStore.open('repo-a')
        tabStore.open('repo-b')
        tabStore.schedulePersist(persist)
        tabStore.schedulePersist(persist)
        expect(persist).not.toHaveBeenCalled()
        vi.advanceTimersByTime(600)
        expect(persist).toHaveBeenCalledTimes(1)
        expect(persist).toHaveBeenCalledWith(['repo-a', 'repo-b'], 'repo-b')
      } finally {
        vi.useRealTimers()
      }
    })

    it('swallows persistence failures', async () => {
      vi.useFakeTimers()
      try {
        const persist = vi.fn().mockRejectedValue(new Error('disk full'))
        tabStore.open('repo-a')
        tabStore.schedulePersist(persist)
        vi.advanceTimersByTime(600)
        await vi.runAllTimersAsync()
        expect(persist).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe('hydrate', () => {
    it('restores tabs and active tab from persisted state', () => {
      tabStore.hydrate(['repo-a', 'repo-b'], 'repo-b')
      expect(tabStore.openTabs).toEqual(['repo-a', 'repo-b'])
      expect(tabStore.activeTab).toBe('repo-b')
    })

    it('copies the input array so later external mutation is isolated', () => {
      const persisted = ['repo-a']
      tabStore.hydrate(persisted, 'repo-a')
      persisted.push('repo-b')
      expect(tabStore.openTabs).toEqual(['repo-a'])
    })
  })

  describe('remapId', () => {
    it('rewrites open and active tabs when a repository id changes', () => {
      tabStore.open('repo-old')
      tabStore.open('repo-other')
      tabStore.activate('repo-old')
      tabStore.remapId('repo-old', 'repo-new')
      expect(tabStore.openTabs).toEqual(['repo-new', 'repo-other'])
      expect(tabStore.activeTab).toBe('repo-new')
    })

    it('is a no-op when the old id is not open', () => {
      tabStore.open('repo-a')
      tabStore.remapId('repo-z', 'repo-new')
      expect(tabStore.openTabs).toEqual(['repo-a'])
      expect(tabStore.activeTab).toBe('repo-a')
    })

    it('is a no-op when old and new ids are the same', () => {
      tabStore.open('repo-a')
      tabStore.remapId('repo-a', 'repo-a')
      expect(tabStore.openTabs).toEqual(['repo-a'])
      expect(tabStore.activeTab).toBe('repo-a')
    })
  })
})
