import { Ionicons } from '@expo/vector-icons';
import { type Href, useRouter } from 'expo-router';
import {
  type GestureResponderEvent,
  Pressable,
  type StyleProp,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';

import { AppLayout, AppTheme, DesignTokens } from '@/constants/theme';
import type { ToolDefinition } from '@/constants/tools';
import type { ToolCompatibilityNote } from '@/lib/tools/toolIndex';

type ToolCardProps = {
  tool: ToolDefinition;
  variant?: 'list' | 'grid';
  pinned?: boolean;
  onTogglePin?: () => void;
  onOpen?: () => void;
  compatibilityNote?: ToolCompatibilityNote;
  style?: StyleProp<ViewStyle>;
};

function withAlpha(hexColor: string, alpha: number): string {
  const normalized = hexColor.replace('#', '');
  if (normalized.length !== 6) {
    return `rgba(77, 163, 255, ${alpha})`;
  }
  const r = Number.parseInt(normalized.slice(0, 2), 16);
  const g = Number.parseInt(normalized.slice(2, 4), 16);
  const b = Number.parseInt(normalized.slice(4, 6), 16);
  if ([r, g, b].some((v) => Number.isNaN(v))) {
    return `rgba(77, 163, 255, ${alpha})`;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function getCompatibilityStyle(tone: ToolCompatibilityNote['tone']) {
  switch (tone) {
    case 'ideal':
      return {
        color: AppTheme.success,
        bg: DesignTokens.readOnly.badgeSuccessBg,
        dot: AppTheme.success,
      };
    case 'mobile-first':
      return {
        color: AppTheme.accentWarm,
        bg: DesignTokens.readOnly.badgeWarmBg,
        dot: AppTheme.accentWarm,
      };
    default:
      return {
        color: AppTheme.textSecondary,
        bg: DesignTokens.readOnly.badgeNeutralBg,
        dot: AppTheme.textSecondary,
      };
  }
}

export function ToolCard({
  tool,
  variant = 'list',
  pinned = false,
  onTogglePin,
  onOpen,
  compatibilityNote,
  style,
}: ToolCardProps) {
  const router = useRouter();
  const accent = tool.accentColor || AppTheme.accentWarm;
  const iconBg = withAlpha(accent, 0.14);
  const iconBorder = withAlpha(accent, 0.28);
  const badgeBg = withAlpha(accent, 0.11);
  const compatStyle = compatibilityNote
    ? getCompatibilityStyle(compatibilityNote.tone)
    : null;

  const handleOpen = () => {
    onOpen?.();
    router.push(tool.route as Href);
  };

  const handlePinPress = (event: GestureResponderEvent) => {
    event.stopPropagation?.();
    onTogglePin?.();
  };

  if (variant === 'grid') {
    return (
      <View style={[styles.gridOuter, style]}>
        <Pressable
          style={({ pressed }) => [
            styles.gridPressable,
            pressed && styles.cardPressed,
          ]}
          onPress={handleOpen}
          accessibilityRole="button"
          accessibilityLabel={tool.title}
        >
          <View style={styles.gridHeaderRow}>
            <View
              style={[
                styles.gridIconWrap,
                { backgroundColor: iconBg, borderColor: iconBorder },
              ]}
            >
              <Ionicons name={tool.icon} size={24} color={accent} />
            </View>
            <View style={styles.gridHeaderMeta}>
              {tool.badge ? (
                <View style={[styles.badgePill, { backgroundColor: badgeBg }]}>
                  <Text style={[styles.badgeText, { color: accent }]}>
                    {tool.badge}
                  </Text>
                </View>
              ) : null}
            </View>
          </View>

          <View style={styles.gridBody}>
            <Text style={styles.gridTitle} numberOfLines={1}>
              {tool.title}
            </Text>
            <Text style={styles.gridDescription} numberOfLines={3}>
              {tool.description}
            </Text>
          </View>

          <View style={styles.gridFooter}>
            {tool.tags.length > 0 ? (
              <View style={styles.tagsRow}>
                {tool.tags.slice(0, 4).map((tag) => (
                  <View key={tag} style={styles.tagPill}>
                    <Text style={styles.tagText} numberOfLines={1}>
                      {tag}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}

            <View style={styles.gridMetaRow}>
              {compatStyle && compatibilityNote ? (
                <View
                  style={[
                    styles.compatPill,
                    { backgroundColor: compatStyle.bg },
                  ]}
                >
                  <View
                    style={[
                      styles.compatDot,
                      { backgroundColor: compatStyle.dot },
                    ]}
                  />
                  <Text
                    style={[styles.compatText, { color: compatStyle.color }]}
                    numberOfLines={1}
                  >
                    {compatibilityNote.label}
                  </Text>
                </View>
              ) : (
                <View />
              )}
              <View style={styles.openHint}>
                <Text style={styles.openHintText}>打开</Text>
                <Ionicons
                  name="chevron-forward"
                  size={14}
                  color={AppTheme.textSecondary}
                />
              </View>
            </View>
          </View>
        </Pressable>

        {onTogglePin ? (
          <Pressable
            style={({ pressed }) => [
              styles.pinButton,
              styles.pinButtonGrid,
              pinned && styles.pinButtonActive,
              pressed && styles.pinButtonPressed,
            ]}
            onPress={handlePinPress}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityState={{ selected: pinned }}
            accessibilityLabel={pinned ? `取消置顶${tool.title}` : `置顶${tool.title}`}
          >
            <Ionicons
              name={pinned ? 'pin' : 'pin-outline'}
              size={15}
              color={pinned ? AppTheme.accentWarm : AppTheme.textSecondary}
            />
          </Pressable>
        ) : null}
      </View>
    );
  }

  return (
    <View style={[styles.listOuter, style]}>
      <Pressable
        style={({ pressed }) => [
          styles.listPressable,
          onTogglePin && styles.listPressableWithPin,
          pressed && styles.cardPressed,
        ]}
        onPress={handleOpen}
        accessibilityRole="button"
        accessibilityLabel={tool.title}
      >
        <View
          style={[
            styles.listIconWrap,
            { backgroundColor: iconBg, borderColor: iconBorder },
          ]}
        >
          <Ionicons name={tool.icon} size={26} color={accent} />
        </View>

        <View style={styles.listContent}>
          <View style={styles.listTitleRow}>
            <Text style={styles.listTitle} numberOfLines={1}>
              {tool.title}
            </Text>
            {tool.badge ? (
              <View style={[styles.badgePill, { backgroundColor: badgeBg }]}>
                <Text style={[styles.badgeText, { color: accent }]}>
                  {tool.badge}
                </Text>
              </View>
            ) : null}
          </View>
          <Text style={styles.listDescription} numberOfLines={2}>
            {tool.description}
          </Text>
          {(tool.tags.length > 0 || (compatibilityNote && compatStyle)) ? (
            <View style={styles.listSubRow}>
              {tool.tags.slice(0, 3).map((tag) => (
                <View key={tag} style={styles.tagPill}>
                  <Text style={styles.tagText} numberOfLines={1}>
                    {tag}
                  </Text>
                </View>
              ))}
              {compatibilityNote && compatStyle ? (
                <View
                  style={[styles.compatPill, { backgroundColor: compatStyle.bg }]}
                >
                  <View
                    style={[
                      styles.compatDot,
                      { backgroundColor: compatStyle.dot },
                    ]}
                  />
                  <Text
                    style={[styles.compatText, { color: compatStyle.color }]}
                    numberOfLines={1}
                  >
                    {compatibilityNote.label}
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}
        </View>

        <Ionicons
          name="chevron-forward"
          size={18}
          color={AppTheme.textSecondary}
        />
      </Pressable>

      {onTogglePin ? (
        <Pressable
          style={({ pressed }) => [
            styles.pinButton,
            styles.pinButtonList,
            pinned && styles.pinButtonActive,
            pressed && styles.pinButtonPressed,
          ]}
          onPress={handlePinPress}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityState={{ selected: pinned }}
          accessibilityLabel={pinned ? `取消置顶${tool.title}` : `置顶${tool.title}`}
        >
          <Ionicons
            name={pinned ? 'pin' : 'pin-outline'}
            size={15}
            color={pinned ? AppTheme.accentWarm : AppTheme.textSecondary}
          />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  cardPressed: {
    opacity: 0.88,
    transform: [{ scale: 0.99 }],
  },
  listOuter: {
    position: 'relative',
    alignSelf: 'stretch',
    width: '100%',
    backgroundColor: AppTheme.surface,
    borderRadius: AppLayout.toolCardRadius,
    borderWidth: 1,
    borderColor: AppTheme.border,
    overflow: 'hidden',
  },
  listPressable: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 16,
    paddingVertical: 15,
  },
  listPressableWithPin: {
    paddingRight: 50,
  },
  listIconWrap: {
    width: 50,
    height: 50,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  listContent: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  listTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  listTitle: {
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '600',
    flexShrink: 1,
  },
  listDescription: {
    color: AppTheme.textSecondary,
    fontSize: 13,
    lineHeight: 18,
  },
  listSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 3,
  },
  gridOuter: {
    position: 'relative',
    backgroundColor: AppTheme.surface,
    borderRadius: AppLayout.toolCardRadius,
    borderWidth: 1,
    borderColor: AppTheme.border,
    overflow: 'hidden',
    minHeight: 214,
  },
  gridPressable: {
    flex: 1,
    padding: 18,
    gap: 12,
  },
  gridHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
    paddingRight: 36,
  },
  gridIconWrap: {
    width: 48,
    height: 48,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  gridHeaderMeta: {
    flex: 1,
    alignItems: 'flex-end',
    justifyContent: 'center',
    minHeight: 30,
  },
  gridBody: {
    gap: 6,
  },
  gridTitle: {
    color: AppTheme.textPrimary,
    fontSize: 17,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  gridDescription: {
    color: AppTheme.textSecondary,
    fontSize: 13,
    lineHeight: 19,
  },
  gridFooter: {
    marginTop: 'auto',
    paddingTop: 6,
    gap: 10,
  },
  tagsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  tagPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.readOnly.badgeNeutralBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.readOnly.hairlineBorder,
  },
  tagText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '500',
  },
  gridMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingTop: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.07)',
  },
  badgePill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.sm,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  compatPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.sm,
    alignSelf: 'flex-start',
  },
  compatDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  compatText: {
    fontSize: 11,
    fontWeight: '600',
  },
  openHint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  openHintText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  pinButton: {
    position: 'absolute',
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  pinButtonGrid: {
    top: 14,
    right: 14,
  },
  pinButtonList: {
    top: 12,
    right: 12,
  },
  pinButtonActive: {
    backgroundColor: 'rgba(255, 179, 71, 0.16)',
    borderColor: 'rgba(255, 179, 71, 0.45)',
  },
  pinButtonPressed: {
    opacity: 0.78,
    transform: [{ scale: 0.94 }],
  },
});
