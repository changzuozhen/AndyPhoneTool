/**
 * Expo Config Plugin：为 iOS 27+ SDK 注入强制要求的 UIScene 生命周期（UIApplicationSceneManifest + SceneDelegate），
 * 避免在 iOS 27 真机启动时触发 `_UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption` SIGTRAP 崩溃。
 */
const { withAppDelegate, withInfoPlist } = require('expo/config-plugins');

const MARKER = '// [withIosSceneDelegate]';

function withSceneManifestPlist(config) {
  return withInfoPlist(config, (mod) => {
    mod.modResults.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: 'Default Configuration',
            UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).SceneDelegate',
          },
        ],
      },
    };
    return mod;
  });
}

const SCENE_SWIFT_BLOCK = `
#if os(iOS) || os(tvOS)
  public func application(
    _ application: UIApplication,
    configurationForConnecting connectingSceneSession: UISceneSession,
    options: UIScene.ConnectionOptions
  ) -> UISceneConfiguration {
    let config = UISceneConfiguration(name: "Default Configuration", sessionRole: connectingSceneSession.role)
    config.delegateClass = SceneDelegate.self
    return config
  }
#endif
}

#if os(iOS) || os(tvOS)
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
          let appDelegate = UIApplication.shared.delegate as? AppDelegate,
          let factory = appDelegate.reactNativeFactory else {
      return
    }

    for urlContext in connectionOptions.urlContexts {
      _ = appDelegate.application(UIApplication.shared, open: urlContext.url, options: [:])
    }
    for userActivity in connectionOptions.userActivities {
      _ = appDelegate.application(UIApplication.shared, continue: userActivity, restorationHandler: { _ in })
    }

    let window = UIWindow(windowScene: windowScene)
    self.window = window
    appDelegate.window = window

    var launchOptions = appDelegate.savedLaunchOptions ?? [:]
    if let firstUrl = connectionOptions.urlContexts.first?.url {
      launchOptions[.url] = firstUrl
    }

    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions
    )
    window.makeKeyAndVisible()
  }

  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    guard let appDelegate = UIApplication.shared.delegate as? AppDelegate else { return }
    for context in URLContexts {
      _ = appDelegate.application(UIApplication.shared, open: context.url, options: [:])
    }
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    guard let appDelegate = UIApplication.shared.delegate as? AppDelegate else { return }
    _ = appDelegate.application(UIApplication.shared, continue: userActivity, restorationHandler: { _ in })
  }

  func sceneDidBecomeActive(_ scene: UIScene) {
    (UIApplication.shared.delegate as? AppDelegate)?.applicationDidBecomeActive(UIApplication.shared)
  }

  func sceneWillResignActive(_ scene: UIScene) {
    (UIApplication.shared.delegate as? AppDelegate)?.applicationWillResignActive(UIApplication.shared)
  }

  func sceneWillEnterForeground(_ scene: UIScene) {
    (UIApplication.shared.delegate as? AppDelegate)?.applicationWillEnterForeground(UIApplication.shared)
  }

  func sceneDidEnterBackground(_ scene: UIScene) {
    (UIApplication.shared.delegate as? AppDelegate)?.applicationDidEnterBackground(UIApplication.shared)
  }
}
#endif

class ReactNativeDelegate:`;

function withSceneAppDelegate(config) {
  return withAppDelegate(config, (mod) => {
    let src = mod.modResults.contents;
    if (src.includes(MARKER)) {
      return mod;
    }
    src = src.replace(
      '  var window: UIWindow?\n',
      `  var window: UIWindow?\n  ${MARKER}\n  var savedLaunchOptions: [UIApplication.LaunchOptionsKey: Any]?\n`,
    );
    src = src.replace(
      /#if os\(iOS\) \|\| os\(tvOS\)\s*window = UIWindow\(frame: UIScreen\.main\.bounds\)\s*factory\.startReactNative\(\s*withModuleName: "main",\s*in: window,\s*launchOptions: launchOptions\)\s*#endif/,
      '    savedLaunchOptions = launchOptions',
    );
    src = src.replace(/\n\}\n\nclass ReactNativeDelegate:/, `\n${SCENE_SWIFT_BLOCK}`);
    mod.modResults.contents = src;
    return mod;
  });
}

module.exports = function withIosSceneDelegate(config) {
  config = withSceneManifestPlist(config);
  config = withSceneAppDelegate(config);
  return config;
};
