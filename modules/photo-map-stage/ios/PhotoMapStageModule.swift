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

public final class PhotoMapStageModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PhotoMapStage")

    Function("isSupported") {
      true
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
