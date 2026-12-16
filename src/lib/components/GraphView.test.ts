import { fireEvent, render, screen } from '@testing-library/svelte'
import { describe, expect, it, vi } from 'vitest'
import type { Commit } from '../types'
import GraphView from './GraphView.svelte'

const commit: Commit = {
  hash: '0123456789abcdef0123456789abcdef01234567',
  shortHash: '0123456',
  parents: [],
  tags: [],
  subject: 'One commit',
  body: null,
  authorName: 'Tester',
  authorEmail: 'tester@example.com',
  committedAt: '2026-01-01T00:00:00Z',
  refs: [],
}

describe('GraphView', () => {
  it('splits the lanes and commits with custom properties on a shrinkable grid', () => {
    const { container } = render(GraphView, { props: { commits: [commit], graphRatio: 22 } })
    const graph = container.querySelector<HTMLElement>('.commit-graph')!
    const canvas = container.querySelector<HTMLElement>('.commit-graph-canvas')!
    const svg = container.querySelector<SVGSVGElement>('.commit-graph-canvas svg')!

    expect(graph.style.getPropertyValue('--graph-ratio')).toBe('22fr')
    expect(graph.style.getPropertyValue('--commit-ratio')).toBe('78fr')
    expect(graph.style.gridTemplateColumns).toBe('')
    expect(canvas.style.width).toBe('')
    // Left-anchored so a narrow lane column clips right lanes, not left.
    expect(svg.getAttribute('preserveAspectRatio')).toBe('xMinYMid meet')
  })

  it('drags the lane column below the old 15% floor and paints that width immediately', async () => {
    const ongraphratiochange = vi.fn()
    const ongraphratiochangeend = vi.fn()
    const { container } = render(GraphView, {
      props: { commits: [commit], graphRatio: 30, ongraphratiochange, ongraphratiochangeend },
    })
    const graph = container.querySelector<HTMLElement>('.commit-graph')!
    Object.defineProperty(graph, 'clientWidth', { configurable: true, value: 400 })
    const divider = screen.getByRole('separator', { name: 'Resize graph lanes' })
    Object.defineProperty(divider, 'setPointerCapture', { value: vi.fn() })
    Object.defineProperty(divider, 'releasePointerCapture', { value: vi.fn() })

    await fireEvent.pointerDown(divider, { pointerId: 1, clientX: 200 })
    await fireEvent.pointerMove(divider, { pointerId: 1, clientX: 0 })

    // 16px on a 400px panel is 4%. The track updates before the persisted ratio
    // does, and it must not snap back to the still-current 30% prop.
    expect(ongraphratiochange).not.toHaveBeenCalled()
    expect(graph.style.getPropertyValue('--graph-ratio')).toBe('4fr')
    expect(graph.style.getPropertyValue('--commit-ratio')).toBe('96fr')

    await fireEvent.pointerUp(divider, { pointerId: 1, clientX: 0 })
    expect(ongraphratiochange).toHaveBeenCalledWith(4)
    expect(ongraphratiochangeend).toHaveBeenCalledOnce()
  })
})
