import { describe, expect, it } from 'vitest'
import { isExcludedFromPublicExport } from './public-export-lib.ts'

describe('isExcludedFromPublicExport', () => {
  it('excludes the AI harness and private agent policy', () => {
    expect(isExcludedFromPublicExport('ai-harness')).toBe(true)
    expect(isExcludedFromPublicExport('ai-harness/policies/tdd.md')).toBe(true)
    expect(isExcludedFromPublicExport('AGENTS.md')).toBe(true)
    expect(isExcludedFromPublicExport('.github/workflows/release.yml')).toBe(true)
    expect(isExcludedFromPublicExport('plans/kilt-tauri-mvp.md')).toBe(true)
    expect(isExcludedFromPublicExport('repo')).toBe(true)
    expect(isExcludedFromPublicExport('builds/KILT-INSTALLERS-PENDING.txt')).toBe(true)
  })

  it('keeps application source and public docs', () => {
    expect(isExcludedFromPublicExport('src/App.svelte')).toBe(false)
    expect(isExcludedFromPublicExport('src-tauri/src/lib.rs')).toBe(false)
    expect(isExcludedFromPublicExport('LICENSE')).toBe(false)
    expect(isExcludedFromPublicExport('CONTRIBUTING.md')).toBe(false)
    expect(isExcludedFromPublicExport('README.md')).toBe(false)
    expect(isExcludedFromPublicExport('docs/adr/001-tauri-svelte-desktop-stack.md')).toBe(false)
    expect(isExcludedFromPublicExport('scripts/release.ts')).toBe(false)
    expect(isExcludedFromPublicExport('package.json')).toBe(false)
  })
})
