import { Ionicons } from '@expo/vector-icons';
import {
  Accelerometer,
  Barometer,
  Gyroscope,
  LightSensor,
  Magnetometer,
} from 'expo-sensors';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { SectionHeader } from '@/components/SectionHeader';
import { AppLayout, AppTheme } from '@/constants/theme';
import {
  computeTiltAndCompass,
  type Vector3,
} from '@/lib/device-info/deviceDiagnostics';
import type { SensorSampleIntervalMs } from '@/lib/diagnostics/perfMonitorModel';

const ZERO_VECTOR: Vector3 = { x: 0, y: 0, z: 0 };

interface SensorSnapshotState {
  accel: Vector3;
  gyro: Vector3;
  magnet: Vector3;
  pressureHpa: number | null;
  illuminanceLx: number | null;
}

const INITIAL_SENSOR_STATE: SensorSnapshotState = {
  accel: ZERO_VECTOR,
  gyro: ZERO_VECTOR,
  magnet: ZERO_VECTOR,
  pressureHpa: null,
  illuminanceLx: null,
};

interface SensorLabSectionProps {
  enabled: boolean;
  active: boolean;
  intervalMs: SensorSampleIntervalMs;
  onToggleEnabled: (next: boolean) => void;
  onChangeInterval: (next: SensorSampleIntervalMs) => void;
}

/**
 * 独立 `React.memo` 传感器实验室组件：
 * - 默认关闭（零原生传感器订阅、零渲染开销）；
 * - 开启且页面处于前台聚焦时，按 `intervalMs`（默认 300ms）合并多路传感器读数为单次批量 `setState`，
 *   避免 32 次/秒根组件全页重渲染。
 */
export const SensorLabSection = React.memo(function SensorLabSection({
  enabled,
  active,
  intervalMs,
  onToggleEnabled,
  onChangeInterval,
}: SensorLabSectionProps) {
  const [motionSensorStatus, setMotionSensorStatus] = useState<
    'idle' | 'checking' | 'available' | 'partial' | 'unavailable'
  >(() => (Platform.OS === 'web' ? 'unavailable' : 'idle'));
  const [snapshot, setSnapshot] = useState<SensorSnapshotState>(INITIAL_SENSOR_STATE);

  const pendingRef = useRef<SensorSnapshotState>(INITIAL_SENSOR_STATE);
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (Platform.OS === 'web') {
      setMotionSensorStatus('unavailable');
      return;
    }
    if (!enabled) {
      setMotionSensorStatus('idle');
      return;
    }
    if (!active) {
      return;
    }

    setMotionSensorStatus('checking');
    const subs: Array<{ remove: () => void }> = [];
    let cancelled = false;
    dirtyRef.current = false;

    const mark = () => {
      dirtyRef.current = true;
    };

    const flushTimer = setInterval(() => {
      if (!dirtyRef.current) return;
      dirtyRef.current = false;
      const latest = pendingRef.current;
      setSnapshot({
        accel: latest.accel,
        gyro: latest.gyro,
        magnet: latest.magnet,
        pressureHpa: latest.pressureHpa,
        illuminanceLx: latest.illuminanceLx,
      });
    }, intervalMs);

    void (async () => {
      const [accelOk, gyroOk, magnetOk] = await Promise.all([
        Accelerometer.isAvailableAsync().catch(() => false),
        Gyroscope.isAvailableAsync().catch(() => false),
        Magnetometer.isAvailableAsync().catch(() => false),
      ]);
      if (cancelled) return;

      const availableCount = Number(accelOk) + Number(gyroOk) + Number(magnetOk);
      setMotionSensorStatus(
        availableCount === 3
          ? 'available'
          : availableCount === 0
            ? 'unavailable'
            : 'partial',
      );

      if (accelOk) {
        Accelerometer.setUpdateInterval(intervalMs);
        subs.push(
          Accelerometer.addListener((data) => {
            pendingRef.current.accel = data;
            mark();
          }),
        );
      }
      if (gyroOk) {
        Gyroscope.setUpdateInterval(intervalMs);
        subs.push(
          Gyroscope.addListener((data) => {
            pendingRef.current.gyro = data;
            mark();
          }),
        );
      }
      if (magnetOk) {
        Magnetometer.setUpdateInterval(intervalMs);
        subs.push(
          Magnetometer.addListener((data) => {
            pendingRef.current.magnet = data;
            mark();
          }),
        );
      }
    })();

    Barometer.isAvailableAsync()
      .then((ok) => {
        if (!ok || cancelled) return;
        Barometer.setUpdateInterval(Math.max(500, intervalMs));
        subs.push(
          Barometer.addListener((data) => {
            pendingRef.current.pressureHpa = data.pressure;
            mark();
          }),
        );
      })
      .catch(() => {});

    if (Platform.OS === 'android') {
      LightSensor.isAvailableAsync()
        .then((ok) => {
          if (!ok || cancelled) return;
          LightSensor.setUpdateInterval(Math.max(500, intervalMs));
          subs.push(
            LightSensor.addListener((data) => {
              pendingRef.current.illuminanceLx = data.illuminance;
              mark();
            }),
          );
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
      clearInterval(flushTimer);
      subs.forEach((s) => s.remove());
    };
  }, [active, enabled, intervalMs]);

  const tilt = useMemo(
    () => computeTiltAndCompass(snapshot.accel, snapshot.magnet),
    [snapshot.accel, snapshot.magnet],
  );

  return (
    <View style={styles.section}>
      <SectionHeader title={enabled ? '传感器实验室 · 实时' : '传感器实验室 · 已休眠'} />
      <View style={styles.card}>
        <View style={styles.sensorControls}>
          <Pressable
            style={[styles.toolChip, enabled && styles.toolChipActive]}
            onPress={() => onToggleEnabled(!enabled)}
          >
            <Ionicons
              name={enabled ? 'pause-outline' : 'play-outline'}
              size={14}
              color={enabled ? AppTheme.accent : AppTheme.textSecondary}
            />
            <Text style={[styles.toolChipText, enabled && styles.toolChipTextActive]}>
              {enabled ? '采集中 · 点击暂停' : '已关闭 · 点击开启'}
            </Text>
          </Pressable>

          <Pressable
            style={styles.toolChip}
            onPress={() => onChangeInterval(intervalMs === 300 ? 100 : 300)}
          >
            <Text style={styles.toolChipText}>
              间隔 {intervalMs}ms{intervalMs === 300 ? ' (省电)' : ' (高频)'}
            </Text>
          </Pressable>
        </View>

        {!enabled ? (
          <View style={styles.idleNotice}>
            <Ionicons name="leaf-outline" size={16} color={AppTheme.success} />
            <Text style={styles.idleNoticeText}>
              默认关闭加速度计、陀螺仪、磁力计与气压计订阅，仅在排查姿态或硬件问题时按需开启。
            </Text>
          </View>
        ) : (
          <>
            <View style={styles.levelLabRow}>
              <View style={styles.levelTarget}>
                <View style={styles.levelCrossH} />
                <View style={styles.levelCrossV} />
                <View
                  style={[
                    styles.levelBubble,
                    {
                      backgroundColor: tilt.isLevel ? AppTheme.success : AppTheme.accent,
                      transform: [
                        { translateX: tilt.bubbleX * 34 },
                        { translateY: tilt.bubbleY * 34 },
                      ],
                    },
                  ]}
                />
              </View>

              <View style={styles.levelReadout}>
                <Text style={styles.levelTitle}>
                  电子水平仪 {tilt.isLevel ? '· 已水平' : ''}
                </Text>
                <Text style={styles.levelMeta}>
                  俯仰 {tilt.pitchDeg.toFixed(1)}° · 横滚 {tilt.rollDeg.toFixed(1)}°
                </Text>
                <Text style={styles.levelMeta}>合加速度 |G| {tilt.gForce.toFixed(2)} g</Text>
                <Text style={styles.levelCompass}>
                  电子罗盘：{tilt.headingDeg != null ? `${tilt.headingDeg}° ${tilt.cardinal}` : '—'}
                </Text>
              </View>
            </View>

            {motionSensorStatus === 'unavailable' || motionSensorStatus === 'partial' ? (
              <View style={styles.sensorFallbackNotice}>
                <Ionicons
                  name="information-circle-outline"
                  size={15}
                  color={AppTheme.accentWarm}
                />
                <Text style={styles.sensorFallbackText}>
                  当前设备（如 Mac / 桌面端）未配备部分运动传感器，以下读数保持静默
                </Text>
              </View>
            ) : null}

            <View style={styles.sensorGrid}>
              <SensorTriAxisCard title="加速度计 (g)" vector={snapshot.accel} />
              <SensorTriAxisCard title="陀螺仪 (rad/s)" vector={snapshot.gyro} />
              <SensorTriAxisCard title="磁力计 (μT)" vector={snapshot.magnet} />
            </View>

            {snapshot.pressureHpa != null || snapshot.illuminanceLx != null ? (
              <View style={styles.envSensorRow}>
                {snapshot.pressureHpa != null ? (
                  <Text style={styles.envSensorText}>
                    气压计：{snapshot.pressureHpa.toFixed(1)} hPa
                  </Text>
                ) : null}
                {snapshot.illuminanceLx != null ? (
                  <Text style={styles.envSensorText}>
                    环境照度：{Math.round(snapshot.illuminanceLx)} lx
                  </Text>
                ) : null}
              </View>
            ) : null}
          </>
        )}
      </View>
    </View>
  );
});

const SensorTriAxisCard = React.memo(function SensorTriAxisCard({
  title,
  vector,
}: {
  title: string;
  vector: Vector3;
}) {
  return (
    <View style={styles.sensorCard}>
      <Text style={styles.sensorTitle}>{title}</Text>
      <Text style={styles.sensorData}>X: {vector.x.toFixed(2)}</Text>
      <Text style={styles.sensorData}>Y: {vector.y.toFixed(2)}</Text>
      <Text style={styles.sensorData}>Z: {vector.z.toFixed(2)}</Text>
    </View>
  );
});

const styles = StyleSheet.create({
  section: {
    gap: 10,
  },
  card: {
    backgroundColor: AppTheme.surface,
    borderRadius: AppLayout.cardRadius,
    borderWidth: 1,
    borderColor: AppTheme.border,
    overflow: 'hidden',
    padding: 4,
  },
  sensorControls: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
    paddingHorizontal: 10,
    paddingTop: 8,
    paddingBottom: 10,
  },
  toolChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  toolChipActive: {
    borderColor: AppTheme.accent,
    backgroundColor: 'rgba(77, 163, 255, 0.14)',
  },
  toolChipText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  toolChipTextActive: {
    color: AppTheme.accent,
  },
  idleNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 10,
    marginBottom: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: 'rgba(74, 222, 128, 0.08)',
    borderWidth: 1,
    borderColor: 'rgba(74, 222, 128, 0.24)',
  },
  idleNoticeText: {
    flex: 1,
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  levelLabRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 12,
    paddingBottom: 12,
  },
  levelTarget: {
    width: 84,
    height: 84,
    borderRadius: 42,
    backgroundColor: AppTheme.background,
    borderWidth: 1,
    borderColor: AppTheme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  levelCrossH: {
    position: 'absolute',
    width: '80%',
    height: 1,
    backgroundColor: AppTheme.border,
  },
  levelCrossV: {
    position: 'absolute',
    width: 1,
    height: '80%',
    backgroundColor: AppTheme.border,
  },
  levelBubble: {
    width: 14,
    height: 14,
    borderRadius: 7,
  },
  levelReadout: {
    flex: 1,
    gap: 3,
  },
  levelTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  levelMeta: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  levelCompass: {
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '700',
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  sensorFallbackNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 10,
    marginBottom: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: 'rgba(255, 179, 71, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(255, 179, 71, 0.28)',
  },
  sensorFallbackText: {
    flex: 1,
    color: AppTheme.accentWarm,
    fontSize: 12,
    lineHeight: 17,
  },
  sensorGrid: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 10,
    paddingBottom: 10,
  },
  sensorCard: {
    flex: 1,
    backgroundColor: AppTheme.surfaceElevated,
    borderRadius: 10,
    padding: 10,
    gap: 4,
  },
  sensorTitle: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '700',
    marginBottom: 2,
  },
  sensorData: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  envSensorRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    paddingHorizontal: 12,
    paddingBottom: 10,
  },
  envSensorText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
});
