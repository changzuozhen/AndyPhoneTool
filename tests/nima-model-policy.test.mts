import assert from 'node:assert/strict';
import test from 'node:test';

import {
  NIMA_MODELS_DIR_NAME,
  NIMA_MODEL_LICENSE_NOTICE,
  NIMA_MODEL_MANIFEST,
  NIMA_MODEL_REGISTRY,
  QUALITY_ENGINE_PREF_KEY,
  createEmptyNimaModelsStatus,
  formatShortSha256,
  getNimaModelSpec,
  hasConfiguredNimaDownload,
  isNimaModelPairReady,
  normalizeSha256Hex,
  resolveQualityEngineFlagsForScan,
  sanitizeQualityEngineMode,
  shouldEnableNimaEngineForMode,
  validateNimaModelDownloadUrl,
  verifySha256Match,
} from '../src/lib/photo-cull/nimaModelPolicy.ts';

const VALID_HEX_A = '0123456789abcdef'.repeat(4);
const VALID_HEX_B = 'fedcba9876543210'.repeat(4);

test('常量、登记表与 Apache-2.0 idealo 许可声明完整', () => {
  assert.equal(QUALITY_ENGINE_PREF_KEY, 'andy_tool_photo_cull_quality_engine_v1');
  assert.equal(NIMA_MODELS_DIR_NAME, 'nima-models');

  assert.match(NIMA_MODEL_LICENSE_NOTICE, /Apache-2\.0/);
  assert.match(NIMA_MODEL_LICENSE_NOTICE, /idealo/i);
  assert.equal(NIMA_MODEL_MANIFEST.license, 'Apache-2.0');
  assert.equal(NIMA_MODEL_MANIFEST.author, 'idealo');

  for (const platform of ['ios', 'android'] as const) {
    for (const kind of ['technical', 'aesthetic'] as const) {
      const spec = getNimaModelSpec(platform, kind);
      assert.equal(spec.platform, platform);
      assert.equal(spec.kind, kind);
      assert.ok(spec.filename.length > 0);
      assert.ok(spec.version.length > 0);
      assert.equal(NIMA_MODEL_REGISTRY[platform][kind], spec);
      // 严禁预置未核验的假直链或假 SHA-256
      if (!spec.downloadUrl && !spec.sha256) {
        assert.equal(hasConfiguredNimaDownload(spec), false);
      } else {
        assert.equal(validateNimaModelDownloadUrl(spec.downloadUrl).ok, true);
        assert.ok(normalizeSha256Hex(spec.sha256) !== null);
      }
    }
  }
});

test('sanitizeQualityEngineMode 规整合法值并安全回退 system', () => {
  assert.equal(sanitizeQualityEngineMode('system'), 'system');
  assert.equal(sanitizeQualityEngineMode('nima'), 'nima');
  assert.equal(sanitizeQualityEngineMode('compare'), 'compare');

  assert.equal(sanitizeQualityEngineMode('NIMA'), 'system');
  assert.equal(sanitizeQualityEngineMode('invalid'), 'system');
  assert.equal(sanitizeQualityEngineMode(''), 'system');
  assert.equal(sanitizeQualityEngineMode(null), 'system');
  assert.equal(sanitizeQualityEngineMode(undefined), 'system');
  assert.equal(sanitizeQualityEngineMode(123), 'system');
});

test('validateNimaModelDownloadUrl 仅允许公网 HTTPS，拒绝私网/localhost/凭据', () => {
  const okCases = [
    'https://huggingface.co/example/nima/resolve/main/nima_technical.mlmodel',
    'https://cdn.example.org/models/nima_aesthetic.tflite',
    'https://172.15.0.1/model.tflite',
    'https://172.32.0.1/model.tflite',
    'https://192.169.1.1/model.tflite',
  ];
  for (const url of okCases) {
    const res = validateNimaModelDownloadUrl(url);
    assert.equal(res.ok, true, `expected allowed: ${url}`);
  }

  const badCases = [
    '',
    '   ',
    'not-a-url',
    'http://cdn.example.org/nima.tflite',
    'file:///tmp/demo/nima.mlmodel',
    'ftp://cdn.example.org/nima.tflite',
    'https://user:pass@cdn.example.org/nima.tflite',
    'https://localhost/nima.tflite',
    'https://sub.localhost/nima.tflite',
    'https://nas.local/nima.tflite',
    'https://api.internal/nima.tflite',
    'https://router.lan/nima.tflite',
    'https://127.0.0.1/nima.tflite',
    'https://127.255.0.1/nima.tflite',
    'https://0.0.0.0/nima.tflite',
    'https://10.0.0.1/nima.tflite',
    'https://100.64.0.1/nima.tflite',
    'https://169.254.169.254/latest/meta-data',
    'https://172.16.0.1/nima.tflite',
    'https://172.31.255.254/nima.tflite',
    'https://192.168.1.10/nima.tflite',
    'https://224.0.0.1/nima.tflite',
    'https://[::1]/nima.tflite',
    'https://[::]/nima.tflite',
    'https://[fc00::1]/nima.tflite',
    'https://[fd12:3456::1]/nima.tflite',
    'https://[fe80::1]/nima.tflite',
    'https://[::ffff:127.0.0.1]/nima.tflite',
    'https://[::ffff:192.168.1.5]/nima.tflite',
  ];
  for (const url of badCases) {
    const res = validateNimaModelDownloadUrl(url);
    assert.equal(res.ok, false, `expected rejected: ${url}`);
  }
});

test('verifySha256Match 大小写不敏感且拒绝非法/不匹配摘要', () => {
  assert.equal(verifySha256Match(VALID_HEX_A, VALID_HEX_A), true);
  assert.equal(verifySha256Match(VALID_HEX_A.toUpperCase(), VALID_HEX_A), true);
  assert.equal(verifySha256Match(`  ${VALID_HEX_A}  `, VALID_HEX_A.toUpperCase()), true);

  assert.equal(verifySha256Match(VALID_HEX_A, VALID_HEX_B), false);
  assert.equal(verifySha256Match(VALID_HEX_A.slice(0, 63), VALID_HEX_A), false);
  assert.equal(verifySha256Match('', ''), false);
  assert.equal(verifySha256Match('g'.repeat(64), 'g'.repeat(64)), false);
  assert.equal(verifySha256Match(`${VALID_HEX_A}0`, VALID_HEX_A), false);

  assert.equal(formatShortSha256(VALID_HEX_A), '01234567…89abcdef');
  assert.equal(formatShortSha256('invalid'), '—');
});

test('isNimaModelPairReady 仅在技术与美学双模型均存在时返回 true', () => {
  assert.equal(isNimaModelPairReady(null), false);
  assert.equal(isNimaModelPairReady(undefined), false);
  assert.equal(isNimaModelPairReady(createEmptyNimaModelsStatus(true)), false);
  assert.equal(
    isNimaModelPairReady({
      technical: { present: true },
      aesthetic: { present: false },
    }),
    false,
  );
  assert.equal(
    isNimaModelPairReady({
      technical: { present: false },
      aesthetic: { present: true },
    }),
    false,
  );
  assert.equal(
    isNimaModelPairReady({
      technical: { present: true },
      aesthetic: { present: true },
    }),
    true,
  );
});

test('resolveQualityEngineFlagsForScan 在模型未就绪或 system 模式下绝不传递 nima flag', () => {
  assert.equal(shouldEnableNimaEngineForMode('system', true), false);
  assert.equal(shouldEnableNimaEngineForMode('nima', false), false);
  assert.equal(shouldEnableNimaEngineForMode('compare', false), false);
  assert.equal(shouldEnableNimaEngineForMode('nima', true), true);
  assert.equal(shouldEnableNimaEngineForMode('compare', true), true);

  assert.deepEqual(
    resolveQualityEngineFlagsForScan({
      engine: 'system',
      aestheticsSupported: false,
      nimaModelReady: true,
    }),
    ['system'],
  );
  assert.deepEqual(
    resolveQualityEngineFlagsForScan({
      engine: 'nima',
      aestheticsSupported: false,
      nimaModelReady: false,
    }),
    ['system'],
  );
  assert.deepEqual(
    resolveQualityEngineFlagsForScan({
      engine: 'compare',
      aestheticsSupported: true,
      nimaModelReady: false,
    }),
    ['system', 'aesthetics'],
  );
  assert.deepEqual(
    resolveQualityEngineFlagsForScan({
      engine: 'nima',
      aestheticsSupported: false,
      nimaModelReady: true,
    }),
    ['system', 'nima'],
  );
  assert.deepEqual(
    resolveQualityEngineFlagsForScan({
      engine: 'compare',
      aestheticsSupported: true,
      nimaModelReady: true,
    }),
    ['system', 'aesthetics', 'nima'],
  );
});
