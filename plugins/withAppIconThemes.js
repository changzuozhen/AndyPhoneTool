/**
 * Expo Config Plugin：
 * 1. iOS：将 4 套品牌主题备选图标（Dial / Prism / Multitool / Deck）与构建溯源调试图标（AppIconDebug）
 *    写入 Images.xcassets/*.appiconset，并在 Xcode target 的 Debug/Release 配置中启用
 *    ASSETCATALOG_COMPILER_INCLUDE_ALL_APPICON_ASSETS 与 ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES
 *    （由 Xcode actool 自动向编译后 Info.plist 写入 alternate icon 条目，避免手工冲突）。
 *    这样即使主图标 AppIcon 被覆盖为调试图标，AppIconDial 仍保持为独立的方案 E 干净槽位。
 * 2. Android：生成 5 套自适应图标（Dial 默认启用，Prism / Multitool / Deck / Debug），
 *    在 AndroidManifest.xml 中将 MAIN/LAUNCHER intent-filter 迁移至 5 个 <activity-alias>，
 *    同时保留 .MainActivity 上的 VIEW deep-link intent-filter，保证重复 prebuild 幂等。
 */
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  AndroidConfig,
  IOSConfig,
  withAndroidManifest,
  withDangerousMod,
  withXcodeProject,
} = require('expo/config-plugins');

const BRAND_THEMES = [
  {
    id: 'dial',
    assetBase: 'dial',
    iosName: 'AppIconDial',
    androidAlias: '.MainActivityAliasDial',
    androidIcon: 'ic_launcher_dial',
    defaultEnabled: true,
  },
  {
    id: 'prism',
    assetBase: 'prism',
    iosName: 'AppIconPrism',
    androidAlias: '.MainActivityAliasPrism',
    androidIcon: 'ic_launcher_prism',
    defaultEnabled: false,
  },
  {
    id: 'multitool',
    assetBase: 'multitool',
    iosName: 'AppIconMultitool',
    androidAlias: '.MainActivityAliasMultitool',
    androidIcon: 'ic_launcher_multitool',
    defaultEnabled: false,
  },
  {
    id: 'deck',
    assetBase: 'deck',
    iosName: 'AppIconDeck',
    androidAlias: '.MainActivityAliasDeck',
    androidIcon: 'ic_launcher_deck',
    defaultEnabled: false,
  },
];

const DEBUG_THEME = {
  id: 'debug',
  iosName: 'AppIconDebug',
  androidAlias: '.MainActivityAliasDebug',
  androidIcon: 'ic_launcher_debug',
  defaultEnabled: false,
};

const ALL_ANDROID_THEMES = [...BRAND_THEMES, DEBUG_THEME];
const MANAGED_ALIAS_NAMES = new Set(ALL_ANDROID_THEMES.map((theme) => theme.androidAlias));

const ANDROID_DENSITIES = [
  { name: 'mdpi', legacySize: 48, adaptiveSize: 108 },
  { name: 'hdpi', legacySize: 72, adaptiveSize: 162 },
  { name: 'xhdpi', legacySize: 96, adaptiveSize: 216 },
  { name: 'xxhdpi', legacySize: 144, adaptiveSize: 324 },
  { name: 'xxxhdpi', legacySize: 192, adaptiveSize: 432 },
];

const IOS_APPICON_CONTENTS = {
  images: [
    {
      filename: 'App-Icon-1024x1024@1x.png',
      idiom: 'universal',
      platform: 'ios',
      size: '1024x1024',
    },
  ],
  info: {
    version: 1,
    author: 'expo',
  },
};

/**
 * Self-contained macOS AppKit / CoreGraphics renderer matching
 * packages/aptool/src/lib/debug-icon/swiftRendererSource.ts and DebugIconPreview.tsx.
 */
const SWIFT_DEBUG_ICON_RENDERER = String.raw`import AppKit
import ImageIO

struct Output: Decodable {
    let path: String
    let size: Int
    let kind: String // "legacy" | "adaptive-background" | "adaptive-foreground" | "adaptive-monochrome"
}

struct PackageLabel: Decodable {
    let prefix: String
    let suffix: String
}

struct Request: Decodable {
    let variant: String          // "debug" | "release"
    let configuration: String    // "D" | "R"
    let dirty: Bool
    let dirtyCount: Int
    let noteHighlighted: Bool
    let packageLabel: PackageLabel
    let bodyLines: [String]      // exactly 5 diagnostic lines
    let outputs: [Output]
}

let requestData = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
let request = try JSONDecoder().decode(Request.self, from: requestData)
guard request.bodyLines.count == 5 else { fatalError("expected exactly five diagnostic body lines") }
guard ["D", "R"].contains(request.configuration) else { fatalError("expected D or R configuration") }

func hexColor(_ rgb: UInt32, alpha: CGFloat = 1.0) -> NSColor {
    let r = CGFloat((rgb >> 16) & 0xFF) / 255.0
    let g = CGFloat((rgb >> 8) & 0xFF) / 255.0
    let b = CGFloat(rgb & 0xFF) / 255.0
    return NSColor(red: r, green: g, blue: b, alpha: alpha)
}

func drawBrandWatermark(in canvas: NSRect, alpha: CGFloat) {
    let side = canvas.width
    let path = NSBezierPath()
    path.move(to: NSPoint(x: side * 0.25, y: side * 0.14))
    path.line(to: NSPoint(x: side * 0.455, y: side * 0.59))
    path.line(to: NSPoint(x: side * 0.545, y: side * 0.59))
    path.line(to: NSPoint(x: side * 0.75, y: side * 0.14))
    path.move(to: NSPoint(x: side * 0.36, y: side * 0.30))
    path.line(to: NSPoint(x: side * 0.64, y: side * 0.30))
    path.lineWidth = side * 0.048
    path.lineCapStyle = .round
    path.lineJoinStyle = .round
    NSColor.white.withAlphaComponent(alpha).setStroke()
    path.stroke()
}

func fittedAttributes(
    _ text: String,
    preferredSize: CGFloat,
    minSize: CGFloat,
    maxWidth: CGFloat,
    weight: NSFont.Weight,
    monospaced: Bool,
    color: NSColor
) -> ([NSAttributedString.Key: Any], NSSize, NSFont) {
    var fontSize = preferredSize
    let ns = text as NSString
    while true {
        let font = monospaced
            ? NSFont.monospacedSystemFont(ofSize: fontSize, weight: weight)
            : NSFont.systemFont(ofSize: fontSize, weight: weight)
        let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color]
        let size = ns.size(withAttributes: attrs)
        if size.width <= maxWidth || fontSize <= minSize {
            return (attrs, size, font)
        }
        fontSize -= 1
    }
}

func drawCenteredLine(
    _ text: String,
    centerX: CGFloat,
    baselineY: CGFloat,
    preferredSize: CGFloat,
    minSize: CGFloat,
    maxWidth: CGFloat,
    weight: NSFont.Weight,
    monospaced: Bool,
    color: NSColor
) {
    let (attrs, measured, font) = fittedAttributes(
        text,
        preferredSize: preferredSize,
        minSize: minSize,
        maxWidth: maxWidth,
        weight: weight,
        monospaced: monospaced,
        color: color
    )
    let drawPoint = NSPoint(
        x: centerX - measured.width / 2,
        y: baselineY + font.descender
    )
    (text as NSString).draw(at: drawPoint, withAttributes: attrs)
}

func render(_ output: Output) throws {
    let dimension = 1024
    let isDebug = request.configuration == "D"
    let isLegacy = output.kind == "legacy"
    let isAdaptiveBg = output.kind == "adaptive-background"
    let isAdaptiveFg = output.kind == "adaptive-foreground"
    let isMono = output.kind == "adaptive-monochrome"
    let hasAlpha = isAdaptiveFg || isMono

    let bitmap = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: dimension,
        pixelsHigh: dimension,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    )!

    NSGraphicsContext.saveGraphicsState()
    let gfx = NSGraphicsContext(bitmapImageRep: bitmap)!
    NSGraphicsContext.current = gfx
    let canvas = NSRect(x: 0, y: 0, width: dimension, height: dimension)
    NSColor.clear.setFill()
    canvas.fill(using: .copy)

    let bgHex: UInt32 = isDebug ? 0x0B1220 : 0x0B1714
    let accentHex: UInt32 = isDebug ? 0x4DA3FF : 0x34D399
    let dirtyHex: UInt32 = 0xFFB347
    let badgeBgHex: UInt32 = isDebug ? 0xE01F29 : 0x059669
    let noteHex: UInt32 = 0xFDE68A

    let accent = hexColor(accentHex)
    let dirtyColor = hexColor(dirtyHex)
    let bg = hexColor(bgHex)

    if isLegacy || isAdaptiveBg {
        bg.setFill()
        canvas.fill()
        drawBrandWatermark(in: canvas, alpha: 0.05)

        if isLegacy {
            accent.withAlphaComponent(0.28).setFill()
            NSRect(x: 0, y: 0, width: dimension, height: 14).fill()
            accent.withAlphaComponent(0.24).setFill()
            NSRect(x: 0, y: 690, width: dimension, height: 334).fill()
            accent.withAlphaComponent(0.75).setFill()
            NSRect(x: 0, y: 686, width: dimension, height: 5).fill()
            if request.dirty {
                dirtyColor.setFill()
                NSRect(x: 0, y: 998, width: dimension, height: 26).fill()
            }
        }
    }

    if !isAdaptiveBg {
        let scale: CGFloat = (isAdaptiveFg || isMono) ? (66.0 / 108.0) : 1.0
        let side = CGFloat(dimension) * scale
        let left = (CGFloat(dimension) - side) / 2.0
        let centerX = left + side * 0.5

        if isAdaptiveFg {
            NSGraphicsContext.saveGraphicsState()
            let safeCircle = NSBezierPath(ovalIn: NSRect(x: left + side * 0.005, y: left + side * 0.005, width: side * 0.99, height: side * 0.99))
            safeCircle.addClip()
            let headerRect = NSRect(x: left, y: left + side * 0.674, width: side, height: side * 0.326)
            accent.withAlphaComponent(0.28).setFill()
            headerRect.fill()
            accent.withAlphaComponent(0.85).setFill()
            NSRect(x: left, y: left + side * 0.670, width: side, height: side * 0.008).fill()
            if request.dirty {
                dirtyColor.setStroke()
                safeCircle.lineWidth = side * 0.032
                safeCircle.stroke()
            }
            NSGraphicsContext.restoreGraphicsState()
        }

        let namespace = request.packageLabel.prefix.trimmingCharacters(in: CharacterSet(charactersIn: "."))
        let identity = request.packageLabel.suffix
        let namespaceColor: NSColor = .white
        let identityColor: NSColor = isMono ? .white : accent

        drawCenteredLine(
            namespace,
            centerX: centerX,
            baselineY: left + side * 0.822,
            preferredSize: side * 0.072,
            minSize: side * 0.052,
            maxWidth: side * 0.60,
            weight: .bold,
            monospaced: true,
            color: namespaceColor
        )
        drawCenteredLine(
            identity,
            centerX: centerX,
            baselineY: left + side * 0.708,
            preferredSize: side * 0.098,
            minSize: side * 0.056,
            maxWidth: side * 0.78,
            weight: .heavy,
            monospaced: true,
            color: identityColor
        )

        let baselines: [CGFloat] = [0.562, 0.460, 0.365, 0.246, 0.142]
        let preferredSizes: [CGFloat] = [0.098, 0.082, 0.084, 0.092, 0.078]
        let minSizes: [CGFloat] = [0.060, 0.052, 0.052, 0.058, 0.052]
        let maxWidths: [CGFloat] = [0.84, 0.86, 0.80, 0.60, 0.60]

        for (index, line) in request.bodyLines.enumerated() {
            let lineColor: NSColor
            if isMono {
                lineColor = .white
            } else if index == 0 {
                lineColor = accent
            } else if index == 1 && request.noteHighlighted {
                lineColor = hexColor(noteHex)
            } else if index == 3 && request.dirty {
                lineColor = dirtyColor
            } else if index == 4 {
                lineColor = NSColor.white.withAlphaComponent(0.90)
            } else {
                lineColor = .white
            }

            let rowCenterX: CGFloat = (index == 3) ? (left + side * 0.41) : centerX
            drawCenteredLine(
                line,
                centerX: rowCenterX,
                baselineY: left + side * baselines[index],
                preferredSize: side * preferredSizes[index],
                minSize: side * minSizes[index],
                maxWidth: side * maxWidths[index],
                weight: index == 0 ? .bold : .semibold,
                monospaced: index != 0,
                color: lineColor
            )
        }

        let badgeRect = NSRect(
            x: left + side * 0.748,
            y: left + side * 0.215,
            width: side * 0.132,
            height: side * 0.132
        )
        let badgePath = isDebug
            ? NSBezierPath(ovalIn: badgeRect)
            : NSBezierPath(roundedRect: badgeRect, xRadius: badgeRect.width * 0.24, yRadius: badgeRect.height * 0.24)

        let badgeLabel = request.configuration as NSString
        let badgeAttrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.monospacedSystemFont(ofSize: side * 0.088, weight: .heavy),
            .foregroundColor: NSColor.white,
        ]
        let badgeTextSize = badgeLabel.size(withAttributes: badgeAttrs)
        let badgeTextPoint = NSPoint(
            x: badgeRect.midX - badgeTextSize.width / 2,
            y: badgeRect.midY - badgeTextSize.height / 2
        )

        if isMono {
            if isDebug {
                NSColor.white.setStroke()
                badgePath.lineWidth = side * 0.013
                badgePath.stroke()
                badgeLabel.draw(at: badgeTextPoint, withAttributes: badgeAttrs)
            } else {
                NSColor.white.setFill()
                badgePath.fill()
                NSGraphicsContext.saveGraphicsState()
                gfx.cgContext.setBlendMode(.clear)
                badgeLabel.draw(at: badgeTextPoint, withAttributes: [
                    .font: NSFont.monospacedSystemFont(ofSize: side * 0.088, weight: .heavy),
                    .foregroundColor: NSColor.black,
                ])
                NSGraphicsContext.restoreGraphicsState()
            }
        } else {
            hexColor(badgeBgHex).setFill()
            badgePath.fill()
            if !isDebug {
                NSColor.white.withAlphaComponent(0.35).setStroke()
                badgePath.lineWidth = side * 0.008
                badgePath.stroke()
            }
            badgeLabel.draw(at: badgeTextPoint, withAttributes: badgeAttrs)
        }
    }

    NSGraphicsContext.restoreGraphicsState()

    let alphaInfo: CGImageAlphaInfo = hasAlpha ? .premultipliedLast : .noneSkipLast
    let context = CGContext(
        data: nil,
        width: output.size,
        height: output.size,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: alphaInfo.rawValue
    )!
    context.interpolationQuality = .high
    context.draw(bitmap.cgImage!, in: CGRect(x: 0, y: 0, width: output.size, height: output.size))

    let url = URL(fileURLWithPath: output.path) as CFURL
    let destination = CGImageDestinationCreateWithURL(url, "public.png" as CFString, 1, nil)!
    CGImageDestinationAddImage(destination, context.makeImage()!, nil)
    guard CGImageDestinationFinalize(destination) else {
        fatalError("PNG encoding failed for \(output.path)")
    }
}

for output in request.outputs {
    try render(output)
}
`;

function sha256Short(value) {
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 20);
}

function readGit(root, args) {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

function formatShanghaiShort() {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(new Date()).map((part) => [part.type, part.value]),
  );
  return `${parts.month || '01'}/${parts.day || '01'} ${parts.hour || '00'}:${parts.minute || '00'}`;
}

function splitPackageLabel(bundleId, fallbackName) {
  const segments = String(bundleId || '').split('.').filter(Boolean);
  if (segments.length >= 3) {
    return {
      prefix: `${segments.slice(0, 2).join('.')}.`,
      suffix: segments.slice(2).join('.'),
    };
  }
  if (segments.length === 2) {
    return {
      prefix: `${segments[0]}.`,
      suffix: segments[1],
    };
  }
  return {
    prefix: 'com.local.',
    suffix: fallbackName || 'AndyPhoneTool',
  };
}

function loadDebugIconRequestData(projectRoot, config) {
  const provPath = path.join(projectRoot, '.aptool', 'build-provenance.json');
  if (fs.existsSync(provPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(provPath, 'utf8'));
      if (
        parsed &&
        typeof parsed === 'object' &&
        Array.isArray(parsed.bodyLines) &&
        parsed.bodyLines.length === 5
      ) {
        const variant = parsed.variant === 'release' ? 'release' : 'debug';
        const configuration =
          parsed.configuration === 'R' || parsed.configuration === 'D'
            ? parsed.configuration
            : variant === 'release'
              ? 'R'
              : 'D';
        const bundleId =
          parsed.bundleId ||
          (process.env.EXPO_IOS_BUNDLE_IDENTIFIER || '').trim() ||
          config.ios?.bundleIdentifier ||
          'com.changzuozhen.AndyPhoneTool';
        const packageLabel =
          parsed.packageLabel &&
          typeof parsed.packageLabel.prefix === 'string' &&
          typeof parsed.packageLabel.suffix === 'string'
            ? parsed.packageLabel
            : splitPackageLabel(bundleId, config.name || 'AndyPhoneTool');

        return {
          variant,
          configuration,
          dirty: Boolean(parsed.dirty),
          dirtyCount: Number.isFinite(parsed.dirtyCount) ? parsed.dirtyCount : 0,
          noteHighlighted: Boolean(parsed.noteHighlighted),
          packageLabel,
          bodyLines: parsed.bodyLines.map((line) => String(line)),
        };
      }
    } catch {
      // Fall through to lightweight git provenance.
    }
  }

  const commit = readGit(projectRoot, ['rev-parse', 'HEAD']) || '0000000';
  const rawBranch = readGit(projectRoot, ['rev-parse', '--abbrev-ref', 'HEAD']) || 'detached';
  const branch = rawBranch === 'HEAD' ? 'detached' : rawBranch;
  const porcelain = readGit(projectRoot, ['status', '--porcelain=v1', '--untracked-files=normal']);
  const dirtyCount = porcelain
    ? porcelain.split('\n').filter((line) => line.trim().length > 0).length
    : 0;

  let ahead = 0;
  let behind = 0;
  const revList = readGit(projectRoot, ['rev-list', '--left-right', '--count', '@{upstream}...HEAD']);
  if (revList) {
    const parts = revList.split(/\s+/);
    if (parts.length === 2) {
      behind = Number.parseInt(parts[0], 10) || 0;
      ahead = Number.parseInt(parts[1], 10) || 0;
    }
  }

  const syncParts = [];
  if (ahead > 0) syncParts.push(`↑${Math.min(ahead, 99)}`);
  if (behind > 0) syncParts.push(`↓${Math.min(behind, 99)}`);
  const cleanedBranch = branch.replace(
    /^(feat|feature|fix|bugfix|chore|local|test|refactor|perf)\//,
    '',
  );
  const branchLabel = `${cleanedBranch}${syncParts.length ? ` ${syncParts.join('')}` : ''}`;
  const commitShort =
    dirtyCount > 0 ? `${commit.slice(0, 6)}+${Math.min(dirtyCount, 99)}` : commit.slice(0, 7);
  const version = config.version || '1.0.0';
  const bundleId =
    (process.env.EXPO_IOS_BUNDLE_IDENTIFIER || '').trim() ||
    config.ios?.bundleIdentifier ||
    'com.changzuozhen.AndyPhoneTool';

  return {
    variant: 'debug',
    configuration: 'D',
    dirty: dirtyCount > 0,
    dirtyCount,
    noteHighlighted: false,
    packageLabel: splitPackageLabel(bundleId, config.name || 'AndyPhoneTool'),
    bodyLines: [
      `调·预览·v${version}`,
      'Metro:8081',
      branchLabel,
      commitShort,
      formatShanghaiShort(),
    ],
  };
}

let cachedSwiftCheck = null;

function canRunSwiftRenderer() {
  if (process.platform !== 'darwin') {
    return false;
  }
  if (cachedSwiftCheck !== null) {
    return cachedSwiftCheck;
  }
  try {
    execFileSync('xcrun', ['swiftc', '--version'], { stdio: 'ignore' });
    cachedSwiftCheck = true;
  } catch {
    cachedSwiftCheck = false;
  }
  return cachedSwiftCheck;
}

function getOrCompileSwiftRenderer(projectRoot) {
  const version = execFileSync('xcrun', ['swiftc', '--version'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const key = sha256Short(`${SWIFT_DEBUG_ICON_RENDERER}\n${version}`);
  const cacheDir = path.join(projectRoot, '.aptool', 'cache', 'icon-renderer');
  const binaryPath = path.join(cacheDir, `render-${key}`);
  if (fs.existsSync(binaryPath) && fs.statSync(binaryPath).size > 0) {
    return binaryPath;
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  const modulesDir = path.join(cacheDir, 'modules');
  fs.mkdirSync(modulesDir, { recursive: true });

  const sourcePath = path.join(cacheDir, `render-${key}-${process.pid}.swift`);
  const tmpBinaryPath = path.join(cacheDir, `render-${key}-${process.pid}.tmp`);

  try {
    fs.writeFileSync(sourcePath, SWIFT_DEBUG_ICON_RENDERER, 'utf8');
    execFileSync(
      'xcrun',
      ['swiftc', '-module-cache-path', modulesDir, sourcePath, '-o', tmpBinaryPath],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    fs.renameSync(tmpBinaryPath, binaryPath);
    return binaryPath;
  } finally {
    fs.rmSync(sourcePath, { force: true });
    fs.rmSync(tmpBinaryPath, { force: true });
  }
}

function renderDebugIconOutputs(projectRoot, config, outputs) {
  if (!canRunSwiftRenderer()) {
    console.warn(
      '[withAppIconThemes] 当前环境缺少 macOS swiftc，已跳过 AppIconDebug 渲染。',
    );
    return false;
  }

  for (const output of outputs) {
    fs.mkdirSync(path.dirname(output.path), { recursive: true });
  }

  const binary = getOrCompileSwiftRenderer(projectRoot);
  const requestData = {
    ...loadDebugIconRequestData(projectRoot, config),
    outputs,
  };
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'with-app-icon-debug-'));
  try {
    const reqPath = path.join(workDir, 'request.json');
    fs.writeFileSync(reqPath, JSON.stringify(requestData), 'utf8');
    execFileSync(binary, [reqPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }

  return true;
}

function brandDir(projectRoot) {
  return path.join(projectRoot, 'src', 'assets', 'images', 'brand');
}

function hasIosAlternateSource(projectRoot, theme) {
  if (!theme.iosName) return false;
  if (theme.id === 'debug') {
    return canRunSwiftRenderer();
  }
  const srcPath = path.join(brandDir(projectRoot), `icon-${theme.assetBase}.png`);
  return fs.existsSync(srcPath);
}

function hasAndroidThemeSource(projectRoot, theme) {
  if (theme.id === 'debug') {
    return canRunSwiftRenderer();
  }
  const dir = brandDir(projectRoot);
  return (
    fs.existsSync(path.join(dir, `icon-${theme.assetBase}.png`)) ||
    fs.existsSync(path.join(dir, `adaptive-fg-${theme.assetBase}.png`))
  );
}

function resizeOrCopyPng(srcPath, dstPath, size, densityName) {
  fs.mkdirSync(path.dirname(dstPath), { recursive: true });
  if (process.platform === 'darwin') {
    execFileSync(
      'sips',
      ['-z', String(size), String(size), srcPath, '--out', dstPath],
      { stdio: 'ignore' },
    );
    return true;
  }
  if (densityName === 'xxxhdpi') {
    fs.copyFileSync(srcPath, dstPath);
    return true;
  }
  return false;
}

function writeAdaptiveIconXml(resDir, iconName, options) {
  const xmlDir = path.join(resDir, 'mipmap-anydpi-v26');
  fs.mkdirSync(xmlDir, { recursive: true });
  const lines = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">',
    `    <background android:drawable="${options.background}"/>`,
    `    <foreground android:drawable="${options.foreground}"/>`,
  ];
  if (options.monochrome) {
    lines.push(`    <monochrome android:drawable="${options.monochrome}"/>`);
  }
  lines.push('</adaptive-icon>', '');
  fs.writeFileSync(path.join(xmlDir, `${iconName}.xml`), lines.join('\n'), 'utf8');
}

function withIosIconAssets(config) {
  return withDangerousMod(config, [
    'ios',
    async (mod) => {
      const projectRoot = mod.modRequest.projectRoot;
      const projectName = IOSConfig.XcodeUtils.getProjectName(projectRoot);
      const xcassetsDir = path.join(projectRoot, 'ios', projectName, 'Images.xcassets');
      if (!fs.existsSync(xcassetsDir)) {
        console.warn(`[withAppIconThemes] 未找到 ${xcassetsDir}，已跳过 iOS 备选图标复制。`);
        return mod;
      }

      const assetsRoot = brandDir(projectRoot);

      for (const theme of BRAND_THEMES) {
        if (!theme.iosName) continue;
        const srcPath = path.join(assetsRoot, `icon-${theme.assetBase}.png`);
        if (!fs.existsSync(srcPath)) {
          console.warn(
            `[withAppIconThemes] 缺少 ${path.relative(projectRoot, srcPath)}，已跳过 ${theme.iosName}。`,
          );
          continue;
        }
        const iconSetDir = path.join(xcassetsDir, `${theme.iosName}.appiconset`);
        fs.mkdirSync(iconSetDir, { recursive: true });
        fs.copyFileSync(srcPath, path.join(iconSetDir, 'App-Icon-1024x1024@1x.png'));
        fs.writeFileSync(
          path.join(iconSetDir, 'Contents.json'),
          `${JSON.stringify(IOS_APPICON_CONTENTS, null, 2)}\n`,
          'utf8',
        );
      }

      const debugIconSetDir = path.join(xcassetsDir, `${DEBUG_THEME.iosName}.appiconset`);
      const debugPngPath = path.join(debugIconSetDir, 'App-Icon-1024x1024@1x.png');
      const rendered = renderDebugIconOutputs(projectRoot, mod, [
        { path: debugPngPath, size: 1024, kind: 'legacy' },
      ]);
      if (rendered) {
        fs.writeFileSync(
          path.join(debugIconSetDir, 'Contents.json'),
          `${JSON.stringify(IOS_APPICON_CONTENTS, null, 2)}\n`,
          'utf8',
        );
      }

      return mod;
    },
  ]);
}

function withIosAlternateIconBuildSettings(config) {
  return withXcodeProject(config, (mod) => {
    const projectRoot = mod.modRequest.projectRoot;
    const alternateNames = [...BRAND_THEMES, DEBUG_THEME]
      .filter((theme) => hasIosAlternateSource(projectRoot, theme))
      .map((theme) => theme.iosName);

    const project = mod.modResults;
    const configurations = project.pbxXCBuildConfigurationSection();
    for (const key of Object.keys(configurations)) {
      const cfg = configurations[key];
      if (!cfg || typeof cfg !== 'object' || !cfg.buildSettings) continue;
      if (!cfg.buildSettings.ASSETCATALOG_COMPILER_APPICON_NAME) continue;

      cfg.buildSettings.ASSETCATALOG_COMPILER_INCLUDE_ALL_APPICON_ASSETS = 'YES';
      if (alternateNames.length > 0) {
        cfg.buildSettings.ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES = `"${alternateNames.join(' ')}"`;
      } else {
        delete cfg.buildSettings.ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES;
      }
    }

    return mod;
  });
}

function withAndroidIconResources(config) {
  return withDangerousMod(config, [
    'android',
    async (mod) => {
      const projectRoot = mod.modRequest.projectRoot;
      const resDir = path.join(projectRoot, 'android', 'app', 'src', 'main', 'res');
      if (!fs.existsSync(resDir)) {
        console.warn(`[withAppIconThemes] 未找到 ${resDir}，已跳过 Android 备选图标生成。`);
        return mod;
      }

      const assetsRoot = brandDir(projectRoot);
      const isDarwin = process.platform === 'darwin';

      for (const theme of BRAND_THEMES) {
        const legacySrc = path.join(assetsRoot, `icon-${theme.assetBase}.png`);
        const fgSrc = path.join(assetsRoot, `adaptive-fg-${theme.assetBase}.png`);
        const monoSrc = path.join(assetsRoot, `adaptive-mono-${theme.assetBase}.png`);
        const hasLegacy = fs.existsSync(legacySrc);
        const hasFg = fs.existsSync(fgSrc);
        const hasMono = fs.existsSync(monoSrc);

        if (!hasLegacy && !hasFg) {
          console.warn(
            `[withAppIconThemes] 缺少 ${theme.assetBase} 品牌图标素材，已跳过 ${theme.androidIcon}。`,
          );
          continue;
        }

        if (!isDarwin) {
          console.warn(
            `[withAppIconThemes] 非 macOS 环境无 sips，仅将 ${theme.androidIcon} 复制至 mipmap-xxxhdpi。`,
          );
        }

        for (const density of ANDROID_DENSITIES) {
          const densityDir = path.join(resDir, `mipmap-${density.name}`);
          if (hasLegacy) {
            resizeOrCopyPng(
              legacySrc,
              path.join(densityDir, `${theme.androidIcon}.png`),
              density.legacySize,
              density.name,
            );
          }
          if (hasFg) {
            resizeOrCopyPng(
              fgSrc,
              path.join(densityDir, `${theme.androidIcon}_foreground.png`),
              density.adaptiveSize,
              density.name,
            );
          }
          if (hasMono) {
            resizeOrCopyPng(
              monoSrc,
              path.join(densityDir, `${theme.androidIcon}_monochrome.png`),
              density.adaptiveSize,
              density.name,
            );
          }
        }

        if (hasFg) {
          writeAdaptiveIconXml(resDir, theme.androidIcon, {
            background: '@color/splashscreen_background',
            foreground: `@mipmap/${theme.androidIcon}_foreground`,
            monochrome: hasMono ? `@mipmap/${theme.androidIcon}_monochrome` : null,
          });
        }
      }

      const debugOutputs = [];
      for (const density of ANDROID_DENSITIES) {
        const densityDir = path.join(resDir, `mipmap-${density.name}`);
        debugOutputs.push(
          {
            path: path.join(densityDir, `${DEBUG_THEME.androidIcon}.png`),
            size: density.legacySize,
            kind: 'legacy',
          },
          {
            path: path.join(densityDir, `${DEBUG_THEME.androidIcon}_background.png`),
            size: density.adaptiveSize,
            kind: 'adaptive-background',
          },
          {
            path: path.join(densityDir, `${DEBUG_THEME.androidIcon}_foreground.png`),
            size: density.adaptiveSize,
            kind: 'adaptive-foreground',
          },
          {
            path: path.join(densityDir, `${DEBUG_THEME.androidIcon}_monochrome.png`),
            size: density.adaptiveSize,
            kind: 'adaptive-monochrome',
          },
        );
      }

      const debugRendered = renderDebugIconOutputs(projectRoot, mod, debugOutputs);
      if (debugRendered) {
        writeAdaptiveIconXml(resDir, DEBUG_THEME.androidIcon, {
          background: `@mipmap/${DEBUG_THEME.androidIcon}_background`,
          foreground: `@mipmap/${DEBUG_THEME.androidIcon}_foreground`,
          monochrome: `@mipmap/${DEBUG_THEME.androidIcon}_monochrome`,
        });
      }

      return mod;
    },
  ]);
}

function isLauncherIntentFilter(intentFilter) {
  const actions = intentFilter?.action || [];
  const categories = intentFilter?.category || [];
  const hasMain = actions.some((item) => item?.$?.['android:name'] === 'android.intent.action.MAIN');
  const hasLauncher = categories.some(
    (item) => item?.$?.['android:name'] === 'android.intent.category.LAUNCHER',
  );
  return hasMain && hasLauncher;
}

function withAndroidIconAliases(config) {
  return withAndroidManifest(config, (mod) => {
    const projectRoot = mod.modRequest.projectRoot;
    const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    const activities = mainApplication.activity || [];
    const mainActivity = activities.find((item) => {
      const name = item?.$?.['android:name'] || '';
      return name === '.MainActivity' || name.endsWith('.MainActivity');
    });

    if (!mainActivity) {
      throw new Error('[withAppIconThemes] 未在 AndroidManifest.xml 中找到 .MainActivity');
    }

    if (Array.isArray(mainActivity['intent-filter'])) {
      mainActivity['intent-filter'] = mainActivity['intent-filter'].filter(
        (filter) => !isLauncherIntentFilter(filter),
      );
    }

    const existingAliases = Array.isArray(mainApplication['activity-alias'])
      ? mainApplication['activity-alias']
      : [];
    const preservedAliases = existingAliases.filter(
      (alias) => !MANAGED_ALIAS_NAMES.has(alias?.$?.['android:name']),
    );

    const targetActivityName = mainActivity.$['android:name'];
    const generatedAliases = ALL_ANDROID_THEMES.map((theme) => {
      const iconRef = hasAndroidThemeSource(projectRoot, theme)
        ? `@mipmap/${theme.androidIcon}`
        : '@mipmap/ic_launcher';
      return {
        $: {
          'android:name': theme.androidAlias,
          'android:targetActivity': targetActivityName,
          'android:enabled': theme.defaultEnabled ? 'true' : 'false',
          'android:exported': 'true',
          'android:label': '@string/app_name',
          'android:icon': iconRef,
          'android:roundIcon': iconRef,
        },
        'intent-filter': [
          {
            action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
            category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }],
          },
        ],
      };
    });

    mainApplication['activity-alias'] = [...preservedAliases, ...generatedAliases];
    return mod;
  });
}

/** @param {import('@expo/config-types').ExpoConfig} config */
module.exports = function withAppIconThemes(config) {
  config = withIosIconAssets(config);
  config = withIosAlternateIconBuildSettings(config);
  config = withAndroidIconResources(config);
  config = withAndroidIconAliases(config);
  return config;
};
