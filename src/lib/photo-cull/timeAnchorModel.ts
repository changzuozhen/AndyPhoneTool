/**
 * 照片审片「时间基准（Time Anchor）」纯函数模型：
 * - 支持多基准列表（如宝宝出生、领养日、旅行出发等），默认空列表且不含任何硬编码个人隐私。
 * - 使用自然日历月（calendar month，月末日期自动 clamp 至当月最后一天）计算月/天/时/分，
 *   避免 `days / 30` 导致的满月/百天/周岁漂移。
 * - 零 React / React Native / Expo 依赖，零无扩展名相对运行时导入，供 App 与 `node --test` 共用。
 */

// @ts-ignore TS5097 (node --test ESM requires .ts specifier while tsconfig omits allowImportingTsExtensions)
import { ASYNC_STORAGE_KEYS } from '../../constants/storageKeys.ts';

export const TIME_ANCHOR_CONFIG_V1_KEY = ASYNC_STORAGE_KEYS.TIME_ANCHOR_CONFIG_V1;
export const TIME_ANCHOR_OVERRIDE_OFF = '__off__';

export type TimeAnchorOverYearMode = 'years_months_days' | 'total_months_days';
export type TimeAnchorDisplayMode = 'compact' | 'cumulative';

export interface TimeAnchor {
  id: string;
  label: string;
  emoji: string;
  anchorTimestampMs: number;
  tzOffsetMinutes?: number;
  updatedAt?: number;
}

export interface TimeAnchorConfig {
  anchors: TimeAnchor[];
  overYearMode: TimeAnchorOverYearMode;
  displayMode: TimeAnchorDisplayMode;
  /**
   * 审片台临时覆写：
   * - `null`：自动跟随当前 `CameraReviewPreset.timeAnchorId`（未绑定则隐藏）
   * - `'__off__'`：临时隐藏（即便当前预设已绑定基准）
   * - 其他字符串：在当前会话临时启用对应 ID 的基准（适用于本机相册或无绑定目录）
   */
  activeAnchorIdOverride: string | null;
}

export interface WallClockParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number; // 0-59
  second: number; // 0-59
}

export interface TimeAnchorElapsed {
  isBefore: boolean;
  years: number;
  months: number; // 0-11
  days: number;
  hours: number;
  minutes: number;
  totalMonths: number;
  totalDays: number;
  totalHours: number;
  totalMinutes: number;
  /** 仅出生后有意义：出生当天为第 1 天。 */
  dayNumber: number;
  milestoneLabel: string | null;
}

export interface ParsedLocalDateTime {
  timestampMs: number;
  tzOffsetMinutes: number;
  dateDisplay: string;
  timeDisplay: string;
}

export const DEFAULT_TIME_ANCHOR_CONFIG: TimeAnchorConfig = {
  anchors: [],
  overYearMode: 'years_months_days',
  displayMode: 'compact',
  activeAnchorIdOverride: null,
};

export const TIME_ANCHOR_OVER_YEAR_LABELS: Readonly<Record<TimeAnchorOverYearMode, string>> = {
  years_months_days: '岁 · 月 · 天',
  total_months_days: '总月 · 天 · 时',
};

export const TIME_ANCHOR_EMOJI_PRESETS: readonly string[] = [
  '👶',
  '👧',
  '👦',
  '🎂',
  '🐾',
  '✈️',
  '🏡',
  '💍',
  '📅',
];

function pad2(n: number): string {
  return String(Math.floor(Math.abs(n))).padStart(2, '0');
}

function getDaysInMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

export function getDeviceTzOffsetMinutes(refDate = new Date()): number {
  // JS getTimezoneOffset() returns UTC - local in minutes (e.g. UTC+8 => -480)
  return -refDate.getTimezoneOffset();
}

export function formatTzOffsetLabel(offsetMinutes: number): string {
  const safe = Math.max(-14 * 60, Math.min(14 * 60, Math.round(offsetMinutes)));
  const sign = safe < 0 ? '-' : '+';
  const abs = Math.abs(safe);
  const hh = Math.floor(abs / 60);
  const mm = abs % 60;
  return `${sign}${pad2(hh)}:${pad2(mm)}`;
}

export function parseTzOffsetMinutes(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const rounded = Math.round(raw);
    if (rounded >= -14 * 60 && rounded <= 14 * 60) {
      return rounded;
    }
    return undefined;
  }
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.toUpperCase() === 'Z') return 0;
  const match = /^([+-])(\d{2}):?(\d{2})$/.exec(trimmed);
  if (!match) return undefined;
  const sign = match[1] === '-' ? -1 : 1;
  const hh = Number(match[2]);
  const mm = Number(match[3]);
  if (hh > 14 || mm > 59) return undefined;
  return sign * (hh * 60 + mm);
}

export function formatTimestampInTzParts(
  timestampMs: number,
  tzOffsetMinutes: number,
): WallClockParts {
  const shifted = new Date(timestampMs + tzOffsetMinutes * 60_000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
  };
}

export function formatAnchorDateTimeDisplay(anchor: TimeAnchor): {
  dateDisplay: string;
  timeDisplay: string;
  tzLabel: string;
  fullDisplay: string;
} {
  const offset =
    typeof anchor.tzOffsetMinutes === 'number' && Number.isFinite(anchor.tzOffsetMinutes)
      ? anchor.tzOffsetMinutes
      : getDeviceTzOffsetMinutes(new Date(anchor.anchorTimestampMs));
  const parts = formatTimestampInTzParts(anchor.anchorTimestampMs, offset);
  const dateDisplay = `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
  const timeDisplay =
    parts.second > 0
      ? `${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)}`
      : `${pad2(parts.hour)}:${pad2(parts.minute)}`;
  const tzLabel = formatTzOffsetLabel(offset);
  return {
    dateDisplay,
    timeDisplay,
    tzLabel,
    fullDisplay: `${dateDisplay} ${timeDisplay} (${tzLabel})`,
  };
}

/**
 * 解析 `YYYY-MM-DD` 与 `HH:mm`（或 `HH:mm:ss`）输入为指定时区下的绝对毫秒时间戳。
 * 严格校验真实日历日期（拒绝 `2026-02-30`、`25:00` 等非法输入）。
 */
export function parseLocalDateTimeInput(
  dateStr: string,
  timeStr: string,
  tzOffsetMinutes?: number,
): { ok: true; value: ParsedLocalDateTime } | { ok: false; error: string } {
  const cleanDate = dateStr.trim().replace(/\//g, '-');
  const dateMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(cleanDate);
  if (!dateMatch) {
    return { ok: false, error: '日期格式请填写 YYYY-MM-DD（如 2026-05-01）' };
  }
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  if (year < 1900 || year > 2200 || month < 1 || month > 12) {
    return { ok: false, error: '请输入有效的年份与月份（1–12）' };
  }
  const maxDay = getDaysInMonth(year, month);
  if (day < 1 || day > maxDay) {
    return { ok: false, error: `${year} 年 ${month} 月没有 ${day} 日` };
  }

  const cleanTime = (timeStr.trim() || '00:00').replace(/：/g, ':');
  const timeMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(cleanTime);
  if (!timeMatch) {
    return { ok: false, error: '时间格式请填写 HH:mm（如 08:30）' };
  }
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const second = timeMatch[3] !== undefined ? Number(timeMatch[3]) : 0;
  if (hour > 23 || minute > 59 || second > 59) {
    return { ok: false, error: '请输入有效的时间（00:00–23:59）' };
  }

  const resolvedOffset =
    parseTzOffsetMinutes(tzOffsetMinutes) ?? getDeviceTzOffsetMinutes();
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second) - resolvedOffset * 60_000;
  return {
    ok: true,
    value: {
      timestampMs: utcMs,
      tzOffsetMinutes: resolvedOffset,
      dateDisplay: `${year}-${pad2(month)}-${pad2(day)}`,
      timeDisplay:
        second > 0
          ? `${pad2(hour)}:${pad2(minute)}:${pad2(second)}`
          : `${pad2(hour)}:${pad2(minute)}`,
    },
  };
}

/**
 * 将 `base`（anchor 墙钟）向后推进 `monthsToAdd` 个自然月，月末日期 clamp 到目标月最后一天。
 */
function addCalendarMonthsClamped(base: WallClockParts, monthsToAdd: number): WallClockParts {
  const totalZeroBased = base.year * 12 + (base.month - 1) + monthsToAdd;
  const targetYear = Math.floor(totalZeroBased / 12);
  const targetMonth = (totalZeroBased % 12) + 1;
  const maxDay = getDaysInMonth(targetYear, targetMonth);
  const targetDay = Math.min(base.day, maxDay);
  return {
    year: targetYear,
    month: targetMonth,
    day: targetDay,
    hour: base.hour,
    minute: base.minute,
    second: base.second,
  };
}

function partsToShiftedUtcMs(parts: WallClockParts): number {
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

function detectMilestoneLabel(
  isBefore: boolean,
  years: number,
  months: number,
  days: number,
  totalDays: number,
): string | null {
  if (isBefore) return null;
  if (totalDays === 0) return '出生当天';
  if (years >= 1 && months === 0 && days === 0) {
    return years === 1 ? '周岁' : `${years}岁`;
  }
  if (years === 0 && months === 6 && days === 0) return '半岁';
  if (totalDays === 99) return '百天';
  if (years === 0 && months === 1 && days === 0) return '满月';
  if (totalDays === 6) return '第7天';
  return null;
}

/**
 * 计算照片拍摄时刻相对于时间基准的自然日历差值。
 * 若照片时间戳无效（`<= 0` 或非有限数），返回 `null`。
 */
export function computeCalendarElapsed(
  photoTimestampMs: number,
  anchor: TimeAnchor | null | undefined,
): TimeAnchorElapsed | null {
  if (!anchor || !Number.isFinite(photoTimestampMs) || photoTimestampMs <= 0) {
    return null;
  }
  if (!Number.isFinite(anchor.anchorTimestampMs)) {
    return null;
  }

  const isBefore = photoTimestampMs < anchor.anchorTimestampMs;
  const diffMs = Math.abs(photoTimestampMs - anchor.anchorTimestampMs);
  const totalMinutes = Math.floor(diffMs / 60_000);
  const totalHours = Math.floor(diffMs / 3_600_000);
  const totalDays = Math.floor(diffMs / 86_400_000);

  const tzOffset =
    parseTzOffsetMinutes(anchor.tzOffsetMinutes) ??
    getDeviceTzOffsetMinutes(new Date(anchor.anchorTimestampMs));

  const startMs = isBefore ? photoTimestampMs : anchor.anchorTimestampMs;
  const endMs = isBefore ? anchor.anchorTimestampMs : photoTimestampMs;
  const startParts = formatTimestampInTzParts(startMs, tzOffset);
  const endParts = formatTimestampInTzParts(endMs, tzOffset);
  const endShiftedMs = partsToShiftedUtcMs(endParts);

  // 估算自然月数，再精确校正 +/- 1
  let totalMonths =
    (endParts.year - startParts.year) * 12 + (endParts.month - startParts.month);
  if (totalMonths < 0) totalMonths = 0;

  while (
    totalMonths > 0 &&
    partsToShiftedUtcMs(addCalendarMonthsClamped(startParts, totalMonths)) > endShiftedMs
  ) {
    totalMonths -= 1;
  }
  while (
    partsToShiftedUtcMs(addCalendarMonthsClamped(startParts, totalMonths + 1)) <= endShiftedMs
  ) {
    totalMonths += 1;
  }

  const monthAnchorMs = partsToShiftedUtcMs(addCalendarMonthsClamped(startParts, totalMonths));
  const remMs = Math.max(0, endShiftedMs - monthAnchorMs);
  const days = Math.floor(remMs / 86_400_000);
  const hours = Math.floor((remMs % 86_400_000) / 3_600_000);
  const minutes = Math.floor((remMs % 3_600_000) / 60_000);

  const years = Math.floor(totalMonths / 12);
  const months = totalMonths % 12;
  const dayNumber = isBefore ? 0 : totalDays + 1;

  return {
    isBefore,
    years,
    months,
    days,
    hours,
    minutes,
    totalMonths,
    totalDays,
    totalHours,
    totalMinutes,
    dayNumber,
    milestoneLabel: detectMilestoneLabel(isBefore, years, months, days, totalDays),
  };
}

/**
 * 格式化 L1 徽章文案（底栏行首 / 紧凑微胶囊 / 横屏左卡）。
 */
export function formatTimeAnchorBadge(
  elapsed: TimeAnchorElapsed,
  options: {
    overYearMode: TimeAnchorOverYearMode;
    displayMode: TimeAnchorDisplayMode;
    compact?: boolean;
  },
): { primary: string; secondary?: string; milestoneLabel: string | null } {
  const { overYearMode, displayMode, compact = false } = options;
  const prefix = elapsed.isBefore ? '前' : '';

  if (displayMode === 'cumulative') {
    if (elapsed.isBefore) {
      if (elapsed.totalDays === 0) {
        return {
          primary: compact
            ? `前${elapsed.hours}时${elapsed.minutes}分`
            : `前${elapsed.hours}时${elapsed.minutes}分`,
          milestoneLabel: null,
        };
      }
      return {
        primary: compact ? `前${elapsed.totalDays}天` : `前${elapsed.totalDays}天`,
        secondary: compact ? undefined : `${elapsed.hours}时`,
        milestoneLabel: null,
      };
    }
    if (elapsed.totalDays === 0) {
      return {
        primary: compact ? `第1天` : `第1天`,
        secondary: compact ? `${elapsed.hours}时` : `${elapsed.hours}时${elapsed.minutes}分`,
        milestoneLabel: elapsed.milestoneLabel,
      };
    }
    return {
      primary: `第${elapsed.dayNumber}天`,
      secondary: compact ? undefined : `${elapsed.hours}时`,
      milestoneLabel: elapsed.milestoneLabel,
    };
  }

  // displayMode === 'compact'（自然月/天/时）
  if (elapsed.totalDays === 0) {
    if (elapsed.hours === 0 && elapsed.minutes === 0) {
      return {
        primary: elapsed.isBefore ? '即将到来' : '刚出生',
        milestoneLabel: elapsed.milestoneLabel,
      };
    }
    const text =
      elapsed.hours > 0
        ? `${prefix}${elapsed.hours}时${elapsed.minutes > 0 ? `${elapsed.minutes}分` : ''}`
        : `${prefix}${elapsed.minutes}分`;
    return {
      primary: text,
      milestoneLabel: elapsed.milestoneLabel,
    };
  }

  if (elapsed.totalMonths === 0) {
    return {
      primary: `${prefix}${elapsed.days}天`,
      secondary: compact ? undefined : `${elapsed.hours}时`,
      milestoneLabel: elapsed.milestoneLabel,
    };
  }

  if (elapsed.years === 0 || overYearMode === 'total_months_days') {
    return {
      primary: `${prefix}${elapsed.totalMonths}月${elapsed.days}天`,
      secondary: compact ? undefined : `${elapsed.hours}时`,
      milestoneLabel: elapsed.milestoneLabel,
    };
  }

  // years >= 1 && overYearMode === 'years_months_days'
  if (elapsed.months === 0 && elapsed.days === 0) {
    return {
      primary: `${prefix}${elapsed.years}岁`,
      secondary: compact ? undefined : `${elapsed.hours}时`,
      milestoneLabel: elapsed.milestoneLabel,
    };
  }
  const monthPart = elapsed.months > 0 ? `${elapsed.months}月` : '';
  return {
    primary: `${prefix}${elapsed.years}岁${monthPart}${elapsed.days > 0 ? `${elapsed.days}天` : ''}`,
    secondary: compact ? undefined : `${elapsed.hours}时`,
    milestoneLabel: elapsed.milestoneLabel,
  };
}

/**
 * 格式化 L2 详情弹窗（`PhotoInfoOverlay`）完整口语读数。
 */
export function formatTimeAnchorDetail(
  elapsed: TimeAnchorElapsed,
  anchor: TimeAnchor,
  overYearMode: TimeAnchorOverYearMode,
): { headline: string; metaLine: string } {
  const parts: string[] = [];
  if (elapsed.totalDays === 0) {
    if (elapsed.hours === 0 && elapsed.minutes === 0) {
      parts.push(elapsed.isBefore ? '0 分钟' : '整点时刻');
    } else {
      if (elapsed.hours > 0) parts.push(`${elapsed.hours} 小时`);
      if (elapsed.minutes > 0 || parts.length === 0) parts.push(`${elapsed.minutes} 分钟`);
    }
  } else if (elapsed.totalMonths === 0) {
    parts.push(`${elapsed.days} 天`);
    parts.push(`${elapsed.hours} 小时`);
  } else if (elapsed.years === 0 || overYearMode === 'total_months_days') {
    parts.push(`${elapsed.totalMonths} 个月`);
    parts.push(`${elapsed.days} 天`);
    parts.push(`${elapsed.hours} 小时`);
  } else {
    parts.push(`${elapsed.years} 岁`);
    if (elapsed.months > 0) parts.push(`${elapsed.months} 个月`);
    parts.push(`${elapsed.days} 天`);
    parts.push(`${elapsed.hours} 小时`);
  }

  const relation = elapsed.isBefore ? '前' : '后';
  const headline = `${anchor.emoji} ${anchor.label}${relation}：${parts.join(' ')}`;

  const metaParts: string[] = [];
  if (elapsed.milestoneLabel) {
    metaParts.push(elapsed.milestoneLabel);
  }
  if (!elapsed.isBefore) {
    metaParts.push(`第 ${elapsed.dayNumber} 天`);
  }
  if (elapsed.years >= 1 && overYearMode === 'years_months_days') {
    metaParts.push(`共 ${elapsed.totalMonths} 个月`);
  }
  metaParts.push(`累计 ${elapsed.totalHours.toLocaleString('en-US')} 小时`);

  return {
    headline,
    metaLine: metaParts.join(' · '),
  };
}

/**
 * 解析当前审片台实际生效的时间基准：
 * 1) `activeAnchorIdOverride === '__off__'` -> 强制隐藏
 * 2) `activeAnchorIdOverride` 命中有效基准 -> 优先使用临时覆写
 * 3) `presetTimeAnchorId` 命中有效基准 -> 跟随当前相机预设自动激活
 * 4) 否则返回 `null`（平时零打扰）
 */
export function resolveEffectiveTimeAnchor(
  config: TimeAnchorConfig,
  presetTimeAnchorId?: string | null,
): TimeAnchor | null {
  if (!config || config.anchors.length === 0) return null;
  if (config.activeAnchorIdOverride === TIME_ANCHOR_OVERRIDE_OFF) return null;
  if (config.activeAnchorIdOverride) {
    const matched = config.anchors.find((a) => a.id === config.activeAnchorIdOverride);
    if (matched) return matched;
  }
  if (presetTimeAnchorId) {
    const presetMatched = config.anchors.find((a) => a.id === presetTimeAnchorId);
    if (presetMatched) return presetMatched;
  }
  return null;
}

export function sanitizeTimeAnchor(raw: unknown): TimeAnchor | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Partial<TimeAnchor>;
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  const label = typeof obj.label === 'string' ? obj.label.trim() : '';
  const anchorTimestampMs =
    typeof obj.anchorTimestampMs === 'number' && Number.isFinite(obj.anchorTimestampMs)
      ? obj.anchorTimestampMs
      : NaN;
  if (!id || !label || !Number.isFinite(anchorTimestampMs)) return null;
  const emoji =
    typeof obj.emoji === 'string' && obj.emoji.trim() ? obj.emoji.trim().slice(0, 4) : '📅';
  const tzOffsetMinutes = parseTzOffsetMinutes(obj.tzOffsetMinutes);
  const updatedAt =
    typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) && obj.updatedAt >= 0
      ? Math.floor(obj.updatedAt)
      : undefined;

  return {
    id,
    label: label.slice(0, 24),
    emoji,
    anchorTimestampMs,
    ...(tzOffsetMinutes !== undefined ? { tzOffsetMinutes } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  };
}

export function sanitizeTimeAnchorConfig(raw: unknown): TimeAnchorConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_TIME_ANCHOR_CONFIG, anchors: [] };
  }
  const obj = raw as Partial<TimeAnchorConfig>;
  const anchors: TimeAnchor[] = [];
  const seenIds = new Set<string>();
  if (Array.isArray(obj.anchors)) {
    for (const item of obj.anchors) {
      const clean = sanitizeTimeAnchor(item);
      if (!clean || seenIds.has(clean.id)) continue;
      seenIds.add(clean.id);
      anchors.push(clean);
    }
  }
  const overYearMode: TimeAnchorOverYearMode =
    obj.overYearMode === 'total_months_days' ? 'total_months_days' : 'years_months_days';
  const displayMode: TimeAnchorDisplayMode =
    obj.displayMode === 'cumulative' ? 'cumulative' : 'compact';
  let activeAnchorIdOverride: string | null = null;
  if (typeof obj.activeAnchorIdOverride === 'string' && obj.activeAnchorIdOverride.trim()) {
    const token = obj.activeAnchorIdOverride.trim();
    if (token === TIME_ANCHOR_OVERRIDE_OFF || seenIds.has(token)) {
      activeAnchorIdOverride = token;
    }
  }
  return {
    anchors,
    overYearMode,
    displayMode,
    activeAnchorIdOverride,
  };
}

export function upsertTimeAnchor(
  config: TimeAnchorConfig,
  draft: Omit<TimeAnchor, 'id' | 'updatedAt'> & { id?: string },
  nowTs = Date.now(),
): { config: TimeAnchorConfig; saved: TimeAnchor } {
  const id = draft.id && draft.id.trim() ? draft.id.trim() : `anchor-${nowTs}`;
  const clean = sanitizeTimeAnchor({
    ...draft,
    id,
    updatedAt: nowTs,
  });
  if (!clean) {
    throw new Error('时间基准参数无效');
  }
  const exists = config.anchors.some((a) => a.id === id);
  const nextAnchors = exists
    ? config.anchors.map((a) => (a.id === id ? clean : a))
    : [...config.anchors, clean];
  return {
    config: {
      ...config,
      anchors: nextAnchors,
    },
    saved: clean,
  };
}

export function deleteTimeAnchor(
  config: TimeAnchorConfig,
  anchorId: string,
): TimeAnchorConfig {
  const nextAnchors = config.anchors.filter((a) => a.id !== anchorId);
  return {
    ...config,
    anchors: nextAnchors,
    activeAnchorIdOverride:
      config.activeAnchorIdOverride === anchorId ? null : config.activeAnchorIdOverride,
  };
}
