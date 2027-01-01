package expo.modules.perfhudoverlay

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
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
    if (values.size < 2 || width <= 2) return
    val minBarWidth = dp(1.5f)
    val gap = dp(1.5f)
    val maxFit = max(2, ((width + gap) / (minBarWidth + gap)).toInt())
    val slice = values.takeLast(min(20, maxFit))
    val count = slice.size
    val totalGap = gap * max(0, count - 1)
    val barWidth = max(dp(1f), (width - totalGap) / count.toFloat())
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

/** 连续发光折线心电图（ECG）波形，直接绘制在 warn / critical 异常指标下方 */
private class PerfHudEcgWaveformView(context: Context) : View(context) {
  private var values: List<Double> = emptyList()
  private var minScale = 0.0
  private var maxScale = 100.0
  private var waveColor = Color.parseColor("#FFBD47")

  private val linePath = Path()
  private val fillPath = Path()
  private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
  private val glowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
  }
  private val linePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
  }

  fun update(values: List<Double>, minScale: Double, maxScale: Double, color: Int) {
    this.values = values
    this.minScale = minScale
    this.maxScale = max(minScale + 1.0, maxScale)
    this.waveColor = color
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val w = width.toFloat()
    val h = height.toFloat()
    if (w <= 2f || h <= 2f) return

    val pts: List<Double> = when {
      values.size >= 2 -> values.takeLast(24)
      values.size == 1 -> listOf(values[0], values[0])
      else -> listOf(minScale, minScale)
    }

    val localMin = min(minScale, pts.minOrNull() ?: minScale)
    val localMax = max(maxScale, pts.maxOrNull() ?: maxScale)
    val span = max(1e-3, localMax - localMin)
    val padY = dp(1.5f)
    val usableH = max(dp(2f), h - padY * 2f)
    val stepX = w / max(1, pts.size - 1).toFloat()

    linePath.reset()
    fillPath.reset()
    for (i in pts.indices) {
      val norm = min(1.0, max(0.0, (pts[i] - localMin) / span)).toFloat()
      val x = i * stepX
      val y = h - padY - usableH * norm
      if (i == 0) {
        linePath.moveTo(x, y)
        fillPath.moveTo(x, h)
        fillPath.lineTo(x, y)
      } else {
        linePath.lineTo(x, y)
        fillPath.lineTo(x, y)
      }
    }
    fillPath.lineTo(w, h)
    fillPath.close()

    val r = Color.red(waveColor)
    val g = Color.green(waveColor)
    val b = Color.blue(waveColor)

    fillPaint.color = Color.argb(38, r, g, b)
    canvas.drawPath(fillPath, fillPaint)

    glowPaint.strokeWidth = dp(3.2f)
    glowPaint.color = Color.argb(86, r, g, b)
    canvas.drawPath(linePath, glowPaint)

    linePaint.strokeWidth = dp(1.4f)
    linePaint.color = waveColor
    canvas.drawPath(linePath, linePaint)
  }

  private fun dp(v: Float): Float =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, resources.displayMetrics)
}

private class PerfHudSparkCell(
  val container: LinearLayout,
  val valueView: TextView,
  val peakView: TextView,
  val barView: PerfHudSparklineBarView,
)

class PerfHudOverlayView(context: Context) : LinearLayout(context) {
  private val metricsRow = LinearLayout(context)
  private val sparkRow = LinearLayout(context)
  private val fpsSpark = PerfHudSparklineBarView(context)
  private val cpuSpark = PerfHudSparklineBarView(context)
  private val netSpark = PerfHudSparklineBarView(context)
  private val fpsSparkCell: PerfHudSparkCell
  private val cpuSparkCell: PerfHudSparkCell
  private val netSparkCell: PerfHudSparkCell
  private val collapsedDot = View(context)
  private val bgDrawable = GradientDrawable()

  private var config = PerfHudConfig()

  var isCollapsedToDot: Boolean = false
    private set
  var activeAlertCount: Int = 0
    private set

  init {
    orientation = VERTICAL
    gravity = Gravity.CENTER
    background = bgDrawable
    elevation = dp(24f)

    metricsRow.orientation = HORIZONTAL
    metricsRow.gravity = Gravity.CENTER_VERTICAL
    addView(metricsRow, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))

    sparkRow.orientation = HORIZONTAL
    sparkRow.gravity = Gravity.CENTER_VERTICAL
    val sparkParams = LayoutParams(LayoutParams.MATCH_PARENT, dp(27f).toInt()).apply {
      topMargin = dp(4f).toInt()
    }
    fpsSparkCell = makeSparkCell("FPS", fpsSpark)
    cpuSparkCell = makeSparkCell("CPU", cpuSpark)
    netSparkCell = makeSparkCell("NET", netSpark)
    sparkRow.addView(fpsSparkCell.container, LayoutParams(0, LayoutParams.MATCH_PARENT, 1f))
    sparkRow.addView(cpuSparkCell.container, LayoutParams(0, LayoutParams.MATCH_PARENT, 1f).apply {
      marginStart = dp(8f).toInt()
    })
    sparkRow.addView(netSparkCell.container, LayoutParams(0, LayoutParams.MATCH_PARENT, 1f).apply {
      marginStart = dp(8f).toInt()
    })
    addView(sparkRow, sparkParams)

    collapsedDot.background = GradientDrawable().apply {
      shape = GradientDrawable.OVAL
      setColor(Color.argb(230, 76, 224, 132))
    }
    collapsedDot.visibility = GONE
    addView(collapsedDot, LayoutParams(dp(7f).toInt(), dp(7f).toInt()))
  }

  private fun makeSparkCell(label: String, barView: PerfHudSparklineBarView): PerfHudSparkCell {
    val header = LinearLayout(context).apply {
      orientation = HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    val titleTv = TextView(context).apply {
      text = label
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 7.5f)
      typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
      setTextColor(Color.argb(145, 255, 255, 255))
      maxLines = 1
    }
    val valueTv = TextView(context).apply {
      text = "—"
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 7.5f)
      typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
      fontFeatureSettings = "tnum"
      setTextColor(Color.argb(230, 255, 255, 255))
      gravity = Gravity.END
      maxLines = 1
    }
    header.addView(titleTv, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
    header.addView(valueTv, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply {
      marginStart = dp(2f).toInt()
    })

    val barRow = LinearLayout(context).apply {
      orientation = HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    val peakTv = TextView(context).apply {
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 6.5f)
      typeface = Typeface.MONOSPACE
      fontFeatureSettings = "tnum"
      setTextColor(Color.argb(135, 255, 255, 255))
      maxLines = 1
      visibility = GONE
    }
    barRow.addView(peakTv, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
      marginEnd = dp(3f).toInt()
    })
    barRow.addView(barView, LayoutParams(0, LayoutParams.MATCH_PARENT, 1f))

    val container = LinearLayout(context).apply {
      orientation = VERTICAL
      addView(header, LayoutParams(LayoutParams.MATCH_PARENT, dp(11f).toInt()))
      addView(barRow, LayoutParams(LayoutParams.MATCH_PARENT, 0, 1f).apply {
        topMargin = dp(2f).toInt()
      })
    }
    return PerfHudSparkCell(container, valueTv, peakTv, barView)
  }

  fun apply(
    config: PerfHudConfig,
    bundle: PerfHudSampleBundle,
    effectiveSeverities: Map<String, PerfHudSeverity>,
  ) {
    this.config = config
    val sample = bundle.sample

    fun sevOf(key: String): PerfHudSeverity =
      effectiveSeverities[key] ?: PerfHudFormat.severity(key, sample)

    val alertMetrics = config.metrics.filter { sevOf(it).isAlert }
    activeAlertCount = alertMetrics.size
    val shouldCollapse = config.onlyShowOnAlert && alertMetrics.isEmpty()
    isCollapsedToDot = shouldCollapse

    if (shouldCollapse) {
      alpha = min(0.58f, (config.opacity * 0.65).toFloat())
      val pad = dp(7f).toInt()
      setPadding(pad, pad, pad, pad)
      bgDrawable.cornerRadius = dp(11f)
      bgDrawable.setColor(Color.argb(140, 12, 20, 30))
      bgDrawable.setStroke(dp(0.8f).toInt(), Color.argb(110, 76, 224, 132))
      metricsRow.visibility = GONE
      sparkRow.visibility = GONE
      collapsedDot.visibility = VISIBLE
      return
    }

    metricsRow.visibility = VISIBLE
    collapsedDot.visibility = GONE
    alpha = config.opacity.toFloat()

    val visibleMetrics = if (config.onlyShowOnAlert) alertMetrics else config.metrics
    val isStrip = config.layout == "strip"
    val isCard = config.layout == "card" && !config.onlyShowOnAlert

    val padH = dp(if (isStrip) 10f else 8f).toInt()
    val padV = dp(if (isStrip) 3f else 4f).toInt()
    setPadding(padH, padV, padH, padV)

    val corner = dp(if (isStrip) 8f else if (isCard) 12f else 14f)
    bgDrawable.cornerRadius = corner

    var worst = PerfHudSeverity.OK
    for (key in visibleMetrics) {
      val s = sevOf(key)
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
    visibleMetrics.forEachIndexed { idx, key ->
      val chip = buildMetricChipView(
        key = key,
        sample = sample,
        rawSev = sevOf(key),
        history = bundle.histories[key] ?: emptyList(),
        sp = textSp,
        centerText = isStrip || isCard,
      )
      val lp = if (isStrip || isCard) {
        LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply {
          if (idx > 0) marginStart = dp(4f).toInt()
        }
      } else {
        LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
          if (idx > 0) marginStart = dp(if (config.size == "sm") 5f else 6f).toInt()
        }
      }
      metricsRow.addView(chip, lp)
    }

    sparkRow.visibility = if (isCard) VISIBLE else GONE
    if (isCard) {
      val fpsMax = max(60.0, (sample.targetFps ?: 60).toDouble())
      val netPeak = bundle.dlHistory.maxOrNull() ?: 0.0
      val netMax = max(256.0 * 1024.0, netPeak)
      val fpsColor = sparkColorFor(sevOf("fps"), Color.parseColor("#4ADE80"))
      val cpuColor = sparkColorFor(sevOf("cpu"), Color.parseColor("#60A5FA"))
      val netColor = sparkColorFor(sevOf("net"), Color.parseColor("#FBBF24"))

      fpsSparkCell.valueView.text = PerfHudFormat.valueText("fps", sample)
      fpsSparkCell.valueView.setTextColor(fpsColor)
      fpsSpark.update(bundle.fpsHistory, fpsMax, fpsColor)

      cpuSparkCell.valueView.text = PerfHudFormat.valueText("cpu", sample)
      cpuSparkCell.valueView.setTextColor(cpuColor)
      cpuSpark.update(bundle.cpuHistory, 100.0, cpuColor)

      val dlBps = max(0L, sample.downloadBps)
      netSparkCell.valueView.text = "↓${PerfHudFormat.speedCompact(dlBps)}/s"
      netSparkCell.valueView.setTextColor(
        if (dlBps > 0L) netColor else Color.argb(160, Color.red(netColor), Color.green(netColor), Color.blue(netColor))
      )
      if (netPeak > 0.0) {
        netSparkCell.peakView.visibility = VISIBLE
        netSparkCell.peakView.text = "峰${PerfHudFormat.speedCompact(Math.round(netPeak))}"
      } else {
        netSparkCell.peakView.visibility = GONE
      }
      netSpark.update(bundle.dlHistory, netMax, netColor)
    }
  }

  private fun sparkColorFor(sev: PerfHudSeverity, fallback: Int): Int = when (sev) {
    PerfHudSeverity.CRITICAL -> Color.parseColor("#FF5C66")
    PerfHudSeverity.WARN -> Color.parseColor("#FFBD47")
    else -> fallback
  }

  private fun scaleRangeFor(key: String, sample: PerfHudSample, history: List<Double>): Pair<Double, Double> =
    when (key) {
      "fps" -> Pair(0.0, max(60.0, (sample.targetFps ?: 60).toDouble()))
      "jank" -> Pair(0.0, 12.0)
      "frameMs" -> Pair(0.0, 50.0)
      "cpu" -> Pair(0.0, 100.0)
      "memApp" -> Pair(0.0, max(256.0, (history.maxOrNull() ?: 512.0) * 1.15))
      "memAvail" -> Pair(0.0, max(512.0, (history.maxOrNull() ?: 2048.0) * 1.15))
      "net" -> Pair(0.0, max(64.0 * 1024.0, history.maxOrNull() ?: (256.0 * 1024.0)))
      "thermal" -> Pair(0.0, 3.0)
      else -> Pair(0.0, 100.0)
    }

  private fun buildMetricChipView(
    key: String,
    sample: PerfHudSample,
    rawSev: PerfHudSeverity,
    history: List<Double>,
    sp: Float,
    centerText: Boolean,
  ): LinearLayout {
    val (prefix, value) = formatMetricPair(key, sample)
    val sev = if (config.autoWarnHighlight) rawSev else PerfHudSeverity.NEUTRAL
    val isWarn = sev == PerfHudSeverity.WARN
    val isCrit = sev == PerfHudSeverity.CRITICAL
    val isAlert = isWarn || isCrit

    val chip = LinearLayout(context).apply {
      orientation = VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      val hPad = dp(if (isAlert) 5f else 2f).toInt()
      val vPad = dp(if (isAlert) 2f else 0f).toInt()
      setPadding(hPad, vPad, hPad, vPad)

      // 异常单项独立圆角胶囊（minimal 主题下同样显示）
      if (isCrit) {
        background = GradientDrawable().apply {
          cornerRadius = dp(6f)
          setColor(Color.argb(92, 245, 56, 70))
          setStroke(dp(1f).toInt(), Color.argb(235, 255, 96, 106))
        }
      } else if (isWarn) {
        background = GradientDrawable().apply {
          cornerRadius = dp(6f)
          setColor(Color.argb(64, 250, 174, 42))
          setStroke(dp(0.7f).toInt(), Color.argb(145, 255, 194, 72))
        }
      }
    }

    val labelColor = when {
      isCrit -> Color.argb(250, 255, 198, 204)
      isWarn -> Color.argb(240, 255, 220, 144)
      else -> Color.argb(155, 255, 255, 255)
    }
    val valueColor = when {
      isCrit -> Color.parseColor("#FF7A82")
      else -> colorFor(sev)
    }

    val builder = SpannableStringBuilder()
    if (config.showLabels && prefix.isNotEmpty()) {
      val start = builder.length
      builder.append("$prefix ")
      builder.setSpan(ForegroundColorSpan(labelColor), start, builder.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      builder.setSpan(RelativeSizeSpan(0.85f), start, builder.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      if (isAlert) {
        builder.setSpan(StyleSpan(Typeface.BOLD), start, builder.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
    }
    val vStart = builder.length
    builder.append(value)
    builder.setSpan(ForegroundColorSpan(valueColor), vStart, builder.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    builder.setSpan(StyleSpan(Typeface.BOLD), vStart, builder.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)

    val tv = TextView(context).apply {
      text = builder
      setTextSize(TypedValue.COMPLEX_UNIT_SP, if (isCrit) sp + 0.5f else sp)
      typeface = Typeface.MONOSPACE
      fontFeatureSettings = "tnum"
      maxLines = 1
      gravity = if (centerText) Gravity.CENTER else Gravity.START
      if (config.theme == "minimal" && !isAlert) {
        setShadowLayer(dp(2f), 0f, dp(1f), Color.argb(230, 0, 0, 0))
      }
    }
    chip.addView(tv, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))

    if (isAlert) {
      val (minScale, maxScale) = scaleRangeFor(key, sample, history)
      val ecgColor = if (isCrit) Color.parseColor("#FF5C66") else Color.parseColor("#FFBD47")
      val ecg = PerfHudEcgWaveformView(context).apply {
        update(history, minScale, maxScale, ecgColor)
      }
      val ecgLp = LayoutParams(
        LayoutParams.MATCH_PARENT,
        dp(if (isCrit) 12f else 10f).toInt(),
      ).apply {
        topMargin = dp(1.5f).toInt()
      }
      chip.addView(ecg, ecgLp)
    }

    return chip
  }

  private fun formatMetricPair(key: String, sample: PerfHudSample): Pair<String, String> = when (key) {
    "fps" -> Pair("FPS", PerfHudFormat.valueText(key, sample))
    "jank" -> Pair("J", PerfHudFormat.valueText(key, sample))
    "frameMs" -> Pair("MS", PerfHudFormat.valueText(key, sample))
    "cpu" -> Pair("CPU", PerfHudFormat.valueText(key, sample))
    "memApp" -> Pair("MEM", PerfHudFormat.valueText(key, sample))
    "memAvail" -> Pair("FREE", PerfHudFormat.valueText(key, sample))
    "net" -> Pair("↓", PerfHudFormat.valueText(key, sample))
    "thermal" -> Pair("T", PerfHudFormat.valueText(key, sample))
    "battery" -> Pair("BAT", PerfHudFormat.valueText(key, sample))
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
