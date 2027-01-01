/**
 * NAS 同步与 DSM 星级过滤能力探测纯函数模型（零 RN / Expo 依赖，供 App 与 node --test 共用）。
 * 隐私边界：报告仅包含 API 名称、版本号、计数、耗时、布尔标记、错误码与脱敏标签，
 *           严禁写入 _sid、password、passphrase、OTP、真实 host/IP、QuickConnect ID 或原始文件名。
 */

export type ProbeStepId =
  | 'P1_api_info'
  | 'P2_personal_rated_filter'
  | 'P3_personal_unrated_filter'
  | 'P4_personal_folder_filter'
  | 'P5_shared_space_filter'
  | 'P6_album_filter_compat'
  | 'P7_search_filter_schema'
  | 'P8_sync_shards_audit'
  | 'P9_album_paging_benchmark'
  | 'P10_condition_albums'
  | 'P11_exact_star_breakdown';

export type ProbeStatus =
  | 'pending'
  | 'running'
  | 'pass'
  | 'warn'
  | 'fail'
  | 'unsupported'
  | 'skipped';

export interface ProbeStepResult {
  id: ProbeStepId;
  title: string;
  status: ProbeStatus;
  summary: string;
  durationMs: number;
  details: Record<string, unknown>;
  errorCode?: number | string;
  errorDetail?: string;
}

export interface NasSyncProbeReport {
  schemaVersion: 1;
  generatedAtIso: string;
  generatedAtTs: number;
  platform: string;
  deviceModel: string;
  nasConfigured: boolean;
  hasFotoSession: boolean;
  connectionMode: string;
  resolvedRoute: string;
  options: {
    includeSharedSpace: boolean;
    includeAlbumLimit500: boolean;
  };
  steps: ProbeStepResult[];
  summaryCounts: {
    pass: number;
    warn: number;
    fail: number;
    unsupported: number;
    skipped: number;
  };
}

export interface UnratedCrossCheckResult {
  totalCount: number;
  ratedCount: number;
  unratedCount: number;
  expectedUnratedCount: number;
  delta: number;
  exactMatch: boolean;
  allReturnedItemsZero: boolean;
}

export function evaluateUnratedCrossCheck(params: {
  totalCount: number;
  ratedCount: number;
  unratedCount: number;
  returnedRatings: readonly number[];
}): UnratedCrossCheckResult {
  const totalCount = Math.max(0, Math.floor(params.totalCount));
  const ratedCount = Math.max(0, Math.floor(params.ratedCount));
  const unratedCount = Math.max(0, Math.floor(params.unratedCount));
  const expectedUnratedCount = Math.max(0, totalCount - ratedCount);
  const delta = unratedCount - expectedUnratedCount;
  const allReturnedItemsZero = params.returnedRatings.every((r) => (r ?? 0) === 0);
  return {
    totalCount,
    ratedCount,
    unratedCount,
    expectedUnratedCount,
    delta,
    exactMatch: delta === 0 && allReturnedItemsZero,
    allReturnedItemsZero,
  };
}

export type AlbumFilterVerdict =
  | 'error_rejected'
  | 'silently_ignored_global'
  | 'scoped_or_supported'
  | 'inconclusive';

export interface AlbumFilterCompatResult {
  verdict: AlbumFilterVerdict;
  albumItemCount: number;
  globalRatedCount: number | null;
  albumProbeCount: number | null;
  sampleItemCount: number;
  errorCode?: number;
  reason: string;
}

/**
 * 严格区分 DSM 对 list_with_filter / count_with_filter 传入 album_id 时的真实行为：
 * - 报错拒绝（如 120）
 * - 静默忽略并退化成全库统计（最易误判的假阳性）
 * - 数量落在相册范围内且与全库不同（可能真的支持，需人工二次核对 ID 归属）
 */
export function evaluateAlbumFilterCompatibility(params: {
  albumItemCount: number;
  globalRatedCount: number | null;
  success: boolean;
  albumProbeCount: number | null;
  sampleItemCount: number;
  errorCode?: number;
}): AlbumFilterCompatResult {
  const albumItemCount = Math.max(0, Math.floor(params.albumItemCount));
  const sampleItemCount = Math.max(0, Math.floor(params.sampleItemCount));

  if (!params.success) {
    return {
      verdict: 'error_rejected',
      albumItemCount,
      globalRatedCount: params.globalRatedCount,
      albumProbeCount: params.albumProbeCount,
      sampleItemCount,
      errorCode: params.errorCode,
      reason: `服务端显式拒绝 album_id 参数（errorCode=${params.errorCode ?? 'unknown'}）`,
    };
  }

  const count = params.albumProbeCount;
  if (count === null || !Number.isFinite(count)) {
    return {
      verdict: 'inconclusive',
      albumItemCount,
      globalRatedCount: params.globalRatedCount,
      albumProbeCount: null,
      sampleItemCount,
      reason: '接口返回 success，但未取得 count_with_filter 数值，无法判定是否忽略了 album_id',
    };
  }

  if (count > albumItemCount) {
    return {
      verdict: 'silently_ignored_global',
      albumItemCount,
      globalRatedCount: params.globalRatedCount,
      albumProbeCount: count,
      sampleItemCount,
      reason: `返回 count=${count} 大于相册总项数 ${albumItemCount}，确认 album_id 被服务端静默忽略`,
    };
  }

  if (
    params.globalRatedCount !== null &&
    params.globalRatedCount > 0 &&
    count === params.globalRatedCount &&
    count >= albumItemCount
  ) {
    return {
      verdict: 'silently_ignored_global',
      albumItemCount,
      globalRatedCount: params.globalRatedCount,
      albumProbeCount: count,
      sampleItemCount,
      reason: `返回 count=${count} 与全库已标星总数完全相等，疑似忽略了 album_id`,
    };
  }

  if (
    params.globalRatedCount !== null &&
    params.globalRatedCount > count &&
    count <= albumItemCount
  ) {
    return {
      verdict: 'scoped_or_supported',
      albumItemCount,
      globalRatedCount: params.globalRatedCount,
      albumProbeCount: count,
      sampleItemCount,
      reason: `返回 count=${count} <= 相册总数 ${albumItemCount} 且小于全库已标星数 ${params.globalRatedCount}，可能支持按相册过滤`,
    };
  }

  return {
    verdict: 'inconclusive',
    albumItemCount,
    globalRatedCount: params.globalRatedCount,
    albumProbeCount: count,
    sampleItemCount,
    reason: `返回 count=${count}，全库已标星=${params.globalRatedCount ?? '未知'}，样本数不足以唯一区分`,
  };
}

export function summarizeRatingDistribution(ratings: readonly (number | undefined)[]): {
  total: number;
  byStar: Record<'0' | '1' | '2' | '3' | '4' | '5' | 'other', number>;
  mismatchAgainst: (allowed: readonly number[]) => number;
} {
  const byStar: Record<'0' | '1' | '2' | '3' | '4' | '5' | 'other', number> = {
    '0': 0,
    '1': 0,
    '2': 0,
    '3': 0,
    '4': 0,
    '5': 0,
    other: 0,
  };
  for (const raw of ratings) {
    const r = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : 0;
    if (r === 0 || r === 1 || r === 2 || r === 3 || r === 4 || r === 5) {
      byStar[String(r) as '0' | '1' | '2' | '3' | '4' | '5'] += 1;
    } else {
      byStar.other += 1;
    }
  }
  return {
    total: ratings.length,
    byStar,
    mismatchAgainst: (allowed) => {
      const set = new Set(allowed);
      let mismatch = 0;
      for (const raw of ratings) {
        const r = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : 0;
        if (!set.has(r)) mismatch += 1;
      }
      return mismatch;
    },
  };
}

export function countProbeStatuses(steps: readonly ProbeStepResult[]): NasSyncProbeReport['summaryCounts'] {
  const counts: NasSyncProbeReport['summaryCounts'] = {
    pass: 0,
    warn: 0,
    fail: 0,
    unsupported: 0,
    skipped: 0,
  };
  for (const step of steps) {
    if (step.status === 'pass') counts.pass += 1;
    else if (step.status === 'warn') counts.warn += 1;
    else if (step.status === 'fail') counts.fail += 1;
    else if (step.status === 'unsupported') counts.unsupported += 1;
    else if (step.status === 'skipped') counts.skipped += 1;
  }
  return counts;
}

const STATUS_BADGE: Record<ProbeStatus, string> = {
  pending: '⏳ 待运行',
  running: '🔄 运行中',
  pass: '✅ 通过',
  warn: '⚠️ 需注意',
  fail: '❌ 失败',
  unsupported: '⏭️ 不支持',
  skipped: '— 已跳过',
};

export const PROBE_STEP_CATALOG: readonly {
  id: ProbeStepId;
  code: string;
  title: string;
  description: string;
}[] = [
  {
    id: 'P1_api_info',
    code: 'P1',
    title: 'API 版本能力协商',
    description: '查询 SYNO.Foto* 与 FileStation 的 min/maxVersion（纯只读）',
  },
  {
    id: 'P2_personal_rated_filter',
    code: 'P2',
    title: '个人空间已标星过滤',
    description: '实测 list_with_filter / count_with_filter 的 rating=[1]、[1..5]、[3..5]',
  },
  {
    id: 'P3_personal_unrated_filter',
    code: 'P3',
    title: '个人空间 0★ 未标星交叉校验',
    description: '实测 rating=[0] 并与 total - rated(1..5) 做数学对账',
  },
  {
    id: 'P4_personal_folder_filter',
    code: 'P4',
    title: '个人子目录 folder=[id] + rating',
    description: '校验子目录下 folder 数组参数与星级过滤一致性',
  },
  {
    id: 'P5_shared_space_filter',
    code: 'P5',
    title: '共享空间 FotoTeam 星级过滤',
    description: '探测共享空间权限及 list_with_filter / count_with_filter 行为',
  },
  {
    id: 'P6_album_filter_compat',
    code: 'P6',
    title: '相册 album_id 过滤兼容性',
    description: '验证服务端是拒绝 album_id、静默忽略为全库，还是真正支持',
  },
  {
    id: 'P7_search_filter_schema',
    code: 'P7',
    title: 'Search.Filter 过滤器枚举',
    description: '检查 DSM 声明的过滤维度是否含 rating / favorite 及值域',
  },
  {
    id: 'P8_sync_shards_audit',
    code: 'P8',
    title: '跨设备同步分片现场审计',
    description: '只读核对本地 lastSession 与 NAS 同步目录各设备分片时间戳',
  },
  {
    id: 'P9_album_paging_benchmark',
    code: 'P9',
    title: '相册分页 limit 耗时基准',
    description: '测试 Browse.Item.list 在 limit=80/200/500 下的返回与耗时',
  },
  {
    id: 'P10_condition_albums',
    code: 'P10',
    title: '条件相册只读探测',
    description: '检查 ConditionAlbum.list/get（不传非法 additional）数量与字段结构',
  },
  {
    id: 'P11_exact_star_breakdown',
    code: 'P11',
    title: '全库 0★–5★ 精确分布核对',
    description: '逐星级统计 count_with_filter 并抽样校验 2★ 真实存在性',
  },
];

export function sanitizeShortDeviceTag(raw: string): string {
  const clean = raw.trim().replace(/\s+/g, ' ').slice(0, 24);
  if (!clean) return 'unknown';
  return clean.length > 8 ? `${clean.slice(0, 4)}…${clean.slice(-3)}` : clean;
}

export function formatProbeReportMarkdown(report: NasSyncProbeReport): string {
  const lines: string[] = [
    '# NAS 同步与星级过滤只读探测报告',
    '',
    `- 生成时间：\`${report.generatedAtIso}\``,
    `- 平台 / 机型：\`${report.platform}\` / \`${report.deviceModel}\``,
    `- 连接模式 / 路由：\`${report.connectionMode}\` / \`${report.resolvedRoute}\``,
    `- NAS 配置 / Foto 会话：\`${report.nasConfigured}\` / \`${report.hasFotoSession}\``,
    `- 汇总：通过 ${report.summaryCounts.pass} · 需注意 ${report.summaryCounts.warn} · 失败 ${report.summaryCounts.fail} · 不支持 ${report.summaryCounts.unsupported} · 跳过 ${report.summaryCounts.skipped}`,
    '',
    '## 各项结果',
    '',
  ];

  for (const step of report.steps) {
    lines.push(`### ${STATUS_BADGE[step.status]} · ${step.title} (\`${step.id}\`, ${step.durationMs}ms)`);
    lines.push(`- 摘要：${step.summary}`);
    if (step.errorCode !== undefined) {
      lines.push(`- 错误码：\`${step.errorCode}\`${step.errorDetail ? ` (${step.errorDetail})` : ''}`);
    }
    if (Object.keys(step.details).length > 0) {
      lines.push('```json');
      lines.push(JSON.stringify(step.details, null, 2));
      lines.push('```');
    }
    lines.push('');
  }

  return lines.join('\n');
}
