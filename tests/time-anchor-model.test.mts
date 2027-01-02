import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_TIME_ANCHOR_CONFIG,
  TIME_ANCHOR_OVERRIDE_OFF,
  computeCalendarElapsed,
  deleteTimeAnchor,
  formatAnchorDateTimeDisplay,
  formatTimeAnchorBadge,
  formatTimeAnchorDetail,
  parseLocalDateTimeInput,
  resolveEffectiveTimeAnchor,
  sanitizeTimeAnchorConfig,
  upsertTimeAnchor,
  type TimeAnchor,
  type TimeAnchorConfig,
} from '../src/lib/photo-cull/timeAnchorModel.ts';
import {
  sanitizeCameraPresetTombstones,
  upsertCameraPreset,
} from '../src/lib/photo-cull/cullPersistence.ts';
import { sanitizeCameraPresetForSync } from '../src/lib/photo-cull/nasCullSync.ts';

const UTC8 = 480;

function makeUtc8Ms(date: string, time = '00:00'): number {
  const parsed = parseLocalDateTimeInput(date, time, UTC8);
  assert.equal(parsed.ok, true);
  return parsed.value.timestampMs;
}

function makeSampleAnchor(date: string, time = '08:30', tz = UTC8): TimeAnchor {
  const parsed = parseLocalDateTimeInput(date, time, tz);
  assert.equal(parsed.ok, true);
  return {
    id: 'anchor-baby-1',
    label: '宝宝',
    emoji: '👶',
    anchorTimestampMs: parsed.value.timestampMs,
    tzOffsetMinutes: tz,
  };
}

test('parseLocalDateTimeInput validates calendar dates and times', () => {
  const ok = parseLocalDateTimeInput('2024-02-29', '09:15', UTC8);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.dateDisplay, '2024-02-29');
    assert.equal(ok.value.timeDisplay, '09:15');
    assert.equal(ok.value.tzOffsetMinutes, UTC8);
  }

  assert.equal(parseLocalDateTimeInput('2026-02-29', '09:15', UTC8).ok, false);
  assert.equal(parseLocalDateTimeInput('2026-04-31', '09:15', UTC8).ok, false);
  assert.equal(parseLocalDateTimeInput('2026-05-01', '24:00', UTC8).ok, false);
  assert.equal(parseLocalDateTimeInput('2026-13-01', '08:00', UTC8).ok, false);
  assert.equal(parseLocalDateTimeInput('not-a-date', '08:00', UTC8).ok, false);
});

test('computeCalendarElapsed handles same day, months/days/hours, and milestones', () => {
  const anchor = makeSampleAnchor('2026-01-31', '10:00');

  // 出生当天 5 小时 25 分
  const sameDay = computeCalendarElapsed(makeUtc8Ms('2026-01-31', '15:25'), anchor);
  assert.ok(sameDay);
  assert.equal(sameDay.isBefore, false);
  assert.equal(sameDay.totalDays, 0);
  assert.equal(sameDay.dayNumber, 1);
  assert.equal(sameDay.hours, 5);
  assert.equal(sameDay.minutes, 25);
  assert.equal(sameDay.milestoneLabel, '出生当天');
  assert.deepEqual(
    formatTimeAnchorBadge(sameDay, {
      overYearMode: 'years_months_days',
      displayMode: 'compact',
    }),
    { primary: '5时25分', milestoneLabel: '出生当天' },
  );

  // 月末 clamp：1月31日 -> 2月28日（平年满月）
  const oneMonthClamped = computeCalendarElapsed(makeUtc8Ms('2026-02-28', '10:00'), anchor);
  assert.ok(oneMonthClamped);
  assert.equal(oneMonthClamped.totalMonths, 1);
  assert.equal(oneMonthClamped.days, 0);
  assert.equal(oneMonthClamped.hours, 0);
  assert.equal(oneMonthClamped.milestoneLabel, '满月');

  // 月末后一天：1月31日 -> 3月1日 = 1月1天
  const marchFirst = computeCalendarElapsed(makeUtc8Ms('2026-03-01', '15:00'), anchor);
  assert.ok(marchFirst);
  assert.equal(marchFirst.totalMonths, 1);
  assert.equal(marchFirst.days, 1);
  assert.equal(marchFirst.hours, 5);

  // 3月12天5小时常规场景
  const anchor2 = makeSampleAnchor('2026-05-01', '08:00');
  const threeMonths = computeCalendarElapsed(makeUtc8Ms('2026-08-13', '13:00'), anchor2);
  assert.ok(threeMonths);
  assert.equal(threeMonths.totalMonths, 3);
  assert.equal(threeMonths.days, 12);
  assert.equal(threeMonths.hours, 5);
  assert.equal(threeMonths.dayNumber, 105);
  assert.deepEqual(
    formatTimeAnchorBadge(threeMonths, {
      overYearMode: 'years_months_days',
      displayMode: 'compact',
    }),
    { primary: '3月12天', secondary: '5时', milestoneLabel: null },
  );
  assert.deepEqual(
    formatTimeAnchorBadge(threeMonths, {
      overYearMode: 'years_months_days',
      displayMode: 'cumulative',
    }),
    { primary: '第105天', secondary: '5时', milestoneLabel: null },
  );

  // 百天（出生当天算第 1 天，totalDays === 99）
  const hundredthDay = computeCalendarElapsed(
    anchor2.anchorTimestampMs + 99 * 86_400_000 + 2 * 3_600_000,
    anchor2,
  );
  assert.ok(hundredthDay);
  assert.equal(hundredthDay.dayNumber, 100);
  assert.equal(hundredthDay.milestoneLabel, '百天');
});

test('computeCalendarElapsed respects overYearMode formatting and pre-birth photos', () => {
  const anchor = makeSampleAnchor('2025-05-01', '08:00');

  // 满 1 岁 2 个月 12 天 5 小时
  const overYear = computeCalendarElapsed(makeUtc8Ms('2026-07-13', '13:00'), anchor);
  assert.ok(overYear);
  assert.equal(overYear.years, 1);
  assert.equal(overYear.months, 2);
  assert.equal(overYear.totalMonths, 14);
  assert.equal(overYear.days, 12);
  assert.equal(overYear.hours, 5);

  const ymdBadge = formatTimeAnchorBadge(overYear, {
    overYearMode: 'years_months_days',
    displayMode: 'compact',
  });
  assert.equal(ymdBadge.primary, '1岁2月12天');
  assert.equal(ymdBadge.secondary, '5时');

  const totalMonthsBadge = formatTimeAnchorBadge(overYear, {
    overYearMode: 'total_months_days',
    displayMode: 'compact',
  });
  assert.equal(totalMonthsBadge.primary, '14月12天');
  assert.equal(totalMonthsBadge.secondary, '5时');

  const ymdDetail = formatTimeAnchorDetail(overYear, anchor, 'years_months_days');
  assert.match(ymdDetail.headline, /1 岁 2 个月 12 天 5 小时/);
  assert.match(ymdDetail.metaLine, /共 14 个月/);

  const totalMonthsDetail = formatTimeAnchorDetail(overYear, anchor, 'total_months_days');
  assert.match(totalMonthsDetail.headline, /14 个月 12 天 5 小时/);

  // 周岁精确日
  const birthday = computeCalendarElapsed(makeUtc8Ms('2026-05-01', '09:00'), anchor);
  assert.ok(birthday);
  assert.equal(birthday.milestoneLabel, '周岁');

  // 出生前（孕期）
  const before = computeCalendarElapsed(makeUtc8Ms('2025-04-17', '05:00'), anchor);
  assert.ok(before);
  assert.equal(before.isBefore, true);
  assert.equal(before.days, 14);
  assert.equal(before.hours, 3);
  assert.equal(before.milestoneLabel, null);
  assert.deepEqual(
    formatTimeAnchorBadge(before, {
      overYearMode: 'years_months_days',
      displayMode: 'compact',
    }),
    { primary: '前14天', secondary: '3时', milestoneLabel: null },
  );
  assert.match(
    formatTimeAnchorDetail(before, anchor, 'years_months_days').headline,
    /宝宝前：14 天 3 小时/,
  );

  // 无效时间戳返回 null
  assert.equal(computeCalendarElapsed(0, anchor), null);
  assert.equal(computeCalendarElapsed(NaN, anchor), null);
});

test('multi-anchor CRUD, timezone display, and preset binding resolution', () => {
  let cfg: TimeAnchorConfig = { ...DEFAULT_TIME_ANCHOR_CONFIG, anchors: [] };
  const baby1 = upsertTimeAnchor(
    cfg,
    {
      id: 'a1',
      label: '大宝',
      emoji: '👦',
      anchorTimestampMs: makeUtc8Ms('2024-03-10', '06:45'),
      tzOffsetMinutes: UTC8,
    },
    1000,
  );
  cfg = baby1.config;

  const baby2 = upsertTimeAnchor(
    cfg,
    {
      id: 'a2',
      label: '二宝',
      emoji: '👶',
      anchorTimestampMs: makeUtc8Ms('2026-06-01', '09:30'),
      tzOffsetMinutes: UTC8,
    },
    2000,
  );
  cfg = baby2.config;

  assert.equal(cfg.anchors.length, 2);
  assert.equal(formatAnchorDateTimeDisplay(cfg.anchors[1]).fullDisplay, '2026-06-01 09:30 (+08:00)');

  // 1) 默认跟随预设
  assert.equal(resolveEffectiveTimeAnchor(cfg, 'a2')?.id, 'a2');
  assert.equal(resolveEffectiveTimeAnchor(cfg, null), null);

  // 2) 临时覆写优先于预设
  assert.equal(
    resolveEffectiveTimeAnchor({ ...cfg, activeAnchorIdOverride: 'a1' }, 'a2')?.id,
    'a1',
  );

  // 3) 临时隐藏覆盖预设
  assert.equal(
    resolveEffectiveTimeAnchor({ ...cfg, activeAnchorIdOverride: TIME_ANCHOR_OVERRIDE_OFF }, 'a2'),
    null,
  );

  // 4) 删除正在覆写的基准后自动回退 null
  const afterDelete = deleteTimeAnchor({ ...cfg, activeAnchorIdOverride: 'a1' }, 'a1');
  assert.equal(afterDelete.anchors.length, 1);
  assert.equal(afterDelete.activeAnchorIdOverride, null);

  // 5) sanitize 剔除悬空覆写并兜底非法枚举
  const sanitized = sanitizeTimeAnchorConfig({
    anchors: cfg.anchors,
    overYearMode: 'invalid',
    displayMode: 'cumulative',
    activeAnchorIdOverride: 'missing-id',
  });
  assert.equal(sanitized.overYearMode, 'years_months_days');
  assert.equal(sanitized.displayMode, 'cumulative');
  assert.equal(sanitized.activeAnchorIdOverride, null);
});

test('CameraReviewPreset preserves timeAnchorId across persistence and sync sanitizers', () => {
  const presets = upsertCameraPreset(
    [],
    {
      id: 'preset-baby',
      name: '宝宝微单',
      space: 'shared',
      folderPath: '/baby-inbox',
      enableStemGrouping: true,
      defaultFilter: 'unrated',
      starOnlyGuard: true,
      timeAnchorId: 'anchor-baby-1',
    },
    'preset-baby',
    12345,
  );
  assert.equal(presets[0].timeAnchorId, 'anchor-baby-1');

  const synced = sanitizeCameraPresetForSync(presets[0]);
  assert.ok(synced);
  assert.equal(synced.timeAnchorId, 'anchor-baby-1');

  const tombstones = sanitizeCameraPresetTombstones([
    { ...presets[0], deletedAt: 20000 },
  ]);
  assert.equal(tombstones[0].timeAnchorId, 'anchor-baby-1');

  const cleared = upsertCameraPreset(
    presets,
    {
      ...presets[0],
      timeAnchorId: null,
    },
    'preset-baby',
    12350,
  );
  assert.equal('timeAnchorId' in cleared[0], false);
});
