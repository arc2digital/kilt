import { describe, expect, it } from 'vitest'
import type { Commit } from '../types'
import { layoutCommitGraph } from './graph-layout'

function commit(hash: string, parents: string[], refs: string[] = []): Commit {
  return {
    hash,
    shortHash: hash,
    parents,
    tags: [],
    subject: hash,
    body: null,
    authorName: 'Test',
    authorEmail: 'test@example.invalid',
    committedAt: '2026-09-30T00:00:00Z',
    refs,
  }
}

describe('layoutCommitGraph', () => {
  it('draws sibling branch tips into their shared parent, not into each other', () => {
    const commits = [
      commit('local', ['base'], ['main']),
      commit('remote', ['base'], ['origin/main']),
      commit('base', ['root']),
      commit('root', []),
    ]
    const graph = layoutCommitGraph(commits)
    const edgePairs = graph.edges.map(({ child, parent }) => [child.commit.hash, parent.commit.hash])

    expect(edgePairs).toContainEqual(['local', 'base'])
    expect(edgePairs).toContainEqual(['remote', 'base'])
    expect(edgePairs).not.toContainEqual(['local', 'remote'])
    expect(edgePairs).not.toContainEqual(['remote', 'local'])
    expect(graph.nodes.find(({ commit: item }) => item.hash === 'local')?.lane)
      .not.toBe(graph.nodes.find(({ commit: item }) => item.hash === 'remote')?.lane)
  })

  it('draws a merge commit to both parents', () => {
    const commits = [
      commit('merge', ['main-parent', 'feature-parent'], ['main']),
      commit('main-parent', ['base'], ['origin/main']),
      commit('feature-parent', ['base']),
      commit('base', []),
    ]
    const graph = layoutCommitGraph(commits)
    const mergeParents = graph.edges
      .filter(({ child }) => child.commit.hash === 'merge')
      .map(({ parent }) => parent.commit.hash)

    expect(mergeParents).toEqual(['main-parent', 'feature-parent'])
  })

  it('keeps a linear tagged commit in the same lane when another branch is visible', () => {
    const commits = [
      commit('head', ['4577be38'], ['main']),
      commit('side-tip', ['side-base'], ['origin/side']),
      commit('4577be38', ['base'], ['tag: v0.33.0']),
      commit('side-base', ['base']),
      commit('base', []),
    ]
    const graph = layoutCommitGraph(commits)
    const laneOf = (hash: string) => graph.nodes.find(({ commit: item }) => item.hash === hash)!.lane

    expect(laneOf('head')).toBe(laneOf('4577be38'))
    expect(laneOf('4577be38')).toBe(laneOf('base'))
  })
})
