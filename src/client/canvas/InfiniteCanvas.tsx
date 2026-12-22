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
import { deleteShot, duplicateShot, unbindAsset } from '../../core/index.ts';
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
import { defaultCanvasRegistry, type CanvasPluginRegistry } from './registry.ts';
import { alignNodes, autoArrangeCanvas, computeAlignmentSnap, type AlignmentGuide } from './snap.ts';
import { createBitBurst, defaultBitPalette, drawBitParticles, stepBitParticles, type BitParticle } from './bit-particles.ts';

export type CanvasToolId = 'select' | 'hand' | 'frame' | 'note' | 'comment';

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
}

export interface InfiniteCanvasProps {
  project: VideoProject;
  scheme: 'light' | 'dark';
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

function portAnchorWorld(node: CanvasNodeRecord, ports: readonly CanvasPortSpec[], portId: string, direction: 'input' | 'output'): { x: number; y: number } {
  const sameDir = ports.filter(p => p.direction === direction);
  const idx = sameDir.findIndex(p => p.id === portId);
  const pos = idx >= 0 ? idx : 0;
  const total = Math.max(1, sameDir.length);
  const top = 46;
  const bottom = Math.max(top + 20, node.height - 22);
  const y = total === 1 ? Math.min(node.y + 56, node.y + node.height * 0.4) : node.y + top + ((bottom - top) * pos) / (total - 1);
  return { x: direction === 'output' ? node.x + node.width : node.x, y };
}

function bezierPath(ax: number, ay: number, bx: number, by: number): { d: string; midX: number; midY: number; angle: number } {
  const dx = bx - ax;
  const tension = Math.max(46, Math.min(170, Math.abs(dx) * 0.46 + (dx < 0 ? Math.min(110, Math.abs(by - ay) * 0.4) : 0)));
  const c1x = ax + tension;
  const c1y = ay;
  const c2x = bx - tension;
  const c2y = by;
  const midX = 0.125 * ax + 0.375 * c1x + 0.375 * c2x + 0.125 * bx;
  const midY = 0.125 * ay + 0.375 * c1y + 0.375 * c2y + 0.125 * by;
  const tx = 0.75 * (c2x - c1x) + 0.25 * (bx - ax);
  const ty = 0.75 * (c2y - c1y) + 0.25 * (by - ay);
  const angle = (Math.atan2(ty, tx) * 180) / Math.PI;
  return { d: `M ${ax} ${ay} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${bx} ${by}`, midX, midY, angle };
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export const InfiniteCanvas = forwardRef<InfiniteCanvasHandle, InfiniteCanvasProps>(function InfiniteCanvas(props, ref) {
  useLocale();
  const {
    project,
    scheme,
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
  useSyncExternalStore(registry.subscribe, registry.getVersion, registry.getVersion);

  const shellRef = useRef<HTMLDivElement>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 800, height: 500 });
  const [camera, setCamera] = useState<CanvasViewport>(() => loadSavedViewport(project.id) ?? { x: 40, y: 40, zoom: 0.9 });
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const animRef = useRef(0);
  const initFittedRef = useRef<string | null>(null);
  const pointerWorldRef = useRef<{ x: number; y: number; active: boolean; fade: number }>({ x: 0, y: 0, active: false, fade: 0 });
  const bitParticlesRef = useRef<BitParticle[]>([]);
  const fxRafRef = useRef(0);
  const fxLastTimeRef = useRef(0);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const schemeRef = useRef(scheme);
  schemeRef.current = scheme;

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
    const sync = () => {
      if (!playhead.playing()) {
        setPlayingShotId(null);
        return;
      }
      const frame = playhead.frame();
      let cursor = 0;
      let hit: string | null = null;
      for (const id of project.shotOrder) {
        const s = project.shots.find(item => item.id === id);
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
      setCamera(next);
      onViewport?.(next.zoom);
      if (persist) saveViewport(project.id, next);
    },
    [onViewport, project.id],
  );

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

  useEffect(() => () => stopAnim(), [stopAnim]);

  // Fit on initial project load when no saved viewport exists
  useEffect(() => {
    if (initFittedRef.current === project.id) return;
    if (size.width <= 120 || size.height <= 120) return;
    initFittedRef.current = project.id;
    const saved = loadSavedViewport(project.id);
    if (saved) applyCamera(saved, false);
    else animateTo(computeFitCamera(baseCanvas.nodes, baseCanvas.frames, size.width, size.height), false);
  }, [project.id, size.width, size.height, baseCanvas.nodes, baseCanvas.frames, applyCamera, animateTo]);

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

    const bg = isLight ? 'rgb(243, 245, 250)' : 'rgb(16, 17, 21)';
    const dotMinor = isLight ? 'rgba(15, 23, 42, 0.085)' : 'rgba(255, 255, 255, 0.07)';
    const dotMajor = isLight ? 'rgba(15, 23, 42, 0.16)' : 'rgba(255, 255, 255, 0.14)';

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, curSize.width, curSize.height);

    // Subtle luminous atmospheric washes so frosted cards & HUD visibly refract depth
    const g1 = ctx.createRadialGradient(curSize.width * 0.18, curSize.height * 0.14, 10, curSize.width * 0.18, curSize.height * 0.14, Math.max(curSize.width, curSize.height) * 0.6);
    g1.addColorStop(0, isLight ? 'rgba(65, 118, 230, 0.14)' : 'rgba(96, 165, 250, 0.16)');
    g1.addColorStop(1, 'transparent');
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, curSize.width, curSize.height);

    const g2 = ctx.createRadialGradient(curSize.width * 0.84, curSize.height * 0.82, 10, curSize.width * 0.84, curSize.height * 0.82, Math.max(curSize.width, curSize.height) * 0.56);
    g2.addColorStop(0, isLight ? 'rgba(124, 58, 237, 0.11)' : 'rgba(167, 139, 250, 0.13)');
    g2.addColorStop(1, 'transparent');
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, curSize.width, curSize.height);

    if (isLight) {
      const g3 = ctx.createRadialGradient(curSize.width * 0.52, curSize.height * 0.92, 10, curSize.width * 0.52, curSize.height * 0.92, Math.max(curSize.width, curSize.height) * 0.44);
      g3.addColorStop(0, 'rgba(34, 197, 94, 0.07)');
      g3.addColorStop(1, 'transparent');
      ctx.fillStyle = g3;
      ctx.fillRect(0, 0, curSize.width, curSize.height);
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
      const pointer = pointerWorldRef.current;
      const bitRadius = 188;
      const bitRadiusSq = bitRadius * bitRadius;
      const showBits = pointer.fade > 0.02 && !reducedMotion();

      if (scale >= 0.42) {
        const r = Math.max(0.85, 1.0 / scale);
        ctx.fillStyle = dotMinor;
        const x0 = Math.floor(minX / gap) * gap;
        const y0 = Math.floor(minY / gap) * gap;
        for (let x = x0; x <= maxX; x += gap) {
          for (let y = y0; y <= maxY; y += gap) {
            if (x % majorGap === 0 && y % majorGap === 0) continue;
            ctx.beginPath();
            ctx.arc(x, y, r, 0, Math.PI * 2);
            ctx.fill();
          }
        }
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
        count: opts?.count ?? 14,
        speed: opts?.speed ?? 0.19,
        sizeMin: 3,
        sizeMax: 5,
        lifeMs: 520,
        colors: opts?.colors ?? defaultBitPalette(schemeRef.current),
      });
      bitParticlesRef.current = [...bitParticlesRef.current.slice(-160), ...burst];
      scheduleFxLoop();
    },
    [scheduleFxLoop],
  );

  useEffect(() => {
    drawBgCanvas();
  }, [camera, size.width, size.height, scheme, drawBgCanvas]);

  useEffect(() => () => {
    if (fxRafRef.current) cancelAnimationFrame(fxRafRef.current);
    fxRafRef.current = 0;
  }, []);

  // Project commit helpers
  const commitCanvas = useCallback(
    (nextCanvas: CanvasDocumentV1, options?: { syncSequence?: boolean; syncBindings?: boolean; offerUndo?: boolean }) => {
      if (locked) return false;
      return onChange(applyCanvasToProject(project, nextCanvas, options), options?.offerUndo);
    },
    [locked, onChange, project],
  );

  const updateNode = useCallback(
    (nodeId: string, patch: Partial<CanvasNodeRecord>) => {
      const next = structuredClone(liveCanvasRef.current);
      next.nodes = next.nodes.map(n => (n.id === nodeId ? { ...n, ...patch } : n));
      commitCanvas(next, { syncSequence: false, syncBindings: false });
    },
    [commitCanvas],
  );

  const updateNodeData = useCallback(
    (nodeId: string, patch: Record<string, unknown>) => {
      const next = structuredClone(liveCanvasRef.current);
      next.nodes = next.nodes.map(n => (n.id === nodeId ? { ...n, data: { ...n.data, ...patch } } : n));
      commitCanvas(next, { syncSequence: false, syncBindings: false });
    },
    [commitCanvas],
  );

  const deleteNodes = useCallback(
    (ids: string[]) => {
      if (locked || !ids.length) return;
      let nextProject = project;
      const removal = { shots: [] as string[], assets: [] as { name: string; links: number }[] };
      let nextCanvas = structuredClone(liveCanvasRef.current);
      let canvasOnlyChanged = false;

      for (const id of ids) {
        const shot = nextProject.shots.find(s => s.id === id);
        if (shot) {
          nextProject = deleteShot(nextProject, id);
          removal.shots.push(shot.title);
          continue;
        }
        const asset = nextProject.assets.find(a => a.id === id);
        if (asset) {
          let links = 0;
          for (const target of nextProject.shots) {
            if (target.assetIds.includes(id)) {
              nextProject = unbindAsset(nextProject, target.id, id, 'asset');
              links++;
            }
            if (target.referenceIds.includes(id)) {
              nextProject = unbindAsset(nextProject, target.id, id, 'reference');
              links++;
            }
          }
          // Also remove any edges involving the detached asset node
          nextCanvas.edges = nextCanvas.edges.filter(e => e.fromNode !== id && e.toNode !== id);
          removal.assets.push({ name: asset.name, links });
          canvasOnlyChanged = true;
          continue;
        }
        if (id === CANVAS_SEQUENCE_NODE_ID) continue;
        // Plugin-only node: remove cleanly from canvas without touching project.shots/assets
        const before = nextCanvas.nodes.length;
        nextCanvas.nodes = nextCanvas.nodes.filter(n => n.id !== id);
        nextCanvas.edges = nextCanvas.edges.filter(e => e.fromNode !== id && e.toNode !== id);
        if (nextCanvas.nodes.length !== before) canvasOnlyChanged = true;
      }

      if (nextProject !== project) {
        const finalCanvas = reconcileCanvasWithProject({ ...nextProject, extensions: { ...nextProject.extensions, canvas: nextCanvas } });
        finalCanvas.nodes = finalCanvas.nodes.filter(n => !ids.includes(n.id) || nextProject.assets.some(a => a.id === n.id));
        const finalProject = applyCanvasToProject(nextProject, finalCanvas, { syncSequence: false, syncBindings: false });
        if (onChange(finalProject, true) === false) return;
      } else if (canvasOnlyChanged) {
        commitCanvas(nextCanvas, { syncSequence: false, syncBindings: false, offerUndo: true });
      }
      setSelectedSet(new Set());
      onSelect(null);
      if (removal.shots.length || removal.assets.length) onRemoved?.(removal);
    },
    [commitCanvas, locked, onChange, onRemoved, onSelect, project],
  );

  const duplicateNodeById = useCallback(
    (nodeId: string) => {
      if (locked) return;
      if (project.shots.some(s => s.id === nodeId)) {
        onChange(duplicateShot(project, nodeId, getLocale()));
        return;
      }
      const source = liveCanvasRef.current.nodes.find(n => n.id === nodeId);
      if (!source || source.id === CANVAS_SEQUENCE_NODE_ID || source.type.startsWith('asset/')) return;
      const copy: CanvasNodeRecord = {
        ...structuredClone(source),
        id: makeId('node'),
        x: source.x + 36,
        y: source.y + 36,
      };
      const next = structuredClone(liveCanvasRef.current);
      next.nodes.push(copy);
      commitCanvas(next, { syncSequence: false, syncBindings: false });
      setSelectedSet(new Set([copy.id]));
      onSelect(copy.id);
    },
    [commitCanvas, locked, onChange, onSelect, project],
  );

  const createNodeAt = useCallback(
    (type: string, worldX: number, worldY: number, data?: Record<string, unknown>, connectFrom?: { nodeId: string; port: CanvasPortSpec }): string | null => {
      if (locked) return null;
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
      const next = structuredClone(liveCanvasRef.current);
      next.nodes.push(node);

      if (connectFrom) {
        const targetPorts = plugin.ports(node, next, project);
        const wantedDir = connectFrom.port.direction === 'output' ? 'input' : 'output';
        const match = targetPorts.find(p =>
          p.direction === wantedDir &&
          (connectFrom.port.direction === 'output'
            ? isPortCompatible(connectFrom.port.kind, p.kind)
            : isPortCompatible(p.kind, connectFrom.port.kind)),
        );
        if (match) {
          const fromNode = connectFrom.port.direction === 'output' ? connectFrom.nodeId : id;
          const fromPort = connectFrom.port.direction === 'output' ? connectFrom.port.id : match.id;
          const toNode = connectFrom.port.direction === 'output' ? id : connectFrom.nodeId;
          const toPort = connectFrom.port.direction === 'output' ? match.id : connectFrom.port.id;
          const role = match.role ?? connectFrom.port.role ?? 'data';
          next.edges.push({
            id: `e:${fromNode}:${fromPort}->${toNode}:${toPort}`,
            fromNode,
            fromPort,
            toNode,
            toPort,
            kind: connectFrom.port.kind,
            role,
          });
        }
      }

      commitCanvas(next, { syncSequence: false, syncBindings: true });
      setSelectedSet(new Set([id]));
      onSelect(id);
      spawnCanvasBits(node.x + node.width / 2, node.y + node.height / 2, { count: 18, speed: 0.23 });
      return id;
    },
    [commitCanvas, locked, onSelect, project, registry, spawnCanvasBits],
  );

  const spawnNodes = useCallback(
    (nodes: CanvasNodeRecord[], edges: CanvasEdgeRecord[] = []) => {
      if (locked || (!nodes.length && !edges.length)) return;
      const next = structuredClone(liveCanvasRef.current);
      next.nodes.push(...nodes);
      next.edges.push(...edges);
      commitCanvas(next, { syncSequence: false, syncBindings: false });
    },
    [commitCanvas, locked],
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
    requestAnimationFrame(() => animateTo(computeFitCamera(arranged.nodes, arranged.frames, size.width, size.height)));
  }, [animateTo, commitCanvas, locked, project.shotOrder, size.height, size.width, spawnCanvasBits]);

  // Expose imperative handle
  useImperativeHandle(
    ref,
    () => ({
      fit: (animate = true) => animateTo(computeFitCamera(liveCanvasRef.current.nodes, liveCanvasRef.current.frames, size.width, size.height), animate),
      focus: (nodeId?: string, scale?: number, animate = true) => {
        const targetId = nodeId ?? [...selectedSet][0] ?? project.shotOrder[0];
        const node = liveCanvasRef.current.nodes.find(n => n.id === targetId);
        if (!node) return;
        animateTo(computeFocusCamera(node, size.width, size.height, cameraRef.current.zoom, scale), animate);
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
        const w = screenToWorld(size.width / 2, size.height / 2, cameraRef.current);
        return createNodeAt(type, w.x, w.y, data);
      },
      getViewport: () => cameraRef.current,
      getCanvasDoc: () => liveCanvasRef.current,
      selectedIds: () => [...selectedSet],
    }),
    [animateTo, applyCamera, arrange, createNodeAt, groupSelection, packSubgraph, project.shotOrder, selectedSet, size.height, size.width, stopAnim],
  );

  // Wheel pan & cursor-anchored pinch zoom
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as Element)?.closest('.vs-ic-popover, .vs-ic-ctx, textarea, [data-ic-scroll]')) return;
      e.preventDefault();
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
      if (target?.closest('input, textarea, select, [contenteditable=true]')) return;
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
    shell.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp);
    shell.addEventListener('paste', onPaste);
    return () => {
      shell.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp);
      shell.removeEventListener('paste', onPaste);
    };
  }, [deleteNodes, duplicateNodeById, locked, onImportFiles, onToolChange, playhead, selectedSet]);

  // Port lookup helper
  const nodePortsMap = useMemo(() => {
    const map = new Map<string, CanvasPortSpec[]>();
    for (const node of liveCanvas.nodes) {
      const plugin = registry.getNode(node.type);
      map.set(node.id, plugin ? plugin.ports(node, liveCanvas, project) : []);
    }
    return map;
  }, [liveCanvas, project, registry]);

  // Visible node culling (virtual viewport)
  const visibleNodes = useMemo(() => {
    const margin = 260;
    const minX = -camera.x / camera.zoom - margin;
    const minY = -camera.y / camera.zoom - margin;
    const maxX = minX + size.width / camera.zoom + margin * 2;
    const maxY = minY + size.height / camera.zoom + margin * 2;
    return liveCanvas.nodes.filter(
      n => n.x + n.width >= minX && n.x <= maxX && n.y + n.height >= minY && n.y <= maxY,
    );
  }, [camera, liveCanvas.nodes, size.height, size.width]);

  const lod = cameraLod(camera.zoom);
  const nodeById = useMemo(() => new Map(liveCanvas.nodes.map(n => [n.id, n])), [liveCanvas.nodes]);

  // Build runtime context passed to node plugins
  const runtimeCtx = useMemo<CanvasRuntimeContext>(
    () => ({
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
      openShotSource: onOpenShotSource,
      openWordEdit: onOpenWordEdit,
      openPanel: onOpenPanel,
      promoteDraftShot: nodeId => {
        if (locked) return;
        try {
          onChange(promoteDraftShotToSequence(project, nodeId, getLocale()));
          onNotify(t('已加入成片序列'), 'success');
        } catch (err) {
          onNotify(err instanceof Error ? err.message : String(err), 'error');
        }
      },
      demoteShotToDraft: shotId => {
        if (locked) return;
        try {
          onChange(demoteShotToDraftNode(project, shotId), true);
          onNotify(t('已移至备选草稿区'), 'info');
        } catch (err) {
          onNotify(err instanceof Error ? err.message : String(err), 'error');
        }
      },
      swapDraftIntoShot: (draftNodeId, targetShotId) => {
        if (locked) return;
        const draft = liveCanvas.nodes.find(n => n.id === draftNodeId);
        const shot = project.shots.find(s => s.id === targetShotId);
        if (!draft || !shot) return;
        const nextProject = structuredClone(project);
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
        onChange(applyCanvasToProject(nextProject, nextCanvas, { syncSequence: false, syncBindings: false }), true);
        onNotify(t('已与主线镜头交换'), 'success');
      },
      spawnConnectedNode: (type, sourceNodeId, sourcePortId, position, data) => {
        const sourceNode = liveCanvas.nodes.find(n => n.id === sourceNodeId);
        const port = sourceNode ? (nodePortsMap.get(sourceNodeId) ?? []).find(p => p.id === sourcePortId) : undefined;
        return createNodeAt(type, position.x, position.y, data, port ? { nodeId: sourceNodeId, port } : undefined);
      },
      spawnNodes,
      requestExport: onRequestExport,
      notify: onNotify,
      confirmAction: onConfirmAction,
      apiCall: onApiCall,
      refreshProject: onRefreshProject,
      mediaCommand: onMediaCommand,
      onOpenSession,
    }),
    [
      activeAgents,
      assetUrl,
      onConfirmAction,
      createNodeAt,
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
      selectedSet,
      shotThumbs,
      spawnNodes,
      updateNode,
      updateNodeData,
    ],
  );

  // Pointer interaction on background (pan / marquee / create tool)
  const handleBackgroundPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    if ((e.target as Element).closest('.vs-ic-node, .vs-ic-frame-head, .vs-ic-popover, .vs-ic-ctx, .vs-ic-multiselect, .vs-graph-navigation, .vs-graph-minimap')) return;
    setContextMenu(null);
    setQuickAdd(null);
    bgCanvasRef.current?.focus({ preventScroll: true });

    const shell = shellRef.current;
    if (!shell) return;
    const rect = shell.getBoundingClientRect();
    const startSX = e.clientX - rect.left;
    const startSY = e.clientY - rect.top;
    const startWorld = screenToWorld(startSX, startSY, cameraRef.current);

    if (activeTool === 'note' && !locked) {
      createNodeAt(CANVAS_NODE_TYPES.note, startWorld.x, startWorld.y);
      onToolChange?.('select');
      return;
    }
    if (activeTool === 'comment' && !locked) {
      createNodeAt(CANVAS_NODE_TYPES.comment, startWorld.x, startWorld.y);
      onToolChange?.('select');
      return;
    }
    if (activeTool === 'frame' && !locked) {
      const frame: CanvasFrameRecord = { id: makeId('frame'), title: t('镜头分组'), x: Math.round(startWorld.x), y: Math.round(startWorld.y), width: 420, height: 280, color: 'neutral' };
      const next = structuredClone(liveCanvasRef.current);
      next.frames.push(frame);
      commitCanvas(next, { syncSequence: false, syncBindings: false });
      setEditingFrameId(frame.id);
      onToolChange?.('select');
      return;
    }

    const shouldPan = e.button === 1 || activeTool === 'hand' || spaceDown;
    if (shouldPan) {
      stopAnim();
      const origCam = { ...cameraRef.current };
      const startCX = e.clientX;
      const startCY = e.clientY;
      const move = (ev: PointerEvent) => {
        if (spacePressRef.current && Math.hypot(ev.clientX - startCX, ev.clientY - startCY) > 3) {
          spacePressRef.current.panned = true;
        }
        applyCamera({
          ...origCam,
          x: origCam.x + (ev.clientX - startCX),
          y: origCam.y + (ev.clientY - startCY),
        }, false);
      };
      const up = () => {
        saveViewport(project.id, cameraRef.current);
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      return;
    }

    // Marquee selection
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
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const curSX = ev.clientX - rect.left;
      const curSY = ev.clientY - rect.top;
      if (Math.abs(curSX - startSX) > 6 || Math.abs(curSY - startSY) > 6) {
        const a = screenToWorld(Math.min(startSX, curSX), Math.min(startSY, curSY), cameraRef.current);
        const b = screenToWorld(Math.max(startSX, curSX), Math.max(startSY, curSY), cameraRef.current);
        const hits = liveCanvasRef.current.nodes.filter(
          n => n.x + n.width >= a.x && n.x <= b.x && n.y + n.height >= a.y && n.y <= b.y,
        );
        const nextSet = new Set(hits.map(n => n.id));
        setSelectedSet(nextSet);
        onSelect(hits.length === 1 ? hits[0]!.id : null);
      }
      setMarquee(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // Start node drag (supports multi-selection & alignment snapping)
  const handleNodePointerDown = (e: ReactPointerEvent, node: CanvasNodeRecord) => {
    if (e.button !== 0) return;
    if ((e.target as Element).closest('button, input, textarea, select, [data-ic-port], [data-ic-no-drag], video, audio')) return;
    e.stopPropagation();
    setContextMenu(null);
    setQuickAdd(null);

    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    const isAlready = selectedSet.has(node.id);
    const activeIds = new Set(isAlready ? selectedSet : additive ? [...selectedSet, node.id] : [node.id]);
    setSelectedSet(activeIds);
    if (!isAlready || !additive) onSelect(node.id);

    if (locked || node.locked || activeTool === 'hand' || spaceDown) return;

    const startCX = e.clientX;
    const startCY = e.clientY;
    const origins = new Map<string, { x: number; y: number }>();
    for (const n of liveCanvasRef.current.nodes) {
      if (activeIds.has(n.id)) origins.set(n.id, { x: n.x, y: n.y });
    }
    let moved = false;
    let latestDraft: Map<string, { x: number; y: number }> | null = null;

    const move = (ev: PointerEvent) => {
      const rawDx = (ev.clientX - startCX) / cameraRef.current.zoom;
      const rawDy = (ev.clientY - startCY) / cameraRef.current.zoom;
      if (!moved && Math.hypot(ev.clientX - startCX, ev.clientY - startCY) < 3) return;
      moved = true;
      const snap = computeAlignmentSnap(activeIds, { dx: rawDx, dy: rawDy }, liveCanvasRef.current.nodes, cameraRef.current.zoom);
      setGuides(snap.guides);
      const map = new Map<string, { x: number; y: number }>();
      for (const [id, origin] of origins) {
        map.set(id, { x: Math.round(origin.x + snap.dx), y: Math.round(origin.y + snap.dy) });
      }
      latestDraft = map;
      setDraftNodes(map);
    };

    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setGuides([]);
      if (moved && latestDraft) {
        const next = structuredClone(liveCanvasRef.current);
        next.nodes = next.nodes.map(n => {
          const d = latestDraft!.get(n.id);
          return d ? { ...n, x: d.x, y: d.y } : n;
        });
        setDraftNodes(null);
        commitCanvas(next, { syncSequence: false, syncBindings: false });
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // Node resize handle
  const handleNodeResize = (e: ReactPointerEvent, node: CanvasNodeRecord) => {
    if (e.button !== 0 || locked || node.locked) return;
    e.stopPropagation();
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
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setDraftNodes(null);
      const next = structuredClone(liveCanvasRef.current);
      next.nodes = next.nodes.map(n => (n.id === node.id ? { ...n, width: latestW, height: latestH } : n));
      commitCanvas(next, { syncSequence: false, syncBindings: false });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // Frame drag (moves frame and all contained nodes together)
  const handleFramePointerDown = (e: ReactPointerEvent, frame: CanvasFrameRecord) => {
    if (e.button !== 0 || (e.target as Element).closest('button, input') || locked) return;
    e.stopPropagation();
    const startCX = e.clientX;
    const startCY = e.clientY;
    const contained = liveCanvasRef.current.nodes.filter(
      n => n.frameId === frame.id || (n.x >= frame.x && n.y >= frame.y && n.x + n.width <= frame.x + frame.width && n.y + n.height <= frame.y + frame.height),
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
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setDraftFrames(null);
      setDraftNodes(null);
      if (moved) {
        const next = structuredClone(liveCanvasRef.current);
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
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // Start dragging a wire from a port (with magnetic snap + drop-wire-to-create)
  const startWireDrag = (node: CanvasNodeRecord, port: CanvasPortSpec, startClient: { clientX: number; clientY: number }) => {
    if (locked) return;
    const shell = shellRef.current;
    if (!shell) return;
    const rect = shell.getBoundingClientRect();
    const startW = screenToWorld(startClient.clientX - rect.left, startClient.clientY - rect.top, cameraRef.current);

    let current: WireDragState = { fromNode: node.id, fromPort: port, currentX: startW.x, currentY: startW.y };
    setWireDrag(current);

    const move = (ev: PointerEvent) => {
      const w = screenToWorld(ev.clientX - rect.left, ev.clientY - rect.top, cameraRef.current);
      // Find closest compatible port within magnetic capture radius
      const snapRadius = Math.max(22, 26 / cameraRef.current.zoom);
      let best: WireDragState['snapTarget'] | undefined;
      let bestDist = snapRadius;
      for (const candidate of liveCanvasRef.current.nodes) {
        if (candidate.id === node.id) continue;
        const cPorts = nodePortsMap.get(candidate.id) ?? [];
        for (const cp of cPorts) {
          if (cp.direction === port.direction) continue;
          const compatible = port.direction === 'output'
            ? isPortCompatible(port.kind, cp.kind)
            : isPortCompatible(cp.kind, port.kind);
          if (!compatible) continue;
          const anchor = portAnchorWorld(candidate, cPorts, cp.id, cp.direction);
          const d = Math.hypot(anchor.x - w.x, anchor.y - w.y);
          if (d < bestDist) {
            bestDist = d;
            best = { nodeId: candidate.id, port: cp, x: anchor.x, y: anchor.y };
          }
        }
      }
      current = { ...current, currentX: best ? best.x : w.x, currentY: best ? best.y : w.y, snapTarget: best };
      setWireDrag(current);
    };

    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setWireDrag(null);
      if (current.snapTarget) {
        const target = current.snapTarget;
        const fromNode = port.direction === 'output' ? node.id : target.nodeId;
        const fromPort = port.direction === 'output' ? port.id : target.port.id;
        const toNode = port.direction === 'output' ? target.nodeId : node.id;
        const toPort = port.direction === 'output' ? target.port.id : port.id;
        const kind = port.direction === 'output' ? port.kind : target.port.kind;
        const role = target.port.role ?? port.role ?? 'data';
        if (hasCycle(liveCanvasRef.current.edges, fromNode, toNode)) {
          onNotify(t('连线会形成循环，已阻止'), 'warning');
          return;
        }
        const next = structuredClone(liveCanvasRef.current);
        // Single-input ports replace any existing incoming edge (e.g. shot prev, film output input)
        const targetPorts = nodePortsMap.get(toNode) ?? [];
        const tp = targetPorts.find(p => p.id === toPort);
        if (tp && !tp.multiple) {
          next.edges = next.edges.filter(e => !(e.toNode === toNode && e.toPort === toPort));
        }
        if (role === 'sequence') {
          next.edges = next.edges.filter(e => !(e.role === 'sequence' && e.fromNode === fromNode && e.fromPort === fromPort));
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
        if (Math.hypot(w.x - startW.x, w.y - startW.y) > 24) {
          setQuickQuery('');
          setQuickAdd({ screenX: sx, screenY: sy, worldX: w.x, worldY: w.y, source: { nodeId: node.id, port } });
        }
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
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
    return {
      left: Math.max(180, Math.min(size.width - 180, cx)),
      top: Math.max(12, top),
    };
  }, [camera, liveCanvas.nodes, selectedSet, size.width]);

  // Quick-add filtered node list
  const quickItems = useMemo(() => {
    if (!quickAdd) return [];
    const base = quickAdd.source
      ? registry.compatibleNodesForPort(quickAdd.source.port.kind, quickAdd.source.port.direction, liveCanvas, project).map(item => item.plugin)
      : registry.listNodes(undefined, { creatableOnly: true });
    const q = quickQuery.trim().toLowerCase();
    if (!q) return base;
    return base.filter(p =>
      p.title().toLowerCase().includes(q) ||
      p.type.toLowerCase().includes(q) ||
      (p.searchKeywords ?? []).some(k => k.toLowerCase().includes(q)),
    );
  }, [liveCanvas, project, quickAdd, quickQuery, registry]);

  // Running AI node IDs for data-flow animation on incoming wires
  const runningNodeIds = useMemo(
    () => new Set(liveCanvas.nodes.filter(n => n.data?.status === 'running').map(n => n.id)),
    [liveCanvas.nodes],
  );

  // Double-click empty canvas opens quick-add menu
  const handleDoubleClick = (e: ReactMouseEvent) => {
    if ((e.target as Element).closest('.vs-ic-node, .vs-ic-frame-head, button, input, textarea')) return;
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

  const cursorMode = spaceDown || activeTool === 'hand' ? 'grab' : activeTool === 'frame' || activeTool === 'note' || activeTool === 'comment' ? 'crosshair' : 'default';

  return (
    <div
      ref={shellRef}
      className={`vs-graph-shell vs-ic-shell ${draggingFiles ? 'is-dropping' : ''}`}
      data-tool={activeTool}
      data-lod={lod}
      style={{ cursor: cursorMode }}
      onPointerDown={handleBackgroundPointerDown}
      onPointerMove={e => {
        if (reducedMotion()) return;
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
        {liveCanvas.frames.map(frame => (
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
          {liveCanvas.edges.map(edge => {
            const fromNode = nodeById.get(edge.fromNode);
            const toNode = nodeById.get(edge.toNode);
            if (!fromNode || !toNode) return null;
            const a = portAnchorWorld(fromNode, nodePortsMap.get(fromNode.id) ?? [], edge.fromPort, 'output');
            const b = portAnchorWorld(toNode, nodePortsMap.get(toNode.id) ?? [], edge.toPort, 'input');
            const { d, midX, midY, angle } = bezierPath(a.x, a.y, b.x, b.y);
            const stroke = portColor(edge.kind);
            const isSeq = edge.role === 'sequence' || edge.kind === 'shot';
            const isRef = edge.role === 'reference';
            const isFlowing = runningNodeIds.has(toNode.id);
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
                {isFlowing && (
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
                {isSeq && !isFlowing && (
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
                {isSeq && lod !== 'micro' && (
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
          const shot = node.type === CANVAS_NODE_TYPES.shot ? project.shots.find(s => s.id === (node.refId ?? node.id)) : undefined;
          const asset = node.type.startsWith('asset/') ? project.assets.find(a => a.id === (node.refId ?? node.id)) : undefined;
          const incomingEdges = liveCanvas.edges.filter(e => e.toNode === node.id);
          const outgoingEdges = liveCanvas.edges.filter(e => e.fromNode === node.id);
          const activeAgent = activeAgents.find(a => a.nodeIds.includes(node.id));
          const isFilm = node.id === CANVAS_SEQUENCE_NODE_ID;
          const isRunning = node.data?.status === 'running';

          const inputs = ports.filter(p => p.direction === 'input');
          const outputs = ports.filter(p => p.direction === 'output');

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
                {plugin ? (
                  (plugin.renderCard({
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
                  }) as ReactNode)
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
                      startWireDrag(node, port, { clientX: e.clientX, clientY: e.clientY });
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
                      startWireDrag(node, port, { clientX: e.clientX, clientY: e.clientY });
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
      {quickAdd && (
        <div
          className="vs-ic-popover"
          data-menu-material=""
          style={{
            left: Math.max(12, Math.min(size.width - 252, quickAdd.screenX)),
            top: Math.max(12, Math.min(size.height - 320, quickAdd.screenY)),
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
      )}

      {/* Right-click context menu */}
      {contextMenu && (
        <div
          className="vs-ic-ctx vs-menu"
          data-menu-material=""
          style={{
            left: Math.max(12, Math.min(size.width - 220, contextMenu.screenX)),
            top: Math.max(12, Math.min(size.height - 260, contextMenu.screenY)),
          }}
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
      )}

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
          <button type="button" aria-label={t('缩小画布')} onClick={() => applyCamera(zoomAtPoint(cameraRef.current, cameraRef.current.zoom / 1.2, size.width / 2, size.height / 2))}><Icon name="minus" /></button>
          <button type="button" className="vs-zoom-value" aria-label={t('画布 100%')} onClick={() => applyCamera(zoomAtPoint(cameraRef.current, 1, size.width / 2, size.height / 2))}>{Math.round(camera.zoom * 100)}%</button>
          <button type="button" aria-label={t('放大画布')} onClick={() => applyCamera(zoomAtPoint(cameraRef.current, cameraRef.current.zoom * 1.2, size.width / 2, size.height / 2))}><Icon name="plus" /></button>
          <span className="vs-separator" />
          <button type="button" aria-label={t('聚焦选中')} title={t('聚焦选中')} disabled={!selectedSet.size} onClick={() => {
            const first = liveCanvas.nodes.find(n => selectedSet.has(n.id));
            if (first) animateTo(computeFocusCamera(first, size.width, size.height, cameraRef.current.zoom));
          }}><Icon name="focus" /></button>
          <button type="button" aria-label={t('全图概览')} title={t('全图概览')} onClick={() => animateTo(computeFitCamera(liveCanvas.nodes, liveCanvas.frames, size.width, size.height))}><Icon name="fit" /></button>
          <button type="button" aria-label={t('整理画布')} title={t('整理画布')} disabled={locked} onClick={arrange}><Icon name="grid" /></button>
        </div>
        <div className="vs-graph-minimap" aria-hidden="true" title={t('拖动或点击定位画布')}>
          <Minimap
            canvasDoc={liveCanvas}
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
