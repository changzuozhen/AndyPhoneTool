import assert from 'node:assert/strict';
import test from 'node:test';

import { LogRingBuffer } from '../src/lib/diagnostics/logFormat.ts';
import {
  DEFAULT_PERF_MONITOR_PREFS,
  PERF_MONITOR_PREFS_KEY,
  buildAllPerfMonitorsPatch,
  countEnabledPerfMonitors,
  sanitizePerfMonitorPreferences,
} from '../src/lib/diagnostics/perfMonitorModel.ts';
import { matchesSettingsQuickJumpQuery } from '../src/lib/settings/settingsModel.ts';
import { classifyAsyncStorageEntry } from '../src/lib/storage/storagePolicy.ts';

test('perfMonitorModel defaults all heavy monitors off and sanitizes invalid values', () => {
  assert.equal(DEFAULT_PERF_MONITOR_PREFS.liveFpsEnabled, false);
  assert.equal(DEFAULT_PERF_MONITOR_PREFS.liveSensorsEnabled, false);
  assert.equal(DEFAULT_PERF_MONITOR_PREFS.telemetryPollingEnabled, false);
  assert.equal(DEFAULT_PERF_MONITOR_PREFS.sensorIntervalMs, 300);
  assert.equal(DEFAULT_PERF_MONITOR_PREFS.telemetryPollingIntervalMs, 5000);
  assert.equal(countEnabledPerfMonitors(DEFAULT_PERF_MONITOR_PREFS), 0);

  const sanitized = sanitizePerfMonitorPreferences({
    liveFpsEnabled: true,
    liveSensorsEnabled: 'invalid',
    telemetryPollingEnabled: true,
    telemetryPollingIntervalMs: 10000,
    sensorIntervalMs: 50,
  });
  assert.deepEqual(sanitized, {
    liveFpsEnabled: true,
    liveSensorsEnabled: false,
    telemetryPollingEnabled: true,
    telemetryPollingIntervalMs: 10000,
    sensorIntervalMs: 300,
  });
  assert.equal(countEnabledPerfMonitors(sanitized), 2);

  assert.deepEqual(buildAllPerfMonitorsPatch(true), {
    liveFpsEnabled: true,
    liveSensorsEnabled: true,
    telemetryPollingEnabled: true,
  });
  assert.deepEqual(buildAllPerfMonitorsPatch(false), {
    liveFpsEnabled: false,
    liveSensorsEnabled: false,
    telemetryPollingEnabled: false,
  });
});

test('storagePolicy recognizes perf monitor preferences key as protected config', () => {
  const report = classifyAsyncStorageEntry(
    PERF_MONITOR_PREFS_KEY,
    JSON.stringify({ liveFpsEnabled: true, liveSensorsEnabled: false, telemetryPollingEnabled: false }),
  );
  assert.equal(report.category, 'preferences_config');
  assert.equal(report.canClearInL3, false);
  assert.equal(report.parseHealthy, true);
  assert.match(report.summaryText, /1\/3/);
});

test('settings quick jump matches performance monitoring keywords', () => {
  assert.equal(matchesSettingsQuickJumpQuery('性能监控'), true);
  assert.equal(matchesSettingsQuickJumpQuery('FPS'), true);
  assert.equal(matchesSettingsQuickJumpQuery('传感器'), true);
  assert.equal(matchesSettingsQuickJumpQuery('无关词汇xyz'), false);
});

test('LogRingBuffer.getStats tracks total/warn/error counts incrementally across eviction and clear', () => {
  const buf = new LogRingBuffer(10, 0);
  assert.deepEqual(buf.getStats(), { total: 0, errorCount: 0, warnCount: 0 });

  for (let i = 0; i < 4; i += 1) {
    buf.append({ channel: 'net', level: 'warn', event: `w.${i}`, message: `warn ${i}`, ts: 1000 + i });
  }
  for (let i = 0; i < 3; i += 1) {
    buf.append({ channel: 'error', level: 'error', event: `e.${i}`, message: `err ${i}`, ts: 2000 + i });
  }
  for (let i = 0; i < 5; i += 1) {
    buf.append({ channel: 'action', level: 'info', event: `i.${i}`, message: `info ${i}`, ts: 3000 + i });
  }

  // Capacity is 10: oldest 2 warnings (w.0, w.1) evicted
  assert.deepEqual(buf.getStats(), { total: 10, errorCount: 3, warnCount: 2 });

  buf.clear();
  assert.deepEqual(buf.getStats(), { total: 0, errorCount: 0, warnCount: 0 });
});
