package expo.modules.perfhudoverlay

import android.app.Activity
import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.TrafficStats
import android.os.BatteryManager
import android.os.Build
import android.os.Debug
import android.os.Handler
import android.os.HandlerThread
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import android.view.Choreographer
import android.view.FrameMetrics
import android.view.Window
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

data class PerfHudSampleBundle(
  val sample: PerfHudSample,
  val fpsHistory: List<Double>,
  val cpuHistory: List<Double>,
  val dlHistory: List<Double>,
  val histories: Map<String, List<Double>>,
)

class PerfHudMetricsSampler {
  private val lock = Any()
  private var choreographer: Choreographer? = null
  private var lastFrameNanos = 0L
  private var windowFrames = 0
  private var windowJanks = 0
  private var windowWorstMs = 0.0
  private var windowStartNanos = 0L
  private var targetFps = 60

  private var frameMetricsThread: HandlerThread? = null
  private var frameMetricsHandler: Handler? = null
  private var attachedWindow: Window? = null
  private var frameMetricsListener: Window.OnFrameMetricsAvailableListener? = null
  private var gpuMsSum = 0.0
  private var gpuMsCount = 0

  private var lastCpuTimeMs: Long? = null
  private var lastWallMs: Long? = null
  private var lastRxBytes: Long? = null
  private var lastTxBytes: Long? = null
  private var lastNetWallMs: Long? = null

  private val fpsHist = ArrayDeque<Double>()
  private val jankHist = ArrayDeque<Double>()
  private val frameMsHist = ArrayDeque<Double>()
  private val cpuHist = ArrayDeque<Double>()
  private val memAppHist = ArrayDeque<Double>()
  private val memAvailHist = ArrayDeque<Double>()
  private val dlHist = ArrayDeque<Double>()
  private val thermalHist = ArrayDeque<Double>()
  private val maxHist = 24

  @Volatile
  private var lastSample = PerfHudSample()

  @Volatile
  private var contextLabel: String? = null

  private val frameCallback = object : Choreographer.FrameCallback {
    override fun doFrame(frameTimeNanos: Long) {
      synchronized(lock) {
        if (choreographer == null) return
        if (lastFrameNanos == 0L) {
          lastFrameNanos = frameTimeNanos
          windowStartNanos = frameTimeNanos
        } else {
          val deltaNanos = frameTimeNanos - lastFrameNanos
          lastFrameNanos = frameTimeNanos
          if (deltaNanos in 1..1_000_000_000L) {
            val deltaMs = deltaNanos / 1_000_000.0
            windowFrames += 1
            if (deltaMs > windowWorstMs) windowWorstMs = deltaMs
            val expectedMs = 1000.0 / max(30, targetFps)
            val jankThresholdMs = max(22.0, expectedMs * 1.5)
            if (deltaMs > jankThresholdMs) windowJanks += 1
          }
        }
      }
      choreographer?.postFrameCallback(this)
    }
  }

  fun setContextLabel(label: String?) {
    contextLabel = label
    lastSample = lastSample.copy(contextLabel = label)
  }

  fun getLatestSample(): PerfHudSample = lastSample

  fun startFrameTracking(activity: Activity) {
    stopFrameTracking()
    targetFps = readMaxRefreshRate(activity)
    synchronized(lock) {
      lastFrameNanos = 0L
      windowFrames = 0
      windowJanks = 0
      windowWorstMs = 0.0
      windowStartNanos = SystemClock.elapsedRealtimeNanos()
      gpuMsSum = 0.0
      gpuMsCount = 0
      choreographer = Choreographer.getInstance()
    }
    choreographer?.postFrameCallback(frameCallback)

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      runCatching {
        val thread = HandlerThread("PerfHudFrameMetrics")
        thread.start()
        val handler = Handler(thread.looper)
        val listener = Window.OnFrameMetricsAvailableListener { _, metrics, _ ->
          val totalNs = metrics.getMetric(FrameMetrics.TOTAL_DURATION)
          val drawNs = metrics.getMetric(FrameMetrics.DRAW_DURATION)
          val cmdNs = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            metrics.getMetric(FrameMetrics.COMMAND_ISSUE_DURATION)
          } else {
            0L
          }
          val swapNs = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            metrics.getMetric(FrameMetrics.SWAP_BUFFERS_DURATION)
          } else {
            0L
          }
          val gpuCandidateNs = max(0L, drawNs) + max(0L, cmdNs) + max(0L, swapNs)
          val ms = (if (gpuCandidateNs > 0L) gpuCandidateNs else totalNs) / 1_000_000.0
          if (ms > 0.0 && ms < 500.0) {
            synchronized(lock) {
              gpuMsSum += ms
              gpuMsCount += 1
            }
          }
        }
        val window = activity.window
        window.addOnFrameMetricsAvailableListener(listener, handler)
        frameMetricsThread = thread
        frameMetricsHandler = handler
        attachedWindow = window
        frameMetricsListener = listener
      }
    }
  }

  fun stopFrameTracking() {
    synchronized(lock) {
      choreographer?.removeFrameCallback(frameCallback)
      choreographer = null
      lastFrameNanos = 0L
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      runCatching {
        val w = attachedWindow
        val l = frameMetricsListener
        if (w != null && l != null) {
          w.removeOnFrameMetricsAvailableListener(l)
        }
      }
    }
    attachedWindow = null
    frameMetricsListener = null
    frameMetricsHandler = null
    frameMetricsThread?.quitSafely()
    frameMetricsThread = null
  }

  fun collect(context: Context): PerfHudSampleBundle {
    val cpuPct = readProcessCpuPercent()
    val (appBytes, availBytes) = readMemoryBytes(context)
    val thermal = readThermalState(context)
    val (dlBps, ulBps) = readNetworkRate()
    val (batTemp, batPowerMw) = readBattery(context)

    synchronized(lock) {
      val nowNs = SystemClock.elapsedRealtimeNanos()
      val elapsedSec = max(0.05, (nowNs - windowStartNanos) / 1_000_000_000.0)
      val measuredFps = if (windowFrames > 0) {
        min(max((windowFrames / elapsedSec).roundToInt(), 1), max(targetFps, 120))
      } else {
        lastSample.fps
      }
      val janks = windowJanks
      val worstMs = if (windowWorstMs > 0.0) windowWorstMs else null
      val gpuMs = if (gpuMsCount > 0) gpuMsSum / gpuMsCount else null

      windowFrames = 0
      windowJanks = 0
      windowWorstMs = 0.0
      windowStartNanos = nowNs
      gpuMsSum = 0.0
      gpuMsCount = 0

      val sample = PerfHudSample(
        timestamp = System.currentTimeMillis(),
        fps = measuredFps,
        targetFps = targetFps,
        jankCount = janks,
        worstFrameMs = worstMs,
        gpuFrameMs = gpuMs,
        cpuPercent = cpuPct,
        memAppBytes = appBytes,
        memAvailBytes = availBytes,
        downloadBps = dlBps,
        uploadBps = ulBps,
        thermalState = thermal,
        batteryTempC = batTemp,
        batteryPowerMw = batPowerMw,
        contextLabel = contextLabel,
      )
      lastSample = sample

      if (measuredFps != null) appendHist(fpsHist, measuredFps.toDouble())
      appendHist(jankHist, janks.toDouble())
      val frameMsVal = gpuMs ?: worstMs
      if (frameMsVal != null) appendHist(frameMsHist, frameMsVal)
      if (cpuPct != null) appendHist(cpuHist, cpuPct)
      if (appBytes != null) appendHist(memAppHist, appBytes.toDouble() / (1024.0 * 1024.0))
      if (availBytes != null) appendHist(memAvailHist, availBytes.toDouble() / (1024.0 * 1024.0))
      appendHist(dlHist, dlBps.toDouble())
      appendHist(thermalHist, PerfHudFormat.thermalLevel(thermal))

      val fpsList = fpsHist.toList()
      val cpuList = cpuHist.toList()
      val dlList = dlHist.toList()
      return PerfHudSampleBundle(
        sample = sample,
        fpsHistory = fpsList,
        cpuHistory = cpuList,
        dlHistory = dlList,
        histories = mapOf(
          "fps" to fpsList,
          "jank" to jankHist.toList(),
          "frameMs" to frameMsHist.toList(),
          "cpu" to cpuList,
          "memApp" to memAppHist.toList(),
          "memAvail" to memAvailHist.toList(),
          "net" to dlList,
          "thermal" to thermalHist.toList(),
        ),
      )
    }
  }

  private fun appendHist(buf: ArrayDeque<Double>, value: Double) {
    buf.addLast(value)
    while (buf.size > maxHist) buf.removeFirst()
  }

  private fun readProcessCpuPercent(): Double? {
    val cpuNow = Process.getElapsedCpuTime()
    val wallNow = SystemClock.elapsedRealtime()
    val prevCpu = lastCpuTimeMs
    val prevWall = lastWallMs
    lastCpuTimeMs = cpuNow
    lastWallMs = wallNow
    if (prevCpu == null || prevWall == null) return null
    val wallDelta = max(50L, wallNow - prevWall)
    val cpuDelta = max(0L, cpuNow - prevCpu)
    val cores = max(1, Runtime.getRuntime().availableProcessors())
    return min(100.0, max(0.0, (cpuDelta.toDouble() / (wallDelta.toDouble() * cores)) * 100.0))
  }

  private fun readMemoryBytes(context: Context): Pair<Long?, Long?> {
    val rt = Runtime.getRuntime()
    val jvmUsed = max(0L, rt.totalMemory() - rt.freeMemory())
    val nativeUsed = max(0L, Debug.getNativeHeapAllocatedSize())
    val appBytes = jvmUsed + nativeUsed

    val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
    val avail = if (am != null) {
      val info = ActivityManager.MemoryInfo()
      am.getMemoryInfo(info)
      info.availMem
    } else {
      null
    }
    return Pair(appBytes, avail)
  }

  private fun readThermalState(context: Context): String {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return "unknown"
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

  private fun readNetworkRate(): Pair<Long, Long> {
    val rx = TrafficStats.getTotalRxBytes()
    val tx = TrafficStats.getTotalTxBytes()
    val now = SystemClock.elapsedRealtime()
    if (rx == TrafficStats.UNSUPPORTED.toLong() || tx == TrafficStats.UNSUPPORTED.toLong()) {
      return Pair(0L, 0L)
    }
    val prevRx = lastRxBytes
    val prevTx = lastTxBytes
    val prevAt = lastNetWallMs
    lastRxBytes = rx
    lastTxBytes = tx
    lastNetWallMs = now
    if (prevRx == null || prevTx == null || prevAt == null) {
      return Pair(0L, 0L)
    }
    val elapsedSec = max(0.05, (now - prevAt) / 1000.0)
    val dl = (max(0L, rx - prevRx) / elapsedSec).toLong()
    val ul = (max(0L, tx - prevTx) / elapsedSec).toLong()
    return Pair(dl, ul)
  }

  private fun readBattery(context: Context): Pair<Double?, Double?> {
    val intent = runCatching {
      context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
    }.getOrNull()
    val tempTenths = intent?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Int.MIN_VALUE) ?: Int.MIN_VALUE
    val tempC = if (tempTenths in -400..1200) tempTenths / 10.0 else null
    val voltageMv = intent?.getIntExtra(BatteryManager.EXTRA_VOLTAGE, -1) ?: -1

    val bm = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
    val currentUa = bm?.let {
      runCatching { it.getIntProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW) }.getOrDefault(Int.MIN_VALUE)
    } ?: Int.MIN_VALUE

    val powerMw = if (voltageMv > 0 && currentUa != Int.MIN_VALUE && currentUa != 0) {
      // 部分设备返回 mA，部分返回 μA；绝对值 < 20_000 按 mA 处理
      val currentMa = if (abs(currentUa) < 20_000) abs(currentUa).toDouble() else abs(currentUa) / 1000.0
      (voltageMv / 1000.0) * currentMa
    } else {
      null
    }
    return Pair(tempC, powerMw)
  }

  private fun readMaxRefreshRate(activity: Activity): Int {
    val display = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      runCatching { activity.display }.getOrNull()
    } else {
      @Suppress("DEPRECATION")
      activity.windowManager?.defaultDisplay
    }
    val rate = display?.supportedModes?.maxOfOrNull { it.refreshRate } ?: display?.refreshRate ?: 60f
    return max(60, rate.roundToInt())
  }
}
