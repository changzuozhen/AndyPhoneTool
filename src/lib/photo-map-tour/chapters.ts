/**
 * 常驻大本营（Home Base）识别、跨城远行篇章（Trip Chapters）切分与仅远行过滤。
 * 纯 TypeScript、零 React Native / Expo 运行时依赖。
 */
import { haversineDistanceKm, sampleGreatCircleArc, computeGroundSpeedKmh } from './coords.ts';
import {
  DEFAULT_MAP_TOUR_STRATEGY,
  type GeoTourPoint,
  type MapTourStrategyConfig,
  type StayNode,
  type TrackGraphResult,
  type TrackLane,
  type TrackSegment,
  type TripChapter,
  type Wgs84Coord,
} from './types.ts';

const CST_OFFSET_MS = 8 * 3_600_000;
const DAY_MS = 86_400_000;
const AWAY_CHAPTER_SPLIT_GAP_MS = 7 * DAY_MS;
const NO_HOME_CHAPTER_SPLIT_GAP_MS = 3 * DAY_MS;
const NO_HOME_CITY_SWITCH_GAP_MS = 18 * 3_600_000;

const KNOWN_PUBLIC_CITY_CENTERS: ReadonlyArray<{ name: string; center: Wgs84Coord; radiusKm: number }> = [
  { name: '杭州', center: { lat: 30.259, lon: 120.1489 }, radiusKm: 55 },
  { name: '上海', center: { lat: 31.2304, lon: 121.4737 }, radiusKm: 55 },
  { name: '北京', center: { lat: 39.9142, lon: 116.4074 }, radiusKm: 65 },
  { name: '深圳', center: { lat: 22.5431, lon: 114.0579 }, radiusKm: 45 },
  { name: '广州', center: { lat: 23.1291, lon: 113.2644 }, radiusKm: 50 },
  { name: '成都', center: { lat: 30.5728, lon: 104.0668 }, radiusKm: 55 },
  { name: '三亚', center: { lat: 18.2528, lon: 109.5119 }, radiusKm: 50 },
  { name: '乌鲁木齐', center: { lat: 43.8256, lon: 87.6168 }, radiusKm: 60 },
  { name: '拉萨', center: { lat: 29.6525, lon: 91.1322 }, radiusKm: 55 },
  { name: '哈尔滨', center: { lat: 45.8038, lon: 126.5349 }, radiusKm: 55 },
  { name: '东京', center: { lat: 35.6762, lon: 139.6503 }, radiusKm: 60 },
  { name: '首尔', center: { lat: 37.5665, lon: 126.978 }, radiusKm: 50 },
  { name: '巴黎', center: { lat: 48.8566, lon: 2.3522 }, radiusKm: 50 },
  { name: '纽约', center: { lat: 40.7128, lon: -74.006 }, radiusKm: 55 },
];

function normalizeCityToken(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/(?:特别行政区|自治区|自治州|地区|市)$/u, '').trim();
  return cleaned.length > 0 ? cleaned : trimmed;
}

function extractCityFromPlaceLabel(placeLabel?: string): string | null {
  if (!placeLabel) return null;
  const parts = placeLabel
    .split(/[·,/|\s]+/u)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const part of parts) {
    if (part.endsWith('市') && part.length >= 2) {
      return normalizeCityToken(part);
    }
    for (const known of KNOWN_PUBLIC_CITY_CENTERS) {
      if (part.startsWith(known.name)) {
        return known.name;
      }
    }
  }
  return null;
}

/**
 * 解析停留点的标准城市短名（优先 cityLabel -> placeLabel -> 公开城市中心匹配 -> 经纬网格桶）。
 */
export function resolveStayCityName(stay: Pick<StayNode, 'cityLabel' | 'placeLabel' | 'centerWgs84'>): string {
  const explicit = normalizeCityToken(stay.cityLabel);
  if (explicit) return explicit;

  const fromPlace = extractCityFromPlaceLabel(stay.placeLabel);
  if (fromPlace) return fromPlace;

  let bestCity: string | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const city of KNOWN_PUBLIC_CITY_CENTERS) {
    const distKm = haversineDistanceKm(stay.centerWgs84, city.center);
    if (distKm <= city.radiusKm && distKm < bestDist) {
      bestDist = distKm;
      bestCity = city.name;
    }
  }
  if (bestCity) return bestCity;

  const latBucket = (Math.round(stay.centerWgs84.lat * 2) / 2).toFixed(1);
  const lonBucket = (Math.round(stay.centerWgs84.lon * 2) / 2).toFixed(1);
  return `区域(${latBucket},${lonBucket})`;
}

function toCstCalendarDayKey(timestampMs: number): string {
  const d = new Date(timestampMs + CST_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatCstMonthLabel(timestampMs: number): string {
  const d = new Date(timestampMs + CST_OFFSET_MS);
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${m}月`;
}

/**
 * 识别满足占比 >= homeBaseMinShare 且活跃天数 >= homeBaseMinDistinctDays 的常驻大本营城市，
 * 并原地更新 stayNodes[i].isHomeBase 标记。
 */
export function annotateHomeBaseStays(
  stayNodes: StayNode[],
  pointsById: ReadonlyMap<string, GeoTourPoint>,
  strategy: MapTourStrategyConfig = DEFAULT_MAP_TOUR_STRATEGY,
): string | null {
  if (stayNodes.length === 0) return null;

  interface CityStats {
    pointCount: number;
    stayCount: number;
    days: Set<string>;
  }

  const statsByCity = new Map<string, CityStats>();
  const cityByStayId = new Map<string, string>();
  let totalPoints = 0;

  for (const stay of stayNodes) {
    const city = resolveStayCityName(stay);
    cityByStayId.set(stay.id, city);
    let bucket = statsByCity.get(city);
    if (!bucket) {
      bucket = { pointCount: 0, stayCount: 0, days: new Set<string>() };
      statsByCity.set(city, bucket);
    }
    const stayWeight = Math.max(1, stay.pointIds.length);
    bucket.pointCount += stayWeight;
    bucket.stayCount += 1;
    totalPoints += stayWeight;

    bucket.days.add(toCstCalendarDayKey(stay.startMs));
    bucket.days.add(toCstCalendarDayKey(stay.endMs));
    for (const pid of stay.pointIds) {
      const pt = pointsById.get(pid);
      if (pt) {
        bucket.days.add(toCstCalendarDayKey(pt.effectiveTimeMs));
      }
    }
  }

  let homeBaseCity: string | null = null;
  let bestScore = -1;

  if (totalPoints > 0) {
    for (const [city, stat] of statsByCity.entries()) {
      const share = stat.pointCount / totalPoints;
      const distinctDays = stat.days.size;
      if (
        share >= strategy.homeBaseMinShare &&
        distinctDays >= strategy.homeBaseMinDistinctDays
      ) {
        const score = share * 1_000 + distinctDays;
        if (score > bestScore) {
          bestScore = score;
          homeBaseCity = city;
        }
      }
    }
  }

  for (const stay of stayNodes) {
    stay.isHomeBase = homeBaseCity !== null && cityByStayId.get(stay.id) === homeBaseCity;
  }

  return homeBaseCity;
}

function buildChapterTitle(
  startMs: number,
  isHomeBaseCommute: boolean,
  distinctCities: readonly string[],
  homeBaseCity: string | null,
): string {
  const monthLabel = formatCstMonthLabel(startMs);
  if (isHomeBaseCommute && homeBaseCity) {
    return `${monthLabel} · ${homeBaseCity}日常`;
  }
  if (distinctCities.length === 0) {
    return `${monthLabel} · 旅途巡游`;
  }
  if (distinctCities.length === 1) {
    return `${monthLabel} · ${distinctCities[0]}`;
  }
  if (distinctCities.length === 2) {
    return `${monthLabel} · ${distinctCities[0]}·${distinctCities[1]}`;
  }
  return `${monthLabel} · ${distinctCities[0]}等${distinctCities.length}城`;
}

/**
 * 识别常驻大本营并按离开/返回大本营（或长间隔跨城）切分为远行篇章与日常通勤段。
 */
export function buildTripChapters(
  graph: TrackGraphResult,
  strategy: MapTourStrategyConfig = DEFAULT_MAP_TOUR_STRATEGY,
): { chapters: TripChapter[]; homeBaseCity: string | null } {
  if (graph.stayNodes.length === 0) {
    return { chapters: [], homeBaseCity: null };
  }

  const pointsById = new Map<string, GeoTourPoint>();
  for (const p of graph.points) {
    pointsById.set(p.assetId, p);
  }

  const effectiveStrategy: MapTourStrategyConfig = {
    ...DEFAULT_MAP_TOUR_STRATEGY,
    ...strategy,
  };
  const homeBaseCity = annotateHomeBaseStays(graph.stayNodes, pointsById, effectiveStrategy);

  const sortedStays = [...graph.stayNodes].sort((a, b) =>
    a.startMs !== b.startMs ? a.startMs - b.startMs : a.id.localeCompare(b.id),
  );

  const stayGroups: Array<{ isHome: boolean; stays: StayNode[] }> = [];
  for (const stay of sortedStays) {
    const city = resolveStayCityName(stay);
    const isHome = homeBaseCity !== null && city === homeBaseCity;
    const prevGroup = stayGroups[stayGroups.length - 1];

    if (!prevGroup) {
      stayGroups.push({ isHome, stays: [stay] });
      continue;
    }

    const prevLastStay = prevGroup.stays[prevGroup.stays.length - 1];
    const gapMs = stay.startMs - prevLastStay.endMs;
    const prevLastCity = resolveStayCityName(prevLastStay);

    let shouldSplit = false;
    if (homeBaseCity !== null) {
      if (prevGroup.isHome !== isHome) {
        shouldSplit = true;
      } else if (!isHome && gapMs > AWAY_CHAPTER_SPLIT_GAP_MS) {
        shouldSplit = true;
      }
    } else if (
      gapMs > NO_HOME_CHAPTER_SPLIT_GAP_MS ||
      (city !== prevLastCity && gapMs >= NO_HOME_CITY_SWITCH_GAP_MS)
    ) {
      shouldSplit = true;
    }

    if (shouldSplit) {
      stayGroups.push({ isHome, stays: [stay] });
    } else {
      prevGroup.stays.push(stay);
    }
  }

  const chapters: TripChapter[] = stayGroups.map((group, idx) => {
    let startMs = group.stays[0].startMs;
    let endMs = group.stays[0].endMs;
    const pointIdSet = new Set<string>();
    const distinctCities: string[] = [];
    const seenCity = new Set<string>();
    const laneCounts = new Map<string, number>();
    let bestCoverStay: StayNode = group.stays[0];

    for (const stay of group.stays) {
      if (stay.startMs < startMs) startMs = stay.startMs;
      if (stay.endMs > endMs) endMs = stay.endMs;
      for (const pid of stay.pointIds) {
        pointIdSet.add(pid);
      }
      const city = resolveStayCityName(stay);
      if (!seenCity.has(city)) {
        seenCity.add(city);
        distinctCities.push(city);
      }
      laneCounts.set(stay.laneId, (laneCounts.get(stay.laneId) ?? 0) + stay.pointIds.length);
      if (
        stay.maxRating > bestCoverStay.maxRating ||
        (stay.maxRating === bestCoverStay.maxRating &&
          stay.pointIds.length > bestCoverStay.pointIds.length)
      ) {
        bestCoverStay = stay;
      }
    }

    let primaryLaneId = graph.primaryLaneId || group.stays[0].laneId;
    let bestLaneCount = -1;
    for (const [laneId, count] of laneCounts.entries()) {
      if (count > bestLaneCount) {
        bestLaneCount = count;
        primaryLaneId = laneId;
      }
    }

    return {
      id: `chapter-${idx + 1}`,
      title: buildChapterTitle(startMs, group.isHome, distinctCities, homeBaseCity),
      startMs,
      endMs,
      isHomeBaseCommute: group.isHome,
      pointCount: pointIdSet.size,
      stayCount: group.stays.length,
      distinctCities,
      primaryLaneId,
      coverAssetId: bestCoverStay.coverAssetId,
    };
  });

  return { chapters, homeBaseCity };
}

/**
 * 折叠常驻大本营日常通勤点，仅保留远行篇章（!isHomeBaseCommute）对应的节点、航段与轨道。
 */
export function filterGraphForTripChaptersOnly(
  graph: TrackGraphResult,
  chapters: readonly TripChapter[],
): TrackGraphResult {
  const awayChapters = chapters.filter((c) => !c.isHomeBaseCommute);
  if (awayChapters.length === 0) {
    return {
      points: [],
      missingPoints: [],
      stayNodes: [],
      segments: [],
      lanes: [],
      forkMergeEvents: [],
      primaryLaneId: '',
      tMinMs: 0,
      tMaxMs: 0,
      cameraModels: [...graph.cameraModels],
      stats: {
        totalInputCount: graph.stats.totalInputCount,
        exifCount: 0,
        interpolatedCount: 0,
        missingCount: 0,
      },
    };
  }

  const isInAwayWindow = (t: number): boolean =>
    awayChapters.some((ch) => t >= ch.startMs && t <= ch.endMs);

  const stayNodes = graph.stayNodes.filter(
    (s) => !s.isHomeBase && (isInAwayWindow(s.startMs) || isInAwayWindow(s.endMs)),
  );
  const keptStayIds = new Set(stayNodes.map((s) => s.id));
  const stayById = new Map(stayNodes.map((s) => [s.id, s]));

  const points = graph.points.filter((p) => p.stayNodeId !== undefined && keptStayIds.has(p.stayNodeId));
  const missingPoints = graph.missingPoints.filter((p) => isInAwayWindow(p.effectiveTimeMs));

  const segments: TrackSegment[] = graph.segments.filter(
    (seg) => keptStayIds.has(seg.fromStayId) && keptStayIds.has(seg.toStayId),
  );

  // 为主线相邻远行篇章之间补齐跨城飞行桥接弧线，使折叠大本营后各远行篇章航线依然连贯
  const existingPairs = new Set(segments.map((s) => `${s.laneId}::${s.fromStayId}->${s.toStayId}`));
  const primaryStays = stayNodes
    .filter((s) => s.laneId === graph.primaryLaneId)
    .sort((a, b) => a.startMs - b.startMs);

  for (let i = 1; i < primaryStays.length; i += 1) {
    const prev = primaryStays[i - 1];
    const curr = primaryStays[i];
    const pairKey = `${graph.primaryLaneId}::${prev.id}->${curr.id}`;
    if (existingPairs.has(pairKey)) continue;
    const distKm = haversineDistanceKm(prev.centerWgs84, curr.centerWgs84);
    if (distKm >= DEFAULT_MAP_TOUR_STRATEGY.minFlightDistanceKm) {
      const durationMs = Math.max(1, curr.startMs - prev.endMs);
      segments.push({
        id: `seg-trip-bridge-${prev.id}-${curr.id}`,
        laneId: graph.primaryLaneId,
        fromStayId: prev.id,
        toStayId: curr.id,
        kind: 'flight_arc',
        startMs: prev.endMs,
        endMs: curr.startMs,
        distanceKm: distKm,
        durationMs,
        speedKmh: computeGroundSpeedKmh(prev.centerWgs84, curr.centerWgs84, durationMs),
        waypoints: sampleGreatCircleArc(prev.centerWgs84, curr.centerWgs84, 24),
      });
      existingPairs.add(pairKey);
    }
  }

  segments.sort((a, b) => (a.startMs !== b.startMs ? a.startMs - b.startMs : a.id.localeCompare(b.id)));

  const lanes: TrackLane[] = [];
  for (const lane of graph.lanes) {
    const lanePoints = points.filter((p) => p.laneId === lane.id);
    const laneStayIds = lane.stayNodeIds.filter((id) => keptStayIds.has(id));
    const laneSegments = segments.filter((s) => s.laneId === lane.id);
    if (lanePoints.length === 0 && laneStayIds.length === 0) continue;

    let lStart = Number.POSITIVE_INFINITY;
    let lEnd = Number.NEGATIVE_INFINITY;
    for (const sid of laneStayIds) {
      const st = stayById.get(sid);
      if (st) {
        if (st.startMs < lStart) lStart = st.startMs;
        if (st.endMs > lEnd) lEnd = st.endMs;
      }
    }
    for (const pt of lanePoints) {
      if (pt.effectiveTimeMs < lStart) lStart = pt.effectiveTimeMs;
      if (pt.effectiveTimeMs > lEnd) lEnd = pt.effectiveTimeMs;
    }

    lanes.push({
      ...lane,
      startMs: Number.isFinite(lStart) ? lStart : lane.startMs,
      endMs: Number.isFinite(lEnd) ? lEnd : lane.endMs,
      stayNodeIds: laneStayIds,
      segmentIds: laneSegments.map((s) => s.id),
      pointCount: lanePoints.length,
      isPrimaryCandidate: false,
    });
  }

  let primaryLaneId = '';
  if (lanes.length > 0) {
    let bestIdx = 0;
    for (let i = 1; i < lanes.length; i += 1) {
      if (
        lanes[i].pointCount > lanes[bestIdx].pointCount ||
        (lanes[i].pointCount === lanes[bestIdx].pointCount &&
          lanes[i].endMs - lanes[i].startMs > lanes[bestIdx].endMs - lanes[bestIdx].startMs)
      ) {
        bestIdx = i;
      }
    }
    lanes[bestIdx].isPrimaryCandidate = true;
    primaryLaneId = lanes[bestIdx].id;
  }

  const keptLaneIds = new Set(lanes.map((l) => l.id));
  const forkMergeEvents = graph.forkMergeEvents.filter(
    (ev) =>
      keptStayIds.has(ev.anchorStayId) &&
      keptLaneIds.has(ev.fromLaneId) &&
      keptLaneIds.has(ev.toLaneId),
  );

  const allTimes = [
    ...points.map((p) => p.effectiveTimeMs),
    ...missingPoints.map((p) => p.effectiveTimeMs),
  ];
  const tMinMs = allTimes.length > 0 ? Math.min(...allTimes) : 0;
  const tMaxMs = allTimes.length > 0 ? Math.max(...allTimes) : 0;

  let exifCount = 0;
  let interpolatedCount = 0;
  for (const p of points) {
    if (p.coordSource === 'exif') exifCount += 1;
    else interpolatedCount += 1;
  }

  return {
    points,
    missingPoints,
    stayNodes,
    segments,
    lanes,
    forkMergeEvents,
    primaryLaneId,
    tMinMs,
    tMaxMs,
    cameraModels: [...graph.cameraModels],
    stats: {
      totalInputCount: graph.stats.totalInputCount,
      exifCount,
      interpolatedCount,
      missingCount: missingPoints.length,
    },
  };
}
