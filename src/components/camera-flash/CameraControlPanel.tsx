import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import {
  ActivityIndicator,
  type LayoutChangeEvent,
  Pressable,
  Text,
  View,
} from 'react-native';

import { AppTheme } from '@/constants/theme';
import {
  type CaptureMode,
  type FocusStatus,
  formatRecordingDuration,
  type LensMode,
  type MicrophoneRecordingPolicy,
  type SavedCaptureFeedback,
} from '@/lib/camera-flash/cameraHelpers';

import { INLINE_LINK_HIT_SLOP, cameraFlashStyles as styles } from './cameraFlashStyles';

type CameraControlPanelProps = {
  isWide: boolean;
  bottomInset: number;
  mirrorIlluminated: boolean;
  macFallbackNotice: string | null;
  canSwitchMode: boolean;
  isMirrorMode: boolean;
  captureMode: CaptureMode;
  lastCapture: SavedCaptureFeedback | null;
  isRecording: boolean;
  isCapturingPhoto: boolean;
  shutterDisabled: boolean;
  lightEnabled: boolean;
  rearTorchEnabled: boolean;
  mirrorLightEnabled: boolean;
  cameraError: string | null;
  screenLightError: string | null;
  recordingSeconds: number;
  focusStatus: FocusStatus;
  focusLabel: string;
  micPolicy: MicrophoneRecordingPolicy;
  onLayout: (event: LayoutChangeEvent) => void;
  onModeChange: (mode: LensMode) => void;
  onCaptureModeChange: (mode: CaptureMode) => void;
  onPressLastCaptureOrCull: () => void;
  onPrimaryCapturePress: () => void;
  onToggleLight: () => void;
  onOpenSettings: () => void;
};

export function CameraControlPanel({
  isWide,
  bottomInset,
  mirrorIlluminated,
  macFallbackNotice,
  canSwitchMode,
  isMirrorMode,
  captureMode,
  lastCapture,
  isRecording,
  isCapturingPhoto,
  shutterDisabled,
  lightEnabled,
  rearTorchEnabled,
  mirrorLightEnabled,
  cameraError,
  screenLightError,
  recordingSeconds,
  focusStatus,
  focusLabel,
  micPolicy,
  onLayout,
  onModeChange,
  onCaptureModeChange,
  onPressLastCaptureOrCull,
  onPrimaryCapturePress,
  onToggleLight,
  onOpenSettings,
}: CameraControlPanelProps) {
  return (
    <View
      pointerEvents="box-none"
      style={[styles.bottomPanelHost, isWide && styles.bottomPanelHostWide]}>
      <View
        onLayout={onLayout}
        style={[
          styles.bottomPanel,
          isWide && styles.bottomPanelWide,
          mirrorIlluminated && styles.mirrorLightPanel,
          { paddingBottom: isWide ? 18 : bottomInset + 18 },
        ]}>
        {macFallbackNotice ? (
          <View
            style={[
              styles.macNoticeBanner,
              mirrorIlluminated && styles.macNoticeBannerMirror,
            ]}>
            <Ionicons
              name="laptop-outline"
              size={14}
              color={mirrorIlluminated ? '#334155' : AppTheme.accent}
            />
            <Text
              style={[
                styles.macNoticeText,
                mirrorIlluminated && styles.mirrorLightHint,
              ]}>
              {macFallbackNotice}
            </Text>
          </View>
        ) : null}

        {/* 镜头与补光场景切换：后置照明 / 前置化妆镜 */}
        <View
          style={[
            styles.modeSwitcher,
            mirrorIlluminated && styles.modeSwitcherMirror,
            !canSwitchMode && styles.disabledControl,
          ]}>
          <Pressable
            accessibilityLabel="后置照明"
            accessibilityRole="button"
            accessibilityState={{ selected: !isMirrorMode, disabled: !canSwitchMode }}
            disabled={!canSwitchMode}
            onPress={() => onModeChange('rear')}
            style={({ pressed }) => [
              styles.modeOption,
              !isMirrorMode && styles.modeOptionActive,
              pressed && canSwitchMode && styles.pressed,
            ]}>
            <Ionicons
              name="flashlight-outline"
              size={15}
              color={
                !isMirrorMode
                  ? '#fff'
                  : mirrorIlluminated
                    ? '#5F6570'
                    : AppTheme.textSecondary
              }
            />
            <Text
              style={[
                styles.modeText,
                mirrorIlluminated && styles.mirrorLightHint,
                !isMirrorMode && styles.modeTextActive,
              ]}>
              后置照明
            </Text>
          </Pressable>
          <Pressable
            accessibilityLabel="前置化妆镜"
            accessibilityRole="button"
            accessibilityState={{ selected: isMirrorMode, disabled: !canSwitchMode }}
            disabled={!canSwitchMode}
            onPress={() => onModeChange('mirror')}
            style={({ pressed }) => [
              styles.modeOption,
              isMirrorMode && styles.modeOptionActive,
              pressed && canSwitchMode && styles.pressed,
            ]}>
            <Ionicons
              name="person-outline"
              size={15}
              color={
                isMirrorMode
                  ? '#fff'
                  : mirrorIlluminated
                    ? '#5F6570'
                    : AppTheme.textSecondary
              }
            />
            <Text
              style={[
                styles.modeText,
                mirrorIlluminated && styles.mirrorLightHint,
                isMirrorMode && styles.modeTextActive,
              ]}>
              前置化妆镜
            </Text>
          </Pressable>
        </View>

        {/* 拍摄模式切换：拍照 / 录像 */}
        <View style={styles.captureModeRow}>
          <View
            style={[
              styles.captureModePill,
              mirrorIlluminated && styles.captureModePillMirror,
              !canSwitchMode && styles.disabledControl,
            ]}>
            <Pressable
              accessibilityLabel="拍照模式"
              accessibilityRole="button"
              accessibilityState={{
                selected: captureMode === 'picture',
                disabled: !canSwitchMode,
              }}
              disabled={!canSwitchMode}
              onPress={() => onCaptureModeChange('picture')}
              style={({ pressed }) => [
                styles.captureModeOption,
                captureMode === 'picture' && styles.captureModeOptionActive,
                pressed && canSwitchMode && styles.pressed,
              ]}>
              <Ionicons
                name="camera-outline"
                size={14}
                color={
                  captureMode === 'picture'
                    ? '#111318'
                    : mirrorIlluminated
                      ? '#5F6570'
                      : AppTheme.textSecondary
                }
              />
              <Text
                style={[
                  styles.captureModeText,
                  mirrorIlluminated && styles.mirrorLightHint,
                  captureMode === 'picture' && styles.captureModeTextActive,
                ]}>
                拍照
              </Text>
            </Pressable>
            <Pressable
              accessibilityLabel="录像模式"
              accessibilityRole="button"
              accessibilityState={{
                selected: captureMode === 'video',
                disabled: !canSwitchMode,
              }}
              disabled={!canSwitchMode}
              onPress={() => onCaptureModeChange('video')}
              style={({ pressed }) => [
                styles.captureModeOption,
                captureMode === 'video' && styles.captureModeOptionVideoActive,
                pressed && canSwitchMode && styles.pressed,
              ]}>
              <Ionicons
                name="videocam-outline"
                size={14}
                color={
                  captureMode === 'video'
                    ? '#fff'
                    : mirrorIlluminated
                      ? '#5F6570'
                      : AppTheme.textSecondary
                }
              />
              <Text
                style={[
                  styles.captureModeText,
                  mirrorIlluminated && styles.mirrorLightHint,
                  captureMode === 'video' && styles.captureModeTextVideoActive,
                ]}>
                录像
              </Text>
            </Pressable>
          </View>
        </View>

        {/* 主操控行：最近拍摄/去审片 | 快门/录像按钮 | 照明开关 */}
        <View style={styles.shutterRow}>
          <View style={styles.sideSlot}>
            <Pressable
              accessibilityLabel={
                lastCapture ? `查看最近拍摄：${lastCapture.label}` : '前往相册整理审片'
              }
              accessibilityRole="button"
              disabled={!lastCapture && isRecording}
              onPress={onPressLastCaptureOrCull}
              style={({ pressed }) => [
                styles.thumbSlotButton,
                mirrorIlluminated && styles.sideButtonMirror,
                !lastCapture && isRecording && styles.disabledControl,
                pressed && !(!lastCapture && isRecording) && styles.pressedScale,
              ]}>
              {lastCapture ? (
                lastCapture.kind === 'photo' ? (
                  <Image
                    source={{ uri: lastCapture.uri }}
                    style={styles.thumbSlotImage}
                    contentFit="cover"
                  />
                ) : (
                  <View style={styles.thumbSlotVideo}>
                    <Ionicons name="videocam" size={18} color="#fff" />
                    <Text style={styles.thumbSlotVideoTime}>
                      {formatRecordingDuration(lastCapture.durationSec ?? 0)}
                    </Text>
                  </View>
                )
              ) : (
                <Ionicons
                  name="albums-outline"
                  size={20}
                  color={mirrorIlluminated ? '#334155' : AppTheme.accent}
                />
              )}
            </Pressable>
            <Text
              style={[styles.sideCaption, mirrorIlluminated && styles.mirrorLightHint]}
              numberOfLines={1}>
              {lastCapture ? '最近拍摄' : '去审片'}
            </Text>
          </View>

          <Pressable
            accessibilityLabel={
              captureMode === 'picture'
                ? '拍照'
                : isRecording
                  ? '停止录像'
                  : '开始录像'
            }
            accessibilityRole="button"
            accessibilityState={{ disabled: shutterDisabled }}
            disabled={shutterDisabled}
            onPress={onPrimaryCapturePress}
            style={({ pressed }) => [
              styles.shutterOuter,
              mirrorIlluminated && styles.shutterOuterMirror,
              captureMode === 'video' && styles.shutterOuterVideo,
              shutterDisabled && styles.disabledControl,
              pressed && !shutterDisabled && styles.shutterPressed,
            ]}>
            {isCapturingPhoto ? (
              <ActivityIndicator
                color={captureMode === 'video' ? '#fff' : '#111318'}
              />
            ) : captureMode === 'picture' ? (
              <View
                style={[
                  styles.shutterInnerPhoto,
                  mirrorIlluminated && styles.shutterInnerPhotoMirror,
                ]}
              />
            ) : isRecording ? (
              <View style={styles.shutterInnerStop} />
            ) : (
              <View style={styles.shutterInnerRecord} />
            )}
          </Pressable>

          <View style={styles.sideSlot}>
            <Pressable
              accessibilityLabel={
                isMirrorMode
                  ? mirrorLightEnabled
                    ? '关闭屏幕补光'
                    : '开启屏幕补光'
                  : rearTorchEnabled
                    ? '关闭手电筒'
                    : '开启手电筒'
              }
              accessibilityRole="button"
              accessibilityState={{ selected: lightEnabled }}
              onPress={onToggleLight}
              style={({ pressed }) => [
                styles.lightToggleButton,
                mirrorIlluminated && styles.sideButtonMirror,
                lightEnabled && styles.lightToggleActive,
                pressed && styles.pressedScale,
              ]}>
              <Ionicons
                name={
                  isMirrorMode
                    ? lightEnabled
                      ? 'sunny'
                      : 'sunny-outline'
                    : lightEnabled
                      ? 'flashlight'
                      : 'flashlight-outline'
                }
                size={22}
                color={
                  lightEnabled
                    ? '#111318'
                    : mirrorIlluminated
                      ? '#111318'
                      : '#fff'
                }
              />
            </Pressable>
            <Text
              style={[styles.sideCaption, mirrorIlluminated && styles.mirrorLightHint]}
              numberOfLines={1}>
              {isMirrorMode
                ? lightEnabled
                  ? '关闭补光'
                  : '开启补光'
                : lightEnabled
                  ? '关闭照明'
                  : '开启照明'}
            </Text>
          </View>
        </View>

        {/* 状态栏与对焦/麦克风提示 */}
        <View style={styles.statusRow}>
          <View
            style={[
              styles.statusDot,
              isRecording
                ? styles.statusDotRecording
                : lightEnabled && styles.statusDotOn,
            ]}
          />
          <Text
            style={[styles.statusText, mirrorIlluminated && styles.mirrorLightText]}
            numberOfLines={1}>
            {cameraError
              ? '相机启动失败'
              : isRecording
                ? `录像中 ${formatRecordingDuration(recordingSeconds)}`
                : isMirrorMode
                  ? mirrorLightEnabled
                    ? '补光已开'
                    : '补光已关'
                  : rearTorchEnabled
                    ? '手电筒已开'
                    : '手电筒已关'}
          </Text>
          <View
            style={[
              styles.focusPill,
              focusStatus === 'focusing' && styles.focusPillActive,
              mirrorIlluminated && styles.focusPillMirror,
            ]}>
            <Text
              style={[
                styles.focusPillText,
                focusStatus === 'focusing' && styles.focusPillTextActive,
                mirrorIlluminated && styles.mirrorLightText,
              ]}>
              {focusLabel}
            </Text>
          </View>
          <Text
            style={[styles.hintText, mirrorIlluminated && styles.mirrorLightHint]}
            numberOfLines={1}>
            点按对焦 · 双指缩放
          </Text>
        </View>

        {captureMode === 'video' && micPolicy.statusNote ? (
          <View style={styles.micNoteRow}>
            <Text
              style={[styles.platformNote, mirrorIlluminated && styles.mirrorLightHint]}
              numberOfLines={1}>
              {micPolicy.statusNote}
            </Text>
            {micPolicy.needsSettingsRedirect ? (
              <Pressable
                accessibilityLabel="打开设置开启麦克风"
                accessibilityRole="button"
                hitSlop={INLINE_LINK_HIT_SLOP}
                style={({ pressed }) => [styles.inlineLinkBtn, pressed && styles.pressed]}
                onPress={onOpenSettings}>
                <Text style={styles.inlineLinkText}>去设置</Text>
                <Ionicons name="chevron-forward" size={12} color={AppTheme.accent} />
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {cameraError ? <Text style={styles.errorText}>{cameraError}</Text> : null}
        {screenLightError && isMirrorMode ? (
          <Text style={styles.errorText}>{screenLightError}</Text>
        ) : null}
      </View>
    </View>
  );
}
