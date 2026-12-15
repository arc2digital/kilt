import { describe, expect, it } from 'vitest'
import { formatDateShort, formatDateTime } from './format-date'

const ISO = '2026-10-25T15:11:23Z'

describe('formatDateShort', () => {
  it('formats with the runtime locale short date', () => {
    expect(formatDateShort(ISO)).toBe(
      new Date(ISO).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
    )
  })

  it('returns invalid input unchanged', () => {
    expect(formatDateShort('not-a-date')).toBe('not-a-date')
  })
})

describe('formatDateTime', () => {
  it('formats with the runtime locale date-time', () => {
    expect(formatDateTime(ISO)).toBe(new Date(ISO).toLocaleString())
  })

  it('returns invalid input unchanged', () => {
    expect(formatDateTime('not-a-date')).toBe('not-a-date')
  })
})
