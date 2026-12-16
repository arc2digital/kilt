#!/usr/bin/env swift
// Build a macOS-grid-compliant master app icon from a bare logo glyph.
//
// Takes a transparent logo (e.g. public/kilt-logo.png), lays it on a filled
// rounded tile, insets the result to the macOS icon grid, and writes a 1024px
// 8-bit RGBA master ready for `tauri icon`.
//
// Two knobs, both passed as arguments by build-icons.ts:
//
//   <contentFraction>  artwork size as a fraction of the canvas.
//                      0.8047 = 824/1024, the Apple "Big Sur" grid.
//   <radiusFraction>   corner radius as a fraction of the tile width.
//                      0.227 reproduces the macOS squircle (fitted from
//                      Finder.icns). 0 = square corners.
//
// usage: build-icon-master <logo.png> <out.png> [contentFraction] [radiusFraction]

import AppKit
import CoreGraphics

let args = CommandLine.arguments
guard args.count >= 3 else {
    FileHandle.standardError.write("usage: build-icon-master <src> <dst> [fraction] [radius]\n".data(using: .utf8)!)
    exit(2)
}

let srcPath = args[1]
let dstPath = args[2]
let canvas = 1024
let fraction = args.count >= 4 ? (Double(args[3]) ?? 0.8047) : 0.8047
let content = Int((Double(canvas) * fraction).rounded())

/// Corner radius, as a fraction of the tile width.
///
/// This is the knob for the icon's corner rounding. It is applied as a mask
/// AFTER the artwork has been scaled to the grid, so it only ever cuts corners
/// in - it cannot round a corner that is already tighter than this value. If
/// you want a LARGER radius than the source art has, re-export the source with
/// a bigger radius instead.
///
/// macOS uses ~0.227 (Finder.icns). Set it to 0 for square corners.
///
/// This is a plain circular arc, not Apple's continuous-curvature squircle. The
/// arc is what border-radius produces everywhere else in the app, so the icon
/// matches the in-app `.brand-mark` tile in src/kilt.css.
let cornerRadiusFraction = args.count >= 5 ? (Double(args[4]) ?? 0) : 0

/// Tile background colour (the brand lime) and glyph colour.
let TILE_HEX: (r: Double, g: Double, b: Double) = (0xc6, 0xf3, 0x6b)
let GLYPH_HEX: (r: Double, g: Double, b: Double) = (0x11, 0x13, 0x18)

/// How much of the tile the glyph occupies, as a fraction of tile width.
let glyphScale = 0.682 // 10% larger than the previous 0.62 scale

/// A circular-arc corner mask, applied to a premultiplied 8-bit RGBA tile.
func applyCornerMask(_ pixels: inout [UInt8], size: Int, radius: Double) {
    if radius <= 0 { return }
    let f = Double(size)
    let last = f - 1
    for y in 0..<size {
        let fy = Double(y)
        for x in 0..<size {
            let fx = Double(x)
            // Distance from the two nearest edges, zeroed away from the corners.
            let dx = max(radius - fx, 0, fx - (last - radius))
            let dy = max(radius - fy, 0, fy - (last - radius))
            guard dx > 0 || dy > 0 else { continue }
            let dist = (dx * dx + dy * dy).squareRoot()
            let coverage = max(0, min(1, radius + 0.5 - dist))
            if coverage >= 1 { continue }
            let o = (y * size + x) * 4
            pixels[o] = UInt8(Double(pixels[o]) * coverage)
            pixels[o + 1] = UInt8(Double(pixels[o + 1]) * coverage)
            pixels[o + 2] = UInt8(Double(pixels[o + 2]) * coverage)
            pixels[o + 3] = UInt8(Double(pixels[o + 3]) * coverage)
        }
    }
}

func makeContext(_ size: Int) -> CGContext? {
    CGContext(
        data: nil,
        width: size,
        height: size,
        bitsPerComponent: 8,
        bytesPerRow: size * 4,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    )
}

/// Rasterise any image into a tightly-defined 8-bit RGBA buffer so pixel reads
/// are unambiguous regardless of the source's bit depth (the source is 16-bit).
func rasterize(_ image: CGImage, size: Int) -> [UInt8]? {
    guard let ctx = makeContext(size) else { return nil }
    ctx.interpolationQuality = .high
    ctx.clear(CGRect(x: 0, y: 0, width: size, height: size))
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: size, height: size))
    guard let d = ctx.data else { return nil }
    return Array(UnsafeBufferPointer(start: d.assumingMemoryBound(to: UInt8.self), count: size * size * 4))
}

func report(_ pixels: [UInt8], _ size: Int, _ label: String) {
    var minX = size, minY = size, maxX = -1, maxY = -1
    var lime = 0
    for y in 0..<size {
        for x in 0..<size {
            let o = (y * size + x) * 4
            if pixels[o + 3] > 8 {
                if x < minX { minX = x }
                if x > maxX { maxX = x }
                if y < minY { minY = y }
                if y > maxY { maxY = y }
                let r = Int(pixels[o]), g = Int(pixels[o + 1]), b = Int(pixels[o + 2])
                if abs(r - 0xc6) < 30 && abs(g - 0xf3) < 30 && abs(b - 0x6b) < 45 { lime += 1 }
            }
        }
    }
    guard maxX >= 0 else {
        print("  \(label): fully transparent")
        return
    }
    let f = Double(size)
    print("  \(label) \(size)x\(size)  padding L\(String(format: "%.1f", Double(minX) / f * 100))% T\(String(format: "%.1f", Double(minY) / f * 100))% R\(String(format: "%.1f", Double(f - 1 - Double(maxX)) / f * 100))% B\(String(format: "%.1f", Double(f - 1 - Double(maxY)) / f * 100))%")
    print("  \(label) artwork \(maxX - minX + 1)px = \(String(format: "%.1f", Double(maxX - minX + 1) / f * 100))% of canvas  |  lime pixels: \(lime)")
}

guard let srcImage = NSImage(contentsOfFile: srcPath)?.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    FileHandle.standardError.write("cannot load \(srcPath)\n".data(using: .utf8)!)
    exit(1)
}

if let flat = rasterize(srcImage, size: canvas) {
    report(flat, canvas, "source")
}

// 1. Build the tile: a filled rounded square, the size of the grid tile.
let tileRadius = Double(content) * cornerRadiusFraction
var tilePixels = [UInt8](repeating: 0, count: content * content * 4)
for y in 0..<content {
    for x in 0..<content {
        let o = (y * content + x) * 4
        tilePixels[o] = UInt8(TILE_HEX.r)
        tilePixels[o + 1] = UInt8(TILE_HEX.g)
        tilePixels[o + 2] = UInt8(TILE_HEX.b)
        tilePixels[o + 3] = 255
    }
}
if cornerRadiusFraction > 0 {
    applyCornerMask(&tilePixels, size: content, radius: tileRadius)
}

// 2. Composite the logo over the tile, preserving its internal detail.
//
// The logo is a two-tone stencil: a solid dark shape (the K and the kilt) with
// white cut-outs carrying the kilt's internal detail - the tartan grid, the
// window panes, the buckle. That detail lives in the RGB channels, not the
// alpha: the alpha channel is flat (fully opaque inside the shape, fully
// transparent outside).
//
// So we must not treat alpha as coverage and paint one flat ink colour over it,
// which flattens the glyph and erases every cut-out. Instead we keep the logo's
// own luminance: dark parts of the logo take the ink colour, and its light
// cut-outs fall through to the lime tile. That reproduces the artwork exactly.
guard let glyphCtx = makeContext(content) else { exit(1) }
glyphCtx.interpolationQuality = .high
glyphCtx.clear(CGRect(x: 0, y: 0, width: content, height: content))
let glyphSide = Double(content) * glyphScale
let glyphOrigin = (Double(content) - glyphSide) / 2
glyphCtx.draw(
    srcImage,
    in: CGRect(x: glyphOrigin, y: glyphOrigin, width: glyphSide, height: glyphSide)
)

if let glyphData = glyphCtx.data {
    let glyph = Array(UnsafeBufferPointer(start: glyphData.assumingMemoryBound(to: UInt8.self), count: content * content * 4))
    for i in 0..<(content * content) {
        let o = i * 4
        let a = Double(glyph[o + 3]) / 255.0
        guard a > 0.004 else { continue }

        // The logo is drawn as a dark shape with light cut-outs. Rec. 601
        // luminance gives 0 on the dark shape and ~1 on the light cut-outs.
        let r = Double(glyph[o]), g = Double(glyph[o + 1]), b = Double(glyph[o + 2])
        let luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
        // Contrast-stretch the two tones so the cut-outs read as clean lime
        // regardless of the source's exact blacks and whites.
        let ink = max(0, min(1, (0.55 - luma) / 0.35))
        let coverage = ink * a

        tilePixels[o] = UInt8(GLYPH_HEX.r * coverage + Double(tilePixels[o]) * (1 - coverage))
        tilePixels[o + 1] = UInt8(GLYPH_HEX.g * coverage + Double(tilePixels[o + 1]) * (1 - coverage))
        tilePixels[o + 2] = UInt8(GLYPH_HEX.b * coverage + Double(tilePixels[o + 2]) * (1 - coverage))
        tilePixels[o + 3] = 255
    }
}

// 3. Place the finished tile on the padded canvas.
guard let ctx = makeContext(canvas),
      let tileImage = CGContext(
        data: &tilePixels,
        width: content,
        height: content,
        bitsPerComponent: 8,
        bytesPerRow: content * 4,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
      )?.makeImage() else { exit(1) }
ctx.clear(CGRect(x: 0, y: 0, width: canvas, height: canvas))
let pad = (canvas - content) / 2
ctx.interpolationQuality = .high
ctx.draw(tileImage, in: CGRect(x: pad, y: pad, width: content, height: content))

guard let out = ctx.makeImage() else { exit(1) }

if cornerRadiusFraction > 0 {
    print("  corner radius: \(Int(tileRadius))px on a \(content)px tile (\(cornerRadiusFraction) of tile width)")
} else {
    print("  corner radius: 0 (square corners)")
}
print("  tile #\(String(format: "%02x%02x%02x", Int(TILE_HEX.r), Int(TILE_HEX.g), Int(TILE_HEX.b)))  glyph #\(String(format: "%02x%02x%02x", Int(GLYPH_HEX.r), Int(GLYPH_HEX.g), Int(GLYPH_HEX.b)))  glyph scale \(glyphScale)")

if let flat = rasterize(out, size: canvas) {
    report(flat, canvas, "master ")
}

let rep = NSBitmapImageRep(cgImage: out)
guard let png = rep.representation(using: .png, properties: [:]) else {
    FileHandle.standardError.write("failed to encode PNG\n".data(using: .utf8)!)
    exit(1)
}
try png.write(to: URL(fileURLWithPath: dstPath))
print("  wrote \(dstPath) (\(content)px artwork on a \(canvas)x\(canvas) canvas)")
