/**
 * Rules for the sanitized tree published to arc2digital/kilt.
 * Private history stays on geoidesic; only this filtered tree is committed publicly.
 */

/** Top-level paths that must never appear on the public org repo. */
export const PUBLIC_EXPORT_EXCLUDES = [
  'ai-harness',
  '.github',
  'AGENTS.md',
  'plans',
  'repo',
  'node_modules',
  'dist',
  'builds',
  'src-tauri/target',
  '.git',
  '.DS_Store',
] as const

/**
 * Returns true when `relativePath` (posix, no leading slash) should be omitted
 * from the public export.
 */
export function isExcludedFromPublicExport(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!normalized || normalized === '.') return false
  return PUBLIC_EXPORT_EXCLUDES.some((rule) => {
    if (normalized === rule) return true
    if (normalized.startsWith(`${rule}/`)) return true
    return false
  })
}
