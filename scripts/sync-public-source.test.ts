import { describe, expect, it } from 'vitest'
import { mkdirSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { clearWorkingTreeExceptGit } from './sync-public-lib.ts'

describe('clearWorkingTreeExceptGit', () => {
  it('removes tracked-looking files but keeps .git', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kilt-clear-'))
    try {
      mkdirSync(join(dir, '.git'))
      writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n')
      writeFileSync(join(dir, 'README.md'), 'old\n')
      mkdirSync(join(dir, 'src'))
      writeFileSync(join(dir, 'src', 'a.ts'), 'x\n')

      clearWorkingTreeExceptGit(dir)

      expect(existsSync(join(dir, '.git', 'HEAD'))).toBe(true)
      expect(existsSync(join(dir, 'README.md'))).toBe(false)
      expect(existsSync(join(dir, 'src'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
