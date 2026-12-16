/**
 * Typed frontend Git service.
 *
 * Prefer typed Tauri commands (`gitStatus`, `gitPush`, …). `runGit` /
 * `executeGit` are the generic path and only accept an allowlisted set of
 * subcommands on the Rust side. Every invocation produces a
 * `GitCommandRecord` for the console store.
 */
import { listen } from '@tauri-apps/api/event'
import {
  cancelGit,
  executeGit,
  gitAheadBehind,
  gitApply,
  gitBaseBranch,
  gitBranchCreate,
  gitBranchDelete,
  gitBranchDeleteRemote,
  gitBranchUntrack,
  gitBranchForget,
  gitBranches,
  gitCheckout,
  gitFetch,
  gitFileHistory,
  gitGraph,
  gitHistory,
  gitAmendCommitMessage,
  gitMerge,
  gitMergeAbort,
  gitOperationAbort,
  gitPull,
  gitPush,
  gitRebase,
  gitResolveConflict,
  gitStatus,
  gitSwitch,
  gitThreeWay,
  gitFileImageSides,
} from '../tauri'
import type { ImageDiffModeDto } from '../tauri'
import type { GitCommandEventPayload } from '../tauri'
import type { GitResult as TauriGitResult } from '../tauri'
import type { BranchDto, CommitDto, FileChangeDto, GitStatusDto } from '../tauri'
import type { BaseBranchDto } from '../tauri'
import { buildHunkPatch, parseDiff } from './diff'
import type {
  AbortableOperation,
  AheadBehind,
  BaseBranch,
  Branch,
  BranchType,
  Commit,
  ConflictAction,
  ConflictType,
  FileChange,
  FileChangeKind,
  GitCommandRecord,
  GitOperation,
  GitStatus,
  KiltError,
  OperationResult,
  RepositoryId,
  Stash,
  ThreeWay,
  FileImageSides,
  ImageDiffMode,
} from '../types'
import { consoleStore } from '../stores/console.svelte'
import { syncStore } from '../stores/sync.svelte'
import { branchStore } from '../stores/branches.svelte'
import type { PushProbeResults } from './push-recovery'

/**
 * Renders arguments for console display. Each argument is quoted when it
 * contains whitespace or shell metacharacters; the args themselves are always
 * passed to the native layer as separate values, this is display-only.
 */
export function displayArgs(args: string[]): string {
  return args
    .map((arg) => (/[^A-Za-z0-9_@=./:+-]/.test(arg) ? `'${arg.replaceAll("'", "'\\''")}'` : arg))
    .join(' ')
}

/** First line of every genuine unified diff, used to validate patch output. */
const DIFF_HEADER_PREFIX = 'diff --git'

/** Publishes a finished record to the console store. */
function publish(record: GitCommandRecord, outcome: {
  state: 'succeeded' | 'failed' | 'cancelled'
  stdout: string
  stderr: string
  exitCode: number | null
  error: KiltError | null
}): void {
  consoleStore.append(
    { ...record, args: record.args },
    {
      state: outcome.state,
      stdout: outcome.stdout,
      stderr: outcome.stderr,
      exitCode: outcome.exitCode,
      error: outcome.error,
    },
  )
}

function createRecord(
  id: string,
  operation: GitOperation,
  repositoryId: RepositoryId,
  repositoryPath: string,
  args: string[],
): GitCommandRecord {
  return {
    id,
    operation,
    repositoryId,
    repositoryPath,
    // The Rust layer currently reports the bare subcommand; the executable
    // path is filled in once Phase 4 locates and verifies Git.
    executable: 'git',
    args,
    startedAt: new Date().toISOString(),
    durationMs: null,
  }
}

function toKiltError(result: TauriGitResult, message: string): KiltError {
  return {
    kind: 'git-failed',
    message,
    detail: result.stderr.trim() || null,
    hint: null,
  }
}

/** KiltError kinds the Rust layer serializes on rejected IPC promises. */
type SerializedKiltError = { kind: string; message: string }

/** Maps a serialized Rust `KiltError` payload to the frontend contract. */
function fromSerializedError(payload: SerializedKiltError): KiltError {
  const kindMap: Record<string, KiltError['kind']> = {
    invalid_repository: 'repository-not-found',
    not_a_git_repository: 'not-a-repository',
    git_executable_not_found: 'git-executable-missing',
    invalid_argument: 'invalid-argument',
    spawn_failed: 'io-failed',
    cancelled: 'operation-cancelled',
    git_failed: 'git-failed',
    other: 'unknown',
  }
  return {
    kind: kindMap[payload.kind] ?? 'unknown',
    message: payload.message,
    detail: null,
    hint: null,
  }
}

/** Normalizes an unknown IPC rejection into a structured error. */
function toIpcError(error: unknown): KiltError {
  if (
    error !== null &&
    typeof error === 'object' &&
    'kind' in error &&
    'message' in error &&
    typeof (error as SerializedKiltError).message === 'string'
  ) {
    return fromSerializedError(error as SerializedKiltError)
  }
  return {
    kind: 'unknown',
    message: 'Failed to invoke the native Git layer',
    detail: error instanceof Error ? error.message : String(error),
    hint: null,
  }
}

/**
 * Runs a raw git command and resolves to an `OperationResult` (it never
 * rejects for command failures — only for unexpected IPC errors).
 */
export async function runGit(
  operation: GitOperation,
  repositoryId: RepositoryId,
  repositoryPath: string,
  args: string[],
  expectedExitCodes: number[] = [],
): Promise<OperationResult<string>> {
  const record = createRecord(crypto.randomUUID(), operation, repositoryId, repositoryPath, args)
  const started = performance.now()

  try {
    const result = await executeGit(repositoryPath, args, record.id, expectedExitCodes)
    const durationMs = result.duration_ms || Math.round(performance.now() - started)
    record.durationMs = durationMs
    record.executable = result.executable

    if (result.success || (result.exit_code !== null && expectedExitCodes.includes(result.exit_code))) {
      publish(record, {
        state: 'succeeded',
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exit_code,
        error: null,
      })
      return { state: 'ok', data: result.stdout, record }
    }
    if (result.cancelled) {
      const cancelledError: KiltError = {
        kind: 'operation-cancelled',
        message: `git ${args[0] ?? ''} was cancelled`,
        detail: null,
        hint: null,
      }
      publish(record, {
        state: 'cancelled',
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exit_code,
        error: cancelledError,
      })
      return {
        state: 'error',
        error: cancelledError,
        record,
      }
    }
    const failedError = toKiltError(
      result,
      `git ${args[0] ?? ''} failed with exit code ${result.exit_code ?? 'unknown'}`,
    )
    publish(record, {
      state: 'failed',
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exit_code,
      error: failedError,
    })
    return {
      state: 'error',
      error: failedError,
      record,
    }
  } catch (error) {
    record.durationMs = Math.round(performance.now() - started)
    // The Rust layer rejects with a serialized KiltError for cancelled
    // commands and pre-spawn failures (missing Git, invalid repository).
    const ipcError = toIpcError(error)
    publish(record, {
      state: ipcError.kind === 'operation-cancelled' ? 'cancelled' : 'failed',
      stdout: '',
      stderr: ipcError.detail ?? '',
      exitCode: null,
      error: ipcError,
    })
    return {
      state: 'error',
      error: ipcError,
      record,
    }
  }
}

export type RepositorySearchMatch = {
  path: string
  line: number
  content: string
}

/**
 * Parses `git grep --line-number --null` output into matches.
 *
 * Each match is a newline-terminated record whose own fields — path, line
 * number, and matched line — are NUL-separated, e.g.
 * `src/app.ts\012\0const needle = true;\n`.
 *
 * Splitting the whole payload on NUL alone is wrong: the newline that ends one
 * record and the NUL that starts the next both act as field separators, so the
 * grouped read runs fields together across record boundaries. Every match after
 * the first then reports a path glued to the previous line's text, a line number
 * taken from the next record, and content that belongs to a different file —
 * which surfaces as results unrelated to the query, file names that do not
 * resolve, and "no history" / "unable to open" failures downstream. Records
 * must be split on newlines first, then fields on NUL within each record.
 */
export function parseGitGrepOutput(stdout: string): RepositorySearchMatch[] {
  const matches: RepositorySearchMatch[] = []
  for (const record of stdout.split('\n')) {
    if (record === '') continue
    const fields = record.split('\0')
    if (fields.length !== 3) continue
    const [path, lineField, content] = fields
    const line = Number(lineField)
    if (!path) continue
    if (!Number.isSafeInteger(line) || line < 1) continue
    matches.push({ path, line, content })
  }
  return matches
}

/** Searches tracked text files with literal, case-insensitive matching. */
export async function searchRepository(
  repositoryId: RepositoryId,
  repositoryPath: string,
  query: string,
): Promise<RepositorySearchMatch[]> {
  const args = [
    'grep',
    '--line-number',
    '--null',
    '--no-color',
    '--fixed-strings',
    '--ignore-case',
    '-I',
    '--max-count=20',
    '--',
    query,
  ]
  const record = createRecord(crypto.randomUUID(), 'content-search', repositoryId, repositoryPath, args)
  const started = performance.now()

  try {
    // `git grep` exits 1 both for "no matches" (empty stderr) and for real
    // errors, so exit 1 must resolve here for the stderr check below to run.
    const result = await executeGit(repositoryPath, args, record.id, [1])
    record.durationMs = result.duration_ms || Math.round(performance.now() - started)
    record.executable = result.executable

    // `git grep` exits 1 when the search succeeds but has no matches.
    if (result.success || (result.exit_code === 1 && result.stderr.trim() === '')) {
      const matches = parseGitGrepOutput(result.stdout)
      publish(record, {
        state: 'succeeded',
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exit_code,
        error: null,
      })
      return matches.slice(0, 100)
    }

    const error = toKiltError(result, `git grep failed with exit code ${result.exit_code ?? 'unknown'}`)
    publish(record, { state: 'failed', stdout: result.stdout, stderr: result.stderr, exitCode: result.exit_code, error })
    throw new Error(error.detail ?? error.message)
  } catch (caught) {
    if (record.durationMs !== null) throw caught
    record.durationMs = Math.round(performance.now() - started)
    const error = toIpcError(caught)
    publish(record, {
      state: 'failed',
      stdout: '',
      stderr: error.detail ?? '',
      exitCode: null,
      error,
    })
    throw new Error(error.message)
  }
}

/**
 * Requests cancellation of a running Git command by id. Resolves to `true`
 * when a matching in-flight command was found.
 */
export async function cancelRunningGit(commandId: string): Promise<boolean> {
  try {
    return await cancelGit(commandId)
  } catch {
    return false
  }
}

/* ------------------------------------------------------------------ */
/* Mutation operations (Phase 4 remainder)                             */
/* ------------------------------------------------------------------ */

/**
 * Runs a typed mutation command that never rejects for command failures —
 * only for unexpected IPC errors. Mirrors `runGit` semantics.
 */
async function runMutation(
  operation: GitOperation,
  repositoryId: RepositoryId,
  repositoryPath: string,
  args: string[],
  invokeFn: (commandId: string) => Promise<TauriGitResult>,
): Promise<OperationResult<string>> {
  const record = createRecord(crypto.randomUUID(), operation, repositoryId, repositoryPath, args)
  const started = performance.now()

  try {
    const result = await invokeFn(record.id)
    record.durationMs = result.duration_ms || Math.round(performance.now() - started)
    record.executable = result.executable
    if (result.success) {
      publish(record, {
        state: 'succeeded',
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exit_code,
        error: null,
      })
      return { state: 'ok', data: result.stdout, record }
    }
    if (result.cancelled) {
      const cancelledError: KiltError = {
        kind: 'operation-cancelled',
        message: `git ${args[0] ?? ''} was cancelled`,
        detail: null,
        hint: null,
      }
      publish(record, {
        state: 'cancelled',
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exit_code,
        error: cancelledError,
      })
      return {
        state: 'error',
        error: cancelledError,
        record,
      }
    }
    const failedError = toKiltError(
      result,
      `git ${args[0] ?? ''} failed with exit code ${result.exit_code ?? 'unknown'}`,
    )
    publish(record, {
      state: 'failed',
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exit_code,
      error: failedError,
    })
    return {
      state: 'error',
      error: failedError,
      record,
    }
  } catch (error) {
    record.durationMs = Math.round(performance.now() - started)
    // The Rust layer rejects with a serialized KiltError for cancelled
    // commands and pre-spawn failures (missing Git, invalid repository).
    const ipcError = toIpcError(error)
    publish(record, {
      state: ipcError.kind === 'operation-cancelled' ? 'cancelled' : 'failed',
      stdout: '',
      stderr: ipcError.detail ?? '',
      exitCode: null,
      error: ipcError,
    })
    return {
      state: 'error',
      error: ipcError,
      record,
    }
  }
}

/** Switches the repository to an existing local branch (`git switch`). */
export function switchBranch(
  repositoryId: RepositoryId,
  repositoryPath: string,
  branch: string,
  track = false,
): Promise<OperationResult<string>> {
  // `--track` creates a local branch from a remote-tracking ref and links the
  // two. Required for a ref that exists only on the server: plain
  // `git switch origin/x` fails with "invalid reference".
  const args = ['switch', ...(track ? ['--track'] : []), branch]
  return runMutation('switch', repositoryId, repositoryPath, args, (id) =>
    gitSwitch(repositoryPath, branch, id, track),
  )
}

/** Checks out a target (commit, tag, or ref), optionally creating a branch. */
export function checkout(
  repositoryId: RepositoryId,
  repositoryPath: string,
  target: string,
  create?: string,
): Promise<OperationResult<string>> {
  const args = ['checkout', ...(create ? ['-b', create] : []), target]
  return runMutation('checkout', repositoryId, repositoryPath, args, (id) =>
    gitCheckout(repositoryPath, target, create ?? null, id),
  )
}

/** Creates a new branch without switching to it. */
export function createBranch(
  repositoryId: RepositoryId,
  repositoryPath: string,
  name: string,
  startPoint?: string,
): Promise<OperationResult<string>> {
  const args = ['branch', ...(startPoint ? [startPoint] : []), name]
  return runMutation('branch-create', repositoryId, repositoryPath, args, (id) =>
    gitBranchCreate(repositoryPath, name, startPoint ?? null, id),
  )
}

/**
 * Deletes a local branch.
 *
 * `force` selects `-D` over `-d`. `-d` refuses a branch whose commits are not
 * reachable from HEAD or an upstream, which is the guard that stops an
 * unreviewed delete from discarding work; `-D` deletes regardless. The flag is
 * never defaulted here -- the caller has to choose, so a destructive delete
 * cannot happen by omission.
 *
 * Deleting the checked-out branch fails in Git (`used by worktree`) and that
 * failure is returned rather than suppressed.
 */
export function deleteBranch(
  repositoryId: RepositoryId,
  repositoryPath: string,
  name: string,
  force: boolean,
): Promise<OperationResult<string>> {
  const args = ['branch', force ? '-D' : '-d', name]
  return runMutation('branch-delete', repositoryId, repositoryPath, args, (id) =>
    gitBranchDelete(repositoryPath, name, force, id),
  )
}

/**
 * Branch name for `git push <remote> --delete`.
 *
 * Remote rows in the UI are named `origin/feature/x`; Git wants only
 * `feature/x` after the remote. Passing the full tracking name produces
 * `git push origin --delete origin/feature/x`, which looks for a remote ref
 * that does not exist.
 */
export function remoteDeleteBranchName(remote: string, name: string): string {
  const prefix = `${remote}/`
  return name.startsWith(prefix) ? name.slice(prefix.length) : name
}

/**
 * Deletes a branch on the **remote**.
 *
 * Unlike `deleteBranch`, which removes a local branch, this removes the
 * server's copy and cannot be undone from Kilt. It is a separate function
 * rather than an option because conflating the two is how work gets lost.
 */
export function deleteRemoteBranch(
  repositoryId: RepositoryId,
  repositoryPath: string,
  remote: string,
  name: string,
): Promise<OperationResult<string>> {
  const branch = remoteDeleteBranchName(remote, name)
  const args = ['push', remote, '--delete', branch]
  return runMutation('branch-delete-remote', repositoryId, repositoryPath, args, (id) =>
    gitBranchDeleteRemote(repositoryPath, remote, branch, id),
  )
}

/**
 * Removes the local link between a branch and its upstream.
 *
 * Both branches survive; only this machine's tracking configuration goes. This
 * is what "stop tracking" means, as distinct from either delete.
 */
export function untrackBranch(
  repositoryId: RepositoryId,
  repositoryPath: string,
  name: string,
): Promise<OperationResult<string>> {
  const args = ['branch', '--unset-upstream', name]
  return runMutation('branch-untrack', repositoryId, repositoryPath, args, (id) =>
    gitBranchUntrack(repositoryPath, name, id),
  )
}

/**
 * Forgets a remote-tracking ref.
 *
 * Removes only the local cache entry. The branch on the server is untouched
 * and the ref reappears on the next fetch, so the confirmation says so rather
 * than implying the branch is gone.
 */
export function forgetRemoteBranch(
  repositoryId: RepositoryId,
  repositoryPath: string,
  ref: string,
): Promise<OperationResult<string>> {
  const args = ['branch', '-r', '-d', ref]
  return runMutation('branch-forget', repositoryId, repositoryPath, args, (id) =>
    gitBranchForget(repositoryPath, ref, id),
  )
}

/** Fetches all remotes, or a single named remote when provided. */
export function fetch(
  repositoryId: RepositoryId,
  repositoryPath: string,
  remote?: string,
): Promise<OperationResult<string>> {
  const args = remote ? ['fetch', remote, '--prune'] : ['fetch', '--all', '--prune']
  return runMutation('fetch', repositoryId, repositoryPath, args, (id) =>
    gitFetch(repositoryPath, remote ?? null, id),
  )
}

/**
 * Pulls a remote branch into the current branch. Default is `--ff-only` to keep
 * mutation predictable. `rebase` uses `--rebase` so a diverged branch can be
 * reconciled without inventing a merge commit (modifier+Pull).
 */
export function pull(
  repositoryId: RepositoryId,
  repositoryPath: string,
  remote?: string,
  branch?: string,
  rebase = false,
): Promise<OperationResult<string>> {
  const strategy = rebase ? '--rebase' : '--ff-only'
  const args = ['pull', strategy, ...(remote ? [remote] : []), ...(branch ? [branch] : [])]
  return runMutation('pull', repositoryId, repositoryPath, args, (id) =>
    gitPull(repositoryPath, remote ?? null, branch ?? null, id, rebase),
  )
}

/**
 * Pushes a branch to a remote, optionally setting the upstream.
 *
 * `force` uses `--force-with-lease`, not `--force`: it still replaces a
 * rewritten remote branch, but refuses to clobber commits the remote gained
 * after the last fetch. A blind `--force` can silently destroy someone else's
 * work, which is exactly the case a force push is meant to avoid.
 */
export function push(
  repositoryId: RepositoryId,
  repositoryPath: string,
  remote: string,
  branch: string,
  setUpstream: boolean,
  force = false,
): Promise<OperationResult<string>> {
  const args = [
    'push',
    ...(force ? ['--force-with-lease'] : []),
    ...(setUpstream ? ['-u'] : []),
    remote,
    branch,
  ]
  return runMutation('push', repositoryId, repositoryPath, args, (id) =>
    gitPush(repositoryPath, remote, branch, setUpstream, force, id),
  )
}

/**
 * Merges `branch` into the checked-out branch.
 *
 * Both fast-forward and true merge commits are allowed: `--ff-only` cannot
 * express merging two diverged branches, which is the main reason this exists.
 *
 * A merge that stops on a conflict resolves to an `error` result with kind
 * `git-failed` — that is an expected outcome, not a transport failure. The
 * repository is left mid-merge with `MERGE_HEAD` written, so callers must
 * refresh status afterwards rather than assuming the tree is unchanged.
 */
export function merge(
  repositoryId: RepositoryId,
  repositoryPath: string,
  branch: string,
  noFf = false,
): Promise<OperationResult<string>> {
  const args = ['merge', ...(noFf ? ['--no-ff'] : []), '--no-edit', branch]
  return runMutation('merge', repositoryId, repositoryPath, args, (id) =>
    gitMerge(repositoryPath, branch, noFf, id),
  )
}

/**
 * Replays `branch` onto `onto`.
 *
 * Exposed for the rebase follow-up. There is no UI entry point yet, because
 * ours/theirs are inverted during a rebase and a shared resolution UI would
 * resolve conflicts backwards without distinguishing the two operations.
 */
export function rebase(
  repositoryId: RepositoryId,
  repositoryPath: string,
  branch: string,
  onto: string,
): Promise<OperationResult<string>> {
  const args = ['rebase', onto, branch]
  return runMutation('rebase', repositoryId, repositoryPath, args, (id) =>
    gitRebase(repositoryPath, branch, onto, id),
  )
}

/**
 * Rewrites the commit message of `commitHash` on the current branch.
 *
 * This changes history: the rewritten commit (and every descendant) gets a new
 * hash. Callers must warn before invoking it, especially when the commit may
 * already have been pushed.
 */
export function amendCommitMessage(
  repositoryId: RepositoryId,
  repositoryPath: string,
  commitHash: string,
  message: string,
): Promise<OperationResult<string>> {
  const args = ['commit-amend-message', commitHash]
  return runMutation('commit-amend-message', repositoryId, repositoryPath, args, (id) =>
    gitAmendCommitMessage(repositoryPath, commitHash, message, id),
  )
}

/** Abandons an in-progress merge and restores the pre-merge state. */
export function mergeAbort(
  repositoryId: RepositoryId,
  repositoryPath: string,
): Promise<OperationResult<string>> {
  const args = ['merge', '--abort']
  return runMutation('merge-abort', repositoryId, repositoryPath, args, (id) =>
    gitMergeAbort(repositoryPath, id),
  )
}

/**
 * Abandons an in-progress rebase, cherry-pick, or revert.
 *
 * Each operation has its own `--abort`, so the caller must pass the operation
 * it detected rather than guessing. `merge` is excluded: it has its own
 * `mergeAbort` entry point and its own command id in the console.
 */
export function abortOperation(
  repositoryId: RepositoryId,
  repositoryPath: string,
  operation: Exclude<AbortableOperation, 'merge'>,
): Promise<OperationResult<string>> {
  // `operation` is a single word, so it is appended rather than spread —
  // `[...operation, '--abort']` would spread the string into characters and
  // send `git r e b a s e --abort`.
  const args = [operation, '--abort']
  return runMutation(`${operation}-abort`, repositoryId, repositoryPath, args, (id) =>
    gitOperationAbort(repositoryPath, operation, id),
  )
}

/**
 * Reads how HEAD relates to `branch`, for the merge confirmation dialog.
 *
 * Resolves to `null` when the counts cannot be established — an unborn HEAD or
 * a shallow repository make Git print `fatal: failed to find 'HEAD'` and exit 0
 * with empty output. The dialog must treat that as "unknown", never as
 * "the branches are in sync".
 */
export async function loadAheadBehind(
  repositoryId: RepositoryId,
  repositoryPath: string,
  branch: string,
): Promise<AheadBehind | null> {
  const record = createRecord(crypto.randomUUID(), 'ahead-behind', repositoryId, repositoryPath, [
    'for-each-ref',
    branch,
  ])
  const started = performance.now()
  try {
    const dto = await gitAheadBehind(repositoryPath, branch, record.id)
    record.durationMs = Math.round(performance.now() - started)
    publish(record, { state: 'succeeded', stdout: '', stderr: '', exitCode: 0, error: null })
    return {
      ahead: dto.ahead,
      behind: dto.behind,
      relation: dto.relation,
      isFastForward: dto.is_fast_forward,
    }
  } catch (caught) {
    record.durationMs = Math.round(performance.now() - started)
    const error = toIpcError(caught)
    publish(record, { state: 'failed', stdout: '', stderr: '', exitCode: null, error })
    // A branch that cannot be compared is not a crash: the dialog degrades to
    // showing names only. The console still records the failure.
    return null
  }
}

/**
 * Applies a unified diff patch through `git apply`.
 *
 * The patch travels on stdin, so its content never touches the filesystem and
 * cannot leak through a process listing. `cached` applies to the index rather
 * than the working tree — that is how a synthesized patch stages a change
 * without also editing the file on disk.
 *
 * A patch whose context does not match the file is rejected by Git, which
 * surfaces here as an `error` result rather than a silent no-op. Callers must
 * refresh status afterwards: a successful apply changes the working tree or the
 * index, and a failed one leaves both untouched.
 */
export async function applyPatch(
  repositoryId: RepositoryId,
  repositoryPath: string,
  patch: string,
  cached = false,
): Promise<OperationResult<string>> {
  const args = ['apply', ...(cached ? ['--cached'] : []), '--whitespace=nowarn']
  // The console record shows the arguments only. The native layer appends a
  // marker recording that input was piped, so the entry does not read as a
  // failed or empty command — the patch content itself is never displayed.
  const record = createRecord(crypto.randomUUID(), 'apply', repositoryId, repositoryPath, args)
  const started = performance.now()

  try {
    const result = await gitApply(repositoryPath, patch, cached, false, record.id)
    record.durationMs = result.duration_ms || Math.round(performance.now() - started)
    record.executable = result.executable
    if (result.success) {
      publish(record, {
        state: 'succeeded',
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exit_code,
        error: null,
      })
      return { state: 'ok', data: result.stdout, record }
    }
    const error = toKiltError(result, `git apply failed with exit code ${result.exit_code ?? 'unknown'}`)
    publish(record, {
      state: 'failed',
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exit_code,
      error,
    })
    return { state: 'error', error, record }
  } catch (caught) {
    record.durationMs = Math.round(performance.now() - started)
    const error = toIpcError(caught)
    publish(record, {
      state: error.kind === 'operation-cancelled' ? 'cancelled' : 'failed',
      stdout: '',
      stderr: error.detail ?? '',
      exitCode: null,
      error,
    })
    return { state: 'error', error, record }
  }
}

/**
 * Stages a single hunk by applying a synthesized patch to the index only.
 *
 * `--cached` is what makes this per-hunk rather than per-file: the index moves
 * while the working tree is left alone, so the remaining hunks stay unstaged
 * and independently stageable.
 *
 * The patch is applied against the *committed* content, so the caller must
 * pass hunks parsed from a diff of the committed file. Applying a patch whose
 * context no longer matches is rejected by Git and surfaces as an `error`
 * result rather than a silent no-op.
 */
export async function stageHunk(
  repositoryId: RepositoryId,
  repositoryPath: string,
  patch: string,
): Promise<OperationResult<string>> {
  return applyPatchWithMode(repositoryId, repositoryPath, patch, 'stage-hunk', {
    cached: true,
    reverse: false,
  })
}

/**
 * Unstages a single hunk by reverse-applying its patch to the index.
 *
 * The reverse patch must be the one that was staged, which is the patch
 * produced from the *staged* diff rather than the unstaged one.
 */
export async function unstageHunk(
  repositoryId: RepositoryId,
  repositoryPath: string,
  patch: string,
): Promise<OperationResult<string>> {
  return applyPatchWithMode(repositoryId, repositoryPath, patch, 'unstage-hunk', {
    cached: true,
    reverse: true,
  })
}

/** Shared implementation for the hunk-level index mutations. */
async function applyPatchWithMode(
  repositoryId: RepositoryId,
  repositoryPath: string,
  patch: string,
  operation: GitOperation,
  options: { cached: boolean; reverse: boolean },
): Promise<OperationResult<string>> {
  const args = [
    'apply',
    ...(options.cached ? ['--cached'] : []),
    ...(options.reverse ? ['--reverse'] : []),
    '--whitespace=nowarn',
  ]
  // The console record shows the arguments only; the native layer appends a
  // marker recording that input was piped. The patch content is never shown.
  const record = createRecord(crypto.randomUUID(), operation, repositoryId, repositoryPath, args)
  const started = performance.now()

  try {
    const result = await gitApply(repositoryPath, patch, options.cached, options.reverse, record.id)
    record.durationMs = result.duration_ms || Math.round(performance.now() - started)
    record.executable = result.executable
    if (result.success) {
      publish(record, {
        state: 'succeeded',
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exit_code,
        error: null,
      })
      return { state: 'ok', data: result.stdout, record }
    }
    const error = toKiltError(
      result,
      `git ${options.reverse ? 'unstage' : 'stage'} failed with exit code ${result.exit_code ?? 'unknown'}`,
    )
    publish(record, {
      state: 'failed',
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exit_code,
      error,
    })
    return { state: 'error', error, record }
  } catch (caught) {
    record.durationMs = Math.round(performance.now() - started)
    const error = toIpcError(caught)
    publish(record, {
      state: error.kind === 'operation-cancelled' ? 'cancelled' : 'failed',
      stdout: '',
      stderr: error.detail ?? '',
      exitCode: null,
      error,
    })
    return { state: 'error', error, record }
  }
}

/**
 * Resolves a conflicted path and stages the result.
 *
 * `ours`/`theirs` take one side; `both` keeps both and needs
 * `resolvedContent`; `keep` stages whatever the file currently holds, which is
 * what "mark as resolved" means after a hand edit.
 *
 * Callers must refresh status afterwards: a resolution changes both the working
 * tree and the index, and a path that was unmerged stops appearing in
 * `status.conflicts` only once it has been staged.
 */
export async function resolveConflict(
  repositoryId: RepositoryId,
  repositoryPath: string,
  filePath: string,
  action: ConflictAction,
  resolvedContent?: string,
): Promise<OperationResult<string>> {
  const args = ['resolve-conflict', action, '--', filePath]
  const record = createRecord(crypto.randomUUID(), 'resolve-conflict', repositoryId, repositoryPath, args)
  const started = performance.now()

  try {
    const result = await gitResolveConflict(
      repositoryPath,
      filePath,
      action,
      resolvedContent ?? null,
      record.id,
    )
    record.durationMs = result.duration_ms || Math.round(performance.now() - started)
    record.executable = result.executable
    if (result.success) {
      publish(record, {
        state: 'succeeded',
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exit_code,
        error: null,
      })
      return { state: 'ok', data: result.stdout, record }
    }
    const error = toKiltError(
      result,
      `Could not resolve ${filePath} (exit code ${result.exit_code ?? 'unknown'})`,
    )
    publish(record, {
      state: 'failed',
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exit_code,
      error,
    })
    return { state: 'error', error, record }
  } catch (caught) {
    record.durationMs = Math.round(performance.now() - started)
    const error = toIpcError(caught)
    publish(record, {
      state: error.kind === 'operation-cancelled' ? 'cancelled' : 'failed',
      stdout: '',
      stderr: error.detail ?? '',
      exitCode: null,
      error,
    })
    return { state: 'error', error, record }
  }
}

/**
 * Builds the file content that keeps both sides of every conflict region.
 *
 * The `<<<<<<<` / `separator` / `>>>>>>>` marker lines are dropped and the
 * content of both sides is kept in order, ours then theirs. Applied to a patch
 * parsed by `parseDiff`, this is the content `both` needs — the markers are
 * metadata, not file content.
 */
export function buildBothSidesContent(patch: string): string {
  return parseDiff(patch)
    .lines.filter((line) => line.conflictMarker === undefined)
    .map((line) => line.content)
    .join('\n')
}

/**
 * Loads old/new image Diff sides for a previewable image path (#4).
 *
 * Uses the binary-safe `git_file_image_sides` command rather than textual
 * `git show` / `git diff`, which only yield "Binary files differ".
 */
export async function loadFileImageSides(
  repositoryId: RepositoryId,
  repositoryPath: string,
  filePath: string,
  mode: ImageDiffMode,
): Promise<FileImageSides> {
  const record = createRecord(crypto.randomUUID(), 'image-diff', repositoryId, repositoryPath, [
    'image-sides',
    filePath,
  ])
  const started = performance.now()
  try {
    const dto = await gitFileImageSides(
      repositoryPath,
      filePath,
      mode as ImageDiffModeDto,
      record.id,
    )
    record.durationMs = Math.round(performance.now() - started)
    publish(record, { state: 'succeeded', stdout: '', stderr: '', exitCode: 0, error: null })
    return {
      old: dto.old,
      new: dto.new,
      oldTruncated: dto.old_truncated,
      newTruncated: dto.new_truncated,
    }
  } catch (caught) {
    record.durationMs = Math.round(performance.now() - started)
    const error = toIpcError(caught)
    publish(record, { state: 'failed', stdout: '', stderr: '', exitCode: null, error })
    throw new Error(error.message)
  }
}

/**
 * Reads the base/ours/theirs contents of an unmerged path for the three-way
 * view.
 *
 * Each stage is a blob already in the object database, so this needs no write
 * capability. A stage that does not exist — an add/add conflict has no
 * ancestor — comes back `null` rather than failing the whole read, so the
 * caller can render "added on both sides" instead of an error.
 *
 * Returns `null` when the path is not conflicted at all.
 */
export async function loadThreeWay(
  repositoryId: RepositoryId,
  repositoryPath: string,
  filePath: string,
): Promise<ThreeWay | null> {
  const record = createRecord(crypto.randomUUID(), 'three-way', repositoryId, repositoryPath, [
    'cat-file',
    filePath,
  ])
  const started = performance.now()
  try {
    const dto = await gitThreeWay(repositoryPath, filePath, record.id)
    record.durationMs = Math.round(performance.now() - started)
    publish(record, { state: 'succeeded', stdout: '', stderr: '', exitCode: 0, error: null })
    return { base: dto.base, ours: dto.ours, theirs: dto.theirs }
  } catch (caught) {
    record.durationMs = Math.round(performance.now() - started)
    const error = toIpcError(caught)
    publish(record, { state: 'failed', stdout: '', stderr: '', exitCode: null, error })
    // A path with no conflict has no stages to read. That is an expected
    // answer, not a failure, so the console records it and the caller shows
    // nothing rather than an error.
    return null
  }
}

/** Fully-qualified remote-tracking ref for a remote/branch pair. */
function remoteTrackingRef(remote: string, branch: string): string {
  return `refs/remotes/${remote}/${branch}`
}

/** Parses a `git rev-list --count` result; unparsable output reads as 0. */
function parseCount(stdout: string): number {
  const value = Number.parseInt(stdout.trim(), 10)
  return Number.isFinite(value) && value >= 0 ? value : 0
}

/**
 * Counts paths that exist at the remote tip but not locally (`remoteOnly`)
 * and paths present on both sides with differing content (`changed`).
 *
 * This is the evidence behind the force-push safety verdict: a path that only
 * the remote has would be deleted by a force push, which is provable loss.
 * Paths that differ but exist on both sides are *not* proof of loss — an
 * amended commit legitimately rewrites their content — so they are reported
 * separately and never, on their own, drive an "unsafe" verdict.
 */
function parseNameStatus(stdout: string): { remoteOnly: number; changed: number } {
  let remoteOnly = 0
  let changed = 0
  for (const line of stdout.split('\n')) {
    const status = line.trimStart()[0]
    if (status === undefined || !/[ACDMRT]/.test(status)) continue
    // Status letters describe the transition *into* the second tree, which is
    // local HEAD here. `D` therefore means "present at the remote tip, deleted
    // locally" — the only provable loss. `A` is the exact opposite (a local
    // file the remote lacks) and must never count against a force push, or
    // every ordinary new file would make a force push look destructive.
    if (status === 'D') remoteOnly++
    else if (status !== 'T') changed++
  }
  return { remoteOnly, changed }
}

/**
 * Gathers read-only evidence about how local HEAD relates to a remote branch,
 * so a failed push can be explained and a force push can be judged safe.
 *
 * Every probe is best-effort: a repository that is shallow, mid-rebase, or
 * missing the remote-tracking ref still yields a usable verdict rather than
 * throwing. Unavailable probes report zero, which is the conservative reading
 * for "no remote-only work detected".
 */
export async function probePushSafety(
  repositoryId: RepositoryId,
  repositoryPath: string,
  remote: string,
  branch: string,
): Promise<PushProbeResults> {
  const trackingRef = remoteTrackingRef(remote, branch)
  const countRange = async (range: string): Promise<number> => {
    const result = await runGit('push', repositoryId, repositoryPath, ['rev-list', '--count', range])
    return result.state === 'ok' ? parseCount(result.data) : 0
  }

  const [remoteOnlyCount, localOnlyCount, diff] = await Promise.all([
    countRange(`HEAD..${trackingRef}`),
    countRange(`${trackingRef}..HEAD`),
    runGit('push', repositoryId, repositoryPath, [
      'diff',
      '--name-status',
      '--no-renames',
      trackingRef,
      'HEAD',
    ]),
  ])

  // Without the remote-tracking ref there is nothing to compare against; the
  // caller treats this as "cannot prove anything", not as "remote is empty".
  if (diff.state !== 'ok') return { remoteOnlyCount: 0, localOnlyCount: 0, remoteOnlyPaths: 0, changedPaths: 0 }
  const { remoteOnly, changed } = parseNameStatus(diff.data)
  return { remoteOnlyCount, localOnlyCount, remoteOnlyPaths: remoteOnly, changedPaths: changed }
}

/**
 * Subscribes to native Git command lifecycle events
 * (started / completed / failed / cancelled) emitted by the Rust layer.
 */
export function onGitCommandEvent(
  handler: (event: GitCommandEventPayload) => void,
): Promise<() => void> {
  return listen<GitCommandEventPayload>('git://command-event', (event) => handler(event.payload))
}

/* ------------------------------------------------------------------ */
/* Typed queries (Phase 4) — status / history / branches                */
/* ------------------------------------------------------------------ */

function mapFileChange(change: FileChangeDto): FileChange {
  return {
    kind: change.kind as FileChangeKind,
    path: change.path,
    originalPath: change.original_path,
    staged: change.staged,
    conflict: (change.conflict as ConflictType | null) ?? null,
  }
}

function mapCommit(commit: CommitDto): Commit {
  return {
    hash: commit.hash,
    shortHash: commit.short_hash,
    parents: commit.parents,
    tags: commit.tags,
    subject: commit.subject,
    body: commit.body,
    authorName: commit.author_name,
    authorEmail: commit.author_email,
    committedAt: commit.committed_at,
    refs: commit.refs,
  }
}

/** Loads parsed working-tree status for a repository. */
export async function loadStatus(
  repositoryId: RepositoryId,
  repositoryPath: string,
): Promise<GitStatus> {
  const status = await gitStatus(repositoryPath, crypto.randomUUID())
  const mappedStatus: GitStatus = {
    repositoryId,
    branch: status.branch,
    upstream: status.upstream,
    ahead: status.ahead,
    behind: status.behind,
    staged: status.staged.map(mapFileChange),
    unstaged: status.unstaged.map(mapFileChange),
    untracked: status.untracked.map(mapFileChange),
    conflicts: status.conflicts.map(mapFileChange),
    operationInProgress: status.operation_in_progress,
  }
  syncStore.setStatus(mappedStatus)
  return mappedStatus
}

/** Loads parsed commit history for a repository. */
export async function loadHistory(
  repositoryId: RepositoryId,
  repositoryPath: string,
  limit = 100,
): Promise<Commit[]> {
  const commits: CommitDto[] = await gitHistory(repositoryPath, crypto.randomUUID(), limit)
  return commits.map(mapCommit)
}

/** Loads complete all-ref history so graph branches retain their ancestors. */
export async function loadGraph(
  repositoryId: RepositoryId,
  repositoryPath: string,
): Promise<Commit[]> {
  const record = createRecord(
    crypto.randomUUID(),
    'graph',
    repositoryId,
    repositoryPath,
    ['log', '--all', '--topo-order'],
  )
  const started = performance.now()
  try {
    const commits = await gitGraph(repositoryPath, record.id)
    record.durationMs = Math.round(performance.now() - started)
    publish(record, { state: 'succeeded', stdout: '', stderr: '', exitCode: 0, error: null })
    return commits.map(mapCommit)
  } catch (caught) {
    record.durationMs = Math.round(performance.now() - started)
    const error = toIpcError(caught)
    publish(record, { state: 'failed', stdout: '', stderr: '', exitCode: null, error })
    throw error
  }
}

/** Loads commit history for one repository-relative path, following renames. */
export async function loadFileHistory(
  repositoryId: RepositoryId,
  repositoryPath: string,
  filePath: string,
  limit = 100,
): Promise<Commit[]> {
  const record = createRecord(
    crypto.randomUUID(),
    'file-history',
    repositoryId,
    repositoryPath,
    ['log', '--follow', '-n', String(Math.max(1, Math.min(limit, 1000))), '--', filePath],
  )
  const started = performance.now()
  try {
    const commits: CommitDto[] = await gitFileHistory(repositoryPath, filePath, record.id, limit)
    record.durationMs = Math.round(performance.now() - started)
    publish(record, { state: 'succeeded', stdout: '', stderr: '', exitCode: 0, error: null })
    return commits.map(mapCommit)
  } catch (caught) {
    record.durationMs = Math.round(performance.now() - started)
    const error = toIpcError(caught)
    publish(record, {
      state: 'failed',
      stdout: '',
      stderr: error.detail ?? '',
      exitCode: null,
      error,
    })
    throw new Error(error.message)
  }
}

/** Loads the paths changed by a commit, on demand. */
export async function loadCommitFiles(
  repositoryId: RepositoryId,
  repositoryPath: string,
  commitHash: string,
): Promise<string[]> {
  const result = await runGit('history', repositoryId, repositoryPath, [
    'diff-tree',
    '--root',
    '--no-commit-id',
    '--name-only',
    '-r',
    '-z',
    commitHash,
  ])
  if (result.state === 'error') throw new Error(result.error.detail ?? result.error.message)
  return result.data.split('\0').filter(Boolean)
}

/** Loads the patch for one file in a commit. */
export async function loadCommitFileDiff(
  repositoryId: RepositoryId,
  repositoryPath: string,
  commitHash: string,
  filePath: string,
  contextLines?: number,
): Promise<string> {
  const contextArgs = contextLines === undefined ? [] : [`-U${contextLines}`]
  const result = await runGit('history', repositoryId, repositoryPath, [
    'show',
    '--format=',
    '--no-ext-diff',
    ...contextArgs,
    commitHash,
    '--',
    filePath,
  ])
  if (result.state === 'error') throw new Error(result.error.detail ?? result.error.message)
  return result.data
}

/** Loads the current staged or unstaged patch for a working-tree file. */
export async function loadWorkingTreeFileDiff(
  repositoryId: RepositoryId,
  repositoryPath: string,
  filePath: string,
  staged: boolean,
  untracked: boolean,
  contextLines = 5,
): Promise<string> {
  const path = filePath.startsWith('-') ? `./${filePath}` : filePath
  const args = untracked
    ? ['diff', '--no-index', '--no-ext-diff', `-U${contextLines}`, '--', '/dev/null', path]
    : [
        'diff',
        '--no-ext-diff',
        `-U${contextLines}`,
        ...(staged ? ['--cached'] : []),
        '--',
        path,
      ]
  const result = await runGit('history', repositoryId, repositoryPath, args, untracked ? [1] : [])
  if (result.state === 'error') throw new Error(result.error.detail ?? result.error.message)
  // `git diff --no-index` uses exit code 1 both for "differences found" and
  // for real errors (e.g. `error: Could not access '<path>'`). A genuine
  // patch always begins with a `diff --git` header, so an accepted exit
  // without one is a failure that must not render as an empty diff.
  if (untracked && !result.data.startsWith(DIFF_HEADER_PREFIX)) {
    throw new Error(`git diff produced no patch for ${path}`)
  }
  return result.data
}

function mapBranchType(branchType: string): BranchType {
  switch (branchType) {
    case 'remote':
      return 'remote'
    case 'tag':
      return 'tag'
    case 'detached':
      return 'detached'
    default:
      return 'local'
  }
}

/** Loads parsed branches (local and remote) for a repository. */
/**
 * Loads the branch list and publishes it to `branchStore`.
 *
 * This is the single writer for branch data, mirroring `loadStatus` for Git
 * status. Every component that shows branches reads the store, so a branch
 * created in one panel appears in the others without a manual refresh.
 *
 * A superseded response is discarded: when two loads overlap, only the newest
 * one is allowed to write, so a slow earlier response cannot overwrite fresher
 * data or clear a newer loading flag.
 */
export async function loadBranches(
  repositoryId: RepositoryId,
  repositoryPath: string,
): Promise<Branch[]> {
  const record = createRecord(
    crypto.randomUUID(),
    'branch-list',
    repositoryId,
    repositoryPath,
    ['for-each-ref', 'refs/heads', 'refs/remotes'],
  )
  const started = performance.now()
  const token = branchStore.beginRequest(repositoryId)
  try {
    const branches: BranchDto[] = await gitBranches(repositoryPath, record.id)
    record.durationMs = Math.round(performance.now() - started)
    publish(record, {
      state: 'succeeded',
      stdout: '',
      stderr: '',
      exitCode: 0,
      error: null,
    })
    const mapped: Branch[] = branches.map((branch) => ({
      name: branch.name,
      ref: branch.full_ref,
      type: mapBranchType(branch.branch_type),
      head: branch.head,
      isCurrent: branch.is_current,
      upstream: branch.upstream,
      ahead: branch.ahead,
      behind: branch.behind,
    }))
    if (branchStore.isCurrentRequest(repositoryId, token)) {
      branchStore.setBranches(repositoryId, mapped)
    }
    return mapped
  } catch (caught) {
    record.durationMs = Math.round(performance.now() - started)
    const error = toIpcError(caught)
    publish(record, {
      state: 'failed',
      stdout: '',
      stderr: error.detail ?? '',
      exitCode: null,
      error,
    })
    throw new Error(error.message)
  }
}

/**
 * Resolves the branch the current branch was branched off from.
 *
 * Resolves to `null` when no base exists (a root branch such as `main`, a
 * detached HEAD, or an empty repository). Rejects when the command fails; the
 * failure is recorded in the command console.
 */
export async function loadBaseBranch(
  repositoryId: RepositoryId,
  repositoryPath: string,
): Promise<BaseBranch | null> {
  const record = createRecord(
    crypto.randomUUID(),
    'branch-base',
    repositoryId,
    repositoryPath,
    ['for-each-ref', '--sort=-committerdate', 'refs/heads', 'refs/remotes'],
  )
  const started = performance.now()
  try {
    const base: BaseBranchDto | null = await gitBaseBranch(repositoryPath, record.id)
    record.durationMs = Math.round(performance.now() - started)
    publish(record, {
      state: 'succeeded',
      stdout: '',
      stderr: '',
      exitCode: 0,
      error: null,
    })
    if (!base) return null
    return {
      name: base.name,
      ref: base.ref_name,
      confidence: base.confidence,
    }
  } catch (caught) {
    record.durationMs = Math.round(performance.now() - started)
    const error = toIpcError(caught)
    publish(record, {
      state: 'failed',
      stdout: '',
      stderr: error.detail ?? '',
      exitCode: null,
      error,
    })
    throw new Error(error.message)
  }
}

/* ------------------------------------------------------------------ */
/* Stashes                                                            */
/* ------------------------------------------------------------------ */

// `git stash list --format` does not expand the `%1f`/`%1e` decimal escapes
// (unlike `git for-each-ref`); the hex form `%x1f`/`%x1e` is the only one that
// survives, so the format string below must use it.
const STASH_LIST_ARGS = ['stash', 'list', '--format=%H%x1f%gd%x1f%ci%x1f%s%x1e']
const STASH_FIELD = '\x1f'
const STASH_RECORD = '\x1e'

/**
 * Splits the default `git stash push` message into its branch and the text the
 * user supplied. Git prefixes messages with `On <branch>: ` (or
 * `WIP on <branch>: <commit> <subject>` for untagged stashes).
 */
function splitStashMessage(raw: string): { branch: string | null; message: string } {
  const onBranch = /^On (?<branch>.+?): (?<message>.*)$/s.exec(raw)
  if (onBranch?.groups) {
    return { branch: onBranch.groups.branch, message: onBranch.groups.message }
  }
  const wip = /^WIP on (?<branch>.+?): (?<rest>.*)$/s.exec(raw)
  if (wip?.groups) {
    // `WIP on main: 1a2b3c4 subject` carries no user message; keep the subject.
    return { branch: wip.groups.branch, message: wip.groups.rest }
  }
  return { branch: null, message: raw }
}

/** Parses `git stash list` output produced with `STASH_LIST_ARGS`. */
export function parseStashList(stdout: string): Stash[] {
  const stashes: Stash[] = []
  for (const record of stdout.split(STASH_RECORD)) {
    const trimmed = record.trim()
    if (!trimmed) continue
    const [hash, ref, createdAt, ...rest] = trimmed.split(STASH_FIELD)
    if (!hash || !ref || !createdAt) continue
    const { branch, message } = splitStashMessage(rest.join(STASH_FIELD))
    const parsed = new Date(createdAt)
    stashes.push({
      hash,
      ref,
      message,
      branch,
      createdAt: Number.isNaN(parsed.getTime()) ? createdAt : parsed.toISOString(),
    })
  }
  return stashes
}

/** Loads the repository's stashes, newest first. */
export async function loadStashes(
  repositoryId: RepositoryId,
  repositoryPath: string,
): Promise<Stash[]> {
  const result = await runGit('stash-list', repositoryId, repositoryPath, STASH_LIST_ARGS)
  if (result.state === 'error') throw new Error(result.error.message)
  return parseStashList(result.data)
}

/**
 * Stashes only the currently staged changes (`git stash push --staged`),
 * leaving unstaged and untracked work in the working tree.
 */
export function stashStagedChanges(
  repositoryId: RepositoryId,
  repositoryPath: string,
  message?: string,
): Promise<OperationResult<string>> {
  const args = ['stash', 'push', '--staged']
  if (message?.trim()) args.push('-m', message.trim())
  return runGit('stash-push', repositoryId, repositoryPath, args)
}

/** Restores a stash into the working tree, keeping it in the stash list. */
export function applyStash(
  repositoryId: RepositoryId,
  repositoryPath: string,
  ref: string,
): Promise<OperationResult<string>> {
  // `--` keeps the selector from being parsed as an option; Rust also
  // validates `stash@{n}` before spawning (see `validate_stash_ref`).
  return runGit('stash-apply', repositoryId, repositoryPath, ['stash', 'apply', '--', ref])
}

/** Deletes a stash from the stash list. */
export function dropStash(
  repositoryId: RepositoryId,
  repositoryPath: string,
  ref: string,
): Promise<OperationResult<string>> {
  return runGit('stash-drop', repositoryId, repositoryPath, ['stash', 'drop', '--', ref])
}
