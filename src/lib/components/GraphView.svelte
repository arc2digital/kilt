<script lang="ts">
  /**
  * Repository graph: parent-hash-derived lanes on the left and a matching
   * commit list on the right, split by a draggable divider. Refs render as
   * badges because the sidebar is too narrow for the library's own labels
   * and commit messages.
   */
  import type { Commit } from '../types'
  import { formatDateTime } from '../format-date'
  import { layoutCommitGraph } from '../services/graph-layout'
  import Resizer from './Resizer.svelte'

  let {
    commits,
    graphRatio = 30,
    onselect = () => {},
    oncontextmenu = () => {},
    selectedCommitHash = null,
    ongraphratiochange = () => {},
    ongraphratiochangeend = () => {},
  }: {
    commits: Commit[]
    graphRatio?: number
    onselect?: (commit: Commit) => void
    oncontextmenu?: (commit: Commit, event: MouseEvent) => void
    selectedCommitHash?: string | null
    ongraphratiochange?: (ratio: number) => void
    ongraphratiochangeend?: () => void
  } = $props()

  /** Maps a fork-point commit to the branch(es) that diverge from it. */
  function branchStartLabels(history: Commit[]): Map<string, string[]> {
    const byHash = new Map(history.map((commit) => [commit.hash, commit]))
    const tips = new Map<string, Commit>()
    for (const commit of history) {
      const refs = commit.refs.filter((ref) => !ref.startsWith('tag: '))
      const localRefs = refs.filter((ref) => !ref.includes('/'))
      for (const ref of localRefs.length ? localRefs : refs) {
        if (!tips.has(ref)) tips.set(ref, commit)
      }
    }

    function ancestors(tip: Commit): Map<string, number> {
      const distances = new Map<string, number>([[tip.hash, 0]])
      const pending = [tip]
      while (pending.length) {
        const current = pending.shift()!
        const distance = distances.get(current.hash)!
        for (const hash of current.parents) {
          const parent = byHash.get(hash)
          if (parent && !distances.has(hash)) {
            distances.set(hash, distance + 1)
            pending.push(parent)
          }
        }
      }
      return distances
    }

    const labels = new Map<string, Set<string>>()
    const branches = [...tips.entries()]
    const ancestry = new Map(branches.map(([name, tip]) => [name, ancestors(tip)]))
    for (let leftIndex = 0; leftIndex < branches.length; leftIndex++) {
      for (let rightIndex = leftIndex + 1; rightIndex < branches.length; rightIndex++) {
        const [leftName] = branches[leftIndex]
        const [rightName] = branches[rightIndex]
        const leftAncestors = ancestry.get(leftName)!
        const rightAncestors = ancestry.get(rightName)!
        let forkHash: string | null = null
        let bestDistance = Number.POSITIVE_INFINITY
        for (const [hash, leftDistance] of leftAncestors) {
          const rightDistance = rightAncestors.get(hash)
          if (rightDistance === undefined || leftDistance + rightDistance === 0) continue
          const score = leftDistance + rightDistance
          if (score < bestDistance) {
            bestDistance = score
            forkHash = hash
          }
        }
        if (!forkHash) continue
        const leftDistance = leftAncestors.get(forkHash)!
        const rightDistance = rightAncestors.get(forkHash)!
        // A branch fork is the nearest common ancestor. Show both branch
        // tips at that commit so the shared parent is visibly identified.
        const divergingBranches = [leftName, rightName]
        const atFork = labels.get(forkHash) ?? new Set<string>()
        divergingBranches.forEach((name) => atFork.add(name))
        labels.set(forkHash, atFork)
      }
    }
    return new Map([...labels].map(([hash, names]) => [hash, [...names].sort()]))
  }

  const graph = $derived(layoutCommitGraph(commits))
  const rowHeight = 28
  const laneWidth = 10
  const colors = ['#c6f36b', '#8da2c0', '#d88bff', '#ff9f68', '#6ee7d8']
  const graphWidth = $derived(Math.max(48, graph.laneCount * laneWidth + 12))
  const graphHeight = $derived(Math.max(rowHeight, commits.length * rowHeight))
  const nodeX = (lane: number) => 8 + lane * laneWidth
  const nodeY = (row: number) => row * rowHeight + rowHeight / 2
  /**
   * Orthogonal edge: vertical until the midpoint of the span, a short lateral
   * jog, then vertical into the parent. Corners are quadratic fillets so the
   * bend reads as a hard elbow instead of a spline, matching SourceTree.
   */
  const cornerRadius = 9
  const edgePath = (edge: (typeof graph.edges)[number]) => {
    const startX = nodeX(edge.child.lane)
    const endX = nodeX(edge.parent.lane)
    const startY = nodeY(edge.child.row)
    const endY = nodeY(edge.parent.row)
    if (startX === endX) return `M ${startX} ${startY} V ${endY}`
    // Leave room for both fillets; otherwise fall back to a plain elbow.
    const filletX = Math.min(cornerRadius, Math.abs(endX - startX) / 2)
    const filletY = Math.min(cornerRadius, Math.abs(endY - startY) / 2 - 2)
    if (filletX <= 0 || filletY <= 0) return `M ${startX} ${startY} V ${endY} L ${endX} ${endY}`
    const bendY = startY + (endY - startY) / 2
    const dirY = Math.sign(endY - startY)
    const dirX = Math.sign(endX - startX)
    return [
      `M ${startX} ${startY}`,
      `V ${bendY - dirY * filletY}`,
      `Q ${startX} ${bendY} ${startX + dirX * filletX} ${bendY}`,
      `H ${endX - dirX * filletX}`,
      `Q ${endX} ${bendY} ${endX} ${bendY + dirY * filletY}`,
      `V ${endY}`,
    ].join(' ')
  }

  /**
   * Gesture accumulator. Not `$state`: the painted width is the CSS variable,
   * and the workspace layout owns the persisted ratio. A local `$state` copy
   * that wrote the prop back over itself snapped the divider to the previous
   * frame on every move.
   */
  let appliedRatio = 30
  let graphElement: HTMLDivElement | undefined

  $effect(() => {
    appliedRatio = graphRatio
  })

  /** Lane column can shrink to a sliver; the drawing clips instead of flooring the track. */
  const GRAPH_MIN_PX = 16
  const GRAPH_MAX_PERCENT = 70

  function onRatioResize(delta: number) {
    const width = graphElement?.clientWidth ?? 0
    if (width <= 0) return
    const minPercent = Math.min(GRAPH_MAX_PERCENT, (GRAPH_MIN_PX / width) * 100)
    const next = Math.min(GRAPH_MAX_PERCENT, Math.max(minPercent, appliedRatio + (delta / width) * 100))
    if (next === appliedRatio) return
    appliedRatio = next
    // Paint in this event. Publishing the ratio as state here re-renders the
    // commit rows on every pointer move; the other splitters only write a
    // custom property until the drag ends.
    graphElement?.style.setProperty('--graph-ratio', `${next}fr`)
    graphElement?.style.setProperty('--commit-ratio', `${100 - next}fr`)
  }

  function commitRatio() {
    ongraphratiochange(appliedRatio)
    ongraphratiochangeend()
  }

  const branchStarts = $derived(branchStartLabels(commits))

  $effect(() => {
    if (!selectedCommitHash || typeof document === 'undefined') return
    queueMicrotask(() => {
      document.querySelector<HTMLElement>(`[data-commit-hash="${selectedCommitHash}"]`)?.scrollIntoView({ block: 'nearest' })
    })
  })
</script>

<div
  class="commit-graph"
  bind:this={graphElement}
  style:--graph-ratio="{graphRatio}fr"
  style:--commit-ratio="{100 - graphRatio}fr"
>
  <div class="commit-graph-canvas" style:height="{graphHeight}px" aria-label="Branch and merge lanes">
    <svg
      width={graphWidth}
      height={graphHeight}
      viewBox={`0 0 ${graphWidth} ${graphHeight}`}
      preserveAspectRatio="xMinYMid meet"
      role="img"
      aria-label="Commit parent graph"
    >
      {#each graph.edges as edge (`${edge.child.commit.hash}:${edge.parent.commit.hash}`)}
        <path class="commit-graph-edge" class:merge-edge={edge.child.commit.parents.length > 1} stroke={colors[edge.colorLane]} d={edgePath(edge)} />
      {/each}
      {#each graph.nodes as node (node.commit.hash)}
        <circle
          class="commit-graph-node"
          class:merge-node={node.commit.parents.length > 1}
          cx={nodeX(node.lane)}
          cy={nodeY(node.row)}
          r="5"
          fill={colors[node.lane % colors.length]}
        />
      {/each}
    </svg>
  </div>
  <Resizer
    orientation="vertical"
    step={6}
    ariaLabel="Resize graph lanes"
    onresize={onRatioResize}
    onresizeend={commitRatio}
  />
  <ul class="commit-graph-list" aria-label="Commits">
    {#each commits as commit (commit.hash)}
      <li>
        <button
          class="commit-graph-row"
          class:selected-commit={commit.hash === selectedCommitHash}
          data-commit-hash={commit.hash}
          onclick={(event) => {
            event.stopPropagation()
            console.log('[graph] commit row clicked', commit.hash)
            onselect(commit)
          }}
          oncontextmenu={(event) => {
            event.preventDefault()
            oncontextmenu(commit, event)
          }}
        >
          <span class="commit-graph-subject" title={commit.subject}>{commit.subject}</span>
          <span class="commit-graph-badges">
            {#each branchStarts.get(commit.hash) ?? [] as branch (branch)}
              <span class="graph-badge branch-source" title={`Shared fork point for ${branch}`}>⤴ {branch}</span>
            {/each}
            {#each commit.refs as ref (ref)}
              {#if ref.startsWith('tag: ')}
                <span class="graph-badge tag">{ref.slice(5)}</span>
              {:else}
                <span class="graph-badge branch" class:remote={ref.includes('/')}>{ref}</span>
              {/if}
            {/each}
            <span class="graph-badge hash">{commit.shortHash}</span>
          </span>
          <time class="commit-graph-date" datetime={commit.committedAt}>{formatDateTime(commit.committedAt)}</time>
        </button>
      </li>
    {/each}
  </ul>
</div>
