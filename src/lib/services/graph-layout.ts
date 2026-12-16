import type { Commit } from '../types'

export type GraphNode = { commit: Commit; row: number; lane: number }
export type GraphEdge = { child: GraphNode; parent: GraphNode; colorLane: number }
export type CommitGraphLayout = { nodes: GraphNode[]; edges: GraphEdge[]; laneCount: number }

const PALETTE_SIZE = 5

/** Assigns explicit lanes and parent edges for newest-first commit history. */
export function layoutCommitGraph(commits: Commit[]): CommitGraphLayout {
  const laneHashes: Array<string | null> = []
  const laneByHash = new Map<string, number>()
  const nodes: GraphNode[] = []
  const commitByHash = new Map(commits.map((commit) => [commit.hash, commit]))

  const reserve = (hash: string, preferred?: number): number => {
    const existing = laneByHash.get(hash)
    if (existing !== undefined) return existing
    let lane = preferred !== undefined && laneHashes[preferred] == null
      ? preferred
      : laneHashes.findIndex((value) => value == null)
    if (lane < 0) lane = laneHashes.length
    laneHashes[lane] = hash
    laneByHash.set(hash, lane)
    return lane
  }

  for (const [row, commit] of commits.entries()) {
    const lane = reserve(commit.hash)
    laneHashes[lane] = null
    laneByHash.delete(commit.hash)
    const node = { commit, row, lane }
    nodes.push(node)

    const parents = commit.parents.filter((hash) => commitByHash.has(hash))
    parents.forEach((parentHash, parentIndex) => {
      const parentLane = laneByHash.has(parentHash)
        ? laneByHash.get(parentHash)!
        : reserve(parentHash, parentIndex === 0 ? lane : undefined)
      // This is an expectation for the later parent row, not an occupied
      // commit. Keep its lane reserved so another edge cannot claim it.
      laneHashes[parentLane] = parentHash
    })
  }

  const nodesByHash = new Map(nodes.map((node) => [node.commit.hash, node]))
  const edges: GraphEdge[] = []
  for (const child of nodes) {
    for (const parentHash of child.commit.parents) {
      const parent = nodesByHash.get(parentHash)
      if (parent) edges.push({ child, parent, colorLane: child.lane % PALETTE_SIZE })
    }
  }

  return { nodes, edges, laneCount: Math.max(1, laneHashes.length) }
}
