import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  type TextInputInstance,
  View,
} from 'react-native';

import { PrimaryButton } from '@/components/PrimaryButton';
import { AppTheme } from '@/constants/theme';
import { useFloatingDebugPreferences } from '@/lib/diagnostics/debugPreferences';
import {
  copyDiagnosticReportToClipboard,
  exportDiagnosticLogFile,
} from '@/lib/diagnostics/diagnosticExport';
import {
  SECURE_SIGNIN_ANDROID_PACKAGE,
  SECURE_SIGNIN_IOS_SHORTCUT_NAME,
} from '@/lib/synology/formEncoding';
import type { SynologyTlsUntrustedError } from '@/lib/synology/nasKeychain';

export interface NasCertTrustCardProps {
  cert: SynologyTlsUntrustedError;
  busy: boolean;
  accentColor?: string;
  accentTextColor?: string;
  onTrust: () => void;
  onSwitchHttp: () => void;
}

export function NasCertTrustCard({
  cert,
  busy,
  accentColor = AppTheme.accent,
  accentTextColor = '#fff',
  onTrust,
  onSwitchHttp,
}: NasCertTrustCardProps) {
  return (
    <View style={styles.certCard}>
      <View style={styles.certCardHeader}>
        <Ionicons
          name={cert.previousPinnedFingerprint ? 'alert-circle' : 'shield-outline'}
          size={16}
          color={cert.previousPinnedFingerprint ? AppTheme.danger : AppTheme.accentWarm}
        />
        <Text style={styles.certCardTitle}>
          {cert.previousPinnedFingerprint
            ? '证书指纹已变更，请重新确认'
            : '检测到自签名 HTTPS 证书'}
        </Text>
      </View>
      <Text style={styles.certMetaText}>
        主机：{cert.host}:{cert.port}
        {cert.subject ? `（${cert.subject}）` : ''}
      </Text>
      <Text style={styles.certFpLabel}>SHA-256 指纹：</Text>
      <Text selectable style={styles.certFpValue}>
        {cert.fingerprint}
      </Text>
      {cert.previousPinnedFingerprint && (
        <Text style={styles.certChangedHint}>
          先前已信任：{cert.previousPinnedFingerprint}
        </Text>
      )}
      <View style={styles.certActionsRow}>
        <Pressable
          onPress={onTrust}
          disabled={busy}
          style={[
            styles.certPrimaryBtn,
            { backgroundColor: accentColor },
            busy && { opacity: 0.6 },
          ]}
        >
          <Text style={[styles.certPrimaryBtnText, { color: accentTextColor }]}>
            信任此证书并继续登录
          </Text>
        </Pressable>
        <Pressable
          onPress={onSwitchHttp}
          disabled={busy}
          style={[styles.certSecondaryBtn, busy && { opacity: 0.6 }]}
        >
          <Text style={styles.certSecondaryBtnText}>改用 HTTP（5000）登录</Text>
        </Pressable>
      </View>
    </View>
  );
}

export interface NasLoginErrorBoxProps {
  message: string;
  diagnosticDetail?: string | null;
  accentColor?: string;
  showSwitchHttp?: boolean;
  busy?: boolean;
  onSwitchHttp?: () => void;
}

export function NasLoginErrorBox({
  message,
  diagnosticDetail,
  accentColor = AppTheme.accent,
  showSwitchHttp = false,
  busy = false,
  onSwitchHttp,
}: NasLoginErrorBoxProps) {
  const { enabled: floatingDebugEnabled } = useFloatingDebugPreferences();
  const [diagStatus, setDiagStatus] = React.useState<'idle' | 'copied' | 'exported'>('idle');
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const flashStatus = (next: 'copied' | 'exported') => {
    setDiagStatus(next);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setDiagStatus('idle'), 1800);
  };

  return (
    <View style={styles.errorBox}>
      <View style={styles.errorRow}>
        <Ionicons name="alert-circle" size={15} color={AppTheme.danger} />
        <Text style={styles.errorText}>{message}</Text>
      </View>
      {diagnosticDetail ? (
        <Text selectable style={styles.diagnosticText}>
          {diagnosticDetail}
        </Text>
      ) : null}
      <View style={styles.errorActionsRow}>
        {showSwitchHttp && onSwitchHttp ? (
          <Pressable
            onPress={onSwitchHttp}
            disabled={busy}
            style={[styles.inlineActionBtn, busy && { opacity: 0.6 }]}
          >
            <Text style={[styles.inlineActionBtnText, { color: accentColor }]}>
              切换 HTTP（5000）重试
            </Text>
          </Pressable>
        ) : null}
        {!floatingDebugEnabled && (
          <>
            <Pressable
              onPress={() => {
                void copyDiagnosticReportToClipboard().then(() => flashStatus('copied'));
              }}
              style={styles.inlineActionBtn}
            >
              <Text style={[styles.inlineActionBtnText, { color: AppTheme.textSecondary }]}>
                {diagStatus === 'copied' ? '已复制诊断' : '复制诊断'}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => {
                void exportDiagnosticLogFile().then(() => flashStatus('exported'));
              }}
              style={styles.inlineActionBtn}
            >
              <Text style={[styles.inlineActionBtnText, { color: accentColor }]}>
                {diagStatus === 'exported' ? '已调起分享' : '导出日志'}
              </Text>
            </Pressable>
          </>
        )}
      </View>
    </View>
  );
}

export interface NasSessionStatusBarProps {
  connected: boolean;
  account: string;
  connectionLabel: string;
  scopeOrStatusLabel: string;
  deviceTrusted?: boolean;
  canQuickLogin?: boolean;
  busy?: boolean;
  accentColor?: string;
  accentTextColor?: string;
  onPressQuickLogin: () => void;
  onPressSettings: () => void;
  onPressLogout: () => void;
}

export function NasSessionStatusBar({
  connected,
  account,
  connectionLabel,
  scopeOrStatusLabel,
  deviceTrusted = false,
  canQuickLogin = false,
  busy = false,
  accentColor = AppTheme.accentWarm,
  accentTextColor = '#090D14',
  onPressQuickLogin,
  onPressSettings,
  onPressLogout,
}: NasSessionStatusBarProps) {
  const cleanAccount = account.trim();

  return (
    <View style={[styles.sessionBar, connected && styles.sessionBarConnected]}>
      <View style={styles.sessionMainCol}>
        <View style={styles.sessionTopRow}>
          <View
            style={[
              styles.sessionDot,
              { backgroundColor: connected ? AppTheme.success : accentColor },
            ]}
          />
          <Text style={styles.sessionAccountText} numberOfLines={1}>
            {connected
              ? `已连接 · ${cleanAccount || 'NAS 账号'}`
              : canQuickLogin
                ? `未登录 · ${cleanAccount}`
                : '未连接群晖 NAS'}
          </Text>
          {connected && deviceTrusted ? (
            <View style={styles.trustedMiniPill}>
              <Text style={styles.trustedMiniText}>免验设备</Text>
            </View>
          ) : null}
        </View>
        <Text style={styles.sessionSubText} numberOfLines={1}>
          {connected
            ? `${connectionLabel} · ${scopeOrStatusLabel}`
            : canQuickLogin
              ? `${connectionLabel} · 已保存账号密码，点右侧一键登录直达 2FA`
              : '请先配置 NAS 地址/QuickConnect 与 DSM 凭据'}
        </Text>
      </View>

      <View style={styles.sessionActionsRow}>
        {connected ? (
          <>
            <Pressable
              onPress={onPressSettings}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="NAS 连接设置"
              style={({ pressed }) => [styles.sessionIconBtn, pressed && { opacity: 0.72 }]}
            >
              <Ionicons name="settings-outline" size={15} color={AppTheme.textSecondary} />
            </Pressable>
            <Pressable
              onPress={onPressLogout}
              disabled={busy}
              hitSlop={4}
              accessibilityRole="button"
              accessibilityLabel="退出 NAS 会话"
              style={({ pressed }) => [
                styles.sessionLogoutBtn,
                busy && { opacity: 0.55 },
                pressed && { opacity: 0.78 },
              ]}
            >
              <Ionicons name="log-out-outline" size={14} color={AppTheme.danger} />
              <Text style={styles.sessionLogoutText}>退出</Text>
            </Pressable>
          </>
        ) : canQuickLogin ? (
          <>
            <Pressable
              onPress={onPressSettings}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="修改 NAS 账号设置"
              style={({ pressed }) => [styles.sessionIconBtn, pressed && { opacity: 0.72 }]}
            >
              <Ionicons name="create-outline" size={15} color={AppTheme.textSecondary} />
            </Pressable>
            <Pressable
              onPress={onPressQuickLogin}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel="一键登录 NAS"
              style={({ pressed }) => [
                styles.sessionQuickBtn,
                { backgroundColor: accentColor },
                busy && { opacity: 0.6 },
                pressed && { opacity: 0.8 },
              ]}
            >
              {busy ? (
                <ActivityIndicator size="small" color={accentTextColor} />
              ) : (
                <Ionicons name="flash" size={13} color={accentTextColor} />
              )}
              <Text style={[styles.sessionQuickBtnText, { color: accentTextColor }]}>
                {busy ? '登录中' : '一键登录'}
              </Text>
            </Pressable>
          </>
        ) : (
          <Pressable
            onPress={onPressSettings}
            accessibilityRole="button"
            accessibilityLabel="连接 NAS"
            style={({ pressed }) => [
              styles.sessionQuickBtn,
              { backgroundColor: accentColor },
              pressed && { opacity: 0.8 },
            ]}
          >
            <Ionicons name="key-outline" size={13} color={accentTextColor} />
            <Text style={[styles.sessionQuickBtnText, { color: accentTextColor }]}>连接 NAS</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

export interface NasLogoutConfirmModalProps {
  visible: boolean;
  account: string;
  sessionLabel: string;
  clearDeviceTrust: boolean;
  onToggleClearDeviceTrust: () => void;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function NasLogoutConfirmModal({
  visible,
  account,
  sessionLabel,
  clearDeviceTrust,
  onToggleClearDeviceTrust,
  busy = false,
  onCancel,
  onConfirm,
}: NasLogoutConfirmModalProps) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <View style={styles.logoutBackdrop}>
        <View style={styles.logoutCard}>
          <View style={styles.logoutHeader}>
            <Ionicons name="log-out-outline" size={20} color={AppTheme.danger} />
            <Text style={styles.logoutTitle}>退出 {sessionLabel}</Text>
          </View>

          <Text style={styles.logoutDesc}>
            将为账号「{account || '当前账号'}」执行 DSM 注销并清理 Keychain 会话令牌（_sid）、立即清空当前列表与本地临时图片缓存；已保存的服务器地址、账号和密码仍会保留，方便下次一键登录。
          </Text>

          <Pressable
            onPress={onToggleClearDeviceTrust}
            disabled={busy}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: clearDeviceTrust }}
            style={({ pressed }) => [styles.logoutCheckRow, pressed && { opacity: 0.78 }]}
          >
            <Ionicons
              name={clearDeviceTrust ? 'checkbox' : 'square-outline'}
              size={19}
              color={clearDeviceTrust ? AppTheme.accentWarm : AppTheme.textSecondary}
            />
            <Text style={styles.logoutCheckText}>
              同时清除本机 2FA 免验状态（下次登录需验证 6 位动态码）
            </Text>
          </Pressable>

          <View style={styles.logoutActionsRow}>
            <Pressable
              onPress={onCancel}
              disabled={busy}
              style={({ pressed }) => [styles.logoutCancelBtn, pressed && { opacity: 0.75 }]}
            >
              <Text style={styles.logoutCancelText}>取消</Text>
            </Pressable>
            <Pressable
              onPress={onConfirm}
              disabled={busy}
              style={({ pressed }) => [
                styles.logoutConfirmBtn,
                busy && { opacity: 0.6 },
                pressed && { opacity: 0.8 },
              ]}
            >
              {busy ? (
                <ActivityIndicator size="small" color="#090D14" />
              ) : (
                <Text style={styles.logoutConfirmText}>确认退出</Text>
              )}
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

export interface NasOtpStepSectionProps {
  endpointSummary: string;
  noticeText?: string | null;
  otpValue: string;
  onChangeOtp: (text: string) => void;
  otpInputRef: React.RefObject<TextInputInstance | null>;
  inputAccessoryViewID?: string;
  onFocusOtp: () => void;
  onSubmitOtp: () => void;
  clipboardHasContent: boolean;
  clipboardNotice?: string | null;
  onPasteFromClipboard: () => void;
  onOpenSecureSignIn?: () => void;
  onCopyShortcutName?: () => void;
  shortcutGuideExpanded?: boolean;
  onToggleShortcutGuide?: () => void;
  secureSignInNotice?: string | null;
  rememberDevice: boolean;
  onToggleRememberDevice: () => void;
  errorMessage?: string | null;
  diagnosticDetail?: string | null;
  busy: boolean;
  submitLabel: string;
  accentColor?: string;
  onBack: () => void;
}

export function NasOtpStepSection({
  endpointSummary,
  noticeText,
  otpValue,
  onChangeOtp,
  otpInputRef,
  inputAccessoryViewID,
  onFocusOtp,
  onSubmitOtp,
  clipboardHasContent,
  clipboardNotice,
  onPasteFromClipboard,
  onOpenSecureSignIn,
  onCopyShortcutName,
  shortcutGuideExpanded = false,
  onToggleShortcutGuide,
  secureSignInNotice,
  rememberDevice,
  onToggleRememberDevice,
  errorMessage,
  diagnosticDetail,
  busy,
  submitLabel,
  accentColor = AppTheme.accent,
  onBack,
}: NasOtpStepSectionProps) {
  const isIos = Platform.OS === 'ios';
  const isAndroid = Platform.OS === 'android';

  return (
    <View style={styles.otpContainer}>
      <View style={styles.otpHeaderBox}>
        <View style={styles.otpTargetRow}>
          <Ionicons name="shield-checkmark" size={16} color={accentColor} />
          <Text style={styles.otpHeaderTitle}>双重验证（2FA）</Text>
        </View>
        <Text style={styles.otpTargetText} numberOfLines={1}>
          {endpointSummary}
        </Text>
        <Text style={styles.otpDesc}>
          {noticeText ||
            '点击下方按钮打开 Synology Secure SignIn 复制 6 位动态码，切回本应用后将自动填入并完成登录。'}
        </Text>
      </View>

      {onOpenSecureSignIn ? (
        <View style={styles.secureSignInBox}>
          <Pressable
            onPress={onOpenSecureSignIn}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="一键打开 Synology Secure SignIn"
            style={({ pressed }) => [
              styles.secureSignInBtn,
              { borderColor: `${accentColor}88`, backgroundColor: `${accentColor}1C` },
              busy && { opacity: 0.6 },
              pressed && { opacity: 0.8 },
            ]}
          >
            <Ionicons name="open-outline" size={16} color={accentColor} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.secureSignInBtnTitle, { color: accentColor }]}>
                一键打开 Synology Secure SignIn
              </Text>
              <Text style={styles.secureSignInBtnSub}>
                {isAndroid
                  ? `按包名 ${SECURE_SIGNIN_ANDROID_PACKAGE} 拉起 · 复制后切回自动登录`
                  : isIos
                    ? `运行快捷指令「${SECURE_SIGNIN_IOS_SHORTCUT_NAME}」· 复制后切回自动登录`
                    : '请在手机端打开 Secure SignIn 复制 6 位验证码'}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={15} color={accentColor} />
          </Pressable>

          {secureSignInNotice ? (
            <Text style={styles.secureSignInNoticeText}>{secureSignInNotice}</Text>
          ) : null}

          {isIos && onToggleShortcutGuide ? (
            <View style={styles.shortcutGuideWrap}>
              <Pressable
                onPress={onToggleShortcutGuide}
                style={styles.shortcutGuideToggle}
              >
                <Ionicons name="help-circle-outline" size={14} color={AppTheme.textSecondary} />
                <Text style={styles.shortcutGuideToggleText}>
                  {shortcutGuideExpanded
                    ? '收起 iOS 快捷指令配置说明'
                    : `首次使用需配置 iOS 快捷指令「${SECURE_SIGNIN_IOS_SHORTCUT_NAME}」`}
                </Text>
                <Ionicons
                  name={shortcutGuideExpanded ? 'chevron-up' : 'chevron-down'}
                  size={14}
                  color={AppTheme.textSecondary}
                />
              </Pressable>

              {shortcutGuideExpanded ? (
                <View style={styles.shortcutGuideBody}>
                  <Text style={styles.shortcutGuideStep}>
                    1. 打开系统「快捷指令」App，点右上角「+」新建快捷指令。
                  </Text>
                  <Text style={styles.shortcutGuideStep}>
                    2. 添加操作「打开 App」，选择「Secure SignIn」。
                  </Text>
                  <Text style={styles.shortcutGuideStep}>
                    3. 将快捷指令精确命名为「{SECURE_SIGNIN_IOS_SHORTCUT_NAME}」，保存后即可在此一键拉起；在 Secure SignIn 复制 6 位验证码切回即自动登录。
                  </Text>
                  {onCopyShortcutName ? (
                    <Pressable
                      onPress={onCopyShortcutName}
                      style={styles.copyShortcutNameBtn}
                    >
                      <Ionicons name="copy-outline" size={13} color={accentColor} />
                      <Text style={[styles.copyShortcutNameText, { color: accentColor }]}>
                        复制名称：{SECURE_SIGNIN_IOS_SHORTCUT_NAME}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}

      {clipboardHasContent && otpValue.length < 6 && (
        <Pressable
          onPress={onPasteFromClipboard}
          accessibilityRole="button"
          accessibilityLabel="直接读取剪贴板并填入 6 位验证码"
          style={({ pressed }) => [
            styles.clipboardBanner,
            { borderColor: `${accentColor}80`, backgroundColor: `${accentColor}14` },
            pressed && { opacity: 0.78 },
          ]}
        >
          <Ionicons name="clipboard-outline" size={16} color={accentColor} />
          <Text style={[styles.clipboardBannerText, { color: accentColor }]}>
            检测到剪贴板有内容 · 点此直接读取并填入 6 位验证码
          </Text>
        </Pressable>
      )}

      <View style={styles.fieldGroup}>
        <Text style={styles.fieldLabel}>6 位动态验证码</Text>
        <View style={styles.otpInputRow}>
          <TextInput
            ref={otpInputRef}
            value={otpValue}
            onChangeText={onChangeOtp}
            placeholder="请输入 6 位数字"
            placeholderTextColor={AppTheme.textSecondary}
            keyboardType="number-pad"
            textContentType="oneTimeCode"
            autoComplete="one-time-code"
            maxLength={6}
            returnKeyType="done"
            submitBehavior="blurAndSubmit"
            inputAccessoryViewID={inputAccessoryViewID}
            onFocus={onFocusOtp}
            onSubmitEditing={onSubmitOtp}
            style={[styles.input, styles.otpInput]}
          />
          <Pressable
            onPress={onPasteFromClipboard}
            accessibilityRole="button"
            accessibilityLabel="从剪贴板粘贴验证码"
            style={({ pressed }) => [styles.pasteBtn, pressed && { opacity: 0.75 }]}
          >
            <Ionicons name="clipboard-outline" size={14} color={accentColor} />
            <Text style={[styles.pasteBtnText, { color: accentColor }]}>粘贴</Text>
          </Pressable>
        </View>
        {clipboardNotice ? (
          <Text style={styles.clipboardNoticeText}>{clipboardNotice}</Text>
        ) : null}
      </View>

      <Pressable
        onPress={onToggleRememberDevice}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: rememberDevice }}
        style={({ pressed }) => [styles.rememberRow, pressed && { opacity: 0.78 }]}
      >
        <Ionicons
          name={rememberDevice ? 'checkbox' : 'square-outline'}
          size={19}
          color={rememberDevice ? accentColor : AppTheme.textSecondary}
        />
        <Text style={styles.rememberText}>记住此设备（下次登录免验证码）</Text>
      </Pressable>

      {errorMessage ? (
        <NasLoginErrorBox
          message={errorMessage}
          diagnosticDetail={diagnosticDetail}
          accentColor={accentColor}
        />
      ) : null}

      <PrimaryButton
        label={busy ? '正在验证...' : submitLabel}
        onPress={onSubmitOtp}
        disabled={busy}
      />

      <Pressable
        onPress={onBack}
        disabled={busy}
        style={({ pressed }) => [styles.backStepBtn, pressed && { opacity: 0.72 }]}
      >
        <Text style={styles.backStepText}>← 返回修改地址或账号密码</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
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
    borderRadius: 10,
    paddingVertical: 9,
    alignItems: 'center',
  },
  certPrimaryBtnText: {
    fontSize: 12,
    fontWeight: '800',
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
  errorBox: {
    gap: 7,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.danger,
    backgroundColor: AppTheme.background,
  },
  errorRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
  },
  errorText: {
    flex: 1,
    color: AppTheme.danger,
    fontSize: 12,
    lineHeight: 17,
  },
  diagnosticText: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    lineHeight: 14,
  },
  errorActionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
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
    fontSize: 12,
    fontWeight: '600',
  },
  otpContainer: {
    gap: 10,
  },
  otpHeaderBox: {
    gap: 4,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
  },
  otpTargetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  otpHeaderTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  otpTargetText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  otpDesc: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 2,
  },
  clipboardBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
  },
  clipboardBannerText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 16,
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
  otpInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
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
  otpInput: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: 3,
    fontVariant: ['tabular-nums'],
  },
  pasteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 44,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
  },
  pasteBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  clipboardNoticeText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    paddingLeft: 2,
  },
  rememberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 2,
  },
  rememberText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  backStepBtn: {
    alignSelf: 'center',
    paddingVertical: 6,
    paddingHorizontal: 10,
  },
  backStepText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  sessionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: '#141720',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  sessionBarConnected: {
    borderColor: 'rgba(74,222,128,0.38)',
    backgroundColor: 'rgba(74,222,128,0.06)',
  },
  sessionMainCol: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  sessionTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sessionDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  sessionAccountText: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '800',
    flexShrink: 1,
  },
  trustedMiniPill: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 999,
    backgroundColor: 'rgba(74,222,128,0.16)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(74,222,128,0.5)',
  },
  trustedMiniText: {
    color: AppTheme.success,
    fontSize: 9,
    fontWeight: '800',
  },
  sessionSubText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  sessionActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  sessionIconBtn: {
    width: 30,
    height: 30,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sessionLogoutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    height: 30,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: 'rgba(255,107,107,0.55)',
    backgroundColor: 'rgba(255,107,107,0.14)',
  },
  sessionLogoutText: {
    color: AppTheme.danger,
    fontSize: 12,
    fontWeight: '800',
  },
  sessionQuickBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 11,
    height: 30,
    borderRadius: 9,
  },
  sessionQuickBtnText: {
    fontSize: 12,
    fontWeight: '800',
  },
  logoutBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.72)',
    justifyContent: 'center',
    paddingHorizontal: 22,
  },
  logoutCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 18,
    gap: 12,
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
  },
  logoutHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  logoutTitle: {
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '800',
  },
  logoutDesc: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 18,
  },
  logoutCheckRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
    borderRadius: 10,
    backgroundColor: AppTheme.background,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  logoutCheckText: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 17,
  },
  logoutActionsRow: {
    flexDirection: 'row',
    gap: 10,
    paddingTop: 2,
  },
  logoutCancelBtn: {
    flex: 1,
    height: 42,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoutCancelText: {
    color: AppTheme.textSecondary,
    fontSize: 13,
    fontWeight: '700',
  },
  logoutConfirmBtn: {
    flex: 1,
    height: 42,
    borderRadius: 11,
    backgroundColor: AppTheme.danger,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoutConfirmText: {
    color: '#090D14',
    fontSize: 13,
    fontWeight: '800',
  },
  secureSignInBox: {
    gap: 6,
  },
  secureSignInBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 11,
    borderWidth: 1,
  },
  secureSignInBtnTitle: {
    fontSize: 13,
    fontWeight: '800',
  },
  secureSignInBtnSub: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    marginTop: 2,
  },
  secureSignInNoticeText: {
    color: AppTheme.accentWarm,
    fontSize: 11,
    lineHeight: 16,
    paddingLeft: 2,
  },
  shortcutGuideWrap: {
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
    overflow: 'hidden',
  },
  shortcutGuideToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  shortcutGuideToggleText: {
    flex: 1,
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  shortcutGuideBody: {
    paddingHorizontal: 10,
    paddingBottom: 10,
    gap: 5,
  },
  shortcutGuideStep: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
  copyShortcutNameBtn: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 3,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.surfaceElevated,
  },
  copyShortcutNameText: {
    fontSize: 11,
    fontWeight: '700',
  },
});
