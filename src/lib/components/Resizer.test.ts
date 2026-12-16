import { fireEvent, render, screen } from '@testing-library/svelte'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import Resizer from './Resizer.svelte'

describe('Resizer', () => {
  it('commits a resized width when keyboard resizing ends', async () => {
    const user = userEvent.setup()
    const onresize = vi.fn()
    const onresizeend = vi.fn()
    render(Resizer, { props: { ariaLabel: 'Resize sidebar', onresize, onresizeend } })

    await user.tab()
    await user.keyboard('{ArrowRight}')

    expect(onresize).toHaveBeenCalledWith(12)
    expect(onresizeend).toHaveBeenCalledOnce()
  })

  it('reports pointer deltas and commits on pointerup', async () => {
    const onresize = vi.fn()
    const onresizeend = vi.fn()
    const { container } = render(Resizer, { props: { ariaLabel: 'Resize sidebar', onresize, onresizeend } })
    const separator = container.querySelector('[role="separator"]')!
    Object.defineProperty(separator, 'setPointerCapture', { value: vi.fn() })
    Object.defineProperty(separator, 'releasePointerCapture', { value: vi.fn() })

    await fireEvent.pointerDown(separator, { pointerId: 1, clientX: 100 })
    await fireEvent.pointerMove(separator, { pointerId: 1, clientX: 130 })
    await fireEvent.pointerUp(separator, { pointerId: 1, clientX: 130 })

    expect(onresize).toHaveBeenCalledWith(30)
    expect(onresizeend).toHaveBeenCalledOnce()
  })

  it('commits when pointer capture is lost during a drag', async () => {
    const onresize = vi.fn()
    const onresizeend = vi.fn()
    const { container } = render(Resizer, { props: { ariaLabel: 'Resize sidebar', onresize, onresizeend } })
    const separator = container.querySelector('[role="separator"]')!
    Object.defineProperty(separator, 'setPointerCapture', { value: vi.fn() })

    await fireEvent.pointerDown(separator, { pointerId: 1, clientX: 100 })
    await fireEvent.lostPointerCapture(separator, { pointerId: 1, clientX: 100 })

    expect(onresizeend).toHaveBeenCalledOnce()
  })

  it('uses the horizontal arrow keys for the console divider', async () => {
    const user = userEvent.setup()
    const onresize = vi.fn()
    const onresizeend = vi.fn()
    render(Resizer, { props: { orientation: 'horizontal', ariaLabel: 'Resize console panel', step: 8, onresize, onresizeend } })

    await user.tab()
    await user.keyboard('{ArrowUp}')

    expect(onresize).toHaveBeenCalledWith(8)
    expect(onresizeend).toHaveBeenCalledOnce()
  })

  it('reports vertical pointer movement for horizontal console resizing', async () => {
    const onresize = vi.fn()
    const onresizeend = vi.fn()
    const { container } = render(Resizer, { props: { orientation: 'horizontal', ariaLabel: 'Resize console panel', onresize, onresizeend } })
    const separator = container.querySelector('[role="separator"]')!
    Object.defineProperty(separator, 'setPointerCapture', { value: vi.fn() })
    Object.defineProperty(separator, 'hasPointerCapture', { value: () => false })

    await fireEvent.pointerDown(separator, { pointerId: 1, clientY: 300 })
    await fireEvent.pointerMove(separator, { pointerId: 1, clientY: 250 })
    await fireEvent.pointerUp(separator, { pointerId: 1, clientY: 250 })

    expect(onresize).toHaveBeenCalledWith(-50)
    expect(onresizeend).toHaveBeenCalledOnce()
  })
})