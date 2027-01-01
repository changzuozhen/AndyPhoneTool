package expo.modules.perfhudoverlay

import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.lang.ref.WeakReference
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

class PerfHudOverlayController {
  private val mainHandler = Handler(Looper.getMainLooper())
  private val sampler = PerfHudMetricsSampler()
  private val alertTracker = PerfHudAlertTracker()

  private var config = PerfHudConfig()
  @Volatile
  private var running = false

  private var hostActivityRef: WeakReference<Activity>? = null
  private var hudView: PerfHudOverlayView? = null
  private var appContext: Context? = null
  private var tickRunnable: Runnable? = null

  private var customEdge = "left"
  private var customYRatio = 0.08f
  private var insetTop = 0
  private var insetBottom = 0
  private var insetLeft = 0
  private var insetRight = 0
  private var lastTapAt = 0L

  var onConfigChanged: ((Map<String, Any?>) -> Unit)? = null
  var onPerfAnomaly: ((Map<String, Any?>) -> Unit)? = null

  fun configure(raw: Map<String, Any?>, activity: Activity?, context: Context?) {
    if (context != null) appContext = context.applicationContext
    mainHandler.post {
      val prevInterval = config.intervalMs
      config = PerfHudConfig.fromMap(raw, config)
      if (running) {
        if (activity != null) ensureAttached(activity)
        applyLayoutParams()
        tickSampleAndRender()
        if (prevInterval != config.intervalMs) restartLoop()
      }
    }
  }

  fun start(raw: Map<String, Any?>?, activity: Activity?, context: Context?) {
    if (context != null) appContext = context.applicationContext
    loadPosIfNeeded(context ?: activity)
    mainHandler.post {
      if (raw != null) {
        config = PerfHudConfig.fromMap(raw, config)
      }
      running = true
      if (activity != null) {
        ensureAttached(activity)
        sampler.startFrameTracking(activity)
      }
      applyLayoutParams()
      tickSampleAndRender()
      restartLoop()
    }
  }

  fun stop() {
    mainHandler.post {
      running = false
      stopLoop()
      sampler.stopFrameTracking()
      alertTracker.reset()
      detachView()
    }
  }

  fun onActivityForeground(activity: Activity) {
    appContext = activity.applicationContext
    loadPosIfNeeded(activity)
    mainHandler.post {
      if (!running) return@post
      ensureAttached(activity)
      sampler.startFrameTracking(activity)
      applyLayoutParams()
      tickSampleAndRender()
      restartLoop()
    }
  }

  fun onActivityBackground() {
    mainHandler.post {
      if (!running) return@post
      stopLoop()
      sampler.stopFrameTracking()
    }
  }

  fun onActivityDestroy(activity: Activity) {
    mainHandler.post {
      if (hostActivityRef?.get() === activity) {
        stopLoop()
        sampler.stopFrameTracking()
        detachView()
      }
    }
  }

  fun isRunning(): Boolean = running

  fun getSnapshot(): Map<String, Any?> = sampler.getLatestSample().toMap(running)

  fun setContextLabel(label: String?) {
    sampler.setContextLabel(label)
  }

  private fun ensureAttached(activity: Activity) {
    if (activity.isFinishing || activity.isDestroyed) return
    val decor = activity.window?.decorView as? FrameLayout ?: return
    val existing = hudView
    if (hostActivityRef?.get() === activity && existing != null && existing.parent === decor) {
      existing.bringToFront()
      return
    }
    detachView()
    hostActivityRef = WeakReference(activity)

    val view = PerfHudOverlayView(activity)
    attachGestures(view, decor)

    ViewCompat.setOnApplyWindowInsetsListener(decor) { v, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      insetTop = bars.top
      insetBottom = bars.bottom
      insetLeft = bars.left
      insetRight = bars.right
      if (running) applyLayoutParams()
      ViewCompat.onApplyWindowInsets(v, insets)
    }
    val currentInsets = ViewCompat.getRootWindowInsets(decor)
    if (currentInsets != null) {
      val bars = currentInsets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      insetTop = bars.top
      insetBottom = bars.bottom
      insetLeft = bars.left
      insetRight = bars.right
    }

    decor.addView(view, FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT))
    view.bringToFront()
    hudView = view
  }

  private fun detachView() {
    val view = hudView
    if (view != null) {
      (view.parent as? ViewGroup)?.removeView(view)
    }
    hudView = null
    hostActivityRef = null
  }

  private fun attachGestures(view: PerfHudOverlayView, decor: FrameLayout) {
    val touchSlop = ViewConfiguration.get(view.context).scaledTouchSlop
    var downRawX = 0f
    var downRawY = 0f
    var startLeft = 0f
    var startTop = 0f
    var dragging = false

    view.setOnTouchListener { v, event ->
      if (config.passThrough) return@setOnTouchListener false
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downRawX = event.rawX
          downRawY = event.rawY
          startLeft = v.x
          startTop = v.y
          dragging = false
          true
        }
        MotionEvent.ACTION_MOVE -> {
          if (config.layout == "strip") return@setOnTouchListener true
          val dx = event.rawX - downRawX
          val dy = event.rawY - downRawY
          if (!dragging && hypot(dx.toDouble(), dy.toDouble()) > touchSlop) {
            dragging = true
          }
          if (dragging) {
            val margin = dp(v.context, 8f)
            val minX = insetLeft + margin
            val maxX = max(minX, decor.width - insetRight - margin - v.width)
            val minY = insetTop + margin
            val maxY = max(minY, decor.height - insetBottom - margin - v.height)
            v.x = min(maxX, max(minX, startLeft + dx))
            v.y = min(maxY, max(minY, startTop + dy))
          }
          true
        }
        MotionEvent.ACTION_UP -> {
          if (dragging && config.layout != "strip") {
            val centerX = v.x + v.width / 2f
            customEdge = if (centerX >= decor.width / 2f) "right" else "left"
            val margin = dp(v.context, 8f)
            val minY = insetTop + margin
            val maxY = max(minY, decor.height - insetBottom - margin - v.height)
            val span = max(1f, maxY - minY)
            customYRatio = min(1f, max(0f, (v.y - minY) / span))
            savePos(v.context)
            applyLayoutParams()
          } else {
            val now = System.currentTimeMillis()
            if (now - lastTapAt < 280L) {
              lastTapAt = 0L
              val order = listOf("pill", "strip", "card")
              val idx = order.indexOf(config.layout).coerceAtLeast(0)
              val nextLayout = order[(idx + 1) % order.size]
              config = config.copy(layout = nextLayout)
              applyLayoutParams()
              tickSampleAndRender()
              onConfigChanged?.invoke(mapOf("layout" to nextLayout))
            } else {
              lastTapAt = now
              if (config.layout != "strip") {
                val nextLayout = if (config.layout == "card") "pill" else "card"
                config = config.copy(layout = nextLayout)
                applyLayoutParams()
                tickSampleAndRender()
                onConfigChanged?.invoke(mapOf("layout" to nextLayout))
              }
            }
          }
          true
        }
        else -> false
      }
    }
  }

  private fun applyLayoutParams() {
    val view = hudView ?: return
    val decor = view.parent as? FrameLayout ?: return
    val ctx = view.context
    val margin = dp(ctx, 8f).toInt()

    view.isClickable = !config.passThrough
    view.isFocusable = false

    val lp = view.layoutParams as? FrameLayout.LayoutParams
      ?: FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT)

    if (view.isCollapsedToDot) {
      val dotSize = dp(ctx, 22f).toInt()
      lp.width = dotSize
      lp.height = dotSize
      lp.gravity = (if (customEdge == "right") Gravity.END else Gravity.START) or Gravity.TOP
      lp.leftMargin = insetLeft + margin
      lp.rightMargin = insetRight + margin
      val minY = insetTop + margin
      val maxY = max(minY, decor.height - insetBottom - margin - dotSize)
      lp.topMargin = (minY + (maxY - minY) * customYRatio).toInt()
      lp.bottomMargin = 0
      view.translationX = 0f
      view.translationY = 0f
      view.layoutParams = lp
    } else if (config.layout == "strip") {
      lp.width = FrameLayout.LayoutParams.MATCH_PARENT
      lp.height = FrameLayout.LayoutParams.WRAP_CONTENT
      lp.gravity = if (config.stripPosition == "bottom") Gravity.BOTTOM else Gravity.TOP
      lp.leftMargin = insetLeft + margin
      lp.rightMargin = insetRight + margin
      lp.topMargin = insetTop + dp(ctx, 2f).toInt()
      lp.bottomMargin = insetBottom + dp(ctx, 4f).toInt()
      view.translationX = 0f
      view.translationY = 0f
      view.layoutParams = lp
    } else {
      val isCard = config.layout == "card" && !config.onlyShowOnAlert
      val maxWidth = max(dp(ctx, 140f).toInt(), decor.width - insetLeft - insetRight - margin * 2)
      lp.width = if (isCard) {
        min(maxWidth, dp(ctx, when (config.size) { "lg" -> 316f; "sm" -> 250f; else -> 284f }).toInt())
      } else {
        FrameLayout.LayoutParams.WRAP_CONTENT
      }
      lp.height = FrameLayout.LayoutParams.WRAP_CONTENT
      lp.gravity = (if (customEdge == "right") Gravity.END else Gravity.START) or Gravity.TOP
      lp.leftMargin = insetLeft + margin
      lp.rightMargin = insetRight + margin
      val extraH = if (view.activeAlertCount > 0) 16f else 0f
      val estH = dp(ctx, (if (isCard) 54f else 30f) + extraH).toInt()
      val minY = insetTop + margin
      val maxY = max(minY, decor.height - insetBottom - margin - estH)
      lp.topMargin = (minY + (maxY - minY) * customYRatio).toInt()
      lp.bottomMargin = 0
      view.translationX = 0f
      view.translationY = 0f
      view.layoutParams = lp
    }
    view.bringToFront()
  }

  private fun restartLoop() {
    stopLoop()
    val runnable = object : Runnable {
      override fun run() {
        if (!running) return
        tickSampleAndRender()
        mainHandler.postDelayed(this, config.intervalMs.toLong())
      }
    }
    tickRunnable = runnable
    mainHandler.postDelayed(runnable, config.intervalMs.toLong())
  }

  private fun stopLoop() {
    tickRunnable?.let { mainHandler.removeCallbacks(it) }
    tickRunnable = null
  }

  private fun tickSampleAndRender() {
    val ctx = appContext ?: hostActivityRef?.get()?.applicationContext ?: return
    val view = hudView
    val prevCollapsed = view?.isCollapsedToDot ?: false
    val prevAlertCount = view?.activeAlertCount ?: 0
    val bundle = sampler.collect(ctx)
    val (effectiveSeverities, anomalies) = alertTracker.evaluate(
      metrics = config.metrics,
      sample = bundle.sample,
      highlightEnabled = config.autoWarnHighlight,
    )
    for (anomaly in anomalies) {
      onPerfAnomaly?.invoke(anomaly)
    }
    view?.apply(config, bundle, effectiveSeverities)
    if (view != null && (prevCollapsed != view.isCollapsedToDot || prevAlertCount != view.activeAlertCount)) {
      applyLayoutParams()
    }
  }

  private fun loadPosIfNeeded(context: Context?) {
    val ctx = context ?: return
    val sp = ctx.getSharedPreferences("andy_perf_hud_pos_v1", Context.MODE_PRIVATE)
    customEdge = sp.getString("edge", "left")?.takeIf { it == "left" || it == "right" } ?: "left"
    customYRatio = sp.getFloat("yRatio", 0.08f).coerceIn(0f, 1f)
  }

  private fun savePos(context: Context) {
    context.getSharedPreferences("andy_perf_hud_pos_v1", Context.MODE_PRIVATE)
      .edit()
      .putString("edge", customEdge)
      .putFloat("yRatio", customYRatio)
      .apply()
  }

  private fun dp(context: Context, v: Float): Float =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, context.resources.displayMetrics)
}
