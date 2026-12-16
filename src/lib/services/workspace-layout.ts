/**
 * Pure layout math for the three-column workspace shell.
 *
 * The center panel is the only surface that must stay usable when the window
 * is narrow or `--ui-scale` shrinks the shell, so the sidebars are treated as
 * the flexible part of the row: `fitSidebarsAroundCenter` shrinks them toward
 * their own minimums until the center panel gets its target width back.
 * This is temporary geometry fitting only — sidebars have no persisted max
 * width; a deliberate wide drag must survive later window resizes that leave
 * enough room again (the fitter never grows a sidebar).
 *
 * Kept out of `App.svelte` so the arithmetic is unit-testable without a DOM.
 */

/** Width the two dividers add to the row while both sidebars are expanded. */
export const SIDEBAR_DIVIDER_WIDTH = 4

/** Column width used for a collapsed sidebar (its expand affordance). */
export const COLLAPSED_SIDEBAR_WIDTH = 36

/** Target width for the center panel before the sidebars give up space. */
export const CENTER_MIN_WIDTH = 420

export type SidebarLayout = {
  width: number
  collapsed: boolean
}

export type SidebarFitInput = {
  left: SidebarLayout
  right: SidebarLayout
  /** Row width available to the layout, in the shell's own CSS pixels. */
  availableWidth: number
  leftMin: number
  rightMin: number
  centerMin?: number
}

export type SidebarFitResult = {
  leftWidth: number
  rightWidth: number
  /** True when at least one sidebar had to give width back. */
  adjusted: boolean
}

/** Width a sidebar plus its divider currently occupies in the grid row. */
export function sidebarFootprint(layout: SidebarLayout): number {
  return layout.collapsed
    ? COLLAPSED_SIDEBAR_WIDTH
    : layout.width + SIDEBAR_DIVIDER_WIDTH
}

/**
 * Shrinks the expanded sidebars, in proportion to their slack above their own
 * minimum, until the center panel reaches `centerMin`.
 *
 * A collapsed sidebar is never widened. On windows too small to satisfy both
 * sidebar minimums and the center minimum, every sidebar is parked at its
 * minimum and the center panel is allowed to fall below its target rather than
 * pushing the row into overflow.
 */
export function fitSidebarsAroundCenter(input: SidebarFitInput): SidebarFitResult {
  const centerMin = input.centerMin ?? CENTER_MIN_WIDTH
  const leftWidth = input.left.collapsed ? 0 : input.left.width
  const rightWidth = input.right.collapsed ? 0 : input.right.width

  const occupied = sidebarFootprint(input.left) + sidebarFootprint(input.right)
  const overflow = occupied + centerMin - input.availableWidth
  if (overflow <= 0 || leftWidth === 0 && rightWidth === 0) {
    return {
      leftWidth: input.left.width,
      rightWidth: input.right.width,
      adjusted: false,
    }
  }

  const leftSlack = Math.max(0, leftWidth - input.leftMin)
  const rightSlack = Math.max(0, rightWidth - input.rightMin)
  const totalSlack = leftSlack + rightSlack
  if (totalSlack === 0) {
    return {
      leftWidth: input.left.width,
      rightWidth: input.right.width,
      adjusted: false,
    }
  }

  const reclaimed = Math.min(overflow, totalSlack)
  const leftReclaimed = reclaimed * (leftSlack / totalSlack)
  const rightReclaimed = reclaimed - leftReclaimed

  const nextLeft = input.left.collapsed ? input.left.width : Math.max(input.leftMin, leftWidth - leftReclaimed)
  const nextRight = input.right.collapsed ? input.right.width : Math.max(input.rightMin, rightWidth - rightReclaimed)

  return {
    leftWidth: nextLeft,
    rightWidth: nextRight,
    adjusted: nextLeft !== input.left.width || nextRight !== input.right.width,
  }
}

/**
 * Row width available to the layout.
 *
 * `.app-shell` scales itself by `--ui-scale` and sizes itself as
 * `100vw / --ui-scale`, so the window's device pixels divided by the zoom
 * factor is the width the grid actually lays out in.
 */
export function availableShellWidth(windowWidth: number, uiScalePercent: number): number {
  const scale = (100 + uiScalePercent) / 100
  if (!Number.isFinite(scale) || scale <= 0) return Math.max(0, windowWidth)
  return Math.max(0, windowWidth / scale)
}
