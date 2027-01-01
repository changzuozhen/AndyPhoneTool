/**
 * NAS 重复照片扫描与偏好去重工作台：
 * - 单一原生 Modal 内状态切换（main ↔ confirm_mark ↔ done ↔ preview），杜绝 iOS 多层 Modal 叠放异常；
 * - 扫描 -> 目录差异与智能去重建议 -> 选择清理目录偏好（优先清理 / 保留保护）->
 *   其他有差异/星级冲突/未指定偏好的组展示差异详情供人工逐份勾选；
 * - 执行阶段仅把选中的多余副本标为 `1★ 淘汰`（绝不直接删原文件），完成后一键直达阶段二 `NasOneStarCleanupModal` 二次确认删除。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  DeckVideoPlayer,
  extractNasVideoCoverFrame,
  extractNasVideoKeyframes,
  type ExtractedVideoKeyframe,
} from '@/components/photo-cull/DeckVideoPlayer';
import {
  ActionButton,
  FilterPill,
  InfoBadge,
  NoticeBanner,
  SegmentedControl,
  TelemetryTile,
} from '@/components/ui';
import { AppTheme, DesignTokens } from '@/constants/theme';
import { formatAssetDateTime, formatCompactSize, formatNasStarLabel } from '@/lib/photo-cull/cullEngine';
import {
  applyAllPairSuggestions,
  applyKeepRoleProtection,
  applyPreferredRoleCleanup,
  buildDuplicateCleanupPlan,
  buildEmptyDuplicatePreferences,
  buildNasCleanupAssetsFromMembers,
  computeDuplicatePlanTotals,
  toggleGroupMemberCleanup,
  type DuplicateCleanupPreferences,
  type DupGroup,
  type DupScanMember,
  type FolderPairSuggestion,
  type MarkOneStarTarget,
} from '@/lib/photo-cull/duplicateCleanupPlan';
import {
  formatDuplicateScanScopeLabel,
  markDuplicateMembersOneStar,
  runNasDuplicateScan,
  type DuplicateScanScope,
  type RunDuplicateScanResult,
} from '@/lib/photo-cull/duplicateScanRuntime';
import type { CameraReviewPreset, CullAsset } from '@/lib/photo-cull/types';
import { formatShortVideoDuration } from '@/lib/photo-cull/videoStreamHelper';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import { formatBytes } from '@/lib/synology/formEncoding';
import { trySilentRelogin, type NasServerConfig } from '@/lib/synology/nasKeychain';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';

type ModalStage = 'main' | 'confirm_mark' | 'done' | 'preview' | 'compare';
type ActiveTab = 'pairs' | 'manual';
type ManualFilter = 'all' | 'undecided' | 'already_one_star' | 'skipped';

interface KeyframeMemberState {
  status: 'idle' | 'loading' | 'done' | 'error' | 'unsupported';
  frames: ExtractedVideoKeyframe[];
  durationSec?: number;
  errorMessage?: string;
}

export interface NasDuplicateCleanupModalProps {
  visible: boolean;
  nasCfg: NasServerConfig;
  fotoSid: string | null;
  albumPassphrase?: string;
  presets: readonly CameraReviewPreset[];
  defaultScope: DuplicateScanScope;
  mapAssetUri: (asset: CullAsset) => CullAsset;
  onRequestThumbs?: (assets: CullAsset[]) => void;
  onRequestPreview?: (assets: CullAsset[]) => void;
  onVideoFrameCached?: (assetId: string, fileUri: string, durationSec?: number) => void;
  onFotoSidRefreshed?: (sid: string) => void;
  onOpenNasLogin: () => void;
  onMarkedOneStarAssets?: (itemIds: number[]) => void;
  onProceedToStageTwoCleanup: (assets: CullAsset[]) => void;
  onOpenGlobalOneStarCenter?: () => void;
  onClose: () => void;
}

function memberToThumbAsset(m: DupScanMember, fallbackPassphrase?: string): CullAsset {
  const effectivePassphrase = m.passphrase ?? fallbackPassphrase;
  return {
    id: `syno:${m.space}:${m.folderId}:${m.baseStem}:${m.id}`,
    source: 'synology',
    mediaType: m.kind === 'video' ? 'video' : 'photo',
    filename: m.filename,
    uri: m.previewUri || m.thumbUri,
    thumbUri: m.thumbUri,
    previewUri: m.previewUri,
    ...(m.thumbFallbackUris?.length ? { thumbFallbackUris: m.thumbFallbackUris } : {}),
    ...(m.previewFallbackUris?.length ? { previewFallbackUris: m.previewFallbackUris } : {}),
    ...(m.thumbReadyState ? { thumbReadyState: m.thumbReadyState } : {}),
    ...(m.ownerUserId !== undefined ? { ownerUserId: m.ownerUserId } : {}),
    ...(m.durationSec !== undefined ? { durationSec: m.durationSec } : {}),
    width: m.width || 1600,
    height: m.height || 1067,
    createdAt: (m.time || 0) * 1000,
    fileSize: m.filesize,
    synologyItemIds: [m.id],
    rating: m.rating,
    subtitle: m.folderPath,
    ...(effectivePassphrase ? { videoDownloadUrl: undefined } : {}),
  };
}

function isThumbStateUnusable(m: DupScanMember): boolean {
  const s = m.thumbReadyState;
  if (!s) return false;
  const values = [s.sm, s.m, s.xl].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  if (values.length === 0) return false;
  return values.every((v) => {
    const low = v.trim().toLowerCase();
    return low === 'broken' || low === 'converting';
  });
}

function formatMtimeShort(mtimeSec: number | null): string {
  if (!mtimeSec || mtimeSec <= 0) return '写入时间未知';
  return formatAssetDateTime(mtimeSec * 1000);
}

interface DupMemberThumbProps {
  member: DupScanMember;
  styleObj: object;
  mappedAsset: CullAsset;
  overrideUri?: string;
  durationSec?: number;
  coverExtracting?: boolean;
  onImageFailed?: (member: DupScanMember) => void;
  contentFit?: 'cover' | 'contain';
  compact?: boolean;
}

function DupMemberThumb({
  member,
  styleObj,
  mappedAsset,
  overrideUri,
  durationSec,
  coverExtracting = false,
  onImageFailed,
  contentFit = 'cover',
  compact = false,
}: DupMemberThumbProps) {
  const candidates = useMemo(() => {
    const raw = [
      overrideUri,
      mappedAsset.thumbUri,
      ...(mappedAsset.thumbFallbackUris ?? []),
      mappedAsset.previewUri,
      mappedAsset.uri,
    ];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const u of raw) {
      const clean = typeof u === 'string' ? u.trim() : '';
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
    }
    return out;
  }, [
    mappedAsset.previewUri,
    mappedAsset.thumbFallbackUris,
    mappedAsset.thumbUri,
    mappedAsset.uri,
    overrideUri,
  ]);

  const candidatesKey = candidates.join('|');
  const [candIdx, setCandIdx] = useState(0);
  const [failedAll, setFailedAll] = useState(false);

  useEffect(() => {
    setCandIdx(0);
    setFailedAll(false);
  }, [candidatesKey]);

  const activeUri = !failedAll && candIdx < candidates.length ? candidates[candIdx] : '';
  const effectiveDuration = durationSec ?? member.durationSec;
  const isVideo = member.kind === 'video';

  return (
    <View style={[styleObj, styles.thumbFrame]}>
      {activeUri ? (
        <Image
          source={{ uri: activeUri }}
          style={StyleSheet.absoluteFill}
          contentFit={contentFit}
          cachePolicy={resolveImageViewCachePolicy(activeUri)}
          onError={() => {
            if (candIdx + 1 < candidates.length) {
              setCandIdx((prev) => prev + 1);
            } else {
              setFailedAll(true);
              onImageFailed?.(member);
            }
          }}
        />
      ) : null}

      {!activeUri ? (
        <View style={styles.thumbPlaceholder}>
          {coverExtracting ? (
            <ActivityIndicator size="small" color={AppTheme.accentWarm} />
          ) : (
            <Ionicons
              name={isVideo ? 'videocam-outline' : 'image-outline'}
              size={compact ? 18 : 24}
              color={AppTheme.textSecondary}
            />
          )}
          <Text style={styles.thumbPlaceholderText} numberOfLines={2}>
            {coverExtracting
              ? '正在抽取封面帧…'
              : isVideo
                ? '暂无缩略图\n点对比可播放/截帧'
                : '缩略图加载失败'}
          </Text>
        </View>
      ) : null}

      {isVideo ? (
        <View style={styles.videoBadge}>
          <Ionicons name="play" size={9} color="#090D14" />
          <Text style={styles.videoBadgeText}>
            {effectiveDuration && effectiveDuration > 0
              ? formatShortVideoDuration(effectiveDuration)
              : '视频'}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

export function NasDuplicateCleanupModal({
  visible,
  nasCfg,
  fotoSid,
  albumPassphrase,
  presets,
  defaultScope,
  mapAssetUri,
  onRequestThumbs,
  onRequestPreview,
  onVideoFrameCached,
  onFotoSidRefreshed,
  onOpenNasLogin,
  onMarkedOneStarAssets,
  onProceedToStageTwoCleanup,
  onOpenGlobalOneStarCenter,
  onClose,
}: NasDuplicateCleanupModalProps) {
  const insets = useSafeAreaInsets();
  const responsive = useResponsiveLayout();
  const isWideCompare = responsive.width >= 760;
  const [stage, setStage] = useState<ModalStage>('main');
  const [activeTab, setActiveTab] = useState<ActiveTab>('pairs');
  const [manualFilter, setManualFilter] = useState<ManualFilter>('all');
  const [scopeChoice, setScopeChoice] = useState<'current' | 'personal_all'>('current');
  const [scanning, setScanning] = useState(false);
  const [scanProgressMsg, setScanProgressMsg] = useState('');
  const [scanLoaded, setScanLoaded] = useState(0);
  const [scanTotal, setScanTotal] = useState<number | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<{
    tone: 'accent' | 'warm' | 'success';
    message: string;
  } | null>(null);
  const [scanResult, setScanResult] = useState<RunDuplicateScanResult | null>(null);
  const [prefs, setPrefs] = useState<DuplicateCleanupPreferences>(() =>
    buildEmptyDuplicatePreferences(),
  );
  const [expandedPairs, setExpandedPairs] = useState<Record<string, boolean>>({});
  const [previewMember, setPreviewMember] = useState<DupScanMember | null>(null);
  const [previewGroupKey, setPreviewGroupKey] = useState<string | null>(null);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewSeekSec, setPreviewSeekSec] = useState<number | undefined>(undefined);
  const [compareGroupKey, setCompareGroupKey] = useState<string | null>(null);
  const [activePlayMemberIds, setActivePlayMemberIds] = useState<number[]>([]);
  const [dualMutedPlay, setDualMutedPlay] = useState(false);
  const [playSeekByMemberId, setPlaySeekByMemberId] = useState<Record<number, number>>({});
  const [selectedKeyframeSlot, setSelectedKeyframeSlot] = useState<number | null>(null);
  const [keyframesByMemberId, setKeyframesByMemberId] = useState<Record<number, KeyframeMemberState>>({});
  const [keyframeBatchBusy, setKeyframeBatchBusy] = useState(false);
  const [videoCoverByMemberId, setVideoCoverByMemberId] = useState<Record<number, string>>({});
  const [videoDurationByMemberId, setVideoDurationByMemberId] = useState<Record<number, number>>({});
  const [coverExtractingIds, setCoverExtractingIds] = useState<Record<number, boolean>>({});
  const [markingBusy, setMarkingBusy] = useState(false);
  const [markProgress, setMarkProgress] = useState<{ done: number; total: number }>({ done: 0, total: 0 });
  const [markDoneInfo, setMarkDoneInfo] = useState<{
    succeededTargets: MarkOneStarTarget[];
    failedTargets: MarkOneStarTarget[];
    skippedAlreadyOneStarCount: number;
  } | null>(null);

  const abortRef = useRef<{ aborted: boolean }>({ aborted: false });
  const keyframeAbortRef = useRef<{ aborted: boolean }>({ aborted: false });
  const coverAttemptedIdsRef = useRef<Set<number>>(new Set());
  const coverActiveRef = useRef<boolean>(false);
  const coverQueueRef = useRef<DupScanMember[]>([]);
  const autoScanOnceRef = useRef(false);
  const lastScannedScopeLabelRef = useRef<string | null>(null);
  const autoExtractedGroupRef = useRef<string | null>(null);

  const effectiveScope = useMemo<DuplicateScanScope>(() => {
    if (scopeChoice === 'personal_all') {
      return { kind: 'all', space: 'personal' };
    }
    return defaultScope;
  }, [defaultScope, scopeChoice]);

  const currentScopeLabel = useMemo(
    () => formatDuplicateScanScopeLabel(effectiveScope),
    [effectiveScope],
  );

  const analysis = scanResult?.analysis ?? null;

  const plan = useMemo(() => {
    if (!analysis) return null;
    return buildDuplicateCleanupPlan(analysis, prefs);
  }, [analysis, prefs]);

  const totals = useMemo(() => {
    if (!plan) return null;
    return computeDuplicatePlanTotals(plan);
  }, [plan]);

  // 识别待人工组中「一侧已标 1★ 淘汰、另一侧非 1★ 且无高危星级冲突」的组，避免用户重复逐组核对
  const manualGroupsSplit = useMemo(() => {
    const manualList = plan?.needsManual ?? [];
    const alreadyOneStarGroupKeys = new Set<string>();
    const undecidedItems: typeof manualList = [];
    const alreadyOneStarItems: typeof manualList = [];
    const targetByKey = new Map<string, MarkOneStarTarget>();

    for (const item of manualList) {
      const hasDangerConflict =
        item.reason.includes('保留侧已标 1★') || item.reason.includes('星级更高');
      const oneStarMembers = item.group.members.filter((m) => m.rating === 1);
      const nonOneStarMembers = item.group.members.filter((m) => m.rating !== 1);
      const isAlreadyMarkedOneSide =
        !item.override &&
        !hasDangerConflict &&
        oneStarMembers.length > 0 &&
        nonOneStarMembers.length > 0;

      if (isAlreadyMarkedOneSide) {
        alreadyOneStarGroupKeys.add(item.group.groupKey);
        alreadyOneStarItems.push(item);
        for (const m of oneStarMembers) {
          const k = `${m.space}:${m.id}`;
          if (targetByKey.has(k)) continue;
          targetByKey.set(k, {
            space: m.space,
            itemId: m.id,
            groupKey: item.group.groupKey,
            filename: m.filename,
            folderId: m.folderId,
            folderPath: m.folderPath,
            filesize: Math.max(0, m.filesize || 0),
            prevRating: m.rating,
            isFromAutoPref: false,
            member: m,
          });
        }
      } else {
        undecidedItems.push(item);
      }
    }

    const alreadyOneStarTargets = [...targetByKey.values()];
    const alreadyOneStarBytes = alreadyOneStarTargets.reduce(
      (acc, t) => acc + Math.max(0, t.filesize || 0),
      0,
    );
    return {
      alreadyOneStarGroupKeys,
      undecidedItems,
      alreadyOneStarItems,
      alreadyOneStarTargets,
      alreadyOneStarBytes,
    };
  }, [plan]);

  const visibleManualItems = useMemo(() => {
    if (manualFilter === 'undecided') return manualGroupsSplit.undecidedItems;
    if (manualFilter === 'already_one_star') return manualGroupsSplit.alreadyOneStarItems;
    return plan?.needsManual ?? [];
  }, [manualFilter, manualGroupsSplit, plan]);

  const handleGoCleanupAlreadyOneStar = useCallback(() => {
    if (manualGroupsSplit.alreadyOneStarTargets.length === 0) return;
    if (Platform.OS !== 'web') {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    }
    const assets = buildNasCleanupAssetsFromMembers(manualGroupsSplit.alreadyOneStarTargets);
    onClose();
    onProceedToStageTwoCleanup(assets);
  }, [manualGroupsSplit.alreadyOneStarTargets, onClose, onProceedToStageTwoCleanup]);

  const handleStartScan = useCallback(async (overrideScope?: DuplicateScanScope) => {
    if (!nasCfg.host.trim() || !fotoSid) {
      onOpenNasLogin();
      return;
    }
    const targetScope = overrideScope ?? effectiveScope;
    abortRef.current = { aborted: false };
    setScanning(true);
    setScanError(null);
    setActionNotice(null);
    setScanProgressMsg('正在连接 NAS 准备扫描…');
    setScanLoaded(0);
    setScanTotal(null);
    setMarkDoneInfo(null);
    setStage('main');

    try {
      const res = await runNasDuplicateScan({
        cfg: nasCfg,
        sid: fotoSid,
        scope: targetScope,
        albumPassphrase: targetScope.kind === 'album' ? albumPassphrase : undefined,
        presets,
        abortSignal: abortRef.current,
        onProgress: (info) => {
          setScanProgressMsg(info.message);
          setScanLoaded(info.loaded);
          setScanTotal(info.total);
        },
        onSessionExpiredRelogin: async () => {
          const relogin = await trySilentRelogin(nasCfg, 'Foto');
          if (relogin.ok) {
            onFotoSidRefreshed?.(relogin.sid);
            return relogin.sid;
          }
          return null;
        },
      });
      setScanResult(res);
      lastScannedScopeLabelRef.current = res.scopeLabel;
      // 扫描完成后仅保留空偏好（保守默认，由用户点「全部采用建议」或逐对选择），并切到有内容的 tab
      setPrefs(buildEmptyDuplicatePreferences());
      setExpandedPairs({});
      setVideoCoverByMemberId({});
      setVideoDurationByMemberId({});
      setKeyframesByMemberId({});
      coverAttemptedIdsRef.current.clear();
      coverQueueRef.current = [];
      setActiveTab(res.analysis.folderPairSuggestions.length > 0 ? 'pairs' : 'manual');
      setManualFilter('all');
    } catch (err) {
      setScanError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  }, [albumPassphrase, effectiveScope, fotoSid, nasCfg, onFotoSidRefreshed, onOpenNasLogin, presets]);

  useEffect(() => {
    if (!visible) {
      abortRef.current.aborted = true;
      keyframeAbortRef.current.aborted = true;
      autoScanOnceRef.current = false;
      setActivePlayMemberIds([]);
      setPreviewPlaying(false);
      setKeyframeBatchBusy(false);
      coverQueueRef.current = [];
      return;
    }
    setStage('main');
    setCompareGroupKey(null);
    setActivePlayMemberIds([]);
    setPreviewPlaying(false);
    setPreviewSeekSec(undefined);
    setSelectedKeyframeSlot(null);
    const desiredLabel = formatDuplicateScanScopeLabel(defaultScope);
    const scopeChanged =
      lastScannedScopeLabelRef.current !== null && lastScannedScopeLabelRef.current !== desiredLabel;
    if (!autoScanOnceRef.current && nasCfg.host.trim() && fotoSid && (!scanResult || scopeChanged)) {
      autoScanOnceRef.current = true;
      setScopeChoice('current');
      void handleStartScan(defaultScope);
    }
  }, [defaultScope, fotoSid, handleStartScan, nasCfg.host, scanResult, visible]);

  // 打开大图预览时按需拉取 size=xl 高清预览图（而非沿用模糊小缩略图）
  useEffect(() => {
    if (!visible || stage !== 'preview' || !previewMember || !onRequestPreview) return;
    if (previewMember.kind === 'video') return;
    onRequestPreview([memberToThumbAsset(previewMember, albumPassphrase)]);
  }, [albumPassphrase, onRequestPreview, previewMember, stage, visible]);

  // 为当前展示的待人工核对与展开的目录样本预热缩略图（兼容自签 TLS 缓存）
  useEffect(() => {
    if (!visible || !onRequestThumbs || !plan) return;
    const assets: CullAsset[] = [];
    if (activeTab === 'manual') {
      for (const item of visibleManualItems.slice(0, 12)) {
        for (const m of item.group.members.slice(0, 4)) {
          assets.push(memberToThumbAsset(m, albumPassphrase));
        }
      }
    } else if (analysis) {
      for (const pair of analysis.folderPairSuggestions) {
        if (!expandedPairs[pair.pairKey]) continue;
        for (const g of pair.sampleGroups.slice(0, 4)) {
          for (const m of g.members.slice(0, 2)) {
            assets.push(memberToThumbAsset(m, albumPassphrase));
          }
        }
      }
    }
    if (assets.length > 0) {
      onRequestThumbs(assets);
    }
  }, [activeTab, albumPassphrase, analysis, expandedPairs, onRequestThumbs, plan, visible, visibleManualItems]);

  // 串行懒抽取缺失/损坏缩略图的视频封面帧（仅在 DSM 缩略图不可用或加载失败时触发，避免冲击 NAS）
  const pumpCoverQueue = useCallback(async () => {
    if (coverActiveRef.current || !visible || !fotoSid || !nasCfg.host.trim()) return;
    coverActiveRef.current = true;
    try {
      while (coverQueueRef.current.length > 0) {
        const nextMember = coverQueueRef.current.shift();
        if (!nextMember) break;
        if (Platform.OS === 'android' || Platform.OS === 'web') break;
        setCoverExtractingIds((prev) => ({ ...prev, [nextMember.id]: true }));
        try {
          const thumbAsset = memberToThumbAsset(nextMember, albumPassphrase);
          const res = await extractNasVideoCoverFrame({
            asset: thumbAsset,
            nasCfg,
            fotoSid,
            nasSpace: nextMember.space,
            passphrase: nextMember.passphrase ?? albumPassphrase,
          });
          if (res?.fileUri) {
            setVideoCoverByMemberId((prev) => ({ ...prev, [nextMember.id]: res.fileUri }));
            if (res.durationSec && res.durationSec > 0) {
              setVideoDurationByMemberId((prev) => ({ ...prev, [nextMember.id]: res.durationSec! }));
            }
            onVideoFrameCached?.(thumbAsset.id, res.fileUri, res.durationSec);
          }
        } catch {
          // 忽略单个视频封面抽取失败，由占位卡引导用户点击对比播放
        } finally {
          setCoverExtractingIds((prev) => {
            if (!prev[nextMember.id]) return prev;
            const copy = { ...prev };
            delete copy[nextMember.id];
            return copy;
          });
        }
      }
    } finally {
      coverActiveRef.current = false;
    }
  }, [albumPassphrase, fotoSid, nasCfg, onVideoFrameCached, visible]);

  const enqueueVideoCoverExtraction = useCallback(
    (member: DupScanMember) => {
      if (member.kind !== 'video') return;
      if (!fotoSid || !nasCfg.host.trim()) return;
      if (coverAttemptedIdsRef.current.has(member.id)) return;
      coverAttemptedIdsRef.current.add(member.id);
      coverQueueRef.current.push(member);
      void pumpCoverQueue();
    },
    [fotoSid, nasCfg.host, pumpCoverQueue],
  );

  // 对明确标记全部缩略图尺寸不可用的视频主动排队抽封面帧
  useEffect(() => {
    if (!visible || !plan || activeTab !== 'manual') return;
    if (Platform.OS === 'android' || Platform.OS === 'web') return;
    for (const item of visibleManualItems.slice(0, 8)) {
      for (const m of item.group.members) {
        if (m.kind === 'video' && isThumbStateUnusable(m)) {
          enqueueVideoCoverExtraction(m);
        }
      }
    }
  }, [activeTab, enqueueVideoCoverExtraction, plan, visible, visibleManualItems]);

  const compareGroup = useMemo(() => {
    if (!compareGroupKey || !analysis) return null;
    return analysis.groups.find((g) => g.groupKey === compareGroupKey) ?? null;
  }, [analysis, compareGroupKey]);

  const compareManualItem = useMemo(() => {
    if (!compareGroupKey || !plan) return null;
    return plan.needsManual.find((item) => item.group.groupKey === compareGroupKey) ?? null;
  }, [compareGroupKey, plan]);

  const handleExtractMemberKeyframes = useCallback(
    async (member: DupScanMember) => {
      if (member.kind !== 'video' || !fotoSid || !nasCfg.host.trim()) return;
      if (keyframeAbortRef.current.aborted) {
        keyframeAbortRef.current = { aborted: false };
      }
      const thumbAsset = memberToThumbAsset(member, albumPassphrase);
      setKeyframesByMemberId((prev) => ({
        ...prev,
        [member.id]: {
          status: 'loading',
          frames: prev[member.id]?.frames ?? [],
          durationSec: videoDurationByMemberId[member.id] ?? member.durationSec,
        },
      }));
      const res = await extractNasVideoKeyframes({
        asset: {
          ...thumbAsset,
          durationSec: videoDurationByMemberId[member.id] ?? member.durationSec,
        },
        nasCfg,
        fotoSid,
        nasSpace: member.space,
        passphrase: member.passphrase ?? albumPassphrase,
        count: 4,
        maxDimensionPx: 640,
        isCancelled: () => keyframeAbortRef.current.aborted,
        onKeyframe: (frame, dur) => {
          if (dur && dur > 0) {
            setVideoDurationByMemberId((prev) => ({ ...prev, [member.id]: dur }));
          }
          if (frame.index === 0) {
            setVideoCoverByMemberId((prev) =>
              prev[member.id] ? prev : { ...prev, [member.id]: frame.fileUri },
            );
            onVideoFrameCached?.(thumbAsset.id, frame.fileUri, dur);
          }
          setKeyframesByMemberId((prev) => {
            const cur = prev[member.id]?.frames ?? [];
            const nextFrames = [...cur.filter((f) => f.index !== frame.index), frame].sort(
              (a, b) => a.index - b.index,
            );
            return {
              ...prev,
              [member.id]: {
                status: 'loading',
                frames: nextFrames,
                durationSec: dur ?? prev[member.id]?.durationSec,
              },
            };
          });
        },
      });

      if (res.durationSec && res.durationSec > 0) {
        setVideoDurationByMemberId((prev) => ({ ...prev, [member.id]: res.durationSec! }));
      }

      setKeyframesByMemberId((prev) => ({
        ...prev,
        [member.id]: {
          status: res.unsupported
            ? 'unsupported'
            : res.frames.length > 0
              ? 'done'
              : 'error',
          frames: res.frames.length > 0 ? res.frames : prev[member.id]?.frames ?? [],
          durationSec: res.durationSec ?? prev[member.id]?.durationSec,
          errorMessage: res.errorMessage,
        },
      }));
    },
    [albumPassphrase, fotoSid, nasCfg, onVideoFrameCached, videoDurationByMemberId],
  );

  const handleExtractGroupKeyframes = useCallback(
    async (group: DupGroup, force = false) => {
      const videoMembers = group.members.filter((m) => m.kind === 'video');
      if (videoMembers.length === 0 || !fotoSid || !nasCfg.host.trim()) return;
      keyframeAbortRef.current = { aborted: false };
      setKeyframeBatchBusy(true);
      try {
        for (const m of videoMembers) {
          if (keyframeAbortRef.current.aborted) break;
          const existing = keyframesByMemberId[m.id];
          if (!force && existing?.status === 'done' && existing.frames.length > 0) {
            continue;
          }
          await handleExtractMemberKeyframes(m);
        }
      } finally {
        setKeyframeBatchBusy(false);
      }
    },
    [fotoSid, handleExtractMemberKeyframes, keyframesByMemberId, nasCfg.host],
  );

  // 打开视频组对比台时，自动温和触发一次关键帧提取
  useEffect(() => {
    if (!visible || stage !== 'compare' || !compareGroup) {
      if (stage !== 'compare') autoExtractedGroupRef.current = null;
      return;
    }
    const hasVideo = compareGroup.members.some((m) => m.kind === 'video');
    if (!hasVideo) return;
    if (autoExtractedGroupRef.current === compareGroup.groupKey) return;
    autoExtractedGroupRef.current = compareGroup.groupKey;
    void handleExtractGroupKeyframes(compareGroup, false);
  }, [compareGroup, handleExtractGroupKeyframes, stage, visible]);

  const handleOpenCompare = useCallback((group: DupGroup) => {
    if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
    keyframeAbortRef.current.aborted = true;
    setCompareGroupKey(group.groupKey);
    setActivePlayMemberIds([]);
    setDualMutedPlay(false);
    setPlaySeekByMemberId({});
    setSelectedKeyframeSlot(null);
    setPreviewPlaying(false);
    setStage('compare');
  }, []);

  const handleOpenPreview = useCallback((member: DupScanMember, groupKey?: string) => {
    setPreviewMember(member);
    setPreviewGroupKey(groupKey ?? null);
    setPreviewPlaying(false);
    setPreviewSeekSec(undefined);
    setStage('preview');
  }, []);

  const handleToggleComparePlay = useCallback(
    (memberId: number, seekSec?: number) => {
      if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
      if (seekSec !== undefined) {
        setPlaySeekByMemberId((prev) => ({ ...prev, [memberId]: seekSec }));
      }
      setActivePlayMemberIds((prev) => {
        if (seekSec === undefined && prev.includes(memberId)) {
          return prev.filter((id) => id !== memberId);
        }
        if (dualMutedPlay) {
          return prev.includes(memberId) ? prev : [...prev, memberId];
        }
        return [memberId];
      });
    },
    [dualMutedPlay],
  );

  const handleToggleDualPlayAll = useCallback(
    (group: DupGroup) => {
      if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
      const videoIds = group.members.filter((m) => m.kind === 'video').map((m) => m.id);
      if (videoIds.length < 2) return;
      if (dualMutedPlay && activePlayMemberIds.length > 0) {
        setDualMutedPlay(false);
        setActivePlayMemberIds([]);
      } else {
        setDualMutedPlay(true);
        setActivePlayMemberIds(videoIds.slice(0, 3));
      }
    },
    [activePlayMemberIds.length, dualMutedPlay],
  );

  const handleCancelScan = useCallback(() => {
    abortRef.current.aborted = true;
    setScanProgressMsg('正在停止扫描…');
  }, []);

  const handleSetPairChoice = useCallback(
    (pair: FolderPairSuggestion, choice: 'clean_a' | 'clean_b' | 'skip') => {
      if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
      setPrefs((prev) => {
        const nextChoices = { ...prev.pairChoiceByKey };
        if (choice === 'skip') {
          nextChoices[pair.pairKey] = 'skip';
        } else if (choice === 'clean_a') {
          nextChoices[pair.pairKey] = {
            keepFolderId: pair.folderB.folderId,
            cleanFolderId: pair.folderA.folderId,
          };
        } else {
          nextChoices[pair.pairKey] = {
            keepFolderId: pair.folderA.folderId,
            cleanFolderId: pair.folderB.folderId,
          };
        }
        return { ...prev, pairChoiceByKey: nextChoices };
      });
    },
    [],
  );

  const handleToggleProtectFolder = useCallback((folderId: string) => {
    if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
    setPrefs((prev) => {
      const set = new Set(prev.protectedFolderIds);
      if (set.has(folderId)) set.delete(folderId);
      else set.add(folderId);
      return { ...prev, protectedFolderIds: [...set] };
    });
  }, []);

  const handleToggleManualMember = useCallback(
    (group: DupGroup, memberId: number, suggestedKeepIds: readonly number[]) => {
      if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
      setPrefs((prev) => {
        const current = prev.manualOverrides[group.groupKey] ?? null;
        const nextOverride = toggleGroupMemberCleanup(group, current, memberId, suggestedKeepIds);
        return {
          ...prev,
          manualOverrides: {
            ...prev.manualOverrides,
            [group.groupKey]: nextOverride,
          },
        };
      });
    },
    [],
  );

  const handleSkipManualGroup = useCallback((groupKey: string) => {
    if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
    setPrefs((prev) => ({
      ...prev,
      manualOverrides: {
        ...prev.manualOverrides,
        [groupKey]: { mode: 'skip', keepMemberIds: [], trashMemberIds: [] },
      },
    }));
  }, []);

  const handleRestoreSkippedGroup = useCallback((groupKey: string) => {
    if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
    setPrefs((prev) => {
      const next = { ...prev.manualOverrides };
      delete next[groupKey];
      return {
        ...prev,
        manualOverrides: next,
      };
    });
  }, []);

  const handleExecuteMarkOneStar = useCallback(async () => {
    if (!totals || totals.toMarkOneStar.length === 0 || !fotoSid || markingBusy) return;
    setMarkingBusy(true);
    setMarkProgress({ done: 0, total: totals.toMarkOneStar.length });
    try {
      const res = await markDuplicateMembersOneStar({
        cfg: nasCfg,
        sid: fotoSid,
        targets: totals.toMarkOneStar,
        onProgress: (info) => setMarkProgress(info),
        onSessionExpiredRelogin: async () => {
          const relogin = await trySilentRelogin(nasCfg, 'Foto');
          if (relogin.ok) {
            onFotoSidRefreshed?.(relogin.sid);
            return relogin.sid;
          }
          return null;
        },
      });
      if (res.refreshedSid) onFotoSidRefreshed?.(res.refreshedSid);
      setMarkDoneInfo(res);
      if (res.succeededTargets.length > 0) {
        onMarkedOneStarAssets?.(res.succeededTargets.map((t) => t.itemId));
      }
      // 同步本地扫描内存中的星级，避免重开看到旧状态
      const updatedIdSet = new Set(res.succeededTargets.map((t) => t.itemId));
      setScanResult((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          analysis: {
            ...prev.analysis,
            groups: prev.analysis.groups.map((g) => ({
              ...g,
              members: g.members.map((m) =>
                updatedIdSet.has(m.id) ? { ...m, rating: 1 } : m,
              ),
            })),
          },
        };
      });
      setStage('done');
    } catch (err) {
      setScanError(err instanceof Error ? err.message : String(err));
      setStage('main');
    } finally {
      setMarkingBusy(false);
    }
  }, [fotoSid, markingBusy, nasCfg, onFotoSidRefreshed, onMarkedOneStarAssets, totals]);

  const progressRatio =
    scanTotal && scanTotal > 0 ? Math.min(1, scanLoaded / scanTotal) : null;

  const renderThumbnail = (m: DupScanMember, styleObj: object, compact = false) => {
    const mapped = mapAssetUri(memberToThumbAsset(m, albumPassphrase));
    return (
      <DupMemberThumb
        member={m}
        styleObj={styleObj}
        mappedAsset={mapped}
        overrideUri={videoCoverByMemberId[m.id]}
        durationSec={videoDurationByMemberId[m.id] ?? m.durationSec}
        coverExtracting={Boolean(coverExtractingIds[m.id])}
        onImageFailed={enqueueVideoCoverExtraction}
        compact={compact}
      />
    );
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={() => {
        if (stage === 'preview') {
          setPreviewPlaying(false);
          setPreviewMember(null);
          setStage(compareGroupKey ? 'compare' : 'main');
        } else if (stage === 'compare') {
          keyframeAbortRef.current.aborted = true;
          setActivePlayMemberIds([]);
          setCompareGroupKey(null);
          setStage('main');
        } else if (stage === 'confirm_mark' && !markingBusy) {
          setStage('main');
        } else if (!markingBusy) {
          onClose();
        }
      }}
    >
      <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        {/* 顶栏 */}
        <View style={styles.header}>
          <Pressable
            onPress={() => {
              if (stage === 'preview') {
                setPreviewPlaying(false);
                setPreviewMember(null);
                setStage(compareGroupKey ? 'compare' : 'main');
              } else if (stage === 'compare') {
                keyframeAbortRef.current.aborted = true;
                setActivePlayMemberIds([]);
                setCompareGroupKey(null);
                setStage('main');
              } else if (stage === 'confirm_mark' && !markingBusy) {
                setStage('main');
              } else if (!markingBusy) {
                onClose();
              }
            }}
            hitSlop={8}
            style={styles.headerBackBtn}
          >
            <Ionicons
              name={stage === 'main' || stage === 'done' ? 'close' : 'chevron-back'}
              size={22}
              color={AppTheme.textPrimary}
            />
          </Pressable>
          <View style={{ flex: 1 }}>
            <Text style={styles.headerTitle} numberOfLines={1}>
              {stage === 'compare'
                ? `播放与关键帧对比${compareGroup ? ` · ${compareGroup.label}` : ''}`
                : stage === 'preview'
                  ? previewMember?.kind === 'video'
                    ? '副本视频查看'
                    : '副本大图查看'
                  : stage === 'confirm_mark'
                    ? '确认标为 1★ 淘汰'
                    : stage === 'done'
                      ? '已完成 1★ 标记'
                      : '重复照片扫描与去重建议'}
            </Text>
            <Text style={styles.headerSub} numberOfLines={1}>
              {stage === 'compare' && compareGroup
                ? `${compareGroup.members.length} 份副本 · ${compareGroup.diffSummaryTags.slice(0, 3).join(' · ') || '核对后可直接标记 1★'}`
                : scanResult && !scanning
                  ? `${scanResult.scopeLabel} · 已扫 ${scanResult.scannedItemCount} 项`
                  : currentScopeLabel}
            </Text>
          </View>
          {stage === 'preview' && previewGroupKey && analysis ? (
            <Pressable
              onPress={() => {
                const grp = analysis.groups.find((g) => g.groupKey === previewGroupKey);
                if (grp) handleOpenCompare(grp);
              }}
              hitSlop={6}
              style={styles.headerRescanBtn}
            >
              <Ionicons name="albums-outline" size={15} color={AppTheme.accentWarm} />
              <Text style={[styles.headerRescanText, { color: AppTheme.accentWarm }]}>
                整组对比
              </Text>
            </Pressable>
          ) : null}
          {stage === 'main' ? (
            <Pressable
              onPress={() => {
                if (scanning) handleCancelScan();
                else void handleStartScan();
              }}
              hitSlop={6}
              style={styles.headerRescanBtn}
            >
              <Ionicons
                name={scanning ? 'stop-circle-outline' : 'refresh'}
                size={16}
                color={scanning ? AppTheme.danger : AppTheme.accent}
              />
              <Text
                style={[
                  styles.headerRescanText,
                  scanning && { color: AppTheme.danger },
                ]}
              >
                {scanning ? '停止' : '重扫'}
              </Text>
            </Pressable>
          ) : null}
        </View>

        {/* Stage: 大图/视频预览（视频支持直接播放与关键帧快捷跳转） */}
        {stage === 'preview' && previewMember ? (() => {
          const previewAsset = memberToThumbAsset(previewMember, albumPassphrase);
          const mappedPreview = mapAssetUri(previewAsset);
          const thumbUri = videoCoverByMemberId[previewMember.id] || mappedPreview.thumbUri || '';
          const xlUri = videoCoverByMemberId[previewMember.id] || mappedPreview.previewUri || mappedPreview.uri;
          const isXlCached = Boolean((videoCoverByMemberId[previewMember.id] || mappedPreview.previewUri)?.startsWith('file://'));
          const isVideo = previewMember.kind === 'video';
          const effectiveDuration = videoDurationByMemberId[previewMember.id] ?? previewMember.durationSec;
          const kfState = keyframesByMemberId[previewMember.id];
          return (
            <ScrollView contentContainerStyle={styles.previewWrap}>
              <View style={styles.previewImgBox}>
                {isVideo && previewPlaying ? (
                  <DeckVideoPlayer
                    asset={{ ...previewAsset, durationSec: effectiveDuration }}
                    active
                    nasCfg={nasCfg}
                    fotoSid={fotoSid}
                    nasSpace={previewMember.space}
                    passphrase={previewMember.passphrase ?? albumPassphrase}
                    autoPlay
                    initialSeekSec={previewSeekSec}
                    extractMissingCover
                    nativeControls
                    renderControls
                    onVideoFrameCached={onVideoFrameCached}
                    onClose={() => setPreviewPlaying(false)}
                  />
                ) : (
                  <>
                    {isVideo ? (
                      <DupMemberThumb
                        member={previewMember}
                        styleObj={styles.previewImg}
                        mappedAsset={mappedPreview}
                        overrideUri={videoCoverByMemberId[previewMember.id]}
                        durationSec={effectiveDuration}
                        coverExtracting={Boolean(coverExtractingIds[previewMember.id])}
                        onImageFailed={enqueueVideoCoverExtraction}
                        contentFit="contain"
                      />
                    ) : (
                      <Image
                        source={{ uri: xlUri }}
                        placeholder={thumbUri ? { uri: thumbUri } : undefined}
                        placeholderContentFit="contain"
                        style={styles.previewImg}
                        contentFit="contain"
                        transition={160}
                        cachePolicy={resolveImageViewCachePolicy(xlUri)}
                      />
                    )}
                    <View style={styles.previewQualityBadge}>
                      {!isVideo && !isXlCached && nasCfg.scheme === 'https' ? (
                        <ActivityIndicator size="small" color={AppTheme.accentWarm} />
                      ) : (
                        <Ionicons
                          name={isVideo ? 'videocam-outline' : isXlCached ? 'checkmark-circle' : 'image-outline'}
                          size={13}
                          color={isVideo ? AppTheme.accentWarm : isXlCached ? AppTheme.success : AppTheme.accentWarm}
                        />
                      )}
                      <Text style={styles.previewQualityText}>
                        {isVideo
                          ? effectiveDuration && effectiveDuration > 0
                            ? `视频封面 · ${formatShortVideoDuration(effectiveDuration)}`
                            : '视频封面'
                          : isXlCached
                            ? '高清预览 (XL)'
                            : nasCfg.scheme === 'https'
                              ? '正在加载高清预览 (XL)…'
                              : '预览 (XL)'}
                      </Text>
                    </View>
                    {isVideo ? (
                      <Pressable
                        onPress={() => {
                          setPreviewSeekSec(undefined);
                          setPreviewPlaying(true);
                        }}
                        style={styles.previewPlayCenterBtn}
                      >
                        <Ionicons name="play" size={28} color="#090D14" style={{ marginLeft: 3 }} />
                        <Text style={styles.previewPlayCenterText}>播放视频</Text>
                      </Pressable>
                    ) : null}
                  </>
                )}
              </View>

              {isVideo ? (
                <View style={styles.previewKeyframeCard}>
                  <View style={styles.previewKfHeader}>
                    <Text style={styles.previewKfTitle}>关键帧快捷对比（点任意帧跳到该秒播放）</Text>
                    <Pressable
                      onPress={() => void handleExtractMemberKeyframes(previewMember)}
                      disabled={kfState?.status === 'loading'}
                      style={styles.compareActionChip}
                    >
                      {kfState?.status === 'loading' ? (
                        <ActivityIndicator size="small" color={AppTheme.accentWarm} />
                      ) : (
                        <Ionicons name="film-outline" size={13} color={AppTheme.accentWarm} />
                      )}
                      <Text style={styles.compareActionChipText}>
                        {kfState?.status === 'loading'
                          ? '截帧中…'
                          : kfState?.frames.length
                            ? '重截'
                            : '截取关键帧'}
                      </Text>
                    </Pressable>
                  </View>
                  {kfState?.frames.length ? (
                    <View style={styles.kfStripRow}>
                      {kfState.frames.map((frame) => (
                        <Pressable
                          key={frame.index}
                          onPress={() => {
                            setPreviewSeekSec(frame.timeSec);
                            setPreviewPlaying(true);
                          }}
                          style={styles.kfTile}
                        >
                          <Image
                            source={{ uri: frame.fileUri }}
                            style={styles.kfTileImg}
                            contentFit="cover"
                            cachePolicy={resolveImageViewCachePolicy(frame.fileUri)}
                          />
                          <View style={styles.kfTileLabelBar}>
                            <Text style={styles.kfTileLabel}>{frame.label}</Text>
                          </View>
                        </Pressable>
                      ))}
                    </View>
                  ) : kfState?.errorMessage ? (
                    <Text style={styles.kfHintText}>{kfState.errorMessage}</Text>
                  ) : (
                    <Text style={styles.kfHintText}>点击「截取关键帧」可快速抽取首段 / 1/3 / 2/3 / 尾段画面</Text>
                  )}
                </View>
              ) : null}

              <View style={styles.previewMetaCard}>
                <Text style={styles.previewFilename}>{previewMember.filename}</Text>
                <Text style={styles.previewPath}>{previewMember.folderPath}</Text>
                <Text style={styles.previewMetaLine}>
                  {`#${previewMember.id} · ${previewMember.width}×${previewMember.height}${effectiveDuration ? ` · ${formatShortVideoDuration(effectiveDuration)}` : ''} · ${formatBytes(previewMember.filesize)} · ${formatNasStarLabel(previewMember.rating)}`}
                </Text>
                <Text style={styles.previewMetaLine}>
                  {`拍摄 ${formatAssetDateTime(previewMember.time * 1000)} · 写入 ${formatMtimeShort(previewMember.mtimeSec)}`}
                </Text>
              </View>
            </ScrollView>
          );
        })() : null}

        {/* Stage: 整组播放与关键帧并排对比台 */}
        {stage === 'compare' && compareGroup ? (() => {
          const videoMembers = compareGroup.members.filter((m) => m.kind === 'video');
          const hasVideos = videoMembers.length > 0;
          const canDualPlay = videoMembers.length >= 2;
          const keepSet = new Set(compareManualItem?.effectiveKeepIds ?? []);
          const trashSet = new Set(compareManualItem?.effectiveTrashIds ?? []);
          const hasGroupTrash = trashSet.size > 0;
          const currentKeepIds =
            compareManualItem?.effectiveKeepIds ?? compareGroup.members.map((mm) => mm.id);

          return (
            <ScrollView contentContainerStyle={[styles.compareScroll, { paddingBottom: Math.max(24, insets.bottom + 12) }]}>
              <View style={styles.compareToolbar}>
                <View style={styles.diffTagsRow}>
                  {compareGroup.diffSummaryTags.map((tag) => (
                    <InfoBadge
                      key={tag}
                      label={tag}
                      tone={
                        tag.includes('星级不一致')
                          ? 'danger'
                          : tag.includes('大小差') || tag.includes('分辨率') || tag.includes('时长差')
                            ? 'warm'
                            : 'neutral'
                      }
                    />
                  ))}
                </View>

                <View style={styles.compareToolbarActions}>
                  <Pressable
                    onPress={() => {
                      handleSkipManualGroup(compareGroup.groupKey);
                      keyframeAbortRef.current.aborted = true;
                      setActivePlayMemberIds([]);
                      setCompareGroupKey(null);
                      setStage('main');
                    }}
                    style={styles.compareKeepAllBtn}
                  >
                    <Ionicons name="checkmark-done-outline" size={14} color={AppTheme.success} />
                    <Text style={styles.compareKeepAllBtnText}>都保留</Text>
                  </Pressable>

                  {hasVideos ? (
                    <>
                    <Pressable
                      onPress={() => {
                        if (keyframeBatchBusy) {
                          keyframeAbortRef.current.aborted = true;
                        } else {
                          void handleExtractGroupKeyframes(compareGroup, true);
                        }
                      }}
                      style={[
                        styles.compareToolbarBtn,
                        keyframeBatchBusy && styles.compareToolbarBtnDanger,
                      ]}
                    >
                      {keyframeBatchBusy ? (
                        <ActivityIndicator size="small" color={AppTheme.danger} />
                      ) : (
                        <Ionicons name="film-outline" size={14} color={AppTheme.accentWarm} />
                      )}
                      <Text
                        style={[
                          styles.compareToolbarBtnText,
                          keyframeBatchBusy && { color: AppTheme.danger },
                        ]}
                      >
                        {keyframeBatchBusy ? '停止截帧' : '重截关键帧'}
                      </Text>
                    </Pressable>

                    {canDualPlay ? (
                      <Pressable
                        onPress={() => handleToggleDualPlayAll(compareGroup)}
                        style={[
                          styles.compareToolbarBtn,
                          dualMutedPlay && activePlayMemberIds.length > 0 && styles.compareToolbarBtnActive,
                        ]}
                      >
                        <Ionicons
                          name={dualMutedPlay && activePlayMemberIds.length > 0 ? 'stop-circle-outline' : 'play-circle-outline'}
                          size={14}
                          color={dualMutedPlay && activePlayMemberIds.length > 0 ? '#090D14' : AppTheme.accent}
                        />
                        <Text
                          style={[
                            styles.compareToolbarBtnText,
                            dualMutedPlay && activePlayMemberIds.length > 0 && { color: '#090D14' },
                          ]}
                        >
                          {dualMutedPlay && activePlayMemberIds.length > 0 ? '停止同播' : '同时静音播放'}
                        </Text>
                      </Pressable>
                    ) : null}

                    {selectedKeyframeSlot !== null ? (
                      <Pressable
                        onPress={() => setSelectedKeyframeSlot(null)}
                        style={styles.compareToolbarBtn}
                      >
                        <Ionicons name="close-circle-outline" size={14} color={AppTheme.textSecondary} />
                        <Text style={styles.compareToolbarBtnText}>回到封面</Text>
                      </Pressable>
                    ) : null}
                    </>
                  ) : null}
                </View>
              </View>

              {hasVideos ? (
                <Text style={styles.compareTipText}>
                  提示：点任意关键帧会在所有副本间同步高亮同一阶段画面，方便对比清晰度、画幅与内容；也可直接点「播放」或「同时静音播放」。
                </Text>
              ) : null}

              <View style={[styles.compareGrid, isWideCompare && styles.compareGridWide]}>
                {compareGroup.members.map((m) => {
                  const isVideo = m.kind === 'video';
                  const isPlaying = activePlayMemberIds.includes(m.id);
                  const isTrash = trashSet.has(m.id);
                  const isOnlyKeeper = keepSet.has(m.id) && keepSet.size <= 1;
                  const isNasAlreadyOne = !isTrash && m.rating === 1;
                  const mappedAsset = mapAssetUri(memberToThumbAsset(m, albumPassphrase));
                  const effectiveDuration = videoDurationByMemberId[m.id] ?? m.durationSec;
                  const kfState = keyframesByMemberId[m.id];
                  const selectedFrame =
                    selectedKeyframeSlot !== null
                      ? kfState?.frames.find((f) => f.index === selectedKeyframeSlot) ??
                        kfState?.frames[kfState.frames.length - 1]
                      : undefined;
                  const shownOverrideUri = selectedFrame?.fileUri || videoCoverByMemberId[m.id];

                  return (
                    <View
                      key={m.id}
                      style={[
                        styles.compareCard,
                        isWideCompare && styles.compareCardWide,
                        isTrash
                          ? styles.memberCardTrash
                          : isNasAlreadyOne
                            ? styles.memberCardOneStar
                            : hasGroupTrash
                              ? styles.memberCardKeep
                              : null,
                      ]}
                    >
                      <View style={styles.compareMediaStage}>
                        {isVideo && isPlaying ? (
                          <DeckVideoPlayer
                            asset={{ ...mappedAsset, durationSec: effectiveDuration }}
                            active
                            nasCfg={nasCfg}
                            fotoSid={fotoSid}
                            nasSpace={m.space}
                            passphrase={m.passphrase ?? albumPassphrase}
                            autoPlay
                            initialMuted={dualMutedPlay}
                            initialSeekSec={playSeekByMemberId[m.id]}
                            extractMissingCover
                            nativeControls
                            renderControls={false}
                            onVideoFrameCached={onVideoFrameCached}
                            onClose={() =>
                              setActivePlayMemberIds((prev) => prev.filter((id) => id !== m.id))
                            }
                          />
                        ) : (
                          <>
                            <DupMemberThumb
                              member={m}
                              styleObj={styles.compareMediaFill}
                              mappedAsset={mappedAsset}
                              overrideUri={shownOverrideUri}
                              durationSec={effectiveDuration}
                              coverExtracting={Boolean(coverExtractingIds[m.id])}
                              onImageFailed={enqueueVideoCoverExtraction}
                              contentFit="contain"
                            />
                            {selectedFrame ? (
                              <View style={styles.compareFramePill}>
                                <Text style={styles.compareFramePillText}>
                                  {`关键帧 #${selectedFrame.index + 1} · ${selectedFrame.label}`}
                                </Text>
                              </View>
                            ) : null}
                          </>
                        )}

                        {isVideo ? (
                          <View style={styles.compareMediaControlsRow}>
                            <Pressable
                              onPress={() =>
                                handleToggleComparePlay(
                                  m.id,
                                  !isPlaying && selectedFrame ? selectedFrame.timeSec : undefined,
                                )
                              }
                              style={[
                                styles.comparePlayBtn,
                                isPlaying && styles.comparePlayBtnActive,
                              ]}
                            >
                              <Ionicons
                                name={isPlaying ? 'stop' : 'play'}
                                size={12}
                                color={isPlaying ? '#FFFFFF' : '#090D14'}
                              />
                              <Text
                                style={[
                                  styles.comparePlayBtnText,
                                  isPlaying && { color: '#FFFFFF' },
                                ]}
                              >
                                {isPlaying
                                  ? '停止播放'
                                  : selectedFrame
                                    ? `从 ${selectedFrame.label} 播`
                                    : '播放视频'}
                              </Text>
                            </Pressable>
                            <Pressable
                              onPress={() => handleOpenPreview(m, compareGroup.groupKey)}
                              style={styles.compareExpandBtn}
                            >
                              <Ionicons name="expand-outline" size={13} color={AppTheme.textPrimary} />
                            </Pressable>
                          </View>
                        ) : null}
                      </View>

                      {isVideo ? (
                        <View style={styles.compareKfSection}>
                          <View style={styles.compareKfHeaderRow}>
                            <Text style={styles.compareKfLabel}>
                              {kfState?.status === 'loading'
                                ? `正在抽取关键帧 (${kfState.frames.length}/4)…`
                                : kfState?.frames.length
                                  ? `关键帧 (${kfState.frames.length})`
                                  : kfState?.status === 'unsupported'
                                    ? '当前平台暂不支持截帧'
                                    : kfState?.status === 'error'
                                      ? '截帧失败'
                                      : '待截取关键帧'}
                            </Text>
                            {kfState?.status === 'error' ? (
                              <Pressable
                                onPress={() => void handleExtractMemberKeyframes(m)}
                                hitSlop={6}
                              >
                                <Text style={styles.compareRetryText}>重试</Text>
                              </Pressable>
                            ) : null}
                          </View>
                          {kfState?.frames.length ? (
                            <View style={styles.kfStripRow}>
                              {kfState.frames.map((frame) => {
                                const isSlotActive = selectedKeyframeSlot === frame.index;
                                return (
                                  <Pressable
                                    key={frame.index}
                                    onPress={() =>
                                      setSelectedKeyframeSlot((prev) =>
                                        prev === frame.index ? null : frame.index,
                                      )
                                    }
                                    style={[
                                      styles.kfTile,
                                      isSlotActive && styles.kfTileActive,
                                    ]}
                                  >
                                    <Image
                                      source={{ uri: frame.fileUri }}
                                      style={styles.kfTileImg}
                                      contentFit="cover"
                                      cachePolicy={resolveImageViewCachePolicy(frame.fileUri)}
                                    />
                                    <View
                                      style={[
                                        styles.kfTileLabelBar,
                                        isSlotActive && styles.kfTileLabelBarActive,
                                      ]}
                                    >
                                      <Text
                                        style={[
                                          styles.kfTileLabel,
                                          isSlotActive && { color: '#090D14' },
                                        ]}
                                      >
                                        {frame.label}
                                      </Text>
                                    </View>
                                  </Pressable>
                                );
                              })}
                            </View>
                          ) : kfState?.status === 'loading' ? (
                            <View style={styles.kfLoadingBox}>
                              <ActivityIndicator size="small" color={AppTheme.accentWarm} />
                              <Text style={styles.kfHintText}>正在通过 Range 代理读取关键帧…</Text>
                            </View>
                          ) : (
                            <Text style={styles.kfHintText}>
                              {kfState?.errorMessage || '暂无关键帧'}
                            </Text>
                          )}
                        </View>
                      ) : null}

                      <View style={styles.compareMetaBlock}>
                        <Text style={styles.memberFilename} numberOfLines={1}>
                          {m.filename}
                        </Text>
                        <Text style={styles.memberPath} numberOfLines={2}>
                          {m.folderPath}
                        </Text>
                        <Text style={styles.compareMetaStrong}>
                          {`${formatBytes(m.filesize)}${effectiveDuration ? ` · ${formatShortVideoDuration(effectiveDuration)}` : ''} · ${m.width}×${m.height}`}
                        </Text>
                        <Text style={styles.memberMeta}>
                          {`#${m.id} · ${formatNasStarLabel(m.rating)} · 写入 ${formatMtimeShort(m.mtimeSec)}`}
                        </Text>
                      </View>

                      <Pressable
                        onPress={() =>
                          handleToggleManualMember(compareGroup, m.id, currentKeepIds)
                        }
                        disabled={isOnlyKeeper}
                        style={[
                          styles.memberToggleBtn,
                          isTrash
                            ? styles.memberToggleBtnTrash
                            : isNasAlreadyOne
                              ? styles.memberToggleBtnOneStar
                              : isOnlyKeeper
                                ? styles.memberToggleBtnKeep
                                : styles.memberToggleBtnMarkAction,
                          isOnlyKeeper && { opacity: 0.72 },
                        ]}
                      >
                        <Ionicons
                          name={
                            isTrash
                              ? 'arrow-undo-outline'
                              : isNasAlreadyOne
                                ? 'trash-outline'
                                : isOnlyKeeper
                                  ? 'checkmark-circle'
                                  : 'flag-outline'
                          }
                          size={13}
                          color={
                            isTrash
                              ? '#FFFFFF'
                              : isNasAlreadyOne
                                ? AppTheme.accentWarm
                                : isOnlyKeeper
                                  ? AppTheme.success
                                  : AppTheme.danger
                          }
                        />
                        <Text
                          style={[
                            styles.memberToggleText,
                            isTrash && { color: '#FFFFFF' },
                            isNasAlreadyOne && { color: AppTheme.accentWarm },
                            !isTrash && !isNasAlreadyOne && !isOnlyKeeper && { color: AppTheme.danger },
                          ]}
                          numberOfLines={1}
                        >
                          {isTrash
                            ? '已标淘汰 · 点此恢复'
                            : isOnlyKeeper
                              ? '✓ 保留（至少留1份）'
                              : isNasAlreadyOne
                                ? '已是1★ · 纳入清理'
                                : hasGroupTrash
                                  ? '也标 1★ 淘汰'
                                  : '标 1★ 淘汰这张'}
                        </Text>
                      </Pressable>
                    </View>
                  );
                })}
              </View>
            </ScrollView>
          );
        })() : null}

        {/* Stage: 确认标记 1★ */}
        {stage === 'confirm_mark' && totals ? (
          <ScrollView contentContainerStyle={styles.centeredStage}>
            <NoticeBanner
              tone="warm"
              icon="shield-checkmark-outline"
              title="安全两阶段清理：本次仅标 1★，不删除原文件"
              message="所有选中的多余副本将先写入 1★ 淘汰星标；完成后你可以立即进入阶段二二次确认删除，或随时在群晖里撤销。"
            />
            <View style={styles.confirmCard}>
              <View style={styles.confirmRow}>
                <Text style={styles.confirmLabel}>按目录偏好命中</Text>
                <Text style={styles.confirmVal}>
                  {`${totals.autoGroupCount} 组 / ${totals.autoTrashCount} 份（${formatCompactSize(totals.autoTrashBytes)}）`}
                </Text>
              </View>
              <View style={styles.confirmRow}>
                <Text style={styles.confirmLabel}>人工核对已选</Text>
                <Text style={styles.confirmVal}>
                  {`${totals.manualSelectedGroupCount} 组 / ${totals.manualSelectedTrashCount} 份（${formatCompactSize(totals.manualSelectedTrashBytes)}）`}
                </Text>
              </View>
              <View style={styles.divider} />
              <View style={styles.confirmRow}>
                <Text style={styles.confirmLabelStrong}>合计标 1★ 清理</Text>
                <Text style={[styles.confirmVal, { color: AppTheme.danger, fontSize: 16 }]}>
                  {`${totals.totalTrashCount} 份 · ${formatCompactSize(totals.totalTrashBytes)}`}
                </Text>
              </View>
              {totals.alreadyOneStarCount > 0 ? (
                <Text style={styles.confirmHint}>
                  {`其中 ${totals.alreadyOneStarCount} 份已经是 1★，将跳过重复写入。`}
                </Text>
              ) : null}
              {totals.unresolvedManualCount > 0 ? (
                <Text style={styles.confirmHint}>
                  {`另有 ${totals.unresolvedManualCount} 组差异/未指定组暂未选中，本次不会处理。`}
                </Text>
              ) : null}
            </View>

            {markingBusy ? (
              <View style={styles.progressBox}>
                <ActivityIndicator size="small" color={AppTheme.accent} />
                <Text style={styles.progressText}>
                  {`正在标记 1★：${markProgress.done} / ${markProgress.total}…`}
                </Text>
              </View>
            ) : null}

            <ActionButton
              label={markingBusy ? '正在标记 1★…' : `确认标为 1★ 淘汰（${totals.totalTrashCount} 份）`}
              variant="destructive"
              icon="flag-outline"
              loading={markingBusy}
              disabled={markingBusy}
              fullWidth
              onPress={() => void handleExecuteMarkOneStar()}
            />
            <ActionButton
              label="返回继续调整"
              variant="ghost"
              disabled={markingBusy}
              fullWidth
              onPress={() => setStage('main')}
            />
          </ScrollView>
        ) : null}

        {/* Stage: 标记完成 */}
        {stage === 'done' && markDoneInfo ? (
          <ScrollView contentContainerStyle={styles.centeredStage}>
            <NoticeBanner
              tone={markDoneInfo.failedTargets.length > 0 ? 'warm' : 'success'}
              icon={markDoneInfo.failedTargets.length > 0 ? 'warning-outline' : 'checkmark-circle-outline'}
              title={`已标记 ${markDoneInfo.succeededTargets.length} 份重复副本为 1★ 淘汰`}
              message={
                markDoneInfo.failedTargets.length > 0
                  ? `另有 ${markDoneInfo.failedTargets.length} 份写入失败，请稍后重试或返回查看。`
                  : '原文件尚未删除。你可以立即前往阶段二勾选回收站确认后彻底释放空间，或留待稍后在「全局 1★ 清理中心」统一处理。'
              }
            />
            {markDoneInfo.succeededTargets.length > 0 ? (
              <ActionButton
                label={`前往阶段二删除这 ${markDoneInfo.succeededTargets.length} 份 1★ 副本`}
                icon="trash-bin-outline"
                variant="destructive"
                fullWidth
                onPress={() => {
                  const assets = buildNasCleanupAssetsFromMembers(markDoneInfo.succeededTargets);
                  onClose();
                  onProceedToStageTwoCleanup(assets);
                }}
              />
            ) : null}
            {onOpenGlobalOneStarCenter ? (
              <ActionButton
                label="打开全局 1★ 清理中心"
                icon="layers-outline"
                variant="outline"
                fullWidth
                onPress={() => {
                  onClose();
                  onOpenGlobalOneStarCenter();
                }}
              />
            ) : null}
            <ActionButton
              label="返回继续处理其余差异项"
              variant="ghost"
              fullWidth
              onPress={() => setStage('main')}
            />
          </ScrollView>
        ) : null}

        {/* Stage: 主扫描与去重建议/人工核对 */}
        {stage === 'main' ? (
          <>
            <ScrollView
              contentContainerStyle={[
                styles.scrollBody,
                { paddingBottom: 110 + insets.bottom },
              ]}
            >
              {/* 范围切换条 */}
              <SegmentedControl
                size="sm"
                tone="accent"
                value={scopeChoice}
                onChange={(next) => {
                  if (scanning) return;
                  setScopeChoice(next);
                  const target: DuplicateScanScope =
                    next === 'personal_all' ? { kind: 'all', space: 'personal' } : defaultScope;
                  void handleStartScan(target);
                }}
                options={[
                  {
                    value: 'current',
                    label:
                      defaultScope.kind === 'album'
                        ? `当前相册 (${defaultScope.albumName})`
                        : defaultScope.kind === 'folder'
                          ? '当前目录'
                          : '当前空间',
                    icon: 'albums-outline',
                  },
                  {
                    value: 'personal_all',
                    label: '个人全库',
                    icon: 'cloud-outline',
                  },
                ]}
              />

              {scanning ? (
                <View style={styles.scanningCard}>
                  <View style={styles.scanningRow}>
                    <ActivityIndicator size="small" color={AppTheme.accent} />
                    <Text style={styles.scanningText}>{scanProgressMsg || '正在扫描…'}</Text>
                  </View>
                  {progressRatio !== null ? (
                    <View style={styles.progressTrack}>
                      <View
                        style={[styles.progressFill, { width: `${Math.round(progressRatio * 100)}%` }]}
                      />
                    </View>
                  ) : null}
                </View>
              ) : null}

              {scanError ? (
                <NoticeBanner tone="danger" icon="alert-circle-outline" message={scanError} />
              ) : null}

              {analysis ? (
                <>
                  <View style={styles.statsGrid}>
                    <TelemetryTile
                      label="精确重复"
                      value={`${analysis.totalExactGroups + analysis.totalRenamedExactGroups} 组`}
                      tone={analysis.totalExactGroups > 0 ? 'warm' : 'success'}
                      style={styles.statTile}
                    />
                    <TelemetryTile
                      label="预计释放"
                      value={formatCompactSize(analysis.totalExactWastedBytes) || '0 B'}
                      tone="accent"
                      style={styles.statTile}
                    />
                    <TelemetryTile
                      label="目录组合"
                      value={`${analysis.folderPairSuggestions.length} 对`}
                      tone="neutral"
                      style={styles.statTile}
                    />
                    <TelemetryTile
                      label="待人工核对"
                      value={`${totals?.unresolvedManualCount ?? 0} 组`}
                      tone={(totals?.unresolvedManualCount ?? 0) > 0 ? 'warm' : 'success'}
                      style={styles.statTile}
                    />
                  </View>

                  {scanResult?.truncated || scanResult?.cancelled ? (
                    <NoticeBanner
                      tone="warm"
                      icon="information-circle-outline"
                      message={
                        scanResult.cancelled
                          ? `扫描已提前停止，以下建议基于已读入的 ${scanResult.scannedItemCount} 项。`
                          : `已达到单次扫描上限（${scanResult.scannedItemCount} 项），建议先清理本批重复后再复扫。`
                      }
                    />
                  ) : null}

                  <SegmentedControl
                    size="sm"
                    tone="warm"
                    value={activeTab}
                    onChange={(next) => setActiveTab(next)}
                    options={[
                      {
                        value: 'pairs',
                        label: '去重建议',
                        count: analysis.folderPairSuggestions.length,
                        icon: 'git-compare-outline',
                      },
                      {
                        value: 'manual',
                        label: '待人工核对',
                        count: plan?.needsManual.length ?? 0,
                        icon: 'eye-outline',
                      },
                    ]}
                  />

                  {/* Tab 1: 目录差异与去重建议 */}
                  {activeTab === 'pairs' ? (
                    <View style={styles.listStack}>
                      {actionNotice ? (
                        <NoticeBanner tone={actionNotice.tone} message={actionNotice.message} />
                      ) : null}
                      {analysis.folderPairSuggestions.length > 0 ? (() => {
                        const applicableExactCount = analysis.folderPairSuggestions.filter(
                          (s) =>
                            s.exactGroupCount > 0 &&
                            Boolean(s.suggestedCleanFolderId && s.suggestedKeepFolderId),
                        ).length;
                        const hasIpadExact = analysis.folderPairSuggestions.some(
                          (s) =>
                            s.exactGroupCount > 0 &&
                            ((s.folderA.role === 'mobile_ipad' && s.folderB.role !== 'mobile_ipad') ||
                              (s.folderB.role === 'mobile_ipad' && s.folderA.role !== 'mobile_ipad')),
                        );
                        return (
                          <>
                            {applicableExactCount === 0 ? (
                              <NoticeBanner
                                tone="warm"
                                icon="eye-outline"
                                message={`当前没有可自动处理的精确重复组，以下 ${analysis.folderPairSuggestions.length} 对目录均仅含大小或分辨率差异项，请前往「待人工核对」确认后再标 1★。`}
                                actionLabel={`查看 ${plan?.needsManual.length ?? 0} 组`}
                                onPress={() => setActiveTab('manual')}
                              />
                            ) : null}
                            <ScrollView
                              horizontal
                              showsHorizontalScrollIndicator={false}
                              contentContainerStyle={styles.quickChipsRow}
                            >
                              <Pressable
                                accessibilityState={{ disabled: applicableExactCount === 0 }}
                                onPress={() => {
                                  if (applicableExactCount === 0) {
                                    if (Platform.OS !== 'web') {
                                      void Haptics.notificationAsync(
                                        Haptics.NotificationFeedbackType.Warning,
                                      ).catch(() => {});
                                    }
                                    setActionNotice({
                                      tone: 'warm',
                                      message:
                                        '当前无精确重复组可自动应用，请点击上方卡片或切换至「待人工核对」逐组确认。',
                                    });
                                    return;
                                  }
                                  if (Platform.OS !== 'web') {
                                    void Haptics.selectionAsync().catch(() => {});
                                  }
                                  const nextPrefs = applyAllPairSuggestions(
                                    prefs,
                                    analysis.folderPairSuggestions,
                                  );
                                  setPrefs(nextPrefs);
                                  const appliedCount = Object.values(nextPrefs.pairChoiceByKey).filter(
                                    (c) => c && c !== 'skip',
                                  ).length;
                                  setActionNotice(
                                    appliedCount > 0
                                      ? {
                                          tone: 'success',
                                          message: `已应用建议（当前 ${appliedCount} 对目录已设定清理方向）`,
                                        }
                                      : {
                                          tone: 'warm',
                                          message: '目标清理目录均已被保护锁定，未自动应用。',
                                        },
                                  );
                                }}
                                style={[
                                  styles.quickChipPrimary,
                                  applicableExactCount === 0 && { opacity: 0.42 },
                                ]}
                              >
                                <Ionicons name="sparkles" size={13} color="#090D14" />
                                <Text style={styles.quickChipPrimaryText}>
                                  {applicableExactCount > 0
                                    ? `全部采用建议 (${applicableExactCount})`
                                    : '全部采用建议'}
                                </Text>
                              </Pressable>
                              <Pressable
                                accessibilityState={{ disabled: !hasIpadExact }}
                                onPress={() => {
                                  if (!hasIpadExact) {
                                    if (Platform.OS !== 'web') {
                                      void Haptics.notificationAsync(
                                        Haptics.NotificationFeedbackType.Warning,
                                      ).catch(() => {});
                                    }
                                    setActionNotice({
                                      tone: 'warm',
                                      message: '当前无 iPad 备份相关的精确重复组可自动标记。',
                                    });
                                    return;
                                  }
                                  if (Platform.OS !== 'web') {
                                    void Haptics.selectionAsync().catch(() => {});
                                  }
                                  setPrefs((prev) =>
                                    applyPreferredRoleCleanup(
                                      prev,
                                      analysis.folderPairSuggestions,
                                      'mobile_ipad',
                                    ),
                                  );
                                  setActionNotice({
                                    tone: 'success',
                                    message: '已为包含 iPad 备份的精确重复组设置优先清理方向。',
                                  });
                                }}
                                style={[styles.quickChip, !hasIpadExact && { opacity: 0.42 }]}
                              >
                                <Text style={styles.quickChipText}>优先清理 iPad 备份</Text>
                              </Pressable>
                              <Pressable
                                onPress={() => {
                                  if (Platform.OS !== 'web') {
                                    void Haptics.selectionAsync().catch(() => {});
                                  }
                                  setPrefs((prev) =>
                                    applyKeepRoleProtection(
                                      prev,
                                      analysis.folderPairSuggestions,
                                      'camera',
                                    ),
                                  );
                                  setActionNotice({
                                    tone: 'accent',
                                    message: '已锁定 /相机 主目录为保护保留状态。',
                                  });
                                }}
                                style={styles.quickChip}
                              >
                                <Ionicons name="shield-outline" size={13} color={AppTheme.success} />
                                <Text style={styles.quickChipText}>保护 /相机 主目录</Text>
                              </Pressable>
                              <Pressable
                                onPress={() => {
                                  setPrefs(buildEmptyDuplicatePreferences());
                                  setActionNotice(null);
                                }}
                                style={styles.quickChip}
                              >
                                <Text style={styles.quickChipText}>清空偏好</Text>
                              </Pressable>
                            </ScrollView>
                          </>
                        );
                      })() : (
                        <NoticeBanner
                          tone="success"
                          icon="checkmark-circle-outline"
                          message="未发现跨目录重复组合，你可以切换到「待人工核对」查看同目录或有差异的副本。"
                        />
                      )}

                      {analysis.folderPairSuggestions.map((pair) => {
                        const choice = prefs.pairChoiceByKey[pair.pairKey];
                        const isCleanA =
                          typeof choice === 'object' &&
                          choice?.cleanFolderId === pair.folderA.folderId;
                        const isCleanB =
                          typeof choice === 'object' &&
                          choice?.cleanFolderId === pair.folderB.folderId;
                        const isSkip = choice === 'skip';
                        const aProtected = prefs.protectedFolderIds.includes(pair.folderA.folderId);
                        const bProtected = prefs.protectedFolderIds.includes(pair.folderB.folderId);
                        const expanded = Boolean(expandedPairs[pair.pairKey]);

                        return (
                          <View key={pair.pairKey} style={styles.pairCard}>
                            <View style={styles.pairHeaderRow}>
                              <InfoBadge
                                label={
                                  pair.exactGroupCount > 0
                                    ? `精确重复 ${pair.exactGroupCount} 组`
                                    : `差异 ${pair.diffGroupCount} 组`
                                }
                                tone={pair.exactGroupCount > 0 ? 'warm' : 'accent'}
                              />
                              {pair.exactWastedBytes > 0 ? (
                                <InfoBadge
                                  label={`释放 ${formatCompactSize(pair.exactWastedBytes)}`}
                                  tone="accent"
                                />
                              ) : null}
                              {pair.ratingConflictCount > 0 ? (
                                <InfoBadge
                                  label={`星级冲突 ${pair.ratingConflictCount} 组`}
                                  tone="danger"
                                />
                              ) : null}
                              {pair.mtimeDeltaDays !== null && Math.abs(pair.mtimeDeltaDays) >= 1 ? (
                                <InfoBadge
                                  label={`写入差 ${Math.round(Math.abs(pair.mtimeDeltaDays))} 天`}
                                  tone="neutral"
                                />
                              ) : null}
                            </View>

                            {/* 两侧目录对比 */}
                            <View style={styles.folderCompareBox}>
                              <View
                                style={[
                                  styles.folderRow,
                                  isCleanA && styles.folderRowClean,
                                  isCleanB && styles.folderRowKeep,
                                ]}
                              >
                                <View style={styles.folderTagCol}>
                                  <InfoBadge
                                    label={`A · ${pair.folderA.roleLabel}`}
                                    tone={aProtected ? 'success' : isCleanA ? 'danger' : 'neutral'}
                                  />
                                  <Pressable
                                    onPress={() => handleToggleProtectFolder(pair.folderA.folderId)}
                                    hitSlop={6}
                                    style={styles.lockBtn}
                                  >
                                    <Ionicons
                                      name={aProtected ? 'lock-closed' : 'lock-open-outline'}
                                      size={14}
                                      color={aProtected ? AppTheme.success : AppTheme.textSecondary}
                                    />
                                  </Pressable>
                                </View>
                                <Text style={styles.folderPathText} selectable>
                                  {pair.folderA.folderPath}
                                </Text>
                                <Text style={styles.folderSubMeta}>
                                  {`本次扫描 ${pair.folderA.totalItemsInScan} 项 · 中位写入 ${formatMtimeShort(pair.folderA.medianMtimeSec)}`}
                                </Text>
                              </View>

                              <View
                                style={[
                                  styles.folderRow,
                                  isCleanB && styles.folderRowClean,
                                  isCleanA && styles.folderRowKeep,
                                ]}
                              >
                                <View style={styles.folderTagCol}>
                                  <InfoBadge
                                    label={`B · ${pair.folderB.roleLabel}`}
                                    tone={bProtected ? 'success' : isCleanB ? 'danger' : 'neutral'}
                                  />
                                  <Pressable
                                    onPress={() => handleToggleProtectFolder(pair.folderB.folderId)}
                                    hitSlop={6}
                                    style={styles.lockBtn}
                                  >
                                    <Ionicons
                                      name={bProtected ? 'lock-closed' : 'lock-open-outline'}
                                      size={14}
                                      color={bProtected ? AppTheme.success : AppTheme.textSecondary}
                                    />
                                  </Pressable>
                                </View>
                                <Text style={styles.folderPathText} selectable>
                                  {pair.folderB.folderPath}
                                </Text>
                                <Text style={styles.folderSubMeta}>
                                  {`本次扫描 ${pair.folderB.totalItemsInScan} 项 · 中位写入 ${formatMtimeShort(pair.folderB.medianMtimeSec)}`}
                                </Text>
                              </View>
                            </View>

                            <Text style={styles.suggestionReasonText}>
                              {`建议：${pair.suggestionReason}`}
                              {pair.diffGroupCount > 0
                                ? `（另含 ${pair.diffGroupCount} 组大小/分辨率有差异项，已转入「待人工核对」）`
                                : ''}
                            </Text>

                            {pair.exactGroupCount > 0 ? (
                              <View style={styles.pairChoiceRow}>
                                <Pressable
                                  disabled={aProtected}
                                  onPress={() => handleSetPairChoice(pair, 'clean_a')}
                                  style={[
                                    styles.choiceBtn,
                                    isCleanA && styles.choiceBtnDangerActive,
                                    aProtected && { opacity: 0.4 },
                                  ]}
                                >
                                  <Text
                                    style={[
                                      styles.choiceBtnText,
                                      isCleanA && { color: '#FFFFFF' },
                                    ]}
                                  >
                                    清理 A 留 B
                                  </Text>
                                </Pressable>
                                <Pressable
                                  disabled={bProtected}
                                  onPress={() => handleSetPairChoice(pair, 'clean_b')}
                                  style={[
                                    styles.choiceBtn,
                                    isCleanB && styles.choiceBtnDangerActive,
                                    bProtected && { opacity: 0.4 },
                                  ]}
                                >
                                  <Text
                                    style={[
                                      styles.choiceBtnText,
                                      isCleanB && { color: '#FFFFFF' },
                                    ]}
                                  >
                                    清理 B 留 A
                                  </Text>
                                </Pressable>
                                <Pressable
                                  onPress={() => handleSetPairChoice(pair, 'skip')}
                                  style={[
                                    styles.choiceBtn,
                                    isSkip && styles.choiceBtnNeutralActive,
                                  ]}
                                >
                                  <Text style={styles.choiceBtnText}>暂不处理</Text>
                                </Pressable>
                              </View>
                            ) : null}

                            <Pressable
                              onPress={() =>
                                setExpandedPairs((prev) => ({
                                  ...prev,
                                  [pair.pairKey]: !prev[pair.pairKey],
                                }))
                              }
                              style={styles.expandSamplesBtn}
                            >
                              <Text style={styles.expandSamplesText}>
                                {expanded ? '收起样本缩略图' : `展开样本（${pair.sampleGroups.length} 组）`}
                              </Text>
                              <Ionicons
                                name={expanded ? 'chevron-up' : 'chevron-down'}
                                size={14}
                                color={AppTheme.textSecondary}
                              />
                            </Pressable>

                            {expanded ? (
                              <View style={styles.samplesWrap}>
                                {pair.sampleGroups.map((g) => (
                                  <View key={g.groupKey} style={styles.sampleRow}>
                                    {g.members.slice(0, 2).map((m) => (
                                      <Pressable
                                        key={m.id}
                                        onPress={() => handleOpenPreview(m, g.groupKey)}
                                        style={styles.sampleThumbCell}
                                      >
                                        {renderThumbnail(m, styles.sampleThumb, true)}
                                        <Text style={styles.sampleCaption} numberOfLines={1}>
                                          {`${m.filename} · #${m.id}`}
                                        </Text>
                                      </Pressable>
                                    ))}
                                  </View>
                                ))}
                              </View>
                            ) : null}
                          </View>
                        );
                      })}
                    </View>
                  ) : null}

                  {/* Tab 2: 待人工核对（差异副本 & 星级冲突 & 未选偏好） */}
                  {activeTab === 'manual' ? (
                    <View style={styles.listStack}>
                      {plan && plan.needsManual.length === 0 ? (
                        <NoticeBanner
                          tone="success"
                          icon="checkmark-circle-outline"
                          message="所有重复组均已按目录偏好匹配完成，无额外待人工核对项。"
                        />
                      ) : null}

                      {manualGroupsSplit.alreadyOneStarItems.length > 0 ? (
                        <NoticeBanner
                          tone="accent"
                          icon="trash-bin-outline"
                          title={`其中 ${manualGroupsSplit.alreadyOneStarItems.length} 组已标过 1★ 淘汰（${formatCompactSize(manualGroupsSplit.alreadyOneStarBytes)}）`}
                          message="同分辨率且体积差极小（多为写入星标/EXIF 元数据所致），无需逐组重新人工核对，可直接去阶段二确认删除。"
                          actionLabel={`去清理 (${manualGroupsSplit.alreadyOneStarTargets.length})`}
                          onPress={handleGoCleanupAlreadyOneStar}
                        />
                      ) : null}

                      {((plan?.needsManual.length ?? 0) > 0 || (plan?.skippedByUser.length ?? 0) > 0) ? (
                        <>
                          <ScrollView
                            horizontal
                            showsHorizontalScrollIndicator={false}
                            contentContainerStyle={styles.quickChipsRow}
                          >
                            <FilterPill
                              label={`待决策 (${manualGroupsSplit.undecidedItems.length})`}
                              selected={manualFilter === 'undecided'}
                              onPress={() => setManualFilter('undecided')}
                            />
                            {manualGroupsSplit.alreadyOneStarItems.length > 0 ? (
                              <FilterPill
                                label={`已标 1★ (${manualGroupsSplit.alreadyOneStarItems.length})`}
                                selected={manualFilter === 'already_one_star'}
                                onPress={() => setManualFilter('already_one_star')}
                              />
                            ) : null}
                            {(plan?.skippedByUser.length ?? 0) > 0 ? (
                              <FilterPill
                                label={`已选都保留 (${plan?.skippedByUser.length ?? 0})`}
                                selected={manualFilter === 'skipped'}
                                onPress={() => setManualFilter('skipped')}
                              />
                            ) : null}
                            <FilterPill
                              label={`全部 (${plan?.needsManual.length ?? 0})`}
                              selected={manualFilter === 'all'}
                              onPress={() => setManualFilter('all')}
                            />
                          </ScrollView>
                          <Text style={styles.manualLegendText}>
                            同秒连拍也可能带 _1/_2 后缀。确认是废片 → 点「标 1★ 淘汰这张」（阶段一只写星标，不直接删原片）；不同画面都想要 → 点右上角「都保留」。
                          </Text>
                        </>
                      ) : null}

                      {manualFilter === 'skipped' ? (
                        (plan?.skippedByUser ?? []).length === 0 ? (
                          <NoticeBanner
                            tone="accent"
                            icon="checkmark-done-outline"
                            message="暂无已标记「都保留」的组。"
                          />
                        ) : (
                          (plan?.skippedByUser ?? []).map((group) => (
                            <View key={group.groupKey} style={styles.manualCard}>
                              <View style={styles.manualHeaderRow}>
                                <View style={{ flex: 1, gap: 4 }}>
                                  <Text style={styles.manualTitle} numberOfLines={1}>
                                    {group.label}
                                  </Text>
                                  <Text style={[styles.manualReason, { color: AppTheme.success }]}>
                                    已选都保留（本次不标 1★）
                                  </Text>
                                </View>
                                <Pressable
                                  onPress={() => handleRestoreSkippedGroup(group.groupKey)}
                                  hitSlop={6}
                                  style={styles.skipGroupBtn}
                                >
                                  <Text style={styles.skipGroupText}>撤销</Text>
                                </Pressable>
                              </View>
                              <View style={styles.manualMembersGrid}>
                                {group.members.map((m) => (
                                  <View key={m.id} style={[styles.memberCard, styles.memberCardKeep]}>
                                    <Pressable onPress={() => handleOpenPreview(m, group.groupKey)}>
                                      {renderThumbnail(m, styles.memberThumb, true)}
                                    </Pressable>
                                    <Text style={styles.memberFilename} numberOfLines={1}>
                                      {m.filename}
                                    </Text>
                                    <Text style={styles.memberMeta}>
                                      {`#${m.id} · ${formatBytes(m.filesize)}`}
                                    </Text>
                                  </View>
                                ))}
                              </View>
                            </View>
                          ))
                        )
                      ) : null}

                      {manualFilter !== 'skipped' ? visibleManualItems.map((item) => {
                        const { group } = item;
                        const keepSet = new Set(item.effectiveKeepIds);
                        const trashSet = new Set(item.effectiveTrashIds);
                        const hasGroupTrash = trashSet.size > 0;
                        const isAlreadyOneSide = manualGroupsSplit.alreadyOneStarGroupKeys.has(
                          group.groupKey,
                        );
                        const sizes = group.members.map((mm) => mm.filesize).filter((s) => s > 0);
                        const tinyMetaDiff =
                          sizes.length >= 2 &&
                          Math.max(...sizes) > 0 &&
                          Math.max(...sizes) - Math.min(...sizes) <= 256 * 1024 &&
                          (Math.max(...sizes) - Math.min(...sizes)) / Math.max(...sizes) <= 0.01;

                        return (
                          <View key={group.groupKey} style={styles.manualCard}>
                            <View style={styles.manualHeaderRow}>
                              <View style={{ flex: 1, gap: 4 }}>
                                <Text style={styles.manualTitle} numberOfLines={1}>
                                  {group.label}
                                </Text>
                                <Text
                                  style={[
                                    styles.manualReason,
                                    isAlreadyOneSide
                                      ? { color: AppTheme.accent }
                                      : item.reasonTone === 'danger'
                                        ? { color: AppTheme.danger }
                                        : item.reasonTone === 'warm'
                                          ? { color: AppTheme.accentWarm }
                                          : null,
                                  ]}
                                >
                                  {isAlreadyOneSide
                                    ? '一侧已标 1★ 淘汰 · 无需重选，可直接去清理中心删除'
                                    : item.reason}
                                </Text>
                              </View>
                              <View style={styles.manualHeaderActions}>
                                <Pressable
                                  onPress={() => handleOpenCompare(group)}
                                  hitSlop={6}
                                  style={styles.compareGroupBtn}
                                >
                                  <Ionicons
                                    name={
                                      group.members.some((mm) => mm.kind === 'video')
                                        ? 'film-outline'
                                        : 'albums-outline'
                                    }
                                    size={13}
                                    color={AppTheme.accentWarm}
                                  />
                                  <Text style={styles.compareGroupBtnText}>
                                    {group.members.some((mm) => mm.kind === 'video')
                                      ? '播放/关键帧对比'
                                      : '并排对比'}
                                  </Text>
                                </Pressable>
                                <Pressable
                                  onPress={() => handleSkipManualGroup(group.groupKey)}
                                  hitSlop={6}
                                  style={styles.keepAllGroupBtn}
                                >
                                  <Ionicons name="checkmark-done-outline" size={13} color={AppTheme.success} />
                                  <Text style={styles.keepAllGroupText}>都保留</Text>
                                </Pressable>
                              </View>
                            </View>

                            <View style={styles.diffTagsRow}>
                              {group.diffSummaryTags.map((tag) => (
                                <InfoBadge
                                  key={tag}
                                  label={tag}
                                  tone={
                                    tag.includes('星级不一致')
                                      ? 'danger'
                                      : tag.includes('大小差') || tag.includes('分辨率') || tag.includes('时长差')
                                        ? 'warm'
                                        : 'neutral'
                                  }
                                />
                              ))}
                              {tinyMetaDiff ? (
                                <InfoBadge label="差异<1% · 疑为元数据" tone="accent" />
                              ) : null}
                            </View>

                            <View style={styles.manualMembersGrid}>
                              {group.members.map((m) => {
                                const isTrash = trashSet.has(m.id);
                                const isOnlyKeeper = keepSet.has(m.id) && keepSet.size <= 1;
                                const isNasAlreadyOne = !isTrash && m.rating === 1;
                                const statusPillLabel = isTrash
                                  ? '待标 1★ 淘汰'
                                  : isNasAlreadyOne
                                    ? 'NAS 已是 1★'
                                    : hasGroupTrash
                                      ? '✓ 将保留'
                                      : null;
                                return (
                                  <View
                                    key={m.id}
                                    style={[
                                      styles.memberCard,
                                      isTrash
                                        ? styles.memberCardTrash
                                        : isNasAlreadyOne
                                          ? styles.memberCardOneStar
                                          : hasGroupTrash
                                            ? styles.memberCardKeep
                                            : null,
                                    ]}
                                  >
                                    <Pressable
                                      onPress={() => handleOpenPreview(m, group.groupKey)}
                                      style={{ position: 'relative' }}
                                    >
                                      {renderThumbnail(m, styles.memberThumb)}
                                      {statusPillLabel ? (
                                        <View
                                          style={[
                                            styles.memberStatusCornerPill,
                                            isTrash
                                              ? styles.memberStatusCornerPillTrash
                                              : isNasAlreadyOne
                                                ? styles.memberStatusCornerPillOneStar
                                                : styles.memberStatusCornerPillKeep,
                                          ]}
                                        >
                                          <Text
                                            style={[
                                              styles.memberStatusCornerPillText,
                                              isTrash && { color: '#FFFFFF' },
                                              isNasAlreadyOne && { color: '#090D14' },
                                            ]}
                                          >
                                            {statusPillLabel}
                                          </Text>
                                        </View>
                                      ) : null}
                                    </Pressable>
                                    <Text style={styles.memberFilename} numberOfLines={1}>
                                      {m.filename}
                                    </Text>
                                    <Text style={styles.memberPath} numberOfLines={2}>
                                      {m.folderPath}
                                    </Text>
                                    <Text style={styles.memberMeta}>
                                      {`#${m.id} · ${formatBytes(m.filesize)}${(videoDurationByMemberId[m.id] ?? m.durationSec) ? ` · ${formatShortVideoDuration(videoDurationByMemberId[m.id] ?? m.durationSec)}` : ''}`}
                                    </Text>
                                    <Text style={styles.memberMeta}>
                                      {`${m.width}×${m.height} · ${formatNasStarLabel(m.rating)}`}
                                    </Text>
                                    <Text style={styles.memberMeta}>
                                      {`写入 ${formatMtimeShort(m.mtimeSec)}`}
                                    </Text>
                                    <Pressable
                                      onPress={() =>
                                        handleToggleManualMember(
                                          group,
                                          m.id,
                                          item.effectiveKeepIds,
                                        )
                                      }
                                      disabled={isOnlyKeeper}
                                      style={[
                                        styles.memberToggleBtn,
                                        isTrash
                                          ? styles.memberToggleBtnTrash
                                          : isNasAlreadyOne
                                            ? styles.memberToggleBtnOneStar
                                            : isOnlyKeeper
                                              ? styles.memberToggleBtnKeep
                                              : styles.memberToggleBtnMarkAction,
                                        isOnlyKeeper && { opacity: 0.72 },
                                      ]}
                                    >
                                      <Ionicons
                                        name={
                                          isTrash
                                            ? 'arrow-undo-outline'
                                            : isNasAlreadyOne
                                              ? 'trash-outline'
                                              : isOnlyKeeper
                                                ? 'checkmark-circle'
                                                : 'flag-outline'
                                        }
                                        size={13}
                                        color={
                                          isTrash
                                            ? '#FFFFFF'
                                            : isNasAlreadyOne
                                              ? AppTheme.accentWarm
                                              : isOnlyKeeper
                                                ? AppTheme.success
                                                : AppTheme.danger
                                        }
                                      />
                                      <Text
                                        style={[
                                          styles.memberToggleText,
                                          isTrash && { color: '#FFFFFF' },
                                          isNasAlreadyOne && { color: AppTheme.accentWarm },
                                          !isTrash && !isNasAlreadyOne && !isOnlyKeeper && { color: AppTheme.danger },
                                        ]}
                                        numberOfLines={1}
                                      >
                                        {isTrash
                                          ? '已标淘汰 · 点此恢复'
                                          : isOnlyKeeper
                                            ? '✓ 保留（至少留1份）'
                                            : isNasAlreadyOne
                                              ? '已是1★ · 纳入清理'
                                              : hasGroupTrash
                                                ? '也标 1★ 淘汰'
                                                : '标 1★ 淘汰这张'}
                                      </Text>
                                    </Pressable>
                                  </View>
                                );
                              })}
                            </View>
                          </View>
                        );
                      }) : null}
                    </View>
                  ) : null}
                </>
              ) : null}
            </ScrollView>

            {/* 底部粘性汇总与执行栏 */}
            {analysis && totals ? (
              <View style={[styles.stickyFooter, { paddingBottom: Math.max(12, insets.bottom) }]}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={styles.footerTitle}>
                    {totals.totalTrashCount > 0
                      ? `待标 1★ 清理 ${totals.totalTrashCount} 份 · 预计释放 ${formatCompactSize(totals.totalTrashBytes) || '0 B'}`
                      : manualGroupsSplit.alreadyOneStarTargets.length > 0
                        ? `已有 ${manualGroupsSplit.alreadyOneStarTargets.length} 份 1★ 淘汰 · 约 ${formatCompactSize(manualGroupsSplit.alreadyOneStarBytes)}`
                        : '尚未选中待标 1★ 的副本'}
                  </Text>
                  <Text style={styles.footerSub} numberOfLines={1}>
                    {`目录偏好 ${totals.autoTrashCount} 份 · 人工 ${totals.manualSelectedTrashCount} 份 · 未处理 ${manualGroupsSplit.undecidedItems.length} 组`}
                  </Text>
                </View>
                {totals.totalTrashCount > 0 ? (
                  <ActionButton
                    label={`下一步：标 1★ (${totals.totalTrashCount})`}
                    variant="destructive"
                    disabled={scanning}
                    onPress={() => setStage('confirm_mark')}
                  />
                ) : manualGroupsSplit.alreadyOneStarTargets.length > 0 ? (
                  <ActionButton
                    label={`去清理已标 1★ (${manualGroupsSplit.alreadyOneStarTargets.length})`}
                    variant="warm"
                    disabled={scanning}
                    onPress={handleGoCleanupAlreadyOneStar}
                  />
                ) : (
                  <ActionButton
                    label="先点选要清理的副本"
                    variant="outline"
                    disabled
                    onPress={() => {}}
                  />
                )}
              </View>
            ) : null}
          </>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: AppTheme.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: AppTheme.border,
  },
  headerBackBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.surface,
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: AppTheme.textPrimary,
  },
  headerSub: {
    fontSize: 12,
    color: AppTheme.textSecondary,
    marginTop: 1,
  },
  headerRescanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  headerRescanText: {
    fontSize: 12,
    fontWeight: '700',
    color: AppTheme.accent,
  },
  scrollBody: {
    padding: 14,
    gap: 12,
  },
  scanningCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: DesignTokens.radius.md,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 12,
    gap: 10,
  },
  scanningRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  scanningText: {
    fontSize: 13,
    color: AppTheme.textPrimary,
    fontWeight: '600',
  },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: DesignTokens.surface.recessed,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: AppTheme.accent,
  },
  statsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  statTile: {
    flex: 1,
    minWidth: 110,
  },
  listStack: {
    gap: 12,
  },
  quickChipsRow: {
    gap: 8,
    paddingVertical: 2,
  },
  quickChipPrimary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: AppTheme.accentWarm,
  },
  quickChipPrimaryText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#090D14',
  },
  quickChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  quickChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: AppTheme.textPrimary,
  },
  pairCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: DesignTokens.radius.lg,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 12,
    gap: 10,
  },
  pairHeaderRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  folderCompareBox: {
    gap: 8,
  },
  folderRow: {
    backgroundColor: DesignTokens.surface.recessed,
    borderRadius: DesignTokens.radius.md,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 10,
    gap: 4,
  },
  folderRowClean: {
    borderColor: AppTheme.danger,
  },
  folderRowKeep: {
    borderColor: AppTheme.success,
  },
  folderTagCol: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  lockBtn: {
    padding: 4,
  },
  folderPathText: {
    fontSize: 13,
    fontWeight: '700',
    color: AppTheme.textPrimary,
  },
  folderSubMeta: {
    fontSize: 11,
    color: AppTheme.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  suggestionReasonText: {
    fontSize: 12,
    color: AppTheme.accentWarm,
    lineHeight: 17,
  },
  pairChoiceRow: {
    flexDirection: 'row',
    gap: 8,
  },
  choiceBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: DesignTokens.radius.md,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: DesignTokens.surface.recessed,
    alignItems: 'center',
    justifyContent: 'center',
  },
  choiceBtnDangerActive: {
    backgroundColor: AppTheme.danger,
    borderColor: AppTheme.danger,
  },
  choiceBtnNeutralActive: {
    borderColor: AppTheme.accent,
    backgroundColor: AppTheme.surface,
  },
  choiceBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: AppTheme.textPrimary,
  },
  expandSamplesBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 4,
  },
  expandSamplesText: {
    fontSize: 12,
    color: AppTheme.textSecondary,
    fontWeight: '600',
  },
  samplesWrap: {
    gap: 8,
  },
  sampleRow: {
    flexDirection: 'row',
    gap: 8,
  },
  sampleThumbCell: {
    flex: 1,
    gap: 4,
  },
  sampleThumb: {
    width: '100%',
    aspectRatio: 1.5,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: '#11161F',
  },
  sampleCaption: {
    fontSize: 10,
    color: AppTheme.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  manualCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: DesignTokens.radius.lg,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 12,
    gap: 8,
  },
  manualHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  manualTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: AppTheme.textPrimary,
  },
  manualReason: {
    fontSize: 12,
    color: AppTheme.textSecondary,
    lineHeight: 16,
  },
  skipGroupBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: DesignTokens.radius.sm,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  skipGroupText: {
    fontSize: 11,
    color: AppTheme.textSecondary,
    fontWeight: '600',
  },
  diffTagsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
  },
  manualMembersGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  memberCard: {
    flex: 1,
    minWidth: 148,
    backgroundColor: DesignTokens.surface.recessed,
    borderRadius: DesignTokens.radius.md,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 8,
    gap: 4,
  },
  manualLegendText: {
    fontSize: 11,
    color: AppTheme.textSecondary,
    lineHeight: 16,
    paddingHorizontal: 2,
  },
  memberCardKeep: {
    borderColor: AppTheme.success,
  },
  memberCardOneStar: {
    borderColor: 'rgba(255,179,71,0.58)',
  },
  memberCardTrash: {
    borderColor: AppTheme.danger,
  },
  memberThumb: {
    width: '100%',
    aspectRatio: 1.35,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: '#11161F',
  },
  memberFilename: {
    fontSize: 12,
    fontWeight: '700',
    color: AppTheme.textPrimary,
  },
  memberPath: {
    fontSize: 10,
    color: AppTheme.textSecondary,
    lineHeight: 13,
  },
  memberMeta: {
    fontSize: 10,
    color: AppTheme.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  memberToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    marginTop: 4,
    paddingVertical: 7,
    borderRadius: DesignTokens.radius.sm,
    borderWidth: 1,
  },
  memberToggleBtnKeep: {
    borderColor: AppTheme.success,
    backgroundColor: 'rgba(52, 211, 153, 0.12)',
  },
  memberToggleBtnMarkAction: {
    borderColor: 'rgba(248, 113, 113, 0.58)',
    backgroundColor: 'rgba(248, 113, 113, 0.1)',
  },
  memberToggleBtnOneStar: {
    borderColor: 'rgba(255, 179, 71, 0.55)',
    backgroundColor: 'rgba(255, 179, 71, 0.12)',
  },
  memberToggleBtnTrash: {
    borderColor: AppTheme.danger,
    backgroundColor: AppTheme.danger,
  },
  keepAllGroupBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: DesignTokens.radius.sm,
    borderWidth: 1,
    borderColor: 'rgba(52, 211, 153, 0.45)',
    backgroundColor: 'rgba(52, 211, 153, 0.1)',
  },
  keepAllGroupText: {
    fontSize: 11,
    color: AppTheme.success,
    fontWeight: '700',
  },
  compareKeepAllBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: DesignTokens.radius.pill,
    borderWidth: 1,
    borderColor: 'rgba(52, 211, 153, 0.45)',
    backgroundColor: 'rgba(52, 211, 153, 0.12)',
  },
  compareKeepAllBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: AppTheme.success,
  },
  memberStatusCornerPill: {
    position: 'absolute',
    top: 6,
    left: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.pill,
  },
  memberStatusCornerPillKeep: {
    backgroundColor: 'rgba(16, 185, 129, 0.9)',
  },
  memberStatusCornerPillOneStar: {
    backgroundColor: 'rgba(255, 179, 71, 0.95)',
  },
  memberStatusCornerPillTrash: {
    backgroundColor: 'rgba(239, 68, 68, 0.95)',
  },
  memberStatusCornerPillText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#090D14',
  },
  memberToggleText: {
    fontSize: 11,
    fontWeight: '700',
    color: AppTheme.success,
  },
  stickyFooter: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 10,
    backgroundColor: AppTheme.surface,
    borderTopWidth: 1,
    borderTopColor: AppTheme.border,
  },
  footerTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: AppTheme.textPrimary,
    fontVariant: ['tabular-nums'],
  },
  footerSub: {
    fontSize: 11,
    color: AppTheme.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  centeredStage: {
    padding: 16,
    gap: 14,
  },
  confirmCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: DesignTokens.radius.lg,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 14,
    gap: 10,
  },
  confirmRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  confirmLabel: {
    fontSize: 13,
    color: AppTheme.textSecondary,
  },
  confirmLabelStrong: {
    fontSize: 14,
    fontWeight: '700',
    color: AppTheme.textPrimary,
  },
  confirmVal: {
    fontSize: 13,
    fontWeight: '700',
    color: AppTheme.textPrimary,
    fontVariant: ['tabular-nums'],
  },
  confirmHint: {
    fontSize: 12,
    color: AppTheme.textSecondary,
  },
  divider: {
    height: 1,
    backgroundColor: AppTheme.border,
  },
  progressBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 10,
  },
  progressText: {
    fontSize: 13,
    color: AppTheme.textPrimary,
    fontWeight: '600',
  },
  previewWrap: {
    padding: 14,
    gap: 12,
    paddingBottom: 32,
  },
  previewImgBox: {
    width: '100%',
    aspectRatio: 1.45,
    minHeight: 260,
    maxHeight: 520,
    borderRadius: DesignTokens.radius.lg,
    overflow: 'hidden',
    backgroundColor: '#000',
    justifyContent: 'center',
    alignItems: 'center',
  },
  previewPlayCenterBtn: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: AppTheme.accentWarm,
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  },
  previewPlayCenterText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#090D14',
  },
  previewKeyframeCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: DesignTokens.radius.md,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 12,
    gap: 8,
  },
  previewKfHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  previewKfTitle: {
    flex: 1,
    fontSize: 12,
    fontWeight: '700',
    color: AppTheme.textPrimary,
  },
  compareActionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: 'rgba(255,179,71,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.45)',
  },
  compareActionChipText: {
    fontSize: 11,
    fontWeight: '700',
    color: AppTheme.accentWarm,
  },
  thumbFrame: {
    overflow: 'hidden',
    position: 'relative',
    justifyContent: 'center',
    alignItems: 'center',
  },
  thumbPlaceholder: {
    flex: 1,
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    padding: 6,
    backgroundColor: '#11161F',
  },
  thumbPlaceholderText: {
    fontSize: 10,
    color: AppTheme.textSecondary,
    textAlign: 'center',
    lineHeight: 13,
  },
  videoBadge: {
    position: 'absolute',
    left: 6,
    bottom: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: 'rgba(255,179,71,0.92)',
  },
  videoBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#090D14',
    fontVariant: ['tabular-nums'],
  },
  manualHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  compareGroupBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: DesignTokens.radius.sm,
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.5)',
    backgroundColor: 'rgba(255,179,71,0.12)',
  },
  compareGroupBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: AppTheme.accentWarm,
  },
  compareScroll: {
    padding: 14,
    gap: 12,
  },
  compareToolbar: {
    gap: 8,
  },
  compareToolbarActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  compareToolbarBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  compareToolbarBtnActive: {
    backgroundColor: AppTheme.accent,
    borderColor: AppTheme.accent,
  },
  compareToolbarBtnDanger: {
    borderColor: AppTheme.danger,
  },
  compareToolbarBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: AppTheme.textPrimary,
  },
  compareTipText: {
    fontSize: 11,
    color: AppTheme.textSecondary,
    lineHeight: 16,
  },
  compareGrid: {
    gap: 12,
  },
  compareGridWide: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'stretch',
  },
  compareCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: DesignTokens.radius.lg,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 10,
    gap: 8,
  },
  compareCardWide: {
    flex: 1,
    minWidth: 220,
  },
  compareMediaStage: {
    width: '100%',
    aspectRatio: 1.35,
    borderRadius: DesignTokens.radius.md,
    overflow: 'hidden',
    backgroundColor: '#050608',
    position: 'relative',
  },
  compareMediaFill: {
    width: '100%',
    height: '100%',
  },
  compareFramePill: {
    position: 'absolute',
    top: 6,
    left: 6,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: 'rgba(9,11,16,0.82)',
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.55)',
  },
  compareFramePillText: {
    fontSize: 10,
    fontWeight: '700',
    color: AppTheme.accentWarm,
    fontVariant: ['tabular-nums'],
  },
  compareMediaControlsRow: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  comparePlayBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: AppTheme.accentWarm,
  },
  comparePlayBtnActive: {
    backgroundColor: AppTheme.danger,
  },
  comparePlayBtnText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#090D14',
  },
  compareExpandBtn: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: 'rgba(9,11,16,0.82)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  compareKfSection: {
    gap: 6,
  },
  compareKfHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  compareKfLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: AppTheme.textSecondary,
  },
  compareRetryText: {
    fontSize: 11,
    fontWeight: '700',
    color: AppTheme.accentWarm,
  },
  kfStripRow: {
    flexDirection: 'row',
    gap: 5,
  },
  kfTile: {
    flex: 1,
    aspectRatio: 1.25,
    borderRadius: DesignTokens.radius.sm,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: AppTheme.border,
    backgroundColor: '#0A0D14',
    position: 'relative',
  },
  kfTileActive: {
    borderColor: AppTheme.accentWarm,
  },
  kfTileImg: {
    width: '100%',
    height: '100%',
  },
  kfTileLabelBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(9,11,16,0.78)',
    paddingVertical: 1,
    alignItems: 'center',
  },
  kfTileLabelBarActive: {
    backgroundColor: AppTheme.accentWarm,
  },
  kfTileLabel: {
    fontSize: 9,
    fontWeight: '700',
    color: AppTheme.textPrimary,
    fontVariant: ['tabular-nums'],
  },
  kfLoadingBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 8,
  },
  kfHintText: {
    fontSize: 11,
    color: AppTheme.textSecondary,
    lineHeight: 15,
  },
  compareMetaBlock: {
    gap: 2,
  },
  compareMetaStrong: {
    fontSize: 11,
    fontWeight: '700',
    color: AppTheme.textPrimary,
    fontVariant: ['tabular-nums'],
  },
  previewQualityBadge: {
    position: 'absolute',
    top: 10,
    left: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: 'rgba(9,11,16,0.78)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  previewQualityText: {
    fontSize: 11,
    fontWeight: '700',
    color: AppTheme.textPrimary,
  },
  previewImg: {
    width: '100%',
    height: '100%',
  },
  previewMetaCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: DesignTokens.radius.md,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 12,
    gap: 4,
  },
  previewFilename: {
    fontSize: 14,
    fontWeight: '700',
    color: AppTheme.textPrimary,
  },
  previewPath: {
    fontSize: 12,
    color: AppTheme.accent,
  },
  previewMetaLine: {
    fontSize: 12,
    color: AppTheme.textSecondary,
    fontVariant: ['tabular-nums'],
  },
});
