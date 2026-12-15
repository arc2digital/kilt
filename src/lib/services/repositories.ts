/**
 * Repository and group persistence service.
 *
 * Bridges the frontend repository store to the Rust `WorkspaceStore`
 * (versioned JSON with atomic writes). The service owns serialization of
 * `Repository`/`RepositoryGroup` domain objects into the flattened
 * `WorkspaceState` record shape the Rust layer persists.
 */
import { gitExecutableState, loadWorkspace, pickRepositoryFolder, saveWorkspace, serializeWorkspaceWrite, validateRepository, type GitExecutableState, type WorkspaceState } from '../tauri'
import type { HostProviderId, Repository, RepositoryGroup } from '../types'

/** Extract the display-friendly directory name from an absolute path. */
export function repositoryNameFromPath(path: string): string {
  const normalized = path.replace(/\/+$/, '')
  const lastSegment = normalized.split(/[\\/]/).pop() ?? normalized
  return lastSegment.length > 0 ? lastSegment : normalized
}

/** Create a stable repository id from its absolute path. */
export function repositoryIdFromPath(path: string): string {
  // Simple deterministic id; the Rust layer owns canonical identity once
  // native discovery replaces mock data in Phase 5.
  let hash = 0
  for (let i = 0; i < path.length; i += 1) {
    hash = (hash * 31 + path.charCodeAt(i)) | 0
  }
  return `repo-${(hash >>> 0).toString(36)}`
}

export type PersistedRepositories = {
  repositories: Repository[]
  groups: RepositoryGroup[]
  openTabs: string[]
  activeTab: string | null
}

function toDomain(state: WorkspaceState): PersistedRepositories {
  return {
    repositories: state.repositories.map((entry) => ({
      id: repositoryIdFromPath(entry.path),
      path: entry.path,
      name: entry.display_name,
      group: entry.group_id,
      host:
        entry.host_provider !== null && entry.host_provider !== undefined
          ? {
              provider: entry.host_provider as HostProviderId,
              host: entry.host_name ?? '',
              ownerRepo: entry.host_owner_repo ?? null,
              remoteUrl: '',
            }
          : null,
    })),
    groups: state.groups.map((group) => ({ id: group.id, name: group.name })),
    openTabs: state.open_tabs,
    activeTab: state.active_tab,
  }
}

/** Load persisted repositories, groups, and tabs from the native store. */
export async function loadRepositories(): Promise<PersistedRepositories> {
  return toDomain(await loadWorkspace())
}

/**
 * Persist repositories, groups, and tabs. UI layout dimensions are managed
 * separately by the preferences service; this call preserves whatever layout
 * is currently stored natively by loading first and writing back.
 */
export async function saveRepositories(
  repositories: Repository[],
  groups: RepositoryGroup[],
  openTabs: string[],
  activeTab: string | null,
): Promise<void> {
  return serializeWorkspaceWrite(async () => {
    const current = await loadWorkspace()
    const state: WorkspaceState = {
      repositories: repositories.map((repo) => ({
        path: repo.path,
        display_name: repo.name,
        group_id: repo.group,
        host_provider: repo.host?.provider ?? null,
        host_name: repo.host?.host ?? null,
        host_owner_repo: repo.host?.ownerRepo ?? null,
      })),
      groups: groups.map((group) => ({ id: group.id, name: group.name })),
      open_tabs: openTabs,
      active_tab: activeTab,
      ui: current.ui,
    }
    await saveWorkspace(state)
  })
}

/** Validate that a candidate path looks like a local repository path. */
export function isValidRepositoryPath(path: string): boolean {
  return path.trim().length > 0 && path.startsWith('/')
}

/* ------------------------------------------------------------------ */
/* Phase 5 — native repository management                               */
/* ------------------------------------------------------------------ */

export type AddRepositoryResult =
  | { state: 'cancelled' }
  | { state: 'invalid'; path: string }
  | { state: 'ok'; repository: Repository }
  | { state: 'error'; message: string }

/**
 * Opens the native folder picker, validates the selection as a Git
 * repository, and returns a ready-to-register `Repository`.
 */
export async function pickAndValidateRepository(
  existingPaths: string[],
  title?: string,
): Promise<AddRepositoryResult> {
  let picked
  try {
    picked = await pickRepositoryFolder(title)
  } catch (error) {
    return { state: 'error', message: error instanceof Error ? error.message : String(error) }
  }
  if (!picked) return { state: 'cancelled' }

  if (existingPaths.some((path) => path === picked.path)) {
    return { state: 'error', message: `Repository is already registered: ${picked.path}` }
  }
  if (!picked.is_git_repository) {
    return { state: 'invalid', path: picked.path }
  }
  return {
    state: 'ok',
    repository: {
      id: repositoryIdFromPath(picked.path),
      path: picked.path,
      name: picked.suggested_name,
      group: null,
      host: null,
    },
  }
}

/** Validates an arbitrary path via the native layer. */
export async function checkRepositoryPath(path: string): Promise<boolean> {
  try {
    return (await validateRepository(path)).is_valid
  } catch {
    return false
  }
}

/** Checks whether a usable system Git executable is available. */
export async function checkGitExecutable(): Promise<GitExecutableState> {
  try {
    return await gitExecutableState()
  } catch (error) {
    return {
      available: false,
      path: null,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Probes every registered repository through the native layer and reports
 * which ones are missing or no longer Git repositories (moved/deleted).
 */
export async function findMissingRepositories(
  repositories: Repository[],
): Promise<{ path: string; name: string }[]> {
  const missing: { path: string; name: string }[] = []
  await Promise.all(
    repositories.map(async (repo) => {
      if (!(await checkRepositoryPath(repo.path))) {
        missing.push({ path: repo.path, name: repo.name })
      }
    }),
  )
  return missing
}

/**
 * Persists the full workspace, preserving the native UI layout. Used by the
 * store for every mutation (add/remove/rename/reorder/group changes).
 */
export async function persistWorkspace(
  repositories: Repository[],
  groups: RepositoryGroup[],
  openTabs: string[],
  activeTab: string | null,
): Promise<void> {
  return serializeWorkspaceWrite(async () => {
    let current: WorkspaceState
    try {
      current = await loadWorkspace()
    } catch {
      current = {
        repositories: [],
        groups: [],
        open_tabs: [],
        active_tab: null,
        ui: {
          left_sidebar_width: null,
          left_sidebar_collapsed: null,
          right_sidebar_width: null,
          right_sidebar_collapsed: null,
          console_height: null,
          console_visible: true,
          console_hidden: false,
          auto_hide_console: false,
          left_sidebar_tab: null,
          right_sidebar_tab: null,
          diff_style: null,
          diff_context_lines: null,
          ui_scale_percent: null,
          changes_split_ratio_percent: null,
          conflict_style: null,
          graph_ratio_percent: null,
          collapsed_group_ids: [],
        },
      }
    }
    const state: WorkspaceState = {
      repositories: repositories.map((repo) => ({
        path: repo.path,
        display_name: repo.name,
        group_id: repo.group,
        host_provider: repo.host?.provider ?? null,
        host_name: repo.host?.host ?? null,
        host_owner_repo: repo.host?.ownerRepo ?? null,
      })),
      groups: groups.map((group) => ({ id: group.id, name: group.name })),
      open_tabs: openTabs,
      active_tab: activeTab,
      ui: current.ui,
    }
    await saveWorkspace(state)
  })
}
