/**
 * Expo Config Plugin：将 CocoaPods 所有 Target（含 resource_bundles）的
 * IPHONEOS_DEPLOYMENT_TARGET 抬升至不低于 16.4，避免 Xcode 27+ 拒绝 < 15.0 的旧 Pod 目标。
 */
const { withPodfile } = require('expo/config-plugins');

const MIN_IOS_DEPLOYMENT_TARGET = '16.4';
const MARKER = '# [withIosDeploymentTarget]';

const RUBY_SNIPPET = [
  `    ${MARKER}`,
  '    installer.pods_project.targets.each do |target|',
  '      target.build_configurations.each do |build_config|',
  "        current_target = build_config.build_settings['IPHONEOS_DEPLOYMENT_TARGET']",
  `        if current_target && Gem::Version.new(current_target) < Gem::Version.new('${MIN_IOS_DEPLOYMENT_TARGET}')`,
  `          build_config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '${MIN_IOS_DEPLOYMENT_TARGET}'`,
  '        end',
  '      end',
  '    end',
].join('\n');

module.exports = function withIosDeploymentTarget(config) {
  return withPodfile(config, (mod) => {
    const contents = mod.modResults.contents;
    if (contents.includes(MARKER)) {
      return mod;
    }
    if (/\n  end\nend\s*$/.test(contents)) {
      mod.modResults.contents = contents.replace(
        /\n  end\nend\s*$/,
        `\n${RUBY_SNIPPET}\n  end\nend\n`,
      );
      return mod;
    }
    if (/post_install\s+do\s+\|installer\|/.test(contents)) {
      mod.modResults.contents = contents.replace(
        /(post_install\s+do\s+\|installer\|)/,
        `$1\n${RUBY_SNIPPET}`,
      );
      return mod;
    }
    throw new Error('[withIosDeploymentTarget] 未在 Podfile 中找到 post_install 块');
  });
};
