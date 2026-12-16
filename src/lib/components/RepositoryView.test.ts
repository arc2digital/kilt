import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RepositoryView from './RepositoryView.svelte'
import DetailsSidebar from './DetailsSidebar.svelte'
import { createBranch, loadBranches, loadCommitFiles, loadHistory, loadStatus, runGit, stashStagedChanges, switchBranch } from '../services/git'
import { syncStore } from '../stores/sync.svelte'
import { branchStore } from '../stores/branches.svelte'
import { commitMessageStore } from '../stores/commit-message.svelte'
import { actionButtonStore } from '../stores/action-buttons.svelte'
import { describeCenterViewShortcut } from '../keyboard'
import type { Branch, GitStatus } from '../types'

vi.mock('../services/git', () => ({
  loadBranches: vi.fn(),
  createBranch: vi.fn(),
  loadCommitFiles: vi.fn(),
  loadHistory: vi.fn(),
  loadStatus: vi.fn(),
  runGit: vi.fn(),
  stashStagedChanges: vi.fn(),
  switchBranch: vi.fn(),
}))

const loadStatusMock = vi.mocked(loadStatus)
const loadBranchesMock = vi.mocked(loadBranches)
const createBranchMock = vi.mocked(createBranch)
const loadHistoryMock = vi.mocked(loadHistory)
const runGitMock = vi.mocked(runGit)
const stashStagedChangesMock = vi.mocked(stashStagedChanges)
const switchBranchMock = vi.mocked(switchBranch)

const stagedRecord = {
  id: 'command-stash',
  operation: 'stash-push' as const,
  repositoryId: 'repo-1',
  repositoryPath: '/work/repo',
  executable: 'git',
  args: ['stash', 'push', '--staged'],
  startedAt: '2026-09-27T00:00:00.000Z',
  durationMs: 1,
}

const unstagedStatus: GitStatus = {
  repositoryId: 'repo-1',
  branch: 'main',
  upstream: 'origin/main',
  ahead: 0,
  behind: 0,
  staged: [],
  unstaged: [],
  untracked: [{ kind: 'untracked', path: 'src/new.ts', originalPath: null, staged: false }],
  conflicts: [],
  operationInProgress: null,
}

const stagedStatus: GitStatus = {
  ...unstagedStatus,
  untracked: [],
  conflicts: [],
  staged: [{ kind: 'added', path: 'src/new.ts', originalPath: null, staged: true }],
}

const cleanStatus: GitStatus = {
  ...unstagedStatus,
  untracked: [],
  conflicts: [],
}

const repository = {
  id: 'repo-1',
  path: '/work/repo',
  name: 'repo',
  group: null,
  host: null,
}

afterEach(cleanup)

/**
 * Stubs `loadBranches` so it publishes to `branchStore` the way the real
 * service does.
 *
 * The Switch modal reads the store rather than keeping a copy, so a mock that
 * only returns a value would leave the store empty and the modal would
 * correctly render nothing. Publishing here keeps the test exercising the real
 * read path, mirroring the same helper in `DetailsSidebar.test.ts`.
 */
function stubBranches(branches: Branch[]): void {
  loadBranchesMock.mockReset().mockImplementation(async (repositoryId) => {
    branchStore.setBranches(repositoryId, branches)
    return branches
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  syncStore.clear('repo-1')
  actionButtonStore.clear()
  branchStore.clear('repo-1')
  loadStatusMock.mockResolvedValue(unstagedStatus)
  stubBranches([])
  createBranchMock.mockResolvedValue({
    state: 'ok',
    data: 'Created branch feature/new',
    record: {
      id: 'command-create-branch',
      operation: 'branch-create',
      repositoryId: 'repo-1',
      repositoryPath: '/work/repo',
      executable: 'git',
      args: ['branch', 'feature/new'],
      startedAt: '2026-09-26T00:00:00.000Z',
      durationMs: 1,
    },
  })
  loadHistoryMock.mockResolvedValue([])
  runGitMock.mockResolvedValue({
    state: 'ok',
    data: '',
    record: {
      id: 'command-1',
      operation: 'stage',
      repositoryId: 'repo-1',
      repositoryPath: '/work/repo',
      executable: 'git',
      args: ['add'],
      startedAt: '2026-09-26T00:00:00.000Z',
      durationMs: 1,
    },
  })
  switchBranchMock.mockResolvedValue({
    state: 'ok',
    data: 'Switched to branch feature/ui',
    record: {
      id: 'command-switch',
      operation: 'switch',
      repositoryId: 'repo-1',
      repositoryPath: '/work/repo',
      executable: 'git',
      args: ['switch', 'feature/ui'],
      startedAt: '2026-09-26T00:00:00.000Z',
      durationMs: 1,
    },
  })
})

/** Dirty trees open the changes view by default; wait for it instead of clicking. */
async function ensureChangesView(): Promise<void> {
  await screen.findByRole('region', { name: 'Working tree changes' })
}

describe('RepositoryView changes panel', () => {
  it('defaults the centre panel to working tree changes when the tree is dirty', async () => {
    loadStatusMock.mockResolvedValue(unstagedStatus)
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    expect(await screen.findByRole('region', { name: 'Working tree changes' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Commit history' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'history' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('shares the same centre-view chrome class between changes and history', async () => {
    loadStatusMock.mockResolvedValueOnce(unstagedStatus).mockResolvedValue(cleanStatus)
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    const changes = await screen.findByRole('region', { name: 'Working tree changes' })
    expect(changes).toHaveClass('center-view')
    expect(changes.querySelector('.center-view-heading')).not.toBeNull()

    await user.click(screen.getByRole('button', { name: 'history' }))
    const history = await screen.findByRole('region', { name: 'Commit history' })
    expect(history).toHaveClass('center-view')
    expect(history.querySelector('.center-view-heading')).not.toBeNull()
  })

  it('defaults the centre panel to commit history when the tree is clean', async () => {
    loadStatusMock.mockResolvedValue(cleanStatus)
    loadHistoryMock.mockResolvedValue([{
      hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      shortHash: 'aaaaaaa',
      parents: [],
      tags: [],
      subject: 'Initial commit',
      body: null,
      authorName: 'Ada',
      authorEmail: 'ada@example.com',
      committedAt: '2026-01-01T00:00:00.000Z',
      refs: [],
    }])
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    expect(await screen.findByRole('region', { name: 'Commit history' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Working tree changes' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '0 changes' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('defaults to working tree changes for staged-only dirty trees', async () => {
    loadStatusMock.mockResolvedValue(stagedStatus)
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    expect(await screen.findByRole('region', { name: 'Working tree changes' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Unstage src/new.ts' })).toBeInTheDocument()
  })

  it('keeps commit history after the user switches away from an auto-opened changes view', async () => {
    loadStatusMock.mockResolvedValue(unstagedStatus)
    loadHistoryMock.mockResolvedValue([{
      hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      shortHash: 'aaaaaaa',
      parents: [],
      tags: [],
      subject: 'Initial commit',
      body: null,
      authorName: 'Ada',
      authorEmail: 'ada@example.com',
      committedAt: '2026-01-01T00:00:00.000Z',
      refs: [],
    }])
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await screen.findByRole('region', { name: 'Working tree changes' })
    await user.click(screen.getByRole('button', { name: 'history' }))

    expect(await screen.findByRole('region', { name: 'Commit history' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Working tree changes' })).not.toBeInTheDocument()
  })

  it('shows one commit-message line and shares the full message while expanded', async () => {
    const commit = {
      hash: '0123456789abcdef',
      shortHash: '0123456',
      parents: [],
      tags: [],
      subject: 'Repository groups UX improved',
      body: '- Add groups works and is styled\n- Drag&drop works for adding repos to group\n- Details tab wan\'t syncing to working tree in central tab',
      authorName: 'Ada',
      authorEmail: 'ada@example.com',
      committedAt: '2026-09-26T00:00:00.000Z',
      refs: [],
    }
    loadStatusMock.mockResolvedValue(cleanStatus)
    loadHistoryMock.mockResolvedValue([commit])
    const user = userEvent.setup()
    commitMessageStore.clear(repository.id, commit.hash)
    render(DetailsSidebar, { props: { repository } })
    render(RepositoryView, { props: { repository, onaction: vi.fn(), onopenfile: vi.fn() } })

    const toggle = await screen.findByRole('button', { name: 'Expand files for commit 0123456' })
    const title = screen.getByText('Repository groups UX improved', { selector: '.commit-subject-line' })
    expect(title).toBeInTheDocument()
    expect(title.closest('.commit-subject')).toHaveAttribute('aria-label', [commit.subject, commit.body].join('\n'))
    const tooltip = screen.getByRole('tooltip')
    expect(tooltip).toHaveTextContent('Repository groups UX improved')
    expect(tooltip).toHaveTextContent('- Add groups works and is styled')
    expect(tooltip.textContent).toContain('\n- Drag&drop works for adding repos to group\n')

    await user.click(toggle)
    expect(commitMessageStore.forRepository(repository.id)).toEqual({
      commitHash: commit.hash,
      message: [commit.subject, commit.body].join('\n'),
    })
    const detailMessage = screen.getByRole('region', { name: 'Expanded commit message' })
    expect(detailMessage).toHaveTextContent('Repository groups UX improved')
    expect(detailMessage).toHaveTextContent('- Details tab wan\'t syncing to working tree in central tab')
  })

  it('shows outgoing and incoming counts on the Push and Pull actions', async () => {
    syncStore.setStatus({ ...cleanStatus, ahead: 1, behind: 2 })
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    expect(await screen.findByLabelText('1 commit ahead')).toBeInTheDocument()
    expect(screen.getByLabelText('2 commits behind')).toBeInTheDocument()
  })

  it('starts actions on click', async () => {
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    const pullButton = await screen.findByRole('button', { name: /↓ Pull/ })
    await fireEvent.click(pullButton)

    expect(pullButton).toHaveClass('action-pressed')
    expect(pullButton).not.toHaveClass('action-running')
  })

  it('passes the same Push command to the pressed state and action handler', async () => {
    const onaction = vi.fn()
    render(RepositoryView, {
      props: { repository, onaction, onopenfile: vi.fn() },
    })

    const pushButton = await screen.findByRole('button', { name: /↑ Push/ })
    await fireEvent.click(pushButton)

    expect(actionButtonStore.activeFor('repo-1')).toMatchObject({ action: 'push', phase: 'pressed' })
    expect(onaction).toHaveBeenCalledExactlyOnceWith('push')
  })

  it('opens an in-app confirmation for a Command/Ctrl-modified push', async () => {
    const onaction = vi.fn()
    render(RepositoryView, {
      props: { repository, onaction, onopenfile: vi.fn() },
    })

    const pushButton = await screen.findByRole('button', { name: /↑ Push/ })
    await fireEvent.click(pushButton, { metaKey: true })

    expect(await screen.findByRole('alertdialog', { name: 'Force push this branch?' })).toBeInTheDocument()
    expect(onaction).not.toHaveBeenCalled()

    await fireEvent.click(screen.getByRole('button', { name: 'Force push' }))

    expect(onaction).toHaveBeenCalledExactlyOnceWith('push', true)
  })

  it('does not start a force push when its confirmation is cancelled', async () => {
    const onaction = vi.fn()
    render(RepositoryView, {
      props: { repository, onaction, onopenfile: vi.fn() },
    })

    const pushButton = await screen.findByRole('button', { name: /↑ Push/ })
    await fireEvent.click(pushButton, { ctrlKey: true })
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(onaction).not.toHaveBeenCalled()
    expect(actionButtonStore.activeFor('repo-1')).toBeNull()
  })

  it('opens an in-app confirmation for a Command/Ctrl-modified pull', async () => {
    const onaction = vi.fn()
    render(RepositoryView, {
      props: { repository, onaction, onopenfile: vi.fn() },
    })

    const pullButton = await screen.findByRole('button', { name: /↓ Pull/ })
    await fireEvent.click(pullButton, { metaKey: true })

    expect(await screen.findByRole('alertdialog', { name: 'Rebase onto the upstream?' })).toBeInTheDocument()
    expect(onaction).not.toHaveBeenCalled()

    await fireEvent.click(screen.getByRole('button', { name: 'Rebase pull' }))

    expect(onaction).toHaveBeenCalledExactlyOnceWith('pull', true)
  })

  it('does not start a rebase pull when its confirmation is cancelled', async () => {
    const onaction = vi.fn()
    render(RepositoryView, {
      props: { repository, onaction, onopenfile: vi.fn() },
    })

    const pullButton = await screen.findByRole('button', { name: /↓ Pull/ })
    await fireEvent.click(pullButton, { ctrlKey: true })
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(onaction).not.toHaveBeenCalled()
    expect(actionButtonStore.activeFor('repo-1')).toBeNull()
  })

  it('updates the Push badge when shared sync state changes', async () => {
    syncStore.setStatus({ ...cleanStatus, ahead: 0, behind: 0 })
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })
    await screen.findByRole('button', { name: /↑ Push/ })
    expect(screen.queryByLabelText(/commit.*ahead/)).not.toBeInTheDocument()

    syncStore.setStatus({ ...cleanStatus, ahead: 2, behind: 0 })

    expect(await screen.findByLabelText('2 commits ahead')).toBeInTheDocument()
  })

  it('toggles the split view and stages a selected file', async () => {
    const user = userEvent.setup()
    loadStatusMock
      .mockResolvedValueOnce(unstagedStatus) // Initial repository load (opens changes by default).
      .mockResolvedValueOnce(stagedStatus) // Status after staging the file.
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await ensureChangesView()

    expect(screen.getByRole('region', { name: 'Working tree changes' })).toBeInTheDocument()
    expect(screen.getByText('Unstaged')).toBeInTheDocument()
    expect(screen.getByText('Staged')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open diff for src/new.ts' })).toHaveAttribute('title', 'src/new.ts')

    await user.click(screen.getByRole('checkbox', { name: 'Stage src/new.ts' }))

    await waitFor(() => expect(runGitMock).toHaveBeenCalledWith(
      'stage',
      'repo-1',
      '/work/repo',
      ['add', '--all', '--', 'src/new.ts'],
    ))
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Unstage src/new.ts' })).toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'history' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('1 change')).toBeInTheDocument()
  })

  it('does not toggle the row checkbox when the file name or dead space is clicked', async () => {
    const onopenworkingtreefile = vi.fn()
    loadStatusMock.mockResolvedValue(unstagedStatus)
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn(), onopenworkingtreefile },
    })

    await ensureChangesView()
    const row = screen.getByRole('link', { name: 'Open diff for src/new.ts' }).closest<HTMLElement>('li')!

    await user.click(screen.getByRole('link', { name: 'Open diff for src/new.ts' }))
    expect(onopenworkingtreefile).toHaveBeenCalledWith('src/new.ts', false, true)
    expect(screen.getByRole('checkbox', { name: 'Stage src/new.ts' })).not.toBeChecked()
    expect(runGitMock).not.toHaveBeenCalled()

    // Dead space to the right of the link must not toggle either.
    await user.click(row)
    expect(screen.getByRole('checkbox', { name: 'Stage src/new.ts' })).not.toBeChecked()
    expect(runGitMock).not.toHaveBeenCalled()

    // The checkbox itself is still the only way to stage.
    await user.click(screen.getByRole('checkbox', { name: 'Stage src/new.ts' }))
    await waitFor(() => expect(runGitMock).toHaveBeenCalledWith(
      'stage',
      'repo-1',
      '/work/repo',
      ['add', '--all', '--', 'src/new.ts'],
    ))
  })

  it('reports horizontal drag changes for the persisted changes split ratio', async () => {
    const onchangessplitresize = vi.fn()
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn(), onchangessplitresize },
    })
    await ensureChangesView()

    const panels = screen.getByRole('region', { name: 'Working tree changes' }).querySelector('.changes-panels')!
    Object.defineProperty(panels, 'clientWidth', { configurable: true, value: 800 })
    const divider = screen.getByRole('separator', { name: 'Resize staged and unstaged changes' })
    Object.defineProperty(divider, 'setPointerCapture', { value: vi.fn() })
    Object.defineProperty(divider, 'releasePointerCapture', { value: vi.fn() })

    await fireEvent.pointerDown(divider, { pointerId: 3, clientX: 400 })
    await fireEvent.pointerMove(divider, { pointerId: 3, clientX: 480 })

    expect(onchangessplitresize).toHaveBeenCalledWith(80, 800)
  })

  it('exposes the split ratio as custom properties so narrow widths can restack', async () => {
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn(), changesSplitRatio: 40 },
    })
    await ensureChangesView()

    const panels = screen.getByRole('region', { name: 'Working tree changes' }).querySelector<HTMLElement>('.changes-panels')!

    // These must stay custom properties (not an inline grid-template-columns):
    // the narrow-width container query replaces the whole track list so the
    // panels stack, and an inline declaration would out-specify it.
    expect(panels.style.getPropertyValue('--unstaged-ratio')).toBe('40fr')
    expect(panels.style.getPropertyValue('--staged-ratio')).toBe('60fr')
    expect(panels.style.gridTemplateColumns).toBe('')
  })

  it('keeps the header container outside the modal backdrops', async () => {
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })
    await user.click(await screen.findByRole('button', { name: 'Switch' }))

    // `.panel-header` is a layout-containment container; a `position: fixed`
    // modal backdrop nested inside it would be re-anchored to the header
    // instead of the app shell (see ai-harness/policies/modal-design.md).
    const header = document.querySelector('.panel-header')!
    const backdrop = screen.getByRole('dialog').closest('.modal-backdrop')!

    expect(header.contains(backdrop)).toBe(false)
  })

  it('stages all unstaged files from the panel header checkbox', async () => {
    loadStatusMock
      .mockResolvedValueOnce(unstagedStatus) // Initial load opens changes by default.
      .mockResolvedValueOnce(unstagedStatus) // Status after staging.
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await ensureChangesView()
    await user.click(screen.getByRole('checkbox', { name: 'Stage all unstaged changes' }))

    await waitFor(() => expect(runGitMock).toHaveBeenCalledWith(
      'stage',
      'repo-1',
      '/work/repo',
      ['add', '--all', '--', 'src/new.ts'],
    ))
  })

  it('selects a row without opening its diff and opens only when its text is clicked', async () => {
    const onopenworkingtreefile = vi.fn()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn(), onopenworkingtreefile },
    })

    await ensureChangesView()
    const fileLink = screen.getByRole('link', { name: 'Open diff for src/new.ts' })
    const row = fileLink.closest('li')!

    await fireEvent.click(row)
    expect(row).toHaveAttribute('aria-selected', 'true')
    expect(onopenworkingtreefile).not.toHaveBeenCalled()

    await fireEvent.click(fileLink)
    expect(onopenworkingtreefile).toHaveBeenCalledExactlyOnceWith('src/new.ts', false, true)
  })

  it('marks the open working-tree diff link active without selecting the row', async () => {
    const onopenworkingtreefile = vi.fn()
    const onaction = vi.fn()
    const onopenfile = vi.fn()
    const { rerender } = render(RepositoryView, {
      props: {
        repository,
        onaction,
        onopenfile,
        onopenworkingtreefile,
        activeWorkingTreeDiff: null,
      },
    })

    await ensureChangesView()
    const fileLink = screen.getByRole('link', { name: 'Open diff for src/new.ts' })

    await fireEvent.click(fileLink)
    expect(onopenworkingtreefile).toHaveBeenCalledExactlyOnceWith('src/new.ts', false, true)
    expect(fileLink.closest('li')).toHaveAttribute('aria-selected', 'false')
    expect(fileLink).not.toHaveClass('active')

    // Parent wires `selectedDiff` → this prop; selection stays independent.
    await rerender({
      repository,
      onaction,
      onopenfile,
      onopenworkingtreefile,
      activeWorkingTreeDiff: { filePath: 'src/new.ts', staged: false },
    })
    await ensureChangesView()

    const activeLink = screen.getByRole('link', { name: 'Open diff for src/new.ts' })
    expect(activeLink).toHaveClass('active')
    expect(activeLink.closest('li')).toHaveAttribute('aria-selected', 'false')
  })

  it('does not select a row when its stage checkbox is clicked', async () => {
    loadStatusMock
      .mockResolvedValueOnce(unstagedStatus)
      .mockResolvedValueOnce(stagedStatus)
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await ensureChangesView()
    const unstagedRow = screen.getByRole('link', { name: 'Open diff for src/new.ts' }).closest('li')!
    expect(unstagedRow).toHaveAttribute('aria-selected', 'false')

    await user.click(screen.getByRole('checkbox', { name: 'Stage src/new.ts' }))

    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Unstage src/new.ts' })).toBeInTheDocument())
    const stagedRow = screen.getByRole('link', { name: 'Open diff for src/new.ts' }).closest('li')!
    expect(stagedRow).toHaveAttribute('aria-selected', 'false')
  })

  it('keeps the active diff link when a different file is staged', async () => {
    const twoUntracked: GitStatus = {
      ...unstagedStatus,
      untracked: [
        { kind: 'untracked', path: 'one.ts', originalPath: null, staged: false },
        { kind: 'untracked', path: 'two.ts', originalPath: null, staged: false },
      ],
    }
    const oneStaged: GitStatus = {
      ...unstagedStatus,
      untracked: [{ kind: 'untracked', path: 'one.ts', originalPath: null, staged: false }],
      staged: [{ kind: 'added', path: 'two.ts', originalPath: null, staged: true }],
    }
    loadStatusMock.mockResolvedValueOnce(twoUntracked).mockResolvedValueOnce(oneStaged)
    const user = userEvent.setup()
    render(RepositoryView, {
      props: {
        repository,
        onaction: vi.fn(),
        onopenfile: vi.fn(),
        activeWorkingTreeDiff: { filePath: 'one.ts', staged: false },
      },
    })

    await ensureChangesView()
    expect(screen.getByRole('link', { name: 'Open diff for one.ts' })).toHaveClass('active')
    expect(screen.getByRole('link', { name: 'Open diff for two.ts' })).not.toHaveClass('active')

    await user.click(screen.getByRole('checkbox', { name: 'Stage two.ts' }))

    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Unstage two.ts' })).toBeInTheDocument())
    expect(screen.getByRole('link', { name: 'Open diff for one.ts' })).toHaveClass('active')
    expect(screen.getByRole('link', { name: 'Open diff for two.ts' })).not.toHaveClass('active')
    expect(screen.getByRole('link', { name: 'Open diff for two.ts' }).closest('li')).toHaveAttribute(
      'aria-selected',
      'false',
    )
  })

  it('clears the active diff link when the Diff tab is closed', async () => {
    const onaction = vi.fn()
    const onopenfile = vi.fn()
    const { rerender } = render(RepositoryView, {
      props: {
        repository,
        onaction,
        onopenfile,
        activeWorkingTreeDiff: { filePath: 'src/new.ts', staged: false },
      },
    })

    await ensureChangesView()
    expect(screen.getByRole('link', { name: 'Open diff for src/new.ts' })).toHaveClass('active')

    await rerender({
      repository,
      onaction,
      onopenfile,
      activeWorkingTreeDiff: null,
    })
    await ensureChangesView()

    expect(screen.getByRole('link', { name: 'Open diff for src/new.ts' })).not.toHaveClass('active')
  })

  it('supports range and non-contiguous file selection', async () => {
    const multipleChanges: GitStatus = {
      ...unstagedStatus,
      untracked: ['one.ts', 'two.ts', 'three.ts'].map((path) => ({ kind: 'untracked' as const, path, originalPath: null, staged: false })),
    }
    loadStatusMock.mockResolvedValueOnce(multipleChanges).mockResolvedValue(multipleChanges)
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await ensureChangesView()
    const rows = ['one.ts', 'two.ts', 'three.ts'].map((path) =>
      screen.getByRole('link', { name: `Open diff for ${path}` }).closest('li')!,
    )
    await fireEvent.click(rows[0])
    await fireEvent.click(rows[2], { shiftKey: true })
    expect(rows.map((row) => row.getAttribute('aria-selected'))).toEqual(['true', 'true', 'true'])

    await fireEvent.click(rows[1], { ctrlKey: true })
    expect(rows.map((row) => row.getAttribute('aria-selected'))).toEqual(['true', 'false', 'true'])
  })

  it('reverts every selected file from the context menu', async () => {
    const multipleChanges: GitStatus = {
      ...unstagedStatus,
      untracked: ['one.ts', 'two.ts'].map((path) => ({ kind: 'untracked' as const, path, originalPath: null, staged: false })),
    }
    loadStatusMock
      .mockResolvedValueOnce(multipleChanges) // Initial load opens changes by default.
      .mockResolvedValueOnce(cleanStatus) // Status after reverting the selection.
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await ensureChangesView()
    const firstRow = screen.getByRole('link', { name: 'Open diff for one.ts' }).closest('li')!
    const secondRow = screen.getByRole('link', { name: 'Open diff for two.ts' }).closest('li')!
    await fireEvent.click(firstRow)
    await fireEvent.click(secondRow, { ctrlKey: true })
    await fireEvent.contextMenu(secondRow)
    await userEvent.setup().click(screen.getByRole('menuitem', { name: 'Revert 2 files' }))
    await userEvent.setup().click(screen.getByRole('button', { name: 'Revert 2 files' }))

    await waitFor(() => expect(runGitMock).toHaveBeenCalledTimes(2))
    expect(runGitMock).toHaveBeenNthCalledWith(1, 'restore', 'repo-1', '/work/repo', ['clean', '-f', '--', 'one.ts'])
    expect(runGitMock).toHaveBeenNthCalledWith(2, 'restore', 'repo-1', '/work/repo', ['clean', '-f', '--', 'two.ts'])
  })

  it('offers a confirmed revert for an untracked file from its context menu', async () => {
    loadStatusMock
      .mockResolvedValueOnce(unstagedStatus)
      .mockResolvedValueOnce(unstagedStatus)
      .mockResolvedValueOnce(cleanStatus)
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await ensureChangesView()
    await fireEvent.contextMenu(screen.getByRole('link', { name: 'Open diff for src/new.ts' }), { clientX: 120, clientY: 140 })

    const menu = screen.getByRole('menu', { name: 'Actions for src/new.ts' })
    expect(within(menu).getByRole('menuitem', { name: 'Open file' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'Revert' })).toBeInTheDocument()
    await user.click(within(menu).getByRole('menuitem', { name: 'Revert' }))
    expect(await screen.findByRole('alertdialog', { name: 'Revert changes to this file?' })).toBeInTheDocument()
    expect(runGitMock).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog', { name: 'Revert changes to this file?' })).not.toBeInTheDocument()
    expect(runGitMock).not.toHaveBeenCalled()
  })

  it('opens the right-clicked working-tree file with the default app', async () => {
    const { openFileWithDefaultApp } = await import('../tauri')
    const openFileMock = vi.mocked(openFileWithDefaultApp).mockResolvedValue(undefined)
    loadStatusMock.mockResolvedValueOnce(unstagedStatus)
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await ensureChangesView()
    await fireEvent.contextMenu(screen.getByRole('link', { name: 'Open diff for src/new.ts' }))
    await user.click(screen.getByRole('menuitem', { name: 'Open file' }))

    await waitFor(() => expect(openFileMock).toHaveBeenCalledWith('/work/repo', 'src/new.ts'))
    expect(screen.queryByRole('menu', { name: 'Actions for src/new.ts' })).not.toBeInTheDocument()
  })

  it('offers Show in Finder on macOS and reveals the right-clicked file', async () => {
    const { showInFinder } = await import('../tauri')
    const showInFinderMock = vi.mocked(showInFinder).mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
    try {
      loadStatusMock.mockResolvedValueOnce(unstagedStatus)
      const user = userEvent.setup()
      render(RepositoryView, {
        props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
      })

      await ensureChangesView()
      await fireEvent.contextMenu(screen.getByRole('link', { name: 'Open diff for src/new.ts' }))
      const menu = screen.getByRole('menu', { name: 'Actions for src/new.ts' })
      expect(within(menu).getByRole('menuitem', { name: 'Show in Finder' })).toBeInTheDocument()
      await user.click(within(menu).getByRole('menuitem', { name: 'Show in Finder' }))

      await waitFor(() => expect(showInFinderMock).toHaveBeenCalledWith('/work/repo', 'src/new.ts'))
    } finally {
      Object.defineProperty(navigator, 'platform', { configurable: true, value: '' })
    }
  })

  it('hides Show in Finder on non-mac platforms', async () => {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' })
    try {
      loadStatusMock.mockResolvedValueOnce(unstagedStatus)
      render(RepositoryView, {
        props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
      })

      await ensureChangesView()
      await fireEvent.contextMenu(screen.getByRole('link', { name: 'Open diff for src/new.ts' }))
      const menu = screen.getByRole('menu', { name: 'Actions for src/new.ts' })
      expect(within(menu).queryByRole('menuitem', { name: 'Show in Finder' })).not.toBeInTheDocument()
    } finally {
      Object.defineProperty(navigator, 'platform', { configurable: true, value: '' })
    }
  })

  it('deletes the selected untracked file after revert confirmation', async () => {
    loadStatusMock
      .mockResolvedValueOnce(unstagedStatus) // Initial load opens changes by default.
      .mockResolvedValueOnce(cleanStatus) // Status after reverting.
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await ensureChangesView()
    await fireEvent.contextMenu(screen.getByRole('link', { name: 'Open diff for src/new.ts' }))
    await user.click(screen.getByRole('menuitem', { name: 'Revert' }))
    await user.click(screen.getByRole('button', { name: 'Revert file' }))

    await waitFor(() => expect(runGitMock).toHaveBeenCalledWith(
      'restore',
      'repo-1',
      '/work/repo',
      ['clean', '-f', '--', 'src/new.ts'],
    ))
    await waitFor(() => expect(screen.queryByRole('alertdialog', { name: 'Revert changes to this file?' })).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'history' })).toBeInTheDocument()
    expect(screen.getByText('0 changes')).toBeInTheDocument()
  })

  it('restores staged tracked files to HEAD after confirmation', async () => {
    const trackedStagedStatus: GitStatus = {
      ...stagedStatus,
      untracked: [],
      conflicts: [],
      staged: [{ kind: 'modified', path: 'src/app.ts', originalPath: null, staged: true }],
    }
    loadStatusMock
      .mockResolvedValueOnce(trackedStagedStatus) // Initial load opens changes by default.
      .mockResolvedValueOnce(cleanStatus) // Status after reverting.
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await ensureChangesView()
    await fireEvent.contextMenu(screen.getByRole('link', { name: 'Open diff for src/app.ts' }))
    await user.click(screen.getByRole('menuitem', { name: 'Revert' }))
    await user.click(screen.getByRole('button', { name: 'Revert file' }))

    await waitFor(() => expect(runGitMock).toHaveBeenCalledWith(
      'restore',
      'repo-1',
      '/work/repo',
      ['restore', '--source=HEAD', '--staged', '--worktree', '--', 'src/app.ts'],
    ))
  })

  it('opens a commit form for staged changes and commits the message', async () => {
    const onworkingtreechanged = vi.fn()
    const onheadchanged = vi.fn()
    loadStatusMock
      .mockResolvedValueOnce(unstagedStatus) // Initial load opens changes by default.
      .mockResolvedValueOnce(stagedStatus) // Status after staging.
      .mockResolvedValueOnce(cleanStatus) // Status after committing.
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn(), onworkingtreechanged, onheadchanged },
    })

    await ensureChangesView()
    expect(screen.queryByRole('button', { name: 'Commit' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('checkbox', { name: 'Stage src/new.ts' }))
    await screen.findByRole('checkbox', { name: 'Unstage src/new.ts' })
    await user.click(screen.getByRole('button', { name: 'Commit' }))

    const commitForm = screen.getByRole('form', { name: 'Commit staged changes' })
    expect(commitForm).toBeInTheDocument()
    const messageInput = within(commitForm).getByRole('textbox', { name: 'Commit message' })
    expect(messageInput).toHaveFocus()
    await user.type(messageInput, 'Add new file')
    await user.click(within(commitForm).getByRole('button', { name: 'Save commit' }))

    await waitFor(() => expect(runGitMock).toHaveBeenLastCalledWith(
      'commit',
      'repo-1',
      '/work/repo',
      ['commit', '-m', 'Add new file'],
    ))
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Commit staged changes' })).not.toBeInTheDocument())
    expect(screen.getByText('No staged changes')).toBeInTheDocument()
    expect(onworkingtreechanged).toHaveBeenCalled()
    // HEAD moved; the Graph tab and other readers must hear about it the same
    // way a push/fetch does, not only this panel's private history reload.
    expect(onheadchanged).toHaveBeenCalled()
  })

  it('reuses the previous commit message with ArrowUp', async () => {
    loadHistoryMock.mockResolvedValue([{
      hash: '0123456789abcdef',
      shortHash: '0123456',
      parents: [],
      tags: [],
      subject: 'Previous commit subject',
      body: 'Previous commit body',
      authorName: 'Ada',
      authorEmail: 'ada@example.com',
      committedAt: '2026-09-26T00:00:00.000Z',
      refs: [],
    }])
    loadStatusMock
      .mockResolvedValueOnce(unstagedStatus) // Initial load opens changes by default.
      .mockResolvedValueOnce(stagedStatus) // Status after staging.
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await ensureChangesView()
    await user.click(screen.getByRole('checkbox', { name: 'Stage src/new.ts' }))
    await screen.findByRole('checkbox', { name: 'Unstage src/new.ts' })
    await user.click(screen.getByRole('button', { name: 'Commit' }))

    const messageInput = screen.getByRole('textbox', { name: 'Commit message' })
    await user.type(messageInput, 'Replace this text')
    await user.keyboard('{ArrowUp}')

    expect(messageInput).toHaveValue('Previous commit subject\nPrevious commit body')
  })

  it('unstages a newly added file without deleting it from the worktree', async () => {
    loadStatusMock
      .mockResolvedValueOnce(stagedStatus) // Initial load opens changes by default.
      .mockResolvedValueOnce(unstagedStatus) // Status after unstaging.
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await ensureChangesView()
    await user.click(screen.getByRole('checkbox', { name: 'Unstage src/new.ts' }))

    await waitFor(() => expect(runGitMock).toHaveBeenCalledWith(
      'unstage',
      'repo-1',
      '/work/repo',
      ['rm', '--cached', '--ignore-unmatch', '--', 'src/new.ts'],
    ))
  })

  it('returns a staged tracked file to the unstaged list', async () => {
    const modifiedStagedStatus: GitStatus = {
      ...stagedStatus,
      untracked: [],
      conflicts: [],
      staged: [{ kind: 'modified', path: 'src/app.ts', originalPath: null, staged: true }],
    }
    const modifiedUnstagedStatus: GitStatus = {
      ...modifiedStagedStatus,
      staged: [],
      unstaged: [{ kind: 'modified', path: 'src/app.ts', originalPath: null, staged: false }],
    }
    loadStatusMock
      .mockResolvedValueOnce(modifiedStagedStatus) // Initial load opens changes by default.
      .mockResolvedValueOnce(modifiedUnstagedStatus) // Status after unstaging.
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await ensureChangesView()
    await user.click(screen.getByRole('checkbox', { name: 'Unstage src/app.ts' }))

    await waitFor(() => expect(runGitMock).toHaveBeenCalledWith(
      'unstage',
      'repo-1',
      '/work/repo',
      ['restore', '--staged', '--', 'src/app.ts'],
    ))
    expect(await screen.findByRole('checkbox', { name: 'Stage src/app.ts' })).toBeInTheDocument()
  })

  it('unstages the only staged file from the staged panel header', async () => {
    loadStatusMock
      .mockResolvedValueOnce(stagedStatus) // Initial load opens changes by default.
      .mockResolvedValueOnce(unstagedStatus) // Status after unstaging.
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await ensureChangesView()
    await user.click(screen.getByRole('checkbox', { name: 'Unstage all staged changes' }))

    await waitFor(() => expect(runGitMock).toHaveBeenCalledWith(
      'unstage',
      'repo-1',
      '/work/repo',
      ['rm', '--cached', '--ignore-unmatch', '--', 'src/new.ts'],
    ))
    expect(await screen.findByRole('checkbox', { name: 'Stage src/new.ts' })).toBeInTheDocument()
  })

  it('refreshes status when opening and keeps the zero-changes toggle available', async () => {
    // Start on history (clean), then open changes so the open-path refresh runs.
    loadStatusMock.mockResolvedValueOnce(cleanStatus).mockResolvedValueOnce(cleanStatus)
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await screen.findByRole('region', { name: 'Commit history' })
    await user.click(screen.getByRole('button', { name: '0 changes' }))

    const changesToggle = await screen.findByRole('button', { name: 'history' })
    expect(screen.getByText('No unstaged changes')).toBeInTheDocument()
    expect(screen.getByText('No staged changes')).toBeInTheDocument()
    expect(screen.getByText('0 changes')).toBeInTheDocument()
    expect(changesToggle).toHaveAttribute('aria-expanded', 'true')

    await user.click(changesToggle)
    expect(await screen.findByText('COMMIT HISTORY')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '0 changes' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('refreshes the visible working tree without closing its panel', async () => {
    loadStatusMock.mockResolvedValueOnce(unstagedStatus).mockResolvedValueOnce(cleanStatus)
    const user = userEvent.setup()
    render(RepositoryView, { props: { repository, onaction: vi.fn(), onopenfile: vi.fn() } })
    await ensureChangesView()

    await user.click(screen.getByRole('button', { name: 'Refresh working tree' }))
    await waitFor(() => expect(loadStatusMock).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('region', { name: 'Working tree changes' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'history' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('0 changes')).toBeInTheDocument()
  })

  it('refreshes commit history without leaving the history panel', async () => {
    const firstCommit = {
      hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      shortHash: 'aaaaaaa',
      parents: [],
      tags: [],
      subject: 'Initial commit',
      body: null,
      authorName: 'Ada',
      authorEmail: 'ada@example.com',
      committedAt: '2026-01-01T00:00:00.000Z',
      refs: [],
    }
    const secondCommit = {
      ...firstCommit,
      hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      shortHash: 'bbbbbbb',
      subject: 'Second commit',
    }
    loadStatusMock.mockResolvedValue(cleanStatus)
    loadHistoryMock.mockResolvedValueOnce([firstCommit]).mockResolvedValueOnce([secondCommit, firstCommit])
    const user = userEvent.setup()
    render(RepositoryView, { props: { repository, onaction: vi.fn(), onopenfile: vi.fn() } })

    expect(await screen.findByText('Initial commit')).toBeInTheDocument()
    expect(loadHistoryMock).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: 'Refresh commit history' }))
    await waitFor(() => expect(loadHistoryMock).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('Second commit')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Commit history' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Working tree changes' })).not.toBeInTheDocument()
  })

  it('refreshes history when switching from the changes view', async () => {
    // Opening changes already re-reads status; leaving for history must do
    // the same for commits, or a tip that moved while changes was open stays
    // invisible until the manual history refresh is clicked.
    const firstCommit = {
      hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      shortHash: 'aaaaaaa',
      parents: [],
      tags: [],
      subject: 'Initial commit',
      body: null,
      authorName: 'Ada',
      authorEmail: 'ada@example.com',
      committedAt: '2026-01-01T00:00:00.000Z',
      refs: [],
    }
    const secondCommit = {
      ...firstCommit,
      hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      shortHash: 'bbbbbbb',
      subject: 'Committed while on changes',
    }
    loadStatusMock.mockResolvedValue(unstagedStatus)
    loadHistoryMock.mockResolvedValueOnce([firstCommit]).mockResolvedValueOnce([secondCommit, firstCommit])
    const user = userEvent.setup()
    render(RepositoryView, { props: { repository, onaction: vi.fn(), onopenfile: vi.fn() } })

    await ensureChangesView()
    const callsWhileOnChanges = loadHistoryMock.mock.calls.length

    await user.click(screen.getByRole('button', { name: 'history' }))
    await waitFor(() => expect(loadHistoryMock).toHaveBeenCalledTimes(callsWhileOnChanges + 1))
    expect(await screen.findByText('Committed while on changes')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Commit history' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Working tree changes' })).not.toBeInTheDocument()
  })
})

describe('RepositoryView branch switcher', () => {
  it('lists local branches and confirms before switching', async () => {
    const user = userEvent.setup()
    stubBranches([
      { name: 'main', ref: 'refs/heads/main', type: 'local', head: 'abc1234', isCurrent: true, upstream: 'origin/main', ahead: 0, behind: 0 },
      { name: 'feature/ui', ref: 'refs/heads/feature/ui', type: 'local', head: 'def5678', isCurrent: false, upstream: null, ahead: 0, behind: 0 },
      { name: 'origin/main', ref: 'refs/remotes/origin/main', type: 'remote', head: 'abc1234', isCurrent: false, upstream: null, ahead: 0, behind: 0 },
    ])
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await user.click(await screen.findByRole('button', { name: 'Switch' }))
    expect(await screen.findByRole('dialog', { name: 'Switch branch' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /feature\/ui/ })).toBeInTheDocument()
    expect(within(screen.getByRole('dialog', { name: 'Switch branch' })).queryByText('origin/main')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /feature\/ui/ }))
    expect(await screen.findByRole('alertdialog', { name: 'Switch to this branch?' })).toBeInTheDocument()
    expect(switchBranchMock).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Switch branch' }))
    await waitFor(() => expect(switchBranchMock).toHaveBeenCalledWith('repo-1', '/work/repo', 'feature/ui'))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Switch branch' })).not.toBeInTheDocument())
  })

  it('returns to the branch list when switch confirmation is cancelled', async () => {
    const user = userEvent.setup()
    stubBranches([
      { name: 'main', ref: 'refs/heads/main', type: 'local', head: 'abc1234', isCurrent: true, upstream: 'origin/main', ahead: 0, behind: 0 },
      { name: 'feature/ui', ref: 'refs/heads/feature/ui', type: 'local', head: 'def5678', isCurrent: false, upstream: null, ahead: 0, behind: 0 },
    ])
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await user.click(await screen.findByRole('button', { name: 'Switch' }))
    await user.click(screen.getByRole('button', { name: /feature\/ui/ }))
    await user.click(screen.getByRole('button', { name: 'Back' }))

    expect(await screen.findByRole('dialog', { name: 'Switch branch' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /feature\/ui/ })).toBeInTheDocument()
    expect(switchBranchMock).not.toHaveBeenCalled()
  })

  it('reflects a branch another reader added while the modal is open', async () => {
    const user = userEvent.setup()
    stubBranches([
      { name: 'main', ref: 'refs/heads/main', type: 'local', head: 'abc1234', isCurrent: true, upstream: null, ahead: 0, behind: 0 },
    ])
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await user.click(await screen.findByRole('button', { name: 'Switch' }))
    expect(await screen.findByRole('dialog', { name: 'Switch branch' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /added-elsewhere/ })).not.toBeInTheDocument()

    // Someone else publishes to the single-writer store -- here the equivalent
    // of another component calling `loadBranches`. The open modal must follow
    // it immediately, without reopening or any refresh click.
    branchStore.setBranches('repo-1', [
      { name: 'main', ref: 'refs/heads/main', type: 'local', head: 'abc1234', isCurrent: true, upstream: null, ahead: 0, behind: 0 },
      { name: 'added-elsewhere', ref: 'refs/heads/added-elsewhere', type: 'local', head: 'bbb2222', isCurrent: false, upstream: null, ahead: 0, behind: 0 },
    ])

    expect(await screen.findByRole('button', { name: /added-elsewhere/ })).toBeInTheDocument()
  })
})

describe('RepositoryView branch creation', () => {
  it('offers to switch to the new branch instead of leaving HEAD where it was', async () => {
    // Creating a branch does not move HEAD, so the user stayed on the old
    // branch and committed there. Reported as confusing enough to be worth
    // asking rather than assuming.
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await user.click(await screen.findByRole('button', { name: '＋ Branch' }))
    const dialog = screen.getByRole('dialog', { name: 'Create a branch' })
    await user.type(within(dialog).getByRole('textbox', { name: 'Branch name' }), 'feature/new')
    await user.click(within(dialog).getByRole('button', { name: 'Create branch' }))

    const prompt = await screen.findByRole('alertdialog', { name: /Switch to feature\/new/ })
    expect(within(prompt).getByText(/still on main/)).toBeInTheDocument()
    // The create dialog is replaced, not stacked, so one Escape closes one layer.
    expect(screen.queryByRole('dialog', { name: 'Create a branch' })).not.toBeInTheDocument()
    // Nothing has switched yet.
    expect(switchBranchMock).not.toHaveBeenCalled()
  })

  it('switches to the new branch when accepted', async () => {
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await user.click(await screen.findByRole('button', { name: '＋ Branch' }))
    const dialog = screen.getByRole('dialog', { name: 'Create a branch' })
    await user.type(within(dialog).getByRole('textbox', { name: 'Branch name' }), 'feature/new')
    await user.click(within(dialog).getByRole('button', { name: 'Create branch' }))

    await user.click(await screen.findByRole('button', { name: /Switch to feature\/new/ }))

    await waitFor(() =>
      expect(switchBranchMock).toHaveBeenCalledWith('repo-1', '/work/repo', 'feature/new'),
    )
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog', { name: /Switch to/ })).not.toBeInTheDocument(),
    )
  })

  it('leaves the branch created and explains why when the switch is refused', async () => {
    // `git switch` refuses only when a locally modified file differs between
    // the two branches. The branch exists either way, so this is reported as
    // a failed switch rather than a failed create.
    const user = userEvent.setup()
    switchBranchMock.mockResolvedValue({
      state: 'error',
      error: {
        kind: 'git-failed',
        message: 'Switch failed',
        detail: 'error: Your local changes to the following files would be overwritten by checkout',
        hint: null,
      },
      record: null,
    })
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await user.click(await screen.findByRole('button', { name: '＋ Branch' }))
    const dialog = screen.getByRole('dialog', { name: 'Create a branch' })
    await user.type(within(dialog).getByRole('textbox', { name: 'Branch name' }), 'feature/new')
    await user.click(within(dialog).getByRole('button', { name: 'Create branch' }))

    await user.click(await screen.findByRole('button', { name: /Switch to feature\/new/ }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Your local changes')
    // Still open, so the user can read the reason and choose to stay.
    expect(screen.getByRole('alertdialog', { name: /Switch to feature\/new/ })).toBeInTheDocument()
  })

  it('stays on the current branch without switching when declined', async () => {
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await user.click(await screen.findByRole('button', { name: '＋ Branch' }))
    const dialog = screen.getByRole('dialog', { name: 'Create a branch' })
    await user.type(within(dialog).getByRole('textbox', { name: 'Branch name' }), 'feature/new')
    await user.click(within(dialog).getByRole('button', { name: 'Create branch' }))

    await user.click(await screen.findByRole('button', { name: /Stay on main/ }))

    await waitFor(() =>
      expect(screen.queryByRole('alertdialog', { name: /Switch to/ })).not.toBeInTheDocument(),
    )
    expect(switchBranchMock).not.toHaveBeenCalled()
    // The branch still exists and is listed.
    expect(createBranchMock).toHaveBeenCalled()
  })

  it('creates a branch from the current worktree branch and closes on success', async () => {
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await user.click(await screen.findByRole('button', { name: '＋ Branch' }))
    const dialog = screen.getByRole('dialog', { name: 'Create a branch' })
    expect(within(dialog).getByText('main')).toBeInTheDocument()
    await user.type(within(dialog).getByRole('textbox', { name: 'Branch name' }), 'feature/new')
    await user.click(within(dialog).getByRole('button', { name: 'Create branch' }))

    await waitFor(() => expect(createBranchMock).toHaveBeenCalledWith('repo-1', '/work/repo', 'feature/new', 'main'))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Create a branch' })).not.toBeInTheDocument())
    // Creating a branch must re-read the branch list so it reaches every
    // reader. Regression: `createBranch` does not touch the working tree, and
    // the branch list used to be a private copy per component, so the Branches
    // tab stayed stale until its manual refresh was pressed.
    await waitFor(() => expect(loadBranchesMock.mock.calls.length).toBeGreaterThan(1))
  })

  it('makes a newly created branch visible to other branch readers', async () => {
    // The original symptom, at the store level: one write, every reader sees
    // it. Two components previously kept private copies, so the sidebar's list
    // stayed stale after a branch was created here.
    createBranchMock.mockResolvedValue({
      state: 'ok',
      data: '',
      record: {
        id: 'command-create-branch',
        operation: 'branch-create',
        repositoryId: 'repo-1',
        repositoryPath: '/work/repo',
        executable: '/usr/bin/git',
        args: ['branch', 'feature/new'],
        startedAt: '2026-09-30T10:00:00.000Z',
        durationMs: 5,
      },
    })
    // After creation the branch list contains the new branch.
    loadBranchesMock.mockImplementation(async (repositoryId: string) => {
      const loaded = [
        { name: 'main', ref: 'refs/heads/main', type: 'local' as const, head: 'a', isCurrent: true, upstream: null, ahead: 0, behind: 0 },
        { name: 'feature/new', ref: 'refs/heads/feature/new', type: 'local' as const, head: 'b', isCurrent: false, upstream: null, ahead: 0, behind: 0 },
      ]
      branchStore.setBranches(repositoryId, loaded)
      return loaded
    })

    const user = userEvent.setup()
    render(RepositoryView, { props: { repository, onaction: vi.fn(), onopenfile: vi.fn() } })
    await user.click(await screen.findByRole('button', { name: '＋ Branch' }))
    const dialog = screen.getByRole('dialog', { name: 'Create a branch' })
    await user.type(within(dialog).getByRole('textbox', { name: 'Branch name' }), 'feature/new')
    await user.click(within(dialog).getByRole('button', { name: 'Create branch' }))

    // The store now holds the new branch, which is what the sidebar renders.
    await waitFor(() => {
      expect(branchStore.branchesFor('repo-1')?.map((b) => b.name)).toContain('feature/new')
    })
  })

  it('displays creation errors and lets the user cancel the modal', async () => {
    createBranchMock.mockResolvedValue({
      state: 'error',
      error: { kind: 'git-failed', message: 'git branch failed', detail: 'fatal: branch already exists', hint: null },
      record: {
        id: 'command-create-branch',
        operation: 'branch-create',
        repositoryId: 'repo-1',
        repositoryPath: '/work/repo',
        executable: 'git',
        args: ['branch', 'feature/new'],
        startedAt: '2026-09-26T00:00:00.000Z',
        durationMs: 1,
      },
    })
    const user = userEvent.setup()
    render(RepositoryView, {
      props: { repository, onaction: vi.fn(), onopenfile: vi.fn() },
    })

    await user.click(await screen.findByRole('button', { name: '＋ Branch' }))
    const dialog = screen.getByRole('dialog', { name: 'Create a branch' })
    await user.type(within(dialog).getByRole('textbox', { name: 'Branch name' }), 'feature/new')
    await user.click(within(dialog).getByRole('button', { name: 'Create branch' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('fatal: branch already exists')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog', { name: 'Create a branch' })).not.toBeInTheDocument()
  })
})

describe('RepositoryView stash button', () => {
  const stagedStatus: GitStatus = {
    ...unstagedStatus,
    untracked: [],
    conflicts: [],
    staged: [{ kind: 'modified', path: 'src/new.ts', originalPath: null, staged: true }],
  }

  function renderView() {
    return render(RepositoryView, { props: { repository, onaction: vi.fn(), onopenfile: vi.fn() } })
  }

  it('hides the Stash button when there are no staged changes', async () => {
    loadStatusMock.mockResolvedValue(unstagedStatus)
    renderView()

    await ensureChangesView()

    // Commit shares the same staged-changes condition, so neither is shown.
    expect(screen.queryByRole('button', { name: 'Stash' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Commit' })).not.toBeInTheDocument()
  })

  it('shows the Stash button next to Commit when changes are staged', async () => {
    loadStatusMock.mockResolvedValue(stagedStatus)
    renderView()

    await ensureChangesView()

    expect(screen.getByRole('button', { name: 'Stash' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Commit' })).toBeInTheDocument()
  })

  it('confirms before stashing and stashes only staged changes', async () => {
    loadStatusMock.mockResolvedValue(stagedStatus)
    stashStagedChangesMock.mockResolvedValue({ state: 'ok', data: 'Saved working directory', record: stagedRecord })
    const user = userEvent.setup()
    renderView()

    await ensureChangesView()
    await user.click(screen.getByRole('button', { name: 'Stash' }))

    expect(await screen.findByRole('dialog', { name: 'Stash staged changes' })).toBeInTheDocument()
    expect(stashStagedChangesMock).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Stash changes' }))

    await waitFor(() => expect(stashStagedChangesMock).toHaveBeenCalledWith(repository.id, repository.path, undefined))
    expect(stashStagedChangesMock.mock.calls[0][0]).toBe(repository.id)
  })

  it('passes an explicit message when the user types one', async () => {
    loadStatusMock.mockResolvedValue(stagedStatus)
    stashStagedChangesMock.mockResolvedValue({ state: 'ok', data: '', record: stagedRecord })
    const user = userEvent.setup()
    renderView()

    await ensureChangesView()
    await user.click(screen.getByRole('button', { name: 'Stash' }))
    await user.type(await screen.findByRole('textbox', { name: 'Message (optional)' }), 'search rework')
    await user.click(screen.getByRole('button', { name: 'Stash changes' }))

    await waitFor(() => expect(stashStagedChangesMock).toHaveBeenCalledWith(repository.id, repository.path, 'search rework'))
  })

  it('warns that unstaged changes are left in the working tree', async () => {
    loadStatusMock.mockResolvedValue({ ...stagedStatus, unstaged: [{ kind: 'modified', path: 'src/other.ts', originalPath: null, staged: false }] })
    const user = userEvent.setup()
    renderView()

    await ensureChangesView()
    await user.click(screen.getByRole('button', { name: 'Stash' }))

    expect(await screen.findByText(/unstaged or untracked change/)).toHaveTextContent('will not be stashed')
  })

  it('does not stash when the confirmation is cancelled', async () => {
    loadStatusMock.mockResolvedValue(stagedStatus)
    const user = userEvent.setup()
    renderView()

    await ensureChangesView()
    await user.click(screen.getByRole('button', { name: 'Stash' }))
    await user.click(await screen.findByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('dialog', { name: 'Stash staged changes' })).not.toBeInTheDocument()
    expect(stashStagedChangesMock).not.toHaveBeenCalled()
  })

  it('keeps the dialog open and shows the error when stashing fails', async () => {
    loadStatusMock.mockResolvedValue(stagedStatus)
    stashStagedChangesMock.mockResolvedValue({
      state: 'error',
      error: { kind: 'git-failed', message: 'Stash failed', detail: 'fatal: not a git repository', hint: null },
      record: null,
    })
    const user = userEvent.setup()
    renderView()

    await ensureChangesView()
    await user.click(screen.getByRole('button', { name: 'Stash' }))
    await user.click(await screen.findByRole('button', { name: 'Stash changes' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('fatal: not a git repository')
    expect(screen.getByRole('dialog', { name: 'Stash staged changes' })).toBeInTheDocument()
  })

  it('dismisses the stash dialog with Escape', async () => {
    loadStatusMock.mockResolvedValue(stagedStatus)
    const user = userEvent.setup()
    renderView()

    await ensureChangesView()
    await user.click(screen.getByRole('button', { name: 'Stash' }))
    expect(await screen.findByRole('dialog', { name: 'Stash staged changes' })).toBeInTheDocument()

    await user.keyboard('{Escape}')

    expect(screen.queryByRole('dialog', { name: 'Stash staged changes' })).not.toBeInTheDocument()
    expect(stashStagedChangesMock).not.toHaveBeenCalled()
  })
})

describe('RepositoryView centre view shortcut', () => {
  /**
   * `code` is sent rather than `key` because the handler matches `Backquote`.
   * user-event's key map has no printable name for the backtick, so `fireEvent`
   * is what can actually produce this chord in jsdom.
   */
  async function pressCentreViewKey(overrides: { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean } = {}) {
    await fireEvent.keyDown(window, { code: 'Backquote', ctrlKey: false, metaKey: false, altKey: false, ...overrides })
  }

  function renderView() {
    return render(RepositoryView, { props: { repository, onaction: vi.fn(), onopenfile: vi.fn() } })
  }

  it('toggles between commit history and working tree changes with Cmd+` and Ctrl+`', async () => {
    loadStatusMock.mockResolvedValue(cleanStatus)
    loadHistoryMock.mockResolvedValueOnce([{
      hash: '0123456789abcdef',
      shortHash: '0123456',
      parents: [],
      tags: [],
      subject: 'Test commit',
      body: null,
      authorName: 'Test',
      authorEmail: 'test@test.com',
      committedAt: '2026-09-26T00:00:00.000Z',
      refs: [],
    }])
    renderView()
    await screen.findByText('COMMIT HISTORY')

    await pressCentreViewKey({ metaKey: true })
    expect(await screen.findByRole('region', { name: 'Working tree changes' })).toBeInTheDocument()
    expect(screen.queryByText('COMMIT HISTORY')).not.toBeInTheDocument()

    await pressCentreViewKey({ metaKey: true })
    expect(await screen.findByText('COMMIT HISTORY')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Working tree changes' })).not.toBeInTheDocument()

    // The same chord on Ctrl serves Windows and Linux, which have no Cmd key.
    await pressCentreViewKey({ ctrlKey: true })
    expect(await screen.findByRole('region', { name: 'Working tree changes' })).toBeInTheDocument()
  })

  it('leaves Option/Alt+` to the console and ignores a bare backtick', async () => {
    loadStatusMock.mockResolvedValue(cleanStatus)
    const user = userEvent.setup()
    renderView()
    await screen.findByText('COMMIT HISTORY')

    await pressCentreViewKey({ altKey: true, metaKey: true })
    await user.keyboard('`')

    expect(screen.getByText('COMMIT HISTORY')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Working tree changes' })).not.toBeInTheDocument()
  })

  it('refreshes status when the shortcut opens the changes view, matching the button', async () => {
    loadStatusMock.mockResolvedValueOnce(cleanStatus).mockResolvedValueOnce(cleanStatus)
    renderView()
    await screen.findByText('COMMIT HISTORY')
    const callsAfterLoad = loadStatusMock.mock.calls.length

    await pressCentreViewKey({ metaKey: true })

    expect(await screen.findByRole('region', { name: 'Working tree changes' })).toBeInTheDocument()
    expect(loadStatusMock.mock.calls.length).toBe(callsAfterLoad + 1)
    expect(screen.getByText('0 changes')).toBeInTheDocument()
  })

  it('does not switch views underneath an open dialog', async () => {
    loadStatusMock.mockResolvedValue(stagedStatus)
    const user = userEvent.setup()
    renderView()

    await ensureChangesView()
    await user.click(screen.getByRole('button', { name: 'Stash' }))
    expect(await screen.findByRole('dialog', { name: 'Stash staged changes' })).toBeInTheDocument()

    // The changes view is already showing, so a switch here would be
    // observable: the dialog would sit over commit history instead.
    await pressCentreViewKey({ metaKey: true })

    expect(screen.getByRole('dialog', { name: 'Stash staged changes' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Working tree changes' })).toBeInTheDocument()
    expect(screen.queryByText('COMMIT HISTORY')).not.toBeInTheDocument()
  })

  it('advertises the shortcut on the toggle for assistive technology', async () => {
    renderView()
    // Dirty default opens changes, so the toggle's accessible name is "history".
    const toggle = await screen.findByRole('button', { name: 'history' })
    // Asserted against the shared helper rather than a literal: jsdom reports
    // an empty `navigator.platform`, so a hardcoded expectation would pin this
    // to whichever branch jsdom happens to take.
    const expected = describeCenterViewShortcut(navigator.platform)
    expect(toggle).toHaveAttribute('aria-keyshortcuts', expected.ariaKeyShortcuts)
    expect(toggle.getAttribute('title')).toContain(expected.label)
  })
})

describe('RepositoryView unpublished branch warning', () => {
  const localOnlyStatus: GitStatus = { ...cleanStatus, branch: 'feature/local-only', upstream: null }

  function renderView() {
    return render(RepositoryView, { props: { repository, onaction: vi.fn(), onopenfile: vi.fn() } })
  }

  it('outlines Push when the current branch is local only', async () => {
    syncStore.setStatus(localOnlyStatus)
    renderView()

    const pushButton = await screen.findByRole('button', { name: /↑ Push/ })
    expect(pushButton).toHaveClass('action-warning')
    expect(pushButton).toHaveAttribute('title', expect.stringContaining('feature/local-only'))
  })

  it('does not outline Push once the branch has an upstream', async () => {
    syncStore.setStatus({ ...localOnlyStatus, upstream: 'origin/feature/local-only' })
    renderView()

    const pushButton = await screen.findByRole('button', { name: /↑ Push/ })
    expect(pushButton).not.toHaveClass('action-warning')
    expect(pushButton).not.toHaveAttribute('title')
  })

  it('does not outline the other actions', async () => {
    syncStore.setStatus(localOnlyStatus)
    renderView()

    const fetchButton = await screen.findByRole('button', { name: /↻ Fetch/ })
    expect(fetchButton).not.toHaveClass('action-warning')
    expect(screen.getByRole('button', { name: /＋ Branch/ })).not.toHaveClass('action-warning')
  })

  it('updates the outline when the shared store reports a push', async () => {
    syncStore.setStatus({ ...localOnlyStatus, upstream: 'origin/feature/local-only' })
    renderView()
    const pushButton = await screen.findByRole('button', { name: /↑ Push/ })
    expect(pushButton).not.toHaveClass('action-warning')

    syncStore.setStatus(localOnlyStatus)
    await waitFor(() => expect(pushButton).toHaveClass('action-warning'))

    syncStore.setStatus({ ...localOnlyStatus, upstream: 'origin/feature/local-only' })
    await waitFor(() => expect(pushButton).not.toHaveClass('action-warning'))
  })

  it('keeps the running state usable while the push is in flight', async () => {
    syncStore.setStatus(localOnlyStatus)
    const onaction = vi.fn()
    render(RepositoryView, { props: { repository, onaction, onopenfile: vi.fn() } })

    const pushButton = await screen.findByRole('button', { name: /↑ Push/ })
    actionButtonStore.start(repository.id, 'push')
    await waitFor(() => expect(pushButton).toHaveClass('action-running'))

    // The rotating gradient owns the border while active; the warning class
    // stays for the next paint so the outline returns when the push settles.
    expect(pushButton).toHaveClass('action-warning')
  })

  it('does not claim "Up to date" for a branch that has never been pushed', async () => {
    // Regression guard for a false claim, not a missing feature. Git omits
    // `# branch.ab` when a branch has no upstream, so `ahead` and `behind`
    // both arrive as 0 by *absence*. The label used to read "✓ Up to date",
    // congratulating a sync that was never measured — while the same state
    // painted Push amber and told the user in Details that the branch was
    // local only. Verified against git 2.43:
    //
    //     # branch.oid 05d6141d…
    //     # branch.head feature/local-only     ← no branch.upstream, no branch.ab
    syncStore.setStatus(localOnlyStatus)
    renderView()

    const syncStatus = await screen.findByText('Local only')
    expect(syncStatus).toBeInTheDocument()
    expect(screen.queryByText(/Up to date/)).not.toBeInTheDocument()
  })

  it('reports real counts, and "Up to date" only, once the branch is published', async () => {
    // Guards the other direction: the label must not have been widened into a
    // blanket "never says up to date".
    syncStore.setStatus({ ...localOnlyStatus, upstream: 'origin/feature/local-only', ahead: 3 })
    renderView()

    expect(await screen.findByText('↑3 ahead')).toBeInTheDocument()

    syncStore.setStatus({ ...localOnlyStatus, upstream: 'origin/feature/local-only', ahead: 0, behind: 0 })
    expect(await screen.findByText('✓ Up to date')).toBeInTheDocument()
  })
})

describe('RepositoryView loader effect', () => {
  it('does not loop when the loader claims a request token', async () => {
    // Regression guard for the freeze that made the app wholly unresponsive.
    //
    // The loader effect calls `refresh()`, which calls `loadBranches`, which
    // claims a request token in `branchStore` *before* its first `await` -- so
    // that write ran inside the effect's synchronous body. When the request
    // counter was `$state`, the effect depended on its own write: it re-ran,
    // loaded again, wrote again, and Svelte aborted with
    // `effect_update_depth_exceeded` while the app churned hundreds of `git`
    // processes and stopped responding to input.
    //
    // The mock must therefore claim a token exactly as the real service does,
    // synchronously, before resolving.
    let calls = 0
    loadBranchesMock.mockReset().mockImplementation(async (repositoryId) => {
      calls++
      const token = branchStore.beginRequest(repositoryId)
      const loaded = [
        { name: 'main', ref: 'refs/heads/main', type: 'local' as const, head: 'a', isCurrent: true, upstream: null, ahead: 0, behind: 0 },
      ]
      if (branchStore.isCurrentRequest(repositoryId, token)) {
        branchStore.setBranches(repositoryId, loaded)
      }
      return loaded
    })

    render(RepositoryView, { props: { repository, onaction: vi.fn(), onopenfile: vi.fn() } })

    await waitFor(() => expect(loadBranchesMock).toHaveBeenCalled())
    // Give any cycle time to spin up. An unbounded loop keeps incrementing and
    // Svelte throws, so a bounded count is the assertion that matters.
    await new Promise((resolve) => setTimeout(resolve, 300))

    expect(calls).toBeLessThanOrEqual(2)
  })
})

describe('RepositoryView conflicted changes', () => {
  const conflictedStatus: GitStatus = {
    repositoryId: 'repo-1',
    branch: 'main',
    upstream: 'origin/main',
    ahead: 0,
    behind: 0,
    staged: [],
    unstaged: [{ kind: 'modified', path: 'src/app.ts', originalPath: null, staged: false }],
    untracked: [],
    conflicts: [{ kind: 'conflicted', path: 'src/dep.ts', originalPath: null, staged: false, conflict: 'both_modified' }],
    operationInProgress: 'Merge in progress',
  }

  it('lists a conflicted file, which it previously did not show at all', async () => {
    // Regression guard for the dead end: a merge that stopped on conflicts
    // listed no files anywhere, so the resolution UI in the Diff tab could not
    // be reached and Abandon was the only way out. A conflicted path appears
    // only on an `u` porcelain line, which routes to `status.conflicts` and not
    // to staged or unstaged.
    loadStatusMock.mockResolvedValue(conflictedStatus)
    render(RepositoryView, { props: { repository, onaction: vi.fn(), onopenfile: vi.fn() } })

    await ensureChangesView()

    expect(await screen.findByText('src/dep.ts')).toBeInTheDocument()
    // Marked as a conflict, not as a generic modification.
    expect(screen.getByRole('img', { name: 'Conflicted' })).toBeInTheDocument()
    // The badge is `C`. Git's own `UU` reads as a doubled `U` in a
    // one-character column beside the untracked `U`.
    const conflictRow = screen.getByRole('link', { name: /Resolve conflicts in src\/dep\.ts/ }).closest('.change-row')
    expect(conflictRow).toHaveTextContent('C')
  })

  it('opens the Diff tab from a conflicted row so it can be resolved', async () => {
    const onopenworkingtreefile = vi.fn()
    loadStatusMock.mockResolvedValue(conflictedStatus)
    render(RepositoryView, { props: { repository, onaction: vi.fn(), onopenfile: vi.fn(), onopenworkingtreefile } })

    await ensureChangesView()
    await userEvent.setup().click(await screen.findByRole('link', { name: /Resolve conflicts in src\/dep\.ts/ }))

    expect(onopenworkingtreefile).toHaveBeenCalledWith('src/dep.ts', false, false)
  })

  it('offers no stage control for a conflicted file', async () => {
    // `git add` on an unresolved path records a resolution rather than staging
    // content, so a checkbox would run a command whose result is not what the
    // control claims.
    loadStatusMock.mockResolvedValue(conflictedStatus)
    render(RepositoryView, { props: { repository, onaction: vi.fn(), onopenfile: vi.fn() } })

    await ensureChangesView()

    expect(await screen.findByText('src/dep.ts')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'Stage src/dep.ts' })).not.toBeInTheDocument()
    // The ordinary unstaged file still stages normally.
    expect(screen.getByRole('checkbox', { name: 'Stage src/app.ts' })).toBeInTheDocument()
  })

  it('excludes conflicted paths from stage-all', async () => {
    loadStatusMock.mockResolvedValue(conflictedStatus)
    render(RepositoryView, { props: { repository, onaction: vi.fn(), onopenfile: vi.fn() } })

    await ensureChangesView()
    await userEvent.setup().click(await screen.findByRole('checkbox', { name: 'Stage all unstaged changes' }))

    await waitFor(() => expect(runGitMock).toHaveBeenCalled())
    const stagedPaths = runGitMock.mock.calls.flatMap((call) => call[3] as string[])
    expect(stagedPaths).toContain('--')
    expect(stagedPaths).toContain('src/app.ts')
    expect(stagedPaths).not.toContain('src/dep.ts')
  })
})
