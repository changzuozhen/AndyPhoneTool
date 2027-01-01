import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

type FpsListener = (fps: number | null) => void;

const listeners = new Set<FpsListener>();
let rafId: number | null = null;
let appStateSub: { remove: () => void } | null = null;
let frameCount = 0;
let windowStart = 0;
let lastFps: number | null = null;

function notify(fps: number | null): void {
  for (const listener of listeners) {
    try {
      listener(fps);
    } catch {
      // 忽略单个订阅者异常
    }
  }
}

function stopLoop(): void {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  if (appStateSub) {
    appStateSub.remove();
    appStateSub = null;
  }
  frameCount = 0;
  windowStart = 0;
}

function startLoop(): void {
  if (rafId !== null) return;
  frameCount = 0;
  windowStart = Date.now();

  const tick = () => {
    if (listeners.size === 0) {
      stopLoop();
      return;
    }
    frameCount += 1;
    const now = Date.now();
    const elapsed = now - windowStart;
    if (elapsed >= 1000) {
      const measured = Math.round((frameCount * 1000) / elapsed);
      frameCount = 0;
      windowStart = now;
      if (measured !== lastFps) {
        lastFps = measured;
        notify(measured);
      }
    }
    rafId = requestAnimationFrame(tick);
  };

  appStateSub = AppState.addEventListener('change', (next) => {
    if (next === 'active') {
      frameCount = 0;
      windowStart = Date.now();
    }
  });

  rafId = requestAnimationFrame(tick);
}

export function getLastSampledLiveFps(): number | null {
  return lastFps;
}

export function resetLastSampledLiveFps(): void {
  lastFps = null;
  notify(null);
}

/**
 * 共享引用计数 FPS 采样 Hook：
 * - 仅当 `active === true` 时才启动唯一的 `requestAnimationFrame` 循环；
 * - 无活跃订阅者时立即 `cancelAnimationFrame` 彻底停表；
 * - 每 1,000ms 最多发射一次，仅供 `React.memo` 叶子节点消费，避免拖累整页重渲染。
 */
export function useLiveFps(active: boolean): number | null {
  const [fps, setFps] = useState<number | null>(() => (active ? lastFps : null));

  useEffect(() => {
    if (!active) {
      setFps(null);
      return;
    }
    const handler: FpsListener = (value) => setFps(value);
    listeners.add(handler);
    setFps(lastFps);
    startLoop();

    return () => {
      listeners.delete(handler);
      if (listeners.size === 0) {
        stopLoop();
        lastFps = null;
      }
    };
  }, [active]);

  return active ? fps : null;
}
