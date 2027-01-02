/**
 * NAS 下载管理（群晖 Download Station 客户端）：
 * - 实时下载/上传总速率仪表盘 + 5 秒自动轮询；
 * - 任务筛选、暂停/继续、移除二次确认（显式提示保留 NAS 已落盘文件）；
 * - 新建下载：支持剪贴板读取 magnet:// / URL、文件选择器上传 .torrent、支持层级回退的 NAS 目录点选；
 * - 复用统一 `useSynologyAuthController` 与 `NasConnectionLoginModal`，共享原生钥匙串凭据与 2FA 免验。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import { type Href, Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  Keyboard,
  type LayoutChangeEvent,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  NasLogoutConfirmModal,
  NasSessionStatusBar,
} from '@/components/NasLoginStatusCards';
import { AddDownloadTaskModal } from '@/components/nas-download/AddDownloadTaskModal';
import {
  DownloadEmptyStateCard,
  DownloadTaskCard,
  NasDownloadSpeedHeroCard,
  NasDownloadWelcomeCard,
} from '@/components/nas-download/DownloadTaskCard';
import { NasFolderPickerModal } from '@/components/nas-download/NasFolderPickerModal';
import { ResponsiveContainer } from '@/components/ResponsiveContainer';
import { ScreenHeader, safeNavigateBack } from '@/components/ScreenHeader';
import { SectionHeader } from '@/components/SectionHeader';
import { NasConnectionLoginModal } from '@/components/synology/NasConnectionLoginModal';
import {
  ActionButton,
  FilterPill,
  NoticeBanner,
  SegmentedControl,
} from '@/components/ui';
import { AppLayout, AppTheme, DesignTokens, computeMinTouchHitSlop } from '@/constants/theme';
import { logActionEvent } from '@/lib/diagnostics/appLogger';
import { appDebugRegistry } from '@/lib/diagnostics/debugBridgeRuntime';
import { useFloatingDebugPreferences } from '@/lib/diagnostics/debugPreferences';
import {
  copyDiagnosticReportToClipboard,
  exportDiagnosticLogFile,
} from '@/lib/diagnostics/diagnosticExport';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import {
  createTaskFromTorrentFile,
  createTaskFromUri,
  deleteDownloadTasks,
  listDownloadTasks,
  listNasShares,
  listNasSubfolders,
  loadDemoDownloadTasks,
  pauseDownloadTasks,
  resumeDownloadTasks,
  type DownloadFilterKey,
  type DownloadTaskItem,
  type NasFolderNode,
} from '@/lib/synology/downloadStationClient';
import { resolveDownloadEmptyStateMeta } from '@/lib/synology/formEncoding';
import {
  SynologyApiError,
  SynologyNetworkError,
  tryReconnectQuickConnect,
  trySilentRelogin,
} from '@/lib/synology/nasKeychain';
import { formatQuickConnectRouteLabel } from '@/lib/synology/quickConnectLogic';
import { useSynologyAuthController } from '@/lib/synology/useSynologyAuthController';

const FILTERS: { key: DownloadFilterKey; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'downloading', label: '下载中' },
  { key: 'seeding', label: '做种中' },
  { key: 'paused', label: '已暂停' },
  { key: 'finished', label: '已完成' },
  { key: 'error', label: '异常' },
];

const DEMO_FOLDER_TREE: Record<string, NasFolderNode[]> = {
  '': [
    { name: 'downloads', path: '/downloads', isShare: true },
    { name: 'video', path: '/video', isShare: true },
    { name: 'music', path: '/music', isShare: true },
  ],
  '/downloads': [
    { name: 'iso', path: '/downloads/iso', isShare: false },
    { name: 'packages', path: '/downloads/packages', isShare: false },
  ],
  '/video': [
    { name: 'movies', path: '/video/movies', isShare: false },
    { name: 'documentaries', path: '/video/documentaries', isShare: false },
  ],
};

const HEADER_BTN_HIT_SLOP = computeMinTouchHitSlop(36, 36);

export default function NasDownloadScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();
  const params = useLocalSearchParams<{ magnet?: string }>();
  const { enabled: floatingDebugEnabled } = useFloatingDebugPreferences();

  const [mode, setMode] = useState<'nas' | 'demo'>('nas');
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const [tasks, setTasks] = useState<DownloadTaskItem[]>([]);
  const [filter, setFilter] = useState<DownloadFilterKey>('all');
  const [taskListWidth, setTaskListWidth] = useState(0);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pendingRemoveTask, setPendingRemoveTask] = useState<DownloadTaskItem | null>(null);
  const [isFocused, setIsFocused] = useState(true);
  const [isAppActive, setIsAppActive] = useState(() => AppState.currentState === 'active');

  const silentReloginInFlightRef = useRef(false);
  const qcReresolveInFlightRef = useRef(false);

  const [addOpen, setAddOpen] = useState(false);
  const [uriInput, setUriInput] = useState('');
  const [destInput, setDestInput] = useState('');
  const [pickedFile, setPickedFile] =
    useState<DocumentPicker.DocumentPickerAsset | null>(null);
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [folderStack, setFolderStack] = useState<string[]>([]);
  const [folders, setFolders] = useState<NasFolderNode[]>([]);
  const [folderLoading, setFolderLoading] = useState(false);

  const auth = useSynologyAuthController({
    sessionName: 'DownloadStation',
    moduleLabel: '下载器',
    defaultClearDeviceTrustOnLogout: false,
    onLoginSuccess: () => {
      setMode('nas');
      setErrorMsg(null);
    },
    onAuthError: (msg) => setErrorMsg(msg),
    onExternalSessionCleared: () => {
      if (modeRef.current === 'nas') {
        setTasks([]);
        setErrorMsg('NAS 会话已在全局设置中退出，请重新登录');
      }
    },
    onLogoutSuccess: () => {
      setTasks([]);
      setErrorMsg(null);
    },
  });

  const { config, setConfig, sid, setSid, enterOtpStep } = auth;
  const isNasConnected = Boolean(sid && config.host);

  const handleSwitchMode = useCallback((nextMode: 'nas' | 'demo') => {
    if (nextMode === modeRef.current) return;
    logActionEvent('ds.mode.switch', `切换下载器模式：${modeRef.current} -> ${nextMode}`, {
      meta: { from: modeRef.current, to: nextMode },
    });
    setPendingRemoveTask(null);
    setErrorMsg(null);
    setMode(nextMode);
  }, []);

  const openAddModal = useCallback(() => {
    setAddError(null);
    setAddOpen(true);
  }, []);

  const closeAddModal = useCallback(() => {
    Keyboard.dismiss();
    setAddOpen(false);
  }, []);

  useEffect(() => {
    if (typeof params.magnet === 'string' && params.magnet.startsWith('magnet:')) {
      setUriInput(params.magnet);
      setPickedFile(null);
      openAddModal();
    }
  }, [openAddModal, params.magnet]);

  const refreshTasks = useCallback(
    async (silent = false) => {
      if (mode === 'demo') {
        setTasks(loadDemoDownloadTasks());
        setErrorMsg(null);
        return;
      }
      if (!auth.hydrated) return;
      if (!sid || !config.host) {
        setTasks([]);
        return;
      }
      if (!silent) setLoading(true);
      try {
        const list = await listDownloadTasks(config, sid);
        setTasks(list);
        setErrorMsg(null);
      } catch (err) {
        if (
          err instanceof SynologyNetworkError &&
          config.connectionMode === 'quickconnect' &&
          !qcReresolveInFlightRef.current
        ) {
          qcReresolveInFlightRef.current = true;
          try {
            const reconnected = await tryReconnectQuickConnect(config);
            if (reconnected) {
              setConfig(reconnected);
              setTasks(await listDownloadTasks(reconnected, sid));
              setErrorMsg(null);
              return;
            }
          } finally {
            qcReresolveInFlightRef.current = false;
          }
        }
        if (
          err instanceof SynologyApiError &&
          err.isSessionExpired &&
          !silentReloginInFlightRef.current
        ) {
          silentReloginInFlightRef.current = true;
          try {
            const relogin = await trySilentRelogin(config, 'DownloadStation');
            if (relogin.ok) {
              setSid(relogin.sid);
              setTasks(await listDownloadTasks(config, relogin.sid));
              setErrorMsg(null);
              return;
            }
            if (relogin.reason === 'two_factor_required') {
              enterOtpStep(
                relogin.deviceTokenExpired
                  ? '此设备的可信状态已失效，请重新输入 6 位验证码续期登录'
                  : '登录会话已过期，请输入 6 位验证码重新验证',
              );
              setErrorMsg('登录会话已过期，请完成 2FA 验证');
              return;
            }
          } finally {
            silentReloginInFlightRef.current = false;
          }
        }
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [auth.hydrated, config, enterOtpStep, mode, setConfig, setSid, sid],
  );

  useEffect(() => {
    void refreshTasks(false);
  }, [refreshTasks]);

  useFocusEffect(
    useCallback(() => {
      setIsFocused(true);
      return () => setIsFocused(false);
    }, []),
  );

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      setIsAppActive(next === 'active');
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (mode !== 'nas' || !sid || !isFocused || !isAppActive) return;
    const timer = setInterval(() => void refreshTasks(true), 5000);
    return () => clearInterval(timer);
  }, [isAppActive, isFocused, mode, refreshTasks, sid]);

  const totalDown = useMemo(
    () => tasks.reduce((acc, t) => acc + (t.speedDownload || 0), 0),
    [tasks],
  );
  const totalUp = useMemo(
    () => tasks.reduce((acc, t) => acc + (t.speedUpload || 0), 0),
    [tasks],
  );
  const activeCount = useMemo(
    () => tasks.filter((t) => t.status === 'downloading' || t.status === 'seeding').length,
    [tasks],
  );

  const filterCounts = useMemo(() => {
    const map: Record<DownloadFilterKey, number> = {
      all: tasks.length,
      downloading: 0,
      seeding: 0,
      paused: 0,
      finished: 0,
      error: 0,
    };
    for (const task of tasks) {
      if (task.status in map && task.status !== 'all') {
        map[task.status as DownloadFilterKey] += 1;
      }
    }
    return map;
  }, [tasks]);

  const visibleTasks = useMemo(
    () => (filter === 'all' ? tasks : tasks.filter((t) => t.status === filter)),
    [filter, tasks],
  );

  const debugSnapRef = useRef<Record<string, unknown>>({});
  debugSnapRef.current = {
    mode,
    filter,
    hasSid: Boolean(sid),
    loading,
    errorMsg,
    taskCount: tasks.length,
    activeCount,
    totalDownBps: totalDown,
    totalUpBps: totalUp,
    connectionMode: config.connectionMode ?? 'direct',
    scheme: config.scheme,
    port: config.port,
  };

  useEffect(() => {
    return appDebugRegistry.registerSnapshotProvider(
      'nasDownload',
      () => debugSnapRef.current,
      'NAS 下载管理',
    );
  }, []);

  const executeTaskAction = useCallback(
    async (task: DownloadTaskItem, action: 'pause' | 'resume' | 'delete') => {
      if (mode === 'demo') {
        setTasks((prev) =>
          action === 'delete'
            ? prev.filter((t) => t.id !== task.id)
            : prev.map((t) =>
                t.id === task.id
                  ? {
                      ...t,
                      status: action === 'pause' ? 'paused' : 'downloading',
                      speedDownload: action === 'pause' ? 0 : 12_500_000,
                    }
                  : t,
              ),
        );
        return;
      }
      if (!sid) return;
      logActionEvent('ds.task.action', `执行下载任务操作：${action}`, {
        meta: { action, taskId: task.id, status: task.status },
      });
      try {
        if (action === 'pause') await pauseDownloadTasks(config, sid, [task.id]);
        else if (action === 'resume') await resumeDownloadTasks(config, sid, [task.id]);
        else await deleteDownloadTasks(config, sid, [task.id], false);
        await refreshTasks(true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (Platform.OS !== 'web') Alert.alert('操作失败', msg);
        setErrorMsg(msg);
      }
    },
    [config, mode, refreshTasks, sid],
  );

  const requestRemoveTask = useCallback(
    (task: DownloadTaskItem) => {
      const title = mode === 'demo' ? '移除演示任务？' : '确认从下载列表移除任务？';
      const message =
        mode === 'demo'
          ? `将从离线演示列表中移除模拟任务「${task.title}」。`
          : `将从 Download Station 列表移除「${task.title}」。\n\n群晖 NAS 磁盘中已下载的文件会完整保留，不会被删除。`;
      if (Platform.OS === 'web') {
        setPendingRemoveTask(task);
        return;
      }
      Alert.alert(title, message, [
        { text: '取消', style: 'cancel' },
        {
          text: '确认移除（保留已下文件）',
          style: 'destructive',
          onPress: () => void executeTaskAction(task, 'delete'),
        },
      ]);
    },
    [executeTaskAction, mode],
  );

  const handlePasteClipboard = async () => {
    const text = await Clipboard.getStringAsync();
    if (text && text.trim()) {
      setUriInput(text.trim());
      setPickedFile(null);
    }
  };

  const handlePickTorrent = async () => {
    const res = await DocumentPicker.getDocumentAsync({
      type: ['application/x-bittorrent', '*/*'],
      copyToCacheDirectory: true,
    });
    if (!res.canceled && res.assets?.[0]) {
      setPickedFile(res.assets[0]);
      setUriInput('');
    }
  };

  const loadFolderLevel = useCallback(
    async (nextStack: string[]) => {
      const currentPath = nextStack.length > 0 ? nextStack[nextStack.length - 1] : '';
      if (mode === 'demo' || !sid) {
        setFolderStack(nextStack);
        setFolders(DEMO_FOLDER_TREE[currentPath] ?? []);
        return;
      }
      setFolderStack(nextStack);
      setFolderLoading(true);
      try {
        setFolders(
          currentPath
            ? await listNasSubfolders(config, sid, currentPath)
            : await listNasShares(config, sid),
        );
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setFolderLoading(false);
      }
    },
    [config, mode, sid],
  );

  const openFolderPicker = async () => {
    Keyboard.dismiss();
    setFolderModalOpen(true);
    await loadFolderLevel([]);
  };

  const handleCreateTask = async () => {
    Keyboard.dismiss();
    if (!uriInput.trim() && !pickedFile) {
      setAddError('请输入磁力/HTTP 链接或选择一个 .torrent 文件');
      return;
    }
    if (mode === 'demo') {
      const title = pickedFile?.name ?? uriInput.trim().slice(0, 48);
      setTasks((prev) => [
        {
          id: `demo-${Date.now()}`,
          title,
          size: 1_500_000_000,
          status: 'downloading',
          type: 'bt',
          destination: destInput || 'downloads',
          speedDownload: 18_000_000,
          speedUpload: 600_000,
          sizeDownloaded: 120_000_000,
          sizeUploaded: 0,
          progress: 0.08,
          etaSeconds: 76,
        },
        ...prev,
      ]);
      setAddError(null);
      setAddOpen(false);
      setUriInput('');
      setPickedFile(null);
      return;
    }
    if (!sid) {
      setAddOpen(false);
      auth.openLoginModal();
      return;
    }
    setAddBusy(true);
    setAddError(null);
    setErrorMsg(null);
    try {
      if (pickedFile) {
        logActionEvent('ds.task.create', '提交 .torrent 文件创建下载任务', {
          meta: { kind: 'torrent', hasDestination: Boolean(destInput.trim()) },
        });
        await createTaskFromTorrentFile(
          config,
          sid,
          {
            uri: pickedFile.uri,
            name: pickedFile.name,
            mimeType: pickedFile.mimeType,
            file: (pickedFile as unknown as { file?: File }).file,
          },
          destInput,
        );
      } else {
        logActionEvent('ds.task.create', '提交链接创建下载任务', {
          meta: {
            kind: uriInput.trim().toLowerCase().startsWith('magnet:') ? 'magnet' : 'uri',
            uriLength: uriInput.trim().length,
            hasDestination: Boolean(destInput.trim()),
          },
        });
        await createTaskFromUri(config, sid, uriInput.trim(), destInput);
      }
      setAddError(null);
      setAddOpen(false);
      setUriInput('');
      setPickedFile(null);
      await refreshTasks(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAddError(msg);
      setErrorMsg(msg);
    } finally {
      setAddBusy(false);
    }
  };

  const handleTaskListLayout = useCallback((event: LayoutChangeEvent) => {
    const nextWidth = Math.floor(event.nativeEvent.layout.width);
    setTaskListWidth((prev) => (prev === nextWidth ? prev : nextWidth));
  }, []);

  const fallbackTaskListWidth = Math.max(
    0,
    Math.min(layout.width - AppLayout.screenPaddingX * 2, 1080),
  );
  const effectiveTaskListWidth = taskListWidth > 0 ? taskListWidth : fallbackTaskListWidth;
  const expandedTaskCardWidth = layout.isExpanded
    ? Math.max(0, Math.floor((effectiveTaskListWidth - 12) / 2))
    : undefined;

  const activeFilterLabel = FILTERS.find((f) => f.key === filter)?.label ?? '全部';
  const emptyMeta = useMemo(
    () =>
      resolveDownloadEmptyStateMeta({
        mode,
        connected: isNasConnected,
        filter,
        filterLabel: activeFilterLabel,
        totalTaskCount: tasks.length,
      }),
    [activeFilterLabel, filter, isNasConnected, mode, tasks.length],
  );

  const heroLabel =
    mode === 'demo'
      ? '离线演示队列（本地模拟）'
      : config.connectionMode === 'quickconnect' && config.quickConnectId
        ? `${config.quickConnectId} · ${formatQuickConnectRouteLabel(config.resolvedRoute)}`
        : config.host || '未连接 NAS';

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenHeader
        title="NAS 下载管理"
        onBack={() => safeNavigateBack()}
        rightSlot={
          <View style={styles.headerActions}>
            <Pressable
              onPress={() => router.push('/settings' as Href)}
              style={({ pressed }) => [styles.headerBtn, pressed && styles.pressed]}
              hitSlop={HEADER_BTN_HIT_SLOP}
              accessibilityRole="button"
              accessibilityLabel="打开全局设置"
            >
              <Ionicons name="settings-outline" size={18} color={AppTheme.textPrimary} />
            </Pressable>
            <Pressable
              onPress={auth.openLoginModal}
              style={({ pressed }) => [styles.headerBtn, pressed && styles.pressed]}
              hitSlop={HEADER_BTN_HIT_SLOP}
              accessibilityRole="button"
              accessibilityLabel={isNasConnected ? 'NAS 连接设置（已连接）' : '连接群晖 NAS'}
            >
              <Ionicons
                name={isNasConnected ? 'key' : 'key-outline'}
                size={18}
                color={isNasConnected ? AppTheme.success : AppTheme.textSecondary}
              />
            </Pressable>
            <Pressable
              onPress={openAddModal}
              style={({ pressed }) => [styles.headerBtn, pressed && styles.pressed]}
              hitSlop={HEADER_BTN_HIT_SLOP}
              accessibilityRole="button"
              accessibilityLabel="新建下载任务"
            >
              <Ionicons name="add" size={20} color={AppTheme.accent} />
            </Pressable>
          </View>
        }
      />

      <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 24 }]}>
        <ResponsiveContainer maxWidth={1080} style={styles.responsiveBody}>
          <SegmentedControl
            value={mode}
            onChange={handleSwitchMode}
            options={[
              { value: 'nas', label: '群晖 NAS 实连', icon: 'server-outline' },
              { value: 'demo', label: '离线演示预览', icon: 'eye-outline' },
            ]}
          />

          {mode === 'demo' ? (
            <NoticeBanner
              tone="warm"
              icon="flask-outline"
              title="当前为离线演示预览"
              message="新建、暂停或移除任务仅在本地模拟展示，不会同步至真实群晖 NAS。"
              actionLabel="连接真实 NAS"
              onPress={() => {
                handleSwitchMode('nas');
                auth.openLoginModal();
              }}
            />
          ) : (
            <NasSessionStatusBar
              connected={isNasConnected}
              account={config.account || auth.accountInput}
              connectionLabel={auth.nasSessionConnectionLabel}
              scopeOrStatusLabel={
                isNasConnected
                  ? `Download Station 在线 · 活跃 ${activeCount} / 共 ${tasks.length} 项`
                  : '尚未建立会话'
              }
              deviceTrusted={auth.hasTrustedDevice}
              canQuickLogin={auth.canQuickNasLogin}
              busy={auth.authBusy}
              accentColor={AppTheme.accent}
              accentTextColor={DesignTokens.text.onBright}
              onPressQuickLogin={auth.handleQuickNasLogin}
              onPressSettings={auth.openLoginModal}
              onPressLogout={auth.openLogoutModal}
            />
          )}

          {errorMsg ? (
            <View style={styles.errorBanner}>
              <View style={styles.errorTopRow}>
                <Ionicons name="alert-circle" size={16} color={AppTheme.danger} />
                <Text style={styles.errorText}>{errorMsg}</Text>
              </View>
              {!floatingDebugEnabled ? (
                <View style={styles.errorActionsRow}>
                  <ActionButton
                    label="复制诊断"
                    size="sm"
                    variant="secondary"
                    onPress={() => void copyDiagnosticReportToClipboard()}
                  />
                  <ActionButton
                    label="导出日志"
                    size="sm"
                    variant="outline"
                    onPress={() => void exportDiagnosticLogFile()}
                  />
                </View>
              ) : null}
            </View>
          ) : null}

          {pendingRemoveTask ? (
            <View style={styles.inlineConfirmCard}>
              <Text style={styles.inlineConfirmTitle}>
                {mode === 'demo' ? '移除演示任务？' : '确认从下载列表移除任务？'}
              </Text>
              <Text style={styles.inlineConfirmBody}>
                {mode === 'demo'
                  ? `将从当前离线演示列表中移除模拟任务「${pendingRemoveTask.title}」。`
                  : `将从 Download Station 列表移除「${pendingRemoveTask.title}」。群晖 NAS 磁盘中已下载的文件会完整保留，不会被删除。`}
              </Text>
              <View style={styles.inlineConfirmActions}>
                <ActionButton
                  label="取消"
                  size="sm"
                  variant="secondary"
                  onPress={() => setPendingRemoveTask(null)}
                />
                <ActionButton
                  label={mode === 'demo' ? '确认移除' : '确认移除（保留已下文件）'}
                  size="sm"
                  variant="destructive"
                  onPress={() => {
                    const target = pendingRemoveTask;
                    setPendingRemoveTask(null);
                    void executeTaskAction(target, 'delete');
                  }}
                />
              </View>
            </View>
          ) : null}

          {mode === 'nas' && !isNasConnected && auth.hydrated ? (
            <NasDownloadWelcomeCard
              canQuickNasLogin={auth.canQuickNasLogin}
              onPressConnect={
                auth.canQuickNasLogin ? auth.handleQuickNasLogin : auth.openLoginModal
              }
              onPressDemo={() => handleSwitchMode('demo')}
            />
          ) : (
            <>
              <NasDownloadSpeedHeroCard
                heroLabel={heroLabel}
                loading={loading}
                totalDown={totalDown}
                totalUp={totalUp}
                activeCount={activeCount}
                totalCount={tasks.length}
                onRefresh={() => void refreshTasks(false)}
              />

              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.filterRow}
              >
                {FILTERS.map((f) => (
                  <FilterPill
                    key={f.key}
                    size="sm"
                    label={f.label}
                    count={filterCounts[f.key]}
                    selected={filter === f.key}
                    onPress={() => setFilter(f.key)}
                  />
                ))}
              </ScrollView>

              <SectionHeader title={`任务列表 (${visibleTasks.length})`} />

              <View
                style={[styles.taskList, layout.isExpanded && styles.taskGridExpanded]}
                onLayout={handleTaskListLayout}
              >
                {visibleTasks.map((task) => (
                  <DownloadTaskCard
                    key={task.id}
                    task={task}
                    cardWidth={expandedTaskCardWidth}
                    onTogglePause={() =>
                      void executeTaskAction(
                        task,
                        task.status === 'paused' ? 'resume' : 'pause',
                      )
                    }
                    onRequestRemove={() => requestRemoveTask(task)}
                  />
                ))}
              </View>

              {visibleTasks.length === 0 ? (
                <DownloadEmptyStateCard
                  meta={emptyMeta}
                  onAction={() => {
                    if (emptyMeta.actionKind === 'reset_filter') setFilter('all');
                    else if (emptyMeta.actionKind === 'open_login') auth.openLoginModal();
                    else openAddModal();
                  }}
                />
              ) : null}
            </>
          )}
        </ResponsiveContainer>
      </ScrollView>

      <NasConnectionLoginModal
        auth={auth}
        accessoryIdPrefix="nas-download-login"
        title="连接群晖 NAS"
        hintText="凭据仅加密存放在本机原生钥匙串，与相册审片模块共享连接配置。"
        accountPlaceholder="建议使用非管理员专用下载账号"
        submitLabel="登录并同步"
        otpSubmitLabel="验证并登录"
        logoutLabel="退出登录"
        accentTone="accent"
      />

      <AddDownloadTaskModal
        visible={addOpen}
        isDemoMode={mode === 'demo'}
        uriInput={uriInput}
        onChangeUri={setUriInput}
        destInput={destInput}
        onChangeDest={setDestInput}
        pickedFile={pickedFile}
        onClearPickedFile={() => setPickedFile(null)}
        onPasteClipboard={() => void handlePasteClipboard()}
        onPickTorrent={() => void handlePickTorrent()}
        onOpenFolderPicker={() => void openFolderPicker()}
        onSubmit={() => void handleCreateTask()}
        onClose={closeAddModal}
        busy={addBusy}
        errorMessage={addError}
        floatingDebugEnabled={floatingDebugEnabled}
      />

      <NasFolderPickerModal
        visible={folderModalOpen}
        folderStack={folderStack}
        folders={folders}
        loading={folderLoading}
        onEnterFolder={(f) => void loadFolderLevel([...folderStack, f.path])}
        onNavigateBreadcrumb={(depth) =>
          void loadFolderLevel(folderStack.slice(0, Math.max(0, Math.min(folderStack.length, depth))))
        }
        onSelectPath={(cleanPath) => {
          setDestInput(cleanPath);
          setFolderModalOpen(false);
        }}
        onClose={() => setFolderModalOpen(false)}
      />

      <NasLogoutConfirmModal
        visible={auth.logoutModalOpen}
        account={config.account || auth.accountInput}
        sessionLabel="NAS 下载器会话"
        clearDeviceTrust={auth.logoutClearDeviceTrust}
        onToggleClearDeviceTrust={() => auth.setLogoutClearDeviceTrust((v) => !v)}
        busy={auth.logoutBusy}
        onCancel={() => {
          if (!auth.logoutBusy) auth.setLogoutModalOpen(false);
        }}
        onConfirm={() => void auth.handleConfirmLogout()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: AppTheme.background },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  headerBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.borderInteractive,
  },
  pressed: { opacity: DesignTokens.interactive.pressedOpacity },
  scroll: { paddingTop: 12 },
  responsiveBody: { paddingHorizontal: AppLayout.screenPaddingX, gap: 14 },
  errorBanner: {
    backgroundColor: DesignTokens.readOnly.badgeDangerBg,
    borderRadius: DesignTokens.radius.lg,
    borderWidth: 1,
    borderColor: 'rgba(255, 107, 107, 0.36)',
    padding: 12,
    gap: 9,
  },
  errorTopRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  errorText: { flex: 1, color: AppTheme.danger, fontSize: 12.5, lineHeight: 18 },
  errorActionsRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  inlineConfirmCard: {
    backgroundColor: AppTheme.surfaceElevated,
    borderRadius: DesignTokens.radius.xl,
    borderWidth: 1,
    borderColor: 'rgba(255, 107, 107, 0.42)',
    padding: 14,
    gap: 10,
  },
  inlineConfirmTitle: { color: AppTheme.textPrimary, fontSize: 14.5, fontWeight: '700' },
  inlineConfirmBody: { color: AppTheme.textSecondary, fontSize: 12.5, lineHeight: 18 },
  inlineConfirmActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  filterRow: { gap: 8, paddingVertical: 2 },
  taskList: { gap: 10 },
  taskGridExpanded: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
});
