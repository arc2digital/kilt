/**
 * Regenerate the Tauri icon set from the source artwork.
 *
 * macOS "Big Sur" icon grid expects artwork to occupy ~824/1024 = 80.5% of the
 * canvas, leaving ~100px of transparent padding per side. Source art that is
 * full-bleed (0% padding) renders oversized in the Dock and app switcher, so we
 * inset it before handing it to `tauri icon`.
 *
 * NOTE: this only fixes the grid inset. It deliberately does not try to reshape
 * the corners. The source art is a circular fillet of ~0.159 of the tile, while
 * macOS uses a continuous-curvature squircle starting at ~0.227 and closing much
 * later - a difference that does read as slightly pinched next to system icons.
 * That cannot be corrected by post-processing: a mask can only cut a corner in,
 * never widen it, and widening by filling the corner chews notches out of the K
 * glyph because the artwork reaches the tile edge. Fix it in the source art.
 *
 * Run with: bun run icons
 */

import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const SOURCE = "public/kilt-logo.png"
const OUTPUT_DIR = "src-tauri/icons"
const BUILDER = "scripts/build-icon-master.swift"
const BINARY = "build-icon-master"
const CONTENT_FRACTION = "0.8047" // 824/1024, the Apple Big Sur grid
const CORNER_RADIUS = "0.227" // macOS squircle, fitted from Finder.icns

if (!existsSync(SOURCE)) {
  console.error(`Missing source artwork: ${SOURCE}`)
  process.exit(1)
}

const tmp = mkdtempSync(join(tmpdir(), "kilt-icon-"))
const binaryPath = join(tmp, BINARY)
const masterPath = join(tmp, "master.png")

try {
  // 1. Build a grid-compliant, 8-bit RGBA master from the source artwork.
  execFileSync("swiftc", ["-O", BUILDER, "-o", binaryPath], { stdio: "inherit" })
  execFileSync(
    binaryPath,
    [SOURCE, masterPath, CONTENT_FRACTION, CORNER_RADIUS],
    { stdio: "inherit" },
  )

  // 2. Expand the master into every platform size.
  execFileSync("bunx", ["tauri", "icon", masterPath, "-o", OUTPUT_DIR], {
    stdio: "inherit",
  })

  console.log(`\nIcon set regenerated from ${SOURCE} in ${OUTPUT_DIR}`)
  console.log(
    "If macOS still shows a stale icon, flush the icon cache:\n" +
      "  killall Dock\n" +
      "  sudo rm -rf /private/var/folders/*/*/C/com.apple.iconservices\n" +
      "  sudo killall -9 com.apple.iconservicesd iconservicesagent",
  )
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
