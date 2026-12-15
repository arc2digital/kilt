/**
 * Tests for the repository/group store behavior.
 *
 * The native Tauri layer is mocked; these tests verify store semantics:
 * add/select/remove/rename, group management, reordering, health probing,
 * and persistence calls.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyWorkspaceState, workspaceWithRepository } from '../../testing/tauri-mocks'

import { repositoryIdFromPath } from '../services/repositories'
import { gitExecutableState, loadWorkspace, pickRepositoryFolder, saveWorkspace, validateRepository } from '../tauri'
import { repositoryStore } from './repositories.svelte'
import type { Repository } from '../types'

const loadWorkspaceMock = vi.mocked(loadWorkspace)
const pickRepositoryFolderMock = vi.mocked(pickRepositoryFolder)
const validateRepositoryMock = vi.mocked(validateRepository)
const gitExecutableStateMock = vi.mocked(gitExecutableState)
const saveWorkspaceMock = vi.mocked(saveWorkspace)

function makeRepository(overrides: Partial<Repository> = {}): Repository {
  return {
    id: 'repo-1',
    path: '/tmp/repo-1',
    name: 'repo-1',
    group: null,
    host: null,
    ...overrides,
  }
}

describe('repositoryStore', () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    loadWorkspaceMock.mockResolvedValue(emptyWorkspaceState())
    saveWorkspaceMock.mockResolvedValue(undefined)
    gitExecutableStateMock.mockResolvedValue({ available: true, path: '/usr/bin/git', error: null })
    // Rehydrate the singleton store into a pristine empty state.
    await repositoryStore.restore()
    await repositoryStore.refreshHealth()
  })

  describe('restore', () => {
    it('loads persisted repositories, groups, and active tab', async () => {
      const state = workspaceWithRepository('/tmp/repo', 'my-repo', 'group-1')
      state.active_tab = repositoryIdFromPath('/tmp/repo')
      loadWorkspaceMock.mockResolvedValue(state)
      await repositoryStore.restore()
      expect(repositoryStore.repositories).toHaveLength(1)
      expect(repositoryStore.repositories[0]).toMatchObject({
        path: '/tmp/repo',
        name: 'my-repo',
        group: 'group-1',
      })
      expect(repositoryStore.groups).toEqual([{ id: 'group-1', name: 'Group' }])
      expect(repositoryStore.selectedId).toBe(repositoryStore.repositories[0].id)
      expect(repositoryStore.loaded).toBe(true)
    })

    it('falls back to the first repository when no active tab is stored', async () => {
      loadWorkspaceMock.mockResolvedValue(workspaceWithRepository('/tmp/repo', 'my-repo'))
      await repositoryStore.restore()
      // `selectedId` stays null, but `selected` resolves to the first repo.
      expect(repositoryStore.selectedId).toBeNull()
      expect(repositoryStore.selected?.path).toBe('/tmp/repo')
    })
  })

  describe('addFromPicker', () => {
    it('registers and selects a picked repository', async () => {
      pickRepositoryFolderMock.mockResolvedValue({
        path: '/tmp/new-repo',
        is_git_repository: true,
        suggested_name: 'new-repo',
      })
      const result = await repositoryStore.addFromPicker()
      expect(result.state).toBe('ok')
      expect(repositoryStore.repositories.map((repo) => repo.path)).toContain('/tmp/new-repo')
      expect(repositoryStore.selectedId).toBe(result.state === 'ok' ? result.repository.id : null)
    })

    it('reports invalid selections without registering them', async () => {
      pickRepositoryFolderMock.mockResolvedValue({
        path: '/tmp/not-a-repo',
        is_git_repository: false,
        suggested_name: 'not-a-repo',
      })
      const result = await repositoryStore.addFromPicker()
      expect(result.state).toBe('invalid')
      expect(repositoryStore.repositories.map((repo) => repo.path)).not.toContain('/tmp/not-a-repo')
    })

    it('reports cancelled pickers without changes', async () => {
      pickRepositoryFolderMock.mockResolvedValue(null)
      const result = await repositoryStore.addFromPicker()
      expect(result.state).toBe('cancelled')
      expect(repositoryStore.repositories).toHaveLength(0)
    })

    it('rejects duplicates of already-registered paths', async () => {
      await repositoryStore.add(makeRepository({ path: '/tmp/dup', name: 'dup' }))
      pickRepositoryFolderMock.mockResolvedValue({
        path: '/tmp/dup',
        is_git_repository: true,
        suggested_name: 'dup',
      })
      const result = await repositoryStore.addFromPicker()
      expect(result.state).toBe('error')
      if (result.state !== 'error') return expect.unreachable()
      expect(result.message).toContain('already registered')
      expect(repositoryStore.repositories.filter((repo) => repo.path === '/tmp/dup')).toHaveLength(1)
    })
  })

  describe('remove', () => {
    it('removes the repository and moves the selection', async () => {
      await repositoryStore.add(makeRepository({ id: 'repo-1', path: '/tmp/a' }))
      await repositoryStore.add(makeRepository({ id: 'repo-2', path: '/tmp/b' }))
      repositoryStore.select('repo-1')
      await repositoryStore.remove('repo-1')
      expect(repositoryStore.repositories.map((repo) => repo.id)).toEqual(['repo-2'])
      expect(repositoryStore.selectedId).toBe('repo-2')
    })

    it('clears the selection when the last repository is removed', async () => {
      await repositoryStore.add(makeRepository({ id: 'repo-1' }))
      repositoryStore.select('repo-1')
      await repositoryStore.remove('repo-1')
      expect(repositoryStore.selectedId).toBeNull()
    })
  })

  describe('rename', () => {
    it('renames a repository and persists', async () => {
      await repositoryStore.add(makeRepository({ id: 'repo-1', name: 'old' }))
      await repositoryStore.rename('repo-1', '  new name  ')
      expect(repositoryStore.repositories[0].name).toBe('new name')
      expect(saveWorkspaceMock).toHaveBeenCalled()
    })

    it('ignores blank names', async () => {
      await repositoryStore.add(makeRepository({ id: 'repo-1', name: 'keep' }))
      await repositoryStore.rename('repo-1', '   ')
      expect(repositoryStore.repositories[0].name).toBe('keep')
    })
  })

  describe('groups', () => {
    it('creates a group and persists it', async () => {
      const id = await repositoryStore.createGroup('Work')
      expect(repositoryStore.groups).toEqual([{ id, name: 'Work' }])
      expect(saveWorkspaceMock).toHaveBeenCalled()
    })

    it('renames a group', async () => {
      const id = await repositoryStore.createGroup('Work')
      await repositoryStore.renameGroup(id, 'Personal')
      expect(repositoryStore.groups[0].name).toBe('Personal')
    })

    it('removes a group and ungroups its repositories', async () => {
      const id = await repositoryStore.createGroup('Work')
      await repositoryStore.add(makeRepository({ id: 'repo-1', group: id }))
      await repositoryStore.removeGroup(id)
      expect(repositoryStore.groups).toHaveLength(0)
      expect(repositoryStore.repositories[0].group).toBeNull()
    })
  })

  describe('moveBetweenGroups', () => {
    it('moves a repository into a group and back to ungrouped', async () => {
      const id = await repositoryStore.createGroup('Work')
      await repositoryStore.add(makeRepository({ id: 'repo-1' }))
      await repositoryStore.moveBetweenGroups('repo-1', id)
      expect(repositoryStore.repositories[0].group).toBe(id)
      expect(saveWorkspaceMock).toHaveBeenLastCalledWith(expect.objectContaining({
        repositories: [expect.objectContaining({ group_id: id })],
      }))
      await repositoryStore.moveBetweenGroups('repo-1', null)
      expect(repositoryStore.repositories[0].group).toBeNull()
    })
  })

  describe('reorder', () => {
    it('reorders repositories by the given id list', async () => {
      await repositoryStore.add(makeRepository({ id: 'repo-1', path: '/tmp/a' }))
      await repositoryStore.add(makeRepository({ id: 'repo-2', path: '/tmp/b' }))
      await repositoryStore.add(makeRepository({ id: 'repo-3', path: '/tmp/c' }))
      await repositoryStore.reorder(['repo-3', 'repo-1', 'repo-2'])
      expect(repositoryStore.repositories.map((repo) => repo.id)).toEqual(['repo-3', 'repo-1', 'repo-2'])
    })

    it('keeps unknown ids at the end', async () => {
      await repositoryStore.add(makeRepository({ id: 'repo-1' }))
      await repositoryStore.add(makeRepository({ id: 'repo-2' }))
      await repositoryStore.reorder(['repo-2'])
      expect(repositoryStore.repositories.map((repo) => repo.id)).toEqual(['repo-2', 'repo-1'])
    })
  })

  describe('refreshHealth', () => {
    it('flags missing repositories and Git availability', async () => {
      await repositoryStore.add(makeRepository({ id: 'repo-1', path: '/tmp/gone' }))
      validateRepositoryMock.mockResolvedValue({ path: '/tmp/gone', is_valid: false })
      await repositoryStore.refreshHealth()
      expect(repositoryStore.missingPaths).toEqual(['/tmp/gone'])
      expect(repositoryStore.isMissing('/tmp/gone')).toBe(true)
    })

    it('reports a missing Git executable', async () => {
      gitExecutableStateMock.mockResolvedValue({ available: false, path: null, error: 'not found' })
      await repositoryStore.refreshHealth()
      expect(repositoryStore.gitAvailable).toBe(false)
    })

  })

  describe('relocateFromPicker', () => {
    it('updates path and id, remaps selection and tabs, and clears missing', async () => {
      const { tabStore } = await import('./tabs.svelte')
      const { syncStore } = await import('./sync.svelte')
      tabStore.hydrate([], null)

      await repositoryStore.add(makeRepository({ id: 'repo-gone', path: '/tmp/gone', name: 'gone' }))
      repositoryStore.select('repo-gone')
      tabStore.open('repo-gone')
      syncStore.setStatus({
        repositoryId: 'repo-gone',
        branch: 'main',
        upstream: null,
        ahead: 0,
        behind: 0,
        staged: [],
        unstaged: [],
        untracked: [],
        conflicts: [],
        operationInProgress: null,
      })
      validateRepositoryMock.mockResolvedValue({ path: '/tmp/gone', is_valid: false })
      await repositoryStore.refreshHealth()
      expect(repositoryStore.missingPaths).toEqual(['/tmp/gone'])

      pickRepositoryFolderMock.mockResolvedValue({
        path: '/tmp/found',
        is_git_repository: true,
        suggested_name: 'found',
      })
      const result = await repositoryStore.relocateFromPicker('repo-gone')
      expect(result.state).toBe('ok')

      const newId = repositoryIdFromPath('/tmp/found')
      expect(repositoryStore.repositories).toHaveLength(1)
      expect(repositoryStore.repositories[0]).toMatchObject({
        id: newId,
        path: '/tmp/found',
        name: 'gone',
      })
      expect(repositoryStore.selectedId).toBe(newId)
      expect(repositoryStore.missingPaths).toEqual([])
      expect(tabStore.openTabs).toEqual([newId])
      expect(tabStore.activeTab).toBe(newId)
      expect(syncStore.statusFor('repo-gone')).toBeNull()
      expect(saveWorkspaceMock).toHaveBeenCalled()
      expect(pickRepositoryFolderMock).toHaveBeenCalledWith('Locate moved repository')
    })

    it('rejects a path already registered by another repository', async () => {
      await repositoryStore.add(makeRepository({ id: 'repo-1', path: '/tmp/gone', name: 'gone' }))
      await repositoryStore.add(makeRepository({ id: 'repo-2', path: '/tmp/other', name: 'other' }))
      pickRepositoryFolderMock.mockResolvedValue({
        path: '/tmp/other',
        is_git_repository: true,
        suggested_name: 'other',
      })
      const result = await repositoryStore.relocateFromPicker('repo-1')
      expect(result.state).toBe('error')
      if (result.state !== 'error') return expect.unreachable()
      expect(result.message).toContain('already registered')
      expect(repositoryStore.repositories.find((repo) => repo.id === 'repo-1')?.path).toBe('/tmp/gone')
    })

    it('reports cancelled pickers without changing the repository', async () => {
      await repositoryStore.add(makeRepository({ id: 'repo-1', path: '/tmp/gone', name: 'gone' }))
      pickRepositoryFolderMock.mockResolvedValue(null)
      const result = await repositoryStore.relocateFromPicker('repo-1')
      expect(result.state).toBe('cancelled')
      expect(repositoryStore.repositories[0].path).toBe('/tmp/gone')
    })

    it('reports invalid selections without changing the repository', async () => {
      await repositoryStore.add(makeRepository({ id: 'repo-1', path: '/tmp/gone', name: 'gone' }))
      pickRepositoryFolderMock.mockResolvedValue({
        path: '/tmp/not-a-repo',
        is_git_repository: false,
        suggested_name: 'not-a-repo',
      })
      const result = await repositoryStore.relocateFromPicker('repo-1')
      expect(result.state).toBe('invalid')
      expect(repositoryStore.repositories[0].path).toBe('/tmp/gone')
    })
  })

  describe('repositoriesInGroup', () => {
    it('filters repositories by group membership', async () => {
      const groupId = await repositoryStore.createGroup('Work')
      await repositoryStore.add(makeRepository({ id: 'repo-1', group: groupId }))
      await repositoryStore.add(makeRepository({ id: 'repo-2' }))
      expect(repositoryStore.repositoriesInGroup(groupId).map((repo) => repo.id)).toEqual(['repo-1'])
      expect(repositoryStore.repositoriesInGroup(null).map((repo) => repo.id)).toEqual(['repo-2'])
    })
  })
})
