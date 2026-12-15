import { describe, expect, it } from 'vitest'
import { isImagePath, mimeForImagePath } from './image-path'

describe('isImagePath', () => {
  it('accepts common image extensions case-insensitively', () => {
    expect(isImagePath('logo.png')).toBe(true)
    expect(isImagePath('assets/Photo.JPG')).toBe(true)
    expect(isImagePath('icon.JPEG')).toBe(true)
    expect(isImagePath('a.gif')).toBe(true)
    expect(isImagePath('b.webp')).toBe(true)
    expect(isImagePath('c.bmp')).toBe(true)
    expect(isImagePath('d.svg')).toBe(true)
    expect(isImagePath('e.ico')).toBe(true)
    expect(isImagePath('f.avif')).toBe(true)
  })

  it('rejects non-image paths', () => {
    expect(isImagePath('src/App.svelte')).toBe(false)
    expect(isImagePath('readme.md')).toBe(false)
    expect(isImagePath('archive.tar.gz')).toBe(false)
    expect(isImagePath('logo.png.txt')).toBe(false)
    expect(isImagePath('')).toBe(false)
  })
})

describe('mimeForImagePath', () => {
  it('returns the MIME type for known extensions', () => {
    expect(mimeForImagePath('a.png')).toBe('image/png')
    expect(mimeForImagePath('a.JPG')).toBe('image/jpeg')
    expect(mimeForImagePath('a.jpeg')).toBe('image/jpeg')
    expect(mimeForImagePath('a.gif')).toBe('image/gif')
    expect(mimeForImagePath('a.webp')).toBe('image/webp')
    expect(mimeForImagePath('a.bmp')).toBe('image/bmp')
    expect(mimeForImagePath('a.svg')).toBe('image/svg+xml')
    expect(mimeForImagePath('a.ico')).toBe('image/x-icon')
    expect(mimeForImagePath('a.avif')).toBe('image/avif')
  })

  it('returns null for non-image paths', () => {
    expect(mimeForImagePath('a.txt')).toBe(null)
  })
})
