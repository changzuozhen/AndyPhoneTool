/**
 * 已标注照片沉浸式连续核对舞台（CullAuditStageModal）：
 * - 专为「快速扫视已标注照片 + 放大验焦 + 一键纠错」打造；
 * - 支持左右轻滑/边缘点按在当前筛选列表内连续切图、双指 1x–5x 捏合缩放、双击放大/复位；
 * - 未放大时支持下滑关闭返回网格，并回调最后浏览的 assetId；
 * - 顶部支持一键切换「⚡ 改标进下一张（默认开）」vs「📌 改标留本张」；
 * - 底部常驻单手可达「一键改标栏」，同时涵盖 NAS（0★/1★/3★/4★/5★）与本机/演示（未审/待删/保留/精选）。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { InfoBadge } from '@/components/ui';
import { AppTheme, DesignTokens, type SemanticTone } from '@/constants/theme';
import {
  formatAssetMetaLine,
  formatDurationSec,
  formatNasStarLabel,
  type AnnotatedReviewEntry,
} from '@/lib/photo-cull/cullEngine';
import type { CullAsset, PhotoSourceKind } from '@/lib/photo-cull/types';
import { resolveImageViewCachePolicy } from '@/lib/storage/storagePolicy';

export type RetagTarget =
  | { kind: 'nas_star'; starRating: 0 | 1 | 3 | 4 | 5 }
  | {
      kind: 'local_decision';
      decision: 'keep' | 'trash' | 'favorite' | 'unreviewed';
      targetAlbumName?: string;
    };

export interface CullAuditStageModalProps {
  visible: boolean;
  source: PhotoSourceKind;
  filterLabel: string;
  entries: readonly AnnotatedReviewEntry[];
  initialAssetId: string | null;
  undoCount?: number;
  mapAssetUri: (asset: CullAsset) => CullAsset;
  onRetag: (entry: AnnotatedReviewEntry, target: RetagTarget) => void;
  onUndo?: () => void;
  onOpenInfo?: (asset: CullAsset) => void;
  onJumpToDeck?: (assetId: string) => void;
  onClose: (lastAssetId: string | null) => void;
}

const NAS_RETAG_OPTIONS: readonly {
  rating: 0 | 1 | 3 | 4 | 5;
  label: string;
  shortLabel: string;
  tone: SemanticTone;
  color: string;
}[] = [
  { rating: 0, label: '0★ 撤回', shortLabel: '0★撤', tone: 'neutral', color: AppTheme.textSecondary },
  { rating: 1, label: '1★ 淘汰', shortLabel: '1★删', tone: 'danger', color: AppTheme.danger },
  { rating: 3, label: '3★ 入库', shortLabel: '3★留', tone: 'success', color: AppTheme.success },
  { rating: 4, label: '4★ 优选', shortLabel: '4★优', tone: 'accent', color: AppTheme.accent },
  { rating: 5, label: '5★ 精选', shortLabel: '5★选', tone: 'warm', color: AppTheme.accentWarm },
];

const LOCAL_RETAG_OPTIONS: readonly {
  decision: 'unreviewed' | 'trash' | 'keep' | 'favorite';
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  color: string;
}[] = [
  { decision: 'unreviewed', label: '撤回未审', icon: 'arrow-undo-outline', color: AppTheme.textSecondary },
  { decision: 'trash', label: '待删', icon: 'trash-outline', color: AppTheme.danger },
  { decision: 'keep', label: '保留', icon: 'checkmark-circle-outline', color: AppTheme.success },
  { decision: 'favorite', label: '精选', icon: 'star-outline', color: AppTheme.accentWarm },
];

function getEntryBadgeMeta(
  source: PhotoSourceKind,
  entry: AnnotatedReviewEntry,
): { label: string; tone: SemanticTone } {
  if (source === 'synology') {
    const star = entry.starRating ?? 0;
    const prefix = entry.isPendingSync ? '待·' : '☁️ ';
    if (star === 0) return { label: `${prefix}未标星`, tone: 'neutral' };
    if (star === 1) return { label: `${prefix}${formatNasStarLabel(1)}`, tone: 'danger' };
    if (star === 4) return { label: `${prefix}${formatNasStarLabel(4)}`, tone: 'accent' };
    if (star >= 5) return { label: `${prefix}${formatNasStarLabel(5)}`, tone: 'warm' };
    return { label: `${prefix}${formatNasStarLabel(star)}`, tone: 'success' };
  }
  const pendingPrefix = entry.isPendingSync ? '待·' : '';
  if (entry.decision === 'trash') return { label: `${pendingPrefix}待删`, tone: 'danger' };
  if (entry.targetAlbumName) return { label: `${pendingPrefix}归「${entry.targetAlbumName}」`, tone: 'accent' };
  if (entry.decision === 'favorite') return { label: `${pendingPrefix}精选`, tone: 'warm' };
  return { label: `${pendingPrefix}保留`, tone: 'success' };
}

export function CullAuditStageModal({
  visible,
  source,
  filterLabel,
  entries,
  initialAssetId,
  undoCount = 0,
  mapAssetUri,
  onRetag,
  onUndo,
  onOpenInfo,
  onJumpToDeck,
  onClose,
}: CullAuditStageModalProps): React.JSX.Element | null {
  const insets = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();

  // 打开时锁定本次会话快照，避免改标移出当前分类后下标漂移吞掉紧邻照片
  const [sessionEntries, setSessionEntries] = useState<AnnotatedReviewEntry[]>([]);
  const [localOverrides, setLocalOverrides] = useState<
    Record<string, { starRating?: number; decision?: 'keep' | 'trash' | 'favorite' | 'unreviewed' }>
  >({});
  const [currentIndex, setCurrentIndex] = useState(0);
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [toastText, setToastText] = useState<string | null>(null);
  const wasVisibleRef = useRef(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const advanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Reanimated 手势缩放与滑切状态
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const savedPanX = useSharedValue(0);
  const savedPanY = useSharedValue(0);
  const swipeX = useSharedValue(0);
  const swipeY = useSharedValue(0);

  const resetZoomAndSwipe = useCallback(() => {
    scale.value = withTiming(1, { duration: 160 });
    savedScale.value = 1;
    translateX.value = withTiming(0, { duration: 160 });
    translateY.value = withTiming(0, { duration: 160 });
    savedPanX.value = 0;
    savedPanY.value = 0;
    swipeX.value = 0;
    swipeY.value = 0;
  }, [savedPanX, savedPanY, savedScale, scale, swipeX, swipeY, translateX, translateY]);

  useEffect(() => {
    if (visible && !wasVisibleRef.current) {
      const snapshot = [...entries];
      setSessionEntries(snapshot);
      setLocalOverrides({});
      const foundIdx = initialAssetId
        ? snapshot.findIndex((it) => it.assetId === initialAssetId)
        : 0;
      setCurrentIndex(foundIdx >= 0 ? foundIdx : 0);
      setToastText(null);
      resetZoomAndSwipe();
    }
    wasVisibleRef.current = visible;
  }, [entries, initialAssetId, resetZoomAndSwipe, visible]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (advanceTimerRef.current) clearTimeout(advanceTimerRef.current);
    };
  }, []);

  const currentEntry = sessionEntries[currentIndex] ?? null;

  const showQuickToast = useCallback((msg: string) => {
    setToastText(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastText(null), 1100);
  }, []);

  const stepTo = useCallback(
    (delta: -1 | 1) => {
      if (sessionEntries.length === 0) return;
      const next = currentIndex + delta;
      if (next < 0) {
        if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
        showQuickToast('已是本组第 1 张');
        return;
      }
      if (next >= sessionEntries.length) {
        if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
        showQuickToast('已核对完最后 1 张');
        return;
      }
      if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
      resetZoomAndSwipe();
      setCurrentIndex(next);
    },
    [currentIndex, resetZoomAndSwipe, sessionEntries.length, showQuickToast],
  );

  const handleClose = useCallback(() => {
    if (advanceTimerRef.current) clearTimeout(advanceTimerRef.current);
    onClose(currentEntry?.assetId ?? null);
  }, [currentEntry?.assetId, onClose]);

  const handleApplyRetag = useCallback(
    (target: RetagTarget) => {
      if (!currentEntry) return;
      if (Platform.OS !== 'web') {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      }

      if (target.kind === 'nas_star') {
        setLocalOverrides((prev) => ({
          ...prev,
          [currentEntry.assetId]: { starRating: target.starRating },
        }));
        showQuickToast(
          target.starRating === 0
            ? '已撤回星标（0★）'
            : `已改为 ${formatNasStarLabel(target.starRating)}`,
        );
      } else {
        setLocalOverrides((prev) => ({
          ...prev,
          [currentEntry.assetId]: { decision: target.decision },
        }));
        const label =
          target.decision === 'unreviewed'
            ? '已撤回未审'
            : target.decision === 'trash'
              ? '已改为待删'
              : target.decision === 'favorite'
                ? '已改为精选'
                : '已改为保留';
        showQuickToast(label);
      }

      onRetag(currentEntry, target);

      if (autoAdvance && currentIndex < sessionEntries.length - 1) {
        if (advanceTimerRef.current) clearTimeout(advanceTimerRef.current);
        advanceTimerRef.current = setTimeout(() => {
          advanceTimerRef.current = null;
          resetZoomAndSwipe();
          setCurrentIndex((idx) => Math.min(idx + 1, sessionEntries.length - 1));
        }, 180);
      }
    },
    [
      autoAdvance,
      currentEntry,
      currentIndex,
      onRetag,
      resetZoomAndSwipe,
      sessionEntries.length,
      showQuickToast,
    ],
  );

  const pinchGesture = Gesture.Pinch()
    .onUpdate((e) => {
      const next = Math.max(1, Math.min(5, savedScale.value * e.scale));
      scale.value = next;
    })
    .onEnd(() => {
      if (scale.value <= 1.04) {
        scale.value = withTiming(1, { duration: 150 });
        savedScale.value = 1;
        translateX.value = withTiming(0, { duration: 150 });
        translateY.value = withTiming(0, { duration: 150 });
        savedPanX.value = 0;
        savedPanY.value = 0;
      } else {
        savedScale.value = scale.value;
      }
    });

  const panGesture = Gesture.Pan()
    .minDistance(10)
    .onUpdate((e) => {
      if (savedScale.value > 1.05) {
        translateX.value = savedPanX.value + e.translationX;
        translateY.value = savedPanY.value + e.translationY;
      } else {
        swipeX.value = e.translationX;
        if (e.translationY > 0) {
          swipeY.value = e.translationY * 0.6;
        }
      }
    })
    .onEnd((e) => {
      if (savedScale.value > 1.05) {
        savedPanX.value = translateX.value;
        savedPanY.value = translateY.value;
        return;
      }
      if (e.translationY > 110 && Math.abs(e.translationX) < 80) {
        swipeY.value = withTiming(300, { duration: 150 });
        runOnJS(handleClose)();
        return;
      }
      const threshold = Math.min(84, screenWidth * 0.22);
      if (e.translationX <= -threshold || e.velocityX <= -600) {
        swipeX.value = withSpring(0, { damping: 24, stiffness: 260 });
        swipeY.value = withSpring(0, { damping: 24, stiffness: 260 });
        runOnJS(stepTo)(1);
      } else if (e.translationX >= threshold || e.velocityX >= 600) {
        swipeX.value = withSpring(0, { damping: 24, stiffness: 260 });
        swipeY.value = withSpring(0, { damping: 24, stiffness: 260 });
        runOnJS(stepTo)(-1);
      } else {
        swipeX.value = withSpring(0, { damping: 22, stiffness: 260 });
        swipeY.value = withSpring(0, { damping: 22, stiffness: 260 });
      }
    });

  const doubleTapGesture = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd(() => {
      if (savedScale.value > 1.1) {
        scale.value = withTiming(1, { duration: 180 });
        savedScale.value = 1;
        translateX.value = withTiming(0, { duration: 180 });
        translateY.value = withTiming(0, { duration: 180 });
        savedPanX.value = 0;
        savedPanY.value = 0;
      } else {
        scale.value = withTiming(2.5, { duration: 180 });
        savedScale.value = 2.5;
      }
    });

  const composedGesture = Gesture.Simultaneous(
    pinchGesture,
    Gesture.Race(doubleTapGesture, panGesture),
  );

  const imageAnimStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: swipeX.value + translateX.value },
      { translateY: swipeY.value + translateY.value },
      { scale: scale.value },
    ],
  }));

  if (!visible || !currentEntry) return null;

  const liveEntry = entries.find((e) => e.assetId === currentEntry.assetId);
  const override = localOverrides[currentEntry.assetId];
  const effectiveEntry: AnnotatedReviewEntry = override
    ? {
        ...currentEntry,
        starRating:
          typeof override.starRating === 'number'
            ? override.starRating
            : liveEntry?.starRating ?? currentEntry.starRating,
        decision:
          override.decision && override.decision !== 'unreviewed'
            ? override.decision
            : liveEntry?.decision ?? currentEntry.decision,
        isPendingSync: true,
        isCloudSynced: false,
      }
    : liveEntry ?? currentEntry;

  const mappedAsset = mapAssetUri(effectiveEntry.asset);
  const badgeMeta = getEntryBadgeMeta(source, effectiveEntry);
  const videoDuration =
    mappedAsset.mediaType === 'video' ? formatDurationSec(mappedAsset.durationSec) : '';
  const activeNasStar = override?.starRating ?? effectiveEntry.starRating ?? 0;
  const activeLocalDec = override?.decision ?? effectiveEntry.decision;

  return (
    <Modal
      visible={visible}
      transparent={false}
      animationType="fade"
      statusBarTranslucent
      onRequestClose={handleClose}
    >
      <View
        style={[
          styles.root,
          {
            paddingTop: Math.max(insets.top, 12),
            paddingBottom: Math.max(insets.bottom, 12),
          },
        ]}
      >
        {/* 顶栏 */}
        <View style={styles.topBar}>
          <Pressable
            onPress={handleClose}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="关闭连续核对并返回网格"
            style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
          >
            <Ionicons name="close" size={20} color={AppTheme.textPrimary} />
          </Pressable>

          <View style={styles.topCenter}>
            <Text style={styles.topTitle} numberOfLines={1}>
              快速核对 · {filterLabel}
            </Text>
            <Text style={styles.topSub} numberOfLines={1}>
              {currentIndex + 1} / {sessionEntries.length} · {mappedAsset.filename}
            </Text>
          </View>

          <Pressable
            onPress={() => {
              if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
              setAutoAdvance((v) => !v);
            }}
            hitSlop={6}
            accessibilityRole="switch"
            accessibilityState={{ checked: autoAdvance }}
            accessibilityLabel={autoAdvance ? '改标后自动切下一张已开启' : '改标后停留当前照片'}
            style={({ pressed }) => [
              styles.modePill,
              autoAdvance && styles.modePillActive,
              pressed && styles.pressed,
            ]}
          >
            <Ionicons
              name={autoAdvance ? 'flash' : 'pin-outline'}
              size={12}
              color={autoAdvance ? DesignTokens.text.onBright : AppTheme.textSecondary}
            />
            <Text
              style={[
                styles.modePillText,
                autoAdvance && { color: DesignTokens.text.onBright },
              ]}
            >
              {autoAdvance ? '自动下一张' : '留在本张'}
            </Text>
          </Pressable>
        </View>

        {/* 高清手势舞台 */}
        <View style={styles.stage}>
          <GestureDetector gesture={composedGesture}>
            <Animated.View style={[styles.imageWrap, imageAnimStyle]}>
              <Image
                source={{ uri: mappedAsset.previewUri || mappedAsset.uri }}
                style={styles.image}
                contentFit="contain"
                cachePolicy={resolveImageViewCachePolicy(
                  mappedAsset.previewUri || mappedAsset.uri,
                )}
                recyclingKey={mappedAsset.id}
              />
            </Animated.View>
          </GestureDetector>

          {/* 左右边缘轻点翻图 */}
          <Pressable
            onPress={() => stepTo(-1)}
            style={styles.edgeLeft}
            accessibilityRole="button"
            accessibilityLabel="上一张"
          />
          <Pressable
            onPress={() => stepTo(1)}
            style={styles.edgeRight}
            accessibilityRole="button"
            accessibilityLabel="下一张"
          />

          {videoDuration ? (
            <View style={styles.videoTag} pointerEvents="none">
              <InfoBadge
                label={`视频封面 · ${videoDuration}`}
                tone="warm"
                icon="videocam"
              />
            </View>
          ) : null}

          {toastText ? (
            <View style={styles.toastWrap} pointerEvents="none">
              <View style={styles.toastPill}>
                <Ionicons name="checkmark-circle" size={14} color={AppTheme.success} />
                <Text style={styles.toastText}>{toastText}</Text>
              </View>
            </View>
          ) : null}
        </View>

        {/* 底部一键纠错舱 */}
        <View style={styles.footer}>
          <View style={styles.metaLineRow}>
            <InfoBadge label={badgeMeta.label} tone={badgeMeta.tone} dot />
            <Text style={styles.metaLineText} numberOfLines={1}>
              {formatAssetMetaLine(mappedAsset)}
            </Text>
            {onOpenInfo ? (
              <Pressable
                onPress={() => onOpenInfo(effectiveEntry.asset)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="查看拍摄参数与位置"
                style={({ pressed }) => [styles.miniIconBtn, pressed && styles.pressed]}
              >
                <Ionicons
                  name="information-circle-outline"
                  size={16}
                  color={AppTheme.textSecondary}
                />
              </Pressable>
            ) : null}
          </View>

          {source === 'synology' ? (
            <View style={styles.retagBar}>
              {NAS_RETAG_OPTIONS.map((opt) => {
                const active = activeNasStar === opt.rating;
                return (
                  <Pressable
                    key={opt.rating}
                    onPress={() =>
                      handleApplyRetag({ kind: 'nas_star', starRating: opt.rating })
                    }
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={`改标为 ${opt.label}`}
                    style={({ pressed }) => [
                      styles.retagBtn,
                      active && {
                        borderColor: opt.color,
                        backgroundColor: `${opt.color}24`,
                      },
                      pressed && styles.pressedScale,
                    ]}
                  >
                    <Text
                      style={[
                        styles.retagBtnText,
                        active && { color: opt.color, fontWeight: '800' },
                      ]}
                      numberOfLines={1}
                    >
                      {opt.shortLabel}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : (
            <View style={styles.retagBar}>
              {LOCAL_RETAG_OPTIONS.map((opt) => {
                const active = activeLocalDec === opt.decision;
                return (
                  <Pressable
                    key={opt.decision}
                    onPress={() =>
                      handleApplyRetag({
                        kind: 'local_decision',
                        decision: opt.decision,
                      })
                    }
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={`改标为 ${opt.label}`}
                    style={({ pressed }) => [
                      styles.retagBtn,
                      active && {
                        borderColor: opt.color,
                        backgroundColor: `${opt.color}24`,
                      },
                      pressed && styles.pressedScale,
                    ]}
                  >
                    <Ionicons
                      name={opt.icon}
                      size={14}
                      color={active ? opt.color : AppTheme.textSecondary}
                    />
                    <Text
                      style={[
                        styles.retagBtnText,
                        active && { color: opt.color, fontWeight: '800' },
                      ]}
                      numberOfLines={1}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          <View style={styles.bottomActions}>
            <Pressable
              onPress={() => stepTo(-1)}
              disabled={currentIndex <= 0}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="上一张"
              style={({ pressed }) => [
                styles.navBtn,
                currentIndex <= 0 && styles.disabled,
                pressed && styles.pressed,
              ]}
            >
              <Ionicons name="chevron-back" size={16} color={AppTheme.textPrimary} />
              <Text style={styles.navBtnText}>上一张</Text>
            </Pressable>

            {onUndo && undoCount > 0 ? (
              <Pressable
                onPress={onUndo}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="撤销上一步改标"
                style={({ pressed }) => [styles.undoBtn, pressed && styles.pressed]}
              >
                <Ionicons name="arrow-undo" size={14} color={AppTheme.accentWarm} />
                <Text style={styles.undoBtnText}>撤销</Text>
              </Pressable>
            ) : onJumpToDeck ? (
              <Pressable
                onPress={() => {
                  onJumpToDeck(effectiveEntry.assetId);
                  onClose(effectiveEntry.assetId);
                }}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="在主审片台中定位此张"
                style={({ pressed }) => [styles.jumpBtn, pressed && styles.pressed]}
              >
                <Ionicons name="locate-outline" size={14} color={AppTheme.accent} />
                <Text style={styles.jumpBtnText}>去主舞台</Text>
              </Pressable>
            ) : (
              <View style={styles.flexSpacer} />
            )}

            <Pressable
              onPress={() => stepTo(1)}
              disabled={currentIndex >= sessionEntries.length - 1}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="下一张"
              style={({ pressed }) => [
                styles.navBtn,
                currentIndex >= sessionEntries.length - 1 && styles.disabled,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.navBtnText}>下一张</Text>
              <Ionicons name="chevron-forward" size={16} color={AppTheme.textPrimary} />
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: DesignTokens.surface.darkroom,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: DesignTokens.radius.md,
    backgroundColor: DesignTokens.interactive.secondaryBg,
    borderWidth: 1,
    borderColor: DesignTokens.interactive.secondaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topCenter: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  topTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  topSub: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  modePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 30,
    paddingHorizontal: 10,
    borderRadius: DesignTokens.radius.pill,
    borderWidth: 1,
    borderColor: DesignTokens.interactive.pillIdleBorder,
    backgroundColor: DesignTokens.interactive.pillIdleBg,
  },
  modePillActive: {
    backgroundColor: AppTheme.accentWarm,
    borderColor: AppTheme.accentWarm,
  },
  modePillText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  stage: {
    flex: 1,
    marginHorizontal: 4,
    position: 'relative',
    justifyContent: 'center',
    alignItems: 'center',
    overflow: 'hidden',
  },
  imageWrap: {
    width: '100%',
    height: '100%',
  },
  image: {
    width: '100%',
    height: '100%',
  },
  edgeLeft: {
    position: 'absolute',
    left: 0,
    top: '20%',
    bottom: '20%',
    width: '18%',
  },
  edgeRight: {
    position: 'absolute',
    right: 0,
    top: '20%',
    bottom: '20%',
    width: '18%',
  },
  videoTag: {
    position: 'absolute',
    bottom: 12,
    alignSelf: 'center',
  },
  toastWrap: {
    position: 'absolute',
    top: 14,
    alignSelf: 'center',
  },
  toastPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: 'rgba(15, 17, 23, 0.92)',
    borderWidth: 1,
    borderColor: 'rgba(74, 222, 128, 0.4)',
  },
  toastText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  footer: {
    paddingHorizontal: 14,
    paddingTop: 10,
    gap: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: DesignTokens.border.subtle,
    backgroundColor: DesignTokens.surface.canvas,
  },
  metaLineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  metaLineText: {
    flex: 1,
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  miniIconBtn: {
    width: 30,
    height: 30,
    borderRadius: DesignTokens.radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: DesignTokens.interactive.secondaryBg,
    borderWidth: 1,
    borderColor: DesignTokens.interactive.secondaryBorder,
  },
  retagBar: {
    flexDirection: 'row',
    gap: 6,
  },
  retagBtn: {
    flex: 1,
    minHeight: 42,
    borderRadius: DesignTokens.radius.lg,
    borderWidth: 1,
    borderColor: DesignTokens.interactive.secondaryBorder,
    backgroundColor: DesignTokens.interactive.secondaryBg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 4,
  },
  retagBtnText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  bottomActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  navBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    minHeight: 38,
    paddingHorizontal: 14,
    borderRadius: DesignTokens.radius.md,
    backgroundColor: DesignTokens.interactive.secondaryBg,
    borderWidth: 1,
    borderColor: DesignTokens.interactive.secondaryBorder,
  },
  navBtnText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  undoBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 38,
    paddingHorizontal: 14,
    borderRadius: DesignTokens.radius.pill,
    borderWidth: 1,
    borderColor: 'rgba(255, 179, 71, 0.45)',
    backgroundColor: 'rgba(255, 179, 71, 0.14)',
  },
  undoBtnText: {
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '700',
  },
  jumpBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 38,
    paddingHorizontal: 14,
    borderRadius: DesignTokens.radius.pill,
    borderWidth: 1,
    borderColor: 'rgba(77, 163, 255, 0.42)',
    backgroundColor: 'rgba(77, 163, 255, 0.12)',
  },
  jumpBtnText: {
    color: AppTheme.accent,
    fontSize: 12,
    fontWeight: '700',
  },
  flexSpacer: {
    flex: 1,
  },
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
  },
  pressedScale: {
    opacity: DesignTokens.interactive.pressedOpacity,
    transform: [{ scale: 0.96 }],
  },
  disabled: {
    opacity: 0.35,
  },
});
