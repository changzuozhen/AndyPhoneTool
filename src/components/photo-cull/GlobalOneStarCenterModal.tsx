/**
 * 全局 1★ 清理中心（DSM 7.2+ / Synology Photos 1.9+）：
 * - 并发直查个人空间（SYNO.Foto.Browse.Item）与共享空间（SYNO.FotoTeam.Browse.Item）list_with_filter（rating=[1]）；
 * - 按目录分组展示，并在后台按 folder_id 回查同词干副文件（.JPG / .ARW / .MP4 / M01.XML）及各自星级；
 * - 分层保护：
 *   - 命中 starOnlyGuard=true 预设目录的组默认打保护盾标、全选跳过，支持显式开关解锁；
 *   - 副文件 0★ 橙色提醒默认可勾；副文件 2★–5★ 红色高危提醒默认不勾（手动勾仍可整组连带删）；
 *   - 排除本机 syno_pending_v2 中已改出 1★ 的草稿，并提示先同步星标；
 * - 单一原生 Modal 状态切换（列表 ↔ 二次确认弹窗 ↔ 大图核对舞台），避免 iOS 多层 Modal 叠放异常。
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
  Switch,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  CullAuditStageModal,
  type RetagTarget,
} from '@/components/photo-cull/CullAuditStageModal';
import { NasOneStarCleanupModal } from '@/components/photo-cull/NasOneStarCleanupModal';
import { InfoBadge, NoticeBanner } from '@/components/ui';
import { AppTheme, DesignTokens } from '@/constants/theme';
import { logActionEvent } from '@/lib/diagnostics/appLogger';
import {
  buildNasCleanupManifest,
  formatCompactSize,
  groupSynologyStemAssets,
  normalizePhotoStem,
  type AnnotatedReviewEntry,
} from '@/lib/photo-cull/cullEngine';
import {
  buildGlobalOneStarEntries,
  computeGlobalOneStarSelection,
  excludePendingOverriddenOneStar,
  expandOneStarGroupMembers,
  groupGlobalOneStarByFolder,
  type GlobalOneStarEntry,
} from '@/lib/photo-cull/globalOneStarCleanupLogic';
import {
  deleteNasPhotoGroups,
  fetchGlobalOneStarRawItems,
  fetchNasFolderRawItemsForExpansion,
  getCurrentFotoUserId,
  resolveNasFolderPathsMap,
  updateNasPhotoRatings,
  type DeleteNasPhotoGroupsResult,
} from '@/lib/photo-cull/nasPhotosProvider';
import type {
  CameraReviewPreset,
  CullAsset,
  NasCleanupGroupItem,
  PendingMutation,
  SynologyPhotosSpace,
  SynologyRawItem,
} from '@/lib/photo-cull/types';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import { formatBytes } from '@/lib/synology/formEncoding';
import {
  trySilentRelogin,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';

type SpaceTab = 'all' | 'personal' | 'shared';

interface SpaceFetchStatus {
  loading: boolean;
  count: number;
  serverTotalCount: number | null;
  truncated: boolean;
  filteredOutMismatchCount: number;
  durationMs: number;
  error: string | null;
}

const EMPTY_SPACE_STATUS: SpaceFetchStatus = {
  loading: false,
  count: 0,
  serverTotalCount: null,
  truncated: false,
  filteredOutMismatchCount: 0,
  durationMs: 0,
  error: null,
};

export interface GlobalOneStarCenterModalProps {
  visible: boolean;
  nasCfg: NasServerConfig;
  fotoSid: string | null;
  presets: readonly CameraReviewPreset[];
  pendingMutations: Record<string, PendingMutation>;
  mapAssetUri: (asset: CullAsset) => CullAsset;
  onRequestThumbs: (assets: CullAsset[]) => void;
  onRequestPreview?: (assets: CullAsset[]) => void;
  onFotoSidRefreshed?: (sid: string) => void;
  onOtpRequired?: (message: string) => void;
  onOpenNasLogin: () => void;
  onOpenPendingReview?: () => void;
  onAssetsDeleted?: (
    deletedIds: string[],
    deletedFileCount: number,
    freedBytes: number,
  ) => void;
  onAssetRatingUpdated?: (asset: CullAsset, nextRating: number) => void;
  onSummaryUpdate?: (summary: { groupCount: number; updatedAt: number }) => void;
  onClose: () => void;
}

export function GlobalOneStarCenterModal({
  visible,
  nasCfg,
  fotoSid,
  presets,
  pendingMutations,
  mapAssetUri,
  onRequestThumbs,
  onRequestPreview,
  onFotoSidRefreshed,
  onOtpRequired,
  onOpenNasLogin,
  onOpenPendingReview,
  onAssetsDeleted,
  onAssetRatingUpdated,
  onSummaryUpdate,
  onClose,
}: GlobalOneStarCenterModalProps) {
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();

  const [spaceTab, setSpaceTab] = useState<SpaceTab>('all');
  const [includeProtected, setIncludeProtected] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resolvingPaths, setResolvingPaths] = useState(false);
  const [expandingStatus, setExpandingStatus] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [currentUserId, setCurrentUserId] = useState<number | null>(null);

  const [personalStatus, setPersonalStatus] = useState<SpaceFetchStatus>(EMPTY_SPACE_STATUS);
  const [sharedStatus, setSharedStatus] = useState<SpaceFetchStatus>(EMPTY_SPACE_STATUS);

  const [assets, setAssets] = useState<CullAsset[]>([]);
  const [spaceByAssetId, setSpaceByAssetId] = useState<Map<string, SynologyPhotosSpace>>(
    () => new Map(),
  );
  const [folderPathBySpaceAndId, setFolderPathBySpaceAndId] = useState<Map<string, string>>(
    () => new Map(),
  );
  const [expandedAssetIds, setExpandedAssetIds] = useState<Set<string>>(() => new Set());
  const [selectedMap, setSelectedMap] = useState<Record<string, boolean>>({});
  const [retagBusyId, setRetagBusyId] = useState<string | null>(null);
  const [inlineNotice, setInlineNotice] = useState<{
    tone: 'success' | 'warm' | 'danger';
    text: string;
  } | null>(null);

  // 子阶段切换：避免 iOS 叠放 3 层原生 Modal
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmCandidates, setConfirmCandidates] = useState<CullAsset[]>([]);
  const [confirmUnselectedIds, setConfirmUnselectedIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [cleanupProgress, setCleanupProgress] = useState<{
    done: number;
    total: number;
    currentTitle: string;
  } | null>(null);
  const [lastCleanupResult, setLastCleanupResult] =
    useState<DeleteNasPhotoGroupsResult | null>(null);
  const abortCleanupRef = useRef<{ aborted: boolean }>({ aborted: false });

  const [previewAssetId, setPreviewAssetId] = useState<string | null>(null);
  const [previewReturnToConfirm, setPreviewReturnToConfirm] = useState(false);

  const fetchEpochRef = useRef(0);
  const seedRawBySpaceFolderRef = useRef<Map<string, SynologyRawItem[]>>(new Map());
  const folderRawCacheRef = useRef<Map<string, SynologyRawItem[]>>(new Map());
  const sidRef = useRef<string | null>(fotoSid);
  sidRef.current = fotoSid;

  const ensureRelogin = useCallback(async (): Promise<string | null> => {
    const relogin = await trySilentRelogin(nasCfg, 'Foto');
    if (relogin.ok) {
      sidRef.current = relogin.sid;
      onFotoSidRefreshed?.(relogin.sid);
      return relogin.sid;
    }
    if (relogin.reason === 'two_factor_required') {
      onOtpRequired?.(
        relogin.deviceTokenExpired
          ? '此设备的可信状态已失效，请输入 6 位验证码后重试'
          : '相册会话已过期，请输入 6 位验证码后重试',
      );
    }
    return null;
  }, [nasCfg, onFotoSidRefreshed, onOtpRequired]);

  const applyExpandedFolder = useCallback(
    (
      epoch: number,
      space: SynologyPhotosSpace,
      folderId: number,
      folderPath: string,
      seeds: SynologyRawItem[],
      folderItems: SynologyRawItem[],
    ) => {
      if (epoch !== fetchEpochRef.current) return;
      const seedIds = new Set(seeds.map((s) => s.id));
      const expandedGroups = expandOneStarGroupMembers({
        seedItems: seeds,
        folderRawItems: folderItems,
        space,
        folderPath,
        normalizeStem: normalizePhotoStem,
        groupAssets: groupSynologyStemAssets,
      });
      if (expandedGroups.length === 0) return;

      const expandedIds = expandedGroups.map((g) => g.id);
      setAssets((prev) => {
        const kept = prev.filter((a) => {
          if (a.folderId !== folderId) return true;
          const matchesSeed = (a.synologyItemIds ?? []).some((id) => seedIds.has(id));
          return !matchesSeed;
        });
        return [...kept, ...expandedGroups].sort((a, b) => b.createdAt - a.createdAt);
      });
      setSpaceByAssetId((prev) => {
        const next = new Map(prev);
        for (const id of expandedIds) next.set(id, space);
        return next;
      });
      setExpandedAssetIds((prev) => {
        const next = new Set(prev);
        for (const id of expandedIds) next.add(id);
        return next;
      });
    },
    [],
  );

  const loadGlobalOneStar = useCallback(async () => {
    const activeSid = sidRef.current;
    if (!nasCfg.host.trim() || !activeSid) {
      setInlineNotice({ tone: 'warm', text: 'NAS 会话未就绪，请先连接群晖 NAS。' });
      return;
    }

    const epoch = fetchEpochRef.current + 1;
    fetchEpochRef.current = epoch;
    folderRawCacheRef.current.clear();
    seedRawBySpaceFolderRef.current.clear();

    setLoading(true);
    setResolvingPaths(false);
    setExpandingStatus(null);
    setInlineNotice(null);
    setPersonalStatus({ ...EMPTY_SPACE_STATUS, loading: true });
    setSharedStatus({ ...EMPTY_SPACE_STATUS, loading: true });
    setExpandedAssetIds(new Set());
    setSelectedMap({});

    try {
      const [personalRes, sharedRes, uid] = await Promise.all([
        fetchGlobalOneStarRawItems(nasCfg, activeSid, 'personal', {
          onSessionExpiredRelogin: ensureRelogin,
        }),
        fetchGlobalOneStarRawItems(nasCfg, activeSid, 'shared', {
          onSessionExpiredRelogin: ensureRelogin,
        }),
        getCurrentFotoUserId(nasCfg, activeSid),
      ]);
      if (epoch !== fetchEpochRef.current) return;

      const latestSid = personalRes.refreshedSid ?? sharedRes.refreshedSid ?? activeSid;
      if (latestSid !== activeSid) {
        sidRef.current = latestSid;
        onFotoSidRefreshed?.(latestSid);
      }
      setCurrentUserId(uid);

      const personalGrouped = groupSynologyStemAssets(personalRes.rawItems, {
        space: 'personal',
        enableStemGrouping: true,
      });
      const sharedGrouped = groupSynologyStemAssets(sharedRes.rawItems, {
        space: 'shared',
        enableStemGrouping: true,
      });

      const nextSpaceMap = new Map<string, SynologyPhotosSpace>();
      for (const a of personalGrouped) nextSpaceMap.set(a.id, 'personal');
      for (const a of sharedGrouped) nextSpaceMap.set(a.id, 'shared');

      const merged = [...personalGrouped, ...sharedGrouped].sort(
        (a, b) => b.createdAt - a.createdAt,
      );

      setPersonalStatus({
        loading: false,
        count: personalGrouped.length,
        serverTotalCount: personalRes.serverTotalCount,
        truncated: personalRes.truncated,
        filteredOutMismatchCount: personalRes.filteredOutMismatchCount,
        durationMs: personalRes.durationMs,
        error: personalRes.error ?? null,
      });
      setSharedStatus({
        loading: false,
        count: sharedGrouped.length,
        serverTotalCount: sharedRes.serverTotalCount,
        truncated: sharedRes.truncated,
        filteredOutMismatchCount: sharedRes.filteredOutMismatchCount,
        durationMs: sharedRes.durationMs,
        error: sharedRes.error ?? null,
      });

      setAssets(merged);
      setSpaceByAssetId(nextSpaceMap);
      // 列表主查询已返回，立即停止顶栏转圈；后续目录路径解析与副文件回查在后台轻量提示进行
      setLoading(false);
      onSummaryUpdate?.({ groupCount: merged.length, updatedAt: Date.now() });
      if (merged.length > 0) {
        onRequestThumbs(merged.slice(0, 48));
      }

      logActionEvent(
        'cull.nas.global_one_star_loaded',
        `全局 1★ 加载完成：个人 ${personalGrouped.length} 组 · 共享 ${sharedGrouped.length} 组`,
        {
          meta: {
            personalCount: personalGrouped.length,
            sharedCount: sharedGrouped.length,
            personalMs: personalRes.durationMs,
            sharedMs: sharedRes.durationMs,
            personalErr: personalRes.errorCode ?? null,
            sharedErr: sharedRes.errorCode ?? null,
          },
        },
      );

      // 解析可读目录路径（个人与共享并行浅层 BFS）
      const personalFolderIds = new Set(
        personalRes.rawItems
          .map((it) => it.folderId)
          .filter((id): id is number => typeof id === 'number' && id > 0),
      );
      const sharedFolderIds = new Set(
        sharedRes.rawItems
          .map((it) => it.folderId)
          .filter((id): id is number => typeof id === 'number' && id > 0),
      );

      if (personalFolderIds.size > 0 || sharedFolderIds.size > 0) {
        setResolvingPaths(true);
      }
      const [personalPaths, sharedPaths] = await Promise.all([
        resolveNasFolderPathsMap(nasCfg, latestSid, 'personal', personalFolderIds),
        resolveNasFolderPathsMap(nasCfg, latestSid, 'shared', sharedFolderIds),
      ]);
      if (epoch !== fetchEpochRef.current) return;

      const combinedPaths = new Map<string, string>();
      for (const [id, path] of personalPaths.entries()) combinedPaths.set(`personal:${id}`, path);
      for (const [id, path] of sharedPaths.entries()) combinedPaths.set(`shared:${id}`, path);
      setFolderPathBySpaceAndId(combinedPaths);
      setResolvingPaths(false);

      // 后台按 folder_id 回查同词干全部成员及各自星级（最多 2 并发，每目录只拉一次）
      const folderSeeds = new Map<
        string,
        { space: SynologyPhotosSpace; folderId: number; seeds: SynologyRawItem[] }
      >();
      const pushSeed = (space: SynologyPhotosSpace, items: SynologyRawItem[]) => {
        for (const it of items) {
          if (typeof it.folderId !== 'number' || it.folderId <= 0) continue;
          const k = `${space}:${it.folderId}`;
          let entry = folderSeeds.get(k);
          if (!entry) {
            entry = { space, folderId: it.folderId, seeds: [] };
            folderSeeds.set(k, entry);
          }
          entry.seeds.push(it);
        }
      };
      pushSeed('personal', personalRes.rawItems);
      pushSeed('shared', sharedRes.rawItems);
      for (const [k, v] of folderSeeds.entries()) {
        seedRawBySpaceFolderRef.current.set(k, v.seeds);
      }

      const tasks = [...folderSeeds.values()];
      if (tasks.length === 0) return;

      setExpandingStatus({ done: 0, total: tasks.length });
      let doneCount = 0;
      let cursor = 0;
      const runWorker = async () => {
        while (cursor < tasks.length && epoch === fetchEpochRef.current) {
          const idx = cursor;
          cursor += 1;
          const task = tasks[idx];
          const cacheKey = `${task.space}:${task.folderId}`;
          try {
            const folderItems = await fetchNasFolderRawItemsForExpansion(
              nasCfg,
              sidRef.current ?? latestSid,
              task.space,
              task.folderId,
            );
            if (epoch !== fetchEpochRef.current) return;
            folderRawCacheRef.current.set(cacheKey, folderItems);
            const pathLabel =
              combinedPaths.get(cacheKey) ?? `目录 #${task.folderId}`;
            applyExpandedFolder(
              epoch,
              task.space,
              task.folderId,
              pathLabel,
              task.seeds,
              folderItems,
            );
          } catch {
            // 单目录回查失败保留种子项，不阻塞其他目录
          } finally {
            doneCount += 1;
            if (epoch === fetchEpochRef.current) {
              setExpandingStatus({ done: doneCount, total: tasks.length });
            }
          }
        }
      };

      await Promise.all([runWorker(), runWorker()]);
      if (epoch === fetchEpochRef.current) {
        setExpandingStatus(null);
      }
    } finally {
      if (epoch === fetchEpochRef.current) {
        setLoading(false);
        setResolvingPaths(false);
      }
    }
  }, [
    applyExpandedFolder,
    ensureRelogin,
    nasCfg,
    onFotoSidRefreshed,
    onRequestThumbs,
    onSummaryUpdate,
  ]);

  const didAutoLoadForOpenRef = useRef(false);
  useEffect(() => {
    if (!visible) {
      didAutoLoadForOpenRef.current = false;
      setConfirmOpen(false);
      setPreviewAssetId(null);
      setPreviewReturnToConfirm(false);
      return;
    }
    if (!didAutoLoadForOpenRef.current && fotoSid && nasCfg.host.trim()) {
      didAutoLoadForOpenRef.current = true;
      void loadGlobalOneStar();
    }
  }, [fotoSid, loadGlobalOneStar, nasCfg.host, visible]);

  // 排除本机未同步草稿中已改出 1★ 的条目
  const pendingSplit = useMemo(
    () => excludePendingOverriddenOneStar(assets, pendingMutations),
    [assets, pendingMutations],
  );

  const allEntries = useMemo(
    () =>
      buildGlobalOneStarEntries({
        assets: pendingSplit.eligibleAssets,
        spaceByAssetId,
        folderPathBySpaceAndId,
        expandedAssetIds,
        presets,
        currentUserId,
      }),
    [
      currentUserId,
      expandedAssetIds,
      folderPathBySpaceAndId,
      pendingSplit.eligibleAssets,
      presets,
      spaceByAssetId,
    ],
  );

  const visibleEntries = useMemo(() => {
    if (spaceTab === 'all') return allEntries;
    return allEntries.filter((e) => e.space === spaceTab);
  }, [allEntries, spaceTab]);

  const folderGroups = useMemo(
    () => groupGlobalOneStarByFolder(visibleEntries),
    [visibleEntries],
  );

  // 初始化新出现的条目勾选状态（默认排除受保护目录与 2★–5★ 冲突组）
  useEffect(() => {
    setSelectedMap((prev) => {
      let changed = false;
      const next: Record<string, boolean> = {};
      for (const e of allEntries) {
        if (e.asset.id in prev) {
          next[e.asset.id] = prev[e.asset.id];
        } else {
          next[e.asset.id] = e.defaultSelected;
          changed = true;
        }
      }
      if (Object.keys(prev).length !== Object.keys(next).length) changed = true;
      return changed ? next : prev;
    });
  }, [allEntries]);

  const selectionSummary = useMemo(
    () =>
      computeGlobalOneStarSelection(visibleEntries, selectedMap, {
        includeProtectedPresets: includeProtected,
        buildManifest: buildNasCleanupManifest,
      }),
    [includeProtected, selectedMap, visibleEntries],
  );

  const totalStats = useMemo(() => {
    let files = 0;
    let bytes = 0;
    let zeroConflict = 0;
    let highConflict = 0;
    let personalCount = 0;
    let sharedCount = 0;
    for (const e of allEntries) {
      files += e.fileCount;
      bytes += e.totalBytes;
      if (e.siblingConflict === 'zero_star') zeroConflict += 1;
      if (e.siblingConflict === 'high_star') highConflict += 1;
      if (e.space === 'personal') personalCount += 1;
      else sharedCount += 1;
    }
    return {
      groups: allEntries.length,
      files,
      bytes,
      zeroConflict,
      highConflict,
      personalCount,
      sharedCount,
    };
  }, [allEntries]);

  const conflictMetaByAssetId = useMemo(() => {
    const record: Record<
      string,
      {
        conflict: 'none' | 'zero_star' | 'high_star';
        detail: string | null;
        isOtherOwner: boolean;
        space: SynologyPhotosSpace;
      }
    > = {};
    for (const e of allEntries) {
      record[e.asset.id] = {
        conflict: e.siblingConflict,
        detail: e.conflictDetail,
        isOtherOwner: e.isOtherOwner,
        space: e.space,
      };
    }
    return record;
  }, [allEntries]);

  const toggleEntry = (entry: GlobalOneStarEntry) => {
    if (cleanupBusy) return;
    if (entry.protectedByPresetName && !includeProtected) {
      setInlineNotice({
        tone: 'warm',
        text: `「${entry.folderPath}」受预设「${entry.protectedByPresetName}」保护，请先打开上方「包含受保护目录」开关后再勾选。`,
      });
      return;
    }
    setSelectedMap((prev) => ({
      ...prev,
      [entry.asset.id]: !prev[entry.asset.id],
    }));
  };

  const toggleFolderAll = (folderEntries: GlobalOneStarEntry[]) => {
    if (cleanupBusy) return;
    const eligibles = folderEntries.filter((e) =>
      e.protectedByPresetName && !includeProtected ? false : true,
    );
    if (eligibles.length === 0) {
      setInlineNotice({
        tone: 'warm',
        text: '此目录受预设保护，请先开启上方「包含受保护目录」开关。',
      });
      return;
    }
    const nonHigh = eligibles.filter((e) => e.siblingConflict !== 'high_star');
    const targetList = nonHigh.length > 0 ? nonHigh : eligibles;
    const allChecked = targetList.every((e) => Boolean(selectedMap[e.asset.id]));
    setSelectedMap((prev) => {
      const next = { ...prev };
      for (const e of targetList) {
        next[e.asset.id] = !allChecked;
      }
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (cleanupBusy) return;
    const nextVal = !selectionSummary.allSelectableChecked;
    setSelectedMap((prev) => {
      const next = { ...prev };
      for (const id of selectionSummary.selectableIds) {
        next[id] = nextVal;
      }
      return next;
    });
  };

  const handleOpenConfirm = () => {
    if (selectionSummary.selectedEntries.length === 0) return;
    if (Platform.OS !== 'web') {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    }
    const chosenAssets = selectionSummary.selectedEntries.map((e) => e.asset);
    setConfirmCandidates(chosenAssets);
    // 用户在中心里已显式勾选的组保持默认勾选；仅未显式勾选过的冲突组保持未选
    setConfirmUnselectedIds(new Set());
    setLastCleanupResult(null);
    setPreviewReturnToConfirm(false);
    setConfirmOpen(true);
    onRequestThumbs(chosenAssets.slice(0, 36));
  };

  const handleExecuteCleanup = useCallback(
    async (groups: NasCleanupGroupItem[]) => {
      if (groups.length === 0) return;
      const activeSid = sidRef.current;
      if (!activeSid || !nasCfg.host.trim()) {
        setInlineNotice({ tone: 'danger', text: 'NAS 会话未就绪，请先重新登录群晖 NAS。' });
        return;
      }
      abortCleanupRef.current = { aborted: false };
      setCleanupBusy(true);
      setCleanupProgress({ done: 0, total: groups.length, currentTitle: groups[0].title });
      try {
        const res = await deleteNasPhotoGroups(nasCfg, activeSid, groups, {
          onSessionExpiredRelogin: ensureRelogin,
          abortSignal: abortCleanupRef.current,
          onProgress: (info) => setCleanupProgress(info),
        });
        if (res.refreshedSid) {
          sidRef.current = res.refreshedSid;
          onFotoSidRefreshed?.(res.refreshedSid);
        }
        setLastCleanupResult(res);

        if (res.succeededAssetIds.length > 0) {
          const removedSet = new Set(res.succeededAssetIds);
          setAssets((prev) => prev.filter((a) => !removedSet.has(a.id)));
          setConfirmCandidates((prev) => prev.filter((a) => !removedSet.has(a.id)));
          setSelectedMap((prev) => {
            const next = { ...prev };
            for (const id of removedSet) delete next[id];
            return next;
          });
          onAssetsDeleted?.(
            res.succeededAssetIds,
            res.succeededFileCount,
            res.freedBytes,
          );
          setInlineNotice({
            tone: res.failedCount > 0 || res.aborted ? 'warm' : 'success',
            text: `已清理 ${res.succeededCount} 组（${res.succeededFileCount} 个文件），释放 ${formatBytes(res.freedBytes)}${res.aborted ? ' · 已中止剩余项' : ''}${res.failedCount > 0 ? ` · 失败 ${res.failedCount} 组` : ''}`,
          });
        }
        logActionEvent(
          'cull.nas.global_cleanup_done',
          `全局 1★ 清理：成功 ${res.succeededCount} 组 / ${res.succeededFileCount} 文件，失败 ${res.failedCount} 组${res.aborted ? '（已中止）' : ''}`,
          {
            level: res.failedCount > 0 ? 'warn' : 'info',
            meta: {
              succeededCount: res.succeededCount,
              succeededFileCount: res.succeededFileCount,
              freedBytes: res.freedBytes,
              failedCount: res.failedCount,
              aborted: Boolean(res.aborted),
            },
          },
        );
        if (Platform.OS !== 'web') {
          void Haptics.notificationAsync(
            res.failedCount > 0
              ? Haptics.NotificationFeedbackType.Warning
              : Haptics.NotificationFeedbackType.Success,
          ).catch(() => {});
        }
      } finally {
        setCleanupBusy(false);
        setCleanupProgress(null);
      }
    },
    [ensureRelogin, nasCfg, onAssetsDeleted, onFotoSidRefreshed],
  );

  const handleDirectRetag = useCallback(
    async (asset: CullAsset, nextRating: 0 | 1 | 3 | 4 | 5) => {
      const activeSid = sidRef.current;
      if (!activeSid || !nasCfg.host.trim()) {
        setInlineNotice({ tone: 'danger', text: 'NAS 会话未就绪，请先登录。' });
        return;
      }
      const space =
        spaceByAssetId.get(asset.id) ??
        (asset.id.startsWith('syno:personal:') ? 'personal' : 'shared');
      const itemIds = asset.synologyItemIds ?? [];
      if (itemIds.length === 0) return;

      setRetagBusyId(asset.id);
      try {
        const res = await updateNasPhotoRatings(
          nasCfg,
          activeSid,
          [{ assetId: asset.id, space, itemIds, rating: nextRating }],
          {
            defaultSpace: space,
            onSessionExpiredRelogin: ensureRelogin,
          },
        );
        if (res.refreshedSid) {
          sidRef.current = res.refreshedSid;
          onFotoSidRefreshed?.(res.refreshedSid);
        }
        if (res.succeededCount > 0) {
          if (Platform.OS !== 'web') {
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
          }
          if (nextRating !== 1) {
            setAssets((prev) => prev.filter((a) => a.id !== asset.id));
            setConfirmCandidates((prev) => prev.filter((a) => a.id !== asset.id));
            setSelectedMap((prev) => {
              const next = { ...prev };
              delete next[asset.id];
              return next;
            });
            setInlineNotice({
              tone: 'success',
              text: `已将「${asset.groupStem || asset.filename}」改标为 ${nextRating === 0 ? '0★ 未标星' : `${nextRating}★`} 并移出清理清单`,
            });
          }
          onAssetRatingUpdated?.(asset, nextRating);
        } else {
          setInlineNotice({
            tone: 'danger',
            text: `改标失败：${asset.groupStem || asset.filename}`,
          });
        }
      } finally {
        setRetagBusyId(null);
      }
    },
    [ensureRelogin, nasCfg, onAssetRatingUpdated, onFotoSidRefreshed, spaceByAssetId],
  );

  // 大图核对舞台 entries
  const auditEntries = useMemo<AnnotatedReviewEntry[]>(() => {
    const sourceList = previewReturnToConfirm
      ? confirmCandidates
      : visibleEntries.map((e) => e.asset);
    return sourceList.map((asset) => ({
      assetId: asset.id,
      asset,
      decision: 'trash',
      starRating: 1,
      isPendingSync: false,
      isCloudSynced: true,
      updatedAt: asset.createdAt,
    }));
  }, [confirmCandidates, previewReturnToConfirm, visibleEntries]);

  const handleAuditRetag = useCallback(
    (entry: AnnotatedReviewEntry, target: RetagTarget) => {
      if (target.kind !== 'nas_star') return;
      void handleDirectRetag(entry.asset, target.starRating);
      if (target.starRating !== 1) {
        setPreviewAssetId(null);
      }
    },
    [handleDirectRetag],
  );

  // 打开大图核对时按需拉取当前及相邻条目的 size=xl 高清预览
  useEffect(() => {
    if (!visible || !previewAssetId || !onRequestPreview) return;
    const idx = auditEntries.findIndex((e) => e.assetId === previewAssetId);
    if (idx < 0) return;
    const targets: CullAsset[] = [auditEntries[idx].asset];
    if (idx > 0) targets.push(auditEntries[idx - 1].asset);
    if (idx + 1 < auditEntries.length) targets.push(auditEntries[idx + 1].asset);
    onRequestPreview(targets);
  }, [auditEntries, onRequestPreview, previewAssetId, visible]);

  const hasAnyError = Boolean(personalStatus.error || sharedStatus.error);
  const notConnected = !fotoSid || !nasCfg.host.trim();

  // 更新父级计数缓存
  useEffect(() => {
    if (!loading && !notConnected) {
      onSummaryUpdate?.({ groupCount: allEntries.length, updatedAt: Date.now() });
    }
  }, [allEntries.length, loading, notConnected, onSummaryUpdate]);

  return (
    <>
      <Modal
        visible={visible && !confirmOpen && !previewAssetId}
        transparent
        animationType="slide"
        onRequestClose={onClose}
      >
        <View style={[styles.backdrop, layout.isWide && styles.backdropWide]}>
          <View
            style={[
              styles.sheet,
              layout.isWide && styles.sheetWide,
              {
                marginBottom: layout.isWide ? Math.max(insets.bottom, 16) : 0,
                paddingTop: layout.isWide ? 18 : Math.max(insets.top + 8, 16),
                paddingBottom: layout.isWide ? 18 : Math.max(insets.bottom + 14, 18),
              },
            ]}
          >
            {/* 顶栏 */}
            <View style={styles.header}>
              <View style={styles.headerTitleCol}>
                <View style={styles.headerTitleRow}>
                  <View style={styles.headerIconBadge}>
                    <Ionicons name="trash-bin-outline" size={16} color={AppTheme.danger} />
                  </View>
                  <Text style={styles.title}>全局 1★ 清理中心</Text>
                </View>
                <Text style={styles.subtitle}>
                  直查个人与共享空间 rating=1 · 按目录分组 · 二次确认后删除
                </Text>
              </View>
              <View style={styles.headerActions}>
                <Pressable
                  onPress={() => void loadGlobalOneStar()}
                  disabled={loading || cleanupBusy || notConnected}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="刷新全局 1★ 列表"
                  style={[styles.iconBtn, (loading || notConnected) && { opacity: 0.45 }]}
                >
                  {loading ? (
                    <ActivityIndicator size="small" color={AppTheme.accentWarm} />
                  ) : (
                    <Ionicons name="refresh" size={18} color={AppTheme.accentWarm} />
                  )}
                </Pressable>
                <Pressable
                  onPress={onClose}
                  disabled={cleanupBusy}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="关闭全局 1★ 清理中心"
                  style={[styles.iconBtn, cleanupBusy && { opacity: 0.45 }]}
                >
                  <Ionicons name="close" size={20} color={AppTheme.textSecondary} />
                </Pressable>
              </View>
            </View>

            {notConnected ? (
              <View style={styles.emptyState}>
                <Ionicons name="cloud-offline-outline" size={38} color={AppTheme.textSecondary} />
                <Text style={styles.emptyTitle}>尚未连接群晖 NAS</Text>
                <Text style={styles.emptyDesc}>
                  登录 Synology Photos 后即可跨空间直查所有 1★ 淘汰照片。
                </Text>
                <Pressable
                  onPress={() => {
                    onClose();
                    onOpenNasLogin();
                  }}
                  style={styles.loginBtn}
                >
                  <Text style={styles.loginBtnText}>前往连接 NAS</Text>
                </Pressable>
              </View>
            ) : (
              <>
                {/* 汇总统计条 */}
                <View style={styles.summaryCard}>
                  <View style={styles.summaryMetric}>
                    <Text style={styles.summaryValue}>{totalStats.groups}</Text>
                    <Text style={styles.summaryLabel}>待清理组数</Text>
                  </View>
                  <View style={styles.summarySep} />
                  <View style={styles.summaryMetric}>
                    <Text style={styles.summaryValue}>{totalStats.files}</Text>
                    <Text style={styles.summaryLabel}>原文件总数</Text>
                  </View>
                  <View style={styles.summarySep} />
                  <View style={styles.summaryMetric}>
                    <Text style={[styles.summaryValue, { color: AppTheme.danger }]}>
                      {formatBytes(totalStats.bytes)}
                    </Text>
                    <Text style={styles.summaryLabel}>预计释放空间</Text>
                  </View>
                </View>

                {/* 空间筛选胶囊 */}
                <View style={styles.tabRow}>
                  {(
                    [
                      { id: 'all' as const, label: `全部 (${totalStats.groups})` },
                      {
                        id: 'personal' as const,
                        label: `个人空间 (${personalStatus.loading ? '…' : totalStats.personalCount})`,
                      },
                      {
                        id: 'shared' as const,
                        label: `共享空间 (${sharedStatus.loading ? '…' : totalStats.sharedCount})`,
                      },
                    ] as const
                  ).map((tab) => {
                    const active = spaceTab === tab.id;
                    return (
                      <Pressable
                        key={tab.id}
                        onPress={() => setSpaceTab(tab.id)}
                        style={[styles.tabPill, active && styles.tabPillActive]}
                      >
                        <Text
                          style={[
                            styles.tabPillText,
                            active && { color: AppTheme.accentWarm, fontWeight: '800' },
                          ]}
                        >
                          {tab.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                {/* 通知与状态提示区 */}
                {inlineNotice ? (
                  <NoticeBanner tone={inlineNotice.tone} message={inlineNotice.text} />
                ) : null}

                {hasAnyError ? (
                  <NoticeBanner
                    tone="warm"
                    message={[
                      personalStatus.error ? `个人空间：${personalStatus.error}` : null,
                      sharedStatus.error ? `共享空间：${sharedStatus.error}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  />
                ) : null}

                {personalStatus.truncated || sharedStatus.truncated ? (
                  <NoticeBanner
                    tone="warm"
                    message="当前 1★ 数量超出单次拉取上限（2000 张），清理完当前批次后点刷新继续。"
                  />
                ) : null}

                {pendingSplit.overriddenCount > 0 || pendingSplit.localOneStarDraftCount > 0 ? (
                  <View style={styles.pendingNoticeRow}>
                    <Ionicons
                      name="information-circle-outline"
                      size={15}
                      color={AppTheme.accentWarm}
                    />
                    <Text style={styles.pendingNoticeText}>
                      {pendingSplit.overriddenCount > 0
                        ? `已排除 ${pendingSplit.overriddenCount} 组本机待改标草稿`
                        : ''}
                      {pendingSplit.overriddenCount > 0 && pendingSplit.localOneStarDraftCount > 0
                        ? ' · '
                        : ''}
                      {pendingSplit.localOneStarDraftCount > 0
                        ? `另有 ${pendingSplit.localOneStarDraftCount} 组本机 1★ 尚未同步`
                        : ''}
                    </Text>
                    {onOpenPendingReview ? (
                      <Pressable
                        onPress={() => {
                          onClose();
                          onOpenPendingReview();
                        }}
                        hitSlop={6}
                      >
                        <Text style={styles.pendingNoticeLink}>去同步</Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}

                {resolvingPaths ? (
                  <View style={styles.expandingRow}>
                    <ActivityIndicator size="small" color={AppTheme.accent} />
                    <Text style={styles.expandingText}>
                      正在后台解析目录路径…
                    </Text>
                  </View>
                ) : expandingStatus ? (
                  <View style={styles.expandingRow}>
                    <ActivityIndicator size="small" color={AppTheme.accent} />
                    <Text style={styles.expandingText}>
                      正在核对同目录副文件与星级冲突（{expandingStatus.done}/{expandingStatus.total} 个目录）…
                    </Text>
                  </View>
                ) : null}

                {selectionSummary.protectedCount > 0 ? (
                  <View style={styles.guardToggleRow}>
                    <Ionicons name="shield-checkmark-outline" size={16} color={AppTheme.success} />
                    <Text style={styles.guardToggleLabel}>
                      包含受预设保护目录（{selectionSummary.protectedCount} 组）
                    </Text>
                    <Switch
                      value={includeProtected}
                      onValueChange={setIncludeProtected}
                      trackColor={{ false: '#2A2F3D', true: AppTheme.success }}
                    />
                  </View>
                ) : null}

                {/* 按目录分组列表 */}
                <ScrollView style={styles.listScroll} contentContainerStyle={styles.listContent}>
                  {loading && allEntries.length === 0 ? (
                    <View style={styles.emptyState}>
                      <ActivityIndicator size="large" color={AppTheme.accentWarm} />
                      <Text style={styles.emptyDesc}>正在并发查询个人空间与共享空间 1★ 照片…</Text>
                    </View>
                  ) : folderGroups.length === 0 ? (
                    <View style={styles.emptyState}>
                      <Ionicons name="checkmark-done-circle" size={40} color={AppTheme.success} />
                      <Text style={styles.emptyTitle}>当前无待清理 1★ 照片</Text>
                      <Text style={styles.emptyDesc}>
                        {spaceTab === 'shared'
                          ? sharedStatus.serverTotalCount === 0
                            ? '共享空间当前为空或没有 1★ 照片'
                            : '共享空间内暂无 1★ 条目'
                          : '服务端直查返回 0 组已确认 1★ 淘汰照片'}
                      </Text>
                    </View>
                  ) : (
                    folderGroups.map((folder) => {
                      const folderAllChecked = folder.entries.every((e) =>
                        Boolean(selectedMap[e.asset.id]),
                      );
                      return (
                        <View key={folder.key} style={styles.folderSection}>
                          <View style={styles.folderHeader}>
                            <View style={styles.folderHeaderLeft}>
                              <InfoBadge
                                label={folder.space === 'personal' ? '个人' : '共享'}
                                tone={folder.space === 'personal' ? 'accent' : 'warm'}
                              />
                              <Text style={styles.folderPath} numberOfLines={1} ellipsizeMode="middle">
                                {folder.folderPath}
                              </Text>
                            </View>
                            <View style={styles.folderHeaderRight}>
                              <Text style={styles.folderMeta}>
                                {folder.groupCount} 组 · {formatBytes(folder.totalBytes)}
                              </Text>
                              <Pressable
                                onPress={() => toggleFolderAll(folder.entries)}
                                hitSlop={6}
                              >
                                <Text style={styles.folderSelectBtn}>
                                  {folderAllChecked ? '取消' : '全选'}
                                </Text>
                              </Pressable>
                            </View>
                          </View>

                          {folder.entries.map((entry) => {
                            const checked = Boolean(selectedMap[entry.asset.id]);
                            const blocked =
                              Boolean(entry.protectedByPresetName) && !includeProtected;
                            const mapped = mapAssetUri(entry.asset);
                            const isBusyItem = retagBusyId === entry.asset.id;

                            return (
                              <Pressable
                                key={entry.asset.id}
                                onPress={() => toggleEntry(entry)}
                                style={[
                                  styles.entryCard,
                                  checked && !blocked && styles.entryCardSelected,
                                  entry.siblingConflict === 'high_star' && styles.entryCardHigh,
                                  entry.siblingConflict === 'zero_star' && styles.entryCardZero,
                                  blocked && styles.entryCardProtected,
                                ]}
                              >
                                <View
                                  style={[
                                    styles.checkbox,
                                    checked && !blocked && styles.checkboxChecked,
                                    blocked && styles.checkboxDisabled,
                                  ]}
                                >
                                  {checked && !blocked ? (
                                    <Ionicons name="checkmark" size={13} color="#090D14" />
                                  ) : blocked ? (
                                    <Ionicons
                                      name="shield-checkmark"
                                      size={11}
                                      color={AppTheme.success}
                                    />
                                  ) : null}
                                </View>

                                <Pressable
                                  onPress={(e) => {
                                    e.stopPropagation?.();
                                    setPreviewReturnToConfirm(false);
                                    setPreviewAssetId(entry.asset.id);
                                  }}
                                  hitSlop={6}
                                  accessibilityRole="button"
                                  accessibilityLabel={`查看大图核对 ${entry.asset.groupStem || entry.asset.filename}`}
                                >
                                  <Image
                                    source={{ uri: mapped.thumbUri || mapped.uri }}
                                    style={styles.thumb}
                                    contentFit="cover"
                                    cachePolicy={resolveImageViewCachePolicy(
                                      mapped.thumbUri || mapped.uri,
                                    )}
                                  />
                                </Pressable>

                                <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                                  <Text style={styles.entryTitle} numberOfLines={1} ellipsizeMode="middle">
                                    {entry.asset.groupStem || entry.asset.filename}
                                  </Text>
                                  <Text style={styles.entrySub} numberOfLines={1}>
                                    {entry.fileCount} 个文件 · {formatCompactSize(entry.totalBytes, false)}
                                    {entry.asset.sidecarBadges && entry.asset.sidecarBadges.length > 0
                                      ? ` · ${entry.asset.sidecarBadges.join(' ')}`
                                      : ''}
                                  </Text>
                                  <View style={styles.badgeWrap}>
                                    {entry.protectedByPresetName ? (
                                      <InfoBadge
                                        label={`受保护 · ${entry.protectedByPresetName}`}
                                        tone="success"
                                      />
                                    ) : null}
                                    {entry.siblingConflict === 'high_star' ? (
                                      <InfoBadge label="含 2★–5★ 副文件" tone="danger" />
                                    ) : entry.siblingConflict === 'zero_star' ? (
                                      <InfoBadge label="含 0★ 副文件" tone="warm" />
                                    ) : null}
                                    {entry.isOtherOwner ? (
                                      <InfoBadge label="非本人上传" tone="neutral" />
                                    ) : null}
                                  </View>
                                </View>

                                <Pressable
                                  onPress={(e) => {
                                    e.stopPropagation?.();
                                    void handleDirectRetag(entry.asset, 3);
                                  }}
                                  disabled={isBusyItem || cleanupBusy}
                                  hitSlop={6}
                                  accessibilityRole="button"
                                  accessibilityLabel={`救回 ${entry.asset.groupStem || entry.asset.filename} 为 3★`}
                                  style={({ pressed }) => [
                                    styles.rescueBtn,
                                    pressed && { opacity: 0.78 },
                                  ]}
                                >
                                  {isBusyItem ? (
                                    <ActivityIndicator size="small" color={AppTheme.success} />
                                  ) : (
                                    <>
                                      <Ionicons name="arrow-undo" size={11} color={AppTheme.success} />
                                      <Text style={styles.rescueBtnText}>救回3★</Text>
                                    </>
                                  )}
                                </Pressable>
                              </Pressable>
                            );
                          })}
                        </View>
                      );
                    })
                  )}
                </ScrollView>

                {/* 底部操作栏 */}
                {visibleEntries.length > 0 ? (
                  <View style={styles.footer}>
                    <View style={styles.footerMetaRow}>
                      <Pressable onPress={toggleSelectAll} hitSlop={6}>
                        <Text style={styles.selectAllLink}>
                          {selectionSummary.allSelectableChecked
                            ? '取消全选'
                            : '全选安全项'}
                        </Text>
                      </Pressable>
                      <Text style={styles.footerStats}>
                        已选 {selectionSummary.manifest.groupCount} 组 /{' '}
                        {selectionSummary.manifest.totalFileCount} 文件 ·{' '}
                        {formatBytes(selectionSummary.manifest.totalBytes)}
                      </Text>
                    </View>
                    <Pressable
                      onPress={handleOpenConfirm}
                      disabled={selectionSummary.selectedEntries.length === 0 || cleanupBusy}
                      style={[
                        styles.proceedBtn,
                        (selectionSummary.selectedEntries.length === 0 || cleanupBusy) &&
                          styles.proceedBtnDisabled,
                      ]}
                    >
                      <Ionicons name="trash-outline" size={16} color="#fff" />
                      <Text style={styles.proceedBtnText}>
                        前往确认清理（{selectionSummary.manifest.groupCount} 组 /{' '}
                        {selectionSummary.manifest.totalFileCount} 文件）
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
              </>
            )}
          </View>
        </View>
      </Modal>

      {/* 二次高危确认弹窗（同时间仅展示单个原生 Modal） */}
      <NasOneStarCleanupModal
        visible={visible && confirmOpen && !previewAssetId}
        candidates={confirmCandidates}
        starOnlyGuard={false}
        allowRescueWhenGuarded
        busy={cleanupBusy}
        lastResult={lastCleanupResult}
        mapAssetUri={mapAssetUri}
        initialUnselectedIds={confirmUnselectedIds}
        conflictMetaByAssetId={conflictMetaByAssetId}
        progress={cleanupProgress}
        onAbort={() => {
          abortCleanupRef.current.aborted = true;
        }}
        titleText="确认清理所选 1★ 照片"
        onExecuteCleanup={handleExecuteCleanup}
        onRescueThreeStar={(asset) => void handleDirectRetag(asset, 3)}
        onPreviewAsset={(asset) => {
          setPreviewReturnToConfirm(true);
          setPreviewAssetId(asset.id);
        }}
        onClose={() => {
          if (!cleanupBusy) {
            setConfirmOpen(false);
          }
        }}
      />

      {/* 大图核对舞台 */}
      <CullAuditStageModal
        visible={visible && Boolean(previewAssetId)}
        source="synology"
        filterLabel="全局 1★ 待清理"
        entries={auditEntries}
        initialAssetId={previewAssetId}
        mapAssetUri={mapAssetUri}
        onRetag={handleAuditRetag}
        onClose={() => setPreviewAssetId(null)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.84)',
    justifyContent: 'flex-end',
  },
  backdropWide: {
    paddingHorizontal: 16,
  },
  sheet: {
    backgroundColor: AppTheme.surface,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    borderColor: AppTheme.border,
    paddingHorizontal: 16,
    maxHeight: '94%',
    minHeight: '62%',
    gap: 10,
  },
  sheetWide: {
    width: '100%',
    maxWidth: 760,
    alignSelf: 'center',
    borderRadius: 24,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  headerTitleCol: { flex: 1, gap: 3 },
  headerTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  headerIconBadge: {
    width: 30,
    height: 30,
    borderRadius: 9,
    backgroundColor: 'rgba(255,107,107,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(255,107,107,0.42)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { color: AppTheme.textPrimary, fontSize: 17, fontWeight: '800' },
  subtitle: { color: AppTheme.textSecondary, fontSize: 11 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  iconBtn: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },

  summaryCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: DesignTokens.surface.recessed,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.recessedBorder,
    paddingVertical: 10,
    paddingHorizontal: 8,
  },
  summaryMetric: { flex: 1, alignItems: 'center', gap: 2 },
  summaryValue: {
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  summaryLabel: { color: AppTheme.textSecondary, fontSize: 11, fontWeight: '600' },
  summarySep: { width: StyleSheet.hairlineWidth, height: 26, backgroundColor: AppTheme.border },

  tabRow: { flexDirection: 'row', gap: 8 },
  tabPill: {
    flex: 1,
    minHeight: 34,
    paddingHorizontal: 8,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: AppTheme.background,
    borderWidth: 1,
    borderColor: AppTheme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabPillActive: {
    backgroundColor: 'rgba(255,179,71,0.14)',
    borderColor: 'rgba(255,179,71,0.5)',
  },
  tabPillText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },

  pendingNoticeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: 'rgba(255,179,71,0.09)',
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.35)',
  },
  pendingNoticeText: { flex: 1, color: AppTheme.textPrimary, fontSize: 11 },
  pendingNoticeLink: { color: AppTheme.accentWarm, fontSize: 12, fontWeight: '800' },

  expandingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 9,
    backgroundColor: 'rgba(77,163,255,0.08)',
  },
  expandingText: { color: AppTheme.accent, fontSize: 11, fontWeight: '600' },

  guardToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 11,
    backgroundColor: 'rgba(74,222,128,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(74,222,128,0.35)',
  },
  guardToggleLabel: { flex: 1, color: AppTheme.textPrimary, fontSize: 12, fontWeight: '600' },

  listScroll: { flex: 1 },
  listContent: { gap: 12, paddingBottom: 10 },
  folderSection: { gap: 6 },
  folderHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 2,
  },
  folderHeaderLeft: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 },
  folderPath: { flex: 1, color: AppTheme.textPrimary, fontSize: 12, fontWeight: '800' },
  folderHeaderRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  folderMeta: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  folderSelectBtn: { color: AppTheme.accentWarm, fontSize: 11, fontWeight: '700' },

  entryCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    padding: 9,
    borderRadius: 12,
    backgroundColor: AppTheme.background,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  entryCardSelected: { borderColor: 'rgba(255,107,107,0.45)' },
  entryCardZero: { borderColor: 'rgba(255,179,71,0.5)' },
  entryCardHigh: {
    borderColor: 'rgba(255,107,107,0.72)',
    backgroundColor: 'rgba(255,107,107,0.05)',
  },
  entryCardProtected: {
    borderColor: 'rgba(74,222,128,0.35)',
    opacity: 0.85,
  },

  checkbox: {
    width: 21,
    height: 21,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: AppTheme.textSecondary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxChecked: {
    backgroundColor: AppTheme.accentWarm,
    borderColor: AppTheme.accentWarm,
  },
  checkboxDisabled: {
    backgroundColor: 'rgba(74,222,128,0.12)',
    borderColor: 'rgba(74,222,128,0.5)',
  },
  thumb: {
    width: 48,
    height: 48,
    borderRadius: 9,
    backgroundColor: '#111318',
  },
  entryTitle: { color: AppTheme.textPrimary, fontSize: 13, fontWeight: '700' },
  entrySub: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  badgeWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 2 },

  rescueBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    minHeight: 28,
    paddingHorizontal: 8,
    borderRadius: DesignTokens.radius.pill,
    borderWidth: 1,
    borderColor: 'rgba(74,222,128,0.45)',
    backgroundColor: 'rgba(74,222,128,0.12)',
  },
  rescueBtnText: { color: AppTheme.success, fontSize: 11, fontWeight: '700' },

  emptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 40,
    gap: 8,
  },
  emptyTitle: { color: AppTheme.textPrimary, fontSize: 15, fontWeight: '800' },
  emptyDesc: { color: AppTheme.textSecondary, fontSize: 12, textAlign: 'center' },
  loginBtn: {
    marginTop: 8,
    paddingHorizontal: 18,
    minHeight: 40,
    borderRadius: 11,
    backgroundColor: AppTheme.accentWarm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loginBtnText: { color: '#090D14', fontSize: 13, fontWeight: '800' },

  footer: {
    gap: 8,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: AppTheme.border,
  },
  footerMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  selectAllLink: { color: AppTheme.accentWarm, fontSize: 12, fontWeight: '700' },
  footerStats: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  proceedBtn: {
    minHeight: 46,
    borderRadius: 12,
    backgroundColor: AppTheme.danger,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  proceedBtnDisabled: { opacity: 0.35 },
  proceedBtnText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
});
