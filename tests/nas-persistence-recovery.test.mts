import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildNasDeviceTrustKey,
  hasConfiguredNasTarget,
  parseNasDeviceTrustKey,
  resolveSelfHealingNasConfig,
  type SelfHealingConfigCandidate,
} from '../src/lib/synology/formEncoding.ts';

const DEFAULT_CFG: SelfHealingConfigCandidate = {
  scheme: 'https',
  host: '',
  port: 5001,
  account: '',
  connectionMode: 'direct',
  quickConnectId: '',
};

test('hasConfiguredNasTarget 正确识别直连 host 与 QuickConnect ID', () => {
  assert.equal(hasConfiguredNasTarget(null), false);
  assert.equal(hasConfiguredNasTarget(undefined), false);
  assert.equal(hasConfiguredNasTarget(DEFAULT_CFG), false);
  assert.equal(
    hasConfiguredNasTarget({ host: '   ', connectionMode: 'direct', quickConnectId: 'demo-qc' }),
    false,
  );
  assert.equal(
    hasConfiguredNasTarget({ host: 'nas.example.test', connectionMode: 'direct', quickConnectId: '' }),
    true,
  );
  assert.equal(
    hasConfiguredNasTarget({ host: '', connectionMode: 'quickconnect', quickConnectId: '   ' }),
    false,
  );
  assert.equal(
    hasConfiguredNasTarget({ host: '', connectionMode: 'quickconnect', quickConnectId: 'demo-qc' }),
    true,
  );
});

test('parseNasDeviceTrustKey 兼容 QuickConnect 与直连域名/IPv4/IPv6', () => {
  const qcKey = buildNasDeviceTrustKey('qc:Demo-QC', 0, 'Alice');
  assert.deepEqual(parseNasDeviceTrustKey(qcKey), {
    connectionMode: 'quickconnect',
    quickConnectId: 'demo-qc',
    host: '',
    port: 5001,
    scheme: 'https',
    account: 'alice',
  });

  assert.deepEqual(parseNasDeviceTrustKey('nas.example.test:5001:alice'), {
    connectionMode: 'direct',
    quickConnectId: '',
    host: 'nas.example.test',
    port: 5001,
    scheme: 'https',
    account: 'alice',
  });

  assert.deepEqual(parseNasDeviceTrustKey('192.0.2.10:5000:bob'), {
    connectionMode: 'direct',
    quickConnectId: '',
    host: '192.0.2.10',
    port: 5000,
    scheme: 'http',
    account: 'bob',
  });

  assert.deepEqual(parseNasDeviceTrustKey('[::1]:5001:acc'), {
    connectionMode: 'direct',
    quickConnectId: '',
    host: '[::1]',
    port: 5001,
    scheme: 'https',
    account: 'acc',
  });

  assert.deepEqual(parseNasDeviceTrustKey('[fd00::1]:5000:user'), {
    connectionMode: 'direct',
    quickConnectId: '',
    host: '[fd00::1]',
    port: 5000,
    scheme: 'http',
    account: 'user',
  });

  assert.equal(parseNasDeviceTrustKey(''), null);
  assert.equal(parseNasDeviceTrustKey('qc::0:alice'), null);
  assert.equal(parseNasDeviceTrustKey('qc:demo-qc:0:'), null);
  assert.equal(parseNasDeviceTrustKey('qc:demo-qc:5001:alice'), null);
  assert.equal(parseNasDeviceTrustKey('invalid'), null);
  assert.equal(parseNasDeviceTrustKey('nas.example.test:notaport:alice'), null);
  assert.equal(parseNasDeviceTrustKey('nas.example.test:0:alice'), null);
  assert.equal(parseNasDeviceTrustKey('nas.example.test:70000:alice'), null);
  assert.equal(parseNasDeviceTrustKey(':5001:alice'), null);
  assert.equal(parseNasDeviceTrustKey('nas.example.test:5001:'), null);
});

test('resolveSelfHealingNasConfig Tier 1 主配置有效时按需回填 Keychain 备份', () => {
  const cleanPrimary: SelfHealingConfigCandidate = {
    scheme: 'https',
    host: 'nas.example.test',
    port: 5001,
    account: 'alice',
    connectionMode: 'direct',
    quickConnectId: '',
  };
  const primaryWithLegacy = JSON.stringify({
    ...cleanPrimary,
    photosSpace: 'shared',
    photosFolder: '/family',
  });
  const cleanSerialized = JSON.stringify(cleanPrimary);

  const needsBackfill = resolveSelfHealingNasConfig({
    primaryRaw: primaryWithLegacy,
    backupSecretRaw: null,
    deviceTokensRaw: null,
    defaultConfig: DEFAULT_CFG,
  });
  assert.equal(needsBackfill.source, 'primary');
  assert.equal(needsBackfill.shouldHealPrimary, false);
  assert.equal(needsBackfill.shouldHealBackup, true);
  assert.equal(needsBackfill.config.host, 'nas.example.test');
  assert.equal(needsBackfill.config.account, 'alice');
  assert.equal(needsBackfill.config.photosSpace, 'shared');

  const alreadySynced = resolveSelfHealingNasConfig({
    primaryRaw: primaryWithLegacy,
    backupSecretRaw: cleanSerialized,
    deviceTokensRaw: null,
    defaultConfig: DEFAULT_CFG,
  });
  assert.equal(alreadySynced.source, 'primary');
  assert.equal(alreadySynced.shouldHealPrimary, false);
  assert.equal(alreadySynced.shouldHealBackup, false);
});

test('resolveSelfHealingNasConfig Tier 2 AsyncStorage 丢失后从 Keychain 备份恢复', () => {
  const backupCfg: SelfHealingConfigCandidate = {
    scheme: 'https',
    host: 'relay.example.test',
    port: 443,
    account: 'alice',
    connectionMode: 'quickconnect',
    quickConnectId: 'demo-qc',
    resolvedRoute: 'relay',
  };

  const result = resolveSelfHealingNasConfig({
    primaryRaw: null,
    backupSecretRaw: JSON.stringify(backupCfg),
    deviceTokensRaw: JSON.stringify({ '192.0.2.10:5000:old': 'tok-old' }),
    defaultConfig: DEFAULT_CFG,
  });
  assert.equal(result.source, 'keychain_backup');
  assert.equal(result.shouldHealPrimary, true);
  assert.equal(result.shouldHealBackup, false);
  assert.deepEqual(result.config, backupCfg);

  const fromEmptyPrimary = resolveSelfHealingNasConfig({
    primaryRaw: JSON.stringify(DEFAULT_CFG),
    backupSecretRaw: JSON.stringify(backupCfg),
    deviceTokensRaw: null,
    defaultConfig: DEFAULT_CFG,
  });
  assert.equal(fromEmptyPrimary.source, 'keychain_backup');
  assert.equal(fromEmptyPrimary.shouldHealPrimary, true);
  assert.equal(fromEmptyPrimary.shouldHealBackup, false);
});

test('resolveSelfHealingNasConfig Tier 3 从旧版 DEVICE_TOKENS_KEY 最后一个有效键恢复', () => {
  const tokensRaw = JSON.stringify({
    '192.0.2.10:5000:olduser': 'tok-1',
    'invalid-entry': 'tok-bad',
    'qc:demo-qc:0:alice': 'tok-2',
    'broken:99999:nope': 'tok-bad-2',
  });

  const qcResult = resolveSelfHealingNasConfig({
    primaryRaw: '{broken-json',
    backupSecretRaw: '',
    deviceTokensRaw: tokensRaw,
    defaultConfig: DEFAULT_CFG,
  });
  assert.equal(qcResult.source, 'device_tokens');
  assert.equal(qcResult.shouldHealPrimary, true);
  assert.equal(qcResult.shouldHealBackup, true);
  assert.deepEqual(qcResult.config, {
    scheme: 'https',
    host: '',
    port: 5001,
    account: 'alice',
    connectionMode: 'quickconnect',
    quickConnectId: 'demo-qc',
  });

  const directResult = resolveSelfHealingNasConfig({
    primaryRaw: null,
    backupSecretRaw: null,
    deviceTokensRaw: JSON.stringify({
      'qc:old-qc:0:alice': 'tok-1',
      '[::1]:5000:bob': 'tok-2',
    }),
    defaultConfig: DEFAULT_CFG,
  });
  assert.equal(directResult.source, 'device_tokens');
  assert.equal(directResult.shouldHealPrimary, true);
  assert.equal(directResult.shouldHealBackup, true);
  assert.deepEqual(directResult.config, {
    scheme: 'http',
    host: '[::1]',
    port: 5000,
    account: 'bob',
    connectionMode: 'direct',
    quickConnectId: '',
  });
});

test('resolveSelfHealingNasConfig 三级均空或损坏时回退至默认配置', () => {
  const result = resolveSelfHealingNasConfig({
    primaryRaw: null,
    backupSecretRaw: JSON.stringify(DEFAULT_CFG),
    deviceTokensRaw: JSON.stringify({ 'bad-key': 'tok' }),
    defaultConfig: DEFAULT_CFG,
  });
  assert.equal(result.source, 'default');
  assert.equal(result.shouldHealPrimary, false);
  assert.equal(result.shouldHealBackup, false);
  assert.deepEqual(result.config, DEFAULT_CFG);
});
