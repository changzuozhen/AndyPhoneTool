package expo.modules.netspeedoverlay

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class NetSpeedOverlayModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NetSpeedOverlay")

    Function("isSupported") {
      true
    }

    AsyncFunction("hasPermission") {
      canDrawOverlays()
    }

    AsyncFunction("requestPermission") {
      if (canDrawOverlays()) {
        return@AsyncFunction true
      }

      val context = appContext.currentActivity ?: appContext.reactContext
      if (context == null) {
        return@AsyncFunction false
      }

      val intent = Intent(
        Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
        Uri.parse("package:${context.packageName}"),
      ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

      context.startActivity(intent)
      false
    }

    AsyncFunction("start") {
      val context = appContext.reactContext
        ?: throw CodedException("E_NO_CONTEXT", "应用尚未就绪，请返回后重新进入", null)

      if (!canDrawOverlays()) {
        throw CodedException(
          "E_NO_PERMISSION",
          "未获得悬浮窗权限，请在系统设置中开启「显示在其他应用上层」",
          null,
        )
      }

      if (!NetSpeedService.isActive) {
        val intent = Intent(context, NetSpeedService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          context.startForegroundService(intent)
        } else {
          context.startService(intent)
        }
      }
      Unit
    }

    AsyncFunction("stop") {
      appContext.reactContext?.let { context ->
        context.stopService(Intent(context, NetSpeedService::class.java))
      }
      Unit
    }

    AsyncFunction("isRunning") {
      NetSpeedService.isActive
    }

    AsyncFunction("getLastSpeed") {
      val context = appContext.reactContext
      val sample = if (NetSpeedService.isActive) {
        NetSpeedService.lastSampleSnapshot
      } else if (context != null) {
        NetSpeedRuntime.getMonitor(context).lastSample
      } else {
        SpeedSample(0, 0)
      }
      sample.toMap()
    }

    AsyncFunction("sampleNow") {
      val context = appContext.reactContext
        ?: return@AsyncFunction SpeedSample(0, 0).toMap()
      val sample = if (NetSpeedService.isActive) {
        NetSpeedService.lastSampleSnapshot
      } else {
        NetSpeedRuntime.getMonitor(context).sample()
      }
      sample.toMap()
    }

    AsyncFunction("getConfig") {
      val context = appContext.reactContext
      if (context != null) {
        NetSpeedRuntime.getConfig(context).toMap()
      } else {
        OverlayConfigData().toMap()
      }
    }

    AsyncFunction("updateConfig") { patch: Map<String, Any?> ->
      val context = appContext.reactContext
      if (context != null) {
        NetSpeedRuntime.updateConfig(context, patch).toMap()
      } else {
        OverlayConfigData().toMap()
      }
    }

    AsyncFunction("resetSessionStats") {
      appContext.reactContext?.let { context ->
        NetSpeedRuntime.getMonitor(context).resetSession()
        NetSpeedService.updateLastSample(NetSpeedRuntime.getMonitor(context).lastSample)
      }
      Unit
    }
  }

  private fun canDrawOverlays(): Boolean {
    val context = appContext.reactContext ?: return false
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      Settings.canDrawOverlays(context)
    } else {
      true
    }
  }
}
