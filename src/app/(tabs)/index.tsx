import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ToolCard } from '@/components/ToolCard';
import { AppLayout, AppTheme } from '@/constants/theme';
import { TOOLS } from '@/constants/tools';
import { formatProvenanceHomeBadge } from '@/lib/build-provenance/buildProvenance';
import { getRuntimeBuildProvenance } from '@/lib/build-provenance/runtimeProvenance';

export default function HomeScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const buildProvenance = useMemo(() => getRuntimeBuildProvenance(), []);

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
        {buildProvenance ? (
          <Pressable
            style={[
              styles.provenancePill,
              buildProvenance.dirty && styles.provenancePillDirty,
            ]}
            onPress={() => router.push('/tools/device-info')}
          >
            <View
              style={[
                styles.provenanceDot,
                {
                  backgroundColor:
                    buildProvenance.variant === 'release'
                      ? AppTheme.success
                      : AppTheme.accent,
                },
              ]}
            />
            <Text style={styles.provenanceText} numberOfLines={1}>
              {formatProvenanceHomeBadge(buildProvenance)}
            </Text>
            <Ionicons
              name="chevron-forward"
              size={12}
              color={AppTheme.textSecondary}
            />
          </Pressable>
        ) : null}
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
  provenancePill: {
    alignSelf: 'flex-start',
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  provenancePillDirty: {
    borderColor: 'rgba(255, 179, 71, 0.55)',
  },
  provenanceDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  provenanceText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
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
