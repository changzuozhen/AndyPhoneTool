/**
 * 全局设置中心「脑图式导航」纯数据模型。
 * 约束：零 React Native / expo-* 依赖，仅使用纯 TypeScript 类型与字符串，
 * 供 App 页面与 node --test 直接引用。
 */

export type SettingsDomainId =
  | 'account'
  | 'cull'
  | 'storage'
  | 'monitor'
  | 'appearance'
  | 'diagnostics';

export type SettingsDomainRoute =
  | '/settings/account'
  | '/settings/cull'
  | '/settings/storage'
  | '/settings/monitor'
  | '/settings/appearance'
  | '/settings/diagnostics';

export type SettingsDomainSide = 'left' | 'right';

export interface SettingsDomainNode {
  id: SettingsDomainId;
  title: string;
  shortTitle: string;
  subtitle: string;
  route: SettingsDomainRoute;
  iconName: string;
  accentHex: string;
  side: SettingsDomainSide;
  order: number;
  keywords: readonly string[];
}

export interface SettingsDomainMatch {
  domain: SettingsDomainNode;
  matchedKeywords: string[];
  score: number;
}

export interface SettingsDomainSearchResult {
  query: string;
  isFiltered: boolean;
  matches: SettingsDomainMatch[];
  matchedIds: SettingsDomainId[];
}

/**
 * 6 大核心设置域（左侧 3 个 + 右侧 3 个，组成宽屏星型脑图 / 手机 2×3 辐射网格）。
 */
export const SETTINGS_DOMAIN_NODES: readonly SettingsDomainNode[] = [
  {
    id: 'account',
    title: '账号与安全',
    shortTitle: '账号安全',
    subtitle: '群晖 NAS、2FA 免验、证书指纹与跨设备扫码接续',
    route: '/settings/account',
    iconName: 'shield-checkmark-outline',
    accentHex: '#4DA3FF',
    side: 'left',
    order: 0,
    keywords: [
      '账号',
      '安全',
      '群晖',
      'NAS',
      '登录',
      '退出',
      '注销',
      '2FA',
      '免验',
      '动态码',
      '证书',
      'HTTPS',
      '指纹',
      '扫码',
      '接续',
      '跨设备',
      '分享',
      '同步',
      'Photos',
      'DownloadStation',
      '会话',
    ],
  },
  {
    id: 'cull',
    title: '相册与审片',
    shortTitle: '相册审片',
    subtitle: '滑卡手势、布局预设、智能初筛、时间基准与星标上云',
    route: '/settings/cull',
    iconName: 'images-outline',
    accentHex: '#34D399',
    side: 'left',
    order: 1,
    keywords: [
      '相册',
      '审片',
      '整理',
      '滑卡',
      '手势',
      'Phoom',
      '四向',
      '排序',
      '共享空间',
      '个人空间',
      '布局',
      '预设',
      '沉浸',
      '均衡',
      '专业',
      '淘汰视觉',
      '废片',
      '红框',
      '印章',
      '胶片条',
      '胶片表',
      'EXIF',
      '焦段',
      '光圈',
      '快门',
      'ISO',
      '星标',
      '上云',
      '人脸',
      '闭眼',
      '小地图',
      '撤回',
      '操作坞',
      '引导',
      'HUD',
      'NIMA',
      '美学',
      '初筛',
      '质量评分',
      '时间基准',
      '纪念日',
      '月龄',
      '周岁',
    ],
  },
  {
    id: 'storage',
    title: '存储与缓存',
    shortTitle: '存储缓存',
    subtitle: '图片缓存上限、后台自动裁剪、一键裁剪与治理中心',
    route: '/settings/storage',
    iconName: 'file-tray-stacked-outline',
    accentHex: '#FBBF24',
    side: 'left',
    order: 2,
    keywords: [
      '存储',
      '缓存',
      '空间',
      '限额',
      '配额',
      '容量',
      'MB',
      'GB',
      '裁剪',
      '清理',
      '自动回收',
      '缩略图',
      '临时文件',
      'TLS',
      '治理',
      'storage',
      'cache',
      'GC',
    ],
  },
  {
    id: 'monitor',
    title: '监控与浮窗',
    shortTitle: '监控浮窗',
    subtitle: '应用内性能 HUD、网速悬浮窗与 FPS/传感器按需开关',
    route: '/settings/monitor',
    iconName: 'speedometer-outline',
    accentHex: '#38BDF8',
    side: 'right',
    order: 3,
    keywords: [
      '监控',
      '浮窗',
      '悬浮窗',
      '性能',
      'HUD',
      '穿透',
      '透传',
      '掉帧',
      'jank',
      '告警',
      '异常',
      '心电图',
      '网速',
      '速率',
      'MB/s',
      'Mbps',
      '波形',
      '灵动窗',
      '刷新频率',
      '采样',
      '磁吸',
      '贴边',
      '闲时',
      '降噪',
      '半透明',
      '画中画',
      'PiP',
      '混音',
      'FPS',
      '帧率',
      '传感器',
      '轮询',
      '遥测',
      'CPU',
      '内存',
      '发热',
      'thermal',
      'onlyShowOnAlert',
    ],
  },
  {
    id: 'appearance',
    title: '外观与工作台',
    shortTitle: '外观工作台',
    subtitle: 'App 图标主题、开机图、Design Tokens 与首页置顶重置',
    route: '/settings/appearance',
    iconName: 'color-palette-outline',
    accentHex: '#C084FC',
    side: 'right',
    order: 4,
    keywords: [
      '外观',
      '图标',
      '主题',
      'AppIcon',
      '开机图',
      '启动图',
      '颜色',
      'Design',
      'Tokens',
      '组件',
      '规范',
      '工作台',
      '首页',
      '置顶',
      '最近',
      '重置',
      '清空',
    ],
  },
  {
    id: 'diagnostics',
    title: '诊断与系统',
    shortTitle: '诊断系统',
    subtitle: '悬浮调试胶囊、脱敏日志、构建溯源与 API 探测台',
    route: '/settings/diagnostics',
    iconName: 'bug-outline',
    accentHex: '#FB7185',
    side: 'right',
    order: 5,
    keywords: [
      '诊断',
      '系统',
      '调试',
      '日志',
      '脱敏',
      '报告',
      '导出',
      '复制',
      '胶囊',
      '抽屉',
      '构建',
      '溯源',
      '版本',
      'Commit',
      'Git',
      '分支',
      '设备信息',
      '探针',
      '同步验证',
      'Synology',
      'API',
      'bug',
      'log',
      'debug',
    ],
  },
] as const;

export const SETTINGS_QUICK_SEARCH_TAGS: readonly string[] = [
  '2FA',
  '扫码',
  'EXIF',
  '缓存',
  '穿透',
  '掉帧',
  '图标',
  '日志',
];

export function getSettingsDomainById(id: SettingsDomainId): SettingsDomainNode | undefined {
  return SETTINGS_DOMAIN_NODES.find((node) => node.id === id);
}

export function getSettingsDomainsBySide(side: SettingsDomainSide): SettingsDomainNode[] {
  return SETTINGS_DOMAIN_NODES.filter((node) => node.side === side).sort(
    (a, b) => a.order - b.order,
  );
}

/**
 * 按关键词匹配 6 大设置域（支持中英文不区分大小写、多词空格拆分 AND 匹配）。
 */
export function matchSettingsDomains(rawQuery: string): SettingsDomainSearchResult {
  const query = rawQuery.trim();
  if (!query) {
    return {
      query: '',
      isFiltered: false,
      matches: SETTINGS_DOMAIN_NODES.map((domain) => ({
        domain,
        matchedKeywords: [],
        score: 0,
      })),
      matchedIds: SETTINGS_DOMAIN_NODES.map((domain) => domain.id),
    };
  }

  const tokens = query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const matches: SettingsDomainMatch[] = [];

  for (const domain of SETTINGS_DOMAIN_NODES) {
    const titleLower = domain.title.toLowerCase();
    const shortLower = domain.shortTitle.toLowerCase();
    const subtitleLower = domain.subtitle.toLowerCase();
    const matchedKeywordsSet = new Set<string>();
    let totalScore = 0;
    let allTokensMatched = true;

    for (const token of tokens) {
      let tokenScore = 0;
      if (titleLower.includes(token) || shortLower.includes(token)) {
        tokenScore = Math.max(tokenScore, titleLower === token ? 10 : 6);
      }
      if (subtitleLower.includes(token)) {
        tokenScore = Math.max(tokenScore, 3);
      }
      for (const kw of domain.keywords) {
        const kwLower = kw.toLowerCase();
        if (kwLower.includes(token) || token.includes(kwLower)) {
          tokenScore = Math.max(tokenScore, kwLower === token ? 8 : 4);
          matchedKeywordsSet.add(kw);
        }
      }
      if (tokenScore === 0) {
        allTokensMatched = false;
        break;
      }
      totalScore += tokenScore;
    }

    if (allTokensMatched) {
      matches.push({
        domain,
        matchedKeywords: Array.from(matchedKeywordsSet).slice(0, 3),
        score: totalScore,
      });
    }
  }

  matches.sort((a, b) => b.score - a.score || a.domain.order - b.domain.order);

  return {
    query,
    isFiltered: true,
    matches,
    matchedIds: matches.map((item) => item.domain.id),
  };
}
