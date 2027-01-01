package expo.modules.nastlsclient

import android.content.Intent
import android.net.Uri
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

    val specs = if (tlsOnly) {
      listOf("nas-tls-cache" to "image_cache_tls")
    } else {
      listOf(
        "nas-tls-cache" to "image_cache_tls",
        "com.hackemist.SDImageCache" to "image_cache_engine",
        "image_manager_disk_cache" to "image_cache_engine",
      )
    }

    var tlsBytes = 0L
    var engineBytes = 0L
    var totalFiles = 0
    var orphanTmpCount = 0
    var duplicateImgCount = 0
    val entries = if (includeEntries) mutableListOf<Map<String, Any?>>() else null

    fun walk(dir: File, rootDir: File, dirName: String, bucketId: String, depth: Int) {
      if (depth > 4 || !dir.exists() || !dir.isDirectory) return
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
      return mapOf(
        "ok" to true,
        "status" to 200,
        "fileUri" to Uri.fromFile(destFile).toString(),
      )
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
      if (status !in 200..299) {
        return mapOf(
          "ok" to false,
          "status" to status,
          "errorCode" to "HTTP_ERROR",
          "errorMessage" to "HTTP $status",
        )
      }
      val tempFile = File(cacheDir, "${destFile.name}.tmp")
      conn.inputStream.use { input ->
        FileOutputStream(tempFile).use { output ->
          input.copyTo(output)
        }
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
