import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  View,
  type ImageSourcePropType,
} from 'react-native';

import { DebugIconPreview } from '@/components/DebugIconPreview';
import { AppLayout, AppTheme } from '@/constants/theme';
import {
  APP_ICON_THEMES,
  getAppIconThemeMeta,
  type AppIconThemeId,
  type AppIconThemeMeta,
} from '@/lib/appearance/appIconModel';
import {
  APP_ICON_THUMB_SOURCES,
  isAppIconSwitchSupported,
  saveAndApplyAppIconPreferences,
  useAppIconPreferences,
} from '@/lib/appearance/appIconService';
import type { AppBuildProvenance } from '@/lib/build-provenance/buildProvenance';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';

const SPLASH_THUMB_SOURCES: Record<AppIconThemeId, ImageSourcePropType> = {
  dial: require('@/assets/images/brand/thumb-splash-dial.png'),
  multitool: require('@/assets/images/brand/thumb-splash-multitool.png'),
  deck: require('@/assets/images/brand/thumb-splash-deck.png'),
  prism: require('@/assets/images/brand/thumb-splash-prism.png'),
};

const MONO_FONT = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

type Props = {
  buildProvenance: AppBuildProvenance | null;
  onFeedback?: (tone: 'success' | 'warn' | 'danger', message: string) => void;
};

export function AppIconSettingsCard({ buildProvenance, onFeedback }: Props) {
  const layout = useResponsiveLayout();
  const prefs = useAppIconPreferences();
  const [busy, setBusy] = useState(false);
  const [inlineNotice, setInlineNotice] = useState<{
    tone: 'warn' | 'danger';
    message: string;
  } | null>(null);

  const selectedMeta = useMemo(
    () => getAppIconThemeMeta(prefs.selectedTheme),
    [prefs.selectedTheme],
  );
  const nativeSupported = useMemo(() => isAppIconSwitchSupported(), []);

  const haptic = useCallback((kind: 'selection' | 'success' | 'warn') => {
    if (Platform.OS === 'web') return;
    if (kind === 'selection') {
      void Haptics.selectionAsync().catch(() => {});
    } else if (kind === 'success') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } else {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
    }
  }, []);

  const handleSelectTheme = useCallback(
    async (theme: AppIconThemeMeta) => {
      if (busy) return;
      haptic('selection');
      setBusy(true);
      setInlineNotice(null);
      try {
        const res = await saveAndApplyAppIconPreferences({ selectedTheme: theme.id });
        if (res.prefs.debugInfoMode) {
          haptic('success');
          onFeedback?.(
            'success',
            `已预设待恢复图标为「${theme.title}」，关闭调试模式后生效`,
          );
        } else if (Platform.OS === 'web') {
          haptic('success');
          onFeedback?.('success', `已切换网页 Favicon 预览为「${theme.title}」`);
        } else if (res.nativeApplied) {
          haptic('success');
          onFeedback?.('success', `已切换桌面图标为「${theme.title}」`);
        } else if (res.error) {
          haptic('warn');
          setInlineNotice({
            tone: res.nativeSupported ? 'danger' : 'warn',
            message: res.error,
          });
          onFeedback?.(res.nativeSupported ? 'danger' : 'warn', res.error);
        }
      } finally {
        setBusy(false);
      }
    },
    [busy, haptic, onFeedback],
  );

  const handleToggleDebugMode = useCallback(
    async (nextDebug: boolean) => {
      if (busy) return;
      haptic('selection');
      setBusy(true);
      setInlineNotice(null);
      try {
        const res = await saveAndApplyAppIconPreferences({ debugInfoMode: nextDebug });
        if (Platform.OS === 'web') {
          onFeedback?.(
            'warn',
            nextDebug
              ? '已开启调试图标预览（Web 端仅预览 7 行构建信息图标）'
              : `已关闭调试图标预览，恢复「${selectedMeta.shortTitle}」`,
          );
        } else if (res.nativeApplied) {
          haptic('success');
          onFeedback?.(
            'success',
            nextDebug
              ? '已切换为 7 行构建溯源调试图标'
              : `已关闭调试模式，桌面图标已恢复为「${selectedMeta.title}」`,
          );
        } else if (res.error) {
          haptic('warn');
          setInlineNotice({
            tone: res.nativeSupported ? 'danger' : 'warn',
            message: res.error,
          });
          onFeedback?.(res.nativeSupported ? 'danger' : 'warn', res.error);
        }
      } finally {
        setBusy(false);
      }
    },
    [busy, haptic, onFeedback, selectedMeta.shortTitle, selectedMeta.title],
  );

  const runtimeChipLabel =
    Platform.OS === 'web'
      ? 'Web Favicon 同步'
      : nativeSupported
        ? '原生动态切换就绪'
        : '仅预览（需自定义包）';
  const runtimeChipColor =
    Platform.OS === 'web'
      ? AppTheme.accent
      : nativeSupported
        ? AppTheme.success
        : AppTheme.accentWarm;
  const runtimeChipBg =
    Platform.OS === 'web'
      ? 'rgba(77,163,255,0.14)'
      : nativeSupported
        ? 'rgba(74,222,128,0.14)'
        : 'rgba(255,179,71,0.14)';

  return (
    <View style={styles.card}>
      {/* 顶部标题与运行时能力标记 */}
      <View style={styles.cardHeadRow}>
        <View style={styles.cardHeadText}>
          <Text style={styles.cardTitle}>桌面图标与开机图预览</Text>
          <Text style={styles.cardSubtitle}>
            {prefs.debugInfoMode
              ? `当前为调试信息模式 · 关闭后自动恢复 ${selectedMeta.code} (${selectedMeta.shortTitle})`
              : `当前品牌主题：${selectedMeta.title}`}
          </Text>
        </View>
        <View style={[styles.capabilityBadge, { backgroundColor: runtimeChipBg }]}>
          <View style={[styles.capabilityDot, { backgroundColor: runtimeChipColor }]} />
          <Text style={[styles.capabilityText, { color: runtimeChipColor }]}>
            {runtimeChipLabel}
          </Text>
        </View>
      </View>

      {/* 实时预览区：左侧 76px 桌面图标 + 右侧迷你手机开机图 */}
      <View style={[styles.previewRow, layout.isCompact && styles.previewRowCompact]}>
        <View style={styles.previewPanel}>
          <Text style={styles.previewLabel}>桌面图标实时预览</Text>
          <View style={styles.iconPreviewStage}>
            <View
              style={[
                styles.squircleFrame,
                {
                  borderColor: prefs.debugInfoMode
                    ? 'rgba(255,179,71,0.6)'
                    : 'rgba(255,255,255,0.14)',
                },
              ]}
            >
              {prefs.debugInfoMode ? (
                buildProvenance ? (
                  <DebugIconPreview provenance={buildProvenance} size={76} />
                ) : (
                  <View style={styles.debugFallbackIcon}>
                    <Ionicons name="bug-outline" size={24} color={AppTheme.accentWarm} />
                    <Text style={styles.debugFallbackText}>DEBUG</Text>
                  </View>
                )
              ) : (
                <Image
                  source={APP_ICON_THUMB_SOURCES[prefs.selectedTheme]}
                  style={styles.iconPreviewImage}
                  resizeMode="cover"
                />
              )}
            </View>
            <View style={styles.previewMetaCol}>
              <Text style={styles.previewMetaTitle} numberOfLines={1}>
                {prefs.debugInfoMode ? '构建溯源调试图标' : selectedMeta.shortTitle}
              </Text>
              <Text style={styles.previewMetaDesc} numberOfLines={2}>
                {prefs.debugInfoMode
                  ? '7 行版本/分支/Commit 信息 + D/R 角标'
                  : selectedMeta.subtitle}
              </Text>
              <View style={styles.metaPillRow}>
                <View
                  style={[
                    styles.miniTag,
                    {
                      borderColor: prefs.debugInfoMode
                        ? 'rgba(255,179,71,0.45)'
                        : `${selectedMeta.accentColor}66`,
                      backgroundColor: prefs.debugInfoMode
                        ? 'rgba(255,179,71,0.12)'
                        : `${selectedMeta.accentColor}1F`,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.miniTagText,
                      {
                        color: prefs.debugInfoMode
                          ? AppTheme.accentWarm
                          : selectedMeta.accentColor,
                      },
                    ]}
                  >
                    {prefs.debugInfoMode ? 'AppIconDebug' : selectedMeta.nativeIconName ?? '默认主图标'}
                  </Text>
                </View>
              </View>
            </View>
          </View>
        </View>

        <View style={styles.splashPreviewPanel}>
          <Text style={styles.previewLabel}>配套开机图预览</Text>
          <View style={styles.phoneFrameWrap}>
            <View style={styles.phoneFrame}>
              <View style={styles.phoneNotch} />
              <Image
                source={SPLASH_THUMB_SOURCES[prefs.selectedTheme]}
                style={styles.phoneSplashImage}
                resizeMode="contain"
              />
              <View style={styles.phoneHomeBar} />
            </View>
            <View style={styles.splashCaptionCol}>
              <Text style={styles.splashCaptionCode}>方案 {selectedMeta.code}</Text>
              <Text style={styles.splashCaptionTitle}>{selectedMeta.shortTitle}</Text>
              <Text style={styles.splashCaptionSub}>#0F1117 深空底色</Text>
            </View>
          </View>
        </View>
      </View>

      <View style={styles.divider} />

      {/* 2x2 品牌图标选择网格 */}
      <View style={styles.pickerSection}>
        <View style={styles.pickerHeaderRow}>
          <Text style={styles.subLabel}>品牌主题图标（4 选 1）</Text>
          {busy ? <ActivityIndicator size="small" color={AppTheme.accent} /> : null}
        </View>

        {prefs.debugInfoMode ? (
          <View style={styles.debugHintBanner}>
            <Ionicons name="information-circle-outline" size={14} color={AppTheme.accentWarm} />
            <Text style={styles.debugHintText}>
              调试模式开启中：选择主题会保存为「关闭调试后自动恢复」的品牌图标。
            </Text>
          </View>
        ) : null}

        <View style={styles.themeGrid}>
          {APP_ICON_THEMES.map((theme) => {
            const isSelected = prefs.selectedTheme === theme.id;
            const isActiveOnHome = isSelected && !prefs.debugInfoMode;
            return (
              <Pressable
                key={theme.id}
                disabled={busy}
                style={({ pressed }) => [
                  styles.themeCard,
                  isSelected && {
                    borderColor: theme.accentColor,
                    backgroundColor: `${theme.accentColor}16`,
                  },
                  prefs.debugInfoMode && isSelected && styles.themeCardPending,
                  pressed && styles.pressed,
                  busy && styles.disabledOpacity,
                ]}
                onPress={() => void handleSelectTheme(theme)}
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected }}
                accessibilityLabel={`${theme.title}${theme.isDefault ? ' 默认' : ''}`}
              >
                <View style={styles.themeCardTop}>
                  <Image
                    source={APP_ICON_THUMB_SOURCES[theme.id]}
                    style={styles.themeThumb}
                    resizeMode="cover"
                  />
                  <View style={styles.themeBadgesCol}>
                    {isSelected ? (
                      <View
                        style={[
                          styles.checkBadge,
                          {
                            backgroundColor: prefs.debugInfoMode
                              ? AppTheme.accentWarm
                              : theme.accentColor,
                          },
                        ]}
                      >
                        <Ionicons
                          name={prefs.debugInfoMode ? 'time-outline' : 'checkmark'}
                          size={12}
                          color="#090D14"
                        />
                      </View>
                    ) : (
                      <View style={styles.codePill}>
                        <Text style={styles.codePillText}>{theme.code}</Text>
                      </View>
                    )}
                    {theme.isDefault ? (
                      <View style={styles.defaultTag}>
                        <Text style={styles.defaultTagText}>默认</Text>
                      </View>
                    ) : null}
                  </View>
                </View>

                <View style={styles.themeCardText}>
                  <Text style={styles.themeCardTitle} numberOfLines={1}>
                    {theme.code} · {theme.shortTitle}
                  </Text>
                  <Text style={styles.themeCardSubtitle} numberOfLines={1}>
                    {isActiveOnHome
                      ? '当前使用中'
                      : prefs.debugInfoMode && isSelected
                        ? '待恢复主题'
                        : theme.subtitle}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.divider} />

      {/* 独立开关：图标调试信息模式 */}
      <View style={styles.debugSwitchRow}>
        <View style={styles.debugSwitchTextCol}>
          <View style={styles.debugSwitchTitleRow}>
            <Text style={styles.switchTitle}>图标调试信息模式</Text>
            {prefs.debugInfoMode ? (
              <View style={styles.debugActiveBadge}>
                <Text style={styles.debugActiveBadgeText}>调试模式生效中</Text>
              </View>
            ) : null}
          </View>
          <Text style={styles.switchSubtitle}>
            开启后桌面图标切换为 7 行构建溯源信息与 D/R 角标；关闭后自动恢复所选品牌图标
          </Text>
        </View>
        <Switch
          value={prefs.debugInfoMode}
          disabled={busy}
          onValueChange={(value) => void handleToggleDebugMode(value)}
          trackColor={{ false: AppTheme.surfaceElevated, true: 'rgba(255,179,71,0.5)' }}
          thumbColor={prefs.debugInfoMode ? AppTheme.accentWarm : '#D1D5DB'}
        />
      </View>

      {inlineNotice ? (
        <View
          style={[
            styles.inlineNotice,
            inlineNotice.tone === 'danger'
              ? styles.inlineNoticeDanger
              : styles.inlineNoticeWarn,
          ]}
        >
          <Ionicons
            name={inlineNotice.tone === 'danger' ? 'alert-circle-outline' : 'warning-outline'}
            size={15}
            color={inlineNotice.tone === 'danger' ? AppTheme.danger : AppTheme.accentWarm}
          />
          <Text
            style={[
              styles.inlineNoticeText,
              {
                color: inlineNotice.tone === 'danger' ? AppTheme.danger : AppTheme.accentWarm,
              },
            ]}
          >
            {inlineNotice.message}
          </Text>
        </View>
      ) : null}

      {/* 诚实说明脚注 */}
      <Text style={styles.footnote}>
        说明：iOS / Android 启动屏在系统冷启动阶段静态读取（默认方案 E），设置内可实时预览全部 4 套开机图；重烘默认启动图可运行 node scripts/generate-brand-assets.mjs --default {'<id>'}。
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: AppTheme.surface,
    borderRadius: AppLayout.cardRadius,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 16,
    gap: 14,
  },
  pressed: {
    opacity: 0.8,
  },
  disabledOpacity: {
    opacity: 0.55,
  },
  cardHeadRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
    flexWrap: 'wrap',
  },
  cardHeadText: {
    flex: 1,
    minWidth: 180,
    gap: 3,
  },
  cardTitle: {
    color: AppTheme.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  cardSubtitle: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  capabilityBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  capabilityDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  capabilityText: {
    fontSize: 11,
    fontWeight: '700',
  },
  previewRow: {
    flexDirection: 'row',
    gap: 12,
  },
  previewRowCompact: {
    flexDirection: 'column',
  },
  previewPanel: {
    flex: 1.25,
    backgroundColor: AppTheme.background,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 12,
    gap: 10,
  },
  splashPreviewPanel: {
    flex: 1,
    backgroundColor: AppTheme.background,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 12,
    gap: 10,
  },
  previewLabel: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  iconPreviewStage: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
  },
  squircleFrame: {
    width: 78,
    height: 78,
    borderRadius: 18,
    borderWidth: 1,
    overflow: 'hidden',
    backgroundColor: AppTheme.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconPreviewImage: {
    width: 76,
    height: 76,
    borderRadius: 17,
  },
  debugFallbackIcon: {
    width: 76,
    height: 76,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#0B1220',
    gap: 3,
  },
  debugFallbackText: {
    color: AppTheme.accentWarm,
    fontSize: 10,
    fontWeight: '800',
    fontFamily: MONO_FONT,
  },
  previewMetaCol: {
    flex: 1,
    gap: 4,
    minWidth: 0,
  },
  previewMetaTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  previewMetaDesc: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 16,
  },
  metaPillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 2,
  },
  miniTag: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
  },
  miniTagText: {
    fontSize: 10,
    fontWeight: '700',
    fontFamily: MONO_FONT,
  },
  phoneFrameWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  phoneFrame: {
    width: 62,
    height: 112,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#363C4D',
    backgroundColor: '#0F1117',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 5,
    paddingHorizontal: 4,
  },
  phoneNotch: {
    width: 18,
    height: 3.5,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  phoneSplashImage: {
    width: 44,
    height: 44,
  },
  phoneHomeBar: {
    width: 22,
    height: 2.5,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.22)',
  },
  splashCaptionCol: {
    flex: 1,
    gap: 3,
    minWidth: 0,
  },
  splashCaptionCode: {
    color: AppTheme.accent,
    fontSize: 11,
    fontWeight: '700',
    fontFamily: MONO_FONT,
  },
  splashCaptionTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  splashCaptionSub: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontFamily: MONO_FONT,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: AppTheme.border,
  },
  pickerSection: {
    gap: 10,
  },
  pickerHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  subLabel: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  debugHintBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 9,
    backgroundColor: 'rgba(255,179,71,0.1)',
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.3)',
  },
  debugHintText: {
    flex: 1,
    color: AppTheme.accentWarm,
    fontSize: 11,
    lineHeight: 16,
    fontWeight: '500',
  },
  themeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  themeCard: {
    flexBasis: '47%',
    flexGrow: 1,
    minWidth: 136,
    backgroundColor: AppTheme.surfaceElevated,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: AppTheme.border,
    padding: 10,
    gap: 8,
  },
  themeCardPending: {
    borderStyle: 'dashed',
  },
  themeCardTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  themeThumb: {
    width: 48,
    height: 48,
    borderRadius: 11,
    backgroundColor: AppTheme.background,
  },
  themeBadgesCol: {
    alignItems: 'flex-end',
    gap: 5,
  },
  checkBadge: {
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  codePill: {
    minWidth: 20,
    height: 20,
    paddingHorizontal: 6,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  codePillText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
    fontFamily: MONO_FONT,
  },
  defaultTag: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 5,
    backgroundColor: 'rgba(77,163,255,0.16)',
  },
  defaultTagText: {
    color: AppTheme.accent,
    fontSize: 10,
    fontWeight: '700',
  },
  themeCardText: {
    gap: 2,
  },
  themeCardTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  themeCardSubtitle: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  debugSwitchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  debugSwitchTextCol: {
    flex: 1,
    gap: 3,
  },
  debugSwitchTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  switchTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  debugActiveBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: 'rgba(255,179,71,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.4)',
  },
  debugActiveBadgeText: {
    color: AppTheme.accentWarm,
    fontSize: 10,
    fontWeight: '700',
  },
  switchSubtitle: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  inlineNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 9,
    borderWidth: 1,
  },
  inlineNoticeWarn: {
    backgroundColor: 'rgba(255,179,71,0.1)',
    borderColor: 'rgba(255,179,71,0.35)',
  },
  inlineNoticeDanger: {
    backgroundColor: 'rgba(255,107,107,0.1)',
    borderColor: 'rgba(255,107,107,0.35)',
  },
  inlineNoticeText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '500',
  },
  footnote: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
    opacity: 0.85,
  },
});
