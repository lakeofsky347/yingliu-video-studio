import { CANVAS_NODE_TYPES, CANVAS_SEQUENCE_NODE_ID, type CanvasDocumentV1, type CanvasNodeRecord } from '../../shared/canvas-types.ts';

export interface AlignmentGuide {
  axis: 'x' | 'y';
  pos: number;
  start: number;
  end: number;
}

export interface SnapResult {
  dx: number;
  dy: number;
  guides: AlignmentGuide[];
}

/**
 * Compute smart alignment snap deltas & hairlines against sibling nodes
 * (left / center / right on X; top / middle / bottom on Y).
 */
export function computeAlignmentSnap(
  movingIds: ReadonlySet<string>,
  proposedDelta: { dx: number; dy: number },
  nodes: readonly CanvasNodeRecord[],
  zoom: number,
): SnapResult {
  const moving = nodes.filter(n => movingIds.has(n.id));
  if (!moving.length) return { dx: proposedDelta.dx, dy: proposedDelta.dy, guides: [] };

  const threshold = Math.max(4, 7 / Math.max(0.2, zoom));
  const box = {
    left: Math.min(...moving.map(n => n.x)) + proposedDelta.dx,
    top: Math.min(...moving.map(n => n.y)) + proposedDelta.dy,
    right: Math.max(...moving.map(n => n.x + n.width)) + proposedDelta.dx,
    bottom: Math.max(...moving.map(n => n.y + n.height)) + proposedDelta.dy,
  };
  const mx = [box.left, (box.left + box.right) / 2, box.right];
  const my = [box.top, (box.top + box.bottom) / 2, box.bottom];

  let bestX: { diff: number; pos: number; start: number; end: number } | null = null;
  let bestY: { diff: number; pos: number; start: number; end: number } | null = null;

  for (const target of nodes) {
    if (movingIds.has(target.id)) continue;
    const tx = [target.x, target.x + target.width / 2, target.x + target.width];
    const ty = [target.y, target.y + target.height / 2, target.y + target.height];

    for (const a of mx) {
      for (const b of tx) {
        const diff = b - a;
        if (Math.abs(diff) <= threshold && (!bestX || Math.abs(diff) < Math.abs(bestX.diff))) {
          bestX = {
            diff,
            pos: b,
            start: Math.min(box.top, target.y) - 20,
            end: Math.max(box.bottom, target.y + target.height) + 20,
          };
        }
      }
    }
    for (const a of my) {
      for (const b of ty) {
        const diff = b - a;
        if (Math.abs(diff) <= threshold && (!bestY || Math.abs(diff) < Math.abs(bestY.diff))) {
          bestY = {
            diff,
            pos: b,
            start: Math.min(box.left, target.x) - 20,
            end: Math.max(box.right, target.x + target.width) + 20,
          };
        }
      }
    }
  }

  const guides: AlignmentGuide[] = [];
  if (bestX) guides.push({ axis: 'x', pos: bestX.pos, start: bestX.start, end: bestX.end });
  if (bestY) guides.push({ axis: 'y', pos: bestY.pos, start: bestY.start, end: bestY.end });

  return {
    dx: proposedDelta.dx + (bestX?.diff ?? 0),
    dy: proposedDelta.dy + (bestY?.diff ?? 0),
    guides,
  };
}

export function alignNodes(
  nodes: readonly CanvasNodeRecord[],
  selectedIds: ReadonlySet<string>,
  mode: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom' | 'distribute-h' | 'distribute-v',
): Record<string, { x: number; y: number }> {
  const chosen = nodes.filter(n => selectedIds.has(n.id));
  const result: Record<string, { x: number; y: number }> = {};
  if (chosen.length < 2) return result;

  const minX = Math.min(...chosen.map(n => n.x));
  const maxX = Math.max(...chosen.map(n => n.x + n.width));
  const minY = Math.min(...chosen.map(n => n.y));
  const maxY = Math.max(...chosen.map(n => n.y + n.height));
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;

  if (mode === 'left') chosen.forEach(n => { result[n.id] = { x: Math.round(minX), y: n.y }; });
  else if (mode === 'center') chosen.forEach(n => { result[n.id] = { x: Math.round(midX - n.width / 2), y: n.y }; });
  else if (mode === 'right') chosen.forEach(n => { result[n.id] = { x: Math.round(maxX - n.width), y: n.y }; });
  else if (mode === 'top') chosen.forEach(n => { result[n.id] = { x: n.x, y: Math.round(minY) }; });
  else if (mode === 'middle') chosen.forEach(n => { result[n.id] = { x: n.x, y: Math.round(midY - n.height / 2) }; });
  else if (mode === 'bottom') chosen.forEach(n => { result[n.id] = { x: n.x, y: Math.round(maxY - n.height) }; });
  else if (mode === 'distribute-h' && chosen.length >= 3) {
    const sorted = [...chosen].sort((a, b) => a.x - b.x);
    const totalWidth = sorted.reduce((sum, n) => sum + n.width, 0);
    const gap = Math.max(20, (maxX - minX - totalWidth) / (sorted.length - 1));
    let cursor = sorted[0]!.x;
    for (const node of sorted) {
      result[node.id] = { x: Math.round(cursor), y: node.y };
      cursor += node.width + gap;
    }
  } else if (mode === 'distribute-v' && chosen.length >= 3) {
    const sorted = [...chosen].sort((a, b) => a.y - b.y);
    const totalHeight = sorted.reduce((sum, n) => sum + n.height, 0);
    const gap = Math.max(20, (maxY - minY - totalHeight) / (sorted.length - 1));
    let cursor = sorted[0]!.y;
    for (const node of sorted) {
      result[node.id] = { x: node.x, y: Math.round(cursor) };
      cursor += node.height + gap;
    }
  }
  return result;
}

/**
 * Topological auto-arrange that lays out assets cleanly on the left, main shots
 * in sequence left-to-right, output node last, draft/AI/spatial nodes neatly below,
 * while strictly PRESERVING all user-created frames.
 */
export function autoArrangeCanvas(
  canvas: CanvasDocumentV1,
  shotOrder: readonly string[],
): CanvasDocumentV1 {
  const next = structuredClone(canvas);
  const assets = next.nodes.filter(n => n.type.startsWith('asset/'));
  const shots = next.nodes.filter(n => n.type === CANVAS_NODE_TYPES.shot);
  const film = next.nodes.find(n => n.id === CANVAS_SEQUENCE_NODE_ID);
  const extras = next.nodes.filter(
    n =>
      !n.type.startsWith('asset/') &&
      n.type !== CANVAS_NODE_TYPES.shot &&
      n.id !== CANVAS_SEQUENCE_NODE_ID &&
      !n.frameId,
  );

  // Column 0: assets stacked vertically
  let assetY = 80;
  for (const node of assets) {
    if (node.frameId) continue;
    node.x = 40;
    node.y = assetY;
    assetY += node.height + 28;
  }

  // Row 0: sequence shots left-to-right
  const orderedShots = [
    ...shotOrder.map(id => shots.find(s => s.id === id)).filter((s): s is CanvasNodeRecord => Boolean(s)),
    ...shots.filter(s => !shotOrder.includes(s.id)),
  ];
  let shotX = 360;
  const shotY = 120;
  for (const node of orderedShots) {
    if (!node.frameId) {
      node.x = shotX;
      node.y = shotY;
    }
    shotX += node.width + 48;
  }
  if (film && !film.frameId) {
    film.x = shotX;
    film.y = shotY;
  }

  // Below main spine: non-framed plugin nodes (notes, AI gen, drafts, compare, etc.)
  let extraX = 360;
  let extraY = Math.max(440, assetY + 32);
  let rowMaxH = 0;
  for (const node of extras) {
    node.x = extraX;
    node.y = extraY;
    extraX += node.width + 40;
    rowMaxH = Math.max(rowMaxH, node.height);
    if (extraX > 1520) {
      extraX = 360;
      extraY += rowMaxH + 40;
      rowMaxH = 0;
    }
  }

  // Frames are intentionally preserved untouched (user spatial organization).
  return next;
}
