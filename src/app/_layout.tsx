import 'react-native-gesture-handler';
import { useFonts } from 'expo-font';
import * as Linking from 'expo-linking';
import { DarkTheme, type Href, Stack, ThemeProvider, usePathname, useRouter } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import 'react-native-reanimated';

import { FloatingDebugOverlay } from '@/components/diagnostics/FloatingDebugOverlay';
import { AppTheme } from '@/constants/theme';
import {
  flushAppLogsSync,
  logErrorEvent,
  logLifecycleEvent,
  logNavEvent,
} from '@/lib/diagnostics/appLogger';
import { hydratePerfMonitorPreferences } from '@/lib/diagnostics/perfMonitorPrefs';
import {
  applyPerfHudPresetSelection,
  getPerfHudConfigSync,
  getPerfHudSnapshotSync,
  hydratePerfHudPreferences,
  setPerfHudContextLabel,
  updatePerfHudPreferences,
} from '@/lib/diagnostics/perfHudPrefs';
import { PERF_HUD_PRESETS, type PerfHudPresetId } from '@/lib/diagnostics/perfHudModel';
import {
  flushPendingGlobalNasPushOnBackground,
  initGlobalNasAutoSyncRuntime,
  triggerGlobalNasAutoPullCheck,
} from '@/lib/photo-cull/nasCullSyncRuntime';
import { scheduleBackgroundCacheGc } from '@/lib/storage/cacheGcScheduler';
import {
  getCachedStorageCachePolicy,
  loadStorageCachePolicy,
} from '@/lib/storage/storageInspector';
import {
  appDebugRegistry,
  handleIncomingDebugControlUrl,
  initDebugBridge,
  persistLatestDebugSnapshot,
  pollMailboxCommandOnce,
  startMailboxPollingIfEligible,
  stopMailboxPolling,
  updateDebugAppContext,
} from '@/lib/diagnostics/debugBridgeRuntime';
import { isDebugControlUrl } from '@/lib/diagnostics/debugRegistryLogic';

export { ErrorBoundary } from 'expo-router';

export const unstable_settings = {
  initialRouteName: '(tabs)',
};

SplashScreen.preventAutoHideAsync();

const navigationTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: AppTheme.background,
    card: AppTheme.surface,
    text: AppTheme.textPrimary,
    border: AppTheme.border,
    primary: AppTheme.accent,
  },
};

function AppDiagnosticsObserver() {
  const pathname = usePathname();
  const prevPathRef = useRef<string | null>(null);
  const enteredAtRef = useRef<number>(Date.now());
  const prevAppStateRef = useRef(AppState.currentState);

  useEffect(() => {
    initDebugBridge();
    void pollMailboxCommandOnce();
    startMailboxPollingIfEligible();
    void loadStorageCachePolicy();
    void hydratePerfMonitorPreferences();
    void hydratePerfHudPreferences();
    const disposeAutoSync = initGlobalNasAutoSyncRuntime();
    const disposeHudSnapshot = appDebugRegistry.registerSnapshotProvider(
      'perfHud',
      () => ({
        config: getPerfHudConfigSync(),
        latest: getPerfHudSnapshotSync(),
      }),
      '应用内性能 HUD',
    );
    const disposeHudToggle = appDebugRegistry.registerAction({
      name: 'perfHud.toggle',
      label: '开关应用内性能 HUD',
      description: '启停原生透传性能监控浮窗（支持 args.enabled 指定）',
      group: 'diag',
      run: async (args) => {
        const cur = getPerfHudConfigSync();
        const enabled =
          typeof args?.enabled === 'boolean' ? args.enabled : !cur.enabled;
        const next = await updatePerfHudPreferences({ enabled });
        return { enabled: next.enabled, layout: next.layout, theme: next.theme };
      },
    });
    const disposeHudPreset = appDebugRegistry.registerAction({
      name: 'perfHud.preset',
      label: '切换性能 HUD 预设',
      description: '套用审片细条 / 随身微胶囊 / 渲染哨兵 / 隐形帧率标',
      group: 'diag',
      run: async (args) => {
        const raw = typeof args?.preset === 'string' ? args.preset : 'cull_strip';
        const matched = PERF_HUD_PRESETS.find((item) => item.id === raw);
        const id: PerfHudPresetId = matched ? matched.id : 'cull_strip';
        const next = await applyPerfHudPresetSelection(id, { autoEnable: true });
        return { preset: id, enabled: next.enabled, layout: next.layout, theme: next.theme };
      },
    });
    void triggerGlobalNasAutoPullCheck('app_startup');
    return () => {
      stopMailboxPolling();
      disposeAutoSync();
      disposeHudSnapshot();
      disposeHudToggle();
      disposeHudPreset();
    };
  }, []);

  useEffect(() => {
    updateDebugAppContext({ pathname });
    setPerfHudContextLabel(pathname);
    const now = Date.now();
    const prev = prevPathRef.current;
    if (prev !== pathname) {
      const dwellMs = prev ? Math.max(0, now - enteredAtRef.current) : undefined;
      logNavEvent('nav.route_change', prev ? `页面切换：${prev} -> ${pathname}` : `进入首页：${pathname}`, {
        durationMs: dwellMs,
        meta: {
          from: prev ?? null,
          to: pathname,
          ...(dwellMs !== undefined ? { dwellMs } : {}),
        },
      });
      prevPathRef.current = pathname;
      enteredAtRef.current = now;
      if (
        prev !== null &&
        (pathname.startsWith('/tools/') || pathname === '/settings' || pathname === '/')
      ) {
        void triggerGlobalNasAutoPullCheck('route_enter', { minIntervalMs: 8_000 });
      }
    }
  }, [pathname]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      const prevState = prevAppStateRef.current;
      prevAppStateRef.current = nextState;
      updateDebugAppContext({ appState: String(nextState) });
      logLifecycleEvent('lifecycle.app_state', `应用状态变更：${prevState} -> ${nextState}`, {
        meta: { from: prevState, to: nextState, path: prevPathRef.current },
      });
      if (nextState === 'active') {
        startMailboxPollingIfEligible();
        void pollMailboxCommandOnce();
      } else {
        stopMailboxPolling();
      }
      if (prevState !== 'active' && nextState === 'active') {
        void triggerGlobalNasAutoPullCheck('app_foreground', { minIntervalMs: 6_000 });
      } else if (nextState === 'background') {
        void flushPendingGlobalNasPushOnBackground();
        try {
          if (getCachedStorageCachePolicy().autoEnforceOnBackground) {
            scheduleBackgroundCacheGc('app_background', { useBackgroundTask: true });
          }
        } catch {
          // 后台缓存配额裁剪异常不阻塞生命周期
        }
        flushAppLogsSync();
        void persistLatestDebugSnapshot();
      } else if (nextState === 'inactive') {
        if (prevState === 'active') {
          void flushPendingGlobalNasPushOnBackground();
        }
        flushAppLogsSync();
      }
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    type GlobalErrorUtils = {
      getGlobalHandler?: () => (error: unknown, isFatal?: boolean) => void;
      setGlobalHandler?: (handler: (error: unknown, isFatal?: boolean) => void) => void;
    };
    const errorUtils = (globalThis as { ErrorUtils?: GlobalErrorUtils }).ErrorUtils;
    if (!errorUtils?.getGlobalHandler || !errorUtils?.setGlobalHandler) return;
    const prevHandler = errorUtils.getGlobalHandler();
    const wrappedHandler = (err: unknown, isFatal?: boolean) => {
      const name = err instanceof Error ? err.name : 'UnknownError';
      const msg = err instanceof Error ? err.message : String(err);
      const stack =
        err instanceof Error && err.stack
          ? err.stack.split('\n').slice(0, 6).join('\n')
          : undefined;
      logErrorEvent('error.unhandled_js', `全局未捕获异常 (${name}): ${msg}`, {
        meta: {
          isFatal: Boolean(isFatal),
          name,
          path: prevPathRef.current,
          ...(stack ? { stack } : {}),
        },
      });
      flushAppLogsSync();
      prevHandler?.(err, isFatal);
    };
    errorUtils.setGlobalHandler(wrappedHandler);
    return () => {
      errorUtils.setGlobalHandler?.(prevHandler);
    };
  }, []);

  return null;
}

export default function RootLayout() {
  const [loaded, error] = useFonts({
    SpaceMono: require('../assets/fonts/SpaceMono-Regular.ttf'),
  });

  useEffect(() => {
    if (error) throw error;
  }, [error]);

  useEffect(() => {
    if (loaded) {
      SplashScreen.hideAsync();
    }
  }, [loaded]);

  const router = useRouter();

  useEffect(() => {
    return appDebugRegistry.registerAction({
      name: 'nav.goto',
      label: '跳转页面路由',
      description: '跳转到指定 Expo Router 路径（如 /tools/photo-cull）',
      group: 'nav',
      run: (args) => {
        const rawPath =
          typeof args?.path === 'string' && args.path.trim() ? args.path.trim() : '/';
        logNavEvent('debug.nav.goto', `调试台触发路由跳转 -> ${rawPath}`, {
          meta: { path: rawPath },
        });
        router.push(rawPath as Href);
        return { navigatedTo: rawPath };
      },
    });
  }, [router]);

  useEffect(() => {
    const handleIncomingUrl = (rawUrl: string | null) => {
      if (!rawUrl) return;
      if (isDebugControlUrl(rawUrl)) {
        void handleIncomingDebugControlUrl(rawUrl);
        return;
      }
      if (rawUrl.toLowerCase().startsWith('magnet:')) {
        logNavEvent('nav.deep_link', '收到磁力链深链唤醒并跳转下载器', {
          meta: { scheme: 'magnet', length: rawUrl.length },
        });
        router.push({ pathname: '/tools/nas-download', params: { magnet: rawUrl } } as unknown as Href);
      }
    };

    void Linking.getInitialURL().then(handleIncomingUrl);
    const sub = Linking.addEventListener('url', (ev) => handleIncomingUrl(ev.url));
    return () => sub.remove();
  }, [router]);

  if (!loaded) {
    return null;
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ThemeProvider value={navigationTheme}>
        <StatusBar style="light" />
        <AppDiagnosticsObserver />
        <Stack screenOptions={{ statusBarStyle: 'light' }}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen
            name="tools/camera-flash"
            options={{ headerShown: false, presentation: 'fullScreenModal', statusBarStyle: 'light' }}
          />
          <Stack.Screen name="tools/device-info" options={{ headerShown: false }} />
          <Stack.Screen name="tools/net-speed" options={{ headerShown: false }} />
          <Stack.Screen
            name="tools/photo-cull"
            options={{ headerShown: false, presentation: 'fullScreenModal', statusBarStyle: 'light' }}
          />
          <Stack.Screen
            name="tools/photo-map-tour"
            options={{ headerShown: false, presentation: 'fullScreenModal', statusBarStyle: 'light' }}
          />
          <Stack.Screen name="tools/nas-download" options={{ headerShown: false }} />
          <Stack.Screen name="tools/slingshot-lab" options={{ headerShown: false }} />
          <Stack.Screen name="tools/design-system" options={{ headerShown: false }} />
          <Stack.Screen name="tools/nas-sync-probe" options={{ headerShown: false }} />
          <Stack.Screen name="tools/synology-api-lab" options={{ headerShown: false }} />
          <Stack.Screen
            name="tools/storage-center"
            options={{ headerShown: false, presentation: 'modal' }}
          />
          <Stack.Screen
            name="settings"
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="settings/account"
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="settings/cull"
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="settings/storage"
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="settings/monitor"
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="settings/appearance"
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="settings/diagnostics"
            options={{ headerShown: false }}
          />
        </Stack>
        <FloatingDebugOverlay />
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}
