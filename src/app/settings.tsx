import { Ionicons } from '@expo/vector-icons';
import { Stack, useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { DeviceHandoffModal } from '@/components/handoff/DeviceHandoffModal';
import { ResponsiveContainer } from '@/components/ResponsiveContainer';
import { ScreenHeader } from '@/components/ScreenHeader';
import {
  SettingsMindMap,
  type SettingsDomainLiveState,
} from '@/components/settings/SettingsMindMap';
import {
  SettingsFeedbackBanner,
  settingsSharedStyles,
  useSettingsFeedback,
} from '@/components/settings/SettingsSectionPrimitives';
import { AppLayout, AppTheme } from '@/constants/theme';
import { getRuntimeBuildProvenance } from '@/lib/build-provenance/runtimeProvenance';
import { useFloatingDebugPreferences } from '@/lib/diagnostics/debugPreferences';
import { usePerfHudPreferences } from '@/lib/diagnostics/perfHudPrefs';
import { countEnabledPerfMonitors } from '@/lib/diagnostics/perfMonitorModel';
import { usePerfMonitorPreferences } from '@/lib/diagnostics/perfMonitorPrefs';
import type { HandoffApplySummary } from '@/lib/handoff/handoffRuntime';
import {
  DEFAULT_OVERLAY_PREFS,
  loadOverlayPrefs,
  subscribeOverlayPrefs,
} from '@/lib/netSpeedOverlay';
import {
  DECK_LAYOUT_PRESET_LABELS,
  DEFAULT_DECK_DISPLAY_CONFIG,
  type DeckDisplayConfig,
} from '@/lib/photo-cull/deckDisplayModel';
import {
  getCachedQuickImageCacheUsage,
  measureQuickImageCacheUsageAsync,
  type QuickImageCacheUsage,
} from '@/lib/photo-cull/imageCacheManager';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import {
  SETTINGS_QUICK_SEARCH_TAGS,
  matchSettingsDomains,
  type SettingsDomainId,
  type SettingsDomainNode,
} from '@/lib/settings/settingsMapModel';
import {
  computeQuotaUsageTone,
  formatStorageQuotaMbLabel,
} from '@/lib/settings/settingsModel';
import {
  loadDeckDisplayConfig,
  loadGlobalPhotoCullUiPrefs,
  subscribeDeckDisplayConfig,
  subscribeGlobalPhotoCullUiPrefs,
  type GlobalPhotoCullUiPrefs,
} from '@/lib/settings/settingsSync';
import {
  loadStorageCachePolicy,
  subscribeStorageCachePolicy,
} from '@/lib/storage/storageInspector';
import {
  DEFAULT_STORAGE_CACHE_POLICY,
  formatBytesHuman,
} from '@/lib/storage/storagePolicy';
import type { StorageCachePolicyPrefs } from '@/lib/storage/storageTypes';
import {
  inspectNasSharedCredentialStatus,
  subscribeNasAuthChanges,
  type NasSharedCredentialStatus,
} from '@/lib/synology/nasKeychain';
import {
  loadToolHubPreferences,
  subscribeToolHubPreferences,
  type ToolHubPreferences,
} from '@/lib/tools/toolPreferences';
import type { OverlayConfig } from 'net-speed-overlay';

export default function GlobalSettingsHubScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();
  const debugPrefs = useFloatingDebugPreferences();
  const perfPrefs = usePerfMonitorPreferences();
  const perfHudConfig = usePerfHudPreferences();
  const buildProvenance = useMemo(() => getRuntimeBuildProvenance(), []);
  const { banner, showBanner, haptic, isMountedRef } = useSettingsFeedback();

  const [searchQuery, setSearchQuery] = useState('');
  const [handoffModalState, setHandoffModalState] = useState<{
    visible: boolean;
    mode: 'send' | 'receive';
  }>({ visible: false, mode: 'send' });

  const [nasStatus, setNasStatus] = useState<NasSharedCredentialStatus | null>(null);
  const [storagePolicy, setStoragePolicy] = useState<StorageCachePolicyPrefs>(
    DEFAULT_STORAGE_CACHE_POLICY,
  );
  const [cacheUsage, setCacheUsage] = useState<QuickImageCacheUsage>(() =>
    getCachedQuickImageCacheUsage(),
  );
  const [photoCullUi, setPhotoCullUi] = useState<GlobalPhotoCullUiPrefs>({
    prefs: {
      gestureMode: 'four_way',
      sortOrder: 'newest',
      nasSpace: 'shared',
      autoSyncNasRatings: true,
    },
    pinnedExifHud: false,
    faceGuideSeen: false,
  });
  const [deckDisplay, setDeckDisplay] = useState<DeckDisplayConfig>(
    DEFAULT_DECK_DISPLAY_CONFIG,
  );
  const [overlayPrefs, setOverlayPrefs] = useState<OverlayConfig>(DEFAULT_OVERLAY_PREFS);
  const [toolHubPrefs, setToolHubPrefs] = useState<ToolHubPreferences>({
    pinnedIds: [],
    recentIds: [],
  });

  const refreshNasStatus = useCallback(async () => {
    try {
      const next = await inspectNasSharedCredentialStatus();
      if (isMountedRef.current) setNasStatus(next);
    } catch {
      // 忽略单次状态读取异常
    }
  }, [isMountedRef]);

  const refreshAll = useCallback(async () => {
    const [policy, nas, cullUi, nextDeckDisplay, overlay, hub, usage] = await Promise.all([
      loadStorageCachePolicy().catch(() => null),
      inspectNasSharedCredentialStatus().catch(() => null),
      loadGlobalPhotoCullUiPrefs().catch(() => null),
      loadDeckDisplayConfig().catch(() => null),
      loadOverlayPrefs().catch(() => null),
      loadToolHubPreferences().catch(() => null),
      measureQuickImageCacheUsageAsync({ maxAgeMs: 10_000 }).catch(() => null),
    ]);
    if (!isMountedRef.current) return;
    if (policy) setStoragePolicy(policy);
    if (nas) setNasStatus(nas);
    if (cullUi) setPhotoCullUi(cullUi);
    if (nextDeckDisplay) setDeckDisplay(nextDeckDisplay);
    if (overlay) setOverlayPrefs(overlay);
    if (hub) setToolHubPrefs(hub);
    if (usage) setCacheUsage(usage);
  }, [isMountedRef]);

  useEffect(() => {
    const unsubPolicy = subscribeStorageCachePolicy((next) => {
      if (isMountedRef.current) setStoragePolicy(next);
    });
    const unsubNas = subscribeNasAuthChanges(() => {
      void refreshNasStatus();
    });
    const unsubCull = subscribeGlobalPhotoCullUiPrefs((next) => {
      if (isMountedRef.current) setPhotoCullUi(next);
    });
    const unsubDeck = subscribeDeckDisplayConfig((next) => {
      if (isMountedRef.current) setDeckDisplay(next);
    });
    const unsubOverlay = subscribeOverlayPrefs((next) => {
      if (isMountedRef.current) setOverlayPrefs(next);
    });
    const unsubHub = subscribeToolHubPreferences((next) => {
      if (isMountedRef.current) setToolHubPrefs(next);
    });

    return () => {
      unsubPolicy();
      unsubNas();
      unsubCull();
      unsubDeck();
      unsubOverlay();
      unsubHub();
    };
  }, [isMountedRef, refreshNasStatus]);

  useFocusEffect(
    useCallback(() => {
      void refreshAll();
    }, [refreshAll]),
  );

  const searchResult = useMemo(
    () => matchSettingsDomains(searchQuery),
    [searchQuery],
  );

  const liveStates = useMemo<Record<SettingsDomainId, SettingsDomainLiveState>>(() => {
    const activeSessions =
      (nasStatus?.fotoLoggedIn ? 1 : 0) + (nasStatus?.downloadStationLoggedIn ? 1 : 0);
    const quotaTone = computeQuotaUsageTone(
      cacheUsage.totalBytes,
      storagePolicy.maxImageCacheMb,
    );
    const enabledPerfCount = countEnabledPerfMonitors(perfPrefs);
    const presetLabel =
      deckDisplay.presetId === 'custom'
        ? '自定义布局'
        : DECK_LAYOUT_PRESET_LABELS[deckDisplay.presetId];
    const gestureLabel =
      photoCullUi.prefs.gestureMode === 'phoom_up' ? 'Phoom上滑' : '四向快筛';
    const unitLabel = overlayPrefs.unitMode === 'bit' ? 'Mbps' : 'MB/s';

    return {
      account: {
        statusText: nasStatus
          ? activeSessions > 0
            ? `NAS 已连 ${activeSessions} 会话 · ${nasStatus.deviceTrusted ? '2FA免验' : '需验证'}`
            : 'NAS 未登录 · 可扫码接续'
          : '正在读取 NAS 状态…',
        badgeText: activeSessions > 0 ? '已登录' : '待连接',
        badgeTone: activeSessions > 0 ? 'success' : 'neutral',
      },
      cull: {
        statusText: `${gestureLabel} · ${presetLabel}${deckDisplay.showExifHud ? ' · EXIF' : ''}`,
        badgeText: photoCullUi.prefs.autoSyncNasRatings ? '星标上云' : undefined,
        badgeTone: photoCullUi.prefs.autoSyncNasRatings ? 'accent' : 'neutral',
      },
      storage: {
        statusText: `${formatBytesHuman(cacheUsage.totalBytes)} / ${formatStorageQuotaMbLabel(storagePolicy.maxImageCacheMb)}`,
        badgeText:
          quotaTone.tone === 'danger'
            ? '已超额'
            : quotaTone.tone === 'warn'
              ? '接近上限'
              : quotaTone.percentText,
        badgeTone:
          quotaTone.tone === 'danger'
            ? 'danger'
            : quotaTone.tone === 'warn'
              ? 'warn'
              : 'neutral',
      },
      monitor: {
        statusText: `HUD ${perfHudConfig.enabled ? '开启' : '关闭'} · ${unitLabel} · 监控 ${enabledPerfCount}/3`,
        badgeText: perfHudConfig.enabled ? 'HUD 运行' : undefined,
        badgeTone: perfHudConfig.enabled ? 'accent' : 'neutral',
      },
      appearance: {
        statusText: `置顶 ${toolHubPrefs.pinnedIds.length} · 最近 ${toolHubPrefs.recentIds.length}`,
        badgeText: buildProvenance ? buildProvenance.variant.toUpperCase() : undefined,
        badgeTone: 'neutral',
      },
      diagnostics: {
        statusText: `调试胶囊 ${debugPrefs.enabled ? '开' : '关'} · ${buildProvenance?.commitShort ?? 'DEV'}`,
        badgeText: debugPrefs.enabled ? '调试中' : undefined,
        badgeTone: debugPrefs.enabled ? 'warn' : 'neutral',
      },
    };
  }, [
    buildProvenance,
    cacheUsage.totalBytes,
    debugPrefs.enabled,
    deckDisplay.presetId,
    deckDisplay.showExifHud,
    nasStatus,
    overlayPrefs.unitMode,
    perfHudConfig.enabled,
    perfPrefs,
    photoCullUi.prefs.autoSyncNasRatings,
    photoCullUi.prefs.gestureMode,
    storagePolicy.maxImageCacheMb,
    toolHubPrefs.pinnedIds.length,
    toolHubPrefs.recentIds.length,
  ]);

  const handleSelectDomain = useCallback(
    (domain: SettingsDomainNode) => {
      haptic('selection');
      router.navigate(domain.route as Href);
    },
    [haptic, router],
  );

  return (
    <View style={settingsSharedStyles.root}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenHeader
        title="全局设置中心"
        onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))}
        maxWidth={960}
        rightSlot={
          <Pressable
            style={({ pressed }) => [
              settingsSharedStyles.headerIconBtn,
              pressed && settingsSharedStyles.pressed,
            ]}
            onPress={() => {
              haptic('selection');
              void refreshAll();
            }}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="刷新设置状态"
          >
            <Ionicons name="refresh-outline" size={18} color={AppTheme.textPrimary} />
          </Pressable>
        }
      />

      <SettingsFeedbackBanner banner={banner} />

      <ScrollView
        contentContainerStyle={[
          settingsSharedStyles.scrollContent,
          { paddingBottom: Math.max(insets.bottom, 16) + 32 },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <ResponsiveContainer maxWidth={960} style={settingsSharedStyles.body}>
          {/* 实时关键词搜索 + 快捷定位标签 */}
          <View style={styles.searchCard}>
            <View style={styles.searchInputRow}>
              <Ionicons name="search-outline" size={17} color={AppTheme.textSecondary} />
              <TextInput
                style={styles.searchInput}
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder="搜索设置项：穿透 / 掉帧 / 2FA / 缓存 / 图标 / EXIF / 日志 / 扫码"
                placeholderTextColor={AppTheme.textSecondary}
                returnKeyType="search"
                autoCorrect={false}
                autoCapitalize="none"
                clearButtonMode="while-editing"
              />
              {searchQuery.length > 0 ? (
                <Pressable
                  hitSlop={8}
                  onPress={() => setSearchQuery('')}
                  accessibilityRole="button"
                  accessibilityLabel="清空搜索"
                >
                  <Ionicons name="close-circle" size={18} color={AppTheme.textSecondary} />
                </Pressable>
              ) : null}
            </View>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.quickTagsRow}
            >
              {SETTINGS_QUICK_SEARCH_TAGS.map((tag) => {
                const active = searchQuery.trim().toLowerCase() === tag.toLowerCase();
                return (
                  <Pressable
                    key={tag}
                    style={({ pressed }) => [
                      styles.quickTagPill,
                      active && styles.quickTagPillActive,
                      pressed && settingsSharedStyles.pressed,
                    ]}
                    onPress={() => {
                      haptic('selection');
                      setSearchQuery(active ? '' : tag);
                    }}
                  >
                    <Text
                      style={[
                        styles.quickTagText,
                        active && styles.quickTagTextActive,
                      ]}
                    >
                      {tag}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>

          {searchResult.isFiltered && searchResult.matches.length === 0 ? (
            <View style={styles.emptySearchHint}>
              <Ionicons name="search-outline" size={16} color={AppTheme.accentWarm} />
              <Text style={styles.emptySearchText}>
                未找到匹配「{searchResult.query}」的设置域，请尝试上方快捷词
              </Text>
            </View>
          ) : null}

          {/* 脑图式 6 大设置域总览 */}
          <SettingsMindMap
            isWide={layout.isWide}
            liveStates={liveStates}
            searchResult={searchResult}
            onSelectDomain={handleSelectDomain}
          />

          {/* 快捷入口：跨设备扫码接续 */}
          <View style={settingsSharedStyles.handoffCard}>
            <View style={settingsSharedStyles.handoffHead}>
              <View style={settingsSharedStyles.handoffIconWrap}>
                <Ionicons name="qr-code-outline" size={20} color={AppTheme.accent} />
              </View>
              <View style={settingsSharedStyles.handoffTextCol}>
                <Text style={settingsSharedStyles.handoffTitle}>跨设备扫码接续</Text>
                <Text style={settingsSharedStyles.handoffSubtitle}>
                  局域网免密直传 / 离线口令单码 · 同步 NAS 配置、审片预设、书签与偏好（不共享 _sid）
                </Text>
              </View>
            </View>
            <View
              style={[
                settingsSharedStyles.handoffBtnRow,
                layout.isCompact && settingsSharedStyles.dualBtnColumn,
              ]}
            >
              <Pressable
                style={({ pressed }) => [
                  settingsSharedStyles.handoffPrimaryBtn,
                  !layout.isCompact && settingsSharedStyles.flexBtn,
                  pressed && settingsSharedStyles.pressed,
                ]}
                onPress={() => {
                  haptic('selection');
                  setHandoffModalState({ visible: true, mode: 'send' });
                }}
              >
                <Ionicons name="share-outline" size={16} color="#090D14" />
                <Text style={settingsSharedStyles.handoffPrimaryBtnText}>
                  分享配置到新设备
                </Text>
              </Pressable>
              <Pressable
                style={({ pressed }) => [
                  settingsSharedStyles.handoffSecondaryBtn,
                  !layout.isCompact && settingsSharedStyles.flexBtn,
                  pressed && settingsSharedStyles.pressed,
                ]}
                onPress={() => {
                  haptic('selection');
                  setHandoffModalState({ visible: true, mode: 'receive' });
                }}
              >
                <Ionicons name="scan-outline" size={16} color={AppTheme.accent} />
                <Text style={settingsSharedStyles.handoffSecondaryBtnText}>
                  扫码接收配置
                </Text>
              </Pressable>
            </View>
          </View>
        </ResponsiveContainer>
      </ScrollView>

      <DeviceHandoffModal
        visible={handoffModalState.visible}
        initialMode={handoffModalState.mode}
        onClose={() => setHandoffModalState((prev) => ({ ...prev, visible: false }))}
        onImportApplied={(summary: HandoffApplySummary) => {
          void refreshAll();
          if (summary.twoFactorRequired) {
            showBanner(
              'warn',
              `已接续 ${summary.senderLabel} 的配置（需输入 2FA 动态码完成 NAS 登录）`,
            );
          } else {
            showBanner(
              'success',
              `已接续 ${summary.senderLabel} 的配置（${summary.presetsImported} 预设 · ${summary.bookmarksImported} 书签）`,
            );
          }
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  searchCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: AppLayout.cardRadius,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 12,
    gap: 10,
  },
  searchInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 40,
    borderRadius: 10,
    paddingHorizontal: 10,
    backgroundColor: AppTheme.background,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  searchInput: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 13.5,
    paddingVertical: 0,
  },
  quickTagsRow: {
    gap: 6,
    paddingVertical: 1,
  },
  quickTagPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
  },
  quickTagPillActive: {
    borderColor: AppTheme.accent,
    backgroundColor: 'rgba(77,163,255,0.16)',
  },
  quickTagText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  quickTagTextActive: {
    color: AppTheme.accent,
  },
  emptySearchHint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: 'rgba(255,179,71,0.1)',
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.3)',
  },
  emptySearchText: {
    flex: 1,
    color: AppTheme.accentWarm,
    fontSize: 12.5,
  },
});
