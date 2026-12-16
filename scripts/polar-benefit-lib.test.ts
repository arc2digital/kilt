import { describe, expect, it } from 'vitest'
import {
  isPlaceholderBenefitFileName,
  planBenefitFilesAfterUpload,
} from './polar-benefit-lib.ts'

describe('planBenefitFilesAfterUpload', () => {
  it('keeps prior ids but archives them when new installers arrive', () => {
    expect(planBenefitFilesAfterUpload(['old-a', 'old-b'], ['new-1', 'new-2'])).toEqual({
      files: ['old-a', 'old-b', 'new-1', 'new-2'],
      archived: { 'old-a': true, 'old-b': true },
    })
  })

  it('re-enables a file id if it is uploaded again', () => {
    expect(
      planBenefitFilesAfterUpload(['keep', 'stale'], ['keep', 'fresh'], { keep: true, stale: true }),
    ).toEqual({
      files: ['keep', 'stale', 'fresh'],
      archived: { stale: true },
    })
  })
})

describe('isPlaceholderBenefitFileName', () => {
  it('matches pending / txt placeholders', () => {
    expect(isPlaceholderBenefitFileName('KILT-INSTALLERS-PENDING.txt')).toBe(true)
    expect(isPlaceholderBenefitFileName('readme.txt')).toBe(true)
    expect(isPlaceholderBenefitFileName('Kilt_0.1.1_aarch64.dmg')).toBe(false)
  })
})
