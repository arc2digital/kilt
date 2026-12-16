import { describe, expect, it } from 'vitest'
import { parseVisualDiff } from './diff'

describe('parseVisualDiff', () => {
  it('renders unified diff lines as source with old and new line numbers', () => {
    const patch = [
      'diff --git a/file.txt b/file.txt',
      '--- a/file.txt',
      '+++ b/file.txt',
      '@@ -35,3 +35,4 @@',
      ' unchanged',
      '-old text',
      '+new text',
      '+another line',
      ' trailing',
    ].join('\n')

    expect(parseVisualDiff(patch)).toEqual([
      { oldLine: 35, newLine: 35, content: 'unchanged', kind: 'context', hunkIndex: 0 },
      { oldLine: 36, newLine: null, content: 'old text', kind: 'removed', hunkIndex: 0 },
      { oldLine: null, newLine: 36, content: 'new text', kind: 'added', hunkIndex: 0 },
      { oldLine: null, newLine: 37, content: 'another line', kind: 'added', hunkIndex: 0 },
      { oldLine: 37, newLine: 38, content: 'trailing', kind: 'context', hunkIndex: 0 },
    ])
  })

  it('handles multiple hunks and ignores no-newline markers', () => {
    const patch = '@@ -2 +2 @@\n-old\n+new\n\\ No newline at end of file\n@@ -10,0 +11 @@\n+last'

    expect(parseVisualDiff(patch)).toEqual([
      { oldLine: 2, newLine: null, content: 'old', kind: 'removed', hunkIndex: 0 },
      { oldLine: null, newLine: 2, content: 'new', kind: 'added', hunkIndex: 0 },
      // The second line belongs to the second hunk, which is what makes a
      // single hunk actionable on its own.
      { oldLine: null, newLine: 11, content: 'last', kind: 'added', hunkIndex: 1 },
    ])
  })
})
