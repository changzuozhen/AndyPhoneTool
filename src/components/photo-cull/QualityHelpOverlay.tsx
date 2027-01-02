import React from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppTheme, DesignTokens, Primitives } from '@/constants/theme';
import {
  getQualityHelpContent,
  type QualityHelpPageId,
  type QualityHelpTone,
} from '@/lib/photo-cull/qualityHelpModel';

export interface QualityHelpButtonProps {
  onPress: () => void;
  accessibilityLabel?: string;
  compact?: boolean;
}

export interface QualityHelpOverlayProps {
  visible: boolean;
  page: QualityHelpPageId;
  isNasMode?: boolean;
  /**
   * 默认 false：必须使用页内绝对定位浮层（StyleSheet.absoluteFill + zIndex: 80），
   * 严禁挂载原生 <Modal>，防止 iOS Modal 内嵌套 Modal 导致卡死或无法弹出！
   * 仅当 useNativeModal === true 时（如 settings/cull.tsx 常规页面）外层包裹透明 <Modal>。
   */
  useNativeModal?: boolean;
  onClose: () => void;
}

function triggerHelpHaptic(): void {
  if (Platform.OS !== 'web') {
    void Haptics.selectionAsync().catch(() => {});
  }
}

function getToneColors(tone: QualityHelpTone): {
  bg: string;
  border: string;
  fg: string;
} {
  switch (tone) {
    case 'danger':
      return {
        bg: Primitives.red.softBg,
        border: Primitives.red.border,
        fg: Primitives.red.solid,
      };
    case 'keep':
      return {
        bg: Primitives.green.softBg,
        border: Primitives.green.border,
        fg: Primitives.green.solid,
      };
    case 'warn':
      return {
        bg: Primitives.amber.softBg,
        border: Primitives.amber.border,
        fg: Primitives.amber.solid,
      };
    case 'ref':
      return {
        bg: 'rgba(74, 222, 128, 0.10)',
        border: 'rgba(74, 222, 128, 0.55)',
        fg: Primitives.green.solid,
      };
    case 'current':
      return {
        bg: Primitives.amber.activeBg,
        border: Primitives.amber.solid,
        fg: Primitives.amber.solid,
      };
    default:
      return {
        bg: DesignTokens.readOnly.badgeNeutralBg,
        border: 'rgba(255,255,255,0.16)',
        fg: DesignTokens.text.secondary,
      };
  }
}

export function QualityHelpButton({
  onPress,
  accessibilityLabel = '查看当前页面帮助',
  compact = false,
}: QualityHelpButtonProps) {
  const size = compact ? 28 : 32;
  const iconSize = compact ? 16 : 18;

  const handlePress = () => {
    triggerHelpHaptic();
    onPress();
  };

  return (
    <Pressable
      onPress={handlePress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [
        styles.helpButton,
        { width: size, height: size, borderRadius: size / 2 },
        pressed && styles.helpButtonPressed,
      ]}
    >
      <Ionicons name="help-circle-outline" size={iconSize} color={AppTheme.textPrimary} />
    </Pressable>
  );
}

export function QualityHelpOverlay({
  visible,
  page,
  isNasMode = false,
  useNativeModal = false,
  onClose,
}: QualityHelpOverlayProps) {
  const insets = useSafeAreaInsets();

  if (!visible) return null;

  const content = getQualityHelpContent(page, { isNasMode });

  const handleClose = () => {
    triggerHelpHaptic();
    onClose();
  };

  const overlayBody = (
    <View
      style={[
        styles.backdropContainer,
        {
          paddingTop: Math.max(insets.top, 16),
          paddingBottom: Math.max(insets.bottom, 16),
          paddingLeft: Math.max(insets.left, 12),
          paddingRight: Math.max(insets.right, 12),
        },
      ]}
      pointerEvents="box-none"
    >
      <Pressable
        style={styles.scrim}
        onPress={handleClose}
        accessibilityRole="button"
        accessibilityLabel="关闭帮助浮层"
      />

      <View
        style={styles.card}
        accessibilityViewIsModal
      >
        <View style={styles.header}>
          <View style={styles.headerIconWrap}>
            <Ionicons name="help-circle" size={20} color={AppTheme.accent} />
          </View>
          <View style={styles.headerText}>
            <Text style={styles.title}>{content.title}</Text>
            <Text style={styles.subtitle}>{content.subtitle}</Text>
          </View>
          <Pressable
            onPress={handleClose}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="关闭"
            style={({ pressed }) => [
              styles.closeButton,
              pressed && styles.closeButtonPressed,
            ]}
          >
            <Ionicons name="close" size={18} color={AppTheme.textSecondary} />
          </Pressable>
        </View>

        <View style={styles.safetyBanner}>
          <Ionicons
            name="shield-checkmark-outline"
            size={16}
            color={Primitives.amber.solid}
            style={styles.safetyIcon}
          />
          <Text style={styles.safetyText}>{content.safetyNotice}</Text>
        </View>

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
          bounces={false}
        >
          {content.actions && content.actions.length > 0 ? (
            <View style={styles.block}>
              <Text style={styles.blockTitle}>按钮与作用范围</Text>
              <View style={styles.actionList}>
                {content.actions.map((item) => (
                  <View key={item.label} style={styles.actionCard}>
                    <View style={styles.actionHeader}>
                      <Text style={styles.actionLabel}>{item.label}</Text>
                      <View style={styles.scopeBadge}>
                        <Text style={styles.scopeBadgeText}>{item.scope}</Text>
                      </View>
                    </View>
                    <Text style={styles.actionDesc}>{item.description}</Text>
                  </View>
                ))}
              </View>
            </View>
          ) : null}

          {content.legends && content.legends.length > 0 ? (
            <View style={styles.block}>
              <Text style={styles.blockTitle}>胶片条与角标图例</Text>
              <View style={styles.legendList}>
                {content.legends.map((item) => {
                  const palette = getToneColors(item.tone);
                  return (
                    <View key={`${item.badge}-${item.title}`} style={styles.legendRow}>
                      <View
                        style={[
                          styles.legendBadge,
                          { backgroundColor: palette.bg, borderColor: palette.border },
                        ]}
                      >
                        <Text style={[styles.legendBadgeText, { color: palette.fg }]}>
                          {item.badge}
                        </Text>
                      </View>
                      <View style={styles.legendCopy}>
                        <Text style={styles.legendTitle}>{item.title}</Text>
                        <Text style={styles.legendDesc}>{item.description}</Text>
                      </View>
                    </View>
                  );
                })}
              </View>
            </View>
          ) : null}

          {content.sections.map((section) => (
            <View key={section.id} style={styles.block}>
              <Text style={styles.blockTitle}>{section.title}</Text>
              <View style={styles.sectionCard}>
                {section.bullets.map((bullet, idx) => (
                  <View key={`${section.id}-${idx}`} style={styles.bulletRow}>
                    <Text style={styles.bulletDot}>•</Text>
                    <Text style={styles.bulletText}>{bullet}</Text>
                  </View>
                ))}
              </View>
            </View>
          ))}
        </ScrollView>

        <View style={styles.footer}>
          <Pressable
            onPress={handleClose}
            accessibilityRole="button"
            accessibilityLabel="我知道了"
            style={({ pressed }) => [
              styles.confirmButton,
              pressed && styles.confirmButtonPressed,
            ]}
          >
            <Text style={styles.confirmButtonText}>我知道了</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );

  if (!useNativeModal) {
    return (
      <View style={[StyleSheet.absoluteFill, styles.inlineRoot]} pointerEvents="box-none">
        {overlayBody}
      </View>
    );
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={handleClose}
    >
      {overlayBody}
    </Modal>
  );
}

const styles = StyleSheet.create({
  helpButton: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.09)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  helpButtonPressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
    transform: [{ scale: 0.94 }],
  },
  inlineRoot: {
    zIndex: 80,
    elevation: 80,
  },
  backdropContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrim: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.65)',
  },
  card: {
    width: '92%',
    maxWidth: 560,
    maxHeight: '84%',
    borderRadius: 20,
    backgroundColor: '#12151E',
    borderWidth: 1,
    borderColor: DesignTokens.border.card,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: DesignTokens.border.subtle,
  },
  headerIconWrap: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Primitives.blue.softBg,
    borderWidth: 1,
    borderColor: Primitives.blue.subtleBorder,
  },
  headerText: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    ...DesignTokens.typography.sectionTitle,
    color: AppTheme.textPrimary,
  },
  subtitle: {
    ...DesignTokens.typography.caption,
    color: AppTheme.textSecondary,
    marginTop: 1,
  },
  closeButton: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  closeButtonPressed: {
    opacity: 0.72,
  },
  safetyBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginHorizontal: 16,
    marginTop: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: DesignTokens.radius.md,
    backgroundColor: Primitives.amber.softBg,
    borderWidth: 1,
    borderColor: Primitives.amber.subtleBorder,
  },
  safetyIcon: {
    marginTop: 1,
  },
  safetyText: {
    flex: 1,
    ...DesignTokens.typography.caption,
    color: Primitives.amber.solid,
    lineHeight: 18,
  },
  scroll: {
    flexShrink: 1,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 16,
    gap: 14,
  },
  block: {
    gap: 8,
  },
  blockTitle: {
    ...DesignTokens.typography.control,
    color: AppTheme.textPrimary,
    paddingHorizontal: 2,
  },
  actionList: {
    gap: 8,
  },
  actionCard: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: DesignTokens.radius.md,
    backgroundColor: DesignTokens.surface.recessed,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.recessedBorder,
    gap: 5,
  },
  actionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  actionLabel: {
    ...DesignTokens.typography.bodyStrong,
    color: AppTheme.textPrimary,
    flexShrink: 1,
  },
  scopeBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.xs,
    backgroundColor: Primitives.blue.softBg,
    borderWidth: 1,
    borderColor: Primitives.blue.subtleBorder,
  },
  scopeBadgeText: {
    ...DesignTokens.typography.micro,
    color: Primitives.blue.solid,
  },
  actionDesc: {
    ...DesignTokens.typography.caption,
    color: AppTheme.textSecondary,
    lineHeight: 18,
  },
  legendList: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: DesignTokens.radius.md,
    backgroundColor: DesignTokens.surface.recessed,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.recessedBorder,
    gap: 10,
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  legendBadge: {
    minWidth: 42,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: DesignTokens.radius.xs,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  legendBadgeText: {
    ...DesignTokens.typography.micro,
  },
  legendCopy: {
    flex: 1,
    gap: 1,
  },
  legendTitle: {
    ...DesignTokens.typography.caption,
    fontWeight: '700',
    color: AppTheme.textPrimary,
  },
  legendDesc: {
    ...DesignTokens.typography.caption,
    color: AppTheme.textSecondary,
    lineHeight: 17,
  },
  sectionCard: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: DesignTokens.radius.md,
    backgroundColor: DesignTokens.surface.recessed,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.recessedBorder,
    gap: 7,
  },
  bulletRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
  },
  bulletDot: {
    color: AppTheme.textTertiary,
    fontSize: 13,
    lineHeight: 18,
  },
  bulletText: {
    flex: 1,
    ...DesignTokens.typography.caption,
    color: AppTheme.textSecondary,
    lineHeight: 18,
  },
  footer: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: DesignTokens.border.subtle,
  },
  confirmButton: {
    height: 44,
    borderRadius: DesignTokens.radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: DesignTokens.interactive.primaryBg,
  },
  confirmButtonPressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
    transform: [{ scale: DesignTokens.interactive.pressedScale }],
  },
  confirmButtonText: {
    ...DesignTokens.typography.control,
    fontSize: 14,
    color: DesignTokens.interactive.primaryFg,
  },
});
