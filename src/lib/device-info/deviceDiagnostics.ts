export type Vector3 = {
  x: number;
  y: number;
  z: number;
};

export type ThermalLevel = 'nominal' | 'fair' | 'serious' | 'critical' | 'unknown';

export type NetworkInterfaceItem = {
  name: string;
  kind: 'wifi' | 'cellular' | 'vpn' | 'ethernet' | 'bridge' | 'other';
  ipv4?: string | null;
  netmask?: string | null;
  ipv6?: string | null;
  mtu?: number | null;
  rxBytes?: number | null;
  txBytes?: number | null;
  up: boolean;
};

export type DeviceTelemetrySnapshot = {
  platform: 'ios' | 'android' | 'web';
  timestamp: number;
  deviceModelId?: string | null;
  socManufacturer?: string | null;
  socModel?: string | null;
  board?: string | null;
  hardware?: string | null;
  cpuCount?: number | null;
  activeCpuCount?: number | null;
  cpuFrequenciesKhz?: number[];
  memoryTotalBytes?: number | null;
  memoryAvailableBytes?: number | null;
  memoryUsedBytes?: number | null;
  memoryActiveBytes?: number | null;
  memoryWiredBytes?: number | null;
  memoryCompressedBytes?: number | null;
  appAvailableMemoryBytes?: number | null;
  storageTotalBytes?: number | null;
  storageAvailableBytes?: number | null;
  thermalState: ThermalLevel;
  screenWidthPx?: number | null;
  screenHeightPx?: number | null;
  screenScale?: number | null;
  maxRefreshRateHz?: number | null;
  batteryTemperatureC?: number | null;
  batteryVoltageMv?: number | null;
  batteryCurrentMicroAmps?: number | null;
  batteryHealth?: string | null;
  batteryTechnology?: string | null;
  batteryPlugged?: string | null;
  vpnActive?: boolean;
  interfaces?: NetworkInterfaceItem[];
};

export type TiltAndCompassResult = {
  pitchDeg: number;
  rollDeg: number;
  gForce: number;
  bubbleX: number;
  bubbleY: number;
  isLevel: boolean;
  headingDeg: number | null;
  cardinal: string;
};

import type { AppBuildProvenance } from '../build-provenance/buildProvenance';

export type DiagnosticReportInput = {
  brand: string;
  modelName: string;
  osLabel: string;
  arch: string;
  uptimeLabel: string;
  batteryPercent: number | null;
  batteryStateLabel: string;
  lowPowerMode: boolean;
  networkType: string;
  isConnected: boolean;
  isInternetReachable: boolean;
  ipAddress: string | null;
  liveFps: number | null;
  telemetry: DeviceTelemetrySnapshot | null;
  buildProvenance?: AppBuildProvenance | null;
};

const CARDINALS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundTo(value: number, digits = 1): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * 基于三轴加速度计计算水平仪俯仰/横滚角（deg）、总 G 值、靶心归一化坐标与罗盘方位角。
 */
export function computeTiltAndCompass(
  accel: Vector3,
  magnet: Vector3,
): TiltAndCompassResult {
  const gForce = Math.hypot(accel.x, accel.y, accel.z);
  const radToDeg = 180 / Math.PI;

  const pitchDenom = Math.hypot(accel.x, accel.z);
  const rollDenom = Math.hypot(accel.y, accel.z);
  const pitchDeg =
    pitchDenom > 1e-6 || Math.abs(accel.y) > 1e-6
      ? Math.atan2(accel.y, pitchDenom) * radToDeg
      : 0;
  const rollDeg =
    rollDenom > 1e-6 || Math.abs(accel.x) > 1e-6
      ? Math.atan2(-accel.x, rollDenom) * radToDeg
      : 0;

  const maxTiltDeg = 30;
  const bubbleX = clamp(rollDeg / maxTiltDeg, -1, 1);
  const bubbleY = clamp(-pitchDeg / maxTiltDeg, -1, 1);
  const isLevel = Math.abs(pitchDeg) <= 1.5 && Math.abs(rollDeg) <= 1.5;

  const magNorm = Math.hypot(magnet.x, magnet.y, magnet.z);
  let headingDeg: number | null = null;
  let cardinal = '—';

  if (magNorm > 1e-3 && (Math.abs(magnet.x) > 1e-4 || Math.abs(magnet.y) > 1e-4)) {
    // 水平面投影近似（若含明显倾斜也做倾角补偿投影）
    const pitchRad = (pitchDeg * Math.PI) / 180;
    const rollRad = (rollDeg * Math.PI) / 180;
    const xh =
      magnet.x * Math.cos(rollRad) +
      magnet.z * Math.sin(rollRad);
    const yh =
      magnet.x * Math.sin(pitchRad) * Math.sin(rollRad) +
      magnet.y * Math.cos(pitchRad) -
      magnet.z * Math.sin(pitchRad) * Math.cos(rollRad);

    let deg = (Math.atan2(xh, yh) * radToDeg + 360) % 360;
    if (Number.isNaN(deg)) {
      deg = (Math.atan2(magnet.x, magnet.y) * radToDeg + 360) % 360;
    }
    headingDeg = Math.round(deg) % 360;
    const index = Math.round(headingDeg / 45) % 8;
    cardinal = CARDINALS[index];
  }

  return {
    pitchDeg: roundTo(pitchDeg, 1),
    rollDeg: roundTo(rollDeg, 1),
    gForce: roundTo(gForce, 2),
    bubbleX: roundTo(bubbleX, 3),
    bubbleY: roundTo(bubbleY, 3),
    isLevel,
    headingDeg,
    cardinal,
  };
}

/**
 * 脱敏 IPv4 / IPv6 地址以便安全复制与分享诊断报告。
 */
export function maskIpAddress(ip: string | null | undefined): string {
  if (!ip) {
    return '—';
  }
  const trimmed = ip.trim();
  if (!trimmed || trimmed === '—') {
    return trimmed || '—';
  }

  // IPv4：保留前两段
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(trimmed);
  if (ipv4Match) {
    return `${ipv4Match[1]}.${ipv4Match[2]}.*.*`;
  }

  // IPv6：保留前两个非空段
  if (trimmed.includes(':')) {
    const clean = trimmed.split('%')[0];
    const parts = clean.split(':').filter((part) => part.length > 0);
    if (parts.length >= 2) {
      return `${parts[0]}:${parts[1]}:*:*`;
    }
    if (parts.length === 1) {
      return `${parts[0]}:*:*`;
    }
    return '*:*:*';
  }

  return trimmed;
}

/**
 * 根据电压（mV）和实时电流估算电池充放电功率（W）。
 * 部分 Android 设备 BATTERY_PROPERTY_CURRENT_NOW 返回 mA 而非标准 μA，因此自动兼容两种量级。
 */
export function estimateBatteryPowerWatts(
  voltageMv?: number | null,
  currentRaw?: number | null,
): number | null {
  if (
    voltageMv == null ||
    currentRaw == null ||
    !Number.isFinite(voltageMv) ||
    !Number.isFinite(currentRaw) ||
    voltageMv <= 0 ||
    currentRaw === 0
  ) {
    return null;
  }

  const absCurrent = Math.abs(currentRaw);
  // 若绝对值大于 20,000，按标准微安 (μA) 折算为安培；否则按毫安 (mA) 折算
  const amps = absCurrent > 20_000 ? absCurrent / 1_000_000 : absCurrent / 1_000;
  const watts = (voltageMv / 1000) * amps;
  if (!Number.isFinite(watts) || watts > 240) {
    return null;
  }
  return roundTo(watts, 1);
}

/**
 * 归一化并格式化设备散热等级描述。
 */
export function formatThermalState(level: ThermalLevel): {
  label: string;
  tone: 'success' | 'warn' | 'danger' | 'neutral';
  detail: string;
} {
  switch (level) {
    case 'nominal':
      return { label: '正常', tone: 'success', detail: '机身散热充裕，未触发降频' };
    case 'fair':
      return { label: '温热', tone: 'warn', detail: '负载升高，系统开始温和控温' };
    case 'serious':
      return { label: '偏热', tone: 'danger', detail: '存在温升限频，建议减少高负载' };
    case 'critical':
      return { label: '过热警戒', tone: 'danger', detail: '已接近热保护阈值，性能显著受限' };
    default:
      return { label: '未知', tone: 'neutral', detail: '当前平台或权限未提供热状态读数' };
  }
}

export function formatStorageOrMemoryBytes(bytes?: number | null): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) {
    return `${gb.toFixed(gb >= 100 ? 0 : 1)} GB`;
  }
  const mb = bytes / 1024 ** 2;
  return `${Math.round(mb)} MB`;
}

/**
 * 生成可一键复制分享的 Markdown 设备诊断报告。
 */
export function buildDiagnosticMarkdownReport(
  input: DiagnosticReportInput,
  maskSensitive: boolean,
): string {
  const t = input.telemetry;
  const ipText = maskSensitive ? maskIpAddress(input.ipAddress) : input.ipAddress ?? '—';
  const thermal = formatThermalState(t?.thermalState ?? 'unknown');
  const powerWatts = estimateBatteryPowerWatts(
    t?.batteryVoltageMv,
    t?.batteryCurrentMicroAmps,
  );

  const lines: string[] = [
    `# AndyPhoneTool 设备诊断报告`,
    ``,
    `- 生成时间：${new Date().toISOString()}`,
    `- 隐私模式：${maskSensitive ? '已脱敏 IP 地址' : '明文地址'}`,
    ``,
  ];

  if (input.buildProvenance) {
    const prov = input.buildProvenance;
    const rawEndpoint = prov.metroEndpoint;
    let metroText = '离线独立包（无 Metro 依赖）';
    if (rawEndpoint) {
      if (maskSensitive) {
        const match = /^(https?:\/\/)(\[[^\]]+\]|[^:/]+)(:\d+)?(.*)$/.exec(rawEndpoint.trim());
        metroText = match
          ? `${match[1]}${maskIpAddress(match[2]!.replace(/^\[|\]$/g, ''))}${match[3] ?? ''}${match[4] ?? ''}`
          : maskIpAddress(rawEndpoint);
      } else {
        metroText = rawEndpoint;
      }
    }
    const syncText =
      prov.ahead === 0 && prov.behind === 0
        ? '与远端同步'
        : `领先 ↑${prov.ahead} / 落后 ↓${prov.behind}`;
    lines.push(
      `## 构建与包体溯源`,
      `- 构建类型：${prov.variant === 'release' ? 'Release（离线 JS Bundle）' : 'Debug（Metro 热更新）'} · ${prov.platform} (${prov.target})`,
      `- 应用标识：${prov.platform === 'ios' ? prov.bundleId : prov.androidPackage}`,
      `- 版本号：v${prov.version}${prov.buildNumber ? `#${prov.buildNumber}` : ''}`,
      `- Git 分支：${prov.branch}（${syncText}${prov.worktreeTag ? `，worktree ${prov.worktreeTag}` : ''}）`,
      `- Commit：${prov.commitShort}（${prov.dirty ? `有未提交改动 +${prov.dirtyCount}` : '干净工作区'}）`,
      `- Metro 端点：${metroText}`,
      `- 构建时间：${prov.builtAtShort}（${prov.builtAt || 'Asia/Shanghai'}）`,
      ...(prov.note ? [`- 自定义备注：${prov.note}`] : []),
      ``,
    );
  }

  lines.push(
    `## 硬件与系统`,
    `- 品牌型号：${input.brand} ${input.modelName}`.trim(),
    `- 底层代号：${t?.deviceModelId ?? t?.board ?? '—'}`,
    `- 处理器：${[t?.socManufacturer, t?.socModel, input.arch].filter(Boolean).join(' · ') || '—'}`,
    `- 核心数：${t?.activeCpuCount ?? t?.cpuCount ?? '—'}${t?.cpuCount ? ` / ${t.cpuCount} 核` : ''}`,
    `- 操作系统：${input.osLabel}`,
    `- 开机时长：${input.uptimeLabel}`,
    `- 实时散热：${thermal.label}（${thermal.detail}）`,
    ``,
    `## 内存与存储`,
    `- 内存占用：${formatStorageOrMemoryBytes(t?.memoryUsedBytes)} / ${formatStorageOrMemoryBytes(t?.memoryTotalBytes)}`,
    `- 可用内存：${formatStorageOrMemoryBytes(t?.memoryAvailableBytes)}`,
    `- 存储空间：可用 ${formatStorageOrMemoryBytes(t?.storageAvailableBytes)} / 总计 ${formatStorageOrMemoryBytes(t?.storageTotalBytes)}`,
    ``,
    `## 电池与显示`,
    `- 电量状态：${input.batteryPercent != null ? `${input.batteryPercent}%` : '不可用'} · ${input.batteryStateLabel}${input.lowPowerMode ? '（低电量模式）' : ''}`,
    `- 电池遥测：温度 ${t?.batteryTemperatureC != null ? `${t.batteryTemperatureC.toFixed(1)} °C` : '—'} · 电压 ${t?.batteryVoltageMv != null ? `${t.batteryVoltageMv} mV` : '—'} · 估算功率 ${powerWatts != null ? `${powerWatts} W` : '—'}`,
    `- 屏幕规格：${t?.screenWidthPx && t?.screenHeightPx ? `${t.screenWidthPx}×${t.screenHeightPx}px` : '—'} @ ${t?.maxRefreshRateHz ? `${Math.round(t.maxRefreshRateHz)} Hz` : '—'}（当前渲染 ${input.liveFps != null ? `${input.liveFps} FPS` : '—'}）`,
    ``,
    `## 网络与网卡`,
    `- 主连接：${input.networkType}（已连接：${input.isConnected ? '是' : '否'}，公网可达：${input.isInternetReachable ? '是' : '否'}）`,
    `- VPN 隧道：${t?.vpnActive ? '检测到活跃隧道' : '未检测到'}`,
    `- IP 地址：${ipText}`,
  );

  if (t?.interfaces && t.interfaces.length > 0) {
    for (const iface of t.interfaces) {
      const v4 = maskSensitive ? maskIpAddress(iface.ipv4) : iface.ipv4 ?? '—';
      const v6 = maskSensitive ? maskIpAddress(iface.ipv6) : iface.ipv6 ?? '—';
      lines.push(
        `  - ${iface.name} (${iface.kind}): IPv4=${v4}, IPv6=${v6}, MTU=${iface.mtu ?? '—'}`,
      );
    }
  }

  return lines.join('\n');
}
