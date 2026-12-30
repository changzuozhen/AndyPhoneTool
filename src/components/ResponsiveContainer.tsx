import type { ReactNode } from 'react';
import { type StyleProp, StyleSheet, View, type ViewStyle } from 'react-native';

import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';

type ResponsiveContainerProps = {
  children: ReactNode;
  maxWidth?: number;
  style?: StyleProp<ViewStyle>;
  align?: 'center' | 'stretch';
};

export function ResponsiveContainer({
  children,
  maxWidth,
  style,
  align = 'center',
}: ResponsiveContainerProps) {
  const layout = useResponsiveLayout();
  const resolvedMaxWidth = maxWidth ?? layout.contentMaxWidth;

  return (
    <View
      style={[
        styles.base,
        align === 'center'
          ? { maxWidth: resolvedMaxWidth, alignSelf: 'center' }
          : undefined,
        style,
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  base: {
    width: '100%',
  },
});
