/**
 * Syncs filtered source to arc2digital/kilt as an append-only commit on `main`,
 * then creates a notes-only GitHub Release for the tag.
 *
 * - Clones the existing public repo (preserves history)
 * - Replaces the working tree with a filtered snapshot
 * - Commits `Release vX.Y.Z` and pushes normally (no orphan, no force-push)
 * - Tags and creates a GitHub Release with changelog notes (no installer assets)
 *
 * Env:
 *   PUBLISH_TOKEN      PAT with Contents: write on arc2digital/kilt (required unless dry-run)
 *   RELEASE_TAG        e.g. v0.2.0 (required)
 *   RELEASE_VERSION    e.g. 0.2.0 (optional; derived from tag)
 *   PUBLISH_REPO       default arc2digital/kilt
 *   ISSUES_REPO        default geoidesic/kilt (for #N titles in notes)
 *   PUBLISH_DRY_RUN=1  stage / print only
 *   PUBLISH_FORCE_MAIN=1  recovery only: force-push main (documented in docs/releasing.md)
 *   PUBLISH_FORCE_TAG=1   recovery only: force-push the tag
 *   PUBLISH_SKIP_RELEASE=1  sync + tag only (no gh release create)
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
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import { isExcludedFromPublicExport } from './public-export-lib.ts'
import { generateReleaseNotes, getPreviousVersionTag } from './public-release-notes-lib.ts'
import { clearWorkingTreeExceptGit } from './sync-public-lib.ts'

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

function runCapture(cwd: string, command: string, args: string[]): string {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const stderr = (result.stderr || '').trim()
    throw new Error(`${command} ${args.join(' ')} failed: ${stderr || `exit ${result.status}`}`)
  }
  return (result.stdout || '').trim()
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

function writePublicReadme(destRoot: string): void {
  if (!existsSync(PUBLIC_README)) {
    fail(`Missing ${relative(ROOT, PUBLIC_README)}`)
  }
  writeFileSync(join(destRoot, 'README.md'), readFileSync(PUBLIC_README, 'utf8'))
}

function createOrUpdateRelease(
  publishRepo: string,
  tag: string,
  notes: string,
  token: string,
  dryRun: boolean,
): void {
  const notesDir = mkdtempSync(join(tmpdir(), 'kilt-release-notes-'))
  const notesFile = join(notesDir, 'notes.md')
  writeFileSync(notesFile, notes)
  try {
    const env = { ...process.env, GH_TOKEN: token, GITHUB_TOKEN: token }
    const title = tag
    if (dryRun) {
      console.log(`  ! Dry run: would create/update release ${tag} on ${publishRepo}`)
      console.log('  ! Notes preview:\n')
      console.log(notes)
      return
    }

    console.log(`  → gh release create ${tag} (notes only)`)
    const create = spawnSync(
      'gh',
      [
        'release',
        'create',
        tag,
        '--repo',
        publishRepo,
        '--title',
        title,
        '--notes-file',
        notesFile,
      ],
      { env, encoding: 'utf8' },
    )
    if (create.status === 0) return

    const err = `${create.stderr || ''}${create.stdout || ''}`
    if (!/already exists/i.test(err)) {
      fail(`gh release create failed: ${err.trim() || `exit ${create.status}`}`)
    }

    console.log(`  → release ${tag} exists; updating notes`)
    const edit = spawnSync(
      'gh',
      [
        'release',
        'edit',
        tag,
        '--repo',
        publishRepo,
        '--title',
        title,
        '--notes-file',
        notesFile,
      ],
      { env, encoding: 'utf8' },
    )
    if (edit.status !== 0) {
      fail(`gh release edit failed: ${(edit.stderr || edit.stdout || '').trim() || `exit ${edit.status}`}`)
    }
  } finally {
    rmSync(notesDir, { recursive: true, force: true })
  }
}

const tag = process.env.RELEASE_TAG?.trim()
if (!tag) fail('RELEASE_TAG is required (e.g. v0.2.0).')
if (!/^v\d+\.\d+\.\d+$/.test(tag)) fail(`RELEASE_TAG "${tag}" must look like vMAJOR.MINOR.PATCH.`)

const version = process.env.RELEASE_VERSION?.trim() || tag.slice(1)
const publishRepo = process.env.PUBLISH_REPO?.trim() || 'arc2digital/kilt'
const issuesRepo = process.env.ISSUES_REPO?.trim() || 'geoidesic/kilt'
const token = process.env.PUBLISH_TOKEN?.trim()
const dryRun = process.env.PUBLISH_DRY_RUN === '1'
const forceMain = process.env.PUBLISH_FORCE_MAIN === '1'
const forceTag = process.env.PUBLISH_FORCE_TAG === '1'
const skipRelease = process.env.PUBLISH_SKIP_RELEASE === '1'

if (!dryRun && !token) {
  fail('PUBLISH_TOKEN is required (Contents: write on arc2digital/kilt).')
}

if (forceMain) {
  console.warn('\n  ! PUBLISH_FORCE_MAIN=1 — force-pushing public main (recovery only).\n')
}

console.log(`\n  Sync public source → ${publishRepo}`)
console.log(`    tag  ${tag}`)
console.log(`    ver  ${version}\n`)

const previousPrivateTag = getPreviousVersionTag(ROOT, tag)
console.log(`  → Release notes range: ${previousPrivateTag || '(start)'}..${tag}`)

const notesPromise = generateReleaseNotes({
  repoPath: ROOT,
  tag,
  previousTag: previousPrivateTag,
  issuesRepo,
})

const staging = mkdtempSync(join(tmpdir(), 'kilt-public-'))
try {
  if (dryRun) {
    const preview = mkdtempSync(join(tmpdir(), 'kilt-public-preview-'))
    try {
      copyFiltered(ROOT, preview)
      writePublicReadme(preview)
      console.log(`  ! Dry run: filtered tree staged at ${preview}`)
      console.log('  ! Would clone public repo, append commit, push main+tag, create notes-only Release.\n')
      const notes = await notesPromise
      console.log('  ! Notes preview:\n')
      console.log(notes)
    } finally {
      rmSync(preview, { recursive: true, force: true })
    }
    process.exit(0)
  }

  const remote = `https://x-access-token:${token}@github.com/${publishRepo}.git`
  run(staging, 'git', ['clone', '--branch', 'main', remote, 'repo'], 'clone public repo')
  const repoDir = join(staging, 'repo')

  run(repoDir, 'git', ['config', 'user.name', 'github-actions[bot]'], 'git user.name')
  run(
    repoDir,
    'git',
    ['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com'],
    'git user.email',
  )

  clearWorkingTreeExceptGit(repoDir)
  copyFiltered(ROOT, repoDir)
  writePublicReadme(repoDir)

  run(repoDir, 'git', ['add', '-A'], 'stage tree')
  const status = runCapture(repoDir, 'git', ['status', '--porcelain'])
  if (status) {
    run(repoDir, 'git', ['commit', '-m', `Release ${tag}`], 'append release commit')
  } else {
    console.log('  → tree unchanged; skipping commit')
  }

  const tagExistsLocal = spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`], {
    cwd: repoDir,
  }).status === 0
  if (!tagExistsLocal) {
    run(repoDir, 'git', ['tag', '-a', tag, '-m', `Release ${tag}`], `tag ${tag}`)
  } else if (forceTag) {
    run(repoDir, 'git', ['tag', '-f', '-a', tag, '-m', `Release ${tag}`], `retag ${tag}`)
  } else {
    console.log(`  → tag ${tag} already exists locally`)
  }

  const pushMainArgs = forceMain
    ? ['push', '--force-with-lease', 'origin', 'HEAD:main']
    : ['push', 'origin', 'HEAD:main']
  run(repoDir, 'git', pushMainArgs, forceMain ? 'force-push main (recovery)' : 'push main')

  const pushTagArgs = forceTag ? ['push', '-f', 'origin', tag] : ['push', 'origin', tag]
  const tagPush = spawnSync('git', pushTagArgs, { cwd: repoDir, encoding: 'utf8' })
  if (tagPush.status !== 0) {
    const err = `${tagPush.stderr || ''}${tagPush.stdout || ''}`
    if (/already exists/i.test(err) && !forceTag) {
      console.log(`  → tag ${tag} already on remote; leaving as-is`)
    } else {
      fail(`push tag ${tag} failed: ${err.trim() || `exit ${tagPush.status}`}`)
    }
  } else {
    console.log(`  → pushed tag ${tag}`)
  }

  if (!skipRelease) {
    const notes = await notesPromise
    createOrUpdateRelease(publishRepo, tag, notes, token!, false)
  } else {
    console.log('  → PUBLISH_SKIP_RELEASE=1; skipping GitHub Release')
  }

  console.log(`\n  ✓ Public source synced to ${publishRepo} (${tag})\n`)
} finally {
  rmSync(staging, { recursive: true, force: true })
}
