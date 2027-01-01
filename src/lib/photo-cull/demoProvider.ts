/**
 * 离线演示样片集（零权限即可体验 Phoom 滑卡、连拍对照、合焦放大与端侧多人验脸/闭眼巡检）。
 */
import type { QualityAnalysisResult } from './qualityIndexPolicy';
import type { CullAsset, DetectedFace, FaceDetectionResult } from './types';

function sortDemoFaces(rawFaces: readonly Omit<DetectedFace, 'index'>[]): DetectedFace[] {
  const sorted = [...rawFaces].sort((a, b) => {
    const dx = a.center.x - b.center.x;
    if (Math.abs(dx) >= 0.04) return dx;
    return a.center.y - b.center.y;
  });
  return sorted.map((face, idx) => ({
    ...face,
    index: idx + 1,
  }));
}

function makePosterDataUri(
  bg1: string,
  bg2: string,
  title: string,
  subtitle: string,
  accent: string,
  focus?: { x: number; y: number },
  extraMarkers?: { x: number; y: number; color: string }[],
  dims?: { width: number; height: number },
): string {
  const w = dims?.width ?? 600;
  const h = dims?.height ?? 800;
  const minSide = Math.min(w, h);
  const outerR = Math.round(minSide * 0.16);
  const innerR = Math.round(minSide * 0.07);
  const extraOuterR = Math.round(minSide * 0.113);
  const extraInnerR = Math.round(minSide * 0.047);
  const titleSize = Math.max(20, Math.min(36, Math.round(w * 0.056)));
  const subSize = Math.max(15, Math.min(24, Math.round(w * 0.036)));
  const padX = Math.max(28, Math.round(w * 0.07));
  const titleY = Math.max(titleSize + 24, h - Math.round(subSize * 2.2) - 42);
  const subY = h - 34;

  const fx = focus ? Math.round(focus.x * w) : Math.round(w * 0.5);
  const fy = focus ? Math.round(focus.y * h) : Math.round(h * 0.45);
  const extras = (extraMarkers ?? [])
    .map((m) => {
      const mx = Math.round(m.x * w);
      const my = Math.round(m.y * h);
      return `<circle cx="${mx}" cy="${my}" r="${extraOuterR}" fill="none" stroke="${m.color}" stroke-width="3" stroke-dasharray="8 6" opacity="0.72"/><circle cx="${mx}" cy="${my}" r="${extraInnerR}" fill="${m.color}" opacity="0.22"/>`;
    })
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${bg1}"/>
        <stop offset="100%" stop-color="${bg2}"/>
      </linearGradient>
    </defs>
    <rect width="${w}" height="${h}" fill="url(#g)"/>
    <circle cx="${fx}" cy="${fy}" r="${outerR}" fill="none" stroke="${accent}" stroke-width="3" stroke-dasharray="10 8" opacity="0.65"/>
    <circle cx="${fx}" cy="${fy}" r="${innerR}" fill="${accent}" opacity="0.22"/>
    ${extras}
    <text x="${padX}" y="${titleY}" fill="#F5F5F7" font-family="sans-serif" font-size="${titleSize}" font-weight="700">${title}</text>
    <text x="${padX}" y="${subY}" fill="#9CA3AF" font-family="sans-serif" font-size="${subSize}">${subtitle}</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/**
 * 标准离线演示样片索引映射（供验收脚本与调试动作直跳）：
 * - 0: demo-cam-1       (3:4 竖图 1200x1600，连拍 #1/3，单人脸睁眼)
 * - 1: demo-cam-2       (3:4 竖图 1200x1600，连拍 #2/3，单人脸闭眼)
 * - 2: demo-cam-3       (3:4 竖图 1200x1600，连拍 #3/3，单人脸睁眼)
 * - 3: demo-group-1     (4:3 横图 1600x1200，多人合照 3 脸，乱序输入且中间脸闭眼)
 * - 4: demo-shot-1      (长截图 1179x2556，isScreenshot: true，无人脸)
 * - 5: demo-video-1     (16:9 视频 1920x1080，无人脸)
 * - 6: demo-life-1      (4:3 横图 4032x3024，无人脸)
 * - 7: demo-std-3x2     (3:2 横图 1500x1000，标准画幅，无人脸)
 * - 8: demo-std-2x3     (2:3 竖图 1000x1500，标准画幅，单人脸清晰睁眼)
 * - 9: demo-std-21x9    (21:9 超宽 2100x900，标准画幅，无人脸)
 * - 10: demo-std-1x3-shot (1:3 超长截图 900x2700，isScreenshot: true，无人脸)
 */
export const DEMO_ASSET_INDEX = {
  cam1Burst1SingleFace: 0,
  cam2Burst2SingleBlink: 1,
  cam3Burst3SingleFace: 2,
  groupMultiFaceBlink: 3,
  screenshotTall: 4,
  video16x9: 5,
  life4x3: 6,
  std3x2Landscape: 7,
  std2x3PortraitSingleFace: 8,
  std21x9Ultrawide: 9,
  std1x3UltraLongScreenshot: 10,
} as const;

export function loadDemoAssets(): CullAsset[] {
  const baseTs = 1766980000000;
  return [
    {
      id: 'demo-cam-1',
      source: 'demo',
      mediaType: 'photo',
      filename: 'DSC04812.JPG',
      uri: makePosterDataUri('#0F172A', '#1E3A5F', '无反人像 · 连拍 #1', 'RAW+JPG · 眼部精准合焦', '#4DA3FF', { x: 0.48, y: 0.34 }),
      width: 1200,
      height: 1600,
      createdAt: baseTs,
      fileSize: 52_400_000,
      groupStem: 'DSC04812',
      sidecarBadges: ['RAW+JPG'],
      burstGroupId: 'burst-demo-1',
      burstIndex: 1,
      burstTotal: 3,
      focusPoint: { x: 0.48, y: 0.34, label: '眼部 AF' },
      subtitle: '/camera · 35mm f/1.4 · 1/500s',
    },
    {
      id: 'demo-cam-2',
      source: 'demo',
      mediaType: 'photo',
      filename: 'DSC04813.JPG',
      uri: makePosterDataUri('#1E1B4B', '#312E81', '无反人像 · 连拍 #2', 'RAW+JPG · 闭眼候选待淘汰', '#FF6B6B', { x: 0.49, y: 0.35 }),
      width: 1200,
      height: 1600,
      createdAt: baseTs - 900,
      fileSize: 51_900_000,
      groupStem: 'DSC04813',
      sidecarBadges: ['RAW+JPG'],
      burstGroupId: 'burst-demo-1',
      burstIndex: 2,
      burstTotal: 3,
      focusPoint: { x: 0.49, y: 0.35, label: '眼部 AF' },
      subtitle: '/camera · 连拍第 2 张',
    },
    {
      id: 'demo-cam-3',
      source: 'demo',
      mediaType: 'photo',
      filename: 'DSC04814.JPG',
      uri: makePosterDataUri('#064E3B', '#047857', '无反人像 · 连拍 #3', 'RAW+JPG · 表情自然最佳', '#4ADE80', { x: 0.47, y: 0.34 }),
      width: 1200,
      height: 1600,
      createdAt: baseTs - 1800,
      fileSize: 53_100_000,
      groupStem: 'DSC04814',
      sidecarBadges: ['RAW+JPG'],
      burstGroupId: 'burst-demo-1',
      burstIndex: 3,
      burstTotal: 3,
      focusPoint: { x: 0.47, y: 0.34, label: '眼部 AF' },
      subtitle: '/camera · 连拍第 3 张',
    },
    {
      id: 'demo-group-1',
      source: 'demo',
      mediaType: 'photo',
      filename: 'DSC04820.JPG',
      uri: makePosterDataUri(
        '#172554',
        '#0F172A',
        '三人合照 · 边缘切脸巡检',
        'RAW+JPG · 从左到右逐脸验眨眼',
        '#4ADE80',
        { x: 0.22, y: 0.36 },
        [
          { x: 0.51, y: 0.33, color: '#FFB347' },
          { x: 0.78, y: 0.37, color: '#4DA3FF' },
        ],
        { width: 800, height: 600 },
      ),
      width: 1600,
      height: 1200,
      createdAt: baseTs - 20_000,
      fileSize: 55_600_000,
      groupStem: 'DSC04820',
      sidecarBadges: ['RAW+JPG'],
      focusPoint: { x: 0.51, y: 0.33, label: '多人对焦' },
      subtitle: '/camera · 合照 · 3 张人脸',
    },
    {
      id: 'demo-shot-1',
      source: 'demo',
      mediaType: 'photo',
      filename: 'Screenshot_Order_2026.PNG',
      uri: makePosterDataUri('#3B0764', '#581C87', '取件码临时截图', '建议左滑加入待删暂存池', '#FFB347', { x: 0.5, y: 0.5 }, undefined, { width: 540, height: 1170 }),
      width: 1179,
      height: 2556,
      createdAt: baseTs - 120_000,
      fileSize: 1_850_000,
      isScreenshot: true,
      subtitle: '屏幕截图',
    },
    {
      id: 'demo-video-1',
      source: 'demo',
      mediaType: 'video',
      filename: 'C0091.MP4',
      uri: makePosterDataUri('#18181B', '#27272A', '4K 60fps 街景录像', 'MP4+XML · 148 MB 大体积', '#4DA3FF', { x: 0.5, y: 0.48 }, undefined, { width: 960, height: 540 }),
      width: 1920,
      height: 1080,
      createdAt: baseTs - 400_000,
      fileSize: 148_500_000,
      fileSizeEstimated: false,
      durationSec: 28,
      groupStem: 'C0091',
      sidecarBadges: ['MP4+XML'],
      subtitle: '视频 · 28 秒',
    },
    {
      id: 'demo-life-1',
      source: 'demo',
      mediaType: 'photo',
      filename: 'IMG_8921.HEIC',
      uri: makePosterDataUri('#7C2D12', '#9A3412', '日落城市天际线', 'HEIC · 点下方胶囊一键归入相册', '#FFB347', { x: 0.55, y: 0.42 }, undefined, { width: 800, height: 600 }),
      width: 4032,
      height: 3024,
      createdAt: baseTs - 900_000,
      fileSize: 4_120_000,
      subtitle: '本机相册 · 实况照片',
    },
    {
      id: 'demo-std-3x2',
      source: 'demo',
      mediaType: 'photo',
      filename: 'STD_3x2_1500x1000.JPG',
      uri: makePosterDataUri(
        '#0C4A6E',
        '#155E75',
        '标准 3:2 横图',
        '1500×1000 · 画幅填充与缩放边界',
        '#38BDF8',
        { x: 0.62, y: 0.44 },
        undefined,
        { width: 900, height: 600 },
      ),
      width: 1500,
      height: 1000,
      createdAt: baseTs - 1_200_000,
      fileSize: 6_400_000,
      focusPoint: { x: 0.62, y: 0.44, label: '主体中心' },
      subtitle: '标准样片 · 3:2 横图',
    },
    {
      id: 'demo-std-2x3',
      source: 'demo',
      mediaType: 'photo',
      filename: 'STD_2x3_1000x1500.JPG',
      uri: makePosterDataUri(
        '#1E293B',
        '#334155',
        '标准 2:3 单人竖图',
        '1000×1500 · 1 张清晰人脸验小地图',
        '#4ADE80',
        { x: 0.5, y: 0.32 },
        undefined,
        { width: 600, height: 900 },
      ),
      width: 1000,
      height: 1500,
      createdAt: baseTs - 1_500_000,
      fileSize: 5_800_000,
      focusPoint: { x: 0.5, y: 0.32, label: '眼部 AF' },
      subtitle: '标准样片 · 2:3 单人脸竖图',
    },
    {
      id: 'demo-std-21x9',
      source: 'demo',
      mediaType: 'photo',
      filename: 'STD_21x9_2100x900.JPG',
      uri: makePosterDataUri(
        '#1C1917',
        '#44403C',
        '标准 21:9 超宽画幅',
        '2100×900 · 电影比例 fit/cover 对照',
        '#F59E0B',
        { x: 0.5, y: 0.5 },
        undefined,
        { width: 1050, height: 450 },
      ),
      width: 2100,
      height: 900,
      createdAt: baseTs - 1_800_000,
      fileSize: 7_200_000,
      focusPoint: { x: 0.5, y: 0.5, label: '构图中心' },
      subtitle: '标准样片 · 21:9 超宽画幅',
    },
    {
      id: 'demo-std-1x3-shot',
      source: 'demo',
      mediaType: 'photo',
      filename: 'STD_1x3_900x2700_Shot.PNG',
      uri: makePosterDataUri(
        '#4C1D95',
        '#2E1065',
        '标准 1:3 超长截图',
        '900×2700 · isScreenshot 极长比例',
        '#C084FC',
        { x: 0.5, y: 0.25 },
        undefined,
        { width: 450, height: 1350 },
      ),
      width: 900,
      height: 2700,
      createdAt: baseTs - 2_100_000,
      fileSize: 2_350_000,
      isScreenshot: true,
      subtitle: '标准样片 · 1:3 手机超长截图',
    },
  ];
}

/**
 * 演示沙盒端侧人脸检测 mock 数据：
 * 覆盖单人睁眼（demo-cam-1/3、demo-std-2x3）、单人闭眼（demo-cam-2）、多人合照乱序输入从左到右重排含闭眼（demo-group-1）及无人脸样片。
 */
export function getDemoFaceDetectionResult(
  asset: Pick<CullAsset, 'id' | 'width' | 'height' | 'mediaType'>,
): FaceDetectionResult {
  const imageWidth = asset.width > 0 ? asset.width : 1200;
  const imageHeight = asset.height > 0 ? asset.height : 1600;

  if (asset.id === 'demo-std-2x3') {
    return {
      assetId: asset.id,
      imageWidth,
      imageHeight,
      durationMs: 4,
      faces: sortDemoFaces(
        [
          {
            box: { x: 0.37, y: 0.2, width: 0.26, height: 0.24 },
            center: { x: 0.5, y: 0.32 },
            eyeCenter: { x: 0.5, y: 0.31 },
            leftEyeOpenScore: 0.31,
            rightEyeOpenScore: 0.3,
            yawDeg: 0,
            rollDeg: 0,
            blinkSuspected: false,
            confidence: 0.99,
          },
        ],
      ),
    };
  }

  if (asset.id === 'demo-cam-1') {
    return {
      assetId: asset.id,
      imageWidth,
      imageHeight,
      durationMs: 4,
      faces: sortDemoFaces(
        [
          {
            box: { x: 0.36, y: 0.22, width: 0.24, height: 0.26 },
            center: { x: 0.48, y: 0.35 },
            eyeCenter: { x: 0.48, y: 0.34 },
            leftEyeOpenScore: 0.27,
            rightEyeOpenScore: 0.28,
            yawDeg: 2,
            rollDeg: -1,
            blinkSuspected: false,
            confidence: 0.99,
          },
        ],
      ),
    };
  }

  if (asset.id === 'demo-cam-2') {
    return {
      assetId: asset.id,
      imageWidth,
      imageHeight,
      durationMs: 4,
      faces: sortDemoFaces(
        [
          {
            box: { x: 0.37, y: 0.23, width: 0.24, height: 0.26 },
            center: { x: 0.49, y: 0.36 },
            eyeCenter: { x: 0.49, y: 0.35 },
            leftEyeOpenScore: 0.09,
            rightEyeOpenScore: 0.1,
            yawDeg: 3,
            rollDeg: 0,
            blinkSuspected: true,
            confidence: 0.98,
          },
        ],
      ),
    };
  }

  if (asset.id === 'demo-cam-3') {
    return {
      assetId: asset.id,
      imageWidth,
      imageHeight,
      durationMs: 4,
      faces: sortDemoFaces(
        [
          {
            box: { x: 0.35, y: 0.22, width: 0.24, height: 0.26 },
            center: { x: 0.47, y: 0.35 },
            eyeCenter: { x: 0.47, y: 0.34 },
            leftEyeOpenScore: 0.29,
            rightEyeOpenScore: 0.28,
            yawDeg: -2,
            rollDeg: 1,
            blinkSuspected: false,
            confidence: 0.99,
          },
        ],
      ),
    };
  }

  if (asset.id === 'demo-group-1') {
    // 故意以乱序传入，验证 normalizeAndSortDetectedFaces 按 centerX 严格从左到右输出 1..3
    return {
      assetId: asset.id,
      imageWidth,
      imageHeight,
      durationMs: 5,
      faces: sortDemoFaces(
        [
          {
            box: { x: 0.7, y: 0.26, width: 0.16, height: 0.22 },
            center: { x: 0.78, y: 0.37 },
            eyeCenter: { x: 0.78, y: 0.35 },
            leftEyeOpenScore: 0.26,
            rightEyeOpenScore: 0.25,
            yawDeg: -8,
            rollDeg: 2,
            blinkSuspected: false,
            confidence: 0.97,
          },
          {
            box: { x: 0.14, y: 0.25, width: 0.16, height: 0.22 },
            center: { x: 0.22, y: 0.36 },
            eyeCenter: { x: 0.22, y: 0.34 },
            leftEyeOpenScore: 0.28,
            rightEyeOpenScore: 0.29,
            yawDeg: 6,
            rollDeg: -2,
            blinkSuspected: false,
            confidence: 0.99,
          },
          {
            box: { x: 0.43, y: 0.22, width: 0.17, height: 0.23 },
            center: { x: 0.515, y: 0.335 },
            eyeCenter: { x: 0.51, y: 0.32 },
            leftEyeOpenScore: 0.08,
            rightEyeOpenScore: 0.11,
            yawDeg: 1,
            rollDeg: 0,
            blinkSuspected: true,
            confidence: 0.98,
          },
        ],
      ),
    };
  }

  return {
    assetId: asset.id,
    imageWidth,
    imageHeight,
    durationMs: 1,
    faces: [],
  };
}

/**
 * 演示沙盒图像质量分析 mock 数据（确定性覆盖正常、失焦、闭眼、过曝/欠曝、连拍次选与截图低质量）。
 */
export const DEMO_QUALITY_ANALYSIS_MAP: Readonly<Record<string, QualityAnalysisResult>> = {
  'demo-cam-1': {
    assetId: 'demo-cam-1',
    globalSharpness: 162,
    regionSharpness: [188],
    clipHigh: 0.02,
    clipLow: 0.03,
    meanLuma: 0.49,
    aesthetics: { overall: 0.48, isUtility: false },
    nima: { technical: 6.8, aesthetic: 6.5, regionTechnical: [7.1] },
    durationMs: 14,
  },
  'demo-cam-2': {
    assetId: 'demo-cam-2',
    globalSharpness: 74,
    regionSharpness: [68],
    clipHigh: 0.04,
    clipLow: 0.03,
    meanLuma: 0.5,
    aesthetics: { overall: 0.05, isUtility: false },
    nima: { technical: 4.1, aesthetic: 4.8, regionTechnical: [3.9] },
    durationMs: 15,
  },
  'demo-cam-3': {
    assetId: 'demo-cam-3',
    globalSharpness: 185,
    regionSharpness: [216],
    clipHigh: 0.01,
    clipLow: 0.02,
    meanLuma: 0.51,
    aesthetics: { overall: 0.66, isUtility: false },
    nima: { technical: 7.4, aesthetic: 7.2, regionTechnical: [7.6] },
    durationMs: 14,
  },
  'demo-group-1': {
    assetId: 'demo-group-1',
    globalSharpness: 148,
    regionSharpness: [152, 134, 146],
    clipHigh: 0.03,
    clipLow: 0.04,
    meanLuma: 0.47,
    aesthetics: { overall: 0.28, isUtility: false },
    nima: { technical: 6.1, aesthetic: 5.8, regionTechnical: [6.3, 5.4, 6.0] },
    durationMs: 19,
  },
  'demo-shot-1': {
    assetId: 'demo-shot-1',
    globalSharpness: 210,
    regionSharpness: [],
    clipHigh: 0.18,
    clipLow: 0.01,
    meanLuma: 0.72,
    aesthetics: { overall: -0.52, isUtility: true },
    nima: { technical: 5.2, aesthetic: 3.1 },
    durationMs: 11,
  },
  'demo-life-1': {
    assetId: 'demo-life-1',
    globalSharpness: 21,
    regionSharpness: [18],
    clipHigh: 0.68,
    clipLow: 0.01,
    meanLuma: 0.89,
    aesthetics: { overall: -0.45, isUtility: false },
    nima: { technical: 2.6, aesthetic: 3.4, regionTechnical: [2.4] },
    durationMs: 13,
  },
  'demo-std-3x2': {
    assetId: 'demo-std-3x2',
    globalSharpness: 132,
    regionSharpness: [140],
    clipHigh: 0.34,
    clipLow: 0.02,
    meanLuma: 0.78,
    aesthetics: { overall: 0.12, isUtility: false },
    nima: { technical: 5.5, aesthetic: 5.2, regionTechnical: [5.7] },
    durationMs: 13,
  },
  'demo-std-2x3': {
    assetId: 'demo-std-2x3',
    globalSharpness: 176,
    regionSharpness: [204],
    clipHigh: 0.02,
    clipLow: 0.02,
    meanLuma: 0.48,
    aesthetics: { overall: 0.59, isUtility: false },
    nima: { technical: 7.2, aesthetic: 6.9, regionTechnical: [7.5] },
    durationMs: 14,
  },
  'demo-std-21x9': {
    assetId: 'demo-std-21x9',
    globalSharpness: 118,
    regionSharpness: [],
    clipHigh: 0.0,
    clipLow: 0.64,
    meanLuma: 0.09,
    aesthetics: { overall: -0.25, isUtility: false },
    nima: { technical: 4.3, aesthetic: 4.1 },
    durationMs: 12,
  },
  'demo-std-1x3-shot': {
    assetId: 'demo-std-1x3-shot',
    globalSharpness: 196,
    regionSharpness: [],
    clipHigh: 0.22,
    clipLow: 0.01,
    meanLuma: 0.76,
    aesthetics: { overall: -0.6, isUtility: true },
    nima: { technical: 5.0, aesthetic: 2.9 },
    durationMs: 11,
  },
};

export function getDemoQualityAnalysisResult(
  asset: Pick<CullAsset, 'id'>,
): QualityAnalysisResult | null {
  return DEMO_QUALITY_ANALYSIS_MAP[asset.id] ?? null;
}
