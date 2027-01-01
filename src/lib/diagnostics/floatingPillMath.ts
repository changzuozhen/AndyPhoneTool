/**
 * 全局悬浮调试胶囊的位置钳制、左右贴边吸附与页面安全避让数学（零外部依赖）。
 */

export interface PillViewportBounds {
  width: number;
  height: number;
  topInset: number;
  bottomInset: number;
  pillWidth: number;
  pillHeight: number;
  edgeMargin?: number;
}

export interface PillPoint {
  x: number;
  y: number;
  edge: 'left' | 'right';
  yRatio: number;
}

export function getPillVerticalLimits(bounds: PillViewportBounds): {
  minY: number;
  maxY: number;
  edgeMargin: number;
} {
  const edgeMargin = bounds.edgeMargin ?? 10;
  const minY = Math.max(edgeMargin, bounds.topInset + 56);
  const rawMax = bounds.height - bounds.bottomInset - bounds.pillHeight - 28;
  const maxY = Math.max(minY, rawMax);
  return { minY, maxY, edgeMargin };
}

export function clampPillPosition(
  x: number,
  y: number,
  bounds: PillViewportBounds
): { x: number; y: number } {
  const { minY, maxY, edgeMargin } = getPillVerticalLimits(bounds);
  const minX = edgeMargin;
  const maxX = Math.max(minX, bounds.width - edgeMargin - bounds.pillWidth);
  return {
    x: Math.min(Math.max(x, minX), maxX),
    y: Math.min(Math.max(y, minY), maxY),
  };
}

export function snapPillToHorizontalEdge(
  x: number,
  y: number,
  bounds: PillViewportBounds,
  routePath?: string
): PillPoint {
  const { minY, maxY, edgeMargin } = getPillVerticalLimits(bounds);
  let clampedY = Math.min(Math.max(y, minY), maxY);
  // 在光筛滑卡页避让底部手势动作槽与胶囊 Dock
  if (routePath && routePath.includes('photo-cull')) {
    const deckSafeMax = Math.max(
      minY,
      bounds.height - bounds.bottomInset - bounds.pillHeight - 190
    );
    if (clampedY > deckSafeMax) {
      clampedY = deckSafeMax;
    }
  }
  const centerX = x + bounds.pillWidth / 2;
  const edge: 'left' | 'right' = centerX < bounds.width / 2 ? 'left' : 'right';
  const snappedX =
    edge === 'left'
      ? edgeMargin
      : Math.max(edgeMargin, bounds.width - edgeMargin - bounds.pillWidth);
  // 在 NAS 同步验证页右侧避让「当前连接状态」与「打开设置」按钮区域
  if (routePath && routePath.includes('nas-sync-probe') && edge === 'right') {
    const blockedTop = minY + 140;
    const blockedBottom = minY + 320;
    if (clampedY >= blockedTop && clampedY <= blockedBottom) {
      clampedY = Math.min(maxY, blockedBottom + 12);
    }
  }
  const span = Math.max(1, maxY - minY);
  const yRatio = Math.min(1, Math.max(0, (clampedY - minY) / span));
  return {
    x: snappedX,
    y: Math.round(clampedY),
    edge,
    yRatio,
  };
}

export function resolvePillPointFromRatio(
  edge: 'left' | 'right',
  yRatio: number,
  bounds: PillViewportBounds,
  routePath?: string
): PillPoint {
  const { minY, maxY, edgeMargin } = getPillVerticalLimits(bounds);
  const span = Math.max(0, maxY - minY);
  const safeRatio = Number.isFinite(yRatio) ? Math.min(1, Math.max(0, yRatio)) : 0.22;
  const rawY = minY + span * safeRatio;
  const rawX = edge === 'left' ? edgeMargin : bounds.width - bounds.pillWidth - edgeMargin;
  return snapPillToHorizontalEdge(rawX, rawY, bounds, routePath);
}
