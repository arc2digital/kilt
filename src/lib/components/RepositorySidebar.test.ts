/**
 * Component tests for the left repository sidebar: sidebar-tab switching,
 * repository selection, and group rendering.
 *
 * The sidebar reads the singleton `repositoryStore` directly, so these tests
 * drive the store (whose Tauri calls are globally mocked) and assert the
 * rendered output.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/svelte'
import userEvent from '@testing-library/user-event'
import RepositorySidebar from './RepositorySidebar.svelte'
import { repositoryStore } from '../stores/repositories.svelte'
import { emptyWorkspaceState } from '../../testing/tauri-mocks'
import { gitSuccess } from '../../testing/tauri-mocks'
import { executeGit, gitExecutableState, loadWorkspace, saveWorkspace } from '../tauri'

const loadWorkspaceMock = vi.mocked(loadWorkspace)
const gitExecutableStateMock = vi.mocked(gitExecutableState)
const saveWorkspaceMock = vi.mocked(saveWorkspace)
const executeGitMock = vi.mocked(executeGit)

async function resetStore() {
  loadWorkspaceMock.mockClear()
  saveWorkspaceMock.mockClear()
  gitExecutableStateMock.mockClear()
  loadWorkspaceMock.mockResolvedValue(emptyWorkspaceState())
  saveWorkspaceMock.mockResolvedValue(undefined)
  gitExecutableStateMock.mockResolvedValue({ available: true, path: '/usr/bin/git', error: null })
  await repositoryStore.restore()
  await repositoryStore.refreshHealth()
}

function makeProps() {
  return {
    repositories: repositoryStore.repositories,
    groups: repositoryStore.groups,
    selectedRepository: repositoryStore.selected,
    onselect: () => {},
  }
}

describe('RepositorySidebar', () => {
  beforeEach(resetStore)

  it('renders the left sidebar tabs', () => {
    render(RepositorySidebar, { props: makeProps() })
    expect(screen.getByRole('tab', { name: /repositories/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /search/i })).toBeInTheDocument()
  })

  it('collapses and expands without treating the controls as active tabs', async () => {
    const user = userEvent.setup()
    const oncollapse = vi.fn()
    const { rerender } = render(RepositorySidebar, {
      props: { ...makeProps(), oncollapse },
    })

    const collapseButton = screen.getByRole('button', { name: 'Collapse repository sidebar' })
    expect(collapseButton).not.toHaveClass('active')
    expect(collapseButton).not.toHaveAttribute('aria-selected')
    await user.click(collapseButton)
    expect(oncollapse).toHaveBeenCalledTimes(1)

    await rerender({ ...makeProps(), collapsed: true, oncollapse })
    const expandButton = screen.getByRole('button', { name: 'Expand repository sidebar' })
    expect(expandButton).not.toHaveClass('active')
    expect(expandButton).not.toHaveAttribute('aria-selected')
    expect(screen.queryByRole('tab')).not.toBeInTheDocument()
    await user.click(expandButton)
    expect(oncollapse).toHaveBeenCalledTimes(2)
  })

  it('switches to the search panel when its tab is clicked', async () => {
    const user = userEvent.setup()
    const ontabchange = vi.fn()
    render(RepositorySidebar, { props: { ...makeProps(), ontabchange } })
    await user.click(screen.getByRole('tab', { name: /search/i }))
    expect(ontabchange).toHaveBeenCalledWith('Search')
  })

  it('renders the selected tab supplied by the app', () => {
    render(RepositorySidebar, { props: { ...makeProps(), activeTab: 'Search' } })
    expect(screen.getByRole('tab', { name: /search/i })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('searchbox', { name: /search repository contents/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /add repository/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /new group/i })).not.toBeInTheDocument()
  })

  it('searches tracked content and offers editor and history actions', async () => {
    const user = userEvent.setup()
    await repositoryStore.add({ id: 'repo-1', path: '/work/alpha', name: 'alpha', group: null, host: null })
    await repositoryStore.add({ id: 'repo-2', path: '/work/beta', name: 'beta', group: null, host: null })
    const onopenfile = vi.fn().mockResolvedValue(undefined)
    const onfilehistory = vi.fn()
    executeGitMock.mockResolvedValue(
      gitSuccess({ stdout: 'src/app.ts\u000012\u0000const needle = true;\n' }),
    )
    render(RepositorySidebar, { props: { ...makeProps(), activeTab: 'Search', onopenfile, onfilehistory } })

    await user.type(screen.getByRole('searchbox', { name: /search repository contents/i }), 'needle')
    const result = await screen.findByRole('button', { name: /alpha.*src\/app\.ts:12.*const needle/s })
    expect(executeGitMock).toHaveBeenCalledTimes(2)
    expect(executeGitMock).toHaveBeenCalledWith(
      '/work/alpha',
      ['grep', '--line-number', '--null', '--no-color', '--fixed-strings', '--ignore-case', '-I', '--max-count=20', '--', 'needle'],
      expect.any(String),
      [1],
    )
    await user.click(result)
    const openButton = screen.getByRole('button', { name: /open in editor/i })
    await user.click(openButton)
    expect(onopenfile).toHaveBeenCalledWith(expect.objectContaining({ id: 'repo-1' }), 'src/app.ts')
    await user.click(screen.getByRole('button', { name: /view file history/i }))
    expect(onfilehistory).toHaveBeenCalledWith(expect.objectContaining({ id: 'repo-1' }), 'src/app.ts')
  })

  it('highlights the matched text so each result explains why it matched', async () => {
    const user = userEvent.setup()
    await repositoryStore.add({ id: 'repo-1', path: '/work/alpha', name: 'alpha', group: null, host: null })
    executeGitMock.mockResolvedValue(
      gitSuccess({ stdout: 'src/app.ts\u000012\u0000const NEEDLE = true;\n' }),
    )
    render(RepositorySidebar, { props: { ...makeProps(), activeTab: 'Search' } })

    await user.type(screen.getByRole('searchbox', { name: /search repository contents/i }), 'needle')

    const result = await screen.findByRole('button', { name: /alpha.*src\/app\.ts:12/s })
    // The row still reads as one continuous line of the matched file...
    expect(result).toHaveTextContent('const NEEDLE = true;')
    // ...with the matched substring marked, case-insensitively like the search.
    const highlight = within(result).getByText('NEEDLE')
    expect(highlight.tagName).toBe('MARK')
  })

  it('keeps each result on a single file path when parsing real git grep output', async () => {
    const user = userEvent.setup()
    await repositoryStore.add({ id: 'repo-1', path: '/work/alpha', name: 'alpha', group: null, host: null })
    // Two records, exactly as `git grep --line-number --null` emits them. A
    // NUL-only split merges these into bogus paths such as
    // "const needle = true;\nsrc/other.ts", which then fail to open.
    executeGitMock.mockResolvedValue(
      gitSuccess({ stdout: 'src/app.ts\u000012\u0000const needle = true;\nsrc/other.ts\u00007\u0000call(needle);\n' }),
    )
    render(RepositorySidebar, { props: { ...makeProps(), activeTab: 'Search' } })

    await user.type(screen.getByRole('searchbox', { name: /search repository contents/i }), 'needle')

    await screen.findByRole('button', { name: /alpha.*src\/app\.ts:12/s })
    expect(screen.getByRole('button', { name: /alpha.*src\/other\.ts:7/s })).toBeInTheDocument()
    expect(screen.queryByText(/const needle = true;/)).not.toBeInTheDocument()
  })

  it('reports the reason from the native layer when opening a file fails', async () => {
    const user = userEvent.setup()
    await repositoryStore.add({ id: 'repo-1', path: '/work/alpha', name: 'alpha', group: null, host: null })
    // `open_file_with_default_app` returns Err(String), and Tauri rejects with
    // that bare string rather than an Error instance.
    const onopenfile = vi.fn().mockRejectedValue('Unable to resolve file path: No such file or directory')
    executeGitMock.mockResolvedValue(gitSuccess({ stdout: 'src/app.ts\u000012\u0000const needle = true;\n' }))
    render(RepositorySidebar, { props: { ...makeProps(), activeTab: 'Search', onopenfile } })

    await user.type(screen.getByRole('searchbox', { name: /search repository contents/i }), 'needle')
    await user.click(await screen.findByRole('button', { name: /alpha.*src\/app\.ts:12/s }))
    await user.click(screen.getByRole('button', { name: /open in editor/i }))

    // The specific reason must survive rather than collapsing to a generic label.
    const error = await screen.findByRole('alert')
    expect(error).toHaveTextContent('Unable to resolve file path: No such file or directory')
    expect(error).not.toHaveTextContent('Unable to open file')
  })

  it('toggles a repository name search field from the repositories header', async () => {
    const user = userEvent.setup()
    render(RepositorySidebar, { props: makeProps() })

    const toggle = screen.getByRole('button', { name: 'Search repositories by name' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('searchbox', { name: 'Find repositories by name' })).not.toBeInTheDocument()

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const field = screen.getByRole('searchbox', { name: 'Find repositories by name' })
    expect(field).toBeInTheDocument()
    expect(field).toHaveFocus()

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('searchbox', { name: 'Find repositories by name' })).not.toBeInTheDocument()
  })

  it('filters repositories by name across groups and restores them when the search closes', async () => {
    const user = userEvent.setup()
    const groupId = await repositoryStore.createGroup('Work')
    await repositoryStore.add({ id: 'repo-1', path: '/tmp/alpha', name: 'Alpha Service', group: groupId, host: null })
    await repositoryStore.add({ id: 'repo-2', path: '/tmp/beta', name: 'Beta', group: groupId, host: null })
    await repositoryStore.add({ id: 'repo-3', path: '/tmp/gamma', name: 'gamma-alpha', group: null, host: null })
    await repositoryStore.add({ id: 'repo-4', path: '/tmp/delta', name: 'Delta', group: null, host: null })
    render(RepositorySidebar, { props: makeProps() })

    await user.click(screen.getByRole('button', { name: 'Search repositories by name' }))
    await user.type(screen.getByRole('searchbox', { name: 'Find repositories by name' }), 'ALPHA')

    expect(screen.getByRole('button', { name: /Alpha Service.*\/tmp\/alpha/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /gamma-alpha.*\/tmp\/gamma/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Beta.*\/tmp\/beta/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Delta.*\/tmp\/delta/ })).not.toBeInTheDocument()

    const work = screen.getByRole('region', { name: 'Work repositories' })
    expect(within(within(work).getByRole('heading')).getByText('1')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Search repositories by name' }))
    expect(screen.getByRole('button', { name: /Beta.*\/tmp\/beta/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Delta.*\/tmp\/delta/ })).toBeInTheDocument()
  })

  it('shows matching repositories inside collapsed groups and hides groups with no matches', async () => {
    const user = userEvent.setup()
    const workId = await repositoryStore.createGroup('Work')
    const personalId = await repositoryStore.createGroup('Personal')
    await repositoryStore.add({ id: 'repo-1', path: '/tmp/alpha', name: 'alpha', group: workId, host: null })
    await repositoryStore.add({ id: 'repo-2', path: '/tmp/beta', name: 'beta', group: personalId, host: null })
    render(RepositorySidebar, {
      props: { ...makeProps(), collapsedGroupIds: [workId, personalId] },
    })

    expect(screen.queryByRole('button', { name: /alpha.*\/tmp\/alpha/ })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Search repositories by name' }))
    await user.type(screen.getByRole('searchbox', { name: 'Find repositories by name' }), 'alpha')

    expect(screen.getByRole('button', { name: /alpha.*\/tmp\/alpha/ })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Personal repositories' })).not.toBeInTheDocument()
  })

  it('reports when no repository name matches and closes the search with Escape', async () => {
    const user = userEvent.setup()
    await repositoryStore.add({ id: 'repo-1', path: '/tmp/alpha', name: 'alpha', group: null, host: null })
    render(RepositorySidebar, { props: makeProps() })

    await user.click(screen.getByRole('button', { name: 'Search repositories by name' }))
    const field = screen.getByRole('searchbox', { name: 'Find repositories by name' })
    await user.type(field, 'missing')

    expect(screen.getByText('No repositories match "missing".')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /alpha.*\/tmp\/alpha/ })).not.toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('searchbox', { name: 'Find repositories by name' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /alpha.*\/tmp\/alpha/ })).toBeInTheDocument()
  })

  it('renders registered repositories with name and path', async () => {
    const groupId = await repositoryStore.createGroup('Work')
    await repositoryStore.add({ id: 'repo-1', path: '/tmp/alpha', name: 'alpha', group: groupId, host: null })
    render(RepositorySidebar, { props: makeProps() })
    const item = screen.getByRole('button', { name: /alpha.*\/tmp\/alpha/ })
    expect(item).toBeInTheDocument()
    expect(within(item).getByText('/tmp/alpha')).toBeInTheDocument()
  })

  it('renders group headings with repository counts', async () => {
    const groupId = await repositoryStore.createGroup('Work')
    await repositoryStore.add({ id: 'repo-1', path: '/tmp/alpha', name: 'alpha', group: groupId, host: null })
    render(RepositorySidebar, { props: makeProps() })
    const heading = screen.getByRole('heading', { name: /Work/ })
    expect(heading).toBeInTheDocument()
    expect(within(heading).getByText('1')).toBeInTheDocument()
  })

  it('uses and updates the persisted collapsed group IDs', async () => {
    const user = userEvent.setup()
    const groupId = await repositoryStore.createGroup('Work')
    await repositoryStore.add({ id: 'repo-1', path: '/tmp/alpha', name: 'alpha', group: groupId, host: null })
    const oncollapsedgroupschange = vi.fn()
    const props = { ...makeProps(), collapsedGroupIds: [], oncollapsedgroupschange }
    const { rerender } = render(RepositorySidebar, { props })

    const group = screen.getByRole('region', { name: 'Work repositories' })
    const toggle = group.querySelector<HTMLButtonElement>('.group-toggle')!
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(group.querySelector('.repo-item')).toBeInTheDocument()

    await user.click(toggle)
    expect(oncollapsedgroupschange).toHaveBeenLastCalledWith([groupId])

    await rerender({ ...props, collapsedGroupIds: [groupId] })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(group.querySelector('.repo-item')).not.toBeInTheDocument()

    await user.click(toggle)
    expect(oncollapsedgroupschange).toHaveBeenLastCalledWith([])
  })

  it('does not treat pointer events outside the repository sidebar as drag events', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    render(RepositorySidebar, { props: makeProps() })

    const rightPanel = document.createElement('aside')
    document.body.append(rightPanel)
    await fireEvent.pointerUp(rightPanel, { button: 2, clientX: 400, clientY: 200 })

    expect(log).not.toHaveBeenCalledWith('[kilt-dnd] drag end', expect.anything())
    log.mockRestore()
  })

  it('moves repositories to a group by dropping and confirms removal', async () => {
    const user = userEvent.setup()
    const groupId = await repositoryStore.createGroup('Work')
    await repositoryStore.add({ id: 'repo-1', path: '/tmp/alpha', name: 'alpha', group: null, host: null })
    const onremove = vi.fn().mockResolvedValue(undefined)
    render(RepositorySidebar, { props: { ...makeProps(), onremove } })

    const targetGroup = screen.getByRole('region', { name: 'Work repositories' })
    const repository = screen.getByRole('region', { name: 'Ungrouped repositories' }).querySelector('.repo-item')!
    await fireEvent.dragStart(repository, { dataTransfer: { setData: vi.fn() } })
    await fireEvent.drop(targetGroup)
    expect(repositoryStore.repositories.find((item) => item.id === 'repo-1')?.group).toBe(groupId)

    await user.click(screen.getByRole('button', { name: 'Remove alpha from Kilt' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Remove this repository?' })
    expect(within(dialog).getByText(/files on disk will not be changed/i)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Remove from Kilt' }))
    expect(onremove).toHaveBeenCalledWith(expect.objectContaining({ id: 'repo-1' }))
  })

  it('highlights only the group currently under the dragged repository', async () => {
    const groupOne = await repositoryStore.createGroup('Work')
    const groupTwo = await repositoryStore.createGroup('Personal')
    await repositoryStore.add({ id: 'repo-1', path: '/tmp/alpha', name: 'alpha', group: null, host: null })
    render(RepositorySidebar, { props: makeProps() })

    const ungrouped = screen.getByRole('region', { name: 'Ungrouped repositories' })
    const work = screen.getByRole('region', { name: 'Work repositories' })
    const personal = screen.getByRole('region', { name: 'Personal repositories' })
    const repoItem = ungrouped.querySelector('.repo-item')!
    await fireEvent.dragStart(repoItem, { dataTransfer: { setData: vi.fn() } })
    expect(work).not.toHaveClass('drop-target')
    expect(personal).not.toHaveClass('drop-target')
    expect(ungrouped).not.toHaveClass('drop-target')

    await fireEvent.dragOver(work)
    expect(work).toHaveClass('drop-target')
    expect(personal).not.toHaveClass('drop-target')
    await fireEvent.dragOver(personal)
    expect(work).not.toHaveClass('drop-target')
    expect(personal).toHaveClass('drop-target')
    expect(ungrouped).not.toHaveClass('drop-target')
    // Moving the cursor back out of a group is driven by the next `dragover`
    // (or the `drag` hit-test) rather than by `dragleave`. `dragleave` is
    // deliberately not wired up: it fires repeatedly while crossing child
    // elements, which would make the highlight flicker mid-drag. What must
    // hold is that a highlight is never left stale once the drag ends.
    await fireEvent.dragOver(work)
    expect(work).toHaveClass('drop-target')
    expect(personal).not.toHaveClass('drop-target')
    await fireEvent.dragEnd(repoItem)
    expect(work).not.toHaveClass('drop-target')
    expect(personal).not.toHaveClass('drop-target')
    expect(repositoryStore.groups.map((group) => group.id)).toEqual([groupOne, groupTwo])
  })

  it('shows the missing-Git alert when Git is unavailable', async () => {
    gitExecutableStateMock.mockResolvedValue({ available: false, path: null, error: 'not found' })
    await repositoryStore.refreshHealth()
    render(RepositorySidebar, { props: makeProps() })
    expect(screen.getByText(/Git not found/i)).toBeInTheDocument()
  })

  it('shows missing-repository alerts for missing paths', async () => {
    const groupId = await repositoryStore.createGroup('Work')
    await repositoryStore.add({ id: 'repo-1', path: '/tmp/gone', name: 'gone', group: groupId, host: null })
    await repositoryStore.refreshHealth()
    render(RepositorySidebar, { props: makeProps() })
    expect(screen.getByText(/Missing repositories/i)).toBeInTheDocument()
    // The path appears in both the alert row and the repository item.
    expect(screen.getAllByText('/tmp/gone').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Locate gone' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove gone from workspace' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Dismiss/i })).not.toBeInTheDocument()
  })

  it('opens the remove confirmation from a missing-repository row', async () => {
    const user = userEvent.setup()
    const groupId = await repositoryStore.createGroup('Work')
    await repositoryStore.add({ id: 'repo-1', path: '/tmp/gone', name: 'gone', group: groupId, host: null })
    await repositoryStore.refreshHealth()
    render(RepositorySidebar, { props: makeProps() })
    await user.click(screen.getByRole('button', { name: 'Remove gone from workspace' }))
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(screen.getByText(/Remove this repository/i)).toBeInTheDocument()
  })

  it('locates a missing repository via the banner action', async () => {
    const user = userEvent.setup()
    const { pickRepositoryFolder, validateRepository } = await import('../tauri')
    const pickMock = vi.mocked(pickRepositoryFolder)
    const validateMock = vi.mocked(validateRepository)
    const groupId = await repositoryStore.createGroup('Work')
    await repositoryStore.add({ id: 'repo-1', path: '/tmp/gone', name: 'gone', group: groupId, host: null })
    validateMock.mockResolvedValue({ path: '/tmp/gone', is_valid: false })
    await repositoryStore.refreshHealth()
    render(RepositorySidebar, { props: makeProps() })

    pickMock.mockResolvedValue({
      path: '/tmp/found',
      is_git_repository: true,
      suggested_name: 'found',
    })
    await user.click(screen.getByRole('button', { name: 'Locate gone' }))
    expect(pickMock).toHaveBeenCalledWith('Locate moved repository')
    expect(repositoryStore.repositories[0].path).toBe('/tmp/found')
    expect(repositoryStore.repositories[0].name).toBe('gone')
    expect(repositoryStore.missingPaths).toEqual([])
  })

  it('selects a repository when its item is clicked', async () => {
    const user = userEvent.setup()
    const onselect = vi.fn()
    const groupId = await repositoryStore.createGroup('Work')
    await repositoryStore.add({ id: 'repo-1', path: '/tmp/alpha', name: 'alpha', group: groupId, host: null })
    render(RepositorySidebar, {
      props: { ...makeProps(), onselect },
    })
    await user.click(screen.getByRole('button', { name: /alpha.*\/tmp\/alpha/ }))
    expect(onselect).toHaveBeenCalledTimes(1)
    expect(onselect.mock.calls[0][0].id).toBe('repo-1')
  })

  // Regression: exiting a repo row to the right crosses the trash control.
  // CSS :hover can stick on that button in the Tauri webview, leaving the
  // trash lit after the pointer has left. Pointer-driven classes must clear.
  it('clears the remove-button lit state when the pointer leaves the row', async () => {
    await repositoryStore.add({ id: 'repo-1', path: '/tmp/alpha', name: 'alpha', group: null, host: null })
    render(RepositorySidebar, { props: makeProps() })

    const remove = screen.getByRole('button', { name: 'Remove alpha from Kilt' })
    const row = remove.closest('.repo-row')
    expect(row).toBeTruthy()

    await fireEvent.pointerEnter(row!)
    expect(row).toHaveClass('is-hovered')
    await fireEvent.pointerEnter(remove)
    expect(remove).toHaveClass('is-lit')

    // Row leave alone must clear lit: a fast exit-right can skip a clean
    // button pointerleave in the webview.
    await fireEvent.pointerLeave(row!)
    expect(remove).not.toHaveClass('is-lit')
    expect(row).not.toHaveClass('is-hovered')
  })
})
