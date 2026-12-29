import AVKit
import ExpoModulesCore

public class NetSpeedOverlayModule: Module {
  public func definition() -> ModuleDefinition {
    Name("NetSpeedOverlay")

    Function("isSupported") {
      AVPictureInPictureController.isPictureInPictureSupported()
    }

    AsyncFunction("hasPermission") {
      AVPictureInPictureController.isPictureInPictureSupported()
    }

    AsyncFunction("requestPermission") {
      AVPictureInPictureController.isPictureInPictureSupported()
    }

    AsyncFunction("start") { (promise: Promise) in
      DispatchQueue.main.async {
        NetSpeedPiPSession.shared.start { result in
          switch result {
          case .success:
            promise.resolve()
          case .failure(let error):
            promise.reject(error)
          }
        }
      }
    }

    AsyncFunction("stop") { (promise: Promise) in
      DispatchQueue.main.async {
        NetSpeedPiPSession.shared.stop()
        promise.resolve()
      }
    }

    AsyncFunction("isRunning") { (promise: Promise) in
      DispatchQueue.main.async {
        promise.resolve(NetSpeedPiPSession.shared.isActive)
      }
    }

    AsyncFunction("getLastSpeed") { (promise: Promise) in
      DispatchQueue.main.async {
        promise.resolve(NetSpeedPiPSession.shared.getLastSpeed())
      }
    }

    AsyncFunction("sampleNow") { (promise: Promise) in
      DispatchQueue.main.async {
        promise.resolve(NetSpeedPiPSession.shared.sampleNow())
      }
    }

    AsyncFunction("getConfig") { (promise: Promise) in
      DispatchQueue.main.async {
        promise.resolve(NetSpeedPiPSession.shared.getConfig())
      }
    }

    AsyncFunction("updateConfig") { (patch: [String: Any], promise: Promise) in
      DispatchQueue.main.async {
        promise.resolve(NetSpeedPiPSession.shared.updateConfig(patch: patch))
      }
    }

    AsyncFunction("resetSessionStats") { (promise: Promise) in
      DispatchQueue.main.async {
        NetSpeedPiPSession.shared.resetSessionStats()
        promise.resolve()
      }
    }
  }
}
