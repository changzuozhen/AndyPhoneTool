/**
 * 高对比度纯原生 QR Code 矩阵渲染组件：
 * - 使用游程合并（run-length merge）绘制每一行的连续深色模块，显著减少 View 数量且无 WebView 开销；
 * - 固定 4 模块白色静区（quiet zone），整数像素模块边长保证无亚像素模糊，iPhone/iPad/Android/Web 均可秒扫。
 */
import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { encodeQrMatrix, type QrEccLevel } from '@/lib/handoff/qrEncoder';

interface Props {
  value: string;
  size?: number;
  ecc?: QrEccLevel;
  quietZoneModules?: number;
  accessibilityLabel?: string;
}

interface DarkRun {
  row: number;
  startCol: number;
  length: number;
}

export function QrCodeMatrix({
  value,
  size = 228,
  ecc = 'M',
  quietZoneModules = 4,
  accessibilityLabel = '跨设备接续二维码',
}: Props) {
  const encoded = useMemo(() => {
    if (!value) {
      return { ok: false as const, error: '暂无二维码内容' };
    }
    try {
      const matrix = encodeQrMatrix(value, ecc);
      const runs: DarkRun[] = [];
      for (let r = 0; r < matrix.size; r += 1) {
        const line = matrix.modules[r];
        let c = 0;
        while (c < matrix.size) {
          if (!line[c]) {
            c += 1;
            continue;
          }
          const start = c;
          while (c < matrix.size && line[c]) {
            c += 1;
          }
          runs.push({ row: r, startCol: start, length: c - start });
        }
      }
      return { ok: true as const, matrix, runs };
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : '二维码编码失败',
      };
    }
  }, [value, ecc]);

  if (!encoded.ok) {
    return (
      <View
        style={[
          styles.errorCard,
          { width: size, height: size },
        ]}
      >
        <Text style={styles.errorText}>{encoded.error}</Text>
      </View>
    );
  }

  const totalModules = encoded.matrix.size + quietZoneModules * 2;
  const modulePx = Math.max(2, Math.floor(size / totalModules));
  const canvasPx = totalModules * modulePx;
  const offsetPx = quietZoneModules * modulePx;

  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
      style={[
        styles.card,
        {
          width: canvasPx,
          height: canvasPx,
        },
      ]}
    >
      <View
        style={[
          styles.grid,
          {
            left: offsetPx,
            top: offsetPx,
            width: encoded.matrix.size * modulePx,
            height: encoded.matrix.size * modulePx,
          },
        ]}
      >
        {encoded.runs.map((run) => (
          <View
            key={`${run.row}:${run.startCol}`}
            style={{
              position: 'absolute',
              left: run.startCol * modulePx,
              top: run.row * modulePx,
              width: run.length * modulePx,
              height: modulePx,
              backgroundColor: '#000000',
            }}
          />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    overflow: 'hidden',
    position: 'relative',
  },
  grid: {
    position: 'absolute',
  },
  errorCard: {
    backgroundColor: '#1F2430',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#3A4050',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  errorText: {
    color: '#FF9A9A',
    fontSize: 12,
    textAlign: 'center',
    lineHeight: 18,
  },
});
