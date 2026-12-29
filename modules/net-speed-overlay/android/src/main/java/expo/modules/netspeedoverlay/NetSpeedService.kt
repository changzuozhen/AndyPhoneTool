package expo.modules.netspeedoverlay

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationCompat

class NetSpeedService : Service() {
  private val handler = Handler(Looper.getMainLooper())
  private var overlayManager: NetSpeedOverlayManager? = null
  private var lastNotificationUpdateAt = 0L

  private val pollRunnable = object : Runnable {
    override fun run() {
      val config = NetSpeedRuntime.getConfig(this@NetSpeedService)
      val monitor = NetSpeedRuntime.getMonitor(this@NetSpeedService)
      val sample = monitor.sample()
      updateLastSample(sample)
      overlayManager?.updateSpeed(sample, monitor.recentHistory())

      val now = SystemClock.elapsedRealtime()
      if (now - lastNotificationUpdateAt >= 1000L) {
        lastNotificationUpdateAt = now
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        manager.notify(NOTIFICATION_ID, buildNotification(sample, config))
      }

      handler.postDelayed(this, config.intervalMs)
    }
  }

  override fun onCreate() {
    super.onCreate()
    try {
      val initialConfig = NetSpeedRuntime.getConfig(this)
      createNotificationChannel()
      startAsForeground(SpeedSample(0, 0), initialConfig)
      overlayManager = NetSpeedOverlayManager(this) { newStyle ->
        val updated = NetSpeedRuntime.updateConfig(this, mapOf("style" to newStyle))
        overlayManager?.applyConfig(updated)
      }.also { it.show(initialConfig) }

      NetSpeedRuntime.configChangeListener = { updated ->
        handler.post {
          overlayManager?.applyConfig(updated)
          handler.removeCallbacks(pollRunnable)
          handler.post(pollRunnable)
        }
      }

      isActive = true
      handler.post(pollRunnable)
    } catch (error: RuntimeException) {
      isActive = false
      Log.e(TAG, "Unable to start network speed overlay", error)
      stopSelf()
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_STOP -> {
        stopSelf()
        return START_NOT_STICKY
      }
    }
    return START_STICKY
  }

  override fun onDestroy() {
    isActive = false
    NetSpeedRuntime.configChangeListener = null
    handler.removeCallbacksAndMessages(null)
    overlayManager?.hide()
    overlayManager = null
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private fun startAsForeground(sample: SpeedSample, config: OverlayConfigData) {
    val notification = buildNotification(sample, config)

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(
        NOTIFICATION_ID,
        notification,
        ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
      )
    } else {
      @Suppress("DEPRECATION")
      startForeground(NOTIFICATION_ID, notification)
    }
  }

  private fun buildNotification(sample: SpeedSample, config: OverlayConfigData): Notification {
    val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }

    val pendingIntent = PendingIntent.getActivity(
      this,
      0,
      launchIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val stopIntent = Intent(this, NetSpeedService::class.java).apply {
      action = ACTION_STOP
    }
    val stopPendingIntent = PendingIntent.getService(
      this,
      1,
      stopIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val dl = NetSpeedFormatter.format(sample.downloadBps, config.unitMode)
    val ul = NetSpeedFormatter.format(sample.uploadBps, config.unitMode)
    val totalDl = NetSpeedFormatter.formatTotal(sample.sessionRxBytes)
    val totalUl = NetSpeedFormatter.formatTotal(sample.sessionTxBytes)

    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setContentTitle("↓ $dl  ·  ↑ $ul")
      .setContentText("本次累计 ↓$totalDl / ↑$totalUl")
      .setSmallIcon(android.R.drawable.stat_sys_download_done)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setContentIntent(pendingIntent)
      .addAction(android.R.drawable.ic_menu_close_clear_cancel, "停止", stopPendingIntent)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .build()
  }

  private fun createNotificationChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      return
    }

    val channel = NotificationChannel(
      CHANNEL_ID,
      "网速悬浮窗",
      NotificationManager.IMPORTANCE_LOW,
    ).apply {
      description = "网速悬浮窗前台服务通知"
      setShowBadge(false)
    }

    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    manager.createNotificationChannel(channel)
  }

  companion object {
    private const val TAG = "NetSpeedOverlay"
    private const val CHANNEL_ID = "net_speed_overlay"
    private const val NOTIFICATION_ID = 0x4E53
    private const val ACTION_STOP = "expo.modules.netspeedoverlay.action.STOP"

    @Volatile
    var isActive: Boolean = false
      private set

    @Volatile
    var lastSampleSnapshot: SpeedSample = SpeedSample(0, 0)
      private set

    fun updateLastSample(sample: SpeedSample) {
      lastSampleSnapshot = sample
    }
  }
}
