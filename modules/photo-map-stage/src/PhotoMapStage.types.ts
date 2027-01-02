import type { StyleProp, ViewStyle } from 'react-native';

export interface StageCoord {
  lat: number;
  lon: number;
}

export type StageTrackKind = 'ground' | 'flight_arc';

export interface StageTrackPolyline {
  id: string;
  laneId: string;
  kind: 'ground' | 'flight_arc';
  colorHex: string;
  isPrimary: boolean;
  isDimmed?: boolean;
  distanceKm?: number;
  coords: StageCoord[];
}

export type StageMarkerTier = 'far_cluster' | 'mid_stack' | 'near_frame';

export interface StageMarkerItem {
  id: string;
  stayNodeId: string;
  assetId: string;
  laneId: string;
  tier: 'far_cluster' | 'mid_stack' | 'near_frame';
  lat: number;
  lon: number;
  title: string;
  subtitle?: string;
  count: number;
  deviceCount: number;
  rating: number;
  isInterpolated: boolean;
  isSelected?: boolean;
  isHighlighted?: boolean;
  thumbUri?: string;
  stackThumbUris?: string[];
  colorHex: string;
}

export interface StageViewportInsets {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

export interface StageCameraFramingStep {
  lat: number;
  lon: number;
  spanMeters: number;
  pitchDeg?: number;
  headingDeg?: number;
  durationMs?: number;
  holdMs?: number;
}

export interface StageCameraTarget {
  lat: number;
  lon: number;
  spanMeters: number;
  pitchDeg?: number;
  headingDeg?: number;
  durationMs?: number;
  seq?: number;
  viaFraming?: StageCameraFramingStep;
}

export interface StageRegionChangeEvent {
  centerLat: number;
  centerLon: number;
  spanMeters: number;
  latDelta: number;
  lonDelta: number;
}

export interface StageMarkerEvent {
  id: string;
  stayNodeId: string;
  assetId: string;
  laneId: string;
}

export interface StageHoverEvent {
  id: string | null;
  assetId: string | null;
  laneId: string | null;
}

export interface StageHardwareKeyEvent {
  key: string;
  phase: 'down' | 'up';
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  repeat: boolean;
}

export type StageMapStyleMode = 'muted_dark' | 'hybrid';
export type StagePulseCoord = StageCoord & { colorHex?: string };

export interface PhotoMapStageProps {
  style?: StyleProp<ViewStyle>;
  mapStyleMode?: 'muted_dark' | 'hybrid';
  is3DEnabled?: boolean;
  keyboardCaptureEnabled?: boolean;
  safeViewportInsets?: StageViewportInsets;
  polylines?: StageTrackPolyline[];
  markers?: StageMarkerItem[];
  pulseCoord?: (StageCoord & { colorHex?: string }) | null;
  cameraCommand?: StageCameraTarget | null;
  onRegionChange?: (event: { nativeEvent: StageRegionChangeEvent }) => void;
  onUserGestureInterrupt?: (event: { nativeEvent: { reason: string } }) => void;
  onMarkerPress?: (event: { nativeEvent: StageMarkerEvent }) => void;
  onMarkerHoverChange?: (event: { nativeEvent: StageHoverEvent }) => void;
  onHardwareKeyEvent?: (event: { nativeEvent: StageHardwareKeyEvent }) => void;
}

export interface StageGeocodeRequestItem {
  key: string;
  lat: number;
  lon: number;
}

export interface StageGeocodeResultItem {
  key: string;
  city?: string;
  district?: string;
  street?: string;
  poi?: string;
}

export interface PhotoMapStageHandle {
  setCameraTarget: (target: StageCameraTarget) => void;
}
