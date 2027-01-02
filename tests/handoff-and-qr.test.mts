import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
  buildSanitizedHandoffBundle,
  getUtf8ByteLength,
  mergeImportedHandoffBundle,
  type LocalHandoffMergeState,
} from '../src/lib/handoff/handoffBundle.ts';
import {
  classifyHandoffReceiveError,
  maskLanEndpoints,
} from '../src/lib/handoff/handoffError.ts';
import { encodeQrMatrix, type QrEccLevel, type QrMatrix } from '../src/lib/handoff/qrEncoder.ts';
import type { CullResumeBookmark } from '../src/lib/photo-cull/types.ts';

function assertFinderPattern(modules: boolean[][], topRow: number, leftCol: number, label: string) {
  for (let dr = 0; dr < 7; dr += 1) {
    for (let dc = 0; dc < 7; dc += 1) {
      const inOuter = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      const expected = inOuter || inCenter;
      assert.equal(
        modules[topRow + dr][leftCol + dc],
        expected,
        `${label} finder mismatch at (${dr},${dc})`,
      );
    }
  }
}

function assertFinderSeparator(
  modules: boolean[][],
  size: number,
  topRow: number,
  leftCol: number,
  label: string,
) {
  for (let dr = -1; dr <= 7; dr += 1) {
    const r = topRow + dr;
    if (r < 0 || r >= size) continue;
    for (let dc = -1; dc <= 7; dc += 1) {
      const c = leftCol + dc;
      if (c < 0 || c >= size) continue;
      if (dr === -1 || dr === 7 || dc === -1 || dc === 7) {
        assert.equal(modules[r][c], false, `${label} separator not white at (${r},${c})`);
      }
    }
  }
}

function bchRemainder(value: number, poly: number, polyDegree: number): number {
  let rem = value;
  for (let i = 31; i >= polyDegree; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= poly << (i - polyDegree);
    }
  }
  return rem;
}

function readFormatCopies(matrix: QrMatrix): { copy1: number; copy2: number } {
  const { modules, size } = matrix;
  let copy1 = 0;
  for (let i = 0; i <= 5; i += 1) copy1 = (copy1 << 1) | (modules[8][i] ? 1 : 0);
  copy1 = (copy1 << 1) | (modules[8][7] ? 1 : 0);
  copy1 = (copy1 << 1) | (modules[8][8] ? 1 : 0);
  copy1 = (copy1 << 1) | (modules[7][8] ? 1 : 0);
  for (let i = 5; i >= 0; i -= 1) copy1 = (copy1 << 1) | (modules[i][8] ? 1 : 0);

  let copy2 = 0;
  for (let i = 0; i <= 6; i += 1) copy2 = (copy2 << 1) | (modules[size - 1 - i][8] ? 1 : 0);
  for (let i = 0; i <= 7; i += 1) copy2 = (copy2 << 1) | (modules[8][size - 8 + i] ? 1 : 0);
  return { copy1, copy2 };
}

function readVersionCopies(matrix: QrMatrix): { bottomLeft: number; topRight: number } {
  const { modules, size } = matrix;
  let bottomLeft = 0;
  let topRight = 0;
  for (let i = 0; i < 18; i += 1) {
    const a = Math.floor(i / 3);
    const b = i % 3;
    if (modules[size - 11 + b][a]) bottomLeft |= 1 << i;
    if (modules[a][size - 11 + b]) topRight |= 1 << i;
  }
  return { bottomLeft, topRight };
}

function assertValidQrStructure(matrix: QrMatrix, expectedEcc: QrEccLevel) {
  const expectedSize = 17 + 4 * matrix.version;
  assert.equal(matrix.size, expectedSize);
  assert.equal(matrix.modules.length, expectedSize);
  for (let r = 0; r < expectedSize; r += 1) {
    assert.equal(matrix.modules[r].length, expectedSize);
    for (let c = 0; c < expectedSize; c += 1) {
      assert.equal(typeof matrix.modules[r][c], 'boolean');
    }
  }

  // 3 corner 7x7 finder patterns + white separator borders
  assertFinderPattern(matrix.modules, 0, 0, 'top-left');
  assertFinderPattern(matrix.modules, 0, expectedSize - 7, 'top-right');
  assertFinderPattern(matrix.modules, expectedSize - 7, 0, 'bottom-left');
  assertFinderSeparator(matrix.modules, expectedSize, 0, 0, 'top-left');
  assertFinderSeparator(matrix.modules, expectedSize, 0, expectedSize - 7, 'top-right');
  assertFinderSeparator(matrix.modules, expectedSize, expectedSize - 7, 0, 'bottom-left');

  // Timing patterns
  for (let i = 8; i < expectedSize - 8; i += 1) {
    const expected = i % 2 === 0;
    assert.equal(matrix.modules[6][i], expected, `horizontal timing mismatch at col ${i}`);
    assert.equal(matrix.modules[i][6], expected, `vertical timing mismatch at row ${i}`);
  }

  // Always-dark module
  assert.equal(matrix.modules[4 * matrix.version + 9][8], true, 'dark module must be true');

  // Format info copies match, pass BCH(15,5), and carry expected ECC indicator
  const { copy1, copy2 } = readFormatCopies(matrix);
  assert.equal(copy1, copy2, 'format info copies must match');
  const unmaskedFormat = copy1 ^ 0x5412;
  assert.equal(bchRemainder(unmaskedFormat, 0x537, 10), 0, 'format info BCH syndrome must be 0');
  const eccBits = (unmaskedFormat >>> 13) & 0b11;
  assert.equal(eccBits, expectedEcc === 'L' ? 0b01 : 0b00, 'format info ECC bits mismatch');

  // Version info (v >= 7) matches and passes BCH(18,6)
  if (matrix.version >= 7) {
    const { bottomLeft, topRight } = readVersionCopies(matrix);
    assert.equal(bottomLeft, topRight, 'version info copies must match');
    assert.equal(bchRemainder(bottomLeft, 0x1f25, 12), 0, 'version info BCH syndrome must be 0');
    assert.equal(bottomLeft >>> 12, matrix.version, 'version info value mismatch');
  }
}

test('encodeQrMatrix produces valid ISO/IEC 18004 matrices for short aph2 (~150B) and medium aph1 (~550B) payloads', () => {
  const shortPayload = `aph2://${'A'.repeat(143)}`;
  assert.equal(getUtf8ByteLength(shortPayload), 150);

  const shortM = encodeQrMatrix(shortPayload, 'M');
  assert.equal(shortM.version, 8);
  assertValidQrStructure(shortM, 'M');

  const shortL = encodeQrMatrix(shortPayload, 'L');
  assert.equal(shortL.version, 7);
  assertValidQrStructure(shortL, 'L');

  const mediumPayload = `aph1://${'B'.repeat(543)}`;
  assert.equal(getUtf8ByteLength(mediumPayload), 550);

  const mediumL = encodeQrMatrix(mediumPayload, 'L');
  assert.ok(mediumL.version >= 13 && mediumL.version <= 18, `unexpected v=${mediumL.version}`);
  assertValidQrStructure(mediumL, 'L');

  // Small payload (v1) & UTF-8 multibyte text
  const tiny = encodeQrMatrix('hello', 'M');
  assert.equal(tiny.version, 1);
  assertValidQrStructure(tiny, 'M');

  const utf8 = encodeQrMatrix('跨设备扫码接续-NAS-相册整理', 'M');
  assertValidQrStructure(utf8, 'M');

  // Rejects payloads beyond v20 capacity
  assert.throws(() => encodeQrMatrix('X'.repeat(1200), 'M'), /too long/i);
});

const SAMPLE_LOCAL_BOOKMARK: CullResumeBookmark = {
  scopeKey: 'local:all:all:newest',
  title: '本机相册',
  source: 'local',
  anchorAssetId: 'PHASSET-LOCAL-1234',
  anchorCreatedAt: 1700000000000,
  currentIndex: 5,
  totalAtSave: 200,
  loadedOffset: 20,
  sessionSkippedIds: ['skip-local-1'],
  updatedAt: 1700000010000,
};

const SAMPLE_SYNO_BOOKMARKS: CullResumeBookmark[] = [
  {
    scopeKey: 'syno:qc:demo:shared:folder:10:/cam:unrated:nas_folder:all:newest',
    title: '微单收件箱',
    source: 'synology',
    anchorAssetId: 'syno:1001',
    anchorCreatedAt: 1700000100000,
    currentIndex: 12,
    totalAtSave: 120,
    loadedOffset: 40,
    sessionSkippedIds: ['syno:900', 'syno:901', 'syno:902'],
    updatedAt: 1700000500000,
  },
  {
    scopeKey: 'syno:qc:demo:shared:album:77:unrated:nas_folder:all:newest',
    title: '旅行精选',
    source: 'synology',
    anchorAssetId: 'syno:2002',
    anchorCreatedAt: 1700000200000,
    currentIndex: 3,
    totalAtSave: 60,
    loadedOffset: 20,
    sessionSkippedIds: ['syno:800'],
    updatedAt: 1700000600000,
  },
  {
    scopeKey: 'syno:qc:demo:personal:timeline:unrated:nas_folder:all:newest',
    title: '个人时间轴',
    source: 'synology',
    anchorAssetId: 'syno:3003',
    anchorCreatedAt: 1700000050000,
    currentIndex: 1,
    totalAtSave: 30,
    loadedOffset: 10,
    sessionSkippedIds: ['syno:700'],
    updatedAt: 1700000100000,
  },
];

test('buildSanitizedHandoffBundle strips secrets independently, filters local bookmarks, and respects compactMode byte cap', () => {
  const baseInput = {
    senderLabel: 'iPhone',
    createdAt: 1700001000000,
    nas: {
      serverConfig: {
        scheme: 'https' as const,
        host: 'nas.example.test',
        port: 5001,
        account: 'demo-user',
        connectionMode: 'direct' as const,
        quickConnectId: '',
      },
      trustedCerts: { 'nas.example.test:5001': 'AA:BB:CC' },
      hasSavedPassword: true,
      password: 'super-secret-password',
      deviceToken: 'did-secret-token',
    },
    toolHub: { pinnedIds: ['photo-cull', 'nas-download', 'net-speed'] },
    netSpeed: {
      style: 'compact' as const,
      unitMode: 'byte' as const,
      intervalMs: 1000 as const,
      idleFade: true,
      edgeSnap: true,
      mixAudio: true,
    },
    photoCull: {
      prefs: {
        gestureMode: 'four_way' as const,
        sortOrder: 'newest' as const,
        activePresetId: 'preset-1',
        nasSpace: 'shared' as const,
        autoSyncNasRatings: true,
        lastSession: {
          source: 'synology' as const,
          scope: 'nas_folder' as const,
          monthKey: null,
          nasSpace: 'shared' as const,
          nasBrowseMode: 'album' as const,
          nasFolder: null,
          nasAlbum: {
            id: 77,
            name: '私密相册',
            itemCount: 42,
            passphrase: 'album-unlock-secret',
          },
          nasRatingFilter: 'unrated' as const,
          activePresetId: null,
        },
      },
      cameraPresets: [
        {
          id: 'preset-1',
          name: '微单',
          space: 'shared' as const,
          folderPath: '/cam',
          enableStemGrouping: true,
          defaultFilter: 'unrated' as const,
          starOnlyGuard: true,
          pinned: true,
        },
      ],
      capsules: [],
      recentNasScopes: [
        {
          key: 'album:77',
          label: '私密相册',
          space: 'shared' as const,
          browseMode: 'album' as const,
          folder: null,
          album: {
            id: 77,
            name: '私密相册',
            itemCount: 42,
            passphrase: 'album-unlock-secret',
          },
          updatedAt: 1700000600000,
        },
      ],
      nasBookmarks: [SAMPLE_LOCAL_BOOKMARK, ...SAMPLE_SYNO_BOOKMARKS],
      pinExifHud: true,
    },
  };

  // Case 1: Both secret flags OFF
  const clean = buildSanitizedHandoffBundle({
    ...baseInput,
    includeNasPassword: false,
    includeAlbumPassphrases: false,
  });
  assert.equal(clean.flags.includedNasPassword, false);
  assert.equal(clean.flags.includedAlbumPassphrases, false);
  assert.equal('password' in clean.nas, false);
  assert.equal('deviceToken' in clean.nas, false);
  assert.equal(clean.photoCull.prefs.lastSession?.nasAlbum?.passphrase, undefined);
  assert.equal(clean.photoCull.recentNasScopes[0].album?.passphrase, undefined);
  const cleanJson = JSON.stringify(clean);
  assert.equal(cleanJson.includes('super-secret-password'), false);
  assert.equal(cleanJson.includes('did-secret-token'), false);
  assert.equal(cleanJson.includes('album-unlock-secret'), false);
  // Local bookmark strictly excluded
  assert.equal(clean.photoCull.nasBookmarks.length, 3);
  assert.equal(clean.photoCull.nasBookmarks.every((b) => b.source === 'synology'), true);
  assert.equal(cleanJson.includes('PHASSET-LOCAL-1234'), false);

  // Case 2: Only NAS password ON, album passphrase OFF
  const nasOnly = buildSanitizedHandoffBundle({
    ...baseInput,
    includeNasPassword: true,
    includeAlbumPassphrases: false,
  });
  assert.equal(nasOnly.nas.password, 'super-secret-password');
  assert.equal(nasOnly.nas.deviceToken, 'did-secret-token');
  assert.equal(nasOnly.photoCull.prefs.lastSession?.nasAlbum?.passphrase, undefined);
  assert.equal(nasOnly.photoCull.recentNasScopes[0].album?.passphrase, undefined);

  // Case 3: Only album passphrase ON, NAS password OFF
  const albumOnly = buildSanitizedHandoffBundle({
    ...baseInput,
    includeNasPassword: false,
    includeAlbumPassphrases: true,
  });
  assert.equal('password' in albumOnly.nas, false);
  assert.equal('deviceToken' in albumOnly.nas, false);
  assert.equal(albumOnly.photoCull.prefs.lastSession?.nasAlbum?.passphrase, 'album-unlock-secret');
  assert.equal(albumOnly.photoCull.recentNasScopes[0].album?.passphrase, 'album-unlock-secret');

  // Case 4: compactMode=true stays <= 700 UTF-8 bytes, trims bookmarks to <= 2, omits sessionSkippedIds
  const compact = buildSanitizedHandoffBundle({
    ...baseInput,
    includeNasPassword: false,
    includeAlbumPassphrases: false,
    compactMode: true,
  });
  assert.equal(compact.flags.compactMode, true);
  assert.ok(compact.photoCull.nasBookmarks.length <= 2);
  for (const bm of compact.photoCull.nasBookmarks) {
    assert.equal('sessionSkippedIds' in bm, false);
  }
  const compactBytes = getUtf8ByteLength(JSON.stringify(compact));
  assert.ok(compactBytes <= 700, `compact bundle too large: ${compactBytes}B > 700B`);
});

test('mergeImportedHandoffBundle validates schema, preserves local passphrases & local bookmarks, merges LWW and pinnedIds union', () => {
  const localState: LocalHandoffMergeState = {
    toolHub: {
      pinnedIds: Array.from({ length: 22 }, (_, i) => `local-tool-${i}`),
      recentIds: ['photo-cull'],
    },
    netSpeed: {
      style: 'sparkline',
      unitMode: 'byte',
      intervalMs: 1000,
      idleFade: true,
      edgeSnap: true,
      mixAudio: true,
    },
    photoCull: {
      prefs: {
        gestureMode: 'four_way',
        sortOrder: 'newest',
        activePresetId: null,
        nasSpace: 'shared',
        autoSyncNasRatings: true,
        lastSession: {
          source: 'synology',
          scope: 'nas_folder',
          monthKey: null,
          nasSpace: 'shared',
          nasBrowseMode: 'album',
          nasFolder: null,
          nasAlbum: {
            id: 77,
            name: '私密相册',
            itemCount: 42,
            passphrase: 'keep-local-passphrase',
          },
          nasRatingFilter: 'unrated',
          activePresetId: null,
        },
      },
      cameraPresets: [
        {
          id: 'preset-local',
          name: '本地预设',
          space: 'personal',
          folderPath: '/local',
          enableStemGrouping: false,
          defaultFilter: 'all',
          starOnlyGuard: true,
        },
      ],
      capsules: [],
      recentNasScopes: [
        {
          key: 'album:77',
          label: '私密相册',
          space: 'shared',
          browseMode: 'album',
          folder: null,
          album: {
            id: 77,
            name: '私密相册',
            itemCount: 42,
            passphrase: 'keep-local-passphrase',
          },
          updatedAt: 1700000100000,
        },
      ],
      resumeBookmarks: {
        [SAMPLE_LOCAL_BOOKMARK.scopeKey]: SAMPLE_LOCAL_BOOKMARK,
        // Existing synology bookmark NEWER than incoming -> must stay
        [SAMPLE_SYNO_BOOKMARKS[0].scopeKey]: {
          ...SAMPLE_SYNO_BOOKMARKS[0],
          currentIndex: 99,
          updatedAt: 1700009999000,
        },
        // Existing synology bookmark OLDER than incoming -> must update
        [SAMPLE_SYNO_BOOKMARKS[1].scopeKey]: {
          ...SAMPLE_SYNO_BOOKMARKS[1],
          currentIndex: 1,
          updatedAt: 1700000001000,
        },
      },
      pinExifHud: false,
    },
  };

  // Rejects bad JSON & wrong schemaVersion
  assert.equal(mergeImportedHandoffBundle('{not-json', localState).ok, false);
  assert.equal(
    mergeImportedHandoffBundle(JSON.stringify({ schemaVersion: 99 }), localState).ok,
    false,
  );

  const incoming = buildSanitizedHandoffBundle({
    senderLabel: 'iPad Pro',
    includeNasPassword: false,
    includeAlbumPassphrases: false,
    nas: {
      serverConfig: {
        scheme: 'https',
        host: 'nas.example.test',
        port: 5001,
        account: 'demo-user',
        connectionMode: 'direct',
        quickConnectId: '',
      },
      trustedCerts: { 'nas.example.test:5001': 'AA:BB' },
      hasSavedPassword: true,
    },
    toolHub: { pinnedIds: ['local-tool-0', 'new-1', 'new-2', 'new-3'] },
    netSpeed: {
      style: 'minimal',
      unitMode: 'bit',
      intervalMs: 2000,
      idleFade: false,
      edgeSnap: false,
      mixAudio: true,
    },
    photoCull: {
      prefs: localState.photoCull.prefs,
      cameraPresets: [
        {
          id: 'preset-remote',
          name: '远端预设',
          space: 'shared',
          folderPath: '/remote',
          enableStemGrouping: true,
          defaultFilter: 'unrated',
          starOnlyGuard: true,
          pinned: true,
        },
      ],
      capsules: [],
      recentNasScopes: [
        {
          key: 'album:77',
          label: '私密相册',
          space: 'shared',
          browseMode: 'album',
          folder: null,
          album: {
            id: 77,
            name: '私密相册',
            itemCount: 50,
            // stripped passphrase from sender
          },
          updatedAt: 1700000900000,
        },
      ],
      nasBookmarks: SAMPLE_SYNO_BOOKMARKS,
      pinExifHud: true,
    },
  });

  const result = mergeImportedHandoffBundle(JSON.stringify(incoming), localState);
  assert.equal(result.ok, true);
  if (!result.ok) return;

  // pinnedIds union capped at 24
  assert.equal(result.merged.toolHub.pinnedIds.length, 24);
  assert.equal(result.merged.toolHub.pinnedIds.includes('new-1'), true);
  assert.equal(result.merged.toolHub.pinnedIds.includes('new-2'), true);
  assert.equal(result.merged.toolHub.pinnedIds.includes('new-3'), false);

  // Presets merged with pinned first
  assert.equal(result.merged.photoCull.cameraPresets.length, 2);
  assert.equal(result.merged.photoCull.cameraPresets[0].id, 'preset-remote');

  // Local bookmark untouched
  assert.deepEqual(
    result.merged.photoCull.resumeBookmarks[SAMPLE_LOCAL_BOOKMARK.scopeKey],
    SAMPLE_LOCAL_BOOKMARK,
  );
  // Newer local synology bookmark wins
  assert.equal(
    result.merged.photoCull.resumeBookmarks[SAMPLE_SYNO_BOOKMARKS[0].scopeKey].currentIndex,
    99,
  );
  // Newer incoming synology bookmark overwrites older local
  assert.equal(
    result.merged.photoCull.resumeBookmarks[SAMPLE_SYNO_BOOKMARKS[1].scopeKey].currentIndex,
    3,
  );
  // Brand-new incoming synology bookmark added
  assert.equal(
    result.merged.photoCull.resumeBookmarks[SAMPLE_SYNO_BOOKMARKS[2].scopeKey].currentIndex,
    1,
  );

  // Local album passphrase preserved when incoming had none!
  assert.equal(
    result.merged.photoCull.recentNasScopes.find((s) => s.key === 'album:77')?.album?.passphrase,
    'keep-local-passphrase',
  );
  assert.equal(
    result.merged.photoCull.prefs.lastSession?.nasAlbum?.passphrase,
    'keep-local-passphrase',
  );
  assert.equal(result.merged.photoCull.pinExifHud, true);
  assert.equal(result.merged.netSpeed.style, 'minimal');
  assert.equal(result.merged.netSpeed.unitMode, 'bit');
});

test('maskLanEndpoints masks IPv4 and IPv4:port literals without corrupting non-IP text', () => {
  assert.equal(
    maskLanEndpoints('Connect failed for 192.0.2.10:58606 (errno=65).'),
    'Connect failed for <局域网地址> (errno=65).',
  );
  assert.equal(
    maskLanEndpoints('Host 198.51.100.5 rejected connection'),
    'Host <局域网地址> rejected connection',
  );
  assert.equal(
    maskLanEndpoints('Protocol v2.1.0 error (errno=61)'),
    'Protocol v2.1.0 error (errno=61)',
  );
  assert.equal(maskLanEndpoints(''), '');
});

test('classifyHandoffReceiveError maps local network errno=65/51/1, refused, timeout, session_gone, and unknown safely', () => {
  const hostUnreach = classifyHandoffReceiveError(
    new Error('Connect failed for 192.0.2.10:58606 (errno=65).'),
  );
  assert.equal(hostUnreach.kind, 'local_network_or_route');
  assert.equal(hostUnreach.canRetry, true);
  assert.equal(hostUnreach.autoRetryOnForeground, true);
  assert.equal(hostUnreach.suggestOfflinePin, true);
  assert.equal(hostUnreach.title, '未连上发送设备');
  assert.match(hostUnreach.technicalDetail, /errno=65/);
  assert.equal(hostUnreach.technicalDetail.includes('192.0.2.10'), false);

  const asyncHostUnreach = classifyHandoffReceiveError(
    new Error('Connection rejected for 198.51.100.5:58606 (errno=65).'),
  );
  assert.equal(asyncHostUnreach.kind, 'local_network_or_route');
  assert.equal(asyncHostUnreach.autoRetryOnForeground, true);
  assert.equal(asyncHostUnreach.technicalDetail.includes('198.51.100.5'), false);

  const netUnreach = classifyHandoffReceiveError('Network is unreachable (errno=51)');
  assert.equal(netUnreach.kind, 'local_network_or_route');
  assert.equal(netUnreach.canRetry, true);
  assert.equal(netUnreach.autoRetryOnForeground, true);
  assert.match(netUnreach.technicalDetail, /errno=51/);

  const eperm = classifyHandoffReceiveError('Operation not permitted (errno=1)');
  assert.equal(eperm.kind, 'local_network_or_route');
  assert.equal(eperm.canRetry, true);
  assert.equal(eperm.autoRetryOnForeground, true);
  assert.match(eperm.technicalDetail, /errno=1/);

  const refused = classifyHandoffReceiveError(
    new Error('Connection rejected for 192.0.2.20:51234 (errno=61).'),
  );
  assert.equal(refused.kind, 'connection_refused');
  assert.equal(refused.canRetry, true);
  assert.equal(refused.autoRetryOnForeground, false);
  assert.match(refused.technicalDetail, /errno=61/);
  assert.equal(refused.technicalDetail.includes('192.0.2.20'), false);

  const timeout = classifyHandoffReceiveError('Connection timed out for 198.51.100.8:51234.');
  assert.equal(timeout.kind, 'timeout');
  assert.equal(timeout.canRetry, true);
  assert.equal(timeout.autoRetryOnForeground, false);
  assert.equal(timeout.technicalDetail, '连接超时');

  const etimedout = classifyHandoffReceiveError('Socket failed (errno=60)');
  assert.equal(etimedout.kind, 'timeout');
  assert.equal(etimedout.canRetry, true);
  assert.match(etimedout.technicalDetail, /errno=60/);

  for (const goneMsg of [
    'Session already consumed',
    'QR code expired',
    '二维码已过期',
    'Invalid token in LAN handoff QR.',
    'Failed to decrypt LAN handoff payload.',
    '二维码格式错误',
  ]) {
    const gone = classifyHandoffReceiveError(goneMsg);
    assert.equal(gone.kind, 'session_gone', `expected session_gone for: ${goneMsg}`);
    assert.equal(gone.canRetry, false, `expected canRetry=false for: ${goneMsg}`);
    assert.equal(gone.autoRetryOnForeground, false);
  }

  const unknown = classifyHandoffReceiveError(
    new Error('Unexpected socket error at 203.0.113.9:60000'),
  );
  assert.equal(unknown.kind, 'unknown');
  assert.equal(unknown.canRetry, true);
  assert.equal(unknown.autoRetryOnForeground, false);
  assert.equal(unknown.technicalDetail.includes('203.0.113.9'), false);
  assert.match(unknown.technicalDetail, /<局域网地址>/);
});

test('DeviceHandoffModal UI source enforces camera permission recovery, masked LAN hint, ActionButton, and symmetrical completion exits', () => {
  const modalPath = fileURLToPath(
    new URL('../src/components/handoff/DeviceHandoffModal.tsx', import.meta.url),
  );
  const src = readFileSync(modalPath, 'utf8');

  // 1. Upgraded from legacy PrimaryButton to standard ActionButton
  assert.equal(src.includes("from '@/components/PrimaryButton'"), false);
  assert.equal(src.includes("ActionButton"), true);

  // 2. Permanent camera denial recovery path via canAskAgain + Linking.openSettings()
  assert.equal(src.includes('canAskAgain'), true);
  assert.equal(src.includes('Linking.openSettings()'), true);
  assert.equal(src.includes('打开系统设置'), true);

  // 3. No raw LAN candidate IP display or user-facing aph1:// / aph2:// jargon
  assert.equal(src.includes('广播地址：'), false);
  assert.equal(src.includes('局域网加密通道已就绪'), true);
  assert.equal(src.includes('识别 aph2:// / aph1://'), false);
  assert.equal(src.includes('离线口令单码（aph1://）'), false);

  // 4. Symmetrical post-import exits (stay on current page + photo-cull + nas-download)
  assert.equal(src.includes('完成并返回当前页'), true);
  assert.equal(src.includes('/tools/photo-cull'), true);
  assert.equal(src.includes('/tools/nas-download'), true);
});
