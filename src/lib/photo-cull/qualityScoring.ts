/**
 * 智能初筛打分、连拍相对排名与对比参照选择纯函数层（无 RN/expo 运行时依赖，供 App 与 node --test 共用）。
 * 严格遵循 docs/photo-cull-design.md §16.3 / §16.5：所有检测结果仅用于辅助提示，绝不自动改星标或删除。
 */
import type { QualityAnalysisResult } from './qualityIndexPolicy';
import type { CullAsset, FaceDetectionResult } from './types';

export type SuspectReason =
  | 'blur'
  | 'blink'
  | 'exposure'
  | 'burst_inferior'
  | 'low_quality';

export type SuspectConfidence = 'high' | 'medium';

export type QualityEngineMode = 'system' | 'nima' | 'compare';

export type QualityMetricsInput = Pick<
  QualityAnalysisResult,
  | 'globalSharpness'
  | 'regionSharpness'
  | 'clipHigh'
  | 'clipLow'
  | 'meanLuma'
  | 'aesthetics'
  | 'nima'
>;

export interface QualityAssessment {
  assetId: string;
  reasons: SuspectReason[];
  confidence: SuspectConfidence | null;
  summaryText: string;
  systemScore?: number;
  nimaScore?: number;
  enginesAgree?: boolean;
  systemIsSuspect?: boolean;
  nimaIsSuspect?: boolean;
  effectiveSharpness?: number;
  isBurstBest?: boolean;
  burstBestSharpness?: number;
}

export interface BurstGroupRankEntry {
  assetId: string;
  burstGroupId: string;
  compositeScore: number;
  subjectSharpness: number | null;
  hasBlink: boolean;
  allBlink: boolean;
  exposurePenalty: number;
  rank: number;
  isBest: boolean;
}

export interface BurstGroupRanking {
  burstGroupId: string;
  bestAssetId: string;
  bestSharpness: number | null;
  bestHasBlink: boolean;
  bestCompositeScore: number;
  entriesById: Record<string, BurstGroupRankEntry>;
  rankedAssetIds: string[];
}

export interface ComparisonReferenceResult {
  mode: 'burst_best' | 'adjacent_non_burst';
  referenceAsset: CullAsset;
  prevCandidate: CullAsset | null;
  nextCandidate: CullAsset | null;
  candidateAssets: CullAsset[];
  reasonText: string;
  referenceIsAlsoSuspect?: boolean;
}

export interface ResolveComparisonReferenceOptions {
  rejectedAssetIds?: ReadonlySet<string>;
  falsePositiveIds?: ReadonlySet<string>;
  assessmentsById?: Readonly<Record<string, QualityAssessment | undefined>>;
}

export interface CompareAgreementSummary {
  comparableCount: number;
  agreedCount: number;
  disagreedCount: number;
  systemOnlyCount: number;
  nimaOnlyCount: number;
  agreementRate: number | null;
}

// ── 阈值常量（统一命名导出，便于单测与后续调参） ────────────────────────────
export const QUALITY_BLUR_SEVERE_GLOBAL = 35;
export const QUALITY_BLUR_SEVERE_SUBJECT = 45;
export const QUALITY_BLUR_MILD_GLOBAL = 80;
export const QUALITY_BLUR_MILD_SUBJECT = 100;

export const QUALITY_SHARPNESS_SCORE_SCALE = 200;

export const QUALITY_EXPOSURE_CLIP_HIGH_SEVERE = 0.6;
export const QUALITY_EXPOSURE_CLIP_LOW_SEVERE = 0.6;
export const QUALITY_EXPOSURE_CLIP_HIGH_MILD = 0.25;
export const QUALITY_EXPOSURE_CLIP_LOW_MILD = 0.35;
export const QUALITY_EXPOSURE_MEAN_HIGH_MILD = 0.88;
export const QUALITY_EXPOSURE_MEAN_LOW_MILD = 0.12;

export const QUALITY_BURST_SHARPNESS_RATIO = 0.55;
export const QUALITY_BURST_WEIGHT_SHARPNESS = 0.65;
export const QUALITY_BURST_WEIGHT_EYES_OPEN = 0.25;
export const QUALITY_BURST_WEIGHT_EXPOSURE_PENALTY = 0.25;

export const QUALITY_AESTHETICS_LOW_THRESHOLD = -0.35;
export const QUALITY_AESTHETICS_UTILITY_FLAGS_LOW_QUALITY = true;

export const QUALITY_NIMA_TECHNICAL_SEVERE = 3.2;
export const QUALITY_NIMA_TECHNICAL_MILD = 4.5;
export const QUALITY_NIMA_AESTHETIC_LOW = 4.0;

export const QUALITY_NON_BURST_ADJACENT_WINDOW_MS = 10 * 60 * 1000;

const SUSPECT_REASON_LABELS: Record<SuspectReason, string> = {
  blur: '失焦',
  blink: '闭眼',
  exposure: '曝光',
  burst_inferior: '连拍次选',
  low_quality: '低质量',
};

export function getSuspectReasonLabel(reason: SuspectReason): string {
  return SUSPECT_REASON_LABELS[reason];
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function meanFinite(values: readonly number[] | undefined): number | null {
  if (!values || values.length === 0) return null;
  let sum = 0;
  let count = 0;
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
      sum += v;
      count += 1;
    }
  }
  return count > 0 ? sum / count : null;
}

function getFullPrecisionFaceStats(
  faceResult: FaceDetectionResult | null | undefined,
): {
  hasFullResult: boolean;
  faceCount: number;
  blinkCount: number;
  hasBlink: boolean;
  allBlink: boolean;
} {
  if (
    !faceResult ||
    faceResult.precision === 'coarse' ||
    faceResult.failed === true
  ) {
    return {
      hasFullResult: false,
      faceCount: 0,
      blinkCount: 0,
      hasBlink: false,
      allBlink: false,
    };
  }
  const faceCount = faceResult.faces.length;
  let blinkCount = 0;
  for (const face of faceResult.faces) {
    if (face.blinkSuspected) blinkCount += 1;
  }
  return {
    hasFullResult: true,
    faceCount,
    blinkCount,
    hasBlink: blinkCount > 0,
    allBlink: faceCount > 0 && blinkCount === faceCount,
  };
}

function getSubjectSharpness(entry: QualityMetricsInput | null | undefined): number | null {
  if (!entry) return null;
  const regionMean = meanFinite(entry.regionSharpness);
  if (regionMean !== null) return regionMean;
  return Number.isFinite(entry.globalSharpness) ? Math.max(0, entry.globalSharpness) : null;
}

function computeEyeBonus(faceStats: ReturnType<typeof getFullPrecisionFaceStats>): number {
  if (!faceStats.hasFullResult || faceStats.faceCount === 0) {
    return QUALITY_BURST_WEIGHT_EYES_OPEN * 0.5;
  }
  if (!faceStats.hasBlink) {
    return QUALITY_BURST_WEIGHT_EYES_OPEN;
  }
  if (!faceStats.allBlink) {
    return QUALITY_BURST_WEIGHT_EYES_OPEN * 0.35;
  }
  return 0;
}

function computeExposurePenalty(entry: QualityMetricsInput | null | undefined): number {
  if (!entry) return 0;
  const maxClip = Math.max(clamp01(entry.clipHigh), clamp01(entry.clipLow));
  return maxClip * QUALITY_BURST_WEIGHT_EXPOSURE_PENALTY;
}

function computeNormalizedSystemScore(
  entry: QualityMetricsInput | null | undefined,
  faceStats: ReturnType<typeof getFullPrecisionFaceStats>,
): number | undefined {
  if (!entry) return undefined;
  const subjectSharpness = getSubjectSharpness(entry);
  const sharpnessNorm = subjectSharpness !== null
    ? clamp01(subjectSharpness / QUALITY_SHARPNESS_SCORE_SCALE)
    : 0.5;
  const exposureHealth = 1 - Math.max(clamp01(entry.clipHigh), clamp01(entry.clipLow));
  const eyeFactor =
    !faceStats.hasFullResult || faceStats.faceCount === 0
      ? 1
      : faceStats.allBlink
        ? 0.2
        : faceStats.hasBlink
          ? 0.65
          : 1;

  let base = sharpnessNorm * 0.55 + exposureHealth * 0.25 + eyeFactor * 0.2;
  if (entry.aesthetics) {
    const aesNorm = clamp01((entry.aesthetics.overall + 1) / 2);
    base = base * 0.8 + aesNorm * 0.2;
    if (entry.aesthetics.isUtility) {
      base = Math.min(base, 0.35);
    }
  }
  return round2(clamp01(base));
}

function upgradeConfidence(
  current: SuspectConfidence | null,
  next: SuspectConfidence,
): SuspectConfidence {
  if (current === 'high' || next === 'high') return 'high';
  return 'medium';
}

function addReason(list: SuspectReason[], reason: SuspectReason): void {
  if (!list.includes(reason)) {
    list.push(reason);
  }
}

export function computeBurstGroupRankings(
  assets: readonly CullAsset[],
  qualityIndex: Readonly<Record<string, QualityMetricsInput | undefined>>,
  faceIndex: Readonly<Record<string, FaceDetectionResult | undefined>> = {},
): Record<string, BurstGroupRanking> {
  const groups = new Map<string, CullAsset[]>();
  for (const asset of assets) {
    const groupId = asset.burstGroupId;
    if (!groupId) continue;
    let bucket = groups.get(groupId);
    if (!bucket) {
      bucket = [];
      groups.set(groupId, bucket);
    }
    bucket.push(asset);
  }

  const rankings: Record<string, BurstGroupRanking> = {};

  for (const [burstGroupId, members] of groups.entries()) {
    if (members.length < 2) continue;

    let maxSharpness = 0;
    const rawMetrics = members.map((asset) => {
      const entry = qualityIndex[asset.id];
      const faceStats = getFullPrecisionFaceStats(faceIndex[asset.id]);
      const subjectSharpness = getSubjectSharpness(entry);
      if (subjectSharpness !== null && subjectSharpness > maxSharpness) {
        maxSharpness = subjectSharpness;
      }
      return { asset, entry, faceStats, subjectSharpness };
    });

    const scored: BurstGroupRankEntry[] = rawMetrics.map((m) => {
      const normSharp =
        m.subjectSharpness !== null && maxSharpness > 0
          ? m.subjectSharpness / maxSharpness
          : 0;
      const eyeBonus = computeEyeBonus(m.faceStats);
      const exposurePenalty = computeExposurePenalty(m.entry);
      const compositeScore = round2(
        normSharp * QUALITY_BURST_WEIGHT_SHARPNESS + eyeBonus - exposurePenalty,
      );
      return {
        assetId: m.asset.id,
        burstGroupId,
        compositeScore,
        subjectSharpness: m.subjectSharpness,
        hasBlink: m.faceStats.hasBlink,
        allBlink: m.faceStats.allBlink,
        exposurePenalty: round2(exposurePenalty),
        rank: 1,
        isBest: false,
      };
    });

    const createdAtById = new Map(members.map((m) => [m.id, m.createdAt]));
    scored.sort((a, b) => {
      if (b.compositeScore !== a.compositeScore) return b.compositeScore - a.compositeScore;
      const aSharp = a.subjectSharpness ?? -1;
      const bSharp = b.subjectSharpness ?? -1;
      if (bSharp !== aSharp) return bSharp - aSharp;
      const aTs = createdAtById.get(a.assetId) ?? 0;
      const bTs = createdAtById.get(b.assetId) ?? 0;
      if (aTs !== bTs) return aTs - bTs;
      return a.assetId.localeCompare(b.assetId);
    });

    const entriesById: Record<string, BurstGroupRankEntry> = {};
    const rankedAssetIds: string[] = [];
    scored.forEach((entry, idx) => {
      entry.rank = idx + 1;
      entry.isBest = idx === 0;
      entriesById[entry.assetId] = entry;
      rankedAssetIds.push(entry.assetId);
    });

    const best = scored[0];
    rankings[burstGroupId] = {
      burstGroupId,
      bestAssetId: best.assetId,
      bestSharpness: best.subjectSharpness,
      bestHasBlink: best.hasBlink,
      bestCompositeScore: best.compositeScore,
      entriesById,
      rankedAssetIds,
    };
  }

  return rankings;
}

function buildSummaryText(params: {
  reasons: readonly SuspectReason[];
  qualityEntry: QualityMetricsInput | null | undefined;
  faceStats: ReturnType<typeof getFullPrecisionFaceStats>;
  burstRankInfo: BurstGroupRanking | null | undefined;
  burstEntry: BurstGroupRankEntry | null | undefined;
  systemScore: number | undefined;
  nimaScore: number | undefined;
  engineMode: QualityEngineMode;
}): string {
  const {
    reasons,
    qualityEntry,
    faceStats,
    burstRankInfo,
    burstEntry,
    systemScore,
    nimaScore,
    engineMode,
  } = params;

  if (reasons.length === 0) {
    if (engineMode === 'compare' && systemScore !== undefined && nimaScore !== undefined) {
      return `正常 · 系统 ${systemScore.toFixed(2)} · NIMA ${nimaScore.toFixed(1)}`;
    }
    return '正常';
  }

  const parts: string[] = [];
  if (reasons.includes('blur')) {
    const subj = getSubjectSharpness(qualityEntry);
    if (
      burstEntry &&
      burstRankInfo &&
      !burstEntry.isBest &&
      subj !== null &&
      burstRankInfo.bestSharpness !== null
    ) {
      const subjNorm = clamp01(subj / QUALITY_SHARPNESS_SCORE_SCALE);
      const bestNorm = clamp01(burstRankInfo.bestSharpness / QUALITY_SHARPNESS_SCORE_SCALE);
      parts.push(`失焦 · 主体 ${subjNorm.toFixed(2)}（组内最佳 ${bestNorm.toFixed(2)}）`);
    } else if (systemScore !== undefined && engineMode === 'compare' && nimaScore !== undefined) {
      parts.push(`失焦 · 系统 ${systemScore.toFixed(2)} · NIMA ${nimaScore.toFixed(1)}`);
    } else if (subj !== null) {
      parts.push(`失焦 · 主体 ${clamp01(subj / QUALITY_SHARPNESS_SCORE_SCALE).toFixed(2)}`);
    } else {
      parts.push('失焦');
    }
  }
  if (reasons.includes('blink')) {
    if (faceStats.allBlink) {
      parts.push(`闭眼 · 全部 ${faceStats.faceCount} 张`);
    } else {
      parts.push(`闭眼 · ${faceStats.blinkCount}/${faceStats.faceCount} 张`);
    }
  }
  if (reasons.includes('exposure') && qualityEntry) {
    if (qualityEntry.clipHigh >= qualityEntry.clipLow) {
      parts.push(`过曝 · 高光溢出 ${Math.round(clamp01(qualityEntry.clipHigh) * 100)}%`);
    } else {
      parts.push(`欠曝 · 暗部溢出 ${Math.round(clamp01(qualityEntry.clipLow) * 100)}%`);
    }
  }
  if (reasons.includes('burst_inferior')) {
    parts.push('连拍次选');
  }
  if (reasons.includes('low_quality')) {
    if (qualityEntry?.aesthetics?.isUtility) {
      parts.push('低质量 · 截图/票据');
    } else if (engineMode === 'nima' && qualityEntry?.nima) {
      parts.push(`低质量 · 美学 ${qualityEntry.nima.aesthetic.toFixed(1)}`);
    } else {
      parts.push('低质量');
    }
  }

  return parts.join(' · ');
}

export function evaluateAssetQuality(
  asset: CullAsset,
  qualityEntry: QualityMetricsInput | null | undefined,
  faceResult: FaceDetectionResult | null | undefined,
  burstRankInfo: BurstGroupRanking | null | undefined = null,
  engineMode: QualityEngineMode = 'system',
): QualityAssessment {
  const faceStats = getFullPrecisionFaceStats(faceResult);
  const burstEntry = burstRankInfo?.entriesById[asset.id] ?? null;
  const hasFaces = faceStats.hasFullResult && faceStats.faceCount > 0;
  const regionSharpness = meanFinite(qualityEntry?.regionSharpness);
  const effectiveSharpness = getSubjectSharpness(qualityEntry) ?? undefined;

  const systemReasons: SuspectReason[] = [];
  let systemConfidence: SuspectConfidence | null = null;
  const nimaReasons: SuspectReason[] = [];
  let nimaConfidence: SuspectConfidence | null = null;

  const sharedReasons: SuspectReason[] = [];
  let sharedConfidence: SuspectConfidence | null = null;

  // ── 共享信号：闭眼、曝光、连拍相对劣势 ─────────────────────────────────────
  if (faceStats.allBlink) {
    addReason(sharedReasons, 'blink');
    sharedConfidence = upgradeConfidence(sharedConfidence, 'high');
  } else if (faceStats.hasBlink) {
    addReason(sharedReasons, 'blink');
    sharedConfidence = upgradeConfidence(sharedConfidence, 'medium');
  }

  if (qualityEntry) {
    const severeExposure =
      qualityEntry.clipHigh > QUALITY_EXPOSURE_CLIP_HIGH_SEVERE ||
      qualityEntry.clipLow > QUALITY_EXPOSURE_CLIP_LOW_SEVERE;
    const mildExposure =
      !severeExposure &&
      (qualityEntry.clipHigh > QUALITY_EXPOSURE_CLIP_HIGH_MILD ||
        qualityEntry.clipLow > QUALITY_EXPOSURE_CLIP_LOW_MILD ||
        qualityEntry.meanLuma > QUALITY_EXPOSURE_MEAN_HIGH_MILD ||
        qualityEntry.meanLuma < QUALITY_EXPOSURE_MEAN_LOW_MILD);

    if (severeExposure) {
      addReason(sharedReasons, 'exposure');
      sharedConfidence = upgradeConfidence(sharedConfidence, 'high');
    } else if (mildExposure) {
      addReason(sharedReasons, 'exposure');
      sharedConfidence = upgradeConfidence(sharedConfidence, 'medium');
    }
  }

  if (
    burstRankInfo &&
    burstEntry &&
    !burstEntry.isBest &&
    burstRankInfo.rankedAssetIds.length >= 2
  ) {
    const sharpnessDrop =
      burstEntry.subjectSharpness !== null &&
      burstRankInfo.bestSharpness !== null &&
      burstRankInfo.bestSharpness > 0 &&
      burstEntry.subjectSharpness < burstRankInfo.bestSharpness * QUALITY_BURST_SHARPNESS_RATIO;
    const blinkInferior = !burstRankInfo.bestHasBlink && burstEntry.hasBlink;
    if (sharpnessDrop || blinkInferior) {
      addReason(sharedReasons, 'burst_inferior');
      sharedConfidence = upgradeConfidence(sharedConfidence, 'medium');
    }
  }

  // ── System 引擎信号：Laplacian 清晰度（主体优先防虚化误报） + iOS 美学分 ──
  if (qualityEntry) {
    const gSharp = qualityEntry.globalSharpness;
    if (hasFaces && regionSharpness !== null) {
      // 有脸且有主体区域清晰度时，严格以主体为准，避免背景虚化误报为失焦
      const severeBlur =
        gSharp < QUALITY_BLUR_SEVERE_GLOBAL &&
        regionSharpness < QUALITY_BLUR_SEVERE_SUBJECT;
      const mildBlur =
        !severeBlur && regionSharpness < QUALITY_BLUR_MILD_SUBJECT;
      if (severeBlur) {
        addReason(systemReasons, 'blur');
        systemConfidence = upgradeConfidence(systemConfidence, 'high');
      } else if (mildBlur) {
        addReason(systemReasons, 'blur');
        systemConfidence = upgradeConfidence(systemConfidence, 'medium');
      }
    } else if (regionSharpness !== null) {
      const severeBlur =
        gSharp < QUALITY_BLUR_SEVERE_GLOBAL &&
        regionSharpness < QUALITY_BLUR_SEVERE_SUBJECT;
      const mildBlur =
        !severeBlur &&
        (gSharp < QUALITY_BLUR_MILD_GLOBAL ||
          regionSharpness < QUALITY_BLUR_MILD_SUBJECT);
      if (severeBlur) {
        addReason(systemReasons, 'blur');
        systemConfidence = upgradeConfidence(systemConfidence, 'high');
      } else if (mildBlur) {
        addReason(systemReasons, 'blur');
        systemConfidence = upgradeConfidence(systemConfidence, 'medium');
      }
    } else {
      const severeBlur = gSharp < QUALITY_BLUR_SEVERE_GLOBAL;
      const mildBlur = !severeBlur && gSharp < QUALITY_BLUR_MILD_GLOBAL;
      if (severeBlur) {
        addReason(systemReasons, 'blur');
        systemConfidence = upgradeConfidence(systemConfidence, 'high');
      } else if (mildBlur) {
        addReason(systemReasons, 'blur');
        systemConfidence = upgradeConfidence(systemConfidence, 'medium');
      }
    }

    if (qualityEntry.aesthetics) {
      const isUtilityLow =
        QUALITY_AESTHETICS_UTILITY_FLAGS_LOW_QUALITY &&
        qualityEntry.aesthetics.isUtility;
      const isOverallLow =
        qualityEntry.aesthetics.overall < QUALITY_AESTHETICS_LOW_THRESHOLD;
      if (isUtilityLow || isOverallLow) {
        addReason(systemReasons, 'low_quality');
        systemConfidence = upgradeConfidence(systemConfidence, 'medium');
      }
    }
  }

  // ── NIMA 引擎信号 ────────────────────────────────────────────────────────
  const nima = qualityEntry?.nima;
  if (nima) {
    const nimaRegionTech = meanFinite(nima.regionTechnical);
    const effectiveTech = nimaRegionTech ?? nima.technical;
    if (effectiveTech < QUALITY_NIMA_TECHNICAL_SEVERE) {
      addReason(nimaReasons, 'blur');
      nimaConfidence = upgradeConfidence(nimaConfidence, 'high');
    } else if (effectiveTech < QUALITY_NIMA_TECHNICAL_MILD) {
      addReason(nimaReasons, 'blur');
      nimaConfidence = upgradeConfidence(nimaConfidence, 'medium');
    }
    if (nima.aesthetic < QUALITY_NIMA_AESTHETIC_LOW) {
      addReason(nimaReasons, 'low_quality');
      nimaConfidence = upgradeConfidence(nimaConfidence, 'medium');
    }
  }

  const systemCombinedReasons: SuspectReason[] = [...sharedReasons];
  for (const r of systemReasons) addReason(systemCombinedReasons, r);
  const nimaCombinedReasons: SuspectReason[] = [...sharedReasons];
  for (const r of nimaReasons) addReason(nimaCombinedReasons, r);

  const systemIsSuspect = systemCombinedReasons.length > 0;
  const nimaIsSuspect = nima ? nimaCombinedReasons.length > 0 : undefined;

  let reasons: SuspectReason[] = [];
  let confidence: SuspectConfidence | null = null;
  let enginesAgree: boolean | undefined;

  if (engineMode === 'system') {
    reasons = systemCombinedReasons;
    confidence = sharedConfidence;
    if (systemConfidence) {
      confidence = upgradeConfidence(confidence, systemConfidence);
    }
  } else if (engineMode === 'nima') {
    reasons = nimaCombinedReasons;
    confidence = sharedConfidence;
    if (nimaConfidence) {
      confidence = upgradeConfidence(confidence, nimaConfidence);
    }
  } else {
    reasons = [...sharedReasons];
    for (const r of systemReasons) addReason(reasons, r);
    for (const r of nimaReasons) addReason(reasons, r);
    confidence = sharedConfidence;
    if (systemConfidence) confidence = upgradeConfidence(confidence, systemConfidence);
    if (nimaConfidence) confidence = upgradeConfidence(confidence, nimaConfidence);
    if (nimaIsSuspect !== undefined) {
      enginesAgree = systemIsSuspect === nimaIsSuspect;
    }
  }

  const systemScore = computeNormalizedSystemScore(qualityEntry, faceStats);
  const nimaScore = nima ? round2(nima.technical) : undefined;

  const summaryText = buildSummaryText({
    reasons,
    qualityEntry,
    faceStats,
    burstRankInfo,
    burstEntry,
    systemScore,
    nimaScore,
    engineMode,
  });

  return {
    assetId: asset.id,
    reasons,
    confidence,
    summaryText,
    ...(systemScore !== undefined ? { systemScore } : {}),
    ...(nimaScore !== undefined ? { nimaScore } : {}),
    ...(enginesAgree !== undefined ? { enginesAgree } : {}),
    ...(engineMode === 'compare'
      ? {
          systemIsSuspect,
          ...(nimaIsSuspect !== undefined ? { nimaIsSuspect } : {}),
        }
      : {}),
    ...(effectiveSharpness !== undefined ? { effectiveSharpness: round2(effectiveSharpness) } : {}),
    ...(burstEntry ? { isBurstBest: burstEntry.isBest } : {}),
    ...(burstRankInfo && burstRankInfo.bestSharpness !== null
      ? { burstBestSharpness: round2(burstRankInfo.bestSharpness) }
      : {}),
  };
}

function scoreSingleAssetForComparison(
  asset: CullAsset,
  qualityIndex: Readonly<Record<string, QualityMetricsInput | undefined>>,
  faceIndex: Readonly<Record<string, FaceDetectionResult | undefined>>,
): number {
  const entry = qualityIndex[asset.id];
  const faceStats = getFullPrecisionFaceStats(faceIndex[asset.id]);
  const sysScore = computeNormalizedSystemScore(entry, faceStats);
  if (sysScore !== undefined) return sysScore;
  if (faceStats.hasFullResult && faceStats.faceCount > 0) {
    return faceStats.allBlink ? 0.1 : faceStats.hasBlink ? 0.35 : 0.6;
  }
  return 0.5;
}

function isCandidateActiveSuspect(
  item: CullAsset,
  qualityIndex: Readonly<Record<string, QualityMetricsInput | undefined>>,
  faceIndex: Readonly<Record<string, FaceDetectionResult | undefined>>,
  options?: ResolveComparisonReferenceOptions,
): boolean {
  if (options?.falsePositiveIds?.has(item.id)) {
    return false;
  }
  const existing = options?.assessmentsById?.[item.id];
  if (existing !== undefined) {
    return existing.reasons.length > 0 && existing.confidence !== null;
  }
  const qEntry = qualityIndex[item.id];
  if (qEntry) {
    const evaluated = evaluateAssetQuality(
      item,
      qEntry,
      faceIndex[item.id] ?? null,
      null,
      'system',
    );
    return evaluated.reasons.length > 0 && evaluated.confidence !== null;
  }
  return false;
}

export function resolveComparisonReference(
  asset: CullAsset,
  assets: readonly CullAsset[],
  qualityIndex: Readonly<Record<string, QualityMetricsInput | undefined>>,
  faceIndex: Readonly<Record<string, FaceDetectionResult | undefined>> = {},
  options?: ResolveComparisonReferenceOptions,
): ComparisonReferenceResult | null {
  const rejectedAssetIds = options?.rejectedAssetIds;

  if (asset.burstGroupId) {
    const groupMembers = assets.filter((item) => item.burstGroupId === asset.burstGroupId);
    const peers = groupMembers.filter(
      (item) => item.id !== asset.id && !rejectedAssetIds?.has(item.id),
    );
    if (peers.length === 0) return null;

    const rankings = computeBurstGroupRankings(groupMembers, qualityIndex, faceIndex);
    const ranking = rankings[asset.burstGroupId];
    const peerById = new Map(peers.map((p) => [p.id, p]));

    let orderedPeers: CullAsset[];
    if (ranking) {
      orderedPeers = ranking.rankedAssetIds
        .filter((id) => id !== asset.id)
        .map((id) => peerById.get(id))
        .filter((item): item is CullAsset => item !== undefined);
    } else {
      orderedPeers = [...peers].sort((a, b) => a.createdAt - b.createdAt);
    }

    const referenceAsset = orderedPeers[0];
    if (!referenceAsset) return null;

    let referenceIsAlsoSuspect = false;
    if (!options?.falsePositiveIds?.has(referenceAsset.id)) {
      const existing = options?.assessmentsById?.[referenceAsset.id];
      if (existing !== undefined) {
        referenceIsAlsoSuspect = existing.reasons.length > 0 && existing.confidence !== null;
      } else if (qualityIndex[referenceAsset.id]) {
        const evaluated = evaluateAssetQuality(
          referenceAsset,
          qualityIndex[referenceAsset.id],
          faceIndex[referenceAsset.id] ?? null,
          ranking ?? null,
          'system',
        );
        referenceIsAlsoSuspect = evaluated.reasons.length > 0 && evaluated.confidence !== null;
      }
    }

    return {
      mode: 'burst_best',
      referenceAsset,
      prevCandidate: orderedPeers[1] ?? null,
      nextCandidate: orderedPeers.length > 2 ? orderedPeers[orderedPeers.length - 1] : null,
      candidateAssets: orderedPeers,
      reasonText: '连拍组内最佳参照',
      referenceIsAlsoSuspect,
    };
  }

  const assetSubjectSharpness = getSubjectSharpness(qualityIndex[asset.id]);
  const candidates: Array<{
    item: CullAsset;
    delta: number;
    absDelta: number;
    isActiveSuspect: boolean;
    rankScore: number;
  }> = [];

  for (const item of assets) {
    if (item.id === asset.id) continue;
    if (item.burstGroupId) continue;
    if (item.mediaType !== 'photo') continue;
    if (rejectedAssetIds?.has(item.id)) continue;

    const delta = item.createdAt - asset.createdAt;
    const absDelta = Math.abs(delta);
    if (absDelta > QUALITY_NON_BURST_ADJACENT_WINDOW_MS) continue;

    const isActiveSuspect = isCandidateActiveSuspect(item, qualityIndex, faceIndex, options);
    const itemSubjectSharpness = getSubjectSharpness(qualityIndex[item.id]);

    // 防“拿更糊废片当参照”硬规则：本身也是未排除疑点且清晰度 <= 1.1x 当前图时剔除
    if (
      isActiveSuspect &&
      assetSubjectSharpness !== null &&
      itemSubjectSharpness !== null &&
      itemSubjectSharpness <= assetSubjectSharpness * 1.1
    ) {
      continue;
    }

    const qualityScore = scoreSingleAssetForComparison(item, qualityIndex, faceIndex);
    const proximityBonus = 1 - absDelta / QUALITY_NON_BURST_ADJACENT_WINDOW_MS;
    const rankScore = qualityScore * 0.85 + proximityBonus * 0.15;

    candidates.push({
      item,
      delta,
      absDelta,
      isActiveSuspect,
      rankScore,
    });
  }

  if (candidates.length === 0) return null;

  // 排序优先级：1) 正常清晰/已排除疑点邻居 > 2) 虽有轻度疑点但 >1.1x 当前清晰度的邻居
  candidates.sort((a, b) => {
    if (a.isActiveSuspect !== b.isActiveSuspect) {
      return a.isActiveSuspect ? 1 : -1;
    }
    if (b.rankScore !== a.rankScore) {
      return b.rankScore - a.rankScore;
    }
    if (a.absDelta !== b.absDelta) {
      return a.absDelta - b.absDelta;
    }
    return a.item.id.localeCompare(b.item.id);
  });

  const best = candidates[0];
  const referenceAsset = best.item;
  const referenceIsAlsoSuspect = best.isActiveSuspect;

  let prevCandidate: CullAsset | null = null;
  let prevGap = Number.POSITIVE_INFINITY;
  let nextCandidate: CullAsset | null = null;
  let nextGap = Number.POSITIVE_INFINITY;

  for (const c of candidates) {
    if (c.delta < 0) {
      if (c.absDelta < prevGap) {
        prevGap = c.absDelta;
        prevCandidate = c.item;
      }
    } else if (c.delta > 0) {
      if (c.absDelta < nextGap) {
        nextGap = c.absDelta;
        nextCandidate = c.item;
      }
    } else {
      if (c.item.id < asset.id && !prevCandidate) {
        prevGap = 0;
        prevCandidate = c.item;
      } else if (!nextCandidate) {
        nextGap = 0;
        nextCandidate = c.item;
      }
    }
  }

  return {
    mode: 'adjacent_non_burst',
    referenceAsset,
    prevCandidate,
    nextCandidate,
    candidateAssets: candidates.map((c) => c.item),
    reasonText: referenceIsAlsoSuspect
      ? '前后 10 分钟相邻参照（略偏糊）'
      : '前后 10 分钟相邻非连拍照片',
    referenceIsAlsoSuspect,
  };
}

export function computeCompareAgreementRate(
  assessments: readonly QualityAssessment[],
): CompareAgreementSummary {
  let comparableCount = 0;
  let agreedCount = 0;
  let disagreedCount = 0;
  let systemOnlyCount = 0;
  let nimaOnlyCount = 0;

  for (const assessment of assessments) {
    if (typeof assessment.enginesAgree !== 'boolean') continue;
    comparableCount += 1;
    if (assessment.enginesAgree) {
      agreedCount += 1;
    } else {
      disagreedCount += 1;
      if (assessment.systemIsSuspect === true && assessment.nimaIsSuspect === false) {
        systemOnlyCount += 1;
      } else if (assessment.systemIsSuspect === false && assessment.nimaIsSuspect === true) {
        nimaOnlyCount += 1;
      }
    }
  }

  return {
    comparableCount,
    agreedCount,
    disagreedCount,
    systemOnlyCount,
    nimaOnlyCount,
    agreementRate: comparableCount > 0 ? round2(agreedCount / comparableCount) : null,
  };
}
