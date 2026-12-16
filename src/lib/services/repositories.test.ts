/**
 * Tests for workspace state restoration: repositories, groups, and tabs
 * restored from the native store, plus host metadata round-tripping.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyWorkspaceState, workspaceWithRepository } from '../../testing/tauri-mocks'
import { gitExecutableState, loadWorkspace, saveWorkspace } from '../tauri'
import {
  loadRepositories,
  repositoryIdFromPath,
  repositoryNameFromPath,
  saveRepositories,
} from './repositories'

const loadWorkspaceMock = vi.mocked(loadWorkspace)
const saveWorkspaceMock = vi.mocked(saveWorkspace)
const gitExecutableStateMock = vi.mocked(gitExecutableState)

describe('state restoration (services/repositories)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    saveWorkspaceMock.mockResolvedValue(undefined)
    gitExecutableStateMock.mockResolvedValue({ available: true, path: '/usr/bin/git', error: null })
  })

  it('restores repositories, groups, and tabs from the native store', async () => {
    const state = workspaceWithRepository('/tmp/repo', 'my-repo', 'group-1')
    state.open_tabs = [repositoryIdFromPath('/tmp/repo')]
    state.active_tab = repositoryIdFromPath('/tmp/repo')
    loadWorkspaceMock.mockResolvedValue(state)
    const restored = await loadRepositories()
    expect(restored.repositories).toHaveLength(1)
    expect(restored.repositories[0]).toMatchObject({
      path: '/tmp/repo',
      name: 'my-repo',
      group: 'group-1',
    })
    expect(restored.openTabs).toEqual([repositoryIdFromPath('/tmp/repo')])
    expect(restored.activeTab).toBe(repositoryIdFromPath('/tmp/repo'))
  })

  it('derives stable repository ids from paths', () => {
    expect(repositoryIdFromPath('/tmp/repo')).toBe(repositoryIdFromPath('/tmp/repo'))
    expect(repositoryIdFromPath('/tmp/repo')).not.toBe(repositoryIdFromPath('/tmp/other'))
  })

  it('derives display names from directory names', () => {
    expect(repositoryNameFromPath('/Users/dev/code/kilt')).toBe('kilt')
    expect(repositoryNameFromPath('/Users/dev/code/kilt/')).toBe('kilt')
    expect(repositoryNameFromPath('C:\\dev\\kilt')).toBe('kilt')
  })

  it('persists repositories and groups while preserving native UI layout', async () => {
    const state = emptyWorkspaceState()
    state.ui.console_visible = false
    state.ui.console_height = 200
    loadWorkspaceMock.mockResolvedValue(state)
    await saveRepositories(
      [{ id: 'repo-1', path: '/tmp/repo', name: 'my-repo', group: 'group-1', host: null }],
      [{ id: 'group-1', name: 'Work' }],
      ['repo-1'],
      'repo-1',
    )
    expect(saveWorkspaceMock).toHaveBeenCalledTimes(1)
    const saved = saveWorkspaceMock.mock.calls[0][0]
    expect(saved.repositories).toEqual([
      { path: '/tmp/repo', display_name: 'my-repo', group_id: 'group-1', host_provider: null, host_name: null, host_owner_repo: null },
    ])
    expect(saved.groups).toEqual([{ id: 'group-1', name: 'Work' }])
    expect(saved.open_tabs).toEqual(['repo-1'])
    expect(saved.active_tab).toBe('repo-1')
    // UI layout must be preserved, not reset.
    expect(saved.ui.console_visible).toBe(false)
    expect(saved.ui.console_height).toBe(200)
  })

  it('persists host metadata without credentials', async () => {
    loadWorkspaceMock.mockResolvedValue(emptyWorkspaceState())
    await saveRepositories(
      [{
        id: 'repo-1',
        path: '/tmp/repo',
        name: 'my-repo',
        group: null,
        host: { provider: 'github', host: 'github.com', ownerRepo: 'acme/repo', remoteUrl: 'https://github.com/acme/repo' },
      }],
      [],
      [],
      null,
    )
    const saved = saveWorkspaceMock.mock.calls[0][0]
    expect(saved.repositories[0]).toMatchObject({
      host_provider: 'github',
      host_name: 'github.com',
      host_owner_repo: 'acme/repo',
    })
  })

  it('round-trips host metadata from the native store back to the domain shape', async () => {
    const state = emptyWorkspaceState()
    state.repositories = [{
      path: '/tmp/repo',
      display_name: 'my-repo',
      group_id: null,
      host_provider: 'github',
      host_name: 'github.com',
      host_owner_repo: 'acme/repo',
    }]
    loadWorkspaceMock.mockResolvedValue(state)
    const restored = await loadRepositories()
    expect(restored.repositories[0].host).toStrictEqual({
      provider: 'github',
      host: 'github.com',
      ownerRepo: 'acme/repo',
      remoteUrl: '',
    })
  })
})
