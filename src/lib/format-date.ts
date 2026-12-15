/**
 * Locale-aware date formatting for commit/stash timestamps.
 *
 * Uses the runtime locale (`undefined`) so display follows the host environment.
 * Invalid input is returned unchanged so callers can keep rendering the raw value.
 */

const SHORT_DATE: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }

function parseTimestamp(value: string): Date | null {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** Compact list-row date, e.g. "Oct 25". */
export function formatDateShort(value: string): string {
  const date = parseTimestamp(value)
  return date ? date.toLocaleDateString(undefined, SHORT_DATE) : value
}

/** Full date + time for detail surfaces, e.g. "10/25/2026, 3:11:23 PM". */
export function formatDateTime(value: string): string {
  const date = parseTimestamp(value)
  return date ? date.toLocaleString() : value
}
