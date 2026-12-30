export type NativeThermalLevel = 'nominal' | 'fair' | 'serious' | 'critical' | 'unknown';

export type NativeNetworkInterface = {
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

export type NativeDeviceTelemetrySnapshot = {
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
  thermalState: NativeThermalLevel;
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
  isIosAppOnMac?: boolean;
  isMacCatalyst?: boolean;
  userInterfaceIdiom?: 'phone' | 'pad' | 'mac' | 'unknown';
  vpnActive?: boolean;
  interfaces?: NativeNetworkInterface[];
};

export type DeviceTelemetryModuleEvents = Record<string, never>;
