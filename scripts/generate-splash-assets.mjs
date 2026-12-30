#!/usr/bin/env node
/**
 * 生成 AndyPhoneTool 深空工程风开屏图（Splash Screen）透明底主图与全平台多倍率资源。
 *
 * 依赖：仅使用 macOS 原生 `swift`（CoreGraphics / AppKit）与 `sips`，零 npm 外部依赖。
 * 输出：
 *   - src/assets/images/splash-icon.png (1024×1024)
 *   - ios/AndyPhoneTool/Images.xcassets/SplashScreenLogo.imageset/image{,@2x,@3x}.png (200/400/600)
 *   - android/app/src/main/res/drawable-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/splashscreen_logo.png (288/432/576/864/1152)
 */

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = resolve(__dirname, '..');

const MASTER_SIZE = 1152;

const OUTPUTS = [
  { path: 'src/assets/images/splash-icon.png', size: 1024 },
  { path: 'ios/AndyPhoneTool/Images.xcassets/SplashScreenLogo.imageset/image.png', size: 200 },
  { path: 'ios/AndyPhoneTool/Images.xcassets/SplashScreenLogo.imageset/image@2x.png', size: 400 },
  { path: 'ios/AndyPhoneTool/Images.xcassets/SplashScreenLogo.imageset/image@3x.png', size: 600 },
  { path: 'android/app/src/main/res/drawable-mdpi/splashscreen_logo.png', size: 288 },
  { path: 'android/app/src/main/res/drawable-hdpi/splashscreen_logo.png', size: 432 },
  { path: 'android/app/src/main/res/drawable-xhdpi/splashscreen_logo.png', size: 576 },
  { path: 'android/app/src/main/res/drawable-xxhdpi/splashscreen_logo.png', size: 864 },
  { path: 'android/app/src/main/res/drawable-xxxhdpi/splashscreen_logo.png', size: 1152 },
];

const SWIFT_RENDERER_SOURCE = String.raw`
import AppKit
import CoreGraphics
import Foundation

guard CommandLine.arguments.count >= 3,
      let sizePx = Int(CommandLine.arguments[2]),
      sizePx > 0 else {
    fputs("Usage: render <output-path> <size-px>\n", stderr)
    exit(1)
}

let outputPath = CommandLine.arguments[1]
let size = CGFloat(sizePx)
let s = size / 1024.0
let cx = size * 0.5
let cy = size * 0.5

let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()

func rgba(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1.0) -> CGColor {
    return CGColor(colorSpace: colorSpace, components: [r, g, b, a])!
}

func hex(_ value: UInt32, _ alpha: CGFloat = 1.0) -> CGColor {
    let r = CGFloat((value >> 16) & 0xFF) / 255.0
    let g = CGFloat((value >> 8) & 0xFF) / 255.0
    let b = CGFloat(value & 0xFF) / 255.0
    return rgba(r, g, b, alpha)
}

func makeGradient(_ colors: [CGColor], _ locations: [CGFloat]) -> CGGradient {
    return CGGradient(colorsSpace: colorSpace, colors: colors as CFArray, locations: locations)!
}

func drawRadialGlow(
    _ ctx: CGContext,
    center: CGPoint,
    radius: CGFloat,
    colors: [CGColor],
    locations: [CGFloat]
) {
    let grad = makeGradient(colors, locations)
    ctx.drawRadialGradient(
        grad,
        startCenter: center,
        startRadius: 0,
        endCenter: center,
        endRadius: radius,
        options: []
    )
}

// 创建透明底 RGBA 位图上下文
guard let ctx = CGContext(
    data: nil,
    width: sizePx,
    height: sizePx,
    bitsPerComponent: 8,
    bytesPerRow: sizePx * 4,
    space: colorSpace,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
) else {
    fputs("Failed to create CGContext\n", stderr)
    exit(1)
}

ctx.setAllowsAntialiasing(true)
ctx.setShouldAntialias(true)
ctx.interpolationQuality = .high
ctx.clear(CGRect(x: 0, y: 0, width: size, height: size))

// ------------------------------------------------------------
// 1. 深空蓝径向环境光晕（严格衰减至 0，兼容 Android 12+ 圆形安全区）
// ------------------------------------------------------------
drawRadialGlow(
    ctx,
    center: CGPoint(x: cx, y: cy + 6 * s),
    radius: 332 * s,
    colors: [
        hex(0x1E6BFF, 0.24),
        hex(0x1A5EE8, 0.14),
        hex(0x1342A8, 0.055),
        hex(0x0E2F7A, 0.015),
        hex(0x0B1E4F, 0.0),
    ],
    locations: [0.0, 0.34, 0.62, 0.84, 1.0]
)

// 主体背后微弱聚光
drawRadialGlow(
    ctx,
    center: CGPoint(x: cx, y: cy + 16 * s),
    radius: 198 * s,
    colors: [
        hex(0x3B93FF, 0.20),
        hex(0x1E6BFF, 0.07),
        hex(0x1E6BFF, 0.0),
    ],
    locations: [0.0, 0.55, 1.0]
)

// ------------------------------------------------------------
// 2. 精密蓝图同心圆环与方位刻度（外径控制在 ~60% 安全区内）
// ------------------------------------------------------------
let outerRingR = 286 * s
let dashRingR = 259 * s
let innerRingR = 228 * s

// 外环柔和玻璃光晕
ctx.saveGState()
ctx.setStrokeColor(hex(0x3B93FF, 0.10))
ctx.setLineWidth(7.5 * s)
ctx.addArc(center: CGPoint(x: cx, y: cy), radius: outerRingR, startAngle: 0, endAngle: .pi * 2, clockwise: false)
ctx.strokePath()
ctx.restoreGState()

// 主外环细实线
ctx.saveGState()
ctx.setStrokeColor(hex(0x4DA3FF, 0.52))
ctx.setLineWidth(2.6 * s)
ctx.addArc(center: CGPoint(x: cx, y: cy), radius: outerRingR, startAngle: 0, endAngle: .pi * 2, clockwise: false)
ctx.strokePath()
ctx.restoreGState()

// 蓝图虚线刻度环
ctx.saveGState()
ctx.setStrokeColor(hex(0x7BC0FF, 0.38))
ctx.setLineWidth(2.0 * s)
ctx.setLineCap(.round)
ctx.setLineDash(phase: 0, lengths: [6.0 * s, 11.0 * s])
ctx.addArc(center: CGPoint(x: cx, y: cy), radius: dashRingR, startAngle: 0, endAngle: .pi * 2, clockwise: false)
ctx.strokePath()
ctx.restoreGState()

// 内侧细实线辅助圆
ctx.saveGState()
ctx.setStrokeColor(hex(0x5CAEFF, 0.18))
ctx.setLineWidth(1.5 * s)
ctx.addArc(center: CGPoint(x: cx, y: cy), radius: innerRingR, startAngle: 0, endAngle: .pi * 2, clockwise: false)
ctx.strokePath()
ctx.restoreGState()

// 蓝图极淡内部几何构造线（裁剪于主外环内，呼应 icon.png 工程制图基因）
ctx.saveGState()
ctx.addArc(center: CGPoint(x: cx, y: cy), radius: outerRingR - 2 * s, startAngle: 0, endAngle: .pi * 2, clockwise: false)
ctx.clip()

ctx.setStrokeColor(hex(0x69B6FF, 0.15))
ctx.setLineWidth(1.4 * s)
ctx.setLineDash(phase: 0, lengths: [8.0 * s, 8.0 * s])

// 垂直中轴虚线
ctx.move(to: CGPoint(x: cx, y: cy - outerRingR))
ctx.addLine(to: CGPoint(x: cx, y: cy + outerRingR))
ctx.strokePath()

// 从上顶点发散至两腿外沿的构造切线
ctx.move(to: CGPoint(x: cx, y: cy + outerRingR - 2 * s))
ctx.addLine(to: CGPoint(x: cx - 224 * s, y: cy - outerRingR))
ctx.move(to: CGPoint(x: cx, y: cy + outerRingR - 2 * s))
ctx.addLine(to: CGPoint(x: cx + 224 * s, y: cy - outerRingR))
ctx.strokePath()

// 底部基准水平细线
ctx.setLineDash(phase: 0, lengths: [])
ctx.setStrokeColor(hex(0x69B6FF, 0.18))
ctx.setLineWidth(1.4 * s)
ctx.move(to: CGPoint(x: cx - outerRingR, y: cy - 144 * s))
ctx.addLine(to: CGPoint(x: cx + outerRingR, y: cy - 144 * s))
ctx.strokePath()
ctx.restoreGState()

// 4 个主方位刻度线（N / E / S / W）
ctx.saveGState()
ctx.setStrokeColor(hex(0x88CBFF, 0.78))
ctx.setLineWidth(3.0 * s)
ctx.setLineCap(.round)
for i in 0..<4 {
    let angle = CGFloat(i) * (.pi / 2.0)
    let r0 = outerRingR - 14 * s
    let r1 = outerRingR + 14 * s
    ctx.move(to: CGPoint(x: cx + cos(angle) * r0, y: cy + sin(angle) * r0))
    ctx.addLine(to: CGPoint(x: cx + cos(angle) * r1, y: cy + sin(angle) * r1))
}
ctx.strokePath()

// 4 个对角微刻度线（NE / NW / SE / SW）
ctx.setStrokeColor(hex(0x64B4FF, 0.44))
ctx.setLineWidth(1.8 * s)
for i in 0..<4 {
    let angle = CGFloat(i) * (.pi / 2.0) + (.pi / 4.0)
    let r0 = outerRingR - 7 * s
    let r1 = outerRingR + 7 * s
    ctx.move(to: CGPoint(x: cx + cos(angle) * r0, y: cy + sin(angle) * r0))
    ctx.addLine(to: CGPoint(x: cx + cos(angle) * r1, y: cy + sin(angle) * r1))
}
ctx.strokePath()
ctx.restoreGState()

// ------------------------------------------------------------
// 3. 中心主体：厚实、圆润、立体几何 “A” 字徽标
//    采用平滑贝塞尔轮廓，呼应 icon.png 的圆润拱门 + 微收脚形体
// ------------------------------------------------------------
func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
    return CGPoint(x: cx + x * s, y: cy + y * s)
}

func buildArchPath() -> CGPath {
    let path = CGMutablePath()

    // 从顶部左侧切点出发，顺时针绕行闭合（左右严格镜像对称）
    path.move(to: p(-24, 162))
    // 圆润顶部冠弧
    path.addQuadCurve(to: p(24, 162), control: p(0, 168))
    // 右上肩平滑圆角过渡
    path.addCurve(to: p(58, 132), control1: p(40, 160), control2: p(49, 148))
    // 右外臂主斜边（饱满挺拔、微带弧度张力）
    path.addCurve(to: p(172, -92), control1: p(98, 52), control2: p(142, -32))
    // 右外足流畅圆角过渡
    path.addCurve(to: p(164, -124), control1: p(179, -106), control2: p(174, -116))
    // 右足底平滑圆弧（与底部水平基准相切）
    path.addCurve(to: p(122, -142), control1: p(151, -136), control2: p(137, -143))
    path.addCurve(to: p(92, -118), control1: p(109, -141), control2: p(100, -130))
    // 右内臂向上收至中拱
    path.addCurve(to: p(26, 20), control1: p(69, -74), control2: p(46, -20))
    // 内部中拱圆角（为金色瞄点留出宽裕呼吸空间）
    path.addCurve(to: p(-26, 20), control1: p(13, 42), control2: p(-13, 42))
    // 左内臂向下至左足内踵
    path.addCurve(to: p(-92, -118), control1: p(-46, -20), control2: p(-69, -74))
    // 左足底平滑圆弧
    path.addCurve(to: p(-122, -142), control1: p(-100, -130), control2: p(-109, -141))
    path.addCurve(to: p(-164, -124), control1: p(-137, -143), control2: p(-151, -136))
    // 左外足流畅圆角过渡
    path.addCurve(to: p(-172, -92), control1: p(-174, -116), control2: p(-179, -106))
    // 左外臂主斜边
    path.addCurve(to: p(-58, 132), control1: p(-142, -32), control2: p(-98, 52))
    // 左上肩平滑圆角过渡回顶部
    path.addCurve(to: p(-24, 162), control1: p(-49, 148), control2: p(-40, 160))

    path.closeSubpath()
    return path
}

let archPath = buildArchPath()

// 3a. 柔和深阴影，使徽标浮于深空蓝图之上
ctx.saveGState()
ctx.setShadow(
    offset: CGSize(width: 0, height: -14 * s),
    blur: 32 * s,
    color: hex(0x01040B, 0.80)
)
ctx.addPath(archPath)
ctx.setFillColor(hex(0x1862E0, 1.0))
ctx.fillPath()
ctx.restoreGState()

// 3b. 主体多段电光蓝渐变（#8AD0FF -> #3B93FF -> #1862E0）
ctx.saveGState()
ctx.addPath(archPath)
ctx.clip()

let bodyGrad = makeGradient(
    [
        hex(0x8AD0FF, 1.0),
        hex(0x56ADFF, 1.0),
        hex(0x3B93FF, 1.0),
        hex(0x2274EE, 1.0),
        hex(0x1862E0, 1.0),
    ],
    [0.0, 0.22, 0.48, 0.78, 1.0]
)
ctx.drawLinearGradient(
    bodyGrad,
    start: p(0, 168),
    end: p(0, -146),
    options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
)

// 3c. 顶部对称柔光冠层（强化穹顶立体受光）
drawRadialGlow(
    ctx,
    center: p(0, 142),
    radius: 175 * s,
    colors: [
        hex(0xD8F2FF, 0.34),
        hex(0x8AD0FF, 0.11),
        hex(0x3B93FF, 0.0),
    ],
    locations: [0.0, 0.48, 1.0]
)

// 3d. 两翼外肩极柔和渐隐曲面高光（对称、无硬边）
for side in [-1.0, 1.0] {
    let sx = CGFloat(side)
    ctx.saveGState()
    let ridge = CGMutablePath()
    ridge.move(to: p(sx * 44, 134))
    ridge.addCurve(to: p(sx * 160, -104), control1: p(sx * 86, 52), control2: p(sx * 128, -28))
    ctx.addPath(ridge)
    ctx.setLineWidth(18 * s)
    ctx.setLineCap(.round)
    ctx.replacePathWithStrokedPath()
    ctx.clip()

    let ridgeAlpha: CGFloat = sx < 0 ? 0.20 : 0.12
    let ridgeGrad = makeGradient(
        [
            hex(0xD6F1FF, 0.0),
            hex(0xD6F1FF, ridgeAlpha),
            hex(0x8AD0FF, ridgeAlpha * 0.45),
            hex(0x8AD0FF, 0.0),
        ],
        [0.0, 0.25, 0.68, 1.0]
    )
    ctx.drawLinearGradient(
        ridgeGrad,
        start: p(sx * 44, 134),
        end: p(sx * 160, -104),
        options: []
    )
    ctx.restoreGState()
}

// 3e. 内拱下缘暗蓝立体折面，增强浮雕层次
let depthGrad = makeGradient(
    [
        hex(0x0A2463, 0.32),
        hex(0x103B99, 0.10),
        hex(0x1862E0, 0.0),
    ],
    [0.0, 0.46, 1.0]
)
ctx.drawLinearGradient(
    depthGrad,
    start: p(0, -148),
    end: p(0, 26),
    options: []
)

// 3f. 左右足端柔和微光收尾（营造立体圆角厚度）
for side in [-1.0, 1.0] {
    let sx = CGFloat(side)
    drawRadialGlow(
        ctx,
        center: p(sx * 132, -122),
        radius: 56 * s,
        colors: [
            hex(0x64B8FF, 0.22),
            hex(0x2B7FFF, 0.06),
            hex(0x1862E0, 0.0),
        ],
        locations: [0.0, 0.52, 1.0]
    )
}

ctx.restoreGState()

// 3g. 外缘 1.9px 冰蓝镜面高光描边（渐变透明度）
ctx.saveGState()
ctx.addPath(archPath)
ctx.setLineWidth(1.9 * s)
ctx.setLineJoin(.round)
ctx.replacePathWithStrokedPath()
ctx.clip()

let rimGrad = makeGradient(
    [
        hex(0xDCF3FF, 0.94),
        hex(0x8AD0FF, 0.72),
        hex(0x3B93FF, 0.40),
        hex(0x7AC6FF, 0.58),
    ],
    [0.0, 0.34, 0.76, 1.0]
)
ctx.drawLinearGradient(
    rimGrad,
    start: p(0, 170),
    end: p(0, -146),
    options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
)
ctx.restoreGState()

// ------------------------------------------------------------
// 4. 灵魂细节：中拱内暖金色（#FFB347）精密准心亮点
// ------------------------------------------------------------
let reticleCenter = p(0, -20)

// 暖金微光晕
drawRadialGlow(
    ctx,
    center: reticleCenter,
    radius: 46 * s,
    colors: [
        hex(0xFFB347, 0.42),
        hex(0xFF9F2E, 0.16),
        hex(0xFF9F2E, 0.0),
    ],
    locations: [0.0, 0.45, 1.0]
)

// 精密准心外细环
ctx.saveGState()
ctx.setStrokeColor(hex(0xFFC46B, 0.88))
ctx.setLineWidth(2.3 * s)
ctx.addArc(center: reticleCenter, radius: 18.5 * s, startAngle: 0, endAngle: .pi * 2, clockwise: false)
ctx.strokePath()
ctx.restoreGState()

// 四向微刻度短线
ctx.saveGState()
ctx.setStrokeColor(hex(0xFFE0A3, 0.94))
ctx.setLineWidth(1.9 * s)
ctx.setLineCap(.round)
for i in 0..<4 {
    let angle = CGFloat(i) * (.pi / 2.0)
    let r0 = 13.0 * s
    let r1 = 25.0 * s
    ctx.move(to: CGPoint(x: reticleCenter.x + cos(angle) * r0, y: reticleCenter.y + sin(angle) * r0))
    ctx.addLine(to: CGPoint(x: reticleCenter.x + cos(angle) * r1, y: reticleCenter.y + sin(angle) * r1))
}
ctx.strokePath()
ctx.restoreGState()

// 中心发光瞄点
ctx.saveGState()
let dotR = 6.2 * s
ctx.addArc(center: reticleCenter, radius: dotR, startAngle: 0, endAngle: .pi * 2, clockwise: false)
ctx.clip()
drawRadialGlow(
    ctx,
    center: CGPoint(x: reticleCenter.x - 1.2 * s, y: reticleCenter.y + 1.4 * s),
    radius: dotR * 1.35,
    colors: [
        hex(0xFFF6DC, 1.0),
        hex(0xFFB347, 1.0),
        hex(0xE07B12, 1.0),
    ],
    locations: [0.0, 0.58, 1.0]
)
ctx.restoreGState()

// 导出 PNG
guard let cgImage = ctx.makeImage() else {
    fputs("Failed to make CGImage\n", stderr)
    exit(1)
}
let rep = NSBitmapImageRep(cgImage: cgImage)
guard let pngData = rep.representation(using: .png, properties: [:]) else {
    fputs("Failed to encode PNG\n", stderr)
    exit(1)
}
try pngData.write(to: URL(fileURLWithPath: outputPath))
`;

function ensureMacEnvironment() {
  if (process.platform !== 'darwin') {
    console.error('错误：scripts/generate-splash-assets.mjs 依赖 macOS 原生 swift 与 sips。');
    console.error('请在 macOS 机器上运行本脚本；非 macOS 环境可直接复用已提交的 PNG 资源。');
    process.exit(1);
  }
  const hasSwift = spawnSync('which', ['swift'], { stdio: 'ignore' }).status === 0;
  const hasSips = spawnSync('which', ['sips'], { stdio: 'ignore' }).status === 0;
  if (!hasSwift || !hasSips) {
    console.error('错误：未检测到 swift 或 sips，请先安装 Xcode Command Line Tools（xcode-select --install）。');
    process.exit(1);
  }
}

function runOrThrow(cmd, args, label) {
  const result = spawnSync(cmd, args, { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`${label} 失败（退出码 ${result.status}）：${result.stderr || result.stdout}`);
  }
}

function main() {
  ensureMacEnvironment();

  const workDir = mkdtempSync(join(tmpdir(), 'aptool-splash-'));
  try {
    const swiftFile = join(workDir, 'render_splash.swift');
    const masterPng = join(workDir, `splash-${MASTER_SIZE}.png`);
    writeFileSync(swiftFile, SWIFT_RENDERER_SOURCE, 'utf8');

    console.log(`正在使用 Swift/CoreGraphics 渲染 ${MASTER_SIZE}×${MASTER_SIZE} 透明底主图...`);
    runOrThrow('swift', [swiftFile, masterPng, String(MASTER_SIZE)], '渲染开屏主图');

    if (!existsSync(masterPng)) {
      throw new Error('未生成主图文件');
    }

    for (const item of OUTPUTS) {
      const targetPath = join(ROOT, item.path);
      mkdirSync(dirname(targetPath), { recursive: true });
      if (item.size === MASTER_SIZE) {
        copyFileSync(masterPng, targetPath);
      } else {
        runOrThrow(
          'sips',
          ['-z', String(item.size), String(item.size), masterPng, '--out', targetPath],
          `生成 ${item.path}`,
        );
      }
      console.log(`✔ ${item.path} (${item.size}×${item.size})`);
    }

    console.log('\n全部开屏图资源已生成完毕。');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

main();
