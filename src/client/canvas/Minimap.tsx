import { useEffect, useRef, type PointerEvent } from 'react';
import type { CanvasDocumentV1, CanvasViewport } from '../../shared/canvas-types.ts';
import { computeBounds } from './camera.ts';

interface MinimapTransform {
  scale: number;
  minX: number;
  minY: number;
  padX: number;
  padY: number;
}

/**
 * Interactive DPR-aware minimap canvas synchronized with the infinite canvas camera.
 * Click or drag anywhere to pan smoothly to that region.
 */
export function Minimap({
  canvasDoc,
  camera,
  viewWidth,
  viewHeight,
  selectedIds,
  playingShotId,
  scheme,
  onPanTo,
}: {
  canvasDoc: CanvasDocumentV1;
  camera: CanvasViewport;
  viewWidth: number;
  viewHeight: number;
  selectedIds: ReadonlySet<string>;
  playingShotId: string | null;
  scheme: 'light' | 'dark';
  onPanTo: (worldX: number, worldY: number) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const transformRef = useRef<MinimapTransform | null>(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const w = el.clientWidth || 136;
    const h = el.clientHeight || 74;
    if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) {
      el.width = Math.round(w * dpr);
      el.height = Math.round(h * dpr);
    }
    const ctx = el.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const bounds = computeBounds(canvasDoc.nodes, canvasDoc.frames);
    if (!bounds) {
      transformRef.current = null;
      return;
    }

    const padWorld = 60;
    const minX = bounds.minX - padWorld;
    const minY = bounds.minY - padWorld;
    const bw = Math.max(1, bounds.maxX + padWorld - minX);
    const bh = Math.max(1, bounds.maxY + padWorld - minY);
    const pad = 6;
    const scale = Math.min((w - pad * 2) / bw, (h - pad * 2) / bh);
    const padX = (w - bw * scale) / 2;
    const padY = (h - bh * scale) / 2;
    transformRef.current = { scale, minX, minY, padX, padY };

    const tx = (x: number) => padX + (x - minX) * scale;
    const ty = (y: number) => padY + (y - minY) * scale;
    const isLight = scheme === 'light';
    const accent = isLight ? 'rgb(65, 118, 230)' : 'rgb(122, 170, 255)';
    const accentSoft = isLight ? 'rgba(65, 118, 230, 0.14)' : 'rgba(122, 170, 255, 0.18)';
    const seq = isLight ? 'rgb(34, 197, 94)' : 'rgb(78, 209, 126)';
    const nodeBase = isLight ? 'rgba(97, 102, 107, 0.45)' : 'rgba(207, 211, 214, 0.42)';
    const frameFill = isLight ? 'rgba(15, 17, 21, 0.06)' : 'rgba(255, 255, 255, 0.07)';

    // Frames
    for (const frame of canvasDoc.frames) {
      ctx.fillStyle = frameFill;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') ctx.roundRect(tx(frame.x), ty(frame.y), Math.max(4, frame.width * scale), Math.max(4, frame.height * scale), 3);
      else ctx.rect(tx(frame.x), ty(frame.y), Math.max(4, frame.width * scale), Math.max(4, frame.height * scale));
      ctx.fill();
    }

    // Miniature links
    const nodeMap = new Map(canvasDoc.nodes.map(n => [n.id, n]));
    ctx.lineWidth = 1;
    for (const edge of canvasDoc.edges) {
      const from = nodeMap.get(edge.fromNode);
      const to = nodeMap.get(edge.toNode);
      if (!from || !to) continue;
      ctx.strokeStyle = edge.kind === 'shot' ? seq : edge.kind === 'image' ? accent : isLight ? 'rgba(124,58,237,0.6)' : 'rgba(167,139,250,0.6)';
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      ctx.moveTo(tx(from.x + from.width), ty(from.y + from.height * 0.35));
      ctx.lineTo(tx(to.x), ty(to.y + to.height * 0.35));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // Nodes
    for (const node of canvasDoc.nodes) {
      const active = selectedIds.has(node.id) || node.id === playingShotId;
      ctx.fillStyle = active ? accent : node.type === 'storyboard/film-output' ? 'rgb(245, 158, 11)' : nodeBase;
      ctx.globalAlpha = active ? 0.95 : 0.72;
      ctx.beginPath();
      const rx = tx(node.x), ry = ty(node.y), rw = Math.max(4, node.width * scale), rh = Math.max(3, node.height * scale);
      if (typeof ctx.roundRect === 'function') ctx.roundRect(rx, ry, rw, rh, 2);
      else ctx.rect(rx, ry, rw, rh);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Viewport rectangle
    if (viewWidth > 0 && viewHeight > 0) {
      const vxWorld = -camera.x / camera.zoom;
      const vyWorld = -camera.y / camera.zoom;
      const vwWorld = viewWidth / camera.zoom;
      const vhWorld = viewHeight / camera.zoom;
      const rx = Math.max(1, tx(vxWorld));
      const ry = Math.max(1, ty(vyWorld));
      const rw = Math.min(w - rx - 1, Math.max(8, vwWorld * scale));
      const rh = Math.min(h - ry - 1, Math.max(6, vhWorld * scale));
      ctx.fillStyle = accentSoft;
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') ctx.roundRect(rx, ry, rw, rh, 2.5);
      else ctx.rect(rx, ry, rw, rh);
      ctx.fill();
      ctx.stroke();
    }
  }, [canvasDoc, camera, viewWidth, viewHeight, selectedIds, playingShotId, scheme]);

  const jump = (e: PointerEvent<HTMLCanvasElement>) => {
    const tr = transformRef.current;
    const el = ref.current;
    if (!tr || !el) return;
    const rect = el.getBoundingClientRect();
    const wx = (e.clientX - rect.left - tr.padX) / tr.scale + tr.minX;
    const wy = (e.clientY - rect.top - tr.padY) / tr.scale + tr.minY;
    onPanTo(wx, wy);
  };

  return (
    <canvas
      ref={ref}
      onPointerDown={e => {
        draggingRef.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        jump(e);
      }}
      onPointerMove={e => {
        if (draggingRef.current) jump(e);
      }}
      onPointerUp={() => {
        draggingRef.current = false;
      }}
      onPointerCancel={() => {
        draggingRef.current = false;
      }}
    />
  );
}
