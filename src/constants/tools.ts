import type { Ionicons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';

import type { Primitives } from './designTokens';

export type IoniconName = ComponentProps<typeof Ionicons>['name'];

export type ToolCategoryId =
  | 'all'
  | 'utilities'
  | 'media-nas'
  | 'diagnostics'
  | 'labs';

export type ToolPlatform = 'ios' | 'ipad' | 'android' | 'mac' | 'web';

export type ToolVisibility = 'primary' | 'diagnostic';

export type ToolRoute =
  | '/tools/camera-flash'
  | '/tools/photo-cull'
  | '/tools/photo-map-tour'
  | '/tools/nas-download'
  | '/tools/device-info'
  | '/tools/net-speed'
  | '/tools/storage-center'
  | '/tools/slingshot-lab'
  | '/tools/design-system'
  | '/tools/nas-sync-probe'
  | '/tools/synology-api-lab';

const TOOL_ACCENT_AMBER: typeof Primitives.amber.solid = '#FFB347';
const TOOL_ACCENT_BLUE: typeof Primitives.blue.solid = '#4DA3FF';
const TOOL_ACCENT_GREEN: typeof Primitives.green.solid = '#4ADE80';
const TOOL_ACCENT_CORAL: typeof Primitives.red.solid = '#FF6B6B';

export type ToolCategoryMeta = {
  id: Exclude<ToolCategoryId, 'all'>;
  label: string;
  description: string;
  accentColor: string;
  icon: IoniconName;
};

export const TOOL_CATEGORIES: readonly ToolCategoryMeta[] = [
  {
    id: 'utilities',
    label: '随手工具',
    description: '高频便携小工具',
    accentColor: TOOL_ACCENT_AMBER,
    icon: 'sparkles-outline',
  },
  {
    id: 'media-nas',
    label: '影像与 NAS',
    description: '相册筛片与群晖管理',
    accentColor: TOOL_ACCENT_BLUE,
    icon: 'albums-outline',
  },
  {
    id: 'diagnostics',
    label: '系统与网络',
    description: '硬件遥测与链路诊断',
    accentColor: TOOL_ACCENT_GREEN,
    icon: 'pulse-outline',
  },
  {
    id: 'labs',
    label: '兴趣实验室',
    description: '物理模拟与独立个人项目',
    accentColor: TOOL_ACCENT_CORAL,
    icon: 'flask-outline',
  },
];

export type ToolDefinition = {
  id: string;
  title: string;
  description: string;
  icon: IoniconName;
  route: ToolRoute;
  available: boolean;
  category: Exclude<ToolCategoryId, 'all'>;
  kind: 'native-tool' | 'personal-project';
  visibility?: ToolVisibility;
  tags: readonly string[];
  keywords?: readonly string[];
  platforms: readonly ToolPlatform[];
  mobilePrimary?: boolean;
  accentColor: string;
  badge?: string;
  sourceRepo?: string;
};

export const TOOLS: readonly ToolDefinition[] = [
  {
    id: 'camera-flash',
    title: '手电筒相机',
    description: '后置照明与前置化妆镜，支持拍照录像、点按对焦与双指缩放',
    icon: 'flashlight',
    route: '/tools/camera-flash',
    available: true,
    category: 'utilities',
    kind: 'native-tool',
    visibility: 'primary',
    tags: ['照明', '拍照', '录像', '补光'],
    keywords: ['torch', 'mirror', 'camera', 'shoudiantong'],
    platforms: ['ios', 'android'],
    mobilePrimary: true,
    accentColor: TOOL_ACCENT_AMBER,
  },
  {
    id: 'photo-cull',
    title: '相册滑卡整理',
    description: 'Phoom 风格单手滑卡筛片、快捷归档与 NAS 成组标星',
    icon: 'images-outline',
    route: '/tools/photo-cull',
    available: true,
    category: 'media-nas',
    kind: 'native-tool',
    visibility: 'primary',
    tags: ['滑卡筛片', 'NAS', '验脸', '归档'],
    keywords: ['phoom', 'synology', 'photos', 'xiangce'],
    platforms: ['ios', 'ipad', 'android', 'mac'],
    accentColor: TOOL_ACCENT_BLUE,
  },
  {
    id: 'photo-map-tour',
    title: '相册时空巡游',
    description: '暗色航图沙盘、多线并发分合流、微单轨迹反哺与弹性自动巡游剧场',
    icon: 'compass-outline',
    route: '/tools/photo-map-tour',
    available: true,
    category: 'media-nas',
    kind: 'native-tool',
    visibility: 'primary',
    tags: ['航图沙盘', '多线并发', '轨迹插值', '自动巡游'],
    keywords: ['map', 'tour', 'gps', 'track', 'footprint', 'synology', 'ditu', 'xunyou', 'guiji'],
    platforms: ['ios', 'ipad', 'android', 'mac'],
    accentColor: TOOL_ACCENT_BLUE,
  },
  {
    id: 'nas-download',
    title: 'NAS 下载管理',
    description: '群晖 Download Station 磁力链、种子上传与速率监控',
    icon: 'cloud-download-outline',
    route: '/tools/nas-download',
    available: true,
    category: 'media-nas',
    kind: 'native-tool',
    visibility: 'primary',
    tags: ['Download Station', '磁力链', '种子', '速率'],
    keywords: ['synology', 'magnet', 'torrent', 'nas'],
    platforms: ['ios', 'ipad', 'android', 'mac'],
    accentColor: TOOL_ACCENT_BLUE,
  },
  {
    id: 'device-info',
    title: '设备信息中心',
    description: 'Mach/Kernel 硬件遥测、实时 FPS、电池功率与 2D 水平仪实验室',
    icon: 'hardware-chip-outline',
    route: '/tools/device-info',
    available: true,
    category: 'diagnostics',
    kind: 'native-tool',
    visibility: 'primary',
    tags: ['硬件遥测', 'FPS', '电池', '水平仪'],
    keywords: ['telemetry', 'sensor', 'logs', 'shebei'],
    platforms: ['ios', 'ipad', 'android', 'mac'],
    accentColor: TOOL_ACCENT_GREEN,
  },
  {
    id: 'net-speed',
    title: '网速悬浮窗',
    description: 'VPN 去重全局悬浮窗、60 点实时波形与多节点延迟诊断',
    icon: 'speedometer-outline',
    route: '/tools/net-speed',
    available: true,
    category: 'diagnostics',
    kind: 'native-tool',
    visibility: 'primary',
    tags: ['悬浮窗', '波形', '延迟', 'VPN去重'],
    keywords: ['pip', 'network', 'latency', 'wangsu'],
    platforms: ['ios', 'android'],
    mobilePrimary: true,
    accentColor: TOOL_ACCENT_GREEN,
  },
  {
    id: 'storage-center',
    title: '本地存储治理',
    description: '图片缓存上限配额、沙盒与键值存储全量透视、异常暴露与 L1–L3 分级空间清理',
    icon: 'layers-outline',
    route: '/tools/storage-center',
    available: true,
    category: 'diagnostics',
    kind: 'native-tool',
    visibility: 'primary',
    tags: ['缓存配额', '空间透视', '分级清理', '一致性自检'],
    keywords: ['storage', 'cache', 'disk', 'clean', 'cunchu', 'huancun', 'qingli'],
    platforms: ['ios', 'ipad', 'android', 'mac', 'web'],
    accentColor: TOOL_ACCENT_GREEN,
  },
  {
    id: 'slingshot-lab',
    title: '弹弓瞄准实验室',
    description: '离线弹道 RK4 物理模拟、瞄点响应面标定与跨端交互实验',
    icon: 'locate-outline',
    route: '/tools/slingshot-lab',
    available: true,
    category: 'labs',
    kind: 'personal-project',
    visibility: 'primary',
    tags: ['弹道', 'RK4', '瞄点', '响应面', '离线'],
    keywords: ['slingshot', 'ballistics', 'dangong', 'aim'],
    platforms: ['ios', 'ipad', 'android', 'mac', 'web'],
    accentColor: TOOL_ACCENT_CORAL,
    badge: '物理模拟',
    sourceRepo: 'slingshot-aim-lab',
  },
];

/**
 * 内置规范与只读诊断附加入口（默认不在日常主网格平铺，支持首页关键词检索直达或在调试模式下折叠展示）。
 */
export const DIAGNOSTIC_TOOLS: readonly ToolDefinition[] = [
  {
    id: 'design-system',
    title: 'Design Tokens 与组件规范',
    description: '三层语义色板、可交互 vs 只读 Affordance 铁律、WCAG 对比度与标准 UI 原语沙盒',
    icon: 'color-palette-outline',
    route: '/tools/design-system',
    available: true,
    category: 'diagnostics',
    kind: 'native-tool',
    visibility: 'diagnostic',
    tags: ['Design Tokens', 'Affordance', '组件沙盒', 'Liquid Glass'],
    keywords: [
      'design',
      'token',
      'tokens',
      'affordance',
      'palette',
      'ui',
      '色板',
      '调色板',
      '组件规范',
      '设计规范',
      '视觉规范',
    ],
    platforms: ['ios', 'ipad', 'android', 'mac', 'web'],
    accentColor: TOOL_ACCENT_BLUE,
    badge: '设计规范',
  },
  {
    id: 'nas-sync-probe',
    title: 'NAS 同步与星级探测',
    description: 'P1–P11 群晖 Photos 只读契约自检、星级过滤验证与重复照片审计报告导出',
    icon: 'flask-outline',
    route: '/tools/nas-sync-probe',
    available: true,
    category: 'diagnostics',
    kind: 'native-tool',
    visibility: 'diagnostic',
    tags: ['只读探针', 'P1–P11', '星级过滤', '同步验证'],
    keywords: [
      'probe',
      'sync',
      'synology',
      'rating',
      'audit',
      '探针',
      '探测',
      '同步验证',
      '星级过滤',
    ],
    platforms: ['ios', 'ipad', 'android', 'mac'],
    accentColor: TOOL_ACCENT_GREEN,
    badge: '只读探针',
  },
  {
    id: 'synology-api-lab',
    title: 'Synology API 调试台',
    description: '群晖 Photos / FileStation 只读 API 契约清单、单接口实测、脱敏模板与避坑指南',
    icon: 'code-slash-outline',
    route: '/tools/synology-api-lab',
    available: true,
    category: 'diagnostics',
    kind: 'native-tool',
    visibility: 'diagnostic',
    tags: ['Synology API', '只读实测', '契约清单', '避坑指南'],
    keywords: [
      'api',
      'synology',
      'lab',
      'foto',
      'filestation',
      'dsm',
      '接口',
      '调试台',
      '群晖接口',
    ],
    platforms: ['ios', 'ipad', 'android', 'mac'],
    accentColor: TOOL_ACCENT_GREEN,
    badge: 'API 调试',
  },
];

export const ALL_REGISTERED_TOOLS: readonly ToolDefinition[] = [
  ...TOOLS,
  ...DIAGNOSTIC_TOOLS,
];
