import { Ionicons } from '@expo/vector-icons';
import { type Href, Stack, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { HeroBlock } from '@/components/HeroBlock';
import { ResponsiveContainer } from '@/components/ResponsiveContainer';
import { ScreenHeader, safeNavigateBack } from '@/components/ScreenHeader';
import { SectionHeader } from '@/components/SectionHeader';
import { StatusRow } from '@/components/StatusRow';
import { ActionButton, NoticeBanner } from '@/components/ui';
import { AppLayout, AppTheme, DesignTokens, computeMinTouchHitSlop } from '@/constants/theme';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import {
  appendSpeedHistory,
  computeSparklineSeries,
  formatSpeedByUnit,
  formatTrafficTotal,
  getLinkTypeLabel,
  type LatencyGrade,
  type LatencyProbeResult,
  type OverlayDisplayStyle,
  type OverlayLinkType,
  type SpeedHistoryPoint,
} from '@/lib/net-speed/speedMetrics';
import {
  DEFAULT_OVERLAY_PREFS,
  DEFAULT_PROBE_TARGETS,
  ensureAndroidNotificationPermission,
  getHeroDescription,
  getPermissionGuide,
  getPlatformHint,
  loadOverlayPrefs,
  mapOverlayError,
  openAppSettings,
  probeEndpointLatency,
  saveOverlayPrefs,
  subscribeOverlayPrefs,
  type ProbeTarget,
} from '@/lib/netSpeedOverlay';
import { buildNasBaseUrl, loadNasConfig } from '@/lib/synology/nasKeychain';
import NetSpeedOverlay, {
  type NetSpeedSample,
  type OverlayConfig,
  type OverlayIntervalMs,
} from 'net-speed-overlay';

type OverlayState = {
  supported: boolean;
  hasPermission: boolean;
  running: boolean;
};

const START_POLL_MS = 150;
const START_TIMEOUT_MS = 3000;

const STYLE_OPTIONS: Array<{ id: OverlayDisplayStyle; label: string; desc: string }> = [
  { id: 'sparkline', label: '波形灵动窗', desc: '含链路 + 累计 + 波形' },
  { id: 'compact', label: '紧凑双项', desc: '清晰上下行胶囊' },
  { id: 'minimal', label: '极简微标', desc: '单行下行速率' },
];

const INTERVAL_OPTIONS: OverlayIntervalMs[] = [500, 1000, 2000];
const RESET_HIT_SLOP = computeMinTouchHitSlop(26);
const SEGMENT_HIT_SLOP = computeMinTouchHitSlop(30);
const PROBE_HIT_SLOP = computeMinTouchHitSlop(34);

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForOverlayStart(): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await NetSpeedOverlay.isRunning()) {
      return;
    }
    await delay(START_POLL_MS);
  }
  throw new Error('E_START_TIMEOUT: 悬浮窗启动超时');
}

function getGradeColor(grade: LatencyGrade): string {
  switch (grade) {
    case 'excellent':
      return AppTheme.success;
    case 'good':
      return AppTheme.accent;
    case 'fair':
      return AppTheme.accentWarm;
    default:
      return AppTheme.danger;
  }
}

export default function NetSpeedToolScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<OverlayState>({
    supported: false,
    hasPermission: false,
    running: false,
  });
  const [config, setConfig] = useState<OverlayConfig>(DEFAULT_OVERLAY_PREFS);
  const [sample, setSample] = useState<NetSpeedSample>({
    downloadBps: 0,
    uploadBps: 0,
    linkType: 'unknown',
    interfaceName: '',
    sessionRxBytes: 0,
    sessionTxBytes: 0,
    peakDownloadBps: 0,
    peakUploadBps: 0,
  });
  const [history, setHistory] = useState<SpeedHistoryPoint[]>([]);
  const [probing, setProbing] = useState(false);
  const [probeResults, setProbeResults] = useState<LatencyProbeResult[]>([]);
  const [nasProbeTarget, setNasProbeTarget] = useState<ProbeTarget | null>(null);
  const [isFocused, setIsFocused] = useState(true);
  const [isAppActive, setIsAppActive] = useState(() => AppState.currentState === 'active');

  const refreshStatusAndConfig = useCallback(async () => {
    const supported = NetSpeedOverlay.isSupported();
    const [hasPermission, running, nativeCfg, prefs] = await Promise.all([
      NetSpeedOverlay.hasPermission(),
      NetSpeedOverlay.isRunning(),
      NetSpeedOverlay.getConfig().catch(() => null),
      loadOverlayPrefs(),
    ]);

    setState({ supported, hasPermission, running });
    const mergedCfg = nativeCfg ? { ...prefs, ...nativeCfg } : prefs;
    setConfig(mergedCfg);
    if (supported && nativeCfg) {
      await NetSpeedOverlay.updateConfig(mergedCfg).catch(() => {});
    }
  }, []);

  const pollSample = useCallback(async () => {
    if (!NetSpeedOverlay.isSupported()) return;
    try {
      const next = await NetSpeedOverlay.sampleNow();
      setSample(next);
      setHistory((prev) =>
        appendSpeedHistory(
          prev,
          {
            timestamp: Date.now(),
            downloadBps: next.downloadBps,
            uploadBps: next.uploadBps,
          },
          60,
        ),
      );
      const running = await NetSpeedOverlay.isRunning();
      setState((prev) => (prev.running === running ? prev : { ...prev, running }));
    } catch {
      // 忽略单次采样失败
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    loadNasConfig()
      .then((nasCfg) => {
        if (!mounted) return;
        if (
          nasCfg &&
          nasCfg.host.trim() &&
          nasCfg.host.trim().toLowerCase() !== 'nas.local'
        ) {
          setNasProbeTarget({
            id: 'nas',
            label: '已配置 NAS 节点',
            url: `${buildNasBaseUrl(nasCfg)}/webapi/query.cgi?api=SYNO.API.Info&version=1&method=query`,
          });
        } else {
          setNasProbeTarget(null);
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    refreshStatusAndConfig()
      .then(() => (mounted ? pollSample() : undefined))
      .catch((e) => {
        if (mounted) setError(mapOverlayError(e));
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [refreshStatusAndConfig, pollSample]);

  useFocusEffect(
    useCallback(() => {
      setIsFocused(true);
      return () => setIsFocused(false);
    }, []),
  );

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextAppState) => {
      const active = nextAppState === 'active';
      setIsAppActive(active);
      if (active) {
        refreshStatusAndConfig().catch((e) => setError(mapOverlayError(e)));
        pollSample().catch(() => {});
      }
    });
    return () => sub.remove();
  }, [refreshStatusAndConfig, pollSample]);

  useEffect(() => {
    const unsub = subscribeOverlayPrefs((nextPrefs) => {
      setConfig((prev) =>
        prev.style === nextPrefs.style &&
        prev.intervalMs === nextPrefs.intervalMs &&
        prev.unitMode === nextPrefs.unitMode &&
        prev.idleFade === nextPrefs.idleFade &&
        prev.edgeSnap === nextPrefs.edgeSnap &&
        prev.mixAudio === nextPrefs.mixAudio
          ? prev
          : nextPrefs,
      );
    });
    return unsub;
  }, []);

  useEffect(() => {
    if (!state.supported || !isFocused || !isAppActive) return;
    const timer = setInterval(() => {
      pollSample().catch(() => {});
    }, config.intervalMs);
    return () => clearInterval(timer);
  }, [state.supported, config.intervalMs, isFocused, isAppActive, pollSample]);

  const handlePatchConfig = async (patch: Partial<OverlayConfig>) => {
    const optimistic = { ...config, ...patch };
    setConfig(optimistic);
    await saveOverlayPrefs(optimistic);
    try {
      const updated = await NetSpeedOverlay.updateConfig(patch);
      setConfig(updated);
      await saveOverlayPrefs(updated);
    } catch (e) {
      setError(mapOverlayError(e));
    }
  };

  const handleResetStats = async () => {
    try {
      await NetSpeedOverlay.resetSessionStats();
      setHistory([]);
      setSample((prev) => ({
        ...prev,
        sessionRxBytes: 0,
        sessionTxBytes: 0,
        peakDownloadBps: 0,
        peakUploadBps: 0,
      }));
    } catch (e) {
      setError(mapOverlayError(e));
    }
  };

  const handleRequestPermission = async () => {
    setBusy(true);
    setError(null);
    try {
      const granted = await NetSpeedOverlay.requestPermission();
      await refreshStatusAndConfig();
      if (!granted && Platform.OS === 'android') {
        setError('请在系统设置中开启权限，返回 App 后会自动刷新状态。');
      }
    } catch (e) {
      setError(mapOverlayError(e));
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = async () => {
    setBusy(true);
    setError(null);
    try {
      if (state.running) {
        await NetSpeedOverlay.stop();
      } else {
        if (Platform.OS === 'android') {
          await ensureAndroidNotificationPermission();
        }
        await NetSpeedOverlay.start();
        if (Platform.OS === 'android') {
          await waitForOverlayStart();
        }
      }
      await refreshStatusAndConfig();
    } catch (e) {
      setError(mapOverlayError(e));
    } finally {
      setBusy(false);
    }
  };

  const handleProbeLatency = async () => {
    setProbing(true);
    try {
      const targets: ProbeTarget[] = [...DEFAULT_PROBE_TARGETS];
      const nasCfg = await loadNasConfig().catch(() => null);
      if (
        nasCfg &&
        nasCfg.host.trim() &&
        nasCfg.host.trim().toLowerCase() !== 'nas.local'
      ) {
        targets.unshift({
          id: 'nas',
          label: '已配置 NAS 节点',
          url: `${buildNasBaseUrl(nasCfg)}/webapi/query.cgi?api=SYNO.API.Info&version=1&method=query`,
        });
      }
      const results = await Promise.all(
        targets.map((target) => probeEndpointLatency(target, 2)),
      );
      setProbeResults(results);
    } finally {
      setProbing(false);
    }
  };

  const previewTargets = useMemo<ProbeTarget[]>(
    () =>
      nasProbeTarget
        ? [nasProbeTarget, ...DEFAULT_PROBE_TARGETS]
        : DEFAULT_PROBE_TARGETS,
    [nasProbeTarget],
  );
  const series = useMemo(() => computeSparklineSeries(history), [history]);
  const dlDisplay = formatSpeedByUnit(sample.downloadBps, config.unitMode);
  const ulDisplay = formatSpeedByUnit(sample.uploadBps, config.unitMode);
  const linkLabel = getLinkTypeLabel((sample.linkType ?? 'unknown') as OverlayLinkType);
  const isTwoColumn = layout.dashboardColumns >= 2;

  const liveCard = (
    <View style={styles.card}>
      <View style={styles.cardTopBar}>
        <View style={styles.linkBadge}>
          <View
            style={[
              styles.linkDot,
              {
                backgroundColor: state.supported
                  ? series.isIdle
                    ? AppTheme.textSecondary
                    : AppTheme.success
                  : AppTheme.danger,
              },
            ]}
          />
          <Text style={styles.linkBadgeText}>
            {linkLabel}
            {sample.interfaceName ? ` · ${sample.interfaceName}` : ''}
          </Text>
        </View>
        <Pressable
          style={({ pressed }) => [styles.resetButton, pressed && styles.pressed]}
          onPress={handleResetStats}
          hitSlop={RESET_HIT_SLOP}
          accessibilityRole="button"
          accessibilityLabel="清零网速统计">
          <Ionicons name="refresh-outline" size={14} color={AppTheme.textSecondary} />
          <Text style={styles.resetButtonText}>清零统计</Text>
        </Pressable>
      </View>

      <View style={styles.speedMetricsRow}>
        <View style={styles.speedMetricBlock}>
          <Text style={styles.speedMetricLabel}>下行 ↓</Text>
          <View style={styles.speedValueRow}>
            <Text style={[styles.speedBigNumber, { color: AppTheme.success }]}>
              {dlDisplay.value}
            </Text>
            <Text style={styles.speedUnitText}>{dlDisplay.unit}</Text>
          </View>
        </View>

        <View style={styles.speedDivider} />

        <View style={styles.speedMetricBlock}>
          <Text style={styles.speedMetricLabel}>上行 ↑</Text>
          <View style={styles.speedValueRow}>
            <Text style={[styles.speedBigNumber, { color: AppTheme.accent }]}>
              {ulDisplay.value}
            </Text>
            <Text style={styles.speedUnitText}>{ulDisplay.unit}</Text>
          </View>
        </View>
      </View>

      {/* 双轨 60 点微波形 */}
      <View style={styles.sparklineBox}>
        <View style={styles.sparklineHeader}>
          <Text style={styles.sparklineCaption}>近 {Math.max(1, history.length)} 点趋势</Text>
          <Text style={styles.sparklineCaption}>
            满格 {formatSpeedByUnit(series.maxScaleBps, config.unitMode).text}
          </Text>
        </View>
        <View style={styles.sparklineBars}>
          {Array.from({ length: 48 }).map((_, idx) => {
            const offset = series.downloadRatios.length - 48 + idx;
            const dlRatio = offset >= 0 ? series.downloadRatios[offset] : 0;
            const ulRatio = offset >= 0 ? series.uploadRatios[offset] : 0;
            return (
              <View key={idx} style={styles.sparkBarCol}>
                <View
                  style={[
                    styles.sparkBarDl,
                    { height: Math.max(2, Math.round(dlRatio * 44)) },
                  ]}
                />
                <View
                  style={[
                    styles.sparkBarUl,
                    { height: Math.max(2, Math.round(ulRatio * 20)) },
                  ]}
                />
              </View>
            );
          })}
        </View>
      </View>

      <View style={styles.statsFooter}>
        <Text style={styles.statsFooterText}>
          峰值 ↓ {formatSpeedByUnit(sample.peakDownloadBps ?? series.peakDownloadBps, config.unitMode).text} · ↑{' '}
          {formatSpeedByUnit(sample.peakUploadBps ?? series.peakUploadBps, config.unitMode).text}
        </Text>
        <Text style={styles.statsFooterText}>
          累计 ↓ {formatTrafficTotal(sample.sessionRxBytes ?? 0)} · ↑{' '}
          {formatTrafficTotal(sample.sessionTxBytes ?? 0)}
        </Text>
      </View>
    </View>
  );

  const controlSection = (
    <View style={styles.section}>
      <SectionHeader title="悬浮窗控制" />
      <View style={styles.card}>
        <StatusRow
          label="原生模块"
          value={state.supported ? '已就绪' : '当前平台未编译 / Web 预览'}
          active={state.supported}
        />
        <StatusRow
          label={Platform.OS === 'ios' ? '画中画支持' : '系统权限'}
          value={
            Platform.OS === 'ios'
              ? state.hasPermission
                ? '已就绪'
                : '不可用'
              : state.hasPermission
                ? '已授权'
                : '未授权'
          }
          active={state.hasPermission}
        />
        <StatusRow
          label="悬浮窗状态"
          value={state.running ? '运行中' : '已停止'}
          active={state.running}
        />
      </View>

      {state.supported && !state.hasPermission ? (
        <View style={styles.guideCard}>
          <Text style={styles.guideTitle}>需要授权</Text>
          <Text style={styles.guideText}>{getPermissionGuide()}</Text>
        </View>
      ) : null}

      {state.supported && !state.hasPermission ? (
        <ActionButton
          label={
            Platform.OS === 'android'
              ? '前往授权「显示在其他应用上层」'
              : '检查画中画可用性'
          }
          onPress={handleRequestPermission}
          disabled={busy}
          size="lg"
          fullWidth
        />
      ) : null}

      {state.supported ? (
        !state.running ? (
          <ActionButton
            label="开启网速悬浮窗"
            onPress={handleToggle}
            disabled={!state.hasPermission || busy}
            size="lg"
            fullWidth
          />
        ) : (
          <>
            {Platform.OS === 'ios' ? (
              <NoticeBanner
                tone="success"
                icon="albums-outline"
                message="画中画已激活：上滑回到桌面或切换至其他 App 即可自动浮出实时网速小窗"
              />
            ) : null}
            <ActionButton
              label="停止网速悬浮窗"
              onPress={handleToggle}
              disabled={busy}
              variant="stop"
              size="lg"
              fullWidth
            />
          </>
        )
      ) : null}
      {error ? (
        <View style={styles.errorBlock}>
          <Text style={styles.errorText}>{error}</Text>
          {Platform.OS === 'android' && !state.hasPermission ? (
            <ActionButton
              label="打开应用设置"
              size="sm"
              variant="outline"
              icon="settings-outline"
              onPress={openAppSettings}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );

  const appearanceSection = (
    <View style={styles.section}>
      <SectionHeader title="浮窗外观与行为定制" />
      <View style={styles.card}>
        <Text style={styles.groupLabel}>悬浮窗形态（Android 支持双击浮窗循环切换）</Text>
        <View style={styles.optionRow}>
          {STYLE_OPTIONS.map((item) => {
            const selected = config.style === item.id;
            return (
              <Pressable
                key={item.id}
                style={({ pressed }) => [
                  styles.optionChip,
                  selected && styles.optionChipActive,
                  pressed && styles.pressed,
                ]}
                onPress={() => handlePatchConfig({ style: item.id })}
                accessibilityRole="button"
                accessibilityState={{ selected }}>
                <Text
                  style={[
                    styles.optionChipTitle,
                    selected && styles.optionChipTitleActive,
                  ]}>
                  {item.label}
                </Text>
                <Text style={styles.optionChipDesc}>{item.desc}</Text>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.inlineConfigRow}>
          <Text style={styles.groupLabel}>采样周期</Text>
          <View style={styles.segmentGroup}>
            {INTERVAL_OPTIONS.map((ms) => {
              const selected = config.intervalMs === ms;
              return (
                <Pressable
                  key={ms}
                  style={({ pressed }) => [
                    styles.segmentBtn,
                    selected && styles.segmentBtnActive,
                    pressed && styles.pressed,
                  ]}
                  onPress={() => handlePatchConfig({ intervalMs: ms })}
                  hitSlop={SEGMENT_HIT_SLOP}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}>
                  <Text
                    style={[
                      styles.segmentText,
                      selected && styles.segmentTextActive,
                    ]}>
                    {ms / 1000}s
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.inlineConfigRow}>
          <Text style={styles.groupLabel}>速率单位</Text>
          <View style={styles.segmentGroup}>
            {(['byte', 'bit'] as const).map((unit) => {
              const selected = config.unitMode === unit;
              return (
                <Pressable
                  key={unit}
                  style={({ pressed }) => [
                    styles.segmentBtn,
                    selected && styles.segmentBtnActive,
                    pressed && styles.pressed,
                  ]}
                  onPress={() => handlePatchConfig({ unitMode: unit })}
                  hitSlop={SEGMENT_HIT_SLOP}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}>
                  <Text
                    style={[
                      styles.segmentText,
                      selected && styles.segmentTextActive,
                    ]}>
                    {unit === 'byte' ? 'MB/s' : 'Mbps'}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.switchRow}>
          <View style={styles.switchTextWrap}>
            <Text style={styles.switchTitle}>闲时半透明降噪</Text>
            <Text style={styles.switchSubtitle}>
              连续 4 次采样低于 1 KB/s 自动淡化存在感
            </Text>
          </View>
          <Switch
            value={config.idleFade}
            onValueChange={(value) => handlePatchConfig({ idleFade: value })}
            trackColor={{ false: AppTheme.border, true: AppTheme.accent }}
          />
        </View>

        {Platform.OS !== 'ios' ? (
          <View style={styles.switchRow}>
            <View style={styles.switchTextWrap}>
              <Text style={styles.switchTitle}>松手贴边磁吸</Text>
              <Text style={styles.switchSubtitle}>
                拖动松手后自动吸附到屏幕左右安全边距
              </Text>
            </View>
            <Switch
              value={config.edgeSnap}
              onValueChange={(value) => handlePatchConfig({ edgeSnap: value })}
              trackColor={{ false: AppTheme.border, true: AppTheme.accent }}
            />
          </View>
        ) : null}

        {Platform.OS !== 'android' ? (
          <View style={styles.switchRow}>
            <View style={styles.switchTextWrap}>
              <Text style={styles.switchTitle}>后台音频混音共存（iOS）</Text>
              <Text style={styles.switchSubtitle}>
                开启画中画时不暂停音乐、播客或视频声音
              </Text>
            </View>
            <Switch
              value={config.mixAudio}
              onValueChange={(value) => handlePatchConfig({ mixAudio: value })}
              trackColor={{ false: AppTheme.border, true: AppTheme.accent }}
            />
          </View>
        ) : null}

        <Pressable
          onPress={() => router.navigate('/settings' as Href)}
          accessibilityRole="button"
          accessibilityLabel="打开应用内性能 HUD 设置"
          style={({ pressed }) => [
            styles.switchRow,
            { paddingTop: 10 },
            pressed && styles.pressed,
          ]}
        >
          <View style={styles.switchTextWrap}>
            <Text style={[styles.switchTitle, { color: AppTheme.accent }]}>
              需要更灵活的「应用内性能 HUD」？
            </Text>
            <Text style={styles.switchSubtitle}>
              不受 PiP 尺寸限制，可配置微胶囊/审片细条/双行看板、FPS/掉帧/CPU/内存/网速与手势穿透 → 前往全局设置
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={16} color={AppTheme.accent} />
        </Pressable>
      </View>
    </View>
  );

  const probeSection = (
    <View style={styles.section}>
      <SectionHeader title="网络延迟与抖动诊断" />
      <View style={styles.card}>
        <View style={styles.probeHeader}>
          <Text style={[styles.switchSubtitle, styles.probeHeaderText]}>
            按当前连接测算多次 HTTP RTT 平均延迟与抖动
          </Text>
          <Pressable
            style={({ pressed }) => [
              styles.probeBtn,
              probing && styles.probeBtnDisabled,
              pressed && !probing && styles.pressed,
            ]}
            disabled={probing}
            onPress={handleProbeLatency}
            hitSlop={PROBE_HIT_SLOP}
            accessibilityRole="button"
            accessibilityLabel={probeResults.length > 0 ? '重新测速' : '立即测速'}>
            {probing ? (
              <ActivityIndicator size="small" color={DesignTokens.text.onBright} />
            ) : (
              <Text style={styles.probeBtnText}>
                {probeResults.length > 0 ? '重新测速' : '立即测速'}
              </Text>
            )}
          </Pressable>
        </View>

        {probeResults.length === 0
          ? previewTargets.map((target) => (
              <View key={target.id} style={styles.probeRow}>
                <View style={styles.probeLabelCol}>
                  <Text style={styles.probeLabel}>{target.label}</Text>
                  <Text style={styles.probeUrl} numberOfLines={1}>
                    {target.url}
                  </Text>
                </View>
                <View style={styles.probeMetricCol}>
                  <Text style={[styles.probeRtt, { color: AppTheme.textSecondary }]}>
                    {probing ? '测速中…' : '待测速'}
                  </Text>
                  <Text style={styles.probeJitter}>
                    {probing ? '正在采集 RTT…' : '点击上方按钮探测'}
                  </Text>
                </View>
              </View>
            ))
          : probeResults.map((item) => (
              <View key={item.id} style={styles.probeRow}>
                <View style={styles.probeLabelCol}>
                  <Text style={styles.probeLabel}>{item.label}</Text>
                  <Text style={styles.probeUrl} numberOfLines={1}>
                    {item.url}
                  </Text>
                </View>
                <View style={styles.probeMetricCol}>
                  <Text
                    style={[
                      styles.probeRtt,
                      { color: getGradeColor(item.grade) },
                    ]}>
                    {item.ok && item.rttMs != null ? `${item.rttMs} ms` : item.gradeLabel}
                  </Text>
                  <Text style={styles.probeJitter}>
                    {item.ok ? `抖动 ±${item.jitterMs} ms · ${item.gradeLabel}` : item.error}
                  </Text>
                </View>
              </View>
            ))}
      </View>
    </View>
  );

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator color={AppTheme.accent} />
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ title: '网速悬浮窗', headerShown: false }} />
      <ScreenHeader
        title="网速悬浮窗"
        onBack={() => safeNavigateBack()}
        rightSlot={
          <Pressable
            style={({ pressed }) => [styles.headerIconBtn, pressed && { opacity: 0.78 }]}
            onPress={() => router.navigate('/settings' as Href)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="打开全局设置"
          >
            <Ionicons name="settings-outline" size={20} color={AppTheme.textPrimary} />
          </Pressable>
        }
      />

      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: insets.bottom + 32 },
        ]}
        showsVerticalScrollIndicator={false}>
        <ResponsiveContainer
          maxWidth={1120}
          style={[styles.responsiveBody, layout.isWide && styles.responsiveBodyWide]}>
        <HeroBlock
          icon={
            <Ionicons name="speedometer-outline" size={34} color={AppTheme.accentWarm} />
          }
          title="实时网速 · 悬浮监控"
          description={getHeroDescription()}
        />

        {(layout.formFactor === 'mac' || layout.formFactor === 'web') && !state.supported ? (
          <View style={styles.desktopHintCard}>
            <Ionicons name="desktop-outline" size={16} color={AppTheme.accent} />
            <Text style={styles.desktopHintText}>
              当前{layout.formFactor === 'mac' ? ' Mac ' : ' Web '}环境不支持系统级全局网速悬浮窗，页内仍可使用多节点 HTTP 延迟与抖动诊断。
            </Text>
          </View>
        ) : null}

        {isTwoColumn ? (
          <View style={styles.dashboardColumns}>
            <View style={styles.dashboardCol}>
              {liveCard}
              {probeSection}
            </View>
            <View style={styles.dashboardCol}>
              {controlSection}
              {appearanceSection}
            </View>
          </View>
        ) : (
          <>
            {liveCard}
            {controlSection}
            {appearanceSection}
            {probeSection}
          </>
        )}

        <Text style={styles.note}>{getPlatformHint(state.running)}</Text>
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
  headerIconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.surface,
  },
  scrollContent: {
    paddingTop: 8,
    paddingHorizontal: AppLayout.screenPaddingX,
  },
  responsiveBody: {
    gap: 18,
  },
  responsiveBodyWide: {
    gap: 22,
    paddingTop: 4,
  },
  dashboardColumns: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 18,
  },
  dashboardCol: {
    flex: 1,
    minWidth: 0,
    gap: 18,
  },
  desktopHintCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: AppLayout.cardRadius,
    backgroundColor: 'rgba(77, 163, 255, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(77, 163, 255, 0.28)',
  },
  desktopHintText: {
    flex: 1,
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 18,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.background,
  },
  section: {
    gap: 10,
  },
  card: {
    gap: 12,
    padding: 16,
    borderRadius: AppLayout.toolCardRadius,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  cardTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
  },
  linkBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.readOnly.badgeNeutralBg,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.hairlineBorder,
  },
  linkDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  linkBadgeText: {
    color: DesignTokens.readOnly.badgeNeutralFg,
    fontSize: 12,
    fontWeight: '600',
  },
  resetButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: DesignTokens.radius.sm,
  },
  resetButtonText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
  },
  speedMetricsRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  speedMetricBlock: {
    flex: 1,
    gap: 4,
  },
  speedDivider: {
    width: 1,
    height: 38,
    backgroundColor: AppTheme.border,
    marginHorizontal: 12,
  },
  speedMetricLabel: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  speedValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 5,
  },
  speedBigNumber: {
    fontSize: 26,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  speedUnitText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  sparklineBox: {
    gap: 6,
    padding: 10,
    borderRadius: 12,
    backgroundColor: AppTheme.background,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  sparklineHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  sparklineCaption: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  sparklineBars: {
    height: 68,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 2,
  },
  sparkBarCol: {
    flex: 1,
    height: '100%',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 1,
  },
  sparkBarDl: {
    width: '100%',
    borderRadius: 2,
    backgroundColor: AppTheme.success,
    opacity: 0.9,
  },
  sparkBarUl: {
    width: '100%',
    borderRadius: 2,
    backgroundColor: AppTheme.accent,
    opacity: 0.85,
  },
  statsFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  statsFooterText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  guideCard: {
    gap: 6,
    padding: 14,
    borderRadius: AppLayout.cardRadius,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  guideTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  guideText: {
    color: AppTheme.textSecondary,
    fontSize: 13,
    lineHeight: 18,
  },
  groupLabel: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  optionRow: {
    flexDirection: 'row',
    gap: 8,
  },
  optionChip: {
    flex: 1,
    gap: 2,
    padding: 10,
    borderRadius: 10,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  optionChipActive: {
    borderColor: AppTheme.accent,
    backgroundColor: 'rgba(77, 163, 255, 0.14)',
  },
  optionChipTitle: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  optionChipTitleActive: {
    color: AppTheme.accent,
  },
  optionChipDesc: {
    color: AppTheme.textSecondary,
    fontSize: 10,
  },
  inlineConfigRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  segmentGroup: {
    flexDirection: 'row',
    gap: 6,
  },
  segmentBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  segmentBtnActive: {
    borderColor: AppTheme.accent,
    backgroundColor: 'rgba(77, 163, 255, 0.16)',
  },
  segmentText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  segmentTextActive: {
    color: AppTheme.accent,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingTop: 4,
  },
  switchTextWrap: {
    flex: 1,
    gap: 2,
  },
  switchTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  switchSubtitle: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
  probeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  probeHeaderText: {
    flex: 1,
    minWidth: 0,
  },
  probeBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: DesignTokens.radius.md,
    backgroundColor: AppTheme.accent,
    minWidth: 84,
    alignItems: 'center',
  },
  probeBtnDisabled: {
    opacity: DesignTokens.interactive.disabledOpacity,
  },
  probeBtnText: {
    color: DesignTokens.text.onBright,
    fontSize: 12,
    fontWeight: '700',
  },
  probeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: AppTheme.border,
    gap: 10,
  },
  probeLabelCol: {
    flex: 1,
    gap: 2,
  },
  probeLabel: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  probeUrl: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  probeMetricCol: {
    alignItems: 'flex-end',
    gap: 2,
  },
  probeRtt: {
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  probeJitter: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  errorBlock: {
    gap: 8,
    alignItems: 'flex-start',
  },
  errorText: {
    color: AppTheme.danger,
    fontSize: 13,
    lineHeight: 18,
  },
  note: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 18,
  },
});
