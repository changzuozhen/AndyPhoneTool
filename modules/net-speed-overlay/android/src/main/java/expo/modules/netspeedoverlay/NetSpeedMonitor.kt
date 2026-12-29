package expo.modules.netspeedoverlay

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.TrafficStats
import android.os.Build
import android.os.SystemClock
import java.util.Locale

data class OverlayConfigData(
  val style: String = "sparkline",
  val unitMode: String = "byte",
  val intervalMs: Long = 1000L,
  val idleFade: Boolean = true,
  val edgeSnap: Boolean = true,
  val mixAudio: Boolean = true,
) {
  fun toMap(): Map<String, Any> = mapOf(
    "style" to style,
    "unitMode" to unitMode,
    "intervalMs" to intervalMs.toInt(),
    "idleFade" to idleFade,
    "edgeSnap" to edgeSnap,
    "mixAudio" to mixAudio,
  )
}

data class SpeedSample(
  val downloadBps: Long,
  val uploadBps: Long,
  val linkType: String = "unknown",
  val interfaceName: String = "",
  val sessionRxBytes: Long = 0L,
  val sessionTxBytes: Long = 0L,
  val peakDownloadBps: Long = 0L,
  val peakUploadBps: Long = 0L,
) {
  fun toMap(): Map<String, Any> = mapOf(
    "downloadBps" to downloadBps,
    "uploadBps" to uploadBps,
    "linkType" to linkType,
    "interfaceName" to interfaceName,
    "sessionRxBytes" to sessionRxBytes,
    "sessionTxBytes" to sessionTxBytes,
    "peakDownloadBps" to peakDownloadBps,
    "peakUploadBps" to peakUploadBps,
  )
}

object NetSpeedRuntime {
  private const val PREFS_NAME = "andy_net_speed_overlay_prefs"
  private const val KEY_STYLE = "style"
  private const val KEY_UNIT = "unit_mode"
  private const val KEY_INTERVAL = "interval_ms"
  private const val KEY_IDLE_FADE = "idle_fade"
  private const val KEY_EDGE_SNAP = "edge_snap"
  private const val KEY_MIX_AUDIO = "mix_audio"
  private const val KEY_POS_X = "overlay_x"
  private const val KEY_POS_Y = "overlay_y"

  private val lock = Any()
  @Volatile
  private var configLoaded = false
  @Volatile
  private var currentConfig = OverlayConfigData()
  private var sharedMonitor: NetSpeedMonitor? = null
  @Volatile
  var configChangeListener: ((OverlayConfigData) -> Unit)? = null

  fun getMonitor(context: Context): NetSpeedMonitor {
    synchronized(lock) {
      val existing = sharedMonitor
      if (existing != null) {
        return existing
      }
      val created = NetSpeedMonitor(context.applicationContext)
      sharedMonitor = created
      return created
    }
  }

  fun getConfig(context: Context): OverlayConfigData {
    synchronized(lock) {
      if (!configLoaded) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val style = prefs.getString(KEY_STYLE, "sparkline") ?: "sparkline"
        val unitMode = prefs.getString(KEY_UNIT, "byte") ?: "byte"
        val interval = prefs.getLong(KEY_INTERVAL, 1000L)
        currentConfig = OverlayConfigData(
          style = sanitizeStyle(style),
          unitMode = if (unitMode == "bit") "bit" else "byte",
          intervalMs = sanitizeInterval(interval),
          idleFade = prefs.getBoolean(KEY_IDLE_FADE, true),
          edgeSnap = prefs.getBoolean(KEY_EDGE_SNAP, true),
          mixAudio = prefs.getBoolean(KEY_MIX_AUDIO, true),
        )
        configLoaded = true
      }
      return currentConfig
    }
  }

  fun updateConfig(context: Context, patch: Map<String, Any?>): OverlayConfigData {
    val updated: OverlayConfigData
    synchronized(lock) {
      val base = getConfig(context)
      val style = (patch["style"] as? String)?.let(::sanitizeStyle) ?: base.style
      val unitMode = (patch["unitMode"] as? String)?.let {
        if (it == "bit") "bit" else "byte"
      } ?: base.unitMode
      val intervalRaw = (patch["intervalMs"] as? Number)?.toLong() ?: base.intervalMs
      val idleFade = (patch["idleFade"] as? Boolean) ?: base.idleFade
      val edgeSnap = (patch["edgeSnap"] as? Boolean) ?: base.edgeSnap
      val mixAudio = (patch["mixAudio"] as? Boolean) ?: base.mixAudio

      updated = OverlayConfigData(
        style = style,
        unitMode = unitMode,
        intervalMs = sanitizeInterval(intervalRaw),
        idleFade = idleFade,
        edgeSnap = edgeSnap,
        mixAudio = mixAudio,
      )
      currentConfig = updated
      configLoaded = true

      context.applicationContext
        .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .putString(KEY_STYLE, updated.style)
        .putString(KEY_UNIT, updated.unitMode)
        .putLong(KEY_INTERVAL, updated.intervalMs)
        .putBoolean(KEY_IDLE_FADE, updated.idleFade)
        .putBoolean(KEY_EDGE_SNAP, updated.edgeSnap)
        .putBoolean(KEY_MIX_AUDIO, updated.mixAudio)
        .apply()
    }
    configChangeListener?.invoke(updated)
    return updated
  }

  fun loadPosition(context: Context, defaultX: Int, defaultY: Int): Pair<Int, Int> {
    val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val x = prefs.getInt(KEY_POS_X, defaultX)
    val y = prefs.getInt(KEY_POS_Y, defaultY)
    return Pair(x, y)
  }

  fun savePosition(context: Context, x: Int, y: Int) {
    context.applicationContext
      .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putInt(KEY_POS_X, x)
      .putInt(KEY_POS_Y, y)
      .apply()
  }

  private fun sanitizeStyle(raw: String): String = when (raw) {
    "sparkline", "compact", "minimal" -> raw
    else -> "sparkline"
  }

  private fun sanitizeInterval(raw: Long): Long = when (raw) {
    500L, 1000L, 2000L -> raw
    else -> 1000L
  }
}

class NetSpeedMonitor(private val context: Context? = null) {
  private val lock = Any()
  private var lastRxBytes = -1L
  private var lastTxBytes = -1L
  private var lastSampleAt = 0L
  private var lastSourceKey = ""
  private var sessionRxTotal = 0L
  private var sessionTxTotal = 0L
  private var peakDownload = 0L
  private var peakUpload = 0L
  private val historyPoints = ArrayDeque<Pair<Long, Long>>()

  @Volatile
  var lastSample = SpeedSample(0, 0)
    private set

  fun sample(): SpeedSample {
    synchronized(lock) {
      val now = SystemClock.elapsedRealtime()
      val reading = readPhysicalTrafficBytes()
      val rxBytes = reading.rxBytes
      val txBytes = reading.txBytes

      if (
        lastRxBytes < 0 ||
        lastTxBytes < 0 ||
        rxBytes < 0 ||
        txBytes < 0 ||
        rxBytes < lastRxBytes ||
        txBytes < lastTxBytes ||
        (lastSourceKey.isNotEmpty() && lastSourceKey != reading.sourceKey)
      ) {
        lastRxBytes = rxBytes.coerceAtLeast(0)
        lastTxBytes = txBytes.coerceAtLeast(0)
        lastSampleAt = now
        lastSourceKey = reading.sourceKey
        lastSample = SpeedSample(
          downloadBps = 0,
          uploadBps = 0,
          linkType = reading.linkType,
          interfaceName = reading.interfaceName,
          sessionRxBytes = sessionRxTotal,
          sessionTxBytes = sessionTxTotal,
          peakDownloadBps = peakDownload,
          peakUploadBps = peakUpload,
        )
        return lastSample
      }

      val elapsedMs = (now - lastSampleAt).coerceAtLeast(1)
      val deltaRx = (rxBytes - lastRxBytes).coerceAtLeast(0)
      val deltaTx = (txBytes - lastTxBytes).coerceAtLeast(0)
      val downloadBps = (deltaRx * 1000L) / elapsedMs
      val uploadBps = (deltaTx * 1000L) / elapsedMs

      sessionRxTotal += deltaRx
      sessionTxTotal += deltaTx
      if (downloadBps > peakDownload) peakDownload = downloadBps
      if (uploadBps > peakUpload) peakUpload = uploadBps

      lastRxBytes = rxBytes
      lastTxBytes = txBytes
      lastSampleAt = now
      lastSourceKey = reading.sourceKey

      historyPoints.addLast(Pair(downloadBps, uploadBps))
      while (historyPoints.size > MAX_HISTORY) {
        historyPoints.removeFirst()
      }

      lastSample = SpeedSample(
        downloadBps = downloadBps,
        uploadBps = uploadBps,
        linkType = reading.linkType,
        interfaceName = reading.interfaceName,
        sessionRxBytes = sessionRxTotal,
        sessionTxBytes = sessionTxTotal,
        peakDownloadBps = peakDownload,
        peakUploadBps = peakUpload,
      )
      return lastSample
    }
  }

  fun recentHistory(): List<Pair<Long, Long>> {
    synchronized(lock) {
      return historyPoints.toList()
    }
  }

  fun resetSession() {
    synchronized(lock) {
      sessionRxTotal = 0L
      sessionTxTotal = 0L
      peakDownload = 0L
      peakUpload = 0L
      historyPoints.clear()
      lastSample = lastSample.copy(
        sessionRxBytes = 0L,
        sessionTxBytes = 0L,
        peakDownloadBps = 0L,
        peakUploadBps = 0L,
      )
    }
  }

  private data class TrafficReading(
    val rxBytes: Long,
    val txBytes: Long,
    val linkType: String,
    val interfaceName: String,
    val sourceKey: String,
  )

  private fun readPhysicalTrafficBytes(): TrafficReading {
    val cm = context?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    var detectedLink = "unknown"
    var detectedIface = ""

    if (cm != null) {
      val physicalInterfaces = linkedSetOf<String>()
      val activeNet = runCatching { cm.activeNetwork }.getOrNull()
      val candidateNets = mutableListOf<android.net.Network>()
      if (activeNet != null) {
        candidateNets.add(activeNet)
      }
      @Suppress("DEPRECATION")
      runCatching { cm.allNetworks }.getOrNull()?.forEach { net ->
        if (net != activeNet) {
          candidateNets.add(net)
        }
      }

      for (net in candidateNets) {
        val caps = runCatching { cm.getNetworkCapabilities(net) }.getOrNull() ?: continue
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
          continue
        }
        val linkKind = when {
          caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
          caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
          caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
          else -> null
        } ?: continue

        val iface = runCatching { cm.getLinkProperties(net)?.interfaceName }.getOrNull().orEmpty()
        if (detectedLink == "unknown") {
          detectedLink = linkKind
          detectedIface = iface
        }
        if (iface.isNotBlank() && !iface.startsWith("tun") && !iface.startsWith("lo")) {
          physicalInterfaces.add(iface)
        }
      }

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && physicalInterfaces.isNotEmpty()) {
        var rxSum = 0L
        var txSum = 0L
        var valid = true
        for (iface in physicalInterfaces) {
          val rx = TrafficStats.getRxBytes(iface)
          val tx = TrafficStats.getTxBytes(iface)
          if (rx == TrafficStats.UNSUPPORTED.toLong() || tx == TrafficStats.UNSUPPORTED.toLong()) {
            valid = false
            break
          }
          rxSum += rx
          txSum += tx
        }
        if (valid && (rxSum > 0L || txSum > 0L)) {
          val key = "iface:${physicalInterfaces.joinToString(",")}"
          return TrafficReading(
            rxBytes = rxSum,
            txBytes = txSum,
            linkType = detectedLink,
            interfaceName = detectedIface.ifBlank { physicalInterfaces.first() },
            sourceKey = key,
          )
        }
      }
    }

    val totalRx = TrafficStats.getTotalRxBytes()
    val totalTx = TrafficStats.getTotalTxBytes()
    return TrafficReading(
      rxBytes = totalRx,
      txBytes = totalTx,
      linkType = detectedLink,
      interfaceName = detectedIface,
      sourceKey = "total",
    )
  }

  companion object {
    private const val MAX_HISTORY = 30
  }
}

object NetSpeedFormatter {
  fun format(bytesPerSecond: Long, unitMode: String = "byte"): String {
    val safeBps = bytesPerSecond.coerceAtLeast(0L)
    if (unitMode == "bit") {
      val bitsPerSecond = safeBps * 8.0
      if (bitsPerSecond < 1000.0) {
        return "${bitsPerSecond.toLong()} bps"
      }
      val kbps = bitsPerSecond / 1000.0
      if (kbps < 1000.0) {
        return String.format(Locale.US, "%.1f Kbps", kbps)
      }
      val mbps = kbps / 1000.0
      if (mbps < 1000.0) {
        return String.format(Locale.US, "%.1f Mbps", mbps)
      }
      return String.format(Locale.US, "%.2f Gbps", mbps / 1000.0)
    }

    if (safeBps < 1024L) {
      return "$safeBps B/s"
    }
    val kb = safeBps / 1024.0
    if (kb < 1024.0) {
      return String.format(Locale.US, "%.1f KB/s", kb)
    }
    val mb = kb / 1024.0
    if (mb < 1024.0) {
      return String.format(Locale.US, "%.1f MB/s", mb)
    }
    return String.format(Locale.US, "%.2f GB/s", mb / 1024.0)
  }

  fun formatTotal(bytes: Long): String {
    val safe = bytes.coerceAtLeast(0L)
    if (safe < 1024L) {
      return "$safe B"
    }
    val kb = safe / 1024.0
    if (kb < 1024.0) {
      return String.format(Locale.US, "%.1f KB", kb)
    }
    val mb = kb / 1024.0
    if (mb < 1024.0) {
      return String.format(Locale.US, "%.1f MB", mb)
    }
    return String.format(Locale.US, "%.2f GB", mb / 1024.0)
  }
}
