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

interface SnapAnchor { pos: number; node: CanvasNodeRecord; order: number }

function sortedAnchors(nodes: readonly CanvasNodeRecord[], axis: 'x' | 'y'): SnapAnchor[] {
  const anchors = nodes.flatMap((node, index) => {
    const start = axis === 'x' ? node.x : node.y;
    const length = axis === 'x' ? node.width : node.height;
    return [start, start + length / 2, start + length].map((pos, i) => ({ pos, node, order: index * 3 + i }));
  });
  anchors.sort((a, b) => a.pos - b.pos || a.order - b.order);
  // Equal positions are equivalent; retain the original first target for guide extents.
  return anchors.filter((anchor, i) => i === 0 || anchor.pos !== anchors[i - 1]!.pos);
}

function closestAnchor(anchors: readonly SnapAnchor[], positions: readonly number[], threshold: number) {
  let best: { anchor: SnapAnchor; diff: number; movingOrder: number } | null = null;
  for (const [movingOrder, pos] of positions.entries()) {
    let lo = 0, hi = anchors.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (anchors[mid]!.pos < pos) lo = mid + 1;
      else hi = mid;
    }
    for (const anchor of [anchors[lo - 1], anchors[lo]]) {
      if (!anchor) continue;
      const diff = anchor.pos - pos;
      if (Math.abs(diff) > threshold) continue;
      const winsTie = best && (Math.floor(anchor.order / 3) < Math.floor(best.anchor.order / 3) ||
        (Math.floor(anchor.order / 3) === Math.floor(best.anchor.order / 3) && (movingOrder < best.movingOrder ||
          (movingOrder === best.movingOrder && anchor.order < best.anchor.order))));
      if (!best || Math.abs(diff) < Math.abs(best.diff) || (Math.abs(diff) === Math.abs(best.diff) && winsTie)) {
        best = { anchor, diff, movingOrder };
      }
    }
  }
  return best;
}

/** Prepare immutable alignment anchors once at the start of a drag gesture. */
export function prepareAlignmentSnap(movingIds: ReadonlySet<string>, nodes: readonly CanvasNodeRecord[]) {
  const moving = nodes.filter(n => movingIds.has(n.id));
  if (!moving.length) return (delta: { dx: number; dy: number }, _zoom: number): SnapResult => ({ ...delta, guides: [] });
  const targets = nodes.filter(n => !movingIds.has(n.id));
  const xs = sortedAnchors(targets, 'x');
  const ys = sortedAnchors(targets, 'y');
  const origin = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const node of moving) {
    origin.left = Math.min(origin.left, node.x);
    origin.top = Math.min(origin.top, node.y);
    origin.right = Math.max(origin.right, node.x + node.width);
    origin.bottom = Math.max(origin.bottom, node.y + node.height);
  }
  return (delta: { dx: number; dy: number }, zoom: number): SnapResult => {
    const threshold = Math.max(4, 7 / Math.max(0.2, zoom));
    const box = { left: origin.left + delta.dx, right: origin.right + delta.dx, top: origin.top + delta.dy, bottom: origin.bottom + delta.dy };
    const x = closestAnchor(xs, [box.left, (box.left + box.right) / 2, box.right], threshold);
    const y = closestAnchor(ys, [box.top, (box.top + box.bottom) / 2, box.bottom], threshold);
    const guides: AlignmentGuide[] = [];
    if (x) guides.push({ axis: 'x', pos: x.anchor.pos, start: Math.min(box.top, x.anchor.node.y) - 20, end: Math.max(box.bottom, x.anchor.node.y + x.anchor.node.height) + 20 });
    if (y) guides.push({ axis: 'y', pos: y.anchor.pos, start: Math.min(box.left, y.anchor.node.x) - 20, end: Math.max(box.right, y.anchor.node.x + y.anchor.node.width) + 20 });
    return { dx: delta.dx + (x?.diff ?? 0), dy: delta.dy + (y?.diff ?? 0), guides };
  };
}

export function computeAlignmentSnap(
  movingIds: ReadonlySet<string>,
  proposedDelta: { dx: number; dy: number },
  nodes: readonly CanvasNodeRecord[],
  zoom: number,
): SnapResult {
  return prepareAlignmentSnap(movingIds, nodes)(proposedDelta, zoom);
}

export function alignNodes(
  nodes: readonly CanvasNodeRecord[],
  selectedIds: ReadonlySet<string>,
  mode: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom' | 'distribute-h' | 'distribute-v',
): Record<string, { x: number; y: number }> {
  const chosen = nodes.filter(n => selectedIds.has(n.id) && !n.locked);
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
    if (node.frameId || node.locked) continue;
    node.x = 40;
    node.y = assetY;
    assetY += node.height + 28;
  }

  // Row 0: sequence shots left-to-right
  const shotsById = new Map(shots.map(shot => [shot.id, shot]));
  const orderSet = new Set(shotOrder);
  const orderedShots = [
    ...shotOrder.map(id => shotsById.get(id)).filter((s): s is CanvasNodeRecord => Boolean(s)),
    ...shots.filter(s => !orderSet.has(s.id)),
  ];
  let shotX = 360;
  const shotY = 120;
  for (const node of orderedShots) {
    if (!node.frameId && !node.locked) {
      node.x = shotX;
      node.y = shotY;
    }
    shotX += node.width + 48;
  }
  if (film && !film.frameId && !film.locked) {
    film.x = shotX;
    film.y = shotY;
  }

  // Below main spine: non-framed plugin nodes (notes, AI gen, drafts, compare, etc.)
  let extraX = 360;
  let extraY = Math.max(440, assetY + 32);
  let rowMaxH = 0;
  for (const node of extras) {
    if (node.locked) continue;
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
