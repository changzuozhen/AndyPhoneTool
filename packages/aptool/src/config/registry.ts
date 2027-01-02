export type CommandMeta = {
  id: string;
  group: string;
  action: string;
  description: string;
  examples: string[];
  longTask?: boolean;
  recommended?: boolean;
};

export const commandRegistry: CommandMeta[] = [
  {
    id: 'dev:start',
    group: 'dev',
    action: 'start',
    description: '启动 Metro 开发服务',
    examples: ['aptool dev start', 'aptool d'],
  },
  {
    id: 'dev:android',
    group: 'dev',
    action: 'android',
    description: 'Expo Go 快速预览 Android',
    examples: ['aptool dev android'],
  },
  {
    id: 'dev:ios',
    group: 'dev',
    action: 'ios',
    description: 'Expo Go 快速预览 iOS',
    examples: ['aptool dev ios'],
  },
  {
    id: 'dev:run-android',
    group: 'dev',
    action: 'run-android',
    description: 'Dev Build 真机 Android（相机/闪光灯完整支持）',
    examples: ['aptool dev run-android', 'aptool adr'],
    longTask: true,
    recommended: true,
  },
  {
    id: 'dev:run-ios',
    group: 'dev',
    action: 'run-ios',
    description: 'Dev Build 真机 iOS（默认优先已连接真机）',
    examples: ['aptool dev run-ios', 'aptool ai'],
    longTask: true,
  },
  {
    id: 'build:android:debug',
    group: 'build',
    action: 'android debug',
    description: '构建 Android Debug APK',
    examples: ['aptool build android debug', 'aptool bbd'],
    longTask: true,
  },
  {
    id: 'build:android:release',
    group: 'build',
    action: 'android release',
    description: '构建 Android Release APK（未签名）',
    examples: ['aptool build android release', 'aptool bar'],
    longTask: true,
  },
  {
    id: 'build:ios:debug',
    group: 'build',
    action: 'ios debug',
    description: '构建 iOS Debug',
    examples: ['aptool build ios debug'],
    longTask: true,
  },
  {
    id: 'build:ios:release',
    group: 'build',
    action: 'ios release',
    description: '构建 iOS Release（需 Xcode 签名）',
    examples: ['aptool build ios release', 'aptool bir'],
    longTask: true,
  },
  {
    id: 'icon:preview',
    group: 'icon',
    action: 'preview',
    description: '生成 iOS/Android 调试 App Icon 预览图',
    examples: ['aptool icon preview', 'aptool ic', 'aptool icon preview --variant release'],
  },
  {
    id: 'icon:apply',
    group: 'icon',
    action: 'apply',
    description: '注入调试图标到 gitignored ios/ 与 android/（Xcode / AS 调试用）',
    examples: ['aptool icon apply --variant debug'],
  },
  {
    id: 'icon:restore',
    group: 'icon',
    action: 'restore',
    description: '恢复原生工程原始图标并清理 journal',
    examples: ['aptool icon restore'],
  },
  {
    id: 'icon:status',
    group: 'icon',
    action: 'status',
    description: '查看当前构建溯源文案与图标 journal 状态',
    examples: ['aptool icon status'],
  },
  {
    id: 'diag:pull',
    group: 'diag',
    action: 'pull',
    description: '零点击从真机拉取运行日志与状态快照',
    examples: ['aptool diag pull', 'aptool dg', 'aptool diag pull --device "Andy iPhone13"'],
    recommended: true,
  },
  {
    id: 'diag:snapshot',
    group: 'diag',
    action: 'snapshot',
    description: '触发或读取真机当前状态快照',
    examples: ['aptool diag snapshot', 'aptool dgs', 'aptool diag snapshot --json'],
  },
  {
    id: 'diag:mark',
    group: 'diag',
    action: 'mark',
    description: '向真机日志写入打点锚点',
    examples: ['aptool diag mark "before-test"'],
  },
  {
    id: 'diag:diff',
    group: 'diag',
    action: 'diff',
    description: '对比指定 mark 或上次拉取的日志/状态增量差异',
    examples: ['aptool diag diff --since-mark "before-test"'],
  },
  {
    id: 'diag:actions',
    group: 'diag',
    action: 'actions',
    description: '列出设备端已注册的可远程调用调试动作',
    examples: ['aptool diag actions'],
  },
  {
    id: 'diag:exec',
    group: 'diag',
    action: 'exec',
    description: '远程触发真机调试动作（故障注入/路由跳转/清缓存）',
    examples: ['aptool diag exec fault.inject_119', 'aptool diag exec nav.goto --args \'{"path":"/tools/photo-cull"}\''],
  },
  {
    id: 'diag:tail',
    group: 'diag',
    action: 'tail',
    description: '实时跟踪真机日志流（L2 HTTP Live 或自动降级 L1 轮询）',
    examples: ['aptool diag tail --live', 'aptool dgt'],
    longTask: true,
  },
  {
    id: 'slot:status',
    group: 'slot',
    action: 'status',
    description: '查看多会话 8 槽位占用、分支状态与文件重叠雷达',
    examples: ['aptool slot status', 'aptool ss', 'aptool slot status --json'],
    recommended: true,
  },
  {
    id: 'slot:acquire',
    group: 'slot',
    action: 'acquire',
    description: '申请并初始化一个隔离并行槽位 worktree',
    examples: ['aptool slot acquire -b feat/demo --intent "功能说明"', 'aptool sa -b feat/demo'],
  },
  {
    id: 'slot:update',
    group: 'slot',
    action: 'update',
    description: '更新槽位的开发意图与预期改动路径',
    examples: ['aptool slot update --intent "调整范围" --scope src/foo.ts'],
  },
  {
    id: 'slot:release',
    group: 'slot',
    action: 'release',
    description: '释放槽位 worktree（可选删除本地分支）',
    examples: ['aptool slot release', 'aptool slot release --slot slot-1 --delete-branch'],
  },
  {
    id: 'slot:land',
    group: 'slot',
    action: 'land',
    description: '校验并单线合入槽位改动到主线（可选自动 ship）',
    examples: ['aptool slot land', 'aptool sl --ship', 'aptool slot land --docs-only'],
    longTask: true,
  },
  {
    id: 'slot:ship',
    group: 'slot',
    action: 'ship',
    description: '从主线最新提交构建并安装 Release 包到已连接真机',
    examples: ['aptool slot ship', 'aptool sp --yes', 'aptool slot ship --dry-run'],
    longTask: true,
  },
  {
    id: 'package',
    group: 'package',
    action: '',
    description: '交互选择平台和 debug/release，一键本地构建',
    examples: ['aptool package', 'aptool pkg', 'npm run package:local'],
  },
  {
    id: 'meta:repeat',
    group: 'repeat',
    action: '',
    description: '重复执行上一次命令（参数与设备配置不变）',
    examples: ['aptool repeat', 'aptool rr'],
  },
  {
    id: 'env:setup-cn',
    group: 'env',
    action: 'setup-cn',
    description: '配置国内 npm 镜像与环境变量',
    examples: ['aptool env setup-cn'],
  },
  {
    id: 'shell:install',
    group: 'shell',
    action: 'install',
    description: '向 ~/.zshrc 注入 aptool 函数（仅 3 行）',
    examples: ['aptool shell install'],
  },
  {
    id: 'shell:uninstall',
    group: 'shell',
    action: 'uninstall',
    description: '从 ~/.zshrc 移除 aptool 标记块',
    examples: ['aptool shell uninstall'],
  },
  {
    id: 'shell:status',
    group: 'shell',
    action: 'status',
    description: '检查 zsh 注入状态',
    examples: ['aptool shell status'],
  },
];

export function formatCommandList(): string {
  return commandRegistry
    .map((cmd) => {
      const full = `aptool ${cmd.group} ${cmd.action}`;
      const tag = cmd.recommended ? ' [推荐]' : '';
      return `  ${full.padEnd(32)} ${cmd.description}${tag}\n    例: ${cmd.examples.join(', ')}`;
    })
    .join('\n');
}
