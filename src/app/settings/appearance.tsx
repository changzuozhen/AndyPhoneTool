import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { SectionHeader } from '@/components/SectionHeader';
import { AppIconSettingsCard } from '@/components/settings/AppIconSettingsCard';
import {
  SettingsSubPageShell,
  navigateSettingsBack,
  settingsSharedStyles as styles,
  useSettingsFeedback,
} from '@/components/settings/SettingsSectionPrimitives';
import { InteractiveRow } from '@/components/ui';
import { AppTheme } from '@/constants/theme';
import { getRuntimeBuildProvenance } from '@/lib/build-provenance/runtimeProvenance';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import {
  clearPinnedToolIds,
  clearRecentToolIds,
  loadToolHubPreferences,
  subscribeToolHubPreferences,
  type ToolHubPreferences,
} from '@/lib/tools/toolPreferences';

export default function SettingsAppearanceScreen() {
  const router = useRouter();
  const layout = useResponsiveLayout();
  const buildProvenance = useMemo(() => getRuntimeBuildProvenance(), []);
  const { banner, showBanner, haptic, isMountedRef } = useSettingsFeedback();

  const [toolHubPrefs, setToolHubPrefs] = useState<ToolHubPreferences>({
    pinnedIds: [],
    recentIds: [],
  });

  const refreshHub = useCallback(async () => {
    const next = await loadToolHubPreferences().catch(() => null);
    if (isMountedRef.current && next) setToolHubPrefs(next);
  }, [isMountedRef]);

  useEffect(() => {
    const unsub = subscribeToolHubPreferences((next) => {
      if (isMountedRef.current) setToolHubPrefs(next);
    });
    return unsub;
  }, [isMountedRef]);

  useFocusEffect(
    useCallback(() => {
      void refreshHub();
    }, [refreshHub]),
  );

  const handleClearRecentTools = useCallback(async () => {
    haptic('selection');
    const next = await clearRecentToolIds();
    if (isMountedRef.current) setToolHubPrefs(next);
    showBanner('success', '已清空首页最近使用记录');
  }, [haptic, isMountedRef, showBanner]);

  const handleClearPinnedTools = useCallback(async () => {
    haptic('selection');
    const next = await clearPinnedToolIds();
    if (isMountedRef.current) setToolHubPrefs(next);
    showBanner('success', '已重置首页全部置顶工具');
  }, [haptic, isMountedRef, showBanner]);

  return (
    <SettingsSubPageShell
      title="外观与工作台"
      onBack={() => navigateSettingsBack(router)}
      onRefresh={() => void refreshHub()}
      banner={banner}
    >
      <View style={styles.section}>
        <SectionHeader title="外观、图标与开机图" />
        <AppIconSettingsCard
          buildProvenance={buildProvenance}
          onFeedback={showBanner}
        />
        <InteractiveRow
          title="Design Tokens 与组件规范预览"
          subtitle="查看调色板、可交互 vs 只读视觉规范及组件实时沙盒"
          icon="color-palette-outline"
          trailing="chevron"
          onPress={() => router.navigate('/tools/design-system' as Href)}
        />
      </View>

      <View style={styles.section}>
        <SectionHeader title="首页工作台偏好" />
        <View style={styles.card}>
          <View style={styles.statsPairRow}>
            <View style={styles.statTile}>
              <Text style={styles.statValue}>{toolHubPrefs.pinnedIds.length}</Text>
              <Text style={styles.statLabel}>已置顶工具</Text>
            </View>
            <View style={styles.statTile}>
              <Text style={styles.statValue}>{toolHubPrefs.recentIds.length}</Text>
              <Text style={styles.statLabel}>最近使用记录</Text>
            </View>
          </View>

          <View style={[styles.dualBtnRow, layout.isCompact && styles.dualBtnColumn]}>
            <Pressable
              style={({ pressed }) => [
                styles.secondaryBtn,
                !layout.isCompact && styles.flexBtn,
                pressed && styles.pressed,
                toolHubPrefs.recentIds.length === 0 && styles.disabledOpacity,
              ]}
              disabled={toolHubPrefs.recentIds.length === 0}
              onPress={() => void handleClearRecentTools()}
            >
              <Ionicons name="time-outline" size={16} color={AppTheme.textPrimary} />
              <Text style={styles.secondaryBtnText}>清空最近使用</Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [
                styles.secondaryBtn,
                !layout.isCompact && styles.flexBtn,
                pressed && styles.pressed,
                toolHubPrefs.pinnedIds.length === 0 && styles.disabledOpacity,
              ]}
              disabled={toolHubPrefs.pinnedIds.length === 0}
              onPress={() => void handleClearPinnedTools()}
            >
              <Ionicons name="pin-outline" size={16} color={AppTheme.textPrimary} />
              <Text style={styles.secondaryBtnText}>重置全部置顶</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </SettingsSubPageShell>
  );
}
