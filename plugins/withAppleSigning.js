/**
 * Expo Config Plugin：
 * - 当环境变量 `EXPO_IOS_BUNDLE_IDENTIFIER` 存在时覆盖本地 iOS Bundle Identifier（不改动开源 app.json）；
 * - 当环境变量 `EXPO_APPLE_DEVELOPMENT_TEAM` 存在时注入 Automatic 签名与团队 ID。
 */
const { withXcodeProject } = require('expo/config-plugins');

module.exports = function withAppleSigning(config) {
  const customBundleId = (process.env.EXPO_IOS_BUNDLE_IDENTIFIER || '').trim();
  if (customBundleId) {
    config.ios = {
      ...config.ios,
      bundleIdentifier: customBundleId,
    };
  }

  const teamId = (process.env.EXPO_APPLE_DEVELOPMENT_TEAM || '').trim();
  if (!teamId) {
    return config;
  }
  return withXcodeProject(config, (mod) => {
    const project = mod.modResults;
    const configurations = project.pbxXCBuildConfigurationSection();
    for (const key of Object.keys(configurations)) {
      const cfg = configurations[key];
      if (!cfg || typeof cfg !== 'object' || !cfg.buildSettings) continue;
      if (cfg.buildSettings.PRODUCT_BUNDLE_IDENTIFIER) {
        cfg.buildSettings.CODE_SIGN_STYLE = 'Automatic';
        cfg.buildSettings.DEVELOPMENT_TEAM = teamId;
      }
    }
    return mod;
  });
};
