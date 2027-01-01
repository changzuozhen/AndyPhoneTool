import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { type Href, usePathname, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppTheme, DesignTokens } from '@/constants/theme';
import { getRuntimeBuildProvenance } from '@/lib/build-provenance/runtimeProvenance';
import {
  getAppLogsDirectory,
  getLogStats,
  getMemoryLogEntries,
  subscribeAppLogs,
} from '@/lib/diagnostics/appLogger';
import {
  appDebugRegistry,
  persistLatestDebugSnapshot,
} from '@/lib/diagnostics/debugBridgeRuntime';
import {
  subscribeOpenFloatingDebugDrawer,
  updateFloatingDebugPreferences,
  useFloatingDebugPreferences,
} from '@/lib/diagnostics/debugPreferences';
import {
  type DebugActionResult,
  getSynologyFaultState,
  subscribeSynologyFault,
} from '@/lib/diagnostics/debugRegistryLogic';
import {
  copyDiagnosticReportToClipboard,
  exportDiagnosticLogFile,
} from '@/lib/diagnostics/diagnosticExport';
import {
  clampPillPosition,
  type PillViewportBounds,
  resolvePillPointFromRatio,
  snapPillToHorizontalEdge,
} from '@/lib/diagnostics/floatingPillMath';
import {
  setAllPerfMonitorsEnabled,
  updatePerfMonitorPreferences,
  usePerfMonitorPreferences,
} from '@/lib/diagnostics/perfMonitorPrefs';
import { countEnabledPerfMonitors } from '@/lib/diagnostics/perfMonitorModel';
import {
  PERF_HUD_PRESETS,
  detectActivePerfHudPreset,
} from '@/lib/diagnostics/perfHudModel';
import {
  applyPerfHudPresetSelection,
  updatePerfHudPreferences,
  usePerfHudPreferences,
} from '@/lib/diagnostics/perfHudPrefs';
import {
  getLiveDebugBridgeState,
  subscribeLiveDebugBridge,
} from '@/lib/diagnostics/liveDebugClient';
import { type AppLogEntry, type LogChannel } from '@/lib/diagnostics/logFormat';

const PILL_WIDTH = 78;
const PILL_HEIGHT = 32;

type DrawerTabKey = 'logs' | 'state' | 'actions' | 'bridge';
type ChannelFilterKey = 'all' | LogChannel;

const CHANNEL_FILTERS: { key: ChannelFilterKey; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'net', label: '网络' },
  { key: 'action', label: '操作' },
  { key: 'nav', label: '路由' },
  { key: 'lifecycle', label: '生命周期' },
  { key: 'error', label: '错误' },
];

const QUICK_ROUTES = [
  '/',
  '/tools/photo-cull',
  '/tools/nas-download',
  '/tools/device-info',
  '/tools/storage-center',
  '/tools/design-system',
  '/tools/nas-sync-probe',
  '/tools/synology-api-lab',
];

export interface FloatingDebugOverlayProps {
  hostScope?: 'root' | 'modal-screen';
}

function formatShortTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function FloatingDebugOverlay({ hostScope = 'root' }: FloatingDebugOverlayProps) {
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const prefs = useFloatingDebugPreferences();
  const perfPrefs = usePerfMonitorPreferences();
  const hudPrefs = usePerfHudPreferences();
  const activeHudPreset = detectActivePerfHudPreset(hudPrefs);
  const enabledPerfCount = countEnabledPerfMonitors(perfPrefs);
  const provenance = useMemo(() => getRuntimeBuildProvenance(), []);

  // iOS fullScreenModal 路由（如 photo-cull）下由页面内宿主机承载，避免被原生 Modal 遮挡
  const hiddenByModalHost =
    hostScope === 'root' &&
    (pathname.includes('photo-cull') || pathname.includes('camera-flash'));

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<DrawerTabKey>('logs');
  const [logStats, setLogStats] = useState(() => getLogStats());
  const [entries, setEntries] = useState<AppLogEntry[]>(() => getMemoryLogEntries());
  const [channelFilter, setChannelFilter] = useState<ChannelFilterKey>('all');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [activeFault, setActiveFault] = useState(() => getSynologyFaultState());
  const [bridgeState, setBridgeState] = useState(() => getLiveDebugBridgeState());
  const [snapshots, setSnapshots] = useState<Record<string, unknown>>({});
  const [actionsList, setActionsList] = useState(() => appDebugRegistry.listActions());
  const [actionParamText, setActionParamText] = useState('/tools/photo-cull');
  const [markLabelText, setMarkLabelText] = useState('');
  const [bridgeUrlText, setBridgeUrlText] = useState('');
  const [bridgeTokenText, setBridgeTokenText] = useState('');
  const [lastOutcome, setLastOutcome] = useState<DebugActionResult | null>(null);
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);

  const bounds: PillViewportBounds = useMemo(
    () => ({
      width: Math.max(320, screenWidth),
      height: Math.max(480, screenHeight),
      topInset: insets.top,
      bottomInset: insets.bottom,
      pillWidth: PILL_WIDTH,
      pillHeight: PILL_HEIGHT,
      edgeMargin: 10,
    }),
    [insets.bottom, insets.top, screenHeight, screenWidth]
  );

  const boundsRef = useRef(bounds);
  boundsRef.current = bounds;
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  const initialPoint = useMemo(
    () => resolvePillPointFromRatio(prefs.edge, prefs.yRatio, bounds, pathname),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const pan = useRef(new Animated.ValueXY({ x: initialPoint.x, y: initialPoint.y })).current;
  const posRef = useRef({ x: initialPoint.x, y: initialPoint.y });
  const dragStartRef = useRef({ x: initialPoint.x, y: initialPoint.y });
  const isDraggingRef = useRef(false);

  const openDrawer = useCallback(() => {
    setEntries(getMemoryLogEntries());
    setSnapshots(appDebugRegistry.collectSnapshots());
    setActionsList(appDebugRegistry.listActions());
    setDrawerOpen(true);
  }, []);

  const openDrawerRef = useRef(openDrawer);
  openDrawerRef.current = openDrawer;

  useEffect(() => {
    if (isDraggingRef.current) return;
    const nextPt = resolvePillPointFromRatio(prefs.edge, prefs.yRatio, bounds, pathname);
    posRef.current = { x: nextPt.x, y: nextPt.y };
    Animated.spring(pan, {
      toValue: { x: nextPt.x, y: nextPt.y },
      useNativeDriver: false,
      bounciness: 4,
      speed: 18,
    }).start();
  }, [bounds, insets.bottom, insets.top, pan, pathname, prefs.edge, prefs.yRatio, screenHeight, screenWidth]);

  useEffect(() => {
    const syncLogs = () => {
      const nextStats = getLogStats();
      setLogStats((prev) => {
        if (!drawerOpen) {
          // 抽屉收起时浮球只展示告警/错误角标，普通 INFO 日志不触发重渲染
          if (prev.errorCount === nextStats.errorCount && prev.warnCount === nextStats.warnCount) {
            return prev;
          }
        } else if (
          prev.total === nextStats.total &&
          prev.errorCount === nextStats.errorCount &&
          prev.warnCount === nextStats.warnCount
        ) {
          return prev;
        }
        return nextStats;
      });
      if (drawerOpen) {
        setEntries(getMemoryLogEntries());
      }
    };
    const unsubLogs = subscribeAppLogs(syncLogs);
    const unsubFault = subscribeSynologyFault(() => setActiveFault(getSynologyFaultState()));
    const unsubBridge = subscribeLiveDebugBridge(() => setBridgeState(getLiveDebugBridgeState()));
    const unsubRegistry = appDebugRegistry.subscribe(() => {
      setActionsList(appDebugRegistry.listActions());
      if (drawerOpen) {
        setSnapshots(appDebugRegistry.collectSnapshots());
      }
    });
    const unsubOpen = subscribeOpenFloatingDebugDrawer(() => {
      if (!hiddenByModalHost) {
        openDrawerRef.current();
      }
    });

    return () => {
      unsubLogs();
      unsubFault();
      unsubBridge();
      unsubRegistry();
      unsubOpen();
    };
  }, [drawerOpen, hiddenByModalHost]);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          isDraggingRef.current = true;
          dragStartRef.current = { ...posRef.current };
        },
        onPanResponderMove: (_evt, gesture) => {
          const clamped = clampPillPosition(
            dragStartRef.current.x + gesture.dx,
            dragStartRef.current.y + gesture.dy,
            boundsRef.current
          );
          posRef.current = clamped;
          pan.setValue(clamped);
        },
        onPanResponderRelease: (_evt, gesture) => {
          isDraggingRef.current = false;
          const dist = Math.hypot(gesture.dx, gesture.dy);
          if (dist < 6) {
            openDrawerRef.current();
            return;
          }
          const snapped = snapPillToHorizontalEdge(
            dragStartRef.current.x + gesture.dx,
            dragStartRef.current.y + gesture.dy,
            boundsRef.current,
            pathnameRef.current
          );
          posRef.current = { x: snapped.x, y: snapped.y };
          Animated.spring(pan, {
            toValue: { x: snapped.x, y: snapped.y },
            useNativeDriver: false,
            bounciness: 5,
            speed: 18,
          }).start();
          void updateFloatingDebugPreferences({
            edge: snapped.edge,
            yRatio: snapped.yRatio,
          });
        },
        onPanResponderTerminate: () => {
          isDraggingRef.current = false;
        },
      }),
    [pan]
  );

  const flashFeedback = useCallback((text: string) => {
    setStatusFeedback(text);
    setTimeout(() => setStatusFeedback(null), 2_200);
  }, []);

  const filteredEntries = useMemo(() => {
    return entries
      .filter((item) => {
        if (channelFilter !== 'all' && item.channel !== channelFilter) return false;
        if (errorsOnly && item.level === 'info') return false;
        return true;
      })
      .slice(-100)
      .reverse();
  }, [channelFilter, entries, errorsOnly]);

  const handleRunAction = useCallback(
    async (name: string) => {
      let args: Record<string, unknown> | undefined;
      if (name === 'nav.goto') {
        args = { path: actionParamText.trim() || '/' };
      } else if (name === 'logs.mark') {
        args = { label: markLabelText.trim() || 'panel-mark' };
      } else if (name === 'bridge.connect') {
        args = {
          serverUrl: bridgeUrlText.trim(),
          ...(bridgeTokenText.trim() ? { token: bridgeTokenText.trim() } : {}),
        };
      }
      const res = await appDebugRegistry.executeAction(name, args);
      setLastOutcome(res);
      setSnapshots(appDebugRegistry.collectSnapshots());
      setEntries(getMemoryLogEntries());
      if (res.ok) {
        flashFeedback(`已执行 ${name}（${res.elapsedMs}ms）`);
      } else {
        flashFeedback(`失败：${res.error}`);
      }
    },
    [actionParamText, bridgeTokenText, bridgeUrlText, flashFeedback, markLabelText]
  );

  const l1DirectoryUri = useMemo(() => {
    if (Platform.OS === 'web') return 'Web (memory only)';
    try {
      return getAppLogsDirectory().uri;
    } catch {
      return 'app-logs/';
    }
  }, []);

  if (!prefs.enabled || hiddenByModalHost) {
    return null;
  }

  const bridgeDotColor =
    bridgeState.status === 'connected'
      ? '#22C55E'
      : bridgeState.status === 'connecting' || bridgeState.status === 'error'
        ? '#F59E0B'
        : '#64748B';

  const alertCount = logStats.errorCount > 0 ? logStats.errorCount : logStats.warnCount;
  const alertColor = logStats.errorCount > 0 ? AppTheme.danger : '#F59E0B';

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      {!drawerOpen && (
        <Animated.View
          {...panResponder.panHandlers}
          style={[
            styles.pillContainer,
            {
              width: PILL_WIDTH,
              height: PILL_HEIGHT,
              transform: pan.getTranslateTransform(),
            },
          ]}
        >
          <Ionicons name="bug-outline" size={14} color={AppTheme.accent} />
          <View style={[styles.bridgeDot, { backgroundColor: bridgeDotColor }]} />
          {activeFault ? (
            <Ionicons name="flash" size={12} color="#F59E0B" />
          ) : null}
          {alertCount > 0 ? (
            <View style={[styles.badge, { backgroundColor: alertColor }]}>
              <Text style={styles.badgeText}>{alertCount > 99 ? '99+' : String(alertCount)}</Text>
            </View>
          ) : (
            <Text style={styles.pillText}>DBG</Text>
          )}
        </Animated.View>
      )}

      <Modal
        visible={drawerOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setDrawerOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setDrawerOpen(false)} />
          <View style={[styles.sheet, { paddingBottom: Math.max(16, insets.bottom + 8) }]}>
            <View style={styles.sheetHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.sheetTitle}>
                  全局调试台 · {provenance?.variant === 'release' ? 'Release' : 'Debug'}
                </Text>
                <Text style={styles.sheetSubtitle} numberOfLines={1}>
                  {pathname} · {provenance?.commitShort ?? 'local'} · 日志 {logStats.total}（err {logStats.errorCount}）
                </Text>
              </View>
              <Pressable
                onPress={() => {
                  setDrawerOpen(false);
                  router.push('/settings' as Href);
                }}
                style={({ pressed }) => [styles.headerSettingsBtn, pressed && styles.pressed]}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="打开全局设置"
              >
                <Ionicons name="settings-outline" size={14} color={AppTheme.accent} />
                <Text style={styles.headerSettingsText}>全局设置</Text>
              </Pressable>
              <Pressable
                onPress={() => setDrawerOpen(false)}
                style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="关闭调试抽屉"
              >
                <Ionicons name="close" size={18} color={AppTheme.textPrimary} />
              </Pressable>
            </View>

            {statusFeedback ? (
              <View style={styles.feedbackBar}>
                <Text style={styles.feedbackText}>{statusFeedback}</Text>
              </View>
            ) : null}

            <View style={styles.tabRow}>
              {(
                [
                  { key: 'logs', label: '日志' },
                  { key: 'state', label: '状态' },
                  { key: 'actions', label: '动作' },
                  { key: 'bridge', label: '桥接' },
                ] as { key: DrawerTabKey; label: string }[]
              ).map((tab) => {
                const active = activeTab === tab.key;
                return (
                  <Pressable
                    key={tab.key}
                    onPress={() => {
                      setActiveTab(tab.key);
                      if (tab.key === 'state') {
                        setSnapshots(appDebugRegistry.collectSnapshots());
                      } else if (tab.key === 'logs') {
                        setEntries(getMemoryLogEntries());
                      }
                    }}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: active }}
                    style={({ pressed }) => [
                      styles.tabItem,
                      active && styles.tabItemActive,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={[styles.tabText, active && styles.tabTextActive]}>
                      {tab.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {activeTab === 'logs' && (
              <View style={styles.tabBody}>
                <View style={styles.toolbarRow}>
                  <Pressable
                    onPress={() => void handleRunAction('logs.mark')}
                    hitSlop={4}
                    accessibilityRole="button"
                    style={({ pressed }) => [styles.toolPrimaryBtn, pressed && styles.pressed]}
                  >
                    <Ionicons name="flag-outline" size={13} color={AppTheme.background} />
                    <Text style={styles.toolPrimaryText}>打点</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      void copyDiagnosticReportToClipboard().then((ok) =>
                        flashFeedback(ok ? '已复制诊断报告' : '复制失败')
                      );
                    }}
                    hitSlop={4}
                    accessibilityRole="button"
                    style={({ pressed }) => [styles.toolGhostBtn, pressed && styles.pressed]}
                  >
                    <Text style={styles.toolGhostText}>复制诊断</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      void exportDiagnosticLogFile().then((ok) =>
                        flashFeedback(ok ? '已调起系统导出' : '导出失败')
                      );
                    }}
                    hitSlop={4}
                    accessibilityRole="button"
                    style={({ pressed }) => [styles.toolGhostBtn, pressed && styles.pressed]}
                  >
                    <Text style={styles.toolGhostText}>导出日志</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void handleRunAction('logs.clear')}
                    hitSlop={4}
                    accessibilityRole="button"
                    style={({ pressed }) => [styles.toolDangerBtn, pressed && styles.pressed]}
                  >
                    <Text style={styles.toolDangerText}>清空</Text>
                  </Pressable>
                </View>

                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  style={{ maxHeight: 34 }}
                  contentContainerStyle={styles.chipRow}
                >
                  {CHANNEL_FILTERS.map((f) => {
                    const active = channelFilter === f.key;
                    return (
                      <Pressable
                        key={f.key}
                        onPress={() => setChannelFilter(f.key)}
                        hitSlop={4}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        style={({ pressed }) => [
                          styles.chip,
                          active && styles.chipActive,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Text style={[styles.chipText, active && styles.chipTextActive]}>
                          {f.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                  <Pressable
                    onPress={() => setErrorsOnly((v) => !v)}
                    hitSlop={4}
                    accessibilityRole="button"
                    accessibilityState={{ selected: errorsOnly }}
                    style={({ pressed }) => [
                      styles.chip,
                      errorsOnly && styles.chipDangerActive,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={[styles.chipText, errorsOnly && styles.chipTextActive]}>
                      仅 warn/err
                    </Text>
                  </Pressable>
                </ScrollView>

                <ScrollView style={styles.scrollArea} contentContainerStyle={{ gap: 6, paddingBottom: 12 }}>
                  {filteredEntries.length === 0 ? (
                    <Text style={styles.emptyText}>暂无匹配日志记录</Text>
                  ) : (
                    filteredEntries.map((item) => {
                      const levelColor =
                        item.level === 'error'
                          ? AppTheme.danger
                          : item.level === 'warn'
                            ? '#F59E0B'
                            : AppTheme.accent;
                      return (
                        <View key={`${item.seq}-${item.ts}`} style={styles.logItem}>
                          <View style={styles.logItemTop}>
                            <Text style={[styles.logLevelTag, { color: levelColor }]}>
                              #{item.seq} [{item.channel}/{item.level}]
                            </Text>
                            <Text style={styles.logTimeText}>
                              {formatShortTime(item.ts)}
                              {item.durationMs !== undefined ? ` · ${item.durationMs}ms` : ''}
                            </Text>
                          </View>
                          <Text style={styles.logEventText}>{item.event}</Text>
                          <Text style={styles.logMessageText}>{item.message}</Text>
                          {item.meta ? (
                            <Text style={styles.logMetaText} numberOfLines={3}>
                              {JSON.stringify(item.meta)}
                            </Text>
                          ) : null}
                        </View>
                      );
                    })
                  )}
                </ScrollView>
              </View>
            )}

            {activeTab === 'state' && (
              <View style={styles.tabBody}>
                <View style={styles.toolbarRow}>
                  <Pressable
                    onPress={() => void handleRunAction('diag.snapshot')}
                    hitSlop={4}
                    accessibilityRole="button"
                    style={({ pressed }) => [styles.toolPrimaryBtn, pressed && styles.pressed]}
                  >
                    <Ionicons name="refresh" size={13} color={AppTheme.background} />
                    <Text style={styles.toolPrimaryText}>刷新并落盘快照</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      const json = JSON.stringify(snapshots, null, 2);
                      void Clipboard.setStringAsync(json).then(() =>
                        flashFeedback('已复制 State JSON')
                      );
                    }}
                    hitSlop={4}
                    accessibilityRole="button"
                    style={({ pressed }) => [styles.toolGhostBtn, pressed && styles.pressed]}
                  >
                    <Text style={styles.toolGhostText}>复制 JSON</Text>
                  </Pressable>
                </View>

                <ScrollView style={styles.scrollArea} contentContainerStyle={{ gap: 8, paddingBottom: 12 }}>
                  {Object.entries(snapshots).map(([key, value]) => (
                    <View key={key} style={styles.snapshotCard}>
                      <Text style={styles.snapshotTitle}>{key}</Text>
                      <Text style={styles.snapshotJson}>{JSON.stringify(value, null, 2)}</Text>
                    </View>
                  ))}
                </ScrollView>
              </View>
            )}

            {activeTab === 'actions' && (
              <View style={styles.tabBody}>
                <View style={styles.paramBox}>
                  <View style={styles.paramInputRow}>
                    <TextInput
                      value={actionParamText}
                      onChangeText={setActionParamText}
                      placeholder="nav.goto 路由，如 /tools/photo-cull"
                      placeholderTextColor={AppTheme.textSecondary}
                      style={styles.input}
                      autoCapitalize="none"
                      autoCorrect={false}
                    />
                    <TextInput
                      value={markLabelText}
                      onChangeText={setMarkLabelText}
                      placeholder="Mark 标签（可选）"
                      placeholderTextColor={AppTheme.textSecondary}
                      style={styles.input}
                      autoCapitalize="none"
                      autoCorrect={false}
                    />
                  </View>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.chipRow}
                  >
                    {QUICK_ROUTES.map((route) => (
                      <Pressable
                        key={route}
                        onPress={() => setActionParamText(route)}
                        hitSlop={4}
                        accessibilityRole="button"
                        accessibilityState={{ selected: actionParamText === route }}
                        style={({ pressed }) => [
                          styles.chip,
                          actionParamText === route && styles.chipActive,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Text
                          style={[
                            styles.chipText,
                            actionParamText === route && styles.chipTextActive,
                          ]}
                        >
                          {route}
                        </Text>
                      </Pressable>
                    ))}
                  </ScrollView>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.chipRow}
                  >
                    <Pressable
                      onPress={() => void updatePerfMonitorPreferences({ liveFpsEnabled: !perfPrefs.liveFpsEnabled })}
                      hitSlop={4}
                      accessibilityRole="button"
                      accessibilityState={{ selected: perfPrefs.liveFpsEnabled }}
                      style={({ pressed }) => [
                        styles.chip,
                        perfPrefs.liveFpsEnabled && styles.chipActive,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={[styles.chipText, perfPrefs.liveFpsEnabled && styles.chipTextActive]}>
                        FPS {perfPrefs.liveFpsEnabled ? '开' : '关'}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void updatePerfMonitorPreferences({ liveSensorsEnabled: !perfPrefs.liveSensorsEnabled })}
                      hitSlop={4}
                      accessibilityRole="button"
                      accessibilityState={{ selected: perfPrefs.liveSensorsEnabled }}
                      style={({ pressed }) => [
                        styles.chip,
                        perfPrefs.liveSensorsEnabled && styles.chipActive,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={[styles.chipText, perfPrefs.liveSensorsEnabled && styles.chipTextActive]}>
                        传感器 {perfPrefs.liveSensorsEnabled ? '开' : '关'}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void updatePerfMonitorPreferences({ telemetryPollingEnabled: !perfPrefs.telemetryPollingEnabled })}
                      hitSlop={4}
                      accessibilityRole="button"
                      accessibilityState={{ selected: perfPrefs.telemetryPollingEnabled }}
                      style={({ pressed }) => [
                        styles.chip,
                        perfPrefs.telemetryPollingEnabled && styles.chipActive,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={[styles.chipText, perfPrefs.telemetryPollingEnabled && styles.chipTextActive]}>
                        定时轮询 {perfPrefs.telemetryPollingEnabled ? '开' : '关'}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void setAllPerfMonitorsEnabled(enabledPerfCount === 0)}
                      hitSlop={4}
                      accessibilityRole="button"
                      accessibilityState={{ selected: enabledPerfCount > 0 }}
                      style={({ pressed }) => [
                        styles.chip,
                        enabledPerfCount > 0 && styles.chipDangerActive,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={[styles.chipText, enabledPerfCount > 0 && styles.chipTextActive]}>
                        {enabledPerfCount > 0 ? `全关 (${enabledPerfCount}/3)` : '全开监控'}
                      </Text>
                    </Pressable>
                  </ScrollView>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.chipRow}
                  >
                    <Pressable
                      onPress={() => void updatePerfHudPreferences({ enabled: !hudPrefs.enabled })}
                      hitSlop={4}
                      accessibilityRole="button"
                      accessibilityState={{ selected: hudPrefs.enabled }}
                      style={({ pressed }) => [
                        styles.chip,
                        hudPrefs.enabled && styles.chipActive,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={[styles.chipText, hudPrefs.enabled && styles.chipTextActive]}>
                        性能HUD {hudPrefs.enabled ? '开' : '关'}
                      </Text>
                    </Pressable>
                    {hudPrefs.enabled ? (
                      <Pressable
                        onPress={() => void updatePerfHudPreferences({ passThrough: !hudPrefs.passThrough })}
                        hitSlop={4}
                        accessibilityRole="button"
                        accessibilityState={{ selected: hudPrefs.passThrough }}
                        style={({ pressed }) => [
                          styles.chip,
                          hudPrefs.passThrough && styles.chipActive,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Text style={[styles.chipText, hudPrefs.passThrough && styles.chipTextActive]}>
                          穿透 {hudPrefs.passThrough ? '开' : '关'}
                        </Text>
                      </Pressable>
                    ) : null}
                    {PERF_HUD_PRESETS.map((preset) => {
                      const active = hudPrefs.enabled && activeHudPreset === preset.id;
                      return (
                        <Pressable
                          key={preset.id}
                          onPress={() => void applyPerfHudPresetSelection(preset.id, { autoEnable: true })}
                          hitSlop={4}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          style={({ pressed }) => [
                            styles.chip,
                            active && styles.chipActive,
                            pressed && styles.pressed,
                          ]}
                        >
                          <Text style={[styles.chipText, active && styles.chipTextActive]}>
                            {preset.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                </View>

                {lastOutcome ? (
                  <View style={styles.outcomeCard}>
                    <Text style={styles.outcomeTitle}>
                      {lastOutcome.ok ? '✅' : '❌'} {lastOutcome.action} ({lastOutcome.elapsedMs}ms)
                    </Text>
                    <Text style={styles.outcomeBody} numberOfLines={4}>
                      {lastOutcome.ok
                        ? JSON.stringify(lastOutcome.result)
                        : lastOutcome.error}
                    </Text>
                  </View>
                ) : null}

                <ScrollView style={styles.scrollArea} contentContainerStyle={{ gap: 6, paddingBottom: 12 }}>
                  {actionsList.map((act) => (
                    <Pressable
                      key={act.name}
                      onPress={() => void handleRunAction(act.name)}
                      accessibilityRole="button"
                      style={({ pressed }) => [
                        styles.actionRow,
                        pressed && { opacity: 0.78 },
                      ]}
                    >
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={styles.actionTitle}>
                          {act.label} <Text style={styles.actionCode}>({act.name})</Text>
                        </Text>
                        {act.description ? (
                          <Text style={styles.actionDesc}>{act.description}</Text>
                        ) : null}
                      </View>
                      <View
                        style={[
                          styles.actionGroupBadge,
                          act.dangerous && { borderColor: AppTheme.danger },
                        ]}
                      >
                        <Text
                          style={[
                            styles.actionGroupText,
                            act.dangerous && { color: AppTheme.danger },
                          ]}
                        >
                          {act.group}
                        </Text>
                      </View>
                    </Pressable>
                  ))}
                </ScrollView>
              </View>
            )}

            {activeTab === 'bridge' && (
              <ScrollView style={styles.tabBody} contentContainerStyle={{ gap: 10, paddingBottom: 14 }}>
                <View style={styles.snapshotCard}>
                  <Text style={styles.snapshotTitle}>L1 物理直连沙盒通道（无需配置，Release 可用）</Text>
                  <Text style={styles.actionDesc}>
                    电脑运行 `aptool diag pull` / `aptool diag snapshot` / `aptool diag mark` 自动拉取并投递信箱。
                  </Text>
                  <Text style={styles.snapshotJson}>{l1DirectoryUri}</Text>
                  <Pressable
                    onPress={() => {
                      void persistLatestDebugSnapshot().then(() =>
                        flashFeedback('已写入 state-snapshot.json')
                      );
                    }}
                    hitSlop={4}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.toolPrimaryBtn,
                      { alignSelf: 'flex-start', marginTop: 4 },
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={styles.toolPrimaryText}>立即落盘 state-snapshot.json</Text>
                  </Pressable>
                </View>

                <View style={styles.snapshotCard}>
                  <Text style={styles.snapshotTitle}>
                    L2 Live Bridge（状态：{bridgeState.status}）
                  </Text>
                  <Text style={styles.actionDesc}>
                    电脑运行 `aptool diag tail --live` 后会自动唤醒连接；也可在此手动填写 URL。
                  </Text>
                  <TextInput
                    value={bridgeUrlText}
                    onChangeText={setBridgeUrlText}
                    placeholder="http://192.168.x.x:9876"
                    placeholderTextColor={AppTheme.textSecondary}
                    style={styles.input}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                  <TextInput
                    value={bridgeTokenText}
                    onChangeText={setBridgeTokenText}
                    placeholder="Token（可选）"
                    placeholderTextColor={AppTheme.textSecondary}
                    style={styles.input}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                  <View style={styles.toolbarRow}>
                    <Pressable
                      onPress={() => void handleRunAction('bridge.connect')}
                      hitSlop={4}
                      accessibilityRole="button"
                      style={({ pressed }) => [styles.toolPrimaryBtn, pressed && styles.pressed]}
                    >
                      <Text style={styles.toolPrimaryText}>连接 Live Server</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void handleRunAction('bridge.disconnect')}
                      hitSlop={4}
                      accessibilityRole="button"
                      style={({ pressed }) => [styles.toolDangerBtn, pressed && styles.pressed]}
                    >
                      <Text style={styles.toolDangerText}>断开</Text>
                    </Pressable>
                  </View>
                  <Text style={styles.snapshotJson}>
                    {JSON.stringify(
                      {
                        serverUrl: bridgeState.serverUrl,
                        sentEventsCount: bridgeState.sentEventsCount,
                        executedCommandsCount: bridgeState.executedCommandsCount,
                        lastError: bridgeState.lastError,
                      },
                      null,
                      2
                    )}
                  </Text>
                </View>
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
  },
  pillContainer: {
    position: 'absolute',
    left: 0,
    top: 0,
    borderRadius: 18,
    backgroundColor: 'rgba(15, 23, 42, 0.90)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.34)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 8,
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 10,
  },
  bridgeDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  pillText: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  badge: {
    minWidth: 18,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '700',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(2, 6, 23, 0.62)',
    justifyContent: 'flex-end',
  },
  sheet: {
    height: '72%',
    width: '100%',
    maxWidth: 680,
    alignSelf: 'center',
    backgroundColor: AppTheme.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    borderColor: AppTheme.border,
    paddingHorizontal: 14,
    paddingTop: 12,
    gap: 10,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  sheetTitle: {
    color: AppTheme.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  sheetSubtitle: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    marginTop: 2,
  },
  headerSettingsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    height: 30,
    borderRadius: 15,
    backgroundColor: 'rgba(77, 163, 255, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(77, 163, 255, 0.3)',
  },
  headerSettingsText: {
    color: AppTheme.accent,
    fontSize: 11,
    fontWeight: '700',
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: AppTheme.surfaceElevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  feedbackBar: {
    backgroundColor: 'rgba(56, 189, 248, 0.14)',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  feedbackText: {
    color: AppTheme.accent,
    fontSize: 12,
    fontWeight: '600',
  },
  tabRow: {
    flexDirection: 'row',
    gap: 6,
    backgroundColor: AppTheme.background,
    borderRadius: 10,
    padding: 4,
  },
  tabItem: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 7,
    alignItems: 'center',
  },
  tabItemActive: {
    backgroundColor: AppTheme.surfaceElevated,
  },
  tabText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  tabTextActive: {
    color: AppTheme.textPrimary,
  },
  tabBody: {
    flex: 1,
    gap: 8,
  },
  toolbarRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  toolPrimaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: AppTheme.accent,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  toolPrimaryText: {
    color: AppTheme.background,
    fontSize: 12,
    fontWeight: '700',
  },
  toolGhostBtn: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: AppTheme.border,
    paddingHorizontal: 10,
    paddingVertical: 6,
    backgroundColor: AppTheme.surfaceElevated,
  },
  toolGhostText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  toolDangerBtn: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.45)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    backgroundColor: 'rgba(239, 68, 68, 0.12)',
  },
  toolDangerText: {
    color: AppTheme.danger,
    fontSize: 12,
    fontWeight: '600',
  },
  chipRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  chip: {
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 5,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  chipActive: {
    borderColor: AppTheme.accent,
    backgroundColor: 'rgba(56, 189, 248, 0.16)',
  },
  chipDangerActive: {
    borderColor: AppTheme.danger,
    backgroundColor: 'rgba(239, 68, 68, 0.16)',
  },
  chipText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  chipTextActive: {
    color: AppTheme.textPrimary,
  },
  scrollArea: {
    flex: 1,
  },
  emptyText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    textAlign: 'center',
    marginTop: 24,
  },
  logItem: {
    backgroundColor: AppTheme.surfaceElevated,
    borderRadius: 10,
    padding: 9,
    borderWidth: 1,
    borderColor: AppTheme.border,
    gap: 2,
  },
  logItemTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8,
  },
  logLevelTag: {
    fontSize: 11,
    fontWeight: '700',
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace' }),
  },
  logTimeText: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace' }),
  },
  logEventText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  logMessageText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  logMetaText: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace' }),
  },
  snapshotCard: {
    backgroundColor: AppTheme.surfaceElevated,
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    gap: 6,
  },
  snapshotTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  snapshotJson: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace' }),
  },
  paramBox: {
    gap: 6,
  },
  paramInputRow: {
    flexDirection: 'row',
    gap: 6,
  },
  input: {
    flex: 1,
    minHeight: 34,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
    color: AppTheme.textPrimary,
    paddingHorizontal: 9,
    paddingVertical: 5,
    fontSize: 12,
  },
  outcomeCard: {
    backgroundColor: 'rgba(15, 23, 42, 0.8)',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 8,
    gap: 3,
  },
  outcomeTitle: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  outcomeBody: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace' }),
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: AppTheme.surfaceElevated,
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  actionTitle: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  actionCode: {
    color: AppTheme.accent,
    fontWeight: '500',
    fontSize: 11,
  },
  actionDesc: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  actionGroupBadge: {
    borderRadius: DesignTokens.radius.xs,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.readOnly.hairlineBorder,
    backgroundColor: DesignTokens.readOnly.badgeNeutralBg,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  actionGroupText: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '600',
  },
});
