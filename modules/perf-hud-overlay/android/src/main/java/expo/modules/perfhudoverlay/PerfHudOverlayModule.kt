package expo.modules.perfhudoverlay

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PerfHudOverlayModule : Module() {
  private val controller = PerfHudOverlayController()

  override fun definition() = ModuleDefinition {
    Name("PerfHudOverlay")

    Events("onHudConfigChanged", "onPerfAnomaly")

    OnCreate {
      controller.onConfigChanged = { patch ->
        sendEvent("onHudConfigChanged", patch)
      }
      controller.onPerfAnomaly = { payload ->
        sendEvent("onPerfAnomaly", payload)
      }
    }

    OnActivityEntersForeground {
      appContext.currentActivity?.let { controller.onActivityForeground(it) }
    }

    OnActivityEntersBackground {
      controller.onActivityBackground()
    }

    OnActivityDestroys {
      appContext.currentActivity?.let { controller.onActivityDestroy(it) }
    }

    OnDestroy {
      controller.onConfigChanged = null
      controller.onPerfAnomaly = null
      controller.stop()
    }

    Function("isSupported") {
      true
    }

    Function("configure") { config: Map<String, Any?> ->
      controller.configure(config, appContext.currentActivity, appContext.reactContext)
    }

    Function("start") { config: Map<String, Any?>? ->
      controller.start(config, appContext.currentActivity, appContext.reactContext)
    }

    Function("stop") {
      controller.stop()
    }

    Function("isRunning") {
      controller.isRunning()
    }

    Function("getSnapshot") {
      controller.getSnapshot()
    }

    Function("setContextLabel") { label: String? ->
      controller.setContextLabel(label)
    }
  }
}
