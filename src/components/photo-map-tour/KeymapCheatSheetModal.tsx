/**
 * Mac / iPad 妙控键盘左手黄金热区速查浮层（KeymapCheatSheetModal，按 ? 呼出）。
 * 键帽统一采用只读专属圆角 `DesignTokens.radius.xs (5)` 与 `pointerEvents="none"`。
 */
import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { ActionButton } from '@/components/ui';
import { computeMinTouchHitSlop, DesignTokens } from '@/constants/designTokens';

export interface KeymapCheatSheetModalProps {
  visible: boolean;
  onClose: () => void;
}

const KEYMAP_ROWS: ReadonlyArray<{
  keys: readonly string[];
  gesture: string;
  desc: string;
}> = [
  { keys: ['A', 'D', '←', '→'], gesture: '单击 / 长按', desc: '时间轴前后流动（长按流体加速滑行、松手阻尼停靠）' },
  { keys: ['Shift + A / D'], gesture: '单击', desc: '按停留点簇大步快跳' },
  { keys: ['W', 'S', '↑', '↓', ']', '['], gesture: '单击 / 长按', desc: '时间窗视野收窄聚焦 ↔ 展宽俯瞰（单张 ↔ 30m ↔ 2h ↔ 6h ↔ 24h ↔ 全程）' },
  { keys: ['Space'], gesture: '单击', desc: '时间轴弹性导演自动巡游 播放 / 暂停' },
  { keys: ['Q', 'E'], gesture: '单击', desc: '巡游态降速/升速（0.5x~4x）；非巡游态跳上一处/下一处停留点' },
  { keys: ['Tab'], gesture: '单击', desc: '并发时段一键 flyTo 互换主/副支线机位' },
  { keys: ['Shift + Tab'], gesture: '单击', desc: '跳回分叉时刻重走当前并发支线' },
  { keys: ['F', 'Shift + F'], gesture: '单击', desc: '展开/收起右侧检视舱 / 切换全屏大图灯箱' },
  { keys: ['C', 'R', 'G'], gesture: '单击', desc: '切换 2D↔3D 倾角 / 镜头归位锁回主线 / 切换全部↔仅 3★+ 精选' },
  { keys: ['1', '2', '3', '4', '5'], gesture: '单击', desc: '瞬切五套模式（单张 · 时间窗 · 整册 · 轨迹 · 巡游）' },
  { keys: ['`', 'Z', 'H', '?'], gesture: '单击', desc: '纯净沙盘 Zen Mode / 左侧远行篇章栏 / 键位速查表' },
];

const HIT_SLOP_28 = computeMinTouchHitSlop(28, 28);

export function KeymapCheatSheetModal({
  visible,
  onClose,
}: KeymapCheatSheetModalProps): React.JSX.Element {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.headerRow}>
            <View style={styles.titleGroup}>
              <Ionicons name="keypad-outline" size={17} color={DesignTokens.text.accent} />
              <Text style={styles.title}>Mac / iPad 左手黄金热区键位速查</Text>
            </View>
            <Pressable
              onPress={onClose}
              hitSlop={HIT_SLOP_28}
              accessibilityRole="button"
              accessibilityLabel="关闭快捷键速查浮层"
              style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
            >
              <Ionicons name="close" size={18} color={DesignTokens.text.secondary} />
            </Pressable>
          </View>

          <Text style={styles.subtitle}>
            右手搭触控板自由缩放漫游，左手自然置于 WASD 主键区完成时间推窗、视野呼吸与并发切机位。
          </Text>

          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.list}>
            {KEYMAP_ROWS.map((row, idx) => (
              <View key={idx} style={styles.row}>
                <View pointerEvents="none" style={styles.keysWrap}>
                  {row.keys.map((k) => (
                    <View key={k} style={styles.keycap}>
                      <Text style={styles.keycapText}>{k}</Text>
                    </View>
                  ))}
                </View>
                <View style={styles.descCol}>
                  <Text style={styles.descText}>{row.desc}</Text>
                  <Text style={styles.gestureText}>{row.gesture}</Text>
                </View>
              </View>
            ))}
          </ScrollView>

          <View style={styles.footer}>
            <ActionButton label="知道了" variant="primary" size="sm" onPress={onClose} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1, backgroundColor: DesignTokens.surface.overlayScrim,
    alignItems: 'center', justifyContent: 'center', padding: 16,
  },
  card: {
    width: '100%', maxWidth: 560, maxHeight: '86%', borderRadius: DesignTokens.radius.xxl,
    backgroundColor: DesignTokens.surface.card, borderWidth: 1, borderColor: DesignTokens.border.card,
    padding: 16, gap: 12,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  titleGroup: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  title: { color: DesignTokens.text.primary, fontSize: 16, fontWeight: '800' },
  closeBtn: { width: 30, height: 30, borderRadius: DesignTokens.radius.md, alignItems: 'center', justifyContent: 'center' },
  subtitle: { color: DesignTokens.text.secondary, fontSize: 12, lineHeight: 17 },
  list: { gap: 7, paddingBottom: 4 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 10, paddingVertical: 8,
    borderRadius: DesignTokens.radius.lg, backgroundColor: DesignTokens.surface.recessed,
    borderWidth: StyleSheet.hairlineWidth, borderColor: DesignTokens.readOnly.recessedBorder,
  },
  keysWrap: { width: 144, flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  keycap: {
    paddingHorizontal: 6, paddingVertical: 2.5, borderRadius: DesignTokens.radius.xs,
    backgroundColor: DesignTokens.readOnly.badgeNeutralBg,
    borderWidth: StyleSheet.hairlineWidth, borderColor: DesignTokens.readOnly.hairlineBorder,
  },
  keycapText: { color: DesignTokens.text.primary, fontSize: 11, fontWeight: '700', fontVariant: ['tabular-nums'] },
  descCol: { flex: 1, gap: 2 },
  descText: { color: DesignTokens.text.primary, fontSize: 12, fontWeight: '600', lineHeight: 16 },
  gestureText: { color: DesignTokens.text.tertiary, fontSize: 10 },
  footer: { flexDirection: 'row', justifyContent: 'flex-end' },
  pressed: { opacity: DesignTokens.interactive.pressedOpacity, transform: [{ scale: DesignTokens.interactive.pressedScale }] },
});
