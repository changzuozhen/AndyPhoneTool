import { Ionicons } from '@expo/vector-icons';
import { Link, Stack } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { AppLayout, AppTheme } from '@/constants/theme';

export default function NotFoundScreen() {
  return (
    <>
      <Stack.Screen options={{ title: '页面不存在', headerShown: false }} />
      <View style={styles.container}>
        <View style={styles.card}>
          <View style={styles.iconWrap}>
            <Ionicons
              name="compass-outline"
              size={32}
              color={AppTheme.accent}
            />
          </View>
          <Text style={styles.code}>404</Text>
          <Text style={styles.title}>未找到该页面</Text>
          <Text style={styles.description}>
            你访问的路由不存在或已调整位置，请返回工具箱首页继续浏览。
          </Text>
          <Link href="/" asChild>
            <Pressable
              style={({ pressed }) => [
                styles.homeButton,
                pressed && styles.homeButtonPressed,
              ]}
            >
              <Ionicons name="home-outline" size={18} color="#0F1117" />
              <Text style={styles.homeButtonText}>返回首页</Text>
            </Pressable>
          </Link>
        </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    backgroundColor: AppTheme.background,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    alignItems: 'center',
    paddingHorizontal: 28,
    paddingVertical: 32,
    borderRadius: 20,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
    gap: 10,
  },
  iconWrap: {
    width: 64,
    height: 64,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(77, 163, 255, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(77, 163, 255, 0.28)',
    marginBottom: 4,
  },
  code: {
    color: AppTheme.accent,
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 2,
    fontVariant: ['tabular-nums'],
  },
  title: {
    color: AppTheme.textPrimary,
    fontSize: 22,
    fontWeight: '700',
  },
  description: {
    color: AppTheme.textSecondary,
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
    marginBottom: 8,
  },
  homeButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: AppLayout.buttonHeight,
    paddingHorizontal: 22,
    borderRadius: AppLayout.buttonRadius,
    backgroundColor: AppTheme.accent,
  },
  homeButtonPressed: {
    opacity: 0.86,
  },
  homeButtonText: {
    color: '#0F1117',
    fontSize: 15,
    fontWeight: '700',
  },
});
