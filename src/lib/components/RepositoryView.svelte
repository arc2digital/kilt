<script lang="ts">
  import { tick } from 'svelte'
  import Resizer from './Resizer.svelte'
  import CenterViewHeading from './molecules/CenterViewHeading.svelte'
  import type { Branch, Commit, GitStatus, Repository } from '../types'
  import { createBranch, loadBranches, loadCommitFiles, loadHistory, loadStatus, runGit, stashStagedChanges, switchBranch } from '../services/git'
  import { actionButtonStore, type ActionButtonCommand } from '../stores/action-buttons.svelte'
  import { commitMessageStore } from '../stores/commit-message.svelte'
  import { syncStore } from '../stores/sync.svelte'
  import { branchStore } from '../stores/branches.svelte'
  import { formatDateShort } from '../format-date'
  import { describeCenterViewShortcut, isCenterViewToggleShortcut, isRefreshShortcut } from '../keyboard'
  import { openFileWithDefaultApp, showInFinder } from '../tauri'

  let {
    repository,
    refreshKey = 0,
    changesSplitRatio = 50,
    onaction,
    onopenfile,
    onopenworkingtreefile = () => {},
    selectedCommit = null,
    onclosecommitview = () => {},
    onworkingtreechanged = () => {},
    /**
     * Fired after HEAD or refs move here (commit, branch switch) so other
     * panels — especially the Graph tab — reload through App's refreshKey.
     */
    onheadchanged = () => {},
    onchangessplitresize = () => {},
    onchangessplitresizeend = () => {},
    /** Which working-tree file Diff is showing; independent of row multi-select. */
    activeWorkingTreeDiff = null,
  }: {
    repository: Repository
    refreshKey?: number
    changesSplitRatio?: number
    /** Second arg is action-specific: force-with-lease for push, rebase for pull. */
    onaction: (action: ActionButtonCommand, modified?: boolean) => void
    onopenfile: (commitHash: string, filePath: string) => void
    onopenworkingtreefile?: (filePath: string, staged: boolean, untracked: boolean) => void
    selectedCommit?: Commit | null
    onclosecommitview?: () => void
    onworkingtreechanged?: () => void
    onheadchanged?: () => void | Promise<void>
    onchangessplitresize?: (delta: number, availableWidth: number) => void
    onchangessplitresizeend?: () => void | Promise<void>
    activeWorkingTreeDiff?: { filePath: string; staged: boolean } | null
  } = $props()

  type ActionCommand = 'fetch' | 'pull' | 'push' | 'branch'

  const actions: { label: string; command: ActionCommand; primary?: boolean }[] = [
    { label: '↻ Fetch', command: 'fetch' },
    { label: '↓ Pull', command: 'pull' },
    { label: '↑ Push', command: 'push' },
    { label: '＋ Branch', command: 'branch', primary: true },
  ]

  let status = $state<GitStatus | null>(null)
  let commits = $state<Commit[]>([])
  // The Switch modal reads `branchStore` directly rather than holding its own
  // copy: it is the same concern `DetailsSidebar`'s Branches tab reads, and a
  // second private copy is exactly what kept a created branch from appearing
  // everywhere at once. An earlier revision kept a `branches` derived here that
  // nothing ever read -- the modal rendered `switchBranches` instead.
  let switchBranches = $derived(branchStore.branchesFor(repository.id) ?? [])

  /**
   * Names the platform's primary modifier for the centre-view shortcut hint.
   *
   * The hint is advisory only -- `isCenterViewToggleShortcut` accepts either
   * modifier regardless of platform -- so naming the wrong one would send a
   * Windows or Linux user looking for a key they do not have. Platform never
   * changes mid-session, so this is computed once rather than per render.
   */
  const centerViewShortcut = describeCenterViewShortcut(
    typeof navigator === 'undefined' ? undefined : navigator.platform,
  )
  /** Finder reveal is a macOS-only OS affordance; hide the menu item elsewhere. */
  const isMacPlatform = /mac/i.test(typeof navigator === 'undefined' ? '' : navigator.platform)
  let expandedCommits = $state<Record<string, boolean>>({})
  let commitFiles = $state<Record<string, string[]>>({})
  let loadingCommitFiles = $state<Record<string, boolean>>({})
  let commitFileErrors = $state<Record<string, string>>({})
  let commitViewFiles = $state<string[]>([])
  let commitViewLoading = $state(false)
  let commitViewError = $state<string | null>(null)
  let loading = $state(true)
  let error = $state<string | null>(null)
  let filterOpen = $state(false)
  let historyFilter = $state('')
  let showChanges = $state(false)
  /**
   * Once the user toggles the centre panel, stop re-applying the dirty/clean
   * default on refresh. Reset when the selected repository changes.
   */
  let centerViewUserChosen = $state(false)
  let centerViewRepoId: string | null = null
  let changesViewActive = $state(false)
  let changingFiles = $state(false)
  let refreshingChanges = $state(false)
  let refreshingHistory = $state(false)
  let changeError = $state<string | null>(null)
  let historyError = $state<string | null>(null)
  let commitPanelOpen = $state(false)
  let commitMessage = $state('')
  let commitMessageElement = $state<HTMLTextAreaElement | null>(null)
  let committing = $state(false)
  let switchModalOpen = $state(false)
  let switchBranchesLoading = $state(false)
  let switchBranchesError = $state<string | null>(null)
  let switchingBranch = $state<string | null>(null)
  let pendingSwitchBranch = $state<Branch | null>(null)
  let switchBranchError = $state<string | null>(null)
  let createBranchModalOpen = $state(false)
  let forcePushModalOpen = $state(false)
  let rebasePullModalOpen = $state(false)
  let fileContextMenu = $state<{ path: string; x: number; y: number } | null>(null)
  let selectedFilePaths = $state<string[]>([])
  let selectionAnchorPath = $state<string | null>(null)
  let dragSelectionStartPath = $state<string | null>(null)
  let dragSelectionMoved = $state(false)
  let revertFilePaths = $state<string[]>([])
  let newBranchName = $state('')
  let creatingBranch = $state(false)
  let createBranchError = $state<string | null>(null)
  /**
   * The branch just created, held while the post-create choice is made.
   *
   * Creating a branch leaves HEAD where it was, so the user stays on the old
   * branch and commits there. That surprised enough times to warrant asking
   * rather than assuming: the prompt names the branch, and the switch is a
   * separate, fallible step whose failure must be reported rather than
   * swallowed.
   */
  let createdBranchName = $state<string | null>(null)
  let switchingToCreated = $state(false)
  let switchToCreatedError = $state<string | null>(null)
  let stashModalOpen = $state(false)
  let stashing = $state(false)
  let stashError = $state<string | null>(null)
  let stashMessage = $state('')
  let changesPanelsElement = $state<HTMLElement | null>(null)

  let prevCommitHash: string | null = null
  $effect(() => {
    const commit = selectedCommit
    const commitHash = commit?.hash ?? null
    if (commitHash && prevCommitHash === null && commit) {
      // Just opened commit view, save the current view state
      console.log('[repository-view] selected commit', commit.hash)
      changesViewActive = showChanges
    } else if (prevCommitHash && !commitHash) {
      // Just closed commit view, restore the view state
      showChanges = changesViewActive
    }
    prevCommitHash = commitHash
    commitViewFiles = []
    commitViewError = null
    if (!commit) return
    commitViewLoading = true
    void loadCommitFiles(repository.id, repository.path, commit.hash)
      .then((files) => {
        if (selectedCommit?.hash === commit.hash) commitViewFiles = files
      })
      .catch((caught) => {
        if (selectedCommit?.hash === commit.hash) {
          commitViewError = caught instanceof Error ? caught.message : 'Unable to load committed files'
        }
      })
      .finally(() => {
        if (selectedCommit?.hash === commit.hash) commitViewLoading = false
      })
  })

  const filteredCommits = $derived.by(() => {
    const query = historyFilter.trim().toLocaleLowerCase()
    if (!query) return commits
    return commits.filter((commit) =>
      [commit.subject, commit.body ?? '', commit.authorName, commit.authorEmail, commit.hash, commit.shortHash, ...commit.refs]
        .join(' ')
        .toLocaleLowerCase()
        .includes(query),
    )
  })

  const syncStatus = $derived(syncStore.statusFor(repository.id))
  const activeAction = $derived(actionButtonStore.activeFor(repository.id))
  const currentBranch = $derived(syncStatus?.branch ?? status?.branch ?? null)
  // Read from the same store selector as the Details panel warning, so the
  // highlighted Push button and the panel text always describe one state.
  const unpublishedBranch = $derived(syncStore.unpublishedBranchFor(repository.id))
  const syncLabel = $derived.by(() => {
    if (!syncStatus) return '—'
    // A branch with no upstream has no remote branch to be ahead of or behind,
    // so Git omits `# branch.ab` entirely and both counts arrive as 0 *by
    // absence*. Reporting "Up to date" there claims a sync that was never
    // measured — and it contradicts the amber Push outline and the Details
    // warning, which are both driven by this same `unpublishedBranch`.
    if (unpublishedBranch) return 'Local only'
    if (syncStatus.ahead > 0 && syncStatus.behind > 0) return `↑${syncStatus.ahead} ↓${syncStatus.behind}`
    if (syncStatus.ahead > 0) return `↑${syncStatus.ahead} ahead`
    if (syncStatus.behind > 0) return `↓${syncStatus.behind} behind`
    return '✓ Up to date'
  })

  const changeCount = $derived.by(() => {
    if (!status) return 0
    return new Set([
      ...status.conflicts,
      ...status.staged,
      ...status.unstaged,
      ...status.untracked,
    ].map((file) => file.path)).size
  })

  // Conflicted files are read from `status.conflicts`, Git's own unmerged list,
  // and shown alongside the unstaged changes. They used to appear nowhere: a
  // conflicted path is reported only on an `u` porcelain line, which routes to
  // `conflicts` and not to staged or unstaged, so a merge that stopped on
  // conflicts listed no files at all and the only way out was Abandon. The
  // resolution UI already existed in the Diff tab -- it was simply unreachable.
  //
  // They sort first because an unresolved conflict blocks the merge and must be
  // dealt with before anything else in the list matters.
  const unstagedFiles = $derived.by(() => {
    if (!status) return []
    return [...status.conflicts, ...status.unstaged, ...status.untracked]
  })
  const stagedFiles = $derived(status?.staged ?? [])
  const selectableFilePaths = $derived([...new Set([...unstagedFiles, ...stagedFiles].map((file) => file.path))])

  // Conflicted paths are excluded from "stage all": `git add` on an unresolved
  // path records a resolution rather than staging content, so including them
  // would run a command whose result is not what the control says.
  const stageableUnstagedFiles = $derived(unstagedFiles.filter((file) => file.kind !== 'conflicted'))

  function startAction(action: ActionCommand): void {
    if (action === 'branch') {
      newBranchName = ''
      createBranchError = null
      // Clear any leftover state from a previous create, so a stale
      // switch-to-new-branch prompt cannot reappear over this dialog.
      createdBranchName = null
      switchToCreatedError = null
      createBranchModalOpen = true
      return
    }
    const token = actionButtonStore.press(repository.id, action)
    if (token === null) return
    onaction(action)
  }

  function startForcePush(): void {
    forcePushModalOpen = false
    const token = actionButtonStore.press(repository.id, 'push')
    if (token === null) return
    onaction('push', true)
  }

  function startRebasePull(): void {
    rebasePullModalOpen = false
    const token = actionButtonStore.press(repository.id, 'pull')
    if (token === null) return
    onaction('pull', true)
  }

  function handleActionClick(action: ActionCommand, event: MouseEvent): void {
    if ((event.metaKey || event.ctrlKey) && action === 'push') {
      forcePushModalOpen = true
      return
    }
    if ((event.metaKey || event.ctrlKey) && action === 'pull') {
      rebasePullModalOpen = true
      return
    }
    startAction(action)
  }

  function statusHasWorkingTreeChanges(next: GitStatus): boolean {
    return (
      next.conflicts.length > 0 ||
      next.staged.length > 0 ||
      next.unstaged.length > 0 ||
      next.untracked.length > 0
    )
  }

  function applyDefaultCenterView(next: GitStatus): void {
    if (centerViewUserChosen) return
    showChanges = statusHasWorkingTreeChanges(next)
  }

  async function refresh() {
    loading = true
    error = null
    try {
      const [loadedStatus, loadedCommits] = await Promise.all([
        loadStatus(repository.id, repository.path),
        loadHistory(repository.id, repository.path),
        // Called for its side effect: it publishes to `branchStore`, which is
        // where this component now reads branches from.
        loadBranches(repository.id, repository.path),
      ])
      status = loadedStatus
      commits = loadedCommits
      applyDefaultCenterView(loadedStatus)
    } catch (caught) {
      error = caught instanceof Error ? caught.message : 'Failed to load repository'
    } finally {
      loading = false
    }
  }

  async function openSwitchModal() {
    switchModalOpen = true
    switchBranchesLoading = true
    switchBranchesError = null
    try {
      // `loadBranches` publishes to `branchStore`; the list above is derived
      // from it, so there is nothing to assign here. Loading on open still
      // matters -- it fetches branches for a repository whose first view load
      // has not landed yet.
      await loadBranches(repository.id, repository.path)
    } catch (caught) {
      switchBranchesError = caught instanceof Error ? caught.message : 'Unable to load branches'
    } finally {
      switchBranchesLoading = false
    }
  }

  async function chooseBranch(branch: Branch) {
    if (branch.type !== 'local' || branch.isCurrent || switchingBranch) return
    switchBranchError = null
    pendingSwitchBranch = branch
  }

  function cancelBranchSwitch() {
    if (switchingBranch !== null) return
    pendingSwitchBranch = null
    switchBranchError = null
  }

  async function confirmBranchSwitch() {
    const branch = pendingSwitchBranch
    if (!branch || switchingBranch !== null) return

    switchingBranch = branch.name
    switchBranchError = null
    try {
      const result = await switchBranch(repository.id, repository.path, branch.name)
      if (result.state === 'error') {
        // Keep the confirmation open so the failure is visible in context.
        switchBranchError = result.error.detail ?? result.error.message
        return
      }
      pendingSwitchBranch = null
      switchModalOpen = false
      await onheadchanged()
      await refresh()
    } catch (caught) {
      switchBranchError = caught instanceof Error ? caught.message : 'Unable to switch branch'
    } finally {
      switchingBranch = null
    }
  }

  async function confirmCreateBranch(event: SubmitEvent) {
    event.preventDefault()
    const name = newBranchName.trim()
    if (creatingBranch || !name) return

    creatingBranch = true
    createBranchError = null
    try {
      const result = await createBranch(repository.id, repository.path, name, currentBranch ?? undefined)
      if (result.state === 'error') {
        createBranchError = result.error.detail ?? result.error.message
        return
      }
      // `refresh()` calls `loadBranches`, which publishes to `branchStore`, so
      // this is enough to make the new branch appear in every branch reader.
      // An extra explicit load here was redundant — `refresh()` already
      // re-reads the list.
      await refresh()
      // The branch exists but HEAD has not moved, so the create dialog is
      // replaced by the "switch to it?" choice. Closing it here rather than
      // leaving both open keeps one Escape dismissing a single layer, as the
      // modal policy requires.
      createBranchModalOpen = false
      createdBranchName = name
      switchToCreatedError = null
    } catch (caught) {
      createBranchError = caught instanceof Error ? caught.message : 'Unable to create branch'
    } finally {
      creatingBranch = false
    }
  }

  /** Dismisses the post-create prompt without switching branches. */
  function stayOnCurrentBranch(): void {
    createdBranchName = null
    switchToCreatedError = null
  }

  /**
   * Switches to the branch just created.
   *
   * `git switch` carries uncommitted changes across when the file is identical
   * on both branches, and refuses only when a locally modified file differs
   * between them ("Your local changes ... would be overwritten by checkout").
   * That refusal is reported here in full rather than reported as a failed
   * create, because the branch *was* created -- only the switch did not happen.
   */
  async function switchToCreatedBranch(): Promise<void> {
    const name = createdBranchName
    if (!name || switchingToCreated) return

    switchingToCreated = true
    switchToCreatedError = null
    try {
      const result = await switchBranch(repository.id, repository.path, name)
      if (result.state === 'error') {
        switchToCreatedError = result.error.detail ?? result.error.message
        return
      }
      createdBranchName = null
      switchToCreatedError = null
      // HEAD moved, so the commit list, Graph tab, and changes view must re-read.
      onworkingtreechanged()
      await onheadchanged()
      await refresh()
    } catch (caught) {
      switchToCreatedError = caught instanceof Error ? caught.message : 'Unable to switch to the new branch'
    } finally {
      switchingToCreated = false
    }
  }

  function openStashModal() {
    stashError = null
    stashMessage = ''
    stashModalOpen = true
  }

  function cancelStash() {
    if (stashing) return
    stashModalOpen = false
    stashError = null
  }

  async function confirmStash() {
    if (stashing) return
    // The trigger is only rendered when staged files exist, but re-check so a
    // stale click cannot stash an empty index.
    if (stagedFiles.length === 0) {
      stashModalOpen = false
      return
    }

    stashing = true
    stashError = null
    try {
      // `--staged` leaves unstaged and untracked work in the working tree.
      const result = await stashStagedChanges(repository.id, repository.path, stashMessage.trim() || undefined)
      if (result.state === 'error') {
        stashError = result.error.detail ?? result.error.message
        return
      }
      stashModalOpen = false
      stashMessage = ''
      await refresh()
    } catch (caught) {
      stashError = caught instanceof Error ? caught.message : 'Unable to stash changes'
    } finally {
      stashing = false
    }
  }

  function onSwitchModalKeydown(event: KeyboardEvent) {
    // Cmd/Ctrl+R refreshes whichever central panel is showing. The right-hand
    // sidebar listens for the same chord and refreshes its own visible tab.
    if (isRefreshShortcut(event)) {
      event.preventDefault()
      if (showChanges) void refreshWorkingTree()
      else void refreshHistory()
      return
    }

    // The centre-view toggle is suppressed whenever a layer above the centre
    // panel is open. Switching views underneath an open dialog would swap the
    // content out from behind a confirmation the user is still reading, and
    // the dialog often describes state in the view it covers. Escape remains
    // the way out; this chord never closes anything.
    if (isCenterViewToggleShortcut(event) && !isOverlayOpen()) {
      event.preventDefault()
      void toggleChanges()
      return
    }

    if (event.key !== 'Escape') return
    // Dismiss only the topmost layer, in stacking order, so one Escape never
    // closes a dialog together with the surface underneath it.
    if (fileContextMenu) {
      fileContextMenu = null
      return
    }
    if (revertFilePaths.length > 0 && !changingFiles) {
      revertFilePaths = []
      return
    }
    if (stashModalOpen && !stashing) {
      cancelStash()
      return
    }
    // The switch confirmation sits above the branch list it was opened from.
    if (pendingSwitchBranch && switchingBranch === null) {
      cancelBranchSwitch()
      return
    }
    // The post-create switch prompt is the topmost layer while it is open, so
    // it is checked first: one Escape must dismiss only this.
    if (createdBranchName && !switchingToCreated) {
      stayOnCurrentBranch()
      return
    }
    if (switchingBranch !== null) return
    if (switchModalOpen) {
      switchModalOpen = false
      return
    }
    if (createBranchModalOpen && !creatingBranch) {
      createBranchModalOpen = false
      return
    }
    if (rebasePullModalOpen) {
      rebasePullModalOpen = false
      return
    }
    forcePushModalOpen = false
  }

  /** True when any modal, confirmation, or context menu is layered over the centre panel. */
  function isOverlayOpen(): boolean {
    return (
      forcePushModalOpen ||
      rebasePullModalOpen ||
      fileContextMenu !== null ||
      revertFilePaths.length > 0 ||
      stashModalOpen ||
      pendingSwitchBranch !== null ||
      switchModalOpen ||
      createBranchModalOpen
    )
  }

  $effect(() => {
    // Re-run whenever the selected repository changes.
    const id = repository.id
    if (centerViewRepoId !== id) {
      centerViewRepoId = id
      centerViewUserChosen = false
      showChanges = false
    }
    refreshKey
    void refresh()
  })

  function fullCommitMessage(commit: Commit): string {
    return [commit.subject, commit.body].filter((part): part is string => Boolean(part?.trim())).join('\n')
  }

  async function toggleCommitPanel(): Promise<void> {
    commitPanelOpen = !commitPanelOpen
    if (!commitPanelOpen) return
    await tick()
    commitMessageElement?.focus()
  }

  function handleCommitMessageKeydown(event: KeyboardEvent): void {
    if (event.key !== 'ArrowUp' || event.altKey || event.ctrlKey || event.metaKey) return
    const previousCommit = commits[0]
    if (!previousCommit) return
    event.preventDefault()
    commitMessage = ''
    commitMessage = fullCommitMessage(previousCommit)
  }

  async function toggleCommit(commit: Commit) {
    const expanded = !expandedCommits[commit.hash]
    expandedCommits[commit.hash] = expanded
    if (expanded) {
      commitMessageStore.set(repository.id, commit.hash, fullCommitMessage(commit))
    } else {
      commitMessageStore.clear(repository.id, commit.hash)
    }
    if (!expanded || commit.hash in commitFiles || loadingCommitFiles[commit.hash]) return

    loadingCommitFiles[commit.hash] = true
    delete commitFileErrors[commit.hash]
    try {
      commitFiles[commit.hash] = await loadCommitFiles(repository.id, repository.path, commit.hash)
    } catch (caught) {
      commitFileErrors[commit.hash] = caught instanceof Error ? caught.message : 'Unable to load committed files'
    } finally {
      loadingCommitFiles[commit.hash] = false
    }
  }

  async function setFilesStaged(paths: string[], staged: boolean) {
    console.log('[RepositoryView] setFilesStaged called', {
      paths,
      staged,
      changingFiles,
      currentStaged: status?.staged.map((file) => ({ path: file.path, kind: file.kind })),
      currentUnstaged: status?.unstaged.map((file) => ({ path: file.path, kind: file.kind })),
      currentUntracked: status?.untracked.map((file) => ({ path: file.path, kind: file.kind })),
    })
    if (changingFiles || paths.length === 0) {
      console.log('[RepositoryView] setFilesStaged ignored', { changingFiles, paths })
      return
    }
    changingFiles = true
    changeError = null
    try {
      const selectedStagedFiles = (status?.staged ?? []).filter((file) => paths.includes(file.path))
      const commands = staged
        ? [{ operation: 'stage' as const, args: ['add', '--all', '--', ...paths] }]
        : [
            ...(selectedStagedFiles.some((file) => file.kind === 'added')
              ? [{ operation: 'unstage' as const, args: ['rm', '--cached', '--ignore-unmatch', '--', ...selectedStagedFiles.filter((file) => file.kind === 'added').map((file) => file.path)] }]
              : []),
            ...(selectedStagedFiles.some((file) => file.kind !== 'added')
              ? [{ operation: 'unstage' as const, args: ['restore', '--staged', '--', ...selectedStagedFiles.filter((file) => file.kind !== 'added').map((file) => file.path)] }]
              : []),
          ]
      console.log('[RepositoryView] un/stage commands', { paths, staged, selectedStagedFiles, commands })
      for (const command of commands) {
        console.log('[RepositoryView] running un/stage command', command)
        const result = await runGit(command.operation, repository.id, repository.path, command.args)
        console.log('[RepositoryView] un/stage command result', { command, result })
        if (result.state === 'error') throw new Error(result.error.detail ?? result.error.message)
      }
      status = await loadStatus(repository.id, repository.path)
      onworkingtreechanged()
      console.log('[RepositoryView] status after un/stage', {
        staged: status.staged.map((file) => ({ path: file.path, kind: file.kind })),
        unstaged: status.unstaged.map((file) => ({ path: file.path, kind: file.kind })),
        untracked: status.untracked.map((file) => ({ path: file.path, kind: file.kind })),
      })
    } catch (caught) {
      console.log('[RepositoryView] un/stage failed', caught)
      changeError = caught instanceof Error ? caught.message : 'Unable to update staged files'
      try {
        status = await loadStatus(repository.id, repository.path)
        console.log('[RepositoryView] status after un/stage failure', status)
      } catch {
        // Keep the last known status visible alongside the operation error.
      }
    } finally {
      changingFiles = false
    }
  }

  function applyFileSelection(filePath: string, paths: string[], additive: boolean, range: boolean): void {
    if (range && selectionAnchorPath) {
      const anchorIndex = paths.indexOf(selectionAnchorPath)
      const targetIndex = paths.indexOf(filePath)
      if (anchorIndex !== -1 && targetIndex !== -1) {
        const [start, end] = [anchorIndex, targetIndex].sort((a, b) => a - b)
        selectedFilePaths = paths.slice(start, end + 1)
        return
      }
    }

    if (additive) {
      selectedFilePaths = selectedFilePaths.includes(filePath)
        ? selectedFilePaths.filter((path) => path !== filePath)
        : [...selectedFilePaths, filePath]
      selectionAnchorPath = filePath
      return
    }

    selectedFilePaths = [filePath]
    selectionAnchorPath = filePath
  }

  function selectFileRow(event: MouseEvent, filePath: string, paths: string[]): void {
    const target = event.target
    if (event.button !== 0 || (target instanceof Element && target.closest('a, input, button'))) return
    if (dragSelectionMoved) {
      dragSelectionMoved = false
      return
    }
    applyFileSelection(filePath, paths, event.metaKey || event.ctrlKey, event.shiftKey)
  }

  function handleFileRowKeydown(event: KeyboardEvent, filePath: string, paths: string[]): void {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    applyFileSelection(filePath, paths, event.metaKey || event.ctrlKey, event.shiftKey)
  }

  function startFileDrag(event: PointerEvent, filePath: string): void {
    const target = event.target
    if (event.button !== 0 || (target instanceof Element && target.closest('input, button'))) return
    dragSelectionStartPath = filePath
    dragSelectionMoved = false
  }

  function extendFileDrag(event: PointerEvent, filePath: string, paths: string[]): void {
    if (event.buttons !== 1 || !dragSelectionStartPath || dragSelectionStartPath === filePath) return
    const start = paths.indexOf(dragSelectionStartPath)
    const end = paths.indexOf(filePath)
    if (start === -1 || end === -1) return
    const [first, last] = [start, end].sort((a, b) => a - b)
    dragSelectionMoved = true
    selectedFilePaths = paths.slice(first, last + 1)
  }

  function openFileContextMenu(event: MouseEvent, filePath: string): void {
    event.preventDefault()
    if (changingFiles || committing) return
    selectedFilePaths = selectedFilePaths.filter((path) => selectableFilePaths.includes(path))
    if (!selectedFilePaths.includes(filePath)) {
      selectedFilePaths = [filePath]
      selectionAnchorPath = filePath
    }
    const menuHeight = isMacPlatform ? 108 : 80
    fileContextMenu = {
      path: filePath,
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - 180)),
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight)),
    }
  }

  async function openContextMenuFile(): Promise<void> {
    const path = fileContextMenu?.path
    fileContextMenu = null
    if (!path) return
    changeError = null
    try {
      await openFileWithDefaultApp(repository.path, path)
    } catch (caught) {
      changeError = caught instanceof Error ? caught.message : typeof caught === 'string' ? caught : 'Unable to open file'
    }
  }

  async function showContextMenuFileInFinder(): Promise<void> {
    const path = fileContextMenu?.path
    fileContextMenu = null
    if (!path) return
    changeError = null
    try {
      await showInFinder(repository.path, path)
    } catch (caught) {
      changeError = caught instanceof Error ? caught.message : typeof caught === 'string' ? caught : 'Unable to show in Finder'
    }
  }

  async function confirmRevertFiles(): Promise<void> {
    const filePaths = revertFilePaths
    if (filePaths.length === 0 || changingFiles) return

    changingFiles = true
    changeError = null
    try {
      for (const filePath of filePaths) {
        const isUntracked = status?.untracked.some((file) => file.path === filePath) ?? false
        const stagedAddition = status?.staged.find((file) => file.path === filePath)?.kind === 'added'
        const file = [...(status?.staged ?? []), ...(status?.unstaged ?? [])].find((change) => change.path === filePath)
        const paths = [filePath, ...(file?.originalPath ? [file.originalPath] : [])]
        const args = isUntracked
          ? ['clean', '-f', '--', ...paths]
          : stagedAddition
            ? ['rm', '--force', '--', ...paths]
            : ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...paths]
        const result = await runGit('restore', repository.id, repository.path, args)
        if (result.state === 'error') throw new Error(result.error.detail ?? result.error.message)
      }
      status = await loadStatus(repository.id, repository.path)
      selectedFilePaths = []
      revertFilePaths = []
      onworkingtreechanged()
    } catch (caught) {
      changeError = caught instanceof Error ? caught.message : 'Unable to revert files'
    } finally {
      changingFiles = false
    }
  }

  async function commitStagedChanges() {
    const message = commitMessage.trim()
    if (committing || changingFiles || stagedFiles.length === 0 || !message) return

    committing = true
    changeError = null
    try {
      const result = await runGit('commit', repository.id, repository.path, ['commit', '-m', message])
      if (result.state === 'error') throw new Error(result.error.detail ?? result.error.message)
      const [loadedStatus, loadedCommits] = await Promise.all([
        loadStatus(repository.id, repository.path),
        loadHistory(repository.id, repository.path),
      ])
      status = loadedStatus
      commits = loadedCommits
      onworkingtreechanged()
      // Tip moved; Graph (and anyone else on refreshKey) must not keep the
      // pre-commit ref badges until a manual refresh.
      await onheadchanged()
      commitMessage = ''
      commitPanelOpen = false
    } catch (caught) {
      changeError = caught instanceof Error ? caught.message : 'Unable to commit staged changes'
      try {
        status = await loadStatus(repository.id, repository.path)
      } catch {
        // Preserve the last known staged state alongside the commit error.
      }
    } finally {
      committing = false
    }
  }

  async function toggleChanges() {
    changeError = null
    centerViewUserChosen = true
    if (showChanges) {
      // Mirror the open-changes path: re-read from Git before showing the
      // panel so a tip that moved while changes was open is not left stale.
      await refreshHistory()
      showChanges = false
      return
    }

    // Refresh directly from Git before opening the panels so the badge and
    // both lists can never rely on stale status from a previous repository view.
    refreshingChanges = true
    try {
      status = await loadStatus(repository.id, repository.path)
      onworkingtreechanged()
      showChanges = true
    } catch (caught) {
      changeError = caught instanceof Error ? caught.message : 'Unable to refresh Git status'
    } finally {
      refreshingChanges = false
    }
  }

  async function refreshWorkingTree() {
    if (refreshingChanges || changingFiles || committing) return
    refreshingChanges = true
    changeError = null
    try {
      status = await loadStatus(repository.id, repository.path)
    } catch (caught) {
      changeError = caught instanceof Error ? caught.message : 'Unable to refresh Git status'
    } finally {
      refreshingChanges = false
    }
  }

  async function refreshHistory() {
    if (refreshingHistory || loading) return
    refreshingHistory = true
    historyError = null
    try {
      commits = await loadHistory(repository.id, repository.path)
    } catch (caught) {
      historyError = caught instanceof Error ? caught.message : 'Unable to refresh commit history'
    } finally {
      refreshingHistory = false
    }
  }
</script>

<svelte:window onkeydown={onSwitchModalKeydown} onclick={() => (fileContextMenu = null)} />

<main class="main-panel repository-main-panel">
  <!-- Owns the narrow-width container for the header. Modals stay outside it
       on purpose: a container applies layout containment, which would make it
       the containing block for the `position: fixed` backdrops below. -->
  <div class="panel-header">
  <div class="content-toolbar">
    <div>
      <span class="eyebrow">REPOSITORY</span>
      <h1>{repository.name}</h1>
    </div>
    <div class="toolbar-actions">
      {#each actions as action}
        <button
          class:primary={action.primary}
          class:action-running={activeAction?.action === action.command && activeAction.phase === 'running'}
          class:action-pressed={activeAction?.action === action.command && activeAction.phase === 'pressed'}
          class:action-warning={action.command === 'push' && unpublishedBranch !== null}
          disabled={activeAction !== null && activeAction.action !== action.command}
          aria-busy={activeAction?.action === action.command}
          title={action.command === 'push' && unpublishedBranch
            ? `Publish ${unpublishedBranch}: this branch is local only and has no remote yet`
            : undefined}
          onclick={(event) => handleActionClick(action.command, event)}
        >
          <span class="action-button-content">
            {action.label}
            {#if action.command === 'push' && syncStatus && syncStatus.ahead > 0}
              <span class="action-badge" aria-label={`${syncStatus.ahead} commit${syncStatus.ahead === 1 ? '' : 's'} ahead`} title={`${syncStatus.ahead} commit${syncStatus.ahead === 1 ? '' : 's'} ahead`}>{syncStatus.ahead}</span>
            {:else if action.command === 'pull' && syncStatus && syncStatus.behind > 0}
              <span class="action-badge" aria-label={`${syncStatus.behind} commit${syncStatus.behind === 1 ? '' : 's'} behind`} title={`${syncStatus.behind} commit${syncStatus.behind === 1 ? '' : 's'} behind`}>{syncStatus.behind}</span>
            {/if}
          </span>
        </button>
      {/each}
    </div>
  </div>

  <div class="branch-bar">
    <span class="branch-icon">⑂</span>
    <strong>{currentBranch ?? 'detached'}</strong>
    <span class="branch-label">current branch</span>
    <button onclick={() => void openSwitchModal()}>Switch</button>
    <span class="divider"></span>
    <span class="sync-status">{syncLabel}</span>
    <span class="divider"></span>
    <button
      class="change-count"
      class:active={showChanges}
      aria-expanded={showChanges}
      aria-controls="repository-content"
      aria-keyshortcuts={centerViewShortcut.ariaKeyShortcuts}
      title={`Show working tree changes (${centerViewShortcut.label}) — press again for commit history`}
      disabled={refreshingChanges}
      onclick={() => void toggleChanges()}
    >{refreshingChanges ? 'Refreshing…' : showChanges ? 'history' : `${changeCount} change${changeCount === 1 ? '' : 's'}`}</button>
  </div>
  </div>

  {#if forcePushModalOpen}
    <div class="modal-backdrop" role="presentation" onclick={(event) => {
      if (event.target === event.currentTarget) forcePushModalOpen = false
    }}>
      <div class="settings-modal branch-create-modal force-push-modal" role="alertdialog" aria-modal="true" aria-labelledby="force-push-title" aria-describedby="force-push-description" tabindex="-1">
        <header class="branch-create-header">
          <div class="branch-create-heading">
            <span class="force-push-mark" aria-hidden="true">!</span>
            <div>
              <span class="branch-create-kicker">DESTRUCTIVE ACTION</span>
              <h2 id="force-push-title">Force push this branch?</h2>
              <p>This can overwrite commits on the remote branch.</p>
            </div>
          </div>
        </header>
        <div class="force-push-body">
          <div class="force-push-warning">
            <span class="force-push-warning-icon" aria-hidden="true">↥</span>
            <span id="force-push-description">Only continue if you intend to replace the remote branch history.</span>
          </div>
        </div>
        <footer class="branch-create-footer">
          <button type="button" class="branch-create-cancel" onclick={() => (forcePushModalOpen = false)}>Cancel</button>
          <button type="button" class="force-push-confirm" onclick={startForcePush}>Force push<span aria-hidden="true">→</span></button>
        </footer>
      </div>
    </div>
  {/if}

  {#if rebasePullModalOpen}
    <div class="modal-backdrop" role="presentation" onclick={(event) => {
      if (event.target === event.currentTarget) rebasePullModalOpen = false
    }}>
      <div class="settings-modal branch-create-modal" role="alertdialog" aria-modal="true" aria-labelledby="rebase-pull-title" aria-describedby="rebase-pull-description" tabindex="-1">
        <header class="branch-create-header">
          <div class="branch-create-heading">
            <span class="branch-create-mark" aria-hidden="true">↓</span>
            <div>
              <span class="branch-create-kicker">REBASE PULL</span>
              <h2 id="rebase-pull-title">Rebase onto the upstream?</h2>
              <p>Replays your local commits on top of the remote branch.</p>
            </div>
          </div>
        </header>
        <div class="force-push-body">
          <div class="branch-switch-target">
            <span class="branch-type" aria-hidden="true">⌥</span>
            <span id="rebase-pull-description">Use this when Pull fails because the branch diverged. Conflicts pause the rebase so you can resolve them.</span>
          </div>
        </div>
        <footer class="branch-create-footer">
          <button type="button" class="branch-create-cancel" onclick={() => (rebasePullModalOpen = false)}>Cancel</button>
          <button type="button" class="branch-create-confirm" onclick={startRebasePull}>Rebase pull<span aria-hidden="true">→</span></button>
        </footer>
      </div>
    </div>
  {/if}

  {#if fileContextMenu}
    <div
      class="file-context-menu"
      role="menu"
      tabindex="-1"
      aria-label={`Actions for ${fileContextMenu.path}`}
      style={`left: ${fileContextMenu.x}px; top: ${fileContextMenu.y}px`}
    >
      <button type="button" role="menuitem" onclick={() => void openContextMenuFile()}>Open file</button>
      {#if isMacPlatform}
        <button type="button" role="menuitem" onclick={() => void showContextMenuFileInFinder()}>Show in Finder</button>
      {/if}
      <button type="button" role="menuitem" onclick={() => {
        revertFilePaths = [...selectedFilePaths]
        fileContextMenu = null
      }}>Revert{selectedFilePaths.length > 1 ? ` ${selectedFilePaths.length} files` : ''}</button>
    </div>
  {/if}

  {#if revertFilePaths.length > 0}
    <div class="modal-backdrop" role="presentation" onclick={(event) => {
      if (event.target === event.currentTarget && !changingFiles) revertFilePaths = []
    }}>
      <div class="settings-modal branch-create-modal force-push-modal file-revert-modal" role="alertdialog" aria-modal="true" aria-labelledby="file-revert-title" aria-describedby="file-revert-description" tabindex="-1">
        <header class="branch-create-header">
          <div class="branch-create-heading">
            <span class="force-push-mark" aria-hidden="true">!</span>
            <div>
              <span class="branch-create-kicker">DESTRUCTIVE ACTION</span>
              <h2 id="file-revert-title">Revert changes to {revertFilePaths.length === 1 ? 'this file?' : 'these files?'}</h2>
              <p>All staged and unstaged changes will be discarded.</p>
            </div>
          </div>
        </header>
        <div class="force-push-body">
          <div class="force-push-warning">
            <span class="force-push-warning-icon" aria-hidden="true">↶</span>
            <span id="file-revert-description">This restores {#each revertFilePaths as path, index}<code>{path}</code>{index < revertFilePaths.length - 1 ? ', ' : ''}{/each} to HEAD. This action cannot be undone.</span>
          </div>
        </div>
        <footer class="branch-create-footer">
          <button type="button" class="branch-create-cancel" disabled={changingFiles} onclick={() => (revertFilePaths = [])}>Cancel</button>
          <button type="button" class="force-push-confirm" disabled={changingFiles} onclick={() => void confirmRevertFiles()}>{changingFiles ? 'Reverting…' : `Revert ${revertFilePaths.length === 1 ? 'file' : `${revertFilePaths.length} files`}`}<span aria-hidden="true">→</span></button>
        </footer>
      </div>
    </div>
  {/if}

  {#if switchModalOpen}
    <div class="modal-backdrop" role="presentation" onclick={(event) => {
      if (event.target === event.currentTarget && switchingBranch === null) switchModalOpen = false
    }}>
      <div class="settings-modal branch-switch-modal" role="dialog" aria-modal="true" aria-labelledby="branch-switch-title" tabindex="-1">
        <header class="settings-modal-header">
          <div>
            <span class="eyebrow">{repository.name}</span>
            <h2 id="branch-switch-title">Switch branch</h2>
          </div>
          <button class="settings-close" aria-label="Close branch switcher" disabled={switchingBranch !== null} onclick={() => (switchModalOpen = false)}>×</button>
        </header>
        <div class="branch-switch-list" aria-label="Repository branches">
          {#if switchBranchesLoading}
            <div class="branch-switch-message">Loading branches…</div>
          {:else if switchBranchesError}
            <div class="branch-switch-message branch-switch-error" role="alert">Unable to load branches: {switchBranchesError}</div>
          {:else if switchBranches.filter((branch) => branch.type === 'local').length === 0}
            <div class="branch-switch-message">No local branches found.</div>
          {:else}
            {#each switchBranches.filter((branch) => branch.type === 'local') as branch (branch.ref)}
              <button
                class="branch-switch-option"
                class:current={branch.isCurrent}
                disabled={branch.isCurrent || switchingBranch !== null}
                aria-current={branch.isCurrent ? 'true' : undefined}
                onclick={() => void chooseBranch(branch)}
              >
                <span class="branch-type">⑂</span>
                <span class="branch-copy">
                  <strong>{branch.name}</strong>
                  <small>{branch.isCurrent && branch.upstream ? `Current branch · ↑${branch.ahead} ↓${branch.behind} · ${branch.upstream}` : branch.isCurrent ? 'Current branch' : branch.upstream ? `↑${branch.ahead} ↓${branch.behind}` : 'Local branch'}</small>
                </span>
                {#if switchingBranch === branch.name}<span class="branch-status">Switching…</span>{:else if branch.isCurrent}<span class="current-tag">current</span>{/if}
              </button>
            {/each}
          {/if}
        </div>
      </div>
    </div>
  {/if}

  {#if pendingSwitchBranch}
    <div class="modal-backdrop switch-confirm-backdrop" role="presentation" onclick={(event) => {
      if (event.target === event.currentTarget) cancelBranchSwitch()
    }}>
      <div class="settings-modal branch-create-modal branch-switch-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="branch-switch-confirm-title" aria-describedby="branch-switch-confirm-description" tabindex="-1">
        <header class="branch-create-header">
          <div class="branch-create-heading">
            <span class="branch-create-mark" aria-hidden="true">⑂</span>
            <div>
              <span class="branch-create-kicker">SWITCH BRANCH</span>
              <h2 id="branch-switch-confirm-title">Switch to this branch?</h2>
              <p>Your working tree in {repository.name} will be updated to {pendingSwitchBranch.name}.</p>
            </div>
          </div>
          <button type="button" class="settings-close" aria-label="Close branch switch confirmation" disabled={switchingBranch !== null} onclick={cancelBranchSwitch}>×</button>
        </header>
        <div class="branch-switch-confirm-body">
          {#if switchBranchError}
            <div class="branch-create-error" role="alert">
              <span aria-hidden="true">!</span>
              <span><strong>Couldn’t switch branch</strong><small>{switchBranchError}</small></span>
            </div>
          {:else}
            <div class="branch-switch-target">
              <span class="branch-type" aria-hidden="true">⑂</span>
              <strong>{pendingSwitchBranch.name}</strong>
              <span class="branch-switch-target-tag">TARGET</span>
            </div>
            <p id="branch-switch-confirm-description">{changeCount > 0
              ? `${changeCount} uncommitted change${changeCount === 1 ? '' : 's'} will be carried over if Git allows it, otherwise the switch is refused.`
              : 'The working tree is clean. HEAD will move to this branch.'}</p>
          {/if}
        </div>
        <footer class="branch-create-footer">
          <button type="button" class="branch-create-cancel" disabled={switchingBranch !== null} onclick={cancelBranchSwitch}>Back</button>
          <button type="button" class="branch-create-confirm" disabled={switchingBranch !== null} onclick={() => void confirmBranchSwitch()}>
            {#if switchingBranch}<span class="branch-create-spinner" aria-hidden="true"></span>{/if}
            {switchingBranch ? 'Switching…' : 'Switch branch'}
            {#if !switchingBranch}<span aria-hidden="true">→</span>{/if}
          </button>
        </footer>
      </div>
    </div>
  {/if}

  {#if stashModalOpen}
    <div class="modal-backdrop" role="presentation" onclick={(event) => {
      if (event.target === event.currentTarget && !stashing) cancelStash()
    }}>
      <div class="settings-modal branch-create-modal" role="dialog" aria-modal="true" aria-labelledby="stash-title" aria-describedby="stash-description">
        <header class="branch-create-header">
          <div class="branch-create-heading">
            <span class="branch-create-mark" aria-hidden="true">⌸</span>
            <div>
              <span class="branch-create-kicker">SET ASIDE WORK</span>
              <h2 id="stash-title">Stash staged changes</h2>
              <p id="stash-description">Only staged changes are saved. Unstaged and untracked files stay in your working tree.</p>
            </div>
          </div>
          <button type="button" class="settings-close" aria-label="Close stash dialog" disabled={stashing} onclick={cancelStash}>×</button>
        </header>
        <div class="branch-create-body">
          <div class="branch-create-source">
            <span class="branch-create-source-icon" aria-hidden="true">⌁</span>
            <span class="branch-create-source-copy">
              <span class="branch-create-label">STASHING</span>
              <strong>{stagedFiles.length} staged change{stagedFiles.length === 1 ? '' : 's'}</strong>
            </span>
            <span class="branch-create-source-tag">INDEX</span>
          </div>
          {#if unstagedFiles.length > 0}
            <p class="stash-modal-note">{unstagedFiles.length} unstaged or untracked change{unstagedFiles.length === 1 ? '' : 's'} will not be stashed.</p>
          {/if}
          <div class="branch-create-name-field">
            <label for="stash-message">Message (optional)</label>
            <input id="stash-message" bind:value={stashMessage} placeholder="e.g. WIP on search rework" autocomplete="off" spellcheck="false" disabled={stashing} />
            <span class="branch-create-hint">Shown in the Stashes tab so you can find this later.</span>
          </div>
          {#if stashError}
            <div class="branch-create-error" role="alert">
              <span aria-hidden="true">!</span>
              <span><strong>Couldn’t stash changes</strong><small>{stashError}</small></span>
            </div>
          {/if}
        </div>
        <footer class="branch-create-footer">
          <button type="button" class="branch-create-cancel" disabled={stashing} onclick={cancelStash}>Cancel</button>
          <button type="button" class="branch-create-confirm" disabled={stashing} onclick={() => void confirmStash()}>
            {#if stashing}<span class="branch-create-spinner" aria-hidden="true"></span>{/if}
            {stashing ? 'Stashing…' : 'Stash changes'}
            {#if !stashing}<span aria-hidden="true">→</span>{/if}
          </button>
        </footer>
      </div>
    </div>
  {/if}

  {#if createBranchModalOpen}
    <div class="modal-backdrop" role="presentation" onclick={(event) => {
      if (event.target === event.currentTarget && !creatingBranch) createBranchModalOpen = false
    }}>
      <div class="settings-modal branch-create-modal" role="dialog" aria-modal="true" aria-labelledby="branch-create-title">
        <header class="branch-create-header">
          <div class="branch-create-heading">
            <span class="branch-create-mark" aria-hidden="true">⑂</span>
            <div>
              <span class="branch-create-kicker">NEW WORKING LINE</span>
              <h2 id="branch-create-title">Create a branch</h2>
              <p>Start a new line of work in {repository.name}.</p>
            </div>
          </div>
          <button type="button" class="settings-close" aria-label="Close branch creation" disabled={creatingBranch} onclick={() => (createBranchModalOpen = false)}>×</button>
        </header>
        <form class="branch-create-form" onsubmit={confirmCreateBranch}>
          <div class="branch-create-body">
            <div class="branch-create-source">
              <span class="branch-create-source-icon" aria-hidden="true">⌁</span>
              <span class="branch-create-source-copy">
                <span class="branch-create-label">BRANCHING FROM</span>
                <strong title={currentBranch ?? 'detached HEAD'}>{currentBranch ?? 'Detached HEAD'}</strong>
              </span>
              <span class="branch-create-source-tag">CURRENT</span>
            </div>
            <div class="branch-create-name-field">
              <label for="new-branch-name">Branch name</label>
              <input id="new-branch-name" bind:value={newBranchName} placeholder="e.g. feature/search" autocomplete="off" spellcheck="false" required disabled={creatingBranch} />
              <span class="branch-create-hint">Use a descriptive name for this piece of work.</span>
            </div>
            {#if createBranchError}
              <div class="branch-create-error" role="alert">
                <span aria-hidden="true">!</span>
                <span><strong>Couldn’t create branch</strong><small>{createBranchError}</small></span>
              </div>
            {/if}
          </div>
          <footer class="branch-create-footer">
            <button type="button" class="branch-create-cancel" disabled={creatingBranch} onclick={() => (createBranchModalOpen = false)}>Cancel</button>
            <button type="submit" class="branch-create-confirm" disabled={creatingBranch || !newBranchName.trim()}>
              {#if creatingBranch}<span class="branch-create-spinner" aria-hidden="true"></span>{/if}
              {creatingBranch ? 'Creating branch…' : 'Create branch'}
              {#if !creatingBranch}<span aria-hidden="true">→</span>{/if}
            </button>
          </footer>
        </form>
      </div>
    </div>
  {/if}

  <!-- Second layer of the create flow, matching the stacked-dialog pattern used
       by Switch: its own backdrop, so one Escape dismisses only this. -->
  {#if createdBranchName}
    <div class="modal-backdrop" role="presentation" onclick={(event) => {
      if (event.target === event.currentTarget && !switchingToCreated) stayOnCurrentBranch()
    }}>
      <div
        class="settings-modal branch-create-modal branch-switch-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="branch-switch-title"
        aria-describedby="branch-switch-description"
      >
        <header class="branch-create-header">
          <div class="branch-create-heading">
            <span class="branch-create-mark" aria-hidden="true">⑂</span>
            <div>
              <span class="branch-create-kicker">BRANCH CREATED</span>
              <h2 id="branch-switch-title">Switch to {createdBranchName}?</h2>
              <p id="branch-switch-description">
                You are still on {currentBranch ?? 'a detached HEAD'}. Switching moves your
                uncommitted changes with you, so commits land on {createdBranchName}.
              </p>
            </div>
          </div>
          <button type="button" class="settings-close" aria-label="Close" disabled={switchingToCreated} onclick={stayOnCurrentBranch}>×</button>
        </header>
        {#if switchToCreatedError}
          <!-- A failed switch is not a failed create: the branch exists and is
               listed. Only the switch was refused, and Git's own reason says
               why (typically a locally modified file that differs between the
               two branches). -->
          <div class="branch-create-body">
            <p class="branch-create-error" role="alert">{switchToCreatedError}</p>
          </div>
        {/if}
        <footer class="branch-create-footer">
          <button type="button" class="branch-create-cancel" disabled={switchingToCreated} onclick={stayOnCurrentBranch}>
            Stay on {currentBranch ?? 'current'}
          </button>
          <button type="button" class="branch-create-confirm" disabled={switchingToCreated} onclick={() => void switchToCreatedBranch()}>
            {#if switchingToCreated}<span class="branch-create-spinner" aria-hidden="true"></span>{/if}
            {switchingToCreated ? 'Switching…' : `Switch to ${createdBranchName}`}
            {#if !switchingToCreated}<span aria-hidden="true">→</span>{/if}
          </button>
        </footer>
      </div>
    </div>
  {/if}

  {#if selectedCommit}
    <section class="commit-view" aria-label="Commit view">
      <header class="commit-view-header">
        <h2>Commit {selectedCommit.shortHash}</h2>
        <button onclick={onclosecommitview} aria-label="Close commit view">×</button>
      </header>
      <div class="commit-view-body">
        <p>{selectedCommit.subject}</p>
        <small>{selectedCommit.authorName} · {formatDateShort(selectedCommit.committedAt)}</small>
        {#if commitViewLoading}
          <p>Loading changed files…</p>
        {:else if commitViewError}
          <p class="error-banner" role="alert">Unable to load changed files: {commitViewError}</p>
        {:else}
          <h3>Changed files ({commitViewFiles.length})</h3>
          {#if commitViewFiles.length === 0}
            <p>No changed files.</p>
          {:else}
            <ul>
              {#each commitViewFiles as file}
                <li><button type="button" onclick={() => onopenfile(selectedCommit!.hash, file)}>{file}</button></li>
              {/each}
            </ul>
          {/if}
        {/if}
      </div>
    </section>
  {:else if error}
    <div class="error-banner">Unable to load repository: {error}</div>
  {:else if loading}
    <div class="loading">Loading repository…</div>
  {:else}
    <div id="repository-content" class="repository-content" class:showing-changes={showChanges && status !== null}>
    {#if showChanges && status}
      <section class="changes-view center-view" aria-label="Working tree changes">
        <CenterViewHeading label="WORKING TREE CHANGES">
          {#snippet actions()}
            <button class="changes-refresh" aria-label="Refresh working tree" title="Refresh working tree" disabled={refreshingChanges || changingFiles || committing} onclick={() => void refreshWorkingTree()}>
              <span class:spinning={refreshingChanges} aria-hidden="true">↻</span>
              <span>{refreshingChanges ? 'Refreshing…' : 'Refresh'}</span>
            </button>
            {#if stagedFiles.length > 0}
              <button
                class="changes-stash-trigger"
                disabled={changingFiles || committing || stashing}
                title="Stash staged changes only"
                onclick={() => (stashModalOpen = true)}
              >Stash</button>
              <button
                class="changes-commit-trigger"
                disabled={changingFiles || committing}
                onclick={() => void toggleCommitPanel()}
              >Commit</button>
            {/if}
            <span class="changes-count">{changeCount} change{changeCount === 1 ? '' : 's'}</span>
          {/snippet}
        </CenterViewHeading>
        {#if changeError}
          <div class="change-error" role="alert">Unable to update changes: {changeError}</div>
        {/if}
        <div
          class="changes-panels"
          style={`--unstaged-ratio: ${changesSplitRatio}fr; --staged-ratio: ${100 - changesSplitRatio}fr`}
          bind:this={changesPanelsElement}
        >
          <section class="changes-panel" aria-labelledby="unstaged-heading">
            <header>
              <label>
                <input
                  type="checkbox"
                  aria-label="Stage all unstaged changes"
                  checked={false}
                  disabled={changingFiles || stageableUnstagedFiles.length === 0}
                  onchange={(event) => {
                    console.log('[RepositoryView] unstaged header checkbox change', {
                      checked: event.currentTarget.checked,
                      paths: stageableUnstagedFiles.map((file) => file.path),
                    })
                    void setFilesStaged(stageableUnstagedFiles.map((file) => file.path), true)
                  }}
                />
                <span id="unstaged-heading">Unstaged</span>
              </label>
              <small>{unstagedFiles.length}</small>
            </header>
            <ul role="listbox" aria-label="Unstaged files" aria-multiselectable="true">
              {#each unstagedFiles as file, index (`${file.path}-${index}`)}
                {@const isUntracked = file.kind === 'untracked'}
                {@const isConflicted = file.kind === 'conflicted'}
                <!-- `C` for conflicted, not Git's own `UU`: the badge sits beside
                     an `M` and a `U` on one-character columns, and `UU` reads as
                     a doubled `U` there rather than as a conflict type. The ⚠
                     marker and the amber colour carry the meaning. -->
                {@const statusLetter = isUntracked ? 'U' : isConflicted ? 'C' : file.kind === 'modified' ? 'M' : file.kind.slice(0, 1).toUpperCase()}
                <li
                  class:selected={selectedFilePaths.includes(file.path)}
                  oncontextmenu={(event) => openFileContextMenu(event, file.path)}
                  onpointerdown={(event) => startFileDrag(event, file.path)}
                  onpointerenter={(event) => extendFileDrag(event, file.path, selectableFilePaths)}
                  onclick={(event) => selectFileRow(event, file.path, selectableFilePaths)}
                  onkeydown={(event) => handleFileRowKeydown(event, file.path, selectableFilePaths)}
                  role="option"
                  tabindex="0"
                  aria-selected={selectedFilePaths.includes(file.path)}
                >
                  <!-- Not a <label>: only the checkbox stages, so clicking the
                       file name (or dead space) can never toggle it. The checkbox
                       keeps its aria-label for the accessible name. -->
                  <div class="change-row" class:change-row-conflicted={isConflicted}>
                    {#if isConflicted}
                      <!-- No stage checkbox. `git add` on an unresolved path does
                           not stage content, it records a resolution -- so
                           offering the control would invite a tick that either
                           errors or marks a still-broken file resolved. The row
                           is the affordance: open it and resolve in the Diff tab. -->
                      <span class="change-conflict-mark" role="img" aria-label="Conflicted">⚠</span>
                    {:else}
                      <input
                        class="change-toggle"
                        type="checkbox"
                        aria-label={`Stage ${file.path}`}
                        checked={false}
                        disabled={changingFiles}
                        onchange={(event) => {
                          console.log('[RepositoryView] unstaged row checkbox change', { path: file.path, checked: event.currentTarget.checked })
                          void setFilesStaged([file.path], true)
                        }}
                      />
                    {/if}
                    <a
                      class="change-file-link"
                      class:active={activeWorkingTreeDiff?.filePath === file.path && activeWorkingTreeDiff.staged === false}
                      href={`#working-tree-${encodeURIComponent(file.path)}`}
                      title={file.path}
                      aria-label={isConflicted ? `Resolve conflicts in ${file.path}` : `Open diff for ${file.path}`}
                      onclick={(event) => {
                        event.preventDefault()
                        onopenworkingtreefile(file.path, false, isUntracked)
                      }}
                    >
                      <code>{file.path}</code>
                    </a>
                    <small
                      class="change-status"
                      class:status-modified={!isUntracked && !isConflicted}
                      class:status-untracked={isUntracked}
                      class:status-conflicted={isConflicted}
                      title={file.kind}
                    >{statusLetter}</small>
                  </div>
                </li>
              {:else}
                <li class="changes-empty">No unstaged changes</li>
              {/each}
            </ul>
          </section>
          <Resizer
            orientation="vertical"
            step={16}
            ariaLabel="Resize staged and unstaged changes"
            onresize={(delta) => onchangessplitresize(delta, changesPanelsElement?.clientWidth ?? 0)}
            onresizeend={onchangessplitresizeend}
          />
          <section class="changes-panel" aria-labelledby="staged-heading">
            <header>
              <label>
                <input
                  type="checkbox"
                  aria-label="Unstage all staged changes"
                  checked={stagedFiles.length > 0}
                  disabled={changingFiles || stagedFiles.length === 0}
                  onchange={(event) => {
                    console.log('[RepositoryView] staged header checkbox change', {
                      checked: event.currentTarget.checked,
                      paths: stagedFiles.map((file) => file.path),
                    })
                    void setFilesStaged(stagedFiles.map((file) => file.path), false)
                  }}
                />
                <span id="staged-heading">Staged</span>
              </label>
              <small>{status.staged.length}</small>
            </header>
            <ul role="listbox" aria-label="Staged files" aria-multiselectable="true">
              {#each stagedFiles as file, index (`${file.path}-${index}`)}
                {@const isUntracked = file.kind === 'untracked'}
                {@const statusLetter = isUntracked ? 'U' : file.kind === 'modified' ? 'M' : file.kind.slice(0, 1).toUpperCase()}
                <li
                  class:selected={selectedFilePaths.includes(file.path)}
                  oncontextmenu={(event) => openFileContextMenu(event, file.path)}
                  onpointerdown={(event) => startFileDrag(event, file.path)}
                  onpointerenter={(event) => extendFileDrag(event, file.path, selectableFilePaths)}
                  onclick={(event) => selectFileRow(event, file.path, selectableFilePaths)}
                  onkeydown={(event) => handleFileRowKeydown(event, file.path, selectableFilePaths)}
                  role="option"
                  tabindex="0"
                  aria-selected={selectedFilePaths.includes(file.path)}
                >
                  <!-- Same as the unstaged row: the checkbox is the only toggle. -->
                  <div class="change-row">
                    <input
                      class="change-toggle"
                      type="checkbox"
                      aria-label={`Unstage ${file.path}`}
                      checked={true}
                      disabled={changingFiles}
                      onchange={(event) => {
                        console.log('[RepositoryView] staged row checkbox change', { path: file.path, checked: event.currentTarget.checked })
                        void setFilesStaged([file.path], false)
                      }}
                    />
                    <a
                      class="change-file-link"
                      class:active={activeWorkingTreeDiff?.filePath === file.path && activeWorkingTreeDiff.staged === true}
                      href={`#working-tree-${encodeURIComponent(file.path)}`}
                      title={file.path}
                      aria-label={`Open diff for ${file.path}`}
                      onclick={(event) => {
                        event.preventDefault()
                        onopenworkingtreefile(file.path, true, isUntracked)
                      }}
                    ><code>{file.path}</code></a>
                    <small class="change-status" class:status-modified={!isUntracked} class:status-untracked={isUntracked} title={file.kind}>{statusLetter}</small>
                  </div>
                </li>
              {:else}
                <li class="changes-empty">No staged changes</li>
              {/each}
            </ul>
          </section>
        </div>
        {#if commitPanelOpen && stagedFiles.length > 0}
          <form
            class="changes-commit-panel"
            aria-label="Commit staged changes"
            onsubmit={(event) => {
              event.preventDefault()
              void commitStagedChanges()
            }}
          >
            <label for="commit-message">Commit message</label>
            <textarea
              id="commit-message"
              bind:this={commitMessageElement}
              bind:value={commitMessage}
              placeholder="Describe the staged changes…"
              rows="3"
              disabled={committing}
              onkeydown={handleCommitMessageKeydown}
            ></textarea>
            <button class="changes-commit-save" type="submit" disabled={committing || !commitMessage.trim()}>
              {committing ? 'Committing…' : 'Save commit'}
            </button>
          </form>
        {/if}
      </section>
    {:else}
    <section class="history center-view" aria-label="Commit history">
      <CenterViewHeading label="COMMIT HISTORY">
        {#snippet actions()}
          <button
            class="changes-refresh"
            aria-label="Refresh commit history"
            title="Refresh commit history"
            disabled={refreshingHistory}
            onclick={() => void refreshHistory()}
          >
            <span class:spinning={refreshingHistory} aria-hidden="true">↻</span>
            <span>{refreshingHistory ? 'Refreshing…' : 'Refresh'}</span>
          </button>
          <button
            class="filter-button"
            aria-expanded={filterOpen}
            aria-controls="history-filter-input"
            onclick={() => {
              filterOpen = !filterOpen
              if (!filterOpen) historyFilter = ''
            }}
          >☷ Filter</button>
          {#if filterOpen}
            <input
              id="history-filter-input"
              class="history-filter-input"
              type="search"
              aria-label="Filter commits"
              placeholder="Message, author, hash, or ref"
              bind:value={historyFilter}
            />
          {/if}
        {/snippet}
      </CenterViewHeading>
      {#if historyError}
        <div class="change-error" role="alert">Unable to refresh history: {historyError}</div>
      {/if}
      <div class="commit-list">
        {#each filteredCommits as commit (commit.hash)}
          {@const message = fullCommitMessage(commit)}
          {@const firstLine = message.split(/\r?\n/, 1)[0]}
          <div class="commit-entry">
            <div class="commit-row">
              <button
                class="commit-toggle"
                aria-expanded={expandedCommits[commit.hash] ?? false}
                aria-controls={`commit-files-${commit.hash}`}
                aria-label={`${expandedCommits[commit.hash] ? 'Collapse' : 'Expand'} files for commit ${commit.shortHash}`}
                onclick={() => void toggleCommit(commit)}
              >
                <span class="commit-dot" aria-hidden="true" class:expanded={expandedCommits[commit.hash]}></span>
              </button>
              <div class="commit-message">
                <button class="commit-subject" type="button" aria-label={message}>
                  <span class="commit-subject-line">{firstLine}</span>
                  {#if message !== firstLine}
                    <span class="commit-message-tooltip" role="tooltip">{message}</span>
                  {/if}
                </button>
                <small>{commit.authorName} · {formatDateShort(commit.committedAt)}</small>
              </div>
              <code>{commit.shortHash}</code>
            </div>
            {#if expandedCommits[commit.hash]}
              <div class="commit-files" id={`commit-files-${commit.hash}`}>
                {#if loadingCommitFiles[commit.hash]}
                  <small>Loading committed files…</small>
                {:else if commitFileErrors[commit.hash]}
                  <small class="commit-files-error">Unable to load files: {commitFileErrors[commit.hash]}</small>
                {:else if (commitFiles[commit.hash] ?? []).length === 0}
                  <small>No files in this commit.</small>
                {:else}
                  <ul>
                    {#each commitFiles[commit.hash] ?? [] as path (path)}
                      <li>
                        <a
                          class="commit-file-link"
                          href={`#commit-${commit.hash}-${encodeURIComponent(path)}`}
                          onclick={(event) => {
                            event.preventDefault()
                            onopenfile(commit.hash, path)
                          }}
                        ><code>{path}</code></a>
                      </li>
                    {/each}
                  </ul>
                {/if}
              </div>
            {/if}
          </div>
        {/each}
        {#if filteredCommits.length === 0}
          <div class="empty-sidebar">
            {commits.length === 0 ? 'No commits yet.' : 'No commits match this filter.'}
          </div>
        {/if}
      </div>
    </section>

    {/if}
    </div>
  {/if}
</main>
