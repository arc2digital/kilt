import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/svelte'
import userEvent from '@testing-library/user-event'
import { waitFor } from '@testing-library/svelte'
import DetailsSidebar from './DetailsSidebar.svelte'
import type { Branch, GitCommandRecord, GitStatus, Repository } from '../types'
import { amendCommitMessage, applyStash, abortOperation, checkout, deleteBranch, deleteRemoteBranch, forgetRemoteBranch, dropStash, fetch as fetchRemote, loadThreeWay, resolveConflict, stageHunk, unstageHunk, loadAheadBehind, loadBaseBranch, loadBranches, loadStashes, loadStatus, loadGraph, merge, mergeAbort, runGit, switchBranch } from '../services/git'
import { syncStore } from '../stores/sync.svelte'
import { branchStore } from '../stores/branches.svelte'
import { commitMessageStore } from '../stores/commit-message.svelte'

vi.mock('../services/git', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/git')>()
  return { ...actual, amendCommitMessage: vi.fn(), checkout: vi.fn(), applyStash: vi.fn(), abortOperation: vi.fn(), stageHunk: vi.fn(), unstageHunk: vi.fn(), resolveConflict: vi.fn(), loadThreeWay: vi.fn(), dropStash: vi.fn(), fetch: vi.fn(), loadAheadBehind: vi.fn(), loadBaseBranch: vi.fn(), loadBranches: vi.fn(), loadStashes: vi.fn(), loadStatus: vi.fn(), loadGraph: vi.fn(), merge: vi.fn(), mergeAbort: vi.fn(), deleteBranch: vi.fn(), deleteRemoteBranch: vi.fn(), forgetRemoteBranch: vi.fn(), untrackBranch: vi.fn(), runGit: vi.fn(), switchBranch: vi.fn() }
})

const repository: Repository = {
  id: 'repo-1',
  path: '/tmp/repo-1',
  name: 'repo-1',
  group: null,
  host: null,
}

const commandRecord: GitCommandRecord = {
  id: 'cmd-1',
  operation: 'switch',
  repositoryId: repository.id,
  repositoryPath: repository.path,
  executable: '/usr/bin/git',
  args: ['switch', 'feature/ui'],
  startedAt: new Date().toISOString(),
  durationMs: 12,
}

/**
 * Stubs `loadBranches` so it publishes to `branchStore` the way the real
 * service does.
 *
 * The component reads branches from the store rather than holding a copy, so a
 * mock that only returns a value would leave the store empty and the component
 * would correctly render nothing. Publishing here keeps the test exercising the
 * real read path.
 */
function stubBranches(branches: Branch[]): void {
  vi.mocked(loadBranches).mockReset().mockImplementation(async (repositoryId) => {
    branchStore.setBranches(repositoryId, branches)
    return branches
  })
}

describe('DetailsSidebar', () => {
  beforeEach(() => {
    commitMessageStore.clear(repository.id, '0123456789abcdef')
    stubBranches([])
    vi.mocked(loadBaseBranch).mockReset().mockResolvedValue(null)
    vi.mocked(loadStatus).mockReset().mockResolvedValue({
      repositoryId: repository.id,
      branch: 'feature/live',
      upstream: 'origin/feature/live',
      ahead: 0,
      behind: 0,
      staged: [{ kind: 'modified', path: 'src/app.ts', originalPath: null, staged: true }],
      unstaged: [],
      untracked: [],
      conflicts: [],
      operationInProgress: null,
    })
    syncStore.setStatus({
      repositoryId: repository.id,
      branch: 'feature/live',
      upstream: 'origin/feature/live',
      ahead: 0,
      behind: 0,
      staged: [{ kind: 'modified', path: 'src/app.ts', originalPath: null, staged: true }],
      unstaged: [],
      untracked: [],
      conflicts: [],
      operationInProgress: null,
    })
    vi.mocked(runGit).mockReset().mockResolvedValue({
      state: 'ok', data: 'upstream\norigin', record: commandRecord,
    })
    vi.mocked(checkout).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
    vi.mocked(amendCommitMessage).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
    vi.mocked(switchBranch).mockReset()
    vi.mocked(loadStashes).mockReset().mockResolvedValue([])
    vi.mocked(applyStash).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
    vi.mocked(dropStash).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
  })

  it('shows the expanded commit message at the bottom of Details', () => {
    commitMessageStore.set(repository.id, '0123456789abcdef', 'Fix branch handling\n\nKeep the message body visible.')
    render(DetailsSidebar, { props: { repository } })

    const message = screen.getByRole('region', { name: 'Expanded commit message' })
    expect(message).toHaveTextContent('Fix branch handling')
    expect(message).toHaveTextContent('Keep the message body visible.')
    expect(message).toHaveTextContent('COMMIT MESSAGE · 0123456')
    expect(message.parentElement?.lastElementChild).toBe(message)
  })

  it('renders real working-tree, branch, remote, and host details and refreshes them', async () => {
    const user = userEvent.setup()
    render(DetailsSidebar, { props: { repository: { ...repository, host: { provider: 'github', host: 'github.com', ownerRepo: 'acme/repo', remoteUrl: 'git@github.com:acme/repo.git' } } } })

    expect(await screen.findByText('1 change')).toBeInTheDocument()
    expect(screen.getByText('feature/live')).toBeInTheDocument()
    expect(await screen.findByText('upstream, origin')).toBeInTheDocument()
    expect(screen.getByText('github')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Refresh repository details' }))
    await waitFor(() => expect(loadStatus).toHaveBeenCalledTimes(2))
  })

  it('shows the branch the current branch was branched off from', async () => {
    vi.mocked(loadBaseBranch).mockResolvedValue({
      name: 'main', ref: 'refs/heads/main', confidence: 'ancestor',
    })
    render(DetailsSidebar, { props: { repository } })

    expect(await screen.findByText('main')).toBeInTheDocument()
    expect(loadBaseBranch).toHaveBeenCalledWith('repo-1', '/tmp/repo-1')
  })

  it('marks a default-branch fallback so the row does not overstate the answer', async () => {
    vi.mocked(loadBaseBranch).mockResolvedValue({
      name: 'main', ref: 'refs/heads/main', confidence: 'defaultBranch',
    })
    render(DetailsSidebar, { props: { repository } })

    expect(await screen.findByText('main †')).toBeInTheDocument()
    expect(screen.getByText(/No branch in this repository’s history contains this branch/)).toBeInTheDocument()
  })

  it('shows an em dash when the current branch has no base', async () => {
    vi.mocked(loadBaseBranch).mockResolvedValue(null)
    render(DetailsSidebar, { props: { repository } })

    await screen.findByText('1 change')
    await waitFor(() =>
      expect(screen.getByText('Branched off').nextElementSibling).toHaveTextContent('—'),
    )
    expect(screen.queryByText(/No branch in this repository’s history/)).not.toBeInTheDocument()
  })

  it('keeps the rest of the panel usable when the base branch cannot be resolved', async () => {
    vi.mocked(loadBaseBranch).mockRejectedValue(new Error('fatal: not a git repository'))
    render(DetailsSidebar, { props: { repository } })

    // Status still renders, and the row falls back to the em dash rather than
    // reporting the whole repository as unreadable.
    expect(await screen.findByText('1 change')).toBeInTheDocument()
    expect(screen.getByText('feature/live')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByText('Branched off').nextElementSibling).toHaveTextContent('—'),
    )
    expect(screen.queryByText('Status unavailable')).not.toBeInTheDocument()
  })

  it('reacts to working-tree status updates published by the shared store', async () => {
    render(DetailsSidebar, { props: { repository } })

    expect(await screen.findByText('1 change')).toBeInTheDocument()
    expect(screen.getByText('feature/live')).toBeInTheDocument()

    syncStore.setStatus({
      repositoryId: repository.id,
      branch: 'feature/updated',
      upstream: null,
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      conflicts: [],
      operationInProgress: null,
    })

    expect(await screen.findByText('Clean')).toBeInTheDocument()
    // Scope to the Branch row: the unpublished-branch warning also names the
    // branch, so an unscoped text match is now ambiguous by design.
    expect(screen.getByText('Branch').nextElementSibling).toHaveTextContent('feature/updated')
  })

  it('loads branches and switches to a selected local branch', async () => {
    const user = userEvent.setup()
    const main = {
      name: 'main', ref: 'refs/heads/main', type: 'local' as const, head: 'abc123',
      isCurrent: true, upstream: 'origin/main', ahead: 0, behind: 0,
    }
    const feature = {
      name: 'feature/ui', ref: 'refs/heads/feature/ui', type: 'local' as const, head: 'def456',
      isCurrent: false, upstream: null, ahead: 0, behind: 0,
    }
    let switched = false
    vi.mocked(loadBranches).mockImplementation(async (repositoryId) => {
      const loaded = switched
        ? [{ ...main, isCurrent: false }, { ...feature, isCurrent: true }]
        : [main, feature]
      branchStore.setBranches(repositoryId, loaded)
      return loaded
    })
    vi.mocked(switchBranch).mockImplementation(async () => {
      switched = true
      return { state: 'ok', data: 'Switched', record: commandRecord }
    })

    const { rerender } = render(DetailsSidebar, { props: { repository, activeTab: 'Details', ontabchange: () => {} } })
    await waitFor(() => expect(loadBranches).toHaveBeenCalledTimes(1))
    await user.click(screen.getByRole('tab', { name: /Branches/ }))
    await rerender({ repository, activeTab: 'Branches', ontabchange: () => {} })

    const featureButton = await screen.findByRole('button', { name: /feature\/ui/ })
    expect(screen.getByRole('button', { name: /main/ })).toBeDisabled()
    await user.click(featureButton)

    await waitFor(() => expect(switchBranch).toHaveBeenCalledWith('repo-1', '/tmp/repo-1', 'feature/ui'))
    await waitFor(() => expect(screen.getByRole('button', { name: /feature\/ui/ })).toBeDisabled())
    expect(loadBranches).toHaveBeenCalledTimes(3)
    // The base branch is relative to HEAD, so switching must re-resolve it.
    expect(loadBaseBranch).toHaveBeenCalledTimes(3)
  })

  it('re-resolves the base branch after switching branches', async () => {
    const user = userEvent.setup()
    const main = {
      name: 'main', ref: 'refs/heads/main', type: 'local' as const, head: 'abc123',
      isCurrent: true, upstream: 'origin/main', ahead: 0, behind: 0,
    }
    const feature = {
      name: 'feature/ui', ref: 'refs/heads/feature/ui', type: 'local' as const, head: 'def456',
      isCurrent: false, upstream: null, ahead: 0, behind: 0,
    }
    let switched = false
    vi.mocked(loadBranches).mockImplementation(async (repositoryId) => {
      const loaded = switched
        ? [{ ...main, isCurrent: false }, { ...feature, isCurrent: true }]
        : [main, feature]
      branchStore.setBranches(repositoryId, loaded)
      return loaded
    })
    // Before switching, the base is `main`; afterwards, the base of
    // `feature/ui` is the branch it stacked onto.
    vi.mocked(loadBaseBranch).mockImplementation(async () => switched
      ? { name: 'develop', ref: 'refs/heads/develop', confidence: 'ancestor' }
      : { name: 'main', ref: 'refs/heads/main', confidence: 'ancestor' })
    vi.mocked(switchBranch).mockImplementation(async () => {
      switched = true
      return { state: 'ok', data: 'Switched', record: commandRecord }
    })

    const { rerender } = render(DetailsSidebar, { props: { repository, activeTab: 'Branches', ontabchange: () => {} } })
    await waitFor(() => expect(loadBaseBranch).toHaveBeenCalledTimes(1))
    await rerender({ repository, activeTab: 'Branches', ontabchange: () => {} })

    // Capture the count before the click so the post-switch refresh is a
    // strictly larger number regardless of how many renders the click causes.
    const callsBeforeSwitch = vi.mocked(loadBaseBranch).mock.calls.length
    const featureButton = await screen.findByRole('button', { name: /feature\/ui/ })
    await user.click(featureButton)

    // The switch triggers a fresh status/details refresh, which re-resolves
    // the base branch against the new HEAD.
    await waitFor(() =>
      expect(vi.mocked(loadBaseBranch).mock.calls.length).toBeGreaterThan(callsBeforeSwitch),
    )
  })

  it('notifies the owner so the centre panel refreshes after a branch switch', async () => {
    // Regression guard for the split mechanism: switching from the Branches tab
    // used to refresh only this panel, so the centre panel kept listing the
    // previous branch's commits while this panel already showed the new branch.
    // The centre panel's own Switch flow refreshed it directly, which is why
    // that path looked correct and hid the bug.
    const user = userEvent.setup()
    stubBranches([
      { name: 'main', ref: 'refs/heads/main', type: 'local', head: 'abc1234', isCurrent: true, upstream: null, ahead: 0, behind: 0 },
      { name: 'feature/ui', ref: 'refs/heads/feature/ui', type: 'local', head: 'def4567', isCurrent: false, upstream: null, ahead: 0, behind: 0 },
    ])
    vi.mocked(switchBranch).mockResolvedValue({ state: 'ok', data: 'Switched', record: commandRecord })
    const onheadchanged = vi.fn()
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches', onheadchanged } })

    await user.click(await screen.findByRole('button', { name: /feature\/ui/ }))

    await waitFor(() => expect(onheadchanged).toHaveBeenCalledTimes(1))
  })

  it('does not notify the owner when the branch switch fails', async () => {
    const user = userEvent.setup()
    stubBranches([
      { name: 'main', ref: 'refs/heads/main', type: 'local', head: 'abc1234', isCurrent: true, upstream: null, ahead: 0, behind: 0 },
      { name: 'feature/ui', ref: 'refs/heads/feature/ui', type: 'local', head: 'def4567', isCurrent: false, upstream: null, ahead: 0, behind: 0 },
    ])
    vi.mocked(switchBranch).mockResolvedValue({
      state: 'error',
      error: { kind: 'git-failed', message: 'Switch failed', detail: 'fatal: not something we can merge', hint: null },
      record: null,
    })
    const onheadchanged = vi.fn()
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches', onheadchanged } })

    await user.click(await screen.findByRole('button', { name: /feature\/ui/ }))

    await waitFor(() => expect(switchBranch).toHaveBeenCalled())
    // HEAD did not move, so telling the owner to re-read would be a wasted
    // refresh of every other reader.
    expect(onheadchanged).not.toHaveBeenCalled()
  })

  it('collapses and expands without treating the controls as active tabs', async () => {
    const user = userEvent.setup()
    const oncollapse = vi.fn()
    const { rerender } = render(DetailsSidebar, { props: { repository, oncollapse } })

    const collapseButton = screen.getByRole('button', { name: 'Collapse details sidebar' })
    expect(collapseButton).not.toHaveClass('active')
    expect(collapseButton).not.toHaveAttribute('aria-selected')
    await user.click(collapseButton)
    expect(oncollapse).toHaveBeenCalledTimes(1)

    await rerender({ repository, collapsed: true, oncollapse })
    const expandButton = screen.getByRole('button', { name: 'Expand details sidebar' })
    expect(expandButton).not.toHaveClass('active')
    expect(expandButton).not.toHaveAttribute('aria-selected')
    expect(screen.queryByRole('tab')).not.toBeInTheDocument()
    await user.click(expandButton)
    expect(oncollapse).toHaveBeenCalledTimes(2)
  })

  it('reports and renders the selected non-transient tab', async () => {
    const user = userEvent.setup()
    const ontabchange = vi.fn()
    const { rerender } = render(DetailsSidebar, { props: { repository, ontabchange } })
    await user.click(screen.getByRole('tab', { name: /Branches/ }))
    expect(ontabchange).toHaveBeenCalledWith('Branches')

    await rerender({ repository, activeTab: 'Branches', ontabchange })
    expect(screen.getByRole('tab', { name: /Branches/ })).toHaveAttribute('aria-selected', 'true')
  })

  it('replaces Details with a Diff tab and returns to Details when closed', async () => {
    const user = userEvent.setup()
    const onclosediff = vi.fn()
    const diff = {
      commitHash: 'abc123456789',
      filePath: 'src/App.svelte',
      content: 'diff --git a/src/App.svelte b/src/App.svelte\n@@ -1 +1 @@\n-added line\n+added line\n',
      loading: false,
      error: null,
    }
    const { rerender } = render(DetailsSidebar, { props: { repository, diff, onclosediff } })

    expect(screen.getByRole('tab', { name: /Diff/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tab', { name: /Details/ })).not.toBeInTheDocument()
    expect(screen.getByRole('tabpanel', { name: 'Commit file diff' })).toHaveTextContent('src/App.svelte')
    expect(screen.getByRole('tabpanel', { name: 'Commit file diff' }).textContent).toContain('added line')

    await user.click(screen.getByRole('button', { name: 'Close diff tab' }))
    expect(onclosediff).toHaveBeenCalledTimes(1)

    await rerender({ repository, diff: null, onclosediff })
    expect(screen.getByRole('tab', { name: /Details/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tab', { name: /Diff/ })).not.toBeInTheDocument()
    expect(screen.getByRole('tabpanel', { name: 'Details' })).toBeInTheDocument()
  })

  it('shows source lines with old and new line numbers in visual mode', () => {
    const diff = {
      commitHash: 'abc123456789',
      filePath: 'src/App.svelte',
      content: 'diff --git a/src/App.svelte b/src/App.svelte\n@@ -35 +35 @@\n-old text\n+new text\n',
      kind: 'text' as const,
      images: null,
      loading: false,
      error: null,
    }

    render(DetailsSidebar, { props: { repository, diff, diffStyle: 'visual' } })

    const visualDiff = screen.getByRole('tabpanel', { name: 'Commit file diff' })
    expect(visualDiff).toHaveTextContent('OLD')
    expect(visualDiff).toHaveTextContent('NEW')
    expect(visualDiff).toHaveTextContent('old text')
    expect(visualDiff).toHaveTextContent('new text')
    expect(visualDiff).not.toHaveTextContent('@@ -35 +35 @@')
  })

  it('renders old and new image panes for an image Diff', () => {
    const diff = {
      commitHash: 'WORKTREE',
      filePath: 'logo.png',
      source: 'working-tree' as const,
      content: '',
      kind: 'image' as const,
      images: {
        old: { base64: 'b2xk', mime: 'image/png' },
        new: { base64: 'bmV3', mime: 'image/png' },
        oldTruncated: false,
        newTruncated: false,
      },
      loading: false,
      error: null,
    }

    render(DetailsSidebar, { props: { repository, diff, diffStyle: 'visual' } })

    const panel = screen.getByRole('tabpanel', { name: 'Commit file diff' })
    expect(panel).toHaveTextContent('logo.png')
    expect(screen.getByRole('img', { name: 'Previous version' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Current version' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Visual diff')).not.toBeInTheDocument()
  })

  it('labels an added image without an old preview', () => {
    const diff = {
      commitHash: 'WORKTREE',
      filePath: 'new.png',
      source: 'working-tree' as const,
      untracked: true,
      content: '',
      kind: 'image' as const,
      images: {
        old: null,
        new: { base64: 'bmV3', mime: 'image/png' },
        oldTruncated: false,
        newTruncated: false,
      },
      loading: false,
      error: null,
    }

    render(DetailsSidebar, { props: { repository, diff } })

    expect(screen.getByText('Added')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Current version' })).toBeInTheDocument()
  })

  describe('per-hunk staging', () => {
    const TWO_HUNK_DIFF = [
      'diff --git a/src/App.svelte b/src/App.svelte',
      '--- a/src/App.svelte',
      '+++ b/src/App.svelte',
      '@@ -10,3 +10,3 @@',
      ' keep',
      '-old one',
      '+new one',
      '@@ -40,3 +40,3 @@',
      ' keep two',
      '-old two',
      '+new two',
    ].join('\n')

    const conflictedDiff = [
      'diff --cc src/App.svelte',
      '--- a/src/App.svelte',
      '+++ b/src/App.svelte',
      '@@@ -1,3 -1,3 +1,7 @@@',
      '  one',
      '++<<<<<<< HEAD',
      ' +OURS',
      '++=======',
      '+ THEIRS',
      '++>>>>>>> feature',
      '  three',
    ].join('\n')

    function renderWorkingTreeDiff(content: string, extra: Record<string, unknown> = {}) {
      return render(DetailsSidebar, {
        props: {
          repository,
          diffStyle: 'visual' as const,
          diff: {
            commitHash: 'abc123456789',
            filePath: 'src/App.svelte',
            source: 'working-tree' as const,
            content,
            loading: false,
            error: null,
            ...extra,
          },
        },
      })
    }

    /** Sets the shared status store, which the Diff panel reads the in-progress
     * operation from. The Diff tab is a controlled prop, so the tab is selected
     * by the parent in production. */
    function setStatus(operationInProgress: string | null): void {
      const status: GitStatus = {
        repositoryId: repository.id,
        branch: 'main',
        upstream: 'origin/main',
        ahead: 0,
        behind: 0,
        staged: [],
        unstaged: [],
        untracked: [],
        conflicts: [],
        operationInProgress,
      }
      syncStore.setStatus(status)
      vi.mocked(loadStatus).mockResolvedValue(status)
    }

    beforeEach(() => {
      vi.mocked(stageHunk).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
      vi.mocked(unstageHunk).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
    })

    it('offers one stage control per hunk', async () => {
      renderWorkingTreeDiff(TWO_HUNK_DIFF)

      expect(await screen.findByText('Hunk 1')).toBeInTheDocument()
      expect(screen.getByText('Hunk 2')).toBeInTheDocument()
      expect(screen.getAllByRole('button', { name: /Stage hunk/ })).toHaveLength(2)
    })

    it('applies a patch built from that hunk alone', async () => {
      // Per-hunk staging is only per-hunk if the patch contains one hunk's
      // lines; a whole-file patch would stage everything.
      renderWorkingTreeDiff(TWO_HUNK_DIFF)
      await userEvent.setup().click((await screen.findAllByRole('button', { name: /Stage hunk/ }))[0])

      expect(stageHunk).toHaveBeenCalledTimes(1)
      const [repoId, repoPath, patch] = vi.mocked(stageHunk).mock.calls[0]
      expect(repoId).toBe(repository.id)
      expect(repoPath).toBe(repository.path)
      expect(patch).toContain('-old one')
      expect(patch).toContain('+new one')
      // The other hunk must not be in this patch.
      expect(patch).not.toContain('old two')
    })

    it('unstages instead of staging when viewing a staged diff', async () => {
      // The staged diff is `git diff --cached`, so the same control reverses it.
      renderWorkingTreeDiff(TWO_HUNK_DIFF, { staged: true })

      const buttons = await screen.findAllByRole('button', { name: /Unstage hunk/ })
      expect(buttons).toHaveLength(2)
      await userEvent.setup().click(buttons[0])

      expect(unstageHunk).toHaveBeenCalledTimes(1)
      expect(stageHunk).not.toHaveBeenCalled()
    })

    it('offers no staging on a commit diff, which is immutable', async () => {
      render(DetailsSidebar, {
        props: {
          repository,
          diffStyle: 'visual' as const,
          diff: {
            commitHash: 'abc123456789',
            filePath: 'src/App.svelte',
            source: 'commit' as const,
            content: TWO_HUNK_DIFF,
            loading: false,
            error: null,
          },
        },
      })

      expect(screen.queryByRole('button', { name: /Stage hunk/ })).not.toBeInTheDocument()
    })

    it('offers no staging for an untracked file, which has no base to diff', async () => {
      renderWorkingTreeDiff(TWO_HUNK_DIFF, { untracked: true })
      expect(screen.queryByRole('button', { name: /Stage hunk/ })).not.toBeInTheDocument()
    })

    it('shows both sides of a conflict instead of dropping the file', async () => {
      // A conflicted file renders as a combined diff; before the parser fix it
      // produced an empty diff because the `@@@` header matched nothing.
      renderWorkingTreeDiff(conflictedDiff)

      const panel = screen.getByRole('tabpanel', { name: 'Commit file diff' })
      expect(panel).toHaveTextContent('<<<<<<< HEAD')
      expect(panel).toHaveTextContent('OURS')
      expect(panel).toHaveTextContent('=======')
      expect(panel).toHaveTextContent('THEIRS')
      expect(panel).toHaveTextContent('>>>>>>> feature')
      expect(screen.getByText(/unresolved conflicts/)).toBeInTheDocument()
    })

    it('offers no staging while a file is conflicted', async () => {
      // Hunks in a conflicted file are not yet a resolvable change.
      renderWorkingTreeDiff(conflictedDiff)
      expect(screen.queryByRole('button', { name: /Stage hunk/ })).not.toBeInTheDocument()
    })

    it('keeps the diff visible and shows why a rejected hunk failed', async () => {
      vi.mocked(stageHunk).mockResolvedValue({
        state: 'error',
        error: { kind: 'git-failed', message: 'failed', detail: 'error: patch does not apply', hint: null },
        record: commandRecord,
      })
      renderWorkingTreeDiff(TWO_HUNK_DIFF)
      await userEvent.setup().click((await screen.findAllByRole('button', { name: /Stage hunk/ }))[0])

      expect(await screen.findByRole('alert')).toHaveTextContent('patch does not apply')
      // The diff must stay on screen so the failure is read where the action
      // was taken, not only in the console.
      expect(screen.getByRole('tabpanel', { name: 'Commit file diff' })).toBeInTheDocument()
    })

    describe('conflict resolution', () => {
      beforeEach(() => {
        vi.mocked(resolveConflict).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
      })

      it('offers accept ours, theirs, and both on a conflicted file', async () => {
        renderWorkingTreeDiff(conflictedDiff)

        expect(await screen.findByRole('button', { name: 'Accept HEAD' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Accept incoming' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Accept both' })).toBeInTheDocument()
      })

      it('resolves the file the diff is showing', async () => {
        renderWorkingTreeDiff(conflictedDiff)
        await userEvent.setup().click(await screen.findByRole('button', { name: 'Accept HEAD' }))

        expect(resolveConflict).toHaveBeenCalledWith(
          repository.id,
          repository.path,
          'src/App.svelte',
          'ours',
          undefined,
        )
      })

      it('builds both-sides content with the markers removed when accepting both', async () => {
        renderWorkingTreeDiff(conflictedDiff)
        await userEvent.setup().click(await screen.findByRole('button', { name: 'Accept both' }))

        const [, , , action, content] = vi.mocked(resolveConflict).mock.calls[0]
        expect(action).toBe('both')
        // Both sides survive, in order, and no marker line is carried through.
        expect(content).toBe('one\nOURS\nTHEIRS\nthree')
      })

      it('keeps the diff visible and shows why a resolution failed', async () => {
        vi.mocked(resolveConflict).mockResolvedValue({
          state: 'error',
          error: { kind: 'git-failed', message: 'failed', detail: 'error: path is not unmerged', hint: null },
          record: commandRecord,
        })
        renderWorkingTreeDiff(conflictedDiff)
        await userEvent.setup().click(await screen.findByRole('button', { name: 'Accept HEAD' }))

        expect(await screen.findByText(/path is not unmerged/)).toBeInTheDocument()
        expect(screen.getByRole('tabpanel', { name: 'Commit file diff' })).toBeInTheDocument()
      })

      it('withholds accept-HEAD and accept-incoming during a rebase', async () => {
        // During a rebase ours is the branch being rebased onto and theirs is
        // the commit being replayed — the opposite of a merge. Offering the
        // buttons would resolve conflicts backwards.
        setStatus('Rebase in progress')
        renderWorkingTreeDiff(conflictedDiff)

        expect(await screen.findByText(/HEAD and the incoming commit trade places/)).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Accept HEAD' })).not.toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Accept incoming' })).not.toBeInTheDocument()
        // Marking a hand-edited file resolved needs no side, so it stays.
        expect(screen.getByRole('button', { name: 'Mark resolved' })).toBeInTheDocument()
      })

      it('offers the side buttons during a merge, where ours and theirs are unambiguous', async () => {
        setStatus('Merge in progress')
        renderWorkingTreeDiff(conflictedDiff)

        expect(await screen.findByRole('button', { name: 'Accept HEAD' })).toBeInTheDocument()
        expect(screen.queryByText(/are swapped/)).not.toBeInTheDocument()
      })

      describe('three-way view', () => {
        beforeEach(() => {
          vi.mocked(loadThreeWay).mockReset().mockResolvedValue({
            base: 'one\ntwo\nthree\n',
            ours: 'one\ntwo-main\nthree\n',
            theirs: 'one\ntwo-feature\nthree\n',
          })
        })

        it('loads the stages only when asked, not on open', async () => {
          // Three extra Git reads must not be paid for just to open a diff.
          renderWorkingTreeDiff(conflictedDiff)
          await screen.findByRole('button', { name: 'Compare three ways' })

          expect(loadThreeWay).not.toHaveBeenCalled()
        })

        it('shows base, ours, and theirs when toggled on', async () => {
          renderWorkingTreeDiff(conflictedDiff)
          await userEvent.setup().click(await screen.findByRole('button', { name: 'Compare three ways' }))

          expect(loadThreeWay).toHaveBeenCalledWith(repository.id, repository.path, 'src/App.svelte')
          const compare = await screen.findByLabelText('Three-way comparison')
          expect(compare).toHaveTextContent('Base')
          expect(compare).toHaveTextContent('HEAD (current branch)')
          expect(compare).toHaveTextContent('Incoming (merged in)')
          expect(compare).toHaveTextContent('two-main')
          expect(compare).toHaveTextContent('two-feature')
        })

        it('labels the sides for a rebase, where ours and theirs are swapped', async () => {
          // The field names still hold Git's data; only the labels change, so a
          // rebase cannot be read with merge semantics.
          setStatus('Rebase in progress')
          renderWorkingTreeDiff(conflictedDiff)
          await userEvent.setup().click(await screen.findByRole('button', { name: 'Compare three ways' }))

          const compare = await screen.findByLabelText('Three-way comparison')
          expect(compare).toHaveTextContent('Rebased onto')
          expect(compare).toHaveTextContent('Replayed commit')
          expect(compare).not.toHaveTextContent('HEAD (current branch)')
        })

        it('says a stage is absent rather than showing an empty pane', async () => {
          // An add/add conflict has no ancestor.
          vi.mocked(loadThreeWay).mockResolvedValue({ base: null, ours: 'a\n', theirs: 'b\n' })
          renderWorkingTreeDiff(conflictedDiff)
          await userEvent.setup().click(await screen.findByRole('button', { name: 'Compare three ways' }))

          const compare = await screen.findByLabelText('Three-way comparison')
          expect(compare).toHaveTextContent('no common ancestor')
        })

        it('opens by default when the preference is three-way', async () => {
          // The persisted preference decides the initial presentation, so a
          // user who chose it does not re-open it per conflict.
          render(DetailsSidebar, {
            props: {
              repository,
              diffStyle: 'visual' as const,
              conflictStyle: 'three-way' as const,
              diff: {
                commitHash: 'abc123456789',
                filePath: 'src/App.svelte',
                source: 'working-tree' as const,
                content: conflictedDiff,
                loading: false,
                error: null,
              },
            },
          })

          expect(await screen.findByLabelText('Three-way comparison')).toBeInTheDocument()
        })

        it('stays inline by default', async () => {
          renderWorkingTreeDiff(conflictedDiff)

          await screen.findByRole('button', { name: 'Compare three ways' })
          expect(screen.queryByLabelText('Three-way comparison')).not.toBeInTheDocument()
        })
      })
    })
  })
})

describe('DetailsSidebar branch actions menu', () => {
  const branches = [
    { name: 'main', ref: 'refs/heads/main', type: 'local' as const, head: 'aaa', isCurrent: true, upstream: 'origin/main', ahead: 0, behind: 0 },
    { name: 'feature/x', ref: 'refs/heads/feature/x', type: 'local' as const, head: 'bbb', isCurrent: false, upstream: null, ahead: 0, behind: 0 },
  ]

  function setStatus(overrides: Partial<GitStatus> = {}): void {
    const status: GitStatus = {
      repositoryId: repository.id,
      branch: 'main',
      upstream: 'origin/main',
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      conflicts: [],
      operationInProgress: null,
      ...overrides,
    }
    syncStore.setStatus(status)
    vi.mocked(loadStatus).mockResolvedValue(status)
  }

  beforeEach(() => {
    commitMessageStore.clear(repository.id, '0123456789abcdef')
    stubBranches(branches)
    vi.mocked(loadBaseBranch).mockReset().mockResolvedValue(null)
    vi.mocked(runGit).mockReset().mockResolvedValue({ state: 'ok', data: 'origin', record: commandRecord })
    vi.mocked(loadAheadBehind).mockReset().mockResolvedValue({ ahead: 3, behind: 1, relation: 'diverged', isFastForward: false })
    vi.mocked(merge).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
    vi.mocked(mergeAbort).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
    vi.mocked(abortOperation).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
    setStatus()
  })

  function renderBranches() {
    return render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })
  }

  /**
   * Opens the branch actions menu the way a user does: a right click.
   *
   * `userEvent.click(el, { button: 'right' })` does NOT dispatch a
   * `contextmenu` event under jsdom, so it silently does nothing; a
   * `[MouseRight]` pointer press does.
   */
  async function openBranchMenu(user: ReturnType<typeof userEvent.setup>) {
    await user.pointer({
      keys: '[MouseRight]',
      target: await screen.findByRole('button', { name: /feature\/x/ }),
    })
  }

  it('opens a menu naming both sides of the merge', async () => {
    // Direction must be explicit in the label: source = the row under the
    // pointer, destination = the checked-out branch.
    renderBranches()
    const user = userEvent.setup()
    await openBranchMenu(user)

    const menu = await screen.findByRole('menu')
    expect(menu).toHaveTextContent('Merge feature/x into main')
    expect(within(menu).getByRole('menuitem', { name: /Merge feature\/x into main/ })).toBeEnabled()
  })

  it('offers rebase as a disabled item', async () => {
    // Deferred: ours/theirs are inverted during a rebase, so a shared
    // resolution UI would resolve conflicts backwards.
    renderBranches()
    const user = userEvent.setup()
    await openBranchMenu(user)

    const menu = await screen.findByRole('menu')
    const rebaseItem = within(menu).getByRole('menuitem', { name: /Rebase main onto feature\/x/ })
    expect(rebaseItem).toBeDisabled()
  })

  it('gives each menu item a distinct icon', async () => {
    // The two items are distinguished by glyph as well as by label, so they can
    // be told apart at a glance without reading the branch names. Asserted as
    // "all distinct" rather than a fixed count, so adding an item does not
    // fail this test for the wrong reason.
    renderBranches()
    const user = userEvent.setup()
    await openBranchMenu(user)

    const menu = await screen.findByRole('menu')
    const icons = within(menu)
      .getAllByRole('menuitem')
      .map((item) => item.querySelector('.branch-action-icon')?.textContent?.trim())
      .filter(Boolean)

    expect(icons.length).toBeGreaterThanOrEqual(3)
    expect(new Set(icons).size).toBe(icons.length)
  })

  it('closes when clicking away from the menu', async () => {
    renderBranches()
    const user = userEvent.setup()
    await openBranchMenu(user)
    await screen.findByRole('menu')

    await user.click(document.body)

    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
  })

  it('stays open when clicking inside the menu', async () => {
    // The container stops propagation, so a click that lands on the menu (or
    // its padding) must not be mistaken for a click-away.
    renderBranches()
    const user = userEvent.setup()
    await openBranchMenu(user)
    const menu = await screen.findByRole('menu')

    await user.click(menu)

    expect(screen.getByRole('menu')).toBeInTheDocument()
  })

  it('does not open a menu for the current branch', async () => {
    renderBranches()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /main/ }))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('confirms the merge with counts from the target query', async () => {
    renderBranches()
    const user = userEvent.setup()
    await openBranchMenu(user)
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /Merge feature\/x into main/ }))

    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('Merge into main?')
    // The counts come from the ahead/behind-versus-target query, which must
    // not reuse the remote-tracking Branch.ahead/behind.
    expect(loadAheadBehind).toHaveBeenCalledWith(repository.id, repository.path, 'feature/x')
    await waitFor(() => {
      expect(dialog).toHaveTextContent('Brings 3 commits from feature/x')
      expect(dialog).toHaveTextContent('keeps 1 commit only on main')
    })
  })

  it('reports a fast-forward instead of promising a merge commit', async () => {
    vi.mocked(loadAheadBehind).mockResolvedValue({ ahead: 2, behind: 0, relation: 'descendant', isFastForward: true })
    renderBranches()
    const user = userEvent.setup()
    await openBranchMenu(user)
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /Merge/ }))

    const dialog = await screen.findByRole('alertdialog')
    await waitFor(() => {
      expect(dialog).toHaveTextContent('2 commits will be fast-forwarded')
    })
  })

  it('says a branch that is already contained changes nothing', async () => {
    vi.mocked(loadAheadBehind).mockResolvedValue({ ahead: 0, behind: 4, relation: 'ancestor', isFastForward: false })
    renderBranches()
    const user = userEvent.setup()
    await openBranchMenu(user)
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /Merge/ }))

    const dialog = await screen.findByRole('alertdialog')
    await waitFor(() => {
      expect(dialog).toHaveTextContent('already contains this branch')
    })
  })

  it('still merges when the counts cannot be read', async () => {
    // An unborn HEAD or shallow repository makes the query unresolvable; that
    // must degrade to "unknown", never block the action.
    vi.mocked(loadAheadBehind).mockResolvedValue(null)
    renderBranches()
    const user = userEvent.setup()
    await openBranchMenu(user)
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /Merge/ }))

    const dialog = await screen.findByRole('alertdialog')
    await waitFor(() => {
      expect(dialog).toHaveTextContent('Commit counts could not be read')
    })
    await user.click(within(dialog).getByRole('button', { name: /Merge branch/ }))
    expect(merge).toHaveBeenCalledWith(repository.id, repository.path, 'feature/x')
  })

  it('keeps the dialog open and shows why a conflicting merge failed', async () => {
    // A conflicting merge is an expected outcome, not a transport failure.
    vi.mocked(merge).mockResolvedValue({ state: 'error', error: { kind: 'git-failed', message: 'Merge failed', detail: 'Automatic merge failed', hint: null }, record: commandRecord })
    renderBranches()
    const user = userEvent.setup()
    await openBranchMenu(user)
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /Merge/ }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: /Merge branch/ }))

    await waitFor(() => {
      expect(screen.getByRole('alertdialog')).toHaveTextContent('Automatic merge failed')
    })
    // Still open, so the failure is visible in context and the user can back out.
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })

  it('closes only the topmost layer on Escape', async () => {
    // Escape must dismiss one layer at a time. Choosing a menu item already
    // closes the menu, so the meaningful guard is that Escape over the
    // confirmation does not also fall through to the tab-switching fallback
    // beneath it — without the early returns, one Escape closes everything.
    renderBranches()
    const user = userEvent.setup()
    await openBranchMenu(user)
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /Merge/ }))
    await screen.findByRole('alertdialog')

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    // The branch list is still the active tab; Escape did not cascade.
    expect(screen.getByRole('tab', { name: /Branches/ })).toHaveAttribute('aria-selected', 'true')
  })

  it('closes the branch menu on Escape without merging', async () => {
    renderBranches()
    const user = userEvent.setup()
    await openBranchMenu(user)
    await screen.findByRole('menu')

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
    expect(merge).not.toHaveBeenCalled()
  })
})

describe('DetailsSidebar in-progress operation', () => {
  beforeEach(() => {
    commitMessageStore.clear(repository.id, '0123456789abcdef')
    stubBranches([])
    vi.mocked(loadBaseBranch).mockReset().mockResolvedValue(null)
    vi.mocked(runGit).mockReset().mockResolvedValue({ state: 'ok', data: 'origin', record: commandRecord })
    vi.mocked(mergeAbort).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
    vi.mocked(abortOperation).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
  })

  function setStatus(operationInProgress: string | null, conflicts: GitStatus['conflicts'] = []): void {
    const status: GitStatus = {
      repositoryId: repository.id,
      branch: 'main',
      upstream: 'origin/main',
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      conflicts,
      operationInProgress,
    }
    syncStore.setStatus(status)
    vi.mocked(loadStatus).mockResolvedValue(status)
  }

  it('surfaces a conflicted merge and offers the matching abort', async () => {
    // `operationInProgress` was permanently `None`, so a conflicted merge
    // could be neither described nor escaped.
    setStatus('Merge in progress', [
      { kind: 'conflicted', path: 'conflict.txt', originalPath: null, staged: false, conflict: 'both_modified' },
    ])
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })

    expect(await screen.findByText('Merge in progress')).toBeInTheDocument()
    expect(screen.getByText(/1 conflicted file/)).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: /Abandon/ }))
    expect(mergeAbort).toHaveBeenCalledWith(repository.id, repository.path)
  })

  it('uses rebase --abort for a paused rebase rather than merge --abort', async () => {
    // Each operation has its own --abort; the wrong one fails.
    setStatus('Rebase in progress')
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })

    await userEvent.setup().click(await screen.findByRole('button', { name: /Abandon/ }))
    expect(abortOperation).toHaveBeenCalledWith(repository.id, repository.path, 'rebase')
    expect(mergeAbort).not.toHaveBeenCalled()
  })

  it('treats an interactive rebase as a rebase for abort purposes', async () => {
    setStatus('Interactive rebase in progress')
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })

    await userEvent.setup().click(await screen.findByRole('button', { name: /Abandon/ }))
    expect(abortOperation).toHaveBeenCalledWith(repository.id, repository.path, 'rebase')
  })

  it('offers no way to complete a merge that still has conflicts', async () => {
    setStatus('Merge in progress', [
      { kind: 'conflicted', path: 'conflict.txt', originalPath: null, staged: false, conflict: 'both_modified' },
    ])
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })

    await screen.findByText('Merge in progress')
    // Committing mid-conflict would record a resolution the user never made.
    expect(screen.queryByRole('button', { name: /Commit merge/ })).not.toBeInTheDocument()
  })

  it('offers to commit a merge once every conflict is resolved', async () => {
    // The dead end this fixes: accepting HEAD leaves the file identical to HEAD,
    // so it appears in neither change column and the list reads as empty. The
    // merge was still open, and Abandon was the only action offered -- which
    // discards the merge rather than finishing it.
    setStatus('Merge in progress')
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })

    expect(await screen.findByText(/All conflicts are resolved/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Commit merge/ })).toBeInTheDocument()
  })

  it('completes the merge with the message Git already prepared', async () => {
    // `--no-edit` reuses MERGE_MSG, so the user is not asked to name a commit
    // they did not author.
    setStatus('Merge in progress')
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })

    await userEvent.setup().click(await screen.findByRole('button', { name: /Commit merge/ }))

    await waitFor(() =>
      expect(runGit).toHaveBeenCalledWith('commit', repository.id, repository.path, ['commit', '--no-edit']),
    )
    // Nothing abandoned the merge on the way.
    expect(mergeAbort).not.toHaveBeenCalled()
    expect(abortOperation).not.toHaveBeenCalled()
  })

  it('reports a failure to complete instead of silently doing nothing', async () => {
    setStatus('Merge in progress')
    vi.mocked(runGit).mockResolvedValue({
      state: 'error',
      error: { kind: 'git-failed', message: 'Commit failed', detail: 'fatal: cannot commit', hint: null },
      record: null,
    })
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })

    await userEvent.setup().click(await screen.findByRole('button', { name: /Commit merge/ }))

    expect(await screen.findByRole('alert')).toHaveTextContent('fatal: cannot commit')
  })

  it('offers no abort for an unrecognised in-progress label', async () => {
    // A future Git operation must degrade to "no abort available" rather than
    // dispatching a command that would fail and strand the repository.
    setStatus('Bisect in progress')
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })

    expect(await screen.findByText('Bisect in progress')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Abandon/ })).not.toBeInTheDocument()
  })

  it('disables branch merge actions while an operation is in progress', async () => {
    setStatus('Merge in progress')
    stubBranches([
      { name: 'main', ref: 'refs/heads/main', type: 'local', head: 'a', isCurrent: true, upstream: null, ahead: 0, behind: 0 },
      { name: 'feature/x', ref: 'refs/heads/feature/x', type: 'local', head: 'b', isCurrent: false, upstream: null, ahead: 0, behind: 0 },
    ])
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })
    const user = userEvent.setup()
    // `userEvent.click(…, { button: 'right' })` does not dispatch a
    // `contextmenu` event under jsdom, so a `[MouseRight]` pointer press is
    // what actually opens the menu.
    await user.pointer({ keys: '[MouseRight]', target: await screen.findByRole('button', { name: /feature\/x/ }) })

    const menu = await screen.findByRole('menu')
    expect(within(menu).getByRole('menuitem', { name: /Merge/ })).toBeDisabled()
  })
})

describe('DetailsSidebar stashes', () => {
  const stash = {
    hash: 'abc1234',
    ref: 'stash@{0}',
    message: 'WIP on search rework',
    branch: 'main',
    createdAt: '2026-09-27T10:00:00.000Z',
  }

  beforeEach(() => {
    commitMessageStore.clear(repository.id, '0123456789abcdef')
    stubBranches([])
    vi.mocked(loadStashes).mockReset().mockResolvedValue([stash])
    vi.mocked(loadStatus).mockReset().mockResolvedValue({
      repositoryId: repository.id,
      branch: 'main',
      upstream: 'origin/main',
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      conflicts: [],
      operationInProgress: null,
    })
    vi.mocked(runGit).mockReset().mockResolvedValue({ state: 'ok', data: 'origin', record: commandRecord })
    vi.mocked(applyStash).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
    vi.mocked(dropStash).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
  })

  // `activeTab` is a controlled prop, so the tab is selected by the parent in
  // production; render it as already active rather than simulating a click.
  async function openStashesTab(props: Record<string, unknown> = {}) {
    render(DetailsSidebar, { props: { repository, activeTab: 'Stashes', ...props } })
    return screen.findByRole('tabpanel', { name: 'Stashes' })
  }

  it('lists stashes with the message, ref, branch, and date', async () => {
    const panel = await openStashesTab()
    await waitFor(() => expect(panel).toHaveTextContent('WIP on search rework'))
    expect(panel).toHaveTextContent('stash@{0}')
    expect(panel).toHaveTextContent('on main')
  })

  it('does not load stashes until the tab is opened', () => {
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' } })
    expect(vi.mocked(loadStashes)).not.toHaveBeenCalled()
  })

  it('explains the empty state instead of rendering an empty list', async () => {
    vi.mocked(loadStashes).mockResolvedValue([])
    const panel = await openStashesTab()
    await waitFor(() => expect(panel).toHaveTextContent('No stashes yet'))
  })

  it('confirms before restoring and applies on confirm', async () => {
    const user = userEvent.setup()
    await openStashesTab()

    await user.click(screen.getByRole('button', { name: 'Restore stash WIP on search rework' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Restore this stash?' })
    expect(vi.mocked(applyStash)).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Restore stash' }))
    await waitFor(() => expect(applyStash).toHaveBeenCalledWith(repository.id, repository.path, 'stash@{0}'))
  })

  it('does not restore when the confirmation is cancelled', async () => {
    const user = userEvent.setup()
    await openStashesTab()

    await user.click(screen.getByRole('button', { name: 'Restore stash WIP on search rework' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Restore this stash?' })
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    expect(vi.mocked(applyStash)).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog', { name: 'Restore this stash?' })).not.toBeInTheDocument()
  })

  it('dismisses the restore confirmation with Escape', async () => {
    const user = userEvent.setup()
    await openStashesTab()

    await user.click(screen.getByRole('button', { name: 'Restore stash WIP on search rework' }))
    expect(await screen.findByRole('alertdialog', { name: 'Restore this stash?' })).toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('alertdialog', { name: 'Restore this stash?' })).not.toBeInTheDocument()
    expect(vi.mocked(applyStash)).not.toHaveBeenCalled()
  })

  it('confirms before deleting and drops on confirm', async () => {
    const user = userEvent.setup()
    await openStashesTab()

    await user.click(screen.getByRole('button', { name: 'Delete stash WIP on search rework' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete this stash?' })
    expect(vi.mocked(dropStash)).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Delete stash' }))
    await waitFor(() => expect(dropStash).toHaveBeenCalledWith(repository.id, repository.path, 'stash@{0}'))
  })

  it('keeps the confirmation open and shows the error when the action fails', async () => {
    const user = userEvent.setup()
    vi.mocked(dropStash).mockResolvedValue({
      state: 'error',
      error: { kind: 'git-failed', message: 'Drop failed', detail: "fatal: log for 'stash' only has 1 entries", hint: null },
      record: null,
    })
    await openStashesTab()

    await user.click(screen.getByRole('button', { name: 'Delete stash WIP on search rework' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete this stash?' })
    await user.click(within(dialog).getByRole('button', { name: 'Delete stash' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent("only has 1 entries")
    expect(screen.getByRole('alertdialog', { name: 'Delete this stash?' })).toBeInTheDocument()
  })

  it('notifies the owner so the centre panel refreshes after a restore', async () => {
    const user = userEvent.setup()
    const onstasheschanged = vi.fn()
    await openStashesTab({ onstasheschanged })

    await user.click(await screen.findByRole('button', { name: 'Restore stash WIP on search rework' }))
    await user.click(screen.getByRole('button', { name: 'Restore stash' }))

    await waitFor(() => expect(onstasheschanged).toHaveBeenCalledTimes(1))
  })

  it('reloads the graph when refreshKey changes after an external HEAD or ref move', async () => {
    // Push/commit/fetch bump App's refreshKey for the centre panel. The Graph
    // tab used to ignore that signal, so origin/main badges stayed on the old
    // tip until the user hit the Graph refresh button by hand.
    // A host bumps the key without remounting: testing-library `rerender`
    // remounts the tree and would fake a reload either way.
    const { default: GraphRefreshHost } = await import('./DetailsSidebar.graph-refresh-host.svelte')
    const first = {
      hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      shortHash: 'aaaaaaa',
      parents: [] as string[],
      tags: [] as string[],
      subject: 'Old tip',
      body: null,
      authorName: 'Tester',
      authorEmail: 'tester@example.com',
      committedAt: '2026-01-01T00:00:00Z',
      refs: ['origin/main'],
    }
    const second = {
      ...first,
      hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      shortHash: 'bbbbbbb',
      subject: 'Pushed tip',
      refs: ['main', 'origin/main'],
    }
    vi.mocked(loadGraph).mockResolvedValue([first])
    const user = userEvent.setup()
    render(GraphRefreshHost, { props: { repository } })

    expect(await screen.findByText('Old tip')).toBeInTheDocument()
    const callsAfterLoad = vi.mocked(loadGraph).mock.calls.length
    vi.mocked(loadGraph).mockResolvedValue([second])

    await user.click(screen.getByRole('button', { name: 'Bump refresh key' }))
    await waitFor(() => expect(loadGraph).toHaveBeenCalledTimes(callsAfterLoad + 1))
    expect(await screen.findByText('Pushed tip')).toBeInTheDocument()
  })

  it('opens the graph commit context menu on right click', async () => {
    const user = userEvent.setup()
    const oncommitselect = vi.fn()
    vi.mocked(loadGraph).mockResolvedValue([{
      hash: '0123456789abcdef0123456789abcdef01234567',
      shortHash: '0123456',
      parents: [],
      tags: [],
      subject: 'A graph commit',
      body: null,
      authorName: 'Tester',
      authorEmail: 'tester@example.com',
      committedAt: '2026-01-01T00:00:00Z',
      refs: [],
    }])
    render(DetailsSidebar, { props: { repository, activeTab: 'Graph', oncommitselect } })

    const row = await screen.findByRole('button', { name: /A graph commit/ })
    expect(within(row).getByText(new Date('2026-01-01T00:00:00Z').toLocaleString())).toBeInTheDocument()
    await user.click(row)
    expect(oncommitselect).toHaveBeenCalledWith(expect.objectContaining({ hash: '0123456789abcdef0123456789abcdef01234567' }))
    await user.pointer([{ keys: '[MouseRight]', target: row }])

    expect(await screen.findByRole('menu', { name: /Actions for commit 0123456/ })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Checkout commit' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Revert commit' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Amend commit message…' })).toBeInTheDocument()
    expect(screen.getByText(/Reset .* to this commit/)).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Copy Commit Hash' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Checkout commit' })).toHaveTextContent('⇥')
    expect(screen.getByRole('menuitem', { name: 'Revert commit' })).toHaveTextContent('↺')
    expect(screen.getByRole('menuitem', { name: 'Copy Commit Hash' })).toHaveTextContent('⧉')

    await user.click(screen.getByRole('menuitem', { name: 'Checkout commit' }))
    await waitFor(() => expect(checkout).toHaveBeenCalledWith(repository.id, repository.path, '0123456789abcdef0123456789abcdef01234567'))
    expect(screen.queryByRole('menu', { name: /Actions for commit 0123456/ })).not.toBeInTheDocument()

    await fireEvent.contextMenu(row)
    await user.click(await screen.findByRole('menuitem', { name: 'Revert commit' }))
    await waitFor(() => expect(runGit).toHaveBeenCalledWith(
      'revert', repository.id, repository.path,
      ['revert', '--no-edit', '0123456789abcdef0123456789abcdef01234567'],
    ))

    syncStore.setStatus({
      repositoryId: repository.id,
      branch: 'feature/live',
      upstream: 'origin/feature/live',
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      conflicts: [],
      operationInProgress: null,
    })
    await fireEvent.contextMenu(row)
    await user.click(await screen.findByRole('menuitem', { name: /Reset feature\/live to this commit/ }))
    const resetDialog = await screen.findByRole('alertdialog', { name: /Reset feature\/live to 0123456/ })
    expect(resetDialog).toHaveTextContent('Working-tree files are kept')
    await user.click(within(resetDialog).getByRole('button', { name: 'Reset branch' }))
    await waitFor(() => expect(runGit).toHaveBeenCalledWith(
      'reset', repository.id, repository.path,
      ['reset', '--mixed', '0123456789abcdef0123456789abcdef01234567'],
    ))

    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    await fireEvent.contextMenu(row)
    await user.click(await screen.findByRole('menuitem', { name: 'Copy Commit Hash' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('0123456789abcdef0123456789abcdef01234567'))
    expect(screen.queryByRole('menu', { name: /Actions for commit 0123456/ })).not.toBeInTheDocument()
  })

  it('amends a graph commit message after the history warning', async () => {
    const user = userEvent.setup()
    const onheadchanged = vi.fn(async () => {})
    vi.mocked(loadGraph).mockResolvedValue([{
      hash: '0123456789abcdef0123456789abcdef01234567',
      shortHash: '0123456',
      parents: [],
      tags: [],
      subject: 'A graph commit',
      body: 'Keep the body text.',
      authorName: 'Tester',
      authorEmail: 'tester@example.com',
      committedAt: '2026-01-01T00:00:00Z',
      refs: [],
    }])
    vi.mocked(amendCommitMessage).mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
    render(DetailsSidebar, { props: { repository, activeTab: 'Graph', onheadchanged } })

    const row = await screen.findByRole('button', { name: /A graph commit/ })
    await fireEvent.contextMenu(row)
    await user.click(await screen.findByRole('menuitem', { name: 'Amend commit message…' }))

    const dialog = await screen.findByRole('alertdialog', { name: /Amend message for 0123456/ })
    expect(dialog).toHaveTextContent('rewrites history')
    expect(dialog).toHaveTextContent('force-push')
    // History rewrite → destructive primary, not an unclassed / lime button.
    expect(within(dialog).getByRole('button', { name: 'Amend message' })).toHaveClass('force-push-confirm')
    const messageField = within(dialog).getByLabelText('Commit message')
    expect(messageField).toHaveValue('A graph commit\nKeep the body text.')

    await user.clear(messageField)
    await user.type(messageField, 'Fixed graph commit')
    await user.click(within(dialog).getByRole('button', { name: 'Amend message' }))

    await waitFor(() => expect(amendCommitMessage).toHaveBeenCalledWith(
      repository.id,
      repository.path,
      '0123456789abcdef0123456789abcdef01234567',
      'Fixed graph commit',
    ))
    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(onheadchanged).toHaveBeenCalledTimes(1)
    })
    expect(screen.queryByRole('alertdialog', { name: /Amend message for 0123456/ })).not.toBeInTheDocument()
  })

  it('selects the Stashes tab through ontabchange', async () => {
    const user = userEvent.setup()
    const ontabchange = vi.fn()
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches', ontabchange } })

    await user.click(screen.getByRole('tab', { name: /Stashes/ }))

    expect(ontabchange).toHaveBeenCalledWith('Stashes')
  })
})

describe('DetailsSidebar unpublished branch warning', () => {
  const localOnlyStatus: GitStatus = {
    repositoryId: repository.id,
    branch: 'feature/local-only',
    upstream: null,
    ahead: 0,
    behind: 0,
    staged: [],
    unstaged: [],
    untracked: [],
    conflicts: [],
    operationInProgress: null,
  }

  it('warns that the current branch exists only on this machine', async () => {
    syncStore.setStatus(localOnlyStatus)
    render(DetailsSidebar, { props: { repository } })

    const warning = await screen.findByRole('status')
    expect(warning).toHaveTextContent('feature/local-only')
    expect(warning).toHaveTextContent('is local only')
  })

  it('does not warn once the branch has an upstream', async () => {
    syncStore.setStatus({ ...localOnlyStatus, upstream: 'origin/feature/local-only' })
    render(DetailsSidebar, { props: { repository } })

    expect(await screen.findByText('Clean')).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('does not warn for a detached HEAD', async () => {
    syncStore.setStatus({ ...localOnlyStatus, branch: null })
    render(DetailsSidebar, { props: { repository } })

    expect(await screen.findByText('Clean')).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('appears and clears as the shared store reports a push', async () => {
    syncStore.setStatus({ ...localOnlyStatus, upstream: 'origin/feature/local-only' })
    render(DetailsSidebar, { props: { repository } })

    await screen.findByText('Clean')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    syncStore.setStatus(localOnlyStatus)
    expect(await screen.findByRole('status')).toHaveTextContent('feature/local-only')

    syncStore.setStatus({ ...localOnlyStatus, upstream: 'origin/feature/local-only' })
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument())
  })
})

describe('DetailsSidebar branch deletion', () => {
  const other = {
    name: 'feature/ui', ref: 'refs/heads/feature/ui', type: 'local' as const, head: 'def456',
    isCurrent: false, upstream: null, ahead: 0, behind: 0,
  }
  const current = {
    name: 'main', ref: 'refs/heads/main', type: 'local' as const, head: 'abc1234',
    isCurrent: true, upstream: 'origin/main', ahead: 0, behind: 0,
  }

  beforeEach(() => {
    stubBranches([current, other])
    vi.mocked(deleteBranch).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
    vi.mocked(deleteRemoteBranch).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
    vi.mocked(forgetRemoteBranch).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
    vi.mocked(fetchRemote).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
  })

  async function openMenuFor(): Promise<ReturnType<typeof userEvent.setup>> {
    const user = userEvent.setup()
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })
    await screen.findByRole('button', { name: /feature\/ui/ })
    user.pointer({ keys: '[MouseRight]', target: screen.getByRole('button', { name: /feature\/ui/ }) })
    await screen.findByRole('menu')
    return user
  }

  it('confirms before deleting and uses the safe -d by default', async () => {
    const user = await openMenuFor()
    await user.click(screen.getByRole('menuitem', { name: /Delete feature\/ui/ }))

    expect(await screen.findByRole('alertdialog', { name: /Delete feature\/ui/ })).toBeInTheDocument()
    expect(deleteBranch).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: /^Delete feature\/ui$/ }))
    // `-d` is the default: it refuses to discard unreferenced commits.
    await waitFor(() =>
      expect(deleteBranch).toHaveBeenCalledWith(repository.id, repository.path, 'feature/ui', false),
    )
  })

  it('uses -D only when the force option is chosen', async () => {
    const user = await openMenuFor()
    await user.click(screen.getByRole('menuitem', { name: /Delete feature\/ui/ }))

    const dialog = await screen.findByRole('alertdialog', { name: /Delete feature\/ui/ })
    await user.click(within(dialog).getByRole('checkbox', { name: /Delete even if the branch has commits/ }))
    await user.click(within(dialog).getByRole('button', { name: /^Delete feature\/ui$/ }))

    await waitFor(() =>
      expect(deleteBranch).toHaveBeenCalledWith(repository.id, repository.path, 'feature/ui', true),
    )
  })

  it('does not offer to delete the remote when the branch has no upstream', async () => {
    // Local-only delete must stay local-only unless the user opts in. Without
    // an upstream there is nothing to opt into, so the checkbox is absent and
    // remote APIs are never touched.
    const user = await openMenuFor()
    await user.click(screen.getByRole('menuitem', { name: /Delete feature\/ui/ }))

    const dialog = await screen.findByRole('alertdialog', { name: /Delete feature\/ui/ })
    expect(within(dialog).queryByRole('checkbox', { name: /Also delete/ })).not.toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: /^Delete feature\/ui$/ }))
    await waitFor(() =>
      expect(deleteBranch).toHaveBeenCalledWith(repository.id, repository.path, 'feature/ui', false),
    )
    expect(deleteRemoteBranch).not.toHaveBeenCalled()
    expect(forgetRemoteBranch).not.toHaveBeenCalled()
  })

  it('offers an unchecked also-delete-remote option when the branch has an upstream', async () => {
    // Default off: conflating local delete with push --delete is how remote
    // branches disappear by accident. The checkbox names the upstream so the
    // user sees exactly what would leave the server.
    const tracked = {
      name: 'feature/ui', ref: 'refs/heads/feature/ui', type: 'local' as const, head: 'def456',
      isCurrent: false, upstream: 'origin/feature/ui', ahead: 0, behind: 0,
    }
    stubBranches([current, tracked])
    vi.mocked(deleteRemoteBranch).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
    vi.mocked(forgetRemoteBranch).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })

    const user = await openMenuFor()
    await user.click(screen.getByRole('menuitem', { name: /Delete feature\/ui/ }))

    const dialog = await screen.findByRole('alertdialog', { name: /Delete feature\/ui/ })
    const alsoRemote = within(dialog).getByRole('checkbox', { name: /Also delete origin\/feature\/ui on the remote/ })
    expect(alsoRemote).not.toBeChecked()

    await user.click(within(dialog).getByRole('button', { name: /^Delete feature\/ui$/ }))
    await waitFor(() =>
      expect(deleteBranch).toHaveBeenCalledWith(repository.id, repository.path, 'feature/ui', false),
    )
    expect(deleteRemoteBranch).not.toHaveBeenCalled()
    expect(forgetRemoteBranch).not.toHaveBeenCalled()
  })

  it('deletes the remote and forgets the tracking ref when also-delete-remote is chosen', async () => {
    const tracked = {
      name: 'feature/ui', ref: 'refs/heads/feature/ui', type: 'local' as const, head: 'def456',
      isCurrent: false, upstream: 'origin/feature/ui', ahead: 0, behind: 0,
    }
    stubBranches([current, tracked])
    vi.mocked(deleteRemoteBranch).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
    vi.mocked(forgetRemoteBranch).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })

    const user = await openMenuFor()
    await user.click(screen.getByRole('menuitem', { name: /Delete feature\/ui/ }))

    const dialog = await screen.findByRole('alertdialog', { name: /Delete feature\/ui/ })
    await user.click(within(dialog).getByRole('checkbox', { name: /Also delete origin\/feature\/ui on the remote/ }))
    // Tab mount may have pruned once; the delete path itself must not.
    const fetchCallsBeforeConfirm = vi.mocked(fetchRemote).mock.calls.length
    await user.click(within(dialog).getByRole('button', { name: /^Delete feature\/ui$/ }))

    await waitFor(() =>
      expect(deleteBranch).toHaveBeenCalledWith(repository.id, repository.path, 'feature/ui', false),
    )
    await waitFor(() =>
      expect(deleteRemoteBranch).toHaveBeenCalledWith(
        repository.id, repository.path, 'origin', 'origin/feature/ui',
      ),
    )
    await waitFor(() =>
      expect(forgetRemoteBranch).toHaveBeenCalledWith(repository.id, repository.path, 'origin/feature/ui'),
    )
    // Post-mutation refresh (no prune): store readers must see both rows gone
    // without waiting on a network fetch.
    await waitFor(() => expect(loadBranches).toHaveBeenCalledTimes(2))
    expect(vi.mocked(fetchRemote).mock.calls.length).toBe(fetchCallsBeforeConfirm)
  })

  it('refreshes the branch list when local delete succeeds but remote delete fails', async () => {
    // Local `-d` already ran. Leaving the Branches tab on the pre-delete store
    // made a gone branch look alive while the dialog explained the remote
    // failure — refresh must happen even though the dialog stays open.
    const tracked = {
      name: 'feature/ui', ref: 'refs/heads/feature/ui', type: 'local' as const, head: 'def456',
      isCurrent: false, upstream: 'origin/feature/ui', ahead: 0, behind: 0,
    }
    stubBranches([current, tracked])
    vi.mocked(deleteRemoteBranch).mockResolvedValue({
      state: 'error',
      error: {
        kind: 'git-failed',
        message: 'Delete failed',
        detail: 'remote: error: cannot delete protected branch',
        hint: null,
      },
      record: null,
    })

    const user = await openMenuFor()
    await user.click(screen.getByRole('menuitem', { name: /Delete feature\/ui/ }))
    const dialog = await screen.findByRole('alertdialog', { name: /Delete feature\/ui/ })
    await user.click(within(dialog).getByRole('checkbox', { name: /Also delete origin\/feature\/ui on the remote/ }))
    await user.click(within(dialog).getByRole('button', { name: /^Delete feature\/ui$/ }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Local branch deleted, but the remote was not')
    expect(screen.getByRole('alertdialog', { name: /Delete feature\/ui/ })).toBeInTheDocument()
    await waitFor(() => expect(loadBranches).toHaveBeenCalledTimes(2))
  })

  it('treats a missing remote ref as cleanup and still refreshes after local delete', async () => {
    // push --delete fails with "remote ref does not exist" when the server
    // branch is already gone; that is success for cleanup, not a hard failure.
    const tracked = {
      name: 'feature/ui', ref: 'refs/heads/feature/ui', type: 'local' as const, head: 'def456',
      isCurrent: false, upstream: 'origin/feature/ui', ahead: 0, behind: 0,
    }
    stubBranches([current, tracked])
    vi.mocked(deleteRemoteBranch).mockResolvedValue({
      state: 'error',
      error: {
        kind: 'git-failed',
        message: 'Delete failed',
        detail: "error: unable to delete 'feature/ui': remote ref does not exist",
        hint: null,
      },
      record: null,
    })

    const user = await openMenuFor()
    await user.click(screen.getByRole('menuitem', { name: /Delete feature\/ui/ }))
    const dialog = await screen.findByRole('alertdialog', { name: /Delete feature\/ui/ })
    await user.click(within(dialog).getByRole('checkbox', { name: /Also delete origin\/feature\/ui on the remote/ }))
    await user.click(within(dialog).getByRole('button', { name: /^Delete feature\/ui$/ }))

    await waitFor(() =>
      expect(forgetRemoteBranch).toHaveBeenCalledWith(repository.id, repository.path, 'origin/feature/ui'),
    )
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog', { name: /Delete feature\/ui/ })).not.toBeInTheDocument(),
    )
    await waitFor(() => expect(loadBranches).toHaveBeenCalledTimes(2))
  })

  it('keeps the dialog open and shows the reason when -d refuses', async () => {
    // A refused -d means the branch has commits not on HEAD or an upstream.
    // That is the moment force becomes a deliberate choice, so the dialog stays
    // open with Git's own wording rather than failing silently.
    vi.mocked(deleteBranch).mockResolvedValue({
      state: 'error',
      error: {
        kind: 'git-failed',
        message: 'Delete failed',
        detail: "error: the branch 'feature/ui' is not fully merged.",
        hint: null,
      },
      record: null,
    })
    const user = await openMenuFor()
    await user.click(screen.getByRole('menuitem', { name: /Delete feature\/ui/ }))

    await user.click(await screen.findByRole('button', { name: /^Delete feature\/ui$/ }))

    expect(await screen.findByRole('alert')).toHaveTextContent('is not fully merged')
    expect(screen.getByRole('alertdialog', { name: /Delete feature\/ui/ })).toBeInTheDocument()
  })

  it('does not offer to delete the current branch', async () => {
    // Git refuses it outright ("cannot delete branch 'main' used by
    // worktree"), so an action that always fails is not offered. The current
    // branch row is disabled and declares no menu, so the context menu cannot
    // be opened on it at all -- a stronger guarantee than disabling one item.
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })
    const currentRow = await screen.findByRole('button', { name: /main/ })

    expect(currentRow).toBeDisabled()
    expect(currentRow).toHaveAttribute('aria-current', 'true')
    expect(currentRow).not.toHaveAttribute('aria-haspopup')

    // The other branch's row still offers delete.
    const user = userEvent.setup()
    user.pointer({ keys: '[MouseRight]', target: screen.getByRole('button', { name: /feature\/ui/ }) })
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByRole('menuitem', { name: /Delete feature\/ui/ })).toBeEnabled()
  })

  it('closes without deleting when cancelled', async () => {
    const user = await openMenuFor()
    await user.click(screen.getByRole('menuitem', { name: /Delete feature\/ui/ }))
    await user.click(await screen.findByRole('button', { name: 'Cancel' }))

    await waitFor(() =>
      expect(screen.queryByRole('alertdialog', { name: /Delete/ })).not.toBeInTheDocument(),
    )
    expect(deleteBranch).not.toHaveBeenCalled()
  })

  it('re-reads the branch list after a delete so every reader agrees', async () => {
    const user = await openMenuFor()
    await user.click(screen.getByRole('menuitem', { name: /Delete feature\/ui/ }))
    await user.click(await screen.findByRole('button', { name: /^Delete feature\/ui$/ }))

    await waitFor(() => expect(loadBranches).toHaveBeenCalledTimes(2))
  })
})

describe('DetailsSidebar remote branches', () => {
  const local = {
    name: 'feature/ui', ref: 'refs/heads/feature/ui', type: 'local' as const, head: 'def456',
    isCurrent: false, upstream: null, ahead: 0, behind: 0,
  }
  const current = {
    name: 'main', ref: 'refs/heads/main', type: 'local' as const, head: 'abc1234',
    isCurrent: true, upstream: 'origin/main', ahead: 0, behind: 0,
  }
  const remoteOnly = {
    name: 'origin/release', ref: 'refs/remotes/origin/release', type: 'remote' as const,
    head: '9999999', isCurrent: false, upstream: null, ahead: 0, behind: 0,
  }

  beforeEach(() => {
    stubBranches([current, local, remoteOnly])
    vi.mocked(switchBranch).mockReset().mockResolvedValue({ state: 'ok', data: 'Switched', record: commandRecord })
    vi.mocked(deleteRemoteBranch).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
    vi.mocked(forgetRemoteBranch).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
    vi.mocked(fetchRemote).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
  })

  it('separates local branches from remote ones into labelled groups', async () => {
    // The single flat list made a remote-tracking ref look like a branch with
    // something wrong with it: a different icon and no context menu. Two
    // labelled groups state the difference instead of implying it.
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })

    expect(await screen.findByRole('button', { name: /^In this workspace/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^On the remote/ })).toBeInTheDocument()

    const localGroup = screen.getByRole('button', { name: /^In this workspace/ }).parentElement!
    expect(within(localGroup).getByRole('button', { name: /feature\/ui/ })).toBeInTheDocument()
    expect(within(localGroup).queryByText('origin/release')).not.toBeInTheDocument()

    const remoteGroup = screen.getByRole('button', { name: /^On the remote/ }).parentElement!
    expect(within(remoteGroup).getByText('origin/release')).toBeInTheDocument()
    expect(within(remoteGroup).queryByRole('button', { name: /feature\/ui/ })).not.toBeInTheDocument()
  })

  it('collapses each group independently', async () => {
    const user = userEvent.setup()
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })

    const localToggle = await screen.findByRole('button', { name: /^In this workspace/ })
    expect(localToggle).toHaveAttribute('aria-expanded', 'true')
    await user.click(localToggle)
    expect(localToggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('button', { name: /^On the remote/ })).toHaveAttribute('aria-expanded', 'true')
  })

  it('gives a remote branch its own menu rather than none', async () => {
    // The reported problem: dotted-arrow rows had no context menu, which read
    // as broken rather than as "nothing applies".
    const user = userEvent.setup()
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })
    const row = await screen.findByText('origin/release')

    user.pointer({ keys: '[MouseRight]', target: row })
    const menu = await screen.findByRole('menu', { name: /origin\/release/ })

    expect(within(menu).getByRole('menuitem', { name: /Check out origin\/release/ })).toBeEnabled()
    expect(within(menu).getByRole('menuitem', { name: /Delete origin\/release on origin/ })).toBeEnabled()
    expect(within(menu).getByRole('menuitem', { name: /Stop tracking origin\/release/ })).toBeEnabled()
    // The local-only actions must not appear here.
    expect(within(menu).queryByRole('menuitem', { name: /^Merge/ })).not.toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem', { name: /^Rebase/ })).not.toBeInTheDocument()
  })

  it('checks out a remote branch with --track so it becomes local', async () => {
    const user = userEvent.setup()
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })
    user.pointer({ keys: '[MouseRight]', target: await screen.findByText('origin/release') })
    await user.click(await screen.findByRole('menuitem', { name: /Check out origin\/release/ }))

    // `--track` is required: plain `git switch origin/x` fails with
    // "invalid reference", so a remote-only branch could not be checked out.
    await waitFor(() =>
      expect(switchBranch).toHaveBeenCalledWith(repository.id, repository.path, 'origin/release', true),
    )
  })

  it('confirms before deleting on the remote and says it cannot be undone', async () => {
    const user = userEvent.setup()
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })
    user.pointer({ keys: '[MouseRight]', target: await screen.findByText('origin/release') })
    await user.click(await screen.findByRole('menuitem', { name: /Delete origin\/release on origin/ }))

    const dialog = await screen.findByRole('alertdialog', { name: /Delete origin\/release on origin/ })
    expect(dialog).toHaveTextContent('cannot be undone')
    expect(deleteRemoteBranch).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Delete on remote' }))
    await waitFor(() =>
      expect(deleteRemoteBranch).toHaveBeenCalledWith(repository.id, repository.path, 'origin', 'origin/release'),
    )
    // push --delete leaves the local tracking copy; forgetting it keeps the
    // "On the remote" list honest without waiting for a later prune.
    await waitFor(() =>
      expect(forgetRemoteBranch).toHaveBeenCalledWith(repository.id, repository.path, 'origin/release'),
    )
  })

  it('distinguishes forgetting a ref from deleting the branch', async () => {
    const user = userEvent.setup()
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })
    user.pointer({ keys: '[MouseRight]', target: await screen.findByText('origin/release') })
    await user.click(await screen.findByRole('menuitem', { name: /Stop tracking origin\/release/ }))

    // Not an alertdialog: nothing is destroyed on the server.
    const dialog = await screen.findByRole('dialog', { name: /Stop tracking origin\/release/ })
    expect(dialog).toHaveTextContent('stays on origin')
    expect(dialog).toHaveTextContent('reappear')

    await user.click(within(dialog).getByRole('button', { name: /Stop tracking/ }))
    await waitFor(() =>
      expect(forgetRemoteBranch).toHaveBeenCalledWith(repository.id, repository.path, 'origin/release'),
    )
  })

  it('keeps the remote delete dialog open and shows why when it is refused', async () => {
    const user = userEvent.setup()
    vi.mocked(deleteRemoteBranch).mockResolvedValue({
      state: 'error',
      error: { kind: 'git-failed', message: 'Delete failed', detail: 'remote: error: cannot delete protected branch', hint: null },
      record: null,
    })
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })
    user.pointer({ keys: '[MouseRight]', target: await screen.findByText('origin/release') })
    await user.click(await screen.findByRole('menuitem', { name: /Delete origin\/release on origin/ }))
    await user.click(await screen.findByRole('button', { name: 'Delete on remote' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('cannot delete protected branch')
    expect(screen.getByRole('alertdialog', { name: /Delete origin\/release/ })).toBeInTheDocument()
    expect(forgetRemoteBranch).not.toHaveBeenCalled()
  })

  it('forgets the local tracking copy when the remote branch is already gone', async () => {
    // Stale refs/remotes rows survive after someone else deleted the branch.
    // Treating "remote ref does not exist" as a successful cleanup removes the
    // ghost instead of leaving refresh stuck on a dead name.
    const user = userEvent.setup()
    vi.mocked(deleteRemoteBranch).mockResolvedValue({
      state: 'error',
      error: { kind: 'git-failed', message: 'Delete failed', detail: "error: unable to delete 'release': remote ref does not exist", hint: null },
      record: null,
    })
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })
    user.pointer({ keys: '[MouseRight]', target: await screen.findByText('origin/release') })
    await user.click(await screen.findByRole('menuitem', { name: /Delete origin\/release on origin/ }))
    await user.click(await screen.findByRole('button', { name: 'Delete on remote' }))

    await waitFor(() =>
      expect(forgetRemoteBranch).toHaveBeenCalledWith(repository.id, repository.path, 'origin/release'),
    )
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog', { name: /Delete origin\/release/ })).not.toBeInTheDocument(),
    )
  })

  it('prunes remote-tracking refs when the branches refresh control is used', async () => {
    const user = userEvent.setup()
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })
    const refresh = await screen.findByRole('button', { name: 'Refresh branches' })
    await waitFor(() => expect(refresh).toBeEnabled())
    const fetchCallsBefore = vi.mocked(fetchRemote).mock.calls.length

    await user.click(refresh)

    await waitFor(() => expect(fetchRemote).toHaveBeenCalledTimes(fetchCallsBefore + 1))
    expect(fetchRemote).toHaveBeenLastCalledWith(repository.id, repository.path)
    await waitFor(() => expect(loadBranches).toHaveBeenCalled())
  })

  it('marks the refresh control busy while prune fetch runs with a non-empty list', async () => {
    // fetch --prune can take seconds. The list stays painted, so without a
    // busy signal on the control the user sees a stale remote and no feedback.
    let resolveFetch: ((value: { state: 'ok'; data: string; record: typeof commandRecord }) => void) | null = null
    vi.mocked(fetchRemote).mockReset().mockImplementation(
      () => new Promise((resolve) => {
        resolveFetch = resolve
      }),
    )

    try {
      const user = userEvent.setup()
      render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })
      const refresh = await screen.findByRole('button', { name: 'Refresh branches' })
      await waitFor(() => expect(refresh).toBeEnabled())
      // Initial load already published rows; prune must not blank the list.
      expect(screen.getByText('origin/release')).toBeInTheDocument()

      await user.click(refresh)

      await waitFor(() => expect(refresh).toHaveAttribute('aria-busy', 'true'))
      expect(screen.getByText('origin/release')).toBeInTheDocument()
      // Tab icon is the other busy signal: when prune takes seconds, a spinning
      // refresh control alone is easy to miss if attention is on the list.
      const branchesTab = screen.getByRole('tab', { name: /Branches/ })
      expect(branchesTab).toHaveAttribute('aria-busy', 'true')
      expect(branchesTab.querySelector('.sidebar-tab-spinner')).not.toBeNull()

      resolveFetch!({ state: 'ok', data: '', record: commandRecord })
      await waitFor(() => expect(refresh).toHaveAttribute('aria-busy', 'false'))
      await waitFor(() => expect(branchesTab).toHaveAttribute('aria-busy', 'false'))
      expect(branchesTab.querySelector('.sidebar-tab-spinner')).toBeNull()
    } finally {
      // A hanging deferred fetch mock would leave later suites unable to
      // finish Branches refresh (Cmd+R and the refresh control).
      vi.mocked(fetchRemote).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
    }
  })
})

describe('DetailsSidebar branch tracking subtitle', () => {

  /**
   * Finds a local branch row by its visible branch name.
   *
   * Addressing rows by accessible name is brittle here: the name is built from
   * the row's whole text content, so changing the subtitle changes every query
   * that referenced it. Selecting on the branch-name element instead keeps
   * these tests about the subtitle rather than about the label assembly.
   */
  async function findLocalRow(branchName: string): Promise<HTMLElement> {
    const label = await screen.findByText(branchName, { selector: '.branch-copy strong' })
    const row = label.closest('.branch-row')
    if (!row) throw new Error(`no .branch-row ancestor for ${branchName}`)
    return row as HTMLElement
  }

  // Real-world case: `branch.production` carried only `vscode-merge-base`, so
  // Git reported no upstream while a same-named `origin/production` sat in the
  // remote group. The row said "Local branch", which read as "not published"
  // and looked like broken signalling rather than a true statement.
  const unlinked = {
    name: 'production', ref: 'refs/heads/production', type: 'local' as const, head: 'b7f5c97',
    isCurrent: false, upstream: null, ahead: 0, behind: 0,
  }
  // Deliberately not the current branch: the current branch's subtitle is
  // 'Current branch', which would hide the tracking line this test is about.
  const linked = {
    name: 'feat/tracking', ref: 'refs/heads/feat/tracking', type: 'local' as const,
    head: 'fb5e3f1', isCurrent: false, upstream: 'origin/feat/tracking', ahead: 1, behind: 2,
  }
  const currentBranch = {
    name: 'main', ref: 'refs/heads/main', type: 'local' as const, head: '6b7f37c',
    isCurrent: true, upstream: 'origin/main', ahead: 1, behind: 0,
  }
  const remoteProduction = {
    name: 'origin/production', ref: 'refs/remotes/origin/production', type: 'remote' as const,
    head: 'fb0c14b', isCurrent: false, upstream: null, ahead: 0, behind: 0,
  }

  beforeEach(() => {
    stubBranches([unlinked, linked, currentBranch, remoteProduction])
  })

  it('names the upstream a branch tracks instead of only showing arrow counts', async () => {
    // `↑0 ↓0` on its own cannot be read as "in sync with origin/main" versus
    // "tracks something unnamed" -- which is how a synced branch came to look
    // like an unpublished one.
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })
    const row = await findLocalRow('feat/tracking')

    expect(row).toHaveTextContent('origin/feat/tracking')
    expect(row).toHaveTextContent('↑1 ↓2')
  })

  it('shows the upstream the current branch tracks in the Branches tab', async () => {
    // A synced current branch should not hide its tracking relationship —
    // "Current branch" alone cannot distinguish "tracks origin/main" from
    // "tracks something unnamed".
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })
    const row = await findLocalRow('main')

    expect(row).toHaveTextContent('Current branch')
    expect(row).toHaveTextContent('origin/main')
    expect(row).toHaveTextContent('↑1 ↓0')
  })

  it('states that an unlinked branch is not linked, rather than calling it local', async () => {
    // "Local branch" restated the group heading and read as a verdict on
    // whether the branch had been pushed. The truth is narrower: no upstream
    // is configured, which is fixable in one action.
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })
    const row = await findLocalRow('production')

    expect(row).toHaveTextContent('Not linked to a remote branch')
    expect(row).not.toHaveTextContent('Local branch')
  })

  it('distinguishes the unlinked local branch from the same-named remote branch', async () => {
    // The confusing case: `production` and `origin/production` both listed,
    // with only the first carrying tracking state. The subtitle has to make
    // that difference legible.
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })
    await findLocalRow('production')

    // The unlinked local row is labelled with what is missing, while the
    // remote row it could be linked to is labelled as a remote copy. The two
    // must not read alike.
    expect(screen.getByText('Not linked to a remote branch')).toBeInTheDocument()
    const remoteRow = (await screen.findByText('origin/production')).closest('.branch-row')!
    expect(remoteRow).toHaveTextContent('On the remote')
    expect(remoteRow).not.toHaveTextContent('Not linked')
  })

  it('does not offer to set an upstream from the row subtitle', async () => {
    // The subtitle is status, not a control. Asserted so a future change does
    // not quietly turn it into a button.
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })
    const row = await findLocalRow('production')

    expect(within(row!).queryByRole('button')).toBeNull()
  })
})

describe('DetailsSidebar refresh shortcut', () => {
  /**
   * `code` is sent rather than `key` because the handler matches `KeyR`.
   * user-event's printable `r` does not set `code` reliably enough in jsdom
   * for the shared shortcut helper, so fireEvent produces the chord.
   */
  async function pressRefresh(overrides: { ctrlKey?: boolean; metaKey?: boolean } = {}) {
    await fireEvent.keyDown(window, { code: 'KeyR', ctrlKey: false, metaKey: true, ...overrides })
  }

  /** The shortcut mirrors the button's disabled state, so wait until it is idle. */
  async function waitForRefreshReady(name: string) {
    const button = await screen.findByRole('button', { name })
    await waitFor(() => expect(button).toBeEnabled())
    return button
  }

  beforeEach(() => {
    commitMessageStore.clear(repository.id, '0123456789abcdef')
    stubBranches([])
    vi.mocked(loadBaseBranch).mockReset().mockResolvedValue(null)
    vi.mocked(loadStatus).mockReset().mockResolvedValue({
      repositoryId: repository.id,
      branch: 'feature/live',
      upstream: 'origin/feature/live',
      ahead: 0,
      behind: 0,
      staged: [{ kind: 'modified', path: 'src/app.ts', originalPath: null, staged: true }],
      unstaged: [],
      untracked: [],
      conflicts: [],
      operationInProgress: null,
    })
    syncStore.setStatus({
      repositoryId: repository.id,
      branch: 'feature/live',
      upstream: 'origin/feature/live',
      ahead: 0,
      behind: 0,
      staged: [{ kind: 'modified', path: 'src/app.ts', originalPath: null, staged: true }],
      unstaged: [],
      untracked: [],
      conflicts: [],
      operationInProgress: null,
    })
    vi.mocked(runGit).mockReset().mockResolvedValue({
      state: 'ok', data: 'upstream\norigin', record: commandRecord,
    })
    vi.mocked(loadStashes).mockReset().mockResolvedValue([])
    vi.mocked(loadGraph).mockReset().mockResolvedValue([])
    vi.mocked(fetchRemote).mockReset().mockResolvedValue({ state: 'ok', data: '', record: commandRecord })
  })

  it('refreshes Details with Cmd/Ctrl+R the same way the refresh button does', async () => {
    render(DetailsSidebar, { props: { repository } })
    await waitForRefreshReady('Refresh repository details')
    const callsAfterLoad = vi.mocked(loadStatus).mock.calls.length

    await pressRefresh()
    await waitFor(() => expect(loadStatus).toHaveBeenCalledTimes(callsAfterLoad + 1))

    await waitForRefreshReady('Refresh repository details')
    await pressRefresh({ metaKey: false, ctrlKey: true })
    await waitFor(() => expect(loadStatus).toHaveBeenCalledTimes(callsAfterLoad + 2))
  })

  it('prunes remote-tracking refs with Cmd/Ctrl+R on Branches, matching the refresh button', async () => {
    // Shortcut used to assert loadBranches only, so a missing fetch --prune
    // (stale remotes) could slip through. Parity with the button means the
    // same prune path.
    render(DetailsSidebar, { props: { repository, activeTab: 'Branches' as const } })
    await waitForRefreshReady('Refresh branches')
    const fetchCallsBefore = vi.mocked(fetchRemote).mock.calls.length
    const branchCallsBefore = vi.mocked(loadBranches).mock.calls.length

    await pressRefresh()
    await waitFor(() => expect(fetchRemote).toHaveBeenCalledTimes(fetchCallsBefore + 1))
    expect(fetchRemote).toHaveBeenLastCalledWith(repository.id, repository.path)
    await waitFor(() => expect(loadBranches).toHaveBeenCalledTimes(branchCallsBefore + 1))
  })

  it('keeps Branches selected across a same-file diff refresh so Cmd/Ctrl+R still prunes', async () => {
    const user = userEvent.setup()
    const diff = {
      commitHash: '',
      filePath: 'src/app.ts',
      source: 'working-tree' as const,
      staged: true,
      content: 'diff --git a/src/app.ts b/src/app.ts\n',
      loading: false,
      error: null,
    }
    const { rerender } = render(DetailsSidebar, {
      props: { repository, activeTab: 'Branches' as const, diff },
    })
    // Opening a diff auto-selects Diff; switch back to Branches as a user would.
    await user.click(screen.getByRole('tab', { name: /Branches/ }))
    expect(screen.getByRole('tabpanel', { name: 'Branches' })).toBeInTheDocument()
    await waitForRefreshReady('Refresh branches')

    // Same file, new object (content reload after centre-panel Cmd/Ctrl+R).
    await rerender({
      repository,
      activeTab: 'Branches' as const,
      diff: { ...diff, content: 'diff --git a/src/app.ts b/src/app.ts\n+updated\n' },
    })
    expect(screen.getByRole('tabpanel', { name: 'Branches' })).toBeInTheDocument()

    const fetchCallsBefore = vi.mocked(fetchRemote).mock.calls.length
    await pressRefresh()
    await waitFor(() => expect(fetchRemote).toHaveBeenCalledTimes(fetchCallsBefore + 1))
  })

  it('refreshes Graph with Cmd/Ctrl+R', async () => {
    render(DetailsSidebar, { props: { repository, activeTab: 'Graph' } })
    await waitForRefreshReady('Refresh repository graph')
    const callsAfterLoad = vi.mocked(loadGraph).mock.calls.length

    await pressRefresh()
    await waitFor(() => expect(loadGraph).toHaveBeenCalledTimes(callsAfterLoad + 1))
  })

  it('refreshes Stashes with Cmd/Ctrl+R', async () => {
    render(DetailsSidebar, { props: { repository, activeTab: 'Stashes' } })
    await waitForRefreshReady('Refresh stashes')
    const callsAfterLoad = vi.mocked(loadStashes).mock.calls.length

    await pressRefresh()
    await waitFor(() => expect(loadStashes).toHaveBeenCalledTimes(callsAfterLoad + 1))
  })

  it('does not refresh a collapsed sidebar', async () => {
    render(DetailsSidebar, { props: { repository, collapsed: true } })
    // Collapsed mount still runs the Details loader effect once.
    await waitFor(() => expect(loadStatus).toHaveBeenCalled())
    const callsAfterLoad = vi.mocked(loadStatus).mock.calls.length

    await pressRefresh()
    expect(loadStatus).toHaveBeenCalledTimes(callsAfterLoad)
  })
})
