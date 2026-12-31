import type { Ionicons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';

export type IoniconName = ComponentProps<typeof Ionicons>['name'];

export type ToolCategoryId =
  | 'all'
  | 'utilities'
  | 'media-nas'
  | 'diagnostics'
  | 'labs';

export type ToolPlatform = 'ios' | 'ipad' | 'android' | 'mac' | 'web';

export type ToolRoute =
  | '/tools/camera-flash'
  | '/tools/photo-cull'
  | '/tools/nas-download'
  | '/tools/device-info'
  | '/tools/net-speed'
  | '/tools/storage-center'
  | '/tools/slingshot-lab';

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
    accentColor: '#FFB347',
    icon: 'sparkles-outline',
  },
  {
    id: 'media-nas',
    label: '影像与 NAS',
    description: '相册筛片与群晖管理',
    accentColor: '#4DA3FF',
    icon: 'albums-outline',
  },
  {
    id: 'diagnostics',
    label: '系统与网络',
    description: '硬件遥测与链路诊断',
    accentColor: '#4ADE80',
    icon: 'pulse-outline',
  },
  {
    id: 'labs',
    label: '兴趣实验室',
    description: '物理模拟与独立个人项目',
    accentColor: '#FF825B',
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
    tags: ['照明', '拍照', '录像', '补光'],
    keywords: ['torch', 'mirror', 'camera', 'shoudiantong'],
    platforms: ['ios', 'android'],
    mobilePrimary: true,
    accentColor: '#FFB347',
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
    tags: ['滑卡筛片', 'NAS', '验脸', '归档'],
    keywords: ['phoom', 'synology', 'photos', 'xiangce'],
    platforms: ['ios', 'ipad', 'android', 'mac'],
    accentColor: '#4DA3FF',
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
    tags: ['Download Station', '磁力链', '种子', '速率'],
    keywords: ['synology', 'magnet', 'torrent', 'nas'],
    platforms: ['ios', 'ipad', 'android', 'mac'],
    accentColor: '#4DA3FF',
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
    tags: ['硬件遥测', 'FPS', '电池', '水平仪'],
    keywords: ['telemetry', 'sensor', 'logs', 'shebei'],
    platforms: ['ios', 'ipad', 'android', 'mac'],
    accentColor: '#4ADE80',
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
    tags: ['悬浮窗', '波形', '延迟', 'VPN去重'],
    keywords: ['pip', 'network', 'latency', 'wangsu'],
    platforms: ['ios', 'android'],
    mobilePrimary: true,
    accentColor: '#4ADE80',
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
    tags: ['缓存配额', '空间透视', '分级清理', '一致性自检'],
    keywords: ['storage', 'cache', 'disk', 'clean', 'cunchu', 'huancun', 'qingli'],
    platforms: ['ios', 'ipad', 'android', 'mac', 'web'],
    accentColor: '#4ADE80',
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
    tags: ['弹道', 'RK4', '瞄点', '响应面', '离线'],
    keywords: ['slingshot', 'ballistics', 'dangong', 'aim'],
    platforms: ['ios', 'ipad', 'android', 'mac', 'web'],
    accentColor: '#FF825B',
    badge: '物理模拟',
    sourceRepo: 'slingshot-aim-lab',
  },
];
