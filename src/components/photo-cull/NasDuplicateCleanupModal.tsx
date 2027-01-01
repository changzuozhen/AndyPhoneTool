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
import { formatBytes } from '@/lib/synology/formEncoding';
import { trySilentRelogin, type NasServerConfig } from '@/lib/synology/nasKeychain';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';

type ModalStage = 'main' | 'confirm_mark' | 'done' | 'preview';
type ActiveTab = 'pairs' | 'manual';
type ManualFilter = 'all' | 'undecided' | 'already_one_star';

export interface NasDuplicateCleanupModalProps {
  visible: boolean;
  nasCfg: NasServerConfig;
  fotoSid: string | null;
  presets: readonly CameraReviewPreset[];
  defaultScope: DuplicateScanScope;
  mapAssetUri: (asset: CullAsset) => CullAsset;
  onRequestThumbs?: (assets: CullAsset[]) => void;
  onRequestPreview?: (assets: CullAsset[]) => void;
  onFotoSidRefreshed?: (sid: string) => void;
  onOpenNasLogin: () => void;
  onMarkedOneStarAssets?: (itemIds: number[]) => void;
  onProceedToStageTwoCleanup: (assets: CullAsset[]) => void;
  onOpenGlobalOneStarCenter?: () => void;
  onClose: () => void;
}

function memberToThumbAsset(m: DupScanMember): CullAsset {
  return {
    id: `syno:${m.space}:${m.folderId}:${m.baseStem}:${m.id}`,
    source: 'synology',
    mediaType: m.kind === 'video' ? 'video' : 'photo',
    filename: m.filename,
    uri: m.previewUri || m.thumbUri,
    thumbUri: m.thumbUri,
    previewUri: m.previewUri,
    width: m.width || 1600,
    height: m.height || 1067,
    createdAt: (m.time || 0) * 1000,
    fileSize: m.filesize,
    synologyItemIds: [m.id],
    rating: m.rating,
    subtitle: m.folderPath,
  };
}

function formatMtimeShort(mtimeSec: number | null): string {
  if (!mtimeSec || mtimeSec <= 0) return '写入时间未知';
  return formatAssetDateTime(mtimeSec * 1000);
}

export function NasDuplicateCleanupModal({
  visible,
  nasCfg,
  fotoSid,
  presets,
  defaultScope,
  mapAssetUri,
  onRequestThumbs,
  onRequestPreview,
  onFotoSidRefreshed,
  onOpenNasLogin,
  onMarkedOneStarAssets,
  onProceedToStageTwoCleanup,
  onOpenGlobalOneStarCenter,
  onClose,
}: NasDuplicateCleanupModalProps) {
  const insets = useSafeAreaInsets();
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
  const [markingBusy, setMarkingBusy] = useState(false);
  const [markProgress, setMarkProgress] = useState<{ done: number; total: number }>({ done: 0, total: 0 });
  const [markDoneInfo, setMarkDoneInfo] = useState<{
    succeededTargets: MarkOneStarTarget[];
    failedTargets: MarkOneStarTarget[];
    skippedAlreadyOneStarCount: number;
  } | null>(null);

  const abortRef = useRef<{ aborted: boolean }>({ aborted: false });
  const autoScanOnceRef = useRef(false);
  const lastScannedScopeLabelRef = useRef<string | null>(null);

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
      setActiveTab(res.analysis.folderPairSuggestions.length > 0 ? 'pairs' : 'manual');
      setManualFilter('all');
    } catch (err) {
      setScanError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  }, [effectiveScope, fotoSid, nasCfg, onFotoSidRefreshed, onOpenNasLogin, presets]);

  useEffect(() => {
    if (!visible) {
      abortRef.current.aborted = true;
      autoScanOnceRef.current = false;
      return;
    }
    setStage('main');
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
    onRequestPreview([memberToThumbAsset(previewMember)]);
  }, [onRequestPreview, previewMember, stage, visible]);

  // 为当前展示的待人工核对与展开的目录样本预热缩略图（兼容自签 TLS 缓存）
  useEffect(() => {
    if (!visible || !onRequestThumbs || !plan) return;
    const assets: CullAsset[] = [];
    if (activeTab === 'manual') {
      for (const item of visibleManualItems.slice(0, 12)) {
        for (const m of item.group.members.slice(0, 4)) {
          assets.push(memberToThumbAsset(m));
        }
      }
    } else if (analysis) {
      for (const pair of analysis.folderPairSuggestions) {
        if (!expandedPairs[pair.pairKey]) continue;
        for (const g of pair.sampleGroups.slice(0, 4)) {
          for (const m of g.members.slice(0, 2)) {
            assets.push(memberToThumbAsset(m));
          }
        }
      }
    }
    if (assets.length > 0) {
      onRequestThumbs(assets);
    }
  }, [activeTab, analysis, expandedPairs, onRequestThumbs, plan, visible, visibleManualItems]);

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

  const renderThumbnail = (m: DupScanMember, styleObj: object) => {
    const mapped = mapAssetUri(memberToThumbAsset(m));
    const uri = mapped.thumbUri || mapped.uri;
    return (
      <Image
        source={{ uri }}
        style={styleObj}
        contentFit="cover"
        cachePolicy={resolveImageViewCachePolicy(uri)}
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
          setPreviewMember(null);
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
                setPreviewMember(null);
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
              {stage === 'preview'
                ? '副本大图查看'
                : stage === 'confirm_mark'
                  ? '确认标为 1★ 淘汰'
                  : stage === 'done'
                    ? '已完成 1★ 标记'
                    : '重复照片扫描与去重建议'}
            </Text>
            <Text style={styles.headerSub} numberOfLines={1}>
              {scanResult && !scanning
                ? `${scanResult.scopeLabel} · 已扫 ${scanResult.scannedItemCount} 项`
                : currentScopeLabel}
            </Text>
          </View>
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

        {/* Stage: 大图预览（按需加载 size=xl 高清图，缩略图作占位） */}
        {stage === 'preview' && previewMember ? (() => {
          const mappedPreview = mapAssetUri(memberToThumbAsset(previewMember));
          const thumbUri = mappedPreview.thumbUri || '';
          const xlUri = mappedPreview.previewUri || mappedPreview.uri;
          const isXlCached = Boolean(mappedPreview.previewUri?.startsWith('file://'));
          return (
            <View style={styles.previewWrap}>
              <View style={styles.previewImgBox}>
                <Image
                  source={{ uri: xlUri }}
                  placeholder={thumbUri ? { uri: thumbUri } : undefined}
                  placeholderContentFit="contain"
                  style={styles.previewImg}
                  contentFit="contain"
                  transition={160}
                  cachePolicy={resolveImageViewCachePolicy(xlUri)}
                />
                <View style={styles.previewQualityBadge}>
                  {!isXlCached && nasCfg.scheme === 'https' ? (
                    <ActivityIndicator size="small" color={AppTheme.accentWarm} />
                  ) : (
                    <Ionicons
                      name={isXlCached ? 'checkmark-circle' : 'image-outline'}
                      size={13}
                      color={isXlCached ? AppTheme.success : AppTheme.accentWarm}
                    />
                  )}
                  <Text style={styles.previewQualityText}>
                    {isXlCached
                      ? '高清预览 (XL)'
                      : nasCfg.scheme === 'https'
                        ? '正在加载高清预览 (XL)…'
                        : '预览 (XL)'}
                  </Text>
                </View>
              </View>
              <View style={styles.previewMetaCard}>
                <Text style={styles.previewFilename}>{previewMember.filename}</Text>
                <Text style={styles.previewPath}>{previewMember.folderPath}</Text>
                <Text style={styles.previewMetaLine}>
                  {`#${previewMember.id} · ${previewMember.width}×${previewMember.height} · ${formatBytes(previewMember.filesize)} · ${formatNasStarLabel(previewMember.rating)}`}
                </Text>
                <Text style={styles.previewMetaLine}>
                  {`拍摄 ${formatAssetDateTime(previewMember.time * 1000)} · 写入 ${formatMtimeShort(previewMember.mtimeSec)}`}
                </Text>
              </View>
            </View>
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
                                        onPress={() => {
                                          setPreviewMember(m);
                                          setStage('preview');
                                        }}
                                        style={styles.sampleThumbCell}
                                      >
                                        {renderThumbnail(m, styles.sampleThumb)}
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

                      {(plan?.needsManual.length ?? 0) > 0 ? (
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
                            <FilterPill
                              label={`全部 (${plan?.needsManual.length ?? 0})`}
                              selected={manualFilter === 'all'}
                              onPress={() => setManualFilter('all')}
                            />
                          </ScrollView>
                          <Text style={styles.manualLegendText}>
                            操作说明：点卡片底部按钮切换「保留 ↔ 标 1★ 淘汰」。阶段一只写星标不删原片，确认后再进阶段二回收站/删除。
                          </Text>
                        </>
                      ) : null}

                      {visibleManualItems.map((item) => {
                        const { group } = item;
                        const keepSet = new Set(item.effectiveKeepIds);
                        const trashSet = new Set(item.effectiveTrashIds);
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
                              <Pressable
                                onPress={() => handleSkipManualGroup(group.groupKey)}
                                hitSlop={6}
                                style={styles.skipGroupBtn}
                              >
                                <Text style={styles.skipGroupText}>忽略此组</Text>
                              </Pressable>
                            </View>

                            <View style={styles.diffTagsRow}>
                              {group.diffSummaryTags.map((tag) => (
                                <InfoBadge
                                  key={tag}
                                  label={tag}
                                  tone={
                                    tag.includes('星级不一致')
                                      ? 'danger'
                                      : tag.includes('大小差') || tag.includes('分辨率')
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
                                return (
                                  <View
                                    key={m.id}
                                    style={[
                                      styles.memberCard,
                                      isTrash && styles.memberCardTrash,
                                      !isTrash &&
                                        (isNasAlreadyOne
                                          ? styles.memberCardOneStar
                                          : styles.memberCardKeep),
                                    ]}
                                  >
                                    <Pressable
                                      onPress={() => {
                                        setPreviewMember(m);
                                        setStage('preview');
                                      }}
                                    >
                                      {renderThumbnail(m, styles.memberThumb)}
                                    </Pressable>
                                    <Text style={styles.memberFilename} numberOfLines={1}>
                                      {m.filename}
                                    </Text>
                                    <Text style={styles.memberPath} numberOfLines={2}>
                                      {m.folderPath}
                                    </Text>
                                    <Text style={styles.memberMeta}>
                                      {`#${m.id} · ${formatBytes(m.filesize)}`}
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
                                          item.suggestedKeepIds,
                                        )
                                      }
                                      disabled={isOnlyKeeper}
                                      style={[
                                        styles.memberToggleBtn,
                                        isTrash
                                          ? styles.memberToggleBtnTrash
                                          : isNasAlreadyOne
                                            ? styles.memberToggleBtnOneStar
                                            : styles.memberToggleBtnKeep,
                                        isOnlyKeeper && { opacity: 0.65 },
                                      ]}
                                    >
                                      <Ionicons
                                        name={
                                          isTrash
                                            ? 'flag'
                                            : isNasAlreadyOne
                                              ? 'trash-outline'
                                              : 'checkmark-circle'
                                        }
                                        size={13}
                                        color={
                                          isTrash
                                            ? '#FFFFFF'
                                            : isNasAlreadyOne
                                              ? AppTheme.accentWarm
                                              : AppTheme.success
                                        }
                                      />
                                      <Text
                                        style={[
                                          styles.memberToggleText,
                                          isTrash && { color: '#FFFFFF' },
                                          isNasAlreadyOne && { color: AppTheme.accentWarm },
                                        ]}
                                        numberOfLines={1}
                                      >
                                        {isTrash
                                          ? '将标 1★ 淘汰'
                                          : isOnlyKeeper
                                            ? '保留（至少留1份）'
                                            : isNasAlreadyOne
                                              ? '已是1★ · 纳入清理'
                                              : '保留（点此标1★）'}
                                      </Text>
                                    </Pressable>
                                  </View>
                                );
                              })}
                            </View>
                          </View>
                        );
                      })}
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
    backgroundColor: DesignTokens.surface.recessed,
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
    backgroundColor: AppTheme.background,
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
  memberToggleBtnOneStar: {
    borderColor: 'rgba(255, 179, 71, 0.55)',
    backgroundColor: 'rgba(255, 179, 71, 0.12)',
  },
  memberToggleBtnTrash: {
    borderColor: AppTheme.danger,
    backgroundColor: AppTheme.danger,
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
    flex: 1,
    padding: 14,
    gap: 14,
  },
  previewImgBox: {
    flex: 1,
    borderRadius: DesignTokens.radius.lg,
    overflow: 'hidden',
    backgroundColor: '#000',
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
