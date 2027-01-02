import type {
  DuplicateCleanupPlan,
  DupScanMember,
  MarkOneStarTarget,
} from '../../../lib/photo-cull/duplicateCleanupPlan';
import type { CullAsset } from '../../../lib/photo-cull/types';

export const MODAL_TRANSITION_DELAY_MS = 150;

/**
 * 先同步关闭当前 `<Modal>`，再延迟触发外部第二阶段 `<Modal>` 回调，
 * 避免 iOS UIKit 同批次关闭+打开双原生 Modal 时吞掉后一个弹窗。
 */
export function scheduleAfterModalClose(
  onClose: () => void,
  onAfterClose: () => void,
  delayMs: number = MODAL_TRANSITION_DELAY_MS,
): ReturnType<typeof setTimeout> {
  onClose();
  return setTimeout(() => {
    onAfterClose();
  }, delayMs);
}

export function memberToThumbAsset(m: DupScanMember, fallbackPassphrase?: string): CullAsset {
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

export function isThumbStateUnusable(m: DupScanMember): boolean {
  const s = m.thumbReadyState;
  if (!s) return false;
  const values = [s.sm, s.m, s.xl].filter(
    (v): v is string => typeof v === 'string' && v.trim().length > 0,
  );
  if (values.length === 0) return false;
  return values.every((v) => {
    const low = v.trim().toLowerCase();
    return low === 'broken' || low === 'converting';
  });
}

export function buildDupMemberThumbCandidates(
  mappedAsset: Pick<CullAsset, 'thumbUri' | 'thumbFallbackUris' | 'previewUri' | 'uri'>,
  overrideUri?: string,
): string[] {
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
}

export interface SplitManualDuplicateGroupsResult {
  alreadyOneStarGroupKeys: Set<string>;
  undecidedItems: DuplicateCleanupPlan['needsManual'];
  alreadyOneStarItems: DuplicateCleanupPlan['needsManual'];
  alreadyOneStarTargets: MarkOneStarTarget[];
  alreadyOneStarBytes: number;
}

export function splitManualDuplicateGroups(
  plan: DuplicateCleanupPlan | null,
): SplitManualDuplicateGroupsResult {
  const manualList = plan?.needsManual ?? [];
  const alreadyOneStarGroupKeys = new Set<string>();
  const undecidedItems: DuplicateCleanupPlan['needsManual'] = [];
  const alreadyOneStarItems: DuplicateCleanupPlan['needsManual'] = [];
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
}
