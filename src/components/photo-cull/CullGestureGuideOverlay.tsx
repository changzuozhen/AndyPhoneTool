/**
 * 选片滑卡台手势与验脸交互蓝图浮层：
 * - 按真实热区比例（左 26% | 中 48% | 右 26%，验脸模式下左右再按 50% / 50% 上下切分）
 *   直观呈现「验脸连拍模式」与「1x 滑卡快筛」两套操作空间；
 * - 文案与热区语义完全由 `buildGestureGuideContentModel` 驱动，UI 仅负责暗房视觉与切换交互。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React, { useEffect, useMemo, useState } from 'react';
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
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppTheme } from '@/constants/theme';
import {
  buildCullKeyboardShortcutsModel,
  buildGestureGuideContentModel,
  type CullShortcutScope,
  type GestureGuideTab,
  type GuideEdgeZoneSpec,
} from '@/lib/photo-cull/gestureGuideModel';
import type { CullGestureMode } from '@/lib/photo-cull/types';

export interface CullGestureGuideOverlayProps {
  visible: boolean;
  initialTab?: GestureGuideTab;
  gestureMode: CullGestureMode;
  isNasMode: boolean;
  faceCount?: number;
  autoTriggered?: boolean;
  onClose: () => void;
}

const TAB_ITEMS: ReadonlyArray<{ id: GestureGuideTab; label: string }> = [
  { id: 'face_inspect', label: '🙂 验脸连拍模式' },
  { id: 'manual_zoom', label: '🔍 缩放同位对比' },
  { id: 'deck_1x', label: '🖐️ 1x 滑卡快筛' },
];

const SHORTCUT_SCOPE_TABS: ReadonlyArray<{ id: CullShortcutScope; label: string }> = [
  { id: 'deck', label: '主舞台' },
  { id: 'audit', label: '连续核对' },
  { id: 'compare', label: '初筛对比' },
];

export function CullGestureGuideOverlay({
  visible,
  initialTab,
  gestureMode,
  isNasMode,
  faceCount,
  autoTriggered = false,
  onClose,
}: CullGestureGuideOverlayProps): React.JSX.Element | null {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [tab, setTab] = useState<GestureGuideTab>(initialTab ?? 'face_inspect');
  const [shortcutsExpanded, setShortcutsExpanded] = useState<boolean>(
    Platform.OS === 'web' || width >= 700,
  );
  const [shortcutScope, setShortcutScope] = useState<CullShortcutScope>('deck');

  useEffect(() => {
    if (visible) {
      setTab(initialTab ?? 'face_inspect');
      setShortcutsExpanded(Platform.OS === 'web' || width >= 700);
    }
  }, [visible, initialTab, width]);

  useEffect(() => {
    if (!visible || Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'Escape' || event.key === '?') {
        event.preventDefault();
        event.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, [onClose, visible]);

  const shortcutsModel = useMemo(
    () =>
      buildCullKeyboardShortcutsModel({
        gestureMode,
        isNasMode,
        scope: shortcutScope,
      }),
    [gestureMode, isNasMode, shortcutScope],
  );

  const model = useMemo(
    () =>
      buildGestureGuideContentModel({
        tab,
        gestureMode,
        isNasMode,
        faceCount,
      }),
    [tab, gestureMode, isNasMode, faceCount],
  );

  const zonesById = useMemo(() => {
    const map: Partial<Record<GuideEdgeZoneSpec['id'], GuideEdgeZoneSpec>> = {};
    for (const zone of model.edgeZones) {
      map[zone.id] = zone;
    }
    return map;
  }, [model.edgeZones]);

  if (!visible) {
    return null;
  }

  const cardWidth = Math.min(540, Math.max(280, width - 24));
  const cardMaxHeight = Math.max(360, height - insets.top - insets.bottom - 24);
  const upperRatio = Math.max(20, Math.min(80, model.splitYPercent));
  const lowerRatio = Math.max(20, 100 - upperRatio);
  const isFaceTab = model.activeTab === 'face_inspect';
  const isManualZoomTab = model.activeTab === 'manual_zoom';
  const hasFaceEdgeZone = isFaceTab && model.edgeZones.some((z) => z.tone === 'face');

  const handleSelectTab = (nextTab: GestureGuideTab) => {
    if (nextTab === tab) return;
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    setTab(nextTab);
  };

  const handleClose = () => {
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    onClose();
  };

  const renderEdgeZoneCell = (
    zone: GuideEdgeZoneSpec | undefined,
    fallbackTitle: string,
    fallbackSubtitle: string,
    fallbackTone: GuideEdgeZoneSpec['tone'],
    flexWeight: number,
    options?: {
      fullHeight?: boolean;
      align?: 'left' | 'right';
    },
  ) => {
    const tone = zone?.tone ?? fallbackTone;
    const isFaceTone = tone === 'face';
    const isDeckEdge = Boolean(options?.fullHeight);
    const title = zone?.title ?? fallbackTitle;
    const subtitle = zone?.subtitle ?? fallbackSubtitle;

    return (
      <View
        style={[
          styles.edgeCell,
          { flex: flexWeight },
          isFaceTone ? styles.edgeCellFace : isDeckEdge ? styles.edgeCellDeck : styles.edgeCellPhoto,
        ]}
      >
        <View
          style={[
            styles.edgeIconBadge,
            isFaceTone
              ? styles.edgeIconBadgeFace
              : isDeckEdge
                ? styles.edgeIconBadgeDeck
                : styles.edgeIconBadgePhoto,
          ]}
        >
          <Ionicons
            name={
              isFaceTone
                ? 'person'
                : isDeckEdge
                  ? options?.align === 'left'
                    ? 'chevron-back'
                    : 'chevron-forward'
                  : 'images-outline'
            }
            size={13}
            color={isFaceTone ? AppTheme.accent : AppTheme.accentWarm}
          />
        </View>
        <Text
          style={[
            styles.edgeTitle,
            isFaceTone ? styles.edgeTitleFace : styles.edgeTitlePhoto,
          ]}
        >
          {title}
        </Text>
        <Text style={styles.edgeSubtitle}>{subtitle}</Text>
      </View>
    );
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={handleClose}
    >
      <View
        style={[
          styles.backdrop,
          {
            paddingTop: Math.max(insets.top + 12, 20),
            paddingBottom: Math.max(insets.bottom + 12, 20),
          },
        ]}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={handleClose}
          accessible={false}
        />

        <View style={[styles.card, { width: cardWidth, maxHeight: cardMaxHeight }]}>
          <View style={styles.header}>
            <View style={styles.headerTitleGroup}>
              <View style={styles.headerIconBox}>
                <Ionicons name="hand-left-outline" size={16} color={AppTheme.accent} />
              </View>
              <Text style={styles.title} numberOfLines={1}>
                手势与验脸指南
              </Text>
            </View>
            <Pressable
              onPress={handleClose}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="关闭手势与验脸指南"
              style={({ pressed }) => [
                styles.closeButton,
                pressed && styles.pressedFade,
              ]}
            >
              <Ionicons name="close" size={18} color={AppTheme.textPrimary} />
            </Pressable>
          </View>

          <View style={styles.segmentedTrack} accessibilityRole="tablist">
            {TAB_ITEMS.map((item) => {
              const active = tab === item.id;
              return (
                <Pressable
                  key={item.id}
                  onPress={() => handleSelectTab(item.id)}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  style={({ pressed }) => [
                    styles.segmentedTab,
                    active && styles.segmentedTabActive,
                    pressed && !active && styles.pressedFade,
                  ]}
                >
                  <Text
                    style={[
                      styles.segmentedTabText,
                      active && styles.segmentedTabTextActive,
                    ]}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.78}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.scrollContent}
            bounces={false}
          >
            <View style={styles.copyBlock}>
              <Text style={styles.headline}>{model.headline}</Text>
              <Text style={styles.summary}>{model.summary}</Text>
            </View>

            <View style={styles.blueprintSection}>
              <View style={styles.ratioRuler}>
                <Text style={[styles.ratioLabel, { flex: model.edgeRatioPercent }]}>
                  左 {model.edgeRatioPercent}%
                </Text>
                <Text style={[styles.ratioLabelCenter, { flex: model.centerRatioPercent }]}>
                  中央 {model.centerRatioPercent}%
                </Text>
                <Text style={[styles.ratioLabel, { flex: model.edgeRatioPercent }]}>
                  右 {model.edgeRatioPercent}%
                </Text>
              </View>

              <View
                style={[
                  styles.blueprintFrame,
                  isFaceTab ? styles.blueprintFrameFace : styles.blueprintFrameDeck,
                ]}
              >
                {isFaceTab ? (
                  <View style={[styles.edgeColumn, { flex: model.edgeRatioPercent }]}>
                    {renderEdgeZoneCell(
                      zonesById.upper_left,
                      '👤 上一人脸',
                      '切到前一张脸',
                      'face',
                      upperRatio,
                    )}
                    <View style={styles.horizontalDashedDivider} />
                    {renderEdgeZoneCell(
                      zonesById.lower_left,
                      '🖼️ 上一张',
                      '保持追焦',
                      'photo',
                      lowerRatio,
                    )}
                  </View>
                ) : (
                  <View style={[styles.edgeColumn, { flex: model.edgeRatioPercent }]}>
                    {renderEdgeZoneCell(
                      zonesById.full_left,
                      '← 上一张',
                      '点按回退',
                      'photo',
                      100,
                      { fullHeight: true, align: 'left' },
                    )}
                  </View>
                )}

                <View style={[styles.centerStage, { flex: model.centerRatioPercent }]}>
                  <Text style={styles.centerStageBadge}>
                    {isFaceTab
                      ? '中心操作区'
                      : isManualZoomTab
                        ? '同位放大操作区'
                        : '滑动 / 验脸区'}
                  </Text>
                  <View style={styles.centerTipsList}>
                    {model.centerTips.map((tip, index) => (
                      <View key={`${tip.title}-${index}`} style={styles.centerTipItem}>
                        <Text style={styles.centerTipIcon}>{tip.icon}</Text>
                        <View style={styles.centerTipCopy}>
                          <Text style={styles.centerTipTitle}>{tip.title}</Text>
                          <Text style={styles.centerTipDetail}>{tip.detail}</Text>
                        </View>
                      </View>
                    ))}
                  </View>
                </View>

                {isFaceTab ? (
                  <View style={[styles.edgeColumn, { flex: model.edgeRatioPercent }]}>
                    {renderEdgeZoneCell(
                      zonesById.upper_right,
                      '👤 下一人脸',
                      '切到后一张脸',
                      'face',
                      upperRatio,
                    )}
                    <View style={styles.horizontalDashedDivider} />
                    {renderEdgeZoneCell(
                      zonesById.lower_right,
                      '🖼️ 下一张',
                      '保持追焦',
                      'photo',
                      lowerRatio,
                    )}
                  </View>
                ) : (
                  <View style={[styles.edgeColumn, { flex: model.edgeRatioPercent }]}>
                    {renderEdgeZoneCell(
                      zonesById.full_right,
                      '→ 下一张',
                      '点按跳过',
                      'photo',
                      100,
                      { fullHeight: true, align: 'right' },
                    )}
                  </View>
                )}
              </View>

              {isFaceTab ? (
                <View style={styles.legendRow}>
                  {hasFaceEdgeZone ? (
                    <View style={styles.legendItem}>
                      <View style={[styles.legendDot, styles.legendDotFace]} />
                      <Text style={styles.legendText}>蓝区：上/下一人脸</Text>
                    </View>
                  ) : null}
                  <View style={styles.legendItem}>
                    <View style={[styles.legendDot, styles.legendDotPhoto]} />
                    <Text style={styles.legendText}>
                      {hasFaceEdgeZone
                        ? '琥珀区：上/下一张 · 保持追焦'
                        : '单人验脸：两侧整列切图 · 保持追焦'}
                    </Text>
                  </View>
                  {hasFaceEdgeZone ? (
                    <Text style={styles.legendSplitNote}>
                      上下 {model.splitYPercent}% / {100 - model.splitYPercent}%
                    </Text>
                  ) : null}
                </View>
              ) : isManualZoomTab ? (
                <View style={styles.legendRow}>
                  <View style={styles.legendItem}>
                    <View style={[styles.legendDot, styles.legendDotPhoto]} />
                    <Text style={styles.legendText}>两侧 26% 整边 0ms 切图 · 同位保持</Text>
                  </View>
                </View>
              ) : (
                <View style={styles.legendRow}>
                  <View style={styles.legendItem}>
                    <View style={[styles.legendDot, styles.legendDotPhoto]} />
                    <Text style={styles.legendText}>两侧 26% 整列点击快速翻页</Text>
                  </View>
                </View>
              )}
            </View>

            {/* 外接键盘 / 桌面端快捷键速查 */}
            <View style={styles.shortcutsCard}>
              <Pressable
                onPress={() => {
                  if (Platform.OS !== 'web') {
                    void Haptics.selectionAsync();
                  }
                  setShortcutsExpanded((prev) => !prev);
                }}
                accessibilityRole="button"
                accessibilityState={{ expanded: shortcutsExpanded }}
                accessibilityLabel="外接键盘与桌面快捷键速查"
                style={({ pressed }) => [
                  styles.shortcutsHeader,
                  pressed && styles.pressedFade,
                ]}
              >
                <View style={styles.shortcutsHeaderLeft}>
                  <Ionicons name="keypad-outline" size={14} color={AppTheme.accent} />
                  <Text style={styles.shortcutsTitle}>外接键盘 / 桌面快捷键速查</Text>
                </View>
                <Ionicons
                  name={shortcutsExpanded ? 'chevron-up' : 'chevron-down'}
                  size={15}
                  color={AppTheme.textSecondary}
                />
              </Pressable>

              {shortcutsExpanded ? (
                <View style={styles.shortcutsBody}>
                  <View style={styles.shortcutScopeRow}>
                    {SHORTCUT_SCOPE_TABS.map((sc) => {
                      const active = shortcutScope === sc.id;
                      return (
                        <Pressable
                          key={sc.id}
                          onPress={() => setShortcutScope(sc.id)}
                          accessibilityRole="tab"
                          accessibilityState={{ selected: active }}
                          style={[
                            styles.shortcutScopeChip,
                            active && styles.shortcutScopeChipActive,
                          ]}
                        >
                          <Text
                            style={[
                              styles.shortcutScopeChipText,
                              active && styles.shortcutScopeChipTextActive,
                            ]}
                          >
                            {sc.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  <View style={styles.shortcutList}>
                    {shortcutsModel.items.map((item) => (
                      <View key={`${shortcutsModel.scope}-${item.keys}`} style={styles.shortcutRow}>
                        <View style={styles.shortcutKeyBadge}>
                          <Text style={styles.shortcutKeyText}>{item.keys}</Text>
                        </View>
                        <Text style={styles.shortcutActionText} numberOfLines={2}>
                          {item.action}
                        </Text>
                      </View>
                    ))}
                  </View>
                </View>
              ) : null}
            </View>
          </ScrollView>

          <View style={styles.footer}>
            {autoTriggered ? (
              <Text style={styles.autoNote}>
                后续随时可在右上「显示与布局」→「手势说明 (?)」重新查看
              </Text>
            ) : null}
            <Pressable
              onPress={handleClose}
              accessibilityRole="button"
              accessibilityLabel="知道了，关闭指南"
              style={({ pressed }) => [
                styles.primaryButton,
                pressed && styles.primaryButtonPressed,
              ]}
            >
              <Text style={styles.primaryButtonText}>知道了</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: AppTheme.overlayScrim,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  card: {
    backgroundColor: AppTheme.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: AppTheme.border,
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 14,
    gap: 12,
    shadowColor: '#000',
    shadowOpacity: 0.48,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 10 },
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  headerTitleGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  headerIconBox: {
    width: 28,
    height: 28,
    borderRadius: 9,
    backgroundColor: 'rgba(77, 163, 255, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(77, 163, 255, 0.36)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '800',
  },
  closeButton: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentedTrack: {
    flexDirection: 'row',
    backgroundColor: AppTheme.background,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 3,
    gap: 4,
  },
  segmentedTab: {
    flex: 1,
    minHeight: 36,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  segmentedTabActive: {
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: 'rgba(77, 163, 255, 0.45)',
  },
  segmentedTabText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  segmentedTabTextActive: {
    color: AppTheme.textPrimary,
  },
  scrollContent: {
    gap: 12,
    paddingBottom: 2,
  },
  copyBlock: {
    gap: 4,
  },
  headline: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '800',
    lineHeight: 20,
  },
  summary: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 18,
  },
  blueprintSection: {
    gap: 8,
  },
  ratioRuler: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 2,
  },
  ratioLabel: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '700',
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  ratioLabelCenter: {
    color: AppTheme.textPrimary,
    fontSize: 10,
    fontWeight: '800',
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  blueprintFrame: {
    flexDirection: 'row',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
    overflow: 'hidden',
  },
  blueprintFrameFace: {
    minHeight: 228,
  },
  blueprintFrameDeck: {
    minHeight: 212,
  },
  edgeColumn: {
    flexDirection: 'column',
  },
  edgeCell: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
    paddingVertical: 10,
    gap: 4,
  },
  edgeCellFace: {
    backgroundColor: 'rgba(77, 163, 255, 0.13)',
  },
  edgeCellPhoto: {
    backgroundColor: 'rgba(255, 179, 71, 0.13)',
  },
  edgeCellDeck: {
    backgroundColor: 'rgba(255, 179, 71, 0.08)',
  },
  edgeIconBadge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  edgeIconBadgeFace: {
    backgroundColor: 'rgba(77, 163, 255, 0.18)',
    borderColor: 'rgba(77, 163, 255, 0.5)',
  },
  edgeIconBadgePhoto: {
    backgroundColor: 'rgba(255, 179, 71, 0.18)',
    borderColor: 'rgba(255, 179, 71, 0.5)',
  },
  edgeIconBadgeDeck: {
    backgroundColor: AppTheme.surfaceElevated,
    borderColor: 'rgba(255, 179, 71, 0.36)',
  },
  edgeTitle: {
    fontSize: 11,
    fontWeight: '800',
    textAlign: 'center',
    lineHeight: 14,
  },
  edgeTitleFace: {
    color: AppTheme.accent,
  },
  edgeTitlePhoto: {
    color: AppTheme.accentWarm,
  },
  edgeSubtitle: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    lineHeight: 13,
    textAlign: 'center',
  },
  horizontalDashedDivider: {
    height: 1,
    borderTopWidth: 1,
    borderStyle: 'dashed',
    borderColor: 'rgba(255, 255, 255, 0.34)',
  },
  centerStage: {
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderStyle: 'dashed',
    borderColor: 'rgba(255, 255, 255, 0.24)',
    paddingHorizontal: 9,
    paddingVertical: 10,
    justifyContent: 'center',
    gap: 8,
    backgroundColor: 'rgba(36, 40, 51, 0.42)',
  },
  centerStageBadge: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '700',
    textAlign: 'center',
    letterSpacing: 0.3,
  },
  centerTipsList: {
    gap: 8,
  },
  centerTipItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
  },
  centerTipIcon: {
    fontSize: 13,
    lineHeight: 17,
    width: 18,
    textAlign: 'center',
  },
  centerTipCopy: {
    flex: 1,
    gap: 1,
  },
  centerTipTitle: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '800',
    lineHeight: 15,
  },
  centerTipDetail: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    lineHeight: 14,
  },
  legendRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 2,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  legendDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  legendDotFace: {
    backgroundColor: AppTheme.accent,
  },
  legendDotPhoto: {
    backgroundColor: AppTheme.accentWarm,
  },
  legendText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  legendSplitNote: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '700',
    marginLeft: 'auto',
    fontVariant: ['tabular-nums'],
  },
  footer: {
    gap: 8,
  },
  autoNote: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    textAlign: 'center',
    fontWeight: '600',
  },
  primaryButton: {
    minHeight: 46,
    borderRadius: 12,
    backgroundColor: AppTheme.accent,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  primaryButtonPressed: {
    opacity: 0.86,
  },
  primaryButtonText: {
    color: '#090D14',
    fontSize: 15,
    fontWeight: '800',
  },
  pressedFade: {
    opacity: 0.72,
  },
  shortcutsCard: {
    borderRadius: 13,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
    overflow: 'hidden',
  },
  shortcutsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 11,
    paddingVertical: 9,
    gap: 8,
  },
  shortcutsHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  shortcutsTitle: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  shortcutsBody: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: AppTheme.border,
    paddingHorizontal: 11,
    paddingTop: 8,
    paddingBottom: 10,
    gap: 8,
  },
  shortcutScopeRow: {
    flexDirection: 'row',
    gap: 6,
  },
  shortcutScopeChip: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  shortcutScopeChipActive: {
    backgroundColor: 'rgba(77, 163, 255, 0.16)',
    borderColor: 'rgba(77, 163, 255, 0.5)',
  },
  shortcutScopeChipText: {
    color: AppTheme.textSecondary,
    fontSize: 10.5,
    fontWeight: '700',
  },
  shortcutScopeChipTextActive: {
    color: AppTheme.accent,
  },
  shortcutList: {
    gap: 6,
  },
  shortcutRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  shortcutKeyBadge: {
    minWidth: 54,
    paddingHorizontal: 7,
    paddingVertical: 2.5,
    borderRadius: 6,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.border,
    alignItems: 'center',
  },
  shortcutKeyText: {
    color: AppTheme.accentWarm,
    fontSize: 10.5,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  shortcutActionText: {
    flex: 1,
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 15,
  },
});
