import assert from 'node:assert/strict';
import test from 'node:test';
import {
  inferStepDirection,
  planSlidingWindowPrefetch,
} from '../src/lib/photo-cull/slidingWindowPrefetch.ts';

function makeIds(count: number): string[] {
  return Array.from({ length: count }, (_, idx) => `a${idx}`);
}

test('inferStepDirection tracks forward, backward, stay, and non-finite inputs', () => {
  assert.equal(inferStepDirection(0, 1), 'forward');
  assert.equal(inferStepDirection(3, 5, 'backward'), 'forward');
  assert.equal(inferStepDirection(5, 4, 'forward'), 'backward');
  assert.equal(inferStepDirection(5, 0), 'backward');
  assert.equal(inferStepDirection(4, 4), 'forward');
  assert.equal(inferStepDirection(4, 4, 'backward'), 'backward');
  assert.equal(inferStepDirection(4, 4, 'forward'), 'forward');
  assert.equal(inferStepDirection(Number.NaN, 2, 'backward'), 'backward');
  assert.equal(inferStepDirection(2, Number.POSITIVE_INFINITY), 'forward');
});

test('lan forward and backward plans match exact concurrency, tiers, policies, and protected windows', () => {
  const ids = makeIds(40);
  const current = 20;

  const fwd = planSlidingWindowPrefetch({
    assetIds: ids,
    currentIndex: current,
    direction: 'forward',
    profile: 'lan',
  });
  assert.equal(fwd.concurrency, 4);
  assert.equal(fwd.direction, 'forward');
  assert.equal(fwd.profile, 'lan');

  // Protected [12..36]
  assert.deepEqual(fwd.protectedAssetIds, ids.slice(12, 37));

  const fwdHot = fwd.tasks.filter((t) => t.tier === 'hot_memory');
  const fwdWarm = fwd.tasks.filter((t) => t.tier === 'warm_disk');
  const fwdThumb = fwd.tasks.filter((t) => t.tier === 'thumb_strip');

  assert.deepEqual(
    fwdHot.map((t) => t.index).sort((a, b) => a - b),
    [19, 20, 21, 22, 23],
  );
  assert.ok(fwdHot.every((t) => t.variant === 'preview' && t.cachePolicy === 'memory-disk'));

  assert.deepEqual(
    fwdWarm.map((t) => t.index).sort((a, b) => a - b),
    [24, 25, 26, 27, 28],
  );
  assert.ok(fwdWarm.every((t) => t.variant === 'preview' && t.cachePolicy === 'disk'));

  assert.deepEqual(
    fwdThumb.map((t) => t.index).sort((a, b) => a - b),
    ids.slice(15, 31).map((_, k) => 15 + k),
  );
  assert.ok(fwdThumb.every((t) => t.variant === 'thumb' && t.cachePolicy === 'disk'));

  // Priority order: current (0) -> +1 (1) -> -1 (2) -> remaining hot -> thumb -> warm
  assert.equal(fwd.tasks[0].index, 20);
  assert.equal(fwd.tasks[0].variant, 'preview');
  assert.equal(fwd.tasks[0].priority, 0);
  assert.equal(fwd.tasks[1].index, 21);
  assert.equal(fwd.tasks[1].variant, 'preview');
  assert.equal(fwd.tasks[1].priority, 1);
  assert.equal(fwd.tasks[2].index, 19);
  assert.equal(fwd.tasks[2].variant, 'preview');
  assert.equal(fwd.tasks[2].priority, 2);

  const maxHotPriority = Math.max(...fwdHot.map((t) => t.priority));
  const minThumbPriority = Math.min(...fwdThumb.map((t) => t.priority));
  const maxThumbPriority = Math.max(...fwdThumb.map((t) => t.priority));
  const minWarmPriority = Math.min(...fwdWarm.map((t) => t.priority));
  assert.ok(maxHotPriority < minThumbPriority);
  assert.ok(maxThumbPriority < minWarmPriority);

  // Backward mirrors: hot [17..21], warm [12..16], thumb [10..25], protected [4..28]
  const bwd = planSlidingWindowPrefetch({
    assetIds: ids,
    currentIndex: current,
    direction: 'backward',
    profile: 'lan',
  });
  assert.equal(bwd.concurrency, 4);
  assert.deepEqual(bwd.protectedAssetIds, ids.slice(4, 29));
  assert.deepEqual(
    bwd.tasks.filter((t) => t.tier === 'hot_memory').map((t) => t.index).sort((a, b) => a - b),
    [17, 18, 19, 20, 21],
  );
  assert.deepEqual(
    bwd.tasks.filter((t) => t.tier === 'warm_disk').map((t) => t.index).sort((a, b) => a - b),
    [12, 13, 14, 15, 16],
  );
  assert.deepEqual(
    bwd.tasks.filter((t) => t.tier === 'thumb_strip').map((t) => t.index).sort((a, b) => a - b),
    ids.slice(10, 26).map((_, k) => 10 + k),
  );
  // In backward direction, immediate step +1 is index 19 (priority 1), opposite -1 is index 21 (priority 2)
  assert.equal(bwd.tasks[0].index, 20);
  assert.equal(bwd.tasks[1].index, 19);
  assert.equal(bwd.tasks[2].index, 21);
});

test('relay profile uses gentler concurrency and tighter mirrored windows', () => {
  const ids = makeIds(30);
  const current = 12;

  const fwd = planSlidingWindowPrefetch({
    assetIds: ids,
    currentIndex: current,
    direction: 'forward',
    profile: 'relay',
  });
  assert.equal(fwd.concurrency, 2);
  assert.deepEqual(
    fwd.tasks.filter((t) => t.tier === 'hot_memory').map((t) => t.index).sort((a, b) => a - b),
    [11, 12, 13, 14],
  );
  assert.deepEqual(
    fwd.tasks.filter((t) => t.tier === 'warm_disk').map((t) => t.index).sort((a, b) => a - b),
    [15, 16],
  );
  assert.deepEqual(
    fwd.tasks.filter((t) => t.tier === 'thumb_strip').map((t) => t.index).sort((a, b) => a - b),
    [9, 10, 11, 12, 13, 14, 15, 16, 17],
  );
  assert.deepEqual(fwd.protectedAssetIds, ids.slice(7, 21));

  const bwd = planSlidingWindowPrefetch({
    assetIds: ids,
    currentIndex: current,
    direction: 'backward',
    profile: 'relay',
  });
  assert.equal(bwd.concurrency, 2);
  assert.deepEqual(
    bwd.tasks.filter((t) => t.tier === 'hot_memory').map((t) => t.index).sort((a, b) => a - b),
    [10, 11, 12, 13],
  );
  assert.deepEqual(
    bwd.tasks.filter((t) => t.tier === 'warm_disk').map((t) => t.index).sort((a, b) => a - b),
    [8, 9],
  );
  assert.deepEqual(
    bwd.tasks.filter((t) => t.tier === 'thumb_strip').map((t) => t.index).sort((a, b) => a - b),
    [7, 8, 9, 10, 11, 12, 13, 14, 15],
  );
  assert.deepEqual(bwd.protectedAssetIds, ids.slice(4, 18));
});

test('local profile schedules hot_memory previews only with concurrency 3', () => {
  const ids = makeIds(30);
  const current = 12;

  const fwd = planSlidingWindowPrefetch({
    assetIds: ids,
    currentIndex: current,
    direction: 'forward',
    profile: 'local',
  });
  assert.equal(fwd.concurrency, 3);
  assert.deepEqual(
    fwd.tasks.map((t) => t.index).sort((a, b) => a - b),
    [11, 12, 13, 14, 15],
  );
  assert.ok(fwd.tasks.every((t) => t.tier === 'hot_memory'));
  assert.ok(fwd.tasks.every((t) => t.variant === 'preview'));
  assert.ok(fwd.tasks.every((t) => t.cachePolicy === 'memory-disk'));
  assert.deepEqual(fwd.protectedAssetIds, ids.slice(6, 23));

  const bwd = planSlidingWindowPrefetch({
    assetIds: ids,
    currentIndex: current,
    direction: 'backward',
    profile: 'local',
  });
  assert.equal(bwd.concurrency, 3);
  assert.deepEqual(
    bwd.tasks.map((t) => t.index).sort((a, b) => a - b),
    [9, 10, 11, 12, 13],
  );
  assert.deepEqual(bwd.protectedAssetIds, ids.slice(2, 19));
});

test('deduplicates tasks per assetId:variant keeping lowest numeric priority', () => {
  const plan = planSlidingWindowPrefetch({
    assetIds: ['dup', 'b', 'dup', 'c', 'd'],
    currentIndex: 2,
    direction: 'forward',
    profile: 'lan',
  });
  const keys = plan.tasks.map((t) => `${t.assetId}:${t.variant}`);
  assert.equal(keys.length, new Set(keys).size);
  const dupPreview = plan.tasks.find((t) => t.assetId === 'dup' && t.variant === 'preview');
  assert.ok(dupPreview);
  assert.equal(dupPreview.index, 2);
  assert.equal(dupPreview.priority, 0);
  assert.equal(dupPreview.tier, 'hot_memory');
});

test('handles empty lists and clamps out-of-range indices safely', () => {
  const empty = planSlidingWindowPrefetch({
    assetIds: [],
    currentIndex: 5,
    direction: 'forward',
    profile: 'lan',
    hasMoreAssets: true,
    loadingMore: false,
  });
  assert.deepEqual(empty.tasks, []);
  assert.deepEqual(empty.protectedAssetIds, []);
  assert.equal(empty.shouldLoadNextPage, false);

  const ids = makeIds(4);
  const low = planSlidingWindowPrefetch({
    assetIds: ids,
    currentIndex: -10,
    direction: 'backward',
    profile: 'relay',
  });
  assert.equal(low.tasks[0].index, 0);
  assert.ok(low.tasks.every((t) => t.index >= 0 && t.index < ids.length));

  const high = planSlidingWindowPrefetch({
    assetIds: ids,
    currentIndex: 99,
    direction: 'forward',
    profile: 'lan',
  });
  assert.equal(high.tasks[0].index, 3);
  assert.ok(high.tasks.every((t) => t.index >= 0 && t.index < ids.length));
});

test('evictableResolvedKeys retains up to maxRetainedResolvedKeys and never evicts protected or pinned assets', () => {
  const ids = makeIds(100);
  const existingKeys = [
    'a0:preview',
    'a1:thumb',
    'a2:preview',
    'a3:thumb',
    'a4:preview',
    'a50:preview', // protected (in lan forward [42..66])
    'a51:thumb',   // protected
    'a6:preview',
    'a7:thumb',
  ];

  // Below limit -> nothing evicted
  const underLimit = planSlidingWindowPrefetch({
    assetIds: ids,
    currentIndex: 50,
    direction: 'forward',
    profile: 'lan',
    existingResolvedKeys: existingKeys,
    maxRetainedResolvedKeys: 9,
  });
  assert.deepEqual(underLimit.evictableResolvedKeys, []);

  // Over limit by 4 -> pin a1, protect a50/a51 -> evict a0, a2, a3, a4
  const overLimit = planSlidingWindowPrefetch({
    assetIds: ids,
    currentIndex: 50,
    direction: 'forward',
    profile: 'lan',
    existingResolvedKeys: existingKeys,
    pinnedAssetIds: ['a1'],
    maxRetainedResolvedKeys: 5,
  });
  assert.deepEqual(overLimit.evictableResolvedKeys, [
    'a0:preview',
    'a2:preview',
    'a3:thumb',
    'a4:preview',
  ]);

  // Surplus exceeds evictable items when everything else is protected/pinned
  const mostlyProtected = planSlidingWindowPrefetch({
    assetIds: ids,
    currentIndex: 50,
    direction: 'forward',
    profile: 'lan',
    existingResolvedKeys: ['a0:preview', 'a50:preview', 'a51:thumb', 'a1:preview'],
    pinnedAssetIds: ['a1'],
    maxRetainedResolvedKeys: 0,
  });
  assert.deepEqual(mostlyProtected.evictableResolvedKeys, ['a0:preview']);
});

test('evictableResolvedKeys defaults maxRetainedResolvedKeys to 72', () => {
  const ids = makeIds(100);
  const existingKeys = Array.from({ length: 75 }, (_, i) => `a${i}:preview`);
  const plan = planSlidingWindowPrefetch({
    assetIds: ids,
    currentIndex: 60,
    direction: 'forward',
    profile: 'lan',
    existingResolvedKeys: existingKeys,
  });
  // Surplus is 75 - 72 = 3 oldest unprotected keys (a0, a1, a2)
  assert.deepEqual(plan.evictableResolvedKeys, [
    'a0:preview',
    'a1:preview',
    'a2:preview',
  ]);
});

test('shouldLoadNextPage respects hasMoreAssets, loadingMore, and default threshold 12', () => {
  const ids = makeIds(30);

  assert.equal(
    planSlidingWindowPrefetch({
      assetIds: ids,
      currentIndex: 16, // remaining 13 > 12
      direction: 'forward',
      profile: 'lan',
      hasMoreAssets: true,
      loadingMore: false,
    }).shouldLoadNextPage,
    false,
  );

  assert.equal(
    planSlidingWindowPrefetch({
      assetIds: ids,
      currentIndex: 17, // remaining 12 <= 12
      direction: 'forward',
      profile: 'lan',
      hasMoreAssets: true,
      loadingMore: false,
    }).shouldLoadNextPage,
    true,
  );

  assert.equal(
    planSlidingWindowPrefetch({
      assetIds: ids,
      currentIndex: 25,
      direction: 'forward',
      profile: 'lan',
      hasMoreAssets: true,
      loadingMore: true,
    }).shouldLoadNextPage,
    false,
  );

  assert.equal(
    planSlidingWindowPrefetch({
      assetIds: ids,
      currentIndex: 25,
      direction: 'forward',
      profile: 'lan',
      hasMoreAssets: false,
      loadingMore: false,
    }).shouldLoadNextPage,
    false,
  );

  assert.equal(
    planSlidingWindowPrefetch({
      assetIds: ids,
      currentIndex: 25, // remaining 4 <= 5
      direction: 'forward',
      profile: 'lan',
      hasMoreAssets: true,
      loadingMore: false,
      paginationThreshold: 5,
    }).shouldLoadNextPage,
    true,
  );
});

test('rapid direction reversal updates plan smoothly and preserves priority invariants', () => {
  const ids = makeIds(50);
  let dir = inferStepDirection(10, 11);
  assert.equal(dir, 'forward');
  dir = inferStepDirection(11, 12, dir);
  assert.equal(dir, 'forward');
  dir = inferStepDirection(12, 11, dir);
  assert.equal(dir, 'backward');

  const plan = planSlidingWindowPrefetch({
    assetIds: ids,
    currentIndex: 11,
    direction: dir,
    profile: 'relay',
  });
  assert.equal(plan.tasks[0].assetId, 'a11');
  assert.equal(plan.tasks[1].assetId, 'a10');
  assert.equal(plan.tasks[2].assetId, 'a12');
  for (let i = 1; i < plan.tasks.length; i += 1) {
    assert.ok(plan.tasks[i - 1].priority <= plan.tasks[i].priority);
  }
});
