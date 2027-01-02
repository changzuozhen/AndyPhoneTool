/**
 * 全局设置中心纯模型：存储配额预设与输入校验、使用率状态档位、NAS 凭据脱敏摘要、
 * 相册偏好安全合并以及首页快捷搜索匹配。
 * 约束：零 React Native / expo-* 依赖，仅 import type，零无扩展名相对运行时导入，供 App 与 node --test 共用。
 */
import { ASYNC_STORAGE_KEYS } from '../../constants/storageKeys.ts';
import type { PhotoCullPrefs } from '../photo-cull/types';
import type {
  MAX_IMAGE_CACHE_MB,
  MIN_IMAGE_CACHE_MB,
} from '../storage/storagePolicy';
import type { ImageCachePresetMb } from '../storage/storageTypes';

export const PIN_EXIF_HUD_STORAGE_KEY = ASYNC_STORAGE_KEYS.PIN_EXIF_HUD;

export const MIN_CUSTOM_QUOTA_MB: typeof MIN_IMAGE_CACHE_MB = 32;
export const MAX_CUSTOM_QUOTA_MB: typeof MAX_IMAGE_CACHE_MB = 8192;
const BYTES_PER_MB = 1024 * 1024;

export interface StorageQuotaPresetOption {
  mb: ImageCachePresetMb;
  label: string;
  tag: string;
  recommended?: boolean;
}

export const STORAGE_QUOTA_PRESET_OPTIONS: readonly StorageQuotaPresetOption[] = [
  { mb: 128, label: '128 MB', tag: '省空间' },
  { mb: 256, label: '256 MB', tag: '均衡' },
  { mb: 512, label: '512 MB', tag: '默认推荐', recommended: true },
  { mb: 1024, label: '1 GB', tag: '大相册' },
  { mb: 2048, label: '2 GB', tag: '连拍极速' },
  { mb: 4096, label: '4 GB', tag: '初筛推荐' },
  { mb: 8192, label: '8 GB', tag: '超大库' },
];

export function formatStorageQuotaMbLabel(mb: number): string {
  const safe = Number.isFinite(mb) ? Math.max(0, Math.round(mb)) : 0;
  if (safe >= 1024 && safe % 1024 === 0) {
    return `${safe / 1024} GB`;
  }
  return `${safe} MB`;
}

export function parseCustomQuotaMbInput(
  raw: string,
): { ok: true; mb: number; wasClamped: boolean } | { ok: false; error: string } {
  const rangeError = `请输入有效整数（${MIN_CUSTOM_QUOTA_MB}–${MAX_CUSTOM_QUOTA_MB} MB）`;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: rangeError };
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return { ok: false, error: rangeError };
  }
  const clamped = Math.min(MAX_CUSTOM_QUOTA_MB, Math.max(MIN_CUSTOM_QUOTA_MB, parsed));
  return {
    ok: true,
    mb: clamped,
    wasClamped: clamped !== parsed,
  };
}

export function computeQuotaUsageTone(
  usedBytes: number,
  maxImageCacheMb: number,
): { ratio: number; percentText: string; tone: 'normal' | 'warn' | 'danger' } {
  const safeUsed = Number.isFinite(usedBytes) && usedBytes > 0 ? usedBytes : 0;
  const safeMaxBytes =
    Number.isFinite(maxImageCacheMb) && maxImageCacheMb > 0
      ? maxImageCacheMb * BYTES_PER_MB
      : 0;
  if (safeMaxBytes <= 0) {
    return { ratio: 0, percentText: '0%', tone: 'normal' };
  }
  const ratio = safeUsed / safeMaxBytes;
  const tone: 'normal' | 'warn' | 'danger' =
    ratio > 1 ? 'danger' : ratio >= 0.8 ? 'warn' : 'normal';
  return {
    ratio,
    percentText: `${Math.round(ratio * 100)}%`,
    tone,
  };
}

export interface MaskedNasStatusInput {
  connectionMode: 'direct' | 'quickconnect';
  scheme: 'https' | 'http';
  hasHost: boolean;
  hasQuickConnectId: boolean;
  account: string;
  resolvedRoute?: string;
  hasSavedPassword: boolean;
  fotoLoggedIn: boolean;
  downloadStationLoggedIn: boolean;
  deviceTrusted: boolean;
  pinnedCertCount: number;
}

export interface MaskedNasStatusSummary {
  configured: boolean;
  modeLabel: string;
  maskedAccount: string;
  activeSessionCount: number;
  fotoStatusLabel: string;
  downloadStationStatusLabel: string;
  deviceTrustLabel: string;
  certStatusLabel: string;
}

const SAFE_ROUTE_LABELS: Record<string, string> = {
  lan_smartdns: '局域网 SmartDNS',
  lan_ip: '局域网直连',
  wan_direct: '公网直连',
  relay: '中继穿透',
};

function maskAccountForDisplay(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '—';
  if (trimmed.length <= 2) return `${trimmed[0]}***`;
  if (trimmed.length <= 5) return `${trimmed[0]}***${trimmed[trimmed.length - 1]}`;
  return `${trimmed.slice(0, 2)}***${trimmed.slice(-2)}`;
}

/**
 * 构建用于全局设置页的强脱敏 NAS 状态摘要。
 * 隐私保证：绝不输出任何原始 IP、主机名、端口、QuickConnect ID 或密码。
 */
export function buildMaskedNasStatusSummary(
  input: MaskedNasStatusInput,
): MaskedNasStatusSummary {
  const configured =
    input.connectionMode === 'quickconnect'
      ? Boolean(input.hasQuickConnectId)
      : Boolean(input.hasHost);
  const schemeLabel = input.scheme === 'http' ? 'HTTP' : 'HTTPS';
  const safeRouteLabel = input.resolvedRoute
    ? SAFE_ROUTE_LABELS[input.resolvedRoute]
    : undefined;

  let modeLabel: string;
  if (input.connectionMode === 'quickconnect') {
    if (!configured) {
      modeLabel = 'QuickConnect（未配置）';
    } else if (safeRouteLabel) {
      modeLabel = `QuickConnect · ${schemeLabel}（${safeRouteLabel}）`;
    } else {
      modeLabel = `QuickConnect · ${schemeLabel}`;
    }
  } else {
    modeLabel = configured ? `直连 · ${schemeLabel}` : '直连（未配置）';
  }

  const activeSessionCount =
    (input.fotoLoggedIn ? 1 : 0) + (input.downloadStationLoggedIn ? 1 : 0);
  const safeCertCount =
    Number.isFinite(input.pinnedCertCount) && input.pinnedCertCount > 0
      ? Math.floor(input.pinnedCertCount)
      : 0;

  return {
    configured,
    modeLabel,
    maskedAccount: maskAccountForDisplay(input.account),
    activeSessionCount,
    fotoStatusLabel: input.fotoLoggedIn ? '已登录' : '未登录',
    downloadStationStatusLabel: input.downloadStationLoggedIn ? '已登录' : '未登录',
    deviceTrustLabel: input.deviceTrusted ? '已信任（免 2FA）' : '未信任',
    certStatusLabel: safeCertCount > 0 ? `已固定 ${safeCertCount} 张` : '未固定证书',
  };
}

export type EditablePhotoCullPrefsPatch = Partial<
  Pick<PhotoCullPrefs, 'gestureMode' | 'sortOrder' | 'autoSyncNasRatings' | 'nasSpace'>
>;

/**
 * 合并用户可编辑的相册整理偏好补丁。
 * 契约：严格保留 `existing.lastSession` 与 `existing.activePresetId`，仅覆盖 patch 中的合法字段。
 */
export function mergePhotoCullPrefsPatch(
  existing: PhotoCullPrefs,
  patch: EditablePhotoCullPrefsPatch,
): PhotoCullPrefs {
  const next: PhotoCullPrefs = {
    ...existing,
  };

  if (patch.gestureMode === 'four_way' || patch.gestureMode === 'phoom_up') {
    next.gestureMode = patch.gestureMode;
  }
  if (patch.sortOrder === 'newest' || patch.sortOrder === 'oldest') {
    next.sortOrder = patch.sortOrder;
  }
  if (typeof patch.autoSyncNasRatings === 'boolean') {
    next.autoSyncNasRatings = patch.autoSyncNasRatings;
  }
  if (patch.nasSpace === 'shared' || patch.nasSpace === 'personal') {
    next.nasSpace = patch.nasSpace;
  }

  if ('activePresetId' in existing) {
    next.activePresetId = existing.activePresetId;
  }
  if ('lastSession' in existing) {
    next.lastSession = existing.lastSession;
  }

  return next;
}

const SETTINGS_QUICK_JUMP_KEYWORDS: readonly string[] = [
  '设置',
  '全局设置',
  '外观',
  '图标',
  '主题',
  '开机图',
  '启动图',
  '调试图标',
  '配额',
  '限额',
  '缓存',
  '性能',
  '监控',
  '帧率',
  '掉帧',
  '传感器',
  '轮询',
  '穿透',
  '扫码',
  '接续',
  '免验',
  '动态码',
  '证书',
  '日志',
  '脱敏',
  '初筛',
  '时间基准',
  '纪念日',
  '月龄',
  '2fa',
  'nas',
  'hud',
  'nima',
  'exif',
  'fps',
  'perf',
  'icon',
  'theme',
  'splash',
  'debug-icon',
  'appearance',
  'settings',
  'setting',
  'quota',
  'preferences',
  'prefs',
];

export function matchesSettingsQuickJumpQuery(query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return false;
  return SETTINGS_QUICK_JUMP_KEYWORDS.some((kw) => normalized.includes(kw));
}

const DESIGN_SYSTEM_QUICK_JUMP_KEYWORDS: readonly string[] = [
  'design',
  'token',
  'tokens',
  'affordance',
  '组件规范',
  '设计规范',
  '设计语言',
  '色板',
  '调色板',
  '组件预览',
  '视觉规范',
];

export function matchesDesignSystemQuickJumpQuery(query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return false;
  return DESIGN_SYSTEM_QUICK_JUMP_KEYWORDS.some((kw) => normalized.includes(kw));
}
