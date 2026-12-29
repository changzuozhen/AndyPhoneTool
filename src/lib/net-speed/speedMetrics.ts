export type OverlayDisplayStyle = 'sparkline' | 'compact' | 'minimal';

export type SpeedUnitMode = 'byte' | 'bit';

export type OverlayLinkType = 'wifi' | 'cellular' | 'ethernet' | 'unknown';

export type SpeedHistoryPoint = {
  timestamp: number;
  downloadBps: number;
  uploadBps: number;
};

export type LatencyGrade = 'excellent' | 'good' | 'fair' | 'poor' | 'offline';

export type LatencyProbeResult = {
  id: string;
  label: string;
  url: string;
  rttMs: number | null;
  jitterMs: number;
  grade: LatencyGrade;
  gradeLabel: string;
  ok: boolean;
  error?: string;
};

export type SparklineSeries = {
  maxScaleBps: number;
  downloadRatios: number[];
  uploadRatios: number[];
  isIdle: boolean;
  avgDownloadBps: number;
  avgUploadBps: number;
  peakDownloadBps: number;
  peakUploadBps: number;
};

/**
 * 按字节速率或比特速率格式化实时网速，分离数值与单位便于排版。
 */
export function formatSpeedByUnit(
  bytesPerSecond: number,
  unitMode: SpeedUnitMode = 'byte',
): { value: string; unit: string; text: string } {
  const safeBps = Number.isFinite(bytesPerSecond) && bytesPerSecond > 0 ? bytesPerSecond : 0;

  if (unitMode === 'bit') {
    const bitsPerSecond = safeBps * 8;
    if (bitsPerSecond < 1000) {
      const value = `${Math.round(bitsPerSecond)}`;
      return { value, unit: 'bps', text: `${value} bps` };
    }
    const kbps = bitsPerSecond / 1000;
    if (kbps < 1000) {
      const value = kbps.toFixed(1);
      return { value, unit: 'Kbps', text: `${value} Kbps` };
    }
    const mbps = kbps / 1000;
    if (mbps < 1000) {
      const value = mbps.toFixed(1);
      return { value, unit: 'Mbps', text: `${value} Mbps` };
    }
    const gbps = mbps / 1000;
    const value = gbps.toFixed(2);
    return { value, unit: 'Gbps', text: `${value} Gbps` };
  }

  if (safeBps < 1024) {
    const value = `${Math.round(safeBps)}`;
    return { value, unit: 'B/s', text: `${value} B/s` };
  }
  const kb = safeBps / 1024;
  if (kb < 1024) {
    const value = kb.toFixed(1);
    return { value, unit: 'KB/s', text: `${value} KB/s` };
  }
  const mb = kb / 1024;
  if (mb < 1024) {
    const value = mb.toFixed(1);
    return { value, unit: 'MB/s', text: `${value} MB/s` };
  }
  const gb = mb / 1024;
  const value = gb.toFixed(2);
  return { value, unit: 'GB/s', text: `${value} GB/s` };
}

/**
 * 格式化累计流量字节数。
 */
export function formatTrafficTotal(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (safe < 1024) {
    return `${Math.round(safe)} B`;
  }
  const kb = safe / 1024;
  if (kb < 1024) {
    return `${kb.toFixed(1)} KB`;
  }
  const mb = kb / 1024;
  if (mb < 1024) {
    return `${mb.toFixed(1)} MB`;
  }
  return `${(mb / 1024).toFixed(2)} GB`;
}

/**
 * 追加一条采样到固定长度滑窗队列中（默认保留 60 个采样点）。
 */
export function appendSpeedHistory(
  history: SpeedHistoryPoint[],
  point: SpeedHistoryPoint,
  maxPoints = 60,
): SpeedHistoryPoint[] {
  const limit = Math.max(1, Math.floor(maxPoints));
  const sanitized: SpeedHistoryPoint = {
    timestamp: point.timestamp,
    downloadBps: Number.isFinite(point.downloadBps) && point.downloadBps > 0 ? point.downloadBps : 0,
    uploadBps: Number.isFinite(point.uploadBps) && point.uploadBps > 0 ? point.uploadBps : 0,
  };
  const next = [...history, sanitized];
  if (next.length <= limit) {
    return next;
  }
  return next.slice(next.length - limit);
}

/**
 * 计算自适应量程下的波形归一化比例，防止小底噪占满图表高度，并判断连续闲时状态。
 */
export function computeSparklineSeries(
  history: SpeedHistoryPoint[],
  minScaleBps = 16 * 1024,
): SparklineSeries {
  if (history.length === 0) {
    return {
      maxScaleBps: minScaleBps,
      downloadRatios: [],
      uploadRatios: [],
      isIdle: true,
      avgDownloadBps: 0,
      avgUploadBps: 0,
      peakDownloadBps: 0,
      peakUploadBps: 0,
    };
  }

  let peakDownloadBps = 0;
  let peakUploadBps = 0;
  let sumDownload = 0;
  let sumUpload = 0;

  for (const item of history) {
    const down = Math.max(0, item.downloadBps);
    const up = Math.max(0, item.uploadBps);
    if (down > peakDownloadBps) peakDownloadBps = down;
    if (up > peakUploadBps) peakUploadBps = up;
    sumDownload += down;
    sumUpload += up;
  }

  const maxObserved = Math.max(peakDownloadBps, peakUploadBps);
  const maxScaleBps = Math.max(minScaleBps, maxObserved);

  const downloadRatios = history.map((item) =>
    Math.min(1, Math.max(0, item.downloadBps / maxScaleBps)),
  );
  const uploadRatios = history.map((item) =>
    Math.min(1, Math.max(0, item.uploadBps / maxScaleBps)),
  );

  const tail = history.slice(-4);
  const isIdle = tail.every((item) => item.downloadBps < 1024 && item.uploadBps < 1024);

  return {
    maxScaleBps,
    downloadRatios,
    uploadRatios,
    isIdle,
    avgDownloadBps: sumDownload / history.length,
    avgUploadBps: sumUpload / history.length,
    peakDownloadBps,
    peakUploadBps,
  };
}

/**
 * 计算相邻 RTT 样本的平均抖动（ms）。
 */
export function computeJitterMs(rttSamplesMs: number[]): number {
  const valid = rttSamplesMs.filter((v) => Number.isFinite(v) && v >= 0);
  if (valid.length < 2) {
    return 0;
  }
  let diffSum = 0;
  for (let i = 1; i < valid.length; i += 1) {
    diffSum += Math.abs(valid[i] - valid[i - 1]);
  }
  return Math.round(diffSum / (valid.length - 1));
}

/**
 * 综合 RTT 与抖动评估网络链路质量等级。
 */
export function evaluateLatencyGrade(
  rttMs: number | null,
  jitterMs = 0,
): { grade: LatencyGrade; label: string } {
  if (rttMs == null || !Number.isFinite(rttMs) || rttMs < 0) {
    return { grade: 'offline', label: '不可达' };
  }
  if (rttMs <= 60 && jitterMs <= 20) {
    return { grade: 'excellent', label: '极佳' };
  }
  if (rttMs <= 140 && jitterMs <= 45) {
    return { grade: 'good', label: '良好' };
  }
  if (rttMs <= 300) {
    return { grade: 'fair', label: '一般' };
  }
  return { grade: 'poor', label: '较慢' };
}

export function getLinkTypeLabel(linkType: OverlayLinkType): string {
  switch (linkType) {
    case 'wifi':
      return 'Wi-Fi';
    case 'cellular':
      return '蜂窝网络';
    case 'ethernet':
      return '以太网';
    default:
      return '未知链路';
  }
}
