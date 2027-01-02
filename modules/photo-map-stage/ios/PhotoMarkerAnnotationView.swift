import Foundation
import ImageIO
import MapKit
import Photos
import QuartzCore
import UIKit

final class PhotoStageMarkerAnnotation: NSObject, MKAnnotation {
  @objc dynamic var coordinate: CLLocationCoordinate2D
  var item: StageMarkerItemRecord

  init(item: StageMarkerItemRecord) {
    self.item = item
    self.coordinate = CLLocationCoordinate2D(
      latitude: min(85.0, max(-85.0, item.lat)),
      longitude: min(180.0, max(-180.0, item.lon))
    )
    super.init()
  }
}

final class PhotoThumbnailLoader {
  static let shared = PhotoThumbnailLoader()

  private let cache = NSCache<NSString, UIImage>()
  private let queue: OperationQueue = {
    let q = OperationQueue()
    q.name = "com.andyphonetool.photomapstage.thumbs"
    q.qualityOfService = .userInitiated
    q.maxConcurrentOperationCount = 4
    return q
  }()

  private init() {
    cache.countLimit = 320
    cache.totalCostLimit = 36 * 1024 * 1024
  }

  func load(
    uri: String?,
    title: String,
    colorHex: String,
    onImage: @escaping (UIImage) -> Void
  ) {
    let trimmed = uri?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let initial = Self.firstGlyph(from: title)
    let posterKey = "poster::\(colorHex)::\(initial)" as NSString

    if trimmed.isEmpty || trimmed.lowercased().hasPrefix("data:image/svg+xml") {
      onImage(cachedOrRenderPoster(key: posterKey, initial: initial, colorHex: colorHex))
      return
    }

    let thumbKey = "thumb::\(trimmed)" as NSString
    if let hit = cache.object(forKey: thumbKey) {
      onImage(hit)
      return
    }

    // Immediate darkroom poster placeholder before async decode completes
    onImage(cachedOrRenderPoster(key: posterKey, initial: initial, colorHex: colorHex))

    if trimmed.lowercased().hasPrefix("ph://") {
      let rawId = String(trimmed.dropFirst(5))
      let fallbackId = rawId.split(separator: "/").first.map(String.init) ?? rawId
      queue.addOperation { [weak self] in
        guard let self else { return }
        if let hit = self.cache.object(forKey: thumbKey) {
          DispatchQueue.main.async { onImage(hit) }
          return
        }
        var phAsset = PHAsset.fetchAssets(withLocalIdentifiers: [rawId], options: nil).firstObject
        if phAsset == nil && fallbackId != rawId {
          phAsset = PHAsset.fetchAssets(withLocalIdentifiers: [fallbackId], options: nil).firstObject
        }
        guard let asset = phAsset else { return }

        let opts = PHImageRequestOptions()
        opts.resizeMode = .fast
        opts.deliveryMode = .opportunistic
        opts.isNetworkAccessAllowed = false
        opts.isSynchronous = false

        PHImageManager.default().requestImage(
          for: asset,
          targetSize: CGSize(width: 160, height: 160),
          contentMode: .aspectFill,
          options: opts
        ) { [weak self] image, info in
          guard let self, let image else { return }
          let isDegraded = (info?[PHImageResultIsDegradedKey] as? Bool) ?? false
          if !isDegraded {
            self.storeInCache(image, forKey: thumbKey)
          }
          DispatchQueue.main.async {
            onImage(image)
          }
        }
      }
      return
    }

    queue.addOperation { [weak self] in
      guard let self else { return }
      if let hit = self.cache.object(forKey: thumbKey) {
        DispatchQueue.main.async { onImage(hit) }
        return
      }

      if trimmed.lowercased().hasPrefix("http://") || trimmed.lowercased().hasPrefix("https://"),
         let remoteURL = URL(string: trimmed) {
        let task = URLSession.shared.dataTask(with: remoteURL) { [weak self] data, _, _ in
          guard let self else { return }
          let decoded = data.flatMap { Self.downsample(data: $0, maxPixelSize: 160) }
          let finalImage = decoded ?? self.cachedOrRenderPoster(key: posterKey, initial: initial, colorHex: colorHex)
          self.storeInCache(finalImage, forKey: thumbKey)
          DispatchQueue.main.async { onImage(finalImage) }
        }
        task.resume()
        return
      }

      var decoded: UIImage?
      if trimmed.lowercased().hasPrefix("data:image/"), let dataURL = URL(string: trimmed),
         let rawData = try? Data(contentsOf: dataURL) {
        decoded = Self.downsample(data: rawData, maxPixelSize: 160)
      } else {
        let fileURL: URL? = trimmed.hasPrefix("file://")
          ? URL(string: trimmed)
          : (trimmed.hasPrefix("/") ? URL(fileURLWithPath: trimmed) : URL(string: trimmed))
        if let fileURL, fileURL.isFileURL {
          decoded = Self.downsample(fileURL: fileURL, maxPixelSize: 160)
        }
      }

      let finalImage = decoded ?? self.cachedOrRenderPoster(key: posterKey, initial: initial, colorHex: colorHex)
      self.storeInCache(finalImage, forKey: thumbKey)
      DispatchQueue.main.async { onImage(finalImage) }
    }
  }

  private func storeInCache(_ image: UIImage, forKey key: NSString) {
    let pxW = Int(image.size.width * image.scale)
    let pxH = Int(image.size.height * image.scale)
    let cost = max(1024, pxW * pxH * 4)
    cache.setObject(image, forKey: key, cost: cost)
  }

  private func cachedOrRenderPoster(key: NSString, initial: String, colorHex: String) -> UIImage {
    if let hit = cache.object(forKey: key) {
      return hit
    }
    let rendered = Self.renderDarkroomPoster(initial: initial, colorHex: colorHex)
    storeInCache(rendered, forKey: key)
    return rendered
  }

  private static func firstGlyph(from title: String) -> String {
    let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let first = t.first else { return "✦" }
    return String(first).uppercased()
  }

  private static func downsample(fileURL: URL, maxPixelSize: Int) -> UIImage? {
    let srcOpts: [CFString: Any] = [kCGImageSourceShouldCache: false]
    guard let source = CGImageSourceCreateWithURL(fileURL as CFURL, srcOpts as CFDictionary) else {
      return nil
    }
    return downsample(source: source, maxPixelSize: maxPixelSize)
  }

  private static func downsample(data: Data, maxPixelSize: Int) -> UIImage? {
    if let head = String(data: data.prefix(96), encoding: .utf8)?.lowercased(),
       head.contains("<svg") {
      return nil
    }
    let srcOpts: [CFString: Any] = [kCGImageSourceShouldCache: false]
    guard let source = CGImageSourceCreateWithData(data as CFData, srcOpts as CFDictionary) else {
      return nil
    }
    return downsample(source: source, maxPixelSize: maxPixelSize)
  }

  private static func downsample(source: CGImageSource, maxPixelSize: Int) -> UIImage? {
    let opts: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: maxPixelSize
    ]
    guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, opts as CFDictionary) else {
      return nil
    }
    return UIImage(cgImage: cgImage)
  }

  private static func renderDarkroomPoster(initial: String, colorHex: String) -> UIImage {
    let size = CGSize(width: 120, height: 120)
    let accent = PhotoStageColor.parse(colorHex)
    let format = UIGraphicsImageRendererFormat.default()
    format.opaque = true
    format.scale = 2.0
    let renderer = UIGraphicsImageRenderer(size: size, format: format)

    return renderer.image { ctx in
      let cg = ctx.cgContext
      let rect = CGRect(origin: .zero, size: size)
      let topColor = UIColor(red: 0.06, green: 0.09, blue: 0.16, alpha: 1.0)
      let midColor = accent.withAlphaComponent(0.32)
      let botColor = UIColor(red: 0.03, green: 0.05, blue: 0.09, alpha: 1.0)

      cg.setFillColor(topColor.cgColor)
      cg.fill(rect)

      let space = CGColorSpaceCreateDeviceRGB()
      if let grad = CGGradient(
        colorsSpace: space,
        colors: [topColor.cgColor, midColor.cgColor, botColor.cgColor] as CFArray,
        locations: [0.0, 0.52, 1.0]
      ) {
        cg.drawLinearGradient(
          grad,
          start: CGPoint(x: 0, y: 0),
          end: CGPoint(x: size.width, y: size.height),
          options: []
        )
      }

      let ringRect = rect.insetBy(dx: 16, dy: 16)
      cg.setStrokeColor(accent.withAlphaComponent(0.35).cgColor)
      cg.setLineWidth(1.5)
      cg.strokeEllipse(in: ringRect)

      let paragraph = NSMutableParagraphStyle()
      paragraph.alignment = .center
      let attrs: [NSAttributedString.Key: Any] = [
        .font: UIFont.systemFont(ofSize: 44, weight: .bold),
        .foregroundColor: UIColor.white.withAlphaComponent(0.92),
        .paragraphStyle: paragraph
      ]
      let attrStr = NSAttributedString(string: initial, attributes: attrs)
      let textSize = attrStr.size()
      let textRect = CGRect(
        x: (size.width - textSize.width) * 0.5,
        y: (size.height - textSize.height) * 0.5,
        width: textSize.width,
        height: textSize.height
      )
      attrStr.draw(in: textRect)
    }
  }
}

final class PhotoMarkerAnnotationView: MKAnnotationView {
  static let reuseIdentifier = "PhotoMarkerAnnotationView"

  var onMarkerTap: ((StageMarkerItemRecord) -> Void)?

  private var currentItem: StageMarkerItemRecord?
  private var generation: UInt64 = 0

  private let highlightRingLayer = CAShapeLayer()
  private let interpolatedDashLayer = CAShapeLayer()

  private let backCardC = UIView()
  private let backImageC = UIImageView()
  private let backCardB = UIView()
  private let backImageB = UIImageView()

  private let primaryCard = UIView()
  private let primaryImage = UIImageView()
  private let titleLabel = UILabel()
  private let subtitleLabel = UILabel()
  private let countCapsule = UILabel()
  private let starBadge = UILabel()
  private let clockBadge = UILabel()
  private let pointerPip = UIView()

  private let calloutBubble = UIView()
  private let calloutTimeLabel = UILabel()
  private let calloutPlaceLabel = UILabel()

  override init(annotation: MKAnnotation?, reuseIdentifier: String?) {
    super.init(annotation: annotation, reuseIdentifier: reuseIdentifier)
    setupViews()
  }

  required init?(coder aDecoder: NSCoder) {
    super.init(coder: aDecoder)
    setupViews()
  }

  private func setupViews() {
    canShowCallout = false
    collisionMode = .none
    displayPriority = .required
    backgroundColor = .clear

    highlightRingLayer.fillColor = UIColor.clear.cgColor
    highlightRingLayer.lineWidth = 2.4
    highlightRingLayer.isHidden = true
    layer.addSublayer(highlightRingLayer)

    for (card, img) in [(backCardC, backImageC), (backCardB, backImageB)] {
      card.backgroundColor = UIColor(red: 0.09, green: 0.13, blue: 0.21, alpha: 0.96)
      card.layer.cornerRadius = 11
      card.layer.borderWidth = 1.0
      card.layer.borderColor = UIColor.white.withAlphaComponent(0.22).cgColor
      card.layer.shadowColor = UIColor.black.cgColor
      card.layer.shadowOpacity = 0.35
      card.layer.shadowRadius = 4
      card.layer.shadowOffset = CGSize(width: 0, height: 2)

      img.contentMode = .scaleAspectFill
      img.clipsToBounds = true
      img.layer.cornerRadius = 8
      card.addSubview(img)
      addSubview(card)
    }

    pointerPip.backgroundColor = UIColor(red: 0.06, green: 0.09, blue: 0.16, alpha: 0.96)
    pointerPip.transform = CGAffineTransform(rotationAngle: .pi / 4)
    addSubview(pointerPip)

    primaryCard.backgroundColor = UIColor(red: 0.06, green: 0.09, blue: 0.16, alpha: 0.96)
    primaryCard.layer.shadowColor = UIColor.black.cgColor
    primaryCard.layer.shadowOpacity = 0.46
    primaryCard.layer.shadowRadius = 7
    primaryCard.layer.shadowOffset = CGSize(width: 0, height: 3)
    addSubview(primaryCard)

    primaryImage.contentMode = .scaleAspectFill
    primaryImage.clipsToBounds = true
    primaryCard.addSubview(primaryImage)

    titleLabel.font = UIFont.systemFont(ofSize: 12, weight: .semibold)
    titleLabel.textColor = UIColor(white: 0.97, alpha: 1.0)
    titleLabel.lineBreakMode = .byTruncatingTail
    primaryCard.addSubview(titleLabel)

    subtitleLabel.font = UIFont.systemFont(ofSize: 10, weight: .medium)
    subtitleLabel.textColor = UIColor(red: 0.58, green: 0.64, blue: 0.72, alpha: 1.0)
    subtitleLabel.lineBreakMode = .byTruncatingTail
    primaryCard.addSubview(subtitleLabel)

    countCapsule.font = UIFont.monospacedDigitSystemFont(ofSize: 10, weight: .bold)
    countCapsule.textAlignment = .center
    countCapsule.layer.masksToBounds = true
    primaryCard.addSubview(countCapsule)

    starBadge.font = UIFont.systemFont(ofSize: 9.5, weight: .bold)
    starBadge.textColor = UIColor(red: 0.98, green: 0.75, blue: 0.14, alpha: 1.0)
    starBadge.backgroundColor = UIColor(red: 0.05, green: 0.08, blue: 0.14, alpha: 0.88)
    starBadge.textAlignment = .center
    starBadge.layer.cornerRadius = 5
    starBadge.layer.masksToBounds = true
    primaryCard.addSubview(starBadge)

    interpolatedDashLayer.fillColor = UIColor.clear.cgColor
    interpolatedDashLayer.lineWidth = 1.6
    interpolatedDashLayer.lineDashPattern = [5, 3]
    interpolatedDashLayer.isHidden = true
    layer.addSublayer(interpolatedDashLayer)

    clockBadge.text = "⏱"
    clockBadge.font = UIFont.systemFont(ofSize: 10)
    clockBadge.textAlignment = .center
    clockBadge.backgroundColor = UIColor(red: 0.05, green: 0.08, blue: 0.14, alpha: 0.94)
    clockBadge.layer.cornerRadius = 9
    clockBadge.layer.borderWidth = 1.0
    clockBadge.layer.masksToBounds = true
    addSubview(clockBadge)

    calloutBubble.isUserInteractionEnabled = false
    calloutBubble.isHidden = true
    calloutBubble.backgroundColor = UIColor(red: 0.04, green: 0.07, blue: 0.13, alpha: 0.94)
    calloutBubble.layer.cornerRadius = 9
    calloutBubble.layer.borderWidth = 1.2
    calloutBubble.layer.shadowColor = UIColor.black.cgColor
    calloutBubble.layer.shadowOpacity = 0.52
    calloutBubble.layer.shadowRadius = 6
    calloutBubble.layer.shadowOffset = CGSize(width: 0, height: 2)

    calloutTimeLabel.font = UIFont.monospacedDigitSystemFont(ofSize: 10, weight: .bold)
    calloutTimeLabel.textAlignment = .center
    calloutTimeLabel.lineBreakMode = .byTruncatingTail
    calloutBubble.addSubview(calloutTimeLabel)

    calloutPlaceLabel.font = UIFont.systemFont(ofSize: 11, weight: .semibold)
    calloutPlaceLabel.textColor = UIColor(white: 0.98, alpha: 1.0)
    calloutPlaceLabel.textAlignment = .center
    calloutPlaceLabel.lineBreakMode = .byTruncatingTail
    calloutBubble.addSubview(calloutPlaceLabel)

    addSubview(calloutBubble)

    let tap = UITapGestureRecognizer(target: self, action: #selector(handleDirectTap))
    tap.cancelsTouchesInView = true
    addGestureRecognizer(tap)
  }

  @objc private func handleDirectTap() {
    guard let item = currentItem else { return }
    onMarkerTap?(item)
  }

  override func prepareForReuse() {
    super.prepareForReuse()
    generation &+= 1
    highlightRingLayer.removeAllAnimations()
    transform = .identity
  }

  override func didMoveToSuperview() {
    super.didMoveToSuperview()
    applyZOrderAndFront()
  }

  private func applyZOrderAndFront() {
    guard let item = currentItem ?? (annotation as? PhotoStageMarkerAnnotation)?.item else { return }
    let itemSelected = item.isSelected ?? false
    let itemHighlighted = item.isHighlighted ?? false
    if itemSelected {
      zPriority = .max
      layer.zPosition = 10_000
    } else if itemHighlighted {
      zPriority = MKAnnotationViewZPriority(rawValue: 950)
      layer.zPosition = 9_000
    } else {
      zPriority = item.tier == "near_frame" ? .defaultSelected : .defaultUnselected
      layer.zPosition = item.tier == "near_frame"
        ? CGFloat(200 + min(50, max(0, item.rating) * 5))
        : (item.tier == "mid_stack" ? 150 : 100)
    }
    if itemSelected || itemHighlighted {
      superview?.bringSubviewToFront(self)
    }
  }

  func configure(with item: StageMarkerItemRecord) {
    currentItem = item
    generation &+= 1
    let expectedGen = generation

    let accent = PhotoStageColor.parse(item.colorHex)
    let isSelected = item.isSelected ?? false
    let isHighlighted = item.isHighlighted ?? false
    let isActive = isSelected || isHighlighted

    applyZOrderAndFront()

    backCardB.transform = .identity
    backCardC.transform = .identity
    backCardB.isHidden = true
    backCardC.isHidden = true
    pointerPip.isHidden = true
    subtitleLabel.isHidden = true
    countCapsule.isHidden = true
    starBadge.isHidden = true
    calloutBubble.isHidden = true

    let cardFrame: CGRect
    let cornerRadius: CGFloat

    switch item.tier {
    case "far_cluster":
      let w: CGFloat = 138
      let h: CGFloat = 46
      bounds = CGRect(x: 0, y: 0, width: w, height: h)
      centerOffset = .zero
      cardFrame = bounds
      cornerRadius = 14
      primaryCard.frame = cardFrame
      primaryImage.frame = CGRect(x: 6, y: 6, width: 34, height: 34)
      primaryImage.layer.cornerRadius = 9

      let countStr = item.count > 999 ? "999+" : "\(max(1, item.count))"
      let pillW = max(24, CGFloat(countStr.count) * 7 + 12)
      countCapsule.isHidden = false
      countCapsule.text = countStr
      countCapsule.backgroundColor = accent
      countCapsule.textColor = UIColor(red: 0.03, green: 0.06, blue: 0.11, alpha: 1.0)
      countCapsule.frame = CGRect(x: w - pillW - 8, y: (h - 20) * 0.5, width: pillW, height: 20)
      countCapsule.layer.cornerRadius = 10

      let textX: CGFloat = 46
      let textW = max(36, countCapsule.frame.minX - textX - 6)
      titleLabel.isHidden = false
      titleLabel.font = UIFont.systemFont(ofSize: 12, weight: .semibold)
      titleLabel.text = item.title.isEmpty ? "停留点" : item.title
      let sub = (item.subtitle?.isEmpty == false)
        ? item.subtitle!
        : (item.deviceCount > 1 ? "\(item.deviceCount) 机位" : "\(item.count) 张")
      subtitleLabel.isHidden = false
      subtitleLabel.text = sub
      titleLabel.frame = CGRect(x: textX, y: 7, width: textW, height: 15)
      subtitleLabel.frame = CGRect(x: textX, y: 23, width: textW, height: 14)

    case "mid_stack":
      let w: CGFloat = 76
      let h: CGFloat = 78
      bounds = CGRect(x: 0, y: 0, width: w, height: h)
      centerOffset = CGPoint(x: 0, y: -6)
      cardFrame = CGRect(x: 10, y: 8, width: 56, height: 62)
      cornerRadius = 12

      let backRect = CGRect(x: 11, y: 9, width: 54, height: 58)
      backCardB.isHidden = false
      backCardB.frame = backRect
      backImageB.frame = CGRect(x: 3, y: 3, width: 48, height: 44)
      backCardB.layer.borderColor = accent.withAlphaComponent(0.42).cgColor
      backCardB.transform = CGAffineTransform(translationX: -4, y: -1).rotated(by: -0.14)

      if item.count >= 3 || (item.stackThumbUris?.count ?? 0) >= 3 {
        backCardC.isHidden = false
        backCardC.frame = backRect
        backImageC.frame = CGRect(x: 3, y: 3, width: 48, height: 44)
        backCardC.layer.borderColor = accent.withAlphaComponent(0.30).cgColor
        backCardC.transform = CGAffineTransform(translationX: 5, y: -2).rotated(by: 0.13)
      }

      primaryCard.frame = cardFrame
      primaryImage.frame = CGRect(x: 4, y: 4, width: 48, height: 42)
      primaryImage.layer.cornerRadius = 8

      titleLabel.isHidden = false
      titleLabel.font = UIFont.systemFont(ofSize: 9.5, weight: .medium)
      titleLabel.text = item.title
      titleLabel.frame = CGRect(x: 5, y: 47, width: 30, height: 12)

      if item.count > 1 {
        countCapsule.isHidden = false
        countCapsule.text = "×\(min(99, item.count))"
        countCapsule.backgroundColor = accent.withAlphaComponent(0.92)
        countCapsule.textColor = UIColor(red: 0.03, green: 0.06, blue: 0.11, alpha: 1.0)
        countCapsule.frame = CGRect(x: 33, y: 46, width: 20, height: 13)
        countCapsule.layer.cornerRadius = 6.5
      }

    default: // near_frame
      let w: CGFloat = 64
      let h: CGFloat = 68
      bounds = CGRect(x: 0, y: 0, width: w, height: h)
      centerOffset = CGPoint(x: 0, y: -14)
      cardFrame = CGRect(x: 2, y: 2, width: 60, height: 60)
      cornerRadius = 14

      primaryCard.frame = cardFrame
      primaryImage.frame = CGRect(x: 4, y: 4, width: 52, height: 52)
      primaryImage.layer.cornerRadius = 10
      titleLabel.isHidden = true

      pointerPip.isHidden = false
      pointerPip.frame = CGRect(x: (w - 9) * 0.5, y: cardFrame.maxY - 4, width: 9, height: 9)
      pointerPip.backgroundColor = isActive ? accent : UIColor(red: 0.06, green: 0.09, blue: 0.16, alpha: 0.96)

      if item.rating > 0 {
        starBadge.isHidden = false
        starBadge.text = "★\(min(5, item.rating))"
        starBadge.frame = CGRect(x: 6, y: 41, width: 24, height: 14)
      }

      if item.count > 1 {
        countCapsule.isHidden = false
        countCapsule.text = "×\(min(99, item.count))"
        countCapsule.backgroundColor = accent
        countCapsule.textColor = UIColor(red: 0.03, green: 0.06, blue: 0.11, alpha: 1.0)
        countCapsule.frame = CGRect(x: 34, y: 41, width: 22, height: 14)
        countCapsule.layer.cornerRadius = 7
      }
    }

    primaryCard.layer.cornerRadius = cornerRadius
    if item.isInterpolated {
      primaryCard.layer.borderWidth = 0
      interpolatedDashLayer.isHidden = false
      interpolatedDashLayer.frame = bounds
      interpolatedDashLayer.path = UIBezierPath(
        roundedRect: cardFrame,
        cornerRadius: cornerRadius
      ).cgPath
      interpolatedDashLayer.strokeColor = (isActive ? accent : accent.withAlphaComponent(0.82)).cgColor

      clockBadge.isHidden = false
      clockBadge.layer.borderColor = accent.withAlphaComponent(0.75).cgColor
      clockBadge.frame = CGRect(x: cardFrame.maxX - 13, y: max(0, cardFrame.minY - 5), width: 18, height: 18)
    } else {
      interpolatedDashLayer.isHidden = true
      clockBadge.isHidden = true
      primaryCard.layer.borderWidth = isActive ? 2.2 : 1.2
      primaryCard.layer.borderColor = (isActive ? accent : UIColor.white.withAlphaComponent(0.24)).cgColor
    }

    primaryCard.layer.shadowColor = (isSelected ? accent : UIColor.black).cgColor
    primaryCard.layer.shadowOpacity = isSelected ? 0.72 : 0.46
    primaryCard.layer.shadowRadius = isSelected ? 10 : 7
    updateCalloutBubble(item: item, cardFrame: cardFrame, isSelected: isSelected, accent: accent)
    updateHighlightPulse(isHighlighted: isSelected || isHighlighted, cardFrame: cardFrame, cornerRadius: cornerRadius, accent: accent)
    transform = isSelected ? CGAffineTransform(scaleX: 1.08, y: 1.08) : .identity

    let primaryUri = item.thumbUri ?? item.stackThumbUris?.first
    PhotoThumbnailLoader.shared.load(uri: primaryUri, title: item.title, colorHex: item.colorHex) { [weak self] img in
      guard let self, self.generation == expectedGen else { return }
      self.primaryImage.image = img
    }

    if !backCardB.isHidden {
      let uriB = (item.stackThumbUris?.count ?? 0) > 1 ? item.stackThumbUris?[1] : primaryUri
      PhotoThumbnailLoader.shared.load(uri: uriB, title: item.title, colorHex: item.colorHex) { [weak self] img in
        guard let self, self.generation == expectedGen else { return }
        self.backImageB.image = img
      }
    }
    if !backCardC.isHidden {
      let uriC = (item.stackThumbUris?.count ?? 0) > 2 ? item.stackThumbUris?[2] : primaryUri
      PhotoThumbnailLoader.shared.load(uri: uriC, title: item.title, colorHex: item.colorHex) { [weak self] img in
        guard let self, self.generation == expectedGen else { return }
        self.backImageC.image = img
      }
    }
  }

  private func updateHighlightPulse(isHighlighted: Bool, cardFrame: CGRect, cornerRadius: CGFloat, accent: UIColor) {
    highlightRingLayer.removeAllAnimations()
    guard isHighlighted else {
      highlightRingLayer.isHidden = true
      return
    }
    highlightRingLayer.isHidden = false
    let ringRect = cardFrame.insetBy(dx: -5, dy: -5)
    highlightRingLayer.frame = bounds
    highlightRingLayer.path = UIBezierPath(roundedRect: ringRect, cornerRadius: cornerRadius + 4).cgPath
    highlightRingLayer.strokeColor = accent.cgColor

    let opacity = CABasicAnimation(keyPath: "opacity")
    opacity.fromValue = 0.95
    opacity.toValue = 0.20
    opacity.duration = 0.85
    opacity.autoreverses = true
    opacity.repeatCount = .infinity
    opacity.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
    opacity.isRemovedOnCompletion = false
    highlightRingLayer.add(opacity, forKey: "highlightPulse")
  }

  private func updateCalloutBubble(
    item: StageMarkerItemRecord,
    cardFrame: CGRect,
    isSelected: Bool,
    accent: UIColor
  ) {
    let timeText = item.subtitle?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let placeText = item.title.trimmingCharacters(in: .whitespacesAndNewlines)
    let supportedTier = item.tier == "near_frame" || item.tier == "mid_stack"
    guard supportedTier, isSelected, (!timeText.isEmpty || !placeText.isEmpty) else {
      calloutBubble.isHidden = true
      return
    }

    calloutBubble.isHidden = false
    calloutBubble.layer.borderColor = accent.withAlphaComponent(0.85).cgColor
    calloutTimeLabel.text = timeText
    calloutTimeLabel.textColor = item.isInterpolated
      ? UIColor(red: 0.99, green: 0.78, blue: 0.34, alpha: 1.0)
      : accent
    calloutPlaceLabel.text = placeText

    let hasTime = !timeText.isEmpty
    let hasPlace = !placeText.isEmpty
    calloutTimeLabel.isHidden = !hasTime
    calloutPlaceLabel.isHidden = !hasPlace

    let timeWidth = hasTime
      ? (timeText as NSString).size(withAttributes: [.font: calloutTimeLabel.font as Any]).width
      : 0
    let placeWidth = hasPlace
      ? (placeText as NSString).size(withAttributes: [.font: calloutPlaceLabel.font as Any]).width
      : 0
    let bubbleW = min(216.0, max(132.0, ceil(max(timeWidth, placeWidth)) + 20.0))
    let bubbleH: CGFloat = (hasTime && hasPlace) ? 34.0 : 22.0
    let bubbleX = (bounds.width - bubbleW) * 0.5
    let bubbleY = cardFrame.minY - bubbleH - 7.0

    calloutBubble.frame = CGRect(x: bubbleX, y: bubbleY, width: bubbleW, height: bubbleH)
    let innerW = bubbleW - 14.0
    if hasTime && hasPlace {
      calloutTimeLabel.frame = CGRect(x: 7, y: 3, width: innerW, height: 13)
      calloutPlaceLabel.frame = CGRect(x: 7, y: 16, width: innerW, height: 15)
    } else if hasTime {
      calloutTimeLabel.frame = CGRect(x: 7, y: 4, width: innerW, height: 14)
    } else {
      calloutPlaceLabel.frame = CGRect(x: 7, y: 3, width: innerW, height: 16)
    }
    bringSubviewToFront(calloutBubble)
  }
}
