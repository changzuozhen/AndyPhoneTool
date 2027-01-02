/**
 * 相册时空巡游（Photo Map Tour）领域模型与策略契约。
 * 纯 TypeScript、零 React Native / Expo 运行时依赖。
 */

export interface Wgs84Coord {
  lat: number;
  lon: number;
  alt?: number;
}

export interface Gcj02Coord {
  lat: number;
  lon: number;
  alt?: number;
}

export interface ProjectedCoord {
  lat: number;
  lon: number;
  alt?: number;
  coordSystem: 'wgs84' | 'gcj02';
}

export type CoordSourceKind =
  | 'exif'
  | 'interpolated_bridge'
  | 'interpolated_snap'
  | 'missing';

export type PhotoMapBrowseMode = 'single' | 'window' | 'album' | 'tracks' | 'cruise';

export type PhotoMapSourceKind = 'local' | 'synology' | 'demo';

/** key 为归一化相机型号，value 为偏移毫秒数 */
export type CameraTimeOffsetMap = Record<string, number>;

export interface RawTourAssetInput {
  id: string;
  source: PhotoMapSourceKind;
  mediaType: 'photo' | 'video';
  filename: string;
  uri: string;
  thumbUri?: string;
  previewUri?: string;
  width: number;
  height: number;
  takenAtMs: number;
  cameraModel?: string;
  exifTzOffset?: string;
  ownerUserId?: number;
  rating?: number;
  isScreenshot?: boolean;
  groupStem?: string;
  folderId?: number;
  synologyItemIds?: number[];
  wgs84?: Wgs84Coord;
  placeLabel?: string;
  cityLabel?: string;
  subtitle?: string;
  fileSize?: number;
  durationSec?: number;
}

export interface GeoTourPoint {
  assetId: string;
  source: PhotoMapSourceKind;
  mediaType: 'photo' | 'video';
  filename: string;
  uri: string;
  thumbUri?: string;
  previewUri?: string;
  width: number;
  height: number;
  takenAtMs: number;
  effectiveTimeMs: number;
  cameraModel?: string;
  isDedicatedCamera: boolean;
  ownerUserId?: number;
  rating: number;
  isScreenshot: boolean;
  groupStem?: string;
  folderId?: number;
  coordSource: CoordSourceKind;
  wgs84?: Wgs84Coord;
  placeLabel?: string;
  cityLabel?: string;
  subtitle?: string;
  laneId?: string;
  stayNodeId?: string;
  isMissingCoord: boolean;
}

export interface StayNode {
  id: string;
  laneId: string;
  centerWgs84: Wgs84Coord;
  radiusMeters: number;
  startMs: number;
  endMs: number;
  pointIds: string[];
  coverAssetId: string;
  deviceCount: number;
  ownerIds: number[];
  placeLabel?: string;
  cityLabel?: string;
  isHomeBase: boolean;
  hasInterpolated: boolean;
  maxRating: number;
}

export type TrackSegmentKind = 'ground' | 'flight_arc';

export interface TrackSegment {
  id: string;
  laneId: string;
  fromStayId: string;
  toStayId: string;
  kind: TrackSegmentKind;
  startMs: number;
  endMs: number;
  distanceKm: number;
  durationMs: number;
  speedKmh: number;
  waypoints: Wgs84Coord[];
}

export interface TrackLane {
  id: string;
  colorToken: string;
  label: string;
  startMs: number;
  endMs: number;
  stayNodeIds: string[];
  segmentIds: string[];
  pointCount: number;
  isPrimaryCandidate: boolean;
}

export interface ForkMergeEvent {
  id: string;
  kind: 'fork' | 'merge';
  atMs: number;
  anchorStayId: string;
  fromLaneId: string;
  toLaneId: string;
  gapDistanceKm: number;
}

export interface TripChapter {
  id: string;
  title: string;
  startMs: number;
  endMs: number;
  isHomeBaseCommute: boolean;
  pointCount: number;
  stayCount: number;
  distinctCities: string[];
  primaryLaneId: string;
  coverAssetId?: string;
}

export interface MapTourStrategyConfig {
  maxGroundSpeedKmh: number;
  minFlightDistanceKm: number;
  minFlightSilenceMs: number;
  flightReturnLookaheadMs: number;
  flightReturnRadiusKm: number;
  coTravelMergeRadiusMeters: number;
  stayRadiusMeters: number;
  stayMaxGapMs: number;
  maxInterpBridgeMs: number;
  maxInterpDistanceKm: number;
  maxInterpSnapMs: number;
  enableInterpolation: boolean;
  interpolateAllMissing: boolean;
  homeBaseMinShare: number;
  homeBaseMinDistinctDays: number;
  maxLodMarkers: number;
}

export const DEFAULT_MAP_TOUR_STRATEGY: MapTourStrategyConfig = {
  maxGroundSpeedKmh: 160,
  minFlightDistanceKm: 180,
  minFlightSilenceMs: 3_600_000,
  flightReturnLookaheadMs: 7_200_000,
  flightReturnRadiusKm: 50,
  coTravelMergeRadiusMeters: 300,
  stayRadiusMeters: 220,
  stayMaxGapMs: 14_400_000,
  maxInterpBridgeMs: 2_700_000,
  maxInterpDistanceKm: 60,
  maxInterpSnapMs: 900_000,
  enableInterpolation: true,
  interpolateAllMissing: false,
  homeBaseMinShare: 0.38,
  homeBaseMinDistinctDays: 3,
  maxLodMarkers: 48,
};

export interface TrackGraphResult {
  points: GeoTourPoint[];
  missingPoints: GeoTourPoint[];
  stayNodes: StayNode[];
  segments: TrackSegment[];
  lanes: TrackLane[];
  forkMergeEvents: ForkMergeEvent[];
  primaryLaneId: string;
  tMinMs: number;
  tMaxMs: number;
  cameraModels: string[];
  stats: {
    totalInputCount: number;
    exifCount: number;
    interpolatedCount: number;
    missingCount: number;
  };
}

export interface MapViewportRegion {
  centerLat: number;
  centerLon: number;
  spanMeters: number;
  latDelta?: number;
  lonDelta?: number;
}

export type LodZoomTier = 'far_cluster' | 'mid_stack' | 'near_frame';

export interface LodMarkerItem {
  id: string;
  stayNodeId: string;
  assetId: string;
  laneId: string;
  tier: LodZoomTier;
  coord: ProjectedCoord;
  title: string;
  subtitle?: string;
  count: number;
  deviceCount: number;
  rating: number;
  isInterpolated: boolean;
  thumbUri?: string;
  takenAtMs: number;
  stackThumbUris?: string[];
}

export interface SubTrackRadarInfo {
  laneId: string;
  label: string;
  colorToken: string;
  activeStayId: string;
  placeLabel: string;
  distanceToPrimaryKm: number;
  latestAssetId: string;
  latestThumbUri?: string;
  forkedAtMs: number;
  atMs: number;
}

export type CruiseKeyframeKind =
  | 'stay_dwell'
  | 'ground_move'
  | 'night_skip'
  | 'flight_hop';

export interface CruiseScheduleStep {
  id: string;
  kind: CruiseKeyframeKind;
  laneId: string;
  startMs: number;
  endMs: number;
  durationPlaybackMs: number;
  anchorStayId?: string;
  focusAssetIds: string[];
  targetCoord: ProjectedCoord;
  spanMeters: number;
  pitchDeg: number;
  headingDeg: number;
  label: string;
}

export interface GeoTourPrefs {
  lastSource: PhotoMapSourceKind;
  browseMode: PhotoMapBrowseMode;
  onlyThreeStarPlus: boolean;
  enableInterpolation: boolean;
  showInterpolatedMarkers: boolean;
  interpolateAllMissing: boolean;
  onlyTripChapters: boolean;
  mapStyleMode: 'muted_dark' | 'hybrid';
  is3DEnabled: boolean;
  updatedAt: number;
}

export interface PhotoMapDiagSnapshot {
  source: PhotoMapSourceKind;
  browseMode: PhotoMapBrowseMode;
  onlyThreeStarPlus: boolean;
  interpolationEnabled: boolean;
  totalAssets: number;
  resolvedExifCount: number;
  interpolatedCount: number;
  missingCount: number;
  stayNodeCount: number;
  trackLaneCount: number;
  forkMergeCount: number;
  lodRenderedCount: number;
  indexHitRate: number;
  lastScanMs: number;
}
