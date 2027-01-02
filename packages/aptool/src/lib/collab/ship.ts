import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { buildAndroid, buildIos } from '../../commands/dev.js';
import { getIconJournalStatus, restorePendingIconSessions } from '../debug-icon/index.js';
import { resolveAdbBinary } from '../diag/transport.js';
import { listPhysicalIosDevices } from '../ios-devices.js';
import { withCollabLock } from './locks.js';
import { resolveCollabPaths, runGit, tryRunGit } from './paths.js';

export type ShipIosDevice = {
  udid: string;
  name: string;
  model?: string;
  productType?: string;
};

export type ShipAndroidDevice = {
  serial: string;
  model?: string;
};

export type LastReleaseRecord = {
  headOid: string;
  shippedAt: string;
  iosUdids: string[];
  androidSerials: string[];
};

export type ShipReleaseStatus = 'shipped' | 'coalesced-skip' | 'no-devices' | 'dry-run';

export type ShipReleaseOptions = {
  startDir?: string;
  remote?: string;
  minCommit?: string;
  yes?: boolean;
  iconNote?: string;
  dryRun?: boolean;
  waitTimeoutMs?: number;
  listIosDevices?: () => Promise<ShipIosDevice[]> | ShipIosDevice[];
  listAndroidDevices?: () => Promise<ShipAndroidDevice[]> | ShipAndroidDevice[];
  buildIosRelease?: (opts: {
    anchorRoot: string;
    device: ShipIosDevice;
    iconNote?: string;
  }) => Promise<string | void> | string | void;
  installIosApp?: (opts: {
    anchorRoot: string;
    device: ShipIosDevice;
    appPath: string;
  }) => Promise<void> | void;
  buildAndroidRelease?: (opts: {
    anchorRoot: string;
    iconNote?: string;
  }) => Promise<string | void> | string | void;
  installAndroidApk?: (opts: {
    anchorRoot: string;
    device: ShipAndroidDevice;
    apkPath: string;
  }) => Promise<void> | void;
};

export type ShipReleaseResult = {
  status: ShipReleaseStatus;
  headOid: string;
  iosDevices: ShipIosDevice[];
  androidDevices: ShipAndroidDevice[];
  installedIos: string[];
  installedAndroid: string[];
  lastReleaseFile: string;
};

function listPhysicalAndroidDevicesDefault(): ShipAndroidDevice[] {
  try {
    const adbPath = resolveAdbBinary();
    const out = execFileSync(adbPath, ['devices', '-l'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const devices: ShipAndroidDevice[] = [];
    for (const line of out.split(/\r?\n/).slice(1)) {
      const trimmed = line.trim();
      if (!trimmed || !/\bdevice\b/.test(trimmed)) continue;
      const serial = trimmed.split(/\s+/)[0];
      if (!serial || serial.startsWith('emulator-')) continue;
      const modelMatch = trimmed.match(/model:([^\s]+)/);
      devices.push({ serial, model: modelMatch?.[1] ?? serial });
    }
    return devices;
  } catch {
    return [];
  }
}

function findLatestDerivedIosReleaseApp(): string | null {
  const derivedRoot = join(homedir(), 'Library', 'Developer', 'Xcode', 'DerivedData');
  if (!existsSync(derivedRoot)) return null;

  const candidates: Array<{ path: string; mtimeMs: number }> = [];
  for (const entry of readdirSync(derivedRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('AndyPhoneTool-')) continue;
    const appPath = join(
      derivedRoot,
      entry.name,
      'Build',
      'Products',
      'Release-iphoneos',
      'AndyPhoneTool.app',
    );
    if (!existsSync(appPath)) continue;
    try {
      candidates.push({ path: appPath, mtimeMs: statSync(appPath).mtimeMs });
    } catch {
      // ignore stat race
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0]?.path ?? null;
}

function readLastReleaseRecord(filePath: string): LastReleaseRecord | null {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as LastReleaseRecord;
  } catch {
    return null;
  }
}

async function withAnchorRootEnv<T>(anchorRoot: string, fn: () => Promise<T>): Promise<T> {
  const prevRoot = process.env.APTOOL_ROOT;
  process.env.APTOOL_ROOT = anchorRoot;
  try {
    return await fn();
  } finally {
    if (prevRoot === undefined) {
      delete process.env.APTOOL_ROOT;
    } else {
      process.env.APTOOL_ROOT = prevRoot;
    }
  }
}

export async function shipRelease(opts: ShipReleaseOptions = {}): Promise<ShipReleaseResult> {
  const paths = resolveCollabPaths(opts.startDir);
  mkdirSync(paths.locksDir, { recursive: true });

  return withCollabLock(
    paths.locksDir,
    'release',
    async () => {
      restorePendingIconSessions(paths.anchorRoot);

      const branch = tryRunGit(paths.anchorRoot, ['symbolic-ref', '--short', '-q', 'HEAD'])?.trim();
      if (branch !== 'main') {
        throw new Error(`主工作区当前分支为 ${branch ?? 'detached HEAD'}，必须在 clean main 上执行 slot ship`);
      }

      const dirtyStatus = runGit(paths.anchorRoot, ['status', '--porcelain']).trim();
      if (dirtyStatus) {
        throw new Error('主工作区存在未提交改动（dirty），拒绝执行 slot ship');
      }

      const remote = opts.remote?.trim() || 'origin';
      const hasRemote = tryRunGit(paths.anchorRoot, ['remote', 'get-url', remote]) !== null;
      if (hasRemote) {
        runGit(paths.anchorRoot, ['fetch', remote, 'main']);
        runGit(paths.anchorRoot, ['merge', '--ff-only', `${remote}/main`]);
      }

      const anchorHead = runGit(paths.anchorRoot, ['rev-parse', 'HEAD']).trim();
      if (opts.minCommit?.trim()) {
        const isAncestor =
          tryRunGit(paths.anchorRoot, ['merge-base', '--is-ancestor', opts.minCommit.trim(), anchorHead]) !==
          null;
        if (!isAncestor) {
          throw new Error(
            `主线当前提交 (${anchorHead}) 尚未包含要求的最早提交 (${opts.minCommit.trim()})`,
          );
        }
      }

      const iosDevices = opts.listIosDevices
        ? await opts.listIosDevices()
        : listPhysicalIosDevices().map((d) => ({ udid: d.udid, name: d.name, model: d.model }));
      const androidDevices = opts.listAndroidDevices
        ? await opts.listAndroidDevices()
        : listPhysicalAndroidDevicesDefault();

      if (iosDevices.length === 0 && androidDevices.length === 0) {
        return {
          status: 'no-devices',
          headOid: anchorHead,
          iosDevices: [],
          androidDevices: [],
          installedIos: [],
          installedAndroid: [],
          lastReleaseFile: paths.lastReleaseFile,
        };
      }

      const previousRecord = readLastReleaseRecord(paths.lastReleaseFile);
      if (previousRecord && previousRecord.headOid === anchorHead) {
        const iosCovered = iosDevices.every((d) => previousRecord.iosUdids.includes(d.udid));
        const androidCovered = androidDevices.every((d) =>
          previousRecord.androidSerials.includes(d.serial),
        );
        if (iosCovered && androidCovered) {
          return {
            status: 'coalesced-skip',
            headOid: anchorHead,
            iosDevices,
            androidDevices,
            installedIos: [],
            installedAndroid: [],
            lastReleaseFile: paths.lastReleaseFile,
          };
        }
      }

      if (opts.dryRun) {
        return {
          status: 'dry-run',
          headOid: anchorHead,
          iosDevices,
          androidDevices,
          installedIos: [],
          installedAndroid: [],
          lastReleaseFile: paths.lastReleaseFile,
        };
      }

      const installedIos: string[] = [];
      const installedAndroid: string[] = [];

      if (iosDevices.length > 0) {
        const firstIos = iosDevices[0]!;
        let builtAppPath: string | null = null;

        if (opts.buildIosRelease) {
          const customPath = await opts.buildIosRelease({
            anchorRoot: paths.anchorRoot,
            device: firstIos,
            iconNote: opts.iconNote,
          });
          if (typeof customPath === 'string' && customPath.trim()) {
            builtAppPath = customPath.trim();
          }
        } else {
          await withAnchorRootEnv(paths.anchorRoot, () =>
            buildIos('release', {
              device: firstIos.udid,
              yes: opts.yes ?? true,
              iconNote: opts.iconNote,
            }),
          );
          builtAppPath = findLatestDerivedIosReleaseApp();
        }
        installedIos.push(firstIos.udid);

        for (const extraIos of iosDevices.slice(1)) {
          let installedViaReuse = false;
          if (opts.installIosApp && builtAppPath) {
            try {
              await opts.installIosApp({
                anchorRoot: paths.anchorRoot,
                device: extraIos,
                appPath: builtAppPath,
              });
              installedViaReuse = true;
            } catch {
              installedViaReuse = false;
            }
          } else if (builtAppPath && existsSync(builtAppPath)) {
            try {
              execFileSync(
                'xcrun',
                ['devicectl', 'device', 'install', 'app', '--device', extraIos.udid, builtAppPath],
                { stdio: 'inherit' },
              );
              installedViaReuse = true;
            } catch {
              installedViaReuse = false;
            }
          }

          if (!installedViaReuse) {
            if (opts.buildIosRelease) {
              await opts.buildIosRelease({
                anchorRoot: paths.anchorRoot,
                device: extraIos,
                iconNote: opts.iconNote,
              });
            } else {
              await withAnchorRootEnv(paths.anchorRoot, () =>
                buildIos('release', {
                  device: extraIos.udid,
                  yes: opts.yes ?? true,
                  iconNote: opts.iconNote,
                }),
              );
            }
          }
          installedIos.push(extraIos.udid);
        }
      }

      if (androidDevices.length > 0) {
        let apkPath = join(
          paths.anchorRoot,
          'android',
          'app',
          'build',
          'outputs',
          'apk',
          'release',
          'app-release.apk',
        );

        if (opts.buildAndroidRelease) {
          const customApk = await opts.buildAndroidRelease({
            anchorRoot: paths.anchorRoot,
            iconNote: opts.iconNote,
          });
          if (typeof customApk === 'string' && customApk.trim()) {
            apkPath = customApk.trim();
          }
        } else {
          await withAnchorRootEnv(paths.anchorRoot, () =>
            buildAndroid('release', { iconNote: opts.iconNote }),
          );
        }

        const adbPath = resolveAdbBinary();
        for (const androidDev of androidDevices) {
          if (opts.installAndroidApk) {
            await opts.installAndroidApk({
              anchorRoot: paths.anchorRoot,
              device: androidDev,
              apkPath,
            });
          } else {
            execFileSync(adbPath, ['-s', androidDev.serial, 'install', '-r', apkPath], {
              stdio: 'inherit',
            });
          }
          installedAndroid.push(androidDev.serial);
        }
      }

      // Post-build hygiene verification before persisting last-release.json
      const postDirty = runGit(paths.anchorRoot, ['status', '--porcelain']).trim();
      const pendingIcons = getIconJournalStatus(paths.anchorRoot);
      if (postDirty || pendingIcons.length > 0) {
        throw new Error(
          `发包后主工作区未恢复干净（dirty=${Boolean(postDirty)}, iconJournal=${pendingIcons.length}），拒绝更新 last-release.json`,
        );
      }

      const mergedIosUdids = Array.from(
        new Set([
          ...(previousRecord?.headOid === anchorHead ? previousRecord.iosUdids : []),
          ...installedIos,
        ]),
      );
      const mergedAndroidSerials = Array.from(
        new Set([
          ...(previousRecord?.headOid === anchorHead ? previousRecord.androidSerials : []),
          ...installedAndroid,
        ]),
      );

      const record: LastReleaseRecord = {
        headOid: anchorHead,
        shippedAt: new Date().toISOString(),
        iosUdids: mergedIosUdids,
        androidSerials: mergedAndroidSerials,
      };
      mkdirSync(dirname(paths.lastReleaseFile), { recursive: true });
      writeFileSync(paths.lastReleaseFile, `${JSON.stringify(record, null, 2)}\n`, 'utf8');

      return {
        status: 'shipped',
        headOid: anchorHead,
        iosDevices,
        androidDevices,
        installedIos,
        installedAndroid,
        lastReleaseFile: paths.lastReleaseFile,
      };
    },
    {
      purpose: 'ship-release',
      waitTimeoutMs: opts.waitTimeoutMs,
    },
  );
}
