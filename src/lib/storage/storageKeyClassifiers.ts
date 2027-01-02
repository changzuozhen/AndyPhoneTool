/**
 * AsyncStorage 已知键穷尽分类与强脱敏摘要注册表。
 * 约束：零 React Native / expo-* 运行时依赖，零无扩展名相对运行时导入（仅 import type），
 *       供 `storagePolicy.ts` 与 `node --test` 直接共用。
 */
import { ASYNC_STORAGE_KEYS, type KnownAsyncStorageKey } from '../../constants/storageKeys.ts';
import type { AsyncStorageKeyReport, StorageCachePolicyPrefs } from './storageTypes';

export function measureUtf8Bytes(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else bytes += 3;
  }
  return bytes;
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parseJsonSafe(rawValue: string | null): { ok: boolean; value: unknown } {
  if (rawValue === null) return { ok: true, value: null };
  try {
    return { ok: true, value: JSON.parse(rawValue) as unknown };
  } catch {
    return { ok: false, value: null };
  }
}

export function countNestedRecordEntries(value: unknown): { outerCount: number; innerCount: number } {
  if (!isPlainRecord(value)) return { outerCount: 0, innerCount: 0 };
  const outerEntries = Object.entries(value);
  let innerCount = 0;
  for (const [, bucket] of outerEntries) {
    if (isPlainRecord(bucket)) innerCount += Object.keys(bucket).length;
  }
  return { outerCount: outerEntries.length, innerCount };
}

export interface ClassifierDeps {
  sanitizeStorageCachePolicy: (raw: unknown) => StorageCachePolicyPrefs;
}

export type KnownKeyClassifier = (
  rawValue: string | null,
  bytes: number,
  deps: ClassifierDeps,
) => Omit<AsyncStorageKeyReport, 'key'>;

const countArrayOrRecord = (value: unknown): number =>
  Array.isArray(value) ? value.length : isPlainRecord(value) ? Object.keys(value).length : 0;

/**
 * 编译期穷尽注册表：新增任何 `KnownAsyncStorageKey`（src/constants/storageKeys.ts）时，
 * TypeScript 会强制要求在此补充脱敏分类器，从根源杜绝活跃业务键落入 `unknown_residue` 被 L3 误删。
 */
export const KNOWN_ASYNC_KEY_CLASSIFIERS: Record<KnownAsyncStorageKey, KnownKeyClassifier> = {
  [ASYNC_STORAGE_KEYS.LOCAL_PENDING_V2]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = isPlainRecord(parsed.value) ? Object.keys(parsed.value).length : 0;
    return {
      title: '本机相册待结算草稿',
      moduleLabel: '相册整理',
      category: 'protected_drafts',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 条本机待结算变更` : 'JSON 解析异常，请勿盲目清空',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '含未提交的本机相册操作草稿，L1–L3 强制保护',
    };
  },

  [ASYNC_STORAGE_KEYS.SYNO_PENDING_V2]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const { outerCount, innerCount } = countNestedRecordEntries(parsed.value);
    return {
      title: 'NAS 待上云星标草稿',
      moduleLabel: '相册整理',
      category: 'protected_drafts',
      bytes,
      itemCount: parsed.ok ? innerCount : null,
      summaryText: parsed.ok
        ? `${outerCount} 个会话源，共 ${innerCount} 条待上云变更`
        : 'JSON 解析异常，请勿盲目清空',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '含未同步至 NAS 的星标/评分草稿，L1–L3 强制保护',
    };
  },

  [ASYNC_STORAGE_KEYS.SYNO_PENDING_TOMBSTONES_V1]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const { outerCount, innerCount } = countNestedRecordEntries(parsed.value);
    const flatCount = innerCount > 0 ? innerCount : countArrayOrRecord(parsed.value);
    return {
      title: 'NAS 待同步草稿撤标墓碑',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? flatCount : null,
      summaryText: parsed.ok
        ? outerCount > 0
          ? `${outerCount} 个会话源，共 ${flatCount} 条防复活撤标记录`
          : `${flatCount} 条防复活撤标记录`
        : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '防止多端云同步时已撤销的星标草稿被旧分片重新覆盖',
    };
  },

  [ASYNC_STORAGE_KEYS.LOCAL_REVIEWED_V2]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = isPlainRecord(parsed.value) ? Object.keys(parsed.value).length : 0;
    return {
      title: '本机相册已审历史 (v2)',
      moduleLabel: '相册整理',
      category: 'cull_history',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 条本机已审记录` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: true,
    };
  },

  [ASYNC_STORAGE_KEYS.LEGACY_REVIEWED_V1]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = isPlainRecord(parsed.value) ? Object.keys(parsed.value).length : 0;
    return {
      title: '旧版已审历史 (v1)',
      moduleLabel: '相册整理',
      category: 'cull_history',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 条旧版历史记录` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: true,
    };
  },

  [ASYNC_STORAGE_KEYS.RESUME_BOOKMARKS_V1]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = isPlainRecord(parsed.value) ? Object.keys(parsed.value).length : 0;
    return {
      title: '相册续审断点书签',
      moduleLabel: '相册整理',
      category: 'cull_history',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 条续审断点书签` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: true,
    };
  },

  [ASYNC_STORAGE_KEYS.RECENT_NAS_SCOPES_V1]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = Array.isArray(parsed.value) ? parsed.value.length : 0;
    return {
      title: '最近浏览的 NAS 范围',
      moduleLabel: '相册整理',
      category: 'cull_history',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 条最近范围记录（已脱敏）` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: true,
    };
  },

  [ASYNC_STORAGE_KEYS.PREFS_V1]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const gestureLabel =
      obj?.gestureMode === 'phoom_up' ? '上滑模式' : obj?.gestureMode === 'four_way' ? '四向手势' : '默认';
    const sortLabel =
      obj?.sortOrder === 'oldest' ? '最旧优先' : obj?.sortOrder === 'newest' ? '最新优先' : '默认';
    const autoSyncLabel =
      typeof obj?.autoSyncNasRatings === 'boolean' ? (obj.autoSyncNasRatings ? '开' : '关') : '默认';
    const hasSession = isPlainRecord(obj?.lastSession);
    return {
      title: '相册整理偏好与上下文',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: obj ? Object.keys(obj).length : null,
      summaryText: parsed.ok
        ? `手势: ${gestureLabel} · 排序: ${sortLabel} · 自动上云: ${autoSyncLabel} · 含会话源: ${hasSession ? '是' : '否'}`
        : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '保留审片手势、排序与当前会话上下文',
    };
  },

  [ASYNC_STORAGE_KEYS.CAMERA_PRESETS_V1]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = Array.isArray(parsed.value) ? parsed.value.length : 0;
    return {
      title: '相机机型筛选预设',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 组相机预设` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '用户自定义相机筛选预设',
    };
  },

  [ASYNC_STORAGE_KEYS.CAMERA_PRESET_TOMBSTONES_V1]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = countArrayOrRecord(parsed.value);
    return {
      title: '相机预设删除同步墓碑',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 条已删预设同步墓碑` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '防止多端同步时已删除的相机预设被远端旧分片复活',
    };
  },

  [ASYNC_STORAGE_KEYS.CAPSULES_V1]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = Array.isArray(parsed.value) ? parsed.value.length : 0;
    return {
      title: '快捷筛选胶囊',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 个快捷筛选胶囊` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '用户自定义快捷筛选配置',
    };
  },

  [ASYNC_STORAGE_KEYS.TIME_ANCHOR_CONFIG_V1]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const anchorCount = Array.isArray(obj?.anchors) ? obj.anchors.length : 0;
    const modeLabel =
      obj?.displayMode === 'anchor_age'
        ? '相对时长/月龄'
        : obj?.displayMode === 'date_only'
          ? '仅拍摄日期'
          : '双显或默认';
    return {
      title: '时间锚点与纪念日基准',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? anchorCount : null,
      summaryText: parsed.ok ? `${anchorCount} 个时间基准锚点（已脱敏） · 显示: ${modeLabel}` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '用户配置的纪念日/成长时间基准锚点，L1–L3 强制保护',
    };
  },

  [ASYNC_STORAGE_KEYS.QUALITY_SCAN_CHECKPOINT]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = isPlainRecord(parsed.value) ? Object.keys(parsed.value).length : 0;
    return {
      title: '智能初筛扫描断点',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 个范围初筛续扫断点（已脱敏）` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '保留大相册智能质量初筛的分批续扫进度',
    };
  },

  [ASYNC_STORAGE_KEYS.QUALITY_FALSE_POSITIVE]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = countArrayOrRecord(parsed.value);
    return {
      title: '智能初筛误报白名单',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `已排除 ${count} 张人工确认非废片照片` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '用户手动排除的初筛误报白名单，避免重复提示疑点',
    };
  },

  [ASYNC_STORAGE_KEYS.QUALITY_ENGINE_PREF]: (rawValue, bytes) => {
    const clean = rawValue?.trim() ?? '';
    const healthy = rawValue === null || clean === 'system' || clean === 'nima' || clean === 'hybrid';
    const engineLabel =
      clean === 'nima' ? 'CoreML NIMA 美学模型' : clean === 'hybrid' ? '混合双引擎' : '系统原生视觉';
    return {
      title: '智能初筛评分引擎偏好',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: null,
      summaryText: healthy ? `当前引擎: ${engineLabel}` : '引擎枚举值格式异常',
      parseHealthy: healthy,
      canClearInL3: false,
      protectedReason: '智能初筛质量评分引擎选择偏好',
    };
  },

  [ASYNC_STORAGE_KEYS.SYNC_DEVICE_IDENTITY]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const hasDeviceId = typeof obj?.deviceId === 'string' && obj.deviceId.trim().length > 0;
    const hasLabel = typeof obj?.deviceLabel === 'string' && obj.deviceLabel.trim().length > 0;
    return {
      title: '多端同步设备标识',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: obj ? Object.keys(obj).length : null,
      summaryText: parsed.ok
        ? `设备 ID 已配置: ${hasDeviceId ? '是' : '否'} · 标签已配置: ${hasLabel ? '是' : '否'}`
        : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '标识本机在 NAS 多端同步目录中的分片文件名，避免产生孤儿分片',
    };
  },

  [ASYNC_STORAGE_KEYS.SYNC_PREFS_META_V1]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = isPlainRecord(parsed.value) ? Object.keys(parsed.value).length : 0;
    return {
      title: '多端偏好同步版本元数据',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 个同步配置域时间戳记录` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '维护多设备偏好 LWW（最后写入胜出）合并时间戳，防止旧配置回滚',
    };
  },

  [ASYNC_STORAGE_KEYS.PIN_EXIF_HUD]: (rawValue, bytes) => {
    const healthy = rawValue === null || rawValue === '1' || rawValue === '0';
    return {
      title: 'EXIF 悬浮信息常驻开关',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: null,
      summaryText: !healthy ? '开关值格式异常' : rawValue === '1' ? '常驻显示: 开' : '常驻显示: 关',
      parseHealthy: healthy,
      canClearInL3: false,
      protectedReason: '界面显示偏好',
    };
  },

  [ASYNC_STORAGE_KEYS.DECK_DISPLAY_CONFIG]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const presetLabel =
      obj?.presetId === 'immersive'
        ? '沉浸看图'
        : obj?.presetId === 'professional'
          ? '专业全显'
          : obj?.presetId === 'custom'
            ? '自定义'
            : obj?.presetId === 'balanced'
              ? '均衡审片'
              : '默认';
    const widthLabel =
      obj?.stageWidthMode === 'framed' ? '卡片留边' : obj?.stageWidthMode === 'full' ? '贴边全宽' : '默认';
    const fitLabel =
      obj?.imageFit === 'cover'
        ? '铺满裁切'
        : obj?.imageFit === 'smart'
          ? '智能铺满'
          : obj?.imageFit === 'contain'
            ? '完整原图'
            : '默认';
    return {
      title: '审片画布与显示布局偏好',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: obj ? Object.keys(obj).length : null,
      summaryText: parsed.ok ? `预设: ${presetLabel} · ${widthLabel} · ${fitLabel}` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '用户自定义的审片画布显示与布局偏好',
    };
  },

  [ASYNC_STORAGE_KEYS.PHOTO_CULL_FACE_GUIDE_SEEN_V1]: (rawValue, bytes) => {
    const healthy = rawValue === null || rawValue === '1' || rawValue === '0';
    return {
      title: '追脸手势引导已读标记',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: null,
      summaryText: !healthy ? '标记值格式异常' : rawValue === '1' ? '已阅读追脸引导' : '尚未阅读',
      parseHealthy: healthy,
      canClearInL3: false,
      protectedReason: '引导状态偏好',
    };
  },

  [ASYNC_STORAGE_KEYS.PHOTO_CULL_DECK_GUIDE_SEEN_V1]: (rawValue, bytes) => {
    const healthy = rawValue === null || rawValue === '1' || rawValue === '0';
    return {
      title: '1x 滑卡舞台手势引导已读标记',
      moduleLabel: '相册整理',
      category: 'preferences_config',
      bytes,
      itemCount: null,
      summaryText: !healthy ? '标记值格式异常' : rawValue === '1' ? '已阅读滑卡手势引导' : '尚未阅读',
      parseHealthy: healthy,
      canClearInL3: false,
      protectedReason: '引导状态偏好',
    };
  },

  [ASYNC_STORAGE_KEYS.NAS_SERVER_CONFIG]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const modeLabel =
      obj?.connectionMode === 'quickconnect'
        ? 'QuickConnect'
        : obj?.connectionMode === 'direct'
          ? '直连'
          : '未设置';
    const schemeLabel = obj?.scheme === 'http' ? 'HTTP' : obj?.scheme === 'https' ? 'HTTPS' : '默认';
    const spaceLabel =
      obj?.photosSpace === 'personal' ? '个人空间' : obj?.photosSpace === 'shared' ? '共享空间' : '默认';
    const hasAccount = typeof obj?.account === 'string' && obj.account.trim().length > 0;
    const fieldCount = obj ? Object.keys(obj).length : 0;
    return {
      title: 'NAS 连接配置（已脱敏）',
      moduleLabel: 'NAS 连接',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? fieldCount : null,
      summaryText: parsed.ok
        ? `模式: ${modeLabel} · 协议: ${schemeLabel} · 空间: ${spaceLabel} · 账号已配置: ${hasAccount ? '是' : '否'}`
        : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '核心 NAS 服务器连接配置，L1–L3 强制保护',
    };
  },

  [ASYNC_STORAGE_KEYS.DEBUG_PILL_PREFS]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const count = obj ? Object.keys(obj).length : 0;
    const enabledLabel = typeof obj?.enabled === 'boolean' ? (obj.enabled ? '开' : '关') : '默认';
    return {
      title: '调试悬浮球偏好',
      moduleLabel: '系统调试',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `悬浮球: ${enabledLabel} · ${count} 个配置项` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '调试入口显示偏好',
    };
  },

  [ASYNC_STORAGE_KEYS.PERF_MONITOR_PREFS]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const count = obj ? Object.keys(obj).length : 0;
    const onCount =
      (obj?.liveFpsEnabled === true ? 1 : 0) +
      (obj?.liveSensorsEnabled === true ? 1 : 0) +
      (obj?.telemetryPollingEnabled === true ? 1 : 0);
    return {
      title: '性能监控按需开关偏好',
      moduleLabel: '系统调试',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `已开启 ${onCount}/3 项高开销实时监控` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '性能监控开关偏好',
    };
  },

  [ASYNC_STORAGE_KEYS.PERF_HUD_PREFS]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const count = obj ? Object.keys(obj).length : 0;
    const enabledLabel = typeof obj?.enabled === 'boolean' ? (obj.enabled ? '开' : '关') : '默认';
    const layoutLabel = typeof obj?.layout === 'string' ? obj.layout : '默认';
    return {
      title: '应用内性能 HUD 浮层偏好',
      moduleLabel: '系统调试',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `性能 HUD: ${enabledLabel} · 形态: ${layoutLabel}` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '应用内原生透传性能监控 HUD 外观与开关偏好',
    };
  },

  [ASYNC_STORAGE_KEYS.TOOL_HUB_PREFS]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const count = obj ? Object.keys(obj).length : 0;
    return {
      title: '工具首页偏好',
      moduleLabel: '首页与网速',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 个首页偏好项` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '工具首页布局与置顶偏好',
    };
  },

  [ASYNC_STORAGE_KEYS.NET_SPEED_OVERLAY_PREFS]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const count = obj ? Object.keys(obj).length : 0;
    return {
      title: '网速悬浮窗配置',
      moduleLabel: '首页与网速',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 个悬浮窗显示配置项` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '网速悬浮窗显示偏好',
    };
  },

  [ASYNC_STORAGE_KEYS.APP_ICON_PREFS]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const theme =
      obj?.selectedTheme === 'multitool' ||
      obj?.selectedTheme === 'deck' ||
      obj?.selectedTheme === 'prism' ||
      obj?.selectedTheme === 'dial'
        ? obj.selectedTheme
        : 'dial';
    const debugLabel = obj?.debugInfoMode === true ? '开' : '关';
    return {
      title: '外观与桌面图标偏好',
      moduleLabel: '首页与网速',
      category: 'preferences_config',
      bytes,
      itemCount: obj ? Object.keys(obj).length : null,
      summaryText: parsed.ok ? `主题: ${theme} · 调试图标模式: ${debugLabel}` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '用户选择的品牌图标主题与调试图标开关偏好',
    };
  },

  [ASYNC_STORAGE_KEYS.STORAGE_CACHE_POLICY]: (rawValue, bytes, deps) => {
    const parsed = parseJsonSafe(rawValue);
    const policy = deps.sanitizeStorageCachePolicy(parsed.value);
    return {
      title: '本地图片缓存配额策略',
      moduleLabel: '本地存储',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok && isPlainRecord(parsed.value) ? Object.keys(parsed.value).length : null,
      summaryText: parsed.ok
        ? `上限: ${policy.maxImageCacheMb} MB · 后台自动裁剪: ${policy.autoEnforceOnBackground ? '开' : '关'}`
        : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '当前存储配额治理策略',
    };
  },

  [ASYNC_STORAGE_KEYS.GEO_TOUR_PREFS_V1]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const obj = isPlainRecord(parsed.value) ? parsed.value : null;
    const count = obj ? Object.keys(obj).length : 0;
    return {
      title: '相册时空巡游偏好',
      moduleLabel: '时空巡游',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 个航图巡游偏好项（已脱敏）` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '保留暗色航图沙盘播放速率、图层与自动巡游偏好',
    };
  },

  [ASYNC_STORAGE_KEYS.GEO_CAMERA_TZ_OFFSETS_V1]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = countArrayOrRecord(parsed.value);
    return {
      title: '相机时区偏移校准表',
      moduleLabel: '时空巡游',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `已校准 ${count} 组机身时钟偏移（已脱敏）` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '保留微单/相机时钟与时区偏移校准配置',
    };
  },

  [ASYNC_STORAGE_KEYS.GEO_TOUR_SCAN_CHECKPOINT_V1]: (rawValue, bytes) => {
    const parsed = parseJsonSafe(rawValue);
    const count = countArrayOrRecord(parsed.value);
    return {
      title: '时空巡游索引扫描断点',
      moduleLabel: '时空巡游',
      category: 'preferences_config',
      bytes,
      itemCount: parsed.ok ? count : null,
      summaryText: parsed.ok ? `${count} 个范围轨迹扫描断点（已脱敏）` : 'JSON 解析异常',
      parseHealthy: parsed.ok,
      canClearInL3: false,
      protectedReason: '保留大相册时空锚点索引分批续扫进度',
    };
  },
};
