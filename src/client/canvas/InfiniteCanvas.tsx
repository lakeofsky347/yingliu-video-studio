import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import {
  applyCanvasToProject,
  demoteShotToDraftNode,
  hasCycle,
  isPortCompatible,
  promoteDraftShotToSequence,
  reconcileCanvasWithProject,
} from '../../core/canvas.ts';
import { deleteShot, duplicateShot } from '../../core/index.ts';
import type {
  CanvasAgentPresence,
  CanvasDocumentV1,
  CanvasEdgeRecord,
  CanvasFrameColor,
  CanvasFrameRecord,
  CanvasNodeRecord,
  CanvasPortKind,
  CanvasPortSpec,
  CanvasViewport,
} from '../../shared/canvas-types.ts';
import { CANVAS_NODE_TYPES, CANVAS_SEQUENCE_NODE_ID } from '../../shared/canvas-types.ts';
import type { CanvasRuntimeContext } from '../../shared/canvas-plugin-sdk.ts';
import type { Asset, Shot, VideoProject } from '../../shared/types.ts';
import { getLocale, t, useLocale } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import type { Playhead } from '../playhead-store.ts';
import {
  cameraLod,
  clampZoom,
  computeFitCamera,
  computeFocusCamera,
  easeOutQuint,
  isPinchOrZoomWheel,
  loadSavedViewport,
  saveViewport,
  screenToWorld,
  zoomAtPoint,
} from './camera.ts';
import { Minimap } from './Minimap.tsx';
import { bezierPath, CanvasSpatialIndex, nodeBounds, portAnchorWorld, SpatialIndex, viewportBounds } from './spatial-index.ts';
import { defaultCanvasRegistry, type CanvasPluginRegistry } from './registry.ts';
import { CanvasPluginCard, matchesCanvasShortcut } from './plugin-runtime.tsx';
import { alignNodes, autoArrangeCanvas, prepareAlignmentSnap, type AlignmentGuide } from './snap.ts';
import { createBitBurst, defaultBitPalette, drawBitParticles, stepBitParticles, type BitParticle } from './bit-particles.ts';

export type CanvasToolId = string;

export interface InfiniteCanvasHandle {
  fit: (animate?: boolean) => void;
  focus: (nodeId?: string, scale?: number, animate?: boolean) => void;
  zoom: (scale: number) => void;
  arrange: () => void;
  groupSelection: (title?: string) => void;
  packSubgraph: () => void;
  openQuickAdd: (screenPos?: { x: number; y: number }) => void;
  addNodeAtCenter: (type: string, data?: Record<string, unknown>) => string | null;
  getViewport: () => CanvasViewport;
  getCanvasDoc: () => CanvasDocumentV1;
  selectedIds: () => string[];
  runCommand: (id: string) => boolean;
}

export interface InfiniteCanvasProps {
  project: VideoProject;
  scheme: 'light' | 'dark';
  uiStyle?: 'modern' | 'classic';
  insetForPanes?: boolean;
  viewportLayout?: 'wide' | 'medium' | 'narrow' | 'split';
  visible?: boolean;
  selectedId: string | null;
  locked: boolean;
  playhead: Playhead;
  assetUrl: (asset: Asset) => string;
  shotThumbs: Record<string, string>;
  activeAgents?: CanvasAgentPresence[];
  registry?: CanvasPluginRegistry;
  activeTool: CanvasToolId;
  onToolChange?: (tool: CanvasToolId) => void;
  onSelect: (id: string | null) => void;
  onChange: (project: VideoProject, offerUndo?: boolean) => boolean | void;
  onRemoved?: (removal: { shots: string[]; assets: { name: string; links: number }[] }) => void;
  onViewport?: (scale: number) => void;
  onImportFiles?: (files: FileList | File[]) => void;
  onOpenShotSource: (shotId: string) => void;
  onOpenWordEdit: (shotId?: string) => void;
  onOpenPanel: CanvasRuntimeContext['openPanel'];
  onRequestExport: () => void;
  onNotify: (message: string, tone?: 'info' | 'success' | 'warning' | 'error') => void;
  onConfirmAction: CanvasRuntimeContext['confirmAction'];
  onApiCall: CanvasRuntimeContext['apiCall'];
  onRefreshProject: CanvasRuntimeContext['refreshProject'];
  onMediaCommand: CanvasRuntimeContext['mediaCommand'];
  onOpenSession?: (sessionId: string) => void;
  overlay?: ReactNode;
}

interface WireDragState {
  fromNode: string;
  fromPort: CanvasPortSpec;
  currentX: number;
  currentY: number;
  snapTarget?: { nodeId: string; port: CanvasPortSpec; x: number; y: number };
}

interface QuickAddMenuState {
  screenX: number;
  screenY: number;
  worldX: number;
  worldY: number;
  source?: { nodeId: string; port: CanvasPortSpec };
}

interface ContextMenuState {
  screenX: number;
  screenY: number;
  worldX: number;
  worldY: number;
  kind: 'canvas' | 'node' | 'frame';
  targetId?: string;
}

const FRAME_COLORS: CanvasFrameColor[] = ['neutral', 'blue', 'violet', 'amber', 'green', 'rose'];

function portColor(kind: CanvasPortKind): string {
  if (kind === 'shot') return 'var(--vs-g-link-shot)';
  if (kind === 'image') return 'var(--vs-g-link-asset)';
  if (kind === 'text' || kind === 'prompt' || kind === 'depth') return 'var(--vs-g-link-reference)';
  if (kind === 'audio') return 'var(--vs-kind-audio)';
  if (kind === 'video') return 'var(--vs-kind-video)';
  return 'var(--vs-text-2)';
}

function makeId(prefix: string): string {
  const unique = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}-${unique}`;
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export const InfiniteCanvas = forwardRef<InfiniteCanvasHandle, InfiniteCanvasProps>(function InfiniteCanvas(props, ref) {
  useLocale();
  const {
    project,
    scheme,
    uiStyle = 'modern',
    insetForPanes = false,
    viewportLayout = 'wide',
    visible = true,
    selectedId,
    locked,
    playhead,
    assetUrl,
    shotThumbs,
    activeAgents = [],
    registry = defaultCanvasRegistry,
    activeTool,
    onToolChange,
    onSelect,
    onChange,
    onRemoved,
    onViewport,
    onImportFiles,
    onOpenShotSource,
    onOpenWordEdit,
    onOpenPanel,
    onRequestExport,
    onNotify,
    onConfirmAction,
    onApiCall,
    onRefreshProject,
    onMediaCommand,
    onOpenSession,
    overlay,
  } = props;

  // Subscribe to registry changes so external plugin registrations refresh menus/cards live.
  const registryVersion = useSyncExternalStore(registry.subscribe, registry.getVersion, registry.getVersion);

  const shellRef = useRef<HTMLDivElement>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 800, height: 500 });
  const viewportKey = uiStyle === 'classic' && viewportLayout === 'wide' ? project.id : `${project.id}:${uiStyle}:${insetForPanes ? 'floating' : viewportLayout}`;
  const [camera, setCamera] = useState<CanvasViewport>(() => loadSavedViewport(viewportKey) ?? { x: 40, y: 40, zoom: 0.9 });
  const cameraRef = useRef(camera);
  const runtimeCtxRef = useRef<CanvasRuntimeContext | null>(null);
  cameraRef.current = camera;
  const animRef = useRef(0);
  const cancelGestureRef = useRef<(() => void) | null>(null);
  const touchesRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ ids: [number, number]; camera: CanvasViewport; center: { x: number; y: number }; distance: number } | null>(null);
  const initFittedRef = useRef<string | null>(null);
  const pointerWorldRef = useRef<{ x: number; y: number; active: boolean; fade: number }>({ x: 0, y: 0, active: false, fade: 0 });
  const bitParticlesRef = useRef<BitParticle[]>([]);
  const fxRafRef = useRef(0);
  const fxLastTimeRef = useRef(0);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const schemeRef = useRef(scheme);
  schemeRef.current = scheme;
  const uiStyleRef = useRef<'modern' | 'classic'>(uiStyle);
  uiStyleRef.current = uiStyle;
  const motesRef = useRef<{ x: number; y: number; vx: number; vy: number; size: number; phase: number }[] | null>(null);
  if (!motesRef.current) {
    motesRef.current = Array.from({ length: 20 }, (_, i) => ({
      x: ((i * 73) % 100) / 100,
      y: ((i * 41 + 17) % 100) / 100,
      vx: ((i % 2 === 0 ? 1 : -1) * (0.000008 + (i % 5) * 0.000002)),
      vy: -0.000014 - (i % 4) * 0.000005,
      size: i % 3 === 0 ? 3 : 2,
      phase: i * 1.3,
    }));
  }
  const overlayBounds = useCallback((w: number, h: number) => {
    return insetForPanes
      ? { minX: 256, maxX: w - 292, minY: 66, maxY: h - 148 }
      : { minX: 12, maxX: w - 12, minY: 12, maxY: h - 12 };
  }, [insetForPanes]);
  const fitInSafeZone = useCallback(
    (nodes: readonly CanvasNodeRecord[], frames: readonly CanvasFrameRecord[], w: number, h: number): CanvasViewport => {
      if (!insetForPanes) return computeFitCamera(nodes, frames, w, h);
      const {minX, maxX, minY, maxY} = overlayBounds(w, h);
      const camera = computeFitCamera(nodes, frames, maxX - minX, maxY - minY);
      return {x:camera.x + minX, y:camera.y + minY, zoom:camera.zoom};
    },
    [insetForPanes, overlayBounds],
  );
  const focusInSafeZone = useCallback((node: Pick<CanvasNodeRecord, 'x' | 'y' | 'width' | 'height'>, w: number, h: number, scale?: number) => {
    const {minX, maxX, minY, maxY} = overlayBounds(w, h);
    const camera = computeFocusCamera(node, maxX - minX, maxY - minY, cameraRef.current.zoom, scale);
    return {x:camera.x + minX, y:camera.y + minY, zoom:camera.zoom};
  }, [overlayBounds]);

  // Local transient canvas state for silky 60fps dragging before committing to project save
  const baseCanvas = useMemo(() => reconcileCanvasWithProject(project), [project]);
  const [draftNodes, setDraftNodes] = useState<Map<string, { x: number; y: number; width?: number; height?: number }> | null>(null);
  const [draftFrames, setDraftFrames] = useState<Map<string, { x: number; y: number; width?: number; height?: number }> | null>(null);
  const [selectedSet, setSelectedSet] = useState<Set<string>>(() => (selectedId ? new Set([selectedId]) : new Set()));
  const [editingFrameId, setEditingFrameId] = useState<string | null>(null);
  const [guides, setGuides] = useState<AlignmentGuide[]>([]);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [wireDrag, setWireDrag] = useState<WireDragState | null>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [quickAdd, setQuickAdd] = useState<QuickAddMenuState | null>(null);
  const [quickQuery, setQuickQuery] = useState('');
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [spaceDown, setSpaceDown] = useState(false);
  const spacePressRef = useRef<{ downAt: number; panned: boolean } | null>(null);
  const [playingShotId, setPlayingShotId] = useState<string | null>(null);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const clipboardRef = useRef<string[]>([]);

  // Apply transient drag offsets over baseCanvas
  const liveCanvas = useMemo<CanvasDocumentV1>(() => {
    if (!draftNodes && !draftFrames) return baseCanvas;
    return {
      ...baseCanvas,
      nodes: draftNodes
        ? baseCanvas.nodes.map(n => {
            const d = draftNodes.get(n.id);
            return d ? { ...n, x: d.x, y: d.y, width: d.width ?? n.width, height: d.height ?? n.height } : n;
          })
        : baseCanvas.nodes,
      frames: draftFrames
        ? baseCanvas.frames.map(f => {
            const d = draftFrames.get(f.id);
            return d ? { ...f, x: d.x, y: d.y, width: d.width ?? f.width, height: d.height ?? f.height } : f;
          })
        : baseCanvas.frames,
    };
  }, [baseCanvas, draftNodes, draftFrames]);

  const liveCanvasRef = useRef(liveCanvas);
  liveCanvasRef.current = liveCanvas;
  const currentProjectRef = useRef({ project, locked, onChange });
  currentProjectRef.current = { project, locked, onChange };
  const lifetimeRef = useRef({ projectId: project.id, token: Symbol() });
  if (lifetimeRef.current.projectId !== project.id) lifetimeRef.current = { projectId: project.id, token: Symbol() };
  const projectToken = lifetimeRef.current.token;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const baseCanvasRef = useRef(baseCanvas);
  baseCanvasRef.current = baseCanvas;

  // A gesture belongs to its initiating pointer and project, even when another
  // pointer enters the canvas or React replaces the surrounding component.
  const beginGesture = (pointerId: number | undefined, move: (event: PointerEvent) => void, finish: (event: PointerEvent) => void, cancel: () => void) => {
    cancelGestureRef.current?.();
    const matches = (event: PointerEvent) => pointerId === undefined || event.pointerId === pointerId;
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', abort);
      cancelGestureRef.current = null;
    };
    const onMove = (event: PointerEvent) => { if (matches(event)) move(event); };
    const onUp = (event: PointerEvent) => {
      if (!matches(event)) return;
      cleanup();
      finish(event);
    };
    const abort = () => { cleanup(); cancel(); };
    const onCancel = (event: PointerEvent) => { if (matches(event)) abort(); };
    cancelGestureRef.current = abort;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', abort);
  };

  useEffect(() => () => cancelGestureRef.current?.(), [project.id, locked]);
  useEffect(() => {
    setSelectedSet(selectedId ? new Set([selectedId]) : new Set());
    setEditingFrameId(null);
    setQuickAdd(null);
    setContextMenu(null);
    setHoveredEdgeId(null);
    clipboardRef.current = [];
    spacePressRef.current = null;
    setSpaceDown(false);
  }, [project.id]);

  // Sync external selection into selectedSet (unless user currently has multi-select containing selectedId)
  useEffect(() => {
    setSelectedSet(prev => {
      if (!selectedId) return prev.size ? new Set() : prev;
      if (prev.has(selectedId) && prev.size > 1) return prev;
      if (prev.has(selectedId) && prev.size === 1) return prev;
      return new Set([selectedId]);
    });
  }, [selectedId]);

  // Sync playhead -> playingShotId
  useEffect(() => {
    const shots = new Map(project.shots.map(shot => [shot.id, shot]));
    const sync = () => {
      if (!playhead.playing()) {
        setPlayingShotId(null);
        return;
      }
      const frame = playhead.frame();
      let cursor = 0;
      let hit: string | null = null;
      for (const id of project.shotOrder) {
        const s = shots.get(id);
        if (!s) continue;
        if (frame >= cursor && frame < cursor + s.durationFrames) {
          hit = id;
          break;
        }
        cursor += s.durationFrames;
      }
      setPlayingShotId(hit);
    };
    sync();
    return playhead.subscribe(sync);
  }, [playhead, project.shotOrder, project.shots]);

  // Observe container size
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const rect = shell.getBoundingClientRect();
      setSize({ width: Math.max(100, Math.round(rect.width)), height: Math.max(100, Math.round(rect.height)) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(shell);
    return () => ro.disconnect();
  }, []);

  // Camera animation helper
  const stopAnim = useCallback(() => {
    if (animRef.current) cancelAnimationFrame(animRef.current);
    animRef.current = 0;
  }, []);

  const applyCamera = useCallback(
    (next: CanvasViewport, persist = true) => {
      if (!Number.isFinite(next.x) || !Number.isFinite(next.y) || !Number.isFinite(next.zoom) || next.zoom <= 0) return;
      cameraRef.current = next;
      setCamera(next);
      onViewport?.(next.zoom);
      if (persist) saveViewport(viewportKey, next);
    },
    [onViewport, viewportKey],
  );
  const viewportSize = () => {
    const shell = shellRef.current;
    return shell && shell.clientWidth > 0 && shell.clientHeight > 0
      ? { width: shell.clientWidth, height: shell.clientHeight }
      : sizeRef.current;
  };

  const animateTo = useCallback(
    (target: CanvasViewport, animate = true) => {
      stopAnim();
      if (!animate || reducedMotion() || typeof requestAnimationFrame !== 'function') {
        applyCamera(target);
        return;
      }
      const start = performance.now();
      const from = { ...cameraRef.current };
      const duration = 260;
      const step = (now: number) => {
        const k = Math.min(1, (now - start) / duration);
        const e = easeOutQuint(k);
        const next: CanvasViewport = {
          x: from.x + (target.x - from.x) * e,
          y: from.y + (target.y - from.y) * e,
          zoom: from.zoom + (target.zoom - from.zoom) * e,
        };
        applyCamera(next, k >= 1);
        animRef.current = k < 1 ? requestAnimationFrame(step) : 0;
      };
      animRef.current = requestAnimationFrame(step);
    },
    [applyCamera, stopAnim],
  );

  useEffect(() => () => { cancelGestureRef.current?.(); stopAnim(); }, [viewportKey, stopAnim]);

  useEffect(() => {
    const move = (event: PointerEvent) => {
      const touches = touchesRef.current;
      if (!touches.has(event.pointerId)) return;
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const pinch = pinchRef.current;
      const rect = shellRef.current?.getBoundingClientRect();
      if (!pinch || !rect) return;
      const [a, b] = pinch.ids.map(id => touches.get(id));
      if (!a || !b) return;
      const centerX = (a.x + b.x) / 2 - rect.left;
      const centerY = (a.y + b.y) / 2 - rect.top;
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      const next = zoomAtPoint(pinch.camera, pinch.camera.zoom * distance / pinch.distance, pinch.center.x, pinch.center.y);
      applyCamera({ ...next, x: next.x + centerX - pinch.center.x, y: next.y + centerY - pinch.center.y }, false);
    };
    const up = (event: PointerEvent) => {
      touchesRef.current.delete(event.pointerId);
      if (pinchRef.current?.ids.includes(event.pointerId)) {
        pinchRef.current = null;
        saveViewport(viewportKey, cameraRef.current);
      }
    };
    const reset = () => {
      touchesRef.current.clear();
      if (pinchRef.current) saveViewport(viewportKey, cameraRef.current);
      pinchRef.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.removeEventListener('blur', reset);
      reset();
    };
  }, [applyCamera, viewportKey]);

  // Fit on initial project load when no saved viewport exists
  useEffect(() => {
    if (!visible || initFittedRef.current === viewportKey) return;
    const shell = shellRef.current;
    if (!shell || shell.clientWidth <= 120 || shell.clientHeight <= 120) return;
    stopAnim();
    initFittedRef.current = viewportKey;
    const saved = loadSavedViewport(viewportKey);
    if (saved) applyCamera(saved, false);
    else animateTo(fitInSafeZone(baseCanvas.nodes, baseCanvas.frames, shell.clientWidth, shell.clientHeight), false);
  }, [viewportKey, visible, size.width, size.height, baseCanvas.nodes, baseCanvas.frames, applyCamera, animateTo, fitInSafeZone, stopAnim]);

  // Draw crisp architectural dot matrix + atmospheric tint + cursor-reactive bit grid + event bit bursts.
  const drawBgCanvas = useCallback(() => {
    const el = bgCanvasRef.current;
    if (!el) return;
    const curSize = sizeRef.current;
    const curCam = cameraRef.current;
    const isLight = schemeRef.current === 'light';
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const targetW = Math.round(curSize.width * dpr);
    const targetH = Math.round(curSize.height * dpr);
    if (el.width !== targetW || el.height !== targetH) {
      el.width = targetW;
      el.height = targetH;
    }
    const ctx = el.getContext('2d');
    if (!ctx) return;

    const isModern = uiStyleRef.current === 'modern';
    const bg = isModern
      ? (isLight ? 'rgb(238, 242, 248)' : 'rgb(11, 12, 16)')
      : (isLight ? 'rgb(243, 245, 250)' : 'rgb(16, 17, 21)');
    const dotMinor = isLight ? 'rgba(15, 23, 42, 0.085)' : 'rgba(255, 255, 255, 0.07)';
    const dotMajor = isLight ? 'rgba(15, 23, 42, 0.16)' : 'rgba(255, 255, 255, 0.14)';

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, curSize.width, curSize.height);

    // Subtle luminous atmospheric washes so frosted cards & HUD visibly refract depth
    const washBoost = isModern ? 1.38 : 1;
    const g1 = ctx.createRadialGradient(curSize.width * 0.2, curSize.height * 0.16, 10, curSize.width * 0.2, curSize.height * 0.16, Math.max(curSize.width, curSize.height) * 0.6);
    g1.addColorStop(0, isLight ? `rgba(59, 116, 232, ${Math.min(0.24, 0.14 * washBoost)})` : `rgba(59, 130, 246, ${Math.min(0.26, 0.16 * washBoost)})`);
    g1.addColorStop(1, 'transparent');
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, curSize.width, curSize.height);

    const g2 = ctx.createRadialGradient(curSize.width * 0.82, curSize.height * 0.78, 10, curSize.width * 0.82, curSize.height * 0.78, Math.max(curSize.width, curSize.height) * 0.56);
    g2.addColorStop(0, isLight ? `rgba(124, 58, 237, ${Math.min(0.18, 0.11 * washBoost)})` : `rgba(139, 92, 246, ${Math.min(0.22, 0.13 * washBoost)})`);
    g2.addColorStop(1, 'transparent');
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, curSize.width, curSize.height);

    if (isLight || isModern) {
      const g3 = ctx.createRadialGradient(curSize.width * 0.52, curSize.height * 0.92, 10, curSize.width * 0.52, curSize.height * 0.92, Math.max(curSize.width, curSize.height) * 0.44);
      g3.addColorStop(0, isLight ? 'rgba(34, 197, 94, 0.09)' : 'rgba(78, 209, 126, 0.1)');
      g3.addColorStop(1, 'transparent');
      ctx.fillStyle = g3;
      ctx.fillRect(0, 0, curSize.width, curSize.height);
    }

    // Subtle slow cinema bit-motes (modern mode only, respecting prefers-reduced-motion)
    if (isModern && !reducedMotion() && motesRef.current) {
      const palette = defaultBitPalette(isLight ? 'light' : 'dark');
      const now = performance.now();
      for (let i = 0; i < motesRef.current.length; i++) {
        const m = motesRef.current[i]!;
        const pulse = 0.22 + 0.52 * (0.5 + 0.5 * Math.sin(now * 0.0014 + m.phase));
        ctx.globalAlpha = pulse * (isLight ? 0.34 : 0.4);
        ctx.fillStyle = palette[i % palette.length]!;
        ctx.fillRect(Math.round(m.x * curSize.width), Math.round(m.y * curSize.height), m.size, m.size);
      }
      ctx.globalAlpha = 1;
    }

    const scale = curCam.zoom;
    if (scale >= 0.25) {
      const minX = -curCam.x / scale;
      const minY = -curCam.y / scale;
      const maxX = minX + curSize.width / scale;
      const maxY = minY + curSize.height / scale;

      ctx.save();
      ctx.translate(curCam.x, curCam.y);
      ctx.scale(scale, scale);

      const gap = 24;
      const majorGap = 96;
      // Very large imported coordinates can exceed floating-point grid precision.
      if (minX + gap === minX || minY + gap === minY) {
        ctx.restore();
        return;
      }
      const pointer = pointerWorldRef.current;
      const bitRadius = 188;
      const bitRadiusSq = bitRadius * bitRadius;
      const showBits = pointer.fade > 0.02 && !reducedMotion() && baseCanvasRef.current.nodes.length <= 300;

      if (scale >= 0.42) {
        const r = Math.max(0.85, 1.0 / scale);
        ctx.fillStyle = dotMinor;
        const x0 = Math.floor(minX / gap) * gap;
        const y0 = Math.floor(minY / gap) * gap;
        ctx.beginPath();
        for (let x = x0; x <= maxX; x += gap) {
          for (let y = y0; y <= maxY; y += gap) {
            if (x % majorGap === 0 && y % majorGap === 0) continue;
            ctx.moveTo(x + r, y);
            ctx.arc(x, y, r, 0, Math.PI * 2);
          }
        }
        ctx.fill();
      }

      const mx0 = Math.floor(minX / majorGap) * majorGap;
      const my0 = Math.floor(minY / majorGap) * majorGap;
      const arm = Math.max(2.2, 3 / scale);
      ctx.strokeStyle = dotMajor;
      ctx.lineWidth = Math.max(0.85, 0.9 / scale);
      ctx.beginPath();
      for (let x = mx0; x <= maxX; x += majorGap) {
        for (let y = my0; y <= maxY; y += majorGap) {
          ctx.moveTo(x - arm, y);
          ctx.lineTo(x + arm, y);
          ctx.moveTo(x, y - arm);
          ctx.lineTo(x, y + arm);
        }
      }
      ctx.stroke();

      // Cursor-reactive digital bit matrix (crisp squares tinted in DSH accent harmonics)
      if (showBits && scale >= 0.34) {
        const bx0 = Math.floor((pointer.x - bitRadius) / gap) * gap;
        const bx1 = Math.ceil((pointer.x + bitRadius) / gap) * gap;
        const by0 = Math.floor((pointer.y - bitRadius) / gap) * gap;
        const by1 = Math.ceil((pointer.y + bitRadius) / gap) * gap;
        const accentA = isLight ? 'rgb(65, 118, 230)' : 'rgb(122, 170, 255)';
        const accentB = isLight ? 'rgb(124, 58, 237)' : 'rgb(167, 139, 250)';
        for (let x = bx0; x <= bx1; x += gap) {
          for (let y = by0; y <= by1; y += gap) {
            const dx = x - pointer.x;
            const dy = y - pointer.y;
            const dSq = dx * dx + dy * dy;
            if (dSq >= bitRadiusSq) continue;
            const ratio = 1 - Math.sqrt(dSq) / bitRadius;
            const strength = ratio * ratio * pointer.fade;
            if (strength < 0.04) continue;
            const isMajor = x % majorGap === 0 && y % majorGap === 0;
            const sq = (isMajor ? 4.8 : 2.5 + strength * 2.4) / Math.max(0.55, Math.min(1.4, scale));
            ctx.globalAlpha = Math.min(0.92, strength * (isLight ? 0.68 : 0.88));
            ctx.fillStyle = ((x / gap + y / gap) & 1) === 0 ? accentA : accentB;
            ctx.fillRect(x - sq / 2, y - sq / 2, sq, sq);
            if (isMajor && strength > 0.25) {
              const armBit = sq * 1.45;
              ctx.globalAlpha = Math.min(0.55, strength * 0.55);
              ctx.fillRect(x - armBit, y - 0.5, armBit * 2, 1);
              ctx.fillRect(x - 0.5, y - armBit, 1, armBit * 2);
            }
          }
        }
        ctx.globalAlpha = 1;
      }

      // Render world-space event bit bursts cleanly over grid
      if (bitParticlesRef.current.length > 0) {
        drawBitParticles(ctx, bitParticlesRef.current);
      }

      ctx.restore();
    }
  }, []);

  const scheduleFxLoop = useCallback(() => {
    if (fxRafRef.current || typeof requestAnimationFrame !== 'function') return;
    fxLastTimeRef.current = performance.now();
    const step = (now: number) => {
      const dt = Math.min(48, Math.max(0, now - fxLastTimeRef.current));
      fxLastTimeRef.current = now;
      const pointer = pointerWorldRef.current;
      if (pointer.active) {
        pointer.fade = Math.min(1, pointer.fade + dt / 110);
      } else {
        pointer.fade = Math.max(0, pointer.fade - dt / 440);
      }
      if (bitParticlesRef.current.length > 0) {
        bitParticlesRef.current = stepBitParticles(bitParticlesRef.current, dt);
      }
      drawBgCanvas();
      const needsMore = bitParticlesRef.current.length > 0 || (pointer.active ? pointer.fade < 0.99 : pointer.fade > 0.01);
      fxRafRef.current = needsMore ? requestAnimationFrame(step) : 0;
    };
    fxRafRef.current = requestAnimationFrame(step);
  }, [drawBgCanvas]);

  const spawnCanvasBits = useCallback(
    (worldX: number, worldY: number, opts?: { count?: number; colors?: readonly string[]; speed?: number }) => {
      if (reducedMotion()) return;
      const burst = createBitBurst(worldX, worldY, {
        count: baseCanvasRef.current.nodes.length > 300 ? Math.min(6, opts?.count ?? 14) : opts?.count ?? 14,
        speed: opts?.speed ?? 0.19,
        sizeMin: 3,
        sizeMax: 5,
        lifeMs: 520,
        colors: opts?.colors ?? defaultBitPalette(schemeRef.current),
      });
      const particleBudget = baseCanvasRef.current.nodes.length > 300 ? 32 : 160;
      bitParticlesRef.current = [...bitParticlesRef.current, ...burst].slice(-particleBudget);
      scheduleFxLoop();
    },
    [scheduleFxLoop],
  );

  useEffect(() => {
    drawBgCanvas();
  }, [camera, size.width, size.height, scheme, uiStyle, drawBgCanvas]);

  // Subtle ambient drift loop strictly in modern mode while canvas is visible & page active.
  useEffect(() => {
    if (uiStyle !== 'modern' || !visible || typeof requestAnimationFrame !== 'function') return;
    const motion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      if (document.hidden || motion?.matches) { raf = 0; return; }
      const elapsed = now - last;
      if (elapsed >= 50 && motesRef.current) {
        const dt = Math.min(100, elapsed);
        last = now;
        for (const m of motesRef.current) {
          m.x = (m.x + m.vx * dt + 1) % 1;
          m.y = (m.y + m.vy * dt + 1) % 1;
        }
        if (!fxRafRef.current) drawBgCanvas();
      }
      raf = requestAnimationFrame(tick);
    };
    const sync = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      if (document.hidden || motion?.matches) { drawBgCanvas(); return; }
      last = performance.now();
      raf = requestAnimationFrame(tick);
    };
    document.addEventListener('visibilitychange', sync);
    motion?.addEventListener('change', sync);
    sync();
    return () => {
      if (raf) cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', sync);
      motion?.removeEventListener('change', sync);
    };
  }, [uiStyle, visible, drawBgCanvas]);

  useEffect(() => () => {
    if (fxRafRef.current) cancelAnimationFrame(fxRafRef.current);
    fxRafRef.current = 0;
  }, []);

  // Project commit helpers
  const commitCanvas = useCallback(
    (nextCanvas: CanvasDocumentV1, options?: { syncSequence?: boolean; syncBindings?: boolean; offerUndo?: boolean }) => {
      const current = currentProjectRef.current;
      if (!mountedRef.current || current.locked || lifetimeRef.current.token !== projectToken) return false;
      let nextProject: VideoProject;
      try {
        nextProject = applyCanvasToProject(current.project, nextCanvas, options);
      } catch (error) {
        onNotify(error instanceof Error ? error.message : String(error), 'error');
        return false;
      }
      const result = current.onChange(nextProject, options?.offerUndo);
      if (result !== false) {
        currentProjectRef.current = { ...current, project: nextProject };
        baseCanvasRef.current = reconcileCanvasWithProject(nextProject);
      }
      return result;
    },
    [projectToken, onNotify],
  );

  const updateNode = useCallback(
    (nodeId: string, patch: Partial<CanvasNodeRecord>) => {
      if (lifetimeRef.current.token !== projectToken) return;
      const next = structuredClone(baseCanvasRef.current);
      if (!next.nodes.some(n => n.id === nodeId)) return;
      next.nodes = next.nodes.map(n => (n.id === nodeId ? { ...n, ...patch } : n));
      commitCanvas(next, { syncSequence: false, syncBindings: false });
    },
    [commitCanvas, projectToken],
  );

  const updateNodeData = useCallback(
    (nodeId: string, patch: Record<string, unknown>) => {
      if (lifetimeRef.current.token !== projectToken) return;
      const next = structuredClone(baseCanvasRef.current);
      if (!next.nodes.some(n => n.id === nodeId)) return;
      next.nodes = next.nodes.map(n => (n.id === nodeId ? { ...n, data: { ...n.data, ...patch } } : n));
      commitCanvas(next, { syncSequence: false, syncBindings: Object.hasOwn(patch, 'outputAssetId') });
    },
    [commitCanvas, projectToken],
  );

  const deleteNodes = useCallback(
    (ids: string[]) => {
      const current = currentProjectRef.current;
      if (!mountedRef.current || current.locked || lifetimeRef.current.token !== projectToken || !ids.length) return;
      const removal = { shots: [] as string[], assets: [] as { name: string; links: number }[] };
      const nextCanvas = structuredClone(baseCanvasRef.current);
      const selected = new Set(ids);
      const removable = new Set(nextCanvas.nodes.filter(node => selected.has(node.id) && !node.locked && node.id !== CANVAS_SEQUENCE_NODE_ID).map(node => node.id));
      if (!removable.size) return;
      const shots = current.project.shots.filter(shot => removable.has(shot.id));
      const assets = current.project.assets.filter(asset => removable.has(asset.id));
      const kept = new Set(assets.map(asset => asset.id));
      nextCanvas.nodes = nextCanvas.nodes.filter(node => !removable.has(node.id) || kept.has(node.id));
      for (const asset of assets) removal.assets.push({ name: asset.name, links: nextCanvas.edges.filter(edge => edge.fromNode === asset.id || edge.toNode === asset.id).length });
      nextCanvas.edges = nextCanvas.edges.filter(edge => !removable.has(edge.fromNode) && !removable.has(edge.toNode));
      if (shots.length) {
        let next = applyCanvasToProject(current.project, nextCanvas, { syncSequence: false, syncBindings: true });
        for (const shot of shots) { next = deleteShot(next, shot.id); removal.shots.push(shot.title); }
        next.extensions.canvas = reconcileCanvasWithProject(next);
        if (current.onChange(next, true) === false) return;
        currentProjectRef.current = { ...current, project: next };
        baseCanvasRef.current = reconcileCanvasWithProject(next);
      } else if (commitCanvas(nextCanvas, { syncSequence: false, syncBindings: true, offerUndo: true }) === false) return;
      setSelectedSet(new Set());
      onSelect(null);
      if (removal.shots.length || removal.assets.length) onRemoved?.(removal);
    },
    [commitCanvas, onRemoved, onSelect, projectToken],
  );

  const duplicateNodeById = useCallback(
    (nodeId: string) => {
      const current = currentProjectRef.current;
      if (!mountedRef.current || current.locked || lifetimeRef.current.token !== projectToken) return;
      if (current.project.shots.some(s => s.id === nodeId)) {
        const nextProject = duplicateShot(current.project, nodeId, getLocale());
        if (current.onChange(nextProject) !== false) {
          currentProjectRef.current = { ...current, project: nextProject };
          baseCanvasRef.current = reconcileCanvasWithProject(nextProject);
        }
        return;
      }
      const source = baseCanvasRef.current.nodes.find(n => n.id === nodeId);
      if (!source || source.id === CANVAS_SEQUENCE_NODE_ID || source.type.startsWith('asset/')) return;
      const copy: CanvasNodeRecord = {
        ...structuredClone(source),
        id: makeId('node'),
        x: source.x + 36,
        y: source.y + 36,
      };
      const next = structuredClone(baseCanvasRef.current);
      next.nodes.push(copy);
      if (commitCanvas(next, { syncSequence: false, syncBindings: false }) === false) return;
      setSelectedSet(new Set([copy.id]));
      onSelect(copy.id);
    },
    [commitCanvas, onSelect, projectToken],
  );

  const currentPorts = useCallback((nodeId: string, canvas = baseCanvasRef.current) => {
    const node = canvas.nodes.find(entry => entry.id === nodeId);
    return node ? registry.getNode(node.type)?.ports(node, canvas, currentProjectRef.current.project) ?? [] : [];
  }, [registry]);

  const createNodeAt = useCallback(
    (type: string, worldX: number, worldY: number, data?: Record<string, unknown>, connectFrom?: { nodeId: string; port: CanvasPortSpec }): string | null => {
      if (!mountedRef.current || currentProjectRef.current.locked || lifetimeRef.current.token !== projectToken) return null;
      const plugin = registry.getNode(type);
      if (!plugin) return null;
      const id = makeId(type.replace(/[^a-z0-9]/gi, '-'));
      const node: CanvasNodeRecord = {
        id,
        type,
        x: Math.round(worldX - plugin.defaultSize.width / 2),
        y: Math.round(worldY - 36),
        width: plugin.defaultSize.width,
        height: plugin.defaultSize.height,
        data: { ...(plugin.defaultData ? plugin.defaultData() : {}), ...(data ?? {}) },
      };
      const next = structuredClone(baseCanvasRef.current);
      next.nodes.push(node);

      if (connectFrom) {
        const source = currentPorts(connectFrom.nodeId).find(port => port.id === connectFrom.port.id && port.direction === connectFrom.port.direction);
        if (!source) return null;
        const targetPorts = plugin.ports(node, next, currentProjectRef.current.project);
        const match = targetPorts.find(p =>
          p.direction !== source.direction &&
          (source.direction === 'output' ? isPortCompatible(source.kind, p.kind) : isPortCompatible(p.kind, source.kind)),
        );
        if (!match) return null;
        const fromNode = source.direction === 'output' ? connectFrom.nodeId : id;
        const toNode = source.direction === 'output' ? id : connectFrom.nodeId;
        const input = source.direction === 'input' ? source : match;
        const output = source.direction === 'output' ? source : match;
        const role = input.role ?? output.role ?? 'data';
        if (!input.multiple) next.edges = next.edges.filter(edge => edge.toNode !== toNode || edge.toPort !== input.id);
        if (role === 'sequence') next.edges = next.edges.filter(edge => edge.role !== 'sequence' || edge.fromNode !== fromNode || edge.fromPort !== output.id);
        next.edges.push({
          id: `e:${fromNode}:${output.id}->${toNode}:${input.id}`,
          fromNode,
          fromPort: output.id,
          toNode,
          toPort: input.id,
          kind: output.kind,
          role,
        });
      }

      if (commitCanvas(next, { syncSequence: next.edges.some(edge => (edge.fromNode === id || edge.toNode === id) && edge.role === 'sequence'), syncBindings: true }) === false) return null;
      setSelectedSet(new Set([id]));
      onSelect(id);
      spawnCanvasBits(node.x + node.width / 2, node.y + node.height / 2, { count: 18, speed: 0.23 });
      return id;
    },
    [commitCanvas, currentPorts, onSelect, projectToken, registry, spawnCanvasBits],
  );

  const spawnNodes = useCallback(
    (nodes: CanvasNodeRecord[], edges: CanvasEdgeRecord[] = []) => {
      if (currentProjectRef.current.locked || lifetimeRef.current.token !== projectToken || (!nodes.length && !edges.length)) return;
      const next = structuredClone(baseCanvasRef.current);
      next.nodes.push(...nodes);
      next.edges.push(...edges);
      commitCanvas(next, { syncSequence: false, syncBindings: false });
    },
    [commitCanvas, projectToken],
  );

  const groupSelection = useCallback(
    (title?: string) => {
      if (locked) return;
      const chosen = liveCanvasRef.current.nodes.filter(n => selectedSet.has(n.id));
      const pad = 28;
      const header = 34;
      let frame: CanvasFrameRecord;
      if (chosen.length) {
        const minX = Math.min(...chosen.map(n => n.x)) - pad;
        const minY = Math.min(...chosen.map(n => n.y)) - pad - header;
        const maxX = Math.max(...chosen.map(n => n.x + n.width)) + pad;
        const maxY = Math.max(...chosen.map(n => n.y + n.height)) + pad;
        frame = { id: makeId('frame'), title: title || t('镜头分组'), x: Math.round(minX), y: Math.round(minY), width: Math.round(maxX - minX), height: Math.round(maxY - minY), color: 'neutral' };
      } else {
        const center = screenToWorld(size.width / 2, size.height / 2, cameraRef.current);
        frame = { id: makeId('frame'), title: title || t('镜头分组'), x: Math.round(center.x - 240), y: Math.round(center.y - 160), width: 480, height: 320, color: 'neutral' };
      }
      const next = structuredClone(liveCanvasRef.current);
      next.frames.push(frame);
      if (chosen.length) {
        const ids = new Set(chosen.map(n => n.id));
        next.nodes = next.nodes.map(n => (ids.has(n.id) ? { ...n, frameId: frame.id } : n));
      }
      commitCanvas(next, { syncSequence: false, syncBindings: false });
      setEditingFrameId(frame.id);
      spawnCanvasBits(frame.x + frame.width / 2, frame.y + frame.height / 2, { count: 20, speed: 0.27 });
    },
    [commitCanvas, locked, selectedSet, size.height, size.width, spawnCanvasBits],
  );

  const packSubgraph = useCallback(() => {
    if (locked || selectedSet.size < 2) return;
    const chosen = liveCanvasRef.current.nodes.filter(n => selectedSet.has(n.id) && n.id !== CANVAS_SEQUENCE_NODE_ID);
    if (chosen.length < 2) return;
    const minX = Math.min(...chosen.map(n => n.x));
    const minY = Math.min(...chosen.map(n => n.y));
    const maxX = Math.max(...chosen.map(n => n.x + n.width));
    const maxY = Math.max(...chosen.map(n => n.y + n.height));
    const chosenIds = new Set(chosen.map(n => n.id));
    const internalEdges = liveCanvasRef.current.edges.filter(e => chosenIds.has(e.fromNode) && chosenIds.has(e.toNode));
    const plugin = registry.getNode(CANVAS_NODE_TYPES.subgraph);
    const id = makeId('subgraph');
    const subNode: CanvasNodeRecord = {
      id,
      type: CANVAS_NODE_TYPES.subgraph,
      x: Math.round((minX + maxX) / 2 - (plugin?.defaultSize.width ?? 250) / 2),
      y: Math.round((minY + maxY) / 2 - (plugin?.defaultSize.height ?? 160) / 2),
      width: plugin?.defaultSize.width ?? 250,
      height: plugin?.defaultSize.height ?? 160,
      data: {
        title: t('子图 · {count} 节点', { count: chosen.length }),
        childIds: [...chosenIds],
        edgeCount: internalEdges.length,
        collapsed: true,
      },
    };
    const next = structuredClone(liveCanvasRef.current);
    next.nodes.push(subNode);
    commitCanvas(next, { syncSequence: false, syncBindings: false });
    setSelectedSet(new Set([id]));
    onSelect(id);
  }, [commitCanvas, locked, onSelect, registry, selectedSet]);

  const arrange = useCallback(() => {
    if (locked) return;
    const arranged = autoArrangeCanvas(liveCanvasRef.current, project.shotOrder);
    commitCanvas(arranged, { syncSequence: false, syncBindings: false });
    const c = screenToWorld(size.width / 2, size.height / 2, cameraRef.current);
    spawnCanvasBits(c.x, c.y, { count: 18, speed: 0.28 });
    animateTo(fitInSafeZone(arranged.nodes, arranged.frames, size.width, size.height));
  }, [animateTo, commitCanvas, fitInSafeZone, locked, project.shotOrder, size.height, size.width, spawnCanvasBits]);

  // Expose imperative handle
  useImperativeHandle(
    ref,
    () => ({
      fit: (animate = true) => {
        initFittedRef.current = viewportKey;
        const { width, height } = viewportSize();
        animateTo(fitInSafeZone(liveCanvasRef.current.nodes, liveCanvasRef.current.frames, width, height), animate);
      },
      focus: (nodeId?: string, scale?: number, animate = true) => {
        const targetId = nodeId ?? [...selectedSet][0] ?? project.shotOrder[0];
        const node = liveCanvasRef.current.nodes.find(n => n.id === targetId) ?? liveCanvasRef.current.frames.find(f => f.id === targetId);
        if (!node) return;
        initFittedRef.current = viewportKey;
        const { width, height } = viewportSize();
        animateTo(focusInSafeZone(node, width, height, scale), animate);
      },
      zoom: (nextZoom: number) => {
        stopAnim();
        applyCamera(zoomAtPoint(cameraRef.current, clampZoom(nextZoom), size.width / 2, size.height / 2));
      },
      arrange,
      groupSelection,
      packSubgraph,
      openQuickAdd: screenPos => {
        const sx = screenPos?.x ?? size.width / 2;
        const sy = screenPos?.y ?? size.height / 2;
        const w = screenToWorld(sx, sy, cameraRef.current);
        setQuickQuery('');
        setQuickAdd({ screenX: sx, screenY: sy, worldX: w.x, worldY: w.y });
      },
      addNodeAtCenter: (type, data) => {
        const { width, height } = viewportSize();
        const w = screenToWorld(width / 2, height / 2, cameraRef.current);
        return createNodeAt(type, w.x, w.y, data);
      },
      getViewport: () => cameraRef.current,
      getCanvasDoc: () => liveCanvasRef.current,
      selectedIds: () => [...selectedSet],
      runCommand: id => {
        return !!runtimeCtxRef.current && registry.runCommand(id, runtimeCtxRef.current);
      },
    }),
    [animateTo, applyCamera, arrange, createNodeAt, fitInSafeZone, focusInSafeZone, groupSelection, packSubgraph, project.shotOrder, registry, selectedSet, size.height, size.width, stopAnim, viewportKey],
  );

  // Wheel pan & cursor-anchored pinch zoom
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as Element)?.closest('.vs-ic-popover, .vs-ic-ctx, .vs-ic-dock, textarea, [data-ic-scroll]')) return;
      e.preventDefault();
      if (cancelGestureRef.current || pinchRef.current) return;
      stopAnim();
      const rect = shell.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      if (isPinchOrZoomWheel(e)) {
        const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.08 : 0.008));
        applyCamera(zoomAtPoint(cameraRef.current, cameraRef.current.zoom * factor, sx, sy));
      } else {
        applyCamera({
          ...cameraRef.current,
          x: cameraRef.current.x - e.deltaX,
          y: cameraRef.current.y - e.deltaY,
        });
      }
    };
    shell.addEventListener('wheel', onWheel, { passive: false });
    return () => shell.removeEventListener('wheel', onWheel);
  }, [applyCamera, stopAnim]);

  // Keyboard shortcuts (short Space = play/pause; Space hold+drag = hand pan)
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as Element | null;
      if (target?.closest('input, textarea, select, [contenteditable=true], button')) return;
      if (e.key === ' ') {
        if (!e.repeat) {
          spacePressRef.current = { downAt: performance.now(), panned: false };
          setSpaceDown(true);
        }
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.key === 'Escape') {
        cancelGestureRef.current?.();
        setQuickAdd(null);
        setContextMenu(null);
        setWireDrag(null);
        onToolChange?.('select');
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedSet.size && !locked) {
        e.preventDefault();
        e.stopImmediatePropagation();
        deleteNodes([...selectedSet]);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd' && selectedSet.size && !locked) {
        e.preventDefault();
        [...selectedSet].forEach(duplicateNodeById);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c' && selectedSet.size) {
        clipboardRef.current = [...selectedSet];
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'v' && !locked) {
        if (clipboardRef.current.length) {
          e.preventDefault();
          clipboardRef.current.forEach(duplicateNodeById);
        }
        return;
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        const lower = e.key.toLowerCase();
        if (lower === 'v') onToolChange?.('select');
        else if (lower === 'h') onToolChange?.('hand');
        else if (lower === 'f') onToolChange?.('frame');
        else if (lower === 'n') onToolChange?.('note');
        else if (lower === 'c') onToolChange?.('comment');
        if (['v', 'h', 'f', 'n', 'c'].includes(lower)) return;
      }
      if (e.repeat || !runtimeCtxRef.current) return;
      const tool = !locked && registry.listTools().find(entry => entry.onPointerDown && matchesCanvasShortcut(entry.shortcut, e));
      if (tool && onToolChange) {
        e.preventDefault();
        e.stopPropagation();
        onToolChange(tool.id);
        return;
      }
      const command = registry.listCommands().find(entry => (!locked || entry.group === 'navigate') && matchesCanvasShortcut(entry.shortcut, e));
      if (command) {
        e.preventDefault();
        e.stopPropagation();
        registry.runCommand(command.id, runtimeCtxRef.current);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === ' ') {
        const press = spacePressRef.current;
        spacePressRef.current = null;
        setSpaceDown(false);
        if (press && !press.panned && performance.now() - press.downAt < 240) {
          playhead.toggle();
        }
      }
    };
    const onPaste = (e: ClipboardEvent) => {
      if (locked || !onImportFiles) return;
      const target = e.target as Element | null;
      if (target?.closest('input, textarea, select, [contenteditable=true]')) return;
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length) {
        e.preventDefault();
        onImportFiles(files);
      }
    };
    const onBlur = () => {
      spacePressRef.current = null;
      setSpaceDown(false);
    };
    shell.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    shell.addEventListener('paste', onPaste);
    return () => {
      shell.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      shell.removeEventListener('paste', onPaste);
    };
  }, [deleteNodes, duplicateNodeById, locked, onImportFiles, onToolChange, playhead, registry, selectedSet]);

  // Port topology changes with the committed graph; pointer movement changes only geometry.
  const nodePortsMap = useMemo(() => {
    const map = new Map<string, CanvasPortSpec[]>();
    for (const node of baseCanvas.nodes) {
      const plugin = registry.getNode(node.type);
      map.set(node.id, plugin ? plugin.ports(node, baseCanvas, project) : []);
    }
    return map;
  }, [baseCanvas, project, registry, registryVersion]);
  const graphIndex = useMemo(() => new CanvasSpatialIndex(baseCanvas, nodePortsMap), [baseCanvas, nodePortsMap]);
  const nodePortsRef = useRef(nodePortsMap);
  nodePortsRef.current = nodePortsMap;
  const spatial = useMemo(() => graphIndex.withDraft(draftNodes), [graphIndex, draftNodes]);
  const spatialRef = useRef(spatial);
  spatialRef.current = spatial;
  const visibleBounds = useMemo(() => viewportBounds(camera, size.width, size.height, 260), [camera, size]);
  const visibleNodes = useMemo(() => spatial.queryNodes(visibleBounds), [spatial, visibleBounds]);
  const visibleEdges = useMemo(() => spatial.queryEdges(visibleBounds), [spatial, visibleBounds]);
  const frameIndex = useMemo(() => new SpatialIndex(liveCanvas.frames, nodeBounds), [liveCanvas.frames]);
  const editingFrame = editingFrameId ? liveCanvas.frames.find(frame => frame.id === editingFrameId) : undefined;
  const visibleFrames = useMemo(() => {
    const frames = frameIndex.query(visibleBounds);
    if (editingFrame && !frames.includes(editingFrame)) frames.push(editingFrame);
    return frames;
  }, [editingFrame, frameIndex, visibleBounds]);
  const lod = cameraLod(camera.zoom);
  const denseOverview = lod !== 'full' && visibleNodes.length > 100;
  const animateWires = lod !== 'micro' && visibleEdges.length <= 150 && !reducedMotion();
  const nodeById = useMemo(() => new Map(liveCanvas.nodes.map(n => [n.id, n])), [liveCanvas.nodes]);
  const edgesByNode = graphIndex;
  const shotsById = useMemo(() => new Map(project.shots.map(shot => [shot.id, shot])), [project.shots]);
  const assetsById = useMemo(() => new Map(project.assets.map(asset => [asset.id, asset])), [project.assets]);
  const agentsByNode = useMemo(() => {
    const map = new Map<string, CanvasAgentPresence>();
    for (const agent of activeAgents) for (const id of agent.nodeIds) if (!map.has(id)) map.set(id, agent);
    return map;
  }, [activeAgents]);

  // Build runtime context passed to node plugins
  const runtimeCtx = useMemo<CanvasRuntimeContext>(
    () => {
      const isCurrent = () => mountedRef.current && lifetimeRef.current.token === projectToken;
      const canEdit = () => isCurrent() && !currentProjectRef.current.locked;
      const commitProject = (next: VideoProject, offerUndo = false) => {
        if (!canEdit()) return false;
        const current = currentProjectRef.current;
        if (current.onChange(next, offerUndo) === false) return false;
        currentProjectRef.current = { ...current, project: next };
        baseCanvasRef.current = reconcileCanvasWithProject(next);
        return true;
      };
      const assertCurrent = () => {
        if (!isCurrent()) throw new Error(t('工程已切换，请重新发起操作'));
      };
      return {
        project,
        canvas: liveCanvas,
        assetUrl,
        shotThumbs,
        playingShotId,
        locked,
        activeAgents,
        fps: project.target.fps.num / Math.max(1, project.target.fps.den),
        selectedIds: [...selectedSet],
        updateNode,
        updateNodeData,
        deleteNodes,
        duplicateNode: duplicateNodeById,
        selectNode: (id, additive) => {
          if (!isCurrent()) return;
          if (!id) {
            setSelectedSet(new Set());
            onSelect(null);
            return;
          }
          setSelectedSet(prev => {
            const next = additive ? new Set(prev) : new Set<string>();
            next.add(id);
            return next;
          });
          onSelect(id);
        },
        openShotSource: id => { if (isCurrent()) onOpenShotSource(id); },
        openWordEdit: id => { if (isCurrent()) onOpenWordEdit(id); },
        openPanel: tab => { if (isCurrent()) onOpenPanel(tab); },
        promoteDraftShot: nodeId => {
          if (!canEdit()) return;
          try {
            if (commitProject(promoteDraftShotToSequence(currentProjectRef.current.project, nodeId, getLocale()))) onNotify(t('已加入成片序列'), 'success');
          } catch (err) {
            onNotify(err instanceof Error ? err.message : String(err), 'error');
          }
        },
        demoteShotToDraft: shotId => {
          if (!canEdit()) return;
          try {
            if (commitProject(demoteShotToDraftNode(currentProjectRef.current.project, shotId), true)) onNotify(t('已移至备选草稿区'), 'info');
          } catch (err) {
            onNotify(err instanceof Error ? err.message : String(err), 'error');
          }
        },
        swapDraftIntoShot: (draftNodeId, targetShotId) => {
          if (!canEdit()) return;
          const currentProject = currentProjectRef.current.project;
          const draft = baseCanvasRef.current.nodes.find(n => n.id === draftNodeId);
          const shot = currentProject.shots.find(s => s.id === targetShotId);
          if (!draft || !shot) return;
          const nextProject = structuredClone(currentProject);
          const target = nextProject.shots.find(s => s.id === targetShotId)!;
          const prevTitle = target.title;
          if (typeof draft.data.title === 'string') target.title = draft.data.title;
          if (typeof draft.data.intent === 'string') target.intent = draft.data.intent;
          if (typeof draft.data.text === 'string') target.params.text = draft.data.text;
          if (typeof draft.data.subtitle === 'string') target.params.subtitle = draft.data.subtitle;
          const nextCanvas = reconcileCanvasWithProject(nextProject);
          nextCanvas.nodes = nextCanvas.nodes.map(n =>
            n.id === draftNodeId ? { ...n, data: { ...n.data, title: prevTitle, text: shot.params.text, subtitle: shot.params.subtitle, intent: shot.intent } } : n,
          );
          if (commitProject(applyCanvasToProject(nextProject, nextCanvas, { syncSequence: false, syncBindings: false }), true)) onNotify(t('已与主线镜头交换'), 'success');
        },
        spawnConnectedNode: (type, sourceNodeId, sourcePortId, position, data) => {
          if (!canEdit()) return null;
          const port = currentPorts(sourceNodeId).find(p => p.id === sourcePortId);
          return port ? createNodeAt(type, position.x, position.y, data, { nodeId: sourceNodeId, port }) : null;
        },
        spawnNodes,
        requestExport: () => { if (isCurrent()) onRequestExport(); },
        notify: (message, tone) => { if (isCurrent()) onNotify(message, tone); },
        confirmAction: async options => isCurrent() && await onConfirmAction(options) && isCurrent(),
        apiCall: async (endpoint, payload) => { assertCurrent(); return onApiCall(endpoint, payload); },
        refreshProject: async () => isCurrent() && await onRefreshProject() && isCurrent(),
        mediaCommand: async (endpoint, payload, refresh) => { assertCurrent(); return onMediaCommand(endpoint, payload, refresh); },
        onOpenSession,
      };
    },
    [
      activeAgents,
      assetUrl,
      onConfirmAction,
      createNodeAt,
      currentPorts,
      deleteNodes,
      duplicateNodeById,
      liveCanvas,
      locked,
      nodePortsMap,
      onApiCall,
      onChange,
      onMediaCommand,
      onNotify,
      onOpenPanel,
      onOpenSession,
      onOpenShotSource,
      onOpenWordEdit,
      onRefreshProject,
      onRequestExport,
      onSelect,
      playingShotId,
      project,
      projectToken,
      registry,
      selectedSet,
      shotThumbs,
      spawnNodes,
      updateNode,
      updateNodeData,
    ],
  );

  // Pointer interaction on background (pan / marquee / create tool)
  runtimeCtxRef.current = runtimeCtx;
  const registeredTool = registry.getTool(activeTool);
  useEffect(() => {
    if (['select', 'hand', 'frame', 'note', 'comment'].includes(activeTool)) return;
    if (!registeredTool?.onPointerDown || locked) {
      onToolChange?.('select');
      return;
    }
    if (runtimeCtxRef.current) return registry.activateTool(activeTool, runtimeCtxRef.current);
  }, [activeTool, locked, onToolChange, projectToken, registeredTool, registry]);
  const handleTouchPointerDown = (e: ReactPointerEvent) => {
    if (e.pointerType !== 'touch' || (e.target as Element).closest('button, input, textarea, select, [contenteditable], .vs-ic-popover, .vs-ic-ctx, .vs-graph-minimap, [data-ic-no-drag]')) return;
    const touches = touchesRef.current;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size < 2) return;
    e.stopPropagation();
    if (pinchRef.current) return;
    const rect = shellRef.current?.getBoundingClientRect();
    const [first, second] = [...touches.entries()];
    if (!rect || !first || !second) return;
    cancelGestureRef.current?.();
    stopAnim();
    pinchRef.current = {
      ids: [first[0], second[0]],
      camera: { ...cameraRef.current },
      center: { x: (first[1].x + second[1].x) / 2 - rect.left, y: (first[1].y + second[1].y) / 2 - rect.top },
      distance: Math.max(1, Math.hypot(first[1].x - second[1].x, first[1].y - second[1].y)),
    };
  };
  const beginPan = (e: ReactPointerEvent) => {
    stopAnim();
    bgCanvasRef.current?.focus({ preventScroll: true });
    const origCam = { ...cameraRef.current };
    const startCX = e.clientX;
    const startCY = e.clientY;
    const move = (ev: PointerEvent) => {
      if (spacePressRef.current && Math.hypot(ev.clientX - startCX, ev.clientY - startCY) > 3) {
        spacePressRef.current.panned = true;
      }
      applyCamera({ ...origCam, x: origCam.x + ev.clientX - startCX, y: origCam.y + ev.clientY - startCY }, false);
    };
    const up = () => saveViewport(viewportKey, cameraRef.current);
    beginGesture(e.pointerId, move, up, up);
  };
  const handleBackgroundPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    if ((e.target as Element).closest('button, input, textarea, select, [contenteditable], .vs-ic-node, .vs-ic-frame-head, .vs-ic-popover, .vs-ic-ctx, .vs-ic-multiselect, .vs-ic-dock, .vs-graph-navigation, .vs-graph-minimap, .vs-ic-edge')) return;
    setContextMenu(null);
    setQuickAdd(null);
    bgCanvasRef.current?.focus({ preventScroll: true });

    const shell = shellRef.current;
    if (!shell) return;
    const rect = shell.getBoundingClientRect();
    const startSX = e.clientX - rect.left;
    const startSY = e.clientY - rect.top;
    const startWorld = screenToWorld(startSX, startSY, cameraRef.current);

    if (e.button === 0 && !spaceDown && activeTool === 'note' && !locked) {
      createNodeAt(CANVAS_NODE_TYPES.note, startWorld.x, startWorld.y);
      onToolChange?.('select');
      return;
    }
    if (e.button === 0 && !spaceDown && activeTool === 'comment' && !locked) {
      createNodeAt(CANVAS_NODE_TYPES.comment, startWorld.x, startWorld.y);
      onToolChange?.('select');
      return;
    }
    if (e.button === 0 && !spaceDown && activeTool === 'frame' && !locked) {
      const frame: CanvasFrameRecord = { id: makeId('frame'), title: t('镜头分组'), x: Math.round(startWorld.x), y: Math.round(startWorld.y), width: 420, height: 280, color: 'neutral' };
      const next = structuredClone(liveCanvasRef.current);
      next.frames.push(frame);
      commitCanvas(next, { syncSequence: false, syncBindings: false });
      setEditingFrameId(frame.id);
      onToolChange?.('select');
      return;
    }

    const shouldPan = e.button === 1 || activeTool === 'hand' || spaceDown || e.pointerType === 'touch';
    if (shouldPan) {
      beginPan(e);
      return;
    }
    if (!locked && registeredTool?.onPointerDown) {
      stopAnim();
      registry.runTool(activeTool, runtimeCtx, startWorld);
      return;
    }

    // Marquee selection
    stopAnim();
    if (!e.shiftKey) {
      setSelectedSet(new Set());
      onSelect(null);
    }
    const move = (ev: PointerEvent) => {
      const curSX = ev.clientX - rect.left;
      const curSY = ev.clientY - rect.top;
      const x = Math.min(startSX, curSX);
      const y = Math.min(startSY, curSY);
      const w = Math.abs(curSX - startSX);
      const h = Math.abs(curSY - startSY);
      if (w > 4 || h > 4) setMarquee({ x, y, w, h });
    };
    const up = (ev: PointerEvent) => {
      const curSX = ev.clientX - rect.left;
      const curSY = ev.clientY - rect.top;
      if (Math.abs(curSX - startSX) > 6 || Math.abs(curSY - startSY) > 6) {
        const a = screenToWorld(Math.min(startSX, curSX), Math.min(startSY, curSY), cameraRef.current);
        const b = screenToWorld(Math.max(startSX, curSX), Math.max(startSY, curSY), cameraRef.current);
        const hits = spatialRef.current.queryNodes({ minX: a.x, minY: a.y, maxX: b.x, maxY: b.y });
        const nextSet = new Set([...(e.shiftKey ? selectedSet : []), ...hits.map(n => n.id)]);
        setSelectedSet(nextSet);
        onSelect([...nextSet][0] ?? null);
      }
      setMarquee(null);
    };
    beginGesture(e.pointerId, move, up, () => setMarquee(null));
  };

  // Start node drag (supports multi-selection & alignment snapping)
  const handleNodePointerDown = (e: ReactPointerEvent, node: CanvasNodeRecord) => {
    if (e.button !== 0 && e.button !== 1) return;
    if ((e.target as Element).closest('button, input, textarea, select, [contenteditable], [data-ic-port], [data-ic-no-drag], video, audio')) return;
    e.stopPropagation();
    if (e.button === 1 || activeTool === 'hand' || spaceDown) {
      beginPan(e);
      return;
    }
    bgCanvasRef.current?.focus({ preventScroll: true });
    setContextMenu(null);
    setQuickAdd(null);

    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    const isAlready = selectedSet.has(node.id);
    if (additive && isAlready) {
      const next = new Set(selectedSet);
      next.delete(node.id);
      setSelectedSet(next);
      onSelect([...next][0] ?? null);
      return;
    }
    const activeIds = new Set(isAlready ? selectedSet : additive ? [...selectedSet, node.id] : [node.id]);
    setSelectedSet(activeIds);
    if (!isAlready || !additive) onSelect(node.id);

    if (locked || node.locked) return;
    stopAnim();

    const startCX = e.clientX;
    const startCY = e.clientY;
    const origins = new Map<string, { x: number; y: number }>();
    for (const n of liveCanvasRef.current.nodes) {
      if (activeIds.has(n.id) && !n.locked) origins.set(n.id, { x: n.x, y: n.y });
    }
    const snapAlignment = prepareAlignmentSnap(new Set(origins.keys()), baseCanvasRef.current.nodes);
    let moved = false;
    let latestDraft: Map<string, { x: number; y: number }> | null = null;

    const move = (ev: PointerEvent) => {
      const rawDx = (ev.clientX - startCX) / cameraRef.current.zoom;
      const rawDy = (ev.clientY - startCY) / cameraRef.current.zoom;
      if (!moved && Math.hypot(ev.clientX - startCX, ev.clientY - startCY) < 3) return;
      moved = true;
      const snap = snapAlignment({ dx: rawDx, dy: rawDy }, cameraRef.current.zoom);
      setGuides(snap.guides);
      const map = new Map<string, { x: number; y: number }>();
      for (const [id, origin] of origins) {
        map.set(id, { x: Math.round(origin.x + snap.dx), y: Math.round(origin.y + snap.dy) });
      }
      latestDraft = map;
      setDraftNodes(map);
    };

    const up = () => {
      setGuides([]);
      if (moved && latestDraft) {
        const next = structuredClone(baseCanvasRef.current);
        next.nodes = next.nodes.map(n => {
          const d = latestDraft!.get(n.id);
          return d ? { ...n, x: d.x, y: d.y } : n;
        });
        setDraftNodes(null);
        commitCanvas(next, { syncSequence: false, syncBindings: false });
      } else if (!additive && activeIds.size > 1) {
        setSelectedSet(new Set([node.id]));
        onSelect(node.id);
      }
    };
    beginGesture(e.pointerId, move, up, () => { setGuides([]); setDraftNodes(null); });
  };

  // Node resize handle
  const handleNodeResize = (e: ReactPointerEvent, node: CanvasNodeRecord) => {
    if (e.button !== 0 || locked || node.locked) return;
    e.stopPropagation();
    stopAnim();
    const plugin = registry.getNode(node.type);
    const minW = plugin?.minSize?.width ?? 160;
    const minH = plugin?.minSize?.height ?? 100;
    const startCX = e.clientX;
    const startCY = e.clientY;
    const origW = node.width;
    const origH = node.height;
    let latestW = origW;
    let latestH = origH;

    const move = (ev: PointerEvent) => {
      latestW = Math.round(Math.max(minW, origW + (ev.clientX - startCX) / cameraRef.current.zoom));
      latestH = Math.round(Math.max(minH, origH + (ev.clientY - startCY) / cameraRef.current.zoom));
      setDraftNodes(new Map([[node.id, { x: node.x, y: node.y, width: latestW, height: latestH }]]));
    };
    const up = () => {
      setDraftNodes(null);
      if (latestW === origW && latestH === origH) return;
      const next = structuredClone(baseCanvasRef.current);
      next.nodes = next.nodes.map(n => (n.id === node.id ? { ...n, width: latestW, height: latestH } : n));
      commitCanvas(next, { syncSequence: false, syncBindings: false });
    };
    beginGesture(e.pointerId, move, up, () => setDraftNodes(null));
  };

  // Frame drag (moves frame and all contained nodes together)
  const handleFramePointerDown = (e: ReactPointerEvent, frame: CanvasFrameRecord) => {
    if ((e.button !== 0 && e.button !== 1) || (e.target as Element).closest('button, input')) return;
    e.stopPropagation();
    if (e.button === 1 || activeTool === 'hand' || spaceDown) { beginPan(e); return; }
    if (locked) return;
    stopAnim();
    const startCX = e.clientX;
    const startCY = e.clientY;
    const contained = liveCanvasRef.current.nodes.filter(
      n => !n.locked && (n.frameId === frame.id || (!n.frameId && n.x >= frame.x && n.y >= frame.y && n.x + n.width <= frame.x + frame.width && n.y + n.height <= frame.y + frame.height)),
    );
    const origins = new Map(contained.map(n => [n.id, { x: n.x, y: n.y }]));
    let moved = false;
    let latestFrame = { x: frame.x, y: frame.y };
    let latestNodes: Map<string, { x: number; y: number }> | null = null;

    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - startCX) / cameraRef.current.zoom;
      const dy = (ev.clientY - startCY) / cameraRef.current.zoom;
      if (!moved && Math.hypot(ev.clientX - startCX, ev.clientY - startCY) < 3) return;
      moved = true;
      latestFrame = { x: Math.round(frame.x + dx), y: Math.round(frame.y + dy) };
      setDraftFrames(new Map([[frame.id, latestFrame]]));
      const nmap = new Map<string, { x: number; y: number }>();
      for (const [id, o] of origins) nmap.set(id, { x: Math.round(o.x + dx), y: Math.round(o.y + dy) });
      latestNodes = nmap;
      setDraftNodes(nmap);
    };
    const up = () => {
      setDraftFrames(null);
      setDraftNodes(null);
      if (moved) {
        const next = structuredClone(baseCanvasRef.current);
        next.frames = next.frames.map(f => (f.id === frame.id ? { ...f, ...latestFrame } : f));
        if (latestNodes) {
          next.nodes = next.nodes.map(n => {
            const d = latestNodes!.get(n.id);
            return d ? { ...n, x: d.x, y: d.y } : n;
          });
        }
        commitCanvas(next, { syncSequence: false, syncBindings: false });
      }
    };
    beginGesture(e.pointerId, move, up, () => { setDraftFrames(null); setDraftNodes(null); });
  };

  // Start dragging a wire from a port (with magnetic snap + drop-wire-to-create)
  const startWireDrag = (node: CanvasNodeRecord, port: CanvasPortSpec, startClient: { clientX: number; clientY: number; pointerId?: number; button?: number }) => {
    if (locked) return;
    if (startClient.button !== undefined && startClient.button !== 0) return;
    stopAnim();
    const shell = shellRef.current;
    if (!shell) return;
    const rect = shell.getBoundingClientRect();
    const startW = screenToWorld(startClient.clientX - rect.left, startClient.clientY - rect.top, cameraRef.current);

    const wireAt = (ev: PointerEvent, source: CanvasPortSpec): WireDragState => {
      const w = screenToWorld(ev.clientX - rect.left, ev.clientY - rect.top, cameraRef.current);
      // Find closest compatible port within magnetic capture radius
      const snapRadius = Math.max(22, 26 / cameraRef.current.zoom);
      let best: WireDragState['snapTarget'] | undefined;
      let bestDist = snapRadius;
      for (const candidate of spatialRef.current.queryNodes({ minX: w.x - snapRadius, minY: w.y - snapRadius, maxX: w.x + snapRadius, maxY: w.y + snapRadius })) {
        if (candidate.id === node.id) continue;
        const cPorts = nodePortsRef.current.get(candidate.id) ?? [];
        for (const cp of cPorts) {
          if (cp.direction === source.direction) continue;
          const compatible = source.direction === 'output'
            ? isPortCompatible(source.kind, cp.kind)
            : isPortCompatible(cp.kind, source.kind);
          if (!compatible) continue;
          const anchor = portAnchorWorld(candidate, cPorts, cp.id, cp.direction);
          const d = Math.hypot(anchor.x - w.x, anchor.y - w.y);
          if (d < bestDist) {
            bestDist = d;
            best = { nodeId: candidate.id, port: cp, x: anchor.x, y: anchor.y };
          }
        }
      }
      return { fromNode: node.id, fromPort: source, currentX: best?.x ?? w.x, currentY: best?.y ?? w.y, snapTarget: best };
    };

    const move = (ev: PointerEvent) => {
      const source = nodePortsRef.current.get(node.id)?.find(entry => entry.id === port.id && entry.direction === port.direction);
      setWireDrag(source ? wireAt(ev, source) : null);
    };
    const up = (ev: PointerEvent) => {
      setWireDrag(null);
      const source = currentPorts(node.id).find(entry => entry.id === port.id && entry.direction === port.direction);
      if (!source) return;
      const current = wireAt(ev, source);
      if (current.snapTarget) {
        const target = current.snapTarget;
        const targetPort = currentPorts(target.nodeId).find(entry => entry.id === target.port.id && entry.direction !== source.direction);
        if (!targetPort) return;
        const fromNode = source.direction === 'output' ? node.id : target.nodeId;
        const toNode = source.direction === 'output' ? target.nodeId : node.id;
        const input = source.direction === 'input' ? source : targetPort;
        const output = source.direction === 'output' ? source : targetPort;
        if (!isPortCompatible(output.kind, input.kind)) return;
        const fromPort = output.id, toPort = input.id, kind = output.kind;
        const role = input.role ?? output.role ?? 'data';
        const next = structuredClone(baseCanvasRef.current);
        // Single-input ports replace any existing incoming edge (e.g. shot prev, film output input)
        if (!input.multiple) {
          next.edges = next.edges.filter(e => !(e.toNode === toNode && e.toPort === toPort));
        }
        if (role === 'sequence') {
          next.edges = next.edges.filter(e => !(e.role === 'sequence' && e.fromNode === fromNode && e.fromPort === fromPort));
        }
        if (hasCycle(next.edges, fromNode, toNode)) {
          onNotify(t('连线会形成循环，已阻止'), 'warning');
          return;
        }
        const eid = `e:${fromNode}:${fromPort}->${toNode}:${toPort}`;
        if (!next.edges.some(e => e.id === eid)) {
          next.edges.push({ id: eid, fromNode, fromPort, toNode, toPort, kind, role });
          commitCanvas(next, { syncSequence: role === 'sequence', syncBindings: true });
          const colorHint = kind === 'shot' ? ['rgb(78, 209, 126)', 'rgb(122, 170, 255)'] : kind === 'image' ? ['rgb(96, 165, 250)', 'rgb(122, 170, 255)'] : ['rgb(167, 139, 250)', 'rgb(122, 170, 255)'];
          spawnCanvasBits(target.x, target.y, { count: 14, colors: colorHint, speed: 0.2 });
        }
      } else {
        // Drop-wire-to-create: open filtered quick-add node menu at drop point
        const sx = ev.clientX - rect.left;
        const sy = ev.clientY - rect.top;
        const w = screenToWorld(sx, sy, cameraRef.current);
        if (sx >= 0 && sy >= 0 && sx <= rect.width && sy <= rect.height && Math.hypot(w.x - startW.x, w.y - startW.y) * cameraRef.current.zoom > 24) {
          setQuickQuery('');
          setQuickAdd({ screenX: sx, screenY: sy, worldX: w.x, worldY: w.y, source: { nodeId: node.id, port: source } });
        }
      }
    };
    beginGesture(startClient.pointerId, move, up, () => setWireDrag(null));
    setWireDrag({ fromNode: node.id, fromPort: port, currentX: startW.x, currentY: startW.y });
  };

  // Disconnect an edge
  const removeEdge = (edgeIdToRemove: string) => {
    if (locked) return;
    const edge = liveCanvasRef.current.edges.find(e => e.id === edgeIdToRemove);
    if (!edge) return;
    const next = structuredClone(liveCanvasRef.current);
    next.edges = next.edges.filter(e => e.id !== edgeIdToRemove);
    commitCanvas(next, { syncSequence: edge.role === 'sequence', syncBindings: true });
  };

  // Multi-select alignment
  const handleAlign = (mode: Parameters<typeof alignNodes>[2]) => {
    if (locked || selectedSet.size < 2) return;
    const mapped = alignNodes(liveCanvasRef.current.nodes, selectedSet, mode);
    const next = structuredClone(liveCanvasRef.current);
    next.nodes = next.nodes.map(n => (mapped[n.id] ? { ...n, ...mapped[n.id] } : n));
    commitCanvas(next, { syncSequence: false, syncBindings: false });
  };

  // Drag-and-drop OS files or AssetsPanel items directly onto the canvas
  const handleDragOver = (e: DragEvent) => {
    if (locked) return;
    if (e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes('application/x-dsh-video-asset')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      if (e.dataTransfer.types.includes('Files')) setDraggingFiles(true);
    }
  };

  const handleDrop = (e: DragEvent) => {
    setDraggingFiles(false);
    if (locked) return;
    const shell = shellRef.current;
    if (!shell) return;
    const rect = shell.getBoundingClientRect();
    const w = screenToWorld(e.clientX - rect.left, e.clientY - rect.top, cameraRef.current);

    const assetId = e.dataTransfer.getData('application/x-dsh-video-asset');
    if (assetId) {
      e.preventDefault();
      const next = structuredClone(liveCanvasRef.current);
      next.nodes = next.nodes.map(n => (n.id === assetId ? { ...n, x: Math.round(w.x - n.width / 2), y: Math.round(w.y - 30) } : n));
      commitCanvas(next, { syncSequence: false, syncBindings: false });
      onSelect(assetId);
      return;
    }
    if (e.dataTransfer.files.length && onImportFiles) {
      e.preventDefault();
      onImportFiles(e.dataTransfer.files);
    }
  };

  // Multi-select bounding box (screen coordinates)
  const multiSelectBarPos = useMemo(() => {
    if (selectedSet.size < 2) return null;
    const chosen = liveCanvas.nodes.filter(n => selectedSet.has(n.id));
    if (chosen.length < 2) return null;
    const minX = Math.min(...chosen.map(n => n.x));
    const maxX = Math.max(...chosen.map(n => n.x + n.width));
    const minY = Math.min(...chosen.map(n => n.y));
    const cx = ((minX + maxX) / 2) * camera.zoom + camera.x;
    const top = minY * camera.zoom + camera.y - 46;
    const bounds = overlayBounds(size.width, size.height);
    const halfWidth = Math.min(180, (bounds.maxX - bounds.minX) / 2);
    return {
      left: Math.max(bounds.minX + halfWidth, Math.min(bounds.maxX - halfWidth, cx)),
      top: Math.max(bounds.minY + 34, Math.min(bounds.maxY, top)),
    };
  }, [camera, liveCanvas.nodes, overlayBounds, selectedSet, size.width, size.height]);

  // Quick-add filtered node list
  const quickItems = useMemo(() => {
    if (!quickAdd) return [];
    const source = quickAdd.source;
    const port = source && nodePortsMap.get(source.nodeId)?.find(entry => entry.id === source.port.id && entry.direction === source.port.direction);
    if (source && !port) return [];
    const base = port
      ? registry.compatibleNodesForPort(port.kind, port.direction, liveCanvas, project).map(item => item.plugin)
      : registry.listNodes(undefined, { creatableOnly: true });
    const q = quickQuery.trim().toLowerCase();
    if (!q) return base;
    return base.filter(p =>
      p.title().toLowerCase().includes(q) ||
      p.type.toLowerCase().includes(q) ||
      (p.searchKeywords ?? []).some(k => k.toLowerCase().includes(q)),
    );
  }, [liveCanvas, nodePortsMap, project, quickAdd, quickQuery, registry, registryVersion]);

  // Running AI node IDs for data-flow animation on incoming wires
  const runningNodeIds = useMemo(
    () => new Set(baseCanvas.nodes.filter(n => n.data?.status === 'running').map(n => n.id)),
    [baseCanvas.nodes],
  );

  // Double-click empty canvas opens quick-add menu
  const handleDoubleClick = (e: ReactMouseEvent) => {
    if ((e.target as Element).closest('.vs-ic-node, .vs-ic-frame-head, .vs-ic-popover, .vs-ic-ctx, .vs-graph-minimap, button, input, textarea')) return;
    const shell = shellRef.current;
    if (!shell || locked) return;
    const rect = shell.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const w = screenToWorld(sx, sy, cameraRef.current);
    setQuickQuery('');
    setQuickAdd({ screenX: sx, screenY: sy, worldX: w.x, worldY: w.y });
  };

  // Context menu
  const handleContextMenu = (e: ReactMouseEvent) => {
    e.preventDefault();
    const shell = shellRef.current;
    if (!shell) return;
    const rect = shell.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const w = screenToWorld(sx, sy, cameraRef.current);
    const nodeEl = (e.target as Element).closest<HTMLElement>('[data-ic-node-id]');
    const frameEl = (e.target as Element).closest<HTMLElement>('[data-ic-frame-id]');
    setQuickAdd(null);
    if (nodeEl?.dataset.icNodeId) {
      setContextMenu({ screenX: sx, screenY: sy, worldX: w.x, worldY: w.y, kind: 'node', targetId: nodeEl.dataset.icNodeId });
    } else if (frameEl?.dataset.icFrameId) {
      setContextMenu({ screenX: sx, screenY: sy, worldX: w.x, worldY: w.y, kind: 'frame', targetId: frameEl.dataset.icFrameId });
    } else {
      setContextMenu({ screenX: sx, screenY: sy, worldX: w.x, worldY: w.y, kind: 'canvas' });
    }
  };

  const cursorMode = spaceDown || activeTool === 'hand' ? 'grab' : activeTool === 'frame' || activeTool === 'note' || activeTool === 'comment' ? 'crosshair' : !locked && registeredTool?.onPointerDown ? registeredTool.cursor ?? 'crosshair' : 'default';

  return (
    <div
      ref={shellRef}
      className={`vs-graph-shell vs-ic-shell ${draggingFiles ? 'is-dropping' : ''}`}
      data-tool={activeTool}
      data-lod={lod}
      style={{ cursor: cursorMode }}
      onPointerDownCapture={handleTouchPointerDown}
      onPointerDown={handleBackgroundPointerDown}
      onPointerMove={e => {
        if (reducedMotion() || cameraRef.current.zoom < 0.35 || baseCanvasRef.current.nodes.length > 300) return;
        const rect = shellRef.current?.getBoundingClientRect();
        if (!rect) return;
        const w = screenToWorld(e.clientX - rect.left, e.clientY - rect.top, cameraRef.current);
        pointerWorldRef.current.x = w.x;
        pointerWorldRef.current.y = w.y;
        pointerWorldRef.current.active = true;
        scheduleFxLoop();
      }}
      onPointerLeave={() => {
        pointerWorldRef.current.active = false;
        if (pointerWorldRef.current.fade > 0.01) scheduleFxLoop();
      }}
      onDoubleClick={handleDoubleClick}
      onContextMenu={handleContextMenu}
      onDragOver={handleDragOver}
      onDragLeave={() => setDraggingFiles(false)}
      onDrop={handleDrop}
    >
      {/* Direct focusable Canvas2D dot matrix layer (keeps `.vs-graph-shell > canvas` selector contract) */}
      <canvas ref={bgCanvasRef} tabIndex={0} aria-label={t('资产与镜头连线画布')} />

      {/* World-space GPU-transformed layer: Frames -> Wires -> Nodes */}
      <div
        className="vs-ic-world"
        style={{
          transform: `translate3d(${camera.x}px, ${camera.y}px, 0) scale(${camera.zoom})`,
          transformOrigin: '0 0',
        }}
      >
        {/* Frames (background spatial groups) */}
        {visibleFrames.map(frame => (
          <div
            key={frame.id}
            data-ic-frame-id={frame.id}
            className={`vs-ic-frame is-color-${frame.color ?? 'neutral'} ${frame.collapsed ? 'is-collapsed' : ''}`}
            style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.collapsed ? 34 : frame.height }}
          >
            <div className="vs-ic-frame-head" onPointerDown={e => handleFramePointerDown(e, frame)}>
              {editingFrameId === frame.id ? (
                <input
                  autoFocus
                  defaultValue={frame.title}
                  onBlur={e => {
                    const value = e.target.value.trim() || frame.title;
                    const next = structuredClone(liveCanvasRef.current);
                    next.frames = next.frames.map(f => (f.id === frame.id ? { ...f, title: value } : f));
                    commitCanvas(next, { syncSequence: false, syncBindings: false });
                    setEditingFrameId(null);
                  }}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur();
                  }}
                />
              ) : (
                <span onDoubleClick={() => setEditingFrameId(frame.id)}>{frame.title}</span>
              )}
              <button
                type="button"
                aria-label={frame.collapsed ? t('展开分组') : t('折叠分组')}
                onClick={() => {
                  const next = structuredClone(liveCanvasRef.current);
                  next.frames = next.frames.map(f => (f.id === frame.id ? { ...f, collapsed: !f.collapsed } : f));
                  commitCanvas(next, { syncSequence: false, syncBindings: false });
                }}
              >
                <Icon name={frame.collapsed ? 'chevronRight' : 'chevronDown'} size={12} />
              </button>
            </div>
          </div>
        ))}

        {/* SVG wires & alignment guides */}
        <svg className="vs-ic-wires" aria-hidden="true">
          {visibleEdges.map(({ edge, d, midX, midY, angle }) => {
            const stroke = portColor(edge.kind);
            const isSeq = edge.role === 'sequence' || edge.kind === 'shot';
            const isRef = edge.role === 'reference';
            const isFlowing = runningNodeIds.has(edge.toNode);
            const hovered = hoveredEdgeId === edge.id;
            return (
              <g
                key={edge.id}
                className={`vs-ic-edge ${isSeq ? 'is-seq' : ''} ${isRef ? 'is-ref' : ''} ${isFlowing ? 'is-flow' : ''} ${hovered ? 'is-hover' : ''}`}
                onMouseEnter={() => setHoveredEdgeId(edge.id)}
                onMouseLeave={() => setHoveredEdgeId(null)}
              >
                {/* Wide invisible hit target */}
                <path d={d} stroke="transparent" strokeWidth={14} fill="none" style={{ pointerEvents: 'stroke', cursor: 'pointer' }} onClick={() => removeEdge(edge.id)} />
                {isSeq && <path d={d} stroke={stroke} strokeWidth={hovered ? 6 : 4.5} strokeOpacity={0.16} fill="none" strokeLinecap="round" />}
                <path
                  d={d}
                  stroke={stroke}
                  strokeWidth={hovered ? 2.6 : isSeq ? 2.2 : 1.7}
                  strokeDasharray={isRef ? '5 5' : undefined}
                  fill="none"
                  strokeLinecap="round"
                />
                {isFlowing && animateWires && (
                  <path
                    d={d}
                    stroke={stroke}
                    strokeWidth={3}
                    strokeDasharray="6 22"
                    fill="none"
                    strokeLinecap="round"
                    className="vs-ic-flow-pulse"
                  />
                )}
                {isSeq && !isFlowing && animateWires && (
                  <path
                    d={d}
                    stroke={stroke}
                    strokeWidth={2.4}
                    strokeDasharray="3 39"
                    strokeOpacity={0.75}
                    fill="none"
                    strokeLinecap="butt"
                    className="vs-ic-seq-bit-stream"
                  />
                )}
                {isSeq && lod !== 'micro' && !denseOverview && (
                  <g transform={`translate(${midX}, ${midY}) rotate(${angle})`}>
                    <path d="M 4 0 L -3 -3.5 L -1.5 0 L -3 3.5 Z" fill={stroke} />
                  </g>
                )}
                {hovered && !locked && (
                  <g transform={`translate(${midX}, ${midY})`} style={{ pointerEvents: 'all', cursor: 'pointer' }} onClick={() => removeEdge(edge.id)}>
                    <circle r={9} fill="var(--vs-surface)" stroke={stroke} strokeWidth={1} />
                    <path d="M -3 -3 L 3 3 M 3 -3 L -3 3" stroke="var(--vs-danger)" strokeWidth={1.4} strokeLinecap="round" />
                  </g>
                )}
              </g>
            );
          })}

          {/* Active preview wire while dragging */}
          {wireDrag && (() => {
            const fromNode = nodeById.get(wireDrag.fromNode);
            if (!fromNode) return null;
            const anchor = portAnchorWorld(fromNode, nodePortsMap.get(fromNode.id) ?? [], wireDrag.fromPort.id, wireDrag.fromPort.direction);
            const [ax, ay, bx, by] = wireDrag.fromPort.direction === 'output'
              ? [anchor.x, anchor.y, wireDrag.currentX, wireDrag.currentY]
              : [wireDrag.currentX, wireDrag.currentY, anchor.x, anchor.y];
            const { d } = bezierPath(ax, ay, bx, by);
            return <path d={d} stroke={portColor(wireDrag.fromPort.kind)} strokeWidth={2.2} strokeDasharray="5 4" fill="none" strokeLinecap="round" />;
          })()}

          {/* Smart alignment guide hairlines */}
          {guides.map((g, i) =>
            g.axis === 'x' ? (
              <line key={i} x1={g.pos} y1={g.start} x2={g.pos} y2={g.end} stroke="var(--vs-accent)" strokeWidth={1 / camera.zoom} strokeDasharray={`${4 / camera.zoom} ${3 / camera.zoom}`} />
            ) : (
              <line key={i} x1={g.start} y1={g.pos} x2={g.end} y2={g.pos} stroke="var(--vs-accent)" strokeWidth={1 / camera.zoom} strokeDasharray={`${4 / camera.zoom} ${3 / camera.zoom}`} />
            ),
          )}
        </svg>

        {/* Virtualized plugin nodes */}
        {visibleNodes.map(node => {
          const plugin = registry.getNode(node.type);
          const ports = nodePortsMap.get(node.id) ?? [];
          const selected = selectedSet.has(node.id);
          const playing = node.id === playingShotId;
          const shot = node.type === CANVAS_NODE_TYPES.shot ? shotsById.get(node.refId ?? node.id) : undefined;
          const asset = node.type.startsWith('asset/') ? assetsById.get(node.refId ?? node.id) : undefined;
          const incomingEdges = edgesByNode.incoming.get(node.id) ?? [];
          const outgoingEdges = edgesByNode.outgoing.get(node.id) ?? [];
          const activeAgent = agentsByNode.get(node.id);
          const isFilm = node.id === CANVAS_SEQUENCE_NODE_ID;
          const isRunning = node.data?.status === 'running';
          const nodeTitle = typeof node.data.title === 'string' ? node.data.title : undefined;

          const simple = denseOverview && !selected && !playing && !wireDrag;
          const inputs = simple ? [] : ports.filter(p => p.direction === 'input');
          const outputs = simple ? [] : ports.filter(p => p.direction === 'output');

          return (
            <div
              key={node.id}
              data-ic-node-id={node.id}
              data-ic-type={node.type}
              className={`vs-ic-node ${selected ? 'is-selected' : ''} ${playing ? 'is-playing' : ''} ${isFilm ? 'is-film' : ''} ${isRunning ? 'is-running' : ''} ${activeAgent ? 'has-agent' : ''}`}
              style={{ left: node.x, top: node.y, width: node.width, height: node.collapsed ? 44 : node.height }}
              onPointerDown={e => handleNodePointerDown(e, node)}
            >
              {/* Live DSH agent presence pill */}
              {activeAgent && (
                <button
                  type="button"
                  className="vs-ic-agent-badge"
                  data-ic-no-drag=""
                  onClick={() => onOpenSession?.(activeAgent.sessionId)}
                  title={activeAgent.status}
                >
                  <i />
                  <span>{activeAgent.label}</span>
                </button>
              )}

              {/* Plugin card body */}
              <div className="vs-ic-node-body">
                {simple ? (
                  <div className="vs-ic-fallback"><strong>{shot?.title ?? asset?.name ?? nodeTitle ?? plugin?.title() ?? node.type}</strong></div>
                ) : plugin ? (
                  <CanvasPluginCard plugin={plugin} card={{
                    node,
                    ctx: runtimeCtx,
                    selected,
                    playing,
                    lod,
                    shot,
                    asset,
                    incomingEdges,
                    outgoingEdges,
                    activeAgent,
                    onStartWire: (port, ev) => startWireDrag(node, port, ev),
                  }} />
                ) : (
                  <div className="vs-ic-fallback">
                    <strong>{node.type}</strong>
                    <small>{t('未注册的节点插件')}</small>
                  </div>
                )}
              </div>

              {/* Input ports */}
              {inputs.map((port, idx) => {
                const top = inputs.length === 1 ? Math.min(56, node.height * 0.4) : 46 + ((Math.max(66, node.height - 22) - 46) * idx) / (inputs.length - 1);
                const connected = incomingEdges.some(e => e.toPort === port.id);
                const isTarget = wireDrag?.snapTarget?.nodeId === node.id && wireDrag.snapTarget.port.id === port.id;
                const compatible = wireDrag && wireDrag.fromNode !== node.id && wireDrag.fromPort.direction === 'output' && isPortCompatible(wireDrag.fromPort.kind, port.kind);
                return (
                  <button
                    key={port.id}
                    type="button"
                    data-ic-port={port.id}
                    aria-label={port.label}
                    className={`vs-ic-port is-input ${connected ? 'is-connected' : ''} ${isTarget ? 'is-snap' : ''} ${wireDrag && !compatible ? 'is-dim' : ''}`}
                    style={{ top, '--vs-port-color': portColor(port.kind) } as CSSProperties}
                    onPointerDown={e => {
                      e.stopPropagation();
                      startWireDrag(node, port, e);
                    }}
                  >
                    <span className="vs-ic-port-label">{port.label}</span>
                  </button>
                );
              })}

              {/* Output ports */}
              {outputs.map((port, idx) => {
                const top = outputs.length === 1 ? Math.min(56, node.height * 0.4) : 46 + ((Math.max(66, node.height - 22) - 46) * idx) / (outputs.length - 1);
                const connected = outgoingEdges.some(e => e.fromPort === port.id);
                const isTarget = wireDrag?.snapTarget?.nodeId === node.id && wireDrag.snapTarget.port.id === port.id;
                const compatible = wireDrag && wireDrag.fromNode !== node.id && wireDrag.fromPort.direction === 'input' && isPortCompatible(port.kind, wireDrag.fromPort.kind);
                return (
                  <button
                    key={port.id}
                    type="button"
                    data-ic-port={port.id}
                    aria-label={port.label}
                    className={`vs-ic-port is-output ${connected ? 'is-connected' : ''} ${isTarget ? 'is-snap' : ''} ${wireDrag && !compatible ? 'is-dim' : ''}`}
                    style={{ top, '--vs-port-color': portColor(port.kind) } as CSSProperties}
                    onPointerDown={e => {
                      e.stopPropagation();
                      startWireDrag(node, port, e);
                    }}
                  >
                    <span className="vs-ic-port-label">{port.label}</span>
                  </button>
                );
              })}

              {/* Resize grip */}
              {plugin?.resizable && !locked && !node.locked && lod === 'full' && (
                <div className="vs-ic-resize" data-ic-no-drag="" onPointerDown={e => handleNodeResize(e, node)} aria-hidden="true" />
              )}
            </div>
          );
        })}
      </div>

      {/* Screen-space marquee rectangle */}
      {marquee && (
        <div
          className="vs-ic-marquee"
          style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }}
          aria-hidden="true"
        />
      )}

      {/* Multi-select floating alignment toolbar */}
      {multiSelectBarPos && !locked && (
        <div className="vs-ic-multiselect" style={{ left: multiSelectBarPos.left, top: multiSelectBarPos.top }} role="toolbar" aria-label={t('多选对齐')}>
          <span className="vs-ic-ms-count">{selectedSet.size}</span>
          <button type="button" title={t('左对齐')} onClick={() => handleAlign('left')}>⇤</button>
          <button type="button" title={t('水平居中')} onClick={() => handleAlign('center')}>⇹</button>
          <button type="button" title={t('右对齐')} onClick={() => handleAlign('right')}>⇥</button>
          <i />
          <button type="button" title={t('顶对齐')} onClick={() => handleAlign('top')}>⤒</button>
          <button type="button" title={t('垂直居中')} onClick={() => handleAlign('middle')}>↕</button>
          <button type="button" title={t('底对齐')} onClick={() => handleAlign('bottom')}>⤓</button>
          <i />
          <button type="button" title={t('打包分组')} onClick={() => groupSelection()}><Icon name="group" size={14} /></button>
          <button type="button" title={t('封装子图')} onClick={packSubgraph}><Icon name="grid" size={14} /></button>
          <button type="button" className="is-danger" title={t('删除选中')} onClick={() => deleteNodes([...selectedSet])}><Icon name="delete" size={14} /></button>
        </div>
      )}

      {/* Quick-add / drop-wire-to-create popover */}
      {quickAdd && (() => {
        const b = overlayBounds(size.width, size.height);
        return (
        <div
          className="vs-ic-popover"
          data-menu-material=""
          style={{
            left: Math.max(b.minX, Math.min(Math.max(b.minX, b.maxX - 244), quickAdd.screenX)),
            top: Math.max(b.minY, Math.min(Math.max(b.minY, b.maxY - 312), quickAdd.screenY)),
            maxWidth: Math.max(0, b.maxX - b.minX),
            maxHeight: Math.max(0, Math.min(312, b.maxY - b.minY)),
          }}
          role="dialog"
          aria-label={t('添加节点')}
        >
          <input
            autoFocus
            type="search"
            value={quickQuery}
            onChange={e => setQuickQuery(e.target.value)}
            placeholder={quickAdd.source ? t('选择兼容节点并自动连线…') : t('搜索并添加画布节点…')}
            onKeyDown={e => {
              if (e.key === 'Escape') setQuickAdd(null);
              if (e.key === 'Enter' && quickItems[0]) {
                createNodeAt(quickItems[0].type, quickAdd.worldX, quickAdd.worldY, undefined, quickAdd.source);
                setQuickAdd(null);
              }
            }}
          />
          <div className="vs-ic-popover-list" data-ic-scroll="">
            {quickItems.map(plugin => (
              <button
                key={plugin.type}
                type="button"
                onClick={() => {
                  createNodeAt(plugin.type, quickAdd.worldX, quickAdd.worldY, undefined, quickAdd.source);
                  setQuickAdd(null);
                }}
              >
                <Icon name={plugin.icon} size={15} />
                <span>
                  <strong>{plugin.title()}</strong>
                  {plugin.description && <small>{plugin.description()}</small>}
                </span>
              </button>
            ))}
            {!quickItems.length && <p className="vs-ic-empty">{t('没有匹配的节点')}</p>}
          </div>
        </div>
        );
      })()}

      {/* Right-click context menu */}
      {contextMenu && (() => {
        const b = overlayBounds(size.width, size.height);
        return (
        <div
          className="vs-ic-ctx vs-menu"
          data-menu-material=""
          style={{
            left: Math.max(b.minX, Math.min(Math.max(b.minX, b.maxX - 210), contextMenu.screenX)),
            top: Math.max(b.minY, Math.min(Math.max(b.minY, b.maxY - 250), contextMenu.screenY)),
            maxWidth: Math.max(0, b.maxX - b.minX),
            maxHeight: Math.max(0, Math.min(250, b.maxY - b.minY)),
          }}
          data-ic-scroll=""
          role="menu"
        >
          {contextMenu.kind === 'node' && contextMenu.targetId && (
            <>
              <button type="button" onClick={() => { onSelect(contextMenu.targetId!); setContextMenu(null); }}>
                <Icon name="info" /><span>{t('编辑属性')}</span>
              </button>
              <button type="button" disabled={locked} onClick={() => { duplicateNodeById(contextMenu.targetId!); setContextMenu(null); }}>
                <Icon name="copy" /><span>{t('复制节点')}</span>
              </button>
              {project.shots.some(s => s.id === contextMenu.targetId) && (
                <button type="button" disabled={locked} onClick={() => { runtimeCtx.demoteShotToDraft(contextMenu.targetId!); setContextMenu(null); }}>
                  <Icon name="unlink" /><span>{t('移至备选草稿区')}</span>
                </button>
              )}
              <div className="vs-menu-group">
                <button type="button" className="is-danger" disabled={locked} onClick={() => { deleteNodes([contextMenu.targetId!]); setContextMenu(null); }}>
                  <Icon name="delete" /><span>{t('删除节点')}</span>
                </button>
              </div>
            </>
          )}
          {contextMenu.kind === 'frame' && contextMenu.targetId && (
            <>
              <button type="button" onClick={() => { setEditingFrameId(contextMenu.targetId!); setContextMenu(null); }}>
                <Icon name="text" /><span>{t('重命名分组')}</span>
              </button>
              <div className="vs-ic-swatch-row">
                {FRAME_COLORS.map(color => (
                  <button
                    key={color}
                    type="button"
                    className={`vs-ic-color-dot is-color-${color}`}
                    aria-label={color}
                    onClick={() => {
                      const next = structuredClone(liveCanvasRef.current);
                      next.frames = next.frames.map(f => (f.id === contextMenu.targetId ? { ...f, color } : f));
                      commitCanvas(next, { syncSequence: false, syncBindings: false });
                      setContextMenu(null);
                    }}
                  />
                ))}
              </div>
              <div className="vs-menu-group">
                <button
                  type="button"
                  className="is-danger"
                  disabled={locked}
                  onClick={() => {
                    const next = structuredClone(liveCanvasRef.current);
                    next.frames = next.frames.filter(f => f.id !== contextMenu.targetId);
                    next.nodes = next.nodes.map(n => (n.frameId === contextMenu.targetId ? { ...n, frameId: undefined } : n));
                    commitCanvas(next, { syncSequence: false, syncBindings: false });
                    setContextMenu(null);
                  }}
                >
                  <Icon name="delete" /><span>{t('解散分组')}</span>
                </button>
              </div>
            </>
          )}
          {contextMenu.kind === 'canvas' && (
            <>
              <button type="button" disabled={locked} onClick={() => { setQuickAdd({ screenX: contextMenu.screenX, screenY: contextMenu.screenY, worldX: contextMenu.worldX, worldY: contextMenu.worldY }); setQuickQuery(''); setContextMenu(null); }}>
                <Icon name="plus" /><span>{t('在此添加节点')}</span>
              </button>
              <button type="button" disabled={locked} onClick={() => { createNodeAt(CANVAS_NODE_TYPES.note, contextMenu.worldX, contextMenu.worldY); setContextMenu(null); }}>
                <Icon name="doc" /><span>{t('添加便签')}</span>
              </button>
              <button type="button" disabled={locked} onClick={() => { groupSelection(); setContextMenu(null); }}>
                <Icon name="group" /><span>{t('选中节点分组')}</span>
              </button>
              <div className="vs-menu-group">
                <button type="button" disabled={locked} onClick={() => { arrange(); setContextMenu(null); }}>
                  <Icon name="grid" /><span>{t('整理画布')}</span>
                </button>
              </div>
            </>
          )}
        </div>
        );
      })()}

      {/* OS file drop veil */}
      {draggingFiles && (
        <div className="vs-ic-drop-veil" aria-hidden="true">
          <Icon name="upload" size={24} />
          <span>{t('松开即可导入到画布')}</span>
        </div>
      )}

      {/* HUD overlay injected by Stage (tool dock, zoom controls, chain warning) */}
      {overlay}

      {/* Legend */}
      <div className="vs-graph-legend">
        <span><i className="asset" />{t('实际使用')}</span>
        <span><i className="reference" />{t('仅供参考')}</span>
        <span><i className="shot" />{t('播放顺序')}</span>
      </div>

      {/* Right HUD: Zoom bar + interactive Minimap */}
      <div className="vs-graph-hud-right">
        <div className="vs-graph-navigation" role="toolbar" aria-label={t('画布缩放')}>
          <button type="button" aria-label={t('缩小画布')} onClick={() => { stopAnim(); applyCamera(zoomAtPoint(cameraRef.current, cameraRef.current.zoom / 1.2, size.width / 2, size.height / 2)); }}><Icon name="minus" /></button>
          <button type="button" className="vs-zoom-value" aria-label={t('画布 100%')} onClick={() => { stopAnim(); applyCamera(zoomAtPoint(cameraRef.current, 1, size.width / 2, size.height / 2)); }}>{Math.round(camera.zoom * 100)}%</button>
          <button type="button" aria-label={t('放大画布')} onClick={() => { stopAnim(); applyCamera(zoomAtPoint(cameraRef.current, cameraRef.current.zoom * 1.2, size.width / 2, size.height / 2)); }}><Icon name="plus" /></button>
          <span className="vs-separator" />
          <button type="button" aria-label={t('聚焦选中')} title={t('聚焦选中')} disabled={!selectedSet.size} onClick={() => {
            const first = liveCanvas.nodes.find(n => selectedSet.has(n.id));
            if (first) animateTo(focusInSafeZone(first, size.width, size.height));
          }}><Icon name="focus" /></button>
          <button type="button" aria-label={t('全图概览')} title={t('全图概览')} onClick={() => animateTo(fitInSafeZone(liveCanvas.nodes, liveCanvas.frames, size.width, size.height))}><Icon name="fit" /></button>
          <button type="button" aria-label={t('整理画布')} title={t('整理画布')} disabled={locked} onClick={arrange}><Icon name="grid" /></button>
        </div>
        <div className="vs-graph-minimap" title={t('拖动或点击定位画布')}>
          <Minimap
            canvasDoc={baseCanvas.nodes.length > 300 ? baseCanvas : liveCanvas}
            camera={camera}
            viewWidth={size.width}
            viewHeight={size.height}
            selectedIds={selectedSet}
            playingShotId={playingShotId}
            scheme={scheme}
            onPanTo={(wx, wy) => {
              stopAnim();
              applyCamera({
                zoom: cameraRef.current.zoom,
                x: size.width / 2 - wx * cameraRef.current.zoom,
                y: size.height / 2 - wy * cameraRef.current.zoom,
              });
            }}
          />
        </div>
      </div>
    </div>
  );
});
