/**
 * Pushes a filtered, orphan source snapshot to arc2digital/kilt.
 *
 * - No geoidesic commit history
 * - No ai-harness / private .github / AGENTS.md / plans
 * - Force-updates `main` to the new orphan commit and pushes `vX.Y.Z`
 *
 * Env:
 *   PUBLISH_TOKEN   PAT with Contents: write on arc2digital/kilt
 *   RELEASE_TAG     e.g. v0.2.0 (required)
 *   RELEASE_VERSION e.g. 0.2.0 (optional; derived from tag)
 *   PUBLISH_REPO    default arc2digital/kilt
 *   PUBLISH_DRY_RUN=1  print actions only
 *
 * Usage:
 *   RELEASE_TAG=v0.2.0 PUBLISH_TOKEN=... bun scripts/sync-public-source.ts
 */

import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import { isExcludedFromPublicExport } from './public-export-lib.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const PUBLIC_README = join(ROOT, 'docs', 'public-readme.md')

function fail(message: string): never {
  console.error(`\n  ✗ ${message}\n`)
  process.exit(1)
}

function run(cwd: string, command: string, args: string[], label: string): void {
  console.log(`  → ${label}`)
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' })
  if (result.error) fail(`${label}: ${result.error.message}`)
  if (result.status !== 0) fail(`${label} exited ${result.status}`)
}

function copyFiltered(srcRoot: string, destRoot: string, rel = ''): void {
  const abs = rel ? join(srcRoot, rel) : srcRoot
  for (const entry of readdirSync(abs)) {
    const childRel = rel ? `${rel}/${entry}` : entry
    if (isExcludedFromPublicExport(childRel)) continue
    const from = join(srcRoot, childRel)
    const to = join(destRoot, childRel)
    const st = statSync(from)
    if (st.isDirectory()) {
      copyFiltered(srcRoot, destRoot, childRel)
    } else if (st.isFile()) {
      mkdirSync(dirname(to), { recursive: true })
      cpSync(from, to)
    }
  }
}

const tag = process.env.RELEASE_TAG?.trim()
if (!tag) fail('RELEASE_TAG is required (e.g. v0.2.0).')
if (!/^v\d+\.\d+\.\d+$/.test(tag)) fail(`RELEASE_TAG "${tag}" must look like vMAJOR.MINOR.PATCH.`)

const version = process.env.RELEASE_VERSION?.trim() || tag.slice(1)
const publishRepo = process.env.PUBLISH_REPO?.trim() || 'arc2digital/kilt'
const token = process.env.PUBLISH_TOKEN?.trim()
const dryRun = process.env.PUBLISH_DRY_RUN === '1'

if (!dryRun && !token) {
  fail('PUBLISH_TOKEN is required (Contents: write on arc2digital/kilt).')
}

console.log(`\n  Sync public source → ${publishRepo}`)
console.log(`    tag  ${tag}`)
console.log(`    ver  ${version}\n`)

const staging = mkdtempSync(join(tmpdir(), 'kilt-public-'))
try {
  copyFiltered(ROOT, staging)

  if (!existsSync(PUBLIC_README)) {
    fail(`Missing ${relative(ROOT, PUBLIC_README)}`)
  }
  writeFileSync(join(staging, 'README.md'), readFileSync(PUBLIC_README, 'utf8'))

  // Drop private-only scripts that only make sense with harness/CI secrets.
  // Keep release-lib helpers that document versioning; strip polar/sync runners? Keep them — they're harmless public tooling.

  if (dryRun) {
    console.log(`  ! Dry run: staged at ${staging}`)
    console.log('  ! Would orphan-commit, force-push main, and push tag.\n')
    process.exit(0)
  }

  run(staging, 'git', ['init'], 'git init')
  run(staging, 'git', ['config', 'user.name', 'github-actions[bot]'], 'git user.name')
  run(
    staging,
    'git',
    ['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com'],
    'git user.email',
  )
  run(staging, 'git', ['checkout', '-b', 'main'], 'create main')
  run(staging, 'git', ['add', '-A'], 'stage tree')
  run(staging, 'git', ['commit', '-m', `Release ${tag}`], 'orphan commit')
  run(staging, 'git', ['tag', '-a', tag, '-m', `Release ${tag}`], `tag ${tag}`)

  const remote = `https://x-access-token:${token}@github.com/${publishRepo}.git`
  run(staging, 'git', ['remote', 'add', 'origin', remote], 'add origin')
  // Force-push replaces public main with this snapshot only — no private history.
  run(staging, 'git', ['push', '-f', 'origin', 'HEAD:main'], 'force-push main')
  run(staging, 'git', ['push', '-f', 'origin', tag], `force-push ${tag}`)

  console.log(`\n  ✓ Public source synced to ${publishRepo} (${tag})\n`)
} finally {
  rmSync(staging, { recursive: true, force: true })
}
