<script lang="ts">
  import TopBar from './lib/components/TopBar.svelte'
  import RepositorySidebar from './lib/components/RepositorySidebar.svelte'
  import FileHistoryView from './lib/components/FileHistoryView.svelte'
  import RepositoryView from './lib/components/RepositoryView.svelte'
  import DetailsSidebar from './lib/components/DetailsSidebar.svelte'
  import ConsolePanel from './lib/components/ConsolePanel.svelte'
  import SettingsModal from './lib/components/SettingsModal.svelte'
  import ToastStack from './lib/components/ToastStack.svelte'
  import Resizer from './lib/components/Resizer.svelte'
  import { type Commit, type ConflictStyle, type Repository } from './lib/types'
  import { repositoryStore } from './lib/stores/repositories.svelte'
  import { actionButtonStore, type ActionButtonCommand } from './lib/stores/action-buttons.svelte'
  import { tabStore } from './lib/stores/tabs.svelte'
  import { consoleStore } from './lib/stores/console.svelte'
  import { syncStore } from './lib/stores/sync.svelte'
  import { formatDateTime } from './lib/format-date'
  import { getUiScaleShortcut, isConsoleToggleShortcut } from './lib/keyboard'
  import { fetch as gitFetch, loadCommitFileDiff, loadCommitFiles, loadFileImageSides, loadStatus, loadWorkingTreeFileDiff, probePushSafety, pull as gitPull, push as gitPush, runGit, switchBranch } from './lib/services/git'
  import { isImagePath } from './lib/services/image-path'
  import type { FileImageSides } from './lib/types'
  import { openFileWithDefaultApp } from './lib/tauri'
  import { diagnosePull, diagnosePush } from './lib/services/push-recovery'
  import { toastStore } from './lib/stores/toasts.svelte'
  import { DEFAULT_LAYOUT, loadPreferences, savePreferences, toRightSidebarTab, type DiffContextLines, type DiffStyle, type RightSidebarTab } from './lib/services/preferences'
  import { resolveWorkingTreeDiffSelection } from './lib/services/working-tree-diff'
  import { CENTER_MIN_WIDTH, availableShellWidth, fitSidebarsAroundCenter } from './lib/services/workspace-layout'
  import { onMount } from 'svelte'

  // View model the presentation components still render (mock-era shape).
  type ViewRepository = Repository & { branch: string; status: string }
  const viewRepositories = $derived<ViewRepository[]>(repositoryStore.repositories.map((repo) => ({
    ...repo,
    branch: 'main',
    status: 'Clean',
  })))
  const selectedViewRepository = $derived(
    viewRepositories.find((repo) => repo.id === tabStore.activeTab) ?? null,
  )

  type CommitFileDiff = {
    commitHash: string
    filePath: string
    source: 'commit' | 'working-tree'
    staged?: boolean
    untracked?: boolean
    /** Textual unified patch, or empty when `kind` is `image`. */
    content: string
    /** Diff body kind: line patch vs old/new image panes (#4). */
    kind: 'text' | 'image'
    images: FileImageSides | null
    loading: boolean
    error: string | null
  }
  /** The file whose history is open in the center panel, plus its repository. */
  type FileHistoryTarget = {
    repositoryId: Repository['id']
    filePath: string
  }
  let selectedDiff = $state<CommitFileDiff | null>(null)
  /** Drives the active file-link marker in Changes; independent of row multi-select. */
  const activeWorkingTreeDiff = $derived(
    selectedDiff?.source === 'working-tree'
      ? { filePath: selectedDiff.filePath, staged: selectedDiff.staged ?? false }
      : null,
  )
  /**
   * The single file history open in the center panel.
   *
   * The center column has no tab bar — repository selection already lives in the
   * left sidebar — so this is one target rather than a list. The repository is
   * carried here so the history header can name it and so a diff opened from an
   * expanded commit is attributed to the repository the history belongs to.
   */
  let activeFileHistory = $state<FileHistoryTarget | null>(null)
  let diffRequest = 0
  let settingsOpen = $state(false)
  let diffStyle = $state<DiffStyle>('visual')
  let conflictStyle = $state<ConflictStyle>('inline')
  let diffContextLines = $state<DiffContextLines>(5)
  // Scale is stored as an offset from the default 100% zoom; 0 is reset.
  let uiScalePercent = $state(0)
  let changesSplitRatioPercent = $state(DEFAULT_LAYOUT.changesSplitRatioPercent)
  let graphRatioPercent = $state(DEFAULT_LAYOUT.graphRatioPercent)
  let leftSidebarTab = $state<'Repositories' | 'Search'>('Repositories')
  let rightSidebarTab = $state<RightSidebarTab>('Details')
  let collapsedGroupIds = $state<string[]>([])
  let repositoryRefreshKey = $state(0)
  let lastWorkingTreeStatusSignature = ''
  let selectedCommit = $state<Commit | null>(null)
  let selectedCommitFiles = $state<string[]>([])
  let selectedCommitFilesError = $state<string | null>(null)
  let selectedCommitFilesLoading = $state(false)
  let commitFileMenu = $state<{ path: string; x: number; y: number } | null>(null)
  let selectedHistoryCommit = $state<Commit | null>(null)
  let commitViewReturn = $state<Commit | null>(null)

  $effect(() => {
    const commit = selectedCommit
    selectedCommitFiles = []
    selectedCommitFilesError = null
    if (!commit || !selectedViewRepository) return
    selectedCommitFilesLoading = true
    void loadCommitFiles(selectedViewRepository.id, selectedViewRepository.path, commit.hash)
      .then((files) => {
        if (selectedCommit?.hash === commit.hash) selectedCommitFiles = files
      })
      .catch((caught) => {
        if (selectedCommit?.hash === commit.hash) {
          selectedCommitFilesError = caught instanceof Error ? caught.message : 'Unable to load committed files'
        }
      })
      .finally(() => {
        if (selectedCommit?.hash === commit.hash) selectedCommitFilesLoading = false
      })
  })

  async function openCommitFile(commitHash: string, filePath: string) {
    await showCommitFile(selectedViewRepository, commitHash, filePath)
  }

  function openCommitFileHistory(commit: Commit, filePath: string) {
    commitViewReturn = commit
    selectedCommit = null
    selectedHistoryCommit = null
    activeFileHistory = selectedViewRepository
      ? { repositoryId: selectedViewRepository.id, filePath }
      : null
  }

  function closeActiveFileHistoryView() {
    activeFileHistory = null
    selectedHistoryCommit = null
    if (commitViewReturn) {
      selectedCommit = commitViewReturn
      commitViewReturn = null
    }
  }

  async function revertFileToCommit(commitHash: string, filePath: string) {
    const repository = selectedViewRepository
    if (!repository) return
    try {
      await runGit('revert', repository.id, repository.path, ['restore', '--source', commitHash, '--', filePath])
      repositoryRefreshKey++
    } catch (caught) {
      toastStore.show({ severity: 'error', repositoryId: repository.id, title: 'Unable to revert file', body: caught instanceof Error ? caught.message : 'The file could not be reverted.', durationMs: 6000 })
    }
  }

  async function openCommitVersionInEditor(commitHash: string, filePath: string) {
    const repository = selectedViewRepository
    if (!repository) return
    try {
      await openFileWithDefaultApp(repository.path, filePath)
    } catch (caught) {
      toastStore.show({ severity: 'error', repositoryId: repository.id, title: 'Unable to open file version', body: caught instanceof Error ? caught.message : 'The file version could not be opened.', durationMs: 6000 })
    }
  }

  /**
   * Opens a file from an expanded commit in the file-history panel.
   *
   * A history can belong to a repository other than the one selected in the
   * left sidebar — search spans every repository — so the history's own
   * repository is resolved here. Reading `selectedViewRepository` instead would
   * load the patch from the wrong worktree and fail, or worse, show a same-named
   * file from another repository.
   */
  async function openHistoryCommitFile(commitHash: string, filePath: string) {
    const history = activeFileHistory
    if (!history) return
    const repository = viewRepositories.find((candidate) => candidate.id === history.repositoryId)
    if (!repository) return
    await showCommitFile(repository, commitHash, filePath)
  }

  async function showCommitFile(repository: ViewRepository | null, commitHash: string, filePath: string) {
    if (!repository) return
    rightCollapsed = false
    const request = ++diffRequest
    const image = isImagePath(filePath)
    selectedDiff = {
      commitHash,
      filePath,
      source: 'commit',
      content: '',
      kind: image ? 'image' : 'text',
      images: null,
      loading: true,
      error: null,
    }
    try {
      if (image) {
        const images = await loadFileImageSides(repository.id, repository.path, filePath, {
          kind: 'commit',
          commitHash,
        })
        if (request === diffRequest) {
          selectedDiff = {
            commitHash,
            filePath,
            source: 'commit',
            content: '',
            kind: 'image',
            images,
            loading: false,
            error: null,
          }
        }
        return
      }
      const content = await loadCommitFileDiff(
        repository.id,
        repository.path,
        commitHash,
        filePath,
        diffStyle === 'visual' ? diffContextLines : undefined,
      )
      if (request === diffRequest) {
        selectedDiff = {
          commitHash,
          filePath,
          source: 'commit',
          content,
          kind: 'text',
          images: null,
          loading: false,
          error: null,
        }
      }
    } catch (caught) {
      if (request === diffRequest) {
        selectedDiff = {
          commitHash,
          filePath,
          source: 'commit',
          content: '',
          kind: image ? 'image' : 'text',
          images: null,
          loading: false,
          error: caught instanceof Error ? caught.message : 'Unable to load diff',
        }
      }
    }
  }

  async function openWorkingTreeFile(filePath: string, staged: boolean, untracked: boolean) {
    const repository = selectedViewRepository
    if (!repository) return
    rightCollapsed = false
    const request = ++diffRequest
    const image = isImagePath(filePath)
    selectedDiff = {
      commitHash: staged ? 'INDEX' : 'WORKTREE',
      filePath,
      source: 'working-tree',
      staged,
      untracked,
      content: '',
      kind: image ? 'image' : 'text',
      images: null,
      loading: true,
      error: null,
    }
    try {
      if (image) {
        const images = await loadFileImageSides(repository.id, repository.path, filePath, {
          kind: 'workingTree',
          staged,
          untracked,
        })
        if (request === diffRequest) {
          selectedDiff = {
            commitHash: staged ? 'INDEX' : 'WORKTREE',
            filePath,
            source: 'working-tree',
            staged,
            untracked,
            content: '',
            kind: 'image',
            images,
            loading: false,
            error: null,
          }
        }
        return
      }
      const content = await loadWorkingTreeFileDiff(
        repository.id,
        repository.path,
        filePath,
        staged,
        untracked,
        diffContextLines,
      )
      if (request === diffRequest) {
        selectedDiff = {
          commitHash: staged ? 'INDEX' : 'WORKTREE',
          filePath,
          source: 'working-tree',
          staged,
          untracked,
          content,
          kind: 'text',
          images: null,
          loading: false,
          error: null,
        }
      }
    } catch (caught) {
      if (request === diffRequest) {
        selectedDiff = {
          commitHash: staged ? 'INDEX' : 'WORKTREE',
          filePath,
          source: 'working-tree',
          staged,
          untracked,
          content: '',
          kind: image ? 'image' : 'text',
          images: null,
          loading: false,
          error: caught instanceof Error ? caught.message : 'Unable to load diff',
        }
      }
    }
  }

  function closeCommitFileDiff() {
    diffRequest++
    selectedDiff = null
  }

  function reconcileWorkingTreeDiff() {
    const diff = selectedDiff
    const repository = selectedViewRepository
    if (!diff || diff.source !== 'working-tree' || !repository) return

    const status = syncStore.statusFor(repository.id)
    if (!status) return

    const next = resolveWorkingTreeDiffSelection(diff, status)
    if (!next) {
      closeCommitFileDiff()
      return
    }

    // Staging or unstaging can change which patch the open file represents.
    // Keep the selected file open, but follow it to the side that still has a
    // change. This also reloads the patch when both sides remain and the
    // selected side changed underneath it.
    void openWorkingTreeFile(diff.filePath, next.staged ?? false, next.untracked ?? false)
  }

  $effect(() => {
    const repository = selectedViewRepository
    const status = repository ? syncStore.statusFor(repository.id) : null
    const signature = status
      ? JSON.stringify({
          repositoryId: status.repositoryId,
          staged: status.staged.map((change) => [change.path, change.kind]),
          unstaged: status.unstaged.map((change) => [change.path, change.kind]),
          untracked: status.untracked.map((change) => [change.path, change.kind]),
        })
      : ''
    if (signature === lastWorkingTreeStatusSignature) return
    lastWorkingTreeStatusSignature = signature
    reconcileWorkingTreeDiff()
  })

  function closeCommitDetails() {
    selectedCommit = null
    commitViewReturn = null
    commitFileMenu = null
  }

  function selectRepository(repository: Repository) {
    const changingRepository = selectedViewRepository?.id !== repository.id
    activeFileHistory = null
    if (repositoryStore.selectedId !== repository.id) closeCommitFileDiff()
    // Commit details belong to the repository that was open when the commit
    // was chosen. Leaving them up loads that hash from the new worktree and
    // fails with "bad object".
    if (changingRepository) closeCommitDetails()
    repositoryStore.select(repository.id)
    tabStore.open(repository.id)
    tabStore.schedulePersist((openTabs, activeTab) =>
      repositoryStore.persistWithTabs(openTabs, activeTab),
    )
  }

  function openSearchFileHistory(repository: Repository, filePath: string) {
    activeFileHistory = { repositoryId: repository.id, filePath }
  }

  function closeActiveFileHistory() {
    activeFileHistory = null
  }

  function openSearchFileInEditor(repository: Repository, filePath: string): Promise<void> {
    return openFileWithDefaultApp(repository.path, filePath)
  }

  async function removeRepository(repository: Repository) {
    if (selectedViewRepository?.id === repository.id) closeCommitDetails()
    if (selectedDiff && repositoryStore.selectedId === repository.id) closeCommitFileDiff()
    tabStore.close(repository.id)
    await repositoryStore.remove(repository.id)
    repositoryStore.select(tabStore.activeTab ?? repositoryStore.selectedId)
    tabStore.schedulePersist((openTabs, activeTab) =>
      repositoryStore.persistWithTabs(openTabs, activeTab),
    )
  }

  /**
   * Names the platform's primary modifier for on-screen shortcut hints, so the
   * toast never tells a Windows or Linux user to hold a key they do not have.
   * Tauri reports the OS as `macOS` on macOS builds.
   */
  function primaryModifierLabel(): string {
    const platform = typeof navigator === 'undefined' ? '' : navigator.platform
    return /mac/i.test(platform) ? '⌘' : 'Ctrl'
  }

  /**
   * Explains a rejected push and tells the user where the force-push shortcut
   * lives, plus whether replacing the remote branch would actually lose work.
   *
   * The diagnosis is derived from the real Git output plus read-only probes,
   * so the toast can distinguish "your branch was amended; nothing on the
   * remote is at risk" from "the remote has commits and files you do not
   * have". The probes never mutate the repository.
   */
  async function notifyPushFailure(
    repository: Repository,
    remote: string,
    branch: string,
    stderr: string,
  ): Promise<void> {
    const modifier = primaryModifierLabel()
    const probes = await probePushSafety(repository.id, repository.path, remote, branch)
    const diagnosis = diagnosePush(stderr, probes, `Hold ${modifier} and click Push to force push.`)

    toastStore.show({
      severity: 'error',
      repositoryId: repository.id,
      title: diagnosis.title,
      body: `${diagnosis.remedy} ${diagnosis.facts}.`,
      shortcut: `${modifier} + Click Push`,
      shortcutLabel: 'Force push',
      shortcutHint: 'on the Push button',
      durationMs: null,
    })
  }

  /**
   * Explains a failed `--ff-only` pull. Divergence means remote and local both
   * moved; the remedy is rebase/merge onto the upstream. Force push is taught
   * on the push-failure path, not here.
   */
  async function notifyPullFailure(repository: Repository, stderr: string): Promise<void> {
    const modifier = primaryModifierLabel()
    const status = await loadStatus(repository.id, repository.path)
    const upstream = status.upstream
    const separator = upstream?.indexOf('/') ?? -1
    const remote = separator > 0 ? upstream!.slice(0, separator) : 'origin'
    const branch = separator > 0 ? upstream!.slice(separator + 1) : status.branch ?? 'HEAD'
    const probes = await probePushSafety(repository.id, repository.path, remote, branch)
    const diagnosis = diagnosePull(
      stderr,
      probes,
      `Hold ${modifier} and click Pull to rebase onto the upstream.`,
    )

    toastStore.show({
      severity: 'error',
      repositoryId: repository.id,
      title: diagnosis.title,
      body: `${diagnosis.remedy} ${diagnosis.facts}.`,
      shortcut: `${modifier} + Click Pull`,
      shortcutLabel: 'Rebase pull',
      shortcutHint: 'on the Pull button',
      durationMs: null,
    })
  }

  /**
   * Toolbar actions. The second flag is action-specific: force-with-lease for
   * Push, `--rebase` for Pull — both gated behind a modifier+click confirm.
   */
  async function runAction(action: ActionButtonCommand, modified = false) {
    console.log('[runAction]', action);
    const repository = repositoryStore.repositories.find((repo) => repo.id === repositoryStore.selectedId)
    if (!repository) return
    const kind = action
    const actionToken = actionButtonStore.start(repository.id, kind)
    if (actionToken === null) return
    try {
      if (kind === 'fetch') {
        await gitFetch(repository.id, repository.path)
      } else if (kind === 'pull') {
        // Let Git use the current branch's configured upstream instead of
        // assuming every repository tracks origin/main.
        const result = await gitPull(repository.id, repository.path, undefined, undefined, modified)
        if (result.state === 'error' && !modified) {
          await notifyPullFailure(repository, result.error.detail ?? result.error.message)
        }
      } else if (kind === 'push') {
        const status = await loadStatus(repository.id, repository.path)
        if (!status.branch) return
        const upstream = status.upstream
        const separator = upstream?.indexOf('/') ?? -1
        const remote = separator > 0 ? upstream!.slice(0, separator) : 'origin'
        const branch = separator > 0 ? upstream!.slice(separator + 1) : status.branch
        const result = await gitPush(repository.id, repository.path, remote, branch, !upstream, modified)
        if (result.state === 'error' && !modified) {
          // A force push that still failed has nothing extra to teach the user,
          // so only the ordinary push explains the recovery.
          await notifyPushFailure(repository, remote, branch, result.error.detail ?? result.error.message)
        }
      } else {
        await switchBranch(repository.id, repository.path, 'main')
      }
      // Every one of these moves HEAD or the working tree, so the commit list,
      // changes view, and status must all re-read. `switch` was missing here
      // even though it changes branch, which left the centre panel showing the
      // previous branch's history after the toolbar Switch action.
      if (kind === 'fetch' || kind === 'pull' || kind === 'push' || kind === 'switch') {
        repositoryRefreshKey++
      }
    } finally {
      actionButtonStore.finish(repository.id, actionToken)
    }
  }

  function clearConsole() {
    consoleStore.clear()
  }

  // --- Resizable layout state -------------------------------------------------
  /** Floors keep each divider handle visible; there is no max panel size. */
  const LEFT_MIN = 180
  const RIGHT_MIN = 180
  const CONSOLE_MIN = 96
  // Narrow-width guard: the sidebars give width back until the center panel is
  // usable again (see services/workspace-layout.ts). CSS container queries then
  // handle the center panel's own reflow.
  const CENTER_MIN = CENTER_MIN_WIDTH

  let preferencesRestored = false
  let persistenceAvailable = false
  let leftWidth = $state(254)
  let rightWidth = $state(224)
  let leftCollapsed = $state(false)
  let rightCollapsed = $state(false)
  let consoleHeight = $state(116)
  let consoleOpen = $state(true)
  let consoleShown = $state(true)
  let autoHideConsole = $state(false)
  let dismissedFailureId: string | null = null

  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

  function resizeLeft(delta: number) {
    const nextWidth = Math.max(LEFT_MIN, leftWidth + delta)
    if (nextWidth === leftWidth) {
      console.debug('[workspace-layout] left divider resize ignored', { delta, width: leftWidth, collapsed: leftCollapsed })
      return
    }
    leftWidth = nextWidth
    console.debug('[workspace-layout] left divider resized', { delta, width: nextWidth, collapsed: leftCollapsed })
    fitSidebarsToCenter()
    void persistLayoutImmediately('left-divider').catch(() => {})
  }

  function resizeRight(delta: number) {
    // Right sidebar grows leftwards, so invert the drag delta.
    const nextWidth = Math.max(RIGHT_MIN, rightWidth - delta)
    if (nextWidth === rightWidth) {
      console.debug('[workspace-layout] right divider resize ignored', { delta, width: rightWidth, collapsed: rightCollapsed })
      return
    }
    rightWidth = nextWidth
    console.debug('[workspace-layout] right divider resized', { delta, width: nextWidth, collapsed: rightCollapsed })
    fitSidebarsToCenter()
    void persistLayoutImmediately('right-divider').catch(() => {})
  }

  function resizeConsole(delta: number) {
    // Console grows upwards, so invert the drag delta.
    if (!consoleOpen) {
      console.debug('[workspace-layout] console divider resize ignored while closed', { delta, height: consoleHeight })
      return
    }
    const nextHeight = Math.max(CONSOLE_MIN, consoleHeight - delta)
    if (nextHeight === consoleHeight) {
      console.debug('[workspace-layout] console divider resize ignored at bound', { delta, height: consoleHeight })
      return
    }
    consoleHeight = nextHeight
    console.debug('[workspace-layout] console divider resized', { delta, height: nextHeight })
    void persistLayoutImmediately('console-divider').catch(() => {})
  }

  function resizeChangesSplit(delta: number, availableWidth: number) {
    if (availableWidth <= 0) return
    const nextRatio = clamp(
      changesSplitRatioPercent + (delta / availableWidth) * 100,
      20,
      80,
    )
    if (nextRatio === changesSplitRatioPercent) return
    changesSplitRatioPercent = nextRatio
    void persistLayoutImmediately('changes-split-divider').catch(() => {})
  }

  /**
   * Keeps the center panel usable on narrow windows and at high zoom.
   *
   * The sidebars absorb the deficit in proportion to their slack above their
   * own minimums, so a restored 440px left sidebar never squeezes the center
   * panel down to an unreadable width. Widening is left to the user: the guard
   * only ever shrinks, so it never fights a deliberate divider drag.
   */
  function fitSidebarsToCenter() {
    if (!preferencesRestored) return
    const fit = fitSidebarsAroundCenter({
      left: { width: leftWidth, collapsed: leftCollapsed },
      right: { width: rightWidth, collapsed: rightCollapsed },
      availableWidth: availableShellWidth(window.innerWidth, uiScalePercent),
      leftMin: LEFT_MIN,
      rightMin: RIGHT_MIN,
      centerMin: CENTER_MIN,
    })
    if (!fit.adjusted) return
    console.info('[workspace-layout] narrow-window guard reclaimed sidebar width', {
      availableWidth: availableShellWidth(window.innerWidth, uiScalePercent),
      leftWidth: { before: leftWidth, after: fit.leftWidth },
      rightWidth: { before: rightWidth, after: fit.rightWidth },
    })
    leftWidth = fit.leftWidth
    rightWidth = fit.rightWidth
    void persistLayoutImmediately('narrow-window-guard').catch(() => {})
  }

  function toggleConsole() {
    if (consoleOpen) {
      const latestEntry = consoleStore.entries.at(-1)
      if (latestEntry?.state === 'failed') dismissedFailureId = latestEntry.record.id
    }
    consoleOpen = !consoleOpen
  }

  function toggleConsoleShortcut() {
    if (!autoHideConsole) {
      toggleConsole()
      return
    }
    if (consoleShown) {
      if (consoleOpen) {
        const latestEntry = consoleStore.entries.at(-1)
        if (latestEntry?.state === 'failed') dismissedFailureId = latestEntry.record.id
      }
      consoleShown = false
    } else {
      consoleShown = true
      consoleOpen = true
    }
  }

  function onGlobalKeydown(event: KeyboardEvent) {
    const scaleShortcut = getUiScaleShortcut(event)
    if (scaleShortcut) {
      event.preventDefault()
      uiScalePercent = scaleShortcut === 'reset'
        ? 0
        : clamp(uiScalePercent + (scaleShortcut === 'increase' ? 10 : -10), -50, 40)
      return
    }

    if (isConsoleToggleShortcut(event)) {
      event.preventDefault()
      toggleConsoleShortcut()
    }
  }

  $effect(() => {
    const latestEntry = consoleStore.entries.at(-1)
    if (
      latestEntry?.state === 'failed' &&
      (!consoleOpen || !consoleShown) &&
      dismissedFailureId !== latestEntry.record.id
    ) {
      consoleShown = true
      consoleOpen = true
    }
  })

  function toggleLeftSidebar() {
    leftCollapsed = !leftCollapsed
  }

  function toggleRightSidebar() {
    rightCollapsed = !rightCollapsed
  }

  // --- Workspace persistence ---------------------------------------------------
  // Layout preferences flow through services/preferences.ts; repository,
  // group, and tab persistence flows through the stores.
  const LAYOUT_SAVE_DEBOUNCE_MS = 500
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let lastSaved = ''
  let layoutSaveQueue: Promise<void> = Promise.resolve()

  function currentLayout() {
    return {
      leftSidebarWidth: leftWidth,
      leftSidebarCollapsed: leftCollapsed,
      rightSidebarWidth: rightWidth,
      rightSidebarCollapsed: rightCollapsed,
      consoleHeight: consoleHeight,
      consoleVisible: consoleOpen,
      consoleShown,
      autoHideConsole,
      leftSidebarTab,
      rightSidebarTab,
      diffStyle,
      diffContextLines,
      uiScalePercent,
      changesSplitRatioPercent,
      conflictStyle,
      graphRatioPercent,
      collapsedGroupIds,
    }
  }

  async function saveLayout(layout: ReturnType<typeof currentLayout>): Promise<void> {
    await savePreferences(layout)
  }

  function persistLayout(): Promise<void> {
    if (!persistenceAvailable) {
      const error = new Error('Tauri workspace IPC is unavailable')
      console.error('[workspace-layout] save blocked because persistence is unavailable')
      return Promise.reject(error)
    }
    const layout = currentLayout()
    const serialized = JSON.stringify(layout)
    if (serialized === lastSaved) return layoutSaveQueue
    lastSaved = serialized
    const saveOperation = layoutSaveQueue
      .catch(() => {})
      .then(() => saveLayout(layout))
    layoutSaveQueue = saveOperation.catch((error: unknown) => {
      console.error('[workspace-layout] save failed', { layout, error })
      if (lastSaved === serialized) lastSaved = ''
    })
    return saveOperation
  }

  async function persistLayoutImmediately(trigger = 'divider'): Promise<void> {
    clearTimeout(saveTimer)
    const layout = currentLayout()
    console.info('[workspace-layout] save requested', { trigger, layout })
    if (!persistenceAvailable) {
      const error = new Error('Tauri workspace IPC is unavailable')
      console.error('[workspace-layout] save aborted before IPC', { trigger, layout, error })
      throw error
    }
    try {
      await persistLayout()
      console.info('[workspace-layout] save completed', { trigger, layout })
    } catch (error) {
      console.error('[workspace-layout] save did not complete', { trigger, layout, error })
      throw error
    }
  }

  function persistAfterResizeEnd(): Promise<void> {
    return persistLayoutImmediately('divider-end')
  }

  function schedulePersist() {
    if (!preferencesRestored) return
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      void persistLayout().catch(() => {})
    }, LAYOUT_SAVE_DEBOUNCE_MS)
  }

  $effect(() => {
    leftWidth
    rightWidth
    leftCollapsed
    rightCollapsed
    consoleHeight
    consoleOpen
    consoleShown
    autoHideConsole
    diffStyle
    diffContextLines
    uiScalePercent
    changesSplitRatioPercent
    graphRatioPercent
    leftSidebarTab
    rightSidebarTab
    collapsedGroupIds
    repositoryStore.selectedId
    if (preferencesRestored) schedulePersist()
  })

  // Restore the previous layout and workspace once on startup.
  $effect(() => {
    console.info('[workspace-layout] startup restore requested')
    const tauriInternals = (window as Window & { __TAURI_INTERNALS__?: { invoke?: unknown } }).__TAURI_INTERNALS__
    if (typeof tauriInternals?.invoke !== 'function') {
      persistenceAvailable = false
      console.error('[workspace-layout] workspace IPC unavailable at startup', {
        internalsPresent: tauriInternals !== undefined,
        invokeType: typeof tauriInternals?.invoke,
      })
      return
    }
    persistenceAvailable = true
    loadPreferences().then((restored) => {
      // Hydrate the live layout state from the persisted workspace JSON.
      leftWidth = Math.max(LEFT_MIN, restored.leftSidebarWidth)
      rightWidth = Math.max(RIGHT_MIN, restored.rightSidebarWidth)
      consoleHeight = Math.max(CONSOLE_MIN, restored.consoleHeight)
      consoleOpen = restored.consoleVisible
      autoHideConsole = restored.autoHideConsole
      consoleShown = !autoHideConsole || restored.consoleShown
      diffStyle = restored.diffStyle
      diffContextLines = restored.diffContextLines
      uiScalePercent = restored.uiScalePercent
      changesSplitRatioPercent = clamp(restored.changesSplitRatioPercent, 20, 80)
      graphRatioPercent = clamp(restored.graphRatioPercent, 1, 70)
      leftCollapsed = restored.leftSidebarCollapsed
      rightCollapsed = restored.rightSidebarCollapsed
      leftSidebarTab = restored.leftSidebarTab === 'Search' ? 'Search' : 'Repositories'
      rightSidebarTab = toRightSidebarTab(restored.rightSidebarTab)
      collapsedGroupIds = restored.collapsedGroupIds
      preferencesRestored = true
      // Reclaim sidebar width before recording `lastSaved`, so a restored
      // layout that cannot fit the current window is corrected in one save
      // instead of persisting a width that starves the center panel.
      fitSidebarsToCenter()
      lastSaved = JSON.stringify(currentLayout())
      console.info('[workspace-layout] live layout hydrated', {
        saved: { leftWidth: restored.leftSidebarWidth, rightWidth: restored.rightSidebarWidth },
        applied: { leftWidth, rightWidth, leftCollapsed, rightCollapsed },
      })
    }).catch((error: unknown) => {
      console.error('[workspace-layout] startup restore failed', error)
    })
    // Restore repositories, groups, and tabs from the native workspace store,
    // then probe for missing repositories and Git availability.
    void repositoryStore.restore().then(() => {
      void repositoryStore.refreshHealth()
      tabStore.hydrate(repositoryStore.openTabs, repositoryStore.selectedId)
      }).catch((error: unknown) => {
        console.error('[workspace-layout] repository/tab workspace restore failed', error)
      })
  })

  onMount(() => {
    let disposed = false
    let closeAfterSave = false
    let unlistenClose: (() => void) | undefined
    const tauriInternals = (window as Window & { __TAURI_INTERNALS__?: { invoke?: unknown } }).__TAURI_INTERNALS__

    // Window resize (and zoom) are the only ways the shell's width changes
    // without a divider drag, so the narrow-width guard runs here.
    const handleViewportChange = () => fitSidebarsToCenter()
    window.addEventListener('resize', handleViewportChange)

    if (typeof tauriInternals?.invoke === 'function') {
      console.info('[workspace-layout] Tauri runtime detected; registering close-save handler')
      void import('@tauri-apps/api/window').then(({ getCurrentWindow }) =>
        getCurrentWindow().onCloseRequested(async (event) => {
          if (closeAfterSave) return
          event.preventDefault()
          clearTimeout(saveTimer)
          if (preferencesRestored) {
            try {
              await persistLayoutImmediately('window-close')
            } catch {
              closeAfterSave = false
              return
            }
          }
          closeAfterSave = true
          await getCurrentWindow().close()
        }),
      ).then((unlisten) => {
        unlistenClose = unlisten
        if (disposed) unlisten()
      }).catch((error: unknown) => {
        console.error('[workspace-layout] failed to register close-save handler', error)
      })
    } else {
      console.warn('[workspace-layout] Tauri runtime not detected; native workspace persistence is unavailable')
    }
    window.addEventListener('beforeunload', () => {
      if (!preferencesRestored) return
      const layout = currentLayout()
      console.info('[workspace-layout] beforeunload checkpoint', { layout })
      void saveLayout(layout).then(() => {
        console.info('[workspace-layout] beforeunload checkpoint completed')
      }).catch((error: unknown) => {
        console.error('[workspace-layout] beforeunload checkpoint failed', error)
      })
    })

    return () => {
      disposed = true
      unlistenClose?.()
      clearTimeout(saveTimer)
      window.removeEventListener('resize', handleViewportChange)
      if (preferencesRestored) void persistLayout().catch(() => {})
    }
  })
</script>

<svelte:window onkeydown={onGlobalKeydown} />

<svelte:head>
  <title>Kilt — Git workspace</title>
  <meta name="description" content="A focused, expandable Git desktop client." />
</svelte:head>

  <div class="app-shell" style="--ui-scale: {(100 + uiScalePercent) / 100}; zoom: {(100 + uiScalePercent) / 100}">
  <TopBar
    repositoryName={selectedViewRepository?.name ?? 'No repository'}
    repositoryBranch={selectedViewRepository?.branch ?? '—'}
    onsettings={() => (settingsOpen = true)}
    onaction={runAction}
  />
  {#if settingsOpen}
    <SettingsModal
      value={diffStyle}
      contextLines={diffContextLines}
      autoHideConsole={autoHideConsole}
      onsave={(value, contextLines, shouldAutoHideConsole) => {
        diffStyle = value
        diffContextLines = contextLines
        autoHideConsole = shouldAutoHideConsole
        if (!autoHideConsole) consoleShown = true
        settingsOpen = false
      }}
      onresetdisplay={() => {
        leftWidth = DEFAULT_LAYOUT.leftSidebarWidth
        rightWidth = DEFAULT_LAYOUT.rightSidebarWidth
        leftCollapsed = DEFAULT_LAYOUT.leftSidebarCollapsed
        rightCollapsed = DEFAULT_LAYOUT.rightSidebarCollapsed
        consoleHeight = DEFAULT_LAYOUT.consoleHeight
        consoleOpen = DEFAULT_LAYOUT.consoleVisible
        consoleShown = DEFAULT_LAYOUT.consoleShown
        autoHideConsole = DEFAULT_LAYOUT.autoHideConsole
        uiScalePercent = 0
        changesSplitRatioPercent = DEFAULT_LAYOUT.changesSplitRatioPercent
        graphRatioPercent = DEFAULT_LAYOUT.graphRatioPercent
        leftSidebarTab = 'Repositories'
        rightSidebarTab = 'Details'
        persistLayout()
      }}
      onclose={() => (settingsOpen = false)}
    />
  {/if}
  {#if commitFileMenu && selectedCommit}
    <div class="file-context-menu history-context-menu" role="menu" tabindex="-1" style={`left: ${Math.max(8, commitFileMenu.x)}px; top: ${Math.max(8, commitFileMenu.y)}px`} onclick={(event) => event.stopPropagation()} onkeydown={(event) => event.stopPropagation()}>
      <button type="button" role="menuitem" onclick={() => { openCommitFileHistory(selectedCommit!, commitFileMenu!.path); commitFileMenu = null }}>⌕ <span>View file history</span></button>
      <button type="button" role="menuitem" onclick={() => { void revertFileToCommit(selectedCommit!.hash, commitFileMenu!.path); commitFileMenu = null }}>↺ <span>Revert file to this commit</span></button>
    </div>
  {/if}
  <div
    class="workspace"
    style:grid-template-columns="{leftCollapsed ? 36 : leftWidth}px {leftCollapsed ? 0 : 4}px minmax(0, 1fr) {rightCollapsed ? 0 : 4}px {rightCollapsed ? 36 : rightWidth}px"
  >
    <RepositorySidebar
      collapsed={leftCollapsed}
      activeTab={leftSidebarTab}
      ontabchange={(tab) => (leftSidebarTab = tab)}
      repositories={viewRepositories}
      groups={repositoryStore.groups}
      collapsedGroupIds={collapsedGroupIds}
      oncollapsedgroupschange={(ids) => (collapsedGroupIds = ids)}
      selectedRepository={selectedViewRepository}
      onselect={selectRepository}
      onopenfile={openSearchFileInEditor}
      onfilehistory={openSearchFileHistory}
      onremove={removeRepository}
      oncollapse={toggleLeftSidebar}
    />
    <Resizer
      orientation="vertical"
      ariaLabel="Resize repository sidebar"
      collapsed={leftCollapsed}
      onresize={resizeLeft}
      onresizeend={persistAfterResizeEnd}
    />
    <div class="center-stack">
      {#if selectedCommit}
        <section class="commit-view" aria-label="Commit view">
          <header class="commit-view-header">
            <div class="commit-view-title">
              <span class="commit-view-kicker">COMMIT DETAILS</span>
              <h2>{selectedCommit.subject}</h2>
              <code>{selectedCommit.hash}</code>
            </div>
            <button class="commit-view-close" type="button" onclick={() => (selectedCommit = null)} aria-label="Close commit view" title="Close commit view">
              <span aria-hidden="true">×</span>
            </button>
          </header>
          <div class="commit-view-body">
            <div class="commit-view-meta">
              <span class="commit-view-avatar" aria-hidden="true">{selectedCommit.authorName.slice(0, 1).toUpperCase()}</span>
              <span><strong>{selectedCommit.authorName}</strong><small>{selectedCommit.authorEmail}</small></span>
              <time datetime={selectedCommit.committedAt}>{formatDateTime(selectedCommit.committedAt)}</time>
            </div>
            <div class="commit-view-divider"></div>
            {#if selectedCommitFilesLoading}
              <p class="commit-view-status"><span class="commit-view-spinner" aria-hidden="true"></span>Loading changed files…</p>
            {:else if selectedCommitFilesError}
              <p class="error-banner" role="alert">Unable to load changed files: {selectedCommitFilesError}</p>
            {:else}
              <div class="commit-view-files-heading">
                <h3>Changed files</h3>
                <span>{selectedCommitFiles.length}</span>
              </div>
              {#if selectedCommitFiles.length === 0}
                <p class="commit-view-empty">This commit has no file changes.</p>
              {:else}
                <ul class="commit-view-files">
                  {#each selectedCommitFiles as file}
                    <li oncontextmenu={(event) => {
                      event.preventDefault()
                      commitFileMenu = { path: file, x: event.clientX, y: event.clientY }
                    }}>
                      <button type="button" onclick={() => openCommitFile(selectedCommit!.hash, file)}>
                        <span class="commit-file-icon" aria-hidden="true">⌁</span>
                        <span>{file}</span>
                        <span class="commit-file-arrow" aria-hidden="true">→</span>
                      </button>
                    </li>
                  {/each}
                </ul>
              {/if}
            {/if}
          </div>
        </section>
      {:else if activeFileHistory}
        {@const history = activeFileHistory}
        {@const historyRepository = viewRepositories.find((repository) => repository.id === history.repositoryId)}
        {#if historyRepository}
          <FileHistoryView
            repository={historyRepository}
            filePath={history.filePath}
            onopenfile={openHistoryCommitFile}
            onclose={closeActiveFileHistoryView}
            oncommitselect={(commit) => (selectedHistoryCommit = commit)}
            onrevertfile={revertFileToCommit}
            onopeneditor={openCommitVersionInEditor}
          />
        {:else}
          <div class="empty-sidebar">Repository is no longer registered.</div>
        {/if}
      {:else if selectedViewRepository}
        <RepositoryView
          repository={selectedViewRepository}
          refreshKey={repositoryRefreshKey}
          changesSplitRatio={changesSplitRatioPercent}
          onaction={runAction}
          onopenfile={openCommitFile}
          onopenworkingtreefile={openWorkingTreeFile}
          selectedCommit={selectedCommit}
          onclosecommitview={() => (selectedCommit = null)}
          onworkingtreechanged={reconcileWorkingTreeDiff}
          onheadchanged={() => { repositoryRefreshKey++ }}
          onchangessplitresize={resizeChangesSplit}
          onchangessplitresizeend={persistAfterResizeEnd}
          activeWorkingTreeDiff={activeWorkingTreeDiff}
        />
      {:else}
        <div class="empty-sidebar">Add a repository to get started.</div>
      {/if}
    </div>
    <Resizer
      orientation="vertical"
      ariaLabel="Resize details sidebar"
      collapsed={rightCollapsed}
      onresize={resizeRight}
      onresizeend={persistAfterResizeEnd}
    />
    {#if selectedViewRepository}
      <DetailsSidebar
        repository={selectedViewRepository}
        collapsed={rightCollapsed}
        diff={selectedDiff}
        diffStyle={diffStyle}
        conflictStyle={conflictStyle}
        activeTab={rightSidebarTab}
        refreshKey={repositoryRefreshKey}
        graphRatioPercent={graphRatioPercent}
        ontabchange={(tab) => (rightSidebarTab = tab)}
        oncollapse={toggleRightSidebar}
        onclosediff={closeCommitFileDiff}
        onstasheschanged={() => { repositoryRefreshKey++ }}
        onheadchanged={() => { repositoryRefreshKey++ }}
        oncommitselect={(commit) => {
          console.log('[app] opening commit view', commit.hash)
          selectedCommit = commit
        }}
        selectedCommitHash={selectedHistoryCommit?.hash ?? selectedCommit?.hash ?? null}
        ongraphratiochanged={(ratio) => (graphRatioPercent = ratio)}
        ongraphratiochangeend={persistAfterResizeEnd}
      />
    {:else}
      <aside class="sidebar right-sidebar empty-sidebar" class:collapsed={rightCollapsed}>
        <button
          class="sidebar-expand"
          aria-label="Expand details sidebar"
          onclick={toggleRightSidebar}
        >‹</button>
      </aside>
    {/if}
  </div>
  {#if consoleShown}
    <div class="console-region" style:height="{consoleOpen ? consoleHeight : 40}px">
      <ConsolePanel onclear={clearConsole} ontoggle={toggleConsole} open={consoleOpen} />
      <Resizer
        orientation="horizontal"
        step={8}
        ariaLabel="Resize console panel"
        onresize={resizeConsole}
        onresizeend={persistAfterResizeEnd}
      />
    </div>
  {/if}
  <ToastStack />
</div>
