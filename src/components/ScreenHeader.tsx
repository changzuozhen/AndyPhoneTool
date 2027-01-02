import { Ionicons } from '@expo/vector-icons';
import { type Href, router } from 'expo-router';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppTheme } from '@/constants/theme';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';

export function safeNavigateBack(fallbackRoute: Href = '/'): void {
  if (router.canGoBack()) {
    router.back();
  } else {
    router.replace(fallbackRoute);
  }
}

type ScreenHeaderProps = {
  title: string;
  onBack?: () => void;
  rightSlot?: ReactNode;
  variant?: 'default' | 'overlay';
  dismissVariant?: 'back' | 'close';
  maxWidth?: number | 'full';
};

export function ScreenHeader({
  title,
  onBack,
  rightSlot,
  variant = 'default',
  dismissVariant = 'back',
  maxWidth,
}: ScreenHeaderProps) {
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();
  const isOverlay = variant === 'overlay';
  const isClose = dismissVariant === 'close';
  const resolvedMaxWidth =
    maxWidth === 'full' ? undefined : (maxWidth ?? layout.contentMaxWidth);
  const handleBack = onBack ?? (() => safeNavigateBack());

  return (
    <View
      style={[
        styles.wrapper,
        !isOverlay && styles.wrapperDefault,
        { paddingTop: insets.top + 8 },
      ]}
    >
        <View
          style={[
            styles.inner,
            resolvedMaxWidth !== undefined && {
              maxWidth: resolvedMaxWidth,
              alignSelf: 'center',
            },
            {
              paddingLeft: Math.max(12, insets.left),
              paddingRight: Math.max(12, insets.right),
            },
            isOverlay ? styles.innerOverlay : styles.innerDefault,
          ]}
        >
        <View style={styles.leftSlot}>
          <Pressable
            style={({ pressed }) => [
              styles.iconButton,
              isOverlay && styles.iconButtonOverlay,
              pressed && styles.iconButtonPressed,
            ]}
            onPress={handleBack}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={isClose ? '关闭' : '返回'}
          >
            <Ionicons
              name={isClose ? 'close' : 'chevron-back'}
              size={isClose ? 22 : 24}
              color={isOverlay ? '#fff' : AppTheme.textPrimary}
            />
          </Pressable>
        </View>

        {isOverlay ? (
          <Text style={[styles.title, styles.titleOverlay]} numberOfLines={1}>
            {title}
          </Text>
        ) : (
          <View style={styles.titleSlot}>
            <Text
              style={styles.title}
              numberOfLines={1}
              ellipsizeMode="tail"
            >
              {title}
            </Text>
          </View>
        )}

        <View style={styles.rightSlot}>
          {rightSlot ?? <View style={styles.placeholder} />}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    width: '100%',
  },
  wrapperDefault: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.06)',
  },
  inner: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    gap: 8,
  },
  innerDefault: {
    paddingBottom: 10,
  },
  innerOverlay: {
    paddingBottom: 4,
  },
  leftSlot: {
    minWidth: 40,
    alignItems: 'flex-start',
    justifyContent: 'center',
    flexShrink: 0,
  },
  rightSlot: {
    minWidth: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    flexShrink: 0,
  },
  iconButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.surface,
  },
  iconButtonOverlay: {
    backgroundColor: AppTheme.overlayButton,
  },
  iconButtonPressed: {
    opacity: 0.78,
  },
  titleSlot: {
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  title: {
    color: AppTheme.textPrimary,
    fontSize: 17,
    fontWeight: '700',
    textAlign: 'center',
  },
  titleOverlay: {
    flex: 1,
    color: '#fff',
    fontWeight: '600',
    textAlign: 'left',
    paddingHorizontal: 4,
  },
  placeholder: {
    width: 40,
    height: 40,
  },
});
