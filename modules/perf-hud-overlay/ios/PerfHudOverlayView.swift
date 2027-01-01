import UIKit

private final class PerfHudSparklineView: UIView {
  private var values: [Double] = []
  private var maxScale: Double = 100
  private var strokeColor: UIColor = .systemGreen

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    backgroundColor = .clear
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  func update(values: [Double], maxScale: Double, color: UIColor) {
    self.values = values
    self.maxScale = max(1, maxScale)
    self.strokeColor = color
    setNeedsDisplay()
  }

  override func draw(_ rect: CGRect) {
    guard values.count >= 2, rect.width > 2 else { return }
    let minBarWidth: CGFloat = 1.5
    let gap: CGFloat = 1.5
    let maxFit = max(2, Int((rect.width + gap) / (minBarWidth + gap)))
    let barCount = min(values.count, min(20, maxFit))
    let slice = Array(values.suffix(barCount))
    let totalGap = gap * CGFloat(max(0, barCount - 1))
    let barWidth = max(1.0, (rect.width - totalGap) / CGFloat(barCount))

    for (idx, val) in slice.enumerated() {
      let ratio = CGFloat(min(1.0, max(0.08, val / maxScale)))
      let barHeight = max(2, rect.height * ratio)
      let x = CGFloat(idx) * (barWidth + gap)
      let barRect = CGRect(x: x, y: rect.height - barHeight, width: barWidth, height: barHeight)
      let path = UIBezierPath(roundedRect: barRect, cornerRadius: 1)
      strokeColor.withAlphaComponent(0.35 + 0.65 * ratio).setFill()
      path.fill()
    }
  }
}

/// 连续发光折线心电图（ECG）波形，直接渲染在 warn / critical 异常指标下方
private final class PerfHudEcgWaveformView: UIView {
  private let fillLayer = CAShapeLayer()
  private let glowLayer = CAShapeLayer()
  private let lineLayer = CAShapeLayer()

  private var values: [Double] = []
  private var minScale: Double = 0
  private var maxScale: Double = 100
  private var waveColor: UIColor = UIColor(red: 1.0, green: 0.74, blue: 0.28, alpha: 1)

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    backgroundColor = .clear
    isUserInteractionEnabled = false

    fillLayer.lineWidth = 0
    layer.addSublayer(fillLayer)

    glowLayer.fillColor = UIColor.clear.cgColor
    glowLayer.lineCap = .round
    glowLayer.lineJoin = .round
    glowLayer.lineWidth = 3.2
    layer.addSublayer(glowLayer)

    lineLayer.fillColor = UIColor.clear.cgColor
    lineLayer.lineCap = .round
    lineLayer.lineJoin = .round
    lineLayer.lineWidth = 1.4
    layer.addSublayer(lineLayer)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  func update(values: [Double], minScale: Double, maxScale: Double, color: UIColor) {
    self.values = values
    self.minScale = minScale
    self.maxScale = max(minScale + 1, maxScale)
    self.waveColor = color
    rebuildPaths()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    rebuildPaths()
  }

  private func rebuildPaths() {
    let w = bounds.width
    let h = bounds.height
    guard w > 2, h > 2 else {
      lineLayer.path = nil
      glowLayer.path = nil
      fillLayer.path = nil
      return
    }

    let pts: [Double]
    if values.count >= 2 {
      pts = Array(values.suffix(24))
    } else if let only = values.first {
      pts = [only, only]
    } else {
      pts = [minScale, minScale]
    }

    let localMin = min(minScale, pts.min() ?? minScale)
    let localMax = max(maxScale, pts.max() ?? maxScale)
    let span = max(1e-3, localMax - localMin)
    let padY: CGFloat = 1.5
    let usableH = max(2, h - padY * 2)

    let linePath = UIBezierPath()
    let fillPath = UIBezierPath()
    let stepX = w / CGFloat(max(1, pts.count - 1))

    for (idx, val) in pts.enumerated() {
      let norm = CGFloat(min(1.0, max(0.0, (val - localMin) / span)))
      let x = CGFloat(idx) * stepX
      let y = h - padY - usableH * norm
      if idx == 0 {
        linePath.move(to: CGPoint(x: x, y: y))
        fillPath.move(to: CGPoint(x: x, y: h))
        fillPath.addLine(to: CGPoint(x: x, y: y))
      } else {
        linePath.addLine(to: CGPoint(x: x, y: y))
        fillPath.addLine(to: CGPoint(x: x, y: y))
      }
    }
    fillPath.addLine(to: CGPoint(x: w, y: h))
    fillPath.close()

    lineLayer.path = linePath.cgPath
    lineLayer.strokeColor = waveColor.cgColor

    glowLayer.path = linePath.cgPath
    glowLayer.strokeColor = waveColor.withAlphaComponent(0.32).cgColor
    glowLayer.shadowColor = waveColor.cgColor
    glowLayer.shadowRadius = 2.6
    glowLayer.shadowOpacity = 0.75
    glowLayer.shadowOffset = .zero

    fillLayer.path = fillPath.cgPath
    fillLayer.fillColor = waveColor.withAlphaComponent(0.14).cgColor
  }
}

/// 单个指标胶囊视图：支持 warn/critical 胶囊高亮与指标正下方心电图波形
private final class PerfHudMetricChipView: UIView {
  private let stack = UIStackView()
  private let label = UILabel()
  private let ecgView = PerfHudEcgWaveformView()
  private var ecgHeightConstraint: NSLayoutConstraint!
  private var leadingPadConstraint: NSLayoutConstraint!
  private var trailingPadConstraint: NSLayoutConstraint!

  override init(frame: CGRect) {
    super.init(frame: frame)
    clipsToBounds = true
    layer.cornerCurve = .continuous
    isUserInteractionEnabled = false

    stack.axis = .vertical
    stack.alignment = .fill
    stack.spacing = 1.5
    stack.translatesAutoresizingMaskIntoConstraints = false
    stack.isUserInteractionEnabled = false
    addSubview(stack)

    label.adjustsFontSizeToFitWidth = true
    label.minimumScaleFactor = 0.72
    label.lineBreakMode = .byClipping
    label.textAlignment = .center
    stack.addArrangedSubview(label)

    ecgView.translatesAutoresizingMaskIntoConstraints = false
    ecgHeightConstraint = ecgView.heightAnchor.constraint(equalToConstant: 10)
    ecgHeightConstraint.isActive = true
    stack.addArrangedSubview(ecgView)

    leadingPadConstraint = stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 1.5)
    trailingPadConstraint = stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -1.5)
    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: topAnchor, constant: 1.5),
      stack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -1.5),
      leadingPadConstraint,
      trailingPadConstraint,
    ])
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  func configure(
    prefix: String,
    value: String,
    fontSize: CGFloat,
    showLabel: Bool,
    severity: PerfHudSeverity,
    highlightEnabled: Bool,
    theme: String,
    history: [Double],
    minScale: Double,
    maxScale: Double,
    valueColor: UIColor,
    textAlignment: NSTextAlignment
  ) {
    let effectiveSev: PerfHudSeverity = highlightEnabled ? severity : .neutral
    let isWarn = effectiveSev == .warn
    let isCrit = effectiveSev == .critical
    let isAlert = isWarn || isCrit

    let hPad: CGFloat = isAlert ? 4.5 : 1.5
    leadingPadConstraint.constant = hPad
    trailingPadConstraint.constant = -hPad

    label.textAlignment = textAlignment

    // 异常单项胶囊背景（minimal 主题下异常项也显示独立小胶囊）
    if isCrit {
      backgroundColor = UIColor(red: 0.96, green: 0.22, blue: 0.27, alpha: 0.34)
      layer.cornerRadius = 6
      layer.borderWidth = 1.0
      layer.borderColor = UIColor(red: 1.0, green: 0.38, blue: 0.42, alpha: 0.92).cgColor
    } else if isWarn {
      backgroundColor = UIColor(red: 0.98, green: 0.68, blue: 0.16, alpha: 0.24)
      layer.cornerRadius = 6
      layer.borderWidth = 0.6
      layer.borderColor = UIColor(red: 1.0, green: 0.76, blue: 0.28, alpha: 0.55).cgColor
    } else {
      backgroundColor = .clear
      layer.cornerRadius = 0
      layer.borderWidth = 0
      layer.borderColor = UIColor.clear.cgColor
    }

    let labelColor: UIColor = {
      if isCrit { return UIColor(red: 1.0, green: 0.78, blue: 0.80, alpha: 0.98) }
      if isWarn { return UIColor(red: 1.0, green: 0.86, blue: 0.56, alpha: 0.94) }
      return UIColor.white.withAlphaComponent(0.60)
    }()

    let labelWeight: UIFont.Weight = isCrit ? .bold : (isWarn ? .semibold : .medium)
    let valueWeight: UIFont.Weight = isCrit ? .heavy : .bold
    let renderedValueColor: UIColor = {
      if isCrit { return UIColor(red: 1.0, green: 0.50, blue: 0.52, alpha: 1.0) }
      return valueColor
    }()

    let attr = NSMutableAttributedString()
    if showLabel && !prefix.isEmpty {
      attr.append(NSAttributedString(
        string: "\(prefix) ",
        attributes: [
          .font: UIFont.monospacedSystemFont(ofSize: max(7.5, fontSize - 1.5), weight: labelWeight),
          .foregroundColor: labelColor,
        ]
      ))
    }
    attr.append(NSAttributedString(
      string: value,
      attributes: [
        .font: UIFont.monospacedSystemFont(ofSize: isCrit ? fontSize + 0.5 : fontSize, weight: valueWeight),
        .foregroundColor: renderedValueColor,
      ]
    ))

    if theme == "minimal" && !isAlert {
      label.layer.shadowColor = UIColor.black.cgColor
      label.layer.shadowOpacity = 0.9
      label.layer.shadowRadius = 2.0
      label.layer.shadowOffset = CGSize(width: 0, height: 1)
    } else {
      label.layer.shadowOpacity = 0
    }
    label.attributedText = attr

    ecgView.isHidden = !isAlert
    if isAlert {
      ecgHeightConstraint.constant = isCrit ? 12 : 10
      let ecgColor = isCrit
        ? UIColor(red: 1.0, green: 0.36, blue: 0.40, alpha: 1)
        : UIColor(red: 1.0, green: 0.74, blue: 0.24, alpha: 1)
      ecgView.update(values: history, minScale: minScale, maxScale: maxScale, color: ecgColor)
    }
  }
}

private struct PerfHudSparkCell {
  let container: UIView
  let valueLabel: UILabel
  let peakLabel: UILabel
  let sparkView: PerfHudSparklineView
}

final class PerfHudOverlayView: UIView {
  private let blurView = UIVisualEffectView(effect: UIBlurEffect(style: .systemUltraThinMaterialDark))
  private let bgOverlay = UIView()
  private let contentStack = UIStackView()
  private let metricsRow = UIStackView()
  private let sparklineRow = UIStackView()
  private let fpsSpark = PerfHudSparklineView()
  private let cpuSpark = PerfHudSparklineView()
  private let netSpark = PerfHudSparklineView()
  private var fpsSparkCell: PerfHudSparkCell!
  private var cpuSparkCell: PerfHudSparkCell!
  private var netSparkCell: PerfHudSparkCell!
  private let collapsedDot = UIView()

  private var config = PerfHudConfig()
  private var lastSample = PerfHudSample()
  private var histories: [String: [Double]] = [:]
  private var effectiveSeverities: [String: PerfHudSeverity] = [:]

  private(set) var isCollapsedToDot = false
  private(set) var activeAlertCount = 0

  private var singleTapGesture: UITapGestureRecognizer?
  var onTapToggleCard: (() -> Void)?
  var onDoubleTapCycleLayout: (() -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    setup()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  private func setup() {
    clipsToBounds = true
    layer.cornerCurve = .continuous

    blurView.translatesAutoresizingMaskIntoConstraints = false
    blurView.isUserInteractionEnabled = false
    addSubview(blurView)

    bgOverlay.translatesAutoresizingMaskIntoConstraints = false
    bgOverlay.isUserInteractionEnabled = false
    addSubview(bgOverlay)

    contentStack.axis = .vertical
    contentStack.spacing = 4
    contentStack.alignment = .fill
    contentStack.translatesAutoresizingMaskIntoConstraints = false
    contentStack.isUserInteractionEnabled = false
    addSubview(contentStack)

    metricsRow.axis = .horizontal
    metricsRow.alignment = .center
    metricsRow.distribution = .fill
    metricsRow.spacing = 6
    contentStack.addArrangedSubview(metricsRow)

    sparklineRow.axis = .horizontal
    sparklineRow.alignment = .fill
    sparklineRow.distribution = .fillEqually
    sparklineRow.spacing = 8
    sparklineRow.heightAnchor.constraint(equalToConstant: 27).isActive = true
    fpsSparkCell = makeSparkCell(title: "FPS", view: fpsSpark)
    cpuSparkCell = makeSparkCell(title: "CPU", view: cpuSpark)
    netSparkCell = makeSparkCell(title: "NET", view: netSpark)
    sparklineRow.addArrangedSubview(fpsSparkCell.container)
    sparklineRow.addArrangedSubview(cpuSparkCell.container)
    sparklineRow.addArrangedSubview(netSparkCell.container)
    contentStack.addArrangedSubview(sparklineRow)

    collapsedDot.translatesAutoresizingMaskIntoConstraints = false
    collapsedDot.isUserInteractionEnabled = false
    collapsedDot.backgroundColor = UIColor(red: 0.30, green: 0.88, blue: 0.52, alpha: 0.90)
    collapsedDot.layer.cornerRadius = 3.5
    collapsedDot.layer.shadowColor = UIColor(red: 0.30, green: 0.88, blue: 0.52, alpha: 1).cgColor
    collapsedDot.layer.shadowRadius = 3
    collapsedDot.layer.shadowOpacity = 0.7
    collapsedDot.layer.shadowOffset = .zero
    collapsedDot.isHidden = true
    addSubview(collapsedDot)

    NSLayoutConstraint.activate([
      blurView.topAnchor.constraint(equalTo: topAnchor),
      blurView.bottomAnchor.constraint(equalTo: bottomAnchor),
      blurView.leadingAnchor.constraint(equalTo: leadingAnchor),
      blurView.trailingAnchor.constraint(equalTo: trailingAnchor),

      bgOverlay.topAnchor.constraint(equalTo: topAnchor),
      bgOverlay.bottomAnchor.constraint(equalTo: bottomAnchor),
      bgOverlay.leadingAnchor.constraint(equalTo: leadingAnchor),
      bgOverlay.trailingAnchor.constraint(equalTo: trailingAnchor),

      contentStack.topAnchor.constraint(equalTo: topAnchor, constant: 4),
      contentStack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -4),
      contentStack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 8),
      contentStack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),

      collapsedDot.centerXAnchor.constraint(equalTo: centerXAnchor),
      collapsedDot.centerYAnchor.constraint(equalTo: centerYAnchor),
      collapsedDot.widthAnchor.constraint(equalToConstant: 7),
      collapsedDot.heightAnchor.constraint(equalToConstant: 7),
    ])

    let singleTap = UITapGestureRecognizer(target: self, action: #selector(handleTap))
    singleTap.numberOfTapsRequired = 1
    let doubleTap = UITapGestureRecognizer(target: self, action: #selector(handleDoubleTap))
    doubleTap.numberOfTapsRequired = 2
    singleTap.require(toFail: doubleTap)
    singleTapGesture = singleTap
    addGestureRecognizer(singleTap)
    addGestureRecognizer(doubleTap)
  }

  func requireSingleTapToFail(_ gesture: UIGestureRecognizer) {
    singleTapGesture?.require(toFail: gesture)
  }

  private func makeSparkCell(title: String, view: PerfHudSparklineView) -> PerfHudSparkCell {
    let wrap = UIView()
    wrap.isUserInteractionEnabled = false

    let headerRow = UIStackView()
    headerRow.axis = .horizontal
    headerRow.alignment = .center
    headerRow.distribution = .fill
    headerRow.spacing = 2
    headerRow.translatesAutoresizingMaskIntoConstraints = false
    headerRow.isUserInteractionEnabled = false

    let titleLbl = UILabel()
    titleLbl.text = title
    titleLbl.font = .monospacedSystemFont(ofSize: 7.5, weight: .semibold)
    titleLbl.textColor = UIColor.white.withAlphaComponent(0.55)
    titleLbl.setContentHuggingPriority(.defaultHigh, for: .horizontal)
    titleLbl.setContentCompressionResistancePriority(.required, for: .horizontal)

    let valueLbl = UILabel()
    valueLbl.text = "—"
    valueLbl.font = .monospacedSystemFont(ofSize: 7.5, weight: .bold)
    valueLbl.textColor = UIColor.white.withAlphaComponent(0.90)
    valueLbl.textAlignment = .right
    valueLbl.adjustsFontSizeToFitWidth = true
    valueLbl.minimumScaleFactor = 0.78
    valueLbl.lineBreakMode = .byClipping
    valueLbl.setContentHuggingPriority(.required, for: .horizontal)
    valueLbl.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)

    headerRow.addArrangedSubview(titleLbl)
    headerRow.addArrangedSubview(valueLbl)

    let barRow = UIStackView()
    barRow.axis = .horizontal
    barRow.alignment = .fill
    barRow.distribution = .fill
    barRow.spacing = 3
    barRow.translatesAutoresizingMaskIntoConstraints = false
    barRow.isUserInteractionEnabled = false

    let peakLbl = UILabel()
    peakLbl.font = .monospacedSystemFont(ofSize: 6.5, weight: .medium)
    peakLbl.textColor = UIColor.white.withAlphaComponent(0.52)
    peakLbl.textAlignment = .left
    peakLbl.isHidden = true
    peakLbl.setContentHuggingPriority(.required, for: .horizontal)
    peakLbl.setContentCompressionResistancePriority(.required, for: .horizontal)

    view.translatesAutoresizingMaskIntoConstraints = false
    barRow.addArrangedSubview(peakLbl)
    barRow.addArrangedSubview(view)

    wrap.addSubview(headerRow)
    wrap.addSubview(barRow)
    NSLayoutConstraint.activate([
      headerRow.topAnchor.constraint(equalTo: wrap.topAnchor),
      headerRow.leadingAnchor.constraint(equalTo: wrap.leadingAnchor),
      headerRow.trailingAnchor.constraint(equalTo: wrap.trailingAnchor),
      headerRow.heightAnchor.constraint(equalToConstant: 11),
      barRow.topAnchor.constraint(equalTo: headerRow.bottomAnchor, constant: 2),
      barRow.leadingAnchor.constraint(equalTo: wrap.leadingAnchor),
      barRow.trailingAnchor.constraint(equalTo: wrap.trailingAnchor),
      barRow.bottomAnchor.constraint(equalTo: wrap.bottomAnchor),
    ])
    return PerfHudSparkCell(container: wrap, valueLabel: valueLbl, peakLabel: peakLbl, sparkView: view)
  }

  @objc private func handleTap() {
    onTapToggleCard?()
  }

  @objc private func handleDoubleTap() {
    onDoubleTapCycleLayout?()
  }

  func apply(
    config: PerfHudConfig,
    sample: PerfHudSample,
    histories: [String: [Double]],
    effectiveSeverities: [String: PerfHudSeverity]
  ) {
    self.config = config
    self.lastSample = sample
    self.histories = histories
    self.effectiveSeverities = effectiveSeverities
    render()
  }

  private func severity(for key: String) -> PerfHudSeverity {
    effectiveSeverities[key] ?? PerfHudFormat.severity(for: key, sample: lastSample)
  }

  private func render() {
    let alertMetrics = config.metrics.filter { severity(for: $0).isAlert }
    activeAlertCount = alertMetrics.count
    let shouldCollapse = config.onlyShowOnAlert && alertMetrics.isEmpty
    isCollapsedToDot = shouldCollapse

    if shouldCollapse {
      alpha = CGFloat(min(0.58, config.opacity * 0.65))
      layer.cornerRadius = 11
      blurView.isHidden = true
      bgOverlay.backgroundColor = UIColor(red: 0.05, green: 0.08, blue: 0.12, alpha: 0.55)
      layer.borderWidth = 0.6
      layer.borderColor = UIColor(red: 0.30, green: 0.88, blue: 0.52, alpha: 0.42).cgColor
      contentStack.isHidden = true
      collapsedDot.isHidden = false
      return
    }

    contentStack.isHidden = false
    collapsedDot.isHidden = true
    alpha = CGFloat(config.opacity)

    let visibleMetrics = config.onlyShowOnAlert ? alertMetrics : config.metrics
    let isStrip = config.layout == "strip"
    let isCard = config.layout == "card" && !config.onlyShowOnAlert

    let fontSize: CGFloat = {
      switch config.size {
      case "sm": return isStrip ? 9.5 : 10
      case "lg": return isStrip ? 11.5 : 12.5
      default: return isStrip ? 10.5 : 11
      }
    }()

    layer.cornerRadius = isStrip ? 8 : (isCard ? 12 : 14)

    var worstSeverity: PerfHudSeverity = .ok
    for key in visibleMetrics {
      let sev = severity(for: key)
      if sev == .critical { worstSeverity = .critical; break }
      if sev == .warn { worstSeverity = .warn }
    }

    switch config.theme {
    case "obsidian":
      blurView.isHidden = true
      bgOverlay.backgroundColor = UIColor(red: 0.04, green: 0.05, blue: 0.08, alpha: 0.92)
      layer.borderWidth = 0.75
      layer.borderColor = UIColor.white.withAlphaComponent(0.18).cgColor
    case "minimal":
      blurView.isHidden = true
      bgOverlay.backgroundColor = UIColor.black.withAlphaComponent(0.22)
      layer.borderWidth = 0
      layer.borderColor = UIColor.clear.cgColor
    case "alert":
      blurView.isHidden = false
      if worstSeverity == .critical {
        bgOverlay.backgroundColor = UIColor(red: 0.28, green: 0.04, blue: 0.06, alpha: 0.80)
        layer.borderWidth = 1.25
        layer.borderColor = UIColor(red: 0.98, green: 0.30, blue: 0.34, alpha: 0.95).cgColor
      } else if worstSeverity == .warn {
        bgOverlay.backgroundColor = UIColor(red: 0.26, green: 0.16, blue: 0.02, alpha: 0.76)
        layer.borderWidth = 1.0
        layer.borderColor = UIColor(red: 0.98, green: 0.70, blue: 0.22, alpha: 0.90).cgColor
      } else {
        bgOverlay.backgroundColor = UIColor(red: 0.06, green: 0.08, blue: 0.12, alpha: 0.62)
        layer.borderWidth = 0.75
        layer.borderColor = UIColor.white.withAlphaComponent(0.20).cgColor
      }
    default: // glass
      blurView.isHidden = false
      bgOverlay.backgroundColor = UIColor(red: 0.06, green: 0.09, blue: 0.16, alpha: 0.48)
      layer.borderWidth = 0.75
      layer.borderColor = UIColor.white.withAlphaComponent(0.24).cgColor
    }

    if config.autoWarnHighlight && config.theme != "alert" && worstSeverity == .critical {
      layer.borderWidth = 1.0
      layer.borderColor = UIColor(red: 0.98, green: 0.30, blue: 0.34, alpha: 0.82).cgColor
    } else if config.autoWarnHighlight && config.theme != "alert" && worstSeverity == .warn {
      layer.borderWidth = 0.9
      layer.borderColor = UIColor(red: 0.98, green: 0.70, blue: 0.22, alpha: 0.72).cgColor
    }

    metricsRow.arrangedSubviews.forEach { view in
      metricsRow.removeArrangedSubview(view)
      view.removeFromSuperview()
    }
    metricsRow.distribution = isStrip ? .fillEqually : (isCard ? .equalSpacing : .fill)
    metricsRow.spacing = isStrip ? 4 : (isCard ? 4 : (config.size == "sm" ? 5 : 6))

    for key in visibleMetrics {
      let chip = PerfHudMetricChipView()
      let (prefix, value) = formatMetricPair(key: key)
      let sev = severity(for: key)
      let (minScale, maxScale) = scaleRange(for: key)
      let hist = histories[key] ?? []
      chip.configure(
        prefix: prefix,
        value: value,
        fontSize: fontSize,
        showLabel: config.showLabels,
        severity: sev,
        highlightEnabled: config.autoWarnHighlight,
        theme: config.theme,
        history: hist,
        minScale: minScale,
        maxScale: maxScale,
        valueColor: color(for: config.autoWarnHighlight ? sev : .neutral),
        textAlignment: isStrip ? .center : .left
      )
      metricsRow.addArrangedSubview(chip)
    }

    sparklineRow.isHidden = !isCard
    if isCard {
      let fpsHist = histories["fps"] ?? []
      let cpuHist = histories["cpu"] ?? []
      let dlHist = histories["net"] ?? []
      let fpsMax = Double(max(60, lastSample.targetFps ?? 60))
      let netPeak = dlHist.max() ?? 0
      let netMax = max(256 * 1024, netPeak)
      let fpsColor = sparkColor(for: severity(for: "fps"), fallback: UIColor(red: 0.29, green: 0.87, blue: 0.50, alpha: 1))
      let cpuColor = sparkColor(for: severity(for: "cpu"), fallback: UIColor(red: 0.38, green: 0.70, blue: 1.0, alpha: 1))
      let netColor = sparkColor(for: severity(for: "net"), fallback: UIColor(red: 0.98, green: 0.75, blue: 0.28, alpha: 1))

      fpsSparkCell.valueLabel.text = PerfHudFormat.valueText(for: "fps", sample: lastSample)
      fpsSparkCell.valueLabel.textColor = fpsColor
      fpsSpark.update(values: fpsHist, maxScale: fpsMax, color: fpsColor)

      cpuSparkCell.valueLabel.text = PerfHudFormat.valueText(for: "cpu", sample: lastSample)
      cpuSparkCell.valueLabel.textColor = cpuColor
      cpuSpark.update(values: cpuHist, maxScale: 100, color: cpuColor)

      let dlBps = max(0, lastSample.downloadBps)
      netSparkCell.valueLabel.text = "↓\(PerfHudFormat.speedCompact(dlBps))/s"
      netSparkCell.valueLabel.textColor = dlBps > 0 ? netColor : netColor.withAlphaComponent(0.62)
      if netPeak > 0 {
        netSparkCell.peakLabel.isHidden = false
        netSparkCell.peakLabel.text = "峰\(PerfHudFormat.speedCompact(Int64(netPeak.rounded())))"
      } else {
        netSparkCell.peakLabel.isHidden = true
      }
      netSpark.update(values: dlHist, maxScale: netMax, color: netColor)
    }
  }

  private func sparkColor(for sev: PerfHudSeverity, fallback: UIColor) -> UIColor {
    switch sev {
    case .critical:
      return UIColor(red: 1.0, green: 0.36, blue: 0.40, alpha: 1)
    case .warn:
      return UIColor(red: 1.0, green: 0.74, blue: 0.28, alpha: 1)
    default:
      return fallback
    }
  }

  private func scaleRange(for key: String) -> (Double, Double) {
    switch key {
    case "fps":
      return (0, Double(max(60, lastSample.targetFps ?? 60)))
    case "jank":
      return (0, 12)
    case "frameMs":
      return (0, 50)
    case "cpu":
      return (0, 100)
    case "memApp":
      let histMax = histories["memApp"]?.max() ?? 512
      return (0, max(256, histMax * 1.15))
    case "memAvail":
      let histMax = histories["memAvail"]?.max() ?? 2048
      return (0, max(512, histMax * 1.15))
    case "net":
      let histMax = histories["net"]?.max() ?? (256 * 1024)
      return (0, max(64 * 1024, histMax))
    case "thermal":
      return (0, 3)
    default:
      return (0, 100)
    }
  }

  private func formatMetricPair(key: String) -> (String, String) {
    switch key {
    case "fps":
      return ("FPS", PerfHudFormat.valueText(for: key, sample: lastSample))
    case "jank":
      return ("J", PerfHudFormat.valueText(for: key, sample: lastSample))
    case "frameMs":
      return ("MS", PerfHudFormat.valueText(for: key, sample: lastSample))
    case "cpu":
      return ("CPU", PerfHudFormat.valueText(for: key, sample: lastSample))
    case "memApp":
      return ("MEM", PerfHudFormat.valueText(for: key, sample: lastSample))
    case "memAvail":
      return ("FREE", PerfHudFormat.valueText(for: key, sample: lastSample))
    case "net":
      return ("↓", PerfHudFormat.valueText(for: key, sample: lastSample))
    case "thermal":
      return ("T", PerfHudFormat.valueText(for: key, sample: lastSample))
    case "battery":
      return ("BAT", PerfHudFormat.valueText(for: key, sample: lastSample))
    default:
      return (key.uppercased(), "—")
    }
  }

  private func color(for severity: PerfHudSeverity) -> UIColor {
    switch severity {
    case .ok:
      return UIColor(red: 0.42, green: 0.92, blue: 0.62, alpha: 1)
    case .warn:
      return UIColor(red: 1.0, green: 0.74, blue: 0.28, alpha: 1)
    case .critical:
      return UIColor(red: 1.0, green: 0.36, blue: 0.40, alpha: 1)
    case .neutral:
      return UIColor.white.withAlphaComponent(0.95)
    }
  }
}
