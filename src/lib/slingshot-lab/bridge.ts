export type SlingshotTheme = 'dark' | 'light';

export type SlingshotBridgeEvent =
  | { type: 'ready' }
  | { type: 'export-config'; filename: string; content: string }
  | { type: 'request-import-config' }
  | { type: 'summary'; text: string };

export const SLINGSHOT_BRIDGE_HOST_SOURCE = 'andy-slingshot-host';
export const MAX_EXPORT_CONFIG_BYTES = 128 * 1024;
const MAX_SUMMARY_CHARS = 4096;
const MAX_FILENAME_CHARS = 256;

const LIGHT_DARK_TOKEN = 'light-dark(';
const DARK_ROOT_BG = '#0F1117';
const LIGHT_ROOT_BG = '#F2F5F2';

function isIdentChar(ch: string): boolean {
  return /[A-Za-z0-9_-]/.test(ch);
}

/**
 * 在 CSS 文本中从左括号索引出发查找配对右括号，正确跳过嵌套括号、引号字符串与 CSS 注释。
 */
function findMatchingParen(input: string, openIndex: number): number {
  let depth = 0;
  let quote: '"' | "'" | null = null;
  let inComment = false;

  for (let i = openIndex; i < input.length; i += 1) {
    const ch = input[i];
    const next = i + 1 < input.length ? input[i + 1] : '';

    if (inComment) {
      if (ch === '*' && next === '/') {
        inComment = false;
        i += 1;
      }
      continue;
    }

    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      inComment = true;
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }

  return -1;
}

/**
 * 仅在括号层级为 0 时按逗号拆分函数参数，兼容 rgba(...)、color-mix(...) 等嵌套表达式。
 */
function splitTopLevelArgs(argStr: string): string[] {
  const args: string[] = [];
  let start = 0;
  let depth = 0;
  let quote: '"' | "'" | null = null;
  let inComment = false;

  for (let i = 0; i < argStr.length; i += 1) {
    const ch = argStr[i];
    const next = i + 1 < argStr.length ? argStr[i + 1] : '';

    if (inComment) {
      if (ch === '*' && next === '/') {
        inComment = false;
        i += 1;
      }
      continue;
    }

    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      inComment = true;
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (ch === '(') {
      depth += 1;
    } else if (ch === ')' && depth > 0) {
      depth -= 1;
    } else if (ch === ',' && depth === 0) {
      args.push(argStr.slice(start, i).trim());
      start = i + 1;
    }
  }

  args.push(argStr.slice(start).trim());
  return args;
}

function replaceLightDarkCalls(
  input: string,
  onPair: (lightVal: string, darkVal: string) => string,
): string {
  const lower = input.toLowerCase();
  let cursor = 0;
  let output = '';

  while (cursor < input.length) {
    const matchIndex = lower.indexOf(LIGHT_DARK_TOKEN, cursor);
    if (matchIndex === -1) {
      output += input.slice(cursor);
      break;
    }

    // 避免误匹配类似 my-light-dark(...) 的自定义函数名
    if (matchIndex > 0 && isIdentChar(input[matchIndex - 1])) {
      output += input.slice(cursor, matchIndex + LIGHT_DARK_TOKEN.length);
      cursor = matchIndex + LIGHT_DARK_TOKEN.length;
      continue;
    }

    const openIndex = matchIndex + LIGHT_DARK_TOKEN.length - 1;
    const closeIndex = findMatchingParen(input, openIndex);
    if (closeIndex === -1) {
      output += input.slice(cursor, openIndex + 1);
      cursor = openIndex + 1;
      continue;
    }

    const inner = input.slice(openIndex + 1, closeIndex);
    const args = splitTopLevelArgs(inner);
    if (args.length !== 2 || !args[0] || !args[1]) {
      output += input.slice(cursor, closeIndex + 1);
      cursor = closeIndex + 1;
      continue;
    }

    const expandedLight = replaceLightDarkCalls(args[0], (l) => l);
    const expandedDark = replaceLightDarkCalls(args[1], (_l, d) => d);

    output += input.slice(cursor, matchIndex);
    output += onPair(expandedLight, expandedDark);
    cursor = closeIndex + 1;
  }

  return output;
}

/**
 * 使用平衡括号解析器展开所有 light-dark(lightVal, darkVal) 表达式，兼容任意嵌套函数括号。
 */
export function expandLightDarkCss(html: string, mode: SlingshotTheme): string {
  return replaceLightDarkCalls(html, (lightVal, darkVal) =>
    mode === 'light' ? lightVal : darkVal,
  );
}

/**
 * 在 HTML 片段中仅替换 <style> 块内的 light-dark(...) 为双主题 CSS 变量 --ss-ld-N，
 * 同时确保不会触碰 <script> 块中的任何 JS 代码或模板字符串。
 */
function extractDualThemeCssVariables(
  rawFragmentHtml: string,
  fallbackTheme: SlingshotTheme,
): {
  processedFragment: string;
  lightVarsCss: string;
  darkVarsCss: string;
} {
  const pairToVarName = new Map<string, string>();
  const lightEntries: string[] = [];
  const darkEntries: string[] = [];

  const allocateVar = (lightVal: string, darkVal: string): string => {
    const key = `${lightVal}\0${darkVal}`;
    const existing = pairToVarName.get(key);
    if (existing) {
      return `var(${existing})`;
    }
    const varName = `--ss-ld-${pairToVarName.size}`;
    pairToVarName.set(key, varName);
    lightEntries.push(`  ${varName}: ${lightVal};`);
    darkEntries.push(`  ${varName}: ${darkVal};`);
    return `var(${varName})`;
  };

  // 按 <style>...</style> 与 <script>...</script> 切分，避免污染脚本源码
  const blockPattern = /(<style\b[^>]*>)([\s\S]*?)(<\/style>)|(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi;
  let lastIndex = 0;
  let processed = '';
  let match: RegExpExecArray | null;

  while ((match = blockPattern.exec(rawFragmentHtml)) !== null) {
    if (match.index > lastIndex) {
      const outsideChunk = rawFragmentHtml.slice(lastIndex, match.index);
      processed += expandLightDarkCss(outsideChunk, fallbackTheme);
    }

    if (match[1] !== undefined) {
      // <style> 块：提取双主题变量
      const replacedCss = replaceLightDarkCalls(match[2], allocateVar);
      processed += match[1] + replacedCss + match[3];
    } else {
      // <script> 块：原样保留，绝不损坏 JS 模板字符串或 ${...}
      processed += match[0];
    }

    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < rawFragmentHtml.length) {
    processed += expandLightDarkCss(rawFragmentHtml.slice(lastIndex), fallbackTheme);
  }

  return {
    processedFragment: processed,
    lightVarsCss: lightEntries.join('\n'),
    darkVarsCss: darkEntries.join('\n'),
  };
}

function buildPreBridgeScript(): string {
  return `<script>
(function () {
  var HOST_SOURCE = ${JSON.stringify(SLINGSHOT_BRIDGE_HOST_SOURCE)};
  var MAX_SUMMARY_LENGTH = 2000;
  var THROTTLE_MS = 250;
  var blobRegistry = typeof Map === 'function' ? new Map() : null;

  function postToHost(payload) {
    try {
      if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function') {
        window.ReactNativeWebView.postMessage(JSON.stringify(payload));
        return;
      }
      if (window.parent && window.parent !== window && typeof window.parent.postMessage === 'function') {
        window.parent.postMessage(payload, '*');
      }
    } catch (_) {}
  }

  function setTheme(mode) {
    var next = mode === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.andyTheme = next;
    document.documentElement.style.colorScheme = next;
    return true;
  }

  function importConfigText(jsonText) {
    try {
      var input = document.querySelector('[data-config-file]');
      if (!input) return false;
      var text = typeof jsonText === 'string' ? jsonText : String(jsonText || '');
      var file = new File([text], 'slingshot-config.json', { type: 'application/json' });
      if (typeof DataTransfer === 'function') {
        var transfer = new DataTransfer();
        transfer.items.add(file);
        input.files = transfer.files;
      } else {
        Object.defineProperty(input, 'files', {
          configurable: true,
          value: [file],
        });
      }
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    } catch (_) {
      return false;
    }
  }

  function requestExportConfig() {
    var btn = document.querySelector('[data-action="export-config"]');
    if (btn && typeof btn.click === 'function') {
      btn.click();
      return true;
    }
    return false;
  }

  function resetToDefaults() {
    window.location.reload();
  }

  window.__ANDY_SLINGSHOT_BRIDGE__ = {
    setTheme: setTheme,
    importConfigText: importConfigText,
    requestExportConfig: requestExportConfig,
    resetToDefaults: resetToDefaults,
  };

  // 预缓存 blob URL -> Blob，避免导出后 setTimeout revokeObjectURL(url) 造成异步读取竞态
  if (blobRegistry && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    var nativeCreateObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = function (obj) {
      var url = nativeCreateObjectURL(obj);
      try {
        if (typeof Blob !== 'undefined' && obj instanceof Blob) {
          blobRegistry.set(url, obj);
        }
      } catch (_) {}
      return url;
    };
    if (typeof URL.revokeObjectURL === 'function') {
      var nativeRevokeObjectURL = URL.revokeObjectURL.bind(URL);
      URL.revokeObjectURL = function (url) {
        setTimeout(function () {
          try {
            blobRegistry.delete(url);
          } catch (_) {}
          nativeRevokeObjectURL(url);
        }, 1500);
      };
    }
  }

  // 仅在原生 WebView 下拦截 blob 下载并回传 RN；Web iframe 保留浏览器原生下载
  if (typeof HTMLAnchorElement !== 'undefined' && HTMLAnchorElement.prototype && typeof HTMLAnchorElement.prototype.click === 'function') {
    var nativeAnchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      var href = typeof this.href === 'string' ? this.href : '';
      var hasNativeBridge = Boolean(window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function');
      if (hasNativeBridge && this.download && href.indexOf('blob:') === 0) {
        var filename = this.download || 'slingshot-config.json';
        var cachedBlob = blobRegistry ? blobRegistry.get(href) : null;
        var textPromise = cachedBlob && typeof cachedBlob.text === 'function'
          ? cachedBlob.text()
          : fetch(href).then(function (resp) { return resp.text(); });
        textPromise
          .then(function (content) {
            postToHost({
              type: 'export-config',
              filename: filename,
              content: content,
            });
          })
          .catch(function () {});
        return;
      }
      return nativeAnchorClick.apply(this, arguments);
    };
  }

  // 原生 WebView 下拦截“加载配置”按钮，转交 RN 系统文件选择器
  document.addEventListener('click', function (event) {
    var hasNativeBridge = Boolean(window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function');
    if (!hasNativeBridge) return;
    var target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    var trigger = target.closest('[data-action="load-config"]');
    if (!trigger) return;
    event.preventDefault();
    event.stopPropagation();
    postToHost({ type: 'request-import-config' });
  }, true);

  // 监听来自 Web iframe 宿主窗口的控制指令
  window.addEventListener('message', function (event) {
    var data = event ? event.data : null;
    if (!data || typeof data !== 'object' || data.source !== HOST_SOURCE) return;
    switch (data.action) {
      case 'setTheme':
        setTheme(data.payload);
        break;
      case 'importConfigText':
        importConfigText(data.payload);
        break;
      case 'requestExportConfig':
        requestExportConfig();
        break;
      case 'resetToDefaults':
        resetToDefaults();
        break;
      default:
        break;
    }
  });

  function setupSummaryObserverAndReady() {
    var resultEl = document.querySelector('[data-result]');
    var lastSummary = '';
    var pendingTimer = null;

    function emitSummary() {
      pendingTimer = null;
      if (!resultEl) return;
      var text = (resultEl.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!text || text === lastSummary) return;
      lastSummary = text;
      postToHost({
        type: 'summary',
        text: text.length > MAX_SUMMARY_LENGTH ? text.slice(0, MAX_SUMMARY_LENGTH) : text,
      });
    }

    function scheduleSummary() {
      if (pendingTimer !== null) return;
      pendingTimer = setTimeout(emitSummary, THROTTLE_MS);
    }

    if (resultEl && typeof MutationObserver === 'function') {
      var observer = new MutationObserver(scheduleSummary);
      observer.observe(resultEl, { childList: true, characterData: true, subtree: true });
    }

    postToHost({ type: 'ready' });
    emitSummary();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setupSummaryObserverAndReady, { once: true });
  } else {
    setupSummaryObserverAndReady();
  }
})();
</script>`;
}

/**
 * 构建可离线内嵌到 WebView / iframe 的完整 HTML 文档。
 * 通过 CSS 变量 --ss-ld-N 完整替代 light-dark(...)，既保持 0 残留又支持运行期无刷新切主题。
 */
export function buildEmbeddedSlingshotHtml(
  rawFragmentHtml: string,
  initialTheme: SlingshotTheme,
): string {
  const safeTheme: SlingshotTheme = initialTheme === 'light' ? 'light' : 'dark';
  const { processedFragment, lightVarsCss, darkVarsCss } = extractDualThemeCssVariables(
    rawFragmentHtml,
    safeTheme,
  );

  const hostStyles = `<style data-andy-slingshot-host>
html, body {
  margin: 0;
  padding: 0;
  min-height: 100%;
  touch-action: manipulation;
  -webkit-text-size-adjust: 100%;
}
html[data-andy-theme="dark"] {
  color-scheme: dark;
  background-color: ${DARK_ROOT_BG};
${darkVarsCss}
}
html[data-andy-theme="light"] {
  color-scheme: light;
  background-color: ${LIGHT_ROOT_BG};
${lightVarsCss}
}
html[data-andy-theme="dark"] #slingshot-aim-explainer {
  color-scheme: dark;
}
html[data-andy-theme="light"] #slingshot-aim-explainer {
  color-scheme: light;
}
body {
  padding: 8px 8px calc(36px + env(safe-area-inset-bottom, 0px));
  background-color: transparent;
}
@media (max-width: 820px) {
  body {
    padding: 0 0 calc(36px + env(safe-area-inset-bottom, 0px));
  }
  #slingshot-aim-explainer .ss-shell {
    border-radius: 0;
    border-left: 0;
    border-right: 0;
  }
  #slingshot-aim-explainer [data-action="float-view"],
  #slingshot-aim-explainer [data-action="float-trajectory"] {
    display: none !important;
  }
  #slingshot-aim-explainer .ss-focus[data-floating="true"],
  #slingshot-aim-explainer [data-trajectory-panel][data-floating="true"],
  #slingshot-aim-explainer [data-floating="true"] {
    resize: none !important;
  }
}
</style>`;

  return (
    `<!doctype html>\n` +
    `<html lang="zh-CN" data-andy-theme="${safeTheme}">\n` +
    `<head>\n` +
    `<meta charset="utf-8">\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n` +
    `<title>弹弓弹道实验室</title>\n` +
    hostStyles +
    `\n` +
    buildPreBridgeScript() +
    `\n</head>\n` +
    `<body>\n` +
    processedFragment +
    `\n</body>\n` +
    `</html>`
  );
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 严格校验来自 WebView / iframe 的桥接消息，拦截非法结构与超过 128 KiB 的导出载荷。
 */
export function parseSlingshotBridgeMessage(raw: unknown): SlingshotBridgeEvent | null {
  let payload: unknown = raw;
  if (typeof raw === 'string') {
    try {
      payload = JSON.parse(raw);
    } catch {
      return null;
    }
  }

  if (!isPlainObject(payload) || typeof payload.type !== 'string') {
    return null;
  }

  switch (payload.type) {
    case 'ready':
      return { type: 'ready' };

    case 'request-import-config':
      return { type: 'request-import-config' };

    case 'export-config': {
      if (typeof payload.filename !== 'string' || typeof payload.content !== 'string') {
        return null;
      }
      const filename = payload.filename.replace(/[\r\n\0]/g, '').trim();
      if (!filename || filename.length > MAX_FILENAME_CHARS) {
        return null;
      }
      if (getUtf8ByteLength(payload.content) > MAX_EXPORT_CONFIG_BYTES) {
        return null;
      }
      return {
        type: 'export-config',
        filename,
        content: payload.content,
      };
    }

    case 'summary': {
      if (typeof payload.text !== 'string') {
        return null;
      }
      const text = payload.text.trim();
      if (!text || text.length > MAX_SUMMARY_CHARS) {
        return null;
      }
      return { type: 'summary', text };
    }

    default:
      return null;
  }
}
