import CryptoKit
import ExpoModulesCore
import Foundation
import Security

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

public final class NasTlsClientModule: Module {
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

        let specs: [(name: String, bucketId: String)] = tlsOnly
          ? [("nas-tls-cache", "image_cache_tls")]
          : [
              ("nas-tls-cache", "image_cache_tls"),
              ("com.hackemist.SDImageCache", "image_cache_engine"),
              ("image_manager_disk_cache", "image_cache_engine"),
            ]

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
            if depth > 5 {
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

    AsyncFunction("launchAppPackageAsync") { (_: String) -> Bool in
      false
    }
  }
}
