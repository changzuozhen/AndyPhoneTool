import { isDebugControlUrl } from '@/lib/diagnostics/debugRegistryLogic';

/**
 * 拦截 `andyphonetool://debug-ctl?...` 控制深链，防止 Expo Router 跳到 unmatched 页面。
 * App 已打开时返回 null 保留当前页面栈；冷启动时回到根路由，真正动作执行由 RootLayout Linking 处理。
 */
export function redirectSystemPath({
  path,
  initial,
}: {
  path: string;
  initial: boolean;
}): string | null {
  if (isDebugControlUrl(path)) {
    return initial ? '/' : null;
  }
  return path;
}
