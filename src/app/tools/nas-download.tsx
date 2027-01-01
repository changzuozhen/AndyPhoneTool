/**
 * NAS 下载管理（群晖 Download Station 客户端）：
 * - 实时下载/上传总速率仪表盘 + 5 秒自动轮询；
 * - 任务筛选、暂停/继续/删除；
 * - 新建下载：支持剪贴板读取 magnet:// / URL、文件选择器上传 .torrent、NAS 共享目录点选；
 * - 共享凭据存储在原生钥匙串（expo-secure-store），支持 6 位 2FA 动态码与离线演示预览。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import { type Href, Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Keyboard,
  KeyboardAvoidingView,
  type LayoutChangeEvent,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  TextInput,
  type TextInputInstance,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { KeyboardDoneAccessory } from '@/components/KeyboardDoneAccessory';
import {
  NasCertTrustCard,
  NasLoginErrorBox,
  NasLogoutConfirmModal,
  NasOtpStepSection,
  NasSessionStatusBar,
} from '@/components/NasLoginStatusCards';
import { NasPasswordInput } from '@/components/NasPasswordInput';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ResponsiveContainer } from '@/components/ResponsiveContainer';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SectionHeader } from '@/components/SectionHeader';
import { AppLayout, AppTheme, DesignTokens, computeMinTouchHitSlop } from '@/constants/theme';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import { logActionEvent } from '@/lib/diagnostics/appLogger';
import { appDebugRegistry } from '@/lib/diagnostics/debugBridgeRuntime';
import { useFloatingDebugPreferences } from '@/lib/diagnostics/debugPreferences';
import {
  copyDiagnosticReportToClipboard,
  exportDiagnosticLogFile,
} from '@/lib/diagnostics/diagnosticExport';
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
import {
  classifyNasNetworkError,
  detectSuspiciousNasHost,
  evaluateAutoClipboardOtp,
  extractOtpFromClipboard,
  formatBytes,
  formatEta,
  formatSpeedBps,
  normalizeNasServerEndpoint,
  sanitizeOtpCode,
} from '@/lib/synology/formEncoding';
import {
  clearPinnedCertFingerprint,
  clearStoredDeviceIdForConfig,
  DEFAULT_NAS_CONFIG,
  getPinnedCertFingerprint,
  getStoredDeviceIdForConfig,
  getStoredPassword,
  getStoredSid,
  loadNasConfig,
  loginSynologySession,
  logoutSynologySession,
  pinCertFingerprint,
  resolveQuickConnectConfig,
  saveNasConfig,
  subscribeNasAuthChanges,
  SynologyApiError,
  SynologyNetworkError,
  SynologyOtpInvalidError,
  SynologyTlsUntrustedError,
  SynologyTwoFactorRequiredError,
  tryReconnectQuickConnect,
  trySilentRelogin,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';
import {
  formatQuickConnectRouteLabel,
  looksLikeQuickConnectInput,
  normalizeQuickConnectId,
} from '@/lib/synology/quickConnectLogic';
import { launchSynologySecureSignIn } from '@/lib/synology/secureSignInLauncher';

const NAS_LOGIN_ACCESSORY_IDS = {
  qcId: 'nas-download-login-qcid-kb',
  host: 'nas-download-login-host-kb',
  port: 'nas-download-login-port-kb',
  account: 'nas-download-login-account-kb',
  password: 'nas-download-login-password-kb',
  otp: 'nas-download-login-otp-kb',
} as const;

const NAS_ADD_ACCESSORY_IDS = {
  uri: 'nas-download-add-uri-kb',
  dest: 'nas-download-add-dest-kb',
} as const;

const FILTERS: { key: DownloadFilterKey; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'downloading', label: '下载中' },
  { key: 'seeding', label: '做种中' },
  { key: 'paused', label: '已暂停' },
  { key: 'finished', label: '已完成' },
  { key: 'error', label: '异常' },
];

const STATUS_META: Record<string, { label: string; color: string }> = {
  downloading: { label: '下载中', color: AppTheme.accent },
  seeding: { label: '做种中', color: AppTheme.success },
  paused: { label: '已暂停', color: AppTheme.accentWarm },
  finished: { label: '已完成', color: AppTheme.textSecondary },
  waiting: { label: '等待中', color: AppTheme.textSecondary },
  hash_checking: { label: '校验中', color: AppTheme.accent },
  error: { label: '异常', color: AppTheme.danger },
};

const HEADER_BTN_HIT_SLOP = computeMinTouchHitSlop(36, 36);
const CHIP_HIT_SLOP = computeMinTouchHitSlop(30);
const COMPACT_BTN_HIT_SLOP = computeMinTouchHitSlop(28);

export default function NasDownloadScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();
  const params = useLocalSearchParams<{ magnet?: string }>();

  const [mode, setMode] = useState<'nas' | 'demo'>('demo');
  const { enabled: floatingDebugEnabled } = useFloatingDebugPreferences();
  const [config, setConfig] = useState<NasServerConfig>(DEFAULT_NAS_CONFIG);
  const [sid, setSid] = useState<string | null>(null);
  const sidRef = useRef<string | null>(null);
  sidRef.current = sid;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const logoutBusyRef = useRef(false);
  const [tasks, setTasks] = useState<DownloadTaskItem[]>(() => loadDemoDownloadTasks());
  const [filter, setFilter] = useState<DownloadFilterKey>('all');
  const [taskListWidth, setTaskListWidth] = useState(0);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isFocused, setIsFocused] = useState(true);
  const [isAppActive, setIsAppActive] = useState(() => AppState.currentState === 'active');

  // 登录抽屉状态（QuickConnect / 直连 + 两段式 OTP + 可信设备 device_id）
  const [loginOpen, setLoginOpen] = useState(false);
  const [loginStep, setLoginStep] = useState<'credentials' | 'otp'>('credentials');
  const [connectionMode, setConnectionMode] = useState<'direct' | 'quickconnect'>('direct');
  const [qcIdInput, setQcIdInput] = useState('');
  const [resolvingStage, setResolvingStage] = useState<string | null>(null);
  const [hostInput, setHostInput] = useState('');
  const [portInput, setPortInput] = useState('5001');
  const [schemeInput, setSchemeInput] = useState<'https' | 'http'>('https');
  const [accountInput, setAccountInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [otpInput, setOtpInput] = useState('');
  const [rememberDevice, setRememberDevice] = useState(true);
  const [hasTrustedDevice, setHasTrustedDevice] = useState(false);
  const [otpRequiredNotice, setOtpRequiredNotice] = useState<string | null>(null);
  const [clipboardHasContent, setClipboardHasContent] = useState(false);
  const [clipboardNotice, setClipboardNotice] = useState<string | null>(null);
  const [secureSignInNotice, setSecureSignInNotice] = useState<string | null>(null);
  const [logoutModalOpen, setLogoutModalOpen] = useState(false);
  const [logoutClearDeviceTrust, setLogoutClearDeviceTrust] = useState(true);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginErrorDetail, setLoginErrorDetail] = useState<string | null>(null);
  const [loginCanSwitchHttp, setLoginCanSwitchHttp] = useState(false);
  const [pendingCertTrust, setPendingCertTrust] = useState<SynologyTlsUntrustedError | null>(null);
  const [pinnedFingerprint, setPinnedFingerprint] = useState<string | null>(null);
  const silentReloginInFlightRef = useRef(false);
  const qcReresolveInFlightRef = useRef(false);
  const resolvedQcCfgRef = useRef<NasServerConfig | null>(null);
  const preJumpClipboardRef = useRef<string | null>(null);
  const lastAutoSubmittedOtpRef = useRef<string | null>(null);
  const prevAppStateRef = useRef(AppState.currentState);
  const authBusyRef = useRef(authBusy);
  authBusyRef.current = authBusy;
  const handleLoginSubmitRef = useRef<
    ((override?: { scheme?: 'https' | 'http'; port?: number; otpCode?: string; skipResolve?: boolean }) => Promise<void>) | null
  >(null);

  // 新建下载弹窗状态
  const [addOpen, setAddOpen] = useState(false);
  const [uriInput, setUriInput] = useState('');
  const [destInput, setDestInput] = useState('');
  const [pickedFile, setPickedFile] = useState<DocumentPicker.DocumentPickerAsset | null>(null);
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const loginScrollRef = useRef<ScrollViewInstance>(null);
  const qcIdInputRef = useRef<TextInputInstance>(null);
  const hostInputRef = useRef<TextInputInstance>(null);
  const portInputRef = useRef<TextInputInstance>(null);
  const accountInputRef = useRef<TextInputInstance>(null);
  const passwordInputRef = useRef<TextInputInstance>(null);
  const otpInputRef = useRef<TextInputInstance>(null);

  const addScrollRef = useRef<ScrollViewInstance>(null);
  const uriInputRef = useRef<TextInputInstance>(null);
  const destInputRef = useRef<TextInputInstance>(null);

  const iosAccessoryId = (id: string) => (Platform.OS === 'ios' ? id : undefined);

  const clearLoginErrors = useCallback(() => {
    setLoginError(null);
    setLoginErrorDetail(null);
    setLoginCanSwitchHttp(false);
  }, []);

  const checkClipboardForOtp = useCallback(async () => {
    try {
      const has = await Clipboard.hasStringAsync();
      setClipboardHasContent(has);
    } catch {
      setClipboardHasContent(false);
    }
  }, []);

  const snapshotClipboardBaseline = useCallback(async () => {
    try {
      const has = await Clipboard.hasStringAsync();
      setClipboardHasContent(has);
      preJumpClipboardRef.current = has ? await Clipboard.getStringAsync() : '';
    } catch {
      preJumpClipboardRef.current = '';
      setClipboardHasContent(false);
    }
  }, []);

  const enterOtpStep = useCallback(
    (notice?: string) => {
      setLoginStep('otp');
      setOtpInput('');
      setOtpRequiredNotice(notice ?? null);
      setClipboardNotice(null);
      setSecureSignInNotice(null);
      lastAutoSubmittedOtpRef.current = null;
      clearLoginErrors();
      setPendingCertTrust(null);
      setLoginOpen(true);
      void snapshotClipboardBaseline();
      setTimeout(() => otpInputRef.current?.focus(), 180);
    },
    [clearLoginErrors, snapshotClipboardBaseline],
  );

  const openLoginModal = useCallback(() => {
    clearLoginErrors();
    setPendingCertTrust(null);
    setShowPassword(false);
    setLoginStep('credentials');
    setResolvingStage(null);
    setOtpInput('');
    setOtpRequiredNotice(null);
    setClipboardNotice(null);
    setSecureSignInNotice(null);
    setLoginOpen(true);
  }, [clearLoginErrors]);

  const closeLoginModal = useCallback(() => {
    Keyboard.dismiss();
    setShowPassword(false);
    setPendingCertTrust(null);
    setLoginStep('credentials');
    setResolvingStage(null);
    setOtpInput('');
    setOtpRequiredNotice(null);
    setClipboardNotice(null);
    setSecureSignInNotice(null);
    preJumpClipboardRef.current = null;
    lastAutoSubmittedOtpRef.current = null;
    setLoginOpen(false);
  }, []);

  useEffect(() => {
    if (!loginOpen || loginStep !== 'otp') return;
    prevAppStateRef.current = AppState.currentState;
    void checkClipboardForOtp();
    const sub = AppState.addEventListener('change', (nextState) => {
      const prevState = prevAppStateRef.current;
      prevAppStateRef.current = nextState;
      if (prevState === 'active' && nextState !== 'active') {
        if (preJumpClipboardRef.current === null) {
          void snapshotClipboardBaseline();
        }
        return;
      }
      if (prevState !== 'active' && nextState === 'active') {
        void (async () => {
          try {
            const has = await Clipboard.hasStringAsync();
            setClipboardHasContent(has);
            if (!has) return;
            const currentRaw = await Clipboard.getStringAsync();
            const evaluated = evaluateAutoClipboardOtp({
              baselineRaw: preJumpClipboardRef.current,
              currentRaw,
              lastAutoSubmittedOtp: lastAutoSubmittedOtpRef.current,
              authBusy: authBusyRef.current,
            });
            if (evaluated.shouldAutoSubmit && evaluated.otpCode) {
              preJumpClipboardRef.current = currentRaw;
              lastAutoSubmittedOtpRef.current = evaluated.otpCode;
              setOtpInput(evaluated.otpCode);
              clearLoginErrors();
              setClipboardNotice('已自动读取新增的 6 位验证码，正在自动登录…');
              logActionEvent('nas.auth.otp_auto_clipboard', '下载器切回前台识别新增 6 位 OTP 并自动提交');
              if (handleLoginSubmitRef.current) {
                void handleLoginSubmitRef.current({ otpCode: evaluated.otpCode, skipResolve: true });
              }
            }
          } catch {
            // 剪贴板读取失败时静默保持手动输入能力
          }
        })();
      }
    });
    return () => sub.remove();
  }, [checkClipboardForOtp, clearLoginErrors, loginOpen, loginStep, snapshotClipboardBaseline]);

  const openAddModal = useCallback(() => {
    setAddError(null);
    setAddOpen(true);
  }, []);

  const closeAddModal = useCallback(() => {
    Keyboard.dismiss();
    setAddOpen(false);
  }, []);

  // 目录浏览状态
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [folderStack, setFolderStack] = useState<string[]>([]);
  const [folders, setFolders] = useState<NasFolderNode[]>([]);
  const [folderLoading, setFolderLoading] = useState(false);

  // 初始化读取 NAS 配置与钥匙串会话
  useEffect(() => {
    (async () => {
      const [cfg, savedSid, savedPass] = await Promise.all([
        loadNasConfig(),
        getStoredSid('DownloadStation'),
        getStoredPassword(),
      ]);
      let effectiveCfg = cfg;
      if (
        !effectiveCfg.host.trim() &&
        effectiveCfg.connectionMode === 'quickconnect' &&
        effectiveCfg.quickConnectId.trim() &&
        savedSid
      ) {
        try {
          effectiveCfg = await resolveQuickConnectConfig(effectiveCfg);
          await saveNasConfig(effectiveCfg);
        } catch {
          // keep recovered quickConnectId/account for UI
        }
      }
      setConfig(effectiveCfg);
      setConnectionMode(effectiveCfg.connectionMode ?? 'direct');
      setQcIdInput(effectiveCfg.quickConnectId ?? '');
      setHostInput(effectiveCfg.host);
      setPortInput(String(effectiveCfg.port));
      setSchemeInput(effectiveCfg.scheme);
      setAccountInput(effectiveCfg.account);
      if (savedPass) setPasswordInput(savedPass);
      if (savedSid && effectiveCfg.host) {
        setSid(savedSid);
        setMode('nas');
      }
      const trustedDid = await getStoredDeviceIdForConfig(effectiveCfg).catch(() => null);
      setHasTrustedDevice(Boolean(trustedDid));
    })();
  }, []);

  // 接收来自 Safari magnet:// 深链的参数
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
      if (!sid || !config.host) {
        setErrorMsg('尚未登录群晖 NAS，请先点击右上角钥匙图标连接');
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
              const list = await listDownloadTasks(reconnected, sid);
              setTasks(list);
              setErrorMsg(null);
              return;
            }
          } finally {
            qcReresolveInFlightRef.current = false;
          }
        }
        if (err instanceof SynologyApiError && err.isSessionExpired && !silentReloginInFlightRef.current) {
          silentReloginInFlightRef.current = true;
          try {
            const relogin = await trySilentRelogin(config, 'DownloadStation');
            if (relogin.ok) {
              setSid(relogin.sid);
              const list = await listDownloadTasks(config, relogin.sid);
              setTasks(list);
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
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMsg(msg);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [config, enterOtpStep, mode, sid],
  );

  useEffect(() => {
    void refreshTasks(false);
  }, [refreshTasks]);

  useEffect(() => {
    logoutBusyRef.current = logoutBusy;
  }, [logoutBusy]);

  useEffect(() => {
    let active = true;
    const unsub = subscribeNasAuthChanges(() => {
      void getStoredSid('DownloadStation')
        .then((nextSid) => {
          if (!active) return;
          const prevSid = sidRef.current;
          if (!nextSid && prevSid) {
            setSid(null);
            if (!logoutBusyRef.current && modeRef.current === 'nas') {
              setTasks([]);
              setErrorMsg('NAS 会话已在全局设置中退出，请重新登录');
            }
          } else if (nextSid && nextSid !== prevSid) {
            setSid(nextSid);
          }
        })
        .catch(() => {});
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      setIsFocused(true);
      return () => setIsFocused(false);
    }, []),
  );

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      setIsAppActive(nextState === 'active');
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (mode !== 'nas' || !sid || !isFocused || !isAppActive) return;
    const timer = setInterval(() => {
      void refreshTasks(true);
    }, 5000);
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

  const visibleTasks = useMemo(() => {
    if (filter === 'all') return tasks;
    return tasks.filter((t) => t.status === filter);
  }, [filter, tasks]);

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
      'NAS 下载管理'
    );
  }, []);

  const refreshTrustStatus = useCallback(
    async (
      rawMode: 'direct' | 'quickconnect',
      rawQcId: string,
      rawHost: string,
      rawPort: string,
      rawScheme: 'https' | 'http',
      rawAccount: string,
    ) => {
      const cleanAcc = rawAccount.trim();
      if (rawMode === 'quickconnect') {
        const qcId = normalizeQuickConnectId(rawQcId);
        const did =
          qcId && cleanAcc
            ? await getStoredDeviceIdForConfig({
                ...DEFAULT_NAS_CONFIG,
                connectionMode: 'quickconnect',
                quickConnectId: qcId,
                account: cleanAcc,
              })
            : null;
        setHasTrustedDevice(Boolean(did));
        setPinnedFingerprint(null);
        return;
      }
      const fallbackPort = Number(rawPort) || (rawScheme === 'https' ? 5001 : 5000);
      const normalized = normalizeNasServerEndpoint(rawHost, rawScheme, fallbackPort);
      if (!normalized.host) {
        setPinnedFingerprint(null);
        setHasTrustedDevice(false);
        return;
      }
      const [fp, did] = await Promise.all([
        normalized.scheme === 'https'
          ? getPinnedCertFingerprint(normalized.host, normalized.port)
          : Promise.resolve(null),
        cleanAcc
          ? getStoredDeviceIdForConfig({
              ...DEFAULT_NAS_CONFIG,
              connectionMode: 'direct',
              host: normalized.host,
              port: normalized.port,
              scheme: normalized.scheme,
              account: cleanAcc,
            })
          : Promise.resolve(null),
      ]);
      setPinnedFingerprint(fp);
      setHasTrustedDevice(Boolean(did));
    },
    [],
  );

  useEffect(() => {
    if (!loginOpen) return;
    void refreshTrustStatus(
      connectionMode,
      qcIdInput,
      hostInput,
      portInput,
      schemeInput,
      accountInput,
    );
  }, [accountInput, connectionMode, hostInput, loginOpen, portInput, qcIdInput, refreshTrustStatus, schemeInput]);

  const suspiciousHostHint = useMemo(
    () => detectSuspiciousNasHost(hostInput, accountInput),
    [accountInput, hostInput],
  );

  const canOfferQuickConnectSwitch = useMemo(
    () => connectionMode === 'direct' && looksLikeQuickConnectInput(hostInput),
    [connectionMode, hostInput],
  );

  const loginEndpointSummary = useMemo(() => {
    if (connectionMode === 'quickconnect' && resolvedQcCfgRef.current) {
      const r = resolvedQcCfgRef.current;
      return `QC: ${r.quickConnectId}（${formatQuickConnectRouteLabel(r.resolvedRoute)}） · ${accountInput.trim()}`;
    }
    const fallbackPort = Number(portInput) || (schemeInput === 'https' ? 5001 : 5000);
    const normalized = normalizeNasServerEndpoint(hostInput, schemeInput, fallbackPort);
    return `${normalized.scheme}://${normalized.host}:${normalized.port} · ${accountInput.trim()}`;
  }, [accountInput, connectionMode, hostInput, portInput, schemeInput]);

  const handleOpenSecureSignIn = async () => {
    setSecureSignInNotice(null);
    await snapshotClipboardBaseline();
    logActionEvent('nas.auth.launch_secure_signin', '从下载器点击拉起 Secure SignIn', {
      meta: { platform: Platform.OS, module: 'DownloadStation' },
    });
    const res = await launchSynologySecureSignIn();
    if (!res.ok) {
      setSecureSignInNotice(res.message ?? '未能拉起群晖 Secure SignIn');
    }
  };

  const handlePasteOtpFromClipboard = async () => {
    try {
      const text = await Clipboard.getStringAsync();
      const extracted = extractOtpFromClipboard(text);
      if (extracted) {
        setOtpInput(extracted);
        clearLoginErrors();
        setClipboardNotice('已从剪贴板填入 6 位验证码，点击下方验证');
      } else {
        setClipboardNotice('剪贴板中未识别到 6 位数字验证码，请先在 Secure SignIn 复制验证码');
      }
    } catch {
      setClipboardNotice('无法读取剪贴板，请手动输入 6 位验证码');
    }
  };

  const handleLoginSubmit = async (override?: {
    scheme?: 'https' | 'http';
    port?: number;
    otpCode?: string;
    skipResolve?: boolean;
  }) => {
    Keyboard.dismiss();
    const cleanAcc = accountInput.trim();
    const effectiveOtp =
      override?.otpCode !== undefined
        ? sanitizeOtpCode(override.otpCode)
        : loginStep === 'otp'
          ? sanitizeOtpCode(otpInput)
          : '';
    if (loginStep === 'otp' && override?.otpCode === undefined && effectiveOtp.length !== 6) {
      setLoginError('请输入或粘贴完整的 6 位数字验证码');
      return;
    }

    let nextCfg: NasServerConfig;
    if (connectionMode === 'quickconnect') {
      const qcId = normalizeQuickConnectId(qcIdInput);
      if (!qcId || !cleanAcc || !passwordInput) {
        const msg = '请填写 QuickConnect ID、账号和密码';
        setPendingCertTrust(null);
        clearLoginErrors();
        setLoginError(msg);
        setErrorMsg(msg);
        return;
      }
      setQcIdInput(qcId);
      setAuthBusy(true);
      clearLoginErrors();
      setPendingCertTrust(null);
      setErrorMsg(null);
      try {
        if (
          override?.skipResolve &&
          resolvedQcCfgRef.current &&
          resolvedQcCfgRef.current.quickConnectId === qcId
        ) {
          nextCfg = { ...resolvedQcCfgRef.current, account: cleanAcc };
        } else if (
          loginStep === 'otp' &&
          resolvedQcCfgRef.current &&
          resolvedQcCfgRef.current.quickConnectId === qcId
        ) {
          nextCfg = { ...resolvedQcCfgRef.current, account: cleanAcc };
        } else {
          setResolvingStage('正在查询 QuickConnect 目录服务器...');
          nextCfg = await resolveQuickConnectConfig(
            {
              ...config,
              connectionMode: 'quickconnect',
              quickConnectId: qcId,
              account: cleanAcc,
            },
            (stage) => setResolvingStage(stage),
          );
          resolvedQcCfgRef.current = nextCfg;
          setSchemeInput(nextCfg.scheme);
          setHostInput(nextCfg.host);
          setPortInput(String(nextCfg.port));
        }
        setResolvingStage('正在验证账号...');
      } catch (resolveErr) {
        const msg = resolveErr instanceof Error ? resolveErr.message : String(resolveErr);
        setResolvingStage(null);
        setAuthBusy(false);
        setLoginError(msg);
        setErrorMsg(msg);
        return;
      }
    } else {
      const targetScheme = override?.scheme ?? schemeInput;
      const fallbackPort =
        override?.port ?? (Number(portInput) || (targetScheme === 'https' ? 5001 : 5000));
      const normalized = normalizeNasServerEndpoint(hostInput, targetScheme, fallbackPort);
      const effectiveScheme = override?.scheme ?? normalized.scheme;
      const effectivePort = override?.port ?? normalized.port;
      if (!normalized.host || !cleanAcc || !passwordInput) {
        const msg = '请填写 NAS 地址、账号和密码';
        setPendingCertTrust(null);
        clearLoginErrors();
        setLoginError(msg);
        setErrorMsg(msg);
        return;
      }
      setSchemeInput(effectiveScheme);
      setHostInput(normalized.host);
      setPortInput(String(effectivePort));
      setAuthBusy(true);
      clearLoginErrors();
      setPendingCertTrust(null);
      setErrorMsg(null);
      nextCfg = {
        ...config,
        connectionMode: 'direct',
        quickConnectId: '',
        resolvedRoute: undefined,
        scheme: effectiveScheme,
        host: normalized.host,
        port: effectivePort,
        account: cleanAcc,
      };
    }

    try {
      const res = await loginSynologySession(nextCfg, passwordInput, 'DownloadStation', {
        otpCode: effectiveOtp || undefined,
        rememberDevice,
      });
      setConfig(nextCfg);
      setSid(res.sid);
      setHasTrustedDevice(res.deviceTrusted);
      setMode('nas');
      setOtpInput('');
      setLoginStep('credentials');
      setResolvingStage(null);
      setOtpRequiredNotice(null);
      setClipboardNotice(null);
      setShowPassword(false);
      clearLoginErrors();
      setPendingCertTrust(null);
      setLoginOpen(false);
    } catch (err) {
      if (err instanceof SynologyTlsUntrustedError) {
        setLoginStep('credentials');
        setPendingCertTrust(err);
        setLoginError(err.message);
        setErrorMsg(err.message);
      } else if (err instanceof SynologyTwoFactorRequiredError) {
        setHasTrustedDevice(false);
        enterOtpStep(err.message);
      } else if (err instanceof SynologyOtpInvalidError) {
        setLoginStep('otp');
        setLoginError(err.message);
        setErrorMsg(err.message);
      } else if (err instanceof SynologyApiError && err.code === 400) {
        setLoginStep('credentials');
        setLoginError(err.message);
        setErrorMsg(err.message);
      } else if (err instanceof SynologyNetworkError) {
        const hostPrefix =
          connectionMode === 'direct' ? detectSuspiciousNasHost(nextCfg.host, cleanAcc) : null;
        const msg = hostPrefix ? `${hostPrefix}\n\n${err.message}` : err.message;
        setPendingCertTrust(null);
        setLoginError(msg);
        setLoginErrorDetail(err.diagnosticDetail);
        setLoginCanSwitchHttp(connectionMode === 'direct' && err.canSwitchToHttp);
        setErrorMsg(err.message);
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        setPendingCertTrust(null);
        setLoginError(msg);
        setLoginCanSwitchHttp(
          connectionMode === 'direct' &&
            nextCfg.scheme === 'https' &&
            classifyNasNetworkError({ errorMessage: msg, scheme: nextCfg.scheme }).canSwitchToHttp,
        );
        setErrorMsg(msg);
      }
    } finally {
      setResolvingStage(null);
      setAuthBusy(false);
    }
  };

  const handleTrustCertAndLogin = async () => {
    if (!pendingCertTrust) return;
    await pinCertFingerprint(
      pendingCertTrust.host,
      pendingCertTrust.port,
      pendingCertTrust.fingerprint,
    );
    setPinnedFingerprint(pendingCertTrust.fingerprint);
    setPendingCertTrust(null);
    await handleLoginSubmit({ otpCode: '', skipResolve: true });
  };

  const handleSwitchHttpAndLogin = async () => {
    const nextPort = portInput === '5001' || !portInput.trim() ? 5000 : Number(portInput) || 5000;
    setConnectionMode('direct');
    setSchemeInput('http');
    setPortInput(String(nextPort));
    setPendingCertTrust(null);
    await handleLoginSubmit({ scheme: 'http', port: nextPort, otpCode: '' });
  };

  const handleClearPinnedCert = async () => {
    const fallbackPort = Number(portInput) || (schemeInput === 'https' ? 5001 : 5000);
    const normalized = normalizeNasServerEndpoint(hostInput, schemeInput, fallbackPort);
    if (!normalized.host) return;
    await clearPinnedCertFingerprint(normalized.host, normalized.port);
    setPinnedFingerprint(null);
  };

  const handleClearTrustedDevice = async () => {
    const cleanAcc = accountInput.trim();
    if (!cleanAcc) return;
    if (connectionMode === 'quickconnect') {
      const qcId = normalizeQuickConnectId(qcIdInput);
      if (!qcId) return;
      await clearStoredDeviceIdForConfig({
        ...DEFAULT_NAS_CONFIG,
        connectionMode: 'quickconnect',
        quickConnectId: qcId,
        account: cleanAcc,
      });
    } else {
      const fallbackPort = Number(portInput) || (schemeInput === 'https' ? 5001 : 5000);
      const normalized = normalizeNasServerEndpoint(hostInput, schemeInput, fallbackPort);
      if (!normalized.host) return;
      await clearStoredDeviceIdForConfig({
        ...DEFAULT_NAS_CONFIG,
        connectionMode: 'direct',
        scheme: normalized.scheme,
        host: normalized.host,
        port: normalized.port,
        account: cleanAcc,
      });
    }
    setHasTrustedDevice(false);
  };

  const handleOtpSubmit = () => {
    Keyboard.dismiss();
    const hasEndpoint =
      connectionMode === 'quickconnect' ? Boolean(qcIdInput.trim()) : Boolean(hostInput.trim());
    if (!authBusy && hasEndpoint && accountInput.trim() && passwordInput) {
      void handleLoginSubmit();
    }
  };

  handleLoginSubmitRef.current = handleLoginSubmit;

  const canQuickNasLogin = useMemo(() => {
    const hasEndpoint =
      connectionMode === 'quickconnect' ? Boolean(qcIdInput.trim()) : Boolean(hostInput.trim());
    return Boolean(hasEndpoint && accountInput.trim() && passwordInput);
  }, [accountInput, connectionMode, hostInput, qcIdInput, passwordInput]);

  const handleQuickNasLogin = useCallback(() => {
    if (authBusy) return;
    openLoginModal();
    void handleLoginSubmitRef.current?.({ otpCode: '' });
  }, [authBusy, openLoginModal]);

  const handleConfirmLogout = useCallback(async () => {
    if (logoutBusy) return;
    Keyboard.dismiss();
    setLogoutBusy(true);
    try {
      await logoutSynologySession(config, 'DownloadStation', {
        sid,
        clearDeviceTrust: logoutClearDeviceTrust,
        clearImageCache: true,
      });
      setSid(null);
      if (logoutClearDeviceTrust) {
        setHasTrustedDevice(false);
      }
      setTasks([]);
      setErrorMsg(null);
      setLogoutModalOpen(false);
      setLoginOpen(false);
    } finally {
      setLogoutBusy(false);
    }
  }, [config, logoutBusy, logoutClearDeviceTrust, sid]);

  const nasSessionConnectionLabel = useMemo(() => {
    if (config.connectionMode === 'quickconnect' && config.quickConnectId) {
      return `QC: ${config.quickConnectId} · ${formatQuickConnectRouteLabel(config.resolvedRoute)}`;
    }
    if (config.host) {
      return `${config.scheme.toUpperCase()} · ${config.host}:${config.port}`;
    }
    if (connectionMode === 'quickconnect' && qcIdInput.trim()) {
      return `QC: ${normalizeQuickConnectId(qcIdInput) || qcIdInput.trim()}`;
    }
    return hostInput.trim() ? `${schemeInput.toUpperCase()} · ${hostInput.trim()}:${portInput || '5001'}` : '未配置连接';
  }, [
    config.connectionMode,
    config.host,
    config.port,
    config.quickConnectId,
    config.resolvedRoute,
    config.scheme,
    connectionMode,
    hostInput,
    portInput,
    qcIdInput,
    schemeInput,
  ]);

  const handleTaskAction = async (
    task: DownloadTaskItem,
    action: 'pause' | 'resume' | 'delete',
  ) => {
    if (mode === 'demo') {
      setTasks((prev) => {
        if (action === 'delete') return prev.filter((t) => t.id !== task.id);
        return prev.map((t) =>
          t.id === task.id
            ? {
                ...t,
                status: action === 'pause' ? 'paused' : 'downloading',
                speedDownload: action === 'pause' ? 0 : 12_500_000,
              }
            : t,
        );
      });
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
  };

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

  const openFolderPicker = async () => {
    Keyboard.dismiss();
    if (mode === 'demo' || !sid) {
      setFolders([
        { name: 'downloads', path: '/downloads', isShare: true },
        { name: 'video', path: '/video', isShare: true },
        { name: 'music', path: '/music', isShare: true },
      ]);
      setFolderStack([]);
      setFolderModalOpen(true);
      return;
    }
    setFolderModalOpen(true);
    setFolderStack([]);
    setFolderLoading(true);
    try {
      setFolders(await listNasShares(config, sid));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setFolderLoading(false);
    }
  };

  const enterFolder = async (folder: NasFolderNode) => {
    if (mode === 'demo' || !sid) {
      setDestInput(folder.path.replace(/^\/+/, ''));
      setFolderModalOpen(false);
      return;
    }
    setFolderStack((prev) => [...prev, folder.path]);
    setFolderLoading(true);
    try {
      setFolders(await listNasSubfolders(config, sid, folder.path));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setFolderLoading(false);
    }
  };

  const handleCreateTask = async () => {
    Keyboard.dismiss();
    if (!uriInput.trim() && !pickedFile) {
      const msg = '请输入磁力/HTTP 链接或选择一个 .torrent 文件';
      setAddError(msg);
      setErrorMsg(msg);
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
      openLoginModal();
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

  const handleDestSubmit = () => {
    Keyboard.dismiss();
    if (!addBusy && (uriInput.trim() || pickedFile)) {
      void handleCreateTask();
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
  const effectiveTaskListWidth =
    taskListWidth > 0 ? taskListWidth : fallbackTaskListWidth;
  const expandedTaskCardWidth = layout.isExpanded
    ? Math.max(0, Math.floor((effectiveTaskListWidth - 12) / 2))
    : undefined;

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenHeader
        title="NAS 下载管理"
        onBack={() => router.back()}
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
              onPress={openLoginModal}
              style={({ pressed }) => [styles.headerBtn, pressed && styles.pressed]}
              hitSlop={HEADER_BTN_HIT_SLOP}
              accessibilityRole="button"
              accessibilityLabel={sid ? 'NAS 连接设置（已连接）' : '连接群晖 NAS'}
            >
              <Ionicons
                name={sid ? 'key' : 'key-outline'}
                size={18}
                color={sid ? AppTheme.success : AppTheme.textSecondary}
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
        {/* 数据源模式切换 */}
        <View style={styles.modeBar}>
          {[
            { id: 'nas' as const, label: '群晖 NAS 实连' },
            { id: 'demo' as const, label: '演示预览' },
          ].map((m) => (
            <Pressable
              key={m.id}
              onPress={() => {
                logActionEvent('ds.mode.switch', `切换下载器模式：${mode} -> ${m.id}`, {
                  meta: { from: mode, to: m.id },
                });
                setMode(m.id);
              }}
              hitSlop={COMPACT_BTN_HIT_SLOP}
              accessibilityRole="tab"
              accessibilityState={{ selected: mode === m.id }}
              style={({ pressed }) => [
                styles.modeBtn,
                mode === m.id && styles.modeBtnActive,
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.modeText, mode === m.id && styles.modeTextActive]}>{m.label}</Text>
            </Pressable>
          ))}
        </View>

        {mode === 'nas' && (
          <NasSessionStatusBar
            connected={Boolean(sid && config.host)}
            account={config.account || accountInput}
            connectionLabel={nasSessionConnectionLabel}
            scopeOrStatusLabel={
              sid
                ? `Download Station 在线 · 活跃 ${activeCount} / 共 ${tasks.length} 项`
                : '尚未建立会话'
            }
            deviceTrusted={hasTrustedDevice}
            canQuickLogin={canQuickNasLogin}
            busy={authBusy}
            accentColor={AppTheme.accent}
            accentTextColor="#fff"
            onPressQuickLogin={handleQuickNasLogin}
            onPressSettings={openLoginModal}
            onPressLogout={() => {
              setLogoutClearDeviceTrust(true);
              setLogoutModalOpen(true);
            }}
          />
        )}

        {errorMsg && (
          <View style={styles.errorBanner}>
            <Ionicons name="alert-circle" size={16} color={AppTheme.danger} />
            <Text style={styles.errorText}>{errorMsg}</Text>
            {!floatingDebugEnabled && (
              <>
                <Pressable
                  onPress={() => void copyDiagnosticReportToClipboard()}
                  hitSlop={COMPACT_BTN_HIT_SLOP}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.diagGhostBtn, pressed && styles.pressed]}
                >
                  <Text style={styles.diagGhostText}>复制诊断</Text>
                </Pressable>
                <Pressable
                  onPress={() => void exportDiagnosticLogFile()}
                  hitSlop={COMPACT_BTN_HIT_SLOP}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.diagExportBtn, pressed && styles.pressed]}
                >
                  <Text style={styles.diagExportText}>导出日志</Text>
                </Pressable>
              </>
            )}
          </View>
        )}

        {/* 速率总览 Hero 卡 */}
        <View style={styles.heroCard}>
          <View style={styles.heroTop}>
            <Text style={styles.heroLabel}>
              {mode === 'demo'
                ? '演示队列'
                : config.connectionMode === 'quickconnect' && config.quickConnectId
                  ? `${config.quickConnectId} · ${formatQuickConnectRouteLabel(config.resolvedRoute)}`
                  : config.host || '未连接 NAS'}
            </Text>
            <Pressable
              onPress={() => void refreshTasks(false)}
              hitSlop={computeMinTouchHitSlop(20, 20)}
              accessibilityRole="button"
              accessibilityLabel="刷新下载任务"
              style={({ pressed }) => [styles.heroRefreshBtn, pressed && styles.pressed]}
            >
              {loading ? (
                <ActivityIndicator size="small" color={AppTheme.accent} />
              ) : (
                <Ionicons name="refresh" size={16} color={AppTheme.textSecondary} />
              )}
            </Pressable>
          </View>
          <View style={styles.speedRow}>
            <View style={styles.speedCol}>
              <Text style={styles.speedCaption}>总下行</Text>
              <Text style={[styles.speedVal, { color: AppTheme.success }]}>
                ↓ {formatSpeedBps(totalDown)}
              </Text>
            </View>
            <View style={styles.speedCol}>
              <Text style={styles.speedCaption}>总上行</Text>
              <Text style={[styles.speedVal, { color: AppTheme.accent }]}>
                ↑ {formatSpeedBps(totalUp)}
              </Text>
            </View>
            <View style={styles.speedCol}>
              <Text style={styles.speedCaption}>活跃 / 总数</Text>
              <Text style={styles.speedVal}>
                {activeCount} / {tasks.length}
              </Text>
            </View>
          </View>
        </View>

        {/* 状态筛选胶囊 */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
          {FILTERS.map((f) => {
            const active = filter === f.key;
            return (
              <Pressable
                key={f.key}
                onPress={() => setFilter(f.key)}
                hitSlop={CHIP_HIT_SLOP}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={({ pressed }) => [
                  styles.filterPill,
                  active && styles.filterActive,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.filterText, active && styles.filterTextActive]}>{f.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>

        <SectionHeader title={`任务列表 (${visibleTasks.length})`} />

        <View
          style={[styles.taskList, layout.isExpanded && styles.taskGridExpanded]}
          onLayout={handleTaskListLayout}
        >
        {visibleTasks.map((task) => {
          const meta = STATUS_META[task.status] ?? { label: task.status, color: AppTheme.textSecondary };
          const isPaused = task.status === 'paused';
          return (
            <View
              key={task.id}
              style={[
                styles.taskCard,
                expandedTaskCardWidth !== undefined && expandedTaskCardWidth > 0
                  ? { width: expandedTaskCardWidth }
                  : undefined,
              ]}
            >
              <View style={styles.taskTop}>
                <View style={[styles.statusDot, { backgroundColor: meta.color }]} />
                <Text style={styles.taskTitle} numberOfLines={2}>
                  {task.title}
                </Text>
              </View>

              <View style={styles.progressTrack}>
                <View
                  style={[
                    styles.progressFill,
                    { width: `${task.progress * 100}%`, backgroundColor: meta.color },
                  ]}
                />
              </View>

              <View style={styles.taskMetaRow}>
                <Text style={styles.taskMeta}>
                  {meta.label} · {(task.progress * 100).toFixed(1)}% · {formatBytes(task.size)}
                </Text>
                <Text style={styles.taskMeta}>
                  {task.speedDownload > 0
                    ? `↓ ${formatSpeedBps(task.speedDownload)} · ${formatEta(task.etaSeconds)}`
                    : task.speedUpload > 0
                      ? `↑ ${formatSpeedBps(task.speedUpload)}`
                      : task.destination || '默认目录'}
                </Text>
              </View>

              <View style={styles.taskActions}>
                <Pressable
                  onPress={() => void handleTaskAction(task, isPaused ? 'resume' : 'pause')}
                  hitSlop={CHIP_HIT_SLOP}
                  accessibilityRole="button"
                  accessibilityLabel={isPaused ? '继续下载任务' : '暂停下载任务'}
                  style={({ pressed }) => [styles.actionChip, pressed && styles.pressed]}
                >
                  <Ionicons
                    name={isPaused ? 'play' : 'pause'}
                    size={13}
                    color={AppTheme.textPrimary}
                  />
                  <Text style={styles.actionChipText}>{isPaused ? '继续' : '暂停'}</Text>
                </Pressable>
                <Pressable
                  onPress={() => void handleTaskAction(task, 'delete')}
                  hitSlop={CHIP_HIT_SLOP}
                  accessibilityRole="button"
                  accessibilityLabel="移除下载任务"
                  style={({ pressed }) => [
                    styles.actionChip,
                    { borderColor: AppTheme.stop },
                    pressed && styles.pressed,
                  ]}
                >
                  <Ionicons name="trash-outline" size={13} color={AppTheme.danger} />
                  <Text style={[styles.actionChipText, { color: AppTheme.danger }]}>移除</Text>
                </Pressable>
              </View>
            </View>
          );
        })}
        </View>

        {visibleTasks.length === 0 && (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyText}>当前筛选条件下暂无下载任务</Text>
          </View>
        )}
        </ResponsiveContainer>
      </ScrollView>

      {/* NAS 登录弹窗 */}
      <Modal visible={loginOpen} transparent animationType="slide" onRequestClose={closeLoginModal}>
        <View style={styles.modalBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={Keyboard.dismiss}
            accessible={false}
          />
          <KeyboardAvoidingView
            style={styles.modalKav}
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            pointerEvents="box-none"
          >
            <View
              style={[
                styles.modalCardWrap,
                {
                  paddingTop: Math.max(insets.top + 12, 20),
                  paddingBottom: Math.max(insets.bottom + 12, 20),
                },
              ]}
              pointerEvents="box-none"
            >
              <View style={[styles.modalCard, { maxWidth: layout.modalMaxWidth }]}>
                <View style={styles.modalHeader}>
                  <Text style={styles.modalTitle}>连接群晖 NAS</Text>
                  <View style={styles.modalHeaderActions}>
                    <Pressable
                      onPress={Keyboard.dismiss}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel="收起键盘"
                      style={({ pressed }) => [styles.dismissKbBtn, pressed && { opacity: 0.72 }]}
                    >
                      <Ionicons name="chevron-down" size={14} color={AppTheme.textSecondary} />
                      <Text style={styles.dismissKbText}>收起键盘</Text>
                    </Pressable>
                    <Pressable
                      onPress={closeLoginModal}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel="关闭弹窗"
                      style={({ pressed }) => [styles.modalCloseBtn, pressed && { opacity: 0.72 }]}
                    >
                      <Ionicons name="close" size={18} color={AppTheme.textSecondary} />
                    </Pressable>
                  </View>
                </View>

                <ScrollView
                  ref={loginScrollRef}
                  style={styles.modalScroll}
                  contentContainerStyle={styles.modalScrollContent}
                  keyboardShouldPersistTaps="handled"
                  keyboardDismissMode="on-drag"
                  showsVerticalScrollIndicator={false}
                >
                  <Text style={styles.modalHint}>
                    凭据仅加密存放在本机原生钥匙串，与相册审片模块共享连接配置。
                  </Text>
                  {loginStep === 'otp' ? (
                    <NasOtpStepSection
                      endpointSummary={loginEndpointSummary}
                      noticeText={otpRequiredNotice}
                      otpValue={otpInput}
                      onChangeOtp={(text) => {
                        setOtpInput(sanitizeOtpCode(text));
                        clearLoginErrors();
                        setClipboardNotice(null);
                      }}
                      otpInputRef={otpInputRef}
                      inputAccessoryViewID={iosAccessoryId(NAS_LOGIN_ACCESSORY_IDS.otp)}
                      onFocusOtp={() => {
                        setTimeout(() => loginScrollRef.current?.scrollToEnd({ animated: true }), 120);
                      }}
                      onSubmitOtp={handleOtpSubmit}
                      clipboardHasContent={clipboardHasContent}
                      clipboardNotice={clipboardNotice}
                      onPasteFromClipboard={() => void handlePasteOtpFromClipboard()}
                      onOpenSecureSignIn={() => void handleOpenSecureSignIn()}
                      secureSignInNotice={secureSignInNotice}
                      rememberDevice={rememberDevice}
                      onToggleRememberDevice={() => setRememberDevice((v) => !v)}
                      errorMessage={loginError}
                      diagnosticDetail={loginErrorDetail}
                      busy={authBusy}
                      submitLabel="验证并登录"
                      onBack={() => {
                        setLoginStep('credentials');
                        clearLoginErrors();
                        setClipboardNotice(null);
                      }}
                    />
                  ) : (
                    <>
                      <View style={styles.segRow}>
                        {[
                          { id: 'quickconnect' as const, label: 'QuickConnect' },
                          { id: 'direct' as const, label: '直连 IP / 域名' },
                        ].map((m) => (
                          <Pressable
                            key={m.id}
                            onPress={() => {
                              setConnectionMode(m.id);
                              clearLoginErrors();
                              setPendingCertTrust(null);
                            }}
                            hitSlop={COMPACT_BTN_HIT_SLOP}
                            accessibilityRole="tab"
                            accessibilityState={{ selected: connectionMode === m.id }}
                            style={({ pressed }) => [
                              styles.segBtn,
                              connectionMode === m.id && styles.segActive,
                              pressed && styles.pressed,
                            ]}
                          >
                            <Text style={[styles.segText, connectionMode === m.id && styles.segTextActive]}>
                              {m.label}
                            </Text>
                          </Pressable>
                        ))}
                      </View>

                      {connectionMode === 'quickconnect' ? (
                        <View style={styles.fieldGroup}>
                          <Text style={styles.fieldLabel}>QuickConnect ID</Text>
                          <TextInput
                            ref={qcIdInputRef}
                            value={qcIdInput}
                            onChangeText={(text) => {
                              setQcIdInput(text);
                              clearLoginErrors();
                              setPendingCertTrust(null);
                            }}
                            placeholder="如 my-nas 或 https://quickconnect.to/my-nas"
                            placeholderTextColor={AppTheme.textSecondary}
                            autoCapitalize="none"
                            autoCorrect={false}
                            spellCheck={false}
                            textContentType="none"
                            autoComplete="off"
                            importantForAutofill="no"
                            returnKeyType="next"
                            submitBehavior="submit"
                            inputAccessoryViewID={iosAccessoryId(NAS_LOGIN_ACCESSORY_IDS.qcId)}
                            onSubmitEditing={() => accountInputRef.current?.focus()}
                            style={styles.input}
                          />
                          <Text style={styles.modalHint}>
                            在家自动优先局域网高速直连，外出自动切换群晖中继。
                          </Text>
                        </View>
                      ) : (
                        <>
                          <View style={styles.segRow}>
                            {(['https', 'http'] as const).map((s) => (
                              <Pressable
                                key={s}
                                onPress={() => {
                                  setSchemeInput(s);
                                  clearLoginErrors();
                                  setPendingCertTrust(null);
                                  if (portInput === '5001' || portInput === '5000') {
                                    setPortInput(s === 'https' ? '5001' : '5000');
                                  }
                                }}
                                hitSlop={COMPACT_BTN_HIT_SLOP}
                                accessibilityRole="tab"
                                accessibilityState={{ selected: schemeInput === s }}
                                style={({ pressed }) => [
                                  styles.segBtn,
                                  schemeInput === s && styles.segActive,
                                  pressed && styles.pressed,
                                ]}
                              >
                                <Text style={[styles.segText, schemeInput === s && styles.segTextActive]}>
                                  {s.toUpperCase()}
                                </Text>
                              </Pressable>
                            ))}
                          </View>

                          <View style={styles.fieldGroup}>
                            <Text style={styles.fieldLabel}>NAS 地址（局域网 IP 或域名）</Text>
                            <TextInput
                              ref={hostInputRef}
                              value={hostInput}
                              onChangeText={(text) => {
                                setHostInput(text);
                                clearLoginErrors();
                                setPendingCertTrust(null);
                              }}
                              placeholder="如 192.168.1.10 或 nas.local（勿填账号）"
                              placeholderTextColor={AppTheme.textSecondary}
                              autoCapitalize="none"
                              autoCorrect={false}
                              spellCheck={false}
                              keyboardType="url"
                              textContentType="none"
                              autoComplete="off"
                              importantForAutofill="no"
                              returnKeyType="next"
                              submitBehavior="submit"
                              inputAccessoryViewID={iosAccessoryId(NAS_LOGIN_ACCESSORY_IDS.host)}
                              onSubmitEditing={() => portInputRef.current?.focus()}
                              style={styles.input}
                            />
                            {suspiciousHostHint && (
                              <View style={styles.hostWarnBoxCol}>
                                <View style={styles.hostWarnRow}>
                                  <Ionicons name="warning-outline" size={14} color={AppTheme.accentWarm} />
                                  <Text style={styles.hostWarnText}>{suspiciousHostHint}</Text>
                                </View>
                                {canOfferQuickConnectSwitch && (
                                  <Pressable
                                    onPress={() => {
                                      const parsedId = normalizeQuickConnectId(hostInput);
                                      if (parsedId) setQcIdInput(parsedId);
                                      setConnectionMode('quickconnect');
                                      clearLoginErrors();
                                      setPendingCertTrust(null);
                                    }}
                                    hitSlop={COMPACT_BTN_HIT_SLOP}
                                    accessibilityRole="button"
                                    style={({ pressed }) => [
                                      styles.inlineActionBtn,
                                      pressed && styles.pressed,
                                    ]}
                                  >
                                    <Text style={styles.inlineActionBtnText}>改用 QuickConnect 模式登录</Text>
                                  </Pressable>
                                )}
                              </View>
                            )}
                          </View>

                          <View style={styles.fieldGroup}>
                            <Text style={styles.fieldLabel}>端口</Text>
                            <TextInput
                              ref={portInputRef}
                              value={portInput}
                              onChangeText={(text) => {
                                setPortInput(text);
                                clearLoginErrors();
                                setPendingCertTrust(null);
                              }}
                              placeholder={schemeInput === 'https' ? '5001' : '5000'}
                              placeholderTextColor={AppTheme.textSecondary}
                              keyboardType="number-pad"
                              textContentType="none"
                              autoComplete="off"
                              importantForAutofill="no"
                              returnKeyType="next"
                              submitBehavior="submit"
                              inputAccessoryViewID={iosAccessoryId(NAS_LOGIN_ACCESSORY_IDS.port)}
                              onSubmitEditing={() => accountInputRef.current?.focus()}
                              style={styles.input}
                            />
                          </View>
                        </>
                      )}

                      <View style={styles.fieldGroup}>
                        <Text style={styles.fieldLabel}>DSM 账号</Text>
                        <TextInput
                          ref={accountInputRef}
                          value={accountInput}
                          onChangeText={(text) => {
                            setAccountInput(text);
                            clearLoginErrors();
                          }}
                          placeholder="建议使用非管理员专用下载账号"
                          placeholderTextColor={AppTheme.textSecondary}
                          autoCapitalize="none"
                          autoCorrect={false}
                          spellCheck={false}
                          textContentType="username"
                          autoComplete="username"
                          returnKeyType="next"
                          submitBehavior="submit"
                          inputAccessoryViewID={iosAccessoryId(NAS_LOGIN_ACCESSORY_IDS.account)}
                          onSubmitEditing={() => passwordInputRef.current?.focus()}
                          style={styles.input}
                        />
                      </View>

                      <View style={styles.fieldGroup}>
                        <Text style={styles.fieldLabel}>DSM 密码</Text>
                        <NasPasswordInput
                          ref={passwordInputRef}
                          value={passwordInput}
                          onChangeText={(text) => {
                            setPasswordInput(text);
                            clearLoginErrors();
                          }}
                          visible={showPassword}
                          onToggleVisible={() => setShowPassword((v) => !v)}
                          placeholder="请输入 DSM 密码"
                          returnKeyType="done"
                          submitBehavior="blurAndSubmit"
                          inputAccessoryViewID={iosAccessoryId(NAS_LOGIN_ACCESSORY_IDS.password)}
                          onFocus={() => {
                            setTimeout(() => loginScrollRef.current?.scrollToEnd({ animated: true }), 120);
                          }}
                          onSubmitEditing={() => void handleLoginSubmit({ otpCode: '' })}
                        />
                      </View>

                      {pendingCertTrust && (
                        <NasCertTrustCard
                          cert={pendingCertTrust}
                          busy={authBusy}
                          onTrust={() => void handleTrustCertAndLogin()}
                          onSwitchHttp={() => void handleSwitchHttpAndLogin()}
                        />
                      )}

                      {loginError && !pendingCertTrust && (
                        <NasLoginErrorBox
                          message={loginError}
                          diagnosticDetail={loginErrorDetail}
                          showSwitchHttp={loginCanSwitchHttp}
                          busy={authBusy}
                          onSwitchHttp={() => void handleSwitchHttpAndLogin()}
                        />
                      )}
                      <PrimaryButton
                        label={authBusy ? resolvingStage || '正在验证...' : '登录并同步'}
                        onPress={() => void handleLoginSubmit({ otpCode: '' })}
                        disabled={authBusy}
                      />
                      {hasTrustedDevice && (
                        <View style={styles.trustedCertRow}>
                          <Ionicons name="checkmark-circle-outline" size={13} color={AppTheme.success} />
                          <Text style={styles.trustedCertText}>已记住本机可信设备 · 免重复输入 2FA</Text>
                          <Pressable onPress={() => void handleClearTrustedDevice()} hitSlop={6}>
                            <Text style={styles.trustedCertClear}>清除</Text>
                          </Pressable>
                        </View>
                      )}
                      {pinnedFingerprint && schemeInput === 'https' && connectionMode === 'direct' && (
                        <View style={styles.trustedCertRow}>
                          <Ionicons name="shield-checkmark-outline" size={13} color={AppTheme.success} />
                          <Text style={styles.trustedCertText}>已信任当前 NAS 自签名证书</Text>
                          <Pressable onPress={() => void handleClearPinnedCert()} hitSlop={6}>
                            <Text style={styles.trustedCertClear}>清除信任</Text>
                          </Pressable>
                        </View>
                      )}
                    </>
                  )}
                  <View style={styles.modalFooterRow}>
                    {sid && (
                      <Pressable
                        onPress={() => {
                          Keyboard.dismiss();
                          setLogoutClearDeviceTrust(true);
                          setLogoutModalOpen(true);
                        }}
                      >
                        <Text style={{ color: AppTheme.danger, fontSize: 13, fontWeight: '600' }}>退出登录</Text>
                      </Pressable>
                    )}
                    <Pressable onPress={closeLoginModal} style={{ marginLeft: 'auto' }}>
                      <Text style={{ color: AppTheme.textSecondary, fontSize: 13 }}>关闭</Text>
                    </Pressable>
                  </View>
                </ScrollView>
              </View>
            </View>
          </KeyboardAvoidingView>
        </View>
        {loginStep === 'otp' ? (
          <KeyboardDoneAccessory nativeID={NAS_LOGIN_ACCESSORY_IDS.otp} />
        ) : connectionMode === 'quickconnect' ? (
          <>
            <KeyboardDoneAccessory nativeID={NAS_LOGIN_ACCESSORY_IDS.qcId} />
            <KeyboardDoneAccessory nativeID={NAS_LOGIN_ACCESSORY_IDS.account} />
            <KeyboardDoneAccessory nativeID={NAS_LOGIN_ACCESSORY_IDS.password} />
          </>
        ) : (
          <>
            <KeyboardDoneAccessory nativeID={NAS_LOGIN_ACCESSORY_IDS.host} />
            <KeyboardDoneAccessory nativeID={NAS_LOGIN_ACCESSORY_IDS.port} />
            <KeyboardDoneAccessory nativeID={NAS_LOGIN_ACCESSORY_IDS.account} />
            <KeyboardDoneAccessory nativeID={NAS_LOGIN_ACCESSORY_IDS.password} />
          </>
        )}
      </Modal>

      {/* 新建下载弹窗 */}
      <Modal visible={addOpen} transparent animationType="slide" onRequestClose={closeAddModal}>
        <View style={styles.modalBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={Keyboard.dismiss}
            accessible={false}
          />
          <KeyboardAvoidingView
            style={styles.modalKav}
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            pointerEvents="box-none"
          >
            <View
              style={[
                styles.modalCardWrap,
                {
                  paddingTop: Math.max(insets.top + 12, 20),
                  paddingBottom: Math.max(insets.bottom + 12, 20),
                },
              ]}
              pointerEvents="box-none"
            >
              <View style={[styles.modalCard, { maxWidth: layout.modalMaxWidth }]}>
                <View style={styles.modalHeader}>
                  <Text style={styles.modalTitle}>新建下载任务</Text>
                  <View style={styles.modalHeaderActions}>
                    <Pressable
                      onPress={Keyboard.dismiss}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel="收起键盘"
                      style={({ pressed }) => [styles.dismissKbBtn, pressed && { opacity: 0.72 }]}
                    >
                      <Ionicons name="chevron-down" size={14} color={AppTheme.textSecondary} />
                      <Text style={styles.dismissKbText}>收起键盘</Text>
                    </Pressable>
                    <Pressable
                      onPress={closeAddModal}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel="关闭弹窗"
                      style={({ pressed }) => [styles.modalCloseBtn, pressed && { opacity: 0.72 }]}
                    >
                      <Ionicons name="close" size={18} color={AppTheme.textSecondary} />
                    </Pressable>
                  </View>
                </View>

                <ScrollView
                  ref={addScrollRef}
                  style={styles.modalScroll}
                  contentContainerStyle={styles.modalScrollContent}
                  keyboardShouldPersistTaps="handled"
                  keyboardDismissMode="on-drag"
                  showsVerticalScrollIndicator={false}
                >
                  <View style={styles.quickBtnRow}>
                    <Pressable
                      onPress={() => void handlePasteClipboard()}
                      hitSlop={COMPACT_BTN_HIT_SLOP}
                      accessibilityRole="button"
                      style={({ pressed }) => [styles.secondaryBtn, pressed && styles.pressed]}
                    >
                      <Ionicons name="clipboard-outline" size={14} color={AppTheme.accent} />
                      <Text style={styles.secondaryText}>粘贴剪贴板链接</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void handlePickTorrent()}
                      hitSlop={COMPACT_BTN_HIT_SLOP}
                      accessibilityRole="button"
                      style={({ pressed }) => [styles.secondaryBtn, pressed && styles.pressed]}
                    >
                      <Ionicons name="document-attach-outline" size={14} color={AppTheme.accentWarm} />
                      <Text style={styles.secondaryText}>选择 .torrent 文件</Text>
                    </Pressable>
                  </View>

                  {pickedFile ? (
                    <View style={styles.pickedBox}>
                      <Text style={styles.pickedName} numberOfLines={1}>
                        种子文件：{pickedFile.name}
                      </Text>
                      <Pressable onPress={() => setPickedFile(null)}>
                        <Ionicons name="close-circle" size={18} color={AppTheme.textSecondary} />
                      </Pressable>
                    </View>
                  ) : (
                    <TextInput
                      ref={uriInputRef}
                      value={uriInput}
                      onChangeText={setUriInput}
                      placeholder="magnet:?xt=urn:btih:... 或 https://..."
                      placeholderTextColor={AppTheme.textSecondary}
                      autoCapitalize="none"
                      autoCorrect={false}
                      multiline
                      returnKeyType="next"
                      submitBehavior="submit"
                      inputAccessoryViewID={iosAccessoryId(NAS_ADD_ACCESSORY_IDS.uri)}
                      onSubmitEditing={() => destInputRef.current?.focus()}
                      style={[styles.input, { minHeight: 72, textAlignVertical: 'top' }]}
                    />
                  )}

                  <View style={styles.destRow}>
                    <TextInput
                      ref={destInputRef}
                      value={destInput}
                      onChangeText={setDestInput}
                      placeholder="保存目录（留空使用默认）"
                      placeholderTextColor={AppTheme.textSecondary}
                      autoCapitalize="none"
                      autoCorrect={false}
                      returnKeyType="done"
                      submitBehavior="blurAndSubmit"
                      inputAccessoryViewID={iosAccessoryId(NAS_ADD_ACCESSORY_IDS.dest)}
                      onFocus={() => {
                        setTimeout(() => addScrollRef.current?.scrollToEnd({ animated: true }), 120);
                      }}
                      onSubmitEditing={handleDestSubmit}
                      style={[styles.input, { flex: 1 }]}
                    />
                    <Pressable
                      onPress={() => void openFolderPicker()}
                      hitSlop={computeMinTouchHitSlop(42, 42)}
                      accessibilityRole="button"
                      accessibilityLabel="浏览 NAS 目标目录"
                      style={({ pressed }) => [styles.browseBtn, pressed && styles.pressed]}
                    >
                      <Ionicons name="folder-open-outline" size={18} color={AppTheme.textPrimary} />
                    </Pressable>
                  </View>

                  {addError && (
                    <View style={styles.modalErrorBoxCol}>
                      <View style={styles.modalErrorRow}>
                        <Ionicons name="alert-circle" size={15} color={AppTheme.danger} />
                        <Text style={styles.modalErrorText}>{addError}</Text>
                      </View>
                      {!floatingDebugEnabled && (
                        <View style={{ flexDirection: 'row', gap: 6 }}>
                          <Pressable
                            onPress={() => void copyDiagnosticReportToClipboard()}
                            hitSlop={COMPACT_BTN_HIT_SLOP}
                            accessibilityRole="button"
                            style={({ pressed }) => [styles.diagGhostBtn, pressed && styles.pressed]}
                          >
                            <Text style={styles.diagGhostText}>复制诊断</Text>
                          </Pressable>
                          <Pressable
                            onPress={() => void exportDiagnosticLogFile()}
                            hitSlop={COMPACT_BTN_HIT_SLOP}
                            accessibilityRole="button"
                            style={({ pressed }) => [styles.diagExportBtn, pressed && styles.pressed]}
                          >
                            <Text style={styles.diagExportText}>导出日志</Text>
                          </Pressable>
                        </View>
                      )}
                    </View>
                  )}

                  <PrimaryButton
                    label={addBusy ? '正在提交...' : '添加到 Download Station'}
                    onPress={() => void handleCreateTask()}
                    disabled={addBusy}
                  />
                  <Pressable onPress={closeAddModal} style={{ alignSelf: 'flex-end', paddingTop: 4 }}>
                    <Text style={{ color: AppTheme.textSecondary, fontSize: 13 }}>取消</Text>
                  </Pressable>
                </ScrollView>
              </View>
            </View>
          </KeyboardAvoidingView>
        </View>
        {!pickedFile && <KeyboardDoneAccessory nativeID={NAS_ADD_ACCESSORY_IDS.uri} />}
        <KeyboardDoneAccessory nativeID={NAS_ADD_ACCESSORY_IDS.dest} />
      </Modal>

      {/* NAS 目录选择器弹窗 */}
      <Modal
        visible={folderModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setFolderModalOpen(false)}
      >
        <View style={styles.folderModalBackdrop}>
          <View
            style={[
              styles.folderModalCard,
              { maxHeight: '72%', maxWidth: layout.modalMaxWidth },
            ]}
          >
            <Text style={styles.modalTitle}>选择 NAS 目标目录</Text>
            {folderStack.length > 0 && (
              <Text style={styles.modalHint}>
                当前路径：{folderStack[folderStack.length - 1]}
              </Text>
            )}
            {folderLoading ? (
              <ActivityIndicator color={AppTheme.accent} style={{ marginVertical: 20 }} />
            ) : (
              <ScrollView style={{ maxHeight: 280 }}>
                {folders.map((f) => (
                  <View key={f.path} style={styles.folderRow}>
                    <Pressable
                      onPress={() => void enterFolder(f)}
                      hitSlop={COMPACT_BTN_HIT_SLOP}
                      accessibilityRole="button"
                      accessibilityLabel={`打开目录 ${f.name}`}
                      style={({ pressed }) => [styles.folderMain, pressed && styles.pressed]}
                    >
                      <Ionicons name="folder" size={16} color={AppTheme.accentWarm} />
                      <Text style={styles.folderName}>{f.name}</Text>
                      <Ionicons
                        name="chevron-forward"
                        size={14}
                        color={DesignTokens.text.tertiary}
                      />
                    </Pressable>
                    <Pressable
                      onPress={() => {
                        setDestInput(f.path.replace(/^\/+/, ''));
                        setFolderModalOpen(false);
                      }}
                      hitSlop={COMPACT_BTN_HIT_SLOP}
                      accessibilityRole="button"
                      accessibilityLabel={`选择目录 ${f.name}`}
                      style={({ pressed }) => [styles.chooseBtn, pressed && styles.pressed]}
                    >
                      <Text style={styles.chooseText}>选此目录</Text>
                    </Pressable>
                  </View>
                ))}
              </ScrollView>
            )}
            <Pressable onPress={() => setFolderModalOpen(false)} style={{ alignSelf: 'flex-end' }}>
              <Text style={{ color: AppTheme.textSecondary, fontSize: 13 }}>关闭</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      <NasLogoutConfirmModal
        visible={logoutModalOpen}
        account={config.account || accountInput}
        sessionLabel="NAS 下载器会话"
        clearDeviceTrust={logoutClearDeviceTrust}
        onToggleClearDeviceTrust={() => setLogoutClearDeviceTrust((v) => !v)}
        busy={logoutBusy}
        onCancel={() => {
          if (!logoutBusy) setLogoutModalOpen(false);
        }}
        onConfirm={() => void handleConfirmLogout()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: AppTheme.background,
  },
  headerActions: {
    flexDirection: 'row',
    gap: 8,
  },
  headerBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
    justifyContent: 'center',
    alignItems: 'center',
  },
  scroll: {
    paddingHorizontal: AppLayout.screenPaddingX,
    paddingTop: 12,
  },
  responsiveBody: {
    gap: 14,
  },
  modeBar: {
    flexDirection: 'row',
    backgroundColor: AppTheme.surface,
    borderRadius: 12,
    padding: 4,
    borderWidth: 1,
    borderColor: AppTheme.border,
    gap: 4,
  },
  modeBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 9,
    alignItems: 'center',
  },
  modeBtnActive: {
    backgroundColor: AppTheme.accent,
  },
  modeText: {
    color: AppTheme.textSecondary,
    fontSize: 13,
    fontWeight: '700',
  },
  modeTextActive: {
    color: '#fff',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: 12,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.danger,
  },
  errorText: {
    flex: 1,
    color: AppTheme.danger,
    fontSize: 12,
  },
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
  },
  heroRefreshBtn: {
    padding: 4,
    borderRadius: DesignTokens.radius.sm,
  },
  diagGhostBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: DesignTokens.radius.pill,
    borderWidth: 1,
    borderColor: DesignTokens.interactive.destructiveSoftBorder,
    backgroundColor: 'transparent',
  },
  diagGhostText: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '700',
  },
  diagExportBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: DesignTokens.radius.pill,
    borderWidth: 1,
    borderColor: DesignTokens.interactive.destructiveSoftBorder,
    backgroundColor: DesignTokens.interactive.destructiveSoftBg,
  },
  diagExportText: {
    color: AppTheme.danger,
    fontSize: 11,
    fontWeight: '800',
  },
  heroCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: AppLayout.cardRadius,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 16,
    gap: 12,
  },
  heroTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  heroLabel: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '700',
  },
  speedRow: {
    flexDirection: 'row',
    gap: 8,
  },
  speedCol: {
    flex: 1,
    gap: 4,
  },
  speedCaption: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  speedVal: {
    color: AppTheme.textPrimary,
    fontSize: 15,
    fontWeight: '800',
  },
  filterRow: {
    gap: 8,
  },
  filterPill: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surface,
  },
  filterActive: {
    borderColor: AppTheme.accent,
    backgroundColor: AppTheme.surfaceElevated,
  },
  filterText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  filterTextActive: {
    color: AppTheme.accent,
  },
  taskList: {
    gap: 12,
  },
  taskGridExpanded: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  taskCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: AppLayout.cardRadius,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 14,
    gap: 8,
  },
  taskTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  taskTitle: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  progressTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: AppTheme.surfaceElevated,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
  },
  taskMetaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8,
  },
  taskMeta: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  taskActions: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 2,
  },
  actionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
  },
  actionChipText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  emptyCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: AppLayout.cardRadius,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 28,
    alignItems: 'center',
  },
  emptyText: {
    color: AppTheme.textSecondary,
    fontSize: 13,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
  },
  modalKav: {
    flex: 1,
  },
  modalCardWrap: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  modalCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 18,
    maxHeight: '100%',
    flexShrink: 1,
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 10,
    flexShrink: 0,
  },
  modalHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dismissKbBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
  },
  dismissKbText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  modalCloseBtn: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalScroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  modalScrollContent: {
    gap: 10,
  },
  modalErrorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.danger,
    backgroundColor: AppTheme.background,
  },
  modalErrorBoxCol: {
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.danger,
    backgroundColor: AppTheme.background,
  },
  modalErrorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  modalErrorText: {
    flex: 1,
    color: AppTheme.danger,
    fontSize: 12,
  },
  fieldGroup: {
    gap: 5,
  },
  fieldLabel: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
    paddingLeft: 2,
  },
  hostWarnBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.45)',
    backgroundColor: 'rgba(255,179,71,0.08)',
  },
  hostWarnBoxCol: {
    gap: 7,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.45)',
    backgroundColor: 'rgba(255,179,71,0.08)',
  },
  hostWarnRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
  },
  hostWarnText: {
    flex: 1,
    color: AppTheme.accentWarm,
    fontSize: 11,
    lineHeight: 16,
  },
  certCard: {
    gap: 8,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.5)',
    backgroundColor: AppTheme.background,
  },
  certCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  certCardTitle: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  certMetaText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  certFpLabel: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '600',
  },
  certFpValue: {
    color: AppTheme.accentWarm,
    fontSize: 11,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    lineHeight: 16,
  },
  certChangedHint: {
    color: AppTheme.danger,
    fontSize: 10,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  certActionsRow: {
    gap: 8,
    paddingTop: 2,
  },
  certPrimaryBtn: {
    backgroundColor: AppTheme.accent,
    borderRadius: 10,
    paddingVertical: 9,
    alignItems: 'center',
  },
  certPrimaryBtnText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '700',
  },
  certSecondaryBtn: {
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
    paddingVertical: 9,
    alignItems: 'center',
  },
  certSecondaryBtnText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  inlineActionBtn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
  },
  inlineActionBtnText: {
    color: AppTheme.accent,
    fontSize: 12,
    fontWeight: '600',
  },
  trustedCertRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingTop: 2,
  },
  trustedCertText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  trustedCertClear: {
    marginLeft: 'auto',
    color: AppTheme.accentWarm,
    fontSize: 11,
    fontWeight: '600',
  },
  folderModalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
    justifyContent: 'center',
    padding: 20,
  },
  folderModalCard: {
    width: '100%',
    alignSelf: 'center',
    backgroundColor: AppTheme.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 18,
    gap: 10,
  },
  modalTitle: {
    flexShrink: 1,
    color: AppTheme.textPrimary,
    fontSize: 17,
    fontWeight: '800',
  },
  modalHint: {
    color: AppTheme.textSecondary,
    fontSize: 12,
  },
  segRow: {
    flexDirection: 'row',
    gap: 8,
  },
  segBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
    alignItems: 'center',
  },
  segActive: {
    backgroundColor: AppTheme.accent,
    borderColor: AppTheme.accent,
  },
  segText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '700',
  },
  segTextActive: {
    color: '#fff',
  },
  input: {
    backgroundColor: AppTheme.background,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    color: AppTheme.textPrimary,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
  },
  modalFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 4,
  },
  quickBtnRow: {
    flexDirection: 'row',
    gap: 8,
  },
  secondaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
  },
  secondaryText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  pickedBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: 12,
    borderRadius: 10,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.accentWarm,
  },
  pickedName: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  destRow: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
  },
  browseBtn: {
    width: 42,
    height: 42,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
    justifyContent: 'center',
    alignItems: 'center',
  },
  folderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: AppTheme.border,
  },
  folderMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  folderName: {
    color: AppTheme.textPrimary,
    fontSize: 14,
  },
  chooseBtn: {
    backgroundColor: AppTheme.accent,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  chooseText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '700',
  },
});
