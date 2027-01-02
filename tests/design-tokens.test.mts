import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AFFORDANCE_SPEC_RULES,
  DesignTokens,
  Primitives,
  computeMinTouchHitSlop,
  computeWcagContrastRatio,
  resolveTonePalette,
} from '../src/constants/designTokens.ts';
import { matchesDesignSystemQuickJumpQuery } from '../src/lib/settings/settingsModel.ts';

test('DesignTokens enforce distinct shape grammar for interactive vs read-only', () => {
  assert.equal(DesignTokens.radius.pill, 999);
  assert.ok(DesignTokens.radius.sm <= 6);
  assert.ok(DesignTokens.radius.xs <= 5);
  assert.notEqual(String(DesignTokens.surface.recessed), String(DesignTokens.surface.elevated));
  assert.ok(AFFORDANCE_SPEC_RULES.length >= 4);
});

test('bright solid button foregrounds satisfy WCAG AA+ contrast', () => {
  const accentRatio = computeWcagContrastRatio(
    DesignTokens.text.onBright,
    Primitives.blue.solid,
  );
  const warmRatio = computeWcagContrastRatio(
    DesignTokens.text.onBright,
    Primitives.amber.solid,
  );
  const successRatio = computeWcagContrastRatio(
    DesignTokens.text.onBright,
    Primitives.green.solid,
  );

  assert.ok(accentRatio >= 7, `expected accent contrast >= 7, got ${accentRatio}`);
  assert.ok(warmRatio >= 7, `expected warm contrast >= 7, got ${warmRatio}`);
  assert.ok(successRatio >= 7, `expected success contrast >= 7, got ${successRatio}`);
});

test('computeMinTouchHitSlop expands small controls to at least 44pt', () => {
  assert.equal(computeMinTouchHitSlop(44, 44), undefined);
  assert.equal(computeMinTouchHitSlop(48, 120), undefined);
  assert.deepEqual(computeMinTouchHitSlop(30, 30), {
    top: 7,
    bottom: 7,
    left: 7,
    right: 7,
  });
  assert.deepEqual(computeMinTouchHitSlop(28, 60), {
    top: 8,
    bottom: 8,
    left: 0,
    right: 0,
  });
});

test('resolveTonePalette maps all semantic tones consistently', () => {
  for (const tone of ['neutral', 'accent', 'warm', 'success', 'danger'] as const) {
    const palette = resolveTonePalette(tone);
    assert.ok(palette.solid.startsWith('#'));
    assert.ok(palette.onSolid.startsWith('#'));
    assert.ok(palette.softBg.startsWith('rgba('));
    assert.ok(palette.ghostBg.startsWith('rgba('));
  }
});

test('matchesDesignSystemQuickJumpQuery matches token/design keywords', () => {
  for (const hit of ['design', 'Token', 'tokens', '组件规范', '设计规范', '调色板']) {
    assert.equal(matchesDesignSystemQuickJumpQuery(hit), true, `expected hit: ${hit}`);
  }
  for (const miss of ['', 'photo', 'nas', '网速']) {
    assert.equal(matchesDesignSystemQuickJumpQuery(miss), false, `expected miss: ${miss}`);
  }
});
