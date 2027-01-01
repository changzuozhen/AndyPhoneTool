import { execFileSync, execSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';

export type IosDevice = {
  name: string;
  udid: string;
  model: string;
  state: string;
};

type DevicectlDevice = {
  deviceProperties?: { name?: string };
  hardwareProperties?: {
    udid?: string;
    marketingName?: string;
    productType?: string;
    deviceType?: string;
    reality?: string;
  };
  connectionProperties?: { tunnelState?: string };
};

/**
 * 通过 xcrun devicectl 列出已连接的物理 iOS 设备。
 *
 * 使用 --json-output 读取 hardwareProperties.udid（如 00008110-...），
 * 而不是文本表格里的 CoreDevice Identifier（如 723BDA0F-...）。
 * expo run:ios --device 只认硬件 UDID / 设备名，传 CoreDevice UUID 会报
 * "No device UDID or name matching"。
 */
export function listPhysicalIosDevices(): IosDevice[] {
  let workDir: string | undefined;
  try {
    workDir = mkdtempSync(join(tmpdir(), 'aptool-ios-'));
    const jsonPath = join(workDir, 'devices.json');
    execSync(`xcrun devicectl list devices --json-output "${jsonPath}"`, {
      stdio: ['ignore', 'ignore', 'ignore'],
    });

    const parsed = JSON.parse(readFileSync(jsonPath, 'utf8')) as {
      result?: { devices?: DevicectlDevice[] };
    };

    const devices: IosDevice[] = [];
    for (const dev of parsed.result?.devices ?? []) {
      const hw = dev.hardwareProperties ?? {};
      const name = dev.deviceProperties?.name?.trim();
      const udid = hw.udid?.trim();
      if (!name || !udid) continue;
      if (hw.reality && hw.reality !== 'physical') continue;
      if (dev.connectionProperties?.tunnelState !== 'connected') continue;

      const model = hw.marketingName
        ? `${hw.marketingName}${hw.productType ? ` (${hw.productType})` : ''}`
        : (hw.productType ?? '');

      devices.push({ name, udid, model, state: 'connected' });
    }
    return devices;
  } catch {
    return [];
  } finally {
    if (workDir) rmSync(workDir, { recursive: true, force: true });
  }
}

export type IosSimulator = {
  name: string;
  udid: string;
  state: string;
  runtime: string;
  isIpad: boolean;
};

type SimctlDeviceEntry = {
  udid?: string;
  name?: string;
  state?: string;
  isAvailable?: boolean;
  deviceTypeIdentifier?: string;
};

/**
 * 通过 xcrun simctl 列出当前可用的 iOS/iPadOS 模拟器（已启动的排在前面）。
 */
export function listIosSimulators(): IosSimulator[] {
  try {
    const raw = execFileSync('xcrun', ['simctl', 'list', 'devices', 'available', '--json'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 8_000,
    });
    const parsed = JSON.parse(raw) as {
      devices?: Record<string, SimctlDeviceEntry[]>;
    };
    const sims: IosSimulator[] = [];
    for (const [runtime, entries] of Object.entries(parsed.devices ?? {})) {
      if (!/SimRuntime\.iOS/i.test(runtime)) continue;
      for (const dev of entries ?? []) {
        const udid = dev.udid?.trim();
        const name = dev.name?.trim();
        if (!udid || !name || dev.isAvailable === false) continue;
        sims.push({
          name,
          udid,
          state: dev.state?.trim() ?? 'Unknown',
          runtime,
          isIpad: /ipad/i.test(name) || /ipad/i.test(dev.deviceTypeIdentifier ?? ''),
        });
      }
    }
    sims.sort((a, b) => {
      const aBoot = a.state === 'Booted' ? 0 : 1;
      const bBoot = b.state === 'Booted' ? 0 : 1;
      if (aBoot !== bBoot) return aBoot - bBoot;
      return a.name.localeCompare(b.name);
    });
    return sims;
  } catch {
    return [];
  }
}

export function resolveIosSimulatorTarget(query?: string): IosSimulator | undefined {
  const sims = listIosSimulators();
  if (sims.length === 0) return undefined;
  const q = query?.trim().toLowerCase();
  if (!q) {
    return sims.find((s) => s.state === 'Booted') ?? sims[0];
  }
  return (
    sims.find((s) => s.udid.toLowerCase() === q) ??
    sims.find((s) => s.name.toLowerCase() === q) ??
    sims.find((s) => s.name.toLowerCase().includes(q))
  );
}

export type IosTargetOptions = {
  simulator?: boolean;
  device?: string;
  yes?: boolean;
};

export type IosTargetResolution = {
  expoArgs: string[];
  label: string;
  /** 是否安装到模拟器（影响 Metro 主机名） */
  isSimulator: boolean;
  /** 解析到的模拟器 UDID（若已确定） */
  simulatorUdid?: string;
};

function matchDevice(query: string, devices: IosDevice[]): IosDevice | undefined {
  const q = query.toLowerCase();
  return devices.find(
    (d) =>
      d.name.toLowerCase() === q ||
      d.udid.toLowerCase() === q ||
      d.name.toLowerCase().includes(q),
  );
}

/**
 * 为 expo run:ios 解析目标设备。
 * 有真机时默认使用 UDID 安装到真机（避免误开模拟器）。
 */
export function resolveIosRunTarget(
  baseArgs: string[],
  options?: IosTargetOptions,
): IosTargetResolution {
  if (options?.simulator) {
    const sim = resolveIosSimulatorTarget(options.device);
    if (options.device && sim) {
      return {
        expoArgs: [...baseArgs, '--device', sim.udid],
        label: `${sim.name}（模拟器 · ${sim.udid}）`,
        isSimulator: true,
        simulatorUdid: sim.udid,
      };
    }
    return {
      expoArgs: baseArgs,
      label: sim ? `模拟器（${sim.name}）` : '模拟器',
      isSimulator: true,
      ...(sim ? { simulatorUdid: sim.udid } : {}),
    };
  }

  const devices = listPhysicalIosDevices();

  if (options?.device) {
    const matched = matchDevice(options.device, devices);
    if (matched) {
      return {
        expoArgs: [...baseArgs, '--device', matched.udid],
        label: `${matched.name}（${matched.model}）`,
        isSimulator: false,
      };
    }
    const matchedSim = resolveIosSimulatorTarget(options.device);
    if (matchedSim) {
      return {
        expoArgs: [...baseArgs, '--device', matchedSim.udid],
        label: `${matchedSim.name}（模拟器 · ${matchedSim.udid}）`,
        isSimulator: true,
        simulatorUdid: matchedSim.udid,
      };
    }
    return {
      expoArgs: [...baseArgs, '--device', options.device],
      label: options.device,
      isSimulator: false,
    };
  }

  if (devices.length >= 1) {
    const d = devices[0]!;
    const extra =
      devices.length > 1 ? '（多台真机，已选第一台；可用 --device 指定）' : '';
    return {
      expoArgs: [...baseArgs, '--device', d.udid],
      label: `${d.name}（${d.model}）${extra}`,
      isSimulator: false,
    };
  }

  const sim = resolveIosSimulatorTarget();
  return {
    expoArgs: baseArgs,
    label: sim ? `模拟器（${sim.name} · 未检测到真机）` : '模拟器（未检测到真机）',
    isSimulator: true,
    ...(sim ? { simulatorUdid: sim.udid } : {}),
  };
}

/** 模拟器用 localhost；真机用局域网 IP，避免红屏 No script URL */
export function getMetroEnvForIosTarget(isSimulator: boolean): Record<string, string> {
  if (isSimulator) {
    return {
      REACT_NATIVE_PACKAGER_HOSTNAME: '127.0.0.1',
      RCT_METRO_PORT: '8081',
    };
  }

  const lanIp = getLanIPv4();
  if (lanIp) {
    return {
      REACT_NATIVE_PACKAGER_HOSTNAME: lanIp,
      RCT_METRO_PORT: '8081',
    };
  }
  return { RCT_METRO_PORT: '8081' };
}

function getLanIPv4(): string | undefined {
  const nets = networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const net of entries ?? []) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return undefined;
}

export function printIosTargetHint(resolution: IosTargetResolution): void {
  console.log(`\n📱 安装目标: ${resolution.label}`);
  if (resolution.isSimulator) {
    console.log('   真机调试: USB 连接 iPhone → 信任此电脑 → aptool dev run-ios');
    console.log('   相机/闪光灯需真机，模拟器不支持完整硬件能力。');
  } else {
    const ip = getMetroEnvForIosTarget(false).REACT_NATIVE_PACKAGER_HOSTNAME;
    if (ip) console.log(`   Metro 地址: http://${ip}:8081（请保持 Mac 与 iPhone 同一 Wi‑Fi）`);
  }
}

export const IOS_METRO_HINT =
  '若红屏 "No script URL"：等待终端出现 Bundled 后，在 App 内按 ⌘R 重载；真机请确认与 Mac 同网。';

export type AppleSiliconMacDestination = {
  supported: boolean;
  destination: string;
  reason?: string;
};

export const APPLE_SILICON_MAC_DESTINATION =
  'platform=macOS,arch=arm64,variant=Designed for [iPad,iPhone]';

/**
 * 尝试通过 `xcodebuild -showdestinations` 解析本机 Apple Silicon Mac 的稳定 `id=<UDID>`。
 * 部分 Xcode 版本直接传入含方括号和逗号的 `variant=Designed for [iPad,iPhone]` 会报参数解析错误（exit 64）。
 */
export function resolveMacDesignedDestination(workspacePath?: string): string {
  if (workspacePath) {
    try {
      const output = execSync(
        `xcodebuild -workspace "${workspacePath}" -scheme AndyPhoneTool -showdestinations`,
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      );
      const match = output.match(
        /platform:macOS,[^\n]*variant:Designed for \[iPad,iPhone\],[^\n]*id:([A-Za-z0-9-]+)/,
      );
      if (match?.[1]) {
        return `id=${match[1]}`;
      }
    } catch {
      // 忽略并回退到通用 destination 字符串
    }
  }
  return APPLE_SILICON_MAC_DESTINATION;
}

/** 检测当前宿主机是否支持 Apple Silicon Mac（Designed for iPad/iPhone）直接运行 */
export function detectAppleSiliconMacDestination(workspacePath?: string): AppleSiliconMacDestination {
  if (process.platform !== 'darwin') {
    return {
      supported: false,
      destination: APPLE_SILICON_MAC_DESTINATION,
      reason: `当前系统为 ${process.platform}，仅 Apple Silicon macOS 支持原生运行 iOS/iPadOS 应用`,
    };
  }
  if (process.arch !== 'arm64') {
    return {
      supported: false,
      destination: APPLE_SILICON_MAC_DESTINATION,
      reason: `当前 Mac 架构为 ${process.arch}，需 Apple Silicon（arm64）才能直接运行 Designed for [iPad,iPhone]`,
    };
  }
  return {
    supported: true,
    destination: resolveMacDesignedDestination(workspacePath),
  };
}
