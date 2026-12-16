/**
 * Repository and group store.
 *
 * Svelte 5 runes-based singleton store holding registered repositories and
 * their groups, plus the currently selected repository. Persistence is
 * delegated to `services/repositories.ts`.
 */
import type { Repository, RepositoryGroup } from '../types'
import {
  checkGitExecutable,
  findMissingRepositories,
  loadRepositories,
  pickAndValidateRepository,
  repositoryIdFromPath,
  saveRepositories,
  type AddRepositoryResult,
} from '../services/repositories'
import { detectHostForRepository } from '../services/host'
import { syncStore } from './sync.svelte'
import { tabStore } from './tabs.svelte'

function createStore() {
  let repositories = $state<Repository[]>([])
  let groups = $state<RepositoryGroup[]>([])
  let openTabs = $state<string[]>([])
  let selectedId = $state<string | null>(null)
  let loaded = $state(false)
  let missingPaths = $state<string[]>([])
  let gitAvailable = $state(true)

  const selected = $derived(repositories.find((repo) => repo.id === selectedId) ?? repositories[0] ?? null)

  function select(id: string | null) {
    selectedId = id
  }

  function upsert(repository: Repository) {
    const existing = repositories.findIndex((repo) => repo.id === repository.id)
    if (existing >= 0) {
      repositories[existing] = repository
    } else {
      repositories.push(repository)
    }
  }

  async function persist(): Promise<void> {
    await saveRepositories(repositories, groups, [], selectedId)
  }

  /** Persists repositories/groups with explicit tab state (tab store caller). */
  async function persistWithTabs(nextOpenTabs: string[], activeTab: string | null): Promise<void> {
    openTabs = [...nextOpenTabs]
    // Keep the in-memory workspace synchronized with the tab state before the
    // debounced native persistence completes.
    select(activeTab)
    await saveRepositories(repositories, groups, nextOpenTabs, activeTab)
  }

  /* ---------------------------------------------------------------- */
  /* Mutations (each persists immediately)                             */
  /* ---------------------------------------------------------------- */

  /** Adds a repository via the native folder picker. */
  async function addFromPicker(): Promise<AddRepositoryResult> {
    const result = await pickAndValidateRepository(
      repositories.map((repo) => repo.path),
      'Choose a Git repository',
    )
    if (result.state === 'ok') {
      upsert(result.repository)
      select(result.repository.id)
      await persist()
      await refreshHost(result.repository.id)
    }
    return result
  }

  /** Registers an already-known repository (imports, tests). */
  async function add(repository: Repository): Promise<void> {
    upsert(repository)
    await persist()
  }

  /**
   * Detects the host provider for a repository's `origin` remote (no
   * authentication, no network) and persists it as display metadata.
   */
  async function refreshHost(repositoryId: string): Promise<void> {
    const repository = repositories.find((repo) => repo.id === repositoryId)
    if (!repository || repository.host) return
    const host = await detectHostForRepository(
      repository.path,
      crypto.randomUUID(),
    )
    if (host) {
      repository.host = host
      await persist()
    }
  }

  async function remove(id: string): Promise<void> {
    repositories = repositories.filter((repo) => repo.id !== id)
    openTabs = openTabs.filter((tabId) => tabId !== id)
    syncStore.clear(id)
    if (selectedId === id) {
      selectedId = repositories[0]?.id ?? null
    }
    await saveRepositories(repositories, groups, openTabs, selectedId)
  }

  /** Renames a repository display name and persists it. */
  async function rename(id: string, name: string): Promise<void> {
    const repository = repositories.find((repo) => repo.id === id)
    if (!repository || name.trim().length === 0) return
    repository.name = name.trim()
    await persist()
  }

  /** Creates a group and persists it. Returns the new group id. */
  async function createGroup(name: string): Promise<string> {
    const id = `group-${crypto.randomUUID()}`
    groups = [...groups, { id, name: name.trim() || 'New group' }]
    await persist()
    return id
  }

  /** Renames a group and persists it. */
  async function renameGroup(id: string, name: string): Promise<void> {
    const group = groups.find((candidate) => candidate.id === id)
    if (!group || name.trim().length === 0) return
    group.name = name.trim()
    await persist()
  }

  /** Removes a group; its repositories become ungrouped. */
  async function removeGroup(id: string): Promise<void> {
    groups = groups.filter((group) => group.id !== id)
    for (const repository of repositories) {
      if (repository.group === id) repository.group = null
    }
    await persist()
  }

  function upsertGroup(group: RepositoryGroup) {
    const existing = groups.findIndex((candidate) => candidate.id === group.id)
    if (existing >= 0) {
      groups[existing] = group
    } else {
      groups.push(group)
    }
  }

  /** Points a repository at a group (or `null` for ungrouped). */
  function assignToGroup(repositoryId: string, groupId: string | null) {
    const repository = repositories.find((repo) => repo.id === repositoryId)
    if (repository) {
      repository.group = groupId
    }
  }

  /** Reorders repositories within the flat registry, then persists. */
  async function reorder(orderedIds: string[]): Promise<void> {
    const byId = new Map(repositories.map((repo) => [repo.id, repo]))
    const next: Repository[] = []
    for (const id of orderedIds) {
      const repository = byId.get(id)
      if (repository) {
        next.push(repository)
        byId.delete(id)
      }
    }
    repositories = [...next, ...byId.values()]
    await persist()
  }

  /** Moves a repository into another group (or ungrouped with `null`). */
  async function moveBetweenGroups(repositoryId: string, targetGroupId: string | null): Promise<void> {
    assignToGroup(repositoryId, targetGroupId)
    await persist()
  }

  /**
   * Probes registered repositories for missing/moved paths and verifies that
   * a Git executable is available. Called once after `restore()`.
   */
  async function refreshHealth(): Promise<void> {
    missingPaths = (await findMissingRepositories(repositories)).map((entry) => entry.path)
    gitAvailable = (await checkGitExecutable()).available
  }

  function isMissing(path: string): boolean {
    return missingPaths.includes(path)
  }

  /**
   * Relocates a missing/moved repository via the native folder picker.
   * Updates the path in place, remaps the path-derived id across tabs and
   * selection, and clears the path from the missing list.
   */
  async function relocateFromPicker(id: string): Promise<AddRepositoryResult> {
    const repository = repositories.find((repo) => repo.id === id)
    if (!repository) {
      return { state: 'error', message: `Repository not found: ${id}` }
    }
    const otherPaths = repositories
      .filter((repo) => repo.id !== id)
      .map((repo) => repo.path)
    const result = await pickAndValidateRepository(otherPaths, 'Locate moved repository')
    if (result.state !== 'ok') return result

    const oldId = repository.id
    const oldPath = repository.path
    const newPath = result.repository.path
    const newId = repositoryIdFromPath(newPath)

    repository.path = newPath
    repository.id = newId
    // Force a new array so Svelte 5 subscribers see the mutation.
    repositories = [...repositories]

    tabStore.remapId(oldId, newId)
    syncStore.clear(oldId)
    // tabStore is the live tab source of truth; mirror it before persisting so
    // a stale repository-store copy cannot wipe open tabs.
    openTabs = [...tabStore.openTabs]
    selectedId = tabStore.activeTab ?? (selectedId === oldId ? newId : selectedId)
    missingPaths = missingPaths.filter((path) => path !== oldPath)

    await saveRepositories(repositories, groups, openTabs, selectedId)
    await refreshHost(newId)
    return {
      state: 'ok',
      repository: { ...repository },
    }
  }

  function repositoriesInGroup(groupId: string | null): Repository[] {
    return repositories.filter((repo) => repo.group === groupId)
  }

  async function restore(): Promise<void> {
    const persisted = await loadRepositories()
    repositories = persisted.repositories
    groups = persisted.groups
    openTabs = persisted.openTabs
    selectedId = persisted.activeTab
    loaded = true
  }

  return {
    get repositories() {
      return repositories
    },
    get groups() {
      return groups
    },
    get openTabs() {
      return openTabs
    },
    get selected() {
      return selected
    },
    get selectedId() {
      return selectedId
    },
    get loaded() {
      return loaded
    },
    get missingPaths() {
      return missingPaths
    },
    get gitAvailable() {
      return gitAvailable
    },
    select,
    upsert,
    addFromPicker,
    add,
    refreshHost,
    remove,
    rename,
    createGroup,
    renameGroup,
    removeGroup,
    upsertGroup,
    assignToGroup,
    moveBetweenGroups,
    reorder,
    repositoriesInGroup,
    persist,
    persistWithTabs,
    restore,
    refreshHealth,
    isMissing,
    relocateFromPicker,
  }
}

export const repositoryStore = createStore()
