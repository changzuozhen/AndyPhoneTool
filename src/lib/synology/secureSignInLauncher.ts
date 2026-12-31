import * as Linking from 'expo-linking';
import NasTlsClient from 'nas-tls-client';
import { Platform } from 'react-native';

import {
  buildSecureSignInIosUrl,
  SECURE_SIGNIN_ANDROID_PACKAGE,
} from './formEncoding';

export interface LaunchSecureSignInResult {
  ok: boolean;
  platform: 'android' | 'ios' | 'web';
  message?: string;
}

/**
 * 一键拉起群晖 Synology Secure SignIn：
 * - Android：按包名 `com.synology.securesignin` 直接拉起原生 App；
 * - iOS：直接通过 `synology-securesignin://` URL Scheme 拉起原生 App（不做 `canOpenURL` 前置阻断，
 *   以便未重编 `Info.plist` 的旧原生包在 Metro 热更新后仍可尝试调起，失败时进入 catch 提示）；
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
      await Linking.openURL(buildSecureSignInIosUrl());
      return { ok: true, platform: 'ios' };
    } catch {
      return {
        ok: false,
        platform: 'ios',
        message: '未检测到或未能拉起群晖 Secure SignIn，请确认已安装该应用或手动打开复制 6 位动态码',
      };
    }
  }

  return {
    ok: false,
    platform: 'web',
    message: '请在手机端打开 Synology Secure SignIn 复制 6 位动态码',
  };
}
