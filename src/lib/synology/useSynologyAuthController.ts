/**
 * 共享群晖 NAS 登录 / QuickConnect 解析 / 2FA 剪贴板自动提交 / 自签证书信任 / 登出控制器 Hook。
 * 支持 `'DownloadStation'` 与 `'Foto'` 会话参数化，消除 `nas-download.tsx` 与 `photo-cull.tsx` 的孪生状态机。
 */
import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  Keyboard,
  Platform,
  type ScrollViewInstance,
  type TextInputInstance,
} from 'react-native';

import { logActionEvent } from '@/lib/diagnostics/appLogger';
import {
  classifySynologyLoginException,
  detectSuspiciousNasHost,
  evaluateAutoClipboardOtp,
  extractOtpFromClipboard,
  normalizeNasServerEndpoint,
  sanitizeOtpCode,
} from '@/lib/synology/formEncoding';
import {
  DEFAULT_NAS_CONFIG,
  SynologyTlsUntrustedError,
  clearPinnedCertFingerprint,
  clearStoredDeviceIdForConfig,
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
  type NasServerConfig,
  type SynologySessionName,
} from '@/lib/synology/nasKeychain';
import {
  formatQuickConnectRouteLabel,
  looksLikeQuickConnectInput,
  normalizeQuickConnectId,
} from '@/lib/synology/quickConnectLogic';
import { launchSynologySecureSignIn } from '@/lib/synology/secureSignInLauncher';

export interface SynologyLoginSubmitOverride {
  scheme?: 'https' | 'http';
  port?: number;
  otpCode?: string;
  skipResolve?: boolean;
}

export interface UseSynologyAuthControllerOptions {
  sessionName: Extract<SynologySessionName, 'DownloadStation' | 'Foto'>;
  moduleLabel: string;
  /** 默认退出登录时是否勾选「同时清除本机 2FA 免验」（默认 false，与全局账号设置一致） */
  defaultClearDeviceTrustOnLogout?: boolean;
  /** 是否在挂载时自动从钥匙串水合共享配置与当前会话 SID（默认 true） */
  hydrateOnMount?: boolean;
  onHydrated?: (params: {
    config: NasServerConfig;
    sid: string | null;
    hasSavedPassword: boolean;
  }) => void;
  onLoginSuccess?: (params: {
    prevConfig: NasServerConfig;
    nextConfig: NasServerConfig;
    sid: string;
    deviceTrusted: boolean;
  }) => void | Promise<void>;
  onAuthError?: (message: string) => void;
  onExternalSessionCleared?: () => void;
  onLogoutSuccess?: (params: { clearedDeviceTrust: boolean }) => void | Promise<void>;
}

export function useSynologyAuthController(options: UseSynologyAuthControllerOptions) {
  const {
    sessionName,
    moduleLabel,
    defaultClearDeviceTrustOnLogout = false,
    hydrateOnMount = true,
  } = options;

  const callbacksRef = useRef(options);
  callbacksRef.current = options;

  const [config, setConfig] = useState<NasServerConfig>(DEFAULT_NAS_CONFIG);
  const configRef = useRef<NasServerConfig>(config);
  configRef.current = config;

  const [sid, setSid] = useState<string | null>(null);
  const sidRef = useRef<string | null>(sid);
  sidRef.current = sid;

  const [hydrated, setHydrated] = useState(!hydrateOnMount);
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
  const [logoutClearDeviceTrust, setLogoutClearDeviceTrust] = useState(
    defaultClearDeviceTrustOnLogout,
  );
  const [logoutBusy, setLogoutBusy] = useState(false);
  const logoutBusyRef = useRef(false);
  logoutBusyRef.current = logoutBusy;

  const [authBusy, setAuthBusy] = useState(false);
  const authBusyRef = useRef(authBusy);
  authBusyRef.current = authBusy;

  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginErrorDetail, setLoginErrorDetail] = useState<string | null>(null);
  const [loginCanSwitchHttp, setLoginCanSwitchHttp] = useState(false);
  const [pendingCertTrust, setPendingCertTrust] =
    useState<SynologyTlsUntrustedError | null>(null);
  const [pinnedFingerprint, setPinnedFingerprint] = useState<string | null>(null);

  const resolvedQcCfgRef = useRef<NasServerConfig | null>(null);
  const preJumpClipboardRef = useRef<string | null>(null);
  const lastAutoSubmittedOtpRef = useRef<string | null>(null);
  const prevAppStateRef = useRef(AppState.currentState);
  const handleLoginSubmitRef = useRef<
    ((override?: SynologyLoginSubmitOverride) => Promise<void>) | null
  >(null);

  const scrollRef = useRef<ScrollViewInstance>(null);
  const qcIdInputRef = useRef<TextInputInstance>(null);
  const hostInputRef = useRef<TextInputInstance>(null);
  const portInputRef = useRef<TextInputInstance>(null);
  const accountInputRef = useRef<TextInputInstance>(null);
  const passwordInputRef = useRef<TextInputInstance>(null);
  const otpInputRef = useRef<TextInputInstance>(null);

  const clearLoginErrors = useCallback(() => {
    setLoginError(null);
    setLoginErrorDetail(null);
    setLoginCanSwitchHttp(false);
  }, []);

  const syncFormInputsFromConfig = useCallback(
    (cfg: NasServerConfig, savedPass?: string | null) => {
      setConnectionMode(cfg.connectionMode ?? 'direct');
      setQcIdInput(cfg.quickConnectId ?? '');
      setHostInput(cfg.host);
      setPortInput(String(cfg.port));
      setSchemeInput(cfg.scheme);
      setAccountInput(cfg.account);
      if (typeof savedPass === 'string' && savedPass.length > 0) {
        setPasswordInput(savedPass);
      }
    },
    [],
  );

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

  const openLogoutModal = useCallback(() => {
    Keyboard.dismiss();
    setLogoutClearDeviceTrust(defaultClearDeviceTrustOnLogout);
    setLogoutModalOpen(true);
  }, [defaultClearDeviceTrustOnLogout]);

  // 挂载水合共享凭据与当前模块 SID
  useEffect(() => {
    if (!hydrateOnMount) return;
    let active = true;
    void (async () => {
      try {
        const [cfg, savedSid, savedPass] = await Promise.all([
          loadNasConfig(),
          getStoredSid(sessionName),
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
            // 保留已恢复的 quickConnectId/account 供登录 UI 展示
          }
        }
        const trustedDid = await getStoredDeviceIdForConfig(effectiveCfg).catch(() => null);
        if (!active) return;
        setConfig(effectiveCfg);
        syncFormInputsFromConfig(effectiveCfg, savedPass);
        setHasTrustedDevice(Boolean(trustedDid));
        const usableSid = savedSid && effectiveCfg.host ? savedSid : null;
        if (usableSid) {
          setSid(usableSid);
        }
        callbacksRef.current.onHydrated?.({
          config: effectiveCfg,
          sid: usableSid,
          hasSavedPassword: Boolean(savedPass),
        });
      } finally {
        if (active) setHydrated(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [hydrateOnMount, sessionName, syncFormInputsFromConfig]);

  // 订阅跨页全局账号变更（如从设置页统一退出全部 NAS 会话）
  useEffect(() => {
    let active = true;
    const unsub = subscribeNasAuthChanges(() => {
      void getStoredSid(sessionName)
        .then((nextSid) => {
          if (!active) return;
          const prevSid = sidRef.current;
          if (!nextSid && prevSid) {
            setSid(null);
            if (!logoutBusyRef.current) {
              callbacksRef.current.onExternalSessionCleared?.();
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
  }, [sessionName]);

  // OTP 步骤切回前台自动识别新增 6 位验证码并提交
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
              logActionEvent(
                'nas.auth.otp_auto_clipboard',
                `${moduleLabel}切回前台识别新增 6 位 OTP 并自动提交`,
                { meta: { sessionName } },
              );
              if (handleLoginSubmitRef.current) {
                void handleLoginSubmitRef.current({
                  otpCode: evaluated.otpCode,
                  skipResolve: true,
                });
              }
            }
          } catch {
            // 剪贴板读取失败时保持手动输入能力
          }
        })();
      }
    });
    return () => sub.remove();
  }, [
    checkClipboardForOtp,
    clearLoginErrors,
    loginOpen,
    loginStep,
    moduleLabel,
    sessionName,
    snapshotClipboardBaseline,
  ]);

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
  }, [
    accountInput,
    connectionMode,
    hostInput,
    loginOpen,
    portInput,
    qcIdInput,
    refreshTrustStatus,
    schemeInput,
  ]);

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

  const handleOpenSecureSignIn = useCallback(async () => {
    setSecureSignInNotice(null);
    await snapshotClipboardBaseline();
    logActionEvent(
      'nas.auth.launch_secure_signin',
      `从${moduleLabel}点击拉起 Secure SignIn`,
      { meta: { platform: Platform.OS, module: sessionName } },
    );
    const res = await launchSynologySecureSignIn();
    if (!res.ok) {
      setSecureSignInNotice(res.message ?? '未能拉起群晖 Secure SignIn');
    }
  }, [moduleLabel, sessionName, snapshotClipboardBaseline]);

  const handlePasteOtpFromClipboard = useCallback(async () => {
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
  }, [clearLoginErrors]);

  const handleLoginSubmit = async (override?: SynologyLoginSubmitOverride) => {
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
        const msg = '请填写 QuickConnect ID、账号与密码';
        setPendingCertTrust(null);
        clearLoginErrors();
        setLoginError(msg);
        callbacksRef.current.onAuthError?.(msg);
        return;
      }
      setQcIdInput(qcId);
      setAuthBusy(true);
      clearLoginErrors();
      setPendingCertTrust(null);
      try {
        if (
          (override?.skipResolve || loginStep === 'otp') &&
          resolvedQcCfgRef.current &&
          resolvedQcCfgRef.current.quickConnectId === qcId
        ) {
          nextCfg = { ...resolvedQcCfgRef.current, account: cleanAcc };
        } else {
          setResolvingStage('正在查询 QuickConnect 目录服务器...');
          nextCfg = await resolveQuickConnectConfig(
            {
              ...configRef.current,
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
        callbacksRef.current.onAuthError?.(msg);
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
        const msg = '请填写 NAS 地址、账号与密码';
        setPendingCertTrust(null);
        clearLoginErrors();
        setLoginError(msg);
        callbacksRef.current.onAuthError?.(msg);
        return;
      }
      setSchemeInput(effectiveScheme);
      setHostInput(normalized.host);
      setPortInput(String(effectivePort));
      setAuthBusy(true);
      clearLoginErrors();
      setPendingCertTrust(null);
      nextCfg = {
        ...configRef.current,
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
      const prevConfig = configRef.current;
      const res = await loginSynologySession(nextCfg, passwordInput, sessionName, {
        otpCode: effectiveOtp || undefined,
        rememberDevice,
      });
      await saveNasConfig(nextCfg);
      setConfig(nextCfg);
      setSid(res.sid);
      setHasTrustedDevice(res.deviceTrusted);
      setOtpInput('');
      setLoginStep('credentials');
      setResolvingStage(null);
      setOtpRequiredNotice(null);
      setClipboardNotice(null);
      setShowPassword(false);
      clearLoginErrors();
      setPendingCertTrust(null);
      setLoginOpen(false);
      await callbacksRef.current.onLoginSuccess?.({
        prevConfig,
        nextConfig: nextCfg,
        sid: res.sid,
        deviceTrusted: res.deviceTrusted,
      });
    } catch (err) {
      if (err instanceof SynologyTlsUntrustedError) {
        setLoginStep('credentials');
        setPendingCertTrust(err);
        setLoginError(err.message);
        callbacksRef.current.onAuthError?.(err.message);
      } else {
        const classified = classifySynologyLoginException(err, {
          connectionMode,
          host: nextCfg.host,
          account: cleanAcc,
          scheme: nextCfg.scheme,
        });
        if (classified.kind === 'two_factor_required') {
          setHasTrustedDevice(false);
          enterOtpStep(classified.modalMessage);
        } else if (classified.kind === 'otp_invalid') {
          setLoginStep('otp');
          setLoginError(classified.modalMessage);
          callbacksRef.current.onAuthError?.(classified.bannerMessage);
        } else if (classified.kind === 'invalid_credentials') {
          setLoginStep('credentials');
          setLoginError(classified.modalMessage);
          callbacksRef.current.onAuthError?.(classified.bannerMessage);
        } else if (classified.kind === 'network_or_other') {
          setPendingCertTrust(null);
          setLoginError(classified.modalMessage);
          setLoginErrorDetail(classified.diagnosticDetail);
          setLoginCanSwitchHttp(classified.canSwitchToHttp);
          callbacksRef.current.onAuthError?.(classified.bannerMessage);
        }
      }
    } finally {
      setResolvingStage(null);
      setAuthBusy(false);
    }
  };

  handleLoginSubmitRef.current = handleLoginSubmit;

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
    const nextPort =
      portInput === '5001' || !portInput.trim() ? 5000 : Number(portInput) || 5000;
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
      connectionMode === 'quickconnect'
        ? Boolean(qcIdInput.trim())
        : Boolean(hostInput.trim());
    if (!authBusy && hasEndpoint && accountInput.trim() && passwordInput) {
      void handleLoginSubmit();
    }
  };

  const canQuickNasLogin = useMemo(() => {
    const hasEndpoint =
      connectionMode === 'quickconnect'
        ? Boolean(qcIdInput.trim())
        : Boolean(hostInput.trim());
    return Boolean(hasEndpoint && accountInput.trim() && passwordInput);
  }, [accountInput, connectionMode, hostInput, passwordInput, qcIdInput]);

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
      await logoutSynologySession(configRef.current, sessionName, {
        sid: sidRef.current,
        clearDeviceTrust: logoutClearDeviceTrust,
        clearImageCache: true,
      });
      setSid(null);
      if (logoutClearDeviceTrust) {
        setHasTrustedDevice(false);
      }
      setLogoutModalOpen(false);
      setLoginOpen(false);
      await callbacksRef.current.onLogoutSuccess?.({
        clearedDeviceTrust: logoutClearDeviceTrust,
      });
    } finally {
      setLogoutBusy(false);
    }
  }, [logoutBusy, logoutClearDeviceTrust, sessionName]);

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
    return hostInput.trim()
      ? `${schemeInput.toUpperCase()} · ${hostInput.trim()}:${portInput || '5001'}`
      : '未配置连接';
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

  return {
    hydrated,
    config,
    setConfig,
    sid,
    setSid,
    loginOpen,
    openLoginModal,
    closeLoginModal,
    loginStep,
    setLoginStep,
    enterOtpStep,
    connectionMode,
    setConnectionMode,
    qcIdInput,
    setQcIdInput,
    resolvingStage,
    hostInput,
    setHostInput,
    portInput,
    setPortInput,
    schemeInput,
    setSchemeInput,
    accountInput,
    setAccountInput,
    passwordInput,
    setPasswordInput,
    showPassword,
    setShowPassword,
    otpInput,
    setOtpInput,
    rememberDevice,
    setRememberDevice,
    hasTrustedDevice,
    setHasTrustedDevice,
    otpRequiredNotice,
    clipboardHasContent,
    clipboardNotice,
    setClipboardNotice,
    secureSignInNotice,
    logoutModalOpen,
    setLogoutModalOpen,
    openLogoutModal,
    logoutClearDeviceTrust,
    setLogoutClearDeviceTrust,
    logoutBusy,
    authBusy,
    loginError,
    loginErrorDetail,
    loginCanSwitchHttp,
    pendingCertTrust,
    setPendingCertTrust,
    pinnedFingerprint,
    suspiciousHostHint,
    canOfferQuickConnectSwitch,
    loginEndpointSummary,
    canQuickNasLogin,
    nasSessionConnectionLabel,
    clearLoginErrors,
    syncFormInputsFromConfig,
    handleOpenSecureSignIn,
    handlePasteOtpFromClipboard,
    handleLoginSubmit,
    handleTrustCertAndLogin,
    handleSwitchHttpAndLogin,
    handleClearPinnedCert,
    handleClearTrustedDevice,
    handleOtpSubmit,
    handleQuickNasLogin,
    handleConfirmLogout,
    refs: {
      scrollRef,
      qcIdInputRef,
      hostInputRef,
      portInputRef,
      accountInputRef,
      passwordInputRef,
      otpInputRef,
    },
  };
}

export type SynologyAuthController = ReturnType<typeof useSynologyAuthController>;
