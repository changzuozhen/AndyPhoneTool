/**
 * 智能初筛 · 对比复核台（Q5）：
 * - 自适应双形态（`useWindowDimensions`）：
 *   - iPad（宽 >= 700pt）：左右分屏，左疑点、右参照，双图缩放和平移联动（共享 `scaleSV` / `txSV` / `tySV`）；
 *     默认自动放大到人脸或对焦点区域（复用 `computeFaceFocusTransform`）。
 *   - 手机（宽 < 700pt）：单张全屏显示疑点；按住画面看参照、松开回来；轻点角标 `A/B` 固定切换。
 * - 下方胶片条展示同组连拍或前后 10 分钟相邻照片，提供五态视觉区分、当前左图粗金框高亮与图例指引；
 *   点疑点队列照片切左侧疑点，点普通照片切右侧参照；找不到参照时显示单张 + 「无可对比照片」。
 * - 操作栏：明确单张 vs 连拍整组作用域、参照候选计数 X/Y、2 秒轻量页内 Toast 回显与零嵌套 Modal 帮助浮层。
 * - 全部决策派发可撤销 `RETAG_ASSET`，完成决策后自动跳至下一个疑点。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  Gesture,
  GestureDetector,
  GestureHandlerRootView,
} from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { RetagTarget } from '@/components/photo-cull/CullAuditStageModal';
import {
  QualityHelpButton,
  QualityHelpOverlay,
} from '@/components/photo-cull/QualityHelpOverlay';
import { AppTheme } from '@/constants/theme';
import { resolveCurrentAssetMark } from '@/lib/photo-cull/cullEngine';
import { computeFaceFocusTransform } from '@/lib/photo-cull/faceZoomMath';
import {
  computeBurstGroupRankings,
  getSuspectReasonLabel,
  QUALITY_NON_BURST_ADJACENT_WINDOW_MS,
  resolveComparisonReference,
  type QualityAssessment,
  type QualityEngineMode,
  type QualityMetricsInput,
} from '@/lib/photo-cull/qualityScoring';
import type {
  CullAsset,
  CullDecision,
  FaceDetectionResult,
  PendingMutation,
} from '@/lib/photo-cull/types';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';

export interface CompareReviewStageProps {
  visible: boolean;
  isNasMode: boolean;
  engineMode: QualityEngineMode;
  suspectAssetId: string | null;
  orderedSuspectIds: readonly string[];
  allAssets: readonly CullAsset[];
  qualityIndex: Readonly<Record<string, QualityMetricsInput | undefined>>;
  faceIndex: Readonly<Record<string, FaceDetectionResult | undefined>>;
  assessmentsById: Readonly<Record<string, QualityAssessment>>;
  falsePositiveIds: ReadonlySet<string>;
  pendingMutations: Readonly<Record<string, PendingMutation>>;
  reviewedIds: Readonly<Record<string, CullDecision>>;
  undoCount: number;
  mapAssetUri: (asset: CullAsset) => CullAsset;
  onRetagAsset: (asset: CullAsset, target: RetagTarget) => void;
  onBatchRejectBurstOthers: (keepAssetId: string, rejectAssetIds: string[]) => void;
  onToggleFalsePositive: (assetId: string, flagged: boolean) => void;
  onUndo?: () => void;
  onSelectSuspect: (assetId: string) => void;
  onBackToTriage?: () => void;
  onClose: () => void;
}

const SPLIT_SCREEN_MIN_WIDTH = 700;
const MIN_ZOOM_SCALE = 1;
const MAX_ZOOM_SCALE = 5;
const DOUBLE_TAP_ZOOM_SCALE = 2.6;
const TOAST_DURATION_MS = 2000;

type CompareToastTone = 'danger' | 'keep' | 'warn' | 'neutral';

interface CompareToastState {
  text: string;
  tone: CompareToastTone;
}

function formatAssetShortName(filename: string): string {
  const trimmed = filename.trim();
  if (!trimmed) return '当前照片';
  if (trimmed.length <= 20) return trimmed;
  return `${trimmed.slice(0, 9)}…${trimmed.slice(-8)}`;
}

function pickHighResUri(asset: CullAsset): string {
  return asset.previewUri || asset.uri || asset.thumbUri || '';
}

function pickThumbUri(asset: CullAsset): string {
  return asset.thumbUri || asset.previewUri || asset.uri || '';
}

function formatTimeDeltaShort(fromTs: number, toTs: number): string {
  const diffSec = Math.round(Math.abs(toTs - fromTs) / 1000);
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return secs > 0 ? `${mins}m${secs}s` : `${mins}m`;
}

function formatSuspectCornerBadge(
  assessment: QualityAssessment | undefined,
  engineMode: QualityEngineMode,
): { mainText: string; engineText: string | null } {
  if (!assessment || assessment.reasons.length === 0) {
    return {
      mainText: '当前照片',
      engineText:
        engineMode === 'compare' &&
        assessment?.systemScore !== undefined &&
        assessment?.nimaScore !== undefined
          ? `系统 ${assessment.systemScore.toFixed(2)} · NIMA ${assessment.nimaScore.toFixed(1)}`
          : null,
    };
  }

  const reasonLabels = assessment.reasons.map(getSuspectReasonLabel).join(' / ');
  let mainText = reasonLabels;
  if (assessment.reasons.includes('blur') && assessment.effectiveSharpness !== undefined) {
    if (assessment.burstBestSharpness !== undefined && !assessment.isBurstBest) {
      mainText = `${reasonLabels} · 主体 ${assessment.effectiveSharpness.toFixed(1)}（组内最佳 ${assessment.burstBestSharpness.toFixed(1)}）`;
    } else {
      mainText = `${reasonLabels} · 主体 ${assessment.effectiveSharpness.toFixed(1)}`;
    }
  } else if (assessment.summaryText) {
    mainText = assessment.summaryText;
  }

  const engineText =
    engineMode === 'compare' &&
    assessment.systemScore !== undefined &&
    assessment.nimaScore !== undefined
      ? `系统 ${assessment.systemScore.toFixed(2)} · NIMA ${assessment.nimaScore.toFixed(1)}`
      : null;

  return { mainText, engineText };
}

function computeInitialFocus(params: {
  asset: CullAsset;
  faceResult: FaceDetectionResult | undefined;
  viewportW: number;
  viewportH: number;
}): { scale: number; tx: number; ty: number } {
  const { asset, faceResult, viewportW, viewportH } = params;
  if (viewportW <= 0 || viewportH <= 0) {
    return { scale: 1, tx: 0, ty: 0 };
  }
  const imageW = asset.width > 0 ? asset.width : 1200;
  const imageH = asset.height > 0 ? asset.height : 1600;
  const firstFace = faceResult?.faces?.[0];

  if (firstFace) {
    const transform = computeFaceFocusTransform({
      face: firstFace,
      viewportW,
      viewportH,
      imageW,
      imageH,
      fitMode: 'contain',
    });
    return { scale: transform.scale, tx: transform.panX, ty: transform.panY };
  }

  if (asset.focusPoint) {
    const syntheticBox = {
      x: Math.max(0, asset.focusPoint.x - 0.14),
      y: Math.max(0, asset.focusPoint.y - 0.14),
      width: 0.28,
      height: 0.28,
    };
    const transform = computeFaceFocusTransform({
      face: {
        box: syntheticBox,
        center: { x: asset.focusPoint.x, y: asset.focusPoint.y },
        eyeCenter: { x: asset.focusPoint.x, y: asset.focusPoint.y },
      },
      viewportW,
      viewportH,
      imageW,
      imageH,
      overrideScale: 2.2,
      fitMode: 'contain',
    });
    return { scale: transform.scale, tx: transform.panX, ty: transform.panY };
  }

  return { scale: 1, tx: 0, ty: 0 };
}

function clampPanSimple(
  tx: number,
  ty: number,
  scale: number,
  paneW: number,
  paneH: number,
): { tx: number; ty: number } {
  'worklet';
  if (scale <= 1.01) return { tx: 0, ty: 0 };
  const maxX = Math.max(0, (paneW * (scale - 1)) / 2);
  const maxY = Math.max(0, (paneH * (scale - 1)) / 2);
  return {
    tx: Math.min(maxX, Math.max(-maxX, tx)),
    ty: Math.min(maxY, Math.max(-maxY, ty)),
  };
}

export function CompareReviewStage({
  visible,
  isNasMode,
  engineMode,
  suspectAssetId,
  orderedSuspectIds,
  allAssets,
  qualityIndex,
  faceIndex,
  assessmentsById,
  falsePositiveIds,
  pendingMutations,
  reviewedIds,
  undoCount,
  mapAssetUri,
  onRetagAsset,
  onBatchRejectBurstOthers,
  onToggleFalsePositive,
  onUndo,
  onSelectSuspect,
  onBackToTriage,
  onClose,
}: CompareReviewStageProps) {
  const insets = useSafeAreaInsets();
  const { width: vpW } = useWindowDimensions();
  const isSplitScreen = vpW >= SPLIT_SCREEN_MIN_WIDTH;

  const [paneSize, setPaneSize] = useState({ width: 0, height: 0 });
  const [selectedRefId, setSelectedRefId] = useState<string | null>(null);
  const [phoneShowRefLocked, setPhoneShowRefLocked] = useState(false);
  const [phoneHoldingRef, setPhoneHoldingRef] = useState(false);
  const [displayScaleText, setDisplayScaleText] = useState('1.0x');
  const [helpOpen, setHelpOpen] = useState(false);
  const [toast, setToast] = useState<CompareToastState | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearToastTimer = useCallback(() => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
  }, []);

  const showToast = useCallback(
    (text: string, tone: CompareToastTone = 'neutral') => {
      clearToastTimer();
      setToast({ text, tone });
      toastTimerRef.current = setTimeout(() => {
        toastTimerRef.current = null;
        setToast(null);
      }, TOAST_DURATION_MS);
    },
    [clearToastTimer],
  );

  useEffect(() => {
    return () => {
      clearToastTimer();
    };
  }, [clearToastTimer]);

  // 双图共享缩放与平移（iPad 左右分屏联动；手机单屏 A/B 切换同位对比）
  const scaleSV = useSharedValue(1);
  const txSV = useSharedValue(0);
  const tySV = useSharedValue(0);
  const baseScaleSV = useSharedValue(1);
  const baseTxSV = useSharedValue(0);
  const baseTySV = useSharedValue(0);

  const paneWSV = useSharedValue(360);
  const paneHSV = useSharedValue(480);

  useEffect(() => {
    if (paneSize.width > 0 && paneSize.height > 0) {
      paneWSV.value = paneSize.width;
      paneHSV.value = paneSize.height;
    }
  }, [paneHSV, paneSize.height, paneSize.width, paneWSV]);

  const assetsById = useMemo(() => {
    const map = new Map<string, CullAsset>();
    for (const item of allAssets) map.set(item.id, item);
    return map;
  }, [allAssets]);

  const suspectAsset = useMemo(
    () => (suspectAssetId ? assetsById.get(suspectAssetId) ?? null : null),
    [assetsById, suspectAssetId],
  );

  const suspectAssessment = suspectAsset ? assessmentsById[suspectAsset.id] : undefined;
  const isFalsePositive = suspectAsset ? falsePositiveIds.has(suspectAsset.id) : false;

  const orderedSuspectIdSet = useMemo(
    () => new Set(orderedSuspectIds),
    [orderedSuspectIds],
  );

  const pendingSuspectCount = useMemo(() => {
    let count = 0;
    for (const id of orderedSuspectIds) {
      if (falsePositiveIds.has(id)) continue;
      const asset = assetsById.get(id);
      if (!asset) continue;
      const mark = resolveCurrentAssetMark({
        asset,
        pending: pendingMutations[id] ?? null,
        reviewedDecision: reviewedIds[id],
      });
      const isRejected = mark.isRejected;
      const isKept =
        mark.decision === 'keep' ||
        mark.decision === 'favorite' ||
        (isNasMode && typeof mark.starRating === 'number' && mark.starRating >= 2);
      if (!isRejected && !isKept) {
        count += 1;
      }
    }
    return count;
  }, [
    assetsById,
    falsePositiveIds,
    isNasMode,
    orderedSuspectIds,
    pendingMutations,
    reviewedIds,
  ]);

  const suspectOrderIndex = useMemo(() => {
    if (!suspectAssetId) return -1;
    return orderedSuspectIds.indexOf(suspectAssetId);
  }, [orderedSuspectIds, suspectAssetId]);

  const nextSuspectId = useMemo(() => {
    if (orderedSuspectIds.length <= 1) return null;
    if (suspectOrderIndex < 0) return orderedSuspectIds[0] ?? null;
    if (suspectOrderIndex + 1 < orderedSuspectIds.length) {
      return orderedSuspectIds[suspectOrderIndex + 1];
    }
    return null;
  }, [orderedSuspectIds, suspectOrderIndex]);

  const refInfo = useMemo(() => {
    if (!suspectAsset) return null;
    return resolveComparisonReference(suspectAsset, allAssets, qualityIndex, faceIndex);
  }, [allAssets, faceIndex, qualityIndex, suspectAsset]);

  const burstRanking = useMemo(() => {
    if (!suspectAsset?.burstGroupId) return null;
    const members = allAssets.filter((a) => a.burstGroupId === suspectAsset.burstGroupId);
    if (members.length < 2) return null;
    const rankings = computeBurstGroupRankings(members, qualityIndex, faceIndex);
    return rankings[suspectAsset.burstGroupId] ?? null;
  }, [allAssets, faceIndex, qualityIndex, suspectAsset]);

  const burstRejectIds = useMemo(() => {
    if (!burstRanking) return [];
    return burstRanking.rankedAssetIds.filter((id) => id !== burstRanking.bestAssetId);
  }, [burstRanking]);

  const filmstripAssets = useMemo<CullAsset[]>(() => {
    if (!suspectAsset) return [];
    if (suspectAsset.burstGroupId) {
      return allAssets
        .filter((a) => a.burstGroupId === suspectAsset.burstGroupId)
        .sort((a, b) => a.createdAt - b.createdAt);
    }
    return allAssets
      .filter((a) => {
        if (a.id === suspectAsset.id) return true;
        if (a.mediaType !== 'photo') return false;
        if (a.burstGroupId) return false;
        return Math.abs(a.createdAt - suspectAsset.createdAt) <= QUALITY_NON_BURST_ADJACENT_WINDOW_MS;
      })
      .sort((a, b) => a.createdAt - b.createdAt);
  }, [allAssets, suspectAsset]);

  // 切换疑点时重置参照选择与手机 A/B 状态
  useEffect(() => {
    setSelectedRefId(refInfo?.referenceAsset.id ?? null);
    setPhoneShowRefLocked(false);
    setPhoneHoldingRef(false);
  }, [suspectAsset?.id, refInfo?.referenceAsset.id]);

  const activeRefAsset = useMemo<CullAsset | null>(() => {
    if (!suspectAsset) return null;
    if (selectedRefId && selectedRefId !== suspectAsset.id) {
      const picked = assetsById.get(selectedRefId);
      if (picked) return picked;
    }
    return refInfo?.referenceAsset ?? null;
  }, [assetsById, refInfo?.referenceAsset, selectedRefId, suspectAsset]);

  const candidateIds = useMemo(() => {
    if (refInfo && refInfo.candidateAssets.length > 0) {
      return refInfo.candidateAssets.map((c) => c.id);
    }
    return filmstripAssets.filter((a) => a.id !== suspectAsset?.id).map((a) => a.id);
  }, [filmstripAssets, refInfo, suspectAsset?.id]);

  const candidateIndex = activeRefAsset ? candidateIds.indexOf(activeRefAsset.id) : -1;

  const updateScaleLabel = useCallback((scaleVal: number) => {
    setDisplayScaleText(`${scaleVal.toFixed(1)}x`);
  }, []);

  // 切换疑点或面板尺寸就绪时：iPad 默认自动放大到人脸/对焦区域；手机默认 1x 便于按住闪切
  const autoFocusedKeyRef = useRef<string>('');
  useEffect(() => {
    if (!visible || !suspectAsset || paneSize.width <= 0 || paneSize.height <= 0) return;
    const focusKey = `${suspectAsset.id}:${isSplitScreen ? 'split' : 'single'}`;
    if (autoFocusedKeyRef.current === focusKey) return;
    autoFocusedKeyRef.current = focusKey;

    if (isSplitScreen) {
      const focus = computeInitialFocus({
        asset: suspectAsset,
        faceResult: faceIndex[suspectAsset.id],
        viewportW: paneSize.width,
        viewportH: paneSize.height,
      });
      scaleSV.value = withSpring(focus.scale, { damping: 22, stiffness: 220 });
      txSV.value = withSpring(focus.tx, { damping: 22, stiffness: 220 });
      tySV.value = withSpring(focus.ty, { damping: 22, stiffness: 220 });
      baseScaleSV.value = focus.scale;
      baseTxSV.value = focus.tx;
      baseTySV.value = focus.ty;
      updateScaleLabel(focus.scale);
    } else {
      scaleSV.value = 1;
      txSV.value = 0;
      tySV.value = 0;
      baseScaleSV.value = 1;
      baseTxSV.value = 0;
      baseTySV.value = 0;
      updateScaleLabel(1);
    }
  }, [
    baseScaleSV,
    baseTxSV,
    baseTySV,
    faceIndex,
    isSplitScreen,
    paneSize.height,
    paneSize.width,
    scaleSV,
    suspectAsset,
    txSV,
    tySV,
    updateScaleLabel,
    visible,
  ]);

  useEffect(() => {
    if (!visible) {
      autoFocusedKeyRef.current = '';
      setHelpOpen(false);
      clearToastTimer();
      setToast(null);
    }
  }, [clearToastTimer, visible]);

  const handleResetZoom = useCallback(() => {
    if (Platform.OS !== 'web') void Haptics.selectionAsync();
    scaleSV.value = withSpring(1, { damping: 22, stiffness: 220 });
    txSV.value = withSpring(0, { damping: 22, stiffness: 220 });
    tySV.value = withSpring(0, { damping: 22, stiffness: 220 });
    baseScaleSV.value = 1;
    baseTxSV.value = 0;
    baseTySV.value = 0;
    updateScaleLabel(1);
  }, [baseScaleSV, baseTxSV, baseTySV, scaleSV, txSV, tySV, updateScaleLabel]);

  const handleFocusFace = useCallback(() => {
    if (!suspectAsset || paneSize.width <= 0 || paneSize.height <= 0) return;
    if (Platform.OS !== 'web') void Haptics.selectionAsync();
    const focus = computeInitialFocus({
      asset: suspectAsset,
      faceResult: faceIndex[suspectAsset.id],
      viewportW: paneSize.width,
      viewportH: paneSize.height,
    });
    const targetScale = focus.scale > 1.05 ? focus.scale : DOUBLE_TAP_ZOOM_SCALE;
    scaleSV.value = withSpring(targetScale, { damping: 22, stiffness: 220 });
    txSV.value = withSpring(focus.tx, { damping: 22, stiffness: 220 });
    tySV.value = withSpring(focus.ty, { damping: 22, stiffness: 220 });
    baseScaleSV.value = targetScale;
    baseTxSV.value = focus.tx;
    baseTySV.value = focus.ty;
    updateScaleLabel(targetScale);
  }, [
    baseScaleSV,
    baseTxSV,
    baseTySV,
    faceIndex,
    paneSize.height,
    paneSize.width,
    scaleSV,
    suspectAsset,
    txSV,
    tySV,
    updateScaleLabel,
  ]);

  const combinedGesture = useMemo(() => {
    const pinch = Gesture.Pinch()
      .onStart(() => {
        baseScaleSV.value = scaleSV.value;
        baseTxSV.value = txSV.value;
        baseTySV.value = tySV.value;
      })
      .onUpdate((e) => {
        const nextScale = Math.min(
          MAX_ZOOM_SCALE,
          Math.max(MIN_ZOOM_SCALE, baseScaleSV.value * e.scale),
        );
        scaleSV.value = nextScale;
        const clamped = clampPanSimple(
          baseTxSV.value,
          baseTySV.value,
          nextScale,
          paneWSV.value,
          paneHSV.value,
        );
        txSV.value = clamped.tx;
        tySV.value = clamped.ty;
      })
      .onEnd(() => {
        if (scaleSV.value <= 1.02) {
          scaleSV.value = withSpring(1);
          txSV.value = withSpring(0);
          tySV.value = withSpring(0);
          baseScaleSV.value = 1;
          baseTxSV.value = 0;
          baseTySV.value = 0;
          runOnJS(updateScaleLabel)(1);
        } else {
          baseScaleSV.value = scaleSV.value;
          baseTxSV.value = txSV.value;
          baseTySV.value = tySV.value;
          runOnJS(updateScaleLabel)(scaleSV.value);
        }
      });

    const pan = Gesture.Pan()
      .minPointers(1)
      .maxPointers(2)
      .minDistance(8)
      .onStart(() => {
        baseTxSV.value = txSV.value;
        baseTySV.value = tySV.value;
      })
      .onUpdate((e) => {
        if (scaleSV.value <= 1.02) return;
        const clamped = clampPanSimple(
          baseTxSV.value + e.translationX,
          baseTySV.value + e.translationY,
          scaleSV.value,
          paneWSV.value,
          paneHSV.value,
        );
        txSV.value = clamped.tx;
        tySV.value = clamped.ty;
      })
      .onEnd(() => {
        baseTxSV.value = txSV.value;
        baseTySV.value = tySV.value;
      });

    const doubleTap = Gesture.Tap()
      .numberOfTaps(2)
      .onEnd(() => {
        if (scaleSV.value > 1.2) {
          scaleSV.value = withSpring(1);
          txSV.value = withSpring(0);
          tySV.value = withSpring(0);
          baseScaleSV.value = 1;
          baseTxSV.value = 0;
          baseTySV.value = 0;
          runOnJS(updateScaleLabel)(1);
        } else {
          scaleSV.value = withSpring(DOUBLE_TAP_ZOOM_SCALE);
          baseScaleSV.value = DOUBLE_TAP_ZOOM_SCALE;
          runOnJS(updateScaleLabel)(DOUBLE_TAP_ZOOM_SCALE);
        }
      });

    if (!isSplitScreen) {
      // 手机端：按住画面看参照，松开回到疑点
      const holdPeek = Gesture.LongPress()
        .minDuration(90)
        .maxDistance(22)
        .onStart(() => {
          runOnJS(setPhoneHoldingRef)(true);
        })
        .onFinalize(() => {
          runOnJS(setPhoneHoldingRef)(false);
        });
      return Gesture.Simultaneous(pinch, pan, Gesture.Exclusive(doubleTap, holdPeek));
    }

    return Gesture.Simultaneous(pinch, pan, doubleTap);
  }, [
    baseScaleSV,
    baseTxSV,
    baseTySV,
    isSplitScreen,
    paneHSV,
    paneWSV,
    scaleSV,
    txSV,
    tySV,
    updateScaleLabel,
  ]);

  const sharedImageAnimStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: txSV.value },
      { translateY: tySV.value },
      { scale: scaleSV.value },
    ],
  }));

  const advanceToNextSuspect = useCallback(() => {
    if (nextSuspectId) {
      onSelectSuspect(nextSuspectId);
    } else if (onBackToTriage) {
      onBackToTriage();
    } else {
      onClose();
    }
  }, [nextSuspectId, onBackToTriage, onClose, onSelectSuspect]);

  const handleRejectSuspect = useCallback(() => {
    if (!suspectAsset) return;
    if (Platform.OS !== 'web') {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    }
    const shortName = formatAssetShortName(suspectAsset.filename);
    onRetagAsset(
      suspectAsset,
      isNasMode
        ? { kind: 'nas_star', starRating: 1 }
        : { kind: 'local_decision', decision: 'trash' },
    );
    showToast(
      `已标 1 张为 ${isNasMode ? '1★ 淘汰（不删原文件）' : '待删'} · ${shortName}（可撤销）`,
      'danger',
    );
    advanceToNextSuspect();
  }, [advanceToNextSuspect, isNasMode, onRetagAsset, showToast, suspectAsset]);

  const handleKeepSuspect = useCallback(() => {
    if (!suspectAsset) return;
    if (Platform.OS !== 'web') {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }
    const shortName = formatAssetShortName(suspectAsset.filename);
    onRetagAsset(
      suspectAsset,
      isNasMode
        ? { kind: 'nas_star', starRating: 3 }
        : { kind: 'local_decision', decision: 'keep' },
    );
    showToast(
      `已保留 1 张${isNasMode ? '（3★）' : ''} · ${shortName}（可撤销）`,
      'keep',
    );
    advanceToNextSuspect();
  }, [advanceToNextSuspect, isNasMode, onRetagAsset, showToast, suspectAsset]);

  const handleKeepBestRejectOthers = useCallback(() => {
    if (!burstRanking || !suspectAsset?.burstGroupId) return;
    const keepId = burstRanking.bestAssetId;
    const rejectIds = burstRanking.rankedAssetIds.filter((id) => id !== keepId);
    if (rejectIds.length === 0) return;
    if (Platform.OS !== 'web') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }
    onBatchRejectBurstOthers(keepId, rejectIds);
    showToast(
      `连拍组已留最佳 1 张，其余 ${rejectIds.length} 张标${isNasMode ? ' 1★' : '待删'}（可撤销）`,
      'keep',
    );
    advanceToNextSuspect();
  }, [
    advanceToNextSuspect,
    burstRanking,
    isNasMode,
    onBatchRejectBurstOthers,
    showToast,
    suspectAsset?.burstGroupId,
  ]);

  const handleCycleRef = useCallback(
    (delta: -1 | 1) => {
      if (candidateIds.length === 0) return;
      if (Platform.OS !== 'web') void Haptics.selectionAsync();
      const curIdx = candidateIndex >= 0 ? candidateIndex : 0;
      const nextIdx = (curIdx + delta + candidateIds.length) % candidateIds.length;
      setSelectedRefId(candidateIds[nextIdx]);
    },
    [candidateIds, candidateIndex],
  );

  const handleToggleFP = useCallback(() => {
    if (!suspectAsset) return;
    if (Platform.OS !== 'web') void Haptics.selectionAsync();
    const nextFlagged = !isFalsePositive;
    const shortName = formatAssetShortName(suspectAsset.filename);
    onToggleFalsePositive(suspectAsset.id, nextFlagged);
    if (nextFlagged) {
      showToast('已记本机误报（仅此 1 张，不改星标、不移出队列）', 'warn');
    } else {
      showToast(`已取消本机误报标记 · ${shortName}`, 'neutral');
    }
  }, [isFalsePositive, onToggleFalsePositive, showToast, suspectAsset]);

  const handleNextSuspect = useCallback(() => {
    if (Platform.OS !== 'web') void Haptics.selectionAsync();
    if (nextSuspectId) {
      onSelectSuspect(nextSuspectId);
    } else if (orderedSuspectIds.length > 0 && orderedSuspectIds[0] !== suspectAssetId) {
      onSelectSuspect(orderedSuspectIds[0]);
    }
  }, [nextSuspectId, onSelectSuspect, orderedSuspectIds, suspectAssetId]);

  if (!visible || !suspectAsset) {
    return null;
  }

  const mappedSuspect = mapAssetUri(suspectAsset);
  const suspectUri = pickHighResUri(mappedSuspect);
  const mappedRef = activeRefAsset ? mapAssetUri(activeRefAsset) : null;
  const refUri = mappedRef ? pickHighResUri(mappedRef) : null;

  const cornerBadge = formatSuspectCornerBadge(suspectAssessment, engineMode);
  const refAssessment = activeRefAsset ? assessmentsById[activeRefAsset.id] : undefined;
  const refSharpText =
    refAssessment?.effectiveSharpness !== undefined
      ? `清晰 ${refAssessment.effectiveSharpness.toFixed(1)}`
      : null;
  const refModeLabel = activeRefAsset
    ? suspectAsset.burstGroupId && activeRefAsset.burstGroupId === suspectAsset.burstGroupId
      ? burstRanking?.bestAssetId === activeRefAsset.id
        ? '参照 · 组内最佳'
        : '参照 · 同组连拍'
      : `参照 · 相邻 ${formatTimeDeltaShort(suspectAsset.createdAt, activeRefAsset.createdAt)}`
    : null;

  const phoneShowingRef = Boolean(activeRefAsset) && (phoneHoldingRef || phoneShowRefLocked);
  const currentMark = resolveCurrentAssetMark({
    asset: suspectAsset,
    pending: pendingMutations[suspectAsset.id] ?? null,
    reviewedDecision: reviewedIds[suspectAsset.id],
  });
  const isCurrentRejected = currentMark.isRejected;
  const isCurrentKept =
    !isCurrentRejected &&
    (currentMark.decision === 'keep' ||
      currentMark.decision === 'favorite' ||
      (isNasMode &&
        typeof currentMark.starRating === 'number' &&
        currentMark.starRating >= 2));
  const currentKeptBadgeLabel =
    isNasMode && typeof currentMark.starRating === 'number' && currentMark.starRating >= 2
      ? `已标 ${currentMark.starRating}★ 保留`
      : '已标 保留';

  const canCycleRef = candidateIds.length > 1;
  const activeRefOrder = candidateIndex >= 0 ? candidateIndex + 1 : 1;
  const burstRejectCount = burstRejectIds.length;
  const canKeepBestBurst = Boolean(burstRanking && burstRejectCount >= 1);
  const rejectLabel = isNasMode ? '1★ 淘汰' : '待删';
  const progressText =
    suspectOrderIndex >= 0
      ? `${suspectOrderIndex + 1} / ${orderedSuspectIds.length}`
      : `${orderedSuspectIds.length}`;

  const suspectStatusBadges = (
    <>
      {isCurrentRejected && (
        <View style={styles.currentStatusReject}>
          <Text style={styles.currentStatusText}>
            已标 {isNasMode ? '1★ 淘汰' : '待删'}
          </Text>
        </View>
      )}
      {isCurrentKept && (
        <View style={styles.currentStatusKeep}>
          <Text style={styles.currentStatusText}>{currentKeptBadgeLabel}</Text>
        </View>
      )}
      {isFalsePositive && (
        <View style={styles.currentStatusFp}>
          <Text style={styles.currentStatusFpText}>已标误报 · 仅本机</Text>
        </View>
      )}
    </>
  );

  const pendingCountBadge = (
    <View
      style={[
        styles.pendingCountBadge,
        pendingSuspectCount === 0 && styles.pendingCountBadgeDone,
      ]}
    >
      <Text
        style={[
          styles.pendingCountBadgeText,
          pendingSuspectCount === 0 && styles.pendingCountBadgeTextDone,
        ]}
      >
        待复核 {pendingSuspectCount} 张
      </Text>
    </View>
  );

  return (
    <Modal
      visible={visible}
      animationType="fade"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <GestureHandlerRootView style={styles.root}>
        {/* 顶栏 */}
        <View style={[styles.headerWrap, { paddingTop: Math.max(10, insets.top + 4) }]}>
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <Pressable
                onPress={onBackToTriage ?? onClose}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={onBackToTriage ? '返回疑点总览' : '关闭对比复核台'}
                style={styles.headerIconBtn}
              >
                <Ionicons
                  name={onBackToTriage ? 'chevron-back' : 'close'}
                  size={20}
                  color={AppTheme.textPrimary}
                />
              </Pressable>
              <View style={styles.headerTitleCol}>
                {isSplitScreen ? (
                  <>
                    <View style={styles.headerTitleRow}>
                      <Text style={styles.headerTitle} numberOfLines={1}>
                        对比复核 · 疑点队列 {progressText}
                      </Text>
                      {pendingCountBadge}
                    </View>
                    <Text style={styles.headerSubtitle} numberOfLines={1}>
                      左右分屏联动缩放 · 左侧疑点 / 右侧参照
                    </Text>
                  </>
                ) : (
                  <Text style={styles.headerTitle} numberOfLines={1}>
                    对比复核
                  </Text>
                )}
              </View>
            </View>

            <View style={styles.headerRight}>
              <Pressable
                onPress={displayScaleText === '1.0x' ? handleFocusFace : handleResetZoom}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={displayScaleText === '1.0x' ? '放大到主体' : '重置缩放'}
                style={styles.headerPillBtn}
              >
                <Ionicons
                  name={displayScaleText === '1.0x' ? 'scan-outline' : 'contract-outline'}
                  size={13}
                  color={AppTheme.textPrimary}
                />
                <Text style={styles.headerPillText}>{displayScaleText}</Text>
              </Pressable>

              {undoCount > 0 && onUndo && (
                <Pressable
                  onPress={onUndo}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel="撤销上一步决策"
                  style={styles.headerPillBtn}
                >
                  <Ionicons name="arrow-undo" size={14} color={AppTheme.accentWarm} />
                  <Text style={styles.headerPillText}>撤销</Text>
                </Pressable>
              )}

              <QualityHelpButton
                onPress={() => setHelpOpen(true)}
                accessibilityLabel="查看对比复核台帮助"
              />

              <Pressable
                onPress={onClose}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="关闭复核台"
                style={styles.headerIconBtn}
              >
                <Ionicons name="close" size={18} color={AppTheme.textPrimary} />
              </Pressable>
            </View>
          </View>

          {!isSplitScreen && (
            <View style={styles.phoneHeaderQueueRow}>
              <Text style={styles.phoneQueueText}>疑点队列 {progressText}</Text>
              {pendingCountBadge}
              <Text style={styles.headerSubtitle} numberOfLines={1}>
                {activeRefAsset ? '· 按住画面看参照' : '· 无可对比照片'}
              </Text>
            </View>
          )}
        </View>

        {/* 主画布区域 */}
        <View style={styles.stageContainer}>
          <GestureDetector gesture={combinedGesture}>
            <View style={styles.gestureArea}>
              {isSplitScreen ? (
                <View style={styles.splitRow}>
                  {/* 左窗格：疑点 */}
                  <View
                    style={[styles.pane, styles.paneSuspectBorder]}
                    onLayout={(e) => {
                      const { width, height } = e.nativeEvent.layout;
                      if (width > 0 && height > 0) {
                        setPaneSize({ width, height });
                      }
                    }}
                  >
                    <Animated.View style={[styles.imageWrapper, sharedImageAnimStyle]}>
                      <Image
                        source={{ uri: suspectUri }}
                        cachePolicy={resolveImageViewCachePolicy(suspectUri)}
                        contentFit="contain"
                        transition={120}
                        style={StyleSheet.absoluteFill}
                      />
                    </Animated.View>

                    <View style={styles.paneBadgeStack} pointerEvents="none">
                      <View style={styles.suspectBadge}>
                        <View style={styles.redDot} />
                        <Text style={styles.suspectBadgeText} numberOfLines={2}>
                          {cornerBadge.mainText}
                        </Text>
                      </View>
                      {cornerBadge.engineText && (
                        <View style={styles.engineScoreBadge}>
                          <Text style={styles.engineScoreText}>{cornerBadge.engineText}</Text>
                        </View>
                      )}
                      {suspectStatusBadges}
                    </View>
                  </View>

                  {/* 右窗格：参照或无参照提示 */}
                  <View style={[styles.pane, activeRefAsset ? styles.paneRefBorder : styles.paneEmpty]}>
                    {activeRefAsset && refUri ? (
                      <>
                        <Animated.View style={[styles.imageWrapper, sharedImageAnimStyle]}>
                          <Image
                            source={{ uri: refUri }}
                            cachePolicy={resolveImageViewCachePolicy(refUri)}
                            contentFit="contain"
                            transition={120}
                            style={StyleSheet.absoluteFill}
                          />
                        </Animated.View>
                        <View style={styles.paneBadgeStack} pointerEvents="none">
                          <View style={styles.refBadge}>
                            <View style={styles.greenDot} />
                            <Text style={styles.refBadgeText} numberOfLines={1}>
                              {refModeLabel}
                              {refSharpText ? ` · ${refSharpText}` : ''}
                            </Text>
                          </View>
                        </View>
                      </>
                    ) : (
                      <View style={styles.noRefBox}>
                        <Ionicons name="images-outline" size={32} color={AppTheme.textSecondary} />
                        <Text style={styles.noRefTitle}>无可对比照片</Text>
                        <Text style={styles.noRefSub}>
                          当前照片无同组连拍，且前后 10 分钟内无相邻非连拍照片。
                        </Text>
                      </View>
                    )}
                  </View>
                </View>
              ) : (
                /* 手机单屏：按住看参照，轻点角标 A/B 固定切换 */
                <View
                  style={[
                    styles.pane,
                    phoneShowingRef ? styles.paneRefBorder : styles.paneSuspectBorder,
                  ]}
                  onLayout={(e) => {
                    const { width, height } = e.nativeEvent.layout;
                    if (width > 0 && height > 0) {
                      setPaneSize({ width, height });
                    }
                  }}
                >
                  <Animated.View style={[styles.imageWrapper, sharedImageAnimStyle]}>
                    <Image
                      source={{ uri: phoneShowingRef && refUri ? refUri : suspectUri }}
                      cachePolicy={resolveImageViewCachePolicy(
                        phoneShowingRef && refUri ? refUri : suspectUri,
                      )}
                      contentFit="contain"
                      transition={60}
                      style={StyleSheet.absoluteFill}
                    />
                  </Animated.View>

                  <View style={styles.paneBadgeStack} pointerEvents="none">
                    {phoneShowingRef ? (
                      <View style={styles.refBadge}>
                        <View style={styles.greenDot} />
                        <Text style={styles.refBadgeText} numberOfLines={1}>
                          {refModeLabel}
                          {refSharpText ? ` · ${refSharpText}` : ''}
                        </Text>
                      </View>
                    ) : (
                      <>
                        <View style={styles.suspectBadge}>
                          <View style={styles.redDot} />
                          <Text style={styles.suspectBadgeText} numberOfLines={2}>
                            {cornerBadge.mainText}
                          </Text>
                        </View>
                        {cornerBadge.engineText && (
                          <View style={styles.engineScoreBadge}>
                            <Text style={styles.engineScoreText}>{cornerBadge.engineText}</Text>
                          </View>
                        )}
                        {suspectStatusBadges}
                      </>
                    )}
                    {!activeRefAsset && (
                      <View style={styles.noRefChip}>
                        <Text style={styles.noRefChipText}>无可对比照片</Text>
                      </View>
                    )}
                  </View>

                  {/* 右上角 A/B 固定切换角标 */}
                  {activeRefAsset && (
                    <Pressable
                      onPress={() => {
                        if (Platform.OS !== 'web') void Haptics.selectionAsync();
                        setPhoneShowRefLocked((v) => !v);
                      }}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel="切换显示疑点 A 或参照 B"
                      style={[
                        styles.abToggleBadge,
                        phoneShowingRef && styles.abToggleBadgeRef,
                      ]}
                    >
                      <Text style={styles.abToggleText}>
                        {phoneShowingRef ? 'B 参照' : 'A 疑点'}
                      </Text>
                    </Pressable>
                  )}

                  {activeRefAsset && !phoneShowRefLocked && (
                    <View style={styles.phonePeekHint} pointerEvents="none">
                      <Text style={styles.phonePeekHintText}>
                        {phoneHoldingRef ? '正在对比参照' : '按住画面看参照 · 轻点右上 A/B 固定切换'}
                      </Text>
                    </View>
                  )}
                </View>
              )}
            </View>
          </GestureDetector>

          {/* 2 秒轻量操作回显 Toast */}
          {toast && (
            <View
              pointerEvents="none"
              style={[
                styles.toastContainer,
                !isSplitScreen &&
                  activeRefAsset &&
                  !phoneShowRefLocked &&
                  styles.toastContainerAboveHint,
              ]}
            >
              <View
                style={[
                  styles.toastPill,
                  toast.tone === 'danger' && styles.toastPillDanger,
                  toast.tone === 'keep' && styles.toastPillKeep,
                  toast.tone === 'warn' && styles.toastPillWarn,
                ]}
              >
                <Ionicons
                  name={
                    toast.tone === 'danger'
                      ? 'trash-outline'
                      : toast.tone === 'keep'
                        ? 'checkmark-circle'
                        : toast.tone === 'warn'
                          ? 'flag'
                          : 'information-circle'
                  }
                  size={15}
                  color={
                    toast.tone === 'danger'
                      ? '#FCA5A5'
                      : toast.tone === 'keep'
                        ? '#86EFAC'
                        : toast.tone === 'warn'
                          ? '#FFD166'
                          : AppTheme.textPrimary
                  }
                />
                <Text style={styles.toastText} numberOfLines={2}>
                  {toast.text}
                </Text>
              </View>
            </View>
          )}
        </View>

        {/* 下方胶片条：五态视觉区分 + 当前左图粗金框 + 图例指引 */}
        {filmstripAssets.length > 0 && (
          <View style={styles.filmstripWrap}>
            <View style={styles.filmstripLegendBar}>
              <Text style={styles.filmstripGuideText}>
                点疑点切左图 · 点普通图切参照
              </Text>
              <View style={styles.filmstripLegendItems}>
                <View style={styles.legendChip}>
                  <View style={[styles.legendSwatch, { backgroundColor: '#FFD166' }]} />
                  <Text style={styles.legendText}>左·当前</Text>
                </View>
                <View style={styles.legendChip}>
                  <View style={[styles.legendSwatch, { backgroundColor: '#EF4444' }]} />
                  <Text style={styles.legendText}>疑 未审</Text>
                </View>
                <View style={styles.legendChip}>
                  <View
                    style={[
                      styles.legendSwatch,
                      { backgroundColor: 'rgba(220,38,38,0.58)' },
                    ]}
                  />
                  <Text style={styles.legendText}>
                    {isNasMode ? '1★ 淘汰' : '待删'}
                  </Text>
                </View>
                <View style={styles.legendChip}>
                  <View style={[styles.legendSwatch, { backgroundColor: '#16A34A' }]} />
                  <Text style={styles.legendText}>已留</Text>
                </View>
                <View style={styles.legendChip}>
                  <View style={[styles.legendSwatch, { backgroundColor: '#F59E0B' }]} />
                  <Text style={styles.legendText}>误 误报</Text>
                </View>
                <View style={styles.legendChip}>
                  <View style={[styles.legendSwatch, { backgroundColor: '#22C55E' }]} />
                  <Text style={styles.legendText}>参 参照</Text>
                </View>
              </View>
            </View>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.filmstripContent}
            >
              {filmstripAssets.map((item) => {
                const itemMark = resolveCurrentAssetMark({
                  asset: item,
                  pending: pendingMutations[item.id] ?? null,
                  reviewedDecision: reviewedIds[item.id],
                });
                const isRejected = itemMark.isRejected;
                const isKept =
                  !isRejected &&
                  (itemMark.decision === 'keep' ||
                    itemMark.decision === 'favorite' ||
                    (isNasMode &&
                      typeof itemMark.starRating === 'number' &&
                      itemMark.starRating >= 2));
                const isFP = falsePositiveIds.has(item.id);
                const isInSuspectQueue = orderedSuspectIdSet.has(item.id);
                const hasSuspectReason =
                  Boolean(assessmentsById[item.id]?.reasons.length) || isInSuspectQueue;
                const isUnhandledSuspect =
                  hasSuspectReason && !isRejected && !isKept && !isFP;
                const isCurrentSuspect = item.id === suspectAsset.id;
                const isRefItem = !isCurrentSuspect && activeRefAsset?.id === item.id;

                const rejectedShort = isNasMode ? '1★' : '待删';
                const keptShort =
                  isNasMode &&
                  typeof itemMark.starRating === 'number' &&
                  itemMark.starRating >= 2
                    ? `${itemMark.starRating}★`
                    : '已留';

                const mapped = mapAssetUri(item);
                const thumbUri = pickThumbUri(mapped);

                const thumbBorderStyle = isCurrentSuspect
                  ? styles.filmThumbCurrent
                  : isRefItem
                    ? styles.filmThumbRef
                    : isRejected
                      ? styles.filmThumbRejected
                      : isKept
                        ? styles.filmThumbKept
                        : isFP
                          ? styles.filmThumbFp
                          : isUnhandledSuspect
                            ? styles.filmThumbSuspect
                            : null;

                let topTagLabel: string | null = null;
                let topTagStyle = styles.filmTagSuspect;
                let topTagDarkText = false;

                if (isCurrentSuspect) {
                  if (isRejected) {
                    topTagLabel = `左·${rejectedShort}`;
                    topTagStyle = styles.filmTagRejectCurrent;
                  } else if (isKept) {
                    topTagLabel = `左·${keptShort}`;
                    topTagStyle = styles.filmTagKeep;
                  } else if (isFP) {
                    topTagLabel = '左·误';
                    topTagStyle = styles.filmTagFp;
                    topTagDarkText = true;
                  } else {
                    topTagLabel = '左·疑';
                    topTagStyle = styles.filmTagCurrentUnhandled;
                    topTagDarkText = true;
                  }
                } else if (isRefItem) {
                  topTagLabel = '参';
                  topTagStyle = styles.filmTagRef;
                } else if (isRejected) {
                  topTagLabel = rejectedShort;
                  topTagStyle = styles.filmTagRejectDim;
                } else if (isKept) {
                  topTagLabel = keptShort;
                  topTagStyle = styles.filmTagKeep;
                } else if (isFP) {
                  topTagLabel = '误';
                  topTagStyle = styles.filmTagFp;
                  topTagDarkText = true;
                } else if (isUnhandledSuspect) {
                  topTagLabel = '疑';
                  topTagStyle = styles.filmTagSuspect;
                }

                const refSecondaryStatusLabel = isRefItem
                  ? isRejected
                    ? rejectedShort
                    : isKept
                      ? keptShort
                      : isFP
                        ? '误'
                        : null
                  : null;

                const thumbA11yLabel = isCurrentSuspect
                  ? '当前左图'
                  : isInSuspectQueue
                    ? isRefItem
                      ? '当前参照，点击切换为左侧疑点'
                      : '切换为左侧疑点'
                    : isRefItem
                      ? '当前参照'
                      : '设为右侧参照';

                return (
                  <Pressable
                    key={item.id}
                    onPress={() => {
                      if (Platform.OS !== 'web') void Haptics.selectionAsync();
                      if (item.id === suspectAsset.id) return;
                      if (isInSuspectQueue) {
                        onSelectSuspect(item.id);
                      } else {
                        setSelectedRefId(item.id);
                        showToast(
                          `已切换对比参照 · ${formatAssetShortName(item.filename)}`,
                          'neutral',
                        );
                      }
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={thumbA11yLabel}
                    style={[styles.filmThumb, thumbBorderStyle]}
                  >
                    <Image
                      source={{ uri: thumbUri }}
                      cachePolicy={resolveImageViewCachePolicy(thumbUri)}
                      contentFit="cover"
                      style={StyleSheet.absoluteFill}
                    />
                    {isRejected && (
                      <View
                        style={[StyleSheet.absoluteFill, styles.filmThumbRejectedScrim]}
                        pointerEvents="none"
                      />
                    )}
                    {topTagLabel && (
                      <View style={[styles.filmTag, topTagStyle]}>
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.filmTagText,
                            topTagDarkText && styles.filmTagTextDark,
                          ]}
                        >
                          {topTagLabel}
                        </Text>
                      </View>
                    )}
                    {refSecondaryStatusLabel && (
                      <View
                        style={[
                          styles.filmSubTag,
                          isRejected
                            ? styles.filmTagRejectDim
                            : isKept
                              ? styles.filmTagKeep
                              : styles.filmTagFp,
                        ]}
                      >
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.filmSubTagText,
                            !isRejected && !isKept && isFP && styles.filmTagTextDark,
                          ]}
                        >
                          {refSecondaryStatusLabel}
                        </Text>
                      </View>
                    )}
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        )}

        {/* 操作栏 */}
        <View
          style={[
            styles.actionBar,
            { paddingBottom: Math.max(12, insets.bottom + 8) },
          ]}
        >
          <View style={styles.actionScopeRow}>
            <Ionicons
              name="information-circle-outline"
              size={12}
              color={AppTheme.textSecondary}
            />
            <Text style={styles.actionScopeText} numberOfLines={1}>
              {isSplitScreen
                ? '单张操作仅作用于左侧当前 1 张（可撤销）'
                : '单张操作仅作用于当前疑点 1 张（可撤销）'}
              {canKeepBestBurst ? ' · 金色按钮作用于整组连拍' : ''}
            </Text>
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.actionRow}
          >
            <Pressable
              onPress={handleRejectSuspect}
              accessibilityRole="button"
              accessibilityLabel={`${rejectLabel}（仅当前 1 张）`}
              style={({ pressed }) => [
                styles.actionBtn,
                styles.actionBtnDanger,
                pressed && { opacity: 0.82 },
              ]}
            >
              <Ionicons name="trash-outline" size={16} color="#FFFFFF" />
              <Text style={styles.actionBtnTextWhite}>{rejectLabel}</Text>
            </Pressable>

            <Pressable
              onPress={handleKeepSuspect}
              accessibilityRole="button"
              accessibilityLabel="保留当前这 1 张照片"
              style={({ pressed }) => [
                styles.actionBtn,
                styles.actionBtnKeep,
                pressed && { opacity: 0.82 },
              ]}
            >
              <Ionicons name="checkmark-circle-outline" size={16} color="#FFFFFF" />
              <Text style={styles.actionBtnTextWhite}>留</Text>
            </Pressable>

            {canKeepBestBurst && (
              <Pressable
                onPress={handleKeepBestRejectOthers}
                accessibilityRole="button"
                accessibilityLabel={`留最佳，其余 ${burstRejectCount} 张${isNasMode ? '1★' : '删'}`}
                style={({ pressed }) => [
                  styles.actionBtn,
                  styles.actionBtnBurst,
                  pressed && { opacity: 0.82 },
                ]}
              >
                <Ionicons name="sparkles-outline" size={15} color="#090D14" />
                <Text style={styles.actionBtnTextDark}>
                  留最佳，其余 {burstRejectCount} 张{isNasMode ? '1★' : '删'}
                </Text>
              </Pressable>
            )}

            {candidateIds.length > 0 &&
              (canCycleRef ? (
                <View style={styles.refCycleGroup}>
                  <Pressable
                    onPress={() => handleCycleRef(-1)}
                    hitSlop={4}
                    accessibilityRole="button"
                    accessibilityLabel="上一个参照照片"
                    style={styles.refCycleBtn}
                  >
                    <Ionicons name="caret-back" size={14} color={AppTheme.textPrimary} />
                  </Pressable>
                  <Text style={styles.refCycleLabel}>
                    参照 {activeRefOrder}/{candidateIds.length}
                  </Text>
                  <Pressable
                    onPress={() => handleCycleRef(1)}
                    hitSlop={4}
                    accessibilityRole="button"
                    accessibilityLabel="下一个参照照片"
                    style={styles.refCycleBtn}
                  >
                    <Ionicons
                      name="caret-forward"
                      size={14}
                      color={AppTheme.textPrimary}
                    />
                  </Pressable>
                </View>
              ) : (
                <View style={[styles.refCycleGroup, styles.refCycleStatic]}>
                  <Text style={styles.refCycleLabelStatic}>参照 1/1</Text>
                </View>
              ))}

            <Pressable
              onPress={handleToggleFP}
              accessibilityRole="button"
              accessibilityLabel={isFalsePositive ? '取消误报标记' : '标记当前 1 张为误报'}
              style={({ pressed }) => [
                styles.actionBtn,
                styles.actionBtnSubtle,
                isFalsePositive && styles.actionBtnFpActive,
                pressed && { opacity: 0.82 },
              ]}
            >
              <Ionicons
                name={isFalsePositive ? 'flag' : 'flag-outline'}
                size={15}
                color={isFalsePositive ? '#FFD166' : AppTheme.textSecondary}
              />
              <Text
                style={[
                  styles.actionBtnTextSubtle,
                  isFalsePositive && { color: '#FFD166' },
                ]}
              >
                {isFalsePositive ? '已标误报' : '误报'}
              </Text>
            </Pressable>

            <Pressable
              onPress={handleNextSuspect}
              accessibilityRole="button"
              accessibilityLabel="下一个疑点"
              style={({ pressed }) => [
                styles.actionBtn,
                styles.actionBtnSubtle,
                pressed && { opacity: 0.82 },
              ]}
            >
              <Text style={styles.actionBtnTextSubtle}>下一个疑点</Text>
              <Ionicons name="chevron-forward" size={15} color={AppTheme.textPrimary} />
            </Pressable>
          </ScrollView>
        </View>

        <QualityHelpOverlay
          visible={helpOpen}
          page="compare"
          isNasMode={isNasMode}
          onClose={() => setHelpOpen(false)}
        />
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: AppTheme.darkroom,
  },
  headerWrap: {
    paddingHorizontal: 12,
    paddingBottom: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.1)',
    gap: 6,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  headerTitleCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  headerTitle: {
    color: AppTheme.textPrimary,
    fontSize: 15,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  headerSubtitle: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    flexShrink: 1,
  },
  phoneHeaderQueueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  phoneQueueText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  pendingCountBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: 'rgba(255,209,102,0.16)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,209,102,0.52)',
    flexShrink: 0,
  },
  pendingCountBadgeDone: {
    backgroundColor: 'rgba(34,197,94,0.16)',
    borderColor: 'rgba(34,197,94,0.48)',
  },
  pendingCountBadgeText: {
    color: '#FFD166',
    fontSize: 11,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  pendingCountBadgeTextDone: {
    color: '#86EFAC',
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  headerIconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(255,255,255,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerPillBtn: {
    height: 32,
    paddingHorizontal: 10,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.09)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.16)',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  headerPillText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  stageContainer: {
    flex: 1,
    padding: 8,
  },
  gestureArea: {
    flex: 1,
  },
  splitRow: {
    flex: 1,
    flexDirection: 'row',
    gap: 8,
  },
  pane: {
    flex: 1,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: '#0A0C10',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  paneSuspectBorder: {
    borderColor: 'rgba(239,68,68,0.75)',
  },
  paneRefBorder: {
    borderColor: 'rgba(34,197,94,0.75)',
  },
  paneEmpty: {
    borderColor: 'rgba(255,255,255,0.14)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  imageWrapper: {
    flex: 1,
  },
  paneBadgeStack: {
    position: 'absolute',
    top: 10,
    left: 10,
    right: 84,
    gap: 5,
    alignItems: 'flex-start',
  },
  suspectBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(10,12,18,0.86)',
    borderWidth: 1,
    borderColor: 'rgba(239,68,68,0.65)',
  },
  redDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: '#EF4444',
  },
  suspectBadgeText: {
    color: '#FEE2E2',
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 1,
  },
  refBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(10,12,18,0.86)',
    borderWidth: 1,
    borderColor: 'rgba(34,197,94,0.65)',
  },
  greenDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: '#22C55E',
  },
  refBadgeText: {
    color: '#DCFCE7',
    fontSize: 12,
    fontWeight: '700',
  },
  engineScoreBadge: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(10,12,18,0.84)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,209,102,0.6)',
  },
  engineScoreText: {
    color: '#FFD166',
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  currentStatusReject: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: '#DC2626',
  },
  currentStatusKeep: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: '#16A34A',
  },
  currentStatusFp: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: '#F59E0B',
  },
  currentStatusText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
  },
  currentStatusFpText: {
    color: '#090D14',
    fontSize: 11,
    fontWeight: '800',
  },
  noRefBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    gap: 8,
  },
  noRefTitle: {
    color: AppTheme.textPrimary,
    fontSize: 15,
    fontWeight: '800',
  },
  noRefSub: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    textAlign: 'center',
    lineHeight: 18,
  },
  noRefChip: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(10,12,18,0.82)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.28)',
  },
  noRefChipText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  abToggleBadge: {
    position: 'absolute',
    top: 10,
    right: 10,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(220,38,38,0.9)',
    borderWidth: 1,
    borderColor: '#FCA5A5',
  },
  abToggleBadgeRef: {
    backgroundColor: 'rgba(22,163,74,0.92)',
    borderColor: '#86EFAC',
  },
  abToggleText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
  },
  phonePeekHint: {
    position: 'absolute',
    bottom: 10,
    alignSelf: 'center',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(10,12,18,0.78)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  phonePeekHintText: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '600',
  },
  toastContainer: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 16,
    alignItems: 'center',
    zIndex: 40,
  },
  toastContainerAboveHint: {
    bottom: 46,
  },
  toastPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: 460,
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: 'rgba(10,13,20,0.94)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.22)',
  },
  toastPillDanger: {
    borderColor: 'rgba(239,68,68,0.68)',
  },
  toastPillKeep: {
    borderColor: 'rgba(34,197,94,0.68)',
  },
  toastPillWarn: {
    borderColor: 'rgba(255,209,102,0.72)',
  },
  toastText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 1,
  },
  filmstripWrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.1)',
    paddingTop: 6,
    paddingBottom: 8,
    backgroundColor: '#0D0F15',
    gap: 6,
  },
  filmstripLegendBar: {
    paddingHorizontal: 12,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 10,
    rowGap: 3,
  },
  filmstripGuideText: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '700',
  },
  filmstripLegendItems: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 7,
  },
  legendChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  legendSwatch: {
    width: 7,
    height: 7,
    borderRadius: 2,
  },
  legendText: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '600',
  },
  filmstripContent: {
    paddingHorizontal: 12,
    gap: 8,
    alignItems: 'center',
  },
  filmThumb: {
    width: 56,
    height: 56,
    borderRadius: 8,
    overflow: 'hidden',
    backgroundColor: '#171A21',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  filmThumbSuspect: {
    borderColor: '#EF4444',
    borderWidth: 2,
  },
  filmThumbRejected: {
    borderColor: 'rgba(239,68,68,0.38)',
    borderWidth: 1.5,
  },
  filmThumbKept: {
    borderColor: 'rgba(34,197,94,0.55)',
    borderWidth: 1.5,
  },
  filmThumbFp: {
    borderColor: 'rgba(245,158,11,0.6)',
    borderWidth: 1.5,
  },
  filmThumbRef: {
    borderColor: '#22C55E',
    borderWidth: 2.5,
  },
  filmThumbCurrent: {
    borderColor: '#FFD166',
    borderWidth: 3,
  },
  filmThumbRejectedScrim: {
    backgroundColor: 'rgba(8,10,15,0.56)',
  },
  filmTag: {
    position: 'absolute',
    top: 2,
    left: 2,
    maxWidth: 50,
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
  },
  filmTagSuspect: {
    backgroundColor: '#DC2626',
  },
  filmTagRejectDim: {
    backgroundColor: 'rgba(220,38,38,0.88)',
  },
  filmTagRejectCurrent: {
    backgroundColor: '#DC2626',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#FFD166',
  },
  filmTagKeep: {
    backgroundColor: '#16A34A',
  },
  filmTagFp: {
    backgroundColor: '#F59E0B',
  },
  filmTagCurrentUnhandled: {
    backgroundColor: '#FFD166',
  },
  filmTagRef: {
    backgroundColor: '#16A34A',
  },
  filmTagText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '800',
  },
  filmTagTextDark: {
    color: '#090D14',
  },
  filmSubTag: {
    position: 'absolute',
    bottom: 2,
    right: 2,
    maxWidth: 46,
    paddingHorizontal: 3.5,
    paddingVertical: 1,
    borderRadius: 3.5,
  },
  filmSubTagText: {
    color: '#FFFFFF',
    fontSize: 8,
    fontWeight: '800',
  },
  actionBar: {
    backgroundColor: '#0B0D12',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.12)',
    paddingTop: 7,
    gap: 6,
  },
  actionScopeRow: {
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  actionScopeText: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '600',
    flexShrink: 1,
  },
  actionRow: {
    paddingHorizontal: 12,
    gap: 8,
    alignItems: 'center',
  },
  actionBtn: {
    height: 40,
    paddingHorizontal: 14,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  actionBtnDanger: {
    backgroundColor: '#DC2626',
  },
  actionBtnKeep: {
    backgroundColor: '#16A34A',
  },
  actionBtnBurst: {
    backgroundColor: '#FFD166',
  },
  actionBtnSubtle: {
    backgroundColor: 'rgba(255,255,255,0.09)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  actionBtnFpActive: {
    borderColor: '#FFD166',
    backgroundColor: 'rgba(255,209,102,0.18)',
  },
  actionBtnTextWhite: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  actionBtnTextDark: {
    color: '#090D14',
    fontSize: 13,
    fontWeight: '800',
  },
  actionBtnTextSubtle: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  refCycleGroup: {
    height: 40,
    paddingHorizontal: 4,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.09)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.18)',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  refCycleBtn: {
    width: 30,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  refCycleLabel: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  refCycleStatic: {
    paddingHorizontal: 10,
  },
  refCycleLabelStatic: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
