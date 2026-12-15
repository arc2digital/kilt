/**
 * Copies a freshly built macOS app bundle into `/Applications`, so Spotlight,
 * Launchpad, `open`, and the Dock resolve Kilt from a stable path instead of
 * the build output under `src-tauri/target/release/bundle/`.
 *
 * Usage:
 *   bun run desktop:install
 *
 * Why this matters: LaunchServices indexes the bundle at the path it first saw.
 * Running the app straight out of `target/` means every rebuild replaces the
 * files under a path Spotlight has already cached, and the registered icon and
 * metadata can go stale. Copying to `/Applications` and launching from there
 * gives LaunchServices a single, stable path to key on.
 *
 * Platform: macOS only. This is a host check - it tests the machine actually
 * running the script, not the build target. On any other host it reports that
 * it skipped and exits 0, so `desktop:build` still succeeds and cross-platform
 * CI is unaffected. Platform never causes a hard failure; the only fatal errors
 * are problems on macOS.
 *
 * Environment:
 *   KILT_INSTALL_DIR    Destination directory. Defaults to `/Applications`.
 *                       Use `~/Applications` to avoid needing write access to
 *                       the system-wide location - see the permissions note.
 *   KILT_SKIP_INSTALL=1 Makes this a no-op, for CI where copying to
 *                       /Applications is neither possible nor wanted.
 *
 * Permissions
 * -----------
 * `/Applications` is writable by an admin user, but only once macOS has
 * authorised the write. Driven from a terminal that has never done it, `ditto`
 * fails with "Permission denied" - typically because the copy is running in a
 * non-interactive process with no way to prompt.
 *
 * The fix is to install per-user instead, which needs no elevation:
 *
 *   KILT_INSTALL_DIR=~/Applications bun run desktop:build
 *
 * `~/Applications` is honoured by Spotlight and Launchpad exactly like the
 * system location, so this costs nothing functionally. Make it the default by
 * exporting `KILT_INSTALL_DIR=~/Applications` from your shell profile.
 *
 * We deliberately do not shell out to `sudo`. A build step that can prompt for
 * a password is unpleasant to run unattended and easy to get wrong. When the
 * install fails on permissions, the message says exactly what to run instead.
 *
 * The copy uses `ditto`, which preserves code signatures, extended attributes,
 * and the symlinks inside the bundle. A plain recursive copy can strip the
 * signature, after which macOS shows a generic icon and may refuse to launch.
 */

import { spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

const PERMISSIONS_HELP = [
  '  Writing to the destination needs macOS to authorise it, and a build step',
  '  cannot prompt for a password. Install per-user instead, which needs no',
  '  elevation and is picked up by Spotlight and Launchpad identically:',
  '',
  '    KILT_INSTALL_DIR=~/Applications bun run desktop:build',
  '',
  '  To make that the default, export it from your shell profile.',
].join('\n')

function fail(message: string, help?: string): never {
  console.error(`\n  ✗ ${message}\n`)
  if (help) {
    console.error(`${help}\n`)
  }
  process.exit(1)
}

if (process.env.KILT_SKIP_INSTALL === '1') {
  console.log('  ! Skipping install (KILT_SKIP_INSTALL).')
  process.exit(0)
}

// Host gate. Not fatal: `desktop:build` must keep working on Linux and Windows.
if (process.platform !== 'darwin') {
  console.log(
    `  ! Install is macOS-only; this host is ${process.platform}. Skipping ` +
      '(set KILT_INSTALL_DIR and run this on macOS to install).',
  )
  process.exit(0)
}

/** Expand a leading `~` so `~/Applications` works. */
function expandHome(p: string): string {
  return p.startsWith('~') ? join(homedir(), p.slice(1)) : p
}

const installDir = expandHome(process.env.KILT_INSTALL_DIR ?? '/Applications')
const source = join(ROOT, 'src-tauri', 'target', 'release', 'bundle', 'macos', 'Kilt.app')

if (!existsSync(source)) {
  fail(
    `No app bundle at ${source}\n` +
      '    Run `bun run desktop:build` first.',
  )
}

if (!existsSync(installDir)) {
  fail(
    `Destination ${installDir} does not exist.\n` +
      '    Create it, or point KILT_INSTALL_DIR at a directory that exists.',
  )
}

const destination = join(installDir, 'Kilt.app')

// Warn before starting if the destination is almost certainly not writable, so
// a later failure is explained rather than mysterious. This is a hint, not a
// guarantee: SIP, ACLs, and read-only volumes can still deny the write, which
// is why the copy error carries the same guidance.
try {
  accessSync(installDir, constants.W_OK)
} catch {
  fail(`Destination ${installDir} is not writable.`, PERMISSIONS_HELP)
}

// Replacing the bundle underneath a running process leaves it pointing at
// deleted inodes, and the next launch can appear to do nothing. Warn first.
const running = spawnSync('pgrep', ['-x', 'app'], { stdio: 'ignore' })
if (running.status === 0) {
  console.log('  ! Kilt appears to be running; quit it before installing.')
}

console.log(`  Installing ${source}`)
console.log(`         ->  ${destination}`)

// Remove first so a bundle with extra or removed files does not leave stale
// contents behind, then `ditto` to recreate it with signing and symlinks intact.
rmSync(destination, { recursive: true, force: true })

const copy = spawnSync('ditto', [source, destination], { stdio: 'ignore' })
if (copy.status !== 0) {
  const detail = copy.stderr?.toString().trim()
  if (detail) {
    console.error(`\n  ditto: ${detail.split('\n')[0]}\n`)
  }
  // ditto uses exit 1 for permission problems as well as genuine copy
  // failures, so point at the permissions fix whenever we have no better
  // diagnosis.
  fail(
    `Could not copy the app bundle to ${destination}.`,
    detail ? undefined : PERMISSIONS_HELP,
  )
}

// Re-sign in place. A copied bundle keeps its contents, but the signature can
// reference paths that no longer resolve, which makes macOS show a generic icon
// and refuse to launch. Re-signing is cheap and removes the failure mode.
const codesign = spawnSync('codesign', ['--force', '--deep', '--sign', '-', destination], {
  stdio: 'ignore',
})
if (codesign.status !== 0) {
  // Not fatal: an ad-hoc signature is a hardening step, not a requirement.
  console.log('  ! Could not re-sign after copy; using the bundle as-is.')
}

// Ask LaunchServices to re-index so Spotlight picks up the new icon and app
// name immediately, rather than after a cache expiry.
const lsregister = join(
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support',
  'lsregister',
)
if (existsSync(lsregister)) {
  spawnSync(lsregister, ['-f', destination], { stdio: 'ignore' })
}

console.log('  ✓ Installed and re-registered with LaunchServices.')
console.log(`    Launch it from ${installDir}, not from the build output.`)
