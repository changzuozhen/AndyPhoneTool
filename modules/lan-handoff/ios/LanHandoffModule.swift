import CommonCrypto
import CryptoKit
import Darwin
import ExpoModulesCore
import Foundation
import Security

private enum LanHandoffConstants {
  static let v2Prefix = "aph2://"
  static let v1Prefix = "aph1://"
  static let v1Aad = Data("aph1".utf8)
  static let minTtlSeconds = 15
  static let maxTtlSeconds = 300
  static let defaultTtlSeconds = 90
  static let minTimeoutMs = 1_000
  static let maxTimeoutMs = 30_000
  static let defaultTimeoutMs = 8_000
  static let perIpConnectTimeoutMs = 2_500
  static let serverClientTimeoutMs = 5_000
  static let ivLength = 12
  static let tagLength = 16
  static let saltLength = 16
  static let keyLength = 32
  static let tokenLength = 16
  static let minTokenWireLength = 1
  static let maxTokenWireLength = 128
  static let minBlobLength = ivLength + tagLength // 28
  static let maxBlobLength = 4_194_304 // 4 MiB
  static let minPinLength = 4
  static let pbkdf2Iterations: UInt32 = 100_000
  static let minV1DecodedLength = saltLength + ivLength + tagLength // 44
}

private enum LanHandoffError: LocalizedError {
  case message(String)

  var errorDescription: String? {
    switch self {
    case .message(let msg):
      return msg
    }
  }
}

private func nowMs() -> Int64 {
  Int64(Date().timeIntervalSince1970 * 1000.0)
}

private func zeroize(_ data: inout Data) {
  guard !data.isEmpty else { return }
  data.resetBytes(in: 0..<data.count)
}

private func randomBytes(count: Int) throws -> Data {
  var bytes = Data(count: count)
  let status = bytes.withUnsafeMutableBytes { rawBuffer -> OSStatus in
    guard let baseAddress = rawBuffer.baseAddress else { return errSecParam }
    return SecRandomCopyBytes(kSecRandomDefault, count, baseAddress)
  }
  guard status == errSecSuccess else {
    throw LanHandoffError.message("Failed to generate cryptographically secure random bytes (\(status)).")
  }
  return bytes
}

private func constantTimeEquals(_ a: Data, _ b: Data) -> Bool {
  guard a.count == b.count else { return false }
  var diff: UInt8 = 0
  for i in 0..<a.count {
    diff |= a[a.index(a.startIndex, offsetBy: i)] ^ b[b.index(b.startIndex, offsetBy: i)]
  }
  return diff == 0
}

private func base64UrlEncode(_ data: Data) -> String {
  data.base64EncodedString()
    .replacingOccurrences(of: "+", with: "-")
    .replacingOccurrences(of: "/", with: "_")
    .replacingOccurrences(of: "=", with: "")
}

private func base64UrlDecode(_ raw: String) -> Data? {
  let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !trimmed.isEmpty else { return nil }

  // Reject characters outside base64url alphabet (and optional '=' padding).
  for scalar in trimmed.unicodeScalars {
    let v = scalar.value
    let isUpper = v >= 65 && v <= 90
    let isLower = v >= 97 && v <= 122
    let isDigit = v >= 48 && v <= 57
    let isAllowed = isUpper || isLower || isDigit || v == 45 || v == 95 || v == 61 // '-', '_', '='
    if !isAllowed {
      return nil
    }
  }

  var stripped = trimmed
  while stripped.hasSuffix("=") {
    stripped.removeLast()
  }
  guard !stripped.isEmpty, !stripped.contains("=") else { return nil }

  let remainder = stripped.count % 4
  if remainder == 1 {
    return nil
  }

  var standard = stripped
    .replacingOccurrences(of: "-", with: "+")
    .replacingOccurrences(of: "_", with: "/")
  if remainder == 2 {
    standard.append("==")
  } else if remainder == 3 {
    standard.append("=")
  }
  return Data(base64Encoded: standard)
}

private func isRfc1918PrivateIPv4(_ ip: String) -> Bool {
  let parts = ip.split(separator: ".").compactMap { Int($0) }
  guard parts.count == 4 else { return false }
  if parts[0] == 10 { return true }
  if parts[0] == 192 && parts[1] == 168 { return true }
  if parts[0] == 172 && parts[1] >= 16 && parts[1] <= 31 { return true }
  return false
}

private func isValidIPv4Literal(_ ip: String) -> Bool {
  var addr = in_addr()
  return ip.withCString { cstr in
    inet_pton(AF_INET, cstr, &addr) == 1
  }
}

private func discoverLanIPv4Candidates() throws -> [String] {
  var ifaddrPtr: UnsafeMutablePointer<ifaddrs>?
  guard getifaddrs(&ifaddrPtr) == 0, let firstAddr = ifaddrPtr else {
    throw LanHandoffError.message("Unable to enumerate network interfaces.")
  }
  defer { freeifaddrs(ifaddrPtr) }

  let skippedPrefixes = ["lo", "utun", "ppp", "ipsec", "awdl", "llw"]
  var privateIps: [String] = []
  var otherIps: [String] = []
  var seen = Set<String>()

  var cursor: UnsafeMutablePointer<ifaddrs>? = firstAddr
  while let iface = cursor {
    defer { cursor = iface.pointee.ifa_next }

    guard let addrPtr = iface.pointee.ifa_addr else { continue }
    let flags = iface.pointee.ifa_flags
    if (flags & UInt32(IFF_UP)) == 0 { continue }
    if (flags & UInt32(IFF_LOOPBACK)) != 0 { continue }
    if addrPtr.pointee.sa_family != sa_family_t(AF_INET) { continue }

    let name = String(cString: iface.pointee.ifa_name)
    if skippedPrefixes.contains(where: { name.hasPrefix($0) }) { continue }

    var sinAddr = addrPtr.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee.sin_addr }
    var hostBuffer = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
    guard inet_ntop(AF_INET, &sinAddr, &hostBuffer, socklen_t(hostBuffer.count)) != nil else {
      continue
    }
    let ip = String(cString: hostBuffer)
    if ip.isEmpty || ip.hasPrefix("127.") || ip.hasPrefix("169.254.") || ip == "0.0.0.0" {
      continue
    }
    if seen.contains(ip) { continue }
    seen.insert(ip)

    if isRfc1918PrivateIPv4(ip) {
      privateIps.append(ip)
    } else {
      otherIps.append(ip)
    }
  }

  let candidates = privateIps + otherIps
  guard !candidates.isEmpty else {
    throw LanHandoffError.message(
      "No active LAN IPv4 address found. Please connect to Wi-Fi or a local network."
    )
  }
  return candidates
}

private func encryptAesGcm(plaintext: Data, key: Data, aad: Data) throws -> Data {
  let iv = try randomBytes(count: LanHandoffConstants.ivLength)
  let symmetricKey = SymmetricKey(data: key)
  let nonce = try AES.GCM.Nonce(data: iv)
  let sealedBox = try AES.GCM.seal(plaintext, using: symmetricKey, nonce: nonce, authenticating: aad)
  var blob = Data(capacity: iv.count + sealedBox.ciphertext.count + sealedBox.tag.count)
  blob.append(iv)
  blob.append(sealedBox.ciphertext)
  blob.append(sealedBox.tag)
  return blob
}

private func decryptAesGcm(blob: Data, key: Data, aad: Data) throws -> Data {
  guard blob.count >= LanHandoffConstants.minBlobLength else {
    throw LanHandoffError.message("Encrypted payload is truncated.")
  }
  let ivEnd = LanHandoffConstants.ivLength
  let tagStart = blob.count - LanHandoffConstants.tagLength
  let iv = blob.subdata(in: 0..<ivEnd)
  let ciphertext = blob.subdata(in: ivEnd..<tagStart)
  let tag = blob.subdata(in: tagStart..<blob.count)

  let symmetricKey = SymmetricKey(data: key)
  let nonce = try AES.GCM.Nonce(data: iv)
  let sealedBox = try AES.GCM.SealedBox(nonce: nonce, ciphertext: ciphertext, tag: tag)
  return try AES.GCM.open(sealedBox, using: symmetricKey, authenticating: aad)
}

private func deriveKeyPbkdf2(
  password: Data,
  salt: Data,
  iterations: UInt32 = LanHandoffConstants.pbkdf2Iterations,
  keyLength: Int = LanHandoffConstants.keyLength
) throws -> Data {
  var derivedKey = Data(count: keyLength)
  let status = derivedKey.withUnsafeMutableBytes { derivedBytes in
    password.withUnsafeBytes { passwordBytes in
      salt.withUnsafeBytes { saltBytes in
        CCKeyDerivationPBKDF(
          CCPBKDFAlgorithm(kCCPBKDF2),
          passwordBytes.baseAddress?.assumingMemoryBound(to: Int8.self),
          password.count,
          saltBytes.baseAddress?.assumingMemoryBound(to: UInt8.self),
          salt.count,
          CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256),
          iterations,
          derivedBytes.baseAddress?.assumingMemoryBound(to: UInt8.self),
          keyLength
        )
      }
    }
  }
  guard status == kCCSuccess else {
    throw LanHandoffError.message("PBKDF2 key derivation failed (\(status)).")
  }
  return derivedKey
}

private func encryptWithPin(plaintextUtf8: String, pin: String) throws -> String {
  let trimmedPin = pin.trimmingCharacters(in: .whitespacesAndNewlines)
  guard trimmedPin.count >= LanHandoffConstants.minPinLength else {
    throw LanHandoffError.message("PIN must be at least \(LanHandoffConstants.minPinLength) characters.")
  }

  let salt = try randomBytes(count: LanHandoffConstants.saltLength)
  var passwordData = Data(trimmedPin.utf8)
  defer { zeroize(&passwordData) }

  var key = try deriveKeyPbkdf2(password: passwordData, salt: salt)
  defer { zeroize(&key) }

  let ivAndCiphertextAndTag = try encryptAesGcm(
    plaintext: Data(plaintextUtf8.utf8),
    key: key,
    aad: LanHandoffConstants.v1Aad
  )

  var combined = Data(capacity: salt.count + ivAndCiphertextAndTag.count)
  combined.append(salt)
  combined.append(ivAndCiphertextAndTag)
  return LanHandoffConstants.v1Prefix + base64UrlEncode(combined)
}

private func decryptWithPin(qrPayload: String, pin: String) throws -> String {
  let trimmedPin = pin.trimmingCharacters(in: .whitespacesAndNewlines)
  guard trimmedPin.count >= LanHandoffConstants.minPinLength else {
    throw LanHandoffError.message("PIN must be at least \(LanHandoffConstants.minPinLength) characters.")
  }

  let trimmedPayload = qrPayload.trimmingCharacters(in: .whitespacesAndNewlines)
  guard trimmedPayload.hasPrefix(LanHandoffConstants.v1Prefix) else {
    throw LanHandoffError.message("Invalid offline handoff QR prefix.")
  }
  let encoded = String(trimmedPayload.dropFirst(LanHandoffConstants.v1Prefix.count))
  guard let decoded = base64UrlDecode(encoded), decoded.count >= LanHandoffConstants.minV1DecodedLength else {
    throw LanHandoffError.message("Invalid or truncated offline handoff payload.")
  }

  let salt = decoded.subdata(in: 0..<LanHandoffConstants.saltLength)
  let blob = decoded.subdata(in: LanHandoffConstants.saltLength..<decoded.count)

  var passwordData = Data(trimmedPin.utf8)
  defer { zeroize(&passwordData) }

  var key = try deriveKeyPbkdf2(password: passwordData, salt: salt)
  defer { zeroize(&key) }

  let plaintext: Data
  do {
    plaintext = try decryptAesGcm(blob: blob, key: key, aad: LanHandoffConstants.v1Aad)
  } catch {
    throw LanHandoffError.message("Failed to decrypt payload. Check your PIN and try again.")
  }

  guard let result = String(data: plaintext, encoding: .utf8) else {
    throw LanHandoffError.message("Decrypted payload is not valid UTF-8.")
  }
  return result
}

private func setNoSigPipe(_ fd: Int32) {
  var value: Int32 = 1
  _ = setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &value, socklen_t(MemoryLayout<Int32>.size))
}

private func setSocketTimeout(_ fd: Int32, timeoutMs: Int) {
  let clamped = max(250, timeoutMs)
  var tv = timeval(
    tv_sec: clamped / 1000,
    tv_usec: __darwin_suseconds_t((clamped % 1000) * 1000)
  )
  _ = setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
  _ = setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
}

private func sendAll(_ fd: Int32, data: Data) throws {
  try data.withUnsafeBytes { rawBuffer in
    guard let basePtr = rawBuffer.baseAddress?.assumingMemoryBound(to: UInt8.self) else {
      return
    }
    var offset = 0
    while offset < rawBuffer.count {
      let sent = send(fd, basePtr.advanced(by: offset), rawBuffer.count - offset, 0)
      if sent < 0 {
        if errno == EINTR { continue }
        throw LanHandoffError.message("Socket write failed (errno=\(errno)).")
      }
      if sent == 0 {
        throw LanHandoffError.message("Socket closed while writing.")
      }
      offset += sent
    }
  }
}

private func recvExact(_ fd: Int32, count: Int) throws -> Data {
  if count == 0 { return Data() }
  var buffer = Data(count: count)
  try buffer.withUnsafeMutableBytes { rawBuffer in
    guard let basePtr = rawBuffer.baseAddress?.assumingMemoryBound(to: UInt8.self) else {
      throw LanHandoffError.message("Failed to allocate receive buffer.")
    }
    var offset = 0
    while offset < count {
      let received = recv(fd, basePtr.advanced(by: offset), count - offset, 0)
      if received < 0 {
        if errno == EINTR { continue }
        throw LanHandoffError.message("Socket read failed (errno=\(errno)).")
      }
      if received == 0 {
        throw LanHandoffError.message("Connection closed before receiving full payload.")
      }
      offset += received
    }
  }
  return buffer
}

private func exactInt(_ value: Any?) -> Int? {
  guard let num = value as? NSNumber else { return nil }
  if CFGetTypeID(num) == CFBooleanGetTypeID() { return nil }
  let doubleVal = num.doubleValue
  guard doubleVal.isFinite, doubleVal.rounded() == doubleVal else { return nil }
  return num.intValue
}

private struct ParsedV2Payload {
  let ips: [String]
  let port: Int
  let tokenBytes: Data
  var keyBytes: Data
}

private func parseV2Payload(_ qrPayload: String) throws -> ParsedV2Payload {
  let trimmed = qrPayload.trimmingCharacters(in: .whitespacesAndNewlines)
  guard trimmed.hasPrefix(LanHandoffConstants.v2Prefix) else {
    throw LanHandoffError.message("Invalid LAN handoff QR prefix.")
  }
  let encoded = String(trimmed.dropFirst(LanHandoffConstants.v2Prefix.count))
  guard let jsonData = base64UrlDecode(encoded) else {
    throw LanHandoffError.message("Invalid base64url encoding in LAN handoff QR.")
  }
  guard let obj = try JSONSerialization.jsonObject(with: jsonData, options: []) as? [String: Any] else {
    throw LanHandoffError.message("Invalid JSON structure in LAN handoff QR.")
  }
  guard let version = exactInt(obj["v"]), version == 2 else {
    throw LanHandoffError.message("Unsupported LAN handoff protocol version.")
  }
  guard let port = exactInt(obj["p"]), (1...65_535).contains(port) else {
    throw LanHandoffError.message("Invalid port in LAN handoff QR.")
  }
  guard let tokenStr = obj["t"] as? String, !tokenStr.isEmpty else {
    throw LanHandoffError.message("Missing token in LAN handoff QR.")
  }
  let tokenBytes = Data(tokenStr.utf8)
  guard (LanHandoffConstants.minTokenWireLength...LanHandoffConstants.maxTokenWireLength)
    .contains(tokenBytes.count)
  else {
    throw LanHandoffError.message("Invalid token length in LAN handoff QR.")
  }
  guard let keyB64 = obj["k"] as? String,
    let keyBytes = base64UrlDecode(keyB64),
    keyBytes.count == LanHandoffConstants.keyLength
  else {
    throw LanHandoffError.message("Invalid encryption key in LAN handoff QR.")
  }
  guard let rawIps = obj["ips"] as? [Any] else {
    throw LanHandoffError.message("Missing candidate IPs in LAN handoff QR.")
  }
  var ips: [String] = []
  var seen = Set<String>()
  for entry in rawIps {
    guard let s = entry as? String else { continue }
    let ip = s.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !ip.isEmpty, isValidIPv4Literal(ip), !seen.contains(ip) else { continue }
    seen.insert(ip)
    ips.append(ip)
  }
  guard !ips.isEmpty else {
    throw LanHandoffError.message("No valid candidate IPv4 addresses in LAN handoff QR.")
  }

  return ParsedV2Payload(ips: ips, port: port, tokenBytes: tokenBytes, keyBytes: keyBytes)
}

private func connectWithTimeout(ip: String, port: Int, timeoutMs: Int) throws -> Int32 {
  var addr = sockaddr_in()
  addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
  addr.sin_family = sa_family_t(AF_INET)
  addr.sin_port = UInt16(port).bigEndian
  let ptonResult = ip.withCString { cstr in
    inet_pton(AF_INET, cstr, &addr.sin_addr)
  }
  guard ptonResult == 1 else {
    throw LanHandoffError.message("Invalid IPv4 address: \(ip)")
  }

  let fd = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP)
  guard fd >= 0 else {
    throw LanHandoffError.message("Failed to create TCP socket (errno=\(errno)).")
  }
  var keepFd = false
  defer {
    if !keepFd {
      close(fd)
    }
  }

  setNoSigPipe(fd)

  let origFlags = fcntl(fd, F_GETFL, 0)
  guard origFlags >= 0, fcntl(fd, F_SETFL, origFlags | O_NONBLOCK) == 0 else {
    throw LanHandoffError.message("Failed to set non-blocking mode (errno=\(errno)).")
  }

  let connectRes = withUnsafePointer(to: &addr) { ptr -> Int32 in
    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
      connect(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
    }
  }

  if connectRes < 0 {
    if errno != EINPROGRESS {
      throw LanHandoffError.message("Connect failed for \(ip):\(port) (errno=\(errno)).")
    }
    var pfd = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
    let pollRes = poll(&pfd, 1, Int32(max(200, timeoutMs)))
    if pollRes == 0 {
      throw LanHandoffError.message("Connection timed out for \(ip):\(port).")
    }
    if pollRes < 0 {
      throw LanHandoffError.message("Poll failed while connecting to \(ip):\(port) (errno=\(errno)).")
    }
    var soErr: Int32 = 0
    var soErrLen = socklen_t(MemoryLayout<Int32>.size)
    if getsockopt(fd, SOL_SOCKET, SO_ERROR, &soErr, &soErrLen) != 0 || soErr != 0 {
      throw LanHandoffError.message("Connection rejected for \(ip):\(port) (errno=\(soErr)).")
    }
  }

  guard fcntl(fd, F_SETFL, origFlags) == 0 else {
    throw LanHandoffError.message("Failed to restore blocking mode (errno=\(errno)).")
  }

  keepFd = true
  return fd
}

private func receiveHandoffPayload(qrPayload: String, timeoutMs: Int) throws -> String {
  let clampedTimeout = max(
    LanHandoffConstants.minTimeoutMs,
    min(LanHandoffConstants.maxTimeoutMs, timeoutMs)
  )
  var parsed = try parseV2Payload(qrPayload)
  defer { zeroize(&parsed.keyBytes) }

  let deadlineMs = nowMs() + Int64(clampedTimeout)
  var connectedFd: Int32 = -1
  var lastError: Error = LanHandoffError.message("Unable to reach sender device on LAN.")

  for ip in parsed.ips {
    let remainingMs = Int(deadlineMs - nowMs())
    if remainingMs <= 0 {
      lastError = LanHandoffError.message("Timed out connecting to sender device on LAN.")
      break
    }
    let perIpTimeout = min(LanHandoffConstants.perIpConnectTimeoutMs, remainingMs)
    do {
      connectedFd = try connectWithTimeout(ip: ip, port: parsed.port, timeoutMs: perIpTimeout)
      break
    } catch {
      lastError = error
    }
  }

  guard connectedFd >= 0 else {
    throw lastError
  }
  defer { close(connectedFd) }

  let transferRemainingMs = max(500, Int(deadlineMs - nowMs()))
  setSocketTimeout(connectedFd, timeoutMs: transferRemainingMs)

  // Send [2-byte big-endian token length][token UTF-8 bytes]
  let tokLenBE = UInt16(parsed.tokenBytes.count).bigEndian
  var req = Data(capacity: 2 + parsed.tokenBytes.count)
  withUnsafeBytes(of: tokLenBE) { req.append(contentsOf: $0) }
  req.append(parsed.tokenBytes)
  try sendAll(connectedFd, data: req)

  // Read exact [4-byte big-endian blob length]
  let header = try recvExact(connectedFd, count: 4)
  let blobLen: Int = header.withUnsafeBytes { rawBuffer -> Int in
    let value =
      (UInt32(rawBuffer[0]) << 24) |
      (UInt32(rawBuffer[1]) << 16) |
      (UInt32(rawBuffer[2]) << 8) |
      UInt32(rawBuffer[3])
    return Int(value)
  }

  guard blobLen >= LanHandoffConstants.minBlobLength && blobLen <= LanHandoffConstants.maxBlobLength else {
    throw LanHandoffError.message("Invalid payload length received from sender (\(blobLen)).")
  }

  var blob = try recvExact(connectedFd, count: blobLen)
  defer { zeroize(&blob) }

  let plaintext: Data
  do {
    plaintext = try decryptAesGcm(blob: blob, key: parsed.keyBytes, aad: parsed.tokenBytes)
  } catch {
    throw LanHandoffError.message("Failed to decrypt LAN handoff payload.")
  }

  guard let utf8 = String(data: plaintext, encoding: .utf8) else {
    throw LanHandoffError.message("Received LAN handoff payload is not valid UTF-8.")
  }
  return utf8
}

private final class LanHandoffServerSession {
  private let lock = NSLock()
  private let serverQueue = DispatchQueue(
    label: "com.andyphonetool.lanhandoff.server",
    qos: .userInitiated
  )
  private let clientQueue = DispatchQueue(
    label: "com.andyphonetool.lanhandoff.client",
    qos: .userInitiated,
    attributes: .concurrent
  )

  private let serverFd: Int32
  private let wakeReadFd: Int32
  private var wakeWriteFd: Int32
  private var timer: DispatchSourceTimer?
  private var stopSignaled = false

  private var active = true
  private var consumed = false
  private let expiresAtMs: Int64
  private var tokenBytes: Data
  private var encryptedBlob: Data

  let port: Int

  init(
    tokenBytes: Data,
    encryptedBlob: Data,
    ttlSeconds: Int
  ) throws {
    self.tokenBytes = tokenBytes
    self.encryptedBlob = encryptedBlob
    self.expiresAtMs = nowMs() + Int64(ttlSeconds) * 1000

    let fd = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP)
    guard fd >= 0 else {
      throw LanHandoffError.message("Failed to create listening socket (errno=\(errno)).")
    }

    var reuseAddr: Int32 = 1
    _ = setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuseAddr, socklen_t(MemoryLayout<Int32>.size))
    setNoSigPipe(fd)

    let origFlags = fcntl(fd, F_GETFL, 0)
    guard origFlags >= 0, fcntl(fd, F_SETFL, origFlags | O_NONBLOCK) == 0 else {
      close(fd)
      throw LanHandoffError.message("Failed to configure non-blocking listener socket.")
    }

    var bindAddr = sockaddr_in()
    bindAddr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    bindAddr.sin_family = sa_family_t(AF_INET)
    bindAddr.sin_port = 0
    bindAddr.sin_addr = in_addr(s_addr: INADDR_ANY.bigEndian)

    let bindRes = withUnsafePointer(to: &bindAddr) { ptr -> Int32 in
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
        bind(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
      }
    }
    guard bindRes == 0 else {
      close(fd)
      throw LanHandoffError.message("Failed to bind LAN handoff socket (errno=\(errno)).")
    }

    guard listen(fd, 8) == 0 else {
      close(fd)
      throw LanHandoffError.message("Failed to listen on LAN handoff socket (errno=\(errno)).")
    }

    var boundAddr = sockaddr_in()
    var boundLen = socklen_t(MemoryLayout<sockaddr_in>.size)
    let nameRes = withUnsafeMutablePointer(to: &boundAddr) { ptr -> Int32 in
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
        getsockname(fd, sockPtr, &boundLen)
      }
    }
    let assignedPort = Int(UInt16(bigEndian: boundAddr.sin_port))
    guard nameRes == 0, assignedPort > 0 else {
      close(fd)
      throw LanHandoffError.message("Failed to determine assigned TCP port.")
    }

    var pipeFds: [Int32] = [-1, -1]
    guard pipe(&pipeFds) == 0 else {
      close(fd)
      throw LanHandoffError.message("Failed to create wake pipe (errno=\(errno)).")
    }
    let readFlags = fcntl(pipeFds[0], F_GETFL, 0)
    if readFlags >= 0 {
      _ = fcntl(pipeFds[0], F_SETFL, readFlags | O_NONBLOCK)
    }
    let writeFlags = fcntl(pipeFds[1], F_GETFL, 0)
    if writeFlags >= 0 {
      _ = fcntl(pipeFds[1], F_SETFL, writeFlags | O_NONBLOCK)
    }

    self.serverFd = fd
    self.wakeReadFd = pipeFds[0]
    self.wakeWriteFd = pipeFds[1]
    self.port = assignedPort

    startExpiryTimer(ttlSeconds: ttlSeconds)
    startAcceptLoop()
  }

  var expirationTimestampMs: Int64 {
    expiresAtMs
  }

  func status() -> [String: Any] {
    lock.lock()
    defer { lock.unlock() }
    let effectiveActive = active && !consumed && nowMs() < expiresAtMs
    return [
      "active": effectiveActive,
      "consumed": consumed,
      "expiresAtMs": expiresAtMs,
    ]
  }

  func stop() {
    let timerToCancel: DispatchSourceTimer?
    lock.lock()
    active = false
    zeroize(&encryptedBlob)
    zeroize(&tokenBytes)
    timerToCancel = timer
    timer = nil
    if !stopSignaled && wakeWriteFd >= 0 {
      stopSignaled = true
      var byte: UInt8 = 1
      _ = write(wakeWriteFd, &byte, 1)
    }
    lock.unlock()

    timerToCancel?.cancel()
  }

  private func startExpiryTimer(ttlSeconds: Int) {
    let timerSource = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
    timerSource.schedule(deadline: .now() + .seconds(ttlSeconds))
    timerSource.setEventHandler { [weak self] in
      self?.stop()
    }
    lock.lock()
    self.timer = timerSource
    lock.unlock()
    timerSource.resume()
  }

  private func startAcceptLoop() {
    let listenFd = serverFd
    let readWakeFd = wakeReadFd
    let writeWakeFd = wakeWriteFd

    serverQueue.async { [weak self] in
      defer {
        var wakeToClose: Int32 = writeWakeFd
        if let self {
          self.lock.lock()
          self.active = false
          self.stopSignaled = true
          wakeToClose = self.wakeWriteFd
          self.wakeWriteFd = -1
          self.lock.unlock()
        }
        Darwin.close(listenFd)
        Darwin.close(readWakeFd)
        if wakeToClose >= 0 {
          Darwin.close(wakeToClose)
        }
      }

      var pollFds = [
        pollfd(fd: listenFd, events: Int16(POLLIN), revents: 0),
        pollfd(fd: readWakeFd, events: Int16(POLLIN), revents: 0),
      ]

      while let self {
        pollFds[0].revents = 0
        pollFds[1].revents = 0

        let pollRes = poll(&pollFds, 2, -1)
        if pollRes < 0 {
          if errno == EINTR { continue }
          break
        }

        // Stop/expiry/consumed wake signal received.
        if (pollFds[1].revents & Int16(POLLIN | POLLHUP | POLLERR)) != 0 {
          break
        }

        if (pollFds[0].revents & Int16(POLLERR | POLLHUP | POLLNVAL)) != 0 {
          break
        }

        if (pollFds[0].revents & Int16(POLLIN)) != 0 {
          var clientAddr = sockaddr_in()
          var clientLen = socklen_t(MemoryLayout<sockaddr_in>.size)
          let clientFd = withUnsafeMutablePointer(to: &clientAddr) { ptr -> Int32 in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
              accept(listenFd, sockPtr, &clientLen)
            }
          }
          if clientFd < 0 {
            if errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK {
              continue
            }
            break
          }

          self.clientQueue.async { [weak self] in
            guard let self else {
              close(clientFd)
              return
            }
            self.handleClient(clientFd)
          }
        }
      }
    }
  }

  private func handleClient(_ clientFd: Int32) {
    defer { close(clientFd) }

    // Ensure accepted socket is blocking with explicit read/write timeout.
    let flags = fcntl(clientFd, F_GETFL, 0)
    if flags >= 0 && (flags & O_NONBLOCK) != 0 {
      _ = fcntl(clientFd, F_SETFL, flags & ~O_NONBLOCK)
    }
    setNoSigPipe(clientFd)
    setSocketTimeout(clientFd, timeoutMs: LanHandoffConstants.serverClientTimeoutMs)

    guard let lenBytes = try? recvExact(clientFd, count: 2) else {
      return
    }
    let tokLen = (Int(lenBytes[0]) << 8) | Int(lenBytes[1])
    guard tokLen >= LanHandoffConstants.minTokenWireLength &&
      tokLen <= LanHandoffConstants.maxTokenWireLength
    else {
      return
    }
    guard let receivedToken = try? recvExact(clientFd, count: tokLen) else {
      return
    }

    var blobCopy: Data?
    var timerToCancel: DispatchSourceTimer?

    lock.lock()
    let isValidState = active && !consumed && nowMs() < expiresAtMs
    let isMatch = isValidState && constantTimeEquals(receivedToken, tokenBytes)
    if isMatch {
      consumed = true
      active = false
      blobCopy = encryptedBlob
      zeroize(&encryptedBlob)
      zeroize(&tokenBytes)
      timerToCancel = timer
      timer = nil
      if !stopSignaled && wakeWriteFd >= 0 {
        stopSignaled = true
        var byte: UInt8 = 1
        _ = write(wakeWriteFd, &byte, 1)
      }
    }
    lock.unlock()

    guard var payloadToSend = blobCopy else {
      // Mismatch or expired/consumed: leave session state untouched for stray scanners.
      return
    }
    defer { zeroize(&payloadToSend) }

    timerToCancel?.cancel()

    let lengthBE = UInt32(payloadToSend.count).bigEndian
    var lengthHeader = Data(capacity: 4)
    withUnsafeBytes(of: lengthBE) { lengthHeader.append(contentsOf: $0) }

    do {
      try sendAll(clientFd, data: lengthHeader)
      try sendAll(clientFd, data: payloadToSend)
    } catch {
      // Receiver disconnected mid-transfer; session remains consumed (one-time).
    }
    _ = shutdown(clientFd, SHUT_WR)
  }
}

private final class LanHandoffSessionManager {
  private let lock = NSLock()
  private var currentSession: LanHandoffServerSession?

  func startSession(payloadUtf8: String, ttlSeconds: Int?) throws -> [String: Any] {
    stopCurrent()

    let clampedTtl = max(
      LanHandoffConstants.minTtlSeconds,
      min(LanHandoffConstants.maxTtlSeconds, ttlSeconds ?? LanHandoffConstants.defaultTtlSeconds)
    )
    let candidates = try discoverLanIPv4Candidates()

    var keyBytes = try randomBytes(count: LanHandoffConstants.keyLength)
    defer { zeroize(&keyBytes) }
    let keyB64 = base64UrlEncode(keyBytes)

    let tokenRawBytes = try randomBytes(count: LanHandoffConstants.tokenLength)
    let tokenB64 = base64UrlEncode(tokenRawBytes)
    let tokenUtf8 = Data(tokenB64.utf8)

    let encryptedBlob = try encryptAesGcm(
      plaintext: Data(payloadUtf8.utf8),
      key: keyBytes,
      aad: tokenUtf8
    )
    guard encryptedBlob.count <= LanHandoffConstants.maxBlobLength else {
      throw LanHandoffError.message(
        "Encrypted handoff payload exceeds maximum size (\(LanHandoffConstants.maxBlobLength) bytes)."
      )
    }

    let session = try LanHandoffServerSession(
      tokenBytes: tokenUtf8,
      encryptedBlob: encryptedBlob,
      ttlSeconds: clampedTtl
    )

    lock.lock()
    currentSession = session
    lock.unlock()

    let qrDict: [String: Any] = [
      "v": 2,
      "ips": candidates,
      "p": session.port,
      "t": tokenB64,
      "k": keyB64,
    ]
    let qrJson = try JSONSerialization.data(withJSONObject: qrDict, options: [])
    let qrPayload = LanHandoffConstants.v2Prefix + base64UrlEncode(qrJson)

    return [
      "qrPayload": qrPayload,
      "port": session.port,
      "candidates": candidates,
      "expiresAtMs": session.expirationTimestampMs,
    ]
  }

  func stopCurrent() {
    lock.lock()
    let session = currentSession
    currentSession = nil
    lock.unlock()
    session?.stop()
  }

  func getStatus() -> [String: Any] {
    lock.lock()
    let session = currentSession
    lock.unlock()
    guard let session else {
      return [
        "active": false,
        "consumed": false,
        "expiresAtMs": Int64(0),
      ]
    }
    return session.status()
  }
}

public final class LanHandoffModule: Module {
  private let sessionManager = LanHandoffSessionManager()
  private let workQueue = DispatchQueue(
    label: "com.andyphonetool.lanhandoff.work",
    qos: .userInitiated,
    attributes: .concurrent
  )

  public override func willDestroy() {
    sessionManager.stopCurrent()
  }

  deinit {
    sessionManager.stopCurrent()
  }

  public func definition() -> ModuleDefinition {
    Name("LanHandoff")

    Function("isSupported") {
      true
    }

    AsyncFunction("startHandoffSessionAsync") {
      (payloadUtf8: String, ttlSeconds: Int?, promise: Promise) in
      self.workQueue.async {
        do {
          let result = try self.sessionManager.startSession(
            payloadUtf8: payloadUtf8,
            ttlSeconds: ttlSeconds
          )
          promise.resolve(result)
        } catch {
          promise.reject("LAN_HANDOFF_START_ERROR", error.localizedDescription)
        }
      }
    }

    AsyncFunction("stopHandoffSessionAsync") { (promise: Promise) in
      self.sessionManager.stopCurrent()
      promise.resolve(nil)
    }

    AsyncFunction("getSessionStatusAsync") { (promise: Promise) in
      promise.resolve(self.sessionManager.getStatus())
    }

    AsyncFunction("receiveHandoffPayloadAsync") {
      (qrPayload: String, timeoutMs: Int?, promise: Promise) in
      self.workQueue.async {
        do {
          let payload = try receiveHandoffPayload(
            qrPayload: qrPayload,
            timeoutMs: timeoutMs ?? LanHandoffConstants.defaultTimeoutMs
          )
          promise.resolve(payload)
        } catch {
          promise.reject("LAN_HANDOFF_RECEIVE_ERROR", error.localizedDescription)
        }
      }
    }

    AsyncFunction("encryptWithPinAsync") {
      (plaintextUtf8: String, pin: String, promise: Promise) in
      self.workQueue.async {
        do {
          let qrPayload = try encryptWithPin(plaintextUtf8: plaintextUtf8, pin: pin)
          promise.resolve(qrPayload)
        } catch {
          promise.reject("LAN_HANDOFF_ENCRYPT_ERROR", error.localizedDescription)
        }
      }
    }

    AsyncFunction("decryptWithPinAsync") {
      (qrPayload: String, pin: String, promise: Promise) in
      self.workQueue.async {
        do {
          let plaintext = try decryptWithPin(qrPayload: qrPayload, pin: pin)
          promise.resolve(plaintext)
        } catch {
          promise.reject("LAN_HANDOFF_DECRYPT_ERROR", error.localizedDescription)
        }
      }
    }
  }
}
