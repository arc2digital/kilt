/**
 * Extension-based image detection for Diff panel previews (#4).
 *
 * The Diff tab only offers image sides for these extensions. Non-image binaries
 * keep the textual "Binary files differ" path.
 *
 * SVG is intentionally excluded: untrusted `data:image/svg+xml` previews are a
 * residual XSS risk if a platform mishandles SVG-in-`<img>` (#13).
 */

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
}

/** Lowercase extension without the leading dot, or `null` when there is none. */
function extensionOf(filePath: string): string | null {
  const base = filePath.split(/[/\\]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return null
  return base.slice(dot + 1).toLowerCase()
}

/** `true` when the path's extension is a Diff-panel previewable image. */
export function isImagePath(filePath: string): boolean {
  const ext = extensionOf(filePath)
  return ext !== null && Object.prototype.hasOwnProperty.call(IMAGE_MIME_BY_EXT, ext)
}

/** MIME type for a known image path, or `null` when the path is not an image. */
export function mimeForImagePath(filePath: string): string | null {
  const ext = extensionOf(filePath)
  if (ext === null) return null
  return IMAGE_MIME_BY_EXT[ext] ?? null
}
