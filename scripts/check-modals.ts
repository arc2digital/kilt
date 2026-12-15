/**
 * Enforces the mechanically checkable parts of
 * `ai-harness/policies/modal-design.md`.
 *
 * Run with `bun run check:modals` (or `bun scripts/check-modals.ts`).
 *
 * Rules enforced:
 *   1. No native browser dialogs (`window.alert|confirm|prompt`) in renderer
 *      source under `src/`.
 *   2. Dialog cards in `src/kilt.css` stay in the `.modal-backdrop` grid flow:
 *      no `position: fixed` / `position: absolute`, and no
 *      `translate(-50%, -50%)` self-centering.
 *   3. Shared footer action classes (`.branch-create-cancel`,
 *      `.branch-create-confirm`, `.force-push-confirm`) keep portable paint
 *      rules — background + color must not live only under a modal wrapper.
 *
 * This script is intentionally dependency-free so it can run as a plain
 * pre-commit/CI gate without the Vitest environment.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SRC_DIR = join(ROOT, 'src')
const CSS_FILE = join(SRC_DIR, 'kilt.css')

/** Files allowed to mention native dialogs (tests legitimately stub them). */
const ALLOWED_NATIVE_DIALOG_FILES = new Set<string>([join(SRC_DIR, 'testing', 'setup.ts')])

/** Source extensions scanned for native dialog calls. */
const SCANNED_EXTENSIONS = ['.ts', '.svelte', '.js']

const NATIVE_DIALOG_PATTERN = /\bwindow\s*\.\s*(alert|confirm|prompt)\s*\(/
const NATIVE_DIALOG_TEST_PATTERN =
  /(vi\.|jest\.)?(spyOn|mock|stub|fn)\s*\(\s*window\s*,\s*['"](alert|confirm|prompt)['"]/

/** A dialog "card" selector: modal/dialog/overlay-ish class names. */
const DIALOG_SELECTOR_PATTERN = /(^|[\s,>+~])([^\s,{]*\b(?:modal|dialog|overlay)\b[^\s,{]*)/
const OUT_OF_FLOW_PATTERN = /position\s*:\s*(fixed|absolute)\b/
const TRANSLATE_CENTERING_PATTERN = /translate\s*\(\s*-50%\s*,\s*-50%\s*\)/

export interface Violation {
  file: string
  line: number
  message: string
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'target') continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (SCANNED_EXTENSIONS.some((ext) => entry.endsWith(ext))) out.push(full)
  }
  return out
}

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split('\n').length
}

/** Scans one source string for native dialog calls. */
export function findNativeDialogsIn(file: string, source: string): Violation[] {
  const isTest = file.endsWith('.test.ts') || file.endsWith('.test.svelte')
  const out: Violation[] = []
  const pattern = new RegExp(NATIVE_DIALOG_PATTERN.source, 'g')
  let match: RegExpExecArray | null
  while ((match = pattern.exec(source)) !== null) {
    const lineStart = source.lastIndexOf('\n', match.index) + 1
    const lineEnd = source.indexOf('\n', match.index)
    const line = source.slice(lineStart, lineEnd === -1 ? source.length : lineEnd)
    // Ignore lines that merely stub the global in a test.
    if (isTest && NATIVE_DIALOG_TEST_PATTERN.test(line)) continue
    out.push({
      file,
      line: lineOf(source, match.index),
      message: `native browser dialog \`window.${match[1]}\` is prohibited; use an in-app role="dialog"/role="alertdialog" (see ai-harness/policies/modal-design.md)`,
    })
  }
  return out
}

function findNativeDialogs(files: string[]): Violation[] {
  const violations: Violation[] = []
  for (const file of files) {
    if (ALLOWED_NATIVE_DIALOG_FILES.has(file)) continue
    violations.push(...findNativeDialogsIn(relative(ROOT, file), readFileSync(file, 'utf8')))
  }
  return violations
}

/**
 * Splits a stylesheet into style rules while recording each rule's offset in
 * the original source, so reported line numbers stay accurate.
 *
 * At-rule blocks (`@media`, `@keyframes`, …) are skipped entirely: their
 * contents are not card declarations, and an entrance animation's
 * `transform: translateY(...)` must not be read as card positioning.
 */
export function parseCssRules(css: string): { selector: string; body: string; index: number }[] {
  const rules: { selector: string; body: string; index: number }[] = []
  let i = 0
  const len = css.length
  while (i < len) {
    const braceAt = css.indexOf('{', i)
    if (braceAt === -1) break
    const prelude = css.slice(i, braceAt)
    // Find the matching close brace.
    let depth = 1
    let j = braceAt + 1
    while (j < len && depth > 0) {
      const ch = css[j]
      if (ch === '{') depth += 1
      else if (ch === '}') depth -= 1
      j += 1
    }
    const body = css.slice(braceAt + 1, j - 1)
    if (!prelude.trim().startsWith('@')) {
      // Drop comments from the selector text before matching.
      const cleaned = prelude.replace(/\/\*[\s\S]*?\*\//g, ' ').trim()
      if (cleaned) rules.push({ selector: cleaned, body, index: i })
    }
    i = j
  }
  return rules
}

export function isDialogCardSelector(selector: string): boolean {
  return selector
    .split(',')
    .some((part) => {
      const token = part.trim()
      if (!token) return false
      return DIALOG_SELECTOR_PATTERN.test(token)
    })
}

export function findOutOfFlowDialogs(css: string, file: string): Violation[] {
  const violations: Violation[] = []
  for (const rule of parseCssRules(css)) {
    // `.modal-backdrop` itself owns the fixed full-viewport layer; the rule
    // under this policy is that the *card* stays in its grid flow.
    if (rule.selector.split(',').some((part) => part.trim() === '.modal-backdrop')) continue
    if (!isDialogCardSelector(rule.selector)) continue
    const hits: string[] = []
    if (OUT_OF_FLOW_PATTERN.test(rule.body)) hits.push('position: fixed/absolute')
    if (TRANSLATE_CENTERING_PATTERN.test(rule.body)) hits.push('translate(-50%, -50%)')
    if (hits.length === 0) continue
    violations.push({
      file,
      line: lineOf(css, rule.index),
      message: `dialog card "${rule.selector}" uses ${hits.join(' and ')}; keep it in the .modal-backdrop grid flow (position: relative/static, no translate centering)`,
    })
  }
  return violations
}

/** Footer action classes that own their own button paint (see modal-design.md). */
export const MODAL_ACTION_BUTTON_CLASSES = [
  'branch-create-cancel',
  'branch-create-confirm',
  'force-push-confirm',
] as const

/**
 * True when `selectorPart` paints `className` without requiring a modal/dialog
 * ancestor. `.force-push-modal .force-push-confirm` is not portable;
 * `.branch-create-footer .force-push-confirm` is.
 */
export function isPortableActionButtonSelector(selectorPart: string, className: string): boolean {
  const compounds = selectorPart
    .trim()
    .split(/[\s>+~]+/)
    .map((part) => part.trim())
    .filter(Boolean)
  if (compounds.length === 0) return false

  const classPattern = new RegExp(`\\.${className}(?:$|[:.\\[])`)
  let subjectIndex = -1
  for (let i = compounds.length - 1; i >= 0; i -= 1) {
    if (classPattern.test(compounds[i]!)) {
      subjectIndex = i
      break
    }
  }
  if (subjectIndex === -1) return false

  for (let i = 0; i < subjectIndex; i += 1) {
    if (/\b(?:modal|dialog)\b/.test(compounds[i]!)) return false
  }
  return true
}

/**
 * Ensures each shared footer action class has a portable background+color rule.
 *
 * Painting `.force-push-confirm` only under `.force-push-modal` left amend /
 * reset / similar dialogs with an unstyled WebKit button (light fill + light
 * inherited text). The class itself must own the paint.
 */
export function findScopedModalActionButtons(css: string, file: string): Violation[] {
  const violations: Violation[] = []
  for (const className of MODAL_ACTION_BUTTON_CLASSES) {
    let hasPortablePaint = false
    for (const rule of parseCssRules(css)) {
      const paints =
        /\bbackground(?:-color)?\s*:/.test(rule.body) && /\bcolor\s*:/.test(rule.body)
      if (!paints) continue
      const portable = rule.selector
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
        .some((part) => isPortableActionButtonSelector(part, className))
      if (portable) {
        hasPortablePaint = true
        break
      }
    }
    if (!hasPortablePaint) {
      violations.push({
        file,
        line: 1,
        message: `.${className} has no portable background+color rule; paint the button class itself (not only under a *.modal / *.dialog wrapper) so every dialog that uses the class gets the correct colours`,
      })
    }
  }
  return violations
}

/* -------------------------------------------------------------------------- */
/* Self-tests                                                                 */
/* -------------------------------------------------------------------------- */

function assert(condition: boolean): void {
  if (!condition) throw new Error('assertion failed')
}

const SELF_TESTS: { name: string; fn: () => void }[] = [
  { name: 'flags position: fixed on a dialog card', fn: () => assert(findOutOfFlowDialogs('.foo-modal { position: fixed; }', 'x.css').length === 1) },
  { name: 'flags position: absolute on a dialog card', fn: () => assert(findOutOfFlowDialogs('.my-dialog { position: absolute; }', 'x.css').length === 1) },
  { name: 'flags translate(-50%, -50%) on a dialog card', fn: () => assert(findOutOfFlowDialogs('.my-dialog { transform: translate(-50%, -50%); }', 'x.css').length === 1) },
  { name: 'does not flag .modal-backdrop itself (grid centering is allowed)', fn: () => assert(findOutOfFlowDialogs('.modal-backdrop { position: fixed; inset: 0; }', 'x.css').length === 0) },
  {
    name: 'does not flag non-modal fixed/absolute elements (menus, toasts, tooltips)',
    fn: () =>
      assert(
        findOutOfFlowDialogs('.file-context-menu { position: fixed; } .toast { position: absolute; } .branch-spinner { transform: translate(-50%, -50%); }', 'x.css').length === 0,
      ),
  },
  {
    name: 'does not flag the modal entrance animation transform',
    fn: () => {
      const css = '@keyframes branch-modal-enter { from { transform: translateY(7px) scale(.985); } to { transform: none; } }\n.branch-create-modal { position: relative; }'
      assert(findOutOfFlowDialogs(css, 'x.css').length === 0)
    },
  },
  {
    name: 'parseCssRules extracts selectors and bodies',
    fn: () => {
      const rules = parseCssRules('.a { color: red; } .b { color: blue; }')
      assert(rules.length === 2 && rules[1].selector === '.b')
    },
  },
  {
    name: 'isDialogCardSelector ignores unrelated selectors',
    fn: () => {
      assert(isDialogCardSelector('.commit-message-tooltip') === false)
      assert(isDialogCardSelector('.branch-switch-option') === false)
      assert(isDialogCardSelector('.settings-modal') === true)
      assert(isDialogCardSelector('.repository-remove-dialog h2') === true)
    },
  },
  { name: 'flags window.confirm in a component', fn: () => assert(findNativeDialogsIn('src/lib/x.svelte', 'if (!window.confirm("x?")) return').length === 1) },
  { name: 'flags window.alert in a component', fn: () => assert(findNativeDialogsIn('src/lib/x.svelte', 'window.alert("hi")').length === 1) },
  {
    name: 'allows a test stub of window.confirm',
    fn: () => assert(findNativeDialogsIn('src/lib/x.test.ts', 'vi.spyOn(window, "confirm").mockReturnValue(true)').length === 0),
  },
  { name: 'allows clean source', fn: () => assert(findNativeDialogsIn('src/lib/x.svelte', 'const a = 1').length === 0) },
  {
    name: 'rejects force-push-confirm paint scoped only under force-push-modal',
    fn: () => {
      const css = `
        .force-push-modal .force-push-confirm { background: red; color: white; }
        .branch-create-cancel { background: #20232b; color: #c0c5d0; }
        .branch-create-confirm { background: #c6f36b; color: #1a210e; }
      `
      assert(findScopedModalActionButtons(css, 'x.css').some((v) => v.message.includes('force-push-confirm')))
    },
  },
  {
    name: 'accepts portable force-push-confirm paint on the button class',
    fn: () => {
      const css = `
        .branch-create-footer .force-push-confirm { background: red; color: white; }
        .branch-create-cancel { background: #20232b; color: #c0c5d0; }
        .branch-create-confirm { background: #c6f36b; color: #1a210e; }
      `
      assert(findScopedModalActionButtons(css, 'x.css').length === 0)
    },
  },
  {
    name: 'isPortableActionButtonSelector distinguishes modal wrappers from footer wrappers',
    fn: () => {
      assert(isPortableActionButtonSelector('.force-push-modal .force-push-confirm', 'force-push-confirm') === false)
      assert(isPortableActionButtonSelector('.branch-create-footer .force-push-confirm', 'force-push-confirm') === true)
      assert(isPortableActionButtonSelector('.force-push-confirm:hover:not(:disabled)', 'force-push-confirm') === true)
    },
  },
]

function main(): void {
  let failedSelfTest = false
  for (const t of SELF_TESTS) {
    try {
      t.fn()
      console.log(`  ok  ${t.name}`)
    } catch (error) {
      failedSelfTest = true
      console.error(`FAIL  ${t.name}: ${(error as Error).message}`)
    }
  }
  if (failedSelfTest) {
    console.error('\ncheck-modals self-tests failed; the guard is not trustworthy.')
    process.exit(1)
  }

  const css = readFileSync(CSS_FILE, 'utf8')
  const violations = [
    ...findNativeDialogs(walk(SRC_DIR)),
    ...findOutOfFlowDialogs(css, 'src/kilt.css'),
    ...findScopedModalActionButtons(css, 'src/kilt.css'),
  ]

  if (violations.length === 0) {
    console.log('\ncheck-modals: no modal policy violations found.')
    return
  }

  console.error(`\ncheck-modals: ${violations.length} violation(s) of ai-harness/policies/modal-design.md:\n`)
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line}  ${v.message}`)
  }
  process.exit(1)
}

// Only run the check when executed directly (not when imported by tests).
if (process.argv[1] && process.argv[1].includes('check-modals')) {
  main()
}

export { findNativeDialogs, walk, CSS_FILE, SRC_DIR }