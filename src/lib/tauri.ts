import { invoke } from '@tauri-apps/api/core'

export type GitResult = {
  command_id: string
  command: string
  executable: string
  stdout: string
  stderr: string
  exit_code: number | null
  success: boolean
  cancelled: boolean
  started_at_ms: number
  duration_ms: number
}

export type KiltErrorPayload = {
  kind: string
  message: string
}

export type GitCommandEventPayload = {
  command_id: string
  stage: 'started' | 'completed' | 'failed' | 'cancelled'
  executable: string
  command: string
  repository_path: string
  started_at_ms: number
  duration_ms: number
  exit_code: number | null
  stdout: string
  stderr: string
  error: KiltErrorPayload | null
}

/**
 * Executes an allowlisted Git command in the native layer.
 *
 * Prefer typed commands. This generic path rejects `config`, fetch/push/pull,
 * leading global options (`-c`, `--git-dir`, …), and any subcommand outside
 * the Rust allowlist.
 *
 * `acceptedExitCodes` lists non-zero exit codes that still count as success.
 * `git diff --no-index` reports "differences found" as exit code 1, so
 * untracked-file diffs must opt into accepting it or the native layer
 * rejects and the new-file patch is lost.
 */
export function executeGit(
  repositoryPath: string,
  args: string[],
  commandId: string,
  acceptedExitCodes: number[] = [],
) {
  return invoke<GitResult>('execute_git', {
    repositoryPath,
    args,
    commandId,
    acceptedExitCodes,
  })
}

export function cancelGit(commandId: string) {
  return invoke<boolean>('cancel_git', { commandId })
}

/** Opens a repository-relative file with the operating system's default app. */
export function openFileWithDefaultApp(repositoryPath: string, filePath: string) {
  return invoke<void>('open_file_with_default_app', { repositoryPath, filePath })
}

/** Reveals a repository-relative file in Finder (macOS only). */
export function showInFinder(repositoryPath: string, filePath: string) {
  return invoke<void>('show_in_finder', { repositoryPath, filePath })
}

export function gitSwitch(
  repositoryPath: string,
  branch: string,
  commandId: string,
  track = false,
) {
  return invoke<GitResult>('git_switch', { repositoryPath, branch, commandId, track })
}

export function gitCheckout(
  repositoryPath: string,
  target: string,
  create: string | null,
  commandId: string,
) {
  return invoke<GitResult>('git_checkout', { repositoryPath, target, create, commandId })
}

export function gitBranchCreate(
  repositoryPath: string,
  name: string,
  startPoint: string | null,
  commandId: string,
) {
  return invoke<GitResult>('git_branch_create', { repositoryPath, name, startPoint, commandId })
}

export function gitFetch(repositoryPath: string, remote: string | null, commandId: string) {
  return invoke<GitResult>('git_fetch', { repositoryPath, remote, commandId })
}

export function gitPull(
  repositoryPath: string,
  remote: string | null,
  branch: string | null,
  commandId: string,
  rebase = false,
) {
  return invoke<GitResult>('git_pull', { repositoryPath, remote, branch, commandId, rebase })
}

export function gitPush(
  repositoryPath: string,
  remote: string,
  branch: string,
  setUpstream: boolean,
  force: boolean,
  commandId: string,
) {
  return invoke<GitResult>('git_push', { repositoryPath, remote, branch, setUpstream, force, commandId })
}

/**
 * Merges `branch` into the checked-out branch.
 *
 * `noFf` forces a merge commit even when a fast-forward would do. A merge that
 * stops on a conflict rejects with `git_failed` and leaves `MERGE_HEAD` behind,
 * which is expected rather than exceptional.
 */
export function gitMerge(
  repositoryPath: string,
  branch: string,
  noFf: boolean,
  commandId: string,
) {
  return invoke<GitResult>('git_merge', { repositoryPath, branch, noFf, commandId })
}

/**
 * Replays `branch` onto `onto`.
 *
 * During a rebase ours/theirs are inverted relative to a merge: "theirs" is
 * the commit being replayed. Any resolution UI must distinguish the two.
 */
export function gitRebase(
  repositoryPath: string,
  branch: string,
  onto: string,
  commandId: string,
) {
  return invoke<GitResult>('git_rebase', { repositoryPath, branch, onto, commandId })
}

/** Rewrites the message of a commit on the current branch (history rewrite). */
export function gitAmendCommitMessage(
  repositoryPath: string,
  commitHash: string,
  message: string,
  commandId: string,
) {
  return invoke<GitResult>('git_amend_commit_message', {
    repositoryPath,
    commitHash,
    message,
    commandId,
  })
}

/** Abandons an in-progress merge and restores the pre-merge state. */
export function gitMergeAbort(repositoryPath: string, commandId: string) {
  return invoke<GitResult>('git_merge_abort', { repositoryPath, commandId })
}

/**
 * Deletes a local branch.
 *
 * `force` selects `-D` over `-d`. The difference is not cosmetic: `-d` refuses
 * a branch whose commits are not reachable from HEAD or an upstream, which is
 * the guard against an unreviewed delete discarding work. Deleting the
 * checked-out branch fails either way.
 */
export function gitBranchDelete(
  repositoryPath: string,
  branch: string,
  force: boolean,
  commandId: string,
) {
  return invoke<GitResult>('git_branch_delete', { repositoryPath, branch, force, commandId })
}

/**
 * Deletes a branch **on the remote**.
 *
 * A different act from `gitBranchDelete`: that removes a local branch, this
 * removes the server's and cannot be undone from here. Remote and branch are
 * separate arguments so neither can be filled from an unvalidated combined
 * string.
 */
export function gitBranchDeleteRemote(
  repositoryPath: string,
  remote: string,
  branch: string,
  commandId: string,
) {
  return invoke<GitResult>('git_branch_delete_remote', { repositoryPath, remote, branch, commandId })
}

/** Removes the local link between a branch and its upstream, keeping both. */
export function gitBranchUntrack(repositoryPath: string, branch: string, commandId: string) {
  return invoke<GitResult>('git_branch_untrack', { repositoryPath, branch, commandId })
}

/**
 * Forgets a remote-tracking ref.
 *
 * Deletes only the local cache entry. The branch on the server is untouched
 * and the ref returns on the next fetch -- which is why this is a distinct
 * command from the remote delete above.
 */
export function gitBranchForget(repositoryPath: string, branch: string, commandId: string) {
  return invoke<GitResult>('git_branch_forget', { repositoryPath, branch, commandId })
}

/**
 * Abandons an in-progress rebase, cherry-pick, or revert.
 *
 * Each operation needs its own `--abort`, so the name is validated in Rust
 * rather than trusted from the renderer.
 */
export function gitOperationAbort(
  repositoryPath: string,
  operation: 'rebase' | 'cherry-pick' | 'revert',
  commandId: string,
) {
  return invoke<GitResult>('git_operation_abort', { repositoryPath, operation, commandId })
}

/**
 * Counts commits between HEAD and `branch`.
 *
 * Separate from `Branch.ahead`/`Branch.behind`, which are remote-tracking
 * values and describe distance from the upstream, not from the merge target.
 */
export function gitAheadBehind(repositoryPath: string, branch: string, commandId: string) {
  return invoke<AheadBehindDto>('git_ahead_behind', { repositoryPath, branch, commandId })
}

export type UiState = {
  left_sidebar_width: number | null
  left_sidebar_collapsed: boolean | null
  right_sidebar_width: number | null
  right_sidebar_collapsed: boolean | null
  console_height: number | null
  console_visible: boolean
  console_hidden: boolean
  auto_hide_console: boolean
  left_sidebar_tab: string | null
  right_sidebar_tab: string | null
  diff_style: string | null
  diff_context_lines: number | null
  ui_scale_percent: number | null
  changes_split_ratio_percent: number | null
  conflict_style: string | null
  graph_ratio_percent: number | null
  collapsed_group_ids: string[] | null
}

export type WorkspaceState = {
  repositories: {
    path: string
    display_name: string
    group_id: string | null
    host_provider?: string | null
    host_name?: string | null
    host_owner_repo?: string | null
  }[]
  groups: { id: string; name: string }[]
  open_tabs: string[]
  active_tab: string | null
  ui: UiState
}

export function loadWorkspace() {
  return invoke<WorkspaceState>('load_workspace')
}

export function saveWorkspace(state: WorkspaceState) {
  return invoke<void>('save_workspace', { state })
}

let workspaceWriteQueue: Promise<void> = Promise.resolve()

/** Serialize workspace read-modify-write transactions across UI and repository services. */
export function serializeWorkspaceWrite<T>(write: () => Promise<T>): Promise<T> {
  const operation = workspaceWriteQueue.then(write, write)
  workspaceWriteQueue = operation.then(() => undefined, () => undefined)
  return operation
}

/* ------------------------------------------------------------------ */
/* Phase 5 — repository management                                      */
/* ------------------------------------------------------------------ */

export type PickedFolder = {
  path: string
  is_git_repository: boolean
  suggested_name: string
}

export type RepositoryValidation = {
  path: string
  is_valid: boolean
}

export type GitExecutableState = {
  available: boolean
  path: string | null
  error: string | null
}

export function pickRepositoryFolder(title?: string) {
  return invoke<PickedFolder | null>('pick_repository_folder', { title: title ?? null })
}

export function validateRepository(path: string) {
  return invoke<RepositoryValidation>('validate_repository', { path })
}

export function gitExecutableState() {
  return invoke<GitExecutableState>('git_executable_state')
}

/* ------------------------------------------------------------------ */
/* Phase 7 — host providers                                             */
/* ------------------------------------------------------------------ */

export type HostCapabilities = {
  id: 'github' | 'gitlab' | 'bitbucket' | 'unknown'
  supports_fetch: boolean
  supports_push: boolean
  supports_pull_requests: boolean
  supports_issues: boolean
}

export type HostInfo = {
  provider: 'github' | 'gitlab' | 'bitbucket' | 'unknown'
  host: string
  owner_repo: string | null
  url: string
  capabilities: HostCapabilities
}

/** Resolves host-provider metadata for a remote URL (no network, no auth). */
export function gitRemoteInfo(url: string) {
  return invoke<HostInfo>('git_remote_info', { url })
}

/* ------------------------------------------------------------------ */
/* Phase 4 — typed Git queries (status / history / branches)            */
/* ------------------------------------------------------------------ */

/** How the two sides of a merge disagree, from the porcelain v2 `<XY>` pair. */
export type ConflictType =
  | 'both_modified'
  | 'both_added'
  | 'deleted_by_them'
  | 'deleted_by_us'
  | 'added_by_us'
  | 'added_by_them'
  | 'both_deleted'
  | 'unmerged'

export type FileChangeDto = {
  kind: string
  path: string
  original_path: string | null
  staged: boolean
  conflict: ConflictType | null
}

export type GitStatusDto = {
  branch: string | null
  upstream: string | null
  ahead: number
  behind: number
  staged: FileChangeDto[]
  unstaged: FileChangeDto[]
  untracked: FileChangeDto[]
  /** Unmerged paths, listed once each rather than in both staged and unstaged. */
  conflicts: FileChangeDto[]
  operation_in_progress: string | null
}

/** How HEAD and another ref relate, independent of remote-tracking state. */
export type AheadBehindRelation = 'ancestor' | 'descendant' | 'diverged'

export type AheadBehindDto = {
  ahead: number
  behind: number
  relation: AheadBehindRelation
  is_fast_forward: boolean
}

export type CommitDto = {
  hash: string
  short_hash: string
  parents: string[]
  tags: string[]
  subject: string
  body: string | null
  author_name: string
  author_email: string
  committed_at: string
  refs: string[]
}

export type BranchDto = {
  name: string
  full_ref: string
  branch_type: string
  head: string
  is_current: boolean
  upstream: string | null
  ahead: number
  behind: number
}

/**
 * How confidently a base branch was identified. `ancestor` means the base's
 * tip is contained in the current branch's history; `defaultBranch` means the
 * repository's default branch was used as a fallback.
 */
export type BaseBranchConfidence = 'ancestor' | 'defaultBranch'

export type BaseBranchDto = {
  name: string
  ref_name: string
  confidence: BaseBranchConfidence
}

/** Runs `git status --porcelain=v2 --branch` and returns parsed status. */
export function gitStatus(repositoryPath: string, commandId: string) {
  return invoke<GitStatusDto>('git_status', { repositoryPath, commandId })
}

/** Runs delimiter-safe `git log` and returns parsed commits. */
export function gitHistory(repositoryPath: string, commandId: string, limit?: number) {
  return invoke<CommitDto[]>('git_history', {
    repositoryPath,
    commandId,
    limit: limit ?? null,
  })
}

/** Runs the bounded all-refs history used by the repository graph. */
export function gitGraph(repositoryPath: string, commandId: string, limit?: number) {
  return invoke<CommitDto[]>('git_graph', {
    repositoryPath,
    commandId,
    limit: limit ?? null,
  })
}

/** Runs `git log --follow` for a repository-relative file path. */
export function gitFileHistory(repositoryPath: string, filePath: string, commandId: string, limit?: number) {
  return invoke<CommitDto[]>('git_file_history', {
    repositoryPath,
    filePath,
    commandId,
    limit: limit ?? null,
  })
}

/** Runs `git for-each-ref` over local and remote heads and returns branches. */
export function gitBranches(repositoryPath: string, commandId: string) {
  return invoke<BranchDto[]>('git_branches', { repositoryPath, commandId })
}

/**
 * Runs `git apply` with the patch piped on stdin.
 *
 * The patch is sent out of band rather than as an argument, so patch content
 * never reaches the filesystem and cannot be exposed by a process listing.
 * `cached` applies to the index rather than the working tree, which is how a
 * synthesized patch stages a change.
 */
export function gitApply(
  repositoryPath: string,
  patch: string,
  cached: boolean,
  reverse: boolean,
  commandId: string,
) {
  return invoke<GitResult>('git_apply', { repositoryPath, patch, cached, reverse, commandId })
}

/**
 * Resolves a conflicted path and stages the result.
 *
 * `action` is `ours`/`theirs` (take one side), `both` (keep both, requiring
 * `resolvedContent`), or `keep` (stage the file's current content, for a
 * resolution made by hand). The native layer always follows the content step
 * with `git add`; skipping that would leave the path unmerged.
 */
export function gitResolveConflict(
  repositoryPath: string,
  filePath: string,
  action: 'ours' | 'theirs' | 'both' | 'keep',
  resolvedContent: string | null,
  commandId: string,
) {
  return invoke<GitResult>('git_resolve_conflict', {
    repositoryPath,
    filePath,
    action,
    resolvedContent,
    commandId,
  })
}

/** The three index stages of an unmerged path. Each is `null` when the stage
 * does not exist (an add/add conflict has no base). */
export type ThreeWayDto = {
  base: string | null
  ours: string | null
  theirs: string | null
}

/**
 * Reads the base/ours/theirs contents of an unmerged path.
 *
 * Read-only: each stage is a blob already in the object database. Note that
 * during a rebase `ours` is the branch being rebased onto and `theirs` is the
 * commit being replayed — the reverse of a merge.
 */
export function gitThreeWay(repositoryPath: string, filePath: string, commandId: string) {
  return invoke<ThreeWayDto>('git_three_way', { repositoryPath, filePath, commandId })
}

/** One side of an image Diff preview. */
export type FileImageSideDto = {
  base64: string
  mime: string
}

/** Old/new image sides for the Diff panel (#4). */
export type FileImageSidesDto = {
  old: FileImageSideDto | null
  new: FileImageSideDto | null
  old_truncated: boolean
  new_truncated: boolean
}

export type ImageDiffModeDto =
  | { kind: 'commit'; commitHash: string }
  | { kind: 'workingTree'; staged: boolean; untracked: boolean }

/**
 * Reads old/new image bytes for a Diff-panel previewable path.
 *
 * Binary-safe: returns base64, never UTF-8-lossy stdout. A missing side is
 * `null` (add/delete); oversized sides set `truncated` and omit the payload.
 */
export function gitFileImageSides(
  repositoryPath: string,
  filePath: string,
  mode: ImageDiffModeDto,
  commandId: string,
) {
  return invoke<FileImageSidesDto>('git_file_image_sides', {
    repositoryPath,
    filePath,
    mode,
    commandId,
  })
}

/**
 * Resolves which branch the current branch was branched off from.
 * Resolves to `null` when no base can be determined (a root branch, a
 * detached HEAD, or an empty repository).
 */
export function gitBaseBranch(repositoryPath: string, commandId: string) {
  return invoke<BaseBranchDto | null>('git_base_branch', { repositoryPath, commandId })
}
