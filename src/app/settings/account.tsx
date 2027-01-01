import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, Text, View } from 'react-native';

import { DeviceHandoffModal } from '@/components/handoff/DeviceHandoffModal';
import { SectionHeader } from '@/components/SectionHeader';
import {
  SettingsSubPageShell,
  SettingsWebConfirmModal,
  ShortcutChip,
  StatusPill,
  SwitchRow,
  navigateSettingsBack,
  settingsSharedStyles as styles,
  useSettingsFeedback,
  type WebConfirmState,
} from '@/components/settings/SettingsSectionPrimitives';
import { AppTheme } from '@/constants/theme';
import type { HandoffApplySummary } from '@/lib/handoff/handoffRuntime';
import { measureQuickImageCacheUsageAsync } from '@/lib/photo-cull/imageCacheManager';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import { buildMaskedNasStatusSummary } from '@/lib/settings/settingsModel';
import {
  clearAllPinnedCertFingerprints,
  inspectNasSharedCredentialStatus,
  logoutAllSynologySessions,
  subscribeNasAuthChanges,
  type NasSharedCredentialStatus,
} from '@/lib/synology/nasKeychain';

export default function SettingsAccountScreen() {
  const router = useRouter();
  const layout = useResponsiveLayout();
  const { banner, showBanner, webConfirm, setWebConfirm, haptic, isMountedRef } =
    useSettingsFeedback();

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [nasStatus, setNasStatus] = useState<NasSharedCredentialStatus | null>(null);
  const [clearDeviceTrustOnLogout, setClearDeviceTrustOnLogout] = useState(false);
  const [handoffModalState, setHandoffModalState] = useState<{
    visible: boolean;
    mode: 'send' | 'receive';
  }>({ visible: false, mode: 'send' });

  const refreshNasStatus = useCallback(async () => {
    try {
      const next = await inspectNasSharedCredentialStatus();
      if (isMountedRef.current) setNasStatus(next);
    } catch {
      // 忽略单次状态读取异常
    }
  }, [isMountedRef]);

  useEffect(() => {
    const unsub = subscribeNasAuthChanges(() => {
      void refreshNasStatus();
    });
    return unsub;
  }, [refreshNasStatus]);

  useFocusEffect(
    useCallback(() => {
      void refreshNasStatus();
    }, [refreshNasStatus]),
  );

  const confirmAction = useCallback(
    (options: WebConfirmState) => {
      if (Platform.OS === 'web') {
        setWebConfirm(options);
        return;
      }
      Alert.alert(options.title, options.message, [
        { text: '取消', style: 'cancel' },
        {
          text: options.confirmLabel,
          style: options.destructive ? 'destructive' : 'default',
          onPress: () => {
            void options.onConfirm();
          },
        },
      ]);
    },
    [setWebConfirm],
  );

  const nasSummary = useMemo(() => {
    if (!nasStatus) return null;
    return buildMaskedNasStatusSummary({
      connectionMode: nasStatus.config.connectionMode,
      scheme: nasStatus.config.scheme,
      hasHost: Boolean(nasStatus.config.host?.trim()),
      hasQuickConnectId: Boolean(nasStatus.config.quickConnectId?.trim()),
      account: nasStatus.config.account,
      resolvedRoute: nasStatus.config.resolvedRoute,
      hasSavedPassword: nasStatus.hasSavedPassword,
      fotoLoggedIn: nasStatus.fotoLoggedIn,
      downloadStationLoggedIn: nasStatus.downloadStationLoggedIn,
      deviceTrusted: nasStatus.deviceTrusted,
      pinnedCertCount: nasStatus.pinnedCertCount,
    });
  }, [nasStatus]);

  const handleRequestLogoutAllNas = useCallback(() => {
    const clearTrust = clearDeviceTrustOnLogout;
    confirmAction({
      title: '退出全部 NAS 会话？',
      message: clearTrust
        ? '将注销 Photos 与 DownloadStation 登录态、清空图片缓存，并清除本机 2FA 免验信任记录。服务器地址与已保存账号密码将保留。'
        : '将注销 Photos 与 DownloadStation 登录态并清空图片缓存。服务器地址、已保存密码与本机 2FA 免验记录将保留。',
      confirmLabel: '确认退出',
      destructive: true,
      onConfirm: async () => {
        setBusyKey('nas-logout');
        try {
          const result = await logoutAllSynologySessions({
            clearDeviceTrust: clearTrust,
            clearImageCache: true,
          });
          await refreshNasStatus();
          await measureQuickImageCacheUsageAsync({ force: true, maxAgeMs: 0 }).catch(() => null);
          haptic('success');
          const remoteParts = [
            result.fotoRemoteLoggedOut ? 'Photos 已远端注销' : 'Photos 本地已清除',
            result.dsRemoteLoggedOut ? 'DS 已远端注销' : 'DS 本地已清除',
          ];
          showBanner('success', `已退出全部 NAS 会话（${remoteParts.join(' · ')}）`);
        } catch {
          showBanner('danger', '退出 NAS 会话失败，请稍后重试');
        } finally {
          if (isMountedRef.current) setBusyKey(null);
        }
      },
    });
  }, [clearDeviceTrustOnLogout, confirmAction, haptic, isMountedRef, refreshNasStatus, showBanner]);

  const handleClearPinnedCerts = useCallback(() => {
    confirmAction({
      title: '清除已固定的 HTTPS 证书指纹？',
      message: '清除后下次连接自签名 HTTPS NAS 时需要重新确认并信任证书指纹。',
      confirmLabel: '确认清除',
      destructive: true,
      onConfirm: async () => {
        setBusyKey('nas-certs');
        try {
          const count = await clearAllPinnedCertFingerprints();
          await refreshNasStatus();
          haptic('success');
          showBanner('success', `已清除 ${count} 条 HTTPS 证书指纹`);
        } catch {
          showBanner('danger', '清除证书指纹失败');
        } finally {
          if (isMountedRef.current) setBusyKey(null);
        }
      },
    });
  }, [confirmAction, haptic, isMountedRef, refreshNasStatus, showBanner]);

  const isBusy = busyKey !== null;

  return (
    <SettingsSubPageShell
      title="账号与安全"
      onBack={() => navigateSettingsBack(router)}
      onRefresh={() => void refreshNasStatus()}
      banner={banner}
      footer={
        <>
          <DeviceHandoffModal
            visible={handoffModalState.visible}
            initialMode={handoffModalState.mode}
            onClose={() => setHandoffModalState((prev) => ({ ...prev, visible: false }))}
            onImportApplied={(summary: HandoffApplySummary) => {
              void refreshNasStatus();
              if (summary.twoFactorRequired) {
                showBanner(
                  'warn',
                  `已接续 ${summary.senderLabel} 的配置（需输入 2FA 动态码完成 NAS 登录）`,
                );
              } else {
                showBanner(
                  'success',
                  `已接续 ${summary.senderLabel} 的配置（${summary.presetsImported} 预设 · ${summary.bookmarksImported} 书签）`,
                );
              }
            }}
          />
          <SettingsWebConfirmModal
            webConfirm={webConfirm}
            onClose={() => setWebConfirm(null)}
          />
        </>
      }
    >
      {/* 跨设备扫码同步 */}
      <View style={styles.handoffCard}>
        <View style={styles.handoffHead}>
          <View style={styles.handoffIconWrap}>
            <Ionicons name="qr-code-outline" size={20} color={AppTheme.accent} />
          </View>
          <View style={styles.handoffTextCol}>
            <Text style={styles.handoffTitle}>跨设备扫码同步</Text>
            <Text style={styles.handoffSubtitle}>
              局域网免密直传 / 离线口令单码 · 同步 NAS 配置、审片预设、书签与偏好（不共享 _sid）
            </Text>
          </View>
        </View>
        <View style={[styles.handoffBtnRow, layout.isCompact && styles.dualBtnColumn]}>
          <Pressable
            style={({ pressed }) => [
              styles.handoffPrimaryBtn,
              !layout.isCompact && styles.flexBtn,
              pressed && styles.pressed,
            ]}
            onPress={() => {
              haptic('selection');
              setHandoffModalState({ visible: true, mode: 'send' });
            }}
          >
            <Ionicons name="share-outline" size={16} color="#090D14" />
            <Text style={styles.handoffPrimaryBtnText}>分享配置到新设备</Text>
          </Pressable>
          <Pressable
            style={({ pressed }) => [
              styles.handoffSecondaryBtn,
              !layout.isCompact && styles.flexBtn,
              pressed && styles.pressed,
            ]}
            onPress={() => {
              haptic('selection');
              setHandoffModalState({ visible: true, mode: 'receive' });
            }}
          >
            <Ionicons name="scan-outline" size={16} color={AppTheme.accent} />
            <Text style={styles.handoffSecondaryBtnText}>扫码接收配置</Text>
          </Pressable>
        </View>
      </View>

      {/* 群晖 NAS 共享账号与安全凭据 */}
      <View style={styles.section}>
        <SectionHeader title="群晖 NAS 共享账号与安全凭据" />
        <View style={styles.card}>
          {nasSummary ? (
            <>
              <View style={styles.nasHeaderRow}>
                <View style={styles.nasIdentity}>
                  <Text style={styles.nasAccountText}>{nasSummary.maskedAccount}</Text>
                  <Text style={styles.nasModeText}>{nasSummary.modeLabel}</Text>
                </View>
                <View
                  style={[
                    styles.statusBadge,
                    {
                      backgroundColor:
                        nasSummary.activeSessionCount > 0
                          ? 'rgba(74,222,128,0.14)'
                          : 'rgba(156,163,175,0.14)',
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.statusBadgeText,
                      {
                        color:
                          nasSummary.activeSessionCount > 0
                            ? AppTheme.success
                            : AppTheme.textSecondary,
                      },
                    ]}
                  >
                    {nasSummary.activeSessionCount > 0
                      ? `${nasSummary.activeSessionCount} 个活跃会话`
                      : nasSummary.configured
                        ? '未登录'
                        : '未配置'}
                  </Text>
                </View>
              </View>

              <View style={styles.badgeGrid}>
                <StatusPill
                  icon="images-outline"
                  label="Photos"
                  value={nasSummary.fotoStatusLabel}
                  active={Boolean(nasStatus?.fotoLoggedIn)}
                />
                <StatusPill
                  icon="download-outline"
                  label="DownloadStation"
                  value={nasSummary.downloadStationStatusLabel}
                  active={Boolean(nasStatus?.downloadStationLoggedIn)}
                />
                <StatusPill
                  icon="shield-checkmark-outline"
                  label="2FA 免验"
                  value={nasSummary.deviceTrustLabel}
                  active={Boolean(nasStatus?.deviceTrusted)}
                />
                <StatusPill
                  icon="lock-closed-outline"
                  label="HTTPS 证书"
                  value={nasSummary.certStatusLabel}
                  active={Boolean(nasStatus && nasStatus.pinnedCertCount > 0)}
                />
              </View>
            </>
          ) : (
            <View style={styles.loadingInline}>
              <ActivityIndicator size="small" color={AppTheme.accent} />
              <Text style={styles.metaCaption}>正在读取脱敏凭据状态…</Text>
            </View>
          )}

          <View style={styles.divider} />

          <SwitchRow
            title="退出时同时清除本机 2FA 免验"
            subtitle="开启后下次登录将需要重新输入 6 位动态码"
            value={clearDeviceTrustOnLogout}
            onValueChange={(v) => {
              haptic('selection');
              setClearDeviceTrustOnLogout(v);
            }}
          />

          <View style={[styles.dualBtnRow, layout.isCompact && styles.dualBtnColumn]}>
            <Pressable
              style={({ pressed }) => [
                styles.dangerBtn,
                !layout.isCompact && styles.flexBtn,
                pressed && styles.pressed,
                isBusy && styles.disabledOpacity,
              ]}
              disabled={isBusy}
              onPress={handleRequestLogoutAllNas}
            >
              {busyKey === 'nas-logout' ? (
                <ActivityIndicator size="small" color={AppTheme.danger} />
              ) : (
                <Ionicons name="log-out-outline" size={16} color={AppTheme.danger} />
              )}
              <Text style={styles.dangerBtnText}>退出全部 NAS 会话</Text>
            </Pressable>

            {nasStatus && nasStatus.pinnedCertCount > 0 ? (
              <Pressable
                style={({ pressed }) => [
                  styles.warnOutlineBtn,
                  !layout.isCompact && styles.flexBtn,
                  pressed && styles.pressed,
                  isBusy && styles.disabledOpacity,
                ]}
                disabled={isBusy}
                onPress={handleClearPinnedCerts}
              >
                {busyKey === 'nas-certs' ? (
                  <ActivityIndicator size="small" color={AppTheme.accentWarm} />
                ) : (
                  <Ionicons name="key-outline" size={16} color={AppTheme.accentWarm} />
                )}
                <Text style={styles.warnOutlineBtnText}>
                  清除已固定 HTTPS 证书指纹（{nasStatus.pinnedCertCount}）
                </Text>
              </Pressable>
            ) : null}
          </View>

          <View style={styles.shortcutRow}>
            <ShortcutChip
              icon="images-outline"
              label="前往相册整理"
              onPress={() => router.navigate('/tools/photo-cull')}
            />
            <ShortcutChip
              icon="download-outline"
              label="前往 NAS 下载"
              onPress={() => router.navigate('/tools/nas-download')}
            />
          </View>
        </View>
      </View>
    </SettingsSubPageShell>
  );
}
