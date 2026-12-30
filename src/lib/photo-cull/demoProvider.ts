/**
 * 离线演示样片集（零权限即可体验 Phoom 滑卡、连拍对照、合焦放大与端侧多人验脸/闭眼巡检）。
 */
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
): string {
  const fx = focus ? Math.round(focus.x * 600) : 300;
  const fy = focus ? Math.round(focus.y * 800) : 360;
  const extras = (extraMarkers ?? [])
    .map((m) => {
      const mx = Math.round(m.x * 600);
      const my = Math.round(m.y * 800);
      return `<circle cx="${mx}" cy="${my}" r="68" fill="none" stroke="${m.color}" stroke-width="3" stroke-dasharray="8 6" opacity="0.72"/><circle cx="${mx}" cy="${my}" r="28" fill="${m.color}" opacity="0.22"/>`;
    })
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" viewBox="0 0 600 800">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${bg1}"/>
        <stop offset="100%" stop-color="${bg2}"/>
      </linearGradient>
    </defs>
    <rect width="600" height="800" fill="url(#g)"/>
    <circle cx="${fx}" cy="${fy}" r="96" fill="none" stroke="${accent}" stroke-width="3" stroke-dasharray="10 8" opacity="0.65"/>
    <circle cx="${fx}" cy="${fy}" r="42" fill="${accent}" opacity="0.22"/>
    ${extras}
    <text x="48" y="650" fill="#F5F5F7" font-family="sans-serif" font-size="34" font-weight="700">${title}</text>
    <text x="48" y="700" fill="#9CA3AF" font-family="sans-serif" font-size="22">${subtitle}</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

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
      uri: makePosterDataUri('#3B0764', '#581C87', '取件码临时截图', '建议左滑加入待删暂存池', '#FFB347', { x: 0.5, y: 0.5 }),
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
      uri: makePosterDataUri('#18181B', '#27272A', '4K 60fps 街景录像', 'MP4+XML · 148 MB 大体积', '#4DA3FF', { x: 0.5, y: 0.48 }),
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
      uri: makePosterDataUri('#7C2D12', '#9A3412', '日落城市天际线', 'HEIC · 点下方胶囊一键归入相册', '#FFB347', { x: 0.55, y: 0.42 }),
      width: 4032,
      height: 3024,
      createdAt: baseTs - 900_000,
      fileSize: 4_120_000,
      subtitle: '本机相册 · 实况照片',
    },
  ];
}

/**
 * 演示沙盒端侧人脸检测 mock 数据：
 * 覆盖单人睁眼（demo-cam-1/3）、单人闭眼（demo-cam-2）、多人合照乱序输入从左到右重排含闭眼（demo-group-1）及无人脸样片。
 */
export function getDemoFaceDetectionResult(
  asset: Pick<CullAsset, 'id' | 'width' | 'height' | 'mediaType'>,
): FaceDetectionResult {
  const imageWidth = asset.width > 0 ? asset.width : 1200;
  const imageHeight = asset.height > 0 ? asset.height : 1600;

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
