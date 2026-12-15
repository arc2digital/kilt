/**
 * Unified diff parsing for the Diff tab.
 *
 * Two shapes matter here. An ordinary change produces a two-column unified
 * diff (`@@ -a,b +c,d @@`), while a **conflicted** file produces a *combined*
 * diff (`diff --cc`, `@@@ -a,b -c,d +e,f @@@`) whose body prefixes carry one
 * column per parent. A parser written only for the first shape silently drops
 * every line of a conflicted file, because the `@@@` header does not match an
 * `@@` pattern — the file renders as an empty diff rather than a wrong one.
 *
 * Conflict regions are therefore read from the markers Git writes into the
 * working tree (`<<<<<<< `, `=======`, `>>>>>>> `), which are stable across
 * both diff shapes, instead of from the combined diff's column prefixes.
 */

export type VisualDiffLineKind = 'context' | 'added' | 'removed' | 'conflict'

/** Which side of a conflict a line belongs to. */
export type ConflictSide = 'ours' | 'theirs'

export type VisualDiffLine = {
  oldLine: number | null
  newLine: number | null
  content: string
  kind: VisualDiffLineKind
  /** Index of the hunk this line belongs to, for per-hunk actions. */
  hunkIndex: number
  /** Set on `conflict` lines: which side of the conflict region it is on. */
  conflictSide?: ConflictSide
  /** Set on the `<<<<<<<`/`=======`/`>>>>>>>` marker lines themselves. */
  conflictMarker?: 'start' | 'separator' | 'end'
}

/** A contiguous run of lines from one `@@` hunk, retained so it can be re-emitted. */
export type DiffHunk = {
  /** 0-based position of this hunk within the file, for stable UI keys. */
  index: number
  /** 1-based first line of the hunk in the original file. */
  oldStart: number
  /** 1-based first line of the hunk in the new file. */
  newStart: number
  lines: VisualDiffLine[]
}

/**
 * A parsed unified diff: every line in order, grouped by the hunk it came from.
 *
 * `lines` is the flat view the renderer uses; `hunks` is what per-hunk stage
 * and unstage operate on.
 */
export type ParsedDiff = {
  lines: VisualDiffLine[]
  hunks: DiffHunk[]
  /** `true` when the patch contained at least one conflict region. */
  hasConflicts: boolean
}

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/
// A combined diff header carries three ranges; the last is the working-tree
// side, which is the one the visual gutter's "new" column represents.
const COMBINED_HUNK_HEADER = /^@@@ (?:-\d+(?:,\d+)? ){2}\+(\d+)(?:,\d+)? @@@/
const CONFLICT_START = /^<{7}(?: .*)?$/
const CONFLICT_SEPARATOR = /^={7}$/
const CONFLICT_END = /^>{7}(?: .*)?$/

/**
 * Parses a unified diff into lines grouped by hunk.
 *
 * Conflict markers are recognised wherever they appear, including inside a
 * combined diff where every body line carries a `+`/`-`/space column prefix.
 * The prefix is stripped before the marker is matched, so one code path handles
 * both diff shapes.
 */
export function parseDiff(patch: string): ParsedDiff {
  const lines: VisualDiffLine[] = []
  const hunks: DiffHunk[] = []
  let hasConflicts = false

  // Annotated explicitly: `oldStart`/`newStart` are derived from these, so
  // leaving them inferred makes each one's type depend on the others'.
  let oldLine: number | null = null
  let newLine: number | null = null
  let currentHunk: DiffHunk | null = null
  // Whether the hunk being read came from a `@@@` combined header, which
  // decides how many leading prefix columns each body line carries.
  let isCombinedDiff = false
  // Tracks which side of a conflict region subsequent lines belong to.
  let conflictSide: ConflictSide | null = null
  let inConflict = false

  for (const rawLine of patch.split('\n')) {
    const hunk = HUNK_HEADER.exec(rawLine)
    const combinedHunk = hunk ? null : COMBINED_HUNK_HEADER.exec(rawLine)
    if (hunk || combinedHunk) {
      // A combined header's first range is a parent, not the pre-image the
      // gutter shows, so the old-side start is carried over from the previous
      // hunk. Capture it before reassigning, which also breaks the inference
      // cycle between `oldStart` and `oldLine`.
      const carriedOldStart: number | null = oldLine
      const oldStart: number = hunk ? Number(hunk[1]) : carriedOldStart ?? 1
      const newStart: number = hunk ? Number(hunk[2]) : Number(combinedHunk![1])
      isCombinedDiff = combinedHunk !== null
      oldLine = oldStart
      newLine = newStart
      currentHunk = { index: hunks.length, oldStart, newStart, lines: [] }
      hunks.push(currentHunk)
      // A new hunk ends any conflict region opened in the previous one.
      inConflict = false
      conflictSide = null
      continue
    }

    if (oldLine === null || newLine === null) continue
    // `\ No newline at end of file` is metadata, not content.
    if (rawLine.startsWith('\\')) continue
    // Skip the `diff --git`/`index`/`---`/`+++` preamble. `---` and `+++` also
    // begin with the body +/- prefixes, so they must be excluded explicitly or
    // they render as a removed and an added line.
    if (
      rawLine.startsWith('diff ') ||
      rawLine.startsWith('index ') ||
      rawLine.startsWith('--- ') ||
      rawLine.startsWith('+++ ')
    ) {
      continue
    }

    // Determine the body prefix.
    //
    // A combined diff has one column per parent, so its lines carry TWO leading
    // columns: `  ` context in every parent, ` +`/`- ` changed in one, and
    // `++`/`--` changed in all. An ordinary diff has one. Which shape is in
    // effect is decided by the header, not guessed per line, because a context
    // line in a combined diff (`  one`) is indistinguishable from a line whose
    // content simply begins with a space once one column has been eaten.
    const columns = isCombinedDiff ? 2 : 1
    const first = rawLine[0]
    let prefix: string | null = null
    let content = rawLine

    if (first === '+' || first === '-' || first === ' ') {
      const second = rawLine[1]
      if (
        columns === 2 &&
        second !== undefined &&
        (second === '+' || second === '-' || second === ' ')
      ) {
        // Combined diff: both columns are prefixes.
        prefix = second
        content = rawLine.slice(2)
      } else {
        prefix = first
        content = rawLine.slice(1)
      }
    } else if (inConflict) {
      // Inside a conflict region the text between markers is literal file
      // content with no diff prefix at all.
      prefix = ' '
      content = rawLine
    } else {
      continue
    }

    const hunkIndex = currentHunk?.index ?? 0

    if (CONFLICT_START.test(content)) {
      hasConflicts = true
      inConflict = true
      conflictSide = 'ours'
      push(lines, currentHunk, {
        oldLine,
        newLine: null,
        content,
        kind: 'conflict',
        hunkIndex,
        conflictMarker: 'start',
      })
      oldLine++
      continue
    }
    if (CONFLICT_SEPARATOR.test(content)) {
      conflictSide = 'theirs'
      push(lines, currentHunk, {
        oldLine: null,
        newLine,
        content,
        kind: 'conflict',
        hunkIndex,
        conflictMarker: 'separator',
      })
      newLine++
      continue
    }
    if (CONFLICT_END.test(content)) {
      inConflict = false
      conflictSide = null
      push(lines, currentHunk, {
        oldLine: null,
        newLine,
        content,
        kind: 'conflict',
        hunkIndex,
        conflictMarker: 'end',
      })
      newLine++
      continue
    }

    if (inConflict) {
      // Lines inside a conflict region belong to whichever side is current.
      push(lines, currentHunk, {
        oldLine: conflictSide === 'ours' ? oldLine : null,
        newLine: conflictSide === 'theirs' ? newLine : null,
        content,
        kind: 'conflict',
        hunkIndex,
        conflictSide: conflictSide ?? 'ours',
      })
      if (conflictSide === 'ours') oldLine++
      else newLine++
      continue
    }

    if (prefix === '-') {
      push(lines, currentHunk, { oldLine, newLine: null, content, kind: 'removed', hunkIndex })
      oldLine++
    } else if (prefix === '+') {
      push(lines, currentHunk, { oldLine: null, newLine, content, kind: 'added', hunkIndex })
      newLine++
    } else if (prefix === ' ') {
      push(lines, currentHunk, { oldLine, newLine, content, kind: 'context', hunkIndex })
      oldLine++
      newLine++
    }
  }

  return { lines, hunks, hasConflicts }
}

function push(lines: VisualDiffLine[], hunk: DiffHunk | null, line: VisualDiffLine): void {
  lines.push(line)
  // A line before any hunk header has no hunk to attach to; `hunkIndex` stays
  // 0 and the hunk simply does not list it.
  if (hunk) hunk.lines.push(line)
}

function isConflictMarker(line: string): boolean {
  return CONFLICT_START.test(line) || CONFLICT_SEPARATOR.test(line) || CONFLICT_END.test(line)
}

/**
 * Parses unified diff hunks into numbered source lines for visual rendering.
 *
 * Retained as the flat view over [`parseDiff`] so existing callers keep working.
 */
export function parseVisualDiff(patch: string): VisualDiffLine[] {
  return parseDiff(patch).lines
}

/**
 * Re-emits one hunk as a standalone unified diff that `git apply` accepts.
 *
 * The `diff --git` and `---`/`+++` preamble is reconstructed rather than carried
 * over, because a hunk lifted out of a larger patch has no headers of its own.
 * The hunk's line counts are derived from the lines actually present rather
 * than copied from the original header, because a synthesized patch whose counts
 * drift from its body is rejected as corrupt.
 *
 * Conflict regions are skipped: the markers are not valid diff content and the
 * region is not a resolved change, so there is nothing coherent to stage.
 */
export function buildHunkPatch(filePath: string, hunk: DiffHunk): string {
  const body: string[] = []
  let oldCount = 0
  let newCount = 0

  for (const line of hunk.lines) {
    switch (line.kind) {
      case 'context':
        body.push(` ${line.content}`)
        oldCount++
        newCount++
        break
      case 'removed':
        body.push(`-${line.content}`)
        oldCount++
        break
      case 'added':
        body.push(`+${line.content}`)
        newCount++
        break
      case 'conflict':
        // Nothing coherent to stage until the conflict is resolved.
        continue
    }
  }

  // The new-file start is the hunk's own recorded `newStart`, NOT a value
  // derived by shifting: it already reflects every preceding hunk's net line
  // change. Re-deriving it from this hunk's counts double-counts the shift
  // (`@@ -10,3 +10,4 @@` would wrongly become `+11`). The old-file start is
  // likewise `oldStart`, which is exact for the same reason.
  const header = [
    `diff --git a/${filePath} b/${filePath}`,
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -${hunk.oldStart},${oldCount} +${hunk.newStart},${newCount} @@`,
  ]

  return `${[...header, ...body].join('\n')}\n`
}
