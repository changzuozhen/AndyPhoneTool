/**
 * 响应式断点、运行形态与大屏网格指标计算（纯 TypeScript，零 React/RN 依赖，供 Node 单测直引）。
 */

export type Breakpoint = 'compact' | 'medium' | 'expanded';

export type RuntimeFormFactor = 'phone' | 'tablet' | 'mac' | 'web';

export type ResponsiveMetrics = {
  width: number;
  height: number;
  breakpoint: Breakpoint;
  isCompact: boolean;
  isMedium: boolean;
  isExpanded: boolean;
  isWide: boolean;
  isLandscape: boolean;
  formFactor: RuntimeFormFactor;
  contentMaxWidth: number;
  horizontalPadding: number;
  homeGridColumns: 1 | 2 | 3;
  dashboardColumns: 1 | 2;
  photoReviewColumns: 3 | 5 | 6;
  photoStageMaxWidth: number;
  modalMaxWidth: number;
};

export function resolveBreakpoint(width: number): Breakpoint {
  const safeWidth = Number.isFinite(width) ? Math.max(0, width) : 0;
  if (safeWidth >= 1024) return 'expanded';
  if (safeWidth >= 680) return 'medium';
  return 'compact';
}

export function resolveRuntimeFormFactor(input: {
  platformOS: string;
  isPad?: boolean;
  isIosAppOnMac?: boolean;
  isMacCatalyst?: boolean;
  deviceType?: 'phone' | 'tablet' | 'desktop' | 'unknown';
  width: number;
  height?: number;
}): RuntimeFormFactor {
  if (input.platformOS === 'web') return 'web';
  if (
    input.platformOS === 'macos' ||
    input.isIosAppOnMac ||
    input.isMacCatalyst ||
    input.deviceType === 'desktop'
  ) {
    return 'mac';
  }
  const safeWidth = Number.isFinite(input.width) ? Math.max(0, input.width) : 0;
  const safeHeight =
    input.height !== undefined && Number.isFinite(input.height)
      ? Math.max(0, input.height)
      : safeWidth;
  const minDim = Math.min(safeWidth, safeHeight);
  if (
    input.isPad ||
    input.deviceType === 'tablet' ||
    (input.platformOS === 'android' && minDim >= 600)
  ) {
    return 'tablet';
  }
  return 'phone';
}

export function computeResponsiveMetrics(input: {
  width: number;
  height: number;
  formFactor: RuntimeFormFactor;
}): ResponsiveMetrics {
  const width = Number.isFinite(input.width) ? Math.max(1, input.width) : 390;
  const height = Number.isFinite(input.height) ? Math.max(1, input.height) : 844;
  const breakpoint = resolveBreakpoint(width);
  const isCompact = breakpoint === 'compact';
  const isMedium = breakpoint === 'medium';
  const isExpanded = breakpoint === 'expanded';
  const isWide = !isCompact;
  const isLandscape = width > height;

  const contentMaxWidth = isExpanded
    ? Math.min(width, 1200)
    : isMedium
      ? Math.min(width, 920)
      : width;

  const horizontalPadding = isExpanded ? 36 : isMedium ? 28 : 20;
  const homeGridColumns: 1 | 2 | 3 = isExpanded ? 3 : isMedium ? 2 : 1;
  const dashboardColumns: 1 | 2 = isWide ? 2 : 1;
  const photoReviewColumns: 3 | 5 | 6 = isExpanded ? 6 : isMedium ? 5 : 3;
  const photoStageMaxWidth = isWide
    ? Math.min(width - 48, isLandscape ? 820 : 680)
    : width;
  const modalMaxWidth = isWide ? 560 : Math.min(Math.max(280, width - 32), 480);

  return {
    width,
    height,
    breakpoint,
    isCompact,
    isMedium,
    isExpanded,
    isWide,
    isLandscape,
    formFactor: input.formFactor,
    contentMaxWidth,
    horizontalPadding,
    homeGridColumns,
    dashboardColumns,
    photoReviewColumns,
    photoStageMaxWidth,
    modalMaxWidth,
  };
}

export function getFormFactorBadgeLabel(
  formFactor: RuntimeFormFactor,
  breakpoint: Breakpoint,
): string {
  switch (formFactor) {
    case 'mac':
      return 'Mac · 桌面适配';
    case 'tablet':
      return breakpoint === 'expanded' ? '平板 · 宽屏适配' : '平板 · 分屏适配';
    case 'web':
      return breakpoint === 'compact' ? 'Web · 窄屏视图' : 'Web · 桌面视图';
    default:
      return breakpoint === 'compact' ? '移动端' : '折叠屏 · 宽屏适配';
  }
}
