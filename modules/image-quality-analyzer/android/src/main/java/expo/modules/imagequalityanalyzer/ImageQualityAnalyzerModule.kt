package expo.modules.imagequalityanalyzer

import android.content.ContentUris
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.Process
import android.provider.MediaStore
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import kotlin.math.ceil
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.roundToInt

private const val DEFAULT_MAX_DIMENSION = 1024
private const val MIN_MAX_DIMENSION = 128
private const val MAX_MAX_DIMENSION = 2048
private const val REGION_TARGET_MAX_DIMENSION = 256
private const val CLIP_HIGH_LUMA_THRESHOLD = 250
private const val CLIP_LOW_LUMA_THRESHOLD = 5
private const val LUMA_WEIGHT_R = 0.299f
private const val LUMA_WEIGHT_G = 0.587f
private const val LUMA_WEIGHT_B = 0.114f
private const val NIMA_MODELS_DIR_NAME = "nima-models"
private const val NIMA_TECHNICAL_FILE = "nima_technical.tflite"
private const val NIMA_AESTHETIC_FILE = "nima_aesthetic.tflite"
private const val NIMA_INPUT_SIZE = 224
private const val SHA256_BUFFER_BYTES = 64 * 1024

private data class NormalizedRegion(
  val x: Double,
  val y: Double,
  val width: Double,
  val height: Double,
)

private data class LumaAnalysis(
  val sharpness: Double,
  val clipHigh: Double,
  val clipLow: Double,
  val meanLuma: Double,
)

class ImageQualityAnalyzerModule : Module() {
  private val workerExecutor = Executors.newFixedThreadPool(2) { runnable ->
    Thread({
      Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
      runnable.run()
    }, "andy-quality-analyzer").apply {
      isDaemon = true
    }
  }

  override fun definition() = ModuleDefinition {
    Name("ImageQualityAnalyzer")

    Function("isSupported") {
      true
    }

    Function("isAestheticsSupported") {
      false
    }

    Function("invalidateNimaCache") {
      nimaRunner.invalidate()
    }

    AsyncFunction("computeFileSha256Async") { fileUri: String, promise: Promise ->
      try {
        workerExecutor.execute {
          handleComputeSha256(fileUri, promise)
        }
      } catch (e: RejectedExecutionException) {
        promise.reject(
          "IMAGE_QUALITY_EXECUTOR_ERROR",
          "Image quality analyzer executor is unavailable.",
          e,
        )
      }
    }

    AsyncFunction("compileNimaModelAsync") { sourceUri: String, _destDirUri: String, promise: Promise ->
      // Android LiteRT/TFLite models do not require ahead-of-time CoreML compilation.
      promise.resolve(sourceUri)
    }

    AsyncFunction("analyzeQualityAsync") { options: Map<String, Any?>, promise: Promise ->
      val assetId = (options["assetId"] as? String) ?: ""
      val fileUri = (options["fileUri"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
      val localIdentifier = (options["localIdentifier"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
      val maxDimension = ((options["maxDimension"] as? Number)?.toInt() ?: DEFAULT_MAX_DIMENSION)
        .coerceIn(MIN_MAX_DIMENSION, MAX_MAX_DIMENSION)
      val regions = parseRegions(options["regions"])
      val engines = (options["engines"] as? List<*>)
        ?.mapNotNull { it as? String }
        ?.toSet()
        ?: emptySet()
      val wantNima = engines.contains("nima")

      if (fileUri == null && localIdentifier == null) {
        promise.reject(
          "IMAGE_QUALITY_INPUT_ERROR",
          "Either fileUri or localIdentifier must be provided.",
          null,
        )
        return@AsyncFunction
      }

      try {
        workerExecutor.execute {
          handleAnalyzeQuality(
            assetId = assetId,
            fileUri = fileUri,
            localIdentifier = localIdentifier,
            maxDimension = maxDimension,
            regions = regions,
            wantNima = wantNima,
            promise = promise,
          )
        }
      } catch (e: RejectedExecutionException) {
        promise.reject(
          "IMAGE_QUALITY_EXECUTOR_ERROR",
          "Image quality analyzer executor is unavailable.",
          e,
        )
      }
    }

    OnDestroy {
      nimaRunner.invalidate()
      workerExecutor.shutdownNow()
    }
  }

  private val nimaRunner = NimaReflectiveRunner()

  private fun handleComputeSha256(rawUri: String, promise: Promise) {
    try {
      val trimmed = rawUri.trim()
      val path = when {
        trimmed.startsWith("file://") -> Uri.parse(trimmed).path
        trimmed.startsWith("/") -> trimmed
        else -> null
      }
      if (path.isNullOrBlank()) {
        promise.reject("ERR_INVALID_ARGUMENT", "Unsupported fileUri for SHA-256 computation.", null)
        return
      }
      val file = File(path)
      if (!file.exists() || !file.isFile) {
        promise.reject("ERR_ASSET_NOT_FOUND", "Target file does not exist for SHA-256 computation.", null)
        return
      }
      val digest = MessageDigest.getInstance("SHA-256")
      val buffer = ByteArray(SHA256_BUFFER_BYTES)
      FileInputStream(file).use { input ->
        while (true) {
          val read = input.read(buffer)
          if (read <= 0) break
          digest.update(buffer, 0, read)
        }
      }
      val hex = digest.digest().joinToString("") { "%02x".format(it) }
      promise.resolve(hex)
    } catch (t: Throwable) {
      promise.reject("ERR_HASH_FAILED", t.message ?: "Failed to compute SHA-256.", t)
    }
  }

  private fun handleAnalyzeQuality(
    assetId: String,
    fileUri: String?,
    localIdentifier: String?,
    maxDimension: Int,
    regions: List<NormalizedRegion>,
    wantNima: Boolean,
    promise: Promise,
  ) {
    val startedAtNs = System.nanoTime()
    var bitmapToRecycle: Bitmap? = null
    try {
      val loadedBitmap = fileUri?.let { loadOrientedBitmap(it, maxDimension) }
        ?: localIdentifier?.let { loadOrientedBitmap(it, maxDimension) }

      if (loadedBitmap == null) {
        promise.reject(
          "IMAGE_QUALITY_DECODE_ERROR",
          "Failed to decode image for quality analysis.",
          null,
        )
        return
      }
      bitmapToRecycle = loadedBitmap

      val globalAnalysis = analyzeBitmapLumaAndSharpness(loadedBitmap)
      val regionSharpness = computeRegionSharpnessList(loadedBitmap, regions)
      val nimaPayload = if (wantNima) {
        appContext.reactContext?.filesDir?.let { filesDir ->
          nimaRunner.evaluate(filesDir, loadedBitmap, regions)
        }
      } else {
        null
      }
      val elapsedMs = ((System.nanoTime() - startedAtNs) / 1_000_000L).toInt().coerceAtLeast(0)

      val payload = mutableMapOf<String, Any>(
        "assetId" to assetId,
        "globalSharpness" to globalAnalysis.sharpness,
        "regionSharpness" to regionSharpness,
        "clipHigh" to globalAnalysis.clipHigh,
        "clipLow" to globalAnalysis.clipLow,
        "meanLuma" to globalAnalysis.meanLuma,
        "durationMs" to elapsedMs,
      )
      if (nimaPayload != null) {
        payload["nima"] = nimaPayload
      }
      promise.resolve(payload)
    } catch (oom: OutOfMemoryError) {
      promise.reject(
        "IMAGE_QUALITY_OOM_ERROR",
        "Out of memory while analyzing image quality.",
        oom,
      )
    } catch (t: Throwable) {
      promise.reject(
        "IMAGE_QUALITY_ERROR",
        t.message ?: t.javaClass.simpleName,
        t,
      )
    } finally {
      if (bitmapToRecycle != null && !bitmapToRecycle.isRecycled) {
        bitmapToRecycle.recycle()
      }
    }
  }

  private fun parseRegions(raw: Any?): List<NormalizedRegion> {
    val list = raw as? List<*> ?: return emptyList()
    val result = ArrayList<NormalizedRegion>(list.size)
    for (item in list) {
      val map = item as? Map<*, *> ?: continue
      val x = (map["x"] as? Number)?.toDouble() ?: Double.NaN
      val y = (map["y"] as? Number)?.toDouble() ?: Double.NaN
      val width = (map["width"] as? Number)?.toDouble() ?: Double.NaN
      val height = (map["height"] as? Number)?.toDouble() ?: Double.NaN
      result.add(NormalizedRegion(x = x, y = y, width = width, height = height))
    }
    return result
  }

  private fun openStream(rawSource: String): InputStream? {
    val ctx = appContext.reactContext
    if (rawSource.startsWith("content://")) {
      return ctx?.contentResolver?.openInputStream(Uri.parse(rawSource))
    }
    if (rawSource.startsWith("file://")) {
      val path = Uri.parse(rawSource).path
      if (path.isNullOrBlank()) return null
      val file = File(path)
      return if (file.exists() && file.isFile) FileInputStream(file) else null
    }
    if (rawSource.startsWith("/")) {
      val file = File(rawSource)
      return if (file.exists() && file.isFile) FileInputStream(file) else null
    }
    val numericId = rawSource.toLongOrNull()
    if (numericId != null && numericId > 0L && ctx != null) {
      val contentUri = ContentUris.withAppendedId(
        MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
        numericId,
      )
      return ctx.contentResolver.openInputStream(contentUri)
    }
    return null
  }

  private fun readExifOrientation(rawSource: String): Int {
    return try {
      openStream(rawSource)?.use { stream ->
        ExifInterface(stream).getAttributeInt(
          ExifInterface.TAG_ORIENTATION,
          ExifInterface.ORIENTATION_NORMAL,
        )
      } ?: ExifInterface.ORIENTATION_NORMAL
    } catch (_: Throwable) {
      ExifInterface.ORIENTATION_NORMAL
    }
  }

  private fun loadOrientedBitmap(rawSource: String, maxDimension: Int): Bitmap? {
    var decoded: Bitmap? = null
    return try {
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      val boundsOpened = openStream(rawSource)?.use { stream ->
        BitmapFactory.decodeStream(stream, null, bounds)
        true
      } ?: false
      if (!boundsOpened || bounds.outWidth <= 0 || bounds.outHeight <= 0) {
        return null
      }

      var sampleSize = 1
      val longSide = max(bounds.outWidth, bounds.outHeight)
      while (longSide / sampleSize > maxDimension * 2) {
        sampleSize *= 2
      }

      val decodeOpts = BitmapFactory.Options().apply {
        inSampleSize = sampleSize
        inPreferredConfig = Bitmap.Config.ARGB_8888
      }
      val rawBitmap = openStream(rawSource)?.use { stream ->
        BitmapFactory.decodeStream(stream, null, decodeOpts)
      } ?: return null
      decoded = rawBitmap

      val exifOrient = readExifOrientation(rawSource)
      val matrix = Matrix()
      when (exifOrient) {
        ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
        ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
        ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
        ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.postScale(-1f, 1f)
        ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.postScale(1f, -1f)
        ExifInterface.ORIENTATION_TRANSPOSE -> {
          matrix.postRotate(90f)
          matrix.postScale(-1f, 1f)
        }
        ExifInterface.ORIENTATION_TRANSVERSE -> {
          matrix.postRotate(270f)
          matrix.postScale(-1f, 1f)
        }
      }

      val currMax = max(rawBitmap.width, rawBitmap.height)
      if (currMax > maxDimension) {
        val ratio = maxDimension.toFloat() / currMax.toFloat()
        matrix.postScale(ratio, ratio)
      }

      if (matrix.isIdentity) {
        decoded = null
        rawBitmap
      } else {
        val transformed = Bitmap.createBitmap(
          rawBitmap,
          0,
          0,
          rawBitmap.width,
          rawBitmap.height,
          matrix,
          true,
        )
        if (transformed !== rawBitmap) {
          rawBitmap.recycle()
        }
        decoded = null
        transformed
      }
    } catch (_: Throwable) {
      if (decoded != null && !decoded.isRecycled) {
        decoded.recycle()
      }
      null
    }
  }

  private fun analyzeBitmapLumaAndSharpness(bitmap: Bitmap): LumaAnalysis {
    val width = bitmap.width
    val height = bitmap.height
    if (width <= 0 || height <= 0) {
      return LumaAnalysis(sharpness = 0.0, clipHigh = 0.0, clipLow = 0.0, meanLuma = 0.0)
    }

    val pixelCount = width * height
    val gray = FloatArray(pixelCount)
    val rowBuffer = IntArray(width)
    var clipHighCount = 0L
    var clipLowCount = 0L
    var lumaSum = 0.0

    for (y in 0 until height) {
      bitmap.getPixels(rowBuffer, 0, width, 0, y, width, 1)
      val rowOffset = y * width
      for (x in 0 until width) {
        val pixel = rowBuffer[x]
        val r = (pixel ushr 16) and 0xFF
        val g = (pixel ushr 8) and 0xFF
        val b = pixel and 0xFF
        val luma = LUMA_WEIGHT_R * r + LUMA_WEIGHT_G * g + LUMA_WEIGHT_B * b
        gray[rowOffset + x] = luma
        lumaSum += luma.toDouble()

        val lumaByte = luma.roundToInt().coerceIn(0, 255)
        if (lumaByte >= CLIP_HIGH_LUMA_THRESHOLD) {
          clipHighCount++
        }
        if (lumaByte <= CLIP_LOW_LUMA_THRESHOLD) {
          clipLowCount++
        }
      }
    }

    val total = pixelCount.toDouble()
    val clipHigh = (clipHighCount.toDouble() / total).coerceIn(0.0, 1.0)
    val clipLow = (clipLowCount.toDouble() / total).coerceIn(0.0, 1.0)
    val meanLuma = (lumaSum / (total * 255.0)).coerceIn(0.0, 1.0)
    val sharpness = computeLaplacianVariance(gray, width, height)

    return LumaAnalysis(
      sharpness = sharpness,
      clipHigh = clipHigh,
      clipLow = clipLow,
      meanLuma = meanLuma,
    )
  }

  private fun computeRegionSharpnessList(
    bitmap: Bitmap,
    regions: List<NormalizedRegion>,
  ): List<Double> {
    if (regions.isEmpty()) return emptyList()

    val imgWidth = bitmap.width
    val imgHeight = bitmap.height
    val results = ArrayList<Double>(regions.size)

    for (region in regions) {
      if (!region.x.isFinite() || !region.y.isFinite() ||
        !region.width.isFinite() || !region.height.isFinite() ||
        region.width <= 0.0 || region.height <= 0.0
      ) {
        results.add(0.0)
        continue
      }

      val leftNorm = region.x.coerceIn(0.0, 1.0)
      val topNorm = region.y.coerceIn(0.0, 1.0)
      val rightNorm = (region.x + region.width).coerceIn(0.0, 1.0)
      val bottomNorm = (region.y + region.height).coerceIn(0.0, 1.0)

      if (rightNorm <= leftNorm || bottomNorm <= topNorm) {
        results.add(0.0)
        continue
      }

      val pxLeft = floor(leftNorm * imgWidth).toInt().coerceIn(0, imgWidth - 1)
      val pxTop = floor(topNorm * imgHeight).toInt().coerceIn(0, imgHeight - 1)
      val pxRight = ceil(rightNorm * imgWidth).toInt().coerceIn(pxLeft, imgWidth)
      val pxBottom = ceil(bottomNorm * imgHeight).toInt().coerceIn(pxTop, imgHeight)
      val cropWidth = pxRight - pxLeft
      val cropHeight = pxBottom - pxTop

      if (cropWidth < 3 || cropHeight < 3) {
        results.add(0.0)
        continue
      }

      var cropped: Bitmap? = null
      var scaled: Bitmap? = null
      try {
        cropped = Bitmap.createBitmap(bitmap, pxLeft, pxTop, cropWidth, cropHeight)
        val cropLongSide = max(cropWidth, cropHeight)
        val targetBitmap = if (cropLongSide > REGION_TARGET_MAX_DIMENSION) {
          val ratio = REGION_TARGET_MAX_DIMENSION.toFloat() / cropLongSide.toFloat()
          val scaledW = max(1, (cropWidth * ratio).roundToInt())
          val scaledH = max(1, (cropHeight * ratio).roundToInt())
          scaled = Bitmap.createScaledBitmap(cropped, scaledW, scaledH, true)
          scaled
        } else {
          cropped
        }
        results.add(computeBitmapLaplacianVariance(targetBitmap))
      } catch (_: Throwable) {
        results.add(0.0)
      } finally {
        if (scaled != null && scaled !== cropped && !scaled.isRecycled) {
          scaled.recycle()
        }
        if (cropped != null && cropped !== bitmap && !cropped.isRecycled) {
          cropped.recycle()
        }
      }
    }

    return results
  }

  private fun computeBitmapLaplacianVariance(bitmap: Bitmap): Double {
    val width = bitmap.width
    val height = bitmap.height
    if (width < 3 || height < 3) return 0.0

    val gray = FloatArray(width * height)
    val rowBuffer = IntArray(width)
    for (y in 0 until height) {
      bitmap.getPixels(rowBuffer, 0, width, 0, y, width, 1)
      val rowOffset = y * width
      for (x in 0 until width) {
        val pixel = rowBuffer[x]
        val r = (pixel ushr 16) and 0xFF
        val g = (pixel ushr 8) and 0xFF
        val b = pixel and 0xFF
        gray[rowOffset + x] = LUMA_WEIGHT_R * r + LUMA_WEIGHT_G * g + LUMA_WEIGHT_B * b
      }
    }
    return computeLaplacianVariance(gray, width, height)
  }

  private fun computeLaplacianVariance(gray: FloatArray, width: Int, height: Int): Double {
    if (width < 3 || height < 3) return 0.0

    var sum = 0.0
    var sumSq = 0.0
    var count = 0L
    val maxY = height - 1
    val maxX = width - 1

    for (y in 1 until maxY) {
      val rowOffset = y * width
      val topOffset = rowOffset - width
      val bottomOffset = rowOffset + width
      for (x in 1 until maxX) {
        val idx = rowOffset + x
        val value = (
          gray[topOffset + x] +
            gray[bottomOffset + x] +
            gray[idx - 1] +
            gray[idx + 1] -
            4f * gray[idx]
          ).toDouble()
        sum += value
        sumSq += value * value
        count++
      }
    }

    if (count <= 0L) return 0.0
    val mean = sum / count.toDouble()
    val variance = (sumSq / count.toDouble()) - (mean * mean)
    return if (variance.isFinite() && variance > 0.0) variance else 0.0
  }
}

/**
 * Optional reflective LiteRT / TFLite interpreter loader.
 * Adds zero compile-time dependency and zero APK bloat; silently returns null when
 * no interpreter runtime is bundled or when model files are absent in sandbox.
 */
private class NimaReflectiveRunner {
  private class CachedInterpreter(
    val instance: Any,
    val runMethod: java.lang.reflect.Method,
    val closeMethod: java.lang.reflect.Method?,
    val lastModified: Long,
  )

  private val lock = Any()
  private var technicalCached: CachedInterpreter? = null
  private var aestheticCached: CachedInterpreter? = null
  private var interpreterClassChecked = false
  private var interpreterClass: Class<*>? = null

  fun invalidate() {
    synchronized(lock) {
      closeQuietly(technicalCached)
      closeQuietly(aestheticCached)
      technicalCached = null
      aestheticCached = null
    }
  }

  private fun closeQuietly(entry: CachedInterpreter?) {
    if (entry == null) return
    try {
      entry.closeMethod?.invoke(entry.instance)
    } catch (_: Throwable) {
      // ignore close errors
    }
  }

  private fun resolveInterpreterClass(): Class<*>? {
    if (interpreterClassChecked) return interpreterClass
    interpreterClassChecked = true
    val candidates = listOf(
      "org.tensorflow.lite.Interpreter",
      "com.google.ai.edge.litert.Interpreter",
    )
    for (name in candidates) {
      try {
        interpreterClass = Class.forName(name)
        break
      } catch (_: Throwable) {
        // runtime not installed
      }
    }
    return interpreterClass
  }

  private fun getOrLoad(file: File, isTechnical: Boolean): CachedInterpreter? {
    if (!file.exists() || !file.isFile) {
      if (isTechnical) {
        closeQuietly(technicalCached)
        technicalCached = null
      } else {
        closeQuietly(aestheticCached)
        aestheticCached = null
      }
      return null
    }
    val existing = if (isTechnical) technicalCached else aestheticCached
    val lastMod = file.lastModified()
    if (existing != null && existing.lastModified == lastMod) {
      return existing
    }
    val cls = resolveInterpreterClass() ?: return null
    return try {
      closeQuietly(existing)
      val ctor = cls.getConstructor(File::class.java)
      val instance = ctor.newInstance(file)
      val runMethod = cls.getMethod("run", Any::class.java, Any::class.java)
      val closeMethod = try {
        cls.getMethod("close")
      } catch (_: Throwable) {
        null
      }
      val loaded = CachedInterpreter(instance, runMethod, closeMethod, lastMod)
      if (isTechnical) {
        technicalCached = loaded
      } else {
        aestheticCached = loaded
      }
      loaded
    } catch (_: Throwable) {
      null
    }
  }

  private fun bitmapToInputBuffer(bitmap: Bitmap): ByteBuffer {
    val scaled = if (bitmap.width == NIMA_INPUT_SIZE && bitmap.height == NIMA_INPUT_SIZE) {
      bitmap
    } else {
      Bitmap.createScaledBitmap(bitmap, NIMA_INPUT_SIZE, NIMA_INPUT_SIZE, true)
    }
    val buffer = ByteBuffer.allocateDirect(4 * NIMA_INPUT_SIZE * NIMA_INPUT_SIZE * 3)
      .order(ByteOrder.nativeOrder())
    val pixels = IntArray(NIMA_INPUT_SIZE * NIMA_INPUT_SIZE)
    scaled.getPixels(pixels, 0, NIMA_INPUT_SIZE, 0, 0, NIMA_INPUT_SIZE, NIMA_INPUT_SIZE)
    if (scaled !== bitmap && !scaled.isRecycled) {
      scaled.recycle()
    }
    for (pixel in pixels) {
      val r = ((pixel ushr 16) and 0xFF).toFloat()
      val g = ((pixel ushr 8) and 0xFF).toFloat()
      val b = (pixel and 0xFF).toFloat()
      buffer.putFloat((r - 127.5f) / 127.5f)
      buffer.putFloat((g - 127.5f) / 127.5f)
      buffer.putFloat((b - 127.5f) / 127.5f)
    }
    buffer.rewind()
    return buffer
  }

  private fun runSingle(cached: CachedInterpreter, bitmap: Bitmap): Double? {
    return try {
      val input = bitmapToInputBuffer(bitmap)
      val output = Array(1) { FloatArray(10) }
      cached.runMethod.invoke(cached.instance, input, output)
      computeExpectedScore(output[0])
    } catch (_: Throwable) {
      null
    }
  }

  private fun computeExpectedScore(raw: FloatArray): Double? {
    if (raw.size != 10) return null
    val vals = DoubleArray(10) { raw[it].toDouble() }
    if (vals.any { !it.isFinite() }) return null
    val allNonNeg = vals.all { it >= 0.0 }
    val sum = vals.sum()
    val probs = if (allNonNeg && sum > 0.98 && sum < 1.02) {
      DoubleArray(10) { vals[it] / sum }
    } else {
      val maxLogit = vals.maxOrNull() ?: return null
      val exps = DoubleArray(10) { exp(vals[it] - maxLogit) }
      val expSum = exps.sum()
      if (!expSum.isFinite() || expSum <= 0.0) return null
      DoubleArray(10) { exps[it] / expSum }
    }
    var expected = 0.0
    for (i in 0 until 10) {
      expected += (i + 1).toDouble() * probs[i]
    }
    return if (expected.isFinite()) expected.coerceIn(1.0, 10.0) else null
  }

  fun evaluate(
    filesDir: File,
    bitmap: Bitmap,
    regions: List<NormalizedRegion>,
  ): Map<String, Any>? {
    val cls = resolveInterpreterClass() ?: return null
    if (cls.name.isEmpty()) return null
    val modelsDir = File(filesDir, NIMA_MODELS_DIR_NAME)
    val techFile = File(modelsDir, NIMA_TECHNICAL_FILE)
    val aesFile = File(modelsDir, NIMA_AESTHETIC_FILE)
    if (!techFile.exists() || !aesFile.exists()) return null

    val (tech, aes) = synchronized(lock) {
      Pair(getOrLoad(techFile, true), getOrLoad(aesFile, false))
    }
    if (tech == null || aes == null) return null

    val technical = runSingle(tech, bitmap) ?: return null
    val aesthetic = runSingle(aes, bitmap) ?: return null
    val result = mutableMapOf<String, Any>(
      "technical" to technical,
      "aesthetic" to aesthetic,
    )

    if (regions.isNotEmpty()) {
      val imgW = bitmap.width
      val imgH = bitmap.height
      val regionScores = ArrayList<Double>(regions.size)
      var allOk = true
      for (region in regions) {
        val rx = region.x.coerceIn(0.0, 1.0)
        val ry = region.y.coerceIn(0.0, 1.0)
        val rw = region.width.coerceAtLeast(0.0).coerceAtMost(1.0 - rx)
        val rh = region.height.coerceAtLeast(0.0).coerceAtMost(1.0 - ry)
        val x0 = floor(rx * imgW).toInt().coerceIn(0, imgW - 1)
        val y0 = floor(ry * imgH).toInt().coerceIn(0, imgH - 1)
        val x1 = ceil((rx + rw) * imgW).toInt().coerceIn(x0, imgW)
        val y1 = ceil((ry + rh) * imgH).toInt().coerceIn(y0, imgH)
        if (x1 - x0 < 3 || y1 - y0 < 3) {
          allOk = false
          break
        }
        var crop: Bitmap? = null
        try {
          crop = Bitmap.createBitmap(bitmap, x0, y0, x1 - x0, y1 - y0)
          val score = runSingle(tech, crop)
          if (score == null) {
            allOk = false
            break
          }
          regionScores.add(score)
        } finally {
          if (crop != null && crop !== bitmap && !crop.isRecycled) {
            crop.recycle()
          }
        }
      }
      if (allOk && regionScores.size == regions.size) {
        result["regionTechnical"] = regionScores
      }
    }

    return result
  }
}
