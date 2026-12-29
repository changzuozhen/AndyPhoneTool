import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ToolCard } from '@/components/ToolCard';
import { AppLayout, AppTheme } from '@/constants/theme';
import { TOOLS } from '@/constants/tools';

export default function HomeScreen() {
  const insets = useSafeAreaInsets();

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={[
        styles.container,
        { paddingTop: insets.top + 16, paddingBottom: insets.bottom + 28 },
      ]}
    >
      <View style={styles.header}>
        <Text style={styles.appName}>AndyPhoneTool</Text>
        <Text style={styles.subtitle}>手机快捷工具箱 · 一触即达</Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>工具</Text>
        <View style={styles.toolList}>
          {TOOLS.map((tool) => (
            <ToolCard key={tool.id} tool={tool} />
          ))}
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: AppTheme.background,
  },
  container: {
    paddingHorizontal: AppLayout.screenPaddingX,
  },
  header: {
    marginBottom: 28,
    gap: 6,
  },
  appName: {
    color: AppTheme.textPrimary,
    fontSize: 28,
    fontWeight: '800',
    letterSpacing: -0.5,
  },
  subtitle: {
    color: AppTheme.textSecondary,
    fontSize: 14,
  },
  section: {
    gap: 14,
  },
  sectionTitle: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 1,
  },
  toolList: {
    gap: 12,
  },
});
