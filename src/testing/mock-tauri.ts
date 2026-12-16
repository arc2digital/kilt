/**
 * Global Tauri IPC mock.
 *
 * The real `src/lib/tauri.ts` requires a Tauri webview (`invoke` over IPC),
 * which does not exist under test. This setup file mocks the whole module
 * once for every test file; individual tests override return values with
 * `vi.mocked(...)` and `beforeEach`.
 */
import { vi } from 'vitest'

vi.mock('../lib/tauri', () => {
  let workspaceWriteQueue: Promise<void> = Promise.resolve()

  return ({
  executeGit: vi.fn(),
  openFileWithDefaultApp: vi.fn(),
  showInFinder: vi.fn(),
  cancelGit: vi.fn(),
  gitSwitch: vi.fn(),
  gitStatus: vi.fn(),
  gitHistory: vi.fn(),
  gitGraph: vi.fn(),
  gitBranches: vi.fn(),
  gitBaseBranch: vi.fn(),
  gitFileHistory: vi.fn(),
  gitCheckout: vi.fn(),
  gitBranchCreate: vi.fn(),
  gitFetch: vi.fn(),
  gitPull: vi.fn(),
  gitPush: vi.fn(),
  gitMerge: vi.fn(),
  gitRebase: vi.fn(),
  gitAmendCommitMessage: vi.fn(),
  gitMergeAbort: vi.fn(),
  gitOperationAbort: vi.fn(),
  gitAheadBehind: vi.fn(),
  gitApply: vi.fn(),
  gitThreeWay: vi.fn(),
  gitFileImageSides: vi.fn(),
  loadWorkspace: vi.fn(),
  saveWorkspace: vi.fn(),
  serializeWorkspaceWrite: <T>(write: () => Promise<T>): Promise<T> => {
    const operation = workspaceWriteQueue.then(write, write)
    workspaceWriteQueue = operation.then(() => undefined, () => undefined)
    return operation
  },
  pickRepositoryFolder: vi.fn(),
  validateRepository: vi.fn(),
  gitExecutableState: vi.fn(),
  gitRemoteInfo: vi.fn(),
  })
})
