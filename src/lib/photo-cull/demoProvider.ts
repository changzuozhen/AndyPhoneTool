/**
 * 离线演示样片集（零权限即可体验 Phoom 滑卡、连拍对照与合焦放大）。
 */
import type { CullAsset } from './types';

function makePosterDataUri(
  bg1: string,
  bg2: string,
  title: string,
  subtitle: string,
  accent: string,
  focus?: { x: number; y: number },
): string {
  const fx = focus ? Math.round(focus.x * 600) : 300;
  const fy = focus ? Math.round(focus.y * 800) : 360;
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
