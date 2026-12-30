import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildDiagnosticLogFileContent,
  buildRecentLogClipboardSummary,
  LogRingBuffer,
  maskAccountOrIdentifier,
  mergeAndDedupeLogEntries,
  parseJsonlEntries,
  redactLogMeta,
  redactUrlAndTextSecrets,
  sanitizeSynologyParamsForLog,
} from '../src/lib/diagnostics/logFormat.ts';

test('Diagnostics: 严格脱敏门禁绝不记录密码、_sid、OTP、device_id、passphrase 与 magnet 明文', () => {
  const SECRET_PASS = 'SuperSecretPass!@#';
  const SECRET_SID = 'SID_TOP_SECRET_999';
  const SECRET_OTP = '648841';
  const SECRET_DID = 'DEVICE_TRUST_XYZ';
  const SECRET_PASSPHRASE = 'AlbumShareSecretKey';
  const SECRET_MAGNET = 'magnet:?xt=urn:btih:0123456789ABCDEF0123456789ABCDEF01234567&dn=SecretMovie';

  const sanitized = sanitizeSynologyParamsForLog({
    api: 'SYNO.API.Auth',
    version: '7',
    method: 'login',
    account: 'changzuozhen',
    passwd: SECRET_PASS,
    _sid: SECRET_SID,
    otp_code: SECRET_OTP,
    device_id: SECRET_DID,
    passphrase: SECRET_PASSPHRASE,
    uri: SECRET_MAGNET,
  });

  assert.equal(sanitized.api, 'SYNO.API.Auth');
  assert.equal(sanitized.hasSid, true);
  assert.equal(sanitized.hasPassword, true);
  assert.equal(sanitized.hasOtpCode, true);
  assert.equal(sanitized.hasDeviceId, true);
  assert.equal(sanitized.hasPassphrase, true);
  assert.equal(sanitized.account, maskAccountOrIdentifier('changzuozhen'));

  const redactedUrl = redactUrlAndTextSecrets(
    `https://192.168.1.50:5001/webapi/entry.cgi?api=SYNO.Foto.Thumbnail&_sid=${SECRET_SID}&passphrase=${SECRET_PASSPHRASE}`,
  );
  assert.ok(redactedUrl.includes('192.168.*.*'));
  assert.ok(redactedUrl.includes('_sid=[REDACTED]'));
  assert.ok(redactedUrl.includes('passphrase=[REDACTED]'));

  const redactedMeta = redactLogMeta({
    password: SECRET_PASS,
    nested: {
      _sid: SECRET_SID,
      sid: SECRET_SID,
      otp_code: SECRET_OTP,
      device_id: SECRET_DID,
      passphrase: SECRET_PASSPHRASE,
      host: '192.168.50.12',
    },
  });

  const ring = new LogRingBuffer(600, 3000);
  ring.append({
    channel: 'net',
    level: 'error',
    event: 'nas.api.request',
    message: `请求失败 ${redactedUrl} uri=${SECRET_MAGNET}`,
    meta: {
      params: sanitized,
      raw: redactedMeta,
    },
  });

  const clipboardSummary = buildRecentLogClipboardSummary({
    headerMarkdown: '# AndyPhoneTool 设备诊断报告',
    entries: ring.getAll(),
  });
  const fileContent = buildDiagnosticLogFileContent({
    headerMarkdown: '# AndyPhoneTool 设备诊断报告',
    entries: ring.getAll(),
  });

  for (const text of [
    JSON.stringify(sanitized),
    JSON.stringify(redactedMeta),
    clipboardSummary,
    fileContent,
  ]) {
    for (const secret of [
      SECRET_PASS,
      SECRET_SID,
      SECRET_OTP,
      SECRET_DID,
      SECRET_PASSPHRASE,
      '0123456789ABCDEF0123456789ABCDEF01234567',
    ]) {
      assert.equal(text.includes(secret), false, `检测到敏感明文泄漏: ${secret}`);
    }
  }
});

test('Diagnostics: LogRingBuffer 600 条环形淘汰、3 秒内去重折叠与 JSONL 合并', () => {
  const ring = new LogRingBuffer(600, 3000);
  const t0 = 1_767_000_000_000;

  // 1. 同事件 3 秒内折叠 repeatCount
  const first = ring.append(
    {
      channel: 'net',
      level: 'warn',
      event: 'nas.api.request',
      message: 'SYNO.Foto.Browse.Item.list 失败 (120)',
      ts: t0,
    },
    { maskHost: true },
  );
  assert.equal(first.folded, false);

  const second = ring.append(
    {
      channel: 'net',
      level: 'warn',
      event: 'nas.api.request',
      message: 'SYNO.Foto.Browse.Item.list 失败 (120)',
      ts: t0 + 1200,
    },
    { maskHost: true },
  );
  assert.equal(second.folded, true);
  assert.equal(second.entry.repeatCount, 2);
  assert.equal(ring.size(), 1);

  // 2. 超过 600 条触发环形淘汰，保留最新 600 条
  for (let i = 0; i < 610; i += 1) {
    ring.append({
      channel: 'action',
      event: `step.${i}`,
      message: `执行步骤 ${i}`,
      ts: t0 + 10_000 + i * 10,
    });
  }
  assert.equal(ring.size(), 600);
  const all = ring.getAll();
  assert.equal(all[0]?.event, 'step.10');
  assert.equal(all[all.length - 1]?.event, 'step.609');

  // 3. JSONL 解析与磁盘+内存去重合并
  const diskSample = [
    JSON.stringify(all[0]),
    '{"broken": ',
    JSON.stringify(all[1]),
  ].join('\n');
  const parsedDisk = parseJsonlEntries(diskSample);
  assert.equal(parsedDisk.length, 2);

  const merged = mergeAndDedupeLogEntries(parsedDisk, all);
  assert.equal(merged.length, 600);
});
