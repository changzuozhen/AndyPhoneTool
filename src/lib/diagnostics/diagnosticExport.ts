import DeviceTelemetry from 'device-telemetry';
import { BatteryState, getBatteryLevelAsync, getBatteryStateAsync, isLowPowerModeEnabledAsync } from 'expo-battery';
import * as Clipboard from 'expo-clipboard';
import * as Device from 'expo-device';
import { Directory, File, Paths } from 'expo-file-system';
import { getIpAddressAsync, getNetworkStateAsync } from 'expo-network';
import { Platform, Share } from 'react-native';

import { getRuntimeBuildProvenance } from '@/lib/build-provenance/runtimeProvenance';
import {
  buildDiagnosticMarkdownReport,
  type DeviceTelemetrySnapshot,
} from '@/lib/device-info/deviceDiagnostics';
import {
  logActionEvent,
  readPersistedAndMemoryLogs,
} from './appLogger';
import {
  buildDiagnosticLogFileContent,
  buildRecentLogClipboardSummary,
} from './logFormat';

const BATTERY_STATE_LABEL: Record<number, string> = {
  [BatteryState.UNKNOWN]: '未知',
  [BatteryState.UNPLUGGED]: '使用电池中',
  [BatteryState.CHARGING]: '充电中',
  [BatteryState.FULL]: '已充满',
  [BatteryState.NOT_CHARGING]: '未充电',
};

function formatUptimeQuick(ms: number): string {
  const totalMinutes = Math.floor(ms / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const hhmm = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  return days > 0 ? `${days} 天 ${hhmm}` : hhmm;
}

function formatExportTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export async function collectQuickDeviceHeaderMarkdown(maskSensitive = true): Promise<string> {
  const [uptimeMs, ipAddress, telemetry, batteryLevel, batteryState, lowPowerMode, network] =
    await Promise.all([
      Device.getUptimeAsync().catch(() => null),
      getIpAddressAsync().catch(() => null),
      DeviceTelemetry.getSnapshotAsync().catch(() => null),
      getBatteryLevelAsync().catch(() => -1),
      getBatteryStateAsync().catch(() => BatteryState.UNKNOWN),
      isLowPowerModeEnabledAsync().catch(() => false),
      getNetworkStateAsync().catch(() => ({
        type: undefined,
        isConnected: false,
        isInternetReachable: false,
      })),
    ]);

  return buildDiagnosticMarkdownReport(
    {
      brand: Device.brand ?? Device.manufacturer ?? '—',
      modelName: Device.modelName ?? '—',
      osLabel: `${Device.osName ?? '—'} ${Device.osVersion ?? ''}`.trim(),
      arch: Device.supportedCpuArchitectures?.[0] ?? '—',
      uptimeLabel: uptimeMs != null ? formatUptimeQuick(uptimeMs) : '—',
      batteryPercent: batteryLevel >= 0 ? Math.round(batteryLevel * 100) : null,
      batteryStateLabel: BATTERY_STATE_LABEL[batteryState] ?? '未知',
      lowPowerMode,
      networkType: network.type ?? '未知',
      isConnected: Boolean(network.isConnected),
      isInternetReachable: Boolean(network.isInternetReachable),
      ipAddress,
      liveFps: null,
      telemetry: telemetry as DeviceTelemetrySnapshot | null,
      buildProvenance: getRuntimeBuildProvenance(),
    },
    maskSensitive,
  );
}

export async function copyDiagnosticReportToClipboard(options?: {
  customHeaderMarkdown?: string;
  maskSensitive?: boolean;
}): Promise<{ entryCount: number; errorCount: number }> {
  const maskSensitive = options?.maskSensitive ?? true;
  const [headerMarkdown, entries] = await Promise.all([
    options?.customHeaderMarkdown
      ? Promise.resolve(options.customHeaderMarkdown)
      : collectQuickDeviceHeaderMarkdown(maskSensitive),
    readPersistedAndMemoryLogs(),
  ]);

  const reportText = buildRecentLogClipboardSummary({
    headerMarkdown,
    entries,
    maxEntries: 60,
  });
  await Clipboard.setStringAsync(reportText);
  const errorCount = entries.filter((e) => e.level === 'error' || e.level === 'warn').length;
  logActionEvent('diag.copy_report', '已复制脱敏运行诊断报告到剪贴板', {
    meta: { entryCount: entries.length, errorCount },
  });
  return { entryCount: entries.length, errorCount };
}

export async function exportDiagnosticLogFile(options?: {
  customHeaderMarkdown?: string;
  maskSensitive?: boolean;
}): Promise<{ shared: boolean; fileName: string; entryCount: number }> {
  const maskSensitive = options?.maskSensitive ?? true;
  const [headerMarkdown, entries] = await Promise.all([
    options?.customHeaderMarkdown
      ? Promise.resolve(options.customHeaderMarkdown)
      : collectQuickDeviceHeaderMarkdown(maskSensitive),
    readPersistedAndMemoryLogs(),
  ]);

  const fileName = `AndyPhoneTool-diag-${formatExportTimestamp(new Date())}.txt`;
  const content = buildDiagnosticLogFileContent({ headerMarkdown, entries });
  logActionEvent('diag.export_file', `准备导出诊断日志文件 ${fileName}`, {
    meta: { entryCount: entries.length },
  });

  if (Platform.OS === 'web') {
    await Clipboard.setStringAsync(content);
    return { shared: false, fileName, entryCount: entries.length };
  }

  try {
    const exportDir = new Directory(Paths.cache, 'diag-exports');
    if (exportDir.exists) {
      for (const item of exportDir.list()) {
        if (item instanceof File) {
          item.delete();
        }
      }
    } else {
      exportDir.create({ idempotent: true, intermediates: true });
    }

    const exportFile = new File(exportDir, fileName);
    exportFile.create({ intermediates: true, overwrite: true });
    exportFile.write(content);

    const sharePayload =
      Platform.OS === 'ios'
        ? { url: exportFile.uri, title: fileName }
        : { title: fileName, message: content };
    const result = await Share.share(sharePayload, { subject: fileName });
    return {
      shared: result.action !== Share.dismissedAction,
      fileName,
      entryCount: entries.length,
    };
  } catch {
    await Clipboard.setStringAsync(content);
    return { shared: false, fileName, entryCount: entries.length };
  }
}
