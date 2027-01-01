/**
 * Synology Photos API 调试台（100% 只读）：
 * - 集中收录调研与 P1–P11 真机验证走通的全部 API 契约、版本范围与耗时基准；
 * - 支持一键针对当前登录 NAS 发起脱敏只读探测，并复制无敏感信息的调用模板；
 * - 内置高危/失效接口避坑清单，方便后续新需求直接复用查阅。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { type Href, Stack, useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ResponsiveContainer } from '@/components/ResponsiveContainer';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SectionHeader } from '@/components/SectionHeader';
import {
  ActionButton,
  FilterPill,
  InfoBadge,
  InteractiveRow,
  NoticeBanner,
} from '@/components/ui';
import { AppLayout, AppTheme, DesignTokens } from '@/constants/theme';
import {
  formatLabSnippet,
  LAB_CATEGORIES,
  LAB_RATING_PRESETS,
  SYNOLOGY_API_LAB_ENDPOINTS,
  SYNOLOGY_API_PITFALLS,
  type LabCategoryId,
  type LabSpace,
  type SynologyApiLabEndpoint,
} from '@/lib/diagnostics/synologyApiLabCatalog';
import {
  runSynologyApiLabEndpoint,
  type SynologyApiLabRunResult,
} from '@/lib/diagnostics/synologyApiLabRunner';
import {
  getStoredSid,
  loadNasConfig,
  subscribeNasAuthChanges,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';

export default function SynologyApiLabScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [nasCfg, setNasCfg] = useState<NasServerConfig | null>(null);
  const [hasFotoSid, setHasFotoSid] = useState(false);
  const [hasFsSid, setHasFsSid] = useState(false);

  const [category, setCategory] = useState<LabCategoryId>('all');
  const [space, setSpace] = useState<LabSpace>('personal');
  const [ratingJson, setRatingJson] = useState('[1]');
  const [folderId, setFolderId] = useState('');
  const [itemIdsRaw, setItemIdsRaw] = useState('');
  const [keyword, setKeyword] = useState('');
  const [folderPath, setFolderPath] = useState('');

  const [runningId, setRunningId] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, SynologyApiLabRunResult>>({});
  const [notice, setNotice] = useState<{
    tone: 'success' | 'warm' | 'danger';
    message: string;
  } | null>(null);

  const refreshStatus = useCallback(async () => {
    const [cfg, foto, fs] = await Promise.all([
      loadNasConfig(),
      getStoredSid('Foto'),
      getStoredSid('FileStation'),
    ]);
    setNasCfg(cfg);
    setHasFotoSid(Boolean(foto));
    setHasFsSid(Boolean(fs));
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refreshStatus();
      const unsub = subscribeNasAuthChanges(() => {
        void refreshStatus();
      });
      return () => unsub();
    }, [refreshStatus]),
  );

  const visibleEndpoints = useMemo(() => {
    if (category === 'pitfalls') return [];
    if (category === 'all') return SYNOLOGY_API_LAB_ENDPOINTS;
    return SYNOLOGY_API_LAB_ENDPOINTS.filter((ep) => ep.category === category);
  }, [category]);

  const showPitfalls = category === 'all' || category === 'pitfalls';

  const handleRun = useCallback(
    async (endpoint: SynologyApiLabEndpoint) => {
      if (!nasCfg || !nasCfg.host.trim()) {
        setNotice({ tone: 'warm', message: '尚未配置 NAS，请先前往光筛或下载管理登录。' });
        return;
      }
      setRunningId(endpoint.id);
      setNotice(null);
      try {
        const res = await runSynologyApiLabEndpoint(nasCfg, endpoint, {
          space,
          ratingJson,
          folderId,
          itemIdsRaw,
          keyword,
          folderPath,
        });
        setResults((prev) => ({ ...prev, [endpoint.id]: res }));
        if (Platform.OS !== 'web') {
          void Haptics.notificationAsync(
            res.ok
              ? Haptics.NotificationFeedbackType.Success
              : Haptics.NotificationFeedbackType.Warning,
          ).catch(() => {});
        }
      } finally {
        setRunningId(null);
      }
    },
    [folderId, folderPath, itemIdsRaw, keyword, nasCfg, ratingJson, space],
  );

  const handleCopySnippet = useCallback(
    async (endpoint: SynologyApiLabEndpoint) => {
      const snippet = formatLabSnippet(endpoint, {
        space,
        ratingJson,
        folderId,
        itemIdsRaw,
        keyword,
        folderPath,
      });
      await Clipboard.setStringAsync(snippet);
      setNotice({ tone: 'success', message: `已复制「${endpoint.title}」脱敏调用模板` });
    },
    [folderId, folderPath, itemIdsRaw, keyword, ratingJson, space],
  );

  const handleCopyResult = useCallback(async (res: SynologyApiLabRunResult) => {
    const text = `// ${res.apiUsed} v${res.versionUsed} (${res.durationMs}ms, ok=${res.ok})\n${res.sanitizedJson}`;
    await Clipboard.setStringAsync(text);
    setNotice({ tone: 'success', message: '已复制脱敏响应预览' });
  }, []);

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenHeader
        title="Synology API 调试台"
        onBack={() => router.back()}
      />

      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: Math.max(insets.bottom + 24, 32) },
        ]}
      >
        <ResponsiveContainer style={styles.inner}>
          <NoticeBanner
            tone="accent"
            message="本页所有探测均为 100% 只读请求，响应预览与复制模板均已剔除 _sid、passphrase、文件名与真实路径。"
          />

          {/* 会话状态与回归套件快捷入口 */}
          <View style={styles.statusCard}>
            <View style={styles.statusBadges}>
              <InfoBadge
                label={nasCfg?.host ? 'NAS 已配置' : 'NAS 未配置'}
                tone={nasCfg?.host ? 'success' : 'warm'}
                dot
              />
              <InfoBadge
                label={hasFotoSid ? 'Foto 已登录' : 'Foto 未登录'}
                tone={hasFotoSid ? 'success' : 'neutral'}
                dot
              />
              <InfoBadge
                label={hasFsSid ? 'FileStation 已登录' : 'FileStation 未登录'}
                tone={hasFsSid ? 'success' : 'neutral'}
                dot
              />
            </View>
            <InteractiveRow
              title="P1–P11 自动化回归探测页"
              subtitle="批量校验跨设备同步分片与 0★–5★ 精确求和"
              icon="flask-outline"
              trailing="chevron"
              onPress={() => router.push('/tools/nas-sync-probe' as Href)}
            />
          </View>

          {notice ? <NoticeBanner tone={notice.tone} message={notice.message} /> : null}

          {/* 公共参数面板 */}
          <View style={styles.paramsCard}>
            <SectionHeader title="公共探测参数" />
            <View style={styles.rowWrap}>
              <FilterPill
                label="个人空间"
                selected={space === 'personal'}
                onPress={() => setSpace('personal')}
              />
              <FilterPill
                label="共享空间"
                selected={space === 'shared'}
                onPress={() => setSpace('shared')}
              />
            </View>
            <View style={styles.rowWrap}>
              {LAB_RATING_PRESETS.map((p) => (
                <FilterPill
                  key={p.value}
                  label={p.label}
                  selected={ratingJson === p.value}
                  onPress={() => setRatingJson(p.value)}
                />
              ))}
            </View>
            <View style={styles.inputsGrid}>
              <TextInput
                value={folderId}
                onChangeText={setFolderId}
                placeholder="folder_id（可选，正整数）"
                placeholderTextColor={AppTheme.textSecondary}
                keyboardType="number-pad"
                style={styles.input}
              />
              <TextInput
                value={itemIdsRaw}
                onChangeText={setItemIdsRaw}
                placeholder="item ids（如 123,456）"
                placeholderTextColor={AppTheme.textSecondary}
                style={styles.input}
              />
              <TextInput
                value={keyword}
                onChangeText={setKeyword}
                placeholder="Search 关键词（默认 IMG）"
                placeholderTextColor={AppTheme.textSecondary}
                style={styles.input}
              />
              <TextInput
                value={folderPath}
                onChangeText={setFolderPath}
                placeholder="FileStation 目录（留空列共享根）"
                placeholderTextColor={AppTheme.textSecondary}
                style={styles.input}
              />
            </View>
          </View>

          {/* 分类筛选 */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.categoryRow}
          >
            {LAB_CATEGORIES.map((cat) => (
              <FilterPill
                key={cat.id}
                label={cat.label}
                selected={category === cat.id}
                onPress={() => setCategory(cat.id)}
              />
            ))}
          </ScrollView>

          {/* 可执行 API 卡片 */}
          {visibleEndpoints.map((ep) => {
            const res = results[ep.id];
            const isRunning = runningId === ep.id;
            const activeApi =
              ep.supportsSpaceToggle && space === 'shared' && ep.apiShared
                ? ep.apiShared
                : ep.apiPersonal;

            return (
              <View key={ep.id} style={styles.card}>
                <View style={styles.cardHeader}>
                  <View style={{ flex: 1, gap: 3 }}>
                    <Text style={styles.cardTitle}>{ep.title}</Text>
                    <Text style={styles.cardApi} numberOfLines={1}>
                      {activeApi} · {ep.method} (v{ep.version})
                    </Text>
                  </View>
                  <InfoBadge label={ep.benchmarkNote} tone="accent" mono size="xs" />
                </View>

                <Text style={styles.cardSummary}>{ep.summary}</Text>

                <View style={styles.metaRow}>
                  <InfoBadge label={ep.verifiedRange} tone="neutral" size="xs" mono />
                  <InfoBadge
                    label={ep.sessionScope === 'none' ? '免登录' : `需 ${ep.sessionScope}`}
                    tone={ep.sessionScope === 'none' ? 'success' : 'warm'}
                    size="xs"
                  />
                  {ep.supportsSpaceToggle ? (
                    <InfoBadge label="支持双空间" tone="accent" size="xs" />
                  ) : null}
                </View>

                <View style={styles.btnRow}>
                  <ActionButton
                    label={isRunning ? '探测中…' : '运行探测'}
                    icon={isRunning ? undefined : 'play-outline'}
                    variant="primary"
                    disabled={isRunning || Boolean(runningId)}
                    onPress={() => void handleRun(ep)}
                    style={{ flex: 1 }}
                  />
                  <Pressable
                    onPress={() => void handleCopySnippet(ep)}
                    style={({ pressed }) => [styles.ghostBtn, pressed && { opacity: 0.78 }]}
                  >
                    <Ionicons name="copy-outline" size={14} color={AppTheme.textPrimary} />
                    <Text style={styles.ghostBtnText}>复制模板</Text>
                  </Pressable>
                </View>

                {isRunning ? (
                  <View style={styles.runningRow}>
                    <ActivityIndicator size="small" color={AppTheme.accent} />
                    <Text style={styles.runningText}>正在执行只读请求…</Text>
                  </View>
                ) : null}

                {res ? (
                  <View style={[styles.resultBox, res.ok ? styles.resultOk : styles.resultFail]}>
                    <View style={styles.resultTopRow}>
                      <Text style={styles.resultTitle}>
                        {res.ok ? '成功' : `失败 (${res.errorCode ?? 'err'})`} · {res.durationMs}ms
                        {res.count !== null ? ` · count=${res.count}` : ''}
                        {res.listLength !== null ? ` · list=${res.listLength}` : ''}
                      </Text>
                      {res.sanitizedJson ? (
                        <Pressable onPress={() => void handleCopyResult(res)} hitSlop={6}>
                          <Text style={styles.copyLink}>复制JSON</Text>
                        </Pressable>
                      ) : null}
                    </View>
                    {res.errorDetail ? (
                      <Text style={styles.errorText}>{res.errorDetail}</Text>
                    ) : null}
                    {res.topKeys.length > 0 ? (
                      <Text style={styles.keysText}>顶层键：{res.topKeys.join(', ')}</Text>
                    ) : null}
                    {res.sanitizedJson ? (
                      <Text selectable style={styles.jsonText}>
                        {res.sanitizedJson}
                      </Text>
                    ) : null}
                  </View>
                ) : null}
              </View>
            );
          })}

          {/* 已知禁用与避坑清单 */}
          {showPitfalls ? (
            <View style={styles.pitfallSection}>
              <SectionHeader title="已知避坑与禁用清单" />
              {SYNOLOGY_API_PITFALLS.map((p) => (
                <View key={p.id} style={styles.pitfallCard}>
                  <View style={styles.pitfallHeader}>
                    <InfoBadge
                      label={p.severity === 'danger' ? '高危' : p.severity === 'warm' ? '易踩坑' : '经验'}
                      tone={p.severity}
                      size="xs"
                    />
                    <Text style={styles.pitfallTitle}>{p.title}</Text>
                  </View>
                  <Text style={styles.pitfallApi}>{p.api}</Text>
                  <Text style={styles.pitfallBody}>{p.detail}</Text>
                  <Text style={styles.pitfallFix}>应对：{p.workaround}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </ResponsiveContainer>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: AppTheme.background },
  scrollContent: { paddingHorizontal: AppLayout.screenPaddingX, paddingTop: 10 },
  inner: { gap: 12 },

  statusCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 12,
    gap: 10,
  },
  statusBadges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },

  paramsCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 12,
    gap: 10,
  },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  inputsGrid: { gap: 8 },
  input: {
    minHeight: 40,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
    color: AppTheme.textPrimary,
    paddingHorizontal: 11,
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },

  categoryRow: { gap: 8, paddingVertical: 2 },

  card: {
    backgroundColor: AppTheme.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 13,
    gap: 9,
  },
  cardHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  cardTitle: { color: AppTheme.textPrimary, fontSize: 14, fontWeight: '800' },
  cardApi: {
    color: AppTheme.accentWarm,
    fontSize: 11,
    fontWeight: '700',
    fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
  },
  cardSummary: { color: AppTheme.textSecondary, fontSize: 12, lineHeight: 17 },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  btnRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  ghostBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 40,
    paddingHorizontal: 12,
    borderRadius: DesignTokens.radius.md,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
  },
  ghostBtnText: { color: AppTheme.textPrimary, fontSize: 12, fontWeight: '700' },

  runningRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  runningText: { color: AppTheme.accent, fontSize: 12 },

  resultBox: {
    borderRadius: 11,
    borderWidth: 1,
    padding: 10,
    gap: 5,
  },
  resultOk: {
    backgroundColor: 'rgba(74,222,128,0.06)',
    borderColor: 'rgba(74,222,128,0.35)',
  },
  resultFail: {
    backgroundColor: 'rgba(255,107,107,0.08)',
    borderColor: 'rgba(255,107,107,0.4)',
  },
  resultTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  resultTitle: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  copyLink: { color: AppTheme.accentWarm, fontSize: 11, fontWeight: '700' },
  errorText: { color: AppTheme.danger, fontSize: 12 },
  keysText: { color: AppTheme.textSecondary, fontSize: 11 },
  jsonText: {
    color: AppTheme.textPrimary,
    fontSize: 10.5,
    lineHeight: 15,
    fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
  },

  pitfallSection: { gap: 9, marginTop: 4 },
  pitfallCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 12,
    gap: 5,
  },
  pitfallHeader: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  pitfallTitle: { flex: 1, color: AppTheme.textPrimary, fontSize: 13, fontWeight: '800' },
  pitfallApi: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
  },
  pitfallBody: { color: AppTheme.textPrimary, fontSize: 12, lineHeight: 17 },
  pitfallFix: { color: AppTheme.success, fontSize: 11.5, fontWeight: '600', lineHeight: 16 },
});
