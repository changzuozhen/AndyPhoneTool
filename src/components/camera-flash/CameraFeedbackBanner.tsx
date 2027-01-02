import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

import { AppTheme } from '@/constants/theme';
import {
  formatRecordingDuration,
  type SavedCaptureFeedback,
} from '@/lib/camera-flash/cameraHelpers';

import { SETTINGS_CHIP_HIT_SLOP, cameraFlashStyles as styles } from './cameraFlashStyles';

export type FeedbackBanner =
  | {
      kind: 'saving';
      message: string;
    }
  | {
      kind: 'saved';
      capture: SavedCaptureFeedback;
    }
  | {
      kind: 'error';
      message: string;
      showSettingsButton?: boolean;
    };

type CameraFeedbackBannerProps = {
  banner: FeedbackBanner;
  bottomOffset: number;
  mirrorIlluminated: boolean;
  onDismiss: () => void;
  onOpenSettings: () => void;
};

export function CameraFeedbackBanner({
  banner,
  bottomOffset,
  mirrorIlluminated,
  onDismiss,
  onOpenSettings,
}: CameraFeedbackBannerProps) {
  return (
    <View
      style={[styles.feedbackWrapper, { bottom: bottomOffset }]}
      pointerEvents="box-none">
      <View
        style={[
          styles.feedbackPill,
          banner.kind === 'error' && styles.feedbackPillError,
          mirrorIlluminated && banner.kind !== 'error' && styles.feedbackPillMirror,
        ]}>
        {banner.kind === 'saving' ? (
          <>
            <ActivityIndicator size="small" color={AppTheme.accent} />
            <Text
              style={[styles.feedbackText, mirrorIlluminated && styles.mirrorLightText]}
              numberOfLines={2}>
              {banner.message}
            </Text>
          </>
        ) : banner.kind === 'saved' ? (
          <>
            {banner.capture.kind === 'photo' ? (
              <Image
                source={{ uri: banner.capture.uri }}
                style={styles.feedbackThumb}
                contentFit="cover"
              />
            ) : (
              <View style={styles.feedbackVideoThumb}>
                <Ionicons name="videocam" size={16} color="#fff" />
                {typeof banner.capture.durationSec === 'number' ? (
                  <Text style={styles.feedbackVideoDuration}>
                    {formatRecordingDuration(banner.capture.durationSec)}
                  </Text>
                ) : null}
              </View>
            )}
            <View style={styles.feedbackBody}>
              <View style={styles.feedbackTitleRow}>
                <Ionicons name="checkmark-circle" size={14} color={AppTheme.success} />
                <Text
                  style={[styles.feedbackText, mirrorIlluminated && styles.mirrorLightText]}
                  numberOfLines={2}>
                  {banner.capture.label}
                </Text>
              </View>
            </View>
            <Pressable
              accessibilityLabel="关闭提示"
              accessibilityRole="button"
              hitSlop={8}
              style={({ pressed }) => [pressed && styles.pressed]}
              onPress={onDismiss}>
              <Ionicons
                name="close"
                size={16}
                color={mirrorIlluminated ? '#5F6570' : AppTheme.textSecondary}
              />
            </Pressable>
          </>
        ) : (
          <>
            <Ionicons name="alert-circle" size={18} color={AppTheme.danger} />
            <Text style={styles.feedbackErrorText} numberOfLines={2}>
              {banner.message}
            </Text>
            {banner.showSettingsButton ? (
              <Pressable
                accessibilityLabel="前往系统设置"
                accessibilityRole="button"
                hitSlop={SETTINGS_CHIP_HIT_SLOP}
                style={({ pressed }) => [styles.settingsChip, pressed && styles.pressed]}
                onPress={onOpenSettings}>
                <Text style={styles.settingsChipText}>去设置</Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityLabel="关闭错误提示"
              accessibilityRole="button"
              hitSlop={8}
              style={({ pressed }) => [pressed && styles.pressed]}
              onPress={onDismiss}>
              <Ionicons name="close" size={16} color="#F3D6D6" />
            </Pressable>
          </>
        )}
      </View>
    </View>
  );
}
