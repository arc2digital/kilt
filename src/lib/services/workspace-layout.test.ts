import { describe, expect, it } from 'vitest'
import {
  CENTER_MIN_WIDTH,
  COLLAPSED_SIDEBAR_WIDTH,
  availableShellWidth,
  fitSidebarsAroundCenter,
  sidebarFootprint,
} from './workspace-layout'

describe('sidebarFootprint', () => {
  it('counts a divider alongside an expanded sidebar only', () => {
    expect(sidebarFootprint({ width: 254, collapsed: false })).toBe(258)
    expect(sidebarFootprint({ width: 254, collapsed: true })).toBe(COLLAPSED_SIDEBAR_WIDTH)
  })
})

describe('fitSidebarsAroundCenter', () => {
  const leftMin = 180
  const rightMin = 180

  it('leaves a roomy window untouched', () => {
    expect(fitSidebarsAroundCenter({
      left: { width: 254, collapsed: false },
      right: { width: 224, collapsed: false },
      availableWidth: 1600,
      leftMin,
      rightMin,
    })).toEqual({ leftWidth: 254, rightWidth: 224, adjusted: false })
  })

  it('reclaims sidebar width until the center reaches its minimum', () => {
    const result = fitSidebarsAroundCenter({
      left: { width: 440, collapsed: false },
      right: { width: 850, collapsed: false },
      availableWidth: 1000,
      leftMin,
      rightMin,
    })

    // 440 + 850 + two dividers leaves the center 0px; it needs CENTER_MIN_WIDTH
    // back, so 1072px total has to come out of the sidebars.
    expect(sidebarFootprint({ width: result.leftWidth, collapsed: false })
      + sidebarFootprint({ width: result.rightWidth, collapsed: false })
      + CENTER_MIN_WIDTH).toBe(1000)
    expect(result.adjusted).toBe(true)
    expect(result.leftWidth).toBeLessThanOrEqual(440)
    expect(result.rightWidth).toBeLessThanOrEqual(850)
  })

  it('never grows a sidebar, so a deliberate wide drag survives a later resize', () => {
    const result = fitSidebarsAroundCenter({
      left: { width: 200, collapsed: false },
      right: { width: 200, collapsed: false },
      availableWidth: 1600,
      leftMin,
      rightMin,
    })

    expect(result).toEqual({ leftWidth: 200, rightWidth: 200, adjusted: false })
  })

  it('shrinks in proportion to each sidebar’s slack above its own minimum', () => {
    const result = fitSidebarsAroundCenter({
      left: { width: 440, collapsed: false },
      right: { width: 240, collapsed: false },
      availableWidth: 900,
      leftMin,
      rightMin,
    })

    // Left has 260px of slack, right has 60px, so left gives up ~4.3x as much.
    expect(440 - result.leftWidth).toBeGreaterThan(240 - result.rightWidth)
    expect(result.rightWidth).toBeGreaterThanOrEqual(rightMin)
  })

  it('parks both sidebars at their minimums instead of overflowing the row', () => {
    const result = fitSidebarsAroundCenter({
      left: { width: 440, collapsed: false },
      right: { width: 850, collapsed: false },
      availableWidth: 600,
      leftMin,
      rightMin,
    })

    expect(result.leftWidth).toBe(leftMin)
    expect(result.rightWidth).toBe(rightMin)
    expect(sidebarFootprint({ width: result.leftWidth, collapsed: false })
      + sidebarFootprint({ width: result.rightWidth, collapsed: false })).toBeLessThan(600)
  })

  it('counts a collapsed sidebar as its narrow rail, not zero', () => {
    const result = fitSidebarsAroundCenter({
      left: { width: 254, collapsed: true },
      right: { width: 850, collapsed: false },
      availableWidth: 700,
      leftMin,
      rightMin,
    })

    // Left cannot be widened back out; the 36px rail still occupies the row.
    expect(result.leftWidth).toBe(254)
    expect(sidebarFootprint({ width: result.leftWidth, collapsed: true })
      + sidebarFootprint({ width: result.rightWidth, collapsed: false })
      + CENTER_MIN_WIDTH).toBeGreaterThanOrEqual(700)
  })

  it('does nothing when both sidebars are collapsed', () => {
    expect(fitSidebarsAroundCenter({
      left: { width: 254, collapsed: true },
      right: { width: 224, collapsed: true },
      availableWidth: 500,
      leftMin,
      rightMin,
    })).toEqual({ leftWidth: 254, rightWidth: 224, adjusted: false })
  })

  it('honours a caller-supplied center minimum', () => {
    const result = fitSidebarsAroundCenter({
      left: { width: 440, collapsed: false },
      right: { width: 440, collapsed: false },
      availableWidth: 900,
      leftMin,
      rightMin,
      centerMin: 300,
    })

    expect(sidebarFootprint({ width: result.leftWidth, collapsed: false })
      + sidebarFootprint({ width: result.rightWidth, collapsed: false })
      + 300).toBe(900)
  })
})

describe('availableShellWidth', () => {
  it('reports the window width when the shell is unscaled', () => {
    expect(availableShellWidth(1440, 0)).toBe(1440)
  })

  it('divides out zoom, matching `.app-shell` sizing itself as 100vw / scale', () => {
    // At 140% the shell lays out in 1440 / 1.4 = 1028.57px of CSS pixels.
    expect(availableShellWidth(1440, 40)).toBeCloseTo(1028.571, 3)
    expect(availableShellWidth(1440, -50)).toBeCloseTo(2880, 3)
  })

  it('never returns a negative width', () => {
    expect(availableShellWidth(-10, 0)).toBe(0)
  })
})
