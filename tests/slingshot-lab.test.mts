import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';

import {
  buildEmbeddedSlingshotHtml,
  expandLightDarkCss,
  MAX_EXPORT_CONFIG_BYTES,
  parseSlingshotBridgeMessage,
} from '../src/lib/slingshot-lab/bridge.ts';
import {
  SLINGSHOT_LAB_FRAGMENT_HTML,
  SLINGSHOT_LAB_META,
} from '../src/lib/slingshot-lab/slingshotHtmlBundle.generated.ts';

test('expandLightDarkCss: 正确处理嵌套 rgba/color-mix 括号与注释字符串', () => {
  const sampleCss = `
    .demo {
      color: light-dark(#17211b, #eef5ef);
      background: light-dark(rgba(255, 255, 255, 0.9), color-mix(in srgb, rgba(15, 17, 23, 0.8) 70%, #ffffff));
      border-color: light-dark(
        color-mix(in srgb, var(--a, rgb(1, 2, 3)) 20%, transparent),
        rgba(200, 210, 220, 0.35)
      );
      --custom: my-light-dark(a, b);
    }
    .commented {
      content: light-dark("a, ) b", 'c, ( d');
      /* 含干扰符号 , ) */
      outline-color: light-dark(#111, /* inner, ) */ #eee);
    }
  `;

  const light = expandLightDarkCss(sampleCss, 'light');
  assert.match(light, /color:\s*#17211b;/);
  assert.match(light, /background:\s*rgba\(255, 255, 255, 0\.9\);/);
  assert.match(
    light,
    /border-color:\s*color-mix\(in srgb, var\(--a, rgb\(1, 2, 3\)\) 20%, transparent\);/,
  );
  assert.match(light, /content:\s*"a, \) b";/);
  assert.match(light, /outline-color:\s*#111;/);
  assert.match(light, /--custom:\s*my-light-dark\(a, b\);/);
  assert.equal(/(?<![A-Za-z0-9_-])light-dark\(/i.test(light), false);

  const dark = expandLightDarkCss(sampleCss, 'dark');
  assert.match(dark, /color:\s*#eef5ef;/);
  assert.match(
    dark,
    /background:\s*color-mix\(in srgb, rgba\(15, 17, 23, 0\.8\) 70%, #ffffff\);/,
  );
  assert.match(dark, /border-color:\s*rgba\(200, 210, 220, 0\.35\);/);
  assert.match(dark, /content:\s*'c, \( d';/);
  assert.match(dark, /outline-color:\s*\/\* inner, \) \*\/ #eee;/);
  assert.equal(/(?<![A-Za-z0-9_-])light-dark\(/i.test(dark), false);
});

test('buildEmbeddedSlingshotHtml: 基于真实离线 HTML 片段生成无外链、无未展开 light-dark 的完整文档', () => {
  assert.equal(SLINGSHOT_LAB_META.sourceRepo, 'changzuozhen/slingshot-aim-lab');
  assert.equal(SLINGSHOT_LAB_META.schemaVersion, 4);
  assert.ok(SLINGSHOT_LAB_FRAGMENT_HTML.includes('slingshot-aim-explainer'));

  for (const theme of ['dark', 'light'] as const) {
    const html = buildEmbeddedSlingshotHtml(SLINGSHOT_LAB_FRAGMENT_HTML, theme);

    assert.match(html, new RegExp(`^<!doctype html>\\s*<html lang="zh-CN" data-andy-theme="${theme}">`, 'i'));
    assert.ok(html.includes('id="slingshot-aim-explainer"'));
    assert.ok(html.includes('window.__ANDY_SLINGSHOT_BRIDGE__'));
    assert.ok(html.includes('const configSchemaVersion = 4;'));

    // 双主题变量声明均已注入且零残留 light-dark(
    assert.equal(/(?<![A-Za-z0-9_-])light-dark\(/i.test(html), false);
    assert.ok(html.includes('html[data-andy-theme="dark"]'));
    assert.ok(html.includes('html[data-andy-theme="light"]'));
    assert.ok(html.includes('--ss-ld-0:'));

    // 移动端隐藏悬浮按钮与禁用 resize 的保护样式
    assert.ok(html.includes('[data-action="float-view"]'));
    assert.ok(html.includes('[data-action="float-trajectory"]'));
    assert.ok(html.includes('resize: none !important;'));

    // 完全离线：零外链 script/link
    assert.equal(/<script\b[^>]*\bsrc\s*=/i.test(html), false);
    assert.equal(/<link\b[^>]*\bhref\s*=/i.test(html), false);

    // 校验所有内联 <script> 语法完整，确保未损坏源 JS 的模板字符串与 ${...}
    const scriptMatches = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
    assert.ok(scriptMatches.length >= 2);
    for (let i = 0; i < scriptMatches.length; i += 1) {
      new vm.Script(scriptMatches[i][1], { filename: `embedded-script-${i}.js` });
    }
  }
});

test('buildEmbeddedSlingshotHtml: 不破坏源 JS 中的反引号与 ${...} 模板插值', () => {
  const fragment = `
    <div id="slingshot-aim-explainer">
      <style>
        #slingshot-aim-explainer { color: light-dark(#111, #eee); }
      </style>
      <script>
        const label = '弹道';
        const msg = \`当前：\${label} ($\${1 + 1})\`;
      </script>
    </div>
  `;
  const html = buildEmbeddedSlingshotHtml(fragment, 'dark');
  assert.ok(html.includes('const msg = `当前：${label} ($${1 + 1})`;'));
  assert.equal(/light-dark\(/i.test(html), false);
});

test('parseSlingshotBridgeMessage: 校验合法事件与拒绝非法/超限消息', () => {
  assert.deepEqual(parseSlingshotBridgeMessage(JSON.stringify({ type: 'ready' })), {
    type: 'ready',
  });
  assert.deepEqual(parseSlingshotBridgeMessage({ type: 'request-import-config' }), {
    type: 'request-import-config',
  });
  assert.deepEqual(
    parseSlingshotBridgeMessage(
      JSON.stringify({ type: 'summary', text: '  命中率 82% · 上抬 1.4 cm  ' }),
    ),
    { type: 'summary', text: '命中率 82% · 上抬 1.4 cm' },
  );
  assert.deepEqual(
    parseSlingshotBridgeMessage({
      type: 'export-config',
      filename: 'slingshot-aim.json',
      content: '{"schemaVersion":4}',
    }),
    {
      type: 'export-config',
      filename: 'slingshot-aim.json',
      content: '{"schemaVersion":4}',
    },
  );

  // 非法输入
  assert.equal(parseSlingshotBridgeMessage('not-json'), null);
  assert.equal(parseSlingshotBridgeMessage(null), null);
  assert.equal(parseSlingshotBridgeMessage([]), null);
  assert.equal(parseSlingshotBridgeMessage({ type: 'unknown' }), null);
  assert.equal(parseSlingshotBridgeMessage({ type: 'summary', text: '   ' }), null);
  assert.equal(
    parseSlingshotBridgeMessage({ type: 'export-config', filename: '', content: '{}' }),
    null,
  );
  assert.equal(
    parseSlingshotBridgeMessage({
      type: 'export-config',
      filename: 'a.json',
      content: 123,
    }),
    null,
  );

  // 恰好等于 128 KiB 允许通过，超过 128 KiB 拒绝
  const exactLimit = 'a'.repeat(MAX_EXPORT_CONFIG_BYTES);
  assert.ok(
    parseSlingshotBridgeMessage({
      type: 'export-config',
      filename: 'exact.json',
      content: exactLimit,
    }),
  );
  const overLimit = 'a'.repeat(MAX_EXPORT_CONFIG_BYTES + 1);
  assert.equal(
    parseSlingshotBridgeMessage({
      type: 'export-config',
      filename: 'too-big.json',
      content: overLimit,
    }),
    null,
  );

  // 多字节 UTF-8 超限检测
  const multibyteOverLimit = '中'.repeat(Math.ceil(MAX_EXPORT_CONFIG_BYTES / 3) + 1);
  assert.equal(
    parseSlingshotBridgeMessage({
      type: 'export-config',
      filename: 'utf8-big.json',
      content: multibyteOverLimit,
    }),
    null,
  );
});
