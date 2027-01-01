import CoreGraphics
import ExpoModulesCore
import Foundation
import ImageIO
import Photos
import UIKit
import Vision

private let kMinFaceAreaRatio: Double = 0.0005
private let kMinFaceShortSidePx: Double = 28.0
private let kBlinkMinFaceShortSidePx: Double = 42.0
private let kBlinkMaxAbsYawDeg: Double = 45.0
private let kBlinkProfileNearEyeYawDeg: Double = 25.0
private let kEarBlinkThreshold: Double = 0.145
private let kSortXTieEpsilon: Double = 0.04

private struct LoadedVisionImage {
  let cgImage: CGImage
  let orientation: CGImagePropertyOrientation
  let uprightWidth: Int
  let uprightHeight: Int
}

private func clamp01(_ v: Double) -> Double {
  guard v.isFinite else { return 0.0 }
  return min(1.0, max(0.0, v))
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

private func loadImageFromFileUri(_ rawUri: String, maxDimension: Int) -> LoadedVisionImage? {
  let fileURL: URL
  if let parsed = URL(string: rawUri), parsed.isFileURL {
    fileURL = parsed
  } else if rawUri.hasPrefix("/") {
    fileURL = URL(fileURLWithPath: rawUri)
  } else {
    return nil
  }

  guard let src = CGImageSourceCreateWithURL(fileURL as CFURL, nil) else {
    return nil
  }

  let thumbOptions: [CFString: Any] = [
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceShouldCacheImmediately: true,
    kCGImageSourceThumbnailMaxPixelSize: maxDimension,
  ]
  guard let cgImg = CGImageSourceCreateThumbnailAtIndex(src, 0, thumbOptions as CFDictionary) else {
    return nil
  }

  return LoadedVisionImage(
    cgImage: cgImg,
    orientation: .up,
    uprightWidth: cgImg.width,
    uprightHeight: cgImg.height
  )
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

private func loadImageFromPhAsset(_ rawIdentifier: String, maxDimension: Int) -> LoadedVisionImage? {
  let localId = extractPhLocalIdentifier(from: rawIdentifier)
  guard !localId.isEmpty else { return nil }

  let authStatus = PHPhotoLibrary.authorizationStatus(for: .readWrite)
  guard authStatus == .authorized || authStatus == .limited else {
    return nil
  }

  let fetched = PHAsset.fetchAssets(withLocalIdentifiers: [localId], options: nil)
  guard let phAsset = fetched.firstObject else {
    return nil
  }

  let reqOptions = PHImageRequestOptions()
  reqOptions.isSynchronous = true
  reqOptions.deliveryMode = .highQualityFormat
  reqOptions.resizeMode = .fast
  reqOptions.isNetworkAccessAllowed = true

  var resultImage: UIImage?
  PHImageManager.default().requestImage(
    for: phAsset,
    targetSize: CGSize(width: maxDimension, height: maxDimension),
    contentMode: .aspectFit,
    options: reqOptions
  ) { image, _ in
    resultImage = image
  }

  guard let uiImage = resultImage, let cgImg = uiImage.cgImage else {
    return nil
  }
  let orient = cgOrientation(from: uiImage.imageOrientation)
  let rotated = isRotatedOrientation(orient)
  return LoadedVisionImage(
    cgImage: cgImg,
    orientation: orient,
    uprightWidth: rotated ? cgImg.height : cgImg.width,
    uprightHeight: rotated ? cgImg.width : cgImg.height
  )
}

private struct EyeMetric {
  let ear: Double
  let widthPx: Double
  let centerPx: CGPoint
}

/// 将 Vision 眼部多边形点从 face boundingBox 局部坐标转换至整图左下角像素坐标，并按 `-roll` 旋转扶正计算 EAR。
private func computeEyeMetric(
  region: VNFaceLandmarkRegion2D?,
  boundingBox: CGRect,
  imageWidth: Double,
  imageHeight: Double,
  rollRad: Double
) -> EyeMetric? {
  guard let region, region.pointCount >= 2 else {
    return nil
  }
  let points = region.normalizedPoints
  var pixelPts: [CGPoint] = []
  pixelPts.reserveCapacity(points.count)

  var sumX = 0.0
  var sumY = 0.0
  for pt in points {
    let imgNormX = Double(boundingBox.origin.x) + Double(pt.x) * Double(boundingBox.size.width)
    let imgNormY = Double(boundingBox.origin.y) + Double(pt.y) * Double(boundingBox.size.height)
    let px = imgNormX * imageWidth
    let py = imgNormY * imageHeight
    pixelPts.append(CGPoint(x: px, y: py))
    sumX += px
    sumY += py
  }

  let count = Double(pixelPts.count)
  let cx = sumX / count
  let cy = sumY / count

  let angle = -rollRad
  let cosA = cos(angle)
  let sinA = sin(angle)

  var minRx = Double.greatestFiniteMagnitude
  var maxRx = -Double.greatestFiniteMagnitude
  var minRyAll = Double.greatestFiniteMagnitude
  var maxRyAll = -Double.greatestFiniteMagnitude
  var rotated: [(rx: Double, ry: Double)] = []
  rotated.reserveCapacity(pixelPts.count)

  for p in pixelPts {
    let dx = p.x - cx
    let dy = p.y - cy
    let rx = dx * cosA - dy * sinA
    let ry = dx * sinA + dy * cosA
    rotated.append((rx: rx, ry: ry))
    minRx = min(minRx, rx)
    maxRx = max(maxRx, rx)
    minRyAll = min(minRyAll, ry)
    maxRyAll = max(maxRyAll, ry)
  }

  let widthPx = maxRx - minRx
  guard widthPx.isFinite, widthPx > 0.5 else {
    return nil
  }

  let midRx = (minRx + maxRx) * 0.5
  let bandHalf = 0.3 * widthPx
  var minRyMid = Double.greatestFiniteMagnitude
  var maxRyMid = -Double.greatestFiniteMagnitude
  var midCount = 0

  for item in rotated where abs(item.rx - midRx) <= bandHalf {
    midCount += 1
    minRyMid = min(minRyMid, item.ry)
    maxRyMid = max(maxRyMid, item.ry)
  }

  let heightPx = midCount >= 2 ? max(0.0, maxRyMid - minRyMid) : max(0.0, maxRyAll - minRyAll)
  return EyeMetric(
    ear: heightPx / widthPx,
    widthPx: widthPx,
    centerPx: CGPoint(x: cx, y: cy)
  )
}

public final class VisionFaceDetectorModule: Module {
  private let detectionQueue = DispatchQueue(
    label: "com.andyphonetool.visionfacedetector",
    qos: .userInitiated,
    attributes: .concurrent
  )

  public func definition() -> ModuleDefinition {
    Name("VisionFaceDetector")

    Function("isSupported") {
      true
    }

    AsyncFunction("detectFacesAsync") { (options: [String: Any], promise: Promise) in
      let assetId = (options["assetId"] as? String) ?? ""
      let fileUri = options["fileUri"] as? String
      let localIdentifier = options["localIdentifier"] as? String
      let requestedMaxDim = (options["maxDimension"] as? NSNumber)?.intValue ?? 1280
      let maxDimension = max(320, min(2048, requestedMaxDim))
      let fastBoxesOnly = (options["fastBoxesOnly"] as? Bool) ?? false
      let effectiveMaxDim = fastBoxesOnly ? min(maxDimension, 640) : maxDimension
      let precision = fastBoxesOnly ? "coarse" : "full"

      self.detectionQueue.async {
        let startedAt = CFAbsoluteTimeGetCurrent()

        var loaded: LoadedVisionImage?
        if let fileUri, !fileUri.isEmpty {
          loaded = loadImageFromFileUri(fileUri, maxDimension: effectiveMaxDim)
        }
        if loaded == nil, let localIdentifier, !localIdentifier.isEmpty {
          loaded = loadImageFromPhAsset(localIdentifier, maxDimension: effectiveMaxDim)
        }

        guard let loaded else {
          let elapsedMs = Int((CFAbsoluteTimeGetCurrent() - startedAt) * 1000.0)
          promise.resolve([
            "assetId": assetId,
            "imageWidth": 0,
            "imageHeight": 0,
            "faces": [],
            "durationMs": max(0, elapsedMs),
            "precision": precision,
            "failed": true,
          ])
          return
        }

        let handler = VNImageRequestHandler(
          cgImage: loaded.cgImage,
          orientation: loaded.orientation,
          options: [:]
        )

        let observations: [VNFaceObservation]
        do {
          if fastBoxesOnly {
            let request = VNDetectFaceRectanglesRequest()
            try handler.perform([request])
            observations = request.results ?? []
          } else {
            let request = VNDetectFaceLandmarksRequest()
            try handler.perform([request])
            observations = request.results ?? []
          }
        } catch {
          let elapsedMs = Int((CFAbsoluteTimeGetCurrent() - startedAt) * 1000.0)
          promise.resolve([
            "assetId": assetId,
            "imageWidth": loaded.uprightWidth,
            "imageHeight": loaded.uprightHeight,
            "faces": [],
            "durationMs": max(0, elapsedMs),
            "precision": precision,
            "failed": true,
          ])
          return
        }

        let imgW = Double(max(1, loaded.uprightWidth))
        let imgH = Double(max(1, loaded.uprightHeight))

        struct RawFace {
          let dict: [String: Any]
          let centerX: Double
          let centerY: Double
        }

        var rawFaces: [RawFace] = []
        rawFaces.reserveCapacity(observations.count)

        for obs in observations {
          let bbox = obs.boundingBox
          let boxWidth = clamp01(Double(bbox.size.width))
          let boxHeight = clamp01(Double(bbox.size.height))
          let areaRatio = boxWidth * boxHeight
          let shortSidePx = min(boxWidth * imgW, boxHeight * imgH)
          if areaRatio < kMinFaceAreaRatio || shortSidePx < kMinFaceShortSidePx {
            continue
          }

          // Vision 原点在左下角：统一在此翻转为左上角原点 [0, 1]
          let topLeftX = clamp01(Double(bbox.origin.x))
          let topLeftY = clamp01(1.0 - Double(bbox.origin.y) - boxHeight)
          let centerX = clamp01(topLeftX + boxWidth * 0.5)
          let centerY = clamp01(topLeftY + boxHeight * 0.5)

          let rollRad = obs.roll?.doubleValue ?? 0.0
          let yawRad = obs.yaw?.doubleValue
          let rollDeg = rollRad * 180.0 / Double.pi
          let yawDeg = yawRad.map { $0 * 180.0 / Double.pi }

          if fastBoxesOnly {
            let eyeCenterDict: [String: Double] = [
              "x": centerX,
              "y": clamp01(topLeftY + boxHeight * 0.38),
            ]
            var faceDict: [String: Any] = [
              "box": [
                "x": topLeftX,
                "y": topLeftY,
                "width": boxWidth,
                "height": boxHeight,
              ],
              "center": [
                "x": centerX,
                "y": centerY,
              ],
              "eyeCenter": eyeCenterDict,
              "blinkSuspected": false,
              "confidence": Double(obs.confidence),
              "rollDeg": rollDeg,
            ]
            if let yawDeg {
              faceDict["yawDeg"] = yawDeg
            }
            rawFaces.append(RawFace(dict: faceDict, centerX: centerX, centerY: centerY))
            continue
          }

          let leftEyeMetric = computeEyeMetric(
            region: obs.landmarks?.leftEye,
            boundingBox: bbox,
            imageWidth: imgW,
            imageHeight: imgH,
            rollRad: rollRad
          )
          let rightEyeMetric = computeEyeMetric(
            region: obs.landmarks?.rightEye,
            boundingBox: bbox,
            imageWidth: imgW,
            imageHeight: imgH,
            rollRad: rollRad
          )

          var eyeCenterDict: [String: Double]?
          if let leftEyeMetric, let rightEyeMetric {
            let midPxX = (leftEyeMetric.centerPx.x + rightEyeMetric.centerPx.x) * 0.5
            let midPxY = (leftEyeMetric.centerPx.y + rightEyeMetric.centerPx.y) * 0.5
            eyeCenterDict = [
              "x": clamp01(midPxX / imgW),
              "y": clamp01(1.0 - midPxY / imgH),
            ]
          } else if let singleEye = leftEyeMetric ?? rightEyeMetric {
            eyeCenterDict = [
              "x": clamp01(singleEye.centerPx.x / imgW),
              "y": clamp01(1.0 - singleEye.centerPx.y / imgH),
            ]
          }

          var blinkSuspected = false
          let absYaw = abs(yawDeg ?? 0.0)
          if shortSidePx >= kBlinkMinFaceShortSidePx && absYaw <= kBlinkMaxAbsYawDeg {
            if absYaw > kBlinkProfileNearEyeYawDeg {
              // 侧脸仅评判朝向镜头一侧（水平跨度更宽）的近端眼，防止远端眼遮挡误报
              let nearMetric: EyeMetric?
              if let l = leftEyeMetric, let r = rightEyeMetric {
                nearMetric = l.widthPx >= r.widthPx ? l : r
              } else {
                nearMetric = leftEyeMetric ?? rightEyeMetric
              }
              if let nearMetric, nearMetric.ear < kEarBlinkThreshold {
                blinkSuspected = true
              }
            } else {
              if let l = leftEyeMetric, l.ear < kEarBlinkThreshold {
                blinkSuspected = true
              } else if let r = rightEyeMetric, r.ear < kEarBlinkThreshold {
                blinkSuspected = true
              }
            }
          }

          var faceDict: [String: Any] = [
            "box": [
              "x": topLeftX,
              "y": topLeftY,
              "width": boxWidth,
              "height": boxHeight,
            ],
            "center": [
              "x": centerX,
              "y": centerY,
            ],
            "blinkSuspected": blinkSuspected,
            "confidence": Double(obs.confidence),
            "rollDeg": rollDeg,
          ]
          if let eyeCenterDict {
            faceDict["eyeCenter"] = eyeCenterDict
          }
          if let leftEyeMetric {
            faceDict["leftEyeOpenScore"] = leftEyeMetric.ear
          }
          if let rightEyeMetric {
            faceDict["rightEyeOpenScore"] = rightEyeMetric.ear
          }
          if let yawDeg {
            faceDict["yawDeg"] = yawDeg
          }

          rawFaces.append(RawFace(dict: faceDict, centerX: centerX, centerY: centerY))
        }

        // 从左到右严格排序（|ΔcenterX| < 0.04 时按 centerY 从上到下破平局）
        rawFaces.sort { a, b in
          let dx = a.centerX - b.centerX
          if abs(dx) >= kSortXTieEpsilon {
            return dx < 0
          }
          return a.centerY < b.centerY
        }

        let indexedFaces: [[String: Any]] = rawFaces.enumerated().map { idx, item in
          var copy = item.dict
          copy["index"] = idx + 1
          return copy
        }

        let elapsedMs = Int((CFAbsoluteTimeGetCurrent() - startedAt) * 1000.0)
        promise.resolve([
          "assetId": assetId,
          "imageWidth": loaded.uprightWidth,
          "imageHeight": loaded.uprightHeight,
          "faces": indexedFaces,
          "durationMs": max(0, elapsedMs),
          "precision": precision,
        ])
      }
    }
  }
}
