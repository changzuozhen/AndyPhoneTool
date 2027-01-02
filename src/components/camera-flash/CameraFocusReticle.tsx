import { Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { type AnimatedStyle } from 'react-native-reanimated';

import type { FocusStatus } from '@/lib/camera-flash/cameraHelpers';

import { cameraFlashStyles as styles } from './cameraFlashStyles';

type CameraFocusReticleProps = {
  showIdleRing: boolean;
  focusStatus: FocusStatus;
  animatedStyle: StyleProp<AnimatedStyle<StyleProp<ViewStyle>>>;
};

export function CameraFocusReticle({
  showIdleRing,
  focusStatus,
  animatedStyle,
}: CameraFocusReticleProps) {
  return (
    <>
      {showIdleRing ? (
        <View style={[styles.idleFocusRing, styles.idleFocusRingCenter]} pointerEvents="none">
          <View style={styles.idleCornerTL} />
          <View style={styles.idleCornerTR} />
          <View style={styles.idleCornerBL} />
          <View style={styles.idleCornerBR} />
        </View>
      ) : null}

      <Animated.View pointerEvents="none" style={[styles.tapFocusReticle, animatedStyle]}>
        <View style={styles.focusCornerTL} />
        <View style={styles.focusCornerTR} />
        <View style={styles.focusCornerBL} />
        <View style={styles.focusCornerBR} />
        <View style={styles.focusCenterDot} />
        <View style={styles.focusBadgeTag}>
          <Text style={styles.focusBadgeText}>
            {focusStatus === 'focusing' ? 'AF' : '已对焦'}
          </Text>
        </View>
      </Animated.View>
    </>
  );
}
