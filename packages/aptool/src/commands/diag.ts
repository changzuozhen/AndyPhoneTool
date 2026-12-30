import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { cancel, isCancel, select, text } from '@clack/prompts';

import {
  computeDiagDiff,
  type DiagStateSnapshot,
  filterDiagLogs,
  formatDiagEntryLine,
} from '../lib/diag/parser.js';
import {
  type DiagPlatform,
  pullAppLogsFromDevice,
  resolveDiagDeviceTarget,
  sendDiagCommandViaL1,
  startLiveDiagBridge,
} from '../lib/diag/transport.js';
import { findProjectRoot } from '../lib/project.js';

export interface DiagCommonOptions {
  platform?: DiagPlatform;
  device?: string;
  bundleId?: string;
  json?: boolean;
}

function makeTimestampSlug(date = new Date()): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${yyyy}${mm}${dd}-${hh}${mi}${ss}`;
}

function persistPullSnapshots(root: string, archiveDir: string): {
  latestDir: string;
  prevDir: string;
  prevSnapshot: DiagStateSnapshot | null;
} {
  const diagRoot = join(root, '.aptool', 'diag');
  const latestDir = join(diagRoot, 'latest');
  const prevDir = join(diagRoot, 'prev-pull');
  let prevSnapshot: DiagStateSnapshot | null = null;

  if (existsSync(latestDir)) {
    const latestSnapPath = join(latestDir, 'state-snapshot.json');
    if (existsSync(latestSnapPath)) {
      try {
        prevSnapshot = JSON.parse(readFileSync(latestSnapPath, 'utf8')) as DiagStateSnapshot;
      } catch {
        prevSnapshot = null;
      }
    }
    rmSync(prevDir, { recursive: true, force: true });
    cpSync(latestDir, prevDir, { recursive: true });
  }

  rmSync(latestDir, { recursive: true, force: true });
  cpSync(archiveDir, latestDir, { recursive: true });

  return { latestDir, prevDir, prevSnapshot };
}

export async function diagPull(opts: DiagCommonOptions = {}): Promise<void> {
  const root = findProjectRoot();
  const target = resolveDiagDeviceTarget(opts);
  const archiveDir = join(root, '.aptool', 'diag', makeTimestampSlug());
  mkdirSync(archiveDir, { recursive: true });

  const pulled = pullAppLogsFromDevice({ target, destDir: archiveDir });
  const { latestDir } = persistPullSnapshots(root, archiveDir);

  let errorCount = 0;
  let warnCount = 0;
  for (const entry of pulled.entries) {
    if (entry.level === 'error') errorCount += 1;
    else if (entry.level === 'warn') warnCount += 1;
  }

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          target: pulled.target,
          resolvedAppId: pulled.resolvedAppId,
          archiveDir,
          latestDir,
          files: pulled.files,
          stats: { total: pulled.entries.length, errorCount, warnCount },
          snapshot: pulled.snapshot,
          recentEntries: pulled.entries.slice(-30),
        },
        null,
        2
      )
    );
    return;
  }

  console.log(`\n📥 已零点击拉取设备诊断包 [${target.deviceName} · ${pulled.resolvedAppId}]`);
  console.log(`   归档目录: ${archiveDir}`);
  console.log(`   最新镜像: ${latestDir}`);
  console.log(`   日志统计: 共 ${pulled.entries.length} 条（错误 ${errorCount} / 告警 ${warnCount}）`);
  if (pulled.snapshot) {
    console.log(`   快照时间: ${pulled.snapshot.capturedAt}`);
  }
  const latestErrors = pulled.entries.filter((e) => e.level === 'error').slice(-5);
  if (latestErrors.length > 0) {
    console.log('\n   最近异常:');
    for (const err of latestErrors) {
      console.log(`     ${formatDiagEntryLine(err)}`);
    }
  }
  console.log('');
}

export async function diagSnapshot(
  opts: DiagCommonOptions & { strict?: boolean } = {}
): Promise<void> {
  const target = resolveDiagDeviceTarget(opts);
  const rpc = await sendDiagCommandViaL1({
    target,
    action: 'diag.snapshot',
    timeoutMs: 6_500,
  });

  if (rpc.ok && rpc.snapshot) {
    if (opts.json) {
      console.log(JSON.stringify(rpc.snapshot, null, 2));
      return;
    }
    console.log(`\n📸 实时状态快照 [${target.deviceName} · ${rpc.resolvedAppId}]`);
    console.log(JSON.stringify(rpc.snapshot, null, 2));
    return;
  }

  if (opts.strict) {
    throw new Error(rpc.wakeError || rpc.cmdResult?.error || '实时快照采集失败');
  }

  const pulled = pullAppLogsFromDevice({ target });
  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          fallbackToCachedSnapshot: true,
          wakeError: rpc.wakeError ?? null,
          snapshot: pulled.snapshot,
        },
        null,
        2
      )
    );
    return;
  }

  console.log(`\n📸 已回退读取设备端缓存快照 [${target.deviceName} · ${pulled.resolvedAppId}]`);
  if (rpc.wakeError) {
    console.log(`   提示: ${rpc.wakeError}`);
  }
  console.log(JSON.stringify(pulled.snapshot ?? { notice: '设备暂无 state-snapshot.json' }, null, 2));
}

export async function diagMark(label: string, opts: DiagCommonOptions = {}): Promise<void> {
  const cleanLabel = label.trim() || `mark-${Date.now()}`;
  const target = resolveDiagDeviceTarget(opts);
  const rpc = await sendDiagCommandViaL1({
    target,
    action: 'logs.mark',
    args: { label: cleanLabel },
    timeoutMs: 7_500,
  });

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          ok: rpc.ok,
          label: cleanLabel,
          target,
          resolvedAppId: rpc.resolvedAppId,
          timedOut: rpc.timedOut,
          wakeError: rpc.wakeError ?? null,
          cmdResult: rpc.cmdResult,
        },
        null,
        2
      )
    );
    if (!rpc.ok) process.exitCode = 1;
    return;
  }

  if (rpc.ok) {
    console.log(`\n🚩 已在设备端打点 "${cleanLabel}" [${target.deviceName}]`);
    if (rpc.cmdResult?.result) {
      console.log(`   结果: ${JSON.stringify(rpc.cmdResult.result)}`);
    }
  } else {
    console.error(`\n❌ 设备打点失败: ${rpc.wakeError || rpc.cmdResult?.error || '未知错误'}`);
    process.exitCode = 1;
  }
}

export async function diagDiff(
  opts: DiagCommonOptions & { sinceMark?: string; sinceTs?: string } = {}
): Promise<void> {
  const root = findProjectRoot();
  const target = resolveDiagDeviceTarget(opts);
  const archiveDir = join(root, '.aptool', 'diag', makeTimestampSlug());
  mkdirSync(archiveDir, { recursive: true });

  const pulled = pullAppLogsFromDevice({ target, destDir: archiveDir });
  const { prevSnapshot } = persistPullSnapshots(root, archiveDir);

  const sinceTsNum = opts.sinceTs ? Number(opts.sinceTs) : undefined;
  const diff = computeDiagDiff({
    entries: pulled.entries,
    sinceMark: opts.sinceMark,
    sinceTs: Number.isFinite(sinceTsNum) ? sinceTsNum : undefined,
    baselineSnapshot: prevSnapshot as unknown as Record<string, unknown> | null,
    currentSnapshot: pulled.snapshot as unknown as Record<string, unknown> | null,
  });

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          target: pulled.target,
          resolvedAppId: pulled.resolvedAppId,
          ...diff,
        },
        null,
        2
      )
    );
    return;
  }

  console.log(`\n🔎 诊断差异分析 [${target.deviceName} · ${pulled.resolvedAppId}]`);
  console.log(
    `   锚点: ${diff.anchorFound ? `${diff.anchorLabel ?? diff.anchorTs} (seq=${diff.anchorSeq ?? '-'})` : '未找到指定 mark，展示全量事件'}`
  );
  console.log(`   新增日志: ${diff.addedCount} 条`);
  console.log(`   按通道分布: ${JSON.stringify(diff.countsByChannel)}`);
  console.log(`   按级别分布: ${JSON.stringify(diff.countsByLevel)}`);
  console.log(
    `   快照变化字段: ${diff.changedSnapshotKeys.length > 0 ? diff.changedSnapshotKeys.join(', ') : '无变化'}`
  );
  if (diff.errors.length > 0) {
    console.log(`\n   异常事件 (${diff.errors.length}):`);
    for (const err of diff.errors.slice(-10)) {
      console.log(`     ${formatDiagEntryLine(err)}`);
    }
  }
  console.log('');
}

export async function diagActions(opts: DiagCommonOptions = {}): Promise<void> {
  const target = resolveDiagDeviceTarget(opts);
  const pulled = pullAppLogsFromDevice({ target });
  const actions = pulled.snapshot?.registeredActions ?? [];

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          target: pulled.target,
          resolvedAppId: pulled.resolvedAppId,
          capturedAt: pulled.snapshot?.capturedAt ?? null,
          actions,
        },
        null,
        2
      )
    );
    return;
  }

  console.log(`\n⚡ 已注册可远程调用动作 [${target.deviceName} · ${pulled.resolvedAppId}]`);
  if (actions.length === 0) {
    console.log('   设备快照中暂无已注册动作列表（请先运行 aptool diag snapshot）。\n');
    return;
  }
  for (const act of actions) {
    const tag = act.dangerous ? '[高危]' : `[${act.group}]`;
    console.log(`  ${act.name.padEnd(26)} ${tag.padEnd(10)} ${act.label}${act.description ? ` — ${act.description}` : ''}`);
  }
  console.log('');
}

export async function diagExec(
  action: string,
  opts: DiagCommonOptions & { args?: string; timeout?: string } = {}
): Promise<void> {
  const target = resolveDiagDeviceTarget(opts);
  let parsedArgs: Record<string, unknown> | undefined;
  if (opts.args) {
    const raw = JSON.parse(opts.args) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('--args 必须是 JSON 对象字符串，如 \'{"path":"/tools/photo-cull"}\'');
    }
    parsedArgs = raw as Record<string, unknown>;
  }

  const timeoutMs = opts.timeout ? Number(opts.timeout) : 8_000;
  const rpc = await sendDiagCommandViaL1({
    target,
    action,
    args: parsedArgs,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 8_000,
  });

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          ok: rpc.ok,
          action,
          timedOut: rpc.timedOut,
          wakeError: rpc.wakeError ?? null,
          cmdResult: rpc.cmdResult,
        },
        null,
        2
      )
    );
    if (!rpc.ok) process.exitCode = 1;
    return;
  }

  if (rpc.ok) {
    console.log(`\n✅ 远程动作执行成功: ${action}`);
    console.log(JSON.stringify(rpc.cmdResult, null, 2));
  } else {
    console.error(`\n❌ 远程动作执行失败 (${action}): ${rpc.wakeError || rpc.cmdResult?.error || '未知错误'}`);
    process.exitCode = 1;
  }
}

export async function diagTail(
  opts: DiagCommonOptions & { live?: boolean; channel?: string; level?: string; port?: string } = {}
): Promise<void> {
  const target = resolveDiagDeviceTarget(opts);
  const filter = {
    channel: opts.channel,
    level: opts.level,
  };

  if (!opts.live) {
    if (!opts.json) {
      console.log(`📡 正在使用 L1 物理轮询实时追踪日志 [${target.deviceName}] (Ctrl+C 退出)...`);
    }
    let lastSeq = -1;
    let lastTs = 0;
    let stopped = false;

    const handleSigInt = () => {
      stopped = true;
    };
    process.once('SIGINT', handleSigInt);

    while (!stopped) {
      try {
        const pulled = pullAppLogsFromDevice({ target });
        const fresh = filterDiagLogs(
          pulled.entries.filter((e) => e.ts > lastTs || (e.ts === lastTs && e.seq > lastSeq)),
          filter
        );
        for (const item of fresh) {
          console.log(opts.json ? JSON.stringify(item) : formatDiagEntryLine(item));
          lastTs = item.ts;
          lastSeq = item.seq;
        }
      } catch (err) {
        if (!opts.json) {
          console.error(`⚠️ 轮询失败: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (!stopped) {
        await new Promise((r) => setTimeout(r, 2_000));
      }
    }
    return;
  }

  const parsedPort = opts.port ? Number(opts.port) : undefined;
  const bridge = await startLiveDiagBridge({
    target,
    port: parsedPort && Number.isFinite(parsedPort) ? parsedPort : undefined,
    onStatus: (msg) => {
      if (!opts.json) {
        console.log(`🔗 ${msg}`);
      }
    },
    onLogEntries: (entries) => {
      for (const item of filterDiagLogs(entries, filter)) {
        console.log(opts.json ? JSON.stringify(item) : formatDiagEntryLine(item));
      }
    },
  });

  if (!opts.json) {
    console.log(`📡 当前传输通道: ${bridge.mode}${bridge.serverUrl ? ` (${bridge.serverUrl})` : ''}，按 Ctrl+C 停止`);
  }

  await new Promise<void>((resolve) => {
    process.once('SIGINT', () => {
      void bridge.close().finally(resolve);
    });
  });
}

export async function promptDiagMenu(): Promise<void> {
  const action = await select({
    message: '真机诊断桥接（无需手动点击手机导出）',
    options: [
      { value: 'pull', label: '拉取完整日志与状态包 (diag pull)', hint: 'aptool diag pull' },
      { value: 'snapshot', label: '查看当前设备状态快照 (diag snapshot)', hint: 'aptool diag snapshot' },
      { value: 'mark', label: '写入打点标记 (diag mark)', hint: 'aptool diag mark <label>' },
      { value: 'diff', label: '分析最近日志差异 (diag diff)', hint: 'aptool diag diff' },
      { value: 'exec', label: '触发远程调试动作 (diag exec)', hint: 'aptool diag exec <action>' },
      { value: 'tail', label: '实时日志流 (diag tail --live)', hint: 'aptool diag tail --live' },
      { value: 'back', label: '‹ 返回' },
    ],
  });

  if (isCancel(action) || action === 'back') return;

  switch (action) {
    case 'pull':
      await diagPull();
      break;
    case 'snapshot':
      await diagSnapshot();
      break;
    case 'mark': {
      const label = await text({
        message: '请输入打点标签名:',
        initialValue: 'manual-mark',
      });
      if (isCancel(label)) {
        cancel('已取消');
        return;
      }
      await diagMark(label);
      break;
    }
    case 'diff': {
      const sinceMark = await text({
        message: '请输入基准 mark 标签（留空则对比上次拉取）:',
        initialValue: '',
      });
      if (isCancel(sinceMark)) {
        cancel('已取消');
        return;
      }
      await diagDiff({ sinceMark: sinceMark.trim() || undefined });
      break;
    }
    case 'exec': {
      const cmd = await text({
        message: '请输入调试动作名（如 fault.inject_119 / nav.goto）:',
        initialValue: 'diag.snapshot',
      });
      if (isCancel(cmd)) {
        cancel('已取消');
        return;
      }
      await diagExec(cmd);
      break;
    }
    case 'tail':
      await diagTail({ live: true });
      break;
  }
}
