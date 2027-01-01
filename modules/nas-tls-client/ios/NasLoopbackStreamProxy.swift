import Foundation
import Network
import Security

internal struct StreamProxyTarget {
  let token: String
  let url: URL
  let pinnedFingerprint: String
  let headers: [String: String]
  let timeoutSec: TimeInterval
  let pathExtension: String?
}

internal enum StreamProxyRegisterResult {
  case success(token: String, proxyUrl: String)
  case failure(code: String, message: String)
}

private let maxRequestHeaderBytes = 64 * 1024
private let highWaterBytes = 512 * 1024
private let lowWaterBytes = 128 * 1024

private let allowedVideoExtensions: Set<String> = [
  "mp4", "mov", "m4v", "mkv", "avi", "webm", "3gp", "ts", "mts", "m2ts",
]

private func normalizePin(_ raw: String?) -> String {
  guard let raw else { return "" }
  return raw.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
}

private func generateOpaqueToken() -> String {
  var bytes = [UInt8](repeating: 0, count: 24)
  let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
  if status != errSecSuccess {
    return UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
      + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
  }
  return bytes.map { String(format: "%02x", $0) }.joined()
}

private func inferSafeVideoExtension(from url: URL, cacheKey: String?) -> String? {
  let candidates: [String] = {
    var list = [url.pathExtension]
    if let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
      let items = components.queryItems
    {
      for item in items {
        let lowerName = item.name.lowercased()
        if (lowerName == "filename" || lowerName == "name" || lowerName == "file"),
          let value = item.value
        {
          let ext = (value as NSString).pathExtension
          if !ext.isEmpty {
            list.append(ext)
          }
        }
      }
    }
    if let cacheKey, !cacheKey.isEmpty {
      let ext = (cacheKey as NSString).pathExtension
      if !ext.isEmpty {
        list.append(ext)
      }
    }
    return list
  }()

  for raw in candidates {
    let clean = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if allowedVideoExtensions.contains(clean) {
      return clean
    }
  }
  return nil
}

private func reasonPhrase(for statusCode: Int) -> String {
  switch statusCode {
  case 200: return "OK"
  case 204: return "No Content"
  case 206: return "Partial Content"
  case 301: return "Moved Permanently"
  case 302: return "Found"
  case 304: return "Not Modified"
  case 400: return "Bad Request"
  case 401: return "Unauthorized"
  case 403: return "Forbidden"
  case 404: return "Not Found"
  case 405: return "Method Not Allowed"
  case 416: return "Range Not Satisfiable"
  case 500: return "Internal Server Error"
  case 502: return "Bad Gateway"
  case 503: return "Service Unavailable"
  case 504: return "Gateway Timeout"
  default: return HTTPURLResponse.localizedString(forStatusCode: statusCode).capitalized
  }
}

private func sanitizeHeaderValue(_ raw: String) -> String {
  raw
    .replacingOccurrences(of: "\r", with: "")
    .replacingOccurrences(of: "\n", with: "")
}

private func buildHttpHeadBytes(
  statusCode: Int,
  headers: [(String, String)]
) -> Data {
  var head = "HTTP/1.1 \(statusCode) \(reasonPhrase(for: statusCode))\r\n"
  for (name, value) in headers {
    head += "\(sanitizeHeaderValue(name)): \(sanitizeHeaderValue(value))\r\n"
  }
  head += "\r\n"
  return Data(head.utf8)
}

private func buildSimpleErrorResponse(statusCode: Int, message: String) -> Data {
  let body = Data(message.utf8)
  var head = buildHttpHeadBytes(
    statusCode: statusCode,
    headers: [
      ("Content-Type", "text/plain; charset=utf-8"),
      ("Content-Length", String(body.count)),
      ("Cache-Control", "no-store"),
      ("Connection", "close"),
    ]
  )
  head.append(body)
  return head
}

private struct ParsedHttpRequest {
  let method: String
  let path: String
  let headers: [String: String]
}

private func parseHttpRequestHeader(_ data: Data) -> ParsedHttpRequest? {
  guard let text = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .isoLatin1) else {
    return nil
  }
  let lines = text.components(separatedBy: "\r\n")
  guard let requestLine = lines.first, !requestLine.isEmpty else {
    return nil
  }
  let parts = requestLine.split(separator: " ", maxSplits: 2, omittingEmptySubsequences: true)
  guard parts.count >= 2 else {
    return nil
  }
  let method = String(parts[0]).uppercased()
  let rawTarget = String(parts[1])
  let pathOnly = rawTarget.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
    .first.map(String.init) ?? rawTarget

  var headers: [String: String] = [:]
  for line in lines.dropFirst() {
    if line.isEmpty { break }
    guard let colonIndex = line.firstIndex(of: ":") else { continue }
    let key = line[..<colonIndex].trimmingCharacters(in: .whitespaces).lowercased()
    let value = line[line.index(after: colonIndex)...].trimmingCharacters(in: .whitespaces)
    if !key.isEmpty {
      headers[key] = value
    }
  }
  return ParsedHttpRequest(method: method, path: pathOnly, headers: headers)
}

private func extractToken(fromPath path: String) -> String? {
  let prefix = "/stream/"
  guard path.hasPrefix(prefix) else { return nil }
  let remainder = String(path.dropFirst(prefix.count))
  guard !remainder.isEmpty, !remainder.contains("/") else { return nil }
  if let dotIndex = remainder.firstIndex(of: ".") {
    let token = String(remainder[..<dotIndex])
    return token.isEmpty ? nil : token
  }
  return remainder
}

private final class ProxyRelay: @unchecked Sendable {
  let id = UUID()
  let token: String
  let method: String
  let connection: NWConnection
  let queue: DispatchQueue
  weak var owner: NasLoopbackStreamProxy?

  var task: URLSessionDataTask?
  var headersSent = false
  var headFinalPending = false
  var isFinished = false
  var isSuspended = false
  var inFlightBytes = 0
  var requestBuffer = Data()
  var isWatchingDisconnect = false

  init(
    token: String,
    method: String,
    connection: NWConnection,
    queue: DispatchQueue,
    owner: NasLoopbackStreamProxy
  ) {
    self.token = token
    self.method = method
    self.connection = connection
    self.queue = queue
    self.owner = owner
  }

  func sendResponseHeaders(
    _ response: HTTPURLResponse,
    completion: @escaping () -> Void
  ) {
    guard !isFinished, !headersSent else {
      completion()
      return
    }
    headersSent = true

    let statusCode = response.statusCode
    var headerPairs: [(String, String)] = []
    let passthroughKeys = [
      "content-type",
      "content-length",
      "content-range",
      "accept-ranges",
      "content-disposition",
      "etag",
      "last-modified",
    ]
    var lowerMap: [String: (original: String, value: String)] = [:]
    for (rawKey, rawValue) in response.allHeaderFields {
      guard let key = rawKey as? String, let value = rawValue as? String else { continue }
      lowerMap[key.lowercased()] = (key, value)
    }
    for key in passthroughKeys {
      if let entry = lowerMap[key] {
        headerPairs.append((canonicalHeaderName(key), entry.value))
      }
    }
    headerPairs.append(("Cache-Control", "no-store"))
    headerPairs.append(("Connection", "close"))

    if method == "HEAD" {
      headFinalPending = true
    }
    let headBytes = buildHttpHeadBytes(statusCode: statusCode, headers: headerPairs)
    sendChunk(headBytes, isFinal: method == "HEAD", onComplete: completion)
  }

  func sendBodyChunk(_ data: Data) {
    guard !isFinished, !data.isEmpty, method != "HEAD" else { return }
    inFlightBytes += data.count
    if !isSuspended, inFlightBytes >= highWaterBytes, let task {
      isSuspended = true
      task.suspend()
    }
    sendChunk(data, isFinal: false) { [weak self] in
      guard let self else { return }
      self.inFlightBytes = max(0, self.inFlightBytes - data.count)
      if self.isSuspended, self.inFlightBytes <= lowWaterBytes, !self.isFinished, let task = self.task {
        self.isSuspended = false
        task.resume()
      }
    }
  }

  func sendFinalAndFinish(errorMessage: String? = nil, statusCode: Int = 502) {
    guard !isFinished else { return }
    if !headersSent {
      headersSent = true
      let payload = buildSimpleErrorResponse(
        statusCode: statusCode,
        message: errorMessage ?? reasonPhrase(for: statusCode)
      )
      isFinished = true
      let relayId = id
      connection.send(content: payload, completion: .contentProcessed { [weak self] _ in
        self?.connection.cancel()
        self?.owner?.removeRelay(id: relayId)
      })
      task?.cancel()
      task = nil
      return
    }
    // Wait for any already queued chunks to flush before closing cleanly.
    isFinished = true
    let relayId = id
    task = nil
    connection.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { [weak self] _ in
      self?.connection.cancel()
      self?.owner?.removeRelay(id: relayId)
    })
  }

  func cancelImmediately() {
    guard !isFinished else { return }
    isFinished = true
    let relayId = id
    let currentTask = task
    task = nil
    currentTask?.cancel()
    connection.cancel()
    owner?.removeRelay(id: relayId)
  }

  func startDisconnectWatch() {
    guard !isWatchingDisconnect, !isFinished else { return }
    isWatchingDisconnect = true
    watchNext()
  }

  private func watchNext() {
    guard !isFinished else { return }
    connection.receive(minimumIncompleteLength: 1, maximumLength: 1024) { [weak self] _, _, isComplete, error in
      guard let self else { return }
      if self.isFinished { return }
      if error != nil || isComplete {
        self.cancelImmediately()
        return
      }
      self.watchNext()
    }
  }

  private func sendChunk(_ data: Data, isFinal: Bool, onComplete: @escaping () -> Void) {
    guard !isFinished else {
      onComplete()
      return
    }
    let context: NWConnection.ContentContext = isFinal ? .finalMessage : .defaultMessage
    connection.send(content: data, contentContext: context, isComplete: isFinal, completion: .contentProcessed { [weak self] error in
      guard let self else { return }
      if error != nil {
        self.cancelImmediately()
        onComplete()
        return
      }
      onComplete()
      if isFinal {
        self.isFinished = true
        let relayId = self.id
        self.task?.cancel()
        self.task = nil
        self.connection.cancel()
        self.owner?.removeRelay(id: relayId)
      }
    })
  }

  private func canonicalHeaderName(_ lower: String) -> String {
    switch lower {
    case "content-type": return "Content-Type"
    case "content-length": return "Content-Length"
    case "content-range": return "Content-Range"
    case "accept-ranges": return "Accept-Ranges"
    case "content-disposition": return "Content-Disposition"
    case "etag": return "ETag"
    case "last-modified": return "Last-Modified"
    default: return lower
    }
  }
}

internal final class NasLoopbackStreamProxy: NSObject, URLSessionDataDelegate, @unchecked Sendable {
  static let shared = NasLoopbackStreamProxy()

  private let proxyQueue = DispatchQueue(
    label: "com.andyphonetool.nas.loopbackproxy",
    qos: .userInitiated
  )
  private lazy var delegateQueue: OperationQueue = {
    let opQueue = OperationQueue()
    opQueue.maxConcurrentOperationCount = 1
    opQueue.underlyingQueue = proxyQueue
    return opQueue
  }()

  private var listener: NWListener?
  private var listeningPort: UInt16?
  private var isStarting = false
  private var startupWaiters: [(Result<UInt16, Error>) -> Void] = []

  private var targets: [String: StreamProxyTarget] = [:]
  private var sessionsByPin: [String: (session: URLSession, delegate: NasServerTrustDelegate)] = [:]
  private var relaysById: [UUID: ProxyRelay] = [:]
  private var relaysByTaskId: [Int: ProxyRelay] = [:]

  private override init() {
    super.init()
  }

  func register(
    urlString: String,
    pinnedSha256: String?,
    cacheKey: String?,
    headers: [String: String],
    timeoutMs: Int,
    completion: @escaping (StreamProxyRegisterResult) -> Void
  ) {
    guard let url = URL(string: urlString),
      let scheme = url.scheme?.lowercased(),
      scheme == "http" || scheme == "https"
    else {
      completion(.failure(code: "INVALID_URL", message: "Invalid stream URL"))
      return
    }

    let cleanPin = normalizePin(pinnedSha256)
    let timeoutSec = max(5.0, min(120.0, Double(timeoutMs) / 1000.0))
    let ext = inferSafeVideoExtension(from: url, cacheKey: cacheKey)
    let token = generateOpaqueToken()

    proxyQueue.async { [weak self] in
      guard let self else {
        completion(.failure(code: "PROXY_ERROR", message: "Proxy deallocated"))
        return
      }
      self.ensureListenerStarted { [weak self] result in
        guard let self else {
          completion(.failure(code: "PROXY_ERROR", message: "Proxy deallocated"))
          return
        }
        switch result {
        case .success(let port):
          let target = StreamProxyTarget(
            token: token,
            url: url,
            pinnedFingerprint: cleanPin,
            headers: headers,
            timeoutSec: timeoutSec,
            pathExtension: ext
          )
          self.targets[token] = target
          let suffix = ext.map { ".\($0)" } ?? ""
          let proxyUrl = "http://127.0.0.1:\(port)/stream/\(token)\(suffix)"
          completion(.success(token: token, proxyUrl: proxyUrl))
        case .failure(let error):
          completion(.failure(code: "PROXY_START_FAILED", message: error.localizedDescription))
        }
      }
    }
  }

  func unregister(token: String, completion: (() -> Void)? = nil) {
    let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else {
      completion?()
      return
    }
    proxyQueue.async { [weak self] in
      guard let self else {
        completion?()
        return
      }
      self.targets.removeValue(forKey: trimmed)
      let matching = self.relaysById.values.filter { $0.token == trimmed }
      for relay in matching {
        relay.cancelImmediately()
      }
      completion?()
    }
  }

  func stop(completion: (() -> Void)? = nil) {
    proxyQueue.async { [weak self] in
      guard let self else {
        completion?()
        return
      }
      self.targets.removeAll()
      let allRelays = Array(self.relaysById.values)
      for relay in allRelays {
        relay.cancelImmediately()
      }
      self.relaysById.removeAll()
      self.relaysByTaskId.removeAll()

      for entry in self.sessionsByPin.values {
        entry.session.invalidateAndCancel()
      }
      self.sessionsByPin.removeAll()

      self.listener?.cancel()
      self.listener = nil
      self.listeningPort = nil
      self.isStarting = false

      let waiters = self.startupWaiters
      self.startupWaiters.removeAll()
      let cancelErr = NSError(
        domain: "NasLoopbackStreamProxy",
        code: -1,
        userInfo: [NSLocalizedDescriptionKey: "Stream proxy stopped"]
      )
      for waiter in waiters {
        waiter(.failure(cancelErr))
      }
      completion?()
    }
  }

  fileprivate func removeRelay(id: UUID) {
    if let relay = relaysById.removeValue(forKey: id) {
      if let taskId = relay.task?.taskIdentifier {
        relaysByTaskId.removeValue(forKey: taskId)
      }
      relaysByTaskId = relaysByTaskId.filter { $0.value.id != id }
    }
  }

  private func ensureListenerStarted(completion: @escaping (Result<UInt16, Error>) -> Void) {
    if let port = listeningPort, listener != nil {
      completion(.success(port))
      return
    }
    startupWaiters.append(completion)
    if isStarting {
      return
    }
    isStarting = true

    let parameters = NWParameters.tcp
    parameters.acceptLocalOnly = true
    parameters.allowLocalEndpointReuse = true
    parameters.requiredLocalEndpoint = NWEndpoint.hostPort(
      host: .ipv4(.loopback),
      port: .any
    )

    let newListener: NWListener
    do {
      newListener = try NWListener(using: parameters)
    } catch {
      isStarting = false
      let waiters = startupWaiters
      startupWaiters.removeAll()
      for waiter in waiters {
        waiter(.failure(error))
      }
      return
    }

    listener = newListener

    newListener.stateUpdateHandler = { [weak self, weak newListener] state in
      guard let self, let newListener, self.listener === newListener else { return }
      switch state {
      case .ready:
        self.isStarting = false
        guard let port = newListener.port?.rawValue else {
          let err = NSError(
            domain: "NasLoopbackStreamProxy",
            code: -2,
            userInfo: [NSLocalizedDescriptionKey: "Loopback listener ready without port"]
          )
          let waiters = self.startupWaiters
          self.startupWaiters.removeAll()
          for waiter in waiters { waiter(.failure(err)) }
          return
        }
        self.listeningPort = port
        let waiters = self.startupWaiters
        self.startupWaiters.removeAll()
        for waiter in waiters {
          waiter(.success(port))
        }
      case .failed(let error):
        self.isStarting = false
        self.listeningPort = nil
        self.listener = nil
        let waiters = self.startupWaiters
        self.startupWaiters.removeAll()
        for waiter in waiters {
          waiter(.failure(error))
        }
      case .cancelled:
        self.isStarting = false
        self.listeningPort = nil
        if self.listener === newListener {
          self.listener = nil
        }
      default:
        break
      }
    }

    newListener.newConnectionHandler = { [weak self] connection in
      self?.handleIncomingConnection(connection)
    }

    newListener.start(queue: proxyQueue)
  }

  private func getOrCreateSession(for pinnedFingerprint: String, timeoutSec: TimeInterval) -> URLSession {
    if let existing = sessionsByPin[pinnedFingerprint] {
      return existing.session
    }
    let trustDelegate = NasServerTrustDelegate(pinnedSha256: pinnedFingerprint)
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = max(15.0, timeoutSec)
    config.timeoutIntervalForResource = 0 // allow long streaming playback
    config.requestCachePolicy = .reloadIgnoringLocalCacheData
    config.httpCookieStorage = nil
    config.urlCache = nil
    config.httpMaximumConnectionsPerHost = 4
    config.waitsForConnectivity = false

    let session = URLSession(
      configuration: config,
      delegate: self,
      delegateQueue: delegateQueue
    )
    sessionsByPin[pinnedFingerprint] = (session, trustDelegate)
    return session
  }

  private func handleIncomingConnection(_ connection: NWConnection) {
    connection.stateUpdateHandler = { state in
      if case .failed = state {
        connection.cancel()
      }
    }
    connection.start(queue: proxyQueue)
    readRequestHeaders(on: connection, buffer: Data())
  }

  private func readRequestHeaders(on connection: NWConnection, buffer: Data) {
    var localBuffer = buffer
    connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [weak self] data, _, isComplete, error in
      guard let self else {
        connection.cancel()
        return
      }
      if error != nil {
        connection.cancel()
        return
      }
      if let data, !data.isEmpty {
        localBuffer.append(data)
      }
      let terminator = Data("\r\n\r\n".utf8)
      if let range = localBuffer.range(of: terminator) {
        let headerData = localBuffer[..<range.lowerBound]
        self.dispatchParsedRequest(headerData: Data(headerData), connection: connection)
        return
      }
      if localBuffer.count > maxRequestHeaderBytes {
        self.sendErrorAndClose(connection, statusCode: 431, message: "Request Header Fields Too Large")
        return
      }
      if isComplete {
        self.sendErrorAndClose(connection, statusCode: 400, message: "Incomplete HTTP request")
        return
      }
      self.readRequestHeaders(on: connection, buffer: localBuffer)
    }
  }

  private func sendErrorAndClose(_ connection: NWConnection, statusCode: Int, message: String) {
    let payload = buildSimpleErrorResponse(statusCode: statusCode, message: message)
    connection.send(content: payload, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in
      connection.cancel()
    })
  }

  private func dispatchParsedRequest(headerData: Data, connection: NWConnection) {
    guard let req = parseHttpRequestHeader(headerData) else {
      sendErrorAndClose(connection, statusCode: 400, message: "Bad Request")
      return
    }
    guard req.method == "GET" || req.method == "HEAD" else {
      sendErrorAndClose(connection, statusCode: 405, message: "Method Not Allowed")
      return
    }
    guard let token = extractToken(fromPath: req.path),
      let target = targets[token]
    else {
      sendErrorAndClose(connection, statusCode: 404, message: "Stream token not found")
      return
    }

    let relay = ProxyRelay(
      token: token,
      method: req.method,
      connection: connection,
      queue: proxyQueue,
      owner: self
    )
    relaysById[relay.id] = relay

    connection.stateUpdateHandler = { [weak relay] state in
      guard let relay else { return }
      switch state {
      case .cancelled, .failed:
        relay.cancelImmediately()
      default:
        break
      }
    }

    var upstreamReq = URLRequest(url: target.url)
    upstreamReq.httpMethod = req.method
    upstreamReq.timeoutInterval = target.timeoutSec
    upstreamReq.cachePolicy = .reloadIgnoringLocalCacheData
    // Disable transparent compression so upstream Content-Length / Content-Range match raw bytes.
    upstreamReq.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
    for (key, value) in target.headers {
      upstreamReq.setValue(value, forHTTPHeaderField: key)
    }
    if let rangeHeader = req.headers["range"], !rangeHeader.isEmpty {
      upstreamReq.setValue(rangeHeader, forHTTPHeaderField: "Range")
    }
    if let ifRange = req.headers["if-range"], !ifRange.isEmpty {
      upstreamReq.setValue(ifRange, forHTTPHeaderField: "If-Range")
    }

    let session = getOrCreateSession(for: target.pinnedFingerprint, timeoutSec: target.timeoutSec)
    let dataTask = session.dataTask(with: upstreamReq)
    relay.task = dataTask
    relaysByTaskId[dataTask.taskIdentifier] = relay
    relay.startDisconnectWatch()
    dataTask.resume()
  }

  // MARK: - URLSessionDataDelegate (runs on delegateQueue backed by proxyQueue)

  func urlSession(
    _ session: URLSession,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    if let entry = sessionsByPin.values.first(where: { $0.session === session }) {
      entry.delegate.urlSession(session, didReceive: challenge, completionHandler: completionHandler)
      return
    }
    completionHandler(.cancelAuthenticationChallenge, nil)
  }

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    if let entry = sessionsByPin.values.first(where: { $0.session === session }) {
      entry.delegate.urlSession(session, task: task, didReceive: challenge, completionHandler: completionHandler)
      return
    }
    completionHandler(.cancelAuthenticationChallenge, nil)
  }

  func urlSession(
    _ session: URLSession,
    dataTask: URLSessionDataTask,
    didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    guard let relay = relaysByTaskId[dataTask.taskIdentifier], !relay.isFinished else {
      completionHandler(.cancel)
      return
    }
    guard let httpResponse = response as? HTTPURLResponse else {
      relay.sendFinalAndFinish(errorMessage: "Upstream returned non-HTTP response", statusCode: 502)
      completionHandler(.cancel)
      return
    }

    if relay.method == "HEAD" {
      relay.sendResponseHeaders(httpResponse) {}
      completionHandler(.cancel)
      return
    }

    relay.sendResponseHeaders(httpResponse) {}
    completionHandler(.allow)
  }

  func urlSession(
    _ session: URLSession,
    dataTask: URLSessionDataTask,
    didReceive data: Data
  ) {
    guard let relay = relaysByTaskId[dataTask.taskIdentifier], !relay.isFinished else {
      dataTask.cancel()
      return
    }
    relay.sendBodyChunk(data)
  }

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    didCompleteWithError error: Error?
  ) {
    guard let relay = relaysByTaskId.removeValue(forKey: task.taskIdentifier) else {
      return
    }
    if relay.isFinished {
      removeRelay(id: relay.id)
      return
    }
    if relay.headFinalPending {
      relay.task = nil
      return
    }
    if let error = error as NSError? {
      if error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled {
        relay.cancelImmediately()
        return
      }
      let statusCode = error.code == NSURLErrorTimedOut ? 504 : 502
      relay.sendFinalAndFinish(errorMessage: error.localizedDescription, statusCode: statusCode)
      return
    }
    relay.sendFinalAndFinish()
  }
}
