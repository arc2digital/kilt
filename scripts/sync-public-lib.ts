/**
 * Helpers for the append-only public source sync (arc2digital/kilt).
 */

import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/** Remove everything in `dir` except `.git`. */
export function clearWorkingTreeExceptGit(dir: string): void {
  for (const entry of readdirSync(dir)) {
    if (entry === '.git') continue
    rmSync(join(dir, entry), { recursive: true, force: true })
  }
}
