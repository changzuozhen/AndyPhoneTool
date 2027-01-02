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
        id: 'scan-scope',
        title: '4 档扫描作用范围与精确 #起止序号',
        bullets: [
          '支持 4 档显式扫描作用范围：当前滑窗（默认，仅扫当前滑卡窗口）、往后 200 张（从当前浏览位置向后扩展 200 张）、往后 500 张（向后扩展 500 张）、全相册（扫描整个相册或目录，后台分页拉取元数据，不撑爆滑卡台窗口）。',
          '概览横幅会精确回显当前作用的 #起止序号 与总张数（如「当前滑窗 #2641–#2800（160 / 共 5,422 张）」或「已扫 #2716–#3215（500 / 共 5,422 张）」），明确区分局部窗口与全相册范围。',
          '扫描完成后主按钮优先显示「查看待确认疑点（N）」；若全部疑点已处理，则显示「查看疑点总览（N 已处理）」。',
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
    ? '仅同步群晖 Photos 1★ 淘汰星标，绝不直接删除 NAS 原文件，操作后支持整批一键撤销（含未上云草稿星标回滚）。'
    : '仅加入本机「待删」池（不立即删相册原文件），最终确认清理前随时可整批一键撤销。';

  return {
    page: 'triage',
    title: '疑点总览说明',
    subtitle: isNasMode
      ? '待确认 / 已处理分离 · 统一拍摄时间序 · 仅标 1★ 淘汰'
      : '待确认 / 已处理分离 · 统一拍摄时间序 · 加入本机待删池',
    safetyNotice: `底部批量按钮仅作用于当前已勾选的 N 张高置信「待确认」照片，未勾选、需对比、已排除及已评高星保留照片均自动受保护。${isNasMode ? 'NAS 仅标 1★ 淘汰，绝不直接删除 NAS 原文件。' : '本机仅加入「待删」池，不立即删相册原文件。'}`,
    actions: [
      {
        label: `批量标为「${rejectLabel}」`,
        scope: '仅已勾选的高置信待确认 N 张',
        description: `只处理「高置信」且处于「待确认」状态的已勾选照片；未勾选、需对比、已排除及已评高星保留照片均自动跳过不受影响。${batchEffect}`,
      },
      {
        label: '轻点缩略图主体',
        scope: '进入对比复核台',
        description: '无论高置信还是需对比照片，轻点缩略图主体都会直接进入对比复核台，并沿当前统一拍摄时间序队列向后复核。',
      },
      {
        label: '右上角复选框',
        scope: '仅切换该 1 张批量勾选',
        description: '高置信待确认卡片右上角提供独立复选框热区用于管理批量勾选；切换原因筛选 Tab 或从复核台返回时不会丢失已勾选状态。',
      },
      {
        label: '待确认 / 已处理 / 全部 筛选',
        scope: '分离队列视图',
        description: '默认停留在「待确认」视图聚焦尚未处理的疑点，也可随时切到「已处理」或「全部」回看与撤销；顶部显示精确 #起止序号 作用域与待审计数（为 0 时绿标「0 待审」）。',
      },
    ],
    sections: [
      {
        id: 'triage-timeline',
        title: '待确认 / 已处理分离与统一拍摄时间序',
        bullets: [
          '疑点列表与对比复核台胶片条严格统一按拍摄时间升序排列（左旧右新），不再把高置信与需对比拆成两段拼接导致来回跳转。',
          '状态互斥分为四态：待确认、已淘汰、已排除、已保留；顶部一级筛选可切换「待确认 / 已处理 / 全部」，并同步显示当前扫描范围 #起止序号。',
        ],
      },
      {
        id: 'triage-tabs',
        title: '原因筛选与双引擎一致率',
        bullets: [
          '顶部原因 Tab 可按全部 / 失焦 / 闭眼 / 连拍次选 / 曝光 / 低质量快速聚焦某一类问题。',
          '双引擎对比模式下会展示一致率标记：双引擎均认为有问题的项优先标为高置信，存在分歧的项标为需对比，仍保持统一拍摄时间序。',
        ],
      },
      {
        id: 'triage-protection',
        title: '自动保护高星照片与整批一键撤销',
        bullets: [
          `自动保护已评高星照片：已评 ${isNasMode ? '2★ 及以上' : '保留'}、已淘汰或已排除的照片不会进入高置信默认勾选集合，杜绝批量误伤。`,
          batchEffect,
          `每次批量执行后会生成原子撤销批次，点击顶部撤销按钮即可整批一键恢复操作前的${isNasMode ? '星标（含未上云草稿星标回滚）' : '状态'}。`,
        ],
      },
    ],
  };
}

function getCompareHelp(isNasMode: boolean): QualityHelpContent {
  const rejectLabel = isNasMode ? '左图标 1★ 淘汰' : '左图移入待删';
  const rejectActionDesc = isNasMode
    ? '仅将左侧当前疑点 1 张同步为群晖 Photos 1★ 淘汰星标，绝不直接删除 NAS 原文件；随后自动跳到下一张待确认项（可撤销，并自动清除该张的已排除标记）。'
    : '仅将左侧当前疑点 1 张加入本机「待删」池，不立即删相册原文件；随后自动跳到下一张待确认项（可撤销，并自动清除该张的已排除标记）。';
  const keepBadge = isNasMode ? '3★' : '已留';
  const burstDesc = isNasMode
    ? '仅在同组连拍中显示：保留组内综合最佳 1 张（若已有 ≥3★ 或已保留则保持原星标不降级），同组其余未排除、未淘汰且非 ≥2★ 保留的照片标为 1★ 淘汰（绝不直接删除 NAS 原文件），整组封装为单个原子撤销批次。'
    : '仅在同组连拍中显示：保留组内综合最佳 1 张（已保留则不重复改写），同组其余未排除、未淘汰且非保留的照片加入本机「待删」池，整组封装为单个原子撤销批次。';

  return {
    page: 'compare',
    title: '对比复核台说明',
    subtitle: isNasMode ? '左疑点 / 右参照联动复核 · 仅标 1★ 淘汰' : '左疑点 / 右参照联动复核 · 加入待删池',
    safetyNotice: isNasMode
      ? '单张操作仅影响左侧当前疑点 1 张，右侧参照不受影响；仅「仅留最佳 1 张，其余标 1★」会作用于当前连拍组（且保护高星不降级）。所有淘汰仅同步 1★ 淘汰星标，绝不直接删除 NAS 原文件，随时可撤销。'
      : '单张操作仅影响左侧当前疑点 1 张，右侧参照不受影响；仅「仅留最佳 1 张，其余移入待删」会作用于当前连拍组（且保护已保留照片）。所有淘汰仅加入本机「待删」池，不立即删相册原文件，随时可撤销。',
    actions: [
      {
        label: rejectLabel,
        scope: '仅左图 1 张',
        description: rejectActionDesc,
      },
      {
        label: '没问题（排除疑点）',
        scope: '仅本机左图 1 张',
        description: `无损排除疑点，保持原有星标不变（0★ 仍为 0★，${isNasMode ? '3★/4★/5★ 原样保留，不改 NAS 原文件' : '原状态不变'}）；若此前误标淘汰会同步撤回淘汰标记。已排除照片再次点击「已排除（恢复待审）」可恢复，操作后自动推进且可撤销。`,
      },
      {
        label: isNasMode ? '仅留最佳 1 张，其余标 1★' : '仅留最佳 1 张，其余待删',
        scope: '整组连拍（保护高星）',
        description: burstDesc,
      },
      {
        label: '参照 X/Y ◀ ▶',
        scope: '仅切换参照',
        description: '仅切换右侧（或手机 B 面）的对比参照图，不会修改任何星标或状态；自动参照会过滤已淘汰照片与比当前图更糊的相邻废片。',
      },
      {
        label: '◂ 上一个',
        scope: '仅浏览切换',
        description: '沿统一拍摄时间序切换到上一张疑点照片；到达首张时置灰，不再回卷，不做任何修改。',
      },
      {
        label: '下一个 ▸',
        scope: '仅浏览切换',
        description: '沿统一拍摄时间序切换到下一张疑点照片；到达队尾后不再死循环回卷 1/N——若全部已处理则提示复核完成并返回总览，若前面仍有剩余待确认项则显式提示并跳转至该项。',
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
        badge: keepBadge,
        tone: 'keep',
        title: '已保留',
        description: isNasMode ? '绿标，表示已保留（同步 3★ 或更高星标，高星受保护不降级）。' : '绿标，表示已标记为保留。',
      },
      {
        badge: '已排除',
        tone: 'warn',
        title: '已排除',
        description: '琥珀标，表示已标记「没问题（排除疑点）」，保持原有星标不变，疑点总览不再默认勾选。',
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
        title: '统一时间序、队列计数与队尾提示',
        bullets: [
          '标题中的「疑点队列 X / Y · 待复核 N 张」：Y 是本次进入对比的队列总张数，N 是剩余「待确认」张数；已处理照片仍保留在队列与胶片条中方便回看和撤销。',
          '胶片条与「◂ 上一个 / 下一个 ▸」严格按拍摄时间升序同向排列，避免跨场景跳转。',
          '到达队尾后绝不静默死循环回卷：全部处理完毕会提示复核完成，若前面还有未处理项会显式提示并跳至剩余待确认项。',
        ],
      },
      {
        id: 'compare-reference',
        title: '参照选择与防糊片过滤',
        bullets: [
          '非连拍模式在拍摄时间 ±10 分钟内寻找非连拍邻居，自动剔除已淘汰照片，以及本身也是疑点且主体清晰度 <= 1.1x 当前图的更糊废片。',
          '优先级为「非疑点/已排除的清晰邻居 > 虽有轻度疑点但明显更清晰的邻居（此时会琥珀色提示相邻参照同样偏糊）」。',
          '若相邻照片全部偏糊或已淘汰而被过滤，空态会明确提示「相邻照片同样偏糊，无更清晰参照」。',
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
