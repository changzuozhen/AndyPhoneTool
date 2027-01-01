package expo.modules.perfhudoverlay

import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.lang.ref.WeakReference
import kotlin.math.abs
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
  private var isDragging = false
  private var isSnapping = false
  private var decorLayoutListener: View.OnLayoutChangeListener? = null
  private var lastDecorW = 0
  private var lastDecorH = 0
  private var pendingLayoutApply = false

  var onConfigChanged: ((Map<String, Any?>) -> Unit)? = null
  var onPerfAnomaly: ((Map<String, Any?>) -> Unit)? = null

  fun configure(raw: Map<String, Any?>, activity: Activity?, context: Context?) {
    if (context != null) appContext = context.applicationContext
    mainHandler.post {
      val prevInterval = config.intervalMs
      config = PerfHudConfig.fromMap(raw, config)
      if (running) {
        if (activity != null) ensureAttached(activity)
        if (!isDragging && !isSnapping) {
          applyLayoutParams()
        } else {
          pendingLayoutApply = true
        }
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
      if (running) {
        if (!isDragging && !isSnapping) applyLayoutParams() else pendingLayoutApply = true
      }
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

    lastDecorW = decor.width
    lastDecorH = decor.height
    val layoutListener = View.OnLayoutChangeListener { _, left, top, right, bottom, _, _, _, _ ->
      val newW = right - left
      val newH = bottom - top
      if (newW > 0 && newH > 0 && (newW != lastDecorW || newH != lastDecorH)) {
        lastDecorW = newW
        lastDecorH = newH
        if (running) {
          if (!isDragging && !isSnapping) applyLayoutParams() else pendingLayoutApply = true
        }
      }
    }
    decor.addOnLayoutChangeListener(layoutListener)
    decorLayoutListener = layoutListener

    decor.addView(view, FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT))
    view.bringToFront()
    hudView = view
  }

  private fun detachView() {
    val view = hudView
    if (view != null) {
      view.animate().cancel()
      val parent = view.parent as? ViewGroup
      decorLayoutListener?.let { parent?.removeOnLayoutChangeListener(it) }
      parent?.removeView(view)
    }
    decorLayoutListener = null
    isDragging = false
    isSnapping = false
    pendingLayoutApply = false
    lastDecorW = 0
    lastDecorH = 0
    hudView = null
    hostActivityRef = null
  }

  private fun attachGestures(view: PerfHudOverlayView, decor: FrameLayout) {
    val touchSlop = ViewConfiguration.get(view.context).scaledTouchSlop
    val flingVelocityThreshold = dp(view.context, 420f)
    var downRawX = 0f
    var downRawY = 0f
    var startLeft = 0f
    var startTop = 0f
    var dragging = false
    var interruptedSnap = false
    var velocityTracker: VelocityTracker? = null

    fun finishDragSnap(v: PerfHudOverlayView, vx: Float) {
      if (decor.width <= 0 || decor.height <= 0) {
        pendingLayoutApply = true
        return
      }
      val margin = dp(v.context, 8f)
      val minX = insetLeft + margin
      val maxX = max(minX, decor.width - insetRight - margin - v.width)
      val midX = (insetLeft + (decor.width - insetRight)) / 2f
      val centerX = v.x + v.width / 2f
      customEdge = when {
        abs(vx) > flingVelocityThreshold -> if (vx > 0f) "right" else "left"
        centerX >= midX -> "right"
        else -> "left"
      }
      val minY = insetTop + margin
      val maxY = max(minY, decor.height - insetBottom - margin - v.height)
      val span = max(1f, maxY - minY)
      val targetY = min(maxY, max(minY, v.y))
      customYRatio = min(1f, max(0f, (targetY - minY) / span))
      val targetX = if (customEdge == "right") maxX else minX
      savePos(v.context)

      v.animate().cancel()
      isSnapping = true
      v.animate()
        .x(targetX)
        .y(targetY)
        .setDuration(220L)
        .setInterpolator(DecelerateInterpolator(1.8f))
        .withEndAction {
          isSnapping = false
          if (running && !isDragging && hudView === v) {
            pendingLayoutApply = false
            applyLayoutParams()
          }
        }
        .start()
    }

    view.setOnTouchListener { v, event ->
      if (config.passThrough) return@setOnTouchListener false
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          interruptedSnap = isSnapping
          v.animate().cancel()
          isSnapping = false
          downRawX = event.rawX
          downRawY = event.rawY
          startLeft = v.x
          startTop = v.y
          dragging = false
          isDragging = false
          velocityTracker?.recycle()
          velocityTracker = VelocityTracker.obtain().also { it.addMovement(event) }
          decor.requestDisallowInterceptTouchEvent(true)
          true
        }
        MotionEvent.ACTION_MOVE -> {
          velocityTracker?.addMovement(event)
          if (config.layout == "strip") return@setOnTouchListener true
          val dx = event.rawX - downRawX
          val dy = event.rawY - downRawY
          if (!dragging && hypot(dx.toDouble(), dy.toDouble()) > touchSlop) {
            dragging = true
            isDragging = true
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
          decor.requestDisallowInterceptTouchEvent(false)
          val vx = velocityTracker?.let {
            it.addMovement(event)
            it.computeCurrentVelocity(1000)
            it.xVelocity
          } ?: 0f
          velocityTracker?.recycle()
          velocityTracker = null

          val wasDragging = dragging
          val wasInterruptedSnap = interruptedSnap
          dragging = false
          isDragging = false
          interruptedSnap = false

          if (wasDragging && config.layout != "strip") {
            finishDragSnap(v as PerfHudOverlayView, vx)
          } else {
            val now = System.currentTimeMillis()
            if (now - lastTapAt < 280L) {
              lastTapAt = 0L
              val order = listOf("pill", "strip", "card")
              val idx = order.indexOf(config.layout).coerceAtLeast(0)
              val nextLayout = order[(idx + 1) % order.size]
              config = config.copy(layout = nextLayout)
              pendingLayoutApply = false
              applyLayoutParams()
              tickSampleAndRender()
              onConfigChanged?.invoke(mapOf("layout" to nextLayout))
            } else {
              lastTapAt = now
              if (config.layout != "strip") {
                val nextLayout = if (config.layout == "card") "pill" else "card"
                config = config.copy(layout = nextLayout)
                pendingLayoutApply = false
                applyLayoutParams()
                tickSampleAndRender()
                onConfigChanged?.invoke(mapOf("layout" to nextLayout))
              } else if (wasInterruptedSnap || pendingLayoutApply) {
                pendingLayoutApply = false
                applyLayoutParams()
              }
            }
          }
          true
        }
        MotionEvent.ACTION_CANCEL -> {
          decor.requestDisallowInterceptTouchEvent(false)
          velocityTracker?.recycle()
          velocityTracker = null
          val wasDragging = dragging
          val wasInterruptedSnap = interruptedSnap
          dragging = false
          isDragging = false
          interruptedSnap = false
          if (wasDragging && config.layout != "strip") {
            finishDragSnap(v as PerfHudOverlayView, 0f)
          } else if (wasInterruptedSnap || pendingLayoutApply) {
            pendingLayoutApply = false
            applyLayoutParams()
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
    if (decor.width <= 0 || decor.height <= 0) {
      decor.post {
        if (running && !isDragging && !isSnapping && hudView === view) {
          applyLayoutParams()
        }
      }
      return
    }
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
        min(maxWidth, dp(ctx, when (config.size) { "lg" -> 352f; "sm" -> 276f; else -> 318f }).toInt())
      } else {
        FrameLayout.LayoutParams.WRAP_CONTENT
      }
      lp.height = FrameLayout.LayoutParams.WRAP_CONTENT
      lp.gravity = (if (customEdge == "right") Gravity.END else Gravity.START) or Gravity.TOP
      lp.leftMargin = insetLeft + margin
      lp.rightMargin = insetRight + margin
      val extraH = if (view.activeAlertCount > 0) 18f else 0f
      val estH = dp(ctx, (if (isCard) 64f else 30f) + extraH).toInt()
      val effectiveH = if (view.height > 0) view.height else estH
      val minY = insetTop + margin
      val maxY = max(minY, decor.height - insetBottom - margin - effectiveH)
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
      if (!isDragging && !isSnapping) {
        applyLayoutParams()
      } else {
        pendingLayoutApply = true
      }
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
