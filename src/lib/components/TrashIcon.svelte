<!--
  Destructive-action trash can shared by the repository remove button, the
  repository remove dialog mark, and the stash row delete button.

  It is an SVG rather than a `🗑` glyph for the same reason `Chevron.svelte` is
  one: a colour-emoji trash can renders as a filled, shaded, platform-dependent
  picture that ignores `color`, so it cannot be tinted to match the muted red
  destructive treatment, and its ink shifts with the active font's metrics. A
  stroked outline on a fixed square box stays consistent everywhere and inherits
  `currentColor`, so hover, focus, and disabled states all come from the parent
  button's `color`.

  The path is drawn inside a 24x24 viewBox and stroked (not filled) with
  `stroke-width` 1.6 to match the weight of the surrounding icon set. Callers
  size the box with the `size` prop; CSS on the parent may override it.
-->
<script lang="ts">
  let {
    class: className = '',
    size = 15,
  }: {
    /** Extra class names for the host element. */
    class?: string
    /** Edge length of the square box, in pixels. */
    size?: number
  } = $props()
</script>

<svg
  class="trash-icon {className}"
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.6"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
  focusable="false"
>
  <path d="M4 7h16M9 7V4h6v3m3 0-.8 13H6.8L6 7m4 4v5m4-5v5" />
</svg>
