import ExpoModulesCore

public class DeviceTelemetryModule: Module {
  public func definition() -> ModuleDefinition {
    Name("DeviceTelemetry")

    Function("isSupported") {
      true
    }

    AsyncFunction("getSnapshotAsync") { (promise: Promise) in
      DeviceTelemetryCollector.collectAsync { snapshot in
        promise.resolve(snapshot)
      }
    }
  }
}
