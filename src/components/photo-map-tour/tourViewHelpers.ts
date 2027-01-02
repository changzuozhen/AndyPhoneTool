/**
 * 相册时空巡游（Photo Map Tour）视图格式化、安全视口边距与共享状态类型辅助。
 */
import type { StageViewportInsets } from 'photo-map-stage';

import type { NasAlbumEntry, NasBrowseMode, SynologyPhotosSpace } from '@/lib/photo-cull/types';
import type {
  CoordSourceKind,
  GeoTourPoint,
  PhotoMapBrowseMode,
  PhotoMapSourceKind,
  StayNode,
} from '@/lib/photo-map-tour/types';

export type CruiseSpeedMultiplier = 0.5 | 1 | 2 | 4;

export const CRUISE_SPEED_STEPS: readonly CruiseSpeedMultiplier[] = [0.5, 1, 2, 4] as const;

export const BROWSE_MODE_META: ReadonlyArray<{
  id: PhotoMapBrowseMode;
  shortLabel: string;
  title: string;
  keyHint: string;
}> = [
  { id: 'single', shortLabel: '单张', title: '单张锚定', keyHint: '1' },
  { id: 'window', shortLabel: '时间窗', title: '多张流动', keyHint: '2' },
  { id: 'album', shortLabel: '整册', title: '整册足迹', keyHint: '3' },
  { id: 'tracks', shortLabel: '轨迹', title: '轨迹分合', keyHint: '4' },
  { id: 'cruise', shortLabel: '巡游', title: '自动巡游', keyHint: '5' },
];

export const FINITE_WINDOW_OPTIONS: ReadonlyArray<{
  label: string;
  spanMs: number;
}> = [
  { label: '30m', spanMs: 30 * 60_000 },
  { label: '2h', spanMs: 2 * 3_600_000 },
  { label: '6h', spanMs: 6 * 3_600_000 },
  { label: '24h', spanMs: 24 * 3_600_000 },
  { label: '全程', spanMs: Number.POSITIVE_INFINITY },
];

export interface TourNasScopeConfig {
  space: SynologyPhotosSpace;
  browseMode: NasBrowseMode;
  folderId?: number;
  folderPath?: string;
  album?: NasAlbumEntry | null;
}

export const DEFAULT_TOUR_NAS_SCOPE: TourNasScopeConfig = {
  space: 'shared',
  browseMode: 'timeline',
};

const CST_OFFSET_MS = 8 * 3_600_000;

export function formatTourTimestamp(timestampMs: number, includeYear = false): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
    return '--:--';
  }
  const d = new Date(timestampMs + CST_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return includeYear ? `${y}-${m}-${day} ${hh}:${mm}` : `${m}-${day} ${hh}:${mm}`;
}

export function formatTourDateSpan(startMs: number, endMs: number): string {
  if (!Number.isFinite(startMs) || startMs <= 0) return '暂无时间跨度';
  if (!Number.isFinite(endMs) || Math.abs(endMs - startMs) < 60_000) {
    return formatTourTimestamp(startMs, true);
  }
  const startStr = formatTourTimestamp(startMs, false);
  const endStr = formatTourTimestamp(endMs, false);
  return `${startStr} → ${endStr}`;
}

export function formatWindowWidthBadge(spanMs: number, totalSpanMs: number): string {
  if (!Number.isFinite(spanMs) || (totalSpanMs > 0 && spanMs >= totalSpanMs * 0.98)) {
    return '全程';
  }
  const mins = Math.round(spanMs / 60_000);
  if (mins < 60) return `${Math.max(1, mins)}m`;
  const hours = mins / 60;
  if (hours < 36) return `${Number(hours.toFixed(hours % 1 === 0 ? 0 : 1))}h`;
  const days = Math.round(hours / 24);
  return `${Math.max(1, days)}d`;
}

export function formatOffsetLabel(offsetMs: number): string {
  if (!Number.isFinite(offsetMs) || offsetMs === 0) return '±0m（原始时钟）';
  const sign = offsetMs > 0 ? '+' : '-';
  const totalMins = Math.round(Math.abs(offsetMs) / 60_000);
  const h = Math.floor(totalMins / 60);
  const m = totalMins % 60;
  if (h > 0 && m > 0) return `${sign}${h}h${m}m`;
  if (h > 0) return `${sign}${h}h`;
  return `${sign}${m}m`;
}

export function formatCoordSourceLabel(source: CoordSourceKind): {
  label: string;
  isInterpolated: boolean;
  tone: 'accent' | 'warm' | 'neutral';
} {
  switch (source) {
    case 'exif':
      return { label: '原生 EXIF 坐标', isInterpolated: false, tone: 'accent' };
    case 'interpolated_bridge':
      return { label: '⏱ 轨迹推算 · 双侧桥接', isInterpolated: true, tone: 'warm' };
    case 'interpolated_snap':
      return { label: '⏱ 轨迹推算 · 邻近吸附', isInterpolated: true, tone: 'warm' };
    default:
      return { label: '无地理位置', isInterpolated: false, tone: 'neutral' };
  }
}

export function formatDarkroomMetaLine(point: GeoTourPoint | null | undefined): string {
  if (!point) return '未选中照片';
  const parts: string[] = [];
  if (point.cameraModel) parts.push(point.cameraModel);
  if (point.width > 0 && point.height > 0) {
    parts.push(`${point.width}×${point.height}`);
  }
  if (point.subtitle) {
    parts.push(point.subtitle);
  }
  if (point.rating > 0) {
    parts.push(`${point.rating}★`);
  }
  return parts.length > 0 ? parts.join(' · ') : point.filename;
}

export function formatScopeSummaryLabel(
  source: PhotoMapSourceKind,
  nasScope: TourNasScopeConfig,
): string {
  if (source === 'demo') return '演示沙盒 · 多线旅行集';
  if (source === 'local') return '本机系统相册';
  const spacePrefix = nasScope.space === 'personal' ? '个人' : '共享';
  if (nasScope.browseMode === 'album' && nasScope.album) {
    return `NAS 相册 · ${nasScope.album.name}`;
  }
  if (nasScope.browseMode === 'folder' && nasScope.folderPath) {
    const segs = nasScope.folderPath.split('/').filter(Boolean);
    const tail = segs[segs.length - 1] ?? '/';
    return `NAS ${spacePrefix} · ${tail}`;
  }
  return `NAS ${spacePrefix} · 全库时间线`;
}

/**
 * 计算原生 MKMapView / Web 降级舞台的可视几何中心动态补偿边距。
 * Mac 宽屏非 Zen 模式下根据左/右侧悬浮舱与底部磁性波形轴实际展开状态精准留白。
 */
export function computeTourSafeViewportInsets(params: {
  safeTop: number;
  safeBottom: number;
  zenMode: boolean;
  isDesktopWorkbench: boolean;
  leftDrawerOpen: boolean;
  rightDockOpen: boolean;
  bottomFilmstripExpanded: boolean;
}): StageViewportInsets {
  if (params.zenMode) {
    return {
      top: Math.max(12, params.safeTop),
      left: 12,
      bottom: Math.max(12, params.safeBottom),
      right: 12,
    };
  }
  if (params.isDesktopWorkbench) {
    return {
      top: Math.max(68, params.safeTop + 56),
      left: params.leftDrawerOpen ? 248 : 16,
      right: params.rightDockOpen ? 396 : 16,
      bottom: Math.max(152, params.safeBottom + 144),
    };
  }
  return {
    top: Math.max(66, params.safeTop + 54),
    left: 12,
    right: 12,
    bottom: Math.max(
      params.bottomFilmstripExpanded ? 256 : 186,
      params.safeBottom + (params.bottomFilmstripExpanded ? 236 : 168),
    ),
  };
}

export function resolvePointThumbUri(
  point: Pick<GeoTourPoint, 'thumbUri' | 'previewUri' | 'uri'> | null | undefined,
): string | undefined {
  if (!point) return undefined;
  return point.previewUri || point.thumbUri || point.uri || undefined;
}

export function findStayForPoint(
  point: GeoTourPoint | null | undefined,
  stayNodes: readonly StayNode[],
): StayNode | null {
  if (!point?.stayNodeId) return null;
  return stayNodes.find((s) => s.id === point.stayNodeId) ?? null;
}

export function suggestSpanMetersForWindowWidth(
  windowSpanMs: number,
  totalSpanMs: number,
  defaultBoundingSpanMeters: number,
): number {
  if (!Number.isFinite(windowSpanMs) || (totalSpanMs > 0 && windowSpanMs >= totalSpanMs * 0.96)) {
    return Math.max(3_500, defaultBoundingSpanMeters);
  }
  const hours = windowSpanMs / 3_600_000;
  if (hours <= 0.6) return 2_200;
  if (hours <= 2.5) return 7_500;
  if (hours <= 7) return 22_000;
  if (hours <= 26) return 68_000;
  return Math.max(120_000, defaultBoundingSpanMeters * 0.65);
}
