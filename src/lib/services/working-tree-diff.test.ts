import { describe, expect, it } from 'vitest'
import { resolveWorkingTreeDiffSelection } from './working-tree-diff'

describe('resolveWorkingTreeDiffSelection', () => {
  it('closes the diff when the file has no staged or unstaged change', () => {
    expect(resolveWorkingTreeDiffSelection(
      { filePath: 'src/app.ts', staged: true },
      { staged: [], unstaged: [], untracked: [] },
    )).toBeNull()
  })

  it('keeps a selected unstaged diff on the unstaged side when both sides exist', () => {
    expect(resolveWorkingTreeDiffSelection(
      { filePath: 'src/app.ts', staged: false },
      { staged: [{ path: 'src/app.ts' }], unstaged: [{ path: 'src/app.ts' }], untracked: [] },
    )).toEqual({ filePath: 'src/app.ts', staged: false, untracked: false })
  })

  it('moves an unstaged selection to staged when staging removes the worktree change', () => {
    expect(resolveWorkingTreeDiffSelection(
      { filePath: 'src/app.ts', staged: false },
      { staged: [{ path: 'src/app.ts' }], unstaged: [], untracked: [] },
    )).toEqual({ filePath: 'src/app.ts', staged: true, untracked: false })
  })

  it('keeps an existing staged selection staged when an unstaged change remains', () => {
    expect(resolveWorkingTreeDiffSelection(
      { filePath: 'src/app.ts', staged: true },
      { staged: [{ path: 'src/app.ts' }], unstaged: [{ path: 'src/app.ts' }], untracked: [] },
    )).toEqual({ filePath: 'src/app.ts', staged: true, untracked: false })
  })
})
