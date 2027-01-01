import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_PERF_HUD_CONFIG,
  PERF_HUD_PRESETS,
  applyPerfHudPreset,
  clampPerfHudOpacity,
  detectActivePerfHudPreset,
  evaluatePerfMetricSeverity,
  formatHudBytesCompact,
  formatHudSpeedCompact,
  formatThermalShortLabel,
  sanitizePerfHudConfig,
  togglePerfHudMetric,
} from '../src/lib/diagnostics/perfHudModel.ts';

test('default config starts disabled with valid metrics', () => {
  assert.equal(DEFAULT_PERF_HUD_CONFIG.enabled, false);
  assert.equal(DEFAULT_PERF_HUD_CONFIG.layout, 'pill');
  assert.equal(DEFAULT_PERF_HUD_CONFIG.theme, 'glass');
  assert.ok(DEFAULT_PERF_HUD_CONFIG.metrics.includes('fps'));
  assert.ok(DEFAULT_PERF_HUD_CONFIG.metrics.includes('memAvail'));
});

test('sanitizePerfHudConfig clamps invalid values and deduplicates metrics', () => {
  const sanitized = sanitizePerfHudConfig({
    enabled: true,
    layout: 'unknown',
    theme: 'obsidian',
    size: 'lg',
    stripPosition: 'bottom',
    opacity: 0.1,
    intervalMs: 777,
    metrics: ['fps', 'bad_key', 'fps', 'net'],
    passThrough: true,
    showLabels: false,
    autoWarnHighlight: false,
  });

  assert.equal(sanitized.enabled, true);
  assert.equal(sanitized.layout, 'pill');
  assert.equal(sanitized.theme, 'obsidian');
  assert.equal(sanitized.size, 'lg');
  assert.equal(sanitized.stripPosition, 'bottom');
  assert.equal(sanitized.opacity, 0.35);
  assert.equal(sanitized.intervalMs, 1000);
  assert.deepEqual(sanitized.metrics, ['fps', 'net']);
  assert.equal(sanitized.passThrough, true);
  assert.equal(sanitized.showLabels, false);
  assert.equal(sanitized.autoWarnHighlight, false);
});

test('sanitizePerfHudConfig falls back to default metrics when empty', () => {
  const sanitized = sanitizePerfHudConfig({ metrics: ['invalid'] });
  assert.deepEqual(sanitized.metrics, DEFAULT_PERF_HUD_CONFIG.metrics);
  assert.equal(clampPerfHudOpacity(2.4, 0.9), 1);
  assert.equal(clampPerfHudOpacity(Number.NaN, 0.85), 0.85);
});

test('togglePerfHudMetric preserves canonical order and never removes last item', () => {
  const added = togglePerfHudMetric(['fps', 'net'], 'cpu');
  assert.deepEqual(added, ['fps', 'cpu', 'net']);

  const removed = togglePerfHudMetric(['fps', 'cpu'], 'fps');
  assert.deepEqual(removed, ['cpu']);

  const keptLast = togglePerfHudMetric(['cpu'], 'cpu');
  assert.deepEqual(keptLast, ['cpu']);
});

test('presets apply cleanly and detectActivePerfHudPreset identifies matches', () => {
  for (const preset of PERF_HUD_PRESETS) {
    const applied = applyPerfHudPreset(DEFAULT_PERF_HUD_CONFIG, preset.id, {
      autoEnable: true,
    });
    assert.equal(applied.enabled, true);
    assert.equal(detectActivePerfHudPreset(applied), preset.id);
  }

  const tweaked = {
    ...applyPerfHudPreset(DEFAULT_PERF_HUD_CONFIG, 'cull_strip'),
    opacity: 0.99,
  };
  assert.equal(detectActivePerfHudPreset(tweaked), null);
});

test('evaluatePerfMetricSeverity flags FPS, jank, CPU, memory, and thermal risks', () => {
  const base = {
    platform: 'ios' as const,
    running: true,
    timestamp: 1,
    fps: 120,
    jankCount: 0,
    worstFrameMs: 8.3,
    cpuPercent: 20,
    memAvailBytes: 1800 * 1024 * 1024,
    thermalState: 'nominal' as const,
    batteryTempC: 32,
  };

  assert.equal(evaluatePerfMetricSeverity('fps', base), 'ok');
  assert.equal(evaluatePerfMetricSeverity('fps', { ...base, fps: 42 }), 'warn');
  assert.equal(evaluatePerfMetricSeverity('fps', { ...base, fps: 24 }), 'critical');
  assert.equal(evaluatePerfMetricSeverity('jank', { ...base, jankCount: 3 }), 'warn');
  assert.equal(evaluatePerfMetricSeverity('jank', { ...base, jankCount: 9 }), 'critical');
  assert.equal(evaluatePerfMetricSeverity('cpu', { ...base, cpuPercent: 72 }), 'warn');
  assert.equal(evaluatePerfMetricSeverity('cpu', { ...base, cpuPercent: 91 }), 'critical');
  assert.equal(evaluatePerfMetricSeverity('memAvail', { ...base, memAvailBytes: 380 * 1024 * 1024 }), 'warn');
  assert.equal(evaluatePerfMetricSeverity('memAvail', { ...base, memAvailBytes: 180 * 1024 * 1024 }), 'critical');
  assert.equal(evaluatePerfMetricSeverity('thermal', { ...base, thermalState: 'serious' }), 'warn');
  assert.equal(evaluatePerfMetricSeverity('thermal', { ...base, thermalState: 'critical' }), 'critical');
});

test('compact formatters produce concise HUD text', () => {
  assert.equal(formatHudBytesCompact(null), '—');
  assert.equal(formatHudBytesCompact(412 * 1024 * 1024), '412M');
  assert.equal(formatHudBytesCompact(1.84 * 1024 * 1024 * 1024), '1.8G');
  assert.equal(formatHudSpeedCompact(512), '512B');
  assert.equal(formatHudSpeedCompact(42 * 1024), '42K');
  assert.equal(formatHudSpeedCompact(6.4 * 1024 * 1024), '6.4M');
  assert.equal(formatThermalShortLabel('nominal'), '凉');
  assert.equal(formatThermalShortLabel('fair'), '温');
  assert.equal(formatThermalShortLabel('serious'), '热');
  assert.equal(formatThermalShortLabel('critical'), '烫');
});
