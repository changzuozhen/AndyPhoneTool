import AVFoundation
import AVKit
import UIKit
import os

enum NetSpeedPiPError: LocalizedError {
  case unsupported
  case noWindow
  case notPossible
  case startFailed

  var errorDescription: String? {
    switch self {
    case .unsupported:
      return "当前设备不支持画中画"
    case .noWindow:
      return "无法获取应用窗口"
    case .notPossible:
      return "画中画暂不可用，请稍后重试"
    case .startFailed:
      return "启动画中画失败"
    }
  }
}

final class NetSpeedPiPSession: NSObject {
  static let shared = NetSpeedPiPSession()

  private let logger = Logger(
    subsystem: Bundle.main.bundleIdentifier ?? "AndyPhoneTool",
    category: "NetSpeedPiP"
  )
  private let monitor = NetSpeedMonitor()
  private let renderer = SpeedFrameRenderer()

  private var displayView: SpeedPiPView?
  private var pipController: AVPictureInPictureController?
  private var pipPossibleObservation: NSKeyValueObservation?
  private var startTimeoutWorkItem: DispatchWorkItem?
  private var startCompletion: ((Result<Void, Error>) -> Void)?
  private var pollTimer: Timer?
  private var heartbeatTimer: Timer?

  private var lastSampleBuffer: CMSampleBuffer?
  private var frameIndex: Int64 = 0
  private var lastFrameAt = Date.distantPast
  private var lastRenderedSample = SpeedSample(
    downloadBps: 0,
    uploadBps: 0,
    linkType: "unknown",
    interfaceName: "",
    sessionRxBytes: 0,
    sessionTxBytes: 0,
    peakDownloadBps: 0,
    peakUploadBps: 0
  )
  private var idleStreak = 0

  private(set) var isActive = false
  private var isStarting = false

  private override init() {
    super.init()
  }

  func start(completion: @escaping (Result<Void, Error>) -> Void) {
    guard AVPictureInPictureController.isPictureInPictureSupported() else {
      completion(.failure(NetSpeedPiPError.unsupported))
      return
    }

    if isActive {
      completion(.success(()))
      return
    }

    guard !isStarting else {
      completion(.failure(NetSpeedPiPError.startFailed))
      return
    }

    isStarting = true
    startCompletion = completion

    let config = OverlayConfigStore.shared.getConfig()

    do {
      try configureAudioSession(mixAudio: config.mixAudio)
      try setupDisplayView(style: config.style)
      try setupPiPController()
      enqueueFrame(sample: monitor.lastSample, config: config)
      observePiPAvailability()
      scheduleStartTimeout()
    } catch {
      finishStart(.failure(error), cleanupOnFailure: true)
    }
  }

  func stop() {
    if isStarting {
      finishStart(.failure(NetSpeedPiPError.startFailed), cleanupOnFailure: true)
    }

    pollTimer?.invalidate()
    heartbeatTimer?.invalidate()
    pollTimer = nil
    heartbeatTimer = nil

    pipController?.stopPictureInPicture()
    cleanupSession(resetActive: true)

    try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
  }

  func getLastSpeed() -> [String: Any] {
    monitor.lastSample.toDict()
  }

  func sampleNow() -> [String: Any] {
    if isActive {
      return monitor.lastSample.toDict()
    }
    return monitor.sample().toDict()
  }

  func getConfig() -> [String: Any] {
    OverlayConfigStore.shared.getConfig().toDict()
  }

  func updateConfig(patch: [String: Any]) -> [String: Any] {
    let previous = OverlayConfigStore.shared.getConfig()
    let updated = OverlayConfigStore.shared.updateConfig(patch: patch)

    if isActive {
      if previous.mixAudio != updated.mixAudio {
        try? configureAudioSession(mixAudio: updated.mixAudio)
      }
      if previous.style != updated.style, let view = displayView {
        view.bounds = CGRect(origin: .zero, size: SpeedFrameRenderer.frameSize(for: updated.style))
        flushDisplayLayer(view.sampleBufferDisplayLayer)
        pipController?.invalidatePlaybackState()
      }
      if previous.intervalMs != updated.intervalMs {
        restartTimers(intervalSeconds: Double(updated.intervalMs) / 1000.0)
      }
      enqueueFrame(sample: monitor.lastSample, config: updated)
    }

    return updated.toDict()
  }

  func resetSessionStats() {
    monitor.resetSession()
    if isActive {
      let config = OverlayConfigStore.shared.getConfig()
      enqueueFrame(sample: monitor.lastSample, config: config)
    }
  }

  private func configureAudioSession(mixAudio: Bool) throws {
    let session = AVAudioSession.sharedInstance()
    let options: AVAudioSession.CategoryOptions = mixAudio ? [.mixWithOthers] : []
    try session.setCategory(.playback, mode: .moviePlayback, options: options)
    try session.setActive(true)
  }

  private func setupDisplayView(style: String) throws {
    guard let window = Self.keyWindow() else {
      throw NetSpeedPiPError.noWindow
    }

    let size = SpeedFrameRenderer.frameSize(for: style)
    let view = SpeedPiPView(frame: CGRect(origin: .zero, size: size))
    view.isUserInteractionEnabled = false
    window.insertSubview(view, at: 0)
    view.layoutIfNeeded()
    displayView = view
  }

  private func setupPiPController() throws {
    guard let displayLayer = displayView?.sampleBufferDisplayLayer else {
      throw NetSpeedPiPError.noWindow
    }

    let contentSource = AVPictureInPictureController.ContentSource(
      sampleBufferDisplayLayer: displayLayer,
      playbackDelegate: self
    )

    let controller = AVPictureInPictureController(contentSource: contentSource)
    controller.delegate = self
    controller.canStartPictureInPictureAutomaticallyFromInline = true
    controller.requiresLinearPlayback = true
    pipController = controller
  }

  private func observePiPAvailability() {
    guard let controller = pipController else {
      finishStart(.failure(NetSpeedPiPError.startFailed), cleanupOnFailure: true)
      return
    }

    pipPossibleObservation = controller.observe(
      \.isPictureInPicturePossible,
      options: [.initial, .new]
    ) { [weak self] controller, change in
      guard change.newValue == true else {
        return
      }

      DispatchQueue.main.async {
        guard let self, self.isStarting else {
          return
        }
        self.pipPossibleObservation = nil
        controller.startPictureInPicture()
      }
    }
  }

  private func scheduleStartTimeout() {
    startTimeoutWorkItem?.cancel()
    let workItem = DispatchWorkItem { [weak self] in
      guard let self, self.isStarting else {
        return
      }
      self.finishStart(.failure(NetSpeedPiPError.notPossible), cleanupOnFailure: true)
    }
    startTimeoutWorkItem = workItem
    DispatchQueue.main.asyncAfter(deadline: .now() + 3.0, execute: workItem)
  }

  private func finishStart(_ result: Result<Void, Error>, cleanupOnFailure: Bool) {
    guard isStarting else {
      return
    }

    isStarting = false
    pipPossibleObservation = nil
    startTimeoutWorkItem?.cancel()
    startTimeoutWorkItem = nil

    let completion = startCompletion
    startCompletion = nil

    if cleanupOnFailure {
      cleanupSession(resetActive: true)
      try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
    }

    completion?(result)
  }

  private func restartTimers(intervalSeconds: TimeInterval) {
    pollTimer?.invalidate()
    heartbeatTimer?.invalidate()

    let poll = Timer(timeInterval: max(0.5, intervalSeconds), repeats: true) { [weak self] _ in
      self?.pollSpeed()
    }
    let heartbeat = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in
      self?.heartbeat()
    }

    RunLoop.main.add(poll, forMode: .common)
    RunLoop.main.add(heartbeat, forMode: .common)

    pollTimer = poll
    heartbeatTimer = heartbeat
  }

  private func pollSpeed() {
    let config = OverlayConfigStore.shared.getConfig()
    let sample = monitor.sample()
    if sample.downloadBps < 1024 && sample.uploadBps < 1024 {
      idleStreak += 1
    } else {
      idleStreak = 0
    }
    enqueueFrame(sample: sample, config: config)
  }

  private func heartbeat() {
    guard Date().timeIntervalSince(lastFrameAt) >= 0.45, lastSampleBuffer != nil else {
      return
    }
    let config = OverlayConfigStore.shared.getConfig()
    enqueueFrame(sample: lastRenderedSample, config: config)
  }

  private func enqueueFrame(sample: SpeedSample, config: OverlayConfigData) {
    guard let sampleBuffer = renderer.makeSampleBuffer(
      sample: sample,
      history: monitor.recentHistory(),
      config: config,
      isIdle: idleStreak >= 4,
      frameIndex: frameIndex
    ) else {
      return
    }

    frameIndex += 1
    lastRenderedSample = sample
    lastSampleBuffer = sampleBuffer
    enqueue(sampleBuffer: sampleBuffer)
  }

  private func enqueue(sampleBuffer: CMSampleBuffer) {
    guard let displayLayer = displayView?.sampleBufferDisplayLayer else {
      return
    }

    if #available(iOS 17.0, *) {
      let videoRenderer = displayLayer.sampleBufferRenderer
      if videoRenderer.requiresFlushToResumeDecoding {
        videoRenderer.flush()
      }
      guard videoRenderer.isReadyForMoreMediaData else {
        return
      }
      videoRenderer.enqueue(sampleBuffer)
    } else {
      if displayLayer.requiresFlushToResumeDecoding {
        displayLayer.flush()
      }
      guard displayLayer.isReadyForMoreMediaData else {
        return
      }
      displayLayer.enqueue(sampleBuffer)
    }

    lastFrameAt = Date()
  }

  private func flushDisplayLayer(_ displayLayer: AVSampleBufferDisplayLayer) {
    if #available(iOS 17.0, *) {
      displayLayer.sampleBufferRenderer.flush()
    } else {
      displayLayer.flush()
    }
  }

  private func cleanupSession(resetActive: Bool) {
    pipPossibleObservation = nil
    startTimeoutWorkItem?.cancel()
    startTimeoutWorkItem = nil
    displayView?.sampleBufferDisplayLayer.flushAndRemoveImage()
    displayView?.removeFromSuperview()
    displayView = nil
    pipController = nil
    lastSampleBuffer = nil
    frameIndex = 0
    lastFrameAt = .distantPast
    idleStreak = 0

    if resetActive {
      isActive = false
    }
  }

  private static func keyWindow() -> UIWindow? {
    let foregroundScenes = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .filter { $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive }

    if let activeKey = foregroundScenes
      .filter({ $0.activationState == .foregroundActive })
      .flatMap(\.windows)
      .first(where: \.isKeyWindow) {
      return activeKey
    }

    if let anyForegroundKey = foregroundScenes
      .flatMap(\.windows)
      .first(where: \.isKeyWindow) {
      return anyForegroundKey
    }

    return foregroundScenes
      .flatMap(\.windows)
      .first(where: { !$0.isHidden && $0.windowLevel == .normal })
  }
}

extension NetSpeedPiPSession: AVPictureInPictureSampleBufferPlaybackDelegate {
  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    setPlaying playing: Bool
  ) {}

  func pictureInPictureControllerTimeRangeForPlayback(
    _ pictureInPictureController: AVPictureInPictureController
  ) -> CMTimeRange {
    CMTimeRange(start: .zero, duration: .positiveInfinity)
  }

  func pictureInPictureControllerIsPlaybackPaused(
    _ pictureInPictureController: AVPictureInPictureController
  ) -> Bool {
    false
  }

  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    didTransitionToRenderSize newRenderSize: CMVideoDimensions
  ) {
    let style = OverlayConfigStore.shared.getConfig().style
    logger.info("PiP render size changed: \(newRenderSize.width)x\(newRenderSize.height) (style=\(style, privacy: .public))")
  }

  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    skipByInterval skipInterval: CMTime
  ) async {}
}

extension NetSpeedPiPSession: AVPictureInPictureControllerDelegate {
  func pictureInPictureControllerDidStartPictureInPicture(
    _ pictureInPictureController: AVPictureInPictureController
  ) {
    isActive = true
    let config = OverlayConfigStore.shared.getConfig()
    restartTimers(intervalSeconds: Double(config.intervalMs) / 1000.0)
    pollSpeed()
    finishStart(.success(()), cleanupOnFailure: false)
  }

  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    failedToStartPictureInPictureWithError error: Error
  ) {
    pollTimer?.invalidate()
    heartbeatTimer?.invalidate()
    pollTimer = nil
    heartbeatTimer = nil
    finishStart(.failure(error), cleanupOnFailure: true)
  }

  func pictureInPictureControllerDidStopPictureInPicture(
    _ pictureInPictureController: AVPictureInPictureController
  ) {
    pollTimer?.invalidate()
    heartbeatTimer?.invalidate()
    pollTimer = nil
    heartbeatTimer = nil
    cleanupSession(resetActive: true)
    try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
  }

  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    restoreUserInterfaceForPictureInPictureStopWithCompletionHandler completionHandler: @escaping (Bool) -> Void
  ) {
    completionHandler(true)
  }
}
