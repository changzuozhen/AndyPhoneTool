package expo.modules.netspeedoverlay

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.SystemClock
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.abs
import kotlin.math.max

class NetSpeedOverlayManager(
  private val context: Context,
  private val onStyleCycled: ((String) -> Unit)? = null,
) {
  private val windowManager = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
  private var container: LinearLayout? = null
  private var linkBadgeView: TextView? = null
  private var downloadView: TextView? = null
  private var speedSpacerView: View? = null
  private var uploadView: TextView? = null
  private var totalView: TextView? = null
  private var sparklineView: SparklineView? = null
  private var layoutParams: WindowManager.LayoutParams? = null
  private var snapAnimator: ValueAnimator? = null

  private var currentConfig = OverlayConfigData()
  private var idleStreak = 0
  private var isDimmed = false

  fun show(config: OverlayConfigData) {
    currentConfig = config
    if (container != null) {
      applyConfig(config)
      return
    }

    val badge = TextView(context).apply {
      text = "NET"
      setTextColor(Color.parseColor("#FFB347"))
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 9f)
      typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
      setPadding(dp(5), dp(1), dp(5), dp(1))
      background = GradientDrawable().apply {
        setColor(Color.parseColor("#242833"))
        cornerRadius = dp(5).toFloat()
      }
    }

    val download = createSpeedText("↓ --", Color.parseColor("#4ADE80"), 11f)
    val speedSpacer = View(context).apply {
      layoutParams = LinearLayout.LayoutParams(dp(6), 1)
    }
    val upload = createSpeedText("↑ --", Color.parseColor("#4DA3FF"), 11f)
    val total = createSpeedText("Σ 0 B", Color.parseColor("#9CA3AF"), 9f)
    val sparkline = SparklineView(context).apply {
      layoutParams = LinearLayout.LayoutParams(dp(44), dp(20)).apply {
        marginStart = dp(6)
      }
    }

    linkBadgeView = badge
    downloadView = download
    speedSpacerView = speedSpacer
    uploadView = upload
    totalView = total
    sparklineView = sparkline

    val speedColumn = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_VERTICAL
      val rowTop = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        addView(download)
        addView(speedSpacer)
        addView(upload)
      }
      addView(rowTop)
      addView(total)
    }

    val overlay = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      val paddingH = dp(7)
      val paddingV = dp(5)
      setPadding(paddingH, paddingV, paddingH, paddingV)
      background = GradientDrawable().apply {
        setColor(Color.parseColor("#EB141822"))
        cornerRadius = dp(10).toFloat()
        setStroke(dp(1), Color.parseColor("#2E3340"))
      }
      addView(badge, LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.WRAP_CONTENT,
        LinearLayout.LayoutParams.WRAP_CONTENT,
      ).apply {
        marginEnd = dp(6)
      })
      addView(speedColumn)
      addView(sparkline)
    }

    val (savedX, savedY) = NetSpeedRuntime.loadPosition(context, dp(16), dp(120))
    val screen = screenBounds()

    val params = WindowManager.LayoutParams(
      WindowManager.LayoutParams.WRAP_CONTENT,
      WindowManager.LayoutParams.WRAP_CONTENT,
      overlayType(),
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
        WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
      PixelFormat.TRANSLUCENT,
    ).apply {
      gravity = Gravity.TOP or Gravity.START
      x = savedX.coerceIn(dp(8), max(dp(8), screen.first - dp(104)))
      y = savedY.coerceIn(dp(28), max(dp(28), screen.second - dp(56)))
    }

    overlay.setOnTouchListener(createTouchListener(params, overlay))
    windowManager.addView(overlay, params)
    container = overlay
    layoutParams = params

    applyStyleVisibility(config.style)
  }

  fun applyConfig(config: OverlayConfigData) {
    currentConfig = config
    applyStyleVisibility(config.style)
    if (!config.idleFade && isDimmed) {
      isDimmed = false
      container?.animate()?.alpha(1.0f)?.setDuration(180L)?.start()
    }
  }

  fun updateSpeed(sample: SpeedSample, history: List<Pair<Long, Long>>) {
    val unitMode = currentConfig.unitMode
    val dlText = "↓ ${NetSpeedFormatter.format(sample.downloadBps, unitMode)}"
    val ulText = "↑ ${NetSpeedFormatter.format(sample.uploadBps, unitMode)}"

    linkBadgeView?.text = when (sample.linkType) {
      "wifi" -> "Wi-Fi"
      "cellular" -> "CELL"
      "ethernet" -> "ETH"
      else -> "NET"
    }

    downloadView?.text = dlText
    uploadView?.text = ulText
    totalView?.text = "Σ ↓${NetSpeedFormatter.formatTotal(sample.sessionRxBytes)} ↑${NetSpeedFormatter.formatTotal(sample.sessionTxBytes)}"
    sparklineView?.setSamples(history)

    val idle = sample.downloadBps < 1024L && sample.uploadBps < 1024L
    if (idle) {
      idleStreak += 1
    } else {
      idleStreak = 0
    }

    val shouldDim = currentConfig.idleFade && idleStreak >= 4
    if (shouldDim != isDimmed) {
      isDimmed = shouldDim
      container?.animate()?.alpha(if (shouldDim) 0.48f else 1.0f)?.setDuration(240L)?.start()
    }
  }

  fun hide() {
    snapAnimator?.cancel()
    snapAnimator = null
    val overlay = container ?: return
    try {
      windowManager.removeView(overlay)
    } catch (_: IllegalArgumentException) {
    } finally {
      container = null
      linkBadgeView = null
      downloadView = null
      speedSpacerView = null
      uploadView = null
      totalView = null
      sparklineView = null
      layoutParams = null
    }
  }

  private fun applyStyleVisibility(style: String) {
    when (style) {
      "minimal" -> {
        container?.setPadding(dp(6), dp(4), dp(6), dp(4))
        linkBadgeView?.visibility = View.GONE
        speedSpacerView?.visibility = View.GONE
        uploadView?.visibility = View.GONE
        totalView?.visibility = View.GONE
        sparklineView?.visibility = View.GONE
      }
      "compact" -> {
        container?.setPadding(dp(7), dp(5), dp(7), dp(5))
        linkBadgeView?.visibility = View.VISIBLE
        speedSpacerView?.visibility = View.VISIBLE
        uploadView?.visibility = View.VISIBLE
        totalView?.visibility = View.GONE
        sparklineView?.visibility = View.GONE
      }
      else -> {
        container?.setPadding(dp(7), dp(5), dp(7), dp(5))
        linkBadgeView?.visibility = View.VISIBLE
        speedSpacerView?.visibility = View.VISIBLE
        uploadView?.visibility = View.VISIBLE
        totalView?.visibility = View.VISIBLE
        sparklineView?.visibility = View.VISIBLE
      }
    }
  }

  private fun createSpeedText(text: String, color: Int, sp: Float): TextView {
    return TextView(context).apply {
      this.text = text
      setTextColor(color)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, sp)
      typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
      fontFeatureSettings = "tnum"
    }
  }

  private fun createTouchListener(
    params: WindowManager.LayoutParams,
    overlay: View,
  ): View.OnTouchListener {
    val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
    var initialX = 0
    var initialY = 0
    var initialTouchX = 0f
    var initialTouchY = 0f
    var moved = false
    var lastTapAt = 0L

    return View.OnTouchListener { _, event ->
      when (event.action) {
        MotionEvent.ACTION_DOWN -> {
          snapAnimator?.cancel()
          initialX = params.x
          initialY = params.y
          initialTouchX = event.rawX
          initialTouchY = event.rawY
          moved = false
          if (isDimmed) {
            isDimmed = false
            overlay.animate().alpha(1.0f).setDuration(120L).start()
          }
          true
        }

        MotionEvent.ACTION_MOVE -> {
          val dx = event.rawX - initialTouchX
          val dy = event.rawY - initialTouchY
          if (abs(dx) > touchSlop || abs(dy) > touchSlop) {
            moved = true
          }
          val (screenW, screenH) = screenBounds()
          val viewW = overlay.width.takeIf { it > 0 } ?: dp(116)
          val viewH = overlay.height.takeIf { it > 0 } ?: dp(36)
          val maxX = max(dp(8), screenW - viewW - dp(8))
          val maxY = max(dp(28), screenH - viewH - dp(28))
          params.x = (initialX + dx.toInt()).coerceIn(dp(8), maxX)
          params.y = (initialY + dy.toInt()).coerceIn(dp(28), maxY)
          if (overlay.isAttachedToWindow) {
            windowManager.updateViewLayout(overlay, params)
          }
          true
        }

        MotionEvent.ACTION_UP -> {
          if (!moved) {
            val now = SystemClock.elapsedRealtime()
            if (now - lastTapAt <= 320L) {
              lastTapAt = 0L
              val nextStyle = when (currentConfig.style) {
                "sparkline" -> "compact"
                "compact" -> "minimal"
                else -> "sparkline"
              }
              onStyleCycled?.invoke(nextStyle)
            } else {
              lastTapAt = now
            }
            true
          } else {
            val (screenW, _) = screenBounds()
            val viewW = overlay.width.takeIf { it > 0 } ?: dp(116)
            if (currentConfig.edgeSnap) {
              val centerX = params.x + viewW / 2
              val leftEdge = dp(12)
              val rightEdge = max(leftEdge, screenW - viewW - dp(12))
              val targetX = if (centerX < screenW / 2) leftEdge else rightEdge
              animateSnap(params, overlay, targetX)
            } else {
              NetSpeedRuntime.savePosition(context, params.x, params.y)
            }
            true
          }
        }

        else -> false
      }
    }
  }

  private fun animateSnap(
    params: WindowManager.LayoutParams,
    overlay: View,
    targetX: Int,
  ) {
    val startX = params.x
    if (startX == targetX) {
      NetSpeedRuntime.savePosition(context, params.x, params.y)
      return
    }
    snapAnimator?.cancel()
    snapAnimator = ValueAnimator.ofInt(startX, targetX).apply {
      duration = 180L
      interpolator = DecelerateInterpolator()
      addUpdateListener { anim ->
        if (container != null && overlay.isAttachedToWindow) {
          params.x = anim.animatedValue as Int
          runCatching { windowManager.updateViewLayout(overlay, params) }
        }
      }
      start()
    }
    NetSpeedRuntime.savePosition(context, targetX, params.y)
  }

  private fun screenBounds(): Pair<Int, Int> {
    val metrics = context.resources.displayMetrics
    return Pair(metrics.widthPixels, metrics.heightPixels)
  }

  private fun overlayType(): Int {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
    } else {
      @Suppress("DEPRECATION")
      WindowManager.LayoutParams.TYPE_PHONE
    }
  }

  private fun dp(value: Int): Int {
    return TypedValue.applyDimension(
      TypedValue.COMPLEX_UNIT_DIP,
      value.toFloat(),
      context.resources.displayMetrics,
    ).toInt()
  }

  private class SparklineView(context: Context) : View(context) {
    private var samples: List<Pair<Long, Long>> = emptyList()
    private val density = resources.displayMetrics.density

    private val dlPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.parseColor("#4ADE80")
      strokeWidth = 1.4f * density
      style = Paint.Style.STROKE
      strokeCap = Paint.Cap.ROUND
      strokeJoin = Paint.Join.ROUND
    }

    private val dlFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.parseColor("#2A4ADE80")
      style = Paint.Style.FILL
    }

    private val ulPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.parseColor("#4DA3FF")
      strokeWidth = 1.15f * density
      style = Paint.Style.STROKE
      strokeCap = Paint.Cap.ROUND
      strokeJoin = Paint.Join.ROUND
    }

    private val baseLinePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.parseColor("#2E3340")
      strokeWidth = 0.8f * density
    }

    private val dlPath = Path()
    private val dlFillPath = Path()
    private val ulPath = Path()

    fun setSamples(next: List<Pair<Long, Long>>) {
      samples = next
      invalidate()
    }

    override fun onDraw(canvas: Canvas) {
      super.onDraw(canvas)
      val w = width.toFloat()
      val h = height.toFloat()
      if (w <= 4f || h <= 4f) return

      canvas.drawLine(0f, h - 2f, w, h - 2f, baseLinePaint)
      if (samples.size < 2) return

      val minFloor = 16L * 1024L
      var peak = minFloor
      for ((dl, ul) in samples) {
        if (dl > peak) peak = dl
        if (ul > peak) peak = ul
      }

      dlPath.reset()
      dlFillPath.reset()
      ulPath.reset()

      val count = samples.size
      val stepX = w / max(1, count - 1)
      val drawH = h - 4f

      for (i in samples.indices) {
        val (dl, ul) = samples[i]
        val x = i * stepX
        val dlY = drawH * (1f - (dl.toFloat() / peak.toFloat()).coerceIn(0f, 1f)) + 2f
        val ulY = drawH * (1f - (ul.toFloat() / peak.toFloat()).coerceIn(0f, 1f)) + 2f
        if (i == 0) {
          dlPath.moveTo(x, dlY)
          dlFillPath.moveTo(x, drawH + 2f)
          dlFillPath.lineTo(x, dlY)
          ulPath.moveTo(x, ulY)
        } else {
          dlPath.lineTo(x, dlY)
          dlFillPath.lineTo(x, dlY)
          ulPath.lineTo(x, ulY)
        }
        if (i == count - 1) {
          dlFillPath.lineTo(x, drawH + 2f)
          dlFillPath.close()
        }
      }

      canvas.drawPath(dlFillPath, dlFillPaint)
      canvas.drawPath(ulPath, ulPaint)
      canvas.drawPath(dlPath, dlPaint)
    }
  }
}
