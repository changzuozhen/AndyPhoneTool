/**
 * 相册时空巡游（Photo Map Tour）导演动画循环、左手 WASD 流体阻尼滑行与硬件快捷键处理 Hook。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StageCameraTarget, StageHardwareKeyEvent } from 'photo-map-stage';

import { planFrameThenMoveCamera } from '@/lib/photo-map-tour/cameraChoreography';
import {
  findCruiseElapsedForAsset,
  sampleCruisePlaybackAt,
} from '@/lib/photo-map-tour/director';
import type {
  CruiseScheduleStep,
  MapViewportRegion,
  PhotoMapBrowseMode,
  SubTrackRadarInfo,
} from '@/lib/photo-map-tour/types';

import {
  CRUISE_SPEED_STEPS,
  type CruiseSpeedMultiplier,
} from './tourViewHelpers';

export interface UseTourMotionAndHotkeysParams {
  browseMode: PhotoMapBrowseMode;
  anyModalOpen: boolean;
  tMinMs: number;
  tMaxMs: number;
  cursorMs: number;
  windowSpanMs: number;
  viewportRegion: MapViewportRegion;
  is3DEnabled: boolean;
  cruiseSchedule: readonly CruiseScheduleStep[];
  activeRadars: readonly SubTrackRadarInfo[];
  onSwitchBrowseMode: (mode: PhotoMapBrowseMode) => void;
  onScrubToTimeMs: (nextCursorMs: number, syncCamera?: boolean) => void;
  onStepSinglePoint: (delta: -1 | 1) => void;
  onStepStayOrChapter: (delta: -1 | 1) => void;
  onStepWindowWidth: (direction: 'narrow' | 'widen') => void;
  onSwapSubTrackLane: (targetLaneId?: string) => void;
  onReplayFromFork: (radar?: SubTrackRadarInfo) => void;
  onRecenterFocus: () => void;
  onToggle3D: () => void;
  onToggleThreeStarFilter: () => void;
  onToggleRightDock: () => void;
  onToggleLeftDrawer: () => void;
  onToggleZenMode: () => void;
  onToggleLightbox: () => void;
  onToggleKeymapSheet: () => void;
  onApplyCruiseSample: (sample: {
    cursorMs: number;
    focusAssetId: string | null;
    camera: Omit<StageCameraTarget, 'seq'> | null;
  }) => void;
}

export interface TourMotionAndHotkeysState {
  isPlayingCruise: boolean;
  cruiseSpeed: CruiseSpeedMultiplier;
  cruiseProgress: number;
  elapsedCruiseDurationMs: number;
  totalCruiseDurationMs: number;
  stationTickRatios: readonly number[];
  currentCruiseStep: CruiseScheduleStep | null;
  interruptedByGesture: boolean;
  toggleCruisePlay: () => void;
  pauseCruise: (byGesture?: boolean) => void;
  resumeCruiseFromCursor: () => void;
  setCruiseSpeed: (speed: CruiseSpeedMultiplier) => void;
  stepCruiseSpeed: (delta: -1 | 1) => void;
  seekCruiseProgress: (progress01: number, isDragging?: boolean) => void;
  syncCruiseToAsset: (assetId: string, stayNodeId?: string, timeMs?: number) => void;
  stepPlaybackPhoto: (delta: -1 | 1) => void;
  stepPlaybackStay: (delta: -1 | 1) => void;
  handleUserGestureInterrupt: () => void;
  handleHardwareKeyEvent: (event: { nativeEvent: StageHardwareKeyEvent }) => void;
}

function findElapsedForCursorMs(
  schedule: readonly CruiseScheduleStep[],
  targetCursorMs: number,
): number {
  if (schedule.length === 0) return 0;
  let acc = 0;
  for (const step of schedule) {
    const dur = Math.max(1, step.durationPlaybackMs);
    if (targetCursorMs <= step.startMs) {
      return acc;
    }
    if (targetCursorMs <= step.endMs) {
      const span = Math.max(1, step.endMs - step.startMs);
      const alpha = Math.min(1, Math.max(0, (targetCursorMs - step.startMs) / span));
      return acc + alpha * dur;
    }
    acc += dur;
  }
  return 0;
}

export function useTourMotionAndHotkeys(
  params: UseTourMotionAndHotkeysParams,
): TourMotionAndHotkeysState {
  const [isPlayingCruise, setIsPlayingCruise] = useState(false);
  const [cruiseSpeed, setCruiseSpeed] = useState<CruiseSpeedMultiplier>(1);
  const [cruiseProgress, setCruiseProgress] = useState(0);
  const [elapsedCruiseDurationMs, setElapsedCruiseDurationMs] = useState(0);
  const [currentCruiseStep, setCurrentCruiseStep] = useState<CruiseScheduleStep | null>(null);
  const [interruptedByGesture, setInterruptedByGesture] = useState(false);

  const latestRef = useRef(params);
  latestRef.current = params;

  const cruiseElapsedRef = useRef(0);
  const isScrubbingRef = useRef(false);
  const lastPlannedStepIdRef = useRef<string | null>(null);
  const plannedTargetStayStepIdRef = useRef<string | null>(null);
  const resetClockRef = useRef(false);
  const speedRef = useRef<CruiseSpeedMultiplier>(cruiseSpeed);
  speedRef.current = cruiseSpeed;

  const { totalCruiseDurationMs, stationTickRatios } = useMemo(() => {
    let acc = 0;
    const dwellStarts: number[] = [];
    for (const step of params.cruiseSchedule) {
      if (step.kind === 'stay_dwell') {
        dwellStarts.push(acc);
      }
      acc += Math.max(1, step.durationPlaybackMs);
    }
    const total = Math.max(0, acc);
    const ticks =
      total > 0 ? dwellStarts.slice(0, 48).map((start) => Number((start / total).toFixed(4))) : [];
    return { totalCruiseDurationMs: total, stationTickRatios: ticks };
  }, [params.cruiseSchedule]);

  const heldDirectionRef = useRef<-1 | 0 | 1>(0);
  const heldStartedAtRef = useRef(0);
  const glideVelocityRef = useRef(0);
  const glideRafRef = useRef<number | null>(null);
  const singleHoldAccumMsRef = useRef(0);

  const pauseCruise = useCallback((byGesture = false) => {
    setIsPlayingCruise(false);
    if (byGesture) {
      setInterruptedByGesture(true);
    }
  }, []);

  const resumeCruiseFromCursor = useCallback(() => {
    const cur = latestRef.current;
    if (cur.cruiseSchedule.length === 0) return;
    if (cur.browseMode !== 'cruise') {
      cur.onSwitchBrowseMode('cruise');
    }
    const totalDur = cur.cruiseSchedule.reduce(
      (sum, s) => sum + Math.max(1, s.durationPlaybackMs),
      0,
    );
    const matchedElapsed =
      cruiseElapsedRef.current > 0 && cruiseElapsedRef.current < totalDur - 40
        ? cruiseElapsedRef.current
        : findElapsedForCursorMs(cur.cruiseSchedule, cur.cursorMs);
    cruiseElapsedRef.current =
      matchedElapsed >= totalDur - 40 ? 0 : matchedElapsed;
    lastPlannedStepIdRef.current = null;
    plannedTargetStayStepIdRef.current = null;
    resetClockRef.current = true;
    setElapsedCruiseDurationMs(Math.round(cruiseElapsedRef.current));
    setCruiseProgress(totalDur > 0 ? Number((cruiseElapsedRef.current / totalDur).toFixed(4)) : 0);
    setInterruptedByGesture(false);
    setIsPlayingCruise(true);
  }, []);

  const toggleCruisePlay = useCallback(() => {
    if (isPlayingCruise) {
      pauseCruise(false);
    } else {
      resumeCruiseFromCursor();
    }
  }, [isPlayingCruise, pauseCruise, resumeCruiseFromCursor]);

  const stepCruiseSpeed = useCallback((delta: -1 | 1) => {
    setCruiseSpeed((prev) => {
      const idx = CRUISE_SPEED_STEPS.indexOf(prev);
      const nextIdx = Math.min(
        CRUISE_SPEED_STEPS.length - 1,
        Math.max(0, (idx === -1 ? 1 : idx) + delta),
      );
      return CRUISE_SPEED_STEPS[nextIdx];
    });
  }, []);

  const seekCruiseProgress = useCallback((progress01: number, isDragging = false) => {
    const cur = latestRef.current;
    if (cur.cruiseSchedule.length === 0) return;
    if (cur.browseMode !== 'cruise') {
      cur.onSwitchBrowseMode('cruise');
    }
    isScrubbingRef.current = isDragging;
    const totalDur = cur.cruiseSchedule.reduce(
      (sum, s) => sum + Math.max(1, s.durationPlaybackMs),
      0,
    );
    const clamped01 = Math.min(1, Math.max(0, Number.isFinite(progress01) ? progress01 : 0));
    const nextElapsed = Math.round(clamped01 * totalDur);
    cruiseElapsedRef.current = nextElapsed;
    resetClockRef.current = true;
    setInterruptedByGesture(false);
    setElapsedCruiseDurationMs(nextElapsed);
    setCruiseProgress(Number(clamped01.toFixed(4)));

    const sampled = sampleCruisePlaybackAt(cur.cruiseSchedule, nextElapsed);
    setCurrentCruiseStep(sampled.step);
    lastPlannedStepIdRef.current = sampled.step?.id ?? null;
    plannedTargetStayStepIdRef.current =
      sampled.step?.kind === 'stay_dwell' ? sampled.step.id : null;

    let camera: Omit<StageCameraTarget, 'seq'> | null = null;
    if (sampled.targetCoord) {
      if (isDragging) {
        camera = {
          lat: sampled.targetCoord.lat,
          lon: sampled.targetCoord.lon,
          spanMeters: sampled.spanMeters,
          pitchDeg: cur.is3DEnabled ? sampled.pitchDeg : 0,
          headingDeg: cur.is3DEnabled ? sampled.headingDeg : 0,
          durationMs: 120,
        };
      } else {
        const plan = planFrameThenMoveCamera({
          currentCenter: {
            lat: cur.viewportRegion.centerLat,
            lon: cur.viewportRegion.centerLon,
          },
          currentSpanMeters: cur.viewportRegion.spanMeters,
          toCoord: sampled.targetCoord,
          targetSpanMeters: sampled.spanMeters,
          targetPitchDeg: cur.is3DEnabled ? sampled.pitchDeg : 0,
          targetHeadingDeg: cur.is3DEnabled ? sampled.headingDeg : 0,
          speedMultiplier: speedRef.current,
        });
        camera = {
          lat: plan.moveStage.lat,
          lon: plan.moveStage.lon,
          spanMeters: plan.moveStage.spanMeters,
          pitchDeg: plan.moveStage.pitchDeg,
          headingDeg: plan.moveStage.headingDeg,
          durationMs: plan.moveStage.durationMs,
          viaFraming: plan.framingStage ?? undefined,
        };
      }
    }

    cur.onApplyCruiseSample({
      cursorMs: sampled.cursorMs,
      focusAssetId: sampled.focusAssetId,
      camera,
    });
  }, []);

  const syncCruiseToAsset = useCallback(
    (assetId: string, stayNodeId?: string, timeMs?: number) => {
      const cur = latestRef.current;
      if (cur.cruiseSchedule.length === 0) return;
      const totalDur = cur.cruiseSchedule.reduce(
        (sum, s) => sum + Math.max(1, s.durationPlaybackMs),
        0,
      );
      const nextElapsed = findCruiseElapsedForAsset(
        cur.cruiseSchedule,
        assetId,
        stayNodeId,
        timeMs,
      );
      cruiseElapsedRef.current = nextElapsed;
      resetClockRef.current = true;
      setElapsedCruiseDurationMs(nextElapsed);
      setCruiseProgress(totalDur > 0 ? Number((nextElapsed / totalDur).toFixed(4)) : 0);
      const sampled = sampleCruisePlaybackAt(cur.cruiseSchedule, nextElapsed);
      setCurrentCruiseStep(sampled.step);
      lastPlannedStepIdRef.current = sampled.step?.id ?? null;
      plannedTargetStayStepIdRef.current =
        sampled.step?.kind === 'stay_dwell' ? sampled.step.id : null;
    },
    [],
  );

  const stepPlaybackPhoto = useCallback((delta: -1 | 1) => {
    setIsPlayingCruise(false);
    setInterruptedByGesture(false);
    latestRef.current.onStepSinglePoint(delta);
  }, []);

  const stepPlaybackStay = useCallback((delta: -1 | 1) => {
    const cur = latestRef.current;
    if (cur.browseMode !== 'cruise' || cur.cruiseSchedule.length === 0) {
      setIsPlayingCruise(false);
      cur.onStepStayOrChapter(delta);
      return;
    }

    const dwellEntries: Array<{ step: CruiseScheduleStep; startElapsedMs: number; idx: number }> = [];
    let acc = 0;
    for (let i = 0; i < cur.cruiseSchedule.length; i += 1) {
      const s = cur.cruiseSchedule[i];
      if (s.kind === 'stay_dwell') {
        dwellEntries.push({ step: s, startElapsedMs: acc, idx: i });
      }
      acc += Math.max(1, s.durationPlaybackMs);
    }
    if (dwellEntries.length === 0) {
      cur.onStepStayOrChapter(delta);
      return;
    }

    const curElapsed = cruiseElapsedRef.current;
    let curPos = 0;
    for (let k = 0; k < dwellEntries.length; k += 1) {
      if (dwellEntries[k].startElapsedMs <= curElapsed + 120) {
        curPos = k;
      }
    }
    const targetPos = Math.min(dwellEntries.length - 1, Math.max(0, curPos + delta));
    const target = dwellEntries[targetPos];
    const prevEntry = targetPos > 0 ? dwellEntries[targetPos - 1] : null;
    const totalDur = Math.max(1, acc);
    const nextElapsed = Math.min(totalDur, target.startElapsedMs + 40);

    cruiseElapsedRef.current = nextElapsed;
    resetClockRef.current = true;
    lastPlannedStepIdRef.current = target.step.id;
    plannedTargetStayStepIdRef.current = target.step.id;
    setInterruptedByGesture(false);
    setElapsedCruiseDurationMs(nextElapsed);
    setCruiseProgress(Number((nextElapsed / totalDur).toFixed(4)));
    setCurrentCruiseStep(target.step);

    const sampled = sampleCruisePlaybackAt(cur.cruiseSchedule, nextElapsed);
    const plan = planFrameThenMoveCamera({
      currentCenter: {
        lat: cur.viewportRegion.centerLat,
        lon: cur.viewportRegion.centerLon,
      },
      currentSpanMeters: cur.viewportRegion.spanMeters,
      fromCoord: prevEntry?.step.targetCoord ?? null,
      toCoord: target.step.targetCoord,
      targetSpanMeters: target.step.spanMeters,
      targetPitchDeg: cur.is3DEnabled ? target.step.pitchDeg : 0,
      targetHeadingDeg: cur.is3DEnabled ? target.step.headingDeg : 0,
      speedMultiplier: speedRef.current,
    });

    cur.onApplyCruiseSample({
      cursorMs: sampled.cursorMs,
      focusAssetId: sampled.focusAssetId ?? target.step.focusAssetIds[0] ?? null,
      camera: {
        lat: plan.moveStage.lat,
        lon: plan.moveStage.lon,
        spanMeters: plan.moveStage.spanMeters,
        pitchDeg: plan.moveStage.pitchDeg,
        headingDeg: plan.moveStage.headingDeg,
        durationMs: plan.moveStage.durationMs,
        viaFraming: plan.framingStage ?? undefined,
      },
    });
  }, []);

  const handleUserGestureInterrupt = useCallback(() => {
    if (isPlayingCruise) {
      pauseCruise(true);
    }
  }, [isPlayingCruise, pauseCruise]);

  // 切换到非 cruise 模式时自动停止播放动画
  useEffect(() => {
    if (params.browseMode !== 'cruise' && isPlayingCruise) {
      setIsPlayingCruise(false);
    }
  }, [params.browseMode, isPlayingCruise]);

  // ── 1. 巡游导演弹性播放循环（节流 UI 刷新 + 按关键帧驱动镜头，避免 120Hz 跨桥风暴） ──
  useEffect(() => {
    if (!isPlayingCruise) return undefined;
    let rafId: number | null = null;
    let prevTs: number | null = null;
    let lastUiCommitTs = 0;
    let lastUiStepId: string | null = null;
    let lastUiFocusId: string | null = null;

    const tick = (nowTs: number) => {
      const cur = latestRef.current;
      if (cur.cruiseSchedule.length === 0) {
        setIsPlayingCruise(false);
        return;
      }
      if (resetClockRef.current) {
        resetClockRef.current = false;
        prevTs = nowTs;
      }
      const dt = prevTs === null ? 16 : Math.min(64, Math.max(0, nowTs - prevTs));
      prevTs = nowTs;

      if (!isScrubbingRef.current) {
        cruiseElapsedRef.current += dt * speedRef.current;
      }
      const sampled = sampleCruisePlaybackAt(cur.cruiseSchedule, cruiseElapsedRef.current);

      const stepId = sampled.step?.id ?? null;
      const uiDue =
        !isScrubbingRef.current &&
        (sampled.finished ||
          stepId !== lastUiStepId ||
          sampled.focusAssetId !== lastUiFocusId ||
          nowTs - lastUiCommitTs >= 110);

      if (uiDue) {
        lastUiCommitTs = nowTs;
        lastUiStepId = stepId;
        lastUiFocusId = sampled.focusAssetId;
        setCruiseProgress(sampled.progress);
        setElapsedCruiseDurationMs(Math.round(cruiseElapsedRef.current));
        setCurrentCruiseStep(sampled.step);

        let cameraPayload: Omit<StageCameraTarget, 'seq'> | null = null;
        const step = sampled.step;
        if (step && step.id !== lastPlannedStepIdRef.current) {
          lastPlannedStepIdRef.current = step.id;
          const stepIdx = cur.cruiseSchedule.findIndex((s) => s.id === step.id);
          const prevStep = stepIdx > 0 ? cur.cruiseSchedule[stepIdx - 1] : null;
          const nextStep =
            stepIdx >= 0 && stepIdx + 1 < cur.cruiseSchedule.length
              ? cur.cruiseSchedule[stepIdx + 1]
              : null;
          const isTransition =
            step.kind === 'ground_move' ||
            step.kind === 'night_skip' ||
            step.kind === 'flight_hop';

          if (isTransition || step.id !== plannedTargetStayStepIdRef.current) {
            const destStep = isTransition && nextStep?.kind === 'stay_dwell' ? nextStep : step;
            const plan = planFrameThenMoveCamera({
              currentCenter: {
                lat: cur.viewportRegion.centerLat,
                lon: cur.viewportRegion.centerLon,
              },
              currentSpanMeters: cur.viewportRegion.spanMeters,
              fromCoord: prevStep?.targetCoord ?? null,
              toCoord: destStep.targetCoord,
              targetSpanMeters: destStep.spanMeters,
              targetPitchDeg: cur.is3DEnabled ? destStep.pitchDeg : 0,
              targetHeadingDeg: cur.is3DEnabled ? step.headingDeg : 0,
              speedMultiplier: speedRef.current,
              minFramingSpanMeters:
                step.kind === 'flight_hop' ? step.spanMeters : undefined,
            });
            plannedTargetStayStepIdRef.current = destStep.id;
            cameraPayload = {
              lat: plan.moveStage.lat,
              lon: plan.moveStage.lon,
              spanMeters: plan.moveStage.spanMeters,
              pitchDeg: plan.moveStage.pitchDeg,
              headingDeg: plan.moveStage.headingDeg,
              durationMs: plan.moveStage.durationMs,
              viaFraming: plan.framingStage ?? undefined,
            };
          }
        }

        cur.onApplyCruiseSample({
          cursorMs: sampled.cursorMs,
          focusAssetId: sampled.focusAssetId,
          camera: cameraPayload,
        });
      }

      if (sampled.finished) {
        setIsPlayingCruise(false);
        setInterruptedByGesture(false);
        return;
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [isPlayingCruise]);

  // ── 2. 左手 A/D 长按流体滑行与松手阻尼停靠循环 ──
  const ensureGlideLoopRunning = useCallback(() => {
    if (glideRafRef.current !== null) return;
    let prevTs: number | null = null;
    let lastGlideScrubTs = 0;

    const stepGlide = (nowTs: number) => {
      const dt = prevTs === null ? 16 : Math.min(50, Math.max(1, nowTs - prevTs));
      prevTs = nowTs;
      const cur = latestRef.current;
      const held = heldDirectionRef.current;

      if (held !== 0) {
        const heldDuration = nowTs - heldStartedAtRef.current;
        if (heldDuration > 180) {
          const accel = Math.min(3.2, 1 + (heldDuration - 180) / 750);
          glideVelocityRef.current =
            glideVelocityRef.current * 0.78 + held * accel * 0.22;
        }
      } else {
        glideVelocityRef.current *= Math.pow(0.82, dt / 16);
        if (Math.abs(glideVelocityRef.current) < 0.03) {
          glideVelocityRef.current = 0;
          glideRafRef.current = null;
          return;
        }
      }

      const vel = glideVelocityRef.current;
      if (Math.abs(vel) >= 0.03) {
        if (cur.browseMode === 'single') {
          singleHoldAccumMsRef.current += dt * Math.abs(vel);
          if (singleHoldAccumMsRef.current >= 135) {
            singleHoldAccumMsRef.current = 0;
            cur.onStepSinglePoint(vel > 0 ? 1 : -1);
          }
        } else if (nowTs - lastGlideScrubTs >= 72) {
          lastGlideScrubTs = nowTs;
          const totalSpan = Math.max(60_000, cur.tMaxMs - cur.tMinMs);
          const baseSpan =
            Number.isFinite(cur.windowSpanMs) && cur.windowSpanMs > 0
              ? Math.min(totalSpan, cur.windowSpanMs)
              : totalSpan * 0.15;
          const deltaTimeMs = vel * baseSpan * 0.028 * (dt / 16) * 4;
          const nextCursor = Math.min(
            cur.tMaxMs,
            Math.max(cur.tMinMs, cur.cursorMs + deltaTimeMs),
          );
          cur.onScrubToTimeMs(nextCursor, true);
        }
      }

      glideRafRef.current = requestAnimationFrame(stepGlide);
    };

    glideRafRef.current = requestAnimationFrame(stepGlide);
  }, []);

  useEffect(() => {
    return () => {
      if (glideRafRef.current !== null) {
        cancelAnimationFrame(glideRafRef.current);
      }
    };
  }, []);

  // ── 3. Mac / iPad 妙控键盘与 Web 统一快捷键状态机 ──
  const handleHardwareKeyEvent = useCallback(
    (event: { nativeEvent: StageHardwareKeyEvent }) => {
      const e = event.nativeEvent;
      if (!e || latestRef.current.anyModalOpen) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const key = e.key === ' ' ? ' ' : e.key.toLowerCase();

      if (e.phase === 'up') {
        if (
          (key === 'a' || key === 'arrowleft') &&
          heldDirectionRef.current === -1
        ) {
          heldDirectionRef.current = 0;
        } else if (
          (key === 'd' || key === 'arrowright') &&
          heldDirectionRef.current === 1
        ) {
          heldDirectionRef.current = 0;
        }
        return;
      }

      const cur = latestRef.current;

      // A / D（兼容 ← / →）：时间轴向后 / 向前流动
      if (key === 'a' || key === 'arrowleft' || key === 'd' || key === 'arrowright') {
        const dir: -1 | 1 = key === 'a' || key === 'arrowleft' ? -1 : 1;
        if (isPlayingCruise) pauseCruise(false);

        if (e.shiftKey) {
          if (!e.repeat) cur.onStepStayOrChapter(dir);
          return;
        }

        if (!e.repeat) {
          if (cur.browseMode === 'single') {
            cur.onStepSinglePoint(dir);
          } else {
            const totalSpan = Math.max(60_000, cur.tMaxMs - cur.tMinMs);
            const stepSpan =
              Number.isFinite(cur.windowSpanMs) && cur.windowSpanMs > 0
                ? Math.min(totalSpan, cur.windowSpanMs) * 0.22
                : totalSpan * 0.05;
            cur.onScrubToTimeMs(
              Math.min(cur.tMaxMs, Math.max(cur.tMinMs, cur.cursorMs + dir * stepSpan)),
              true,
            );
          }
          heldDirectionRef.current = dir;
          heldStartedAtRef.current = performance.now();
          singleHoldAccumMsRef.current = 0;
          ensureGlideLoopRunning();
        }
        return;
      }

      if (e.repeat && key !== 'w' && key !== 's' && key !== 'arrowup' && key !== 'arrowdown' && key !== '[' && key !== ']') {
        return;
      }

      // W / S（兼容 ↑ / ↓、] / [）：时间窗视野收窄 / 展宽
      if (key === 'w' || key === 'arrowup' || key === ']') {
        if (isPlayingCruise) pauseCruise(false);
        cur.onStepWindowWidth('narrow');
        return;
      }
      if (key === 's' || key === 'arrowdown' || key === '[') {
        if (isPlayingCruise) pauseCruise(false);
        cur.onStepWindowWidth('widen');
        return;
      }

      // Space：巡游播放 / 暂停
      if (key === ' ' || key === 'space') {
        toggleCruisePlay();
        return;
      }

      // Q / E：巡游态降速/升速，非巡游态跳上一处/下一处停留点
      if (key === 'q') {
        if (cur.browseMode === 'cruise' || isPlayingCruise) {
          stepCruiseSpeed(-1);
        } else {
          cur.onStepStayOrChapter(-1);
        }
        return;
      }
      if (key === 'e') {
        if (cur.browseMode === 'cruise' || isPlayingCruise) {
          stepCruiseSpeed(1);
        } else {
          cur.onStepStayOrChapter(1);
        }
        return;
      }

      // Tab / Shift+Tab：并发支线切换机位 / 回到分叉时刻
      if (key === 'tab') {
        if (e.shiftKey) {
          cur.onReplayFromFork(cur.activeRadars[0]);
        } else {
          cur.onSwapSubTrackLane(cur.activeRadars[0]?.laneId);
        }
        return;
      }

      // F / Shift+F：右侧检视舱 / 全屏原图灯箱
      if (key === 'f') {
        if (e.shiftKey) {
          cur.onToggleLightbox();
        } else {
          cur.onToggleRightDock();
        }
        return;
      }

      if (key === 'c') {
        cur.onToggle3D();
        return;
      }
      if (key === 'r') {
        cur.onRecenterFocus();
        return;
      }
      if (key === 'g') {
        cur.onToggleThreeStarFilter();
        return;
      }
      if (key === '`' || key === '~' || key === 'z') {
        cur.onToggleZenMode();
        return;
      }
      if (key === 'h') {
        cur.onToggleLeftDrawer();
        return;
      }
      if (key === '?' || (e.shiftKey && key === '/')) {
        cur.onToggleKeymapSheet();
        return;
      }

      // 1 ~ 5：瞬切五套模式
      const modeMap: Record<string, PhotoMapBrowseMode> = {
        '1': 'single',
        '2': 'window',
        '3': 'album',
        '4': 'tracks',
        '5': 'cruise',
      };
      if (key in modeMap) {
        cur.onSwitchBrowseMode(modeMap[key]);
      }
    },
    [ensureGlideLoopRunning, isPlayingCruise, pauseCruise, stepCruiseSpeed, toggleCruisePlay],
  );

  return {
    isPlayingCruise,
    cruiseSpeed,
    cruiseProgress,
    elapsedCruiseDurationMs,
    totalCruiseDurationMs,
    stationTickRatios,
    currentCruiseStep,
    interruptedByGesture,
    toggleCruisePlay,
    pauseCruise,
    resumeCruiseFromCursor,
    setCruiseSpeed,
    stepCruiseSpeed,
    seekCruiseProgress,
    syncCruiseToAsset,
    stepPlaybackPhoto,
    stepPlaybackStay,
    handleUserGestureInterrupt,
    handleHardwareKeyEvent,
  };
}
