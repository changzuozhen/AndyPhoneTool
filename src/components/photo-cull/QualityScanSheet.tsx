/**
 * 智能初筛控制抽屉（docs/photo-cull-design.md §16.8(1)）：
 * - 暗房风格底部弹层（iPad 宽屏为底部居中圆角浮动卡片，手机端为紧凑底部抽屉）；
 * - 展示范围张数、已扫描数、引擎选择（`system` / `nima` / `compare`）、NAS 批大小（100/200/500/全部）、
 *   保留预览图开关（< 4 GB 时提示联动存储中心）与 `relay` 流量估算提示；
 * - 提供「开始 / 暂停 / 续扫」三态主按钮、实时进度条、预计剩余时间与完成后「查看疑点总览」入口。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { router, type Href } from 'expo-router';
import React, { useEffect, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  QualityHelpButton,
  QualityHelpOverlay,
} from '@/components/photo-cull/QualityHelpOverlay';
import {
  AppTheme,
  DesignTokens,
  Primitives,
} from '@/constants/theme';
import {
  QUALITY_SCAN_BATCH_SIZES,
  computeScanConcurrency,
  estimateNasScanBytes,
  formatQualityScanBytes,
  formatQualityScanEta,
  isQualityScanCheckpointResumable,
  type QualityScanBatchSize,
  type QualityScanProgress,
} from '@/lib/photo-cull/qualityScanPlan';
import type { QualityEngineMode } from '@/lib/photo-cull/qualityScoring';
import type {
  QualityScanRangeMode,
  QualityScanScopeSummary,
} from '@/lib/photo-cull/suspectQueueModel';
import type { PhotoSourceKind } from '@/lib/photo-cull/types';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import { LARGE_IMAGE_CACHE_WARNING_MIN_MB } from '@/lib/storage/storagePolicy';

export interface QualityScanSheetProps {
  visible: boolean;
  onClose: () => void;
  source: PhotoSourceKind;
  scopeLabel?: string;
  totalCount: number;
  /** 全范围已知总照片数（未全部载入窗口时用于提示「已载入可扫 vs 全范围总数」） */
  knownTotalCount?: number | null;
  /** 当前范围是否还有更多分页照片尚未载入内存 */
  hasMoreAssets?: boolean;
  scannedCount: number;
  /** 可续扫断点 offset（0 < offset < totalCount 时展示「续扫」状态） */
  checkpointOffset?: number | null;
  /** 已知疑点总数（完成后主按钮与辅助按钮展示） */
  suspectCount?: number;
  /** 当前仍待确认的疑点数（优先用于主按钮与状态提示） */
  pendingSuspectCount?: number;
  /** 初筛扫描范围模式（默认 `'window'`） */
  scanRangeMode?: QualityScanRangeMode;
  onChangeScanRangeMode?: (mode: QualityScanRangeMode) => void;
  scopeSummary?: QualityScanScopeSummary;
  engine: QualityEngineMode;
  onChangeEngine: (engine: QualityEngineMode) => void;
  /** NIMA 模型是否已完成按需下载 */
  nimaModelReady?: boolean;
  /** 打开审片设置页的 NIMA 模型管理区块（未传时默认关闭抽屉并跳 `/settings/cull`） */
  onOpenModelSettings?: () => void;
  batchSize: QualityScanBatchSize;
  onChangeBatchSize: (batchSize: QualityScanBatchSize) => void;
  keepPreviewCached: boolean;
  onChangeKeepPreviewCached: (keep: boolean) => void;
  /** 当前 NAS 路由类型（`relay` 时提示并发降为 1 与流量估算） */
  nasRouteKind?: string;
  /** 当前图片缓存上限（MB），开启保留预览图且 < 4096 时提示联动存储中心 */
  imageCacheQuotaMb?: number;
  onOpenStorageSettings?: () => void;
  progress: QualityScanProgress;
  /** 当前平台是否支持端侧图像质量分析（Web 为 false） */
  isSupported?: boolean;
  /** 当前平台是否支持 iOS 18+ 系统美学分 */
  isAestheticsSupported?: boolean;
  onStartScan: () => void;
  onPauseScan: () => void;
  onResumeScan: () => void;
  onResetCheckpoint?: () => void;
  onOpenSuspectTriage?: () => void;
}

interface EngineOption {
  value: QualityEngineMode;
  label: string;
  requiresNima: boolean;
}

const ENGINE_OPTIONS: readonly EngineOption[] = [
  { value: 'system', label: '系统', requiresNima: false },
  { value: 'nima', label: 'NIMA', requiresNima: true },
  { value: 'compare', label: '双引擎对比', requiresNima: true },
];

const SCAN_RANGE_OPTIONS: readonly { value: QualityScanRangeMode; label: string }[] = [
  { value: 'window', label: '当前滑窗' },
  { value: 'forward_200', label: '往后 200 张' },
  { value: 'forward_500', label: '往后 500 张' },
  { value: 'album_all', label: '全相册' },
];

function triggerSelectionHaptic() {
  if (Platform.OS !== 'web') {
    void Haptics.selectionAsync();
  }
}

function formatBatchSizeLabel(size: QualityScanBatchSize): string {
  return size === 'all' ? '全部' : String(size);
}

function formatSourceLabel(source: PhotoSourceKind): string {
  if (source === 'demo') return '演示沙盒';
  if (source === 'synology') return 'NAS 相册';
  return '本机相册';
}

export function QualityScanSheet({
  visible,
  onClose,
  source,
  scopeLabel,
  totalCount,
  knownTotalCount,
  hasMoreAssets = false,
  scannedCount,
  checkpointOffset,
  suspectCount = 0,
  pendingSuspectCount,
  scanRangeMode = 'window',
  onChangeScanRangeMode,
  scopeSummary,
  engine,
  onChangeEngine,
  nimaModelReady = false,
  onOpenModelSettings,
  batchSize,
  onChangeBatchSize,
  keepPreviewCached,
  onChangeKeepPreviewCached,
  nasRouteKind,
  imageCacheQuotaMb,
  onOpenStorageSettings,
  progress,
  isSupported = true,
  isAestheticsSupported = false,
  onStartScan,
  onPauseScan,
  onResumeScan,
  onResetCheckpoint,
  onOpenSuspectTriage,
}: QualityScanSheetProps) {
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();
  const [helpOpen, setHelpOpen] = useState(false);

  useEffect(() => {
    if (!visible) {
      setHelpOpen(false);
    }
  }, [visible]);

  const isRunning = progress.status === 'running';
  const isPaused = progress.status === 'paused';
  const isCompleted = progress.status === 'completed';
  const isError = progress.status === 'error';
  const isNas = source === 'synology';
  const isRelay = isNas && nasRouteKind === 'relay';
  const concurrency = computeScanConcurrency(source, nasRouteKind);
  const showUnsupportedBanner = source !== 'demo' && (!isSupported || progress.unsupported === true);

  const effectiveTotal = Math.max(totalCount, progress.totalCount);
  const resolvedKnownTotal =
    typeof knownTotalCount === 'number' &&
    Number.isFinite(knownTotalCount) &&
    knownTotalCount > effectiveTotal
      ? Math.floor(knownTotalCount)
      : null;
  const isPartialLoadedScope = hasMoreAssets || resolvedKnownTotal !== null;
  const activeRangeMode = scanRangeMode ?? scopeSummary?.rangeMode ?? 'window';
  const resolvedPendingCount =
    typeof pendingSuspectCount === 'number'
      ? Math.max(0, pendingSuspectCount)
      : suspectCount;
  const scopeBannerText = scopeSummary
    ? scopeSummary.activeRangeLabel.startsWith('作用范围')
      ? scopeSummary.activeRangeLabel
      : `作用范围：${scopeSummary.activeRangeLabel}`
    : resolvedKnownTotal !== null
      ? `作用范围：已载入 ${effectiveTotal} / 共 ${resolvedKnownTotal} 张`
      : `作用范围：当前范围（${effectiveTotal} 张）`;

  const handleOpenModelSettings = () => {
    triggerSelectionHaptic();
    if (onOpenModelSettings) {
      onOpenModelSettings();
    } else {
      onClose();
      router.push('/settings/cull' as Href);
    }
  };
  const effectiveScanned =
    isRunning || isPaused || isCompleted || isError
      ? Math.max(0, Math.min(effectiveTotal, progress.scannedCount))
      : Math.max(0, Math.min(effectiveTotal, scannedCount));
  const remainingCount = Math.max(0, effectiveTotal - effectiveScanned);
  const hasResumableCheckpoint =
    !isRunning &&
    (isPaused ||
      isQualityScanCheckpointResumable(checkpointOffset, effectiveTotal));
  const resumeFromOffset = isPaused
    ? progress.currentOffset
    : checkpointOffset ?? 0;

  const progressRatio =
    effectiveTotal > 0 ? Math.min(1, Math.max(0, effectiveScanned / effectiveTotal)) : 0;
  const progressPercent = Math.round(progressRatio * 100);

  const estimatedRemainingBytes = isNas
    ? progress.estimatedBytes > 0 && isRunning
      ? progress.estimatedBytes
      : estimateNasScanBytes(
          hasResumableCheckpoint ? Math.max(0, effectiveTotal - resumeFromOffset) : remainingCount,
        )
    : 0;

  const showCacheQuotaHint =
    isNas &&
    keepPreviewCached &&
    typeof imageCacheQuotaMb === 'number' &&
    imageCacheQuotaMb < LARGE_IMAGE_CACHE_WARNING_MIN_MB;

  const statusText = (() => {
    if (showUnsupportedBanner) return '当前平台不支持端侧分析，已静默跳过';
    if (isRunning) {
      const batchText =
        progress.totalBatches > 1
          ? `第 ${Math.min(progress.totalBatches, progress.batchIndex + 1)}/${progress.totalBatches} 批 · `
          : '';
      return `${batchText}${effectiveScanned} / ${effectiveTotal}（${progressPercent}%）`;
    }
    if (isPaused) {
      return `已暂停在 ${resumeFromOffset} / ${effectiveTotal}`;
    }
    if (isError) {
      return progress.errorMessage || '扫描中断，可点击续扫重试';
    }
    if (isCompleted) {
      if (resolvedPendingCount > 0) {
        return `已完成 ${effectiveScanned} 张 · ${resolvedPendingCount} 张待确认`;
      }
      if (suspectCount > 0) {
        return `已完成 ${effectiveScanned} 张 · ${suspectCount} 张疑点已全部处理`;
      }
      return `已完成 ${effectiveScanned} 张 · 暂无疑点`;
    }
    if (hasResumableCheckpoint) {
      return `检测到上次断点（已扫 ${resumeFromOffset} / ${effectiveTotal}）`;
    }
    return `手动触发，不在进入范围时自动扫描`;
  })();

  const primaryAction: {
    label: string;
    icon: keyof typeof Ionicons.glyphMap;
    tone: 'warm' | 'blue' | 'danger' | 'green';
    disabled: boolean;
    onPress: () => void;
  } = (() => {
    if (isRunning) {
      return {
        label: '暂停扫描',
        icon: 'pause',
        tone: 'blue',
        disabled: false,
        onPress: onPauseScan,
      };
    }
    if (hasResumableCheckpoint) {
      return {
        label: `续扫剩余 ${Math.max(0, effectiveTotal - resumeFromOffset)} 张`,
        icon: 'play',
        tone: 'warm',
        disabled: showUnsupportedBanner || effectiveTotal === 0,
        onPress: onResumeScan,
      };
    }
    if (isCompleted && resolvedPendingCount > 0 && onOpenSuspectTriage) {
      return {
        label: `查看待确认疑点（${resolvedPendingCount}）`,
        icon: 'warning-outline',
        tone: 'green',
        disabled: false,
        onPress: onOpenSuspectTriage,
      };
    }
    if (isCompleted && suspectCount > 0 && resolvedPendingCount === 0 && onOpenSuspectTriage) {
      return {
        label: `查看疑点总览（${suspectCount} 已处理）`,
        icon: 'checkmark-circle-outline',
        tone: 'green',
        disabled: false,
        onPress: onOpenSuspectTriage,
      };
    }
    return {
      label: isCompleted ? '重新初筛' : '开始初筛',
      icon: isCompleted ? 'refresh' : 'sparkles-outline',
      tone: 'warm',
      disabled: showUnsupportedBanner || effectiveTotal === 0,
      onPress: onStartScan,
    };
  })();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View
        style={[
          styles.backdrop,
          layout.isWide && styles.backdropWide,
          layout.isWide && { paddingBottom: Math.max(insets.bottom, 18) },
        ]}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="关闭初筛面板"
        />

        <View
          style={[
            styles.sheet,
            layout.isWide ? styles.sheetWide : styles.sheetPhone,
            !layout.isWide && { paddingBottom: Math.max(insets.bottom, 16) },
          ]}
        >
          {!layout.isWide ? <View style={styles.handle} /> : null}

          <View style={styles.header}>
            <View style={styles.headerIconBox}>
              <Ionicons name="scan-outline" size={18} color={AppTheme.accentWarm} />
            </View>
            <View style={styles.headerTextWrap}>
              <Text style={styles.title}>智能初筛</Text>
              <Text style={styles.subtitle} numberOfLines={1}>
                {formatSourceLabel(source)}
                {scopeLabel ? ` · ${scopeLabel}` : ''} · 仅辅助提示，不自动删除
              </Text>
            </View>
            <View style={styles.headerActions}>
              <QualityHelpButton
                onPress={() => setHelpOpen(true)}
                accessibilityLabel="查看智能初筛说明"
              />
              <Pressable
                onPress={onClose}
                style={styles.closeBtn}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="关闭"
              >
                <Ionicons name="close" size={18} color={AppTheme.textSecondary} />
              </Pressable>
            </View>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
          >
            {/* 统计概览与实时进度 */}
            <View style={styles.groupCard}>
              <View style={styles.scopeBannerRow}>
                <Ionicons name="albums-outline" size={13} color={AppTheme.accentWarm} />
                <Text style={styles.scopeBannerText}>{scopeBannerText}</Text>
              </View>

              {scopeSummary?.hasExtendedOptions && onChangeScanRangeMode ? (
                <View style={styles.rangePillsWrap}>
                  {SCAN_RANGE_OPTIONS.map((opt) => {
                    const active = opt.value === activeRangeMode;
                    return (
                      <Pressable
                        key={opt.value}
                        disabled={isRunning}
                        onPress={() => {
                          if (active || isRunning) return;
                          triggerSelectionHaptic();
                          onChangeScanRangeMode(opt.value);
                        }}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active, disabled: isRunning }}
                        style={({ pressed }) => [
                          styles.rangePill,
                          active && styles.rangePillActive,
                          isRunning && styles.rangePillDisabled,
                          pressed && !active && !isRunning && styles.rangePillPressed,
                        ]}
                      >
                        <Text
                          style={[
                            styles.rangePillText,
                            active && styles.rangePillTextActive,
                          ]}
                        >
                          {opt.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}

              <View style={styles.statRow}>
                <View style={styles.statCell}>
                  <Text style={styles.statLabel}>
                    {!scopeSummary && isPartialLoadedScope ? '已载入可扫' : '范围张数'}
                  </Text>
                  <Text style={styles.statValue}>{effectiveTotal}</Text>
                </View>
                <View style={styles.statDivider} />
                <View style={styles.statCell}>
                  <Text style={styles.statLabel}>已扫描</Text>
                  <Text style={styles.statValue}>{effectiveScanned}</Text>
                </View>
                <View style={styles.statDivider} />
                <View style={styles.statCell}>
                  <Text style={styles.statLabel}>并发</Text>
                  <Text style={styles.statValue}>{concurrency}x</Text>
                </View>
              </View>

              <View style={styles.progressWrap}>
                <View style={styles.progressTrack}>
                  <View
                    style={[
                      styles.progressFill,
                      isCompleted && styles.progressFillDone,
                      isError && styles.progressFillError,
                      { width: `${progressPercent}%` },
                    ]}
                  />
                </View>
                <View style={styles.progressMetaRow}>
                  <Text
                    style={[
                      styles.progressStatusText,
                      isError && styles.progressStatusError,
                    ]}
                    numberOfLines={1}
                  >
                    {statusText}
                  </Text>
                  {isRunning ? (
                    <Text style={styles.progressEtaText}>
                      剩余 {formatQualityScanEta(progress.etaMs)}
                    </Text>
                  ) : null}
                </View>
                {!scopeSummary && isPartialLoadedScope ? (
                  <Text style={styles.scopePartialNote}>
                    {resolvedKnownTotal !== null
                      ? `全范围共 ${resolvedKnownTotal} 张，当前针对已载入的 ${effectiveTotal} 张执行端侧初筛（继续滑卡或浏览网格将自动载入更多）。`
                      : `当前针对已载入窗口的 ${effectiveTotal} 张执行端侧初筛（继续浏览将自动载入后续分页）。`}
                  </Text>
                ) : null}
              </View>
            </View>

            {/* 引擎选择 */}
            <View style={styles.groupCard}>
              <View style={styles.sectionTitleRow}>
                <View style={styles.sectionTitleLeft}>
                  <Ionicons name="hardware-chip-outline" size={13} color={AppTheme.accent} />
                  <Text style={styles.sectionTitle}>检测引擎</Text>
                </View>
                {!nimaModelReady ? (
                  <Pressable
                    onPress={handleOpenModelSettings}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel="前往审片设置安装 NIMA 美学模型"
                    style={({ pressed }) => [
                      styles.modelInstallLinkBadge,
                      pressed && { opacity: 0.76 },
                    ]}
                  >
                    <Ionicons name="download-outline" size={11} color={AppTheme.accent} />
                    <Text style={styles.modelInstallLinkText}>去设置安装 NIMA 模型</Text>
                  </Pressable>
                ) : null}
              </View>

              <View style={styles.segmentTrack}>
                {ENGINE_OPTIONS.map((opt) => {
                  const disabled = opt.requiresNima && !nimaModelReady;
                  const active = opt.value === engine;
                  return (
                    <Pressable
                      key={opt.value}
                      disabled={disabled || isRunning}
                      onPress={() => {
                        if (active || disabled) return;
                        triggerSelectionHaptic();
                        onChangeEngine(opt.value);
                      }}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active, disabled: disabled || isRunning }}
                      style={({ pressed }) => [
                        styles.segmentItem,
                        active && styles.segmentItemActive,
                        disabled && styles.segmentItemDisabled,
                        pressed && !active && !disabled && styles.segmentItemPressed,
                      ]}
                    >
                      <Text
                        style={[
                          styles.segmentText,
                          active && styles.segmentTextActive,
                          disabled && styles.segmentTextDisabled,
                        ]}
                        numberOfLines={1}
                      >
                        {opt.label}
                      </Text>
                      {disabled ? (
                        <Text style={styles.segmentSubBadge} numberOfLines={1}>
                          需安装模型
                        </Text>
                      ) : null}
                    </Pressable>
                  );
                })}
              </View>

              <Text style={styles.fieldHint}>
                {isAestheticsSupported
                  ? '当前设备支持 iOS 18+ 系统美学分与截图/票据识别，统一在 1024px 长边计算清晰度与曝光。'
                  : '默认使用系统 Laplacian 清晰度、曝光直方图与端侧闭眼结果，统一在 1024px 长边计算。'}
              </Text>
            </View>

            {/* NAS 分批与缓存选项 */}
            {isNas ? (
              <View style={styles.groupCard}>
                <View style={styles.sectionTitleRow}>
                  <View style={styles.sectionTitleLeft}>
                    <Ionicons name="server-outline" size={13} color={AppTheme.accentWarm} />
                    <Text style={styles.sectionTitle}>NAS 分批与缓存</Text>
                  </View>
                  <View style={styles.sectionMetaBadge}>
                    <Text style={styles.sectionMetaText}>
                      预计 {formatQualityScanBytes(estimatedRemainingBytes)}
                    </Text>
                  </View>
                </View>

                <View style={styles.fieldBlock}>
                  <Text style={styles.fieldLabel}>批大小</Text>
                  <View style={styles.segmentTrack}>
                    {QUALITY_SCAN_BATCH_SIZES.map((size) => {
                      const active = size === batchSize;
                      return (
                        <Pressable
                          key={String(size)}
                          disabled={isRunning}
                          onPress={() => {
                            if (active) return;
                            triggerSelectionHaptic();
                            onChangeBatchSize(size);
                          }}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active, disabled: isRunning }}
                          style={({ pressed }) => [
                            styles.segmentItem,
                            active && styles.segmentItemActive,
                            pressed && !active && styles.segmentItemPressed,
                          ]}
                        >
                          <Text
                            style={[styles.segmentText, active && styles.segmentTextActive]}
                            numberOfLines={1}
                          >
                            {formatBatchSizeLabel(size)}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  <Text style={styles.fieldHint}>
                    批与批之间自动保存断点，暂停或进程被杀后可从上次位置续扫。
                  </Text>
                </View>

                <View style={styles.switchCard}>
                  <Pressable
                    onPress={() => {
                      triggerSelectionHaptic();
                      onChangeKeepPreviewCached(!keepPreviewCached);
                    }}
                    style={styles.switchRow}
                    accessibilityRole="switch"
                    accessibilityState={{ checked: keepPreviewCached }}
                    accessibilityLabel="保留预览图缓存"
                  >
                    <View style={styles.switchTextWrap}>
                      <Text style={styles.switchLabel}>保留预览图供对比复核秒开</Text>
                      <Text style={styles.switchHint}>
                        开启后留在缓存（推荐 ≥ 4 GB 配额）；关闭则按 LRU 正常回收。
                      </Text>
                    </View>
                    <Switch
                      value={keepPreviewCached}
                      onValueChange={(next) => {
                        triggerSelectionHaptic();
                        onChangeKeepPreviewCached(next);
                      }}
                      trackColor={{
                        false: Primitives.neutral[700],
                        true: Primitives.amber.border,
                      }}
                      thumbColor={keepPreviewCached ? AppTheme.accentWarm : AppTheme.textSecondary}
                      style={Platform.OS === 'ios' ? styles.iosSwitchCompact : undefined}
                    />
                  </Pressable>
                </View>

                {isRelay ? (
                  <View style={styles.noticeBannerWarn}>
                    <Ionicons name="cellular-outline" size={14} color={AppTheme.accentWarm} />
                    <Text style={styles.noticeTextWarn}>
                      当前为 relay 中继连接，并发已自动降为 1。预计消耗约{' '}
                      {formatQualityScanBytes(estimatedRemainingBytes)} 流量，建议切换局域网后再大批量扫描。
                    </Text>
                  </View>
                ) : null}

                {showCacheQuotaHint ? (
                  <View style={styles.noticeBannerInfo}>
                    <Ionicons name="albums-outline" size={14} color={AppTheme.accent} />
                    <Text style={styles.noticeTextInfo}>
                      当前缓存上限为 {imageCacheQuotaMb} MB，建议在存储中心调至 ≥ 4 GB 以完整保留预览图。
                    </Text>
                    {onOpenStorageSettings ? (
                      <Pressable
                        onPress={() => {
                          triggerSelectionHaptic();
                          onOpenStorageSettings();
                        }}
                        style={styles.noticeLinkBtn}
                        accessibilityRole="button"
                      >
                        <Text style={styles.noticeLinkText}>去设置</Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}
              </View>
            ) : null}

            {showUnsupportedBanner ? (
              <View style={styles.noticeBannerInfo}>
                <Ionicons name="information-circle-outline" size={14} color={AppTheme.accent} />
                <Text style={styles.noticeTextInfo}>
                  当前平台（如 Web）暂不支持端侧图像质量分析，不会报错；可在 iOS / Android 真机或演示沙盒体验。
                </Text>
              </View>
            ) : null}
          </ScrollView>

          {/* 底部主操作区 */}
          <View style={styles.footer}>
            <Pressable
              disabled={primaryAction.disabled}
              onPress={() => {
                if (primaryAction.disabled) return;
                triggerSelectionHaptic();
                primaryAction.onPress();
              }}
              accessibilityRole="button"
              accessibilityState={{ disabled: primaryAction.disabled }}
              style={({ pressed }) => [
                styles.primaryBtn,
                primaryAction.tone === 'blue' && styles.primaryBtnBlue,
                primaryAction.tone === 'green' && styles.primaryBtnGreen,
                primaryAction.disabled && styles.primaryBtnDisabled,
                pressed && !primaryAction.disabled && styles.primaryBtnPressed,
              ]}
            >
              <Ionicons
                name={primaryAction.icon}
                size={17}
                color={
                  primaryAction.disabled
                    ? AppTheme.textTertiary
                    : primaryAction.tone === 'green'
                      ? AppTheme.success
                      : primaryAction.tone === 'blue'
                        ? AppTheme.accent
                        : AppTheme.textOnBright
                }
              />
              <Text
                style={[
                  styles.primaryBtnText,
                  primaryAction.tone === 'blue' && styles.primaryBtnTextBlue,
                  primaryAction.tone === 'green' && styles.primaryBtnTextGreen,
                  primaryAction.disabled && styles.primaryBtnTextDisabled,
                ]}
              >
                {primaryAction.label}
              </Text>
            </Pressable>

            <View style={styles.secondaryActionRow}>
              {hasResumableCheckpoint && onResetCheckpoint ? (
                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic();
                    onResetCheckpoint();
                  }}
                  style={styles.secondaryBtn}
                  accessibilityRole="button"
                >
                  <Ionicons name="refresh-outline" size={14} color={AppTheme.textSecondary} />
                  <Text style={styles.secondaryBtnText}>从头开始</Text>
                </Pressable>
              ) : null}

              {onOpenSuspectTriage &&
              (isCompleted || suspectCount > 0 || resolvedPendingCount > 0) &&
              primaryAction.tone !== 'green' ? (
                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic();
                    onOpenSuspectTriage();
                  }}
                  style={styles.secondaryBtn}
                  accessibilityRole="button"
                >
                  <Ionicons name="warning-outline" size={14} color={AppTheme.accentWarm} />
                  <Text style={[styles.secondaryBtnText, { color: AppTheme.accentWarm }]}>
                    {resolvedPendingCount > 0
                      ? `查看待确认疑点（${resolvedPendingCount}）`
                      : suspectCount > 0
                        ? `查看疑点总览（${suspectCount} 已处理）`
                        : '查看疑点总览'}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        </View>

        <QualityHelpOverlay
          visible={helpOpen}
          page="scan"
          isNasMode={isNas}
          onClose={() => setHelpOpen(false)}
        />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.48)',
    justifyContent: 'flex-end',
  },
  backdropWide: {
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  sheet: {
    backgroundColor: DesignTokens.surface.canvas,
    borderColor: DesignTokens.border.card,
    paddingHorizontal: 16,
    paddingTop: 10,
  },
  sheetPhone: {
    width: '100%',
    maxHeight: '84%',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: 1,
  },
  sheetWide: {
    width: '100%',
    maxWidth: 540,
    maxHeight: '80%',
    borderRadius: 22,
    borderWidth: 1,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: Primitives.neutral[500],
    alignSelf: 'center',
    marginBottom: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: DesignTokens.border.subtle,
  },
  headerIconBox: {
    width: 36,
    height: 36,
    borderRadius: 11,
    backgroundColor: Primitives.amber.softBg,
    borderWidth: 1,
    borderColor: Primitives.amber.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTextWrap: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '800',
  },
  subtitle: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 15,
    marginTop: 2,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: DesignTokens.surface.elevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.border.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: {
    flexShrink: 1,
  },
  scrollContent: {
    paddingTop: 14,
    paddingBottom: 10,
    gap: 12,
  },
  groupCard: {
    gap: 10,
    padding: 12,
    borderRadius: DesignTokens.radius.xl,
    backgroundColor: DesignTokens.surface.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.border.card,
  },
  scopeBannerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: DesignTokens.radius.md,
    backgroundColor: Primitives.amber.softBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.amber.border,
  },
  scopeBannerText: {
    flex: 1,
    color: AppTheme.accentWarm,
    fontSize: 11.5,
    fontWeight: '700',
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  rangePillsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  rangePill: {
    minHeight: 30,
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: DesignTokens.surface.recessed,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.border.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rangePillActive: {
    backgroundColor: Primitives.amber.softBg,
    borderColor: Primitives.amber.border,
  },
  rangePillDisabled: {
    opacity: 0.5,
  },
  rangePillPressed: {
    backgroundColor: DesignTokens.surface.pressed,
  },
  rangePillText: {
    color: AppTheme.textSecondary,
    fontSize: 11.5,
    fontWeight: '600',
  },
  rangePillTextActive: {
    color: AppTheme.accentWarm,
    fontWeight: '700',
  },
  statRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  statCell: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  statDivider: {
    width: StyleSheet.hairlineWidth,
    height: 28,
    backgroundColor: DesignTokens.border.subtle,
  },
  statLabel: {
    color: AppTheme.textTertiary,
    fontSize: 10.5,
    fontWeight: '600',
  },
  statValue: {
    color: AppTheme.textPrimary,
    fontSize: 18,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  progressWrap: {
    gap: 6,
  },
  progressTrack: {
    height: 7,
    borderRadius: 4,
    backgroundColor: DesignTokens.surface.recessed,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 4,
    backgroundColor: AppTheme.accentWarm,
  },
  progressFillDone: {
    backgroundColor: AppTheme.success,
  },
  progressFillError: {
    backgroundColor: AppTheme.danger,
  },
  progressMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  progressStatusText: {
    flex: 1,
    color: AppTheme.textSecondary,
    fontSize: 11.5,
    fontVariant: ['tabular-nums'],
  },
  progressStatusError: {
    color: AppTheme.danger,
  },
  progressEtaText: {
    color: AppTheme.accentWarm,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  scopePartialNote: {
    color: AppTheme.textTertiary,
    fontSize: 10.5,
    lineHeight: 14,
  },
  modelInstallLinkBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: Primitives.blue.softBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.blue.border,
  },
  modelInstallLinkText: {
    color: AppTheme.accent,
    fontSize: 10.5,
    fontWeight: '700',
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sectionTitleLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sectionTitle: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  sectionMetaBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.readOnly.badgeNeutralBg,
  },
  sectionMetaText: {
    color: AppTheme.textSecondary,
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  fieldBlock: {
    gap: 6,
  },
  fieldLabel: {
    color: AppTheme.textPrimary,
    fontSize: 12.5,
    fontWeight: '600',
  },
  fieldHint: {
    color: AppTheme.textTertiary,
    fontSize: 11,
    lineHeight: 15,
  },
  segmentTrack: {
    flexDirection: 'row',
    gap: 4,
    padding: 3,
    borderRadius: DesignTokens.radius.md,
    backgroundColor: DesignTokens.surface.recessed,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.border.card,
  },
  segmentItem: {
    flex: 1,
    minHeight: 34,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
    paddingVertical: 4,
  },
  segmentItemActive: {
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.amber.border,
  },
  segmentItemDisabled: {
    opacity: 0.45,
  },
  segmentItemPressed: {
    backgroundColor: DesignTokens.surface.pressed,
  },
  segmentText: {
    color: AppTheme.textSecondary,
    fontSize: 11.5,
    fontWeight: '600',
  },
  segmentTextActive: {
    color: AppTheme.accentWarm,
    fontWeight: '700',
  },
  segmentTextDisabled: {
    color: AppTheme.textTertiary,
  },
  segmentSubBadge: {
    color: AppTheme.textTertiary,
    fontSize: 9,
    marginTop: 1,
  },
  switchCard: {
    borderRadius: DesignTokens.radius.lg,
    backgroundColor: DesignTokens.surface.recessed,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.border.subtle,
    paddingHorizontal: 12,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 48,
    gap: 12,
    paddingVertical: 6,
  },
  switchTextWrap: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  switchLabel: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '500',
  },
  switchHint: {
    color: AppTheme.textTertiary,
    fontSize: 10.5,
    lineHeight: 14,
  },
  iosSwitchCompact: {
    transform: [{ scaleX: 0.86 }, { scaleY: 0.86 }],
  },
  noticeBannerWarn: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    padding: 10,
    borderRadius: DesignTokens.radius.md,
    backgroundColor: Primitives.amber.softBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.amber.border,
  },
  noticeTextWarn: {
    flex: 1,
    color: AppTheme.accentWarm,
    fontSize: 11,
    lineHeight: 16,
  },
  noticeBannerInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
    borderRadius: DesignTokens.radius.md,
    backgroundColor: Primitives.blue.softBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.blue.border,
  },
  noticeTextInfo: {
    flex: 1,
    color: AppTheme.accent,
    fontSize: 11,
    lineHeight: 15,
  },
  noticeLinkBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.surface.elevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Primitives.blue.border,
  },
  noticeLinkText: {
    color: AppTheme.accent,
    fontSize: 11,
    fontWeight: '700',
  },
  footer: {
    paddingTop: 10,
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: DesignTokens.border.subtle,
  },
  primaryBtn: {
    minHeight: 46,
    borderRadius: DesignTokens.radius.lg,
    backgroundColor: AppTheme.accentWarm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingHorizontal: 16,
  },
  primaryBtnBlue: {
    backgroundColor: Primitives.blue.softBg,
    borderWidth: 1,
    borderColor: Primitives.blue.border,
  },
  primaryBtnGreen: {
    backgroundColor: Primitives.green.softBg,
    borderWidth: 1,
    borderColor: Primitives.green.border,
  },
  primaryBtnDisabled: {
    backgroundColor: DesignTokens.surface.elevated,
    borderWidth: 1,
    borderColor: DesignTokens.border.card,
  },
  primaryBtnPressed: {
    opacity: 0.82,
  },
  primaryBtnText: {
    color: AppTheme.textOnBright,
    fontSize: 14.5,
    fontWeight: '800',
  },
  primaryBtnTextBlue: {
    color: AppTheme.accent,
  },
  primaryBtnTextGreen: {
    color: AppTheme.success,
  },
  primaryBtnTextDisabled: {
    color: AppTheme.textTertiary,
  },
  secondaryActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  secondaryBtnText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
});
