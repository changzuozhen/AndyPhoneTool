import * as Linking from 'expo-linking';
import NasTlsClient from 'nas-tls-client';
import { Platform } from 'react-native';

import {
  buildSecureSignInShortcutUrl,
  SECURE_SIGNIN_ANDROID_PACKAGE,
  SECURE_SIGNIN_IOS_SHORTCUT_NAME,
} from './formEncoding';

export interface LaunchSecureSignInResult {
  ok: boolean;
  platform: 'android' | 'ios' | 'web';
  message?: string;
}

/**
 * 一键拉起群晖 Synology Secure SignIn：
 * - Android：按包名 `com.synology.securesignin` 直接拉起原生 App；
 * - iOS：通过 `shortcuts://run-shortcut?name=打开SecureSignIn` 运行用户快捷指令；
 * - Web：返回人工操作指引。
 */
export async function launchSynologySecureSignIn(): Promise<LaunchSecureSignInResult> {
  if (Platform.OS === 'android') {
    const launched = await NasTlsClient.launchAppPackageAsync(SECURE_SIGNIN_ANDROID_PACKAGE);
    if (launched) {
      return { ok: true, platform: 'android' };
    }
    return {
      ok: false,
      platform: 'android',
      message: `未检测到群晖 Secure SignIn（${SECURE_SIGNIN_ANDROID_PACKAGE}），请确认已安装或手动复制 6 位动态码`,
    };
  }

  if (Platform.OS === 'ios') {
    try {
      await Linking.openURL(buildSecureSignInShortcutUrl(SECURE_SIGNIN_IOS_SHORTCUT_NAME));
      return { ok: true, platform: 'ios' };
    } catch {
      return {
        ok: false,
        platform: 'ios',
        message: `未能运行快捷指令「${SECURE_SIGNIN_IOS_SHORTCUT_NAME}」，请按下方说明在系统「快捷指令」App 中创建`,
      };
    }
  }

  return {
    ok: false,
    platform: 'web',
    message: '请在手机端打开 Synology Secure SignIn 复制 6 位动态码',
  };
}
