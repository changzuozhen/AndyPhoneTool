import {
  createElement,
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { StyleSheet, View } from 'react-native';

import {
  parseSlingshotBridgeMessage,
  SLINGSHOT_BRIDGE_HOST_SOURCE,
  type SlingshotBridgeEvent,
  type SlingshotTheme,
} from '@/lib/slingshot-lab/bridge';

export type SlingshotWebSurfaceHandle = {
  setTheme: (theme: SlingshotTheme) => void;
  importConfigText: (jsonText: string) => void;
  requestExport: () => void;
  reload: () => void;
};

export type SlingshotWebSurfaceProps = {
  html: string;
  theme: SlingshotTheme;
  onBridgeEvent?: (event: SlingshotBridgeEvent) => void;
  onLoadEnd?: () => void;
};

type HostAction =
  | 'setTheme'
  | 'importConfigText'
  | 'requestExportConfig'
  | 'resetToDefaults';

export const SlingshotWebSurface = forwardRef<
  SlingshotWebSurfaceHandle,
  SlingshotWebSurfaceProps
>(function SlingshotWebSurface({ html, theme, onBridgeEvent, onLoadEnd }, ref) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const onBridgeEventRef = useRef(onBridgeEvent);
  onBridgeEventRef.current = onBridgeEvent;

  const bgColor = theme === 'light' ? '#F2F5F2' : '#0F1117';

  const postToIframe = (action: HostAction, payload?: unknown) => {
    const target = iframeRef.current?.contentWindow;
    if (!target) return;
    target.postMessage(
      {
        source: SLINGSHOT_BRIDGE_HOST_SOURCE,
        action,
        payload,
      },
      '*',
    );
  };

  useImperativeHandle(
    ref,
    () => ({
      setTheme(nextTheme: SlingshotTheme) {
        postToIframe('setTheme', nextTheme);
      },
      importConfigText(jsonText: string) {
        postToIframe('importConfigText', jsonText);
      },
      requestExport() {
        postToIframe('requestExportConfig');
      },
      reload() {
        setReloadKey((prev) => prev + 1);
      },
    }),
    [],
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleMessage = (event: MessageEvent) => {
      const iframeWindow = iframeRef.current?.contentWindow;
      if (iframeWindow && event.source !== iframeWindow) {
        return;
      }
      const parsed = parseSlingshotBridgeMessage(event.data);
      if (parsed && onBridgeEventRef.current) {
        onBridgeEventRef.current(parsed);
      }
    };
    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
    };
  }, []);

  const iframeNode = createElement('iframe', {
    key: reloadKey,
    ref: iframeRef,
    srcDoc: html,
    title: '弹弓弹道实验室',
    sandbox: 'allow-scripts allow-downloads allow-same-origin allow-forms allow-modals',
    onLoad: () => {
      onLoadEnd?.();
    },
    style: {
      width: '100%',
      height: '100%',
      border: '0',
      display: 'block',
      backgroundColor: bgColor,
    },
  });

  return <View style={[styles.container, { backgroundColor: bgColor }]}>{iframeNode}</View>;
});

const styles = StyleSheet.create({
  container: {
    flex: 1,
    width: '100%',
    height: '100%',
  },
});
