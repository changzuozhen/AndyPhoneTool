/**
 * NIMA 引擎偏好与沙盒模型文件管理（Expo SDK v58 File/Directory API + AsyncStorage）：
 * - 模型存放于 `Paths.document/nima-models/`，Web 端安全降级为不可用；
 * - 下载时强制 HTTPS（禁私网/localhost）+ 强制 64 位 SHA-256 校验，先落 `.tmp`，不匹配立刻删除并报错；
 * - 本地导入时若提供期望 SHA-256（或清单已配置）则严格校验，不匹配立刻删除 `.tmp` 并报错；
 * - iOS `.mlmodel` 校验后经原生 `compileNimaModelAsync` 编译为 `.mlmodelc` 后再移除临时源文件；
 * - 隐私红线：日志与 sidecar 均严禁记录下载 URL、本地文件路径、文件名或 Token。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import ImageQualityAnalyzer from 'image-quality-analyzer';
import { Platform } from 'react-native';

import { logActionEvent, logLifecycleEvent } from '@/lib/diagnostics/appLogger';

import {
  NIMA_MODELS_DIR_NAME,
  NIMA_MODELS_META_FILE_NAME,
  QUALITY_ENGINE_PREF_KEY,
  createEmptyNimaModelsStatus,
  getNimaModelSpec,
  isNimaModelPairReady,
  normalizeSha256Hex,
  sanitizeQualityEngineMode,
  validateNimaModelDownloadUrl,
  verifySha256Match,
  type NimaModelFileStatus,
  type NimaModelKind,
  type NimaModelPlatform,
  type NimaModelsStatus,
} from './nimaModelPolicy';
import type { QualityEngineMode } from './qualityScoring';

interface StoredModelMetaEntry {
  sha256?: string;
  source?: 'download' | 'import' | 'unknown';
  updatedAt?: number;
}

type StoredModelsMeta = Partial<Record<NimaModelKind, StoredModelMetaEntry>>;

const engineListeners = new Set<(mode: QualityEngineMode) => void>();
const statusListeners = new Set<(status: NimaModelsStatus) => void>();

function notifyEngineListeners(mode: QualityEngineMode): void {
  for (const listener of engineListeners) {
    try {
      listener(mode);
    } catch {
      // 忽略订阅者异常
    }
  }
}

function notifyStatusListeners(status: NimaModelsStatus): void {
  for (const listener of statusListeners) {
    try {
      listener(status);
    } catch {
      // 忽略订阅者异常
    }
  }
}

export function getNimaPlatformKey(): NimaModelPlatform {
  return Platform.OS === 'ios' ? 'ios' : 'android';
}

export function isNimaSandboxSupported(): boolean {
  return Platform.OS === 'ios' || Platform.OS === 'android';
}

function getModelsDirectory(): Directory {
  return new Directory(Paths.document, NIMA_MODELS_DIR_NAME);
}

function getMetaFile(): File {
  return new File(getModelsDirectory(), NIMA_MODELS_META_FILE_NAME);
}

function ensureModelsDirSync(): Directory {
  const dir = getModelsDirectory();
  if (!dir.exists) {
    dir.create({ idempotent: true, intermediates: true });
  }
  return dir;
}

function deleteEntrySafely(entry: File | Directory): void {
  try {
    if (entry.exists) {
      entry.delete();
    }
  } catch {
    // 忽略删除异常
  }
}

function computeDirectorySizeSync(dir: Directory): number {
  let total = 0;
  try {
    if (!dir.exists) return 0;
    const entries = dir.list();
    for (const item of entries) {
      if (item instanceof Directory) {
        total += computeDirectorySizeSync(item);
      } else {
        const size = item.size;
        if (typeof size === 'number' && Number.isFinite(size) && size > 0) {
          total += Math.floor(size);
        }
      }
    }
  } catch {
    return total;
  }
  return total;
}

function readStoredMetaSync(): StoredModelsMeta {
  if (!isNimaSandboxSupported()) return {};
  try {
    const file = getMetaFile();
    if (!file.exists) return {};
    const raw = JSON.parse(file.textSync()) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const obj = raw as Record<string, unknown>;
    const out: StoredModelsMeta = {};
    for (const kind of ['technical', 'aesthetic'] as const) {
      const entry = obj[kind];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const e = entry as Record<string, unknown>;
      const sha = typeof e.sha256 === 'string' ? normalizeSha256Hex(e.sha256) ?? undefined : undefined;
      const source =
        e.source === 'download' || e.source === 'import' ? e.source : 'unknown';
      const updatedAt =
        typeof e.updatedAt === 'number' && Number.isFinite(e.updatedAt) && e.updatedAt > 0
          ? Math.floor(e.updatedAt)
          : undefined;
      out[kind] = { sha256: sha, source, updatedAt };
    }
    return out;
  } catch {
    return {};
  }
}

function writeStoredMetaSync(meta: StoredModelsMeta): void {
  if (!isNimaSandboxSupported()) return;
  try {
    const dir = ensureModelsDirSync();
    const tmp = new File(dir, `${NIMA_MODELS_META_FILE_NAME}.tmp`);
    const target = new File(dir, NIMA_MODELS_META_FILE_NAME);
    tmp.create({ intermediates: true, overwrite: true });
    tmp.writeSync(JSON.stringify(meta));
    tmp.moveSync(target, { overwrite: true });
  } catch {
    deleteEntrySafely(new File(getModelsDirectory(), `${NIMA_MODELS_META_FILE_NAME}.tmp`));
  }
}

function inspectSingleModelSync(
  dir: Directory,
  kind: NimaModelKind,
  meta: StoredModelsMeta,
): NimaModelFileStatus {
  const platform = getNimaPlatformKey();
  const spec = getNimaModelSpec(platform, kind);
  const entryMeta = meta[kind];

  if (platform === 'ios' && spec.compiledDirName) {
    const compiledDir = new Directory(dir, spec.compiledDirName);
    if (compiledDir.exists) {
      return {
        kind,
        present: true,
        compiled: true,
        sizeBytes: computeDirectorySizeSync(compiledDir),
        sha256: entryMeta?.sha256,
        source: entryMeta?.source,
        updatedAt: entryMeta?.updatedAt,
      };
    }
  }

  const rawFile = new File(dir, spec.filename);
  if (rawFile.exists) {
    const size =
      typeof rawFile.size === 'number' && Number.isFinite(rawFile.size) && rawFile.size > 0
        ? Math.floor(rawFile.size)
        : 0;
    return {
      kind,
      present: true,
      compiled: platform === 'android',
      sizeBytes: size,
      sha256: entryMeta?.sha256,
      source: entryMeta?.source,
      updatedAt: entryMeta?.updatedAt,
    };
  }

  return {
    kind,
    present: false,
    compiled: false,
    sizeBytes: 0,
  };
}

export async function loadQualityEnginePref(): Promise<QualityEngineMode> {
  try {
    const raw = await AsyncStorage.getItem(QUALITY_ENGINE_PREF_KEY);
    return sanitizeQualityEngineMode(raw);
  } catch {
    return 'system';
  }
}

export async function saveQualityEnginePref(
  mode: QualityEngineMode,
): Promise<QualityEngineMode> {
  const sanitized = sanitizeQualityEngineMode(mode);
  await AsyncStorage.setItem(QUALITY_ENGINE_PREF_KEY, sanitized);
  notifyEngineListeners(sanitized);
  logActionEvent('cull.quality.engine_changed', '切换智能初筛引擎偏好', {
    meta: { engine: sanitized },
  });
  return sanitized;
}

export function subscribeQualityEnginePref(
  listener: (mode: QualityEngineMode) => void,
): () => void {
  engineListeners.add(listener);
  return () => {
    engineListeners.delete(listener);
  };
}

export function subscribeNimaModelsStatus(
  listener: (status: NimaModelsStatus) => void,
): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

export async function inspectNimaModelsStatus(): Promise<NimaModelsStatus> {
  if (!isNimaSandboxSupported()) {
    return createEmptyNimaModelsStatus(false);
  }

  try {
    const dir = getModelsDirectory();
    if (!dir.exists) {
      return createEmptyNimaModelsStatus(true);
    }

    const meta = readStoredMetaSync();
    const technical = inspectSingleModelSync(dir, 'technical', meta);
    const aesthetic = inspectSingleModelSync(dir, 'aesthetic', meta);
    const totalBytes = technical.sizeBytes + aesthetic.sizeBytes;
    const ready = isNimaModelPairReady({ technical, aesthetic });

    return {
      platformSupported: true,
      directoryExists: true,
      technical,
      aesthetic,
      totalBytes,
      ready,
    };
  } catch {
    return createEmptyNimaModelsStatus(true);
  }
}

async function verifyAndFinalizeTempModel(options: {
  kind: NimaModelKind;
  tmpFile: File;
  expectedSha256?: string;
  requireSha256: boolean;
  source: 'download' | 'import';
}): Promise<NimaModelFileStatus> {
  const { kind, tmpFile, expectedSha256, requireSha256, source } = options;
  const platform = getNimaPlatformKey();
  const spec = getNimaModelSpec(platform, kind);

  const normalizedExpected = expectedSha256?.trim()
    ? normalizeSha256Hex(expectedSha256)
    : spec.sha256
      ? normalizeSha256Hex(spec.sha256)
      : null;

  if (requireSha256 && !normalizedExpected) {
    deleteEntrySafely(tmpFile);
    throw new Error('请填写有效的 64 位十六进制期望 SHA-256 摘要后再下载');
  }
  if (expectedSha256?.trim() && !normalizedExpected) {
    deleteEntrySafely(tmpFile);
    throw new Error('期望 SHA-256 格式无效，需为 64 位十六进制字符');
  }

  let actualSha256: string;
  try {
    actualSha256 = await ImageQualityAnalyzer.computeFileSha256Async(tmpFile.uri);
  } catch (err) {
    deleteEntrySafely(tmpFile);
    throw err instanceof Error ? err : new Error('计算模型 SHA-256 失败，已删除临时文件');
  }

  if (normalizedExpected && !verifySha256Match(actualSha256, normalizedExpected)) {
    deleteEntrySafely(tmpFile);
    logLifecycleEvent('nima_model_sha256_mismatch', `NIMA 模型 SHA-256 校验失败（kind=${kind}）`);
    throw new Error('SHA-256 校验不匹配，已立即删除临时文件');
  }

  const dir = ensureModelsDirSync();
  const now = Date.now();

  if (platform === 'ios' && spec.compiledDirName) {
    const targetCompiled = new Directory(dir, spec.compiledDirName);
    const prevRawFile = new File(dir, spec.filename);
    try {
      await ImageQualityAnalyzer.compileNimaModelAsync(tmpFile.uri, targetCompiled.uri);
    } catch (err) {
      deleteEntrySafely(tmpFile);
      const msg =
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : 'CoreML 模型编译校验失败，请确认文件为有效 .mlmodel';
      throw new Error(msg);
    }
    deleteEntrySafely(tmpFile);
    deleteEntrySafely(prevRawFile);
  } else {
    const targetFile = new File(dir, spec.filename);
    try {
      tmpFile.moveSync(targetFile, { overwrite: true });
    } catch {
      deleteEntrySafely(tmpFile);
      throw new Error('保存模型文件到沙盒失败，已清理临时文件');
    }
  }

  const meta = readStoredMetaSync();
  meta[kind] = {
    sha256: normalizeSha256Hex(actualSha256) ?? undefined,
    source,
    updatedAt: now,
  };
  writeStoredMetaSync(meta);
  ImageQualityAnalyzer.invalidateNimaCache();

  const nextStatus = await inspectNimaModelsStatus();
  notifyStatusListeners(nextStatus);

  logActionEvent('cull.quality.nima_model_installed', '已安装 NIMA 模型文件', {
    meta: {
      kind,
      source,
      verified: Boolean(normalizedExpected),
      bytes: nextStatus[kind].sizeBytes,
    },
  });

  return nextStatus[kind];
}

export async function downloadNimaModel(options: {
  kind: NimaModelKind;
  url?: string;
  expectedSha256?: string;
  onProgress?: (writtenBytes: number, totalBytes: number) => void;
  signal?: AbortSignal;
}): Promise<NimaModelFileStatus> {
  if (!isNimaSandboxSupported()) {
    throw new Error('当前平台不支持下载 NIMA 模型');
  }

  const platform = getNimaPlatformKey();
  const spec = getNimaModelSpec(platform, options.kind);
  const rawUrl = (options.url ?? spec.downloadUrl).trim();
  const urlCheck = validateNimaModelDownloadUrl(rawUrl);
  if (!urlCheck.ok) {
    throw new Error(urlCheck.error);
  }

  const expectedRaw = (options.expectedSha256 ?? spec.sha256).trim();
  if (!normalizeSha256Hex(expectedRaw)) {
    throw new Error('下载前必须提供有效的 64 位 SHA-256 校验摘要');
  }

  const dir = ensureModelsDirSync();
  const tmpFile = new File(dir, `${spec.filename}.tmp`);
  deleteEntrySafely(tmpFile);

  try {
    await File.downloadFileAsync(urlCheck.url, tmpFile, {
      idempotent: true,
      signal: options.signal,
      onProgress: options.onProgress
        ? ({ bytesWritten, totalBytes }) => options.onProgress?.(bytesWritten, totalBytes)
        : undefined,
    });
  } catch (err) {
    deleteEntrySafely(tmpFile);
    throw err instanceof Error ? err : new Error('下载模型文件失败，请检查网络连接');
  }

  return verifyAndFinalizeTempModel({
    kind: options.kind,
    tmpFile,
    expectedSha256: expectedRaw,
    requireSha256: true,
    source: 'download',
  });
}

export async function importNimaModelFromFile(options: {
  kind: NimaModelKind;
  expectedSha256?: string;
}): Promise<NimaModelFileStatus | null> {
  if (!isNimaSandboxSupported()) {
    throw new Error('当前平台不支持导入 NIMA 模型');
  }

  const expectedRaw = options.expectedSha256?.trim() ?? '';
  if (expectedRaw && !normalizeSha256Hex(expectedRaw)) {
    throw new Error('期望 SHA-256 格式无效，需为 64 位十六进制字符');
  }

  const picked = await DocumentPicker.getDocumentAsync({
    type: '*/*',
    copyToCacheDirectory: true,
    multiple: false,
  });

  if (picked.canceled || !picked.assets || picked.assets.length === 0) {
    return null;
  }

  const asset = picked.assets[0];
  if (!asset?.uri) {
    throw new Error('未能读取所选文件');
  }

  const platform = getNimaPlatformKey();
  const spec = getNimaModelSpec(platform, options.kind);
  const dir = ensureModelsDirSync();
  const tmpFile = new File(dir, `${spec.filename}.tmp`);
  deleteEntrySafely(tmpFile);

  const srcFile = new File(asset.uri);
  try {
    srcFile.copySync(tmpFile);
  } catch {
    deleteEntrySafely(tmpFile);
    throw new Error('复制模型文件到沙盒失败');
  }

  return verifyAndFinalizeTempModel({
    kind: options.kind,
    tmpFile,
    expectedSha256: expectedRaw || undefined,
    requireSha256: false,
    source: 'import',
  });
}

export async function deleteNimaModels(): Promise<{ removedBytes: number }> {
  if (!isNimaSandboxSupported()) {
    return { removedBytes: 0 };
  }

  const dir = getModelsDirectory();
  if (!dir.exists) {
    ImageQualityAnalyzer.invalidateNimaCache();
    notifyStatusListeners(createEmptyNimaModelsStatus(true));
    return { removedBytes: 0 };
  }

  const removedBytes = computeDirectorySizeSync(dir);
  deleteEntrySafely(dir);
  ImageQualityAnalyzer.invalidateNimaCache();

  const emptyStatus = createEmptyNimaModelsStatus(true);
  notifyStatusListeners(emptyStatus);

  logActionEvent('cull.quality.nima_models_deleted', '已删除沙盒内 NIMA 模型文件', {
    meta: { removedBytes },
  });

  return { removedBytes };
}
