package expo.modules.perfhudoverlay

import kotlin.math.max
import kotlin.math.min

data class PerfHudConfig(
  val layout: String = "pill",
  val theme: String = "glass",
  val size: String = "md",
  val stripPosition: String = "top",
  val opacity: Double = 0.94,
  val intervalMs: Int = 1000,
  val metrics: List<String> = DEFAULT_METRICS,
  val passThrough: Boolean = false,
  val showLabels: Boolean = true,
  val autoWarnHighlight: Boolean = true,
) {
  companion object {
    val ALL_METRICS = listOf(
      "fps", "jank", "frameMs", "cpu", "memApp", "memAvail", "net", "thermal", "battery"
    )
    val DEFAULT_METRICS = listOf("fps", "cpu", "memAvail", "net", "thermal")
    private val VALID_LAYOUTS = setOf("pill", "strip", "card")
    private val VALID_THEMES = setOf("glass", "obsidian", "minimal", "alert")
    private val VALID_SIZES = setOf("sm", "md", "lg")
    private val VALID_POSITIONS = setOf("top", "bottom")
    private val VALID_INTERVALS = setOf(500, 1000, 2000)

    fun fromMap(raw: Map<String, Any?>?, fallback: PerfHudConfig = PerfHudConfig()): PerfHudConfig {
      if (raw == null) return fallback
      val layout = (raw["layout"] as? String)?.takeIf { it in VALID_LAYOUTS } ?: fallback.layout
      val theme = (raw["theme"] as? String)?.takeIf { it in VALID_THEMES } ?: fallback.theme
      val size = (raw["size"] as? String)?.takeIf { it in VALID_SIZES } ?: fallback.size
      val stripPosition = (raw["stripPosition"] as? String)?.takeIf { it in VALID_POSITIONS }
        ?: fallback.stripPosition
      val opacityNum = (raw["opacity"] as? Number)?.toDouble()
      val opacity = if (opacityNum != null && opacityNum.isFinite()) {
        min(1.0, max(0.35, opacityNum))
      } else {
        fallback.opacity
      }
      val intervalNum = (raw["intervalMs"] as? Number)?.toInt()
      val intervalMs = if (intervalNum != null && intervalNum in VALID_INTERVALS) {
        intervalNum
      } else {
        fallback.intervalMs
      }
      val rawMetrics = raw["metrics"] as? List<*>
      val parsedMetrics = if (rawMetrics != null) {
        val seen = LinkedHashSet<String>()
        for (item in rawMetrics) {
          if (item is String && item in ALL_METRICS) {
            seen.add(item)
          }
        }
        if (seen.isNotEmpty()) seen.toList() else fallback.metrics
      } else {
        fallback.metrics
      }
      val passThrough = (raw["passThrough"] as? Boolean) ?: fallback.passThrough
      val showLabels = (raw["showLabels"] as? Boolean) ?: fallback.showLabels
      val autoWarnHighlight = (raw["autoWarnHighlight"] as? Boolean) ?: fallback.autoWarnHighlight

      return PerfHudConfig(
        layout = layout,
        theme = theme,
        size = size,
        stripPosition = stripPosition,
        opacity = opacity,
        intervalMs = intervalMs,
        metrics = parsedMetrics,
        passThrough = passThrough,
        showLabels = showLabels,
        autoWarnHighlight = autoWarnHighlight,
      )
    }
  }
}

data class PerfHudSample(
  val timestamp: Long = System.currentTimeMillis(),
  val fps: Int? = null,
  val targetFps: Int? = null,
  val jankCount: Int = 0,
  val worstFrameMs: Double? = null,
  val gpuFrameMs: Double? = null,
  val cpuPercent: Double? = null,
  val memAppBytes: Long? = null,
  val memAvailBytes: Long? = null,
  val downloadBps: Long = 0L,
  val uploadBps: Long = 0L,
  val thermalState: String = "unknown",
  val batteryTempC: Double? = null,
  val batteryPowerMw: Double? = null,
  val contextLabel: String? = null,
) {
  fun toMap(running: Boolean): Map<String, Any?> = linkedMapOf(
    "platform" to "android",
    "running" to running,
    "timestamp" to timestamp,
    "fps" to fps,
    "targetFps" to targetFps,
    "jankCount" to jankCount,
    "worstFrameMs" to worstFrameMs?.let { kotlin.math.round(it * 10.0) / 10.0 },
    "gpuFrameMs" to gpuFrameMs?.let { kotlin.math.round(it * 10.0) / 10.0 },
    "cpuPercent" to cpuPercent?.let { kotlin.math.round(it * 10.0) / 10.0 },
    "memAppBytes" to memAppBytes,
    "memAvailBytes" to memAvailBytes,
    "downloadBps" to downloadBps,
    "uploadBps" to uploadBps,
    "thermalState" to thermalState,
    "batteryTempC" to batteryTempC,
    "batteryPowerMw" to batteryPowerMw,
    "contextLabel" to contextLabel,
  )
}

enum class PerfHudSeverity {
  OK, WARN, CRITICAL, NEUTRAL
}

object PerfHudFormat {
  fun bytesCompact(bytes: Long?): String {
    if (bytes == null || bytes < 0L) return "—"
    val mb = bytes.toDouble() / (1024.0 * 1024.0)
    return if (mb >= 1024.0) {
      String.format("%.1fG", mb / 1024.0)
    } else {
      String.format("%.0fM", mb)
    }
  }

  fun speedCompact(bps: Long): String {
    val safe = max(0L, bps)
    if (safe < 1024L) return "${safe}B"
    val kb = safe.toDouble() / 1024.0
    if (kb < 1024.0) return String.format("%.0fK", kb)
    val mb = kb / 1024.0
    return if (mb >= 10.0) String.format("%.0fM", mb) else String.format("%.1fM", mb)
  }

  fun thermalShort(state: String): String = when (state) {
    "nominal" -> "凉"
    "fair" -> "温"
    "serious" -> "热"
    "critical" -> "烫"
    else -> "—"
  }

  fun severity(key: String, sample: PerfHudSample): PerfHudSeverity = when (key) {
    "fps" -> {
      val fps = sample.fps ?: return PerfHudSeverity.NEUTRAL
      when {
        fps < 30 -> PerfHudSeverity.CRITICAL
        fps < 48 -> PerfHudSeverity.WARN
        else -> PerfHudSeverity.OK
      }
    }
    "jank" -> when {
      sample.jankCount >= 8 -> PerfHudSeverity.CRITICAL
      sample.jankCount >= 3 -> PerfHudSeverity.WARN
      else -> PerfHudSeverity.OK
    }
    "frameMs" -> {
      val ms = sample.gpuFrameMs ?: sample.worstFrameMs ?: return PerfHudSeverity.NEUTRAL
      when {
        ms >= 33.0 -> PerfHudSeverity.CRITICAL
        ms >= 20.0 -> PerfHudSeverity.WARN
        else -> PerfHudSeverity.OK
      }
    }
    "cpu" -> {
      val cpu = sample.cpuPercent ?: return PerfHudSeverity.NEUTRAL
      when {
        cpu >= 85.0 -> PerfHudSeverity.CRITICAL
        cpu >= 65.0 -> PerfHudSeverity.WARN
        else -> PerfHudSeverity.OK
      }
    }
    "memAvail" -> {
      val avail = sample.memAvailBytes ?: return PerfHudSeverity.NEUTRAL
      val mb = avail.toDouble() / (1024.0 * 1024.0)
      when {
        mb < 250.0 -> PerfHudSeverity.CRITICAL
        mb < 500.0 -> PerfHudSeverity.WARN
        else -> PerfHudSeverity.OK
      }
    }
    "thermal" -> when (sample.thermalState) {
      "critical" -> PerfHudSeverity.CRITICAL
      "serious" -> PerfHudSeverity.WARN
      "nominal" -> PerfHudSeverity.OK
      else -> PerfHudSeverity.NEUTRAL
    }
    "battery" -> {
      val t = sample.batteryTempC ?: return PerfHudSeverity.NEUTRAL
      when {
        t >= 43.0 -> PerfHudSeverity.CRITICAL
        t >= 39.0 -> PerfHudSeverity.WARN
        else -> PerfHudSeverity.OK
      }
    }
    else -> PerfHudSeverity.NEUTRAL
  }
}
