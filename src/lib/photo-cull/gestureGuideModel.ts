/**
 * 相册滑卡整理（/tools/photo-cull）手势与验脸引导层纯模型。
 * 仅使用 `import type`，不含任何运行时相对导入，以兼容 `node --test` 直接执行。
 */
import type { CullGestureMode } from './types';

export const PHOTO_CULL_FACE_GUIDE_SEEN_V1_KEY =
  'andyphonetool.photo_cull.face_guide_seen.v1';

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
    ? 'NAS 模式只打星标（1★ 待清理 / 3★ 保留 / 4★ 精选 / 5★ 最爱），不直接删除原片。'
    : '本机模式可直接标记保留、待删与收藏。';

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
        ? '四向滑卡：左滑 1★ 待清理、右滑 3★ 保留、上滑 5★ 最爱、下滑跳过回看。'
        : '四向滑卡：左滑待删、右滑保留、上滑收藏、下滑跳过回看。'
      : isNasMode
        ? 'Phoom 上滑手势：上滑打 1★ 待清理、下滑跳过、左右轻点或滑动切换照片（保留用星标胶囊）。'
        : 'Phoom 上滑手势：上滑标记待删、下滑跳过、左右轻点或滑动切换照片（保留/收藏用快捷胶囊）。';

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
              ? '左 1★ · 右 3★ · 上 5★ · 下跳过'
              : '左待删 · 右保留 · 上收藏 · 下跳过'
            : isNasMode
              ? '上滑 1★ 待清理 · 下滑跳过'
              : '上滑待删 · 下滑跳过',
        detail:
          gestureMode === 'four_way'
            ? isNasMode
              ? '快捷胶囊也可直打 1★ / 3★ / 4★ / 5★ 星标。'
              : '底部快捷胶囊可直接归档到收藏或目标相册。'
            : isNasMode
              ? '搭配底部星标胶囊可快速打 3★ 保留 / 4★ 精选 / 5★ 最爱。'
              : '搭配底部快捷胶囊可快速执行保留与收藏动作。',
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
