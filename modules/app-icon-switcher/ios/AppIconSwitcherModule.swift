import ExpoModulesCore
import UIKit

public class AppIconSwitcherModule: Module {
  public func definition() -> ModuleDefinition {
    Name("AppIconSwitcher")

    Function("isSupported") {
      Self.runOnMainSync {
        UIApplication.shared.supportsAlternateIcons
      }
    }

    Function("getCurrentIconName") { () -> String? in
      Self.runOnMainSync {
        UIApplication.shared.alternateIconName
      }
    }

    AsyncFunction("setAlternateIconAsync") { (iconName: String?, promise: Promise) in
      let normalizedName: String? = (iconName?.isEmpty == true) ? nil : iconName

      DispatchQueue.main.async {
        let application = UIApplication.shared
        let current = application.alternateIconName

        if current == normalizedName {
          promise.resolve([
            "ok": true,
            "iconName": normalizedName ?? NSNull(),
          ])
          return
        }

        guard application.supportsAlternateIcons else {
          promise.resolve([
            "ok": false,
            "iconName": current ?? NSNull(),
            "error": "Alternate app icons are not supported on this device",
          ])
          return
        }

        application.setAlternateIconName(normalizedName) { error in
          if let error {
            promise.resolve([
              "ok": false,
              "iconName": application.alternateIconName ?? NSNull(),
              "error": error.localizedDescription,
            ])
          } else {
            promise.resolve([
              "ok": true,
              "iconName": normalizedName ?? NSNull(),
            ])
          }
        }
      }
    }
  }

  private static func runOnMainSync<T>(_ block: () -> T) -> T {
    if Thread.isMainThread {
      return block()
    }
    return DispatchQueue.main.sync(execute: block)
  }
}
