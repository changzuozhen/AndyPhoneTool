package expo.modules.lanhandoff

import android.util.Base64
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Arrays
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

private object LanHandoffConstants {
  const val V2_PREFIX = "aph2://"
  const val V1_PREFIX = "aph1://"
  val V1_AAD: ByteArray = "aph1".toByteArray(Charsets.UTF_8)
  const val MIN_TTL_SECONDS = 15
  const val MAX_TTL_SECONDS = 300
  const val DEFAULT_TTL_SECONDS = 90
  const val MIN_TIMEOUT_MS = 1_000
  const val MAX_TIMEOUT_MS = 30_000
  const val DEFAULT_TIMEOUT_MS = 8_000
  const val PER_IP_CONNECT_TIMEOUT_MS = 2_500
  const val SERVER_CLIENT_TIMEOUT_MS = 5_000
  const val IV_LENGTH = 12
  const val TAG_LENGTH = 16
  const val TAG_BITS = 128
  const val SALT_LENGTH = 16
  const val KEY_LENGTH = 32
  const val TOKEN_LENGTH = 16
  const val MIN_TOKEN_WIRE_LENGTH = 1
  const val MAX_TOKEN_WIRE_LENGTH = 128
  const val MIN_BLOB_LENGTH = IV_LENGTH + TAG_LENGTH // 28
  const val MAX_BLOB_LENGTH = 4_194_304 // 4 MiB
  const val MIN_PIN_LENGTH = 4
  const val PBKDF2_ITERATIONS = 100_000
  const val MIN_V1_DECODED_LENGTH = SALT_LENGTH + IV_LENGTH + TAG_LENGTH // 44
}

private val secureRandom = SecureRandom()

private fun randomBytes(length: Int): ByteArray = ByteArray(length).also { secureRandom.nextBytes(it) }

private fun zeroize(bytes: ByteArray?) {
  if (bytes != null) {
    Arrays.fill(bytes, 0.toByte())
  }
}

private fun base64UrlEncode(bytes: ByteArray): String =
  Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

private fun base64UrlDecode(raw: String): ByteArray? {
  val trimmed = raw.trim()
  if (trimmed.isEmpty()) return null

  for (ch in trimmed) {
    val ok = (ch in 'A'..'Z') || (ch in 'a'..'z') || (ch in '0'..'9') || ch == '-' || ch == '_' || ch == '='
    if (!ok) return null
  }

  val stripped = trimmed.trimEnd('=')
  if (stripped.isEmpty() || stripped.contains('=')) return null
  if (stripped.length % 4 == 1) return null

  return runCatching {
    Base64.decode(stripped, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
  }.getOrNull()
}

private fun decodeUtf8Strict(bytes: ByteArray): String {
  val decoder = Charsets.UTF_8.newDecoder()
    .onMalformedInput(CodingErrorAction.REPORT)
    .onUnmappableCharacter(CodingErrorAction.REPORT)
  return decoder.decode(ByteBuffer.wrap(bytes)).toString()
}

private fun isValidIPv4Literal(ip: String): Boolean {
  val parts = ip.split('.')
  if (parts.size != 4) return false
  for (part in parts) {
    if (part.isEmpty() || part.length > 3) return false
    if (part.length > 1 && part[0] == '0') return false
    val num = part.toIntOrNull() ?: return false
    if (num !in 0..255) return false
  }
  return true
}

private fun isRfc1918PrivateIPv4(ip: String): Boolean {
  val parts = ip.split('.').mapNotNull { it.toIntOrNull() }
  if (parts.size != 4) return false
  return parts[0] == 10 ||
    (parts[0] == 192 && parts[1] == 168) ||
    (parts[0] == 172 && parts[1] in 16..31)
}

private fun discoverLanIPv4Candidates(): List<String> {
  val skippedPrefixes = listOf("lo", "tun", "ppp", "utun", "ipsec", "tap", "wg")
  val privateIps = LinkedHashSet<String>()
  val otherIps = LinkedHashSet<String>()

  val interfaces = NetworkInterface.getNetworkInterfaces()
    ?: throw IllegalStateException("Unable to enumerate network interfaces.")

  while (interfaces.hasMoreElements()) {
    val iface = interfaces.nextElement()
    val isUsable = runCatching { iface.isUp && !iface.isLoopback && !iface.isVirtual }.getOrDefault(false)
    if (!isUsable) continue

    val name = iface.name.orEmpty().lowercase()
    if (skippedPrefixes.any { name.startsWith(it) }) continue

    val addresses = iface.inetAddresses
    while (addresses.hasMoreElements()) {
      val addr = addresses.nextElement()
      if (addr !is Inet4Address) continue
      if (addr.isLoopbackAddress || addr.isLinkLocalAddress || addr.isAnyLocalAddress || addr.isMulticastAddress) {
        continue
      }
      val ip = addr.hostAddress ?: continue
      if (ip.isEmpty() || ip.startsWith("127.") || ip.startsWith("169.254.") || ip == "0.0.0.0") {
        continue
      }
      if (isRfc1918PrivateIPv4(ip)) {
        privateIps.add(ip)
      } else {
        otherIps.add(ip)
      }
    }
  }

  val candidates = ArrayList<String>(privateIps.size + otherIps.size)
  candidates.addAll(privateIps)
  candidates.addAll(otherIps)
  if (candidates.isEmpty()) {
    throw IllegalStateException(
      "No active LAN IPv4 address found. Please connect to Wi-Fi or a local network."
    )
  }
  return candidates
}

private fun encryptAesGcm(plaintext: ByteArray, key: ByteArray, aad: ByteArray): ByteArray {
  val iv = randomBytes(LanHandoffConstants.IV_LENGTH)
  val cipher = Cipher.getInstance("AES/GCM/NoPadding")
  cipher.init(
    Cipher.ENCRYPT_MODE,
    SecretKeySpec(key, "AES"),
    GCMParameterSpec(LanHandoffConstants.TAG_BITS, iv)
  )
  cipher.updateAAD(aad)
  val ciphertextAndTag = cipher.doFinal(plaintext)
  val blob = ByteArray(iv.size + ciphertextAndTag.size)
  System.arraycopy(iv, 0, blob, 0, iv.size)
  System.arraycopy(ciphertextAndTag, 0, blob, iv.size, ciphertextAndTag.size)
  return blob
}

private fun decryptAesGcm(blob: ByteArray, key: ByteArray, aad: ByteArray): ByteArray {
  if (blob.size < LanHandoffConstants.MIN_BLOB_LENGTH) {
    throw IllegalArgumentException("Encrypted payload is truncated.")
  }
  val iv = blob.copyOfRange(0, LanHandoffConstants.IV_LENGTH)
  val ciphertextAndTag = blob.copyOfRange(LanHandoffConstants.IV_LENGTH, blob.size)
  val cipher = Cipher.getInstance("AES/GCM/NoPadding")
  cipher.init(
    Cipher.DECRYPT_MODE,
    SecretKeySpec(key, "AES"),
    GCMParameterSpec(LanHandoffConstants.TAG_BITS, iv)
  )
  cipher.updateAAD(aad)
  return cipher.doFinal(ciphertextAndTag)
}

private fun deriveKeyPbkdf2(pinTrimmed: String, salt: ByteArray): ByteArray {
  val chars = pinTrimmed.toCharArray()
  val spec = PBEKeySpec(
    chars,
    salt,
    LanHandoffConstants.PBKDF2_ITERATIONS,
    LanHandoffConstants.KEY_LENGTH * 8
  )
  try {
    val factory = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
    return factory.generateSecret(spec).encoded
  } finally {
    spec.clearPassword()
    Arrays.fill(chars, '\u0000')
  }
}

private fun encryptWithPin(plaintextUtf8: String, pin: String): String {
  val trimmedPin = pin.trim()
  if (trimmedPin.length < LanHandoffConstants.MIN_PIN_LENGTH) {
    throw IllegalArgumentException(
      "PIN must be at least ${LanHandoffConstants.MIN_PIN_LENGTH} characters."
    )
  }

  val salt = randomBytes(LanHandoffConstants.SALT_LENGTH)
  val key = deriveKeyPbkdf2(trimmedPin, salt)
  try {
    val blob = encryptAesGcm(
      plaintext = plaintextUtf8.toByteArray(Charsets.UTF_8),
      key = key,
      aad = LanHandoffConstants.V1_AAD
    )
    val combined = ByteArray(salt.size + blob.size)
    System.arraycopy(salt, 0, combined, 0, salt.size)
    System.arraycopy(blob, 0, combined, salt.size, blob.size)
    return LanHandoffConstants.V1_PREFIX + base64UrlEncode(combined)
  } finally {
    zeroize(key)
  }
}

private fun decryptWithPin(qrPayload: String, pin: String): String {
  val trimmedPin = pin.trim()
  if (trimmedPin.length < LanHandoffConstants.MIN_PIN_LENGTH) {
    throw IllegalArgumentException(
      "PIN must be at least ${LanHandoffConstants.MIN_PIN_LENGTH} characters."
    )
  }

  val trimmedPayload = qrPayload.trim()
  if (!trimmedPayload.startsWith(LanHandoffConstants.V1_PREFIX)) {
    throw IllegalArgumentException("Invalid offline handoff QR prefix.")
  }
  val encoded = trimmedPayload.substring(LanHandoffConstants.V1_PREFIX.length)
  val decoded = base64UrlDecode(encoded)
    ?: throw IllegalArgumentException("Invalid base64url encoding in offline handoff QR.")
  if (decoded.size < LanHandoffConstants.MIN_V1_DECODED_LENGTH) {
    throw IllegalArgumentException("Invalid or truncated offline handoff payload.")
  }

  val salt = decoded.copyOfRange(0, LanHandoffConstants.SALT_LENGTH)
  val blob = decoded.copyOfRange(LanHandoffConstants.SALT_LENGTH, decoded.size)
  val key = deriveKeyPbkdf2(trimmedPin, salt)
  try {
    val plaintext = try {
      decryptAesGcm(blob = blob, key = key, aad = LanHandoffConstants.V1_AAD)
    } catch (_: Throwable) {
      throw IllegalArgumentException("Failed to decrypt payload. Check your PIN and try again.")
    }
    return decodeUtf8Strict(plaintext)
  } finally {
    zeroize(key)
  }
}

private data class ParsedV2Payload(
  val ips: List<String>,
  val port: Int,
  val tokenBytes: ByteArray,
  val keyBytes: ByteArray,
)

private fun JSONObject.optExactInt(key: String): Int? {
  if (!has(key)) return null
  val raw = opt(key) ?: return null
  return when (raw) {
    is Int -> raw
    is Long -> if (raw in Int.MIN_VALUE..Int.MAX_VALUE) raw.toInt() else null
    is Short -> raw.toInt()
    is Byte -> raw.toInt()
    else -> null
  }
}

private fun parseV2Payload(qrPayload: String): ParsedV2Payload {
  val trimmed = qrPayload.trim()
  if (!trimmed.startsWith(LanHandoffConstants.V2_PREFIX)) {
    throw IllegalArgumentException("Invalid LAN handoff QR prefix.")
  }
  val encoded = trimmed.substring(LanHandoffConstants.V2_PREFIX.length)
  val jsonBytes = base64UrlDecode(encoded)
    ?: throw IllegalArgumentException("Invalid base64url encoding in LAN handoff QR.")
  val obj = JSONObject(decodeUtf8Strict(jsonBytes))

  val version = obj.optExactInt("v")
  if (version != 2) {
    throw IllegalArgumentException("Unsupported LAN handoff protocol version.")
  }
  val port = obj.optExactInt("p")
  if (port == null || port !in 1..65_535) {
    throw IllegalArgumentException("Invalid port in LAN handoff QR.")
  }
  val tokenStr = obj.optString("t", "")
  if (tokenStr.isEmpty()) {
    throw IllegalArgumentException("Missing token in LAN handoff QR.")
  }
  val tokenBytes = tokenStr.toByteArray(Charsets.UTF_8)
  if (tokenBytes.size !in LanHandoffConstants.MIN_TOKEN_WIRE_LENGTH..LanHandoffConstants.MAX_TOKEN_WIRE_LENGTH) {
    throw IllegalArgumentException("Invalid token length in LAN handoff QR.")
  }
  val keyB64 = obj.optString("k", "")
  val keyBytes = base64UrlDecode(keyB64)
  if (keyBytes == null || keyBytes.size != LanHandoffConstants.KEY_LENGTH) {
    zeroize(keyBytes)
    throw IllegalArgumentException("Invalid encryption key in LAN handoff QR.")
  }
  val rawIps = obj.optJSONArray("ips")
    ?: run {
      zeroize(keyBytes)
      throw IllegalArgumentException("Missing candidate IPs in LAN handoff QR.")
    }

  val ips = LinkedHashSet<String>()
  for (i in 0 until rawIps.length()) {
    val candidate = rawIps.opt(i) as? String ?: continue
    val ip = candidate.trim()
    if (isValidIPv4Literal(ip)) {
      ips.add(ip)
    }
  }
  if (ips.isEmpty()) {
    zeroize(keyBytes)
    throw IllegalArgumentException("No valid candidate IPv4 addresses in LAN handoff QR.")
  }

  return ParsedV2Payload(
    ips = ips.toList(),
    port = port,
    tokenBytes = tokenBytes,
    keyBytes = keyBytes,
  )
}

private fun receiveHandoffPayload(qrPayload: String, timeoutMs: Int): String {
  val clampedTimeout = timeoutMs.coerceIn(
    LanHandoffConstants.MIN_TIMEOUT_MS,
    LanHandoffConstants.MAX_TIMEOUT_MS
  )
  val parsed = parseV2Payload(qrPayload)
  try {
    val deadlineMs = System.currentTimeMillis() + clampedTimeout.toLong()
    var connectedSocket: Socket? = null
    var lastError: Throwable = IllegalStateException("Unable to reach sender device on LAN.")

    for (ip in parsed.ips) {
      val remainingMs = (deadlineMs - System.currentTimeMillis()).toInt()
      if (remainingMs <= 0) {
        lastError = IllegalStateException("Timed out connecting to sender device on LAN.")
        break
      }
      val perIpTimeout = minOf(LanHandoffConstants.PER_IP_CONNECT_TIMEOUT_MS, remainingMs)
      val socket = Socket()
      try {
        socket.connect(InetSocketAddress(ip, parsed.port), perIpTimeout)
        connectedSocket = socket
        break
      } catch (err: Throwable) {
        runCatching { socket.close() }
        lastError = err
      }
    }

    val socket = connectedSocket ?: throw lastError
    socket.use { sock ->
      val transferTimeout = maxOf(500, (deadlineMs - System.currentTimeMillis()).toInt())
      sock.soTimeout = transferTimeout

      val dos = DataOutputStream(BufferedOutputStream(sock.getOutputStream()))
      dos.writeShort(parsed.tokenBytes.size)
      dos.write(parsed.tokenBytes)
      dos.flush()

      val dis = DataInputStream(BufferedInputStream(sock.getInputStream()))
      val blobLen = dis.readInt()
      if (blobLen < LanHandoffConstants.MIN_BLOB_LENGTH || blobLen > LanHandoffConstants.MAX_BLOB_LENGTH) {
        throw IllegalStateException("Invalid payload length received from sender ($blobLen).")
      }

      val blob = ByteArray(blobLen)
      try {
        dis.readFully(blob)
        val plaintext = try {
          decryptAesGcm(blob = blob, key = parsed.keyBytes, aad = parsed.tokenBytes)
        } catch (_: Throwable) {
          throw IllegalStateException("Failed to decrypt LAN handoff payload.")
        }
        return decodeUtf8Strict(plaintext)
      } finally {
        zeroize(blob)
      }
    }
  } finally {
    zeroize(parsed.keyBytes)
  }
}

private class LanHandoffServerSession(
  private val tokenBytes: ByteArray,
  private val encryptedBlob: ByteArray,
  ttlSeconds: Int,
  private val scheduler: java.util.concurrent.ScheduledExecutorService,
  private val workerExecutor: java.util.concurrent.ExecutorService,
) {
  private val lock = Any()
  private val serverSocket = ServerSocket().apply {
    reuseAddress = true
    bind(InetSocketAddress("0.0.0.0", 0))
  }

  val port: Int = serverSocket.localPort
  val expiresAtMs: Long = System.currentTimeMillis() + ttlSeconds.toLong() * 1000L

  private var active = true
  private var consumed = false
  private var expiryFuture: ScheduledFuture<*>? = null

  init {
    expiryFuture = scheduler.schedule(
      { stop() },
      ttlSeconds.toLong(),
      TimeUnit.SECONDS
    )

    val acceptThread = Thread(
      { acceptLoop() },
      "lan-handoff-accept-$port"
    )
    acceptThread.isDaemon = true
    acceptThread.start()
  }

  fun status(): Map<String, Any> = synchronized(lock) {
    val effectiveActive = active && !consumed && System.currentTimeMillis() < expiresAtMs
    mapOf(
      "active" to effectiveActive,
      "consumed" to consumed,
      "expiresAtMs" to expiresAtMs.toDouble(),
    )
  }

  fun stop() {
    val futureToCancel: ScheduledFuture<*>?
    synchronized(lock) {
      active = false
      zeroize(encryptedBlob)
      zeroize(tokenBytes)
      futureToCancel = expiryFuture
      expiryFuture = null
    }
    futureToCancel?.cancel(false)
    runCatching { serverSocket.close() }
  }

  private fun acceptLoop() {
    try {
      while (true) {
        val clientSocket = serverSocket.accept()
        workerExecutor.execute {
          handleClient(clientSocket)
        }
      }
    } catch (_: Throwable) {
      // Listening socket closed via stop(), expiry, or successful consumption.
    } finally {
      runCatching { serverSocket.close() }
    }
  }

  private fun handleClient(clientSocket: Socket) {
    clientSocket.use { sock ->
      runCatching { sock.soTimeout = LanHandoffConstants.SERVER_CLIENT_TIMEOUT_MS }

      val dis = DataInputStream(BufferedInputStream(sock.getInputStream()))
      val tokLen = runCatching { dis.readUnsignedShort() }.getOrNull() ?: return
      if (tokLen !in LanHandoffConstants.MIN_TOKEN_WIRE_LENGTH..LanHandoffConstants.MAX_TOKEN_WIRE_LENGTH) {
        return
      }
      val receivedToken = ByteArray(tokLen)
      if (runCatching { dis.readFully(receivedToken) }.isFailure) {
        return
      }

      var blobCopy: ByteArray? = null
      var futureToCancel: ScheduledFuture<*>? = null
      synchronized(lock) {
        val validState = active && !consumed && System.currentTimeMillis() < expiresAtMs
        val isMatch = validState && MessageDigest.isEqual(receivedToken, tokenBytes)
        if (isMatch) {
          consumed = true
          active = false
          blobCopy = encryptedBlob.copyOf()
          zeroize(encryptedBlob)
          zeroize(tokenBytes)
          futureToCancel = expiryFuture
          expiryFuture = null
        }
      }

      val payloadToSend = blobCopy ?: return
      futureToCancel?.cancel(false)
      runCatching { serverSocket.close() }

      try {
        val dos = DataOutputStream(BufferedOutputStream(sock.getOutputStream()))
        dos.writeInt(payloadToSend.size)
        dos.write(payloadToSend)
        dos.flush()
      } catch (_: Throwable) {
        // Receiver disconnected mid-transfer; session remains consumed (one-time).
      } finally {
        zeroize(payloadToSend)
      }
    }
  }
}

class LanHandoffModule : Module() {
  private val sessionLock = Any()
  private var currentSession: LanHandoffServerSession? = null

  private val scheduler = Executors.newSingleThreadScheduledExecutor { runnable ->
    Thread(runnable, "lan-handoff-expiry").apply { isDaemon = true }
  }
  private val workerExecutor = Executors.newCachedThreadPool { runnable ->
    Thread(runnable, "lan-handoff-worker").apply { isDaemon = true }
  }

  private fun stopCurrentSession() {
    val previous: LanHandoffServerSession?
    synchronized(sessionLock) {
      previous = currentSession
      currentSession = null
    }
    previous?.stop()
  }

  private fun startSession(payloadUtf8: String, ttlSeconds: Int?): Map<String, Any> {
    stopCurrentSession()

    val clampedTtl = (ttlSeconds ?: LanHandoffConstants.DEFAULT_TTL_SECONDS).coerceIn(
      LanHandoffConstants.MIN_TTL_SECONDS,
      LanHandoffConstants.MAX_TTL_SECONDS
    )
    val candidates = discoverLanIPv4Candidates()

    val keyBytes = randomBytes(LanHandoffConstants.KEY_LENGTH)
    val keyB64 = base64UrlEncode(keyBytes)

    val tokenRawBytes = randomBytes(LanHandoffConstants.TOKEN_LENGTH)
    val tokenB64 = base64UrlEncode(tokenRawBytes)
    val tokenUtf8 = tokenB64.toByteArray(Charsets.UTF_8)

    val encryptedBlob = try {
      encryptAesGcm(
        plaintext = payloadUtf8.toByteArray(Charsets.UTF_8),
        key = keyBytes,
        aad = tokenUtf8
      )
    } finally {
      zeroize(keyBytes)
    }

    if (encryptedBlob.size > LanHandoffConstants.MAX_BLOB_LENGTH) {
      zeroize(encryptedBlob)
      zeroize(tokenUtf8)
      throw IllegalArgumentException(
        "Encrypted handoff payload exceeds maximum size (${LanHandoffConstants.MAX_BLOB_LENGTH} bytes)."
      )
    }

    val session = LanHandoffServerSession(
      tokenBytes = tokenUtf8,
      encryptedBlob = encryptedBlob,
      ttlSeconds = clampedTtl,
      scheduler = scheduler,
      workerExecutor = workerExecutor
    )

    synchronized(sessionLock) {
      currentSession = session
    }

    val ipsArray = JSONArray()
    for (ip in candidates) {
      ipsArray.put(ip)
    }
    val qrJson = JSONObject()
      .put("v", 2)
      .put("ips", ipsArray)
      .put("p", session.port)
      .put("t", tokenB64)
      .put("k", keyB64)
      .toString()

    val qrPayload = LanHandoffConstants.V2_PREFIX + base64UrlEncode(qrJson.toByteArray(Charsets.UTF_8))

    return mapOf(
      "qrPayload" to qrPayload,
      "port" to session.port,
      "candidates" to candidates,
      "expiresAtMs" to session.expiresAtMs.toDouble(),
    )
  }

  private fun getSessionStatus(): Map<String, Any> {
    val session = synchronized(sessionLock) { currentSession }
    return session?.status() ?: mapOf(
      "active" to false,
      "consumed" to false,
      "expiresAtMs" to 0.0,
    )
  }

  override fun definition() = ModuleDefinition {
    Name("LanHandoff")

    OnDestroy {
      stopCurrentSession()
      scheduler.shutdownNow()
      workerExecutor.shutdownNow()
    }

    Function("isSupported") {
      true
    }

    AsyncFunction("startHandoffSessionAsync") { payloadUtf8: String, ttlSeconds: Int?, promise: Promise ->
      workerExecutor.execute {
        try {
          promise.resolve(startSession(payloadUtf8, ttlSeconds))
        } catch (err: Throwable) {
          promise.reject("LAN_HANDOFF_START_ERROR", err.message ?: err.javaClass.simpleName, err)
        }
      }
    }

    AsyncFunction("stopHandoffSessionAsync") { promise: Promise ->
      stopCurrentSession()
      promise.resolve(null)
    }

    AsyncFunction("getSessionStatusAsync") { promise: Promise ->
      promise.resolve(getSessionStatus())
    }

    AsyncFunction("receiveHandoffPayloadAsync") { qrPayload: String, timeoutMs: Int?, promise: Promise ->
      workerExecutor.execute {
        try {
          val plaintext = receiveHandoffPayload(
            qrPayload = qrPayload,
            timeoutMs = timeoutMs ?: LanHandoffConstants.DEFAULT_TIMEOUT_MS
          )
          promise.resolve(plaintext)
        } catch (err: Throwable) {
          promise.reject("LAN_HANDOFF_RECEIVE_ERROR", err.message ?: err.javaClass.simpleName, err)
        }
      }
    }

    AsyncFunction("encryptWithPinAsync") { plaintextUtf8: String, pin: String, promise: Promise ->
      workerExecutor.execute {
        try {
          promise.resolve(encryptWithPin(plaintextUtf8, pin))
        } catch (err: Throwable) {
          promise.reject("LAN_HANDOFF_ENCRYPT_ERROR", err.message ?: err.javaClass.simpleName, err)
        }
      }
    }

    AsyncFunction("decryptWithPinAsync") { qrPayload: String, pin: String, promise: Promise ->
      workerExecutor.execute {
        try {
          promise.resolve(decryptWithPin(qrPayload, pin))
        } catch (err: Throwable) {
          promise.reject("LAN_HANDOFF_DECRYPT_ERROR", err.message ?: err.javaClass.simpleName, err)
        }
      }
    }
  }
}
