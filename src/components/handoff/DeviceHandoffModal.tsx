/**
 * 跨设备扫码接续弹窗（iPhone & iPad 自适应）：
 * - Tab 1「分享配置到新设备」：支持 L2 局域网免密直传（推荐，一次性 AES-256-GCM 密文通道）与 L1 离线口令单码（跨网兜底）；
 *   内置两项独立的二次确认开关（NAS 登录凭据 vs 加密相册访问口令），切后台/关窗/切页自动停止监听。
 * - Tab 2「扫码接续此设备」：使用 expo-camera CameraView 识别 aph2:// 或 aph1:// 二维码并防抖锁定，
 *   自动直连解密或弹出 6 位口令输入，完成后展示导入结果与一键跳转相册整理。
 */
import { Ionicons } from '@expo/vector-icons';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useRouter } from 'expo-router';
import LanHandoff from 'lan-handoff';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { KeyboardDoneAccessory } from '@/components/KeyboardDoneAccessory';
import { QrCodeMatrix } from '@/components/handoff/QrCodeMatrix';
import { ActionButton } from '@/components/ui';
import { AppTheme } from '@/constants/theme';
import {
  classifyHandoffReceiveError,
  type HandoffReceiveErrorInfo,
} from '@/lib/handoff/handoffError';
import {
  applyImportedHandoffBundleJson,
  buildLocalHandoffBundleJson,
  collectLocalHandoffPreview,
  generateRandomPin6,
  type HandoffApplySummary,
  type LocalHandoffPreview,
} from '@/lib/handoff/handoffRuntime';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';

type ModalMode = 'send' | 'receive';
type SendTransport = 'lan' | 'pin';

type ReceivePhase =
  | { kind: 'scanning' }
  | { kind: 'connecting_lan'; statusText?: string }
  | { kind: 'pin_prompt'; qrPayload: string; pin: string; error?: string; busy?: boolean }
  | { kind: 'applying' }
  | { kind: 'done'; summary: HandoffApplySummary }
  | { kind: 'error'; info: HandoffReceiveErrorInfo; canRetryCached: boolean };

const PIN_INPUT_ACCESSORY_ID = 'device-handoff-pin-input-kb';
const LAN_SESSION_TTL_SEC = 90;
const AUTO_RETRY_ON_FOREGROUND_DELAY_MS = 350;

interface Props {
  visible: boolean;
  onClose: () => void;
  initialMode?: ModalMode;
  onImportApplied?: (summary: HandoffApplySummary) => void;
}

export function DeviceHandoffModal({
  visible,
  onClose,
  initialMode = 'send',
  onImportApplied,
}: Props) {
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();
  const router = useRouter();
  const nativeSupported = LanHandoff.isSupported();

  const [mode, setMode] = useState<ModalMode>(initialMode);
  const [transport, setTransport] = useState<SendTransport>('lan');

  // 发送端隐私开关（默认均关闭，开启需各自独立 Alert 二次确认）
  const [includeNasPassword, setIncludeNasPassword] = useState(false);
  const [includeAlbumPassphrases, setIncludeAlbumPassphrases] = useState(false);

  const [preview, setPreview] = useState<LocalHandoffPreview | null>(null);
  const [qrPayload, setQrPayload] = useState<string | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);
  const [lanExpiresAtMs, setLanExpiresAtMs] = useState<number>(0);
  const [lanRemainingSec, setLanRemainingSec] = useState<number>(0);
  const [lanConsumed, setLanConsumed] = useState(false);
  const [lanCandidates, setLanCandidates] = useState<string[]>([]);
  const [offlinePin, setOfflinePin] = useState<string>('');
  const [bundleByteLength, setBundleByteLength] = useState<number>(0);
  const [pinCopied, setPinCopied] = useState(false);

  // 接收端状态
  const [permission, requestPermission] = useCameraPermissions();
  const [receivePhase, setReceivePhase] = useState<ReceivePhase>({ kind: 'scanning' });
  const scanLockedRef = useRef(false);
  const sessionGenerationRef = useRef(0);
  const cachedQrRef = useRef<string | null>(null);
  const autoRetryUsedRef = useRef(false);
  const autoRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const receiveAttemptGenRef = useRef(0);
  const appStateRef = useRef(AppState.currentState);
  const mountedRef = useRef(true);
  const modeRef = useRef<ModalMode>(mode);
  const transportRef = useRef<SendTransport>(transport);
  const receivePhaseRef = useRef<ReceivePhase>(receivePhase);

  modeRef.current = mode;
  transportRef.current = transport;
  receivePhaseRef.current = receivePhase;

  const clearAutoRetryTimer = useCallback(() => {
    if (autoRetryTimerRef.current) {
      clearTimeout(autoRetryTimerRef.current);
      autoRetryTimerRef.current = null;
    }
  }, []);

  // aph2:// 含一次性 256-bit AES 密钥，重扫、切页、导入完成或关闭弹窗时必须清空
  const clearCachedReceiveQr = useCallback(() => {
    clearAutoRetryTimer();
    receiveAttemptGenRef.current += 1;
    cachedQrRef.current = null;
    autoRetryUsedRef.current = false;
  }, [clearAutoRetryTimer]);

  const stopLanSessionQuietly = useCallback(() => {
    sessionGenerationRef.current += 1;
    if (nativeSupported) {
      void LanHandoff.stopHandoffSessionAsync().catch(() => {});
    }
  }, [nativeSupported]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearCachedReceiveQr();
    };
  }, [clearCachedReceiveQr]);

  // 弹窗打开/关闭初始化
  useEffect(() => {
    if (!visible) {
      stopLanSessionQuietly();
      clearCachedReceiveQr();
      scanLockedRef.current = false;
      setQrPayload(null);
      setQrError(null);
      setLanConsumed(false);
      setLanExpiresAtMs(0);
      setLanRemainingSec(0);
      setLanCandidates([]);
      setPinCopied(false);
      setReceivePhase({ kind: 'scanning' });
      return;
    }

    clearCachedReceiveQr();
    setMode(initialMode);
    setTransport('lan');
    setIncludeNasPassword(false);
    setIncludeAlbumPassphrases(false);
    setLanConsumed(false);
    setQrError(null);
    setReceivePhase({ kind: 'scanning' });
    scanLockedRef.current = false;

    void collectLocalHandoffPreview()
      .then((info) => setPreview(info))
      .catch(() => setPreview(null));
  }, [visible, initialMode, stopLanSessionQuietly, clearCachedReceiveQr]);

  // 生成发送端二维码（L2 局域网直传 或 L1 离线口令单码）
  const generateSendQr = useCallback(
    async (opts?: { forceNewPin?: boolean }) => {
      if (!visible || mode !== 'send') return;
      stopLanSessionQuietly();
      const gen = sessionGenerationRef.current;

      setQrLoading(true);
      setQrError(null);
      setLanConsumed(false);
      setLanExpiresAtMs(0);
      setLanRemainingSec(0);
      setLanCandidates([]);
      setPinCopied(false);

      if (!nativeSupported) {
        setQrPayload(null);
        setQrLoading(false);
        setQrError(
          Platform.OS === 'web'
            ? 'Web 端不支持加密局域网直传与离线口令加密，请在 iPhone / iPad / Android 客户端中使用。'
            : '当前原生安装包未包含 lan-handoff 模块，请重新构建安装最新版本后重试。',
        );
        return;
      }

      try {
        const isCompact = transport === 'pin';
        const built = await buildLocalHandoffBundleJson({
          includeNasPassword,
          includeAlbumPassphrases,
          compactMode: isCompact,
        });
        if (gen !== sessionGenerationRef.current) return;
        setBundleByteLength(built.byteLength);

        if (transport === 'lan') {
          const started = await LanHandoff.startHandoffSessionAsync(
            built.json,
            LAN_SESSION_TTL_SEC,
          );
          if (gen !== sessionGenerationRef.current) {
            void LanHandoff.stopHandoffSessionAsync().catch(() => {});
            return;
          }
          setQrPayload(started.qrPayload);
          setLanExpiresAtMs(started.expiresAtMs);
          setLanRemainingSec(Math.max(0, Math.ceil((started.expiresAtMs - Date.now()) / 1000)));
          setLanCandidates(started.candidates ?? []);
        } else {
          const nextPin = opts?.forceNewPin || !offlinePin ? generateRandomPin6() : offlinePin;
          setOfflinePin(nextPin);
          const encrypted = await LanHandoff.encryptWithPinAsync(built.json, nextPin);
          if (gen !== sessionGenerationRef.current) return;
          setQrPayload(encrypted);
        }
      } catch (err) {
        if (gen !== sessionGenerationRef.current) return;
        setQrPayload(null);
        setQrError(err instanceof Error ? err.message : String(err));
      } finally {
        if (gen === sessionGenerationRef.current) {
          setQrLoading(false);
        }
      }
    },
    [
      visible,
      mode,
      transport,
      nativeSupported,
      includeNasPassword,
      includeAlbumPassphrases,
      offlinePin,
      stopLanSessionQuietly,
    ],
  );

  // 当打开分享页、切换传输方式或变更隐私选项时自动重建二维码
  useEffect(() => {
    if (!visible || mode !== 'send') {
      stopLanSessionQuietly();
      return;
    }
    void generateSendQr();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, mode, transport, includeNasPassword, includeAlbumPassphrases]);

  // L2 会话状态轮询（每 700ms）与倒计时
  useEffect(() => {
    if (!visible || mode !== 'send' || transport !== 'lan' || !nativeSupported) return;
    if (!qrPayload || lanConsumed || lanExpiresAtMs <= 0) return;

    const timer = setInterval(() => {
      const rem = Math.max(0, Math.ceil((lanExpiresAtMs - Date.now()) / 1000));
      setLanRemainingSec(rem);
      void LanHandoff.getSessionStatusAsync()
        .then((status) => {
          if (status.consumed) {
            setLanConsumed(true);
            setLanRemainingSec(0);
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
              () => {},
            );
          } else if (!status.active && rem <= 0) {
            setLanRemainingSec(0);
          }
        })
        .catch(() => {});
    }, 700);

    return () => clearInterval(timer);
  }, [visible, mode, transport, nativeSupported, qrPayload, lanConsumed, lanExpiresAtMs]);

  // 独立二次确认 #1：NAS 登录密码与 2FA 免验令牌
  const handleToggleNasPassword = (nextValue: boolean) => {
    if (!nextValue) {
      setIncludeNasPassword(false);
      return;
    }
    Alert.alert(
      '确认携带登录凭据？',
      '开启后接收设备扫码可静默登录 NAS 并独立签发新会话。请确认周围无他人拍屏。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '确认携带',
          style: 'destructive',
          onPress: () => setIncludeNasPassword(true),
        },
      ],
    );
  };

  // 独立二次确认 #2：加密相册访问口令
  const handleToggleAlbumPassphrases = (nextValue: boolean) => {
    if (!nextValue) {
      setIncludeAlbumPassphrases(false);
      return;
    }
    Alert.alert(
      '确认携带加密相册口令？',
      '开启后接收设备可直接访问已解锁的加密共享相册。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '确认携带',
          style: 'destructive',
          onPress: () => setIncludeAlbumPassphrases(true),
        },
      ],
    );
  };

  const handleCopyPin = async () => {
    if (!offlinePin) return;
    await Clipboard.setStringAsync(offlinePin).catch(() => {});
    setPinCopied(true);
    void Haptics.selectionAsync().catch(() => {});
    setTimeout(() => setPinCopied(false), 1800);
  };

  // 接收端：应用已解密的 JSON（一旦进入应用阶段即销毁缓存的 aph2:// 密钥）
  const finalizeReceivedJson = useCallback(
    async (decryptedJson: string) => {
      clearCachedReceiveQr();
      setReceivePhase({ kind: 'applying' });
      try {
        const summary = await applyImportedHandoffBundleJson(decryptedJson);
        if (!mountedRef.current) return;
        setReceivePhase({ kind: 'done', summary });
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        onImportApplied?.(summary);
      } catch (err) {
        if (!mountedRef.current) return;
        setReceivePhase({
          kind: 'error',
          canRetryCached: false,
          info: {
            kind: 'unknown',
            title: '导入配置失败',
            description: err instanceof Error ? err.message : '导入配置失败，请重试。',
            technicalDetail: '',
            canRetry: false,
            autoRetryOnForeground: false,
            suggestOfflinePin: false,
          },
        });
      }
    },
    [clearCachedReceiveQr, onImportApplied],
  );

  const handleResetScanner = useCallback(() => {
    Keyboard.dismiss();
    clearCachedReceiveQr();
    scanLockedRef.current = false;
    setReceivePhase({ kind: 'scanning' });
  }, [clearCachedReceiveQr]);

  const runLanReceive = useCallback(
    (qrPayloadValue: string, options?: { statusText?: string }) => {
      clearAutoRetryTimer();
      const attemptGen = ++receiveAttemptGenRef.current;
      cachedQrRef.current = qrPayloadValue;
      setReceivePhase({ kind: 'connecting_lan', statusText: options?.statusText });
      void LanHandoff.receiveHandoffPayloadAsync(qrPayloadValue, 8000)
        .then((json) => {
          if (!mountedRef.current || attemptGen !== receiveAttemptGenRef.current) return;
          return finalizeReceivedJson(json);
        })
        .catch((err) => {
          if (!mountedRef.current || attemptGen !== receiveAttemptGenRef.current) return;
          const info = classifyHandoffReceiveError(err);
          const canRetryCached =
            info.canRetry && Boolean(cachedQrRef.current?.startsWith('aph2://'));
          if (!canRetryCached) {
            cachedQrRef.current = null;
            autoRetryUsedRef.current = false;
          }
          setReceivePhase({ kind: 'error', info, canRetryCached });
        });
    },
    [clearAutoRetryTimer, finalizeReceivedJson],
  );

  const handleRetryLastScan = useCallback(
    (options?: { statusText?: string }) => {
      if (receivePhaseRef.current.kind === 'connecting_lan') return;
      const cached = cachedQrRef.current;
      if (!cached || !cached.startsWith('aph2://') || !nativeSupported) {
        handleResetScanner();
        return;
      }
      runLanReceive(cached, options);
    },
    [nativeSupported, runLanReceive, handleResetScanner],
  );

  // 监听前后台切换：
  // 1) 发送端仅在真正进入 background 时销毁局域网监听会话（inactive 可能是系统本地网络权限弹窗）；
  // 2) 接收端若因本地网络/路由未就绪失败（如首次授权弹窗返回后 errno=65），自动复用刚扫的二维码重试一次。
  useEffect(() => {
    if (!visible) return;
    appStateRef.current = AppState.currentState;
    const sub = AppState.addEventListener('change', (nextState) => {
      const prevState = appStateRef.current;
      appStateRef.current = nextState;

      if (
        nextState === 'background' &&
        modeRef.current === 'send' &&
        transportRef.current === 'lan'
      ) {
        stopLanSessionQuietly();
        setLanExpiresAtMs(0);
        setLanRemainingSec(0);
        return;
      }

      const returnedToActive =
        (prevState === 'inactive' || prevState === 'background') && nextState === 'active';
      const currentPhase = receivePhaseRef.current;
      if (
        returnedToActive &&
        modeRef.current === 'receive' &&
        currentPhase.kind === 'error' &&
        currentPhase.canRetryCached &&
        currentPhase.info.autoRetryOnForeground &&
        !autoRetryUsedRef.current &&
        cachedQrRef.current?.startsWith('aph2://')
      ) {
        autoRetryUsedRef.current = true;
        clearAutoRetryTimer();
        autoRetryTimerRef.current = setTimeout(() => {
          autoRetryTimerRef.current = null;
          if (
            !mountedRef.current ||
            modeRef.current !== 'receive' ||
            receivePhaseRef.current.kind !== 'error' ||
            !cachedQrRef.current?.startsWith('aph2://')
          ) {
            return;
          }
          handleRetryLastScan({ statusText: '已检测到返回应用，正在自动重试…' });
        }, AUTO_RETRY_ON_FOREGROUND_DELAY_MS);
      }
    });
    return () => sub.remove();
  }, [visible, stopLanSessionQuietly, clearAutoRetryTimer, handleRetryLastScan]);

  // 接收端：扫码回调（仅响应 aph2:// 与 aph1://，首次有效扫描防抖锁定）
  const handleBarcodeScanned = useCallback(
    (result: BarcodeScanningResult) => {
      if (scanLockedRef.current || receivePhase.kind !== 'scanning') return;
      const raw = (result.data ?? '').trim();
      if (!raw.startsWith('aph2://') && !raw.startsWith('aph1://')) {
        return;
      }

      scanLockedRef.current = true;
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});

      if (!nativeSupported) {
        clearCachedReceiveQr();
        setReceivePhase({
          kind: 'error',
          canRetryCached: false,
          info: {
            kind: 'session_gone',
            title: '当前环境不支持解密',
            description: '当前运行环境不支持解密接续二维码，请使用最新版本原生客户端。',
            technicalDetail: '',
            canRetry: false,
            autoRetryOnForeground: false,
            suggestOfflinePin: false,
          },
        });
        return;
      }

      if (raw.startsWith('aph2://')) {
        autoRetryUsedRef.current = false;
        runLanReceive(raw);
      } else {
        clearCachedReceiveQr();
        setReceivePhase({ kind: 'pin_prompt', qrPayload: raw, pin: '' });
      }
    },
    [receivePhase.kind, nativeSupported, clearCachedReceiveQr, runLanReceive],
  );

  // 接收端：提交 6 位离线口令解密 L1 单码
  const handleSubmitOfflinePin = useCallback(async () => {
    if (receivePhase.kind !== 'pin_prompt') return;
    const cleanPin = receivePhase.pin.trim();
    if (cleanPin.length < 4) {
      setReceivePhase({ ...receivePhase, error: '请输入发送端显示的 6 位一次性口令' });
      return;
    }
    Keyboard.dismiss();
    setReceivePhase({ ...receivePhase, busy: true, error: undefined });
    try {
      const json = await LanHandoff.decryptWithPinAsync(receivePhase.qrPayload, cleanPin);
      await finalizeReceivedJson(json);
    } catch (err) {
      setReceivePhase({
        ...receivePhase,
        busy: false,
        error:
          err instanceof Error
            ? `口令验证或解密失败：${err.message}`
            : '口令不正确或二维码已损坏，请核对后重试。',
      });
    }
  }, [receivePhase, finalizeReceivedJson]);

  const handleSwitchMode = (nextMode: ModalMode) => {
    if (nextMode === mode) return;
    Keyboard.dismiss();
    clearCachedReceiveQr();
    if (mode === 'send') {
      stopLanSessionQuietly();
    }
    if (nextMode === 'receive') {
      scanLockedRef.current = false;
      setReceivePhase({ kind: 'scanning' });
    }
    setMode(nextMode);
  };

  const handleClose = () => {
    Keyboard.dismiss();
    clearCachedReceiveQr();
    stopLanSessionQuietly();
    onClose();
  };

  const handleGoPhotoCull = () => {
    handleClose();
    router.push('/tools/photo-cull');
  };

  const handleGoNasDownload = () => {
    handleClose();
    router.push('/tools/nas-download');
  };

  const canAskCameraAgain = permission?.canAskAgain !== false;

  const qrSize = layout.isWide ? 248 : Math.min(232, Math.max(188, layout.width - 112));
  const modalMaxWidth = Math.min(Math.max(300, layout.width - 24), 620);
  const isLanExpired =
    transport === 'lan' && !lanConsumed && !qrLoading && Boolean(qrPayload) && lanRemainingSec <= 0;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={handleClose}>
      <View style={styles.backdrop}>
        <KeyboardAvoidingView
          style={styles.kav}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          pointerEvents="box-none"
        >
          <View
            style={[
              styles.cardWrap,
              {
                paddingTop: Math.max(insets.top + 10, 18),
                paddingBottom: Math.max(insets.bottom + 10, 18),
              },
            ]}
            pointerEvents="box-none"
          >
            <View style={[styles.card, { maxWidth: modalMaxWidth }]}>
              {/* 顶部标题 */}
              <View style={styles.header}>
                <View style={styles.titleRow}>
                  <Ionicons name="qr-code-outline" size={20} color={AppTheme.accent} />
                  <Text style={styles.title}>跨设备扫码接续</Text>
                </View>
                <Pressable onPress={handleClose} hitSlop={10} style={styles.closeBtn}>
                  <Ionicons name="close" size={20} color={AppTheme.textSecondary} />
                </Pressable>
              </View>

              {/* 双模式分段 Tabs */}
              <View style={styles.tabRow}>
                <Pressable
                  onPress={() => handleSwitchMode('send')}
                  style={[styles.tabBtn, mode === 'send' && styles.tabBtnActive]}
                >
                  <Ionicons
                    name="share-outline"
                    size={15}
                    color={mode === 'send' ? '#090D14' : AppTheme.textSecondary}
                  />
                  <Text style={[styles.tabText, mode === 'send' && styles.tabTextActive]}>
                    分享配置到新设备
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => handleSwitchMode('receive')}
                  style={[styles.tabBtn, mode === 'receive' && styles.tabBtnActive]}
                >
                  <Ionicons
                    name="scan-outline"
                    size={15}
                    color={mode === 'receive' ? '#090D14' : AppTheme.textSecondary}
                  />
                  <Text style={[styles.tabText, mode === 'receive' && styles.tabTextActive]}>
                    扫码接续此设备
                  </Text>
                </Pressable>
              </View>

              <ScrollView
                style={styles.scroll}
                contentContainerStyle={styles.scrollContent}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                showsVerticalScrollIndicator={false}
              >
                {mode === 'send' ? (
                  <View style={styles.sectionStack}>
                    {/* 传输模式切换 */}
                    <View style={styles.transportRow}>
                      <Pressable
                        onPress={() => setTransport('lan')}
                        style={[
                          styles.transportPill,
                          transport === 'lan' && styles.transportPillActive,
                        ]}
                      >
                        <Ionicons
                          name="wifi-outline"
                          size={14}
                          color={transport === 'lan' ? AppTheme.accent : AppTheme.textSecondary}
                        />
                        <Text
                          style={[
                            styles.transportText,
                            transport === 'lan' && styles.transportTextActive,
                          ]}
                        >
                          局域网免密直传 (推荐)
                        </Text>
                      </Pressable>
                      <Pressable
                        onPress={() => setTransport('pin')}
                        style={[
                          styles.transportPill,
                          transport === 'pin' && styles.transportPillActive,
                        ]}
                      >
                        <Ionicons
                          name="key-outline"
                          size={14}
                          color={transport === 'pin' ? AppTheme.accent : AppTheme.textSecondary}
                        />
                        <Text
                          style={[
                            styles.transportText,
                            transport === 'pin' && styles.transportTextActive,
                          ]}
                        >
                          离线口令单码 (跨网兜底)
                        </Text>
                      </Pressable>
                    </View>

                    {/* 二维码主展示区 */}
                    <View style={[styles.qrStage, layout.isWide && transport === 'pin' && styles.qrStageWide]}>
                      <View style={styles.qrFrame}>
                        {qrLoading ? (
                          <View style={[styles.qrPlaceholder, { width: qrSize, height: qrSize }]}>
                            <ActivityIndicator size="large" color={AppTheme.accent} />
                            <Text style={styles.qrPlaceholderText}>正在生成加密二维码…</Text>
                          </View>
                        ) : qrError ? (
                          <View style={[styles.qrErrorBox, { width: qrSize, minHeight: 168 }]}>
                            <Ionicons name="warning-outline" size={26} color={AppTheme.danger} />
                            <Text style={styles.qrErrorText}>{qrError}</Text>
                            {nativeSupported && (
                              <Pressable
                                onPress={() => void generateSendQr({ forceNewPin: true })}
                                style={styles.retryChip}
                              >
                                <Ionicons name="refresh" size={14} color={AppTheme.textPrimary} />
                                <Text style={styles.retryChipText}>重新生成</Text>
                              </Pressable>
                            )}
                          </View>
                        ) : lanConsumed ? (
                          <View style={[styles.consumedBox, { width: qrSize, height: qrSize }]}>
                            <Ionicons name="checkmark-circle" size={48} color={AppTheme.success} />
                            <Text style={styles.consumedTitle}>✅ 对端已扫码接收完成！</Text>
                            <Text style={styles.consumedSub}>
                              一次性加密会话已销毁，可关闭此窗口或重新生成分享给另一台设备。
                            </Text>
                            <Pressable
                              onPress={() => void generateSendQr()}
                              style={styles.retryChip}
                            >
                              <Ionicons name="refresh" size={14} color={AppTheme.textPrimary} />
                              <Text style={styles.retryChipText}>再次分享</Text>
                            </Pressable>
                          </View>
                        ) : qrPayload ? (
                          <View style={styles.qrMatrixWrap}>
                            <QrCodeMatrix
                              value={qrPayload}
                              size={qrSize}
                              ecc={transport === 'pin' ? 'L' : 'M'}
                            />
                            {isLanExpired && (
                              <Pressable
                                onPress={() => void generateSendQr()}
                                style={styles.expiredOverlay}
                              >
                                <Ionicons name="refresh-circle" size={40} color={AppTheme.accent} />
                                <Text style={styles.expiredTitle}>二维码已过期</Text>
                                <Text style={styles.expiredSub}>轻点刷新</Text>
                              </Pressable>
                            )}
                          </View>
                        ) : null}
                      </View>

                      {/* 右侧/下方状态与离线口令 */}
                      <View style={styles.qrMetaCol}>
                        {transport === 'lan' ? (
                          <View style={styles.statusBanner}>
                            <View style={styles.statusLine}>
                              <Ionicons
                                name={lanConsumed ? 'shield-checkmark' : 'time-outline'}
                                size={15}
                                color={
                                  lanConsumed
                                    ? AppTheme.success
                                    : isLanExpired
                                      ? AppTheme.danger
                                      : AppTheme.accent
                                }
                              />
                              <Text style={styles.statusBannerText}>
                                {lanConsumed
                                  ? '✅ 对端已扫码接收完成！'
                                  : isLanExpired
                                    ? '会话已超时自动销毁'
                                    : lanRemainingSec > 0
                                      ? `一次性局域网通道 · ${lanRemainingSec}s 后失效`
                                      : '等待局域网监听就绪…'}
                              </Text>
                            </View>
                            {lanCandidates.length > 0 && !lanConsumed && (
                              <Text style={styles.statusSubText}>
                                局域网加密通道已就绪（已绑定 {lanCandidates.length} 个本地网卡地址，请保持两台设备处于同一 Wi-Fi）
                              </Text>
                            )}
                            {!qrLoading && nativeSupported && !lanConsumed && (
                              <Pressable
                                onPress={() => void generateSendQr()}
                                style={styles.inlineRefreshBtn}
                              >
                                <Ionicons name="refresh" size={13} color={AppTheme.accent} />
                                <Text style={styles.inlineRefreshText}>刷新二维码</Text>
                              </Pressable>
                            )}
                          </View>
                        ) : (
                          <View style={styles.pinDisplayCard}>
                            <Text style={styles.pinCardLabel}>6 位一次性口令</Text>
                            <Text style={styles.pinCardCode}>
                              {offlinePin ? `${offlinePin.slice(0, 3)} ${offlinePin.slice(3)}` : '------'}
                            </Text>
                            <Text style={styles.pinCardHint}>
                              精简包约 {bundleByteLength} B（自动略去历史跳过列表，仅携最新 2 条 NAS 书签）
                            </Text>
                            <View style={styles.pinActions}>
                              <Pressable onPress={() => void handleCopyPin()} style={styles.retryChip}>
                                <Ionicons
                                  name={pinCopied ? 'checkmark' : 'copy-outline'}
                                  size={13}
                                  color={pinCopied ? AppTheme.success : AppTheme.textPrimary}
                                />
                                <Text style={styles.retryChipText}>
                                  {pinCopied ? '已复制' : '复制口令'}
                                </Text>
                              </Pressable>
                              <Pressable
                                onPress={() => void generateSendQr({ forceNewPin: true })}
                                style={styles.retryChip}
                              >
                                <Ionicons name="refresh" size={13} color={AppTheme.textPrimary} />
                                <Text style={styles.retryChipText}>换一组</Text>
                              </Pressable>
                            </View>
                          </View>
                        )}
                      </View>
                    </View>

                    {/* 默认包含项摘要 */}
                    <View style={styles.summaryCard}>
                      <Text style={styles.cardHeading}>本次将分享的内容</Text>
                      <View style={styles.summaryItem}>
                        <Ionicons name="server-outline" size={14} color={AppTheme.accent} />
                        <Text style={styles.summaryText}>
                          NAS 地址与证书指纹：
                          {preview?.hasNasConfig
                            ? `${preview.nasModeLabel}（${preview.maskedNasAccount}，${preview.pinnedCertCount} 张固定证书）`
                            : '暂未配置'}
                        </Text>
                      </View>
                      <View style={styles.summaryItem}>
                        <Ionicons name="images-outline" size={14} color={AppTheme.accentWarm} />
                        <Text style={styles.summaryText}>
                          相册审片预设 / 书签：
                          {preview
                            ? `${preview.presetsCount} 个预设 · ${preview.nasBookmarksCount} 条 NAS 书签`
                            : '读取中…'}
                        </Text>
                      </View>
                      <View style={styles.summaryItem}>
                        <Ionicons name="options-outline" size={14} color={AppTheme.success} />
                        <Text style={styles.summaryText}>
                          全局与浮窗偏好：
                          {preview
                            ? `工具置顶 ${preview.pinnedToolsCount} 项、网速浮窗与 EXIF 偏好`
                            : '工具置顶、网速浮窗与 EXIF 偏好'}
                        </Text>
                      </View>
                      <Text style={styles.safeNote}>
                        始终不导出本机相册 PhotoKit ID 及当前登录 _sid；接收端仅签发独立会话。
                      </Text>
                    </View>

                    {/* 两项独立的敏感凭据二次确认开关 */}
                    <View style={styles.switchCard}>
                      <View style={styles.switchRow}>
                        <View style={styles.switchTextCol}>
                          <Text style={styles.switchTitle}>包含 NAS 登录密码与 2FA 免验令牌</Text>
                          <Text style={styles.switchDesc}>
                            {preview?.hasSavedPassword
                              ? '默认关闭。开启后对端可静默登录并独立签发新会话。'
                              : '当前钥匙串未保存密码，开启仅在已保存凭据时生效。'}
                          </Text>
                        </View>
                        <Switch
                          value={includeNasPassword}
                          onValueChange={handleToggleNasPassword}
                          trackColor={{ false: '#2A2F3D', true: AppTheme.danger }}
                        />
                      </View>

                      <View style={styles.divider} />

                      <View style={styles.switchRow}>
                        <View style={styles.switchTextCol}>
                          <Text style={styles.switchTitle}>包含加密相册访问口令</Text>
                          <Text style={styles.switchDesc}>
                            {preview?.hasAlbumPassphrases
                              ? '默认关闭。开启后对端可直接解锁已保存的加密共享相册。'
                              : '当前暂无已解锁的加密相册口令。'}
                          </Text>
                        </View>
                        <Switch
                          value={includeAlbumPassphrases}
                          onValueChange={handleToggleAlbumPassphrases}
                          trackColor={{ false: '#2A2F3D', true: AppTheme.accentWarm }}
                        />
                      </View>
                    </View>
                  </View>
                ) : (
                  <View style={styles.sectionStack}>
                    {receivePhase.kind === 'scanning' ? (
                      !permission ? (
                        <View style={styles.centerBox}>
                          <ActivityIndicator size="large" color={AppTheme.accent} />
                          <Text style={styles.mutedText}>正在检测相机权限…</Text>
                        </View>
                      ) : !permission.granted ? (
                        <View style={styles.centerBox}>
                          <Ionicons name="camera-outline" size={44} color={AppTheme.textSecondary} />
                          <Text style={styles.emptyTitle}>
                            {canAskCameraAgain
                              ? '需要相机权限以扫描接续码'
                              : '相机权限已在系统设置中关闭'}
                          </Text>
                          <Text style={styles.mutedText}>
                            {canAskCameraAgain
                              ? '相机画面仅在本地实时识别加密接续二维码（局域网直传码或离线口令码），不会拍照或上传。'
                              : '请在系统设置中开启相机访问权限，返回本页后即可直接扫描另一台设备的接续二维码。'}
                          </Text>
                          <View style={styles.actionWidth}>
                            <ActionButton
                              label={canAskCameraAgain ? '授权相机权限' : '打开系统设置'}
                              icon={canAskCameraAgain ? 'camera-outline' : 'settings-outline'}
                              fullWidth
                              onPress={() => {
                                if (canAskCameraAgain) {
                                  void requestPermission();
                                } else {
                                  void Linking.openSettings();
                                }
                              }}
                            />
                          </View>
                        </View>
                      ) : (
                        <View style={styles.scannerWrap}>
                          <View style={styles.cameraBox}>
                            <CameraView
                              style={StyleSheet.absoluteFill}
                              facing="back"
                              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                              onBarcodeScanned={handleBarcodeScanned}
                            />
                            <View style={styles.reticleOverlay} pointerEvents="none">
                              <View style={styles.reticleBox} />
                            </View>
                          </View>
                          <Text style={styles.scanHint}>
                            请对准另一台设备上「分享配置到新设备」展示的二维码
                          </Text>
                        </View>
                      )
                    ) : receivePhase.kind === 'connecting_lan' ? (
                      <View style={styles.centerBox}>
                        <ActivityIndicator size="large" color={AppTheme.accent} />
                        <Text style={styles.emptyTitle}>
                          {receivePhase.statusText ?? '正在局域网安全连接并解密…'}
                        </Text>
                        <Text style={styles.mutedText}>请确保两台设备位于同一 Wi-Fi / 局域网。</Text>
                      </View>
                    ) : receivePhase.kind === 'applying' ? (
                      <View style={styles.centerBox}>
                        <ActivityIndicator size="large" color={AppTheme.success} />
                        <Text style={styles.emptyTitle}>正在合并配置与签发会话…</Text>
                        <Text style={styles.mutedText}>本地已解锁的加密相册口令与本机书签会被保留。</Text>
                      </View>
                    ) : receivePhase.kind === 'pin_prompt' ? (
                      <View style={styles.pinPromptCard}>
                        <Ionicons name="lock-closed-outline" size={30} color={AppTheme.accent} />
                        <Text style={styles.emptyTitle}>输入 6 位离线口令</Text>
                        <Text style={styles.mutedText}>
                          已识别离线口令接续码，请输入发送端屏幕显示的 6 位一次性口令。
                        </Text>
                        <TextInput
                          value={receivePhase.pin}
                          onChangeText={(text) =>
                            setReceivePhase({
                              ...receivePhase,
                              pin: text.replace(/[^\d]/g, '').slice(0, 6),
                              error: undefined,
                            })
                          }
                          placeholder="000000"
                          placeholderTextColor={AppTheme.textSecondary}
                          keyboardType="number-pad"
                          maxLength={6}
                          autoFocus
                          returnKeyType="done"
                          inputAccessoryViewID={
                            Platform.OS === 'ios' ? PIN_INPUT_ACCESSORY_ID : undefined
                          }
                          onSubmitEditing={() => void handleSubmitOfflinePin()}
                          style={styles.pinInput}
                        />
                        {receivePhase.error && (
                          <View style={styles.inlineErrBox}>
                            <Ionicons name="alert-circle" size={15} color={AppTheme.danger} />
                            <Text style={styles.inlineErrText}>{receivePhase.error}</Text>
                          </View>
                        )}
                        <View style={styles.actionWidth}>
                          <ActionButton
                            label={receivePhase.busy ? '正在解密…' : '解密并应用配置'}
                            loading={Boolean(receivePhase.busy)}
                            disabled={Boolean(receivePhase.busy)}
                            fullWidth
                            onPress={() => void handleSubmitOfflinePin()}
                          />
                        </View>
                        <Pressable onPress={handleResetScanner} style={styles.textBtn}>
                          <Text style={styles.textBtnLabel}>重新扫码</Text>
                        </Pressable>
                      </View>
                    ) : receivePhase.kind === 'done' ? (
                      <View style={styles.resultCard}>
                        <Ionicons name="checkmark-circle" size={48} color={AppTheme.success} />
                        <Text style={styles.resultTitle}>已接续来自 {receivePhase.summary.senderLabel} 的配置</Text>
                        <View style={styles.resultList}>
                          <Text style={styles.resultItem}>
                            · NAS 账号：{receivePhase.summary.nasConfigured ? receivePhase.summary.nasAccount : '未携带'}
                            {receivePhase.summary.nasLoggedIn
                              ? '（已静默登录并签发新会话）'
                              : receivePhase.summary.twoFactorRequired
                                ? '（需输入 2FA 动态码完成登录）'
                                : receivePhase.summary.nasConfigured
                                  ? '（已同步地址与证书）'
                                  : ''}
                          </Text>
                          <Text style={styles.resultItem}>
                            · 已合并：{receivePhase.summary.presetsImported} 个预设 ·{' '}
                            {receivePhase.summary.bookmarksImported} 条 NAS 书签 ·{' '}
                            {receivePhase.summary.pinnedToolsImported} 项工具置顶
                          </Text>
                        </View>
                        {receivePhase.summary.twoFactorRequired && (
                          <View style={styles.warnBanner}>
                            <Ionicons name="shield-outline" size={16} color={AppTheme.accentWarm} />
                            <Text style={styles.warnBannerText}>
                              DSM 仍要求此设备完成双重验证（2FA），前往相册整理或 NAS 工具输入 6 位动态码即可恢复访问。
                            </Text>
                          </View>
                        )}
                        {receivePhase.summary.nasLoginError && !receivePhase.summary.twoFactorRequired && (
                          <View style={styles.inlineErrBox}>
                            <Ionicons name="information-circle" size={15} color={AppTheme.accentWarm} />
                            <Text style={[styles.inlineErrText, { color: AppTheme.accentWarm }]}>
                              NAS 静默登录未完成：{receivePhase.summary.nasLoginError}
                            </Text>
                          </View>
                        )}
                        <View style={styles.resultButtons}>
                          <ActionButton
                            label="完成并返回当前页"
                            icon="checkmark-circle-outline"
                            fullWidth
                            onPress={handleClose}
                          />
                          <View
                            style={[
                              styles.resultQuickJumpRow,
                              layout.isCompact && styles.resultQuickJumpCol,
                            ]}
                          >
                            <ActionButton
                              label="前往相册整理"
                              variant="secondary"
                              size="md"
                              icon="images-outline"
                              style={!layout.isCompact ? styles.resultQuickJumpBtn : undefined}
                              fullWidth={layout.isCompact}
                              onPress={handleGoPhotoCull}
                            />
                            <ActionButton
                              label="前往 NAS 下载"
                              variant="secondary"
                              size="md"
                              icon="cloud-download-outline"
                              style={!layout.isCompact ? styles.resultQuickJumpBtn : undefined}
                              fullWidth={layout.isCompact}
                              onPress={handleGoNasDownload}
                            />
                          </View>
                        </View>
                      </View>
                    ) : (
                      <View style={styles.centerBox}>
                        <Ionicons
                          name={
                            receivePhase.info.kind === 'local_network_or_route'
                              ? 'wifi-outline'
                              : 'alert-circle'
                          }
                          size={44}
                          color={receivePhase.canRetryCached ? AppTheme.accentWarm : AppTheme.danger}
                        />
                        <Text style={styles.emptyTitle}>{receivePhase.info.title}</Text>
                        <Text style={styles.mutedText}>{receivePhase.info.description}</Text>
                        {receivePhase.info.technicalDetail ? (
                          <View style={styles.techDetailPill}>
                            <Text style={styles.techDetailText}>
                              {receivePhase.info.technicalDetail}
                            </Text>
                          </View>
                        ) : null}
                        {receivePhase.canRetryCached ? (
                          <View style={styles.errorActionsStack}>
                            <ActionButton
                              label="重试连接"
                              icon="refresh-outline"
                              fullWidth
                              onPress={() => handleRetryLastScan()}
                            />
                            <Text style={styles.cachedQrHint}>
                              已保留刚才扫到的二维码，无需重新扫码
                            </Text>
                            <ActionButton
                              label="重新扫码"
                              variant="secondary"
                              size="md"
                              icon="scan-outline"
                              fullWidth
                              onPress={handleResetScanner}
                            />
                            {receivePhase.info.suggestOfflinePin ? (
                              <Text style={styles.offlineFallbackHint}>
                                若仍无法连接（如访客 Wi-Fi 开启设备隔离），可让发送端切换至「离线口令单码 (跨网兜底)」。
                              </Text>
                            ) : null}
                          </View>
                        ) : (
                          <View style={styles.actionWidth}>
                            <ActionButton
                              label="重新扫码"
                              icon="scan-outline"
                              fullWidth
                              onPress={handleResetScanner}
                            />
                          </View>
                        )}
                      </View>
                    )}
                  </View>
                )}
              </ScrollView>
            </View>
          </View>
        </KeyboardAvoidingView>
      </View>
      <KeyboardDoneAccessory nativeID={PIN_INPUT_ACCESSORY_ID} />
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.78)',
  },
  kav: {
    flex: 1,
  },
  cardWrap: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  card: {
    width: '100%',
    alignSelf: 'center',
    maxHeight: '100%',
    flexShrink: 1,
    backgroundColor: AppTheme.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 16,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    color: AppTheme.textPrimary,
    fontSize: 17,
    fontWeight: '800',
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.surfaceElevated,
  },
  tabRow: {
    flexDirection: 'row',
    backgroundColor: AppTheme.background,
    borderRadius: 12,
    padding: 4,
    gap: 4,
    borderWidth: 1,
    borderColor: AppTheme.border,
    marginBottom: 12,
  },
  tabBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: 9,
  },
  tabBtnActive: {
    backgroundColor: AppTheme.accent,
  },
  tabText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '700',
  },
  tabTextActive: {
    color: '#090D14',
  },
  scroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  scrollContent: {
    paddingBottom: 6,
  },
  sectionStack: {
    gap: 12,
  },
  transportRow: {
    flexDirection: 'row',
    gap: 8,
    flexWrap: 'wrap',
  },
  transportPill: {
    flex: 1,
    minWidth: 140,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
  },
  transportPillActive: {
    borderColor: AppTheme.accent,
    backgroundColor: 'rgba(77,163,255,0.12)',
  },
  transportText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  transportTextActive: {
    color: AppTheme.accent,
    fontWeight: '700',
  },
  qrStage: {
    alignItems: 'center',
    gap: 10,
    backgroundColor: AppTheme.background,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 14,
  },
  qrStageWide: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 18,
  },
  qrFrame: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  qrMatrixWrap: {
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
  },
  qrPlaceholder: {
    borderRadius: 12,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  qrPlaceholderText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
  },
  qrErrorBox: {
    borderRadius: 12,
    backgroundColor: 'rgba(255,107,107,0.08)',
    borderWidth: 1,
    borderColor: AppTheme.danger,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 14,
    gap: 8,
  },
  qrErrorText: {
    color: AppTheme.danger,
    fontSize: 12,
    lineHeight: 17,
    textAlign: 'center',
  },
  consumedBox: {
    borderRadius: 12,
    backgroundColor: 'rgba(74,222,128,0.08)',
    borderWidth: 1,
    borderColor: AppTheme.success,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
    gap: 8,
  },
  consumedTitle: {
    color: AppTheme.success,
    fontSize: 14,
    fontWeight: '800',
    textAlign: 'center',
  },
  consumedSub: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
    textAlign: 'center',
  },
  expiredOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(15,17,23,0.9)',
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  expiredTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  expiredSub: {
    color: AppTheme.accent,
    fontSize: 12,
    fontWeight: '600',
  },
  qrMetaCol: {
    flex: 1,
    width: '100%',
    alignItems: 'center',
  },
  statusBanner: {
    width: '100%',
    alignItems: 'center',
    gap: 4,
  },
  statusLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  statusBannerText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  statusSubText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  inlineRefreshBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: 'rgba(77,163,255,0.12)',
    marginTop: 2,
  },
  inlineRefreshText: {
    color: AppTheme.accent,
    fontSize: 11,
    fontWeight: '700',
  },
  pinDisplayCard: {
    width: '100%',
    backgroundColor: AppTheme.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 12,
    alignItems: 'center',
    gap: 6,
  },
  pinCardLabel: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  pinCardCode: {
    color: AppTheme.accentWarm,
    fontSize: 28,
    fontWeight: '800',
    letterSpacing: 4,
    fontVariant: ['tabular-nums'],
  },
  pinCardHint: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    textAlign: 'center',
    lineHeight: 15,
  },
  pinActions: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 2,
  },
  retryChip: {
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
  retryChipText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  summaryCard: {
    backgroundColor: AppTheme.background,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 12,
    gap: 7,
  },
  cardHeading: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 2,
  },
  summaryItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
  },
  summaryText: {
    flex: 1,
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  safeNote: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 15,
    opacity: 0.85,
    marginTop: 2,
  },
  switchCard: {
    backgroundColor: AppTheme.background,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingVertical: 8,
  },
  switchTextCol: {
    flex: 1,
  },
  switchTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  switchDesc: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 15,
    marginTop: 2,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: AppTheme.border,
  },
  scannerWrap: {
    alignItems: 'center',
    gap: 12,
    paddingVertical: 4,
  },
  cameraBox: {
    width: '100%',
    height: 300,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#000',
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  reticleOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reticleBox: {
    width: 204,
    height: 204,
    borderRadius: 16,
    borderWidth: 2,
    borderColor: 'rgba(77,163,255,0.85)',
    backgroundColor: 'rgba(255,255,255,0.03)',
  },
  scanHint: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    textAlign: 'center',
  },
  centerBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 32,
    paddingHorizontal: 16,
    gap: 10,
    backgroundColor: AppTheme.background,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  emptyTitle: {
    color: AppTheme.textPrimary,
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'center',
  },
  mutedText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
  },
  actionWidth: {
    width: '100%',
    maxWidth: 280,
    marginTop: 6,
  },
  techDetailPill: {
    maxWidth: '100%',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surface,
    marginTop: 2,
  },
  techDetailText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    textAlign: 'center',
  },
  errorActionsStack: {
    width: '100%',
    maxWidth: 300,
    alignItems: 'center',
    gap: 8,
    marginTop: 6,
  },
  cachedQrHint: {
    color: AppTheme.accent,
    fontSize: 11,
    textAlign: 'center',
    marginTop: -2,
  },
  offlineFallbackHint: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
    textAlign: 'center',
    opacity: 0.85,
    marginTop: 2,
  },
  pinPromptCard: {
    alignItems: 'center',
    gap: 10,
    padding: 20,
    backgroundColor: AppTheme.background,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  pinInput: {
    width: 188,
    textAlign: 'center',
    fontSize: 26,
    fontWeight: '800',
    letterSpacing: 6,
    color: AppTheme.textPrimary,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.accent,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
    fontVariant: ['tabular-nums'],
    marginTop: 4,
  },
  inlineErrBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    padding: 9,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.danger,
    backgroundColor: 'rgba(255,107,107,0.08)',
    width: '100%',
  },
  inlineErrText: {
    flex: 1,
    color: AppTheme.danger,
    fontSize: 12,
    lineHeight: 17,
  },
  textBtn: {
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  textBtnLabel: {
    color: AppTheme.accent,
    fontSize: 13,
    fontWeight: '600',
  },
  resultCard: {
    alignItems: 'center',
    gap: 10,
    padding: 20,
    backgroundColor: AppTheme.background,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  resultTitle: {
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '800',
    textAlign: 'center',
  },
  resultList: {
    width: '100%',
    gap: 6,
    backgroundColor: AppTheme.surface,
    borderRadius: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  resultItem: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 18,
  },
  warnBanner: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.accentWarm,
    backgroundColor: 'rgba(255,179,71,0.1)',
  },
  warnBannerText: {
    flex: 1,
    color: AppTheme.accentWarm,
    fontSize: 12,
    lineHeight: 17,
  },
  resultButtons: {
    width: '100%',
    gap: 8,
    marginTop: 4,
  },
  resultQuickJumpRow: {
    width: '100%',
    flexDirection: 'row',
    gap: 8,
  },
  resultQuickJumpCol: {
    flexDirection: 'column',
  },
  resultQuickJumpBtn: {
    flex: 1,
  },
});
