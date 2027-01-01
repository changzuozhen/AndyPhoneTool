import assert from 'node:assert/strict';
import test from 'node:test';

import {
  APP_ICON_PREFS_STORAGE_KEY,
  APP_ICON_THEMES,
  DEBUG_NATIVE_ICON_NAME,
  DEFAULT_APP_ICON_PREFS,
  formatActiveAppIconLabel,
  getAppIconThemeMeta,
  inferPrefsFromNativeIconName,
  isAppIconThemeId,
  isNativeIconMatchingTarget,
  normalizeAppIconPreferences,
  parseAppIconPreferences,
  resolveTargetNativeIconName,
  serializeAppIconPreferences,
} from '../src/lib/appearance/appIconModel.ts';
import { matchesSettingsQuickJumpQuery } from '../src/lib/settings/settingsModel.ts';
import { classifyAsyncStorageEntry } from '../src/lib/storage/storagePolicy.ts';

test('APP_ICON_THEMES and storage key match exact native contract', () => {
  assert.equal(APP_ICON_PREFS_STORAGE_KEY, 'andy_tool_app_icon_prefs_v1');
  assert.equal(DEBUG_NATIVE_ICON_NAME, 'AppIconDebug');
  assert.deepEqual(DEFAULT_APP_ICON_PREFS, {
    selectedTheme: 'dial',
    debugInfoMode: false,
  });

  assert.deepEqual(
    APP_ICON_THEMES.map((t) => ({
      id: t.id,
      code: t.code,
      nativeIconName: t.nativeIconName,
      accentColor: t.accentColor,
      isDefault: Boolean(t.isDefault),
    })),
    [
      {
        id: 'dial',
        code: 'E',
        nativeIconName: 'AppIconDial',
        accentColor: '#4DA3FF',
        isDefault: true,
      },
      {
        id: 'multitool',
        code: 'D',
        nativeIconName: 'AppIconMultitool',
        accentColor: '#FFB347',
        isDefault: false,
      },
      {
        id: 'deck',
        code: 'F',
        nativeIconName: 'AppIconDeck',
        accentColor: '#7AD0FF',
        isDefault: false,
      },
      {
        id: 'prism',
        code: 'C',
        nativeIconName: 'AppIconPrism',
        accentColor: '#4DA3FF',
        isDefault: false,
      },
    ],
  );
});

test('isAppIconThemeId and getAppIconThemeMeta validate safely with default fallback', () => {
  for (const id of ['dial', 'multitool', 'deck', 'prism']) {
    assert.equal(isAppIconThemeId(id), true);
  }
  for (const bad of ['', null, undefined, 'debug', 'AppIconPrism', 123, {}]) {
    assert.equal(isAppIconThemeId(bad), false);
  }

  assert.equal(getAppIconThemeMeta('dial').isDefault, true);
  assert.equal(getAppIconThemeMeta('multitool').nativeIconName, 'AppIconMultitool');
  assert.equal(getAppIconThemeMeta('deck').nativeIconName, 'AppIconDeck');
  assert.equal(getAppIconThemeMeta('prism').nativeIconName, 'AppIconPrism');
  assert.equal(getAppIconThemeMeta('unknown' as 'dial').id, 'dial');
});

test('resolveTargetNativeIconName maps brand themes and prioritizes debug mode', () => {
  assert.equal(
    resolveTargetNativeIconName({ selectedTheme: 'dial', debugInfoMode: false }),
    'AppIconDial',
  );
  assert.equal(
    resolveTargetNativeIconName({ selectedTheme: 'multitool', debugInfoMode: false }),
    'AppIconMultitool',
  );
  assert.equal(
    resolveTargetNativeIconName({ selectedTheme: 'deck', debugInfoMode: false }),
    'AppIconDeck',
  );
  assert.equal(
    resolveTargetNativeIconName({ selectedTheme: 'prism', debugInfoMode: false }),
    'AppIconPrism',
  );

  for (const theme of ['dial', 'multitool', 'deck', 'prism'] as const) {
    assert.equal(
      resolveTargetNativeIconName({ selectedTheme: theme, debugInfoMode: true }),
      'AppIconDebug',
    );
  }
});

test('inferPrefsFromNativeIconName reconciles native state and preserves fallback in debug mode', () => {
  assert.deepEqual(inferPrefsFromNativeIconName(null, 'prism'), {
    selectedTheme: 'dial',
    debugInfoMode: false,
  });
  assert.deepEqual(inferPrefsFromNativeIconName(null, 'prism', { primaryIconIsDebug: true }), {
    selectedTheme: 'prism',
    debugInfoMode: true,
  });
  assert.deepEqual(inferPrefsFromNativeIconName('AppIconDial', 'prism'), {
    selectedTheme: 'dial',
    debugInfoMode: false,
  });
  assert.deepEqual(inferPrefsFromNativeIconName('', 'deck'), {
    selectedTheme: 'dial',
    debugInfoMode: false,
  });
  assert.deepEqual(inferPrefsFromNativeIconName('AppIconMultitool', 'dial'), {
    selectedTheme: 'multitool',
    debugInfoMode: false,
  });
  assert.deepEqual(inferPrefsFromNativeIconName('AppIconDeck', 'dial'), {
    selectedTheme: 'deck',
    debugInfoMode: false,
  });
  assert.deepEqual(inferPrefsFromNativeIconName('AppIconPrism', 'dial'), {
    selectedTheme: 'prism',
    debugInfoMode: false,
  });
  assert.deepEqual(inferPrefsFromNativeIconName('AppIconDebug', 'deck'), {
    selectedTheme: 'deck',
    debugInfoMode: true,
  });
  assert.deepEqual(inferPrefsFromNativeIconName('AppIconUnknown', 'multitool'), {
    selectedTheme: 'multitool',
    debugInfoMode: false,
  });

  // isNativeIconMatchingTarget avoids redundant alerts on clean primary while allowing recovery from primary debug override
  assert.equal(isNativeIconMatchingTarget(null, 'AppIconDial'), true);
  assert.equal(isNativeIconMatchingTarget(null, 'AppIconDial', { primaryIconIsDebug: true }), false);
  assert.equal(isNativeIconMatchingTarget('AppIconDial', 'AppIconDial', { primaryIconIsDebug: true }), true);
  assert.equal(isNativeIconMatchingTarget('AppIconDebug', 'AppIconDial'), false);
  assert.equal(isNativeIconMatchingTarget('AppIconDebug', 'AppIconDebug'), true);
});

test('parse, normalize, and serialize handle corrupt payloads cleanly', () => {
  assert.deepEqual(parseAppIconPreferences(null), DEFAULT_APP_ICON_PREFS);
  assert.deepEqual(parseAppIconPreferences(''), DEFAULT_APP_ICON_PREFS);
  assert.deepEqual(parseAppIconPreferences('{invalid-json'), DEFAULT_APP_ICON_PREFS);
  assert.deepEqual(parseAppIconPreferences('[]'), DEFAULT_APP_ICON_PREFS);

  assert.deepEqual(
    parseAppIconPreferences('{"selectedTheme":"prism","debugInfoMode":true}'),
    { selectedTheme: 'prism', debugInfoMode: true },
  );
  assert.deepEqual(
    parseAppIconPreferences('{"selectedTheme":"invalid","debugInfoMode":"yes"}'),
    DEFAULT_APP_ICON_PREFS,
  );
  assert.deepEqual(
    normalizeAppIconPreferences(
      { debugInfoMode: true },
      { selectedTheme: 'deck', debugInfoMode: false },
    ),
    { selectedTheme: 'deck', debugInfoMode: true },
  );

  const raw = serializeAppIconPreferences({ selectedTheme: 'multitool', debugInfoMode: true });
  assert.equal(raw, '{"selectedTheme":"multitool","debugInfoMode":true}');
  assert.deepEqual(parseAppIconPreferences(raw), {
    selectedTheme: 'multitool',
    debugInfoMode: true,
  });
});

test('formatActiveAppIconLabel reflects default, alternate, and pending debug restore state', () => {
  assert.equal(
    formatActiveAppIconLabel({ selectedTheme: 'dial', debugInfoMode: false }),
    '方案 E · 精密表盘旋钮（默认）',
  );
  assert.equal(
    formatActiveAppIconLabel({ selectedTheme: 'prism', debugInfoMode: false }),
    '方案 C · 光学玻璃棱镜',
  );
  assert.equal(
    formatActiveAppIconLabel({ selectedTheme: 'deck', debugInfoMode: true }),
    '调试信息模式（关闭后恢复 F · 玻璃滑卡）',
  );
});

test('storagePolicy classifies andy_tool_app_icon_prefs_v1 as protected preferences_config', () => {
  const report = classifyAsyncStorageEntry(
    APP_ICON_PREFS_STORAGE_KEY,
    '{"selectedTheme":"deck","debugInfoMode":true}',
  );
  assert.equal(report.key, 'andy_tool_app_icon_prefs_v1');
  assert.equal(report.category, 'preferences_config');
  assert.equal(report.parseHealthy, true);
  assert.equal(report.canClearInL3, false);
  assert.equal(report.summaryText, '主题: deck · 调试图标模式: 开');

  const badReport = classifyAsyncStorageEntry(APP_ICON_PREFS_STORAGE_KEY, '{broken');
  assert.equal(badReport.parseHealthy, false);
  assert.equal(badReport.canClearInL3, false);
});

test('settings quick jump recognizes appearance, icon, theme, splash, and debug-icon keywords', () => {
  for (const hit of [
    '图标',
    '桌面图标',
    '外观',
    '主题',
    '开机图',
    '启动图',
    '调试图标',
    'icon',
    'THEME',
    'splash',
    'debug-icon',
    'appearance',
  ]) {
    assert.equal(matchesSettingsQuickJumpQuery(hit), true, `expected quick jump match for ${hit}`);
  }
});
