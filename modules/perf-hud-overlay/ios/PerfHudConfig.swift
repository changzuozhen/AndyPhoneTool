import Foundation

struct PerfHudConfig {
  static let allMetrics: [String] = [
    "fps", "jank", "frameMs", "cpu", "memApp", "memAvail", "net", "thermal", "battery"
  ]

  var layout: String = "pill"        // pill | strip | card
  var theme: String = "glass"        // glass | obsidian | minimal | alert
  var size: String = "md"            // sm | md | lg
  var stripPosition: String = "top"  // top | bottom
  var opacity: Double = 0.94         // 0.35 ... 1.0
  var intervalMs: Int = 1000         // 500 | 1000 | 2000
  var metrics: [String] = ["fps", "cpu", "memAvail", "net", "thermal"]
  var passThrough: Bool = false
  var showLabels: Bool = true
  var autoWarnHighlight: Bool = true
  var onlyShowOnAlert: Bool = false

  static func from(dict: [String: Any]?, fallback: PerfHudConfig = PerfHudConfig()) -> PerfHudConfig {
    guard let dict else { return fallback }
    var cfg = fallback

    if let rawLayout = dict["layout"] as? String,
       ["pill", "strip", "card"].contains(rawLayout) {
      cfg.layout = rawLayout
    }
    if let rawTheme = dict["theme"] as? String,
       ["glass", "obsidian", "minimal", "alert"].contains(rawTheme) {
      cfg.theme = rawTheme
    }
    if let rawSize = dict["size"] as? String,
       ["sm", "md", "lg"].contains(rawSize) {
      cfg.size = rawSize
    }
    if let rawPos = dict["stripPosition"] as? String,
       ["top", "bottom"].contains(rawPos) {
      cfg.stripPosition = rawPos
    }
    if let rawOpacity = (dict["opacity"] as? NSNumber)?.doubleValue, rawOpacity.isFinite {
      cfg.opacity = min(1.0, max(0.35, rawOpacity))
    }
    if let rawInterval = (dict["intervalMs"] as? NSNumber)?.intValue,
       [500, 1000, 2000].contains(rawInterval) {
      cfg.intervalMs = rawInterval
    }
    if let rawMetrics = dict["metrics"] as? [Any] {
      var seen = Set<String>()
      var next: [String] = []
      for item in rawMetrics {
        guard let key = item as? String, allMetrics.contains(key), !seen.contains(key) else {
          continue
        }
        seen.insert(key)
        next.append(key)
      }
      if !next.isEmpty {
        cfg.metrics = next
      }
    }
    if let rawPass = dict["passThrough"] as? Bool {
      cfg.passThrough = rawPass
    }
    if let rawLabels = dict["showLabels"] as? Bool {
      cfg.showLabels = rawLabels
    }
    if let rawWarn = dict["autoWarnHighlight"] as? Bool {
      cfg.autoWarnHighlight = rawWarn
    }
    if let rawOnlyAlert = dict["onlyShowOnAlert"] as? Bool {
      cfg.onlyShowOnAlert = rawOnlyAlert
    }
    return cfg
  }
}

struct PerfHudSample {
  var timestamp: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
  var fps: Int?
  var targetFps: Int?
  var jankCount: Int = 0
  var worstFrameMs: Double?
  var cpuPercent: Double?
  var memAppBytes: Int64?
  var memAvailBytes: Int64?
  var downloadBps: Int64 = 0
  var uploadBps: Int64 = 0
  var thermalState: String = "unknown"
  var batteryLevel: Double?
  var contextLabel: String?

  func toDict(running: Bool) -> [String: Any] {
    var dict: [String: Any] = [
      "platform": "ios",
      "running": running,
      "timestamp": timestamp,
      "jankCount": jankCount,
      "downloadBps": downloadBps,
      "uploadBps": uploadBps,
      "thermalState": thermalState,
    ]
    if let fps { dict["fps"] = fps }
    if let targetFps { dict["targetFps"] = targetFps }
    if let worstFrameMs { dict["worstFrameMs"] = (worstFrameMs * 10).rounded() / 10 }
    if let cpuPercent { dict["cpuPercent"] = (cpuPercent * 10).rounded() / 10 }
    if let memAppBytes { dict["memAppBytes"] = memAppBytes }
    if let memAvailBytes { dict["memAvailBytes"] = memAvailBytes }
    if let batteryLevel { dict["batteryLevel"] = batteryLevel }
    if let contextLabel { dict["contextLabel"] = contextLabel }
    return dict
  }
}

enum PerfHudSeverity {
  case ok
  case warn
  case critical
  case neutral

  var isAlert: Bool {
    self == .warn || self == .critical
  }

  var rawString: String {
    switch self {
    case .ok: return "ok"
    case .warn: return "warn"
    case .critical: return "critical"
    case .neutral: return "neutral"
    }
  }
}

enum PerfHudFormat {
  static func thermalLevel(_ state: String) -> Double {
    switch state {
    case "nominal": return 0
    case "fair": return 1
    case "serious": return 2
    case "critical": return 3
    default: return 0
    }
  }

  static func valueText(for key: String, sample: PerfHudSample) -> String {
    switch key {
    case "fps":
      return sample.fps.map { "\($0)" } ?? "—"
    case "jank":
      return "\(sample.jankCount)"
    case "frameMs":
      return sample.worstFrameMs.map { String(format: "%.0fms", $0) } ?? "—"
    case "cpu":
      return sample.cpuPercent.map { String(format: "%.0f%%", $0) } ?? "—"
    case "memApp":
      return bytesCompact(sample.memAppBytes)
    case "memAvail":
      return bytesCompact(sample.memAvailBytes)
    case "net":
      return speedCompact(sample.downloadBps)
    case "thermal":
      return thermalShort(sample.thermalState)
    case "battery":
      return sample.batteryLevel.map { String(format: "%.0f%%", $0 * 100) } ?? "—"
    default:
      return "—"
    }
  }
  static func bytesCompact(_ bytes: Int64?) -> String {
    guard let bytes, bytes >= 0 else { return "—" }
    let mb = Double(bytes) / (1024.0 * 1024.0)
    if mb >= 1024.0 {
      return String(format: "%.1fG", mb / 1024.0)
    }
    return String(format: "%.0fM", mb)
  }

  static func speedCompact(_ bps: Int64) -> String {
    let safe = max(0, bps)
    if safe < 1024 { return "\(safe)B" }
    let kb = Double(safe) / 1024.0
    if kb < 1024 {
      return kb >= 100 ? String(format: "%.0fK", kb) : String(format: "%.0fK", kb)
    }
    let mb = kb / 1024.0
    return mb >= 10 ? String(format: "%.0fM", mb) : String(format: "%.1fM", mb)
  }

  static func thermalShort(_ state: String) -> String {
    switch state {
    case "nominal": return "凉"
    case "fair": return "温"
    case "serious": return "热"
    case "critical": return "烫"
    default: return "—"
    }
  }

  static func severity(for key: String, sample: PerfHudSample) -> PerfHudSeverity {
    switch key {
    case "fps":
      guard let fps = sample.fps else { return .neutral }
      if fps < 30 { return .critical }
      if fps < 48 { return .warn }
      return .ok
    case "jank":
      if sample.jankCount >= 8 { return .critical }
      if sample.jankCount >= 3 { return .warn }
      return .ok
    case "frameMs":
      guard let ms = sample.worstFrameMs else { return .neutral }
      if ms >= 33 { return .critical }
      if ms >= 20 { return .warn }
      return .ok
    case "cpu":
      guard let cpu = sample.cpuPercent else { return .neutral }
      if cpu >= 85 { return .critical }
      if cpu >= 65 { return .warn }
      return .ok
    case "memAvail":
      guard let avail = sample.memAvailBytes else { return .neutral }
      let mb = Double(avail) / (1024.0 * 1024.0)
      if mb < 250 { return .critical }
      if mb < 500 { return .warn }
      return .ok
    case "thermal":
      switch sample.thermalState {
      case "critical": return .critical
      case "serious": return .warn
      case "nominal": return .ok
      default: return .neutral
      }
    default:
      return .neutral
    }
  }
}

final class PerfHudAlertTracker {
  private struct HysteresisEntry {
    var effectiveSeverity: PerfHudSeverity
    var holdRemaining: Int
  }

  private struct EmitEntry {
    var severity: PerfHudSeverity
    var timestampMs: Int64
  }

  private let holdCycles: Int
  private let throttleMs: Int64
  private var hysteresis: [String: HysteresisEntry] = [:]
  private var lastEmit: [String: EmitEntry] = [:]

  init(holdCycles: Int = 2, throttleMs: Int64 = 10_000) {
    self.holdCycles = max(0, holdCycles)
    self.throttleMs = throttleMs
  }

  func reset() {
    hysteresis.removeAll()
    lastEmit.removeAll()
  }

  func evaluate(
    metrics: [String],
    sample: PerfHudSample,
    highlightEnabled: Bool
  ) -> (effectiveSeverities: [String: PerfHudSeverity], anomalies: [[String: Any]]) {
    var effective: [String: PerfHudSeverity] = [:]
    var anomalies: [[String: Any]] = []

    let keysToCheck = Set(metrics + ["fps", "cpu", "net"])
    let visibleSet = Set(metrics)

    for key in keysToCheck {
      let raw = PerfHudFormat.severity(for: key, sample: sample)
      let prevEntry = hysteresis[key]
      let prevSeverity = prevEntry?.effectiveSeverity ?? .neutral
      let nextEntry = stepHysteresis(prev: prevEntry, raw: raw)
      hysteresis[key] = nextEntry
      effective[key] = nextEntry.effectiveSeverity

      guard highlightEnabled, visibleSet.contains(key), nextEntry.effectiveSeverity.isAlert else {
        continue
      }
      if shouldEmit(key: key, severity: nextEntry.effectiveSeverity, nowMs: sample.timestamp) {
        lastEmit[key] = EmitEntry(severity: nextEntry.effectiveSeverity, timestampMs: sample.timestamp)
        anomalies.append([
          "key": key,
          "severity": nextEntry.effectiveSeverity.rawString,
          "value": PerfHudFormat.valueText(for: key, sample: sample),
          "previousSeverity": prevSeverity.rawString,
          "contextLabel": sample.contextLabel ?? NSNull(),
          "timestamp": sample.timestamp,
          "fps": sample.fps ?? NSNull(),
          "cpuPercent": sample.cpuPercent.map { ($0 * 10).rounded() / 10 } ?? NSNull(),
          "memAvailBytes": sample.memAvailBytes ?? NSNull(),
          "thermalState": sample.thermalState,
          "jankCount": sample.jankCount,
        ])
      }
    }

    return (effective, anomalies)
  }

  private func stepHysteresis(prev: HysteresisEntry?, raw: PerfHudSeverity) -> HysteresisEntry {
    if raw == .critical {
      return HysteresisEntry(effectiveSeverity: .critical, holdRemaining: holdCycles)
    }
    if raw == .warn {
      if let prev, prev.effectiveSeverity == .critical, prev.holdRemaining > 0 {
        return HysteresisEntry(effectiveSeverity: .critical, holdRemaining: prev.holdRemaining - 1)
      }
      return HysteresisEntry(effectiveSeverity: .warn, holdRemaining: holdCycles)
    }
    if let prev, prev.effectiveSeverity.isAlert, prev.holdRemaining > 0 {
      return HysteresisEntry(effectiveSeverity: prev.effectiveSeverity, holdRemaining: prev.holdRemaining - 1)
    }
    return HysteresisEntry(effectiveSeverity: raw, holdRemaining: 0)
  }

  private func shouldEmit(key: String, severity: PerfHudSeverity, nowMs: Int64) -> Bool {
    guard let prev = lastEmit[key] else { return true }
    if prev.severity == .warn && severity == .critical { return true }
    if prev.severity != severity { return true }
    return (nowMs - prev.timestampMs) >= throttleMs
  }
}
