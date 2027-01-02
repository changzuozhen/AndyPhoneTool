import Foundation
import MapKit
import ObjectiveC
import QuartzCore
import UIKit

enum PhotoStageColor {
  static func parse(_ hex: String?, fallback: UIColor = UIColor(red: 0.22, green: 0.74, blue: 0.97, alpha: 1.0)) -> UIColor {
    guard let raw = hex?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
      return fallback
    }
    let clean = raw.hasPrefix("#") ? String(raw.dropFirst()) : raw
    var value: UInt64 = 0
    guard Scanner(string: clean).scanHexInt64(&value) else {
      return fallback
    }
    switch clean.count {
    case 3:
      let r = CGFloat((value >> 8) & 0xF) / 15.0
      let g = CGFloat((value >> 4) & 0xF) / 15.0
      let b = CGFloat(value & 0xF) / 15.0
      return UIColor(red: r, green: g, blue: b, alpha: 1.0)
    case 6:
      let r = CGFloat((value >> 16) & 0xFF) / 255.0
      let g = CGFloat((value >> 8) & 0xFF) / 255.0
      let b = CGFloat(value & 0xFF) / 255.0
      return UIColor(red: r, green: g, blue: b, alpha: 1.0)
    case 8:
      let r = CGFloat((value >> 24) & 0xFF) / 255.0
      let g = CGFloat((value >> 16) & 0xFF) / 255.0
      let b = CGFloat((value >> 8) & 0xFF) / 255.0
      let a = CGFloat(value & 0xFF) / 255.0
      return UIColor(red: r, green: g, blue: b, alpha: a)
    default:
      return fallback
    }
  }
}

enum PhotoOverlayTrackKind {
  case ground
  case flightArc
}

final class PhotoPolylineStyleBox: NSObject {
  let trackId: String
  let laneId: String
  let kind: PhotoOverlayTrackKind
  let color: UIColor
  let isPrimary: Bool
  let isDimmed: Bool
  let isBackdropHalo: Bool

  init(
    trackId: String,
    laneId: String,
    kind: PhotoOverlayTrackKind,
    color: UIColor,
    isPrimary: Bool,
    isDimmed: Bool,
    isBackdropHalo: Bool
  ) {
    self.trackId = trackId
    self.laneId = laneId
    self.kind = kind
    self.color = color
    self.isPrimary = isPrimary
    self.isDimmed = isDimmed
    self.isBackdropHalo = isBackdropHalo
    super.init()
  }
}

private var photoPolylineStyleAssocKey: UInt8 = 0

extension MKPolyline {
  var photoPolylineStyle: PhotoPolylineStyleBox? {
    get {
      return objc_getAssociatedObject(self, &photoPolylineStyleAssocKey) as? PhotoPolylineStyleBox
    }
    set {
      objc_setAssociatedObject(self, &photoPolylineStyleAssocKey, newValue, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    }
  }
}

enum PhotoMapRenderers {
  static func makePolylines(from tracks: [StageTrackPolylineRecord]) -> [MKPolyline] {
    let ordered = tracks.sorted { lhs, rhs in
      let lScore = (lhs.isPrimary ? 2 : 0) + ((lhs.isDimmed ?? false) ? 0 : 1)
      let rScore = (rhs.isPrimary ? 2 : 0) + ((rhs.isDimmed ?? false) ? 0 : 1)
      return lScore < rScore
    }

    var overlays: [MKPolyline] = []
    overlays.reserveCapacity(ordered.count * 2)

    for track in ordered {
      var coords: [CLLocationCoordinate2D] = track.coords.compactMap { pt in
        guard pt.lat.isFinite, pt.lon.isFinite else { return nil }
        let c = CLLocationCoordinate2D(
          latitude: min(85.0, max(-85.0, pt.lat)),
          longitude: min(180.0, max(-180.0, pt.lon))
        )
        return CLLocationCoordinate2DIsValid(c) ? c : nil
      }
      guard coords.count >= 2 else { continue }

      let color = PhotoStageColor.parse(track.colorHex)
      let isDimmed = track.isDimmed ?? false
      let kind: PhotoOverlayTrackKind = (track.kind == "flight_arc") ? .flightArc : .ground

      if kind == .flightArc {
        let arc = MKGeodesicPolyline(coordinates: &coords, count: coords.count)
        arc.photoPolylineStyle = PhotoPolylineStyleBox(
          trackId: track.id,
          laneId: track.laneId,
          kind: .flightArc,
          color: color,
          isPrimary: track.isPrimary,
          isDimmed: isDimmed,
          isBackdropHalo: false
        )
        overlays.append(arc)
      } else {
        if track.isPrimary || !isDimmed {
          let halo = MKPolyline(coordinates: &coords, count: coords.count)
          halo.photoPolylineStyle = PhotoPolylineStyleBox(
            trackId: track.id,
            laneId: track.laneId,
            kind: .ground,
            color: color,
            isPrimary: track.isPrimary,
            isDimmed: isDimmed,
            isBackdropHalo: true
          )
          overlays.append(halo)
        }

        let line = MKPolyline(coordinates: &coords, count: coords.count)
        line.photoPolylineStyle = PhotoPolylineStyleBox(
          trackId: track.id,
          laneId: track.laneId,
          kind: .ground,
          color: color,
          isPrimary: track.isPrimary,
          isDimmed: isDimmed,
          isBackdropHalo: false
        )
        overlays.append(line)
      }
    }

    return overlays
  }

  static func makeRenderer(for overlay: MKOverlay) -> MKOverlayRenderer {
    if let polyline = overlay as? MKPolyline, let style = polyline.photoPolylineStyle {
      let renderer = MKPolylineRenderer(polyline: polyline)
      renderer.lineCap = .round
      renderer.lineJoin = .round

      if style.isBackdropHalo {
        let haloAlpha: CGFloat = style.isDimmed ? 0.20 : (style.isPrimary ? 0.72 : 0.45)
        renderer.strokeColor = UIColor(red: 0.02, green: 0.04, blue: 0.08, alpha: haloAlpha)
        renderer.lineWidth = style.isPrimary ? 7.6 : 5.0
        return renderer
      }

      switch style.kind {
      case .flightArc:
        let alpha: CGFloat = style.isDimmed ? 0.24 : (style.isPrimary ? 0.92 : 0.58)
        renderer.strokeColor = style.color.withAlphaComponent(alpha)
        renderer.lineWidth = style.isPrimary ? 3.0 : 2.1
        renderer.lineDashPattern = [8, 6]
        renderer.lineCap = .butt
      case .ground:
        let alpha: CGFloat = style.isDimmed ? 0.24 : (style.isPrimary ? 0.96 : 0.58)
        renderer.strokeColor = style.color.withAlphaComponent(alpha)
        renderer.lineWidth = style.isPrimary ? 4.5 : 2.6
      }
      return renderer
    }

    if let circle = overlay as? MKCircle {
      let renderer = MKCircleRenderer(circle: circle)
      renderer.strokeColor = UIColor.systemCyan.withAlphaComponent(0.8)
      renderer.fillColor = UIColor.systemCyan.withAlphaComponent(0.18)
      renderer.lineWidth = 2.0
      return renderer
    }

    return MKOverlayRenderer(overlay: overlay)
  }
}

final class PhotoPulseAnnotation: NSObject, MKAnnotation {
  @objc dynamic var coordinate: CLLocationCoordinate2D
  var colorHex: String

  init(coordinate: CLLocationCoordinate2D, colorHex: String) {
    self.coordinate = coordinate
    self.colorHex = colorHex
    super.init()
  }
}

final class PhotoPulseAnnotationView: MKAnnotationView {
  static let reuseIdentifier = "PhotoPulseAnnotationView"

  private let outerRingA = CAShapeLayer()
  private let outerRingB = CAShapeLayer()
  private let coreDot = UIView()
  private var accentColor: UIColor = PhotoStageColor.parse("#38BDF8")

  override init(annotation: MKAnnotation?, reuseIdentifier: String?) {
    super.init(annotation: annotation, reuseIdentifier: reuseIdentifier)
    setupLayers()
  }

  required init?(coder aDecoder: NSCoder) {
    super.init(coder: aDecoder)
    setupLayers()
  }

  private func setupLayers() {
    let size: CGFloat = 56
    frame = CGRect(x: 0, y: 0, width: size, height: size)
    centerOffset = .zero
    backgroundColor = .clear
    isUserInteractionEnabled = false
    canShowCallout = false
    collisionMode = .none
    displayPriority = .required
    zPriority = .max

    let ringPath = UIBezierPath(ovalIn: CGRect(x: 4, y: 4, width: size - 8, height: size - 8)).cgPath
    for ring in [outerRingA, outerRingB] {
      ring.frame = bounds
      ring.path = ringPath
      ring.fillColor = UIColor.clear.cgColor
      ring.lineWidth = 2.2
      layer.addSublayer(ring)
    }

    let dotSize: CGFloat = 12
    coreDot.frame = CGRect(x: (size - dotSize) * 0.5, y: (size - dotSize) * 0.5, width: dotSize, height: dotSize)
    coreDot.layer.cornerRadius = dotSize * 0.5
    coreDot.layer.borderWidth = 2.0
    coreDot.layer.borderColor = UIColor.white.withAlphaComponent(0.95).cgColor
    coreDot.layer.shadowOpacity = 0.65
    coreDot.layer.shadowRadius = 6
    coreDot.layer.shadowOffset = .zero
    addSubview(coreDot)

    applyColor(accentColor)
    restartPulseAnimations()
  }

  func configure(colorHex: String?) {
    let parsed = PhotoStageColor.parse(colorHex)
    accentColor = parsed
    applyColor(parsed)
    if outerRingA.animation(forKey: "pulse") == nil {
      restartPulseAnimations()
    }
  }

  private func applyColor(_ color: UIColor) {
    outerRingA.strokeColor = color.cgColor
    outerRingA.fillColor = color.withAlphaComponent(0.16).cgColor
    outerRingB.strokeColor = color.cgColor
    outerRingB.fillColor = color.withAlphaComponent(0.10).cgColor
    coreDot.backgroundColor = color
    coreDot.layer.shadowColor = color.cgColor
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      restartPulseAnimations()
    } else {
      outerRingA.removeAllAnimations()
      outerRingB.removeAllAnimations()
    }
  }

  override func prepareForReuse() {
    super.prepareForReuse()
    restartPulseAnimations()
  }

  private func restartPulseAnimations() {
    let duration: CFTimeInterval = 1.8
    let now = CACurrentMediaTime()
    for (idx, ring) in [outerRingA, outerRingB].enumerated() {
      ring.removeAnimation(forKey: "pulse")
      let scale = CABasicAnimation(keyPath: "transform.scale")
      scale.fromValue = 0.24
      scale.toValue = 1.05

      let opacity = CABasicAnimation(keyPath: "opacity")
      opacity.fromValue = 0.90
      opacity.toValue = 0.0

      let group = CAAnimationGroup()
      group.animations = [scale, opacity]
      group.duration = duration
      group.beginTime = now + Double(idx) * (duration * 0.5)
      group.repeatCount = .infinity
      group.timingFunction = CAMediaTimingFunction(name: .easeOut)
      group.isRemovedOnCompletion = false
      ring.add(group, forKey: "pulse")
    }
  }
}
