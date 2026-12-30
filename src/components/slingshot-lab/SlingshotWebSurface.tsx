import { forwardRef, useImperativeHandle, useRef } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';

import {
  parseSlingshotBridgeMessage,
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

function isExternalHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

export const SlingshotWebSurface = forwardRef<
  SlingshotWebSurfaceHandle,
  SlingshotWebSurfaceProps
>(function SlingshotWebSurface({ html, theme, onBridgeEvent, onLoadEnd }, ref) {
  const webViewRef = useRef<WebView<object>>(null);
  const bgColor = theme === 'light' ? '#F2F5F2' : '#0F1117';

  useImperativeHandle(
    ref,
    () => ({
      setTheme(nextTheme: SlingshotTheme) {
        const script = `window.__ANDY_SLINGSHOT_BRIDGE__ && window.__ANDY_SLINGSHOT_BRIDGE__.setTheme(${JSON.stringify(nextTheme)}); true;`;
        webViewRef.current?.injectJavaScript(script);
      },
      importConfigText(jsonText: string) {
        const script = `window.__ANDY_SLINGSHOT_BRIDGE__ && window.__ANDY_SLINGSHOT_BRIDGE__.importConfigText(${JSON.stringify(jsonText)}); true;`;
        webViewRef.current?.injectJavaScript(script);
      },
      requestExport() {
        const script = `window.__ANDY_SLINGSHOT_BRIDGE__ && window.__ANDY_SLINGSHOT_BRIDGE__.requestExportConfig(); true;`;
        webViewRef.current?.injectJavaScript(script);
      },
      reload() {
        webViewRef.current?.reload();
      },
    }),
    [],
  );

  const handleMessage = (event: WebViewMessageEvent) => {
    const parsed = parseSlingshotBridgeMessage(event.nativeEvent.data);
    if (parsed && onBridgeEvent) {
      onBridgeEvent(parsed);
    }
  };

  const handleShouldStartLoadWithRequest = (request: ShouldStartLoadRequest) => {
    const url = request.url ?? '';
    if (isExternalHttpUrl(url)) {
      void Linking.openURL(url).catch(() => {});
      return false;
    }
    return true;
  };

  return (
    <View style={[styles.container, { backgroundColor: bgColor }]}>
      <WebView<object>
        ref={webViewRef}
        source={{ html }}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled
        allowsInlineMediaPlayback
        bounces={false}
        overScrollMode="never"
        onMessage={handleMessage}
        onLoadEnd={onLoadEnd}
        onShouldStartLoadWithRequest={handleShouldStartLoadWithRequest}
        style={[styles.webview, { backgroundColor: bgColor }]}
        containerStyle={[styles.webview, { backgroundColor: bgColor }]}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  webview: {
    flex: 1,
  },
});
