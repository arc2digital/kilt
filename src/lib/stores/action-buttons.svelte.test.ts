import { beforeEach, describe, expect, it } from 'vitest'
import { actionButtonStore } from './action-buttons.svelte'

describe('actionButtonStore', () => {
  beforeEach(() => actionButtonStore.clear())

  it('sets and clears the active action for a repository', () => {
    const token = actionButtonStore.start('repo-1', 'pull')

    expect(token).not.toBeNull()
    expect(actionButtonStore.activeFor('repo-1')).toEqual({ action: 'pull', token, phase: 'running' })

    actionButtonStore.finish('repo-1', token!)

    expect(actionButtonStore.activeFor('repo-1')).toBeNull()
  })

  it('records pointer press before the operation starts', () => {
    const token = actionButtonStore.press('repo-1', 'pull')

    expect(token).not.toBeNull()
    expect(actionButtonStore.activeFor('repo-1')).toEqual({ action: 'pull', token, phase: 'pressed' })

    expect(actionButtonStore.start('repo-1', 'pull')).toBe(token)
    expect(actionButtonStore.activeFor('repo-1')?.phase).toBe('running')
  })

  it('cancels a pointer press without starting an operation', () => {
    actionButtonStore.press('repo-1', 'pull')
    actionButtonStore.cancelPress('repo-1', 'pull')

    expect(actionButtonStore.activeFor('repo-1')).toBeNull()
  })

  it('ignores duplicate starts while an action is already running', () => {
    const firstToken = actionButtonStore.start('repo-1', 'pull')
    const secondToken = actionButtonStore.start('repo-1', 'push')

    expect(secondToken).toBeNull()
    expect(actionButtonStore.activeFor('repo-1')).toEqual({ action: 'pull', token: firstToken, phase: 'running' })
  })

  it('tracks actions independently per repository', () => {
    const token = actionButtonStore.start('repo-1', 'fetch')
    expect(token).not.toBeNull()
    actionButtonStore.start('repo-2', 'push')

    actionButtonStore.finish('repo-1', token!)

    expect(actionButtonStore.activeFor('repo-1')).toBeNull()
    expect(actionButtonStore.activeFor('repo-2')?.action).toBe('push')
  })
})