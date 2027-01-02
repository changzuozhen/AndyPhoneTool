/**
 * 统一的 SecureStore / Keychain 安全读写包装：
 * - 原生端优先使用 `SecureStore.AFTER_FIRST_UNLOCK` 以支持退后台时的自动同步/备份，失败时自动无选项降级重试；
 * - Web 预览端不落盘敏感信息（可选内存会话兜底或直接跳过持久化）。
 */
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

export async function writeSecureStoreAfterFirstUnlock(
  key: string,
  value: string,
  webMemoryStore?: Map<string, string>,
): Promise<void> {
  if (Platform.OS === 'web') {
    webMemoryStore?.set(key, value);
    return;
  }
  try {
    await SecureStore.setItemAsync(key, value, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
    });
  } catch {
    await SecureStore.setItemAsync(key, value);
  }
}

export async function readSecureStoreSafe(
  key: string,
  webMemoryStore?: Map<string, string>,
): Promise<string | null> {
  if (Platform.OS === 'web') {
    return webMemoryStore?.get(key) ?? null;
  }
  try {
    return await SecureStore.getItemAsync(key);
  } catch {
    return null;
  }
}

export async function deleteSecureStoreSafe(
  key: string,
  webMemoryStore?: Map<string, string>,
): Promise<void> {
  if (Platform.OS === 'web') {
    webMemoryStore?.delete(key);
    return;
  }
  try {
    await SecureStore.deleteItemAsync(key);
  } catch {
    // 忽略不存在或平台异常
  }
}
