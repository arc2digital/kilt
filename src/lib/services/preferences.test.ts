import { beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyWorkspaceState } from '../../testing/tauri-mocks'
import { loadWorkspace, saveWorkspace } from '../tauri'
import { DEFAULT_LAYOUT, loadPreferences, savePreferences, toConflictStyle } from './preferences'
import { saveRepositories } from './repositories'

const loadWorkspaceMock = vi.mocked(loadWorkspace)
const saveWorkspaceMock = vi.mocked(saveWorkspace)

describe('UI preferences', () => {
  describe('toConflictStyle', () => {
    it('accepts the two known styles', () => {
      expect(toConflictStyle('inline')).toBe('inline')
      expect(toConflictStyle('three-way')).toBe('three-way')
    })

    it('falls back to inline for absent or unknown values', () => {
      // `inline` is the default because it reuses the existing renderer and
      // needs no extra Git reads; an unrecognised persisted value must not be
      // passed through and rendered as a broken style.
      expect(toConflictStyle(null)).toBe('inline')
      expect(toConflictStyle(undefined)).toBe('inline')
      expect(toConflictStyle('nonsense')).toBe('inline')
      expect(toConflictStyle('')).toBe('inline')
    })
  })
  beforeEach(() => {
    vi.resetAllMocks()
    saveWorkspaceMock.mockResolvedValue(undefined)
  })

  it('uses visual diff as the default for workspaces without a saved selection', async () => {
    loadWorkspaceMock.mockResolvedValue(emptyWorkspaceState())

    await expect(loadPreferences()).resolves.toEqual(DEFAULT_LAYOUT)
  })

  it('loads the saved diff style', async () => {
    const workspace = emptyWorkspaceState()
    workspace.ui.diff_style = 'git-cli'
    workspace.ui.diff_context_lines = 10
    loadWorkspaceMock.mockResolvedValue(workspace)

    await expect(loadPreferences()).resolves.toMatchObject({ diffStyle: 'git-cli', diffContextLines: 10 })
  })

  it('loads UI scale as an offset from the default 100% zoom', async () => {
    const workspace = emptyWorkspaceState()
    workspace.ui.ui_scale_percent = 130
    loadWorkspaceMock.mockResolvedValue(workspace)
    await expect(loadPreferences()).resolves.toMatchObject({ uiScalePercent: 30 })

    workspace.ui.ui_scale_percent = 200
    loadWorkspaceMock.mockResolvedValue(workspace)
    await expect(loadPreferences()).resolves.toMatchObject({ uiScalePercent: 40 })

    workspace.ui.ui_scale_percent = 20
    loadWorkspaceMock.mockResolvedValue(workspace)
    await expect(loadPreferences()).resolves.toMatchObject({ uiScalePercent: 20 })

    workspace.ui.ui_scale_percent = 50
    loadWorkspaceMock.mockResolvedValue(workspace)
    await expect(loadPreferences()).resolves.toMatchObject({ uiScalePercent: -50 })
  })

  it('loads sidebar tabs, widths, and collapsed state', async () => {
    const workspace = emptyWorkspaceState()
    workspace.ui.left_sidebar_width = 320
    workspace.ui.left_sidebar_collapsed = true
    workspace.ui.left_sidebar_tab = 'Search'
    workspace.ui.right_sidebar_width = 380
    workspace.ui.right_sidebar_collapsed = false
    workspace.ui.right_sidebar_tab = 'Branches'
    workspace.ui.console_height = 210
    workspace.ui.console_visible = false
    workspace.ui.console_hidden = true
    workspace.ui.auto_hide_console = true
    loadWorkspaceMock.mockResolvedValue(workspace)

    await expect(loadPreferences()).resolves.toMatchObject({
      leftSidebarWidth: 320,
      leftSidebarCollapsed: true,
      leftSidebarTab: 'Search',
      rightSidebarWidth: 380,
      rightSidebarCollapsed: false,
      rightSidebarTab: 'Branches',
      consoleHeight: 210,
      consoleVisible: false,
      consoleShown: false,
      autoHideConsole: true,
    })
  })

  it('loads and persists the graph split ratio as a bounded integer', async () => {
    const workspace = emptyWorkspaceState()
    workspace.ui.graph_ratio_percent = 18
    loadWorkspaceMock.mockResolvedValue(workspace)

    await expect(loadPreferences()).resolves.toMatchObject({ graphRatioPercent: 18 })

    await savePreferences({ ...DEFAULT_LAYOUT, graphRatioPercent: 12.4 })
    expect(saveWorkspaceMock.mock.calls[0][0].ui.graph_ratio_percent).toBe(12)

    await savePreferences({ ...DEFAULT_LAYOUT, graphRatioPercent: 0.2 })
    expect(saveWorkspaceMock.mock.calls[1][0].ui.graph_ratio_percent).toBe(1)

    await savePreferences({ ...DEFAULT_LAYOUT, graphRatioPercent: 99 })
    expect(saveWorkspaceMock.mock.calls[2][0].ui.graph_ratio_percent).toBe(70)
  })

  it('loads and persists the changes split ratio as a bounded integer', async () => {
    const workspace = emptyWorkspaceState()
    workspace.ui.changes_split_ratio_percent = 63
    loadWorkspaceMock.mockResolvedValue(workspace)

    await expect(loadPreferences()).resolves.toMatchObject({ changesSplitRatioPercent: 63 })

    await savePreferences({ ...DEFAULT_LAYOUT, changesSplitRatioPercent: 72.8 })
    expect(saveWorkspaceMock.mock.calls[0][0].ui.changes_split_ratio_percent).toBe(73)

    await savePreferences({ ...DEFAULT_LAYOUT, changesSplitRatioPercent: 99 })
    expect(saveWorkspaceMock.mock.calls[1][0].ui.changes_split_ratio_percent).toBe(80)
  })

  it('persists the diff style while preserving other workspace data', async () => {
    const workspace = emptyWorkspaceState()
    workspace.repositories = [{ path: '/tmp/repo', display_name: 'repo', group_id: null }]
    loadWorkspaceMock.mockResolvedValue(workspace)

    await savePreferences({
      ...DEFAULT_LAYOUT,
      leftSidebarWidth: 310,
      leftSidebarCollapsed: true,
      leftSidebarTab: 'Search',
      rightSidebarWidth: 370,
      rightSidebarCollapsed: true,
      rightSidebarTab: 'Branches',
      consoleHeight: 230,
      consoleVisible: false,
      consoleShown: false,
      autoHideConsole: true,
      diffStyle: 'git-cli',
      diffContextLines: 10,
      uiScalePercent: 20,
    })

    expect(saveWorkspaceMock).toHaveBeenCalledOnce()
    const saved = saveWorkspaceMock.mock.calls[0][0]
    expect(saved.repositories).toEqual(workspace.repositories)
    expect(saved.ui.diff_style).toBe('git-cli')
    expect(saved.ui.diff_context_lines).toBe(10)
    expect(saved.ui.ui_scale_percent).toBe(20)
    expect(saved.ui.left_sidebar_width).toBe(310)
    expect(saved.ui.left_sidebar_collapsed).toBe(true)
    expect(saved.ui.left_sidebar_tab).toBe('Search')
    expect(saved.ui.right_sidebar_width).toBe(370)
    expect(saved.ui.right_sidebar_collapsed).toBe(true)
    expect(saved.ui.right_sidebar_tab).toBe('Branches')
    expect(saved.ui.console_height).toBe(230)
    expect(saved.ui.console_visible).toBe(false)
    expect(saved.ui.console_hidden).toBe(true)
    expect(saved.ui.auto_hide_console).toBe(true)
    expect(loadWorkspaceMock).toHaveBeenCalledOnce()
    expect(saveWorkspaceMock).toHaveBeenCalledOnce()
  })

  it('writes nothing when the workspace read fails', async () => {
    // Regression guard for the bug that deleted a user's repository list.
    //
    // `savePreferences` is a read-modify-write that replaces only `ui`. It used
    // to substitute a default workspace when `loadWorkspace` rejected, and then
    // saved that — writing `repositories: []` over the real list. Switching a
    // branch triggers a layout save, so one transient read failure was enough
    // to make every repository disappear on the next launch.
    //
    // A read that did not succeed yields no information about what to preserve,
    // so the correct behaviour is to skip the write and let the error surface.
    loadWorkspaceMock.mockRejectedValue(new Error('workspace unavailable'))

    await expect(savePreferences({ ...DEFAULT_LAYOUT, leftSidebarWidth: 305 }))
      .rejects.toThrow('workspace unavailable')

    expect(saveWorkspaceMock).not.toHaveBeenCalled()
  })

  it('does not write an empty repository list when the read fails', async () => {
    // The same guard stated as the user-visible symptom: whatever the caller
    // was saving, a failed read must not reach disk at all.
    loadWorkspaceMock.mockRejectedValue(new Error('boom'))

    await expect(savePreferences(DEFAULT_LAYOUT)).rejects.toThrow()

    for (const call of saveWorkspaceMock.mock.calls) {
      expect(call[0].repositories).not.toEqual([])
    }
  })

  it('restores each divider width independently of whether its sidebar is collapsed', async () => {
    const workspace = emptyWorkspaceState()
    workspace.ui.left_sidebar_width = 396
    workspace.ui.left_sidebar_collapsed = false
    workspace.ui.right_sidebar_width = 512
    workspace.ui.right_sidebar_collapsed = true
    loadWorkspaceMock.mockResolvedValue(workspace)

    await expect(loadPreferences()).resolves.toMatchObject({
      leftSidebarWidth: 396,
      leftSidebarCollapsed: false,
      rightSidebarWidth: 512,
      rightSidebarCollapsed: true,
    })
  })

  it('persists and restores console height independently of console visibility', async () => {
    const workspace = emptyWorkspaceState()
    loadWorkspaceMock.mockResolvedValue(workspace)

    await savePreferences({ ...DEFAULT_LAYOUT, consoleHeight: 348, consoleVisible: false })

    const saved = saveWorkspaceMock.mock.calls[0][0]
    expect(saved.ui.console_height).toBe(348)
    expect(saved.ui.console_visible).toBe(false)

    workspace.ui.console_height = saved.ui.console_height
    workspace.ui.console_visible = saved.ui.console_visible
    loadWorkspaceMock.mockResolvedValue(workspace)
    await expect(loadPreferences()).resolves.toMatchObject({ consoleHeight: 348, consoleVisible: false })
  })

  it('rounds subpixel divider dimensions to whole pixels before writing the native u32 schema', async () => {
    loadWorkspaceMock.mockResolvedValue(emptyWorkspaceState())

    await savePreferences({
      ...DEFAULT_LAYOUT,
      leftSidebarWidth: 254.75,
      rightSidebarWidth: 524.25,
      consoleHeight: 283.8359375,
    })

    const saved = saveWorkspaceMock.mock.calls[0][0]
    expect(saved.ui.left_sidebar_width).toBe(255)
    expect(saved.ui.right_sidebar_width).toBe(524)
    expect(saved.ui.console_height).toBe(284)
  })

  it('rounds a negative subpixel console height up to the native minimum', async () => {
    loadWorkspaceMock.mockResolvedValue(emptyWorkspaceState())

    await savePreferences({ ...DEFAULT_LAYOUT, consoleHeight: -0.2 })

    expect(saveWorkspaceMock.mock.calls[0][0].ui.console_height).toBe(0)
  })

  it('uses the saved console height when restoring an open console', async () => {
    const workspace = emptyWorkspaceState()
    workspace.ui.console_height = 420
    workspace.ui.console_visible = true
    loadWorkspaceMock.mockResolvedValue(workspace)

    await expect(loadPreferences()).resolves.toMatchObject({ consoleHeight: 420, consoleVisible: true })
  })

  it('does not lose layout widths when repository state is saved concurrently', async () => {
    let workspace = emptyWorkspaceState()
    loadWorkspaceMock.mockImplementation(async () => structuredClone(workspace))
    saveWorkspaceMock.mockImplementation(async (next) => {
      workspace = structuredClone(next)
    })

    await Promise.all([
      savePreferences({ ...DEFAULT_LAYOUT, leftSidebarWidth: 390, rightSidebarWidth: 610 }),
      saveRepositories(
        [{ id: 'repo-1', path: '/tmp/repo', name: 'repo', group: null, host: null }],
        [],
        ['repo-1'],
        'repo-1',
      ),
    ])

    expect(workspace.ui.left_sidebar_width).toBe(390)
    expect(workspace.ui.right_sidebar_width).toBe(610)
    expect(workspace.repositories).toEqual([{ path: '/tmp/repo', display_name: 'repo', group_id: null, host_provider: null, host_name: null, host_owner_repo: null }])
    expect(workspace.open_tabs).toEqual(['repo-1'])
  })

  it('loads and persists expanded group IDs', async () => {
    const workspace = emptyWorkspaceState()
    workspace.ui.collapsed_group_ids = ['group-1', 'group-2']
    loadWorkspaceMock.mockResolvedValue(workspace)

    await expect(loadPreferences()).resolves.toMatchObject({
      collapsedGroupIds: ['group-1', 'group-2'],
    })

    await savePreferences({ ...DEFAULT_LAYOUT, collapsedGroupIds: ['group-3'] })
    expect(saveWorkspaceMock).toHaveBeenCalled()
    const savedState = saveWorkspaceMock.mock.calls[0][0]
    expect(savedState.ui.collapsed_group_ids).toEqual(['group-3'])
  })
})
