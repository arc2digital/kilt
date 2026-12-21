<script lang="ts">
  import type { AheadBehind, BaseBranch, Branch, Commit, ConflictAction, ConflictStyle, Repository, Stash, ThreeWay } from '../types'
  import { abortableOperationFor } from '../types'
  import { formatDateShort } from '../format-date'
  import { createItemKeydownHandler, isRefreshShortcut } from '../keyboard'
  import { buildHunkPatch, parseDiff, parseVisualDiff } from '../services/diff'
  import type { DiffHunk } from '../services/diff'
  import { buildBothSidesContent, loadThreeWay, resolveConflict } from '../services/git'
  import { abortOperation, amendCommitMessage, applyStash, checkout, deleteBranch, deleteRemoteBranch, dropStash, fetch as fetchRemote, forgetRemoteBranch, loadAheadBehind, loadBaseBranch, loadBranches, loadGraph, loadStashes, loadStatus, merge, mergeAbort, runGit, stageHunk, switchBranch, unstageHunk } from '../services/git'
  import { commitMessageStore } from '../stores/commit-message.svelte'
  import { branchStore } from '../stores/branches.svelte'
  import { syncStore } from '../stores/sync.svelte'
  import TrashIcon from './TrashIcon.svelte'
  import GraphView from './GraphView.svelte'
  import ImageDiffSides from './molecules/ImageDiffSides.svelte'
  import type { FileImageSides } from '../types'

  let {
    repository,
    collapsed = false,
    diff = null,
    diffStyle = 'visual',
    conflictStyle = 'inline',
    activeTab = 'Details',
    /**
     * External HEAD/ref moves (push, fetch, pull, commit from the centre
     * panel). The Graph tab holds its own commit list — unlike Branches,
     * which reads `branchStore` — so it must re-fetch when this key bumps.
     */
    refreshKey = 0,
    oncollapse = () => {},
    onclosediff = () => {},
    ontabchange = () => {},
    onstasheschanged = () => {},
    onheadchanged = () => {},
    oncommitselect = () => {},
    selectedCommitHash = null,
    graphRatioPercent = 30,
    ongraphratiochanged = () => {},
    ongraphratiochangeend = () => {},
  }: {
    repository: Repository
    collapsed?: boolean
    diffStyle?: 'git-cli' | 'visual'
    /** Default presentation for conflicts; the Diff tab can still toggle it. */
    conflictStyle?: ConflictStyle
    diff?: {
      commitHash: string
      filePath: string
      source?: 'commit' | 'working-tree'
      staged?: boolean
      untracked?: boolean
      content: string
      kind?: 'text' | 'image'
      images?: FileImageSides | null
      loading: boolean
      error: string | null
    } | null
    activeTab?: 'Details' | 'Branches' | 'Stashes' | 'Graph'
    refreshKey?: number
    oncollapse?: () => void
    onclosediff?: () => void
    ontabchange?: (tab: 'Details' | 'Branches' | 'Stashes' | 'Graph') => void
    /** Fired after a stash is applied or dropped so the centre panel can refresh. */
    onstasheschanged?: () => void | Promise<void>
    /**
     * Fired after anything here changes HEAD or the working tree.
     *
     * Switching a branch from the Branches tab used to refresh only this
     * panel, so the centre panel kept listing the previous branch's commits
     * while its branch bar already read `main`. Two mechanisms for one fact:
     * the centre panel's own Switch flow refreshes it directly, which is why
     * that path looked correct. Routing both through this callback makes the
     * branch bar and the commit list one writer's worth of state.
     */
    onheadchanged?: () => void | Promise<void>
    oncommitselect?: (commit: Commit) => void
    selectedCommitHash?: string | null
    graphRatioPercent?: number
    ongraphratiochanged?: (ratio: number) => void
    ongraphratiochangeend?: () => void | Promise<void>
  } = $props()
  // Branches are read from `branchStore`, not held locally. `loadBranches` is
  // the single writer, so a branch created elsewhere appears here without a
  // manual refresh; two private copies could never stay in agreement.
  let branches = $derived(branchStore.branchesFor(repository.id) ?? [])
  let repositoryStatus = $derived(syncStore.statusFor(repository.id))
  // The Push button reads the same selector, so the panel and the button can
  // never disagree about whether this branch is unpublished.
  let unpublishedBranch = $derived(syncStore.unpublishedBranchFor(repository.id))
  let expandedCommitMessage = $derived(commitMessageStore.forRepository(repository.id))
  let remotes = $state<string[]>([])
  // `null` means "no base branch" (a root branch, detached HEAD, or an empty
  // repository) and renders the em dash rather than a loading state.
  let baseBranch = $state<BaseBranch | null>(null)
  let baseBranchLoaded = $state(false)
  let detailsFailed = $state(false)
  let detailsLoading = $state(false)
  let branchesLoading = $state(false)
  let branchesFailed = $state(false)
  let switchingBranch = $state<string | null>(null)
  let completingMerge = $state(false)
  let completeMergeError = $state<string | null>(null)
  let stashes = $state<Stash[]>([])
  let stashesLoading = $state(false)
  let stashesFailed = $state(false)
  let graph = $state<Commit[]>([])
  let graphLoading = $state(false)
  let graphFailed = $state(false)
  let graphContextMenu = $state<{ commit: Commit; x: number; y: number } | null>(null)
  let graphActionBusy = $state(false)
  let graphActionError = $state<string | null>(null)
  let pendingGraphReset = $state<Commit | null>(null)
  let pendingGraphAmend = $state<Commit | null>(null)
  let amendMessageDraft = $state('')

  // `restore` keeps the stash in the list; `drop` deletes it. Both are
  // destructive enough to confirm, so each holds its own pending target.
  let pendingStashAction = $state<{ stash: Stash; mode: 'restore' | 'drop' } | null>(null)
  let stashActionBusy = $state(false)
  let stashActionError = $state<string | null>(null)  // Branch actions menu. `branch` is the row under the pointer; the merge
  // direction is always source = this branch, destination = the checked-out
  // branch, and every label spells out both names so it is never inferred.
  let branchMenu = $state<{ branch: Branch; x: number; y: number } | null>(null)
  let remoteMenu = $state<{ branch: Branch; x: number; y: number } | null>(null)
  let localGroupCollapsed = $state(false)
  let remoteGroupCollapsed = $state(false)
  /**
   * The branch list, split by kind.
   *
   * A local branch can be switched to, merged, or deleted; a remote-tracking
   * ref can be none of those, because it is a local copy of a server-side
   * branch rather than a branch. Grouping them makes the difference legible
   * instead of leaving it to be inferred from an icon.
   */
  const localBranches = $derived(branches.filter((branch) => branch.type === 'local'))
  const remoteBranches = $derived(branches.filter((branch) => branch.type !== 'local'))
  /** The remote a tracking ref belongs to: `origin/main` is on `origin`. */
  function remoteName(branch: Branch): string {
    const separator = branch.name.indexOf('/')
    return separator > 0 ? branch.name.slice(0, separator) : 'origin'
  }

  /**
   * The second line of a local branch row.
   *
   * A branch with an upstream names it, so tracking is visible rather than
   * something to infer from an arrow count: `↑2 ↓0 · origin/main`. Showing
   * `↑0 ↓0` alone cannot distinguish "in sync with origin/main" from "tracks
   * something unnamed", which is how a synced branch came to look unpublished.
   *
   * Without an upstream the line states what is actually true -- that this
   * branch is not linked to a remote branch -- rather than the bare "Local
   * branch", which restates the group heading and reads as a verdict on
   * whether the branch was ever pushed. A same-named `origin/<branch>` may sit
   * in the remote group while this local branch still tracks nothing, so
   * "not linked" is the honest phrasing and linking is one action away.
   */
  function branchSubtitle(branch: Branch): string {
    if (branch.isCurrent && branch.upstream) return `Current branch · ↑${branch.ahead} ↓${branch.behind} · ${branch.upstream}`
    if (branch.isCurrent) return 'Current branch'
    if (!branch.upstream) return 'Not linked to a remote branch'
    return `↑${branch.ahead} ↓${branch.behind} · ${branch.upstream}`
  }
  let pendingDeleteBranch = $state<Branch | null>(null)
  let pendingDeleteRemote = $state<Branch | null>(null)
  let pendingForgetRemote = $state<Branch | null>(null)
  let remoteBusy = $state<'checkout' | 'delete' | 'forget' | null>(null)
  let remoteError = $state<string | null>(null)
  let deleteForce = $state(false)
  /** Opt-in: also `push --delete` the upstream. Off by default so local delete stays local. */
  let deleteAlsoRemote = $state(false)
  let deleteBusy = $state(false)
  let deleteError = $state<string | null>(null)
  let pendingMerge = $state<{ branch: Branch; current: string; counts: AheadBehind | null } | null>(null)
  let mergeBusy = $state(false)
  let mergeError = $state<string | null>(null)
  let mergeCountsLoading = $state(false)
  // Aborting is what makes a paused merge or rebase escapable. `null` when no
  // operation is in progress, which is derived so the two cannot disagree.
  let abortBusy = $state(false)
  let abortError = $state<string | null>(null)
  let abortableOperation = $derived(abortableOperationFor(repositoryStatus?.operationInProgress ?? null))
  let branchRequest = 0
  let showDiff = $state(false)
  const selectedTab = $derived(diff && showDiff ? 'Diff' : activeTab)
  const detailChangeCount = $derived(repositoryStatus
    ? new Set([...repositoryStatus.staged, ...repositoryStatus.unstaged, ...repositoryStatus.untracked].map((change) => change.path)).size
    : 0)
  const tabs = $derived([
    { label: diff ? 'Diff' : 'Details', icon: diff ? '⌁' : '☷' },
    { label: 'Branches', icon: '⚑' },
    { label: 'Stashes', icon: '♻︎' },
    { label: 'Graph', icon: '⌘' },
  ])

  /** Whether a right-sidebar tab should show a busy icon in place of its glyph. */
  function tabIsLoading(label: string): boolean {
    if (label === 'Branches') return branchesLoading
    if (label === 'Stashes') return stashesLoading
    if (label === 'Graph') return graphLoading
    if (label === 'Details') return detailsLoading
    if (label === 'Diff') return Boolean(diff?.loading)
    return false
  }
  const visualDiffLines = $derived(diff ? parseVisualDiff(diff.content) : [])
  // Grouped view backing the per-hunk controls. Parsed from the same content as
  // the flat list, so the two can never disagree about where a hunk starts.
  const parsedDiff = $derived(
    diff ? parseDiff(diff.content) : { lines: [], hunks: [], hasConflicts: false },
  )
  // Per-hunk actions only make sense on a working-tree change: a commit diff is
  // immutable, an untracked file has no committed base to diff against, and a
  // conflicted file must be resolved before its hunks mean anything.
  const canStageHunks = $derived(
    diff?.source === 'working-tree' && !diff?.untracked && !parsedDiff.hasConflicts,
  )
  let hunkActionBusy = $state<number | null>(null)
  let hunkActionError = $state<string | null>(null)
  let resolveBusy = $state<ConflictAction | null>(null)
  let resolveError = $state<string | null>(null)
  let resolvedNotice = $state<string | null>(null)
  // Three-way view state. `null` until asked for, so opening a conflicted diff
  // never pays for three extra Git reads.
  let threeWay = $state<ThreeWay | null>(null)
  let threeWayLoading = $state(false)
  let threeWayRequested = $state(false)
  // Defaults from the persisted preference; the user can still toggle it for
  // this diff without changing the setting. Seeded from the prop on first use
  // rather than derived, because a later toggle must not be undone when the
  // preference changes underneath.
  let showThreeWay = $state(false)
  let threeWayPreferenceApplied = false
  $effect(() => {
    if (!threeWayPreferenceApplied) {
      showThreeWay = conflictStyle === 'three-way'
      threeWayPreferenceApplied = true
    }
  })
  /**
   * Whether ours/theirs can be trusted to mean what the labels say.
   *
   * During a rebase the two are swapped: `:2:` (ours) is the branch being
   * rebased *onto*, and `:3:` (theirs) is the commit being *replayed* — the
   * opposite of a merge. Offering the same buttons then would resolve
   * conflicts backwards, so they are withheld rather than mislabelled.
   */
  const conflictSidesAreSwapped = $derived(
    repositoryStatus?.operationInProgress === 'Rebase in progress'
      || repositoryStatus?.operationInProgress === 'Interactive rebase in progress',
  )
  /** Labels for the two sides, corrected for a rebase's inversion. */
  const sideLabels = $derived(
    conflictSidesAreSwapped
      ? { ours: 'Rebased onto', theirs: 'Replayed commit' }
      : { ours: 'HEAD (current branch)', theirs: 'Incoming (merged in)' },
  )

  /** Loads the three stages on demand, once per file. */
  async function loadThreeWayStages(): Promise<void> {
    const current = diff
    if (!current || threeWayLoading || threeWayRequested) return
    threeWayRequested = true
    threeWayLoading = true
    try {
      threeWay = await loadThreeWay(repository.id, repository.path, current.filePath)
    } finally {
      threeWayLoading = false
    }
  }

  /**
   * Resolves the conflicted file and refreshes everything derived from status.
   *
   * `both` needs the merged content, which is built from the parsed diff by
   * dropping the conflict markers and keeping each side's lines.
   */
  async function runResolve(action: ConflictAction): Promise<void> {
    const current = diff
    if (!current || resolveBusy !== null) return

    resolveBusy = action
    resolveError = null
    resolvedNotice = null
    try {
      const content = action === 'both' ? buildBothSidesContent(current.content) : undefined
      const result = await resolveConflict(
        repository.id,
        repository.path,
        current.filePath,
        action,
        content,
      )
      if (result.state === 'error') {
        resolveError = result.error.detail ?? result.error.message
        return
      }
      // Accepting HEAD can leave the file identical to HEAD, so it then appears
      // in neither change column and the list looks emptier than before the
      // action. Saying so prevents "did it work?" -- the merge is still open
      // and still needs committing.
      resolvedNotice = action === 'ours'
        ? `Resolved ${current.filePath} with HEAD. It matches the current branch, so it is no longer listed as a change.`
        : `Resolved ${current.filePath}.`
      // The file is now staged and no longer conflicts, so both the diff and
      // the changes list are stale.
      await onstasheschanged()
    } finally {
      resolveBusy = null
    }
  }

  /**
   * Stages or unstages one hunk by applying a synthesized patch to the index.
   *
   * `git apply --cached` moves the index and leaves the working tree alone, so
   * the file's other hunks stay unstaged and independently stageable.
   */
  async function runHunkAction(hunk: DiffHunk, mode: 'stage' | 'unstage'): Promise<void> {
    const current = diff
    if (!current || hunkActionBusy !== null) return

    hunkActionBusy = hunk.index
    hunkActionError = null
    try {
      const patch = buildHunkPatch(current.filePath, hunk)
      const result =
        mode === 'stage'
          ? await stageHunk(repository.id, repository.path, patch)
          : await unstageHunk(repository.id, repository.path, patch)
      if (result.state === 'error') {
        // Keep the diff on screen so the failure is visible where the action
        // was taken rather than only in the console.
        hunkActionError = result.error.detail ?? result.error.message
      }
    } finally {
      hunkActionBusy = null
    }
  }

  /**
   * Renders the base branch name. A `defaultBranch` answer is marked with a
   * dagger so the row does not overstate a guess: it names the repository's
   * default branch because the real base has already moved on and is no longer
   * an ancestor of HEAD.
   */
  function baseBranchLabel(base: BaseBranch | null, loaded: boolean): string {
    if (base) return base.confidence === 'defaultBranch' ? `${base.name} †` : base.name
    return loaded ? '—' : 'Loading…'
  }

  /** Explains how the base branch was determined, as a tooltip. */
  function baseBranchTitle(base: BaseBranch | null): string | undefined {
    if (!base) return undefined
    return base.confidence === 'defaultBranch'
      ? `${base.name} is this repository's default branch (${base.ref})`
      : `Branched from ${base.name} (${base.ref})`
  }

  /**
   * Reloads the branch list from local refs.
   *
   * Pass `prune: true` for the refresh control: remote rows are copies under
   * refs/remotes, so a plain re-read keeps branches that already died on the
   * server. Fetch --prune updates those copies before the list is rebuilt.
   * Post-mutation callers omit prune so a local create/delete does not wait
   * on the network.
   *
   * `fetch` returns an error object rather than throwing, so a failed prune
   * must be checked explicitly. Ignoring it (and still calling `loadBranches`)
   * made Cmd/Ctrl+R look like a successful refresh while remotes stayed stale
   * — especially when the centre panel's concurrent `git status` contended for
   * the repository lock.
   */
  async function refreshBranches(options: { prune?: boolean } = {}) {
    const request = ++branchRequest
    branchesLoading = true
    branchesFailed = false
    try {
      if (options.prune) {
        const fetched = await fetchRemote(repository.id, repository.path)
        if (request !== branchRequest) return
        if (fetched.state === 'error') {
          throw new Error(fetched.error.detail ?? fetched.error.message)
        }
      }
      // `loadBranches` publishes to `branchStore`; nothing to assign here. The
      // component only tracks loading/failure for its own indicator.
      await loadBranches(repository.id, repository.path)
      if (request === branchRequest) branchesFailed = false
    } catch {
      // The Git service records the failure in the command console.
      if (request === branchRequest) branchesFailed = true
    } finally {
      if (request === branchRequest) branchesLoading = false
    }
  }

  async function refreshBaseBranch() {
    try {
      // The base branch changes with HEAD, so a failure here (a brand-new
      // repository, a detached HEAD) must not mark the whole panel failed.
      baseBranch = await loadBaseBranch(repository.id, repository.path)
    } catch {
      baseBranch = null
    } finally {
      baseBranchLoaded = true
    }
  }

  async function refreshDetails() {
    detailsLoading = true
    detailsFailed = false
    try {
      const [, remoteResult] = await Promise.all([
        loadStatus(repository.id, repository.path),
        runGit('status', repository.id, repository.path, ['remote']),
        refreshBaseBranch(),
      ])
      if (remoteResult.state === 'ok') remotes = remoteResult.data.split(/\r?\n/).filter(Boolean)
      else remotes = []
    } catch {
      detailsFailed = true
    } finally {
      detailsLoading = false
    }
  }

  async function refreshStashes() {
    stashesLoading = true
    stashesFailed = false
    try {
      stashes = await loadStashes(repository.id, repository.path)
      stashesFailed = false
    } catch {
      // The Git service records the failure in the command console.
      stashesFailed = true
    } finally {
      stashesLoading = false
    }
  }

  async function refreshGraph() {
    graphLoading = true
    graphFailed = false
    try {
      graph = await loadGraph(repository.id, repository.path)
    } catch {
      graphFailed = true
    } finally {
      graphLoading = false
    }
  }

  function requestStashAction(stash: Stash, mode: 'restore' | 'drop') {
    if (stashActionBusy) return
    stashActionError = null
    pendingStashAction = { stash, mode }
  }

  function cancelStashAction() {
    if (stashActionBusy) return
    pendingStashAction = null
    stashActionError = null
  }

  async function confirmStashAction() {
    const pending = pendingStashAction
    if (!pending || stashActionBusy) return

    stashActionBusy = true
    stashActionError = null
    try {
      const result = pending.mode === 'restore'
        ? await applyStash(repository.id, repository.path, pending.stash.ref)
        : await dropStash(repository.id, repository.path, pending.stash.ref)
      if (result.state === 'error') {
        // Keep the confirmation open so the failure is visible in context.
        stashActionError = result.error.detail ?? result.error.message
        return
      }
      pendingStashAction = null
      // Apply restores files into the working tree, so the centre panel and
      // the shared status store both need to re-read.
      await Promise.all([refreshStashes(), refreshDetails()])
      await onstasheschanged()
    } catch (caught) {
      stashActionError = caught instanceof Error ? caught.message : 'Unable to update stash'
    } finally {
      stashActionBusy = false
    }
  }

  async function selectBranch(branch: Branch) {
    if (branch.type !== 'local' || branch.isCurrent || switchingBranch) return
    switchingBranch = branch.name
    try {
      const result = await switchBranch(repository.id, repository.path, branch.name)
      if (result.state === 'error') return
      // The base branch is relative to HEAD, so switching must re-resolve it
      // along with the branch list.
      await Promise.all([refreshBranches(), refreshDetails()])
      // HEAD moved, so every other reader of this repository's commits and
      // status must re-read. Without this the centre panel kept the previous
      // branch's history while this panel already showed the new branch.
      await onheadchanged()
    } catch {
      // The Git service records the failure in the command console.
    } finally {
      switchingBranch = null
    }
  }

  /** Opens the branch actions menu, clamped so it stays on screen. */
  function openBranchMenu(event: MouseEvent, branch: Branch): void {
    // A menu is reachable by keyboard too, so a plain left click on a
    // non-current branch still opens it; the button's own click switches.
    event.preventDefault()
    if (branch.type !== 'local' || branch.isCurrent) return
    branchMenu = {
      branch,
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - 260)),
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - 110)),
    }
  }

  function closeBranchMenu(): void {
    if (mergeBusy) return
    branchMenu = null
  }

  /** Opens the remote-branch menu, clamped to stay on screen like the local one. */
  function openRemoteMenu(event: MouseEvent, branch: Branch): void {
    event.preventDefault()
    if (branch.type === 'local') return
    remoteMenu = {
      branch,
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - 260)),
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - 150)),
    }
  }

  function closeRemoteMenu(): void {
    if (remoteBusy !== null) return
    remoteMenu = null
  }

  /**
   * Checks out a remote branch as a new local branch tracking it.
   *
   * `git switch --track <remote ref>` is the action that makes sense for a ref
   * that exists only on the server: it creates the local branch and the link
   * in one step, after which the branch appears in the local group and the
   * merge/rebase actions apply to it.
   */
  async function checkOutRemoteBranch(branch: Branch): Promise<void> {
    if (remoteBusy !== null) return
    remoteBusy = 'checkout'
    remoteError = null
    try {
      const result = await switchBranch(repository.id, repository.path, branch.name, true)
      if (result.state === 'error') {
        remoteError = result.error.detail ?? result.error.message
        return
      }
      remoteMenu = null
      remoteError = null
      await Promise.all([refreshBranches(), refreshDetails()])
      await onheadchanged()
    } catch (caught) {
      remoteError = caught instanceof Error ? caught.message : 'Unable to check out this branch'
    } finally {
      remoteBusy = null
    }
  }

  /** Deletes the branch on the server. Irreversible from here, so confirmed. */
  async function confirmDeleteRemoteBranch(): Promise<void> {
    const branch = pendingDeleteRemote
    if (!branch || remoteBusy !== null) return

    remoteBusy = 'delete'
    remoteError = null
    try {
      const result = await deleteRemoteBranch(
        repository.id,
        repository.path,
        remoteName(branch),
        branch.name,
      )
      const alreadyGone =
        result.state === 'error' &&
        /remote ref does not exist/i.test(result.error.detail ?? result.error.message ?? '')
      if (result.state === 'error' && !alreadyGone) {
        remoteError = result.error.detail ?? result.error.message
        return
      }
      // `push --delete` does not drop the local tracking copy, and an
      // already-deleted remote leaves the same stale row. Forget it so the
      // list matches the server without waiting for a later prune.
      const forget = await forgetRemoteBranch(repository.id, repository.path, branch.name)
      if (forget.state === 'error') {
        remoteError = forget.error.detail ?? forget.error.message
        return
      }
      pendingDeleteRemote = null
      remoteError = null
      await Promise.all([refreshBranches(), refreshDetails()])
    } catch (caught) {
      remoteError = caught instanceof Error ? caught.message : 'Unable to delete this branch'
    } finally {
      remoteBusy = null
    }
  }

  /**
   * Forgets the local copy of a remote-tracking ref.
   *
   * The branch stays on the server and this ref returns on the next fetch, so
   * the confirmation says exactly that rather than implying a delete.
   */
  async function confirmForgetRemoteBranch(): Promise<void> {
    const branch = pendingForgetRemote
    if (!branch || remoteBusy !== null) return

    remoteBusy = 'forget'
    remoteError = null
    try {
      const result = await forgetRemoteBranch(repository.id, repository.path, branch.name)
      if (result.state === 'error') {
        remoteError = result.error.detail ?? result.error.message
        return
      }
      pendingForgetRemote = null
      remoteError = null
      await refreshBranches()
    } catch (caught) {
      remoteError = caught instanceof Error ? caught.message : 'Unable to forget this branch'
    } finally {
      remoteBusy = null
    }
  }

  /**
   * Opens the merge confirmation and loads the counts that describe what the
   * merge brings in.
   *
   * The counts come from the dedicated ahead/behind-versus-target query, never
   * from `Branch.ahead`/`Branch.behind`: those measure distance from the remote
   * tracking branch, which answers a different question here.
   */
  async function requestMerge(branch: Branch): Promise<void> {
    const current = repositoryStatus?.branch
    if (!current || mergeBusy) return
    branchMenu = null
    mergeError = null
    mergeCountsLoading = true
    pendingMerge = { branch, current, counts: null }
    // A repository where the counts cannot be resolved still merges fine, so
    // the dialog opens without them rather than blocking the action.
    const counts = await loadAheadBehind(repository.id, repository.path, branch.name)
    if (pendingMerge?.branch.ref === branch.ref) {
      pendingMerge.counts = counts
    }
    mergeCountsLoading = false
  }

  function cancelMerge(): void {
    if (mergeBusy) return
    pendingMerge = null
    mergeError = null
  }

  /**
   * Opens the delete confirmation for a branch.
   *
   * The current branch is refused up front rather than after a failed Git
   * call: it cannot be deleted, and offering an action that always fails is
   * worse than not offering it.
   */
  function requestDeleteBranch(branch: Branch): void {
    if (branch.type !== 'local' || branch.isCurrent) return
    branchMenu = null
    deleteForce = false
    deleteAlsoRemote = false
    deleteError = null
    pendingDeleteBranch = branch
  }

  function cancelDeleteBranch(): void {
    if (deleteBusy) return
    pendingDeleteBranch = null
    deleteError = null
    deleteForce = false
    deleteAlsoRemote = false
  }

  /**
   * Deletes the pending branch.
   *
   * `deleteForce` is only settable in the dialog, and it starts false, so the
   * safe `-d` is the default and `-D` has to be chosen. A refused `-d` means
   * the branch has commits not reachable from HEAD or an upstream: the dialog
   * stays open and says so, because that is the moment force becomes a
   * deliberate choice rather than a default.
   *
   * `deleteAlsoRemote` is a separate opt-in when the branch has an upstream.
   * Local `-d/-D` never removes the server copy; only an explicit checkbox
   * runs `push --delete` and then forgets the tracking ref so the remote
   * group updates without waiting on prune.
   */
  async function confirmDeleteBranch(): Promise<void> {
    const branch = pendingDeleteBranch
    if (!branch || deleteBusy) return

    deleteBusy = true
    deleteError = null
    const alsoRemote = deleteAlsoRemote && branch.upstream !== null
    try {
      const result = await deleteBranch(repository.id, repository.path, branch.name, deleteForce)
      if (result.state === 'error') {
        deleteError = result.error.detail ?? result.error.message
        return
      }

      if (alsoRemote && branch.upstream) {
        const upstream = branch.upstream
        const remote = remoteName({ ...branch, name: upstream })
        const remoteResult = await deleteRemoteBranch(
          repository.id,
          repository.path,
          remote,
          upstream,
        )
        const alreadyGone =
          remoteResult.state === 'error' &&
          /remote ref does not exist/i.test(
            remoteResult.error.detail ?? remoteResult.error.message ?? '',
          )
        if (remoteResult.state === 'error' && !alreadyGone) {
          // Local is already gone; keep the dialog open so the remote failure
          // is visible rather than looking like a full success. Still refresh
          // so the Branches tab drops the local row that Git already removed.
          deleteError =
            `Local branch deleted, but the remote was not: ${remoteResult.error.detail ?? remoteResult.error.message}`
          await Promise.all([refreshBranches(), refreshDetails()])
          return
        }
        const forget = await forgetRemoteBranch(repository.id, repository.path, upstream)
        if (forget.state === 'error') {
          deleteError =
            `Local branch deleted and remote removed, but the tracking copy remains: ${forget.error.detail ?? forget.error.message}`
          await Promise.all([refreshBranches(), refreshDetails()])
          return
        }
      }

      pendingDeleteBranch = null
      deleteError = null
      deleteForce = false
      deleteAlsoRemote = false
      // The branch list changed, so every reader must re-read. No prune: the
      // mutations above already removed what the list should drop.
      await Promise.all([refreshBranches(), refreshDetails()])
    } catch (caught) {
      deleteError = caught instanceof Error ? caught.message : 'Unable to delete this branch'
    } finally {
      deleteBusy = false
    }
  }

  async function confirmMerge(): Promise<void> {
    const pending = pendingMerge
    if (!pending || mergeBusy) return

    mergeBusy = true
    mergeError = null
    try {
      const result = await merge(repository.id, repository.path, pending.branch.name)
      if (result.state === 'error') {
        // Keep the dialog open so the failure is visible in context. A
        // conflicting merge lands here by design, and the repository is left
        // mid-merge with conflicts reported by status.
        mergeError = result.error.detail ?? result.error.message
        await Promise.all([refreshBranches(), refreshDetails()])
        // A conflicted merge still moved HEAD into a merge and rewrote the
        // working tree, so the commit list and changes view are now stale too.
        await onheadchanged()
        return
      }
      pendingMerge = null
      // A merge changes HEAD's history, so branches, status, and the base
      // branch all need re-reading.
      await Promise.all([refreshBranches(), refreshDetails()])
      await onheadchanged()
    } catch (caught) {
      mergeError = caught instanceof Error ? caught.message : 'Unable to merge this branch'
    } finally {
      mergeBusy = false
    }
  }

  /**
   * Finishes a merge or rebase that has no conflicts left.
   *
   * Git keeps the operation open until something commits, and once every
   * conflict is resolved the changes list can be empty: accepting HEAD leaves
   * the file identical to HEAD, so it appears in neither column. That made a
   * resolved merge look finished while the only available action was Abandon,
   * which throws away the work rather than completing it.
   *
   * `git commit --no-edit` reuses the message Git already prepared for the
   * merge, so the user is not asked to name a commit they did not author.
   */
  async function completeOperation(): Promise<void> {
    if (completingMerge || abortBusy) return

    completingMerge = true
    completeMergeError = null
    try {
      const result = await runGit('commit', repository.id, repository.path, [
        'commit',
        '--no-edit',
      ])
      if (result.state === 'error') {
        completeMergeError = result.error.detail ?? result.error.message
        return
      }
      await Promise.all([refreshBranches(), refreshDetails()])
      await onheadchanged()
    } catch (caught) {
      completeMergeError = caught instanceof Error ? caught.message : 'Unable to complete this operation'
    } finally {
      completingMerge = false
    }
  }

  /**
   * Abandons a paused merge, rebase, cherry-pick, or revert.
   *
   * The operation comes from the derived `abortableOperation` rather than from
   * user input, because each has its own `--abort` and the wrong one fails,
   * leaving the repository stranded.
   */
  async function confirmAbort(): Promise<void> {
    const operation = abortableOperation
    if (!operation || abortBusy) return

    abortBusy = true
    abortError = null
    try {
      const result = operation === 'merge'
        ? await mergeAbort(repository.id, repository.path)
        : await abortOperation(repository.id, repository.path, operation)
      if (result.state === 'error') {
        abortError = result.error.detail ?? result.error.message
        return
      }
      await Promise.all([refreshBranches(), refreshDetails()])
      await onheadchanged()
    } catch (caught) {
      abortError = caught instanceof Error ? caught.message : 'Unable to abort this operation'
    } finally {
      abortBusy = false
    }
  }

  $effect(() => {
    repository.id
    repository.path
    void refreshBranches()
    void refreshDetails()
  })

  // Open Diff when a *different* file is selected. A content/loading refresh of
  // the same file must not yank the user off Branches/Stashes/Graph — Cmd/Ctrl+R
  // updates the working-tree diff object via App's syncStore effect, which used
  // to force showDiff back on and made the Branches refresh look like a no-op.
  let shownDiffKey: string | null = null
  $effect(() => {
    if (!diff) {
      showDiff = false
      shownDiffKey = null
      return
    }
    const key = `${diff.source}:${diff.commitHash}:${diff.filePath}:${diff.staged ?? ''}:${diff.untracked ?? ''}`
    if (key !== shownDiffKey) {
      shownDiffKey = key
      showDiff = true
    }
  })

  // Stashes are only fetched when the tab is actually shown, so opening the
  // sidebar never pays for a `git stash list` nobody asked for.
  $effect(() => {
    if (activeTab !== 'Stashes') return
    repository.id
    repository.path
    void refreshStashes()
  })

  $effect(() => {
    if (activeTab !== 'Graph') return
    repository.id
    repository.path
    refreshKey
    void refreshGraph()
  })

  async function runGraphAction(action: 'checkout' | 'revert', commit: Commit): Promise<void> {
    if (graphActionBusy) return
    graphActionBusy = true
    graphActionError = null
    try {
      const result = action === 'checkout'
        ? await checkout(repository.id, repository.path, commit.hash)
        : await runGit('revert', repository.id, repository.path, ['revert', '--no-edit', commit.hash])
      if (result.state === 'error') throw new Error(result.error.detail ?? result.error.message)
      graphContextMenu = null
      await onheadchanged()
      await refreshGraph()
    } catch (caught) {
      graphActionError = caught instanceof Error ? caught.message : `Unable to ${action} commit`
    } finally {
      graphActionBusy = false
    }
  }

  async function confirmGraphReset(): Promise<void> {
    const commit = pendingGraphReset
    if (!commit || graphActionBusy) return
    graphActionBusy = true
    graphActionError = null
    try {
      const currentBranch = repositoryStatus?.branch
      if (!currentBranch || currentBranch === 'HEAD') throw new Error('Cannot reset: current branch is detached')
      const result = await runGit('reset', repository.id, repository.path, ['reset', '--mixed', commit.hash])
      if (result.state === 'error') throw new Error(result.error.detail ?? result.error.message)
      pendingGraphReset = null
      graphContextMenu = null
      await onheadchanged()
      await refreshGraph()
    } catch (caught) {
      graphActionError = caught instanceof Error ? caught.message : 'Unable to reset branch to commit'
    } finally {
      graphActionBusy = false
    }
  }

  function fullCommitMessage(commit: Commit): string {
    return [commit.subject, commit.body].filter((part): part is string => Boolean(part?.trim())).join('\n')
  }

  async function copyGraphCommitHash(commit: Commit): Promise<void> {
    graphContextMenu = null
    try {
      await navigator.clipboard.writeText(commit.hash)
    } catch {
      // Clipboard may be unavailable; non-fatal.
    }
  }

  function openGraphAmend(commit: Commit): void {
    pendingGraphAmend = commit
    amendMessageDraft = fullCommitMessage(commit)
    graphActionError = null
    graphContextMenu = null
  }

  function cancelGraphAmend(): void {
    if (graphActionBusy) return
    pendingGraphAmend = null
    amendMessageDraft = ''
    graphActionError = null
  }

  async function confirmGraphAmend(): Promise<void> {
    const commit = pendingGraphAmend
    const message = amendMessageDraft.trimEnd()
    if (!commit || graphActionBusy || !message.trim()) return
    graphActionBusy = true
    graphActionError = null
    try {
      const result = await amendCommitMessage(repository.id, repository.path, commit.hash, message)
      if (result.state === 'error') throw new Error(result.error.detail ?? result.error.message)
      commitMessageStore.clear(repository.id, commit.hash)
      pendingGraphAmend = null
      amendMessageDraft = ''
      await onheadchanged()
      await refreshGraph()
    } catch (caught) {
      graphActionError = caught instanceof Error ? caught.message : 'Unable to amend commit message'
    } finally {
      graphActionBusy = false
    }
  }

  /**
   * Cmd/Ctrl+R refreshes the visible right-hand tab the same way its refresh
   * button does. The centre panel has its own listener for the same chord;
   * both run so one keystroke refreshes every open refreshable surface.
   *
   * Route on `selectedTab` (what is painted), not `activeTab` alone: a lingering
   * Diff overlay must not block Branches when the user has switched away from it.
   */
  function refreshActiveTab() {
    if (collapsed) return
    const tab = selectedTab
    if (tab === 'Diff') return
    if (tab === 'Details' && !detailsLoading) void refreshDetails()
    else if (tab === 'Branches' && !branchesLoading) void refreshBranches({ prune: true })
    else if (tab === 'Stashes' && !stashesLoading) void refreshStashes()
    else if (tab === 'Graph' && !graphLoading) void refreshGraph()
  }

  function onWindowKeydown(event: KeyboardEvent) {
    if (isRefreshShortcut(event)) {
      // Only claim the chord when this panel can actually refresh something;
      // otherwise leave it for the centre panel / browser.
      if (!collapsed && selectedTab !== 'Diff') {
        event.preventDefault()
        refreshActiveTab()
      }
      return
    }

    if (event.key !== 'Escape') return
    if (pendingGraphAmend && !graphActionBusy) {
      cancelGraphAmend()
      return
    }
    if (pendingGraphReset && !graphActionBusy) {
      pendingGraphReset = null
      graphActionError = null
      return
    }
    if (graphContextMenu) {
      graphContextMenu = null
      return
    }
    if (pendingGraphReset) {
      pendingGraphReset = null
      graphActionError = null
      return
    }
    // Dismiss only the topmost layer, matching the modal policy. The early
    // returns matter: without them a single Escape closes every open layer at
    // once, so the confirmation would vanish along with the menu beneath it.
    // The newest layers are checked first because they sit above the menus
    // that opened them.
    if (pendingDeleteBranch && !deleteBusy) {
      cancelDeleteBranch()
      return
    }
    if (pendingDeleteRemote && remoteBusy === null) {
      pendingDeleteRemote = null
      remoteError = null
      return
    }
    if (pendingForgetRemote && remoteBusy === null) {
      pendingForgetRemote = null
      remoteError = null
      return
    }
    if (pendingMerge && !mergeBusy) {
      cancelMerge()
      return
    }
    if (remoteMenu && remoteBusy === null) {
      closeRemoteMenu()
      return
    }
    if (branchMenu && !mergeBusy) {
      closeBranchMenu()
      return
    }
    if (pendingStashAction && !stashActionBusy) {
      cancelStashAction()
      return
    }
    if (activeTab === 'Stashes') ontabchange('Branches')
  }

  let tablistEl: HTMLElement | undefined = $state()
  const tabItems = () => (tablistEl ? [...tablistEl.querySelectorAll<HTMLButtonElement>(':scope > button[role="tab"]')] : [])
  const onTabKeydown = createItemKeydownHandler(tabItems)
</script>

<svelte:window
  onkeydown={onWindowKeydown}
  onclick={(event) => {
    closeBranchMenu()
    closeRemoteMenu()
    if (graphContextMenu && !(event.target instanceof Element && event.target.closest('.graph-actions-menu'))) {
      graphContextMenu = null
    }
  }}
/>

<aside class="sidebar right-sidebar" class:collapsed>
  {#if collapsed}
    <button class="sidebar-expand" aria-label="Expand details sidebar" onclick={oncollapse}>‹</button>
  {:else}
  <nav class="sidebar-tabs vertical" aria-label="Right sidebar tabs" bind:this={tablistEl}>
    {#each tabs as tab (tab.label)}
      <button
        role="tab"
        aria-selected={selectedTab === tab.label}
        aria-busy={tabIsLoading(tab.label)}
        tabindex={selectedTab === tab.label ? 0 : -1}
        class:active={selectedTab === tab.label}
        onkeydown={onTabKeydown}
        onclick={() => {
          if (tab.label === 'Branches') {
            showDiff = false
            ontabchange('Branches')
          } else if (tab.label === 'Stashes') {
            showDiff = false
            ontabchange('Stashes')
          } else if (tab.label === 'Graph') {
            showDiff = false
            ontabchange('Graph')
          } else if (diff) {
            showDiff = true
          } else {
            ontabchange('Details')
          }
        }}
      >
        <span class="sidebar-tab-icon" aria-hidden="true">
          {#if tabIsLoading(tab.label)}
            <span class="sidebar-tab-spinner"></span>
          {:else}
            {tab.icon}
          {/if}
        </span><span>{tab.label}</span>
      </button>
    {/each}
    {#if diff}
      <button class="sidebar-diff-close" aria-label="Close diff tab" onclick={onclosediff}>×</button>
    {/if}
    <button class="sidebar-collapse" aria-label="Collapse details sidebar" onclick={oncollapse}>›</button>
  </nav>
  {#if selectedTab === 'Diff' && diff}
    <div class="details diff-panel" role="tabpanel" aria-label="Commit file diff">
      <span class="eyebrow">{diff.source === 'working-tree' ? (diff.staged ? 'STAGED CHANGE' : 'WORKING TREE CHANGE') : `COMMIT ${diff.commitHash.slice(0, 7)}`}</span>
      <h2 title={diff.filePath}>{diff.filePath}</h2>
      {#if diff.loading}
        <div class="diff-message">Loading diff…</div>
      {:else if diff.error}
        <div class="diff-message diff-error">Unable to load diff: {diff.error}</div>
      {:else if diff.kind === 'image'}
        {#if diff.images}
          <ImageDiffSides images={diff.images} />
        {:else}
          <div class="diff-message">No image preview available for this file.</div>
        {/if}
      {:else if diff.content}
        {#if diffStyle === 'git-cli'}
          <pre class="diff-content">{diff.content}</pre>
        {:else}
          <div class="diff-content visual-diff" aria-label="Visual diff">
            <div class="visual-diff-gutter" aria-hidden="true"><span>OLD</span><span>NEW</span></div>
            {#if parsedDiff.hasConflicts}
              <div class="diff-conflict-note" role="status">
                <p>This file has unresolved conflicts. Each region shows both sides.</p>
                {#if resolveError}
                  <p class="diff-hunk-error" role="alert">{resolveError}</p>
                {/if}
                <div class="diff-conflict-actions">
                  <button
                    type="button"
                    class="diff-conflict-action"
                    disabled={resolveBusy !== null || threeWayLoading}
                    aria-pressed={showThreeWay}
                    onclick={() => {
                      showThreeWay = !showThreeWay
                      if (showThreeWay) void loadThreeWayStages()
                    }}
                  >{showThreeWay ? 'Hide three-way' : 'Compare three ways'}</button>
                  {#if conflictSidesAreSwapped}
                    <!-- HEAD and incoming are inverted during a rebase, so naming
                         a side here would resolve the conflict backwards. -->
                    <span class="diff-conflict-rebase-note">
                      Rebase in progress — resolving one side is not offered, because
                      during a rebase HEAD and the incoming commit trade places.
                    </span>
                    <button
                      type="button"
                      class="diff-conflict-action"
                      disabled={resolveBusy !== null}
                      onclick={() => void runResolve('keep')}
                    >
                      {resolveBusy === 'keep' ? 'Working…' : 'Mark resolved'}
                    </button>
                  {:else}
                    <!-- Named for the conflict markers themselves: the block
                         after `<<<<<<<` is the HEAD side, the one before
                         `>>>>>>>` is what is coming in. "Ours"/"theirs" is Git's
                         index vocabulary, reads backwards during a rebase, and
                         does not match the markers the user is looking at. -->
                    <button
                      type="button"
                      class="diff-conflict-action"
                      disabled={resolveBusy !== null}
                      onclick={() => void runResolve('ours')}
                    >{resolveBusy === 'ours' ? 'Working…' : 'Accept HEAD'}</button>
                    <button
                      type="button"
                      class="diff-conflict-action"
                      disabled={resolveBusy !== null}
                      onclick={() => void runResolve('theirs')}
                    >{resolveBusy === 'theirs' ? 'Working…' : 'Accept incoming'}</button>
                    <button
                      type="button"
                      class="diff-conflict-action"
                      disabled={resolveBusy !== null}
                      onclick={() => void runResolve('both')}
                    >{resolveBusy === 'both' ? 'Working…' : 'Accept both'}</button>
                  {/if}
                </div>
                {#if showThreeWay}
                  <div class="diff-three-way" aria-label="Three-way comparison">
                    {#if threeWayLoading}
                      <p class="diff-three-way-status">Loading stages…</p>
                    {:else if !threeWay}
                      <p class="diff-three-way-status">No staged versions available for this file.</p>
                    {:else}
                      <div class="diff-three-way-grid">
                        <section class="diff-three-way-pane">
                          <h4>Base</h4>
                          <pre>{threeWay.base ?? 'Added on both sides — no common ancestor'}</pre>
                        </section>
                        <section class="diff-three-way-pane">
                          <h4>{sideLabels.ours}</h4>
                          <pre>{threeWay.ours ?? 'Absent'}</pre>
                        </section>
                        <section class="diff-three-way-pane">
                          <h4>{sideLabels.theirs}</h4>
                          <pre>{threeWay.theirs ?? 'Absent'}</pre>
                        </section>
                      </div>
                    {/if}
                  </div>
                {/if}
              </div>
            {/if}
            {#if hunkActionError}
              <p class="diff-hunk-error" role="alert">{hunkActionError}</p>
            {/if}
            <div class="visual-diff-lines">
              {#each parsedDiff.lines as line, index (`${line.hunkIndex}:${line.oldLine}:${line.newLine}:${index}`)}
                <!-- A hunk bar precedes the first line of each hunk. -->
                {#if canStageHunks && (index === 0 || parsedDiff.lines[index - 1].hunkIndex !== line.hunkIndex)}
                  {@const hunk = parsedDiff.hunks[line.hunkIndex]}
                  {#if hunk}
                    <div class="visual-diff-hunk-bar">
                      <span class="visual-diff-hunk-label">Hunk {hunk.index + 1}</span>
                      <button
                        type="button"
                        class="visual-diff-hunk-action"
                        disabled={hunkActionBusy !== null}
                        onclick={() => void runHunkAction(hunk, diff?.staged ? 'unstage' : 'stage')}
                      >
                        {#if hunkActionBusy === hunk.index}
                          <span class="branch-create-spinner" aria-hidden="true"></span>
                          {diff?.staged ? 'Unstaging…' : 'Staging…'}
                        {:else}
                          {diff?.staged ? 'Unstage hunk' : 'Stage hunk'}
                        {/if}
                      </button>
                    </div>
                  {/if}
                {/if}
                <div
                  class="visual-diff-row"
                  class:added={line.kind === 'added'}
                  class:removed={line.kind === 'removed'}
                  class:conflict={line.kind === 'conflict'}
                  class:conflict-marker={line.conflictMarker !== undefined}
                  class:conflict-ours={line.conflictSide === 'ours'}
                  class:conflict-theirs={line.conflictSide === 'theirs'}
                >
                  <span class="visual-diff-number">{line.oldLine ?? ''}</span>
                  <span class="visual-diff-number">{line.newLine ?? ''}</span>
                  <code>{line.content || ' '}</code>
                </div>
              {/each}
            </div>
          </div>
        {/if}
      {:else}
        <div class="diff-message">No textual diff available for this file.</div>
      {/if}
    </div>
  {:else if selectedTab === 'Details'}
    <div class="details" role="tabpanel" aria-label="Details">
      <span class="eyebrow">DETAILS</span>
      <div class="details-heading">
        <h2>Working tree</h2>
        <button class="detail-refresh" aria-label="Refresh repository details" disabled={detailsLoading} onclick={() => void refreshDetails()}>↻</button>
      </div>
      <div class="detail-card" class:detail-dirty={detailChangeCount > 0}>
        <span class="detail-icon">{detailChangeCount > 0 ? '!' : '✓'}</span>
        <div>
          {#if detailsFailed && !repositoryStatus}
            <strong>Status unavailable</strong>
            <small>Could not read this repository</small>
          {:else if !repositoryStatus}
            <strong>Loading status…</strong>
            <small>Checking the working tree</small>
          {:else if repositoryStatus.operationInProgress}
            <strong>{repositoryStatus.operationInProgress}</strong>
            <small>Git operation in progress</small>
          {:else if detailChangeCount > 0}
            <strong>{detailChangeCount} change{detailChangeCount === 1 ? '' : 's'}</strong>
            <small>{repositoryStatus.staged.length} staged · {repositoryStatus.unstaged.length + repositoryStatus.untracked.length} unstaged</small>
          {:else}
            <strong>Clean</strong>
            <small>Nothing to commit</small>
          {/if}
        </div>
      </div>
      <div class="detail-line"><span>Branch</span><strong>{repositoryStatus?.branch ?? '—'}</strong></div>
      <div class="detail-line">
        <span>Branched off</span>
        <strong title={baseBranchTitle(baseBranch)}>{baseBranchLabel(baseBranch, baseBranchLoaded)}</strong>
      </div>
      <div class="detail-line"><span>Remote</span><strong>{remotes.length > 0 ? remotes.join(', ') : 'None'}</strong></div>
      <div class="detail-line"><span>Provider</span><strong>{repository.host?.provider === 'unknown' ? repository.host.host : repository.host?.provider ?? '—'}</strong></div>
      {#if unpublishedBranch}
        <p class="detail-warning" role="status">
          <span class="detail-warning-icon" aria-hidden="true">!</span>
          <span><strong>{unpublishedBranch}</strong> is local only. Push it to publish this branch on the remote.</span>
        </p>
      {/if}
      {#if baseBranch?.confidence === 'defaultBranch'}
        <p class="detail-note">† No branch in this repository’s history contains this branch, so the default branch is shown instead.</p>
      {/if}
      {#if expandedCommitMessage}
        <section class="detail-commit-message" aria-label="Expanded commit message">
          <span class="eyebrow">COMMIT MESSAGE · {expandedCommitMessage.commitHash.slice(0, 7)}</span>
          <p>{expandedCommitMessage.message}</p>
        </section>
      {/if}
    </div>
  {:else if selectedTab === 'Stashes'}
    <div class="details" role="tabpanel" aria-label="Stashes">
      <span class="eyebrow">STASHES</span>
      <div class="branches-heading">
        <h2>Stashes</h2>
        <button class="branch-refresh" aria-label="Refresh stashes" disabled={stashesLoading} onclick={() => void refreshStashes()}>↻</button>
      </div>
      {#if stashesLoading && stashes.length === 0}
        <div class="branch-empty">Loading stashes…</div>
      {:else if stashesFailed && stashes.length === 0}
        <div class="branch-empty">Unable to load stashes. See the console for details.</div>
      {:else if stashes.length === 0}
        <div class="branch-empty">No stashes yet. Stash staged changes from the Changes panel.</div>
      {:else}
        <div class="stash-list" aria-label="Repository stashes">
          {#each stashes as stash (stash.ref)}
            <div class="stash-row">
              <span class="stash-type" aria-hidden="true">⌸</span>
              <span class="stash-copy">
                <strong title={stash.message || stash.ref}>{stash.message || stash.ref}</strong>
                <small>
                  {stash.ref}
                  {#if stash.branch}· on {stash.branch}{/if}
                  · {formatDateShort(stash.createdAt)}
                </small>
              </span>
              <span class="stash-actions">
                <button
                  class="stash-action"
                  aria-label={`Restore stash ${stash.message || stash.ref}`}
                  title="Restore this stash into the working tree"
                  disabled={stashActionBusy}
                  onclick={() => requestStashAction(stash, 'restore')}
                >↩</button>
                <button
                  class="stash-action danger"
                  aria-label={`Delete stash ${stash.message || stash.ref}`}
                  title="Delete this stash"
                  disabled={stashActionBusy}
                  onclick={() => requestStashAction(stash, 'drop')}
                ><TrashIcon /></button>
              </span>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {:else if selectedTab === 'Graph'}
    <div class="details graph-panel" role="tabpanel" aria-label="Repository graph">
      <div class="branches-heading graph-heading">
        <h2>History</h2>
        <button class="branch-refresh" aria-label="Refresh repository graph" disabled={graphLoading} onclick={() => void refreshGraph()}>↻</button>
      </div>
      {#if graphLoading && graph.length === 0}
        <div class="branch-empty">Loading graph…</div>
      {:else if graphFailed && graph.length === 0}
        <div class="branch-empty">Unable to load graph. See the console for details.</div>
      {:else if graph.length === 0}
        <div class="branch-empty">No commits yet.</div>
      {:else}
        <GraphView
          commits={graph}
          graphRatio={graphRatioPercent}
          selectedCommitHash={selectedCommitHash}
          onselect={(commit) => oncommitselect(commit)}
          oncontextmenu={(commit, event) => {
            graphContextMenu = {
              commit,
              x: Math.max(8, Math.min(event.clientX, window.innerWidth - 360)),
              y: Math.max(8, Math.min(event.clientY, window.innerHeight - 210)),
            }
          }}
          ongraphratiochange={ongraphratiochanged}
          ongraphratiochangeend={ongraphratiochangeend}
        />
      {/if}
      {#if graphActionError}
        <p class="branch-menu-error" role="alert">{graphActionError}</p>
      {/if}
      {#if graphContextMenu}
        <div
          class="branch-actions-menu graph-actions-menu"
          role="menu"
          tabindex="-1"
          aria-label={`Actions for commit ${graphContextMenu.commit.shortHash}`}
          style={`left: ${graphContextMenu.x}px; top: ${graphContextMenu.y}px`}
          onclick={(event) => event.stopPropagation()}
          onkeydown={(event) => {
            if (event.key === 'Escape') graphContextMenu = null
          }}
          oncontextmenu={(event) => event.preventDefault()}
        >
          <button type="button" role="menuitem" disabled={graphActionBusy} onclick={() => {
            const commit = graphContextMenu!.commit
            graphContextMenu = null
            void runGraphAction('checkout', commit)
          }}>
            <span class="branch-action-icon" aria-hidden="true">⇥</span>
            <span class="branch-action-label">{graphActionBusy ? 'Working…' : 'Checkout commit'}</span>
          </button>
          <button type="button" role="menuitem" disabled={graphActionBusy} onclick={() => {
            const commit = graphContextMenu!.commit
            graphContextMenu = null
            void runGraphAction('revert', commit)
          }}>
            <span class="branch-action-icon" aria-hidden="true">↺</span>
            <span class="branch-action-label">Revert commit</span>
          </button>
          <button type="button" role="menuitem" disabled={graphActionBusy} onclick={() => {
            openGraphAmend(graphContextMenu!.commit)
          }}>
            <span class="branch-action-icon" aria-hidden="true">✎</span>
            <span class="branch-action-label">Amend commit message…</span>
          </button>
          <button type="button" role="menuitem" disabled={graphActionBusy || !repositoryStatus?.branch || repositoryStatus.branch === 'HEAD'} onclick={() => {
            pendingGraphReset = graphContextMenu!.commit
            graphActionError = null
            graphContextMenu = null
          }}>
            <span class="branch-action-icon" aria-hidden="true">⟲</span>
            <span class="branch-action-label">Reset {repositoryStatus?.branch ?? 'current branch'} to this commit…</span>
          </button>
          <button type="button" role="menuitem" disabled={graphActionBusy} onclick={() => {
            void copyGraphCommitHash(graphContextMenu!.commit)
          }}>
            <span class="branch-action-icon" aria-hidden="true">⧉</span>
            <span class="branch-action-label">Copy Commit Hash</span>
          </button>
        </div>
      {/if}
    </div>
  {:else}
    <div class="details" role="tabpanel" aria-label="Branches">
      <span class="eyebrow">BRANCHES</span>
      <div class="branches-heading">
        <h2>Branches</h2>
        <button
          class="branch-refresh"
          class:branch-refresh-busy={branchesLoading}
          aria-label="Refresh branches"
          aria-busy={branchesLoading}
          disabled={branchesLoading}
          onclick={() => void refreshBranches({ prune: true })}
        >↻</button>
      </div>
      {#if branchesLoading && branches.length === 0}
        <div class="branch-empty">Loading branches…</div>
      {:else if branchesFailed && branches.length === 0}
        <div class="branch-empty">Unable to load branches. See the console for details.</div>
      {:else if branches.length === 0}
        <div class="branch-empty">No branches found.</div>
      {:else}
        <!-- Two groups, because a local branch and a remote-tracking ref are
             different things that happen to look alike in one flat list. The
             icons alone did not convey it, and the missing context menu read
             as broken rather than as "nothing applies here". The headings name
             what each group is; Remote says plainly that it is a copy of what
             is on the server. -->
        <section class="branch-group" aria-labelledby="branch-group-local">
          <button
            type="button"
            class="branch-group-toggle"
            aria-expanded={!localGroupCollapsed}
            onclick={() => (localGroupCollapsed = !localGroupCollapsed)}
          >
            <span class="branch-group-chevron" class:collapsed={localGroupCollapsed} aria-hidden="true">▾</span>
            <span class="branch-group-label">In this workspace</span>
            <span class="branch-group-count">{localBranches.length}</span>
          </button>
          {#if !localGroupCollapsed}
            {#if localBranches.length === 0}
              <p class="branch-group-empty">No local branches.</p>
            {:else}
              <div class="branch-list">
                {#each localBranches as branch (branch.ref)}
                  <button
                    class="branch-row"
                    class:current={branch.isCurrent}
                    disabled={branch.isCurrent || switchingBranch !== null}
                    aria-current={branch.isCurrent ? 'true' : undefined}
                    aria-haspopup={branch.isCurrent ? undefined : 'menu'}
                    onclick={() => void selectBranch(branch)}
                    oncontextmenu={(event) => openBranchMenu(event, branch)}
                    title={branch.isCurrent
                      ? 'Current branch'
                      : branchMenu?.branch.ref === branch.ref
                        ? 'Branch actions'
                        : `Switch to ${branch.name} — right-click for more actions`}
                  >
                    <span class="branch-type">⑂</span>
                    <span class="branch-copy">
                      <strong>{branch.name}</strong>
                      <small>{branchSubtitle(branch)}</small>
                    </span>
                    {#if switchingBranch === branch.name}<span class="branch-status">Switching…</span>{:else if branch.isCurrent}<span class="current-tag">current</span>{/if}
                  </button>
                {/each}
              </div>
            {/if}
          {/if}
        </section>

        <section class="branch-group" aria-labelledby="branch-group-remote">
          <button
            type="button"
            class="branch-group-toggle"
            aria-expanded={!remoteGroupCollapsed}
            onclick={() => (remoteGroupCollapsed = !remoteGroupCollapsed)}
          >
            <span class="branch-group-chevron" class:collapsed={remoteGroupCollapsed} aria-hidden="true">▾</span>
            <span class="branch-group-label">On the remote</span>
            <span class="branch-group-count">{remoteBranches.length}</span>
          </button>
          {#if !remoteGroupCollapsed}
            <p class="branch-group-note">
              Copies of branches on the server. Switch one to start working on it locally.
            </p>
            {#if remoteBranches.length === 0}
              <p class="branch-group-empty">No remote branches.</p>
            {:else}
              <div class="branch-list">
                {#each remoteBranches as branch (branch.ref)}
                  <div
                    class="branch-row readonly"
                    role="button"
                    tabindex="0"
                    aria-haspopup="menu"
                    oncontextmenu={(event) => openRemoteMenu(event, branch)}
                    title={`${branch.name} — right-click for remote actions`}
                  >
                    <span class="branch-type">⇢</span>
                    <span class="branch-copy"><strong>{branch.name}</strong><small>On the remote</small></span>
                  </div>
                {/each}
              </div>
            {/if}
          {/if}
        </section>
      {/if}
    </div>
  {/if}
  {/if}

  {#if branchMenu}
    <div
      class="branch-actions-menu"
      role="menu"
      tabindex="-1"
      aria-label={`Actions for ${branchMenu.branch.name}`}
      style={`left: ${branchMenu.x}px; top: ${branchMenu.y}px`}
      onclick={(event) => event.stopPropagation()}
      onkeydown={(event) => {
        if (event.key === 'Escape') closeBranchMenu()
      }}
    >
      <!-- Direction is spelled out in every label so the operation is never
           inferred from context. Merge is source = this branch, destination =
           the checked-out branch. The icon gives each item a distinct shape so
           the two can be told apart at a glance without reading them. -->
      <button
        type="button"
        role="menuitem"
        disabled={abortableOperation !== null || mergeBusy}
        title={abortableOperation !== null
          ? 'Finish or abort the operation in progress first'
          : `Merge ${branchMenu.branch.name} into ${repositoryStatus?.branch ?? 'the current branch'}`}
        onclick={() => void requestMerge(branchMenu!.branch)}
      >
        <span class="branch-action-icon" aria-hidden="true">⇄</span>
        <span class="branch-action-label">Merge <strong>{branchMenu.branch.name}</strong> into <strong>{repositoryStatus?.branch ?? 'current'}</strong></span>
      </button>
      <!-- Rebase is deferred: ours/theirs are inverted during a rebase, so a
           shared resolution UI would resolve conflicts backwards. -->
      <button
        type="button"
        role="menuitem"
        disabled
        title="Rebase is not available yet"
      >
        <span class="branch-action-icon" aria-hidden="true">↺</span>
        <span class="branch-action-label">Rebase <strong>{repositoryStatus?.branch ?? 'current'}</strong> onto <strong>{branchMenu.branch.name}</strong></span>
      </button>
      <!-- Delete is destructive, so it sits last and is disabled for the
           checked-out branch: Git refuses that outright ("used by worktree"),
           and offering an action that always fails is worse than hiding it. -->
      <button
        type="button"
        role="menuitem"
        class="branch-action-danger"
        disabled={branchMenu.branch.isCurrent || abortableOperation !== null}
        title={branchMenu.branch.isCurrent
          ? 'The current branch cannot be deleted'
          : `Delete ${branchMenu.branch.name}`}
        onclick={() => requestDeleteBranch(branchMenu!.branch)}
      >
        <span class="branch-action-icon" aria-hidden="true">🗑</span>
        <span class="branch-action-label">Delete <strong>{branchMenu.branch.name}</strong></span>
      </button>
    </div>
  {/if}

  <!-- Remote branches get their own menu. The actions are the ones that make
       sense for a ref that exists only on the server: check it out locally,
       delete it there, or forget the local copy. Merge/rebase/delete-local are
       deliberately absent -- a tracking ref is not a local branch. -->
  {#if remoteMenu}
    <div
      class="branch-actions-menu"
      role="menu"
      tabindex="-1"
      aria-label={`Actions for ${remoteMenu.branch.name}`}
      style={`left: ${remoteMenu.x}px; top: ${remoteMenu.y}px`}
      onclick={(event) => event.stopPropagation()}
      onkeydown={(event) => {
        if (event.key === 'Escape') closeRemoteMenu()
      }}
    >
      <button
        type="button"
        role="menuitem"
        disabled={remoteBusy !== null || abortableOperation !== null}
        title={abortableOperation !== null
          ? 'Finish or abort the operation in progress first'
          : `Check out ${remoteMenu.branch.name} as a local branch tracking it`}
        onclick={() => void checkOutRemoteBranch(remoteMenu!.branch)}
      >
        <span class="branch-action-icon" aria-hidden="true">⇩</span>
        <span class="branch-action-label">Check out <strong>{remoteMenu.branch.name}</strong> as a local branch</span>
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={remoteBusy !== null}
        title={`Delete ${remoteMenu.branch.name} on ${remoteName(remoteMenu.branch)}`}
        onclick={() => {
          pendingForgetRemote = null
          pendingDeleteRemote = remoteMenu!.branch
          remoteError = null
          remoteMenu = null
        }}
      >
        <span class="branch-action-icon" aria-hidden="true">☁</span>
        <span class="branch-action-label">Delete <strong>{remoteMenu.branch.name}</strong> on <strong>{remoteName(remoteMenu.branch)}</strong></span>
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={remoteBusy !== null}
        title={`Stop tracking ${remoteMenu.branch.name} locally; the branch stays on ${remoteName(remoteMenu.branch)}`}
        onclick={() => {
          pendingDeleteRemote = null
          pendingForgetRemote = remoteMenu!.branch
          remoteError = null
          remoteMenu = null
        }}
      >
        <span class="branch-action-icon" aria-hidden="true">⊘</span>
        <span class="branch-action-label">Stop tracking <strong>{remoteMenu.branch.name}</strong></span>
      </button>
      {#if remoteError}
        <p class="branch-menu-error" role="alert">{remoteError}</p>
      {/if}
    </div>
  {/if}

  <!-- Deleting on the server is irreversible from here, so it is confirmed
       separately from deleting a local branch and says where it happens. -->
  {#if pendingDeleteRemote}
    <div
      class="modal-backdrop"
      role="presentation"
      onclick={(event) => {
        if (event.target === event.currentTarget && remoteBusy === null) {
          pendingDeleteRemote = null
          remoteError = null
        }
      }}
    >
      <div
        class="settings-modal branch-create-modal branch-delete-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="remote-delete-title"
        aria-describedby="remote-delete-description"
      >
        <header class="branch-create-header">
          <div class="branch-create-heading">
            <span class="branch-create-mark" aria-hidden="true">☁</span>
            <div>
              <span class="branch-create-kicker">DELETE ON REMOTE</span>
              <h2 id="remote-delete-title">Delete {pendingDeleteRemote.name} on {remoteName(pendingDeleteRemote)}?</h2>
              <p id="remote-delete-description">
                This removes the branch from the server for everyone. It cannot be undone
                from Kilt, and anyone with the branch checked out keeps their local copy.
              </p>
            </div>
          </div>
          <button type="button" class="settings-close" aria-label="Close" disabled={remoteBusy !== null} onclick={() => { pendingDeleteRemote = null; remoteError = null }}>×</button>
        </header>
        {#if remoteError}
          <div class="branch-create-body">
            <p class="branch-create-error" role="alert">{remoteError}</p>
          </div>
        {/if}
        <footer class="branch-create-footer">
          <button type="button" class="branch-create-cancel" disabled={remoteBusy !== null} onclick={() => { pendingDeleteRemote = null; remoteError = null }}>
            Cancel
          </button>
          <button
            type="button"
            class="force-push-confirm branch-delete-confirm"
            disabled={remoteBusy !== null}
            onclick={() => void confirmDeleteRemoteBranch()}
          >
            {#if remoteBusy === 'delete'}<span class="branch-create-spinner" aria-hidden="true"></span>{/if}
            {remoteBusy === 'delete' ? 'Deleting…' : 'Delete on remote'}
          </button>
        </footer>
      </div>
    </div>
  {/if}

  <!-- Forgetting a tracking ref is not deleting a branch, and the copy has to
       say so: the branch stays on the server and the ref comes back on the
       next fetch. -->
  {#if pendingForgetRemote}
    <div
      class="modal-backdrop"
      role="presentation"
      onclick={(event) => {
        if (event.target === event.currentTarget && remoteBusy === null) {
          pendingForgetRemote = null
          remoteError = null
        }
      }}
    >
      <div
        class="settings-modal branch-create-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="remote-forget-title"
        aria-describedby="remote-forget-description"
      >
        <header class="branch-create-header">
          <div class="branch-create-heading">
            <span class="branch-create-mark" aria-hidden="true">⊘</span>
            <div>
              <span class="branch-create-kicker">STOP TRACKING</span>
              <h2 id="remote-forget-title">Stop tracking {pendingForgetRemote.name}?</h2>
              <p id="remote-forget-description">
                The branch stays on {remoteName(pendingForgetRemote)}. Only this copy is
                removed, and it will reappear the next time you fetch.
              </p>
            </div>
          </div>
          <button type="button" class="settings-close" aria-label="Close" disabled={remoteBusy !== null} onclick={() => { pendingForgetRemote = null; remoteError = null }}>×</button>
        </header>
        {#if remoteError}
          <div class="branch-create-body">
            <p class="branch-create-error" role="alert">{remoteError}</p>
          </div>
        {/if}
        <footer class="branch-create-footer">
          <button type="button" class="branch-create-cancel" disabled={remoteBusy !== null} onclick={() => { pendingForgetRemote = null; remoteError = null }}>
            Cancel
          </button>
          <button
            type="button"
            class="branch-create-confirm"
            disabled={remoteBusy !== null}
            onclick={() => void confirmForgetRemoteBranch()}
          >
            {#if remoteBusy === 'forget'}<span class="branch-create-spinner" aria-hidden="true"></span>{/if}
            {remoteBusy === 'forget' ? 'Working…' : 'Stop tracking'}
            {#if remoteBusy !== 'forget'}<span aria-hidden="true">→</span>{/if}
          </button>
        </footer>
      </div>
    </div>
  {/if}

  <!-- Confirmation for a destructive action, so `role="alertdialog"`. Rendered
       as its own layer above the menu it came from. -->
  {#if pendingDeleteBranch}
    <div
      class="modal-backdrop"
      role="presentation"
      onclick={(event) => {
        if (event.target === event.currentTarget && !deleteBusy) cancelDeleteBranch()
      }}
    >
      <div
        class="settings-modal branch-create-modal branch-delete-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="branch-delete-title"
        aria-describedby="branch-delete-description"
      >
        <header class="branch-create-header">
          <div class="branch-create-heading">
            <span class="branch-create-mark" aria-hidden="true">🗑</span>
            <div>
              <span class="branch-create-kicker">DELETE BRANCH</span>
              <h2 id="branch-delete-title">Delete {pendingDeleteBranch.name}?</h2>
              <p id="branch-delete-description">
                The local branch is removed from this repository. Commits that are not on
                {repositoryStatus?.branch ?? 'the current branch'} are not recoverable
                through Kilt afterwards.
                {#if pendingDeleteBranch.upstream && !deleteAlsoRemote}
                  {' '}The remote {pendingDeleteBranch.upstream} is left alone unless you opt in below.
                {/if}
              </p>
            </div>
          </div>
          <button type="button" class="settings-close" aria-label="Close" disabled={deleteBusy} onclick={cancelDeleteBranch}>×</button>
        </header>
        <div class="branch-create-body">
          {#if deleteError}
            <p class="branch-create-error" role="alert">{deleteError}</p>
          {/if}
          <label class="branch-delete-force">
            <input
              type="checkbox"
              checked={deleteForce}
              disabled={deleteBusy}
              onchange={(event) => (deleteForce = event.currentTarget.checked)}
            />
            <span>
              Delete even if the branch has commits not on {repositoryStatus?.branch ?? 'the current branch'}
              {' '}(<code>git branch -D</code>)
            </span>
          </label>
          {#if pendingDeleteBranch.upstream}
            <label class="branch-delete-force">
              <input
                type="checkbox"
                checked={deleteAlsoRemote}
                disabled={deleteBusy}
                onchange={(event) => (deleteAlsoRemote = event.currentTarget.checked)}
              />
              <span>
                Also delete <strong>{pendingDeleteBranch.upstream}</strong> on the remote
                {' '}(<code>git push --delete</code>). This cannot be undone from Kilt.
              </span>
            </label>
          {/if}
        </div>
        <footer class="branch-create-footer">
          <button type="button" class="branch-create-cancel" disabled={deleteBusy} onclick={cancelDeleteBranch}>
            Cancel
          </button>
          <button
            type="button"
            class="force-push-confirm branch-delete-confirm"
            disabled={deleteBusy}
            onclick={() => void confirmDeleteBranch()}
          >
            {#if deleteBusy}<span class="branch-create-spinner" aria-hidden="true"></span>{/if}
            {deleteBusy ? 'Deleting…' : `Delete ${pendingDeleteBranch.name}`}
          </button>
        </footer>
      </div>
    </div>
  {/if}

  <!-- Rendered outside the diff: resolving closes the diff (the file leaves
       the unstaged column), so a notice inside it would vanish with the very
       thing the user needs explaining. Shown on whichever tab is open. -->
  {#if resolvedNotice}
    <div class="branch-operation-banner" role="status">
      <span class="branch-operation-icon" aria-hidden="true">✓</span>
      <span class="branch-operation-copy">
        <small>{resolvedNotice}</small>
      </span>
      <button
        type="button"
        class="branch-operation-abort"
        onclick={() => { resolvedNotice = null }}
      >Dismiss</button>
    </div>
  {/if}

  <!-- Scoped to the Branches tab: the Details tab already reports the same
       operation in its status card, and rendering both would show the label
       twice for one fact. -->
  {#if activeTab === 'Branches' && repositoryStatus?.operationInProgress}
    <div class="branch-operation-banner" role="status">
      <span class="branch-operation-icon" aria-hidden="true">!</span>
      <span class="branch-operation-copy">
        <strong>{repositoryStatus.operationInProgress}</strong>
        <small>{repositoryStatus.conflicts.length > 0
          ? `${repositoryStatus.conflicts.length} conflicted file${repositoryStatus.conflicts.length === 1 ? '' : 's'} to resolve`
          : 'All conflicts are resolved — commit to finish, or abandon this operation'}</small>
        {#if completeMergeError}
          <small class="branch-operation-error" role="alert">{completeMergeError}</small>
        {/if}
      </span>
      {#if repositoryStatus.conflicts.length === 0}
        <button
          type="button"
          class="branch-operation-complete"
          disabled={completingMerge || abortBusy}
          onclick={() => void completeOperation()}
        >
          {#if completingMerge}<span class="branch-create-spinner" aria-hidden="true"></span>{/if}
          {completingMerge ? 'Committing…' : 'Commit merge'}
        </button>
      {/if}
      {#if abortableOperation}
        <button
          type="button"
          class="branch-operation-abort"
          disabled={abortBusy}
          onclick={() => void confirmAbort()}
        >
          {#if abortBusy}<span class="branch-create-spinner" aria-hidden="true"></span>{/if}
          {abortBusy ? 'Aborting…' : 'Abandon'}
        </button>
      {/if}
    </div>
    {#if abortError}
      <p class="branch-operation-error" role="alert">{abortError}</p>
    {/if}
  {/if}

  {#if pendingGraphAmend}
    <div class="modal-backdrop switch-confirm-backdrop" role="presentation" onclick={(event) => {
      if (event.target === event.currentTarget) cancelGraphAmend()
    }}>
      <div class="settings-modal branch-create-modal branch-switch-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="graph-amend-title" aria-describedby="graph-amend-description" tabindex="-1">
        <header class="branch-create-header">
          <div class="branch-create-heading">
            <span class="force-push-mark" aria-hidden="true">!</span>
            <div>
              <span class="branch-create-kicker">REWRITE HISTORY</span>
              <h2 id="graph-amend-title">Amend message for {pendingGraphAmend.shortHash}?</h2>
              <p>Changing a commit message rewrites history. Anyone who already pulled this commit will need to reconcile.</p>
            </div>
          </div>
          <button type="button" class="settings-close" aria-label="Close amend confirmation" disabled={graphActionBusy} onclick={cancelGraphAmend}>×</button>
        </header>
        <form class="branch-create-form" onsubmit={(event) => { event.preventDefault(); void confirmGraphAmend() }}>
          <div class="branch-switch-confirm-body graph-amend-body">
            <div class="force-push-warning">
              <span class="force-push-warning-icon" aria-hidden="true">✎</span>
              <span id="graph-amend-description">If this commit was pushed, updating the remote requires a force-push.</span>
            </div>
            <div class="branch-create-name-field">
              <label for="graph-amend-message">Commit message</label>
              <textarea
                id="graph-amend-message"
                class="graph-amend-message"
                bind:value={amendMessageDraft}
                rows="5"
                required
                disabled={graphActionBusy}
                spellcheck="true"
              ></textarea>
            </div>
            {#if graphActionError}
              <div class="branch-create-error" role="alert">
                <span aria-hidden="true">!</span>
                <span><strong>Couldn’t amend message</strong><small>{graphActionError}</small></span>
              </div>
            {/if}
          </div>
          <footer class="branch-create-footer">
            <button type="button" class="branch-create-cancel" disabled={graphActionBusy} onclick={cancelGraphAmend}>Cancel</button>
            <button type="submit" class="force-push-confirm" disabled={graphActionBusy || !amendMessageDraft.trim()}>
              {#if graphActionBusy}<span class="branch-create-spinner" aria-hidden="true"></span>{/if}
              {graphActionBusy ? 'Amending…' : 'Amend message'}
            </button>
          </footer>
        </form>
      </div>
    </div>
  {/if}

  {#if pendingGraphReset}
    <div class="modal-backdrop switch-confirm-backdrop" role="presentation" onclick={(event) => {
      if (event.target === event.currentTarget && !graphActionBusy) {
        pendingGraphReset = null
        graphActionError = null
      }
    }}>
      <div class="settings-modal branch-create-modal branch-switch-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="graph-reset-title" aria-describedby="graph-reset-description" tabindex="-1">
        <header class="branch-create-header">
          <div class="branch-create-heading">
            <span class="force-push-mark" aria-hidden="true">!</span>
            <div>
              <span class="branch-create-kicker">MOVE BRANCH POINTER</span>
              <h2 id="graph-reset-title">Reset {repositoryStatus?.branch} to {pendingGraphReset.shortHash}?</h2>
              <p>This moves the current branch to the selected commit. Working-tree files are kept; commits after this point will no longer be on this branch.</p>
            </div>
          </div>
          <button type="button" class="settings-close" aria-label="Close reset confirmation" disabled={graphActionBusy} onclick={() => { pendingGraphReset = null; graphActionError = null }}>×</button>
        </header>
        <div class="branch-switch-confirm-body">
          <p id="graph-reset-description">This uses a mixed reset: changes from later commits remain unstaged in the working tree.</p>
          {#if graphActionError}<p class="branch-create-error" role="alert">{graphActionError}</p>{/if}
        </div>
        <footer class="branch-create-footer">
          <button type="button" class="branch-create-cancel" disabled={graphActionBusy} onclick={() => { pendingGraphReset = null; graphActionError = null }}>Cancel</button>
          <button type="button" class="force-push-confirm" disabled={graphActionBusy} onclick={() => void confirmGraphReset()}>
            {graphActionBusy ? 'Resetting…' : 'Reset branch'}
          </button>
        </footer>
      </div>
    </div>
  {/if}

  {#if pendingMerge}
    <div class="modal-backdrop switch-confirm-backdrop" role="presentation" onclick={(event) => {
      if (event.target === event.currentTarget) cancelMerge()
    }}>
      <div class="settings-modal branch-create-modal branch-switch-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="branch-merge-confirm-title" aria-describedby="branch-merge-confirm-description" tabindex="-1">
        <header class="branch-create-header">
          <div class="branch-create-heading">
            <span class="branch-create-mark" aria-hidden="true">⑂</span>
            <div>
              <span class="branch-create-kicker">MERGE BRANCH</span>
              <h2 id="branch-merge-confirm-title">Merge into {pendingMerge.current}?</h2>
              <p>{pendingMerge.branch.name} will be integrated into the checked-out branch {pendingMerge.current}.</p>
            </div>
          </div>
          <button type="button" class="settings-close" aria-label="Close merge confirmation" disabled={mergeBusy} onclick={cancelMerge}>×</button>
        </header>
        <div class="branch-switch-confirm-body">
          {#if mergeError}
            <div class="branch-create-error" role="alert">
              <span aria-hidden="true">!</span>
              <span><strong>Couldn’t merge {pendingMerge.branch.name}</strong><small>{mergeError}</small></span>
            </div>
            <p id="branch-merge-confirm-description">The merge did not complete. If it stopped on a conflict, resolve the files or use Abandon to return to the previous state.</p>
          {:else}
            <div class="branch-switch-target">
              <span class="branch-type" aria-hidden="true">⑂</span>
              <strong>{pendingMerge.branch.name}</strong>
              <span class="branch-switch-target-tag">INTO {pendingMerge.current}</span>
            </div>
            <p id="branch-merge-confirm-description">
              {#if mergeCountsLoading}
                Comparing branches…
              {:else if pendingMerge.counts}
                {pendingMerge.counts.ahead === 0
                  ? `${pendingMerge.current} already contains this branch. Merging changes nothing.`
                  : pendingMerge.counts.isFastForward
                    ? `${pendingMerge.counts.ahead} commit${pendingMerge.counts.ahead === 1 ? '' : 's'} will be fast-forwarded. No merge commit is created.`
                    : `Brings ${pendingMerge.counts.ahead} commit${pendingMerge.counts.ahead === 1 ? '' : 's'} from ${pendingMerge.branch.name} and keeps ${pendingMerge.counts.behind} commit${pendingMerge.counts.behind === 1 ? '' : 's'} only on ${pendingMerge.current}, creating a merge commit.`}
              {:else}
                Commit counts could not be read for this branch.
              {/if}
            </p>
          {/if}
        </div>
        <footer class="branch-create-footer">
          <button type="button" class="branch-create-cancel" disabled={mergeBusy} onclick={cancelMerge}>Back</button>
          <button type="button" class="branch-create-confirm" disabled={mergeBusy} onclick={() => void confirmMerge()}>
            {#if mergeBusy}<span class="branch-create-spinner" aria-hidden="true"></span>{/if}
            {mergeBusy ? 'Merging…' : 'Merge branch'}
            {#if !mergeBusy}<span aria-hidden="true">→</span>{/if}
          </button>
        </footer>
      </div>
    </div>
  {/if}

  {#if pendingStashAction}
    <div class="modal-backdrop stash-confirm-backdrop" role="presentation" onclick={(event) => {
      if (event.target === event.currentTarget) cancelStashAction()
    }}>
      <div
        class="settings-modal branch-create-modal{pendingStashAction.mode === 'drop' ? ' force-push-modal' : ''} stash-confirm-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="stash-confirm-title"
        aria-describedby="stash-confirm-description"
        tabindex="-1"
      >
        <header class="branch-create-header">
          <div class="branch-create-heading">
            <span class={pendingStashAction.mode === 'drop' ? 'force-push-mark' : 'branch-create-mark'} aria-hidden="true">{#if pendingStashAction.mode === 'drop'}<TrashIcon size={22} />{:else}↩{/if}</span>
            <div>
              <span class="branch-create-kicker">{pendingStashAction.mode === 'drop' ? 'DESTRUCTIVE ACTION' : 'RESTORE STASH'}</span>
              <h2 id="stash-confirm-title">{pendingStashAction.mode === 'drop' ? 'Delete this stash?' : 'Restore this stash?'}</h2>
              <p>
                {pendingStashAction.mode === 'drop'
                  ? `Stash ${pendingStashAction.stash.ref} will be removed permanently.`
                  : `Stash ${pendingStashAction.stash.ref} will be applied to your working tree.`}
              </p>
            </div>
          </div>
          <button type="button" class="settings-close" aria-label="Close stash confirmation" disabled={stashActionBusy} onclick={cancelStashAction}>×</button>
        </header>
        <div class="force-push-body">
          {#if stashActionError}
            <div class="branch-create-error" role="alert">
              <span aria-hidden="true">!</span>
              <span><strong>{pendingStashAction.mode === 'drop' ? 'Couldn’t delete stash' : 'Couldn’t restore stash'}</strong><small>{stashActionError}</small></span>
            </div>
          {:else}
            <div class={pendingStashAction.mode === 'drop' ? 'force-push-warning' : 'branch-switch-target'}>
              <span class={pendingStashAction.mode === 'drop' ? 'force-push-warning-icon' : 'branch-type'} aria-hidden="true">{pendingStashAction.mode === 'drop' ? '!' : '⌸'}</span>
              <span id="stash-confirm-description">
                {#if pendingStashAction.mode === 'drop'}
                  This cannot be undone, and the stashed changes will be lost.
                {:else if repositoryStatus && new Set([...repositoryStatus.staged, ...repositoryStatus.unstaged, ...repositoryStatus.untracked].map((change) => change.path)).size > 0}
                  {new Set([...repositoryStatus.staged, ...repositoryStatus.unstaged, ...repositoryStatus.untracked].map((change) => change.path)).size} uncommitted change(s) are present; Git may refuse to apply or merge them.
                {:else}
                  Your working tree will be updated with the contents of this stash.
                {/if}
              </span>
            </div>
            {#if pendingStashAction.stash.message}
              <p class="stash-confirm-message">{pendingStashAction.stash.message}</p>
            {/if}
          {/if}
        </div>
        <footer class="branch-create-footer">
          <button type="button" class="branch-create-cancel" disabled={stashActionBusy} onclick={cancelStashAction}>Cancel</button>
          <button
            type="button"
            class={pendingStashAction.mode === 'drop' ? 'force-push-confirm' : 'branch-create-confirm'}
            disabled={stashActionBusy}
            onclick={() => void confirmStashAction()}
          >
            {#if stashActionBusy}<span class="branch-create-spinner" aria-hidden="true"></span>{/if}
            {stashActionBusy ? 'Working…' : pendingStashAction.mode === 'drop' ? 'Delete stash' : 'Restore stash'}
            {#if !stashActionBusy}<span aria-hidden="true">→</span>{/if}
          </button>
        </footer>
      </div>
    </div>
  {/if}
</aside>
