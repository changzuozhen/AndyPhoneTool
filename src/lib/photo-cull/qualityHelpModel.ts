/**
 * 光筛「智能初筛」全页帮助数据模型（零 React / React Native / Expo 依赖，供 App 与 node --test 共用）。
 */

export type QualityHelpPageId = 'scan' | 'triage' | 'compare' | 'settings';

export type QualityHelpTone = 'danger' | 'keep' | 'warn' | 'ref' | 'current' | 'neutral';

export interface QualityHelpLegendItem {
  badge: string;
  tone: QualityHelpTone;
  title: string;
  description: string;
}

export interface QualityHelpActionItem {
  label: string;
  scope: string;
  description: string;
}

export interface QualityHelpSection {
  id: string;
  title: string;
  bullets: string[];
}

export interface QualityHelpContent {
  page: QualityHelpPageId;
  title: string;
  subtitle: string;
  safetyNotice: string;
  sections: QualityHelpSection[];
  actions?: QualityHelpActionItem[];
  legends?: QualityHelpLegendItem[];
}

export interface GetQualityHelpOptions {
  isNasMode: boolean;
}

function getScanHelp(isNasMode: boolean): QualityHelpContent {
  const rejectPolicy = isNasMode
    ? '初筛结果仅作辅助提示，绝不自动修改星标或直接删除 NAS 原文件；你确认淘汰后也仅同步群晖 Photos 1★ 淘汰星标，随时可撤销。'
    : '初筛结果仅作辅助提示，绝不自动改星标或删图；你确认淘汰后也仅加入本机「待删」池，最终确认清理前随时可撤销。';

  const nasBullets = isNasMode
    ? [
        'NAS 目录采用分批断点续扫：中途切出页面或网络波动后，下次可从断点继续，避免重复下载。',
        '扫描会保留预览图缓存以加速疑点总览与对比复核，建议在「存储中心」将缓存配额设为 >= 4 GB。',
        '处于 relay 中继链路时自动降并发为 1，保护流量与 NAS 连接稳定性。',
      ]
    : [
        '本机相册直接读取缩略图与预览图在端侧分析，无需上传云端或额外消耗网络流量。',
        '结果保存在本机索引中，重复进入同一相册可直接查看上次初筛进度与疑点清单。',
      ];

  return {
    page: 'scan',
    title: '智能初筛说明',
    subtitle: isNasMode ? '群晖 NAS 远程分批初筛' : '本机相册端侧初筛',
    safetyNotice: `所有初筛结果仅作辅助提示，绝不自动改星标或删图。${isNasMode ? 'NAS 模式下淘汰仅同步 1★ 淘汰星标，绝不直接删除 NAS 原文件。' : '本机模式下淘汰仅加入本机「待删」池，随时可撤销。'}`,
    sections: [
      {
        id: 'scan-trigger',
        title: '手动触发与端侧计算',
        bullets: [
          '进入目录不会自动静默扫描，需你手动点击开始，避免误耗电量或远程流量。',
          '全部计算在端侧按 1024px 长边缩放完成：灰度 Laplacian 清晰度、曝光直方图、端侧闭眼检测与 iOS 18+ 系统美学分。',
          rejectPolicy,
        ],
      },
      {
        id: 'scan-engines',
        title: '三档评分引擎',
        bullets: [
          '系统引擎（默认）：零下载开箱即用，依赖端侧几何清晰度、曝光与系统人脸/美学能力。',
          'NIMA 引擎：使用 idealo（Apache-2.0）技术与美学双模型评估主观观感，需在设置中先准备模型。',
          '双引擎对比：同时运行系统与 NIMA，用于观察两套模型一致率与差异项；模型未就绪时自动回退系统引擎不报错。',
        ],
      },
      {
        id: 'scan-cache',
        title: isNasMode ? 'NAS 断点续扫、缓存与流量保护' : '本机扫描与缓存说明',
        bullets: nasBullets,
      },
    ],
  };
}

function getTriageHelp(isNasMode: boolean): QualityHelpContent {
  const rejectLabel = isNasMode ? '1★ 淘汰' : '待删';
  const batchEffect = isNasMode
    ? '仅同步群晖 Photos 1★ 淘汰星标，绝不直接删除 NAS 原文件，操作后支持一键撤销。'
    : '仅加入本机「待删」池（不立即删相册原文件），最终确认清理前随时可一键撤销。';

  return {
    page: 'triage',
    title: '疑点总览说明',
    subtitle: isNasMode ? '批量核验高置信疑点 · 仅标 1★ 淘汰' : '批量核验高置信疑点 · 加入本机待删池',
    safetyNotice: `底部批量按钮仅作用于当前已勾选的 N 张高置信照片，未勾选与已标误报的照片不受影响。${isNasMode ? 'NAS 仅标 1★ 淘汰，绝不直接删除 NAS 原文件。' : '本机仅加入「待删」池，不立即删相册原文件。'}`,
    actions: [
      {
        label: `批量标为「${rejectLabel}」`,
        scope: '仅已勾选的高置信 N 张',
        description: `只处理「高置信」区中当前已勾选的照片；未勾选、需对比区及已标误报的照片均不会改动。${batchEffect}`,
      },
      {
        label: '轻点缩略图（高置信区）',
        scope: '仅切换该 1 张勾选',
        description: '高置信疑点默认勾选，轻点缩略图可快速取消或恢复勾选状态。',
      },
      {
        label: '长按缩略图（高置信区）',
        scope: '进入对比复核台',
        description: '想仔细放大检查某张高置信照片时，长按即可打开对比复核台与参照图逐像素核对。',
      },
      {
        label: '轻点缩略图（需对比区）',
        scope: '进入对比复核台',
        description: '「需对比」区不参与默认批量勾选，点击任意一张都会直接进入对比复核台。',
      },
    ],
    sections: [
      {
        id: 'triage-tabs',
        title: '原因筛选与双引擎一致率',
        bullets: [
          '顶部原因 Tab 可按全部 / 失焦 / 闭眼 / 连拍次选 / 曝光 / 低质量快速聚焦某一类问题。',
          '双引擎对比模式下会按一致率分组展示：双引擎均认为有问题的项优先归入「高置信」，存在分歧的项归入「需对比」。',
        ],
      },
      {
        id: 'triage-zones',
        title: '高置信与需对比两区用法',
        bullets: [
          '高置信区：问题特征较明确，默认勾选，方便你扫一眼后取消误选，再批量处理。',
          '需对比区：可能是艺术虚化、逆光氛围或连拍微差，请点开进入对比复核台人工确认。',
          '已在对比复核台标记为「误报」的照片不会再被默认勾选，避免重复误伤。',
        ],
      },
      {
        id: 'triage-undo',
        title: '撤销与安全兜底',
        bullets: [
          batchEffect,
          `每次批量执行后底部会弹出撤销提示，点击即可立即恢复该批照片之前的${isNasMode ? '星标' : '状态'}。`,
        ],
      },
    ],
  };
}

function getCompareHelp(isNasMode: boolean): QualityHelpContent {
  const rejectLabel = isNasMode ? '1★ 淘汰' : '待删';
  const rejectActionDesc = isNasMode
    ? '仅将左侧当前疑点 1 张同步为群晖 Photos 1★ 淘汰星标，绝不直接删除 NAS 原文件，随后自动跳到下一张（可撤销）。'
    : '仅将左侧当前疑点 1 张加入本机「待删」池，不立即删相册原文件，随后自动跳到下一张（可撤销）。';
  const keepLabel = isNasMode ? '3★' : '已留';
  const keepDesc = isNasMode
    ? '仅将左侧当前疑点 1 张标记为保留（同步群晖 Photos 3★ 星标），随后自动跳到下一张（可撤销）。'
    : '仅将左侧当前疑点 1 张标记为保留，随后自动跳到下一张（可撤销）。';
  const burstDesc = isNasMode
    ? '仅在同组连拍中显示：保留组内综合最佳 1 张，同组其余照片全部标为 1★ 淘汰（绝不直接删除 NAS 原文件，可撤销）。'
    : '仅在同组连拍中显示：保留组内综合最佳 1 张，同组其余照片全部加入本机「待删」池（可撤销）。';

  return {
    page: 'compare',
    title: '对比复核台说明',
    subtitle: isNasMode ? '左疑点 / 右参照联动复核 · 仅标 1★ 淘汰' : '左疑点 / 右参照联动复核 · 加入待删池',
    safetyNotice: isNasMode
      ? '单张操作按钮仅影响左侧当前疑点 1 张；仅「留最佳，其余删」会作用于当前整组连拍。所有淘汰仅同步 1★ 淘汰星标，绝不直接删除 NAS 原文件，随时可撤销。'
      : '单张操作按钮仅影响左侧当前疑点 1 张；仅「留最佳，其余删」会作用于当前整组连拍。所有淘汰仅加入本机「待删」池，不立即删相册原文件，随时可撤销。',
    actions: [
      {
        label: rejectLabel,
        scope: '仅左图 1 张',
        description: rejectActionDesc,
      },
      {
        label: '留',
        scope: '仅左图 1 张',
        description: keepDesc,
      },
      {
        label: '留最佳，其余删',
        scope: '整组连拍',
        description: burstDesc,
      },
      {
        label: '参照 X/Y ◀ ▶',
        scope: '仅切换参照',
        description: '仅切换右侧（或手机 B 面）的对比参照图，不会修改任何星标或状态。',
      },
      {
        label: '误报',
        scope: '仅本机左图 1 张',
        description: `仅在本机将左侧当前 1 张记为算法误报，不改 ${isNasMode ? 'NAS 星标' : '原图'}、不移出队列，疑点总览后续不再默认勾选。`,
      },
      {
        label: '下一个疑点',
        scope: '仅浏览切换',
        description: '仅将左侧切换到下一张疑点照片，不做任何修改。',
      },
    ],
    legends: [
      {
        badge: '左·疑',
        tone: 'current',
        title: '当前左侧疑点',
        description: '金色高亮粗框，表示当前左侧（或 A 面）正在复核的照片。',
      },
      {
        badge: '疑',
        tone: 'danger',
        title: '未处理疑点',
        description: '红框，表示尚未处理的算法疑点；轻点胶片条即可切换为左侧疑点。',
      },
      {
        badge: '参',
        tone: 'ref',
        title: '当前参照图',
        description: '绿框，表示当前右侧（或 B 面）参照图；点击普通非疑点照片可设为参照。',
      },
      {
        badge: isNasMode ? '1★' : '待删',
        tone: 'danger',
        title: '已淘汰',
        description: isNasMode
          ? '压暗加红标，表示已同步 1★ 淘汰星标（未删 NAS 原文件），可回看或撤销。'
          : '压暗加红标，表示已加入本机「待删」池，可回看或撤销。',
      },
      {
        badge: keepLabel,
        tone: 'keep',
        title: '已保留',
        description: isNasMode ? '绿标，表示已保留（同步 3★ 星标）。' : '绿标，表示已标记为保留。',
      },
      {
        badge: '误',
        tone: 'warn',
        title: '算法误报',
        description: '琥珀标，表示已在本机标记为误报，疑点总览不再默认勾选。',
      },
    ],
    sections: [
      {
        id: 'compare-layout',
        title: '视图形态与操作手势',
        bullets: [
          'iPad 宽屏（>=700pt）：左右分屏联动缩放和平移，左图为疑点、右图为参照，并自动聚焦人脸或对焦点。',
          '手机单屏：按住画面闪看参照图、松开回到疑点图；也可点击右上角 A/B 按钮锁定切换对比面。',
        ],
      },
      {
        id: 'compare-queue',
        title: '队列数字含义',
        bullets: [
          '标题中的「疑点队列 X / Y · 待复核 N 张」：Y 是本次进入对比的队列总张数。',
          '已处理照片仍保留在队列与胶片条中，方便回看和撤销，不会突然消失；N 是尚未标记淘汰、保留或误报的剩余待复核张数。',
        ],
      },
    ],
  };
}

function getSettingsHelp(isNasMode: boolean): QualityHelpContent {
  return {
    page: 'settings',
    title: '引擎与模型设置说明',
    subtitle: '系统引擎 / NIMA / 双引擎对比',
    safetyNotice: isNasMode
      ? '仓库零内置模型二进制，模型仅按需获取或本地导入。无论选用何种引擎，初筛都只作辅助提示，淘汰仅标 1★ 淘汰星标，绝不直接删除 NAS 原文件。'
      : '仓库零内置模型二进制，模型仅按需获取或本地导入。无论选用何种引擎，初筛都只作辅助提示，淘汰仅加入本机「待删」池，随时可撤销。',
    sections: [
      {
        id: 'settings-engines',
        title: '三档引擎区别',
        bullets: [
          '系统引擎（默认）：零下载开箱即用，使用端侧清晰度、曝光、闭眼与 iOS 18+ 系统美学分。',
          'NIMA：采用 idealo（Apache-2.0）技术与美学双模型，对主观构图、观感与锐度更敏感。',
          '双引擎对比：同时运行系统与 NIMA，用于观察一致率并在疑点总览拆分高置信与需对比。',
        ],
      },
      {
        id: 'settings-models',
        title: '模型下载、校验与本地导入',
        bullets: [
          '仓库不内置任何模型二进制文件；需要时可经公网 HTTPS 按需下载并强制校验 64 位 SHA-256 摘要。',
          '也可从本机导入 .mlmodel（iOS）或 .tflite（Android）模型文件。',
          '若双模型尚未就绪，发起扫描时会自动回退至系统引擎运行，不会报错阻塞审片。',
        ],
      },
      {
        id: 'settings-sync',
        title: '与审片页实时同步',
        bullets: [
          '此处的引擎选择与审片页「智能初筛」抽屉双向实时同步，修改后下次扫描立即生效。',
        ],
      },
    ],
  };
}

export function getQualityHelpContent(
  page: QualityHelpPageId,
  options: GetQualityHelpOptions,
): QualityHelpContent {
  const { isNasMode } = options;
  switch (page) {
    case 'scan':
      return getScanHelp(isNasMode);
    case 'triage':
      return getTriageHelp(isNasMode);
    case 'compare':
      return getCompareHelp(isNasMode);
    case 'settings':
      return getSettingsHelp(isNasMode);
  }
}
