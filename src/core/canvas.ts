import { addShot, defaultShot } from './index.ts';
import type { Asset, Shot, VideoProject } from '../shared/types.ts';
import {
  CANVAS_NODE_TYPES,
  CANVAS_SEQUENCE_NODE_ID,
  type CanvasDocumentV1,
  type CanvasEdgeRecord,
  type CanvasFrameRecord,
  type CanvasNodeRecord,
  type CanvasPortKind,
} from '../shared/canvas-types.ts';
import type { StudioLocale } from '../shared/localization.ts';
import { assertProductionOperation, assetOrigin, productionMode, usesVideoVisual } from './production-policy.ts';

const SHOT_X = 360;
const SHOT_Y = 120;
const SHOT_STEP = 316;
const ASSET_GAP = 300;
const ASSET_Y = 80;

function makeId(prefix: string): string {
  const unique = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}-${unique}`;
}

function assetNodeType(kind: Asset['kind']): string {
  if (kind === 'image') return CANVAS_NODE_TYPES.assetImage;
  if (kind === 'audio') return CANVAS_NODE_TYPES.assetAudio;
  if (kind === 'video') return CANVAS_NODE_TYPES.assetVideo;
  return CANVAS_NODE_TYPES.assetText;
}

function assetDefaultSize(kind: Asset['kind']): { width: number; height: number } {
  if (kind === 'image') return { width: 224, height: 176 };
  if (kind === 'video') return { width: 224, height: 168 };
  if (kind === 'audio') return { width: 224, height: 126 };
  return { width: 224, height: 148 };
}

function edgeId(fromNode: string, fromPort: string, toNode: string, toPort: string): string {
  return `e:${fromNode}:${fromPort}->${toNode}:${toPort}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const validId = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && !['__proto__', 'constructor', 'prototype'].includes(value) && !value.includes('\0');
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const validBounds = (r: Record<string, unknown>) => finite(r.x) && finite(r.y) && finite(r.width) && r.width > 0 && finite(r.height) && r.height > 0;
const validNode = (r: unknown): r is CanvasNodeRecord => isPlainRecord(r) && validId(r.id) && validId(r.type) && validBounds(r) && isPlainRecord(r.data) && (r.frameId === undefined || validId(r.frameId)) && (r.refId === undefined || validId(r.refId)) && (r.zIndex === undefined || finite(r.zIndex)) && [r.locked, r.collapsed].every(v => v === undefined || typeof v === 'boolean');
const validEdge = (r: unknown): r is CanvasEdgeRecord => isPlainRecord(r) && [r.id, r.fromNode, r.toNode, r.fromPort, r.toPort].every(validId) && typeof r.kind === 'string' && ['shot', 'image', 'video', 'audio', 'text', 'prompt', 'depth', 'any'].includes(r.kind) && (r.role === undefined || typeof r.role === 'string' && ['asset', 'reference', 'first_frame', 'last_frame', 'sequence', 'data'].includes(r.role));
const validFrame = (r: unknown): r is CanvasFrameRecord => isPlainRecord(r) && validId(r.id) && typeof r.title === 'string' && validBounds(r) && (r.color === undefined || typeof r.color === 'string' && ['neutral', 'blue', 'violet', 'amber', 'green', 'rose'].includes(r.color)) && (r.collapsed === undefined || typeof r.collapsed === 'boolean');
const uniqueIds = (records: readonly {id: string}[]) => new Set(records.map(r => r.id)).size === records.length;

/** Reject malformed canvas writes before they can poison subsequent reads. */
export function assertCanvasDocument(raw: unknown): asserts raw is CanvasDocumentV1 {
  if (!isValidCanvasDoc(raw) || !raw.nodes.every(validNode) || !raw.edges.every(validEdge) || !raw.frames.every(validFrame) || !uniqueIds([...raw.nodes, ...raw.frames]) || !uniqueIds(raw.edges) || raw.sequenceNodeId !== CANVAS_SEQUENCE_NODE_ID) throw new Error('画布数据格式无效');
  const nodeIds = new Set(raw.nodes.map(n => n.id));
  const frameIds = new Set(raw.frames.map(f => f.id));
  if (raw.nodes.some(n => n.frameId && !frameIds.has(n.frameId)) || raw.edges.some(e => !nodeIds.has(e.fromNode) || !nodeIds.has(e.toNode) || e.fromNode === e.toNode)) throw new Error('画布包含无效节点或连线引用');
  if (raw.viewport !== undefined && (!isPlainRecord(raw.viewport) || !finite(raw.viewport.x) || !finite(raw.viewport.y) || !finite(raw.viewport.zoom) || raw.viewport.zoom <= 0)) throw new Error('画布视口无效');
}

/** Strict port compatibility check used for wire snapping, DAG checks and drop-wire-to-create. */
export function isPortCompatible(fromKind: CanvasPortKind, toKind: CanvasPortKind): boolean {
  if (fromKind === 'any' || toKind === 'any') return true;
  if (fromKind === toKind) return true;
  // Text and prompt interchange cleanly for AI generation nodes.
  if ((fromKind === 'text' && toKind === 'prompt') || (fromKind === 'prompt' && toKind === 'text')) return true;
  // Rendered depth maps and shots can serve as image references downstream.
  if ((fromKind === 'depth' || fromKind === 'shot') && toKind === 'image') return true;
  return false;
}

/** Returns true if adding `fromNode -> toNode` would create a cycle in `edges`. */
export function hasCycle(edges: readonly CanvasEdgeRecord[], fromNode: string, toNode: string): boolean {
  if (fromNode === toNode) return true;
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    const list = adjacency.get(edge.fromNode);
    if (list) list.push(edge.toNode);
    else adjacency.set(edge.fromNode, [edge.toNode]);
  }
  const stack = [toNode];
  const visited = new Set<string>();
  while (stack.length) {
    const current = stack.pop()!;
    if (current === fromNode) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const next of adjacency.get(current) ?? []) {
      if (!visited.has(next)) stack.push(next);
    }
  }
  return false;
}

/** Resolve only project-backed outputs. A candidate/task identifier is never an asset. */
export function resolveCanvasOutputAsset(project: VideoProject, node: CanvasNodeRecord, assets?: ReadonlyMap<string, Asset>): Asset | undefined {
  const aiKinds: Record<string, Asset['kind']> = {
    [CANVAS_NODE_TYPES.aiImageGen]: 'image', [CANVAS_NODE_TYPES.aiVideoGen]: 'video',
    [CANVAS_NODE_TYPES.aiLipSync]: 'video', [CANVAS_NODE_TYPES.aiAudioGen]: 'audio',
  };
  const kind = aiKinds[node.type];
  const id = kind && Object.hasOwn(node.data, 'outputAssetId') ? node.data.outputAssetId : node.refId ?? node.id;
  if (typeof id !== 'string' || !id) return undefined;
  const asset = assets ? assets.get(id) : project.assets.find(a => a.id === id);
  if (!asset) return undefined;
  if (!kind) return node.id === asset.id && node.type === assetNodeType(asset.kind) ? asset : undefined;
  if (asset.kind !== kind) return undefined;
  if (kind === 'audio') return asset.provenance?.usage !== 'reference_only' ? asset : undefined;
  const taskId = asset.generation?.taskId;
  const applications = project.extensions.mediaApplications;
  const receipt = taskId && isPlainRecord(applications) && Object.hasOwn(applications, taskId) ? applications[taskId] : undefined;
  return assetOrigin(asset) === 'model_generation' && isPlainRecord(receipt) && Array.isArray(receipt.assetIds) && receipt.assetIds.includes(asset.id) ? asset : undefined;
}

type BindingRole = 'asset' | 'reference' | 'audio' | 'video';
interface ShotBinding { shotId: string; assetId: string; role: BindingRole }
function bindingKey(binding: ShotBinding): string { return JSON.stringify([binding.shotId, binding.assetId, binding.role]); }
function bindingRole(asset: Asset): BindingRole { return asset.kind === 'audio' || asset.kind === 'video' ? asset.kind : 'asset'; }
function isShotAsset(asset: Asset | undefined): boolean { return asset?.kind === 'image' || asset?.kind === 'text'; }
function projectBindingEdges(project: VideoProject, assets = new Map(project.assets.map(a => [a.id, a]))): CanvasEdgeRecord[] {
  const edges = new Map<string, CanvasEdgeRecord>();
  const add = (shotId: string, assetId: string, role: BindingRole) => {
    const asset = assets.get(assetId);
    if (!asset) return;
    const fromPort = `${asset.kind}-out`;
    const toPort = role === 'reference' && asset.kind === 'image' ? 'reference-in' : `${asset.kind}-in`;
    const id = edgeId(assetId, fromPort, shotId, role === 'reference' ? 'reference-in' : toPort);
    edges.set(id, { id, fromNode: assetId, fromPort, toNode: shotId, toPort, kind: asset.kind, role: role === 'reference' ? 'reference' : 'asset' });
  };
  for (const shot of project.shots) {
    for (const id of shot.assetIds) if (isShotAsset(assets.get(id))) add(shot.id, id, 'asset');
    for (const id of shot.referenceIds) add(shot.id, id, 'reference');
  }
  for (const clip of project.audioClips ?? []) if (clip.shotId) add(clip.shotId, clip.assetId, 'audio');
  for (const clip of project.videoClips ?? []) add(clip.shotId, clip.assetId, 'video');
  return [...edges.values()];
}

function resolveShotBinding(project: VideoProject, nodes: Map<string, CanvasNodeRecord>, edge: CanvasEdgeRecord, assets: ReadonlyMap<string, Asset>, shotIds: ReadonlySet<string>): ShotBinding | undefined {
  const node = nodes.get(edge.fromNode);
  if (!node || !shotIds.has(edge.toNode)) return undefined;
  const asset = resolveCanvasOutputAsset(project, node, assets);
  if (!asset || asset.kind !== edge.kind || ![`${asset.kind}-out`, 'out', 'ref'].includes(edge.fromPort)) return undefined;
  const reference = edge.role === 'reference' || ['reference', 'reference-in'].includes(edge.toPort);
  if (reference && ['reference','reference-in',`${asset.kind}-in`].includes(edge.toPort)) return {shotId: edge.toNode, assetId: asset.id, role: 'reference'};
  if (edge.role !== 'asset' && !(edge.kind === 'text' && edge.toPort === 'text-in') && edge.toPort !== 'asset') return undefined;
  if (![`${asset.kind}-in`, 'asset'].includes(edge.toPort)) return undefined;
  return {shotId: edge.toNode, assetId: asset.id, role: bindingRole(asset)};
}

function projectBindingKeys(project: VideoProject, assets: ReadonlyMap<string, Asset>): Set<string> {
  const keys = new Set<string>();
  const add = (shotId: string, assetId: string, role: BindingRole) => keys.add(bindingKey({shotId, assetId, role}));
  for (const shot of project.shots) {
    // Older projects may reference media as scene assets without scheduling playback.
    for (const assetId of shot.assetIds) if (isShotAsset(assets.get(assetId))) add(shot.id, assetId, 'asset');
    for (const assetId of shot.referenceIds) add(shot.id, assetId, 'reference');
  }
  for (const clip of project.audioClips ?? []) if (clip.shotId) add(clip.shotId, clip.assetId, 'audio');
  for (const clip of project.videoClips ?? []) add(clip.shotId, clip.assetId, 'video');
  return keys;
}

/** Synthesize a deterministic CanvasDocumentV1 from legacy project shots, assets and graph fields. */
export function synthesizeCanvasDocument(project: VideoProject): CanvasDocumentV1 {
  const nodes: CanvasNodeRecord[] = [];
  const edges: CanvasEdgeRecord[] = [];
  const positions = project.graph?.positions ?? {};
  const minShotX = project.shots.length
    ? Math.min(SHOT_X, ...project.shots.map(s => positions[s.id]?.[0] ?? SHOT_X))
    : SHOT_X;
  const assetX = minShotX - ASSET_GAP;
  let assetY = ASSET_Y;

  for (const asset of project.assets) {
    const size = assetDefaultSize(asset.kind);
    const pos = positions[asset.id] ?? [assetX, assetY];
    nodes.push({
      id: asset.id,
      type: assetNodeType(asset.kind),
      x: Math.round(pos[0]),
      y: Math.round(pos[1]),
      width: size.width,
      height: size.height,
      refId: asset.id,
      data: {},
    });
    assetY += size.height + 24;
  }

  project.shots.forEach((shot, index) => {
    const orderIdx = project.shotOrder.indexOf(shot.id);
    const slot = orderIdx >= 0 ? orderIdx : index;
    const pos = positions[shot.id] ?? [SHOT_X + slot * SHOT_STEP, SHOT_Y];
    nodes.push({
      id: shot.id,
      type: CANVAS_NODE_TYPES.shot,
      x: Math.round(pos[0]),
      y: Math.round(pos[1]),
      width: 268,
      height: 248,
      refId: shot.id,
      data: {},
    });
  });

  const filmPos = positions[CANVAS_SEQUENCE_NODE_ID] ?? [SHOT_X + project.shots.length * SHOT_STEP, SHOT_Y];
  nodes.push({
    id: CANVAS_SEQUENCE_NODE_ID,
    type: CANVAS_NODE_TYPES.filmOutput,
    x: Math.round(filmPos[0]),
    y: Math.round(filmPos[1]),
    width: 236,
    height: 196,
    data: {},
  });

  edges.push(...projectBindingEdges(project));

  // Shot sequence chain edges
  const rawEdges = Array.isArray(project.extensions?.graphEdges)
    ? (project.extensions.graphEdges as { from?: unknown; to?: unknown }[])
    : null;
  if (rawEdges) {
    const validIds = new Set([...project.shots.map(s => s.id), CANVAS_SEQUENCE_NODE_ID]);
    for (const e of rawEdges) {
      if (typeof e?.from !== 'string' || typeof e?.to !== 'string') continue;
      if (!validIds.has(e.from) || !validIds.has(e.to)) continue;
      edges.push({
        id: edgeId(e.from, 'seq-out', e.to, 'seq-in'),
        fromNode: e.from,
        fromPort: 'seq-out',
        toNode: e.to,
        toPort: 'seq-in',
        kind: 'shot',
        role: 'sequence',
      });
    }
  } else {
    for (let i = 0; i < project.shotOrder.length; i++) {
      const from = project.shotOrder[i]!;
      const to = project.shotOrder[i + 1] ?? CANVAS_SEQUENCE_NODE_ID;
      edges.push({
        id: edgeId(from, 'seq-out', to, 'seq-in'),
        fromNode: from,
        fromPort: 'seq-out',
        toNode: to,
        toPort: 'seq-in',
        kind: 'shot',
        role: 'sequence',
      });
    }
  }

  const frames: CanvasFrameRecord[] = (project.graph?.groups ?? []).map((group, idx) => ({
    id: group.id || `frame-${idx}`,
    title: group.title || 'Frame',
    x: Math.round(group.bounds[0]),
    y: Math.round(group.bounds[1]),
    width: Math.max(200, Math.round(group.bounds[2])),
    height: Math.max(140, Math.round(group.bounds[3])),
    color: 'neutral',
  }));

  return {
    version: 1,
    nodes,
    edges,
    frames,
    sequenceNodeId: CANVAS_SEQUENCE_NODE_ID,
  };
}

function isValidCanvasDoc(raw: unknown): raw is CanvasDocumentV1 {
  if (!isPlainRecord(raw)) return false;
  return (
    raw.version === 1 &&
    Array.isArray(raw.nodes) &&
    Array.isArray(raw.edges) &&
    Array.isArray(raw.frames) &&
    typeof raw.sequenceNodeId === 'string'
  );
}

/** Read and validate the project's canvas document, synthesizing one transparently for legacy projects. */
export function readCanvasDocument(project: VideoProject): CanvasDocumentV1 {
  const raw = project.extensions?.canvas;
  if (!isValidCanvasDoc(raw)) return synthesizeCanvasDocument(project);
  const canvas = structuredClone(raw);
  const ids = new Set<string>();
  canvas.nodes = canvas.nodes.filter(n => validNode(n) && !ids.has(n.id) && !!ids.add(n.id));
  canvas.frames = canvas.frames.filter(f => validFrame(f) && !ids.has(f.id) && !!ids.add(f.id));
  const frameIds = new Set(canvas.frames.map(f => f.id));
  const nodeIds = new Set(canvas.nodes.map(n => n.id));
  const edgeIds = new Set<string>();
  canvas.nodes = canvas.nodes.map(n => n.frameId && !frameIds.has(n.frameId) ? {...n, frameId: undefined} : n);
  canvas.edges = canvas.edges.filter(e => validEdge(e) && nodeIds.has(e.fromNode) && nodeIds.has(e.toNode) && e.fromNode !== e.toNode && !edgeIds.has(e.id) && !!edgeIds.add(e.id));
  canvas.sequenceNodeId = CANVAS_SEQUENCE_NODE_ID;
  if (canvas.viewport && (!finite(canvas.viewport.x) || !finite(canvas.viewport.y) || !finite(canvas.viewport.zoom) || canvas.viewport.zoom <= 0)) delete canvas.viewport;
  return canvas;
}

/**
 * Reconcile a persisted canvas document with the current shots & assets so external
 * edits (e.g. DSH chat tools or AssetsPanel imports) appear automatically while
 * preserving all custom plugin nodes, drafts, frames, comments, and edges.
 */
export function reconcileCanvasWithProject(project: VideoProject): CanvasDocumentV1 {
  const hasStored = isValidCanvasDoc(project.extensions?.canvas);
  const canvas = readCanvasDocument(project);
  if (!hasStored) return canvas;

  const shotIds = new Set(project.shots.map(s => s.id));
  const assetIds = new Set(project.assets.map(a => a.id));
  const projectedTypes = new Set<string>([
    CANVAS_NODE_TYPES.shot,
    CANVAS_NODE_TYPES.assetImage,
    CANVAS_NODE_TYPES.assetText,
    CANVAS_NODE_TYPES.assetAudio,
    CANVAS_NODE_TYPES.assetVideo,
  ]);

  // Recover canonical backing identities from malformed earlier canvas records.
  const canonicalTypes = new Map(project.assets.map(a => [a.id, assetNodeType(a.kind)]));
  for (const shot of project.shots) canonicalTypes.set(shot.id, CANVAS_NODE_TYPES.shot);
  canonicalTypes.set(CANVAS_SEQUENCE_NODE_ID, CANVAS_NODE_TYPES.filmOutput);
  canvas.nodes = canvas.nodes.map(node => {
    const type = canonicalTypes.get(node.id);
    return type ? {...node, type, refId: node.id === CANVAS_SEQUENCE_NODE_ID ? undefined : node.id} : node;
  });

  // Drop projected nodes whose backing shot/asset no longer exists
  canvas.nodes = canvas.nodes.filter(node => {
    if (node.type === CANVAS_NODE_TYPES.shot) return shotIds.has(node.id);
    if (
      node.type === CANVAS_NODE_TYPES.assetImage ||
      node.type === CANVAS_NODE_TYPES.assetText ||
      node.type === CANVAS_NODE_TYPES.assetAudio ||
      node.type === CANVAS_NODE_TYPES.assetVideo
    ) {
      return assetIds.has(node.id);
    }
    if (node.type === CANVAS_NODE_TYPES.filmOutput) return node.id === CANVAS_SEQUENCE_NODE_ID;
    return true;
  });

  const nodeById = new Map(canvas.nodes.map(n => [n.id, n]));

  // Add missing asset nodes
  let maxAssetY = ASSET_Y;
  const minShotX = project.shots.length
    ? Math.min(SHOT_X, ...canvas.nodes.filter(n => n.type === CANVAS_NODE_TYPES.shot).map(n => n.x))
    : SHOT_X;
  for (const node of canvas.nodes) {
    if (projectedTypes.has(node.type) && node.type.startsWith('asset/')) {
      maxAssetY = Math.max(maxAssetY, node.y + node.height + 24);
    }
  }
  for (const asset of project.assets) {
    if (nodeById.has(asset.id)) continue;
    const size = assetDefaultSize(asset.kind);
    const pos = project.graph?.positions?.[asset.id] ?? [minShotX - ASSET_GAP, maxAssetY];
    const created: CanvasNodeRecord = {
      id: asset.id,
      type: assetNodeType(asset.kind),
      x: Math.round(pos[0]),
      y: Math.round(pos[1]),
      width: size.width,
      height: size.height,
      refId: asset.id,
      data: {},
    };
    canvas.nodes.push(created);
    nodeById.set(created.id, created);
    maxAssetY += size.height + 24;
  }

  // Add missing shot nodes
  let rightMostShotX = SHOT_X;
  for (const node of canvas.nodes) {
    if (node.type === CANVAS_NODE_TYPES.shot) rightMostShotX = Math.max(rightMostShotX, node.x + SHOT_STEP);
  }
  for (const shot of project.shots) {
    if (nodeById.has(shot.id)) continue;
    const pos = project.graph?.positions?.[shot.id] ?? [rightMostShotX, SHOT_Y];
    const created: CanvasNodeRecord = {
      id: shot.id,
      type: CANVAS_NODE_TYPES.shot,
      x: Math.round(pos[0]),
      y: Math.round(pos[1]),
      width: 268,
      height: 248,
      refId: shot.id,
      data: {},
    };
    canvas.nodes.push(created);
    nodeById.set(created.id, created);
    rightMostShotX += SHOT_STEP;
  }

  // Ensure film output node exists
  if (!nodeById.has(canvas.sequenceNodeId)) {
    const pos = project.graph?.positions?.[canvas.sequenceNodeId] ?? [rightMostShotX, SHOT_Y];
    const output: CanvasNodeRecord = {
      id: canvas.sequenceNodeId,
      type: CANVAS_NODE_TYPES.filmOutput,
      x: Math.round(pos[0]),
      y: Math.round(pos[1]),
      width: 236,
      height: 196,
      data: {},
    };
    canvas.nodes.push(output);
    nodeById.set(output.id, output);
  }

  // Prune dangling edges
  canvas.edges = canvas.edges.filter(edge => nodeById.has(edge.fromNode) && nodeById.has(edge.toNode));

  // The legacy main chain is authoritative even when the canvas was saved before
  // an external timeline edit. Retain other plugin edges and spatial metadata.
  const sequence = synthesizeCanvasDocument(project).edges.filter(e => e.role === 'sequence');
  canvas.edges = [...canvas.edges.filter(e => e.role !== 'sequence'), ...sequence];

  // Keep explicit AI and asset aliases for actual bindings; project edits remain authoritative.
  const assets = new Map(project.assets.map(asset => [asset.id, asset]));
  const actual = projectBindingKeys(project, assets);
  const represented = new Set<string>();
  const shadowedVideoEdges = new Set<string>();
  canvas.edges = canvas.edges.flatMap(edge => {
    const binding = resolveShotBinding(project, nodeById, edge, assets, shotIds);
    if (!binding) return [edge];
    const key = bindingKey(binding);
    if (!actual.has(key)) return [];
    represented.add(key);
    // A pending AI wire and an adopted clip can project two wires for a single video input.
    if (binding.role === 'video' && edge.fromNode !== binding.assetId) {
      shadowedVideoEdges.add(edgeId(binding.assetId, 'video-out', binding.shotId, 'video-in'));
    }
    return [{...edge, fromPort: ['out', 'ref'].includes(edge.fromPort) ? `${edge.kind}-out` : edge.fromPort,
      toPort: binding.role === 'reference' && edge.kind === 'image' ? 'reference-in' : ['asset','reference'].includes(edge.toPort) ? `${edge.kind}-in` : edge.toPort}];
  });
  canvas.edges = canvas.edges.filter(edge => !(edge.role === 'asset' && edge.kind === 'video' &&
    edge.id === edgeId(edge.fromNode, 'video-out', edge.toNode, 'video-in') && shadowedVideoEdges.has(edge.id)));
  const edgeIds = new Set(canvas.edges.map(edge => edge.id));
  for (const edge of projectBindingEdges(project, assets)) {
    const binding = resolveShotBinding(project, nodeById, edge, assets, shotIds);
    if (!binding || represented.has(bindingKey(binding))) continue;
    if (!edgeIds.has(edge.id)) { canvas.edges.push(edge); edgeIds.add(edge.id); }
    represented.add(bindingKey(binding));
  }
  return canvas;
}

function deriveShotSequence(shotIds: Set<string>, edges: readonly CanvasEdgeRecord[]): { order: string[]; graphEdges: { from: string; to: string }[] } {
  const sequenceEdges = edges.filter(
    e => e.role === 'sequence' && shotIds.has(e.fromNode) && (shotIds.has(e.toNode) || e.toNode === CANVAS_SEQUENCE_NODE_ID),
  );
  const graphEdges = sequenceEdges.map(e => ({ from: e.fromNode, to: e.toNode }));
  const incoming = new Set(sequenceEdges.map(e => e.toNode));
  const starts = [...shotIds].filter(id => !incoming.has(id));
  if (starts.length !== 1) return { order: [], graphEdges };
  const order: string[] = [];
  const visited = new Set<string>();
  let current: string | undefined = starts[0];
  while (current && shotIds.has(current) && !visited.has(current)) {
    visited.add(current);
    order.push(current);
    const outgoing = sequenceEdges.filter(e => e.fromNode === current);
    if (outgoing.length !== 1) break;
    current = outgoing[0]!.toNode;
  }
  return { order, graphEdges };
}

/**
 * Commit a CanvasDocumentV1 back into a VideoProject without breaking Schema v3
 * invariants. Non-shot plugin nodes (drafts, AI gen, notes, frames, compare,
 * subgraphs) coexist freely without invalidating `validateGraph(project)`.
 */
export function applyCanvasToProject(
  project: VideoProject,
  canvas: CanvasDocumentV1,
  options: { syncSequence?: boolean; syncBindings?: boolean } = {},
): VideoProject {
  assertCanvasDocument(canvas);
  const syncSequence = options.syncSequence ?? true;
  const syncBindings = options.syncBindings ?? true;
  const next = structuredClone(project);
  const shotIds = new Set(next.shots.map(s => s.id));
  const assetIds = new Set(next.assets.map(a => a.id));

  // Mirror legacy graph.positions & graph.groups for backward compatibility
  const positions: Record<string, [number, number]> = {};
  for (const node of canvas.nodes) {
    if (shotIds.has(node.id) || assetIds.has(node.id) || node.id === CANVAS_SEQUENCE_NODE_ID) {
      positions[node.id] = [Math.round(node.x), Math.round(node.y)];
    }
  }
  const groups = canvas.frames.map(frame => ({
    id: frame.id,
    title: frame.title,
    bounds: [Math.round(frame.x), Math.round(frame.y), Math.round(frame.width), Math.round(frame.height)] as [number, number, number, number],
  }));
  next.graph = { positions, groups };

  if (syncBindings) {
    const assets = new Map(next.assets.map(asset => [asset.id, asset]));
    const shots = new Map(next.shots.map(shot => [shot.id, shot]));
    const actual = projectBindingKeys(next, assets);
    const bindings = (doc: CanvasDocumentV1) => {
      const nodes = new Map(doc.nodes.map(n => [n.id, n]));
      const result = new Map<string, ShotBinding>();
      for (const edge of doc.edges) {
        const binding = resolveShotBinding(project, nodes, edge, assets, shotIds);
        if (binding) result.set(bindingKey(binding), binding);
      }
      return result;
    };
    const previous = bindings(reconcileCanvasWithProject(project));
    const desired = bindings(canvas);
    for (const [key, binding] of previous) {
      if (desired.has(key) || !actual.has(key)) continue;
      const shot = shots.get(binding.shotId)!;
      if (binding.role === 'reference') shot.referenceIds = shot.referenceIds.filter(id => id !== binding.assetId);
      if (binding.role === 'asset') shot.assetIds = shot.assetIds.filter(id => id !== binding.assetId);
      if (binding.role === 'audio') next.audioClips = next.audioClips?.filter(c => c.shotId !== shot.id || c.assetId !== binding.assetId);
      if (binding.role === 'video') next.videoClips = next.videoClips?.filter(c => c.shotId !== shot.id || c.assetId !== binding.assetId);
    }
    for (const [key, binding] of desired) {
      if (actual.has(key)) continue;
      const shot = shots.get(binding.shotId)!;
      const asset = assets.get(binding.assetId)!;
      if (binding.role === 'reference') {
        if (asset.kind !== 'image') throw new Error('镜头参考端口仅支持图片');
        shot.referenceIds.push(asset.id);
        continue;
      }
      if (asset.provenance?.usage === 'reference_only') throw new Error('参考专用资产不能进入成片素材或轨道');
      if (asset.kind === 'image' && assetOrigin(asset) === 'model_generation') assertProductionOperation(next, 'image', [shot.id]);
      if (binding.role === 'asset') { shot.assetIds.push(asset.id); continue; }
      if (!asset.path || !Number.isFinite(asset.duration) || asset.duration! <= 0) throw new Error('媒体素材缺少有效文件或时长');
      if (binding.role === 'audio') {
        const seconds = shot.durationFrames * next.target.fps.den / next.target.fps.num;
        next.audioClips = [...(next.audioClips ?? []), {id: makeId('canvas-audio'), assetId: asset.id, shotId: shot.id, role: 'sfx', startSeconds: 0, trimStart: 0, trimEnd: Math.min(asset.duration!, seconds), volume: 1, fadeIn: 0, fadeOut: 0}];
        next.target.audioMode = 'mixed';
      } else {
        assertProductionOperation(next, 'video', [shot.id]);
        const origin = assetOrigin(asset);
        if (origin === 'code_render') {
          if (productionMode(next) !== 'hybrid') throw new Error('代码渲染视频需要混合制作许可');
          assertProductionOperation(next, 'code', [shot.id]);
        } else if (origin !== 'model_generation' && !next.productionPolicy?.allowImportedVideo) throw new Error('当前制作许可不允许导入视频进入成片');
        if (next.videoClips?.some(c => c.shotId === shot.id)) throw new Error('镜头已有视频片段，请先解除其连线');
        if (shot.visual?.kind !== 'hybrid') shot.visual = {kind: origin === 'model_generation' ? 'model_video' : 'imported_video'};
        next.videoClips = [...(next.videoClips ?? []), {id: makeId('canvas-video'), assetId: asset.id, shotId: shot.id, trimStart: 0, trimEnd: asset.duration, speed: 1, fit: 'cover', audio: 'mute'}];
      }
    }
  }
  if (syncSequence) {
    const { order, graphEdges } = deriveShotSequence(shotIds, canvas.edges);
    next.shotOrder = order;
    next.extensions = { ...next.extensions, graphEdges };
  }

  next.extensions = { ...next.extensions, canvas: structuredClone(canvas) };
  next.revision = project.revision + 1;
  next.updatedAt = new Date().toISOString();
  return next;
}

/** Promote an off-sequence `storyboard/draft-shot` canvas node into the main cut. */
export function promoteDraftShotToSequence(
  project: VideoProject,
  draftNodeId: string,
  locale: StudioLocale = 'zh',
): VideoProject {
  const canvas = reconcileCanvasWithProject(project);
  const draft = canvas.nodes.find(n => n.id === draftNodeId && n.type === CANVAS_NODE_TYPES.draftShot);
  if (!draft) throw new Error('找不到备选镜头草稿节点');

  const fps = project.target.fps;
  const stored = isPlainRecord(draft.data.sourceShot) ? draft.data.sourceShot as unknown as Shot : undefined;
  const restore = stored && stored.id === draft.data.sourceShotId && validId(stored.id) && !canvas.nodes.some(n => n.id === stored.id) && !canvas.frames.some(f => f.id === stored.id);
  const shot: Shot = restore ? structuredClone(stored) : defaultShot(project.shots.length, fps, locale);
  const mode = productionMode(project);
  const baseMode = mode === 'hybrid' ? project.productionPolicy?.baseMode : mode;
  const permitted = (operation: 'code' | 'video') => baseMode === (operation === 'code' ? 'code_animation' : 'model_video') || mode === 'hybrid' && project.productionPolicy?.hybridGrants?.some(g => g.shotIds.includes(shot.id) && g.operations.includes(operation));
  if (!restore || mode !== 'hybrid' || !shot.visual || shot.visual.kind === 'unresolved' || (shot.visual.kind === 'code' || shot.visual.kind === 'hybrid') && !permitted('code') || usesVideoVisual(shot) && !permitted('video')) {
    shot.visual = {kind: baseMode === 'code_animation' ? 'code' : baseMode === 'model_video' ? 'model_video' : 'unresolved'};
  }
  const validAssets = new Set(project.assets.map(a => a.id));
  shot.assetIds = shot.assetIds.filter(id => validAssets.has(id));
  shot.referenceIds = shot.referenceIds.filter(id => validAssets.has(id));
  if (typeof draft.data.title === 'string' && draft.data.title.trim()) shot.title = draft.data.title.trim();
  if (typeof draft.data.intent === 'string') shot.intent = draft.data.intent;
  if (typeof draft.data.text === 'string') shot.params.text = draft.data.text;
  if (typeof draft.data.subtitle === 'string') shot.params.subtitle = draft.data.subtitle;
  if (typeof draft.data.durationSeconds === 'number' && Number.isFinite(draft.data.durationSeconds) && draft.data.durationSeconds > 0) {
    shot.durationFrames = Math.max(1, Math.round(draft.data.durationSeconds * (fps.num / fps.den)));
  }

  let next = addShot(project, shot, project.shotOrder.at(-1), locale);
  if (restore) {
    const clips = draft.data.sourceClips as Pick<VideoProject, 'audioClips' | 'videoClips' | 'subtitles'> | undefined;
    next.audioClips = [...(next.audioClips ?? []), ...(clips?.audioClips ?? []).filter(c => c.shotId === shot.id && validAssets.has(c.assetId))];
    const videoClips = (clips?.videoClips ?? []).filter(c => c.shotId === shot.id && validAssets.has(c.assetId));
    const videoAsset = project.assets.find(a => a.id === videoClips[0]?.assetId);
    const origin = videoAsset ? assetOrigin(videoAsset) : undefined;
    if (!usesVideoVisual(shot) || origin === 'model_generation' || origin !== undefined && origin !== 'code_render' && project.productionPolicy?.allowImportedVideo || origin === 'code_render' && mode === 'hybrid' && permitted('code')) {
      next.videoClips = [...(next.videoClips ?? []), ...videoClips];
      if (usesVideoVisual(shot) && videoAsset && shot.visual?.kind !== 'hybrid') shot.visual = {kind: origin === 'model_generation' ? 'model_video' : 'imported_video'};
      next.shots.find(s => s.id === shot.id)!.visual = shot.visual;
    }
    next.subtitles = [...(next.subtitles ?? []), ...(clips?.subtitles ?? []).filter(c => c.shotId === shot.id)];
  }
  const updatedCanvas = reconcileCanvasWithProject(next);
  // Position new shot node where draft was and remove draft node
  updatedCanvas.nodes = updatedCanvas.nodes
    .filter(n => n.id !== draftNodeId)
    .map(n => (n.id === shot.id ? { ...n, x: draft.x, y: draft.y, frameId: draft.frameId } : n));
  // Re-wire sequence cleanly including new shot
  updatedCanvas.edges = updatedCanvas.edges
    .filter(e => e.fromNode !== draftNodeId && e.toNode !== draftNodeId)
    .filter(e => e.role !== 'sequence');
  for (let i = 0; i < next.shotOrder.length; i++) {
    const from = next.shotOrder[i]!;
    const to = next.shotOrder[i + 1] ?? CANVAS_SEQUENCE_NODE_ID;
    updatedCanvas.edges.push({
      id: edgeId(from, 'seq-out', to, 'seq-in'),
      fromNode: from,
      fromPort: 'seq-out',
      toNode: to,
      toPort: 'seq-in',
      kind: 'shot',
      role: 'sequence',
    });
  }
  next.extensions = { ...next.extensions, graphEdges: next.shotOrder.map((from,i) => ({from,to:next.shotOrder[i+1] ?? CANVAS_SEQUENCE_NODE_ID})), canvas: updatedCanvas };
  next.graph.positions[shot.id] = [Math.round(draft.x), Math.round(draft.y)];
  return next;
}

/** Move a shot out of the active cut sequence into an editable draft-shot node on the canvas. */
export function demoteShotToDraftNode(project: VideoProject, shotId: string): VideoProject {
  const shot = project.shots.find(s => s.id === shotId);
  if (!shot) throw new Error(`找不到镜头：${shotId}`);
  const canvas = reconcileCanvasWithProject(project);
  const sourceNode = canvas.nodes.find(n => n.id === shotId);
  const fps = project.target.fps.num / project.target.fps.den;

  const draftId = makeId('draft');
  const draftNode: CanvasNodeRecord = {
    id: draftId,
    type: CANVAS_NODE_TYPES.draftShot,
    x: sourceNode ? sourceNode.x : SHOT_X,
    y: sourceNode ? sourceNode.y + 300 : SHOT_Y + 300,
    width: 248,
    height: 184,
    frameId: sourceNode?.frameId,
    data: {
      title: shot.title,
      intent: shot.intent,
      text: shot.params.text,
      subtitle: shot.params.subtitle,
      durationSeconds: shot.durationFrames / fps,
      background: shot.params.background,
      accent: shot.params.accent,
      sourceShotId: shot.id,
      sourceShot: structuredClone(shot),
      sourceClips: {audioClips: project.audioClips?.filter(c => c.shotId === shotId) ?? [], videoClips: project.videoClips?.filter(c => c.shotId === shotId) ?? [], subtitles: project.subtitles?.filter(c => c.shotId === shotId) ?? []},
    },
  };

  const remainingOrder = project.shotOrder.filter(id => id !== shotId);
  const next: VideoProject = {
    ...structuredClone(project),
    shots: structuredClone(project.shots.filter(s => s.id !== shotId)),
    shotOrder: remainingOrder,
    subtitles: project.subtitles?.filter(c => c.shotId !== shotId),
    audioClips: project.audioClips?.filter(c => c.shotId !== shotId),
    videoClips: project.videoClips?.filter(c => c.shotId !== shotId),
    revision: project.revision + 1,
    updatedAt: new Date().toISOString(),
  };

  canvas.nodes = [...canvas.nodes.filter(n => n.id !== shotId), draftNode];
  canvas.edges = canvas.edges.filter(e => e.fromNode !== shotId && e.toNode !== shotId && e.role !== 'sequence');
  for (let i = 0; i < remainingOrder.length; i++) {
    const from = remainingOrder[i]!;
    const to = remainingOrder[i + 1] ?? CANVAS_SEQUENCE_NODE_ID;
    canvas.edges.push({
      id: edgeId(from, 'seq-out', to, 'seq-in'),
      fromNode: from,
      fromPort: 'seq-out',
      toNode: to,
      toPort: 'seq-in',
      kind: 'shot',
      role: 'sequence',
    });
  }
  next.extensions = {
    ...next.extensions,
    graphEdges: remainingOrder.map((from, i) => ({ from, to: remainingOrder[i + 1] ?? CANVAS_SEQUENCE_NODE_ID })),
    canvas,
  };
  delete next.graph.positions[shotId];
  return next;
}

/**
 * Returns true when `next` differs from `previous` ONLY in non-render spatial
 * canvas metadata (positions, sizes, frames, notes, viewport, comments, etc.).
 * Layout-only saves collapse undo history and skip redundant preview rebuilds.
 */
export function isLayoutOnlyProjectDiff(previous: VideoProject, next: VideoProject): boolean {
  if (previous.id !== next.id) return false;
  const stripLayout = (p: VideoProject) => {
    const { canvas: _c, graphEdges: _g, ...restExt } = (p.extensions ?? {}) as Record<string, unknown>;
    return {
      schemaVersion: p.schemaVersion,
      title: p.title,
      topic: p.topic,
      targetDuration: p.targetDuration,
      target: p.target,
      assets: p.assets,
      shots: p.shots,
      shotOrder: p.shotOrder,
      audioClips: p.audioClips ?? [],
      videoClips: p.videoClips ?? [],
      audioMix: p.audioMix ?? null,
      subtitles: p.subtitles ?? [],
      productionPolicy: p.productionPolicy ?? null,
      videoStyle: p.videoStyle ?? null,
      graphEdges: p.extensions?.graphEdges ?? null,
      extensions: restExt,
    };
  };
  return JSON.stringify(stripLayout(previous)) === JSON.stringify(stripLayout(next));
}
