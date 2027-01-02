import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildDupMemberThumbCandidates,
  isThumbStateUnusable,
  memberToThumbAsset,
  MODAL_TRANSITION_DELAY_MS,
  scheduleAfterModalClose,
  splitManualDuplicateGroups,
} from '../src/components/photo-cull/duplicate-cleanup/dupThumbModel.ts';
import {
  applyAllPairSuggestions,
  applyKeepRoleProtection,
  applyPreferredRoleCleanup,
  buildDuplicateCleanupPlan,
  buildDuplicateScanAnalysis,
  buildEmptyDuplicatePreferences,
  buildNasCleanupAssetsFromMembers,
  computeDuplicatePlanTotals,
  normalizeFolderJoinPath,
  toggleGroupMemberCleanup,
  type DupScanMember,
} from '../src/lib/photo-cull/duplicateCleanupPlan.ts';

function makeMember(overrides: Partial<DupScanMember> = {}): DupScanMember {
  return {
    id: 1,
    space: 'personal',
    filename: 'DSC00013.JPG',
    stem: 'dsc00013',
    baseStem: 'dsc00013',
    ext: '.jpg',
    kind: 'photo',
    hadCopySuffix: false,
    folderId: '3007',
    folderPath: '/MobileBackup/iPhone/2024/02',
    filesize: 21910850,
    width: 9504,
    height: 6336,
    time: 1708020571,
    mtimeSec: 1708000881,
    rating: 0,
    thumbUri: 'https://nas/thumb',
    previewUri: 'https://nas/xl',
    ...overrides,
  };
}

test('normalizeFolderJoinPath avoids double prefix when DSM returns absolute folder names', () => {
  assert.equal(normalizeFolderJoinPath('/', '/MobileBackup'), '/MobileBackup');
  assert.equal(
    normalizeFolderJoinPath('/MobileBackup', '/MobileBackup/iPhone/2024/02'),
    '/MobileBackup/iPhone/2024/02',
  );
  assert.equal(normalizeFolderJoinPath('/相机', '2025'), '/相机/2025');
  assert.equal(normalizeFolderJoinPath('/', '相机'), '/相机');
});

test('buildDuplicateScanAnalysis generates folder pair suggestions, excludes RAW+JPG, and splits diff-size', () => {
  const members: DupScanMember[] = [
    // iPhone vs iPad 2024/09 exact duplicate
    makeMember({
      id: 169053,
      folderId: '3789',
      folderPath: '/MobileBackup/iPhone/2024/09',
      filename: 'DSC08239.JPG',
      stem: 'dsc08239',
      baseStem: 'dsc08239',
      filesize: 33066460,
      time: 1726853903,
      mtimeSec: 1727020814,
    }),
    makeMember({
      id: 169794,
      folderId: '3793',
      folderPath: '/MobileBackup/iPad/2024/09',
      filename: 'DSC08239.JPG',
      stem: 'dsc08239',
      baseStem: 'dsc08239',
      filesize: 33066460,
      time: 1726853903,
      mtimeSec: 1727021425,
    }),
    // Camera vs MobileBackup exact duplicate (different case ext .heif / .HIF)
    makeMember({
      id: 213218,
      folderId: '4421',
      folderPath: '/MobileBackup/iPhone/2025/12',
      filename: 'DSC01794.heif',
      stem: 'dsc01794',
      baseStem: 'dsc01794',
      ext: '.heif',
      filesize: 12349440,
      time: 1766483935,
      mtimeSec: 1766462427,
    }),
    makeMember({
      id: 213365,
      folderId: '4718',
      folderPath: '/相机/2025/12/23',
      filename: 'DSC01794.HIF',
      stem: 'dsc01794',
      baseStem: 'dsc01794',
      ext: '.hif',
      filesize: 12349440,
      time: 1766483935,
      mtimeSec: 1766755348,
    }),
    // Diff size same ext (must go to manual!)
    makeMember({
      id: 158033,
      folderId: '3729',
      folderPath: '/MobileBackup/iPhone/2024/04',
      filename: 'DSC00585.JPG',
      stem: 'dsc00585',
      baseStem: 'dsc00585',
      filesize: 8181054,
      time: 1712343627,
      rating: 5,
    }),
    makeMember({
      id: 160562,
      folderId: '3750',
      folderPath: '/MobileBackup/iPad/2024/04',
      filename: 'DSC00585.JPG',
      stem: 'dsc00585',
      baseStem: 'dsc00585',
      filesize: 7827109,
      time: 1712343627,
      rating: 5,
    }),
    // RAW+JPG pair (must NOT appear in duplicate groups!)
    makeMember({
      id: 901,
      folderId: '4718',
      folderPath: '/相机/2025/12/23',
      filename: 'DSC09000.JPG',
      stem: 'dsc09000',
      baseStem: 'dsc09000',
      ext: '.jpg',
      kind: 'photo',
      filesize: 12000000,
      time: 1766489000,
    }),
    makeMember({
      id: 902,
      folderId: '4718',
      folderPath: '/相机/2025/12/23',
      filename: 'DSC09000.ARW',
      stem: 'dsc09000',
      baseStem: 'dsc09000',
      ext: '.arw',
      kind: 'raw',
      filesize: 65000000,
      time: 1766489000,
    }),
  ];

  const analysis = buildDuplicateScanAnalysis(members);

  assert.equal(analysis.totalExactGroups, 2);
  assert.equal(analysis.totalDiffSizeGroups, 1);
  assert.equal(analysis.groups.length, 3, 'RAW+JPG must be excluded');

  const phonePadPair = analysis.folderPairSuggestions.find((p) => p.pairKey === '3789<->3793');
  assert.ok(phonePadPair);
  assert.equal(phonePadPair.suggestedKeepFolderId, '3789');
  assert.equal(phonePadPair.suggestedCleanFolderId, '3793');

  const camPhonePair = analysis.folderPairSuggestions.find((p) => p.pairKey === '4421<->4718');
  assert.ok(camPhonePair);
  assert.equal(camPhonePair.suggestedKeepFolderId, '4718');
  assert.equal(camPhonePair.suggestedCleanFolderId, '4421');

  const diffGroup = analysis.groups.find((g) => g.category === 'diff_size_same_ext');
  assert.ok(diffGroup);
  assert.ok(diffGroup.diffSummaryTags.some((t) => t.includes('大小差')));

  // 应用全部建议后：2 个精确组自动匹配，1 个 diff 组仍需人工确认
  const prefs = applyAllPairSuggestions(buildEmptyDuplicatePreferences(), analysis.folderPairSuggestions);
  const plan = buildDuplicateCleanupPlan(analysis, prefs);
  assert.equal(plan.autoMatched.length, 2);
  assert.equal(plan.needsManual.length, 1);
  assert.equal(plan.needsManual[0].group.category, 'diff_size_same_ext');

  const totals = computeDuplicatePlanTotals(plan);
  assert.equal(totals.autoTrashCount, 2);
  assert.equal(totals.autoTrashBytes, 33066460 + 12349440);
  assert.equal(totals.unresolvedManualCount, 1);

  const cleanupAssets = buildNasCleanupAssetsFromMembers(totals.toMarkOneStar);
  assert.equal(cleanupAssets.length, 2);
  assert.deepEqual(
    cleanupAssets.map((a) => a.synologyItemIds?.[0]).sort((a, b) => (a ?? 0) - (b ?? 0)),
    [169794, 213218],
  );
});

test('rating conflict forces manual review when target clean side has higher rating', () => {
  const members: DupScanMember[] = [
    makeMember({ id: 10, folderId: '3789', folderPath: '/MobileBackup/iPhone/2024/09', rating: 0 }),
    makeMember({ id: 20, folderId: '3793', folderPath: '/MobileBackup/iPad/2024/09', rating: 5 }),
  ];

  const analysis = buildDuplicateScanAnalysis(members);
  let prefs = buildEmptyDuplicatePreferences();
  prefs = applyPreferredRoleCleanup(prefs, analysis.folderPairSuggestions, 'mobile_ipad');
  const plan = buildDuplicateCleanupPlan(analysis, prefs);

  assert.equal(plan.autoMatched.length, 0, 'must NOT auto-clean higher-rated copy');
  assert.equal(plan.needsManual.length, 1);
  assert.match(plan.needsManual[0].reason, /星级更高/);
});

test('keep-role protection blocks auto cleanup and toggleGroupMemberCleanup keeps at least one copy', () => {
  const members: DupScanMember[] = [
    makeMember({ id: 10, folderId: '3789', folderPath: '/MobileBackup/iPhone/2024/09' }),
    makeMember({ id: 20, folderId: '4718', folderPath: '/相机/2025/12/23' }),
  ];

  const analysis = buildDuplicateScanAnalysis(members);
  const prefs = applyKeepRoleProtection(buildEmptyDuplicatePreferences(), analysis.folderPairSuggestions, 'camera');
  assert.ok(prefs.protectedFolderIds.includes('4718'));
  const plan = buildDuplicateCleanupPlan(analysis, prefs);
  assert.equal(plan.autoMatched.length, 1);
  assert.equal(plan.autoMatched[0].trashMembers[0].id, 10);

  // Manual toggle must keep at least 1 copy
  const group = analysis.groups[0];
  let override = toggleGroupMemberCleanup(group, null, 20, [10]);
  assert.deepEqual(override.keepMemberIds, [10, 20]);
  override = toggleGroupMemberCleanup(group, override, 10, [10]);
  assert.deepEqual(override.keepMemberIds, [20]);
  assert.deepEqual(override.trashMemberIds, [10]);
  // Trying to remove last remaining keeper must be rejected
  override = toggleGroupMemberCleanup(group, override, 20, [10]);
  assert.deepEqual(override.keepMemberIds, [20]);
  assert.deepEqual(override.trashMemberIds, [10]);
});

test('1-star clean side vs 0-star unrated keep side stays in autoMatched without conflict', () => {
  const members: DupScanMember[] = [
    makeMember({ id: 10, folderId: '3789', folderPath: '/MobileBackup/iPhone/2024/09', rating: 0 }),
    makeMember({ id: 20, folderId: '3793', folderPath: '/MobileBackup/iPad/2024/09', rating: 1 }),
  ];

  const analysis = buildDuplicateScanAnalysis(members);
  assert.equal(analysis.groups.length, 1);
  assert.equal(analysis.groups[0].hasRatingConflict, false, '0★ vs 1★ must not be flagged as rating conflict');
  assert.equal(analysis.totalRatingConflictGroups, 0);
  assert.ok(analysis.groups[0].diffSummaryTags.includes('含已标 1★ 副本'));
  assert.ok(!analysis.groups[0].diffSummaryTags.some((t) => t.includes('星级不一致')));

  const prefs = applyPreferredRoleCleanup(
    buildEmptyDuplicatePreferences(),
    analysis.folderPairSuggestions,
    'mobile_ipad',
  );
  const plan = buildDuplicateCleanupPlan(analysis, prefs);

  assert.equal(plan.autoMatched.length, 1, '1★ trash vs 0★ unrated keep must remain autoMatched');
  assert.equal(plan.needsManual.length, 0);
  assert.equal(plan.autoMatched[0].trashMembers[0].id, 20);
  const totals = computeDuplicatePlanTotals(plan);
  assert.equal(totals.alreadyOneStarCount, 1);
});

test('1-star keep side vs 0-star unrated clean side forces manual protection and manual default prefers 0-star over 1-star', () => {
  const pairMembers: DupScanMember[] = [
    makeMember({ id: 10, folderId: '3789', folderPath: '/MobileBackup/iPhone/2024/09', rating: 1 }),
    makeMember({ id: 20, folderId: '3793', folderPath: '/MobileBackup/iPad/2024/09', rating: 0 }),
  ];
  const pairAnalysis = buildDuplicateScanAnalysis(pairMembers);
  const prefs = applyPreferredRoleCleanup(
    buildEmptyDuplicatePreferences(),
    pairAnalysis.folderPairSuggestions,
    'mobile_ipad',
  );
  const pairPlan = buildDuplicateCleanupPlan(pairAnalysis, prefs);
  assert.equal(pairPlan.autoMatched.length, 0, 'must NOT keep 1★ rejected copy while cleaning 0★ unrated copy');
  assert.equal(pairPlan.needsManual.length, 1);
  assert.match(pairPlan.needsManual[0].reason, /保留侧已标 1★/);

  const diffMembers: DupScanMember[] = [
    makeMember({ id: 100, folderId: '3789', folderPath: '/MobileBackup/iPhone/2024/09', filesize: 9_000_000, rating: 1 }),
    makeMember({ id: 200, folderId: '3793', folderPath: '/MobileBackup/iPad/2024/09', filesize: 5_000_000, rating: 0 }),
  ];
  const diffAnalysis = buildDuplicateScanAnalysis(diffMembers);
  const diffPlan = buildDuplicateCleanupPlan(diffAnalysis, buildEmptyDuplicatePreferences());
  assert.equal(diffPlan.needsManual.length, 1);
  assert.deepEqual(diffPlan.needsManual[0].suggestedKeepIds, [200], 'default keeper must prefer 0★ unrated over 1★ rejected');
});

test('buildDuplicateScanAnalysis tags video duration deltas in diffSummaryTags', () => {
  const members: DupScanMember[] = [
    makeMember({
      id: 301,
      filename: 'IMG_1153.mov',
      stem: 'img_1153',
      baseStem: 'img_1153',
      ext: '.mov',
      kind: 'video',
      filesize: 107_000_000,
      durationSec: 12,
    }),
    makeMember({
      id: 302,
      filename: 'IMG_1153_1.MOV',
      stem: 'img_1153_1',
      baseStem: 'img_1153',
      ext: '.mov',
      kind: 'video',
      hadCopySuffix: true,
      filesize: 1_300_000_000,
      durationSec: 95,
    }),
  ];
  const analysis = buildDuplicateScanAnalysis(members);
  assert.equal(analysis.groups.length, 1);
  assert.ok(
    analysis.groups[0].diffSummaryTags.some((t) => t.startsWith('时长差 ')),
    `expected duration delta tag, got ${JSON.stringify(analysis.groups[0].diffSummaryTags)}`,
  );
});

test('toggling from undecided effectiveKeepIds immediately marks the tapped photo as trash with clear reason text', () => {
  const members: DupScanMember[] = [
    makeMember({ id: 210903, filename: 'IMG_20251122_172631_1.jpg', stem: 'img_20251122_172631_1', baseStem: 'img_20251122_172631', hadCopySuffix: true, filesize: 3_300_000, folderId: '4415' }),
    makeMember({ id: 210904, filename: 'IMG_20251122_172631.jpg', stem: 'img_20251122_172631', baseStem: 'img_20251122_172631', filesize: 3_100_000, folderId: '4415' }),
  ];
  const analysis = buildDuplicateScanAnalysis(members);
  const initialPlan = buildDuplicateCleanupPlan(analysis, buildEmptyDuplicatePreferences());
  assert.equal(initialPlan.needsManual.length, 1);
  assert.deepEqual(initialPlan.needsManual[0].effectiveKeepIds, [210903, 210904]);

  // Tapping the smaller photo (210904) MUST mark 210904 as trash immediately
  const group = initialPlan.needsManual[0].group;
  const ov = toggleGroupMemberCleanup(group, null, 210904, initialPlan.needsManual[0].effectiveKeepIds);
  assert.deepEqual(ov.keepMemberIds, [210903]);
  assert.deepEqual(ov.trashMemberIds, [210904]);

  const updatedPlan = buildDuplicateCleanupPlan(analysis, {
    ...buildEmptyDuplicatePreferences(),
    manualOverrides: { [group.groupKey]: ov },
  });
  assert.equal(updatedPlan.needsManual[0].reason, '已选：保留 1 份 · 标 1★ 淘汰 1 份');

  // Restoring 210904 returns both to kept with accurate reason text
  const restored = toggleGroupMemberCleanup(group, ov, 210904, updatedPlan.needsManual[0].effectiveKeepIds);
  const restoredPlan = buildDuplicateCleanupPlan(analysis, {
    ...buildEmptyDuplicatePreferences(),
    manualOverrides: { [group.groupKey]: restored },
  });
  assert.equal(restoredPlan.needsManual[0].reason, '当前全部保留（暂未标 1★ 淘汰）');
});

test('memberToThumbAsset, isThumbStateUnusable, and buildDupMemberThumbCandidates handle deduplication and thumb readiness states', () => {
  const videoMember = makeMember({
    id: 502,
    space: 'shared',
    folderId: '99',
    folderPath: '/共享/家庭视频',
    filename: 'CLIP_001.MOV',
    stem: 'clip_001',
    baseStem: 'clip_001',
    ext: '.mov',
    kind: 'video',
    width: 0,
    height: 0,
    durationSec: 18.5,
    ownerUserId: 7,
    rating: 3,
    thumbUri: 'https://nas/thumb-sm',
    previewUri: '',
    thumbFallbackUris: [' https://nas/thumb-m ', 'https://nas/thumb-sm', ''],
    previewFallbackUris: ['https://nas/xl-1'],
    thumbReadyState: { sm: 'broken', m: 'CONVERTING', xl: ' broken ' },
  });

  const asset = memberToThumbAsset(videoMember, 'album-secret');
  assert.equal(asset.id, 'syno:shared:99:clip_001:502');
  assert.equal(asset.source, 'synology');
  assert.equal(asset.mediaType, 'video');
  assert.equal(asset.uri, 'https://nas/thumb-sm');
  assert.equal(asset.width, 1600);
  assert.equal(asset.height, 1067);
  assert.equal(asset.durationSec, 18.5);
  assert.equal(asset.ownerUserId, 7);
  assert.deepEqual(asset.synologyItemIds, [502]);
  assert.equal(asset.subtitle, '/共享/家庭视频');
  assert.equal('videoDownloadUrl' in asset, true);
  assert.equal(asset.videoDownloadUrl, undefined);

  // All non-empty states are broken/converting -> unusable
  assert.equal(isThumbStateUnusable(videoMember), true);
  // At least one size ready -> usable
  assert.equal(
    isThumbStateUnusable(
      makeMember({ thumbReadyState: { sm: 'ready', m: 'converting', xl: 'broken' } }),
    ),
    false,
  );
  // Missing or empty thumbReadyState -> conservatively usable (let Image try loading)
  assert.equal(isThumbStateUnusable(makeMember({ thumbReadyState: undefined })), false);
  assert.equal(isThumbStateUnusable(makeMember({ thumbReadyState: { sm: '  ' } })), false);

  // Candidate URI priority & deduplication
  const candidates = buildDupMemberThumbCandidates(
    {
      thumbUri: ' https://nas/thumb-sm ',
      thumbFallbackUris: ['https://nas/thumb-sm', 'https://nas/thumb-m', '   '],
      previewUri: 'https://nas/xl-1',
      uri: 'https://nas/thumb-m',
    },
    'file:///cache/extracted-cover.jpg',
  );
  assert.deepEqual(candidates, [
    'file:///cache/extracted-cover.jpg',
    'https://nas/thumb-sm',
    'https://nas/thumb-m',
    'https://nas/xl-1',
  ]);
});

test('scheduleAfterModalClose closes first modal synchronously and delays stage-two callback by 150ms', async () => {
  assert.equal(MODAL_TRANSITION_DELAY_MS, 150);
  const events: string[] = [];

  await new Promise<void>((resolve) => {
    scheduleAfterModalClose(
      () => {
        events.push('close');
      },
      () => {
        events.push('open_next');
        resolve();
      },
      25,
    );
    // Immediately after scheduling, only close must have fired in this tick/batch
    assert.deepEqual(events, ['close']);
  });

  assert.deepEqual(events, ['close', 'open_next']);
});

test('splitManualDuplicateGroups separates safe already-1-star manual groups from undecided or conflicting groups', () => {
  const members: DupScanMember[] = [
    // Group A: 1★ vs 0★ diff-size without conflict -> alreadyOneStarItems
    makeMember({
      id: 701,
      filename: 'IMG_701.JPG',
      stem: 'img_701',
      baseStem: 'img_701',
      folderId: '3789',
      filesize: 4_000_000,
      rating: 1,
    }),
    makeMember({
      id: 702,
      filename: 'IMG_701.JPG',
      stem: 'img_701',
      baseStem: 'img_701',
      folderId: '3793',
      filesize: 4_020_000,
      rating: 0,
    }),
    // Group B: both 0★ diff-size -> undecidedItems
    makeMember({
      id: 801,
      filename: 'IMG_801.JPG',
      stem: 'img_801',
      baseStem: 'img_801',
      folderId: '3789',
      filesize: 5_000_000,
      rating: 0,
    }),
    makeMember({
      id: 802,
      filename: 'IMG_801.JPG',
      stem: 'img_801',
      baseStem: 'img_801',
      folderId: '3793',
      filesize: 3_500_000,
      rating: 0,
    }),
  ];

  const analysis = buildDuplicateScanAnalysis(members);
  const plan = buildDuplicateCleanupPlan(analysis, buildEmptyDuplicatePreferences());
  const split = splitManualDuplicateGroups(plan);

  assert.equal(split.alreadyOneStarItems.length, 1);
  assert.equal(split.undecidedItems.length, 1);
  assert.equal(split.alreadyOneStarTargets.length, 1);
  assert.equal(split.alreadyOneStarTargets[0].itemId, 701);
  assert.equal(split.alreadyOneStarBytes, 4_000_000);
});
