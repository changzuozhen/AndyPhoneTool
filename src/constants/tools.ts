export type ToolDefinition = {
  id: string;
  title: string;
  description: string;
  icon:
    | 'flashlight'
    | 'hardware-chip'
    | 'speedometer'
    | 'images'
    | 'cloud-download'
    | 'construct';
  route:
    | '/tools/camera-flash'
    | '/tools/device-info'
    | '/tools/net-speed'
    | '/tools/photo-cull'
    | '/tools/nas-download';
  available: boolean;
};

export const TOOLS: ToolDefinition[] = [
  {
    id: 'camera-flash',
    title: '手电筒相机',
    description: '后置照明与前置化妆镜，支持拍照录像、点按对焦与双指缩放',
    icon: 'flashlight',
    route: '/tools/camera-flash',
    available: true,
  },
  {
    id: 'device-info',
    title: '设备信息中心',
    description: 'Mach/Kernel 硬件遥测、实时 FPS、电池功率与 2D 水平仪实验室',
    icon: 'hardware-chip',
    route: '/tools/device-info',
    available: true,
  },
  {
    id: 'net-speed',
    title: '网速悬浮窗',
    description: 'VPN 去重全局悬浮窗、60 点实时波形与多节点延迟诊断',
    icon: 'speedometer',
    route: '/tools/net-speed',
    available: true,
  },
  {
    id: 'photo-cull',
    title: '相册滑卡整理',
    description: 'Phoom 风格单手滑卡筛片、快捷归档与 NAS 成组标星',
    icon: 'images',
    route: '/tools/photo-cull',
    available: true,
  },
  {
    id: 'nas-download',
    title: 'NAS 下载管理',
    description: '群晖 Download Station 磁力链、种子上传与速率监控',
    icon: 'cloud-download',
    route: '/tools/nas-download',
    available: true,
  },
  {
    id: 'coming-soon',
    title: '更多工具',
    description: '后续功能将在此陆续上线',
    icon: 'construct',
    route: '/tools/camera-flash',
    available: false,
  },
];
