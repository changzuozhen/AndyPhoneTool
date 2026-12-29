import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import {
  InputAccessoryView,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { AppTheme } from '@/constants/theme';

interface KeyboardDoneAccessoryProps {
  nativeID: string;
  doneLabel?: string;
  onDone?: () => void;
}

/**
 * iOS 键盘顶部工具栏：为 number-pad（端口 / 2FA 动态码）与多行输入框提供原生「完成 / 收起键盘」按钮。
 * 仅在 Platform.OS === 'ios' 时渲染，Android 与 Web 端直接返回 null，避免警告或崩溃。
 */
export function KeyboardDoneAccessory({
  nativeID,
  doneLabel = '完成',
  onDone,
}: KeyboardDoneAccessoryProps) {
  if (Platform.OS !== 'ios' || !InputAccessoryView) return null;

  const handlePress = () => {
    Keyboard.dismiss();
    onDone?.();
  };

  return (
    <InputAccessoryView nativeID={nativeID} backgroundColor={AppTheme.surfaceElevated}>
      <View style={styles.bar}>
        <Pressable
          onPress={handlePress}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="完成并收起键盘"
          style={({ pressed }) => [styles.doneBtn, pressed && { opacity: 0.7 }]}
        >
          <Ionicons name="chevron-down" size={16} color={AppTheme.accent} />
          <Text style={styles.doneText}>{doneLabel}</Text>
        </Pressable>
      </View>
    </InputAccessoryView>
  );
}

const styles = StyleSheet.create({
  bar: {
    height: 44,
    backgroundColor: AppTheme.surfaceElevated,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: AppTheme.border,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  doneBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  doneText: {
    color: AppTheme.accent,
    fontSize: 15,
    fontWeight: '700',
  },
});
