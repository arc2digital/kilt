import type { RepositoryId } from '../types'

export type ActionButtonCommand = 'fetch' | 'pull' | 'push' | 'branch' | 'switch'

export type ActionButtonState = {
  action: ActionButtonCommand
  token: number
  phase: 'pressed' | 'running'
}

function createActionButtonStore() {
  let activeActions = $state<Record<RepositoryId, ActionButtonState>>({})
  let nextToken = 0

  function press(repositoryId: RepositoryId, action: ActionButtonCommand): number | null {
    console.log('[actionButtonStore] - press')
    if (activeActions[repositoryId]) return null
    const token = ++nextToken
    activeActions[repositoryId] = { action, token, phase: 'pressed' }
    return token
  }
  
  function start(repositoryId: RepositoryId, action: ActionButtonCommand): number | null {
    console.log('[actionButtonStore] - start')
    const current = activeActions[repositoryId]
    if (current) {
      if (current.action !== action || current.phase !== 'pressed') return null
      activeActions[repositoryId] = { ...current, phase: 'running' }
      return current.token
    }
    const token = ++nextToken
    activeActions[repositoryId] = { action, token, phase: 'running' }
    return token
  }
  
  function finish(repositoryId: RepositoryId, token: number): void {
    console.log('[actionButtonStore] - finish')
    if (activeActions[repositoryId]?.token !== token) return
    const next = { ...activeActions }
    delete next[repositoryId]
    activeActions = next
  }

  function activeFor(repositoryId: RepositoryId): ActionButtonState | null {
    return activeActions[repositoryId] ?? null
  }

  function clear(): void {
    activeActions = {}
  }

  function cancelPress(repositoryId: RepositoryId, action: ActionButtonCommand): void {
    if (activeActions[repositoryId]?.action !== action || activeActions[repositoryId]?.phase !== 'pressed') return
    const next = { ...activeActions }
    delete next[repositoryId]
    activeActions = next
  }

  return { activeFor, press, start, finish, cancelPress, clear }
}

export const actionButtonStore = createActionButtonStore()