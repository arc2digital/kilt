/**
 * UI preferences persistence service.
 *
 * Stores sidebar widths, console layout, and active sidebar tabs through the
 * native `WorkspaceStore`, so the layout restores across restarts without
 * web storage.
 */
import { loadWorkspace, saveWorkspace, serializeWorkspaceWrite, type UiState, type WorkspaceState } from '../tauri'
import type { ConflictStyle } from '../types'

export type LayoutPreferences = {
  leftSidebarWidth: number
  leftSidebarCollapsed: boolean
  rightSidebarWidth: number
  rightSidebarCollapsed: boolean
  consoleHeight: number
  consoleVisible: boolean
  consoleShown: boolean
  autoHideConsole: boolean
  leftSidebarTab: string | null
  rightSidebarTab: string | null
  diffStyle: DiffStyle
  diffContextLines: DiffContextLines
  uiScalePercent: number
  changesSplitRatioPercent: number
  /** How conflicts are presented in the Diff tab. */
  conflictStyle: ConflictStyle
  graphRatioPercent: number
  collapsedGroupIds: string[]
}

export type DiffStyle = 'git-cli' | 'visual'
export type DiffContextLines = 5 | 10
/**
 * Narrows the persisted string to a known conflict style.
 *
 * An absent or unrecognised value reads as `inline`, which is the default: the
 * inline regions reuse the existing renderer and need no extra Git reads.
 */
export function toConflictStyle(value: string | null | undefined): ConflictStyle {
  return value === 'three-way' ? 'three-way' : 'inline'
}
export type RightSidebarTab = 'Details' | 'Branches' | 'Stashes' | 'Graph'

/** Narrows the persisted string to a known right-sidebar tab. */
export function toRightSidebarTab(value: string | null | undefined): RightSidebarTab {
  return value === 'Branches' || value === 'Stashes' || value === 'Graph' ? value : 'Details'
}

export const DEFAULT_LAYOUT: LayoutPreferences = {
  leftSidebarWidth: 254,
  leftSidebarCollapsed: false,
  rightSidebarWidth: 224,
  rightSidebarCollapsed: false,
  consoleHeight: 116,
  consoleVisible: true,
  consoleShown: true,
  autoHideConsole: false,
  leftSidebarTab: 'Repositories',
  rightSidebarTab: 'Details',
  diffStyle: 'visual',
  diffContextLines: 5,
  uiScalePercent: 0,
  changesSplitRatioPercent: 50,
  conflictStyle: 'inline',
  graphRatioPercent: 30,
  collapsedGroupIds: [],
}

function toPreferences(ui: UiState): LayoutPreferences {
  return {
    leftSidebarWidth: ui.left_sidebar_width && ui.left_sidebar_width > 0
      ? ui.left_sidebar_width
      : DEFAULT_LAYOUT.leftSidebarWidth,
    leftSidebarCollapsed: ui.left_sidebar_collapsed ?? ui.left_sidebar_width === 0,
    rightSidebarWidth: ui.right_sidebar_width && ui.right_sidebar_width > 0
      ? ui.right_sidebar_width
      : DEFAULT_LAYOUT.rightSidebarWidth,
    rightSidebarCollapsed: ui.right_sidebar_collapsed ?? ui.right_sidebar_width === 0,
    consoleHeight: ui.console_height ?? DEFAULT_LAYOUT.consoleHeight,
    consoleVisible: ui.console_visible,
    consoleShown: !ui.console_hidden,
    autoHideConsole: ui.auto_hide_console,
    leftSidebarTab: ui.left_sidebar_tab === 'Search' ? 'Search' : 'Repositories',
    rightSidebarTab: toRightSidebarTab(ui.right_sidebar_tab),
    diffStyle: ui.diff_style === 'git-cli' ? 'git-cli' : 'visual',
    diffContextLines: ui.diff_context_lines === 10 ? 10 : 5,
    uiScalePercent: fromStoredUiScale(ui.ui_scale_percent),
    changesSplitRatioPercent: clampChangesSplitRatio(ui.changes_split_ratio_percent ?? DEFAULT_LAYOUT.changesSplitRatioPercent),
    conflictStyle: toConflictStyle(ui.conflict_style),
    graphRatioPercent: clampGraphRatio(ui.graph_ratio_percent ?? DEFAULT_LAYOUT.graphRatioPercent),
    collapsedGroupIds: ui.collapsed_group_ids ?? [],
  }
}

function toUiState(preferences: LayoutPreferences): UiState {
  return {
    left_sidebar_width: Math.round(preferences.leftSidebarWidth),
    left_sidebar_collapsed: preferences.leftSidebarCollapsed,
    right_sidebar_width: Math.round(preferences.rightSidebarWidth),
    right_sidebar_collapsed: preferences.rightSidebarCollapsed,
    console_height: Math.max(0, Math.round(preferences.consoleHeight)),
    console_visible: preferences.consoleVisible,
    console_hidden: !preferences.consoleShown,
    auto_hide_console: preferences.autoHideConsole,
    left_sidebar_tab: preferences.leftSidebarTab,
    right_sidebar_tab: preferences.rightSidebarTab,
    diff_style: preferences.diffStyle,
    diff_context_lines: preferences.diffContextLines,
    ui_scale_percent: clampUiScale(preferences.uiScalePercent),
    changes_split_ratio_percent: clampChangesSplitRatio(preferences.changesSplitRatioPercent),
    conflict_style: preferences.conflictStyle,
    graph_ratio_percent: clampGraphRatio(preferences.graphRatioPercent),
    collapsed_group_ids: preferences.collapsedGroupIds,
  }
}

function clampChangesSplitRatio(value: number): number {
  return Math.min(80, Math.max(20, Math.round(value)))
}

/** Integer percent for the graph lane column. The live drag uses a pixel floor. */
function clampGraphRatio(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_LAYOUT.graphRatioPercent
  return Math.min(70, Math.max(1, Math.round(value)))
}

function clampUiScale(value: number): number {
  return Math.min(40, Math.max(-50, Math.round(value / 10) * 10))
}

function fromStoredUiScale(value: number | null): number {
  if (value === null) return DEFAULT_LAYOUT.uiScalePercent
  // Previous builds stored absolute percentages, with 100 as the default.
  return clampUiScale(value >= 50 ? value - 100 : value)
}

/** Load the saved layout preferences, falling back to defaults. */
export async function loadPreferences(): Promise<LayoutPreferences> {
  try {
    const workspace = await loadWorkspace()
    const preferences = toPreferences(workspace.ui)
    console.info('[workspace-layout] loaded preferences', {
      widths: { left: preferences.leftSidebarWidth, right: preferences.rightSidebarWidth },
      collapsed: { left: preferences.leftSidebarCollapsed, right: preferences.rightSidebarCollapsed },
      consoleHeight: preferences.consoleHeight,
    })
    return preferences
  } catch (error) {
    console.error('[workspace-layout] load failed; using defaults', error)
    return DEFAULT_LAYOUT
  }
}

/**
 * Persist layout preferences while preserving repository/group and tab state
 * (owned by the repositories service).
 *
 * A failed read is propagated, never treated as an empty workspace. This is a
 * read-modify-write that replaces only `ui`; substituting a default workspace
 * on error meant a transient `load_workspace` failure wrote
 * `repositories: []` back to disk and deleted the user's repository list. The
 * preferences being saved here are cosmetic, so refusing to save them costs a
 * layout reset, while the destructive path cost real data.
 *
 * `saveRepositories` reads the workspace the same way and already lets a
 * failure propagate, so the two callers now agree: no write follows a read
 * that did not succeed.
 */
export async function savePreferences(preferences: LayoutPreferences): Promise<void> {
  return serializeWorkspaceWrite(async () => {
    console.info('[workspace-layout] writing preferences', {
      widths: { left: preferences.leftSidebarWidth, right: preferences.rightSidebarWidth },
      collapsed: { left: preferences.leftSidebarCollapsed, right: preferences.rightSidebarCollapsed },
      consoleHeight: preferences.consoleHeight,
    })
    const current = await loadWorkspace()
    const state: WorkspaceState = { ...current, ui: toUiState(preferences) }
    await saveWorkspace(state)
    console.info('[workspace-layout] preferences write resolved', {
      widths: { left: state.ui.left_sidebar_width, right: state.ui.right_sidebar_width },
      consoleHeight: state.ui.console_height,
    })
  })
}
