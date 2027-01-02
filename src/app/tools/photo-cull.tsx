/**
 * 光筛 · 相册滑卡整理（Phoom 风格重构版）：
 * - Collections 整理台：未整理主卡 + 排序切换 + 智能分类分组列表 + 月份切片 + 快捷相册 Monogram 预览
 * - 全屏沉浸滑卡台：四向快筛 / Phoom 上滑删双模式、背景卡与底栏按钮 60/120fps 跟手联动、照片下方单行等宽元数据、二层底栏 + 实时待删角标胶囊
 * - 待结算复查网格：分类筛选 Tab + 3 列暗房网格 + 大图预览弹窗（防误救回）+ Phoom 批量多选救回
 * - 完整保留：Reanimated worklet 缩放状态机、一键撤销与 AsyncStorage 对账、NAS 登录弹窗 1:1 键盘工具栏
 */
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { type Href, Stack, useFocusEffect, useRouter } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  BackHandler,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { DeviceHandoffModal } from '@/components/handoff/DeviceHandoffModal';
import { NasLogoutConfirmModal } from '@/components/NasLoginStatusCards';
import { NasConnectionLoginModal } from '@/components/synology/NasConnectionLoginModal';
import {
  DeckCompletionSummaryCard,
} from '@/components/photo-cull/views/DeckCompletionSummaryCard';
import { PhotoCullHomeView } from '@/components/photo-cull/views/PhotoCullHomeView';
import { PhotoCullReviewView } from '@/components/photo-cull/views/PhotoCullReviewView';
import {
  LiquidGlassContainer,
  LiquidGlassSurface,
} from '@/components/ui';
import { AssetPreviewModal } from '@/components/photo-cull/AssetPreviewModal';
import { BurstFilmstrip } from '@/components/photo-cull/BurstFilmstrip';
import { CameraPresetModal } from '@/components/photo-cull/CameraPresetModal';
import {
  CullAuditStageModal,
  type RetagTarget,
} from '@/components/photo-cull/CullAuditStageModal';
import { CullGestureGuideOverlay } from '@/components/photo-cull/CullGestureGuideOverlay';
import { DeckDisplaySheet } from '@/components/photo-cull/DeckDisplaySheet';
import { DeckExitConfirmSheet } from '@/components/photo-cull/DeckExitConfirmSheet';
import {
  DeckProgressGridModal,
  type CloudSyncStatusDisplay,
} from '@/components/photo-cull/DeckProgressGridModal';
import { CompareReviewStage } from '@/components/photo-cull/CompareReviewStage';
import { FaceInspectFloatingPill } from '@/components/photo-cull/FaceInspectFloatingPill';
import { GlobalOneStarCenterModal } from '@/components/photo-cull/GlobalOneStarCenterModal';
import { NasDuplicateCleanupModal } from '@/components/photo-cull/NasDuplicateCleanupModal';
import { NasOneStarCleanupModal } from '@/components/photo-cull/NasOneStarCleanupModal';
import { NasScopeBrowserModal } from '@/components/photo-cull/NasScopeBrowserModal';
import {
  PhotoInfoOverlay,
  PinnedExifHudStrip,
} from '@/components/photo-cull/PhotoInfoOverlay';
import ImageQualityAnalyzer from 'image-quality-analyzer';
import { QuickTagDock } from '@/components/photo-cull/QuickTagDock';
import { QualityScanSheet } from '@/components/photo-cull/QualityScanSheet';
import { SuspectTriageModal } from '@/components/photo-cull/SuspectTriageModal';
import { TimeAnchorBadge } from '@/components/photo-cull/TimeAnchorBadge';
import { TimeAnchorModal } from '@/components/photo-cull/TimeAnchorModal';
import {
  SwipeDeckCard,
  type LockedViewportSnapshot,
  type SwipeDeckCardHandle,
} from '@/components/photo-cull/SwipeDeckCard';
import { ZoomMinimap } from '@/components/photo-cull/ZoomMinimap';
import { photoCullStyles as styles } from '@/components/photo-cull/styles';
import { AppLayout, AppTheme } from '@/constants/theme';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import {
  logActionEvent,
  logErrorEvent,
} from '@/lib/diagnostics/appLogger';
import { appDebugRegistry } from '@/lib/diagnostics/debugBridgeRuntime';
import { useFloatingDebugPreferences } from '@/lib/diagnostics/debugPreferences';
import {
  copyDiagnosticReportToClipboard,
  exportDiagnosticLogFile,
} from '@/lib/diagnostics/diagnosticExport';
import {
  buildAllAnnotatedEntries,
  buildDeckCompletionSummaryModel,
  buildEffectiveReviewedMap,
  computeAnnotatedTabCounts,
  computeLocalCommitMutations,
  computeMonthSlices,
  computePendingTabCounts,
  computeScopeCounts,
  countTopUndoBatchSize,
  createInitialDeckState,
  cullDeckReducer,
  cycleZoomLockMode,
  type DeckCompletionActionId,
  DEFAULT_FAVORITE_ALBUM,
  type DeckQuickFilterMode,
  extractStageTwoCleanupNasAssets,
  filterAssetsByScope,
  filterNasAssetsByRating,
  filterPendingByTab,
  findNextFilteredIndex,
  formatAssetMetaLine,
  formatCompactSize,
  formatCompactUndoAction,
  formatLastActionLabel,
  formatNasStarLabel,
  getDeckQuickFilterLabel,
  isCrossUserPersonalAsset,
  matchesAnnotatedReviewFilter,
  matchesDeckQuickFilter,
  matchesPendingScopeFilter,
  mergePaginatedAssets,
  type NasStarCounts,
  partitionNasPendingForRatingSync,
  reconcileLocalPersistedReviewedIds,
  reconcileNasCleanupCandidates,
  reconcileReviewedIds,
  resolveAssetReviewBadge,
  resolveBurstGroupRejectOthersIds,
  resolveCurrentAssetMark,
  resolveNasThumbConcurrency,
  resolvePostDecisionFilteredIndex,
  runWithConcurrencyLimit,
  type AnnotatedReviewEntry,
} from '@/lib/photo-cull/cullEngine';
import {
  usePhotoCullReviewScanner,
  type ReviewNasAnnotatedState,
} from '@/lib/photo-cull/hooks/usePhotoCullReviewScanner';
import {
  analyzePoolCrossPageDuplicates,
  analyzeReviewListDuplicates,
} from '@/lib/photo-cull/duplicateDiagnostics';
import type { DuplicateScanScope } from '@/lib/photo-cull/duplicateScanRuntime';
import {
  buildCompactCullContextBackup,
  buildCullScopeBookmarkKey,
  buildNasPendingServerKey,
  COMPACT_CULL_CONTEXT_BACKUP_V1_KEY,
  deleteCameraPresetWithTombstone,
  hydratePhotoCullStorage,
  LOCAL_REVIEWED_V2_KEY,
  mergeHydratedWithCompactBackup,
  parseCompactCullContextBackup,
  removeResumeBookmark,
  resolvePostLoginNasScope,
  resolveResumeDeckIndex,
  saveCameraPresetsV1,
  saveCameraPresetTombstonesV1,
  saveLocalPendingV2,
  saveLocalReviewedV2,
  savePhotoCullPrefsV1,
  saveRecentNasScopesV1,
  saveResumeBookmarksV1,
  saveSynoPendingV2,
  sortCameraPresets,
  togglePinCameraPreset,
  upsertCameraPreset,
  upsertRecentNasScope,
  upsertResumeBookmark,
} from '@/lib/photo-cull/cullPersistence';
import {
  computeCullAnnotationBreakdown,
  formatDeckExitQueuePill,
  formatDeckTopPositionPill,
  type DeckExitQueueIconRole,
} from '@/lib/photo-cull/cullProgressMetrics';
import type { HandoffApplySummary } from '@/lib/handoff/handoffRuntime';
import {
  pullAndMergeNasCullSync,
  pushLocalNasCullShard,
  recordLocalSynoPendingTombstones,
  resolveAutoJumpDecisionWithPersistence,
  subscribeNasCullSyncPulled,
  type PullAndMergeNasCullSyncResult,
} from '@/lib/photo-cull/nasCullSyncRuntime';
import type { RemoteBookmarkCandidate } from '@/lib/photo-cull/nasCullSync';
import {
  computeDirectSeekWindowOffset,
  estimateBookmarkRawAnchorOffset,
  formatDeckProgressDisplay,
} from '@/lib/photo-cull/progressGridModel';
import {
  DEMO_QUALITY_ANALYSIS_MAP,
  getDemoFaceDetectionResult,
  loadDemoAssets,
} from '@/lib/photo-cull/demoProvider';
import {
  clearQualityScanCheckpoint,
  ensureQualityIndexHydrated,
  getAllPersistedQualityEntriesSnapshot,
  loadQualityFalsePositiveIds,
  loadQualityScanCheckpoint,
  markQualityFalsePositive,
} from '@/lib/photo-cull/qualityIndexStore';
import {
  inspectNimaModelsStatus,
  loadQualityEnginePref,
  saveQualityEnginePref,
  subscribeNimaModelsStatus,
  subscribeQualityEnginePref,
} from '@/lib/photo-cull/nimaModelStore';
import {
  createIdleQualityScanProgress,
  createQualityScanRunner,
  type QualityScanBatchSize,
  type QualityScanProgress,
  type QualityScanRunner,
} from '@/lib/photo-cull/qualityScanRuntime';
import {
  computeBurstGroupRankings,
  evaluateAssetQuality,
  getSuspectReasonLabel,
  type QualityAssessment,
  type QualityEngineMode,
  type QualityMetricsInput,
} from '@/lib/photo-cull/qualityScoring';
import {
  buildNormalizedSuspectEntries,
  buildQualityScanScopeSummary,
  planSafeBurstKeepBest,
  resolveScanTargetWindow,
  type NormalizedSuspectEntry,
  type QualityScanRangeMode,
  type QualityScanScopeSummary,
} from '@/lib/photo-cull/suspectQueueModel';
import {
  FaceDetectionLruQueue,
  planFaceDetectionWindowOffsets,
} from '@/lib/photo-cull/faceDetectionQueue';
import { buildAssetFaceFingerprint } from '@/lib/photo-cull/faceIndexPolicy';
import {
  clearPersistedFaceIndex,
  ensureFaceIndexHydrated,
  flushPersistedFaceIndexSync,
  getPersistedFaceResult,
  recordPersistedFaceResult,
  registerFaceMemoryCacheResetHook,
} from '@/lib/photo-cull/faceIndexStore';
import {
  computeFaceFocusTransform,
  cycleFaceIndex,
  matchFaceAcrossFrames,
} from '@/lib/photo-cull/faceZoomMath';
import {
  type GestureGuideTab,
  hasSeenDeckGestureGuide,
  hasSeenFaceInspectGuide,
  markDeckGestureGuideSeen,
  markFaceInspectGuideSeen,
  resolveInitialGuideTab,
  shouldAutoShowFaceInspectGuide,
} from '@/lib/photo-cull/gestureGuideModel';
import {
  configureCullImageCachesOnce,
  createSlidingWindowPrefetchController,
  getCachedQuickImageCacheUsage,
  measureQuickImageCacheUsageAsync,
  type QuickImageCacheUsage,
  type SlidingWindowPrefetchController,
} from '@/lib/photo-cull/imageCacheManager';
import { inferStepDirection } from '@/lib/photo-cull/slidingWindowPrefetch';
import {
  computeAdaptiveStageLayout,
  computeZoomMinimapPlacement,
  DOCK_RIGHT_RAIL_MIN_WIDTH,
  DOCK_RIGHT_RAIL_RATIO,
  RIGHT_RAIL_WIDTH,
  ZOOM_MINIMAP_TRIGGER_SCALE,
  type DockPlacement,
  type FilmstripLayoutMode,
  type ZoomMinimapCorner,
  type ZoomMinimapPlacement,
} from '@/lib/photo-cull/adaptiveStageLayout';
import {
  DEFAULT_DECK_DISPLAY_CONFIG,
  applyDeckLayoutPreset,
  patchDeckDisplayConfig,
  resolveEffectiveImageFit,
  type DeckDisplayConfig,
  type DeckLayoutPresetId,
} from '@/lib/photo-cull/deckDisplayModel';
import {
  DEFAULT_TIME_ANCHOR_CONFIG,
  computeCalendarElapsed,
  deleteTimeAnchor,
  resolveEffectiveTimeAnchor,
  upsertTimeAnchor,
  type TimeAnchor,
  type TimeAnchorConfig,
  type TimeAnchorOverYearMode,
} from '@/lib/photo-cull/timeAnchorModel';
import {
  loadTimeAnchorConfig,
  patchTimeAnchorConfig,
  saveTimeAnchorConfig,
  subscribeTimeAnchorConfig,
} from '@/lib/settings/timeAnchorStorage';
import {
  loadDeckDisplayConfig,
  loadGlobalPhotoCullUiPrefs,
  saveDeckDisplayConfig,
  savePhotoCullCapsules,
  setGlobalPinnedExifHud,
  subscribeDeckDisplayConfig,
  subscribeGlobalPhotoCullUiPrefs,
  subscribePhotoCullCapsules,
} from '@/lib/settings/settingsSync';
import { emitLocalSyncDomainEdited } from '@/lib/synology/syncChangeBus';
import {
  acquireCacheLease,
  scheduleBackgroundCacheGc,
} from '@/lib/storage/cacheGcScheduler';
import {
  getCachedStorageCachePolicy,
  loadStorageCachePolicy,
  subscribeStorageCachePolicy,
} from '@/lib/storage/storageInspector';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';
import {
  commitLocalFavoritesAndAlbums,
  commitLocalTrashBatch,
  fetchLocalAssetsPage,
  LOCAL_PAGE_SIZE,
  openLimitedLibraryPicker,
  requestLocalPhotoPermission,
} from '@/lib/photo-cull/localMediaProvider';
import {
  type NormalizedPhotoMetadata,
  PhotoMetadataLruCache,
} from '@/lib/photo-cull/photoMetadata';
import {
  buildInstantAssetMetadata,
  fetchAssetRichMetadata,
} from '@/lib/photo-cull/photoMetadataFetcher';
import {
  clearFotoApiInfoCache,
  deleteNasPhotoGroups,
  type DeleteNasPhotoGroupsResult,
  fetchNasPhotoAssetsPage,
  getCachedCurrentFotoUserId,
  NAS_PAGE_SIZE,
  NasFolderNotFoundError,
  NasSharedSpaceRestrictedError,
  resolveNasThumbnailUriIfPinned,
  resolveNasVisionCacheUri,
  updateNasPhotoRatings,
} from '@/lib/photo-cull/nasPhotosProvider';
import type {
  CameraReviewPreset,
  CullAsset,
  CullDecision,
  CullDeckState,
  CullGestureMode,
  CullResumeBookmark,
  CullScopeId,
  CullSessionContext,
  CullSortOrder,
  DetectedFace,
  FaceDetectionResult,
  HistoryEntry,
  NasAlbumEntry,
  NasBrowseMode,
  NasCleanupGroupItem,
  NasRatingFilter,
  PendingMutation,
  PhotoSourceKind,
  QuickCapsule,
  RecentNasScopeEntry,
  ReviewFilterId,
  SynologyPhotosSpace,
  ZoomLockMode,
} from '@/lib/photo-cull/types';
import {
  computeFocusPointTransform,
  evaluateManualZoomCarryOver,
  type ComparableAssetMeta,
  type ManualZoomAnchor,
} from '@/lib/photo-cull/zoomMath';
import VisionFaceDetector from 'vision-face-detector';
import { formatBytes } from '@/lib/synology/formEncoding';
import {
  DEFAULT_NAS_CONFIG,
  getStoredDeviceIdForConfig,
  getStoredPassword,
  getStoredSid,
  loadNasConfig,
  resolveQuickConnectConfig,
  saveNasConfig,
  SynologyApiError,
  SynologyNetworkError,
  SynologyTwoFactorRequiredError,
  tryReconnectQuickConnect,
  trySilentRelogin,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';
import { useSynologyAuthController } from '@/lib/synology/useSynologyAuthController';

const DECK_QUICK_FILTER_ORDER: readonly DeckQuickFilterMode[] = [
  'all',
  'unreviewed',
  'keep_plus',
  'rejected',
  'suspect',
];

const DEFAULT_LOCAL_CAPSULES: QuickCapsule[] = [
  {
    id: 'cap-fav',
    label: '精选保留',
    icon: 'star',
    actionKind: 'album',
    targetAlbumName: DEFAULT_FAVORITE_ALBUM,
    decision: 'favorite',
    accentColor: AppTheme.accentWarm,
  },
  {
    id: 'cap-travel',
    label: '旅行记忆',
    icon: 'airplane',
    actionKind: 'album',
    targetAlbumName: '旅行记忆',
    decision: 'keep',
    accentColor: AppTheme.accent,
  },
  {
    id: 'cap-family',
    label: '家庭日常',
    icon: 'heart',
    actionKind: 'album',
    targetAlbumName: '家庭日常',
    decision: 'keep',
    accentColor: AppTheme.success,
  },
];

const NAS_STAR_CAPSULES: QuickCapsule[] = [
  {
    id: 'nas-1',
    label: '1★ 淘汰',
    icon: 'trash',
    actionKind: 'synology_star',
    starRating: 1,
    decision: 'trash',
    accentColor: AppTheme.danger,
  },
  {
    id: 'nas-3',
    label: '3★ 入库',
    icon: 'checkmark-circle',
    actionKind: 'synology_star',
    starRating: 3,
    decision: 'keep',
    accentColor: AppTheme.success,
  },
  {
    id: 'nas-4',
    label: '4★ 优选',
    icon: 'sparkles',
    actionKind: 'synology_star',
    starRating: 4,
    decision: 'favorite',
    accentColor: AppTheme.accent,
  },
  {
    id: 'nas-5',
    label: '5★ 精选',
    icon: 'star',
    actionKind: 'synology_star',
    starRating: 5,
    decision: 'favorite',
    accentColor: AppTheme.accentWarm,
  },
];

const SCOPES: { id: CullScopeId; title: string; desc: string; icon: string; tint: string }[] = [
  { id: 'all', title: '未整理全部', desc: '按拍摄时间逐张速筛', icon: 'sparkles', tint: AppTheme.accentWarm },
  { id: 'bursts', title: '连拍与相似', desc: '同簇胶片条挑最佳表情', icon: 'copy', tint: AppTheme.success },
  { id: 'screenshots', title: '屏幕截图', desc: '清理取件码与临时截图', icon: 'crop', tint: AppTheme.accentWarm },
  { id: 'videos', title: '大体积视频', desc: '优先定位高占用录像', icon: 'videocam', tint: AppTheme.accent },
  { id: 'blindbox30', title: '随机 30 张', desc: '每天轻松清理一小把', icon: 'dice', tint: '#A78BFA' },
  { id: 'nas_folder', title: 'NAS 成组审片', desc: 'RAW+JPG 同词干打星标记', icon: 'camera', tint: AppTheme.danger },
];

const LOCAL_REVIEW_TABS: { id: ReviewFilterId; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'trash', label: '待删' },
  { id: 'keep', label: '保留' },
  { id: 'favorite', label: '精选' },
  { id: 'album', label: '相册' },
];

const NAS_REVIEW_TABS: { id: ReviewFilterId; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'star_1', label: '1★ 淘汰' },
  { id: 'star_2', label: '2★ 待定' },
  { id: 'star_3', label: '3★ 入库' },
  { id: 'star_4', label: '4★ 优选' },
  { id: 'star_5', label: '5★ 精选' },
];

interface OwnedDeckState {
  source: PhotoSourceKind;
  serverKey: string;
  scopeKey: string;
  mutationSeq: number;
  deck: CullDeckState;
}

function toComparableAssetMeta(asset: CullAsset): ComparableAssetMeta {
  return {
    id: asset.id,
    mediaType: asset.mediaType,
    width: asset.width,
    height: asset.height,
    fileSize: asset.fileSize,
    createdAt: asset.createdAt,
    burstGroupId: asset.burstGroupId,
  };
}

export default function PhotoCullScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const layout = useResponsiveLayout();
  const reviewColumns = layout.photoReviewColumns;
  const reviewContainerWidth = Math.min(screenWidth, layout.contentMaxWidth);
  const reviewCellSize = Math.max(
    80,
    Math.floor((reviewContainerWidth - 12 - (reviewColumns - 1) * 3) / reviewColumns),
  );
  const topCardRef = useRef<SwipeDeckCardHandle>(null);
  const pendingCapsuleRef = useRef<QuickCapsule | null>(null);
  const lockedViewportRef = useRef<LockedViewportSnapshot | null>(null);

  const [viewMode, setViewMode] = useState<'home' | 'deck' | 'review'>('home');
  const { enabled: floatingDebugEnabled } = useFloatingDebugPreferences();
  const [storagePolicy, setStoragePolicy] = useState(() => getCachedStorageCachePolicy());
  const [quickCacheUsage, setQuickCacheUsage] = useState<QuickImageCacheUsage>(() =>
    getCachedQuickImageCacheUsage(),
  );
  const refreshQuickCacheUsage = useCallback((options?: { force?: boolean }) => {
    void measureQuickImageCacheUsageAsync({
      force: options?.force,
      maxAgeMs: 15_000,
    }).then((usage) => {
      setQuickCacheUsage((prev) =>
        prev.totalBytes === usage.totalBytes &&
        prev.totalFiles === usage.totalFiles &&
        prev.duplicateImgCount === usage.duplicateImgCount &&
        prev.orphanTmpCount === usage.orphanTmpCount
          ? prev
          : usage,
      );
    });
  }, []);
  const [source, setSource] = useState<PhotoSourceKind>('demo');
  const sourceRef = useRef<PhotoSourceKind>(source);
  sourceRef.current = source;
  const [scope, setScope] = useState<CullScopeId>('all');
  const [activeMonthKey, setActiveMonthKey] = useState<string | null>(null);
  const [sortOrder, setSortOrder] = useState<CullSortOrder>('newest');
  const sortOrderRef = useRef<CullSortOrder>(sortOrder);
  sortOrderRef.current = sortOrder;
  const [gestureMode, setGestureMode] = useState<CullGestureMode>('four_way');
  const gestureModeRef = useRef<CullGestureMode>(gestureMode);
  gestureModeRef.current = gestureMode;
  const [albumDockOpen, setAlbumDockOpen] = useState(true);
  const [deckQuickFilter, setDeckQuickFilter] = useState<DeckQuickFilterMode>('all');
  const deckQuickFilterRef = useRef<DeckQuickFilterMode>('all');
  deckQuickFilterRef.current = deckQuickFilter;
  const [deckDisplay, setDeckDisplay] = useState<DeckDisplayConfig>(DEFAULT_DECK_DISPLAY_CONFIG);
  const deckDisplayRef = useRef<DeckDisplayConfig>(deckDisplay);
  deckDisplayRef.current = deckDisplay;
  const [displaySheetOpen, setDisplaySheetOpen] = useState(false);
  // 智能初筛 Q3–Q7 状态、4 档作用范围、扩展页索引与整批原子撤销栈
  const [qualityScanSheetOpen, setQualityScanSheetOpen] = useState(false);
  const [qualityEngineMode, setQualityEngineMode] = useState<QualityEngineMode>('system');
  const [nimaModelReady, setNimaModelReady] = useState(false);
  const [qualityScanBatchSize, setQualityScanBatchSize] = useState<QualityScanBatchSize>(200);
  const [qualityKeepPreviewCached, setQualityKeepPreviewCached] = useState(false);
  const [qualityCheckpointOffset, setQualityCheckpointOffset] = useState<number | null>(null);
  const [qualityScanProgress, setQualityScanProgress] = useState<QualityScanProgress>(() =>
    createIdleQualityScanProgress(0),
  );
  const qualityScanRunnerRef = useRef<QualityScanRunner | null>(null);
  const qualityMetadataFetchCancelRef = useRef<(() => void) | null>(null);
  const [qualityScanRangeMode, setQualityScanRangeMode] =
    useState<QualityScanRangeMode>('window');
  const qualityScanRangeModeRef = useRef<QualityScanRangeMode>('window');
  qualityScanRangeModeRef.current = qualityScanRangeMode;
  const [qualityExtendedAssetsById, setQualityExtendedAssetsById] = useState<
    Record<string, CullAsset>
  >({});
  const qualityExtendedAssetsByIdRef = useRef<Record<string, CullAsset>>({});
  qualityExtendedAssetsByIdRef.current = qualityExtendedAssetsById;
  const [qualityExtendedGlobalNumberById, setQualityExtendedGlobalNumberById] = useState<
    Record<string, number>
  >({});
  const [qualityScannedRange, setQualityScannedRange] = useState<{
    startGlobalNumber: number;
    endGlobalNumber: number;
    count: number;
  } | null>(null);
  const qualityUndoBatchesRef = useRef<
    Array<{
      label: string;
      historySteps: number;
      prevFalsePositiveIds?: Set<string>;
    }>
  >([]);
  const [qualityUndoStackMeta, setQualityUndoStackMeta] = useState<{
    count: number;
    topLabel?: string;
  }>({ count: 0, topLabel: undefined });
  const [qualityIndexMap, setQualityIndexMap] = useState<
    Record<string, QualityMetricsInput>
  >({});
  const [qualityFalsePositiveIds, setQualityFalsePositiveIds] = useState<Set<string>>(
    () => new Set(),
  );
  const qualityFalsePositiveIdsRef = useRef<Set<string>>(qualityFalsePositiveIds);
  qualityFalsePositiveIdsRef.current = qualityFalsePositiveIds;
  const [suspectTriageOpen, setSuspectTriageOpen] = useState(false);
  const [compareReviewState, setCompareReviewState] = useState<{
    open: boolean;
    suspectAssetId: string | null;
    orderedSuspectIds: string[];
  }>({
    open: false,
    suspectAssetId: null,
    orderedSuspectIds: [],
  });
  const [stageLayout, setStageLayout] = useState<{ width: number; height: number }>(() => ({
    width: screenWidth,
    height: Math.max(240, Math.round(screenHeight * 0.65)),
  }));
  const [floatingViewport, setFloatingViewport] = useState<{ width: number; height: number }>(
    () => ({
      width: screenWidth,
      height: screenHeight,
    }),
  );
  const [hudVisible, setHudVisible] = useState(true);
  const [hudEvading, setHudEvading] = useState(false);
  const [filmstripUserOverride, setFilmstripUserOverride] = useState<
    'auto' | 'expanded' | 'collapsed'
  >('auto');
  const guideModalTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);

  const [allAssets, setAllAssets] = useState<CullAsset[]>(() => loadDemoAssets());
  const allAssetsRef = useRef<CullAsset[]>(allAssets);
  allAssetsRef.current = allAssets;
  // 分源持久化状态（v2）：本机、群晖 NAS（按 serverKey 隔离）与演示沙盒彻底解耦
  const [localReviewedStore, setLocalReviewedStore] = useState<Record<string, CullDecision>>({});
  const [localPendingStore, setLocalPendingStore] = useState<Record<string, PendingMutation>>({});
  const [synoPendingByServer, setSynoPendingByServer] = useState<
    Record<string, Record<string, PendingMutation>>
  >({});
  const [demoReviewedStore, setDemoReviewedStore] = useState<Record<string, CullDecision>>({});
  const [demoPendingStore, setDemoPendingStore] = useState<Record<string, PendingMutation>>({});
  const [cameraPresets, setCameraPresets] = useState<CameraReviewPreset[]>([]);
  const [cameraPresetTombstones, setCameraPresetTombstones] = useState<CameraReviewPreset[]>([]);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [timeAnchorConfig, setTimeAnchorConfig] = useState<TimeAnchorConfig>(
    DEFAULT_TIME_ANCHOR_CONFIG,
  );
  const [timeAnchorModalState, setTimeAnchorModalState] = useState<{
    open: boolean;
    editing: TimeAnchor | null;
    initialTimestampMs: number | null;
    initialTzOffset: string | number | null;
    returnToPreset: boolean;
    returnToDisplaySheet: boolean;
  }>({
    open: false,
    editing: null,
    initialTimestampMs: null,
    initialTzOffset: null,
    returnToPreset: false,
    returnToDisplaySheet: false,
  });
  const timeAnchorModalTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [nasSpace, setNasSpace] = useState<SynologyPhotosSpace>('shared');
  const [nasBrowseMode, setNasBrowseMode] = useState<NasBrowseMode>('timeline');
  const [nasSelectedFolder, setNasSelectedFolder] = useState<{ id?: number; path: string } | null>(
    null,
  );
  const [nasSelectedAlbum, setNasSelectedAlbum] = useState<NasAlbumEntry | null>(null);
  const [nasRatingFilter, setNasRatingFilter] = useState<NasRatingFilter>('unrated');
  const nasRatingFilterRef = useRef<NasRatingFilter>(nasRatingFilter);
  nasRatingFilterRef.current = nasRatingFilter;
  const [resumeBookmarks, setResumeBookmarks] = useState<Record<string, CullResumeBookmark>>({});
  const resumeBookmarksRef = useRef<Record<string, CullResumeBookmark>>({});
  resumeBookmarksRef.current = resumeBookmarks;
  const [recentNasScopes, setRecentNasScopes] = useState<RecentNasScopeEntry[]>([]);
  const recentNasScopesRef = useRef<RecentNasScopeEntry[]>([]);
  recentNasScopesRef.current = recentNasScopes;
  const [reviewReturnView, setReviewReturnView] = useState<'home' | 'deck'>('home');
  const [reviewSourceMode, setReviewSourceMode] = useState<'annotated' | 'pending'>('annotated');
  const [auditStageState, setAuditStageState] = useState<{
    open: boolean;
    initialAssetId: string | null;
    overrideEntries?: AnnotatedReviewEntry[] | null;
    overrideFilterLabel?: string | null;
    returnToCleanupModal?: boolean;
  }>({ open: false, initialAssetId: null });
  const auditModalTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (auditModalTimerRef.current) {
        clearTimeout(auditModalTimerRef.current);
      }
    },
    [],
  );
  const [exitSheetOpen, setExitSheetOpen] = useState(false);
  const [resumedBannerText, setResumedBannerText] = useState<string | null>(null);
  const bookmarkSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingAutoRestoreRef = useRef<{
    session: CullSessionContext;
    cfg: NasServerConfig;
    sid: string | null;
    presets: CameraReviewPreset[];
  } | null>(null);
  const [missingPresetInfo, setMissingPresetInfo] = useState<{
    preset: CameraReviewPreset;
    message: string;
  } | null>(null);
  const [presetModalState, setPresetModalState] = useState<{
    open: boolean;
    editing: CameraReviewPreset | null;
    initialDraft?: {
      space?: SynologyPhotosSpace;
      folderPath?: string;
      name?: string;
      timeAnchorId?: string | null;
    } | null;
  }>({ open: false, editing: null });
  const [scopeBrowserState, setScopeBrowserState] = useState<{
    open: boolean;
    initialTab: 'folder' | 'album';
    pickForPresetOnly: boolean;
  }>({ open: false, initialTab: 'folder', pickForPresetOnly: false });
  const [nextPageOffset, setNextPageOffset] = useState(0);
  const nextPageOffsetRef = useRef(0);
  nextPageOffsetRef.current = nextPageOffset;
  const [windowStartOffset, setWindowStartOffset] = useState(0);
  const windowStartOffsetRef = useRef(0);
  windowStartOffsetRef.current = windowStartOffset;
  const [hasMoreAssets, setHasMoreAssets] = useState(false);
  const hasMoreAssetsRef = useRef(false);
  hasMoreAssetsRef.current = hasMoreAssets;
  const [serverTotalItemCount, setServerTotalItemCount] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const loadingEarlierRef = useRef(false);
  const requestEpochRef = useRef(0);
  const inFlightThumbKeysRef = useRef<Set<string>>(new Set());
  const [nasCommitFailedCount, setNasCommitFailedCount] = useState(0);
  const [autoSyncNasRatings, setAutoSyncNasRatings] = useState(true);
  const autoSyncNasRatingsRef = useRef(autoSyncNasRatings);
  autoSyncNasRatingsRef.current = autoSyncNasRatings;
  const [cloudSyncedSessionCount, setCloudSyncedSessionCount] = useState(0);
  const [cloudSyncBusy, setCloudSyncBusy] = useState(false);
  const [cloudSyncFailedCount, setCloudSyncFailedCount] = useState(0);
  const cloudSyncInFlightRef = useRef(false);
  const resyncRequestedRef = useRef(false);
  const autoSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const compactBackupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestPersistedLastSessionRef = useRef<CullSessionContext | null>(null);
  const [progressGridOpen, setProgressGridOpen] = useState(false);
  const [lastJumpOrigin, setLastJumpOrigin] = useState<{
    deckIndex: number;
    windowStartOffset: number;
    rawOffset: number;
    label: string;
  } | null>(null);
  // Layer 6 阶段二专门清理状态
  const [postCommitStarBatchDone, setPostCommitStarBatchDone] = useState(false);
  const [postCommitOneStarAssets, setPostCommitOneStarAssets] = useState<CullAsset[]>([]);
  const [cleanupModalOpen, setCleanupModalOpen] = useState(false);
  const [globalOneStarOpen, setGlobalOneStarOpen] = useState(false);
  const [dupCleanupOpen, setDupCleanupOpen] = useState(false);
  const [globalOneStarBadgeCount, setGlobalOneStarBadgeCount] = useState<number | null>(null);
  const [cleanupCandidates, setCleanupCandidates] = useState<CullAsset[]>([]);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [lastCleanupResult, setLastCleanupResult] =
    useState<DeleteNasPhotoGroupsResult | null>(null);
  const [currentFotoUserId, setCurrentFotoUserId] = useState<number | null>(null);
  const currentFotoUserIdRef = useRef<number | null>(null);
  currentFotoUserIdRef.current = currentFotoUserId;

  const [localCapsules, setLocalCapsules] = useState<QuickCapsule[]>(DEFAULT_LOCAL_CAPSULES);
  const [localPerm, setLocalPerm] = useState<'unknown' | 'all' | 'limited' | 'denied'>('unknown');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [commitNotice, setCommitNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Review 过滤、多选与预览弹窗
  const [reviewTab, setReviewTab] = useState<ReviewFilterId>('all');
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [selectedReviewIds, setSelectedReviewIds] = useState<Record<string, boolean>>({});
  const [previewState, setPreviewState] = useState<{
    mode: 'review' | 'asset';
    asset: CullAsset;
  } | null>(null);

  const prefetchControllerRef = useRef<SlidingWindowPrefetchController | null>(null);
  if (!prefetchControllerRef.current) {
    prefetchControllerRef.current = createSlidingWindowPrefetchController();
  }
  const metadataCacheRef = useRef(new PhotoMetadataLruCache(128));
  const [pinnedExifHud, setPinnedExifHud] = useState(false);
  const pinnedExifHudRef = useRef(pinnedExifHud);
  pinnedExifHudRef.current = pinnedExifHud;
  const [photoInfoModalOpen, setPhotoInfoModalOpen] = useState(false);
  const [photoInfoTargetAsset, setPhotoInfoTargetAsset] = useState<CullAsset | null>(null);
  const [photoInfoLoading, setPhotoInfoLoading] = useState(false);
  const [activePhotoMetadata, setActivePhotoMetadata] = useState<NormalizedPhotoMetadata | null>(
    null,
  );
  const resumePreviewAfterInfoRef = useRef<{
    mode: 'review' | 'asset';
    asset: CullAsset;
  } | null>(null);
  const infoResumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const photoInfoRequestSeqRef = useRef(0);

  // 群晖 NAS 相册会话（复用共享 useSynologyAuthController + NasConnectionLoginModal）
  const onNasLoginSuccessRef = useRef<
    | ((params: {
        prevConfig: NasServerConfig;
        nextConfig: NasServerConfig;
        sid: string;
        deviceTrusted: boolean;
      }) => Promise<void>)
    | null
  >(null);
  const onNasLogoutSuccessRef = useRef<
    ((params: { clearedDeviceTrust: boolean }) => Promise<void> | void) | null
  >(null);
  const nasAuth = useSynologyAuthController({
    sessionName: 'Foto',
    moduleLabel: '相册滑卡整理',
    hydrateOnMount: false,
    onLoginSuccess: async (params) => {
      await onNasLoginSuccessRef.current?.(params);
    },
    onAuthError: (message) => {
      setErrorMsg(message);
    },
    onExternalSessionCleared: () => {
      fotoSidRef.current = null;
      setResolvedNasUris({});
      setServerTotalItemCount(null);
      clearFotoApiInfoCache();
      if (sourceRef.current === 'synology') {
        clearCandidatePoolRef.current?.(
          'synology',
          activeNasServerKeyRef.current,
          'nas_folder',
          null,
          nasRatingFilterRef.current,
        );
        setViewMode((prev) => (prev === 'home' ? prev : 'home'));
        setErrorMsg('NAS 会话已在全局设置中退出，请重新登录');
      }
    },
    onLogoutSuccess: async (params) => {
      await onNasLogoutSuccessRef.current?.(params);
    },
  });
  const {
    config: nasCfg,
    setConfig: setNasCfg,
    sid: fotoSid,
    setSid: setFotoSid,
    loginOpen: nasModalOpen,
    openLoginModal: openNasModal,
    closeLoginModal: closeNasModal,
    enterOtpStep: enterNasOtpStep,
    accountInput,
    hasTrustedDevice,
    setHasTrustedDevice,
    logoutModalOpen,
    setLogoutModalOpen,
    openLogoutModal,
    logoutClearDeviceTrust,
    setLogoutClearDeviceTrust,
    logoutBusy,
    authBusy,
    pinnedFingerprint,
    canQuickNasLogin,
    nasSessionConnectionLabel,
    syncFormInputsFromConfig,
    handleQuickNasLogin,
  } = nasAuth;
  const [handoffModalState, setHandoffModalState] = useState<{
    open: boolean;
    mode: 'send' | 'receive';
  }>({ open: false, mode: 'send' });
  const [cloudAutoJumpBanner, setCloudAutoJumpBanner] = useState<{
    deviceLabel: string;
    targetIndex: number;
    totalCount: number;
    previousIndex: number;
  } | null>(null);
  const cloudAutoJumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const appliedRemoteBookmarkTsByScopeRef = useRef<Record<string, number>>({});
  const latestRemoteBookmarksRef = useRef<Record<string, RemoteBookmarkCandidate>>({});
  const lastCloudPullAtRef = useRef<number>(0);
  const cloudPullInFlightRef = useRef<boolean>(false);
  const cloudPushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastLocalSessionChangedAtRef = useRef<number>(0);
  const lastNasSessionRef = useRef<CullSessionContext | null>(null);
  const appliedRemoteSessionTsRef = useRef<number>(0);
  const [remoteScopeSwitchOffer, setRemoteScopeSwitchOffer] = useState<{
    session: CullSessionContext;
    deviceLabel: string;
    updatedAt: number;
    label: string;
    needsPassphrase: boolean;
  } | null>(null);
  const reviewScannerSettersRef = useRef<{
    setHomeNasStarCounts: React.Dispatch<
      React.SetStateAction<{ scopeKey: string; counts: NasStarCounts } | null>
    >;
    setReviewNasAnnotated: React.Dispatch<React.SetStateAction<ReviewNasAnnotatedState>>;
  } | null>(null);
  const syncAppStateRef = useRef(AppState.currentState);
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const prevViewModeForGcRef = useRef(viewMode);
  const [resolvedNasUris, setResolvedNasUris] = useState<Record<string, string>>({});
  const silentReloginInFlightRef = useRef(false);
  const qcReresolveInFlightRef = useRef(false);
  useEffect(() => {
    if (!pinnedFingerprint) {
      setResolvedNasUris((prev) => (Object.keys(prev).length === 0 ? prev : {}));
    }
  }, [pinnedFingerprint]);

  // 拖拽进度共享值、HUD 动态零遮挡退避、左右边缘轻点 ~220ms 微闪浮标共享值、边界提示与撤回胶囊微动（UI 线程）
  const dragX = useSharedValue(0);
  const dragY = useSharedValue(0);
  const zoomSV = useSharedValue(1);
  const panXSV = useSharedValue(0);
  const panYSV = useSharedValue(0);
  const [isZoomedForMinimap, setIsZoomedForMinimap] = useState(false);
  const prevMinimapCornerRef = useRef<ZoomMinimapCorner | null>(null);
  const topOverlayMinYRef = useRef<number | null>(null);
  const latestLayoutProbeRef = useRef<{
    viewportW: number;
    viewportH: number;
    dockPlacement: DockPlacement;
    filmstripMode: FilmstripLayoutMode;
    effectiveFit: 'contain' | 'cover';
    minimapPlacement: ZoomMinimapPlacement | null;
  }>({
    viewportW: screenWidth,
    viewportH: screenHeight,
    dockPlacement: 'bottom_island',
    filmstripMode: 'hidden',
    effectiveFit: 'contain',
    minimapPlacement: null,
  });
  const hudVisibleSV = useSharedValue(1);
  const hudAutoFadeSV = useSharedValue(deckDisplay.hudAutoFadeOnInteract ? 1 : 0);
  const hudEvadingSV = useSharedValue(0);
  const hudOpacitySV = useSharedValue(1);
  const leftEdgeFlashOpacity = useSharedValue(0);
  const rightEdgeFlashOpacity = useSharedValue(0);
  const undoPillScale = useSharedValue(1);
  const [boundaryNotice, setBoundaryNotice] = useState<string | null>(null);
  const [edgeFlashIntent, setEdgeFlashIntent] = useState<'photo' | 'face' | null>(null);
  const boundaryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resumeBannerAnchorIndexRef = useRef<number | null>(null);
  const currentDeckIndexRef = useRef<number>(0);

  const handleToggleHudVisible = useCallback(() => {
    setHudVisible((v) => !v);
  }, []);

  const handleFloatingViewportLayout = useCallback(
    (e: { nativeEvent: { layout: { width: number; height: number } } }) => {
      const { width, height } = e.nativeEvent.layout;
      if (width > 0 && height > 0) {
        setFloatingViewport((prev) =>
          Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
            ? prev
            : { width, height },
        );
      }
    },
    [],
  );

  useEffect(() => {
    hudVisibleSV.value = hudVisible ? 1 : 0;
  }, [hudVisible, hudVisibleSV]);

  useEffect(() => {
    hudAutoFadeSV.value = deckDisplay.hudAutoFadeOnInteract ? 1 : 0;
    if (!deckDisplay.hudAutoFadeOnInteract) {
      hudEvadingSV.value = 0;
      setHudEvading(false);
    }
  }, [deckDisplay.hudAutoFadeOnInteract, hudAutoFadeSV, hudEvadingSV]);

  useEffect(() => {
    setFilmstripUserOverride('auto');
  }, [
    deckDisplay.filmstripMode,
    deckDisplay.filmstripOrientation,
    deckDisplay.filmstripLandscapePolicy,
  ]);

  useAnimatedReaction(
    () =>
      hudAutoFadeSV.value > 0.5 &&
      (zoomSV.value > 1.05 || Math.abs(dragX.value) > 18 || Math.abs(dragY.value) > 18),
    (evading, prev) => {
      const nextNum = evading ? 1 : 0;
      if (hudEvadingSV.value !== nextNum) {
        hudEvadingSV.value = nextNum;
        if (evading !== prev) {
          runOnJS(setHudEvading)(evading);
        }
      }
    },
    [dragX, dragY, hudAutoFadeSV, hudEvadingSV, zoomSV],
  );

  useAnimatedReaction(
    () => (hudVisibleSV.value === 1 && hudEvadingSV.value === 0 ? 1 : 0),
    (targetOpacity, prev) => {
      if (prev === null) {
        hudOpacitySV.value = targetOpacity;
        return;
      }
      if (targetOpacity !== prev) {
        hudOpacitySV.value = withTiming(targetOpacity, { duration: 120 });
      }
    },
    [hudEvadingSV, hudOpacitySV, hudVisibleSV],
  );

  useAnimatedReaction(
    () => zoomSV.value > ZOOM_MINIMAP_TRIGGER_SCALE,
    (isZoomed, prev) => {
      if (prev === null) {
        if (isZoomed) {
          runOnJS(setIsZoomedForMinimap)(true);
        }
        return;
      }
      if (isZoomed !== prev) {
        runOnJS(setIsZoomedForMinimap)(isZoomed);
      }
    },
    [zoomSV],
  );

  const hudAnimatedStyle = useAnimatedStyle(() => ({
    opacity: hudOpacitySV.value,
  }));

  useEffect(() => {
    if (viewMode !== 'deck' || deckDisplay.hudChromeMode === 'docked') {
      setHudVisible(true);
      setHudEvading(false);
      setFilmstripUserOverride('auto');
      zoomSV.value = 1;
      hudVisibleSV.value = 1;
      hudEvadingSV.value = 0;
      hudOpacitySV.value = 1;
    }
  }, [
    deckDisplay.hudChromeMode,
    hudEvadingSV,
    hudOpacitySV,
    hudVisibleSV,
    viewMode,
    zoomSV,
  ]);

  useEffect(() => {
    configureCullImageCachesOnce();
    void ensureFaceIndexHydrated();
    void ensureQualityIndexHydrated().then(() => {
      setQualityIndexMap(getAllPersistedQualityEntriesSnapshot());
    });
    void loadQualityFalsePositiveIds().then((ids) => {
      setQualityFalsePositiveIds(ids);
    });
    void loadQualityEnginePref().then(setQualityEngineMode).catch(() => {});
    void inspectNimaModelsStatus()
      .then((status) => setNimaModelReady(status.ready))
      .catch(() => {});
    const unsubQualityEngine = subscribeQualityEnginePref(setQualityEngineMode);
    const unsubNimaModels = subscribeNimaModelsStatus((status) =>
      setNimaModelReady(status.ready),
    );
    const unsubPolicy = subscribeStorageCachePolicy(setStoragePolicy);
    void loadStorageCachePolicy().then(setStoragePolicy).catch(() => {});
    const unsubFaceReset = registerFaceMemoryCacheResetHook((prefix) => {
      if (prefix) {
        faceQueueRef.current?.removeByPrefix(prefix);
        setFaceDetectionMap((prev) => {
          const next: Record<string, FaceDetectionResult> = {};
          let removed = false;
          for (const [key, val] of Object.entries(prev)) {
            if (key.startsWith(prefix)) {
              removed = true;
            } else {
              next[key] = val;
            }
          }
          return removed ? next : prev;
        });
      } else {
        faceQueueRef.current?.clear();
        setFaceDetectionMap({});
      }
    });
    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        refreshQuickCacheUsage();
      } else {
        flushPersistedFaceIndexSync();
      }
    });
    let mounted = true;
    void loadDeckDisplayConfig()
      .then((cfg) => {
        if (!mounted) return;
        deckDisplayRef.current = cfg;
        setDeckDisplay(cfg);
        setAlbumDockOpen(cfg.localAlbumDockDefaultOpen);
        pinnedExifHudRef.current = cfg.showExifHud;
        setPinnedExifHud(cfg.showExifHud);
      })
      .catch(() => {});
    void loadTimeAnchorConfig()
      .then((cfg) => {
        if (!mounted) return;
        setTimeAnchorConfig(cfg);
      })
      .catch(() => {});
    return () => {
      mounted = false;
      unsubQualityEngine();
      unsubNimaModels();
      unsubPolicy();
      unsubFaceReset();
      appStateSub.remove();
      if (boundaryTimerRef.current) clearTimeout(boundaryTimerRef.current);
      if (bookmarkSaveTimerRef.current) clearTimeout(bookmarkSaveTimerRef.current);
      if (infoResumeTimerRef.current) clearTimeout(infoResumeTimerRef.current);
      if (guideModalTimerRef.current) clearTimeout(guideModalTimerRef.current);
      if (autoSyncTimerRef.current) clearTimeout(autoSyncTimerRef.current);
      if (compactBackupTimerRef.current) clearTimeout(compactBackupTimerRef.current);
      if (timeAnchorModalTimerRef.current) clearTimeout(timeAnchorModalTimerRef.current);
      prefetchControllerRef.current?.dispose();
    };
  }, [refreshQuickCacheUsage]);

  const applyGlobalUiPrefsIfChanged = useCallback(
    (incoming: {
      prefs: {
        gestureMode: CullGestureMode;
        sortOrder: CullSortOrder;
        autoSyncNasRatings?: boolean;
        nasSpace?: SynologyPhotosSpace;
      };
      pinnedExifHud: boolean;
    }) => {
      if (incoming.prefs.gestureMode !== gestureModeRef.current) {
        gestureModeRef.current = incoming.prefs.gestureMode;
        setGestureMode(incoming.prefs.gestureMode);
      }
      if (incoming.prefs.sortOrder !== sortOrderRef.current) {
        sortOrderRef.current = incoming.prefs.sortOrder;
        setSortOrder(incoming.prefs.sortOrder);
      }
      const nextAutoSync = incoming.prefs.autoSyncNasRatings ?? true;
      if (nextAutoSync !== autoSyncNasRatingsRef.current) {
        autoSyncNasRatingsRef.current = nextAutoSync;
        setAutoSyncNasRatings(nextAutoSync);
      }
      const nextNasSpace = incoming.prefs.nasSpace ?? 'shared';
      if (nextNasSpace !== nasSpaceRef.current) {
        nasSpaceRef.current = nextNasSpace;
        setNasSpace(nextNasSpace);
      }
      if (incoming.pinnedExifHud !== pinnedExifHudRef.current) {
        pinnedExifHudRef.current = incoming.pinnedExifHud;
        setPinnedExifHud(incoming.pinnedExifHud);
      }
      if (incoming.pinnedExifHud !== deckDisplayRef.current.showExifHud) {
        const nextCfg = patchDeckDisplayConfig(deckDisplayRef.current, {
          showExifHud: incoming.pinnedExifHud,
        });
        deckDisplayRef.current = nextCfg;
        setDeckDisplay(nextCfg);
      }
    },
    [],
  );

  useEffect(() => {
    const unsubUiPrefs = subscribeGlobalPhotoCullUiPrefs((incoming) => {
      applyGlobalUiPrefsIfChanged(incoming);
    });
    const unsubDeckDisplay = subscribeDeckDisplayConfig((incoming) => {
      deckDisplayRef.current = incoming;
      setDeckDisplay(incoming);
      if (incoming.showExifHud !== pinnedExifHudRef.current) {
        pinnedExifHudRef.current = incoming.showExifHud;
        setPinnedExifHud(incoming.showExifHud);
      }
    });
    const unsubCapsules = subscribePhotoCullCapsules((incoming) => {
      setLocalCapsules(incoming);
    });
    const unsubTimeAnchors = subscribeTimeAnchorConfig((incoming) => {
      setTimeAnchorConfig(incoming);
    });
    return () => {
      unsubUiPrefs();
      unsubDeckDisplay();
      unsubCapsules();
      unsubTimeAnchors();
    };
  }, [applyGlobalUiPrefsIfChanged]);

  useFocusEffect(
    useCallback(() => {
      setStoragePolicy(getCachedStorageCachePolicy());
      refreshQuickCacheUsage();
      if (storageHydratedRef.current) {
        void loadGlobalPhotoCullUiPrefs()
          .then((incoming) => {
            applyGlobalUiPrefsIfChanged(incoming);
          })
          .catch(() => {});
        void loadDeckDisplayConfig()
          .then((cfg) => {
            deckDisplayRef.current = cfg;
            setDeckDisplay(cfg);
            if (cfg.showExifHud !== pinnedExifHudRef.current) {
              pinnedExifHudRef.current = cfg.showExifHud;
              setPinnedExifHud(cfg.showExifHud);
            }
          })
          .catch(() => {});
        void loadTimeAnchorConfig()
          .then((cfg) => {
            setTimeAnchorConfig(cfg);
          })
          .catch(() => {});
        void Promise.all([
          hasSeenFaceInspectGuide(AsyncStorage),
          hasSeenDeckGestureGuide(AsyncStorage),
        ])
          .then(([seenFace, seenDeck]) => {
            setGuideHasSeen(seenFace);
            setDeckGuideHasSeen(seenDeck);
          })
          .catch(() => {});
      }
    }, [applyGlobalUiPrefsIfChanged, refreshQuickCacheUsage]),
  );

  const showBoundaryNotice = useCallback((message: string, durationMs: number) => {
    setBoundaryNotice(message);
    if (boundaryTimerRef.current) {
      clearTimeout(boundaryTimerRef.current);
    }
    boundaryTimerRef.current = setTimeout(() => {
      boundaryTimerRef.current = null;
      setBoundaryNotice(null);
    }, durationMs);
  }, []);

  const triggerEdgeTapFeedback = useCallback(
    (side: 'left' | 'right', kind: 'step' | 'boundary', intent?: 'photo' | 'face') => {
      setEdgeFlashIntent(intent ?? null);
      const targetSV = side === 'left' ? leftEdgeFlashOpacity : rightEdgeFlashOpacity;
      const peak = kind === 'step' ? 0.94 : 0.42;
      targetSV.value = withSequence(
        withTiming(peak, { duration: 40 }),
        withTiming(0, { duration: 180 }),
      );
      if (kind === 'boundary') {
        showBoundaryNotice(side === 'left' ? '已是第 1 张' : '已是最后 1 张', 950);
      } else {
        if (boundaryTimerRef.current) {
          clearTimeout(boundaryTimerRef.current);
          boundaryTimerRef.current = null;
        }
        setBoundaryNotice(null);
      }
    },
    [leftEdgeFlashOpacity, rightEdgeFlashOpacity, showBoundaryNotice],
  );

  const leftEdgeFlashAnim = useAnimatedStyle(() => ({
    opacity: leftEdgeFlashOpacity.value,
    transform: [
      {
        scale: interpolate(
          leftEdgeFlashOpacity.value,
          [0, 0.94],
          [0.9, 1],
          Extrapolation.CLAMP,
        ),
      },
    ],
  }));
  const rightEdgeFlashAnim = useAnimatedStyle(() => ({
    opacity: rightEdgeFlashOpacity.value,
    transform: [
      {
        scale: interpolate(
          rightEdgeFlashOpacity.value,
          [0, 0.94],
          [0.9, 1],
          Extrapolation.CLAMP,
        ),
      },
    ],
  }));
  const undoPillAnimStyle = useAnimatedStyle(() => ({
    transform: [{ scale: undoPillScale.value }],
  }));



  const activeNasServerKey = useMemo(() => buildNasPendingServerKey(nasCfg), [nasCfg]);
  const activeNasServerKeyRef = useRef(activeNasServerKey);
  activeNasServerKeyRef.current = activeNasServerKey;
  const activePreset = useMemo(
    () => cameraPresets.find((p) => p.id === activePresetId) ?? null,
    [activePresetId, cameraPresets],
  );
  const activePresetRef = useRef(activePreset);
  activePresetRef.current = activePreset;
  const activeTimeAnchor = useMemo(
    () => resolveEffectiveTimeAnchor(timeAnchorConfig, activePreset?.timeAnchorId),
    [activePreset?.timeAnchorId, timeAnchorConfig],
  );
  const presetTimeAnchorLabel = useMemo(() => {
    if (!activePreset?.timeAnchorId) return null;
    const found = timeAnchorConfig.anchors.find((a) => a.id === activePreset.timeAnchorId);
    return found ? `${found.emoji} ${found.label}` : null;
  }, [activePreset?.timeAnchorId, timeAnchorConfig.anchors]);
  const timeAnchorConfigRef = useRef<TimeAnchorConfig>(timeAnchorConfig);
  timeAnchorConfigRef.current = timeAnchorConfig;
  const handleToggleTimeAnchorDisplayMode = useCallback(() => {
    const nextMode: TimeAnchorConfig['displayMode'] =
      timeAnchorConfigRef.current.displayMode === 'compact' ? 'cumulative' : 'compact';
    setTimeAnchorConfig((prev) => ({ ...prev, displayMode: nextMode }));
    void patchTimeAnchorConfig({ displayMode: nextMode }).catch(() => {});
  }, []);
  const handleChangeTimeAnchorOverride = useCallback((overrideId: string | null) => {
    setTimeAnchorConfig((prev) => ({ ...prev, activeAnchorIdOverride: overrideId }));
    void patchTimeAnchorConfig({ activeAnchorIdOverride: overrideId }).catch(() => {});
  }, []);
  const handleChangeTimeAnchorOverYearMode = useCallback((overYearMode: TimeAnchorOverYearMode) => {
    setTimeAnchorConfig((prev) => ({ ...prev, overYearMode }));
    void patchTimeAnchorConfig({ overYearMode }).catch(() => {});
  }, []);
  const openTimeAnchorModalDeferred = useCallback(
    (opts: {
      editing: TimeAnchor | null;
      initialTimestampMs?: number | null;
      initialTzOffset?: string | number | null;
      returnToPreset?: boolean;
      returnToDisplaySheet?: boolean;
    }) => {
      if (timeAnchorModalTimerRef.current) {
        clearTimeout(timeAnchorModalTimerRef.current);
      }
      timeAnchorModalTimerRef.current = setTimeout(() => {
        timeAnchorModalTimerRef.current = null;
        setTimeAnchorModalState({
          open: true,
          editing: opts.editing,
          initialTimestampMs: opts.initialTimestampMs ?? null,
          initialTzOffset: opts.initialTzOffset ?? null,
          returnToPreset: Boolean(opts.returnToPreset),
          returnToDisplaySheet: Boolean(opts.returnToDisplaySheet),
        });
      }, 140);
    },
    [],
  );
  const handleCloseTimeAnchorModal = useCallback(() => {
    setTimeAnchorModalState((prev) => {
      if (prev.returnToPreset) {
        setTimeout(() => {
          setPresetModalState((p) => ({ ...p, open: true }));
        }, 120);
      } else if (prev.returnToDisplaySheet) {
        setTimeout(() => {
          setDisplaySheetOpen(true);
        }, 120);
      }
      return {
        open: false,
        editing: null,
        initialTimestampMs: null,
        initialTzOffset: null,
        returnToPreset: false,
        returnToDisplaySheet: false,
      };
    });
  }, []);
  const handleSaveTimeAnchorInDeck = useCallback(
    (draft: Omit<TimeAnchor, 'id' | 'updatedAt'> & { id?: string }) => {
      const modalMeta = timeAnchorModalState;
      const { config: nextCfg, saved } = upsertTimeAnchor(timeAnchorConfigRef.current, draft);
      const effectiveNext: TimeAnchorConfig = modalMeta.returnToPreset
        ? nextCfg
        : {
            ...nextCfg,
            activeAnchorIdOverride: saved.id,
          };
      setTimeAnchorConfig(effectiveNext);
      void saveTimeAnchorConfig(effectiveNext).catch(() => {});
      setTimeAnchorModalState({
        open: false,
        editing: null,
        initialTimestampMs: null,
        initialTzOffset: null,
        returnToPreset: false,
        returnToDisplaySheet: false,
      });
      if (modalMeta.returnToPreset) {
        setTimeout(() => {
          setPresetModalState((prev) => ({
            open: true,
            editing: prev.editing,
            initialDraft: {
              ...prev.initialDraft,
              timeAnchorId: saved.id,
            },
          }));
        }, 120);
      } else {
        showBoundaryNotice(`已启用时间基准：${saved.emoji} ${saved.label}`, 1800);
      }
    },
    [showBoundaryNotice, timeAnchorModalState],
  );
  const handleDeleteTimeAnchorInDeck = useCallback(
    (anchorId: string) => {
      const modalMeta = timeAnchorModalState;
      const nextCfg = deleteTimeAnchor(timeAnchorConfigRef.current, anchorId);
      setTimeAnchorConfig(nextCfg);
      void saveTimeAnchorConfig(nextCfg).catch(() => {});
      setTimeAnchorModalState({
        open: false,
        editing: null,
        initialTimestampMs: null,
        initialTzOffset: null,
        returnToPreset: false,
        returnToDisplaySheet: false,
      });
      if (modalMeta.returnToPreset) {
        setTimeout(() => {
          setPresetModalState((prev) => ({ ...prev, open: true }));
        }, 120);
      }
      showBoundaryNotice('已删除时间基准', 1500);
    },
    [showBoundaryNotice, timeAnchorModalState],
  );
  const nasBrowseModeRef = useRef(nasBrowseMode);
  nasBrowseModeRef.current = nasBrowseMode;
  const nasSelectedFolderRef = useRef(nasSelectedFolder);
  nasSelectedFolderRef.current = nasSelectedFolder;
  const nasSelectedAlbumRef = useRef(nasSelectedAlbum);
  nasSelectedAlbumRef.current = nasSelectedAlbum;

  const [ownedDeck, setOwnedDeck] = useState<OwnedDeckState>(() => ({
    source: 'demo',
    serverKey: 'demo',
    scopeKey: 'demo:all:all:newest',
    mutationSeq: 0,
    deck: createInitialDeckState(loadDemoAssets()),
  }));
  const deckState = ownedDeck.deck;
  currentDeckIndexRef.current = deckState.currentIndex;

  useEffect(() => {
    if (!resumedBannerText) {
      resumeBannerAnchorIndexRef.current = null;
      return;
    }
    resumeBannerAnchorIndexRef.current = currentDeckIndexRef.current;
    if (deckDisplay.hudChromeMode === 'docked') {
      return;
    }
    const timer = setTimeout(() => {
      setResumedBannerText(null);
    }, 4500);
    return () => clearTimeout(timer);
  }, [deckDisplay.hudChromeMode, resumedBannerText]);

  useEffect(() => {
    if (
      resumedBannerText &&
      deckDisplay.hudChromeMode !== 'docked' &&
      resumeBannerAnchorIndexRef.current !== null &&
      deckState.currentIndex !== resumeBannerAnchorIndexRef.current
    ) {
      setResumedBannerText(null);
    }
  }, [deckDisplay.hudChromeMode, deckState.currentIndex, resumedBannerText]);

  const ownedDeckRef = useRef(ownedDeck);
  ownedDeckRef.current = ownedDeck;
  const fotoSidRef = useRef(fotoSid);
  fotoSidRef.current = fotoSid;
  const nasSpaceRef = useRef(nasSpace);
  nasSpaceRef.current = nasSpace;
  const [storageHydrated, setStorageHydrated] = useState(false);
  const storageHydratedRef = useRef(false);
  storageHydratedRef.current = storageHydrated;
  const clearCandidatePoolRef = useRef<
    | ((
        targetSource: PhotoSourceKind,
        targetServerKey: string,
        targetScope: CullScopeId,
        nextMonthKey: string | null,
        nextNasRatingFilter: NasRatingFilter,
      ) => void)
    | null
  >(null);

  const localReviewedRef = useRef(localReviewedStore);
  localReviewedRef.current = localReviewedStore;
  const localPendingRef = useRef(localPendingStore);
  localPendingRef.current = localPendingStore;
  const synoPendingRef = useRef(synoPendingByServer);
  synoPendingRef.current = synoPendingByServer;
  const demoReviewedRef = useRef(demoReviewedStore);
  demoReviewedRef.current = demoReviewedStore;
  const demoPendingRef = useRef(demoPendingStore);
  demoPendingRef.current = demoPendingStore;

  const getSourceStores = useCallback(
    (targetSource: PhotoSourceKind, targetServerKey: string) => {
      if (targetSource === 'local') {
        return {
          persistedReviewed: localReviewedRef.current,
          pending: localPendingRef.current,
        };
      }
      if (targetSource === 'synology') {
        return {
          persistedReviewed: {},
          pending: synoPendingRef.current[targetServerKey] ?? {},
        };
      }
      return {
        persistedReviewed: demoReviewedRef.current,
        pending: demoPendingRef.current,
      };
    },
    [],
  );

  const activePersistedReviewed = useMemo(() => {
    if (source === 'local') return localReviewedStore;
    if (source === 'demo') return demoReviewedStore;
    return {};
  }, [demoReviewedStore, localReviewedStore, source]);

  const activeSourcePending = useMemo(() => {
    if (source === 'local') return localPendingStore;
    if (source === 'synology') return synoPendingByServer[activeNasServerKey] ?? {};
    return demoPendingStore;
  }, [activeNasServerKey, demoPendingStore, localPendingStore, source, synoPendingByServer]);

  const reviewedIds = useMemo(
    () => buildEffectiveReviewedMap(allAssets, activePersistedReviewed, activeSourcePending),
    [activePersistedReviewed, activeSourcePending, allAssets],
  );

  const photoCullDebugSnapRef = useRef<Record<string, unknown>>({});
  photoCullDebugSnapRef.current = {
    viewMode,
    source,
    scope,
    nasSpace,
    nasBrowseMode,
    nasRatingFilter,
    hasFotoSid: Boolean(fotoSid),
    selectedFolderPath: nasSelectedFolder?.path ?? null,
    selectedAlbumId: nasSelectedAlbum?.id ?? null,
    loading,
    loadingMore,
    errorMsg,
    allAssetsCount: allAssets.length,
    deckAssetsCount: deckState.assets.length,
    deckCurrentIndex: deckState.currentIndex,
    pendingMutationsCount: Object.keys(deckState.pendingMutations).length,
    hasMoreAssets,
    requestEpoch: requestEpochRef.current,
    prefetchStats: prefetchControllerRef.current?.getStats() ?? null,
    metadataCacheSize: metadataCacheRef.current.size,
  };

  useEffect(() => {
    return appDebugRegistry.registerSnapshotProvider(
      'photoCull',
      () => photoCullDebugSnapRef.current,
      '光筛相册整理'
    );
  }, []);

  const dispatchDeck = useCallback((action: Parameters<typeof cullDeckReducer>[1]) => {
    setOwnedDeck((prev) => {
      const nextDeck = cullDeckReducer(prev.deck, action);
      if (nextDeck === prev.deck) return prev;
      return {
        ...prev,
        mutationSeq: prev.mutationSeq + 1,
        deck: nextDeck,
      };
    });
  }, []);

  const executeNasPageFetchWithRecoveryRef = useRef<
    | ((
        effectiveCfg: NasServerConfig,
        effectiveSid: string,
        fetchOpts: Parameters<typeof fetchNasPhotoAssetsPage>[2],
      ) => ReturnType<typeof fetchNasPhotoAssetsPage>)
    | null
  >(null);

  const applyNasLocalRatingRollback = useCallback(
    (assetId: string, revertedRating: number, fallbackAsset?: CullAsset | null) => {
      setAllAssets((prev) =>
        prev.map((a) => (a.id === assetId ? { ...a, rating: revertedRating } : a)),
      );
      setQualityExtendedAssetsById((prev) =>
        assetId in prev
          ? { ...prev, [assetId]: { ...prev[assetId], rating: revertedRating } }
          : prev,
      );
      const resolvedBase =
        fallbackAsset ??
        allAssetsRef.current.find((a) => a.id === assetId) ??
        qualityExtendedAssetsByIdRef.current[assetId];
      reviewScannerSettersRef.current?.setReviewNasAnnotated((prev) => {
        const exists = prev.assets.some((a) => a.id === assetId);
        if (!exists && revertedRating <= 0) return prev;
        const nextAssets =
          revertedRating <= 0
            ? prev.assets.filter((a) => a.id !== assetId)
            : exists
              ? prev.assets.map((a) =>
                  a.id === assetId ? { ...a, rating: revertedRating } : a,
                )
              : resolvedBase
                ? [{ ...resolvedBase, rating: revertedRating }, ...prev.assets]
                : prev.assets;
        return {
          ...prev,
          assets: nextAssets,
          starCounts: null,
        };
      });
      reviewScannerSettersRef.current?.setHomeNasStarCounts(null);
      setPostCommitOneStarAssets((prev) => {
        if (revertedRating === 1) {
          const existing = prev.find((a) => a.id === assetId);
          if (existing) {
            return prev.map((a) => (a.id === assetId ? { ...a, rating: 1 } : a));
          }
          return resolvedBase ? [...prev, { ...resolvedBase, rating: 1 }] : prev;
        }
        return prev.filter((a) => a.id !== assetId);
      });
    },
    [],
  );

  const revertSideEffectsForUndoneEntry = useCallback(
    (lastEntry: HistoryEntry, wasAlreadyCloudSynced: boolean) => {
      if (lastEntry.source === 'synology' && !wasAlreadyCloudSynced) {
        const revertedRating =
          lastEntry.prevPending?.starRating ?? lastEntry.prevAssetRating ?? 0;
        applyNasLocalRatingRollback(
          lastEntry.assetId,
          revertedRating,
          lastEntry.prevPending?.asset ?? lastEntry.newPending?.asset ?? null,
        );
        return;
      }

      if (wasAlreadyCloudSynced && fotoSid && nasCfg.host) {
        const revertedRating = lastEntry.prevAssetRating ?? 0;
        const revertedItemIds =
          lastEntry.newPending?.asset.synologyItemIds ??
          lastEntry.prevPending?.asset.synologyItemIds ??
          allAssetsRef.current.find((a) => a.id === lastEntry.assetId)?.synologyItemIds ??
          qualityExtendedAssetsByIdRef.current[lastEntry.assetId]?.synologyItemIds ??
          [];
        if (revertedItemIds.length > 0) {
          const itemSpace: SynologyPhotosSpace = lastEntry.assetId.startsWith('syno:personal:')
            ? 'personal'
            : 'shared';
          const fallbackBaseAsset =
            lastEntry.newPending?.asset ??
            lastEntry.prevPending?.asset ??
            allAssetsRef.current.find((a) => a.id === lastEntry.assetId) ??
            qualityExtendedAssetsByIdRef.current[lastEntry.assetId] ??
            null;
          applyNasLocalRatingRollback(
            lastEntry.assetId,
            revertedRating,
            fallbackBaseAsset,
          );
          const compensateUndoCloudFailure = () => {
            if (fallbackBaseAsset) {
              const safeStar: 0 | 1 | 3 | 4 | 5 =
                revertedRating === 1 ||
                revertedRating === 3 ||
                revertedRating === 4 ||
                revertedRating === 5
                  ? revertedRating
                  : 0;
              dispatchDeck({
                type: 'RETAG_ASSET',
                assetId: lastEntry.assetId,
                asset: { ...fallbackBaseAsset, rating: safeStar },
                target: { kind: 'nas_star', starRating: safeStar },
              });
            }
            setCloudSyncFailedCount((c) => Math.max(1, c));
          };
          const activeCfg = nasCfg;
          const activeSid = fotoSid;
          void updateNasPhotoRatings(
            activeCfg,
            activeSid,
            [
              {
                assetId: lastEntry.assetId,
                space: itemSpace,
                itemIds: revertedItemIds,
                rating: revertedRating,
              },
            ],
            {
              defaultSpace: nasSpace,
              onSessionExpiredRelogin: async () => {
                const relogin = await trySilentRelogin(activeCfg, 'Foto');
                if (relogin.ok) {
                  setFotoSid(relogin.sid);
                  return relogin.sid;
                }
                return null;
              },
            },
          )
            .then((res) => {
              if (res.refreshedSid) setFotoSid(res.refreshedSid);
              if (res.failedCount > 0 || res.succeededCount === 0) {
                compensateUndoCloudFailure();
              }
              logActionEvent('cull.nas.undo_cloud_revert', '撤销已上云星标并同步回退群晖评分', {
                meta: {
                  revertedRating,
                  succeededCount: res.succeededCount,
                  failedCount: res.failedCount,
                },
              });
            })
            .catch(() => {
              compensateUndoCloudFailure();
            });
        }
      }
    },
    [applyNasLocalRatingRollback, dispatchDeck, fotoSid, nasCfg, nasSpace],
  );

  const syncQualityUndoMeta = useCallback(() => {
    const stack = qualityUndoBatchesRef.current;
    setQualityUndoStackMeta({
      count: stack.length,
      topLabel: stack.length > 0 ? stack[stack.length - 1]?.label : undefined,
    });
  }, []);

  const handleUndo = useCallback(() => {
    const curDeck = ownedDeckRef.current.deck;
    if (curDeck.history.length === 0) return;
    const lastEntry = curDeck.history[curDeck.history.length - 1];
    logActionEvent('cull.deck.undo', `撤销评审操作：${lastEntry?.assetFilename ?? ''}`, {
      meta: {
        kind: lastEntry?.kind,
        assetId: lastEntry?.assetId,
        decision: lastEntry?.decision,
        prevIndex: lastEntry?.prevIndex,
        currentIndex: curDeck.currentIndex,
      },
    });
    const entriesToUndo: HistoryEntry[] = [];
    if (lastEntry?.batchId) {
      for (let i = curDeck.history.length - 1; i >= 0; i -= 1) {
        const candidate = curDeck.history[i];
        if (!candidate || candidate.batchId !== lastEntry.batchId) break;
        entriesToUndo.push(candidate);
      }
    } else if (lastEntry) {
      entriesToUndo.push(lastEntry);
    }
    pendingCapsuleRef.current = null;
    if (Platform.OS !== 'web') {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }
    dispatchDeck({ type: 'UNDO' });
    const simPending: Record<string, PendingMutation> = { ...curDeck.pendingMutations };
    for (const entry of entriesToUndo) {
      const wasAlreadyCloudSynced = Boolean(
        entry.source === 'synology' &&
          entry.decision &&
          entry.decision !== 'skip' &&
          !(entry.assetId in simPending),
      );
      revertSideEffectsForUndoneEntry(entry, wasAlreadyCloudSynced);
      if (entry.prevPending) {
        simPending[entry.assetId] = entry.prevPending;
      } else {
        delete simPending[entry.assetId];
      }
    }
    if (qualityUndoBatchesRef.current.length > 0) {
      const topBatch = qualityUndoBatchesRef.current[qualityUndoBatchesRef.current.length - 1];
      if (topBatch.historySteps > 0) {
        topBatch.historySteps -= 1;
        if (topBatch.historySteps === 0 && !topBatch.prevFalsePositiveIds) {
          qualityUndoBatchesRef.current.pop();
        }
        syncQualityUndoMeta();
      }
    }
  }, [dispatchDeck, revertSideEffectsForUndoneEntry, syncQualityUndoMeta]);

  // Web / 桌面浏览器滑卡快捷键移至下方（完整覆盖全部浮层门禁与手势模式适配）

  const handleRescuePending = useCallback(
    (assetId: string) => {
      if (Platform.OS !== 'web') {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      }
      dispatchDeck({ type: 'RESCUE_PENDING', assetId });
    },
    [dispatchDeck],
  );

  const handleRetagAsset = useCallback(
    (entry: AnnotatedReviewEntry, target: RetagTarget, batchId?: string) => {
      dispatchDeck({
        type: 'RETAG_ASSET',
        assetId: entry.assetId,
        asset: entry.asset,
        target,
        ...(batchId ? { batchId } : {}),
      });

      if (target.kind === 'nas_star') {
        const nextStar = target.starRating;
        setAllAssets((prev) =>
          prev.map((a) => (a.id === entry.assetId ? { ...a, rating: nextStar } : a)),
        );
        setQualityExtendedAssetsById((prev) =>
          entry.assetId in prev
            ? { ...prev, [entry.assetId]: { ...prev[entry.assetId], rating: nextStar } }
            : prev,
        );
        reviewScannerSettersRef.current?.setReviewNasAnnotated((prev) => {
          const exists = prev.assets.some((a) => a.id === entry.assetId);
          if (!exists && nextStar <= 0) return prev;
          const nextAssets =
            nextStar <= 0
              ? prev.assets.filter((a) => a.id !== entry.assetId)
              : exists
                ? prev.assets.map((a) =>
                    a.id === entry.assetId ? { ...a, rating: nextStar } : a,
                  )
                : [{ ...entry.asset, rating: nextStar }, ...prev.assets];
          return {
            ...prev,
            assets: nextAssets,
            starCounts: null,
          };
        });
        reviewScannerSettersRef.current?.setHomeNasStarCounts(null);
        setPostCommitOneStarAssets((prev) => {
          if (nextStar === 1) {
            const exists = prev.some((a) => a.id === entry.assetId);
            return exists
              ? prev.map((a) => (a.id === entry.assetId ? { ...a, rating: 1 } : a))
              : [...prev, { ...entry.asset, rating: 1 }];
          }
          return prev.filter((a) => a.id !== entry.assetId);
        });
        logActionEvent('cull.audit.retag', `核对改标 NAS 星标 -> ${nextStar}★`, {
          meta: { nextStar },
        });
      } else {
        logActionEvent('cull.audit.retag', `核对改标本机决策 -> ${target.decision}`, {
          meta: { decision: target.decision },
        });
      }
    },
    [dispatchDeck],
  );

  // 切卡或离开滑卡台时重置拖拽共享值、胶囊暂存与首尾边界提示
  const currentDeckAssetId = deckState.assets[deckState.currentIndex]?.id ?? null;
  const prevDeckAsset = deckState.currentIndex > 0 ? deckState.assets[deckState.currentIndex - 1] ?? null : null;
  const currentDeckAsset = deckState.assets[deckState.currentIndex] ?? null;
  const nextDeckAsset = deckState.assets[deckState.currentIndex + 1] ?? null;

  const faceQueueRef = useRef<FaceDetectionLruQueue | null>(null);
  if (!faceQueueRef.current) {
    faceQueueRef.current = new FaceDetectionLruQueue({ maxConcurrency: 2, maxCacheEntries: 512 });
  }
  const [faceQueueTick, setFaceQueueTick] = useState(0);
  const prevFaceWindowIdxRef = useRef<number>(deckState.currentIndex);
  const faceStepDirRef = useRef<'forward' | 'backward'>('forward');
  const scheduledFaceAssetIdRef = useRef<string | null>(null);
  const [faceDetectionMap, setFaceDetectionMap] = useState<Record<string, FaceDetectionResult>>({});

  // ── 智能初筛 Q4–Q7 评估、4 档范围元数据扩展、统一疑点队列与整批原子撤销 ─────────────
  const qualityCombinedAssets = useMemo<CullAsset[]>(() => {
    const extEntries = Object.values(qualityExtendedAssetsById);
    if (extEntries.length === 0) return allAssets;
    const byId = new Map<string, CullAsset>();
    for (const asset of allAssets) {
      byId.set(asset.id, asset);
    }
    for (const extAsset of extEntries) {
      if (!byId.has(extAsset.id)) {
        byId.set(extAsset.id, extAsset);
      }
    }
    return Array.from(byId.values());
  }, [allAssets, qualityExtendedAssetsById]);

  const qualityAssetsByIdMap = useMemo(() => {
    const map = new Map<string, CullAsset>();
    for (const asset of qualityCombinedAssets) {
      map.set(asset.id, asset);
    }
    return map;
  }, [qualityCombinedAssets]);

  const qualityGlobalNumberById = useMemo<Record<string, number>>(() => {
    const map: Record<string, number> = { ...qualityExtendedGlobalNumberById };
    for (let i = 0; i < allAssets.length; i += 1) {
      map[allAssets[i].id] = windowStartOffset + i + 1;
    }
    return map;
  }, [allAssets, qualityExtendedGlobalNumberById, windowStartOffset]);

  const qualityAlbumTotalCount = useMemo<number | null>(() => {
    if (
      source === 'synology' &&
      (activePreset ? 'folder' : nasBrowseMode) === 'album' &&
      nasSelectedAlbum?.itemCount &&
      nasSelectedAlbum.itemCount > 0
    ) {
      return nasSelectedAlbum.itemCount;
    }
    if (typeof serverTotalItemCount === 'number' && Number.isFinite(serverTotalItemCount)) {
      return serverTotalItemCount;
    }
    if (!hasMoreAssets && deckState.assets.length > 0) {
      return (
        windowStartOffset +
        Math.max(deckState.assets.length, nextPageOffset - windowStartOffset)
      );
    }
    return resumeBookmarks[ownedDeck.scopeKey]?.knownTotalCount ?? null;
  }, [
    activePreset,
    deckState.assets.length,
    hasMoreAssets,
    nasBrowseMode,
    nasSelectedAlbum?.itemCount,
    nextPageOffset,
    ownedDeck.scopeKey,
    resumeBookmarks,
    serverTotalItemCount,
    source,
    windowStartOffset,
  ]);

  const qualityPlannedWindow = useMemo(
    () =>
      resolveScanTargetWindow({
        rangeMode: qualityScanRangeMode,
        windowStartOffset,
        windowCount: allAssets.length,
        deckCurrentIndex: deckState.currentIndex,
        albumTotalCount: qualityAlbumTotalCount,
      }),
    [
      allAssets.length,
      deckState.currentIndex,
      qualityAlbumTotalCount,
      qualityScanRangeMode,
      windowStartOffset,
    ],
  );

  const qualityScopeSummary = useMemo<QualityScanScopeSummary>(
    () =>
      buildQualityScanScopeSummary({
        rangeMode: qualityScanRangeMode,
        windowStartOffset,
        windowCount: allAssets.length,
        deckCurrentIndex: deckState.currentIndex,
        albumTotalCount: qualityAlbumTotalCount,
        scannedRange: qualityScannedRange,
      }),
    [
      allAssets.length,
      deckState.currentIndex,
      qualityAlbumTotalCount,
      qualityScanRangeMode,
      qualityScannedRange,
      windowStartOffset,
    ],
  );

  const effectiveQualityIndex = useMemo<
    Readonly<Record<string, QualityMetricsInput | undefined>>
  >(() => {
    if (source === 'demo') {
      return DEMO_QUALITY_ANALYSIS_MAP;
    }
    return qualityIndexMap;
  }, [qualityIndexMap, source]);

  const qualityBurstRankings = useMemo(
    () => computeBurstGroupRankings(qualityCombinedAssets, effectiveQualityIndex, faceDetectionMap),
    [effectiveQualityIndex, faceDetectionMap, qualityCombinedAssets],
  );

  const qualityAssessmentsById = useMemo<Record<string, QualityAssessment>>(() => {
    const map: Record<string, QualityAssessment> = {};
    for (const asset of qualityCombinedAssets) {
      const entry = effectiveQualityIndex[asset.id];
      const faceResult = faceDetectionMap[asset.id];
      if (!entry && !faceResult && !asset.burstGroupId) continue;
      const burstInfo = asset.burstGroupId ? qualityBurstRankings[asset.burstGroupId] : null;
      map[asset.id] = evaluateAssetQuality(
        asset,
        entry,
        faceResult,
        burstInfo,
        qualityEngineMode,
      );
    }
    return map;
  }, [
    effectiveQualityIndex,
    faceDetectionMap,
    qualityBurstRankings,
    qualityCombinedAssets,
    qualityEngineMode,
  ]);

  const normalizedSuspectEntries = useMemo<NormalizedSuspectEntry[]>(
    () =>
      buildNormalizedSuspectEntries({
        assets: qualityCombinedAssets,
        assessmentsById: qualityAssessmentsById,
        isNasMode: source === 'synology',
        falsePositiveIds: qualityFalsePositiveIds,
        pendingMutations: deckState.pendingMutations,
        reviewedIds: deckState.reviewedIds,
        globalNumberById: qualityGlobalNumberById,
      }),
    [
      deckState.pendingMutations,
      deckState.reviewedIds,
      qualityAssessmentsById,
      qualityCombinedAssets,
      qualityFalsePositiveIds,
      qualityGlobalNumberById,
      source,
    ],
  );

  const pendingSuspectAssetIds = useMemo<Set<string>>(() => {
    const set = new Set<string>();
    for (const entry of normalizedSuspectEntries) {
      if (entry.status === 'pending') {
        set.add(entry.asset.id);
      }
    }
    return set;
  }, [normalizedSuspectEntries]);

  const pendingSuspectAssetIdsRef = useRef<Set<string>>(pendingSuspectAssetIds);
  pendingSuspectAssetIdsRef.current = pendingSuspectAssetIds;

  const refreshQualityIndexSnapshot = useCallback(() => {
    setQualityIndexMap(getAllPersistedQualityEntriesSnapshot());
  }, []);

  const resolveQualityScopeKey = useCallback((rangeMode: QualityScanRangeMode) => {
    const activeScopeKey = ownedDeckRef.current.scopeKey || `${sourceRef.current}:default`;
    return rangeMode === 'window'
      ? activeScopeKey
      : `${activeScopeKey}::range:${rangeMode}`;
  }, []);

  const applyFalsePositiveSetUpdate = useCallback(
    (nextSet: Set<string>) => {
      const prevSet = qualityFalsePositiveIdsRef.current;
      const added: string[] = [];
      const removed: string[] = [];
      for (const id of nextSet) {
        if (!prevSet.has(id)) added.push(id);
      }
      for (const id of prevSet) {
        if (!nextSet.has(id)) removed.push(id);
      }
      qualityFalsePositiveIdsRef.current = nextSet;
      setQualityFalsePositiveIds(nextSet);
      for (const id of added) {
        if (!id.startsWith('demo-')) {
          void markQualityFalsePositive(id, true);
        }
      }
      for (const id of removed) {
        if (!id.startsWith('demo-')) {
          void markQualityFalsePositive(id, false);
        }
      }
    },
    [],
  );

  const pushQualityUndoBatch = useCallback(
    (batch: {
      label: string;
      historySteps: number;
      prevFalsePositiveIds?: Set<string>;
    }) => {
      qualityUndoBatchesRef.current.push(batch);
      syncQualityUndoMeta();
    },
    [syncQualityUndoMeta],
  );

  const handleQualityUndo = useCallback(() => {
    const batch = qualityUndoBatchesRef.current.pop();
    if (!batch) {
      handleUndo();
      return;
    }
    syncQualityUndoMeta();

    const curDeck = ownedDeckRef.current.deck;
    const stepsToUndo = Math.min(batch.historySteps, curDeck.history.length);
    if (stepsToUndo > 0) {
      if (Platform.OS !== 'web') {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      }
      pendingCapsuleRef.current = null;
      const entriesToUndo = curDeck.history
        .slice(curDeck.history.length - stepsToUndo)
        .reverse();
      const simPending: Record<string, PendingMutation> = {
        ...curDeck.pendingMutations,
      };
      for (const entry of entriesToUndo) {
        const wasAlreadyCloudSynced = Boolean(
          entry.source === 'synology' &&
            entry.decision &&
            entry.decision !== 'skip' &&
            !(entry.assetId in simPending),
        );
        revertSideEffectsForUndoneEntry(entry, wasAlreadyCloudSynced);
        if (entry.prevPending) {
          simPending[entry.assetId] = entry.prevPending;
        } else {
          delete simPending[entry.assetId];
        }
        dispatchDeck({ type: 'UNDO' });
      }
    }

    if (batch.prevFalsePositiveIds) {
      applyFalsePositiveSetUpdate(new Set(batch.prevFalsePositiveIds));
    }
    logActionEvent('cull.quality.undo_batch', `撤销疑点处理：${batch.label}`, {
      meta: { historySteps: stepsToUndo, hasFpSnapshot: Boolean(batch.prevFalsePositiveIds) },
    });
  }, [
    applyFalsePositiveSetUpdate,
    dispatchDeck,
    handleUndo,
    revertSideEffectsForUndoneEntry,
    syncQualityUndoMeta,
  ]);

  const handleOpenQualityScanSheet = useCallback(() => {
    if (Platform.OS !== 'web') void Haptics.selectionAsync();
    refreshQualityIndexSnapshot();
    const scopeKey = resolveQualityScopeKey(qualityScanRangeModeRef.current);
    void loadQualityScanCheckpoint(scopeKey).then((cp) => {
      setQualityCheckpointOffset(cp && cp.offset > 0 ? cp.offset : null);
    });
    setSuspectTriageOpen(false);
    setCompareReviewState((prev) => (prev.open ? { ...prev, open: false } : prev));
    setQualityScanSheetOpen(true);
  }, [refreshQualityIndexSnapshot, resolveQualityScopeKey]);

  const handleChangeQualityScanRangeMode = useCallback(
    (nextMode: QualityScanRangeMode) => {
      if (qualityScanRunnerRef.current?.getProgress().status === 'running') return;
      qualityMetadataFetchCancelRef.current?.();
      qualityMetadataFetchCancelRef.current = null;
      qualityScanRunnerRef.current?.cancel();
      qualityScanRunnerRef.current = null;

      qualityScanRangeModeRef.current = nextMode;
      setQualityScanRangeMode(nextMode);
      setQualityScannedRange(null);

      const nextTarget = resolveScanTargetWindow({
        rangeMode: nextMode,
        windowStartOffset: windowStartOffsetRef.current,
        windowCount: allAssetsRef.current.length,
        deckCurrentIndex: ownedDeckRef.current.deck.currentIndex,
        albumTotalCount: qualityAlbumTotalCount,
      });
      setQualityScanProgress(createIdleQualityScanProgress(nextTarget.targetCount));
      const nextScopeKey = resolveQualityScopeKey(nextMode);
      void loadQualityScanCheckpoint(nextScopeKey).then((cp) => {
        setQualityCheckpointOffset(cp && cp.offset > 0 ? cp.offset : null);
      });
    },
    [qualityAlbumTotalCount, resolveQualityScopeKey],
  );

  const fetchQualityScopeAssets = useCallback(
    async (
      rangeMode: QualityScanRangeMode,
      isCancelled: () => boolean,
    ): Promise<{
      scanAssets: CullAsset[];
      startGlobalNumber: number;
      endGlobalNumber: number;
    } | null> => {
      const currentWindowStart = windowStartOffsetRef.current;
      const windowAssets = allAssetsRef.current;
      const targetWindow = resolveScanTargetWindow({
        rangeMode,
        windowStartOffset: currentWindowStart,
        windowCount: windowAssets.length,
        deckCurrentIndex: ownedDeckRef.current.deck.currentIndex,
        albumTotalCount: qualityAlbumTotalCount,
      });

      const localSliceStart = targetWindow.startOffset - currentWindowStart;
      if (
        sourceRef.current === 'demo' ||
        !targetWindow.isExtendedFetch ||
        (localSliceStart >= 0 &&
          targetWindow.targetCount > 0 &&
          localSliceStart + targetWindow.targetCount <= windowAssets.length)
      ) {
        const sliced =
          localSliceStart >= 0 && rangeMode !== 'window'
            ? windowAssets.slice(localSliceStart, localSliceStart + targetWindow.targetCount)
            : windowAssets;
        const startNum = targetWindow.startOffset + 1;
        const endNum =
          sliced.length > 0 ? startNum + sliced.length - 1 : targetWindow.startOffset;
        return {
          scanAssets: sliced,
          startGlobalNumber: startNum,
          endGlobalNumber: endNum,
        };
      }

      const windowById = new Map<string, CullAsset>();
      const windowGlobalById: Record<string, number> = {};
      for (let i = 0; i < windowAssets.length; i += 1) {
        windowById.set(windowAssets[i].id, windowAssets[i]);
        windowGlobalById[windowAssets[i].id] = currentWindowStart + i + 1;
      }

      const collected: CullAsset[] = [];
      const seenIds = new Set<string>();
      const extendedById: Record<string, CullAsset> = {};
      const extendedGlobalNumbers: Record<string, number> = {};

      let fetchOffset = targetWindow.startOffset;
      let canFetchMore = true;

      if (localSliceStart >= 0) {
        const prefix = windowAssets.slice(localSliceStart);
        for (const item of prefix) {
          if (seenIds.has(item.id)) continue;
          seenIds.add(item.id);
          collected.push(item);
          if (rangeMode !== 'album_all' && collected.length >= targetWindow.targetCount) {
            break;
          }
        }
        fetchOffset = Math.max(nextPageOffsetRef.current, currentWindowStart + windowAssets.length);
        canFetchMore = hasMoreAssetsRef.current;
      }

      const runEpoch = requestEpochRef.current;
      const effectiveSource = sourceRef.current;
      const presetNow = activePresetRef.current;
      const effectiveNasCfg = nasCfgRef.current;

      while (
        canFetchMore &&
        !isCancelled() &&
        runEpoch === requestEpochRef.current &&
        (rangeMode === 'album_all' || collected.length < targetWindow.targetCount)
      ) {
        let incoming: CullAsset[] = [];
        let pageNextOffset = fetchOffset;
        let pageHasMore = false;

        if (effectiveSource === 'local') {
          const page = await fetchLocalAssetsPage({
            offset: fetchOffset,
            limit: LOCAL_PAGE_SIZE,
            ascending: sortOrderRef.current === 'oldest',
          });
          incoming = page.assets;
          pageNextOffset = page.nextOffset;
          pageHasMore = page.hasMore;
        } else if (effectiveSource === 'synology') {
          const fetcher = executeNasPageFetchWithRecoveryRef.current;
          if (!fetcher || !effectiveNasCfg.host || !fotoSid) break;
          const effectiveSpace = presetNow?.space ?? nasSpace;
          const effectiveBrowseMode: NasBrowseMode = presetNow ? 'folder' : nasBrowseMode;
          const effectiveFolderPath =
            presetNow?.folderPath ??
            (effectiveBrowseMode === 'folder' ? nasSelectedFolder?.path ?? '' : '');
          const page = await fetcher(effectiveNasCfg, fotoSid, {
            space: effectiveSpace,
            browseMode: effectiveBrowseMode,
            folderPath: effectiveFolderPath || undefined,
            folderId:
              !presetNow && effectiveBrowseMode === 'folder'
                ? nasSelectedFolder?.id
                : undefined,
            albumId: effectiveBrowseMode === 'album' ? nasSelectedAlbum?.id : undefined,
            albumName: effectiveBrowseMode === 'album' ? nasSelectedAlbum?.name : undefined,
            albumPassphrase:
              effectiveBrowseMode === 'album' ? nasSelectedAlbum?.passphrase : undefined,
            sortOrder: sortOrderRef.current,
            offset: fetchOffset,
            limit: NAS_PAGE_SIZE,
            enableStemGrouping: presetNow?.enableStemGrouping ?? true,
            ratingValues:
              effectiveBrowseMode === 'album'
                ? undefined
                : nasRatingFilterRef.current === 'one_star'
                  ? [1]
                  : nasRatingFilterRef.current === 'unrated'
                    ? [0]
                    : undefined,
          });
          incoming = page.assets;
          pageNextOffset = page.nextOffset;
          pageHasMore = page.hasMore;
        } else {
          break;
        }

        if (isCancelled() || runEpoch !== requestEpochRef.current) return null;

        for (let k = 0; k < incoming.length; k += 1) {
          const rawItem = incoming[k];
          if (seenIds.has(rawItem.id)) continue;
          seenIds.add(rawItem.id);
          const resolvedItem = windowById.get(rawItem.id) ?? rawItem;
          if (!windowById.has(rawItem.id)) {
            extendedById[rawItem.id] = rawItem;
            extendedGlobalNumbers[rawItem.id] = fetchOffset + k + 1;
          }
          collected.push(resolvedItem);
          if (rangeMode !== 'album_all' && collected.length >= targetWindow.targetCount) {
            break;
          }
        }

        if (!pageHasMore || incoming.length === 0 || pageNextOffset <= fetchOffset) {
          canFetchMore = false;
        } else {
          fetchOffset = pageNextOffset;
        }
      }

      if (isCancelled() || runEpoch !== requestEpochRef.current) return null;

      if (Object.keys(extendedById).length > 0) {
        setQualityExtendedAssetsById((prev) => ({ ...prev, ...extendedById }));
      }
      if (Object.keys(extendedGlobalNumbers).length > 0) {
        setQualityExtendedGlobalNumberById((prev) => ({ ...prev, ...extendedGlobalNumbers }));
      }

      const firstId = collected[0]?.id;
      const lastId = collected[collected.length - 1]?.id;
      const startNum =
        (firstId ? extendedGlobalNumbers[firstId] ?? windowGlobalById[firstId] : undefined) ??
        targetWindow.startOffset + 1;
      const endNum =
        (lastId ? extendedGlobalNumbers[lastId] ?? windowGlobalById[lastId] : undefined) ??
        (collected.length > 0 ? startNum + collected.length - 1 : targetWindow.startOffset);

      return {
        scanAssets: collected,
        startGlobalNumber: startNum,
        endGlobalNumber: endNum,
      };
    },
    [
      fotoSid,
      nasBrowseMode,
      nasSelectedAlbum?.id,
      nasSelectedAlbum?.name,
      nasSelectedAlbum?.passphrase,
      nasSelectedFolder?.id,
      nasSelectedFolder?.path,
      nasSpace,
      qualityAlbumTotalCount,
    ],
  );

  const handleStartQualityScan = useCallback(
    (startOffsetOverride?: number) => {
      if (qualityScanRunnerRef.current?.getProgress().status === 'running') return;
      if (qualityMetadataFetchCancelRef.current) return;

      const activeRangeMode = qualityScanRangeModeRef.current;
      const scopeKey = resolveQualityScopeKey(activeRangeMode);
      const startOffset =
        typeof startOffsetOverride === 'number' && startOffsetOverride > 0
          ? startOffsetOverride
          : 0;

      let cancelled = false;
      qualityMetadataFetchCancelRef.current = () => {
        cancelled = true;
      };

      const plannedCount = qualityPlannedWindow.targetCount;
      setQualityScanProgress({
        ...createIdleQualityScanProgress(plannedCount, 0, startOffset),
        status: 'running',
        totalCount: plannedCount,
      });

      void (async () => {
        try {
          const fetched = await fetchQualityScopeAssets(activeRangeMode, () => cancelled);
          qualityMetadataFetchCancelRef.current = null;
          if (!fetched || cancelled) return;

          const { scanAssets, startGlobalNumber, endGlobalNumber } = fetched;
          const runner = createQualityScanRunner({
            scopeKey,
            assets: scanAssets,
            source: sourceRef.current,
            engine: qualityEngineMode,
            nimaModelReady,
            batchSize: qualityScanBatchSize,
            keepPreviewCached: qualityKeepPreviewCached,
            nasCfg: sourceRef.current === 'synology' ? nasCfgRef.current : null,
            startOffset,
            getFaceResult: (asset) => faceDetectionMap[asset.id],
            shouldYieldToCurrentCard: () =>
              Boolean(
                deckState.assets[deckState.currentIndex]?.id &&
                  scheduledFaceAssetIdRef.current ===
                    deckState.assets[deckState.currentIndex]?.id,
              ),
            onProgress: (progress) => {
              setQualityScanProgress(progress);
              if (progress.status === 'paused') {
                setQualityCheckpointOffset(
                  progress.currentOffset > 0 ? progress.currentOffset : null,
                );
                if (progress.scannedCount > 0) {
                  setQualityScannedRange({
                    startGlobalNumber,
                    endGlobalNumber,
                    count: scanAssets.length,
                  });
                }
              } else if (progress.status === 'completed') {
                setQualityCheckpointOffset(null);
                setQualityScannedRange({
                  startGlobalNumber,
                  endGlobalNumber,
                  count: scanAssets.length,
                });
              }
            },
            onBatchResults: () => {
              refreshQualityIndexSnapshot();
            },
          });
          qualityScanRunnerRef.current = runner;
          await (startOffset > 0 ? runner.resume() : runner.start());
          refreshQualityIndexSnapshot();
        } catch (err) {
          qualityMetadataFetchCancelRef.current = null;
          if (!cancelled) {
            setQualityScanProgress({
              ...createIdleQualityScanProgress(plannedCount, 0, startOffset),
              status: 'error',
              errorMessage: err instanceof Error ? err.message : '拉取扫描范围失败',
            });
          }
        }
      })();
    },
    [
      deckState.assets,
      deckState.currentIndex,
      faceDetectionMap,
      fetchQualityScopeAssets,
      nimaModelReady,
      qualityEngineMode,
      qualityKeepPreviewCached,
      qualityPlannedWindow.targetCount,
      qualityScanBatchSize,
      refreshQualityIndexSnapshot,
      resolveQualityScopeKey,
    ],
  );

  const handlePauseQualityScan = useCallback(() => {
    if (qualityMetadataFetchCancelRef.current) {
      qualityMetadataFetchCancelRef.current();
      qualityMetadataFetchCancelRef.current = null;
      setQualityScanProgress((prev) => ({ ...prev, status: 'paused' }));
      return;
    }
    qualityScanRunnerRef.current?.pause();
  }, []);

  const handleResumeQualityScan = useCallback(() => {
    const existing = qualityScanRunnerRef.current;
    if (existing && existing.getProgress().status === 'paused') {
      void existing.resume().then(() => {
        refreshQualityIndexSnapshot();
      });
      return;
    }
    handleStartQualityScan(qualityCheckpointOffset ?? 0);
  }, [handleStartQualityScan, qualityCheckpointOffset, refreshQualityIndexSnapshot]);

  const handleResetQualityCheckpoint = useCallback(() => {
    qualityMetadataFetchCancelRef.current?.();
    qualityMetadataFetchCancelRef.current = null;
    qualityScanRunnerRef.current?.cancel();
    qualityScanRunnerRef.current = null;
    const scopeKey = resolveQualityScopeKey(qualityScanRangeModeRef.current);
    void clearQualityScanCheckpoint(scopeKey);
    setQualityCheckpointOffset(null);
    setQualityScannedRange(null);
    setQualityScanProgress(createIdleQualityScanProgress(qualityPlannedWindow.targetCount));
  }, [qualityPlannedWindow.targetCount, resolveQualityScopeKey]);

  const handleOpenSuspectTriage = useCallback(() => {
    if (Platform.OS !== 'web') void Haptics.selectionAsync();
    setCompareReviewState((prev) => (prev.open ? { ...prev, open: false } : prev));
    setSuspectTriageOpen(true);
  }, []);

  const handleOpenCompareReview = useCallback(
    (assetId: string, orderedSuspectIds: string[]) => {
      setSuspectTriageOpen(false);
      setCompareReviewState({
        open: true,
        suspectAssetId: assetId,
        orderedSuspectIds,
      });
    },
    [],
  );

  const handleToggleQualityFalsePositive = useCallback(
    (assetId: string, flagged: boolean) => {
      const nextSet = new Set(qualityFalsePositiveIdsRef.current);
      if (flagged) nextSet.add(assetId);
      else nextSet.delete(assetId);
      applyFalsePositiveSetUpdate(nextSet);
    },
    [applyFalsePositiveSetUpdate],
  );

  const buildRetagEntry = useCallback(
    (asset: CullAsset): AnnotatedReviewEntry => ({
      assetId: asset.id,
      asset,
      decision: asset.source === 'synology' ? 'skip' : 'keep',
      starRating: asset.rating,
      isPendingSync: false,
      isCloudSynced: asset.source === 'synology' && (asset.rating ?? 0) > 0,
      updatedAt: Date.now(),
    }),
    [],
  );

  const handleDismissSuspectFromCompare = useCallback(
    (asset: CullAsset) => {
      const curDeck = ownedDeckRef.current.deck;
      const prevFalsePositiveIds = new Set(qualityFalsePositiveIdsRef.current);
      const mark = resolveCurrentAssetMark({
        asset,
        pending: curDeck.pendingMutations[asset.id] ?? null,
        reviewedDecision: curDeck.reviewedIds[asset.id],
      });
      const isCurrentlyDismissed = prevFalsePositiveIds.has(asset.id) && !mark.isRejected;

      const nextSet = new Set(prevFalsePositiveIds);
      if (isCurrentlyDismissed) {
        nextSet.delete(asset.id);
        applyFalsePositiveSetUpdate(nextSet);
        pushQualityUndoBatch({
          label: '撤销恢复',
          historySteps: 0,
          prevFalsePositiveIds,
        });
        logActionEvent('cull.quality.restore_suspect', '恢复已排除疑点为待确认');
        return;
      }

      nextSet.add(asset.id);
      applyFalsePositiveSetUpdate(nextSet);
      let historySteps = 0;
      if (mark.isRejected) {
        handleRetagAsset(
          buildRetagEntry(asset),
          sourceRef.current === 'synology'
            ? { kind: 'nas_star', starRating: 0 }
            : { kind: 'local_decision', decision: 'unreviewed' },
        );
        historySteps = 1;
      }
      pushQualityUndoBatch({
        label: '撤销排除',
        historySteps,
        prevFalsePositiveIds,
      });
      logActionEvent('cull.quality.dismiss_suspect', '排除疑点并保持原有星标不变', {
        meta: { revertedReject: historySteps > 0 },
      });
    },
    [
      applyFalsePositiveSetUpdate,
      buildRetagEntry,
      handleRetagAsset,
      pushQualityUndoBatch,
    ],
  );

  const handleRetagAssetFromCompare = useCallback(
    (asset: CullAsset, target: RetagTarget) => {
      const prevFalsePositiveIds = new Set(qualityFalsePositiveIdsRef.current);
      const isRejectTarget =
        target.kind === 'nas_star'
          ? target.starRating === 1
          : target.decision === 'trash';
      if (isRejectTarget && prevFalsePositiveIds.has(asset.id)) {
        const nextSet = new Set(prevFalsePositiveIds);
        nextSet.delete(asset.id);
        applyFalsePositiveSetUpdate(nextSet);
      }
      handleRetagAsset(buildRetagEntry(asset), target);
      pushQualityUndoBatch({
        label: isRejectTarget ? '撤销淘汰' : '撤销改标',
        historySteps: 1,
        prevFalsePositiveIds,
      });
    },
    [
      applyFalsePositiveSetUpdate,
      buildRetagEntry,
      handleRetagAsset,
      pushQualityUndoBatch,
    ],
  );

  const handleBatchRejectSuspects = useCallback(
    (assetIds: string[]) => {
      if (assetIds.length === 0) return;
      const prevFalsePositiveIds = new Set(qualityFalsePositiveIdsRef.current);
      const nextSet = new Set(prevFalsePositiveIds);
      let fpChanged = false;
      for (const id of assetIds) {
        if (nextSet.delete(id)) fpChanged = true;
      }
      if (fpChanged) {
        applyFalsePositiveSetUpdate(nextSet);
      }

      const target: RetagTarget =
        sourceRef.current === 'synology'
          ? { kind: 'nas_star', starRating: 1 }
          : { kind: 'local_decision', decision: 'trash' };
      let count = 0;
      for (const id of assetIds) {
        const asset = qualityAssetsByIdMap.get(id);
        if (!asset) continue;
        handleRetagAsset(buildRetagEntry(asset), target);
        count += 1;
      }
      if (count > 0) {
        pushQualityUndoBatch({
          label: count > 1 ? `撤销本批 (${count})` : '撤销淘汰',
          historySteps: count,
          prevFalsePositiveIds,
        });
        logActionEvent(
          'cull.quality.batch_reject',
          `智能初筛批量淘汰 ${count} 张疑点照片`,
          { meta: { count, source: sourceRef.current } },
        );
      }
    },
    [
      applyFalsePositiveSetUpdate,
      buildRetagEntry,
      handleRetagAsset,
      pushQualityUndoBatch,
      qualityAssetsByIdMap,
    ],
  );

  const handleBatchRejectBurstOthersFromCompare = useCallback(
    (keepAssetId: string, rejectAssetIds: string[]) => {
      const nasNow = sourceRef.current === 'synology';
      const curDeck = ownedDeckRef.current.deck;
      const prevFalsePositiveIds = new Set(qualityFalsePositiveIdsRef.current);
      const plan = planSafeBurstKeepBest({
        bestAssetId: keepAssetId,
        rankedAssetIds: [keepAssetId, ...rejectAssetIds],
        assetsById: qualityAssetsByIdMap,
        isNasMode: nasNow,
        falsePositiveIds: prevFalsePositiveIds,
        pendingMutations: curDeck.pendingMutations,
        reviewedIds: curDeck.reviewedIds,
      });

      const nextSet = new Set(prevFalsePositiveIds);
      let fpChanged = false;
      for (const id of plan.rejectAssetIds) {
        if (nextSet.delete(id)) fpChanged = true;
      }
      if (fpChanged) {
        applyFalsePositiveSetUpdate(nextSet);
      }

      let historySteps = 0;
      const keepAsset = qualityAssetsByIdMap.get(plan.keepAssetId);
      if (keepAsset && plan.shouldWriteKeepMark) {
        handleRetagAsset(
          buildRetagEntry(keepAsset),
          nasNow
            ? { kind: 'nas_star', starRating: 3 }
            : { kind: 'local_decision', decision: 'keep' },
        );
        historySteps += 1;
      }

      const rejectTarget: RetagTarget = nasNow
        ? { kind: 'nas_star', starRating: 1 }
        : { kind: 'local_decision', decision: 'trash' };
      for (const id of plan.rejectAssetIds) {
        const targetAsset = qualityAssetsByIdMap.get(id);
        if (!targetAsset) continue;
        handleRetagAsset(buildRetagEntry(targetAsset), rejectTarget);
        historySteps += 1;
      }

      if (historySteps > 0) {
        pushQualityUndoBatch({
          label: `撤销连拍 (${historySteps})`,
          historySteps,
          prevFalsePositiveIds,
        });
      }
    },
    [
      applyFalsePositiveSetUpdate,
      buildRetagEntry,
      handleRetagAsset,
      pushQualityUndoBatch,
      qualityAssetsByIdMap,
    ],
  );
  const [faceInspectState, setFaceInspectState] = useState<{ active: boolean; faceIndex: number }>({
    active: false,
    faceIndex: 0,
  });
  const [pendingFaceLatchId, setPendingFaceLatchId] = useState<string | null>(null);
  const [showDetectingPill, setShowDetectingPill] = useState(false);
  const [zoomLockMode, setZoomLockMode] = useState<ZoomLockMode>('off');
  const [manualZoomAnchor, setManualZoomAnchor] = useState<ManualZoomAnchor | null>(null);
  const manualZoomAnchorRef = useRef<ManualZoomAnchor | null>(null);
  const lastEvaluatedManualAssetIdRef = useRef<string | null>(null);
  const clearManualZoomAnchor = useCallback(() => {
    manualZoomAnchorRef.current = null;
    setManualZoomAnchor(null);
  }, []);
  const trackedFaceAnchorRef = useRef<{ x: number; y: number; boxWidth?: number } | null>(null);
  const preserveFaceInspectAcrossStepRef = useRef(false);
  const prevFaceInspectAssetIdRef = useRef<string | null>(null);
  const [guideHasSeen, setGuideHasSeen] = useState(false);
  const [deckGuideHasSeen, setDeckGuideHasSeen] = useState(false);
  const [guideHydrated, setGuideHydrated] = useState(false);
  const everUsedZoomLockRef = useRef(false);
  if (deckState.zoomLocked || zoomLockMode !== 'off') {
    everUsedZoomLockRef.current = true;
  }
  const [guideModalState, setGuideModalState] = useState<{
    open: boolean;
    tab: GestureGuideTab;
    autoTriggered: boolean;
  }>({
    open: false,
    tab: 'deck_1x',
    autoTriggered: false,
  });
  const wasFaceInspectActiveRef = useRef(false);
  const resolvedNasUrisRef = useRef(resolvedNasUris);
  resolvedNasUrisRef.current = resolvedNasUris;
  const nasCfgRef = useRef(nasCfg);
  nasCfgRef.current = nasCfg;

  useEffect(() => {
    const queue = faceQueueRef.current;
    if (!queue) return;
    return queue.subscribeState(() => {
      setFaceQueueTick((t) => (t + 1) % 1_000_000);
    });
  }, []);

  const currentFaceResult = currentDeckAssetId ? faceDetectionMap[currentDeckAssetId] : undefined;
  const currentAssetFaces = useMemo<DetectedFace[]>(() => {
    return currentFaceResult?.faces ?? [];
  }, [currentFaceResult]);
  const isCurrentFullReady = Boolean(
    currentFaceResult && currentFaceResult.precision !== 'coarse',
  );
  const isCurrentQueueActive = Boolean(
    currentDeckAssetId &&
      faceQueueTick >= 0 &&
      faceQueueRef.current?.isAssetActiveOrPending(currentDeckAssetId),
  );
  const isCurrentDetecting = Boolean(
    viewMode === 'deck' &&
      currentDeckAsset?.mediaType === 'photo' &&
      currentDeckAssetId &&
      !isCurrentFullReady &&
      (source === 'demo' || VisionFaceDetector.isSupported()) &&
      (isCurrentQueueActive || scheduledFaceAssetIdRef.current !== currentDeckAssetId),
  );

  const runAssetFaceDetection = useCallback(
    async (
      rawAsset: CullAsset,
      emitStage?: (partial: FaceDetectionResult) => void,
    ): Promise<FaceDetectionResult | null> => {
      if (rawAsset.mediaType !== 'photo') {
        return {
          assetId: rawAsset.id,
          imageWidth: rawAsset.width || 0,
          imageHeight: rawAsset.height || 0,
          faces: [],
          durationMs: 0,
          precision: 'full',
        };
      }
      if (rawAsset.source === 'demo') {
        return getDemoFaceDetectionResult(rawAsset);
      }
      await ensureFaceIndexHydrated();
      const fp = buildAssetFaceFingerprint(rawAsset);
      const diskHit = getPersistedFaceResult(rawAsset.id, fp);
      if (diskHit) {
        return diskHit;
      }
      if (!VisionFaceDetector.isSupported()) {
        return null;
      }
      if (rawAsset.source === 'local') {
        try {
          const res = await VisionFaceDetector.detectFacesAsync({
            assetId: rawAsset.id,
            fileUri: rawAsset.previewUri || rawAsset.uri,
            localIdentifier: rawAsset.id,
            maxDimension: 1280,
          });
          if (res) {
            recordPersistedFaceResult(res, fp);
          }
          return res;
        } catch (err) {
          logErrorEvent('cull.face.detect_error', `本机端侧验脸异常：${err instanceof Error ? err.message : String(err)}`, {
            meta: { source: 'local' },
          });
          throw err;
        }
      }
      if (rawAsset.source === 'synology') {
        const cachedLocal =
          resolvedNasUrisRef.current[`${rawAsset.id}:preview`] ??
          resolvedNasUrisRef.current[rawAsset.id];
        const targetUrl = rawAsset.previewUri || rawAsset.uri;
        let expoPreviewCachePath: string | null = null;
        if (!cachedLocal && targetUrl && !targetUrl.startsWith('file://') && !targetUrl.startsWith('/')) {
          try {
            expoPreviewCachePath = (await Image.getCachePathAsync(targetUrl)) ?? null;
          } catch {
            expoPreviewCachePath = null;
          }
        }
        let localFileUri: string | null = cachedLocal ?? expoPreviewCachePath;

        if (!localFileUri) {
          const cachedThumbFromRef = resolvedNasUrisRef.current[`${rawAsset.id}:thumb`];
          let cachedThumbUri: string | null = cachedThumbFromRef ?? null;
          if (
            !cachedThumbUri &&
            rawAsset.thumbUri &&
            !rawAsset.thumbUri.startsWith('file://') &&
            !rawAsset.thumbUri.startsWith('/')
          ) {
            try {
              cachedThumbUri = (await Image.getCachePathAsync(rawAsset.thumbUri)) ?? null;
            } catch {
              cachedThumbUri = null;
            }
          } else if (!cachedThumbUri && rawAsset.thumbUri) {
            cachedThumbUri = rawAsset.thumbUri;
          }

          if (cachedThumbUri && emitStage) {
            const releaseThumbUri = acquireCacheLease(cachedThumbUri, 30_000);
            const releaseThumbId = acquireCacheLease(rawAsset.id, 30_000);
            try {
              const coarseRes = await VisionFaceDetector.detectFacesAsync({
                assetId: rawAsset.id,
                fileUri: cachedThumbUri,
                maxDimension: 640,
                fastBoxesOnly: true,
              });
              if (coarseRes) {
                emitStage({ ...coarseRes, precision: coarseRes.precision ?? 'coarse' });
              }
            } catch {
              // 缩略图粗检失败静默跳过，继续等待高清图完整验脸
            } finally {
              releaseThumbUri();
              releaseThumbId();
            }
          }

          const downloadedUri = await resolveNasVisionCacheUri(
            nasCfgRef.current,
            targetUrl,
            `${rawAsset.id}_preview`,
            {
              assetId: rawAsset.id,
              ownerUserId: rawAsset.ownerUserId,
              folderId: rawAsset.folderId,
              mediaType: rawAsset.mediaType,
              routeKind: nasCfgRef.current.resolvedRoute,
            },
          );
          if (!downloadedUri) {
            return null;
          }
          localFileUri = downloadedUri;
          setResolvedNasUris((prev) =>
            prev[`${rawAsset.id}:preview`]
              ? prev
              : { ...prev, [`${rawAsset.id}:preview`]: downloadedUri },
          );
        }

        const releaseUri = localFileUri ? acquireCacheLease(localFileUri, 30_000) : null;
        const releaseId = acquireCacheLease(rawAsset.id, 30_000);
        try {
          const fullRes = await VisionFaceDetector.detectFacesAsync({
            assetId: rawAsset.id,
            fileUri: localFileUri,
            maxDimension: 1280,
          });
          if (fullRes) {
            recordPersistedFaceResult(fullRes, fp);
          }
          return fullRes;
        } catch (err) {
          logErrorEvent('cull.face.detect_error', `NAS 端侧验脸异常：${err instanceof Error ? err.message : String(err)}`, {
            meta: { source: 'synology' },
          });
          throw err;
        } finally {
          releaseUri?.();
          releaseId?.();
        }
      }
      return null;
    },
    [],
  );

  // 退出滑卡台返回首页或进入待结算复查视图时，非阻塞触发后台全 5 桶缓存回收
  useEffect(() => {
    const prev = prevViewModeForGcRef.current;
    prevViewModeForGcRef.current = viewMode;
    if ((prev === 'deck' && viewMode === 'home') || (prev !== 'review' && viewMode === 'review')) {
      scheduleBackgroundCacheGc('foreground_idle', { tlsOnly: false });
    }
  }, [viewMode]);

  // 滑卡台预检测队列：按步进方向调度当前卡及前后预热窗口，切卡自动取消过期低优请求
  useEffect(() => {
    if (viewMode !== 'deck' || !currentDeckAsset) {
      scheduledFaceAssetIdRef.current = null;
      return;
    }
    const queue = faceQueueRef.current;
    if (!queue) return;

    const dir = inferStepDirection(
      prevFaceWindowIdxRef.current,
      deckState.currentIndex,
      faceStepDirRef.current,
    );
    prevFaceWindowIdxRef.current = deckState.currentIndex;
    faceStepDirRef.current = dir;
    scheduledFaceAssetIdRef.current = currentDeckAsset.id;

    const offsets = planFaceDetectionWindowOffsets(dir);
    const targets = offsets
      .map(({ offset, priority }) => {
        const targetAsset = deckState.assets[deckState.currentIndex + offset];
        if (!targetAsset) return null;
        return {
          assetId: targetAsset.id,
          priority,
          run: (emitStage?: (partial: FaceDetectionResult) => void) =>
            runAssetFaceDetection(targetAsset, emitStage),
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    queue.scheduleWindow(targets, (result) => {
      setFaceDetectionMap((prev) => {
        const existing = prev[result.assetId];
        if (existing === result) return prev;
        if (existing && existing.precision !== 'coarse' && result.precision === 'coarse') {
          return prev;
        }
        return { ...prev, [result.assetId]: result };
      });
    });
  }, [currentDeckAsset, deckState.assets, deckState.currentIndex, runAssetFaceDetection, viewMode]);

  useEffect(() => {
    dragX.value = 0;
    dragY.value = 0;
    pendingCapsuleRef.current = null;
    if (boundaryTimerRef.current) {
      clearTimeout(boundaryTimerRef.current);
      boundaryTimerRef.current = null;
    }
    setBoundaryNotice(null);
  }, [currentDeckAssetId, dragX, dragY, viewMode]);

  useEffect(() => {
    setIsZoomedForMinimap(false);
    panXSV.value = 0;
    panYSV.value = 0;
  }, [currentDeckAssetId, panXSV, panYSV, viewMode]);

  // 延迟 110ms 显示「识脸中…」轻胶囊，避免 0ms 缓存命中时闪烁
  useEffect(() => {
    if (
      !isCurrentDetecting ||
      currentAssetFaces.length > 0 ||
      faceInspectState.active ||
      pendingFaceLatchId === currentDeckAssetId
    ) {
      setShowDetectingPill(false);
      return;
    }
    const timer = setTimeout(() => {
      setShowDetectingPill(true);
    }, 110);
    return () => clearTimeout(timer);
  }, [
    currentAssetFaces.length,
    currentDeckAssetId,
    faceInspectState.active,
    isCurrentDetecting,
    pendingFaceLatchId,
  ]);

  // 切卡或检出新主卡人脸时协同 `🙂 追脸锁` 与连拍连续验脸自动追焦同行主角；同卡刷新人脸结果不打断用户已手动开启的验脸模式
  useEffect(() => {
    if (viewMode !== 'deck' || !currentDeckAssetId) {
      prevFaceInspectAssetIdRef.current = null;
      preserveFaceInspectAcrossStepRef.current = false;
      setFaceInspectState((prev) => (prev.active ? { active: false, faceIndex: 0 } : prev));
      if (viewMode !== 'deck') {
        setGuideModalState((prev) => (prev.open ? { ...prev, open: false } : prev));
      }
      return;
    }
    const cardChanged = prevFaceInspectAssetIdRef.current !== currentDeckAssetId;
    prevFaceInspectAssetIdRef.current = currentDeckAssetId;
    if (zoomLockMode === 'face_track' || preserveFaceInspectAcrossStepRef.current) {
      if (currentAssetFaces.length > 0) {
        const matched = matchFaceAcrossFrames(trackedFaceAnchorRef.current, currentAssetFaces);
        const idx = matched ? Math.max(0, matched.index - 1) : 0;
        const chosen = currentAssetFaces[idx];
        if (chosen) {
          trackedFaceAnchorRef.current = {
            ...(chosen.eyeCenter ?? chosen.center),
            boxWidth: chosen.box.width,
          };
        }
        setFaceInspectState({ active: true, faceIndex: idx });
      } else if (isCurrentDetecting) {
        setFaceInspectState((prev) =>
          prev.active ? prev : { active: true, faceIndex: 0 },
        );
      } else {
        setFaceInspectState({ active: false, faceIndex: 0 });
      }
      return;
    }
    if (cardChanged) {
      setFaceInspectState((prev) => (prev.active ? { active: false, faceIndex: 0 } : prev));
      return;
    }
    setFaceInspectState((prev) => {
      if (!prev.active) return prev;
      if (currentAssetFaces.length > 0) {
        const clampedIdx = Math.min(prev.faceIndex, currentAssetFaces.length - 1);
        return clampedIdx === prev.faceIndex ? prev : { active: true, faceIndex: clampedIdx };
      }
      if (isCurrentDetecting) return prev;
      return { active: false, faceIndex: 0 };
    });
  }, [currentAssetFaces, currentDeckAssetId, isCurrentDetecting, viewMode, zoomLockMode]);

  // 手动放大态跨图切卡智能同位延续（连拍/相似构图自动保持局部位置；差异较大时自动还原 1x 并轻提示）
  useEffect(() => {
    if (viewMode !== 'deck' || !currentDeckAsset) {
      if (manualZoomAnchorRef.current) {
        clearManualZoomAnchor();
      }
      lastEvaluatedManualAssetIdRef.current = null;
      return;
    }

    if (faceInspectState.active) {
      if (manualZoomAnchorRef.current) {
        clearManualZoomAnchor();
      }
      lastEvaluatedManualAssetIdRef.current = currentDeckAsset.id;
      return;
    }

    if (currentDeckAsset.id !== lastEvaluatedManualAssetIdRef.current) {
      lastEvaluatedManualAssetIdRef.current = currentDeckAsset.id;
      const prevAnchor = manualZoomAnchorRef.current;
      if (prevAnchor && prevAnchor.scale > 1.05) {
        const isManualLocked = deckState.zoomLocked && zoomLockMode !== 'face_track';
        const { shouldCarryOver } = evaluateManualZoomCarryOver({
          anchor: prevAnchor,
          nextAsset: toComparableAssetMeta(currentDeckAsset),
          zoomLocked: isManualLocked,
        });
        if (shouldCarryOver) {
          const carried: ManualZoomAnchor = {
            ...prevAnchor,
            ...(isManualLocked ? { scale: deckState.zoomScale } : {}),
            sourceAsset: toComparableAssetMeta(currentDeckAsset),
          };
          manualZoomAnchorRef.current = carried;
          setManualZoomAnchor(carried);
        } else {
          clearManualZoomAnchor();
          showBoundaryNotice('前后照片规格差异较大，已自动还原 1x', 1400);
        }
      }
    }
  }, [
    clearManualZoomAnchor,
    currentDeckAsset,
    deckState.zoomLocked,
    deckState.zoomScale,
    faceInspectState.active,
    showBoundaryNotice,
    viewMode,
    zoomLockMode,
  ]);

  useEffect(() => {
    let mounted = true;
    void Promise.all([
      hasSeenFaceInspectGuide(AsyncStorage),
      hasSeenDeckGestureGuide(AsyncStorage),
    ])
      .then(([seenFace, seenDeck]) => {
        if (mounted) {
          setGuideHasSeen(seenFace);
          setDeckGuideHasSeen(seenDeck);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (mounted) {
          setGuideHydrated(true);
        }
      });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (
      viewMode === 'deck' &&
      guideHydrated &&
      !deckGuideHasSeen &&
      deckState.assets.length > 0 &&
      !guideModalState.open
    ) {
      setDeckGuideHasSeen(true);
      void markDeckGestureGuideSeen(AsyncStorage);
      setGuideModalState({
        open: true,
        tab: 'deck_1x',
        autoTriggered: true,
      });
    }
  }, [
    deckGuideHasSeen,
    deckState.assets.length,
    guideHydrated,
    guideModalState.open,
    viewMode,
  ]);

  useEffect(() => {
    const wasActive = wasFaceInspectActiveRef.current;
    wasFaceInspectActiveRef.current = faceInspectState.active;
    if (
      viewMode === 'deck' &&
      shouldAutoShowFaceInspectGuide({
        faceInspectActive: faceInspectState.active,
        wasFaceInspectActive: wasActive,
        hasSeenGuide: guideHasSeen,
        guideHydrated,
      })
    ) {
      setGuideHasSeen(true);
      void markFaceInspectGuideSeen(AsyncStorage);
      setGuideModalState({
        open: true,
        tab: 'face_inspect',
        autoTriggered: true,
      });
    }
  }, [faceInspectState.active, guideHasSeen, guideHydrated, viewMode]);

  useEffect(() => {
    if (deckState.history.length > 0) {
      undoPillScale.value = 0.93;
      undoPillScale.value = withTiming(1, { duration: 160 });
    }
  }, [deckState.history.length, undoPillScale]);

  // 启动水合：迁移旧版 v1 数据与历史 NAS 目录配置，加载 v2 分源草稿与偏好，并与 Keychain 紧凑备份合流自愈
  useEffect(() => {
    (async () => {
      try {
        const [cfg, sid, pass, rawCompactBackup] = await Promise.all([
          loadNasConfig(),
          getStoredSid('Foto'),
          getStoredPassword(),
          Platform.OS !== 'web'
            ? SecureStore.getItemAsync(COMPACT_CULL_CONTEXT_BACKUP_V1_KEY).catch(() => null)
            : Promise.resolve(null),
        ]);
        let effectiveCfg = cfg;
        if (
          !effectiveCfg.host.trim() &&
          effectiveCfg.connectionMode === 'quickconnect' &&
          effectiveCfg.quickConnectId.trim() &&
          sid
        ) {
          try {
            effectiveCfg = await resolveQuickConnectConfig(effectiveCfg);
            await saveNasConfig(effectiveCfg);
          } catch {
            // keep recovered quickConnectId/account for UI
          }
        }
        const rawHydrated = await hydratePhotoCullStorage(AsyncStorage, effectiveCfg);
        const parsedBackup = parseCompactCullContextBackup(rawCompactBackup);
        const { merged, restoredFromBackup } = mergeHydratedWithCompactBackup(
          rawHydrated,
          parsedBackup,
        );

        setLocalReviewedStore(merged.localReviewed);
        setLocalPendingStore(merged.localPending);
        setSynoPendingByServer(merged.synoPendingByServer);
        const sortedPresets = sortCameraPresets(merged.cameraPresets);
        setCameraPresets(sortedPresets);
        setCameraPresetTombstones(merged.cameraPresetTombstones ?? []);
        if (merged.capsules) {
          setLocalCapsules(merged.capsules);
        }
        setResumeBookmarks(merged.resumeBookmarks);
        resumeBookmarksRef.current = merged.resumeBookmarks;
        setRecentNasScopes(merged.recentNasScopes);
        recentNasScopesRef.current = merged.recentNasScopes;
        setGestureMode(merged.prefs.gestureMode);
        setSortOrder(merged.prefs.sortOrder);
        setActivePresetId(merged.prefs.activePresetId ?? null);
        setNasSpace(merged.prefs.nasSpace ?? 'shared');
        setAutoSyncNasRatings(merged.prefs.autoSyncNasRatings ?? true);
        latestPersistedLastSessionRef.current = merged.prefs.lastSession ?? null;
        lastNasSessionRef.current =
          merged.prefs.lastNasSession ??
          (merged.prefs.lastSession?.source === 'synology'
            ? merged.prefs.lastSession
            : null);
        lastLocalSessionChangedAtRef.current = merged.prefs.lastSessionUpdatedAt ?? 0;

        if (restoredFromBackup) {
          void savePhotoCullPrefsV1(AsyncStorage, merged.prefs).catch(() => {});
          void saveResumeBookmarksV1(AsyncStorage, merged.resumeBookmarks).catch(() => {});
          void saveRecentNasScopesV1(AsyncStorage, merged.recentNasScopes).catch(() => {});
          void saveCameraPresetsV1(AsyncStorage, sortedPresets).catch(() => {});
        }

        if (merged.migratedLegacyPreset) {
          await saveNasConfig(effectiveCfg);
        }
        setNasCfg(effectiveCfg);
        syncFormInputsFromConfig(effectiveCfg, pass);
        if (sid) setFotoSid(sid);
        const trustedDid = await getStoredDeviceIdForConfig(effectiveCfg).catch(() => null);
        setHasTrustedDevice(Boolean(trustedDid));

        const lastSession = merged.prefs.lastSession;
        if (lastSession) {
          if (
            lastSession.source === 'synology' &&
            Boolean(
              sid ||
                effectiveCfg.host.trim() ||
                effectiveCfg.account.trim() ||
                effectiveCfg.quickConnectId.trim(),
            )
          ) {
            const matchedPreset = lastSession.activePresetId
              ? sortedPresets.find((p) => p.id === lastSession.activePresetId) ?? null
              : null;
            setSource('synology');
            setScope(lastSession.scope || 'nas_folder');
            setActiveMonthKey(lastSession.monthKey ?? null);
            setNasSpace(matchedPreset ? matchedPreset.space : lastSession.nasSpace);
            setNasBrowseMode(matchedPreset ? 'folder' : lastSession.nasBrowseMode);
            setNasSelectedFolder(
              matchedPreset
                ? { path: matchedPreset.folderPath }
                : lastSession.nasFolder ?? null,
            );
            setNasSelectedAlbum(matchedPreset ? null : lastSession.nasAlbum ?? null);
            setNasRatingFilter(lastSession.nasRatingFilter);
            setActivePresetId(matchedPreset ? matchedPreset.id : null);
            if (
              sid &&
              (effectiveCfg.host.trim() ||
                (effectiveCfg.connectionMode === 'quickconnect' &&
                  effectiveCfg.quickConnectId.trim()))
            ) {
              pendingAutoRestoreRef.current = {
                session: lastSession,
                cfg: effectiveCfg,
                sid,
                presets: sortedPresets,
              };
            }
          } else if (lastSession.source === 'local') {
            setSource('local');
            setScope(lastSession.scope || 'all');
            setActiveMonthKey(lastSession.monthKey ?? null);
            pendingAutoRestoreRef.current = {
              session: lastSession,
              cfg: effectiveCfg,
              sid,
              presets: sortedPresets,
            };
          }
        } else if (
          sid &&
          (effectiveCfg.host.trim() ||
            (effectiveCfg.connectionMode === 'quickconnect' &&
              effectiveCfg.quickConnectId.trim()))
        ) {
          // 重装后 AsyncStorage prefs 丢失但钥匙串仍保留会话与自愈后的 NAS 配置：自动续接 NAS 相册
          const fallbackSession: CullSessionContext = {
            source: 'synology',
            scope: 'nas_folder',
            monthKey: null,
            nasSpace: 'personal',
            nasBrowseMode: 'timeline',
            nasFolder: null,
            nasAlbum: null,
            nasRatingFilter: 'unrated',
            activePresetId: null,
          };
          setSource('synology');
          setScope('nas_folder');
          setActiveMonthKey(null);
          setNasSpace('personal');
          setNasBrowseMode('timeline');
          setNasSelectedFolder(null);
          setNasSelectedAlbum(null);
          setNasRatingFilter('unrated');
          setActivePresetId(null);
          pendingAutoRestoreRef.current = {
            session: fallbackSession,
            cfg: effectiveCfg,
            sid,
            presets: sortedPresets,
          };
        }
      } catch {
        // 保持内存安全默认态
      } finally {
        setStorageHydrated(true);
        refreshQuickCacheUsage();
      }
    })();
  }, []);

  // 按 ownedDeck.source 与 ownedDeck.serverKey 精确同步并即时落盘草稿（零跨源污染、零幽灵照片）
  useEffect(() => {
    if (!storageHydrated || ownedDeck.mutationSeq === 0) return;
    if (ownedDeck.source === 'local') {
      const nextLocalReviewed = reconcileLocalPersistedReviewedIds(
        localReviewedRef.current,
        ownedDeck.deck.assets,
        ownedDeck.deck.reviewedIds,
        ownedDeck.deck.pendingMutations,
      );
      localReviewedRef.current = nextLocalReviewed;
      localPendingRef.current = ownedDeck.deck.pendingMutations;
      setLocalReviewedStore(nextLocalReviewed);
      setLocalPendingStore(ownedDeck.deck.pendingMutations);
      void saveLocalReviewedV2(AsyncStorage, nextLocalReviewed).catch(() => {});
      void saveLocalPendingV2(AsyncStorage, ownedDeck.deck.pendingMutations).catch(() => {});
    } else if (ownedDeck.source === 'synology') {
      const prevServerPending = synoPendingRef.current[ownedDeck.serverKey] ?? {};
      const currServerPending = ownedDeck.deck.pendingMutations;
      const clearedEntries: {
        assetId: string;
        space: SynologyPhotosSpace;
        itemIds: number[];
        decision: CullDecision;
        rating: number;
        updatedAt: number;
        clearedAt: number;
      }[] = [];
      let pendingAddedOrUpdated = false;
      const nowTs = Date.now();

      for (const [assetId, prevMut] of Object.entries(prevServerPending)) {
        if (!(assetId in currServerPending) && assetId.startsWith('syno:')) {
          clearedEntries.push({
            assetId,
            space: assetId.startsWith('syno:personal:') ? 'personal' : 'shared',
            itemIds: prevMut.asset.synologyItemIds ?? [],
            decision: prevMut.decision,
            rating: prevMut.starRating ?? 0,
            updatedAt: prevMut.createdAt,
            clearedAt: Math.max(nowTs, prevMut.createdAt + 1),
          });
        }
      }
      const activeScopeMeta: {
        space: SynologyPhotosSpace;
        folderId?: number;
        albumId?: number;
        scopeKey: string;
      } = {
        space: activePresetRef.current?.space ?? nasSpaceRef.current,
        folderId:
          !activePresetRef.current && nasBrowseModeRef.current === 'folder'
            ? nasSelectedFolderRef.current?.id
            : undefined,
        albumId:
          !activePresetRef.current && nasBrowseModeRef.current === 'album'
            ? nasSelectedAlbumRef.current?.id
            : undefined,
        scopeKey: `${ownedDeck.serverKey}|${activePresetRef.current?.space ?? nasSpaceRef.current}|${activePresetRef.current ? 'folder' : nasBrowseModeRef.current}|${
          !activePresetRef.current && nasBrowseModeRef.current === 'album'
            ? nasSelectedAlbumRef.current?.id ?? ''
            : activePresetRef.current?.folderPath ??
              nasSelectedFolderRef.current?.id ??
              nasSelectedFolderRef.current?.path ??
              ''
        }`,
      };
      const stampedCurrServerPending: Record<string, PendingMutation> = {};
      for (const [assetId, currMut] of Object.entries(currServerPending)) {
        const prevMut = prevServerPending[assetId];
        if (!prevMut || prevMut.createdAt !== currMut.createdAt || prevMut.starRating !== currMut.starRating) {
          pendingAddedOrUpdated = true;
        }
        stampedCurrServerPending[assetId] =
          currMut.scopeKey || currMut.folderId !== undefined || currMut.albumId !== undefined
            ? currMut
            : {
                ...currMut,
                space: currMut.space ?? activeScopeMeta.space,
                scopeKey: activeScopeMeta.scopeKey,
                ...(activeScopeMeta.folderId !== undefined
                  ? { folderId: activeScopeMeta.folderId }
                  : currMut.asset.folderId !== undefined
                    ? { folderId: currMut.asset.folderId }
                    : {}),
                ...(activeScopeMeta.albumId !== undefined
                  ? { albumId: activeScopeMeta.albumId }
                  : {}),
              };
      }

      const nextByServer = { ...synoPendingRef.current };
      if (Object.keys(stampedCurrServerPending).length > 0) {
        nextByServer[ownedDeck.serverKey] = stampedCurrServerPending;
      } else {
        delete nextByServer[ownedDeck.serverKey];
      }
      synoPendingRef.current = nextByServer;
      setSynoPendingByServer(nextByServer);
      void saveSynoPendingV2(AsyncStorage, nextByServer).catch(() => {});

      if (clearedEntries.length > 0) {
        void recordLocalSynoPendingTombstones({
          serverKey: ownedDeck.serverKey,
          entries: clearedEntries,
        });
      } else if (pendingAddedOrUpdated) {
        emitLocalSyncDomainEdited('pendingRatings');
      }
    } else {
      const nextDemoReviewed = reconcileReviewedIds(
        demoReviewedRef.current,
        ownedDeck.deck.assets,
        ownedDeck.deck.reviewedIds,
      );
      for (const pendingId of Object.keys(ownedDeck.deck.pendingMutations)) {
        delete nextDemoReviewed[pendingId];
      }
      demoReviewedRef.current = nextDemoReviewed;
      demoPendingRef.current = ownedDeck.deck.pendingMutations;
      setDemoReviewedStore(nextDemoReviewed);
      setDemoPendingStore(ownedDeck.deck.pendingMutations);
    }
  }, [ownedDeck, storageHydrated]);

  // 持久化交互偏好与上次活跃评审上下文（退出重进工具直接接续原范围）
  useEffect(() => {
    if (!storageHydrated) return;
    const lastSession: CullSessionContext = {
      source,
      scope,
      monthKey: activeMonthKey,
      nasSpace,
      nasBrowseMode,
      nasFolder: nasSelectedFolder,
      nasAlbum: nasSelectedAlbum,
      nasRatingFilter,
      activePresetId,
    };
    latestPersistedLastSessionRef.current = lastSession;
    if (lastSession.source === 'synology') {
      lastNasSessionRef.current = lastSession;
    }
    void savePhotoCullPrefsV1(AsyncStorage, {
      gestureMode,
      sortOrder,
      activePresetId,
      nasSpace,
      autoSyncNasRatings,
      lastSession,
      lastNasSession: lastNasSessionRef.current,
      ...(lastLocalSessionChangedAtRef.current > 0
        ? { lastSessionUpdatedAt: lastLocalSessionChangedAtRef.current }
        : {}),
    }).catch(() => {});
  }, [
    activeMonthKey,
    activePresetId,
    autoSyncNasRatings,
    gestureMode,
    nasBrowseMode,
    nasRatingFilter,
    nasSelectedAlbum,
    nasSelectedFolder,
    nasSpace,
    scope,
    sortOrder,
    source,
    storageHydrated,
  ]);

  // 紧凑镜像关键上下文到 Keychain（防重装/清缓存丢范围，NAS 登出不清除）
  useEffect(() => {
    if (!storageHydrated || Platform.OS === 'web') return;
    const lastSession: CullSessionContext = {
      source,
      scope,
      monthKey: activeMonthKey,
      nasSpace,
      nasBrowseMode,
      nasFolder: nasSelectedFolder,
      nasAlbum: nasSelectedAlbum,
      nasRatingFilter,
      activePresetId,
    };
    if (compactBackupTimerRef.current) clearTimeout(compactBackupTimerRef.current);
    compactBackupTimerRef.current = setTimeout(() => {
      compactBackupTimerRef.current = null;
      const payload = buildCompactCullContextBackup({
        prefs: {
          gestureMode,
          sortOrder,
          activePresetId,
          nasSpace,
          autoSyncNasRatings,
          lastSession,
        },
        recentNasScopes,
        resumeBookmarks,
        cameraPresets,
      });
      void SecureStore.setItemAsync(COMPACT_CULL_CONTEXT_BACKUP_V1_KEY, payload, {
        keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
      }).catch(() => {});
    }, 400);
    return () => {
      if (compactBackupTimerRef.current) {
        clearTimeout(compactBackupTimerRef.current);
        compactBackupTimerRef.current = null;
      }
    };
  }, [
    activeMonthKey,
    activePresetId,
    autoSyncNasRatings,
    cameraPresets,
    gestureMode,
    nasBrowseMode,
    nasRatingFilter,
    nasSelectedAlbum,
    nasSelectedFolder,
    nasSpace,
    recentNasScopes,
    resumeBookmarks,
    scope,
    sortOrder,
    source,
    storageHydrated,
  ]);

  const getScopeKeyForParams = useCallback(
    (params: {
      targetSource: PhotoSourceKind;
      targetServerKey: string;
      nextScope: CullScopeId;
      nextSortOrder?: CullSortOrder;
      nextMonthKey?: string | null;
      nextNasSpace?: SynologyPhotosSpace;
      nextNasBrowseMode?: NasBrowseMode;
      nextNasFolderPath?: string;
      nextNasFolderId?: number;
      nextNasAlbumId?: number;
      nextNasRatingFilter?: NasRatingFilter;
      nextPresetId?: string | null;
    }) =>
      buildCullScopeBookmarkKey({
        source: params.targetSource,
        serverKey: params.targetServerKey,
        scope: params.nextScope,
        monthKey: params.nextMonthKey ?? null,
        sortOrder: params.nextSortOrder ?? sortOrder,
        nasSpace: params.nextNasSpace ?? nasSpace,
        nasBrowseMode: params.nextNasBrowseMode ?? nasBrowseMode,
        nasFolderPath: params.nextNasFolderPath ?? nasSelectedFolder?.path,
        nasFolderId: params.nextNasFolderId ?? nasSelectedFolder?.id,
        nasAlbumId: params.nextNasAlbumId ?? nasSelectedAlbum?.id,
        nasRatingFilter: params.nextNasRatingFilter ?? nasRatingFilter,
        activePresetId:
          params.nextPresetId !== undefined ? params.nextPresetId : activePresetId,
      }),
    [
      activePresetId,
      nasBrowseMode,
      nasRatingFilter,
      nasSelectedAlbum?.id,
      nasSelectedFolder?.id,
      nasSelectedFolder?.path,
      nasSpace,
      sortOrder,
    ],
  );

  const rebuildDeckForSource = useCallback(
    (
      targetSource: PhotoSourceKind,
      targetServerKey: string,
      pool: CullAsset[],
      nextScope: CullScopeId,
      nextSortOrder: CullSortOrder = sortOrder,
      nextMonthKey: string | null = activeMonthKey,
      nextNasRatingFilter: NasRatingFilter = nasRatingFilter,
      scopeOverrides?: {
        nasSpace?: SynologyPhotosSpace;
        nasBrowseMode?: NasBrowseMode;
        nasFolderPath?: string;
        nasFolderId?: number;
        nasAlbumId?: number;
        activePresetId?: string | null;
        preserveBookmark?: boolean;
      },
    ): CullAsset[] => {
      const { persistedReviewed, pending: rawPending } = getSourceStores(
        targetSource,
        targetServerKey,
      );
      let pending = rawPending;
      if (targetSource === 'synology' && pool.length > 0 && Object.keys(rawPending).length > 0) {
        const poolById = new Map(pool.map((a) => [a.id, a] as const));
        let enriched = false;
        const hydratedPending: Record<string, PendingMutation> = {};
        for (const [id, mut] of Object.entries(rawPending)) {
          const real = poolById.get(id);
          if (real && !mut.asset.uri) {
            hydratedPending[id] = { ...mut, asset: real };
            enriched = true;
          } else {
            hydratedPending[id] = mut;
          }
        }
        if (enriched) {
          pending = hydratedPending;
          synoPendingRef.current = {
            ...synoPendingRef.current,
            [targetServerKey]: hydratedPending,
          };
          setSynoPendingByServer(synoPendingRef.current);
        }
      }
      const effectiveRev = buildEffectiveReviewedMap(pool, persistedReviewed, pending);
      const filtered =
        targetSource === 'synology'
          ? filterNasAssetsByRating(pool, nextNasRatingFilter, pending, {
              sortOrder: nextSortOrder,
              monthKey: nextMonthKey,
              scope: nextScope,
            })
          : filterAssetsByScope(pool, nextScope, effectiveRev, {
              sortOrder: nextSortOrder,
              monthKey: nextMonthKey,
            });
      const targetScopeKey = getScopeKeyForParams({
        targetSource,
        targetServerKey,
        nextScope,
        nextSortOrder,
        nextMonthKey,
        nextNasSpace: scopeOverrides?.nasSpace,
        nextNasBrowseMode: scopeOverrides?.nasBrowseMode,
        nextNasFolderPath: scopeOverrides?.nasFolderPath,
        nextNasFolderId: scopeOverrides?.nasFolderId,
        nextNasAlbumId: scopeOverrides?.nasAlbumId,
        nextNasRatingFilter,
        nextPresetId: scopeOverrides?.activePresetId,
      });
      const bookmark =
        scopeOverrides?.preserveBookmark === false
          ? null
          : resumeBookmarksRef.current[targetScopeKey] ?? null;
      const resumedIndex = resolveResumeDeckIndex(filtered, bookmark, nextSortOrder);
      const restoredSkips = (bookmark?.sessionSkippedIds ?? []).filter((id) =>
        filtered.some((a) => a.id === id),
      );
      setOwnedDeck({
        source: targetSource,
        serverKey: targetServerKey,
        scopeKey: targetScopeKey,
        mutationSeq: 0,
        deck: createInitialDeckState(
          filtered,
          effectiveRev,
          pending,
          restoredSkips,
          resumedIndex,
        ),
      });
      return filtered;
    },
    [activeMonthKey, getScopeKeyForParams, getSourceStores, nasRatingFilter, sortOrder],
  );

  const clearCandidatePool = useCallback(
    (
      targetSource: PhotoSourceKind,
      targetServerKey: string,
      targetScope: CullScopeId,
      nextMonthKey: string | null,
      nextNasRatingFilter: NasRatingFilter,
      scopeOverrides?: Parameters<typeof rebuildDeckForSource>[7],
    ) => {
      setAllAssets([]);
      setNextPageOffset(0);
      setWindowStartOffset(0);
      windowStartOffsetRef.current = 0;
      setHasMoreAssets(false);
      setServerTotalItemCount(null);
      setFaceDetectionMap({});
      faceQueueRef.current?.clear();
      inFlightThumbKeysRef.current.clear();
      prefetchControllerRef.current?.reset();
      qualityMetadataFetchCancelRef.current?.();
      qualityMetadataFetchCancelRef.current = null;
      qualityScanRunnerRef.current?.cancel();
      qualityScanRunnerRef.current = null;
      qualityScanRangeModeRef.current = 'window';
      setQualityScanRangeMode('window');
      setQualityExtendedAssetsById({});
      setQualityExtendedGlobalNumberById({});
      setQualityScannedRange(null);
      setQualityCheckpointOffset(null);
      setQualityScanProgress(createIdleQualityScanProgress(0));
      qualityUndoBatchesRef.current = [];
      syncQualityUndoMeta();
      clearManualZoomAnchor();
      lastEvaluatedManualAssetIdRef.current = null;
      rebuildDeckForSource(
        targetSource,
        targetServerKey,
        [],
        targetScope,
        sortOrder,
        nextMonthKey,
        nextNasRatingFilter,
        scopeOverrides,
      );
    },
    [clearManualZoomAnchor, rebuildDeckForSource, sortOrder, syncQualityUndoMeta],
  );
  clearCandidatePoolRef.current = clearCandidatePool;

  const executeNasPageFetchWithRecovery = useCallback(
    async (
      effectiveCfg: NasServerConfig,
      effectiveSid: string,
      fetchOpts: Parameters<typeof fetchNasPhotoAssetsPage>[2],
    ) => {
      try {
        return await fetchNasPhotoAssetsPage(effectiveCfg, effectiveSid, fetchOpts);
      } catch (nasErr) {
        if (
          nasErr instanceof SynologyNetworkError &&
          effectiveCfg.connectionMode === 'quickconnect' &&
          !qcReresolveInFlightRef.current
        ) {
          qcReresolveInFlightRef.current = true;
          try {
            const reconnected = await tryReconnectQuickConnect(effectiveCfg);
            if (reconnected) {
              setNasCfg(reconnected);
              return await fetchNasPhotoAssetsPage(reconnected, effectiveSid, fetchOpts);
            }
            throw nasErr;
          } finally {
            qcReresolveInFlightRef.current = false;
          }
        }
        if (
          nasErr instanceof SynologyApiError &&
          nasErr.isSessionExpired &&
          !silentReloginInFlightRef.current
        ) {
          silentReloginInFlightRef.current = true;
          try {
            const relogin = await trySilentRelogin(effectiveCfg, 'Foto');
            if (relogin.ok) {
              setFotoSid(relogin.sid);
              return await fetchNasPhotoAssetsPage(effectiveCfg, relogin.sid, fetchOpts);
            }
            if (relogin.reason === 'two_factor_required') {
              enterNasOtpStep(
                relogin.deviceTokenExpired
                  ? '此设备的可信状态已失效，请重新输入 6 位验证码续期相册会话'
                  : '相册会话已过期，请输入 6 位验证码重新验证',
              );
              throw new Error('相册会话已过期，请完成 2FA 验证');
            }
            throw nasErr;
          } finally {
            silentReloginInFlightRef.current = false;
          }
        }
        throw nasErr;
      }
    },
    [enterNasOtpStep],
  );
  executeNasPageFetchWithRecoveryRef.current = executeNasPageFetchWithRecovery;

  const refreshSource = useCallback(
    async (
      targetSource?: PhotoSourceKind,
      nasOverrides?: {
        cfg?: NasServerConfig;
        sid?: string;
        space?: SynologyPhotosSpace;
        browseMode?: NasBrowseMode;
        folderPath?: string;
        folderId?: number;
        album?: NasAlbumEntry | null;
        ratingFilter?: NasRatingFilter;
        enableStemGrouping?: boolean;
        presetForError?: CameraReviewPreset | null;
        enterDeckIfNonEmpty?: boolean;
        resetPoolBeforeFetch?: boolean;
        resetScopeToRoot?: boolean;
        scopeOverride?: CullScopeId;
        monthKeyOverride?: string | null;
        seekRawOffset?: number;
        forceFromStart?: boolean;
      },
    ) => {
      requestEpochRef.current += 1;
      const reqEpoch = requestEpochRef.current;
      const refreshStartedAt = Date.now();

      const active = targetSource ?? source;
      const effectiveCfg = nasOverrides?.cfg ?? nasCfg;
      const effectiveSid = nasOverrides?.sid ?? fotoSid;
      const effectivePreset =
        nasOverrides?.presetForError !== undefined ? nasOverrides.presetForError : activePreset;
      const effectiveSpace = nasOverrides?.space ?? effectivePreset?.space ?? nasSpace;
      const effectiveBrowseMode: NasBrowseMode =
        nasOverrides?.browseMode ??
        (effectivePreset ? 'folder' : nasBrowseMode);
      const effectiveFolderPath =
        nasOverrides?.folderPath !== undefined
          ? nasOverrides.folderPath
          : effectivePreset?.folderPath ??
            (effectiveBrowseMode === 'folder' ? nasSelectedFolder?.path ?? '' : '');
      const effectiveFolderId =
        nasOverrides?.folderId !== undefined
          ? nasOverrides.folderId
          : effectivePreset
            ? undefined
            : effectiveBrowseMode === 'folder'
              ? nasSelectedFolder?.id
              : undefined;
      const effectiveAlbum =
        nasOverrides?.album !== undefined ? nasOverrides.album : nasSelectedAlbum;
      const effectiveRatingFilter =
        nasOverrides?.ratingFilter ?? nasRatingFilter;
      const effectiveStemGrouping =
        nasOverrides?.enableStemGrouping ?? effectivePreset?.enableStemGrouping ?? true;
      const targetServerKey =
        active === 'synology' ? buildNasPendingServerKey(effectiveCfg) : active;
      const rootScope: CullScopeId = active === 'synology' ? 'nas_folder' : 'all';
      const shouldResetScope = targetSource !== undefined || Boolean(nasOverrides?.resetScopeToRoot);
      const targetScope: CullScopeId =
        nasOverrides?.scopeOverride ?? (shouldResetScope ? rootScope : scope);
      const effectiveMonthKey =
        nasOverrides?.monthKeyOverride !== undefined
          ? nasOverrides.monthKeyOverride
          : shouldResetScope
            ? null
            : activeMonthKey;
      const scopeOverridesForKey = {
        nasSpace: effectiveSpace,
        nasBrowseMode: effectiveBrowseMode,
        nasFolderPath: effectiveFolderPath,
        nasFolderId: effectiveFolderId,
        nasAlbumId: effectiveBrowseMode === 'album' ? effectiveAlbum?.id : undefined,
        activePresetId: effectivePreset?.id ?? null,
        preserveBookmark:
          !nasOverrides?.forceFromStart && typeof nasOverrides?.seekRawOffset !== 'number',
      };
      const expectedScopeKey = getScopeKeyForParams({
        targetSource: active,
        targetServerKey,
        nextScope: targetScope,
        nextSortOrder: sortOrder,
        nextMonthKey: effectiveMonthKey,
        nextNasSpace: effectiveSpace,
        nextNasBrowseMode: effectiveBrowseMode,
        nextNasFolderPath: effectiveFolderPath,
        nextNasFolderId: effectiveFolderId,
        nextNasAlbumId: effectiveBrowseMode === 'album' ? effectiveAlbum?.id : undefined,
        nextNasRatingFilter: effectiveRatingFilter,
        nextPresetId: effectivePreset?.id ?? null,
      });

      logActionEvent('cull.refresh.start', `开始加载评审范围 (${active})`, {
        meta: {
          reqEpoch,
          source: active,
          scopeKey: expectedScopeKey,
          ...(active === 'synology'
            ? {
                space: effectiveSpace,
                browseMode: effectiveBrowseMode,
                folderPath: effectiveFolderPath || '/',
                folderId: effectiveFolderId,
                albumId: effectiveBrowseMode === 'album' ? effectiveAlbum?.id : undefined,
                albumName: effectiveBrowseMode === 'album' ? effectiveAlbum?.name : undefined,
                albumType: effectiveBrowseMode === 'album' ? effectiveAlbum?.type : undefined,
                albumShared: effectiveBrowseMode === 'album' ? effectiveAlbum?.shared : undefined,
                albumItemCount:
                  effectiveBrowseMode === 'album' ? effectiveAlbum?.itemCount : undefined,
                enableStemGrouping: effectiveStemGrouping,
                hasPassphrase:
                  effectiveBrowseMode === 'album' && Boolean(effectiveAlbum?.passphrase?.trim()),
                ratingFilter: effectiveRatingFilter,
                presetName: effectivePreset?.name,
              }
            : {}),
        },
      });

      if (shouldResetScope || nasOverrides?.scopeOverride !== undefined) {
        setScope(targetScope);
      }
      if (shouldResetScope || nasOverrides?.monthKeyOverride !== undefined) {
        setActiveMonthKey(effectiveMonthKey);
      }

      setLoading(true);
      setErrorMsg(null);
      setCommitNotice(null);
      setMissingPresetInfo(null);
      setPostCommitStarBatchDone(false);
      setPostCommitOneStarAssets([]);
      loadingMoreRef.current = false;
      setLoadingMore(false);

      if (nasOverrides?.resetPoolBeforeFetch || targetSource !== undefined) {
        clearCandidatePool(
          active,
          targetServerKey,
          targetScope,
          effectiveMonthKey,
          effectiveRatingFilter,
          scopeOverridesForKey,
        );
      }

      let activeNasCfg = effectiveCfg;
      try {
        let loaded: CullAsset[] = [];
        let rawTotalFetched = 0;
        let nextOffset = 0;
        let more = false;
        let startOffset = 0;
        let nasTotalCount: number | null = null;
        let autoSelectedNotice: string | null = null;
        const bookmarkForScope = resumeBookmarksRef.current[expectedScopeKey] ?? null;
        const pageSize =
          active === 'synology' ? NAS_PAGE_SIZE : active === 'local' ? LOCAL_PAGE_SIZE : 100;
        const targetRawOffset =
          typeof nasOverrides?.seekRawOffset === 'number'
            ? Math.max(0, Math.floor(nasOverrides.seekRawOffset))
            : !nasOverrides?.forceFromStart && bookmarkForScope
              ? estimateBookmarkRawAnchorOffset(bookmarkForScope)
              : 0;
        const seekPlan =
          active === 'demo'
            ? { shouldSparseSeek: false, startOffset: 0, pagesToFetch: 1 }
            : computeDirectSeekWindowOffset({ targetRawOffset, pageSize });
        startOffset = seekPlan.startOffset;

        if (active === 'demo') {
          loaded = loadDemoAssets();
          nextOffset = loaded.length;
          more = false;
          startOffset = 0;
        } else if (active === 'local') {
          const perm = await requestLocalPhotoPermission();
          if (reqEpoch !== requestEpochRef.current) return;
          setLocalPerm(
            perm.granted ? (perm.accessPrivileges === 'limited' ? 'limited' : 'all') : 'denied',
          );
          if (!perm.granted) throw new Error('未获得系统相册权限，请在系统设置开启');
          let page = await fetchLocalAssetsPage({
            offset: startOffset,
            limit: LOCAL_PAGE_SIZE,
            ascending: sortOrder === 'oldest',
          });
          if (reqEpoch !== requestEpochRef.current) return;
          if (page.assets.length === 0 && startOffset > 0) {
            startOffset = 0;
            page = await fetchLocalAssetsPage({
              offset: 0,
              limit: LOCAL_PAGE_SIZE,
              ascending: sortOrder === 'oldest',
            });
            if (reqEpoch !== requestEpochRef.current) return;
          }
          loaded = page.assets;
          nextOffset = page.nextOffset;
          more = page.hasMore;
          if (seekPlan.pagesToFetch >= 2 && more && startOffset > 0) {
            const secondPage = await fetchLocalAssetsPage({
              offset: nextOffset,
              limit: LOCAL_PAGE_SIZE,
              ascending: sortOrder === 'oldest',
            });
            if (reqEpoch !== requestEpochRef.current) return;
            loaded = mergePaginatedAssets(loaded, secondPage.assets, { reclusterBursts: true });
            nextOffset = secondPage.nextOffset;
            more = secondPage.hasMore;
          }
        } else if (active === 'synology') {
          if (
            !activeNasCfg.host.trim() &&
            activeNasCfg.connectionMode === 'quickconnect' &&
            activeNasCfg.quickConnectId.trim() &&
            effectiveSid
          ) {
            try {
              activeNasCfg = await resolveQuickConnectConfig(activeNasCfg);
              await saveNasConfig(activeNasCfg);
              if (reqEpoch !== requestEpochRef.current) return;
              setNasCfg(activeNasCfg);
            } catch {
              // keep recovered quickConnectId/account for UI
            }
          }
          if (!activeNasCfg.host.trim() || !effectiveSid) {
            openNasModal();
            clearCandidatePool(
              'synology',
              targetServerKey,
              targetScope,
              effectiveMonthKey,
              effectiveRatingFilter,
              scopeOverridesForKey,
            );
            throw new Error(
              effectiveSid &&
                activeNasCfg.connectionMode === 'quickconnect' &&
                activeNasCfg.quickConnectId.trim()
                ? 'QuickConnect 暂未解析到可用地址，请在登录面板重新连接群晖 NAS'
                : '请先连接群晖 NAS 相册账号',
            );
          }
          let page = await executeNasPageFetchWithRecovery(activeNasCfg, effectiveSid, {
            space: effectiveSpace,
            browseMode: effectiveBrowseMode,
            folderPath: effectiveFolderPath || undefined,
            folderId: effectiveFolderId,
            albumId: effectiveBrowseMode === 'album' ? effectiveAlbum?.id : undefined,
            albumName: effectiveBrowseMode === 'album' ? effectiveAlbum?.name : undefined,
            albumPassphrase:
              effectiveBrowseMode === 'album' ? effectiveAlbum?.passphrase : undefined,
            sortOrder,
            offset: startOffset,
            limit: NAS_PAGE_SIZE,
            enableStemGrouping: effectiveStemGrouping,
            includeTotalCount: true,
            ratingValues:
              effectiveBrowseMode === 'album'
                ? undefined
                : effectiveRatingFilter === 'one_star'
                  ? [1]
                  : effectiveRatingFilter === 'unrated'
                    ? [0]
                    : undefined,
          });
          if (reqEpoch !== requestEpochRef.current) {
            logActionEvent('cull.refresh.stale_dropped', '丢弃过期的 NAS 评审范围请求结果', {
              meta: { staleEpoch: reqEpoch, currentEpoch: requestEpochRef.current },
            });
            return;
          }
          if (page.assets.length === 0 && startOffset > 0) {
            startOffset = 0;
            page = await executeNasPageFetchWithRecovery(activeNasCfg, effectiveSid, {
              space: effectiveSpace,
              browseMode: effectiveBrowseMode,
              folderPath: effectiveFolderPath || undefined,
              folderId: effectiveFolderId,
              albumId: effectiveBrowseMode === 'album' ? effectiveAlbum?.id : undefined,
              albumName: effectiveBrowseMode === 'album' ? effectiveAlbum?.name : undefined,
              albumPassphrase:
                effectiveBrowseMode === 'album' ? effectiveAlbum?.passphrase : undefined,
              sortOrder,
              offset: 0,
              limit: NAS_PAGE_SIZE,
              enableStemGrouping: effectiveStemGrouping,
              includeTotalCount: true,
              ratingValues:
                effectiveBrowseMode === 'album'
                  ? undefined
                  : effectiveRatingFilter === 'one_star'
                    ? [1]
                    : effectiveRatingFilter === 'unrated'
                      ? [0]
                      : undefined,
            });
            if (reqEpoch !== requestEpochRef.current) return;
          }
          loaded = page.assets;
          rawTotalFetched += page.rawCount;
          nextOffset = page.nextOffset;
          more = page.hasMore;
          nasTotalCount = page.totalCount ?? null;
          if (page.autoSelectedFolder) {
            setNasBrowseMode('folder');
            setNasSelectedFolder(page.autoSelectedFolder);
            autoSelectedNotice = `当前账号无共享空间全库管理权限，已自动进入共享目录「${page.autoSelectedFolder.path}」`;
          }
          if (seekPlan.pagesToFetch >= 2 && more && startOffset > 0) {
            const secondPage = await executeNasPageFetchWithRecovery(activeNasCfg, effectiveSid, {
              space: effectiveSpace,
              browseMode: effectiveBrowseMode,
              folderPath: effectiveFolderPath || undefined,
              folderId: effectiveFolderId,
              albumId: effectiveBrowseMode === 'album' ? effectiveAlbum?.id : undefined,
              albumName: effectiveBrowseMode === 'album' ? effectiveAlbum?.name : undefined,
              albumPassphrase:
                effectiveBrowseMode === 'album' ? effectiveAlbum?.passphrase : undefined,
              sortOrder,
              offset: nextOffset,
              limit: NAS_PAGE_SIZE,
              enableStemGrouping: effectiveStemGrouping,
              ratingValues:
                effectiveBrowseMode === 'album'
                  ? undefined
                  : effectiveRatingFilter === 'one_star'
                    ? [1]
                    : effectiveRatingFilter === 'unrated'
                      ? [0]
                      : undefined,
            });
            if (reqEpoch !== requestEpochRef.current) return;
            rawTotalFetched += secondPage.rawCount;
            loaded = mergePaginatedAssets(loaded, secondPage.assets);
            nextOffset = secondPage.nextOffset;
            more = secondPage.hasMore;
          }
        }

        // 若存在深分页断点或窗口起点/首屏被待提交草稿覆盖，做有界窗口对齐（直达跳转不触发额外回溯）
        if (
          bookmarkForScope &&
          !nasOverrides?.forceFromStart &&
          typeof nasOverrides?.seekRawOffset !== 'number' &&
          active !== 'demo'
        ) {
          const { persistedReviewed, pending } = getSourceStores(active, targetServerKey);
          if (seekPlan.shouldSparseSeek && startOffset > 0) {
            const anchorReady = loaded.some((a) => a.id === bookmarkForScope.anchorAssetId);
            if (!anchorReady && bookmarkForScope.anchorCreatedAt > 0 && loaded.length > 0) {
              const firstCreatedAt = loaded[0].createdAt;
              const passedAnchor =
                sortOrder === 'oldest'
                  ? firstCreatedAt > bookmarkForScope.anchorCreatedAt
                  : firstCreatedAt < bookmarkForScope.anchorCreatedAt;
              if (passedAnchor) {
                const backStart = Math.max(0, startOffset - pageSize);
                const backLimit = startOffset - backStart;
                if (backLimit > 0) {
                  if (active === 'synology') {
                    const backPage = await executeNasPageFetchWithRecovery(
                      activeNasCfg,
                      effectiveSid!,
                      {
                        space: effectiveSpace,
                        browseMode: effectiveBrowseMode,
                        folderPath: effectiveFolderPath || undefined,
                        folderId: effectiveFolderId,
                        albumId: effectiveBrowseMode === 'album' ? effectiveAlbum?.id : undefined,
                        albumName:
                          effectiveBrowseMode === 'album' ? effectiveAlbum?.name : undefined,
                        albumPassphrase:
                          effectiveBrowseMode === 'album'
                            ? effectiveAlbum?.passphrase
                            : undefined,
                        sortOrder,
                        offset: backStart,
                        limit: backLimit,
                        enableStemGrouping: effectiveStemGrouping,
                        ratingValues:
                          effectiveBrowseMode === 'album'
                            ? undefined
                            : effectiveRatingFilter === 'one_star'
                              ? [1]
                              : effectiveRatingFilter === 'unrated'
                                ? [0]
                                : undefined,
                      },
                    );
                    if (reqEpoch !== requestEpochRef.current) return;
                    rawTotalFetched += backPage.rawCount;
                    loaded = mergePaginatedAssets(backPage.assets, loaded);
                    startOffset = backStart;
                  } else if (active === 'local') {
                    const backPage = await fetchLocalAssetsPage({
                      offset: backStart,
                      limit: backLimit,
                      ascending: sortOrder === 'oldest',
                    });
                    if (reqEpoch !== requestEpochRef.current) return;
                    loaded = mergePaginatedAssets(backPage.assets, loaded, {
                      reclusterBursts: true,
                    });
                    startOffset = backStart;
                  }
                }
              }
            }
          }

          let extraPages = 0;
          const maxForwardPages = seekPlan.shouldSparseSeek ? 2 : 4;
          while (more && extraPages < maxForwardPages && loaded.length < 400) {
            const effectiveRevNow = buildEffectiveReviewedMap(loaded, persistedReviewed, pending);
            const filteredPreview =
              active === 'synology'
                ? filterNasAssetsByRating(loaded, effectiveRatingFilter, pending, {
                    sortOrder,
                    monthKey: effectiveMonthKey,
                    scope: targetScope,
                  })
                : filterAssetsByScope(loaded, targetScope, effectiveRevNow, {
                    sortOrder,
                    monthKey: effectiveMonthKey,
                  });
            const anchorReady = loaded.some((a) => a.id === bookmarkForScope.anchorAssetId);
            const needReachAnchor = seekPlan.shouldSparseSeek
              ? !anchorReady &&
                bookmarkForScope.anchorCreatedAt > 0 &&
                loaded.length > 0 &&
                (sortOrder === 'oldest'
                  ? loaded[loaded.length - 1].createdAt < bookmarkForScope.anchorCreatedAt
                  : loaded[loaded.length - 1].createdAt > bookmarkForScope.anchorCreatedAt)
              : bookmarkForScope.loadedOffset > nextOffset && !anchorReady;
            const needUnveilNext = filteredPreview.length === 0;
            if (!needReachAnchor && !needUnveilNext) {
              break;
            }
            if (active === 'synology') {
              const extraPage = await executeNasPageFetchWithRecovery(activeNasCfg, effectiveSid!, {
                space: effectiveSpace,
                browseMode: effectiveBrowseMode,
                folderPath: effectiveFolderPath || undefined,
                folderId: effectiveFolderId,
                albumId: effectiveBrowseMode === 'album' ? effectiveAlbum?.id : undefined,
                albumName: effectiveBrowseMode === 'album' ? effectiveAlbum?.name : undefined,
                albumPassphrase:
                  effectiveBrowseMode === 'album' ? effectiveAlbum?.passphrase : undefined,
                sortOrder,
                offset: nextOffset,
                limit: NAS_PAGE_SIZE,
                enableStemGrouping: effectiveStemGrouping,
                ratingValues:
                  effectiveBrowseMode === 'album'
                    ? undefined
                    : effectiveRatingFilter === 'one_star'
                      ? [1]
                      : effectiveRatingFilter === 'unrated'
                        ? [0]
                        : undefined,
              });
              if (reqEpoch !== requestEpochRef.current) return;
              rawTotalFetched += extraPage.rawCount;
              loaded = mergePaginatedAssets(loaded, extraPage.assets);
              nextOffset = extraPage.nextOffset;
              more = extraPage.hasMore;
            } else if (active === 'local') {
              const extraPage = await fetchLocalAssetsPage({
                offset: nextOffset,
                limit: LOCAL_PAGE_SIZE,
                ascending: sortOrder === 'oldest',
              });
              if (reqEpoch !== requestEpochRef.current) return;
              loaded = mergePaginatedAssets(loaded, extraPage.assets, { reclusterBursts: true });
              nextOffset = extraPage.nextOffset;
              more = extraPage.hasMore;
            }
            extraPages += 1;
          }
        }

        if (reqEpoch !== requestEpochRef.current) {
          logActionEvent('cull.refresh.stale_dropped', '丢弃过期的评审范围请求结果', {
            meta: { staleEpoch: reqEpoch, currentEpoch: requestEpochRef.current },
          });
          return;
        }
        windowStartOffsetRef.current = startOffset;
        setWindowStartOffset(startOffset);
        setAllAssets(loaded);
        setNextPageOffset(nextOffset);
        setHasMoreAssets(more);
        setServerTotalItemCount(nasTotalCount);
        const filteredDeck = rebuildDeckForSource(
          active,
          targetServerKey,
          loaded,
          targetScope,
          sortOrder,
          effectiveMonthKey,
          effectiveRatingFilter,
          scopeOverridesForKey,
        );
        if (typeof nasOverrides?.seekRawOffset === 'number' && filteredDeck.length > 0) {
          dispatchDeck({
            type: 'JUMP_TO_INDEX',
            index: Math.min(
              Math.max(0, nasOverrides.seekRawOffset - startOffset),
              filteredDeck.length - 1,
            ),
          });
        } else if (
          active === 'synology' &&
          !nasOverrides?.forceFromStart &&
          filteredDeck.length > 0
        ) {
          const cachedRemote = latestRemoteBookmarksRef.current[expectedScopeKey];
          const lastAppliedTs = appliedRemoteBookmarkTsByScopeRef.current[expectedScopeKey] ?? 0;
          if (cachedRemote && cachedRemote.bookmark.updatedAt > lastAppliedTs) {
            const currentLocalIdx = bookmarkForScope
              ? resolveResumeDeckIndex(filteredDeck, bookmarkForScope, sortOrder)
              : 0;
            const autoJump = resolveAutoJumpDecisionWithPersistence({
              scopeKey: expectedScopeKey,
              assets: filteredDeck,
              localBookmark: bookmarkForScope,
              remoteCandidate: cachedRemote,
              currentLocalIndex: currentLocalIdx,
              sortOrder,
            });
            if (autoJump.shouldAutoJump) {
              appliedRemoteBookmarkTsByScopeRef.current[expectedScopeKey] =
                autoJump.remoteUpdatedAt;
              dispatchDeck({ type: 'JUMP_TO_INDEX', index: autoJump.targetIndex });
              if (cloudAutoJumpTimerRef.current) clearTimeout(cloudAutoJumpTimerRef.current);
              setCloudAutoJumpBanner({
                deviceLabel: autoJump.deviceLabel,
                targetIndex: autoJump.targetIndex,
                totalCount: filteredDeck.length,
                previousIndex: autoJump.previousIndex,
              });
              cloudAutoJumpTimerRef.current = setTimeout(() => {
                cloudAutoJumpTimerRef.current = null;
                setCloudAutoJumpBanner(null);
              }, 10_000);
              logActionEvent('nas.sync.auto_jump', `已自动同步至 ${autoJump.deviceLabel} 最新进度`, {
                meta: { targetIndex: autoJump.targetIndex, previousIndex: autoJump.previousIndex },
              });
            }
          }
        }
        logActionEvent('cull.refresh.done', `评审范围加载完成：共 ${loaded.length} 张，当前待筛 ${filteredDeck.length}`, {
          durationMs: Date.now() - refreshStartedAt,
          meta: {
            reqEpoch,
            source: active,
            rawCount: active === 'synology' ? rawTotalFetched : loaded.length,
            loadedCount: loaded.length,
            deckCount: filteredDeck.length,
            startOffset,
            nextOffset,
            hasMore: more,
          },
        });
        if (active === 'synology' && loaded.length > 0) {
          const poolDiag = analyzePoolCrossPageDuplicates(loaded, {
            phase: 'refresh',
            source: active,
            offset: startOffset,
            hasMore: more,
            albumId: effectiveBrowseMode === 'album' ? effectiveAlbum?.id : undefined,
            ratingFilter: effectiveRatingFilter,
          });
          logActionEvent(
            'cull.pool.dup_diag',
            poolDiag.hasAnomalies
              ? `池内重复诊断 (refresh)：精确重复组 ${poolDiag.meta.exactDupGroups} / 跨页拆组 ${poolDiag.meta.crossPageStemSplitGroups}`
              : `池内重复诊断 (refresh)：未见重复（${loaded.length}）`,
            {
              level: poolDiag.hasAnomalies ? 'warn' : 'info',
              meta: poolDiag.meta,
            },
          );
        }
        if (autoSelectedNotice) {
          setCommitNotice(autoSelectedNotice);
        }
        if (nasOverrides?.enterDeckIfNonEmpty && filteredDeck.length > 0) {
          setViewMode('deck');
        }
      } catch (err) {
        if (reqEpoch !== requestEpochRef.current) return;
        if (
          err instanceof NasSharedSpaceRestrictedError &&
          effectiveSpace === 'shared' &&
          !effectivePreset
        ) {
          setNasSpace('personal');
          setNasBrowseMode('timeline');
          setNasSelectedFolder(null);
          try {
            const personalPage = await executeNasPageFetchWithRecovery(
              activeNasCfg,
              effectiveSid!,
              {
                space: 'personal',
                browseMode: 'timeline',
                sortOrder,
                offset: 0,
                limit: NAS_PAGE_SIZE,
                enableStemGrouping: effectiveStemGrouping,
                includeTotalCount: true,
              },
            );
            if (reqEpoch !== requestEpochRef.current) return;
            setAllAssets(personalPage.assets);
            setNextPageOffset(personalPage.nextOffset);
            setHasMoreAssets(personalPage.hasMore);
            setServerTotalItemCount(personalPage.totalCount ?? null);
            setActiveMonthKey(null);
            rebuildDeckForSource(
              'synology',
              targetServerKey,
              personalPage.assets,
              targetScope,
              sortOrder,
              null,
              effectiveRatingFilter,
              {
                nasSpace: 'personal',
                nasBrowseMode: 'timeline',
                nasFolderPath: '',
                nasFolderId: undefined,
                nasAlbumId: undefined,
                activePresetId: null,
              },
            );
            setCommitNotice('当前账号未分配共享空间目录，已自动切换至「个人空间」');
            return;
          } catch (fallbackErr) {
            if (reqEpoch !== requestEpochRef.current) return;
            clearCandidatePool(
              active,
              targetServerKey,
              targetScope,
              null,
              effectiveRatingFilter,
              scopeOverridesForKey,
            );
            setErrorMsg(
              fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr),
            );
            return;
          }
        }
        clearCandidatePool(
          active,
          targetServerKey,
          targetScope,
          effectiveMonthKey,
          effectiveRatingFilter,
          scopeOverridesForKey,
        );
        if (err instanceof NasFolderNotFoundError && effectivePreset) {
          setMissingPresetInfo({
            preset: effectivePreset,
            message: `未找到目录「${effectivePreset.folderPath}」，点击编辑预设或浏览目录树重选（NAS 登录态不受影响）`,
          });
        } else {
          const errText = err instanceof Error ? err.message : String(err);
          setErrorMsg(errText);
          logErrorEvent('cull.refresh.error', `评审范围加载失败：${errText}`, {
            durationMs: Date.now() - refreshStartedAt,
            meta: {
              reqEpoch,
              source: active,
              space: effectiveSpace,
              browseMode: effectiveBrowseMode,
              errorCode: err instanceof SynologyApiError ? err.code : undefined,
            },
          });
        }
      } finally {
        if (reqEpoch === requestEpochRef.current) {
          setLoading(false);
        }
      }
    },
    [
      activeMonthKey,
      activePreset,
      clearCandidatePool,
      dispatchDeck,
      executeNasPageFetchWithRecovery,
      fotoSid,
      getScopeKeyForParams,
      getSourceStores,
      nasBrowseMode,
      nasCfg,
      nasRatingFilter,
      nasSelectedAlbum,
      nasSelectedFolder?.id,
      nasSelectedFolder?.path,
      nasSpace,
      openNasModal,
      rebuildDeckForSource,
      scope,
      sortOrder,
      source,
    ],
  );

  // 冷启动恢复上次停留的数据源与范围
  useEffect(() => {
    if (!storageHydrated || !pendingAutoRestoreRef.current) return;
    const restored = pendingAutoRestoreRef.current;
    pendingAutoRestoreRef.current = null;
    const ls = restored.session;
    if (
      ls.source === 'synology' &&
      restored.sid &&
      (restored.cfg.host.trim() ||
        (restored.cfg.connectionMode === 'quickconnect' &&
          restored.cfg.quickConnectId.trim()))
    ) {
      const matchedPreset = ls.activePresetId
        ? restored.presets.find((p) => p.id === ls.activePresetId) ?? null
        : null;
      void refreshSource('synology', {
        cfg: restored.cfg,
        sid: restored.sid,
        space: matchedPreset ? matchedPreset.space : ls.nasSpace,
        browseMode: matchedPreset ? 'folder' : ls.nasBrowseMode,
        folderPath: matchedPreset ? matchedPreset.folderPath : ls.nasFolder?.path ?? '',
        folderId: matchedPreset ? undefined : ls.nasFolder?.id,
        album: matchedPreset ? null : ls.nasAlbum ?? null,
        ratingFilter: ls.nasRatingFilter,
        enableStemGrouping: matchedPreset?.enableStemGrouping ?? true,
        presetForError: matchedPreset,
        scopeOverride: ls.scope || 'nas_folder',
        monthKeyOverride: ls.monthKey ?? null,
        resetPoolBeforeFetch: true,
      });
    } else if (ls.source === 'local') {
      void refreshSource('local', {
        scopeOverride: ls.scope || 'all',
        monthKeyOverride: ls.monthKey ?? null,
        resetPoolBeforeFetch: true,
      });
    }
  }, [refreshSource, storageHydrated]);

  const handleLoadMoreAssets = useCallback(async () => {
    if (!hasMoreAssets || loading || loadingMoreRef.current) return;
    if (source === 'demo') return;

    const loadEpoch = requestEpochRef.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setErrorMsg(null);
    try {
      let incoming: CullAsset[] = [];
      let updatedOffset = nextPageOffset;
      let updatedHasMore = false;

      if (source === 'local') {
        const page = await fetchLocalAssetsPage({
          offset: nextPageOffset,
          limit: LOCAL_PAGE_SIZE,
          ascending: sortOrder === 'oldest',
        });
        if (loadEpoch !== requestEpochRef.current) return;
        incoming = page.assets;
        updatedOffset = page.nextOffset;
        updatedHasMore = page.hasMore;
      } else if (source === 'synology') {
        if (!nasCfg.host || !fotoSid) return;
        const effectiveSpace = activePreset?.space ?? nasSpace;
        const effectiveBrowseMode: NasBrowseMode = activePreset ? 'folder' : nasBrowseMode;
        const effectiveFolderPath =
          activePreset?.folderPath ??
          (effectiveBrowseMode === 'folder' ? nasSelectedFolder?.path ?? '' : '');
        const page = await executeNasPageFetchWithRecovery(nasCfg, fotoSid, {
          space: effectiveSpace,
          browseMode: effectiveBrowseMode,
          folderPath: effectiveFolderPath || undefined,
          folderId:
            !activePreset && effectiveBrowseMode === 'folder'
              ? nasSelectedFolder?.id
              : undefined,
          albumId: effectiveBrowseMode === 'album' ? nasSelectedAlbum?.id : undefined,
          albumName: effectiveBrowseMode === 'album' ? nasSelectedAlbum?.name : undefined,
          albumPassphrase:
            effectiveBrowseMode === 'album' ? nasSelectedAlbum?.passphrase : undefined,
          sortOrder,
          offset: nextPageOffset,
          limit: NAS_PAGE_SIZE,
          enableStemGrouping: activePreset?.enableStemGrouping ?? true,
          ratingValues:
            effectiveBrowseMode === 'album'
              ? undefined
              : nasRatingFilter === 'one_star'
                ? [1]
                : nasRatingFilter === 'unrated'
                  ? [0]
                  : undefined,
        });
        if (loadEpoch !== requestEpochRef.current) return;
        incoming = page.assets;
        updatedOffset = page.nextOffset;
        updatedHasMore = page.hasMore;
      }

      if (loadEpoch !== requestEpochRef.current) return;
      setNextPageOffset(updatedOffset);
      setHasMoreAssets(updatedHasMore);

      if (incoming.length > 0) {
        const merged = mergePaginatedAssets(allAssets, incoming, {
          reclusterBursts: source === 'local',
        });
        setAllAssets(merged);

        const targetServerKey = source === 'synology' ? activeNasServerKey : source;
        const { persistedReviewed, pending } = getSourceStores(source, targetServerKey);
        const effectiveRev = buildEffectiveReviewedMap(merged, persistedReviewed, pending);
        const incomingFiltered =
          source === 'synology'
            ? filterNasAssetsByRating(incoming, nasRatingFilter, pending, {
                sortOrder,
                monthKey: activeMonthKey,
                scope,
              })
            : filterAssetsByScope(incoming, scope, effectiveRev, {
                sortOrder,
                monthKey: activeMonthKey,
              });
        if (incomingFiltered.length > 0) {
          dispatchDeck({ type: 'APPEND_ASSETS', assets: incomingFiltered });
        }
        if (source === 'synology') {
          const poolDiag = analyzePoolCrossPageDuplicates(merged, {
            phase: 'load_more',
            source,
            offset: nextPageOffset,
            incomingCount: incoming.length,
            addedDeckCount: incomingFiltered.length,
            hasMore: updatedHasMore,
            albumId:
              !activePreset && nasBrowseMode === 'album' ? nasSelectedAlbum?.id : undefined,
            ratingFilter: nasRatingFilter,
          });
          logActionEvent(
            'cull.pool.dup_diag',
            poolDiag.hasAnomalies
              ? `池内重复诊断 (load_more)：精确重复组 ${poolDiag.meta.exactDupGroups} / 跨页拆组 ${poolDiag.meta.crossPageStemSplitGroups}`
              : `池内重复诊断 (load_more)：offset=${nextPageOffset} merged=${merged.length}`,
            {
              level: poolDiag.hasAnomalies ? 'warn' : 'info',
              meta: poolDiag.meta,
            },
          );
        }
      }
    } catch (err) {
      if (loadEpoch !== requestEpochRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (loadEpoch === requestEpochRef.current) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [
    activeMonthKey,
    activeNasServerKey,
    activePreset,
    allAssets,
    dispatchDeck,
    executeNasPageFetchWithRecovery,
    fotoSid,
    getSourceStores,
    hasMoreAssets,
    loading,
    nasBrowseMode,
    nasCfg,
    nasRatingFilter,
    nasSelectedAlbum?.id,
    nasSelectedAlbum?.name,
    nasSelectedAlbum?.passphrase,
    nasSelectedFolder?.id,
    nasSelectedFolder?.path,
    nasSpace,
    nextPageOffset,
    scope,
    sortOrder,
    source,
  ]);

  const handleLoadMoreAssetsRef = useRef(handleLoadMoreAssets);
  handleLoadMoreAssetsRef.current = handleLoadMoreAssets;

  const handleLoadEarlierAssets = useCallback(
    async (options?: { stepBackAfterPrepend?: boolean }) => {
      const curStart = windowStartOffsetRef.current;
      if (curStart <= 0 || loadingEarlierRef.current || loading) return;
      if (source === 'demo') return;
      if (source === 'synology' && (!nasCfg.host || !fotoSid)) return;

      const loadEpoch = requestEpochRef.current;
      const pageSize = source === 'synology' ? NAS_PAGE_SIZE : LOCAL_PAGE_SIZE;
      const prevStart = Math.max(0, curStart - pageSize);
      const fetchLimit = curStart - prevStart;
      if (fetchLimit <= 0) return;

      loadingEarlierRef.current = true;
      setLoadingEarlier(true);
      setErrorMsg(null);
      try {
        let incoming: CullAsset[] = [];
        if (source === 'local') {
          const page = await fetchLocalAssetsPage({
            offset: prevStart,
            limit: fetchLimit,
            ascending: sortOrder === 'oldest',
          });
          if (loadEpoch !== requestEpochRef.current) return;
          incoming = page.assets;
        } else if (source === 'synology') {
          const effectiveSpace = activePreset?.space ?? nasSpace;
          const effectiveBrowseMode: NasBrowseMode = activePreset ? 'folder' : nasBrowseMode;
          const effectiveFolderPath =
            activePreset?.folderPath ??
            (effectiveBrowseMode === 'folder' ? nasSelectedFolder?.path ?? '' : '');
          const page = await executeNasPageFetchWithRecovery(nasCfg, fotoSid!, {
            space: effectiveSpace,
            browseMode: effectiveBrowseMode,
            folderPath: effectiveFolderPath || undefined,
            folderId:
              !activePreset && effectiveBrowseMode === 'folder'
                ? nasSelectedFolder?.id
                : undefined,
            albumId: effectiveBrowseMode === 'album' ? nasSelectedAlbum?.id : undefined,
            albumName: effectiveBrowseMode === 'album' ? nasSelectedAlbum?.name : undefined,
            albumPassphrase:
              effectiveBrowseMode === 'album' ? nasSelectedAlbum?.passphrase : undefined,
            sortOrder,
            offset: prevStart,
            limit: fetchLimit,
            enableStemGrouping: activePreset?.enableStemGrouping ?? true,
            ratingValues:
              effectiveBrowseMode === 'album'
                ? undefined
                : nasRatingFilter === 'one_star'
                  ? [1]
                  : nasRatingFilter === 'unrated'
                    ? [0]
                    : undefined,
          });
          if (loadEpoch !== requestEpochRef.current) return;
          incoming = page.assets;
        }

        if (loadEpoch !== requestEpochRef.current) return;
        windowStartOffsetRef.current = prevStart;
        setWindowStartOffset(prevStart);

        if (incoming.length > 0) {
          const merged = mergePaginatedAssets(incoming, allAssets, {
            reclusterBursts: source === 'local',
          });
          setAllAssets(merged);

          const targetServerKey = source === 'synology' ? activeNasServerKey : source;
          const { persistedReviewed, pending } = getSourceStores(source, targetServerKey);
          const effectiveRev = buildEffectiveReviewedMap(merged, persistedReviewed, pending);
          const incomingFiltered =
            source === 'synology'
              ? filterNasAssetsByRating(incoming, nasRatingFilter, pending, {
                  sortOrder,
                  monthKey: activeMonthKey,
                  scope,
                })
              : filterAssetsByScope(incoming, scope, effectiveRev, {
                  sortOrder,
                  monthKey: activeMonthKey,
                });
          if (incomingFiltered.length > 0) {
            dispatchDeck({ type: 'PREPEND_ASSETS', assets: incomingFiltered });
            if (options?.stepBackAfterPrepend) {
              dispatchDeck({ type: 'STEP_RELATIVE', delta: -1 });
            }
          }
          if (source === 'synology') {
            const poolDiag = analyzePoolCrossPageDuplicates(merged, {
              phase: 'load_earlier',
              source,
              offset: prevStart,
              incomingCount: incoming.length,
              addedDeckCount: incomingFiltered.length,
              albumId:
                !activePreset && nasBrowseMode === 'album' ? nasSelectedAlbum?.id : undefined,
              ratingFilter: nasRatingFilter,
            });
            logActionEvent(
              'cull.pool.dup_diag',
              poolDiag.hasAnomalies
                ? `池内重复诊断 (load_earlier)：精确重复组 ${poolDiag.meta.exactDupGroups} / 跨页拆组 ${poolDiag.meta.crossPageStemSplitGroups}`
                : `池内重复诊断 (load_earlier)：offset=${prevStart} merged=${merged.length}`,
              {
                level: poolDiag.hasAnomalies ? 'warn' : 'info',
                meta: poolDiag.meta,
              },
            );
          }
        }
      } catch (err) {
        if (loadEpoch !== requestEpochRef.current) return;
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        if (loadEpoch === requestEpochRef.current) {
          loadingEarlierRef.current = false;
          setLoadingEarlier(false);
        }
      }
    },
    [
      activeMonthKey,
      activeNasServerKey,
      activePreset,
      allAssets,
      dispatchDeck,
      executeNasPageFetchWithRecovery,
      fotoSid,
      getSourceStores,
      loading,
      nasBrowseMode,
      nasCfg,
      nasRatingFilter,
      nasSelectedAlbum?.id,
      nasSelectedAlbum?.name,
      nasSelectedAlbum?.passphrase,
      nasSelectedFolder?.id,
      nasSelectedFolder?.path,
      nasSpace,
      scope,
      sortOrder,
      source,
    ],
  );

  const handleSourceSwitch = (next: PhotoSourceKind) => {
    logActionEvent('cull.source.switch', `切换数据源：${source} -> ${next}`, {
      meta: { from: source, to: next },
    });
    setSource(next);
    const nextScope: CullScopeId = next === 'synology' ? 'nas_folder' : 'all';
    setScope(nextScope);
    setReviewTab('all');
    setSelectedReviewIds({});
    setMultiSelectMode(false);
    setActiveMonthKey(null);
    setMissingPresetInfo(null);
    void refreshSource(next, {
      resetPoolBeforeFetch: true,
      resetScopeToRoot: true,
    });
  };

  const markLocalNasSessionChanged = useCallback(
    (overrides: Partial<CullSessionContext>, pushDelayMs = 1_500) => {
      const nextSession: CullSessionContext = {
        source: 'synology',
        scope: overrides.scope ?? 'nas_folder',
        monthKey: overrides.monthKey ?? null,
        nasSpace: overrides.nasSpace ?? nasSpaceRef.current,
        nasBrowseMode: overrides.nasBrowseMode ?? nasBrowseModeRef.current,
        nasFolder:
          overrides.nasFolder !== undefined
            ? overrides.nasFolder
            : nasSelectedFolderRef.current,
        nasAlbum:
          overrides.nasAlbum !== undefined
            ? overrides.nasAlbum
            : nasSelectedAlbumRef.current,
        nasRatingFilter: overrides.nasRatingFilter ?? nasRatingFilterRef.current,
        activePresetId:
          overrides.activePresetId !== undefined
            ? overrides.activePresetId
            : activePresetRef.current?.id ?? null,
      };
      const nextTs = Math.max(Date.now(), lastLocalSessionChangedAtRef.current + 1);
      lastLocalSessionChangedAtRef.current = nextTs;
      lastNasSessionRef.current = nextSession;
      latestPersistedLastSessionRef.current = nextSession;
      setRemoteScopeSwitchOffer(null);
      const persistPromise = savePhotoCullPrefsV1(AsyncStorage, {
        gestureMode,
        sortOrder,
        activePresetId: nextSession.activePresetId ?? null,
        nasSpace: nextSession.nasSpace,
        autoSyncNasRatings,
        lastSession: nextSession,
        lastNasSession: nextSession,
        lastSessionUpdatedAt: nextTs,
      }).catch(() => {});
      void persistPromise.finally(() => {
        if (nasCfgRef.current.host.trim()) {
          if (cloudPushTimerRef.current) {
            clearTimeout(cloudPushTimerRef.current);
          }
          cloudPushTimerRef.current = setTimeout(() => {
            cloudPushTimerRef.current = null;
            if (!nasCfgRef.current.host.trim()) return;
            void pushLocalNasCullShard({ serverConfig: nasCfgRef.current }).catch(() => {});
          }, pushDelayMs);
        }
      });
    },
    [autoSyncNasRatings, gestureMode, sortOrder],
  );

  const handleNasSpaceSwitch = (nextSpace: SynologyPhotosSpace) => {
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    logActionEvent('cull.nas.space_switch', `切换 NAS 空间 -> ${nextSpace}`, {
      meta: { space: nextSpace },
    });
    setNasSpace(nextSpace);
    setActivePresetId(null);
    setNasBrowseMode('timeline');
    setNasSelectedFolder(null);
    setNasSelectedAlbum(null);
    setActiveMonthKey(null);
    setMissingPresetInfo(null);
    markLocalNasSessionChanged({
      nasSpace: nextSpace,
      nasBrowseMode: 'timeline',
      nasFolder: null,
      nasAlbum: null,
      activePresetId: null,
      monthKey: null,
    });
    void refreshSource('synology', {
      space: nextSpace,
      browseMode: 'timeline',
      folderPath: '',
      folderId: undefined,
      album: null,
      presetForError: null,
      resetPoolBeforeFetch: true,
      resetScopeToRoot: true,
    });
  };

  const handleNasRatingFilterChange = (nextFilter: NasRatingFilter) => {
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    logActionEvent('cull.nas.filter_change', `切换 NAS 星级筛选 -> ${nextFilter}`, {
      meta: { filter: nextFilter },
    });
    setNasRatingFilter(nextFilter);
    prefetchControllerRef.current?.reset();
    markLocalNasSessionChanged({ nasRatingFilter: nextFilter });
    const effectiveMode: NasBrowseMode = activePresetRef.current
      ? 'folder'
      : nasBrowseModeRef.current;
    if (effectiveMode !== 'album' && fotoSid && nasCfg.host) {
      void refreshSource('synology', {
        ratingFilter: nextFilter,
        resetPoolBeforeFetch: true,
        forceFromStart: true,
      });
      return;
    }
    rebuildDeckForSource(
      'synology',
      activeNasServerKey,
      allAssets,
      scope,
      sortOrder,
      activeMonthKey,
      nextFilter,
    );
  };

  const handleActivatePreset = (preset: CameraReviewPreset | null) => {
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    setMissingPresetInfo(null);
    if (!preset) {
      setActivePresetId(null);
      setNasBrowseMode('timeline');
      setNasSelectedFolder(null);
      setNasSelectedAlbum(null);
      markLocalNasSessionChanged({
        nasSpace,
        nasBrowseMode: 'timeline',
        nasFolder: null,
        nasAlbum: null,
        activePresetId: null,
      });
      void refreshSource('synology', {
        space: nasSpace,
        browseMode: 'timeline',
        folderPath: '',
        folderId: undefined,
        album: null,
        presetForError: null,
        resetPoolBeforeFetch: true,
        resetScopeToRoot: true,
      });
      return;
    }
    setActivePresetId(preset.id);
    setNasSpace(preset.space);
    setNasBrowseMode('folder');
    setNasSelectedFolder({ path: preset.folderPath });
    setNasSelectedAlbum(null);
    setNasRatingFilter(preset.defaultFilter);
    markLocalNasSessionChanged({
      nasSpace: preset.space,
      nasBrowseMode: 'folder',
      nasFolder: { path: preset.folderPath },
      nasAlbum: null,
      nasRatingFilter: preset.defaultFilter,
      activePresetId: preset.id,
    });
    void refreshSource('synology', {
      space: preset.space,
      browseMode: 'folder',
      folderPath: preset.folderPath,
      folderId: undefined,
      album: null,
      ratingFilter: preset.defaultFilter,
      enableStemGrouping: preset.enableStemGrouping,
      presetForError: preset,
      enterDeckIfNonEmpty: true,
      resetPoolBeforeFetch: true,
      resetScopeToRoot: true,
    });
  };

  const showCloudAutoJumpBanner = useCallback(
    (payload: {
      deviceLabel: string;
      targetIndex: number;
      totalCount: number;
      previousIndex: number;
    }) => {
      if (cloudAutoJumpTimerRef.current) {
        clearTimeout(cloudAutoJumpTimerRef.current);
      }
      setCloudAutoJumpBanner(payload);
      cloudAutoJumpTimerRef.current = setTimeout(() => {
        cloudAutoJumpTimerRef.current = null;
        setCloudAutoJumpBanner(null);
      }, 10_000);
    },
    [],
  );

  const handleUndoCloudAutoJump = useCallback(() => {
    if (!cloudAutoJumpBanner) return;
    const prevIdx = cloudAutoJumpBanner.previousIndex;
    if (cloudAutoJumpTimerRef.current) {
      clearTimeout(cloudAutoJumpTimerRef.current);
      cloudAutoJumpTimerRef.current = null;
    }
    setCloudAutoJumpBanner(null);
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    const maxIdx = Math.max(0, ownedDeckRef.current.deck.assets.length - 1);
    dispatchDeck({ type: 'JUMP_TO_INDEX', index: Math.min(Math.max(0, prevIdx), maxIdx) });
  }, [cloudAutoJumpBanner]);

  const triggerCloudPushNow = useCallback((cfgOverride?: NasServerConfig) => {
    if (cloudPushTimerRef.current) {
      clearTimeout(cloudPushTimerRef.current);
      cloudPushTimerRef.current = null;
    }
    const cfg = cfgOverride ?? nasCfgRef.current;
    if (!cfg.host.trim()) return;
    void pushLocalNasCullShard({ serverConfig: cfg }).catch(() => {});
  }, []);

  const triggerCloudPushDebounced = useCallback((delayMs = 6_000) => {
    const cfg = nasCfgRef.current;
    if (!cfg.host.trim()) return;
    if (cloudPushTimerRef.current) {
      clearTimeout(cloudPushTimerRef.current);
    }
    cloudPushTimerRef.current = setTimeout(() => {
      cloudPushTimerRef.current = null;
      if (!nasCfgRef.current.host.trim()) return;
      void pushLocalNasCullShard({ serverConfig: nasCfgRef.current }).catch(() => {});
    }, delayMs);
  }, []);

  const appliedPullResultsRef = useRef<WeakSet<PullAndMergeNasCullSyncResult>>(
    new WeakSet(),
  );
  const allAssetsForSyncRef = useRef<CullAsset[]>([]);
  allAssetsForSyncRef.current = allAssets;
  const refreshSourceRef = useRef(refreshSource);
  refreshSourceRef.current = refreshSource;

  const formatRemoteSessionLabel = useCallback((rs: CullSessionContext, presetName?: string) => {
    if (presetName) return `预设「${presetName}」`;
    if (rs.nasBrowseMode === 'album' && rs.nasAlbum?.name) {
      return `相册「${rs.nasAlbum.name}」`;
    }
    if (rs.nasBrowseMode === 'folder' && rs.nasFolder?.path) {
      const leaf = rs.nasFolder.path.split('/').filter(Boolean).pop() || rs.nasFolder.path;
      return `目录「${leaf}」`;
    }
    return rs.nasSpace === 'personal' ? '个人空间时间线' : '共享空间时间线';
  }, []);

  const applyRemoteSessionToLocal = useCallback(
    (
      payload: {
        session: CullSessionContext;
        deviceLabel: string;
        updatedAt: number;
        label: string;
        needsPassphrase: boolean;
      },
      presets: readonly CameraReviewPreset[],
      opts?: { switchToHome?: boolean },
    ) => {
      const rs = payload.session;
      const matchedPreset = rs.activePresetId
        ? presets.find((p) => p.id === rs.activePresetId) ?? null
        : null;
      const nextSpace = matchedPreset ? matchedPreset.space : rs.nasSpace;
      const nextBrowseMode: NasBrowseMode = matchedPreset ? 'folder' : rs.nasBrowseMode;
      const nextFolder = matchedPreset
        ? { path: matchedPreset.folderPath }
        : rs.nasFolder ?? null;
      const nextAlbum = matchedPreset ? null : rs.nasAlbum ?? null;
      const resolvedSession: CullSessionContext = {
        ...rs,
        source: 'synology',
        nasSpace: nextSpace,
        nasBrowseMode: nextBrowseMode,
        nasFolder: nextFolder,
        nasAlbum: nextAlbum,
        activePresetId: matchedPreset ? matchedPreset.id : null,
      };
      appliedRemoteSessionTsRef.current = payload.updatedAt;
      lastLocalSessionChangedAtRef.current = payload.updatedAt;
      lastNasSessionRef.current = resolvedSession;
      latestPersistedLastSessionRef.current = resolvedSession;
      setRemoteScopeSwitchOffer(null);
      setSource('synology');
      setScope(resolvedSession.scope || 'nas_folder');
      setActiveMonthKey(resolvedSession.monthKey ?? null);
      setNasSpace(nextSpace);
      setNasBrowseMode(nextBrowseMode);
      setNasSelectedFolder(nextFolder);
      setNasSelectedAlbum(nextAlbum);
      setNasRatingFilter(resolvedSession.nasRatingFilter);
      setActivePresetId(matchedPreset ? matchedPreset.id : null);
      if (opts?.switchToHome) {
        setViewMode('home');
      }
      void savePhotoCullPrefsV1(AsyncStorage, {
        gestureMode,
        sortOrder: sortOrderRef.current,
        activePresetId: resolvedSession.activePresetId ?? null,
        nasSpace: nextSpace,
        autoSyncNasRatings,
        lastSession: resolvedSession,
        lastNasSession: resolvedSession,
        lastSessionUpdatedAt: payload.updatedAt,
      }).catch(() => {});

      const noticeText = payload.needsPassphrase
        ? `已跟随「${payload.deviceLabel}」切换至${payload.label}（共享相册未同步口令，如无法加载请在本地重选输入口令）`
        : `已跟随「${payload.deviceLabel}」切换至${payload.label}`;

      if (nasCfgRef.current.host.trim() && fotoSidRef.current) {
        void refreshSourceRef.current('synology', {
          space: nextSpace,
          browseMode: nextBrowseMode,
          folderPath: nextFolder?.path ?? '',
          folderId: nextFolder?.id,
          album: nextAlbum,
          ratingFilter: resolvedSession.nasRatingFilter,
          enableStemGrouping: matchedPreset?.enableStemGrouping ?? true,
          presetForError: matchedPreset,
          resetPoolBeforeFetch: true,
          resetScopeToRoot: true,
        });
      }
      setCommitNotice(noticeText);
      logActionEvent('nas.sync.scope_follow', noticeText, {
        meta: {
          deviceLabel: payload.deviceLabel,
          browseMode: nextBrowseMode,
          space: nextSpace,
          updatedAt: payload.updatedAt,
        },
      });
    },
    [autoSyncNasRatings, gestureMode],
  );

  const applyPulledCloudSyncResult = useCallback(
    (res: PullAndMergeNasCullSyncResult, opts?: { applyAutoJump?: boolean }) => {
      if (!res.ok || appliedPullResultsRef.current.has(res)) return;
      appliedPullResultsRef.current.add(res);

      latestRemoteBookmarksRef.current = res.latestRemoteBookmarksByScope;

      if (res.changed.cameraPresets) {
        setCameraPresets(sortCameraPresets(res.cameraPresets));
      }
      if (res.changed.cameraPresetTombstones) {
        setCameraPresetTombstones(res.cameraPresetTombstones);
      }
      if (res.changed.recentNasScopes) {
        recentNasScopesRef.current = res.recentNasScopes;
        setRecentNasScopes(res.recentNasScopes);
      }
      if (res.changed.bookmarks) {
        resumeBookmarksRef.current = res.bookmarks;
        setResumeBookmarks(res.bookmarks);
      }

      if (res.changed.pendingNasRatings || res.changed.pendingNasRatingTombstones) {
        const prevForServer = synoPendingRef.current[res.serverKey] ?? {};
        const knownAssetsById = new Map<string, CullAsset>();
        for (const a of allAssetsForSyncRef.current) knownAssetsById.set(a.id, a);
        for (const a of ownedDeckRef.current.deck.assets) knownAssetsById.set(a.id, a);

        const nextServerPending: Record<string, PendingMutation> = {};
        for (const [assetId, draft] of Object.entries(res.pendingNasRatings)) {
          const prevMut = prevForServer[assetId];
          const realAsset =
            knownAssetsById.get(assetId) ??
            (prevMut?.asset.uri ? prevMut.asset : undefined);
          nextServerPending[assetId] = {
            assetId,
            asset: realAsset ?? {
              id: assetId,
              source: 'synology',
              mediaType: 'photo',
              filename: draft.itemIds[0] ? `NAS #${draft.itemIds[0]}` : assetId,
              uri: '',
              width: 0,
              height: 0,
              createdAt: draft.updatedAt,
              fileSize: 0,
              synologyItemIds: [...draft.itemIds],
              rating: 0,
            },
            decision: draft.decision,
            starRating: draft.rating,
            createdAt: draft.updatedAt,
            space: prevMut?.space ?? draft.space,
            ...(prevMut?.folderId !== undefined
              ? { folderId: prevMut.folderId }
              : realAsset?.folderId !== undefined
                ? { folderId: realAsset.folderId }
                : {}),
            ...(prevMut?.albumId !== undefined ? { albumId: prevMut.albumId } : {}),
            ...(prevMut?.scopeKey ? { scopeKey: prevMut.scopeKey } : {}),
          };
        }
        const nextByServer = { ...synoPendingRef.current };
        if (Object.keys(nextServerPending).length > 0) {
          nextByServer[res.serverKey] = nextServerPending;
        } else {
          delete nextByServer[res.serverKey];
        }
        synoPendingRef.current = nextByServer;
        setSynoPendingByServer(nextByServer);
      }

      // 将远端合并后的 0★ sessionSkippedIds union 与待上云星标草稿/墓碑热同步进当前活跃 NAS 卡堆
      if (
        ownedDeckRef.current.source === 'synology' &&
        ownedDeckRef.current.serverKey === res.serverKey
      ) {
        const activeScopeKey = ownedDeckRef.current.scopeKey;
        const mergedBm = res.bookmarks[activeScopeKey];
        const clearedPendingByAssetId: Record<string, number> = {};
        for (const [assetId, tomb] of Object.entries(res.pendingNasRatingTombstones)) {
          if (typeof tomb.clearedAt === 'number' && tomb.clearedAt > 0) {
            clearedPendingByAssetId[assetId] = tomb.clearedAt;
          }
        }
        if (
          res.changed.bookmarks ||
          res.changed.pendingNasRatings ||
          res.changed.pendingNasRatingTombstones
        ) {
          dispatchDeck({
            type: 'APPLY_REMOTE_SYNC_STATE',
            mergedSessionSkippedIds: mergedBm?.sessionSkippedIds,
            remotePendingRatings: res.pendingNasRatings,
            clearedPendingByAssetId,
          });
        }
      }

      // 跨设备切换评审范围：在整理台自动跟随并立即重拉数据；在滑卡台/复查页弹轻量条避免打断
      if (
        res.latestRemoteNasSession &&
        res.latestRemoteNasSession.updatedAt > lastLocalSessionChangedAtRef.current &&
        res.latestRemoteNasSession.updatedAt !== appliedRemoteSessionTsRef.current
      ) {
        const rs = res.latestRemoteNasSession.session;
        if (rs.source === 'synology') {
          const matchedPreset = rs.activePresetId
            ? res.cameraPresets.find((p) => p.id === rs.activePresetId) ?? null
            : null;
          const localPass =
            rs.nasAlbum?.id !== undefined
              ? rs.nasAlbum.passphrase?.trim() ||
                recentNasScopesRef.current.find(
                  (s) => s.browseMode === 'album' && s.album?.id === rs.nasAlbum?.id,
                )?.album?.passphrase?.trim() ||
                (nasSelectedAlbumRef.current?.id === rs.nasAlbum.id
                  ? nasSelectedAlbumRef.current.passphrase?.trim()
                  : undefined)
              : undefined;
          const resolvedRemoteSession: CullSessionContext = {
            ...rs,
            nasAlbum: rs.nasAlbum
              ? {
                  ...rs.nasAlbum,
                  ...(localPass ? { passphrase: localPass } : {}),
                }
              : null,
          };
          const needsPassphrase =
            !matchedPreset &&
            resolvedRemoteSession.nasBrowseMode === 'album' &&
            Boolean(resolvedRemoteSession.nasAlbum?.shared) &&
            !localPass;
          const label = formatRemoteSessionLabel(resolvedRemoteSession, matchedPreset?.name);
          const payload = {
            session: resolvedRemoteSession,
            deviceLabel: res.latestRemoteNasSession.deviceLabel,
            updatedAt: res.latestRemoteNasSession.updatedAt,
            label,
            needsPassphrase,
          };
          if (viewModeRef.current === 'home') {
            applyRemoteSessionToLocal(payload, res.cameraPresets);
          } else {
            setRemoteScopeSwitchOffer(payload);
          }
        }
      }

      // 若正在查看 NAS 滑卡台，检测并自动跳转至其他设备的最新进度（带撤回条）
      if (
        opts?.applyAutoJump !== false &&
        viewModeRef.current === 'deck' &&
        ownedDeckRef.current.source === 'synology' &&
        ownedDeckRef.current.deck.assets.length > 0
      ) {
        const activeScopeKey = ownedDeckRef.current.scopeKey;
        const remoteCandidate = res.latestRemoteBookmarksByScope[activeScopeKey];
        const lastAppliedTs = appliedRemoteBookmarkTsByScopeRef.current[activeScopeKey] ?? 0;
        if (remoteCandidate && remoteCandidate.bookmark.updatedAt > lastAppliedTs) {
          const localBm = res.previousLocalBookmarksByScope[activeScopeKey] ?? null;
          const autoJump = resolveAutoJumpDecisionWithPersistence({
            scopeKey: activeScopeKey,
            assets: ownedDeckRef.current.deck.assets,
            localBookmark: localBm,
            remoteCandidate,
            currentLocalIndex: ownedDeckRef.current.deck.currentIndex,
            sortOrder: sortOrderRef.current,
          });
          if (autoJump.shouldAutoJump) {
            appliedRemoteBookmarkTsByScopeRef.current[activeScopeKey] =
              autoJump.remoteUpdatedAt;
            dispatchDeck({ type: 'JUMP_TO_INDEX', index: autoJump.targetIndex });
            showCloudAutoJumpBanner({
              deviceLabel: autoJump.deviceLabel,
              targetIndex: autoJump.targetIndex,
              totalCount: ownedDeckRef.current.deck.assets.length,
              previousIndex: autoJump.previousIndex,
            });
            logActionEvent(
              'nas.sync.auto_jump',
              `已自动同步至 ${autoJump.deviceLabel} 最新进度`,
              {
                meta: {
                  targetIndex: autoJump.targetIndex,
                  previousIndex: autoJump.previousIndex,
                },
              },
            );
          }
        }
      }
    },
    [applyRemoteSessionToLocal, dispatchDeck, formatRemoteSessionLabel, showCloudAutoJumpBanner],
  );

  // 订阅由根布局生命周期（冷启动 / 回前台 / 路由进入）触发的全局热拉取合并结果
  useEffect(() => {
    return subscribeNasCullSyncPulled((res) => {
      if (!storageHydratedRef.current) return;
      applyPulledCloudSyncResult(res, { applyAutoJump: true });
    });
  }, [applyPulledCloudSyncResult]);

  const triggerCloudPull = useCallback(
    async (opts?: {
      force?: boolean;
      cfgOverride?: NasServerConfig;
      applyAutoJump?: boolean;
    }): Promise<PullAndMergeNasCullSyncResult | null> => {
      const cfg = opts?.cfgOverride ?? nasCfgRef.current;
      if (!cfg.host.trim()) return null;
      const now = Date.now();
      if (!opts?.force && now - lastCloudPullAtRef.current < 8_000) {
        return null;
      }
      if (cloudPullInFlightRef.current) return null;
      cloudPullInFlightRef.current = true;
      lastCloudPullAtRef.current = now;
      try {
        const res = await pullAndMergeNasCullSync({
          serverConfig: cfg,
          force: opts?.force,
        });
        if (!res.ok) return res;
        applyPulledCloudSyncResult(res, { applyAutoJump: opts?.applyAutoJump });
        return res;
      } catch {
        return null;
      } finally {
        cloudPullInFlightRef.current = false;
      }
    },
    [applyPulledCloudSyncResult],
  );

  // 初始水合完成后静默拉取一次 NAS 多端进度分片
  useEffect(() => {
    if (!storageHydrated || !nasCfg.host.trim()) return;
    void triggerCloudPull({ force: true, applyAutoJump: true });
  }, [nasCfg.host, storageHydrated, triggerCloudPull]);

  // 清理云同步防抖与自动跳转提示定时器
  useEffect(() => {
    return () => {
      if (cloudAutoJumpTimerRef.current) {
        clearTimeout(cloudAutoJumpTimerRef.current);
        cloudAutoJumpTimerRef.current = null;
      }
      if (cloudPushTimerRef.current) {
        clearTimeout(cloudPushTimerRef.current);
        cloudPushTimerRef.current = null;
      }
    };
  }, []);

  // 前后台切换：回前台节流拉取远端分片（支持自动跳转）；退后台立即补推本机分片
  useEffect(() => {
    syncAppStateRef.current = AppState.currentState;
    const sub = AppState.addEventListener('change', (nextState) => {
      const prevState = syncAppStateRef.current;
      syncAppStateRef.current = nextState;
      if (!storageHydratedRef.current) return;
      if (prevState !== 'active' && nextState === 'active') {
        void triggerCloudPull({ applyAutoJump: true });
      } else if (prevState === 'active' && nextState !== 'active') {
        if (sourceRef.current === 'synology' && nasCfgRef.current.host.trim()) {
          triggerCloudPushNow();
        }
      }
    });
    return () => sub.remove();
  }, [triggerCloudPull, triggerCloudPushNow]);

  // 前台轻量定时轮询（两台设备同时亮屏时也能感应切换；mtime 未变时仅一次轻量列目录请求）
  useEffect(() => {
    if (!storageHydrated || source !== 'synology' || !nasCfg.host.trim()) return;
    const timer = setInterval(() => {
      if (syncAppStateRef.current !== 'active') return;
      void triggerCloudPull({ applyAutoJump: true });
    }, 25_000);
    return () => clearInterval(timer);
  }, [nasCfg.host, source, storageHydrated, triggerCloudPull]);

  const handleHandoffImportApplied = useCallback(
    (summary: HandoffApplySummary) => {
      void (async () => {
        try {
          const [cfg, sid, pass] = await Promise.all([
            loadNasConfig(),
            getStoredSid('Foto'),
            getStoredPassword(),
          ]);
          const hydrated = await hydratePhotoCullStorage(AsyncStorage, cfg);
          const sortedPresets = sortCameraPresets(hydrated.cameraPresets);
          setCameraPresets(sortedPresets);
          setRecentNasScopes(hydrated.recentNasScopes);
          recentNasScopesRef.current = hydrated.recentNasScopes;
          setResumeBookmarks(hydrated.resumeBookmarks);
          resumeBookmarksRef.current = hydrated.resumeBookmarks;
          setGestureMode(hydrated.prefs.gestureMode);
          setSortOrder(hydrated.prefs.sortOrder);
          setAutoSyncNasRatings(hydrated.prefs.autoSyncNasRatings ?? true);
          setNasCfg(cfg);
          syncFormInputsFromConfig(cfg, pass);
          setFotoSid(sid);
          const trustedDid = await getStoredDeviceIdForConfig(cfg).catch(() => null);
          setHasTrustedDevice(Boolean(trustedDid));

          const ls = hydrated.prefs.lastSession;
          if (ls?.source === 'synology') {
            const matchedPreset = ls.activePresetId
              ? sortedPresets.find((p) => p.id === ls.activePresetId) ?? null
              : null;
            setSource('synology');
            setScope(ls.scope || 'nas_folder');
            setActiveMonthKey(ls.monthKey ?? null);
            setNasSpace(matchedPreset ? matchedPreset.space : ls.nasSpace);
            setNasBrowseMode(matchedPreset ? 'folder' : ls.nasBrowseMode);
            setNasSelectedFolder(
              matchedPreset ? { path: matchedPreset.folderPath } : ls.nasFolder ?? null,
            );
            setNasSelectedAlbum(matchedPreset ? null : ls.nasAlbum ?? null);
            setNasRatingFilter(ls.nasRatingFilter);
            setActivePresetId(matchedPreset ? matchedPreset.id : null);
          }

          setCommitNotice(
            summary.twoFactorRequired
              ? `已导入「${summary.senderLabel}」配置，请完成 2FA 验证登录 NAS`
              : `已导入「${summary.senderLabel}」配置与相册预设`,
          );
          if (cfg.host.trim()) {
            void triggerCloudPull({ force: true, cfgOverride: cfg, applyAutoJump: true });
          }
        } catch {
          // 忽略单个状态刷新异常，不阻塞关窗体验
        }
      })();
    },
    [triggerCloudPull],
  );

  const handleSavePreset = (draft: Omit<CameraReviewPreset, 'id'> & { id?: string }) => {
    const nextList = upsertCameraPreset(cameraPresets, draft);
    setCameraPresets(nextList);
    void saveCameraPresetsV1(AsyncStorage, nextList).catch(() => {});
    const saved =
      (draft.id ? nextList.find((p) => p.id === draft.id) : null) ??
      nextList.find((p) => p.name === draft.name && p.folderPath === draft.folderPath) ??
      null;
    if (saved && cameraPresetTombstones.some((t) => t.id === saved.id)) {
      const nextTombstones = cameraPresetTombstones.filter((t) => t.id !== saved.id);
      setCameraPresetTombstones(nextTombstones);
      void saveCameraPresetTombstonesV1(AsyncStorage, nextTombstones).catch(() => {});
    }
    triggerCloudPushNow();
    setPresetModalState({ open: false, editing: null, initialDraft: null });
    if (saved) {
      handleActivatePreset(saved);
    }
  };

  const handleDeletePreset = (presetId: string) => {
    const { presets: nextList, tombstones: nextTombstones } =
      deleteCameraPresetWithTombstone(cameraPresets, cameraPresetTombstones, presetId);
    setCameraPresets(nextList);
    setCameraPresetTombstones(nextTombstones);
    void saveCameraPresetsV1(AsyncStorage, nextList).catch(() => {});
    void saveCameraPresetTombstonesV1(AsyncStorage, nextTombstones).catch(() => {});
    triggerCloudPushNow();
    setPresetModalState({ open: false, editing: null, initialDraft: null });
    if (activePresetId === presetId) {
      handleActivatePreset(null);
    }
  };

  const handleTogglePinPreset = (presetId: string) => {
    if (Platform.OS !== 'web') void Haptics.selectionAsync();
    const nextList = togglePinCameraPreset(cameraPresets, presetId);
    setCameraPresets(nextList);
    void saveCameraPresetsV1(AsyncStorage, nextList).catch(() => {});
    triggerCloudPushNow();
  };

  const openScopeDeck = (nextScope: CullScopeId, monthKey: string | null = null) => {
    setScope(nextScope);
    setActiveMonthKey(monthKey);
    const targetServerKey = source === 'synology' ? activeNasServerKey : source;
    const targetScopeKey = getScopeKeyForParams({
      targetSource: source,
      targetServerKey,
      nextScope,
      nextSortOrder: sortOrder,
      nextMonthKey: monthKey,
    });
    const canReuseDeck =
      ownedDeck.scopeKey === targetScopeKey &&
      ownedDeck.deck.assets.length > 0 &&
      ownedDeck.deck.currentIndex < ownedDeck.deck.assets.length;

    if (canReuseDeck) {
      if (ownedDeck.deck.currentIndex > 0 || windowStartOffset > 0) {
        const globalPos = windowStartOffset + ownedDeck.deck.currentIndex + 1;
        setResumedBannerText(
          windowStartOffset > 0
            ? `已接续第 ${globalPos} 张`
            : `已接续第 ${globalPos}/${ownedDeck.deck.assets.length} 张`,
        );
      } else {
        setResumedBannerText(null);
      }
      setViewMode('deck');
      return;
    }

    const filtered = rebuildDeckForSource(
      source,
      targetServerKey,
      allAssets,
      nextScope,
      sortOrder,
      monthKey,
      nasRatingFilter,
    );
    const bm = resumeBookmarksRef.current[targetScopeKey];
    const resumedIdx = bm ? resolveResumeDeckIndex(filtered, bm, sortOrder) : 0;
    if ((resumedIdx > 0 || windowStartOffset > 0) && filtered.length > 0) {
      const globalPos = windowStartOffset + resumedIdx + 1;
      setResumedBannerText(
        windowStartOffset > 0
          ? `已恢复上次断点：第 ${globalPos} 张`
          : `已恢复上次断点：第 ${globalPos}/${filtered.length} 张`,
      );
    } else {
      setResumedBannerText(null);
    }
    setViewMode('deck');
  };

  const handleToggleSortOrder = (next: CullSortOrder) => {
    setSortOrder(next);
    emitLocalSyncDomainEdited('photoCullPrefs');
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    const targetServerKey = source === 'synology' ? activeNasServerKey : source;
    rebuildDeckForSource(
      source,
      targetServerKey,
      allAssets,
      scope,
      next,
      activeMonthKey,
      nasRatingFilter,
    );
  };

  const handleCycleZoomLock = () => {
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    lockedViewportRef.current = null;
    const faceTrackAvailable = source === 'demo' || VisionFaceDetector.isSupported();
    const next = cycleZoomLockMode(zoomLockMode, faceTrackAvailable);
    setZoomLockMode(next.mode);
    dispatchDeck({ type: 'SET_ZOOM_LOCK', locked: next.zoomLocked, scale: next.zoomScale });

    if (next.mode === 'face_track') {
      clearManualZoomAnchor();
      if (currentAssetFaces.length > 0) {
        const matched = matchFaceAcrossFrames(trackedFaceAnchorRef.current, currentAssetFaces);
        const idx = matched ? Math.max(0, matched.index - 1) : 0;
        const chosen = currentAssetFaces[idx];
        if (chosen) {
          trackedFaceAnchorRef.current = {
            ...(chosen.eyeCenter ?? chosen.center),
            boxWidth: chosen.box.width,
          };
        }
        setFaceInspectState({ active: true, faceIndex: idx });
      }
    } else if (next.mode === 'off') {
      clearManualZoomAnchor();
      preserveFaceInspectAcrossStepRef.current = false;
      trackedFaceAnchorRef.current = null;
      setFaceInspectState({ active: false, faceIndex: 0 });
    } else {
      setFaceInspectState({ active: false, faceIndex: 0 });
    }
  };

  const handleManualZoomChange = useCallback(
    (rawAnchor: { scale: number; focusX: number; focusY: number } | null) => {
      if (!rawAnchor || rawAnchor.scale <= 1.05) {
        clearManualZoomAnchor();
        if (deckState.zoomLocked && zoomLockMode !== 'face_track') {
          setZoomLockMode('off');
          dispatchDeck({ type: 'SET_ZOOM_LOCK', locked: false, scale: 1 });
        }
        return;
      }
      const nextAnchor: ManualZoomAnchor = {
        scale: rawAnchor.scale,
        focusX: rawAnchor.focusX,
        focusY: rawAnchor.focusY,
        ...(currentDeckAsset ? { sourceAsset: toComparableAssetMeta(currentDeckAsset) } : {}),
      };
      manualZoomAnchorRef.current = nextAnchor;
      setManualZoomAnchor(nextAnchor);
      if (
        deckState.zoomLocked &&
        zoomLockMode !== 'face_track' &&
        Math.abs(rawAnchor.scale - deckState.zoomScale) > 0.02
      ) {
        setZoomLockMode(rawAnchor.scale >= 3.0 ? 'fixed_3_6' : 'fixed_2_4');
        dispatchDeck({ type: 'SET_ZOOM_LOCK', locked: true, scale: rawAnchor.scale });
      }
    },
    [
      clearManualZoomAnchor,
      currentDeckAsset,
      deckState.zoomLocked,
      deckState.zoomScale,
      dispatchDeck,
      zoomLockMode,
    ],
  );

  const handleToggleManualZoomLock = useCallback(
    (currentScale: number, rawAnchor: { scale: number; focusX: number; focusY: number }) => {
      if (Platform.OS !== 'web') {
        void Haptics.selectionAsync();
      }
      lockedViewportRef.current = null;
      const currentlyManualLocked = deckState.zoomLocked && zoomLockMode !== 'face_track';
      const anchorScale = rawAnchor.scale > 1.05 ? rawAnchor.scale : currentScale;
      const nextAnchor: ManualZoomAnchor = {
        scale: anchorScale,
        focusX: rawAnchor.focusX,
        focusY: rawAnchor.focusY,
        ...(currentDeckAsset ? { sourceAsset: toComparableAssetMeta(currentDeckAsset) } : {}),
      };
      manualZoomAnchorRef.current = nextAnchor;
      setManualZoomAnchor(nextAnchor);

      if (currentlyManualLocked) {
        setZoomLockMode('off');
        dispatchDeck({ type: 'SET_ZOOM_LOCK', locked: false, scale: 1 });
        return;
      }
      setZoomLockMode(currentScale >= 3.0 ? 'fixed_3_6' : 'fixed_2_4');
      dispatchDeck({ type: 'SET_ZOOM_LOCK', locked: true, scale: currentScale });
    },
    [currentDeckAsset, deckState.zoomLocked, dispatchDeck, zoomLockMode],
  );

  const handleEnterFaceInspect = useCallback(
    (zeroBasedIdx: number) => {
      const totalFaces = currentAssetFaces.length;
      if (totalFaces === 0) return;
      const safeIdx = ((zeroBasedIdx % totalFaces) + totalFaces) % totalFaces;
      const face = currentAssetFaces[safeIdx];
      if (face) {
        trackedFaceAnchorRef.current = {
          ...(face.eyeCenter ?? face.center),
          boxWidth: face.box.width,
        };
      }
      setFaceInspectState({ active: true, faceIndex: safeIdx });
      logActionEvent('cull.face.inspect', `进入验脸 (${safeIdx + 1}/${totalFaces})`, {
        meta: {
          faceIndex: safeIdx,
          faceCount: totalFaces,
          precision: currentFaceResult?.precision ?? 'full',
          source,
        },
      });
    },
    [currentAssetFaces, currentFaceResult?.precision, source],
  );

  const handleSingleFaceUpperTap = useCallback(
    (delta: -1 | 1) => {
      showBoundaryNotice(
        `当前仅识别到 1 张脸 · 再点/双击切换${delta === 1 ? '下一张' : '上一张'}`,
        1800,
      );
    },
    [showBoundaryNotice],
  );

  const handleStepFace = useCallback(
    (delta: -1 | 1, _side?: 'left' | 'right') => {
      const totalFaces = currentAssetFaces.length;
      if (totalFaces === 0) return;
      setFaceInspectState((prev) => {
        const nextIdx = cycleFaceIndex(prev.faceIndex, totalFaces, delta);
        const face = currentAssetFaces[nextIdx];
        if (face) {
          trackedFaceAnchorRef.current = {
            ...(face.eyeCenter ?? face.center),
            boxWidth: face.box.width,
          };
        }
        return { active: true, faceIndex: nextIdx };
      });
    },
    [currentAssetFaces],
  );

  const handleExitFaceInspect = useCallback(() => {
    setPendingFaceLatchId(null);
    preserveFaceInspectAcrossStepRef.current = false;
    setFaceInspectState({ active: false, faceIndex: 0 });
    logActionEvent('cull.face.exit', '退出验脸巡检', {
      meta: { hadFaceTrack: zoomLockMode === 'face_track', source },
    });
    if (zoomLockMode === 'face_track') {
      setZoomLockMode('off');
      dispatchDeck({ type: 'SET_ZOOM_LOCK', locked: false, scale: 1 });
    }
  }, [dispatchDeck, source, zoomLockMode]);

  useEffect(() => {
    if (!pendingFaceLatchId) return;
    if (pendingFaceLatchId !== currentDeckAssetId || viewMode !== 'deck') {
      setPendingFaceLatchId(null);
      return;
    }
    if (currentAssetFaces.length > 0) {
      setPendingFaceLatchId(null);
      handleEnterFaceInspect(0);
      return;
    }
    if (!isCurrentDetecting && currentAssetFaces.length === 0) {
      setPendingFaceLatchId(null);
    }
  }, [
    currentAssetFaces.length,
    currentDeckAssetId,
    handleEnterFaceInspect,
    isCurrentDetecting,
    pendingFaceLatchId,
    viewMode,
  ]);

  const handleRecenterCurrentFace = useCallback(() => {
    if (!currentDeckAsset || currentAssetFaces.length === 0) return;
    const safeIdx =
      ((faceInspectState.faceIndex % currentAssetFaces.length) + currentAssetFaces.length) %
      currentAssetFaces.length;
    const activeFace = currentAssetFaces[safeIdx];
    if (!activeFace) return;
    const probe = latestLayoutProbeRef.current;
    const target = computeFaceFocusTransform({
      face: activeFace,
      viewportW: probe.viewportW || screenWidth,
      viewportH: probe.viewportH || screenHeight,
      imageW: currentDeckAsset.width || 1000,
      imageH: currentDeckAsset.height || 1000,
      fitMode: probe.effectiveFit || 'contain',
    });
    topCardRef.current?.setViewportTransform?.(target.scale, target.panX, target.panY, true);
    showBoundaryNotice('已重新对焦至人脸中心', 900);
  }, [
    currentAssetFaces,
    currentDeckAsset,
    faceInspectState.faceIndex,
    screenHeight,
    screenWidth,
    showBoundaryNotice,
  ]);

  const handleFloatingFacePillMainPress = useCallback(() => {
    const totalFaces = currentAssetFaces.length;
    if (totalFaces === 0) {
      if (isCurrentDetecting && currentDeckAssetId) {
        setPendingFaceLatchId((prev) =>
          prev === currentDeckAssetId ? null : currentDeckAssetId,
        );
      }
      return;
    }
    if (!faceInspectState.active) {
      handleEnterFaceInspect(0);
      return;
    }
    if (totalFaces === 1) {
      handleExitFaceInspect();
      return;
    }
    handleStepFace(1);
  }, [
    currentAssetFaces.length,
    currentDeckAssetId,
    faceInspectState.active,
    handleEnterFaceInspect,
    handleExitFaceInspect,
    handleStepFace,
    isCurrentDetecting,
  ]);

  const handleCapsulePress = useCallback(
    (capsule: QuickCapsule) => {
      if (zoomLockMode !== 'face_track') {
        preserveFaceInspectAcrossStepRef.current = false;
      }
      if (topCardRef.current) {
        pendingCapsuleRef.current = capsule;
        topCardRef.current.triggerSwipe(capsule.decision);
      } else {
        dispatchDeck({ type: 'DECIDE_CURRENT', decision: capsule.decision, capsule });
      }
    },
    [dispatchDeck, zoomLockMode],
  );

  const handleCardSwipeDecision = useCallback(
    (decision: CullDecision) => {
      if (zoomLockMode !== 'face_track') {
        preserveFaceInspectAcrossStepRef.current = false;
      }
      const cap = pendingCapsuleRef.current;
      pendingCapsuleRef.current = null;
      const curDeck = ownedDeckRef.current.deck;
      const curAsset = curDeck.assets[curDeck.currentIndex];
      const appliedCap = cap && cap.decision === decision ? cap : undefined;
      if (curAsset) {
        logActionEvent('cull.deck.decide', `滑卡判片：${decision} (${curAsset.filename})`, {
          meta: {
            idx: curDeck.currentIndex,
            deckLen: curDeck.assets.length,
            assetId: curAsset.id,
            itemIds: curAsset.synologyItemIds,
            folderId: curAsset.folderId,
            decision,
            starRating: appliedCap?.starRating,
            prevRating: curAsset.rating ?? 0,
            fileSize: curAsset.fileSize,
          },
        });
      }
      const decideAction: Parameters<typeof cullDeckReducer>[1] = appliedCap
        ? { type: 'DECIDE_CURRENT', decision, capsule: appliedCap }
        : { type: 'DECIDE_CURRENT', decision };
      dispatchDeck(decideAction);

      const activeFilter = deckQuickFilterRef.current;
      if (activeFilter !== 'all') {
        const predicted = cullDeckReducer(curDeck, decideAction);
        const postNav = resolvePostDecisionFilteredIndex({
          assets: predicted.assets,
          decidedIndex: curDeck.currentIndex,
          predictedIndex: predicted.currentIndex,
          filterMode: activeFilter,
          pendingMutations: predicted.pendingMutations,
          reviewedIds: predicted.reviewedIds,
          sessionSkippedIds: predicted.sessionSkippedIds,
          suspectAssetIds: pendingSuspectAssetIdsRef.current,
          falsePositiveIds: qualityFalsePositiveIdsRef.current,
        });
        if (postNav.exhausted) {
          showBoundaryNotice('当前筛选已全部处理完', 1600);
        } else if (postNav.targetIndex >= 0 && postNav.targetIndex !== predicted.currentIndex) {
          dispatchDeck({ type: 'JUMP_TO_INDEX', index: postNav.targetIndex });
          if (postNav.wrapped) {
            showBoundaryNotice('已回绕至前序匹配照片', 1200);
          }
        }
      }
    },
    [dispatchDeck, showBoundaryNotice, zoomLockMode],
  );

  const handleUnmarkCurrent = useCallback(() => {
    const curDeck = ownedDeckRef.current.deck;
    const curAsset = curDeck.assets[curDeck.currentIndex];
    if (!curAsset) return;
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    const isNasCloudRated =
      curAsset.source === 'synology' && (curAsset.rating ?? 0) > 0;
    dispatchDeck({
      type: 'UNMARK_ASSET',
      assetId: curAsset.id,
      isNasCloudRated,
    });
    showBoundaryNotice('已取消标记', 1400);
  }, [dispatchDeck, showBoundaryNotice]);

  const handleCycleQuickFilter = useCallback(() => {
    const curFilter = deckQuickFilterRef.current;
    const curPos = DECK_QUICK_FILTER_ORDER.indexOf(curFilter);
    const nextFilter =
      DECK_QUICK_FILTER_ORDER[(curPos + 1) % DECK_QUICK_FILTER_ORDER.length];
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    deckQuickFilterRef.current = nextFilter;
    setDeckQuickFilter(nextFilter);
    const nasModeNow = sourceRef.current === 'synology';
    if (nextFilter === 'all') {
      showBoundaryNotice('已显示全部照片', 1200);
      return;
    }
    const curDeck = ownedDeckRef.current.deck;
    const curAsset = curDeck.assets[curDeck.currentIndex];
    const curMatches =
      Boolean(curAsset) &&
      matchesDeckQuickFilter({
        asset: curAsset,
        pending: curDeck.pendingMutations[curAsset.id] ?? null,
        reviewedDecision: curDeck.reviewedIds[curAsset.id],
        isSessionSkipped: curDeck.sessionSkippedIds.includes(curAsset.id),
        filterMode: nextFilter,
        suspectAssetIds: pendingSuspectAssetIdsRef.current,
      });
    if (curMatches) {
      showBoundaryNotice(
        `快筛：${getDeckQuickFilterLabel(nextFilter, nasModeNow)}`,
        1300,
      );
      return;
    }
    const nextIdx = findNextFilteredIndex({
      assets: curDeck.assets,
      startIndex: curDeck.currentIndex,
      delta: 1,
      filterMode: nextFilter,
      pendingMutations: curDeck.pendingMutations,
      reviewedIds: curDeck.reviewedIds,
      sessionSkippedIds: curDeck.sessionSkippedIds,
      suspectAssetIds: pendingSuspectAssetIdsRef.current,
      wrap: true,
    });
    if (nextIdx >= 0) {
      dispatchDeck({ type: 'JUMP_TO_INDEX', index: nextIdx });
      showBoundaryNotice(
        `快筛：${getDeckQuickFilterLabel(nextFilter, nasModeNow)}`,
        1300,
      );
    } else {
      showBoundaryNotice('当前筛选暂无照片', 1800);
    }
  }, [dispatchDeck, showBoundaryNotice]);

  const handleResetQuickFilter = useCallback(() => {
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    deckQuickFilterRef.current = 'all';
    setDeckQuickFilter('all');
    showBoundaryNotice('已显示全部照片', 1200);
  }, [showBoundaryNotice]);

  const handleDeckStepRelative = useCallback(
    (delta: number) => {
      const curDeck = ownedDeckRef.current.deck;
      const activeFilter = deckQuickFilterRef.current;
      if (activeFilter !== 'all') {
        if (faceInspectState.active) {
          preserveFaceInspectAcrossStepRef.current = true;
        }
        const nextIdx = findNextFilteredIndex({
          assets: curDeck.assets,
          startIndex: curDeck.currentIndex,
          delta,
          filterMode: activeFilter,
          pendingMutations: curDeck.pendingMutations,
          reviewedIds: curDeck.reviewedIds,
          sessionSkippedIds: curDeck.sessionSkippedIds,
          suspectAssetIds: pendingSuspectAssetIdsRef.current,
          wrap: false,
        });
        if (nextIdx >= 0) {
          dispatchDeck({ type: 'JUMP_TO_INDEX', index: nextIdx });
        } else if (delta < 0 && windowStartOffsetRef.current > 0) {
          void handleLoadEarlierAssets({ stepBackAfterPrepend: true });
        } else {
          showBoundaryNotice(
            delta > 0 ? '没有更多符合筛选的照片' : '前面没有符合筛选的照片',
            1300,
          );
        }
        return;
      }
      if (delta < 0 && curDeck.currentIndex === 0 && windowStartOffsetRef.current > 0) {
        void handleLoadEarlierAssets({ stepBackAfterPrepend: true });
        return;
      }
      if (faceInspectState.active) {
        preserveFaceInspectAcrossStepRef.current = true;
      }
      const fromIdx = curDeck.currentIndex;
      const toIdx = Math.min(Math.max(0, fromIdx + delta), Math.max(0, curDeck.assets.length - 1));
      logActionEvent('cull.deck.step', `切卡：${fromIdx + 1} -> ${toIdx + 1}`, {
        meta: {
          delta,
          fromIdx,
          toIdx,
          fromItemIds: curDeck.assets[fromIdx]?.synologyItemIds,
          toItemIds: curDeck.assets[toIdx]?.synologyItemIds,
        },
      });
      dispatchDeck({ type: 'STEP_RELATIVE', delta });
    },
    [dispatchDeck, faceInspectState.active, handleLoadEarlierAssets, showBoundaryNotice],
  );



  // 针对已信任自签名 HTTPS 证书的群晖相册，按用途分别预取主卡高清图与网格缩略图到本地缓存
  const mapAssetUri = useCallback(
    (asset: CullAsset): CullAsset => {
      const previewCached = resolvedNasUris[`${asset.id}:preview`] ?? resolvedNasUris[asset.id];
      const thumbCached = resolvedNasUris[`${asset.id}:thumb`] ?? previewCached;
      if (!previewCached && !thumbCached) return asset;
      return {
        ...asset,
        uri: previewCached ?? asset.uri,
        previewUri: previewCached ?? asset.previewUri ?? asset.uri,
        thumbUri: thumbCached ?? asset.thumbUri ?? asset.uri,
      };
    },
    [resolvedNasUris],
  );

  const handleVideoFrameCached = useCallback(
    (assetId: string, fileUri: string, durationSec?: number) => {
      if (!assetId || !fileUri) return;
      setResolvedNasUris((prev) => ({
        ...prev,
        [`${assetId}:preview`]: fileUri,
        [`${assetId}:thumb`]: prev[`${assetId}:thumb`] ?? fileUri,
      }));
      if (typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0) {
        setAllAssets((prev) =>
          prev.map((item) =>
            item.id === assetId && !item.durationSec ? { ...item, durationSec } : item,
          ),
        );
      }
    },
    [],
  );

  const resolveThumbBatch = useCallback(
    async (targets: CullAsset[], variant: 'preview' | 'thumb' = 'preview') => {
      if (source !== 'synology' || nasCfg.scheme !== 'https') return;
      const pending = targets.filter((it) => {
        if (!it || !(it.thumbUri || it.previewUri || it.uri)) return false;
        const key = `${it.id}:${variant}`;
        return !resolvedNasUrisRef.current[key] && !inFlightThumbKeysRef.current.has(key);
      });
      if (pending.length === 0) return;

      const reqEpoch = requestEpochRef.current;
      const concurrency = resolveNasThumbConcurrency(nasCfg.resolvedRoute);
      const updates: Record<string, string> = {};
      await runWithConcurrencyLimit(pending, concurrency, async (it) => {
        if (reqEpoch !== requestEpochRef.current) return;
        const key = `${it.id}:${variant}`;
        inFlightThumbKeysRef.current.add(key);
        try {
          const rawCandidates =
            variant === 'thumb'
              ? [it.thumbUri, ...(it.thumbFallbackUris ?? []), it.uri]
              : [it.previewUri, ...(it.previewFallbackUris ?? []), it.uri];
          const seen = new Set<string>();
          const candidates: string[] = [];
          for (const u of rawCandidates) {
            const clean = typeof u === 'string' ? u.trim() : '';
            if (!clean || clean.startsWith('file://') || seen.has(clean)) continue;
            seen.add(clean);
            candidates.push(clean);
          }
          let localUri: string | null = null;
          for (let i = 0; i < candidates.length; i += 1) {
            if (reqEpoch !== requestEpochRef.current) return;
            const cacheKey = i === 0 ? `${it.id}_${variant}` : `${it.id}_${variant}_fb${i}`;
            localUri = await resolveNasThumbnailUriIfPinned(nasCfg, candidates[i], cacheKey);
            if (localUri) break;
          }
          if (localUri && reqEpoch === requestEpochRef.current) {
            updates[key] = localUri;
          }
        } finally {
          inFlightThumbKeysRef.current.delete(key);
        }
      });

      if (reqEpoch === requestEpochRef.current && Object.keys(updates).length > 0) {
        setResolvedNasUris((prev) => ({ ...prev, ...updates }));
      }
    },
    [nasCfg, source],
  );

  useEffect(() => {
    if (viewMode === 'deck' && deckState.assets.length > 0) {
      const pinnedIds = [
        prevDeckAsset?.id,
        currentDeckAsset?.id,
        nextDeckAsset?.id,
        photoInfoTargetAsset?.id,
        previewState?.asset.id,
      ].filter((id): id is string => Boolean(id));
      prefetchControllerRef.current?.sync({
        source,
        assets: deckState.assets,
        currentIndex: deckState.currentIndex,
        nasCfg,
        resolvedUriMap: resolvedNasUrisRef.current,
        pinnedAssetIds: pinnedIds,
        hasMoreAssets,
        loadingMore: loading || loadingMore,
        onResolvedPatch: (patch) => {
          setResolvedNasUris((prev) => ({ ...prev, ...patch }));
        },
        onEvictResolvedKeys: (keys) => {
          if (keys.length === 0) return;
          setResolvedNasUris((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const k of keys) {
              if (k in next) {
                delete next[k];
                changed = true;
              }
            }
            return changed ? next : prev;
          });
        },
        onLoadNextPage: () => {
          void handleLoadMoreAssetsRef.current();
        },
      });
    } else if (
      viewMode === 'deck' &&
      deckState.assets.length === 0 &&
      hasMoreAssets &&
      !loading &&
      !loadingMore
    ) {
      void handleLoadMoreAssetsRef.current();
    } else if (viewMode === 'review' && source === 'synology' && nasCfg.scheme === 'https') {
      const isRelay = nasCfg.resolvedRoute === 'relay';
      const targets = Object.values(deckState.pendingMutations)
        .map((m) => m.asset)
        .slice(0, isRelay ? 24 : 48);
      void resolveThumbBatch(targets, 'thumb');
    }
  }, [
    currentDeckAsset?.id,
    deckState.assets,
    deckState.currentIndex,
    deckState.pendingMutations,
    hasMoreAssets,
    loading,
    loadingMore,
    nasCfg,
    nextDeckAsset?.id,
    photoInfoTargetAsset?.id,
    prevDeckAsset?.id,
    previewState?.asset.id,
    resolveThumbBatch,
    source,
    viewMode,
  ]);

  onNasLoginSuccessRef.current = async ({ prevConfig, nextConfig, sid: nextSid }) => {
    setResolvedNasUris({});
    const prevServerKey = buildNasPendingServerKey(prevConfig);
    const nextServerKey = buildNasPendingServerKey(nextConfig);
    const resolved = resolvePostLoginNasScope({
      prevServerKey,
      nextServerKey,
      currentContext: {
        nasSpace,
        nasBrowseMode,
        nasFolder: nasSelectedFolder,
        nasAlbum: nasSelectedAlbum,
        nasRatingFilter,
        activePresetId,
        scope,
        monthKey: activeMonthKey,
      },
      savedLastSession: latestPersistedLastSessionRef.current,
      cameraPresets,
    });
    setSource('synology');
    setScope(resolved.scope);
    setActiveMonthKey(resolved.monthKey);
    setNasSpace(resolved.space);
    setNasBrowseMode(resolved.browseMode);
    setNasSelectedFolder(resolved.folder);
    setNasSelectedAlbum(resolved.album);
    setNasRatingFilter(resolved.ratingFilter);
    setActivePresetId(resolved.activePreset?.id ?? null);
    setReviewTab('all');
    await refreshSource('synology', {
      cfg: nextConfig,
      sid: nextSid,
      space: resolved.space,
      browseMode: resolved.browseMode,
      folderPath: resolved.folder?.path ?? '',
      folderId: resolved.folder?.id,
      album: resolved.album,
      ratingFilter: resolved.ratingFilter,
      enableStemGrouping: resolved.activePreset?.enableStemGrouping ?? true,
      presetForError: resolved.activePreset,
      resetPoolBeforeFetch: true,
      resetScopeToRoot: !resolved.preserved,
      scopeOverride: resolved.scope,
      monthKeyOverride: resolved.monthKey,
    });
  };

  onNasLogoutSuccessRef.current = () => {
    setResolvedNasUris({});
    void clearPersistedFaceIndex({ sourcePrefix: 'syno:' });
    faceQueueRef.current?.removeByPrefix('syno:');
    setFaceDetectionMap((prev) => {
      const next: Record<string, FaceDetectionResult> = {};
      let removed = false;
      for (const [key, val] of Object.entries(prev)) {
        if (key.startsWith('syno:')) {
          removed = true;
        } else {
          next[key] = val;
        }
      }
      return removed ? next : prev;
    });
    metadataCacheRef.current.clear();
    prefetchControllerRef.current?.reset();
    setPostCommitStarBatchDone(false);
    setPostCommitOneStarAssets([]);
    setCleanupCandidates([]);
    setCleanupModalOpen(false);
    setPreviewState(null);
    setMissingPresetInfo(null);
    setErrorMsg(null);
    clearCandidatePool('synology', activeNasServerKey, 'nas_folder', null, nasRatingFilter);
    setViewMode((prev) => (prev === 'home' ? prev : 'home'));
    refreshQuickCacheUsage({ force: true });
    setCommitNotice('已安全退出 NAS 会话并清理本地图片缓存（账号密码已保留）');
  };

  const handleConfirmNasLogout = useCallback(async () => {
    if (nasAuth.logoutBusy) return;
    requestEpochRef.current += 1;
    setLoading(false);
    loadingMoreRef.current = false;
    setLoadingMore(false);
    clearFotoApiInfoCache();
    await nasAuth.handleConfirmLogout();
  }, [nasAuth]);

  const handleAddAlbumCapsule = async (albumName: string) => {
    const clean = albumName.trim();
    if (!clean) return;
    const palette = [AppTheme.accentWarm, AppTheme.accent, '#A78BFA', '#F472B6', AppTheme.success];
    const nextCap: QuickCapsule = {
      id: `cap-${Date.now()}`,
      label: clean,
      icon: 'folder-open',
      actionKind: 'album',
      targetAlbumName: clean,
      decision: 'keep',
      accentColor: palette[localCapsules.length % palette.length],
    };
    const next = [...localCapsules, nextCap];
    setLocalCapsules(next);
    await savePhotoCullCapsules(next);
  };

  const performResetReviewed = useCallback(() => {
    if (source === 'local') {
      localReviewedRef.current = {};
      setLocalReviewedStore({});
      AsyncStorage.removeItem(LOCAL_REVIEWED_V2_KEY).catch(() => {});
    } else if (source === 'demo') {
      demoReviewedRef.current = {};
      setDemoReviewedStore({});
    }
    const nextBookmarks: Record<string, CullResumeBookmark> = {};
    for (const [k, b] of Object.entries(resumeBookmarksRef.current)) {
      if (b.source !== source) nextBookmarks[k] = b;
    }
    resumeBookmarksRef.current = nextBookmarks;
    setResumeBookmarks(nextBookmarks);
    void saveResumeBookmarksV1(AsyncStorage, nextBookmarks).catch(() => {});
    setResumedBannerText(null);
    setResetConfirmOpen(false);
    prefetchControllerRef.current?.reset();
    const targetServerKey = source === 'synology' ? activeNasServerKey : source;
    rebuildDeckForSource(source, targetServerKey, allAssets, scope, sortOrder, activeMonthKey, nasRatingFilter, {
      preserveBookmark: false,
    });
    setCommitNotice('已清空本机已审保留记录，待结算草稿队列已保留。');
    setErrorMsg(null);
  }, [activeMonthKey, activeNasServerKey, allAssets, nasRatingFilter, rebuildDeckForSource, scope, sortOrder, source]);

  const handleResetPress = () => {
    if (Platform.OS === 'web') {
      setResetConfirmOpen(true);
      return;
    }
    Alert.alert(
      '重置本机已审记录',
      '将清空本地记住的已审保留进度（待结算草稿队列仍保留），确定继续吗？',
      [
        { text: '取消', style: 'cancel' },
        { text: '确定重置', style: 'destructive', onPress: performResetReviewed },
      ],
    );
  };

  const handleCommitBatch = async (options?: { silentAlertOnSuccess?: boolean }): Promise<boolean> => {
    const items = Object.values(deckState.pendingMutations);
    if (items.length === 0) return true;
    setSubmitting(true);
    setErrorMsg(null);
    setCommitNotice(null);
    setNasCommitFailedCount(0);
    setPostCommitStarBatchDone(false);
    setPostCommitOneStarAssets([]);
    try {
      const committedIds: string[] = [];
      const removedLocalTrashIds = new Set<string>();
      const committedNasRatings = new Map<string, number>();
      const justCommittedOneStar: CullAsset[] = [];
      const successNotes: string[] = [];
      const failureNotes: string[] = [];

      const { localAlbums, localTrashIds } = computeLocalCommitMutations(items);
      const synoItems = items.filter((m) => m.asset.source === 'synology');
      const demoItems = items.filter((m) => m.asset.source === 'demo');

      if (localAlbums.length > 0) {
        const res = await commitLocalFavoritesAndAlbums(localAlbums);
        committedIds.push(...res.succeeded);
        if (res.succeeded.length > 0) {
          successNotes.push(`归入相册/精选 ${res.succeeded.length} 张`);
        }
        if (res.failed.length > 0) {
          failureNotes.push(`相册写入失败 ${res.failed.length} 张`);
        }
      }

      if (localTrashIds.length > 0) {
        const ok = await commitLocalTrashBatch(localTrashIds);
        if (ok) {
          committedIds.push(...localTrashIds);
          for (const id of localTrashIds) removedLocalTrashIds.add(id);
          successNotes.push(`移入系统「最近删除」${localTrashIds.length} 张`);
        } else {
          failureNotes.push('已取消系统删除确认');
        }
      }

      if (synoItems.length > 0) {
        if (!fotoSid) {
          setNasCommitFailedCount(synoItems.length);
          failureNotes.push(`NAS 未登录，保留待同步星标 ${synoItems.length} 张`);
        } else {
          const effectiveUid =
            currentFotoUserId ?? (await getCachedCurrentFotoUserId(nasCfg, fotoSid));
          const { syncableToFoto, crossUserTrash, crossUserNonTrash } =
            partitionNasPendingForRatingSync(synoItems, effectiveUid);
          if (crossUserTrash.length > 0) {
            const byAssetId = new Map(allAssets.map((a) => [a.id, a] as const));
            const crossAssets = crossUserTrash.map((m) => ({
              ...(byAssetId.get(m.assetId) ?? m.asset),
              rating: 1,
            }));
            setPostCommitStarBatchDone(true);
            setPostCommitOneStarAssets((prev) => {
              const byId = new Map(prev.map((a) => [a.id, a] as const));
              for (const a of crossAssets) byId.set(a.id, a);
              return [...byId.values()];
            });
            successNotes.push(
              `他人个人空间待删 ${crossUserTrash.length} 张已就绪，请点击「前往清理」执行管理员跨库删除`,
            );
          }
          if (crossUserNonTrash.length > 0) {
            successNotes.push(
              `保留他人个人空间本地标记 ${crossUserNonTrash.length} 张（群晖不支持跨户写星标）`,
            );
          }
          if (syncableToFoto.length > 0) {
            const updatesPayload = syncableToFoto.map((m) => ({
              assetId: m.assetId,
              space: (m.assetId.startsWith('syno:personal:') ? 'personal' : 'shared') as SynologyPhotosSpace,
              itemIds: m.asset.synologyItemIds ?? [],
              rating: m.starRating ?? (m.decision === 'trash' ? 1 : m.decision === 'favorite' ? 5 : 3),
            }));
            const ratingByAssetId = new Map(updatesPayload.map((u) => [u.assetId, u.rating] as const));
            const res = await updateNasPhotoRatings(nasCfg, fotoSid, updatesPayload, {
              defaultSpace: nasSpace,
              onSessionExpiredRelogin: async () => {
                const relogin = await trySilentRelogin(nasCfg, 'Foto');
                if (relogin.ok) {
                  setFotoSid(relogin.sid);
                  return relogin.sid;
                }
                if (relogin.reason === 'two_factor_required') {
                  enterNasOtpStep(
                    relogin.deviceTokenExpired
                      ? '此设备的可信状态已失效，请输入 6 位验证码后重试提交星标'
                      : '相册会话已过期，请输入 6 位验证码后重试提交星标',
                  );
                }
                return null;
              },
            });
            if (res.refreshedSid) setFotoSid(res.refreshedSid);
            if (res.succeededAssetIds.length > 0) {
              committedIds.push(...res.succeededAssetIds);
              const synoItemById = new Map(syncableToFoto.map((m) => [m.assetId, m.asset] as const));
              for (const id of res.succeededAssetIds) {
                const r = ratingByAssetId.get(id);
                if (typeof r === 'number') {
                  committedNasRatings.set(id, r);
                  if (r === 1 && synoItemById.get(id)) {
                    justCommittedOneStar.push({ ...synoItemById.get(id)!, rating: 1 });
                  }
                }
              }
            }
            if (res.succeededCount > 0) {
              setPostCommitStarBatchDone(true);
              setPostCommitOneStarAssets((prev) => {
                const byId = new Map(prev.map((a) => [a.id, a] as const));
                for (const a of justCommittedOneStar) byId.set(a.id, a);
                return [...byId.values()];
              });
              successNotes.push(`同步群晖星标 ${res.succeededCount} 张（未删除原文件）`);
            }
            if (res.failedCount > 0) {
              setNasCommitFailedCount(res.failedCount);
              failureNotes.push(`群晖星标失败 ${res.failedCount} 张，已保留可一键重试`);
            } else {
              setNasCommitFailedCount(0);
            }
          } else {
            setNasCommitFailedCount(0);
          }
        }
      }

      if (demoItems.length > 0) {
        committedIds.push(...demoItems.map((m) => m.assetId));
        successNotes.push(`演示结算 ${demoItems.length} 张`);
      }

      if (committedNasRatings.size > 0) {
        setAllAssets((prev) =>
          prev.map((a) =>
            committedNasRatings.has(a.id)
              ? { ...a, rating: committedNasRatings.get(a.id) }
              : a,
          ),
        );
      }
      if (committedIds.length > 0) {
        dispatchDeck({ type: 'COMMIT_PENDING_SUCCESS', committedIds });
      }
      if (removedLocalTrashIds.size > 0) {
        const removedList = [...removedLocalTrashIds];
        dispatchDeck({ type: 'REMOVE_DELETED_ASSETS', removedIds: removedList });
        setAllAssets((prev) => prev.filter((a) => !removedLocalTrashIds.has(a.id)));
      }
      setSelectedReviewIds({});
      setMultiSelectMode(false);

      const okSummary = successNotes.join('；');
      const failSummary = failureNotes.join('；');
      logActionEvent('cull.commit.batch', `批量结算完成：${okSummary || '无成功'}`, {
        level: failSummary ? 'warn' : 'info',
        meta: {
          source,
          committedCount: committedIds.length,
          nasFailedCount: synoItems.length > 0 ? nasCommitFailedCount : 0,
          okSummary,
          failSummary,
        },
      });
      if (okSummary) setCommitNotice(okSummary);
      if (failSummary) setErrorMsg(failSummary);
      if (Platform.OS !== 'web') {
        if (okSummary && !failSummary) {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        } else if (failSummary) {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
        }
        if (failSummary || !options?.silentAlertOnSuccess) {
          Alert.alert(
            failSummary ? '部分完成' : source === 'synology' ? '星标同步完成' : '结算完成',
            [okSummary, failSummary].filter(Boolean).join('\n') || '已完成',
          );
        }
      }
      return failSummary === '' && (committedIds.length > 0 || okSummary.length > 0);
    } finally {
      setSubmitting(false);
    }
  };

  // === 衍生状态（单次 Memo 汇总，避免重复遍历/随机洗牌） ===
  const isNasMode = source === 'synology';
  const isStarOnlyGuardActive = Boolean(isNasMode && activePreset?.starOnlyGuard);
  const effectiveNasScopeSpace: SynologyPhotosSpace = activePreset?.space ?? nasSpace;
  const effectiveNasScopeBrowseMode: NasBrowseMode = activePreset ? 'folder' : nasBrowseMode;
  const effectiveNasScopeFolderId =
    !activePreset && nasBrowseMode === 'folder' ? nasSelectedFolder?.id : undefined;
  const effectiveNasScopeFolderPath =
    activePreset?.folderPath ??
    (effectiveNasScopeBrowseMode === 'folder' ? nasSelectedFolder?.path ?? '' : '');
  const effectiveNasScopeAlbum =
    !activePreset && nasBrowseMode === 'album' ? nasSelectedAlbum : null;
  const reviewBaseScopeKey = useMemo(
    () =>
      isNasMode
        ? `${activeNasServerKey}|${effectiveNasScopeSpace}|${effectiveNasScopeBrowseMode}|${
            effectiveNasScopeBrowseMode === 'album'
              ? effectiveNasScopeAlbum?.id ?? ''
              : effectiveNasScopeFolderId ?? effectiveNasScopeFolderPath
          }`
        : source,
    [
      activeNasServerKey,
      effectiveNasScopeAlbum?.id,
      effectiveNasScopeBrowseMode,
      effectiveNasScopeFolderId,
      effectiveNasScopeFolderPath,
      effectiveNasScopeSpace,
      isNasMode,
      source,
    ],
  );
  const {
    setHomeNasStarCounts,
    reviewNasAnnotated,
    setReviewNasAnnotated,
    activeNasStarCounts,
    cancelNasAlbumAnnotatedScan,
    loadNasReviewAnnotatedPage,
    startNasAlbumAnnotatedScan,
  } = usePhotoCullReviewScanner({
    storageHydrated,
    isNasMode,
    nasCfg,
    fotoSid,
    viewMode,
    reviewSourceMode,
    reviewTab,
    reviewBaseScopeKey,
    effectiveNasScopeSpace,
    effectiveNasScopeBrowseMode,
    effectiveNasScopeFolderId,
    effectiveNasScopeFolderPath,
    effectiveNasScopeAlbum,
    enableStemGrouping: activePreset?.enableStemGrouping ?? true,
    sortOrder,
    executeNasPageFetchWithRecovery,
  });
  reviewScannerSettersRef.current = { setHomeNasStarCounts, setReviewNasAnnotated };

  const handleBatchRetagSelected = useCallback(
    (entries: AnnotatedReviewEntry[], target: RetagTarget) => {
      if (entries.length === 0) return;
      if (Platform.OS !== 'web') {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      }
      const batchId = entries.length > 1 ? `review-batch-${Date.now()}` : undefined;
      for (const entry of entries) {
        handleRetagAsset(entry, target, batchId);
      }
      setMultiSelectMode(false);
      setSelectedReviewIds({});
    },
    [handleRetagAsset],
  );
  const activeReviewTabs = useMemo(() => {
    if (!isNasMode) return LOCAL_REVIEW_TABS;
    return NAS_REVIEW_TABS.filter((tab) => {
      if (tab.id !== 'star_2') return true;
      if (reviewTab === 'star_2') return true;
      return (activeNasStarCounts?.star2 ?? 0) > 0 ||
        allAssets.some((a) => (a.rating ?? 0) === 2) ||
        Object.values(deckState.pendingMutations).some((p) => p.starRating === 2);
    });
  }, [activeNasStarCounts?.star2, allAssets, deckState.pendingMutations, isNasMode, reviewTab]);
  const pendingItems = useMemo(
    () => Object.values(deckState.pendingMutations).sort((a, b) => b.createdAt - a.createdAt),
    [deckState.pendingMutations],
  );
  useEffect(() => {
    if (!isNasMode || !fotoSid || !nasCfg.host) { setCurrentFotoUserId(null); return; }
    let cancelled = false;
    void getCachedCurrentFotoUserId(nasCfg, fotoSid).then((uid) => {
      if (!cancelled) setCurrentFotoUserId(uid);
    });
    return () => { cancelled = true; };
  }, [fotoSid, isNasMode, nasCfg]);
  const committedOneStarAssets = useMemo(
    () => extractStageTwoCleanupNasAssets(allAssets, activeSourcePending, currentFotoUserId),
    [activeSourcePending, allAssets, currentFotoUserId],
  );

  const openOneStarCleanup = useCallback(
    (targets: CullAsset[]) => {
      if (isStarOnlyGuardActive || targets.length === 0) return;
      if (Platform.OS !== 'web') {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      }
      setCleanupCandidates(targets);
      setLastCleanupResult(null);
      setCleanupModalOpen(true);
      void resolveThumbBatch(targets.slice(0, 36), 'thumb');
    },
    [isStarOnlyGuardActive, resolveThumbBatch],
  );

  const handleExecuteNasCleanup = useCallback(
    async (groups: NasCleanupGroupItem[]) => {
      if (groups.length === 0 || isStarOnlyGuardActive) return;
      if (!fotoSid || !nasCfg.host) {
        setErrorMsg('NAS 会话未就绪，请先连接群晖 NAS');
        openNasModal();
        return;
      }
      setCleanupBusy(true);
      setErrorMsg(null);
      try {
        const res = await deleteNasPhotoGroups(nasCfg, fotoSid, groups, {
          currentFotoUserId,
          albumPassphrase: nasSelectedAlbum?.passphrase,
          onSessionExpiredRelogin: async () => {
            const relogin = await trySilentRelogin(nasCfg, 'Foto');
            if (relogin.ok) {
              setFotoSid(relogin.sid);
              return relogin.sid;
            }
            if (relogin.reason === 'two_factor_required') {
              enterNasOtpStep(
                relogin.deviceTokenExpired
                  ? '此设备的可信状态已失效，请输入 6 位验证码后重试清理'
                  : '相册会话已过期，请输入 6 位验证码后重试清理',
              );
            }
            return null;
          },
        });
        if (res.refreshedSid) {
          setFotoSid(res.refreshedSid);
        }
        setLastCleanupResult(res);

        if (res.succeededAssetIds.length > 0) {
          const { remainingCandidates, removedSet } = reconcileNasCleanupCandidates(
            cleanupCandidates,
            res.succeededAssetIds,
          );
          setCleanupCandidates(remainingCandidates);
          setPostCommitOneStarAssets((prev) => prev.filter((a) => !removedSet.has(a.id)));
          setAllAssets((prev) => prev.filter((a) => !removedSet.has(a.id)));
          dispatchDeck({ type: 'COMMIT_PENDING_SUCCESS', committedIds: res.succeededAssetIds });
          dispatchDeck({ type: 'REMOVE_DELETED_ASSETS', removedIds: res.succeededAssetIds });
          setCommitNotice(
            `已清理 ${res.succeededCount} 张（${res.succeededFileCount} 个文件），释放 ${formatBytes(res.freedBytes)}`,
          );
        }
        logActionEvent('cull.nas.cleanup_done', `1★ 淘汰清理完成：成功 ${res.succeededCount} 张，失败 ${res.failedCount} 张`, {
          level: res.failedCount > 0 ? 'warn' : 'info',
          meta: {
            succeededCount: res.succeededCount,
            succeededFileCount: res.succeededFileCount,
            freedBytes: res.freedBytes,
            failedCount: res.failedCount,
          },
        });

        if (Platform.OS !== 'web') {
          void Haptics.notificationAsync(
            res.failedCount > 0
              ? Haptics.NotificationFeedbackType.Warning
              : Haptics.NotificationFeedbackType.Success,
          );
        }
      } finally {
        setCleanupBusy(false);
      }
    },
    [
      cleanupCandidates,
      currentFotoUserId,
      dispatchDeck,
      enterNasOtpStep,
      fotoSid,
      isStarOnlyGuardActive,
      nasCfg,
      nasSelectedAlbum?.passphrase,
      openNasModal,
    ],
  );

  const handleGlobalOneStarDeleted = useCallback(
    (deletedIds: string[], deletedFileCount: number, freedBytes: number) => {
      if (deletedIds.length === 0) return;
      const removedSet = new Set(deletedIds);
      setPostCommitOneStarAssets((prev) => prev.filter((a) => !removedSet.has(a.id)));
      setAllAssets((prev) => prev.filter((a) => !removedSet.has(a.id)));
      setOwnedDeck((prev) => {
        if (prev.source !== 'synology') return prev;
        const nextAssets = prev.deck.assets.filter((a) => !removedSet.has(a.id));
        return {
          ...prev,
          deck: {
            ...prev.deck,
            assets: nextAssets,
            currentIndex: Math.min(prev.deck.currentIndex, nextAssets.length),
          },
        };
      });
      setCommitNotice(
        `全局 1★ 已清理 ${deletedIds.length} 组（${deletedFileCount} 个文件），释放 ${formatBytes(freedBytes)}`,
      );
    },
    [],
  );

  const handleGlobalOneStarRatingUpdated = useCallback(
    (asset: CullAsset, nextRating: number) => {
      const targetIds = new Set(asset.synologyItemIds ?? []);
      setAllAssets((prev) =>
        prev.map((it) => {
          const hit =
            it.id === asset.id ||
            (targetIds.size > 0 && (it.synologyItemIds ?? []).some((id) => targetIds.has(id)));
          return hit ? { ...it, rating: nextRating } : it;
        }),
      );
      if (nextRating !== 1) {
        setPostCommitOneStarAssets((prev) =>
          prev.filter(
            (it) =>
              it.id !== asset.id &&
              !(targetIds.size > 0 && (it.synologyItemIds ?? []).some((id) => targetIds.has(id))),
          ),
        );
      }
    },
    [],
  );

  const handleGlobalOneStarSummaryUpdate = useCallback(
    ({ groupCount }: { groupCount: number }) => {
      setGlobalOneStarBadgeCount(groupCount);
    },
    [],
  );

  const handleGlobalOneStarThumbs = useCallback(
    (targets: CullAsset[]) => {
      void resolveThumbBatch(targets, 'thumb');
    },
    [resolveThumbBatch],
  );

  const handleGlobalOneStarPreviews = useCallback(
    (targets: CullAsset[]) => {
      void resolveThumbBatch(targets, 'preview');
    },
    [resolveThumbBatch],
  );

  const defaultDupScanScope = useMemo<DuplicateScanScope>(() => {
    const effectiveBrowseMode: NasBrowseMode = activePreset ? 'folder' : nasBrowseMode;
    const effectiveSpace: SynologyPhotosSpace = activePreset?.space ?? nasSpace;
    if (effectiveBrowseMode === 'album' && nasSelectedAlbum) {
      return {
        kind: 'album',
        space: 'personal',
        albumId: nasSelectedAlbum.id,
        albumName: nasSelectedAlbum.name,
        itemCount: nasSelectedAlbum.itemCount,
      };
    }
    if (effectiveBrowseMode === 'folder' && (activePreset?.folderPath || nasSelectedFolder?.path)) {
      return {
        kind: 'folder',
        space: effectiveSpace,
        folderId: activePreset ? undefined : nasSelectedFolder?.id,
        folderPath: activePreset?.folderPath ?? nasSelectedFolder?.path ?? '/',
      };
    }
    return {
      kind: 'all',
      space: effectiveSpace,
    };
  }, [activePreset, nasBrowseMode, nasSelectedAlbum, nasSelectedFolder?.id, nasSelectedFolder?.path, nasSpace]);

  const handleDupMarkedOneStarAssets = useCallback((itemIds: number[]) => {
    if (itemIds.length === 0) return;
    const idSet = new Set(itemIds);
    setAllAssets((prev) =>
      prev.map((a) =>
        (a.synologyItemIds ?? []).some((id) => idSet.has(id)) ? { ...a, rating: 1 } : a,
      ),
    );
  }, []);

  const dupCleanupModalElement = (
    <NasDuplicateCleanupModal
      visible={dupCleanupOpen}
      nasCfg={nasCfg}
      fotoSid={fotoSid}
      albumPassphrase={!activePreset && nasBrowseMode === 'album' ? nasSelectedAlbum?.passphrase : undefined}
      presets={cameraPresets}
      defaultScope={defaultDupScanScope}
      mapAssetUri={mapAssetUri}
      onRequestThumbs={handleGlobalOneStarThumbs}
      onRequestPreview={handleGlobalOneStarPreviews}
      onVideoFrameCached={handleVideoFrameCached}
      onFotoSidRefreshed={(sid) => setFotoSid(sid)}
      onOpenNasLogin={openNasModal}
      onMarkedOneStarAssets={handleDupMarkedOneStarAssets}
      onProceedToStageTwoCleanup={(assets) => {
        setLastCleanupResult(null);
        setCleanupCandidates(assets);
        setCleanupModalOpen(true);
      }}
      onOpenGlobalOneStarCenter={() => setGlobalOneStarOpen(true)}
      onClose={() => setDupCleanupOpen(false)}
    />
  );

  const globalOneStarModalElement = (
    <GlobalOneStarCenterModal
      visible={globalOneStarOpen}
      nasCfg={nasCfg}
      fotoSid={fotoSid}
      presets={cameraPresets}
      pendingMutations={activeSourcePending}
      mapAssetUri={mapAssetUri}
      onRequestThumbs={handleGlobalOneStarThumbs}
      onRequestPreview={handleGlobalOneStarPreviews}
      onFotoSidRefreshed={(sid) => setFotoSid(sid)}
      onOtpRequired={(msg) => enterNasOtpStep(msg)}
      onOpenNasLogin={openNasModal}
      onOpenPendingReview={() => {
        setGlobalOneStarOpen(false);
        setReviewSourceMode('pending');
        setReviewTab('all');
        setReviewReturnView('home');
        setViewMode('review');
      }}
      onAssetsDeleted={handleGlobalOneStarDeleted}
      onAssetRatingUpdated={handleGlobalOneStarRatingUpdated}
      onSummaryUpdate={handleGlobalOneStarSummaryUpdate}
      onClose={() => setGlobalOneStarOpen(false)}
    />
  );

  const cleanupModalElement = (
    <NasOneStarCleanupModal
      visible={cleanupModalOpen}
      candidates={cleanupCandidates}
      starOnlyGuard={isStarOnlyGuardActive}
      busy={cleanupBusy}
      lastResult={lastCleanupResult}
      currentFotoUserId={currentFotoUserId}
      mapAssetUri={mapAssetUri}
      onExecuteCleanup={handleExecuteNasCleanup}
      onRescueThreeStar={(asset) => {
        if (Platform.OS !== 'web') {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        }
        if (isCrossUserPersonalAsset(asset, currentFotoUserId)) {
          dispatchDeck({ type: 'UNMARK_ASSET', assetId: asset.id, isNasCloudRated: false });
          setCleanupCandidates((prev) => prev.filter((it) => it.id !== asset.id));
          setPostCommitOneStarAssets((prev) => prev.filter((it) => it.id !== asset.id));
          setCommitNotice(`已将「${asset.groupStem || asset.filename}」移出待删清单`);
          return;
        }
        handleRetagAsset(
          {
            assetId: asset.id,
            asset,
            decision: 'trash',
            starRating: 1,
            isPendingSync: false,
            isCloudSynced: true,
            updatedAt: Date.now(),
          },
          { kind: 'nas_star', starRating: 3 },
        );
        setCleanupCandidates((prev) => prev.filter((it) => it.id !== asset.id));
        setCommitNotice(`已将「${asset.groupStem || asset.filename}」救回为 3★ 入库并移出待清理池`);
      }}
      onPreviewAsset={(asset) => {
        const auditOverrideEntries: AnnotatedReviewEntry[] = cleanupCandidates.map((cand) => ({
          assetId: cand.id,
          asset: cand,
          decision: 'trash',
          starRating: cand.rating ?? 1,
          isPendingSync: false,
          isCloudSynced: true,
          updatedAt: cand.createdAt,
        }));
        setCleanupModalOpen(false);
        if (auditModalTimerRef.current) clearTimeout(auditModalTimerRef.current);
        auditModalTimerRef.current = setTimeout(() => {
          auditModalTimerRef.current = null;
          setAuditStageState({
            open: true,
            initialAssetId: asset.id,
            overrideEntries: auditOverrideEntries,
            overrideFilterLabel: '1★ 待清理核对',
            returnToCleanupModal: true,
          });
        }, 150);
      }}
      onClose={() => {
        if (!cleanupBusy) {
          setCleanupModalOpen(false);
        }
      }}
    />
  );

  const handleTogglePinnedExifHud = useCallback(() => {
    const next = !pinnedExifHudRef.current;
    pinnedExifHudRef.current = next;
    setPinnedExifHud(next);
    const nextCfg = patchDeckDisplayConfig(deckDisplayRef.current, { showExifHud: next });
    deckDisplayRef.current = nextCfg;
    setDeckDisplay(nextCfg);
    void setGlobalPinnedExifHud(next).catch(() => {});
  }, []);

  const handlePatchDeckDisplay = useCallback((patch: Partial<DeckDisplayConfig>) => {
    const next = patchDeckDisplayConfig(deckDisplayRef.current, patch);
    deckDisplayRef.current = next;
    setDeckDisplay(next);
    if (patch.showExifHud !== undefined && next.showExifHud !== pinnedExifHudRef.current) {
      pinnedExifHudRef.current = next.showExifHud;
      setPinnedExifHud(next.showExifHud);
    }
    if (patch.localAlbumDockDefaultOpen !== undefined) {
      setAlbumDockOpen(next.localAlbumDockDefaultOpen);
    }
    void saveDeckDisplayConfig(next).catch(() => {});
  }, []);

  const handleSelectDeckPreset = useCallback((presetId: Exclude<DeckLayoutPresetId, 'custom'>) => {
    const next = applyDeckLayoutPreset(presetId, deckDisplayRef.current);
    deckDisplayRef.current = next;
    setDeckDisplay(next);
    if (next.showExifHud !== pinnedExifHudRef.current) {
      pinnedExifHudRef.current = next.showExifHud;
      setPinnedExifHud(next.showExifHud);
    }
    setAlbumDockOpen(next.localAlbumDockDefaultOpen);
    void saveDeckDisplayConfig(next).catch(() => {});
  }, []);

  const debugHandlersRef = useRef({
    insets,
    viewMode,
    source,
    currentDeckAsset,
    currentDeckIndex: deckState.currentIndex,
    floatingViewport,
    stageLayout,
    screenWidth,
    screenHeight,
    rebuildDeckForSource,
    dispatchDeck,
    handleSelectDeckPreset,
    handlePatchDeckDisplay,
    handleEnterFaceInspect,
    handleExitFaceInspect,
    clearManualZoomAnchor,
  });
  debugHandlersRef.current = {
    insets,
    viewMode,
    source,
    currentDeckAsset,
    currentDeckIndex: deckState.currentIndex,
    floatingViewport,
    stageLayout,
    screenWidth,
    screenHeight,
    rebuildDeckForSource,
    dispatchDeck,
    handleSelectDeckPreset,
    handlePatchDeckDisplay,
    handleEnterFaceInspect,
    handleExitFaceInspect,
    clearManualZoomAnchor,
  };

  useEffect(() => {
    return appDebugRegistry.registerActions([
      {
        name: 'photo_cull.enter_demo',
        label: '进入演示沙盒',
        description: '切换到离线演示沙盒并跳转到指定样片索引',
        group: 'page',
        run: (args) => {
          const ctx = debugHandlersRef.current;
          const demoAssets = loadDemoAssets();
          const rawIdx =
            typeof args?.assetIndex === 'number' && Number.isFinite(args.assetIndex)
              ? Math.floor(args.assetIndex)
              : 0;
          const clampedIdx = Math.max(0, Math.min(rawIdx, Math.max(0, demoAssets.length - 1)));
          const targetAsset = demoAssets[clampedIdx];

          requestEpochRef.current += 1;
          setErrorMsg(null);
          setMissingPresetInfo(null);
          setResumedBannerText(null);
          setHudVisible(true);
          setReviewTab('all');
          setSelectedReviewIds({});
          setMultiSelectMode(false);

          const alreadyDemoDeck =
            sourceRef.current === 'demo' &&
            ownedDeckRef.current.scopeKey.startsWith('demo:') &&
            targetAsset &&
            ownedDeckRef.current.deck.assets.some((a) => a.id === targetAsset.id);

          if (!alreadyDemoDeck) {
            sourceRef.current = 'demo';
            setSource('demo');
            setScope('all');
            setActiveMonthKey(null);
            windowStartOffsetRef.current = 0;
            setWindowStartOffset(0);
            setAllAssets(demoAssets);
            setNextPageOffset(demoAssets.length);
            setHasMoreAssets(false);
            setServerTotalItemCount(null);
            const filtered = ctx.rebuildDeckForSource(
              'demo',
              'demo',
              demoAssets,
              'all',
              sortOrderRef.current,
              null,
              nasRatingFilterRef.current,
            );
            if (targetAsset && filtered.some((a) => a.id === targetAsset.id)) {
              ctx.dispatchDeck({ type: 'JUMP_TO_ASSET', assetId: targetAsset.id });
            } else {
              ctx.dispatchDeck({
                type: 'JUMP_TO_INDEX',
                index: Math.min(clampedIdx, Math.max(0, filtered.length - 1)),
              });
            }
          } else if (targetAsset) {
            ctx.dispatchDeck({ type: 'JUMP_TO_ASSET', assetId: targetAsset.id });
          }

          setViewMode('deck');
          return {
            source: 'demo',
            viewMode: 'deck',
            assetIndex: clampedIdx,
            assetId: targetAsset?.id ?? null,
          };
        },
      },
      {
        name: 'photo_cull.set_display',
        label: '切换审片台显示配置',
        description: '切换预设或覆盖 DeckDisplayConfig 字段',
        group: 'page',
        run: (args) => {
          const ctx = debugHandlersRef.current;
          const rawArgs = (args ?? {}) as Partial<DeckDisplayConfig> & {
            presetId?: 'balanced' | 'immersive' | 'professional';
          };
          const { presetId, ...patch } = rawArgs;
          const validPreset =
            presetId === 'balanced' || presetId === 'immersive' || presetId === 'professional'
              ? presetId
              : undefined;
          const hasOverrides = Object.keys(patch).length > 0;
          if (validPreset && !hasOverrides) {
            ctx.handleSelectDeckPreset(validPreset);
          } else {
            if (validPreset) {
              ctx.handleSelectDeckPreset(validPreset);
            }
            if (hasOverrides) {
              ctx.handlePatchDeckDisplay(patch);
            }
          }
          return { config: deckDisplayRef.current };
        },
      },
      {
        name: 'photo_cull.set_inspect',
        label: '控制放大与验脸巡检',
        description: '支持 reset / face / zoom 三种模式',
        group: 'page',
        run: (args) => {
          const ctx = debugHandlersRef.current;
          const mode = args?.mode;
          if (mode === 'reset') {
            ctx.handleExitFaceInspect();
            ctx.clearManualZoomAnchor();
            topCardRef.current?.resetZoom?.();
            return { mode: 'reset' };
          }
          if (mode === 'face') {
            const rawFaceIdx =
              typeof args?.faceIndex === 'number' && Number.isFinite(args.faceIndex)
                ? Math.floor(args.faceIndex)
                : 0;
            ctx.handleEnterFaceInspect(rawFaceIdx);
            return { mode: 'face', faceIndex: rawFaceIdx };
          }
          if (mode === 'zoom') {
            ctx.handleExitFaceInspect();
            const scale =
              typeof args?.scale === 'number' && Number.isFinite(args.scale) ? args.scale : 2.5;
            const focusX =
              typeof args?.focusX === 'number' && Number.isFinite(args.focusX) ? args.focusX : 0.5;
            const focusY =
              typeof args?.focusY === 'number' && Number.isFinite(args.focusY) ? args.focusY : 0.5;
            const snap = topCardRef.current?.getViewportSnapshot?.();
            const isDocked = deckDisplayRef.current.hudChromeMode === 'docked';
            const viewportW =
              snap && snap.viewportW > 0
                ? snap.viewportW
                : isDocked
                  ? ctx.stageLayout.width
                  : ctx.floatingViewport.width > 0
                    ? ctx.floatingViewport.width
                    : ctx.screenWidth;
            const viewportH =
              snap && snap.viewportH > 0
                ? snap.viewportH
                : isDocked
                  ? ctx.stageLayout.height
                  : ctx.floatingViewport.height > 0
                    ? ctx.floatingViewport.height
                    : ctx.screenHeight;
            const imageW =
              snap && snap.imageW > 0 ? snap.imageW : ctx.currentDeckAsset?.width ?? 0;
            const imageH =
              snap && snap.imageH > 0 ? snap.imageH : ctx.currentDeckAsset?.height ?? 0;
            const fitMode = latestLayoutProbeRef.current.effectiveFit;
            const t = computeFocusPointTransform({
              targetZoomScale: scale,
              focusX,
              focusY,
              viewportW,
              viewportH,
              imageW,
              imageH,
              fitMode,
            });
            topCardRef.current?.setViewportTransform?.(t.scale, t.panX, t.panY, false);
            return { mode: 'zoom', transform: t, fitMode };
          }
          throw new Error(`Unsupported photo_cull.set_inspect mode: ${String(mode)}`);
        },
      },
      {
        name: 'photo_cull.get_layout_probe',
        label: '获取布局与小地图探针',
        description: '返回当前审片台真实视口、安全区、小地图放置与状态栏碰撞检测快照',
        group: 'page',
        run: () => {
          const ctx = debugHandlersRef.current;
          const probe = latestLayoutProbeRef.current;
          const topOverlayMinY = topOverlayMinYRef.current;
          return {
            viewportW: probe.viewportW,
            viewportH: probe.viewportH,
            insets: {
              top: ctx.insets.top,
              bottom: ctx.insets.bottom,
              left: ctx.insets.left,
              right: ctx.insets.right,
            },
            viewMode: ctx.viewMode,
            source: ctx.source,
            currentIndex: ctx.currentDeckIndex,
            assetId: ctx.currentDeckAsset?.id ?? null,
            hudChromeMode: deckDisplayRef.current.hudChromeMode,
            dockPlacement: probe.dockPlacement,
            filmstripMode: probe.filmstripMode,
            effectiveFit: probe.effectiveFit,
            showZoomMinimap: deckDisplayRef.current.showZoomMinimap,
            minimapVisible: Boolean(
              deckDisplayRef.current.showZoomMinimap && probe.minimapPlacement?.visible,
            ),
            minimapCorner: probe.minimapPlacement?.visible ? probe.minimapPlacement.corner : null,
            minimapFrame: probe.minimapPlacement?.visible ? probe.minimapPlacement.frame : null,
            viewportSnapshot: topCardRef.current?.getViewportSnapshot?.() ?? null,
            topOverlayMinY,
            statusBarCollision: topOverlayMinY !== null && topOverlayMinY < ctx.insets.top,
          };
        },
      },
    ]);
  }, []);

  const handleOpenGestureGuideFromSheet = useCallback(() => {
    const openGuide = () => {
      setGuideModalState({
        open: true,
        tab: resolveInitialGuideTab(
          faceInspectState.active,
          Boolean(manualZoomAnchor && manualZoomAnchor.scale > 1.05),
        ),
        autoTriggered: false,
      });
    };
    setDisplaySheetOpen(false);
    if (guideModalTimerRef.current) {
      clearTimeout(guideModalTimerRef.current);
      guideModalTimerRef.current = null;
    }
    if (Platform.OS === 'ios') {
      guideModalTimerRef.current = setTimeout(() => {
        guideModalTimerRef.current = null;
        openGuide();
      }, 160);
    } else {
      openGuide();
    }
  }, [faceInspectState.active, manualZoomAnchor]);

  const handleOpenPhotoInfoFromDeck = useCallback((asset: CullAsset) => {
    if (infoResumeTimerRef.current) {
      clearTimeout(infoResumeTimerRef.current);
      infoResumeTimerRef.current = null;
    }
    resumePreviewAfterInfoRef.current = null;
    setPhotoInfoTargetAsset(asset);
    const cached = metadataCacheRef.current.get(asset.id);
    setActivePhotoMetadata(cached ?? buildInstantAssetMetadata(asset));
    setPhotoInfoLoading(!cached);
    setPhotoInfoModalOpen(true);
  }, []);

  const handleOpenPhotoInfoFromPreview = useCallback(
    (asset: CullAsset) => {
      if (infoResumeTimerRef.current) {
        clearTimeout(infoResumeTimerRef.current);
        infoResumeTimerRef.current = null;
      }
      resumePreviewAfterInfoRef.current = previewState;
      setPhotoInfoTargetAsset(asset);
      const cached = metadataCacheRef.current.get(asset.id);
      setActivePhotoMetadata(cached ?? buildInstantAssetMetadata(asset));
      setPhotoInfoLoading(!cached);
      setPreviewState(null);
      if (Platform.OS === 'ios') {
        infoResumeTimerRef.current = setTimeout(() => {
          infoResumeTimerRef.current = null;
          setPhotoInfoModalOpen(true);
        }, 80);
      } else {
        setPhotoInfoModalOpen(true);
      }
    },
    [previewState],
  );

  const handleClosePhotoInfo = useCallback(() => {
    if (infoResumeTimerRef.current) {
      clearTimeout(infoResumeTimerRef.current);
      infoResumeTimerRef.current = null;
    }
    setPhotoInfoModalOpen(false);
    const resumePreview = resumePreviewAfterInfoRef.current;
    resumePreviewAfterInfoRef.current = null;
    if (resumePreview) {
      if (Platform.OS === 'ios') {
        infoResumeTimerRef.current = setTimeout(() => {
          infoResumeTimerRef.current = null;
          setPreviewState(resumePreview);
        }, 80);
      } else {
        setPreviewState(resumePreview);
      }
    }
  }, []);

  const activeInfoTarget = useMemo<CullAsset | null>(() => {
    if (photoInfoModalOpen && photoInfoTargetAsset) {
      return photoInfoTargetAsset;
    }
    if (viewMode === 'deck' && pinnedExifHud && currentDeckAsset) {
      return currentDeckAsset;
    }
    return null;
  }, [currentDeckAsset, photoInfoModalOpen, photoInfoTargetAsset, pinnedExifHud, viewMode]);

  useEffect(() => {
    if (!activeInfoTarget) {
      setPhotoInfoLoading(false);
      return;
    }

    const target = activeInfoTarget;
    const reqSeq = ++photoInfoRequestSeqRef.current;
    const cached = metadataCacheRef.current.get(target.id);
    if (cached) {
      setActivePhotoMetadata(cached);
      setPhotoInfoLoading(false);
    } else {
      setActivePhotoMetadata(buildInstantAssetMetadata(target));
      setPhotoInfoLoading(true);
      void fetchAssetRichMetadata({
        asset: target,
        nasCfg,
        fotoSid,
        nasSpace,
        albumPassphrase:
          nasBrowseMode === 'album' ? nasSelectedAlbum?.passphrase : undefined,
      })
        .then((rich) => {
          metadataCacheRef.current.set(target.id, rich);
          if (reqSeq === photoInfoRequestSeqRef.current) {
            setActivePhotoMetadata(rich);
            setPhotoInfoLoading(false);
          }
        })
        .catch(() => {
          if (reqSeq === photoInfoRequestSeqRef.current) {
            setPhotoInfoLoading(false);
          }
        });
    }

    if (
      viewMode === 'deck' &&
      nextDeckAsset &&
      nextDeckAsset.id !== target.id &&
      !metadataCacheRef.current.has(nextDeckAsset.id)
    ) {
      const warmTarget = nextDeckAsset;
      void fetchAssetRichMetadata({
        asset: warmTarget,
        nasCfg,
        fotoSid,
        nasSpace,
        albumPassphrase:
          nasBrowseMode === 'album' ? nasSelectedAlbum?.passphrase : undefined,
      })
        .then((rich) => {
          metadataCacheRef.current.set(warmTarget.id, rich);
        })
        .catch(() => {});
    }
  }, [
    activeInfoTarget,
    fotoSid,
    nasBrowseMode,
    nasCfg,
    nasSelectedAlbum?.passphrase,
    nasSpace,
    nextDeckAsset,
    viewMode,
  ]);

  const photoInfoOverlayElement = (
    <>
      <PhotoInfoOverlay
        visible={photoInfoModalOpen}
        asset={photoInfoTargetAsset ? mapAssetUri(photoInfoTargetAsset) : null}
        metadata={activePhotoMetadata}
        loading={photoInfoLoading}
        hudPinned={pinnedExifHud}
        onToggleHudPin={handleTogglePinnedExifHud}
        timeAnchor={activeTimeAnchor}
        timeAnchorOverYearMode={timeAnchorConfig.overYearMode}
        onAddTimeAnchorFromPhoto={(timestampMs, tzOffset) => {
          handleClosePhotoInfo();
          openTimeAnchorModalDeferred({
            editing: null,
            initialTimestampMs: timestampMs,
            initialTzOffset: tzOffset ?? null,
          });
        }}
        onEditTimeAnchor={(anchor) => {
          handleClosePhotoInfo();
          openTimeAnchorModalDeferred({ editing: anchor });
        }}
        onClose={handleClosePhotoInfo}
      />
      <TimeAnchorModal
        visible={timeAnchorModalState.open}
        editingAnchor={timeAnchorModalState.editing}
        initialTimestampMs={timeAnchorModalState.initialTimestampMs}
        initialTzOffset={timeAnchorModalState.initialTzOffset}
        overYearMode={timeAnchorConfig.overYearMode}
        onSave={handleSaveTimeAnchorInDeck}
        onDelete={handleDeleteTimeAnchorInDeck}
        onClose={handleCloseTimeAnchorModal}
      />
    </>
  );
  const trashBytes = useMemo(
    () =>
      isNasMode
        ? 0
        : pendingItems
            .filter((m) => m.decision === 'trash')
            .reduce((a, m) => a + m.asset.fileSize, 0),
    [isNasMode, pendingItems],
  );
  const nasPrimaryDeckCount = useMemo(
    () =>
      source === 'synology'
        ? filterNasAssetsByRating(allAssets, nasRatingFilter, activeSourcePending, {
            sortOrder,
            monthKey: null,
            scope: 'nas_folder',
          }).length
        : 0,
    [activeSourcePending, allAssets, nasRatingFilter, sortOrder, source],
  );
  const scopeCounts = useMemo(
    () => computeScopeCounts(allAssets, reviewedIds),
    [allAssets, reviewedIds],
  );
  const monthSlices = useMemo(
    () => computeMonthSlices(allAssets, reviewedIds),
    [allAssets, reviewedIds],
  );
  const allAnnotatedEntries = useMemo(() => {
    const mergedAssetsById = new Map<string, CullAsset>();
    if (isNasMode && reviewNasAnnotated.scopeKey === reviewBaseScopeKey) {
      for (const a of reviewNasAnnotated.assets) mergedAssetsById.set(a.id, a);
    }
    for (const a of allAssets) mergedAssetsById.set(a.id, a);
    const mergedAssets = [...mergedAssetsById.values()];
    const persistedServerPending = isNasMode
      ? synoPendingByServer[activeNasServerKey] ?? {}
      : {};
    const effectivePending: Record<string, PendingMutation> = {};
    for (const [id, mut] of Object.entries(deckState.pendingMutations)) {
      const persisted = persistedServerPending[id];
      effectivePending[id] =
        persisted &&
        !(mut.scopeKey || mut.folderId !== undefined || mut.albumId !== undefined)
          ? {
              ...mut,
              space: mut.space ?? persisted.space,
              scopeKey: persisted.scopeKey,
              folderId: mut.folderId ?? persisted.folderId,
              albumId: mut.albumId ?? persisted.albumId,
            }
          : mut;
    }
    return buildAllAnnotatedEntries({
      source,
      loadedAssets: mergedAssets,
      reviewedIds,
      pendingMutations: effectivePending,
      scopePendingFilter: isNasMode
        ? (pending) =>
            matchesPendingScopeFilter(pending, {
              space: effectiveNasScopeSpace,
              browseMode: effectiveNasScopeBrowseMode,
              folderId: effectiveNasScopeFolderId,
              albumId: effectiveNasScopeAlbum?.id,
              scopeKey: reviewBaseScopeKey,
            })
        : undefined,
    });
  }, [
    activeNasServerKey,
    allAssets,
    deckState.pendingMutations,
    effectiveNasScopeAlbum?.id,
    effectiveNasScopeBrowseMode,
    effectiveNasScopeFolderId,
    effectiveNasScopeSpace,
    isNasMode,
    reviewBaseScopeKey,
    reviewNasAnnotated.assets,
    reviewNasAnnotated.scopeKey,
    reviewedIds,
    source,
    synoPendingByServer,
  ]);
  const annotatedTabCounts = useMemo(() => {
    const base = computeAnnotatedTabCounts(allAnnotatedEntries);
    if (!isNasMode || !activeNasStarCounts) return base;
    return {
      ...base,
      all: Math.max(base.all, activeNasStarCounts.totalRated),
      star: Math.max(base.star, activeNasStarCounts.totalRated),
      star_1: Math.max(base.star_1, activeNasStarCounts.star1),
      star_2: Math.max(base.star_2, activeNasStarCounts.star2),
      star_3: Math.max(base.star_3, activeNasStarCounts.star3),
      star_4: Math.max(base.star_4, activeNasStarCounts.star4),
      star_5: Math.max(base.star_5, activeNasStarCounts.star5),
    };
  }, [activeNasStarCounts, allAnnotatedEntries, isNasMode]);
  const filteredAnnotatedEntries = useMemo(
    () =>
      allAnnotatedEntries.filter((entry) =>
        matchesAnnotatedReviewFilter(entry, reviewTab),
      ),
    [allAnnotatedEntries, reviewTab],
  );
  const reviewTabCounts = useMemo(
    () =>
      reviewSourceMode === 'annotated'
        ? annotatedTabCounts
        : computePendingTabCounts(pendingItems),
    [annotatedTabCounts, pendingItems, reviewSourceMode],
  );
  const filteredReviewItems = useMemo(
    () => filterPendingByTab(pendingItems, reviewTab),
    [pendingItems, reviewTab],
  );
  const activeReviewDisplayEntries = useMemo<AnnotatedReviewEntry[]>(() => {
    if (reviewSourceMode === 'annotated') {
      return filteredAnnotatedEntries;
    }
    return filteredReviewItems.map((item) => ({
      assetId: item.assetId,
      asset: item.asset,
      decision: item.decision,
      starRating: item.starRating,
      targetAlbumName: item.targetAlbumName,
      isPendingSync: true,
      isCloudSynced: false,
      updatedAt: item.createdAt,
    }));
  }, [filteredAnnotatedEntries, filteredReviewItems, reviewSourceMode]);
  const activeCapsules = source === 'synology' ? NAS_STAR_CAPSULES : localCapsules;
  const undoCount = deckState.history.length;
  const lastHistoryEntry = undoCount > 0 ? deckState.history[undoCount - 1] : null;
  const lastActionSummary = useMemo(
    () => (lastHistoryEntry ? formatLastActionLabel(lastHistoryEntry) : ''),
    [lastHistoryEntry],
  );
  const compactUndoAction = useMemo(
    () => (lastHistoryEntry ? formatCompactUndoAction(lastHistoryEntry) : ''),
    [lastHistoryEntry],
  );
  const topUndoBatchSize = useMemo(
    () => countTopUndoBatchSize(deckState.history),
    [deckState.history],
  );
  const deckCompletionModel = useMemo(
    () =>
      buildDeckCompletionSummaryModel({
        source,
        deckAssets: deckState.assets,
        loadedAssets: allAssets,
        pendingMutations: deckState.pendingMutations,
        reviewedIds: deckState.reviewedIds,
        sessionSkippedIds: deckState.sessionSkippedIds,
        trashBytes,
        hasMoreAssets,
        starOnlyGuard: isStarOnlyGuardActive,
      }),
    [
      allAssets,
      deckState.assets,
      deckState.pendingMutations,
      deckState.reviewedIds,
      deckState.sessionSkippedIds,
      hasMoreAssets,
      isStarOnlyGuardActive,
      source,
      trashBytes,
    ],
  );
  const handleCompletionCardAction = useCallback(
    (actionId: DeckCompletionActionId) => {
      switch (actionId) {
        case 'review_skipped': {
          const skippedSet = new Set(deckState.sessionSkippedIds);
          const firstIdx = deckState.assets.findIndex((a) =>
            matchesDeckQuickFilter({
              asset: a,
              pending: deckState.pendingMutations[a.id] ?? null,
              reviewedDecision: deckState.reviewedIds[a.id] ?? null,
              isSessionSkipped: skippedSet.has(a.id),
              filterMode: 'unreviewed',
            }),
          );
          setDeckQuickFilter('unreviewed');
          if (firstIdx >= 0) {
            dispatchDeck({ type: 'JUMP_TO_INDEX', index: firstIdx });
          } else {
            dispatchDeck({ type: 'JUMP_TO_INDEX', index: 0 });
          }
          break;
        }
        case 'load_more':
          void handleLoadMoreAssetsRef.current();
          break;
        case 'sync_nas_now':
          void handleCommitBatch({ silentAlertOnSuccess: true });
          break;
        case 'audit_trash_or_one_star':
          setReviewSourceMode(isNasMode ? 'annotated' : 'pending');
          setReviewTab(isNasMode ? 'star_1' : 'trash');
          setReviewReturnView('deck');
          setViewMode('review');
          break;
        case 'open_one_star_cleanup': {
          const targets =
            committedOneStarAssets.length > 0 ? committedOneStarAssets : postCommitOneStarAssets;
          openOneStarCleanup(targets);
          break;
        }
        case 'view_favorites':
          setReviewSourceMode('annotated');
          setReviewTab(isNasMode ? 'star_5' : 'favorite');
          setReviewReturnView('deck');
          setViewMode('review');
          break;
        case 'view_all_annotated':
          setReviewSourceMode(
            isNasMode ? 'annotated' : pendingItems.length > 0 ? 'pending' : 'annotated',
          );
          setReviewTab('all');
          setReviewReturnView('deck');
          setViewMode('review');
          break;
        case 'back_home':
          setViewMode('home');
          break;
      }
    },
    [
      committedOneStarAssets,
      deckState.assets,
      deckState.pendingMutations,
      deckState.reviewedIds,
      deckState.sessionSkippedIds,
      dispatchDeck,
      handleCommitBatch,
      isNasMode,
      openOneStarCleanup,
      pendingItems.length,
      postCommitOneStarAssets,
    ],
  );

  // 底栏动作按钮随拖拽实时高亮缩放（UI 线程）
  const isPhoomUp = gestureMode === 'phoom_up';
  const trashBtnAnim = useAnimatedStyle(() => {
    const progress = isPhoomUp
      ? interpolate(dragY.value, [-88, -16], [1, 0], Extrapolation.CLAMP)
      : interpolate(dragX.value, [-96, -16], [1, 0], Extrapolation.CLAMP);
    return {
      transform: [{ scale: 1 + progress * 0.16 }],
      opacity: 0.9 + progress * 0.1,
    };
  });
  const keepBtnAnim = useAnimatedStyle(() => {
    const progress = isPhoomUp
      ? 0
      : interpolate(dragX.value, [16, 96], [0, 1], Extrapolation.CLAMP);
    return {
      transform: [{ scale: 1 + progress * 0.16 }],
    };
  });
  const favBtnAnim = useAnimatedStyle(() => {
    const progress = isPhoomUp
      ? 0
      : interpolate(dragY.value, [-88, -16], [1, 0], Extrapolation.CLAMP);
    return {
      transform: [{ scale: 1 + progress * 0.16 }],
    };
  });
  const skipBtnAnim = useAnimatedStyle(() => {
    const progress = interpolate(dragY.value, [16, 88], [0, 1], Extrapolation.CLAMP);
    return {
      transform: [{ scale: 1 + progress * 0.16 }],
    };
  });

  const activeScopeTitle = useMemo(() => {
    if (activeMonthKey) {
      const m = monthSlices.find((it) => it.key === activeMonthKey);
      return m ? m.label : activeMonthKey;
    }
    if (source === 'synology') {
      if (activePreset) return `${activePreset.name}`;
      if (nasBrowseMode === 'album' && nasSelectedAlbum) return `相册 · ${nasSelectedAlbum.name}`;
      if (nasBrowseMode === 'folder' && nasSelectedFolder) return `目录 · ${nasSelectedFolder.path}`;
      return `${nasSpace === 'shared' ? '共享空间' : '个人空间'} · 时间线`;
    }
    return SCOPES.find((s) => s.id === scope)?.title ?? '相册整理';
  }, [
    activeMonthKey,
    activePreset,
    monthSlices,
    nasBrowseMode,
    nasSelectedAlbum,
    nasSelectedFolder,
    nasSpace,
    scope,
    source,
  ]);

  // Review 预览上下张切换索引
  const previewReviewIdx = useMemo(() => {
    if (!previewState || previewState.mode !== 'review') return -1;
    return filteredReviewItems.findIndex((it) => it.assetId === previewState.asset.id);
  }, [filteredReviewItems, previewState]);

  const handleToggleSelectReview = (assetId: string) => {
    setSelectedReviewIds((prev) => ({ ...prev, [assetId]: !prev[assetId] }));
  };

  const handleFilmstripSelect = (assetId: string, inDeck: boolean) => {
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    if (inDeck) {
      if (faceInspectState.active) {
        preserveFaceInspectAcrossStepRef.current = true;
      }
      dispatchDeck({ type: 'JUMP_TO_ASSET', assetId });
      return;
    }
    const found = allAssets.find((a) => a.id === assetId);
    if (found) {
      setPreviewState({ mode: 'asset', asset: found });
    }
  };



  const nasSessionScopeLabel = useMemo(() => {
    if (activePreset) return `预设「${activePreset.name}」`;
    const spaceLabel = nasSpace === 'shared' ? '共享空间' : '个人空间';
    if (nasBrowseMode === 'album' && nasSelectedAlbum) return `个人空间 · ${nasSelectedAlbum.name}`;
    if (nasBrowseMode === 'folder' && nasSelectedFolder) return `${spaceLabel} · ${nasSelectedFolder.path}`;
    return `${spaceLabel} · 全库时间线`;
  }, [activePreset, nasBrowseMode, nasSelectedAlbum, nasSelectedFolder, nasSpace]);

  const nasPendingCount = useMemo(
    () =>
      source === 'synology'
        ? Object.values(deckState.pendingMutations).filter((m) => m.asset.source === 'synology')
            .length
        : 0,
    [deckState.pendingMutations, source],
  );

  const flushNasPendingCloudSync = useCallback(
    async (reason: 'debounce' | 'batch' | 'background' | 'exit' | 'manual') => {
      if (autoSyncTimerRef.current) {
        clearTimeout(autoSyncTimerRef.current);
        autoSyncTimerRef.current = null;
      }
      const activeOwned = ownedDeckRef.current;
      if (activeOwned.source !== 'synology') return;
      const startedServerKey = activeOwned.serverKey;
      const currentSid = fotoSidRef.current;
      const currentCfg = nasCfgRef.current;
      if (!currentSid || !currentCfg.host) return;

      const nasPending = Object.values(activeOwned.deck.pendingMutations)
        .filter((m) => m.asset.source === 'synology')
        .sort((a, b) => a.createdAt - b.createdAt);
      if (nasPending.length === 0) {
        setCloudSyncFailedCount(0);
        return;
      }

      if (cloudSyncInFlightRef.current) {
        resyncRequestedRef.current = true;
        return;
      }

      cloudSyncInFlightRef.current = true;
      setCloudSyncBusy(true);
      let syncableCount = nasPending.length;
      try {
        const effectiveUid =
          currentFotoUserIdRef.current ?? (await getCachedCurrentFotoUserId(currentCfg, currentSid));
        const { syncableToFoto } = partitionNasPendingForRatingSync(nasPending, effectiveUid);
        syncableCount = syncableToFoto.length;
        if (syncableToFoto.length === 0) {
          setCloudSyncFailedCount(0);
          return;
        }
        const updatesPayload = syncableToFoto.map((m) => ({
          assetId: m.assetId,
          space: (m.assetId.startsWith('syno:personal:') ? 'personal' : 'shared') as SynologyPhotosSpace,
          itemIds: m.asset.synologyItemIds ?? [],
          rating: m.starRating ?? (m.decision === 'trash' ? 1 : m.decision === 'favorite' ? 5 : 3),
        }));
        const metaById = new Map(
          syncableToFoto.map((m, idx) => [
            m.assetId,
            {
              starRating: updatesPayload[idx].rating,
              mutationCreatedAt: m.createdAt,
              asset: m.asset,
            },
          ] as const),
        );

        const res = await updateNasPhotoRatings(currentCfg, currentSid, updatesPayload, {
          defaultSpace: nasSpaceRef.current,
          onSessionExpiredRelogin: async () => {
            const relogin = await trySilentRelogin(currentCfg, 'Foto');
            if (relogin.ok) {
              setFotoSid(relogin.sid);
              return relogin.sid;
            }
            return null;
          },
        });
        if (res.refreshedSid) {
          setFotoSid(res.refreshedSid);
        }

        if (res.succeededAssetIds.length > 0) {
          const syncedItems: {
            assetId: string;
            starRating: number;
            mutationCreatedAt: number;
          }[] = [];
          const ratingMap = new Map<string, number>();
          const syncedOneStarAssets: CullAsset[] = [];
          const nonOneStarIds = new Set<string>();

          for (const id of res.succeededAssetIds) {
            const info = metaById.get(id);
            if (!info) continue;
            syncedItems.push({
              assetId: id,
              starRating: info.starRating,
              mutationCreatedAt: info.mutationCreatedAt,
            });
            ratingMap.set(id, info.starRating);
            if (info.starRating === 1) {
              if (info.asset.uri) {
                syncedOneStarAssets.push({ ...info.asset, rating: 1 });
              }
            } else {
              nonOneStarIds.add(id);
            }
          }

          if (
            ownedDeckRef.current.source === 'synology' &&
            ownedDeckRef.current.serverKey === startedServerKey
          ) {
            if (ratingMap.size > 0) {
              setAllAssets((prev) =>
                prev.map((a) =>
                  ratingMap.has(a.id) ? { ...a, rating: ratingMap.get(a.id) } : a,
                ),
              );
            }

            if (syncedItems.length > 0) {
              dispatchDeck({ type: 'MARK_MUTATIONS_CLOUD_SYNCED', syncedItems });
              setCloudSyncedSessionCount((c) => c + syncedItems.length);
            }

            if (syncedOneStarAssets.length > 0) {
              setPostCommitStarBatchDone(true);
            }
            if (syncedOneStarAssets.length > 0 || nonOneStarIds.size > 0) {
              setPostCommitOneStarAssets((prev) => {
                const byId = new Map(prev.map((a) => [a.id, a] as const));
                for (const id of nonOneStarIds) byId.delete(id);
                for (const a of syncedOneStarAssets) byId.set(a.id, a);
                return [...byId.values()];
              });
            }
          }

          logActionEvent(
            'cull.nas.auto_sync',
            `NAS 星标后台自动上云 (${reason})：成功 ${res.succeededCount} 张`,
            {
              meta: {
                reason,
                succeededCount: res.succeededCount,
                failedCount: res.failedCount,
              },
            },
          );
        }

        setCloudSyncFailedCount(res.failedCount);
        setNasCommitFailedCount(res.failedCount);
      } catch {
        setCloudSyncFailedCount((prev) => Math.max(prev, syncableCount));
      } finally {
        cloudSyncInFlightRef.current = false;
        setCloudSyncBusy(false);
        if (resyncRequestedRef.current) {
          resyncRequestedRef.current = false;
          const stillPending = Object.keys(ownedDeckRef.current.deck.pendingMutations).length;
          if (stillPending > 0 && (reason === 'manual' || autoSyncNasRatingsRef.current)) {
            setTimeout(() => {
              void flushNasPendingCloudSync('batch');
            }, 250);
          }
        }
      }
    },
    [dispatchDeck],
  );

  // NAS 星标微批自动上云（>=5 组立即触发，1-4 组 1200ms 防抖触发）
  useEffect(() => {
    if (
      source !== 'synology' ||
      !autoSyncNasRatings ||
      !fotoSid ||
      !nasCfg.host ||
      nasPendingCount === 0
    ) {
      if (autoSyncTimerRef.current) {
        clearTimeout(autoSyncTimerRef.current);
        autoSyncTimerRef.current = null;
      }
      return;
    }
    if (nasPendingCount >= 5) {
      if (autoSyncTimerRef.current) {
        clearTimeout(autoSyncTimerRef.current);
        autoSyncTimerRef.current = null;
      }
      void flushNasPendingCloudSync('batch');
      return;
    }
    if (autoSyncTimerRef.current) clearTimeout(autoSyncTimerRef.current);
    autoSyncTimerRef.current = setTimeout(() => {
      autoSyncTimerRef.current = null;
      void flushNasPendingCloudSync('debounce');
    }, 1200);
    return () => {
      if (autoSyncTimerRef.current) {
        clearTimeout(autoSyncTimerRef.current);
        autoSyncTimerRef.current = null;
      }
    };
  }, [autoSyncNasRatings, flushNasPendingCloudSync, fotoSid, nasCfg.host, nasPendingCount, source]);

  // 退后台/锁屏前自动上云未落库星标
  useEffect(() => {
    if (source !== 'synology' || !autoSyncNasRatings) return;
    const sub = AppState.addEventListener('change', (nextState) => {
      if (
        nextState !== 'active' &&
        Object.keys(ownedDeckRef.current.deck.pendingMutations).length > 0
      ) {
        void flushNasPendingCloudSync('background');
      }
    });
    return () => sub.remove();
  }, [autoSyncNasRatings, flushNasPendingCloudSync, source]);

  const prevViewModeRef = useRef<'home' | 'deck' | 'review'>(viewMode);
  useEffect(() => {
    if (viewMode !== 'review') return;
    const revDiag = analyzeReviewListDuplicates(activeReviewDisplayEntries, {
      source,
      sourceMode: reviewSourceMode,
      tab: reviewTab,
    });
    logActionEvent(
      'cull.review.dup_diag',
      revDiag.hasAnomalies
        ? `复查列表重复诊断 (${reviewSourceMode}/${reviewTab})：精确重复组 ${revDiag.meta.exactDupGroups} / 重叠 ID 组 ${revDiag.meta.overlapItemIdGroups}`
        : `复查列表重复诊断 (${reviewSourceMode}/${reviewTab})：未见重复（${activeReviewDisplayEntries.length}）`,
      {
        level: revDiag.hasAnomalies ? 'warn' : 'info',
        meta: revDiag.meta,
      },
    );
  }, [activeReviewDisplayEntries, reviewSourceMode, reviewTab, source, viewMode]);
  useEffect(() => {
    const prev = prevViewModeRef.current;
    if (prev !== viewMode) {
      logActionEvent('cull.view.switch', `相册整理视图切换：${prev} -> ${viewMode}`, {
        meta: {
          from: prev,
          to: viewMode,
          source,
          ...(prev === 'deck'
            ? {
                historySteps: deckState.history.length,
                pendingCount: Object.keys(deckState.pendingMutations).length,
              }
            : {}),
        },
      });
      if (
        prev === 'deck' &&
        source === 'synology' &&
        autoSyncNasRatings &&
        Object.keys(ownedDeckRef.current.deck.pendingMutations).length > 0
      ) {
        void flushNasPendingCloudSync('exit');
      }
      if (prev === 'deck' && viewMode === 'home' && source === 'synology') {
        triggerCloudPushNow();
      }
      if (viewMode === 'deck' && source === 'synology') {
        void triggerCloudPull({ applyAutoJump: true });
      }
      prevViewModeRef.current = viewMode;
      if (viewMode === 'home') {
        refreshQuickCacheUsage();
      }
    }
  }, [
    autoSyncNasRatings,
    deckState.history.length,
    deckState.pendingMutations,
    flushNasPendingCloudSync,
    refreshQuickCacheUsage,
    source,
    triggerCloudPull,
    triggerCloudPushNow,
    viewMode,
  ]);

  const handleCopyInlineDiagnostics = useCallback(() => {
    void copyDiagnosticReportToClipboard()
      .then(({ entryCount }) => {
        setCommitNotice(`已复制运行诊断报告（共 ${entryCount} 条脱敏事件）`);
      })
      .catch(() => {});
  }, []);

  const handleExportInlineDiagnostics = useCallback(() => {
    void exportDiagnosticLogFile().catch(() => {});
  }, []);

  const nasFourStarCapsule = useMemo(
    () => NAS_STAR_CAPSULES.find((c) => c.starRating === 4) ?? NAS_STAR_CAPSULES[2],
    [],
  );

  // 实时断点书签持久化（仅在进入滑卡台且产生游标/跳过进度时节流写入；全部滑完则移除该范围书签）
  useEffect(() => {
    if (!storageHydrated || viewMode !== 'deck') return;
    const assets = ownedDeck.deck.assets;
    if (assets.length === 0) return;

    const currentIdx = ownedDeck.deck.currentIndex;
    const skips = ownedDeck.deck.sessionSkippedIds;
    const scopeKey = ownedDeck.scopeKey;

    if (currentIdx >= assets.length && !hasMoreAssets && windowStartOffset === 0 && skips.length === 0) {
      if (scopeKey in resumeBookmarksRef.current) {
        const nextMap = removeResumeBookmark(resumeBookmarksRef.current, scopeKey);
        resumeBookmarksRef.current = nextMap;
        setResumeBookmarks(nextMap);
        if (bookmarkSaveTimerRef.current) clearTimeout(bookmarkSaveTimerRef.current);
        bookmarkSaveTimerRef.current = setTimeout(() => {
          void saveResumeBookmarksV1(AsyncStorage, nextMap).catch(() => {});
        }, 250);
      }
      return;
    }

    if (currentIdx === 0 && windowStartOffset === 0 && skips.length === 0) {
      return;
    }

    const clampedIdx = Math.min(currentIdx, assets.length - 1);
    const anchor = assets[clampedIdx];
    if (!anchor) return;

    const computedKnownTotalCount =
      ownedDeck.source === 'synology' &&
      (activePreset ? 'folder' : nasBrowseMode) === 'album' &&
      nasSelectedAlbum?.itemCount
        ? nasSelectedAlbum.itemCount
        : !hasMoreAssets
          ? windowStartOffset + Math.max(assets.length, nextPageOffset - windowStartOffset)
          : resumeBookmarksRef.current[scopeKey]?.knownTotalCount;

    const nextBookmark: CullResumeBookmark = {
      scopeKey,
      title: activeScopeTitle,
      source: ownedDeck.source,
      anchorAssetId: anchor.id,
      anchorCreatedAt: anchor.createdAt,
      currentIndex: clampedIdx,
      totalAtSave: assets.length,
      loadedOffset: nextPageOffset,
      windowStartOffset,
      rawAnchorOffset: windowStartOffset + clampedIdx,
      ...(typeof computedKnownTotalCount === 'number' && computedKnownTotalCount > 0
        ? { knownTotalCount: computedKnownTotalCount }
        : {}),
      sessionSkippedIds: skips,
      updatedAt: Date.now(),
    };
    const nextMap = upsertResumeBookmark(resumeBookmarksRef.current, nextBookmark);
    resumeBookmarksRef.current = nextMap;
    setResumeBookmarks(nextMap);

    if (bookmarkSaveTimerRef.current) clearTimeout(bookmarkSaveTimerRef.current);
    bookmarkSaveTimerRef.current = setTimeout(() => {
      void saveResumeBookmarksV1(AsyncStorage, nextMap).catch(() => {});
    }, 250);
    if (ownedDeck.source === 'synology') {
      triggerCloudPushDebounced(6_000);
    }
  }, [
    activePreset,
    activeScopeTitle,
    hasMoreAssets,
    nasBrowseMode,
    nasSelectedAlbum?.itemCount,
    nextPageOffset,
    ownedDeck,
    storageHydrated,
    triggerCloudPushDebounced,
    viewMode,
    windowStartOffset,
  ]);

  const recordRecentNasScope = useCallback(
    (entry: Omit<RecentNasScopeEntry, 'updatedAt'>) => {
      const nextList = upsertRecentNasScope(recentNasScopesRef.current, entry);
      recentNasScopesRef.current = nextList;
      setRecentNasScopes(nextList);
      void saveRecentNasScopesV1(AsyncStorage, nextList).catch(() => {});
    },
    [],
  );

  const handleSelectRecentNasScope = useCallback(
    (entry: RecentNasScopeEntry) => {
      if (Platform.OS !== 'web') {
        void Haptics.selectionAsync();
      }
      if (!fotoSid || !nasCfg.host) {
        openNasModal();
        return;
      }
      setActivePresetId(null);
      setMissingPresetInfo(null);
      setNasSpace(entry.space);
      if (entry.browseMode === 'album' && entry.album) {
        setNasBrowseMode('album');
        setNasSelectedAlbum(entry.album);
        setNasSelectedFolder(null);
        recordRecentNasScope({
          key: entry.key,
          label: entry.label,
          space: 'personal',
          browseMode: 'album',
          album: entry.album,
        });
        markLocalNasSessionChanged({
          nasSpace: 'personal',
          nasBrowseMode: 'album',
          nasAlbum: entry.album,
          nasFolder: null,
          activePresetId: null,
        });
        void refreshSource('synology', {
          space: 'personal',
          browseMode: 'album',
          album: entry.album,
          folderId: undefined,
          folderPath: '',
          presetForError: null,
          resetPoolBeforeFetch: true,
          resetScopeToRoot: true,
        });
      } else if (entry.browseMode === 'folder' && entry.folder) {
        setNasBrowseMode('folder');
        setNasSelectedFolder(entry.folder);
        setNasSelectedAlbum(null);
        recordRecentNasScope({
          key: entry.key,
          label: entry.label,
          space: entry.space,
          browseMode: 'folder',
          folder: entry.folder,
        });
        markLocalNasSessionChanged({
          nasSpace: entry.space,
          nasBrowseMode: 'folder',
          nasFolder: entry.folder,
          nasAlbum: null,
          activePresetId: null,
        });
        void refreshSource('synology', {
          space: entry.space,
          browseMode: 'folder',
          folderId: entry.folder.id,
          folderPath: entry.folder.path,
          album: null,
          presetForError: null,
          resetPoolBeforeFetch: true,
          resetScopeToRoot: true,
        });
      }
    },
    [fotoSid, markLocalNasSessionChanged, nasCfg.host, openNasModal, recordRecentNasScope, refreshSource],
  );

  const handleToggleFaceTrackFromPill = useCallback(() => {
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    lockedViewportRef.current = null;
    if (zoomLockMode === 'face_track') {
      setZoomLockMode('off');
      dispatchDeck({ type: 'SET_ZOOM_LOCK', locked: false, scale: 1 });
      logActionEvent('cull.face.track_toggle', '解除追脸锁', {
        meta: { nextMode: 'off', source },
      });
      return;
    }
    const faceTrackAvailable = source === 'demo' || VisionFaceDetector.isSupported();
    if (!faceTrackAvailable) return;
    clearManualZoomAnchor();
    const chosen = currentAssetFaces[faceInspectState.faceIndex] ?? currentAssetFaces[0];
    if (chosen) {
      trackedFaceAnchorRef.current = {
        ...(chosen.eyeCenter ?? chosen.center),
        boxWidth: chosen.box.width,
      };
    }
    setZoomLockMode('face_track');
    dispatchDeck({ type: 'SET_ZOOM_LOCK', locked: true, scale: 2.5 });
    logActionEvent('cull.face.track_toggle', '开启追脸锁', {
      meta: {
        nextMode: 'face_track',
        faceIndex: faceInspectState.faceIndex,
        faceCount: currentAssetFaces.length,
        source,
      },
    });
  }, [clearManualZoomAnchor, currentAssetFaces, dispatchDeck, faceInspectState.faceIndex, source, zoomLockMode]);

  const exitSheetOpenedWithPendingRef = useRef(false);
  const handleRequestExitDeck = useCallback(() => {
    if (Object.keys(deckState.pendingMutations).length > 0) {
      exitSheetOpenedWithPendingRef.current = true;
      setExitSheetOpen(true);
    } else {
      setViewMode('home');
    }
  }, [deckState.pendingMutations]);

  useEffect(() => {
    if (!exitSheetOpen) {
      exitSheetOpenedWithPendingRef.current = false;
      return;
    }
    if (
      isNasMode &&
      !submitting &&
      exitSheetOpenedWithPendingRef.current &&
      pendingItems.length === 0
    ) {
      exitSheetOpenedWithPendingRef.current = false;
      setExitSheetOpen(false);
      setCommitNotice('☁️ 星标草稿已自动同步上云');
      setViewMode('home');
    }
  }, [exitSheetOpen, isNasMode, pendingItems.length, submitting]);

  // Web / 外接键盘主舞台盲审快捷键（覆盖全部弹窗/Q7 浮层门禁，动态适配四向 / Phoom 上滑手势）
  useEffect(() => {
    if (Platform.OS !== 'web' || viewMode !== 'deck') return;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;

    const hasOpenOverlay =
      Boolean(previewState) ||
      photoInfoModalOpen ||
      exitSheetOpen ||
      displaySheetOpen ||
      auditStageState.open ||
      guideModalState.open ||
      nasModalOpen ||
      logoutModalOpen ||
      cleanupModalOpen ||
      globalOneStarOpen ||
      dupCleanupOpen ||
      progressGridOpen ||
      qualityScanSheetOpen ||
      suspectTriageOpen ||
      compareReviewState.open ||
      timeAnchorModalState.open ||
      handoffModalState.open ||
      presetModalState.open ||
      scopeBrowserState.open ||
      resetConfirmOpen;
    if (hasOpenOverlay) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as { tagName?: string; isContentEditable?: boolean } | null;
      const tag = target?.tagName?.toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }

      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        if (gestureMode === 'phoom_up') {
          handleDeckStepRelative(-1);
        } else {
          topCardRef.current?.triggerSwipe('trash');
        }
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        if (gestureMode === 'phoom_up') {
          handleDeckStepRelative(1);
        } else {
          topCardRef.current?.triggerSwipe('keep');
        }
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        topCardRef.current?.triggerSwipe(gestureMode === 'phoom_up' ? 'trash' : 'favorite');
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        topCardRef.current?.triggerSwipe('skip');
      } else if (event.key === '[') {
        event.preventDefault();
        handleDeckStepRelative(-1);
      } else if (event.key === ']') {
        event.preventDefault();
        handleDeckStepRelative(1);
      } else if (event.key === '1') {
        event.preventDefault();
        topCardRef.current?.triggerSwipe('trash');
      } else if (event.key === '3') {
        event.preventDefault();
        if (isNasMode) {
          handleCapsulePress(NAS_STAR_CAPSULES[1]);
        } else {
          topCardRef.current?.triggerSwipe('keep');
        }
      } else if (event.key === '4') {
        event.preventDefault();
        if (isNasMode) {
          handleCapsulePress(NAS_STAR_CAPSULES[2]);
        } else {
          topCardRef.current?.triggerSwipe('favorite');
        }
      } else if (event.key === '5') {
        event.preventDefault();
        if (isNasMode) {
          handleCapsulePress(NAS_STAR_CAPSULES[3]);
        } else {
          topCardRef.current?.triggerSwipe('favorite');
        }
      } else if (event.key === '0') {
        event.preventDefault();
        handleUnmarkCurrent();
      } else if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        if (faceInspectState.active) {
          handleExitFaceInspect();
        } else {
          handleFloatingFacePillMainPress();
        }
      } else if (event.key === 'i' || event.key === 'I') {
        event.preventDefault();
        if (currentDeckAsset) {
          handleOpenPhotoInfoFromDeck(currentDeckAsset);
        }
      } else if (event.key === '?') {
        event.preventDefault();
        setGuideModalState({
          open: true,
          tab: resolveInitialGuideTab(
            faceInspectState.active,
            Boolean(manualZoomAnchor && manualZoomAnchor.scale > 1.05),
          ),
          autoTriggered: false,
        });
      } else if (event.key === 'z' || event.key === 'Z') {
        event.preventDefault();
        handleUndo();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [
    auditStageState.open,
    cleanupModalOpen,
    compareReviewState.open,
    currentDeckAsset,
    displaySheetOpen,
    dupCleanupOpen,
    exitSheetOpen,
    faceInspectState.active,
    gestureMode,
    globalOneStarOpen,
    guideModalState.open,
    handleCapsulePress,
    handleDeckStepRelative,
    handleExitFaceInspect,
    handleFloatingFacePillMainPress,
    handleOpenPhotoInfoFromDeck,
    handleUndo,
    handleUnmarkCurrent,
    handoffModalState.open,
    isNasMode,
    logoutModalOpen,
    manualZoomAnchor,
    nasModalOpen,
    photoInfoModalOpen,
    presetModalState.open,
    previewState,
    progressGridOpen,
    qualityScanSheetOpen,
    resetConfirmOpen,
    scopeBrowserState.open,
    suspectTriageOpen,
    timeAnchorModalState.open,
    viewMode,
  ]);

  const handleSyncAndExitDeck = useCallback(() => {
    void handleCommitBatch({ silentAlertOnSuccess: true }).then((ok) => {
      if (ok) {
        setExitSheetOpen(false);
        setViewMode('home');
      }
    });
  }, [handleCommitBatch]);

  const handleSyncAndContinueDeck = useCallback(() => {
    void handleCommitBatch({ silentAlertOnSuccess: true }).then((ok) => {
      if (ok) {
        setExitSheetOpen(false);
      }
    });
  }, [handleCommitBatch]);

  const handleSaveDraftAndExitDeck = useCallback(() => {
    setExitSheetOpen(false);
    setViewMode('home');
  }, []);

  const handleReviewBack = useCallback(() => {
    if (multiSelectMode) {
      setMultiSelectMode(false);
      setSelectedReviewIds({});
      return;
    }
    if (reviewReturnView === 'deck' && deckState.currentIndex < deckState.assets.length) {
      setViewMode('deck');
    } else {
      setViewMode('home');
    }
  }, [deckState.assets.length, deckState.currentIndex, multiSelectMode, reviewReturnView]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (viewMode === 'deck') {
        if (exitSheetOpen) {
          if (!submitting) setExitSheetOpen(false);
          return true;
        }
        handleRequestExitDeck();
        return true;
      }
      if (viewMode === 'review') {
        handleReviewBack();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [exitSheetOpen, handleRequestExitDeck, handleReviewBack, submitting, viewMode]);

  const activePrimaryScope: CullScopeId = isNasMode ? 'nas_folder' : 'all';
  const activePrimaryScopeKey = useMemo(
    () =>
      getScopeKeyForParams({
        targetSource: source,
        targetServerKey: isNasMode ? activeNasServerKey : source,
        nextScope: activePrimaryScope,
        nextSortOrder: sortOrder,
        nextMonthKey: null,
      }),
    [activeNasServerKey, activePrimaryScope, getScopeKeyForParams, isNasMode, sortOrder, source],
  );
  const activePrimaryPool = useMemo(() => {
    if (isNasMode) {
      return filterNasAssetsByRating(allAssets, nasRatingFilter, activeSourcePending, {
        sortOrder,
        monthKey: null,
        scope: 'nas_folder',
      });
    }
    return filterAssetsByScope(allAssets, 'all', reviewedIds, {
      sortOrder,
      monthKey: null,
    });
  }, [activeSourcePending, allAssets, isNasMode, nasRatingFilter, reviewedIds, sortOrder]);
  const activePrimaryResumeIndex = useMemo(() => {
    if (ownedDeck.scopeKey === activePrimaryScopeKey && ownedDeck.deck.assets.length > 0) {
      return Math.min(ownedDeck.deck.currentIndex, ownedDeck.deck.assets.length - 1);
    }
    const bm = resumeBookmarks[activePrimaryScopeKey];
    return resolveResumeDeckIndex(activePrimaryPool, bm, sortOrder);
  }, [
    activePrimaryPool,
    activePrimaryScopeKey,
    ownedDeck.deck.assets.length,
    ownedDeck.deck.currentIndex,
    ownedDeck.scopeKey,
    resumeBookmarks,
    sortOrder,
  ]);

  const knownTotalCount = useMemo(() => {
    if (
      source === 'synology' &&
      (activePreset ? 'folder' : nasBrowseMode) === 'album' &&
      nasSelectedAlbum?.itemCount &&
      nasSelectedAlbum.itemCount > 0
    ) {
      return nasSelectedAlbum.itemCount;
    }
    if (!hasMoreAssets && deckState.assets.length > 0) {
      return windowStartOffset + Math.max(deckState.assets.length, nextPageOffset - windowStartOffset);
    }
    return resumeBookmarks[ownedDeck.scopeKey]?.knownTotalCount ?? null;
  }, [
    activePreset,
    deckState.assets.length,
    hasMoreAssets,
    nasBrowseMode,
    nasSelectedAlbum?.itemCount,
    nextPageOffset,
    ownedDeck.scopeKey,
    resumeBookmarks,
    source,
    windowStartOffset,
  ]);

  const annotationBreakdown = useMemo(
    () =>
      computeCullAnnotationBreakdown({
        source,
        loadedAssets: allAssets,
        deckAssets: deckState.assets,
        currentIndex: deckState.currentIndex,
        windowStartOffset,
        hasMoreAssets,
        knownTotalCount,
        serverRawTotalCount: serverTotalItemCount,
        reviewedIds,
        pendingMutations: activeSourcePending,
      }),
    [
      activeSourcePending,
      allAssets,
      deckState.assets,
      deckState.currentIndex,
      hasMoreAssets,
      knownTotalCount,
      reviewedIds,
      serverTotalItemCount,
      source,
      windowStartOffset,
    ],
  );

  const progressDisplay = useMemo(
    () =>
      formatDeckProgressDisplay({
        currentIndex: deckState.currentIndex,
        deckCount: deckState.assets.length,
        windowStartOffset,
        hasMoreAssets,
        knownTotalCount,
        annotatedCount: annotationBreakdown.loadedAnnotatedCount,
      }),
    [
      annotationBreakdown.loadedAnnotatedCount,
      deckState.assets.length,
      deckState.currentIndex,
      hasMoreAssets,
      knownTotalCount,
      windowStartOffset,
    ],
  );

  const cloudSyncStatus = useMemo<CloudSyncStatusDisplay | null>(() => {
    if (source !== 'synology') return null;
    return {
      enabled: autoSyncNasRatings,
      syncing: cloudSyncBusy,
      pendingCount: nasPendingCount,
      syncedCount: cloudSyncedSessionCount,
      failedCount: cloudSyncFailedCount,
    };
  }, [
    autoSyncNasRatings,
    cloudSyncBusy,
    cloudSyncFailedCount,
    cloudSyncedSessionCount,
    nasPendingCount,
    source,
  ]);

  const recordJumpOrigin = useCallback(() => {
    const originRawOffset = windowStartOffsetRef.current + deckState.currentIndex;
    setLastJumpOrigin({
      deckIndex: deckState.currentIndex,
      windowStartOffset: windowStartOffsetRef.current,
      rawOffset: originRawOffset,
      label: `#${originRawOffset + 1}`,
    });
  }, [deckState.currentIndex]);

  const executeResetToFirstPhoto = useCallback(() => {
    setProgressGridOpen(false);
    setResumedBannerText(null);
    setLastJumpOrigin(null);
    if (windowStartOffsetRef.current > 0) {
      void refreshSource(undefined, {
        forceFromStart: true,
        resetPoolBeforeFetch: true,
      });
    } else {
      dispatchDeck({ type: 'JUMP_TO_INDEX', index: 0 });
    }
  }, [dispatchDeck, refreshSource]);

  const handleResetToFirstPhoto = useCallback(() => {
    if (progressDisplay.currentGlobalNumber > 20 && Platform.OS !== 'web') {
      Alert.alert(
        '确认回到第 1 张？',
        `当前位于第 ${progressDisplay.currentGlobalNumber} 张，确定回到第 1 张吗？`,
        [
          { text: '取消', style: 'cancel' },
          { text: '回到第 1 张', style: 'destructive', onPress: executeResetToFirstPhoto },
        ],
      );
      return;
    }
    executeResetToFirstPhoto();
  }, [executeResetToFirstPhoto, progressDisplay.currentGlobalNumber]);

  const handleReturnToJumpOrigin = useCallback(() => {
    if (!lastJumpOrigin) return;
    const targetOrigin = lastJumpOrigin;
    setLastJumpOrigin(null);
    setProgressGridOpen(false);
    setResumedBannerText(null);
    setViewMode('deck');
    if (
      targetOrigin.windowStartOffset === windowStartOffsetRef.current &&
      targetOrigin.deckIndex >= 0 &&
      targetOrigin.deckIndex < deckState.assets.length
    ) {
      dispatchDeck({ type: 'JUMP_TO_INDEX', index: targetOrigin.deckIndex });
    } else {
      void refreshSource(undefined, {
        seekRawOffset: targetOrigin.rawOffset,
        resetPoolBeforeFetch: true,
      });
    }
  }, [deckState.assets.length, dispatchDeck, lastJumpOrigin, refreshSource]);

  const handleResolveVisibleGridThumbs = useCallback(
    (visibleAssets: CullAsset[]) => {
      if (source === 'synology' && nasCfg.scheme === 'https' && visibleAssets.length > 0) {
        void resolveThumbBatch(visibleAssets, 'thumb');
      }
    },
    [nasCfg.scheme, resolveThumbBatch, source],
  );

  const handleToggleAutoSyncNasRatings = useCallback(() => {
    setAutoSyncNasRatings((prev) => {
      const next = !prev;
      emitLocalSyncDomainEdited('photoCullPrefs');
      if (Platform.OS !== 'web') void Haptics.selectionAsync();
      if (next && Object.keys(ownedDeckRef.current.deck.pendingMutations).length > 0) {
        void flushNasPendingCloudSync('manual');
      }
      return next;
    });
  }, [flushNasPendingCloudSync]);

  const handleOpenProgressGridFromHome = useCallback(() => {
    if (Platform.OS !== 'web') void Haptics.selectionAsync();
    if (isNasMode && (!fotoSid || !nasCfg.host)) {
      openNasModal();
      return;
    }
    if (ownedDeck.scopeKey !== activePrimaryScopeKey) {
      rebuildDeckForSource(
        source,
        isNasMode ? activeNasServerKey : source,
        allAssets,
        activePrimaryScope,
        sortOrder,
        null,
        nasRatingFilter,
      );
    }
    setProgressGridOpen(true);
  }, [
    activeNasServerKey,
    activePrimaryScope,
    activePrimaryScopeKey,
    allAssets,
    fotoSid,
    isNasMode,
    nasCfg.host,
    nasRatingFilter,
    openNasModal,
    ownedDeck.scopeKey,
    rebuildDeckForSource,
    sortOrder,
    source,
  ]);

  const progressGridModalElement = (
    <DeckProgressGridModal
      visible={progressGridOpen}
      scopeTitle={activeScopeTitle}
      source={source}
      assets={deckState.assets}
      allLoadedAssets={allAssets}
      currentIndex={deckState.currentIndex}
      windowStartOffset={windowStartOffset}
      nextPageOffset={nextPageOffset}
      hasMoreAssets={hasMoreAssets}
      knownTotalCount={knownTotalCount}
      serverRawTotalCount={serverTotalItemCount}
      loadingWindow={loading}
      loadingEarlier={loadingEarlier}
      loadingMore={loadingMore}
      reviewedIds={deckState.reviewedIds}
      pendingMutations={deckState.pendingMutations}
      cloudSyncStatus={cloudSyncStatus}
      lastJumpOriginLabel={lastJumpOrigin ? `返回 ${lastJumpOrigin.label}` : null}
      mapAssetUri={mapAssetUri}
      onSelectDeckIndex={(idx) => {
        recordJumpOrigin();
        dispatchDeck({ type: 'JUMP_TO_INDEX', index: idx });
        setProgressGridOpen(false);
        setResumedBannerText(null);
        setViewMode('deck');
      }}
      onSeekToRawOffset={(targetRawOffset) => {
        recordJumpOrigin();
        setProgressGridOpen(false);
        setResumedBannerText(null);
        setViewMode('deck');
        void refreshSource(undefined, {
          seekRawOffset: targetRawOffset,
          resetPoolBeforeFetch: true,
        });
      }}
      onLoadEarlierWindow={() => void handleLoadEarlierAssets()}
      onLoadMoreWindow={() => void handleLoadMoreAssets()}
      onReturnToJumpOrigin={lastJumpOrigin ? handleReturnToJumpOrigin : undefined}
      onResetToFirstPhoto={handleResetToFirstPhoto}
      onResolveVisibleThumbs={handleResolveVisibleGridThumbs}
      onToggleAutoSync={isNasMode ? handleToggleAutoSyncNasRatings : undefined}
      onFlushCloudSync={isNasMode ? () => void flushNasPendingCloudSync('manual') : undefined}
      onOpenAnnotatedReview={() => {
        setProgressGridOpen(false);
        setReviewSourceMode('annotated');
        setReviewTab('all');
        setReviewReturnView(viewMode === 'deck' ? 'deck' : 'home');
        setViewMode('review');
      }}
      onClose={() => setProgressGridOpen(false)}
    />
  );

  const auditStageModalElement = (
    <CullAuditStageModal
      visible={auditStageState.open}
      source={source}
      filterLabel={
        auditStageState.overrideFilterLabel ??
        activeReviewTabs.find((t) => t.id === reviewTab)?.label ??
        '已标注'
      }
      entries={auditStageState.overrideEntries ?? activeReviewDisplayEntries}
      initialAssetId={auditStageState.initialAssetId}
      undoCount={undoCount}
      mapAssetUri={mapAssetUri}
      onRetag={(entry, target) => {
        handleRetagAsset(entry, target);
        if (
          auditStageState.returnToCleanupModal &&
          target.kind === 'nas_star' &&
          target.starRating !== 1
        ) {
          setCleanupCandidates((prev) => prev.filter((it) => it.id !== entry.assetId));
        }
      }}
      onUndo={handleUndo}
      onOpenInfo={handleOpenPhotoInfoFromPreview}
      onJumpToDeck={(assetId) => {
        setAuditStageState({ open: false, initialAssetId: null });
        dispatchDeck({ type: 'JUMP_TO_ASSET', assetId });
        setViewMode('deck');
      }}
      onClose={() => {
        const shouldReopenCleanup = Boolean(auditStageState.returnToCleanupModal);
        setAuditStageState({ open: false, initialAssetId: null });
        if (shouldReopenCleanup) {
          if (auditModalTimerRef.current) clearTimeout(auditModalTimerRef.current);
          auditModalTimerRef.current = setTimeout(() => {
            auditModalTimerRef.current = null;
            setCleanupModalOpen(true);
          }, 150);
        }
      }}
    />
  );

  // 智能初筛 Q4–Q7 弹窗组（单原生 Modal 互斥切换，零嵌套 Modal）
  const suspectModalsElement = (
    <>
      <SuspectTriageModal
        visible={suspectTriageOpen}
        isNasMode={isNasMode}
        engineMode={qualityEngineMode}
        assets={qualityCombinedAssets}
        assessmentsById={qualityAssessmentsById}
        falsePositiveIds={qualityFalsePositiveIds}
        pendingMutations={deckState.pendingMutations}
        reviewedIds={deckState.reviewedIds}
        undoCount={qualityUndoStackMeta.count}
        undoLabel={qualityUndoStackMeta.topLabel}
        scopeSummaryText={qualityScopeSummary.shortRangeLabel}
        globalNumberById={qualityGlobalNumberById}
        mapAssetUri={mapAssetUri}
        onBatchReject={handleBatchRejectSuspects}
        onOpenCompare={handleOpenCompareReview}
        onUndo={handleQualityUndo}
        onOpenScanSheet={handleOpenQualityScanSheet}
        onClose={() => setSuspectTriageOpen(false)}
      />
      <CompareReviewStage
        visible={compareReviewState.open}
        isNasMode={isNasMode}
        engineMode={qualityEngineMode}
        suspectAssetId={compareReviewState.suspectAssetId}
        orderedSuspectIds={compareReviewState.orderedSuspectIds}
        allAssets={qualityCombinedAssets}
        qualityIndex={effectiveQualityIndex}
        faceIndex={faceDetectionMap}
        assessmentsById={qualityAssessmentsById}
        falsePositiveIds={qualityFalsePositiveIds}
        pendingMutations={deckState.pendingMutations}
        reviewedIds={deckState.reviewedIds}
        undoCount={qualityUndoStackMeta.count}
        undoLabel={qualityUndoStackMeta.topLabel}
        scopeSummaryText={qualityScopeSummary.shortRangeLabel}
        globalNumberById={qualityGlobalNumberById}
        mapAssetUri={mapAssetUri}
        onRetagAsset={handleRetagAssetFromCompare}
        onBatchRejectBurstOthers={handleBatchRejectBurstOthersFromCompare}
        onDismissSuspect={handleDismissSuspectFromCompare}
        onToggleFalsePositive={handleToggleQualityFalsePositive}
        onUndo={handleQualityUndo}
        onSelectSuspect={(assetId) =>
          setCompareReviewState((prev) => ({
            ...prev,
            suspectAssetId: assetId,
          }))
        }
        onJumpToDeck={(assetId) => {
          setSuspectTriageOpen(false);
          const inDeck = deckState.assets.some((a) => a.id === assetId);
          if (inDeck) {
            if (deckQuickFilter !== 'all') {
              setDeckQuickFilter('all');
            }
            dispatchDeck({ type: 'JUMP_TO_ASSET', assetId });
            setViewMode('deck');
          } else {
            setViewMode('deck');
            showBoundaryNotice('该照片位于扩展扫描范围，主舞台向后翻页加载后可定位', 2200);
          }
        }}
        onBackToTriage={() => {
          setCompareReviewState((prev) => ({ ...prev, open: false }));
          setSuspectTriageOpen(true);
        }}
        onClose={() => setCompareReviewState((prev) => ({ ...prev, open: false }))}
      />
      <QualityScanSheet
        visible={qualityScanSheetOpen}
        onClose={() => setQualityScanSheetOpen(false)}
        source={source}
        totalCount={
          qualityScanRangeMode === 'window'
            ? allAssets.length
            : qualityPlannedWindow.targetCount
        }
        knownTotalCount={qualityAlbumTotalCount}
        hasMoreAssets={hasMoreAssets}
        scannedCount={Object.keys(effectiveQualityIndex).filter((id) =>
          (qualityScanRangeMode === 'window' ? allAssets : qualityCombinedAssets).some(
            (a) => a.id === id,
          ),
        ).length}
        checkpointOffset={qualityCheckpointOffset}
        suspectCount={normalizedSuspectEntries.length}
        pendingSuspectCount={pendingSuspectAssetIds.size}
        scanRangeMode={qualityScanRangeMode}
        onChangeScanRangeMode={handleChangeQualityScanRangeMode}
        scopeSummary={qualityScopeSummary}
        engine={qualityEngineMode}
        onChangeEngine={(nextEngine) => {
          setQualityEngineMode(nextEngine);
          void saveQualityEnginePref(nextEngine);
        }}
        nimaModelReady={nimaModelReady}
        onOpenModelSettings={() => {
          setQualityScanSheetOpen(false);
          router.push('/settings/cull' as Href);
        }}
        batchSize={qualityScanBatchSize}
        onChangeBatchSize={setQualityScanBatchSize}
        keepPreviewCached={qualityKeepPreviewCached}
        onChangeKeepPreviewCached={setQualityKeepPreviewCached}
        nasRouteKind={isNasMode ? nasCfg.resolvedRoute : undefined}
        imageCacheQuotaMb={storagePolicy.maxImageCacheMb}
        onOpenStorageSettings={() => {
          setQualityScanSheetOpen(false);
          router.push('/settings/storage' as Href);
        }}
        progress={qualityScanProgress}
        isSupported={source === 'demo' ? true : ImageQualityAnalyzer.isSupported()}
        isAestheticsSupported={ImageQualityAnalyzer.isAestheticsSupported()}
        onStartScan={() => handleStartQualityScan(0)}
        onPauseScan={handlePauseQualityScan}
        onResumeScan={handleResumeQualityScan}
        onResetCheckpoint={handleResetQualityCheckpoint}
        onOpenSuspectTriage={() => {
          setQualityScanSheetOpen(false);
          handleOpenSuspectTriage();
        }}
      />
    </>
  );

  // === 视图 2：全屏 Phoom 沉浸滑卡台 ===
  if (viewMode === 'deck') {
    const prevAsset = deckState.currentIndex > 0 ? deckState.assets[deckState.currentIndex - 1] : undefined;
    const currentAsset = deckState.assets[deckState.currentIndex];
    const nextAsset = deckState.assets[deckState.currentIndex + 1];
    const total = deckState.assets.length;
    const canStepPrev = deckState.currentIndex > 0 || windowStartOffset > 0;
    const canStepNext = deckState.currentIndex < total - 1;
    const currentReviewBadge = currentAsset
      ? resolveAssetReviewBadge({
          asset: currentAsset,
          pending: deckState.pendingMutations[currentAsset.id] ?? null,
          reviewedDecision: deckState.reviewedIds[currentAsset.id],
          isSessionSkipped: deckState.sessionSkippedIds.includes(currentAsset.id),
        })
      : null;
    const currentAssetMark = currentAsset
      ? resolveCurrentAssetMark({
          asset: currentAsset,
          pending: deckState.pendingMutations[currentAsset.id] ?? null,
          reviewedDecision: deckState.reviewedIds[currentAsset.id],
          isSessionSkipped: deckState.sessionSkippedIds.includes(currentAsset.id),
        })
      : null;
    const currentHasEffectiveMark = Boolean(
      currentAssetMark &&
        ((currentAssetMark.decision !== null && currentAssetMark.decision !== 'skip') ||
          (typeof currentAssetMark.starRating === 'number' && currentAssetMark.starRating > 0)),
    );
    const isTrashActive = Boolean(currentAssetMark?.isRejected);
    const isSkipActive = Boolean(
      currentAssetMark &&
        currentAssetMark.decision === 'skip' &&
        currentAssetMark.starRating !== 0,
    );
    const isKeepActive = Boolean(
      currentAssetMark &&
        (isNasMode
          ? currentAssetMark.starRating === 3
          : currentAssetMark.decision === 'keep'),
    );
    const isFourStarActive = Boolean(
      currentAssetMark && isNasMode && currentAssetMark.starRating === 4,
    );
    const isFavActive = Boolean(
      currentAssetMark &&
        (isNasMode
          ? currentAssetMark.starRating === 5
          : currentAssetMark.decision === 'favorite'),
    );
    const handleDockDecisionPress = (
      decision: 'trash' | 'skip' | 'keep' | 'favorite',
      isActive: boolean,
    ) => {
      if (isActive) {
        handleUnmarkCurrent();
        return;
      }
      topCardRef.current?.triggerSwipe(decision);
    };
    const handleFourStarPress = () => {
      if (isFourStarActive) {
        handleUnmarkCurrent();
        return;
      }
      handleCapsulePress(nasFourStarCapsule);
    };

    const quickFilterLabel = getDeckQuickFilterLabel(deckQuickFilter, isNasMode);
    const currentMatchesQuickFilter =
      deckQuickFilter === 'all' ||
      (Boolean(currentAsset) &&
        matchesDeckQuickFilter({
          asset: currentAsset,
          pending: deckState.pendingMutations[currentAsset.id] ?? null,
          reviewedDecision: deckState.reviewedIds[currentAsset.id],
          isSessionSkipped: deckState.sessionSkippedIds.includes(currentAsset.id),
          filterMode: deckQuickFilter,
          suspectAssetIds: pendingSuspectAssetIds,
        }));
    const currentSuspectAssessment =
      currentAsset && pendingSuspectAssetIds.has(currentAsset.id)
        ? qualityAssessmentsById[currentAsset.id]
        : undefined;
    const currentSuspectReasons = currentSuspectAssessment?.reasons ?? [];
    const currentSuspectBadgeText =
      currentSuspectReasons.length > 0
        ? currentSuspectReasons.map(getSuspectReasonLabel).join(' · ')
        : null;
    const quickFilterEmptyMatchCount =
      deckQuickFilter !== 'all' && !currentMatchesQuickFilter;

    const burstRejectInfo = currentAsset
      ? resolveBurstGroupRejectOthersIds({
          assets: allAssets,
          currentAsset,
          pendingMutations: deckState.pendingMutations,
          reviewedIds: deckState.reviewedIds,
        })
      : { totalInGroup: 0, otherIds: [], unrejectedOtherIds: [] };
    const handleRejectRestOfBurst = () => {
      const ids = burstRejectInfo.unrejectedOtherIds;
      if (ids.length === 0 || !currentAsset) return;
      const count = ids.length;
      const executeBatch = () => {
        const batchId = `burst-keep-best-${Date.now()}`;
        if (!currentHasEffectiveMark) {
          handleRetagAsset(
            buildRetagEntry(currentAsset),
            isNasMode
              ? { kind: 'nas_star', starRating: 3 }
              : { kind: 'local_decision', decision: 'keep' },
            batchId,
          );
        }
        const rejectTarget: RetagTarget = isNasMode
          ? { kind: 'nas_star', starRating: 1 }
          : { kind: 'local_decision', decision: 'trash' };
        for (const id of ids) {
          const targetAsset =
            allAssets.find((a) => a.id === id) ??
            deckState.assets.find((a) => a.id === id);
          if (!targetAsset) continue;
          handleRetagAsset(buildRetagEntry(targetAsset), rejectTarget, batchId);
        }
        if (currentAsset.burstGroupId) {
          let nextIdx = -1;
          for (let i = deckState.currentIndex + 1; i < deckState.assets.length; i += 1) {
            if (deckState.assets[i]?.burstGroupId !== currentAsset.burstGroupId) {
              nextIdx = i;
              break;
            }
          }
          if (nextIdx >= 0) {
            dispatchDeck({ type: 'JUMP_TO_INDEX', index: nextIdx });
          } else if (deckState.currentIndex + 1 < deckState.assets.length) {
            dispatchDeck({ type: 'JUMP_TO_INDEX', index: deckState.currentIndex + 1 });
          }
        }
        if (Platform.OS !== 'web') {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        }
        showBoundaryNotice(
          isNasMode
            ? `已保留当前张并淘汰其余 ${count} 张（1★ · 可一键撤回整组）`
            : `已保留当前张并将同组其余 ${count} 张移入待删池（可一键撤回整组）`,
          2000,
        );
      };
      if (Platform.OS === 'web') {
        executeBatch();
        return;
      }
      Alert.alert(
        isNasMode ? `留此张 · 其余 ${count} 张标 1★ 淘汰？` : `留此张 · 其余 ${count} 张标待删？`,
        isNasMode
          ? '当前照片若未标星将自动标为 3★ 入库（已有星标保持不变），同组其余未淘汰照片标为 1★ 淘汰并自动跳至下一组（支持单步整组撤销）。'
          : '当前照片若未标记将自动标为保留（已有标记保持不变），同组其余未淘汰照片移入待删暂存池并自动跳至下一组（支持单步整组撤销）。',
        [
          { text: '取消', style: 'cancel' },
          {
            text: isNasMode ? `留此并标 ${count} 张 1★` : `留此并标 ${count} 张待删`,
            style: 'destructive',
            onPress: executeBatch,
          },
        ],
      );
    };

    const renderQuickFilterPill = (compact = false) => (
      <Pressable
        onPress={handleCycleQuickFilter}
        hitSlop={{ top: 5, bottom: 5, left: 6, right: 6 }}
        accessibilityRole="button"
        accessibilityLabel={`切换快筛模式，当前：${quickFilterLabel}`}
        style={({ pressed }) => [
          styles.deckQuickFilterPill,
          compact && styles.deckQuickFilterPillCompact,
          deckQuickFilter !== 'all' && styles.deckQuickFilterPillActive,
          pressed && { opacity: 0.78 },
        ]}
      >
        <Ionicons
          name={deckQuickFilter === 'all' ? 'funnel-outline' : 'funnel'}
          size={11}
          color={deckQuickFilter === 'all' ? AppTheme.textSecondary : '#090D14'}
        />
        <Text
          style={[
            styles.deckQuickFilterText,
            deckQuickFilter !== 'all' && styles.deckQuickFilterTextActive,
          ]}
          numberOfLines={1}
        >
          {deckQuickFilter === 'all' ? '全部' : quickFilterLabel}
        </Text>
      </Pressable>
    );

    const suspectCount = pendingSuspectAssetIds.size;
    const renderQualitySuspectPill = () => (
      <Pressable
        onPress={suspectCount > 0 ? handleOpenSuspectTriage : handleOpenQualityScanSheet}
        onLongPress={handleOpenQualityScanSheet}
        hitSlop={{ top: 5, bottom: 5, left: 6, right: 6 }}
        accessibilityRole="button"
        accessibilityLabel={
          suspectCount > 0
            ? `打开疑点总览，当前 ${suspectCount} 张疑点`
            : '打开智能初筛扫描面板'
        }
        style={({ pressed }) => [
          styles.deckQuickFilterPill,
          styles.deckQuickFilterPillCompact,
          suspectCount > 0 && styles.qualitySuspectPillActive,
          pressed && { opacity: 0.78 },
        ]}
      >
        <Text
          style={[
            styles.deckQuickFilterText,
            suspectCount > 0 && styles.qualitySuspectPillText,
          ]}
          numberOfLines={1}
        >
          {suspectCount > 0 ? `⚠ 疑点 ${suspectCount}` : '⚠ 初筛'}
        </Text>
      </Pressable>
    );

    const renderCurrentSuspectCardBadge = (extraTopOffset = 0) =>
      currentSuspectBadgeText && currentAsset && deckDisplay.showCardBadges ? (
        <Pressable
          onPress={() => {
            const ordered = normalizedSuspectEntries
              .filter((entry) => entry.status === 'pending')
              .map((entry) => entry.asset.id);
            handleOpenCompareReview(
              currentAsset.id,
              ordered.includes(currentAsset.id) ? ordered : [currentAsset.id, ...ordered],
            );
          }}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={`疑点原因：${currentSuspectBadgeText}，点按进入对比复核`}
          style={({ pressed }) => [
            styles.cardSuspectBadge,
            { top: extraTopOffset },
            pressed && { opacity: 0.82 },
          ]}
        >
          <Ionicons name="warning" size={11} color="#FFD166" />
          <Text style={styles.cardSuspectBadgeText} numberOfLines={1}>
            {currentSuspectBadgeText}
          </Text>
        </Pressable>
      ) : null;

    const renderEmptyQuickFilterBanner = () =>
      quickFilterEmptyMatchCount ? (
        <View style={styles.quickFilterEmptyBanner}>
          <Ionicons name="filter-circle-outline" size={14} color={AppTheme.accentWarm} />
          <Text style={styles.quickFilterEmptyText} numberOfLines={1}>
            当前筛选暂无照片
          </Text>
          <Pressable
            onPress={handleResetQuickFilter}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="重置快筛查看全部照片"
            style={styles.quickFilterResetBtn}
          >
            <Text style={styles.quickFilterResetText}>看全部</Text>
          </Pressable>
        </View>
      ) : null;

    const isFullStageWidth = deckDisplay.stageWidthMode === 'full';
    const stageSideInset = isFullStageWidth ? 0 : 10;
    const stageBorderless = isFullStageWidth;
    const currentEffectiveFit = resolveEffectiveImageFit(
      deckDisplay.imageFit,
      currentAsset?.width ?? 0,
      currentAsset?.height ?? 0,
      stageLayout.width,
      stageLayout.height,
    );
    const prevEffectiveFit = prevAsset
      ? resolveEffectiveImageFit(
          deckDisplay.imageFit,
          prevAsset.width ?? 0,
          prevAsset.height ?? 0,
          stageLayout.width,
          stageLayout.height,
        )
      : 'contain';
    const nextEffectiveFit = nextAsset
      ? resolveEffectiveImageFit(
          deckDisplay.imageFit,
          nextAsset.width ?? 0,
          nextAsset.height ?? 0,
          stageLayout.width,
          stageLayout.height,
        )
      : 'contain';

    const currentAnnotatedCount = Math.max(
      annotationBreakdown.loadedAnnotatedCount,
      annotationBreakdown.deckAnnotatedCount,
    );
    const gestureModeLabel = isPhoomUp ? (isNasMode ? '上滑 1★' : '上滑删') : '四向';
    const zoomLockLabel =
      zoomLockMode === 'face_track'
        ? '追脸锁已开'
        : deckState.zoomLocked
          ? `倍率锁 ${deckState.zoomScale.toFixed(1)}x`
          : '锁定倍率 / 追脸';
    const cloudSyncLabel = cloudSyncBusy
      ? '☁️ 同步中'
      : cloudSyncFailedCount > 0
        ? '☁️ 待重试'
        : nasPendingCount > 0
          ? `☁️ 待上云${nasPendingCount}`
          : '☁️ 已上云';
    const cloudSyncTone: 'ok' | 'busy' | 'pending' | 'error' = cloudSyncBusy
      ? 'busy'
      : cloudSyncFailedCount > 0
        ? 'error'
        : nasPendingCount > 0
          ? 'pending'
          : 'ok';
    const showTopBarModeChip =
      deckDisplay.topBarMode === 'full' && deckDisplay.showTopModeChip;
    const showTopBarCloudSyncPill =
      isNasMode &&
      (deckDisplay.topBarMode === 'full' ||
        cloudSyncFailedCount > 0 ||
        (!autoSyncNasRatings && nasPendingCount > 0));
    const currentBurstGroupSize =
      currentAsset?.burstGroupId
        ? deckState.assets.reduce(
            (acc, a) => (a.burstGroupId === currentAsset.burstGroupId ? acc + 1 : acc),
            0,
          )
        : 0;
    const showTopBarZoomLockPill =
      deckDisplay.showZoomLockBadge &&
      (deckDisplay.topBarMode === 'full' ||
        deckState.zoomLocked ||
        everUsedZoomLockRef.current ||
        currentAssetFaces.length > 0 ||
        currentBurstGroupSize >= 2);
    const showTopBarHelpBtn = deckDisplay.topBarMode === 'full' || layout.isWide;
    const handleOpenDeckGuideDirect = () => {
      if (Platform.OS !== 'web') void Haptics.selectionAsync();
      setGuideModalState({
        open: true,
        tab: resolveInitialGuideTab(
          faceInspectState.active,
          Boolean(manualZoomAnchor && manualZoomAnchor.scale > 1.05),
        ),
        autoTriggered: false,
      });
    };
    const topPositionPillModel = formatDeckTopPositionPill({
      currentIndex: deckState.currentIndex,
      deckTotalCount: total,
      windowStartOffset,
      knownTotalCount: qualityAlbumTotalCount,
      hasMoreAssets,
      filterActive: deckQuickFilter !== 'all',
      filterLabel: deckQuickFilter !== 'all' ? quickFilterLabel : null,
    });
    const localTrashPendingCount = isNasMode
      ? 0
      : pendingItems.filter((it) => it.decision === 'trash').length;
    const localArchivePendingCount = isNasMode
      ? 0
      : Math.max(0, pendingItems.length - localTrashPendingCount);
    const exitQueuePillModel = formatDeckExitQueuePill({
      source,
      annotatedCount: currentAnnotatedCount,
      pendingDraftCount: isNasMode ? nasPendingCount : pendingItems.length,
      localTrashCount: localTrashPendingCount,
      localArchiveCount: localArchivePendingCount,
      nasSyncState:
        cloudSyncFailedCount > 0 ? 'error' : cloudSyncBusy ? 'syncing' : 'idle',
    });
    const resolveExitQueueIconName = (
      role: DeckExitQueueIconRole,
    ): React.ComponentProps<typeof Ionicons>['name'] => {
      switch (role) {
        case 'trash':
          return 'trash-outline';
        case 'albums':
          return 'albums-outline';
        case 'check':
          return 'checkmark-circle-outline';
        case 'cloud_done':
          return 'cloud-done-outline';
        case 'cloud_sync':
          return 'sync-outline';
        case 'cloud_upload':
          return 'cloud-upload-outline';
        case 'cloud_alert':
          return 'alert-circle-outline';
      }
    };
    const exitQueueIconName = resolveExitQueueIconName(exitQueuePillModel.iconRole);
    const exitQueueToneColor =
      exitQueuePillModel.tone === 'danger'
        ? AppTheme.danger
        : exitQueuePillModel.tone === 'warm'
          ? AppTheme.accentWarm
          : exitQueuePillModel.tone === 'accent'
            ? AppTheme.accent
            : exitQueuePillModel.tone === 'success'
              ? AppTheme.success
              : AppTheme.textSecondary;
    const exitQueueToneStyle =
      exitQueuePillModel.tone === 'danger'
        ? styles.liveTrashPillDanger
        : exitQueuePillModel.tone === 'warm'
          ? styles.liveTrashPillActive
          : exitQueuePillModel.tone === 'accent'
            ? styles.liveTrashPillAccent
            : exitQueuePillModel.tone === 'success'
              ? styles.liveTrashPillSuccess
              : null;

    const showResumeBanner = Boolean(resumedBannerText) && deckDisplay.showResumeBanner;
    const showCloudAutoJumpBanner =
      Boolean(cloudAutoJumpBanner) && deckDisplay.showCloudAutoJumpToast;
    const floatOverlays = deckDisplay.floatOverlaysInStage;
    const showFloatingExifHud =
      Boolean(currentAsset) && deckDisplay.showExifHud && floatOverlays;
    const showExternalExifHud =
      Boolean(currentAsset) && deckDisplay.showExifHud && !floatOverlays;
    const topOverlayInset = floatOverlays
      ? (showResumeBanner ? 42 : 0) + (showCloudAutoJumpBanner ? 46 : 0)
      : 0;
    const bottomOverlayInset = showFloatingExifHud ? 38 : 0;
    const showFloatingUndoPill =
      Boolean(currentAsset) &&
      !deckDisplay.showMetaFooter &&
      Boolean(lastHistoryEntry) &&
      deckDisplay.showUndoChip;
    const showDockHiddenPill =
      Boolean(currentAsset) && deckDisplay.actionDockMode === 'hidden';
    const floatingCornerBottom = showFloatingExifHud ? 46 : 12;
    const isIconsOnlyDock = deckDisplay.actionDockMode === 'icons_only';

    const handleCloudSyncPress = () => {
      if (cloudSyncFailedCount > 0 || nasPendingCount > 0) {
        void flushNasPendingCloudSync('manual');
      } else {
        setProgressGridOpen(true);
      }
    };

    const deckModalsElement = (
      <>
        <DeckDisplaySheet
          visible={displaySheetOpen}
          onClose={() => setDisplaySheetOpen(false)}
          config={deckDisplay}
          onPatchConfig={handlePatchDeckDisplay}
          onSelectPreset={handleSelectDeckPreset}
          gestureMode={gestureMode}
          gestureModeLabel={gestureModeLabel}
          onToggleGestureMode={() => {
            setGestureMode((m) => (m === 'four_way' ? 'phoom_up' : 'four_way'));
            emitLocalSyncDomainEdited('photoCullPrefs');
          }}
          zoomLockLabel={zoomLockLabel}
          onCycleZoomLock={handleCycleZoomLock}
          cloudSyncLabel={isNasMode ? cloudSyncLabel : undefined}
          cloudSyncTone={cloudSyncTone}
          onPressCloudSync={
            isNasMode
              ? () => {
                  setDisplaySheetOpen(false);
                  handleCloudSyncPress();
                }
              : undefined
          }
          onOpenGestureGuide={handleOpenGestureGuideFromSheet}
          timeAnchorConfig={timeAnchorConfig}
          presetTimeAnchorId={activePreset?.timeAnchorId ?? null}
          presetTimeAnchorLabel={presetTimeAnchorLabel}
          onChangeTimeAnchorOverride={handleChangeTimeAnchorOverride}
          onChangeTimeAnchorOverYearMode={handleChangeTimeAnchorOverYearMode}
          onAddTimeAnchor={() => {
            setDisplaySheetOpen(false);
            openTimeAnchorModalDeferred({ editing: null, returnToDisplaySheet: true });
          }}
          onEditTimeAnchor={(anchor) => {
            setDisplaySheetOpen(false);
            openTimeAnchorModalDeferred({ editing: anchor, returnToDisplaySheet: true });
          }}
          isNasMode={isNasMode}
        />

        <AssetPreviewModal
          visible={previewState?.mode === 'asset'}
          asset={previewState?.mode === 'asset' ? mapAssetUri(previewState.asset) : null}
          reviewedDecision={
            previewState?.mode === 'asset' ? reviewedIds[previewState.asset.id] : undefined
          }
          nasCfg={nasCfg}
          fotoSid={fotoSid}
          nasSpace={activePreset?.space ?? nasSpace}
          passphrase={nasSelectedAlbum?.passphrase}
          pinnedSha256={pinnedFingerprint}
          onVideoFrameCached={handleVideoFrameCached}
          onOpenInfo={handleOpenPhotoInfoFromPreview}
          onClose={() => setPreviewState(null)}
        />
        {auditStageModalElement}
        {photoInfoOverlayElement}
        <DeckExitConfirmSheet
          visible={exitSheetOpen}
          isNasMode={isNasMode}
          pendingCount={pendingItems.length}
          annotatedCount={annotationBreakdown.loadedAnnotatedCount}
          localTrashCount={localTrashPendingCount}
          localArchiveCount={localArchivePendingCount}
          trashBytes={trashBytes}
          scopeTitle={activeScopeTitle}
          progressLabel={
            total > 0
              ? `第 ${Math.min(deckState.currentIndex + 1, total)}/${total} 张`
              : '已完成本页'
          }
          hasRemainingCards={deckState.currentIndex < total}
          submitting={submitting}
          onSyncAndExit={handleSyncAndExitDeck}
          onSyncAndContinueDeck={handleSyncAndContinueDeck}
          onSaveDraftAndExit={handleSaveDraftAndExitDeck}
          onCancel={() => {
            if (!submitting) setExitSheetOpen(false);
          }}
        />
        <CullGestureGuideOverlay
          visible={guideModalState.open}
          initialTab={guideModalState.tab}
          gestureMode={gestureMode}
          isNasMode={isNasMode}
          faceCount={currentAssetFaces.length}
          autoTriggered={guideModalState.autoTriggered}
          onClose={() => setGuideModalState((prev) => ({ ...prev, open: false }))}
        />
        {progressGridModalElement}
        {suspectModalsElement}
      </>
    );

    const edgeFlashElements = (['left', 'right'] as const).map((side) => {
      const animStyle = side === 'left' ? leftEdgeFlashAnim : rightEdgeFlashAnim;
      const posStyle = side === 'left' ? styles.edgeFlashLeft : styles.edgeFlashRight;
      const chevronName = side === 'left' ? 'chevron-back' : 'chevron-forward';
      const intentColor =
        edgeFlashIntent === 'face'
          ? AppTheme.accent
          : edgeFlashIntent === 'photo'
            ? AppTheme.accentWarm
            : AppTheme.textPrimary;
      const intentTop =
        edgeFlashIntent === 'face'
          ? '26%'
          : edgeFlashIntent === 'photo'
            ? faceInspectState.active
              ? '68%'
              : '44%'
            : '44%';
      return (
        <Animated.View
          key={side}
          pointerEvents="none"
          style={[
            styles.edgeFlashPill,
            posStyle,
            { top: intentTop },
            edgeFlashIntent === 'face' && styles.edgeFlashFace,
            edgeFlashIntent === 'photo' && styles.edgeFlashPhoto,
            animStyle,
          ]}
        >
          {edgeFlashIntent === 'face' && (
            <Ionicons name="person" size={14} color={AppTheme.accent} />
          )}
          {edgeFlashIntent === 'photo' && (
            <Ionicons name="images-outline" size={14} color={AppTheme.accentWarm} />
          )}
          <Ionicons name={chevronName} size={edgeFlashIntent ? 16 : 20} color={intentColor} />
        </Animated.View>
      );
    });

    // === v3 自适应悬浮空间规则引擎 + 原生 Liquid Glass 分支（hudChromeMode !== 'docked'） ===
    if (deckDisplay.hudChromeMode !== 'docked') {
      const vpW = floatingViewport.width > 0 ? floatingViewport.width : screenWidth;
      const vpH = floatingViewport.height > 0 ? floatingViewport.height : screenHeight;
      const floatingCurrentFit = resolveEffectiveImageFit(
        deckDisplay.imageFit,
        currentAsset?.width ?? 0,
        currentAsset?.height ?? 0,
        vpW,
        vpH,
      );
      const floatingPrevFit = prevAsset
        ? resolveEffectiveImageFit(
            deckDisplay.imageFit,
            prevAsset.width ?? 0,
            prevAsset.height ?? 0,
            vpW,
            vpH,
          )
        : 'contain';
      const floatingNextFit = nextAsset
        ? resolveEffectiveImageFit(
            deckDisplay.imageFit,
            nextAsset.width ?? 0,
            nextAsset.height ?? 0,
            vpW,
            vpH,
          )
        : 'contain';
      const currentBurstCount = currentAsset?.burstGroupId
        ? allAssets.reduce(
            (acc, item) => (item.burstGroupId === currentAsset.burstGroupId ? acc + 1 : acc),
            0,
          )
        : 0;
      const hasFilmstripItems =
        Boolean(currentAsset) &&
        (currentBurstCount >= 2 ||
          (deckDisplay.filmstripMode === 'always' && deckState.assets.length >= 2));

      const willUseRightRail =
        vpW > vpH * DOCK_RIGHT_RAIL_RATIO && vpW >= DOCK_RIGHT_RAIL_MIN_WIDTH;
      const hasLocalAlbumDock = !isNasMode && albumDockOpen;
      const adaptiveLayout = computeAdaptiveStageLayout({
        viewportW: vpW,
        viewportH: vpH,
        insets,
        photoW: currentAsset?.width ?? 0,
        photoH: currentAsset?.height ?? 0,
        isBurst: currentBurstCount >= 2,
        filmstripManuallyExpanded: filmstripUserOverride === 'expanded',
        hudVisible,
        filmstripMode: deckDisplay.filmstripMode,
        filmstripOrientation: deckDisplay.filmstripOrientation,
        filmstripLandscapePolicy: deckDisplay.filmstripLandscapePolicy,
        actionDockMode: deckDisplay.actionDockMode,
        showProgressLine: deckDisplay.showProgressLine,
        showTopProgressChip: deckDisplay.showTopProgressChip,
        showTopModeChip: deckDisplay.showTopModeChip,
        showZoomLockBadge: deckDisplay.showZoomLockBadge,
        showUndoChip: deckDisplay.showUndoChip,
        showMetaFooter: deckDisplay.showMetaFooter,
        showExifHud: deckDisplay.showExifHud,
        hasTopQuickFilterRow: !willUseRightRail,
        hasLocalAlbumDock,
        fitMode: floatingCurrentFit,
        hudChromeMode: deckDisplay.hudChromeMode,
      });

      const userCollapsedFilmstrip =
        filmstripUserOverride === 'collapsed' &&
        deckDisplay.filmstripMode !== 'hidden' &&
        hasFilmstripItems;
      const effectiveFilmstripMode = userCollapsedFilmstrip
        ? 'collapsed_chip'
        : adaptiveLayout.filmstripMode;

      const isRightRail = adaptiveLayout.dockPlacement === 'right_rail';
      const showBottomIsland =
        Boolean(currentAsset) && !isRightRail && deckDisplay.actionDockMode !== 'hidden';
      const showRightRailDock =
        Boolean(currentAsset) && isRightRail && deckDisplay.actionDockMode !== 'hidden';
      const showHorizontalFilmstrip =
        Boolean(currentAsset) &&
        hasFilmstripItems &&
        effectiveFilmstripMode === 'horizontal_bar';
      const showVerticalFilmstrip =
        Boolean(currentAsset) &&
        hasFilmstripItems &&
        effectiveFilmstripMode === 'vertical_rail';
      const showCollapsedFilmstripChip =
        Boolean(currentAsset) &&
        hasFilmstripItems &&
        effectiveFilmstripMode === 'collapsed_chip';
      const showFullMetaBar =
        Boolean(currentAsset) && adaptiveLayout.metaMode === 'full';
      const showLeftMetaCard =
        Boolean(currentAsset) && adaptiveLayout.metaMode === 'left_card';
      const showCompactMetaChip =
        Boolean(currentAsset) && adaptiveLayout.metaMode === 'compact_chip';

      const activeExclusions =
        hudVisible && !hudEvading
          ? userCollapsedFilmstrip && adaptiveLayout.filmstripMode === 'vertical_rail'
            ? {
                ...adaptiveLayout.exclusions,
                leftExclusionW: showLeftMetaCard ? Math.round(insets.left + 142) : 0,
                bottomExclusionH: Math.max(
                  adaptiveLayout.exclusions.bottomExclusionH,
                  Math.round(insets.bottom + (showLeftMetaCard ? 0 : 42)),
                ),
              }
            : adaptiveLayout.exclusions
          : {
              topExclusionH: 0,
              bottomExclusionH: 0,
              leftExclusionW: 0,
              rightExclusionW: 0,
            };

      const activeFaceForMinimap = faceInspectState.active
        ? currentAssetFaces[faceInspectState.faceIndex]
        : undefined;
      const minimapFocusX =
        activeFaceForMinimap?.center.x ??
        (manualZoomAnchor && manualZoomAnchor.scale > 1.05 ? manualZoomAnchor.focusX : undefined) ??
        currentAsset?.focusPoint?.x ??
        0.5;
      const minimapFocusY =
        activeFaceForMinimap?.center.y ??
        (manualZoomAnchor && manualZoomAnchor.scale > 1.05 ? manualZoomAnchor.focusY : undefined) ??
        currentAsset?.focusPoint?.y ??
        0.5;
      const minimapEffectiveZoom =
        isZoomedForMinimap || faceInspectState.active ? 2.5 : 1;
      const floatingMinimapPlacement = computeZoomMinimapPlacement({
        viewportW: vpW,
        viewportH: vpH,
        insets,
        photoW: currentAsset?.width ?? 0,
        photoH: currentAsset?.height ?? 0,
        fitMode: floatingCurrentFit,
        zoomScale: minimapEffectiveZoom,
        focusX: minimapFocusX,
        focusY: minimapFocusY,
        hudVisible: hudVisible && !hudEvading,
        dockPlacement: adaptiveLayout.dockPlacement,
        filmstripMode: effectiveFilmstripMode,
        metaMode: adaptiveLayout.metaMode,
        hasFacePill: deckDisplay.showFacePill && Boolean(currentAsset),
        hasResetZoomPill: isZoomedForMinimap || faceInspectState.active,
        hasTopQuickFilterRow: !isRightRail,
        hasLocalAlbumDock,
        previousCorner: prevMinimapCornerRef.current,
      });
      if (floatingMinimapPlacement.visible) {
        prevMinimapCornerRef.current = floatingMinimapPlacement.corner;
      }
      latestLayoutProbeRef.current = {
        viewportW: vpW,
        viewportH: vpH,
        dockPlacement: adaptiveLayout.dockPlacement,
        filmstripMode: effectiveFilmstripMode,
        effectiveFit: floatingCurrentFit,
        minimapPlacement: floatingMinimapPlacement,
      };
      const showFloatingMinimap =
        deckDisplay.showZoomMinimap && floatingMinimapPlacement.visible && Boolean(currentAsset);
      const mappedCurrentAssetForMinimap = currentAsset ? mapAssetUri(currentAsset) : null;

      const idxLabel =
        windowStartOffset > 0
          ? `#${progressDisplay.currentGlobalNumber}`
          : `${deckState.currentIndex + 1}/${total}`;
      const metaBriefText = currentAsset
        ? currentAsset.groupStem
          ? `${currentAsset.groupStem} · ${formatAssetMetaLine(currentAsset)}`
          : formatAssetMetaLine(currentAsset)
        : '';
      const currentTimeAnchorElapsed =
        currentAsset && activeTimeAnchor
          ? computeCalendarElapsed(
              activePhotoMetadata?.assetId === currentAsset.id
                ? activePhotoMetadata.captureTime.timestampMs || currentAsset.createdAt
                : currentAsset.createdAt,
              activeTimeAnchor,
            )
          : null;

      const compactRowShowsUndo =
        Boolean(lastHistoryEntry) &&
        deckDisplay.showUndoChip &&
        !showFullMetaBar &&
        !showLeftMetaCard;
      const showBottomCompactRow =
        !isRightRail &&
        Boolean(currentAsset) &&
        (showCollapsedFilmstripChip || showCompactMetaChip || compactRowShowsUndo);
      const showRightRailCompactRow =
        isRightRail && Boolean(currentAsset);

      const bottomStackOffset =
        insets.bottom +
        6 +
        (showBottomIsland ? 64 : 0) +
        (showBottomIsland && !isNasMode && albumDockOpen ? 76 : 0);

      const facePillBottomShift = isRightRail
        ? insets.bottom + 8
        : bottomStackOffset +
          (showHorizontalFilmstrip ? 72 : 0) +
          (showFullMetaBar ? (adaptiveLayout.showExifInBottom ? 58 : 34) : 0) +
          (showBottomCompactRow ? 34 : 0) +
          6;

      const floatingExifSummary = activePhotoMetadata
        ? [
            activePhotoMetadata.exposure.apertureDisplay,
            activePhotoMetadata.exposure.shutterDisplay,
            activePhotoMetadata.exposure.isoDisplay,
          ]
            .filter(Boolean)
            .join(' · ') || activePhotoMetadata.compactHudLine
        : '';

      const renderCompactMetaChip = () =>
        currentAsset ? (
          <LiquidGlassSurface
            overlapsPhoto={adaptiveLayout.overlapsPhoto.metaFooter}
            borderRadius={999}
            animateStyle
            style={styles.floatingCompactChipGlass}
          >
            <Pressable
              onPress={() => handleOpenPhotoInfoFromDeck(currentAsset)}
              hitSlop={4}
              accessibilityRole="button"
              accessibilityLabel="查看照片拍摄参数与位置信息"
              style={({ pressed }) => [
                styles.floatingCompactChipBtn,
                pressed && { opacity: 0.72 },
              ]}
            >
              <Text style={styles.metaIndex}>{idxLabel}</Text>
              <Text style={styles.metaDot}>·</Text>
              <Text
                style={styles.floatingCompactMetaText}
                numberOfLines={1}
                ellipsizeMode="middle"
              >
                {metaBriefText}
              </Text>
              <Ionicons name="information-circle-outline" size={14} color={AppTheme.accent} />
            </Pressable>
          </LiquidGlassSurface>
        ) : null;

      const renderCompactUndoChip = () =>
        lastHistoryEntry ? (
          <LiquidGlassSurface
            overlapsPhoto={adaptiveLayout.overlapsPhoto.metaFooter}
            borderRadius={999}
            animateStyle
            style={styles.floatingCompactUndoGlass}
          >
            <Pressable
              onPress={handleUndo}
              hitSlop={5}
              accessibilityRole="button"
              accessibilityLabel={`点此撤销：${lastActionSummary}`}
              style={({ pressed }) => [
                styles.floatingCompactUndoBtn,
                pressed && { opacity: 0.72 },
              ]}
            >
              <Ionicons name="return-up-back" size={13} color={AppTheme.accentWarm} />
              <Text style={styles.floatingUndoCornerText}>撤回</Text>
            </Pressable>
          </LiquidGlassSurface>
        ) : null;

      const renderCollapsedFilmstripPill = () => {
        if (!currentAsset) return null;
        const collapsedVertical =
          isRightRail || deckDisplay.filmstripOrientation === 'vertical';
        return (
          <LiquidGlassSurface
            overlapsPhoto={adaptiveLayout.overlapsPhoto.filmstrip}
            borderRadius={999}
            animateStyle
            style={styles.floatingFilmstripChipGlass}
          >
            <BurstFilmstrip
              currentAsset={mapAssetUri(currentAsset)}
              allAssets={allAssets.map(mapAssetUri)}
              deckAssets={deckState.assets.map(mapAssetUri)}
              currentIndex={deckState.currentIndex}
              reviewedIds={deckState.reviewedIds}
              pendingMutations={deckState.pendingMutations}
              sessionSkippedIds={deckState.sessionSkippedIds}
              showNearbyFallback={deckDisplay.filmstripMode === 'always'}
              onSelectAsset={handleFilmstripSelect}
              isNasMode={isNasMode}
              burstRestCount={burstRejectInfo.unrejectedOtherIds.length}
              onRejectRestOfBurst={handleRejectRestOfBurst}
              orientation={collapsedVertical ? 'vertical' : 'horizontal'}
              collapsed
              glass
              onToggleExpand={() => setFilmstripUserOverride('expanded')}
            />
          </LiquidGlassSurface>
        );
      };

      const renderRailToolBtn = (
        key: string,
        onPress: () => void,
        icon: React.ComponentProps<typeof Ionicons>['name'],
        color: string,
        label: string,
        extraStyle?: object,
        animStyle?: object,
      ) => {
        const isCompactRail = vpH < 520;
        const inner = (
          <Pressable
            onPress={onPress}
            hitSlop={{ top: 2, bottom: 2, left: 4, right: 4 }}
            accessibilityRole="button"
            accessibilityLabel={label}
            style={({ pressed }) => [
              styles.floatingRailBtn,
              isCompactRail && styles.floatingRailBtnCompact,
              extraStyle,
              pressed && { opacity: 0.7 },
            ]}
          >
            <Ionicons name={icon} size={isCompactRail ? 18 : 21} color={color} />
          </Pressable>
        );
        return animStyle ? (
          <Animated.View key={key} style={animStyle}>
            {inner}
          </Animated.View>
        ) : (
          <View key={key}>{inner}</View>
        );
      };

      return (
        <View style={styles.rootDark} onLayout={handleFloatingViewportLayout}>
          <Stack.Screen options={{ headerShown: false, statusBarStyle: 'light' }} />

          {/* 全屏物理画布（StyleSheet.absoluteFill） */}
          <View style={StyleSheet.absoluteFill}>
            {currentAsset ? (
              <>
                {prevAsset && (
                  <SwipeDeckCard
                    key={prevAsset.id}
                    asset={mapAssetUri(prevAsset)}
                    isTop={false}
                    deckRole="prev"
                    rejectVisualMode={deckDisplay.rejectVisualMode}
                    contentFit={floatingPrevFit}
                    stageSideInset={0}
                    stageBorderless={true}
                    showCardBadges={deckDisplay.showCardBadges}
                    topOverlayInset={insets.top + 48}
                    topOverlayLeftInset={insets.left}
                    topOverlayRightInset={insets.right}
                    bottomOverlayInset={0}
                    zoomLocked={false}
                    zoomScale={1}
                    gestureMode={gestureMode}
                    onSwipeDecision={() => {}}
                  />
                )}
                {nextAsset && (
                  <SwipeDeckCard
                    key={nextAsset.id}
                    asset={mapAssetUri(nextAsset)}
                    isTop={false}
                    deckRole="next"
                    rejectVisualMode={deckDisplay.rejectVisualMode}
                    contentFit={floatingNextFit}
                    stageSideInset={0}
                    stageBorderless={true}
                    showCardBadges={deckDisplay.showCardBadges}
                    topOverlayInset={insets.top + 48}
                    topOverlayLeftInset={insets.left}
                    topOverlayRightInset={insets.right}
                    bottomOverlayInset={0}
                    zoomLocked={false}
                    zoomScale={1}
                    gestureMode={gestureMode}
                    dragX={dragX}
                    dragY={dragY}
                    onSwipeDecision={() => {}}
                  />
                )}
                <SwipeDeckCard
                  key={currentAsset.id}
                  ref={topCardRef}
                  asset={mapAssetUri(currentAsset)}
                  isTop={true}
                  deckRole="current"
                  reviewBadge={currentReviewBadge}
                  hasEffectiveMark={currentHasEffectiveMark}
                  rejectVisualMode={deckDisplay.rejectVisualMode}
                  onUnmarkCurrent={handleUnmarkCurrent}
                  contentFit={floatingCurrentFit}
                  stageSideInset={0}
                  stageBorderless={true}
                  showCardBadges={deckDisplay.showCardBadges}
                  topOverlayInset={
                    insets.top + (hudVisible && !hudEvading ? (!isRightRail ? 88 : 48) : 8)
                  }
                  topOverlayLeftInset={insets.left}
                  topOverlayRightInset={insets.right}
                  bottomOverlayInset={0}
                  zoomLocked={deckState.zoomLocked}
                  zoomScale={deckState.zoomScale}
                  zoomLockMode={zoomLockMode}
                  detectedFaces={currentAssetFaces}
                  faceInspectActive={faceInspectState.active}
                  activeFaceIndex={faceInspectState.faceIndex}
                  heldFaceAnchor={faceInspectState.active ? trackedFaceAnchorRef.current : null}
                  manualZoomAnchor={!faceInspectState.active ? manualZoomAnchor : null}
                  gestureMode={gestureMode}
                  canStepPrev={canStepPrev}
                  canStepNext={canStepNext}
                  lockedViewportRef={lockedViewportRef}
                  dragX={dragX}
                  dragY={dragY}
                  zoomSV={zoomSV}
                  panXSV={panXSV}
                  panYSV={panYSV}
                  edgeTapExclusions={activeExclusions}
                  onCenterTap={handleToggleHudVisible}
                  onSwipeDecision={handleCardSwipeDecision}
                  onStepRelative={handleDeckStepRelative}
                  onEdgeTapFeedback={triggerEdgeTapFeedback}
                  onEnterFaceInspect={handleEnterFaceInspect}
                  onStepFace={handleStepFace}
                  onSingleFaceUpperTap={handleSingleFaceUpperTap}
                  onExitFaceInspect={handleExitFaceInspect}
                  onManualZoomChange={handleManualZoomChange}
                  onToggleManualZoomLock={handleToggleManualZoomLock}
                  nasCfg={nasCfg}
                  fotoSid={fotoSid}
                  nasSpace={activePreset?.space ?? nasSpace}
                  passphrase={nasSelectedAlbum?.passphrase}
                  pinnedSha256={pinnedFingerprint}
                  onVideoFrameCached={handleVideoFrameCached}
                />
                {renderCurrentSuspectCardBadge(
                  insets.top + (hudVisible && !hudEvading ? (!isRightRail ? 124 : 88) : 48),
                )}
                {edgeFlashElements}
                {boundaryNotice && (
                  <View
                    pointerEvents="none"
                    style={[styles.boundaryNoticePill, { top: insets.top + 60 }]}
                  >
                    <Text style={styles.boundaryNoticeText}>{boundaryNotice}</Text>
                  </View>
                )}
              </>
            ) : loading || loadingEarlier ? (
              <View
                style={[
                  styles.emptyCard,
                  {
                    marginTop: insets.top + 64,
                    marginBottom: insets.bottom + 24,
                  },
                ]}
              >
                <ActivityIndicator size="large" color={AppTheme.accentWarm} />
                <Text style={styles.emptyTitle}>正在加载目标分段</Text>
                <Text style={styles.emptyDesc}>正在从相册读取对应位置与缩略图…</Text>
              </View>
            ) : (
              <DeckCompletionSummaryCard
                model={deckCompletionModel}
                lastActionSummary={lastHistoryEntry ? lastActionSummary : undefined}
                undoCount={undoCount}
                topUndoBatchSize={topUndoBatchSize}
                loadingMore={loadingMore}
                submitting={submitting}
                onAction={handleCompletionCardAction}
                onUndo={handleUndo}
                containerStyle={{
                  marginTop: insets.top + 64,
                  marginBottom: insets.bottom + 24,
                }}
              />
            )}
          </View>

          {/* 动态零遮挡退避外层 HUD（120ms UI 线程；初始 opacity = 1 避免 LiquidGlass 挂载陷阱） */}
          <Animated.View
            pointerEvents={hudVisible && !hudEvading ? 'box-none' : 'none'}
            style={[StyleSheet.absoluteFill, styles.floatingHudLayer, hudAnimatedStyle]}
          >
            {/* 顶部极细进度线 */}
            {deckDisplay.showProgressLine && (
              <View
                pointerEvents="none"
                style={[styles.floatingProgressTrack, { top: insets.top }]}
              >
                <View
                  style={[
                    styles.slimProgressFill,
                    { width: `${Math.min(100, progressDisplay.progressRatio * 100)}%` },
                  ]}
                />
              </View>
            )}

            {/* 法则 2：顶部栏分体（左上合一胶囊 + 右上胶囊组，彻底敞开中央视野） */}
            <View
              pointerEvents="box-none"
              onLayout={(e) => {
                topOverlayMinYRef.current = e.nativeEvent.layout.y;
              }}
              style={[
                styles.floatingTopRow,
                {
                  top: insets.top + 8,
                  left: insets.left + 12,
                  right: insets.right + 12,
                },
              ]}
            >
              <LiquidGlassSurface
                overlapsPhoto={adaptiveLayout.overlapsPhoto.topHeader}
                borderRadius={999}
                animateStyle
                style={styles.floatingTopLeftGlass}
              >
                <Pressable
                  onPress={handleRequestExitDeck}
                  accessibilityRole="button"
                  accessibilityLabel="暂离并返回整理台"
                  style={({ pressed }) => [
                    styles.floatingTopLeftBtn,
                    pressed && { opacity: 0.72 },
                  ]}
                >
                  <Ionicons name="chevron-down" size={18} color={AppTheme.textPrimary} />
                  <Text style={styles.floatingTopTitle} numberOfLines={1}>
                    {activeScopeTitle}
                  </Text>
                </Pressable>
                {showTopBarModeChip && (
                  <Pressable
                    onPress={() => {
                      if (Platform.OS !== 'web') void Haptics.selectionAsync();
                      setGestureMode((m) => (m === 'four_way' ? 'phoom_up' : 'four_way'));
                      emitLocalSyncDomainEdited('photoCullPrefs');
                    }}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel="切换手势模式"
                    style={[styles.modeChip, isPhoomUp && styles.modeChipPhoom]}
                  >
                    <Text
                      style={[
                        styles.modeChipText,
                        isPhoomUp && { color: AppTheme.accentWarm },
                      ]}
                    >
                      {gestureModeLabel}
                    </Text>
                  </Pressable>
                )}
              </LiquidGlassSurface>

              <LiquidGlassContainer spacing={8} style={styles.floatingTopRightGroup}>
                {showTopBarCloudSyncPill && (
                  <LiquidGlassSurface
                    overlapsPhoto={adaptiveLayout.overlapsPhoto.topHeader}
                    borderRadius={999}
                    animateStyle
                    style={styles.floatingTopPillGlass}
                  >
                    <Pressable
                      onPress={handleCloudSyncPress}
                      accessibilityRole="button"
                      accessibilityLabel="云同步状态与快捷触发"
                      style={styles.floatingTopCloudBtn}
                    >
                      <Text
                        style={[
                          styles.cloudSyncPillText,
                          cloudSyncFailedCount > 0 && { color: AppTheme.danger },
                        ]}
                      >
                        {cloudSyncLabel}
                      </Text>
                    </Pressable>
                  </LiquidGlassSurface>
                )}
                {showTopBarZoomLockPill && (
                  <LiquidGlassSurface
                    overlapsPhoto={adaptiveLayout.overlapsPhoto.topHeader}
                    borderRadius={999}
                    animateStyle
                    style={[
                      styles.floatingTopPillGlass,
                      deckState.zoomLocked && styles.zoomLockPillActive,
                    ]}
                  >
                    <Pressable
                      onPress={handleCycleZoomLock}
                      accessibilityRole="button"
                      accessibilityLabel="切换追脸锁或固定倍率锁定"
                      style={styles.floatingTopZoomBtn}
                    >
                      <Ionicons
                        name={
                          zoomLockMode === 'face_track'
                            ? 'happy-outline'
                            : deckState.zoomLocked
                              ? 'lock-closed'
                              : 'scan'
                        }
                        size={13}
                        color={deckState.zoomLocked ? '#090D14' : AppTheme.textPrimary}
                      />
                      {zoomLockMode === 'face_track' ? (
                        <Text style={styles.zoomLockText}>追脸锁</Text>
                      ) : (
                        deckState.zoomLocked && (
                          <Text style={styles.zoomLockText}>
                            {deckState.zoomScale.toFixed(1)}x
                          </Text>
                        )
                      )}
                    </Pressable>
                  </LiquidGlassSurface>
                )}
                {deckDisplay.showTopProgressChip && (
                  <LiquidGlassSurface
                    overlapsPhoto={adaptiveLayout.overlapsPhoto.topHeader}
                    borderRadius={999}
                    animateStyle
                    style={[styles.floatingTopPillGlass, styles.floatingProgressPillGlass]}
                  >
                    <Pressable
                      onPress={() => {
                        if (Platform.OS !== 'web') void Haptics.selectionAsync();
                        setProgressGridOpen(true);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`打开全屏缩略图进度定位，${topPositionPillModel.accessibilityLabel}`}
                      style={({ pressed }) => [
                        styles.floatingProgressBtn,
                        pressed && { opacity: 0.78 },
                      ]}
                    >
                      <Ionicons name="grid-outline" size={12} color="#FFD166" />
                      <Text style={styles.deckProgressChipText} numberOfLines={1}>
                        {topPositionPillModel.positionText}
                      </Text>
                      {topPositionPillModel.subLabel && (
                        <>
                          <View style={styles.deckProgressChipSep} />
                          <Text style={styles.deckProgressChipAnnotated} numberOfLines={1}>
                            {topPositionPillModel.subLabel}
                          </Text>
                        </>
                      )}
                    </Pressable>
                  </LiquidGlassSurface>
                )}
                {showTopBarHelpBtn && (
                  <LiquidGlassSurface
                    overlapsPhoto={adaptiveLayout.overlapsPhoto.topHeader}
                    borderRadius={999}
                    animateStyle
                    style={styles.floatingTopPillGlass}
                  >
                    <Pressable
                      onPress={handleOpenDeckGuideDirect}
                      accessibilityRole="button"
                      accessibilityLabel="手势与键盘快捷键说明 (?)"
                      style={({ pressed }) => [
                        styles.floatingSettingsBtn,
                        pressed && { opacity: 0.72 },
                      ]}
                    >
                      <Ionicons name="help-circle-outline" size={18} color={AppTheme.textPrimary} />
                    </Pressable>
                  </LiquidGlassSurface>
                )}
                <LiquidGlassSurface
                  overlapsPhoto={adaptiveLayout.overlapsPhoto.topHeader}
                  borderRadius={999}
                  animateStyle
                  style={[
                    styles.floatingTopPillGlass,
                    displaySheetOpen && styles.displayOptionsBtnActive,
                  ]}
                >
                  <Pressable
                    onPress={() => {
                      if (Platform.OS !== 'web') void Haptics.selectionAsync();
                      setDisplaySheetOpen(true);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel="显示与布局"
                    style={({ pressed }) => [
                      styles.floatingSettingsBtn,
                      pressed && { opacity: 0.72 },
                    ]}
                  >
                    <Ionicons
                      name="options-outline"
                      size={18}
                      color={displaySheetOpen ? AppTheme.accentWarm : AppTheme.textPrimary}
                    />
                  </Pressable>
                </LiquidGlassSurface>
              </LiquidGlassContainer>
            </View>

            {/* 居中续审提示胶囊（4.5s 或游标移动 1 张自动退场）与云同步自动跳转提示 + 快筛空状态提示 */}
            {(showResumeBanner || showCloudAutoJumpBanner || remoteScopeSwitchOffer || quickFilterEmptyMatchCount) && (
              <View
                pointerEvents="box-none"
                style={[
                  styles.floatingBannerStack,
                  {
                    top: insets.top + (isRightRail ? 56 : 86),
                    left: insets.left + 12,
                    right: insets.right + 12,
                  },
                ]}
              >
                {renderEmptyQuickFilterBanner()}
                {showResumeBanner && (
                  <LiquidGlassSurface
                    overlapsPhoto={adaptiveLayout.overlapsPhoto.topHeader}
                    borderRadius={999}
                    animateStyle
                    style={styles.floatingResumeGlass}
                  >
                    <View style={styles.floatingResumeInner}>
                      <Ionicons name="bookmark" size={13} color={AppTheme.accentWarm} />
                      <Text style={styles.floatingResumeText} numberOfLines={1}>
                        {resumedBannerText}
                      </Text>
                      <Pressable
                        onPress={() => {
                          if (Platform.OS !== 'web') void Haptics.selectionAsync();
                          setProgressGridOpen(true);
                        }}
                        hitSlop={6}
                        style={styles.resumedResetBtn}
                      >
                        <Text style={styles.resumedResetText}>定位</Text>
                      </Pressable>
                      <Pressable
                        onPress={handleResetToFirstPhoto}
                        hitSlop={6}
                        style={styles.resumedResetBtn}
                      >
                        <Text style={styles.resumedResetText}>首张</Text>
                      </Pressable>
                      <Pressable
                        onPress={() => setResumedBannerText(null)}
                        hitSlop={8}
                        accessibilityLabel="关闭续审提示"
                      >
                        <Ionicons name="close" size={14} color={AppTheme.textSecondary} />
                      </Pressable>
                    </View>
                  </LiquidGlassSurface>
                )}
                {showCloudAutoJumpBanner && cloudAutoJumpBanner && (
                  <LiquidGlassSurface
                    overlapsPhoto={adaptiveLayout.overlapsPhoto.topHeader}
                    borderRadius={16}
                    animateStyle
                    style={styles.floatingAutoJumpGlass}
                  >
                    <View style={styles.floatingAutoJumpInner}>
                      <Ionicons name="sync-circle" size={15} color={AppTheme.accent} />
                      <Text style={styles.cloudAutoJumpText} numberOfLines={2}>
                        {`已同步至 ${cloudAutoJumpBanner.deviceLabel} 最新进度（${cloudAutoJumpBanner.targetIndex + 1}/${cloudAutoJumpBanner.totalCount}）`}
                      </Text>
                      <Pressable
                        onPress={handleUndoCloudAutoJump}
                        hitSlop={6}
                        accessibilityRole="button"
                        accessibilityLabel="撤回原位置"
                        style={styles.cloudAutoJumpUndoBtn}
                      >
                        <Text style={styles.cloudAutoJumpUndoText}>撤回</Text>
                      </Pressable>
                      <Pressable
                        onPress={() => {
                          if (cloudAutoJumpTimerRef.current) {
                            clearTimeout(cloudAutoJumpTimerRef.current);
                            cloudAutoJumpTimerRef.current = null;
                          }
                          setCloudAutoJumpBanner(null);
                        }}
                        hitSlop={8}
                        accessibilityLabel="关闭自动同步提示"
                      >
                        <Ionicons name="close" size={14} color={AppTheme.textSecondary} />
                      </Pressable>
                    </View>
                  </LiquidGlassSurface>
                )}
                {remoteScopeSwitchOffer && (
                  <LiquidGlassSurface
                    overlapsPhoto={adaptiveLayout.overlapsPhoto.topHeader}
                    borderRadius={16}
                    animateStyle
                    style={styles.floatingAutoJumpGlass}
                  >
                    <View style={styles.floatingAutoJumpInner}>
                      <Ionicons name="swap-horizontal" size={15} color={AppTheme.accentWarm} />
                      <Text style={styles.cloudAutoJumpText} numberOfLines={2}>
                        {`${remoteScopeSwitchOffer.deviceLabel} 已切至${remoteScopeSwitchOffer.label}`}
                      </Text>
                      <Pressable
                        onPress={() =>
                          applyRemoteSessionToLocal(remoteScopeSwitchOffer, cameraPresets, {
                            switchToHome: true,
                          })
                        }
                        hitSlop={6}
                        accessibilityRole="button"
                        accessibilityLabel="跟随切换评审范围"
                        style={styles.cloudAutoJumpUndoBtn}
                      >
                        <Text style={styles.cloudAutoJumpUndoText}>跟随</Text>
                      </Pressable>
                      <Pressable
                        onPress={() => setRemoteScopeSwitchOffer(null)}
                        hitSlop={8}
                        accessibilityLabel="忽略切换提示"
                      >
                        <Ionicons name="close" size={14} color={AppTheme.textSecondary} />
                      </Pressable>
                    </View>
                  </LiquidGlassSurface>
                )}
              </View>
            )}

            {/* 竖屏悬浮快筛胶囊（顶部左侧独立一行，避开右上进度与底部主控坞） */}
            {!isRightRail && currentAsset && (
              <View
                pointerEvents="box-none"
                style={[
                  styles.floatingQuickFilterRow,
                  {
                    top: insets.top + 54,
                    left: insets.left + 12,
                  },
                ]}
              >
                {renderQuickFilterPill(true)}
                {renderQualitySuspectPill()}
              </View>
            )}

            {/* 左侧垂直胶片列（横屏默认常驻纵向表，或用户强制固定纵向） */}
            {showVerticalFilmstrip && currentAsset && (
              <View
                pointerEvents="box-none"
                style={[
                  styles.floatingLeftRailWrap,
                  {
                    left: insets.left + 10,
                    top: insets.top + 60,
                    bottom:
                      insets.bottom +
                      (showLeftMetaCard ? 124 : showRightRailCompactRow ? 46 : 16),
                  },
                ]}
              >
                <LiquidGlassSurface
                  overlapsPhoto={adaptiveLayout.overlapsPhoto.filmstrip}
                  borderRadius={18}
                  animateStyle
                  style={styles.floatingVerticalFilmstripGlass}
                >
                  <BurstFilmstrip
                    currentAsset={mapAssetUri(currentAsset)}
                    allAssets={allAssets.map(mapAssetUri)}
                    deckAssets={deckState.assets.map(mapAssetUri)}
                    currentIndex={deckState.currentIndex}
                    reviewedIds={deckState.reviewedIds}
                    pendingMutations={deckState.pendingMutations}
                    sessionSkippedIds={deckState.sessionSkippedIds}
                    showNearbyFallback={deckDisplay.filmstripMode === 'always'}
                    onSelectAsset={handleFilmstripSelect}
                    isNasMode={isNasMode}
                    burstRestCount={burstRejectInfo.unrejectedOtherIds.length}
                    onRejectRestOfBurst={handleRejectRestOfBurst}
                    orientation="vertical"
                    glass
                    maxHeight={Math.max(
                      150,
                      vpH -
                        insets.top -
                        insets.bottom -
                        (showLeftMetaCard ? 190 : showRightRailCompactRow ? 112 : 82),
                    )}
                    showCollapseAction={true}
                    collapseLabel="收起"
                    onToggleExpand={() => setFilmstripUserOverride('collapsed')}
                  />
                </LiquidGlassSurface>
              </View>
            )}

            {/* right_rail 模式：左侧黑边参数微卡 */}
            {showLeftMetaCard && currentAsset && (
              <View
                pointerEvents="box-none"
                style={[
                  styles.floatingLeftMetaCardWrap,
                  {
                    left: insets.left + 10,
                    bottom: insets.bottom + 8,
                  },
                ]}
              >
                <LiquidGlassSurface
                  overlapsPhoto={adaptiveLayout.overlapsPhoto.metaFooter}
                  borderRadius={18}
                  animateStyle
                  style={styles.floatingLeftMetaCardGlass}
                >
                  {activeTimeAnchor && currentTimeAnchorElapsed ? (
                    <TimeAnchorBadge
                      anchor={activeTimeAnchor}
                      elapsed={currentTimeAnchorElapsed}
                      overYearMode={timeAnchorConfig.overYearMode}
                      displayMode={timeAnchorConfig.displayMode}
                      variant="card"
                      onToggleDisplayMode={handleToggleTimeAnchorDisplayMode}
                    />
                  ) : null}
                  <Pressable
                    onPress={() => handleOpenPhotoInfoFromDeck(currentAsset)}
                    accessibilityRole="button"
                    accessibilityLabel="查看照片拍摄参数与位置信息"
                    style={styles.floatingLeftMetaCardHeader}
                  >
                    <Text style={styles.metaIndex}>{idxLabel}</Text>
                    <Ionicons
                      name="information-circle-outline"
                      size={14}
                      color={AppTheme.accent}
                    />
                  </Pressable>
                  <Text
                    style={styles.floatingLeftMetaText}
                    numberOfLines={2}
                    ellipsizeMode="middle"
                  >
                    {metaBriefText}
                  </Text>
                  {adaptiveLayout.showExifInLeftRail && (
                    <Text style={styles.floatingLeftExifText} numberOfLines={2}>
                      {photoInfoLoading && !activePhotoMetadata
                        ? 'EXIF 读取中…'
                        : floatingExifSummary || '暂无 EXIF'}
                    </Text>
                  )}
                  {lastHistoryEntry && deckDisplay.showUndoChip && (
                    <Pressable
                      onPress={handleUndo}
                      hitSlop={4}
                      accessibilityRole="button"
                      accessibilityLabel={`点此撤销：${lastActionSummary}`}
                      style={styles.floatingLeftUndoBtn}
                    >
                      <Ionicons name="return-up-back" size={12} color={AppTheme.accentWarm} />
                      <Text style={styles.floatingLeftUndoText} numberOfLines={1}>
                        撤回
                      </Text>
                    </Pressable>
                  )}
                </LiquidGlassSurface>
              </View>
            )}

            {/* right_rail 模式：左下角紧凑微胶囊行 */}
            {showRightRailCompactRow && (
              <View
                pointerEvents="box-none"
                style={[
                  styles.floatingBottomLeftCompactRow,
                  {
                    left: insets.left + 10,
                    bottom:
                      insets.bottom +
                      (showLeftMetaCard
                        ? (adaptiveLayout.showExifInLeftRail ? 136 : 112) +
                          (currentTimeAnchorElapsed ? 38 : 0)
                        : showHorizontalFilmstrip
                          ? 78
                          : 8),
                    maxWidth: Math.max(200, vpW - insets.left - insets.right - RIGHT_RAIL_WIDTH - 36),
                  },
                ]}
              >
                {showCollapsedFilmstripChip && renderCollapsedFilmstripPill()}
                {renderQuickFilterPill(true)}
                {renderQualitySuspectPill()}
                {showCompactMetaChip && renderCompactMetaChip()}
                {compactRowShowsUndo && renderCompactUndoChip()}
              </View>
            )}

            {/* right_rail 模式：右侧边缘垂直居中拇指轨 */}
            {showRightRailDock && (
              <View
                pointerEvents="box-none"
                style={[
                  styles.floatingRightRailWrap,
                  {
                    right: insets.right + 10,
                    width: RIGHT_RAIL_WIDTH,
                    top: insets.top + 60,
                    bottom: insets.bottom + 16,
                  },
                ]}
              >
                <LiquidGlassSurface
                  overlapsPhoto={adaptiveLayout.overlapsPhoto.rightRail}
                  borderRadius={28}
                  animateStyle
                  style={styles.floatingRightRailGlass}
                >
                  {renderRailToolBtn(
                    'exit',
                    handleRequestExitDeck,
                    'chevron-down-circle-outline',
                    AppTheme.textSecondary,
                    '暂离并返回',
                  )}
                  {!isNasMode &&
                    renderRailToolBtn(
                      'albums',
                      () => {
                        if (Platform.OS !== 'web') void Haptics.selectionAsync();
                        setAlbumDockOpen((v) => !v);
                      },
                      albumDockOpen ? 'albums' : 'albums-outline',
                      albumDockOpen ? AppTheme.accentWarm : AppTheme.textSecondary,
                      '展开或收起相册栏',
                    )}
                  {renderRailToolBtn(
                    'trash',
                    () => handleDockDecisionPress('trash', isTrashActive),
                    isTrashActive
                      ? isPhoomUp && !isNasMode
                        ? 'trash'
                        : 'close-circle'
                      : isPhoomUp && !isNasMode
                        ? 'trash-outline'
                        : 'close-circle-outline',
                    isTrashActive ? '#FFFFFF' : AppTheme.danger,
                    isTrashActive
                      ? `${isNasMode ? '1★ 淘汰' : '待删'}（再点取消）`
                      : isNasMode
                        ? '1★ 淘汰'
                        : '待删',
                    isTrashActive ? styles.toolItemTrashActive : undefined,
                    trashBtnAnim,
                  )}
                  {!isPhoomUp &&
                    renderRailToolBtn(
                      'skip',
                      () => handleDockDecisionPress('skip', isSkipActive),
                      isSkipActive ? 'arrow-down-circle' : 'arrow-down-circle-outline',
                      isSkipActive ? '#FFFFFF' : AppTheme.textSecondary,
                      isSkipActive ? '跳过（再点取消）' : '仅本轮跳过',
                      isSkipActive ? styles.toolItemSkipActive : undefined,
                      skipBtnAnim,
                    )}
                  {!isPhoomUp &&
                    renderRailToolBtn(
                      'keep',
                      () => handleDockDecisionPress('keep', isKeepActive),
                      isKeepActive ? 'checkmark-circle' : 'checkmark-circle-outline',
                      AppTheme.success,
                      isKeepActive
                        ? `${isNasMode ? '3★ 入库' : '保留'}（再点取消）`
                        : isNasMode
                          ? '3★ 入库'
                          : '保留',
                      isKeepActive ? styles.toolItemKeepActive : undefined,
                      keepBtnAnim,
                    )}
                  {isNasMode &&
                    renderRailToolBtn(
                      'fourstar',
                      handleFourStarPress,
                      isFourStarActive ? 'sparkles' : 'sparkles-outline',
                      AppTheme.accent,
                      isFourStarActive ? '4★ 优选（再点取消）' : '4★ 优选',
                      isFourStarActive ? styles.toolItemFourStarActive : styles.floatingRailFourStar,
                    )}
                  {renderRailToolBtn(
                    'favorite',
                    () => handleDockDecisionPress('favorite', isFavActive),
                    isFavActive
                      ? isPhoomUp && !isNasMode
                        ? 'heart'
                        : 'star'
                      : isPhoomUp && !isNasMode
                        ? 'heart-outline'
                        : 'star-outline',
                    AppTheme.accentWarm,
                    isFavActive
                      ? `${isNasMode ? '5★ 精选' : '精选'}（再点取消）`
                      : isNasMode
                        ? '5★ 精选'
                        : '精选',
                    isFavActive ? styles.toolItemFavActive : undefined,
                    favBtnAnim,
                  )}
                  <Pressable
                    onPress={() => {
                      setReviewReturnView('deck');
                      setViewMode('review');
                    }}
                    onLongPress={() => {
                      if (pendingItems.length > 0) {
                        if (Platform.OS !== 'web') {
                          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                        }
                        setExitSheetOpen(true);
                      }
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={exitQueuePillModel.accessibilityLabel}
                    style={({ pressed }) => [
                      styles.floatingRailPendingBtn,
                      exitQueueToneStyle,
                      pressed && { opacity: 0.72 },
                    ]}
                  >
                    <Ionicons
                      name={exitQueueIconName}
                      size={14}
                      color={exitQueueToneColor}
                    />
                    <Text style={styles.floatingRailPendingCount} numberOfLines={1}>
                      {isNasMode ? currentAnnotatedCount : pendingItems.length}
                    </Text>
                  </Pressable>
                </LiquidGlassSurface>
              </View>
            )}

            {/* right_rail 模式：本地相册快捷坞 */}
            {isRightRail && !isNasMode && albumDockOpen && currentAsset && (
              <View
                pointerEvents="box-none"
                style={[
                  styles.floatingRightRailAlbumDockWrap,
                  {
                    bottom: insets.bottom + 8,
                    left: insets.left + 150,
                    right: insets.right + RIGHT_RAIL_WIDTH + 22,
                  },
                ]}
              >
                <LiquidGlassSurface
                  overlapsPhoto={adaptiveLayout.overlapsPhoto.metaFooter}
                  borderRadius={16}
                  animateStyle
                >
                  <QuickTagDock
                    capsules={activeCapsules}
                    allowCreateAlbum={true}
                    onPressCapsule={handleCapsulePress}
                    onCreateAlbum={handleAddAlbumCapsule}
                  />
                </LiquidGlassSurface>
              </View>
            )}

            {/* right_rail 模式强制横向胶片条：底部居中并避开右轨按钮 */}
            {isRightRail && showHorizontalFilmstrip && currentAsset && (
              <View
                pointerEvents="box-none"
                style={[
                  styles.floatingBottomStack,
                  {
                    bottom: insets.bottom + 8,
                    left: insets.left + (showLeftMetaCard ? 150 : 12),
                    right: insets.right + RIGHT_RAIL_WIDTH + 18,
                  },
                ]}
              >
                <View
                  pointerEvents="box-none"
                  style={[
                    styles.floatingBottomStackInner,
                    {
                      maxWidth: Math.min(
                        520,
                        Math.max(
                          180,
                          vpW -
                            insets.left -
                            insets.right -
                            RIGHT_RAIL_WIDTH -
                            (showLeftMetaCard ? 174 : 36),
                        ),
                      ),
                    },
                  ]}
                >
                  <LiquidGlassSurface
                    overlapsPhoto={adaptiveLayout.overlapsPhoto.filmstrip}
                    borderRadius={18}
                    animateStyle
                    style={styles.floatingFilmstripGlass}
                  >
                    <BurstFilmstrip
                      currentAsset={mapAssetUri(currentAsset)}
                      allAssets={allAssets.map(mapAssetUri)}
                      deckAssets={deckState.assets.map(mapAssetUri)}
                      currentIndex={deckState.currentIndex}
                      reviewedIds={deckState.reviewedIds}
                      pendingMutations={deckState.pendingMutations}
                      sessionSkippedIds={deckState.sessionSkippedIds}
                      showNearbyFallback={deckDisplay.filmstripMode === 'always'}
                      onSelectAsset={handleFilmstripSelect}
                      isNasMode={isNasMode}
                      burstRestCount={burstRejectInfo.unrejectedOtherIds.length}
                      onRejectRestOfBurst={handleRejectRestOfBurst}
                      orientation="horizontal"
                      glass
                      showCollapseAction={true}
                      collapseLabel="收起"
                      onToggleExpand={() => setFilmstripUserOverride('collapsed')}
                    />
                  </LiquidGlassSurface>
                </View>
              </View>
            )}

            {/* bottom_island 模式：统一垂直堆叠列（彻底杜绝胶片条 / 元数据 / 相册栏 / 底岛重叠） */}
            {!isRightRail &&
              currentAsset &&
              (showBottomIsland ||
                showHorizontalFilmstrip ||
                showFullMetaBar ||
                showBottomCompactRow) && (
                <View
                  pointerEvents="box-none"
                  style={[
                    styles.floatingBottomDockOuter,
                    {
                      bottom: insets.bottom + 6,
                      left: insets.left + 12,
                      right: insets.right + 12,
                    },
                  ]}
                >
                  <View
                    pointerEvents="box-none"
                    style={[
                      styles.floatingBottomDockInner,
                      { maxWidth: adaptiveLayout.dockWidth },
                    ]}
                  >
                    {showBottomCompactRow && (
                      <View pointerEvents="box-none" style={styles.floatingCompactRow}>
                        {showCollapsedFilmstripChip && renderCollapsedFilmstripPill()}
                        {showCompactMetaChip && activeTimeAnchor && currentTimeAnchorElapsed ? (
                          <TimeAnchorBadge
                            anchor={activeTimeAnchor}
                            elapsed={currentTimeAnchorElapsed}
                            overYearMode={timeAnchorConfig.overYearMode}
                            displayMode={timeAnchorConfig.displayMode}
                            variant="compact"
                            onToggleDisplayMode={handleToggleTimeAnchorDisplayMode}
                          />
                        ) : null}
                        {showCompactMetaChip && renderCompactMetaChip()}
                        {compactRowShowsUndo && renderCompactUndoChip()}
                      </View>
                    )}

                    {showFullMetaBar && (
                      <LiquidGlassSurface
                        overlapsPhoto={adaptiveLayout.overlapsPhoto.metaFooter}
                        borderRadius={16}
                        animateStyle
                        style={styles.floatingMetaFullGlass}
                      >
                        <View style={styles.floatingMetaFullRow}>
                          {activeTimeAnchor && currentTimeAnchorElapsed ? (
                            <TimeAnchorBadge
                              anchor={activeTimeAnchor}
                              elapsed={currentTimeAnchorElapsed}
                              overYearMode={timeAnchorConfig.overYearMode}
                              displayMode={timeAnchorConfig.displayMode}
                              variant="default"
                              onToggleDisplayMode={handleToggleTimeAnchorDisplayMode}
                            />
                          ) : null}
                          <Pressable
                            onPress={() => handleOpenPhotoInfoFromDeck(currentAsset)}
                            hitSlop={4}
                            accessibilityRole="button"
                            accessibilityLabel="查看照片拍摄参数与位置信息"
                            style={({ pressed }) => [
                              styles.stageMetaCol,
                              pressed && { opacity: 0.72 },
                            ]}
                          >
                            <Text style={styles.metaIndex}>{idxLabel}</Text>
                            <Text style={styles.metaDot}>·</Text>
                            <Text
                              style={styles.metaDetail}
                              numberOfLines={1}
                              ellipsizeMode="middle"
                            >
                              {metaBriefText}
                            </Text>
                            <View style={styles.stageInfoBadge}>
                              <Ionicons
                                name="information-circle-outline"
                                size={14}
                                color={AppTheme.accent}
                              />
                            </View>
                          </Pressable>
                          {lastHistoryEntry && deckDisplay.showUndoChip && (
                            <Animated.View style={undoPillAnimStyle}>
                              <Pressable
                                onPress={handleUndo}
                                hitSlop={{ top: 4, bottom: 4, left: 6, right: 6 }}
                                accessibilityRole="button"
                                accessibilityLabel={`点此撤销：${lastActionSummary}`}
                                style={({ pressed }) => [
                                  styles.floatingMetaUndoPill,
                                  pressed && { opacity: 0.75 },
                                ]}
                              >
                                <Ionicons
                                  name="return-up-back"
                                  size={13}
                                  color={AppTheme.accentWarm}
                                />
                                <Text style={styles.undoPromptCta}>撤回</Text>
                              </Pressable>
                            </Animated.View>
                          )}
                        </View>
                        {adaptiveLayout.showExifInBottom && (
                          <PinnedExifHudStrip
                            metadata={activePhotoMetadata}
                            loading={photoInfoLoading}
                            onPress={() => handleOpenPhotoInfoFromDeck(currentAsset)}
                          />
                        )}
                      </LiquidGlassSurface>
                    )}

                    {showHorizontalFilmstrip && (
                      <LiquidGlassSurface
                        overlapsPhoto={adaptiveLayout.overlapsPhoto.filmstrip}
                        borderRadius={18}
                        animateStyle
                        style={styles.floatingFilmstripGlass}
                      >
                        <BurstFilmstrip
                          currentAsset={mapAssetUri(currentAsset)}
                          allAssets={allAssets.map(mapAssetUri)}
                          deckAssets={deckState.assets.map(mapAssetUri)}
                          currentIndex={deckState.currentIndex}
                          reviewedIds={deckState.reviewedIds}
                          pendingMutations={deckState.pendingMutations}
                          sessionSkippedIds={deckState.sessionSkippedIds}
                          showNearbyFallback={deckDisplay.filmstripMode === 'always'}
                          onSelectAsset={handleFilmstripSelect}
                          isNasMode={isNasMode}
                          burstRestCount={burstRejectInfo.unrejectedOtherIds.length}
                          onRejectRestOfBurst={handleRejectRestOfBurst}
                          orientation="horizontal"
                          glass
                          showCollapseAction={true}
                          collapseLabel="收起"
                          onToggleExpand={() => setFilmstripUserOverride('collapsed')}
                        />
                      </LiquidGlassSurface>
                    )}

                    {showBottomIsland && !isNasMode && albumDockOpen && (
                      <LiquidGlassSurface
                        overlapsPhoto={adaptiveLayout.overlapsPhoto.bottomDock}
                        borderRadius={16}
                        animateStyle
                        style={[styles.floatingAlbumDockGlass, { paddingHorizontal: 4, paddingVertical: 2 }]}
                      >
                        <QuickTagDock
                          capsules={activeCapsules}
                          allowCreateAlbum={true}
                          onPressCapsule={handleCapsulePress}
                          onCreateAlbum={handleAddAlbumCapsule}
                        />
                      </LiquidGlassSurface>
                    )}

                    {showBottomIsland && (() => {
                      const effectiveDockWidth = Math.min(
                        adaptiveLayout.dockWidth,
                        vpW - insets.left - insets.right - 24,
                      );
                      const floatingCompactLabels =
                        isIconsOnlyDock || effectiveDockWidth < 336;
                      return (
                      <LiquidGlassSurface
                        overlapsPhoto={adaptiveLayout.overlapsPhoto.bottomDock}
                        borderRadius={28}
                        animateStyle
                        style={styles.floatingBottomIslandGlass}
                      >
                    <View
                      style={[
                        styles.phoomToolbar,
                        styles.floatingIslandToolbar,
                        floatingCompactLabels && styles.phoomToolbarCompact,
                      ]}
                    >
                      <View style={styles.toolbarLeft}>
                        <Pressable
                          onPress={handleRequestExitDeck}
                          hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                          accessibilityRole="button"
                          accessibilityLabel="暂离并返回"
                          style={[styles.toolItem, floatingCompactLabels && styles.toolItemCompact]}
                        >
                          <Ionicons
                            name="chevron-down-circle-outline"
                            size={20}
                            color={AppTheme.textSecondary}
                          />
                          {!floatingCompactLabels && (
                            <Text
                              style={styles.toolLabel}
                              numberOfLines={1}
                              adjustsFontSizeToFit
                              minimumFontScale={0.78}
                            >
                              暂离
                            </Text>
                          )}
                        </Pressable>

                        {!isNasMode && (
                          <Pressable
                            onPress={() => {
                              if (Platform.OS !== 'web') void Haptics.selectionAsync();
                              setAlbumDockOpen((v) => !v);
                            }}
                            hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                            accessibilityRole="button"
                            accessibilityLabel="展开或收起相册栏"
                            style={[styles.toolItem, floatingCompactLabels && styles.toolItemCompact]}
                          >
                            <Ionicons
                              name={albumDockOpen ? 'albums' : 'albums-outline'}
                              size={20}
                              color={albumDockOpen ? AppTheme.accentWarm : AppTheme.textSecondary}
                            />
                            {!floatingCompactLabels && (
                              <Text
                                style={[
                                  styles.toolLabel,
                                  albumDockOpen && { color: AppTheme.accentWarm },
                                ]}
                                numberOfLines={1}
                                adjustsFontSizeToFit
                                minimumFontScale={0.78}
                              >
                                相册
                              </Text>
                            )}
                          </Pressable>
                        )}

                        {isPhoomUp ? (
                          <>
                            <Animated.View style={[styles.toolItemSlot, trashBtnAnim]}>
                              <Pressable
                                onPress={() => handleDockDecisionPress('trash', isTrashActive)}
                                hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                                accessibilityRole="button"
                                accessibilityState={{ selected: isTrashActive }}
                                accessibilityLabel={
                                  isTrashActive
                                    ? `${isNasMode ? '1★ 淘汰' : '待删'}（已选中，再点取消）`
                                    : isNasMode
                                      ? '1★ 淘汰'
                                      : '待删'
                                }
                                style={[
                                  styles.toolItem,
                                  floatingCompactLabels && styles.toolItemCompact,
                                  isTrashActive && styles.toolItemTrashActive,
                                ]}
                              >
                                <Ionicons
                                  name={
                                    isTrashActive
                                      ? isNasMode
                                        ? 'close-circle'
                                        : 'trash'
                                      : isNasMode
                                        ? 'close-circle-outline'
                                        : 'trash-outline'
                                  }
                                  size={20}
                                  color={isTrashActive ? '#FFFFFF' : AppTheme.danger}
                                />
                                {!floatingCompactLabels && (
                                  <Text
                                    style={[
                                      styles.toolLabel,
                                      { color: isTrashActive ? '#FFFFFF' : AppTheme.danger },
                                      isTrashActive && styles.toolLabelActive,
                                    ]}
                                    numberOfLines={1}
                                    adjustsFontSizeToFit
                                    minimumFontScale={0.75}
                                  >
                                    {isNasMode ? '1★淘汰' : '待删'}
                                  </Text>
                                )}
                              </Pressable>
                            </Animated.View>

                            {isNasMode && (
                              <Pressable
                                onPress={handleFourStarPress}
                                hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                                accessibilityRole="button"
                                accessibilityState={{ selected: isFourStarActive }}
                                accessibilityLabel={
                                  isFourStarActive ? '4★ 优选（已选中，再点取消）' : '4★ 优选'
                                }
                                style={[
                                  styles.toolItem,
                                  styles.fourStarToolItem,
                                  floatingCompactLabels && styles.toolItemCompact,
                                  isFourStarActive && styles.toolItemFourStarActive,
                                ]}
                              >
                                <Ionicons
                                  name={isFourStarActive ? 'sparkles' : 'sparkles-outline'}
                                  size={19}
                                  color={isFourStarActive ? '#FFFFFF' : AppTheme.accent}
                                />
                                {!floatingCompactLabels && (
                                  <Text
                                    style={[
                                      styles.toolLabel,
                                      { color: isFourStarActive ? '#FFFFFF' : AppTheme.accent },
                                      isFourStarActive && styles.toolLabelActive,
                                    ]}
                                    numberOfLines={1}
                                    adjustsFontSizeToFit
                                    minimumFontScale={0.75}
                                  >
                                    4★优选
                                  </Text>
                                )}
                              </Pressable>
                            )}

                            <Animated.View style={[styles.toolItemSlot, favBtnAnim]}>
                              <Pressable
                                onPress={() => handleDockDecisionPress('favorite', isFavActive)}
                                hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                                accessibilityRole="button"
                                accessibilityState={{ selected: isFavActive }}
                                accessibilityLabel={
                                  isFavActive
                                    ? `${isNasMode ? '5★ 精选' : '收藏精选'}（已选中，再点取消）`
                                    : isNasMode
                                      ? '5★ 精选'
                                      : '收藏精选'
                                }
                                style={[
                                  styles.toolItem,
                                  floatingCompactLabels && styles.toolItemCompact,
                                  isFavActive && styles.toolItemFavActive,
                                ]}
                              >
                                <Ionicons
                                  name={
                                    isFavActive
                                      ? isNasMode
                                        ? 'star'
                                        : 'heart'
                                      : isNasMode
                                        ? 'star-outline'
                                        : 'heart-outline'
                                  }
                                  size={20}
                                  color={AppTheme.accentWarm}
                                />
                                {!floatingCompactLabels && (
                                  <Text
                                    style={[
                                      styles.toolLabel,
                                      { color: AppTheme.accentWarm },
                                      isFavActive && styles.toolLabelActive,
                                    ]}
                                    numberOfLines={1}
                                    adjustsFontSizeToFit
                                    minimumFontScale={0.75}
                                  >
                                    {isNasMode ? '5★精选' : '精选'}
                                  </Text>
                                )}
                              </Pressable>
                            </Animated.View>
                          </>
                        ) : (
                          <>
                            <Animated.View style={[styles.toolItemSlot, trashBtnAnim]}>
                              <Pressable
                                onPress={() => handleDockDecisionPress('trash', isTrashActive)}
                                hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                                accessibilityRole="button"
                                accessibilityState={{ selected: isTrashActive }}
                                accessibilityLabel={
                                  isTrashActive
                                    ? `${isNasMode ? '1★ 淘汰' : '待删'}（已选中，再点取消）`
                                    : isNasMode
                                      ? '1★ 淘汰'
                                      : '待删'
                                }
                                style={[
                                  styles.toolItem,
                                  floatingCompactLabels && styles.toolItemCompact,
                                  isTrashActive && styles.toolItemTrashActive,
                                ]}
                              >
                                <Ionicons
                                  name={isTrashActive ? 'close-circle' : 'close-circle-outline'}
                                  size={20}
                                  color={isTrashActive ? '#FFFFFF' : AppTheme.danger}
                                />
                                {!floatingCompactLabels && (
                                  <Text
                                    style={[
                                      styles.toolLabel,
                                      { color: isTrashActive ? '#FFFFFF' : AppTheme.danger },
                                      isTrashActive && styles.toolLabelActive,
                                    ]}
                                    numberOfLines={1}
                                    adjustsFontSizeToFit
                                    minimumFontScale={0.75}
                                  >
                                    {isNasMode ? '1★淘汰' : '待删'}
                                  </Text>
                                )}
                              </Pressable>
                            </Animated.View>

                            <Animated.View style={[styles.toolItemSlot, skipBtnAnim]}>
                              <Pressable
                                onPress={() => handleDockDecisionPress('skip', isSkipActive)}
                                hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                                accessibilityRole="button"
                                accessibilityState={{ selected: isSkipActive }}
                                accessibilityLabel={
                                  isSkipActive ? '跳过（已选中，再点取消）' : '仅本轮跳过'
                                }
                                style={[
                                  styles.toolItem,
                                  floatingCompactLabels && styles.toolItemCompact,
                                  isSkipActive && styles.toolItemSkipActive,
                                ]}
                              >
                                <Ionicons
                                  name={
                                    isSkipActive
                                      ? 'arrow-down-circle'
                                      : 'arrow-down-circle-outline'
                                  }
                                  size={19}
                                  color={isSkipActive ? '#FFFFFF' : AppTheme.textSecondary}
                                />
                                {!floatingCompactLabels && (
                                  <Text
                                    style={[
                                      styles.toolLabel,
                                      isSkipActive && { color: '#FFFFFF', fontWeight: '800' },
                                    ]}
                                    numberOfLines={1}
                                    adjustsFontSizeToFit
                                    minimumFontScale={0.78}
                                  >
                                    跳过
                                  </Text>
                                )}
                              </Pressable>
                            </Animated.View>

                            <Animated.View style={[styles.toolItemSlot, keepBtnAnim]}>
                              <Pressable
                                onPress={() => handleDockDecisionPress('keep', isKeepActive)}
                                hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                                accessibilityRole="button"
                                accessibilityState={{ selected: isKeepActive }}
                                accessibilityLabel={
                                  isKeepActive
                                    ? `${isNasMode ? '3★ 入库' : '保留'}（已选中，再点取消）`
                                    : isNasMode
                                      ? '3★ 入库'
                                      : '保留'
                                }
                                style={[
                                  styles.toolItem,
                                  floatingCompactLabels && styles.toolItemCompact,
                                  isKeepActive && styles.toolItemKeepActive,
                                ]}
                              >
                                <Ionicons
                                  name={isKeepActive ? 'checkmark-circle' : 'checkmark-circle-outline'}
                                  size={20}
                                  color={AppTheme.success}
                                />
                                {!floatingCompactLabels && (
                                  <Text
                                    style={[
                                      styles.toolLabel,
                                      { color: AppTheme.success },
                                      isKeepActive && styles.toolLabelActive,
                                    ]}
                                    numberOfLines={1}
                                    adjustsFontSizeToFit
                                    minimumFontScale={0.75}
                                  >
                                    {isNasMode ? '3★入库' : '保留'}
                                  </Text>
                                )}
                              </Pressable>
                            </Animated.View>

                            {isNasMode && (
                              <Pressable
                                onPress={handleFourStarPress}
                                hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                                accessibilityRole="button"
                                accessibilityState={{ selected: isFourStarActive }}
                                accessibilityLabel={
                                  isFourStarActive ? '4★ 优选（已选中，再点取消）' : '4★ 优选'
                                }
                                style={[
                                  styles.toolItem,
                                  styles.fourStarToolItem,
                                  floatingCompactLabels && styles.toolItemCompact,
                                  isFourStarActive && styles.toolItemFourStarActive,
                                ]}
                              >
                                <Ionicons
                                  name={isFourStarActive ? 'sparkles' : 'sparkles-outline'}
                                  size={19}
                                  color={isFourStarActive ? '#FFFFFF' : AppTheme.accent}
                                />
                                {!floatingCompactLabels && (
                                  <Text
                                    style={[
                                      styles.toolLabel,
                                      { color: isFourStarActive ? '#FFFFFF' : AppTheme.accent },
                                      isFourStarActive && styles.toolLabelActive,
                                    ]}
                                    numberOfLines={1}
                                    adjustsFontSizeToFit
                                    minimumFontScale={0.75}
                                  >
                                    4★优选
                                  </Text>
                                )}
                              </Pressable>
                            )}

                            <Animated.View style={[styles.toolItemSlot, favBtnAnim]}>
                              <Pressable
                                onPress={() => handleDockDecisionPress('favorite', isFavActive)}
                                hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                                accessibilityRole="button"
                                accessibilityState={{ selected: isFavActive }}
                                accessibilityLabel={
                                  isFavActive
                                    ? `${isNasMode ? '5★ 精选' : '精选'}（已选中，再点取消）`
                                    : isNasMode
                                      ? '5★ 精选'
                                      : '精选'
                                }
                                style={[
                                  styles.toolItem,
                                  floatingCompactLabels && styles.toolItemCompact,
                                  isFavActive && styles.toolItemFavActive,
                                ]}
                              >
                                <Ionicons
                                  name={isFavActive ? 'star' : 'star-outline'}
                                  size={20}
                                  color={AppTheme.accentWarm}
                                />
                                {!floatingCompactLabels && (
                                  <Text
                                    style={[
                                      styles.toolLabel,
                                      { color: AppTheme.accentWarm },
                                      isFavActive && styles.toolLabelActive,
                                    ]}
                                    numberOfLines={1}
                                    adjustsFontSizeToFit
                                    minimumFontScale={0.75}
                                  >
                                    {isNasMode ? '5★精选' : '精选'}
                                  </Text>
                                )}
                              </Pressable>
                            </Animated.View>
                          </>
                        )}
                      </View>

                      <Pressable
                        onPress={() => {
                          setReviewReturnView('deck');
                          setViewMode('review');
                        }}
                        onLongPress={() => {
                          if (pendingItems.length > 0) {
                            if (Platform.OS !== 'web') {
                              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                            }
                            setExitSheetOpen(true);
                          }
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={exitQueuePillModel.accessibilityLabel}
                        style={({ pressed }) => [
                          styles.liveTrashPill,
                          styles.floatingLiveTrashPill,
                          floatingCompactLabels && styles.liveTrashPillCompact,
                          exitQueueToneStyle,
                          pressed && { opacity: 0.78 },
                        ]}
                      >
                        <View style={styles.liveTrashTextCol}>
                          <Text style={styles.liveTrashCount} numberOfLines={1}>
                            {exitQueuePillModel.primaryText}
                          </Text>
                          {!floatingCompactLabels && (
                            <Text style={styles.liveTrashBytes} numberOfLines={1}>
                              {!isNasMode && trashBytes > 0
                                ? `${exitQueuePillModel.secondaryText} · ${formatCompactSize(trashBytes)}`
                                : exitQueuePillModel.secondaryText}
                            </Text>
                          )}
                        </View>
                        <Ionicons
                          name={exitQueueIconName}
                          size={15}
                          color={exitQueueToneColor}
                        />
                        <Ionicons name="chevron-forward" size={13} color={AppTheme.textSecondary} />
                      </Pressable>
                    </View>
                  </LiquidGlassSurface>
                      );
                    })()}
                </View>
              </View>
            )}

            {/* 主控坞隐藏时的右下快捷角标 */}
            {showDockHiddenPill && (
              <LiquidGlassSurface
                overlapsPhoto={adaptiveLayout.overlapsPhoto.metaFooter}
                borderRadius={999}
                animateStyle
                style={[
                  styles.floatingDockHiddenGlass,
                  {
                    right: insets.right + 12,
                    bottom: insets.bottom + 8,
                  },
                ]}
              >
                <Pressable
                  onPress={handleRequestExitDeck}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel={`已标 ${currentAnnotatedCount} 张，点击打开退出或同步菜单`}
                  style={({ pressed }) => [
                    styles.floatingDockHiddenGlassBtn,
                    pressed && { opacity: 0.78 },
                  ]}
                >
                  <Ionicons name="chevron-down" size={13} color={AppTheme.textSecondary} />
                  <Text style={styles.floatingDockHiddenText}>已标 {currentAnnotatedCount}</Text>
                </Pressable>
              </LiquidGlassSurface>
            )}
          </Animated.View>

          {/* 验脸悬浮胶囊（置于 floatingHudLayer 之外，避免验脸放大触发 HUD 自动退避时「追脸 / 切脸 / ×」随顶底栏一起淡出禁用） */}
          {currentAsset &&
            deckDisplay.showFacePill &&
            (faceInspectState.active || hudVisible || hudEvading) && (
              <View
                pointerEvents="box-none"
                style={[
                  StyleSheet.absoluteFill,
                  styles.floatingFacePillLayer,
                  {
                    bottom: facePillBottomShift,
                    right: isRightRail ? insets.right + RIGHT_RAIL_WIDTH + 10 : insets.right,
                  },
                ]}
              >
                <FaceInspectFloatingPill
                  faces={currentAssetFaces}
                  inspectActive={faceInspectState.active}
                  activeFaceIndex={faceInspectState.faceIndex}
                  faceTrackLocked={zoomLockMode === 'face_track'}
                  detecting={showDetectingPill}
                  pendingLatch={pendingFaceLatchId === currentDeckAssetId}
                  coarseOnly={currentFaceResult?.precision === 'coarse'}
                  dragX={dragX}
                  dragY={dragY}
                  onPressMain={handleFloatingFacePillMainPress}
                  onPressClose={handleExitFaceInspect}
                  onRecenterCurrentFace={handleRecenterCurrentFace}
                  onToggleFaceTrackLock={
                    source === 'demo' || VisionFaceDetector.isSupported()
                      ? handleToggleFaceTrackFromPill
                      : undefined
                  }
                />
              </View>
            )}

          {/* 放大/铺满预览小地图（置于 floatingHudLayer 之外，确保 >1.05x 或 cover 态始终清晰可见） */}
          {showFloatingMinimap && mappedCurrentAssetForMinimap && (
            <View
              pointerEvents="box-none"
              style={[
                styles.floatingMinimapWrap,
                {
                  left: floatingMinimapPlacement.frame.left,
                  top: floatingMinimapPlacement.frame.top,
                },
              ]}
            >
              <ZoomMinimap
                uri={
                  mappedCurrentAssetForMinimap.thumbUri ??
                  mappedCurrentAssetForMinimap.previewUri ??
                  mappedCurrentAssetForMinimap.uri
                }
                imageW={mappedCurrentAssetForMinimap.width}
                imageH={mappedCurrentAssetForMinimap.height}
                viewportW={vpW}
                viewportH={vpH}
                fitMode={floatingCurrentFit}
                width={floatingMinimapPlacement.width}
                height={floatingMinimapPlacement.height}
                zoomSV={zoomSV}
                panXSV={panXSV}
                panYSV={panYSV}
                faces={currentAssetFaces}
                activeFaceIndex={
                  faceInspectState.active ? faceInspectState.faceIndex : undefined
                }
                visible={true}
                overlapsPhoto={!floatingMinimapPlacement.inSlackArea}
                onRequestPan={(tx, ty, sc) =>
                  topCardRef.current?.setViewportTransform?.(sc, tx, ty, false)
                }
                onRequestResetZoom={() => topCardRef.current?.resetZoom?.()}
              />
            </View>
          )}

          {deckModalsElement}
        </View>
      );
    }

    const resumeBannerElement = showResumeBanner ? (
      <View
        style={[
          styles.resumedBanner,
          floatOverlays && styles.resumedBannerFloating,
        ]}
      >
        <Ionicons name="bookmark" size={13} color={AppTheme.accentWarm} />
        <Text style={styles.resumedBannerText} numberOfLines={1}>
          {resumedBannerText}
        </Text>
        <Pressable
          onPress={() => {
            if (Platform.OS !== 'web') void Haptics.selectionAsync();
            setProgressGridOpen(true);
          }}
          hitSlop={6}
          style={styles.resumedResetBtn}
        >
          <Text style={styles.resumedResetText}>缩略图定位</Text>
        </Pressable>
        <Pressable
          onPress={handleResetToFirstPhoto}
          hitSlop={6}
          style={styles.resumedResetBtn}
        >
          <Text style={styles.resumedResetText}>回首张</Text>
        </Pressable>
        <Pressable
          onPress={() => setResumedBannerText(null)}
          hitSlop={8}
          accessibilityLabel="关闭续审提示"
        >
          <Ionicons name="close" size={14} color={AppTheme.textSecondary} />
        </Pressable>
      </View>
    ) : null;

    const cloudAutoJumpBannerElement = (showCloudAutoJumpBanner && cloudAutoJumpBanner) || remoteScopeSwitchOffer ? (
      <>
        {showCloudAutoJumpBanner && cloudAutoJumpBanner ? (
          <View
            style={[
              styles.cloudAutoJumpBanner,
              floatOverlays && styles.cloudAutoJumpBannerFloating,
            ]}
          >
            <Ionicons name="sync-circle" size={15} color={AppTheme.accent} />
            <Text style={styles.cloudAutoJumpText} numberOfLines={2}>
              {`已自动同步至 ${cloudAutoJumpBanner.deviceLabel} 最新进度（第 ${cloudAutoJumpBanner.targetIndex + 1} / ${cloudAutoJumpBanner.totalCount} 张）`}
            </Text>
            <Pressable
              onPress={handleUndoCloudAutoJump}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="撤回原位置"
              style={styles.cloudAutoJumpUndoBtn}
            >
              <Text style={styles.cloudAutoJumpUndoText}>撤回原位置</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                if (cloudAutoJumpTimerRef.current) {
                  clearTimeout(cloudAutoJumpTimerRef.current);
                  cloudAutoJumpTimerRef.current = null;
                }
                setCloudAutoJumpBanner(null);
              }}
              hitSlop={8}
              accessibilityLabel="关闭自动同步提示"
            >
              <Ionicons name="close" size={14} color={AppTheme.textSecondary} />
            </Pressable>
          </View>
        ) : null}
        {remoteScopeSwitchOffer ? (
          <View
            style={[
              styles.cloudAutoJumpBanner,
              floatOverlays && styles.cloudAutoJumpBannerFloating,
            ]}
          >
            <Ionicons name="swap-horizontal" size={15} color={AppTheme.accentWarm} />
            <Text style={styles.cloudAutoJumpText} numberOfLines={2}>
              {`${remoteScopeSwitchOffer.deviceLabel} 已切换至${remoteScopeSwitchOffer.label}`}
            </Text>
            <Pressable
              onPress={() =>
                applyRemoteSessionToLocal(remoteScopeSwitchOffer, cameraPresets, {
                  switchToHome: true,
                })
              }
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="跟随切换评审范围"
              style={styles.cloudAutoJumpUndoBtn}
            >
              <Text style={styles.cloudAutoJumpUndoText}>跟随切换</Text>
            </Pressable>
            <Pressable
              onPress={() => setRemoteScopeSwitchOffer(null)}
              hitSlop={8}
              accessibilityLabel="忽略切换提示"
            >
              <Ionicons name="close" size={14} color={AppTheme.textSecondary} />
            </Pressable>
          </View>
        ) : null}
      </>
    ) : null;

    const activeDockedFaceForMinimap = faceInspectState.active
      ? currentAssetFaces[faceInspectState.faceIndex]
      : undefined;
    const dockedMinimapFocusX =
      activeDockedFaceForMinimap?.center.x ??
      (manualZoomAnchor && manualZoomAnchor.scale > 1.05 ? manualZoomAnchor.focusX : undefined) ??
      currentAsset?.focusPoint?.x ??
      0.5;
    const dockedMinimapFocusY =
      activeDockedFaceForMinimap?.center.y ??
      (manualZoomAnchor && manualZoomAnchor.scale > 1.05 ? manualZoomAnchor.focusY : undefined) ??
      currentAsset?.focusPoint?.y ??
      0.5;
    const dockedMinimapEffectiveZoom =
      isZoomedForMinimap || faceInspectState.active ? 2.5 : 1;
    const dockedMinimapPlacement = computeZoomMinimapPlacement({
      viewportW: stageLayout.width,
      viewportH: stageLayout.height,
      insets: {
        top: topOverlayInset,
        bottom: bottomOverlayInset,
        left: 0,
        right: 0,
      },
      photoW: currentAsset?.width ?? 0,
      photoH: currentAsset?.height ?? 0,
      fitMode: currentEffectiveFit,
      zoomScale: dockedMinimapEffectiveZoom,
      focusX: dockedMinimapFocusX,
      focusY: dockedMinimapFocusY,
      hudVisible: false,
      dockPlacement: 'bottom_island',
      filmstripMode: 'hidden',
      metaMode: 'hidden',
      hasFacePill: deckDisplay.showFacePill && Boolean(currentAsset),
      hasResetZoomPill: isZoomedForMinimap || faceInspectState.active,
      hasLocalAlbumDock: !isNasMode && albumDockOpen,
      previousCorner: prevMinimapCornerRef.current,
    });
    if (dockedMinimapPlacement.visible) {
      prevMinimapCornerRef.current = dockedMinimapPlacement.corner;
    }
    latestLayoutProbeRef.current = {
      viewportW: stageLayout.width,
      viewportH: stageLayout.height,
      dockPlacement: 'bottom_island',
      filmstripMode:
        deckDisplay.filmstripMode === 'hidden'
          ? 'hidden'
          : deckDisplay.filmstripOrientation === 'vertical'
            ? 'vertical_rail'
            : 'horizontal_bar',
      effectiveFit: currentEffectiveFit,
      minimapPlacement: dockedMinimapPlacement,
    };
    const showDockedMinimap =
      deckDisplay.showZoomMinimap && dockedMinimapPlacement.visible && Boolean(currentAsset);
    const mappedCurrentAssetForDockedMinimap = currentAsset ? mapAssetUri(currentAsset) : null;

    return (
      <View style={[styles.rootDark, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <Stack.Screen options={{ headerShown: false, statusBarStyle: 'light' }} />

        {/* 超精简 Phoom 顶栏 */}
        <View
          style={styles.deckTopBar}
          onLayout={(e) => {
            topOverlayMinYRef.current = e.nativeEvent.layout.y;
          }}
        >
          <Pressable
            onPress={handleRequestExitDeck}
            accessibilityRole="button"
            accessibilityLabel="暂离并返回整理台"
            style={styles.slimIconBtn}
          >
            <Ionicons name="chevron-down" size={20} color={AppTheme.textPrimary} />
          </Pressable>

          <View style={styles.deckTitleWrap}>
            <Text style={styles.deckTitle} numberOfLines={1}>
              {activeScopeTitle}
            </Text>
            {showTopBarModeChip && (
              <Pressable
                onPress={() => {
                  if (Platform.OS !== 'web') void Haptics.selectionAsync();
                  setGestureMode((m) => (m === 'four_way' ? 'phoom_up' : 'four_way'));
                  emitLocalSyncDomainEdited('photoCullPrefs');
                }}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="切换手势模式"
                style={[styles.modeChip, isPhoomUp && styles.modeChipPhoom]}
              >
                <Text style={[styles.modeChipText, isPhoomUp && { color: AppTheme.accentWarm }]}>
                  {gestureModeLabel}
                </Text>
              </Pressable>
            )}
          </View>

          <View style={styles.deckTopRight}>
            {showTopBarCloudSyncPill && (
              <Pressable
                onPress={handleCloudSyncPress}
                accessibilityRole="button"
                accessibilityLabel="云同步状态与快捷触发"
                style={[
                  styles.cloudSyncPill,
                  cloudSyncFailedCount > 0 && styles.cloudSyncPillError,
                  cloudSyncBusy && styles.cloudSyncPillBusy,
                ]}
              >
                <Text
                  style={[
                    styles.cloudSyncPillText,
                    cloudSyncFailedCount > 0 && { color: AppTheme.danger },
                  ]}
                >
                  {cloudSyncLabel}
                </Text>
              </Pressable>
            )}
            {deckDisplay.showTopProgressChip && (
              <Pressable
                onPress={() => {
                  if (Platform.OS !== 'web') void Haptics.selectionAsync();
                  setProgressGridOpen(true);
                }}
                accessibilityRole="button"
                accessibilityLabel={`打开全屏缩略图进度定位，${topPositionPillModel.accessibilityLabel}`}
                style={styles.deckProgressChip}
              >
                <Ionicons name="grid-outline" size={12} color={AppTheme.accentWarm} />
                <Text style={styles.deckProgressChipText} numberOfLines={1}>
                  {topPositionPillModel.positionText}
                </Text>
                {topPositionPillModel.subLabel && (
                  <>
                    <View style={styles.deckProgressChipSep} />
                    <Text style={styles.deckProgressChipAnnotated} numberOfLines={1}>
                      {topPositionPillModel.subLabel}
                    </Text>
                  </>
                )}
              </Pressable>
            )}
            {showTopBarZoomLockPill && (
              <Pressable
                onPress={handleCycleZoomLock}
                accessibilityRole="button"
                accessibilityLabel="切换追脸锁或固定倍率锁定"
                style={[styles.zoomLockPill, deckState.zoomLocked && styles.zoomLockPillActive]}
              >
                <Ionicons
                  name={
                    zoomLockMode === 'face_track'
                      ? 'happy-outline'
                      : deckState.zoomLocked
                        ? 'lock-closed'
                        : 'scan'
                  }
                  size={13}
                  color={deckState.zoomLocked ? '#090D14' : AppTheme.textPrimary}
                />
                {zoomLockMode === 'face_track' ? (
                  <Text style={styles.zoomLockText}>追脸锁</Text>
                ) : (
                  deckState.zoomLocked && (
                    <Text style={styles.zoomLockText}>{deckState.zoomScale.toFixed(1)}x</Text>
                  )
                )}
              </Pressable>
            )}
            {showTopBarHelpBtn && (
              <Pressable
                onPress={handleOpenDeckGuideDirect}
                accessibilityRole="button"
                accessibilityLabel="手势与键盘快捷键说明 (?)"
                style={styles.slimIconBtn}
              >
                <Ionicons name="help-circle-outline" size={18} color={AppTheme.textPrimary} />
              </Pressable>
            )}
            <Pressable
              onPress={() => {
                if (Platform.OS !== 'web') void Haptics.selectionAsync();
                setDisplaySheetOpen(true);
              }}
              accessibilityRole="button"
              accessibilityLabel="显示与布局"
              style={[
                styles.slimIconBtn,
                displaySheetOpen && styles.displayOptionsBtnActive,
              ]}
            >
              <Ionicons
                name="options-outline"
                size={18}
                color={displaySheetOpen ? AppTheme.accentWarm : AppTheme.textPrimary}
              />
            </Pressable>
          </View>
        </View>

        {deckDisplay.showProgressLine && (
          <View style={styles.slimProgressTrack}>
            <View
              style={[
                styles.slimProgressFill,
                { width: `${Math.min(100, progressDisplay.progressRatio * 100)}%` },
              ]}
            />
          </View>
        )}

        {currentAsset && (
          <View style={styles.dockedQuickFilterBar}>
            {renderQuickFilterPill(true)}
            {renderQualitySuspectPill()}
            {renderEmptyQuickFilterBanner()}
          </View>
        )}

        {!floatOverlays && resumeBannerElement}
        {!floatOverlays && cloudAutoJumpBannerElement}

        {/* 最大化暗房摄影画布 */}
        <View style={styles.dockedStageRow}>
          {currentAsset &&
            deckDisplay.filmstripMode !== 'hidden' &&
            deckDisplay.filmstripOrientation === 'vertical' && (
              <BurstFilmstrip
                currentAsset={mapAssetUri(currentAsset)}
                allAssets={allAssets.map(mapAssetUri)}
                deckAssets={deckState.assets.map(mapAssetUri)}
                currentIndex={deckState.currentIndex}
                reviewedIds={deckState.reviewedIds}
                pendingMutations={deckState.pendingMutations}
                sessionSkippedIds={deckState.sessionSkippedIds}
                showNearbyFallback={deckDisplay.filmstripMode === 'always'}
                onSelectAsset={handleFilmstripSelect}
                isNasMode={isNasMode}
                burstRestCount={burstRejectInfo.unrejectedOtherIds.length}
                onRejectRestOfBurst={handleRejectRestOfBurst}
                orientation="vertical"
                maxHeight={Math.max(150, stageLayout.height - 12)}
              />
            )}
          <View
            onLayout={(e) => {
              const { width, height } = e.nativeEvent.layout;
              if (width > 0 && height > 0) {
                setStageLayout((prev) =>
                  Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
                    ? prev
                    : { width, height },
                );
              }
            }}
            style={[
              styles.deckStage,
              isFullStageWidth && styles.deckStageFull,
              !isFullStageWidth &&
                layout.isWide && {
                  maxWidth: layout.photoStageMaxWidth,
                  width: '100%',
                },
            ]}
          >
          {currentAsset ? (
            <>
              {prevAsset && (
                <SwipeDeckCard
                  key={prevAsset.id}
                  asset={mapAssetUri(prevAsset)}
                  isTop={false}
                  deckRole="prev"
                  rejectVisualMode={deckDisplay.rejectVisualMode}
                  contentFit={prevEffectiveFit}
                  stageSideInset={stageSideInset}
                  stageBorderless={stageBorderless}
                  showCardBadges={deckDisplay.showCardBadges}
                  topOverlayInset={topOverlayInset}
                  bottomOverlayInset={bottomOverlayInset}
                  zoomLocked={false}
                  zoomScale={1}
                  gestureMode={gestureMode}
                  onSwipeDecision={() => {}}
                />
              )}
              {nextAsset && (
                <SwipeDeckCard
                  key={nextAsset.id}
                  asset={mapAssetUri(nextAsset)}
                  isTop={false}
                  deckRole="next"
                  rejectVisualMode={deckDisplay.rejectVisualMode}
                  contentFit={nextEffectiveFit}
                  stageSideInset={stageSideInset}
                  stageBorderless={stageBorderless}
                  showCardBadges={deckDisplay.showCardBadges}
                  topOverlayInset={topOverlayInset}
                  bottomOverlayInset={bottomOverlayInset}
                  zoomLocked={false}
                  zoomScale={1}
                  gestureMode={gestureMode}
                  dragX={dragX}
                  dragY={dragY}
                  onSwipeDecision={() => {}}
                />
              )}
              <SwipeDeckCard
                key={currentAsset.id}
                ref={topCardRef}
                asset={mapAssetUri(currentAsset)}
                isTop={true}
                deckRole="current"
                reviewBadge={currentReviewBadge}
                hasEffectiveMark={currentHasEffectiveMark}
                rejectVisualMode={deckDisplay.rejectVisualMode}
                onUnmarkCurrent={handleUnmarkCurrent}
                contentFit={currentEffectiveFit}
                stageSideInset={stageSideInset}
                stageBorderless={stageBorderless}
                showCardBadges={deckDisplay.showCardBadges}
                topOverlayInset={topOverlayInset}
                bottomOverlayInset={bottomOverlayInset}
                zoomLocked={deckState.zoomLocked}
                zoomScale={deckState.zoomScale}
                zoomLockMode={zoomLockMode}
                detectedFaces={currentAssetFaces}
                faceInspectActive={faceInspectState.active}
                activeFaceIndex={faceInspectState.faceIndex}
                heldFaceAnchor={faceInspectState.active ? trackedFaceAnchorRef.current : null}
                manualZoomAnchor={!faceInspectState.active ? manualZoomAnchor : null}
                gestureMode={gestureMode}
                canStepPrev={canStepPrev}
                canStepNext={canStepNext}
                lockedViewportRef={lockedViewportRef}
                dragX={dragX}
                dragY={dragY}
                zoomSV={zoomSV}
                panXSV={panXSV}
                panYSV={panYSV}
                onSwipeDecision={handleCardSwipeDecision}
                onStepRelative={handleDeckStepRelative}
                onEdgeTapFeedback={triggerEdgeTapFeedback}
                onEnterFaceInspect={handleEnterFaceInspect}
                onStepFace={handleStepFace}
                onSingleFaceUpperTap={handleSingleFaceUpperTap}
                onExitFaceInspect={handleExitFaceInspect}
                onManualZoomChange={handleManualZoomChange}
                onToggleManualZoomLock={handleToggleManualZoomLock}
                nasCfg={nasCfg}
                fotoSid={fotoSid}
                nasSpace={activePreset?.space ?? nasSpace}
                passphrase={nasSelectedAlbum?.passphrase}
                pinnedSha256={pinnedFingerprint}
                onVideoFrameCached={handleVideoFrameCached}
              />
              {renderCurrentSuspectCardBadge(12 + topOverlayInset)}
              {deckDisplay.showFacePill && (
                <View
                  pointerEvents="box-none"
                  style={[
                    styles.facePillOverlayWrap,
                    showFloatingExifHud && showDockHiddenPill
                      ? styles.facePillShiftBoth
                      : showFloatingExifHud
                        ? styles.facePillShiftExif
                        : showDockHiddenPill
                          ? styles.facePillShiftDockHidden
                          : null,
                  ]}
                >
                  <FaceInspectFloatingPill
                    faces={currentAssetFaces}
                    inspectActive={faceInspectState.active}
                    activeFaceIndex={faceInspectState.faceIndex}
                    faceTrackLocked={zoomLockMode === 'face_track'}
                    detecting={showDetectingPill}
                    pendingLatch={pendingFaceLatchId === currentDeckAssetId}
                    coarseOnly={currentFaceResult?.precision === 'coarse'}
                    dragX={dragX}
                    dragY={dragY}
                    onPressMain={handleFloatingFacePillMainPress}
                    onPressClose={handleExitFaceInspect}
                    onRecenterCurrentFace={handleRecenterCurrentFace}
                    onToggleFaceTrackLock={
                      source === 'demo' || VisionFaceDetector.isSupported()
                        ? handleToggleFaceTrackFromPill
                        : undefined
                    }
                  />
                </View>
              )}
              {floatOverlays && (showResumeBanner || showCloudAutoJumpBanner) && (
                <View pointerEvents="box-none" style={styles.floatingTopBannerStack}>
                  {resumeBannerElement}
                  {cloudAutoJumpBannerElement}
                </View>
              )}
              {showFloatingExifHud && (
                <View style={styles.floatingExifHudWrap}>
                  <PinnedExifHudStrip
                    metadata={activePhotoMetadata}
                    loading={photoInfoLoading}
                    onPress={() => handleOpenPhotoInfoFromDeck(currentAsset)}
                  />
                </View>
              )}
              {showDockedMinimap && mappedCurrentAssetForDockedMinimap && (
                <View
                  pointerEvents="box-none"
                  style={[
                    styles.dockedMinimapWrap,
                    {
                      left: dockedMinimapPlacement.frame.left,
                      top: dockedMinimapPlacement.frame.top,
                    },
                  ]}
                >
                  <ZoomMinimap
                    uri={
                      mappedCurrentAssetForDockedMinimap.thumbUri ??
                      mappedCurrentAssetForDockedMinimap.previewUri ??
                      mappedCurrentAssetForDockedMinimap.uri
                    }
                    imageW={mappedCurrentAssetForDockedMinimap.width}
                    imageH={mappedCurrentAssetForDockedMinimap.height}
                    viewportW={stageLayout.width}
                    viewportH={stageLayout.height}
                    fitMode={currentEffectiveFit}
                    width={dockedMinimapPlacement.width}
                    height={dockedMinimapPlacement.height}
                    zoomSV={zoomSV}
                    panXSV={panXSV}
                    panYSV={panYSV}
                    faces={currentAssetFaces}
                    activeFaceIndex={
                      faceInspectState.active ? faceInspectState.faceIndex : undefined
                    }
                    visible={true}
                    overlapsPhoto={!dockedMinimapPlacement.inSlackArea}
                    onRequestPan={(tx, ty, sc) =>
                      topCardRef.current?.setViewportTransform?.(sc, tx, ty, false)
                    }
                    onRequestResetZoom={() => topCardRef.current?.resetZoom?.()}
                  />
                </View>
              )}
              {showFloatingUndoPill && (
                <Pressable
                  onPress={handleUndo}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                  accessibilityRole="button"
                  accessibilityLabel={`点此撤销：${lastActionSummary}`}
                  style={({ pressed }) => [
                    styles.floatingUndoCornerPill,
                    { bottom: floatingCornerBottom },
                    pressed && { opacity: 0.78 },
                  ]}
                >
                  <Ionicons name="return-up-back" size={14} color={AppTheme.accentWarm} />
                  <Text style={styles.floatingUndoCornerText}>撤回</Text>
                </Pressable>
              )}
              {showDockHiddenPill && (
                <Pressable
                  onPress={handleRequestExitDeck}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                  accessibilityRole="button"
                  accessibilityLabel={`已标 ${currentAnnotatedCount} 张，点击打开退出或同步菜单`}
                  style={({ pressed }) => [
                    styles.floatingDockHiddenPill,
                    { bottom: floatingCornerBottom },
                    pressed && { opacity: 0.78 },
                  ]}
                >
                  <Ionicons name="chevron-down" size={13} color={AppTheme.textSecondary} />
                  <Text style={styles.floatingDockHiddenText}>已标 {currentAnnotatedCount}</Text>
                </Pressable>
              )}
              {/* 左右边缘轻点 ~220ms 高对比微闪方向浮标（区分切脸 vs 切图） */}
              {(['left', 'right'] as const).map((side) => {
                const animStyle = side === 'left' ? leftEdgeFlashAnim : rightEdgeFlashAnim;
                const posStyle = side === 'left' ? styles.edgeFlashLeft : styles.edgeFlashRight;
                const chevronName = side === 'left' ? 'chevron-back' : 'chevron-forward';
                const intentColor =
                  edgeFlashIntent === 'face'
                    ? AppTheme.accent
                    : edgeFlashIntent === 'photo'
                      ? AppTheme.accentWarm
                      : AppTheme.textPrimary;
                const intentTop =
                  edgeFlashIntent === 'face'
                    ? '26%'
                    : edgeFlashIntent === 'photo'
                      ? faceInspectState.active
                        ? '68%'
                        : '44%'
                      : '44%';
                return (
                  <Animated.View
                    key={side}
                    pointerEvents="none"
                    style={[
                      styles.edgeFlashPill,
                      posStyle,
                      { top: intentTop },
                      edgeFlashIntent === 'face' && styles.edgeFlashFace,
                      edgeFlashIntent === 'photo' && styles.edgeFlashPhoto,
                      animStyle,
                    ]}
                  >
                    {edgeFlashIntent === 'face' && (
                      <Ionicons name="person" size={14} color={AppTheme.accent} />
                    )}
                    {edgeFlashIntent === 'photo' && (
                      <Ionicons name="images-outline" size={14} color={AppTheme.accentWarm} />
                    )}
                    <Ionicons
                      name={chevronName}
                      size={edgeFlashIntent ? 16 : 20}
                      color={intentColor}
                    />
                  </Animated.View>
                );
              })}
              {boundaryNotice && (
                <View
                  pointerEvents="none"
                  style={[
                    styles.boundaryNoticePill,
                    topOverlayInset > 0 && { top: 52 + topOverlayInset },
                  ]}
                >
                  <Text style={styles.boundaryNoticeText}>{boundaryNotice}</Text>
                </View>
              )}
            </>
          ) : loading || loadingEarlier ? (
            <View style={styles.emptyCard}>
              <ActivityIndicator size="large" color={AppTheme.accentWarm} />
              <Text style={styles.emptyTitle}>正在加载目标分段</Text>
              <Text style={styles.emptyDesc}>正在从相册读取对应位置与缩略图…</Text>
            </View>
          ) : (
            <DeckCompletionSummaryCard
              model={deckCompletionModel}
              lastActionSummary={lastHistoryEntry ? lastActionSummary : undefined}
              undoCount={undoCount}
              topUndoBatchSize={topUndoBatchSize}
              loadingMore={loadingMore}
              submitting={submitting}
              onAction={handleCompletionCardAction}
              onUndo={handleUndo}
            />
          )}
          </View>
        </View>

        {showExternalExifHud && currentAsset && (
          <View style={styles.pinnedHudWrap}>
            <PinnedExifHudStrip
              metadata={activePhotoMetadata}
              loading={photoInfoLoading}
              onPress={() => handleOpenPhotoInfoFromDeck(currentAsset)}
            />
          </View>
        )}

        {/* 固定 42pt 画布状态底栏（StageFooterBar）：左侧元数据 + 右侧 >=46pt 防误触撤回胶囊 */}
        {currentAsset && deckDisplay.showMetaFooter && (
          <View style={styles.stageFooterBar}>
            {activeTimeAnchor
              ? (() => {
                  const dockedElapsed = computeCalendarElapsed(
                    activePhotoMetadata?.assetId === currentAsset.id
                      ? activePhotoMetadata.captureTime.timestampMs || currentAsset.createdAt
                      : currentAsset.createdAt,
                    activeTimeAnchor,
                  );
                  if (!dockedElapsed) return null;
                  return (
                    <TimeAnchorBadge
                      anchor={activeTimeAnchor}
                      elapsed={dockedElapsed}
                      overYearMode={timeAnchorConfig.overYearMode}
                      displayMode={timeAnchorConfig.displayMode}
                      variant="default"
                      onToggleDisplayMode={handleToggleTimeAnchorDisplayMode}
                    />
                  );
                })()
              : null}
            <Pressable
              onPress={() => handleOpenPhotoInfoFromDeck(currentAsset)}
              hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
              accessibilityRole="button"
              accessibilityLabel="查看照片拍摄参数与位置信息"
              style={({ pressed }) => [styles.stageMetaCol, pressed && { opacity: 0.72 }]}
            >
              <Text style={styles.metaIndex}>
                {windowStartOffset > 0
                  ? `#${progressDisplay.currentGlobalNumber}`
                  : `${deckState.currentIndex + 1}/${total}`}
              </Text>
              <Text style={styles.metaDot}>·</Text>
              <Text style={styles.metaDetail} numberOfLines={1} ellipsizeMode="middle">
                {currentAsset.groupStem ? `${currentAsset.groupStem} · ` : ''}
                {formatAssetMetaLine(currentAsset)}
              </Text>
              <View style={styles.stageInfoBadge}>
                <Ionicons
                  name="information-circle-outline"
                  size={14}
                  color={AppTheme.accent}
                />
              </View>
            </Pressable>

            {lastHistoryEntry && deckDisplay.showUndoChip && (
              <Animated.View style={undoPillAnimStyle}>
                <Pressable
                  onPress={handleUndo}
                  hitSlop={{ top: 5, bottom: 5, left: 8, right: 8 }}
                  accessibilityRole="button"
                  accessibilityLabel={`点此撤销：${lastActionSummary}`}
                  style={({ pressed }) => [
                    styles.undoPromptPill,
                    pressed && { opacity: 0.78, transform: [{ scale: 0.97 }] },
                  ]}
                >
                  <Ionicons name="return-up-back" size={14} color={AppTheme.accentWarm} />
                  <Text
                    style={styles.undoPromptAction}
                    numberOfLines={1}
                    ellipsizeMode="tail"
                  >
                    {compactUndoAction}
                  </Text>
                  <Text style={styles.undoPromptCta}>· 撤回</Text>
                </Pressable>
              </Animated.View>
            )}
          </View>
        )}

        {/* Phoom 底部进度缩略图胶片条（连拍优选 / 邻近时间线，直观显示每张标注进度） */}
        {currentAsset &&
          deckDisplay.filmstripMode !== 'hidden' &&
          deckDisplay.filmstripOrientation !== 'vertical' && (
            <BurstFilmstrip
              currentAsset={mapAssetUri(currentAsset)}
              allAssets={allAssets.map(mapAssetUri)}
              deckAssets={deckState.assets.map(mapAssetUri)}
              currentIndex={deckState.currentIndex}
              reviewedIds={deckState.reviewedIds}
              pendingMutations={deckState.pendingMutations}
              sessionSkippedIds={deckState.sessionSkippedIds}
              showNearbyFallback={deckDisplay.filmstripMode === 'always'}
              onSelectAsset={handleFilmstripSelect}
              isNasMode={isNasMode}
              burstRestCount={burstRejectInfo.unrejectedOtherIds.length}
              onRejectRestOfBurst={handleRejectRestOfBurst}
            />
          )}

        {/* 单层高可达拇指主控舱（NAS 去重并突出 4★ 优选 + 左下「暂离」；本机保留可折叠自定义相册） */}
        {currentAsset && deckDisplay.actionDockMode !== 'hidden' && (() => {
          const dockedCompactLabels =
            isIconsOnlyDock || screenWidth - insets.left - insets.right < 336;
          return (
          <View style={[styles.bottomDeckBar, dockedCompactLabels && styles.bottomDeckBarCompact]}>
            {!isNasMode && albumDockOpen && (
              <QuickTagDock
                capsules={activeCapsules}
                allowCreateAlbum={true}
                onPressCapsule={handleCapsulePress}
                onCreateAlbum={handleAddAlbumCapsule}
              />
            )}

            <View style={[styles.phoomToolbar, dockedCompactLabels && styles.phoomToolbarCompact]}>
              <View style={styles.toolbarLeft}>
                <Pressable
                  onPress={handleRequestExitDeck}
                  hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                  accessibilityRole="button"
                  accessibilityLabel="暂离并返回"
                  style={[styles.toolItem, dockedCompactLabels && styles.toolItemCompact]}
                >
                  <Ionicons name="chevron-down-circle-outline" size={20} color={AppTheme.textSecondary} />
                  {!dockedCompactLabels && (
                    <Text
                      style={styles.toolLabel}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.78}
                    >
                      暂离
                    </Text>
                  )}
                </Pressable>

                {!isNasMode && (
                  <Pressable
                    onPress={() => {
                      if (Platform.OS !== 'web') void Haptics.selectionAsync();
                      setAlbumDockOpen((v) => !v);
                    }}
                    hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                    accessibilityRole="button"
                    accessibilityLabel="展开或收起相册栏"
                    style={[styles.toolItem, dockedCompactLabels && styles.toolItemCompact]}
                  >
                    <Ionicons
                      name={albumDockOpen ? 'albums' : 'albums-outline'}
                      size={20}
                      color={albumDockOpen ? AppTheme.accentWarm : AppTheme.textSecondary}
                    />
                    {!dockedCompactLabels && (
                      <Text
                        style={[
                          styles.toolLabel,
                          albumDockOpen && { color: AppTheme.accentWarm },
                        ]}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        minimumFontScale={0.78}
                      >
                        相册
                      </Text>
                    )}
                  </Pressable>
                )}

                {isPhoomUp ? (
                  <>
                    <Animated.View style={[styles.toolItemSlot, trashBtnAnim]}>
                      <Pressable
                        onPress={() => handleDockDecisionPress('trash', isTrashActive)}
                        hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                        accessibilityRole="button"
                        accessibilityState={{ selected: isTrashActive }}
                        accessibilityLabel={
                          isTrashActive
                            ? `${isNasMode ? '1★ 淘汰' : '待删'}（已选中，再点取消）`
                            : isNasMode
                              ? '1★ 淘汰'
                              : '待删'
                        }
                        style={[
                          styles.toolItem,
                          dockedCompactLabels && styles.toolItemCompact,
                          isTrashActive && styles.toolItemTrashActive,
                        ]}
                      >
                        <Ionicons
                          name={
                            isTrashActive
                              ? isNasMode
                                ? 'close-circle'
                                : 'trash'
                              : isNasMode
                                ? 'close-circle-outline'
                                : 'trash-outline'
                          }
                          size={20}
                          color={isTrashActive ? '#FFFFFF' : AppTheme.danger}
                        />
                        {!dockedCompactLabels && (
                          <Text
                            style={[
                              styles.toolLabel,
                              { color: isTrashActive ? '#FFFFFF' : AppTheme.danger },
                              isTrashActive && styles.toolLabelActive,
                            ]}
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            minimumFontScale={0.75}
                          >
                            {isNasMode ? '1★淘汰' : '待删'}
                          </Text>
                        )}
                      </Pressable>
                    </Animated.View>

                    {isNasMode && (
                      <Pressable
                        onPress={handleFourStarPress}
                        hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                        accessibilityRole="button"
                        accessibilityState={{ selected: isFourStarActive }}
                        accessibilityLabel={
                          isFourStarActive ? '4★ 优选（已选中，再点取消）' : '4★ 优选'
                        }
                        style={[
                          styles.toolItem,
                          styles.fourStarToolItem,
                          dockedCompactLabels && styles.toolItemCompact,
                          isFourStarActive && styles.toolItemFourStarActive,
                        ]}
                      >
                        <Ionicons
                          name={isFourStarActive ? 'sparkles' : 'sparkles-outline'}
                          size={19}
                          color={isFourStarActive ? '#FFFFFF' : AppTheme.accent}
                        />
                        {!dockedCompactLabels && (
                          <Text
                            style={[
                              styles.toolLabel,
                              { color: isFourStarActive ? '#FFFFFF' : AppTheme.accent },
                              isFourStarActive && styles.toolLabelActive,
                            ]}
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            minimumFontScale={0.75}
                          >
                            4★优选
                          </Text>
                        )}
                      </Pressable>
                    )}

                    <Animated.View style={[styles.toolItemSlot, favBtnAnim]}>
                      <Pressable
                        onPress={() => handleDockDecisionPress('favorite', isFavActive)}
                        hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                        accessibilityRole="button"
                        accessibilityState={{ selected: isFavActive }}
                        accessibilityLabel={
                          isFavActive
                            ? `${isNasMode ? '5★ 精选' : '收藏精选'}（已选中，再点取消）`
                            : isNasMode
                              ? '5★ 精选'
                              : '收藏精选'
                        }
                        style={[
                          styles.toolItem,
                          dockedCompactLabels && styles.toolItemCompact,
                          isFavActive && styles.toolItemFavActive,
                        ]}
                      >
                        <Ionicons
                          name={
                            isFavActive
                              ? isNasMode
                                ? 'star'
                                : 'heart'
                              : isNasMode
                                ? 'star-outline'
                                : 'heart-outline'
                          }
                          size={20}
                          color={AppTheme.accentWarm}
                        />
                        {!dockedCompactLabels && (
                          <Text
                            style={[
                              styles.toolLabel,
                              { color: AppTheme.accentWarm },
                              isFavActive && styles.toolLabelActive,
                            ]}
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            minimumFontScale={0.75}
                          >
                            {isNasMode ? '5★精选' : '精选'}
                          </Text>
                        )}
                      </Pressable>
                    </Animated.View>
                  </>
                ) : (
                  <>
                    <Animated.View style={[styles.toolItemSlot, trashBtnAnim]}>
                      <Pressable
                        onPress={() => handleDockDecisionPress('trash', isTrashActive)}
                        hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                        accessibilityRole="button"
                        accessibilityState={{ selected: isTrashActive }}
                        accessibilityLabel={
                          isTrashActive
                            ? `${isNasMode ? '1★ 淘汰' : '待删'}（已选中，再点取消）`
                            : isNasMode
                              ? '1★ 淘汰'
                              : '待删'
                        }
                        style={[
                          styles.toolItem,
                          dockedCompactLabels && styles.toolItemCompact,
                          isTrashActive && styles.toolItemTrashActive,
                        ]}
                      >
                        <Ionicons
                          name={isTrashActive ? 'close-circle' : 'close-circle-outline'}
                          size={20}
                          color={isTrashActive ? '#FFFFFF' : AppTheme.danger}
                        />
                        {!dockedCompactLabels && (
                          <Text
                            style={[
                              styles.toolLabel,
                              { color: isTrashActive ? '#FFFFFF' : AppTheme.danger },
                              isTrashActive && styles.toolLabelActive,
                            ]}
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            minimumFontScale={0.75}
                          >
                            {isNasMode ? '1★淘汰' : '待删'}
                          </Text>
                        )}
                      </Pressable>
                    </Animated.View>

                    <Animated.View style={[styles.toolItemSlot, skipBtnAnim]}>
                      <Pressable
                        onPress={() => handleDockDecisionPress('skip', isSkipActive)}
                        hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                        accessibilityRole="button"
                        accessibilityState={{ selected: isSkipActive }}
                        accessibilityLabel={
                          isSkipActive ? '跳过（已选中，再点取消）' : '仅本轮跳过'
                        }
                        style={[
                          styles.toolItem,
                          dockedCompactLabels && styles.toolItemCompact,
                          isSkipActive && styles.toolItemSkipActive,
                        ]}
                      >
                        <Ionicons
                          name={
                            isSkipActive
                              ? 'arrow-down-circle'
                              : 'arrow-down-circle-outline'
                          }
                          size={19}
                          color={isSkipActive ? '#FFFFFF' : AppTheme.textSecondary}
                        />
                        {!dockedCompactLabels && (
                          <Text
                            style={[
                              styles.toolLabel,
                              isSkipActive && { color: '#FFFFFF', fontWeight: '800' },
                            ]}
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            minimumFontScale={0.78}
                          >
                            跳过
                          </Text>
                        )}
                      </Pressable>
                    </Animated.View>

                    <Animated.View style={[styles.toolItemSlot, keepBtnAnim]}>
                      <Pressable
                        onPress={() => handleDockDecisionPress('keep', isKeepActive)}
                        hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                        accessibilityRole="button"
                        accessibilityState={{ selected: isKeepActive }}
                        accessibilityLabel={
                          isKeepActive
                            ? `${isNasMode ? '3★ 入库' : '保留'}（已选中，再点取消）`
                            : isNasMode
                              ? '3★ 入库'
                              : '保留'
                        }
                        style={[
                          styles.toolItem,
                          dockedCompactLabels && styles.toolItemCompact,
                          isKeepActive && styles.toolItemKeepActive,
                        ]}
                      >
                        <Ionicons
                          name={isKeepActive ? 'checkmark-circle' : 'checkmark-circle-outline'}
                          size={20}
                          color={AppTheme.success}
                        />
                        {!dockedCompactLabels && (
                          <Text
                            style={[
                              styles.toolLabel,
                              { color: AppTheme.success },
                              isKeepActive && styles.toolLabelActive,
                            ]}
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            minimumFontScale={0.75}
                          >
                            {isNasMode ? '3★入库' : '保留'}
                          </Text>
                        )}
                      </Pressable>
                    </Animated.View>

                    {isNasMode && (
                      <Pressable
                        onPress={handleFourStarPress}
                        hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                        accessibilityRole="button"
                        accessibilityState={{ selected: isFourStarActive }}
                        accessibilityLabel={
                          isFourStarActive ? '4★ 优选（已选中，再点取消）' : '4★ 优选'
                        }
                        style={[
                          styles.toolItem,
                          styles.fourStarToolItem,
                          dockedCompactLabels && styles.toolItemCompact,
                          isFourStarActive && styles.toolItemFourStarActive,
                        ]}
                      >
                        <Ionicons
                          name={isFourStarActive ? 'sparkles' : 'sparkles-outline'}
                          size={19}
                          color={isFourStarActive ? '#FFFFFF' : AppTheme.accent}
                        />
                        {!dockedCompactLabels && (
                          <Text
                            style={[
                              styles.toolLabel,
                              { color: isFourStarActive ? '#FFFFFF' : AppTheme.accent },
                              isFourStarActive && styles.toolLabelActive,
                            ]}
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            minimumFontScale={0.75}
                          >
                            4★优选
                          </Text>
                        )}
                      </Pressable>
                    )}

                    <Animated.View style={[styles.toolItemSlot, favBtnAnim]}>
                      <Pressable
                        onPress={() => handleDockDecisionPress('favorite', isFavActive)}
                        hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                        accessibilityRole="button"
                        accessibilityState={{ selected: isFavActive }}
                        accessibilityLabel={
                          isFavActive
                            ? `${isNasMode ? '5★ 精选' : '精选'}（已选中，再点取消）`
                            : isNasMode
                              ? '5★ 精选'
                              : '精选'
                        }
                        style={[
                          styles.toolItem,
                          dockedCompactLabels && styles.toolItemCompact,
                          isFavActive && styles.toolItemFavActive,
                        ]}
                      >
                        <Ionicons
                          name={isFavActive ? 'star' : 'star-outline'}
                          size={20}
                          color={AppTheme.accentWarm}
                        />
                        {!dockedCompactLabels && (
                          <Text
                            style={[
                              styles.toolLabel,
                              { color: AppTheme.accentWarm },
                              isFavActive && styles.toolLabelActive,
                            ]}
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            minimumFontScale={0.75}
                          >
                            {isNasMode ? '5★精选' : '精选'}
                          </Text>
                        )}
                      </Pressable>
                    </Animated.View>
                  </>
                )}
              </View>

              {/* Phoom 右下常驻实时待结算/待同步星标计数胶囊（短按核对，长按可立即同步） */}
              <Pressable
                onPress={() => {
                  setReviewReturnView('deck');
                  setViewMode('review');
                }}
                onLongPress={() => {
                  if (pendingItems.length > 0) {
                    if (Platform.OS !== 'web') {
                      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                    }
                    setExitSheetOpen(true);
                  }
                }}
                accessibilityRole="button"
                accessibilityLabel={exitQueuePillModel.accessibilityLabel}
                style={({ pressed }) => [
                  styles.liveTrashPill,
                  dockedCompactLabels && styles.liveTrashPillCompact,
                  exitQueueToneStyle,
                  pressed && { opacity: 0.78 },
                ]}
              >
                <View style={styles.liveTrashTextCol}>
                  <Text style={styles.liveTrashCount} numberOfLines={1}>
                    {exitQueuePillModel.primaryText}
                  </Text>
                  {!dockedCompactLabels && (
                    <Text style={styles.liveTrashBytes} numberOfLines={1}>
                      {!isNasMode && trashBytes > 0
                        ? `${exitQueuePillModel.secondaryText} · ${formatCompactSize(trashBytes)}`
                        : exitQueuePillModel.secondaryText}
                    </Text>
                  )}
                </View>
                <Ionicons
                  name={exitQueueIconName}
                  size={15}
                  color={exitQueueToneColor}
                />
                <Ionicons name="chevron-forward" size={13} color={AppTheme.textSecondary} />
              </Pressable>
            </View>
            {Platform.OS === 'web' && (
              <Text style={styles.webShortcutHint}>
                {gestureMode === 'phoom_up'
                  ? '快捷键：↑ 淘汰 · ↓ 跳过 · ←/→ 切图 · 1/3/5/0 直标 · F 验脸 · ? 帮助 · Z 撤销'
                  : '快捷键：← 淘汰 · → 保留 · ↑ 精选 · ↓ 跳过 · [/] 切图 · 1/3/5/0 直标 · ? 帮助 · Z 撤销'}
              </Text>
            )}
          </View>
          );
        })()}

        {deckModalsElement}
      </View>
    );
  }

  // === 视图 3：待结算 / 全部已标网格复查页 ===
  if (viewMode === 'review') {
    const remainingDeckCount = Math.max(0, deckState.assets.length - deckState.currentIndex);
    return (
      <PhotoCullReviewView
        layout={layout}
        reviewColumns={reviewColumns}
        reviewCellSize={reviewCellSize}
        isNasMode={isNasMode}
        isStarOnlyGuardActive={isStarOnlyGuardActive}
        reviewSourceMode={reviewSourceMode}
        onChangeReviewSourceMode={(mode) => {
          setReviewSourceMode(mode);
          setMultiSelectMode(false);
          setSelectedReviewIds({});
        }}
        reviewTab={reviewTab}
        onChangeReviewTab={(nextTab) => {
          setReviewTab(nextTab);
          setMultiSelectMode(false);
          setSelectedReviewIds({});
        }}
        activeReviewTabs={activeReviewTabs}
        reviewTabCounts={reviewTabCounts}
        annotatedAllCount={annotatedTabCounts.all}
        activeReviewDisplayEntries={activeReviewDisplayEntries}
        pendingItems={pendingItems}
        trashBytes={trashBytes}
        multiSelectMode={multiSelectMode}
        onSetMultiSelectMode={setMultiSelectMode}
        selectedReviewIds={selectedReviewIds}
        onSetSelectedReviewIds={setSelectedReviewIds}
        onToggleSelectReview={handleToggleSelectReview}
        onBatchRetagSelected={handleBatchRetagSelected}
        undoCount={undoCount}
        lastHistoryEntry={lastHistoryEntry}
        lastActionSummary={lastActionSummary}
        onUndo={handleUndo}
        onBack={handleReviewBack}
        onOpenAuditAtAsset={(assetId) => setAuditStageState({ open: true, initialAssetId: assetId })}
        commitNotice={commitNotice}
        errorMsg={errorMsg}
        floatingDebugEnabled={floatingDebugEnabled}
        onCopyDiagnostics={handleCopyInlineDiagnostics}
        onExportDiagnostics={handleExportInlineDiagnostics}
        remoteScopeSwitchOffer={remoteScopeSwitchOffer}
        onFollowRemoteScope={() => {
          if (remoteScopeSwitchOffer) {
            applyRemoteSessionToLocal(remoteScopeSwitchOffer, cameraPresets, {
              switchToHome: true,
            });
          }
        }}
        onDismissRemoteScope={() => setRemoteScopeSwitchOffer(null)}
        reviewBaseScopeKey={reviewBaseScopeKey}
        reviewNasAnnotated={reviewNasAnnotated}
        activeNasStarCounts={activeNasStarCounts}
        onCancelAlbumScan={cancelNasAlbumAnnotatedScan}
        onRestartAlbumScan={() => void startNasAlbumAnnotatedScan()}
        onReloadServerAnnotated={(reset) => void loadNasReviewAnnotatedPage({ reset })}
        postCommitStarBatchDone={postCommitStarBatchDone}
        postCommitOneStarAssets={postCommitOneStarAssets}
        committedOneStarAssets={committedOneStarAssets}
        currentFotoUserId={currentFotoUserId}
        onOpenOneStarCleanup={openOneStarCleanup}
        mapAssetUri={mapAssetUri}
        submitting={submitting}
        nasCommitFailedCount={nasCommitFailedCount}
        onCommitBatch={() => void handleCommitBatch()}
        remainingDeckCount={remainingDeckCount}
        onNavigateViewMode={(mode) => setViewMode(mode)}
        modalsSlot={
          <>
            <AssetPreviewModal
              visible={previewState?.mode === 'review'}
          asset={previewState?.mode === 'review' ? mapAssetUri(previewState.asset) : null}
          pendingItem={
            previewState?.mode === 'review'
              ? deckState.pendingMutations[previewState.asset.id] ?? null
              : null
          }
          indexLabel={
            previewReviewIdx >= 0
              ? `${previewReviewIdx + 1} / ${filteredReviewItems.length}`
              : undefined
          }
          canStepPrev={previewReviewIdx > 0}
          canStepNext={previewReviewIdx >= 0 && previewReviewIdx < filteredReviewItems.length - 1}
          onStepPrev={() => {
            if (previewReviewIdx > 0) {
              setPreviewState({ mode: 'review', asset: filteredReviewItems[previewReviewIdx - 1].asset });
            }
          }}
          onStepNext={() => {
            if (previewReviewIdx >= 0 && previewReviewIdx < filteredReviewItems.length - 1) {
              setPreviewState({ mode: 'review', asset: filteredReviewItems[previewReviewIdx + 1].asset });
            }
          }}
          onRescue={(assetId) => {
            handleRescuePending(assetId);
            setPreviewState(null);
          }}
          onChangeNasStar={
            isNasMode
              ? (assetId, starRating) => {
                  dispatchDeck({ type: 'UPDATE_PENDING_STAR', assetId, starRating });
                }
              : undefined
          }
          nasCfg={nasCfg}
          fotoSid={fotoSid}
          nasSpace={activePreset?.space ?? nasSpace}
          passphrase={nasSelectedAlbum?.passphrase}
          pinnedSha256={pinnedFingerprint}
          onVideoFrameCached={handleVideoFrameCached}
          onOpenInfo={handleOpenPhotoInfoFromPreview}
          onClose={() => setPreviewState(null)}
        />
        {auditStageModalElement}
        {photoInfoOverlayElement}
        <NasLogoutConfirmModal
        visible={logoutModalOpen}
        account={nasCfg.account || accountInput}
        sessionLabel="NAS 相册会话"
        clearDeviceTrust={logoutClearDeviceTrust}
        onToggleClearDeviceTrust={() => setLogoutClearDeviceTrust((v) => !v)}
        busy={logoutBusy}
        onCancel={() => {
          if (!logoutBusy) setLogoutModalOpen(false);
        }}
        onConfirm={() => void handleConfirmNasLogout()}
      />
            {cleanupModalElement}
          </>
        }
      />
    );
  }

  // === 视图 1：Phoom Collections 整理台首页 ===
  const visibleSmartScopes = SCOPES.filter(
    (sc) =>
      sc.id !== 'all' &&
      (sc.id !== 'nas_folder' || source === 'synology' || scopeCounts.nas_folder > 0),
  );
  const scannedQualityCount = Object.keys(effectiveQualityIndex).filter((id) =>
    qualityCombinedAssets.some((a) => a.id === id),
  ).length;

  return (
    <PhotoCullHomeView
      layout={layout}
      source={source}
      isNasMode={isNasMode}
      gestureMode={gestureMode}
      sortOrder={sortOrder}
      loading={loading}
      loadingMore={loadingMore}
      submitting={submitting}
      hasMoreAssets={hasMoreAssets}
      allAssetsCount={allAssets.length}
      errorMsg={errorMsg}
      commitNotice={commitNotice}
      floatingDebugEnabled={floatingDebugEnabled}
      nasCfg={nasCfg}
      nasAccountDisplay={nasCfg.account || accountInput}
      fotoSid={fotoSid}
      hasTrustedDevice={hasTrustedDevice}
      canQuickNasLogin={canQuickNasLogin}
      authBusy={authBusy}
      nasSessionConnectionLabel={nasSessionConnectionLabel}
      nasSessionScopeLabel={nasSessionScopeLabel}
      nasSpace={nasSpace}
      nasBrowseMode={nasBrowseMode}
      nasSelectedFolder={nasSelectedFolder}
      nasSelectedAlbum={nasSelectedAlbum}
      nasRatingFilter={nasRatingFilter}
      recentNasScopes={recentNasScopes}
      cameraPresets={cameraPresets}
      activePreset={activePreset}
      isStarOnlyGuardActive={isStarOnlyGuardActive}
      timeAnchorConfig={timeAnchorConfig}
      globalOneStarBadgeCount={globalOneStarBadgeCount}
      committedOneStarAssets={committedOneStarAssets}
      reviewStarOneCount={reviewTabCounts.star_1}
      missingPresetInfo={missingPresetInfo}
      localPerm={localPerm}
      annotationBreakdown={annotationBreakdown}
      activeNasStarCounts={activeNasStarCounts}
      nasPrimaryDeckCount={nasPrimaryDeckCount}
      scopeCounts={scopeCounts}
      visibleSmartScopes={visibleSmartScopes}
      monthSlices={monthSlices}
      activeCapsules={activeCapsules}
      pendingItems={pendingItems}
      trashBytes={trashBytes}
      maxImageCacheMb={storagePolicy.maxImageCacheMb}
      quickCacheUsage={quickCacheUsage}
      suspectCount={pendingSuspectAssetIds.size}
      scannedQualityCount={scannedQualityCount}
      resetConfirmOpen={resetConfirmOpen}
      activePrimaryPoolCount={activePrimaryPool.length}
      activePrimaryResumeIndex={activePrimaryResumeIndex}
      activePrimaryScope={activePrimaryScope}
      onSourceSwitch={handleSourceSwitch}
      onOpenHandoffModal={(mode) => setHandoffModalState({ open: true, mode })}
      onOpenNasLogin={openNasModal}
      onQuickNasLogin={handleQuickNasLogin}
      onOpenLogoutModal={openLogoutModal}
      onRefreshCurrentSource={(resetScopeToRoot) =>
        void refreshSource(resetScopeToRoot ? (isNasMode ? 'synology' : undefined) : undefined, {
          resetPoolBeforeFetch: true,
          ...(resetScopeToRoot ? { resetScopeToRoot: true } : {}),
        })
      }
      onOpenGlobalOneStarCenter={() => {
        if (!fotoSid || !nasCfg.host) {
          openNasModal();
          return;
        }
        setGlobalOneStarOpen(true);
      }}
      onOpenDupCleanup={() => {
        if (!fotoSid || !nasCfg.host) {
          openNasModal();
          return;
        }
        setDupCleanupOpen(true);
      }}
      onNasSpaceSwitch={handleNasSpaceSwitch}
      onActivatePreset={handleActivatePreset}
      onOpenScopeBrowser={(initialTab, pickForPresetOnly) => {
        if (!fotoSid || !nasCfg.host) {
          openNasModal();
          return;
        }
        setScopeBrowserState({ open: true, initialTab, pickForPresetOnly });
      }}
      onNasRatingFilterChange={handleNasRatingFilterChange}
      onSelectRecentNasScope={handleSelectRecentNasScope}
      onOpenNewPresetModal={() =>
        setPresetModalState({
          open: true,
          editing: null,
          initialDraft: {
            space: nasSpace,
            folderPath:
              nasBrowseMode === 'folder' && nasSelectedFolder
                ? nasSelectedFolder.path
                : '/camera-inbox',
          },
        })
      }
      onOpenEditPresetModal={(preset) => setPresetModalState({ open: true, editing: preset })}
      onTogglePinPreset={handleTogglePinPreset}
      onOpenOneStarCleanup={openOneStarCleanup}
      onExpandLimitedLibrary={() => {
        void openLimitedLibraryPicker().then(() => refreshSource('local'));
      }}
      onCopyDiagnostics={handleCopyInlineDiagnostics}
      onExportDiagnostics={handleExportInlineDiagnostics}
      onOpenScopeDeck={(nextScope, monthKey) => openScopeDeck(nextScope, monthKey ?? null)}
      onOpenAnnotatedReviewTab={(tab) => {
        setReviewSourceMode('annotated');
        setReviewTab(tab);
        setReviewReturnView('home');
        setViewMode('review');
      }}
      onOpenPendingReview={() => {
        setReviewSourceMode(pendingItems.length > 0 ? 'pending' : 'annotated');
        setReviewTab('all');
        setReviewReturnView('home');
        setViewMode('review');
      }}
      onToggleSortOrder={handleToggleSortOrder}
      onOpenProgressGrid={handleOpenProgressGridFromHome}
      onOpenQualityEntry={
        pendingSuspectAssetIds.size > 0 ? handleOpenSuspectTriage : handleOpenQualityScanSheet
      }
      onOpenQualityScanSheet={handleOpenQualityScanSheet}
      onLoadMoreAssets={() => void handleLoadMoreAssets()}
      onResetPress={handleResetPress}
      onCancelResetConfirm={() => setResetConfirmOpen(false)}
      onConfirmResetReviewed={performResetReviewed}
      onStickySyncPress={() => {
        if (isNasMode) {
          void handleCommitBatch({ silentAlertOnSuccess: true });
        } else {
          setReviewSourceMode('pending');
          setReviewTab('all');
          setReviewReturnView('home');
          setViewMode('review');
        }
      }}
      modalsSlot={
        <>
          <NasConnectionLoginModal
        auth={nasAuth}
        accessoryIdPrefix="photo-cull-login"
        title="连接群晖 Synology Photos"
        hintText="凭据加密存放在本机系统钥匙串（与 NAS 下载器共享），连接后可在整理台随时切换共享/个人空间、文件夹与相册。"
        submitLabel="连接群晖 NAS"
        logoutLabel="退出相册会话"
        accentTone="warm"
      />

      <DeviceHandoffModal
        visible={handoffModalState.open}
        initialMode={handoffModalState.mode}
        onClose={() => setHandoffModalState((prev) => ({ ...prev, open: false }))}
        onImportApplied={handleHandoffImportApplied}
      />

      <CameraPresetModal
        visible={presetModalState.open}
        editingPreset={presetModalState.editing}
        initialDraft={presetModalState.initialDraft}
        timeAnchors={timeAnchorConfig.anchors}
        onCreateTimeAnchor={() => {
          setPresetModalState((prev) => ({ ...prev, open: false }));
          openTimeAnchorModalDeferred({ editing: null, returnToPreset: true });
        }}
        onSave={handleSavePreset}
        onDelete={handleDeletePreset}
        onOpenFolderTree={(targetSpace) => {
          if (!fotoSid || !nasCfg.host) {
            setPresetModalState((prev) => ({ ...prev, open: false }));
            openNasModal();
            return;
          }
          setNasSpace(targetSpace);
          setPresetModalState((prev) => ({ ...prev, open: false }));
          setScopeBrowserState({
            open: true,
            initialTab: 'folder',
            pickForPresetOnly: true,
          });
        }}
        onClose={() => setPresetModalState({ open: false, editing: null, initialDraft: null })}
      />

      <NasScopeBrowserModal
        visible={scopeBrowserState.open}
        cfg={nasCfg}
        sid={fotoSid}
        initialTab={scopeBrowserState.initialTab}
        space={activePreset ? activePreset.space : nasSpace}
        pickForPresetOnly={scopeBrowserState.pickForPresetOnly}
        onSelectFolder={(sel) => {
          setScopeBrowserState((prev) => ({ ...prev, open: false }));
          if (scopeBrowserState.pickForPresetOnly) {
            setPresetModalState((prev) => ({
              open: true,
              editing: prev.editing,
              initialDraft: {
                space: sel.space,
                folderPath: sel.folderPath,
                name: prev.editing?.name ?? (sel.folderPath.split('/').filter(Boolean).pop() || '相机预设'),
              },
            }));
            return;
          }
          setActivePresetId(null);
          setMissingPresetInfo(null);
          setNasSpace(sel.space);
          if (sel.folderId === 0) {
            setNasBrowseMode('timeline');
            setNasSelectedFolder(null);
            setNasSelectedAlbum(null);
            markLocalNasSessionChanged({
              nasSpace: sel.space,
              nasBrowseMode: 'timeline',
              nasFolder: null,
              nasAlbum: null,
              activePresetId: null,
            });
            void refreshSource('synology', {
              space: sel.space,
              browseMode: 'timeline',
              folderPath: '',
              folderId: undefined,
              album: null,
              presetForError: null,
              resetPoolBeforeFetch: true,
              resetScopeToRoot: true,
            });
          } else {
            setNasBrowseMode('folder');
            setNasSelectedFolder({ id: sel.folderId, path: sel.folderPath });
            setNasSelectedAlbum(null);
            recordRecentNasScope({
              key: `folder:${sel.space}:${sel.folderPath}`,
              label: sel.folderPath.split('/').filter(Boolean).pop() || sel.folderPath,
              space: sel.space,
              browseMode: 'folder',
              folder: { id: sel.folderId, path: sel.folderPath },
            });
            markLocalNasSessionChanged({
              nasSpace: sel.space,
              nasBrowseMode: 'folder',
              nasFolder: { id: sel.folderId, path: sel.folderPath },
              nasAlbum: null,
              activePresetId: null,
            });
            void refreshSource('synology', {
              space: sel.space,
              browseMode: 'folder',
              folderId: sel.folderId,
              folderPath: sel.folderPath,
              album: null,
              presetForError: null,
              resetPoolBeforeFetch: true,
              resetScopeToRoot: true,
            });
          }
        }}
        onCreatePresetFromFolder={(sel) => {
          setScopeBrowserState((prev) => ({ ...prev, open: false }));
          setPresetModalState({
            open: true,
            editing: null,
            initialDraft: {
              space: sel.space,
              folderPath: sel.folderPath,
              name: sel.folderName,
            },
          });
        }}
        onSelectAlbum={(album) => {
          setScopeBrowserState((prev) => ({ ...prev, open: false }));
          setActivePresetId(null);
          setMissingPresetInfo(null);
          setNasSpace('personal');
          setNasBrowseMode('album');
          setNasSelectedAlbum(album);
          setNasSelectedFolder(null);
          recordRecentNasScope({
            key: `album:personal:${album.id}`,
            label: album.name,
            space: 'personal',
            browseMode: 'album',
            album,
          });
          markLocalNasSessionChanged({
            nasSpace: 'personal',
            nasBrowseMode: 'album',
            nasAlbum: album,
            nasFolder: null,
            activePresetId: null,
          });
          void refreshSource('synology', {
            space: 'personal',
            browseMode: 'album',
            album,
            folderId: undefined,
            folderPath: '',
            presetForError: null,
            resetPoolBeforeFetch: true,
            resetScopeToRoot: true,
          });
        }}
        onClose={() => setScopeBrowserState((prev) => ({ ...prev, open: false }))}
      />
      <NasLogoutConfirmModal
        visible={logoutModalOpen}
        account={nasCfg.account || accountInput}
        sessionLabel="NAS 相册会话"
        clearDeviceTrust={logoutClearDeviceTrust}
        onToggleClearDeviceTrust={() => setLogoutClearDeviceTrust((v) => !v)}
        busy={logoutBusy}
        onCancel={() => {
          if (!logoutBusy) setLogoutModalOpen(false);
        }}
        onConfirm={() => void handleConfirmNasLogout()}
      />
      {cleanupModalElement}
      {auditStageModalElement}
      {globalOneStarModalElement}
      {dupCleanupModalElement}
      {photoInfoOverlayElement}
      {progressGridModalElement}
          {suspectModalsElement}
        </>
      }
    />
  );
}


