/**
 * Expo Config Plugin：将 iOS Info.plist 的 CFBundleURLSchemes 统一归一化为小写并去重。
 *
 * 背景：@expo/config-plugins 的 withScheme 会把混合大小写的 ios.bundleIdentifier
 * （如 com.changzuozhen.AndyPhoneTool.dev）追加进 CFBundleURLSchemes；而 @expo/cli 的
 * simctl.js 用 `new URL(url).protocol` 把 scheme 转小写后写入
 * com.apple.launchservices.schemeapproval.plist，导致 iPadOS 27.3 的 lsd 大小写敏感查表失败，
 * 弹出系统模态确认框「在“AndyPhoneTool”中打开？」。
 */
const { withInfoPlist } = require('expo/config-plugins');

function normalizeLowercaseUrlTypes(urlTypes) {
  if (!Array.isArray(urlTypes)) return urlTypes;
  return urlTypes.map((entry) => {
    if (!entry || typeof entry !== 'object' || !Array.isArray(entry.CFBundleURLSchemes)) {
      return entry;
    }
    const seen = new Set();
    const normalized = [];
    for (const raw of entry.CFBundleURLSchemes) {
      if (typeof raw !== 'string') continue;
      const lower = raw.trim().toLowerCase();
      if (!lower || seen.has(lower)) continue;
      seen.add(lower);
      normalized.push(lower);
    }
    return {
      ...entry,
      CFBundleURLSchemes: normalized,
    };
  });
}

function withLowercaseUrlSchemes(config) {
  return withInfoPlist(config, (mod) => {
    if (Array.isArray(mod.modResults.CFBundleURLTypes)) {
      mod.modResults.CFBundleURLTypes = normalizeLowercaseUrlTypes(mod.modResults.CFBundleURLTypes);
    }
    return mod;
  });
}

module.exports = withLowercaseUrlSchemes;
module.exports.normalizeLowercaseUrlTypes = normalizeLowercaseUrlTypes;
