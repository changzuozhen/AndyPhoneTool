import AVFoundation
import AVKit
import UIKit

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
  private var lastDownloadBps: Int64 = 0
  private var lastUploadBps: Int64 = 0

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

    do {
      try configureAudioSession()
      try setupDisplayView()
      try setupPiPController()
      enqueueFrame(downloadBps: 0, uploadBps: 0)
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

  func getLastSpeed() -> [String: Int64] {
    let sample = monitor.lastSample
    return [
      "downloadBps": sample.downloadBps,
      "uploadBps": sample.uploadBps,
    ]
  }

  private func configureAudioSession() throws {
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.playback, mode: .moviePlayback, options: [])
    try session.setActive(true)
  }

  private func setupDisplayView() throws {
    guard let window = Self.keyWindow() else {
      throw NetSpeedPiPError.noWindow
    }

    let view = SpeedPiPView(frame: CGRect(origin: .zero, size: SpeedFrameRenderer.frameSize))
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

  private func startTimers() {
    pollTimer?.invalidate()
    heartbeatTimer?.invalidate()

    let poll = Timer(timeInterval: 1.0, repeats: true) { [weak self] _ in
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
    let sample = monitor.sample()
    enqueueFrame(downloadBps: sample.downloadBps, uploadBps: sample.uploadBps)
  }

  private func heartbeat() {
    guard Date().timeIntervalSince(lastFrameAt) >= 0.45, lastSampleBuffer != nil else {
      return
    }

    enqueueFrame(downloadBps: lastDownloadBps, uploadBps: lastUploadBps)
  }

  private func enqueueFrame(downloadBps: Int64, uploadBps: Int64) {
    guard let sampleBuffer = renderer.makeSampleBuffer(
      downloadBps: downloadBps,
      uploadBps: uploadBps,
      frameIndex: frameIndex
    ) else {
      return
    }

    frameIndex += 1
    lastDownloadBps = downloadBps
    lastUploadBps = uploadBps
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
    lastDownloadBps = 0
    lastUploadBps = 0

    if resetActive {
      isActive = false
    }
  }

  private static func keyWindow() -> UIWindow? {
    UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
      .first(where: \.isKeyWindow)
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
  ) {}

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
    startTimers()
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
