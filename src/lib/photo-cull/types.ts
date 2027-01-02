/**
 * 相册滑卡整理（Phoom 风格）领域类型定义：
 * 统一抽象本机相册（MediaLibrary / PhotoKit）与群晖 NAS 相册（Synology Photos）。
 */

export type PhotoSourceKind = 'local' | 'synology' | 'demo';

export type SynologyPhotosSpace = 'shared' | 'personal';

export type NasBrowseMode = 'timeline' | 'folder' | 'album';

export type NasRatingFilter = 'unrated' | 'all' | 'one_star';

export interface NasFolderEntry {
  id: number;
  name: string;
  parentId: number;
}

export interface NasBreadcrumbNode {
  id: number;
  name: string;
  path: string;
}

export interface NasAlbumEntry {
  id: number;
  name: string;
  itemCount: number;
  passphrase?: string;
  type?: string;
  shared?: boolean;
  sharedWithMe?: boolean;
}

export type CullScopeId =
  | 'all'
  | 'blindbox30'
  | 'screenshots'
  | 'videos'
  | 'bursts'
  | 'nas_folder';

export type CullSortOrder = 'newest' | 'oldest';

export type CullGestureMode = 'four_way' | 'phoom_up';

export type ReviewFilterId =
  | 'all'
  | 'trash'
  | 'keep'
  | 'favorite'
  | 'album'
  | 'star'
  | 'star_1'
  | 'star_2'
  | 'star_3'
  | 'star_4'
  | 'star_5';

export type CullDecision = 'keep' | 'trash' | 'favorite' | 'skip';

export interface FocusPoint {
  x: number;
  y: number;
  label?: string;
}

export interface SynologyGroupFileMember {
  id: number;
  filename: string;
  filesize: number;
  rating?: number;
  ownerUserId?: number;
}

export interface NasThumbReadyState {
  sm?: string;
  m?: string;
  xl?: string;
  unitId?: number;
}

export interface CullAsset {
  id: string;
  source: PhotoSourceKind;
  mediaType: 'photo' | 'video';
  filename: string;
  uri: string;
  thumbUri?: string;
  previewUri?: string;
  thumbFallbackUris?: string[];
  previewFallbackUris?: string[];
  thumbReadyState?: NasThumbReadyState;
  videoStreamUrl?: string;
  videoDownloadUrl?: string;
  folderId?: number;
  width: number;
  height: number;
  createdAt: number;
  fileSize: number;
  fileSizeEstimated?: boolean;
  durationSec?: number;
  isScreenshot?: boolean;
  groupStem?: string;
  sidecarBadges?: string[];
  synologyItemIds?: number[];
  synologyFiles?: SynologyGroupFileMember[];
  ownerUserId?: number;
  rating?: number;
  burstGroupId?: string;
  burstIndex?: number;
  burstTotal?: number;
  focusPoint?: FocusPoint;
  subtitle?: string;
}

export interface NasCleanupGroupItem {
  assetId: string;
  asset: CullAsset;
  space: SynologyPhotosSpace;
  title: string;
  subtitle: string;
  itemIds: number[];
  files: SynologyGroupFileMember[];
  totalBytes: number;
  siblingConflict?: 'none' | 'zero_star' | 'high_star';
  isOtherOwner?: boolean;
  isCrossUserPersonal?: boolean;
}

export interface NasCleanupManifest {
  groups: NasCleanupGroupItem[];
  groupCount: number;
  totalFileCount: number;
  totalBytes: number;
}

export interface CameraReviewPreset {
  id: string;
  name: string;
  space: SynologyPhotosSpace;
  folderPath: string;
  enableStemGrouping: boolean;
  defaultFilter: NasRatingFilter;
  starOnlyGuard: boolean;
  timeAnchorId?: string | null;
  pinned?: boolean;
  updatedAt?: number;
  deletedAt?: number;
}

export interface CullSessionContext {
  source: PhotoSourceKind;
  scope: CullScopeId;
  monthKey?: string | null;
  nasSpace: SynologyPhotosSpace;
  nasBrowseMode: NasBrowseMode;
  nasFolder?: { id?: number; path: string } | null;
  nasAlbum?: NasAlbumEntry | null;
  nasRatingFilter: NasRatingFilter;
  activePresetId?: string | null;
}

export interface CullResumeBookmark {
  scopeKey: string;
  title: string;
  source: PhotoSourceKind;
  anchorAssetId: string;
  anchorCreatedAt: number;
  currentIndex: number;
  totalAtSave: number;
  loadedOffset: number;
  windowStartOffset?: number;
  rawAnchorOffset?: number;
  knownTotalCount?: number;
  sessionSkippedIds: string[];
  updatedAt: number;
}

export interface RecentNasScopeEntry {
  key: string;
  label: string;
  space: SynologyPhotosSpace;
  browseMode: 'folder' | 'album';
  folder?: { id?: number; path: string } | null;
  album?: NasAlbumEntry | null;
  updatedAt: number;
}

export interface PhotoCullPrefs {
  gestureMode: CullGestureMode;
  sortOrder: CullSortOrder;
  activePresetId?: string | null;
  nasSpace?: SynologyPhotosSpace;
  autoSyncNasRatings?: boolean;
  lastSession?: CullSessionContext | null;
  lastNasSession?: CullSessionContext | null;
  lastSessionUpdatedAt?: number;
}

export interface QuickCapsule {
  id: string;
  label: string;
  icon: string;
  actionKind: 'album' | 'synology_star';
  targetAlbumName?: string;
  starRating?: number;
  decision: CullDecision;
  accentColor: string;
}

export interface PendingMutation {
  assetId: string;
  asset: CullAsset;
  decision: CullDecision;
  targetAlbumName?: string;
  starRating?: number;
  createdAt: number;
  scopeKey?: string;
  space?: SynologyPhotosSpace;
  folderId?: number;
  albumId?: number;
}

export type HistoryActionKind = 'decide' | 'rescue' | 'retag';

export interface HistoryEntry {
  kind: HistoryActionKind;
  source?: PhotoSourceKind;
  batchId?: string;
  assetId: string;
  assetFilename: string;
  prevIndex: number;
  prevDecision?: CullDecision;
  prevAssetRating?: number;
  prevSessionSkipped?: boolean;
  decision?: CullDecision;
  capsuleLabel?: string;
  targetAlbumName?: string;
  starRating?: number;
  prevPending: PendingMutation | null;
  newPending: PendingMutation | null;
}

export interface CullDeckState {
  assets: CullAsset[];
  currentIndex: number;
  reviewedIds: Record<string, CullDecision>;
  pendingMutations: Record<string, PendingMutation>;
  sessionSkippedIds: string[];
  history: HistoryEntry[];
  zoomLocked: boolean;
  zoomScale: number;
}

export interface MonthSliceSummary {
  key: string;
  label: string;
  total: number;
  unreviewed: number;
}

export interface SynologyRawItem {
  id: number;
  filename: string;
  filesize: number;
  time: number;
  type: 'photo' | 'video' | 'live' | string;
  thumbnailUri: string;
  previewUri?: string;
  thumbFallbackUris?: string[];
  previewFallbackUris?: string[];
  thumbReadyState?: NasThumbReadyState;
  durationSec?: number;
  width?: number;
  height?: number;
  rating?: number;
  focusPoint?: FocusPoint;
  folderId?: number;
  folderPath?: string;
  ownerUserId?: number;
}

export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DetectedFace {
  index: number;
  box: NormalizedRect;
  center: { x: number; y: number };
  eyeCenter?: { x: number; y: number };
  leftEyeOpenScore?: number;
  rightEyeOpenScore?: number;
  yawDeg?: number;
  rollDeg?: number;
  blinkSuspected: boolean;
  confidence: number;
}

export interface FaceDetectionResult {
  assetId: string;
  imageWidth: number;
  imageHeight: number;
  faces: DetectedFace[];
  durationMs: number;
  precision?: 'coarse' | 'full';
  failed?: boolean;
}

export type ZoomLockMode = 'off' | 'face_track' | 'fixed_2_4' | 'fixed_3_6';
