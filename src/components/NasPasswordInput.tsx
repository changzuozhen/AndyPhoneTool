import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import {
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type StyleProp,
  type TextInputInstance,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';

import { AppTheme } from '@/constants/theme';

export interface NasPasswordInputProps
  extends Omit<
    TextInputProps,
    'secureTextEntry' | 'autoCapitalize' | 'autoCorrect' | 'spellCheck'
  > {
  visible: boolean;
  onToggleVisible: () => void;
  accentColor?: string;
  containerStyle?: StyleProp<ViewStyle>;
}

/**
 * 群晖 NAS 密码输入框：
 * - 受控显隐状态（由父弹窗控制开关与关闭时自动重置为隐藏）；
 * - 关闭自动首字母大写、自动纠正与拼写检查，防止明文态误改密码字符。
 */
export const NasPasswordInput = React.forwardRef<TextInputInstance, NasPasswordInputProps>(
  function NasPasswordInput(
    {
      visible,
      onToggleVisible,
      accentColor = AppTheme.accent,
      containerStyle,
      style,
      placeholderTextColor = AppTheme.textSecondary,
      textContentType = 'password',
      autoComplete = 'password',
      ...rest
    },
    ref,
  ) {
    return (
      <View style={[styles.wrap, containerStyle]}>
        <TextInput
          ref={ref}
          {...rest}
          placeholderTextColor={placeholderTextColor}
          secureTextEntry={!visible}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          textContentType={textContentType}
          autoComplete={autoComplete}
          style={[styles.input, style]}
        />
        <Pressable
          onPress={onToggleVisible}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={visible ? '隐藏密码' : '显示密码'}
          style={({ pressed }) => [styles.toggleBtn, pressed && { opacity: 0.7 }]}
        >
          <Ionicons
            name={visible ? 'eye-off-outline' : 'eye-outline'}
            size={18}
            color={visible ? accentColor : AppTheme.textSecondary}
          />
        </Pressable>
      </View>
    );
  },
);

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: AppTheme.background,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    paddingLeft: 12,
    paddingRight: 4,
  },
  input: {
    flex: 1,
    color: AppTheme.textPrimary,
    paddingVertical: 10,
    paddingRight: 4,
    fontSize: 13,
  },
  toggleBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
