package expo.modules.devicetelemetry

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.Environment
import android.os.PowerManager
import android.os.StatFs
import android.view.Display
import android.view.WindowManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.NetworkInterface
import kotlin.math.max
import kotlin.math.roundToInt

class DeviceTelemetryModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DeviceTelemetry")

    Function("isSupported") {
      true
    }

    AsyncFunction("getSnapshotAsync") {
      val context = appContext.reactContext
      collectSnapshot(context)
    }
  }

  private fun collectSnapshot(context: Context?): Map<String, Any?> {
    val result = linkedMapOf<String, Any?>(
      "platform" to "android",
      "timestamp" to System.currentTimeMillis(),
      "deviceModelId" to Build.DEVICE,
      "board" to Build.BOARD,
      "hardware" to Build.HARDWARE,
      "cpuCount" to Runtime.getRuntime().availableProcessors(),
      "activeCpuCount" to Runtime.getRuntime().availableProcessors(),
      "cpuFrequenciesKhz" to readCpuFrequenciesKhz(),
      "thermalState" to readThermalState(context),
    )

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val socManufacturer = Build.SOC_MANUFACTURER.takeIf { it != Build.UNKNOWN && it.isNotBlank() }
      val socModel = Build.SOC_MODEL.takeIf { it != Build.UNKNOWN && it.isNotBlank() }
      if (socManufacturer != null) result["socManufacturer"] = socManufacturer
      if (socModel != null) result["socModel"] = socModel
    }

    // Memory
    if (context != null) {
      val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
      if (am != null) {
        val memInfo = ActivityManager.MemoryInfo()
        am.getMemoryInfo(memInfo)
        val usedBytes = max(0L, memInfo.totalMem - memInfo.availMem)
        result["memoryTotalBytes"] = memInfo.totalMem
        result["memoryAvailableBytes"] = memInfo.availMem
        result["memoryUsedBytes"] = usedBytes
      }
      result["appAvailableMemoryBytes"] = Runtime.getRuntime().let { rt ->
        max(0L, rt.maxMemory() - (rt.totalMemory() - rt.freeMemory()))
      }
    }

    // Storage
    runCatching {
      val stat = StatFs(Environment.getDataDirectory().path)
      result["storageTotalBytes"] = stat.totalBytes
      result["storageAvailableBytes"] = stat.availableBytes
    }

    // Display
    if (context != null) {
      val metrics = context.resources.displayMetrics
      result["screenWidthPx"] = metrics.widthPixels
      result["screenHeightPx"] = metrics.heightPixels
      result["screenScale"] = metrics.density.toDouble()
      result["maxRefreshRateHz"] = readMaxRefreshRateHz(context)
    }

    // Battery telemetry
    if (context != null) {
      readBatteryTelemetry(context, result)
      val (vpnActive, ifaces) = readNetworkInterfaces(context)
      result["vpnActive"] = vpnActive
      result["interfaces"] = ifaces
    } else {
      result["vpnActive"] = false
      result["interfaces"] = emptyList<Map<String, Any?>>()
    }

    return result
  }

  private fun readCpuFrequenciesKhz(): List<Int> {
    val coreCount = Runtime.getRuntime().availableProcessors().coerceIn(1, 32)
    val freqs = mutableListOf<Int>()
    for (idx in 0 until coreCount) {
      val curFile = File("/sys/devices/system/cpu/cpu$idx/cpufreq/scaling_cur_freq")
      val maxFile = File("/sys/devices/system/cpu/cpu$idx/cpufreq/cpuinfo_max_freq")
      val value = runCatching {
        when {
          curFile.canRead() -> curFile.readText().trim().toIntOrNull()
          maxFile.canRead() -> maxFile.readText().trim().toIntOrNull()
          else -> null
        }
      }.getOrNull()
      if (value != null && value > 0) {
        freqs.add(value)
      }
    }
    return freqs
  }

  private fun readThermalState(context: Context?): String {
    if (context == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      return "unknown"
    }
    val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return "unknown"
    return when (runCatching { pm.currentThermalStatus }.getOrDefault(-1)) {
      PowerManager.THERMAL_STATUS_NONE -> "nominal"
      PowerManager.THERMAL_STATUS_LIGHT, PowerManager.THERMAL_STATUS_MODERATE -> "fair"
      PowerManager.THERMAL_STATUS_SEVERE -> "serious"
      PowerManager.THERMAL_STATUS_CRITICAL,
      PowerManager.THERMAL_STATUS_EMERGENCY,
      PowerManager.THERMAL_STATUS_SHUTDOWN,
      -> "critical"
      else -> "unknown"
    }
  }

  private fun readMaxRefreshRateHz(context: Context): Double? {
    val display: Display? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      runCatching { context.display }.getOrNull()
    } else {
      null
    } ?: runCatching {
      @Suppress("DEPRECATION")
      (context.getSystemService(Context.WINDOW_SERVICE) as? WindowManager)?.defaultDisplay
    }.getOrNull()

    if (display == null) return null
    val supported = display.supportedModes.maxOfOrNull { it.refreshRate.toDouble() }
    val current = display.refreshRate.toDouble()
    return ((supported ?: current) * 10.0).roundToInt() / 10.0
  }

  private fun readBatteryTelemetry(context: Context, out: MutableMap<String, Any?>) {
    val intent = runCatching {
      context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
    }.getOrNull()

    if (intent != null) {
      val tempTenths = intent.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Int.MIN_VALUE)
      if (tempTenths != Int.MIN_VALUE && tempTenths > -500 && tempTenths < 1500) {
        out["batteryTemperatureC"] = tempTenths / 10.0
      }

      val voltageMv = intent.getIntExtra(BatteryManager.EXTRA_VOLTAGE, -1)
      if (voltageMv > 0) {
        out["batteryVoltageMv"] = voltageMv
      }

      val tech = intent.getStringExtra(BatteryManager.EXTRA_TECHNOLOGY)
      if (!tech.isNullOrBlank()) {
        out["batteryTechnology"] = tech
      }

      out["batteryHealth"] = when (intent.getIntExtra(BatteryManager.EXTRA_HEALTH, BatteryManager.BATTERY_HEALTH_UNKNOWN)) {
        BatteryManager.BATTERY_HEALTH_GOOD -> "良好"
        BatteryManager.BATTERY_HEALTH_OVERHEAT -> "过热"
        BatteryManager.BATTERY_HEALTH_DEAD -> "老化"
        BatteryManager.BATTERY_HEALTH_OVER_VOLTAGE -> "过压"
        BatteryManager.BATTERY_HEALTH_COLD -> "低温"
        else -> "未知"
      }

      out["batteryPlugged"] = when (intent.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0)) {
        BatteryManager.BATTERY_PLUGGED_AC -> "AC 电源"
        BatteryManager.BATTERY_PLUGGED_USB -> "USB 供电"
        BatteryManager.BATTERY_PLUGGED_WIRELESS -> "无线充电"
        else -> "电池供电"
      }
    }

    val bm = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
    if (bm != null) {
      val currentNow = runCatching {
        bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW)
      }.getOrDefault(Int.MIN_VALUE)
      if (currentNow != Int.MIN_VALUE && currentNow != 0) {
        out["batteryCurrentMicroAmps"] = currentNow
      }
    }
  }

  private fun readNetworkInterfaces(context: Context): Pair<Boolean, List<Map<String, Any?>>> {
    var vpnActive = false
    val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    if (cm != null) {
      @Suppress("DEPRECATION")
      val nets = runCatching { cm.allNetworks }.getOrNull() ?: emptyArray()
      for (net in nets) {
        val caps = runCatching { cm.getNetworkCapabilities(net) }.getOrNull()
        if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
          vpnActive = true
          break
        }
      }
    }

    val items = mutableListOf<Map<String, Any?>>()
    val enumIfaces = runCatching { NetworkInterface.getNetworkInterfaces() }.getOrNull()
    while (enumIfaces != null && enumIfaces.hasMoreElements()) {
      val iface = enumIfaces.nextElement()
      if (runCatching { iface.isLoopback }.getOrDefault(false)) continue
      val isUp = runCatching { iface.isUp }.getOrDefault(false)
      val name = iface.name ?: continue
      val kind = when {
        name.startsWith("wlan") || name.startsWith("wifi") -> "wifi"
        name.startsWith("rmnet") || name.startsWith("ccmni") || name.startsWith("pdp") -> "cellular"
        name.startsWith("tun") || name.startsWith("ppp") || name.startsWith("wg") -> "vpn"
        name.startsWith("eth") -> "ethernet"
        name.startsWith("br") -> "bridge"
        else -> "other"
      }
      if (kind == "vpn" && isUp) {
        vpnActive = true
      }

      var ipv4: String? = null
      var netmask: String? = null
      var ipv6: String? = null

      for (addr in iface.interfaceAddresses) {
        val inet = addr.address
        if (inet is Inet4Address && !inet.isLoopbackAddress) {
          ipv4 = inet.hostAddress
          netmask = "/${addr.networkPrefixLength}"
        } else if (inet is Inet6Address && !inet.isLoopbackAddress) {
          val host = inet.hostAddress?.substringBefore('%')
          if (host != null && (ipv6 == null || !host.startsWith("fe80:"))) {
            ipv6 = host
          }
        }
      }

      if (!isUp && ipv4 == null && ipv6 == null) continue
      val mtu = runCatching { iface.mtu }.getOrNull()
      items.add(
        linkedMapOf(
          "name" to name,
          "kind" to kind,
          "up" to isUp,
          "ipv4" to ipv4,
          "netmask" to netmask,
          "ipv6" to ipv6,
          "mtu" to mtu,
        ),
      )
    }

    items.sortWith(compareByDescending<Map<String, Any?>> { it["up"] == true }.thenBy { it["name"] as String })
    return Pair(vpnActive, items)
  }
}
