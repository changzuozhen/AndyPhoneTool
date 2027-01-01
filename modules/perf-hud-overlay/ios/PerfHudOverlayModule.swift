import ExpoModulesCore

public class PerfHudOverlayModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PerfHudOverlay")

    Events("onHudConfigChanged")

    OnCreate {
      PerfHudOverlayController.shared.onConfigChanged = { [weak self] patch in
        self?.sendEvent("onHudConfigChanged", patch)
      }
    }

    OnDestroy {
      PerfHudOverlayController.shared.onConfigChanged = nil
      PerfHudOverlayController.shared.stop()
    }

    Function("isSupported") {
      true
    }

    Function("configure") { (config: [String: Any]) in
      PerfHudOverlayController.shared.configure(dict: config)
    }

    Function("start") { (config: [String: Any]?) in
      PerfHudOverlayController.shared.start(dict: config)
    }

    Function("stop") {
      PerfHudOverlayController.shared.stop()
    }

    Function("isRunning") {
      PerfHudOverlayController.shared.isRunning()
    }

    Function("getSnapshot") {
      PerfHudOverlayController.shared.getSnapshot()
    }

    Function("setContextLabel") { (label: String?) in
      PerfHudOverlayController.shared.setContextLabel(label)
    }
  }
}
