import { Ionicons } from '@expo/vector-icons';
import { Stack } from 'expo-router';
import { Pressable, Text, View } from 'react-native';

import { FloatingDebugOverlay } from '@/components/diagnostics/FloatingDebugOverlay';
import { ActionButton } from '@/components/ui';
import { AppTheme, computeMinTouchHitSlop } from '@/constants/theme';

import { cameraFlashStyles as styles } from './cameraFlashStyles';

type CameraPermissionViewProps = {
  canAskAgain: boolean;
  onRequestPermission: () => void;
  onOpenSettings: () => void;
  onBack: () => void;
};

export function CameraPermissionView({
  canAskAgain,
  onRequestPermission,
  onOpenSettings,
  onBack,
}: CameraPermissionViewProps) {
  return (
    <View style={styles.centered}>
      <Stack.Screen options={{ title: '手电筒相机', headerShown: false }} />
      <Ionicons name="camera-outline" size={48} color={AppTheme.textSecondary} />
      <Text style={styles.permissionTitle}>需要相机权限</Text>
      <Text style={styles.permissionText}>
        手电筒相机与化妆镜模式需要访问摄像头，用于照明预览、拍照与录像。
      </Text>
      <View style={styles.permissionButton}>
        <ActionButton
          label={canAskAgain ? '授权相机' : '打开系统设置'}
          fullWidth
          onPress={canAskAgain ? onRequestPermission : onOpenSettings}
        />
      </View>
      <Pressable
        style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
        accessibilityRole="button"
        hitSlop={computeMinTouchHitSlop(34)}
        onPress={onBack}>
        <Text style={styles.secondaryButtonText}>返回</Text>
      </Pressable>
      <FloatingDebugOverlay hostScope="modal-screen" />
    </View>
  );
}
