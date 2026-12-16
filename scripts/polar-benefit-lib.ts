/**
 * Pure helpers for Polar downloadables benefit file lists.
 */

export type BenefitFileState = {
  files: string[]
  archived: Record<string, boolean>
}

/**
 * After uploading `newIds`, keep prior ids on the benefit (Polar history) but
 * disable them so customers only see the new installer set.
 */
export function planBenefitFilesAfterUpload(
  previousIds: string[],
  newIds: string[],
  existingArchived: Record<string, boolean> = {},
): BenefitFileState {
  const files = [...new Set([...previousIds, ...newIds])]
  const archived: Record<string, boolean> = { ...existingArchived }
  const keepEnabled = new Set(newIds)

  for (const id of files) {
    if (keepEnabled.has(id)) {
      delete archived[id]
    } else {
      archived[id] = true
    }
  }

  return { files, archived }
}

/** True when a benefit file name looks like our Polar placeholder, not an installer. */
export function isPlaceholderBenefitFileName(name: string): boolean {
  const lower = name.toLowerCase()
  return lower.includes('pending') || lower.endsWith('.txt') || lower.includes('placeholder')
}
