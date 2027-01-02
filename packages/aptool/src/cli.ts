import { Command } from 'commander';

import {
  diagActions,
  diagDiff,
  diagExec,
  diagMark,
  diagPull,
  diagSnapshot,
  diagTail,
} from './commands/diag.js';
import {
  buildAndroid,
  buildIos,
  devAndroid,
  devIos,
  devRunAndroid,
  devRunIos,
  devRunMac,
  devStart,
  envSetupCn,
  promptBuildMenu,
} from './commands/dev.js';
import { iconApply, iconPreview, iconRestore, iconStatus } from './commands/icon.js';
import { shellInstall, shellStatus, shellUninstall } from './commands/shell.js';
import {
  slotAcquire,
  slotLand,
  slotRelease,
  slotShip,
  slotStatus,
  slotUpdate,
} from './commands/slot.js';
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
    .option('--primary-debug-icon', '强制将默认主图标槽位也覆盖为调试图标（AppIconDial 仍保持独立）')
    .option('--icon-note <text>', '自定义调试图标第 2 行备注')
    .action(async (opts: { debugIcon?: boolean; primaryDebugIcon?: boolean; iconNote?: string }) =>
      devRunAndroid({
        noDebugIcon: opts.debugIcon === false,
        primaryDebugIcon: Boolean(opts.primaryDebugIcon),
        iconNote: opts.iconNote,
      }),
    );

  dev
    .command('run-ios')
    .description('Dev Build iOS（默认优先已连接真机）')
    .option('--simulator', '强制使用模拟器')
    .option('-d, --device <name>', '指定设备安装（如 "Andy iPhone13"）')
    .option('--no-debug-icon', '跳过诊断调试图标注入')
    .option('--primary-debug-icon', '强制将默认主图标槽位也覆盖为调试图标（AppIconDial 仍保持独立）')
    .option('--icon-note <text>', '自定义调试图标第 2 行备注')
    .action(
      async (opts: {
        simulator?: boolean;
        device?: string;
        debugIcon?: boolean;
        primaryDebugIcon?: boolean;
        iconNote?: string;
      }) =>
        devRunIos({
          simulator: opts.simulator,
          device: opts.device,
          noDebugIcon: opts.debugIcon === false,
          primaryDebugIcon: Boolean(opts.primaryDebugIcon),
          iconNote: opts.iconNote,
        }),
    );

  dev
    .command('run-mac')
    .description('在 Apple Silicon Mac 上一键构建并运行（Designed for [iPad,iPhone]）')
    .option('--release', '使用 Release 配置构建（内置离线 JS Bundle）')
    .option('--skip-launch', '仅构建不自动启动应用')
    .action(async (opts: { release?: boolean; skipLaunch?: boolean }) =>
      devRunMac({
        release: opts.release,
        skipLaunch: opts.skipLaunch,
      }),
    );

  program
    .command('am')
    .description('快捷别名：等价于 dev run-mac')
    .option('--release', '使用 Release 配置构建（内置离线 JS Bundle）')
    .option('--skip-launch', '仅构建不自动启动应用')
    .action(async (opts: { release?: boolean; skipLaunch?: boolean }) =>
      devRunMac({
        release: opts.release,
        skipLaunch: opts.skipLaunch,
      }),
    );

  const build = program.command('build').description('本地构建安装包');

  build
    .command('android')
    .description('Android 构建')
    .argument('<variant>', 'debug | release')
    .option('--no-debug-icon', '跳过诊断调试图标注入')
    .option('--primary-debug-icon', '强制将默认主图标槽位也覆盖为调试图标（AppIconDial 仍保持独立）')
    .option('--icon-note <text>', '自定义调试图标第 2 行备注')
    .action(
      async (
        variant: string,
        opts: { debugIcon?: boolean; primaryDebugIcon?: boolean; iconNote?: string },
      ) => {
        if (variant !== 'debug' && variant !== 'release') {
          throw new Error('variant 必须是 debug 或 release');
        }
        await buildAndroid(variant, {
          noDebugIcon: opts.debugIcon === false,
          primaryDebugIcon: Boolean(opts.primaryDebugIcon),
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
    .option('--primary-debug-icon', '强制将默认主图标槽位也覆盖为调试图标（AppIconDial 仍保持独立）')
    .option('--icon-note <text>', '自定义调试图标第 2 行备注')
    .action(
      async (
        variant: string,
        opts: {
          simulator?: boolean;
          device?: string;
          yes?: boolean;
          debugIcon?: boolean;
          primaryDebugIcon?: boolean;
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
          primaryDebugIcon: Boolean(opts.primaryDebugIcon),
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

  const diag = program.command('diag').description('真机零人工日志拉取、状态快照与远程调试指令桥接');

  diag
    .command('pull')
    .description('零点击从真机拉取日志与状态快照到 .aptool/diag/')
    .option('-p, --platform <platform>', 'ios | android')
    .option('-d, --device <name>', '指定设备名称或 UDID/serial')
    .option('--bundle-id <id>', '覆盖 Bundle ID / Android 包名')
    .option('--json', '输出结构化 JSON')
    .action(async (opts: { platform?: 'ios' | 'android'; device?: string; bundleId?: string; json?: boolean }) =>
      diagPull(opts),
    );

  diag
    .command('snapshot')
    .description('采集并查看当前设备端状态快照（含各页面实时态与注册动作）')
    .option('-p, --platform <platform>', 'ios | android')
    .option('-d, --device <name>', '指定设备名称或 UDID/serial')
    .option('--bundle-id <id>', '覆盖 Bundle ID / Android 包名')
    .option('--strict', '禁止离线回退缓存快照')
    .option('--json', '输出结构化 JSON')
    .action(
      async (opts: {
        platform?: 'ios' | 'android';
        device?: string;
        bundleId?: string;
        strict?: boolean;
        json?: boolean;
      }) => diagSnapshot(opts),
    );

  diag
    .command('mark')
    .description('向真机发送 logs.mark 打点锚点，供后续 diff 对照')
    .argument('[label]', '锚点名称', 'manual-mark')
    .option('-p, --platform <platform>', 'ios | android')
    .option('-d, --device <name>', '指定设备名称或 UDID/serial')
    .option('--bundle-id <id>', '覆盖 Bundle ID / Android 包名')
    .option('--json', '输出结构化 JSON')
    .action(
      async (
        label: string,
        opts: { platform?: 'ios' | 'android'; device?: string; bundleId?: string; json?: boolean },
      ) => diagMark(label, opts),
    );

  diag
    .command('diff')
    .description('拉取并与指定 mark 或上次快照对比增量日志/错误/状态变更')
    .option('--since-mark <label>', '按打点标签过滤起点')
    .option('--since-ts <ms>', '按毫秒时间戳过滤起点')
    .option('-p, --platform <platform>', 'ios | android')
    .option('-d, --device <name>', '指定设备名称或 UDID/serial')
    .option('--bundle-id <id>', '覆盖 Bundle ID / Android 包名')
    .option('--json', '输出结构化 JSON')
    .action(
      async (opts: {
        sinceMark?: string;
        sinceTs?: string;
        platform?: 'ios' | 'android';
        device?: string;
        bundleId?: string;
        json?: boolean;
      }) => diagDiff(opts),
    );

  diag
    .command('actions')
    .description('列出设备端已注册可远程调用的调试动作')
    .option('-p, --platform <platform>', 'ios | android')
    .option('-d, --device <name>', '指定设备名称或 UDID/serial')
    .option('--bundle-id <id>', '覆盖 Bundle ID / Android 包名')
    .option('--json', '输出结构化 JSON')
    .action(async (opts: { platform?: 'ios' | 'android'; device?: string; bundleId?: string; json?: boolean }) =>
      diagActions(opts),
    );

  diag
    .command('exec')
    .description('在真机执行已注册的远程调试动作（如 fault.inject_119 / nav.goto）')
    .argument('<action>', '动作名称')
    .option('--args <json>', 'JSON 参数对象')
    .option('--timeout <ms>', '等待结果超时（默认 8000ms）')
    .option('-p, --platform <platform>', 'ios | android')
    .option('-d, --device <name>', '指定设备名称或 UDID/serial')
    .option('--bundle-id <id>', '覆盖 Bundle ID / Android 包名')
    .option('--json', '输出结构化 JSON')
    .action(
      async (
        action: string,
        opts: {
          args?: string;
          timeout?: string;
          platform?: 'ios' | 'android';
          device?: string;
          bundleId?: string;
          json?: boolean;
        },
      ) => diagExec(action, opts),
    );

  diag
    .command('tail')
    .description('持续追踪真机日志（支持 L2 HTTP Live 流或自动降级 L1 物理轮询）')
    .option('--live', '启动 L2 本地 HTTP 服务并唤醒手机端直推')
    .option('--port <port>', 'L2 服务监听端口')
    .option('--channel <channel>', '按日志通道过滤 (net|action|nav|lifecycle|error)')
    .option('--level <level>', '按级别过滤 (info|warn|error|warn+)')
    .option('-p, --platform <platform>', 'ios | android')
    .option('-d, --device <name>', '指定设备名称或 UDID/serial')
    .option('--bundle-id <id>', '覆盖 Bundle ID / Android 包名')
    .option('--json', '按 NDJSON 格式逐行输出')
    .action(
      async (opts: {
        live?: boolean;
        port?: string;
        channel?: string;
        level?: string;
        platform?: 'ios' | 'android';
        device?: string;
        bundleId?: string;
        json?: boolean;
      }) => diagTail(opts),
    );

  program
    .command('package')
    .description('交互选择平台和 debug/release，一键本地构建')
    .action(async () => promptBuildMenu());

  const parsePositiveIntOption = (value: string | undefined, optionName: string): number | undefined => {
    if (value === undefined) return undefined;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      throw new Error(`${optionName} 必须是正整数`);
    }
    return parsed;
  };

  const slot = program.command('slot').description('多会话 8 槽位并行开发、重叠雷达与主线单线合入');

  slot
    .command('status')
    .description('查看全部槽位占用、分支状态与文件重叠雷达')
    .option('--max-slots <n>', '最大槽位数（正整数）')
    .option('--json', '输出结构化 JSON')
    .action(async (opts: { maxSlots?: string; json?: boolean }) =>
      slotStatus({
        maxSlots: parsePositiveIntOption(opts.maxSlots, '--max-slots'),
        json: opts.json,
      }),
    );

  slot
    .command('acquire')
    .description('申请并初始化一个隔离并行槽位 worktree')
    .requiredOption('-b, --branch <name>', '分支名')
    .option('--intent <text>', '当前会话意图说明')
    .option('--scope <paths>', '预期改动路径（逗号分隔）')
    .option('--slot <slotId>', '指定槽位 ID')
    .option('--max-slots <n>', '最大槽位数（正整数）')
    .option('--reopen', '允许复用已有分支并重开槽位')
    .option('--no-bootstrap', '跳过依赖/环境 bootstrap')
    .option('--strict-overlap', '检测到重叠路径时拒绝申请')
    .option('--offline', '离线模式，跳过远端同步')
    .option('--json', '输出结构化 JSON')
    .action(
      async (opts: {
        branch: string;
        intent?: string;
        scope?: string;
        slot?: string;
        maxSlots?: string;
        reopen?: boolean;
        bootstrap?: boolean;
        strictOverlap?: boolean;
        offline?: boolean;
        json?: boolean;
      }) => {
        const branch = opts.branch.trim();
        if (!branch) {
          throw new Error('--branch 不能为空');
        }
        await slotAcquire({
          branch,
          intent: opts.intent,
          scope: opts.scope,
          slot: opts.slot,
          maxSlots: parsePositiveIntOption(opts.maxSlots, '--max-slots'),
          reopen: opts.reopen,
          bootstrap: opts.bootstrap,
          strictOverlap: opts.strictOverlap,
          offline: opts.offline,
          json: opts.json,
        });
      },
    );

  slot
    .command('update')
    .description('更新当前或指定槽位的意图与改动范围')
    .option('--slot <slotId>', '指定槽位 ID')
    .option('--intent <text>', '更新后的意图说明')
    .option('--scope <paths>', '更新后的改动路径（逗号分隔）')
    .option('--json', '输出结构化 JSON')
    .action(async (opts: { slot?: string; intent?: string; scope?: string; json?: boolean }) =>
      slotUpdate({
        slot: opts.slot,
        intent: opts.intent,
        scope: opts.scope,
        json: opts.json,
      }),
    );

  slot
    .command('release')
    .description('释放当前或指定槽位 worktree')
    .option('--slot <slotId>', '指定槽位 ID')
    .option('--delete-branch', '释放后一并删除本地分支')
    .option('--offline', '离线模式，跳过远端检查')
    .option('--json', '输出结构化 JSON')
    .action(
      async (opts: {
        slot?: string;
        deleteBranch?: boolean;
        offline?: boolean;
        json?: boolean;
      }) =>
        slotRelease({
          slot: opts.slot,
          deleteBranch: opts.deleteBranch,
          offline: opts.offline,
          json: opts.json,
        }),
    );

  slot
    .command('land')
    .description('校验并单线合入槽位改动至主线（可选自动发包）')
    .option('--slot <slotId>', '指定槽位 ID')
    .option('--ship', '合入后立即触发主线发包/安装')
    .option('--docs-only', '纯文档改动，按 docs-only 流程合入')
    .option('--remote <name>', '指定 Git remote 名称')
    .option('--github-user <login>', '指定推送使用的 GitHub 登录名')
    .option('--skip-verify', '跳过 verify 校验')
    .option('--skip-privacy-check', '跳过隐私安全扫描')
    .option('--wait-timeout <ms>', '等待合入锁超时毫秒数')
    .option('--icon-note <text>', '自定义调试图标第 2 行备注')
    .option('--json', '输出结构化 JSON')
    .action(
      async (opts: {
        slot?: string;
        ship?: boolean;
        docsOnly?: boolean;
        remote?: string;
        githubUser?: string;
        skipVerify?: boolean;
        skipPrivacyCheck?: boolean;
        waitTimeout?: string;
        iconNote?: string;
        json?: boolean;
      }) =>
        slotLand({
          slot: opts.slot,
          ship: opts.ship,
          docsOnly: opts.docsOnly,
          remote: opts.remote,
          githubUser: opts.githubUser,
          skipVerify: opts.skipVerify,
          skipPrivacyCheck: opts.skipPrivacyCheck,
          waitTimeoutMs: parsePositiveIntOption(opts.waitTimeout, '--wait-timeout'),
          iconNote: opts.iconNote,
          json: opts.json,
        }),
    );

  slot
    .command('ship')
    .description('从主线最新提交构建并安装 Release 包到已连接真机')
    .option('--min-commit <oid>', '要求主线包含的最小提交 OID')
    .option('-y, --yes', '跳过确认提示')
    .option('--icon-note <text>', '自定义调试图标第 2 行备注')
    .option('--dry-run', '仅预览目标设备与构建计划')
    .option('--wait-timeout <ms>', '等待发包锁超时毫秒数')
    .option('--json', '输出结构化 JSON')
    .action(
      async (opts: {
        minCommit?: string;
        yes?: boolean;
        iconNote?: string;
        dryRun?: boolean;
        waitTimeout?: string;
        json?: boolean;
      }) =>
        slotShip({
          minCommit: opts.minCommit,
          yes: opts.yes,
          iconNote: opts.iconNote,
          dryRun: opts.dryRun,
          waitTimeoutMs: parsePositiveIntOption(opts.waitTimeout, '--wait-timeout'),
          json: opts.json,
        }),
    );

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
