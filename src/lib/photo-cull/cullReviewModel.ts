/**
 * 相册滑卡整理领域模块 4：复核角标、Undo 文案格式化、已标/待同步分类汇总与 NAS 1★ 清理清单领域。
 * 约束：零 RN / Expo 依赖，供 App 与 `node --test` 共用。
 */
import { isCrossUserPersonalAsset } from './crossUserAdminCleanup.ts';
import {
  DECISION_LABELS,
  DEFAULT_FAVORITE_ALBUM,
  formatNasStarLabel,
  mapNasRatingToDecision,
  NAS_SCHEME_A_STARS,
} from './cullGroupingAndFilter.ts';
import type {
  CullAsset,
  CullDecision,
  HistoryEntry,
  NasCleanupGroupItem,
  NasCleanupManifest,
  PendingMutation,
  ReviewFilterId,
  SynologyGroupFileMember,
  SynologyPhotosSpace,
} from './types';

export interface AssetReviewBadge {
  label: string;
  tone: 'danger' | 'success' | 'warm' | 'accent';
}

function nasStarTone(starRating?: number): AssetReviewBadge['tone'] {
  if (starRating === 1) return 'danger';
  if (starRating === 3) return 'success';
  if (starRating === 4) return 'accent';
  return 'warm';
}

/**
 * 计算回看已有暂存决策 / 本轮跳过 / 已审照片时卡片顶部展示的状态角标。
 * 严格遵循 NAS 方案 A 文案红线（左滑 / 1★ 显示「已标 1★ 淘汰」，禁止出现「待删」）。
 */
export function resolveAssetReviewBadge(params: {
  asset: CullAsset;
  pending?: PendingMutation | null;
  reviewedDecision?: CullDecision;
  isSessionSkipped?: boolean;
}): AssetReviewBadge | null {
  const { asset, pending, reviewedDecision, isSessionSkipped } = params;

  if (pending) {
    if (pending.starRating === 0) {
      return null;
    }
    if (asset.source === 'synology' || typeof pending.starRating === 'number') {
      const rating =
        typeof pending.starRating === 'number'
          ? pending.starRating
          : pending.decision === 'trash'
            ? 1
            : pending.decision === 'favorite'
              ? 5
              : 3;
      return {
        label: `已标 ${formatNasStarLabel(rating)}`,
        tone: nasStarTone(rating),
      };
    }
    if (pending.decision === 'trash') {
      return { label: '已标待删', tone: 'danger' };
    }
    if (
      pending.targetAlbumName &&
      !(pending.decision === 'favorite' && pending.targetAlbumName === DEFAULT_FAVORITE_ALBUM)
    ) {
      return { label: `已归「${pending.targetAlbumName}」`, tone: 'accent' };
    }
    if (pending.decision === 'favorite') {
      return { label: '已标精选', tone: 'warm' };
    }
    return { label: '已标保留', tone: 'success' };
  }

  if (isSessionSkipped || reviewedDecision === 'skip') {
    return { label: '本轮已跳过', tone: 'accent' };
  }

  if (reviewedDecision) {
    if (asset.source === 'synology') {
      if ((asset.rating ?? 0) > 0) {
        return {
          label: `已标 ${formatNasStarLabel(asset.rating)}`,
          tone: nasStarTone(asset.rating),
        };
      }
      const mapped = NAS_SCHEME_A_STARS[reviewedDecision];
      return {
        label: `已标 ${mapped.label}`,
        tone: nasStarTone(mapped.starRating),
      };
    }
    if (reviewedDecision === 'trash') {
      return { label: '已标待删', tone: 'danger' };
    }
    if (reviewedDecision === 'favorite') {
      return { label: '已标精选', tone: 'warm' };
    }
    return { label: '已标保留', tone: 'success' };
  }

  if (asset.source === 'synology' && (asset.rating ?? 0) > 0) {
    return {
      label: `已标 ${formatNasStarLabel(asset.rating)}`,
      tone: nasStarTone(asset.rating),
    };
  }

  return null;
}

/**
 * 统计历史栈顶同一个 `batchId` 所覆盖的连续批量步骤数（单步返回 1，空栈返回 0）。
 */
export function countTopUndoBatchSize(history: readonly HistoryEntry[]): number {
  if (history.length === 0) return 0;
  const last = history[history.length - 1];
  if (!last?.batchId) return 1;
  let count = 0;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (history[i]?.batchId !== last.batchId) break;
    count += 1;
  }
  return Math.max(1, count);
}

function resolveRetagTargetActionText(entry: HistoryEntry): string {
  if (entry.capsuleLabel && entry.capsuleLabel.trim().length > 0) {
    return entry.capsuleLabel.trim();
  }
  if (typeof entry.starRating === 'number') {
    return entry.starRating === 0 ? '0★ 未标星' : formatNasStarLabel(entry.starRating);
  }
  if (entry.targetAlbumName) {
    return `归入「${entry.targetAlbumName}」`;
  }
  if (entry.decision && entry.decision !== 'skip') {
    return DECISION_LABELS[entry.decision];
  }
  if (entry.source === 'synology') {
    return '0★ 未标星';
  }
  return '撤回未审';
}

/**
 * 为撤回胶囊生成紧凑动作摘要（严格区分本机相册决策与 NAS 星标，避免本机改标误显示「改标 未标星」）。
 */
export function formatCompactUndoAction(entry: HistoryEntry, batchCount = 1): string {
  const batchSuffix = batchCount > 1 ? ` (${batchCount}张)` : '';
  if (entry.kind === 'rescue') {
    if (entry.capsuleLabel && entry.capsuleLabel.trim().length > 0) {
      return `${entry.capsuleLabel.trim()}${batchSuffix}`;
    }
    const isNas =
      entry.source === 'synology' || typeof entry.prevPending?.starRating === 'number';
    return `${isNas ? '已撤回星标' : '已救回'}${batchSuffix}`;
  }
  if (entry.kind === 'retag') {
    return `改标 ${resolveRetagTargetActionText(entry)}${batchSuffix}`;
  }
  if (entry.targetAlbumName) {
    return `归入「${entry.targetAlbumName}」${batchSuffix}`;
  }
  if (typeof entry.starRating === 'number') {
    const label =
      entry.capsuleLabel ||
      (entry.starRating === 0 ? '0★ 未标星' : formatNasStarLabel(entry.starRating));
    return `${label}${batchSuffix}`;
  }
  if (entry.capsuleLabel) {
    return `${entry.capsuleLabel}${batchSuffix}`;
  }
  const base = entry.decision ? DECISION_LABELS[entry.decision] : '已处理';
  return `${base}${batchSuffix}`;
}

export function formatLastActionLabel(entry: HistoryEntry, batchCount = 1): string {
  const suffix =
    batchCount > 1
      ? ` · 批量 ${batchCount} 张`
      : entry.assetFilename
        ? ` · ${entry.assetFilename}`
        : '';
  if (entry.kind === 'rescue') {
    if (entry.capsuleLabel && entry.capsuleLabel.trim().length > 0) {
      return `${entry.capsuleLabel.trim()}${suffix}`;
    }
    const isNas =
      entry.source === 'synology' || typeof entry.prevPending?.starRating === 'number';
    return `${isNas ? '已撤回星标' : '已救回'}${suffix}`;
  }
  if (entry.kind === 'retag') {
    return `改标 ${resolveRetagTargetActionText(entry)}${suffix}`;
  }
  if (entry.targetAlbumName) {
    return `归入「${entry.targetAlbumName}」${suffix}`;
  }
  if (typeof entry.starRating === 'number') {
    const label =
      entry.capsuleLabel ||
      (entry.starRating === 0 ? '0★ 未标星' : formatNasStarLabel(entry.starRating));
    return `${label}${suffix}`;
  }
  if (entry.capsuleLabel) {
    return `${entry.capsuleLabel}${suffix}`;
  }
  const decisionLabel = entry.decision ? DECISION_LABELS[entry.decision] : '已处理';
  return `${decisionLabel}${suffix}`;
}

export function getCapsuleMonogram(label: string): string {
  const clean = label.trim();
  if (!clean) return 'TAG';
  const starMatch = clean.match(/^([1-5]★)/);
  if (starMatch) return starMatch[1];
  if (/^[A-Za-z0-9\s]+$/.test(clean)) {
    return clean.replace(/\s+/g, '').slice(0, 3).toUpperCase();
  }
  if (clean.includes('精选')) return '精选';
  return clean.slice(0, 2);
}

export function matchesReviewFilter(item: PendingMutation, filter: ReviewFilterId): boolean {
  if (filter === 'all') return true;
  if (filter === 'star_1') return item.starRating === 1;
  if (filter === 'star_2') return item.starRating === 2;
  if (filter === 'star_3') return item.starRating === 3;
  if (filter === 'star_4') return item.starRating === 4;
  if (filter === 'star_5') return item.starRating === 5;
  if (filter === 'trash') return item.decision === 'trash' && typeof item.starRating !== 'number';
  if (filter === 'keep') {
    return (
      item.decision === 'keep' &&
      !item.targetAlbumName &&
      typeof item.starRating !== 'number'
    );
  }
  if (filter === 'star') return typeof item.starRating === 'number';
  if (filter === 'album') {
    return (
      Boolean(item.targetAlbumName) &&
      item.decision !== 'trash' &&
      typeof item.starRating !== 'number' &&
      !(item.decision === 'favorite' && item.targetAlbumName === DEFAULT_FAVORITE_ALBUM)
    );
  }
  if (filter === 'favorite') {
    return item.decision === 'favorite' && typeof item.starRating !== 'number';
  }
  return true;
}

export function filterPendingByTab(
  items: readonly PendingMutation[],
  tab: ReviewFilterId,
): PendingMutation[] {
  return items.filter((item) => matchesReviewFilter(item, tab));
}

export function computePendingTabCounts(
  items: readonly PendingMutation[],
): Record<ReviewFilterId, number> {
  const counts: Record<ReviewFilterId, number> = {
    all: items.length,
    trash: 0,
    keep: 0,
    favorite: 0,
    album: 0,
    star: 0,
    star_1: 0,
    star_2: 0,
    star_3: 0,
    star_4: 0,
    star_5: 0,
  };
  for (const item of items) {
    if (matchesReviewFilter(item, 'trash')) counts.trash += 1;
    if (matchesReviewFilter(item, 'keep')) counts.keep += 1;
    if (matchesReviewFilter(item, 'favorite')) counts.favorite += 1;
    if (matchesReviewFilter(item, 'album')) counts.album += 1;
    if (matchesReviewFilter(item, 'star')) counts.star += 1;
    if (matchesReviewFilter(item, 'star_1')) counts.star_1 += 1;
    if (matchesReviewFilter(item, 'star_2')) counts.star_2 += 1;
    if (matchesReviewFilter(item, 'star_3')) counts.star_3 += 1;
    if (matchesReviewFilter(item, 'star_4')) counts.star_4 += 1;
    if (matchesReviewFilter(item, 'star_5')) counts.star_5 += 1;
  }
  return counts;
}

export interface AnnotatedReviewEntry {
  assetId: string;
  asset: CullAsset;
  decision: CullDecision;
  starRating?: number;
  targetAlbumName?: string;
  isPendingSync: boolean;
  isCloudSynced: boolean;
  updatedAt: number;
}

export interface NasStarCounts {
  star1: number;
  star2: number;
  star3: number;
  star4: number;
  star5: number;
  totalRated: number;
  star0?: number;
}

export function matchesPendingScopeFilter(
  pending: PendingMutation,
  scope: {
    space: SynologyPhotosSpace;
    browseMode: 'timeline' | 'folder' | 'album';
    folderId?: number;
    albumId?: number;
    scopeKey?: string;
  },
): boolean {
  if (pending.asset.source !== 'synology') return true;
  const pendingSpace: SynologyPhotosSpace =
    pending.space ?? (pending.assetId.startsWith('syno:personal:') ? 'personal' : 'shared');
  if (pendingSpace !== scope.space) return false;

  if (scope.browseMode === 'timeline') {
    return true;
  }
  if (scope.browseMode === 'album') {
    if (typeof pending.albumId === 'number' && typeof scope.albumId === 'number') {
      return pending.albumId === scope.albumId;
    }
    if (pending.scopeKey && scope.scopeKey) {
      return pending.scopeKey === scope.scopeKey;
    }
    return false;
  }
  const effectiveFolderId = pending.folderId ?? pending.asset.folderId;
  if (typeof effectiveFolderId === 'number' && typeof scope.folderId === 'number') {
    return effectiveFolderId === scope.folderId;
  }
  if (pending.scopeKey && scope.scopeKey) {
    return pending.scopeKey === scope.scopeKey;
  }
  return false;
}

/**
 * 合并全部已标注照片（涵盖已上云 NAS 星标、本机已保留 `keep` 照片及未提交 `pendingMutations` 草稿）。
 */
export function buildAllAnnotatedEntries(params: {
  source: 'local' | 'synology' | 'demo';
  loadedAssets: readonly CullAsset[];
  reviewedIds: Record<string, CullDecision>;
  pendingMutations: Record<string, PendingMutation>;
  scopePendingFilter?: (pending: PendingMutation) => boolean;
}): AnnotatedReviewEntry[] {
  const byId = new Map<string, AnnotatedReviewEntry>();

  for (const asset of params.loadedAssets) {
    const pending = params.pendingMutations[asset.id];
    if (pending) {
      if (params.source === 'synology' && pending.starRating === 0) {
        continue;
      }
      byId.set(asset.id, {
        assetId: asset.id,
        asset: pending.asset ?? asset,
        decision: pending.decision,
        starRating: pending.starRating,
        targetAlbumName: pending.targetAlbumName,
        isPendingSync: true,
        isCloudSynced: false,
        updatedAt: pending.createdAt,
      });
      continue;
    }

    if (params.source === 'synology') {
      const rating = asset.rating ?? 0;
      if (rating > 0) {
        byId.set(asset.id, {
          assetId: asset.id,
          asset,
          decision: mapNasRatingToDecision(rating),
          starRating: rating,
          isPendingSync: false,
          isCloudSynced: true,
          updatedAt: asset.createdAt,
        });
      }
    } else {
      const dec = params.reviewedIds[asset.id];
      if (dec && dec !== 'skip') {
        byId.set(asset.id, {
          assetId: asset.id,
          asset,
          decision: dec,
          isPendingSync: false,
          isCloudSynced: false,
          updatedAt: asset.createdAt,
        });
      }
    }
  }

  for (const pending of Object.values(params.pendingMutations)) {
    if (byId.has(pending.assetId)) continue;
    if (params.source === 'synology' && pending.starRating === 0) continue;
    if (params.scopePendingFilter && !params.scopePendingFilter(pending)) continue;
    byId.set(pending.assetId, {
      assetId: pending.assetId,
      asset: pending.asset,
      decision: pending.decision,
      starRating: pending.starRating,
      targetAlbumName: pending.targetAlbumName,
      isPendingSync: true,
      isCloudSynced: false,
      updatedAt: pending.createdAt,
    });
  }

  return [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function matchesAnnotatedReviewFilter(
  entry: AnnotatedReviewEntry,
  filter: ReviewFilterId,
): boolean {
  if (filter === 'all') return true;
  if (filter === 'star_1') return entry.starRating === 1;
  if (filter === 'star_2') return entry.starRating === 2;
  if (filter === 'star_3') return entry.starRating === 3;
  if (filter === 'star_4') return entry.starRating === 4;
  if (filter === 'star_5') return typeof entry.starRating === 'number' && entry.starRating >= 5;
  if (filter === 'star') return typeof entry.starRating === 'number' && entry.starRating > 0;
  if (filter === 'trash') return entry.decision === 'trash' && typeof entry.starRating !== 'number';
  if (filter === 'keep') {
    return (
      entry.decision === 'keep' &&
      !entry.targetAlbumName &&
      typeof entry.starRating !== 'number'
    );
  }
  if (filter === 'album') {
    return (
      Boolean(entry.targetAlbumName) &&
      entry.decision !== 'trash' &&
      typeof entry.starRating !== 'number' &&
      !(entry.decision === 'favorite' && entry.targetAlbumName === DEFAULT_FAVORITE_ALBUM)
    );
  }
  if (filter === 'favorite') {
    return entry.decision === 'favorite' && typeof entry.starRating !== 'number';
  }
  return true;
}

export function computeAnnotatedTabCounts(
  items: readonly AnnotatedReviewEntry[],
): Record<ReviewFilterId, number> {
  const counts: Record<ReviewFilterId, number> = {
    all: items.length,
    trash: 0,
    keep: 0,
    favorite: 0,
    album: 0,
    star: 0,
    star_1: 0,
    star_2: 0,
    star_3: 0,
    star_4: 0,
    star_5: 0,
  };
  for (const item of items) {
    if (matchesAnnotatedReviewFilter(item, 'trash')) counts.trash += 1;
    if (matchesAnnotatedReviewFilter(item, 'keep')) counts.keep += 1;
    if (matchesAnnotatedReviewFilter(item, 'favorite')) counts.favorite += 1;
    if (matchesAnnotatedReviewFilter(item, 'album')) counts.album += 1;
    if (matchesAnnotatedReviewFilter(item, 'star')) counts.star += 1;
    if (matchesAnnotatedReviewFilter(item, 'star_1')) counts.star_1 += 1;
    if (matchesAnnotatedReviewFilter(item, 'star_2')) counts.star_2 += 1;
    if (matchesAnnotatedReviewFilter(item, 'star_3')) counts.star_3 += 1;
    if (matchesAnnotatedReviewFilter(item, 'star_4')) counts.star_4 += 1;
    if (matchesAnnotatedReviewFilter(item, 'star_5')) counts.star_5 += 1;
  }
  return counts;
}

export function formatDurationSec(seconds?: number): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return '';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatAssetDateTime(timestampMs: number): string {
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return '';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

export function formatCompactSize(bytes: number, estimated?: boolean): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const prefix = estimated ? '~' : '';
  if (bytes >= 1024 * 1024 * 1024) {
    return `${prefix}${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${prefix}${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${prefix}${Math.round(bytes / 1024)} KB`;
  }
  return `${prefix}${bytes} B`;
}

export function formatAssetMetaLine(asset: CullAsset): string {
  const parts: string[] = [];
  const dt = formatAssetDateTime(asset.createdAt);
  if (dt) parts.push(dt);
  if (asset.width > 0 && asset.height > 0) {
    parts.push(`${asset.width}×${asset.height}`);
  }
  if (asset.mediaType === 'video' && asset.durationSec && asset.durationSec > 0) {
    parts.push(formatDurationSec(asset.durationSec));
  }
  const sz = formatCompactSize(asset.fileSize, asset.fileSizeEstimated);
  if (sz) parts.push(sz);
  return parts.join(' · ');
}

export function computeLocalCommitMutations(
  items: readonly PendingMutation[],
): {
  localAlbums: { assetId: string; targetAlbumName: string }[];
  localTrashIds: string[];
} {
  const localAlbums: { assetId: string; targetAlbumName: string }[] = [];
  const localTrashIds: string[] = [];
  for (const m of items) {
    if (m.asset.source !== 'local') continue;
    if (m.decision === 'trash') {
      localTrashIds.push(m.assetId);
    } else if (m.decision === 'favorite' || Boolean(m.targetAlbumName)) {
      localAlbums.push({
        assetId: m.assetId,
        targetAlbumName: m.targetAlbumName || DEFAULT_FAVORITE_ALBUM,
      });
    }
  }
  return { localAlbums, localTrashIds };
}

export function computeNearbyAssets(
  assets: readonly CullAsset[],
  currentIndex: number,
  radius = 5,
): { asset: CullAsset; index: number }[] {
  if (assets.length <= 1) return [];
  const start = Math.max(0, currentIndex - radius);
  const end = Math.min(assets.length - 1, currentIndex + radius);
  const result: { asset: CullAsset; index: number }[] = [];
  for (let i = start; i <= end; i += 1) {
    const asset = assets[i];
    if (asset) result.push({ asset, index: i });
  }
  return result;
}

/**
 * Layer 6 阶段二「1★ 待清理」专门清理纯函数契约。
 */
export function expandSynologyGroupFiles(asset: CullAsset): SynologyGroupFileMember[] {
  if (asset.synologyFiles && asset.synologyFiles.length > 0) {
    return asset.synologyFiles.map((f) => ({
      id: f.id,
      filename: f.filename,
      filesize: Math.max(0, f.filesize || 0),
      ...(typeof f.rating === 'number' ? { rating: f.rating } : {}),
      ...(typeof f.ownerUserId === 'number' ? { ownerUserId: f.ownerUserId } : {}),
    }));
  }
  const ids = asset.synologyItemIds ?? [];
  if (ids.length <= 1) {
    return [
      {
        id: ids[0] ?? 0,
        filename: asset.filename,
        filesize: Math.max(0, asset.fileSize || 0),
      },
    ];
  }
  const stem = asset.groupStem || asset.filename.replace(/\.[^.]+$/, '');
  return ids.map((id, idx) => ({
    id,
    filename: idx === 0 ? asset.filename : `${stem} · 关联副文件 #${id}`,
    filesize: idx === 0 ? Math.max(0, asset.fileSize || 0) : 0,
  }));
}

export function extractCommittedOneStarNasAssets(
  assets: readonly CullAsset[],
  pendingMutations: Record<string, PendingMutation> = {},
): CullAsset[] {
  return assets.filter((a) => {
    if (a.source !== 'synology') return false;
    if (a.id in pendingMutations) return false;
    return (a.rating ?? 0) === 1;
  });
}

export function buildNasCleanupManifest(
  candidates: readonly CullAsset[],
  selectedIds?: ReadonlySet<string> | Record<string, boolean>,
  options?: { currentFotoUserId?: number | null },
): NasCleanupManifest {
  const isSelected = (id: string): boolean => {
    if (!selectedIds) return true;
    if ('has' in selectedIds && typeof selectedIds.has === 'function') {
      return selectedIds.has(id);
    }
    return Boolean((selectedIds as Record<string, boolean>)[id]);
  };

  const groups: NasCleanupGroupItem[] = [];
  let totalFileCount = 0;
  let totalBytes = 0;

  for (const asset of candidates) {
    if (asset.source !== 'synology' || !isSelected(asset.id)) continue;
    const files = expandSynologyGroupFiles(asset);
    const itemIds =
      asset.synologyItemIds && asset.synologyItemIds.length > 0
        ? asset.synologyItemIds
        : files.map((f) => f.id).filter((id) => id > 0);
    const filesSum = files.reduce((acc, f) => acc + Math.max(0, f.filesize || 0), 0);
    const groupBytes = filesSum > 0 ? filesSum : Math.max(0, asset.fileSize || 0);
    const space: SynologyPhotosSpace = asset.id.startsWith('syno:personal:')
      ? 'personal'
      : 'shared';
    const crossUserPersonal = isCrossUserPersonalAsset(asset, options?.currentFotoUserId);

    groups.push({
      assetId: asset.id,
      asset,
      space,
      title: asset.groupStem ? `${asset.groupStem}（${files.length} 个文件）` : asset.filename,
      subtitle: asset.subtitle || (space === 'personal' ? '个人空间' : '共享空间'),
      itemIds,
      files,
      totalBytes: groupBytes,
      ...(crossUserPersonal ? { isCrossUserPersonal: true, isOtherOwner: true } : {}),
    });
    totalFileCount += files.length;
    totalBytes += groupBytes;
  }

  return {
    groups,
    groupCount: groups.length,
    totalFileCount,
    totalBytes,
  };
}

export function shouldOfferPostCommitCleanup(params: {
  committedOneStarCount: number;
  starOnlyGuard: boolean;
}): boolean {
  return !params.starOnlyGuard && params.committedOneStarCount > 0;
}

export function canConfirmNasCleanup(params: {
  manifest: NasCleanupManifest;
  recycleBinAcknowledged: boolean;
  starOnlyGuard: boolean;
  busy: boolean;
}): boolean {
  if (params.starOnlyGuard || params.busy || !params.recycleBinAcknowledged) {
    return false;
  }
  return params.manifest.groupCount > 0 && params.manifest.totalFileCount > 0;
}

export function reconcileNasCleanupCandidates(
  candidates: readonly CullAsset[],
  succeededAssetIds: readonly string[],
): {
  remainingCandidates: CullAsset[];
  removedSet: Set<string>;
} {
  const removedSet = new Set(succeededAssetIds);
  return {
    remainingCandidates: candidates.filter((a) => !removedSet.has(a.id)),
    removedSet,
  };
}
