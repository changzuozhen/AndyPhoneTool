import Accelerate
import CoreGraphics
import CoreML
import CryptoKit
import ExpoModulesCore
import Foundation
import ImageIO
import Photos
import UIKit
import Vision

private let kDefaultMaxDimension = 1024
private let kMinMaxDimension = 64
private let kMaxMaxDimension = 2048
private let kRegionTargetLongSide = 256
private let kClipHighThreshold = 250
private let kClipLowThreshold = 5
private let kNimaModelsDirName = "nima-models"
private let kNimaTechnicalRawName = "nima_technical.mlmodel"
private let kNimaTechnicalCompiledName = "nima_technical.mlmodelc"
private let kNimaAestheticRawName = "nima_aesthetic.mlmodel"
private let kNimaAestheticCompiledName = "nima_aesthetic.mlmodelc"
private let kSha256ChunkBytes = 1024 * 1024

/// Rec.601 luma weights summing to 256 for RGBA8888 byte order [R, G, B, A].
private let kLumaMatrixRGBA: [Int16] = [77, 150, 29, 0]
private let kLumaDivisor: Int32 = 256
private let kLaplacianKernel: [Float] = [
  0, 1, 0,
  1, -4, 1,
  0, 1, 0,
]

private enum QualityAnalyzerError: Error {
  case invalidArgument(String)
  case permissionDenied(String)
  case assetNotFound(String)
  case decodeFailed(String)
  case hashFailed(String)
  case modelCompileFailed(String)

  var code: String {
    switch self {
    case .invalidArgument: return "ERR_INVALID_ARGUMENT"
    case .permissionDenied: return "ERR_PERMISSION_DENIED"
    case .assetNotFound: return "ERR_ASSET_NOT_FOUND"
    case .decodeFailed: return "ERR_IMAGE_DECODE"
    case .hashFailed: return "ERR_HASH_FAILED"
    case .modelCompileFailed: return "ERR_MODEL_COMPILE"
    }
  }

  var message: String {
    switch self {
    case .invalidArgument(let msg),
         .permissionDenied(let msg),
         .assetNotFound(let msg),
         .decodeFailed(let msg),
         .hashFailed(let msg),
         .modelCompileFailed(let msg):
      return msg
    }
  }
}

private func resolveLocalFileURL(from rawUri: String) -> URL? {
  let trimmed = rawUri.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !trimmed.isEmpty else { return nil }
  if let parsed = URL(string: trimmed), parsed.isFileURL {
    return parsed
  }
  if trimmed.hasPrefix("/") {
    return URL(fileURLWithPath: trimmed)
  }
  return nil
}

private func computeStreamingFileSha256(at url: URL) -> Result<String, QualityAnalyzerError> {
  var isDir: ObjCBool = false
  guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir), !isDir.boolValue else {
    return .failure(.assetNotFound("Target file does not exist for SHA-256 computation."))
  }
  guard let stream = InputStream(url: url) else {
    return .failure(.hashFailed("Failed to open input stream for SHA-256 computation."))
  }
  stream.open()
  defer { stream.close() }

  var hasher = SHA256()
  var buffer = [UInt8](repeating: 0, count: kSha256ChunkBytes)

  while true {
    let bytesRead = buffer.withUnsafeMutableBytes { rawBuf -> Int in
      guard let ptr = rawBuf.bindMemory(to: UInt8.self).baseAddress else { return -1 }
      return stream.read(ptr, maxLength: kSha256ChunkBytes)
    }
    if bytesRead > 0 {
      buffer.withUnsafeBytes { rawBuf in
        let slice = UnsafeRawBufferPointer(start: rawBuf.baseAddress, count: bytesRead)
        hasher.update(bufferPointer: slice)
      }
    } else if bytesRead == 0 {
      break
    } else {
      return .failure(.hashFailed("Stream read error while computing SHA-256."))
    }
  }

  let digest = hasher.finalize()
  let hex = digest.map { String(format: "%02x", $0) }.joined()
  return .success(hex)
}

private func compileCoreMLModel(sourceURL: URL, destDirURL: URL) -> Result<String, QualityAnalyzerError> {
  let fm = FileManager.default
  guard fm.fileExists(atPath: sourceURL.path) else {
    return .failure(.assetNotFound("Source model file does not exist."))
  }

  do {
    let ext = sourceURL.pathExtension.lowercased()
    let config = MLModelConfiguration()
    config.computeUnits = .all

    let compiledTempURL: URL
    var ownsTempURL = false

    if ext == "mlmodelc" {
      compiledTempURL = sourceURL
    } else {
      compiledTempURL = try MLModel.compileModel(at: sourceURL)
      ownsTempURL = true
    }

    // Validate model can be loaded before swapping into destination.
    _ = try MLModel(contentsOf: compiledTempURL, configuration: config)

    let parentDir = destDirURL.deletingLastPathComponent()
    if !fm.fileExists(atPath: parentDir.path) {
      try fm.createDirectory(at: parentDir, withIntermediateDirectories: true)
    }

    let backupURL = parentDir.appendingPathComponent("\(destDirURL.lastPathComponent).bak")
    if fm.fileExists(atPath: backupURL.path) {
      try? fm.removeItem(at: backupURL)
    }

    if sourceURL.standardizedFileURL != destDirURL.standardizedFileURL {
      if fm.fileExists(atPath: destDirURL.path) {
        try fm.moveItem(at: destDirURL, to: backupURL)
      }
      do {
        if ownsTempURL {
          try fm.moveItem(at: compiledTempURL, to: destDirURL)
        } else {
          try fm.copyItem(at: compiledTempURL, to: destDirURL)
        }
        if fm.fileExists(atPath: backupURL.path) {
          try? fm.removeItem(at: backupURL)
        }
      } catch {
        if fm.fileExists(atPath: backupURL.path) && !fm.fileExists(atPath: destDirURL.path) {
          try? fm.moveItem(at: backupURL, to: destDirURL)
        }
        if ownsTempURL {
          try? fm.removeItem(at: compiledTempURL)
        }
        throw error
      }
    }

    return .success(destDirURL.absoluteString)
  } catch {
    return .failure(.modelCompileFailed("CoreML model compilation failed: \(error.localizedDescription)"))
  }
}

private func computeNimaExpectedScore(from rawScores: [Double]) -> Double? {
  guard !rawScores.isEmpty else { return nil }
  if rawScores.count == 1 {
    let v = rawScores[0]
    guard v.isFinite else { return nil }
    return min(10.0, max(1.0, v))
  }
  guard rawScores.count == 10 else { return nil }
  guard rawScores.allSatisfy({ $0.isFinite }) else { return nil }

  let allNonNegative = rawScores.allSatisfy { $0 >= 0.0 }
  let sum = rawScores.reduce(0.0, +)
  let probs: [Double]
  if allNonNegative && sum > 0.98 && sum < 1.02 {
    probs = rawScores.map { $0 / sum }
  } else {
    guard let maxLogit = rawScores.max() else { return nil }
    let exps = rawScores.map { exp($0 - maxLogit) }
    let expSum = exps.reduce(0.0, +)
    guard expSum.isFinite, expSum > 0 else { return nil }
    probs = exps.map { $0 / expSum }
  }

  var expected = 0.0
  for i in 0..<10 {
    expected += Double(i + 1) * probs[i]
  }
  guard expected.isFinite else { return nil }
  return min(10.0, max(1.0, expected))
}

private func extractDoubleArray(from multiArray: MLMultiArray) -> [Double] {
  let count = multiArray.count
  guard count > 0, count <= 1024 else { return [] }
  var values = [Double]()
  values.reserveCapacity(count)
  for idx in 0..<count {
    values.append(multiArray[idx].doubleValue)
  }
  return values
}

private final class NimaModelRuntime {
  static let shared = NimaModelRuntime()

  private struct CachedEntry {
    let model: VNCoreMLModel
    let modifiedAt: Date?
  }

  private let lock = NSLock()
  private var technicalEntry: CachedEntry?
  private var aestheticEntry: CachedEntry?

  private func modelsDirectoryURL() -> URL? {
    FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first?
      .appendingPathComponent(kNimaModelsDirName, isDirectory: true)
  }

  func invalidate() {
    lock.lock()
    technicalEntry = nil
    aestheticEntry = nil
    lock.unlock()
  }

  private func resolveCompiledURL(rawName: String, compiledName: String) -> URL? {
    guard let dir = modelsDirectoryURL() else { return nil }
    let fm = FileManager.default
    let compiledURL = dir.appendingPathComponent(compiledName, isDirectory: true)
    if fm.fileExists(atPath: compiledURL.path) {
      return compiledURL
    }
    let rawURL = dir.appendingPathComponent(rawName, isDirectory: false)
    if fm.fileExists(atPath: rawURL.path) {
      if case .success = compileCoreMLModel(sourceURL: rawURL, destDirURL: compiledURL) {
        try? fm.removeItem(at: rawURL)
        return compiledURL
      }
    }
    return nil
  }

  private func loadModel(
    rawName: String,
    compiledName: String,
    cached: inout CachedEntry?
  ) -> VNCoreMLModel? {
    guard let compiledURL = resolveCompiledURL(rawName: rawName, compiledName: compiledName) else {
      cached = nil
      return nil
    }
    let attrs = try? FileManager.default.attributesOfItem(atPath: compiledURL.path)
    let modDate = attrs?[.modificationDate] as? Date
    if let existing = cached, existing.modifiedAt == modDate {
      return existing.model
    }
    do {
      let config = MLModelConfiguration()
      config.computeUnits = .all
      let mlModel = try MLModel(contentsOf: compiledURL, configuration: config)
      let vnModel = try VNCoreMLModel(for: mlModel)
      cached = CachedEntry(model: vnModel, modifiedAt: modDate)
      return vnModel
    } catch {
      cached = nil
      return nil
    }
  }

  private func runSingleScore(model: VNCoreMLModel, cgImage: CGImage) -> Double? {
    let request = VNCoreMLRequest(model: model)
    request.imageCropAndScaleOption = .scaleFill
    let handler = VNImageRequestHandler(cgImage: cgImage, orientation: .up, options: [:])
    do {
      try handler.perform([request])
    } catch {
      return nil
    }

    if let observations = request.results as? [VNCoreMLFeatureValueObservation],
       let multiArray = observations.first?.featureValue.multiArrayValue {
      return computeNimaExpectedScore(from: extractDoubleArray(from: multiArray))
    }

    if let classifications = request.results as? [VNClassificationObservation], !classifications.isEmpty {
      let ordered = classifications.sorted { a, b in
        (Int(a.identifier) ?? 0) < (Int(b.identifier) ?? 0)
      }
      let scores = ordered.map { Double($0.confidence) }
      return computeNimaExpectedScore(from: scores)
    }

    return nil
  }

  func evaluate(cgImage: CGImage, regions: [QualityRegionInput]) -> [String: Any]? {
    lock.lock()
    let techModel = loadModel(
      rawName: kNimaTechnicalRawName,
      compiledName: kNimaTechnicalCompiledName,
      cached: &technicalEntry
    )
    let aesModel = loadModel(
      rawName: kNimaAestheticRawName,
      compiledName: kNimaAestheticCompiledName,
      cached: &aestheticEntry
    )
    lock.unlock()

    guard let techModel, let aesModel else {
      return nil
    }
    guard let technical = runSingleScore(model: techModel, cgImage: cgImage),
          let aesthetic = runSingleScore(model: aesModel, cgImage: cgImage) else {
      return nil
    }

    var payload: [String: Any] = [
      "technical": technical,
      "aesthetic": aesthetic,
    ]

    if !regions.isEmpty {
      let imgW = cgImage.width
      let imgH = cgImage.height
      var regionScores: [Double] = []
      regionScores.reserveCapacity(regions.count)
      var allSucceeded = true
      for region in regions {
        let rx = clamp01(region.x)
        let ry = clamp01(region.y)
        let rw = clamp01(min(region.width, 1.0 - rx))
        let rh = clamp01(min(region.height, 1.0 - ry))
        let x0 = max(0, min(imgW - 1, Int((rx * Double(imgW)).rounded(.down))))
        let y0 = max(0, min(imgH - 1, Int((ry * Double(imgH)).rounded(.down))))
        let x1 = max(x0, min(imgW, Int(((rx + rw) * Double(imgW)).rounded(.up))))
        let y1 = max(y0, min(imgH, Int(((ry + rh) * Double(imgH)).rounded(.up))))
        let cropRect = CGRect(x: x0, y: y0, width: max(1, x1 - x0), height: max(1, y1 - y0))
        guard let cropped = cgImage.cropping(to: cropRect),
              let score = runSingleScore(model: techModel, cgImage: cropped) else {
          allSucceeded = false
          break
        }
        regionScores.append(score)
      }
      if allSucceeded, regionScores.count == regions.count {
        payload["regionTechnical"] = regionScores
      }
    }

    return payload
  }
}

private struct QualityRegionInput {
  let x: Double
  let y: Double
  let width: Double
  let height: Double
}

private struct LoadedSourceImage {
  let cgImage: CGImage
  let orientation: CGImagePropertyOrientation
}

private struct UprightRGBAImage {
  let width: Int
  let height: Int
  let rgbaBytes: [UInt8]
  let cgImage: CGImage?
}

private func clamp01(_ value: Double) -> Double {
  guard value.isFinite else { return 0.0 }
  return min(1.0, max(0.0, value))
}

private func cgOrientation(from uiOrientation: UIImage.Orientation) -> CGImagePropertyOrientation {
  switch uiOrientation {
  case .up: return .up
  case .down: return .down
  case .left: return .left
  case .right: return .right
  case .upMirrored: return .upMirrored
  case .downMirrored: return .downMirrored
  case .leftMirrored: return .leftMirrored
  case .rightMirrored: return .rightMirrored
  @unknown default: return .up
  }
}

private func isRotatedOrientation(_ orientation: CGImagePropertyOrientation) -> Bool {
  switch orientation {
  case .left, .leftMirrored, .right, .rightMirrored:
    return true
  default:
    return false
  }
}

private func extractPhLocalIdentifier(from rawId: String) -> String {
  if rawId.hasPrefix("ph://") {
    let trimmed = String(rawId.dropFirst("ph://".count))
    if let slashIdx = trimmed.firstIndex(of: "/") {
      return String(trimmed[..<slashIdx])
    }
    return trimmed
  }
  return rawId
}

private func loadImageFromFileUri(
  _ rawUri: String,
  maxDimension: Int
) -> Result<LoadedSourceImage, QualityAnalyzerError> {
  let fileURL: URL
  if let parsed = URL(string: rawUri), parsed.isFileURL {
    fileURL = parsed
  } else if rawUri.hasPrefix("/") {
    fileURL = URL(fileURLWithPath: rawUri)
  } else {
    return .failure(.invalidArgument("Unsupported fileUri scheme; expected file:// URL or absolute path."))
  }

  guard FileManager.default.fileExists(atPath: fileURL.path) else {
    return .failure(.assetNotFound("Image file does not exist."))
  }

  guard let src = CGImageSourceCreateWithURL(fileURL as CFURL, nil) else {
    return .failure(.decodeFailed("Failed to open image source from fileUri."))
  }

  let thumbOptions: [CFString: Any] = [
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceShouldCacheImmediately: true,
    kCGImageSourceThumbnailMaxPixelSize: maxDimension,
  ]
  guard let cgImg = CGImageSourceCreateThumbnailAtIndex(src, 0, thumbOptions as CFDictionary) else {
    return .failure(.decodeFailed("Failed to decode image thumbnail from fileUri."))
  }

  return .success(LoadedSourceImage(cgImage: cgImg, orientation: .up))
}

private func loadImageFromPhAsset(
  _ rawIdentifier: String,
  maxDimension: Int
) -> Result<LoadedSourceImage, QualityAnalyzerError> {
  let localId = extractPhLocalIdentifier(from: rawIdentifier)
  guard !localId.isEmpty else {
    return .failure(.invalidArgument("Empty localIdentifier provided."))
  }

  let authStatus = PHPhotoLibrary.authorizationStatus(for: .readWrite)
  guard authStatus == .authorized || authStatus == .limited else {
    return .failure(.permissionDenied("Photo library permission is required to analyze PHAsset."))
  }

  let fetched = PHAsset.fetchAssets(withLocalIdentifiers: [localId], options: nil)
  guard let phAsset = fetched.firstObject else {
    return .failure(.assetNotFound("PHAsset not found for provided localIdentifier."))
  }

  let reqOptions = PHImageRequestOptions()
  reqOptions.isSynchronous = true
  reqOptions.deliveryMode = .highQualityFormat
  reqOptions.resizeMode = .fast
  reqOptions.isNetworkAccessAllowed = true

  var resultImage: UIImage?
  var requestError: Error?

  PHImageManager.default().requestImage(
    for: phAsset,
    targetSize: CGSize(width: maxDimension, height: maxDimension),
    contentMode: .aspectFit,
    options: reqOptions
  ) { image, info in
    resultImage = image
    if let err = info?[PHImageErrorKey] as? Error {
      requestError = err
    }
  }

  guard let uiImage = resultImage, let cgImg = uiImage.cgImage else {
    if let requestError {
      return .failure(.decodeFailed("Failed to load PHAsset image: \(requestError.localizedDescription)"))
    }
    return .failure(.decodeFailed("PHAsset image request returned no decodable bitmap."))
  }

  return .success(
    LoadedSourceImage(
      cgImage: cgImg,
      orientation: cgOrientation(from: uiImage.imageOrientation)
    )
  )
}

/// Render source image upright (applying EXIF orientation) and proportionally scaled
/// so its long side is at most `maxDimension`, returning tight RGBA8888 bytes.
private func renderUprightRGBA(
  source: LoadedSourceImage,
  maxDimension: Int,
  includeCGImage: Bool
) -> Result<UprightRGBAImage, QualityAnalyzerError> {
  let srcW = source.cgImage.width
  let srcH = source.cgImage.height
  guard srcW > 0, srcH > 0 else {
    return .failure(.decodeFailed("Source image has invalid zero dimensions."))
  }

  let rotated = isRotatedOrientation(source.orientation)
  let orientedW = rotated ? srcH : srcW
  let orientedH = rotated ? srcW : srcH

  let longSide = max(orientedW, orientedH)
  let targetW: Int
  let targetH: Int
  if longSide > maxDimension {
    let scale = Double(maxDimension) / Double(longSide)
    targetW = max(1, Int((Double(orientedW) * scale).rounded()))
    targetH = max(1, Int((Double(orientedH) * scale).rounded()))
  } else {
    targetW = orientedW
    targetH = orientedH
  }

  let bytesPerPixel = 4
  let rowBytes = targetW * bytesPerPixel
  var rgbaBytes = [UInt8](repeating: 0, count: rowBytes * targetH)
  let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
  let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue

  let drawSucceeded: Bool = rgbaBytes.withUnsafeMutableBytes { rawBuf in
    guard let basePtr = rawBuf.baseAddress else { return false }
    guard let ctx = CGContext(
      data: basePtr,
      width: targetW,
      height: targetH,
      bitsPerComponent: 8,
      bytesPerRow: rowBytes,
      space: colorSpace,
      bitmapInfo: bitmapInfo
    ) else {
      return false
    }

    ctx.interpolationQuality = .high
    let w = CGFloat(targetW)
    let h = CGFloat(targetH)
    let drawRect: CGRect

    switch source.orientation {
    case .up:
      drawRect = CGRect(x: 0, y: 0, width: w, height: h)
    case .upMirrored:
      ctx.translateBy(x: w, y: 0)
      ctx.scaleBy(x: -1, y: 1)
      drawRect = CGRect(x: 0, y: 0, width: w, height: h)
    case .down:
      ctx.translateBy(x: w, y: h)
      ctx.rotate(by: .pi)
      drawRect = CGRect(x: 0, y: 0, width: w, height: h)
    case .downMirrored:
      ctx.translateBy(x: 0, y: h)
      ctx.scaleBy(x: 1, y: -1)
      drawRect = CGRect(x: 0, y: 0, width: w, height: h)
    case .right:
      ctx.translateBy(x: 0, y: h)
      ctx.rotate(by: -.pi / 2)
      drawRect = CGRect(x: 0, y: 0, width: h, height: w)
    case .left:
      ctx.translateBy(x: w, y: 0)
      ctx.rotate(by: .pi / 2)
      drawRect = CGRect(x: 0, y: 0, width: h, height: w)
    case .leftMirrored:
      ctx.translateBy(x: w, y: h)
      ctx.scaleBy(x: -1, y: 1)
      ctx.rotate(by: -.pi / 2)
      drawRect = CGRect(x: 0, y: 0, width: h, height: w)
    case .rightMirrored:
      ctx.scaleBy(x: -1, y: 1)
      ctx.rotate(by: .pi / 2)
      drawRect = CGRect(x: 0, y: 0, width: h, height: w)
    }

    ctx.draw(source.cgImage, in: drawRect)
    return true
  }

  guard drawSucceeded else {
    return .failure(.decodeFailed("Failed to render upright RGBA bitmap."))
  }

  var uprightCGImage: CGImage?
  if includeCGImage {
    let data = Data(rgbaBytes)
    if let provider = CGDataProvider(data: data as CFData) {
      uprightCGImage = CGImage(
        width: targetW,
        height: targetH,
        bitsPerComponent: 8,
        bitsPerPixel: 32,
        bytesPerRow: rowBytes,
        space: colorSpace,
        bitmapInfo: CGBitmapInfo(rawValue: bitmapInfo),
        provider: provider,
        decode: nil,
        shouldInterpolate: false,
        intent: .defaultIntent
      )
    }
  }

  return .success(
    UprightRGBAImage(
      width: targetW,
      height: targetH,
      rgbaBytes: rgbaBytes,
      cgImage: uprightCGImage
    )
  )
}

private func convertRGBAToGrayscale(
  rgbaBytes: [UInt8],
  width: Int,
  height: Int
) -> Result<[UInt8], QualityAnalyzerError> {
  var grayBytes = [UInt8](repeating: 0, count: width * height)
  var matrix = kLumaMatrixRGBA
  var preBias: [Int16] = [0, 0, 0, 0]

  let vErr: vImage_Error = rgbaBytes.withUnsafeBytes { srcRaw in
    grayBytes.withUnsafeMutableBytes { dstRaw in
      guard let srcBase = srcRaw.baseAddress, let dstBase = dstRaw.baseAddress else {
        return kvImageNullPointerArgument
      }
      var srcBuf = vImage_Buffer(
        data: UnsafeMutableRawPointer(mutating: srcBase),
        height: vImagePixelCount(height),
        width: vImagePixelCount(width),
        rowBytes: width * 4
      )
      var dstBuf = vImage_Buffer(
        data: dstBase,
        height: vImagePixelCount(height),
        width: vImagePixelCount(width),
        rowBytes: width
      )
      return vImageMatrixMultiply_ARGB8888ToPlanar8(
        &srcBuf,
        &dstBuf,
        &matrix,
        kLumaDivisor,
        &preBias,
        0,
        vImage_Flags(kvImageNoFlags)
      )
    }
  }

  guard vErr == kvImageNoError else {
    return .failure(.decodeFailed("vImage grayscale conversion failed (code \(vErr))."))
  }
  return .success(grayBytes)
}

private func computeExposureStats(
  grayBytes: [UInt8],
  width: Int,
  height: Int
) -> (clipHigh: Double, clipLow: Double, meanLuma: Double) {
  let totalPixels = width * height
  guard totalPixels > 0 else {
    return (0.0, 0.0, 0.0)
  }

  var histogram = [vImagePixelCount](repeating: 0, count: 256)
  let vErr: vImage_Error = grayBytes.withUnsafeBytes { srcRaw in
    guard let srcBase = srcRaw.baseAddress else {
      return kvImageNullPointerArgument
    }
    var srcBuf = vImage_Buffer(
      data: UnsafeMutableRawPointer(mutating: srcBase),
      height: vImagePixelCount(height),
      width: vImagePixelCount(width),
      rowBytes: width
    )
    return histogram.withUnsafeMutableBufferPointer { histBuf in
      guard let histBase = histBuf.baseAddress else {
        return kvImageNullPointerArgument
      }
      return vImageHistogramCalculation_Planar8(
        &srcBuf,
        histBase,
        vImage_Flags(kvImageNoFlags)
      )
    }
  }

  guard vErr == kvImageNoError else {
    return (0.0, 0.0, 0.0)
  }

  var clipHighCount: UInt64 = 0
  var clipLowCount: UInt64 = 0
  var lumaWeightedSum: Double = 0.0

  for level in 0..<256 {
    let count = histogram[level]
    if level >= kClipHighThreshold {
      clipHighCount &+= UInt64(count)
    }
    if level <= kClipLowThreshold {
      clipLowCount &+= UInt64(count)
    }
    lumaWeightedSum += Double(level) * Double(count)
  }

  let totalDouble = Double(totalPixels)
  let clipHigh = clamp01(Double(clipHighCount) / totalDouble)
  let clipLow = clamp01(Double(clipLowCount) / totalDouble)
  let meanLuma = clamp01(lumaWeightedSum / (totalDouble * 255.0))
  return (clipHigh, clipLow, meanLuma)
}

/// Compute Laplacian variance on an 8-bit grayscale buffer (range 0..255).
/// Uses a 1px trimmed interior ROI to avoid boundary artifacts.
private func computeLaplacianVariance(
  grayBytes: [UInt8],
  width: Int,
  height: Int
) -> Double {
  guard width >= 3, height >= 3 else {
    return 0.0
  }

  let srcPixelCount = width * height
  var floatSrc = [Float](repeating: 0, count: srcPixelCount)

  let convertErr: vImage_Error = grayBytes.withUnsafeBytes { srcRaw in
    floatSrc.withUnsafeMutableBytes { dstRaw in
      guard let srcBase = srcRaw.baseAddress, let dstBase = dstRaw.baseAddress else {
        return kvImageNullPointerArgument
      }
      var srcBuf = vImage_Buffer(
        data: UnsafeMutableRawPointer(mutating: srcBase),
        height: vImagePixelCount(height),
        width: vImagePixelCount(width),
        rowBytes: width
      )
      var dstBuf = vImage_Buffer(
        data: dstBase,
        height: vImagePixelCount(height),
        width: vImagePixelCount(width),
        rowBytes: width * MemoryLayout<Float>.stride
      )
      return vImageConvert_Planar8toPlanarF(
        &srcBuf,
        &dstBuf,
        255.0,
        0.0,
        vImage_Flags(kvImageNoFlags)
      )
    }
  }
  guard convertErr == kvImageNoError else {
    return 0.0
  }

  let roiW = width - 2
  let roiH = height - 2
  let roiCount = roiW * roiH
  var laplacian = [Float](repeating: 0, count: roiCount)
  var kernel = kLaplacianKernel

  let convolveErr: vImage_Error = floatSrc.withUnsafeBytes { srcRaw in
    laplacian.withUnsafeMutableBytes { dstRaw in
      guard let srcBase = srcRaw.baseAddress, let dstBase = dstRaw.baseAddress else {
        return kvImageNullPointerArgument
      }
      var srcBuf = vImage_Buffer(
        data: UnsafeMutableRawPointer(mutating: srcBase),
        height: vImagePixelCount(height),
        width: vImagePixelCount(width),
        rowBytes: width * MemoryLayout<Float>.stride
      )
      var dstBuf = vImage_Buffer(
        data: dstBase,
        height: vImagePixelCount(roiH),
        width: vImagePixelCount(roiW),
        rowBytes: roiW * MemoryLayout<Float>.stride
      )
      return vImageConvolve_PlanarF(
        &srcBuf,
        &dstBuf,
        nil,
        1,
        1,
        &kernel,
        3,
        3,
        0,
        vImage_Flags(kvImageEdgeExtend)
      )
    }
  }
  guard convolveErr == kvImageNoError else {
    return 0.0
  }

  var mean: Float = 0.0
  var meanSquare: Float = 0.0
  let length = vDSP_Length(roiCount)
  vDSP_meanv(laplacian, 1, &mean, length)
  vDSP_measqv(laplacian, 1, &meanSquare, length)

  let variance = Double(meanSquare) - Double(mean) * Double(mean)
  guard variance.isFinite, variance > 0 else {
    return 0.0
  }
  return variance
}

/// Crop a normalized top-left region (clamped), scale proportionally so its long side is 256px,
/// and return its Laplacian variance.
private func computeRegionSharpness(
  grayBytes: [UInt8],
  width: Int,
  height: Int,
  region: QualityRegionInput
) -> Double {
  guard width >= 3, height >= 3 else {
    return 0.0
  }

  let rx = clamp01(region.x)
  let ry = clamp01(region.y)
  let rw = clamp01(min(region.width, 1.0 - rx))
  let rh = clamp01(min(region.height, 1.0 - ry))
  guard rw > 0, rh > 0 else {
    return 0.0
  }

  let x0 = max(0, min(width - 1, Int((rx * Double(width)).rounded(.down))))
  let y0 = max(0, min(height - 1, Int((ry * Double(height)).rounded(.down))))
  let x1 = max(x0, min(width, Int(((rx + rw) * Double(width)).rounded(.up))))
  let y1 = max(y0, min(height, Int(((ry + rh) * Double(height)).rounded(.up))))
  let cropW = x1 - x0
  let cropH = y1 - y0
  guard cropW >= 3, cropH >= 3 else {
    return 0.0
  }

  let scale = Double(kRegionTargetLongSide) / Double(max(cropW, cropH))
  let destW = max(1, Int((Double(cropW) * scale).rounded()))
  let destH = max(1, Int((Double(cropH) * scale).rounded()))
  guard destW >= 3, destH >= 3 else {
    return 0.0
  }

  var scaledBytes = [UInt8](repeating: 0, count: destW * destH)
  let scaleErr: vImage_Error = grayBytes.withUnsafeBytes { srcRaw in
    scaledBytes.withUnsafeMutableBytes { dstRaw in
      guard let srcBase = srcRaw.baseAddress, let dstBase = dstRaw.baseAddress else {
        return kvImageNullPointerArgument
      }
      let offsetBytes = y0 * width + x0
      var srcSubBuf = vImage_Buffer(
        data: UnsafeMutableRawPointer(mutating: srcBase.advanced(by: offsetBytes)),
        height: vImagePixelCount(cropH),
        width: vImagePixelCount(cropW),
        rowBytes: width
      )
      var dstBuf = vImage_Buffer(
        data: dstBase,
        height: vImagePixelCount(destH),
        width: vImagePixelCount(destW),
        rowBytes: destW
      )
      return vImageScale_Planar8(
        &srcSubBuf,
        &dstBuf,
        nil,
        vImage_Flags(kvImageHighQualityResampling)
      )
    }
  }
  guard scaleErr == kvImageNoError else {
    return 0.0
  }

  return computeLaplacianVariance(grayBytes: scaledBytes, width: destW, height: destH)
}

private func parseRegions(from raw: Any?) -> [QualityRegionInput] {
  guard let list = raw as? [[String: Any]] else {
    return []
  }
  var parsed: [QualityRegionInput] = []
  parsed.reserveCapacity(list.count)
  for dict in list {
    let x = (dict["x"] as? NSNumber)?.doubleValue ?? 0.0
    let y = (dict["y"] as? NSNumber)?.doubleValue ?? 0.0
    let width = (dict["width"] as? NSNumber)?.doubleValue ?? 0.0
    let height = (dict["height"] as? NSNumber)?.doubleValue ?? 0.0
    parsed.append(QualityRegionInput(x: x, y: y, width: width, height: height))
  }
  return parsed
}

public final class ImageQualityAnalyzerModule: Module {
  private let analysisQueue = DispatchQueue(
    label: "com.andyphonetool.imagequalityanalyzer",
    qos: .userInitiated,
    attributes: .concurrent
  )

  public func definition() -> ModuleDefinition {
    Name("ImageQualityAnalyzer")

    Function("isSupported") {
      true
    }

    Function("isAestheticsSupported") { () -> Bool in
      if #available(iOS 18.0, *) {
        return true
      }
      return false
    }

    Function("invalidateNimaCache") {
      NimaModelRuntime.shared.invalidate()
    }

    AsyncFunction("computeFileSha256Async") { (fileUri: String, promise: Promise) in
      guard let fileURL = resolveLocalFileURL(from: fileUri) else {
        promise.reject(
          QualityAnalyzerError.invalidArgument("Unsupported fileUri for SHA-256 computation.").code,
          "Unsupported fileUri for SHA-256 computation."
        )
        return
      }
      self.analysisQueue.async {
        switch computeStreamingFileSha256(at: fileURL) {
        case .success(let hex):
          promise.resolve(hex)
        case .failure(let err):
          promise.reject(err.code, err.message)
        }
      }
    }

    AsyncFunction("compileNimaModelAsync") { (sourceUri: String, destDirUri: String, promise: Promise) in
      guard let sourceURL = resolveLocalFileURL(from: sourceUri),
            let destDirURL = resolveLocalFileURL(from: destDirUri) else {
        promise.reject(
          QualityAnalyzerError.invalidArgument("Invalid sourceUri or destDirUri for CoreML compilation.").code,
          "Invalid sourceUri or destDirUri for CoreML compilation."
        )
        return
      }
      self.analysisQueue.async {
        switch compileCoreMLModel(sourceURL: sourceURL, destDirURL: destDirURL) {
        case .success(let destAbsolute):
          NimaModelRuntime.shared.invalidate()
          promise.resolve(destAbsolute)
        case .failure(let err):
          promise.reject(err.code, err.message)
        }
      }
    }

    AsyncFunction("analyzeQualityAsync") { (options: [String: Any], promise: Promise) in
      let assetId = (options["assetId"] as? String) ?? ""
      let fileUri = (options["fileUri"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
      let localIdentifier = (options["localIdentifier"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
      let requestedMaxDim = (options["maxDimension"] as? NSNumber)?.intValue ?? kDefaultMaxDimension
      let maxDimension = max(kMinMaxDimension, min(kMaxMaxDimension, requestedMaxDim))
      let regions = parseRegions(from: options["regions"])
      let engines = Set((options["engines"] as? [String]) ?? [])
      let wantAesthetics = engines.contains("aesthetics")
      let wantNima = engines.contains("nima")

      let hasFileUri = !(fileUri?.isEmpty ?? true)
      let hasLocalId = !(localIdentifier?.isEmpty ?? true)
      guard hasFileUri || hasLocalId else {
        promise.reject(
          QualityAnalyzerError.invalidArgument("Either fileUri or localIdentifier must be provided.").code,
          "Either fileUri or localIdentifier must be provided."
        )
        return
      }

      self.analysisQueue.async {
        let startedAt = CFAbsoluteTimeGetCurrent()

        var loadedSource: LoadedSourceImage?
        var loadError: QualityAnalyzerError?

        if let fileUri, !fileUri.isEmpty {
          switch loadImageFromFileUri(fileUri, maxDimension: maxDimension) {
          case .success(let img):
            loadedSource = img
          case .failure(let err):
            loadError = err
          }
        }

        if loadedSource == nil, let localIdentifier, !localIdentifier.isEmpty {
          switch loadImageFromPhAsset(localIdentifier, maxDimension: maxDimension) {
          case .success(let img):
            loadedSource = img
          case .failure(let err):
            loadError = err
          }
        }

        guard let loadedSource else {
          let err = loadError ?? .decodeFailed("Failed to load image for quality analysis.")
          promise.reject(err.code, err.message)
          return
        }

        let needCGImage: Bool
        if #available(iOS 18.0, *) {
          needCGImage = wantAesthetics || wantNima
        } else {
          needCGImage = wantNima
        }

        let upright: UprightRGBAImage
        switch renderUprightRGBA(
          source: loadedSource,
          maxDimension: maxDimension,
          includeCGImage: needCGImage
        ) {
        case .success(let img):
          upright = img
        case .failure(let err):
          promise.reject(err.code, err.message)
          return
        }

        let grayBytes: [UInt8]
        switch convertRGBAToGrayscale(
          rgbaBytes: upright.rgbaBytes,
          width: upright.width,
          height: upright.height
        ) {
        case .success(let bytes):
          grayBytes = bytes
        case .failure(let err):
          promise.reject(err.code, err.message)
          return
        }

        let globalSharpness = computeLaplacianVariance(
          grayBytes: grayBytes,
          width: upright.width,
          height: upright.height
        )
        let regionSharpness = regions.map { region in
          computeRegionSharpness(
            grayBytes: grayBytes,
            width: upright.width,
            height: upright.height,
            region: region
          )
        }
        let exposure = computeExposureStats(
          grayBytes: grayBytes,
          width: upright.width,
          height: upright.height
        )

        var basePayload: [String: Any] = [
          "assetId": assetId,
          "globalSharpness": globalSharpness,
          "regionSharpness": regionSharpness,
          "clipHigh": exposure.clipHigh,
          "clipLow": exposure.clipLow,
          "meanLuma": exposure.meanLuma,
        ]

        // NIMA inference is optional: silently omit `nima` if models are absent or fail.
        if wantNima, let cgImage = upright.cgImage,
           let nimaPayload = NimaModelRuntime.shared.evaluate(cgImage: cgImage, regions: regions) {
          basePayload["nima"] = nimaPayload
        }

        if #available(iOS 18.0, *), wantAesthetics, let cgImage = upright.cgImage {
          let payloadSnapshot = basePayload
          Task.detached(priority: .userInitiated) {
            var finalPayload = payloadSnapshot
            do {
              let request = CalculateImageAestheticsScoresRequest()
              let observation = try await request.perform(on: cgImage, orientation: .up)
              let overall = Double(observation.overallScore)
              if overall.isFinite {
                finalPayload["aesthetics"] = [
                  "overall": overall,
                  "isUtility": observation.isUtility,
                ]
              }
            } catch {
              // Aesthetics score is optional (e.g. simulator/unsupported asset); keep system metrics.
            }
            let elapsedMs = Int((CFAbsoluteTimeGetCurrent() - startedAt) * 1000.0)
            finalPayload["durationMs"] = max(0, elapsedMs)
            promise.resolve(finalPayload)
          }
          return
        }

        var finalPayload = basePayload
        let elapsedMs = Int((CFAbsoluteTimeGetCurrent() - startedAt) * 1000.0)
        finalPayload["durationMs"] = max(0, elapsedMs)
        promise.resolve(finalPayload)
      }
    }
  }
}
