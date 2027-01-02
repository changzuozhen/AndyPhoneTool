/**
 * 相册滑卡整理（/tools/photo-cull）手势与验脸引导层纯模型。
 * 仅使用 `import type`，不含任何运行时相对导入，以兼容 `node --test` 直接执行。
 */
// @ts-ignore TS5097 (node --test ESM requires .ts specifier while tsconfig omits allowImportingTsExtensions)
import { ASYNC_STORAGE_KEYS } from '../../constants/storageKeys.ts';
import type { CullGestureMode } from './types';

export const PHOTO_CULL_FACE_GUIDE_SEEN_V1_KEY =
  ASYNC_STORAGE_KEYS.PHOTO_CULL_FACE_GUIDE_SEEN_V1;

export const PHOTO_CULL_DECK_GUIDE_SEEN_V1_KEY =
  ASYNC_STORAGE_KEYS.PHOTO_CULL_DECK_GUIDE_SEEN_V1;

export type GestureGuideTab = 'face_inspect' | 'manual_zoom' | 'deck_1x';

export type MinimalKeyValueStorage = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
};

export type GuideEdgeZoneSpec = {
  id:
    | 'upper_left'
    | 'upper_right'
    | 'lower_left'
    | 'lower_right'
    | 'full_left'
    | 'full_right';
  title: string;
  subtitle: string;
  tone: 'face' | 'photo';
};

export type GestureGuideContentModel = {
  activeTab: GestureGuideTab;
  edgeRatioPercent: number;
  centerRatioPercent: number;
  splitYPercent: number;
  headline: string;
  summary: string;
  edgeZones: GuideEdgeZoneSpec[];
  centerTips: Array<{ icon: string; title: string; detail: string }>;
};

export function resolveInitialGuideTab(
  faceInspectActive: boolean,
  manualZoomActive?: boolean,
): GestureGuideTab {
  return faceInspectActive
    ? 'face_inspect'
    : manualZoomActive
      ? 'manual_zoom'
      : 'deck_1x';
}

export function buildGestureGuideContentModel(params: {
  tab: GestureGuideTab;
  gestureMode: CullGestureMode;
  isNasMode: boolean;
  faceCount?: number;
}): GestureGuideContentModel {
  const { tab, gestureMode, isNasMode, faceCount } = params;
  const decisionRuleLabel = isNasMode
    ? 'NAS 模式仅标记群晖星标（1★ 淘汰 / 3★ 入库 / 4★ 优选 / 5★ 精选）并微批自动同步上云，绝不直接物理删除原片。'
    : '本机模式左滑仅移入「待删暂存池」（不立即删图，结算二次确认才移入系统「最近删除」），支持标记保留与精选。';

  if (tab === 'face_inspect') {
    const isSingleFace = faceCount === 1;
    const headline = isSingleFace
      ? '单人脸验脸：上半区提示确认，下半区直切'
      : '多人脸验脸连拍：上半切脸，下半切图';
    const summary = isSingleFace
      ? `当前仅 1 张人脸，上半区轻点左右 26% 会提示仅 1 张脸，双击或再点切上/下一张；下半区 0ms 直切照片并保持追焦。开启追脸锁后切换也持续锁定同位置人物。`
      : `左右 26% 贴边按 50% 分界：多人脸时上半区 0ms 切上/下一人脸，下半区 0ms 切上/下一张并保持追焦；单人脸时上半区提示确认、下半区直接切图。`;

    const edgeZones: GuideEdgeZoneSpec[] = isSingleFace
      ? [
          {
            id: 'upper_left',
            title: '上一张',
            subtitle: '单击提示 · 双击切图',
            tone: 'photo',
          },
          {
            id: 'upper_right',
            title: '下一张',
            subtitle: '单击提示 · 双击切图',
            tone: 'photo',
          },
          {
            id: 'lower_left',
            title: '上一张',
            subtitle: '连拍直切 · 保持追焦',
            tone: 'photo',
          },
          {
            id: 'lower_right',
            title: '下一张',
            subtitle: '连拍直切 · 保持追焦',
            tone: 'photo',
          },
        ]
      : [
          {
            id: 'upper_left',
            title: '上一人脸',
            subtitle: '上半 50% · 0ms 切脸',
            tone: 'face',
          },
          {
            id: 'upper_right',
            title: '下一人脸',
            subtitle: '上半 50% · 0ms 切脸',
            tone: 'face',
          },
          {
            id: 'lower_left',
            title: '上一张',
            subtitle: '下半 50% · 保持追焦',
            tone: 'photo',
          },
          {
            id: 'lower_right',
            title: '下一张',
            subtitle: '下半 50% · 保持追焦',
            tone: 'photo',
          },
        ];

    return {
      activeTab: 'face_inspect',
      edgeRatioPercent: 26,
      centerRatioPercent: 48,
      splitYPercent: 50,
      headline,
      summary,
      edgeZones,
      centerTips: [
        {
          icon: '👆',
          title: '双击中央退出验脸',
          detail: '轻点中间 48% 区域双击即可一键还原 1x 全图。',
        },
        {
          icon: '🤏',
          title: '拖动看细节 / 捏合缩放',
          detail: '放大态可自由平移查看合眼或对焦，缩回 1x 自动退出。',
        },
        {
          icon: '🎯',
          title: '追脸锁连拍稳稳跟焦',
          detail: `连拍切图或筛选后自动匹配同位置人脸。${decisionRuleLabel}`,
        },
      ],
    };
  }

  if (tab === 'manual_zoom') {
    return {
      activeTab: 'manual_zoom',
      edgeRatioPercent: 26,
      centerRatioPercent: 48,
      splitYPercent: 50,
      headline: '手动放大同位对比：整边贴边 0ms 切前后张',
      summary:
        '当端侧未检出人脸或需要手动放大局部对焦时，双指捏合或双击中央放大后，轻点左右 26% 整边即可 0ms 切换上/下一张；若前后照片体积与构图相近，将自动保持同一放大位置继续对比（差异较大时自动还原 1x）。',
      edgeZones: [
        {
          id: 'full_left',
          title: '上一张',
          subtitle: '整边贴边 · 同位保持',
          tone: 'photo',
        },
        {
          id: 'full_right',
          title: '下一张',
          subtitle: '整边贴边 · 同位保持',
          tone: 'photo',
        },
      ],
      centerTips: [
        {
          icon: '👆',
          title: '拖动细节 / 双击中央 48% 还原 1x',
          detail: '放大态可自由平移查看合焦与细节，双击中间安全区即可一键复位。',
        },
        {
          icon: '🔍',
          title: '相似体积自动同位对比',
          detail: `连拍或体积、画幅相近的照片切换时自动保留当前放大位置；差异较大时还原 1x。${decisionRuleLabel}`,
        },
        {
          icon: '🔒',
          title: '右上角「同位锁」支持跨场景强制锁定',
          detail: '开启同位锁后，即使切换跨场景或不同体积照片也会强制保持当前缩放焦点。',
        },
      ],
    };
  }

  const swipeSummary =
    gestureMode === 'four_way'
      ? isNasMode
        ? '四向滑卡：左滑 1★ 淘汰、右滑 3★ 入库、上滑 5★ 精选、下滑暂跳过。'
        : '四向滑卡：左滑移入待删暂存池、右滑保留、上滑精选、下滑暂跳过。'
      : isNasMode
        ? 'Phoom 上滑手势：上滑打 1★ 淘汰、下滑暂跳过、左右轻点或滑动切换照片（入库/优选/精选用星标胶囊）。'
        : 'Phoom 上滑手势：上滑移入待删暂存池、下滑暂跳过、左右轻点或滑动切换照片（保留/精选用快捷胶囊）。';

  return {
    activeTab: 'deck_1x',
    edgeRatioPercent: 26,
    centerRatioPercent: 48,
    splitYPercent: 50,
    headline:
      gestureMode === 'four_way'
        ? '1x 滑卡快筛（四向手势）'
        : '1x 滑卡快筛（Phoom 上滑）',
    summary: `${swipeSummary} ${decisionRuleLabel}`,
    edgeZones: [
      {
        id: 'full_left',
        title: '上一张',
        subtitle: '全高 26% · 0ms 连点',
        tone: 'photo',
      },
      {
        id: 'full_right',
        title: '下一张',
        subtitle: '全高 26% · 0ms 连点',
        tone: 'photo',
      },
    ],
    centerTips: [
      {
        icon: gestureMode === 'four_way' ? '↔️' : '⬆️',
        title:
          gestureMode === 'four_way'
            ? isNasMode
              ? '左 1★ 淘汰 · 右 3★ 入库 · 上 5★ 精选 · 下暂跳过'
              : '左待删暂存 · 右保留 · 上精选 · 下暂跳过'
            : isNasMode
              ? '上滑 1★ 淘汰 · 下滑暂跳过'
              : '上滑待删暂存 · 下滑暂跳过',
        detail:
          gestureMode === 'four_way'
            ? isNasMode
              ? '快捷胶囊也可直打 1★ 淘汰 / 3★ 入库 / 4★ 优选 / 5★ 精选（已标照片下滑保持原标记）。'
              : '底部快捷胶囊可直接标记精选或归档到目标相册（已标照片下滑保持原标记）。'
            : isNasMode
              ? '搭配底部星标胶囊可快速打 3★ 入库 / 4★ 优选 / 5★ 精选。'
              : '搭配底部快捷胶囊可快速执行保留与精选归档动作。',
      },
      {
        icon: '🙂',
        title: '点验脸胶囊或双击中央放大',
        detail: '进入验脸连拍模式后，单脸全边切图、多脸上下分治。',
      },
      {
        icon: '🎯',
        title: '追脸锁',
        detail: '开启追脸锁后，切到下一张有脸照片会自动聚焦同位置人脸。',
      },
    ],
  };
}

export async function hasSeenFaceInspectGuide(
  storage: MinimalKeyValueStorage,
): Promise<boolean> {
  try {
    const raw = await storage.getItem(PHOTO_CULL_FACE_GUIDE_SEEN_V1_KEY);
    return raw === '1' || raw === 'true';
  } catch {
    return false;
  }
}

export async function markFaceInspectGuideSeen(
  storage: MinimalKeyValueStorage,
): Promise<void> {
  try {
    await storage.setItem(PHOTO_CULL_FACE_GUIDE_SEEN_V1_KEY, '1');
  } catch {
    // 忽略存储写入异常，避免阻塞主流程
  }
}

export function shouldAutoShowFaceInspectGuide(params: {
  faceInspectActive: boolean;
  wasFaceInspectActive: boolean;
  hasSeenGuide: boolean;
  guideHydrated: boolean;
}): boolean {
  return (
    params.guideHydrated &&
    !params.hasSeenGuide &&
    !params.wasFaceInspectActive &&
    params.faceInspectActive
  );
}

export async function hasSeenDeckGestureGuide(
  storage: MinimalKeyValueStorage,
): Promise<boolean> {
  try {
    const raw = await storage.getItem(PHOTO_CULL_DECK_GUIDE_SEEN_V1_KEY);
    return raw === '1' || raw === 'true';
  } catch {
    return false;
  }
}

export async function markDeckGestureGuideSeen(
  storage: MinimalKeyValueStorage,
): Promise<void> {
  try {
    await storage.setItem(PHOTO_CULL_DECK_GUIDE_SEEN_V1_KEY, '1');
  } catch {
    // 忽略存储写入异常，避免阻塞主流程
  }
}

export type CullShortcutScope = 'deck' | 'audit' | 'compare';

export type CullShortcutItem = {
  keys: string;
  action: string;
  note?: string;
};

export type CullKeyboardShortcutsModel = {
  scope: CullShortcutScope;
  title: string;
  subtitle: string;
  items: CullShortcutItem[];
};

/**
 * 构建外接键盘 / Mac / Web 审片快捷键速查纯模型，动态适配四向/Phoom 手势与 NAS/本机语义。
 */
export function buildCullKeyboardShortcutsModel(params: {
  gestureMode: CullGestureMode;
  isNasMode: boolean;
  scope?: CullShortcutScope;
}): CullKeyboardShortcutsModel {
  const { gestureMode, isNasMode, scope = 'deck' } = params;

  if (scope === 'audit') {
    const items: CullShortcutItem[] = [
      { keys: '← / →', action: '上一张 / 下一张已标照片' },
      {
        keys: '1',
        action: isNasMode ? '改标 1★ 淘汰' : '改标待删（暂存池）',
      },
      {
        keys: '3',
        action: isNasMode ? '改标 3★ 入库' : '改标保留',
      },
      ...(isNasMode
        ? [{ keys: '4', action: '改标 4★ 优选' } satisfies CullShortcutItem]
        : []),
      {
        keys: '5',
        action: isNasMode ? '改标 5★ 精选' : '改标精选',
      },
      {
        keys: '0',
        action: isNasMode ? '0★ 撤回未标星' : '撤回为未审',
      },
      { keys: 'I', action: '查看照片详情与 EXIF' },
      { keys: 'Z', action: '撤销上一步改标' },
      { keys: 'Esc', action: '关闭连续核对返回列表' },
    ];
    return {
      scope: 'audit',
      title: '连续核对台快捷键',
      subtitle: '适用于 iPad 妙控键盘、Mac 与 Web 桌面端',
      items,
    };
  }

  if (scope === 'compare') {
    const items: CullShortcutItem[] = [
      { keys: '← / →', action: '切换上一个 / 下一个疑点照片' },
      { keys: 'Shift + ← / →', action: '切换右侧对比参照候选图' },
      {
        keys: '1',
        action: isNasMode ? '标 1★ 淘汰并自动切下一疑点' : '标待删并自动切下一疑点',
      },
      {
        keys: '3',
        action: isNasMode ? '标 3★ 入库并自动切下一疑点' : '标保留并自动切下一疑点',
      },
      {
        keys: '5',
        action: isNasMode ? '标 5★ 精选并自动切下一疑点' : '标精选并自动切下一疑点',
      },
      { keys: 'F', action: '标记 / 取消本机误报（标记后自动前进）' },
      { keys: 'Z', action: '撤销上一步决策' },
      { keys: 'Esc', action: '返回疑点总览 / 关闭对比台' },
    ];
    return {
      scope: 'compare',
      title: '智能初筛 · 对比复核快捷键',
      subtitle: '支持双图联动缩放下的单手键盘盲审',
      items,
    };
  }

  const deckItems: CullShortcutItem[] =
    gestureMode === 'four_way'
      ? [
          {
            keys: '←',
            action: isNasMode ? '1★ 淘汰（微批上云，不删原片）' : '移入待删暂存池（不直删）',
          },
          {
            keys: '→',
            action: isNasMode ? '3★ 入库' : '保留',
          },
          {
            keys: '↑',
            action: isNasMode ? '5★ 精选' : '精选',
          },
          {
            keys: '↓',
            action: '暂跳过（已标照片保持原标记）',
          },
          {
            keys: 'Z',
            action: '撤销上一步（批量操作一键整批撤回）',
          },
          {
            keys: '?',
            action: '打开 / 关闭手势与快捷键指南',
          },
        ]
      : [
          {
            keys: '↑',
            action: isNasMode
              ? '1★ 淘汰（Phoom 上滑淘汰，不删原片）'
              : '移入待删暂存池（Phoom 上滑）',
          },
          {
            keys: '↓',
            action: '暂跳过（已标照片保持原标记）',
          },
          {
            keys: '← / →',
            action: '切换上一张 / 下一张照片',
          },
          {
            keys: 'Z',
            action: '撤销上一步（批量操作一键整批撤回）',
          },
          {
            keys: '?',
            action: '打开 / 关闭手势与快捷键指南',
          },
        ];

  return {
    scope: 'deck',
    title:
      gestureMode === 'four_way'
        ? '主审片舞台快捷键（四向模式）'
        : '主审片舞台快捷键（Phoom 上滑）',
    subtitle: '连接 iPad 外接键盘、Mac 或 Web 即可直接使用',
    items: deckItems,
  };
}
