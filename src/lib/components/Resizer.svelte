<script lang="ts">
  /**
   * Drag handle that reports signed pixel deltas while dragging.
   * `orientation` describes the handle's own direction:
   *  - 'vertical': a tall handle that resizes a left/right panel (tracks X)
   *  - 'horizontal': a wide handle that resizes a top/bottom panel (tracks Y)
   */
  let {
    orientation = 'vertical',
    step = 12,
    ariaLabel,
    collapsed = false,
    onresize,
    onresizeend,
  }: {
    orientation?: 'vertical' | 'horizontal'
    step?: number
    ariaLabel?: string
    collapsed?: boolean
    onresize: (delta: number) => void
    onresizeend?: () => void | Promise<void>
  } = $props()

  let dragging = $state(false)
  let lastPosition = 0

  function onPointerDown(event: PointerEvent) {
    event.preventDefault()
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
    dragging = true
    lastPosition = orientation === 'vertical' ? event.clientX : event.clientY
    console.debug('[workspace-layout] divider drag started', { orientation, position: lastPosition })
  }

  function onLostPointerCapture(event: PointerEvent) {
    if (!dragging) return
    dragging = false
    console.debug('[workspace-layout] divider pointer capture lost; finishing drag', { orientation })
    void Promise.resolve(onresizeend?.()).then(
      () => console.debug('[workspace-layout] lost-capture completion callback resolved', { orientation }),
      (error: unknown) => console.error('[workspace-layout] lost-capture completion callback rejected', { orientation, error }),
    )
  }

  function onPointerMove(event: PointerEvent) {
    if (!dragging) return
    const position = orientation === 'vertical' ? event.clientX : event.clientY
    const delta = position - lastPosition
    if (delta !== 0) {
      lastPosition = position
      console.debug('[workspace-layout] divider drag delta', { orientation, delta, position })
      onresize(delta)
    }
  }

  function onPointerUp(event: PointerEvent) {
    if (!dragging) return
    dragging = false
    const target = event.currentTarget as HTMLElement
    if (target.hasPointerCapture?.(event.pointerId)) {
      target.releasePointerCapture(event.pointerId)
    }
    console.debug('[workspace-layout] divider drag ended', { orientation })
    void Promise.resolve(onresizeend?.()).then(
      () => console.debug('[workspace-layout] divider completion callback resolved', { orientation }),
      (error: unknown) => console.error('[workspace-layout] divider completion callback rejected', { orientation, error }),
    )
  }

  function onKeydown(event: KeyboardEvent) {
    const growKey = orientation === 'vertical' ? 'ArrowRight' : 'ArrowUp'
    const shrinkKey = orientation === 'vertical' ? 'ArrowLeft' : 'ArrowDown'
    if (event.key !== growKey && event.key !== shrinkKey) return
    event.preventDefault()
    const amount = step * (event.shiftKey ? 5 : 1)
    onresize(event.key === growKey ? amount : -amount)
    void Promise.resolve(onresizeend?.()).then(
      () => console.debug('[workspace-layout] keyboard resize completion callback resolved', { orientation }),
      (error: unknown) => console.error('[workspace-layout] keyboard resize completion callback rejected', { orientation, error }),
    )
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
  class="resizer {orientation}"
  class:dragging
  class:collapsed
  role="separator"
  aria-orientation={orientation === 'vertical' ? 'vertical' : 'horizontal'}
  aria-label={ariaLabel}
  tabindex="0"
  onpointerdown={onPointerDown}
  onpointermove={onPointerMove}
  onpointerup={onPointerUp}
  onpointercancel={onPointerUp}
  onlostpointercapture={onLostPointerCapture}
  onkeydown={onKeydown}
></div>
