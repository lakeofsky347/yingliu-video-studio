import type { CanvasFrameRecord, CanvasNodeRecord, CanvasViewport } from '../../shared/canvas-types.ts';

export const MIN_ZOOM = 0.12;
export const MAX_ZOOM = 2.6;

export function clampZoom(zoom: number): number {
  if (Number.isNaN(zoom)) return 1;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
}

export function screenToWorld(
  sx: number,
  sy: number,
  camera: CanvasViewport,
): { x: number; y: number } {
  return {
    x: (sx - camera.x) / camera.zoom,
    y: (sy - camera.y) / camera.zoom,
  };
}

export function worldToScreen(
  wx: number,
  wy: number,
  camera: CanvasViewport,
): { x: number; y: number } {
  return {
    x: wx * camera.zoom + camera.x,
    y: wy * camera.zoom + camera.y,
  };
}

/** Zoom anchored at a specific screen coordinate (e.g. cursor or viewport center). */
export function zoomAtPoint(
  camera: CanvasViewport,
  nextZoomRaw: number,
  anchorX: number,
  anchorY: number,
): CanvasViewport {
  const nextZoom = clampZoom(nextZoomRaw);
  const ratio = nextZoom / camera.zoom;
  return {
    zoom: nextZoom,
    x: anchorX - (anchorX - camera.x) * ratio,
    y: anchorY - (anchorY - camera.y) * ratio,
  };
}

export function computeBounds(
  nodes: readonly CanvasNodeRecord[],
  frames: readonly CanvasFrameRecord[] = [],
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  if (!nodes.length && !frames.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.width);
    maxY = Math.max(maxY, node.y + node.height);
  }
  for (const frame of frames) {
    minX = Math.min(minX, frame.x);
    minY = Math.min(minY, frame.y);
    maxX = Math.max(maxX, frame.x + frame.width);
    maxY = Math.max(maxY, frame.y + frame.height);
  }
  return { minX, minY, maxX, maxY };
}

export function computeFitCamera(
  nodes: readonly CanvasNodeRecord[],
  frames: readonly CanvasFrameRecord[],
  viewW: number,
  viewH: number,
  padding = 48,
): CanvasViewport {
  const bounds = computeBounds(nodes, frames);
  if (!bounds || viewW <= 0 || viewH <= 0) return { x: 40, y: 40, zoom: 0.9 };
  const bw = Math.max(1, bounds.maxX - bounds.minX);
  const bh = Math.max(1, bounds.maxY - bounds.minY);
  const bottomReserve = 72;
  const availW = Math.max(60, viewW - padding * 2);
  const availH = Math.max(60, viewH - padding * 2 - bottomReserve);
  const zoom = clampZoom(Math.min(1, Math.min(availW / bw, availH / bh)));
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  return {
    zoom,
    x: viewW / 2 - cx * zoom,
    y: (viewH - bottomReserve) / 2 - cy * zoom,
  };
}

export function computeFocusCamera(
  node: Pick<CanvasNodeRecord, 'x' | 'y' | 'width' | 'height'>,
  viewW: number,
  viewH: number,
  currentZoom: number,
  targetZoom?: number,
): CanvasViewport {
  const zoom = clampZoom(targetZoom !== undefined ? targetZoom : currentZoom < 0.72 ? 0.92 : currentZoom);
  const cx = node.x + node.width / 2;
  const cy = node.y + node.height / 2;
  return {
    zoom,
    x: viewW / 2 - cx * zoom,
    y: viewH / 2 - cy * zoom,
  };
}

export function easeOutQuint(t: number): number {
  return 1 - Math.pow(1 - t, 5);
}

/**
 * Differentiate macOS trackpad two-finger pan vs pinch-to-zoom / mouse wheel zoom.
 * Ctrl/Meta wheel events always signify zoom (Chromium emits ctrlKey=true for pinch gestures).
 */
export function isPinchOrZoomWheel(event: { ctrlKey: boolean; metaKey: boolean; deltaX: number; deltaY: number; deltaMode: number }): boolean {
  if (event.ctrlKey || event.metaKey) return true;
  if (event.deltaMode !== 0) return true;
  return false;
}

export function cameraLod(zoom: number): 'micro' | 'compact' | 'full' {
  if (zoom < 0.35) return 'micro';
  if (zoom < 0.65) return 'compact';
  return 'full';
}

export function loadSavedViewport(projectId: string): CanvasViewport | null {
  try {
    const raw = globalThis.localStorage?.getItem(`vs-canvas-vp:${projectId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CanvasViewport>;
    if (
      typeof parsed.x === 'number' && Number.isFinite(parsed.x) &&
      typeof parsed.y === 'number' && Number.isFinite(parsed.y) &&
      typeof parsed.zoom === 'number' && Number.isFinite(parsed.zoom)
    ) {
      return { x: parsed.x, y: parsed.y, zoom: clampZoom(parsed.zoom) };
    }
  } catch { /* optional */ }
  return null;
}

export function saveViewport(projectId: string, viewport: CanvasViewport): void {
  try {
    globalThis.localStorage?.setItem(
      `vs-canvas-vp:${projectId}`,
      JSON.stringify({ x: Math.round(viewport.x), y: Math.round(viewport.y), zoom: Number(viewport.zoom.toFixed(3)) }),
    );
  } catch { /* optional */ }
}
