import CoreLocation
import ExpoModulesCore
import Foundation

struct StageCoordRecord: Record {
  @Field
  var lat: Double = 0.0

  @Field
  var lon: Double = 0.0
}

struct StagePulseCoordRecord: Record {
  @Field
  var lat: Double = 0.0

  @Field
  var lon: Double = 0.0

  @Field
  var colorHex: String?
}

struct StageTrackPolylineRecord: Record {
  @Field
  var id: String = ""

  @Field
  var laneId: String = ""

  @Field
  var kind: String = "ground"

  @Field
  var colorHex: String = "#38BDF8"

  @Field
  var isPrimary: Bool = true

  @Field
  var isDimmed: Bool?

  @Field
  var distanceKm: Double?

  @Field
  var coords: [StageCoordRecord] = []
}

struct StageMarkerItemRecord: Record {
  @Field
  var id: String = ""

  @Field
  var stayNodeId: String = ""

  @Field
  var assetId: String = ""

  @Field
  var laneId: String = ""

  @Field
  var tier: String = "near_frame"

  @Field
  var lat: Double = 0.0

  @Field
  var lon: Double = 0.0

  @Field
  var title: String = ""

  @Field
  var subtitle: String?

  @Field
  var count: Int = 1

  @Field
  var deviceCount: Int = 1

  @Field
  var rating: Int = 0

  @Field
  var isInterpolated: Bool = false

  @Field
  var isSelected: Bool?

  @Field
  var isHighlighted: Bool?

  @Field
  var thumbUri: String?

  @Field
  var stackThumbUris: [String]?

  @Field
  var colorHex: String = "#38BDF8"
}

struct StageViewportInsetsRecord: Record {
  @Field
  var top: Double = 0.0

  @Field
  var left: Double = 0.0

  @Field
  var bottom: Double = 0.0

  @Field
  var right: Double = 0.0
}

struct StageCameraFramingRecord: Record {
  @Field
  var lat: Double = 0.0

  @Field
  var lon: Double = 0.0

  @Field
  var spanMeters: Double = 5000.0

  @Field
  var pitchDeg: Double?

  @Field
  var headingDeg: Double?

  @Field
  var durationMs: Double?

  @Field
  var holdMs: Double?
}

struct StageCameraTargetRecord: Record {
  @Field
  var lat: Double = 0.0

  @Field
  var lon: Double = 0.0

  @Field
  var spanMeters: Double = 5000.0

  @Field
  var pitchDeg: Double?

  @Field
  var headingDeg: Double?

  @Field
  var durationMs: Double?

  @Field
  var seq: Int?

  @Field
  var viaFraming: StageCameraFramingRecord?
}

struct StageGeocodeInputRecord: Record {
  @Field
  var key: String = ""

  @Field
  var lat: Double = 0.0

  @Field
  var lon: Double = 0.0
}

private actor NativeReverseGeocodeCache {
  static let shared = NativeReverseGeocodeCache()
  private var cache: [String: [String: String]] = [:]
  private let zhLocale = Locale(identifier: "zh_CN")

  func reverseGeocodeBatch(_ items: [StageGeocodeInputRecord]) async -> [[String: String]] {
    var results: [[String: String]] = []
    results.reserveCapacity(items.count)

    for item in items {
      guard item.lat.isFinite, item.lon.isFinite, abs(item.lat) <= 90, abs(item.lon) <= 180 else {
        continue
      }
      let gridKey = String(format: "%.3f,%.3f", item.lat, item.lon)
      if let cached = cache[gridKey] {
        var row = cached
        row["key"] = item.key
        results.append(row)
        continue
      }

      let location = CLLocation(latitude: item.lat, longitude: item.lon)
      let geocoder = CLGeocoder()
      let placemarks: [CLPlacemark]
      do {
        placemarks = try await geocoder.reverseGeocodeLocation(location, preferredLocale: zhLocale)
      } catch {
        continue
      }
      guard let placemark = placemarks.first else { continue }

      var entry: [String: String] = [:]
      if let city = placemark.locality ?? placemark.administrativeArea, !city.isEmpty {
        entry["city"] = city
      }
      if let district = placemark.subLocality, !district.isEmpty {
        entry["district"] = district
      }
      if let street = placemark.thoroughfare, !street.isEmpty {
        entry["street"] = street
      }
      if let poi = placemark.areasOfInterest?.first ?? placemark.inlandWater ?? placemark.name, !poi.isEmpty {
        entry["poi"] = poi
      }
      if cache.count >= 2_000 {
        cache.removeAll(keepingCapacity: true)
      }
      cache[gridKey] = entry
      var row = entry
      row["key"] = item.key
      results.append(row)
    }

    return results
  }
}

public final class PhotoMapStageModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PhotoMapStage")

    Function("isSupported") {
      true
    }

    AsyncFunction("reverseGeocodeBatch") { (items: [StageGeocodeInputRecord]) async -> [[String: String]] in
      await NativeReverseGeocodeCache.shared.reverseGeocodeBatch(items)
    }

    View(PhotoMapStageView.self) {
      Events(
        "onRegionChange",
        "onUserGestureInterrupt",
        "onMarkerPress",
        "onMarkerHoverChange",
        "onHardwareKeyEvent"
      )

      Prop("mapStyleMode") { (view: PhotoMapStageView, mode: String?) in
        view.setMapStyleMode(mode ?? "muted_dark")
      }

      Prop("is3DEnabled") { (view: PhotoMapStageView, enabled: Bool?) in
        view.setIs3DEnabled(enabled ?? false)
      }

      Prop("keyboardCaptureEnabled") { (view: PhotoMapStageView, enabled: Bool?) in
        view.setKeyboardCaptureEnabled(enabled ?? false)
      }

      Prop("safeViewportInsets") { (view: PhotoMapStageView, insets: StageViewportInsetsRecord?) in
        view.setSafeViewportInsets(insets)
      }

      Prop("polylines") { (view: PhotoMapStageView, polylines: [StageTrackPolylineRecord]?) in
        view.setPolylines(polylines ?? [])
      }

      Prop("markers") { (view: PhotoMapStageView, markers: [StageMarkerItemRecord]?) in
        view.setMarkers(markers ?? [])
      }

      Prop("pulseCoord") { (view: PhotoMapStageView, pulse: StagePulseCoordRecord?) in
        view.setPulseCoord(pulse)
      }

      Prop("cameraCommand") { (view: PhotoMapStageView, command: StageCameraTargetRecord?) in
        view.setCameraCommand(command)
      }

      AsyncFunction("setCameraTarget") { (view: PhotoMapStageView, target: StageCameraTargetRecord) in
        view.applyCameraTarget(target, checkDeclarativeSeq: false)
      }.runOnQueue(.main)
    }
  }
}
