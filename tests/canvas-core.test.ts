import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject } from '../src/core/index.ts';
import {
  applyCanvasToProject,
  demoteShotToDraftNode,
  hasCycle,
  isLayoutOnlyProjectDiff,
  isPortCompatible,
  promoteDraftShotToSequence,
  readCanvasDocument,
  reconcileCanvasWithProject,
} from '../src/core/canvas.ts';
import { CANVAS_NODE_TYPES, CANVAS_SEQUENCE_NODE_ID } from '../src/shared/canvas-types.ts';
import { CanvasPluginRegistry } from '../src/client/canvas/registry.ts';
import { createBitBurst, stepBitParticles } from '../src/client/canvas/bit-particles.ts';
import { autoArrangeCanvas, alignNodes } from '../src/client/canvas/snap.ts';

test('readCanvasDocument synthesizes valid CanvasDocumentV1 from legacy project without mutation', () => {
  const project = createProject('Canvas test', 'topic', 'code_animation');
  project.assets = [
    { id: 'img-1', kind: 'image', name: 'Cover', description: '', path: 'assets/cover.png' },
    { id: 'aud-1', kind: 'audio', name: 'Voice', description: '', path: 'assets/voice.wav', duration: 2 },
  ];
  project.shots[0]!.assetIds = ['img-1'];
  const doc = readCanvasDocument(project);

  assert.equal(doc.version, 1);
  assert.equal(doc.sequenceNodeId, CANVAS_SEQUENCE_NODE_ID);
  assert.ok(doc.nodes.some(n => n.id === 'img-1' && n.type === CANVAS_NODE_TYPES.assetImage));
  assert.ok(doc.nodes.some(n => n.id === 'aud-1' && n.type === CANVAS_NODE_TYPES.assetAudio));
  assert.equal(doc.nodes.filter(n => n.type === CANVAS_NODE_TYPES.shot).length, 3);
  assert.ok(doc.nodes.some(n => n.id === CANVAS_SEQUENCE_NODE_ID));
  assert.ok(doc.edges.some(e => e.fromNode === 'img-1' && e.toNode === project.shots[0]!.id && e.role === 'asset'));
  assert.equal(project.extensions.canvas, undefined, 'reading must not mutate input project');
});

test('reconcileCanvasWithProject preserves plugin nodes, notes and frames across external edits', () => {
  let project = createProject('Sync test', '', 'code_animation');
  const canvas = readCanvasDocument(project);
  canvas.nodes.push({
    id: 'note-1',
    type: CANVAS_NODE_TYPES.note,
    x: 100,
    y: 420,
    width: 220,
    height: 150,
    data: { text: 'Director note' },
  });
  canvas.frames.push({ id: 'frame-1', title: 'Act 1', x: 300, y: 80, width: 600, height: 320, color: 'blue' });
  project = applyCanvasToProject(project, canvas);

  // External asset added outside canvas
  project.assets.push({ id: 'txt-new', kind: 'text', name: 'Brief', description: '', text: 'Hello' });
  const reconciled = reconcileCanvasWithProject(project);

  assert.ok(reconciled.nodes.some(n => n.id === 'note-1'), 'sticky note must survive reconciliation');
  assert.ok(reconciled.nodes.some(n => n.id === 'txt-new'), 'new external asset must appear on canvas');
  assert.equal(reconciled.frames.length, 1, 'frames must survive reconciliation');
});

test('demote and promote draft shots keep sequence chain valid without losing shot content', () => {
  const project = createProject('Draft test', '', 'code_animation');
  const firstId = project.shotOrder[0]!;
  project.shots[0]!.title = 'Opening Variant';
  const demoted = demoteShotToDraftNode(project, firstId);
  assert.equal(demoted.shots.length, 2);
  assert.equal(demoted.shotOrder.length, 2);
  const draftDoc = readCanvasDocument(demoted);
  const draft = draftDoc.nodes.find(n => n.type === CANVAS_NODE_TYPES.draftShot);
  assert.ok(draft, 'demoted shot should become a draft-shot node');
  assert.equal(draft.data.title, 'Opening Variant');

  const promoted = promoteDraftShotToSequence(demoted, draft.id);
  assert.equal(promoted.shots.length, 3);
  assert.equal(promoted.shotOrder.length, 3);
  assert.ok(promoted.shots.some(s => s.title === 'Opening Variant'));
});

test('isLayoutOnlyProjectDiff distinguishes spatial dragging from content edits', () => {
  const base = createProject('Diff test', '', 'code_animation');
  const canvas = readCanvasDocument(base);
  const moved = structuredClone(canvas);
  moved.nodes[0]!.x += 120;
  moved.nodes[0]!.y += 45;
  const layoutProject = applyCanvasToProject(base, moved, { syncSequence: false, syncBindings: false });
  assert.equal(isLayoutOnlyProjectDiff(base, layoutProject), true);

  const renamed = structuredClone(layoutProject);
  renamed.shots[0]!.title = 'New title';
  assert.equal(isLayoutOnlyProjectDiff(base, renamed), false);
});

test('port compatibility, cycle detection, align and frame-preserving autoArrange work accurately', () => {
  assert.equal(isPortCompatible('text', 'prompt'), true);
  assert.equal(isPortCompatible('depth', 'image'), true);
  assert.equal(isPortCompatible('audio', 'shot'), false);
  assert.equal(isPortCompatible('any', 'video'), true);

  const edges = [
    { id: '1', fromNode: 'a', fromPort: 'out', toNode: 'b', toPort: 'in', kind: 'shot' as const },
    { id: '2', fromNode: 'b', fromPort: 'out', toNode: 'c', toPort: 'in', kind: 'shot' as const },
  ];
  assert.equal(hasCycle(edges, 'c', 'a'), true);
  assert.equal(hasCycle(edges, 'a', 'c'), false);

  const project = createProject('Layout test', '', 'code_animation');
  const canvas = readCanvasDocument(project);
  canvas.frames.push({ id: 'keep-me', title: 'Keep Frame', x: 50, y: 50, width: 400, height: 300, color: 'violet' });
  const arranged = autoArrangeCanvas(canvas, project.shotOrder);
  assert.equal(arranged.frames.length, 1);
  assert.equal(arranged.frames[0]!.id, 'keep-me');

  const aligned = alignNodes(canvas.nodes, new Set(project.shotOrder), 'top');
  const ys = Object.values(aligned).map(p => p.y);
  assert.equal(new Set(ys).size, 1);
});

test('CanvasPluginRegistry supports dynamic packs and drop-wire port compatibility lookup', () => {
  const reg = new CanvasPluginRegistry();
  const unregister = reg.registerPack({
    id: 'test-pack',
    name: () => 'Test',
    nodes: [
      {
        type: 'test/image-filter',
        category: 'ai',
        title: () => 'Filter',
        icon: 'spark',
        defaultSize: { width: 220, height: 140 },
        ports: () => [
          { id: 'in', label: 'Image', direction: 'input', kind: 'image' },
          { id: 'out', label: 'Result', direction: 'output', kind: 'image' },
        ],
        renderCard: () => null,
      },
    ],
  });
  const project = createProject('Reg', '', 'code_animation');
  const canvas = readCanvasDocument(project);
  const matches = reg.compatibleNodesForPort('image', 'output', canvas, project);
  assert.equal(matches.length, 1);
  assert.equal(matches[0]!.plugin.type, 'test/image-filter');
  unregister();
  assert.equal(reg.compatibleNodesForPort('image', 'output', canvas, project).length, 0);
});

test('bit-particle micro-engine creates, decays, and expires particles cleanly without NaN', () => {
  const burst = createBitBurst(120, 80, { count: 14, speed: 0.2, lifeMs: 300 });
  assert.equal(burst.length, 14);
  for (const p of burst) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
    assert.ok(p.size >= 2 && p.size <= 4);
  }
  const mid = stepBitParticles(burst, 40);
  assert.ok(mid.length > 0);
  assert.ok(mid.every(p => p.alpha >= 0 && p.alpha <= 1 && Number.isFinite(p.x) && Number.isFinite(p.y)));
  let live = mid;
  for (let i = 0; i < 20; i++) live = stepBitParticles(live, 50);
  assert.equal(live.length, 0, 'all bit particles expire cleanly so idle CPU drops to 0%');
});
