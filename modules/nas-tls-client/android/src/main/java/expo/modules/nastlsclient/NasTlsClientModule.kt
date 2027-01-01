package expo.modules.nastlsclient

import android.content.Intent
import android.net.Uri
import android.os.Process
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.DataOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.net.UnknownHostException
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLException
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

private data class RejectedCert(val fingerprint: String, val subject: String?)

private fun normalizeFingerprint(raw: String?): String = raw?.trim()?.uppercase() ?: ""

private fun sha256HexColon(bytes: ByteArray): String {
  val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
  return digest.joinToString(":") { "%02X".format(it) }
}

private fun sha256HexCompact(text: String): String {
  val digest = MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
  return digest.joinToString("") { "%02x".format(it) }
}

private fun isPoisonedImageContentType(rawContentType: String?): Boolean {
  val raw = rawContentType?.trim()?.takeIf { it.isNotEmpty() } ?: return false
  val mime = raw.substringBefore(";").trim().lowercase()
  if (mime.isEmpty()) return false
  return mime == "application/json" ||
    mime == "text/json" ||
    mime.endsWith("+json") ||
    mime == "text/html" ||
    mime == "application/xhtml+xml" ||
    mime == "text/plain" ||
    mime == "text/xml" ||
    mime == "application/xml"
}

private fun looksLikePoisonedBody(bytes: ByteArray, length: Int = bytes.size): Boolean {
  val limit = length.coerceAtMost(64).coerceAtMost(bytes.size)
  var idx = 0
  if (limit >= 3 &&
    (bytes[0].toInt() and 0xFF) == 0xEF &&
    (bytes[1].toInt() and 0xFF) == 0xBB &&
    (bytes[2].toInt() and 0xFF) == 0xBF
  ) {
    idx = 3
  }
  while (idx < limit) {
    val b = bytes[idx].toInt() and 0xFF
    if (b == 0x20 || b == 0x09 || b == 0x0D || b == 0x0A) {
      idx += 1
    } else {
      break
    }
  }
  if (idx >= limit) return false
  val first = bytes[idx].toInt().toChar()
  if (first == '{' || first == '[') {
    return true
  }
  if (first == '<') {
    val tail = String(bytes, idx, limit - idx, Charsets.UTF_8).lowercase()
    if (tail.startsWith("<!doctype") ||
      tail.startsWith("<html") ||
      tail.startsWith("<head") ||
      tail.startsWith("<?xml") ||
      tail.startsWith("<error")
    ) {
      return true
    }
  }
  return false
}

private fun fileStartsWithPoisonedBytes(file: File): Boolean {
  return runCatching {
    FileInputStream(file).use { input ->
      val buf = ByteArray(64)
      val read = input.read(buf)
      if (read <= 0) false else looksLikePoisonedBody(buf, read)
    }
  }.getOrDefault(false)
}

private val SENSITIVE_SNIPPET_REGEX = Regex(
  "(?i)(_sid|passphrase|passwd|password|token|syno_token)\\s*[:=]\\s*\"?[^&\"\\s,;)}]+\"?"
)

private fun sanitizeDiagnosticSnippet(bytes: ByteArray?, length: Int, contentType: String?, maxLen: Int = 160): String {
  if (bytes == null || length <= 0) return ""
  val lowerMime = contentType?.lowercase() ?: ""
  val looksText = lowerMime.contains("json") ||
    lowerMime.contains("text") ||
    lowerMime.contains("xml") ||
    lowerMime.contains("html") ||
    looksLikePoisonedBody(bytes, length)
  if (!looksText) return ""
  val raw = String(bytes, 0, length.coerceAtMost(512).coerceAtMost(bytes.size), Charsets.UTF_8)
  var cleaned = raw.replace('\r', ' ').replace('\n', ' ').trim()
  cleaned = SENSITIVE_SNIPPET_REGEX.replace(cleaned) { match -> "${match.groupValues[1]}=<redacted>" }
  return if (cleaned.length > maxLen) "${cleaned.take(maxLen)}..." else cleaned
}

private fun readSnippetFromStream(stream: java.io.InputStream?, maxBytes: Int = 512): Pair<ByteArray, Int> {
  if (stream == null) return ByteArray(0) to 0
  return runCatching {
    stream.use { input ->
      val buf = ByteArray(maxBytes)
      var total = 0
      while (total < maxBytes) {
        val n = input.read(buf, total, maxBytes - total)
        if (n <= 0) break
        total += n
      }
      buf to total
    }
  }.getOrDefault(ByteArray(0) to 0)
}

private fun escapeMultipartValue(value: String): String =
  value
    .replace("\\", "\\\\")
    .replace("\"", "\\\"")
    .replace("\r", "")
    .replace("\n", "")

private class TrustPinningContext(pinnedSha256: String?) {
  val normalizedPin = normalizeFingerprint(pinnedSha256)
  val rejected = AtomicReference<RejectedCert?>(null)
  private val defaultTrustManager: X509TrustManager? = run {
    val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
    factory.init(null as KeyStore?)
    factory.trustManagers.filterIsInstance<X509TrustManager>().firstOrNull()
  }

  val trustManager = object : X509TrustManager {
    override fun getAcceptedIssuers(): Array<X509Certificate> =
      defaultTrustManager?.acceptedIssuers ?: emptyArray()

    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
      defaultTrustManager?.checkClientTrusted(chain, authType)
    }

    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
      if (chain.isNullOrEmpty()) {
        throw CertificateException("Empty certificate chain")
      }
      val leaf = chain[0]
      val fingerprint = sha256HexColon(leaf.encoded)
      val subject = leaf.subjectX500Principal?.name

      try {
        defaultTrustManager?.checkServerTrusted(chain, authType)
        return
      } catch (e: CertificateException) {
        if (normalizedPin.isNotEmpty() && normalizedPin == fingerprint) {
          return
        }
        rejected.set(RejectedCert(fingerprint = fingerprint, subject = subject))
        throw e
      }
    }
  }

  val sslContext: SSLContext = SSLContext.getInstance("TLS").apply {
    init(null, arrayOf(trustManager), SecureRandom())
  }

  val hostnameVerifier = HostnameVerifier { hostname, session ->
    val defaultVerifier = HttpsURLConnection.getDefaultHostnameVerifier()
    if (defaultVerifier.verify(hostname, session)) {
      return@HostnameVerifier true
    }
    val certs = runCatching { session.peerCertificates }.getOrNull()
    val leaf = certs?.firstOrNull() as? X509Certificate
    if (leaf != null) {
      val fingerprint = sha256HexColon(leaf.encoded)
      if (normalizedPin.isNotEmpty() && normalizedPin == fingerprint) {
        return@HostnameVerifier true
      }
      rejected.set(
        RejectedCert(
          fingerprint = fingerprint,
          subject = leaf.subjectX500Principal?.name,
        ),
      )
    }
    false
  }

  fun configure(conn: HttpURLConnection) {
    if (conn is HttpsURLConnection) {
      conn.sslSocketFactory = sslContext.socketFactory
      conn.hostnameVerifier = hostnameVerifier
    }
  }
}

class NasTlsClientModule : Module() {
  companion object {
    private const val MAX_SCAN_DEPTH = 6
    private const val MAX_DELETED_URIS = 2000
    private const val CACHE_HIT_LRU_TOUCH_MS = 300_000L
    private const val DEFAULT_ORPHAN_TMP_MIN_AGE_MS = 5L * 60L * 1000L
    private const val DEFAULT_MIN_DELETE_AGE_MS = 60L * 1000L

    private val TLS_ONLY_SPECS = listOf("nas-tls-cache" to "image_cache_tls")
    private val ALL_CACHE_SPECS = listOf(
      "nas-tls-cache" to "image_cache_tls",
      "com.hackemist.SDImageCache" to "image_cache_engine",
      "image_manager_disk_cache" to "image_cache_engine",
      "ExpoImage" to "image_cache_engine",
      "com.bumptech.glide" to "image_cache_engine",
    )

    private val cacheGcRunning = AtomicBoolean(false)
    private val cacheGcExecutor = Executors.newSingleThreadExecutor { runnable ->
      Thread({
        Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
        runnable.run()
      }, "andy-nas-cache-gc").apply {
        isDaemon = true
        priority = Thread.MIN_PRIORITY
      }
    }
  }

  private data class ScannedCacheFile(
    val file: File,
    val uri: String,
    val path: String,
    val relativePath: String,
    val name: String,
    val bucketId: String,
    val sizeBytes: Long,
    val modifiedMs: Long,
    val isOrphanTmp: Boolean,
    val isProtected: Boolean,
  )

  private fun makeSkippedGcResult(reason: String): Map<String, Any?> = linkedMapOf(
    "ran" to false,
    "skipped" to true,
    "cancelled" to false,
    "reason" to reason,
    "scannedBytes" to 0L,
    "scannedFiles" to 0,
    "deletedCount" to 0,
    "freedBytes" to 0L,
    "remainingBytes" to 0L,
    "remainingFiles" to 0,
    "deletedUris" to emptyList<String>(),
    "durationMs" to 0L,
  )

  private fun normalizePathForMatch(raw: String): String {
    val trimmed = raw.trim()
    return if (trimmed.endsWith("/") && trimmed.length > 1) {
      trimmed.dropLast(1)
    } else {
      trimmed
    }
  }

  private fun buildProtectedUriSet(rawList: List<*>?): Set<String> {
    if (rawList.isNullOrEmpty()) return emptySet()
    val result = HashSet<String>()
    for (item in rawList) {
      val raw = item as? String ?: continue
      val normalized = normalizePathForMatch(raw)
      if (normalized.isEmpty()) continue
      result.add(normalized)
      if (normalized.startsWith("file://")) {
        val parsedPath = runCatching { Uri.parse(normalized).path }.getOrNull()
        if (!parsedPath.isNullOrEmpty()) {
          result.add(normalizePathForMatch(parsedPath))
        }
      }
    }
    return result
  }

  private fun buildProtectedKeyList(rawList: List<*>?): List<String> {
    if (rawList.isNullOrEmpty()) return emptyList()
    return rawList.mapNotNull { item ->
      (item as? String)?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
    }
  }

  private fun isCacheFileProtected(
    uri: String,
    path: String,
    relativePath: String,
    name: String,
    protectedUris: Set<String>,
    protectedKeys: List<String>,
  ): Boolean {
    if (protectedUris.isNotEmpty()) {
      if (protectedUris.contains(normalizePathForMatch(uri)) ||
        protectedUris.contains(normalizePathForMatch(path))
      ) {
        return true
      }
    }
    if (protectedKeys.isNotEmpty()) {
      val lowerName = name.lowercase()
      val lowerRel = relativePath.lowercase()
      val lowerPath = path.lowercase()
      for (key in protectedKeys) {
        if (lowerName == key || lowerName.startsWith("$key.")) {
          return true
        }
        if (key.length >= 12 && (lowerRel.contains(key) || (key.contains("/") && lowerPath.contains(key)))) {
          return true
        }
      }
    }
    return false
  }

  override fun definition() = ModuleDefinition {
    Name("NasTlsClient")

    Function("isSupported") {
      true
    }

    AsyncFunction("getTextAsync") { options: Map<String, Any?> ->
      handleGetText(options)
    }

    AsyncFunction("postFormAsync") { options: Map<String, Any?> ->
      handlePostForm(options)
    }

    AsyncFunction("uploadMultipartAsync") { options: Map<String, Any?> ->
      handleUploadMultipart(options)
    }

    AsyncFunction("downloadToCacheAsync") { options: Map<String, Any?> ->
      handleDownloadToCache(options)
    }

    Function("getExternalCacheDirUri") {
      val extDir = appContext.reactContext?.externalCacheDir ?: return@Function null
      if (!extDir.exists()) {
        extDir.mkdirs()
      }
      Uri.fromFile(extDir).toString()
    }

    AsyncFunction("launchAppPackageAsync") { packageName: String ->
      val cleanPkg = packageName.trim()
      if (cleanPkg.isEmpty()) {
        return@AsyncFunction false
      }
      val ctx = appContext.reactContext ?: return@AsyncFunction false
      val launchIntent = ctx.packageManager?.getLaunchIntentForPackage(cleanPkg) ?: return@AsyncFunction false
      launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      runCatching {
        ctx.startActivity(launchIntent)
        true
      }.getOrDefault(false)
    }

    AsyncFunction("scanImageCachesAsync") { options: Map<String, Any?>? ->
      handleScanImageCaches(options)
    }

    AsyncFunction("pruneImageCachesBackgroundAsync") { options: Map<String, Any?>, promise: Promise ->
      handlePruneImageCachesBackground(options, promise)
    }

    AsyncFunction("registerStreamProxyAsync") { _: Map<String, Any?> ->
      mapOf(
        "ok" to false,
        "errorCode" to "UNSUPPORTED",
        "errorMessage" to "Loopback stream proxy is not yet implemented on Android",
      )
    }

    AsyncFunction("unregisterStreamProxyAsync") { _: String ->
      Unit
    }

    AsyncFunction("stopStreamProxyAsync") {
      Unit
    }

    AsyncFunction("extractVideoFrameToCacheAsync") { _: Map<String, Any?> ->
      mapOf(
        "ok" to false,
        "errorCode" to "UNSUPPORTED",
        "errorMessage" to "Video frame extraction is not yet implemented on Android",
      )
    }
  }

  private fun handlePruneImageCachesBackground(options: Map<String, Any?>, promise: Promise) {
    if (!cacheGcRunning.compareAndSet(false, true)) {
      promise.resolve(makeSkippedGcResult("already_running"))
      return
    }

    val softLimitBytes = ((options["softLimitBytes"] as? Number)?.toLong() ?: 0L).coerceAtLeast(0L)
    val targetBytes = ((options["targetBytes"] as? Number)?.toLong() ?: 0L).coerceAtLeast(0L)
    val softLimitFiles = ((options["softLimitFiles"] as? Number)?.toInt() ?: 0).coerceAtLeast(0)
    val targetFiles = ((options["targetFiles"] as? Number)?.toInt() ?: 0).coerceAtLeast(0)
    val orphanTmpMinAgeMs = ((options["orphanTmpMinAgeMs"] as? Number)?.toLong() ?: DEFAULT_ORPHAN_TMP_MIN_AGE_MS).coerceAtLeast(0L)
    val minDeleteAgeMs = ((options["minDeleteAgeMs"] as? Number)?.toLong() ?: DEFAULT_MIN_DELETE_AGE_MS).coerceAtLeast(0L)
    val tlsOnly = options["tlsOnly"] as? Boolean ?: false
    val force = options["force"] as? Boolean ?: false
    val protectedKeys = buildProtectedKeyList(options["protectedKeys"] as? List<*>)
    val protectedUris = buildProtectedUriSet(options["protectedUris"] as? List<*>)
    val cacheRoot = appContext.reactContext?.cacheDir

    try {
      cacheGcExecutor.execute {
        try {
          val startedMs = System.currentTimeMillis()
          if (cacheRoot == null) {
            promise.resolve(makeSkippedGcResult("cache_unavailable"))
            return@execute
          }

          val specs = if (tlsOnly) TLS_ONLY_SPECS else ALL_CACHE_SPECS
          val files = mutableListOf<ScannedCacheFile>()
          var scannedBytes = 0L
          var scannedFiles = 0

          fun walk(dir: File, rootDir: File, dirName: String, bucketId: String, depth: Int) {
            if (depth > MAX_SCAN_DEPTH || !dir.exists() || !dir.isDirectory) return
            val children = dir.listFiles() ?: return
            for (child in children) {
              if (child.isDirectory) {
                walk(child, rootDir, dirName, bucketId, depth + 1)
              } else if (child.isFile) {
                val name = child.name
                val lower = name.lowercase()
                val sizeBytes = child.length().coerceAtLeast(0L)
                val modifiedMs = child.lastModified().coerceAtLeast(0L)
                val isOrphanTmp = lower.endsWith(".tmp") || lower.endsWith(".part")
                val relSuffix = runCatching { child.relativeTo(rootDir).path }.getOrDefault(name)
                val relativePath = "cache/$dirName/$relSuffix"
                val uri = Uri.fromFile(child).toString()
                val fullPath = child.absolutePath
                val isProtected = isCacheFileProtected(
                  uri = uri,
                  path = fullPath,
                  relativePath = relativePath,
                  name = name,
                  protectedUris = protectedUris,
                  protectedKeys = protectedKeys,
                )

                scannedFiles += 1
                scannedBytes += sizeBytes
                files.add(
                  ScannedCacheFile(
                    file = child,
                    uri = uri,
                    path = fullPath,
                    relativePath = relativePath,
                    name = name,
                    bucketId = bucketId,
                    sizeBytes = sizeBytes,
                    modifiedMs = modifiedMs,
                    isOrphanTmp = isOrphanTmp,
                    isProtected = isProtected,
                  ),
                )
              }
            }
          }

          for ((dirName, bucketId) in specs) {
            val rootDir = File(cacheRoot, dirName)
            walk(rootDir, rootDir, dirName, bucketId, 0)
          }

          val nowMs = System.currentTimeMillis()
          var remainingBytes = scannedBytes
          var remainingFiles = scannedFiles
          var deletedCount = 0
          var freedBytes = 0L
          val deletedUris = mutableListOf<String>()
          val deletedIndices = HashSet<Int>()

          // 1) Delete orphan .tmp/.part files in nas-tls-cache older than orphanTmpMinAgeMs
          for (idx in files.indices) {
            val entry = files[idx]
            if (entry.bucketId != "image_cache_tls" || !entry.isOrphanTmp || entry.isProtected) {
              continue
            }
            if (entry.modifiedMs <= 0L || (nowMs - entry.modifiedMs) < orphanTmpMinAgeMs) {
              continue
            }
            val deleted = runCatching { entry.file.delete() }.getOrDefault(false)
            if (deleted) {
              deletedIndices.add(idx)
              deletedCount += 1
              freedBytes += entry.sizeBytes
              remainingBytes = (remainingBytes - entry.sizeBytes).coerceAtLeast(0L)
              remainingFiles = (remainingFiles - 1).coerceAtLeast(0)
              if (deletedUris.size < MAX_DELETED_URIS) {
                deletedUris.add(entry.uri)
              }
            }
          }

          // 2) Duplicate .img files are skipped safely to avoid deleting active content.

          // 3) LRU eviction oldest-first by mtime when forced or over soft limits.
          if ((force || scannedBytes > softLimitBytes || scannedFiles > softLimitFiles) &&
            (remainingBytes > targetBytes || remainingFiles > targetFiles)
          ) {
            val minAllowedMtimeMs = nowMs - minDeleteAgeMs
            val candidates = files.indices
              .filter { idx ->
                if (deletedIndices.contains(idx)) return@filter false
                val entry = files[idx]
                if (entry.isProtected) return@filter false
                entry.modifiedMs <= minAllowedMtimeMs
              }
              .sortedWith(
                compareBy<Int>(
                  { files[it].modifiedMs },
                  { files[it].relativePath },
                ),
              )

            for (idx in candidates) {
              if (remainingBytes <= targetBytes && remainingFiles <= targetFiles) {
                break
              }
              val entry = files[idx]
              val deleted = runCatching { entry.file.delete() }.getOrDefault(false)
              if (deleted) {
                deletedIndices.add(idx)
                deletedCount += 1
                freedBytes += entry.sizeBytes
                remainingBytes = (remainingBytes - entry.sizeBytes).coerceAtLeast(0L)
                remainingFiles = (remainingFiles - 1).coerceAtLeast(0)
                if (deletedUris.size < MAX_DELETED_URIS) {
                  deletedUris.add(entry.uri)
                }
              }
            }
          }

          val durationMs = (System.currentTimeMillis() - startedMs).coerceAtLeast(0L)
          promise.resolve(
            linkedMapOf<String, Any?>(
              "ran" to true,
              "skipped" to false,
              "cancelled" to false,
              "scannedBytes" to scannedBytes,
              "scannedFiles" to scannedFiles,
              "deletedCount" to deletedCount,
              "freedBytes" to freedBytes,
              "remainingBytes" to remainingBytes,
              "remainingFiles" to remainingFiles,
              "deletedUris" to deletedUris,
              "durationMs" to durationMs,
            ),
          )
        } catch (e: Throwable) {
          promise.resolve(makeSkippedGcResult(e.message ?: "gc_error"))
        } finally {
          cacheGcRunning.set(false)
        }
      }
    } catch (e: Throwable) {
      cacheGcRunning.set(false)
      promise.resolve(makeSkippedGcResult(e.message ?: "executor_error"))
    }
  }

  private fun handleScanImageCaches(options: Map<String, Any?>?): Map<String, Any?> {
    val includeEntries = options?.get("includeEntries") as? Boolean ?: false
    val tlsOnly = options?.get("tlsOnly") as? Boolean ?: false
    val ctx = appContext.reactContext
    val cacheRoot = ctx?.cacheDir ?: return mapOf(
      "totalBytes" to 0L,
      "totalFiles" to 0,
      "tlsBytes" to 0L,
      "engineBytes" to 0L,
      "orphanTmpCount" to 0,
      "duplicateImgCount" to 0,
    )

    val specs = if (tlsOnly) TLS_ONLY_SPECS else ALL_CACHE_SPECS

    var tlsBytes = 0L
    var engineBytes = 0L
    var totalFiles = 0
    var orphanTmpCount = 0
    var duplicateImgCount = 0
    val entries = if (includeEntries) mutableListOf<Map<String, Any?>>() else null

    fun walk(dir: File, rootDir: File, dirName: String, bucketId: String, depth: Int) {
      if (depth > MAX_SCAN_DEPTH || !dir.exists() || !dir.isDirectory) return
      val children = dir.listFiles() ?: return
      for (child in children) {
        if (child.isDirectory) {
          walk(child, rootDir, dirName, bucketId, depth + 1)
        } else if (child.isFile) {
          val name = child.name
          val lower = name.lowercase()
          val sizeBytes = child.length().coerceAtLeast(0L)
          val modifiedAt = child.lastModified().coerceAtLeast(0L)
          val isOrphanTmp = lower.endsWith(".tmp") || lower.endsWith(".part")
          val isDuplicateLocalImg = bucketId == "image_cache_engine" && lower.endsWith(".img")

          totalFiles += 1
          if (bucketId == "image_cache_tls") {
            tlsBytes += sizeBytes
          } else {
            engineBytes += sizeBytes
          }
          if (isOrphanTmp) orphanTmpCount += 1
          if (isDuplicateLocalImg) duplicateImgCount += 1

          if (entries != null) {
            val relSuffix = runCatching { child.relativeTo(rootDir).path }.getOrDefault(name)
            entries.add(
              mapOf(
                "uri" to Uri.fromFile(child).toString(),
                "name" to name,
                "relativePath" to "cache/$dirName/$relSuffix",
                "bucketId" to bucketId,
                "sizeBytes" to sizeBytes,
                "modifiedAt" to modifiedAt,
                "isOrphanTmp" to isOrphanTmp,
                "isDuplicateLocalImg" to isDuplicateLocalImg,
              ),
            )
          }
        }
      }
    }

    for ((dirName, bucketId) in specs) {
      walk(File(cacheRoot, dirName), File(cacheRoot, dirName), dirName, bucketId, 0)
    }

    val result = linkedMapOf<String, Any?>(
      "totalBytes" to (tlsBytes + engineBytes),
      "totalFiles" to totalFiles,
      "tlsBytes" to tlsBytes,
      "engineBytes" to engineBytes,
      "orphanTmpCount" to orphanTmpCount,
      "duplicateImgCount" to duplicateImgCount,
    )
    if (entries != null) {
      result["entries"] = entries
    }
    return result
  }

  private fun buildErrorResult(
    error: Throwable,
    pinning: TrustPinningContext,
    includeBodyText: Boolean,
  ): Map<String, Any?> {
    val result = linkedMapOf<String, Any?>(
      "ok" to false,
      "status" to 0,
    )
    if (includeBodyText) {
      result["bodyText"] = ""
    }
    val rejected = pinning.rejected.getAndSet(null)
    if (rejected != null) {
      result["tlsUntrusted"] = true
      result["certFingerprint"] = rejected.fingerprint
      if (!rejected.subject.isNullOrBlank()) {
        result["certSubject"] = rejected.subject
      }
      result["errorCode"] = "TLS_UNTRUSTED"
      result["errorMessage"] = "Untrusted TLS certificate"
      return result
    }
    val code = when (error) {
      is UnknownHostException -> "DNS_FAILED"
      is SocketTimeoutException -> "TIMEOUT"
      is SSLException -> "TLS_ERROR"
      is java.net.ConnectException -> "CONNECTION_FAILED"
      else -> "NETWORK_ERROR"
    }
    result["errorCode"] = code
    result["errorMessage"] = error.message ?: error.javaClass.simpleName
    return result
  }

  private fun readResponseBody(conn: HttpURLConnection): String {
    val stream = if (conn.responseCode in 200..299) conn.inputStream else conn.errorStream
    return stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
  }

  private fun handleGetText(options: Map<String, Any?>): Map<String, Any?> {
    val urlStr = options["url"] as? String
    if (urlStr.isNullOrBlank()) {
      return mapOf(
        "ok" to false,
        "status" to 0,
        "bodyText" to "",
        "errorCode" to "INVALID_URL",
        "errorMessage" to "Invalid URL",
      )
    }
    val timeoutMs = ((options["timeoutMs"] as? Number)?.toInt() ?: 5_000).coerceIn(1_500, 120_000)
    val pinning = TrustPinningContext(options["pinnedSha256"] as? String)
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
        requestMethod = "GET"
        connectTimeout = timeoutMs
        readTimeout = timeoutMs
        useCaches = false
        val headers = options["headers"] as? Map<*, *>
        headers?.forEach { (k, v) ->
          if (k is String && v is String) {
            setRequestProperty(k, v)
          }
        }
      }
      pinning.configure(conn)
      val status = conn.responseCode
      val text = readResponseBody(conn)
      mapOf(
        "ok" to (status in 200..299),
        "status" to status,
        "bodyText" to text,
      )
    } catch (e: Throwable) {
      buildErrorResult(e, pinning, includeBodyText = true)
    } finally {
      conn?.disconnect()
    }
  }

  private fun handlePostForm(options: Map<String, Any?>): Map<String, Any?> {
    val urlStr = options["url"] as? String
    if (urlStr.isNullOrBlank()) {
      return mapOf(
        "ok" to false,
        "status" to 0,
        "bodyText" to "",
        "errorCode" to "INVALID_URL",
        "errorMessage" to "Invalid URL",
      )
    }
    val body = options["body"] as? String ?: ""
    val timeoutMs = ((options["timeoutMs"] as? Number)?.toInt() ?: 20_000).coerceIn(3_000, 120_000)
    val pinning = TrustPinningContext(options["pinnedSha256"] as? String)
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        connectTimeout = timeoutMs
        readTimeout = timeoutMs
        doOutput = true
        useCaches = false
        setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
        val headers = options["headers"] as? Map<*, *>
        headers?.forEach { (k, v) ->
          if (k is String && v is String) {
            setRequestProperty(k, v)
          }
        }
      }
      pinning.configure(conn)
      val payload = body.toByteArray(Charsets.UTF_8)
      conn.outputStream.use { it.write(payload) }
      val status = conn.responseCode
      val text = readResponseBody(conn)
      mapOf(
        "ok" to (status in 200..299),
        "status" to status,
        "bodyText" to text,
      )
    } catch (e: Throwable) {
      buildErrorResult(e, pinning, includeBodyText = true)
    } finally {
      conn?.disconnect()
    }
  }

  private fun openFileStream(rawUri: String): java.io.InputStream? {
    val ctx = appContext.reactContext
    if (rawUri.startsWith("content://") && ctx != null) {
      return ctx.contentResolver.openInputStream(Uri.parse(rawUri))
    }
    val path = if (rawUri.startsWith("file://")) Uri.parse(rawUri).path else rawUri
    if (path.isNullOrBlank()) return null
    val file = File(path)
    return if (file.exists()) FileInputStream(file) else null
  }

  private fun handleUploadMultipart(options: Map<String, Any?>): Map<String, Any?> {
    val urlStr = options["url"] as? String
    val fileFieldName = options["fileFieldName"] as? String
    val fileUri = options["fileUri"] as? String
    val fileName = options["fileName"] as? String
    if (urlStr.isNullOrBlank() || fileFieldName.isNullOrBlank() || fileUri.isNullOrBlank() || fileName.isNullOrBlank()) {
      return mapOf(
        "ok" to false,
        "status" to 0,
        "bodyText" to "",
        "errorCode" to "INVALID_FILE",
        "errorMessage" to "Invalid multipart options",
      )
    }
    val mimeType = (options["mimeType"] as? String)?.takeIf { it.isNotBlank() } ?: "application/octet-stream"
    val timeoutMs = ((options["timeoutMs"] as? Number)?.toInt() ?: 30_000).coerceIn(3_000, 120_000)
    val pinning = TrustPinningContext(options["pinnedSha256"] as? String)
    val fileStream = openFileStream(fileUri) ?: return mapOf(
      "ok" to false,
      "status" to 0,
      "bodyText" to "",
      "errorCode" to "FILE_READ_ERROR",
      "errorMessage" to "Unable to open file URI",
    )

    val boundary = "----AndyPhoneToolBoundary${UUID.randomUUID().toString().replace("-", "")}"
    var conn: HttpURLConnection? = null
    return try {
      val fileBytes = fileStream.use { it.readBytes() }
      conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        connectTimeout = timeoutMs
        readTimeout = timeoutMs
        doOutput = true
        useCaches = false
        setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
      }
      pinning.configure(conn)

      DataOutputStream(conn.outputStream).use { out ->
        val fields = options["fields"] as? List<*> ?: emptyList<Any>()
        for (entry in fields) {
          val pair = entry as? List<*> ?: continue
          if (pair.size < 2) continue
          val key = escapeMultipartValue(pair[0]?.toString() ?: "")
          val value = pair[1]?.toString() ?: ""
          out.writeBytes("--$boundary\r\n")
          out.write("Content-Disposition: form-data; name=\"$key\"\r\n\r\n".toByteArray(Charsets.UTF_8))
          out.write(value.toByteArray(Charsets.UTF_8))
          out.writeBytes("\r\n")
        }
        val safeField = escapeMultipartValue(fileFieldName)
        val safeName = escapeMultipartValue(fileName)
        out.writeBytes("--$boundary\r\n")
        out.write(
          "Content-Disposition: form-data; name=\"$safeField\"; filename=\"$safeName\"\r\n"
            .toByteArray(Charsets.UTF_8),
        )
        out.writeBytes("Content-Type: $mimeType\r\n\r\n")
        out.write(fileBytes)
        out.writeBytes("\r\n--$boundary--\r\n")
        out.flush()
      }

      val status = conn.responseCode
      val text = readResponseBody(conn)
      mapOf(
        "ok" to (status in 200..299),
        "status" to status,
        "bodyText" to text,
      )
    } catch (e: Throwable) {
      buildErrorResult(e, pinning, includeBodyText = true)
    } finally {
      conn?.disconnect()
    }
  }

  private fun handleDownloadToCache(options: Map<String, Any?>): Map<String, Any?> {
    val urlStr = options["url"] as? String
    if (urlStr.isNullOrBlank()) {
      return mapOf(
        "ok" to false,
        "status" to 0,
        "errorCode" to "INVALID_URL",
        "errorMessage" to "Invalid URL",
      )
    }
    val cacheRoot = appContext.reactContext?.cacheDir ?: return mapOf(
      "ok" to false,
      "status" to 0,
      "errorCode" to "CACHE_ERROR",
      "errorMessage" to "Cache directory unavailable",
    )
    val cacheDir = File(cacheRoot, "nas-tls-cache").apply { mkdirs() }
    val rawKey = (options["cacheKey"] as? String)?.trim()?.takeIf { it.isNotEmpty() } ?: urlStr
    val destFile = File(cacheDir, "${sha256HexCompact(rawKey)}.img")
    if (destFile.exists() && destFile.length() > 0L) {
      if (fileStartsWithPoisonedBytes(destFile)) {
        runCatching { destFile.delete() }
      } else {
        val now = System.currentTimeMillis()
        val modifiedAt = destFile.lastModified()
        if (modifiedAt <= 0L || (now - modifiedAt) > CACHE_HIT_LRU_TOUCH_MS) {
          runCatching { destFile.setLastModified(now) }
        }
        return mapOf(
          "ok" to true,
          "status" to 200,
          "fileUri" to Uri.fromFile(destFile).toString(),
        )
      }
    }

    val timeoutMs = ((options["timeoutMs"] as? Number)?.toInt() ?: 20_000).coerceIn(3_000, 120_000)
    val pinning = TrustPinningContext(options["pinnedSha256"] as? String)
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
        requestMethod = "GET"
        connectTimeout = timeoutMs
        readTimeout = timeoutMs
        useCaches = false
      }
      pinning.configure(conn)
      val status = conn.responseCode
      val contentType = conn.contentType
      if (status !in 200..299) {
        val (errBytes, errLen) = readSnippetFromStream(conn.errorStream)
        val snippet = sanitizeDiagnosticSnippet(errBytes, errLen, contentType)
        val ctPart = if (!contentType.isNullOrBlank()) " ct=$contentType" else ""
        val bodyPart = if (snippet.isNotEmpty()) " body=$snippet" else ""
        val errMap = linkedMapOf<String, Any?>(
          "ok" to false,
          "status" to status,
          "errorCode" to if (status > 0) "HTTP_$status" else "HTTP_ERROR",
          "errorMessage" to "HTTP $status$ctPart$bodyPart",
        )
        if (!contentType.isNullOrBlank()) {
          errMap["contentType"] = contentType
        }
        return errMap
      }
      if (isPoisonedImageContentType(contentType)) {
        val (bodyBytes, bodyLen) = readSnippetFromStream(conn.inputStream)
        val snippet = sanitizeDiagnosticSnippet(bodyBytes, bodyLen, contentType)
        val bodyPart = if (snippet.isNotEmpty()) " body=$snippet" else ""
        val errMap = linkedMapOf<String, Any?>(
          "ok" to false,
          "status" to status,
          "errorCode" to "INVALID_CONTENT_TYPE",
          "errorMessage" to "Rejected non-image Content-Type: ${contentType ?: "unknown"}$bodyPart",
        )
        if (!contentType.isNullOrBlank()) {
          errMap["contentType"] = contentType
        }
        return errMap
      }
      val tempFile = File(cacheDir, "${destFile.name}.tmp")
      var wroteBytes = 0L
      var poisoned = false
      var poisonedSnippet = ""
      conn.inputStream.use { input ->
        val sniff = ByteArray(512)
        var sniffed = 0
        while (sniffed < 64) {
          val n = input.read(sniff, sniffed, 64 - sniffed)
          if (n <= 0) break
          sniffed += n
        }
        if (sniffed <= 0) {
          val errMap = linkedMapOf<String, Any?>(
            "ok" to false,
            "status" to status,
            "errorCode" to "HTTP_EMPTY_BODY",
            "errorMessage" to "HTTP $status empty response body",
          )
          if (!contentType.isNullOrBlank()) {
            errMap["contentType"] = contentType
          }
          return errMap
        }
        if (looksLikePoisonedBody(sniff, sniffed)) {
          poisoned = true
          while (sniffed < sniff.size) {
            val n = input.read(sniff, sniffed, sniff.size - sniffed)
            if (n <= 0) break
            sniffed += n
          }
          poisonedSnippet = sanitizeDiagnosticSnippet(sniff, sniffed, contentType)
        } else {
          FileOutputStream(tempFile).use { output ->
            output.write(sniff, 0, sniffed)
            wroteBytes += sniffed.toLong()
            val buf = ByteArray(16 * 1024)
            while (true) {
              val read = input.read(buf)
              if (read <= 0) break
              output.write(buf, 0, read)
              wroteBytes += read.toLong()
            }
          }
        }
      }
      if (poisoned) {
        runCatching { tempFile.delete() }
        val bodyPart = if (poisonedSnippet.isNotEmpty()) " body=$poisonedSnippet" else ""
        val errMap = linkedMapOf<String, Any?>(
          "ok" to false,
          "status" to status,
          "errorCode" to "INVALID_CONTENT_TYPE",
          "errorMessage" to "Rejected JSON/HTML error body returned with HTTP $status$bodyPart",
        )
        if (!contentType.isNullOrBlank()) {
          errMap["contentType"] = contentType
        }
        return errMap
      }
      if (wroteBytes <= 0L) {
        runCatching { tempFile.delete() }
        val errMap = linkedMapOf<String, Any?>(
          "ok" to false,
          "status" to status,
          "errorCode" to "HTTP_EMPTY_BODY",
          "errorMessage" to "HTTP $status empty response body",
        )
        if (!contentType.isNullOrBlank()) {
          errMap["contentType"] = contentType
        }
        return errMap
      }
      if (!tempFile.renameTo(destFile)) {
        tempFile.copyTo(destFile, overwrite = true)
        tempFile.delete()
      }
      mapOf(
        "ok" to true,
        "status" to status,
        "fileUri" to Uri.fromFile(destFile).toString(),
      )
    } catch (e: Throwable) {
      buildErrorResult(e, pinning, includeBodyText = false)
    } finally {
      conn?.disconnect()
    }
  }
}
