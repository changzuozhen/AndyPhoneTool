import { cancel, confirm, isCancel, select, text } from '@clack/prompts';

import {
  acquireSlot,
  detectScopeOverlaps,
  getCollabStatus,
  landSlot,
  type OverlapMatch,
  releaseSlot,
  shipRelease,
  updateSlotLease,
} from '../lib/collab/index.js';

export type SlotStatusCommandOptions = {
  maxSlots?: number;
  json?: boolean;
};

export type SlotAcquireCommandOptions = {
  branch: string;
  intent?: string;
  scope?: string;
  slot?: string;
  maxSlots?: number;
  reopen?: boolean;
  bootstrap?: boolean;
  strictOverlap?: boolean;
  offline?: boolean;
  json?: boolean;
};

export type SlotUpdateCommandOptions = {
  slot?: string;
  intent?: string;
  scope?: string;
  json?: boolean;
};

export type SlotReleaseCommandOptions = {
  slot?: string;
  deleteBranch?: boolean;
  offline?: boolean;
  json?: boolean;
};

export type SlotLandCommandOptions = {
  slot?: string;
  ship?: boolean;
  docsOnly?: boolean;
  remote?: string;
  githubUser?: string;
  skipVerify?: boolean;
  skipPrivacyCheck?: boolean;
  waitTimeoutMs?: number;
  iconNote?: string;
  json?: boolean;
};

export type SlotShipCommandOptions = {
  minCommit?: string;
  yes?: boolean;
  iconNote?: string;
  dryRun?: boolean;
  waitTimeoutMs?: number;
  json?: boolean;
};

function printOverlaps(overlaps: OverlapMatch[]): void {
  if (overlaps.length === 0) return;
  console.log('\n⚠️  重叠雷达提醒：');
  for (const overlap of overlaps) {
    const pairs = overlap.matchedPaths
      .map((p) => `${p.requested} ↔ ${p.existing}`)
      .join(', ');
    console.log(
      `   - ${overlap.owner}${overlap.branch ? ` (${overlap.branch})` : ''}: ${pairs}`,
    );
  }
}

export async function slotStatus(opts: SlotStatusCommandOptions = {}): Promise<void> {
  const status = getCollabStatus({ maxSlots: opts.maxSlots });

  // Compute pairwise overlap map across active slots and dirty anchor
  const overlapsBySlot: Record<string, OverlapMatch[]> = {};
  for (const slot of status.slots) {
    if (slot.state === 'IDLE') continue;
    const scope = slot.lease?.scope?.length ? slot.lease.scope : slot.liveFiles;
    const matches = detectScopeOverlaps({
      targetScope: scope,
      targetSlotId: slot.slotId,
      status,
    });
    if (matches.length > 0) {
      overlapsBySlot[slot.slotId] = matches;
    }
  }

  if (opts.json) {
    console.log(JSON.stringify({ ...status, overlapsBySlot }, null, 2));
    return;
  }

  console.log(`\n🧭 多会话协作槽位池（${status.poolCount}/${status.maxSlots}）`);
  console.log(`   主仓 Anchor: ${status.anchor.worktreePath}`);
  console.log(
    `   Anchor 状态: ${status.anchor.branch ?? 'detached'} · ${status.anchor.dirty ? `dirty (${status.anchor.dirtyFiles.length})` : 'clean'}`,
  );
  if (status.activeLocks.length > 0) {
    console.log(
      `   活跃锁: ${status.activeLocks.map((l) => `${l.name}(pid=${l.owner?.pid ?? '?'}, stale=${l.stale})`).join(', ')}`,
    );
  }

  if (status.slots.length === 0) {
    console.log('\n   暂无已创建的槽位，运行 aptool slot acquire -b <branch> 申请槽位。');
  } else {
    console.log('');
    for (const slot of status.slots) {
      const icon =
        slot.state === 'IDLE' ? '🟢' : slot.state === 'BUSY' ? '🔵' : '🟠';
      const branchLabel = slot.detached ? 'detached' : (slot.branch ?? 'unknown');
      const scopeLabel = slot.lease?.scope?.length
        ? ` scope=[${slot.lease.scope.join(', ')}]`
        : '';
      const intentLabel = slot.lease?.intent ? ` · ${slot.lease.intent}` : '';
      console.log(
        `   ${icon} ${slot.slotId.padEnd(7)} ${slot.state.padEnd(13)} ${branchLabel} (↑${slot.ahead} ↓${slot.behind})${scopeLabel}${intentLabel}`,
      );
      console.log(`      ${slot.worktreePath}`);
      const slotOverlaps = overlapsBySlot[slot.slotId];
      if (slotOverlaps?.length) {
        console.log(
          `      ⚠️ 重叠: ${slotOverlaps.map((o) => o.owner).join(', ')}`,
        );
      }
    }
  }

  if (status.nonStandardDirs.length > 0) {
    console.log('\n   非标准历史目录（计入池上限）：');
    for (const dir of status.nonStandardDirs) {
      console.log(`   - ${dir}`);
    }
  }
}

export async function slotAcquire(opts: SlotAcquireCommandOptions): Promise<void> {
  const result = await acquireSlot({
    branch: opts.branch,
    intent: opts.intent,
    scope: opts.scope,
    slot: opts.slot,
    maxSlots: opts.maxSlots,
    reopen: opts.reopen,
    bootstrap: opts.bootstrap,
    strictOverlap: opts.strictOverlap,
    offline: opts.offline,
  });

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(
    `\n✅ 已分配槽位 ${result.slot.slotId}（${result.created ? '新建' : '复用'}）`,
  );
  console.log(`   目录: ${result.slot.worktreePath}`);
  console.log(`   分支: ${result.slot.branch ?? opts.branch}`);
  console.log(`   Bootstrap: ${result.bootstrapped ? '已完成' : '跳过'}`);
  printOverlaps(result.overlaps);
}

export async function slotUpdate(opts: SlotUpdateCommandOptions = {}): Promise<void> {
  const result = await updateSlotLease({
    slot: opts.slot,
    intent: opts.intent,
    scope: opts.scope,
  });

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(`\n✅ 已更新槽位 ${result.slotId} 租约`);
  console.log(`   意图: ${result.lease.intent || '(无)'}`);
  console.log(
    `   范围: ${result.lease.scope.length ? result.lease.scope.join(', ') : '(未指定)'}`,
  );
  printOverlaps(result.overlaps);
}

export async function slotRelease(opts: SlotReleaseCommandOptions = {}): Promise<void> {
  const result = await releaseSlot({
    slot: opts.slot,
    deleteBranch: opts.deleteBranch,
    offline: opts.offline,
  });

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(`\n✅ 已释放槽位 ${result.slotId} → ${result.state}`);
  console.log(`   目录: ${result.worktreePath}`);
  if (result.previousBranch) {
    console.log(
      `   原分支: ${result.previousBranch}${result.deletedBranch ? '（已删除）' : ''}`,
    );
  }
}

export async function slotLand(opts: SlotLandCommandOptions = {}): Promise<void> {
  const result = await landSlot({
    slot: opts.slot,
    ship: opts.ship,
    docsOnly: opts.docsOnly,
    remote: opts.remote,
    githubUser: opts.githubUser,
    skipVerify: opts.skipVerify,
    skipPrivacyCheck: opts.skipPrivacyCheck,
    waitTimeoutMs: opts.waitTimeoutMs,
    iconNote: opts.iconNote,
  });

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(`\n✅ 槽位 ${result.slotId} (${result.branch}) 已单线合入 ${result.remote}/main`);
  console.log(`   Commit: ${result.landedOid}`);
  console.log(`   Rebase: ${result.rebased ? '是（已重跑校验）' : '否'}`);
  console.log(`   Verify 次数: ${result.verifyRuns}`);
  if (result.shipResult) {
    console.log(`   Ship 状态: ${result.shipResult.status}`);
  }
}

export async function slotShip(opts: SlotShipCommandOptions = {}): Promise<void> {
  const result = await shipRelease({
    minCommit: opts.minCommit,
    yes: opts.yes,
    iconNote: opts.iconNote,
    dryRun: opts.dryRun,
    waitTimeoutMs: opts.waitTimeoutMs,
  });

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(`\n📦 slot ship 结果: ${result.status} (${result.headOid.slice(0, 7)})`);
  if (result.installedIos.length > 0) {
    console.log(`   iOS 已安装 (${result.installedIos.length}): ${result.installedIos.join(', ')}`);
  }
  if (result.installedAndroid.length > 0) {
    console.log(
      `   Android 已安装 (${result.installedAndroid.length}): ${result.installedAndroid.join(', ')}`,
    );
  }
}

export async function promptSlotMenu(): Promise<void> {
  const choice = await select({
    message: '并行协作槽位管理',
    options: [
      { value: 'status', label: '查看槽位状态与重叠雷达', hint: 'aptool slot status' },
      { value: 'acquire', label: '申请并行开发槽位', hint: 'aptool slot acquire' },
      { value: 'land', label: '校验并单线合入主线', hint: 'aptool slot land' },
      { value: 'ship', label: '从主线构建安装真机 Release 包', hint: 'aptool slot ship' },
      { value: 'back', label: '‹ 返回' },
    ],
  });

  if (isCancel(choice) || choice === 'back') return;

  switch (choice) {
    case 'status':
      await slotStatus();
      break;
    case 'acquire': {
      const branch = await text({
        message: '新分支名（例如 feat/my-task）',
        validate: (v) => (!v?.trim() ? '分支名不能为空' : undefined),
      });
      if (isCancel(branch)) return;

      const intent = await text({
        message: '会话意图说明（可选）',
        defaultValue: '',
      });
      if (isCancel(intent)) return;

      const scope = await text({
        message: '预期改动路径（逗号分隔，可选）',
        defaultValue: '',
      });
      if (isCancel(scope)) return;

      await slotAcquire({
        branch: String(branch).trim(),
        intent: String(intent).trim() || undefined,
        scope: String(scope).trim() || undefined,
      });
      break;
    }
    case 'land': {
      const slot = await text({
        message: '槽位 ID（留空则使用当前槽位）',
        defaultValue: '',
      });
      if (isCancel(slot)) return;

      const withShip = await confirm({
        message: '合入后立即在主仓构建安装 Release 真机包（--ship）？',
        initialValue: false,
      });
      if (isCancel(withShip)) return;

      await slotLand({
        slot: String(slot).trim() || undefined,
        ship: Boolean(withShip),
      });
      break;
    }
    case 'ship': {
      const ok = await confirm({
        message: '确认从主工作区 clean main 构建并安装 Release 包到在线真机？',
      });
      if (isCancel(ok) || !ok) {
        cancel('已取消');
        return;
      }
      await slotShip({ yes: true });
      break;
    }
  }
}
