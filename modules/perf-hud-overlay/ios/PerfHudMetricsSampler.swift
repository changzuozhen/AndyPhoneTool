import Darwin
import Foundation
import QuartzCore
import UIKit
import os

private final class DisplayLinkProxy {
  weak var owner: PerfHudMetricsSampler?

  init(owner: PerfHudMetricsSampler) {
    self.owner = owner
  }

  @objc func handleTick(_ link: CADisplayLink) {
    owner?.onDisplayTick(link)
  }
}

final class PerfHudMetricsSampler {
  private let lock = NSLock()
  private var displayLink: CADisplayLink?
  private var lastFrameTimestamp: CFTimeInterval = 0
  private var windowFrameCount: Int = 0
  private var windowJankCount: Int = 0
  private var windowWorstFrameMs: Double = 0
  private var windowStartAt: CFTimeInterval = 0
  private var targetFps: Int = 60

  private var lastNetRx: UInt64?
  private var lastNetTx: UInt64?
  private var lastNetAt: TimeInterval?

  private(set) var lastSample = PerfHudSample()
  private(set) var fpsHistory: [Double] = []
  private(set) var jankHistory: [Double] = []
  private(set) var frameMsHistory: [Double] = []
  private(set) var cpuHistory: [Double] = []
  private(set) var memAppHistory: [Double] = []
  private(set) var memAvailHistory: [Double] = []
  private(set) var dlHistory: [Double] = []
  private(set) var thermalHistory: [Double] = []
  private let maxHistory = 24
  private var contextLabel: String?

  func latestSampleSnapshot() -> PerfHudSample {
    lock.lock()
    defer { lock.unlock() }
    return lastSample
  }

  func setContextLabel(_ label: String?) {
    lock.lock()
    contextLabel = label
    lastSample.contextLabel = label
    lock.unlock()
  }

  func startDisplayLink(maxRefreshRateHz: Int?) {
    assert(Thread.isMainThread)
    stopDisplayLink()
    targetFps = max(30, maxRefreshRateHz ?? 60)
    lastFrameTimestamp = 0
    windowFrameCount = 0
    windowJankCount = 0
    windowWorstFrameMs = 0
    windowStartAt = CACurrentMediaTime()

    let proxy = DisplayLinkProxy(owner: self)
    let link = CADisplayLink(target: proxy, selector: #selector(DisplayLinkProxy.handleTick(_:)))
    link.add(to: .main, forMode: .common)
    displayLink = link
  }

  func stopDisplayLink() {
    assert(Thread.isMainThread)
    displayLink?.invalidate()
    displayLink = nil
    lastFrameTimestamp = 0
  }

  fileprivate func onDisplayTick(_ link: CADisplayLink) {
    let ts = link.timestamp
    lock.lock()
    defer { lock.unlock() }
    if lastFrameTimestamp == 0 {
      lastFrameTimestamp = ts
      windowStartAt = ts
      return
    }
    let deltaSec = ts - lastFrameTimestamp
    lastFrameTimestamp = ts
    guard deltaSec > 0 && deltaSec < 1.0 else { return }

    let deltaMs = deltaSec * 1000.0
    windowFrameCount += 1
    if deltaMs > windowWorstFrameMs {
      windowWorstFrameMs = deltaMs
    }
    // 超过预期帧周期 1.5 倍且大于 22ms 记为一次掉帧（兼容 60Hz / 120Hz ProMotion）
    let expectedMs = 1000.0 / Double(max(30, targetFps))
    let jankThresholdMs = max(22.0, expectedMs * 1.5)
    if deltaMs > jankThresholdMs {
      windowJankCount += 1
    }
  }

  private func appendHistory(_ buffer: inout [Double], value: Double) {
    buffer.append(value)
    if buffer.count > maxHistory {
      buffer.removeFirst(buffer.count - maxHistory)
    }
  }

  func collectSample() -> (sample: PerfHudSample, histories: [String: [Double]]) {
    let cpuPct = Self.readProcessCpuPercent()
    let mem = Self.readProcessMemory()
    let thermal = Self.thermalLabel(ProcessInfo.processInfo.thermalState)
    let net = readNetworkRate()

    let batteryLevel: Double? = {
      if !UIDevice.current.isBatteryMonitoringEnabled {
        UIDevice.current.isBatteryMonitoringEnabled = true
      }
      let lvl = UIDevice.current.batteryLevel
      return lvl >= 0 ? Double(lvl) : nil
    }()

    lock.lock()
    let now = CACurrentMediaTime()
    let elapsed = max(0.05, now - windowStartAt)
    var measuredFps: Int? = lastSample.fps
    if windowFrameCount > 0 {
      let rawFps = Int((Double(windowFrameCount) / elapsed).rounded())
      measuredFps = min(max(rawFps, 1), max(targetFps, 120))
    }
    let janks = windowJankCount
    let worstMs = windowWorstFrameMs > 0 ? windowWorstFrameMs : nil

    windowFrameCount = 0
    windowJankCount = 0
    windowWorstFrameMs = 0
    windowStartAt = now

    let sample = PerfHudSample(
      timestamp: Int64(Date().timeIntervalSince1970 * 1000),
      fps: measuredFps,
      targetFps: targetFps,
      jankCount: janks,
      worstFrameMs: worstMs,
      cpuPercent: cpuPct,
      memAppBytes: mem.footprintBytes,
      memAvailBytes: mem.availableBytes,
      downloadBps: net.dlBps,
      uploadBps: net.ulBps,
      thermalState: thermal,
      batteryLevel: batteryLevel,
      contextLabel: contextLabel
    )
    lastSample = sample

    if let f = measuredFps {
      appendHistory(&fpsHistory, value: Double(f))
    }
    appendHistory(&jankHistory, value: Double(janks))
    if let ms = worstMs {
      appendHistory(&frameMsHistory, value: ms)
    }
    if let c = cpuPct {
      appendHistory(&cpuHistory, value: c)
    }
    if let memApp = mem.footprintBytes {
      appendHistory(&memAppHistory, value: Double(memApp) / (1024.0 * 1024.0))
    }
    if let memAvail = mem.availableBytes {
      appendHistory(&memAvailHistory, value: Double(memAvail) / (1024.0 * 1024.0))
    }
    appendHistory(&dlHistory, value: Double(net.dlBps))
    appendHistory(&thermalHistory, value: PerfHudFormat.thermalLevel(thermal))

    let histories: [String: [Double]] = [
      "fps": fpsHistory,
      "jank": jankHistory,
      "frameMs": frameMsHistory,
      "cpu": cpuHistory,
      "memApp": memAppHistory,
      "memAvail": memAvailHistory,
      "net": dlHistory,
      "thermal": thermalHistory,
    ]
    let result = (sample, histories)
    lock.unlock()
    return result
  }

  private static func readProcessCpuPercent() -> Double? {
    var threadsList: thread_act_array_t?
    var threadsCount = mach_msg_type_number_t(0)
    let kr = task_threads(mach_task_self_, &threadsList, &threadsCount)
    guard kr == KERN_SUCCESS, let list = threadsList else {
      return nil
    }
    defer {
      let size = vm_size_t(Int(threadsCount) * MemoryLayout<thread_t>.stride)
      vm_deallocate(mach_task_self_, vm_address_t(bitPattern: list), size)
    }

    var totalUsage: Double = 0
    for idx in 0..<Int(threadsCount) {
      var info = thread_basic_info()
      var infoCount = mach_msg_type_number_t(
        MemoryLayout<thread_basic_info_data_t>.stride / MemoryLayout<natural_t>.stride
      )
      let infoResult = withUnsafeMutablePointer(to: &info) { ptr in
        ptr.withMemoryRebound(to: integer_t.self, capacity: Int(infoCount)) { rebound in
          thread_info(list[idx], thread_flavor_t(THREAD_BASIC_INFO), rebound, &infoCount)
        }
      }
      if infoResult == KERN_SUCCESS && (info.flags & TH_FLAGS_IDLE) == 0 {
        totalUsage += (Double(info.cpu_usage) / Double(TH_USAGE_SCALE)) * 100.0
      }
    }

    let cores = Double(max(1, ProcessInfo.processInfo.activeProcessorCount))
    return min(100.0, max(0.0, totalUsage / cores))
  }

  private static func readProcessMemory() -> (footprintBytes: Int64?, availableBytes: Int64?) {
    var vmInfo = task_vm_info_data_t()
    var count = mach_msg_type_number_t(
      MemoryLayout<task_vm_info_data_t>.stride / MemoryLayout<natural_t>.stride
    )
    let kr = withUnsafeMutablePointer(to: &vmInfo) { ptr in
      ptr.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { rebound in
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), rebound, &count)
      }
    }
    let footprint: Int64? = kr == KERN_SUCCESS ? Int64(clamping: vmInfo.phys_footprint) : nil
    let rawAvail = os_proc_available_memory()
    let avail: Int64? = rawAvail > 0 ? Int64(clamping: rawAvail) : nil
    return (footprint, avail)
  }

  private static func thermalLabel(_ state: ProcessInfo.ThermalState) -> String {
    switch state {
    case .nominal: return "nominal"
    case .fair: return "fair"
    case .serious: return "serious"
    case .critical: return "critical"
    @unknown default: return "unknown"
    }
  }

  private func readNetworkRate() -> (dlBps: Int64, ulBps: Int64) {
    let now = ProcessInfo.processInfo.systemUptime
    let totals = Self.readInterfaceTotals()

    guard let prevRx = lastNetRx, let prevTx = lastNetTx, let prevAt = lastNetAt else {
      lastNetRx = totals.rx
      lastNetTx = totals.tx
      lastNetAt = now
      return (0, 0)
    }

    let elapsed = max(0.05, now - prevAt)
    let rxDelta = totals.rx >= prevRx ? (totals.rx - prevRx) : 0
    let txDelta = totals.tx >= prevTx ? (totals.tx - prevTx) : 0
    lastNetRx = totals.rx
    lastNetTx = totals.tx
    lastNetAt = now

    return (
      dlBps: Int64(Double(rxDelta) / elapsed),
      ulBps: Int64(Double(txDelta) / elapsed)
    )
  }

  private static func readInterfaceTotals() -> (rx: UInt64, tx: UInt64) {
    var ifaddrPtr: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&ifaddrPtr) == 0, let first = ifaddrPtr else {
      return (0, 0)
    }
    defer { freeifaddrs(ifaddrPtr) }

    var rx: UInt64 = 0
    var tx: UInt64 = 0
    var seen = Set<String>()
    var cursor: UnsafeMutablePointer<ifaddrs>? = first

    while let current = cursor {
      let ifa = current.pointee
      if let addr = ifa.ifa_addr, addr.pointee.sa_family == UInt8(AF_LINK), ifa.ifa_data != nil {
        let name = String(cString: ifa.ifa_name)
        if !seen.contains(name) && (name == "en0" || name.hasPrefix("en") || name.hasPrefix("pdp_ip")) {
          seen.insert(name)
          let data = ifa.ifa_data!.assumingMemoryBound(to: if_data.self).pointee
          rx &+= UInt64(data.ifi_ibytes)
          tx &+= UInt64(data.ifi_obytes)
        }
      }
      cursor = ifa.ifa_next
    }
    return (rx, tx)
  }
}
