export type WorkingTreeDiffSelection = {
  filePath: string
  staged?: boolean
  untracked?: boolean
}

type StatusChange = {
  path: string
}

type WorkingTreeStatus = {
  staged: StatusChange[]
  unstaged: StatusChange[]
  untracked: StatusChange[]
}

/**
 * Resolves the side of a working-tree diff that should remain selected after
 * Git status changes. Returning null means the file no longer has a diff.
 */
export function resolveWorkingTreeDiffSelection(
  diff: WorkingTreeDiffSelection,
  status: WorkingTreeStatus,
): WorkingTreeDiffSelection | null {
  const staged = status.staged.some((change) => change.path === diff.filePath)
  const unstaged = status.unstaged.some((change) => change.path === diff.filePath)
  const untracked = status.untracked.some((change) => change.path === diff.filePath)

  if (!staged && !unstaged && !untracked) return null

  const nextStaged = diff.staged ? staged : !unstaged && staged
  return {
    filePath: diff.filePath,
    staged: nextStaged,
    untracked: !nextStaged && untracked,
  }
}
