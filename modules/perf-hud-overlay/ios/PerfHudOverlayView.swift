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
    guard values.count >= 2 else { return }
    let barCount = min(values.count, 20)
    let slice = Array(values.suffix(barCount))
    let gap: CGFloat = 1.5
    let totalGap = gap * CGFloat(max(0, barCount - 1))
    let barWidth = max(1.5, (rect.width - totalGap) / CGFloat(barCount))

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

final class PerfHudOverlayView: UIView {
  private let blurView = UIVisualEffectView(effect: UIBlurEffect(style: .systemUltraThinMaterialDark))
  private let bgOverlay = UIView()
  private let contentStack = UIStackView()
  private let metricsRow = UIStackView()
  private let sparklineRow = UIStackView()
  private let fpsSpark = PerfHudSparklineView()
  private let cpuSpark = PerfHudSparklineView()
  private let netSpark = PerfHudSparklineView()

  private var config = PerfHudConfig()
  private var lastSample = PerfHudSample()
  private var fpsHist: [Double] = []
  private var cpuHist: [Double] = []
  private var dlHist: [Double] = []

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
    metricsRow.spacing = 8
    contentStack.addArrangedSubview(metricsRow)

    sparklineRow.axis = .horizontal
    sparklineRow.alignment = .fill
    sparklineRow.distribution = .fillEqually
    sparklineRow.spacing = 8
    sparklineRow.heightAnchor.constraint(equalToConstant: 18).isActive = true
    sparklineRow.addArrangedSubview(makeSparkContainer(title: "FPS", view: fpsSpark))
    sparklineRow.addArrangedSubview(makeSparkContainer(title: "CPU", view: cpuSpark))
    sparklineRow.addArrangedSubview(makeSparkContainer(title: "NET", view: netSpark))
    contentStack.addArrangedSubview(sparklineRow)

    NSLayoutConstraint.activate([
      blurView.topAnchor.constraint(equalTo: topAnchor),
      blurView.bottomAnchor.constraint(equalTo: bottomAnchor),
      blurView.leadingAnchor.constraint(equalTo: leadingAnchor),
      blurView.trailingAnchor.constraint(equalTo: trailingAnchor),

      bgOverlay.topAnchor.constraint(equalTo: topAnchor),
      bgOverlay.bottomAnchor.constraint(equalTo: bottomAnchor),
      bgOverlay.leadingAnchor.constraint(equalTo: leadingAnchor),
      bgOverlay.trailingAnchor.constraint(equalTo: trailingAnchor),

      contentStack.topAnchor.constraint(equalTo: topAnchor, constant: 5),
      contentStack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -5),
      contentStack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 9),
      contentStack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -9),
    ])

    let singleTap = UITapGestureRecognizer(target: self, action: #selector(handleTap))
    singleTap.numberOfTapsRequired = 1
    let doubleTap = UITapGestureRecognizer(target: self, action: #selector(handleDoubleTap))
    doubleTap.numberOfTapsRequired = 2
    singleTap.require(toFail: doubleTap)
    addGestureRecognizer(singleTap)
    addGestureRecognizer(doubleTap)
  }

  private func makeSparkContainer(title: String, view: PerfHudSparklineView) -> UIView {
    let wrap = UIView()
    let lbl = UILabel()
    lbl.text = title
    lbl.font = .monospacedSystemFont(ofSize: 8.5, weight: .semibold)
    lbl.textColor = UIColor.white.withAlphaComponent(0.55)
    lbl.translatesAutoresizingMaskIntoConstraints = false
    view.translatesAutoresizingMaskIntoConstraints = false
    wrap.addSubview(lbl)
    wrap.addSubview(view)
    NSLayoutConstraint.activate([
      lbl.leadingAnchor.constraint(equalTo: wrap.leadingAnchor),
      lbl.centerYAnchor.constraint(equalTo: wrap.centerYAnchor),
      lbl.widthAnchor.constraint(equalToConstant: 20),
      view.leadingAnchor.constraint(equalTo: lbl.trailingAnchor, constant: 2),
      view.trailingAnchor.constraint(equalTo: wrap.trailingAnchor),
      view.topAnchor.constraint(equalTo: wrap.topAnchor, constant: 1),
      view.bottomAnchor.constraint(equalTo: wrap.bottomAnchor, constant: -1),
    ])
    return wrap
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
    fpsHist: [Double],
    cpuHist: [Double],
    dlHist: [Double]
  ) {
    self.config = config
    self.lastSample = sample
    self.fpsHist = fpsHist
    self.cpuHist = cpuHist
    self.dlHist = dlHist
    render()
  }

  private func render() {
    alpha = CGFloat(config.opacity)
    let isStrip = config.layout == "strip"
    let isCard = config.layout == "card"

    let fontSize: CGFloat = {
      switch config.size {
      case "sm": return isStrip ? 9.5 : 10
      case "lg": return isStrip ? 11.5 : 12.5
      default: return isStrip ? 10.5 : 11
      }
    }()

    layer.cornerRadius = isStrip ? 8 : (isCard ? 12 : 14)

    var worstSeverity: PerfHudSeverity = .ok
    for key in config.metrics {
      let sev = PerfHudFormat.severity(for: key, sample: lastSample)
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
    metricsRow.distribution = isStrip ? .equalSpacing : .fill
    metricsRow.spacing = isStrip ? 4 : (config.size == "sm" ? 6 : 8)

    for key in config.metrics {
      let label = makeMetricLabel(key: key, fontSize: fontSize)
      metricsRow.addArrangedSubview(label)
    }

    sparklineRow.isHidden = !isCard
    if isCard {
      let fpsMax = Double(max(60, lastSample.targetFps ?? 60))
      let netMax = max(256 * 1024, dlHist.max() ?? 256 * 1024)
      fpsSpark.update(values: fpsHist, maxScale: fpsMax, color: UIColor(red: 0.29, green: 0.87, blue: 0.50, alpha: 1))
      cpuSpark.update(values: cpuHist, maxScale: 100, color: UIColor(red: 0.38, green: 0.70, blue: 1.0, alpha: 1))
      netSpark.update(values: dlHist, maxScale: netMax, color: UIColor(red: 0.98, green: 0.75, blue: 0.28, alpha: 1))
    }
  }

  private func makeMetricLabel(key: String, fontSize: CGFloat) -> UILabel {
    let label = UILabel()
    label.adjustsFontSizeToFitWidth = true
    label.minimumScaleFactor = 0.78
    label.lineBreakMode = .byClipping

    let (prefix, value) = formatMetricPair(key: key)
    let sev = config.autoWarnHighlight ? PerfHudFormat.severity(for: key, sample: lastSample) : .neutral
    let valueColor = color(for: sev)
    let labelColor = UIColor.white.withAlphaComponent(0.60)

    let attr = NSMutableAttributedString()
    if config.showLabels && !prefix.isEmpty {
      attr.append(NSAttributedString(
        string: "\(prefix) ",
        attributes: [
          .font: UIFont.monospacedSystemFont(ofSize: max(8, fontSize - 1.5), weight: .medium),
          .foregroundColor: labelColor,
        ]
      ))
    }
    attr.append(NSAttributedString(
      string: value,
      attributes: [
        .font: UIFont.monospacedSystemFont(ofSize: fontSize, weight: .bold),
        .foregroundColor: valueColor,
      ]
    ))

    if config.theme == "minimal" {
      label.layer.shadowColor = UIColor.black.cgColor
      label.layer.shadowOpacity = 0.9
      label.layer.shadowRadius = 2.0
      label.layer.shadowOffset = CGSize(width: 0, height: 1)
    } else {
      label.layer.shadowOpacity = 0
    }

    label.attributedText = attr
    return label
  }

  private func formatMetricPair(key: String) -> (String, String) {
    switch key {
    case "fps":
      let v = lastSample.fps.map { "\($0)" } ?? "—"
      return ("FPS", v)
    case "jank":
      return ("J", "\(lastSample.jankCount)")
    case "frameMs":
      let v = lastSample.worstFrameMs.map { String(format: "%.0fms", $0) } ?? "—"
      return ("MS", v)
    case "cpu":
      let v = lastSample.cpuPercent.map { String(format: "%.0f%%", $0) } ?? "—"
      return ("CPU", v)
    case "memApp":
      return ("MEM", PerfHudFormat.bytesCompact(lastSample.memAppBytes))
    case "memAvail":
      return ("FREE", PerfHudFormat.bytesCompact(lastSample.memAvailBytes))
    case "net":
      return ("↓", PerfHudFormat.speedCompact(lastSample.downloadBps))
    case "thermal":
      return ("T", PerfHudFormat.thermalShort(lastSample.thermalState))
    case "battery":
      let v = lastSample.batteryLevel.map { String(format: "%.0f%%", $0 * 100) } ?? "—"
      return ("BAT", v)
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
