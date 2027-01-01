#!/usr/bin/env node
/**
 * AndyPhoneTool 多主题品牌图标与开屏图资源管线（C/D/E/F）。
 *
 * 依赖：仅使用 macOS 原生 `swift`（CoreGraphics / AppKit）与 `sips`，零 npm 外部依赖。
 *
 * 用法：
 *   1. 切换默认品牌主题并同步本地 iOS / Android 默认资源：
 *      node scripts/generate-brand-assets.mjs --default <dial|multitool|deck|prism>
 *
 *   2. 从原始概念 JPG 目录重新烘焙 4 套主题资源到 src/assets/images/brand/：
 *      node scripts/generate-brand-assets.mjs --source-dir <dir> [--default <theme>]
 *
 *      支持两种命名方式：
 *        - 标准命名：icon-<theme>.{jpg,jpeg,png}、splash-<theme>.{jpg,jpeg,png}
 *        - 概念稿模糊匹配（自动匹配对应主题的 icon 与 splash 源文件）
 *
 * 输出：
 *   - src/assets/images/brand/icon-{dial,multitool,deck,prism}.png          (1024×1024 opaque RGB)
 *   - src/assets/images/brand/splash-{dial,multitool,deck,prism}.png        (1024×1024 RGBA transparent)
 *   - src/assets/images/brand/adaptive-fg-{dial,multitool,deck,prism}.png   (1024×1024 RGBA transparent, ~66% safe zone)
 *   - src/assets/images/brand/adaptive-mono-{dial,multitool,deck,prism}.png (1024×1024 RGBA transparent, white silhouette)
 *   - src/assets/images/brand/thumb-icon-{dial,multitool,deck,prism}.jpg    (256×256 JPEG q=0.82)
 *   - src/assets/images/brand/thumb-splash-{dial,multitool,deck,prism}.png  (256×256 RGBA transparent)
 *   - 根默认资源（随 --default 同步）：
 *       src/assets/images/icon.png
 *       src/assets/images/splash-icon.png
 *       src/assets/images/android-icon-foreground.png
 *       src/assets/images/android-icon-background.png
 *       src/assets/images/android-icon-monochrome.png
 *       src/assets/images/favicon.png
 *   - 本地原生默认副本（目录存在时同步）：
 *       ios/AndyPhoneTool/Images.xcassets/AppIcon.appiconset/App-Icon-1024x1024@1x.png
 *       ios/AndyPhoneTool/Images.xcassets/SplashScreenLogo.imageset/image{,@2x,@3x}.png
 *       android/app/src/main/res/drawable-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/splashscreen_logo.png
 */

import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = resolve(__dirname, '..');
const BRAND_DIR = join(ROOT, 'src/assets/images/brand');
const IMAGES_DIR = join(ROOT, 'src/assets/images');

const THEMES = ['dial', 'multitool', 'deck', 'prism'];
const DEFAULT_THEME = 'dial';

const BG_HEX = { r: 0x0f, g: 0x11, b: 0x17 }; // #0F1117

const SOURCE_PATTERNS = {
  dial: {
    icon: [/^icon-dial\.(jpe?g|png)$/i, /^precision_dial_app_icon.*\.jpe?g$/i],
    splash: [/^splash-dial\.(jpe?g|png)$/i, /^splash_centerpiece_chronograph_dial_v2.*\.jpe?g$/i, /^splash_centerpiece_chronograph_dial.*\.jpe?g$/i],
  },
  multitool: {
    icon: [/^icon-multitool\.(jpe?g|png)$/i, /^andyphonetool_icon_direction_d.*\.jpe?g$/i],
    splash: [/^splash-multitool\.(jpe?g|png)$/i, /^splash_centerpiece_multitool_v2.*\.jpe?g$/i, /^splash_centerpiece_multitool.*\.jpe?g$/i],
  },
  deck: {
    icon: [/^icon-deck\.(jpe?g|png)$/i, /^app_icon_layered_glass_deck.*\.jpe?g$/i],
    splash: [/^splash-deck\.(jpe?g|png)$/i, /^splash_glass_deck_centerpiece_v2.*\.jpe?g$/i, /^splash_glass_deck_centerpiece.*\.jpe?g$/i],
  },
  prism: {
    icon: [/^icon-prism\.(jpe?g|png)$/i, /^andyphonetool_icon_direction_c_v2.*\.jpe?g$/i, /^andyphonetool_icon_direction_c.*\.jpe?g$/i],
    splash: [/^splash-prism\.(jpe?g|png)$/i, /^splash_optical_glass_prism_v2.*\.jpe?g$/i, /^splash_optical_glass_prism.*\.jpe?g$/i],
  },
};

const THEME_CONFIG = {
  dial: {
    splashFadeInner: 0.35,
    splashFadeOuter: 0.47,
    adaptiveScale: 0.61,
    monoLow: 0.14,
    monoHigh: 0.62,
    monoGamma: 0.78,
    monoEdgeBoost: 0.42,
    monoFloor: 0.10,
    solidInterior: true,
    interiorThreshold: 22.0,
  },
  multitool: {
    splashFadeInner: 0.36,
    splashFadeOuter: 0.48,
    adaptiveScale: 0.62,
    monoLow: 0.12,
    monoHigh: 0.58,
    monoGamma: 0.76,
    monoEdgeBoost: 0.46,
    monoFloor: 0.10,
    solidInterior: true,
    interiorThreshold: 20.0,
  },
  deck: {
    splashFadeInner: 0.36,
    splashFadeOuter: 0.48,
    adaptiveScale: 0.63,
    monoLow: 0.16,
    monoHigh: 0.72,
    monoGamma: 0.85,
    monoEdgeBoost: 0.50,
    monoFloor: 0.08,
    solidInterior: true,
    interiorThreshold: 24.0,
  },
  prism: {
    splashFadeInner: 0.35,
    splashFadeOuter: 0.47,
    adaptiveScale: 0.62,
    monoLow: 0.14,
    monoHigh: 0.68,
    monoGamma: 0.82,
    monoEdgeBoost: 0.44,
    monoFloor: 0.06,
    solidInterior: false,
    interiorThreshold: 24.0,
  },
};

const IOS_APP_ICON_PATH = 'ios/AndyPhoneTool/Images.xcassets/AppIcon.appiconset/App-Icon-1024x1024@1x.png';

const IOS_SPLASH_OUTPUTS = [
  { path: 'ios/AndyPhoneTool/Images.xcassets/SplashScreenLogo.imageset/image.png', size: 200 },
  { path: 'ios/AndyPhoneTool/Images.xcassets/SplashScreenLogo.imageset/image@2x.png', size: 400 },
  { path: 'ios/AndyPhoneTool/Images.xcassets/SplashScreenLogo.imageset/image@3x.png', size: 600 },
];

const ANDROID_SPLASH_OUTPUTS = [
  { path: 'android/app/src/main/res/drawable-mdpi/splashscreen_logo.png', size: 288 },
  { path: 'android/app/src/main/res/drawable-hdpi/splashscreen_logo.png', size: 432 },
  { path: 'android/app/src/main/res/drawable-xhdpi/splashscreen_logo.png', size: 576 },
  { path: 'android/app/src/main/res/drawable-xxhdpi/splashscreen_logo.png', size: 864 },
  { path: 'android/app/src/main/res/drawable-xxxhdpi/splashscreen_logo.png', size: 1152 },
];

const SWIFT_TOOL_SOURCE = String.raw`
import AppKit
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!

func fail(_ msg: String) -> Never {
    fputs(msg + "\n", stderr)
    exit(1)
}

func clamp01(_ x: Double) -> Double {
    return max(0.0, min(1.0, x))
}

func smoothstep(_ edge0: Double, _ edge1: Double, _ x: Double) -> Double {
    if edge1 <= edge0 { return x >= edge1 ? 1.0 : 0.0 }
    let t = clamp01((x - edge0) / (edge1 - edge0))
    return t * t * (3.0 - 2.0 * t)
}

func loadCGImage(_ path: String) -> CGImage {
    let url = URL(fileURLWithPath: path)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
          let cg = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
        fail("Failed to load image: \(path)")
    }
    return cg
}

func writeOpaqueRGBPNG(_ cg: CGImage, to path: String) {
    let w = cg.width
    let h = cg.height
    var rgba = [UInt8](repeating: 0, count: w * h * 4)
    guard let ctx = CGContext(
        data: &rgba,
        width: w,
        height: h,
        bitsPerComponent: 8,
        bytesPerRow: w * 4,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    ) else { fail("Failed to create RGB ctx") }
    ctx.setFillColor(CGColor(colorSpace: colorSpace, components: [15.0/255.0, 17.0/255.0, 23.0/255.0, 1.0])!)
    ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
    ctx.interpolationQuality = .high
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))

    // Copy to true 24-bit RGB (3 samples per pixel, no alpha channel)
    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: w,
        pixelsHigh: h,
        bitsPerSample: 8,
        samplesPerPixel: 3,
        hasAlpha: false,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: w * 3,
        bitsPerPixel: 24
    ), let dst = rep.bitmapData else {
        fail("Failed to create 24-bit NSBitmapImageRep")
    }
    for i in 0..<(w * h) {
        dst[i * 3] = rgba[i * 4]
        dst[i * 3 + 1] = rgba[i * 4 + 1]
        dst[i * 3 + 2] = rgba[i * 4 + 2]
    }
    guard let data = rep.representation(using: .png, properties: [:]) else {
        fail("Failed to encode opaque PNG: \(path)")
    }
    do {
        try data.write(to: URL(fileURLWithPath: path))
    } catch {
        fail("Failed to write \(path): \(error)")
    }
}

func writeRGBAPNG(pixels: [UInt8], width w: Int, height h: Int, to path: String) {
    // pixels is non-premultiplied RGBA8; convert to premultipliedLast for CoreGraphics
    var premul = [UInt8](repeating: 0, count: w * h * 4)
    for i in 0..<(w * h) {
        let a = Double(pixels[i * 4 + 3]) / 255.0
        premul[i * 4] = UInt8(clamp01(Double(pixels[i * 4]) / 255.0 * a) * 255.0 + 0.5)
        premul[i * 4 + 1] = UInt8(clamp01(Double(pixels[i * 4 + 1]) / 255.0 * a) * 255.0 + 0.5)
        premul[i * 4 + 2] = UInt8(clamp01(Double(pixels[i * 4 + 2]) / 255.0 * a) * 255.0 + 0.5)
        premul[i * 4 + 3] = pixels[i * 4 + 3]
    }
    let dataProvider = CGDataProvider(data: Data(premul) as CFData)!
    guard let cg = CGImage(
        width: w,
        height: h,
        bitsPerComponent: 8,
        bitsPerPixel: 32,
        bytesPerRow: w * 4,
        space: colorSpace,
        bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
        provider: dataProvider,
        decode: nil,
        shouldInterpolate: true,
        intent: .defaultIntent
    ) else { fail("Failed to create RGBA CGImage") }
    let rep = NSBitmapImageRep(cgImage: cg)
    guard let png = rep.representation(using: .png, properties: [:]) else {
        fail("Failed to encode RGBA PNG: \(path)")
    }
    do {
        try png.write(to: URL(fileURLWithPath: path))
    } catch {
        fail("Failed to write \(path): \(error)")
    }
}

func writeJPEG(_ cg: CGImage, size: Int, quality: Double, to path: String) {
    var rgba = [UInt8](repeating: 0, count: size * size * 4)
    guard let ctx = CGContext(
        data: &rgba,
        width: size,
        height: size,
        bitsPerComponent: 8,
        bytesPerRow: size * 4,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    ) else { fail("Failed to create JPEG ctx") }
    ctx.setFillColor(CGColor(colorSpace: colorSpace, components: [15.0/255.0, 17.0/255.0, 23.0/255.0, 1.0])!)
    ctx.fill(CGRect(x: 0, y: 0, width: size, height: size))
    ctx.interpolationQuality = .high
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: size, height: size))

    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: size,
        pixelsHigh: size,
        bitsPerSample: 8,
        samplesPerPixel: 3,
        hasAlpha: false,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: size * 3,
        bitsPerPixel: 24
    ), let dst = rep.bitmapData else { fail("Failed to create JPEG rep") }
    for i in 0..<(size * size) {
        dst[i * 3] = rgba[i * 4]
        dst[i * 3 + 1] = rgba[i * 4 + 1]
        dst[i * 3 + 2] = rgba[i * 4 + 2]
    }
    guard let jpg = rep.representation(using: .jpeg, properties: [.compressionFactor: NSNumber(value: quality)]) else {
        fail("Failed to encode JPEG: \(path)")
    }
    do {
        try jpg.write(to: URL(fileURLWithPath: path))
    } catch {
        fail("Failed to write \(path): \(error)")
    }
}

func renderSolidRGB(size: Int, r: UInt8, g: UInt8, b: UInt8, to path: String) {
    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: size,
        pixelsHigh: size,
        bitsPerSample: 8,
        samplesPerPixel: 3,
        hasAlpha: false,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: size * 3,
        bitsPerPixel: 24
    ), let dst = rep.bitmapData else { fail("Failed to create solid RGB rep") }
    for i in 0..<(size * size) {
        dst[i * 3] = r
        dst[i * 3 + 1] = g
        dst[i * 3 + 2] = b
    }
    guard let png = rep.representation(using: .png, properties: [:]) else {
        fail("Failed to encode solid PNG")
    }
    try! png.write(to: URL(fileURLWithPath: path))
}

func sampleRGB(_ cg: CGImage, size: Int) -> [UInt8] {
    var data = [UInt8](repeating: 0, count: size * size * 4)
    guard let ctx = CGContext(
        data: &data,
        width: size,
        height: size,
        bitsPerComponent: 8,
        bytesPerRow: size * 4,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    ) else { fail("Failed to create sample ctx") }
    ctx.interpolationQuality = .high
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: size, height: size))
    return data
}

func median(_ values: [Int]) -> Double {
    let sorted = values.sorted()
    let n = sorted.count
    if n == 0 { return 0 }
    if n % 2 == 1 { return Double(sorted[n / 2]) }
    return Double(sorted[n / 2 - 1] + sorted[n / 2]) / 2.0
}

func computeCornerBackground(_ rgba: [UInt8], size: Int) -> (Double, Double, Double) {
    var rs: [Int] = []
    var gs: [Int] = []
    var bs: [Int] = []
    let patch = 36
    let origins = [(4, 4), (size - patch - 4, 4), (4, size - patch - 4), (size - patch - 4, size - patch - 4)]
    for (ox, oy) in origins {
        for y in oy..<(oy + patch) {
            for x in ox..<(ox + patch) {
                let i = (y * size + x) * 4
                rs.append(Int(rgba[i]))
                gs.append(Int(rgba[i + 1]))
                bs.append(Int(rgba[i + 2]))
            }
        }
    }
    return (median(rs), median(gs), median(bs))
}

// Compute transparent splash RGBA (non-premultiplied) from a dark-background centerpiece JPG.
func extractSplashCutout(
    srcRGBA: [UInt8],
    size: Int,
    fadeInner: Double,
    fadeOuter: Double,
    solidInterior: Bool,
    interiorThreshold: Double
) -> [UInt8] {
    let bg = computeCornerBackground(srcRGBA, size: size)
    let count = size * size
    var dists = [Double](repeating: 0, count: count)
    var posLumDiff = [Double](repeating: 0, count: count)
    var maxPosChan = [Double](repeating: 0, count: count)

    for i in 0..<count {
        let r = Double(srcRGBA[i * 4])
        let g = Double(srcRGBA[i * 4 + 1])
        let b = Double(srcRGBA[i * 4 + 2])
        let dr = r - bg.0
        let dg = g - bg.1
        let db = b - bg.2
        dists[i] = sqrt(dr * dr + dg * dg + db * db)
        let pr = max(0.0, dr)
        let pg = max(0.0, dg)
        let pb = max(0.0, db)
        maxPosChan[i] = max(pr, max(pg, pb))
        posLumDiff[i] = 0.2126 * pr + 0.7152 * pg + 0.0722 * pb
    }

    // Flood-fill from image border through pixels below interiorThreshold to identify exterior.
    var isExterior = [Bool](repeating: false, count: count)
    var queue = [Int]()
    queue.reserveCapacity(count / 2)

    func pushIfCandidate(_ x: Int, _ y: Int) {
        let idx = y * size + x
        if !isExterior[idx] && dists[idx] < interiorThreshold {
            isExterior[idx] = true
            queue.append(idx)
        }
    }

    for x in 0..<size {
        pushIfCandidate(x, 0)
        pushIfCandidate(x, size - 1)
    }
    for y in 1..<(size - 1) {
        pushIfCandidate(0, y)
        pushIfCandidate(size - 1, y)
    }

    var head = 0
    while head < queue.count {
        let idx = queue[head]
        head += 1
        let x = idx % size
        let y = idx / size
        if x > 0 { pushIfCandidate(x - 1, y) }
        if x + 1 < size { pushIfCandidate(x + 1, y) }
        if y > 0 { pushIfCandidate(x, y - 1) }
        if y + 1 < size { pushIfCandidate(x, y + 1) }
    }

    // Soften exterior-to-interior boundary distance (1px dilation pass via simple neighbor check)
    // so dark metallic edge pixels don't get a jagged step.
    var nearInterior = [Bool](repeating: false, count: count)
    if solidInterior {
        for y in 1..<(size - 1) {
            for x in 1..<(size - 1) {
                let idx = y * size + x
                if !isExterior[idx] { continue }
                if !isExterior[idx - 1] || !isExterior[idx + 1] || !isExterior[idx - size] || !isExterior[idx + size] {
                    nearInterior[idx] = true
                }
            }
        }
    }

    var out = [UInt8](repeating: 0, count: count * 4)
    let cx = Double(size) * 0.5
    let cy = Double(size) * 0.5

    for y in 0..<size {
        for x in 0..<size {
            let idx = y * size + x
            let r = Double(srcRGBA[idx * 4])
            let g = Double(srcRGBA[idx * 4 + 1])
            let b = Double(srcRGBA[idx * 4 + 2])

            let dx = (Double(x) + 0.5 - cx) / Double(size)
            let dy = (Double(y) + 0.5 - cy) / Double(size)
            let rad = sqrt(dx * dx + dy * dy)
            let radialMask = 1.0 - smoothstep(fadeInner, fadeOuter, rad)

            // Base matte alpha for glows / semi-transparent optical regions:
            // Preserve faint colored glows (blue/green/amber) while eliminating JPEG dark noise.
            let distAlpha = smoothstep(5.5, 42.0, dists[idx])
            let glowAlpha = smoothstep(3.0, 28.0, maxPosChan[idx])
            let solidCoreAlpha = smoothstep(14.0, 32.0, posLumDiff[idx])
            var alpha = max(distAlpha * 0.92, glowAlpha * 0.85)
            alpha = max(alpha, solidCoreAlpha)

            // Make dark interior pixels opaque when surrounded by a closed metallic/glass rim
            if solidInterior && !isExterior[idx] {
                alpha = 1.0
            } else if solidInterior && nearInterior[idx] {
                alpha = max(alpha, 0.45 * smoothstep(4.0, 18.0, dists[idx]))
            }

            // Strongly suppress pure background noise outside object
            if isExterior[idx] && dists[idx] < 6.0 && maxPosChan[idx] < 4.5 {
                alpha = 0.0
            }

            alpha = clamp01(alpha * radialMask)

            // Color decontamination (un-premultiply relative to sampled dark background)
            var fr = r
            var fg = g
            var fb = b
            if alpha > 0.03 && alpha < 0.995 && isExterior[idx] {
                fr = clamp01(((r - (1.0 - alpha) * bg.0) / alpha) / 255.0) * 255.0
                fg = clamp01(((g - (1.0 - alpha) * bg.1) / alpha) / 255.0) * 255.0
                fb = clamp01(((b - (1.0 - alpha) * bg.2) / alpha) / 255.0) * 255.0
            }

            out[idx * 4] = UInt8(max(0.0, min(255.0, fr)) + 0.5)
            out[idx * 4 + 1] = UInt8(max(0.0, min(255.0, fg)) + 0.5)
            out[idx * 4 + 2] = UInt8(max(0.0, min(255.0, fb)) + 0.5)
            out[idx * 4 + 3] = UInt8(alpha * 255.0 + 0.5)
        }
    }
    return out
}

func makeCGImageFromNonPremulRGBA(_ pixels: [UInt8], size: Int) -> CGImage {
    var premul = [UInt8](repeating: 0, count: size * size * 4)
    for i in 0..<(size * size) {
        let a = Double(pixels[i * 4 + 3]) / 255.0
        premul[i * 4] = UInt8(clamp01(Double(pixels[i * 4]) / 255.0 * a) * 255.0 + 0.5)
        premul[i * 4 + 1] = UInt8(clamp01(Double(pixels[i * 4 + 1]) / 255.0 * a) * 255.0 + 0.5)
        premul[i * 4 + 2] = UInt8(clamp01(Double(pixels[i * 4 + 2]) / 255.0 * a) * 255.0 + 0.5)
        premul[i * 4 + 3] = pixels[i * 4 + 3]
    }
    let provider = CGDataProvider(data: Data(premul) as CFData)!
    return CGImage(
        width: size,
        height: size,
        bitsPerComponent: 8,
        bitsPerPixel: 32,
        bytesPerRow: size * 4,
        space: colorSpace,
        bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
        provider: provider,
        decode: nil,
        shouldInterpolate: true,
        intent: .defaultIntent
    )!
}

func findOpaqueBBox(_ pixels: [UInt8], size: Int, alphaThreshold: UInt8) -> CGRect {
    var minX = size, maxX = -1, minY = size, maxY = -1
    for y in 0..<size {
        for x in 0..<size {
            if pixels[(y * size + x) * 4 + 3] >= alphaThreshold {
                if x < minX { minX = x }
                if x > maxX { maxX = x }
                if y < minY { minY = y }
                if y > maxY { maxY = y }
            }
        }
    }
    if maxX < minX || maxY < minY {
        return CGRect(x: size / 4, y: size / 4, width: size / 2, height: size / 2)
    }
    return CGRect(x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1)
}

// Render adaptive foreground centered cleanly inside the inner safe-zone fraction (e.g., 0.62 of 1024).
func renderCenteredScaledRGBA(srcPixels: [UInt8], size: Int, safeFraction: Double, alphaThresholdForBBox: UInt8) -> [UInt8] {
    let bbox = findOpaqueBBox(srcPixels, size: size, alphaThreshold: alphaThresholdForBBox)
    let srcCG = makeCGImageFromNonPremulRGBA(srcPixels, size: size)
    guard let cropped = srcCG.cropping(to: bbox) else {
        fail("Failed to crop bbox \(bbox)")
    }
    let maxSide = max(bbox.width, bbox.height)
    let targetMax = Double(size) * safeFraction
    let scale = targetMax / Double(maxSide)
    let drawW = Double(bbox.width) * scale
    let drawH = Double(bbox.height) * scale
    let drawX = (Double(size) - drawW) * 0.5
    let drawY = (Double(size) - drawH) * 0.5

    var premul = [UInt8](repeating: 0, count: size * size * 4)
    guard let ctx = CGContext(
        data: &premul,
        width: size,
        height: size,
        bitsPerComponent: 8,
        bytesPerRow: size * 4,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { fail("Failed to create adaptive ctx") }
    ctx.clear(CGRect(x: 0, y: 0, width: size, height: size))
    ctx.interpolationQuality = .high
    ctx.draw(cropped, in: CGRect(x: drawX, y: drawY, width: drawW, height: drawH))

    // Convert premultiplied back to non-premultiplied RGBA
    var out = [UInt8](repeating: 0, count: size * size * 4)
    for i in 0..<(size * size) {
        let aByte = premul[i * 4 + 3]
        out[i * 4 + 3] = aByte
        if aByte == 0 { continue }
        let a = Double(aByte) / 255.0
        out[i * 4] = UInt8(clamp01((Double(premul[i * 4]) / 255.0) / a) * 255.0 + 0.5)
        out[i * 4 + 1] = UInt8(clamp01((Double(premul[i * 4 + 1]) / 255.0) / a) * 255.0 + 0.5)
        out[i * 4 + 2] = UInt8(clamp01((Double(premul[i * 4 + 2]) / 255.0) / a) * 255.0 + 0.5)
    }
    return out
}

// Derive a crisp white monochrome silhouette suitable for Android 13+ themed icons.
func buildMonochromeSilhouette(
    fgPixels: [UInt8],
    size: Int,
    low: Double,
    high: Double,
    gamma: Double,
    edgeBoost: Double,
    floor: Double
) -> [UInt8] {
    let count = size * size
    var lum = [Double](repeating: 0, count: count)
    var shapeA = [Double](repeating: 0, count: count)

    for i in 0..<count {
        let r = Double(fgPixels[i * 4]) / 255.0
        let g = Double(fgPixels[i * 4 + 1]) / 255.0
        let b = Double(fgPixels[i * 4 + 2]) / 255.0
        let a = Double(fgPixels[i * 4 + 3]) / 255.0
        shapeA[i] = a
        lum[i] = (0.2126 * r + 0.7152 * g + 0.0722 * b) * a
    }

    // Sobel edge magnitude on luminance to preserve crisp rims, ticks, star emblem, card borders
    var edge = [Double](repeating: 0, count: count)
    for y in 1..<(size - 1) {
        for x in 1..<(size - 1) {
            let i = y * size + x
            let gx = -lum[i - size - 1] + lum[i - size + 1]
                   - 2.0 * lum[i - 1] + 2.0 * lum[i + 1]
                   - lum[i + size - 1] + lum[i + size + 1]
            let gy = -lum[i - size - 1] - 2.0 * lum[i - size] - lum[i - size + 1]
                   + lum[i + size - 1] + 2.0 * lum[i + size] + lum[i + size + 1]
            edge[i] = min(1.0, sqrt(gx * gx + gy * gy) * 1.8)
        }
    }

    var out = [UInt8](repeating: 0, count: count * 4)
    for i in 0..<count {
        let a = shapeA[i]
        if a < 0.08 { continue }
        // Solid outer silhouette mask with strong tone contrast so it reads as an icon, not a blob
        let solidMask = smoothstep(0.18, 0.72, a)
        let normLum = clamp01((lum[i] / max(0.08, a) - low) / max(0.01, high - low))
        let curvedLum = pow(normLum, gamma)
        let tone = clamp01(max(curvedLum, floor) + edge[i] * edgeBoost)
        // Gently sharpen high-confidence strokes and suppress weak background haze inside
        let monoA = clamp01(solidMask * smoothstep(0.06, 0.90, tone) * (a > 0.85 ? 1.0 : a))
        out[i * 4] = 255
        out[i * 4 + 1] = 255
        out[i * 4 + 2] = 255
        out[i * 4 + 3] = UInt8(monoA * 255.0 + 0.5)
    }
    return out
}

func renderContactSheet(brandDir: String, outPath: String) {
    let themes = ["dial", "multitool", "deck", "prism"]
    let cell = 320
    let pad = 28
    let headerH = 44
    let labelH = 30
    let cols = 4
    let rows = 3 // Row 0: opaque icons, Row 1: splash over #0F1117, Row 2: adaptive-mono over dark slate #1E2430
    let width = cols * cell + (cols + 1) * pad
    let height = headerH + rows * (cell + labelH) + (rows + 1) * pad

    var buf = [UInt8](repeating: 0, count: width * height * 4)
    guard let ctx = CGContext(
        data: &buf,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: width * 4,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { fail("Failed to create contact sheet ctx") }

    // Canvas bg
    ctx.setFillColor(CGColor(colorSpace: colorSpace, components: [0.04, 0.045, 0.06, 1.0])!)
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))

    let nsCtx = NSGraphicsContext(cgContext: ctx, flipped: false)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = nsCtx

    func drawText(_ text: String, x: CGFloat, y: CGFloat, w: CGFloat, size: CGFloat, color: NSColor, bold: Bool = false) {
        let font = bold ? NSFont.boldSystemFont(ofSize: size) : NSFont.monospacedSystemFont(ofSize: size, weight: .medium)
        let attrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: color,
        ]
        let str = NSAttributedString(string: text, attributes: attrs)
        let rect = str.size()
        str.draw(at: NSPoint(x: x + (w - rect.width) * 0.5, y: y))
    }

    drawText(
        "AndyPhoneTool Brand Assets — Row 1: Opaque Icon | Row 2: Splash over #0F1117 | Row 3: Adaptive Mono over #1E2430",
        x: 0,
        y: CGFloat(height - 32),
        w: CGFloat(width),
        size: 16,
        color: NSColor(white: 0.90, alpha: 1.0),
        bold: true
    )

    let rowMeta: [(String, (String) -> String, CGColor, Bool)] = [
        ("icon", { "\(brandDir)/icon-\($0).png" }, CGColor(colorSpace: colorSpace, components: [15/255.0, 17/255.0, 23/255.0, 1.0])!, false),
        ("splash", { "\(brandDir)/splash-\($0).png" }, CGColor(colorSpace: colorSpace, components: [15/255.0, 17/255.0, 23/255.0, 1.0])!, true),
        ("adaptive-mono", { "\(brandDir)/adaptive-mono-\($0).png" }, CGColor(colorSpace: colorSpace, components: [30/255.0, 36/255.0, 48/255.0, 1.0])!, true),
    ]

    for (rIdx, (kind, pathFn, bgCol, drawSafeCircle)) in rowMeta.enumerated() {
        // CoreGraphics origin is bottom-left
        let visualRow = rIdx
        let yBase = CGFloat(height - headerH - pad - (visualRow + 1) * cell - visualRow * (labelH + pad))

        for (cIdx, theme) in themes.enumerated() {
            let xBase = CGFloat(pad + cIdx * (cell + pad))
            let rect = CGRect(x: xBase, y: yBase, width: CGFloat(cell), height: CGFloat(cell))

            // Cell background
            ctx.saveGState()
            let clipPath = CGPath(roundedRect: rect, cornerWidth: 18, cornerHeight: 18, transform: nil)
            ctx.addPath(clipPath)
            ctx.clip()
            ctx.setFillColor(bgCol)
            ctx.fill(rect)

            let cg = loadCGImage(pathFn(theme))
            ctx.interpolationQuality = .high
            ctx.draw(cg, in: rect)

            if drawSafeCircle {
                // Draw subtle dashed 66% safe-zone guide ring
                ctx.setStrokeColor(CGColor(colorSpace: colorSpace, components: [1.0, 1.0, 1.0, 0.16])!)
                ctx.setLineWidth(1.2)
                ctx.setLineDash(phase: 0, lengths: [5, 5])
                let safeR = CGFloat(cell) * 0.33
                ctx.addArc(center: CGPoint(x: rect.midX, y: rect.midY), radius: safeR, startAngle: 0, endAngle: .pi * 2, clockwise: false)
                ctx.strokePath()
            }
            ctx.restoreGState()

            // Crisp border to reveal any edge seam immediately
            ctx.saveGState()
            let borderPath = CGPath(roundedRect: rect, cornerWidth: 18, cornerHeight: 18, transform: nil)
            ctx.addPath(borderPath)
            ctx.setStrokeColor(CGColor(colorSpace: colorSpace, components: [1.0, 1.0, 1.0, 0.12])!)
            ctx.setLineWidth(1.0)
            ctx.strokePath()
            ctx.restoreGState()

            drawText(
                "\(kind)-\(theme)",
                x: xBase,
                y: yBase - 22,
                w: CGFloat(cell),
                size: 13,
                color: NSColor(white: 0.78, alpha: 1.0)
            )
        }
    }

    NSGraphicsContext.restoreGraphicsState()

    guard let outCG = ctx.makeImage() else { fail("Failed to make contact sheet CGImage") }
    let rep = NSBitmapImageRep(cgImage: outCG)
    guard let png = rep.representation(using: .png, properties: [:]) else {
        fail("Failed to encode contact sheet PNG")
    }
    try! png.write(to: URL(fileURLWithPath: outPath))
}

let args = CommandLine.arguments
guard args.count >= 2 else { fail("Missing command") }
let cmd = args[1]

switch cmd {
case "bake-theme":
    // bake-theme <theme> <iconSrc> <splashSrc> <brandDir> <fadeInner> <fadeOuter> <adaptiveScale> <monoLow> <monoHigh> <monoGamma> <monoEdgeBoost> <monoFloor> <solidInterior> <interiorThreshold>
    guard args.count == 15 else { fail("bake-theme arg count mismatch: \(args.count)") }
    let theme = args[2]
    let iconSrc = args[3]
    let splashSrc = args[4]
    let brandDir = args[5]
    let fadeInner = Double(args[6])!
    let fadeOuter = Double(args[7])!
    let adaptiveScale = Double(args[8])!
    let monoLow = Double(args[9])!
    let monoHigh = Double(args[10])!
    let monoGamma = Double(args[11])!
    let monoEdgeBoost = Double(args[12])!
    let monoFloor = Double(args[13])!
    let solidInterior = args[14] == "1"
    // Use standard threshold passed via env or fallback
    let interiorThreshold = Double(ProcessInfo.processInfo.environment["INTERIOR_THRESHOLD"] ?? "22.0")!

    let size = 1024
    let iconCG = loadCGImage(iconSrc)
    let splashCG = loadCGImage(splashSrc)

    // 1. Opaque 1024x1024 RGB icon PNG
    let iconOut = "\(brandDir)/icon-\(theme).png"
    writeOpaqueRGBPNG(iconCG, to: iconOut)

    // 2. Transparent 1024x1024 RGBA splash PNG
    let splashSrcRGBA = sampleRGB(splashCG, size: size)
    let splashRGBA = extractSplashCutout(
        srcRGBA: splashSrcRGBA,
        size: size,
        fadeInner: fadeInner,
        fadeOuter: fadeOuter,
        solidInterior: solidInterior,
        interiorThreshold: interiorThreshold
    )
    let splashOut = "\(brandDir)/splash-\(theme).png"
    writeRGBAPNG(pixels: splashRGBA, width: size, height: size, to: splashOut)

    // 3. Adaptive foreground (centerpiece scaled cleanly inside ~66% safe zone)
    let fgRGBA = renderCenteredScaledRGBA(
        srcPixels: splashRGBA,
        size: size,
        safeFraction: adaptiveScale,
        alphaThresholdForBBox: 90
    )
    let fgOut = "\(brandDir)/adaptive-fg-\(theme).png"
    writeRGBAPNG(pixels: fgRGBA, width: size, height: size, to: fgOut)

    // 4. Adaptive monochrome silhouette (white RGB, contrast-sculpted alpha)
    let monoRGBA = buildMonochromeSilhouette(
        fgPixels: fgRGBA,
        size: size,
        low: monoLow,
        high: monoHigh,
        gamma: monoGamma,
        edgeBoost: monoEdgeBoost,
        floor: monoFloor
    )
    let monoOut = "\(brandDir)/adaptive-mono-\(theme).png"
    writeRGBAPNG(pixels: monoRGBA, width: size, height: size, to: monoOut)

    // 5. Lightweight 256x256 JPEG icon thumb (q=0.82)
    let thumbIconOut = "\(brandDir)/thumb-icon-\(theme).jpg"
    writeJPEG(loadCGImage(iconOut), size: 256, quality: 0.82, to: thumbIconOut)

    // 6. Lightweight 256x256 RGBA transparent splash thumb
    let splashOutCG = loadCGImage(splashOut)
    var tPremul = [UInt8](repeating: 0, count: 256 * 256 * 4)
    guard let tCtx = CGContext(
        data: &tPremul,
        width: 256,
        height: 256,
        bitsPerComponent: 8,
        bytesPerRow: 256 * 4,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { fail("Failed to create thumb ctx") }
    tCtx.clear(CGRect(x: 0, y: 0, width: 256, height: 256))
    tCtx.interpolationQuality = .high
    tCtx.draw(splashOutCG, in: CGRect(x: 0, y: 0, width: 256, height: 256))
    if let tCG = tCtx.makeImage() {
        let rep = NSBitmapImageRep(cgImage: tCG)
        let png = rep.representation(using: .png, properties: [:])!
        try! png.write(to: URL(fileURLWithPath: "\(brandDir)/thumb-splash-\(theme).png"))
    }

case "solid-rgb":
    guard args.count == 7 else { fail("solid-rgb <size> <r> <g> <b> <out>") }
    renderSolidRGB(
        size: Int(args[2])!,
        r: UInt8(args[3])!,
        g: UInt8(args[4])!,
        b: UInt8(args[5])!,
        to: args[6]
    )

case "opaque-resize":
    guard args.count == 5 else { fail("opaque-resize <src> <size> <out>") }
    let src = loadCGImage(args[2])
    let size = Int(args[3])!
    var rgba = [UInt8](repeating: 0, count: size * size * 4)
    let ctx = CGContext(
        data: &rgba,
        width: size,
        height: size,
        bitsPerComponent: 8,
        bytesPerRow: size * 4,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    )!
    ctx.interpolationQuality = .high
    ctx.draw(src, in: CGRect(x: 0, y: 0, width: size, height: size))
    let scaled = ctx.makeImage()!
    writeOpaqueRGBPNG(scaled, to: args[4])

case "contact-sheet":
    guard args.count == 4 else { fail("contact-sheet <brandDir> <outPath>") }
    renderContactSheet(brandDir: args[2], outPath: args[3])

default:
    fail("Unknown command: \(cmd)")
}
`;

function parseArgs(argv) {
  const opts = {
    defaultTheme: DEFAULT_THEME,
    sourceDir: null,
    contactSheet: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--default') {
      const val = argv[++i];
      if (!val || !THEMES.includes(val)) {
        throw new Error(`--default 必须是以下之一：${THEMES.join(' | ')}`);
      }
      opts.defaultTheme = val;
    } else if (arg === '--source-dir') {
      opts.sourceDir = argv[++i] ? resolve(argv[i]) : null;
      if (!opts.sourceDir) {
        throw new Error('--source-dir 需要指定目录路径');
      }
    } else if (arg === '--contact-sheet') {
      opts.contactSheet = argv[++i] ? resolve(argv[i]) : null;
      if (!opts.contactSheet) {
        throw new Error('--contact-sheet 需要指定输出路径');
      }
    } else if (arg === '--help' || arg === '-h') {
      console.log('用法: node scripts/generate-brand-assets.mjs [--source-dir <dir>] [--default <dial|multitool|deck|prism>] [--contact-sheet <path>]');
      process.exit(0);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return opts;
}

function ensureMacEnvironment() {
  if (process.platform !== 'darwin') {
    console.error('错误：scripts/generate-brand-assets.mjs 依赖 macOS 原生 swift 与 sips。');
    process.exit(1);
  }
  for (const bin of ['swiftc', 'sips']) {
    if (spawnSync('which', [bin], { stdio: 'ignore' }).status !== 0) {
      console.error(`错误：未检测到 ${bin}，请先安装 Xcode Command Line Tools（xcode-select --install）。`);
      process.exit(1);
    }
  }
}

function runOrThrow(cmd, args, label, env = process.env) {
  const result = spawnSync(cmd, args, { encoding: 'utf8', env });
  if (result.status !== 0) {
    throw new Error(`${label} 失败（退出码 ${result.status}）：${result.stderr || result.stdout}`);
  }
}

function resolveSourceFile(dir, patterns, label) {
  const entries = readdirSync(dir);
  for (const pattern of patterns) {
    const match = entries.find((name) => pattern.test(name));
    if (match) return join(dir, match);
  }
  throw new Error(`在目录 ${dir} 中未找到 ${label} 源文件`);
}

function compileSwiftTool(workDir) {
  const swiftSrc = join(workDir, 'brand_tool.swift');
  const binPath = join(workDir, 'brand_tool');
  writeFileSync(swiftSrc, SWIFT_TOOL_SOURCE, 'utf8');
  runOrThrow('swiftc', ['-O', swiftSrc, '-o', binPath], '编译品牌图像工具');
  return binPath;
}

function bakeAllThemes(sourceDir, binPath) {
  mkdirSync(BRAND_DIR, { recursive: true });
  for (const theme of THEMES) {
    const iconSrc = resolveSourceFile(sourceDir, SOURCE_PATTERNS[theme].icon, `${theme} icon`);
    const splashSrc = resolveSourceFile(sourceDir, SOURCE_PATTERNS[theme].splash, `${theme} splash`);
    const cfg = THEME_CONFIG[theme];

    console.log(`正在烘焙主题 [${theme}]...`);
    runOrThrow(
      binPath,
      [
        'bake-theme',
        theme,
        iconSrc,
        splashSrc,
        BRAND_DIR,
        String(cfg.splashFadeInner),
        String(cfg.splashFadeOuter),
        String(cfg.adaptiveScale),
        String(cfg.monoLow),
        String(cfg.monoHigh),
        String(cfg.monoGamma),
        String(cfg.monoEdgeBoost),
        String(cfg.monoFloor),
        cfg.solidInterior ? '1' : '0',
      ],
      `烘焙主题 ${theme}`,
      { ...process.env, INTERIOR_THRESHOLD: String(cfg.interiorThreshold) },
    );
    console.log(`✔ brand/*-${theme}.*`);
  }
}

function applyDefaultTheme(defaultTheme, binPath) {
  const iconSrc = join(BRAND_DIR, `icon-${defaultTheme}.png`);
  const splashSrc = join(BRAND_DIR, `splash-${defaultTheme}.png`);
  const fgSrc = join(BRAND_DIR, `adaptive-fg-${defaultTheme}.png`);
  const monoSrc = join(BRAND_DIR, `adaptive-mono-${defaultTheme}.png`);

  for (const required of [iconSrc, splashSrc, fgSrc, monoSrc]) {
    if (!existsSync(required)) {
      throw new Error(`缺少主题资源：${required}（请先使用 --source-dir <dir> 烘焙）`);
    }
  }

  mkdirSync(IMAGES_DIR, { recursive: true });
  copyFileSync(iconSrc, join(IMAGES_DIR, 'icon.png'));
  copyFileSync(splashSrc, join(IMAGES_DIR, 'splash-icon.png'));
  copyFileSync(fgSrc, join(IMAGES_DIR, 'android-icon-foreground.png'));
  copyFileSync(monoSrc, join(IMAGES_DIR, 'android-icon-monochrome.png'));

  runOrThrow(
    binPath,
    ['solid-rgb', '1024', String(BG_HEX.r), String(BG_HEX.g), String(BG_HEX.b), join(IMAGES_DIR, 'android-icon-background.png')],
    '生成 android-icon-background.png',
  );
  runOrThrow(
    binPath,
    ['opaque-resize', iconSrc, '64', join(IMAGES_DIR, 'favicon.png')],
    '生成 favicon.png',
  );

  console.log(`✔ 根默认资源已切换为主题 [${defaultTheme}]`);

  // 更新本地 iOS 默认图标与开屏资源（如果 ios/ 已存在）
  const iosAppIconTarget = join(ROOT, IOS_APP_ICON_PATH);
  if (existsSync(dirname(iosAppIconTarget))) {
    copyFileSync(iconSrc, iosAppIconTarget);
    console.log(`✔ ${IOS_APP_ICON_PATH}`);
  }

  const iosSplashDir = dirname(join(ROOT, IOS_SPLASH_OUTPUTS[0].path));
  if (existsSync(iosSplashDir)) {
    for (const item of IOS_SPLASH_OUTPUTS) {
      const target = join(ROOT, item.path);
      runOrThrow('sips', ['-z', String(item.size), String(item.size), splashSrc, '--out', target], `生成 ${item.path}`);
      console.log(`✔ ${item.path} (${item.size}×${item.size})`);
    }
  }

  // 更新本地 Android 默认开屏图（如果 android/app/src/main/res 已存在）
  const androidResRoot = join(ROOT, 'android/app/src/main/res');
  if (existsSync(androidResRoot)) {
    for (const item of ANDROID_SPLASH_OUTPUTS) {
      const target = join(ROOT, item.path);
      mkdirSync(dirname(target), { recursive: true });
      runOrThrow('sips', ['-z', String(item.size), String(item.size), splashSrc, '--out', target], `生成 ${item.path}`);
      console.log(`✔ ${item.path} (${item.size}×${item.size})`);
    }
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  ensureMacEnvironment();

  const workDir = mkdtempSync(join(tmpdir(), 'aptool-brand-'));
  try {
    const binPath = compileSwiftTool(workDir);
    if (opts.sourceDir) {
      if (!existsSync(opts.sourceDir)) {
        throw new Error(`源目录不存在：${opts.sourceDir}`);
      }
      bakeAllThemes(opts.sourceDir, binPath);
    }
    applyDefaultTheme(opts.defaultTheme, binPath);
    if (opts.contactSheet) {
      mkdirSync(dirname(opts.contactSheet), { recursive: true });
      runOrThrow(binPath, ['contact-sheet', BRAND_DIR, opts.contactSheet], '生成视觉检查拼版');
      console.log(`✔ 拼版已输出：${opts.contactSheet}`);
    }
    console.log('\n品牌资源管线执行完成。');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

main();
