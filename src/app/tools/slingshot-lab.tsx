import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { ScreenHeader } from '@/components/ScreenHeader';
import {
  SlingshotWebSurface,
  type SlingshotWebSurfaceHandle,
} from '@/components/slingshot-lab/SlingshotWebSurface';
import { AppTheme } from '@/constants/theme';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import {
  buildEmbeddedSlingshotHtml,
  MAX_EXPORT_CONFIG_BYTES,
  type SlingshotBridgeEvent,
  type SlingshotTheme,
} from '@/lib/slingshot-lab/bridge';
import {
  SLINGSHOT_LAB_FRAGMENT_HTML,
  SLINGSHOT_LAB_META,
} from '@/lib/slingshot-lab/slingshotHtmlBundle.generated';

type ToastState = {
  message: string;
  tone: 'info' | 'success' | 'error';
};

function sanitizeExportFilename(rawName: string): string {
  const cleaned = rawName
    .replace(/[\\/:*?"<>|\r\n\0]/g, '_')
    .trim();
  if (!cleaned) return 'slingshot-config.json';
  return cleaned.endsWith('.json') ? cleaned : `${cleaned}.json`;
}

function getUtf8ByteLength(text: string): number {
  if (typeof TextEncoder === 'function') {
    return new TextEncoder().encode(text).length;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function triggerWebBlobDownload(filename: string, content: string): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    return false;
  }
  try {
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

export default function SlingshotLabScreen() {
  const layout = useResponsiveLayout();
  const surfaceRef = useRef<SlingshotWebSurfaceHandle>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readyFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [theme, setTheme] = useState<SlingshotTheme>('dark');
  const themeRef = useRef<SlingshotTheme>(theme);
  themeRef.current = theme;

  const [isReady, setIsReady] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  // 固定初始 HTML，切换深浅色时经桥接指令原地切换 CSS 变量，避免重载 WebView
  const embeddedHtml = useMemo(
    () => buildEmbeddedSlingshotHtml(SLINGSHOT_LAB_FRAGMENT_HTML, 'dark'),
    [],
  );

  const showToast = useCallback(
    (message: string, tone: ToastState['tone'] = 'info') => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
      setToast({ message, tone });
      toastTimerRef.current = setTimeout(() => {
        setToast(null);
        toastTimerRef.current = null;
      }, 2800);
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (readyFallbackTimerRef.current) clearTimeout(readyFallbackTimerRef.current);
    };
  }, []);

  const handleToggleTheme = useCallback(() => {
    const next: SlingshotTheme = themeRef.current === 'dark' ? 'light' : 'dark';
    themeRef.current = next;
    setTheme(next);
    surfaceRef.current?.setTheme(next);
    showToast(next === 'dark' ? '已切换为深色主题' : '已切换为浅色主题', 'info');
  }, [showToast]);

  const handleImportConfig = useCallback(async () => {
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['application/json', 'text/plain', '*/*'],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (picked.canceled || !picked.assets || picked.assets.length === 0) {
        return;
      }

      const asset = picked.assets[0];
      let content = '';
      if (Platform.OS === 'web') {
        if (asset.file && typeof asset.file.text === 'function') {
          content = await asset.file.text();
        } else {
          const response = await fetch(asset.uri);
          content = await response.text();
        }
      } else {
        const pickedFile = new File(asset.uri);
        content = await pickedFile.text();
      }

      if (!content.trim()) {
        showToast('所选配置文件为空', 'error');
        return;
      }
      if (getUtf8ByteLength(content) > MAX_EXPORT_CONFIG_BYTES) {
        showToast('配置文件超过 128 KiB 上限', 'error');
        return;
      }

      surfaceRef.current?.importConfigText(content);
      showToast(`已导入配置：${asset.name}`, 'success');
    } catch (error) {
      const reason = error instanceof Error ? error.message : '读取失败';
      showToast(`导入失败：${reason}`, 'error');
    }
  }, [showToast]);

  const handleExportTrigger = useCallback(() => {
    surfaceRef.current?.requestExport();
    if (Platform.OS === 'web') {
      showToast('已触发配置 JSON 下载', 'success');
    }
  }, [showToast]);

  const handleExportConfigPayload = useCallback(
    async (rawFilename: string, content: string) => {
      const safeFilename = sanitizeExportFilename(rawFilename);
      if (Platform.OS === 'web') {
        if (triggerWebBlobDownload(safeFilename, content)) {
          showToast(`已下载：${safeFilename}`, 'success');
        } else {
          await Clipboard.setStringAsync(content);
          showToast('浏览器下载不可用，已复制配置 JSON 到剪贴板', 'info');
        }
        return;
      }

      try {
        const exportDir = new Directory(Paths.cache, 'slingshot-exports');
        if (exportDir.exists) {
          for (const item of exportDir.list()) {
            if (item instanceof File) {
              item.delete();
            }
          }
        } else {
          exportDir.create({ idempotent: true, intermediates: true });
        }

        const exportFile = new File(exportDir, safeFilename);
        exportFile.create({ intermediates: true, overwrite: true });
        exportFile.write(content);

        const sharePayload =
          Platform.OS === 'ios'
            ? { url: exportFile.uri, title: safeFilename }
            : { title: safeFilename, message: content };
        const result = await Share.share(sharePayload, { subject: safeFilename });
        if (result.action === Share.dismissedAction) {
          showToast('已取消导出分享', 'info');
        } else {
          showToast(`已导出：${safeFilename}`, 'success');
        }
      } catch {
        await Clipboard.setStringAsync(content);
        showToast('分享失败，已复制配置 JSON 到剪贴板', 'info');
      }
    },
    [showToast],
  );

  const handleReset = useCallback(() => {
    setIsReady(false);
    surfaceRef.current?.reload();
    showToast('已重置为默认参数', 'info');
  }, [showToast]);

  const handleLoadEnd = useCallback(() => {
    surfaceRef.current?.setTheme(themeRef.current);
    if (readyFallbackTimerRef.current) {
      clearTimeout(readyFallbackTimerRef.current);
    }
    readyFallbackTimerRef.current = setTimeout(() => {
      setIsReady(true);
      readyFallbackTimerRef.current = null;
    }, 600);
  }, []);

  const handleBridgeEvent = useCallback(
    (event: SlingshotBridgeEvent) => {
      switch (event.type) {
        case 'ready':
          if (readyFallbackTimerRef.current) {
            clearTimeout(readyFallbackTimerRef.current);
            readyFallbackTimerRef.current = null;
          }
          surfaceRef.current?.setTheme(themeRef.current);
          setIsReady(true);
          break;
        case 'request-import-config':
          void handleImportConfig();
          break;
        case 'export-config':
          void handleExportConfigPayload(event.filename, event.content);
          break;
        case 'summary':
          break;
      }
    },
    [handleExportConfigPayload, handleImportConfig],
  );

  const isWide = layout.isWide;
  const surfaceBg = theme === 'light' ? '#F2F5F2' : AppTheme.background;

  const rightSlot = (
    <View style={[styles.actionsRow, isWide && styles.actionsRowWide]}>
      <Pressable
        style={({ pressed }) => [
          styles.actionButton,
          isWide ? styles.actionButtonWide : styles.actionButtonCompact,
          pressed && styles.actionButtonPressed,
        ]}
        onPress={handleToggleTheme}
        accessibilityRole="button"
        accessibilityLabel={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
        hitSlop={4}
      >
        <Ionicons
          name={theme === 'dark' ? 'sunny-outline' : 'moon-outline'}
          size={isWide ? 16 : 15}
          color={AppTheme.textPrimary}
        />
        {isWide ? (
          <Text style={styles.actionLabel}>{theme === 'dark' ? '浅色' : '深色'}</Text>
        ) : null}
      </Pressable>

      <Pressable
        style={({ pressed }) => [
          styles.actionButton,
          isWide ? styles.actionButtonWide : styles.actionButtonCompact,
          pressed && styles.actionButtonPressed,
        ]}
        onPress={() => void handleImportConfig()}
        accessibilityRole="button"
        accessibilityLabel="导入 JSON 配置"
        hitSlop={4}
      >
        <Ionicons
          name="folder-open-outline"
          size={isWide ? 16 : 15}
          color={AppTheme.textPrimary}
        />
        {isWide ? <Text style={styles.actionLabel}>导入</Text> : null}
      </Pressable>

      <Pressable
        style={({ pressed }) => [
          styles.actionButton,
          isWide ? styles.actionButtonWide : styles.actionButtonCompact,
          pressed && styles.actionButtonPressed,
        ]}
        onPress={handleExportTrigger}
        accessibilityRole="button"
        accessibilityLabel="导出 JSON 配置"
        hitSlop={4}
      >
        <Ionicons
          name="download-outline"
          size={isWide ? 16 : 15}
          color={AppTheme.textPrimary}
        />
        {isWide ? <Text style={styles.actionLabel}>导出</Text> : null}
      </Pressable>

      <Pressable
        style={({ pressed }) => [
          styles.actionButton,
          isWide ? styles.actionButtonWide : styles.actionButtonCompact,
          pressed && styles.actionButtonPressed,
        ]}
        onPress={handleReset}
        accessibilityRole="button"
        accessibilityLabel="重置默认值"
        hitSlop={4}
      >
        <Ionicons
          name="refresh-outline"
          size={isWide ? 16 : 15}
          color={AppTheme.textPrimary}
        />
        {isWide ? <Text style={styles.actionLabel}>重置</Text> : null}
      </Pressable>
    </View>
  );

  return (
    <View style={styles.screen}>
      <ScreenHeader
        title="弹弓弹道实验室"
        onBack={() => router.back()}
        rightSlot={rightSlot}
        maxWidth="full"
      />

      {toast ? (
        <View
          style={[
            styles.toastBar,
            toast.tone === 'success' && styles.toastSuccess,
            toast.tone === 'error' && styles.toastError,
          ]}
        >
          <Text style={styles.toastText} numberOfLines={2}>
            {toast.message}
          </Text>
        </View>
      ) : null}

      <View style={[styles.surfaceWrapper, { backgroundColor: surfaceBg }]}>
        <SlingshotWebSurface
          ref={surfaceRef}
          html={embeddedHtml}
          theme={theme}
          onBridgeEvent={handleBridgeEvent}
          onLoadEnd={handleLoadEnd}
        />

        {!isReady ? (
          <View style={[styles.loadingOverlay, { backgroundColor: surfaceBg }]}>
            <ActivityIndicator
              size="small"
              color={theme === 'light' ? '#177E52' : AppTheme.accent}
            />
            <Text
              style={[
                styles.loadingText,
                { color: theme === 'light' ? '#425248' : AppTheme.textSecondary },
              ]}
            >
              正在加载离线弹道实验室（v{SLINGSHOT_LAB_META.schemaVersion}）…
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: AppTheme.background,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  actionsRowWide: {
    gap: 8,
  },
  actionButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 16,
    backgroundColor: AppTheme.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: AppTheme.border,
  },
  actionButtonCompact: {
    width: 28,
    height: 32,
  },
  actionButtonWide: {
    height: 34,
    paddingHorizontal: 10,
    gap: 5,
  },
  actionButtonPressed: {
    opacity: 0.72,
  },
  actionLabel: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  toastBar: {
    marginHorizontal: 12,
    marginTop: 4,
    marginBottom: 4,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: AppTheme.border,
  },
  toastSuccess: {
    borderColor: 'rgba(74, 222, 128, 0.45)',
  },
  toastError: {
    borderColor: 'rgba(255, 107, 107, 0.55)',
  },
  toastText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    textAlign: 'center',
  },
  surfaceWrapper: {
    flex: 1,
    position: 'relative',
  },
  loadingOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  loadingText: {
    fontSize: 13,
  },
});
