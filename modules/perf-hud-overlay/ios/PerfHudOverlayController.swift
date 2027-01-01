import UIKit

private final class PerfHudPassThroughWindow: UIWindow {
  weak var hudView: UIView?
  var passThrough: Bool = false

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    if passThrough {
      return nil
    }
    guard let hudView, !hudView.isHidden, hudView.alpha > 0.01 else {
      return nil
    }
    let converted = hudView.convert(point, from: self)
    if hudView.bounds.contains(converted) {
      return hudView.hitTest(converted, with: event) ?? hudView
    }
    return nil
  }
}

private final class PerfHudRootViewController: UIViewController {
  override var prefersStatusBarHidden: Bool { false }
  override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
}

final class PerfHudOverlayController {
  static let shared = PerfHudOverlayController()

  private let sampler = PerfHudMetricsSampler()
  private let alertTracker = PerfHudAlertTracker()
  private var overlayWindow: PerfHudPassThroughWindow?
  private var hudView: PerfHudOverlayView?
  private var sampleTimer: Timer?
  private var config = PerfHudConfig()
  private var running = false
  private var customYRatio: CGFloat = 0.08
  private var customEdge: String = "left"

  private let posDefaultsKey = "andy_perf_hud_pos_v1"
  var onConfigChanged: (([String: Any]) -> Void)?
  var onPerfAnomaly: (([String: Any]) -> Void)?

  private init() {
    if let dict = UserDefaults.standard.dictionary(forKey: posDefaultsKey) {
      if let ratio = dict["yRatio"] as? CGFloat {
        customYRatio = min(1, max(0, ratio))
      } else if let ratio = dict["yRatio"] as? Double {
        customYRatio = CGFloat(min(1, max(0, ratio)))
      }
      if let edge = dict["edge"] as? String, edge == "left" || edge == "right" {
        customEdge = edge
      }
    }

    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleDidBecomeActive),
      name: UIApplication.didBecomeActiveNotification,
      object: nil
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleWillResignActive),
      name: UIApplication.willResignActiveNotification,
      object: nil
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleOrientationChanged),
      name: UIDevice.orientationDidChangeNotification,
      object: nil
    )
  }

  func configure(dict: [String: Any]) {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      let prevInterval = self.config.intervalMs
      self.config = PerfHudConfig.from(dict: dict, fallback: self.config)
      self.overlayWindow?.passThrough = self.config.passThrough
      if self.running {
        self.applyLayoutFrame(animated: true)
        self.tickSampleAndRender()
        if prevInterval != self.config.intervalMs {
          self.restartTimer()
        }
      }
    }
  }

  func start(dict: [String: Any]?) {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      if let dict {
        self.config = PerfHudConfig.from(dict: dict, fallback: self.config)
      }
      self.running = true
      self.ensureWindow()
      self.overlayWindow?.passThrough = self.config.passThrough
      self.overlayWindow?.isHidden = false
      let maxHz = self.overlayWindow?.windowScene?.screen.maximumFramesPerSecond
      self.sampler.startDisplayLink(maxRefreshRateHz: maxHz)
      self.applyLayoutFrame(animated: false)
      self.tickSampleAndRender()
      self.restartTimer()
    }
  }

  func stop() {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.running = false
      self.sampleTimer?.invalidate()
      self.sampleTimer = nil
      self.sampler.stopDisplayLink()
      self.alertTracker.reset()
      self.overlayWindow?.isHidden = true
      self.overlayWindow?.hudView = nil
      self.hudView?.removeFromSuperview()
      self.hudView = nil
      self.overlayWindow = nil
    }
  }

  func isRunning() -> Bool {
    running
  }

  func getSnapshot() -> [String: Any] {
    sampler.latestSampleSnapshot().toDict(running: running)
  }

  func setContextLabel(_ label: String?) {
    sampler.setContextLabel(label)
  }

  private func ensureWindow() {
    guard let scene = activeWindowScene() else { return }
    if let existing = overlayWindow, existing.windowScene === scene, hudView != nil {
      return
    }
    overlayWindow?.isHidden = true

    let window = PerfHudPassThroughWindow(windowScene: scene)
    window.windowLevel = UIWindow.Level(rawValue: UIWindow.Level.statusBar.rawValue + 50)
    window.backgroundColor = .clear
    window.rootViewController = PerfHudRootViewController()
    window.rootViewController?.view.backgroundColor = .clear

    let view = PerfHudOverlayView()
    view.onTapToggleCard = { [weak self] in
      guard let self else { return }
      if self.config.layout == "strip" { return }
      let nextLayout = self.config.layout == "card" ? "pill" : "card"
      self.config.layout = nextLayout
      self.applyLayoutFrame(animated: true)
      self.tickSampleAndRender()
      self.onConfigChanged?(["layout": nextLayout])
    }
    view.onDoubleTapCycleLayout = { [weak self] in
      guard let self else { return }
      let order = ["pill", "strip", "card"]
      let idx = order.firstIndex(of: self.config.layout) ?? 0
      let nextLayout = order[(idx + 1) % order.count]
      self.config.layout = nextLayout
      self.applyLayoutFrame(animated: true)
      self.tickSampleAndRender()
      self.onConfigChanged?(["layout": nextLayout])
    }

    let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
    view.addGestureRecognizer(pan)

    window.rootViewController?.view.addSubview(view)
    window.hudView = view
    window.passThrough = config.passThrough
    window.isHidden = false

    self.overlayWindow = window
    self.hudView = view
  }

  private func activeWindowScene() -> UIWindowScene? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    if let fg = scenes.first(where: { $0.activationState == .foregroundActive }) {
      return fg
    }
    return scenes.first(where: { $0.activationState == .foregroundInactive }) ?? scenes.first
  }

  private func restartTimer() {
    sampleTimer?.invalidate()
    let interval = Double(config.intervalMs) / 1000.0
    let timer = Timer(timeInterval: interval, repeats: true) { [weak self] _ in
      self?.tickSampleAndRender()
    }
    RunLoop.main.add(timer, forMode: .common)
    sampleTimer = timer
  }

  private func tickSampleAndRender() {
    guard running else { return }
    if overlayWindow == nil {
      ensureWindow()
      applyLayoutFrame(animated: false)
    }
    guard let hudView else { return }
    let prevCollapsed = hudView.isCollapsedToDot
    let prevAlertCount = hudView.activeAlertCount
    let data = sampler.collectSample()
    let eval = alertTracker.evaluate(
      metrics: config.metrics,
      sample: data.sample,
      highlightEnabled: config.autoWarnHighlight
    )
    for anomaly in eval.anomalies {
      onPerfAnomaly?(anomaly)
    }
    hudView.apply(
      config: config,
      sample: data.sample,
      histories: data.histories,
      effectiveSeverities: eval.effectiveSeverities
    )
    let stateChanged = prevCollapsed != hudView.isCollapsedToDot || prevAlertCount != hudView.activeAlertCount
    if config.layout != "strip" || stateChanged {
      applyLayoutFrame(animated: stateChanged)
    }
  }

  private func applyLayoutFrame(animated: Bool) {
    guard let window = overlayWindow, let hudView else { return }
    let bounds = window.bounds
    let insets = window.safeAreaInsets
    let edgeMargin: CGFloat = 10

    let targetFrame: CGRect
    if hudView.isCollapsedToDot {
      let dotSize: CGFloat = 22
      let minY = insets.top + 8
      let maxY = max(minY, bounds.height - insets.bottom - dotSize - 8)
      let y = minY + (maxY - minY) * customYRatio
      let x: CGFloat = customEdge == "right"
        ? max(insets.left + edgeMargin, bounds.width - insets.right - edgeMargin - dotSize)
        : insets.left + edgeMargin
      targetFrame = CGRect(x: x, y: y, width: dotSize, height: dotSize)
    } else if config.layout == "strip" {
      let extraH: CGFloat = hudView.activeAlertCount > 0 ? 15 : 0
      let height: CGFloat = {
        switch config.size {
        case "sm": return 24 + extraH
        case "lg": return 32 + extraH
        default: return 28 + extraH
        }
      }()
      let y: CGFloat = config.stripPosition == "bottom"
        ? max(insets.top + 4, bounds.height - insets.bottom - height - 4)
        : max(4, insets.top + 2)
      targetFrame = CGRect(
        x: max(edgeMargin, insets.left + 8),
        y: y,
        width: max(180, bounds.width - max(edgeMargin, insets.left + 8) - max(edgeMargin, insets.right + 8)),
        height: height
      )
    } else {
      let visibleCount = config.onlyShowOnAlert ? max(1, hudView.activeAlertCount) : config.metrics.count
      let hasAlerts = hudView.activeAlertCount > 0
      let extraH: CGFloat = hasAlerts ? 16 : 0
      let maxWidth = max(140, bounds.width - insets.left - insets.right - edgeMargin * 2)
      let isCard = config.layout == "card" && !config.onlyShowOnAlert
      let desiredWidth: CGFloat = {
        if isCard {
          return min(maxWidth, config.size == "lg" ? 316 : (config.size == "sm" ? 250 : 284))
        }
        let perItem: CGFloat = config.showLabels ? (hasAlerts ? 66 : 60) : (hasAlerts ? 48 : 42)
        let estimated = CGFloat(visibleCount) * perItem + 24
        return min(maxWidth, max(84, estimated))
      }()
      let height: CGFloat = {
        if isCard {
          return (config.size == "lg" ? 58 : (config.size == "sm" ? 48 : 52)) + extraH
        }
        return (config.size == "lg" ? 34 : (config.size == "sm" ? 26 : 30)) + extraH
      }()
      let minY = insets.top + 8
      let maxY = max(minY, bounds.height - insets.bottom - height - 8)
      let y = minY + (maxY - minY) * customYRatio
      let x: CGFloat = customEdge == "right"
        ? max(insets.left + edgeMargin, bounds.width - insets.right - edgeMargin - desiredWidth)
        : insets.left + edgeMargin
      targetFrame = CGRect(x: x, y: y, width: desiredWidth, height: height)
    }

    let apply = {
      hudView.frame = targetFrame
    }
    if animated {
      UIView.animate(withDuration: 0.22, delay: 0, options: [.curveEaseOut, .beginFromCurrentState], animations: apply)
    } else {
      apply()
    }
  }

  @objc private func handlePan(_ gesture: UIPanGestureRecognizer) {
    guard !config.passThrough, config.layout != "strip", let window = overlayWindow, let hudView else {
      return
    }
    let bounds = window.bounds
    let insets = window.safeAreaInsets
    let edgeMargin: CGFloat = 10
    let translation = gesture.translation(in: window)
    gesture.setTranslation(.zero, in: window)

    var center = hudView.center
    center.x += translation.x
    center.y += translation.y

    let halfW = hudView.bounds.width / 2
    let halfH = hudView.bounds.height / 2
    let minX = insets.left + edgeMargin + halfW
    let maxX = max(minX, bounds.width - insets.right - edgeMargin - halfW)
    let minY = insets.top + 8 + halfH
    let maxY = max(minY, bounds.height - insets.bottom - 8 - halfH)

    center.x = min(maxX, max(minX, center.x))
    center.y = min(maxY, max(minY, center.y))
    hudView.center = center

    if gesture.state == .ended || gesture.state == .cancelled {
      customEdge = center.x >= bounds.width / 2 ? "right" : "left"
      let spanY = max(1, maxY - minY)
      customYRatio = min(1, max(0, (center.y - minY) / spanY))
      UserDefaults.standard.set(
        ["edge": customEdge, "yRatio": Double(customYRatio)],
        forKey: posDefaultsKey
      )
      applyLayoutFrame(animated: true)
    }
  }

  @objc private func handleDidBecomeActive() {
    guard running else { return }
    ensureWindow()
    let maxHz = overlayWindow?.windowScene?.screen.maximumFramesPerSecond
    sampler.startDisplayLink(maxRefreshRateHz: maxHz)
    restartTimer()
    tickSampleAndRender()
  }

  @objc private func handleWillResignActive() {
    guard running else { return }
    sampleTimer?.invalidate()
    sampleTimer = nil
    sampler.stopDisplayLink()
  }

  @objc private func handleOrientationChanged() {
    guard running else { return }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { [weak self] in
      self?.applyLayoutFrame(animated: true)
    }
  }
}
