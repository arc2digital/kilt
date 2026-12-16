import { render, screen } from '@testing-library/svelte'
import { describe, expect, it } from 'vitest'
import ImageDiffSides from './ImageDiffSides.svelte'

describe('ImageDiffSides', () => {
  it('renders old and new image previews', () => {
    render(ImageDiffSides, {
      props: {
        images: {
          old: { base64: 'b2xk', mime: 'image/png' },
          new: { base64: 'bmV3', mime: 'image/png' },
          oldTruncated: false,
          newTruncated: false,
        },
      },
    })

    expect(screen.getByRole('img', { name: 'Previous version' })).toHaveAttribute(
      'src',
      'data:image/png;base64,b2xk',
    )
    expect(screen.getByRole('img', { name: 'Current version' })).toHaveAttribute(
      'src',
      'data:image/png;base64,bmV3',
    )
  })

  it('labels a missing old side as Added', () => {
    render(ImageDiffSides, {
      props: {
        images: {
          old: null,
          new: { base64: 'bmV3', mime: 'image/png' },
          oldTruncated: false,
          newTruncated: false,
        },
      },
    })

    expect(screen.getByText('Added')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Current version' })).toBeInTheDocument()
  })

  it('labels a missing new side as Deleted', () => {
    render(ImageDiffSides, {
      props: {
        images: {
          old: { base64: 'b2xk', mime: 'image/png' },
          new: null,
          oldTruncated: false,
          newTruncated: false,
        },
      },
    })

    expect(screen.getByText('Deleted')).toBeInTheDocument()
  })

  it('reports an oversized new side without mis-labelling a present old side', () => {
    render(ImageDiffSides, {
      props: {
        images: {
          old: { base64: 'b2xk', mime: 'image/png' },
          new: null,
          oldTruncated: false,
          newTruncated: true,
        },
      },
    })

    expect(screen.getByRole('status')).toHaveTextContent('preview size limit')
    expect(screen.getByText('Too large to preview')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Previous version' })).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'Current version' })).not.toBeInTheDocument()
  })

  it('refuses SVG data-URL previews (#13)', () => {
    render(ImageDiffSides, {
      props: {
        images: {
          old: { base64: 'c3Zn', mime: 'image/svg+xml' },
          new: { base64: 'c3Zn', mime: 'image/svg+xml' },
          oldTruncated: false,
          newTruncated: false,
        },
      },
    })

    expect(screen.getAllByText('Preview unavailable')).toHaveLength(2)
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })
})
