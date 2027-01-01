import Darwin
import Foundation

struct OverlayConfigData {
  var style: String = "sparkline"
  var unitMode: String = "byte"
  var intervalMs: Int = 1000
  var idleFade: Bool = true
  var edgeSnap: Bool = true
  var mixAudio: Bool = true

  func toDict() -> [String: Any] {
    [
      "style": style,
      "unitMode": unitMode,
      "intervalMs": intervalMs,
      "idleFade": idleFade,
      "edgeSnap": edgeSnap,
      "mixAudio": mixAudio,
    ]
  }
}

struct SpeedSample {
  let downloadBps: Int64
  let uploadBps: Int64
  let linkType: String
  let interfaceName: String
  let sessionRxBytes: Int64
  let sessionTxBytes: Int64
  let peakDownloadBps: Int64
  let peakUploadBps: Int64

  func toDict() -> [String: Any] {
    [
      "downloadBps": downloadBps,
      "uploadBps": uploadBps,
      "linkType": linkType,
      "interfaceName": interfaceName,
      "sessionRxBytes": sessionRxBytes,
      "sessionTxBytes": sessionTxBytes,
      "peakDownloadBps": peakDownloadBps,
      "peakUploadBps": peakUploadBps,
    ]
  }
}

final class OverlayConfigStore {
  static let shared = OverlayConfigStore()
  private let defaultsKey = "andy_net_speed_overlay_config_v1"
  private let lock = NSLock()
  private var cached: OverlayConfigData?

  private init() {}

  func getConfig() -> OverlayConfigData {
    lock.lock()
    defer { lock.unlock() }
    if let cached {
      return cached
    }
    var cfg = OverlayConfigData()
    if let dict = UserDefaults.standard.dictionary(forKey: defaultsKey) {
      if let s = dict["style"] as? String { cfg.style = sanitizeStyle(s) }
      if let u = dict["unitMode"] as? String { cfg.unitMode = (u == "bit") ? "bit" : "byte" }
      if let i = dict["intervalMs"] as? Int { cfg.intervalMs = sanitizeInterval(i) }
      if let f = dict["idleFade"] as? Bool { cfg.idleFade = f }
      if let e = dict["edgeSnap"] as? Bool { cfg.edgeSnap = e }
      if let m = dict["mixAudio"] as? Bool { cfg.mixAudio = m }
    }
    cached = cfg
    return cfg
  }

  @discardableResult
  func updateConfig(patch: [String: Any]) -> OverlayConfigData {
    let next: OverlayConfigData = {
      var cfg = getConfig()
      lock.lock()
      defer { lock.unlock() }
      if let s = patch["style"] as? String { cfg.style = sanitizeStyle(s) }
      if let u = patch["unitMode"] as? String { cfg.unitMode = (u == "bit") ? "bit" : "byte" }
      if let i = patch["intervalMs"] as? Int { cfg.intervalMs = sanitizeInterval(i) }
      else if let d = patch["intervalMs"] as? Double { cfg.intervalMs = sanitizeInterval(Int(d)) }
      if let f = patch["idleFade"] as? Bool { cfg.idleFade = f }
      if let e = patch["edgeSnap"] as? Bool { cfg.edgeSnap = e }
      if let m = patch["mixAudio"] as? Bool { cfg.mixAudio = m }

      UserDefaults.standard.set(cfg.toDict(), forKey: defaultsKey)
      cached = cfg
      return cfg
    }()
    return next
  }

  private func sanitizeStyle(_ raw: String) -> String {
    switch raw {
    case "sparkline", "compact", "minimal":
      return raw
    default:
      return "sparkline"
    }
  }

  private func sanitizeInterval(_ raw: Int) -> Int {
    switch raw {
    case 500, 1000, 2000:
      return raw
    default:
      return 1000
    }
  }
}

final class NetSpeedMonitor {
  private let lock = NSLock()
  private var lastWifiRxBytes: UInt64?
  private var lastWifiTxBytes: UInt64?
  private var lastEthRxBytes: UInt64?
  private var lastEthTxBytes: UInt64?
  private var lastPdpRxBytes: UInt64?
  private var lastPdpTxBytes: UInt64?
  private var lastSampleAt: TimeInterval?

  private var sessionRxTotal: Int64 = 0
  private var sessionTxTotal: Int64 = 0
  private var peakDownload: Int64 = 0
  private var peakUpload: Int64 = 0
  private var historyPoints: [(Int64, Int64)] = []
  private let maxHistoryCount = 30

  private(set) var lastSample = SpeedSample(
    downloadBps: 0,
    uploadBps: 0,
    linkType: "unknown",
    interfaceName: "",
    sessionRxBytes: 0,
    sessionTxBytes: 0,
    peakDownloadBps: 0,
    peakUploadBps: 0
  )

  func sample() -> SpeedSample {
    lock.lock()
    defer { lock.unlock() }

    let now = ProcessInfo.processInfo.systemUptime
    let snapshot = readInterfaceBytes()

    guard
      let lastWifiRx = lastWifiRxBytes,
      let lastWifiTx = lastWifiTxBytes,
      let lastEthRx = lastEthRxBytes,
      let lastEthTx = lastEthTxBytes,
      let lastPdpRx = lastPdpRxBytes,
      let lastPdpTx = lastPdpTxBytes,
      let lastSampleAt
    else {
      lastWifiRxBytes = snapshot.wifiRx
      lastWifiTxBytes = snapshot.wifiTx
      lastEthRxBytes = snapshot.ethRx
      lastEthTxBytes = snapshot.ethTx
      lastPdpRxBytes = snapshot.pdpRx
      lastPdpTxBytes = snapshot.pdpTx
      self.lastSampleAt = now
      lastSample = SpeedSample(
        downloadBps: 0,
        uploadBps: 0,
        linkType: snapshot.defaultLinkType,
        interfaceName: snapshot.defaultIfaceName,
        sessionRxBytes: sessionRxTotal,
        sessionTxBytes: sessionTxTotal,
        peakDownloadBps: peakDownload,
        peakUploadBps: peakUpload
      )
      return lastSample
    }

    let elapsed = max(now - lastSampleAt, 0.001)
    let wifiRxDelta = snapshot.wifiRx >= lastWifiRx ? (snapshot.wifiRx - lastWifiRx) : 0
    let wifiTxDelta = snapshot.wifiTx >= lastWifiTx ? (snapshot.wifiTx - lastWifiTx) : 0
    let ethRxDelta = snapshot.ethRx >= lastEthRx ? (snapshot.ethRx - lastEthRx) : 0
    let ethTxDelta = snapshot.ethTx >= lastEthTx ? (snapshot.ethTx - lastEthTx) : 0
    let pdpRxDelta = snapshot.pdpRx >= lastPdpRx ? (snapshot.pdpRx - lastPdpRx) : 0
    let pdpTxDelta = snapshot.pdpTx >= lastPdpTx ? (snapshot.pdpTx - lastPdpTx) : 0

    let totalRxDelta = wifiRxDelta &+ ethRxDelta &+ pdpRxDelta
    let totalTxDelta = wifiTxDelta &+ ethTxDelta &+ pdpTxDelta

    let downloadBps = Int64(Double(totalRxDelta) / elapsed)
    let uploadBps = Int64(Double(totalTxDelta) / elapsed)

    let wifiActivity = wifiRxDelta &+ wifiTxDelta
    let ethActivity = ethRxDelta &+ ethTxDelta
    let pdpActivity = pdpRxDelta &+ pdpTxDelta
    let activeLinkType: String
    let activeIface: String
    if pdpActivity > wifiActivity && pdpActivity > ethActivity {
      activeLinkType = "cellular"
      activeIface = snapshot.firstPdpIface.isEmpty ? "pdp_ip0" : snapshot.firstPdpIface
    } else if ethActivity > wifiActivity {
      activeLinkType = "ethernet"
      activeIface = snapshot.firstEthIface.isEmpty ? "en1" : snapshot.firstEthIface
    } else if wifiActivity > 0 {
      activeLinkType = "wifi"
      activeIface = snapshot.firstWifiIface.isEmpty ? "en0" : snapshot.firstWifiIface
    } else {
      activeLinkType = snapshot.defaultLinkType
      activeIface = snapshot.defaultIfaceName
    }

    sessionRxTotal += Int64(min(totalRxDelta, UInt64(Int64.max / 2)))
    sessionTxTotal += Int64(min(totalTxDelta, UInt64(Int64.max / 2)))
    if downloadBps > peakDownload { peakDownload = downloadBps }
    if uploadBps > peakUpload { peakUpload = uploadBps }

    lastWifiRxBytes = snapshot.wifiRx
    lastWifiTxBytes = snapshot.wifiTx
    lastEthRxBytes = snapshot.ethRx
    lastEthTxBytes = snapshot.ethTx
    lastPdpRxBytes = snapshot.pdpRx
    lastPdpTxBytes = snapshot.pdpTx
    self.lastSampleAt = now

    historyPoints.append((max(downloadBps, 0), max(uploadBps, 0)))
    if historyPoints.count > maxHistoryCount {
      historyPoints.removeFirst(historyPoints.count - maxHistoryCount)
    }

    lastSample = SpeedSample(
      downloadBps: max(downloadBps, 0),
      uploadBps: max(uploadBps, 0),
      linkType: activeLinkType,
      interfaceName: activeIface,
      sessionRxBytes: sessionRxTotal,
      sessionTxBytes: sessionTxTotal,
      peakDownloadBps: peakDownload,
      peakUploadBps: peakUpload
    )
    return lastSample
  }

  func recentHistory() -> [(Int64, Int64)] {
    lock.lock()
    defer { lock.unlock() }
    return historyPoints
  }

  func resetSession() {
    lock.lock()
    defer { lock.unlock() }
    sessionRxTotal = 0
    sessionTxTotal = 0
    peakDownload = 0
    peakUpload = 0
    historyPoints.removeAll()
    lastSample = SpeedSample(
      downloadBps: lastSample.downloadBps,
      uploadBps: lastSample.uploadBps,
      linkType: lastSample.linkType,
      interfaceName: lastSample.interfaceName,
      sessionRxBytes: 0,
      sessionTxBytes: 0,
      peakDownloadBps: 0,
      peakUploadBps: 0
    )
  }

  private struct InterfaceSnapshot {
    let wifiRx: UInt64
    let wifiTx: UInt64
    let ethRx: UInt64
    let ethTx: UInt64
    let pdpRx: UInt64
    let pdpTx: UInt64
    let firstWifiIface: String
    let firstEthIface: String
    let firstPdpIface: String
    let defaultLinkType: String
    let defaultIfaceName: String
  }

  private func readInterfaceBytes() -> InterfaceSnapshot {
    var ifaddrPointer: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&ifaddrPointer) == 0, let firstAddress = ifaddrPointer else {
      return InterfaceSnapshot(
        wifiRx: 0, wifiTx: 0, ethRx: 0, ethTx: 0, pdpRx: 0, pdpTx: 0,
        firstWifiIface: "", firstEthIface: "", firstPdpIface: "",
        defaultLinkType: "unknown", defaultIfaceName: ""
      )
    }

    defer { freeifaddrs(ifaddrPointer) }

    var wifiRx: UInt64 = 0
    var wifiTx: UInt64 = 0
    var ethRx: UInt64 = 0
    var ethTx: UInt64 = 0
    var pdpRx: UInt64 = 0
    var pdpTx: UInt64 = 0
    var firstWifiIface = ""
    var firstEthIface = ""
    var firstPdpIface = ""
    var wifiUpWithAddr = false
    var ethUpWithAddr = false
    var pdpUpWithAddr = false
    var seenLink = Set<String>()
    var pointer: UnsafeMutablePointer<ifaddrs>? = firstAddress

    while let current = pointer {
      let interface = current.pointee
      let name = String(cString: interface.ifa_name)
      let flags = Int32(interface.ifa_flags)
      let isUp = (flags & IFF_UP) != 0 && (flags & IFF_RUNNING) != 0

      if let addr = interface.ifa_addr {
        let family = addr.pointee.sa_family
        if family == UInt8(AF_LINK), interface.ifa_data != nil, !seenLink.contains(name) {
          let data = interface.ifa_data!.assumingMemoryBound(to: if_data.self).pointee
          if name == "en0" {
            wifiRx &+= UInt64(data.ifi_ibytes)
            wifiTx &+= UInt64(data.ifi_obytes)
            firstWifiIface = name
            seenLink.insert(name)
          } else if name.hasPrefix("en") {
            ethRx &+= UInt64(data.ifi_ibytes)
            ethTx &+= UInt64(data.ifi_obytes)
            if firstEthIface.isEmpty || name < firstEthIface {
              firstEthIface = name
            }
            seenLink.insert(name)
          } else if name.hasPrefix("pdp_ip") {
            pdpRx &+= UInt64(data.ifi_ibytes)
            pdpTx &+= UInt64(data.ifi_obytes)
            if firstPdpIface.isEmpty || name == "pdp_ip0" {
              firstPdpIface = name
            }
            seenLink.insert(name)
          }
        } else if isUp && (family == UInt8(AF_INET) || family == UInt8(AF_INET6)) {
          if name == "en0" { wifiUpWithAddr = true }
          else if name.hasPrefix("en") { ethUpWithAddr = true }
          else if name.hasPrefix("pdp_ip") { pdpUpWithAddr = true }
        }
      }

      pointer = interface.ifa_next
    }

    let defaultLinkType: String
    let defaultIface: String
    if wifiUpWithAddr {
      defaultLinkType = "wifi"
      defaultIface = firstWifiIface.isEmpty ? "en0" : firstWifiIface
    } else if ethUpWithAddr {
      defaultLinkType = "ethernet"
      defaultIface = firstEthIface.isEmpty ? "en1" : firstEthIface
    } else if pdpUpWithAddr {
      defaultLinkType = "cellular"
      defaultIface = firstPdpIface.isEmpty ? "pdp_ip0" : firstPdpIface
    } else if !firstWifiIface.isEmpty {
      defaultLinkType = "wifi"
      defaultIface = firstWifiIface
    } else if !firstEthIface.isEmpty {
      defaultLinkType = "ethernet"
      defaultIface = firstEthIface
    } else if !firstPdpIface.isEmpty {
      defaultLinkType = "cellular"
      defaultIface = firstPdpIface
    } else {
      defaultLinkType = "unknown"
      defaultIface = ""
    }

    return InterfaceSnapshot(
      wifiRx: wifiRx,
      wifiTx: wifiTx,
      ethRx: ethRx,
      ethTx: ethTx,
      pdpRx: pdpRx,
      pdpTx: pdpTx,
      firstWifiIface: firstWifiIface,
      firstEthIface: firstEthIface,
      firstPdpIface: firstPdpIface,
      defaultLinkType: defaultLinkType,
      defaultIfaceName: defaultIface
    )
  }
}

enum NetSpeedFormatter {
  static func format(bytesPerSecond: Int64, unitMode: String = "byte") -> String {
    let safe = max(bytesPerSecond, 0)
    if unitMode == "bit" {
      let bits = Double(safe) * 8.0
      if bits < 1000.0 {
        return "\(Int64(bits)) bps"
      }
      let kbps = bits / 1000.0
      if kbps < 1000.0 {
        return String(format: "%.1f Kbps", kbps)
      }
      let mbps = kbps / 1000.0
      if mbps < 1000.0 {
        return String(format: "%.1f Mbps", mbps)
      }
      return String(format: "%.2f Gbps", mbps / 1000.0)
    }

    if safe < 1024 {
      return "\(safe) B/s"
    }
    let kb = Double(safe) / 1024.0
    if kb < 1024.0 {
      return String(format: "%.1f KB/s", kb)
    }
    let mb = kb / 1024.0
    if mb < 1024.0 {
      return String(format: "%.1f MB/s", mb)
    }
    return String(format: "%.2f GB/s", mb / 1024.0)
  }

  static func formatTotal(bytes: Int64) -> String {
    let safe = max(bytes, 0)
    if safe < 1024 {
      return "\(safe) B"
    }
    let kb = Double(safe) / 1024.0
    if kb < 1024.0 {
      return String(format: "%.1f KB", kb)
    }
    let mb = kb / 1024.0
    if mb < 1024.0 {
      return String(format: "%.1f MB", mb)
    }
    return String(format: "%.2f GB", mb / 1024.0)
  }
}
