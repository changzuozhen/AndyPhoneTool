/**
 * 相册时空巡游（航图沙盘 / Photo Map Tour）主驾驶舱页面（/tools/photo-map-tour）：
 * - 底层 100% 铺满原生 MapKit 暗色航图（非 Apple 平台平滑回退交互沙盘）并实时同步 safeViewportInsets；
 * - 自适应切换紧凑端单手玻璃驾驶舱与 Mac / 宽屏三区悬浮航图剪辑工作台；
 * - 支持左手 WASD 流体快捷键、多线并发雷达小窗、按机型虚拟时差校准与审片台无损双向跳回。
 */
import { Ionicons } from '@expo/vector-icons';
import { type Href, Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import PhotoMapStageView from 'photo-map-stage';

import { CameraTimezoneModal } from '@/components/photo-map-tour/CameraTimezoneModal';
import { KeymapCheatSheetModal } from '@/components/photo-map-tour/KeymapCheatSheetModal';
import { MacChaptersLeftDrawer } from '@/components/photo-map-tour/MacChaptersLeftDrawer';
import { MacInspectorRightDock } from '@/components/photo-map-tour/MacInspectorRightDock';
import { MagneticWaveformTimeline } from '@/components/photo-map-tour/MagneticWaveformTimeline';
import { MapTourScopeAndSettingsSheet } from '@/components/photo-map-tour/MapTourScopeAndSettingsSheet';
import { PhotoMapBottomDock } from '@/components/photo-map-tour/PhotoMapBottomDock';
import { PhotoMapTopBar } from '@/components/photo-map-tour/PhotoMapTopBar';
import { PhotoSpotPreviewSheet } from '@/components/photo-map-tour/PhotoSpotPreviewSheet';
import { SubTrackRadarCard } from '@/components/photo-map-tour/SubTrackRadarCard';
import { computeTourSafeViewportInsets } from '@/components/photo-map-tour/tourViewHelpers';
import { usePhotoMapTourController } from '@/components/photo-map-tour/usePhotoMapTourController';
import { safeNavigateBack } from '@/components/ScreenHeader';
import { LiquidGlassSurface } from '@/components/ui';
import { computeMinTouchHitSlop, DesignTokens } from '@/constants/designTokens';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';

const ZEN_RESTORE_HIT_SLOP = computeMinTouchHitSlop(32, 96);

export default function PhotoMapTourScreen(): React.JSX.Element {
  const layout = useResponsiveLayout();
  const insets = useSafeAreaInsets();
  const isDesktopWorkbench = layout.formFactor === 'mac' || layout.width >= 1180;

  const ctrl = usePhotoMapTourController(isDesktopWorkbench);

  const safeViewportInsets = useMemo(
    () =>
      computeTourSafeViewportInsets({
        safeTop: insets.top,
        safeBottom: insets.bottom,
        zenMode: ctrl.zenMode,
        isDesktopWorkbench,
        leftDrawerOpen: ctrl.leftDrawerOpen,
        rightDockOpen: ctrl.rightDockOpen,
        bottomFilmstripExpanded: ctrl.bottomFilmstripExpanded,
      }),
    [
      ctrl.bottomFilmstripExpanded,
      ctrl.leftDrawerOpen,
      ctrl.rightDockOpen,
      ctrl.zenMode,
      insets.bottom,
      insets.top,
      isDesktopWorkbench,
    ],
  );

  const hasTimezoneAlert =
    ctrl.cameraShiftHints.length > 0 || Object.keys(ctrl.cameraOffsets).length > 0;
  const hudTopOffset = Math.max(54, insets.top + 48);
  const workbenchPanelBottom = Math.max(122, insets.bottom + 116);

  return (
    <View style={styles.root}>
      <Stack.Screen
        options={{ headerShown: false, presentation: 'fullScreenModal', statusBarStyle: 'light' }}
      />
      <StatusBar style="light" />

      {/* 底层 100% 铺满原生暗色航图沙盘 */}
      <PhotoMapStageView
        style={StyleSheet.absoluteFill}
        mapStyleMode={ctrl.prefs.mapStyleMode}
        is3DEnabled={ctrl.prefs.is3DEnabled}
        keyboardCaptureEnabled={!ctrl.anyModalOpen}
        safeViewportInsets={safeViewportInsets}
        polylines={ctrl.stagePolylines}
        markers={ctrl.stageMarkers}
        pulseCoord={ctrl.pulseCoord}
        cameraCommand={ctrl.cameraCommand}
        onRegionChange={ctrl.handleRegionChange}
        onUserGestureInterrupt={ctrl.motion.handleUserGestureInterrupt}
        onMarkerPress={ctrl.handleMarkerPress}
        onMarkerHoverChange={ctrl.handleMarkerHoverChange}
        onHardwareKeyEvent={ctrl.motion.handleHardwareKeyEvent}
      />

      {/* 纯净沙盘态（Zen Mode）仅保留右上角极简恢复按钮 */}
      {ctrl.zenMode ? (
        <View
          pointerEvents="box-none"
          style={[styles.zenWrap, { top: Math.max(12, insets.top + 8) }]}
        >
          <LiquidGlassSurface overlapsPhoto borderRadius={DesignTokens.radius.pill} style={styles.zenCapsule}>
            <Pressable
              onPress={() => ctrl.setZenMode(false)}
              hitSlop={ZEN_RESTORE_HIT_SLOP}
              accessibilityRole="button"
              accessibilityLabel="退出纯净沙盘模式 (Z)"
              style={({ pressed }) => [styles.zenBtn, pressed && styles.pressed]}
            >
              <Ionicons name="contract-outline" size={14} color={DesignTokens.text.accent} />
              <Text style={styles.zenText}>恢复驾驶舱{isDesktopWorkbench ? ' (Z)' : ''}</Text>
            </Pressable>
          </LiquidGlassSurface>
        </View>
      ) : (
        <>
          <PhotoMapTopBar
            topInset={insets.top}
            isDesktopWorkbench={isDesktopWorkbench}
            source={ctrl.source}
            nasScope={ctrl.nasScope}
            prefs={ctrl.prefs}
            scanState={ctrl.scanState}
            interpolatedCount={ctrl.activeGraph.stats.interpolatedCount}
            hasTimezoneAlert={hasTimezoneAlert}
            leftDrawerOpen={ctrl.leftDrawerOpen}
            rightDockOpen={ctrl.rightDockOpen}
            onBack={() => safeNavigateBack('/' as Href)}
            onOpenScopeSheet={() => ctrl.setScopeSheetOpen(true)}
            onToggleThreeStar={() =>
              ctrl.updatePrefs({ onlyThreeStarPlus: !ctrl.prefs.onlyThreeStarPlus })
            }
            onToggleInterpolatedVisible={() =>
              ctrl.updatePrefs({
                showInterpolatedMarkers: !ctrl.prefs.showInterpolatedMarkers,
              })
            }
            onToggle3D={() => ctrl.updatePrefs({ is3DEnabled: !ctrl.prefs.is3DEnabled })}
            onToggleMapStyle={() =>
              ctrl.updatePrefs({
                mapStyleMode: ctrl.prefs.mapStyleMode === 'muted_dark' ? 'hybrid' : 'muted_dark',
              })
            }
            onOpenTimezoneModal={() => ctrl.setTzModalOpen(true)}
            onToggleLeftDrawer={() => ctrl.setLeftDrawerOpen((v) => !v)}
            onToggleRightDock={() => ctrl.setRightDockOpen((v) => !v)}
            onOpenKeymap={() => ctrl.setKeymapOpen(true)}
            onEnterZenMode={() => ctrl.setZenMode(true)}
          />

          {/* 右上角并发支线雷达小窗 */}
          <SubTrackRadarCard
            topOffset={hudTopOffset}
            rightOffset={isDesktopWorkbench && ctrl.rightDockOpen ? 404 : 12}
            radars={ctrl.activeRadars}
            onSwapPrimaryLane={ctrl.swapSubTrackLane}
            onReplayFromFork={ctrl.replayFromFork}
            onViewAllConcurrentTracks={() => ctrl.switchBrowseMode('tracks')}
          />

          {/* 异常或零坐标非阻塞提示胶囊 */}
          {(ctrl.scanState.errorMsg ||
            (!ctrl.scanState.loading &&
              ctrl.activeGraph.points.length === 0 &&
              ctrl.activeGraph.stats.totalInputCount > 0)) && (
            <View pointerEvents="box-none" style={[styles.toastWrap, { top: hudTopOffset + 6 }]}>
              <LiquidGlassSurface overlapsPhoto borderRadius={DesignTokens.radius.xl} style={styles.toastCard}>
                <Ionicons
                  name={ctrl.scanState.errorMsg ? 'warning-outline' : 'location-outline'}
                  size={15}
                  color={DesignTokens.text.warm}
                />
                <Text numberOfLines={2} style={styles.toastText}>
                  {ctrl.scanState.errorMsg
                    ? ctrl.scanState.errorMsg
                    : ctrl.prefs.onlyThreeStarPlus
                      ? '当前范围内暂无带坐标的 3★+ 照片，可切换为「全部照片」或检查时差校准'
                      : '当前范围照片均不含有效 GPS 坐标，可点底部「无位置」或切换数据源'}
                </Text>
                <Pressable
                  onPress={() => ctrl.setScopeSheetOpen(true)}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.toastAction, pressed && styles.pressed]}
                >
                  <Text style={styles.toastActionText}>切换范围</Text>
                </Pressable>
              </LiquidGlassSurface>
            </View>
          )}

          {isDesktopWorkbench ? (
            <>
              {ctrl.leftDrawerOpen && (
                <MacChaptersLeftDrawer
                  topOffset={hudTopOffset}
                  bottomOffset={workbenchPanelBottom}
                  homeBaseCity={ctrl.homeBaseCity}
                  onlyTripChapters={ctrl.prefs.onlyTripChapters}
                  chapters={ctrl.chapters}
                  lanes={ctrl.activeGraph.lanes}
                  primaryLaneId={ctrl.primaryLaneId}
                  soloLaneId={ctrl.soloLaneId}
                  cursorMs={ctrl.cursorMs}
                  activeOffsetCount={Object.keys(ctrl.cameraOffsets).length}
                  onToggleOnlyTripChapters={() =>
                    ctrl.updatePrefs({ onlyTripChapters: !ctrl.prefs.onlyTripChapters })
                  }
                  onSelectChapter={ctrl.selectChapter}
                  onToggleSoloLane={ctrl.setSoloLaneId}
                  onOpenTimezoneModal={() => ctrl.setTzModalOpen(true)}
                  onClose={() => ctrl.setLeftDrawerOpen(false)}
                />
              )}

              {ctrl.rightDockOpen && (
                <MacInspectorRightDock
                  topOffset={hudTopOffset}
                  bottomOffset={workbenchPanelBottom}
                  focusedPoint={ctrl.focusedPoint}
                  previewPoint={ctrl.previewPoint}
                  points={ctrl.activeGraph.points}
                  stayNodes={ctrl.activeGraph.stayNodes}
                  primaryLaneId={ctrl.primaryLaneId}
                  activeRadars={ctrl.activeRadars}
                  onSelectPoint={(pt) => ctrl.focusPointOnMap(pt)}
                  onHoverPointForPulse={ctrl.hoverStayPointForPulse}
                  onSwapSubTrackLane={ctrl.swapSubTrackLane}
                  onOpenLightbox={() => ctrl.setSpotPreviewMode('lightbox')}
                  onJumpToPhotoCull={ctrl.jumpToPhotoCull}
                  onClose={() => ctrl.setRightDockOpen(false)}
                />
              )}

              <MagneticWaveformTimeline
                bottomInset={insets.bottom}
                leftOffset={ctrl.leftDrawerOpen ? 252 : 12}
                rightOffset={ctrl.rightDockOpen ? 400 : 12}
                browseMode={ctrl.prefs.browseMode}
                tMinMs={ctrl.activeGraph.tMinMs}
                tMaxMs={ctrl.activeGraph.tMaxMs}
                cursorMs={ctrl.cursorMs}
                windowStartMs={ctrl.windowStartMs}
                windowEndMs={ctrl.windowEndMs}
                windowSpanMs={ctrl.windowSpanMs}
                buckets={ctrl.waveformBuckets}
                lanes={ctrl.activeGraph.lanes}
                soloLaneId={ctrl.soloLaneId}
                missingCount={ctrl.activeGraph.missingPoints.length}
                narrativeMeta={ctrl.narrativeMeta}
                isPlayingCruise={ctrl.motion.isPlayingCruise}
                isFinishedCruise={ctrl.motion.cruiseProgress >= 0.999}
                cruiseSpeed={ctrl.motion.cruiseSpeed}
                cruiseProgress={ctrl.motion.cruiseProgress}
                elapsedCruiseDurationMs={ctrl.motion.elapsedCruiseDurationMs}
                totalCruiseDurationMs={ctrl.motion.totalCruiseDurationMs}
                stationTickRatios={ctrl.motion.stationTickRatios}
                interruptedByGesture={ctrl.motion.interruptedByGesture}
                onSwitchMode={ctrl.switchBrowseMode}
                onScrubTimeMs={ctrl.scrubToTimeMs}
                onSeekCruiseProgress={ctrl.motion.seekCruiseProgress}
                onSeekSingleRatio={ctrl.seekSinglePhotoByRatio}
                onStepPhoto={ctrl.motion.stepPlaybackPhoto}
                onStepStay={ctrl.motion.stepPlaybackStay}
                onSelectWindowSpan={ctrl.setWindowSpanMs}
                onStepWindowWidth={ctrl.handleStepWindowWidth}
                onToggleCruisePlay={ctrl.motion.toggleCruisePlay}
                onResumeCruise={ctrl.motion.resumeCruiseFromCursor}
                onSelectCruiseSpeed={ctrl.motion.setCruiseSpeed}
                onOpenMissingDrawer={() => ctrl.setSpotPreviewMode('missing_drawer')}
              />
            </>
          ) : (
            <PhotoMapBottomDock
              bottomInset={insets.bottom}
              browseMode={ctrl.prefs.browseMode}
              tMinMs={ctrl.activeGraph.tMinMs}
              tMaxMs={ctrl.activeGraph.tMaxMs}
              cursorMs={ctrl.cursorMs}
              windowStartMs={ctrl.windowStartMs}
              windowEndMs={ctrl.windowEndMs}
              windowSpanMs={ctrl.windowSpanMs}
              points={ctrl.activeGraph.points}
              missingCount={ctrl.activeGraph.missingPoints.length}
              lanes={ctrl.activeGraph.lanes}
              primaryLaneId={ctrl.primaryLaneId}
              soloLaneId={ctrl.soloLaneId}
              focusedAssetId={ctrl.focusedAssetId}
              filmstripExpanded={ctrl.bottomFilmstripExpanded}
              narrativeMeta={ctrl.narrativeMeta}
              isPlayingCruise={ctrl.motion.isPlayingCruise}
              isFinishedCruise={ctrl.motion.cruiseProgress >= 0.999}
              cruiseSpeed={ctrl.motion.cruiseSpeed}
              cruiseProgress={ctrl.motion.cruiseProgress}
              elapsedCruiseDurationMs={ctrl.motion.elapsedCruiseDurationMs}
              totalCruiseDurationMs={ctrl.motion.totalCruiseDurationMs}
              stationTickRatios={ctrl.motion.stationTickRatios}
              interruptedByGesture={ctrl.motion.interruptedByGesture}
              onSwitchMode={ctrl.switchBrowseMode}
              onScrubTimeMs={ctrl.scrubToTimeMs}
              onSeekCruiseProgress={ctrl.motion.seekCruiseProgress}
              onSeekSingleRatio={ctrl.seekSinglePhotoByRatio}
              onSelectWindowSpan={ctrl.setWindowSpanMs}
              onToggleSoloLane={ctrl.setSoloLaneId}
              onSelectPoint={(pt) => ctrl.focusPointOnMap(pt)}
              onStepPhoto={ctrl.motion.stepPlaybackPhoto}
              onStepStay={ctrl.motion.stepPlaybackStay}
              onToggleFilmstrip={() => ctrl.setBottomFilmstripExpanded((v) => !v)}
              onToggleCruisePlay={ctrl.motion.toggleCruisePlay}
              onResumeCruise={ctrl.motion.resumeCruiseFromCursor}
              onSelectCruiseSpeed={ctrl.motion.setCruiseSpeed}
              onOpenMissingDrawer={() => ctrl.setSpotPreviewMode('missing_drawer')}
            />
          )}
        </>
      )}

      {/* 模态浮层：机身时差校准、数据源与索引设置、照片详情/全屏灯箱/无位置抽屉、键位速查 */}
      <CameraTimezoneModal
        visible={ctrl.tzModalOpen}
        cameraModels={ctrl.fullGraph.cameraModels}
        allPoints={[...ctrl.fullGraph.points, ...ctrl.fullGraph.missingPoints]}
        cameraOffsets={ctrl.cameraOffsets}
        shiftHints={ctrl.cameraShiftHints}
        onUpdateOffset={ctrl.updateCameraOffset}
        onResetAll={ctrl.resetAllCameraOffsets}
        onClose={() => ctrl.setTzModalOpen(false)}
      />

      <MapTourScopeAndSettingsSheet
        visible={ctrl.scopeSheetOpen}
        source={ctrl.source}
        nasCfg={ctrl.nasCfg}
        fotoSid={ctrl.fotoSid}
        nasScope={ctrl.nasScope}
        prefs={ctrl.prefs}
        indexSummary={ctrl.indexSummary}
        onApplySourceAndScope={ctrl.applySourceAndScope}
        onUpdatePrefs={ctrl.updatePrefs}
        onClearLocalCache={ctrl.clearAllLocalGeoCache}
        onClose={() => ctrl.setScopeSheetOpen(false)}
      />

      <PhotoSpotPreviewSheet
        mode={ctrl.spotPreviewMode}
        focusedPoint={ctrl.focusedPoint}
        points={ctrl.activeGraph.points}
        missingPoints={ctrl.activeGraph.missingPoints}
        stayNodes={ctrl.activeGraph.stayNodes}
        onSelectPoint={(pt) => ctrl.focusPointOnMap(pt)}
        onStepPoint={ctrl.stepSinglePoint}
        onJumpToPhotoCull={ctrl.jumpToPhotoCull}
        onClose={() => ctrl.setSpotPreviewMode('closed')}
      />

      <KeymapCheatSheetModal
        visible={ctrl.keymapOpen}
        onClose={() => ctrl.setKeymapOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: DesignTokens.surface.darkroom,
  },
  zenWrap: {
    position: 'absolute',
    right: 14,
    zIndex: 45,
  },
  zenCapsule: {
    paddingHorizontal: 4,
    paddingVertical: 4,
  },
  zenBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 30,
    paddingHorizontal: 12,
    borderRadius: DesignTokens.radius.pill,
  },
  zenText: {
    color: DesignTokens.text.primary,
    fontSize: 12,
    fontWeight: '700',
  },
  toastWrap: {
    position: 'absolute',
    left: 16,
    right: 16,
    zIndex: 36,
    alignItems: 'center',
  },
  toastCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    maxWidth: 520,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  toastText: {
    flex: 1,
    color: DesignTokens.text.primary,
    fontSize: 12,
    fontWeight: '600',
  },
  toastAction: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: DesignTokens.radius.pill,
    backgroundColor: 'rgba(77,163,255,0.2)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.text.accent,
  },
  toastActionText: {
    color: DesignTokens.text.accent,
    fontSize: 11,
    fontWeight: '700',
  },
  pressed: {
    opacity: DesignTokens.interactive.pressedOpacity,
    transform: [{ scale: DesignTokens.interactive.pressedScale }],
  },
});
