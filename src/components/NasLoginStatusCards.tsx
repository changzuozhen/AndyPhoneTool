import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { PrimaryButton } from '@/components/PrimaryButton';
import { AppTheme } from '@/constants/theme';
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
    </View>
  );
}

export interface NasOtpStepSectionProps {
  endpointSummary: string;
  noticeText?: string | null;
  otpValue: string;
  onChangeOtp: (text: string) => void;
  otpInputRef: React.RefObject<TextInput | null>;
  inputAccessoryViewID?: string;
  onFocusOtp: () => void;
  onSubmitOtp: () => void;
  clipboardHasContent: boolean;
  clipboardNotice?: string | null;
  onPasteFromClipboard: () => void;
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
  rememberDevice,
  onToggleRememberDevice,
  errorMessage,
  diagnosticDetail,
  busy,
  submitLabel,
  accentColor = AppTheme.accent,
  onBack,
}: NasOtpStepSectionProps) {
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
            '请打开 Synology Secure SignIn 的「验证码」页或身份验证器，复制 6 位动态码完成验证。'}
        </Text>
      </View>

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
});
