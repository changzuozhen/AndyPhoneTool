import { requireNativeView, requireOptionalNativeModule } from 'expo';
import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Image,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';

import type {
  PhotoMapStageHandle,
  PhotoMapStageProps,
  StageCameraTarget,
  StageCoord,
  StageGeocodeRequestItem,
  StageGeocodeResultItem,
  StageHoverEvent,
  StageMarkerItem,
  StageRegionChangeEvent,
  StageTrackPolyline,
} from './src/PhotoMapStage.types';

export * from './src/PhotoMapStage.types';

const h = React.createElement;
const METERS_PER_LAT_DEG = 111_320;
const CLAMP_MIN_SPAN = 180;
const CLAMP_MAX_SPAN = 32_000_000;

type NativeStageInstance = {
  setCameraTarget?: (target: StageCameraTarget) => Promise<void> | void;
};

let cachedAvailability: boolean | null = null;
let cachedNativeComponent: React.ComponentType<
  PhotoMapStageProps & { ref?: React.Ref<NativeStageInstance> }
> | null = null;

export function isNativePhotoMapStageAvailable(): boolean {
  if (cachedAvailability !== null) {
    return cachedAvailability;
  }
  if (Platform.OS !== 'ios') {
    cachedAvailability = false;
    return false;
  }
  try {
    const mod = requireOptionalNativeModule('PhotoMapStage');
    if (mod == null) {
      cachedAvailability = false;
      return false;
    }
    const expoGlobal = (
      globalThis as {
        expo?: { getViewConfig?: (moduleName: string, viewName?: string) => unknown };
      }
    ).expo;
    if (typeof expoGlobal?.getViewConfig === 'function') {
      cachedAvailability = expoGlobal.getViewConfig('PhotoMapStage') != null;
      return cachedAvailability;
    }
    cachedAvailability = true;
    return true;
  } catch {
    cachedAvailability = false;
    return false;
  }
}

export async function reverseGeocodeStageCoords(
  items: StageGeocodeRequestItem[],
): Promise<StageGeocodeResultItem[]> {
  if (Platform.OS !== 'ios' || items.length === 0) {
    return [];
  }
  try {
    const mod = requireOptionalNativeModule<{
      reverseGeocodeBatch?: (batch: StageGeocodeRequestItem[]) => Promise<StageGeocodeResultItem[]>;
    }>('PhotoMapStage');
    if (!mod || typeof mod.reverseGeocodeBatch !== 'function') {
      return [];
    }
    const res = await mod.reverseGeocodeBatch(items);
    return Array.isArray(res) ? res : [];
  } catch {
    return [];
  }
}

function getNativeStageComponent() {
  if (!cachedNativeComponent) {
    cachedNativeComponent = requireNativeView('PhotoMapStage');
  }
  return cachedNativeComponent;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function computeInitialCamera(
  polylines?: StageTrackPolyline[],
  markers?: StageMarkerItem[],
): { lat: number; lon: number; spanMeters: number } {
  const pts: StageCoord[] = [];
  polylines?.forEach((p) => p.coords.forEach((c) => pts.push(c)));
  markers?.forEach((m) => pts.push({ lat: m.lat, lon: m.lon }));
  if (pts.length === 0) {
    return { lat: 34.5, lon: 113.5, spanMeters: 2_400_000 };
  }
  let minLat = 90;
  let maxLat = -90;
  let minLon = 180;
  let maxLon = -180;
  for (const pt of pts) {
    if (pt.lat < minLat) minLat = pt.lat;
    if (pt.lat > maxLat) maxLat = pt.lat;
    if (pt.lon < minLon) minLon = pt.lon;
    if (pt.lon > maxLon) maxLon = pt.lon;
  }
  const lat = (minLat + maxLat) * 0.5;
  const lon = (minLon + maxLon) * 0.5;
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const latMeters = Math.max(0.01, maxLat - minLat) * METERS_PER_LAT_DEG;
  const lonMeters = Math.max(0.01, maxLon - minLon) * METERS_PER_LAT_DEG * cosLat;
  const spanMeters = clamp(Math.max(latMeters, lonMeters) * 1.45, 2_500, CLAMP_MAX_SPAN);
  return { lat, lon, spanMeters };
}

function buildArcPoints(a: StageCoord, b: StageCoord, steps = 12): StageCoord[] {
  const out: StageCoord[] = [];
  const dLat = b.lat - a.lat;
  const dLon = b.lon - a.lon;
  const chord = Math.hypot(dLat, dLon);
  const lift = Math.min(14, chord * 0.18);
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const parabola = 4 * t * (1 - t);
    out.push({
      lat: clamp(a.lat + dLat * t + lift * parabola, -85, 85),
      lon: a.lon + dLon * t,
    });
  }
  return out;
}

const PhotoMapStageFallback = forwardRef<PhotoMapStageHandle, PhotoMapStageProps>(
  function PhotoMapStageFallback(props, ref) {
    const {
      style,
      mapStyleMode = 'muted_dark',
      is3DEnabled = false,
      keyboardCaptureEnabled = false,
      safeViewportInsets,
      polylines = [],
      markers = [],
      pulseCoord = null,
      cameraCommand = null,
      onRegionChange,
      onUserGestureInterrupt,
      onMarkerPress,
      onMarkerHoverChange,
      onHardwareKeyEvent,
    } = props;

    const [layout, setLayout] = useState({ width: 640, height: 420 });
    const initialCam = useMemo(
      () => computeInitialCamera(polylines, markers),
      // Only recompute seed before user or cameraCommand takes control
      [polylines.length, markers.length],
    );
    const [camera, setCamera] = useState(initialCam);
    const hasCustomCameraRef = useRef(false);
    const lastCameraSeqRef = useRef<number | undefined>(undefined);
    const viaTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const hoveredIdRef = useRef<string | null>(null);
    const [failedThumbs, setFailedThumbs] = useState<Record<string, true>>({});

    const clearViaTimer = useCallback(() => {
      if (viaTimerRef.current !== null) {
        clearTimeout(viaTimerRef.current);
        viaTimerRef.current = null;
      }
    }, []);

    useEffect(() => () => clearViaTimer(), [clearViaTimer]);

    const emitRegion = useCallback(
      (next: { lat: number; lon: number; spanMeters: number }) => {
        if (!onRegionChange) return;
        const cosLat = Math.max(0.18, Math.cos((next.lat * Math.PI) / 180));
        const latDelta = next.spanMeters / METERS_PER_LAT_DEG;
        const lonDelta = next.spanMeters / (METERS_PER_LAT_DEG * cosLat);
        const payload: StageRegionChangeEvent = {
          centerLat: next.lat,
          centerLon: next.lon,
          spanMeters: next.spanMeters,
          latDelta,
          lonDelta,
        };
        onRegionChange({ nativeEvent: payload });
      },
      [onRegionChange],
    );

    const applyTarget = useCallback(
      (target: StageCameraTarget) => {
        clearViaTimer();
        hasCustomCameraRef.current = true;
        const next = {
          lat: clamp(target.lat, -85, 85),
          lon: clamp(target.lon, -180, 180),
          spanMeters: clamp(target.spanMeters, CLAMP_MIN_SPAN, CLAMP_MAX_SPAN),
        };
        if (target.viaFraming) {
          const via = {
            lat: clamp(target.viaFraming.lat, -85, 85),
            lon: clamp(target.viaFraming.lon, -180, 180),
            spanMeters: clamp(target.viaFraming.spanMeters, CLAMP_MIN_SPAN, CLAMP_MAX_SPAN),
          };
          setCamera(via);
          emitRegion(via);
          const waitMs = clamp((target.viaFraming.durationMs ?? 390) + (target.viaFraming.holdMs ?? 80), 60, 1600);
          viaTimerRef.current = setTimeout(() => {
            viaTimerRef.current = null;
            setCamera(next);
            emitRegion(next);
          }, waitMs);
          return;
        }
        setCamera(next);
        emitRegion(next);
      },
      [clearViaTimer, emitRegion],
    );

    useImperativeHandle(ref, () => ({ setCameraTarget: applyTarget }), [applyTarget]);

    useEffect(() => {
      if (!hasCustomCameraRef.current) {
        setCamera(initialCam);
      }
    }, [initialCam]);

    useEffect(() => {
      if (!cameraCommand) return;
      if (cameraCommand.seq !== undefined) {
        if (cameraCommand.seq === lastCameraSeqRef.current) return;
        lastCameraSeqRef.current = cameraCommand.seq;
      }
      applyTarget(cameraCommand);
    }, [cameraCommand, applyTarget]);

    useEffect(() => {
      if (Platform.OS !== 'web' || !keyboardCaptureEnabled || !onHardwareKeyEvent) return;
      type WebKeyEvt = {
        key?: string;
        shiftKey?: boolean;
        metaKey?: boolean;
        ctrlKey?: boolean;
        altKey?: boolean;
        repeat?: boolean;
        target?: { tagName?: string; isContentEditable?: boolean } | null;
      };
      const win = (globalThis as { window?: { addEventListener?: Function; removeEventListener?: Function } }).window;
      if (!win?.addEventListener || !win?.removeEventListener) return;
      const isTextFocused = (target: WebKeyEvt['target']): boolean => {
        const tag = (target?.tagName ?? '').toUpperCase();
        return Boolean(target?.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT');
      };
      const makeListener = (phase: 'down' | 'up') => (e: WebKeyEvt) => {
        if (isTextFocused(e.target)) return;
        const rawKey = typeof e.key === 'string' ? e.key : '';
        if (!rawKey) return;
        const key = rawKey === ' ' ? ' ' : rawKey.toLowerCase();
        onHardwareKeyEvent({
          nativeEvent: {
            key,
            phase,
            shiftKey: Boolean(e.shiftKey),
            metaKey: Boolean(e.metaKey),
            ctrlKey: Boolean(e.ctrlKey),
            altKey: Boolean(e.altKey),
            repeat: Boolean(e.repeat),
          },
        });
      };
      const onDown = makeListener('down');
      const onUp = makeListener('up');
      win.addEventListener('keydown', onDown);
      win.addEventListener('keyup', onUp);
      return () => {
        win.removeEventListener?.('keydown', onDown);
        win.removeEventListener?.('keyup', onUp);
      };
    }, [keyboardCaptureEnabled, onHardwareKeyEvent]);

    const panStartRef = useRef(camera);
    panStartRef.current = camera;
    const gestureAnchorRef = useRef(camera);

    const panResponder = useMemo(
      () =>
        PanResponder.create({
          onMoveShouldSetPanResponder: (_, g) => Math.hypot(g.dx, g.dy) > 5,
          onPanResponderGrant: () => {
            clearViaTimer();
            hasCustomCameraRef.current = true;
            gestureAnchorRef.current = panStartRef.current;
            onUserGestureInterrupt?.({ nativeEvent: { reason: 'pan' } });
          },
          onPanResponderMove: (_, g) => {
            const anchor = gestureAnchorRef.current;
            const minDim = Math.max(160, Math.min(layout.width, layout.height));
            const metersPerPx = anchor.spanMeters / minDim;
            const cosLat = Math.max(0.18, Math.cos((anchor.lat * Math.PI) / 180));
            const next = {
              lat: clamp(anchor.lat + (g.dy * metersPerPx) / METERS_PER_LAT_DEG, -85, 85),
              lon: clamp(anchor.lon - (g.dx * metersPerPx) / (METERS_PER_LAT_DEG * cosLat), -180, 180),
              spanMeters: anchor.spanMeters,
            };
            setCamera(next);
            emitRegion(next);
          },
        }),
      [layout.width, layout.height, clearViaTimer, emitRegion, onUserGestureInterrupt],
    );

    const zoomBy = useCallback(
      (factor: number, reason: string) => {
        clearViaTimer();
        hasCustomCameraRef.current = true;
        onUserGestureInterrupt?.({ nativeEvent: { reason } });
        setCamera((prev) => {
          const next = {
            ...prev,
            spanMeters: clamp(prev.spanMeters * factor, CLAMP_MIN_SPAN, CLAMP_MAX_SPAN),
          };
          emitRegion(next);
          return next;
        });
      },
      [clearViaTimer, emitRegion, onUserGestureInterrupt],
    );

    const onLayout = useCallback((e: LayoutChangeEvent) => {
      const { width, height } = e.nativeEvent.layout;
      if (width > 1 && height > 1) {
        setLayout({ width, height });
      }
    }, []);

    const insetTop = safeViewportInsets?.top ?? 0;
    const insetLeft = safeViewportInsets?.left ?? 0;
    const insetBottom = safeViewportInsets?.bottom ?? 0;
    const insetRight = safeViewportInsets?.right ?? 0;
    const safeW = Math.max(120, layout.width - insetLeft - insetRight);
    const safeH = Math.max(120, layout.height - insetTop - insetBottom);
    const centerX = insetLeft + safeW * 0.5;
    const centerY = insetTop + safeH * 0.5;
    const pxPerMeter = Math.min(safeW, safeH) / Math.max(CLAMP_MIN_SPAN, camera.spanMeters);
    const cosCenter = Math.max(0.18, Math.cos((camera.lat * Math.PI) / 180));

    const project = (coord: StageCoord) => ({
      x: centerX + (coord.lon - camera.lon) * METERS_PER_LAT_DEG * cosCenter * pxPerMeter,
      y: centerY - (coord.lat - camera.lat) * METERS_PER_LAT_DEG * pxPerMeter,
    });

    const emitHover = (item: StageMarkerItem | null) => {
      const nextId = item?.id ?? null;
      if (hoveredIdRef.current === nextId) return;
      hoveredIdRef.current = nextId;
      const payload: StageHoverEvent = item
        ? { id: item.id, assetId: item.assetId, laneId: item.laneId }
        : { id: null, assetId: null, laneId: null };
      onMarkerHoverChange?.({ nativeEvent: payload });
    };

    const sortedPolylines = [...polylines].sort((a, b) => Number(a.isPrimary) - Number(b.isPrimary));
    const segmentNodes: React.ReactNode[] = [];
    for (const track of sortedPolylines) {
      if (track.coords.length < 2) continue;
      const opacity = track.isDimmed ? 0.28 : track.isPrimary ? 0.95 : 0.62;
      const thickness = track.kind === 'flight_arc' ? (track.isPrimary ? 2.6 : 2) : track.isPrimary ? 4.5 : 2.8;
      const pts: StageCoord[] = [];
      if (track.kind === 'flight_arc') {
        for (let i = 0; i < track.coords.length - 1; i += 1) {
          const sub = buildArcPoints(track.coords[i], track.coords[i + 1], 14);
          if (i > 0) sub.shift();
          pts.push(...sub);
        }
      } else {
        pts.push(...track.coords);
      }
      for (let i = 0; i < pts.length - 1; i += 1) {
        if (track.kind === 'flight_arc' && i % 2 === 1) continue;
        const p1 = project(pts[i]);
        const p2 = project(pts[i + 1]);
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const len = Math.hypot(dx, dy);
        if (len < 0.8 || len > 5000) continue;
        const angle = `${(Math.atan2(dy, dx) * 180) / Math.PI}deg`;
        const midX = (p1.x + p2.x) * 0.5;
        const midY = (p1.y + p2.y) * 0.5;
        segmentNodes.push(
          h(View, {
            key: `${track.id}-${i}`,
            pointerEvents: 'none',
            style: [
              styles.segment,
              {
                width: len,
                height: thickness,
                left: midX - len * 0.5,
                top: midY - thickness * 0.5,
                backgroundColor: track.colorHex || '#38BDF8',
                opacity,
                transform: [{ rotate: angle }],
              },
            ],
          }),
        );
      }
    }

    const pulseNode = pulseCoord
      ? (() => {
          const p = project(pulseCoord);
          const color = pulseCoord.colorHex || '#38BDF8';
          return h(
            View,
            {
              key: 'pulse',
              pointerEvents: 'none',
              style: [styles.pulseWrap, { left: p.x - 22, top: p.y - 22, borderColor: color }],
            },
            h(View, { style: [styles.pulseCore, { backgroundColor: color }] }),
          );
        })()
      : null;

    const sortedMarkers = [...markers].sort(
      (a, b) =>
        (Number(a.isSelected ?? false) * 2 + Number(a.isHighlighted ?? false)) -
        (Number(b.isSelected ?? false) * 2 + Number(b.isHighlighted ?? false)),
    );

    const markerNodes = sortedMarkers.map((m) => {
      const pos = project({ lat: m.lat, lon: m.lon });
      const canRenderRaster =
        Boolean(m.thumbUri) &&
        !failedThumbs[m.id] &&
        !(Platform.OS !== 'web' && m.thumbUri?.toLowerCase().startsWith('data:image/svg+xml'));
      const initial = (m.title.trim().charAt(0) || '✦').toUpperCase();
      const accent = m.colorHex || '#38BDF8';
      const isActive = Boolean(m.isSelected || m.isHighlighted);

      return h(
        Pressable,
        {
          key: m.id,
          onPress: () =>
            onMarkerPress?.({
              nativeEvent: {
                id: m.id,
                stayNodeId: m.stayNodeId,
                assetId: m.assetId,
                laneId: m.laneId,
              },
            }),
          onHoverIn: () => emitHover(m),
          onHoverOut: () => emitHover(null),
          style: [
            m.tier === 'far_cluster' ? styles.clusterCard : styles.photoCard,
            {
              left: pos.x - (m.tier === 'far_cluster' ? 62 : 28),
              top: pos.y - (m.tier === 'far_cluster' ? 22 : 30),
              borderColor: isActive ? accent : 'rgba(255,255,255,0.22)',
              borderStyle: m.isInterpolated ? 'dashed' : 'solid',
              borderWidth: isActive ? 2 : 1.2,
              zIndex: m.isSelected ? 50 : m.isHighlighted ? 40 : m.tier === 'near_frame' ? 20 : 10,
              transform: m.isSelected ? [{ scale: 1.08 }] : undefined,
            },
          ],
        },
        m.tier === 'mid_stack'
          ? h(View, {
              pointerEvents: 'none',
              style: [styles.polaroidBack, { borderColor: accent }],
            })
          : null,
        h(
          View,
          {
            style: [
              m.tier === 'far_cluster' ? styles.thumbBoxCluster : styles.thumbBoxFrame,
              { backgroundColor: '#131C2B' },
            ],
          },
          canRenderRaster
            ? h(Image, {
                source: { uri: m.thumbUri },
                style: styles.thumbImg,
                onError: () => setFailedThumbs((prev) => ({ ...prev, [m.id]: true })),
              })
            : h(
                View,
                { style: [styles.posterFallback, { borderColor: accent }] },
                h(Text, { style: [styles.posterChar, { color: accent }] }, initial),
              ),
        ),
        (m.tier === 'mid_stack' || m.tier === 'near_frame') && m.count > 1
          ? h(
              View,
              { style: [styles.stackCountPill, { backgroundColor: accent }] },
              h(Text, { style: styles.countText }, `×${Math.min(99, m.count)}`),
            )
          : null,
        m.tier === 'far_cluster'
          ? h(
              View,
              { style: styles.clusterMeta },
              h(Text, { numberOfLines: 1, style: styles.clusterTitle }, m.title),
              h(
                View,
                { style: [styles.countPill, { backgroundColor: accent }] },
                h(Text, { style: styles.countText }, String(m.count)),
              ),
            )
          : null,
        m.isInterpolated
          ? h(View, { style: styles.interpBadge }, h(Text, { style: styles.badgeText }, '⏱'))
          : null,
        m.tier === 'near_frame' && m.rating > 0
          ? h(View, { style: styles.starBadge }, h(Text, { style: styles.starText }, `★${m.rating}`))
          : null,
        (m.tier === 'near_frame' || m.tier === 'mid_stack') && m.isSelected && (m.subtitle || m.title)
          ? h(
              View,
              { pointerEvents: 'none', style: [styles.selectedCallout, { borderColor: accent }] },
              m.subtitle
                ? h(Text, { numberOfLines: 1, style: [styles.calloutTime, { color: accent }] }, m.subtitle)
                : null,
              m.title
                ? h(Text, { numberOfLines: 1, style: styles.calloutPlace }, m.title)
                : null,
            )
          : null,
      );
    });

    const bgColor = mapStyleMode === 'hybrid' ? '#0B1620' : '#080C14';
    const gridNodes = [0.2, 0.4, 0.6, 0.8].flatMap((ratio) => [
      h(View, {
        key: `gh-${ratio}`,
        pointerEvents: 'none',
        style: [styles.gridH, { top: `${ratio * 100}%` }],
      }),
      h(View, {
        key: `gv-${ratio}`,
        pointerEvents: 'none',
        style: [styles.gridV, { left: `${ratio * 100}%` }],
      }),
    ]);

    return h(
      View,
      {
        style: [styles.stageRoot, { backgroundColor: bgColor }, style],
        onLayout,
        ...panResponder.panHandlers,
      },
      ...gridNodes,
      ...segmentNodes,
      pulseNode,
      ...markerNodes,
      h(
        View,
        { style: [styles.zoomCol, { bottom: Math.max(14, insetBottom + 14), right: Math.max(14, insetRight + 14) }] },
        is3DEnabled ? h(View, { style: styles.modeBadge }, h(Text, { style: styles.modeText }, '3D')) : null,
        h(
          Pressable,
          { onPress: () => zoomBy(0.62, 'zoom_in'), style: styles.zoomBtn },
          h(Text, { style: styles.zoomBtnText }, '+'),
        ),
        h(
          Pressable,
          { onPress: () => zoomBy(1.6, 'zoom_out'), style: styles.zoomBtn },
          h(Text, { style: styles.zoomBtnText }, '−'),
        ),
      ),
    );
  },
);

export const PhotoMapStageView = forwardRef<PhotoMapStageHandle, PhotoMapStageProps>(
  function PhotoMapStageView(props, ref) {
    const nativeAvailable = isNativePhotoMapStageAvailable();
    const nativeInstanceRef = useRef<NativeStageInstance | null>(null);
    const fallbackRef = useRef<PhotoMapStageHandle | null>(null);
    const fallbackSeqRef = useRef(10_000);
    const [imperativeCmd, setImperativeCmd] = useState<StageCameraTarget | null>(null);

    useImperativeHandle(
      ref,
      () => ({
        setCameraTarget: (target: StageCameraTarget) => {
          if (!nativeAvailable) {
            fallbackRef.current?.setCameraTarget(target);
            return;
          }
          if (typeof nativeInstanceRef.current?.setCameraTarget === 'function') {
            void nativeInstanceRef.current.setCameraTarget(target);
            return;
          }
          fallbackSeqRef.current += 1;
          setImperativeCmd({ ...target, seq: target.seq ?? fallbackSeqRef.current });
        },
      }),
      [nativeAvailable],
    );

    if (!nativeAvailable) {
      return h(PhotoMapStageFallback, { ...props, ref: fallbackRef });
    }

    const NativeStage = getNativeStageComponent();
    const { onMarkerHoverChange, cameraCommand, ...rest } = props;

    return h(NativeStage, {
      ...rest,
      ref: nativeInstanceRef,
      cameraCommand: cameraCommand ?? imperativeCmd,
      onMarkerHoverChange: onMarkerHoverChange
        ? (event) => {
            const raw = event.nativeEvent;
            onMarkerHoverChange({
              nativeEvent: {
                id: raw?.id ?? null,
                assetId: raw?.assetId ?? null,
                laneId: raw?.laneId ?? null,
              },
            });
          }
        : undefined,
    });
  },
);

export default PhotoMapStageView;

const styles = StyleSheet.create({
  stageRoot: { flex: 1, overflow: 'hidden', position: 'relative' },
  gridH: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(148,163,184,0.10)',
  },
  gridV: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(148,163,184,0.10)',
  },
  segment: { position: 'absolute', borderRadius: 3 },
  pulseWrap: {
    position: 'absolute',
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1.5,
    backgroundColor: 'rgba(56,189,248,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pulseCore: { width: 10, height: 10, borderRadius: 5 },
  photoCard: {
    position: 'absolute',
    width: 56,
    height: 58,
    borderRadius: 12,
    backgroundColor: '#0F172A',
    padding: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clusterCard: {
    position: 'absolute',
    width: 124,
    height: 44,
    borderRadius: 13,
    backgroundColor: 'rgba(15,23,42,0.92)',
    paddingHorizontal: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  polaroidBack: {
    position: 'absolute',
    width: 52,
    height: 54,
    borderRadius: 10,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    transform: [{ rotate: '-8deg' }, { translateX: -3 }, { translateY: -2 }],
  },
  thumbBoxCluster: { width: 32, height: 32, borderRadius: 8, overflow: 'hidden', flex: 0 },
  thumbBoxFrame: { width: 48, height: 50, borderRadius: 9, overflow: 'hidden', flex: 0 },
  stackCountPill: {
    position: 'absolute',
    bottom: -4,
    right: -4,
    borderRadius: 7,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  thumbImg: { width: '100%', height: '100%' },
  posterFallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#111827',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
  },
  posterChar: { fontSize: 14, fontWeight: '700' },
  clusterMeta: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 4 },
  clusterTitle: { flex: 1, color: '#F8FAFC', fontSize: 11, fontWeight: '600' },
  countPill: { borderRadius: 8, paddingHorizontal: 5, paddingVertical: 1.5 },
  countText: { color: '#06101B', fontSize: 10, fontWeight: '800' },
  interpBadge: {
    position: 'absolute',
    top: -5,
    right: -5,
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: '#0F172A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { fontSize: 9 },
  starBadge: {
    position: 'absolute',
    bottom: 2,
    left: 3,
    borderRadius: 5,
    paddingHorizontal: 3,
    backgroundColor: 'rgba(15,23,42,0.86)',
  },
  starText: { color: '#FBBF24', fontSize: 9, fontWeight: '700' },
  zoomCol: { position: 'absolute', gap: 6, alignItems: 'center' },
  zoomBtn: {
    width: 30,
    height: 30,
    borderRadius: 9,
    backgroundColor: 'rgba(15,23,42,0.88)',
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  zoomBtnText: { color: '#E2E8F0', fontSize: 16, fontWeight: '600' },
  modeBadge: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 5,
    backgroundColor: 'rgba(56,189,248,0.2)',
  },
  modeText: { color: '#38BDF8', fontSize: 9, fontWeight: '700' },
  selectedCallout: {
    position: 'absolute',
    bottom: 62,
    minWidth: 120,
    maxWidth: 196,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 8,
    backgroundColor: 'rgba(10,16,28,0.94)',
    borderWidth: 1,
    alignItems: 'center',
  },
  calloutTime: { fontSize: 9.5, fontWeight: '700' },
  calloutPlace: { color: '#F8FAFC', fontSize: 10.5, fontWeight: '600' },
});
