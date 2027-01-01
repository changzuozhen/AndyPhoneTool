import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { type Href, Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ResponsiveContainer } from '@/components/ResponsiveContainer';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SectionHeader } from '@/components/SectionHeader';
import {
  ActionButton,
  InfoBadge,
  NoticeBanner,
  TelemetryTile,
} from '@/components/ui';
import { AppLayout, AppTheme, DesignTokens } from '@/constants/theme';
import { appDebugRegistry } from '@/lib/diagnostics/debugBridgeRuntime';
import { exportDiagnosticLogFile } from '@/lib/diagnostics/diagnosticExport';
import {
  countProbeStatuses,
  formatProbeReportMarkdown,
  PROBE_STEP_CATALOG,
  type NasSyncProbeReport,
  type ProbeStatus,
  type ProbeStepId,
  type ProbeStepResult,
} from '@/lib/diagnostics/nasSyncProbeLogic';
import {
  loadLastNasDupAuditReport,
  runNasDuplicateAndP6Audit,
  type NasDupAuditReport,
} from '@/lib/diagnostics/nasDupAuditRunner';
import {
  clearLastNasSyncProbeReport,
  loadLastNasSyncProbeReport,
  runNasSyncProbeSuite,
  saveNasSyncProbeReport,
} from '@/lib/diagnostics/nasSyncProbeRunner';
import {
  getStoredSid,
  loadNasConfig,
  subscribeNasAuthChanges,
} from '@/lib/synology/nasKeychain';
import type { SemanticTone } from '@/constants/theme';

const STATUS_META: Record<
  ProbeStatus,
  { label: string; tone: SemanticTone; icon: React.ComponentProps<typeof Ionicons>['name'] }
> = {
  pending: { label: '待运行', tone: 'neutral', icon: 'ellipse-outline' },
  running: { label: '探测中', tone: 'accent', icon: 'sync-outline' },
  pass: { label: '通过', tone: 'success', icon: 'checkmark-circle-outline' },
  warn: { label: '需注意', tone: 'warm', icon: 'warning-outline' },
  fail: { label: '失败', tone: 'danger', icon: 'close-circle-outline' },
  unsupported: { label: '不支持', tone: 'neutral', icon: 'ban-outline' },
  skipped: { label: '已跳过', tone: 'neutral', icon: 'remove-circle-outline' },
};

function buildPendingSteps(): Record<ProbeStepId, ProbeStepResult> {
  const map = {} as Record<ProbeStepId, ProbeStepResult>;
  for (const item of PROBE_STEP_CATALOG) {
    map[item.id] = {
      id: item.id,
      title: item.title,
      status: 'pending',
      summary: '等待执行',
      durationMs: 0,
      details: {},
    };
  }
  return map;
}

export default function NasSyncProbeScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ autorun?: string }>();
  const insets = useSafeAreaInsets();

  const [nasStatus, setNasStatus] = useState<{
    configured: boolean;
    hasFotoSid: boolean;
    connectionMode: string;
    resolvedRoute: string;
  }>({
    configured: false,
    hasFotoSid: false,
    connectionMode: '—',
    resolvedRoute: '—',
  });

  const [includeSharedSpace, setIncludeSharedSpace] = useState(true);
  const [includeAlbumLimit500, setIncludeAlbumLimit500] = useState(true);
  const [running, setRunning] = useState(false);
  const [stepMap, setStepMap] = useState<Record<ProbeStepId, ProbeStepResult>>(() =>
    buildPendingSteps(),
  );
  const [lastReport, setLastReport] = useState<NasSyncProbeReport | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [dupAuditRunning, setDupAuditRunning] = useState(false);
  const [dupAuditProgress, setDupAuditProgress] = useState<string>('');
  const [dupAuditReport, setDupAuditReport] = useState<NasDupAuditReport | null>(null);
  const autoRunTriggeredRef = useRef(false);
  const [notice, setNotice] = useState<{ tone: Exclude<SemanticTone, 'neutral'>; text: string } | null>(null);

  const refreshConnectionStatus = useCallback(async () => {
    const [cfg, sid] = await Promise.all([loadNasConfig(), getStoredSid('Foto')]);
    setNasStatus({
      configured: Boolean(cfg.host.trim()),
      hasFotoSid: Boolean(sid),
      connectionMode: cfg.connectionMode ?? 'direct',
      resolvedRoute: cfg.resolvedRoute ?? 'unknown',
    });
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refreshConnectionStatus();
      const saved = loadLastNasSyncProbeReport();
      if (saved) {
        setLastReport(saved);
        setStepMap((prev) => {
          const next = { ...prev };
          for (const s of saved.steps) {
            next[s.id] = s;
          }
          return next;
        });
      }
      const savedAudit = loadLastNasDupAuditReport();
      if (savedAudit) {
        setDupAuditReport(savedAudit);
      }
      const unsub = subscribeNasAuthChanges(() => {
        void refreshConnectionStatus();
      });
      return () => {
        unsub();
      };
    }, [refreshConnectionStatus]),
  );

  const allStepsList = useMemo(
    () => PROBE_STEP_CATALOG.map((item) => stepMap[item.id]),
    [stepMap],
  );
  const summaryCounts = useMemo(() => countProbeStatuses(allStepsList), [allStepsList]);

  const handleRun = useCallback(
    async (stepIds?: ProbeStepId[]) => {
      if (running) return;
      if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
      setRunning(true);
      setNotice(null);
      try {
        const report = await runNasSyncProbeSuite({
          stepIds,
          includeSharedSpace,
          includeAlbumLimit500,
          onStepUpdate: (updated) => {
            setStepMap((prev) => ({
              ...prev,
              [updated.id]: updated,
            }));
          },
        });
        if (!stepIds || stepIds.length === PROBE_STEP_CATALOG.length) {
          setLastReport(report);
        } else {
          setLastReport((prev) => {
            const mergedById = new Map<ProbeStepId, ProbeStepResult>();
            for (const s of prev?.steps ?? []) mergedById.set(s.id, s);
            for (const s of report.steps) mergedById.set(s.id, s);
            const mergedSteps = PROBE_STEP_CATALOG.map(
              (c) => mergedById.get(c.id) ?? stepMap[c.id],
            );
            const nextReport: NasSyncProbeReport = {
              ...report,
              steps: mergedSteps,
              summaryCounts: countProbeStatuses(mergedSteps),
            };
            saveNasSyncProbeReport(nextReport);
            return nextReport;
          });
        }
        await refreshConnectionStatus();
        setNotice({
          tone: report.summaryCounts.fail > 0 ? 'warm' : 'success',
          text: `验证完成：通过 ${report.summaryCounts.pass} · 需注意 ${report.summaryCounts.warn} · 失败 ${report.summaryCounts.fail} · 不支持 ${report.summaryCounts.unsupported}（日志与报告已落盘）`,
        });
      } catch (err) {
        setNotice({
          tone: 'danger',
          text: `验证执行异常：${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        setRunning(false);
      }
    },
    [includeAlbumLimit500, includeSharedSpace, refreshConnectionStatus, running, stepMap],
  );

  const handleRunDupAudit = useCallback(async () => {
    if (dupAuditRunning || running) return;
    if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
    setDupAuditRunning(true);
    setDupAuditProgress('准备扫描…');
    setNotice(null);
    try {
      const report = await runNasDuplicateAndP6Audit({
        onProgress: (msg) => setDupAuditProgress(msg),
      });
      setDupAuditReport(report);
      setNotice({
        tone: 'success',
        text: `全量重复审计完成：已审计 ${report.albums.length} 个相册，解析 ${Object.keys(report.resolvedFolderPaths).length} 个相关目录（报告已落盘）`,
      });
    } catch (err) {
      setNotice({
        tone: 'danger',
        text: `重复审计失败：${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setDupAuditRunning(false);
      setDupAuditProgress('');
    }
  }, [dupAuditRunning, running]);

  useEffect(() => {
    if (params.autorun === 'dup-audit' && !autoRunTriggeredRef.current) {
      autoRunTriggeredRef.current = true;
      void handleRunDupAudit();
    }
  }, [handleRunDupAudit, params.autorun]);

  const handleCopyMarkdown = useCallback(async () => {
    const activeReport: NasSyncProbeReport =
      lastReport ?? {
        schemaVersion: 1,
        generatedAtIso: new Date().toISOString(),
        generatedAtTs: Date.now(),
        platform: `${Platform.OS} ${String(Platform.Version ?? '')}`.trim(),
        deviceModel: 'current',
        nasConfigured: nasStatus.configured,
        hasFotoSession: nasStatus.hasFotoSid,
        connectionMode: nasStatus.connectionMode,
        resolvedRoute: nasStatus.resolvedRoute,
        options: { includeSharedSpace, includeAlbumLimit500 },
        steps: allStepsList,
        summaryCounts,
      };
    await Clipboard.setStringAsync(formatProbeReportMarkdown(activeReport));
    setNotice({ tone: 'success', text: '已复制脱敏验证报告（Markdown）' });
  }, [
    allStepsList,
    includeAlbumLimit500,
    includeSharedSpace,
    lastReport,
    nasStatus,
    summaryCounts,
  ]);

  const handleExportLogs = useCallback(async () => {
    const header = lastReport ? formatProbeReportMarkdown(lastReport) : undefined;
    const res = await exportDiagnosticLogFile({ customHeaderMarkdown: header });
    setNotice({
      tone: 'accent',
      text: res.shared
        ? `已分享诊断包 ${res.fileName}`
        : `已将 ${res.entryCount} 条运行日志复制/暂存`,
    });
  }, [lastReport]);

  const handleClear = useCallback(() => {
    clearLastNasSyncProbeReport();
    setLastReport(null);
    setStepMap(buildPendingSteps());
    setExpandedIds({});
    setNotice({ tone: 'accent', text: '已清空本地上次验证结果' });
  }, []);

  React.useEffect(() => {
    return appDebugRegistry.registerAction({
      name: 'nas_sync_probe.run',
      label: '执行 NAS 只读探测',
      description: '触发 P1–P11 只读验证并写入 nas-sync-probe-latest.json',
      group: 'diag',
      run: async (args) => {
        const rawSteps = Array.isArray(args?.stepIds)
          ? args.stepIds.filter((s): s is ProbeStepId => typeof s === 'string')
          : undefined;
        const report = await runNasSyncProbeSuite({
          stepIds: rawSteps && rawSteps.length > 0 ? rawSteps : undefined,
          includeSharedSpace,
          includeAlbumLimit500,
          onStepUpdate: (updated) => {
            setStepMap((prev) => ({
              ...prev,
              [updated.id]: updated,
            }));
          },
        });
        setLastReport(report);
        await refreshConnectionStatus();
        return {
          summaryCounts: report.summaryCounts,
          generatedAtIso: report.generatedAtIso,
        };
      },
    });
  }, [includeAlbumLimit500, includeSharedSpace, refreshConnectionStatus]);

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenHeader
        title="NAS 同步与星级过滤验证"
        onBack={() => router.back()}
      />
      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: Math.max(insets.bottom, 20) + 28 },
        ]}
      >
        <ResponsiveContainer style={styles.inner}>
          <NoticeBanner
            tone="accent"
            icon="shield-checkmark-outline"
            title="100% 只读探测 · 自动落盘收口 TODO"
            message="本页全部探测均为只读请求：不会修改照片星标、不会删除文件、不会覆盖同步分片；落盘报告自动剥离 _sid、密码、passphrase、IP/域名与原始文件名。"
          />

          {notice ? (
            <NoticeBanner
              tone={notice.tone}
              icon={
                notice.tone === 'success'
                  ? 'checkmark-circle-outline'
                  : notice.tone === 'danger'
                    ? 'alert-circle-outline'
                    : 'information-circle-outline'
              }
              message={notice.text}
            />
          ) : null}

          <View style={styles.section}>
            <SectionHeader title="当前连接状态" />
            <View style={styles.card}>
              <View style={styles.telemetryGrid}>
                <TelemetryTile
                  label="NAS 配置"
                  value={nasStatus.configured ? '已配置' : '未配置'}
                  tone={nasStatus.configured ? 'success' : 'warm'}
                  style={styles.tileFlex}
                />
                <TelemetryTile
                  label="Foto 会话"
                  value={nasStatus.hasFotoSid ? '已登录' : '未登录'}
                  tone={nasStatus.hasFotoSid ? 'success' : 'danger'}
                  style={styles.tileFlex}
                />
                <TelemetryTile
                  label="连接模式"
                  value={nasStatus.connectionMode}
                  tone="neutral"
                  style={styles.tileFlex}
                />
                <TelemetryTile
                  label="当前路由"
                  value={nasStatus.resolvedRoute}
                  tone="neutral"
                  style={styles.tileFlex}
                />
              </View>

              {!nasStatus.configured || !nasStatus.hasFotoSid ? (
                <View style={styles.loginHintRow}>
                  <ActionButton
                    label="前往光筛登录 NAS"
                    icon="log-in-outline"
                    variant="warm"
                    onPress={() => router.push('/tools/photo-cull' as Href)}
                    style={{ flex: 1 }}
                  />
                  <ActionButton
                    label="打开设置"
                    icon="settings-outline"
                    variant="outline"
                    onPress={() => router.push('/settings' as Href)}
                  />
                </View>
              ) : null}
            </View>
          </View>

          <View style={styles.section}>
            <SectionHeader title="探测选项与操作" />
            <View style={styles.card}>
              <View style={styles.switchRow}>
                <View style={styles.switchTextCol}>
                  <Text style={styles.rowTitle}>探测共享空间 (SYNO.FotoTeam)</Text>
                  <Text style={styles.rowDesc}>校验 P5 共享空间权限与 list_with_filter 能力</Text>
                </View>
                <Switch
                  value={includeSharedSpace}
                  onValueChange={setIncludeSharedSpace}
                  disabled={running}
                  trackColor={{ false: AppTheme.border, true: AppTheme.accent }}
                />
              </View>
              <View style={styles.divider} />
              <View style={styles.switchRow}>
                <View style={styles.switchTextCol}>
                  <Text style={styles.rowTitle}>测试相册 limit=500 分页上限</Text>
                  <Text style={styles.rowDesc}>在 P9 中额外测算单页 500 项的耗时与返回量</Text>
                </View>
                <Switch
                  value={includeAlbumLimit500}
                  onValueChange={setIncludeAlbumLimit500}
                  disabled={running}
                  trackColor={{ false: AppTheme.border, true: AppTheme.accent }}
                />
              </View>
              <View style={styles.divider} />
              <ActionButton
                label={running ? '正在执行只读验证…' : '一键执行全部验证 (P1–P11)'}
                icon={running ? undefined : 'play-circle-outline'}
                variant="primary"
                loading={running}
                disabled={running || dupAuditRunning}
                fullWidth
                onPress={() => void handleRun()}
              />
              <ActionButton
                label={
                  dupAuditRunning
                    ? dupAuditProgress || '正在全量扫描重复与 P6 归属…'
                    : '只读全量重复审计 (含目录名 + P6 归属)'
                }
                icon={dupAuditRunning ? undefined : 'albums-outline'}
                variant="outline"
                loading={dupAuditRunning}
                disabled={running || dupAuditRunning}
                fullWidth
                onPress={() => void handleRunDupAudit()}
              />
              <View style={styles.subBtnRow}>
                <ActionButton
                  label="复制报告"
                  icon="copy-outline"
                  variant="outline"
                  disabled={running}
                  onPress={() => void handleCopyMarkdown()}
                  style={{ flex: 1 }}
                />
                <ActionButton
                  label="导出日志"
                  icon="share-outline"
                  variant="outline"
                  disabled={running}
                  onPress={() => void handleExportLogs()}
                  style={{ flex: 1 }}
                />
                <ActionButton
                  label="清空"
                  icon="trash-outline"
                  variant="ghost"
                  disabled={running}
                  onPress={handleClear}
                />
              </View>
            </View>
          </View>

          {dupAuditReport ? (
            <View style={styles.section}>
              <SectionHeader title="全相册重复审计与 P6 归属" />
              {dupAuditReport.albums.map((entry) => (
                <View key={entry.albumId} style={styles.stepCard}>
                  <Text style={styles.stepTitle}>
                    {`${entry.albumName} (#${entry.albumId} · ${entry.albumType})`}
                  </Text>
                  <Text style={styles.stepSummary}>
                    {`总 ${entry.audit.totalItems} 项 · 精确重复 ${entry.audit.exactDupGroups} 组（多余 ${entry.audit.exactDupExtraItems} 份 / 浪费 ${(entry.audit.exactDupWastedBytes / (1024 * 1024)).toFixed(1)} MB / 星级冲突 ${entry.audit.exactDupRatingConflictGroups} 组） · 同秒同名不同大小 ${entry.audit.sameTimeStemDiffSizeSameExtGroups} 组`}
                  </Text>
                  {entry.p6Membership ? (
                    <Text style={styles.stepDesc}>
                      {`P6 归属：[${entry.p6Membership.verdict}] ${entry.p6Membership.reason}`}
                    </Text>
                  ) : null}
                </View>
              ))}
            </View>
          ) : null}

          <View style={styles.section}>
            <SectionHeader title="结果总览" />
            <View style={styles.summaryStrip}>
              <TelemetryTile label="通过" value={String(summaryCounts.pass)} tone="success" style={styles.tileFlex} />
              <TelemetryTile label="需注意" value={String(summaryCounts.warn)} tone="warm" style={styles.tileFlex} />
              <TelemetryTile label="失败" value={String(summaryCounts.fail)} tone="danger" style={styles.tileFlex} />
              <TelemetryTile
                label="不支持"
                value={String(summaryCounts.unsupported)}
                tone="neutral"
                style={styles.tileFlex}
              />
            </View>
          </View>

          <View style={styles.section}>
            <SectionHeader title="探测清单 (P1–P11)" />
            <View style={styles.stepList}>
              {PROBE_STEP_CATALOG.map((item) => {
                const res = stepMap[item.id];
                const meta = STATUS_META[res.status];
                const expanded = Boolean(expandedIds[item.id]);
                const hasDetails = Object.keys(res.details).length > 0 || Boolean(res.errorDetail);

                return (
                  <View key={item.id} style={styles.stepCard}>
                    <View style={styles.stepHeaderRow}>
                      <View style={styles.stepCodeBadge}>
                        <Text style={styles.stepCodeText}>{item.code}</Text>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.stepTitle}>{item.title}</Text>
                        <Text style={styles.stepDesc}>{item.description}</Text>
                      </View>
                      {res.status === 'running' ? (
                        <ActivityIndicator size="small" color={AppTheme.accent} />
                      ) : (
                        <InfoBadge
                          label={meta.label}
                          tone={meta.tone}
                          icon={meta.icon}
                        />
                      )}
                    </View>

                    <Text style={styles.stepSummary}>{res.summary}</Text>

                    <View style={styles.stepFooterRow}>
                      <Text style={styles.stepDuration}>
                        {res.durationMs > 0 ? `耗时 ${res.durationMs} ms` : '—'}
                      </Text>
                      <View style={styles.stepActions}>
                        {hasDetails ? (
                          <Pressable
                            onPress={() =>
                              setExpandedIds((prev) => ({
                                ...prev,
                                [item.id]: !prev[item.id],
                              }))
                            }
                            hitSlop={6}
                            style={styles.stepLinkBtn}
                          >
                            <Text style={styles.stepLinkText}>
                              {expanded ? '收起 JSON' : '查看详情'}
                            </Text>
                          </Pressable>
                        ) : null}
                        <Pressable
                          onPress={() => void handleRun([item.id])}
                          disabled={running}
                          hitSlop={6}
                          style={[styles.stepLinkBtn, running && { opacity: 0.4 }]}
                        >
                          <Text style={styles.stepRunText}>单跑</Text>
                        </Pressable>
                      </View>
                    </View>

                    {expanded && hasDetails ? (
                      <View style={styles.jsonBox}>
                        {res.errorDetail ? (
                          <Text style={styles.errorDetailText}>
                            {`errorCode=${res.errorCode ?? '?'} · ${res.errorDetail}`}
                          </Text>
                        ) : null}
                        <Text style={styles.jsonText} selectable>
                          {JSON.stringify(res.details, null, 2)}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          </View>
        </ResponsiveContainer>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: AppTheme.background,
  },
  scrollContent: {
    paddingHorizontal: AppLayout.screenPaddingX,
    paddingTop: 12,
  },
  inner: {
    gap: 14,
  },
  section: {
    gap: 8,
  },
  card: {
    backgroundColor: AppTheme.surface,
    borderRadius: DesignTokens.radius.lg,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 14,
    gap: 12,
  },
  telemetryGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  summaryStrip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  tileFlex: {
    flex: 1,
    minWidth: 110,
  },
  loginHintRow: {
    flexDirection: 'row',
    gap: 8,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  switchTextCol: {
    flex: 1,
    gap: 2,
  },
  rowTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: AppTheme.textPrimary,
  },
  rowDesc: {
    fontSize: 12,
    color: AppTheme.textSecondary,
  },
  divider: {
    height: 1,
    backgroundColor: AppTheme.border,
  },
  subBtnRow: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
  },
  stepList: {
    gap: 10,
  },
  stepCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: DesignTokens.radius.md,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 12,
    gap: 8,
  },
  stepHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  stepCodeBadge: {
    backgroundColor: DesignTokens.surface.recessed,
    borderWidth: 1,
    borderColor: AppTheme.border,
    borderRadius: DesignTokens.radius.sm,
    paddingHorizontal: 7,
    paddingVertical: 3,
    marginTop: 1,
  },
  stepCodeText: {
    fontSize: 11,
    fontWeight: '700',
    color: AppTheme.accent,
    fontVariant: ['tabular-nums'],
  },
  stepTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: AppTheme.textPrimary,
  },
  stepDesc: {
    fontSize: 12,
    color: AppTheme.textSecondary,
    marginTop: 1,
  },
  stepSummary: {
    fontSize: 13,
    color: AppTheme.textPrimary,
    lineHeight: 18,
  },
  stepFooterRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  stepDuration: {
    fontSize: 11,
    color: AppTheme.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  stepActions: {
    flexDirection: 'row',
    gap: 12,
    alignItems: 'center',
  },
  stepLinkBtn: {
    paddingVertical: 2,
    paddingHorizontal: 4,
  },
  stepLinkText: {
    fontSize: 12,
    fontWeight: '600',
    color: AppTheme.textSecondary,
  },
  stepRunText: {
    fontSize: 12,
    fontWeight: '700',
    color: AppTheme.accent,
  },
  jsonBox: {
    backgroundColor: DesignTokens.surface.recessed,
    borderRadius: DesignTokens.radius.sm,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 10,
    gap: 6,
  },
  errorDetailText: {
    fontSize: 11,
    color: AppTheme.danger,
    fontWeight: '600',
  },
  jsonText: {
    fontSize: 11,
    color: AppTheme.textSecondary,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
    lineHeight: 16,
  },
});
