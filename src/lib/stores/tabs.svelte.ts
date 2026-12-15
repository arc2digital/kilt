/**
 * Workspace tab store.
 *
 * Tracks open repository tabs in the center panel and the active tab, with
 * debounced persistence through `services/repositories.ts`.
 */
import type { RepositoryId } from '../types'

const PERSIST_DEBOUNCE_MS = 500

function createTabStore() {
  let openTabs = $state<RepositoryId[]>([])
  let activeTab = $state<RepositoryId | null>(null)
  let saveTimer: ReturnType<typeof setTimeout> | undefined

  function open(id: RepositoryId) {
    if (!openTabs.includes(id)) {
      openTabs.push(id)
    }
    activeTab = id
  }

  function close(id: RepositoryId) {
    const index = openTabs.indexOf(id)
    openTabs = openTabs.filter((tab) => tab !== id)
    if (activeTab === id) {
      activeTab = openTabs[Math.min(index, openTabs.length - 1)] ?? null
    }
  }

  function activate(id: RepositoryId) {
    if (openTabs.includes(id)) {
      activeTab = id
    }
  }

  function schedulePersist(persist: (openTabs: string[], activeTab: string | null) => Promise<void>) {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      persist([...openTabs], activeTab).catch(() => {
        // Non-fatal: persistence failures must not break the session.
      })
    }, PERSIST_DEBOUNCE_MS)
  }

  function hydrate(tabs: string[], active: string | null) {
    openTabs = [...tabs]
    activeTab = active
  }

  /** Rewrites an open tab id after a repository path (and therefore id) change. */
  function remapId(oldId: RepositoryId, newId: RepositoryId) {
    if (oldId === newId) return
    const index = openTabs.indexOf(oldId)
    if (index < 0) return
    openTabs = openTabs.map((tab) => (tab === oldId ? newId : tab))
    if (activeTab === oldId) {
      activeTab = newId
    }
  }

  return {
    get openTabs() {
      return openTabs
    },
    get activeTab() {
      return activeTab
    },
    open,
    close,
    activate,
    schedulePersist,
    hydrate,
    remapId,
  }
}

export const tabStore = createTabStore()
