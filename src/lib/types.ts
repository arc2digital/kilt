/**
 * Shared frontend contracts for the desktop shell.
 *
 * Phase 3 domain contracts. Shapes mirror the Rust layer (`GitResult`,
 * `WorkspaceStore`) so serialization stays lossless across the Tauri IPC
 * boundary. All inputs the Rust layer receives are treated as untrusted,
 * so branch names, paths, and remote URLs are opaque strings here.
 *
 * The original mock-era `Repository`/`Commit` shapes are kept for the
 * current presentation components and are absorbed by
 * `RepositorySummary`/`CommitSummary` below.
 */

/* ------------------------------------------------------------------ */
/* Repository and RepositoryGroup contracts                            */
/* ------------------------------------------------------------------ */

/** Stable identifier for a repository in the workspace. */
export type RepositoryId = string

/** Stable identifier for a repository group. */
export type GroupId = string

/** A registered local Git repository. Mirrors the WorkspaceStore record. */
export type Repository = {
  /** Stable id (UUID or path hash); persists across restarts. */
  id: RepositoryId
  /** Absolute filesystem path to the repository worktree. */
  path: string
  /** Display name; defaults to the directory name, user-renameable. */
  name: string
  /** Owning group, or `null` when the repository is ungrouped. */
  group: GroupId | null
  /** Host metadata for the repository's remote, when detected. Contains no
   * authentication material; URLs are redacted before persisting. */
  host: HostMetadata | null
}

/** Display-only host metadata persisted with a repository (no credentials). */
export type HostMetadata = {
  provider: HostProviderId
  host: string
  ownerRepo: string | null
  /** Redacted remote URL. */
  remoteUrl: string
}

/** A named group of repositories in the left sidebar. */
export type RepositoryGroup = {
  id: GroupId
  name: string
}

/** Lightweight summary the sidebar can render without Git calls. */
export type RepositorySummary = {
  repository: Repository
  /** Current checked-out branch, if resolved. */
  branch: string | null
  /** Short human status, e.g. `Clean` or `2 changes`. */
  status: string
}

/* ------------------------------------------------------------------ */
/* Branch and Commit contracts                                         */
/* ------------------------------------------------------------------ */

export type BranchType = 'local' | 'remote' | 'detached' | 'tag'

export type Branch = {
  name: string
  /** Full ref form, e.g. `refs/heads/main` or `refs/remotes/origin/main`. */
  ref: string
  type: BranchType
  /** Short commit hash this branch points at. */
  head: string
  /** Whether this branch is currently checked out. */
  isCurrent: boolean
  /** Upstream branch name, if set. */
  upstream: string | null
  /** Commits ahead of upstream. */
  ahead: number
  /** Commits behind upstream. */
  behind: number
}

/**
 * The branch the current branch was branched off from.
 *
 * `confidence` records how the answer was derived: `ancestor` means the base's
 * tip is contained in the current branch's history, while `defaultBranch`
 * means the repository's default branch was used because the base has already
 * moved on and is no longer an ancestor.
 */
export type BaseBranch = {
  /** Display name, e.g. `main`. */
  name: string
  /** Full ref form, e.g. `refs/heads/main`. */
  ref: string
  confidence: 'ancestor' | 'defaultBranch'
}

export type Commit = {
  /** Full 40-character SHA-1 hash. */
  hash: string
  /** Abbreviated hash for display. */
  shortHash: string
  /** Full hashes of the commit's parents, in Git order. */
  parents: string[]
  /** Tag names pointing at this commit, e.g. `v1.0.0`. */
  tags: string[]
  subject: string
  body: string | null
  authorName: string
  authorEmail: string
  /**
   * ISO 8601 committer timestamp.
   *
   * This is the public clock (what GitHub shows after a rewrite), not the
   * preserved author date.
   */
  committedAt: string
  /** Short refs this commit belongs to (branch/tag names). */
  refs: string[]
}

/** Display-friendly commit derived from a `Commit`. */
export type CommitSummary = {
  subject: string
  /** Rendered relative time, e.g. `you · Sep 18`. */
  when: string
  /** Abbreviated hash. */
  hash: string
}

/* ------------------------------------------------------------------ */
/* GitStatus and GitOperation contracts                                */
/* ------------------------------------------------------------------ */

export type FileChangeKind = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'typechange' | 'untracked' | 'conflicted'

/** How a conflicted path is resolved. See `resolveConflict`. */
export type ConflictAction = 'ours' | 'theirs' | 'both' | 'keep'

/**
 * How conflicts are presented in the Diff tab.
 *
 * `inline` renders the conflict regions inside the existing visual diff.
 * `three-way` shows base/ours/theirs side by side. Which side is which
 * depends on the operation in progress — during a rebase they are swapped.
 */
export type ConflictStyle = 'inline' | 'three-way'

/**
 * The three index stages of an unmerged path, as file contents.
 *
 * A `null` stage means it does not exist — an add/add conflict has no ancestor.
 *
 * **During a rebase the sides are swapped**: `ours` is the branch being rebased
 * onto and `theirs` is the commit being replayed. Labels must therefore come
 * from the operation in progress, never from the field names alone.
 */
export type ThreeWay = {
  base: string | null
  ours: string | null
  theirs: string | null
}

/** One side of an image Diff preview (#4). */
export type FileImageSide = {
  base64: string
  mime: string
}

/** Old/new image sides returned by `git_file_image_sides`. */
export type FileImageSides = {
  old: FileImageSide | null
  new: FileImageSide | null
  /** True when the old side exceeded the capture budget and was omitted. */
  oldTruncated: boolean
  /** True when the new side exceeded the capture budget and was omitted. */
  newTruncated: boolean
}

/** How to resolve image Diff blobs for a selected path. */
export type ImageDiffMode =
  | { kind: 'commit'; commitHash: string }
  | { kind: 'workingTree'; staged: boolean; untracked: boolean }

/**
 * How the two sides of a merge disagree on an unmerged path, parsed from the
 * porcelain v2 `<XY>` pair (`UU`, `AA`, `DU`, …). `unmerged` is the fallback
 * for a pair this version of Kilt does not recognise.
 */
export type ConflictType =
  | 'both_modified'
  | 'both_added'
  | 'deleted_by_them'
  | 'deleted_by_us'
  | 'added_by_us'
  | 'added_by_them'
  | 'both_deleted'
  | 'unmerged'

export type FileChange = {
  kind: FileChangeKind
  path: string
  /** Original path for renames/copies. */
  originalPath: string | null
  /** `true` when the change is in the index (staged). */
  staged: boolean
  /**
   * The three-way merge state for a conflicted path.
   *
   * Optional because it is `null` for every ordinary staged/unstaged/untracked
   * entry, where it carries no information — making it required would force
   * every status fixture and every producer to spell out an absence.
   */
  conflict?: ConflictType | null
}

export type GitStatus = {
  repositoryId: RepositoryId
  /** Current branch name, or `null` when detached. */
  branch: string | null
  upstream: string | null
  ahead: number
  behind: number
  staged: FileChange[]
  unstaged: FileChange[]
  untracked: FileChange[]
  /**
   * Unmerged paths, each listed exactly once.
   *
   * A conflicted file is deliberately absent from `staged` and `unstaged`: it
   * occupies every index stage at once, so listing it in both reported the same
   * path twice and hid the conflict behind an ordinary `modified` label.
   */
  conflicts: FileChange[]
  /**
   * Human-readable label for a paused merge/rebase/cherry-pick/revert, e.g.
   * `Merge in progress`, or `null` when none is in progress.
   *
   * Populated from the Git state files in the worktree's git directory,
   * because porcelain v2 status output carries no in-progress header. Without
   * it a conflicted merge could not be described or escaped from the UI.
   */
  operationInProgress: string | null
}

/**
 * The operation an `operationInProgress` label refers to, used to pick the
 * matching `--abort` command. `null` when no operation is in progress.
 *
 * `operationInProgress` is a label rather than this union so the Rust DTO can
 * stay a plain string; the mapping below is the single place the two meet.
 */
export type AbortableOperation = 'merge' | 'rebase' | 'cherry-pick' | 'revert'

/**
 * Derives the abortable operation from an `operationInProgress` label.
 *
 * Returns `null` when the label is absent or unrecognised, so an unknown or
 * future label degrades to "no abort available" instead of dispatching the
 * wrong command — the wrong `--abort` fails and would leave the repository
 * stranded.
 */
export function abortableOperationFor(label: string | null): AbortableOperation | null {
  switch (label) {
    case 'Merge in progress':
      return 'merge'
    case 'Rebase in progress':
    case 'Interactive rebase in progress':
      return 'rebase'
    case 'Cherry-pick in progress':
      return 'cherry-pick'
    case 'Revert in progress':
      return 'revert'
    default:
      return null
  }
}

/**
 * How HEAD and another ref relate, independent of remote-tracking state.
 *
 * `ancestor` means the ref is already contained in HEAD; `descendant` means
 * HEAD is contained in the ref, so integrating it fast-forwards; `diverged`
 * means both moved and a real merge commit is required.
 */
export type AheadBehindRelation = 'ancestor' | 'descendant' | 'diverged'

/**
 * Commit counts between HEAD and a merge target.
 *
 * Distinct from `GitStatus.ahead`/`behind`, which are remote-tracking values
 * and must not be reused for merge comparisons.
 */
export type AheadBehind = {
  /** Commits on the target that HEAD does not have. */
  ahead: number
  /** Commits on HEAD that the target does not have. */
  behind: number
  relation: AheadBehindRelation
  /** `true` when integrating the target would fast-forward. */
  isFastForward: boolean
}

/** A single entry in `git stash list`. */
export type Stash = {
  /** Full object id of the stash commit. */
  hash: string
  /** Selector accepted by `git stash apply/pop/drop`, e.g. `stash@{1}`. */
  ref: string
  /** Stash message as recorded by `git stash push -m`. */
  message: string
  /** Branch the stash was created from, parsed from the default message. */
  branch: string | null
  /** ISO 8601 creation time of the stash commit. */
  createdAt: string
}

/** Supported top-level Git operations in the MVP. */
export type GitOperation =
  | 'status'
  | 'history'
  | 'graph'
  | 'branch-list'
  | 'branch-base'
  | 'branch-create'
  | 'branch-delete'
  | 'branch-delete-remote'
  | 'branch-untrack'
  | 'branch-forget'
  | 'content-search'
  | 'file-history'
  | 'switch'
  | 'checkout'
  | 'revert'
  | 'reset'
  | 'fetch'
  | 'pull'
  | 'push'
  | 'merge'
  | 'rebase'
  | 'apply'
  | 'stage-hunk'
  | 'unstage-hunk'
  | 'resolve-conflict'
  | 'three-way'
  | 'image-diff'
  | 'merge-abort'
  | 'rebase-abort'
  | 'cherry-pick-abort'
  | 'revert-abort'
  | 'ahead-behind'
  | 'stage'
  | 'unstage'
  | 'restore'
  | 'commit'
  | 'commit-amend-message'
  | 'stash-list'
  | 'stash-push'
  | 'stash-apply'
  | 'stash-drop'

export type GitOperationState = 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled'

/* ------------------------------------------------------------------ */
/* Command record and output-event contracts                           */
/* ------------------------------------------------------------------ */

export type GitCommandRecord = {
  /** Unique command id; ties started/output/completed events together. */
  id: string
  operation: GitOperation
  repositoryId: RepositoryId
  repositoryPath: string
  /** Path to the Git executable that was used. */
  executable: string
  /** Git subcommand + arguments, never including credentials. */
  args: string[]
  /** Wall-clock start time, ISO 8601. */
  startedAt: string
  /** Duration in milliseconds once finished. */
  durationMs: number | null
}

/** Lifecycle events the Rust layer emits to the console. */
export type GitCommandEvent =
  | ({ event: 'command-started' } & GitCommandRecord)
  | {
      event: 'command-output'
      id: string
      /** stdout or stderr chunk received during execution. */
      stream: 'stdout' | 'stderr'
      text: string
    }
  | ({
      event: 'command-completed'
      id: string
      exitCode: number | null
      stdout: string
      stderr: string
      durationMs: number
    } & ({ state: 'succeeded' } | { state: 'failed' }))
  | { event: 'command-cancelled'; id: string; durationMs: number }
  | { event: 'command-failed'; id: string; error: KiltError }

/* ------------------------------------------------------------------ */
/* Operation result and structured error contracts                     */
/* ------------------------------------------------------------------ */

/** Raw result returned by the `execute_git` Tauri command. */
export type GitResult = {
  command: string
  stdout: string
  stderr: string
  exit_code: number | null
  success: boolean
}

/** Typed outcome every typed Git service call resolves or rejects with. */
export type OperationResult<T> = { state: 'ok'; data: T; record: GitCommandRecord } | { state: 'error'; error: KiltError; record: GitCommandRecord | null }

export type KiltErrorKind =
  | 'repository-not-found'
  | 'not-a-repository'
  | 'git-executable-missing'
  | 'invalid-argument'
  | 'operation-cancelled'
  | 'git-failed'
  | 'io-failed'
  | 'unknown'

export type KiltError = {
  kind: KiltErrorKind
  /** Human-readable message safe to show in the UI. */
  message: string
  /** Underlying detail (stderr, OS error string); still redacted. */
  detail: string | null
  /** Suggested remedy, when applicable. */
  hint: string | null
}

/* ------------------------------------------------------------------ */
/* HostProvider and HostCapabilities contracts                         */
/* ------------------------------------------------------------------ */

export type HostProviderId = 'github' | 'gitlab' | 'bitbucket' | 'unknown'

export type HostProvider = {
  id: HostProviderId
  /** Normalized host, e.g. `github.com`. */
  host: string
  /** `owner/repo` when the URL was parsed successfully. */
  ownerRepo: string | null
  /** Original (redacted) remote URL. */
  remoteUrl: string
}

/**
 * Provider capabilities are separate from local Git operations: a provider
 * only advertises what the MVP (or a later milestone) implements for it.
 */
export type HostCapabilities = {
  id: HostProviderId
  supportsFetch: boolean
  supportsPush: boolean
  /** Pull requests / issues / etc. — deferred beyond the MVP. */
  supportsPullRequests: boolean
  supportsIssues: boolean
}

/* ------------------------------------------------------------------ */
/* Mock-era aliases (kept until Phase 5 replaces mock data)            */
/* ------------------------------------------------------------------ */

/** @deprecated Mock-era shape; superseded by `RepositorySummary`. */
export type MockRepository = {
  name: string
  path: string
  group: string
  branch: string
  status: string
}

/** @deprecated Mock-era shape; superseded by `CommitSummary`. */
export type MockCommit = {
  subject: string
  when: string
  hash: string
}
