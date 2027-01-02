import { Ionicons } from '@expo/vector-icons';
import {
  type LayoutChangeEvent,
  Pressable,
  type StyleProp,
  Text,
  View,
  type ViewStyle,
} from 'react-native';
import Animated, { type AnimatedStyle } from 'react-native-reanimated';

import { AppTheme } from '@/constants/theme';
import {
  type CaptureMode,
  formatRecordingDuration,
} from '@/lib/camera-flash/cameraHelpers';

import { TOP_PILL_HIT_SLOP, cameraFlashStyles as styles } from './cameraFlashStyles';

type CameraTopHudProps = {
  topInset: number;
  isMirrorMode: boolean;
  mirrorIlluminated: boolean;
  isRecording: boolean;
  recordingSeconds: number;
  captureMode: CaptureMode;
  micMuted: boolean;
  zoomed: boolean;
  zoomBadgeLabel: string;
  animatedRecordingDotStyle: StyleProp<AnimatedStyle<StyleProp<ViewStyle>>>;
  onLayout: (event: LayoutChangeEvent) => void;
  onBackPress: () => void;
  onMicTogglePress: () => void;
  onResetZoom: () => void;
};

export function CameraTopHud({
  topInset,
  isMirrorMode,
  mirrorIlluminated,
  isRecording,
  recordingSeconds,
  captureMode,
  micMuted,
  zoomed,
  zoomBadgeLabel,
  animatedRecordingDotStyle,
  onLayout,
  onBackPress,
  onMicTogglePress,
  onResetZoom,
}: CameraTopHudProps) {
  return (
    <View
      onLayout={onLayout}
      style={[styles.topBar, { paddingTop: topInset + 4 }]}
      pointerEvents="box-none">
      <Pressable
        accessibilityLabel="返回"
        accessibilityRole="button"
        style={({ pressed }) => [styles.backButton, pressed && styles.pressed]}
        onPress={onBackPress}
        hitSlop={8}>
        <Ionicons name="chevron-back" size={24} color="#fff" />
      </Pressable>

      {isRecording ? (
        <View style={styles.recordingBadge} accessibilityLiveRegion="polite">
          <Animated.View style={[styles.recordingDot, animatedRecordingDotStyle]} />
          <Text style={styles.recordingLabel}>REC</Text>
          <Text style={styles.recordingTimer}>
            {formatRecordingDuration(recordingSeconds)}
          </Text>
          {micMuted ? <Text style={styles.recordingMuteTag}>静音</Text> : null}
        </View>
      ) : (
        <Text
          style={[styles.topTitle, mirrorIlluminated && styles.mirrorLightText]}
          numberOfLines={1}>
          {isMirrorMode ? '化妆镜' : '手电筒相机'}
        </Text>
      )}

      <View style={styles.topRightGroup} pointerEvents="box-none">
        {captureMode === 'video' ? (
          <Pressable
            accessibilityLabel={micMuted ? '开启录像声音或授权麦克风' : '静音录像'}
            accessibilityRole="button"
            disabled={isRecording}
            hitSlop={TOP_PILL_HIT_SLOP}
            onPress={onMicTogglePress}
            style={({ pressed }) => [
              styles.topPillButton,
              micMuted && styles.topPillButtonWarn,
              isRecording && styles.disabledControl,
              pressed && !isRecording && styles.pressed,
            ]}>
            <Ionicons
              name={micMuted ? 'mic-off' : 'mic'}
              size={15}
              color={micMuted ? AppTheme.accentWarm : '#fff'}
            />
          </Pressable>
        ) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            zoomed ? `复位变焦至 1.0×（当前 ${zoomBadgeLabel}）` : '当前未缩放 1.0×'
          }
          disabled={!zoomed}
          hitSlop={TOP_PILL_HIT_SLOP}
          onPress={onResetZoom}
          style={({ pressed }) => [
            styles.zoomBadge,
            zoomed && styles.zoomBadgeActive,
            pressed && zoomed && styles.pressed,
          ]}>
          <Text style={[styles.zoomText, zoomed && styles.zoomTextActive]}>
            {zoomBadgeLabel}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
