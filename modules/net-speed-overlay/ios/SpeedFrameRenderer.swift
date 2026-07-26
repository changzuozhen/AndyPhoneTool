import CoreMedia
import CoreVideo
import UIKit

final class SpeedFrameRenderer {
  static let frameSize = CGSize(width: 320, height: 180)

  private let width = 320
  private let height = 180

  func makeSampleBuffer(downloadBps: Int64, uploadBps: Int64, frameIndex: Int64) -> CMSampleBuffer? {
    guard let pixelBuffer = makePixelBuffer(
      downloadText: "↓ \(NetSpeedFormatter.format(bytesPerSecond: downloadBps))",
      uploadText: "↑ \(NetSpeedFormatter.format(bytesPerSecond: uploadBps))"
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

  private func makePixelBuffer(downloadText: String, uploadText: String) -> CVPixelBuffer? {
    let size = CGSize(width: width, height: height)
    let format = UIGraphicsImageRendererFormat()
    format.opaque = true
    format.scale = 1
    let renderer = UIGraphicsImageRenderer(size: size, format: format)

    let image = renderer.image { context in
      let rect = CGRect(origin: .zero, size: size)
      UIColor(red: 0.10, green: 0.11, blue: 0.15, alpha: 0.92).setFill()
      context.fill(rect)

      let downloadAttributes: [NSAttributedString.Key: Any] = [
        .font: UIFont.monospacedSystemFont(ofSize: 26, weight: .bold),
        .foregroundColor: UIColor(red: 0.29, green: 0.87, blue: 0.50, alpha: 1.0),
      ]
      let uploadAttributes: [NSAttributedString.Key: Any] = [
        .font: UIFont.monospacedSystemFont(ofSize: 26, weight: .bold),
        .foregroundColor: UIColor(red: 0.30, green: 0.64, blue: 1.0, alpha: 1.0),
      ]

      let download = NSAttributedString(string: downloadText, attributes: downloadAttributes)
      let upload = NSAttributedString(string: uploadText, attributes: uploadAttributes)
      let downloadSize = download.size()
      let uploadSize = upload.size()

      let gap: CGFloat = 18
      let contentHeight = downloadSize.height + gap + uploadSize.height
      let startY = (CGFloat(height) - contentHeight) / 2

      download.draw(
        in: CGRect(
          x: (size.width - downloadSize.width) / 2,
          y: startY,
          width: downloadSize.width,
          height: downloadSize.height
        )
      )
      upload.draw(
        in: CGRect(
          x: (size.width - uploadSize.width) / 2,
          y: startY + downloadSize.height + gap,
          width: uploadSize.width,
          height: uploadSize.height
        )
      )
    }

    return pixelBuffer(from: image)
  }

  private func pixelBuffer(from image: UIImage) -> CVPixelBuffer? {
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
