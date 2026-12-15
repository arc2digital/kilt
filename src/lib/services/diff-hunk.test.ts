import { describe, expect, it } from 'vitest'
import { buildHunkPatch, parseDiff } from './diff'

/** The real `git diff` output for a file left conflicted by a merge. */
const COMBINED_CONFLICT_PATCH = [
  'diff --cc file.txt',
  'index 484a63b,b16314c..0000000',
  '--- a/file.txt',
  '+++ b/file.txt',
  '@@@ -1,3 -1,3 +1,7 @@@',
  '  one',
  '++<<<<<<< HEAD',
  ' +TWO-m',
  '++=======',
  '+ TWO-f',
  '++>>>>>>> feature',
  '  three',
].join('\n')

describe('parseDiff conflict handling', () => {
  it('reads a conflicted file instead of dropping every line', () => {
    // Regression: a conflicted file yields a COMBINED diff whose `@@@` header
    // matched no `@@` pattern, so every line was silently dropped and the
    // file rendered as an empty diff.
    const parsed = parseDiff(COMBINED_CONFLICT_PATCH)

    expect(parsed.hasConflicts).toBe(true)
    expect(parsed.lines.length).toBeGreaterThan(0)
    expect(parsed.lines.map((line) => line.content)).toEqual([
      'one',
      '<<<<<<< HEAD',
      'TWO-m',
      '=======',
      'TWO-f',
      '>>>>>>> feature',
      'three',
    ])
  })

  it('labels which side of the conflict each line belongs to', () => {
    // Accepting a side needs to know which lines are ours and which theirs.
    const parsed = parseDiff(COMBINED_CONFLICT_PATCH)
    const ours = parsed.lines.filter((line) => line.conflictSide === 'ours').map((l) => l.content)
    const theirs = parsed.lines.filter((line) => line.conflictSide === 'theirs').map((l) => l.content)

    expect(ours).toEqual(['TWO-m'])
    expect(theirs).toEqual(['TWO-f'])
  })

  it('marks the three conflict marker lines distinctly', () => {
    const parsed = parseDiff(COMBINED_CONFLICT_PATCH)
    const markers = parsed.lines.filter((line) => line.conflictMarker).map((line) => line.conflictMarker)

    expect(markers).toEqual(['start', 'separator', 'end'])
  })

  it('reports no conflicts for an ordinary diff', () => {
    const parsed = parseDiff('@@ -1 +1 @@\n-a\n+b')
    expect(parsed.hasConflicts).toBe(false)
    expect(parsed.lines.every((line) => line.kind !== 'conflict')).toBe(true)
  })

  it('groups a conflicted diff into a hunk', () => {
    const parsed = parseDiff(COMBINED_CONFLICT_PATCH)
    expect(parsed.hunks).toHaveLength(1)
    expect(parsed.hunks[0].lines.length).toBe(parsed.lines.length)
  })
})

describe('parseDiff hunk grouping', () => {
  const TWO_HUNK_PATCH = [
    '@@ -1,3 +1,4 @@',
    ' keep',
    '-remove one',
    '+add one',
    '+add two',
    ' tail',
    '@@ -20,2 +21,2 @@',
    ' ctx',
    '-remove later',
    '+add later',
  ].join('\n')

  it('splits lines into their originating hunks', () => {
    const parsed = parseDiff(TWO_HUNK_PATCH)

    expect(parsed.hunks).toHaveLength(2)
    expect(parsed.hunks[0].index).toBe(0)
    expect(parsed.hunks[0].oldStart).toBe(1)
    expect(parsed.hunks[1].oldStart).toBe(20)
    expect(parsed.hunks[1].newStart).toBe(21)
  })

  it('tags every line with its hunk so one hunk can be acted on alone', () => {
    const parsed = parseDiff(TWO_HUNK_PATCH)
    const firstHunkLines = parsed.lines.filter((line) => line.hunkIndex === 0)

    expect(firstHunkLines.map((line) => line.content)).toEqual([
      'keep',
      'remove one',
      'add one',
      'add two',
      'tail',
    ])
    expect(parsed.hunks[0].lines).toHaveLength(firstHunkLines.length)
  })

  it('ignores the diff preamble rather than rendering it as content', () => {
    // `---` and `+++` begin with the body +/- prefixes, so without an explicit
    // exclusion they render as a spurious removed and added line.
    const patch = ['--- a/f.txt', '+++ b/f.txt', '@@ -1 +1 @@', '-a', '+b'].join('\n')
    const parsed = parseDiff(patch)

    expect(parsed.lines.map((line) => line.content)).toEqual(['a', 'b'])
  })
})

describe('buildHunkPatch', () => {
  it('re-emits a hunk as a standalone patch with matching counts', () => {
    const parsed = parseDiff('@@ -10,3 +10,4 @@\n ctx\n-old\n+new\n+extra\n tail')
    const patch = buildHunkPatch('src/app.ts', parsed.hunks[0])

    expect(patch).toBe(
      [
        'diff --git a/src/app.ts b/src/app.ts',
        '--- a/src/app.ts',
        '+++ b/src/app.ts',
        '@@ -10,3 +10,4 @@',
        ' ctx',
        '-old',
        '+new',
        '+extra',
        ' tail',
        '',
      ].join('\n'),
    )
  })

  it('keeps the recorded new-file start rather than re-deriving it', () => {
    // The hunk's own `newStart` already reflects every preceding hunk's net
    // change. Re-deriving it from this hunk's counts double-counts the shift
    // and produces `+11` where the original patch said `+10`.
    const parsed = parseDiff('@@ -10,3 +10,4 @@\n ctx\n-old\n+new\n+extra\n tail')
    const patch = buildHunkPatch('src/app.ts', parsed.hunks[0])

    expect(patch).toContain('@@ -10,3 +10,4 @@')
  })

  it('uses the second hunk start when emitting the second hunk', () => {
    const parsed = parseDiff(
      ['@@ -1,3 +1,4 @@', ' keep', '-one', '+two', '+three', ' tail', '@@ -20,2 +21,2 @@', ' ctx', '-later', '+plus'].join('\n'),
    )
    const patch = buildHunkPatch('f.ts', parsed.hunks[1])

    expect(patch).toContain('@@ -20,2 +21,2 @@')
  })

  it('excludes conflict regions, which have no coherent patch form', () => {
    const parsed = parseDiff(COMBINED_CONFLICT_PATCH)
    const patch = buildHunkPatch('file.txt', parsed.hunks[0])

    expect(patch).not.toContain('<<<<<<<')
    expect(patch).not.toContain('>>>>>>>')
  })
})