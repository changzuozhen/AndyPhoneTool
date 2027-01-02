import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildNasCleanupManifest,
  extractStageTwoCleanupNasAssets,
  isCrossUserPersonalAsset,
  isCrossUserPersonalCleanupGroup,
  isSafeHomesPhotosFilePath,
  isValidHomesUserDirName,
  matchCrossUserPhysicalFile,
  partitionNasPendingForRatingSync,
  validateResolvedStemGroupPaths,
} from '../src/lib/photo-cull/cullEngine.ts';
import {
  executeCrossUserPersonalDeleteWorkflow,
  type CrossUserPostSynologyFormFn,
} from '../src/lib/photo-cull/crossUserDeleteWorkflow.ts';
import type { CullAsset, PendingMutation } from '../src/lib/photo-cull/types.ts';
import type { NasServerConfig } from '../src/lib/synology/nasKeychain.ts';

function makeSynologyAsset(overrides: Partial<CullAsset> & { id: string }): CullAsset {
  return {
    source: 'synology',
    mediaType: 'photo',
    filename: 'IMG_0001.JPG',
    uri: 'https://nas.example/thumb',
    width: 4000,
    height: 3000,
    createdAt: 1_700_000_000_000,
    fileSize: 4_200_000,
    folderId: 55,
    synologyItemIds: [101],
    synologyFiles: [
      { id: 101, filename: 'IMG_0001.JPG', filesize: 4_200_000, rating: 0, ownerUserId: 2 },
    ],
    ownerUserId: 2,
    rating: 0,
    ...overrides,
  };
}

const TEST_NAS_CFG: NasServerConfig = {
  host: 'nas.example.local',
  port: 5001,
  scheme: 'https',
  account: 'admin_user',
  connectionMode: 'direct',
  quickConnectId: '',
};

test('isCrossUserPersonalAsset 与 isCrossUserPersonalCleanupGroup 准确区分空间与归属人', () => {
  const otherPersonal = makeSynologyAsset({ id: 'syno:personal:55:img_0001:101', ownerUserId: 2 });
  const ownPersonal = makeSynologyAsset({
    id: 'syno:personal:55:img_0002:102',
    ownerUserId: 1,
    synologyFiles: [{ id: 102, filename: 'IMG_0002.JPG', filesize: 3_000_000, ownerUserId: 1 }],
  });
  const sharedSpaceItem = makeSynologyAsset({
    id: 'syno:shared:55:img_0003:103',
    ownerUserId: 0,
    synologyFiles: [{ id: 103, filename: 'IMG_0003.JPG', filesize: 3_000_000, ownerUserId: 0 }],
  });
  const mixedStemGroup = makeSynologyAsset({
    id: 'syno:personal:55:img_0004:104',
    ownerUserId: 1,
    synologyFiles: [
      { id: 104, filename: 'IMG_0004.JPG', filesize: 3_000_000, ownerUserId: 1 },
      { id: 105, filename: 'IMG_0004.ARW', filesize: 24_000_000, ownerUserId: 2 },
    ],
  });

  assert.equal(isCrossUserPersonalAsset(otherPersonal, 1), true);
  assert.equal(isCrossUserPersonalAsset(ownPersonal, 1), false);
  assert.equal(isCrossUserPersonalAsset(sharedSpaceItem, 1), false);
  assert.equal(isCrossUserPersonalAsset(mixedStemGroup, 1), true);
  assert.equal(isCrossUserPersonalAsset(otherPersonal, null), false);

  const manifest = buildNasCleanupManifest([otherPersonal, ownPersonal, sharedSpaceItem], undefined, {
    currentFotoUserId: 1,
  });
  assert.equal(manifest.groups[0]?.isCrossUserPersonal, true);
  assert.equal(manifest.groups[0]?.isOtherOwner, true);
  assert.equal(isCrossUserPersonalCleanupGroup(manifest.groups[0]!, 1), true);
  assert.equal(isCrossUserPersonalCleanupGroup(manifest.groups[1]!, 1), false);
  assert.equal(isCrossUserPersonalCleanupGroup(manifest.groups[2]!, 1), false);
});

test('partitionNasPendingForRatingSync 与 extractStageTwoCleanupNasAssets 正确分流与水合', () => {
  const crossTrashAsset = makeSynologyAsset({ id: 'syno:personal:55:img_0001:101', ownerUserId: 2 });
  const crossKeepAsset = makeSynologyAsset({ id: 'syno:personal:55:img_0002:102', ownerUserId: 2 });
  const ownTrashAsset = makeSynologyAsset({
    id: 'syno:personal:55:img_0003:103',
    ownerUserId: 1,
    synologyFiles: [{ id: 103, filename: 'IMG_0003.JPG', filesize: 2_000_000, ownerUserId: 1 }],
  });
  const sharedKeepAsset = makeSynologyAsset({
    id: 'syno:shared:55:img_0004:104',
    ownerUserId: 0,
    synologyFiles: [{ id: 104, filename: 'IMG_0004.JPG', filesize: 2_000_000, ownerUserId: 0 }],
  });
  const placeholderCrossAsset = makeSynologyAsset({
    id: 'syno:personal:55:img_0005:105',
    filename: 'NAS #105',
    fileSize: 0,
    ownerUserId: 2,
    synologyFiles: undefined,
  });

  const pendingItems: PendingMutation[] = [
    { assetId: crossTrashAsset.id, asset: crossTrashAsset, decision: 'trash', starRating: 1, createdAt: 10 },
    { assetId: crossKeepAsset.id, asset: crossKeepAsset, decision: 'keep', starRating: 3, createdAt: 11 },
    { assetId: ownTrashAsset.id, asset: ownTrashAsset, decision: 'trash', starRating: 1, createdAt: 12 },
    { assetId: sharedKeepAsset.id, asset: sharedKeepAsset, decision: 'keep', starRating: 3, createdAt: 13 },
  ];

  const partitioned = partitionNasPendingForRatingSync(pendingItems, 1);
  assert.deepEqual(
    partitioned.syncableToFoto.map((m) => m.assetId),
    [ownTrashAsset.id, sharedKeepAsset.id],
  );
  assert.deepEqual(
    partitioned.crossUserTrash.map((m) => m.assetId),
    [crossTrashAsset.id],
  );
  assert.deepEqual(
    partitioned.crossUserNonTrash.map((m) => m.assetId),
    [crossKeepAsset.id],
  );

  // 未水合占位资产在 allAssets 未包含详情时不直接进清理池；若 allAssets 含完整数据则水合进入
  const pendingMap: Record<string, PendingMutation> = {
    [crossTrashAsset.id]: {
      assetId: crossTrashAsset.id,
      asset: { ...crossTrashAsset, filename: 'NAS #101', fileSize: 0 },
      decision: 'trash',
      starRating: 1,
      createdAt: 10,
    },
    [placeholderCrossAsset.id]: {
      assetId: placeholderCrossAsset.id,
      asset: placeholderCrossAsset,
      decision: 'trash',
      starRating: 1,
      createdAt: 14,
    },
  };
  const committedOneStarOwn = makeSynologyAsset({
    id: 'syno:personal:55:img_0006:106',
    ownerUserId: 1,
    rating: 1,
    synologyFiles: [{ id: 106, filename: 'IMG_0006.JPG', filesize: 1_500_000, ownerUserId: 1 }],
  });

  const stageTwo = extractStageTwoCleanupNasAssets([committedOneStarOwn, crossTrashAsset], pendingMap, 1);
  assert.deepEqual(
    stageTwo.map((a) => a.id),
    [committedOneStarOwn.id, crossTrashAsset.id],
  );
  assert.equal(stageTwo[1].filename, 'IMG_0001.JPG');
  assert.equal(stageTwo[1].rating, 1);
});

test('/homes 安全路径校验、四重匹配门禁与同词干同目录校验', () => {
  assert.equal(isValidHomesUserDirName('member_a', 'admin_user'), true);
  assert.equal(isValidHomesUserDirName('Admin_User', 'admin_user'), false);
  assert.equal(isValidHomesUserDirName('#recycle', null), false);
  assert.equal(isValidHomesUserDirName('@eaDir', null), false);
  assert.equal(isValidHomesUserDirName('.SYNOPPSDB', null), false);

  assert.equal(isSafeHomesPhotosFilePath('/homes/member_a/Photos/2026/12/IMG_0001.JPG'), true);
  assert.equal(isSafeHomesPhotosFilePath('/homes/member_a/Photos/#recycle/IMG_0001.JPG'), false);
  assert.equal(isSafeHomesPhotosFilePath('/homes/member_a/Photos/@eaDir/IMG_0001.JPG'), false);
  assert.equal(isSafeHomesPhotosFilePath('/homes/member_a/Photos/#snapshot/IMG_0001.JPG'), false);
  assert.equal(isSafeHomesPhotosFilePath('/homes/member_a/Photos/../Drive/IMG_0001.JPG'), false);
  assert.equal(isSafeHomesPhotosFilePath('/homes/member_a/Drive/IMG_0001.JPG'), false);

  // 字节缺失拒绝
  assert.equal(
    matchCrossUserPhysicalFile(
      { filename: 'IMG_0001.JPG', filesize: 0 },
      [{ name: 'IMG_0001.JPG', path: '/homes/member_a/Photos/2026/IMG_0001.JPG', size: 100 }],
    ).ok,
    false,
  );

  // 0 命中拒绝
  assert.equal(
    matchCrossUserPhysicalFile(
      { filename: 'IMG_0001.JPG', filesize: 4_200_000 },
      [{ name: 'IMG_0001.JPG', path: '/homes/member_a/Photos/2026/IMG_0001.JPG', size: 4_199_999 }],
    ).ok,
    false,
  );

  // 多副本同大小 fail closed
  const dupMatch = matchCrossUserPhysicalFile(
    { filename: 'IMG_0001.JPG', filesize: 4_200_000 },
    [
      { name: 'IMG_0001.JPG', path: '/homes/member_a/Photos/2026/A/IMG_0001.JPG', size: 4_200_000 },
      { name: 'IMG_0001.JPG', path: '/homes/member_a/Photos/2026/B/IMG_0001.JPG', size: 4_200_000 },
    ],
  );
  assert.equal(dupMatch.ok, false);

  // 排除系统目录后唯一命中放行
  const singleMatch = matchCrossUserPhysicalFile(
    { filename: 'IMG_0001.JPG', filesize: 4_200_000 },
    [
      { name: 'IMG_0001.JPG', path: '/homes/member_a/Photos/#recycle/IMG_0001.JPG', size: 4_200_000 },
      { name: 'IMG_0001.JPG', path: '/homes/member_a/Photos/2026/12/IMG_0001.JPG', size: 4_200_000 },
    ],
  );
  assert.equal(singleMatch.ok, true);
  if (singleMatch.ok) {
    assert.equal(singleMatch.username, 'member_a');
    assert.equal(singleMatch.parentDir, '/homes/member_a/Photos/2026/12');
  }

  // 同词干 RAW+JPG 同目录通过，异目录拒绝
  assert.equal(
    validateResolvedStemGroupPaths([
      { path: '/homes/member_a/Photos/2026/12/IMG_0001.JPG', username: 'member_a', parentDir: '/homes/member_a/Photos/2026/12' },
      { path: '/homes/member_a/Photos/2026/12/IMG_0001.ARW', username: 'member_a', parentDir: '/homes/member_a/Photos/2026/12' },
    ]).ok,
    true,
  );
  assert.equal(
    validateResolvedStemGroupPaths([
      { path: '/homes/member_a/Photos/2026/12/IMG_0001.JPG', username: 'member_a', parentDir: '/homes/member_a/Photos/2026/12' },
      { path: '/homes/member_a/Photos/2026/11/IMG_0001.ARW', username: 'member_a', parentDir: '/homes/member_a/Photos/2026/11' },
    ]).ok,
    false,
  );
});

test('executeCrossUserPersonalDeleteWorkflow: 非管理员 /homes 403/408 严格阻断', async () => {
  const asset = makeSynologyAsset({ id: 'syno:personal:55:img_0001:101', ownerUserId: 2 });
  const manifest = buildNasCleanupManifest([asset], undefined, { currentFotoUserId: 1 });

  for (const errorCode of [403, 408]) {
    const res = await executeCrossUserPersonalDeleteWorkflow(TEST_NAS_CFG, 'foto_sid', manifest.groups, {
      currentFotoUserId: 1,
      pollIntervalMs: 0,
      runFsSession: (cfg, op) => op({ cfg, baseUrl: 'https://nas.example.local:5001', sid: 'fs_sid' }),
      postForm: async (_baseUrl, _cgi, params) => {
        if (params.api === 'SYNO.FileStation.List' && params.folder_path === '/homes') {
          return { success: false, error: { code: errorCode } };
        }
        return { success: true };
      },
    });
    assert.equal(res.succeededCount, 0);
    assert.equal(res.failedCount, 1);
    assert.match(res.failedGroups[0]?.reason ?? '', errorCode === 403 ? /管理员权限/ : /未找到 DSM \/homes/);
  }
});

test('executeCrossUserPersonalDeleteWorkflow: 同批目录缓存复用 + 同步删除与 103 异步回退', async () => {
  const a1 = makeSynologyAsset({
    id: 'syno:personal:55:img_0001:101',
    filename: 'IMG_0001.JPG',
    fileSize: 4_200_000,
    folderId: 55,
    ownerUserId: 2,
    synologyItemIds: [101],
    synologyFiles: [{ id: 101, filename: 'IMG_0001.JPG', filesize: 4_200_000, ownerUserId: 2 }],
  });
  const a2 = makeSynologyAsset({
    id: 'syno:personal:55:img_0002:102',
    filename: 'IMG_0002.JPG',
    fileSize: 3_800_000,
    folderId: 55,
    ownerUserId: 2,
    synologyItemIds: [102],
    synologyFiles: [{ id: 102, filename: 'IMG_0002.JPG', filesize: 3_800_000, ownerUserId: 2 }],
  });
  const manifest = buildNasCleanupManifest([a1, a2], undefined, { currentFotoUserId: 1 });

  let searchStartCount = 0;
  let asyncStatusPolls = 0;
  const deletedPayloads: Array<{ method: string; path: string; recursive: string }> = [];

  const mockPostForm: CrossUserPostSynologyFormFn = async (_baseUrl, _cgi, params) => {
    const api = params.api;
    const method = params.method;

    if (api === 'SYNO.FileStation.List' && method === 'list') {
      if (params.folder_path === '/homes') {
        return {
          success: true,
          data: {
            files: [
              { name: '#recycle', path: '/homes/#recycle', isdir: true },
              { name: 'admin_user', path: '/homes/admin_user', isdir: true },
              { name: 'member_a', path: '/homes/member_a', isdir: true },
            ],
          } as never,
        };
      }
      if (params.folder_path === '/homes/member_a/Photos') {
        return { success: true, data: { files: [] } as never };
      }
      if (params.folder_path === '/homes/member_a/Photos/2026/12') {
        return {
          success: true,
          data: {
            files: [
              {
                name: 'IMG_0001.JPG',
                path: '/homes/member_a/Photos/2026/12/IMG_0001.JPG',
                isdir: false,
                additional: { size: 4_200_000 },
              },
              {
                name: 'IMG_0002.JPG',
                path: '/homes/member_a/Photos/2026/12/IMG_0002.JPG',
                isdir: false,
                additional: { size: 3_800_000 },
              },
            ],
          } as never,
        };
      }
    }

    if (api === 'SYNO.FileStation.Search') {
      if (method === 'start') {
        searchStartCount += 1;
        return { success: true, data: { taskid: 'search_task_1' } as never };
      }
      if (method === 'list') {
        return {
          success: true,
          data: {
            finished: true,
            files: [
              {
                name: 'IMG_0001.JPG',
                path: '/homes/member_a/Photos/2026/12/IMG_0001.JPG',
                isdir: false,
                additional: { size: 4_200_000 },
              },
            ],
          } as never,
        };
      }
      if (method === 'clean') {
        return { success: true };
      }
    }

    if (api === 'SYNO.FileStation.Delete') {
      if (method === 'delete') {
        deletedPayloads.push({ method, path: params.path, recursive: params.recursive });
        if (params.path.includes('IMG_0002.JPG')) {
          return { success: false, error: { code: 103 } };
        }
        return { success: true };
      }
      if (method === 'start') {
        deletedPayloads.push({ method, path: params.path, recursive: params.recursive });
        return { success: true, data: { taskid: 'del_task_1' } as never };
      }
      if (method === 'status') {
        asyncStatusPolls += 1;
        return { success: true, data: { finished: asyncStatusPolls >= 2 } as never };
      }
    }

    return { success: false, error: { code: 103 } };
  };

  const res = await executeCrossUserPersonalDeleteWorkflow(TEST_NAS_CFG, 'foto_sid', manifest.groups, {
    currentFotoUserId: 1,
    pollIntervalMs: 0,
    runFsSession: (cfg, op) => op({ cfg, baseUrl: 'https://nas.example.local:5001', sid: 'fs_sid' }),
    postForm: mockPostForm,
  });

  assert.equal(searchStartCount, 1);
  assert.equal(asyncStatusPolls, 2);
  assert.equal(res.succeededCount, 2);
  assert.equal(res.failedCount, 0);
  assert.equal(res.freedBytes, 8_000_000);
  assert.deepEqual(res.succeededAssetIds, [a1.id, a2.id]);
  assert.equal(deletedPayloads.length, 3);
  for (const p of deletedPayloads) {
    assert.equal(p.recursive, 'false');
  }
});
