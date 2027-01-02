/**
 * 全站本地持久化键名（AsyncStorage + Keychain / SecureStore）唯一事实源（SSOT）。
 *
 * 约束：
 * - 零 React Native / Expo 运行时依赖、零外部相对运行时导入，供 App 运行时与 `node --test` 直接共用；
 * - 所有线上已落盘键名字符串保持 100% 向后兼容（严禁改名破坏存量用户数据）；
 * - 新增任何 `AsyncStorage` 键时，必须先在此处登记，并通过 `storagePolicy.ts` 的 `KnownAsyncStorageKey`
 *   编译期穷尽校验，杜绝活跃业务键落入 `unknown_residue` 被 L3 清理误删。
 */

export const ASYNC_STORAGE_KEYS = {
  // ── 相册滑卡整理（草稿、已审历史、书签与墓碑） ──
  LEGACY_REVIEWED_V1: 'andy_tool_photo_cull_reviewed_v1',
  LOCAL_REVIEWED_V2: 'andy_tool_photo_cull_local_reviewed_v2',
  LOCAL_PENDING_V2: 'andy_tool_photo_cull_local_pending_v2',
  SYNO_PENDING_V2: 'andy_tool_photo_cull_syno_pending_v2',
  SYNO_PENDING_TOMBSTONES_V1: 'andy_tool_photo_cull_syno_pending_tombstones_v1',
  CAMERA_PRESETS_V1: 'andy_tool_photo_cull_camera_presets_v1',
  CAMERA_PRESET_TOMBSTONES_V1: 'andy_tool_photo_cull_camera_preset_tombstones_v1',
  CAPSULES_V1: 'andy_tool_photo_cull_capsules_v1',
  PREFS_V1: 'andy_tool_photo_cull_prefs_v1',
  RESUME_BOOKMARKS_V1: 'andy_tool_photo_cull_resume_bookmarks_v1',
  RECENT_NAS_SCOPES_V1: 'andy_tool_photo_cull_recent_nas_scopes_v1',

  // ── 相册滑卡整理（HUD 显示、引导、时间锚点、智能初筛与多端同步） ──
  PIN_EXIF_HUD: 'andyphonetool.photo_cull.pin_exif_hud.v1',
  DECK_DISPLAY_CONFIG: 'andyphonetool.photo_cull.deck_display_v1',
  PHOTO_CULL_FACE_GUIDE_SEEN_V1: 'andyphonetool.photo_cull.face_guide_seen.v1',
  PHOTO_CULL_DECK_GUIDE_SEEN_V1: 'andyphonetool.photo_cull.deck_guide_seen.v1',
  TIME_ANCHOR_CONFIG_V1: 'andy_tool_photo_cull_time_anchor_v1',
  QUALITY_SCAN_CHECKPOINT: 'andy_tool_photo_cull_quality_scan_checkpoint_v1',
  QUALITY_FALSE_POSITIVE: 'andy_tool_photo_cull_quality_false_positives_v1',
  QUALITY_ENGINE_PREF: 'andy_tool_photo_cull_quality_engine_v1',
  SYNC_DEVICE_IDENTITY: 'andy_sync_device_identity_v1',
  SYNC_PREFS_META_V1: 'andy_nas_sync_prefs_meta_v1',

  // ── 群晖 NAS 连接配置 ──
  NAS_SERVER_CONFIG: 'andy_nas_server_config_v1',

  // ── 系统诊断、性能监控与 HUD ──
  DEBUG_PILL_PREFS: 'andyphonetool:debug-pill:v1',
  PERF_MONITOR_PREFS: 'andyphonetool:perf-monitor:v1',
  PERF_HUD_PREFS: 'andyphonetool:perf-hud:v1',

  // ── 首页工作台、网速浮窗、图标外观与本地存储策略 ──
  TOOL_HUB_PREFS: 'andyphonetool:tool-hub-prefs:v1',
  NET_SPEED_OVERLAY_PREFS: 'andy_net_speed_overlay_prefs_v1',
  APP_ICON_PREFS: 'andy_tool_app_icon_prefs_v1',
  STORAGE_CACHE_POLICY: 'andy_tool_storage_cache_policy_v1',

  // ── 相册时空巡游（航图偏好、相机时区校准与索引断点） ──
  GEO_TOUR_PREFS_V1: 'andy_tool_geo_tour_prefs_v1',
  GEO_CAMERA_TZ_OFFSETS_V1: 'andy_tool_geo_camera_tz_offsets_v1',
  GEO_TOUR_SCAN_CHECKPOINT_V1: 'andy_tool_geo_tour_scan_checkpoint_v1',
} as const;

export type KnownAsyncStorageKey =
  (typeof ASYNC_STORAGE_KEYS)[keyof typeof ASYNC_STORAGE_KEYS];

export const ALL_KNOWN_ASYNC_STORAGE_KEYS: readonly KnownAsyncStorageKey[] =
  Object.values(ASYNC_STORAGE_KEYS);

export const KEYCHAIN_SLOT_KEYS = {
  NAS_PASSWORD: 'andy_nas_password_v1',
  NAS_FOTO_SID: 'andy_nas_foto_sid_v1',
  NAS_DS_SID: 'andy_nas_ds_sid_v1',
  NAS_FS_SID: 'andy_nas_fs_sid_v1',
  NAS_TRUSTED_CERTS: 'andy_nas_trusted_certs_v1',
  NAS_DEVICE_TOKENS: 'andy_nas_device_tokens_v1',
  NAS_SERVER_CONFIG_BACKUP: 'andy_nas_server_config_backup_v1',
  COMPACT_CULL_CONTEXT_BACKUP_V1: 'andy_photo_cull_context_backup_v1',
} as const;

export type KnownKeychainSlotKey =
  (typeof KEYCHAIN_SLOT_KEYS)[keyof typeof KEYCHAIN_SLOT_KEYS];

export const ALL_KNOWN_KEYCHAIN_SLOT_KEYS: readonly KnownKeychainSlotKey[] =
  Object.values(KEYCHAIN_SLOT_KEYS);

export interface KeychainAuditSlotDefinition {
  slotKey: KnownKeychainSlotKey;
  title: string;
  maxRecommendedBytes: number;
  isBackupMirror: boolean;
}

export const KEYCHAIN_AUDIT_SLOT_DEFINITIONS: readonly KeychainAuditSlotDefinition[] = [
  {
    slotKey: KEYCHAIN_SLOT_KEYS.NAS_PASSWORD,
    title: 'NAS 登录密码',
    maxRecommendedBytes: 2048,
    isBackupMirror: false,
  },
  {
    slotKey: KEYCHAIN_SLOT_KEYS.NAS_FOTO_SID,
    title: 'Photos 会话令牌',
    maxRecommendedBytes: 2048,
    isBackupMirror: false,
  },
  {
    slotKey: KEYCHAIN_SLOT_KEYS.NAS_DS_SID,
    title: 'DownloadStation 会话令牌',
    maxRecommendedBytes: 2048,
    isBackupMirror: false,
  },
  {
    slotKey: KEYCHAIN_SLOT_KEYS.NAS_FS_SID,
    title: 'FileStation 会话令牌',
    maxRecommendedBytes: 2048,
    isBackupMirror: false,
  },
  {
    slotKey: KEYCHAIN_SLOT_KEYS.NAS_TRUSTED_CERTS,
    title: 'HTTPS 固定证书指纹',
    maxRecommendedBytes: 2048,
    isBackupMirror: false,
  },
  {
    slotKey: KEYCHAIN_SLOT_KEYS.NAS_DEVICE_TOKENS,
    title: '2FA 可信设备令牌',
    maxRecommendedBytes: 2048,
    isBackupMirror: false,
  },
  {
    slotKey: KEYCHAIN_SLOT_KEYS.NAS_SERVER_CONFIG_BACKUP,
    title: 'NAS 连接配置镜像备份',
    maxRecommendedBytes: 2048,
    isBackupMirror: true,
  },
  {
    slotKey: KEYCHAIN_SLOT_KEYS.COMPACT_CULL_CONTEXT_BACKUP_V1,
    title: '相册整理上下文紧凑备份',
    maxRecommendedBytes: 2048,
    isBackupMirror: true,
  },
];
