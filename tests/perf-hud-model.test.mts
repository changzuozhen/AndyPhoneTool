import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_PERF_HUD_CONFIG,
  PERF_HUD_ANOMALY_THROTTLE_MS,
  PERF_HUD_PRESETS,
  applyPerfHudPreset,
  clampPerfHudOpacity,
  detectActivePerfHudPreset,
  evaluatePerfMetricSeverity,
  formatHudBytesCompact,
  formatHudSpeedCompact,
  formatThermalShortLabel,
  sanitizePerfHudConfig,
  shouldEmitPerfHudAnomaly,
  stepPerfHudHysteresis,
  togglePerfHudMetric,
} from '../src/lib/diagnostics/perfHudModel.ts';

test('default config starts disabled with valid metrics', () => {
  assert.equal(DEFAULT_PERF_HUD_CONFIG.enabled, false);
  assert.equal(DEFAULT_PERF_HUD_CONFIG.layout, 'pill');
  assert.equal(DEFAULT_PERF_HUD_CONFIG.theme, 'glass');
  assert.equal(DEFAULT_PERF_HUD_CONFIG.onlyShowOnAlert, false);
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
    onlyShowOnAlert: true,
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
  assert.equal(sanitized.onlyShowOnAlert, true);
});

test('sanitizePerfHudConfig defaults onlyShowOnAlert to false for legacy payloads', () => {
  const legacy = sanitizePerfHudConfig({ enabled: true, layout: 'strip' });
  assert.equal(legacy.onlyShowOnAlert, false);
  const invalid = sanitizePerfHudConfig({ onlyShowOnAlert: 'yes' });
  assert.equal(invalid.onlyShowOnAlert, false);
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

test('stepPerfHudHysteresis holds alert for 2 cycles and upgrades immediately', () => {
  // ok -> warn enters immediately with 2-cycle hold
  let state = stepPerfHudHysteresis(undefined, 'warn', 2);
  assert.deepEqual(state, { effectiveSeverity: 'warn', holdRemaining: 2 });

  // 1st ok stays warn (hold 2 -> 1)
  state = stepPerfHudHysteresis(state, 'ok', 2);
  assert.deepEqual(state, { effectiveSeverity: 'warn', holdRemaining: 1 });

  // 2nd ok stays warn (hold 1 -> 0)
  state = stepPerfHudHysteresis(state, 'ok', 2);
  assert.deepEqual(state, { effectiveSeverity: 'warn', holdRemaining: 0 });

  // 3rd ok releases back to ok
  state = stepPerfHudHysteresis(state, 'ok', 2);
  assert.deepEqual(state, { effectiveSeverity: 'ok', holdRemaining: 0 });

  // warn -> critical upgrades immediately
  state = stepPerfHudHysteresis({ effectiveSeverity: 'warn', holdRemaining: 2 }, 'critical', 2);
  assert.deepEqual(state, { effectiveSeverity: 'critical', holdRemaining: 2 });

  // critical -> warn holds critical for 2 cycles
  state = stepPerfHudHysteresis(state, 'warn', 2);
  assert.deepEqual(state, { effectiveSeverity: 'critical', holdRemaining: 1 });
  state = stepPerfHudHysteresis(state, 'warn', 2);
  assert.deepEqual(state, { effectiveSeverity: 'critical', holdRemaining: 0 });
  state = stepPerfHudHysteresis(state, 'warn', 2);
  assert.deepEqual(state, { effectiveSeverity: 'warn', holdRemaining: 2 });
});

test('shouldEmitPerfHudAnomaly throttles same severity for 10s but allows warn->critical immediately', () => {
  const t0 = 1_000_000;
  // First event always emits
  assert.equal(shouldEmitPerfHudAnomaly(undefined, 'warn', t0), true);

  const prevWarn = { severity: 'warn' as const, timestamp: t0 };
  // Same severity within 10s is throttled
  assert.equal(shouldEmitPerfHudAnomaly(prevWarn, 'warn', t0 + 3_000), false);
  assert.equal(shouldEmitPerfHudAnomaly(prevWarn, 'warn', t0 + PERF_HUD_ANOMALY_THROTTLE_MS - 1), false);
  // Same severity at/after 10s emits again
  assert.equal(shouldEmitPerfHudAnomaly(prevWarn, 'warn', t0 + PERF_HUD_ANOMALY_THROTTLE_MS), true);

  // warn -> critical bypasses throttle immediately
  assert.equal(shouldEmitPerfHudAnomaly(prevWarn, 'critical', t0 + 1_000), true);

  // critical within 10s is throttled
  const prevCrit = { severity: 'critical' as const, timestamp: t0 + 1_000 };
  assert.equal(shouldEmitPerfHudAnomaly(prevCrit, 'critical', t0 + 5_000), false);
  assert.equal(shouldEmitPerfHudAnomaly(prevCrit, 'critical', t0 + 1_000 + PERF_HUD_ANOMALY_THROTTLE_MS), true);
});
