import CryptoKit
import ExpoModulesCore
import Foundation
import Security
#if canImport(UIKit)
import UIKit
#endif

internal struct RejectedCertificate {
  let fingerprint: String
  let subject: String?
}

private func normalizeFingerprint(_ raw: String?) -> String {
  guard let raw else { return "" }
  return raw
    .trimmingCharacters(in: .whitespacesAndNewlines)
    .uppercased()
}

private func sha256HexColon(of data: Data) -> String {
  SHA256.hash(data: data)
    .map { String(format: "%02X", $0) }
    .joined(separator: ":")
}

private func sha256HexCompact(of string: String) -> String {
  SHA256.hash(data: Data(string.utf8))
    .map { String(format: "%02x", $0) }
    .joined()
}

private func mapUrlError(_ error: NSError) -> (code: String, message: String) {
  switch error.code {
  case NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed:
    return ("DNS_FAILED", error.localizedDescription)
  case NSURLErrorCannotConnectToHost,
    NSURLErrorNetworkConnectionLost,
    NSURLErrorNotConnectedToInternet,
    NSURLErrorInternationalRoamingOff,
    NSURLErrorDataNotAllowed:
    return ("CONNECTION_FAILED", error.localizedDescription)
  case NSURLErrorTimedOut:
    return ("TIMEOUT", error.localizedDescription)
  case NSURLErrorAppTransportSecurityRequiresSecureConnection:
    return ("ATS_BLOCKED", error.localizedDescription)
  case NSURLErrorSecureConnectionFailed,
    NSURLErrorServerCertificateHasBadDate,
    NSURLErrorServerCertificateUntrusted,
    NSURLErrorServerCertificateHasUnknownRoot,
    NSURLErrorServerCertificateNotYetValid,
    NSURLErrorClientCertificateRejected,
    NSURLErrorClientCertificateRequired:
    return ("TLS_ERROR", error.localizedDescription)
  default:
    return ("NETWORK_ERROR", error.localizedDescription)
  }
}

private func makeEphemeralSession(
  timeoutMs: Int,
  delegate: NasServerTrustDelegate
) -> URLSession {
  let config = URLSessionConfiguration.ephemeral
  let timeoutSec = max(3.0, min(120.0, Double(timeoutMs) / 1000.0))
  config.timeoutIntervalForRequest = timeoutSec
  config.timeoutIntervalForResource = max(timeoutSec * 2.0, 30.0)
  config.requestCachePolicy = .reloadIgnoringLocalCacheData
  config.httpCookieStorage = nil
  config.urlCache = nil
  return URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
}

internal final class NasServerTrustDelegate: NSObject, URLSessionDelegate, URLSessionTaskDelegate,
  @unchecked Sendable
{
  private let pinnedFingerprint: String
  private let lock = NSLock()
  private var rejectedCert: RejectedCertificate?

  init(pinnedSha256: String?) {
    self.pinnedFingerprint = normalizeFingerprint(pinnedSha256)
    super.init()
  }

  func takeRejection() -> RejectedCertificate? {
    lock.lock()
    defer { lock.unlock() }
    let value = rejectedCert
    rejectedCert = nil
    return value
  }

  private func recordRejection(_ cert: RejectedCertificate) {
    lock.lock()
    defer { lock.unlock() }
    rejectedCert = cert
  }

  @objc func urlSession(
    _ session: URLSession,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    handleChallenge(challenge, completionHandler: completionHandler)
  }

  @objc func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    handleChallenge(challenge, completionHandler: completionHandler)
  }

  private func handleChallenge(
    _ challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
      let serverTrust = challenge.protectionSpace.serverTrust
    else {
      completionHandler(.performDefaultHandling, nil)
      return
    }

    // 1. 系统 CA 信任链校验通过，直接放行
    var trustError: CFError?
    if SecTrustEvaluateWithError(serverTrust, &trustError) {
      completionHandler(.useCredential, URLCredential(trust: serverTrust))
      return
    }

    // 2. 自签名 / 域名不匹配证书：提取叶证书指纹（失败则 fail closed）
    guard let chain = SecTrustCopyCertificateChain(serverTrust) as? [SecCertificate],
      let leaf = chain.first
    else {
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }

    let der = SecCertificateCopyData(leaf) as Data
    let fingerprint = sha256HexColon(of: der)
    let subject = SecCertificateCopySubjectSummary(leaf) as String?

    // 3. 仅当用户显式固定过该精确指纹时放行
    if !pinnedFingerprint.isEmpty && pinnedFingerprint == fingerprint {
      completionHandler(.useCredential, URLCredential(trust: serverTrust))
      return
    }

    // 4. 未固定或指纹变化：记录证书信息并拒绝，交由 UI 提示确认
    recordRejection(RejectedCertificate(fingerprint: fingerprint, subject: subject))
    completionHandler(.cancelAuthenticationChallenge, nil)
  }
}

private func buildErrorDict(
  error: Error,
  delegate: NasServerTrustDelegate,
  includeBodyText: Bool
) -> [String: Any] {
  var dict: [String: Any] = [
    "ok": false,
    "status": 0,
  ]
  if includeBodyText {
    dict["bodyText"] = ""
  }
  if let rejected = delegate.takeRejection() {
    dict["tlsUntrusted"] = true
    dict["certFingerprint"] = rejected.fingerprint
    if let subject = rejected.subject, !subject.isEmpty {
      dict["certSubject"] = subject
    }
    dict["errorCode"] = "TLS_UNTRUSTED"
    dict["errorMessage"] = "Untrusted TLS certificate"
    return dict
  }

  let nsError = error as NSError
  let mapped = mapUrlError(nsError)
  dict["errorCode"] = mapped.code
  dict["osErrorCode"] = nsError.code
  dict["errorMessage"] = mapped.message
  return dict
}

private func resolveLocalFileURL(from rawUri: String) -> URL? {
  if let parsed = URL(string: rawUri), parsed.isFileURL {
    return parsed
  }
  if rawUri.hasPrefix("/") {
    return URL(fileURLWithPath: rawUri)
  }
  return nil
}

private func escapeMultipartValue(_ value: String) -> String {
  value
    .replacingOccurrences(of: "\\", with: "\\\\")
    .replacingOccurrences(of: "\"", with: "\\\"")
    .replacingOccurrences(of: "\r", with: "")
    .replacingOccurrences(of: "\n", with: "")
}

private let maxScanDepth = 6
private let maxDeletedUris = 2000
private let cacheHitLruTouchSec: TimeInterval = 300.0
private let defaultOrphanTmpMinAgeMs: Int64 = 5 * 60 * 1000
private let defaultMinDeleteAgeMs: Int64 = 60 * 1000

private let tlsOnlyCacheSpecs: [(name: String, bucketId: String)] = [
  ("nas-tls-cache", "image_cache_tls")
]

private let allCacheSpecs: [(name: String, bucketId: String)] = [
  ("nas-tls-cache", "image_cache_tls"),
  ("com.hackemist.SDImageCache", "image_cache_engine"),
  ("image_manager_disk_cache", "image_cache_engine"),
  ("ExpoImage", "image_cache_engine"),
  ("com.bumptech.glide", "image_cache_engine"),
]

private func makeSkippedGcResult(reason: String) -> [String: Any] {
  [
    "ran": false,
    "skipped": true,
    "cancelled": false,
    "reason": reason,
    "scannedBytes": Int64(0),
    "scannedFiles": 0,
    "deletedCount": 0,
    "freedBytes": Int64(0),
    "remainingBytes": Int64(0),
    "remainingFiles": 0,
    "deletedUris": [String](),
    "durationMs": Int64(0),
  ]
}

private func normalizePathForMatch(_ raw: String) -> String {
  let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
  if trimmed.hasSuffix("/") && trimmed.count > 1 {
    return String(trimmed.dropLast())
  }
  return trimmed
}

private func buildProtectedUriSet(_ rawUris: [String]) -> Set<String> {
  var result = Set<String>()
  for raw in rawUris {
    let trimmed = normalizePathForMatch(raw)
    guard !trimmed.isEmpty else { continue }
    result.insert(trimmed)
    if let url = URL(string: trimmed), url.isFileURL {
      result.insert(normalizePathForMatch(url.path))
    }
  }
  return result
}

private func buildProtectedKeyList(_ rawKeys: [String]) -> [String] {
  rawKeys
    .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
    .filter { !$0.isEmpty }
}

private func isCacheFileProtected(
  uri: String,
  path: String,
  relativePath: String,
  name: String,
  protectedUris: Set<String>,
  protectedKeys: [String]
) -> Bool {
  if !protectedUris.isEmpty {
    if protectedUris.contains(normalizePathForMatch(uri))
      || protectedUris.contains(normalizePathForMatch(path))
    {
      return true
    }
  }
  if !protectedKeys.isEmpty {
    let lowerName = name.lowercased()
    let lowerRel = relativePath.lowercased()
    let lowerPath = path.lowercased()
    for key in protectedKeys {
      if lowerName == key || lowerName.hasPrefix("\(key).") {
        return true
      }
      if key.count >= 12 && (lowerRel.contains(key) || (key.contains("/") && lowerPath.contains(key))) {
        return true
      }
    }
  }
  return false
}

private struct ScannedCacheFile {
  let url: URL
  let uri: String
  let path: String
  let relativePath: String
  let name: String
  let bucketId: String
  let sizeBytes: Int64
  let modifiedMs: Int64
  let isOrphanTmp: Bool
  let isProtected: Bool
}

private final class CacheGcBackgroundTask: @unchecked Sendable {
  private let lock = NSLock()
  private var isFinished = false
  private var isCancelled = false
  #if canImport(UIKit)
  private var taskId: UIBackgroundTaskIdentifier = .invalid
  #endif

  var cancelled: Bool {
    lock.lock()
    defer { lock.unlock() }
    return isCancelled
  }

  func begin(enabled: Bool) {
    #if canImport(UIKit)
    guard enabled else { return }
    let startBlock = { [weak self] in
      guard let self else { return }
      self.lock.lock()
      if self.isFinished {
        self.lock.unlock()
        return
      }
      self.lock.unlock()

      let id = UIApplication.shared.beginBackgroundTask(withName: "AndyPhoneTool.CacheGC") {
        [weak self] in
        self?.markCancelledAndEnd()
      }

      self.lock.lock()
      if self.isFinished || self.isCancelled {
        self.lock.unlock()
        if id != .invalid {
          UIApplication.shared.endBackgroundTask(id)
        }
        return
      }
      self.taskId = id
      self.lock.unlock()
    }
    if Thread.isMainThread {
      startBlock()
    } else {
      DispatchQueue.main.async(execute: startBlock)
    }
    #endif
  }

  private func markCancelledAndEnd() {
    #if canImport(UIKit)
    lock.lock()
    isCancelled = true
    isFinished = true
    let id = taskId
    taskId = .invalid
    lock.unlock()
    if id != .invalid {
      if Thread.isMainThread {
        UIApplication.shared.endBackgroundTask(id)
      } else {
        DispatchQueue.main.async {
          UIApplication.shared.endBackgroundTask(id)
        }
      }
    }
    #endif
  }

  func end() {
    #if canImport(UIKit)
    lock.lock()
    isFinished = true
    let id = taskId
    taskId = .invalid
    lock.unlock()
    guard id != .invalid else { return }
    if Thread.isMainThread {
      UIApplication.shared.endBackgroundTask(id)
    } else {
      DispatchQueue.main.async {
        UIApplication.shared.endBackgroundTask(id)
      }
    }
    #else
    lock.lock()
    isFinished = true
    lock.unlock()
    #endif
  }
}

public final class NasTlsClientModule: Module {
  private static let cacheGcQueue = DispatchQueue(
    label: "com.andyphonetool.nas.cachegc",
    qos: .utility
  )
  private static let cacheGcStateLock = NSLock()
  private static var cacheGcRunning = false

  private static func tryAcquireCacheGc() -> Bool {
    cacheGcStateLock.lock()
    defer { cacheGcStateLock.unlock() }
    if cacheGcRunning {
      return false
    }
    cacheGcRunning = true
    return true
  }

  private static func releaseCacheGc() {
    cacheGcStateLock.lock()
    cacheGcRunning = false
    cacheGcStateLock.unlock()
  }

  public func definition() -> ModuleDefinition {
    Name("NasTlsClient")

    Function("isSupported") {
      true
    }

    AsyncFunction("getTextAsync") { (options: [String: Any], promise: Promise) in
      guard let urlString = options["url"] as? String,
        let url = URL(string: urlString),
        let scheme = url.scheme?.lowercased(),
        scheme == "http" || scheme == "https"
      else {
        promise.resolve([
          "ok": false,
          "status": 0,
          "bodyText": "",
          "errorCode": "INVALID_URL",
          "errorMessage": "Invalid URL",
        ])
        return
      }

      let pinnedSha256 = options["pinnedSha256"] as? String
      let timeoutMs = (options["timeoutMs"] as? NSNumber)?.intValue ?? 5_000
      let headers = options["headers"] as? [String: String] ?? [:]

      var request = URLRequest(url: url)
      request.httpMethod = "GET"
      for (key, value) in headers {
        request.setValue(value, forHTTPHeaderField: key)
      }

      let delegate = NasServerTrustDelegate(pinnedSha256: pinnedSha256)
      let session = makeEphemeralSession(timeoutMs: timeoutMs, delegate: delegate)

      let task = session.dataTask(with: request) { data, response, error in
        defer { session.finishTasksAndInvalidate() }
        if let error {
          promise.resolve(buildErrorDict(error: error, delegate: delegate, includeBodyText: true))
          return
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let bodyText = data.map { String(decoding: $0, as: UTF8.self) } ?? ""
        promise.resolve([
          "ok": (200...299).contains(status),
          "status": status,
          "bodyText": bodyText,
        ])
      }
      task.resume()
    }

    AsyncFunction("postFormAsync") { (options: [String: Any], promise: Promise) in
      guard let urlString = options["url"] as? String,
        let url = URL(string: urlString),
        let scheme = url.scheme?.lowercased(),
        scheme == "http" || scheme == "https"
      else {
        promise.resolve([
          "ok": false,
          "status": 0,
          "bodyText": "",
          "errorCode": "INVALID_URL",
          "errorMessage": "Invalid URL",
        ])
        return
      }

      let body = options["body"] as? String ?? ""
      let pinnedSha256 = options["pinnedSha256"] as? String
      let timeoutMs = (options["timeoutMs"] as? NSNumber)?.intValue ?? 20_000
      let headers = options["headers"] as? [String: String] ?? [:]

      var request = URLRequest(url: url)
      request.httpMethod = "POST"
      request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
      for (key, value) in headers {
        request.setValue(value, forHTTPHeaderField: key)
      }
      request.httpBody = Data(body.utf8)

      let delegate = NasServerTrustDelegate(pinnedSha256: pinnedSha256)
      let session = makeEphemeralSession(timeoutMs: timeoutMs, delegate: delegate)

      let task = session.dataTask(with: request) { data, response, error in
        defer { session.finishTasksAndInvalidate() }
        if let error {
          promise.resolve(buildErrorDict(error: error, delegate: delegate, includeBodyText: true))
          return
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let bodyText = data.map { String(decoding: $0, as: UTF8.self) } ?? ""
        promise.resolve([
          "ok": (200...299).contains(status),
          "status": status,
          "bodyText": bodyText,
        ])
      }
      task.resume()
    }

    AsyncFunction("uploadMultipartAsync") { (options: [String: Any], promise: Promise) in
      guard let urlString = options["url"] as? String,
        let url = URL(string: urlString),
        let scheme = url.scheme?.lowercased(),
        scheme == "http" || scheme == "https"
      else {
        promise.resolve([
          "ok": false,
          "status": 0,
          "bodyText": "",
          "errorCode": "INVALID_URL",
          "errorMessage": "Invalid URL",
        ])
        return
      }

      guard let fileFieldName = options["fileFieldName"] as? String,
        let fileUri = options["fileUri"] as? String,
        let fileName = options["fileName"] as? String,
        let fileURL = resolveLocalFileURL(from: fileUri)
      else {
        promise.resolve([
          "ok": false,
          "status": 0,
          "bodyText": "",
          "errorCode": "INVALID_FILE",
          "errorMessage": "Invalid file URI",
        ])
        return
      }

      let fileData: Data
      do {
        fileData = try Data(contentsOf: fileURL)
      } catch {
        promise.resolve([
          "ok": false,
          "status": 0,
          "bodyText": "",
          "errorCode": "FILE_READ_ERROR",
          "errorMessage": error.localizedDescription,
        ])
        return
      }

      let fields = options["fields"] as? [[String]] ?? []
      let mimeType = (options["mimeType"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
      let safeMimeType = (mimeType?.isEmpty == false) ? mimeType! : "application/octet-stream"
      let pinnedSha256 = options["pinnedSha256"] as? String
      let timeoutMs = (options["timeoutMs"] as? NSNumber)?.intValue ?? 30_000

      let boundary = "----AndyPhoneToolBoundary\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))"
      var body = Data()

      for pair in fields where pair.count >= 2 {
        let key = escapeMultipartValue(pair[0])
        let value = pair[1]
        body.append(Data("--\(boundary)\r\n".utf8))
        body.append(Data("Content-Disposition: form-data; name=\"\(key)\"\r\n\r\n".utf8))
        body.append(Data("\(value)\r\n".utf8))
      }

      // 保持文件分片置于表单末尾以兼容 DSM 7 DS2 接口规范
      let safeField = escapeMultipartValue(fileFieldName)
      let safeName = escapeMultipartValue(fileName)
      body.append(Data("--\(boundary)\r\n".utf8))
      body.append(
        Data("Content-Disposition: form-data; name=\"\(safeField)\"; filename=\"\(safeName)\"\r\n".utf8)
      )
      body.append(Data("Content-Type: \(safeMimeType)\r\n\r\n".utf8))
      body.append(fileData)
      body.append(Data("\r\n--\(boundary)--\r\n".utf8))

      var request = URLRequest(url: url)
      request.httpMethod = "POST"
      request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
      request.httpBody = body

      let delegate = NasServerTrustDelegate(pinnedSha256: pinnedSha256)
      let session = makeEphemeralSession(timeoutMs: timeoutMs, delegate: delegate)

      let task = session.dataTask(with: request) { data, response, error in
        defer { session.finishTasksAndInvalidate() }
        if let error {
          promise.resolve(buildErrorDict(error: error, delegate: delegate, includeBodyText: true))
          return
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let bodyText = data.map { String(decoding: $0, as: UTF8.self) } ?? ""
        promise.resolve([
          "ok": (200...299).contains(status),
          "status": status,
          "bodyText": bodyText,
        ])
      }
      task.resume()
    }

    AsyncFunction("downloadToCacheAsync") { (options: [String: Any], promise: Promise) in
      guard let urlString = options["url"] as? String,
        let url = URL(string: urlString),
        let scheme = url.scheme?.lowercased(),
        scheme == "http" || scheme == "https"
      else {
        promise.resolve([
          "ok": false,
          "status": 0,
          "errorCode": "INVALID_URL",
          "errorMessage": "Invalid URL",
        ])
        return
      }

      let rawCacheKey = (options["cacheKey"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
      let effectiveKey = (rawCacheKey?.isEmpty == false) ? rawCacheKey! : urlString
      let pinnedSha256 = options["pinnedSha256"] as? String
      let timeoutMs = (options["timeoutMs"] as? NSNumber)?.intValue ?? 20_000

      let fm = FileManager.default
      guard let cachesRoot = fm.urls(for: .cachesDirectory, in: .userDomainMask).first else {
        promise.resolve([
          "ok": false,
          "status": 0,
          "errorCode": "CACHE_ERROR",
          "errorMessage": "Caches directory unavailable",
        ])
        return
      }

      let cacheDir = cachesRoot.appendingPathComponent("nas-tls-cache", isDirectory: true)
      do {
        try fm.createDirectory(at: cacheDir, withIntermediateDirectories: true)
      } catch {
        promise.resolve([
          "ok": false,
          "status": 0,
          "errorCode": "CACHE_ERROR",
          "errorMessage": error.localizedDescription,
        ])
        return
      }

      // 始终用 SHA-256 哈希命名缓存文件，避免任意路径穿越字符
      let fileHash = sha256HexCompact(of: effectiveKey)
      let destURL = cacheDir.appendingPathComponent("\(fileHash).img")
      if let attrs = try? fm.attributesOfItem(atPath: destURL.path),
        let fileSize = attrs[.size] as? NSNumber,
        fileSize.intValue > 0
      {
        let now = Date()
        let modifiedAt = attrs[.modificationDate] as? Date
        if modifiedAt == nil || now.timeIntervalSince(modifiedAt!) > cacheHitLruTouchSec {
          try? fm.setAttributes([.modificationDate: now], ofItemAtPath: destURL.path)
        }
        promise.resolve([
          "ok": true,
          "status": 200,
          "fileUri": destURL.absoluteString,
        ])
        return
      }

      var request = URLRequest(url: url)
      request.httpMethod = "GET"

      let delegate = NasServerTrustDelegate(pinnedSha256: pinnedSha256)
      let session = makeEphemeralSession(timeoutMs: timeoutMs, delegate: delegate)

      let task = session.dataTask(with: request) { data, response, error in
        defer { session.finishTasksAndInvalidate() }
        if let error {
          promise.resolve(buildErrorDict(error: error, delegate: delegate, includeBodyText: false))
          return
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200...299).contains(status), let data, !data.isEmpty else {
          promise.resolve([
            "ok": false,
            "status": status,
            "errorCode": "HTTP_ERROR",
            "errorMessage": "HTTP \(status)",
          ])
          return
        }

        do {
          try data.write(to: destURL, options: .atomic)
          promise.resolve([
            "ok": true,
            "status": status,
            "fileUri": destURL.absoluteString,
          ])
        } catch {
          promise.resolve([
            "ok": false,
            "status": status,
            "errorCode": "CACHE_WRITE_ERROR",
            "errorMessage": error.localizedDescription,
          ])
        }
      }
      task.resume()
    }

    Function("getExternalCacheDirUri") { () -> String? in
      nil
    }

    AsyncFunction("scanImageCachesAsync") { (options: [String: Any]?, promise: Promise) in
      let includeEntries = (options?["includeEntries"] as? Bool) ?? false
      let tlsOnly = (options?["tlsOnly"] as? Bool) ?? false
      DispatchQueue.global(qos: .utility).async {
        let fm = FileManager.default
        guard let cachesRoot = fm.urls(for: .cachesDirectory, in: .userDomainMask).first else {
          promise.resolve([
            "totalBytes": 0,
            "totalFiles": 0,
            "tlsBytes": 0,
            "engineBytes": 0,
            "orphanTmpCount": 0,
            "duplicateImgCount": 0,
          ])
          return
        }

        let specs = tlsOnly ? tlsOnlyCacheSpecs : allCacheSpecs

        let keys: [URLResourceKey] = [
          .isRegularFileKey,
          .isDirectoryKey,
          .fileSizeKey,
          .contentModificationDateKey,
        ]

        var tlsBytes: Int64 = 0
        var engineBytes: Int64 = 0
        var totalFiles = 0
        var orphanTmpCount = 0
        var duplicateImgCount = 0
        var entries: [[String: Any]] = []

        for spec in specs {
          let rootURL = cachesRoot.appendingPathComponent(spec.name, isDirectory: true)
          var isDir: ObjCBool = false
          guard fm.fileExists(atPath: rootURL.path, isDirectory: &isDir), isDir.boolValue else {
            continue
          }
          let basePath = rootURL.path
          let baseDepth = rootURL.pathComponents.count
          guard let enumerator = fm.enumerator(
            at: rootURL,
            includingPropertiesForKeys: keys,
            options: [.skipsHiddenFiles]
          ) else {
            continue
          }

          for case let fileURL as URL in enumerator {
            let depth = fileURL.pathComponents.count - baseDepth
            if depth > maxScanDepth {
              enumerator.skipDescendants()
              continue
            }
            guard let values = try? fileURL.resourceValues(forKeys: Set(keys)),
              values.isRegularFile == true
            else {
              continue
            }

            let name = fileURL.lastPathComponent
            let lowerName = name.lowercased()
            let sizeBytes = Int64(max(0, values.fileSize ?? 0))
            let modifiedMs = Int64(((values.contentModificationDate?.timeIntervalSince1970) ?? 0) * 1000)
            let isOrphanTmp = lowerName.hasSuffix(".tmp") || lowerName.hasSuffix(".part")
            let isDuplicateLocalImg = spec.bucketId == "image_cache_engine" && lowerName.hasSuffix(".img")

            totalFiles += 1
            if spec.bucketId == "image_cache_tls" {
              tlsBytes += sizeBytes
            } else {
              engineBytes += sizeBytes
            }
            if isOrphanTmp { orphanTmpCount += 1 }
            if isDuplicateLocalImg { duplicateImgCount += 1 }

            if includeEntries {
              let fullPath = fileURL.path
              let suffix = fullPath.hasPrefix(basePath)
                ? String(fullPath.dropFirst(basePath.count))
                : "/\(name)"
              let cleanSuffix = suffix.hasPrefix("/") ? String(suffix.dropFirst()) : suffix
              entries.append([
                "uri": fileURL.absoluteString,
                "name": name,
                "relativePath": "cache/\(spec.name)/\(cleanSuffix)",
                "bucketId": spec.bucketId,
                "sizeBytes": sizeBytes,
                "modifiedAt": modifiedMs,
                "isOrphanTmp": isOrphanTmp,
                "isDuplicateLocalImg": isDuplicateLocalImg,
              ])
            }
          }
        }

        var result: [String: Any] = [
          "totalBytes": tlsBytes + engineBytes,
          "totalFiles": totalFiles,
          "tlsBytes": tlsBytes,
          "engineBytes": engineBytes,
          "orphanTmpCount": orphanTmpCount,
          "duplicateImgCount": duplicateImgCount,
        ]
        if includeEntries {
          result["entries"] = entries
        }
        promise.resolve(result)
      }
    }

    AsyncFunction("pruneImageCachesBackgroundAsync") { (options: [String: Any], promise: Promise) in
      guard Self.tryAcquireCacheGc() else {
        promise.resolve(makeSkippedGcResult(reason: "already_running"))
        return
      }

      let softLimitBytes = max(0, (options["softLimitBytes"] as? NSNumber)?.int64Value ?? 0)
      let targetBytes = max(0, (options["targetBytes"] as? NSNumber)?.int64Value ?? 0)
      let softLimitFiles = max(0, (options["softLimitFiles"] as? NSNumber)?.intValue ?? 0)
      let targetFiles = max(0, (options["targetFiles"] as? NSNumber)?.intValue ?? 0)
      let orphanTmpMinAgeMs = max(
        0,
        (options["orphanTmpMinAgeMs"] as? NSNumber)?.int64Value ?? defaultOrphanTmpMinAgeMs
      )
      let minDeleteAgeMs = max(
        0,
        (options["minDeleteAgeMs"] as? NSNumber)?.int64Value ?? defaultMinDeleteAgeMs
      )
      let tlsOnly = (options["tlsOnly"] as? Bool) ?? false
      let force = (options["force"] as? Bool) ?? false
      let protectedKeys = buildProtectedKeyList(options["protectedKeys"] as? [String] ?? [])
      let protectedUris = buildProtectedUriSet(options["protectedUris"] as? [String] ?? [])
      let useBackgroundTask = (options["useBackgroundTask"] as? Bool) ?? true

      let bgTask = CacheGcBackgroundTask()
      bgTask.begin(enabled: useBackgroundTask)

      Self.cacheGcQueue.async {
        defer {
          bgTask.end()
          Self.releaseCacheGc()
        }

        let startedMs = Int64(Date().timeIntervalSince1970 * 1000)
        let fm = FileManager.default
        guard let cachesRoot = fm.urls(for: .cachesDirectory, in: .userDomainMask).first else {
          promise.resolve(makeSkippedGcResult(reason: "cache_unavailable"))
          return
        }

        let specs = tlsOnly ? tlsOnlyCacheSpecs : allCacheSpecs
        let keys: [URLResourceKey] = [
          .isRegularFileKey,
          .isDirectoryKey,
          .fileSizeKey,
          .contentModificationDateKey,
        ]

        var files: [ScannedCacheFile] = []
        var scannedBytes: Int64 = 0
        var scannedFiles = 0
        var cancelled = bgTask.cancelled

        for spec in specs {
          if bgTask.cancelled {
            cancelled = true
            break
          }
          let rootURL = cachesRoot.appendingPathComponent(spec.name, isDirectory: true)
          var isDir: ObjCBool = false
          guard fm.fileExists(atPath: rootURL.path, isDirectory: &isDir), isDir.boolValue else {
            continue
          }
          let basePath = rootURL.path
          let baseDepth = rootURL.pathComponents.count
          guard let enumerator = fm.enumerator(
            at: rootURL,
            includingPropertiesForKeys: keys,
            options: [.skipsHiddenFiles]
          ) else {
            continue
          }

          for case let fileURL as URL in enumerator {
            if bgTask.cancelled {
              cancelled = true
              break
            }
            let depth = fileURL.pathComponents.count - baseDepth
            if depth > maxScanDepth {
              enumerator.skipDescendants()
              continue
            }
            guard let values = try? fileURL.resourceValues(forKeys: Set(keys)),
              values.isRegularFile == true
            else {
              continue
            }

            let name = fileURL.lastPathComponent
            let lowerName = name.lowercased()
            let sizeBytes = Int64(max(0, values.fileSize ?? 0))
            let modifiedMs = Int64(((values.contentModificationDate?.timeIntervalSince1970) ?? 0) * 1000)
            let isOrphanTmp = lowerName.hasSuffix(".tmp") || lowerName.hasSuffix(".part")
            let fullPath = fileURL.path
            let suffix = fullPath.hasPrefix(basePath)
              ? String(fullPath.dropFirst(basePath.count))
              : "/\(name)"
            let cleanSuffix = suffix.hasPrefix("/") ? String(suffix.dropFirst()) : suffix
            let relativePath = "cache/\(spec.name)/\(cleanSuffix)"
            let uri = fileURL.absoluteString
            let isProtected = isCacheFileProtected(
              uri: uri,
              path: fullPath,
              relativePath: relativePath,
              name: name,
              protectedUris: protectedUris,
              protectedKeys: protectedKeys
            )

            scannedFiles += 1
            scannedBytes += sizeBytes
            files.append(
              ScannedCacheFile(
                url: fileURL,
                uri: uri,
                path: fullPath,
                relativePath: relativePath,
                name: name,
                bucketId: spec.bucketId,
                sizeBytes: sizeBytes,
                modifiedMs: modifiedMs,
                isOrphanTmp: isOrphanTmp,
                isProtected: isProtected
              )
            )
          }
        }

        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        var remainingBytes = scannedBytes
        var remainingFiles = scannedFiles
        var deletedCount = 0
        var freedBytes: Int64 = 0
        var deletedUris: [String] = []
        var deletedIndices = Set<Int>()

        // 1) Delete orphan .tmp/.part files in nas-tls-cache older than orphanTmpMinAgeMs
        if !cancelled {
          for idx in files.indices {
            if bgTask.cancelled {
              cancelled = true
              break
            }
            let entry = files[idx]
            guard entry.bucketId == "image_cache_tls",
              entry.isOrphanTmp,
              !entry.isProtected,
              entry.modifiedMs > 0,
              (nowMs - entry.modifiedMs) >= orphanTmpMinAgeMs
            else {
              continue
            }
            do {
              try fm.removeItem(at: entry.url)
              deletedIndices.insert(idx)
              deletedCount += 1
              freedBytes += entry.sizeBytes
              remainingBytes = max(0, remainingBytes - entry.sizeBytes)
              remainingFiles = max(0, remainingFiles - 1)
              if deletedUris.count < maxDeletedUris {
                deletedUris.append(entry.uri)
              }
            } catch {
              continue
            }
          }
        }

        // 2) Duplicate .img files are skipped safely to avoid deleting active content.

        // 3) LRU eviction oldest-first by mtime when forced or over soft limits.
        if !cancelled
          && (force || scannedBytes > softLimitBytes || scannedFiles > softLimitFiles)
          && (remainingBytes > targetBytes || remainingFiles > targetFiles)
        {
          let minAllowedMtimeMs = nowMs - minDeleteAgeMs
          let candidates = files.indices
            .filter { idx in
              guard !deletedIndices.contains(idx) else { return false }
              let entry = files[idx]
              guard !entry.isProtected else { return false }
              if entry.modifiedMs > minAllowedMtimeMs {
                return false
              }
              return true
            }
            .sorted { lhs, rhs in
              let a = files[lhs]
              let b = files[rhs]
              if a.modifiedMs != b.modifiedMs {
                return a.modifiedMs < b.modifiedMs
              }
              return a.relativePath < b.relativePath
            }

          for idx in candidates {
            if bgTask.cancelled {
              cancelled = true
              break
            }
            if remainingBytes <= targetBytes && remainingFiles <= targetFiles {
              break
            }
            let entry = files[idx]
            do {
              try fm.removeItem(at: entry.url)
              deletedIndices.insert(idx)
              deletedCount += 1
              freedBytes += entry.sizeBytes
              remainingBytes = max(0, remainingBytes - entry.sizeBytes)
              remainingFiles = max(0, remainingFiles - 1)
              if deletedUris.count < maxDeletedUris {
                deletedUris.append(entry.uri)
              }
            } catch {
              continue
            }
          }
        }

        let durationMs = max(0, Int64(Date().timeIntervalSince1970 * 1000) - startedMs)
        var result: [String: Any] = [
          "ran": true,
          "skipped": false,
          "cancelled": cancelled,
          "scannedBytes": scannedBytes,
          "scannedFiles": scannedFiles,
          "deletedCount": deletedCount,
          "freedBytes": freedBytes,
          "remainingBytes": remainingBytes,
          "remainingFiles": remainingFiles,
          "deletedUris": deletedUris,
          "durationMs": durationMs,
        ]
        if cancelled {
          result["reason"] = "background_expired"
        }
        promise.resolve(result)
      }
    }

    AsyncFunction("launchAppPackageAsync") { (_: String) -> Bool in
      false
    }
  }
}
