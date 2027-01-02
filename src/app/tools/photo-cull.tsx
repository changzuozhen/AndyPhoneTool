/**
 * 光筛 · 相册滑卡整理（Phoom 风格重构版）：
 * - Collections 整理台：未整理主卡 + 排序切换 + 智能分类分组列表 + 月份切片 + 快捷相册 Monogram 预览
 * - 全屏沉浸滑卡台：四向快筛 / Phoom 上滑删双模式、背景卡与底栏按钮 60/120fps 跟手联动、照片下方单行等宽元数据、二层底栏 + 实时待删角标胶囊
 * - 待结算复查网格：分类筛选 Tab + 3 列暗房网格 + 大图预览弹窗（防误救回）+ Phoom 批量多选救回
 * - 完整保留：Reanimated worklet 缩放状态机、一键撤销与 AsyncStorage 对账、NAS 登录弹窗 1:1 键盘工具栏
 */
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Clipboard from 'expo-clipboard';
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
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  TextInput,
  type TextInputInstance,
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

import { FloatingDebugOverlay } from '@/components/diagnostics/FloatingDebugOverlay';
import { DeviceHandoffModal } from '@/components/handoff/DeviceHandoffModal';
import { KeyboardDoneAccessory } from '@/components/KeyboardDoneAccessory';
import {
  NasCertTrustCard,
  NasLoginErrorBox,
  NasLogoutConfirmModal,
  NasOtpStepSection,
  NasSessionStatusBar,
} from '@/components/NasLoginStatusCards';
import { NasPasswordInput } from '@/components/NasPasswordInput';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ResponsiveContainer } from '@/components/ResponsiveContainer';
import { ScreenHeader } from '@/components/ScreenHeader';
import {
  LiquidGlassContainer,
  LiquidGlassSurface,
  SegmentedControl,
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
  buildEffectiveReviewedMap,
  computeAnnotatedTabCounts,
  computeLocalCommitMutations,
  computeMonthSlices,
  computePendingTabCounts,
  computeScopeCounts,
  createInitialDeckState,
  cullDeckReducer,
  cycleZoomLockMode,
  DEFAULT_FAVORITE_ALBUM,
  type DeckQuickFilterMode,
  extractCommittedOneStarNasAssets,
  filterAssetsByScope,
  filterNasAssetsByRating,
  filterPendingByTab,
  findNextFilteredIndex,
  formatAssetMetaLine,
  formatCompactSize,
  formatCompactUndoAction,
  formatDurationSec,
  formatLastActionLabel,
  formatNasStarLabel,
  getCapsuleMonogram,
  getDeckQuickFilterLabel,
  matchesAnnotatedReviewFilter,
  matchesDeckQuickFilter,
  matchesPendingScopeFilter,
  mergePaginatedAssets,
  type NasStarCounts,
  reconcileLocalPersistedReviewedIds,
  reconcileNasCleanupCandidates,
  reconcileReviewedIds,
  resolveAssetReviewBadge,
  resolveBurstGroupRejectOthersIds,
  resolveCurrentAssetMark,
  resolveNasThumbConcurrency,
  runWithConcurrencyLimit,
  shouldOfferPostCommitCleanup,
  type AnnotatedReviewEntry,
} from '@/lib/photo-cull/cullEngine';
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
import { computeCullAnnotationBreakdown } from '@/lib/photo-cull/cullProgressMetrics';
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
import { cycleFaceIndex, matchFaceAcrossFrames } from '@/lib/photo-cull/faceZoomMath';
import {
  type GestureGuideTab,
  hasSeenFaceInspectGuide,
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
import {
  formatBytesHuman,
  resolveImageViewCachePolicy,
} from '@/lib/storage/storagePolicy';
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
  fetchNasRatingCountsByStar,
  NAS_PAGE_SIZE,
  NasFolderNotFoundError,
  NasSharedSpaceRestrictedError,
  resolveNasThumbnailUriIfPinned,
  resolveNasVisionCacheUri,
  scanNasAlbumAnnotatedAssets,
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
import {
  classifyNasNetworkError,
  detectSuspiciousNasHost,
  evaluateAutoClipboardOtp,
  extractOtpFromClipboard,
  formatBytes,
  normalizeNasServerEndpoint,
  sanitizeOtpCode,
} from '@/lib/synology/formEncoding';
import {
  clearPinnedCertFingerprint,
  clearStoredDeviceIdForConfig,
  DEFAULT_NAS_CONFIG,
  getPinnedCertFingerprint,
  getStoredDeviceIdForConfig,
  getStoredPassword,
  getStoredSid,
  loadNasConfig,
  loginSynologySession,
  logoutSynologySession,
  pinCertFingerprint,
  resolveQuickConnectConfig,
  saveNasConfig,
  subscribeNasAuthChanges,
  SynologyApiError,
  SynologyNetworkError,
  SynologyOtpInvalidError,
  SynologyTlsUntrustedError,
  SynologyTwoFactorRequiredError,
  tryReconnectQuickConnect,
  trySilentRelogin,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';
import {
  formatQuickConnectRouteLabel,
  looksLikeQuickConnectInput,
  normalizeQuickConnectId,
} from '@/lib/synology/quickConnectLogic';
import { launchSynologySecureSignIn } from '@/lib/synology/secureSignInLauncher';

const PHOTO_CULL_NAS_ACCESSORY_IDS = {
  qcId: 'photo-cull-nas-qcid-kb',
  host: 'photo-cull-nas-host-kb',
  port: 'photo-cull-nas-port-kb',
  account: 'photo-cull-nas-account-kb',
  password: 'photo-cull-nas-password-kb',
  otp: 'photo-cull-nas-otp-kb',
} as const;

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
  }>({ open: false, initialAssetId: null });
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

  // 群晖 NAS 相册会话（QuickConnect / 直连 + 两段式 OTP + 可信设备 device_id，无目录/空间输入强绑定）
  const [nasCfg, setNasCfg] = useState<NasServerConfig>(DEFAULT_NAS_CONFIG);
  const [fotoSid, setFotoSid] = useState<string | null>(null);
  const [nasModalOpen, setNasModalOpen] = useState(false);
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
  const [homeNasStarCounts, setHomeNasStarCounts] = useState<{
    scopeKey: string;
    counts: NasStarCounts;
  } | null>(null);
  const [reviewNasAnnotated, setReviewNasAnnotated] = useState<{
    scopeKey: string;
    assets: CullAsset[];
    nextOffset: number;
    hasMore: boolean;
    loading: boolean;
    loadingMore: boolean;
    scanned: number;
    total: number | null;
    starCounts: NasStarCounts | null;
    mode: 'idle' | 'server_filter' | 'album_scan';
    cancelled: boolean;
    error: string | null;
  }>({
    scopeKey: '',
    assets: [],
    nextOffset: 0,
    hasMore: false,
    loading: false,
    loadingMore: false,
    scanned: 0,
    total: null,
    starCounts: null,
    mode: 'idle',
    cancelled: false,
    error: null,
  });
  const reviewScanCancelRef = useRef<{ cancelled: boolean }>({ cancelled: false });
  const reviewLoadEpochRef = useRef<number>(0);
  const syncAppStateRef = useRef(AppState.currentState);
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const prevViewModeForGcRef = useRef(viewMode);
  const [nasLoginStep, setNasLoginStep] = useState<'credentials' | 'otp'>('credentials');
  const [connectionMode, setConnectionMode] = useState<'direct' | 'quickconnect'>('direct');
  const [qcIdInput, setQcIdInput] = useState('');
  const [resolvingStage, setResolvingStage] = useState<string | null>(null);
  const [hostInput, setHostInput] = useState('');
  const [portInput, setPortInput] = useState('5001');
  const [schemeInput, setSchemeInput] = useState<'https' | 'http'>('https');
  const [accountInput, setAccountInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [otpInput, setOtpInput] = useState('');
  const [rememberDevice, setRememberDevice] = useState(true);
  const [hasTrustedDevice, setHasTrustedDevice] = useState(false);
  const [otpRequiredNotice, setOtpRequiredNotice] = useState<string | null>(null);
  const [clipboardHasContent, setClipboardHasContent] = useState(false);
  const [clipboardNotice, setClipboardNotice] = useState<string | null>(null);
  const [secureSignInNotice, setSecureSignInNotice] = useState<string | null>(null);
  const [logoutModalOpen, setLogoutModalOpen] = useState(false);
  const [logoutClearDeviceTrust, setLogoutClearDeviceTrust] = useState(true);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const logoutBusyRef = useRef(false);
  logoutBusyRef.current = logoutBusy;
  const [authBusy, setAuthBusy] = useState(false);
  const [nasModalError, setNasModalError] = useState<string | null>(null);
  const [nasErrorDetail, setNasErrorDetail] = useState<string | null>(null);
  const [nasCanSwitchHttp, setNasCanSwitchHttp] = useState(false);
  const [pendingCertTrust, setPendingCertTrust] = useState<SynologyTlsUntrustedError | null>(null);
  const [pinnedFingerprint, setPinnedFingerprint] = useState<string | null>(null);
  const [resolvedNasUris, setResolvedNasUris] = useState<Record<string, string>>({});
  const silentReloginInFlightRef = useRef(false);
  const qcReresolveInFlightRef = useRef(false);
  const resolvedQcCfgRef = useRef<NasServerConfig | null>(null);
  const preJumpClipboardRef = useRef<string | null>(null);
  const lastAutoSubmittedOtpRef = useRef<string | null>(null);
  const prevAppStateRef = useRef(AppState.currentState);
  const authBusyRef = useRef(authBusy);
  authBusyRef.current = authBusy;
  const handleNasLoginRef = useRef<
    ((override?: { scheme?: 'https' | 'http'; port?: number; otpCode?: string; skipResolve?: boolean }) => Promise<void>) | null
  >(null);

  const nasScrollRef = useRef<ScrollViewInstance>(null);
  const qcIdInputRef = useRef<TextInputInstance>(null);
  const hostInputRef = useRef<TextInputInstance>(null);
  const portInputRef = useRef<TextInputInstance>(null);
  const accountInputRef = useRef<TextInputInstance>(null);
  const passwordInputRef = useRef<TextInputInstance>(null);
  const otpInputRef = useRef<TextInputInstance>(null);
  const iosAccessoryId = (id: string) => (Platform.OS === 'ios' ? id : undefined);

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
    const unsubNasAuth = subscribeNasAuthChanges(() => {
      void getStoredSid('Foto')
        .then((nextSid) => {
          const prevSid = fotoSidRef.current;
          if (!nextSid && prevSid) {
            fotoSidRef.current = null;
            setFotoSid(null);
            setResolvedNasUris({});
            setServerTotalItemCount(null);
            clearFotoApiInfoCache();
            if (!logoutBusyRef.current && sourceRef.current === 'synology') {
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
          } else if (nextSid && nextSid !== prevSid) {
            setFotoSid(nextSid);
          }
        })
        .catch(() => {});
    });
    return () => {
      unsubUiPrefs();
      unsubDeckDisplay();
      unsubCapsules();
      unsubTimeAnchors();
      unsubNasAuth();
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

  const clearNasModalErrors = useCallback(() => {
    setNasModalError(null);
    setNasErrorDetail(null);
    setNasCanSwitchHttp(false);
  }, []);

  const checkClipboardForOtp = useCallback(async () => {
    try {
      const has = await Clipboard.hasStringAsync();
      setClipboardHasContent(has);
    } catch {
      setClipboardHasContent(false);
    }
  }, []);

  const snapshotClipboardBaseline = useCallback(async () => {
    try {
      const has = await Clipboard.hasStringAsync();
      setClipboardHasContent(has);
      preJumpClipboardRef.current = has ? await Clipboard.getStringAsync() : '';
    } catch {
      preJumpClipboardRef.current = '';
      setClipboardHasContent(false);
    }
  }, []);

  const enterNasOtpStep = useCallback(
    (notice?: string) => {
      setNasLoginStep('otp');
      setOtpInput('');
      setOtpRequiredNotice(notice ?? null);
      setClipboardNotice(null);
      setSecureSignInNotice(null);
      lastAutoSubmittedOtpRef.current = null;
      clearNasModalErrors();
      setPendingCertTrust(null);
      setNasModalOpen(true);
      void snapshotClipboardBaseline();
      setTimeout(() => otpInputRef.current?.focus(), 180);
    },
    [clearNasModalErrors, snapshotClipboardBaseline],
  );

  const openNasModal = useCallback(() => {
    clearNasModalErrors();
    setPendingCertTrust(null);
    setShowPassword(false);
    setNasLoginStep('credentials');
    setResolvingStage(null);
    setOtpInput('');
    setOtpRequiredNotice(null);
    setClipboardNotice(null);
    setSecureSignInNotice(null);
    setNasModalOpen(true);
  }, [clearNasModalErrors]);

  const closeNasModal = useCallback(() => {
    Keyboard.dismiss();
    setShowPassword(false);
    setPendingCertTrust(null);
    setNasLoginStep('credentials');
    setResolvingStage(null);
    setOtpInput('');
    setOtpRequiredNotice(null);
    setClipboardNotice(null);
    setSecureSignInNotice(null);
    preJumpClipboardRef.current = null;
    lastAutoSubmittedOtpRef.current = null;
    setNasModalOpen(false);
  }, []);

  useEffect(() => {
    if (!nasModalOpen || nasLoginStep !== 'otp') return;
    prevAppStateRef.current = AppState.currentState;
    void checkClipboardForOtp();
    const sub = AppState.addEventListener('change', (nextState) => {
      const prevState = prevAppStateRef.current;
      prevAppStateRef.current = nextState;
      if (prevState === 'active' && nextState !== 'active') {
        if (preJumpClipboardRef.current === null) {
          void snapshotClipboardBaseline();
        }
        return;
      }
      if (prevState !== 'active' && nextState === 'active') {
        void (async () => {
          try {
            const has = await Clipboard.hasStringAsync();
            setClipboardHasContent(has);
            if (!has) return;
            const currentRaw = await Clipboard.getStringAsync();
            const evaluated = evaluateAutoClipboardOtp({
              baselineRaw: preJumpClipboardRef.current,
              currentRaw,
              lastAutoSubmittedOtp: lastAutoSubmittedOtpRef.current,
              authBusy: authBusyRef.current,
            });
            if (evaluated.shouldAutoSubmit && evaluated.otpCode) {
              preJumpClipboardRef.current = currentRaw;
              lastAutoSubmittedOtpRef.current = evaluated.otpCode;
              setOtpInput(evaluated.otpCode);
              clearNasModalErrors();
              setClipboardNotice('已自动读取新增的 6 位验证码，正在自动登录…');
              logActionEvent('nas.auth.otp_auto_clipboard', '切回前台识别新增 6 位 OTP 并自动提交');
              if (handleNasLoginRef.current) {
                void handleNasLoginRef.current({ otpCode: evaluated.otpCode, skipResolve: true });
              }
            }
          } catch {
            // 剪贴板读取失败时静默保持手动输入能力
          }
        })();
      }
    });
    return () => sub.remove();
  }, [checkClipboardForOtp, clearNasModalErrors, nasLoginStep, nasModalOpen, snapshotClipboardBaseline]);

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
      setReviewNasAnnotated((prev) => {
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
      setHomeNasStarCounts(null);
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
          applyNasLocalRatingRollback(
            lastEntry.assetId,
            revertedRating,
            lastEntry.newPending?.asset ?? lastEntry.prevPending?.asset ?? null,
          );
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
              logActionEvent('cull.nas.undo_cloud_revert', '撤销已上云星标并同步回退群晖评分', {
                meta: {
                  revertedRating,
                  succeededCount: res.succeededCount,
                  failedCount: res.failedCount,
                },
              });
            })
            .catch(() => {});
        }
      }
    },
    [applyNasLocalRatingRollback, fotoSid, nasCfg, nasSpace],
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
    const wasAlreadyCloudSynced = Boolean(
      lastEntry &&
        lastEntry.source === 'synology' &&
        lastEntry.decision &&
        lastEntry.decision !== 'skip' &&
        !(lastEntry.assetId in curDeck.pendingMutations),
    );
    pendingCapsuleRef.current = null;
    if (Platform.OS !== 'web') {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }
    dispatchDeck({ type: 'UNDO' });
    if (lastEntry) {
      revertSideEffectsForUndoneEntry(lastEntry, wasAlreadyCloudSynced);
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

  // Web / 桌面浏览器滑卡快捷键（仅在滑卡台、无弹窗、非输入态下生效）
  useEffect(() => {
    if (Platform.OS !== 'web' || viewMode !== 'deck') return;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;

    const hasOpenOverlay =
      Boolean(previewState) ||
      photoInfoModalOpen ||
      exitSheetOpen ||
      nasModalOpen ||
      logoutModalOpen ||
      cleanupModalOpen ||
      progressGridOpen ||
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
        topCardRef.current?.triggerSwipe('trash');
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        topCardRef.current?.triggerSwipe('keep');
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        topCardRef.current?.triggerSwipe('favorite');
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        topCardRef.current?.triggerSwipe('skip');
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
    cleanupModalOpen,
    exitSheetOpen,
    handleUndo,
    logoutModalOpen,
    nasModalOpen,
    photoInfoModalOpen,
    presetModalState.open,
    previewState,
    progressGridOpen,
    resetConfirmOpen,
    scopeBrowserState.open,
    viewMode,
  ]);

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
    (entry: AnnotatedReviewEntry, target: RetagTarget) => {
      dispatchDeck({
        type: 'RETAG_ASSET',
        assetId: entry.assetId,
        asset: entry.asset,
        target,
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
        setReviewNasAnnotated((prev) => {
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
        setHomeNasStarCounts(null);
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
  const [guideHydrated, setGuideHydrated] = useState(false);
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
    void hasSeenFaceInspectGuide(AsyncStorage)
      .then((seen) => {
        if (mounted) {
          setGuideHasSeen(seen);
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
        setConnectionMode(effectiveCfg.connectionMode ?? 'direct');
        setQcIdInput(effectiveCfg.quickConnectId ?? '');
        setHostInput(effectiveCfg.host);
        setPortInput(String(effectiveCfg.port));
        setSchemeInput(effectiveCfg.scheme);
        setAccountInput(effectiveCfg.account);
        if (pass) setPasswordInput(pass);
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
          setConnectionMode(cfg.connectionMode ?? 'direct');
          setQcIdInput(cfg.quickConnectId ?? '');
          setHostInput(cfg.host);
          setPortInput(String(cfg.port));
          setSchemeInput(cfg.scheme);
          setAccountInput(cfg.account);
          if (pass) setPasswordInput(pass);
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
      if (activeFilter === 'unreviewed' || activeFilter === 'rejected') {
        const predicted = cullDeckReducer(curDeck, decideAction);
        const curNext = predicted.assets[predicted.currentIndex];
        const nextMatches =
          Boolean(curNext) &&
          matchesDeckQuickFilter({
            asset: curNext,
            pending: predicted.pendingMutations[curNext.id] ?? null,
            reviewedDecision: predicted.reviewedIds[curNext.id],
            isSessionSkipped: predicted.sessionSkippedIds.includes(curNext.id),
            filterMode: activeFilter,
            suspectAssetIds: pendingSuspectAssetIdsRef.current,
          });
        if (!nextMatches) {
          const nextIdx = findNextFilteredIndex({
            assets: predicted.assets,
            startIndex: curDeck.currentIndex,
            delta: 1,
            filterMode: activeFilter,
            pendingMutations: predicted.pendingMutations,
            reviewedIds: predicted.reviewedIds,
            sessionSkippedIds: predicted.sessionSkippedIds,
            suspectAssetIds: pendingSuspectAssetIdsRef.current,
            wrap: false,
          });
          if (nextIdx >= 0) {
            dispatchDeck({ type: 'JUMP_TO_INDEX', index: nextIdx });
          } else {
            showBoundaryNotice('当前筛选已全部处理完', 1600);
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

  const refreshTrustStatus = useCallback(
    async (
      rawMode: 'direct' | 'quickconnect',
      rawQcId: string,
      rawHost: string,
      rawPort: string,
      rawScheme: 'https' | 'http',
      rawAccount: string,
    ) => {
      const cleanAcc = rawAccount.trim();
      if (rawMode === 'quickconnect') {
        const qcId = normalizeQuickConnectId(rawQcId);
        const did =
          qcId && cleanAcc
            ? await getStoredDeviceIdForConfig({
                ...DEFAULT_NAS_CONFIG,
                connectionMode: 'quickconnect',
                quickConnectId: qcId,
                account: cleanAcc,
              })
            : null;
        setHasTrustedDevice(Boolean(did));
        setPinnedFingerprint(null);
        return;
      }
      const fallbackPort = Number(rawPort) || (rawScheme === 'https' ? 5001 : 5000);
      const normalized = normalizeNasServerEndpoint(rawHost, rawScheme, fallbackPort);
      if (!normalized.host) {
        setPinnedFingerprint(null);
        setHasTrustedDevice(false);
        return;
      }
      const [fp, did] = await Promise.all([
        normalized.scheme === 'https'
          ? getPinnedCertFingerprint(normalized.host, normalized.port)
          : Promise.resolve(null),
        cleanAcc
          ? getStoredDeviceIdForConfig({
              ...DEFAULT_NAS_CONFIG,
              connectionMode: 'direct',
              scheme: normalized.scheme,
              host: normalized.host,
              port: normalized.port,
              account: cleanAcc,
            })
          : Promise.resolve(null),
      ]);
      setPinnedFingerprint(fp);
      setHasTrustedDevice(Boolean(did));
    },
    [],
  );

  useEffect(() => {
    if (!nasModalOpen) return;
    void refreshTrustStatus(
      connectionMode,
      qcIdInput,
      hostInput,
      portInput,
      schemeInput,
      accountInput,
    );
  }, [accountInput, connectionMode, hostInput, nasModalOpen, portInput, qcIdInput, refreshTrustStatus, schemeInput]);

  const suspiciousHostHint = useMemo(
    () => detectSuspiciousNasHost(hostInput, accountInput),
    [accountInput, hostInput],
  );

  const canOfferQuickConnectSwitch = useMemo(
    () => connectionMode === 'direct' && looksLikeQuickConnectInput(hostInput),
    [connectionMode, hostInput],
  );

  const nasEndpointSummary = useMemo(() => {
    if (connectionMode === 'quickconnect' && resolvedQcCfgRef.current) {
      const r = resolvedQcCfgRef.current;
      return `QC: ${r.quickConnectId}（${formatQuickConnectRouteLabel(r.resolvedRoute)}） · ${accountInput.trim()}`;
    }
    const fallbackPort = Number(portInput) || (schemeInput === 'https' ? 5001 : 5000);
    const normalized = normalizeNasServerEndpoint(hostInput, schemeInput, fallbackPort);
    return `${normalized.scheme}://${normalized.host}:${normalized.port} · ${accountInput.trim()}`;
  }, [accountInput, connectionMode, hostInput, portInput, schemeInput]);

  const handleOpenSecureSignIn = async () => {
    setSecureSignInNotice(null);
    await snapshotClipboardBaseline();
    logActionEvent('nas.auth.launch_secure_signin', '从相册模块点击拉起 Secure SignIn', {
      meta: { platform: Platform.OS, module: 'Foto' },
    });
    const res = await launchSynologySecureSignIn();
    if (!res.ok) {
      setSecureSignInNotice(res.message ?? '未能拉起群晖 Secure SignIn');
    }
  };

  const handlePasteOtpFromClipboard = async () => {
    try {
      const text = await Clipboard.getStringAsync();
      const extracted = extractOtpFromClipboard(text);
      if (extracted) {
        setOtpInput(extracted);
        clearNasModalErrors();
        setClipboardNotice('已从剪贴板填入 6 位验证码，点击下方验证');
      } else {
        setClipboardNotice('剪贴板中未识别到 6 位数字验证码，请先在 Secure SignIn 复制验证码');
      }
    } catch {
      setClipboardNotice('无法读取剪贴板，请手动输入 6 位验证码');
    }
  };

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

  const handleNasLogin = async (override?: {
    scheme?: 'https' | 'http';
    port?: number;
    otpCode?: string;
    skipResolve?: boolean;
  }) => {
    Keyboard.dismiss();
    const cleanAcc = accountInput.trim();
    const effectiveOtp =
      override?.otpCode !== undefined
        ? sanitizeOtpCode(override.otpCode)
        : nasLoginStep === 'otp'
          ? sanitizeOtpCode(otpInput)
          : '';
    if (nasLoginStep === 'otp' && override?.otpCode === undefined && effectiveOtp.length !== 6) {
      setNasModalError('请输入或粘贴完整的 6 位数字验证码');
      return;
    }

    let nextCfg: NasServerConfig;
    if (connectionMode === 'quickconnect') {
      const qcId = normalizeQuickConnectId(qcIdInput);
      if (!qcId || !cleanAcc || !passwordInput) {
        const msg = '请填写 QuickConnect ID、账号与密码';
        setPendingCertTrust(null);
        clearNasModalErrors();
        setNasModalError(msg);
        setErrorMsg(msg);
        return;
      }
      setQcIdInput(qcId);
      setAuthBusy(true);
      clearNasModalErrors();
      setPendingCertTrust(null);
      setErrorMsg(null);
      try {
        if (
          (override?.skipResolve || nasLoginStep === 'otp') &&
          resolvedQcCfgRef.current &&
          resolvedQcCfgRef.current.quickConnectId === qcId
        ) {
          nextCfg = {
            ...resolvedQcCfgRef.current,
            account: cleanAcc,
          };
        } else {
          setResolvingStage('正在查询 QuickConnect 目录服务器...');
          nextCfg = await resolveQuickConnectConfig(
            {
              ...nasCfg,
              connectionMode: 'quickconnect',
              quickConnectId: qcId,
              account: cleanAcc,
            },
            (stage) => setResolvingStage(stage),
          );
          resolvedQcCfgRef.current = nextCfg;
          setSchemeInput(nextCfg.scheme);
          setHostInput(nextCfg.host);
          setPortInput(String(nextCfg.port));
        }
        setResolvingStage('正在验证账号...');
      } catch (resolveErr) {
        const msg = resolveErr instanceof Error ? resolveErr.message : String(resolveErr);
        setResolvingStage(null);
        setAuthBusy(false);
        setNasModalError(msg);
        setErrorMsg(msg);
        return;
      }
    } else {
      const targetScheme = override?.scheme ?? schemeInput;
      const fallbackPort =
        override?.port ?? (Number(portInput) || (targetScheme === 'https' ? 5001 : 5000));
      const normalized = normalizeNasServerEndpoint(hostInput, targetScheme, fallbackPort);
      const effectiveScheme = override?.scheme ?? normalized.scheme;
      const effectivePort = override?.port ?? normalized.port;
      if (!normalized.host || !cleanAcc || !passwordInput) {
        const msg = '请填写 NAS 地址、账号与密码';
        setPendingCertTrust(null);
        clearNasModalErrors();
        setNasModalError(msg);
        setErrorMsg(msg);
        return;
      }
      setSchemeInput(effectiveScheme);
      setHostInput(normalized.host);
      setPortInput(String(effectivePort));
      setAuthBusy(true);
      clearNasModalErrors();
      setPendingCertTrust(null);
      setErrorMsg(null);
      nextCfg = {
        ...nasCfg,
        connectionMode: 'direct',
        quickConnectId: '',
        resolvedRoute: undefined,
        scheme: effectiveScheme,
        host: normalized.host,
        port: effectivePort,
        account: cleanAcc,
      };
    }

    try {
      const prevServerKey = activeNasServerKey;
      const nextServerKey = buildNasPendingServerKey(nextCfg);
      const res = await loginSynologySession(nextCfg, passwordInput, 'Foto', {
        otpCode: effectiveOtp || undefined,
        rememberDevice,
      });
      await saveNasConfig(nextCfg);
      setNasCfg(nextCfg);
      setFotoSid(res.sid);
      setHasTrustedDevice(res.deviceTrusted);
      setOtpInput('');
      setNasLoginStep('credentials');
      setResolvingStage(null);
      setOtpRequiredNotice(null);
      setClipboardNotice(null);
      setShowPassword(false);
      clearNasModalErrors();
      setPendingCertTrust(null);
      setResolvedNasUris({});
      setNasModalOpen(false);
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
        cfg: nextCfg,
        sid: res.sid,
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
    } catch (err) {
      if (err instanceof SynologyTlsUntrustedError) {
        setNasLoginStep('credentials');
        setPendingCertTrust(err);
        setNasModalError(err.message);
        setErrorMsg(err.message);
      } else if (err instanceof SynologyTwoFactorRequiredError) {
        setHasTrustedDevice(false);
        enterNasOtpStep(err.message);
      } else if (err instanceof SynologyOtpInvalidError) {
        setNasLoginStep('otp');
        setNasModalError(err.message);
        setErrorMsg(err.message);
      } else if (err instanceof SynologyApiError && err.code === 400) {
        setNasLoginStep('credentials');
        setNasModalError(err.message);
        setErrorMsg(err.message);
      } else if (err instanceof SynologyNetworkError) {
        const hostPrefix =
          connectionMode === 'direct' ? detectSuspiciousNasHost(nextCfg.host, cleanAcc) : null;
        const msg = hostPrefix ? `${hostPrefix}\n\n${err.message}` : err.message;
        setPendingCertTrust(null);
        setNasModalError(msg);
        setNasErrorDetail(err.diagnosticDetail);
        setNasCanSwitchHttp(connectionMode === 'direct' && err.canSwitchToHttp);
        setErrorMsg(err.message);
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        setPendingCertTrust(null);
        setNasModalError(msg);
        setNasCanSwitchHttp(
          connectionMode === 'direct' &&
            nextCfg.scheme === 'https' &&
            classifyNasNetworkError({ errorMessage: msg, scheme: nextCfg.scheme }).canSwitchToHttp,
        );
        setErrorMsg(msg);
      }
    } finally {
      setResolvingStage(null);
      setAuthBusy(false);
    }
  };

  const handleTrustCertAndLogin = async () => {
    if (!pendingCertTrust) return;
    await pinCertFingerprint(
      pendingCertTrust.host,
      pendingCertTrust.port,
      pendingCertTrust.fingerprint,
    );
    setPinnedFingerprint(pendingCertTrust.fingerprint);
    setPendingCertTrust(null);
    await handleNasLogin({ otpCode: '', skipResolve: true });
  };

  const handleSwitchHttpAndLogin = async () => {
    const nextPort = portInput === '5001' || !portInput.trim() ? 5000 : Number(portInput) || 5000;
    setConnectionMode('direct');
    setSchemeInput('http');
    setPortInput(String(nextPort));
    setPendingCertTrust(null);
    await handleNasLogin({ scheme: 'http', port: nextPort, otpCode: '' });
  };

  const handleClearPinnedCert = async () => {
    const fallbackPort = Number(portInput) || (schemeInput === 'https' ? 5001 : 5000);
    const normalized = normalizeNasServerEndpoint(hostInput, schemeInput, fallbackPort);
    if (!normalized.host) return;
    await clearPinnedCertFingerprint(normalized.host, normalized.port);
    setPinnedFingerprint(null);
    setResolvedNasUris({});
  };

  const handleClearTrustedDevice = async () => {
    const cleanAcc = accountInput.trim();
    if (!cleanAcc) return;
    if (connectionMode === 'quickconnect') {
      const qcId = normalizeQuickConnectId(qcIdInput);
      if (!qcId) return;
      await clearStoredDeviceIdForConfig({
        ...DEFAULT_NAS_CONFIG,
        connectionMode: 'quickconnect',
        quickConnectId: qcId,
        account: cleanAcc,
      });
    } else {
      const fallbackPort = Number(portInput) || (schemeInput === 'https' ? 5001 : 5000);
      const normalized = normalizeNasServerEndpoint(hostInput, schemeInput, fallbackPort);
      if (!normalized.host) return;
      await clearStoredDeviceIdForConfig({
        ...DEFAULT_NAS_CONFIG,
        connectionMode: 'direct',
        scheme: normalized.scheme,
        host: normalized.host,
        port: normalized.port,
        account: cleanAcc,
      });
    }
    setHasTrustedDevice(false);
  };

  const handleOtpSubmit = () => {
    Keyboard.dismiss();
    const hasEndpoint =
      connectionMode === 'quickconnect' ? Boolean(qcIdInput.trim()) : Boolean(hostInput.trim());
    if (!authBusy && hasEndpoint && accountInput.trim() && passwordInput) {
      void handleNasLogin();
    }
  };

  handleNasLoginRef.current = handleNasLogin;

  const canQuickNasLogin = useMemo(() => {
    const hasEndpoint =
      connectionMode === 'quickconnect' ? Boolean(qcIdInput.trim()) : Boolean(hostInput.trim());
    return Boolean(hasEndpoint && accountInput.trim() && passwordInput);
  }, [accountInput, connectionMode, hostInput, qcIdInput, passwordInput]);

  const handleQuickNasLogin = useCallback(() => {
    if (authBusy) return;
    openNasModal();
    void handleNasLoginRef.current?.({ otpCode: '' });
  }, [authBusy, openNasModal]);

  const handleConfirmNasLogout = useCallback(async () => {
    if (logoutBusy) return;
    Keyboard.dismiss();
    setLogoutBusy(true);
    try {
      requestEpochRef.current += 1;
      setLoading(false);
      loadingMoreRef.current = false;
      setLoadingMore(false);
      clearFotoApiInfoCache();
      await logoutSynologySession(nasCfg, 'Foto', {
        sid: fotoSid,
        clearDeviceTrust: logoutClearDeviceTrust,
        clearImageCache: true,
      });
      setFotoSid(null);
      if (logoutClearDeviceTrust) {
        setHasTrustedDevice(false);
      }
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
      clearCandidatePool(
        'synology',
        activeNasServerKey,
        'nas_folder',
        null,
        nasRatingFilter,
      );
      setLogoutModalOpen(false);
      setNasModalOpen(false);
      setViewMode((prev) => (prev === 'home' ? prev : 'home'));
      refreshQuickCacheUsage({ force: true });
      setCommitNotice('已安全退出 NAS 会话并清理本地图片缓存（账号密码已保留）');
    } finally {
      setLogoutBusy(false);
    }
  }, [
    activeNasServerKey,
    clearCandidatePool,
    fotoSid,
    logoutBusy,
    logoutClearDeviceTrust,
    nasCfg,
    nasRatingFilter,
  ]);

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
          const updatesPayload = synoItems.map((m) => {
            const rating =
              m.starRating ??
              (m.decision === 'trash' ? 1 : m.decision === 'favorite' ? 5 : 3);
            const itemSpace: SynologyPhotosSpace = m.assetId.startsWith('syno:personal:')
              ? 'personal'
              : 'shared';
            return {
              assetId: m.assetId,
              space: itemSpace,
              itemIds: m.asset.synologyItemIds ?? [],
              rating,
            };
          });
          const ratingByAssetId = new Map(
            updatesPayload.map((u) => [u.assetId, u.rating] as const),
          );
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
          if (res.refreshedSid) {
            setFotoSid(res.refreshedSid);
          }
          if (res.succeededAssetIds.length > 0) {
            committedIds.push(...res.succeededAssetIds);
            const synoItemById = new Map(synoItems.map((m) => [m.assetId, m.asset] as const));
            for (const id of res.succeededAssetIds) {
              const r = ratingByAssetId.get(id);
              if (typeof r === 'number') {
                committedNasRatings.set(id, r);
                if (r === 1) {
                  const baseAsset = synoItemById.get(id);
                  if (baseAsset) {
                    justCommittedOneStar.push({ ...baseAsset, rating: 1 });
                  }
                }
              }
            }
          }
          if (res.succeededCount > 0) {
            setPostCommitStarBatchDone(true);
            setPostCommitOneStarAssets(justCommittedOneStar);
            successNotes.push(`同步群晖星标 ${res.succeededCount} 张（未删除原文件）`);
          }
          if (res.failedCount > 0) {
            setNasCommitFailedCount(res.failedCount);
            failureNotes.push(`群晖星标失败 ${res.failedCount} 张，已保留可一键重试`);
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
      return failSummary === '' && committedIds.length > 0;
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
  const starTabFetchedRef = useRef<Set<string>>(new Set());

  const cancelNasAlbumAnnotatedScan = useCallback(() => {
    reviewScanCancelRef.current.cancelled = true;
    setReviewNasAnnotated((prev) =>
      prev.mode === 'album_scan' && prev.loading
        ? { ...prev, loading: false, cancelled: true }
        : prev,
    );
  }, []);

  const loadNasReviewAnnotatedPage = useCallback(
    async (opts: { reset?: boolean; starFilter?: number }) => {
      if (!isNasMode || !nasCfg.host.trim() || !fotoSid) return;
      if (effectiveNasScopeBrowseMode === 'album') return;
      const targetScopeKey = reviewBaseScopeKey;
      const loadEpoch = opts.reset ? reviewLoadEpochRef.current + 1 : reviewLoadEpochRef.current;
      if (opts.reset) {
        reviewLoadEpochRef.current = loadEpoch;
      }
      const isSpecificStar = typeof opts.starFilter === 'number' && opts.starFilter >= 1 && opts.starFilter <= 5;
      const offset = opts.reset || isSpecificStar ? 0 : reviewNasAnnotated.nextOffset;
      const ratingValues = isSpecificStar ? [opts.starFilter!] : [1, 2, 3, 4, 5];

      setReviewNasAnnotated((prev) => ({
        ...prev,
        scopeKey: targetScopeKey,
        mode: 'server_filter',
        loading: opts.reset ? true : prev.loading,
        loadingMore: !opts.reset,
        cancelled: false,
        error: null,
        ...(opts.reset
          ? { assets: [], nextOffset: 0, hasMore: false, scanned: 0, total: null }
          : {}),
      }));

      try {
        const countsPromise =
          opts.reset && !isSpecificStar
            ? fetchNasRatingCountsByStar(nasCfg, fotoSid, {
                space: effectiveNasScopeSpace,
                browseMode: effectiveNasScopeBrowseMode,
                folderId: effectiveNasScopeFolderId,
                folderPath: effectiveNasScopeFolderPath || undefined,
              })
            : null;
        const page = await executeNasPageFetchWithRecovery(nasCfg, fotoSid, {
          space: effectiveNasScopeSpace,
          browseMode: effectiveNasScopeBrowseMode,
          folderId: effectiveNasScopeFolderId,
          folderPath: effectiveNasScopeFolderPath || undefined,
          sortOrder,
          offset,
          limit: 200,
          enableStemGrouping: activePreset?.enableStemGrouping ?? true,
          includeTotalCount: opts.reset && !isSpecificStar,
          ratingValues,
        });
        const counts = countsPromise ? await countsPromise : null;
        if (loadEpoch !== reviewLoadEpochRef.current) return;
        if (counts) {
          setHomeNasStarCounts({ scopeKey: targetScopeKey, counts });
        }
        setReviewNasAnnotated((prev) => {
          const baseAssets = opts.reset && !isSpecificStar ? [] : prev.assets;
          const byId = new Map<string, CullAsset>();
          for (const a of baseAssets) byId.set(a.id, a);
          for (const a of page.assets) byId.set(a.id, a);
          return {
            scopeKey: targetScopeKey,
            assets: [...byId.values()],
            nextOffset: isSpecificStar ? prev.nextOffset : page.nextOffset,
            hasMore: isSpecificStar ? prev.hasMore : page.hasMore,
            loading: false,
            loadingMore: false,
            scanned: byId.size,
            total:
              counts?.totalRated ??
              (isSpecificStar ? prev.total : page.totalCount ?? prev.total),
            starCounts: counts ?? prev.starCounts,
            mode: 'server_filter',
            cancelled: false,
            error: null,
          };
        });
      } catch (err) {
        if (loadEpoch !== reviewLoadEpochRef.current) return;
        setReviewNasAnnotated((prev) => ({
          ...prev,
          scopeKey: targetScopeKey,
          loading: false,
          loadingMore: false,
          error: err instanceof Error ? err.message : String(err),
        }));
      }
    },
    [
      activePreset?.enableStemGrouping,
      effectiveNasScopeBrowseMode,
      effectiveNasScopeFolderId,
      effectiveNasScopeFolderPath,
      effectiveNasScopeSpace,
      executeNasPageFetchWithRecovery,
      fotoSid,
      isNasMode,
      nasCfg,
      reviewBaseScopeKey,
      reviewNasAnnotated.nextOffset,
      sortOrder,
    ],
  );

  const startNasAlbumAnnotatedScan = useCallback(async () => {
    if (!isNasMode || !nasCfg.host.trim() || !fotoSid) return;
    if (effectiveNasScopeBrowseMode !== 'album' || !effectiveNasScopeAlbum) return;
    reviewScanCancelRef.current.cancelled = true;
    const cancelToken = { cancelled: false };
    reviewScanCancelRef.current = cancelToken;
    const loadEpoch = reviewLoadEpochRef.current + 1;
    reviewLoadEpochRef.current = loadEpoch;
    const targetScopeKey = reviewBaseScopeKey;

    setReviewNasAnnotated({
      scopeKey: targetScopeKey,
      assets: [],
      nextOffset: 0,
      hasMore: false,
      loading: true,
      loadingMore: false,
      scanned: 0,
      total: effectiveNasScopeAlbum.itemCount > 0 ? effectiveNasScopeAlbum.itemCount : null,
      starCounts: null,
      mode: 'album_scan',
      cancelled: false,
      error: null,
    });

    try {
      const result = await scanNasAlbumAnnotatedAssets(nasCfg, fotoSid, {
        albumId: effectiveNasScopeAlbum.id,
        albumName: effectiveNasScopeAlbum.name,
        albumPassphrase: effectiveNasScopeAlbum.passphrase,
        sortOrder,
        enableStemGrouping: true,
        limitPerPage: 500,
        signal: cancelToken,
        onProgress: ({ scanned, total }) => {
          if (loadEpoch !== reviewLoadEpochRef.current) return;
          setReviewNasAnnotated((prev) =>
            prev.scopeKey === targetScopeKey
              ? { ...prev, scanned, total: total ?? prev.total }
              : prev,
          );
        },
      });
      if (loadEpoch !== reviewLoadEpochRef.current) return;
      setReviewNasAnnotated({
        scopeKey: targetScopeKey,
        assets: result.assets,
        nextOffset: result.scannedRawCount,
        hasMore: false,
        loading: false,
        loadingMore: false,
        scanned: result.scannedRawCount,
        total: result.totalRawCount,
        starCounts: result.starCounts,
        mode: 'album_scan',
        cancelled: result.cancelled,
        error: null,
      });
      setHomeNasStarCounts({ scopeKey: targetScopeKey, counts: result.starCounts });
    } catch (err) {
      if (loadEpoch !== reviewLoadEpochRef.current) return;
      setReviewNasAnnotated((prev) => ({
        ...prev,
        scopeKey: targetScopeKey,
        loading: false,
        loadingMore: false,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }, [
    effectiveNasScopeAlbum,
    effectiveNasScopeBrowseMode,
    fotoSid,
    isNasMode,
    nasCfg,
    reviewBaseScopeKey,
    sortOrder,
  ]);

  // 范围变化时取消旧扫描并重置复查全量缓存
  useEffect(() => {
    reviewScanCancelRef.current.cancelled = true;
    reviewLoadEpochRef.current += 1;
    starTabFetchedRef.current.clear();
    setReviewNasAnnotated({
      scopeKey: reviewBaseScopeKey,
      assets: [],
      nextOffset: 0,
      hasMore: false,
      loading: false,
      loadingMore: false,
      scanned: 0,
      total: null,
      starCounts: null,
      mode: 'idle',
      cancelled: false,
      error: null,
    });
    setHomeNasStarCounts((prev) => (prev?.scopeKey === reviewBaseScopeKey ? prev : null));
  }, [reviewBaseScopeKey]);

  // 整理台加载时间线/文件夹的精确云端星级分布（并行 1★–5★ count_with_filter，跳过相册）
  useEffect(() => {
    if (!storageHydrated || !isNasMode || !nasCfg.host.trim() || !fotoSid) return;
    if (effectiveNasScopeBrowseMode === 'album') return;
    if (homeNasStarCounts?.scopeKey === reviewBaseScopeKey) return;
    let alive = true;
    void fetchNasRatingCountsByStar(nasCfg, fotoSid, {
      space: effectiveNasScopeSpace,
      browseMode: effectiveNasScopeBrowseMode,
      folderId: effectiveNasScopeFolderId,
      folderPath: effectiveNasScopeFolderPath || undefined,
    }).then((counts) => {
      if (!alive || !counts) return;
      setHomeNasStarCounts({ scopeKey: reviewBaseScopeKey, counts });
    });
    return () => {
      alive = false;
    };
  }, [
    effectiveNasScopeBrowseMode,
    effectiveNasScopeFolderId,
    effectiveNasScopeFolderPath,
    effectiveNasScopeSpace,
    fotoSid,
    homeNasStarCounts?.scopeKey,
    isNasMode,
    nasCfg,
    reviewBaseScopeKey,
    storageHydrated,
  ]);

  // 进入复查页「全部已标」时自动拉取服务端全量星标（时间线/目录走 list_with_filter，相册走 limit=500 扫描）
  useEffect(() => {
    if (viewMode !== 'review' || reviewSourceMode !== 'annotated') return;
    if (!isNasMode || !nasCfg.host.trim() || !fotoSid) return;
    if (
      reviewNasAnnotated.scopeKey === reviewBaseScopeKey &&
      (reviewNasAnnotated.mode !== 'idle' || reviewNasAnnotated.loading)
    ) {
      return;
    }
    if (effectiveNasScopeBrowseMode === 'album') {
      void startNasAlbumAnnotatedScan();
    } else {
      void loadNasReviewAnnotatedPage({ reset: true });
    }
  }, [
    effectiveNasScopeBrowseMode,
    fotoSid,
    isNasMode,
    loadNasReviewAnnotatedPage,
    nasCfg.host,
    reviewBaseScopeKey,
    reviewNasAnnotated.loading,
    reviewNasAnnotated.mode,
    reviewNasAnnotated.scopeKey,
    reviewSourceMode,
    startNasAlbumAnnotatedScan,
    viewMode,
  ]);

  // 复查页切到特定星级 Tab 且该星级云端总数 > 已加载数时，直查该星级（如一键拉全 46 张 2★）
  useEffect(() => {
    if (viewMode !== 'review' || reviewSourceMode !== 'annotated' || !isNasMode) return;
    if (effectiveNasScopeBrowseMode === 'album') return;
    if (reviewNasAnnotated.scopeKey !== reviewBaseScopeKey || reviewNasAnnotated.loading) return;
    const starMatch = reviewTab.match(/^star_([1-5])$/);
    if (!starMatch) return;
    const star = Number(starMatch[1]);
    const fetchKey = `${reviewBaseScopeKey}|${star}`;
    if (starTabFetchedRef.current.has(fetchKey)) return;
    const sc = reviewNasAnnotated.starCounts;
    const serverStarCount = sc
      ? star === 1
        ? sc.star1
        : star === 2
          ? sc.star2
          : star === 3
            ? sc.star3
            : star === 4
              ? sc.star4
              : sc.star5
      : 0;
    if (serverStarCount <= 0) return;
    const loadedForStar = reviewNasAnnotated.assets.filter((a) => (a.rating ?? 0) === star).length;
    if (loadedForStar >= serverStarCount) return;
    starTabFetchedRef.current.add(fetchKey);
    void loadNasReviewAnnotatedPage({ reset: false, starFilter: star });
  }, [
    effectiveNasScopeBrowseMode,
    isNasMode,
    loadNasReviewAnnotatedPage,
    reviewBaseScopeKey,
    reviewNasAnnotated.assets,
    reviewNasAnnotated.loading,
    reviewNasAnnotated.scopeKey,
    reviewNasAnnotated.starCounts,
    reviewSourceMode,
    reviewTab,
    viewMode,
  ]);

  const activeNasStarCounts = useMemo<NasStarCounts | null>(() => {
    if (!isNasMode) return null;
    if (reviewNasAnnotated.scopeKey === reviewBaseScopeKey && reviewNasAnnotated.starCounts) {
      return reviewNasAnnotated.starCounts;
    }
    if (homeNasStarCounts?.scopeKey === reviewBaseScopeKey) {
      return homeNasStarCounts.counts;
    }
    return null;
  }, [
    homeNasStarCounts,
    isNasMode,
    reviewBaseScopeKey,
    reviewNasAnnotated.scopeKey,
    reviewNasAnnotated.starCounts,
  ]);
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
  const committedOneStarAssets = useMemo(
    () => extractCommittedOneStarNasAssets(allAssets, activeSourcePending),
    [activeSourcePending, allAssets],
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
      enterNasOtpStep,
      fotoSid,
      isStarOnlyGuardActive,
      nasCfg,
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
      onOpenPendingReview={() => setViewMode('review')}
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
      mapAssetUri={mapAssetUri}
      onExecuteCleanup={handleExecuteNasCleanup}
      onRescueThreeStar={(asset) => {
        if (Platform.OS !== 'web') {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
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
        setAuditStageState({ open: true, initialAssetId: asset.id });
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
  const selectedReviewList = useMemo(
    () => filteredReviewItems.filter((it) => selectedReviewIds[it.assetId]),
    [filteredReviewItems, selectedReviewIds],
  );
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

  const handleBatchRescue = () => {
    const ids = selectedReviewList.map((it) => it.assetId);
    if (ids.length === 0) return;
    if (Platform.OS !== 'web') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }
    dispatchDeck({ type: 'RESCUE_BATCH', assetIds: ids });
    setSelectedReviewIds({});
    setMultiSelectMode(false);
    setCommitNotice(`已批量撤回 ${ids.length} 张变更`);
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

  const nasSessionConnectionLabel = useMemo(() => {
    if (nasCfg.connectionMode === 'quickconnect' && nasCfg.quickConnectId) {
      return `QC: ${nasCfg.quickConnectId} · ${formatQuickConnectRouteLabel(nasCfg.resolvedRoute)}`;
    }
    if (nasCfg.host) {
      return `${nasCfg.scheme.toUpperCase()} · ${nasCfg.host}:${nasCfg.port}`;
    }
    if (connectionMode === 'quickconnect' && qcIdInput.trim()) {
      return `QC: ${normalizeQuickConnectId(qcIdInput) || qcIdInput.trim()}`;
    }
    return hostInput.trim() ? `${schemeInput.toUpperCase()} · ${hostInput.trim()}:${portInput || '5001'}` : '未配置连接';
  }, [
    connectionMode,
    hostInput,
    nasCfg.connectionMode,
    nasCfg.host,
    nasCfg.port,
    nasCfg.quickConnectId,
    nasCfg.resolvedRoute,
    nasCfg.scheme,
    portInput,
    qcIdInput,
    schemeInput,
  ]);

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
      try {
        const updatesPayload = nasPending.map((m) => {
          const rating =
            m.starRating ??
            (m.decision === 'trash' ? 1 : m.decision === 'favorite' ? 5 : 3);
          const itemSpace: SynologyPhotosSpace = m.assetId.startsWith('syno:personal:')
            ? 'personal'
            : 'shared';
          return {
            assetId: m.assetId,
            space: itemSpace,
            itemIds: m.asset.synologyItemIds ?? [],
            rating,
          };
        });
        const metaById = new Map(
          nasPending.map((m, idx) => [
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
        setCloudSyncFailedCount((prev) => Math.max(prev, nasPending.length));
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

  const handleRequestExitDeck = useCallback(() => {
    if (Object.keys(deckState.pendingMutations).length > 0) {
      setExitSheetOpen(true);
    } else {
      setViewMode('home');
    }
  }, [deckState.pendingMutations]);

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
      if (ids.length === 0) return;
      const count = ids.length;
      const executeBatch = () => {
        const now = Date.now();
        for (const id of ids) {
          const targetAsset =
            allAssets.find((a) => a.id === id) ??
            deckState.assets.find((a) => a.id === id);
          if (!targetAsset) continue;
          dispatchDeck({
            type: 'RETAG_ASSET',
            assetId: id,
            asset: targetAsset,
            target: isNasMode
              ? { kind: 'nas_star', starRating: 1 }
              : { kind: 'local_decision', decision: 'trash' },
            now,
          });
        }
        if (Platform.OS !== 'web') {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        }
        showBoundaryNotice(
          isNasMode
            ? `已将其余 ${count} 张标 1★ 淘汰`
            : `已将其余 ${count} 张标为待删`,
          1800,
        );
      };
      if (Platform.OS === 'web') {
        executeBatch();
        return;
      }
      Alert.alert(
        isNasMode ? `其余 ${count} 张标 1★ 淘汰？` : `其余 ${count} 张标为待删？`,
        isNasMode
          ? '当前照片保留不改动，同连拍/相似组中尚未标 1★ 的其余照片将标记为 1★ 淘汰（可随时撤销）。'
          : '当前照片保留不改动，同连拍/相似组中尚未标待删的其余照片将标记为待删（结算前可随时撤销）。',
        [
          { text: '取消', style: 'cancel' },
          {
            text: isNasMode ? `标 ${count} 张 1★` : `标 ${count} 张待删`,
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
    const hasPendingOrErrorCloudSync =
      isNasMode && (cloudSyncBusy || cloudSyncFailedCount > 0 || nasPendingCount > 0);
    const showTopBarModeChip =
      deckDisplay.topBarMode === 'full' && deckDisplay.showTopModeChip;
    const showTopBarCloudSyncPill =
      isNasMode && (deckDisplay.topBarMode === 'full' || hasPendingOrErrorCloudSync);
    const showTopBarZoomLockPill =
      (deckDisplay.topBarMode === 'full' || deckState.zoomLocked) &&
      deckDisplay.showZoomLockBadge;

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
        <CullAuditStageModal
          visible={auditStageState.open}
          source={source}
          filterLabel={
            activeReviewTabs.find((t) => t.id === reviewTab)?.label ?? '已标注'
          }
          entries={activeReviewDisplayEntries}
          initialAssetId={auditStageState.initialAssetId}
          undoCount={undoCount}
          mapAssetUri={mapAssetUri}
          onRetag={handleRetagAsset}
          onUndo={handleUndo}
          onOpenInfo={handleOpenPhotoInfoFromPreview}
          onJumpToDeck={(assetId) => {
            dispatchDeck({ type: 'JUMP_TO_ASSET', assetId });
            setViewMode('deck');
          }}
          onClose={() => setAuditStageState({ open: false, initialAssetId: null })}
        />
        {photoInfoOverlayElement}
        <DeckExitConfirmSheet
          visible={exitSheetOpen}
          isNasMode={isNasMode}
          pendingCount={pendingItems.length}
          annotatedCount={annotationBreakdown.loadedAnnotatedCount}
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
                  rejectVisualMode={deckDisplay.rejectVisualMode}
                  onUnmarkCurrent={handleUnmarkCurrent}
                  contentFit={floatingCurrentFit}
                  stageSideInset={0}
                  stageBorderless={true}
                  showCardBadges={deckDisplay.showCardBadges}
                  topOverlayInset={insets.top + (hudVisible && !hudEvading ? 48 : 8)}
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
                {renderCurrentSuspectCardBadge(insets.top + 88)}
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
              <View
                style={[
                  styles.emptyCard,
                  {
                    marginTop: insets.top + 64,
                    marginBottom: insets.bottom + 24,
                  },
                ]}
              >
                <Ionicons name="checkmark-done-circle" size={54} color={AppTheme.accentWarm} />
                <Text style={styles.emptyTitle}>本切片已整理完毕</Text>
                <Text style={styles.emptyDesc}>
                  {isNasMode
                    ? `待同步星标 ${pendingItems.length} 张 · 仅标星不删除原文件`
                    : `待结算 ${pendingItems.length} 张 · 预计释放 ${formatBytes(trashBytes)}`}
                </Text>
                {lastHistoryEntry && (
                  <Text style={styles.emptyLastAction} numberOfLines={1}>
                    最近：{lastActionSummary}
                  </Text>
                )}
                <PrimaryButton
                  label={
                    isNasMode
                      ? `前往待同步星标 (${pendingItems.length})`
                      : `前往待结算队列 (${pendingItems.length})`
                  }
                  onPress={() => {
                    setReviewReturnView('deck');
                    setViewMode('review');
                  }}
                />
                {hasMoreAssets && (
                  <Pressable
                    onPress={() => void handleLoadMoreAssets()}
                    disabled={loadingMore}
                    style={({ pressed }) => [styles.emptyUndoBtn, pressed && { opacity: 0.78 }]}
                  >
                    {loadingMore ? (
                      <ActivityIndicator size="small" color={AppTheme.accentWarm} />
                    ) : (
                      <Ionicons
                        name="cloud-download-outline"
                        size={17}
                        color={AppTheme.accentWarm}
                      />
                    )}
                    <Text style={styles.emptyUndoBtnText}>
                      {loadingMore
                        ? '正在加载下一页...'
                        : `继续加载下一批（已载入 ${allAssets.length} 张）`}
                    </Text>
                  </Pressable>
                )}
                {undoCount > 0 && (
                  <Pressable
                    onPress={handleUndo}
                    accessibilityRole="button"
                    accessibilityLabel={`撤销上一步：${lastActionSummary}`}
                    style={({ pressed }) => [styles.emptyUndoBtn, pressed && { opacity: 0.78 }]}
                  >
                    <Ionicons name="arrow-undo" size={17} color={AppTheme.accentWarm} />
                    <Text style={styles.emptyUndoBtnText}>
                      {undoCount > 1 ? `撤销上一步 (共 ${undoCount} 步)` : '撤销上一步'}
                    </Text>
                  </Pressable>
                )}
              </View>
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
                      accessibilityLabel={`打开全屏缩略图进度定位，当前 ${progressDisplay.chipLabel}，已标 ${currentAnnotatedCount} 张`}
                      style={({ pressed }) => [
                        styles.floatingProgressBtn,
                        pressed && { opacity: 0.78 },
                      ]}
                    >
                      <Ionicons name="grid-outline" size={12} color="#FFD166" />
                      <Text style={styles.deckProgressChipText} numberOfLines={1}>
                        {progressDisplay.chipLabel}
                      </Text>
                      <View style={styles.deckProgressChipSep} />
                      <Text style={styles.deckProgressChipAnnotated} numberOfLines={1}>
                        已标 {currentAnnotatedCount}
                      </Text>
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
                    accessibilityLabel={
                      isNasMode
                        ? `打开待同步星标队列，${annotationBreakdown.labels.deckCornerPrimaryText}`
                        : `打开待结算队列，${annotationBreakdown.labels.deckCornerPrimaryText}`
                    }
                    style={({ pressed }) => [
                      styles.floatingRailPendingBtn,
                      pendingItems.length > 0 && styles.liveTrashPillActive,
                      pressed && { opacity: 0.72 },
                    ]}
                  >
                    <Ionicons
                      name={isNasMode ? 'star-outline' : 'trash-outline'}
                      size={14}
                      color={pendingItems.length > 0 ? AppTheme.accentWarm : AppTheme.textSecondary}
                    />
                    <Text style={styles.floatingRailPendingCount} numberOfLines={1}>
                      {pendingItems.length}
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
                                    {isNasMode ? '1★淘汰' : '删除'}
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
                        accessibilityLabel={
                          isNasMode
                            ? `打开待同步星标队列，${annotationBreakdown.labels.deckCornerPrimaryText}，${annotationBreakdown.labels.deckCornerSubText}，长按可立即同步`
                            : `打开待结算队列，${annotationBreakdown.labels.deckCornerPrimaryText}，${annotationBreakdown.labels.deckCornerSubText}${trashBytes > 0 ? `，预计释放 ${formatCompactSize(trashBytes)}` : ''}`
                        }
                        style={({ pressed }) => [
                          styles.liveTrashPill,
                          styles.floatingLiveTrashPill,
                          floatingCompactLabels && styles.liveTrashPillCompact,
                          pendingItems.length > 0 && styles.liveTrashPillActive,
                          pressed && { opacity: 0.78 },
                        ]}
                      >
                        <View style={styles.liveTrashTextCol}>
                          <Text style={styles.liveTrashCount} numberOfLines={1}>
                            {annotationBreakdown.labels.deckCornerPrimaryText}
                          </Text>
                          {!floatingCompactLabels && (
                            <Text style={styles.liveTrashBytes} numberOfLines={1}>
                              {!isNasMode && trashBytes > 0
                                ? `${annotationBreakdown.labels.deckCornerSubText} · ${formatCompactSize(trashBytes)}`
                                : annotationBreakdown.labels.deckCornerSubText}
                            </Text>
                          )}
                        </View>
                        <Ionicons
                          name={isNasMode ? 'star-outline' : 'trash-outline'}
                          size={15}
                          color={
                            pendingItems.length > 0 ? AppTheme.accentWarm : AppTheme.textSecondary
                          }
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
                accessibilityLabel={`打开全屏缩略图进度定位，当前 ${progressDisplay.chipLabel}，已标 ${currentAnnotatedCount} 张`}
                style={styles.deckProgressChip}
              >
                <Ionicons name="grid-outline" size={12} color={AppTheme.accentWarm} />
                <Text style={styles.deckProgressChipText} numberOfLines={1}>
                  {progressDisplay.chipLabel}
                </Text>
                <View style={styles.deckProgressChipSep} />
                <Text style={styles.deckProgressChipAnnotated} numberOfLines={1}>
                  已标 {currentAnnotatedCount}
                </Text>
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
            <View style={styles.emptyCard}>
              <Ionicons name="checkmark-done-circle" size={54} color={AppTheme.accentWarm} />
              <Text style={styles.emptyTitle}>本切片已整理完毕</Text>
              <Text style={styles.emptyDesc}>
                {isNasMode
                  ? `待同步星标 ${pendingItems.length} 张 · 仅标星不删除原文件`
                  : `待结算 ${pendingItems.length} 张 · 预计释放 ${formatBytes(trashBytes)}`}
              </Text>
              {lastHistoryEntry && (
                <Text style={styles.emptyLastAction} numberOfLines={1}>
                  最近：{lastActionSummary}
                </Text>
              )}
              <PrimaryButton
                label={
                  isNasMode
                    ? `前往待同步星标 (${pendingItems.length})`
                    : `前往待结算队列 (${pendingItems.length})`
                }
                onPress={() => {
                  setReviewReturnView('deck');
                  setViewMode('review');
                }}
              />
              {hasMoreAssets && (
                <Pressable
                  onPress={() => void handleLoadMoreAssets()}
                  disabled={loadingMore}
                  style={({ pressed }) => [styles.emptyUndoBtn, pressed && { opacity: 0.78 }]}
                >
                  {loadingMore ? (
                    <ActivityIndicator size="small" color={AppTheme.accentWarm} />
                  ) : (
                    <Ionicons name="cloud-download-outline" size={17} color={AppTheme.accentWarm} />
                  )}
                  <Text style={styles.emptyUndoBtnText}>
                    {loadingMore
                      ? '正在加载下一页...'
                      : `继续加载下一批（已载入 ${allAssets.length} 张）`}
                  </Text>
                </Pressable>
              )}
              {undoCount > 0 && (
                <Pressable
                  onPress={handleUndo}
                  accessibilityRole="button"
                  accessibilityLabel={`撤销上一步：${lastActionSummary}`}
                  style={({ pressed }) => [styles.emptyUndoBtn, pressed && { opacity: 0.78 }]}
                >
                  <Ionicons name="arrow-undo" size={17} color={AppTheme.accentWarm} />
                  <Text style={styles.emptyUndoBtnText}>
                    {undoCount > 1 ? `撤销上一步 (共 ${undoCount} 步)` : '撤销上一步'}
                  </Text>
                </Pressable>
              )}
            </View>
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
                            {isNasMode ? '1★淘汰' : '删除'}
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
                accessibilityLabel={
                  isNasMode
                    ? `打开待同步星标队列，${annotationBreakdown.labels.deckCornerPrimaryText}，${annotationBreakdown.labels.deckCornerSubText}，长按可立即同步`
                    : `打开待结算队列，${annotationBreakdown.labels.deckCornerPrimaryText}，${annotationBreakdown.labels.deckCornerSubText}${trashBytes > 0 ? `，预计释放 ${formatCompactSize(trashBytes)}` : ''}`
                }
                style={({ pressed }) => [
                  styles.liveTrashPill,
                  dockedCompactLabels && styles.liveTrashPillCompact,
                  pendingItems.length > 0 && styles.liveTrashPillActive,
                  pressed && { opacity: 0.78 },
                ]}
              >
                <View style={styles.liveTrashTextCol}>
                  <Text style={styles.liveTrashCount} numberOfLines={1}>
                    {annotationBreakdown.labels.deckCornerPrimaryText}
                  </Text>
                  {!dockedCompactLabels && (
                    <Text style={styles.liveTrashBytes} numberOfLines={1}>
                      {!isNasMode && trashBytes > 0
                        ? `${annotationBreakdown.labels.deckCornerSubText} · ${formatCompactSize(trashBytes)}`
                        : annotationBreakdown.labels.deckCornerSubText}
                    </Text>
                  )}
                </View>
                <Ionicons
                  name={isNasMode ? 'star-outline' : 'trash-outline'}
                  size={15}
                  color={pendingItems.length > 0 ? AppTheme.accentWarm : AppTheme.textSecondary}
                />
                <Ionicons name="chevron-forward" size={13} color={AppTheme.textSecondary} />
              </Pressable>
            </View>
            {Platform.OS === 'web' && (
              <Text style={styles.webShortcutHint}>
                快捷键：← 淘汰 · → 保留 · ↑ 精选 · ↓ 跳过 · Z 撤销
              </Text>
            )}
          </View>
          );
        })()}

        <DeckDisplaySheet
          visible={displaySheetOpen}
          onClose={() => setDisplaySheetOpen(false)}
          config={deckDisplay}
          onPatchConfig={handlePatchDeckDisplay}
          onSelectPreset={handleSelectDeckPreset}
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
        <CullAuditStageModal
          visible={auditStageState.open}
          source={source}
          filterLabel={
            activeReviewTabs.find((t) => t.id === reviewTab)?.label ?? '已标注'
          }
          entries={activeReviewDisplayEntries}
          initialAssetId={auditStageState.initialAssetId}
          undoCount={undoCount}
          mapAssetUri={mapAssetUri}
          onRetag={handleRetagAsset}
          onUndo={handleUndo}
          onOpenInfo={handleOpenPhotoInfoFromPreview}
          onJumpToDeck={(assetId) => {
            dispatchDeck({ type: 'JUMP_TO_ASSET', assetId });
            setViewMode('deck');
          }}
          onClose={() => setAuditStageState({ open: false, initialAssetId: null })}
        />
        {photoInfoOverlayElement}
        <DeckExitConfirmSheet
          visible={exitSheetOpen}
          isNasMode={isNasMode}
          pendingCount={pendingItems.length}
          annotatedCount={annotationBreakdown.loadedAnnotatedCount}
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
      </View>
    );
  }

  // === 视图 3：待结算网格复查页（Phoom 多选 + 大图预览） ===
  if (viewMode === 'review') {
    const allFilteredSelected =
      filteredReviewItems.length > 0 &&
      selectedReviewList.length === filteredReviewItems.length;
    const remainingDeckCount = Math.max(0, deckState.assets.length - deckState.currentIndex);

    return (
      <View style={[styles.rootDark, { paddingBottom: insets.bottom }]}>
        <Stack.Screen options={{ headerShown: false }} />
        <ScreenHeader
          title={
            multiSelectMode
              ? `已选 ${selectedReviewList.length} 张`
              : isNasMode
                ? `待同步星标 (${pendingItems.length})`
                : `待结算 (${pendingItems.length})`
          }
          onBack={handleReviewBack}
          rightSlot={
            <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
              {filteredReviewItems.length > 0 && (
                <Pressable
                  onPress={() => {
                    if (multiSelectMode) {
                      setMultiSelectMode(false);
                      setSelectedReviewIds({});
                    } else {
                      setMultiSelectMode(true);
                    }
                  }}
                  style={[styles.selectModeBtn, multiSelectMode && styles.selectModeBtnActive]}
                >
                  <Text
                    style={[
                      styles.selectModeText,
                      multiSelectMode && { color: '#090D14' },
                    ]}
                  >
                    {multiSelectMode ? '完成' : '多选'}
                  </Text>
                </Pressable>
              )}
              {undoCount > 0 && (
                <Pressable
                  onPress={handleUndo}
                  accessibilityRole="button"
                  accessibilityLabel={`撤销最近操作：${lastActionSummary}`}
                  style={[styles.slimIconBtn, styles.iconBtnUndoReady]}
                >
                  <Ionicons name="arrow-undo" size={16} color={AppTheme.accentWarm} />
                </Pressable>
              )}
            </View>
          }
        />

        <ResponsiveContainer style={styles.reviewTopMeta}>
          <SegmentedControl
            size="sm"
            tone="warm"
            value={reviewSourceMode}
            onChange={(next) => {
              setReviewSourceMode(next);
              setSelectedReviewIds({});
              setMultiSelectMode(false);
            }}
            options={[
              {
                value: 'annotated',
                label: '全部已标',
                count: annotatedTabCounts.all,
                icon: 'checkmark-done-outline',
              },
              {
                value: 'pending',
                label: isNasMode ? '待同步' : '待提交',
                count: pendingItems.length,
                icon: isNasMode ? 'cloud-upload-outline' : 'layers-outline',
              },
            ]}
          />
          <View style={styles.reviewHeadlineRow}>
            {isNasMode ? (
              <Text style={styles.reviewFreedHeadline}>
                {reviewSourceMode === 'annotated' ? '已标 ' : '待同步星标 '}
                <Text style={{ color: AppTheme.accentWarm }}>
                  {activeReviewDisplayEntries.length} 张
                </Text>
                <Text style={{ color: AppTheme.textSecondary, fontSize: 12, fontWeight: '600' }}>
                  {reviewSourceMode === 'annotated'
                    ? ' · 含☁️已上云与待同步'
                    : ' · 不删除原文件'}
                </Text>
              </Text>
            ) : (
              <Text style={styles.reviewFreedHeadline}>
                {reviewSourceMode === 'annotated' ? (
                  <>
                    已标注 <Text style={{ color: AppTheme.accentWarm }}>{activeReviewDisplayEntries.length} 张</Text>
                  </>
                ) : (
                  <>
                    预计清理 <Text style={{ color: AppTheme.accentWarm }}>{formatBytes(trashBytes)}</Text>
                  </>
                )}
              </Text>
            )}
            {activeReviewDisplayEntries.length > 0 && !multiSelectMode ? (
              <Pressable
                onPress={() => {
                  if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
                  setAuditStageState({
                    open: true,
                    initialAssetId: activeReviewDisplayEntries[0].assetId,
                  });
                }}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={`逐张核对当前 ${activeReviewDisplayEntries.length} 张照片`}
                style={({ pressed }) => [
                  styles.auditStartBtn,
                  pressed && { opacity: 0.8, transform: [{ scale: 0.97 }] },
                ]}
              >
                <Ionicons name="play" size={12} color="#090D14" />
                <Text style={styles.auditStartBtnText}>逐张核对</Text>
              </Pressable>
            ) : null}
          </View>
          <Text style={styles.reviewSubHint}>
            {multiSelectMode
              ? '点选缩略图批量撤回'
              : '点击进连续核对舞台（左右划切图 · 双指放大 · 一键纠错）· 长按多选'}
          </Text>
        </ResponsiveContainer>

        {/* Phoom 分段筛选 Tab */}
        <ResponsiveContainer>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.reviewTabsRow}
            style={styles.reviewTabsScroll}
          >
            {activeReviewTabs.map((tab) => {
              const active = reviewTab === tab.id;
              const count = reviewTabCounts[tab.id];
              return (
                <Pressable
                  key={tab.id}
                  onPress={() => {
                    setReviewTab(tab.id);
                    setSelectedReviewIds({});
                  }}
                  style={[styles.reviewTabPill, active && styles.reviewTabPillActive]}
                >
                  <Text style={[styles.reviewTabLabel, active && styles.reviewTabLabelActive]}>
                    {tab.label}
                  </Text>
                  <Text style={[styles.reviewTabCount, active && styles.reviewTabCountActive]}>
                    {count}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </ResponsiveContainer>

        {(commitNotice ||
          errorMsg ||
          remoteScopeSwitchOffer ||
          (isNasMode && postCommitStarBatchDone) ||
          (isNasMode &&
            reviewSourceMode === 'annotated' &&
            reviewNasAnnotated.scopeKey === reviewBaseScopeKey &&
            (reviewNasAnnotated.loading ||
              reviewNasAnnotated.cancelled ||
              reviewNasAnnotated.error))) && (
          <ResponsiveContainer style={styles.reviewBannersInner}>
            {remoteScopeSwitchOffer && (
              <View style={[styles.cloudAutoJumpBanner, { marginHorizontal: 0, marginTop: 0 }]}>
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
            )}
            {isNasMode &&
              reviewSourceMode === 'annotated' &&
              reviewNasAnnotated.scopeKey === reviewBaseScopeKey &&
              (reviewNasAnnotated.loading ||
                reviewNasAnnotated.cancelled ||
                reviewNasAnnotated.error) && (
                <View style={styles.reviewScanCard}>
                  <View style={styles.reviewScanHeaderRow}>
                    {reviewNasAnnotated.loading ? (
                      <ActivityIndicator size="small" color={AppTheme.accent} />
                    ) : (
                      <Ionicons
                        name={reviewNasAnnotated.error ? 'alert-circle' : 'pause-circle'}
                        size={15}
                        color={reviewNasAnnotated.error ? AppTheme.danger : AppTheme.accentWarm}
                      />
                    )}
                    <Text style={styles.reviewScanText} numberOfLines={2}>
                      {reviewNasAnnotated.mode === 'album_scan'
                        ? reviewNasAnnotated.loading
                          ? `正在扫描相册已标照片 · 已扫 ${reviewNasAnnotated.scanned}${reviewNasAnnotated.total ? ` / ${reviewNasAnnotated.total}` : ''}（找到 ${reviewNasAnnotated.assets.length} 张）`
                          : reviewNasAnnotated.error
                            ? `相册扫描失败：${reviewNasAnnotated.error}`
                            : `已取消扫描（已扫 ${reviewNasAnnotated.scanned}${reviewNasAnnotated.total ? ` / ${reviewNasAnnotated.total}` : ''}）`
                        : reviewNasAnnotated.loading
                          ? '正在从群晖加载全部已标星照片…'
                          : `加载云端已标照片失败：${reviewNasAnnotated.error}`}
                    </Text>
                    {reviewNasAnnotated.mode === 'album_scan' && reviewNasAnnotated.loading ? (
                      <Pressable
                        onPress={cancelNasAlbumAnnotatedScan}
                        hitSlop={6}
                        style={styles.reviewScanActionBtn}
                      >
                        <Text style={styles.reviewScanActionText}>取消</Text>
                      </Pressable>
                    ) : (
                      <Pressable
                        onPress={() =>
                          reviewNasAnnotated.mode === 'album_scan'
                            ? void startNasAlbumAnnotatedScan()
                            : void loadNasReviewAnnotatedPage({ reset: true })
                        }
                        hitSlop={6}
                        style={styles.reviewScanActionBtn}
                      >
                        <Text style={styles.reviewScanActionText}>
                          {reviewNasAnnotated.mode === 'album_scan' ? '重新扫描' : '重试'}
                        </Text>
                      </Pressable>
                    )}
                  </View>
                  {reviewNasAnnotated.mode === 'album_scan' && reviewNasAnnotated.loading ? (
                    <View style={styles.reviewScanTrack}>
                      <View
                        style={[
                          styles.reviewScanFill,
                          {
                            width: `${
                              reviewNasAnnotated.total && reviewNasAnnotated.total > 0
                                ? Math.min(
                                    100,
                                    Math.round(
                                      (reviewNasAnnotated.scanned / reviewNasAnnotated.total) * 100,
                                    ),
                                  )
                                : 12
                            }%`,
                          },
                        ]}
                      />
                    </View>
                  ) : null}
                </View>
              )}
            {commitNotice && (
              <View style={styles.successBanner}>
                <Ionicons name="checkmark-circle" size={15} color={AppTheme.success} />
                <Text style={styles.successBannerText}>{commitNotice}</Text>
              </View>
            )}
            {isNasMode && postCommitStarBatchDone && isStarOnlyGuardActive && (
              <View style={styles.guardSafeBanner}>
                <Ionicons name="shield-checkmark" size={16} color={AppTheme.success} />
                <Text style={styles.guardSafeText}>
                  已完成星标标记，等待下游归档流程处理
                </Text>
              </View>
            )}
            {isNasMode &&
              postCommitStarBatchDone &&
              shouldOfferPostCommitCleanup({
                committedOneStarCount: postCommitOneStarAssets.length,
                starOnlyGuard: isStarOnlyGuardActive,
              }) && (
                <Pressable
                  onPress={() => openOneStarCleanup(postCommitOneStarAssets)}
                  style={({ pressed }) => [
                    styles.stageTwoEntryCard,
                    pressed && { opacity: 0.82 },
                  ]}
                >
                  <Ionicons name="trash-outline" size={16} color={AppTheme.danger} />
                  <Text style={styles.stageTwoEntryText}>
                    前往清理 1★ 淘汰照片（{postCommitOneStarAssets.length} 张）
                  </Text>
                  <Ionicons name="chevron-forward" size={15} color={AppTheme.danger} />
                </Pressable>
              )}
            {errorMsg && (
              <View style={styles.dangerBanner}>
                <Ionicons name="alert-circle" size={15} color={AppTheme.danger} />
                <Text style={styles.dangerBannerText}>{errorMsg}</Text>
                {!floatingDebugEnabled && (
                  <>
                    <Pressable
                      onPress={handleCopyInlineDiagnostics}
                      hitSlop={6}
                      style={styles.dangerGhostBtn}
                    >
                      <Text style={styles.dangerGhostBtnText}>复制诊断</Text>
                    </Pressable>
                    <Pressable
                      onPress={handleExportInlineDiagnostics}
                      hitSlop={6}
                      style={styles.dangerRetryBtn}
                    >
                      <Text style={styles.dangerRetryBtnText}>导出日志</Text>
                    </Pressable>
                  </>
                )}
              </View>
            )}
          </ResponsiveContainer>
        )}

        <FlatList
          key={`review-grid-${reviewColumns}-${reviewSourceMode}`}
          data={activeReviewDisplayEntries}
          keyExtractor={(it) => it.assetId}
          numColumns={reviewColumns}
          style={[
            layout.isWide && {
              maxWidth: layout.contentMaxWidth,
              width: '100%',
              alignSelf: 'center',
            },
          ]}
          contentContainerStyle={styles.reviewGrid}
          columnWrapperStyle={activeReviewDisplayEntries.length > 0 ? { gap: 3 } : undefined}
          onEndReachedThreshold={0.45}
          onEndReached={() => {
            if (
              isNasMode &&
              reviewSourceMode === 'annotated' &&
              reviewNasAnnotated.scopeKey === reviewBaseScopeKey &&
              reviewNasAnnotated.mode === 'server_filter' &&
              reviewNasAnnotated.hasMore &&
              !reviewNasAnnotated.loading &&
              !reviewNasAnnotated.loadingMore
            ) {
              void loadNasReviewAnnotatedPage({ reset: false });
            }
          }}
          ListFooterComponent={
            isNasMode &&
            reviewSourceMode === 'annotated' &&
            reviewNasAnnotated.scopeKey === reviewBaseScopeKey &&
            reviewNasAnnotated.mode === 'server_filter' &&
            (reviewNasAnnotated.hasMore || reviewNasAnnotated.loadingMore) ? (
              <View style={styles.reviewFooterMoreWrap}>
                <Pressable
                  disabled={reviewNasAnnotated.loadingMore}
                  onPress={() => void loadNasReviewAnnotatedPage({ reset: false })}
                  style={({ pressed }) => [
                    styles.reviewFooterMoreBtn,
                    pressed && { opacity: 0.8 },
                  ]}
                >
                  {reviewNasAnnotated.loadingMore ? (
                    <ActivityIndicator size="small" color={AppTheme.accent} />
                  ) : null}
                  <Text style={styles.reviewFooterMoreText}>
                    {reviewNasAnnotated.loadingMore
                      ? '正在加载更多已标照片…'
                      : `已载入 ${reviewNasAnnotated.assets.length}${
                          activeNasStarCounts ? ` / ${activeNasStarCounts.totalRated}` : '+'
                        } 张 · 点击加载更多`}
                  </Text>
                </Pressable>
              </View>
            ) : undefined
          }
          ListEmptyComponent={
            <View style={styles.emptyReviewBox}>
              <Ionicons name="images-outline" size={38} color={AppTheme.textSecondary} />
              <Text style={styles.emptyDesc}>
                {reviewSourceMode === 'annotated'
                  ? '当前分类下暂无已标注照片'
                  : pendingItems.length === 0
                    ? '当前没有待提交的删除、精选或星标记录'
                    : '当前筛选分类下暂无记录'}
              </Text>
            </View>
          }
          renderItem={({ item }) => {
            const isSelected = Boolean(selectedReviewIds[item.assetId]);
            const durationText =
              item.asset.mediaType === 'video' ? formatDurationSec(item.asset.durationSec) : '';
            const badgeColor =
              typeof item.starRating === 'number'
                ? item.starRating === 1
                  ? AppTheme.danger
                  : item.starRating === 2
                    ? '#EAB308'
                    : item.starRating === 3
                      ? AppTheme.success
                      : item.starRating === 4
                        ? AppTheme.accent
                        : AppTheme.accentWarm
                : item.decision === 'trash'
                  ? AppTheme.danger
                  : item.targetAlbumName
                    ? AppTheme.accent
                    : item.decision === 'keep'
                      ? AppTheme.success
                      : AppTheme.accentWarm;
            const rawLabel =
              typeof item.starRating === 'number'
                ? formatNasStarLabel(item.starRating)
                : item.decision === 'trash'
                  ? '待删'
                  : item.targetAlbumName || (item.decision === 'keep' ? '保留' : '精选');
            const badgeLabel =
              isNasMode && item.isCloudSynced
                ? `☁️ ${rawLabel}`
                : isNasMode && item.isPendingSync
                  ? `待·${rawLabel}`
                  : rawLabel;
            const mappedAsset = mapAssetUri(item.asset);

            return (
              <Pressable
                onPress={() => {
                  if (multiSelectMode) {
                    handleToggleSelectReview(item.assetId);
                  } else {
                    setAuditStageState({ open: true, initialAssetId: item.assetId });
                  }
                }}
                onLongPress={() => {
                  if (Platform.OS !== 'web') {
                    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                  }
                  setMultiSelectMode(true);
                  setSelectedReviewIds((prev) => ({ ...prev, [item.assetId]: true }));
                }}
                style={[
                  styles.reviewCell,
                  { width: reviewCellSize, height: reviewCellSize },
                ]}
              >
                {mappedAsset.thumbUri || mappedAsset.uri ? (
                  <Image
                    source={{ uri: mappedAsset.thumbUri || mappedAsset.uri }}
                    style={[styles.cellImg, isSelected && { opacity: 0.45 }]}
                    contentFit="cover"
                    cachePolicy={resolveImageViewCachePolicy(mappedAsset.thumbUri || mappedAsset.uri)}
                  />
                ) : (
                  <View style={[styles.cellPlaceholder, isSelected && { opacity: 0.45 }]}>
                    <Ionicons name="cloud-outline" size={22} color={AppTheme.textSecondary} />
                    <Text style={styles.cellPlaceholderText} numberOfLines={2}>
                      远端待同步
                    </Text>
                  </View>
                )}
                <View style={[styles.cellBadge, { backgroundColor: badgeColor }]}>
                  <Text style={styles.cellBadgeText} numberOfLines={1}>
                    {badgeLabel}
                  </Text>
                </View>

                <View style={styles.cellBottomMeta} pointerEvents="none">
                  {durationText ? (
                    <Text style={styles.cellBottomText}>{durationText}</Text>
                  ) : (
                    <Text style={styles.cellBottomText}>
                      {formatCompactSize(item.asset.fileSize, item.asset.fileSizeEstimated)}
                    </Text>
                  )}
                </View>

                {multiSelectMode && (
                  <View
                    style={[
                      styles.selectCircle,
                      isSelected && styles.selectCircleActive,
                    ]}
                  >
                    {isSelected && <Ionicons name="checkmark" size={13} color="#090D14" />}
                  </View>
                )}
              </Pressable>
            );
          }}
        />

        {(undoCount > 0 || pendingItems.length > 0 || remainingDeckCount > 0) && (
          <View style={styles.reviewFooter}>
            <ResponsiveContainer style={styles.reviewFooterInner}>
            {multiSelectMode ? (
              <View style={styles.batchBar}>
                <Pressable
                  onPress={() => {
                    if (allFilteredSelected) {
                      setSelectedReviewIds({});
                    } else {
                      const next: Record<string, boolean> = {};
                      for (const it of filteredReviewItems) next[it.assetId] = true;
                      setSelectedReviewIds(next);
                    }
                  }}
                  style={styles.batchGhostBtn}
                >
                  <Text style={styles.batchGhostText}>
                    {allFilteredSelected ? '取消全选' : '全选本类'}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={handleBatchRescue}
                  disabled={selectedReviewList.length === 0}
                  style={[
                    styles.batchPrimaryBtn,
                    selectedReviewList.length === 0 && { opacity: 0.35 },
                  ]}
                >
                  <Ionicons name="arrow-undo" size={16} color="#090D14" />
                  <Text style={styles.batchPrimaryText}>
                    撤回所选 ({selectedReviewList.length})
                  </Text>
                </Pressable>
              </View>
            ) : (
              <>
                {lastHistoryEntry && (
                  <Pressable
                    onPress={handleUndo}
                    accessibilityRole="button"
                    accessibilityLabel={`撤销最近操作：${lastActionSummary}`}
                    style={({ pressed }) => [styles.reviewUndoBanner, pressed && { opacity: 0.82 }]}
                  >
                    <View style={styles.undoBannerLeft}>
                      <Ionicons name="arrow-undo-circle" size={18} color={AppTheme.accentWarm} />
                      <Text style={styles.undoBannerSummary} numberOfLines={1} ellipsizeMode="tail">
                        最近：{lastActionSummary}
                      </Text>
                    </View>
                    <View style={styles.undoBannerCta}>
                      <Text style={styles.undoBannerCtaText}>
                        {undoCount > 1 ? `撤销 (${undoCount})` : '撤销'}
                      </Text>
                    </View>
                  </Pressable>
                )}
                {pendingItems.length > 0 ? (
                  <PrimaryButton
                    label={
                      submitting
                        ? isNasMode
                          ? '正在同步星标...'
                          : '正在提交...'
                        : isNasMode && nasCommitFailedCount > 0
                          ? `一键重试失败（${pendingItems.length} 张 · 不删除原文件）`
                          : isNasMode
                            ? `同步提交星标（${pendingItems.length} 张 · 不删除原文件）`
                            : `一次性确认提交 (${pendingItems.length} 张)`
                    }
                    onPress={() => void handleCommitBatch()}
                    disabled={submitting}
                  />
                ) : (
                  remainingDeckCount > 0 && (
                    <View style={styles.batchBar}>
                      <Pressable
                        onPress={() => setViewMode('home')}
                        style={styles.batchGhostBtn}
                      >
                        <Text style={styles.batchGhostText}>返回整理台</Text>
                      </Pressable>
                      <Pressable
                        onPress={() => setViewMode('deck')}
                        style={styles.batchPrimaryBtn}
                      >
                        <Ionicons name="play" size={16} color="#090D14" />
                        <Text style={styles.batchPrimaryText}>
                          继续评审（剩余 {remainingDeckCount} 张）
                        </Text>
                      </Pressable>
                    </View>
                  )
                )}
              </>
            )}
            </ResponsiveContainer>
          </View>
        )}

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
        <CullAuditStageModal
          visible={auditStageState.open}
          source={source}
          filterLabel={
            activeReviewTabs.find((t) => t.id === reviewTab)?.label ?? '已标注'
          }
          entries={activeReviewDisplayEntries}
          initialAssetId={auditStageState.initialAssetId}
          undoCount={undoCount}
          mapAssetUri={mapAssetUri}
          onRetag={handleRetagAsset}
          onUndo={handleUndo}
          onOpenInfo={handleOpenPhotoInfoFromPreview}
          onJumpToDeck={(assetId) => {
            dispatchDeck({ type: 'JUMP_TO_ASSET', assetId });
            setViewMode('deck');
          }}
          onClose={() => setAuditStageState({ open: false, initialAssetId: null })}
        />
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
      </View>
    );
  }

  // === 视图 1：Phoom Collections 整理台首页 ===
  const visibleSmartScopes = SCOPES.filter(
    (sc) => sc.id !== 'all' && (sc.id !== 'nas_folder' || source === 'synology' || scopeCounts.nas_folder > 0),
  );

  return (
    <View style={styles.rootDark}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenHeader
        title="相册整理"
        onBack={() => router.back()}
        rightSlot={
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Pressable
              onPress={() => router.push('/settings' as Href)}
              accessibilityRole="button"
              accessibilityLabel="打开全局设置"
              style={styles.slimIconBtn}
            >
              <Ionicons name="settings-outline" size={16} color={AppTheme.textPrimary} />
            </Pressable>
            <Pressable
              onPress={openNasModal}
              accessibilityRole="button"
              accessibilityLabel="连接群晖 NAS"
              style={styles.slimIconBtn}
            >
              <Ionicons
                name={fotoSid ? 'server' : 'server-outline'}
                size={16}
                color={fotoSid ? AppTheme.success : AppTheme.accentWarm}
              />
            </Pressable>
            <Pressable
              onPress={() =>
                void refreshSource(undefined, {
                  resetPoolBeforeFetch: true,
                })
              }
              accessibilityRole="button"
              accessibilityLabel="刷新相册"
              style={styles.slimIconBtn}
            >
              {loading ? (
                <ActivityIndicator size="small" color={AppTheme.accentWarm} />
              ) : (
                <Ionicons name="refresh" size={16} color={AppTheme.accentWarm} />
              )}
            </Pressable>
          </View>
        }
      />

      <ScrollView
        contentContainerStyle={[
          styles.homeScroll,
          { paddingBottom: Math.max(insets.bottom + 94, 112) },
        ]}
      >
        <ResponsiveContainer
          maxWidth={Math.min(layout.contentMaxWidth, 980)}
          style={styles.homeScrollInner}
        >
        {/* 数据源切换条 */}
        <View style={styles.sourceBar}>
          {[
            { id: 'local' as const, label: '本机相册' },
            { id: 'synology' as const, label: 'NAS 相册' },
            { id: 'demo' as const, label: '演示沙盒' },
          ].map((opt) => (
            <Pressable
              key={opt.id}
              onPress={() => handleSourceSwitch(opt.id)}
              style={[styles.sourceBtn, source === opt.id && styles.sourceBtnActive]}
            >
              <Text style={[styles.sourceText, source === opt.id && styles.sourceTextActive]}>
                {opt.label}
              </Text>
            </Pressable>
          ))}
        </View>

        <View style={styles.handoffEntryRow}>
          <Pressable
            onPress={() => setHandoffModalState({ open: true, mode: 'send' })}
            accessibilityRole="button"
            accessibilityLabel="跨端扫码同步"
            style={({ pressed }) => [styles.handoffEntryPill, pressed && { opacity: 0.8 }]}
          >
            <Ionicons name="qr-code-outline" size={14} color={AppTheme.accent} />
            <Text style={styles.handoffEntryText}>跨端扫码同步</Text>
            <Ionicons name="chevron-forward" size={13} color={AppTheme.textSecondary} />
          </Pressable>
          <Pressable
            onPress={() => setHandoffModalState({ open: true, mode: 'receive' })}
            accessibilityRole="button"
            accessibilityLabel="扫码接续此设备"
            style={({ pressed }) => [styles.handoffScanPill, pressed && { opacity: 0.8 }]}
          >
            <Ionicons name="scan-outline" size={14} color={AppTheme.accentWarm} />
            <Text style={styles.handoffScanText}>扫码接续</Text>
          </Pressable>
        </View>

        {source === 'synology' && (
          <NasSessionStatusBar
            connected={Boolean(fotoSid && nasCfg.host)}
            account={nasCfg.account || accountInput}
            connectionLabel={nasSessionConnectionLabel}
            scopeOrStatusLabel={nasSessionScopeLabel}
            deviceTrusted={hasTrustedDevice}
            canQuickLogin={canQuickNasLogin}
            busy={authBusy}
            accentColor={AppTheme.accentWarm}
            accentTextColor="#090D14"
            onPressQuickLogin={handleQuickNasLogin}
            onPressSettings={openNasModal}
            onPressLogout={() => {
              setLogoutClearDeviceTrust(true);
              setLogoutModalOpen(true);
            }}
          />
        )}

        {source === 'synology' && (
          <View style={styles.nasSpacePanel}>
            {/* 全局 1★ 清理中心入口（跨个人与共享空间直查 rating=1，不受单预设护栏隐藏） */}
            <Pressable
              onPress={() => {
                if (!fotoSid || !nasCfg.host) {
                  openNasModal();
                  return;
                }
                setGlobalOneStarOpen(true);
              }}
              accessibilityRole="button"
              accessibilityLabel="打开全局 1★ 清理中心"
              style={({ pressed }) => [
                styles.stageTwoEntryCard,
                pressed && { opacity: 0.82 },
              ]}
            >
              <Ionicons name="trash-bin-outline" size={16} color={AppTheme.danger} />
              <View style={{ flex: 1 }}>
                <Text style={styles.stageTwoEntryText}>
                  全局 1★ 清理中心
                  {globalOneStarBadgeCount !== null ? `（${globalOneStarBadgeCount} 组）` : ''}
                </Text>
                <Text style={styles.stageTwoEntrySub}>
                  跨个人与共享空间 · 服务端直查 rating=1 · 展开副文件二次确认
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={15} color={AppTheme.danger} />
            </Pressable>

            {/* 重复照片扫描与偏好去重入口（先扫目录差异与建议，按偏好标 1★，再走阶段二安全清理） */}
            <Pressable
              onPress={() => {
                if (!fotoSid || !nasCfg.host) {
                  openNasModal();
                  return;
                }
                setDupCleanupOpen(true);
              }}
              accessibilityRole="button"
              accessibilityLabel="打开重复照片扫描与去重建议"
              style={({ pressed }) => [
                styles.stageTwoEntryCard,
                { borderColor: AppTheme.accentWarm },
                pressed && { opacity: 0.82 },
              ]}
            >
              <Ionicons name="copy-outline" size={16} color={AppTheme.accentWarm} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.stageTwoEntryText, { color: AppTheme.accentWarm }]}>
                  重复照片扫描与去重建议
                </Text>
                <Text style={styles.stageTwoEntrySub}>
                  扫描跨目录重复 · 目录差异对比 · 按偏好标 1★ 再二次确认清理
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={15} color={AppTheme.accentWarm} />
            </Pressable>

            {/* 场景一：空间切换 × 时间线/目录树/个人相册 × 状态筛选 */}
            <View style={styles.segRow}>
              {[
                { id: 'shared' as const, label: '共享空间' },
                { id: 'personal' as const, label: '个人空间' },
              ].map((sp) => {
                const currentSp = activePreset ? activePreset.space : nasSpace;
                const active = currentSp === sp.id;
                return (
                  <Pressable
                    key={sp.id}
                    onPress={() => handleNasSpaceSwitch(sp.id)}
                    style={[styles.segBtn, active && styles.segActive]}
                  >
                    <Text style={[styles.segText, active && { color: '#090D14' }]}>
                      {sp.label}
                    </Text>
                  </Pressable>
                );
              })}
              <Pressable
                onPress={() =>
                  void refreshSource('synology', {
                    resetPoolBeforeFetch: true,
                    resetScopeToRoot: true,
                  })
                }
                disabled={loading}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="强制刷新当前 NAS 评审范围"
                style={[styles.nasInlineRefreshBtn, loading && { opacity: 0.6 }]}
              >
                {loading ? (
                  <ActivityIndicator size="small" color={AppTheme.accentWarm} />
                ) : (
                  <Ionicons name="refresh" size={15} color={AppTheme.accentWarm} />
                )}
              </Pressable>
            </View>

            <View style={styles.segRow}>
              <Pressable
                onPress={() => handleActivatePreset(null)}
                style={[
                  styles.nasModePill,
                  !activePreset && nasBrowseMode === 'timeline' && styles.nasModePillActive,
                ]}
              >
                <Ionicons
                  name="time-outline"
                  size={14}
                  color={
                    !activePreset && nasBrowseMode === 'timeline'
                      ? AppTheme.accentWarm
                      : AppTheme.textSecondary
                  }
                />
                <Text
                  style={[
                    styles.nasModePillText,
                    !activePreset && nasBrowseMode === 'timeline' && { color: AppTheme.accentWarm },
                  ]}
                >
                  全库时间线
                </Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  if (!fotoSid || !nasCfg.host) {
                    openNasModal();
                    return;
                  }
                  setScopeBrowserState({
                    open: true,
                    initialTab: 'folder',
                    pickForPresetOnly: false,
                  });
                }}
                style={[
                  styles.nasModePill,
                  !activePreset && nasBrowseMode === 'folder' && styles.nasModePillActive,
                ]}
              >
                <Ionicons
                  name="folder-open-outline"
                  size={14}
                  color={
                    !activePreset && nasBrowseMode === 'folder'
                      ? AppTheme.accentWarm
                      : AppTheme.textSecondary
                  }
                />
                <Text
                  style={[
                    styles.nasModePillText,
                    !activePreset && nasBrowseMode === 'folder' && { color: AppTheme.accentWarm },
                  ]}
                  numberOfLines={1}
                >
                  {!activePreset && nasBrowseMode === 'folder' && nasSelectedFolder
                    ? nasSelectedFolder.path
                    : '目录树'}
                </Text>
              </Pressable>

              {((activePreset ? activePreset.space : nasSpace) === 'personal') && (
                <Pressable
                  onPress={() => {
                    if (!fotoSid || !nasCfg.host) {
                      openNasModal();
                      return;
                    }
                    setScopeBrowserState({
                      open: true,
                      initialTab: 'album',
                      pickForPresetOnly: false,
                    });
                  }}
                  style={[
                    styles.nasModePill,
                    !activePreset && nasBrowseMode === 'album' && styles.nasModePillActive,
                  ]}
                >
                  <Ionicons
                    name="albums-outline"
                    size={14}
                    color={
                      !activePreset && nasBrowseMode === 'album'
                        ? AppTheme.accentWarm
                        : AppTheme.textSecondary
                    }
                  />
                  <Text
                    style={[
                      styles.nasModePillText,
                      !activePreset && nasBrowseMode === 'album' && { color: AppTheme.accentWarm },
                    ]}
                    numberOfLines={1}
                  >
                    {!activePreset && nasBrowseMode === 'album' && nasSelectedAlbum
                      ? nasSelectedAlbum.name
                      : '相册'}
                  </Text>
                </Pressable>
              )}
            </View>

            {/* 状态筛选器（服务端 rating 唯一进度事实源） */}
            <View style={styles.segRow}>
              {(
                [
                  { id: 'unrated', label: '0★ 未标星' },
                  { id: 'all', label: '全部' },
                  { id: 'one_star', label: '1★ 待清理' },
                ] as const
              ).map((flt) => {
                const active = nasRatingFilter === flt.id;
                return (
                  <Pressable
                    key={flt.id}
                    onPress={() => handleNasRatingFilterChange(flt.id)}
                    style={[styles.nasFilterChip, active && styles.nasFilterChipActive]}
                  >
                    <Text
                      style={[
                        styles.nasFilterChipText,
                        active && { color: AppTheme.accentWarm, fontWeight: '800' },
                      ]}
                    >
                      {flt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {/* 最近审过的目录 / 相册横向快切胶囊 */}
            {recentNasScopes.length > 0 && (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.recentScopesRow}
                style={styles.recentScopesScroll}
              >
                <Text style={styles.recentScopesLabel}>最近：</Text>
                {recentNasScopes.map((entry) => {
                  const isCurrent =
                    !activePreset &&
                    ((entry.browseMode === 'album' &&
                      nasBrowseMode === 'album' &&
                      nasSelectedAlbum?.id === entry.album?.id) ||
                      (entry.browseMode === 'folder' &&
                        nasBrowseMode === 'folder' &&
                        nasSpace === entry.space &&
                        nasSelectedFolder?.path === entry.folder?.path));
                  return (
                    <Pressable
                      key={entry.key}
                      onPress={() => handleSelectRecentNasScope(entry)}
                      style={({ pressed }) => [
                        styles.recentScopeChip,
                        isCurrent && styles.recentScopeChipActive,
                        pressed && { opacity: 0.78 },
                      ]}
                    >
                      <Ionicons
                        name={entry.browseMode === 'album' ? 'albums-outline' : 'folder-outline'}
                        size={12}
                        color={isCurrent ? AppTheme.accentWarm : AppTheme.textSecondary}
                      />
                      <Text
                        style={[
                          styles.recentScopeChipText,
                          isCurrent && { color: AppTheme.accentWarm, fontWeight: '800' },
                        ]}
                        numberOfLines={1}
                      >
                        {entry.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}

            {/* 场景二：相机评审预设列表（新建 / 编辑 / 置顶 / 一键直达沉浸滑卡） */}
            <View style={styles.presetSectionHeader}>
              <Text style={styles.presetSectionTitle}>相机评审预设</Text>
              <Pressable
                onPress={() =>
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
                hitSlop={6}
                style={styles.presetAddBtn}
              >
                <Ionicons name="add" size={14} color={AppTheme.accentWarm} />
                <Text style={styles.presetAddBtnText}>新建预设</Text>
              </Pressable>
            </View>

            {cameraPresets.length === 0 ? (
              <Pressable
                onPress={() =>
                  setPresetModalState({
                    open: true,
                    editing: null,
                    initialDraft: { space: nasSpace, folderPath: '/camera-inbox' },
                  })
                }
                style={styles.presetEmptyCard}
              >
                <Ionicons name="camera-outline" size={18} color={AppTheme.accentWarm} />
                <Text style={styles.presetEmptyText}>
                  配置常用相机导入收件箱（如 /camera-inbox），一键开启 RAW+JPG 成组仅标星快筛
                </Text>
              </Pressable>
            ) : (
              <View style={styles.groupedCard}>
                {cameraPresets.map((preset, idx) => {
                  const active = activePreset?.id === preset.id;
                  return (
                    <React.Fragment key={preset.id}>
                      {idx > 0 && <View style={styles.rowDivider} />}
                      <View style={[styles.presetRow, active && styles.presetRowActive]}>
                        <Pressable
                          onPress={() => handleActivatePreset(preset)}
                          style={styles.presetRowMain}
                        >
                          <View
                            style={[
                              styles.rowIconBox,
                              {
                                borderColor: active
                                  ? AppTheme.accentWarm
                                  : 'rgba(255,179,71,0.3)',
                              },
                            ]}
                          >
                            <Ionicons
                              name={preset.pinned ? 'pin' : 'camera-outline'}
                              size={16}
                              color={AppTheme.accentWarm}
                            />
                          </View>
                          <View style={styles.rowTextCol}>
                            <Text style={styles.rowTitle} numberOfLines={1}>
                              {preset.name}
                            </Text>
                            <Text style={styles.rowDesc} numberOfLines={1}>
                              {preset.space === 'shared' ? '共享' : '个人'} · {preset.folderPath}
                              {preset.enableStemGrouping ? ' · 成组' : ''}
                              {preset.starOnlyGuard ? ' · 仅标星保护' : ''}
                              {preset.timeAnchorId
                                ? (() => {
                                    const bound = timeAnchorConfig.anchors.find(
                                      (a) => a.id === preset.timeAnchorId,
                                    );
                                    return bound ? ` · ${bound.emoji}${bound.label}` : '';
                                  })()
                                : ''}
                            </Text>
                          </View>
                        </Pressable>
                        <Pressable
                          onPress={() => handleTogglePinPreset(preset.id)}
                          hitSlop={6}
                          accessibilityRole="button"
                          accessibilityLabel={preset.pinned ? '取消置顶' : '置顶预设'}
                          style={styles.presetActionIcon}
                        >
                          <Ionicons
                            name={preset.pinned ? 'star' : 'star-outline'}
                            size={15}
                            color={preset.pinned ? AppTheme.accentWarm : AppTheme.textSecondary}
                          />
                        </Pressable>
                        <Pressable
                          onPress={() => setPresetModalState({ open: true, editing: preset })}
                          hitSlop={6}
                          accessibilityRole="button"
                          accessibilityLabel={`编辑预设 ${preset.name}`}
                          style={styles.presetActionIcon}
                        >
                          <Ionicons
                            name="options-outline"
                            size={16}
                            color={AppTheme.textSecondary}
                          />
                        </Pressable>
                      </View>
                    </React.Fragment>
                  );
                })}
              </View>
            )}

            {activePreset?.starOnlyGuard && (
              <View style={styles.guardSafeBanner}>
                <Ionicons name="shield-checkmark-outline" size={15} color={AppTheme.success} />
                <Text style={styles.guardSafeText}>
                  相机预设 · 仅标星安全模式（不会直接删除原文件）
                </Text>
              </View>
            )}

            {nasRatingFilter === 'one_star' && !isStarOnlyGuardActive && (
              committedOneStarAssets.length > 0 ? (
                <Pressable
                  onPress={() => openOneStarCleanup(committedOneStarAssets)}
                  style={({ pressed }) => [
                    styles.stageTwoEntryCard,
                    pressed && { opacity: 0.82 },
                  ]}
                >
                  <Ionicons name="trash-outline" size={16} color={AppTheme.danger} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.stageTwoEntryText}>
                      前往清理 1★ 淘汰照片（{committedOneStarAssets.length} 张）
                    </Text>
                    <Text style={styles.stageTwoEntrySub}>
                      展开成组 RAW/JPG/XML 文件清单并经二次确认后清理
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={15} color={AppTheme.danger} />
                </Pressable>
              ) : (
                reviewTabCounts.star_1 > 0 && (
                  <View style={styles.warnNoticeBox}>
                    <Ionicons name="information-circle-outline" size={16} color={AppTheme.accentWarm} />
                    <Text style={styles.noticeText}>
                      当前有 {reviewTabCounts.star_1} 张 1★ 草稿尚未写回群晖，请先进入待同步星标提交后再执行清理。
                    </Text>
                  </View>
                )
              )
            )}

            {missingPresetInfo && (
              <View style={styles.missingFolderCard}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Ionicons name="alert-circle-outline" size={16} color={AppTheme.accentWarm} />
                  <Text style={styles.missingFolderTitle}>{missingPresetInfo.message}</Text>
                </View>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Pressable
                    onPress={() =>
                      setPresetModalState({
                        open: true,
                        editing: missingPresetInfo.preset,
                      })
                    }
                    style={styles.inlineActionBtn}
                  >
                    <Text style={styles.inlineActionBtnText}>编辑预设路径</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      if (!fotoSid || !nasCfg.host) {
                        openNasModal();
                        return;
                      }
                      setScopeBrowserState({
                        open: true,
                        initialTab: 'folder',
                        pickForPresetOnly: false,
                      });
                    }}
                    style={styles.inlineActionBtn}
                  >
                    <Text style={styles.inlineActionBtnText}>浏览目录树重选</Text>
                  </Pressable>
                </View>
              </View>
            )}
          </View>
        )}

        {source === 'local' && localPerm === 'limited' && (
          <Pressable
            onPress={() => {
              void openLimitedLibraryPicker().then(() => refreshSource('local'));
            }}
            style={styles.warnNoticeBox}
          >
            <Ionicons name="images-outline" size={16} color={AppTheme.accentWarm} />
            <Text style={styles.noticeText}>当前为受限照片权限，点此扩展允许访问的照片范围</Text>
          </Pressable>
        )}

        {commitNotice && (
          <View style={styles.successBanner}>
            <Ionicons name="checkmark-circle" size={15} color={AppTheme.success} />
            <Text style={styles.successBannerText}>{commitNotice}</Text>
          </View>
        )}

        {errorMsg && (
          <View style={styles.dangerBanner}>
            <Ionicons name="alert-circle" size={15} color={AppTheme.danger} />
            <Text style={styles.dangerBannerText}>{errorMsg}</Text>
            {!floatingDebugEnabled && (
              <>
                <Pressable
                  onPress={handleCopyInlineDiagnostics}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel="复制运行诊断报告"
                  style={({ pressed }) => [
                    styles.dangerGhostBtn,
                    pressed && { opacity: 0.75 },
                  ]}
                >
                  <Text style={styles.dangerGhostBtnText}>复制诊断</Text>
                </Pressable>
                <Pressable
                  onPress={handleExportInlineDiagnostics}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel="导出运行诊断日志"
                  style={({ pressed }) => [
                    styles.dangerGhostBtn,
                    pressed && { opacity: 0.75 },
                  ]}
                >
                  <Text style={styles.dangerGhostBtnText}>导出日志</Text>
                </Pressable>
              </>
            )}
            <Pressable
              onPress={() =>
                void refreshSource(undefined, {
                  resetPoolBeforeFetch: true,
                  resetScopeToRoot: true,
                })
              }
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="重试加载当前评审范围"
              style={({ pressed }) => [
                styles.dangerRetryBtn,
                pressed && { opacity: 0.75 },
              ]}
            >
              <Text style={styles.dangerRetryBtnText}>重试</Text>
            </Pressable>
          </View>
        )}

        {/* 主角优先卡：未整理 (Unsorted) / 未标星待审 + 待结算入口 */}
        <View style={styles.heroCard}>
          <Pressable
            onPress={() => openScopeDeck(isNasMode ? 'nas_folder' : 'all')}
            style={({ pressed }) => [styles.heroRow, pressed && { opacity: 0.8 }]}
          >
            <View style={styles.heroIconBox}>
              <Ionicons
                name={isNasMode ? 'star-half' : 'sparkles'}
                size={22}
                color={AppTheme.accentWarm}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.heroTitle}>
                {isNasMode
                  ? nasRatingFilter === 'one_star'
                    ? '1★ 待清理条目'
                    : nasRatingFilter === 'all'
                      ? '全部照片与成组媒体'
                      : '未标星待审 (0★)'
                  : '未整理 (Unsorted)'}
              </Text>
              <Text style={styles.heroSubtitle}>
                {loading
                  ? isNasMode
                    ? '正在从群晖加载当前评审范围…'
                    : '正在加载媒体库…'
                  : annotationBreakdown.labels.scopeScaleText}
              </Text>
              {!loading && annotationBreakdown.labels.multiFileNoteText && (
                <Text style={styles.heroMultiFileNote} numberOfLines={1}>
                  {annotationBreakdown.labels.multiFileNoteText}
                </Text>
              )}
            </View>
            {loading ? (
              <ActivityIndicator size="small" color={AppTheme.accentWarm} />
            ) : (
              <View style={styles.heroCountCol}>
                <Text style={styles.heroCount}>
                  {isNasMode ? nasPrimaryDeckCount : scopeCounts.all}
                </Text>
                <Text style={styles.heroCountCaption}>待审张数</Text>
              </View>
            )}
            <Ionicons name="chevron-forward" size={18} color={AppTheme.textSecondary} />
          </Pressable>

          {!loading && annotationBreakdown.loadedPhotoCount > 0 && (
            <>
              <View style={styles.heroDivider} />
              <View style={styles.heroBreakdownSection}>
                <View style={styles.heroBreakdownHeader}>
                  <Text style={styles.heroBreakdownLeft} numberOfLines={1}>
                    已标注 {annotationBreakdown.loadedAnnotatedCount} 张
                    {isNasMode &&
                      (annotationBreakdown.syncedOrPersistedAnnotatedCount > 0 ||
                        annotationBreakdown.pendingDraftCount > 0) && (
                        <Text style={styles.heroBreakdownCloudMeta}>
                          {`（☁️ 已上云 ${annotationBreakdown.syncedOrPersistedAnnotatedCount} · 待上云 ${annotationBreakdown.pendingDraftCount}）`}
                        </Text>
                      )}
                  </Text>
                  <Text style={styles.heroBreakdownRight} numberOfLines={1}>
                    待标注 {annotationBreakdown.loadedUnannotatedCount}
                    {hasMoreAssets ? '+' : ''} 张
                  </Text>
                </View>

                <View style={styles.heroProgressTrack}>
                  <View
                    style={[
                      styles.heroProgressFill,
                      {
                        width: `${Math.min(
                          100,
                          Math.max(0, Math.round(annotationBreakdown.loadedAnnotationRatio * 100)),
                        )}%`,
                      },
                    ]}
                  />
                </View>

                {(annotationBreakdown.loadedAnnotatedCount > 0 ||
                  (isNasMode && (activeNasStarCounts?.totalRated ?? 0) > 0)) && (
                  <View style={styles.heroChipRow}>
                    {(isNasMode
                      ? (() => {
                          const s5 = activeNasStarCounts?.star5 ?? annotationBreakdown.nasStars.star5;
                          const s4 = activeNasStarCounts?.star4 ?? annotationBreakdown.nasStars.star4;
                          const s3 = activeNasStarCounts?.star3 ?? annotationBreakdown.nasStars.star3;
                          const s2 = activeNasStarCounts?.star2 ?? annotationBreakdown.nasStars.star2;
                          const s1 = activeNasStarCounts?.star1 ?? annotationBreakdown.nasStars.star1;
                          return [
                            {
                              key: 'star5',
                              reviewTab: 'star_5' as ReviewFilterId,
                              label: `★5 精选 ${s5}`,
                              count: s5,
                              color: AppTheme.accentWarm,
                              bg: 'rgba(255,179,71,0.14)',
                              border: 'rgba(255,179,71,0.42)',
                            },
                            {
                              key: 'star4',
                              reviewTab: 'star_4' as ReviewFilterId,
                              label: `★4 优选 ${s4}`,
                              count: s4,
                              color: AppTheme.accent,
                              bg: 'rgba(77,163,255,0.14)',
                              border: 'rgba(77,163,255,0.42)',
                            },
                            {
                              key: 'star3',
                              reviewTab: 'star_3' as ReviewFilterId,
                              label: `★3 入库 ${s3}`,
                              count: s3,
                              color: AppTheme.success,
                              bg: 'rgba(74,222,128,0.14)',
                              border: 'rgba(74,222,128,0.42)',
                            },
                            {
                              key: 'star2',
                              reviewTab: 'star_2' as ReviewFilterId,
                              label: `★2 待定 ${s2}`,
                              count: s2,
                              color: '#EAB308',
                              bg: 'rgba(234,179,8,0.14)',
                              border: 'rgba(234,179,8,0.42)',
                            },
                            {
                              key: 'star1',
                              reviewTab: 'star_1' as ReviewFilterId,
                              label: `1★ 淘汰 ${s1}`,
                              count: s1,
                              color: AppTheme.danger,
                              bg: 'rgba(255,107,107,0.14)',
                              border: 'rgba(255,107,107,0.42)',
                            },
                          ];
                        })()
                      : [
                          {
                            key: 'keep',
                            reviewTab: 'keep' as ReviewFilterId,
                            label: `保留 ${annotationBreakdown.localDecisions.keep}`,
                            count: annotationBreakdown.localDecisions.keep,
                            color: AppTheme.success,
                            bg: 'rgba(74,222,128,0.14)',
                            border: 'rgba(74,222,128,0.42)',
                          },
                          {
                            key: 'favorite',
                            reviewTab: 'favorite' as ReviewFilterId,
                            label: `精选 ${annotationBreakdown.localDecisions.favorite}`,
                            count: annotationBreakdown.localDecisions.favorite,
                            color: AppTheme.accentWarm,
                            bg: 'rgba(255,179,71,0.14)',
                            border: 'rgba(255,179,71,0.42)',
                          },
                          {
                            key: 'trash',
                            reviewTab: 'trash' as ReviewFilterId,
                            label: `待删 ${annotationBreakdown.localDecisions.trash}`,
                            count: annotationBreakdown.localDecisions.trash,
                            color: AppTheme.danger,
                            bg: 'rgba(255,107,107,0.14)',
                            border: 'rgba(255,107,107,0.42)',
                          },
                        ]
                    )
                      .filter((chip) => chip.count > 0)
                      .map((chip) => (
                        <Pressable
                          key={chip.key}
                          onPress={() => {
                            if (Platform.OS !== 'web') {
                              void Haptics.selectionAsync().catch(() => {});
                            }
                            setReviewSourceMode('annotated');
                            setReviewTab(chip.reviewTab);
                            setReviewReturnView('home');
                            setViewMode('review');
                          }}
                          hitSlop={5}
                          accessibilityRole="button"
                          accessibilityLabel={`查看并核对 ${chip.label}`}
                          style={({ pressed }) => [
                            styles.heroStatChip,
                            { backgroundColor: chip.bg, borderColor: chip.border },
                            pressed && { opacity: 0.78, transform: [{ scale: 0.96 }] },
                          ]}
                        >
                          <Text style={[styles.heroStatChipText, { color: chip.color }]}>
                            {chip.label}
                          </Text>
                          <Ionicons name="chevron-forward" size={11} color={chip.color} />
                        </Pressable>
                      ))}
                  </View>
                )}
              </View>
            </>
          )}

          <View style={styles.heroDivider} />

          <View style={styles.heroBottomRow}>
            <Pressable
              onPress={() => {
                setReviewReturnView('home');
                setViewMode('review');
              }}
              style={styles.heroPendingPill}
            >
              <Ionicons
                name={isNasMode ? 'star-outline' : 'trash-outline'}
                size={15}
                color={pendingItems.length > 0 ? AppTheme.accentWarm : AppTheme.textSecondary}
              />
              <Text style={styles.heroPendingText}>
                {isNasMode
                  ? `待同步星标 ${pendingItems.length} 张`
                  : `待结算 ${pendingItems.length} 张 · ${formatBytes(trashBytes)}`}
              </Text>
              <Ionicons name="chevron-forward" size={14} color={AppTheme.textSecondary} />
            </Pressable>

            <View style={styles.sortToggle}>
              {(
                [
                  { id: 'newest', label: '最新' },
                  { id: 'oldest', label: '最早' },
                ] as const
              ).map((opt) => (
                <Pressable
                  key={opt.id}
                  onPress={() => handleToggleSortOrder(opt.id)}
                  style={[styles.sortChip, sortOrder === opt.id && styles.sortChipActive]}
                >
                  <Text
                    style={[
                      styles.sortChipText,
                      sortOrder === opt.id && { color: AppTheme.accentWarm },
                    ]}
                  >
                    {opt.label}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>

          <View style={styles.heroDivider} />
          <Pressable
            onPress={handleOpenProgressGridFromHome}
            accessibilityRole="button"
            accessibilityLabel="全屏缩略图进度定位"
            style={({ pressed }) => [styles.heroGridLocateRow, pressed && { opacity: 0.78 }]}
          >
            <Ionicons name="grid-outline" size={15} color={AppTheme.accentWarm} />
            <Text style={styles.heroGridLocateText}>全屏缩略图进度定位</Text>
            <Ionicons name="chevron-forward" size={14} color={AppTheme.textSecondary} />
          </Pressable>
        </View>

        {(() => {
          const limitBytes = storagePolicy.maxImageCacheMb * 1024 * 1024;
          const usageRatio = limitBytes > 0 ? quickCacheUsage.totalBytes / limitBytes : 0;
          const anomalyCount =
            quickCacheUsage.duplicateImgCount + quickCacheUsage.orphanTmpCount;
          const showWarn = usageRatio > 0.85 || anomalyCount > 0;
          return (
            <Pressable
              onPress={() => router.push('/tools/storage-center' as Href)}
              accessibilityRole="button"
              accessibilityLabel="打开本地存储治理"
              style={({ pressed }) => [
                styles.storageQuotaStrip,
                showWarn && styles.storageQuotaStripWarn,
                pressed && { opacity: 0.8 },
              ]}
            >
              <Ionicons
                name={showWarn ? 'warning-outline' : 'layers-outline'}
                size={15}
                color={showWarn ? AppTheme.accentWarm : AppTheme.success}
              />
              <Text style={styles.storageQuotaText} numberOfLines={1}>
                本地图片缓存 {formatBytesHuman(quickCacheUsage.totalBytes)} /{' '}
                {storagePolicy.maxImageCacheMb} MB
              </Text>
              {showWarn && (
                <View style={styles.storageQuotaWarnBadge}>
                  <Text style={styles.storageQuotaWarnBadgeText}>
                    {anomalyCount > 0
                      ? `${anomalyCount} 项异常`
                      : `${Math.round(usageRatio * 100)}%`}
                  </Text>
                </View>
              )}
              <View style={styles.storageQuotaCta}>
                <Text style={styles.storageQuotaCtaText}>存储治理</Text>
                <Ionicons name="chevron-forward" size={13} color={AppTheme.accentWarm} />
              </View>
            </Pressable>
          );
        })()}

        {hasMoreAssets && (
          <Pressable
            onPress={() => void handleLoadMoreAssets()}
            disabled={loadingMore}
            style={({ pressed }) => [styles.loadMoreCard, pressed && { opacity: 0.78 }]}
          >
            {loadingMore ? (
              <ActivityIndicator size="small" color={AppTheme.accentWarm} />
            ) : (
              <Ionicons name="cloud-download-outline" size={16} color={AppTheme.accentWarm} />
            )}
            <Text style={styles.loadMoreText}>
              {loadingMore
                ? '正在加载下一批媒体...'
                : `加载更多媒体（已载入 ${allAssets.length} 张照片，滑卡末尾亦自动续载）`}
            </Text>
          </Pressable>
        )}

        {/* 智能分类 grouped list（Phoom Collections 样式） */}
        <Text style={styles.groupHeader}>智能分类</Text>
        <View style={styles.groupedCard}>
          {visibleSmartScopes.map((sc, idx) => {
            const count = scopeCounts[sc.id];
            return (
              <React.Fragment key={sc.id}>
                {idx > 0 && <View style={styles.rowDivider} />}
                <Pressable
                  onPress={() => openScopeDeck(sc.id)}
                  style={({ pressed }) => [styles.listRow, pressed && styles.listRowPressed]}
                >
                  <View style={[styles.rowIconBox, { borderColor: `${sc.tint}44` }]}>
                    <Ionicons
                      name={sc.icon as React.ComponentProps<typeof Ionicons>['name']}
                      size={17}
                      color={sc.tint}
                    />
                  </View>
                  <View style={styles.rowTextCol}>
                    <Text style={styles.rowTitle}>{sc.title}</Text>
                    <Text style={styles.rowDesc}>{sc.desc}</Text>
                  </View>
                  <Text style={[styles.rowCount, count === 0 && { opacity: 0.45 }]}>{count}</Text>
                  <Ionicons name="chevron-forward" size={16} color={AppTheme.textSecondary} />
                </Pressable>
              </React.Fragment>
            );
          })}
        </View>

        {/* 按月份整理切片 */}
        {monthSlices.length > 0 && (
          <>
            <Text style={styles.groupHeader}>按月份整理</Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.monthRow}
            >
              {monthSlices.map((ms) => (
                <Pressable
                  key={ms.key}
                  onPress={() => openScopeDeck('all', ms.key)}
                  style={({ pressed }) => [styles.monthCard, pressed && { opacity: 0.78 }]}
                >
                  <Text style={styles.monthLabel}>{ms.label}</Text>
                  <Text style={styles.monthCount}>
                    待筛 {ms.unreviewed} / {ms.total}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          </>
        )}

        {/* NAS 改为单行紧凑手势提示条减少纵向占用；本机/演示保留快捷相册 Monogram 列表 */}
        {isNasMode ? (
          <View style={styles.nasCompactRuleStrip}>
            <Ionicons name="hand-left-outline" size={14} color={AppTheme.accentWarm} />
            <Text style={styles.nasCompactRuleText}>
              手势：左 1★淘汰 · 右 3★入库 · 上 5★精选 · 底栏 4★优选 · 下跳过
            </Text>
          </View>
        ) : (
          <>
            <Text style={styles.groupHeader}>常用相册胶囊</Text>
            <View style={styles.groupedCard}>
              {activeCapsules.map((cap, idx) => (
                <React.Fragment key={cap.id}>
                  {idx > 0 && <View style={styles.rowDivider} />}
                  <Pressable
                    onPress={() => openScopeDeck('all')}
                    style={({ pressed }) => [styles.listRow, pressed && styles.listRowPressed]}
                  >
                    <View style={[styles.monogramCircle, { borderColor: `${cap.accentColor}88` }]}>
                      <Text style={[styles.monogramCircleText, { color: cap.accentColor }]}>
                        {getCapsuleMonogram(cap.label)}
                      </Text>
                    </View>
                    <View style={styles.rowTextCol}>
                      <Text style={styles.rowTitle}>{cap.label}</Text>
                      <Text style={styles.rowDesc}>
                        {cap.targetAlbumName
                          ? `点击归入系统相册「${cap.targetAlbumName}」`
                          : `写回群晖 ${cap.starRating}★ 星标`}
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={16} color={AppTheme.textSecondary} />
                  </Pressable>
                </React.Fragment>
              ))}
            </View>
          </>
        )}

        {!isNasMode &&
          (resetConfirmOpen ? (
            <View style={styles.resetConfirmBox}>
              <Text style={styles.resetConfirmText}>
                确定清空本机已审保留进度吗？（待结算草稿队列仍保留）
              </Text>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Pressable onPress={() => setResetConfirmOpen(false)} style={styles.resetCancelBtn}>
                  <Text style={styles.resetText}>取消</Text>
                </Pressable>
                <Pressable onPress={performResetReviewed} style={styles.resetDangerBtn}>
                  <Text style={styles.resetDangerText}>确定重置</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <Pressable onPress={handleResetPress} style={styles.resetBtn}>
              <Text style={styles.resetText}>重置本机已审记录</Text>
            </Pressable>
          ))}
        </ResponsiveContainer>
      </ScrollView>

      {/* 整理台首页底部常驻拇指浮岛：左一键同步草稿 / 右一键续审或开评 */}
      <View
        style={[
          styles.stickyResumeBar,
          { paddingBottom: Math.max(insets.bottom + 6, 14) },
        ]}
      >
        <ResponsiveContainer
          maxWidth={Math.min(layout.contentMaxWidth, 980)}
          style={styles.stickyResumeInner}
        >
        {pendingItems.length > 0 && (
          <Pressable
            onPress={() => {
              if (isNasMode) {
                void handleCommitBatch({ silentAlertOnSuccess: true });
              } else {
                setReviewReturnView('home');
                setViewMode('review');
              }
            }}
            disabled={submitting}
            accessibilityRole="button"
            accessibilityLabel={
              isNasMode
                ? `一键同步 ${pendingItems.length} 张星标草稿`
                : `前往待结算队列，共 ${pendingItems.length} 张`
            }
            style={({ pressed }) => [
              styles.stickySyncBtn,
              submitting && { opacity: 0.6 },
              pressed && !submitting && { opacity: 0.8 },
            ]}
          >
            {submitting ? (
              <ActivityIndicator size="small" color={AppTheme.accentWarm} />
            ) : (
              <Ionicons
                name={isNasMode ? 'cloud-upload-outline' : 'layers-outline'}
                size={16}
                color={AppTheme.accentWarm}
              />
            )}
            <Text style={styles.stickySyncText} numberOfLines={1}>
              {isNasMode ? `同步 ${pendingItems.length} 张` : `结算 ${pendingItems.length} 张`}
            </Text>
          </Pressable>
        )}

        <Pressable
          onPress={() => {
            if (isNasMode && (!fotoSid || !nasCfg.host)) {
              openNasModal();
              return;
            }
            if (activePrimaryPool.length === 0 && pendingItems.length > 0) {
              setReviewReturnView('home');
              setViewMode('review');
              return;
            }
            openScopeDeck(activePrimaryScope);
          }}
          disabled={loading && activePrimaryPool.length === 0}
          accessibilityRole="button"
          accessibilityLabel="开始或继续评审"
          style={({ pressed }) => [
            styles.stickyResumeBtn,
            (loading && activePrimaryPool.length === 0) && { opacity: 0.6 },
            pressed && { opacity: 0.86 },
          ]}
        >
          {loading && activePrimaryPool.length === 0 ? (
            <ActivityIndicator size="small" color="#090D14" />
          ) : (
            <Ionicons name="play" size={16} color="#090D14" />
          )}
          <Text style={styles.stickyResumeText} numberOfLines={1}>
            {isNasMode && (!fotoSid || !nasCfg.host)
              ? '先连接群晖 NAS'
              : loading && activePrimaryPool.length === 0
                ? '正在加载当前范围...'
                : activePrimaryPool.length > 0
                  ? activePrimaryResumeIndex > 0
                    ? `继续评审 · 第 ${activePrimaryResumeIndex + 1}/${activePrimaryPool.length} 张`
                    : `开始评审（待审 ${activePrimaryPool.length} 张）`
                  : pendingItems.length > 0
                    ? `前往同步草稿 (${pendingItems.length})`
                    : '当前范围暂无待审照片'}
          </Text>
        </Pressable>
        </ResponsiveContainer>
      </View>

      {/* 群晖相册配置弹窗（严格保留 KeyboardAvoidingView + ScrollView + 1:1 唯一 KeyboardDoneAccessory） */}
      <Modal visible={nasModalOpen} transparent animationType="slide" onRequestClose={closeNasModal}>
        <View style={styles.modalBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={Keyboard.dismiss}
            accessible={false}
          />
          <KeyboardAvoidingView
            style={styles.modalKav}
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            pointerEvents="box-none"
          >
            <View
              style={[
                styles.modalCardWrap,
                {
                  paddingTop: Math.max(insets.top + 12, 20),
                  paddingBottom: Math.max(insets.bottom + 12, 20),
                },
              ]}
              pointerEvents="box-none"
            >
              <View style={[styles.modalCard, { maxWidth: layout.modalMaxWidth }]}>
                <View style={styles.modalHeader}>
                  <Text style={styles.modalTitle}>连接群晖 Synology Photos</Text>
                  <View style={styles.modalHeaderActions}>
                    <Pressable
                      onPress={Keyboard.dismiss}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel="收起键盘"
                      style={({ pressed }) => [styles.dismissKbBtn, pressed && { opacity: 0.72 }]}
                    >
                      <Ionicons name="chevron-down" size={14} color={AppTheme.textSecondary} />
                      <Text style={styles.dismissKbText}>收起键盘</Text>
                    </Pressable>
                    <Pressable
                      onPress={closeNasModal}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel="关闭弹窗"
                      style={({ pressed }) => [styles.modalCloseBtn, pressed && { opacity: 0.72 }]}
                    >
                      <Ionicons name="close" size={18} color={AppTheme.textSecondary} />
                    </Pressable>
                  </View>
                </View>

                <ScrollView
                  ref={nasScrollRef}
                  style={styles.modalScroll}
                  contentContainerStyle={styles.modalScrollContent}
                  keyboardShouldPersistTaps="handled"
                  keyboardDismissMode="on-drag"
                  showsVerticalScrollIndicator={false}
                >
                  {nasLoginStep === 'otp' ? (
                    <NasOtpStepSection
                      endpointSummary={nasEndpointSummary}
                      noticeText={otpRequiredNotice}
                      otpValue={otpInput}
                      onChangeOtp={(text) => {
                        setOtpInput(sanitizeOtpCode(text));
                        clearNasModalErrors();
                        setClipboardNotice(null);
                      }}
                      otpInputRef={otpInputRef}
                      inputAccessoryViewID={iosAccessoryId(PHOTO_CULL_NAS_ACCESSORY_IDS.otp)}
                      onFocusOtp={() => {
                        setTimeout(() => nasScrollRef.current?.scrollToEnd({ animated: true }), 120);
                      }}
                      onSubmitOtp={handleOtpSubmit}
                      clipboardHasContent={clipboardHasContent}
                      clipboardNotice={clipboardNotice}
                      onPasteFromClipboard={() => void handlePasteOtpFromClipboard()}
                      onOpenSecureSignIn={() => void handleOpenSecureSignIn()}
                      secureSignInNotice={secureSignInNotice}
                      rememberDevice={rememberDevice}
                      onToggleRememberDevice={() => setRememberDevice((v) => !v)}
                      errorMessage={nasModalError}
                      diagnosticDetail={nasErrorDetail}
                      busy={authBusy}
                      submitLabel="验证并连接"
                      accentColor={AppTheme.accentWarm}
                      onBack={() => {
                        setNasLoginStep('credentials');
                        clearNasModalErrors();
                        setClipboardNotice(null);
                      }}
                    />
                  ) : (
                    <>
                      <View style={styles.segRow}>
                        {[
                          { id: 'quickconnect' as const, label: 'QuickConnect' },
                          { id: 'direct' as const, label: '直连 IP / 域名' },
                        ].map((m) => (
                          <Pressable
                            key={m.id}
                            onPress={() => {
                              setConnectionMode(m.id);
                              clearNasModalErrors();
                              setPendingCertTrust(null);
                            }}
                            style={[styles.segBtn, connectionMode === m.id && styles.segActive]}
                          >
                            <Text style={[styles.segText, connectionMode === m.id && { color: '#090D14' }]}>
                              {m.label}
                            </Text>
                          </Pressable>
                        ))}
                      </View>

                      {connectionMode === 'quickconnect' ? (
                        <>
                          <View style={styles.fieldGroup}>
                            <Text style={styles.fieldLabel}>QuickConnect ID</Text>
                            <TextInput
                              ref={qcIdInputRef}
                              value={qcIdInput}
                              onChangeText={(text) => {
                                setQcIdInput(text);
                                clearNasModalErrors();
                                setPendingCertTrust(null);
                              }}
                              placeholder="如 my-nas 或 https://quickconnect.to/my-nas"
                              placeholderTextColor={AppTheme.textSecondary}
                              autoCapitalize="none"
                              autoCorrect={false}
                              spellCheck={false}
                              textContentType="none"
                              autoComplete="off"
                              importantForAutofill="no"
                              returnKeyType="next"
                              submitBehavior="submit"
                              inputAccessoryViewID={iosAccessoryId(PHOTO_CULL_NAS_ACCESSORY_IDS.qcId)}
                              onSubmitEditing={() => accountInputRef.current?.focus()}
                              style={styles.input}
                            />
                            <Text style={styles.qcHintText}>
                              在家自动优先局域网高速直连，外出自动切换群晖中继。
                            </Text>
                          </View>
                        </>
                      ) : (
                        <>
                          <View style={styles.segRow}>
                            {(['https', 'http'] as const).map((s) => (
                              <Pressable
                                key={s}
                                onPress={() => {
                                  setSchemeInput(s);
                                  clearNasModalErrors();
                                  setPendingCertTrust(null);
                                  if (portInput === '5001' || portInput === '5000') {
                                    setPortInput(s === 'https' ? '5001' : '5000');
                                  }
                                }}
                                style={[styles.segBtn, schemeInput === s && styles.segActive]}
                              >
                                <Text style={[styles.segText, schemeInput === s && { color: '#090D14' }]}>
                                  {s.toUpperCase()}
                                </Text>
                              </Pressable>
                            ))}
                          </View>

                          <View style={styles.fieldGroup}>
                            <Text style={styles.fieldLabel}>NAS 地址（局域网 IP 或域名）</Text>
                            <TextInput
                              ref={hostInputRef}
                              value={hostInput}
                              onChangeText={(text) => {
                                setHostInput(text);
                                clearNasModalErrors();
                                setPendingCertTrust(null);
                              }}
                              placeholder="如 192.168.1.10 或 nas.local（勿填账号）"
                              placeholderTextColor={AppTheme.textSecondary}
                              autoCapitalize="none"
                              autoCorrect={false}
                              spellCheck={false}
                              keyboardType="url"
                              textContentType="none"
                              autoComplete="off"
                              importantForAutofill="no"
                              returnKeyType="next"
                              submitBehavior="submit"
                              inputAccessoryViewID={iosAccessoryId(PHOTO_CULL_NAS_ACCESSORY_IDS.host)}
                              onSubmitEditing={() => portInputRef.current?.focus()}
                              style={styles.input}
                            />
                            {suspiciousHostHint && (
                              <View style={styles.hostWarnBoxCol}>
                                <View style={styles.hostWarnRow}>
                                  <Ionicons name="warning-outline" size={14} color={AppTheme.accentWarm} />
                                  <Text style={styles.hostWarnText}>{suspiciousHostHint}</Text>
                                </View>
                                {canOfferQuickConnectSwitch && (
                                  <Pressable
                                    onPress={() => {
                                      const parsedId = normalizeQuickConnectId(hostInput);
                                      if (parsedId) setQcIdInput(parsedId);
                                      setConnectionMode('quickconnect');
                                      clearNasModalErrors();
                                      setPendingCertTrust(null);
                                    }}
                                    style={styles.inlineActionBtn}
                                  >
                                    <Text style={styles.inlineActionBtnText}>改用 QuickConnect 模式登录</Text>
                                  </Pressable>
                                )}
                              </View>
                            )}
                          </View>

                          <View style={styles.fieldGroup}>
                            <Text style={styles.fieldLabel}>端口</Text>
                            <TextInput
                              ref={portInputRef}
                              value={portInput}
                              onChangeText={(text) => {
                                setPortInput(text);
                                clearNasModalErrors();
                                setPendingCertTrust(null);
                              }}
                              placeholder={schemeInput === 'https' ? '5001' : '5000'}
                              placeholderTextColor={AppTheme.textSecondary}
                              keyboardType="number-pad"
                              textContentType="none"
                              autoComplete="off"
                              importantForAutofill="no"
                              returnKeyType="next"
                              submitBehavior="submit"
                              inputAccessoryViewID={iosAccessoryId(PHOTO_CULL_NAS_ACCESSORY_IDS.port)}
                              onSubmitEditing={() => accountInputRef.current?.focus()}
                              style={styles.input}
                            />
                          </View>
                        </>
                      )}

                      <View style={styles.fieldGroup}>
                        <Text style={styles.fieldLabel}>DSM 账号</Text>
                        <TextInput
                          ref={accountInputRef}
                          value={accountInput}
                          onChangeText={(text) => {
                            setAccountInput(text);
                            clearNasModalErrors();
                          }}
                          placeholder="请输入 DSM 账号"
                          placeholderTextColor={AppTheme.textSecondary}
                          autoCapitalize="none"
                          autoCorrect={false}
                          spellCheck={false}
                          textContentType="username"
                          autoComplete="username"
                          returnKeyType="next"
                          submitBehavior="submit"
                          inputAccessoryViewID={iosAccessoryId(PHOTO_CULL_NAS_ACCESSORY_IDS.account)}
                          onSubmitEditing={() => passwordInputRef.current?.focus()}
                          style={styles.input}
                        />
                      </View>

                      <View style={styles.fieldGroup}>
                        <Text style={styles.fieldLabel}>DSM 密码</Text>
                        <NasPasswordInput
                          ref={passwordInputRef}
                          value={passwordInput}
                          onChangeText={(text) => {
                            setPasswordInput(text);
                            clearNasModalErrors();
                          }}
                          visible={showPassword}
                          onToggleVisible={() => setShowPassword((v) => !v)}
                          accentColor={AppTheme.accentWarm}
                          placeholder="请输入 DSM 密码"
                          returnKeyType="done"
                          submitBehavior="blurAndSubmit"
                          inputAccessoryViewID={iosAccessoryId(PHOTO_CULL_NAS_ACCESSORY_IDS.password)}
                          onFocus={() => {
                            setTimeout(() => nasScrollRef.current?.scrollToEnd({ animated: true }), 120);
                          }}
                          onSubmitEditing={() => void handleNasLogin({ otpCode: '' })}
                        />
                      </View>

                      {pendingCertTrust && (
                        <NasCertTrustCard
                          cert={pendingCertTrust}
                          busy={authBusy}
                          accentColor={AppTheme.accentWarm}
                          accentTextColor="#090D14"
                          onTrust={() => void handleTrustCertAndLogin()}
                          onSwitchHttp={() => void handleSwitchHttpAndLogin()}
                        />
                      )}

                      {nasModalError && !pendingCertTrust && (
                        <NasLoginErrorBox
                          message={nasModalError}
                          diagnosticDetail={nasErrorDetail}
                          accentColor={AppTheme.accentWarm}
                          showSwitchHttp={nasCanSwitchHttp}
                          busy={authBusy}
                          onSwitchHttp={() => void handleSwitchHttpAndLogin()}
                        />
                      )}
                      <PrimaryButton
                        label={authBusy ? resolvingStage || '正在验证连接...' : '连接群晖 NAS'}
                        onPress={() => void handleNasLogin({ otpCode: '' })}
                        disabled={authBusy}
                      />
                      {hasTrustedDevice && (
                        <View style={styles.trustedCertRow}>
                          <Ionicons name="checkmark-circle-outline" size={13} color={AppTheme.success} />
                          <Text style={styles.trustedCertText}>已记住本机可信设备 · 免重复输入 2FA</Text>
                          <Pressable onPress={() => void handleClearTrustedDevice()} hitSlop={6}>
                            <Text style={styles.trustedCertClear}>清除</Text>
                          </Pressable>
                        </View>
                      )}
                      {pinnedFingerprint && schemeInput === 'https' && connectionMode === 'direct' && (
                        <View style={styles.trustedCertRow}>
                          <Ionicons name="shield-checkmark-outline" size={13} color={AppTheme.success} />
                          <Text style={styles.trustedCertText}>已信任当前 NAS 自签名证书</Text>
                          <Pressable onPress={() => void handleClearPinnedCert()} hitSlop={6}>
                            <Text style={styles.trustedCertClear}>清除信任</Text>
                          </Pressable>
                        </View>
                      )}
                    </>
                  )}
                  <View style={{ flexDirection: 'row', alignItems: 'center', paddingTop: 2 }}>
                    {fotoSid && (
                      <Pressable
                        onPress={() => {
                          Keyboard.dismiss();
                          setLogoutClearDeviceTrust(true);
                          setLogoutModalOpen(true);
                        }}
                      >
                        <Text style={{ color: AppTheme.danger, fontSize: 13 }}>退出相册会话</Text>
                      </Pressable>
                    )}
                    <Pressable onPress={closeNasModal} style={{ marginLeft: 'auto' }}>
                      <Text style={{ color: AppTheme.textSecondary, fontSize: 13 }}>关闭</Text>
                    </Pressable>
                  </View>
                </ScrollView>
              </View>
            </View>
          </KeyboardAvoidingView>
        </View>
        {nasLoginStep === 'otp' ? (
          <KeyboardDoneAccessory nativeID={PHOTO_CULL_NAS_ACCESSORY_IDS.otp} />
        ) : connectionMode === 'quickconnect' ? (
          <>
            <KeyboardDoneAccessory nativeID={PHOTO_CULL_NAS_ACCESSORY_IDS.qcId} />
            <KeyboardDoneAccessory nativeID={PHOTO_CULL_NAS_ACCESSORY_IDS.account} />
            <KeyboardDoneAccessory nativeID={PHOTO_CULL_NAS_ACCESSORY_IDS.password} />
          </>
        ) : (
          <>
            <KeyboardDoneAccessory nativeID={PHOTO_CULL_NAS_ACCESSORY_IDS.host} />
            <KeyboardDoneAccessory nativeID={PHOTO_CULL_NAS_ACCESSORY_IDS.port} />
            <KeyboardDoneAccessory nativeID={PHOTO_CULL_NAS_ACCESSORY_IDS.account} />
            <KeyboardDoneAccessory nativeID={PHOTO_CULL_NAS_ACCESSORY_IDS.password} />
          </>
        )}
      </Modal>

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
      {globalOneStarModalElement}
      {dupCleanupModalElement}
      {photoInfoOverlayElement}
      {progressGridModalElement}
      {suspectModalsElement}
      <FloatingDebugOverlay hostScope="modal-screen" />
    </View>
  );
}

const styles = StyleSheet.create({
  rootDark: { flex: 1, backgroundColor: '#090B10' },
  homeScroll: { paddingHorizontal: AppLayout.screenPaddingX, paddingTop: 10 },
  homeScrollInner: { gap: 14 },

  slimIconBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: '#161922',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.12)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  iconBtnUndoReady: {
    borderColor: 'rgba(255, 179, 71, 0.55)',
    backgroundColor: 'rgba(255, 179, 71, 0.14)',
  },

  sourceBar: {
    flexDirection: 'row',
    backgroundColor: '#141720',
    borderRadius: 12,
    padding: 3,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.1)',
    gap: 3,
  },
  nasSpacePanel: {
    gap: 8,
  },
  nasModePill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#141720',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
  },
  nasModePillActive: {
    borderColor: 'rgba(255,179,71,0.65)',
    backgroundColor: 'rgba(255,179,71,0.14)',
  },
  nasModePillText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 1,
  },
  nasFilterChip: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#12151D',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  nasFilterChipActive: {
    borderColor: 'rgba(255,179,71,0.65)',
    backgroundColor: 'rgba(255,179,71,0.14)',
  },
  nasFilterChipText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  recentScopesScroll: {
    flexGrow: 0,
  },
  recentScopesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 1,
  },
  recentScopesLabel: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  recentScopeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: '#141720',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.14)',
    maxWidth: 160,
  },
  recentScopeChipActive: {
    borderColor: 'rgba(255,179,71,0.65)',
    backgroundColor: 'rgba(255,179,71,0.14)',
  },
  recentScopeChipText: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '600',
  },
  nasCompactRuleStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 12,
    backgroundColor: '#12151D',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  nasCompactRuleText: {
    flex: 1,
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  stickyResumeBar: {
    paddingHorizontal: 14,
    paddingTop: 10,
    backgroundColor: 'rgba(11, 13, 18, 0.96)',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.12)',
  },
  stickyResumeInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  stickySyncBtn: {
    minHeight: 46,
    paddingHorizontal: 13,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.55)',
    backgroundColor: 'rgba(255,179,71,0.14)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  stickySyncText: {
    color: AppTheme.accentWarm,
    fontSize: 13,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  stickyResumeBtn: {
    flex: 1,
    minHeight: 46,
    paddingHorizontal: 14,
    borderRadius: 13,
    backgroundColor: AppTheme.accentWarm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  stickyResumeText: {
    color: '#090D14',
    fontSize: 14,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  presetSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
    marginTop: 2,
  },
  presetSectionTitle: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  presetAddBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: 'rgba(255,179,71,0.12)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,179,71,0.45)',
  },
  presetAddBtnText: {
    color: AppTheme.accentWarm,
    fontSize: 11,
    fontWeight: '700',
  },
  presetEmptyCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: 12,
    backgroundColor: '#141720',
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: 'rgba(255,179,71,0.35)',
  },
  presetEmptyText: {
    flex: 1,
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  presetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: 8,
  },
  presetRowActive: {
    backgroundColor: 'rgba(255,179,71,0.08)',
  },
  presetRowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    paddingLeft: 12,
    paddingVertical: 10,
  },
  presetActionIcon: {
    width: 30,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  guardSafeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: 'rgba(74,222,128,0.09)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(74,222,128,0.4)',
  },
  guardSafeText: {
    flex: 1,
    color: AppTheme.success,
    fontSize: 12,
    fontWeight: '600',
  },
  stageTwoEntryCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: 'rgba(255,107,107,0.1)',
    borderWidth: 1,
    borderColor: 'rgba(255,107,107,0.48)',
  },
  stageTwoEntryText: {
    flex: 1,
    color: AppTheme.danger,
    fontSize: 13,
    fontWeight: '800',
  },
  stageTwoEntrySub: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    marginTop: 2,
  },
  missingFolderCard: {
    gap: 8,
    padding: 12,
    borderRadius: 12,
    backgroundColor: 'rgba(255,179,71,0.09)',
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.45)',
  },
  missingFolderTitle: {
    flex: 1,
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 17,
  },
  loadMoreCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: '#141720',
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.35)',
  },
  loadMoreText: {
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '700',
  },
  sourceBtn: { flex: 1, paddingVertical: 8, borderRadius: 9, alignItems: 'center' },
  sourceBtnActive: { backgroundColor: AppTheme.accentWarm },
  sourceText: { color: AppTheme.textSecondary, fontSize: 13, fontWeight: '700' },
  sourceTextActive: { color: '#090D14' },

  warnNoticeBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(255,179,71,0.1)',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.45)',
    padding: 12,
  },
  noticeText: { color: AppTheme.textPrimary, fontSize: 12, flex: 1 },
  successBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(74,222,128,0.1)',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(74,222,128,0.45)',
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  successBannerText: { color: AppTheme.success, fontSize: 12, fontWeight: '600', flex: 1 },
  dangerBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(255,107,107,0.1)',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255,107,107,0.45)',
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  dangerBannerText: { color: AppTheme.danger, fontSize: 12, fontWeight: '600', flex: 1 },
  dangerRetryBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(255,107,107,0.18)',
    borderWidth: 1,
    borderColor: 'rgba(255,107,107,0.55)',
  },
  dangerRetryBtnText: {
    color: AppTheme.danger,
    fontSize: 11,
    fontWeight: '800',
  },
  dangerGhostBtn: {
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderWidth: 1,
    borderColor: 'rgba(255,107,107,0.35)',
  },
  dangerGhostBtnText: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '700',
  },
  nasInlineRefreshBtn: {
    width: 34,
    borderRadius: 10,
    backgroundColor: '#141720',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
    alignItems: 'center',
    justifyContent: 'center',
  },

  // Hero / Unsorted Card
  heroCard: {
    backgroundColor: '#141720',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.28)',
    overflow: 'hidden',
  },
  heroRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 14,
  },
  heroIconBox: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: 'rgba(255,179,71,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.38)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroTitle: { color: AppTheme.textPrimary, fontSize: 16, fontWeight: '800' },
  heroSubtitle: { color: AppTheme.textSecondary, fontSize: 12, marginTop: 2, fontVariant: ['tabular-nums'] },
  heroMultiFileNote: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    marginTop: 2,
    opacity: 0.82,
    fontVariant: ['tabular-nums'],
  },
  heroCountCol: {
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  heroCount: {
    color: AppTheme.accentWarm,
    fontSize: 22,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    lineHeight: 24,
  },
  heroCountCaption: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '600',
    marginTop: 2,
  },
  heroBreakdownSection: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 8,
    backgroundColor: 'rgba(255,255,255,0.015)',
  },
  heroBreakdownHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  heroBreakdownLeft: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  heroBreakdownCloudMeta: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  heroBreakdownRight: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  heroProgressTrack: {
    height: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.08)',
    overflow: 'hidden',
  },
  heroProgressFill: {
    height: '100%',
    borderRadius: 999,
    backgroundColor: AppTheme.accentWarm,
  },
  heroChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  heroStatChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  auditStartBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 28,
    paddingHorizontal: 11,
    borderRadius: 999,
    backgroundColor: AppTheme.accentWarm,
  },
  auditStartBtnText: {
    color: '#090D14',
    fontSize: 12,
    fontWeight: '800',
  },
  reviewHeadlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  heroStatChipText: {
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  heroDivider: { height: StyleSheet.hairlineWidth, backgroundColor: 'rgba(255,255,255,0.08)' },
  heroBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  heroPendingPill: { flexDirection: 'row', alignItems: 'center', gap: 5, flex: 1 },
  heroPendingText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  heroGridLocateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: 'rgba(255,179,71,0.06)',
  },
  heroGridLocateText: {
    flex: 1,
    color: AppTheme.accentWarm,
    fontSize: 13,
    fontWeight: '700',
  },
  sortToggle: {
    flexDirection: 'row',
    backgroundColor: '#0E1016',
    borderRadius: 8,
    padding: 2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.1)',
  },
  sortChip: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: 6 },
  sortChipActive: { backgroundColor: 'rgba(255,179,71,0.16)' },
  sortChipText: { color: AppTheme.textSecondary, fontSize: 11, fontWeight: '700' },

  groupHeader: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.4,
    marginTop: 4,
    paddingHorizontal: 4,
  },
  groupedCard: {
    backgroundColor: '#141720',
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.1)',
    overflow: 'hidden',
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  listRowPressed: { backgroundColor: 'rgba(255,255,255,0.04)' },
  rowDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.07)',
    marginLeft: 62,
  },
  rowIconBox: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#0D1017',
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowTextCol: { flex: 1, minWidth: 0 },
  rowTitle: { color: AppTheme.textPrimary, fontSize: 14, fontWeight: '700' },
  rowDesc: { color: AppTheme.textSecondary, fontSize: 11, marginTop: 2 },
  rowCount: {
    color: AppTheme.textPrimary,
    fontSize: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  monogramCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1.5,
    backgroundColor: '#0D1017',
    alignItems: 'center',
    justifyContent: 'center',
  },
  monogramCircleText: { fontSize: 10, fontWeight: '800' },

  monthRow: { gap: 8, paddingRight: 8 },
  monthCard: {
    backgroundColor: '#141720',
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.1)',
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 3,
  },
  monthLabel: { color: AppTheme.textPrimary, fontSize: 13, fontWeight: '700' },
  monthCount: { color: AppTheme.accentWarm, fontSize: 11, fontWeight: '600', fontVariant: ['tabular-nums'] },

  resetBtn: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.14)',
    borderRadius: 12,
    paddingVertical: 11,
    alignItems: 'center',
    marginTop: 4,
  },
  resetText: { color: AppTheme.textSecondary, fontSize: 12, fontWeight: '600' },
  resetConfirmBox: {
    backgroundColor: '#1A1516',
    borderWidth: 1,
    borderColor: 'rgba(255,107,107,0.45)',
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  resetConfirmText: { color: AppTheme.textPrimary, fontSize: 12 },
  resetCancelBtn: {
    flex: 1,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    paddingVertical: 9,
    alignItems: 'center',
  },
  resetDangerBtn: {
    flex: 1,
    borderRadius: 10,
    backgroundColor: AppTheme.danger,
    paddingVertical: 9,
    alignItems: 'center',
  },
  resetDangerText: { color: '#090D14', fontSize: 12, fontWeight: '800' },

  // === Deck ===
  deckTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  deckTitleWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  deckTitle: { color: AppTheme.textPrimary, fontSize: 15, fontWeight: '800', flexShrink: 1 },
  modeChip: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.2)',
    backgroundColor: '#161922',
  },
  modeChipPhoom: {
    borderColor: 'rgba(255,179,71,0.65)',
    backgroundColor: 'rgba(255,179,71,0.14)',
  },
  modeChipText: { color: AppTheme.textSecondary, fontSize: 10, fontWeight: '700' },
  deckTopRight: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  cloudSyncPill: {
    height: 28,
    paddingHorizontal: 7,
    borderRadius: 8,
    backgroundColor: '#161922',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(74,222,128,0.45)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  cloudSyncPillBusy: {
    borderColor: 'rgba(77,163,255,0.55)',
  },
  cloudSyncPillError: {
    borderColor: 'rgba(255,107,107,0.55)',
    backgroundColor: 'rgba(255,107,107,0.12)',
  },
  cloudSyncPillText: {
    color: AppTheme.success,
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  deckProgressChip: {
    height: 30,
    paddingHorizontal: 9,
    borderRadius: 9,
    backgroundColor: '#161922',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.14)',
    flexDirection: 'row',
    gap: 5,
    justifyContent: 'center',
    alignItems: 'center',
  },
  deckProgressChipText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    textShadowColor: 'rgba(0,0,0,0.45)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  deckProgressChipSep: {
    width: StyleSheet.hairlineWidth,
    height: 11,
    backgroundColor: 'rgba(255,255,255,0.34)',
  },
  deckProgressChipAnnotated: {
    color: '#FFD166',
    fontSize: 11,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    textShadowColor: 'rgba(0,0,0,0.45)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  dockedQuickFilterBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 2,
  },
  floatingQuickFilterRow: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  deckQuickFilterPill: {
    height: 28,
    paddingHorizontal: 10,
    borderRadius: 999,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(10,12,18,0.78)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.22)',
    flexShrink: 0,
  },
  deckQuickFilterPillCompact: {
    height: 26,
    paddingHorizontal: 9,
  },
  deckQuickFilterPillActive: {
    backgroundColor: '#FFD166',
    borderColor: '#FDE68A',
  },
  deckQuickFilterText: {
    color: '#F3F4F6',
    fontSize: 11,
    fontWeight: '700',
    includeFontPadding: false,
  },
  deckQuickFilterTextActive: {
    color: '#090D14',
    fontWeight: '800',
  },
  qualitySuspectPillActive: {
    backgroundColor: 'rgba(220,38,38,0.86)',
    borderColor: 'rgba(252,165,165,0.85)',
  },
  qualitySuspectPillText: {
    color: '#FFFFFF',
    fontWeight: '800',
  },
  cardSuspectBadge: {
    position: 'absolute',
    right: 12,
    zIndex: 25,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(10,12,18,0.86)',
    borderWidth: 1,
    borderColor: 'rgba(255,209,102,0.65)',
  },
  cardSuspectBadgeText: {
    color: '#FDE68A',
    fontSize: 11,
    fontWeight: '800',
  },
  quickFilterEmptyBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(10,12,18,0.88)',
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.55)',
    maxWidth: 320,
  },
  quickFilterEmptyText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 1,
  },
  quickFilterResetBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(255,179,71,0.22)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: AppTheme.accentWarm,
  },
  quickFilterResetText: {
    color: '#FFD166',
    fontSize: 11,
    fontWeight: '800',
  },
  resumedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginHorizontal: 12,
    marginTop: 6,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: 'rgba(255,179,71,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.45)',
  },
  resumedBannerText: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  resumedResetBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(255,179,71,0.2)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: AppTheme.accentWarm,
  },
  resumedResetText: {
    color: AppTheme.accentWarm,
    fontSize: 11,
    fontWeight: '800',
  },
  zoomLockPill: {
    height: 34,
    minWidth: 34,
    paddingHorizontal: 8,
    borderRadius: 10,
    backgroundColor: '#161922',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.12)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  zoomLockPillActive: {
    backgroundColor: AppTheme.accentWarm,
    borderColor: AppTheme.accentWarm,
  },
  zoomLockText: {
    color: '#090D14',
    fontSize: 11,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  displayOptionsBtnActive: {
    borderColor: 'rgba(255,179,71,0.55)',
    backgroundColor: 'rgba(255,179,71,0.16)',
  },
  slimProgressTrack: { height: 2, backgroundColor: 'rgba(255,255,255,0.07)' },
  slimProgressFill: { height: '100%', backgroundColor: AppTheme.accentWarm },
  dockedStageRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'stretch',
    justifyContent: 'center',
    minHeight: 0,
    overflow: 'hidden',
  },
  deckStage: {
    flex: 1,
    alignSelf: 'stretch',
    height: '100%',
    minWidth: 0,
    minHeight: 0,
    marginHorizontal: 0,
    marginTop: 6,
    marginBottom: 0,
    overflow: 'hidden',
  },
  deckStageFull: { marginTop: 0 },
  floatingTopBannerStack: {
    position: 'absolute',
    top: 8,
    left: 10,
    right: 10,
    zIndex: 25,
    alignItems: 'center',
    gap: 6,
  },
  resumedBannerFloating: {
    width: '100%',
    maxWidth: 680,
    marginHorizontal: 0,
    marginTop: 0,
    backgroundColor: 'rgba(11, 13, 18, 0.78)',
    borderColor: 'rgba(255,179,71,0.48)',
  },
  cloudAutoJumpBannerFloating: {
    width: '100%',
    maxWidth: 680,
    marginHorizontal: 0,
    marginTop: 0,
    backgroundColor: 'rgba(11, 13, 18, 0.78)',
    borderColor: 'rgba(77,163,255,0.48)',
  },
  floatingExifHudWrap: {
    position: 'absolute',
    left: 10,
    right: 10,
    bottom: 8,
    zIndex: 24,
    borderRadius: 999,
    backgroundColor: 'rgba(11, 13, 18, 0.74)',
  },
  facePillOverlayWrap: {
    ...StyleSheet.absoluteFill,
    zIndex: 23,
  },
  facePillShiftExif: {
    transform: [{ translateY: -34 }],
  },
  facePillShiftDockHidden: {
    transform: [{ translateY: -40 }],
  },
  facePillShiftBoth: {
    transform: [{ translateY: -74 }],
  },
  floatingUndoCornerPill: {
    position: 'absolute',
    left: 12,
    height: 32,
    paddingHorizontal: 11,
    borderRadius: 16,
    zIndex: 24,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(11, 13, 18, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.58)',
  },
  floatingUndoCornerText: {
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '800',
  },
  floatingDockHiddenPill: {
    position: 'absolute',
    right: 12,
    height: 32,
    paddingHorizontal: 11,
    borderRadius: 16,
    zIndex: 24,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(11, 13, 18, 0.78)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.22)',
  },
  floatingDockHiddenText: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  edgeFlashPill: {
    position: 'absolute',
    top: '44%',
    width: 40,
    height: 54,
    borderRadius: 14,
    backgroundColor: 'rgba(8,10,14,0.8)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.32)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  edgeFlashFace: {
    borderColor: 'rgba(77,163,255,0.58)',
  },
  edgeFlashPhoto: {
    borderColor: 'rgba(255,179,71,0.58)',
  },
  edgeFlashLeft: { left: 18 },
  edgeFlashRight: { right: 18 },
  boundaryNoticePill: {
    position: 'absolute',
    top: 52,
    alignSelf: 'center',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(8,10,14,0.86)',
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.55)',
  },
  boundaryNoticeText: {
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '800',
  },
  cloudAutoJumpBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 12,
    marginTop: 6,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: 'rgba(77,163,255,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(77,163,255,0.42)',
  },
  cloudAutoJumpText: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 16,
  },
  cloudAutoJumpUndoBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: 'rgba(77,163,255,0.22)',
    borderWidth: 1,
    borderColor: 'rgba(77,163,255,0.5)',
  },
  cloudAutoJumpUndoText: {
    color: AppTheme.accent,
    fontSize: 12,
    fontWeight: '800',
  },
  handoffEntryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 10,
  },
  handoffEntryPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: 'rgba(77,163,255,0.1)',
    borderWidth: 1,
    borderColor: 'rgba(77,163,255,0.28)',
  },
  handoffEntryText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  handoffScanPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: 'rgba(255,179,71,0.1)',
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.32)',
  },
  handoffScanText: {
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '700',
  },

  pinnedHudWrap: {
    paddingHorizontal: 12,
    marginTop: 4,
  },
  stageFooterBar: {
    height: 42,
    marginTop: 6,
    marginBottom: 6,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  stageMetaCol: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  stageInfoBadge: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(77,163,255,0.14)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(77,163,255,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  metaIndex: {
    color: AppTheme.accentWarm,
    fontSize: 11,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  metaDot: { color: 'rgba(245, 245, 247, 0.65)', fontSize: 11 },
  metaDetail: {
    color: 'rgba(245, 245, 247, 0.92)',
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  undoPromptPill: {
    height: 36,
    minWidth: 148,
    maxWidth: 220,
    borderRadius: 18,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    backgroundColor: 'rgba(255,179,71,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.62)',
  },
  undoPromptAction: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },
  undoPromptCta: {
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '800',
    flexShrink: 0,
  },

  emptyCard: {
    flex: 1,
    marginHorizontal: 10,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
    gap: 12,
    backgroundColor: '#141720',
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  emptyReviewBox: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 36,
    gap: 10,
  },
  emptyTitle: { color: AppTheme.textPrimary, fontSize: 19, fontWeight: '800' },
  emptyDesc: { color: AppTheme.textSecondary, fontSize: 13, textAlign: 'center', lineHeight: 19 },
  emptyLastAction: {
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
  },
  emptyUndoBtn: {
    alignSelf: 'stretch',
    minHeight: AppLayout.buttonHeight,
    borderRadius: AppLayout.buttonRadius,
    borderWidth: 1,
    borderColor: 'rgba(255, 179, 71, 0.55)',
    backgroundColor: 'rgba(255, 179, 71, 0.14)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 18,
  },
  emptyUndoBtnText: { color: AppTheme.accentWarm, fontSize: 15, fontWeight: '700' },

  bottomDeckBar: {
    paddingTop: 6,
    paddingBottom: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.08)',
    backgroundColor: '#0B0D12',
  },
  bottomDeckBarCompact: {
    paddingTop: 3,
    paddingBottom: 2,
  },

  phoomToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingTop: 4,
    paddingBottom: 4,
    gap: 6,
  },
  phoomToolbarCompact: {
    paddingTop: 2,
    paddingBottom: 2,
  },
  toolbarLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 2,
    minWidth: 0,
  },
  toolItemSlot: {
    flexGrow: 0,
    flexShrink: 1,
    minWidth: 34,
    maxWidth: 64,
    alignItems: 'stretch',
    justifyContent: 'center',
  },
  toolItem: {
    flexGrow: 0,
    flexShrink: 1,
    minWidth: 34,
    maxWidth: 64,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    minHeight: 44,
    paddingHorizontal: 2,
    borderRadius: 10,
  },
  toolItemCompact: {
    minHeight: 40,
    gap: 0,
    paddingHorizontal: 0,
  },
  toolItemTrashActive: {
    backgroundColor: '#DC2626',
    borderWidth: 1,
    borderColor: '#FCA5A5',
  },
  toolItemSkipActive: {
    backgroundColor: 'rgba(255,255,255,0.18)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.42)',
  },
  toolItemKeepActive: {
    backgroundColor: 'rgba(34,197,94,0.28)',
    borderWidth: 1,
    borderColor: AppTheme.success,
  },
  toolItemFourStarActive: {
    backgroundColor: 'rgba(77,163,255,0.34)',
    borderWidth: 1.5,
    borderColor: AppTheme.accent,
  },
  toolItemFavActive: {
    backgroundColor: 'rgba(255,179,71,0.30)',
    borderWidth: 1.5,
    borderColor: AppTheme.accentWarm,
  },
  toolLabelActive: {
    fontWeight: '800',
  },
  liveTrashPillCompact: {
    paddingVertical: 5,
    paddingHorizontal: 7,
    maxWidth: 78,
  },
  fourStarToolItem: {
    borderRadius: 10,
    backgroundColor: 'rgba(77, 163, 255, 0.14)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(77, 163, 255, 0.45)',
    paddingHorizontal: 4,
  },
  toolLabel: {
    color: AppTheme.textSecondary,
    fontSize: 9,
    fontWeight: '700',
    includeFontPadding: false,
  },
  undoIconWrap: { position: 'relative' },
  undoMiniBadge: {
    position: 'absolute',
    top: -4,
    right: -7,
    minWidth: 14,
    height: 14,
    borderRadius: 7,
    paddingHorizontal: 3,
    backgroundColor: AppTheme.accentWarm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  undoMiniBadgeText: { color: '#090D14', fontSize: 9, fontWeight: '800', fontVariant: ['tabular-nums'] },

  liveTrashPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    marginLeft: 2,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 14,
    backgroundColor: '#161922',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
    flexShrink: 0,
    maxWidth: 106,
  },
  liveTrashPillActive: {
    borderColor: 'rgba(255,179,71,0.55)',
    backgroundColor: 'rgba(255,179,71,0.12)',
  },
  liveTrashTextCol: { alignItems: 'flex-end', flexShrink: 1, minWidth: 0 },
  liveTrashCount: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    lineHeight: 14,
  },
  liveTrashBytes: {
    color: AppTheme.accentWarm,
    fontSize: 9,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },

  // === Review ===
  reviewTopMeta: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 8,
  },
  reviewFreedHeadline: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  reviewSubHint: { color: AppTheme.textSecondary, fontSize: 11 },
  selectModeBtn: {
    paddingHorizontal: 11,
    height: 34,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.5)',
    backgroundColor: 'rgba(255,179,71,0.12)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  selectModeBtnActive: { backgroundColor: AppTheme.accentWarm, borderColor: AppTheme.accentWarm },
  selectModeText: { color: AppTheme.accentWarm, fontSize: 12, fontWeight: '800' },

  reviewTabsScroll: { flexGrow: 0 },
  reviewBannersInner: { paddingHorizontal: 14, paddingBottom: 6, gap: 6 },
  reviewTabsRow: { paddingHorizontal: 14, paddingBottom: 10, gap: 6 },
  reviewTabPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#141720',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.1)',
  },
  reviewTabPillActive: {
    backgroundColor: 'rgba(255,179,71,0.16)',
    borderColor: 'rgba(255,179,71,0.65)',
  },
  reviewTabLabel: { color: AppTheme.textSecondary, fontSize: 12, fontWeight: '700' },
  reviewTabLabelActive: { color: AppTheme.accentWarm },
  reviewTabCount: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  reviewTabCountActive: { color: AppTheme.accentWarm },

  reviewGrid: { paddingHorizontal: 6, paddingBottom: 12, gap: 3, flexGrow: 1 },
  reviewScanCard: {
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 9,
    backgroundColor: 'rgba(77,163,255,0.1)',
    borderWidth: 1,
    borderColor: 'rgba(77,163,255,0.34)',
    gap: 7,
  },
  reviewScanHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  reviewScanText: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 16,
  },
  reviewScanActionBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  reviewScanActionText: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '700',
  },
  reviewScanTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.12)',
    overflow: 'hidden',
  },
  reviewScanFill: {
    height: '100%',
    borderRadius: 2,
    backgroundColor: AppTheme.accent,
  },
  reviewFooterMoreWrap: {
    paddingVertical: 14,
    alignItems: 'center',
  },
  reviewFooterMoreBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 999,
    backgroundColor: '#141720',
    borderWidth: 1,
    borderColor: 'rgba(77,163,255,0.38)',
  },
  reviewFooterMoreText: {
    color: AppTheme.accent,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  webShortcutHint: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    textAlign: 'center',
    paddingTop: 4,
    paddingBottom: 2,
    opacity: 0.78,
  },

  // === v3 自适应悬浮 HUD + Liquid Glass ===
  floatingHudLayer: {
    zIndex: 30,
  },
  floatingFacePillLayer: {
    zIndex: 34,
  },
  floatingMinimapWrap: {
    position: 'absolute',
    zIndex: 35,
  },
  dockedMinimapWrap: {
    position: 'absolute',
    zIndex: 26,
  },
  floatingProgressTrack: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 2,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  floatingTopRow: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  floatingTopLeftGlass: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingLeft: 8,
    paddingRight: 10,
    height: 40,
    flexShrink: 1,
    minWidth: 0,
    maxWidth: '42%',
  },
  floatingTopLeftBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 40,
    flexShrink: 1,
    minWidth: 0,
  },
  floatingTopTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '800',
    flexShrink: 1,
  },
  floatingTopRightGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  floatingTopPillGlass: {
    height: 40,
    justifyContent: 'center',
    alignItems: 'center',
    flexShrink: 0,
  },
  floatingProgressPillGlass: {
    backgroundColor: 'rgba(10,12,18,0.82)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.22)',
  },
  floatingTopCloudBtn: {
    height: 40,
    paddingHorizontal: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  floatingTopZoomBtn: {
    height: 40,
    minWidth: 38,
    paddingHorizontal: 9,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  floatingProgressBtn: {
    height: 40,
    paddingHorizontal: 13,
    borderRadius: 999,
    backgroundColor: 'rgba(10,12,18,0.72)',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flexShrink: 0,
  },
  floatingSettingsBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  floatingBannerStack: {
    position: 'absolute',
    alignItems: 'center',
    gap: 6,
  },
  floatingResumeGlass: {
    maxWidth: 420,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  floatingResumeInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  floatingResumeText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  floatingAutoJumpGlass: {
    width: '100%',
    maxWidth: 520,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  floatingAutoJumpInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  floatingBottomStack: {
    position: 'absolute',
    alignItems: 'center',
  },
  floatingBottomStackInner: {
    width: '100%',
    gap: 6,
  },
  floatingCompactRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  floatingBottomLeftCompactRow: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  floatingCompactChipGlass: {
    height: 28,
    maxWidth: 230,
    justifyContent: 'center',
    flexShrink: 1,
  },
  floatingCompactChipBtn: {
    height: 28,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  floatingCompactMetaText: {
    color: 'rgba(245, 245, 247, 0.92)',
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  floatingCompactUndoGlass: {
    height: 28,
    justifyContent: 'center',
  },
  floatingCompactUndoBtn: {
    height: 28,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  floatingFilmstripChipGlass: {
    height: 28,
    justifyContent: 'center',
  },
  floatingMetaFullGlass: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    gap: 4,
  },
  floatingMetaFullRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  floatingMetaUndoPill: {
    height: 26,
    borderRadius: 13,
    paddingHorizontal: 9,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: 'rgba(255,179,71,0.16)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,179,71,0.55)',
  },
  floatingFilmstripGlass: {
    overflow: 'hidden',
  },
  floatingBottomDockOuter: {
    position: 'absolute',
    alignItems: 'center',
  },
  floatingBottomDockInner: {
    width: '100%',
    gap: 6,
  },
  floatingAlbumDockGlass: {
    overflow: 'hidden',
  },
  floatingBottomIslandGlass: {
    width: '100%',
    overflow: 'hidden',
  },
  floatingIslandToolbar: {
    width: '100%',
    paddingHorizontal: 10,
    paddingTop: 6,
    paddingBottom: 6,
    gap: 6,
  },
  floatingLiveTrashPill: {
    backgroundColor: 'rgba(16,19,28,0.82)',
    borderRadius: 16,
  },
  floatingRightRailWrap: {
    position: 'absolute',
    justifyContent: 'center',
    alignItems: 'center',
  },
  floatingRightRailGlass: {
    width: RIGHT_RAIL_WIDTH,
    paddingVertical: 8,
    paddingHorizontal: 4,
    alignItems: 'center',
    gap: 4,
  },
  floatingRailBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  floatingRailBtnCompact: {
    width: 44,
    height: 33,
    borderRadius: 17,
  },
  floatingRailFourStar: {
    backgroundColor: 'rgba(77, 163, 255, 0.16)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(77, 163, 255, 0.45)',
  },
  floatingRailPendingBtn: {
    marginTop: 2,
    minWidth: 44,
    height: 36,
    borderRadius: 18,
    paddingHorizontal: 6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.16)',
  },
  floatingRailPendingCount: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  floatingRightRailAlbumDockWrap: {
    position: 'absolute',
  },
  floatingLeftRailWrap: {
    position: 'absolute',
    justifyContent: 'center',
  },
  floatingVerticalFilmstripGlass: {
    overflow: 'hidden',
  },
  floatingLeftMetaCardWrap: {
    position: 'absolute',
    width: 132,
  },
  floatingLeftMetaCardGlass: {
    padding: 9,
    gap: 4,
  },
  floatingLeftMetaCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  floatingLeftMetaText: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '600',
    lineHeight: 14,
    fontVariant: ['tabular-nums'],
  },
  floatingLeftExifText: {
    color: AppTheme.accent,
    fontSize: 9,
    fontWeight: '700',
    lineHeight: 13,
    fontVariant: ['tabular-nums'],
  },
  floatingLeftUndoBtn: {
    marginTop: 2,
    height: 24,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    backgroundColor: 'rgba(255,179,71,0.16)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,179,71,0.5)',
  },
  floatingLeftUndoText: {
    color: AppTheme.accentWarm,
    fontSize: 10,
    fontWeight: '800',
  },
  floatingDockHiddenGlass: {
    position: 'absolute',
    height: 32,
    justifyContent: 'center',
  },
  floatingDockHiddenGlassBtn: {
    height: 32,
    paddingHorizontal: 11,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  reviewCell: {
    borderRadius: 4,
    overflow: 'hidden',
    backgroundColor: '#141720',
  },
  cellImg: { width: '100%', height: '100%' },
  cellPlaceholder: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 6,
    backgroundColor: '#191D29',
  },
  cellPlaceholderText: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '600',
    textAlign: 'center',
  },
  cellBadge: { position: 'absolute', top: 4, left: 4, borderRadius: 5, paddingHorizontal: 5, paddingVertical: 2 },
  cellBadgeText: { color: '#090D14', fontSize: 9, fontWeight: '800' },
  cellBottomMeta: {
    position: 'absolute',
    right: 4,
    bottom: 4,
    backgroundColor: 'rgba(0,0,0,0.68)',
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  cellBottomText: {
    color: AppTheme.textPrimary,
    fontSize: 9,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  selectCircle: {
    position: 'absolute',
    left: 5,
    bottom: 5,
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: '#fff',
    backgroundColor: 'rgba(0,0,0,0.42)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectCircleActive: {
    backgroundColor: AppTheme.accentWarm,
    borderColor: AppTheme.accentWarm,
  },

  reviewFooter: {
    padding: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.1)',
    backgroundColor: '#11141B',
  },
  reviewFooterInner: {
    gap: 10,
  },
  reviewUndoBanner: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255, 179, 71, 0.45)',
    backgroundColor: 'rgba(255, 179, 71, 0.14)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  undoBannerLeft: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 },
  undoBannerSummary: { flex: 1, color: AppTheme.textPrimary, fontSize: 12, fontWeight: '600' },
  undoBannerCta: { backgroundColor: AppTheme.accentWarm, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  undoBannerCtaText: { color: '#090D14', fontSize: 12, fontWeight: '800' },

  batchBar: { flexDirection: 'row', gap: 10 },
  batchGhostBtn: {
    paddingHorizontal: 16,
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  batchGhostText: { color: AppTheme.textPrimary, fontSize: 13, fontWeight: '700' },
  batchPrimaryBtn: {
    flex: 1,
    minHeight: 46,
    borderRadius: 12,
    backgroundColor: AppTheme.accentWarm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  batchPrimaryText: { color: '#090D14', fontSize: 14, fontWeight: '800' },

  // === NAS Modal ===
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.74)' },
  modalKav: { flex: 1 },
  modalCardWrap: { flex: 1, justifyContent: 'center', paddingHorizontal: 20 },
  modalCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 18,
    maxHeight: '100%',
    flexShrink: 1,
    width: '100%',
    alignSelf: 'center',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 10,
    flexShrink: 0,
  },
  modalHeaderActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dismissKbBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
  },
  dismissKbText: { color: AppTheme.textSecondary, fontSize: 11, fontWeight: '600' },
  modalCloseBtn: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  modalScroll: { flexGrow: 0, flexShrink: 1 },
  modalScrollContent: { gap: 10 },
  modalErrorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.danger,
    backgroundColor: AppTheme.background,
  },
  modalErrorBoxCol: {
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.danger,
    backgroundColor: AppTheme.background,
  },
  modalErrorRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  modalErrorText: { flex: 1, color: AppTheme.danger, fontSize: 12 },
  fieldGroup: { gap: 5 },
  fieldLabel: { color: AppTheme.textSecondary, fontSize: 11, fontWeight: '600', paddingLeft: 2 },
  hostWarnBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.45)',
    backgroundColor: 'rgba(255,179,71,0.08)',
  },
  qcRouteBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: 'rgba(255,179,71,0.08)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,179,71,0.35)',
  },
  qcRouteText: {
    flex: 1,
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '600',
  },
  qcHintText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    paddingLeft: 2,
  },
  hostWarnBoxCol: {
    gap: 7,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.45)',
    backgroundColor: 'rgba(255,179,71,0.08)',
  },
  hostWarnRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  hostWarnText: { flex: 1, color: AppTheme.accentWarm, fontSize: 11, lineHeight: 16 },
  certCard: {
    gap: 8,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.5)',
    backgroundColor: AppTheme.background,
  },
  certCardHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  certCardTitle: { flex: 1, color: AppTheme.textPrimary, fontSize: 13, fontWeight: '700' },
  certMetaText: { color: AppTheme.textSecondary, fontSize: 11 },
  certFpLabel: { color: AppTheme.textSecondary, fontSize: 10, fontWeight: '600' },
  certFpValue: {
    color: AppTheme.accentWarm,
    fontSize: 11,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    lineHeight: 16,
  },
  certChangedHint: {
    color: AppTheme.danger,
    fontSize: 10,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  certActionsRow: { gap: 8, paddingTop: 2 },
  certPrimaryBtn: {
    backgroundColor: AppTheme.accentWarm,
    borderRadius: 10,
    paddingVertical: 9,
    alignItems: 'center',
  },
  certPrimaryBtnText: { color: '#090D14', fontSize: 12, fontWeight: '800' },
  certSecondaryBtn: {
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
    paddingVertical: 9,
    alignItems: 'center',
  },
  certSecondaryBtnText: { color: AppTheme.textPrimary, fontSize: 12, fontWeight: '600' },
  inlineActionBtn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
  },
  inlineActionBtnText: { color: AppTheme.accentWarm, fontSize: 12, fontWeight: '600' },
  trustedCertRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingTop: 2 },
  trustedCertText: { color: AppTheme.textSecondary, fontSize: 11 },
  trustedCertClear: { marginLeft: 'auto', color: AppTheme.accentWarm, fontSize: 11, fontWeight: '600' },
  modalTitle: { flex: 1, color: AppTheme.textPrimary, fontSize: 16, fontWeight: '800' },
  segRow: { flexDirection: 'row', gap: 8 },
  segBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
    alignItems: 'center',
  },
  segActive: { backgroundColor: AppTheme.accentWarm, borderColor: AppTheme.accentWarm },
  segText: { color: AppTheme.textSecondary, fontSize: 12, fontWeight: '700' },
  input: {
    backgroundColor: AppTheme.background,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    color: AppTheme.textPrimary,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
  },
  storageQuotaStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: '#141720',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.1)',
  },
  storageQuotaStripWarn: {
    borderColor: 'rgba(255,179,71,0.45)',
    backgroundColor: 'rgba(255,179,71,0.08)',
  },
  storageQuotaText: {
    flex: 1,
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  storageQuotaWarnBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: 'rgba(255,179,71,0.2)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,179,71,0.6)',
  },
  storageQuotaWarnBadgeText: {
    color: AppTheme.accentWarm,
    fontSize: 10,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  storageQuotaCta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  storageQuotaCtaText: {
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '700',
  },
});
