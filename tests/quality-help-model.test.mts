import assert from 'node:assert/strict';
import test from 'node:test';

import {
  getQualityHelpContent,
  type QualityHelpPageId,
} from '../src/lib/photo-cull/qualityHelpModel.ts';

const ALL_PAGES: readonly QualityHelpPageId[] = ['scan', 'triage', 'compare', 'settings'];

function collectAllText(content: ReturnType<typeof getQualityHelpContent>): string {
  const parts: string[] = [
    content.title,
    content.subtitle,
    content.safetyNotice,
    ...content.sections.flatMap((s) => [s.title, ...s.bullets]),
    ...(content.actions ?? []).flatMap((a) => [a.label, a.scope, a.description]),
    ...(content.legends ?? []).flatMap((l) => [l.badge, l.title, l.description]),
  ];
  return parts.join('\n');
}

test('全部 4 个帮助页面在 NAS 与本机模式下返回非空结构', () => {
  for (const page of ALL_PAGES) {
    for (const isNasMode of [true, false]) {
      const content = getQualityHelpContent(page, { isNasMode });
      assert.equal(content.page, page);
      assert.ok(content.title.trim().length > 0, `${page} (${isNasMode}) title empty`);
      assert.ok(content.subtitle.trim().length > 0, `${page} (${isNasMode}) subtitle empty`);
      assert.ok(content.safetyNotice.trim().length > 0, `${page} (${isNasMode}) safetyNotice empty`);
      assert.ok(content.sections.length > 0, `${page} (${isNasMode}) sections empty`);

      for (const section of content.sections) {
        assert.ok(section.id.trim().length > 0);
        assert.ok(section.title.trim().length > 0);
        assert.ok(section.bullets.length > 0);
        for (const bullet of section.bullets) {
          assert.ok(bullet.trim().length > 0);
        }
      }
    }
  }
});

test('NAS 模式红线：包含 1★ 淘汰且强调绝不直接删除原文件，不出现待删池措辞', () => {
  for (const page of ALL_PAGES) {
    const content = getQualityHelpContent(page, { isNasMode: true });
    const text = collectAllText(content);
    assert.match(text, /1★/, `NAS ${page} missing 1★`);
    assert.match(text, /绝不直接删除\s*NAS\s*原文件/, `NAS ${page} missing safety phrase`);
    assert.doesNotMatch(text, /待删池/, `NAS ${page} must not mention 待删池`);
  }
});

test('本机模式：明确说明加入本机「待删」池且可撤销', () => {
  for (const page of ALL_PAGES) {
    const content = getQualityHelpContent(page, { isNasMode: false });
    const text = collectAllText(content);
    assert.match(text, /待删/, `Local ${page} missing 待删`);
    assert.match(text, /撤销/, `Local ${page} missing 撤销`);
  }
});

test('scan 页覆盖手动触发、端侧 1024px、三档引擎、NAS 断点续扫/缓存/relay', () => {
  const nasScan = collectAllText(getQualityHelpContent('scan', { isNasMode: true }));
  assert.match(nasScan, /手动/);
  assert.match(nasScan, /1024px/);
  assert.match(nasScan, /Laplacian/);
  assert.match(nasScan, /NIMA/);
  assert.match(nasScan, /双引擎对比/);
  assert.match(nasScan, /断点续扫/);
  assert.match(nasScan, /4 GB/);
  assert.match(nasScan, /relay/);
});

test('triage 页明确原因 Tab、两区交互与批量按钮作用域', () => {
  const nasTriage = getQualityHelpContent('triage', { isNasMode: true });
  const text = collectAllText(nasTriage);
  for (const tab of ['失焦', '闭眼', '连拍次选', '曝光', '低质量']) {
    assert.match(text, new RegExp(tab));
  }
  assert.match(text, /高置信/);
  assert.match(text, /需对比/);
  assert.match(text, /已勾选/);
  assert.match(text, /误报/);
  assert.ok((nasTriage.actions?.length ?? 0) >= 4);
});

test('compare 页包含完整 actions 作用范围与胶片条全部 legends', () => {
  for (const isNasMode of [true, false]) {
    const content = getQualityHelpContent('compare', { isNasMode });
    const text = collectAllText(content);
    assert.match(text, /700pt/);
    assert.match(text, /A\/B/);
    assert.match(text, /疑点队列 X \/ Y · 待复核 N 张/);

    const actions = content.actions ?? [];
    assert.equal(actions.length, 6, `compare (${isNasMode}) should have 6 actions`);

    const actionLabels = actions.map((a) => a.label).join('|');
    const actionScopes = actions.map((a) => a.scope).join('|');
    assert.match(actionLabels, isNasMode ? /1★ 淘汰/ : /待删/);
    assert.match(actionLabels, /留/);
    assert.match(actionLabels, /留最佳，其余删/);
    assert.match(actionLabels, /参照/);
    assert.match(actionLabels, /误报/);
    assert.match(actionLabels, /下一个疑点/);

    assert.match(actionScopes, /左图 1 张/);
    assert.match(actionScopes, /整组连拍/);
    assert.match(actionScopes, /本机/);

    const legends = content.legends ?? [];
    assert.equal(legends.length, 6, `compare (${isNasMode}) should have 6 legends`);
    const badges = legends.map((l) => l.badge);
    assert.ok(badges.includes('左·疑'));
    assert.ok(badges.includes('疑'));
    assert.ok(badges.includes('参'));
    assert.ok(badges.includes(isNasMode ? '1★' : '待删'));
    assert.ok(badges.includes(isNasMode ? '3★' : '已留'));
    assert.ok(badges.includes('误'));
  }
});

test('settings 页说明 Apache-2.0、HTTPS/SHA-256、本地导入与双向同步', () => {
  const text = collectAllText(getQualityHelpContent('settings', { isNasMode: false }));
  assert.match(text, /Apache-2\.0/);
  assert.match(text, /idealo/i);
  assert.match(text, /HTTPS/);
  assert.match(text, /SHA-256/);
  assert.match(text, /\.mlmodel/);
  assert.match(text, /\.tflite/);
  assert.match(text, /回退/);
  assert.match(text, /同步/);
});
