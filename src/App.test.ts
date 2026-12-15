/**
 * App-level behaviour that only exists in the shell: the centre Commit Details
 * panel is owned here, so closing it when the repository changes cannot be
 * proven from a child component.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/svelte'
import userEvent from '@testing-library/user-event'
import App from './App.svelte'
import { repositoryStore } from './lib/stores/repositories.svelte'
import { tabStore } from './lib/stores/tabs.svelte'
import { emptyWorkspaceState, gitFailure, gitSuccess } from './testing/tauri-mocks'
import {
  executeGit,
  gitBaseBranch,
  gitBranches,
  gitExecutableState,
  gitGraph,
  gitHistory,
  gitStatus,
  loadWorkspace,
  saveWorkspace,
  type CommitDto,
} from './lib/tauri'

const loadWorkspaceMock = vi.mocked(loadWorkspace)
const saveWorkspaceMock = vi.mocked(saveWorkspace)
const gitExecutableStateMock = vi.mocked(gitExecutableState)
const gitStatusMock = vi.mocked(gitStatus)
const gitHistoryMock = vi.mocked(gitHistory)
const gitBranchesMock = vi.mocked(gitBranches)
const gitBaseBranchMock = vi.mocked(gitBaseBranch)
const gitGraphMock = vi.mocked(gitGraph)
const executeGitMock = vi.mocked(executeGit)

const repoA = { id: 'repo-a', path: '/tmp/repo-a', name: 'alpha', group: null, host: null }
const repoB = { id: 'repo-b', path: '/tmp/repo-b', name: 'beta', group: null, host: null }
const commitHash = '72764a5a2fe2ffe8a07298382ac995423c3bfbf8'

const graphCommit: CommitDto = {
  hash: commitHash,
  short_hash: '72764a5',
  parents: [],
  tags: [],
  subject: 'Explain the parser',
  body: null,
  author_name: 'Ada',
  author_email: 'ada@example.com',
  committed_at: '2026-01-01T00:00:00Z',
  refs: [],
}

describe('App commit details', () => {
  beforeEach(async () => {
    Element.prototype.scrollIntoView = () => {}
    loadWorkspaceMock.mockResolvedValue(emptyWorkspaceState())
    saveWorkspaceMock.mockResolvedValue(undefined)
    gitExecutableStateMock.mockResolvedValue({ available: true, path: '/usr/bin/git', error: null })
    gitStatusMock.mockResolvedValue({
      branch: 'main',
      upstream: null,
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      conflicts: [],
      operation_in_progress: null,
    })
    gitHistoryMock.mockResolvedValue([])
    gitBranchesMock.mockResolvedValue([])
    gitBaseBranchMock.mockResolvedValue(null)
    gitGraphMock.mockImplementation(async (path) => (path === repoA.path ? [graphCommit] : []))
    executeGitMock.mockImplementation(async (_path, args) => {
      if (args[0] === 'diff-tree') {
        return gitFailure({ stderr: `fatal: bad object ${commitHash}` })
      }
      return gitSuccess()
    })
    await repositoryStore.restore()
    tabStore.hydrate([], null)
    await repositoryStore.add(repoA)
    await repositoryStore.add(repoB)
    repositoryStore.select(repoA.id)
    tabStore.open(repoA.id)
  })

  it('closes commit details when another repository is selected', async () => {
    const user = userEvent.setup()
    render(App)

    await user.click(await screen.findByRole('tab', { name: /graph/i }))
    await user.click(await screen.findByRole('button', { name: /Explain the parser/ }))
    expect(await screen.findByText('COMMIT DETAILS')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /alpha.*\/tmp\/repo-a/ }))
    expect(screen.getByText('COMMIT DETAILS')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /beta.*\/tmp\/repo-b/ }))

    await waitFor(() => {
      expect(screen.queryByText('COMMIT DETAILS')).not.toBeInTheDocument()
    })
    expect(screen.queryByText(/Unable to load changed files/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /0 changes/ })).toBeInTheDocument()
    expect(executeGitMock).not.toHaveBeenCalledWith(
      repoB.path,
      expect.arrayContaining(['diff-tree', commitHash]),
      expect.any(String),
      expect.anything(),
    )
  })
})
