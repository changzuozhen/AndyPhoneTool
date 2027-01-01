package expo.modules.visionfacedetector

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.face.Face
import com.google.mlkit.vision.face.FaceDetection
import com.google.mlkit.vision.face.FaceDetectorOptions
import com.google.mlkit.vision.face.FaceLandmark
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

private const val MIN_FACE_AREA_RATIO = 0.0005
private const val MIN_FACE_SHORT_SIDE_PX = 28.0
private const val BLINK_MIN_FACE_SHORT_SIDE_PX = 42.0
private const val BLINK_MAX_ABS_YAW_DEG = 45.0
private const val BLINK_PROFILE_NEAR_EYE_YAW_DEG = 25.0
private const val OPEN_PROB_BLINK_THRESHOLD = 0.32
private const val SORT_X_TIE_EPSILON = 0.04

class VisionFaceDetectorModule : Module() {
  private val detector by lazy {
    val options = FaceDetectorOptions.Builder()
      .setPerformanceMode(FaceDetectorOptions.PERFORMANCE_MODE_FAST)
      .setLandmarkMode(FaceDetectorOptions.LANDMARK_MODE_ALL)
      .setClassificationMode(FaceDetectorOptions.CLASSIFICATION_MODE_ALL)
      .setMinFaceSize(0.03f)
      .build()
    FaceDetection.getClient(options)
  }

  private val fastBoxDetector by lazy {
    val options = FaceDetectorOptions.Builder()
      .setPerformanceMode(FaceDetectorOptions.PERFORMANCE_MODE_FAST)
      .setLandmarkMode(FaceDetectorOptions.LANDMARK_MODE_NONE)
      .setClassificationMode(FaceDetectorOptions.CLASSIFICATION_MODE_NONE)
      .setMinFaceSize(0.03f)
      .build()
    FaceDetection.getClient(options)
  }

  override fun definition() = ModuleDefinition {
    Name("VisionFaceDetector")

    Function("isSupported") {
      true
    }

    AsyncFunction("detectFacesAsync") { options: Map<String, Any?>, promise: Promise ->
      val assetId = (options["assetId"] as? String) ?: ""
      val fileUri = options["fileUri"] as? String
      val localIdentifier = options["localIdentifier"] as? String
      val maxDimension = ((options["maxDimension"] as? Number)?.toInt() ?: 1280).coerceIn(320, 2048)
      val fastBoxesOnly = (options["fastBoxesOnly"] as? Boolean) ?: false
      val effectiveMaxDim = if (fastBoxesOnly) min(maxDimension, 640) else maxDimension
      val precision = if (fastBoxesOnly) "coarse" else "full"
      val startedAt = System.nanoTime()

      val rawTarget = fileUri?.takeIf { it.isNotBlank() } ?: localIdentifier?.takeIf { it.isNotBlank() }
      if (rawTarget == null) {
        promise.resolve(emptyResult(assetId, 0, 0, startedAt, precision, failed = true))
        return@AsyncFunction
      }

      val bitmap = loadOrientedBitmap(rawTarget, effectiveMaxDim)
      if (bitmap == null) {
        promise.resolve(emptyResult(assetId, 0, 0, startedAt, precision, failed = true))
        return@AsyncFunction
      }

      val imgW = bitmap.width.coerceAtLeast(1)
      val imgH = bitmap.height.coerceAtLeast(1)
      val inputImage = InputImage.fromBitmap(bitmap, 0)
      val activeDetector = if (fastBoxesOnly) fastBoxDetector else detector

      activeDetector.process(inputImage)
        .addOnSuccessListener { faces ->
          val parsed = parseAndSortFaces(faces, imgW, imgH, fastBoxesOnly)
          val elapsedMs = ((System.nanoTime() - startedAt) / 1_000_000L).toInt().coerceAtLeast(0)
          promise.resolve(
            mapOf(
              "assetId" to assetId,
              "imageWidth" to imgW,
              "imageHeight" to imgH,
              "faces" to parsed,
              "durationMs" to elapsedMs,
              "precision" to precision,
            ),
          )
        }
        .addOnFailureListener {
          promise.resolve(emptyResult(assetId, imgW, imgH, startedAt, precision, failed = true))
        }
    }
  }

  private fun emptyResult(
    assetId: String,
    width: Int,
    height: Int,
    startedAtNs: Long,
    precision: String = "full",
    failed: Boolean = false,
  ): Map<String, Any> {
    val elapsedMs = ((System.nanoTime() - startedAtNs) / 1_000_000L).toInt().coerceAtLeast(0)
    val result = mutableMapOf<String, Any>(
      "assetId" to assetId,
      "imageWidth" to width,
      "imageHeight" to height,
      "faces" to emptyList<Map<String, Any>>(),
      "durationMs" to elapsedMs,
      "precision" to precision,
    )
    if (failed) {
      result["failed"] = true
    }
    return result
  }

  private fun openStream(rawUri: String): InputStream? {
    val ctx = appContext.reactContext
    if (rawUri.startsWith("content://") && ctx != null) {
      return ctx.contentResolver.openInputStream(Uri.parse(rawUri))
    }
    val path = if (rawUri.startsWith("file://")) Uri.parse(rawUri).path else rawUri
    if (path.isNullOrBlank()) return null
    val file = File(path)
    return if (file.exists()) FileInputStream(file) else null
  }

  private fun readExifOrientation(rawUri: String): Int {
    return try {
      openStream(rawUri)?.use { stream ->
        ExifInterface(stream).getAttributeInt(
          ExifInterface.TAG_ORIENTATION,
          ExifInterface.ORIENTATION_NORMAL,
        )
      } ?: ExifInterface.ORIENTATION_NORMAL
    } catch (_: Throwable) {
      ExifInterface.ORIENTATION_NORMAL
    }
  }

  private fun loadOrientedBitmap(rawUri: String, maxDimension: Int): Bitmap? {
    return try {
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      openStream(rawUri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
      if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

      var sampleSize = 1
      val longSide = max(bounds.outWidth, bounds.outHeight)
      while (longSide / sampleSize > maxDimension * 2) {
        sampleSize *= 2
      }

      val decodeOpts = BitmapFactory.Options().apply {
        inSampleSize = sampleSize
        inPreferredConfig = Bitmap.Config.ARGB_8888
      }
      val decoded = openStream(rawUri)?.use { BitmapFactory.decodeStream(it, null, decodeOpts) }
        ?: return null

      val exifOrient = readExifOrientation(rawUri)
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

      val currMax = max(decoded.width, decoded.height)
      if (currMax > maxDimension) {
        val ratio = maxDimension.toFloat() / currMax.toFloat()
        matrix.postScale(ratio, ratio)
      }

      if (matrix.isIdentity) {
        decoded
      } else {
        val transformed = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
        if (transformed !== decoded) {
          decoded.recycle()
        }
        transformed
      }
    } catch (_: Throwable) {
      null
    }
  }

  private fun clamp01(value: Double): Double =
    if (!value.isFinite()) 0.0 else min(1.0, max(0.0, value))

  private fun parseAndSortFaces(
    faces: List<Face>,
    imgW: Int,
    imgH: Int,
    fastBoxesOnly: Boolean = false,
  ): List<Map<String, Any>> {
    val w = imgW.toDouble().coerceAtLeast(1.0)
    val h = imgH.toDouble().coerceAtLeast(1.0)

    data class RawEntry(
      val dict: MutableMap<String, Any>,
      val centerX: Double,
      val centerY: Double,
    )

    val entries = mutableListOf<RawEntry>()
    for (face in faces) {
      val rect = face.boundingBox
      val boxX = clamp01(rect.left / w)
      val boxY = clamp01(rect.top / h)
      val boxW = clamp01(rect.width() / w)
      val boxH = clamp01(rect.height() / h)
      val areaRatio = boxW * boxH
      val shortSidePx = min(boxW * w, boxH * h)
      if (areaRatio < MIN_FACE_AREA_RATIO || shortSidePx < MIN_FACE_SHORT_SIDE_PX) {
        continue
      }

      val centerX = clamp01(boxX + boxW * 0.5)
      val centerY = clamp01(boxY + boxH * 0.5)
      val yawDeg = face.headEulerAngleY.toDouble()
      val rollDeg = face.headEulerAngleZ.toDouble()

      if (fastBoxesOnly) {
        val eyeCenter = mapOf(
          "x" to centerX,
          "y" to clamp01(boxY + boxH * 0.38),
        )
        val dict = mutableMapOf<String, Any>(
          "box" to mapOf(
            "x" to boxX,
            "y" to boxY,
            "width" to boxW,
            "height" to boxH,
          ),
          "center" to mapOf(
            "x" to centerX,
            "y" to centerY,
          ),
          "eyeCenter" to eyeCenter,
          "yawDeg" to yawDeg,
          "rollDeg" to rollDeg,
          "blinkSuspected" to false,
          "confidence" to 0.95,
        )
        entries.add(RawEntry(dict = dict, centerX = centerX, centerY = centerY))
        continue
      }

      val leftEyePt = face.getLandmark(FaceLandmark.LEFT_EYE)?.position
      val rightEyePt = face.getLandmark(FaceLandmark.RIGHT_EYE)?.position
      val eyeCenter: Map<String, Double>? = when {
        leftEyePt != null && rightEyePt != null -> mapOf(
          "x" to clamp01(((leftEyePt.x + rightEyePt.x) * 0.5) / w),
          "y" to clamp01(((leftEyePt.y + rightEyePt.y) * 0.5) / h),
        )
        leftEyePt != null -> mapOf(
          "x" to clamp01(leftEyePt.x / w),
          "y" to clamp01(leftEyePt.y / h),
        )
        rightEyePt != null -> mapOf(
          "x" to clamp01(rightEyePt.x / w),
          "y" to clamp01(rightEyePt.y / h),
        )
        else -> null
      }

      val leftOpen = face.leftEyeOpenProbability?.toDouble()?.takeIf { it in 0.0..1.0 }
      val rightOpen = face.rightEyeOpenProbability?.toDouble()?.takeIf { it in 0.0..1.0 }
      val absYaw = abs(yawDeg)

      var blinkSuspected = false
      if (shortSidePx >= BLINK_MIN_FACE_SHORT_SIDE_PX && absYaw <= BLINK_MAX_ABS_YAW_DEG) {
        if (absYaw > BLINK_PROFILE_NEAR_EYE_YAW_DEG) {
          val nearOpen = if (yawDeg > 0.0) leftOpen ?: rightOpen else rightOpen ?: leftOpen
          if (nearOpen != null && nearOpen < OPEN_PROB_BLINK_THRESHOLD) {
            blinkSuspected = true
          }
        } else {
          if ((leftOpen != null && leftOpen < OPEN_PROB_BLINK_THRESHOLD) ||
            (rightOpen != null && rightOpen < OPEN_PROB_BLINK_THRESHOLD)
          ) {
            blinkSuspected = true
          }
        }
      }

      val dict = mutableMapOf<String, Any>(
        "box" to mapOf(
          "x" to boxX,
          "y" to boxY,
          "width" to boxW,
          "height" to boxH,
        ),
        "center" to mapOf(
          "x" to centerX,
          "y" to centerY,
        ),
        "yawDeg" to yawDeg,
        "rollDeg" to rollDeg,
        "blinkSuspected" to blinkSuspected,
        "confidence" to 0.95,
      )
      if (eyeCenter != null) {
        dict["eyeCenter"] = eyeCenter
      }
      if (leftOpen != null) {
        dict["leftEyeOpenScore"] = leftOpen
      }
      if (rightOpen != null) {
        dict["rightEyeOpenScore"] = rightOpen
      }
      entries.add(RawEntry(dict = dict, centerX = centerX, centerY = centerY))
    }

    entries.sortWith { a, b ->
      val dx = a.centerX - b.centerX
      if (abs(dx) >= SORT_X_TIE_EPSILON) {
        dx.compareTo(0.0)
      } else {
        a.centerY.compareTo(b.centerY)
      }
    }

    return entries.mapIndexed { idx, item ->
      item.dict["index"] = idx + 1
      item.dict
    }
  }
}
