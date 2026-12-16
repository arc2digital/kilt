/**
 * Component tests for the file-history panel opened from a search result.
 *
 * The panel must behave like the central panel's commit list: rows expand to
 * reveal the files each commit touched, and a commit body is not dumped into
 * the row as a second line of text.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/svelte'
import userEvent from '@testing-library/user-event'
import FileHistoryView from './FileHistoryView.svelte'
import { commitMessageStore } from '../stores/commit-message.svelte'
import { gitFileHistory } from '../tauri'
import type { Commit, Repository } from '../types'

const gitFileHistoryMock = vi.mocked(gitFileHistory)
const executeGitMock = vi.mocked((await import('../tauri')).executeGit)

const repository: Repository = {
  id: 'repo-1',
  path: '/work/alpha',
  name: 'alpha',
  group: null,
  host: null,
} as Repository

/** `loadCommitFiles` reads NUL-delimited paths out of a `git diff-tree`. */
function diffTreeResult(paths: string[]) {
  return {
    command_id: 'cmd-1',
    command: 'history',
    executable: '/usr/bin/git',
    stdout: `${paths.join('\0')}\0`,
    stderr: '',
    exit_code: 0,
    success: true,
    cancelled: false,
    started_at_ms: 1_000,
    duration_ms: 5,
  }
}

/**
 * `gitFileHistory` returns raw snake_case DTOs; the service maps them onto the
 * `Commit` contract the component renders, so fixtures must use the wire shape.
 */
const makeCommitDto = (overrides: Record<string, unknown> = {}) => ({
  hash: 'a'.repeat(40),
  short_hash: 'aaaaaaa',
  parents: [],
  tags: [],
  subject: 'docs: standardize frontend testing guidance',
  body: null,
  author_name: 'Noel da Costa',
  author_email: 'noel@example.com',
  committed_at: '2026-07-31T21:56:26.000Z',
  refs: [],
  ...overrides,
})

describe('FileHistoryView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    commitMessageStore.clear('repo-1', 'a'.repeat(40))
    gitFileHistoryMock.mockResolvedValue([])
  })

  it('names the file once, with the repository location below it', async () => {
    gitFileHistoryMock.mockResolvedValue([makeCommitDto()])
    render(FileHistoryView, { props: { repository, filePath: '.github/skills/refactoring-code/SKILL.md' } })

    // One heading for the subject, one line for where it lives on disk.
    const heading = screen.getByRole('heading', { name: '.github/skills/refactoring-code/SKILL.md' })
    expect(heading).toBeInTheDocument()
    expect(
      screen.getByText('/work/alpha/.github/skills/refactoring-code/SKILL.md'),
    ).toBeInTheDocument()
  })

  it('expands a commit to list the files it changed', async () => {
    const user = userEvent.setup()
    gitFileHistoryMock.mockResolvedValue([makeCommitDto()])
    executeGitMock.mockResolvedValue(diffTreeResult(['.github/skills/refactoring-code/SKILL.md', 'README.md']))
    render(FileHistoryView, { props: { repository, filePath: 'README.md' } })

    const toggle = await screen.findByRole('button', { name: /Expand files for commit aaaaaaa/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')

    await user.click(toggle)

    // Scoped to the expanded list: the header heading carries the same path.
    const files = await screen.findByRole('list')
    expect(within(files).getByText('.github/skills/refactoring-code/SKILL.md')).toBeInTheDocument()
    expect(within(files).getByText('README.md')).toBeInTheDocument()
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
  })

  it('collapses an expanded commit again', async () => {
    const user = userEvent.setup()
    gitFileHistoryMock.mockResolvedValue([makeCommitDto()])
    executeGitMock.mockResolvedValue(diffTreeResult(['README.md']))
    render(FileHistoryView, { props: { repository, filePath: 'README.md' } })

    const toggle = await screen.findByRole('button', { name: /Expand files for commit aaaaaaa/ })
    await user.click(toggle)
    await screen.findByRole('list')

    await user.click(screen.getByRole('button', { name: /Collapse files for commit aaaaaaa/ }))
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
  })

  it('opens the diff for a file listed under an expanded commit', async () => {
    const user = userEvent.setup()
    gitFileHistoryMock.mockResolvedValue([makeCommitDto()])
    executeGitMock.mockResolvedValue(diffTreeResult(['src/app.ts']))
    const onopenfile = vi.fn()
    render(FileHistoryView, { props: { repository, filePath: 'src/app.ts', onopenfile } })

    await user.click(await screen.findByRole('button', { name: /Expand files for commit aaaaaaa/ }))
    await user.click(within(await screen.findByRole('list')).getByRole('link', { name: /src\/app\.ts/ }))

    expect(onopenfile).toHaveBeenCalledWith('a'.repeat(40), 'src/app.ts')
  })

  it('keeps a commit body out of the row and offers it as a tooltip instead', async () => {
    gitFileHistoryMock.mockResolvedValue([
      makeCommitDto({ subject: 'docs: standardize guidance', body: 'Long form rationale here.' }),
    ])
    render(FileHistoryView, { props: { repository, filePath: 'README.md' } })

    // The row's visible line carries only the subject's first line...
    const subject = await screen.findByText('docs: standardize guidance')
    const row = subject.closest('.file-history-commit') as HTMLElement
    const visibleLine = within(row).getByText('docs: standardize guidance')
    expect(visibleLine.classList.contains('commit-subject-line')).toBe(true)
    // ...and the body is not part of it. The body lives in a sibling tooltip
    // (hidden by `.commit-message-tooltip`'s `display: none`), so a long
    // rationale cannot push the row down to a second block of text.
    expect(visibleLine).not.toHaveTextContent('Long form rationale here.')
    expect(within(row).getByRole('tooltip')).toHaveTextContent('Long form rationale here.')
  })

  it('reports when a commit has no files', async () => {
    const user = userEvent.setup()
    gitFileHistoryMock.mockResolvedValue([makeCommitDto()])
    executeGitMock.mockResolvedValue(diffTreeResult([]))
    render(FileHistoryView, { props: { repository, filePath: 'README.md' } })

    await user.click(await screen.findByRole('button', { name: /Expand files for commit aaaaaaa/ }))

    expect(await screen.findByText('No files in this commit.')).toBeInTheDocument()
  })

  it('surfaces an error when the commit files cannot be loaded', async () => {
    const user = userEvent.setup()
    gitFileHistoryMock.mockResolvedValue([makeCommitDto()])
    executeGitMock.mockResolvedValue({ ...diffTreeResult([]), success: false, exit_code: 128, stderr: 'fatal: bad object' })
    render(FileHistoryView, { props: { repository, filePath: 'README.md' } })

    await user.click(await screen.findByRole('button', { name: /Expand files for commit aaaaaaa/ }))

    expect(await screen.findByText(/Unable to load files: .*bad object/)).toBeInTheDocument()
  })

  it('asks to close the history through the header control', async () => {
    const user = userEvent.setup()
    gitFileHistoryMock.mockResolvedValue([makeCommitDto()])
    const onclose = vi.fn()
    render(FileHistoryView, { props: { repository, filePath: 'README.md', onclose } })

    await user.click(screen.getByRole('button', { name: 'Close file history' }))

    expect(onclose).toHaveBeenCalledTimes(1)
  })

  it('reports an empty history rather than an error', async () => {
    gitFileHistoryMock.mockResolvedValue([])
    render(FileHistoryView, { props: { repository, filePath: 'README.md' } })

    expect(await screen.findByText('No history found for this file.')).toBeInTheDocument()
  })
})