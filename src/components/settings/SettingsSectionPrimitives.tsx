import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Stack, type Href } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ResponsiveContainer } from '@/components/ResponsiveContainer';
import { ScreenHeader } from '@/components/ScreenHeader';
import { AppLayout, AppTheme, DesignTokens } from '@/constants/theme';

export const SETTINGS_MONO_FONT = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

export type BannerState = {
  tone: 'success' | 'warn' | 'danger';
  message: string;
};

export type WebConfirmState = {
  title: string;
  message: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => Promise<void>;
};

export function navigateSettingsBack(router: {
  canGoBack: () => boolean;
  back: () => void;
  replace: (href: Href) => void;
}): void {
  if (router.canGoBack()) {
    router.back();
  } else {
    router.replace('/settings' as Href);
  }
}

export function triggerSettingsHaptic(kind: 'selection' | 'success' | 'warn'): void {
  if (Platform.OS === 'web') return;
  if (kind === 'selection') {
    void Haptics.selectionAsync().catch(() => {});
  } else if (kind === 'success') {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  } else {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
  }
}

export function formatShortTime(raw: string | undefined | null): string {
  if (!raw) return '—';
  const trimmed = raw.trim();
  if (!trimmed) return '—';
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return trimmed.slice(0, 16);
  const d = new Date(parsed);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

export function useSettingsFeedback() {
  const [banner, setBanner] = useState<BannerState | null>(null);
  const [webConfirm, setWebConfirm] = useState<WebConfirmState | null>(null);
  const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (bannerTimerRef.current) {
        clearTimeout(bannerTimerRef.current);
      }
    };
  }, []);

  const showBanner = useCallback((tone: BannerState['tone'], message: string) => {
    if (!isMountedRef.current) return;
    setBanner({ tone, message });
    if (bannerTimerRef.current) {
      clearTimeout(bannerTimerRef.current);
    }
    bannerTimerRef.current = setTimeout(() => {
      if (isMountedRef.current) setBanner(null);
    }, 3600);
  }, []);

  const haptic = useCallback((kind: 'selection' | 'success' | 'warn') => {
    triggerSettingsHaptic(kind);
  }, []);

  return {
    banner,
    showBanner,
    webConfirm,
    setWebConfirm,
    haptic,
    isMountedRef,
  };
}

export function SettingsFeedbackBanner({ banner }: { banner: BannerState | null }) {
  if (!banner) return null;
  const color =
    banner.tone === 'success'
      ? AppTheme.success
      : banner.tone === 'warn'
        ? AppTheme.accentWarm
        : AppTheme.danger;
  const icon =
    banner.tone === 'success'
      ? 'checkmark-circle-outline'
      : banner.tone === 'warn'
        ? 'warning-outline'
        : 'alert-circle-outline';

  return (
    <ResponsiveContainer maxWidth={960} style={settingsSharedStyles.bannerWrap}>
      <View
        style={[
          settingsSharedStyles.banner,
          banner.tone === 'success'
            ? settingsSharedStyles.bannerSuccess
            : banner.tone === 'warn'
              ? settingsSharedStyles.bannerWarn
              : settingsSharedStyles.bannerDanger,
        ]}
      >
        <Ionicons name={icon} size={16} color={color} />
        <Text style={[settingsSharedStyles.bannerText, { color }]}>{banner.message}</Text>
      </View>
    </ResponsiveContainer>
  );
}

export function SettingsWebConfirmModal({
  webConfirm,
  onClose,
}: {
  webConfirm: WebConfirmState | null;
  onClose: () => void;
}) {
  return (
    <Modal
      visible={Boolean(webConfirm)}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={settingsSharedStyles.modalBackdrop}>
        <View style={settingsSharedStyles.modalCard}>
          <Text style={settingsSharedStyles.modalTitle}>{webConfirm?.title}</Text>
          <Text style={settingsSharedStyles.modalBody}>{webConfirm?.message}</Text>
          <View style={settingsSharedStyles.modalActions}>
            <Pressable
              style={({ pressed }) => [
                settingsSharedStyles.modalCancelBtn,
                pressed && settingsSharedStyles.pressed,
              ]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="取消"
              onPress={onClose}
            >
              <Text style={settingsSharedStyles.modalCancelText}>取消</Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [
                settingsSharedStyles.modalConfirmBtn,
                webConfirm?.destructive && { backgroundColor: AppTheme.danger },
                pressed && settingsSharedStyles.pressed,
              ]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={webConfirm?.confirmLabel ?? '确认'}
              onPress={() => {
                const target = webConfirm;
                onClose();
                if (target) void target.onConfirm();
              }}
            >
              <Text style={settingsSharedStyles.modalConfirmText}>
                {webConfirm?.confirmLabel ?? '确认'}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

export function SettingsSubPageShell({
  title,
  onBack,
  onRefresh,
  banner,
  children,
  footer,
}: {
  title: string;
  onBack: () => void;
  onRefresh?: () => void;
  banner?: BannerState | null;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View style={settingsSharedStyles.root}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenHeader
        title={title}
        onBack={onBack}
        maxWidth={960}
        rightSlot={
          onRefresh ? (
            <Pressable
              style={({ pressed }) => [
                settingsSharedStyles.headerIconBtn,
                pressed && settingsSharedStyles.pressed,
              ]}
              onPress={() => {
                triggerSettingsHaptic('selection');
                onRefresh();
              }}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="刷新设置状态"
            >
              <Ionicons name="refresh-outline" size={18} color={AppTheme.textPrimary} />
            </Pressable>
          ) : undefined
        }
      />

      <SettingsFeedbackBanner banner={banner ?? null} />

      <ScrollView
        contentContainerStyle={[
          settingsSharedStyles.scrollContent,
          { paddingBottom: Math.max(insets.bottom, 16) + 32 },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <ResponsiveContainer maxWidth={960} style={settingsSharedStyles.body}>
          {children}
        </ResponsiveContainer>
      </ScrollView>

      {footer}
    </View>
  );
}

export function SwitchRow({
  title,
  subtitle,
  value,
  onValueChange,
}: {
  title: string;
  subtitle: string;
  value: boolean;
  onValueChange: (next: boolean) => void;
}) {
  return (
    <View style={settingsSharedStyles.switchRow}>
      <View style={settingsSharedStyles.switchTextCol}>
        <Text style={settingsSharedStyles.switchTitle}>{title}</Text>
        <Text style={settingsSharedStyles.switchSubtitle}>{subtitle}</Text>
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        trackColor={{ false: AppTheme.surfaceElevated, true: 'rgba(77,163,255,0.5)' }}
        thumbColor={value ? AppTheme.accent : '#D1D5DB'}
      />
    </View>
  );
}

export function StatusPill({
  icon,
  label,
  value,
  active,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  value: string;
  active: boolean;
}) {
  return (
    <View
      style={[
        settingsSharedStyles.nasStatusPill,
        active && settingsSharedStyles.nasStatusPillActive,
      ]}
    >
      <View style={settingsSharedStyles.nasStatusPillHead}>
        <Ionicons
          name={icon}
          size={13}
          color={active ? AppTheme.success : AppTheme.textSecondary}
        />
        <Text style={settingsSharedStyles.nasStatusPillLabel}>{label}</Text>
      </View>
      <Text
        style={[
          settingsSharedStyles.nasStatusPillValue,
          active && { color: AppTheme.success },
        ]}
        numberOfLines={1}
      >
        {value}
      </Text>
    </View>
  );
}

export function ShortcutChip({
  icon,
  label,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      style={({ pressed }) => [
        settingsSharedStyles.shortcutChip,
        pressed && settingsSharedStyles.pressed,
      ]}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
    >
      <Ionicons name={icon} size={14} color={AppTheme.accent} />
      <Text style={settingsSharedStyles.shortcutChipText}>{label}</Text>
      <Ionicons name="chevron-forward" size={13} color={AppTheme.textSecondary} />
    </Pressable>
  );
}

export function ProvenanceLine({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <View style={settingsSharedStyles.provenanceLine}>
      <Text style={settingsSharedStyles.provenanceKey}>{label}</Text>
      <Text
        style={[
          settingsSharedStyles.provenanceVal,
          mono && settingsSharedStyles.mono,
        ]}
        numberOfLines={1}
      >
        {value}
      </Text>
    </View>
  );
}

export const settingsSharedStyles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: AppTheme.background,
  },
  pressed: {
    opacity: 0.78,
  },
  disabledOpacity: {
    opacity: 0.45,
  },
  mono: {
    fontFamily: SETTINGS_MONO_FONT,
  },
  headerIconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.surface,
  },
  bannerWrap: {
    paddingHorizontal: AppLayout.screenPaddingX,
    paddingTop: 10,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
  },
  bannerSuccess: {
    backgroundColor: 'rgba(74,222,128,0.1)',
    borderColor: 'rgba(74,222,128,0.35)',
  },
  bannerWarn: {
    backgroundColor: 'rgba(255,179,71,0.1)',
    borderColor: 'rgba(255,179,71,0.35)',
  },
  bannerDanger: {
    backgroundColor: 'rgba(255,107,107,0.1)',
    borderColor: 'rgba(255,107,107,0.35)',
  },
  bannerText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '500',
  },
  scrollContent: {
    paddingTop: 16,
    paddingHorizontal: AppLayout.screenPaddingX,
  },
  body: {
    gap: AppLayout.sectionGap,
  },
  section: {
    gap: 10,
  },
  sectionTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  inlineRefreshBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(77,163,255,0.12)',
  },
  inlineRefreshText: {
    color: AppTheme.accent,
    fontSize: 12,
    fontWeight: '600',
  },
  card: {
    backgroundColor: AppTheme.surface,
    borderRadius: AppLayout.cardRadius,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 16,
    gap: 14,
  },
  quotaSummaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    flexWrap: 'wrap',
  },
  quotaNumbers: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6,
    flexWrap: 'wrap',
  },
  quotaUsedValue: {
    color: AppTheme.textPrimary,
    fontSize: 22,
    fontWeight: '700',
    fontFamily: SETTINGS_MONO_FONT,
  },
  quotaLimitLabel: {
    color: AppTheme.textSecondary,
    fontSize: 13,
    fontFamily: SETTINGS_MONO_FONT,
  },
  statusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: DesignTokens.radius.sm,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  progressTrack: {
    height: 8,
    borderRadius: 999,
    backgroundColor: AppTheme.surfaceElevated,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 999,
  },
  metaCaption: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 18,
  },
  subBlock: {
    gap: 8,
  },
  subLabel: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  presetGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetPill: {
    minWidth: 92,
    flexGrow: 1,
    flexBasis: '18%',
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
    alignItems: 'center',
    gap: 2,
  },
  presetPillActive: {
    borderColor: AppTheme.accent,
    backgroundColor: 'rgba(77,163,255,0.16)',
  },
  presetTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  presetValue: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
    fontFamily: SETTINGS_MONO_FONT,
  },
  presetValueActive: {
    color: AppTheme.accent,
  },
  recommendDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: AppTheme.success,
  },
  presetTag: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  presetTagActive: {
    color: AppTheme.textPrimary,
  },
  customInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  customInput: {
    flex: 1,
    height: 42,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
    color: AppTheme.textPrimary,
    paddingHorizontal: 12,
    fontSize: 15,
    fontFamily: SETTINGS_MONO_FONT,
  },
  unitSuffix: {
    color: AppTheme.textSecondary,
    fontSize: 13,
    fontWeight: '700',
    fontFamily: SETTINGS_MONO_FONT,
  },
  applyBtn: {
    height: 42,
    minWidth: 72,
    paddingHorizontal: 16,
    borderRadius: 10,
    backgroundColor: AppTheme.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyBtnText: {
    color: '#0B111C',
    fontSize: 14,
    fontWeight: '700',
  },
  inlineError: {
    color: AppTheme.danger,
    fontSize: 12,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: AppTheme.border,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  switchTextCol: {
    flex: 1,
    gap: 2,
  },
  switchTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  switchSubtitle: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  dualBtnRow: {
    flexDirection: 'row',
    gap: 10,
  },
  triBtnRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  dualBtnColumn: {
    flexDirection: 'column',
  },
  flexBtn: {
    flex: 1,
    minWidth: 0,
  },
  triFlexBtn: {
    flexGrow: 1,
    flexBasis: 180,
  },
  primaryOutlineBtn: {
    minHeight: 42,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: 'rgba(77,163,255,0.45)',
    backgroundColor: 'rgba(77,163,255,0.12)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  primaryOutlineBtnText: {
    color: AppTheme.accent,
    fontSize: 13,
    fontWeight: '700',
  },
  secondaryBtn: {
    minHeight: 42,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  secondaryBtnText: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  dangerBtn: {
    minHeight: 42,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: 'rgba(255,107,107,0.45)',
    backgroundColor: 'rgba(255,107,107,0.1)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  dangerBtnText: {
    color: AppTheme.danger,
    fontSize: 13,
    fontWeight: '700',
  },
  warnOutlineBtn: {
    minHeight: 42,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.45)',
    backgroundColor: 'rgba(255,179,71,0.1)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  warnOutlineBtnText: {
    color: AppTheme.accentWarm,
    fontSize: 13,
    fontWeight: '700',
  },
  nasHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  nasIdentity: {
    flex: 1,
    gap: 2,
  },
  nasAccountText: {
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '700',
    fontFamily: SETTINGS_MONO_FONT,
  },
  nasModeText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
  },
  badgeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  nasStatusPill: {
    flexGrow: 1,
    flexBasis: '46%',
    minWidth: 130,
    backgroundColor: DesignTokens.surface.recessed,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.recessedBorder,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 3,
  },
  nasStatusPillActive: {
    borderColor: 'rgba(74,222,128,0.22)',
  },
  nasStatusPillHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  nasStatusPillLabel: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  nasStatusPillValue: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  loadingInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
  },
  shortcutRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  shortcutChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(77,163,255,0.28)',
    backgroundColor: 'rgba(77,163,255,0.08)',
  },
  shortcutChipText: {
    color: AppTheme.accent,
    fontSize: 12,
    fontWeight: '600',
  },
  optionGroup: {
    gap: 8,
  },
  twoColOptions: {
    flexDirection: 'row',
    gap: 12,
  },
  twoColStack: {
    flexDirection: 'column',
    gap: 12,
  },
  pillRow: {
    flexDirection: 'row',
    gap: 8,
  },
  pillRowWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  wideOptionPill: {
    flex: 1,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
    gap: 2,
  },
  compactOptionPill: {
    flex: 1,
    minWidth: 74,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionPillActive: {
    borderColor: AppTheme.accent,
    backgroundColor: 'rgba(77,163,255,0.16)',
  },
  optionPillText: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  optionPillTextActive: {
    color: AppTheme.accent,
  },
  optionPillHint: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  deckSubCard: {
    backgroundColor: AppTheme.background,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 12,
    gap: 10,
  },
  deckSubHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  deckSubTitleCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  deckSubTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  deckSubTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  deckCustomBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.readOnly.badgeAccentBg,
  },
  deckCustomBadgeText: {
    color: AppTheme.accent,
    fontSize: 10,
    fontWeight: '700',
  },
  deckSubSummary: {
    color: AppTheme.textSecondary,
    fontSize: 12,
  },
  deckExpandBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(77,163,255,0.12)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(77,163,255,0.35)',
  },
  deckExpandBtnText: {
    color: AppTheme.accent,
    fontSize: 12,
    fontWeight: '600',
  },
  deckExpandedBody: {
    gap: 12,
  },
  deckGroupBlock: {
    gap: 10,
  },
  deckGroupHeader: {
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  statsPairRow: {
    flexDirection: 'row',
    gap: 10,
  },
  statTile: {
    flex: 1,
    backgroundColor: DesignTokens.surface.recessed,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.recessedBorder,
    paddingVertical: 12,
    paddingHorizontal: 14,
    alignItems: 'center',
    gap: 2,
  },
  statValue: {
    color: AppTheme.textPrimary,
    fontSize: 22,
    fontWeight: '700',
    fontFamily: SETTINGS_MONO_FONT,
  },
  statLabel: {
    color: AppTheme.textSecondary,
    fontSize: 12,
  },
  provenanceBox: {
    backgroundColor: AppTheme.background,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 12,
    gap: 10,
  },
  provenanceTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  provenanceTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  provenanceGrid: {
    gap: 6,
  },
  provenanceLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  provenanceKey: {
    color: AppTheme.textSecondary,
    fontSize: 12,
  },
  provenanceVal: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
    textAlign: 'right',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: AppTheme.overlayScrim,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: AppTheme.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 20,
    gap: 12,
  },
  modalTitle: {
    color: AppTheme.textPrimary,
    fontSize: 17,
    fontWeight: '700',
  },
  modalBody: {
    color: AppTheme.textSecondary,
    fontSize: 14,
    lineHeight: 20,
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 4,
  },
  modalCancelBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
  },
  modalCancelText: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  modalConfirmBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: AppTheme.accent,
  },
  modalConfirmText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '700',
  },
  handoffCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(77,163,255,0.3)',
    padding: 14,
    gap: 12,
  },
  handoffHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  handoffIconWrap: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: 'rgba(77,163,255,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  handoffTextCol: {
    flex: 1,
    gap: 3,
  },
  handoffTitle: {
    color: AppTheme.textPrimary,
    fontSize: 15,
    fontWeight: '800',
  },
  handoffSubtitle: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  handoffBtnRow: {
    flexDirection: 'row',
    gap: 10,
  },
  handoffPrimaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 42,
    borderRadius: 11,
    backgroundColor: AppTheme.accent,
    paddingHorizontal: 14,
  },
  handoffPrimaryBtnText: {
    color: '#090D14',
    fontSize: 13,
    fontWeight: '800',
  },
  handoffSecondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 42,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: AppTheme.accent,
    backgroundColor: 'rgba(77,163,255,0.08)',
    paddingHorizontal: 14,
  },
  handoffSecondaryBtnText: {
    color: AppTheme.accent,
    fontSize: 13,
    fontWeight: '700',
  },
});
