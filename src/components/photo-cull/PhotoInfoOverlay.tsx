/**
 * 暗房拍摄参数与 EXIF 详情弹窗 + 可常驻的 1 行极简 HUD 参数条：
 * - `PhotoInfoOverlay`: 顶部文件名/格式徽章/常驻开关/关闭；4 格等宽曝光 HUD；
 *   光影时段与慢快门/高感诊断提示；机身/镜头；拍摄时间；GPS 坐标复制与地图跳转；
 *   分辨率/像素/比例/方向/体积与 RAW+JPG 侧车清单。
 * - `PinnedExifHudStrip`: 单行半透明暗房参数条，展示 `compactHudLine`，点击打开完整面板。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import * as Linking from 'expo-linking';
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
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

import { AppTheme, Primitives } from '@/constants/theme';
import type { NormalizedPhotoMetadata } from '@/lib/photo-cull/photoMetadata';
import {
  computeCalendarElapsed,
  formatAnchorDateTimeDisplay,
  formatTimeAnchorDetail,
  type TimeAnchor,
  type TimeAnchorOverYearMode,
} from '@/lib/photo-cull/timeAnchorModel';
import type { CullAsset } from '@/lib/photo-cull/types';

export interface PhotoInfoOverlayProps {
  visible: boolean;
  asset: CullAsset | null;
  metadata: NormalizedPhotoMetadata | null;
  loading?: boolean;
  hudPinned?: boolean;
  onToggleHudPin?: () => void;
  timeAnchor?: TimeAnchor | null;
  timeAnchorOverYearMode?: TimeAnchorOverYearMode;
  onAddTimeAnchorFromPhoto?: (timestampMs: number, tzOffset?: string) => void;
  onEditTimeAnchor?: (anchor: TimeAnchor) => void;
  onClose: () => void;
}

export interface PinnedExifHudStripProps {
  metadata: NormalizedPhotoMetadata | null;
  loading?: boolean;
  onPress: () => void;
}

const MONO_FONT = Platform.select({
  ios: 'Menlo',
  android: 'monospace',
  default: 'monospace',
});

export function PinnedExifHudStrip({
  metadata,
  loading = false,
  onPress,
}: PinnedExifHudStripProps) {
  const showSkeleton = loading && !metadata;
  return (
    <Pressable
      onPress={() => {
        if (Platform.OS !== 'web') {
          void Haptics.selectionAsync();
        }
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={
        metadata ? `拍摄参数：${metadata.compactHudLine}，点按查看完整信息` : '点按查看拍摄参数与 EXIF'
      }
      style={({ pressed }) => [styles.hudStrip, pressed && styles.hudStripPressed]}
    >
      <Ionicons name="aperture-outline" size={13} color={AppTheme.accent} />
      {showSkeleton ? (
        <View style={styles.hudSkeletonRow}>
          <View style={[styles.hudSkeletonBar, { width: '58%' }]} />
          <ActivityIndicator size="small" color={AppTheme.textSecondary} />
        </View>
      ) : (
        <Text style={styles.hudStripText} numberOfLines={1} ellipsizeMode="tail">
          {metadata?.compactHudLine || '暂无拍摄参数'}
        </Text>
      )}
      {loading && metadata ? (
        <ActivityIndicator size="small" color={AppTheme.accent} style={styles.hudMiniSpinner} />
      ) : (
        <Ionicons name="chevron-forward" size={13} color={AppTheme.textSecondary} />
      )}
    </Pressable>
  );
}

export function PhotoInfoOverlay({
  visible,
  asset,
  metadata,
  loading = false,
  hudPinned = false,
  onToggleHudPin,
  timeAnchor = null,
  timeAnchorOverYearMode = 'years_months_days',
  onAddTimeAnchorFromPhoto,
  onEditTimeAnchor,
  onClose,
}: PhotoInfoOverlayProps) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [copiedCoords, setCopiedCoords] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!visible) {
      setCopiedCoords(false);
    }
  }, [visible, asset?.id]);

  if (!visible || !asset) return null;

  const cardWidth = Math.min(540, Math.max(280, width - 24));
  const cardMaxHeight = Math.max(360, height - Math.max(insets.top, 20) - Math.max(insets.bottom, 20) - 24);
  const meta = metadata;

  const handleCopyCoords = async () => {
    const target = meta?.location.decimalDisplay;
    if (!target) return;
    try {
      await Clipboard.setStringAsync(target);
      if (Platform.OS !== 'web') {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
      setCopiedCoords(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedCoords(false), 1800);
    } catch {
      // 忽略剪贴板权限异常
    }
  };

  const handleOpenMap = async () => {
    if (!meta?.location.hasCoordinates) return;
    const primaryUrl =
      Platform.OS === 'ios'
        ? meta.location.appleMapsUrl || meta.location.webMapUrl
        : Platform.OS === 'android'
          ? meta.location.androidGeoUrl || meta.location.webMapUrl
          : meta.location.webMapUrl || meta.location.appleMapsUrl;
    if (!primaryUrl) return;
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync();
    }
    try {
      await Linking.openURL(primaryUrl);
    } catch {
      if (meta.location.webMapUrl && meta.location.webMapUrl !== primaryUrl) {
        try {
          await Linking.openURL(meta.location.webMapUrl);
        } catch {
          // 忽略无可用地图应用的异常
        }
      }
    }
  };

  const secondaryExposureTags: string[] = [];
  if (meta?.exposure.flashLabel) secondaryExposureTags.push(meta.exposure.flashLabel);
  if (meta?.exposure.meteringLabel) secondaryExposureTags.push(meta.exposure.meteringLabel);
  if (meta?.exposure.whiteBalanceLabel) secondaryExposureTags.push(meta.exposure.whiteBalanceLabel);
  if (meta?.exposure.colorSpaceLabel) secondaryExposureTags.push(meta.exposure.colorSpaceLabel);

  const hasDiagnostics = Boolean(
    meta?.diagnostics.lightPeriodLabel ||
      meta?.diagnostics.slowShutterWarning ||
      meta?.diagnostics.highIsoWarning,
  );
  const showLocationCard = Boolean(
    meta && (meta.location.hasCoordinates || meta.location.placeDisplay),
  );

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View
        style={[
          styles.backdrop,
          {
            paddingTop: Math.max(insets.top, 16),
            paddingBottom: Math.max(insets.bottom, 16),
          },
        ]}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="关闭详情" />

        <View style={[styles.sheet, { width: cardWidth, maxHeight: cardMaxHeight }]}>
          {/* 顶部栏 */}
          <View style={styles.header}>
            <View style={styles.titleBlock}>
              <View style={styles.titleLine}>
                <Text style={styles.filename} numberOfLines={1} ellipsizeMode="middle">
                  {asset.filename}
                </Text>
                {meta?.specs.formatBadge ? (
                  <View style={styles.formatBadge}>
                    <Text style={styles.formatBadgeText}>{meta.specs.formatBadge}</Text>
                  </View>
                ) : null}
              </View>
              {loading ? (
                <View style={styles.loadingRow}>
                  <ActivityIndicator size="small" color={AppTheme.accent} />
                  <Text style={styles.loadingText}>正在读取完整 EXIF / GPS…</Text>
                </View>
              ) : asset.subtitle ? (
                <Text style={styles.subtitle} numberOfLines={1}>
                  {asset.subtitle}
                </Text>
              ) : null}
            </View>

            <View style={styles.headerActions}>
              {onToggleHudPin && (
                <Pressable
                  onPress={() => {
                    if (Platform.OS !== 'web') {
                      void Haptics.selectionAsync();
                    }
                    onToggleHudPin();
                  }}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: hudPinned }}
                  accessibilityLabel={hudPinned ? '取消常驻参数条' : '常驻参数条'}
                  style={({ pressed }) => [
                    styles.pinBtn,
                    hudPinned && styles.pinBtnActive,
                    pressed && { opacity: 0.78 },
                  ]}
                >
                  <Ionicons
                    name={hudPinned ? 'pin' : 'pin-outline'}
                    size={13}
                    color={hudPinned ? '#090D14' : AppTheme.textPrimary}
                  />
                  <Text style={[styles.pinBtnText, hudPinned && styles.pinBtnTextActive]}>
                    {hudPinned ? '已常驻' : '常驻参数条'}
                  </Text>
                </Pressable>
              )}

              <Pressable
                onPress={onClose}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="关闭信息面板"
                style={({ pressed }) => [styles.closeBtn, pressed && { opacity: 0.75 }]}
              >
                <Ionicons name="close" size={18} color={AppTheme.textPrimary} />
              </Pressable>
            </View>
          </View>

          <ScrollView
            style={styles.scrollArea}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
          >
            {/* 4 格等宽曝光 HUD */}
            <View style={styles.hudGrid}>
              <ExposureCell
                label="焦段"
                value={meta?.exposure.focalDisplay || '—'}
                sub={meta?.exposure.focalCategoryLabel}
              />
              <ExposureCell label="光圈" value={meta?.exposure.apertureDisplay || '—'} />
              <ExposureCell
                label="快门"
                value={meta?.exposure.shutterDisplay || '—'}
                warn={meta?.diagnostics.slowShutterWarning ? 'amber' : false}
              />
              <ExposureCell
                label="ISO / EV"
                value={meta?.exposure.isoDisplay || '—'}
                sub={meta?.exposure.evDisplay}
                warn={meta?.diagnostics.highIsoWarning ? 'danger' : false}
              />
            </View>

            {secondaryExposureTags.length > 0 && (
              <View style={styles.tagWrap}>
                {secondaryExposureTags.map((tag) => (
                  <View key={tag} style={styles.metaChip}>
                    <Text style={styles.metaChipText}>{tag}</Text>
                  </View>
                ))}
              </View>
            )}

            {/* 光影时段与诊断警示 */}
            {hasDiagnostics && meta && (
              <View style={styles.diagnosticsBox}>
                {meta.diagnostics.lightPeriodLabel ? (
                  <View style={styles.lightPeriodPill}>
                    <Text style={styles.lightPeriodText}>{meta.diagnostics.lightPeriodLabel}</Text>
                  </View>
                ) : null}
                {meta.diagnostics.slowShutterWarning ? (
                  <View style={styles.warningPill}>
                    <Ionicons name="warning-outline" size={13} color={AppTheme.accentWarm} />
                    <Text style={styles.warningText}>{meta.diagnostics.slowShutterWarning}</Text>
                  </View>
                ) : null}
                {meta.diagnostics.highIsoWarning ? (
                  <View style={[styles.warningPill, styles.warningPillDanger]}>
                    <Ionicons name="flash-outline" size={13} color={AppTheme.danger} />
                    <Text style={[styles.warningText, { color: AppTheme.danger }]}>
                      {meta.diagnostics.highIsoWarning}
                    </Text>
                  </View>
                ) : null}
              </View>
            )}

            {/* 机身与镜头 */}
            <View style={styles.sectionCard}>
              <SectionTitle icon="camera-outline" title="机身与镜头" />
              {meta?.hasCameraExif ? (
                <View style={styles.kvList}>
                  {meta.camera.cameraDisplay ? (
                    <InfoRow label="机身" value={meta.camera.cameraDisplay} />
                  ) : null}
                  {meta.camera.lensModel ? (
                    <InfoRow label="镜头" value={meta.camera.lensModel} />
                  ) : null}
                  {meta.camera.software ? (
                    <InfoRow label="固件/软件" value={meta.camera.software} />
                  ) : null}
                </View>
              ) : (
                <Text style={styles.emptyNote}>
                  {asset.isScreenshot
                    ? '屏幕截图通常不包含相机拍摄 EXIF 参数'
                    : asset.mediaType === 'video'
                      ? '视频文件未返回相机静态 EXIF 参数'
                      : '当前条目未包含机身或镜头 EXIF 信息'}
                </Text>
              )}
            </View>

            {/* 拍摄时间 */}
            {meta && (
              <View style={styles.sectionCard}>
                <SectionTitle icon="time-outline" title="拍摄时间" />
                <View style={styles.timeRow}>
                  <Text style={styles.timePrimary}>{meta.captureTime.fullLocalDisplay}</Text>
                  {meta.captureTime.timezoneOffset ? (
                    <View style={styles.tzBadge}>
                      <Text style={styles.tzText}>{meta.captureTime.timezoneOffset}</Text>
                    </View>
                  ) : null}
                </View>
                <Text style={styles.timeRelative}>{meta.captureTime.relativeDisplay}</Text>
                {timeAnchor ? (() => {
                  const elapsed = computeCalendarElapsed(
                    meta.captureTime.timestampMs || asset.createdAt,
                    timeAnchor,
                  );
                  if (!elapsed) return null;
                  const detail = formatTimeAnchorDetail(
                    elapsed,
                    timeAnchor,
                    timeAnchorOverYearMode,
                  );
                  const anchorDisplay = formatAnchorDateTimeDisplay(timeAnchor);
                  return (
                    <View
                      style={[
                        styles.anchorDetailBox,
                        elapsed.isBefore && styles.anchorDetailBoxBefore,
                      ]}
                    >
                      <View style={styles.anchorDetailHeaderRow}>
                        <Text
                          style={[
                            styles.anchorDetailHeadline,
                            elapsed.isBefore && { color: AppTheme.accent },
                          ]}
                        >
                          {detail.headline}
                        </Text>
                        {onEditTimeAnchor ? (
                          <Pressable
                            onPress={() => {
                              if (Platform.OS !== 'web') void Haptics.selectionAsync();
                              onEditTimeAnchor(timeAnchor);
                            }}
                            hitSlop={6}
                            style={({ pressed }) => [
                              styles.anchorEditLink,
                              pressed && { opacity: 0.7 },
                            ]}
                          >
                            <Ionicons name="create-outline" size={12} color={AppTheme.textSecondary} />
                            <Text style={styles.anchorEditLinkText}>编辑</Text>
                          </Pressable>
                        ) : null}
                      </View>
                      <Text style={styles.anchorDetailMeta}>{detail.metaLine}</Text>
                      <Text style={styles.anchorDetailRef}>基准：{anchorDisplay.fullDisplay}</Text>
                    </View>
                  );
                })() : onAddTimeAnchorFromPhoto && (meta.captureTime.timestampMs || asset.createdAt) > 0 ? (
                  <Pressable
                    onPress={() => {
                      if (Platform.OS !== 'web') void Haptics.selectionAsync();
                      onAddTimeAnchorFromPhoto(
                        meta.captureTime.timestampMs || asset.createdAt,
                        meta.captureTime.timezoneOffset,
                      );
                    }}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.anchorQuickAddBtn,
                      pressed && { opacity: 0.75 },
                    ]}
                  >
                    <Ionicons name="add-circle-outline" size={14} color={AppTheme.accentWarm} />
                    <Text style={styles.anchorQuickAddText}>
                      添加时间基准（可预填此照片时刻）
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            )}

            {/* 地点与 GPS */}
            {showLocationCard && meta && (
              <View style={styles.sectionCard}>
                <SectionTitle icon="location-outline" title="地点与 GPS" />
                {meta.location.placeDisplay ? (
                  <Text style={styles.placeText}>{meta.location.placeDisplay}</Text>
                ) : null}
                {meta.location.hasCoordinates ? (
                  <>
                    <View style={styles.kvList}>
                      {meta.location.decimalDisplay ? (
                        <InfoRow label="十进制度" value={meta.location.decimalDisplay} mono />
                      ) : null}
                      {meta.location.dmsDisplay ? (
                        <InfoRow label="度分秒" value={meta.location.dmsDisplay} mono />
                      ) : null}
                      {meta.location.altitudeDisplay ? (
                        <InfoRow label="海拔" value={meta.location.altitudeDisplay} mono />
                      ) : null}
                    </View>
                    <View style={styles.gpsActionRow}>
                      <Pressable
                        onPress={() => void handleCopyCoords()}
                        accessibilityRole="button"
                        accessibilityLabel="复制 GPS 坐标"
                        style={({ pressed }) => [
                          styles.gpsBtn,
                          copiedCoords && styles.gpsBtnSuccess,
                          pressed && { opacity: 0.78 },
                        ]}
                      >
                        <Ionicons
                          name={copiedCoords ? 'checkmark' : 'copy-outline'}
                          size={14}
                          color={copiedCoords ? AppTheme.success : AppTheme.textPrimary}
                        />
                        <Text
                          style={[
                            styles.gpsBtnText,
                            copiedCoords && { color: AppTheme.success },
                          ]}
                        >
                          {copiedCoords ? '已复制坐标' : '复制坐标'}
                        </Text>
                      </Pressable>

                      <Pressable
                        onPress={() => void handleOpenMap()}
                        accessibilityRole="button"
                        accessibilityLabel="在地图中打开坐标"
                        style={({ pressed }) => [
                          styles.gpsBtn,
                          styles.gpsBtnPrimary,
                          pressed && { opacity: 0.8 },
                        ]}
                      >
                        <Ionicons name="map-outline" size={14} color="#090D14" />
                        <Text style={[styles.gpsBtnText, styles.gpsBtnPrimaryText]}>在地图打开</Text>
                      </Pressable>
                    </View>
                  </>
                ) : null}
              </View>
            )}

            {/* 规格与文件 */}
            {meta && (
              <View style={styles.sectionCard}>
                <SectionTitle icon="layers-outline" title="规格与文件" />
                <View style={styles.kvList}>
                  <InfoRow
                    label="分辨率"
                    value={[meta.specs.dimensionsDisplay, meta.specs.megapixelsDisplay]
                      .filter(Boolean)
                      .join(' · ')}
                    mono
                  />
                  <InfoRow
                    label="画幅/方向"
                    value={[meta.specs.aspectRatioDisplay, meta.specs.orientationLabel]
                      .filter(Boolean)
                      .join(' · ')}
                  />
                  <InfoRow label="文件体积" value={meta.specs.fileSizeDisplay} mono />
                  {meta.specs.burstDisplay ? (
                    <InfoRow label="连拍组" value={meta.specs.burstDisplay} />
                  ) : null}
                  {meta.specs.videoSpecDisplay ? (
                    <InfoRow label="视频规格" value={meta.specs.videoSpecDisplay} mono />
                  ) : null}
                </View>

                {meta.specs.sidecarFiles && meta.specs.sidecarFiles.length > 0 && (
                  <View style={styles.sidecarBlock}>
                    <Text style={styles.sidecarHeader}>
                      同组关联文件（{meta.specs.sidecarFiles.length}）
                    </Text>
                    {meta.specs.sidecarFiles.map((file) => (
                      <View key={`${file.filename}-${file.sizeDisplay}`} style={styles.sidecarRow}>
                        <Text style={styles.sidecarName} numberOfLines={1} ellipsizeMode="middle">
                          {file.filename}
                        </Text>
                        <Text style={styles.sidecarSize}>{file.sizeDisplay}</Text>
                      </View>
                    ))}
                  </View>
                )}
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function ExposureCell({
  label,
  value,
  sub,
  warn = false,
}: {
  label: string;
  value: string;
  sub?: string;
  warn?: 'amber' | 'danger' | false;
}) {
  return (
    <View
      style={[
        styles.hudCell,
        warn === 'amber' && styles.hudCellWarn,
        warn === 'danger' && styles.hudCellDanger,
      ]}
    >
      <Text style={styles.hudCellLabel}>{label}</Text>
      <Text
        style={[
          styles.hudCellValue,
          warn === 'amber' && { color: AppTheme.accentWarm },
          warn === 'danger' && { color: AppTheme.danger },
        ]}
        numberOfLines={1}
        adjustsFontSizeToFit
      >
        {value}
      </Text>
      {sub ? (
        <Text style={styles.hudCellSub} numberOfLines={1}>
          {sub}
        </Text>
      ) : null}
    </View>
  );
}

function SectionTitle({
  icon,
  title,
}: {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  title: string;
}) {
  return (
    <View style={styles.sectionTitleRow}>
      <Ionicons name={icon} size={14} color={AppTheme.accent} />
      <Text style={styles.sectionTitleText}>{title}</Text>
    </View>
  );
}

function InfoRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={[styles.infoValue, mono && styles.infoValueMono]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  hudStrip: {
    height: 30,
    borderRadius: 999,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 11,
    backgroundColor: 'rgba(10, 12, 18, 0.84)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.18)',
  },
  hudStripPressed: {
    opacity: 0.78,
    backgroundColor: 'rgba(22, 26, 36, 0.92)',
  },
  hudStripText: {
    flex: 1,
    minWidth: 0,
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '600',
    fontFamily: MONO_FONT,
    fontVariant: ['tabular-nums'],
  },
  hudSkeletonRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  hudSkeletonBar: {
    height: 8,
    borderRadius: 4,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
  },
  hudMiniSpinner: {
    transform: [{ scale: 0.72 }],
  },
  backdrop: {
    flex: 1,
    backgroundColor: AppTheme.overlayScrim,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  sheet: {
    backgroundColor: AppTheme.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: AppTheme.border,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOpacity: 0.55,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 10 },
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: AppTheme.border,
  },
  titleBlock: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  titleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  filename: {
    flexShrink: 1,
    color: AppTheme.textPrimary,
    fontSize: 15,
    fontWeight: '800',
  },
  formatBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 179, 71, 0.65)',
    backgroundColor: 'rgba(255, 179, 71, 0.14)',
  },
  formatBadgeText: {
    color: AppTheme.accentWarm,
    fontSize: 10,
    fontWeight: '800',
    fontFamily: MONO_FONT,
  },
  subtitle: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  loadingText: {
    color: AppTheme.accent,
    fontSize: 11,
    fontWeight: '600',
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pinBtn: {
    height: 32,
    borderRadius: 999,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: AppTheme.border,
  },
  pinBtnActive: {
    backgroundColor: AppTheme.accent,
    borderColor: AppTheme.accent,
  },
  pinBtnText: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '700',
  },
  pinBtnTextActive: {
    color: '#090D14',
    fontWeight: '800',
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: AppTheme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollArea: {
    flexGrow: 0,
  },
  scrollContent: {
    padding: 14,
    gap: 10,
  },
  hudGrid: {
    flexDirection: 'row',
    gap: 8,
  },
  hudCell: {
    flex: 1,
    minWidth: 0,
    backgroundColor: AppTheme.background,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
    paddingHorizontal: 8,
    paddingVertical: 10,
    alignItems: 'center',
    gap: 3,
  },
  hudCellWarn: {
    borderColor: 'rgba(255, 179, 71, 0.55)',
    backgroundColor: 'rgba(255, 179, 71, 0.08)',
  },
  hudCellDanger: {
    borderColor: 'rgba(255, 107, 107, 0.55)',
    backgroundColor: 'rgba(255, 107, 107, 0.08)',
  },
  hudCellLabel: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '700',
  },
  hudCellValue: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '800',
    fontFamily: MONO_FONT,
    fontVariant: ['tabular-nums'],
  },
  hudCellSub: {
    color: AppTheme.textSecondary,
    fontSize: 9,
    fontVariant: ['tabular-nums'],
  },
  tagWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  metaChip: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: AppTheme.border,
  },
  metaChipText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  diagnosticsBox: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  lightPeriodPill: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(77, 163, 255, 0.12)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(77, 163, 255, 0.38)',
  },
  lightPeriodText: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '700',
  },
  warningPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(255, 179, 71, 0.12)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 179, 71, 0.45)',
  },
  warningPillDanger: {
    backgroundColor: 'rgba(255, 107, 107, 0.12)',
    borderColor: 'rgba(255, 107, 107, 0.45)',
  },
  warningText: {
    color: AppTheme.accentWarm,
    fontSize: 11,
    fontWeight: '700',
  },
  sectionCard: {
    backgroundColor: AppTheme.surfaceElevated,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: AppTheme.border,
    paddingHorizontal: 13,
    paddingVertical: 11,
    gap: 8,
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sectionTitleText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '800',
  },
  kvList: {
    gap: 6,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  infoLabel: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    minWidth: 64,
  },
  infoValue: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'right',
  },
  infoValueMono: {
    fontFamily: MONO_FONT,
    fontVariant: ['tabular-nums'],
  },
  emptyNote: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  timeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  timePrimary: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
    fontFamily: MONO_FONT,
    fontVariant: ['tabular-nums'],
  },
  tzBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: AppTheme.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: AppTheme.border,
  },
  tzText: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontFamily: MONO_FONT,
  },
  timeRelative: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  anchorDetailBox: {
    marginTop: 4,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: Primitives.amber.softBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.amber.border,
    gap: 2,
  },
  anchorDetailBoxBefore: {
    backgroundColor: Primitives.blue.softBg,
    borderColor: Primitives.blue.subtleBorder,
  },
  anchorDetailHeadline: {
    flex: 1,
    color: AppTheme.accentWarm,
    fontSize: 12.5,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  anchorDetailHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  anchorEditLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: 'rgba(255,255,255,0.06)',
  },
  anchorEditLinkText: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '700',
  },
  anchorQuickAddBtn: {
    marginTop: 4,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 7,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: Primitives.amber.softBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.amber.border,
  },
  anchorQuickAddText: {
    color: AppTheme.accentWarm,
    fontSize: 11.5,
    fontWeight: '700',
  },
  anchorDetailMeta: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  anchorDetailRef: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontFamily: MONO_FONT,
    fontVariant: ['tabular-nums'],
  },
  placeText: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
    lineHeight: 18,
  },
  gpsActionRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 2,
  },
  gpsBtn: {
    flex: 1,
    minHeight: 36,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    backgroundColor: AppTheme.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: AppTheme.border,
    paddingHorizontal: 10,
  },
  gpsBtnSuccess: {
    borderColor: 'rgba(74, 222, 128, 0.55)',
    backgroundColor: 'rgba(74, 222, 128, 0.12)',
  },
  gpsBtnPrimary: {
    backgroundColor: AppTheme.accent,
    borderColor: AppTheme.accent,
  },
  gpsBtnText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  gpsBtnPrimaryText: {
    color: '#090D14',
    fontWeight: '800',
  },
  sidecarBlock: {
    marginTop: 2,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: AppTheme.border,
    gap: 5,
  },
  sidecarHeader: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  sidecarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  sidecarName: {
    flex: 1,
    minWidth: 0,
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontFamily: MONO_FONT,
  },
  sidecarSize: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontFamily: MONO_FONT,
    fontVariant: ['tabular-nums'],
  },
});
