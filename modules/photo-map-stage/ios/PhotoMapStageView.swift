import ExpoModulesCore
import Foundation
import MapKit
import QuartzCore
import UIKit

public final class PhotoMapStageView: ExpoView, MKMapViewDelegate, UIGestureRecognizerDelegate {
  let onRegionChange = EventDispatcher()
  let onUserGestureInterrupt = EventDispatcher()
  let onMarkerPress = EventDispatcher()
  let onMarkerHoverChange = EventDispatcher()
  let onHardwareKeyEvent = EventDispatcher()

  // Iron Rule #3: iOS 16.4 SDK safe POI categories ONLY (strictly NO .landmark)
  private static let allowedPOICategories: [MKPointOfInterestCategory] = [
    .airport,
    .publicTransport,
    .nationalPark,
    .park,
    .beach,
    .marina,
    .museum,
    .university
  ]

  private let mapView = MKMapView(frame: .zero)
  private var mapStyleMode: String = "muted_dark"
  private var is3DModeEnabled: Bool = false
  private var keyboardCaptureEnabled: Bool = false

  private var trackOverlays: [MKPolyline] = []
  private var lastPolylinesSignature: String = ""
  private var annotationsById: [String: PhotoStageMarkerAnnotation] = [:]
  private var pulseAnnotation: PhotoPulseAnnotation?

  private var lastCameraCommandSeq: Int?
  private var pendingCameraTarget: StageCameraTargetRecord?
  private var hasAppliedInitialFit: Bool = false
  private var cameraAnimGeneration: UInt64 = 0
  private var pendingCameraWorkItems: [DispatchWorkItem] = []

  private var programmaticMoveDeadline: CFTimeInterval = 0
  private var didEmitInterruptInCurrentGesture: Bool = false
  private var lastRegionEmitTime: CFTimeInterval = 0
  private var lastMarkerPressAt: CFTimeInterval = 0
  private var lastMarkerPressId: String = ""
  private var lastHoveredMarkerId: String?
  private var pressedKeyCodes = Set<UIKeyboardHIDUsage>()

  private lazy var passivePanRecognizer: UIPanGestureRecognizer = {
    let g = UIPanGestureRecognizer(target: self, action: #selector(handlePassiveUserGesture(_:)))
    g.cancelsTouchesInView = false
    g.delaysTouchesBegan = false
    g.delaysTouchesEnded = false
    g.allowedScrollTypesMask = .all
    g.delegate = self
    return g
  }()

  private lazy var passivePinchRecognizer: UIPinchGestureRecognizer = {
    let g = UIPinchGestureRecognizer(target: self, action: #selector(handlePassiveUserGesture(_:)))
    g.cancelsTouchesInView = false
    g.delaysTouchesBegan = false
    g.delaysTouchesEnded = false
    g.delegate = self
    return g
  }()

  private lazy var passiveRotateRecognizer: UIRotationGestureRecognizer = {
    let g = UIRotationGestureRecognizer(target: self, action: #selector(handlePassiveUserGesture(_:)))
    g.cancelsTouchesInView = false
    g.delaysTouchesBegan = false
    g.delaysTouchesEnded = false
    g.delegate = self
    return g
  }()

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    setupMapView()
  }

  private func setupMapView() {
    backgroundColor = UIColor(red: 0.03, green: 0.05, blue: 0.08, alpha: 1.0)
    mapView.frame = bounds
    mapView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    mapView.delegate = self
    mapView.overrideUserInterfaceStyle = .dark
    mapView.isPitchEnabled = true
    mapView.isRotateEnabled = true
    mapView.isZoomEnabled = true
    mapView.isScrollEnabled = true
    mapView.showsCompass = false
    mapView.showsScale = false

    mapView.register(
      PhotoMarkerAnnotationView.self,
      forAnnotationViewWithReuseIdentifier: PhotoMarkerAnnotationView.reuseIdentifier
    )
    mapView.register(
      PhotoPulseAnnotationView.self,
      forAnnotationViewWithReuseIdentifier: PhotoPulseAnnotationView.reuseIdentifier
    )

    applyMapStyleConfiguration()
    addSubview(mapView)

    mapView.addGestureRecognizer(passivePanRecognizer)
    mapView.addGestureRecognizer(passivePinchRecognizer)
    mapView.addGestureRecognizer(passiveRotateRecognizer)

    let hover = UIHoverGestureRecognizer(target: self, action: #selector(handleHover(_:)))
    mapView.addGestureRecognizer(hover)

    let focusTap = UITapGestureRecognizer(target: self, action: #selector(handleStageBackgroundTap))
    focusTap.cancelsTouchesInView = false
    focusTap.delaysTouchesBegan = false
    focusTap.delaysTouchesEnded = false
    focusTap.delegate = self
    mapView.addGestureRecognizer(focusTap)
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    mapView.frame = bounds
    if bounds.width > 2, bounds.height > 2, let pending = pendingCameraTarget {
      pendingCameraTarget = nil
      applyCameraTarget(pending, checkDeclarativeSeq: false)
    }
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      syncKeyboardResponderState()
    } else {
      pressedKeyCodes.removeAll()
    }
  }

  // MARK: - Props

  func setMapStyleMode(_ mode: String) {
    guard mode != mapStyleMode else { return }
    mapStyleMode = mode
    applyMapStyleConfiguration()
  }

  private func applyMapStyleConfiguration() {
    let poiFilter = MKPointOfInterestFilter(including: Self.allowedPOICategories)
    if mapStyleMode == "hybrid" {
      let config = MKHybridMapConfiguration(elevationStyle: .realistic)
      config.pointOfInterestFilter = poiFilter
      config.showsTraffic = false
      mapView.preferredConfiguration = config
    } else {
      let config = MKStandardMapConfiguration(elevationStyle: .realistic, emphasisStyle: .muted)
      config.pointOfInterestFilter = poiFilter
      config.showsTraffic = false
      mapView.preferredConfiguration = config
    }
    mapView.overrideUserInterfaceStyle = .dark
  }

  func setIs3DEnabled(_ enabled: Bool) {
    guard enabled != is3DModeEnabled else { return }
    is3DModeEnabled = enabled
    guard window != nil, bounds.width > 2 else { return }

    let currentCam = mapView.camera
    let targetPitch: CGFloat = (enabled && currentCam.centerCoordinateDistance < 2_500_000) ? 45.0 : 0.0
    guard abs(currentCam.pitch - targetPitch) > 1.0 else { return }

    let nextCam = MKMapCamera(
      lookingAtCenter: currentCam.centerCoordinate,
      fromDistance: currentCam.centerCoordinateDistance,
      pitch: targetPitch,
      heading: currentCam.heading
    )
    programmaticMoveDeadline = max(programmaticMoveDeadline, CACurrentMediaTime() + 0.55)
    UIView.animate(withDuration: 0.35, delay: 0, options: [.curveEaseInOut, .beginFromCurrentState, .allowUserInteraction]) {
      self.mapView.camera = nextCam
    }
  }

  func setKeyboardCaptureEnabled(_ enabled: Bool) {
    guard enabled != keyboardCaptureEnabled else { return }
    keyboardCaptureEnabled = enabled
    syncKeyboardResponderState()
  }

  func setSafeViewportInsets(_ insets: StageViewportInsetsRecord?) {
    let next = NSDirectionalEdgeInsets(
      top: CGFloat(max(0.0, insets?.top ?? 0.0)),
      leading: CGFloat(max(0.0, insets?.left ?? 0.0)),
      bottom: CGFloat(max(0.0, insets?.bottom ?? 0.0)),
      trailing: CGFloat(max(0.0, insets?.right ?? 0.0))
    )
    guard mapView.directionalLayoutMargins != next else { return }
    programmaticMoveDeadline = max(programmaticMoveDeadline, CACurrentMediaTime() + 0.30)
    mapView.directionalLayoutMargins = next
  }

  func setPolylines(_ tracks: [StageTrackPolylineRecord]) {
    let sig = tracks.map {
      "\($0.id):\($0.kind):\($0.colorHex):\($0.isPrimary):\($0.isDimmed ?? false):\($0.coords.count):\($0.coords.first?.lat ?? 0):\($0.coords.last?.lon ?? 0)"
    }.joined(separator: "|")
    guard sig != lastPolylinesSignature else { return }
    lastPolylinesSignature = sig

    if !trackOverlays.isEmpty {
      mapView.removeOverlays(trackOverlays)
    }
    let built = PhotoMapRenderers.makePolylines(from: tracks)
    trackOverlays = built
    if !built.isEmpty {
      mapView.addOverlays(built, level: .aboveRoads)
      autoFitInitialBoundsIfNeeded()
    }
  }

  func setMarkers(_ items: [StageMarkerItemRecord]) {
    var incomingIds = Set<String>()
    incomingIds.reserveCapacity(items.count)
    var toAdd: [PhotoStageMarkerAnnotation] = []

    for item in items where !item.id.isEmpty && item.lat.isFinite && item.lon.isFinite {
      incomingIds.insert(item.id)
      let nextCoord = CLLocationCoordinate2D(
        latitude: min(85.0, max(-85.0, item.lat)),
        longitude: min(180.0, max(-180.0, item.lon))
      )
      guard CLLocationCoordinate2DIsValid(nextCoord) else { continue }

      if let existing = annotationsById[item.id] {
        let prev = existing.item
        if Self.markersVisuallyEqual(prev, item) {
          continue
        }
        existing.item = item
        if abs(existing.coordinate.latitude - nextCoord.latitude) > 1e-7 ||
           abs(existing.coordinate.longitude - nextCoord.longitude) > 1e-7 {
          existing.coordinate = nextCoord
        }
        if let view = mapView.view(for: existing) as? PhotoMarkerAnnotationView {
          view.configure(with: item)
        }
      } else {
        let ann = PhotoStageMarkerAnnotation(item: item)
        annotationsById[item.id] = ann
        toAdd.append(ann)
      }
    }

    let staleIds = annotationsById.keys.filter { !incomingIds.contains($0) }
    if !staleIds.isEmpty {
      let staleAnns = staleIds.compactMap { annotationsById.removeValue(forKey: $0) }
      mapView.removeAnnotations(staleAnns)
      if let hovered = lastHoveredMarkerId, !incomingIds.contains(hovered) {
        lastHoveredMarkerId = nil
        onMarkerHoverChange(["id": NSNull(), "assetId": NSNull(), "laneId": NSNull()])
      }
    }

    if !toAdd.isEmpty {
      mapView.addAnnotations(toAdd)
      autoFitInitialBoundsIfNeeded()
    }

    promoteActiveAnnotationViewsToFront()
    DispatchQueue.main.async { [weak self] in
      self?.promoteActiveAnnotationViewsToFront()
    }
  }

  func setPulseCoord(_ pulse: StagePulseCoordRecord?) {
    guard let pulse, pulse.lat.isFinite, pulse.lon.isFinite else {
      if let existing = pulseAnnotation {
        mapView.removeAnnotation(existing)
        pulseAnnotation = nil
      }
      return
    }
    let coord = CLLocationCoordinate2D(
      latitude: min(85.0, max(-85.0, pulse.lat)),
      longitude: min(180.0, max(-180.0, pulse.lon))
    )
    guard CLLocationCoordinate2DIsValid(coord) else { return }
    let hex = pulse.colorHex ?? "#38BDF8"

    if let existing = pulseAnnotation {
      existing.colorHex = hex
      existing.coordinate = coord
      if let view = mapView.view(for: existing) as? PhotoPulseAnnotationView {
        view.configure(colorHex: hex)
      }
    } else {
      let ann = PhotoPulseAnnotation(coordinate: coord, colorHex: hex)
      pulseAnnotation = ann
      mapView.addAnnotation(ann)
    }
  }

  func setCameraCommand(_ command: StageCameraTargetRecord?) {
    guard let command else { return }
    applyCameraTarget(command, checkDeclarativeSeq: true)
  }

  private func cancelPendingCameraAnimations() {
    cameraAnimGeneration &+= 1
    for item in pendingCameraWorkItems {
      item.cancel()
    }
    pendingCameraWorkItems.removeAll()
  }

  private func scheduleCameraStep(
    after delay: TimeInterval,
    gen: UInt64,
    action: @escaping (PhotoMapStageView) -> Void
  ) {
    let work = DispatchWorkItem { [weak self] in
      guard let self, self.cameraAnimGeneration == gen else { return }
      action(self)
    }
    pendingCameraWorkItems.append(work)
    DispatchQueue.main.asyncAfter(deadline: .now() + max(0.01, delay), execute: work)
  }

  private func promoteActiveAnnotationViewsToFront() {
    var highlightedAnns: [PhotoStageMarkerAnnotation] = []
    var selectedAnns: [PhotoStageMarkerAnnotation] = []
    for ann in annotationsById.values {
      let isSelected = ann.item.isSelected ?? false
      let isHighlighted = ann.item.isHighlighted ?? false
      if isSelected {
        selectedAnns.append(ann)
      } else if isHighlighted {
        highlightedAnns.append(ann)
      }
    }
    for ann in highlightedAnns {
      if let view = mapView.view(for: ann) {
        view.layer.zPosition = 9_000
        view.superview?.bringSubviewToFront(view)
      }
    }
    for ann in selectedAnns {
      if let view = mapView.view(for: ann) {
        view.layer.zPosition = 10_000
        view.superview?.bringSubviewToFront(view)
      }
    }
  }

  func applyCameraTarget(_ target: StageCameraTargetRecord, checkDeclarativeSeq: Bool) {
    if checkDeclarativeSeq, let seq = target.seq {
      if seq == lastCameraCommandSeq {
        return
      }
      lastCameraCommandSeq = seq
    } else if let seq = target.seq {
      lastCameraCommandSeq = seq
    }

    hasAppliedInitialFit = true
    guard bounds.width > 2, bounds.height > 2 else {
      pendingCameraTarget = target
      return
    }

    let lat = min(85.0, max(-85.0, target.lat.isFinite ? target.lat : 0.0))
    let lon = min(180.0, max(-180.0, target.lon.isFinite ? target.lon : 0.0))
    let spanMeters = min(35_000_000.0, max(120.0, target.spanMeters.isFinite ? target.spanMeters : 5_000.0))
    let center = CLLocationCoordinate2D(latitude: lat, longitude: lon)
    guard CLLocationCoordinate2DIsValid(center) else { return }

    cancelPendingCameraAnimations()
    let gen = cameraAnimGeneration

    let distance = max(240.0, spanMeters * 1.82)
    let defaultPitch = (is3DModeEnabled && spanMeters < 1_800_000.0) ? 45.0 : 0.0
    let pitch = min(70.0, max(0.0, target.pitchDeg ?? defaultPitch))
    let heading = target.headingDeg ?? mapView.camera.heading
    let durationSec = max(0.0, min(4.0, (target.durationMs ?? 520.0) / 1000.0))
    let finalCamera = MKMapCamera(
      lookingAtCenter: center,
      fromDistance: distance,
      pitch: CGFloat(pitch),
      heading: CLLocationDirection(heading)
    )

    if let via = target.viaFraming {
      let viaLat = min(85.0, max(-85.0, via.lat.isFinite ? via.lat : lat))
      let viaLon = min(180.0, max(-180.0, via.lon.isFinite ? via.lon : lon))
      let viaSpan = min(35_000_000.0, max(120.0, via.spanMeters.isFinite ? via.spanMeters : spanMeters))
      let viaCenter = CLLocationCoordinate2D(latitude: viaLat, longitude: viaLon)
      let viaPitch = min(24.0, max(0.0, via.pitchDeg ?? defaultPitch))
      let frameCamera = MKMapCamera(
        lookingAtCenter: CLLocationCoordinate2DIsValid(viaCenter) ? viaCenter : center,
        fromDistance: max(240.0, viaSpan * 1.82),
        pitch: CGFloat(viaPitch),
        heading: CLLocationDirection(via.headingDeg ?? heading)
      )
      let viaDur = min(1.2, max(0.14, (via.durationMs ?? 390.0) / 1000.0))
      let holdSec = min(0.35, max(0.02, (via.holdMs ?? 80.0) / 1000.0))
      let opts: UIView.AnimationOptions = [.curveEaseInOut, .beginFromCurrentState, .allowUserInteraction]

      if viaSpan > spanMeters * 2.15 {
        let panSpan = max(spanMeters, viaSpan * 0.62)
        let panPitch = min(32.0, max(0.0, (viaPitch + pitch) * 0.5))
        let panCamera = MKMapCamera(
          lookingAtCenter: center,
          fromDistance: max(240.0, panSpan * 1.82),
          pitch: CGFloat(panPitch),
          heading: CLLocationDirection(heading)
        )
        let panDur = max(0.18, durationSec * 0.58)
        let settleDur = max(0.18, durationSec * 0.48)
        programmaticMoveDeadline = CACurrentMediaTime() + viaDur + holdSec + panDur + settleDur + 0.35
        UIView.animate(withDuration: viaDur, delay: 0, options: opts) { self.mapView.camera = frameCamera }
        scheduleCameraStep(after: viaDur + holdSec, gen: gen) { view in
          UIView.animate(withDuration: panDur, delay: 0, options: opts) { view.mapView.camera = panCamera }
        }
        scheduleCameraStep(after: viaDur + holdSec + panDur, gen: gen) { view in
          view.animateCameraStep(finalCamera, duration: settleDur, gen: gen)
        }
      } else {
        let settleDur = max(0.18, durationSec)
        programmaticMoveDeadline = CACurrentMediaTime() + viaDur + holdSec + settleDur + 0.35
        UIView.animate(withDuration: viaDur, delay: 0, options: opts) { self.mapView.camera = frameCamera }
        scheduleCameraStep(after: viaDur + holdSec, gen: gen) { view in
          view.animateCameraStep(finalCamera, duration: settleDur, gen: gen)
        }
      }
      return
    }

    let curRegion = mapView.region
    let curCam = mapView.camera
    if curRegion.center.latitude.isFinite, curRegion.center.longitude.isFinite {
      let cosLat = max(0.15, cos(curRegion.center.latitude * .pi / 180.0))
      let regionSpan = max(50.0, max(curRegion.span.latitudeDelta * 111_320.0, curRegion.span.longitudeDelta * 111_320.0 * cosLat))
      let camSpan = curCam.centerCoordinateDistance > 0 ? (curCam.centerCoordinateDistance / 1.82) : regionSpan
      let spanRatio = min(
        abs(spanMeters - camSpan) / max(1.0, camSpan),
        abs(spanMeters - regionSpan) / max(1.0, regionSpan)
      )
      if abs(lat - curCam.centerCoordinate.latitude) < 0.00008 &&
         abs(lon - curCam.centerCoordinate.longitude) < 0.00008 &&
         spanRatio < 0.04 &&
         abs(pitch - Double(curCam.pitch)) < 1.5 {
        return
      }
    }

    programmaticMoveDeadline = CACurrentMediaTime() + max(0.35, durationSec + 0.35)
    if durationSec <= 0.05 {
      mapView.setCamera(finalCamera, animated: false)
      emitRegionChange(force: true)
    } else {
      animateCameraStep(finalCamera, duration: durationSec, gen: gen)
    }
  }

  private func animateCameraStep(_ camera: MKMapCamera, duration: TimeInterval, gen: UInt64) {
    let startedAt = CACurrentMediaTime()
    UIView.animate(
      withDuration: duration,
      delay: 0,
      options: [.curveEaseInOut, .beginFromCurrentState, .allowUserInteraction]
    ) {
      self.mapView.camera = camera
    } completion: { [weak self] _ in
      guard let self, self.cameraAnimGeneration == gen else { return }
      let elapsed = CACurrentMediaTime() - startedAt
      if elapsed >= duration * 0.82 {
        self.pendingCameraWorkItems.removeAll()
        self.emitRegionChange(force: true)
      } else {
        self.scheduleCameraStep(after: max(0.02, duration - elapsed), gen: gen) { view in
          view.pendingCameraWorkItems.removeAll()
          view.emitRegionChange(force: true)
        }
      }
    }
  }

  private static func markersVisuallyEqual(_ a: StageMarkerItemRecord, _ b: StageMarkerItemRecord) -> Bool {
    return a.tier == b.tier &&
      abs(a.lat - b.lat) < 1e-7 &&
      abs(a.lon - b.lon) < 1e-7 &&
      a.title == b.title &&
      a.subtitle == b.subtitle &&
      a.count == b.count &&
      a.deviceCount == b.deviceCount &&
      a.rating == b.rating &&
      a.isInterpolated == b.isInterpolated &&
      (a.isSelected ?? false) == (b.isSelected ?? false) &&
      (a.isHighlighted ?? false) == (b.isHighlighted ?? false) &&
      a.thumbUri == b.thumbUri &&
      a.colorHex == b.colorHex &&
      (a.stackThumbUris ?? []) == (b.stackThumbUris ?? [])
  }

  private func autoFitInitialBoundsIfNeeded() {
    guard !hasAppliedInitialFit, pendingCameraTarget == nil, lastCameraCommandSeq == nil else { return }
    var rect = MKMapRect.null
    for overlay in trackOverlays {
      rect = rect.union(overlay.boundingMapRect)
    }
    for ann in annotationsById.values {
      let pt = MKMapPoint(ann.coordinate)
      let box = MKMapRect(x: pt.x - 1500, y: pt.y - 1500, width: 3000, height: 3000)
      rect = rect.union(box)
    }
    guard !rect.isNull, !rect.isEmpty else { return }
    hasAppliedInitialFit = true
    programmaticMoveDeadline = CACurrentMediaTime() + 0.40
    let pad = UIEdgeInsets(top: 56, left: 56, bottom: 56, right: 56)
    mapView.setVisibleMapRect(rect, edgePadding: pad, animated: false)
  }

  // MARK: - MKMapViewDelegate

  public func mapView(_ mapView: MKMapView, rendererFor overlay: MKOverlay) -> MKOverlayRenderer {
    return PhotoMapRenderers.makeRenderer(for: overlay)
  }

  public func mapView(_ mapView: MKMapView, viewFor annotation: MKAnnotation) -> MKAnnotationView? {
    if let pulse = annotation as? PhotoPulseAnnotation {
      let view = mapView.dequeueReusableAnnotationView(
        withIdentifier: PhotoPulseAnnotationView.reuseIdentifier,
        for: pulse
      ) as? PhotoPulseAnnotationView ?? PhotoPulseAnnotationView(
        annotation: pulse,
        reuseIdentifier: PhotoPulseAnnotationView.reuseIdentifier
      )
      view.annotation = pulse
      view.configure(colorHex: pulse.colorHex)
      return view
    }

    if let marker = annotation as? PhotoStageMarkerAnnotation {
      let view = mapView.dequeueReusableAnnotationView(
        withIdentifier: PhotoMarkerAnnotationView.reuseIdentifier,
        for: marker
      ) as? PhotoMarkerAnnotationView ?? PhotoMarkerAnnotationView(
        annotation: marker,
        reuseIdentifier: PhotoMarkerAnnotationView.reuseIdentifier
      )
      view.annotation = marker
      view.onMarkerTap = { [weak self] item in
        self?.emitMarkerPress(item)
      }
      view.configure(with: marker.item)
      return view
    }

    return nil
  }

  public func mapView(_ mapView: MKMapView, didAdd views: [MKAnnotationView]) {
    if !views.isEmpty {
      promoteActiveAnnotationViewsToFront()
    }
  }

  public func mapView(_ mapView: MKMapView, didSelect view: MKAnnotationView) {
    if let marker = view.annotation as? PhotoStageMarkerAnnotation {
      mapView.deselectAnnotation(marker, animated: false)
      emitMarkerPress(marker.item)
    }
  }

  public func mapView(_ mapView: MKMapView, regionWillChangeAnimated animated: Bool) {
    if let reason = detectActiveUserGestureReason() {
      emitGestureInterruptIfNeeded(reason: reason)
    }
  }

  public func mapViewDidChangeVisibleRegion(_ mapView: MKMapView) {
    emitRegionChange(force: false)
  }

  public func mapView(_ mapView: MKMapView, regionDidChangeAnimated animated: Bool) {
    emitRegionChange(force: true)
  }

  private func emitMarkerPress(_ item: StageMarkerItemRecord) {
    let now = CACurrentMediaTime()
    if item.id == lastMarkerPressId && (now - lastMarkerPressAt) < 0.12 {
      return
    }
    lastMarkerPressId = item.id
    lastMarkerPressAt = now
    onMarkerPress([
      "id": item.id,
      "stayNodeId": item.stayNodeId,
      "assetId": item.assetId,
      "laneId": item.laneId
    ])
  }

  private func emitRegionChange(force: Bool) {
    let now = CACurrentMediaTime()
    if !force {
      if now < programmaticMoveDeadline {
        return
      }
      if (now - lastRegionEmitTime) < 0.14 {
        return
      }
    }
    lastRegionEmitTime = now
    let region = mapView.region
    guard region.center.latitude.isFinite, region.center.longitude.isFinite else { return }
    let latDelta = max(0.0001, region.span.latitudeDelta)
    let lonDelta = max(0.0001, region.span.longitudeDelta)
    let cosLat = max(0.15, cos(region.center.latitude * .pi / 180.0))
    let spanMeters = max(50.0, max(latDelta * 111_320.0, lonDelta * 111_320.0 * cosLat))

    onRegionChange([
      "centerLat": region.center.latitude,
      "centerLon": region.center.longitude,
      "spanMeters": spanMeters,
      "latDelta": latDelta,
      "lonDelta": lonDelta
    ])
  }

  // MARK: - Gesture Anti-Self-Excitation (Iron Rule #7)

  public func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    return true
  }

  @objc private func handlePassiveUserGesture(_ recognizer: UIGestureRecognizer) {
    switch recognizer.state {
    case .began, .changed:
      let reason: String
      if recognizer === passivePinchRecognizer {
        reason = "pinch"
      } else if recognizer === passiveRotateRecognizer {
        reason = "rotate"
      } else {
        reason = "pan"
      }
      emitGestureInterruptIfNeeded(reason: reason)
    case .ended, .cancelled, .failed:
      if !isAnyPassiveGestureActive {
        didEmitInterruptInCurrentGesture = false
      }
    default:
      break
    }
  }

  private var isAnyPassiveGestureActive: Bool {
    return [passivePanRecognizer, passivePinchRecognizer, passiveRotateRecognizer].contains {
      $0.state == .began || $0.state == .changed
    }
  }

  private func detectActiveUserGestureReason() -> String? {
    if passivePinchRecognizer.state == .began || passivePinchRecognizer.state == .changed {
      return "pinch"
    }
    if passiveRotateRecognizer.state == .began || passiveRotateRecognizer.state == .changed {
      return "rotate"
    }
    if passivePanRecognizer.state == .began || passivePanRecognizer.state == .changed {
      return "pan"
    }
    if CACurrentMediaTime() < programmaticMoveDeadline {
      return nil
    }
    return Self.scanMapViewGestureReason(in: mapView)
  }

  private static func scanMapViewGestureReason(in root: UIView) -> String? {
    let candidates = [root] + root.subviews
    for view in candidates {
      for gr in view.gestureRecognizers ?? [] {
        if gr is UIHoverGestureRecognizer { continue }
        guard gr.state == .began || gr.state == .changed else { continue }
        if gr is UIPinchGestureRecognizer { return "pinch" }
        if gr is UIRotationGestureRecognizer { return "rotate" }
        if gr is UIPanGestureRecognizer { return "pan" }
      }
    }
    return nil
  }

  private func emitGestureInterruptIfNeeded(reason: String) {
    cancelPendingCameraAnimations()
    programmaticMoveDeadline = 0
    guard !didEmitInterruptInCurrentGesture else { return }
    didEmitInterruptInCurrentGesture = true
    onUserGestureInterrupt(["reason": reason])
  }

  // MARK: - Hover & Hardware Keyboard Passthrough (Iron Rule #8)

  @objc private func handleHover(_ recognizer: UIHoverGestureRecognizer) {
    switch recognizer.state {
    case .began, .changed:
      let pt = recognizer.location(in: mapView)
      let matched = findMarkerAtPoint(pt)
      let nextId = matched?.id
      guard nextId != lastHoveredMarkerId else { return }
      lastHoveredMarkerId = nextId
      if let item = matched {
        onMarkerHoverChange(["id": item.id, "assetId": item.assetId, "laneId": item.laneId])
      } else {
        onMarkerHoverChange(["id": NSNull(), "assetId": NSNull(), "laneId": NSNull()])
      }
    case .ended, .cancelled:
      if lastHoveredMarkerId != nil {
        lastHoveredMarkerId = nil
        onMarkerHoverChange(["id": NSNull(), "assetId": NSNull(), "laneId": NSNull()])
      }
    default:
      break
    }
  }

  private func findMarkerAtPoint(_ point: CGPoint) -> StageMarkerItemRecord? {
    var current = mapView.hitTest(point, with: nil)
    while let view = current, view !== mapView {
      if let markerView = view as? PhotoMarkerAnnotationView,
         let markerAnn = markerView.annotation as? PhotoStageMarkerAnnotation {
        return markerAnn.item
      }
      current = view.superview
    }
    return nil
  }

  @objc private func handleStageBackgroundTap() {
    syncKeyboardResponderState()
  }

  public override var canBecomeFirstResponder: Bool {
    return keyboardCaptureEnabled && !hasFocusedTextInput()
  }

  private func syncKeyboardResponderState() {
    if keyboardCaptureEnabled {
      if !isFirstResponder && !hasFocusedTextInput() && window != nil {
        _ = becomeFirstResponder()
      }
    } else if isFirstResponder {
      _ = resignFirstResponder()
    }
  }

  private func hasFocusedTextInput() -> Bool {
    guard let win = window else { return false }
    return Self.containsFocusedTextInput(in: win)
  }

  private static func containsFocusedTextInput(in view: UIView) -> Bool {
    if view.isFirstResponder && (view is UITextInput || view is UITextField || view is UITextView) {
      return true
    }
    for sub in view.subviews where containsFocusedTextInput(in: sub) {
      return true
    }
    return false
  }

  public override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    guard keyboardCaptureEnabled && !hasFocusedTextInput() else {
      super.pressesBegan(presses, with: event)
      return
    }
    var unhandled = Set<UIPress>()
    for press in presses {
      guard let uiKey = press.key, let keyName = Self.normalizeKey(uiKey) else {
        unhandled.insert(press)
        continue
      }
      let isRepeat = pressedKeyCodes.contains(uiKey.keyCode)
      pressedKeyCodes.insert(uiKey.keyCode)
      let flags = uiKey.modifierFlags
      let meta = flags.contains(.command)
      onHardwareKeyEvent([
        "key": keyName,
        "phase": "down",
        "shiftKey": flags.contains(.shift),
        "metaKey": meta,
        "ctrlKey": flags.contains(.control),
        "altKey": flags.contains(.alternate),
        "repeat": isRepeat
      ])
      if meta {
        unhandled.insert(press)
      }
    }
    if !unhandled.isEmpty {
      super.pressesBegan(unhandled, with: event)
    }
  }

  public override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    handlePressesRelease(presses, with: event, isCancelled: false)
  }

  public override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    handlePressesRelease(presses, with: event, isCancelled: true)
  }

  private func handlePressesRelease(_ presses: Set<UIPress>, with event: UIPressesEvent?, isCancelled: Bool) {
    guard keyboardCaptureEnabled && !hasFocusedTextInput() else {
      if isCancelled {
        super.pressesCancelled(presses, with: event)
      } else {
        super.pressesEnded(presses, with: event)
      }
      return
    }
    var unhandled = Set<UIPress>()
    for press in presses {
      guard let uiKey = press.key, let keyName = Self.normalizeKey(uiKey) else {
        unhandled.insert(press)
        continue
      }
      pressedKeyCodes.remove(uiKey.keyCode)
      let flags = uiKey.modifierFlags
      onHardwareKeyEvent([
        "key": keyName,
        "phase": "up",
        "shiftKey": flags.contains(.shift),
        "metaKey": flags.contains(.command),
        "ctrlKey": flags.contains(.control),
        "altKey": flags.contains(.alternate),
        "repeat": false
      ])
      if flags.contains(.command) {
        unhandled.insert(press)
      }
    }
    if !unhandled.isEmpty {
      if isCancelled {
        super.pressesCancelled(unhandled, with: event)
      } else {
        super.pressesEnded(unhandled, with: event)
      }
    }
  }

  private static func normalizeKey(_ uiKey: UIKey) -> String? {
    switch uiKey.keyCode {
    case .keyboardTab:
      return "tab"
    case .keyboardSpacebar:
      return " "
    case .keyboardLeftArrow:
      return "arrowleft"
    case .keyboardRightArrow:
      return "arrowright"
    case .keyboardUpArrow:
      return "arrowup"
    case .keyboardDownArrow:
      return "arrowdown"
    case .keyboardEscape:
      return "escape"
    case .keyboardReturnOrEnter, .keypadEnter:
      return "enter"
    case .keyboardDeleteOrBackspace:
      return "backspace"
    default:
      break
    }

    if uiKey.characters == "?" {
      return "?"
    }
    let raw = uiKey.charactersIgnoringModifiers.isEmpty ? uiKey.characters : uiKey.charactersIgnoringModifiers
    guard !raw.isEmpty else { return nil }
    switch raw {
    case UIKeyCommand.inputLeftArrow:
      return "arrowleft"
    case UIKeyCommand.inputRightArrow:
      return "arrowright"
    case UIKeyCommand.inputUpArrow:
      return "arrowup"
    case UIKeyCommand.inputDownArrow:
      return "arrowdown"
    case UIKeyCommand.inputEscape:
      return "escape"
    case "\t":
      return "tab"
    case " ":
      return " "
    default:
      return raw.lowercased()
    }
  }
}
