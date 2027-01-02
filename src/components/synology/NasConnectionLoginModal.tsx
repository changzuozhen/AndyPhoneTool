import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { KeyboardDoneAccessory } from '@/components/KeyboardDoneAccessory';
import {
  NasCertTrustCard,
  NasLoginErrorBox,
  NasOtpStepSection,
} from '@/components/NasLoginStatusCards';
import { NasPasswordInput } from '@/components/NasPasswordInput';
import { ActionButton, SegmentedControl } from '@/components/ui';
import { AppTheme, DesignTokens, computeMinTouchHitSlop } from '@/constants/theme';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import { sanitizeOtpCode } from '@/lib/synology/formEncoding';
import { normalizeQuickConnectId } from '@/lib/synology/quickConnectLogic';
import type { SynologyAuthController } from '@/lib/synology/useSynologyAuthController';

const COMPACT_HIT_SLOP = computeMinTouchHitSlop(28);

export interface NasConnectionLoginModalProps {
  auth: SynologyAuthController;
  /** 唯一 iOS InputAccessoryView 前缀，保证每个 TextInput 严格 1:1 挂载 KeyboardDoneAccessory */
  accessoryIdPrefix: string;
  title?: string;
  hintText?: string;
  accountPlaceholder?: string;
  submitLabel?: string;
  otpSubmitLabel?: string;
  logoutLabel?: string;
  accentTone?: 'accent' | 'warm';
}

export function NasConnectionLoginModal({
  auth,
  accessoryIdPrefix,
  title = '连接群晖 NAS',
  hintText = '凭据仅加密存放在本机系统钥匙串，与相册滑卡整理模块共享连接配置。',
  accountPlaceholder = '请输入群晖 DSM 账号',
  submitLabel = '登录并连接',
  otpSubmitLabel = '验证并登录',
  logoutLabel = '退出当前会话',
  accentTone = 'accent',
}: NasConnectionLoginModalProps): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();

  const accentColor = accentTone === 'warm' ? AppTheme.accentWarm : AppTheme.accent;
  const ids = {
    qcId: `${accessoryIdPrefix}-qcid-kb`,
    host: `${accessoryIdPrefix}-host-kb`,
    port: `${accessoryIdPrefix}-port-kb`,
    account: `${accessoryIdPrefix}-account-kb`,
    password: `${accessoryIdPrefix}-password-kb`,
    otp: `${accessoryIdPrefix}-otp-kb`,
  };
  const iosAccessoryId = (id: string) => (Platform.OS === 'ios' ? id : undefined);

  return (
    <Modal
      visible={auth.loginOpen}
      transparent
      animationType="slide"
      onRequestClose={auth.closeLoginModal}
    >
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
                <Text style={styles.modalTitle}>{title}</Text>
                <View style={styles.modalHeaderActions}>
                  <Pressable
                    onPress={Keyboard.dismiss}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel="收起键盘"
                    style={({ pressed }) => [
                      styles.dismissKbBtn,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Ionicons
                      name="chevron-down"
                      size={14}
                      color={AppTheme.textSecondary}
                    />
                    <Text style={styles.dismissKbText}>收起键盘</Text>
                  </Pressable>
                  <Pressable
                    onPress={auth.closeLoginModal}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel="关闭弹窗"
                    style={({ pressed }) => [
                      styles.modalCloseBtn,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Ionicons name="close" size={18} color={AppTheme.textSecondary} />
                  </Pressable>
                </View>
              </View>

              <ScrollView
                ref={auth.refs.scrollRef}
                style={styles.modalScroll}
                contentContainerStyle={styles.modalScrollContent}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                showsVerticalScrollIndicator={false}
              >
                {hintText ? <Text style={styles.modalHint}>{hintText}</Text> : null}

                {auth.loginStep === 'otp' ? (
                  <NasOtpStepSection
                    endpointSummary={auth.loginEndpointSummary}
                    noticeText={auth.otpRequiredNotice}
                    otpValue={auth.otpInput}
                    onChangeOtp={(text) => {
                      auth.setOtpInput(sanitizeOtpCode(text));
                      auth.clearLoginErrors();
                      auth.setClipboardNotice(null);
                    }}
                    otpInputRef={auth.refs.otpInputRef}
                    inputAccessoryViewID={iosAccessoryId(ids.otp)}
                    onFocusOtp={() => {
                      setTimeout(
                        () => auth.refs.scrollRef.current?.scrollToEnd({ animated: true }),
                        120,
                      );
                    }}
                    onSubmitOtp={auth.handleOtpSubmit}
                    clipboardHasContent={auth.clipboardHasContent}
                    clipboardNotice={auth.clipboardNotice}
                    onPasteFromClipboard={() => void auth.handlePasteOtpFromClipboard()}
                    onOpenSecureSignIn={() => void auth.handleOpenSecureSignIn()}
                    secureSignInNotice={auth.secureSignInNotice}
                    rememberDevice={auth.rememberDevice}
                    onToggleRememberDevice={() => auth.setRememberDevice((v) => !v)}
                    errorMessage={auth.loginError}
                    diagnosticDetail={auth.loginErrorDetail}
                    busy={auth.authBusy}
                    submitLabel={otpSubmitLabel}
                    accentColor={accentColor}
                    onBack={() => {
                      auth.setLoginStep('credentials');
                      auth.clearLoginErrors();
                      auth.setClipboardNotice(null);
                    }}
                  />
                ) : (
                  <>
                    <SegmentedControl
                      tone={accentTone}
                      size="sm"
                      value={auth.connectionMode}
                      onChange={(next) => {
                        auth.setConnectionMode(next);
                        auth.clearLoginErrors();
                        auth.setPendingCertTrust(null);
                      }}
                      options={[
                        { value: 'quickconnect', label: 'QuickConnect' },
                        { value: 'direct', label: '直连 IP / 域名' },
                      ]}
                    />

                    {auth.connectionMode === 'quickconnect' ? (
                      <View style={styles.fieldGroup}>
                        <Text style={styles.fieldLabel}>QuickConnect ID</Text>
                        <TextInput
                          ref={auth.refs.qcIdInputRef}
                          value={auth.qcIdInput}
                          onChangeText={(text) => {
                            auth.setQcIdInput(text);
                            auth.clearLoginErrors();
                            auth.setPendingCertTrust(null);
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
                          inputAccessoryViewID={iosAccessoryId(ids.qcId)}
                          onSubmitEditing={() => auth.refs.accountInputRef.current?.focus()}
                          style={styles.input}
                        />
                        <Text style={styles.modalHint}>
                          在家自动优先局域网高速直连，外出自动切换群晖中继穿透。
                        </Text>
                      </View>
                    ) : (
                      <>
                        <SegmentedControl
                          tone={accentTone}
                          size="sm"
                          value={auth.schemeInput}
                          onChange={(s) => {
                            auth.setSchemeInput(s);
                            auth.clearLoginErrors();
                            auth.setPendingCertTrust(null);
                            if (auth.portInput === '5001' || auth.portInput === '5000') {
                              auth.setPortInput(s === 'https' ? '5001' : '5000');
                            }
                          }}
                          options={[
                            { value: 'https', label: 'HTTPS (加密推荐)' },
                            { value: 'http', label: 'HTTP (局域网明文)' },
                          ]}
                        />

                        <View style={styles.fieldGroup}>
                          <Text style={styles.fieldLabel}>NAS 地址（局域网 IP 或域名）</Text>
                          <TextInput
                            ref={auth.refs.hostInputRef}
                            value={auth.hostInput}
                            onChangeText={(text) => {
                              auth.setHostInput(text);
                              auth.clearLoginErrors();
                              auth.setPendingCertTrust(null);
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
                            inputAccessoryViewID={iosAccessoryId(ids.host)}
                            onSubmitEditing={() => auth.refs.portInputRef.current?.focus()}
                            style={styles.input}
                          />
                          {auth.suspiciousHostHint ? (
                            <View style={styles.hostWarnBoxCol}>
                              <View style={styles.hostWarnRow}>
                                <Ionicons
                                  name="warning-outline"
                                  size={14}
                                  color={AppTheme.accentWarm}
                                />
                                <Text style={styles.hostWarnText}>
                                  {auth.suspiciousHostHint}
                                </Text>
                              </View>
                              {auth.canOfferQuickConnectSwitch ? (
                                <Pressable
                                  onPress={() => {
                                    const parsedId = normalizeQuickConnectId(auth.hostInput);
                                    if (parsedId) auth.setQcIdInput(parsedId);
                                    auth.setConnectionMode('quickconnect');
                                    auth.clearLoginErrors();
                                    auth.setPendingCertTrust(null);
                                  }}
                                  hitSlop={COMPACT_HIT_SLOP}
                                  accessibilityRole="button"
                                  style={({ pressed }) => [
                                    styles.inlineActionBtn,
                                    pressed && styles.pressed,
                                  ]}
                                >
                                  <Text
                                    style={[
                                      styles.inlineActionBtnText,
                                      { color: accentColor },
                                    ]}
                                  >
                                    改用 QuickConnect 模式登录
                                  </Text>
                                </Pressable>
                              ) : null}
                            </View>
                          ) : null}
                        </View>

                        <View style={styles.fieldGroup}>
                          <Text style={styles.fieldLabel}>端口</Text>
                          <TextInput
                            ref={auth.refs.portInputRef}
                            value={auth.portInput}
                            onChangeText={(text) => {
                              auth.setPortInput(text);
                              auth.clearLoginErrors();
                              auth.setPendingCertTrust(null);
                            }}
                            placeholder={auth.schemeInput === 'https' ? '5001' : '5000'}
                            placeholderTextColor={AppTheme.textSecondary}
                            keyboardType="number-pad"
                            textContentType="none"
                            autoComplete="off"
                            importantForAutofill="no"
                            returnKeyType="next"
                            submitBehavior="submit"
                            inputAccessoryViewID={iosAccessoryId(ids.port)}
                            onSubmitEditing={() => auth.refs.accountInputRef.current?.focus()}
                            style={styles.input}
                          />
                        </View>
                      </>
                    )}

                    <View style={styles.fieldGroup}>
                      <Text style={styles.fieldLabel}>DSM 账号</Text>
                      <TextInput
                        ref={auth.refs.accountInputRef}
                        value={auth.accountInput}
                        onChangeText={(text) => {
                          auth.setAccountInput(text);
                          auth.clearLoginErrors();
                        }}
                        placeholder={accountPlaceholder}
                        placeholderTextColor={AppTheme.textSecondary}
                        autoCapitalize="none"
                        autoCorrect={false}
                        spellCheck={false}
                        textContentType="username"
                        autoComplete="username"
                        returnKeyType="next"
                        submitBehavior="submit"
                        inputAccessoryViewID={iosAccessoryId(ids.account)}
                        onSubmitEditing={() => auth.refs.passwordInputRef.current?.focus()}
                        style={styles.input}
                      />
                    </View>

                    <View style={styles.fieldGroup}>
                      <Text style={styles.fieldLabel}>DSM 密码</Text>
                      <NasPasswordInput
                        ref={auth.refs.passwordInputRef}
                        value={auth.passwordInput}
                        onChangeText={(text) => {
                          auth.setPasswordInput(text);
                          auth.clearLoginErrors();
                        }}
                        visible={auth.showPassword}
                        onToggleVisible={() => auth.setShowPassword((v) => !v)}
                        accentColor={accentColor}
                        placeholder="请输入 DSM 密码"
                        returnKeyType="done"
                        submitBehavior="blurAndSubmit"
                        inputAccessoryViewID={iosAccessoryId(ids.password)}
                        onFocus={() => {
                          setTimeout(
                            () => auth.refs.scrollRef.current?.scrollToEnd({ animated: true }),
                            120,
                          );
                        }}
                        onSubmitEditing={() => void auth.handleLoginSubmit({ otpCode: '' })}
                      />
                    </View>

                    {auth.pendingCertTrust ? (
                      <NasCertTrustCard
                        cert={auth.pendingCertTrust}
                        busy={auth.authBusy}
                        accentColor={accentColor}
                        accentTextColor={DesignTokens.text.onBright}
                        onTrust={() => void auth.handleTrustCertAndLogin()}
                        onSwitchHttp={() => void auth.handleSwitchHttpAndLogin()}
                      />
                    ) : null}

                    {auth.loginError && !auth.pendingCertTrust ? (
                      <NasLoginErrorBox
                        message={auth.loginError}
                        diagnosticDetail={auth.loginErrorDetail}
                        accentColor={accentColor}
                        showSwitchHttp={auth.loginCanSwitchHttp}
                        busy={auth.authBusy}
                        onSwitchHttp={() => void auth.handleSwitchHttpAndLogin()}
                      />
                    ) : null}

                    <ActionButton
                      label={
                        auth.authBusy
                          ? auth.resolvingStage || '正在验证连接…'
                          : submitLabel
                      }
                      variant={accentTone === 'warm' ? 'warm' : 'primary'}
                      loading={auth.authBusy}
                      disabled={auth.authBusy}
                      fullWidth
                      onPress={() => void auth.handleLoginSubmit({ otpCode: '' })}
                    />

                    {auth.hasTrustedDevice ? (
                      <View style={styles.trustedCertRow}>
                        <Ionicons
                          name="checkmark-circle-outline"
                          size={13}
                          color={AppTheme.success}
                        />
                        <Text style={styles.trustedCertText}>
                          已记住本机可信设备 · 免重复输入 2FA 动态码
                        </Text>
                        <Pressable
                          onPress={() => void auth.handleClearTrustedDevice()}
                          hitSlop={COMPACT_HIT_SLOP}
                        >
                          <Text style={styles.trustedCertClear}>清除</Text>
                        </Pressable>
                      </View>
                    ) : null}

                    {auth.pinnedFingerprint &&
                    auth.schemeInput === 'https' &&
                    auth.connectionMode === 'direct' ? (
                      <View style={styles.trustedCertRow}>
                        <Ionicons
                          name="shield-checkmark-outline"
                          size={13}
                          color={AppTheme.success}
                        />
                        <Text style={styles.trustedCertText}>
                          已信任当前 NAS 自签名 HTTPS 证书
                        </Text>
                        <Pressable
                          onPress={() => void auth.handleClearPinnedCert()}
                          hitSlop={COMPACT_HIT_SLOP}
                        >
                          <Text style={styles.trustedCertClear}>清除信任</Text>
                        </Pressable>
                      </View>
                    ) : null}
                  </>
                )}

                <View style={styles.modalFooterRow}>
                  {auth.sid ? (
                    <Pressable onPress={auth.openLogoutModal} hitSlop={COMPACT_HIT_SLOP}>
                      <Text style={styles.logoutLinkText}>{logoutLabel}</Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    onPress={auth.closeLoginModal}
                    hitSlop={COMPACT_HIT_SLOP}
                    style={styles.closeFooterBtn}
                  >
                    <Text style={styles.closeFooterText}>关闭</Text>
                  </Pressable>
                </View>
              </ScrollView>
            </View>
          </View>
        </KeyboardAvoidingView>
      </View>

      {auth.loginStep === 'otp' ? (
        <KeyboardDoneAccessory nativeID={ids.otp} />
      ) : auth.connectionMode === 'quickconnect' ? (
        <>
          <KeyboardDoneAccessory nativeID={ids.qcId} />
          <KeyboardDoneAccessory nativeID={ids.account} />
          <KeyboardDoneAccessory nativeID={ids.password} />
        </>
      ) : (
        <>
          <KeyboardDoneAccessory nativeID={ids.host} />
          <KeyboardDoneAccessory nativeID={ids.port} />
          <KeyboardDoneAccessory nativeID={ids.account} />
          <KeyboardDoneAccessory nativeID={ids.password} />
        </>
      )}
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalBackdrop: {
    flex: 1,
    backgroundColor: AppTheme.overlayScrim,
  },
  modalKav: {
    flex: 1,
  },
  modalCardWrap: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  modalCard: {
    width: '100%',
    maxHeight: '90%',
    backgroundColor: AppTheme.surface,
    borderRadius: DesignTokens.radius.xxl,
    borderWidth: 1,
    borderColor: AppTheme.border,
    overflow: 'hidden',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: AppTheme.border,
  },
  modalTitle: {
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '700',
  },
  modalHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dismissKbBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.borderInteractive,
  },
  dismissKbText: {
    color: AppTheme.textSecondary,
    fontSize: 11.5,
    fontWeight: '600',
  },
  modalCloseBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.surfaceElevated,
  },
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
  },
  modalScroll: {
    maxHeight: '100%',
  },
  modalScrollContent: {
    padding: 16,
    gap: 13,
  },
  modalHint: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  fieldGroup: {
    gap: 6,
  },
  fieldLabel: {
    color: AppTheme.textSecondary,
    fontSize: 12.5,
    fontWeight: '600',
  },
  input: {
    backgroundColor: DesignTokens.surface.recessed,
    borderRadius: DesignTokens.radius.lg,
    borderWidth: 1,
    borderColor: AppTheme.border,
    paddingHorizontal: 12,
    paddingVertical: 11,
    color: AppTheme.textPrimary,
    fontSize: 14,
  },
  hostWarnBoxCol: {
    backgroundColor: DesignTokens.readOnly.badgeWarmBg,
    borderRadius: DesignTokens.radius.md,
    borderWidth: 1,
    borderColor: 'rgba(255, 179, 71, 0.35)',
    padding: 10,
    gap: 6,
  },
  hostWarnRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
  },
  hostWarnText: {
    flex: 1,
    color: AppTheme.accentWarm,
    fontSize: 12,
    lineHeight: 17,
  },
  inlineActionBtn: {
    alignSelf: 'flex-start',
    paddingVertical: 3,
  },
  inlineActionBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  trustedCertRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: DesignTokens.radius.md,
    backgroundColor: DesignTokens.surface.recessed,
  },
  trustedCertText: {
    flex: 1,
    color: AppTheme.textSecondary,
    fontSize: 11.5,
  },
  trustedCertClear: {
    color: AppTheme.danger,
    fontSize: 11.5,
    fontWeight: '700',
  },
  modalFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 4,
  },
  logoutLinkText: {
    color: AppTheme.danger,
    fontSize: 13,
    fontWeight: '600',
  },
  closeFooterBtn: {
    marginLeft: 'auto',
  },
  closeFooterText: {
    color: AppTheme.textSecondary,
    fontSize: 13,
  },
});
