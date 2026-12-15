/**
 * Shared test helpers for mocking the Tauri IPC layer.
 *
 * Every frontend test that touches native functionality mocks
 * `src/lib/tauri.ts` — the real module requires a Tauri webview. These
 * helpers build `WorkspaceState` fixtures and `GitResult` payloads that
 * mirror the Rust layer's serialization.
 */
import type { GitResult, WorkspaceState } from '../lib/tauri'

/** Builds an empty workspace state as the Rust layer would return it. */
export function emptyWorkspaceState(): WorkspaceState {
  return {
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

/** Builds a workspace state with one repository and one group. */
export function workspaceWithRepository(
  path = '/tmp/repo',
  displayName = 'repo',
  groupId: string | null = null,
): WorkspaceState {
  const state = emptyWorkspaceState()
  state.repositories = [{ path, display_name: displayName, group_id: groupId }]
  if (groupId) state.groups = [{ id: groupId, name: 'Group' }]
  return state
}

/** Builds a successful `GitResult` payload. */
export function gitSuccess(overrides: Partial<GitResult> = {}): GitResult {
  return {
    command_id: 'cmd-1',
    command: 'status',
    executable: '/usr/bin/git',
    stdout: '',
    stderr: '',
    exit_code: 0,
    success: true,
    cancelled: false,
    started_at_ms: 1_000,
    duration_ms: 12,
    ...overrides,
  }
}

/** Builds a failed `GitResult` payload. */
export function gitFailure(overrides: Partial<GitResult> = {}): GitResult {
  return gitSuccess({
    success: false,
    exit_code: 128,
    stderr: 'fatal: something went wrong',
    ...overrides,
  })
}

/** Builds a cancelled `GitResult` payload. */
export function gitCancelled(overrides: Partial<GitResult> = {}): GitResult {
  return gitSuccess({
    cancelled: true,
    exit_code: null,
    ...overrides,
  })
}
