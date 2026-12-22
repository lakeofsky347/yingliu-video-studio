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

  // Asset -> Shot edges
  for (const shot of project.shots) {
    for (const aid of shot.assetIds) {
      const asset = project.assets.find(item => item.id === aid);
      if (!asset) continue;
      const kind: CanvasPortKind = asset.kind === 'image' ? 'image' : asset.kind === 'video' ? 'video' : asset.kind === 'audio' ? 'audio' : 'text';
      edges.push({
        id: edgeId(aid, 'out', shot.id, 'asset'),
        fromNode: aid,
        fromPort: 'out',
        toNode: shot.id,
        toPort: 'asset',
        kind,
        role: 'asset',
      });
    }
    for (const rid of shot.referenceIds) {
      const asset = project.assets.find(item => item.id === rid);
      if (!asset) continue;
      const kind: CanvasPortKind = asset.kind === 'image' ? 'image' : asset.kind === 'video' ? 'video' : asset.kind === 'audio' ? 'audio' : 'text';
      edges.push({
        id: edgeId(rid, 'ref', shot.id, 'reference'),
        fromNode: rid,
        fromPort: 'ref',
        toNode: shot.id,
        toPort: 'reference',
        kind,
        role: 'reference',
      });
    }
  }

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
        id: edgeId(e.from, 'next', e.to, 'prev'),
        fromNode: e.from,
        fromPort: 'next',
        toNode: e.to,
        toPort: 'prev',
        kind: 'shot',
        role: 'sequence',
      });
    }
  } else {
    for (let i = 0; i < project.shotOrder.length; i++) {
      const from = project.shotOrder[i]!;
      const to = project.shotOrder[i + 1] ?? CANVAS_SEQUENCE_NODE_ID;
      edges.push({
        id: edgeId(from, 'next', to, 'prev'),
        fromNode: from,
        fromPort: 'next',
        toNode: to,
        toPort: 'prev',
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
  return structuredClone(raw);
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

  // Drop projected nodes whose backing shot/asset no longer exists
  canvas.nodes = canvas.nodes.filter(node => {
    if (node.type === CANVAS_NODE_TYPES.shot) return shotIds.has(node.refId ?? node.id);
    if (
      node.type === CANVAS_NODE_TYPES.assetImage ||
      node.type === CANVAS_NODE_TYPES.assetText ||
      node.type === CANVAS_NODE_TYPES.assetAudio ||
      node.type === CANVAS_NODE_TYPES.assetVideo
    ) {
      return assetIds.has(node.refId ?? node.id);
    }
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

  // Sync projected asset->shot edges from shot.assetIds / referenceIds when added outside canvas
  const existingKeys = new Set(canvas.edges.map(e => `${e.fromNode}\0${e.toNode}\0${e.role ?? ''}`));
  const nonProjectedAssetEdgeFilter = (e: CanvasEdgeRecord) => {
    const from = nodeById.get(e.fromNode);
    const to = nodeById.get(e.toNode);
    if (!from || !to) return false;
    if (to.type === CANVAS_NODE_TYPES.shot && from.type.startsWith('asset/') && (e.role === 'asset' || e.role === 'reference')) {
      const shot = project.shots.find(s => s.id === (to.refId ?? to.id));
      if (!shot) return false;
      const list = e.role === 'reference' ? shot.referenceIds : shot.assetIds;
      return list.includes(from.refId ?? from.id);
    }
    return true;
  };
  canvas.edges = canvas.edges.filter(nonProjectedAssetEdgeFilter);

  for (const shot of project.shots) {
    for (const [role, ids] of [['asset', shot.assetIds], ['reference', shot.referenceIds]] as const) {
      for (const aid of ids) {
        const key = `${aid}\0${shot.id}\0${role}`;
        if (existingKeys.has(key) && canvas.edges.some(e => e.fromNode === aid && e.toNode === shot.id && e.role === role)) continue;
        const asset = project.assets.find(item => item.id === aid);
        if (!asset || !nodeById.has(aid)) continue;
        const kind: CanvasPortKind = asset.kind === 'image' ? 'image' : asset.kind === 'video' ? 'video' : asset.kind === 'audio' ? 'audio' : 'text';
        canvas.edges.push({
          id: edgeId(aid, role === 'reference' ? 'ref' : 'out', shot.id, role),
          fromNode: aid,
          fromPort: role === 'reference' ? 'ref' : 'out',
          toNode: shot.id,
          toPort: role,
          kind,
          role,
        });
      }
    }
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
    const nodeMap = new Map(canvas.nodes.map(n => [n.id, n]));
    next.shots = next.shots.map(shot => {
      const boundAssets = new Set<string>();
      const boundRefs = new Set<string>();
      for (const edge of canvas.edges) {
        if (edge.toNode !== shot.id) continue;
        const sourceNode = nodeMap.get(edge.fromNode);
        if (!sourceNode || !sourceNode.type.startsWith('asset/')) continue;
        const assetId = sourceNode.refId ?? sourceNode.id;
        if (!assetIds.has(assetId)) continue;
        if (edge.role === 'reference' || edge.toPort === 'reference') boundRefs.add(assetId);
        else if (edge.role === 'asset' || edge.toPort === 'asset') {
          // Only image and text assets enter shot.assetIds; videos/audio bind via videoClips/audioClips
          const asset = next.assets.find(a => a.id === assetId);
          if (asset && asset.kind !== 'audio' && asset.kind !== 'video') boundAssets.add(assetId);
        }
      }
      return { ...shot, assetIds: [...boundAssets], referenceIds: [...boundRefs] };
    });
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
  const shot: Shot = defaultShot(project.shots.length, fps, locale);
  if (typeof draft.data.title === 'string' && draft.data.title.trim()) shot.title = draft.data.title.trim();
  if (typeof draft.data.intent === 'string') shot.intent = draft.data.intent;
  if (typeof draft.data.text === 'string') shot.params.text = draft.data.text;
  if (typeof draft.data.subtitle === 'string') shot.params.subtitle = draft.data.subtitle;
  if (typeof draft.data.durationSeconds === 'number' && Number.isFinite(draft.data.durationSeconds) && draft.data.durationSeconds > 0) {
    shot.durationFrames = Math.max(1, Math.round(draft.data.durationSeconds * (fps.num / fps.den)));
  }

  let next = addShot(project, shot, project.shotOrder.at(-1), locale);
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
      id: edgeId(from, 'next', to, 'prev'),
      fromNode: from,
      fromPort: 'next',
      toNode: to,
      toPort: 'prev',
      kind: 'shot',
      role: 'sequence',
    });
  }
  next.extensions = { ...next.extensions, canvas: updatedCanvas };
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
      durationSeconds: Number((shot.durationFrames / fps).toFixed(2)),
      background: shot.params.background,
      accent: shot.params.accent,
      sourceShotId: shot.id,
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
      id: edgeId(from, 'next', to, 'prev'),
      fromNode: from,
      fromPort: 'next',
      toNode: to,
      toPort: 'prev',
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
