import Darwin
import Foundation
import UIKit
import os

enum DeviceTelemetryCollector {
  static func collect() -> [String: Any] {
    let processInfo = ProcessInfo.processInfo
    let mem = collectMemory()
    let storage = collectStorage()
    let screen = collectScreenMetrics()
    let network = collectNetworkInterfaces()
    let isIosAppOnMac = processInfo.isiOSAppOnMac
    #if targetEnvironment(macCatalyst)
    let isMacCatalyst = true
    #else
    let isMacCatalyst = false
    #endif
    let userInterfaceIdiom = resolveUserInterfaceIdiom(
      isIosAppOnMac: isIosAppOnMac,
      isMacCatalyst: isMacCatalyst
    )

    var result: [String: Any] = [
      "platform": "ios",
      "timestamp": Int64(Date().timeIntervalSince1970 * 1000),
      "deviceModelId": machineIdentifier(),
      "socManufacturer": "Apple",
      "cpuCount": processInfo.processorCount,
      "activeCpuCount": processInfo.activeProcessorCount,
      "cpuFrequenciesKhz": [Int](),
      "memoryTotalBytes": Int64(processInfo.physicalMemory),
      "thermalState": thermalStateLabel(processInfo.thermalState),
      "isIosAppOnMac": isIosAppOnMac,
      "isMacCatalyst": isMacCatalyst,
      "userInterfaceIdiom": userInterfaceIdiom,
      "vpnActive": network.vpnActive,
      "interfaces": network.items,
    ]

    if let used = mem.usedBytes { result["memoryUsedBytes"] = used }
    if let available = mem.availableBytes { result["memoryAvailableBytes"] = available }
    if let active = mem.activeBytes { result["memoryActiveBytes"] = active }
    if let wired = mem.wiredBytes { result["memoryWiredBytes"] = wired }
    if let compressed = mem.compressedBytes { result["memoryCompressedBytes"] = compressed }
    if let appAvail = mem.appAvailableBytes { result["appAvailableMemoryBytes"] = appAvail }

    if let totalStorage = storage.totalBytes { result["storageTotalBytes"] = totalStorage }
    if let availStorage = storage.availableBytes { result["storageAvailableBytes"] = availStorage }

    if let w = screen.widthPx { result["screenWidthPx"] = w }
    if let h = screen.heightPx { result["screenHeightPx"] = h }
    if let scale = screen.scale { result["screenScale"] = scale }
    if let fps = screen.maxFps { result["maxRefreshRateHz"] = fps }

    return result
  }

  private static func machineIdentifier() -> String {
    var systemInfo = utsname()
    uname(&systemInfo)
    let mirror = Mirror(reflecting: systemInfo.machine)
    return mirror.children.reduce(into: "") { acc, element in
      guard let value = element.value as? Int8, value != 0 else { return }
      acc.append(Character(UnicodeScalar(UInt8(value))))
    }
  }

  private static func thermalStateLabel(_ state: ProcessInfo.ThermalState) -> String {
    switch state {
    case .nominal:
      return "nominal"
    case .fair:
      return "fair"
    case .serious:
      return "serious"
    case .critical:
      return "critical"
    @unknown default:
      return "unknown"
    }
  }

  private struct MemoryStats {
    let usedBytes: Int64?
    let availableBytes: Int64?
    let activeBytes: Int64?
    let wiredBytes: Int64?
    let compressedBytes: Int64?
    let appAvailableBytes: Int64?
  }

  private static func collectMemory() -> MemoryStats {
    var vmStats = vm_statistics64()
    var count = mach_msg_type_number_t(
      MemoryLayout<vm_statistics64_data_t>.stride / MemoryLayout<integer_t>.stride
    )
    let pageSize = UInt64(max(1, sysconf(_SC_PAGESIZE)))

    let kr = withUnsafeMutablePointer(to: &vmStats) { pointer in
      pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { rebound in
        host_statistics64(mach_host_self(), HOST_VM_INFO64, rebound, &count)
      }
    }

    let appAvail = Int64(os_proc_available_memory())
    guard kr == KERN_SUCCESS else {
      return MemoryStats(
        usedBytes: nil,
        availableBytes: appAvail > 0 ? appAvail : nil,
        activeBytes: nil,
        wiredBytes: nil,
        compressedBytes: nil,
        appAvailableBytes: appAvail > 0 ? appAvail : nil
      )
    }

    let active = UInt64(vmStats.active_count) &* pageSize
    let inactive = UInt64(vmStats.inactive_count) &* pageSize
    let wired = UInt64(vmStats.wire_count) &* pageSize
    let compressed = UInt64(vmStats.compressor_page_count) &* pageSize
    let free = UInt64(vmStats.free_count) &* pageSize

    let used = active &+ wired &+ compressed
    let totalPhysical = ProcessInfo.processInfo.physicalMemory
    let available = totalPhysical > used ? (totalPhysical - used) : (free &+ inactive)

    return MemoryStats(
      usedBytes: Int64(clamping: used),
      availableBytes: Int64(clamping: available),
      activeBytes: Int64(clamping: active),
      wiredBytes: Int64(clamping: wired),
      compressedBytes: Int64(clamping: compressed),
      appAvailableBytes: appAvail > 0 ? appAvail : nil
    )
  }

  private static func collectStorage() -> (totalBytes: Int64?, availableBytes: Int64?) {
    let url = URL(fileURLWithPath: NSHomeDirectory())
    do {
      let values = try url.resourceValues(forKeys: [
        .volumeTotalCapacityKey,
        .volumeAvailableCapacityForImportantUsageKey,
        .volumeAvailableCapacityKey,
      ])
      let total = values.volumeTotalCapacity.map { Int64($0) }
      let avail = values.volumeAvailableCapacityForImportantUsage
        ?? values.volumeAvailableCapacity.map { Int64($0) }
      return (total, avail)
    } catch {
      return (nil, nil)
    }
  }

  private static func resolveUserInterfaceIdiom(
    isIosAppOnMac: Bool,
    isMacCatalyst: Bool
  ) -> String {
    if isIosAppOnMac || isMacCatalyst {
      return "mac"
    }
    let block: () -> String = {
      switch UIDevice.current.userInterfaceIdiom {
      case .pad:
        return "pad"
      case .phone:
        return "phone"
      default:
        return "unknown"
      }
    }
    if Thread.isMainThread {
      return block()
    }
    return DispatchQueue.main.sync(execute: block)
  }

  private static func collectScreenMetrics() -> (
    widthPx: Int?,
    heightPx: Int?,
    scale: Double?,
    maxFps: Int?
  ) {
    let block: () -> (Int?, Int?, Double?, Int?) = {
      guard let screen = UIApplication.shared.connectedScenes
        .compactMap({ $0 as? UIWindowScene })
        .first?.screen else {
        return (nil, nil, nil, nil)
      }
      let nativeBounds = screen.nativeBounds
      let widthPx = nativeBounds.width.isFinite && nativeBounds.width > 0
        ? Int(nativeBounds.width)
        : nil
      let heightPx = nativeBounds.height.isFinite && nativeBounds.height > 0
        ? Int(nativeBounds.height)
        : nil
      let scale = screen.scale.isFinite && screen.scale > 0
        ? Double(screen.scale)
        : nil
      let maxFps = screen.maximumFramesPerSecond > 0
        ? screen.maximumFramesPerSecond
        : nil
      return (widthPx, heightPx, scale, maxFps)
    }

    if Thread.isMainThread {
      return block()
    }
    return DispatchQueue.main.sync(execute: block)
  }

  private final class InterfaceBuilder {
    let name: String
    let kind: String
    var up = false
    var ipv4: String?
    var netmask: String?
    var ipv6: String?
    var mtu: Int?
    var rxBytes: Int64?
    var txBytes: Int64?

    init(name: String, kind: String) {
      self.name = name
      self.kind = kind
    }

    func toDict() -> [String: Any] {
      var dict: [String: Any] = [
        "name": name,
        "kind": kind,
        "up": up,
      ]
      if let ipv4 { dict["ipv4"] = ipv4 }
      if let netmask { dict["netmask"] = netmask }
      if let ipv6 { dict["ipv6"] = ipv6 }
      if let mtu { dict["mtu"] = mtu }
      if let rxBytes { dict["rxBytes"] = rxBytes }
      if let txBytes { dict["txBytes"] = txBytes }
      return dict
    }
  }

  private static func collectNetworkInterfaces() -> (vpnActive: Bool, items: [[String: Any]]) {
    var ifaddrPtr: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&ifaddrPtr) == 0, let first = ifaddrPtr else {
      return (false, [])
    }
    defer { freeifaddrs(ifaddrPtr) }

    var map: [String: InterfaceBuilder] = [:]
    var vpnActive = false
    var ptr: UnsafeMutablePointer<ifaddrs>? = first

    while let current = ptr {
      let ifa = current.pointee
      let name = String(cString: ifa.ifa_name)
      let flags = Int32(ifa.ifa_flags)
      let isLoopback = (flags & IFF_LOOPBACK) != 0
      let isUp = (flags & IFF_UP) != 0 && (flags & IFF_RUNNING) != 0

      if !isLoopback, let addr = ifa.ifa_addr {
        let kind = classifyInterface(name)
        if kind == "wifi" || kind == "cellular" || kind == "vpn" || kind == "ethernet" || kind == "bridge" {
          let builder = map[name] ?? {
            let b = InterfaceBuilder(name: name, kind: kind)
            map[name] = b
            return b
          }()
          if isUp {
            builder.up = true
          }

          let family = addr.pointee.sa_family
          if family == UInt8(AF_INET) {
            if let ip = formatSockAddr(addr), !ip.hasPrefix("169.254.") {
              builder.ipv4 = ip
              if let maskAddr = ifa.ifa_netmask {
                builder.netmask = formatSockAddr(maskAddr)
              }
              if kind == "vpn" && isUp {
                vpnActive = true
              }
            }
          } else if family == UInt8(AF_INET6) {
            if let ip6 = formatSockAddr(addr) {
              if builder.ipv6 == nil || !ip6.hasPrefix("fe80:") {
                builder.ipv6 = ip6
              }
              if kind == "vpn" && isUp {
                vpnActive = true
              }
            }
          } else if family == UInt8(AF_LINK), let rawData = ifa.ifa_data {
            let link = rawData.assumingMemoryBound(to: if_data.self).pointee
            builder.mtu = Int(link.ifi_mtu)
            builder.rxBytes = Int64(clamping: link.ifi_ibytes)
            builder.txBytes = Int64(clamping: link.ifi_obytes)
          }
        }
      }

      ptr = ifa.ifa_next
    }

    let items = map.values
      .filter { $0.ipv4 != nil || $0.ipv6 != nil || ($0.rxBytes ?? 0) > 0 }
      .sorted { lhs, rhs in
        if lhs.up != rhs.up { return lhs.up && !rhs.up }
        return lhs.name < rhs.name
      }
      .map { $0.toDict() }

    return (vpnActive, items)
  }

  private static func classifyInterface(_ name: String) -> String {
    if name == "en0" { return "wifi" }
    if name.hasPrefix("en") { return "ethernet" }
    if name.hasPrefix("pdp_ip") { return "cellular" }
    if name.hasPrefix("utun") || name.hasPrefix("ipsec") || name.hasPrefix("ppp") {
      return "vpn"
    }
    if name.hasPrefix("bridge") { return "bridge" }
    return "other"
  }

  private static func formatSockAddr(_ addr: UnsafePointer<sockaddr>) -> String? {
    var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
    let length = socklen_t(addr.pointee.sa_len)
    let result = getnameinfo(
      addr,
      length,
      &host,
      socklen_t(host.count),
      nil,
      0,
      NI_NUMERICHOST
    )
    guard result == 0 else { return nil }
    let raw = String(cString: host)
    return raw.split(separator: "%", maxSplits: 1).first.map(String.init) ?? raw
  }
}
