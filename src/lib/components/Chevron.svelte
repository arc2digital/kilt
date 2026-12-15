<!--
  Disclosure chevron shared by the console toggle and the repository group
  headers.

  It is a square SVG rather than a `⌄` glyph so that the box it occupies is
  always centred in its container and the rotation pivots on the icon's own
  centre. A text glyph gets neither: its ink depends on the active font's
  metrics, and `rotate()` on an inline box pivots on the line box, not on the
  mark. The path is drawn inside a 24x24 viewBox with its ink spanning
  x 6..18 and y 9..15, so the geometric centre is the viewBox centre.
-->
<script lang="ts">
  let {
    class: className = '',
    collapsed = false,
    size = 14,
  }: {
    /** Extra class names for the host element. */
    class?: string
    /** Rotates the chevron into its closed position. */
    collapsed?: boolean
    /** Edge length of the square box, in pixels. */
    size?: number
  } = $props()
</script>

<svg
  class="chevron {className}"
  class:collapsed
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="2"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
  focusable="false"
>
  <path d="M6 9 12 15 18 9" />
</svg>
