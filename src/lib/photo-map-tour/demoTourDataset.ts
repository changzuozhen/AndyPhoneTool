/**
 * 相册时空巡游（Photo Map Tour）离线演示样片集。
 * 纯 TypeScript、零 React Native / Expo 运行时依赖；仅使用公开景区坐标与自绘 SVG 海报缩略图。
 *
 * 完整覆盖核心场景：
 * 1. 跨月杭州大本营（西湖 / 西溪湿地，多天常驻形成 isHomeBase）+ 07 月北京、09 月上海、10 月东京远行篇章；
 * 2. 北京全家多手机并发分合流（王府井同出发 -> 环球影城 A 线 / 颐和园 B 线相距约 38km 交替拍照 -> 前门汇合）；
 * 3. SONY ILCE-7M4 无 GPS 微单（含 RAW+JPG 同词干侧车组）：北京组同刻双侧插值，东京组故意偏移 +8h（-8h 校准入轨）；
 * 4. 无坐标截图空洞（isScreenshot: true，保留 missing 且不折断轨迹）；
 * 5. 跨城飞行大圆弧线（静默 2.5 小时、距离 > 180km，生成单线 flight_arc）；
 * 6. 境外东京坐标边界（WGS-84 原样透传不偏转）。
 */
import type { RawTourAssetInput, Wgs84Coord } from './types.ts';

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;

/** 公开景区与交通枢纽参考锚点（WGS-84） */
export const DEMO_TOUR_PLACE_ANCHORS = {
  hzWestLake: { lat: 30.259, lon: 120.1489 },
  hzXixiWetland: { lat: 30.2735, lon: 120.0628 },
  hzAirport: { lat: 30.2295, lon: 120.4344 },
  bjWangfujingHotel: { lat: 39.9142, lon: 116.4112 },
  bjForbiddenCity: { lat: 39.9163, lon: 116.3972 },
  bjUniversalResort: { lat: 39.8528, lon: 116.6808 },
  bjSummerPalace: { lat: 39.9999, lon: 116.2755 },
  bjQianmenRestaurant: { lat: 39.8988, lon: 116.3976 },
  shBund: { lat: 31.24, lon: 121.49 },
  shWukangRoad: { lat: 31.2044, lon: 121.4366 },
  shDisneyland: { lat: 31.1434, lon: 121.658 },
  tyoTower: { lat: 35.6586, lon: 139.7454 },
  tyoSensoji: { lat: 35.7148, lon: 139.7967 },
  tyoShibuya: { lat: 35.6595, lon: 139.7004 },
  tyoShinjukuGyoen: { lat: 35.6852, lon: 139.7101 },
} as const satisfies Record<string, Wgs84Coord>;

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function makeTourPosterDataUri(params: {
  bg1: string;
  bg2: string;
  accent: string;
  title: string;
  subtitle: string;
  badge?: string;
  width?: number;
  height?: number;
}): string {
  const w = params.width ?? 640;
  const h = params.height ?? 480;
  const title = escapeXml(params.title);
  const subtitle = escapeXml(params.subtitle);
  const badge = params.badge ? escapeXml(params.badge) : '';
  const padX = Math.round(w * 0.07);
  const badgeBlock = badge
    ? `<rect x="${padX}" y="30" width="${Math.max(88, badge.length * 16 + 26)}" height="32" rx="16" fill="${params.accent}" opacity="0.24"/>
    <text x="${padX + 14}" y="52" fill="${params.accent}" font-family="sans-serif" font-size="16" font-weight="700">${badge}</text>`
    : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${params.bg1}"/>
        <stop offset="100%" stop-color="${params.bg2}"/>
      </linearGradient>
    </defs>
    <rect width="${w}" height="${h}" fill="url(#g)"/>
    <path d="M ${Math.round(w * 0.08)} ${Math.round(h * 0.56)} Q ${Math.round(w * 0.45)} ${Math.round(h * 0.22)} ${Math.round(w * 0.88)} ${Math.round(h * 0.44)}" fill="none" stroke="${params.accent}" stroke-width="4" stroke-dasharray="10 8" opacity="0.65"/>
    <circle cx="${Math.round(w * 0.24)}" cy="${Math.round(h * 0.46)}" r="10" fill="${params.accent}" opacity="0.8"/>
    <circle cx="${Math.round(w * 0.72)}" cy="${Math.round(h * 0.37)}" r="14" fill="none" stroke="${params.accent}" stroke-width="3" opacity="0.85"/>
    <circle cx="${Math.round(w * 0.72)}" cy="${Math.round(h * 0.37)}" r="5" fill="#F5F5F7"/>
    ${badgeBlock}
    <text x="${padX}" y="${h - 76}" fill="#F5F5F7" font-family="sans-serif" font-size="30" font-weight="700">${title}</text>
    <text x="${padX}" y="${h - 38}" fill="#CBD5E1" font-family="sans-serif" font-size="19">${subtitle}</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function jitterCoord(base: Wgs84Coord, dLat: number, dLon: number, alt?: number): Wgs84Coord {
  const coord: Wgs84Coord = {
    lat: Number((base.lat + dLat).toFixed(6)),
    lon: Number((base.lon + dLon).toFixed(6)),
  };
  if (alt !== undefined) coord.alt = alt;
  return coord;
}

function cstUtc(year: number, month1: number, day: number, hour: number, minute = 0): number {
  return Date.UTC(year, month1 - 1, day, hour - 8, minute, 0);
}

interface TourPalette {
  bg1: string;
  bg2: string;
  accent: string;
}

const PALETTES: Record<'hz' | 'bjA' | 'bjB' | 'bjShared' | 'sh' | 'tyo' | 'cam' | 'shot', TourPalette> = {
  hz: { bg1: '#064E3B', bg2: '#0F172A', accent: '#34D399' },
  bjShared: { bg1: '#1E3A5F', bg2: '#0F172A', accent: '#60A5FA' },
  bjA: { bg1: '#7C2D12', bg2: '#1E1B4B', accent: '#FB923C' },
  bjB: { bg1: '#0C4A6E', bg2: '#134E4A', accent: '#38BDF8' },
  sh: { bg1: '#312E81', bg2: '#0F172A', accent: '#A78BFA' },
  tyo: { bg1: '#831843', bg2: '#1E1B4B', accent: '#F472B6' },
  cam: { bg1: '#1F2937', bg2: '#030712', accent: '#FBBF24' },
  shot: { bg1: '#3B0764', bg2: '#18181B', accent: '#C084FC' },
};

function makeTourAsset(params: {
  id: string;
  filename: string;
  takenAtMs: number;
  title: string;
  subtitle: string;
  palette: TourPalette;
  badge?: string;
  mediaType?: 'photo' | 'video';
  width?: number;
  height?: number;
  cameraModel?: string;
  exifTzOffset?: string;
  ownerUserId?: number;
  rating?: number;
  isScreenshot?: boolean;
  groupStem?: string;
  folderId?: number;
  wgs84?: Wgs84Coord;
  placeLabel?: string;
  cityLabel?: string;
  fileSize?: number;
  durationSec?: number;
}): RawTourAssetInput {
  const poster = makeTourPosterDataUri({
    bg1: params.palette.bg1,
    bg2: params.palette.bg2,
    accent: params.palette.accent,
    title: params.title,
    subtitle: params.subtitle,
    badge: params.badge,
  });
  return {
    id: params.id,
    source: 'demo',
    mediaType: params.mediaType ?? 'photo',
    filename: params.filename,
    uri: poster,
    thumbUri: poster,
    previewUri: poster,
    width: params.width ?? 4032,
    height: params.height ?? 3024,
    takenAtMs: params.takenAtMs,
    cameraModel: params.cameraModel,
    exifTzOffset: params.exifTzOffset,
    ownerUserId: params.ownerUserId,
    rating: params.rating,
    isScreenshot: params.isScreenshot,
    groupStem: params.groupStem,
    folderId: params.folderId,
    wgs84: params.wgs84,
    placeLabel: params.placeLabel,
    cityLabel: params.cityLabel,
    subtitle: params.subtitle,
    fileSize: params.fileSize ?? 4_200_000,
    durationSec: params.durationSec,
  };
}

/** 生成杭州跨月常驻大本营样本（>= 40% 份额、>= 6 个不同日期） */
function buildHangzhouHomeBaseAssets(): RawTourAssetInput[] {
  const days: ReadonlyArray<{
    month: number;
    day: number;
    place: 'hzWestLake' | 'hzXixiWetland' | 'hzAirport';
    label: string;
    times: ReadonlyArray<[number, number, number, string]>;
  }> = [
    {
      month: 6,
      day: 5,
      place: 'hzWestLake',
      label: '西湖·苏堤晨跑',
      times: [
        [8, 10, 4, '西湖晨光'],
        [8, 28, 3, '曲院风荷'],
        [18, 40, 5, '西湖日落'],
        [19, 5, 3, '湖滨夜景'],
      ],
    },
    {
      month: 6,
      day: 14,
      place: 'hzXixiWetland',
      label: '西溪湿地·周末漫步',
      times: [
        [10, 5, 4, '西溪水道'],
        [10, 42, 3, '湿地栈道'],
        [15, 20, 4, '摇橹船影'],
        [16, 12, 3, '苇丛咖啡'],
      ],
    },
    {
      month: 6,
      day: 26,
      place: 'hzWestLake',
      label: '西湖·梅雨傍晚',
      times: [
        [17, 30, 3, '断桥微雨'],
        [18, 15, 4, '宝石山远眺'],
        [19, 10, 4, '湖畔灯火'],
        [19, 45, 2, '归途街景'],
      ],
    },
    {
      month: 7,
      day: 11,
      place: 'hzAirport',
      label: '杭州萧山国际机场',
      times: [
        [8, 15, 3, '出发值机'],
        [8, 40, 4, '候机厅望远'],
      ],
    },
    {
      month: 8,
      day: 12,
      place: 'hzWestLake',
      label: '西湖·盛夏荷风',
      times: [
        [7, 50, 5, '荷塘晓露'],
        [8, 35, 3, '杨公堤林荫'],
        [19, 0, 4, '晚风集市'],
        [19, 32, 3, '音乐喷泉'],
      ],
    },
    {
      month: 9,
      day: 28,
      place: 'hzXixiWetland',
      label: '西溪湿地·初秋',
      times: [
        [9, 40, 4, '秋日芦花'],
        [10, 22, 3, '河渚古街'],
        [16, 5, 4, '落日水镜'],
        [16, 48, 3, '归程小记'],
      ],
    },
    {
      month: 10,
      day: 1,
      place: 'hzAirport',
      label: '杭州萧山国际机场',
      times: [
        [7, 10, 3, '国庆出发'],
        [7, 35, 4, '登机口晨曦'],
      ],
    },
  ];

  const assets: RawTourAssetInput[] = [];
  let seq = 1;
  for (const d of days) {
    const base = DEMO_TOUR_PLACE_ANCHORS[d.place];
    for (let i = 0; i < d.times.length; i += 1) {
      const [h, m, rating, title] = d.times[i];
      const pad = String(seq).padStart(2, '0');
      assets.push(
        makeTourAsset({
          id: `demo-tour-hz-${pad}`,
          filename: `IMG_HZ_${pad}.HEIC`,
          takenAtMs: cstUtc(2026, d.month, d.day, h, m),
          title,
          subtitle: `${d.label} · 杭州大本营`,
          palette: PALETTES.hz,
          badge: 'HOME BASE',
          cameraModel: 'iPhone 15 Pro',
          exifTzOffset: '+08:00',
          ownerUserId: 101,
          rating,
          wgs84: jitterCoord(base, i * 0.00025, i * 0.00018, 18 + i),
          placeLabel: d.label,
          cityLabel: '杭州',
        }),
      );
      seq += 1;
    }
  }
  return assets;
}

/** 生成 07 月北京之旅：含跨城飞行弧、多手机合流->分叉(38km)->汇合、微单同刻插值、截图空洞 */
function buildBeijingTripAssets(): RawTourAssetInput[] {
  const { bjWangfujingHotel, bjForbiddenCity, bjUniversalResort, bjSummerPalace, bjQianmenRestaurant } =
    DEMO_TOUR_PLACE_ANCHORS;
  const assets: RawTourAssetInput[] = [
    // 07-11 杭州 08:40 起飞 -> 静默 2.5h -> 11:10 落地北京王府井，形成 flight_arc
    makeTourAsset({
      id: 'demo-tour-bj-arrive-101',
      filename: 'IMG_BJ_01.HEIC',
      takenAtMs: cstUtc(2026, 7, 11, 11, 10),
      title: '抵达北京·王府井',
      subtitle: '航段静默 2.5h 跨城飞行弧',
      palette: PALETTES.bjShared,
      badge: 'FLIGHT ARC',
      cameraModel: 'iPhone 15 Pro',
      exifTzOffset: '+08:00',
      ownerUserId: 101,
      rating: 4,
      wgs84: jitterCoord(bjWangfujingHotel, 0, 0, 48),
      placeLabel: '王府井酒店',
      cityLabel: '北京',
    }),
    // 无坐标登机牌截图（保留 missing，不折断轨迹）
    makeTourAsset({
      id: 'demo-tour-bj-shot-boarding',
      filename: 'Screenshot_BoardingPass_BJ.PNG',
      takenAtMs: cstUtc(2026, 7, 11, 10, 0),
      title: '航班登机牌截图',
      subtitle: '无坐标截图 · 保持 missing 不折断轨迹',
      palette: PALETTES.shot,
      badge: 'SCREENSHOT',
      width: 1179,
      height: 2556,
      isScreenshot: true,
      rating: 1,
      fileSize: 1_240_000,
    }),
    // 07-12 早晨同一酒店多手机共同出发（<= 300m 合流）
    makeTourAsset({
      id: 'demo-tour-bj-morning-101',
      filename: 'IMG_BJ_02.HEIC',
      takenAtMs: cstUtc(2026, 7, 12, 9, 0),
      title: '王府井出发 · 手机 A',
      subtitle: 'owner 101 与 102 同酒店出发合流',
      palette: PALETTES.bjShared,
      badge: 'CO-TRAVEL',
      cameraModel: 'iPhone 15 Pro',
      exifTzOffset: '+08:00',
      ownerUserId: 101,
      rating: 3,
      wgs84: jitterCoord(bjWangfujingHotel, 0.00015, 0.0001, 46),
      placeLabel: '王府井酒店',
      cityLabel: '北京',
    }),
    makeTourAsset({
      id: 'demo-tour-bj-morning-102',
      filename: 'IMG_BJ_03.HEIC',
      takenAtMs: cstUtc(2026, 7, 12, 9, 2),
      title: '王府井出发 · 手机 B',
      subtitle: '距离手机 A < 50m，合并主航线',
      palette: PALETTES.bjShared,
      badge: 'CO-TRAVEL',
      cameraModel: 'iPhone 14',
      exifTzOffset: '+08:00',
      ownerUserId: 102,
      rating: 4,
      wgs84: jitterCoord(bjWangfujingHotel, -0.0001, 0.00015, 46),
      placeLabel: '王府井酒店',
      cityLabel: '北京',
    }),
    // 上午故宫段：穿插无 GPS SONY ILCE-7M4（ARW+JPG 同词干侧车组）供双侧插值 interpolated_bridge
    makeTourAsset({
      id: 'demo-tour-bj-bridge-prev',
      filename: 'IMG_BJ_04.HEIC',
      takenAtMs: cstUtc(2026, 7, 12, 10, 15),
      title: '故宫午门前锚点',
      subtitle: '微单双侧插值前锚点',
      palette: PALETTES.bjShared,
      cameraModel: 'iPhone 15 Pro',
      exifTzOffset: '+08:00',
      ownerUserId: 101,
      rating: 4,
      wgs84: jitterCoord(bjForbiddenCity, -0.0008, 0.0001, 50),
      placeLabel: '故宫博物院',
      cityLabel: '北京',
    }),
    makeTourAsset({
      id: 'demo-tour-bj-sony-arw',
      filename: 'DSC09102.ARW',
      takenAtMs: cstUtc(2026, 7, 12, 10, 25),
      title: '故宫红墙 · 微单 RAW',
      subtitle: 'SONY ILCE-7M4 · 无 GPS 侧车组',
      palette: PALETTES.cam,
      badge: 'RAW+JPG',
      width: 7008,
      height: 4672,
      cameraModel: 'SONY ILCE-7M4',
      exifTzOffset: '+08:00',
      groupStem: 'DSC09102',
      folderId: 201,
      rating: 5,
      fileSize: 38_500_000,
    }),
    makeTourAsset({
      id: 'demo-tour-bj-sony-jpg',
      filename: 'DSC09102.JPG',
      takenAtMs: cstUtc(2026, 7, 12, 10, 25),
      title: '故宫红墙 · 微单 JPG',
      subtitle: 'SONY ILCE-7M4 · 双侧插值入轨',
      palette: PALETTES.cam,
      badge: 'RAW+JPG',
      width: 7008,
      height: 4672,
      cameraModel: 'SONY ILCE-7M4',
      exifTzOffset: '+08:00',
      groupStem: 'DSC09102',
      folderId: 201,
      rating: 5,
      fileSize: 12_400_000,
    }),
    makeTourAsset({
      id: 'demo-tour-bj-bridge-next',
      filename: 'IMG_BJ_05.HEIC',
      takenAtMs: cstUtc(2026, 7, 12, 10, 35),
      title: '故宫太和殿后锚点',
      subtitle: '微单双侧插值后锚点',
      palette: PALETTES.bjShared,
      cameraModel: 'iPhone 15 Pro',
      exifTzOffset: '+08:00',
      ownerUserId: 101,
      rating: 5,
      wgs84: jitterCoord(bjForbiddenCity, 0.0008, -0.0001, 52),
      placeLabel: '故宫博物院',
      cityLabel: '北京',
    }),
  ];

  // 下午分叉：A 线（环球影城，owner 101）与 B 线（颐和园，owner 102），相距 ~38km，每 5~10 分钟交替拍照
  const forkBaseMs = cstUtc(2026, 7, 12, 13, 30);
  const forkPairs: ReadonlyArray<[number, number, string, string]> = [
    [0, 6, '环球影城·好莱坞大道', '颐和园·东宫门'],
    [14, 21, '环球影城·哈利波特园区', '颐和园·长廊画影'],
    [29, 36, '环球影城·变形金刚基地', '颐和园·佛香阁'],
    [44, 52, '环球影城·未来水世界', '颐和园·十七孔桥'],
  ];
  forkPairs.forEach(([minA, minB, titleA, titleB], idx) => {
    assets.push(
      makeTourAsset({
        id: `demo-tour-bj-laneA-${idx + 1}`,
        filename: `IMG_BJ_A${idx + 1}.HEIC`,
        takenAtMs: forkBaseMs + minA * MIN_MS,
        title: titleA,
        subtitle: 'A 线 · owner 101 · 环球影城分叉',
        palette: PALETTES.bjA,
        badge: 'LANE A',
        cameraModel: 'iPhone 15 Pro',
        exifTzOffset: '+08:00',
        ownerUserId: 101,
        rating: idx === 1 ? 5 : 4,
        wgs84: jitterCoord(bjUniversalResort, idx * 0.0003, idx * 0.00025, 35),
        placeLabel: '北京环球影城',
        cityLabel: '北京',
      }),
      makeTourAsset({
        id: `demo-tour-bj-laneB-${idx + 1}`,
        filename: `IMG_BJ_B${idx + 1}.HEIC`,
        takenAtMs: forkBaseMs + minB * MIN_MS,
        title: titleB,
        subtitle: 'B 线 · owner 102 · 颐和园分叉',
        palette: PALETTES.bjB,
        badge: 'LANE B',
        cameraModel: 'iPhone 14',
        exifTzOffset: '+08:00',
        ownerUserId: 102,
        rating: idx === 2 ? 5 : 4,
        wgs84: jitterCoord(bjSummerPalace, idx * 0.00025, -idx * 0.0002, 54),
        placeLabel: '颐和园',
        cityLabel: '北京',
      }),
    );
  });

  // 晚间前门餐厅重逢汇合（<= 300m）
  assets.push(
    makeTourAsset({
      id: 'demo-tour-bj-merge-101',
      filename: 'IMG_BJ_MERGE_1.HEIC',
      takenAtMs: cstUtc(2026, 7, 12, 18, 40),
      title: '前门晚餐汇合 · 手机 A',
      subtitle: '两线重逢，重新合并主轨',
      palette: PALETTES.bjShared,
      badge: 'MERGE',
      cameraModel: 'iPhone 15 Pro',
      exifTzOffset: '+08:00',
      ownerUserId: 101,
      rating: 5,
      wgs84: jitterCoord(bjQianmenRestaurant, 0.00012, -0.0001, 45),
      placeLabel: '前门餐厅',
      cityLabel: '北京',
    }),
    makeTourAsset({
      id: 'demo-tour-bj-merge-102',
      filename: 'IMG_BJ_MERGE_2.HEIC',
      takenAtMs: cstUtc(2026, 7, 12, 18, 43),
      title: '前门晚餐汇合 · 手机 B',
      subtitle: '距离手机 A < 40m，双轨收敛',
      palette: PALETTES.bjShared,
      badge: 'MERGE',
      cameraModel: 'iPhone 14',
      exifTzOffset: '+08:00',
      ownerUserId: 102,
      rating: 4,
      wgs84: jitterCoord(bjQianmenRestaurant, -0.0001, 0.00012, 45),
      placeLabel: '前门餐厅',
      cityLabel: '北京',
    }),
  );

  return assets;
}

/** 生成 09 月上海周末小旅行（含聊天截图空洞） */
function buildShanghaiTripAssets(): RawTourAssetInput[] {
  const { shBund, shWukangRoad, shDisneyland } = DEMO_TOUR_PLACE_ANCHORS;
  return [
    makeTourAsset({
      id: 'demo-tour-sh-1',
      filename: 'IMG_SH_01.HEIC',
      takenAtMs: cstUtc(2026, 9, 19, 10, 30),
      title: '武康路街角咖啡',
      subtitle: '上海秋游 · 梧桐光影',
      palette: PALETTES.sh,
      cameraModel: 'iPhone 15 Pro',
      exifTzOffset: '+08:00',
      ownerUserId: 101,
      rating: 4,
      wgs84: jitterCoord(shWukangRoad, 0, 0, 9),
      placeLabel: '武康路',
      cityLabel: '上海',
    }),
    makeTourAsset({
      id: 'demo-tour-sh-shot-chat',
      filename: 'Screenshot_Restaurant_SH.PNG',
      takenAtMs: cstUtc(2026, 9, 19, 12, 15),
      title: '餐厅排队截图',
      subtitle: '无坐标截图 · 保持 missing',
      palette: PALETTES.shot,
      badge: 'SCREENSHOT',
      width: 1179,
      height: 2556,
      isScreenshot: true,
      rating: 0,
      fileSize: 980_000,
    }),
    makeTourAsset({
      id: 'demo-tour-sh-2',
      filename: 'IMG_SH_02.HEIC',
      takenAtMs: cstUtc(2026, 9, 19, 18, 20),
      title: '外滩蓝调时刻',
      subtitle: '黄浦江两岸初亮灯',
      palette: PALETTES.sh,
      cameraModel: 'iPhone 15 Pro',
      exifTzOffset: '+08:00',
      ownerUserId: 101,
      rating: 5,
      wgs84: jitterCoord(shBund, 0, 0, 12),
      placeLabel: '外滩',
      cityLabel: '上海',
    }),
    makeTourAsset({
      id: 'demo-tour-sh-3',
      filename: 'IMG_SH_03.HEIC',
      takenAtMs: cstUtc(2026, 9, 20, 14, 10),
      title: '迪士尼奇幻城堡',
      subtitle: '上海之旅次日巡游',
      palette: PALETTES.sh,
      cameraModel: 'iPhone 15 Pro',
      exifTzOffset: '+08:00',
      ownerUserId: 101,
      rating: 5,
      wgs84: jitterCoord(shDisneyland, 0, 0, 14),
      placeLabel: '上海迪士尼',
      cityLabel: '上海',
    }),
  ];
}

/** 生成 10 月东京境外之旅：WGS-84 原样透传不偏转 + 微单 +8h 时钟错位样本 */
function buildTokyoTripAssets(): RawTourAssetInput[] {
  const { tyoTower, tyoSensoji, tyoShibuya, tyoShinjukuGyoen } = DEMO_TOUR_PLACE_ANCHORS;
  const towerStartMs = cstUtc(2026, 10, 1, 16, 0);
  const towerEndMs = cstUtc(2026, 10, 1, 16, 30);
  const sonyTrueMs = cstUtc(2026, 10, 1, 16, 15);
  return [
    makeTourAsset({
      id: 'demo-tour-tyo-1',
      filename: 'IMG_TYO_01.HEIC',
      takenAtMs: cstUtc(2026, 10, 1, 11, 20),
      title: '浅草寺雷门',
      subtitle: '境外 WGS-84 原样透传不偏转',
      palette: PALETTES.tyo,
      badge: 'WGS-84',
      cameraModel: 'iPhone 15 Pro',
      exifTzOffset: '+09:00',
      ownerUserId: 101,
      rating: 4,
      wgs84: tyoSensoji,
      placeLabel: '浅草寺',
      cityLabel: '东京',
    }),
    makeTourAsset({
      id: 'demo-tour-tyo-2',
      filename: 'IMG_TYO_02.HEIC',
      takenAtMs: cstUtc(2026, 10, 1, 14, 5),
      title: '新宿御苑秋色',
      subtitle: '境外 WGS-84 坐标边界验证',
      palette: PALETTES.tyo,
      badge: 'WGS-84',
      cameraModel: 'iPhone 15 Pro',
      exifTzOffset: '+09:00',
      ownerUserId: 101,
      rating: 4,
      wgs84: tyoShinjukuGyoen,
      placeLabel: '新宿御苑',
      cityLabel: '东京',
    }),
    makeTourAsset({
      id: 'demo-tour-tyo-tower-prev',
      filename: 'IMG_TYO_03.HEIC',
      takenAtMs: towerStartMs,
      title: '东京塔·芝公园入口',
      subtitle: '微单 -8h 校准前锚点',
      palette: PALETTES.tyo,
      badge: 'WGS-84',
      cameraModel: 'iPhone 15 Pro',
      exifTzOffset: '+09:00',
      ownerUserId: 101,
      rating: 5,
      wgs84: jitterCoord(tyoTower, -0.0004, -0.0003, 24),
      placeLabel: '东京塔',
      cityLabel: '东京',
    }),
    // 故意在 takenAtMs 上偏移 +8h（模拟跨国忘改相机时钟，配合 -8h 校准可完美落入东京塔区间）
    makeTourAsset({
      id: 'demo-tour-tyo-sony-arw',
      filename: 'DSC09840.ARW',
      takenAtMs: sonyTrueMs + 8 * HOUR_MS,
      title: '东京塔夜景 · 微单 RAW',
      subtitle: '时钟错位 +8h，配合 -8h 校准入轨',
      palette: PALETTES.cam,
      badge: '+8H OFFSET',
      width: 7008,
      height: 4672,
      cameraModel: 'SONY ILCE-7M4',
      exifTzOffset: '+08:00',
      groupStem: 'DSC09840',
      folderId: 301,
      rating: 5,
      fileSize: 39_100_000,
    }),
    makeTourAsset({
      id: 'demo-tour-tyo-sony-jpg',
      filename: 'DSC09840.JPG',
      takenAtMs: sonyTrueMs + 8 * HOUR_MS,
      title: '东京塔夜景 · 微单 JPG',
      subtitle: '时钟错位 +8h，配合 -8h 校准入轨',
      palette: PALETTES.cam,
      badge: '+8H OFFSET',
      width: 7008,
      height: 4672,
      cameraModel: 'SONY ILCE-7M4',
      exifTzOffset: '+08:00',
      groupStem: 'DSC09840',
      folderId: 301,
      rating: 5,
      fileSize: 13_200_000,
    }),
    makeTourAsset({
      id: 'demo-tour-tyo-tower-next',
      filename: 'IMG_TYO_04.HEIC',
      takenAtMs: towerEndMs,
      title: '东京塔·展望台仰望',
      subtitle: '微单 -8h 校准后锚点',
      palette: PALETTES.tyo,
      badge: 'WGS-84',
      cameraModel: 'iPhone 15 Pro',
      exifTzOffset: '+09:00',
      ownerUserId: 101,
      rating: 5,
      wgs84: jitterCoord(tyoTower, 0.0003, 0.00025, 28),
      placeLabel: '东京塔',
      cityLabel: '东京',
    }),
    makeTourAsset({
      id: 'demo-tour-tyo-5',
      filename: 'C0148.MP4',
      mediaType: 'video',
      takenAtMs: cstUtc(2026, 10, 1, 19, 10),
      title: '涩谷十字路口延时',
      subtitle: '境外 WGS-84 街景录像 · 18 秒',
      palette: PALETTES.tyo,
      badge: 'VIDEO',
      width: 1920,
      height: 1080,
      cameraModel: 'iPhone 15 Pro',
      exifTzOffset: '+09:00',
      ownerUserId: 101,
      rating: 5,
      wgs84: tyoShibuya,
      placeLabel: '涩谷',
      cityLabel: '东京',
      durationSec: 18,
      fileSize: 96_000_000,
    }),
  ];
}

/** 加载相册时空巡游离线演示样片集 */
export function loadDemoMapTourAssets(): RawTourAssetInput[] {
  return [
    ...buildHangzhouHomeBaseAssets(),
    ...buildBeijingTripAssets(),
    ...buildShanghaiTripAssets(),
    ...buildTokyoTripAssets(),
  ];
}
