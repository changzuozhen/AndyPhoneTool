/**
 * 相册整理台首页（PhotoCullHomeView）：
 * - 承载数据源切换（本机相册 / NAS 相册 / 演示沙盒）、跨端扫码接续、NAS 空间/目录树/相册/预设切换、
 *   未整理主卡（含精确标注分布）、智能初筛直达卡、本地图片缓存健康条、智能分类、按月份切片与双模式安全定心说明；
 * - 底部常驻拇指浮岛一键续审或同步草稿。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { type Href, Stack, useRouter } from 'expo-router';
import React from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FloatingDebugOverlay } from '@/components/diagnostics/FloatingDebugOverlay';
import { NasSessionStatusBar } from '@/components/NasLoginStatusCards';
import { photoCullStyles as styles } from '@/components/photo-cull/styles';
import { ResponsiveContainer } from '@/components/ResponsiveContainer';
import { safeNavigateBack, ScreenHeader } from '@/components/ScreenHeader';
import { AppTheme } from '@/constants/theme';
import {
  getCapsuleMonogram,
  type NasStarCounts,
} from '@/lib/photo-cull/cullEngine';
import type { CullAnnotationBreakdown } from '@/lib/photo-cull/cullProgressMetrics';
import type { QuickImageCacheUsage } from '@/lib/photo-cull/imageCacheManager';
import type { TimeAnchorConfig } from '@/lib/photo-cull/timeAnchorModel';
import type {
  CameraReviewPreset,
  CullAsset,
  CullGestureMode,
  CullScopeId,
  CullSortOrder,
  MonthSliceSummary,
  NasAlbumEntry,
  NasBrowseMode,
  NasRatingFilter,
  PendingMutation,
  PhotoSourceKind,
  QuickCapsule,
  RecentNasScopeEntry,
  ReviewFilterId,
  SynologyPhotosSpace,
} from '@/lib/photo-cull/types';
import type { ResponsiveMetrics } from '@/lib/responsive/layoutMath';
import { formatBytesHuman } from '@/lib/storage/storagePolicy';
import { formatBytes } from '@/lib/synology/formEncoding';
import type { NasServerConfig } from '@/lib/synology/nasKeychain';

export interface SmartScopeItem {
  id: CullScopeId;
  title: string;
  desc: string;
  icon: string;
  tint: string;
}

export interface PhotoCullHomeViewProps {
  layout: ResponsiveMetrics;
  source: PhotoSourceKind;
  isNasMode: boolean;
  gestureMode: CullGestureMode;
  sortOrder: CullSortOrder;
  loading: boolean;
  loadingMore: boolean;
  submitting: boolean;
  hasMoreAssets: boolean;
  allAssetsCount: number;
  errorMsg: string | null;
  commitNotice: string | null;
  floatingDebugEnabled: boolean;
  nasCfg: NasServerConfig;
  nasAccountDisplay: string;
  fotoSid: string | null;
  hasTrustedDevice: boolean;
  canQuickNasLogin: boolean;
  authBusy: boolean;
  nasSessionConnectionLabel: string;
  nasSessionScopeLabel: string;
  nasSpace: SynologyPhotosSpace;
  nasBrowseMode: NasBrowseMode;
  nasSelectedFolder: { id?: number; path: string } | null;
  nasSelectedAlbum: NasAlbumEntry | null;
  nasRatingFilter: NasRatingFilter;
  recentNasScopes: RecentNasScopeEntry[];
  cameraPresets: CameraReviewPreset[];
  activePreset: CameraReviewPreset | null;
  isStarOnlyGuardActive: boolean;
  timeAnchorConfig: TimeAnchorConfig;
  globalOneStarBadgeCount: number | null;
  committedOneStarAssets: CullAsset[];
  reviewStarOneCount: number;
  missingPresetInfo: { preset: CameraReviewPreset; message: string } | null;
  localPerm: 'unknown' | 'all' | 'limited' | 'denied';
  annotationBreakdown: CullAnnotationBreakdown;
  activeNasStarCounts: NasStarCounts | null;
  nasPrimaryDeckCount: number;
  scopeCounts: Record<CullScopeId, number>;
  visibleSmartScopes: SmartScopeItem[];
  monthSlices: MonthSliceSummary[];
  activeCapsules: QuickCapsule[];
  pendingItems: PendingMutation[];
  trashBytes: number;
  maxImageCacheMb: number;
  quickCacheUsage: QuickImageCacheUsage;
  suspectCount: number;
  scannedQualityCount: number;
  resetConfirmOpen: boolean;
  activePrimaryPoolCount: number;
  activePrimaryResumeIndex: number;
  activePrimaryScope: CullScopeId;
  onSourceSwitch: (next: PhotoSourceKind) => void;
  onOpenHandoffModal: (mode: 'send' | 'receive') => void;
  onOpenNasLogin: () => void;
  onQuickNasLogin: () => void;
  onOpenLogoutModal: () => void;
  onRefreshCurrentSource: (resetScopeToRoot?: boolean) => void;
  onOpenGlobalOneStarCenter: () => void;
  onOpenDupCleanup: () => void;
  onNasSpaceSwitch: (space: SynologyPhotosSpace) => void;
  onActivatePreset: (preset: CameraReviewPreset | null) => void;
  onOpenScopeBrowser: (initialTab: 'folder' | 'album', pickForPresetOnly: boolean) => void;
  onNasRatingFilterChange: (filter: NasRatingFilter) => void;
  onSelectRecentNasScope: (entry: RecentNasScopeEntry) => void;
  onOpenNewPresetModal: () => void;
  onOpenEditPresetModal: (preset: CameraReviewPreset) => void;
  onTogglePinPreset: (presetId: string) => void;
  onOpenOneStarCleanup: (targets: CullAsset[]) => void;
  onExpandLimitedLibrary: () => void;
  onCopyDiagnostics: () => void;
  onExportDiagnostics: () => void;
  onOpenScopeDeck: (scope: CullScopeId, monthKey?: string | null) => void;
  onOpenAnnotatedReviewTab: (tab: ReviewFilterId) => void;
  onOpenPendingReview: () => void;
  onToggleSortOrder: (next: CullSortOrder) => void;
  onOpenProgressGrid: () => void;
  onOpenQualityEntry: () => void;
  onOpenQualityScanSheet: () => void;
  onLoadMoreAssets: () => void;
  onResetPress: () => void;
  onCancelResetConfirm: () => void;
  onConfirmResetReviewed: () => void;
  onStickySyncPress: () => void;
  modalsSlot: React.ReactNode;
}

export function PhotoCullHomeView({
  layout,
  source,
  isNasMode,
  gestureMode,
  sortOrder,
  loading,
  loadingMore,
  submitting,
  hasMoreAssets,
  allAssetsCount,
  errorMsg,
  commitNotice,
  floatingDebugEnabled,
  nasCfg,
  nasAccountDisplay,
  fotoSid,
  hasTrustedDevice,
  canQuickNasLogin,
  authBusy,
  nasSessionConnectionLabel,
  nasSessionScopeLabel,
  nasSpace,
  nasBrowseMode,
  nasSelectedFolder,
  nasSelectedAlbum,
  nasRatingFilter,
  recentNasScopes,
  cameraPresets,
  activePreset,
  isStarOnlyGuardActive,
  timeAnchorConfig,
  globalOneStarBadgeCount,
  committedOneStarAssets,
  reviewStarOneCount,
  missingPresetInfo,
  localPerm,
  annotationBreakdown,
  activeNasStarCounts,
  nasPrimaryDeckCount,
  scopeCounts,
  visibleSmartScopes,
  monthSlices,
  activeCapsules,
  pendingItems,
  trashBytes,
  maxImageCacheMb,
  quickCacheUsage,
  suspectCount,
  scannedQualityCount,
  resetConfirmOpen,
  activePrimaryPoolCount,
  activePrimaryResumeIndex,
  activePrimaryScope,
  onSourceSwitch,
  onOpenHandoffModal,
  onOpenNasLogin,
  onQuickNasLogin,
  onOpenLogoutModal,
  onRefreshCurrentSource,
  onOpenGlobalOneStarCenter,
  onOpenDupCleanup,
  onNasSpaceSwitch,
  onActivatePreset,
  onOpenScopeBrowser,
  onNasRatingFilterChange,
  onSelectRecentNasScope,
  onOpenNewPresetModal,
  onOpenEditPresetModal,
  onTogglePinPreset,
  onOpenOneStarCleanup,
  onExpandLimitedLibrary,
  onCopyDiagnostics,
  onExportDiagnostics,
  onOpenScopeDeck,
  onOpenAnnotatedReviewTab,
  onOpenPendingReview,
  onToggleSortOrder,
  onOpenProgressGrid,
  onOpenQualityEntry,
  onOpenQualityScanSheet,
  onLoadMoreAssets,
  onResetPress,
  onCancelResetConfirm,
  onConfirmResetReviewed,
  onStickySyncPress,
  modalsSlot,
}: PhotoCullHomeViewProps): React.JSX.Element {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const isPhoomUp = gestureMode === 'phoom_up';

  const limitBytes = maxImageCacheMb * 1024 * 1024;
  const usageRatio = limitBytes > 0 ? quickCacheUsage.totalBytes / limitBytes : 0;
  const anomalyCount = quickCacheUsage.duplicateImgCount + quickCacheUsage.orphanTmpCount;
  const showStorageWarn = usageRatio > 0.85 || anomalyCount > 0;

  return (
    <View style={styles.rootDark}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenHeader
        title="相册整理"
        onBack={() => safeNavigateBack('/' as Href)}
        rightSlot={
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Pressable
              onPress={() => router.push('/settings' as Href)}
              accessibilityRole="button"
              accessibilityLabel="打开全局设置"
              style={styles.slimIconBtn}
            >
              <Ionicons name="settings-outline" size={16} color={AppTheme.textPrimary} />
            </Pressable>
            <Pressable
              onPress={onOpenNasLogin}
              accessibilityRole="button"
              accessibilityLabel="连接群晖 NAS"
              style={styles.slimIconBtn}
            >
              <Ionicons
                name={fotoSid ? 'server' : 'server-outline'}
                size={16}
                color={fotoSid ? AppTheme.success : AppTheme.accentWarm}
              />
            </Pressable>
            <Pressable
              onPress={() => onRefreshCurrentSource(false)}
              accessibilityRole="button"
              accessibilityLabel="刷新相册"
              style={styles.slimIconBtn}
            >
              {loading ? (
                <ActivityIndicator size="small" color={AppTheme.accentWarm} />
              ) : (
                <Ionicons name="refresh" size={16} color={AppTheme.accentWarm} />
              )}
            </Pressable>
          </View>
        }
      />

      <ScrollView
        contentContainerStyle={[
          styles.homeScroll,
          { paddingBottom: Math.max(insets.bottom + 94, 112) },
        ]}
      >
        <ResponsiveContainer
          maxWidth={Math.min(layout.contentMaxWidth, 980)}
          style={styles.homeScrollInner}
        >
          {/* 数据源切换条 */}
          <View style={styles.sourceBar}>
            {[
              { id: 'local' as const, label: '本机相册' },
              { id: 'synology' as const, label: 'NAS 相册' },
              { id: 'demo' as const, label: '演示沙盒' },
            ].map((opt) => (
              <Pressable
                key={opt.id}
                onPress={() => onSourceSwitch(opt.id)}
                style={[styles.sourceBtn, source === opt.id && styles.sourceBtnActive]}
              >
                <Text style={[styles.sourceText, source === opt.id && styles.sourceTextActive]}>
                  {opt.label}
                </Text>
              </Pressable>
            ))}
          </View>

          <View style={styles.handoffEntryRow}>
            <Pressable
              onPress={() => onOpenHandoffModal('send')}
              accessibilityRole="button"
              accessibilityLabel="跨端扫码同步"
              style={({ pressed }) => [styles.handoffEntryPill, pressed && { opacity: 0.8 }]}
            >
              <Ionicons name="qr-code-outline" size={14} color={AppTheme.accent} />
              <Text style={styles.handoffEntryText}>跨端扫码同步</Text>
              <Ionicons name="chevron-forward" size={13} color={AppTheme.textSecondary} />
            </Pressable>
            <Pressable
              onPress={() => onOpenHandoffModal('receive')}
              accessibilityRole="button"
              accessibilityLabel="扫码接续此设备"
              style={({ pressed }) => [styles.handoffScanPill, pressed && { opacity: 0.8 }]}
            >
              <Ionicons name="scan-outline" size={14} color={AppTheme.accentWarm} />
              <Text style={styles.handoffScanText}>扫码接续</Text>
            </Pressable>
          </View>

          <Pressable
            onPress={() => {
              if (Platform.OS !== 'web') void Haptics.selectionAsync();
              router.push({ pathname: '/tools/photo-map-tour', params: { from: 'photo-cull', source } } as unknown as Href);
            }}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="开启相册时空巡游"
            style={({ pressed }) => [styles.handoffEntryPill, { flex: 0, justifyContent: 'space-between' }, pressed && { opacity: 0.82 }]}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Ionicons name="compass-outline" size={15} color={AppTheme.accent} />
              <Text style={styles.handoffEntryText}>开启时空巡游 · 暗色航图与多线足迹回放</Text>
            </View>
            <Ionicons name="chevron-forward" size={14} color={AppTheme.accent} />
          </Pressable>

          {isNasMode && (
            <NasSessionStatusBar
              connected={Boolean(fotoSid && nasCfg.host)}
              account={nasAccountDisplay}
              connectionLabel={nasSessionConnectionLabel}
              scopeOrStatusLabel={nasSessionScopeLabel}
              deviceTrusted={hasTrustedDevice}
              canQuickLogin={canQuickNasLogin}
              busy={authBusy}
              accentColor={AppTheme.accentWarm}
              accentTextColor="#090D14"
              onPressQuickLogin={onQuickNasLogin}
              onPressSettings={onOpenNasLogin}
              onPressLogout={onOpenLogoutModal}
            />
          )}

          {isNasMode && (
            <View style={styles.nasSpacePanel}>
              <Pressable
                onPress={onOpenGlobalOneStarCenter}
                accessibilityRole="button"
                accessibilityLabel="打开全局 1★ 清理中心"
                style={({ pressed }) => [
                  styles.stageTwoEntryCard,
                  pressed && { opacity: 0.82 },
                ]}
              >
                <Ionicons name="trash-bin-outline" size={16} color={AppTheme.danger} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.stageTwoEntryText}>
                    全局 1★ 清理中心
                    {globalOneStarBadgeCount !== null ? `（${globalOneStarBadgeCount} 组）` : ''}
                  </Text>
                  <Text style={styles.stageTwoEntrySub}>
                    跨个人与共享空间 · 服务端直查 rating=1 · 展开副文件二次确认
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={15} color={AppTheme.danger} />
              </Pressable>

              <Pressable
                onPress={onOpenDupCleanup}
                accessibilityRole="button"
                accessibilityLabel="打开重复照片扫描与去重建议"
                style={({ pressed }) => [
                  styles.stageTwoEntryCard,
                  { borderColor: AppTheme.accentWarm },
                  pressed && { opacity: 0.82 },
                ]}
              >
                <Ionicons name="copy-outline" size={16} color={AppTheme.accentWarm} />
                <View style={{ flex: 1 }}>
                  <Text style={[styles.stageTwoEntryText, { color: AppTheme.accentWarm }]}>
                    重复照片扫描与去重建议
                  </Text>
                  <Text style={styles.stageTwoEntrySub}>
                    扫描跨目录重复 · 目录差异对比 · 按偏好标 1★ 再二次确认清理
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={15} color={AppTheme.accentWarm} />
              </Pressable>

              <View style={styles.segRow}>
                {[
                  { id: 'shared' as const, label: '共享空间' },
                  { id: 'personal' as const, label: '个人空间' },
                ].map((sp) => {
                  const currentSp = activePreset ? activePreset.space : nasSpace;
                  const active = currentSp === sp.id;
                  return (
                    <Pressable
                      key={sp.id}
                      onPress={() => onNasSpaceSwitch(sp.id)}
                      style={[styles.segBtn, active && styles.segActive]}
                    >
                      <Text style={[styles.segText, active && { color: '#090D14' }]}>
                        {sp.label}
                      </Text>
                    </Pressable>
                  );
                })}
                <Pressable
                  onPress={() => onRefreshCurrentSource(true)}
                  disabled={loading}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel="强制刷新当前 NAS 评审范围"
                  style={[styles.nasInlineRefreshBtn, loading && { opacity: 0.6 }]}
                >
                  {loading ? (
                    <ActivityIndicator size="small" color={AppTheme.accentWarm} />
                  ) : (
                    <Ionicons name="refresh" size={15} color={AppTheme.accentWarm} />
                  )}
                </Pressable>
              </View>

              <View style={styles.segRow}>
                <Pressable
                  onPress={() => onActivatePreset(null)}
                  style={[
                    styles.nasModePill,
                    !activePreset && nasBrowseMode === 'timeline' && styles.nasModePillActive,
                  ]}
                >
                  <Ionicons
                    name="time-outline"
                    size={14}
                    color={
                      !activePreset && nasBrowseMode === 'timeline'
                        ? AppTheme.accentWarm
                        : AppTheme.textSecondary
                    }
                  />
                  <Text
                    style={[
                      styles.nasModePillText,
                      !activePreset && nasBrowseMode === 'timeline' && { color: AppTheme.accentWarm },
                    ]}
                  >
                    全库时间线
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => onOpenScopeBrowser('folder', false)}
                  style={[
                    styles.nasModePill,
                    !activePreset && nasBrowseMode === 'folder' && styles.nasModePillActive,
                  ]}
                >
                  <Ionicons
                    name="folder-open-outline"
                    size={14}
                    color={
                      !activePreset && nasBrowseMode === 'folder'
                        ? AppTheme.accentWarm
                        : AppTheme.textSecondary
                    }
                  />
                  <Text
                    style={[
                      styles.nasModePillText,
                      !activePreset && nasBrowseMode === 'folder' && { color: AppTheme.accentWarm },
                    ]}
                    numberOfLines={1}
                  >
                    {!activePreset && nasBrowseMode === 'folder' && nasSelectedFolder
                      ? nasSelectedFolder.path
                      : '目录树'}
                  </Text>
                </Pressable>

                {(activePreset ? activePreset.space : nasSpace) === 'personal' && (
                  <Pressable
                    onPress={() => onOpenScopeBrowser('album', false)}
                    style={[
                      styles.nasModePill,
                      !activePreset && nasBrowseMode === 'album' && styles.nasModePillActive,
                    ]}
                  >
                    <Ionicons
                      name="albums-outline"
                      size={14}
                      color={
                        !activePreset && nasBrowseMode === 'album'
                          ? AppTheme.accentWarm
                          : AppTheme.textSecondary
                      }
                    />
                    <Text
                      style={[
                        styles.nasModePillText,
                        !activePreset && nasBrowseMode === 'album' && { color: AppTheme.accentWarm },
                      ]}
                      numberOfLines={1}
                    >
                      {!activePreset && nasBrowseMode === 'album' && nasSelectedAlbum
                        ? nasSelectedAlbum.name
                        : '相册'}
                    </Text>
                  </Pressable>
                )}
              </View>

              <View style={styles.segRow}>
                {(
                  [
                    { id: 'unrated', label: '0★ 未标星' },
                    { id: 'all', label: '全部' },
                    { id: 'one_star', label: '1★ 淘汰' },
                  ] as const
                ).map((flt) => {
                  const active = nasRatingFilter === flt.id;
                  return (
                    <Pressable
                      key={flt.id}
                      onPress={() => onNasRatingFilterChange(flt.id)}
                      style={[styles.nasFilterChip, active && styles.nasFilterChipActive]}
                    >
                      <Text
                        style={[
                          styles.nasFilterChipText,
                          active && { color: AppTheme.accentWarm, fontWeight: '800' },
                        ]}
                      >
                        {flt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {recentNasScopes.length > 0 && (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.recentScopesRow}
                  style={styles.recentScopesScroll}
                >
                  <Text style={styles.recentScopesLabel}>最近：</Text>
                  {recentNasScopes.map((entry) => {
                    const isCurrent =
                      !activePreset &&
                      ((entry.browseMode === 'album' &&
                        nasBrowseMode === 'album' &&
                        nasSelectedAlbum?.id === entry.album?.id) ||
                        (entry.browseMode === 'folder' &&
                          nasBrowseMode === 'folder' &&
                          nasSpace === entry.space &&
                          nasSelectedFolder?.path === entry.folder?.path));
                    return (
                      <Pressable
                        key={entry.key}
                        onPress={() => onSelectRecentNasScope(entry)}
                        style={({ pressed }) => [
                          styles.recentScopeChip,
                          isCurrent && styles.recentScopeChipActive,
                          pressed && { opacity: 0.78 },
                        ]}
                      >
                        <Ionicons
                          name={entry.browseMode === 'album' ? 'albums-outline' : 'folder-outline'}
                          size={12}
                          color={isCurrent ? AppTheme.accentWarm : AppTheme.textSecondary}
                        />
                        <Text
                          style={[
                            styles.recentScopeChipText,
                            isCurrent && { color: AppTheme.accentWarm, fontWeight: '800' },
                          ]}
                          numberOfLines={1}
                        >
                          {entry.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              )}

              <View style={styles.presetSectionHeader}>
                <Text style={styles.presetSectionTitle}>相机评审预设</Text>
                <Pressable
                  onPress={onOpenNewPresetModal}
                  hitSlop={6}
                  style={styles.presetAddBtn}
                >
                  <Ionicons name="add" size={14} color={AppTheme.accentWarm} />
                  <Text style={styles.presetAddBtnText}>新建预设</Text>
                </Pressable>
              </View>

              {cameraPresets.length === 0 ? (
                <Pressable onPress={onOpenNewPresetModal} style={styles.presetEmptyCard}>
                  <Ionicons name="camera-outline" size={18} color={AppTheme.accentWarm} />
                  <Text style={styles.presetEmptyText}>
                    配置常用相机导入收件箱（如 /camera-inbox），一键开启 RAW+JPG 成组仅标星快筛
                  </Text>
                </Pressable>
              ) : (
                <View style={styles.groupedCard}>
                  {cameraPresets.map((preset, idx) => {
                    const active = activePreset?.id === preset.id;
                    return (
                      <React.Fragment key={preset.id}>
                        {idx > 0 && <View style={styles.rowDivider} />}
                        <View style={[styles.presetRow, active && styles.presetRowActive]}>
                          <Pressable
                            onPress={() => onActivatePreset(preset)}
                            style={styles.presetRowMain}
                          >
                            <View
                              style={[
                                styles.rowIconBox,
                                {
                                  borderColor: active
                                    ? AppTheme.accentWarm
                                    : 'rgba(255,179,71,0.3)',
                                },
                              ]}
                            >
                              <Ionicons
                                name={preset.pinned ? 'pin' : 'camera-outline'}
                                size={16}
                                color={AppTheme.accentWarm}
                              />
                            </View>
                            <View style={styles.rowTextCol}>
                              <Text style={styles.rowTitle} numberOfLines={1}>
                                {preset.name}
                              </Text>
                              <Text style={styles.rowDesc} numberOfLines={1}>
                                {preset.space === 'shared' ? '共享' : '个人'} · {preset.folderPath}
                                {preset.enableStemGrouping ? ' · 成组' : ''}
                                {preset.starOnlyGuard ? ' · 仅标星保护' : ''}
                                {preset.timeAnchorId
                                  ? (() => {
                                      const bound = timeAnchorConfig.anchors.find(
                                        (a) => a.id === preset.timeAnchorId,
                                      );
                                      return bound ? ` · ${bound.emoji}${bound.label}` : '';
                                    })()
                                  : ''}
                              </Text>
                            </View>
                          </Pressable>
                          <Pressable
                            onPress={() => onTogglePinPreset(preset.id)}
                            hitSlop={6}
                            accessibilityRole="button"
                            accessibilityLabel={preset.pinned ? '取消置顶' : '置顶预设'}
                            style={styles.presetActionIcon}
                          >
                            <Ionicons
                              name={preset.pinned ? 'star' : 'star-outline'}
                              size={15}
                              color={preset.pinned ? AppTheme.accentWarm : AppTheme.textSecondary}
                            />
                          </Pressable>
                          <Pressable
                            onPress={() => onOpenEditPresetModal(preset)}
                            hitSlop={6}
                            accessibilityRole="button"
                            accessibilityLabel={`编辑预设 ${preset.name}`}
                            style={styles.presetActionIcon}
                          >
                            <Ionicons
                              name="options-outline"
                              size={16}
                              color={AppTheme.textSecondary}
                            />
                          </Pressable>
                        </View>
                      </React.Fragment>
                    );
                  })}
                </View>
              )}

              {activePreset?.starOnlyGuard && (
                <View style={styles.guardSafeBanner}>
                  <Ionicons name="shield-checkmark-outline" size={15} color={AppTheme.success} />
                  <Text style={styles.guardSafeText}>
                    相机预设 · 仅标星安全模式（不会直接删除原文件）
                  </Text>
                </View>
              )}

              {nasRatingFilter === 'one_star' &&
                !isStarOnlyGuardActive &&
                (committedOneStarAssets.length > 0 ? (
                  <Pressable
                    onPress={() => onOpenOneStarCleanup(committedOneStarAssets)}
                    style={({ pressed }) => [
                      styles.stageTwoEntryCard,
                      pressed && { opacity: 0.82 },
                    ]}
                  >
                    <Ionicons name="trash-outline" size={16} color={AppTheme.danger} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.stageTwoEntryText}>
                        前往清理 1★ 淘汰照片（{committedOneStarAssets.length} 张）
                      </Text>
                      <Text style={styles.stageTwoEntrySub}>
                        展开成组 RAW/JPG/XML 文件清单并经二次确认后清理
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={15} color={AppTheme.danger} />
                  </Pressable>
                ) : (
                  reviewStarOneCount > 0 && (
                    <View style={styles.warnNoticeBox}>
                      <Ionicons
                        name="information-circle-outline"
                        size={16}
                        color={AppTheme.accentWarm}
                      />
                      <Text style={styles.noticeText}>
                        当前有 {reviewStarOneCount} 张 1★ 草稿尚未写回群晖，请先进入待同步星标提交后再执行清理。
                      </Text>
                    </View>
                  )
                ))}

              {missingPresetInfo && (
                <View style={styles.missingFolderCard}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Ionicons name="alert-circle-outline" size={16} color={AppTheme.accentWarm} />
                    <Text style={styles.missingFolderTitle}>{missingPresetInfo.message}</Text>
                  </View>
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <Pressable
                      onPress={() => onOpenEditPresetModal(missingPresetInfo.preset)}
                      style={styles.inlineActionBtn}
                    >
                      <Text style={styles.inlineActionBtnText}>编辑预设路径</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => onOpenScopeBrowser('folder', false)}
                      style={styles.inlineActionBtn}
                    >
                      <Text style={styles.inlineActionBtnText}>浏览目录树重选</Text>
                    </Pressable>
                  </View>
                </View>
              )}
            </View>
          )}

          {source === 'local' && localPerm === 'limited' && (
            <Pressable onPress={onExpandLimitedLibrary} style={styles.warnNoticeBox}>
              <Ionicons name="images-outline" size={16} color={AppTheme.accentWarm} />
              <Text style={styles.noticeText}>
                当前为受限照片权限，点此扩展允许访问的照片范围
              </Text>
            </Pressable>
          )}

          {commitNotice && (
            <View style={styles.successBanner}>
              <Ionicons name="checkmark-circle" size={15} color={AppTheme.success} />
              <Text style={styles.successBannerText}>{commitNotice}</Text>
            </View>
          )}

          {errorMsg && (
            <View style={styles.dangerBanner}>
              <Ionicons name="alert-circle" size={15} color={AppTheme.danger} />
              <Text style={styles.dangerBannerText}>{errorMsg}</Text>
              {!floatingDebugEnabled && (
                <>
                  <Pressable
                    onPress={onCopyDiagnostics}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel="复制运行诊断报告"
                    style={({ pressed }) => [styles.dangerGhostBtn, pressed && { opacity: 0.75 }]}
                  >
                    <Text style={styles.dangerGhostBtnText}>复制诊断</Text>
                  </Pressable>
                  <Pressable
                    onPress={onExportDiagnostics}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel="导出运行诊断日志"
                    style={({ pressed }) => [styles.dangerGhostBtn, pressed && { opacity: 0.75 }]}
                  >
                    <Text style={styles.dangerGhostBtnText}>导出日志</Text>
                  </Pressable>
                </>
              )}
              <Pressable
                onPress={() => onRefreshCurrentSource(true)}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="重试加载当前评审范围"
                style={({ pressed }) => [styles.dangerRetryBtn, pressed && { opacity: 0.75 }]}
              >
                <Text style={styles.dangerRetryBtnText}>重试</Text>
              </Pressable>
            </View>
          )}

          {/* 主角优先卡：未整理 (Unsorted) / 未标星待审 */}
          <View style={styles.heroCard}>
            <Pressable
              onPress={() => onOpenScopeDeck(isNasMode ? 'nas_folder' : 'all')}
              style={({ pressed }) => [styles.heroRow, pressed && { opacity: 0.8 }]}
            >
              <View style={styles.heroIconBox}>
                <Ionicons
                  name={isNasMode ? 'star-half' : 'sparkles'}
                  size={22}
                  color={AppTheme.accentWarm}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.heroTitle}>
                  {isNasMode
                    ? nasRatingFilter === 'one_star'
                      ? '1★ 淘汰条目'
                      : nasRatingFilter === 'all'
                        ? '全部照片与成组媒体'
                        : '未标星待审 (0★)'
                    : '未整理 (Unsorted)'}
                </Text>
                <Text style={styles.heroSubtitle}>
                  {loading
                    ? isNasMode
                      ? '正在从群晖加载当前评审范围…'
                      : '正在加载媒体库…'
                    : annotationBreakdown.labels.scopeScaleText}
                </Text>
                {!loading && annotationBreakdown.labels.multiFileNoteText && (
                  <Text style={styles.heroMultiFileNote} numberOfLines={1}>
                    {annotationBreakdown.labels.multiFileNoteText}
                  </Text>
                )}
              </View>
              {loading ? (
                <ActivityIndicator size="small" color={AppTheme.accentWarm} />
              ) : (
                <View style={styles.heroCountCol}>
                  <Text style={styles.heroCount}>
                    {isNasMode ? nasPrimaryDeckCount : scopeCounts.all}
                  </Text>
                  <Text style={styles.heroCountCaption}>待审张数</Text>
                </View>
              )}
              <Ionicons name="chevron-forward" size={18} color={AppTheme.textSecondary} />
            </Pressable>

            {!loading && annotationBreakdown.loadedPhotoCount > 0 && (
              <>
                <View style={styles.heroDivider} />
                <View style={styles.heroBreakdownSection}>
                  <View style={styles.heroBreakdownHeader}>
                    <Text style={styles.heroBreakdownLeft} numberOfLines={1}>
                      已标注 {annotationBreakdown.loadedAnnotatedCount} 张
                      {isNasMode &&
                        (annotationBreakdown.syncedOrPersistedAnnotatedCount > 0 ||
                          annotationBreakdown.pendingDraftCount > 0) && (
                          <Text style={styles.heroBreakdownCloudMeta}>
                            {`（☁️ 已上云 ${annotationBreakdown.syncedOrPersistedAnnotatedCount} · 待上云 ${annotationBreakdown.pendingDraftCount}）`}
                          </Text>
                        )}
                    </Text>
                    <Text style={styles.heroBreakdownRight} numberOfLines={1}>
                      待标注 {annotationBreakdown.loadedUnannotatedCount}
                      {hasMoreAssets ? '+' : ''} 张
                    </Text>
                  </View>

                  <View style={styles.heroProgressTrack}>
                    <View
                      style={[
                        styles.heroProgressFill,
                        {
                          width: `${Math.min(
                            100,
                            Math.max(0, Math.round(annotationBreakdown.loadedAnnotationRatio * 100)),
                          )}%`,
                        },
                      ]}
                    />
                  </View>

                  {(annotationBreakdown.loadedAnnotatedCount > 0 ||
                    (isNasMode && (activeNasStarCounts?.totalRated ?? 0) > 0)) && (
                    <View style={styles.heroChipRow}>
                      {(isNasMode
                        ? (() => {
                            const s5 =
                              activeNasStarCounts?.star5 ?? annotationBreakdown.nasStars.star5;
                            const s4 =
                              activeNasStarCounts?.star4 ?? annotationBreakdown.nasStars.star4;
                            const s3 =
                              activeNasStarCounts?.star3 ?? annotationBreakdown.nasStars.star3;
                            const s2 =
                              activeNasStarCounts?.star2 ?? annotationBreakdown.nasStars.star2;
                            const s1 =
                              activeNasStarCounts?.star1 ?? annotationBreakdown.nasStars.star1;
                            return [
                              {
                                key: 'star5',
                                reviewTab: 'star_5' as ReviewFilterId,
                                label: `5★ 精选 ${s5}`,
                                count: s5,
                                color: AppTheme.accentWarm,
                                bg: 'rgba(255,179,71,0.14)',
                                border: 'rgba(255,179,71,0.42)',
                              },
                              {
                                key: 'star4',
                                reviewTab: 'star_4' as ReviewFilterId,
                                label: `4★ 优选 ${s4}`,
                                count: s4,
                                color: AppTheme.accent,
                                bg: 'rgba(77,163,255,0.14)',
                                border: 'rgba(77,163,255,0.42)',
                              },
                              {
                                key: 'star3',
                                reviewTab: 'star_3' as ReviewFilterId,
                                label: `3★ 入库 ${s3}`,
                                count: s3,
                                color: AppTheme.success,
                                bg: 'rgba(74,222,128,0.14)',
                                border: 'rgba(74,222,128,0.42)',
                              },
                              {
                                key: 'star2',
                                reviewTab: 'star_2' as ReviewFilterId,
                                label: `2★ 待定 ${s2}`,
                                count: s2,
                                color: '#EAB308',
                                bg: 'rgba(234,179,8,0.14)',
                                border: 'rgba(234,179,8,0.42)',
                              },
                              {
                                key: 'star1',
                                reviewTab: 'star_1' as ReviewFilterId,
                                label: `1★ 淘汰 ${s1}`,
                                count: s1,
                                color: AppTheme.danger,
                                bg: 'rgba(255,107,107,0.14)',
                                border: 'rgba(255,107,107,0.42)',
                              },
                            ];
                          })()
                        : [
                            {
                              key: 'keep',
                              reviewTab: 'keep' as ReviewFilterId,
                              label: `保留 ${annotationBreakdown.localDecisions.keep}`,
                              count: annotationBreakdown.localDecisions.keep,
                              color: AppTheme.success,
                              bg: 'rgba(74,222,128,0.14)',
                              border: 'rgba(74,222,128,0.42)',
                            },
                            {
                              key: 'favorite',
                              reviewTab: 'favorite' as ReviewFilterId,
                              label: `精选 ${annotationBreakdown.localDecisions.favorite}`,
                              count: annotationBreakdown.localDecisions.favorite,
                              color: AppTheme.accentWarm,
                              bg: 'rgba(255,179,71,0.14)',
                              border: 'rgba(255,179,71,0.42)',
                            },
                            {
                              key: 'trash',
                              reviewTab: 'trash' as ReviewFilterId,
                              label: `待删 ${annotationBreakdown.localDecisions.trash}`,
                              count: annotationBreakdown.localDecisions.trash,
                              color: AppTheme.danger,
                              bg: 'rgba(255,107,107,0.14)',
                              border: 'rgba(255,107,107,0.42)',
                            },
                          ]
                      )
                        .filter((chip) => chip.count > 0)
                        .map((chip) => (
                          <Pressable
                            key={chip.key}
                            onPress={() => {
                              if (Platform.OS !== 'web') {
                                void Haptics.selectionAsync().catch(() => {});
                              }
                              onOpenAnnotatedReviewTab(chip.reviewTab);
                            }}
                            hitSlop={5}
                            accessibilityRole="button"
                            accessibilityLabel={`查看并核对 ${chip.label}`}
                            style={({ pressed }) => [
                              styles.heroStatChip,
                              { backgroundColor: chip.bg, borderColor: chip.border },
                              pressed && { opacity: 0.78, transform: [{ scale: 0.96 }] },
                            ]}
                          >
                            <Text style={[styles.heroStatChipText, { color: chip.color }]}>
                              {chip.label}
                            </Text>
                            <Ionicons name="chevron-forward" size={11} color={chip.color} />
                          </Pressable>
                        ))}
                    </View>
                  )}
                </View>
              </>
            )}

            <View style={styles.heroDivider} />

            <View style={styles.heroBottomRow}>
              <Pressable onPress={onOpenPendingReview} style={styles.heroPendingPill}>
                <Ionicons
                  name={
                    isNasMode
                      ? 'cloud-upload-outline'
                      : annotationBreakdown.localDecisions.trash > 0
                        ? 'trash-outline'
                        : 'albums-outline'
                  }
                  size={15}
                  color={pendingItems.length > 0 ? AppTheme.accentWarm : AppTheme.textSecondary}
                />
                <Text style={styles.heroPendingText}>
                  {isNasMode
                    ? `待同步星标 ${pendingItems.length} 张`
                    : pendingItems.length > 0
                      ? `待结算 ${pendingItems.length} 张${trashBytes > 0 ? ` · ${formatBytes(trashBytes)}` : ''}`
                      : '待结算 0 张（点此查看已标汇总）'}
                </Text>
                <Ionicons name="chevron-forward" size={14} color={AppTheme.textSecondary} />
              </Pressable>

              <View style={styles.sortToggle}>
                {(
                  [
                    { id: 'newest', label: '最新' },
                    { id: 'oldest', label: '最早' },
                  ] as const
                ).map((opt) => (
                  <Pressable
                    key={opt.id}
                    onPress={() => onToggleSortOrder(opt.id)}
                    style={[styles.sortChip, sortOrder === opt.id && styles.sortChipActive]}
                  >
                    <Text
                      style={[
                        styles.sortChipText,
                        sortOrder === opt.id && { color: AppTheme.accentWarm },
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>

            <View style={styles.heroDivider} />
            <Pressable
              onPress={onOpenProgressGrid}
              accessibilityRole="button"
              accessibilityLabel="全屏缩略图进度定位"
              style={({ pressed }) => [styles.heroGridLocateRow, pressed && { opacity: 0.78 }]}
            >
              <Ionicons name="grid-outline" size={15} color={AppTheme.accentWarm} />
              <Text style={styles.heroGridLocateText}>全屏缩略图进度定位</Text>
              <Ionicons name="chevron-forward" size={14} color={AppTheme.textSecondary} />
            </Pressable>
          </View>

          {/* 智能初筛直达卡片（#9 P1-3） */}
          <Pressable
            onPress={onOpenQualityEntry}
            accessibilityRole="button"
            accessibilityLabel={
              suspectCount > 0
                ? `智能初筛已发现 ${suspectCount} 张疑点，点击进入疑点总览复核`
                : '打开智能初筛扫描清晰度、闭眼与曝光疑点'
            }
            style={({ pressed }) => [
              styles.qualityHomeEntryCard,
              suspectCount > 0 && styles.qualityHomeEntryCardActive,
              pressed && { opacity: 0.82 },
            ]}
          >
            <View
              style={[
                styles.qualityHomeIconBox,
                suspectCount > 0 && styles.qualityHomeIconBoxActive,
              ]}
            >
              <Ionicons
                name={suspectCount > 0 ? 'warning-outline' : 'scan-outline'}
                size={18}
                color={suspectCount > 0 ? AppTheme.accentWarm : AppTheme.accent}
              />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.rowTitle} numberOfLines={1}>
                {suspectCount > 0
                  ? `智能初筛 · 发现 ${suspectCount} 张疑点照片`
                  : '智能初筛（模糊 / 闭眼 / 过曝 / 连拍选优）'}
              </Text>
              <Text style={styles.rowDesc} numberOfLines={1}>
                {suspectCount > 0
                  ? '点此打开疑点总览与双图联动对比复核（仅辅助提示，不自动删图）'
                  : scannedQualityCount > 0
                    ? `已端侧分析 ${scannedQualityCount} 张 · 暂未发现明显疑点`
                    : '手动触发端侧清晰度、曝光与闭眼分析，仅辅助标记绝不自动删图'}
              </Text>
            </View>
            {suspectCount > 0 ? (
              <Pressable
                onPress={(e) => {
                  e.stopPropagation?.();
                  onOpenQualityScanSheet();
                }}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="打开智能初筛扫描面板"
                style={styles.qualityHomeScanBtn}
              >
                <Text style={styles.qualityHomeScanBtnText}>扫描设置</Text>
              </Pressable>
            ) : (
              <Ionicons name="chevron-forward" size={16} color={AppTheme.textSecondary} />
            )}
          </Pressable>

          {/* 本地图片缓存水位条 */}
          <Pressable
            onPress={() => router.push('/tools/storage-center' as Href)}
            accessibilityRole="button"
            accessibilityLabel="打开本地存储治理"
            style={({ pressed }) => [
              styles.storageQuotaStrip,
              showStorageWarn && styles.storageQuotaStripWarn,
              pressed && { opacity: 0.8 },
            ]}
          >
            <Ionicons
              name={showStorageWarn ? 'warning-outline' : 'layers-outline'}
              size={15}
              color={showStorageWarn ? AppTheme.accentWarm : AppTheme.success}
            />
            <Text style={styles.storageQuotaText} numberOfLines={1}>
              本地图片缓存 {formatBytesHuman(quickCacheUsage.totalBytes)} / {maxImageCacheMb} MB
            </Text>
            {showStorageWarn && (
              <View style={styles.storageQuotaWarnBadge}>
                <Text style={styles.storageQuotaWarnBadgeText}>
                  {anomalyCount > 0
                    ? `${anomalyCount} 项异常`
                    : `${Math.round(usageRatio * 100)}%`}
                </Text>
              </View>
            )}
            <View style={styles.storageQuotaCta}>
              <Text style={styles.storageQuotaCtaText}>存储治理</Text>
              <Ionicons name="chevron-forward" size={13} color={AppTheme.accentWarm} />
            </View>
          </Pressable>

          {hasMoreAssets && (
            <Pressable
              onPress={onLoadMoreAssets}
              disabled={loadingMore}
              style={({ pressed }) => [styles.loadMoreCard, pressed && { opacity: 0.78 }]}
            >
              {loadingMore ? (
                <ActivityIndicator size="small" color={AppTheme.accentWarm} />
              ) : (
                <Ionicons name="cloud-download-outline" size={16} color={AppTheme.accentWarm} />
              )}
              <Text style={styles.loadMoreText}>
                {loadingMore
                  ? '正在加载下一批媒体...'
                  : `加载更多媒体（已载入 ${allAssetsCount} 张照片，滑卡末尾亦自动续载）`}
              </Text>
            </Pressable>
          )}

          {/* 智能分类 grouped list */}
          <Text style={styles.groupHeader}>智能分类</Text>
          <View style={styles.groupedCard}>
            {visibleSmartScopes.map((sc, idx) => {
              const count = scopeCounts[sc.id];
              return (
                <React.Fragment key={sc.id}>
                  {idx > 0 && <View style={styles.rowDivider} />}
                  <Pressable
                    onPress={() => onOpenScopeDeck(sc.id)}
                    style={({ pressed }) => [styles.listRow, pressed && styles.listRowPressed]}
                  >
                    <View style={[styles.rowIconBox, { borderColor: `${sc.tint}44` }]}>
                      <Ionicons
                        name={sc.icon as React.ComponentProps<typeof Ionicons>['name']}
                        size={17}
                        color={sc.tint}
                      />
                    </View>
                    <View style={styles.rowTextCol}>
                      <Text style={styles.rowTitle}>{sc.title}</Text>
                      <Text style={styles.rowDesc}>{sc.desc}</Text>
                    </View>
                    <Text style={[styles.rowCount, count === 0 && { opacity: 0.45 }]}>{count}</Text>
                    <Ionicons name="chevron-forward" size={16} color={AppTheme.textSecondary} />
                  </Pressable>
                </React.Fragment>
              );
            })}
          </View>

          {/* 按月份整理切片 */}
          {monthSlices.length > 0 && (
            <>
              <Text style={styles.groupHeader}>按月份整理</Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.monthRow}
              >
                {monthSlices.map((ms) => (
                  <Pressable
                    key={ms.key}
                    onPress={() => onOpenScopeDeck('all', ms.key)}
                    style={({ pressed }) => [styles.monthCard, pressed && { opacity: 0.78 }]}
                  >
                    <Text style={styles.monthLabel}>{ms.label}</Text>
                    <Text style={styles.monthCount}>
                      待筛 {ms.unreviewed} / {ms.total}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            </>
          )}

          {/* 双模式手势与安全感定心提示条（#9 P0-5） */}
          {isNasMode ? (
            <View style={styles.nasCompactRuleStrip}>
              <Ionicons name="hand-left-outline" size={15} color={AppTheme.accentWarm} />
              <Text style={styles.nasCompactRuleText}>
                {isPhoomUp
                  ? 'Phoom 上滑手势：上滑 1★ 淘汰 · 下滑暂跳过 · 左右切图 · 底栏直打 3★ 入库 / 4★ 优选 / 5★ 精选（微批自动同步群晖，绝不直接物理删原片）'
                  : '四向手势：左滑 1★ 淘汰 · 右滑 3★ 入库 · 上滑 5★ 精选 · 底栏 4★ 优选 · 下滑暂跳过（微批自动同步群晖星标，绝不直接物理删原片）'}
              </Text>
            </View>
          ) : (
            <>
              <View style={styles.localSafetyRuleStrip}>
                <Ionicons name="shield-checkmark-outline" size={15} color={AppTheme.success} />
                <Text style={styles.localSafetyRuleText}>
                  {isPhoomUp
                    ? '安全机制：上滑仅移入「待删暂存池」（绝不立即删图），结算二次确认并经系统弹窗授权后才移入系统「最近删除」（30 天内可恢复）。'
                    : '安全机制：左滑仅移入「待删暂存池」（右滑保留 · 上滑精选 · 下滑暂跳过），结算二次确认后才移入系统「最近删除」（30 天内可恢复）。'}
                </Text>
              </View>

              <Text style={styles.groupHeader}>常用相册胶囊</Text>
              <View style={styles.groupedCard}>
                {activeCapsules.map((cap, idx) => (
                  <React.Fragment key={cap.id}>
                    {idx > 0 && <View style={styles.rowDivider} />}
                    <Pressable
                      onPress={() => onOpenScopeDeck('all')}
                      style={({ pressed }) => [styles.listRow, pressed && styles.listRowPressed]}
                    >
                      <View style={[styles.monogramCircle, { borderColor: `${cap.accentColor}88` }]}>
                        <Text style={[styles.monogramCircleText, { color: cap.accentColor }]}>
                          {getCapsuleMonogram(cap.label)}
                        </Text>
                      </View>
                      <View style={styles.rowTextCol}>
                        <Text style={styles.rowTitle}>{cap.label}</Text>
                        <Text style={styles.rowDesc}>
                          {cap.targetAlbumName
                            ? `滑卡台点击胶囊可归入系统相册「${cap.targetAlbumName}」`
                            : `写回群晖 ${cap.starRating}★ 星标`}
                        </Text>
                      </View>
                      <Ionicons name="chevron-forward" size={16} color={AppTheme.textSecondary} />
                    </Pressable>
                  </React.Fragment>
                ))}
              </View>
            </>
          )}

          {!isNasMode &&
            (resetConfirmOpen ? (
              <View style={styles.resetConfirmBox}>
                <Text style={styles.resetConfirmText}>
                  确定清空本机已审保留进度吗？（待结算草稿队列仍保留）
                </Text>
                <View style={{ flexDirection: 'row', gap: 10 }}>
                  <Pressable onPress={onCancelResetConfirm} style={styles.resetCancelBtn}>
                    <Text style={styles.resetText}>取消</Text>
                  </Pressable>
                  <Pressable onPress={onConfirmResetReviewed} style={styles.resetDangerBtn}>
                    <Text style={styles.resetDangerText}>确定重置</Text>
                  </Pressable>
                </View>
              </View>
            ) : (
              <Pressable onPress={onResetPress} style={styles.resetBtn}>
                <Text style={styles.resetText}>重置本机已审记录</Text>
              </Pressable>
            ))}
        </ResponsiveContainer>
      </ScrollView>

      {/* 底部常驻拇指浮岛 */}
      <View
        style={[
          styles.stickyResumeBar,
          { paddingBottom: Math.max(insets.bottom + 6, 14) },
        ]}
      >
        <ResponsiveContainer
          maxWidth={Math.min(layout.contentMaxWidth, 980)}
          style={styles.stickyResumeInner}
        >
          {pendingItems.length > 0 && (
            <Pressable
              onPress={onStickySyncPress}
              disabled={submitting}
              accessibilityRole="button"
              accessibilityLabel={
                isNasMode
                  ? `一键同步 ${pendingItems.length} 张星标草稿`
                  : `前往待结算队列，共 ${pendingItems.length} 张`
              }
              style={({ pressed }) => [
                styles.stickySyncBtn,
                submitting && { opacity: 0.6 },
                pressed && !submitting && { opacity: 0.8 },
              ]}
            >
              {submitting ? (
                <ActivityIndicator size="small" color={AppTheme.accentWarm} />
              ) : (
                <Ionicons
                  name={isNasMode ? 'cloud-upload-outline' : 'layers-outline'}
                  size={16}
                  color={AppTheme.accentWarm}
                />
              )}
              <Text style={styles.stickySyncText} numberOfLines={1}>
                {isNasMode ? `同步 ${pendingItems.length} 张` : `复核结算 ${pendingItems.length} 张`}
              </Text>
            </Pressable>
          )}

          <Pressable
            onPress={() => {
              if (isNasMode && (!fotoSid || !nasCfg.host)) {
                onOpenNasLogin();
                return;
              }
              if (activePrimaryPoolCount === 0 && pendingItems.length > 0) {
                onOpenPendingReview();
                return;
              }
              onOpenScopeDeck(activePrimaryScope);
            }}
            disabled={loading && activePrimaryPoolCount === 0}
            accessibilityRole="button"
            accessibilityLabel="开始或继续评审"
            style={({ pressed }) => [
              styles.stickyResumeBtn,
              loading && activePrimaryPoolCount === 0 && { opacity: 0.6 },
              pressed && { opacity: 0.86 },
            ]}
          >
            {loading && activePrimaryPoolCount === 0 ? (
              <ActivityIndicator size="small" color="#090D14" />
            ) : (
              <Ionicons name="play" size={16} color="#090D14" />
            )}
            <Text style={styles.stickyResumeText} numberOfLines={1}>
              {isNasMode && (!fotoSid || !nasCfg.host)
                ? '先连接群晖 NAS'
                : loading && activePrimaryPoolCount === 0
                  ? '正在加载当前范围...'
                  : activePrimaryPoolCount > 0
                    ? activePrimaryResumeIndex > 0
                      ? `继续评审 · 第 ${activePrimaryResumeIndex + 1}/${activePrimaryPoolCount} 张`
                      : `开始评审（待审 ${activePrimaryPoolCount} 张）`
                    : pendingItems.length > 0
                      ? `前往复核结算 (${pendingItems.length})`
                      : '当前范围暂无待审照片'}
            </Text>
          </Pressable>
        </ResponsiveContainer>
      </View>

      {modalsSlot}
      <FloatingDebugOverlay hostScope="modal-screen" />
    </View>
  );
}
