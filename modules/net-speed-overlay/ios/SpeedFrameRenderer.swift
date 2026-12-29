import CoreMedia
import CoreVideo
import UIKit

final class SpeedFrameRenderer {
  static func frameSize(for style: String) -> CGSize {
    switch style {
    case "minimal":
      return CGSize(width: 360, height: 108)
    case "compact":
      return CGSize(width: 480, height: 132)
    default:
      return CGSize(width: 540, height: 176)
    }
  }

  func makeSampleBuffer(
    sample: SpeedSample,
    history: [(Int64, Int64)],
    config: OverlayConfigData,
    isIdle: Bool,
    frameIndex: Int64
  ) -> CMSampleBuffer? {
    let size = Self.frameSize(for: config.style)
    guard let pixelBuffer = makePixelBuffer(
      size: size,
      sample: sample,
      history: history,
      config: config,
      isIdle: isIdle
    ) else {
      return nil
    }

    var formatDescription: CMFormatDescription?
    let status = CMVideoFormatDescriptionCreateForImageBuffer(
      allocator: kCFAllocatorDefault,
      imageBuffer: pixelBuffer,
      formatDescriptionOut: &formatDescription
    )

    guard status == noErr, let formatDescription else {
      return nil
    }

    var timing = CMSampleTimingInfo(
      duration: CMTime(value: 1, timescale: 1),
      presentationTimeStamp: CMTime(value: frameIndex, timescale: 1),
      decodeTimeStamp: .invalid
    )

    var sampleBuffer: CMSampleBuffer?
    let sampleStatus = CMSampleBufferCreateReadyWithImageBuffer(
      allocator: kCFAllocatorDefault,
      imageBuffer: pixelBuffer,
      formatDescription: formatDescription,
      sampleTiming: &timing,
      sampleBufferOut: &sampleBuffer
    )

    guard sampleStatus == noErr, let sampleBuffer else {
      return nil
    }

    if let attachments = CMSampleBufferGetSampleAttachmentsArray(
      sampleBuffer,
      createIfNecessary: true
    ), CFArrayGetCount(attachments) > 0 {
      let attachment = unsafeBitCast(
        CFArrayGetValueAtIndex(attachments, 0),
        to: CFMutableDictionary.self
      )
      CFDictionarySetValue(
        attachment,
        Unmanaged.passUnretained(kCMSampleAttachmentKey_DisplayImmediately).toOpaque(),
        Unmanaged.passUnretained(kCFBooleanTrue).toOpaque()
      )
    }

    return sampleBuffer
  }

  private func makePixelBuffer(
    size: CGSize,
    sample: SpeedSample,
    history: [(Int64, Int64)],
    config: OverlayConfigData,
    isIdle: Bool
  ) -> CVPixelBuffer? {
    let format = UIGraphicsImageRendererFormat()
    format.opaque = true
    format.scale = 1
    let renderer = UIGraphicsImageRenderer(size: size, format: format)

    let alphaFactor: CGFloat = (config.idleFade && isIdle) ? 0.58 : 1.0
    let dlColor = UIColor(red: 0.29, green: 0.87, blue: 0.50, alpha: alphaFactor)
    let ulColor = UIColor(red: 0.30, green: 0.64, blue: 1.0, alpha: alphaFactor)
    let mutedColor = UIColor(red: 0.61, green: 0.64, blue: 0.69, alpha: alphaFactor)
    let badgeColor = UIColor(red: 1.0, green: 0.70, blue: 0.28, alpha: alphaFactor)

    let dlText = "↓ \(NetSpeedFormatter.format(bytesPerSecond: sample.downloadBps, unitMode: config.unitMode))"
    let ulText = "↑ \(NetSpeedFormatter.format(bytesPerSecond: sample.uploadBps, unitMode: config.unitMode))"
    let totalText = "Σ ↓\(NetSpeedFormatter.formatTotal(bytes: sample.sessionRxBytes))  ↑\(NetSpeedFormatter.formatTotal(bytes: sample.sessionTxBytes))"
    let linkLabel: String = {
      switch sample.linkType {
      case "wifi": return "Wi-Fi"
      case "cellular": return "CELL"
      case "ethernet": return "ETH"
      default: return "NET"
      }
    }()

    let image = renderer.image { context in
      let cg = context.cgContext
      let rect = CGRect(origin: .zero, size: size)

      // 深色底盘与描边
      UIColor(red: 0.08, green: 0.09, blue: 0.13, alpha: 1.0).setFill()
      cg.fill(rect)

      let innerRect = rect.insetBy(dx: 4, dy: 4)
      let cardPath = UIBezierPath(roundedRect: innerRect, cornerRadius: 20)
      UIColor(red: 0.11, green: 0.13, blue: 0.18, alpha: 1.0).setFill()
      cardPath.fill()
      UIColor(red: 0.20, green: 0.23, blue: 0.30, alpha: 0.9).setStroke()
      cardPath.lineWidth = 2
      cardPath.stroke()

      if config.style == "minimal" {
        let dlAttr = NSAttributedString(
          string: dlText,
          attributes: [
            .font: UIFont.monospacedSystemFont(ofSize: 34, weight: .bold),
            .foregroundColor: dlColor,
          ]
        )
        let dlSize = dlAttr.size()
        dlAttr.draw(at: CGPoint(x: (size.width - dlSize.width) / 2, y: (size.height - dlSize.height) / 2))
        return
      }

      if config.style == "compact" {
        drawPill(text: linkLabel, color: badgeColor, origin: CGPoint(x: 20, y: 20), cg: cg)
        let dlAttr = NSAttributedString(
          string: dlText,
          attributes: [
            .font: UIFont.monospacedSystemFont(ofSize: 28, weight: .bold),
            .foregroundColor: dlColor,
          ]
        )
        let ulAttr = NSAttributedString(
          string: ulText,
          attributes: [
            .font: UIFont.monospacedSystemFont(ofSize: 24, weight: .semibold),
            .foregroundColor: ulColor,
          ]
        )
        dlAttr.draw(at: CGPoint(x: 112, y: 24))
        ulAttr.draw(at: CGPoint(x: 112, y: 68))
        return
      }

      // sparkline 完整宽幅卡片
      drawPill(text: linkLabel, color: badgeColor, origin: CGPoint(x: 20, y: 22), cg: cg)

      let dlAttr = NSAttributedString(
        string: dlText,
        attributes: [
          .font: UIFont.monospacedSystemFont(ofSize: 30, weight: .bold),
          .foregroundColor: dlColor,
        ]
      )
      let ulAttr = NSAttributedString(
        string: ulText,
        attributes: [
          .font: UIFont.monospacedSystemFont(ofSize: 24, weight: .semibold),
          .foregroundColor: ulColor,
        ]
      )
      let totalAttr = NSAttributedString(
        string: totalText,
        attributes: [
          .font: UIFont.monospacedSystemFont(ofSize: 16, weight: .medium),
          .foregroundColor: mutedColor,
        ]
      )

      dlAttr.draw(at: CGPoint(x: 22, y: 62))
      ulAttr.draw(at: CGPoint(x: 22, y: 102))
      totalAttr.draw(at: CGPoint(x: 22, y: 138))

      let chartRect = CGRect(x: 312, y: 24, width: 204, height: 126)
      drawSparkline(in: chartRect, history: history, dlColor: dlColor, ulColor: ulColor, cg: cg)
    }

    return pixelBuffer(from: image, width: Int(size.width), height: Int(size.height))
  }

  private func drawPill(text: String, color: UIColor, origin: CGPoint, cg: CGContext) {
    let attr = NSAttributedString(
      string: text,
      attributes: [
        .font: UIFont.monospacedSystemFont(ofSize: 16, weight: .bold),
        .foregroundColor: color,
      ]
    )
    let textSize = attr.size()
    let pillRect = CGRect(x: origin.x, y: origin.y, width: max(68, textSize.width + 20), height: 30)
    let path = UIBezierPath(roundedRect: pillRect, cornerRadius: 8)
    UIColor(red: 0.16, green: 0.19, blue: 0.25, alpha: 1.0).setFill()
    path.fill()
    attr.draw(at: CGPoint(x: pillRect.midX - textSize.width / 2, y: pillRect.midY - textSize.height / 2))
  }

  private func drawSparkline(
    in rect: CGRect,
    history: [(Int64, Int64)],
    dlColor: UIColor,
    ulColor: UIColor,
    cg: CGContext
  ) {
    let bg = UIBezierPath(roundedRect: rect, cornerRadius: 12)
    UIColor(red: 0.09, green: 0.11, blue: 0.15, alpha: 1.0).setFill()
    bg.fill()
    UIColor(red: 0.20, green: 0.23, blue: 0.29, alpha: 0.6).setStroke()
    bg.lineWidth = 1
    bg.stroke()

    guard history.count >= 2 else { return }

    let plotRect = rect.insetBy(dx: 8, dy: 10)
    let minFloor: Int64 = 16 * 1024
    let peak = max(
      minFloor,
      history.reduce(minFloor) { acc, item in max(acc, max(item.0, item.1)) }
    )

    let dlPath = UIBezierPath()
    let dlFill = UIBezierPath()
    let ulPath = UIBezierPath()
    let stepX = plotRect.width / CGFloat(max(1, history.count - 1))

    for (idx, item) in history.enumerated() {
      let x = plotRect.minX + CGFloat(idx) * stepX
      let dlRatio = min(1.0, max(0.0, CGFloat(item.0) / CGFloat(peak)))
      let ulRatio = min(1.0, max(0.0, CGFloat(item.1) / CGFloat(peak)))
      let dlY = plotRect.maxY - dlRatio * plotRect.height
      let ulY = plotRect.maxY - ulRatio * plotRect.height

      if idx == 0 {
        dlPath.move(to: CGPoint(x: x, y: dlY))
        dlFill.move(to: CGPoint(x: x, y: plotRect.maxY))
        dlFill.addLine(to: CGPoint(x: x, y: dlY))
        ulPath.move(to: CGPoint(x: x, y: ulY))
      } else {
        dlPath.addLine(to: CGPoint(x: x, y: dlY))
        dlFill.addLine(to: CGPoint(x: x, y: dlY))
        ulPath.addLine(to: CGPoint(x: x, y: ulY))
      }
      if idx == history.count - 1 {
        dlFill.addLine(to: CGPoint(x: x, y: plotRect.maxY))
        dlFill.close()
      }
    }

    dlColor.withAlphaComponent(0.18).setFill()
    dlFill.fill()

    ulColor.setStroke()
    ulPath.lineWidth = 2.2
    ulPath.lineCapStyle = .round
    ulPath.lineJoinStyle = .round
    ulPath.stroke()

    dlColor.setStroke()
    dlPath.lineWidth = 2.8
    dlPath.lineCapStyle = .round
    dlPath.lineJoinStyle = .round
    dlPath.stroke()
  }

  private func pixelBuffer(from image: UIImage, width: Int, height: Int) -> CVPixelBuffer? {
    guard let cgImage = image.cgImage else {
      return nil
    }

    var pixelBuffer: CVPixelBuffer?
    let attrs = [
      kCVPixelBufferCGImageCompatibilityKey: true,
      kCVPixelBufferCGBitmapContextCompatibilityKey: true,
      kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary,
    ] as CFDictionary

    let status = CVPixelBufferCreate(
      kCFAllocatorDefault,
      width,
      height,
      kCVPixelFormatType_32BGRA,
      attrs,
      &pixelBuffer
    )

    guard status == kCVReturnSuccess, let pixelBuffer else {
      return nil
    }

    CVPixelBufferLockBaseAddress(pixelBuffer, [])
    defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, []) }

    guard let context = CGContext(
      data: CVPixelBufferGetBaseAddress(pixelBuffer),
      width: width,
      height: height,
      bitsPerComponent: 8,
      bytesPerRow: CVPixelBufferGetBytesPerRow(pixelBuffer),
      space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
    ) else {
      return nil
    }

    context.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
    return pixelBuffer
  }
}
