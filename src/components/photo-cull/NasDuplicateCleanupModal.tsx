/**
 * NAS 重复照片扫描与偏好去重工作台：
 * - 单一原生 Modal 内状态切换（main ↔ confirm_mark ↔ done ↔ preview ↔ compare），杜绝 iOS 多层 Modal 叠放异常；
 * - 扫描 -> 目录差异与智能去重建议 -> 选择清理目录偏好（优先清理 / 保留保护）->
 *   其他有差异/星级冲突/未指定偏好的组展示差异详情供人工逐份勾选；
 * - 执行阶段仅把选中的多余副本标为 `1★ 淘汰`（绝不直接删原文件），完成后先关闭当前 Modal 再延迟打开阶段二弹窗二次确认删除。
 */
import * as Haptics from 'expo-haptics';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  ScrollView,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { NoticeBanner, SegmentedControl, TelemetryTile } from '@/components/ui';
import { AppTheme } from '@/constants/theme';
import { formatCompactSize } from '@/lib/photo-cull/cullEngine';
import {
  buildDuplicateCleanupPlan,
  buildEmptyDuplicatePreferences,
  buildNasCleanupAssetsFromMembers,
  computeDuplicatePlanTotals,
  toggleGroupMemberCleanup,
  type DupGroup,
  type DuplicateCleanupPreferences,
  type DupScanMember,
  type FolderPairSuggestion,
} from '@/lib/photo-cull/duplicateCleanupPlan';
import {
  formatDuplicateScanScopeLabel,
  markDuplicateMembersOneStar,
  runNasDuplicateScan,
  type DuplicateScanScope,
  type RunDuplicateScanResult,
} from '@/lib/photo-cull/duplicateScanRuntime';
import type { CameraReviewPreset, CullAsset } from '@/lib/photo-cull/types';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import { trySilentRelogin, type NasServerConfig } from '@/lib/synology/nasKeychain';

import { DupMemberThumb, memberToThumbAsset } from './duplicate-cleanup/DupMemberThumb';
import { DuplicateCompareStage } from './duplicate-cleanup/DuplicateCompareStage';
import {
  DuplicateConfirmMarkStage,
  DuplicateDoneStage,
  type MarkDoneSummary,
} from './duplicate-cleanup/DuplicateConfirmDoneStages';
import {
  DuplicateManualSection,
  type ManualFilter,
} from './duplicate-cleanup/DuplicateManualSection';
import { DuplicatePairsSection } from './duplicate-cleanup/DuplicatePairCard';
import { DuplicatePreviewStage } from './duplicate-cleanup/DuplicatePreviewStage';
import {
  DuplicateModalHeader,
  DuplicateStickyFooter,
  type DuplicateModalStage,
} from './duplicate-cleanup/DuplicateStageChrome';
import { duplicateCleanupStyles as styles } from './duplicate-cleanup/duplicateCleanupStyles';
import {
  scheduleAfterModalClose,
  splitManualDuplicateGroups,
} from './duplicate-cleanup/dupThumbModel';
import { useDuplicateMediaKeyframeQueue } from './duplicate-cleanup/useDuplicateMediaKeyframeQueue';

type ActiveTab = 'pairs' | 'manual';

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

  const [stage, setStage] = useState<DuplicateModalStage>('main');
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
  const [markingBusy, setMarkingBusy] = useState(false);
  const [markProgress, setMarkProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: 0,
  });
  const [markDoneInfo, setMarkDoneInfo] = useState<MarkDoneSummary | null>(null);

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
  const plan = useMemo(
    () => (analysis ? buildDuplicateCleanupPlan(analysis, prefs) : null),
    [analysis, prefs],
  );
  const totals = useMemo(() => (plan ? computeDuplicatePlanTotals(plan) : null), [plan]);
  const manualGroupsSplit = useMemo(() => splitManualDuplicateGroups(plan), [plan]);

  const visibleManualItems = useMemo(() => {
    if (manualFilter === 'undecided') return manualGroupsSplit.undecidedItems;
    if (manualFilter === 'already_one_star') return manualGroupsSplit.alreadyOneStarItems;
    return plan?.needsManual ?? [];
  }, [manualFilter, manualGroupsSplit, plan]);

  const compareGroup = useMemo(() => {
    if (!compareGroupKey || !analysis) return null;
    return analysis.groups.find((g) => g.groupKey === compareGroupKey) ?? null;
  }, [analysis, compareGroupKey]);

  const compareManualItem = useMemo(() => {
    if (!compareGroupKey || !plan) return null;
    return plan.needsManual.find((item) => item.group.groupKey === compareGroupKey) ?? null;
  }, [compareGroupKey, plan]);

  const {
    keyframesByMemberId,
    keyframeBatchBusy,
    videoCoverByMemberId,
    videoDurationByMemberId,
    coverExtractingIds,
    enqueueVideoCoverExtraction,
    handleExtractMemberKeyframes,
    handleExtractGroupKeyframes,
    abortKeyframeExtraction,
    resetMediaKeyframeQueue,
  } = useDuplicateMediaKeyframeQueue({
    visible,
    stage,
    activeTab,
    nasCfg,
    fotoSid,
    albumPassphrase,
    hasPlan: Boolean(plan),
    visibleManualGroups: visibleManualItems,
    compareGroup,
    onVideoFrameCached,
  });

  const handleGoCleanupAlreadyOneStar = useCallback(() => {
    if (manualGroupsSplit.alreadyOneStarTargets.length === 0) return;
    if (Platform.OS !== 'web') {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    }
    const assets = buildNasCleanupAssetsFromMembers(manualGroupsSplit.alreadyOneStarTargets);
    scheduleAfterModalClose(onClose, () => {
      onProceedToStageTwoCleanup(assets);
    });
  }, [manualGroupsSplit.alreadyOneStarTargets, onClose, onProceedToStageTwoCleanup]);

  const handleStartScan = useCallback(
    async (overrideScope?: DuplicateScanScope) => {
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
        setPrefs(buildEmptyDuplicatePreferences());
        setExpandedPairs({});
        resetMediaKeyframeQueue();
        setActiveTab(res.analysis.folderPairSuggestions.length > 0 ? 'pairs' : 'manual');
        setManualFilter('all');
      } catch (err) {
        setScanError(err instanceof Error ? err.message : String(err));
      } finally {
        setScanning(false);
      }
    },
    [
      albumPassphrase,
      effectiveScope,
      fotoSid,
      nasCfg,
      onFotoSidRefreshed,
      onOpenNasLogin,
      presets,
      resetMediaKeyframeQueue,
    ],
  );

  useEffect(() => {
    if (!visible) {
      abortRef.current.aborted = true;
      autoScanOnceRef.current = false;
      setActivePlayMemberIds([]);
      setPreviewPlaying(false);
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

  useEffect(() => {
    if (!visible || stage !== 'preview' || !previewMember || !onRequestPreview) return;
    if (previewMember.kind === 'video') return;
    onRequestPreview([memberToThumbAsset(previewMember, albumPassphrase)]);
  }, [albumPassphrase, onRequestPreview, previewMember, stage, visible]);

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
    if (assets.length > 0) onRequestThumbs(assets);
  }, [
    activeTab,
    albumPassphrase,
    analysis,
    expandedPairs,
    onRequestThumbs,
    plan,
    visible,
    visibleManualItems,
  ]);

  const handleOpenCompare = useCallback(
    (group: DupGroup) => {
      if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
      abortKeyframeExtraction();
      setCompareGroupKey(group.groupKey);
      setActivePlayMemberIds([]);
      setDualMutedPlay(false);
      setPlaySeekByMemberId({});
      setSelectedKeyframeSlot(null);
      setPreviewPlaying(false);
      setStage('compare');
    },
    [abortKeyframeExtraction],
  );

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
      return { ...prev, manualOverrides: next };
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
      const updatedIdSet = new Set(res.succeededTargets.map((t) => t.itemId));
      setScanResult((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          analysis: {
            ...prev.analysis,
            groups: prev.analysis.groups.map((g) => ({
              ...g,
              members: g.members.map((m) => (updatedIdSet.has(m.id) ? { ...m, rating: 1 } : m)),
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

  const handleBackOrClose = useCallback(() => {
    if (stage === 'preview') {
      setPreviewPlaying(false);
      setPreviewMember(null);
      setStage(compareGroupKey ? 'compare' : 'main');
    } else if (stage === 'compare') {
      abortKeyframeExtraction();
      setActivePlayMemberIds([]);
      setCompareGroupKey(null);
      setStage('main');
    } else if (stage === 'confirm_mark' && !markingBusy) {
      setStage('main');
    } else if (!markingBusy) {
      onClose();
    }
  }, [abortKeyframeExtraction, compareGroupKey, markingBusy, onClose, stage]);

  const progressRatio =
    scanTotal && scanTotal > 0 ? Math.min(1, scanLoaded / scanTotal) : null;

  const renderThumbnail = useCallback(
    (m: DupScanMember, styleObj: StyleProp<ViewStyle>, compact = false) => {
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
    },
    [
      albumPassphrase,
      coverExtractingIds,
      enqueueVideoCoverExtraction,
      mapAssetUri,
      videoCoverByMemberId,
      videoDurationByMemberId,
    ],
  );

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={handleBackOrClose}
    >
      <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <DuplicateModalHeader
          stage={stage}
          scanning={scanning}
          scanResult={scanResult}
          currentScopeLabel={currentScopeLabel}
          compareGroup={compareGroup}
          previewMember={previewMember}
          canCompareFromPreview={Boolean(previewGroupKey && analysis)}
          onBackOrClose={handleBackOrClose}
          onOpenCompareFromPreview={() => {
            if (!previewGroupKey || !analysis) return;
            const grp = analysis.groups.find((g) => g.groupKey === previewGroupKey);
            if (grp) handleOpenCompare(grp);
          }}
          onRescanOrStop={() => {
            if (scanning) handleCancelScan();
            else void handleStartScan();
          }}
        />

        {stage === 'preview' && previewMember ? (
          <DuplicatePreviewStage
            previewMember={previewMember}
            nasCfg={nasCfg}
            fotoSid={fotoSid}
            albumPassphrase={albumPassphrase}
            mapAssetUri={mapAssetUri}
            previewPlaying={previewPlaying}
            previewSeekSec={previewSeekSec}
            onChangePreviewPlaying={setPreviewPlaying}
            onChangePreviewSeekSec={setPreviewSeekSec}
            videoCoverUri={videoCoverByMemberId[previewMember.id]}
            videoDurationSec={videoDurationByMemberId[previewMember.id]}
            coverExtracting={Boolean(coverExtractingIds[previewMember.id])}
            keyframeState={keyframesByMemberId[previewMember.id]}
            onEnqueueVideoCoverExtraction={enqueueVideoCoverExtraction}
            onExtractMemberKeyframes={(m) => void handleExtractMemberKeyframes(m)}
            onVideoFrameCached={onVideoFrameCached}
          />
        ) : null}

        {stage === 'compare' && compareGroup ? (
          <DuplicateCompareStage
            compareGroup={compareGroup}
            compareManualItem={compareManualItem}
            isWideCompare={isWideCompare}
            bottomInset={insets.bottom}
            nasCfg={nasCfg}
            fotoSid={fotoSid}
            albumPassphrase={albumPassphrase}
            mapAssetUri={mapAssetUri}
            activePlayMemberIds={activePlayMemberIds}
            dualMutedPlay={dualMutedPlay}
            playSeekByMemberId={playSeekByMemberId}
            selectedKeyframeSlot={selectedKeyframeSlot}
            keyframesByMemberId={keyframesByMemberId}
            keyframeBatchBusy={keyframeBatchBusy}
            videoCoverByMemberId={videoCoverByMemberId}
            videoDurationByMemberId={videoDurationByMemberId}
            coverExtractingIds={coverExtractingIds}
            onKeepAllAndExit={(groupKey) => {
              handleSkipManualGroup(groupKey);
              abortKeyframeExtraction();
              setActivePlayMemberIds([]);
              setCompareGroupKey(null);
              setStage('main');
            }}
            onToggleKeyframeBatch={(group) => {
              if (keyframeBatchBusy) abortKeyframeExtraction();
              else void handleExtractGroupKeyframes(group, true);
            }}
            onToggleDualPlayAll={handleToggleDualPlayAll}
            onSelectKeyframeSlot={setSelectedKeyframeSlot}
            onToggleComparePlay={handleToggleComparePlay}
            onStopMemberPlay={(memberId) =>
              setActivePlayMemberIds((prev) => prev.filter((id) => id !== memberId))
            }
            onOpenPreview={handleOpenPreview}
            onExtractMemberKeyframes={(m) => void handleExtractMemberKeyframes(m)}
            onToggleManualMember={handleToggleManualMember}
            onEnqueueVideoCoverExtraction={enqueueVideoCoverExtraction}
            onVideoFrameCached={onVideoFrameCached}
          />
        ) : null}

        {stage === 'confirm_mark' && totals ? (
          <DuplicateConfirmMarkStage
            totals={totals}
            markingBusy={markingBusy}
            markProgress={markProgress}
            onExecuteMarkOneStar={() => void handleExecuteMarkOneStar()}
            onBackToMain={() => setStage('main')}
          />
        ) : null}

        {stage === 'done' && markDoneInfo ? (
          <DuplicateDoneStage
            markDoneInfo={markDoneInfo}
            onClose={onClose}
            onProceedToStageTwoCleanup={onProceedToStageTwoCleanup}
            onOpenGlobalOneStarCenter={onOpenGlobalOneStarCenter}
            onBackToMain={() => setStage('main')}
          />
        ) : null}

        {stage === 'main' ? (
          <>
            <ScrollView
              contentContainerStyle={[
                styles.scrollBody,
                { paddingBottom: 110 + insets.bottom },
              ]}
            >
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
                        style={[
                          styles.progressFill,
                          { width: `${Math.round(progressRatio * 100)}%` },
                        ]}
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

                  {activeTab === 'pairs' ? (
                    <DuplicatePairsSection
                      folderPairSuggestions={analysis.folderPairSuggestions}
                      needsManualCount={plan?.needsManual.length ?? 0}
                      prefs={prefs}
                      expandedPairs={expandedPairs}
                      actionNotice={actionNotice}
                      onChangePrefs={setPrefs}
                      onChangeActionNotice={setActionNotice}
                      onSwitchToManualTab={() => setActiveTab('manual')}
                      onToggleProtectFolder={handleToggleProtectFolder}
                      onSetPairChoice={handleSetPairChoice}
                      onToggleExpandPair={(pairKey) =>
                        setExpandedPairs((prev) => ({
                          ...prev,
                          [pairKey]: !prev[pairKey],
                        }))
                      }
                      onOpenPreview={handleOpenPreview}
                      renderThumbnail={renderThumbnail}
                    />
                  ) : null}

                  {activeTab === 'manual' ? (
                    <DuplicateManualSection
                      plan={plan}
                      manualFilter={manualFilter}
                      manualGroupsSplit={manualGroupsSplit}
                      visibleManualItems={visibleManualItems}
                      videoDurationByMemberId={videoDurationByMemberId}
                      onChangeManualFilter={setManualFilter}
                      onGoCleanupAlreadyOneStar={handleGoCleanupAlreadyOneStar}
                      onRestoreSkippedGroup={handleRestoreSkippedGroup}
                      onSkipManualGroup={handleSkipManualGroup}
                      onOpenCompare={handleOpenCompare}
                      onOpenPreview={handleOpenPreview}
                      onToggleManualMember={handleToggleManualMember}
                      renderThumbnail={renderThumbnail}
                    />
                  ) : null}
                </>
              ) : null}
            </ScrollView>

            {analysis && totals ? (
              <DuplicateStickyFooter
                totals={totals}
                manualGroupsSplit={manualGroupsSplit}
                scanning={scanning}
                bottomInset={insets.bottom}
                onProceedConfirmMark={() => setStage('confirm_mark')}
                onGoCleanupAlreadyOneStar={handleGoCleanupAlreadyOneStar}
              />
            ) : null}
          </>
        ) : null}
      </View>
    </Modal>
  );
}
