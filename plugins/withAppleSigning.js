/**
 * Expo Config Plugin：仅当环境变量 `EXPO_APPLE_DEVELOPMENT_TEAM` 存在时注入 Automatic 签名与团队 ID。
 * 源码中不硬编码任何开发团队 ID，便于多人多机克隆构建。
 */
const { withXcodeProject } = require('expo/config-plugins');

module.exports = function withAppleSigning(config) {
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
