/**
 * Embedded macOS AppKit / CoreGraphics renderer source.
 * Kept as a TypeScript string constant so tsup bundles it cleanly without runtime file lookups.
 */
export const SWIFT_ICON_RENDERER_SOURCE = String.raw`import AppKit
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
            // Subtle bottom accent edge
            accent.withAlphaComponent(0.28).setFill()
            NSRect(x: 0, y: 0, width: dimension, height: 14).fill()
            // Top colored header band
            accent.withAlphaComponent(0.24).setFill()
            NSRect(x: 0, y: 690, width: dimension, height: 334).fill()
            // Divider below header band
            accent.withAlphaComponent(0.75).setFill()
            NSRect(x: 0, y: 686, width: dimension, height: 5).fill()
            // Dirty top warning strip
            if request.dirty {
                dirtyColor.setFill()
                NSRect(x: 0, y: 998, width: dimension, height: 26).fill()
            }
        }
    }

    if !isAdaptiveBg {
        // Android 108dp adaptive foreground must keep all content inside central 66dp circle.
        let scale: CGFloat = (isAdaptiveFg || isMono) ? (66.0 / 108.0) : 1.0
        let side = CGFloat(dimension) * scale
        let left = (CGFloat(dimension) - side) / 2.0
        let centerX = left + side * 0.5

        if isAdaptiveFg {
            // Rounded header pill strictly inside the central safe circle.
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

        // Split 2-line package header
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

        // 5 diagnostic body lines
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

        // Right-side D / R badge aligned with commit row, strictly inside safe circle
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
