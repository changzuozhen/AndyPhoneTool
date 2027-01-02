import type { CullAsset } from '../../../lib/photo-cull/types';

export const SKIP_STAMP_KEEP_MARKED_LABEL = '保持已标 · 下一张';
export const SKIP_STAMP_UNMARKED_LABEL = '暂跳过 · 稍后回看';

export interface SkipStampAnnotationInput {
  hasEffectiveMark?: boolean;
  reviewBadge?: { label: string; tone?: string } | null;
  assetRating?: number | null;
}

/**
 * 构建滑卡封面多级降级候选 URI 队列（去空白、保序去重）：
 * uri -> previewUri -> previewFallbackUris -> thumbUri -> thumbFallbackUris
 */
export function buildDeckCardCoverCandidates(
  asset: Pick<
    CullAsset,
    'uri' | 'previewUri' | 'previewFallbackUris' | 'thumbUri' | 'thumbFallbackUris'
  >,
): string[] {
  const raw = [
    asset.uri,
    asset.previewUri,
    ...(asset.previewFallbackUris ?? []),
    asset.thumbUri,
    ...(asset.thumbFallbackUris ?? []),
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const trimmed = typeof item === 'string' ? item.trim() : '';
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * 判定当前卡片是否已有有效审片标注（已标星 / 已保留 / 已精选 / 待删 / 归档等）：
 * - 若显式传入 `hasEffectiveMark` 布尔值，直接以其为准；
 * - 若存在非空 `reviewBadge.label` 且不属于 `0★ / 未标 / 未审 / 跳过` 状态，则视为已标注；
 * - 若未传 `reviewBadge` 但资产本身带有正数星级（`assetRating > 0`），也视为已标星。
 */
export function hasEffectiveCardAnnotation({
  hasEffectiveMark,
  reviewBadge,
  assetRating,
}: SkipStampAnnotationInput): boolean {
  if (typeof hasEffectiveMark === 'boolean') {
    return hasEffectiveMark;
  }
  if (reviewBadge && typeof reviewBadge.label === 'string') {
    const label = reviewBadge.label.trim();
    if (label.length > 0) {
      if (
        label.startsWith('0★') ||
        label.includes('未标') ||
        label.includes('未审') ||
        label.includes('跳过')
      ) {
        return false;
      }
      return true;
    }
  }
  if (typeof assetRating === 'number' && Number.isFinite(assetRating) && assetRating > 0) {
    return true;
  }
  return false;
}

/**
 * 解析下滑跳过拖拽浮标印章的动态自解释文案（#9 P0-3）：
 * - 已有有效标注：`保持已标 · 下一张`
 * - 尚未标注：`暂跳过 · 稍后回看`
 */
export function resolveDeckSkipStampLabel(input: SkipStampAnnotationInput): string {
  return hasEffectiveCardAnnotation(input)
    ? SKIP_STAMP_KEEP_MARKED_LABEL
    : SKIP_STAMP_UNMARKED_LABEL;
}
