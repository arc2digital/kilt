import type { RepositoryId } from '../types'

type ExpandedCommitMessage = {
  commitHash: string
  message: string
}

function createCommitMessageStore() {
  let messages = $state<Record<RepositoryId, ExpandedCommitMessage | undefined>>({})

  function set(repositoryId: RepositoryId, commitHash: string, message: string): void {
    messages[repositoryId] = { commitHash, message }
  }

  function clear(repositoryId: RepositoryId, commitHash: string): void {
    if (messages[repositoryId]?.commitHash === commitHash) delete messages[repositoryId]
  }

  function forRepository(repositoryId: RepositoryId): ExpandedCommitMessage | null {
    return messages[repositoryId] ?? null
  }

  return { set, clear, forRepository }
}

export const commitMessageStore = createCommitMessageStore()
