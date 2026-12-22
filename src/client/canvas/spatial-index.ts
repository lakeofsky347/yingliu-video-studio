import type { CanvasDocumentV1, CanvasEdgeRecord, CanvasNodeRecord, CanvasPortSpec, CanvasViewport } from '../../shared/canvas-types.ts';

export interface Bounds { minX: number; minY: number; maxX: number; maxY: number }
export type NodeDraft = ReadonlyMap<string, { x: number; y: number; width?: number; height?: number }>;
const CELL = 512;
const MAX_CELLS = 256;

export function nodeBounds(node: { x: number; y: number; width: number; height: number }): Bounds {
  return { minX: node.x, minY: node.y, maxX: node.x + node.width, maxY: node.y + node.height };
}

export function viewportBounds(camera: CanvasViewport, width: number, height: number, margin = 0): Bounds {
  return { minX: -camera.x / camera.zoom - margin, minY: -camera.y / camera.zoom - margin,
    maxX: (width - camera.x) / camera.zoom + margin, maxY: (height - camera.y) / camera.zoom + margin };
}

export function intersects(a: Bounds, b: Bounds): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

function cellKeys(bounds: Bounds): string[] | null {
  const x0 = Math.floor(bounds.minX / CELL), x1 = Math.floor(bounds.maxX / CELL);
  const y0 = Math.floor(bounds.minY / CELL), y1 = Math.floor(bounds.maxY / CELL);
  if (![x0, x1, y0, y1].every(Number.isSafeInteger) || (x1 - x0 + 1) * (y1 - y0 + 1) > MAX_CELLS) return null;
  const keys: string[] = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) keys.push(`${x},${y}`);
  return keys;
}

/** Stable document order, exact rectangle filtering, bounded handling of huge items/queries. */
export class SpatialIndex<T> {
  private readonly cells = new Map<string, number[]>();
  private readonly overflow: number[] = [];
  private readonly entries: { value: T; bounds: Bounds }[];

  constructor(values: readonly T[], getBounds: (value: T) => Bounds) {
    this.entries = values.map(value => ({ value, bounds: getBounds(value) }));
    this.entries.forEach(({ bounds }, index) => {
      const keys = cellKeys(bounds);
      if (!keys) { this.overflow.push(index); return; }
      for (const key of keys) {
        const list = this.cells.get(key) ?? [];
        list.push(index);
        this.cells.set(key, list);
      }
    });
  }

  query(bounds: Bounds): T[] {
    const keys = cellKeys(bounds);
    if (!keys) return this.entries.filter(entry => intersects(entry.bounds, bounds)).map(entry => entry.value);
    const candidates = new Set(this.overflow);
    for (const key of keys) for (const index of this.cells.get(key) ?? []) candidates.add(index);
    return [...candidates].sort((a, b) => a - b).flatMap(index => {
      const entry = this.entries[index]!;
      return intersects(entry.bounds, bounds) ? [entry.value] : [];
    });
  }
}

export function portAnchorWorld(node: CanvasNodeRecord, ports: readonly CanvasPortSpec[], portId: string, direction: 'input' | 'output') {
  const sameDir = ports.filter(p => p.direction === direction);
  const pos = Math.max(0, sameDir.findIndex(p => p.id === portId));
  const total = Math.max(1, sameDir.length);
  const top = 46;
  const bottom = Math.max(top + 20, node.height - 22);
  const y = total === 1 ? Math.min(node.y + 56, node.y + node.height * 0.4) : node.y + top + ((bottom - top) * pos) / (total - 1);
  return { x: direction === 'output' ? node.x + node.width : node.x, y };
}

export function bezierPath(ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax;
  const tension = Math.max(46, Math.min(170, Math.abs(dx) * 0.46 + (dx < 0 ? Math.min(110, Math.abs(by - ay) * 0.4) : 0)));
  const c1x = ax + tension, c2x = bx - tension;
  const midX = 0.125 * ax + 0.375 * c1x + 0.375 * c2x + 0.125 * bx;
  const midY = (ay + by) / 2;
  const angle = Math.atan2(0.75 * (by - ay) + 0.25 * (by - ay), 0.75 * (c2x - c1x) + 0.25 * (bx - ax)) * 180 / Math.PI;
  // A cubic lies inside its control hull; include the hit stroke and midpoint affordance.
  const bounds = { minX: Math.min(ax, bx, c1x, c2x) - 12, minY: Math.min(ay, by) - 12, maxX: Math.max(ax, bx, c1x, c2x) + 12, maxY: Math.max(ay, by) + 12 };
  return { d: `M ${ax} ${ay} C ${c1x} ${ay}, ${c2x} ${by}, ${bx} ${by}`, midX, midY, angle, bounds };
}

export type EdgeGeometry = ReturnType<typeof bezierPath> & { edge: CanvasEdgeRecord };

/** Build once per committed document; transient geometry changes touch only incident edges. */
export class CanvasSpatialIndex {
  readonly nodesById: Map<string, CanvasNodeRecord>;
  readonly incoming = new Map<string, CanvasEdgeRecord[]>();
  readonly outgoing = new Map<string, CanvasEdgeRecord[]>();
  private readonly nodeIndex: SpatialIndex<CanvasNodeRecord>;
  private readonly edgeIndex: SpatialIndex<EdgeGeometry>;
  private readonly nodeOrder: Map<string, number>;
  private readonly edgeOrder: Map<string, number>;

  constructor(doc: CanvasDocumentV1, private readonly ports: ReadonlyMap<string, readonly CanvasPortSpec[]>) {
    this.nodesById = new Map(doc.nodes.map(node => [node.id, node]));
    this.nodeOrder = new Map(doc.nodes.map((node, index) => [node.id, index]));
    this.edgeOrder = new Map(doc.edges.map((edge, index) => [edge.id, index]));
    this.nodeIndex = new SpatialIndex(doc.nodes, nodeBounds);
    const geometry: EdgeGeometry[] = [];
    for (const edge of doc.edges) {
      for (const [map, id] of [[this.incoming, edge.toNode], [this.outgoing, edge.fromNode]] as const) {
        const list = map.get(id) ?? [];
        list.push(edge);
        map.set(id, list);
      }
      const value = this.geometry(edge, this.nodesById);
      if (value) geometry.push(value);
    }
    this.edgeIndex = new SpatialIndex(geometry, entry => entry.bounds);
  }

  private geometry(edge: CanvasEdgeRecord, nodes: ReadonlyMap<string, CanvasNodeRecord>): EdgeGeometry | null {
    const from = nodes.get(edge.fromNode) ?? this.nodesById.get(edge.fromNode);
    const to = nodes.get(edge.toNode) ?? this.nodesById.get(edge.toNode);
    if (!from || !to) return null;
    const a = portAnchorWorld(from, this.ports.get(from.id) ?? [], edge.fromPort, 'output');
    const b = portAnchorWorld(to, this.ports.get(to.id) ?? [], edge.toPort, 'input');
    return { edge, ...bezierPath(a.x, a.y, b.x, b.y) };
  }

  queryNodes(bounds: Bounds) { return this.nodeIndex.query(bounds); }
  queryEdges(bounds: Bounds) { return this.edgeIndex.query(bounds); }

  withDraft(draft: NodeDraft | null) {
    if (!draft?.size) return this;
    const nodes = new Map<string, CanvasNodeRecord>();
    const edges = new Map<string, CanvasEdgeRecord>();
    for (const [id, position] of draft) {
      const original = this.nodesById.get(id);
      if (!original) continue;
      nodes.set(id, { ...original, ...position, width: position.width ?? original.width, height: position.height ?? original.height });
      for (const edge of this.incoming.get(id) ?? []) edges.set(edge.id, edge);
      for (const edge of this.outgoing.get(id) ?? []) edges.set(edge.id, edge);
    }
    const geometry = [...edges.values()].flatMap(edge => { const value = this.geometry(edge, nodes); return value ? [value] : []; });
    const nodeIndex = new SpatialIndex([...nodes.values()], nodeBounds);
    const edgeIndex = new SpatialIndex(geometry, entry => entry.bounds);
    return {
      queryNodes: (bounds: Bounds) => [...this.queryNodes(bounds).filter(node => !nodes.has(node.id)), ...nodeIndex.query(bounds)]
        .sort((a, b) => this.nodeOrder.get(a.id)! - this.nodeOrder.get(b.id)!),
      queryEdges: (bounds: Bounds) => [...this.queryEdges(bounds).filter(value => !edges.has(value.edge.id)), ...edgeIndex.query(bounds)]
        .sort((a, b) => this.edgeOrder.get(a.edge.id)! - this.edgeOrder.get(b.edge.id)!),
    };
  }
}
