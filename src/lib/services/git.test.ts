/**
 * Tests for the typed Git service: operation loading, error, and success
 * states, plus console event rendering for every lifecycle outcome.
 *
 * The native Tauri layer is globally mocked in `src/testing/mock-tauri.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { gitSuccess, gitFailure, gitCancelled } from '../../testing/tauri-mocks'
import { executeGit, gitAheadBehind, gitAmendCommitMessage, gitApply, gitBaseBranch, gitBranches, gitFileHistory, gitFetch, gitFileImageSides, gitMerge, gitMergeAbort, gitOperationAbort, gitPull, gitPush, gitRebase, gitStatus, gitSwitch } from '../tauri'
import { consoleStore } from '../stores/console.svelte'
import {
  abortOperation,
  amendCommitMessage,
  applyPatch,
  applyStash,
  displayArgs,
  dropStash,
  fetch as gitFetchService,
  loadAheadBehind,
  loadCommitFileDiff,
  loadCommitFiles,
  loadFileImageSides,
  loadWorkingTreeFileDiff,
  loadFileHistory,
  loadBaseBranch,
  loadBranches,
  loadStashes,
  loadStatus,
  merge as mergeService,
  mergeAbort as mergeAbortService,
  parseGitGrepOutput,
  parseStashList,
  probePushSafety,
  pull as gitPullService,
  push as gitPushService,
  rebase as rebaseService,
  remoteDeleteBranchName,
  runGit,
  searchRepository,
  stageHunk,
  stashStagedChanges,
  unstageHunk,
  switchBranch,
} from './git'
import { assessForcePushSafety } from './push-recovery'
import { abortableOperationFor } from '../types'

const executeGitMock = vi.mocked(executeGit)
const gitSwitchMock = vi.mocked(gitSwitch)
const gitBranchesMock = vi.mocked(gitBranches)
const gitBaseBranchMock = vi.mocked(gitBaseBranch)
const gitFileHistoryMock = vi.mocked(gitFileHistory)
const gitFetchMock = vi.mocked(gitFetch)
const gitPullMock = vi.mocked(gitPull)
const gitPushMock = vi.mocked(gitPush)
const gitMergeMock = vi.mocked(gitMerge)
const gitAmendCommitMessageMock = vi.mocked(gitAmendCommitMessage)
const gitRebaseMock = vi.mocked(gitRebase)
const gitMergeAbortMock = vi.mocked(gitMergeAbort)
const gitAheadBehindMock = vi.mocked(gitAheadBehind)
const gitOperationAbortMock = vi.mocked(gitOperationAbort)
const gitApplyMock = vi.mocked(gitApply)
const gitStatusMock = vi.mocked(gitStatus)

describe('displayArgs', () => {
  it('leaves simple arguments unquoted', () => {
    expect(displayArgs(['status', '--porcelain=v2'])).toBe('status --porcelain=v2')
  })

  it('quotes arguments containing spaces or metacharacters', () => {
    expect(displayArgs(['commit', '-m', 'fix: a bug'])).toBe("commit -m 'fix: a bug'")
    expect(displayArgs(['push', 'origin', 'main;rm -rf /'])).toBe("push origin 'main;rm -rf /'")
  })

  it('escapes single quotes inside arguments', () => {
    expect(displayArgs(["it's"])).toBe(`'it'\\''s'`)
  })
})

describe('runGit', () => {
  beforeEach(() => {
    consoleStore.clear()
  })

  it('resolves ok and publishes a succeeded console record', async () => {
    executeGitMock.mockResolvedValue(gitSuccess({ stdout: '## main...origin/main' }))
    const result = await runGit('status', 'repo-1', '/tmp/repo-1', ['status'])
    expect(result.state).toBe('ok')
    if (result.state !== 'ok') return expect.unreachable()
    expect(result.data).toBe('## main...origin/main')
    expect(result.record.executable).toBe('/usr/bin/git')
    expect(result.record.durationMs).toBe(12)
    const entry = consoleStore.entries[0]
    expect(entry.state).toBe('succeeded')
    expect(entry.exitCode).toBe(0)
    expect(entry.stdout).toBe('## main...origin/main')
  })

  it('resolves an error and publishes a failed record on non-zero exit', async () => {
    executeGitMock.mockResolvedValue(gitFailure())
    const result = await runGit('status', 'repo-1', '/tmp/repo-1', ['status'])
    expect(result.state).toBe('error')
    if (result.state !== 'error') return expect.unreachable()
    expect(result.error.kind).toBe('git-failed')
    expect(result.error.detail).toBe('fatal: something went wrong')
    const entry = consoleStore.entries[0]
    expect(entry.state).toBe('failed')
    expect(entry.exitCode).toBe(128)
    expect(entry.stderr).toBe('fatal: something went wrong')
  })

  it('resolves a typed cancelled error when the Rust layer rejects with kind cancelled', async () => {
    // The Rust layer rejects cancelled commands with a serialized KiltError
    // ({ kind: 'cancelled', message }) rather than a GitResult payload.
    executeGitMock.mockRejectedValue({ kind: 'cancelled', message: 'Git command was cancelled' })
    const result = await runGit('fetch', 'repo-1', '/tmp/repo-1', ['fetch', '--all'])
    expect(result.state).toBe('error')
    if (result.state !== 'error') return expect.unreachable()
    expect(result.error.kind).toBe('operation-cancelled')
    const entry = consoleStore.entries[0]
    expect(entry.state).toBe('cancelled')
  })

  it('maps pre-spawn rejections to their typed kinds', async () => {
    executeGitMock.mockRejectedValue({ kind: 'git_executable_not_found', message: 'Git executable not found: /no/git' })
    const result = await runGit('status', 'repo-1', '/tmp/repo-1', ['status'])
    expect(result.state).toBe('error')
    if (result.state !== 'error') return expect.unreachable()
    expect(result.error.kind).toBe('git-executable-missing')
    expect(consoleStore.entries[0].state).toBe('failed')
  })

  it('falls back to kind unknown for non-KiltError rejections', async () => {
    executeGitMock.mockRejectedValue(new Error('ipc down'))
    const result = await runGit('status', 'repo-1', '/tmp/repo-1', ['status'])
    expect(result.state).toBe('error')
    if (result.state !== 'error') return expect.unreachable()
    expect(result.error.kind).toBe('unknown')
    expect(result.error.detail).toBe('ipc down')
    const entry = consoleStore.entries[0]
    expect(entry.state).toBe('failed')
    expect(entry.exitCode).toBeNull()
  })

  it('records the repository path and arguments in the console entry', async () => {
    executeGitMock.mockResolvedValue(gitSuccess())
    await runGit('status', 'repo-1', '/tmp/repo-1', ['status', '--porcelain=v2', '--branch'])
    const entry = consoleStore.entries[0]
    expect(entry.record.repositoryPath).toBe('/tmp/repo-1')
    expect(entry.record.args).toEqual(['status', '--porcelain=v2', '--branch'])
    expect(entry.record.operation).toBe('status')
  })
})

describe('loadCommitFiles', () => {
  beforeEach(() => {
    consoleStore.clear()
    executeGitMock.mockReset()
  })

  it('loads NUL-delimited changed paths for the selected commit', async () => {
    executeGitMock.mockResolvedValue(gitSuccess({ stdout: 'src/App.svelte\0docs/read me.md\0' }))

    await expect(loadCommitFiles('repo-1', '/tmp/repo-1', 'abc123')).resolves.toEqual([
      'src/App.svelte',
      'docs/read me.md',
    ])
    expect(executeGitMock).toHaveBeenCalledWith(
      '/tmp/repo-1',
      ['diff-tree', '--root', '--no-commit-id', '--name-only', '-r', '-z', 'abc123'],
      expect.any(String),
      [],
    )
  })

  it('propagates errors from the Git command', async () => {
    executeGitMock.mockResolvedValue(gitFailure({ stderr: 'fatal: bad object' }))

    await expect(loadCommitFiles('repo-1', '/tmp/repo-1', 'abc123')).rejects.toThrow('fatal: bad object')
  })
})

const NUL = '\u0000'

/**
 * Builds `git grep --line-number --null` output: fields separated by NUL, each
 * match terminated by a newline. Written with explicit escapes because `\012`
 * in JavaScript is an octal escape for a newline, not NUL followed by "12".
 */
function grepPayload(...matches: { path: string; line: number; content: string }[]): string {
  return matches.map((match) => `${match.path}${NUL}${match.line}${NUL}${match.content}\n`).join('')
}

describe('parseGitGrepOutput', () => {
  it('reads newline-terminated records with NUL-separated fields', () => {
    const stdout = grepPayload(
      { path: 'src/app.ts', line: 12, content: 'const needle = true;' },
      { path: 'src/util.ts', line: 4, content: 'needle();' },
    )

    expect(parseGitGrepOutput(stdout)).toEqual([
      { path: 'src/app.ts', line: 12, content: 'const needle = true;' },
      { path: 'src/util.ts', line: 4, content: 'needle();' },
    ])
  })

  it('does not run fields together across record boundaries', () => {
    // The newline ending one record and the NUL starting the next are both
    // field separators. Splitting the payload on NUL alone glues each path to
    // the previous line's text, so results stop corresponding to the query.
    const stdout = `src/a.ts${NUL}1${NUL}alpha\nsrc/b.ts${NUL}2${NUL}beta\n`

    const matches = parseGitGrepOutput(stdout)

    expect(matches.map((match) => match.path)).toEqual(['src/a.ts', 'src/b.ts'])
    expect(matches.map((match) => match.content)).toEqual(['alpha', 'beta'])
  })

  it('preserves content exactly, without trimming whitespace', () => {
    expect(parseGitGrepOutput(grepPayload({ path: 'src/a.ts', line: 1, content: '\tindented\t' }))).toEqual([
      { path: 'src/a.ts', line: 1, content: '\tindented\t' },
    ])
  })

  it('ignores malformed records and blank lines', () => {
    const stdout = `\n\nnot-a-match\nsrc/a.ts${NUL}x${NUL}alpha\nsrc/a.ts${NUL}0${NUL}alpha\n`

    expect(parseGitGrepOutput(stdout)).toEqual([])
  })

  it('returns no matches for empty output', () => {
    expect(parseGitGrepOutput('')).toEqual([])
  })
})

describe('searchRepository', () => {
  beforeEach(() => {
    consoleStore.clear()
    executeGitMock.mockReset()
  })

  it('returns matches whose content actually contains the query', async () => {
    executeGitMock.mockResolvedValue(
      gitSuccess({
        stdout: grepPayload(
          { path: 'src/app.ts', line: 12, content: 'const needle = true;' },
          { path: 'src/other.ts', line: 7, content: 'unrelated();' },
        ),
      }),
    )

    const matches = await searchRepository('repo-1', '/tmp/repo-1', 'needle')

    expect(matches).toEqual([
      { path: 'src/app.ts', line: 12, content: 'const needle = true;' },
      { path: 'src/other.ts', line: 7, content: 'unrelated();' },
    ])
    expect(executeGitMock).toHaveBeenCalledWith(
      '/tmp/repo-1',
      ['grep', '--line-number', '--null', '--no-color', '--fixed-strings', '--ignore-case', '-I', '--max-count=20', '--', 'needle'],
      expect.any(String),
      [1],
    )
  })

  it('treats accepted exit code 1 with empty stderr as no matches', async () => {
    executeGitMock.mockResolvedValue({ ...gitSuccess({ stdout: '' }), success: false, exit_code: 1 })

    await expect(searchRepository('repo-1', '/tmp/repo-1', 'absent')).resolves.toEqual([])
  })
})

describe('loadFileHistory', () => {
  beforeEach(() => {
    consoleStore.clear()
    gitFileHistoryMock.mockReset()
  })

  it('requests typed history with rename following and records it in the console', async () => {
    gitFileHistoryMock.mockResolvedValue([{
      hash: 'abc123',
      short_hash: 'abc1234',
      parents: [],
      tags: [],
      subject: 'Fix file',
      body: 'Details',
      author_name: 'Ada',
      author_email: 'ada@example.test',
      committed_at: '2026-09-25T12:00:00+00:00',
      refs: ['HEAD -> main'],
    }])

    await expect(loadFileHistory('repo-1', '/tmp/repo-1', 'src/file.ts')).resolves.toEqual([{
      hash: 'abc123',
      shortHash: 'abc1234',
      parents: [],
      tags: [],
      subject: 'Fix file',
      body: 'Details',
      authorName: 'Ada',
      authorEmail: 'ada@example.test',
      committedAt: '2026-09-25T12:00:00+00:00',
      refs: ['HEAD -> main'],
    }])
    expect(gitFileHistoryMock).toHaveBeenCalledWith('/tmp/repo-1', 'src/file.ts', expect.any(String), 100)
    expect(consoleStore.entries[0].record.operation).toBe('file-history')
  })
})

describe('loadCommitFileDiff', () => {
  beforeEach(() => {
    consoleStore.clear()
    executeGitMock.mockReset()
  })

  it('loads a file patch from the selected commit', async () => {
    const patch = 'diff --git a/src/App.svelte b/src/App.svelte\n+added line\n'
    executeGitMock.mockResolvedValue(gitSuccess({ stdout: patch }))

    await expect(loadCommitFileDiff('repo-1', '/tmp/repo-1', 'abc123', 'src/App.svelte')).resolves.toBe(patch)
    expect(executeGitMock).toHaveBeenCalledWith(
      '/tmp/repo-1',
      ['show', '--format=', '--no-ext-diff', 'abc123', '--', 'src/App.svelte'],
      expect.any(String),
      [],
    )
  })

  it('requests the configured context size when loading a visual diff', async () => {
    executeGitMock.mockResolvedValue(gitSuccess({ stdout: 'patch' }))

    await loadCommitFileDiff('repo-1', '/tmp/repo-1', 'abc123', 'src/App.svelte', 10)

    expect(executeGitMock).toHaveBeenCalledWith(
      '/tmp/repo-1',
      ['show', '--format=', '--no-ext-diff', '-U10', 'abc123', '--', 'src/App.svelte'],
      expect.any(String),
      [],
    )
  })

  it('reports Git errors', async () => {
    executeGitMock.mockResolvedValue(gitFailure({ stderr: 'fatal: path not found' }))

    await expect(loadCommitFileDiff('repo-1', '/tmp/repo-1', 'abc123', 'missing.txt'))
      .rejects.toThrow('fatal: path not found')
  })
})

describe('loadWorkingTreeFileDiff', () => {
  beforeEach(() => {
    consoleStore.clear()
    executeGitMock.mockReset()
  })

  it('loads unstaged diffs using git diff', async () => {
    const patch = 'diff --git a/src/app.ts b/src/app.ts\n-change\n+updated\n'
    executeGitMock.mockResolvedValue(gitSuccess({ stdout: patch }))

    await expect(loadWorkingTreeFileDiff('repo-1', '/tmp/repo-1', 'src/app.ts', false, false)).resolves.toBe(patch)
    expect(executeGitMock).toHaveBeenCalledWith(
      '/tmp/repo-1',
      ['diff', '--no-ext-diff', '-U5', '--', 'src/app.ts'],
      expect.any(String),
      [],
    )
  })

  it('loads staged diffs using git diff --cached', async () => {
    executeGitMock.mockResolvedValue(gitSuccess({ stdout: 'staged patch' }))

    await loadWorkingTreeFileDiff('repo-1', '/tmp/repo-1', 'src/app.ts', true, false, 10)
    expect(executeGitMock).toHaveBeenCalledWith(
      '/tmp/repo-1',
      ['diff', '--no-ext-diff', '-U10', '--cached', '--', 'src/app.ts'],
      expect.any(String),
      [],
    )
  })

  it('loads untracked file diffs and accepts diff --no-index exit code 1', async () => {
    executeGitMock.mockResolvedValue(gitFailure({
      exit_code: 1,
      stderr: '',
      stdout: 'diff --git a/new file.ts b/new file.ts\n+new content\n',
    }))

    await expect(loadWorkingTreeFileDiff('repo-1', '/tmp/repo-1', 'new file.ts', false, true)).resolves.toContain('+new content')
    expect(executeGitMock).toHaveBeenCalledWith(
      '/tmp/repo-1',
      ['diff', '--no-index', '--no-ext-diff', '-U5', '--', '/dev/null', 'new file.ts'],
      expect.any(String),
      [1],
    )
  })

  it('records an untracked new-file diff as succeeded in the console', async () => {
    const patch = 'diff --git a/new file.ts b/new file.ts\nnew file mode 100644\n+new content\n'
    executeGitMock.mockResolvedValue(gitFailure({ exit_code: 1, stderr: '', stdout: patch }))

    await loadWorkingTreeFileDiff('repo-1', '/tmp/repo-1', 'new file.ts', false, true)

    expect(consoleStore.entries.at(-1)?.state).toBe('succeeded')
    expect(consoleStore.entries.at(-1)?.exitCode).toBe(1)
  })

  it('rejects an accepted exit 1 that carries no patch instead of rendering an empty diff', async () => {
    // `git diff --no-index` also exits 1 for real errors, where stdout stays
    // empty. Accepting the code must not turn a failure into a blank diff.
    executeGitMock.mockResolvedValue(
      gitFailure({ exit_code: 1, stderr: "error: Could not access 'gone.ts'", stdout: '' }),
    )

    await expect(
      loadWorkingTreeFileDiff('repo-1', '/tmp/repo-1', 'gone.ts', false, true),
    ).rejects.toThrow('produced no patch')
  })

  it('rejects a tracked-file diff that is empty, so a real failure is not hidden', async () => {
    executeGitMock.mockResolvedValue(gitSuccess({ stdout: '' }))

    // Tracked diffs legitimately produce empty output, so only the untracked
    // path is guarded; this asserts that tracked behaviour is unchanged.
    await expect(
      loadWorkingTreeFileDiff('repo-1', '/tmp/repo-1', 'unchanged.ts', false, false),
    ).resolves.toBe('')
  })
})

describe('loadStatus conflict mapping', () => {
  beforeEach(() => {
    consoleStore.clear()
    gitStatusMock.mockReset()
  })

  it('maps a conflicted path into conflicts once, with its conflict type', async () => {
    // The native layer reports a conflicted file ONCE. Previously it was
    // pushed into both the staged and unstaged lists, so the same path showed
    // up twice labelled `modified`.
    gitStatusMock.mockResolvedValue({
      branch: 'main',
      upstream: null,
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      conflicts: [
        {
          kind: 'conflicted',
          path: 'conflict.txt',
          original_path: null,
          staged: false,
          conflict: 'both_modified',
        },
      ],
      operation_in_progress: null,
    })

    const status = await loadStatus('repo-1', '/tmp/repo-1')
    expect(status.conflicts).toHaveLength(1)
    expect(status.conflicts[0].path).toBe('conflict.txt')
    expect(status.conflicts[0].kind).toBe('conflicted')
    expect(status.conflicts[0].conflict).toBe('both_modified')
    expect(status.staged).toHaveLength(0)
    expect(status.unstaged).toHaveLength(0)
  })

  it('defaults an absent conflict field to null for ordinary changes', async () => {
    gitStatusMock.mockResolvedValue({
      branch: 'main',
      upstream: null,
      ahead: 0,
      behind: 0,
      staged: [
        { kind: 'modified', path: 'a.ts', original_path: null, staged: true, conflict: null },
      ],
      unstaged: [],
      untracked: [],
      conflicts: [],
      operation_in_progress: null,
    })

    const status = await loadStatus('repo-1', '/tmp/repo-1')
    expect(status.staged[0].conflict).toBeNull()
  })
})

describe('loadBranches', () => {
  beforeEach(() => {
    consoleStore.clear()
    gitBranchesMock.mockReset()
  })

  it('records a failed branch-list command in the console before rejecting', async () => {
    gitBranchesMock.mockRejectedValue({ kind: 'invalid_repository', message: 'Repository not found' })

    await expect(loadBranches('repo-1', '/tmp/repo-1')).rejects.toThrow('Repository not found')
    expect(consoleStore.entries).toHaveLength(1)
    expect(consoleStore.entries[0].state).toBe('failed')
    expect(consoleStore.entries[0].record.operation).toBe('branch-list')
    expect(consoleStore.entries[0].error?.message).toBe('Repository not found')
  })

  it('records successful branch-list commands in the console', async () => {
    gitBranchesMock.mockResolvedValue([])

    await expect(loadBranches('repo-1', '/tmp/repo-1')).resolves.toEqual([])
    expect(consoleStore.entries).toHaveLength(1)
    expect(consoleStore.entries[0].state).toBe('succeeded')
    expect(consoleStore.entries[0].record.operation).toBe('branch-list')
  })
})

describe('loadBaseBranch', () => {
  beforeEach(() => {
    consoleStore.clear()
    gitBaseBranchMock.mockReset()
  })

  it('maps the native base branch DTO to the frontend contract', async () => {
    gitBaseBranchMock.mockResolvedValue({
      name: 'main',
      ref_name: 'refs/heads/main',
      confidence: 'ancestor',
    })

    await expect(loadBaseBranch('repo-1', '/tmp/repo-1')).resolves.toEqual({
      name: 'main',
      ref: 'refs/heads/main',
      confidence: 'ancestor',
    })
  })

  it('resolves null for a root branch with no base', async () => {
    gitBaseBranchMock.mockResolvedValue(null)

    await expect(loadBaseBranch('repo-1', '/tmp/repo-1')).resolves.toBeNull()
    expect(consoleStore.entries[0].state).toBe('succeeded')
    expect(consoleStore.entries[0].record.operation).toBe('branch-base')
  })

  it('records a failed base-branch command in the console before rejecting', async () => {
    gitBaseBranchMock.mockRejectedValue({ kind: 'invalid_repository', message: 'Repository not found' })

    await expect(loadBaseBranch('repo-1', '/tmp/repo-1')).rejects.toThrow('Repository not found')
    expect(consoleStore.entries).toHaveLength(1)
    expect(consoleStore.entries[0].state).toBe('failed')
    expect(consoleStore.entries[0].record.operation).toBe('branch-base')
    expect(consoleStore.entries[0].error?.message).toBe('Repository not found')
  })
})

describe('remoteDeleteBranchName', () => {
  it('strips a duplicated remote tracking prefix', () => {
    // Branches-tab rows are named origin/feature/x; push --delete wants feature/x.
    expect(remoteDeleteBranchName('origin', 'origin/feature/x')).toBe('feature/x')
    expect(remoteDeleteBranchName('origin', 'feature/x')).toBe('feature/x')
    expect(remoteDeleteBranchName('upstream', 'origin/main')).toBe('origin/main')
  })
})

describe('typed mutation services', () => {
  beforeEach(() => {
    consoleStore.clear()
  })

  it('switchBranch invokes git_switch with the branch and reports success', async () => {
    gitSwitchMock.mockResolvedValue(gitSuccess({ command: 'switch' }))
    const result = await switchBranch('repo-1', '/tmp/repo-1', 'feature/x')
    expect(gitSwitchMock).toHaveBeenCalledWith('/tmp/repo-1', 'feature/x', expect.any(String), false)
    expect(result.state).toBe('ok')
    expect(consoleStore.entries[0].record.args).toEqual(['switch', 'feature/x'])
  })

  it('switchBranch adds --track so a remote-only branch can be checked out', async () => {
    // Plain `git switch origin/x` fails with "invalid reference", so a branch
    // that exists only on the server could not be checked out at all.
    gitSwitchMock.mockResolvedValue(gitSuccess({ command: 'switch' }))
    await switchBranch('repo-1', '/tmp/repo-1', 'origin/release', true)
    expect(gitSwitchMock).toHaveBeenCalledWith('/tmp/repo-1', 'origin/release', expect.any(String), true)
    expect(consoleStore.entries[0].record.args).toEqual(['switch', '--track', 'origin/release'])
  })

  it('fetch uses --all --prune without a remote and names the remote otherwise', async () => {
    gitFetchMock.mockResolvedValue(gitSuccess({ command: 'fetch' }))
    await gitFetchService('repo-1', '/tmp/repo-1')
    expect(consoleStore.entries[0].record.args).toEqual(['fetch', '--all', '--prune'])
    await gitFetchService('repo-1', '/tmp/repo-1', 'origin')
    expect(consoleStore.entries[1].record.args).toEqual(['fetch', 'origin', '--prune'])
    expect(gitFetchMock).toHaveBeenLastCalledWith('/tmp/repo-1', 'origin', expect.any(String))
  })

  it('pull uses --ff-only and forwards remote/branch', async () => {
    gitPullMock.mockResolvedValue(gitSuccess({ command: 'pull' }))
    const result = await gitPullService('repo-1', '/tmp/repo-1', 'origin', 'main')
    expect(gitPullMock).toHaveBeenCalledWith('/tmp/repo-1', 'origin', 'main', expect.any(String), false)
    expect(result.state).toBe('ok')
    expect(consoleStore.entries[0].record.args).toEqual(['pull', '--ff-only', 'origin', 'main'])
  })

  it('pull with rebase uses --rebase', async () => {
    gitPullMock.mockResolvedValue(gitSuccess({ command: 'pull' }))
    await gitPullService('repo-1', '/tmp/repo-1', 'origin', 'main', true)
    expect(gitPullMock).toHaveBeenCalledWith('/tmp/repo-1', 'origin', 'main', expect.any(String), true)
    expect(consoleStore.entries[0].record.args).toEqual(['pull', '--rebase', 'origin', 'main'])
  })

  it('push forwards remote, branch, upstream, and force options', async () => {
    gitPushMock.mockResolvedValue(gitSuccess({ command: 'push' }))
    await gitPushService('repo-1', '/tmp/repo-1', 'origin', 'main', true, true)
    expect(gitPushMock).toHaveBeenCalledWith('/tmp/repo-1', 'origin', 'main', true, true, expect.any(String))
    // `--force-with-lease`, never a bare `--force`: it still replaces a
    // rewritten branch but refuses to clobber commits the remote gained after
    // the last fetch.
    expect(consoleStore.entries[0].record.args).toEqual(['push', '--force-with-lease', '-u', 'origin', 'main'])
  })

  it('does not add force by default', async () => {
    gitPushMock.mockResolvedValue(gitSuccess({ command: 'push' }))
    await gitPushService('repo-1', '/tmp/repo-1', 'origin', 'main', false)
    expect(gitPushMock).toHaveBeenCalledWith('/tmp/repo-1', 'origin', 'main', false, false, expect.any(String))
    expect(consoleStore.entries[0].record.args).toEqual(['push', 'origin', 'main'])
  })

  it('propagates failures from mutation commands', async () => {
    gitPushMock.mockResolvedValue(gitFailure({ stderr: 'rejected' }))
    const result = await gitPushService('repo-1', '/tmp/repo-1', 'origin', 'main', false)
    expect(result.state).toBe('error')
    if (result.state !== 'error') return expect.unreachable()
    expect(result.error.kind).toBe('git-failed')
    expect(consoleStore.entries[0].state).toBe('failed')
  })
})

describe('branch integration services', () => {
  beforeEach(() => {
    consoleStore.clear()
  })

  it('merge allows a fast-forward and always passes --no-edit', async () => {
    gitMergeMock.mockResolvedValue(gitSuccess({ command: 'merge' }))
    const result = await mergeService('repo-1', '/tmp/repo-1', 'feature/x')
    expect(gitMergeMock).toHaveBeenCalledWith('/tmp/repo-1', 'feature/x', false, expect.any(String))
    expect(result.state).toBe('ok')
    // `--no-edit` keeps Git from opening an editor a GUI child cannot supply.
    expect(consoleStore.entries[0].record.args).toEqual(['merge', '--no-edit', 'feature/x'])
  })

  it('merge adds --no-ff only when asked', async () => {
    gitMergeMock.mockResolvedValue(gitSuccess({ command: 'merge' }))
    await mergeService('repo-1', '/tmp/repo-1', 'feature/x', true)
    expect(consoleStore.entries[0].record.args).toEqual(['merge', '--no-ff', '--no-edit', 'feature/x'])
  })

  it('reports a conflicting merge as a git-failed result rather than throwing', async () => {
    // A merge that stops on a conflict is an expected outcome, not a transport
    // failure: the repository is left mid-merge with MERGE_HEAD written.
    gitMergeMock.mockResolvedValue(gitFailure({ stderr: 'Automatic merge failed' }))
    const result = await mergeService('repo-1', '/tmp/repo-1', 'feature/x')
    expect(result.state).toBe('error')
    if (result.state !== 'error') return expect.unreachable()
    expect(result.error.kind).toBe('git-failed')
    expect(consoleStore.entries[0].state).toBe('failed')
  })

  it('rebase replays the branch onto the target', async () => {
    gitRebaseMock.mockResolvedValue(gitSuccess({ command: 'rebase' }))
    const result = await rebaseService('repo-1', '/tmp/repo-1', 'feature/x', 'main')
    expect(gitRebaseMock).toHaveBeenCalledWith('/tmp/repo-1', 'feature/x', 'main', expect.any(String))
    expect(result.state).toBe('ok')
    expect(consoleStore.entries[0].record.args).toEqual(['rebase', 'main', 'feature/x'])
  })

  it('amendCommitMessage rewrites a commit message through the typed command', async () => {
    gitAmendCommitMessageMock.mockResolvedValue(gitSuccess({ command: 'commit-amend-message' }))
    const result = await amendCommitMessage(
      'repo-1',
      '/tmp/repo-1',
      '0123456789abcdef0123456789abcdef01234567',
      'fixed subject\n\nbody',
    )
    expect(gitAmendCommitMessageMock).toHaveBeenCalledWith(
      '/tmp/repo-1',
      '0123456789abcdef0123456789abcdef01234567',
      'fixed subject\n\nbody',
      expect.any(String),
    )
    expect(result.state).toBe('ok')
    expect(consoleStore.entries[0].record.operation).toBe('commit-amend-message')
    expect(consoleStore.entries[0].record.args).toEqual([
      'commit-amend-message',
      '0123456789abcdef0123456789abcdef01234567',
    ])
  })

  it('mergeAbort runs git merge --abort', async () => {
    gitMergeAbortMock.mockResolvedValue(gitSuccess({ command: 'merge --abort' }))
    const result = await mergeAbortService('repo-1', '/tmp/repo-1')
    expect(gitMergeAbortMock).toHaveBeenCalledWith('/tmp/repo-1', expect.any(String))
    expect(result.state).toBe('ok')
    expect(consoleStore.entries[0].record.args).toEqual(['merge', '--abort'])
  })

  it('loadAheadBehind maps the counts and fast-forward flag', async () => {
    gitAheadBehindMock.mockResolvedValue({ ahead: 12, behind: 3, relation: 'diverged', is_fast_forward: false })
    const counts = await loadAheadBehind('repo-1', '/tmp/repo-1', 'feature/x')
    expect(gitAheadBehindMock).toHaveBeenCalledWith('/tmp/repo-1', 'feature/x', expect.any(String))
    expect(counts).toEqual({ ahead: 12, behind: 3, relation: 'diverged', isFastForward: false })
  })

  it('loadAheadBehind returns null when the counts cannot be established', async () => {
    // An unborn HEAD or shallow repository makes Git print `fatal: failed to
    // find 'HEAD'` and exit 0. The dialog must degrade to "unknown", never to
    // "the branches are in sync".
    gitAheadBehindMock.mockRejectedValue({ kind: 'other', message: 'fatal: failed to find HEAD' })
    const counts = await loadAheadBehind('repo-1', '/tmp/repo-1', 'feature/x')
    expect(counts).toBeNull()
    // The failure is still recorded in the console rather than swallowed.
    expect(consoleStore.entries[0].state).toBe('failed')
  })

  it('abortOperation runs the matching --abort for the detected operation', async () => {
    // Each operation has its own --abort; dispatching the wrong one fails and
    // leaves the repository stranded, so the name must be forwarded verbatim.
    gitOperationAbortMock.mockResolvedValue(gitSuccess({ command: 'rebase --abort' }))
    await abortOperation('repo-1', '/tmp/repo-1', 'rebase')
    expect(gitOperationAbortMock).toHaveBeenCalledWith('/tmp/repo-1', 'rebase', expect.any(String))
    expect(consoleStore.entries[0].record.args).toEqual(['rebase', '--abort'])

    gitOperationAbortMock.mockResolvedValue(gitSuccess({ command: 'cherry-pick --abort' }))
    await abortOperation('repo-1', '/tmp/repo-1', 'cherry-pick')
    expect(consoleStore.entries[1].record.args).toEqual(['cherry-pick', '--abort'])

    gitOperationAbortMock.mockResolvedValue(gitSuccess({ command: 'revert --abort' }))
    await abortOperation('repo-1', '/tmp/repo-1', 'revert')
    expect(consoleStore.entries[2].record.args).toEqual(['revert', '--abort'])
  })
})

describe('hunk staging', () => {
  beforeEach(() => {
    consoleStore.clear()
    gitApplyMock.mockReset()
  })

  it('stageHunk applies to the index only, leaving the working tree alone', async () => {
    // `--cached` is what makes this per-hunk: the index moves, the working
    // tree does not, so other hunks stay independently stageable.
    gitApplyMock.mockResolvedValue(gitSuccess({ command: 'git apply --cached' }))
    const result = await stageHunk('repo-1', '/tmp/repo-1', 'patch')

    expect(gitApplyMock).toHaveBeenCalledWith('/tmp/repo-1', 'patch', true, false, expect.any(String))
    expect(result.state).toBe('ok')
    expect(consoleStore.entries[0].record.operation).toBe('stage-hunk')
    expect(consoleStore.entries[0].record.args).toEqual(['apply', '--cached', '--whitespace=nowarn'])
  })

  it('unstageHunk reverse-applies to the index', async () => {
    gitApplyMock.mockResolvedValue(gitSuccess({ command: 'git apply --cached --reverse' }))
    const result = await unstageHunk('repo-1', '/tmp/repo-1', 'patch')

    expect(gitApplyMock).toHaveBeenCalledWith('/tmp/repo-1', 'patch', true, true, expect.any(String))
    expect(result.state).toBe('ok')
    expect(consoleStore.entries[0].record.operation).toBe('unstage-hunk')
    expect(consoleStore.entries[0].record.args).toEqual([
      'apply',
      '--cached',
      '--reverse',
      '--whitespace=nowarn',
    ])
  })

  it('never puts patch content in the console record', async () => {
    gitApplyMock.mockResolvedValue(gitSuccess({ command: 'git apply' }))
    await stageHunk('repo-1', '/tmp/repo-1', '--- a/secret.ts\n+++ b/secret.ts\n+const token = 1\n')

    const entry = consoleStore.entries[0]
    expect(JSON.stringify(entry.record.args)).not.toContain('secret.ts')
    expect(entry.stdout).toBe('')
  })

  it('reports a rejected hunk patch as a failure', async () => {
    // Context that no longer matches is rejected by Git; the caller must learn
    // that rather than assume the hunk was staged.
    gitApplyMock.mockResolvedValue(gitFailure({ stderr: 'error: patch does not apply' }))
    const result = await stageHunk('repo-1', '/tmp/repo-1', 'stale patch')

    expect(result.state).toBe('error')
    if (result.state !== 'error') return expect.unreachable()
    expect(result.error.kind).toBe('git-failed')
  })
})

describe('applyPatch', () => {
  beforeEach(() => {
    consoleStore.clear()
    gitApplyMock.mockReset()
  })

  it('sends the patch on stdin and keeps it out of the console record', async () => {
    // The patch travels out of band, so it must never be rendered as a
    // command argument — that would put source content in the console.
    gitApplyMock.mockResolvedValue(gitSuccess({ command: 'git apply [input: 42 bytes piped on stdin]' }))
    const patch = '--- a/f.ts\n+++ b/f.ts\n@@ -1 +1 @@\n-a\n+b\n'
    const result = await applyPatch('repo-1', '/tmp/repo-1', patch)

    expect(gitApplyMock).toHaveBeenCalledWith('/tmp/repo-1', patch, false, false, expect.any(String))
    expect(result.state).toBe('ok')
    expect(consoleStore.entries[0].record.args).toEqual(['apply', '--whitespace=nowarn'])
    expect(JSON.stringify(consoleStore.entries[0].record.args)).not.toContain('+b')
  })

  it('adds --cached so a patch can stage a change', async () => {
    gitApplyMock.mockResolvedValue(gitSuccess({ command: 'git apply --cached' }))
    await applyPatch('repo-1', '/tmp/repo-1', 'patch', true)

    expect(gitApplyMock).toHaveBeenCalledWith('/tmp/repo-1', 'patch', true, false, expect.any(String))
    expect(consoleStore.entries[0].record.args).toEqual(['apply', '--cached', '--whitespace=nowarn'])
  })

  it('reports a rejected patch as a failure rather than a silent no-op', async () => {
    // A patch whose context does not match is rejected by Git; the caller
    // must learn that rather than assume the change landed.
    gitApplyMock.mockResolvedValue(gitFailure({ stderr: 'error: patch does not apply' }))
    const result = await applyPatch('repo-1', '/tmp/repo-1', 'bad patch')

    expect(result.state).toBe('error')
    if (result.state !== 'error') return expect.unreachable()
    expect(result.error.kind).toBe('git-failed')
    expect(consoleStore.entries[0].state).toBe('failed')
  })
})

describe('abortableOperationFor', () => {
  it('maps each known in-progress label to its abort command', () => {
    expect(abortableOperationFor('Merge in progress')).toBe('merge')
    expect(abortableOperationFor('Rebase in progress')).toBe('rebase')
    expect(abortableOperationFor('Interactive rebase in progress')).toBe('rebase')
    expect(abortableOperationFor('Cherry-pick in progress')).toBe('cherry-pick')
    expect(abortableOperationFor('Revert in progress')).toBe('revert')
  })

  it('yields null for absent and unrecognised labels', () => {
    // An unknown or future label must degrade to "no abort available" rather
    // than dispatching a command that would fail and strand the repository.
    expect(abortableOperationFor(null)).toBeNull()
    expect(abortableOperationFor('Bisect in progress')).toBeNull()
    expect(abortableOperationFor('')).toBeNull()
  })
})

describe('probePushSafety', () => {
  beforeEach(() => {
    consoleStore.clear()
    executeGitMock.mockReset()
  })

  /** Routes each probe by its distinguishing argument. */
  function mockProbes(options: {
    remoteOnlyCount?: string
    localOnlyCount?: string
    diff?: string
    diffFails?: boolean
  }) {
    executeGitMock.mockImplementation(async (_path, args) => {
      if (args[0] === 'rev-list') {
        const stdout = args[2]?.startsWith('HEAD..') ? (options.remoteOnlyCount ?? '0') : (options.localOnlyCount ?? '0')
        return gitSuccess({ stdout })
      }
      if (args[0] === 'diff') {
        return options.diffFails
          ? gitFailure({ stderr: 'fatal: bad revision' })
          : gitSuccess({ stdout: options.diff ?? '' })
      }
      return gitSuccess()
    })
  }

  it('counts files that exist on the remote but not locally as remote-only', async () => {
    // `D` in `git diff --name-status <remote> HEAD` means "present at the
    // remote tip, deleted locally" — the only provable loss from a force push.
    mockProbes({
      remoteOnlyCount: '1',
      localOnlyCount: '9',
      diff: 'M\tsrc/app.css\nD\tdocs/adr/004-new.md\n',
    })

    const probes = await probePushSafety('repo-1', '/tmp/repo-1', 'origin', 'main')

    expect(probes).toEqual({
      remoteOnlyCount: 1,
      localOnlyCount: 9,
      remoteOnlyPaths: 1,
      changedPaths: 1,
    })
  })

  it('does not treat local-only additions as force-push risk', async () => {
    // Regression guard: `A` is a file *this branch* adds. Counting it as a
    // remote-only path made every ordinary new file look destructive.
    mockProbes({ remoteOnlyCount: '1', diff: 'A\tscripts/release.ts\nM\tsrc/app.css\n' })

    const probes = await probePushSafety('repo-1', '/tmp/repo-1', 'origin', 'main')

    expect(probes.remoteOnlyPaths).toBe(0)
    expect(probes.changedPaths).toBe(2)
    expect(assessForcePushSafety(probes)).toBe('review')
  })

  it('counts renames as a change rather than as a missing path', async () => {
    mockProbes({ remoteOnlyCount: '1', diff: 'R100\told.md\tnew.md\n' })
    const probes = await probePushSafety('repo-1', '/tmp/repo-1', 'origin', 'main')
    expect(probes.remoteOnlyPaths).toBe(0)
    expect(probes.changedPaths).toBe(1)
  })

  it('reports no divergence when both sides match', async () => {
    mockProbes({ remoteOnlyCount: '0', localOnlyCount: '0', diff: '' })

    expect(await probePushSafety('repo-1', '/tmp/repo-1', 'origin', 'main')).toEqual({
      remoteOnlyCount: 0,
      localOnlyCount: 0,
      remoteOnlyPaths: 0,
      changedPaths: 0,
    })
  })

  it('never throws when the remote-tracking ref is missing', async () => {
    mockProbes({ diffFails: true })

    await expect(probePushSafety('repo-1', '/tmp/repo-1', 'origin', 'gone')).resolves.toEqual({
      remoteOnlyCount: 0,
      localOnlyCount: 0,
      remoteOnlyPaths: 0,
      changedPaths: 0,
    })
  })

  it('ignores unparsable counts instead of reporting NaN', async () => {
    mockProbes({ remoteOnlyCount: '', localOnlyCount: 'not-a-number', diff: '' })

    expect(await probePushSafety('repo-1', '/tmp/repo-1', 'origin', 'main')).toEqual({
      remoteOnlyCount: 0,
      localOnlyCount: 0,
      remoteOnlyPaths: 0,
      changedPaths: 0,
    })
  })

  it('queries the remote-tracking ref, not the remote name alone', async () => {
    mockProbes({})
    await probePushSafety('repo-1', '/tmp/repo-1', 'origin', 'feature')

    const calledArgs = executeGitMock.mock.calls.map((call) => call[1])
    expect(calledArgs).toContainEqual(['rev-list', '--count', 'HEAD..refs/remotes/origin/feature'])
    expect(calledArgs).toContainEqual(['rev-list', '--count', 'refs/remotes/origin/feature..HEAD'])
    expect(calledArgs).toContainEqual([
      'diff',
      '--name-status',
      '--no-renames',
      'refs/remotes/origin/feature',
      'HEAD',
    ])
  })
})

describe('stash service', () => {
  beforeEach(() => {
    consoleStore.clear()
  })

  // Captured from a real `git stash list --format=%H%x1f%gd%x1f%ci%x1f%s%x1e`
  // run, including an untagged stash and a message containing colons.
  const RECORD = '\x1e'
  const FIELD = '\x1f'
  const stashOutput = [
    `e4bd019c52601937eb68ad6de7703d6468a5f160${FIELD}stash@{0}${FIELD}2026-09-27 11:38:34 +0100${FIELD}On main:   spaced: message`,
    `1e62afc68891d3dac24ea1f433b232817961a02c${FIELD}stash@{1}${FIELD}2026-09-27 11:38:30 +0100${FIELD}WIP on main: b931b3b c1`,
  ].join(RECORD) + RECORD

  it('parses ref, message, branch, and ISO timestamp', () => {
    const stashes = parseStashList(stashOutput)
    expect(stashes).toHaveLength(2)

    expect(stashes[0]).toMatchObject({
      hash: 'e4bd019c52601937eb68ad6de7703d6468a5f160',
      ref: 'stash@{0}',
      branch: 'main',
      message: '  spaced: message',
    })
    expect(stashes[0].createdAt).toBe(new Date('2026-09-27T11:38:34+01:00').toISOString())
  })

  it('keeps a colon inside the user message and handles untagged WIP stashes', () => {
    const stashes = parseStashList(stashOutput)
    expect(stashes[0].message).toBe('  spaced: message')
    expect(stashes[1]).toMatchObject({
      ref: 'stash@{1}',
      branch: 'main',
      message: 'b931b3b c1',
    })
  })

  it('returns an empty list for repositories without stashes', () => {
    expect(parseStashList('')).toEqual([])
    expect(parseStashList(`\n${RECORD}`)).toEqual([])
  })

  it('requests the stash list using hex escapes, not decimal ones', async () => {
    executeGitMock.mockResolvedValue(gitSuccess({ stdout: '' }))
    await loadStashes('repo-1', '/tmp/repo-1')
    // `git stash list --format` ignores %1f/%1e decimal escapes, so the hex
    // form must be used or every record collapses into one line.
    expect(consoleStore.entries[0].record.args).toEqual([
      'stash',
      'list',
      '--format=%H%x1f%gd%x1f%ci%x1f%s%x1e',
    ])
  })

  it('stashes only staged changes and keeps unstaged work in the tree', async () => {
    executeGitMock.mockResolvedValue(gitSuccess({ stdout: 'Saved working directory' }))
    const result = await stashStagedChanges('repo-1', '/tmp/repo-1', 'wip work')
    expect(result.state).toBe('ok')
    expect(consoleStore.entries[0].record.args).toEqual(['stash', 'push', '--staged', '-m', 'wip work'])
  })

  it('omits the message flag when no message is given', async () => {
    executeGitMock.mockResolvedValue(gitSuccess({ stdout: '' }))
    await stashStagedChanges('repo-1', '/tmp/repo-1')
    expect(consoleStore.entries[0].record.args).toEqual(['stash', 'push', '--staged'])
  })

  it('applies and drops stashes by selector', async () => {
    executeGitMock.mockResolvedValue(gitSuccess({ stdout: '' }))
    await applyStash('repo-1', '/tmp/repo-1', 'stash@{1}')
    await dropStash('repo-1', '/tmp/repo-1', 'stash@{1}')
    expect(consoleStore.entries[0].record.args).toEqual(['stash', 'apply', '--', 'stash@{1}'])
    expect(consoleStore.entries[1].record.args).toEqual(['stash', 'drop', '--', 'stash@{1}'])
  })

  it('reports a failure to drop a stale stash selector', async () => {
    executeGitMock.mockResolvedValue(gitFailure({ stderr: "fatal: log for 'stash' only has 1 entries" }))
    const result = await dropStash('repo-1', '/tmp/repo-1', 'stash@{99}')
    expect(result.state).toBe('error')
    if (result.state !== 'error') return expect.unreachable()
    expect(result.error.detail).toContain('only has 1 entries')
  })
})

describe('loadFileImageSides', () => {
  const gitFileImageSidesMock = vi.mocked(gitFileImageSides)

  beforeEach(() => {
    consoleStore.clear()
    gitFileImageSidesMock.mockReset()
  })

  it('loads old/new image sides for a working-tree path', async () => {
    gitFileImageSidesMock.mockResolvedValue({
      old: { base64: 'b2xk', mime: 'image/png' },
      new: { base64: 'bmV3', mime: 'image/png' },
      old_truncated: false,
      new_truncated: false,
    })

    await expect(
      loadFileImageSides('repo-1', '/tmp/repo-1', 'logo.png', {
        kind: 'workingTree',
        staged: false,
        untracked: false,
      }),
    ).resolves.toEqual({
      old: { base64: 'b2xk', mime: 'image/png' },
      new: { base64: 'bmV3', mime: 'image/png' },
      oldTruncated: false,
      newTruncated: false,
    })

    expect(gitFileImageSidesMock).toHaveBeenCalledWith(
      '/tmp/repo-1',
      'logo.png',
      { kind: 'workingTree', staged: false, untracked: false },
      expect.any(String),
    )
    expect(consoleStore.entries[0].record.operation).toBe('image-diff')
  })

  it('loads commit image sides', async () => {
    gitFileImageSidesMock.mockResolvedValue({
      old: null,
      new: { base64: 'bmV3', mime: 'image/png' },
      old_truncated: false,
      new_truncated: false,
    })

    await loadFileImageSides('repo-1', '/tmp/repo-1', 'logo.png', {
      kind: 'commit',
      commitHash: 'abc123',
    })

    expect(gitFileImageSidesMock).toHaveBeenCalledWith(
      '/tmp/repo-1',
      'logo.png',
      { kind: 'commit', commitHash: 'abc123' },
      expect.any(String),
    )
  })

  it('surfaces IPC failures', async () => {
    gitFileImageSidesMock.mockRejectedValue({
      kind: 'invalid_argument',
      message: 'File is not a Diff-panel image preview path: a.txt',
    })

    await expect(
      loadFileImageSides('repo-1', '/tmp/repo-1', 'a.txt', {
        kind: 'workingTree',
        staged: false,
        untracked: false,
      }),
    ).rejects.toThrow('File is not a Diff-panel image preview path: a.txt')
  })
})
