import { Command } from 'commander';

import {
  buildAndroid,
  buildIos,
  devAndroid,
  devIos,
  devRunAndroid,
  devRunIos,
  devStart,
  envSetupCn,
  promptBuildMenu,
} from './commands/dev.js';
import { iconApply, iconPreview, iconRestore, iconStatus } from './commands/icon.js';
import { shellInstall, shellStatus, shellUninstall } from './commands/shell.js';
import { printHelp, printList } from './interactive/app.js';
import type {
  DebugIconPlatform,
  DebugIconTarget,
  DebugIconVariant,
} from './lib/debug-icon/index.js';

export function createCli(): Command {
  const program = new Command();

  program
    .name('aptool')
    .description('AndyPhoneTool 开发 CLI — Expo 开发/构建快捷入口')
    .version('0.1.0');

  const dev = program.command('dev').description('本地开发调试');

  dev
    .command('start')
    .description('启动 Metro 开发服务')
    .action(async () => devStart());

  dev
    .command('android')
    .description('Expo Go 快速预览 Android')
    .action(async () => devAndroid());

  dev
    .command('ios')
    .description('Expo Go 快速预览 iOS')
    .action(async () => devIos());

  dev
    .command('run-android')
    .description('Dev Build 真机 Android（相机/闪光灯完整支持）')
    .option('--no-debug-icon', '跳过诊断调试图标注入')
    .option('--icon-note <text>', '自定义调试图标第 2 行备注')
    .action(async (opts: { debugIcon?: boolean; iconNote?: string }) =>
      devRunAndroid({
        noDebugIcon: opts.debugIcon === false,
        iconNote: opts.iconNote,
      }),
    );

  dev
    .command('run-ios')
    .description('Dev Build iOS（默认优先已连接真机）')
    .option('--simulator', '强制使用模拟器')
    .option('-d, --device <name>', '指定设备安装（如 "Andy iPhone13"）')
    .option('--no-debug-icon', '跳过诊断调试图标注入')
    .option('--icon-note <text>', '自定义调试图标第 2 行备注')
    .action(
      async (opts: {
        simulator?: boolean;
        device?: string;
        debugIcon?: boolean;
        iconNote?: string;
      }) =>
        devRunIos({
          simulator: opts.simulator,
          device: opts.device,
          noDebugIcon: opts.debugIcon === false,
          iconNote: opts.iconNote,
        }),
    );

  const build = program.command('build').description('本地构建安装包');

  build
    .command('android')
    .description('Android 构建')
    .argument('<variant>', 'debug | release')
    .option('--no-debug-icon', '跳过诊断调试图标注入')
    .option('--icon-note <text>', '自定义调试图标第 2 行备注')
    .action(
      async (
        variant: string,
        opts: { debugIcon?: boolean; iconNote?: string },
      ) => {
        if (variant !== 'debug' && variant !== 'release') {
          throw new Error('variant 必须是 debug 或 release');
        }
        await buildAndroid(variant, {
          noDebugIcon: opts.debugIcon === false,
          iconNote: opts.iconNote,
        });
      },
    );

  build
    .command('ios')
    .description('iOS 构建（默认优先已连接真机）')
    .argument('<variant>', 'debug | release')
    .option('--simulator', '强制使用模拟器')
    .option('-d, --device <name>', '指定设备安装')
    .option('-y, --yes', '跳过确认提示')
    .option('--no-debug-icon', '跳过诊断调试图标注入')
    .option('--icon-note <text>', '自定义调试图标第 2 行备注')
    .action(
      async (
        variant: string,
        opts: {
          simulator?: boolean;
          device?: string;
          yes?: boolean;
          debugIcon?: boolean;
          iconNote?: string;
        },
      ) => {
        if (variant !== 'debug' && variant !== 'release') {
          throw new Error('variant 必须是 debug 或 release');
        }
        await buildIos(variant, {
          simulator: opts.simulator,
          device: opts.device,
          yes: opts.yes,
          noDebugIcon: opts.debugIcon === false,
          iconNote: opts.iconNote,
        });
      },
    );

  const icon = program.command('icon').description('调试 App Icon 生成与原生工程注入/恢复');

  icon
    .command('preview')
    .description('生成一套 iOS/Android 调试图标预览图到 .aptool/icon-preview/')
    .option('-p, --platform <platform>', 'ios | android', 'ios')
    .option('-v, --variant <variant>', 'debug | release', 'debug')
    .option('-t, --target <target>', 'device | simulator | apk | preview', 'device')
    .option('-o, --out <dir>', '输出目录（默认 .aptool/icon-preview）')
    .option('--note <text>', '自定义第 2 行备注')
    .option('--metro-host <host>', '覆盖 Debug Metro IP/主机')
    .option('--metro-port <port>', '覆盖 Debug Metro 端口')
    .option('--mask-ip', '脱敏 IP 后两段')
    .action(
      async (opts: {
        platform?: string;
        variant?: string;
        target?: string;
        out?: string;
        note?: string;
        metroHost?: string;
        metroPort?: string;
        maskIp?: boolean;
      }) => {
        const platform = (opts.platform === 'android' ? 'android' : 'ios') as DebugIconPlatform;
        const variant = (opts.variant === 'release' ? 'release' : 'debug') as DebugIconVariant;
        const target = (['device', 'simulator', 'apk', 'preview'].includes(opts.target ?? '')
          ? opts.target
          : 'device') as DebugIconTarget;
        await iconPreview({
          platform,
          variant,
          target,
          out: opts.out,
          note: opts.note,
          metroHost: opts.metroHost,
          metroPort: opts.metroPort ? Number(opts.metroPort) : undefined,
          maskIp: opts.maskIp,
        });
      },
    );

  icon
    .command('apply')
    .description('向本地 gitignored ios/ 与 android/ 注入调试图标（Xcode / AS 调试用）')
    .option('-p, --platform <platform>', 'ios | android | all', 'all')
    .option('-v, --variant <variant>', 'debug | release', 'debug')
    .option('-t, --target <target>', 'device | simulator | apk | preview', 'device')
    .option('--note <text>', '自定义第 2 行备注')
    .option('--metro-host <host>', '覆盖 Debug Metro IP/主机')
    .option('--metro-port <port>', '覆盖 Debug Metro 端口')
    .option('--mask-ip', '脱敏 IP 后两段')
    .action(
      async (opts: {
        platform?: string;
        variant?: string;
        target?: string;
        note?: string;
        metroHost?: string;
        metroPort?: string;
        maskIp?: boolean;
      }) => {
        const platform =
          opts.platform === 'ios' || opts.platform === 'android' ? opts.platform : 'all';
        const variant = (opts.variant === 'release' ? 'release' : 'debug') as DebugIconVariant;
        const target = (['device', 'simulator', 'apk', 'preview'].includes(opts.target ?? '')
          ? opts.target
          : 'device') as DebugIconTarget;
        await iconApply({
          platform,
          variant,
          target,
          note: opts.note,
          metroHost: opts.metroHost,
          metroPort: opts.metroPort ? Number(opts.metroPort) : undefined,
          maskIp: opts.maskIp,
        });
      },
    );

  icon
    .command('restore')
    .description('恢复原生工程原始图标并清理 journal')
    .option('-p, --platform <platform>', 'ios | android | all', 'all')
    .option('--force', '忽略内容漂移强制恢复备份')
    .action(async (opts: { platform?: string; force?: boolean }) => {
      const platform =
        opts.platform === 'ios' || opts.platform === 'android' ? opts.platform : 'all';
      await iconRestore({ platform, force: opts.force });
    });

  icon
    .command('status')
    .description('查看当前 Git/Bundle 溯源文案与原生图标 journal 状态')
    .action(() => iconStatus());

  program
    .command('package')
    .description('交互选择平台和 debug/release，一键本地构建')
    .action(async () => promptBuildMenu());

  const env = program.command('env').description('环境配置');

  env
    .command('setup-cn')
    .description('配置国内 npm 镜像与环境变量')
    .action(async () => envSetupCn());

  const shell = program.command('shell').description('zsh 集成（最小侵入）');

  shell
    .command('install')
    .description('向 ~/.zshrc 注入 aptool 函数')
    .option('-y, --yes', '跳过确认（供 setup 脚本使用）')
    .action(async (opts: { yes?: boolean }) => shellInstall({ yes: opts.yes }));

  shell
    .command('uninstall')
    .description('从 ~/.zshrc 移除 aptool 标记块')
    .action(async () => shellUninstall());

  shell
    .command('status')
    .description('检查 zsh 注入状态')
    .action(() => shellStatus());

  program
    .command('help')
    .description('显示帮助')
    .action(() => printHelp());

  program
    .command('list')
    .description('列出全部命令')
    .action(() => printList());

  return program;
}
