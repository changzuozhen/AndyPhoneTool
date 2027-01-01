package expo.modules.perfhudoverlay

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.text.style.StyleSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.max
import kotlin.math.min

private class PerfHudSparklineBarView(context: Context) : View(context) {
  private var values: List<Double> = emptyList()
  private var maxScale = 100.0
  private var barColor = Color.parseColor("#4ADE80")
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val rect = RectF()

  fun update(values: List<Double>, maxScale: Double, color: Int) {
    this.values = values
    this.maxScale = max(1.0, maxScale)
    this.barColor = color
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    if (values.size < 2) return
    val slice = values.takeLast(20)
    val count = slice.size
    val gap = dp(1.5f)
    val totalGap = gap * max(0, count - 1)
    val barWidth = max(dp(1.5f), (width - totalGap) / count.toFloat())
    val baseR = Color.red(barColor)
    val baseG = Color.green(barColor)
    val baseB = Color.blue(barColor)

    for (i in slice.indices) {
      val ratio = min(1.0, max(0.08, slice[i] / maxScale)).toFloat()
      val barH = max(dp(2f), height * ratio)
      val x = i * (barWidth + gap)
      rect.set(x, height - barH, x + barWidth, height.toFloat())
      paint.color = Color.argb(((0.35f + 0.65f * ratio) * 255).toInt(), baseR, baseG, baseB)
      canvas.drawRoundRect(rect, dp(1f), dp(1f), paint)
    }
  }

  private fun dp(v: Float): Float =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, resources.displayMetrics)
}

class PerfHudOverlayView(context: Context) : LinearLayout(context) {
  private val metricsRow = LinearLayout(context)
  private val sparkRow = LinearLayout(context)
  private val fpsSpark = PerfHudSparklineBarView(context)
  private val cpuSpark = PerfHudSparklineBarView(context)
  private val netSpark = PerfHudSparklineBarView(context)
  private val bgDrawable = GradientDrawable()

  private var config = PerfHudConfig()

  init {
    orientation = VERTICAL
    gravity = Gravity.CENTER_VERTICAL
    background = bgDrawable
    elevation = dp(24f)

    metricsRow.orientation = HORIZONTAL
    metricsRow.gravity = Gravity.CENTER_VERTICAL
    addView(metricsRow, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))

    sparkRow.orientation = HORIZONTAL
    sparkRow.gravity = Gravity.CENTER_VERTICAL
    val sparkParams = LayoutParams(LayoutParams.MATCH_PARENT, dp(18f).toInt()).apply {
      topMargin = dp(4f).toInt()
    }
    sparkRow.addView(makeSparkCell("FPS", fpsSpark), LayoutParams(0, LayoutParams.MATCH_PARENT, 1f))
    sparkRow.addView(makeSparkCell("CPU", cpuSpark), LayoutParams(0, LayoutParams.MATCH_PARENT, 1f).apply {
      marginStart = dp(6f).toInt()
    })
    sparkRow.addView(makeSparkCell("NET", netSpark), LayoutParams(0, LayoutParams.MATCH_PARENT, 1f).apply {
      marginStart = dp(6f).toInt()
    })
    addView(sparkRow, sparkParams)
  }

  private fun makeSparkCell(label: String, barView: PerfHudSparklineBarView): LinearLayout {
    return LinearLayout(context).apply {
      orientation = HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      val tv = TextView(context).apply {
        text = label
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 8f)
        typeface = Typeface.MONOSPACE
        setTextColor(Color.argb(145, 255, 255, 255))
        layoutParams = LayoutParams(dp(22f).toInt(), LayoutParams.WRAP_CONTENT)
      }
      addView(tv)
      addView(barView, LayoutParams(0, LayoutParams.MATCH_PARENT, 1f))
    }
  }

  fun apply(config: PerfHudConfig, bundle: PerfHudSampleBundle) {
    this.config = config
    val sample = bundle.sample
    val isStrip = config.layout == "strip"
    val isCard = config.layout == "card"

    alpha = config.opacity.toFloat()

    val padH = dp(if (isStrip) 10f else 9f).toInt()
    val padV = dp(if (isStrip) 3f else 5f).toInt()
    setPadding(padH, padV, padH, padV)

    val corner = dp(if (isStrip) 8f else if (isCard) 12f else 14f)
    bgDrawable.cornerRadius = corner

    var worst = PerfHudSeverity.OK
    for (key in config.metrics) {
      val s = PerfHudFormat.severity(key, sample)
      if (s == PerfHudSeverity.CRITICAL) {
        worst = PerfHudSeverity.CRITICAL
        break
      }
      if (s == PerfHudSeverity.WARN) worst = PerfHudSeverity.WARN
    }

    when (config.theme) {
      "obsidian" -> {
        bgDrawable.setColor(Color.argb(235, 10, 12, 20))
        bgDrawable.setStroke(dp(1f).toInt(), Color.argb(46, 255, 255, 255))
      }
      "minimal" -> {
        bgDrawable.setColor(Color.argb(56, 0, 0, 0))
        bgDrawable.setStroke(0, Color.TRANSPARENT)
      }
      "alert" -> when (worst) {
        PerfHudSeverity.CRITICAL -> {
          bgDrawable.setColor(Color.argb(215, 72, 10, 16))
          bgDrawable.setStroke(dp(1.3f).toInt(), Color.parseColor("#FA4C57"))
        }
        PerfHudSeverity.WARN -> {
          bgDrawable.setColor(Color.argb(205, 66, 40, 6))
          bgDrawable.setStroke(dp(1.1f).toInt(), Color.parseColor("#FBB238"))
        }
        else -> {
          bgDrawable.setColor(Color.argb(176, 15, 20, 32))
          bgDrawable.setStroke(dp(0.8f).toInt(), Color.argb(50, 255, 255, 255))
        }
      }
      else -> { // glass
        bgDrawable.setColor(Color.argb(190, 16, 23, 40))
        bgDrawable.setStroke(dp(0.8f).toInt(), Color.argb(62, 255, 255, 255))
      }
    }

    if (config.autoWarnHighlight && config.theme != "alert") {
      if (worst == PerfHudSeverity.CRITICAL) {
        bgDrawable.setStroke(dp(1.1f).toInt(), Color.argb(210, 250, 76, 87))
      } else if (worst == PerfHudSeverity.WARN) {
        bgDrawable.setStroke(dp(1f).toInt(), Color.argb(185, 251, 178, 56))
      }
    }

    val textSp = when (config.size) {
      "sm" -> if (isStrip) 9.5f else 10f
      "lg" -> if (isStrip) 11.5f else 12.5f
      else -> if (isStrip) 10.5f else 11f
    }

    val rowLp = metricsRow.layoutParams as LayoutParams
    rowLp.width = if (isStrip || isCard) LayoutParams.MATCH_PARENT else LayoutParams.WRAP_CONTENT
    metricsRow.layoutParams = rowLp

    metricsRow.removeAllViews()
    config.metrics.forEachIndexed { idx, key ->
      val tv = buildMetricTextView(key, sample, textSp)
      val lp = if (isStrip || isCard) {
        LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
      } else {
        LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
          if (idx > 0) marginStart = dp(if (config.size == "sm") 6f else 8f).toInt()
        }
      }
      tv.gravity = if (isStrip || isCard) Gravity.CENTER else Gravity.START
      metricsRow.addView(tv, lp)
    }

    sparkRow.visibility = if (isCard) VISIBLE else GONE
    if (isCard) {
      val fpsMax = max(60.0, (sample.targetFps ?: 60).toDouble())
      val netMax = max(256.0 * 1024.0, bundle.dlHistory.maxOrNull() ?: 0.0)
      fpsSpark.update(bundle.fpsHistory, fpsMax, Color.parseColor("#4ADE80"))
      cpuSpark.update(bundle.cpuHistory, 100.0, Color.parseColor("#60A5FA"))
      netSpark.update(bundle.dlHistory, netMax, Color.parseColor("#FBBF24"))
    }
  }

  private fun buildMetricTextView(key: String, sample: PerfHudSample, sp: Float): TextView {
    val (prefix, value) = formatMetricPair(key, sample)
    val sev = if (config.autoWarnHighlight) {
      PerfHudFormat.severity(key, sample)
    } else {
      PerfHudSeverity.NEUTRAL
    }

    val builder = SpannableStringBuilder()
    if (config.showLabels && prefix.isNotEmpty()) {
      val start = builder.length
      builder.append("$prefix ")
      builder.setSpan(ForegroundColorSpan(Color.argb(155, 255, 255, 255)), start, builder.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      builder.setSpan(RelativeSizeSpan(0.86f), start, builder.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
    val vStart = builder.length
    builder.append(value)
    builder.setSpan(ForegroundColorSpan(colorFor(sev)), vStart, builder.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    builder.setSpan(StyleSpan(Typeface.BOLD), vStart, builder.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)

    return TextView(context).apply {
      text = builder
      setTextSize(TypedValue.COMPLEX_UNIT_SP, sp)
      typeface = Typeface.MONOSPACE
      fontFeatureSettings = "tnum"
      maxLines = 1
      if (config.theme == "minimal") {
        setShadowLayer(dp(2f), 0f, dp(1f), Color.argb(230, 0, 0, 0))
      }
    }
  }

  private fun formatMetricPair(key: String, sample: PerfHudSample): Pair<String, String> = when (key) {
    "fps" -> Pair("FPS", sample.fps?.toString() ?: "—")
    "jank" -> Pair("J", sample.jankCount.toString())
    "frameMs" -> {
      val ms = sample.gpuFrameMs ?: sample.worstFrameMs
      Pair("MS", ms?.let { String.format("%.0fms", it) } ?: "—")
    }
    "cpu" -> Pair("CPU", sample.cpuPercent?.let { String.format("%.0f%%", it) } ?: "—")
    "memApp" -> Pair("MEM", PerfHudFormat.bytesCompact(sample.memAppBytes))
    "memAvail" -> Pair("FREE", PerfHudFormat.bytesCompact(sample.memAvailBytes))
    "net" -> Pair("↓", PerfHudFormat.speedCompact(sample.downloadBps))
    "thermal" -> Pair("T", PerfHudFormat.thermalShort(sample.thermalState))
    "battery" -> {
      val text = when {
        sample.batteryTempC != null && sample.batteryPowerMw != null ->
          String.format("%.0f°/%.1fW", sample.batteryTempC, sample.batteryPowerMw / 1000.0)
        sample.batteryTempC != null ->
          String.format("%.0f°C", sample.batteryTempC)
        else -> "—"
      }
      Pair("BAT", text)
    }
    else -> Pair(key.uppercase(), "—")
  }

  private fun colorFor(sev: PerfHudSeverity): Int = when (sev) {
    PerfHudSeverity.OK -> Color.parseColor("#6BEB9E")
    PerfHudSeverity.WARN -> Color.parseColor("#FFBD47")
    PerfHudSeverity.CRITICAL -> Color.parseColor("#FF5C66")
    PerfHudSeverity.NEUTRAL -> Color.argb(242, 255, 255, 255)
  }

  private fun dp(v: Float): Float =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, resources.displayMetrics)
}
