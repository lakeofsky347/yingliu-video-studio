import test from 'node:test';
import assert from 'node:assert/strict';
import { addShot, createProject, reorderShots, validateGraph } from '../src/core/index.ts';
import type { VideoClip } from '../src/shared/types.ts';
import {
  applyCanvasToProject,
  demoteShotToDraftNode,
  hasCycle,
  isLayoutOnlyProjectDiff,
  isPortCompatible,
  promoteDraftShotToSequence,
  readCanvasDocument,
  reconcileCanvasWithProject,
  resolveCanvasOutputAsset,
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

test('legacy and persisted canvas ports track external main-chain changes', () => {
  let project = createProject('Sequence', '', 'code_animation');
  const canvas = readCanvasDocument(project);
  assert.ok(canvas.edges.every(e => e.fromPort === 'seq-out' && e.toPort === 'seq-in'));
  project = applyCanvasToProject(project, canvas);
  project = addShot(project);
  project = reorderShots(project, [...project.shotOrder].reverse());
  const reconciled = reconcileCanvasWithProject(project);
  assert.deepEqual(reconciled.edges.filter(e => e.role === 'sequence').map(e => [e.fromNode, e.toNode]), project.shotOrder.map((id, i) => [id, project.shotOrder[i+1] ?? CANVAS_SEQUENCE_NODE_ID]));
  assert.equal(validateGraph(applyCanvasToProject(project, reconciled)).ok, true);
});

test('malformed persisted canvas records are isolated without losing valid plugin nodes', () => {
  const project = createProject('Recovery', '', 'code_animation');
  const canvas = readCanvasDocument(project);
  project.extensions.canvas = {...canvas,nodes:[...canvas.nodes,null,{id:'good-note',type:'spatial/note',x:0,y:0,width:200,height:120,data:{text:'keep'}}]};
  const recovered = reconcileCanvasWithProject(project);
  assert.ok(recovered.nodes.some(n => n.id === 'good-note'));
  assert.ok(recovered.nodes.every(n => n !== null));
  assert.throws(() => applyCanvasToProject(project,{...recovered,edges:[...recovered.edges,{id:'broken',fromNode:'missing',fromPort:'out',toNode:CANVAS_SEQUENCE_NODE_ID,toPort:'in',kind:'any'}]}));
});

test('adopted AI result and reference/text wires bind to the shot and unblock external reconciliation', () => {
  let project = createProject('Outputs', '', 'code_animation');
  project.productionPolicy!.allowGeneratedImages = true;
  const shotId = project.shotOrder[0]!;
  project.assets = [
    {id:'generated', kind:'image', name:'Generated', description:'', path:'assets/generated.png', generation:{taskId:'task',model:'m',operation:'text-to-image',prompt:'test'}, provenance:{origin:'model_generation',usage:'production'}},
    {id:'reference', kind:'image', name:'Reference', description:'', path:'assets/reference.png', provenance:{origin:'code_render',usage:'reference_only'}},
    {id:'text', kind:'text', name:'Text', description:'', text:'script'},
  ];
  const canvas = reconcileCanvasWithProject(project);
  const ai = {id:'ai', type:CANVAS_NODE_TYPES.aiImageGen, x:0,y:0,width:200,height:150,refId:'generated',data:{}};
  canvas.nodes.push(ai);
  assert.equal(resolveCanvasOutputAsset(project,ai),undefined, 'unadopted task metadata cannot resolve');
  project.extensions.mediaApplications = {task:{assetIds:['generated'],revision:project.revision}};
  assert.equal(resolveCanvasOutputAsset(project,ai)?.id,'generated','trusted legacy refId resolves');
  canvas.edges.push(
    {id:'ai-shot',fromNode:'ai',fromPort:'image-out',toNode:shotId,toPort:'image-in',kind:'image',role:'asset'},
    {id:'ref-shot',fromNode:'reference',fromPort:'image-out',toNode:shotId,toPort:'reference-in',kind:'image',role:'reference'},
    {id:'text-shot',fromNode:'text',fromPort:'text-out',toNode:shotId,toPort:'text-in',kind:'text',role:'data'},
  );
  const bound = applyCanvasToProject(project,canvas);
  assert.deepEqual(bound.shots[0]!.assetIds,['generated','text']);
  assert.deepEqual(bound.shots[0]!.referenceIds,['reference']);
  assert.equal(isLayoutOnlyProjectDiff(project,bound),false);
  assert.deepEqual(project.shots[0]!.assetIds,[]);
  const doc = reconcileCanvasWithProject(bound);
  assert.equal(doc.edges.filter(e=>e.toNode===shotId&&e.kind==='image').length,2,'AI edge replaces synthesized alias');
  doc.edges=doc.edges.filter(e=>e.id!=='ai-shot');
  project=applyCanvasToProject(bound,doc);
  assert.deepEqual(project.shots[0]!.assetIds,['text']);
  assert.equal(project.assets.length,3);
  project.shots[0]!.referenceIds=[];
  assert.ok(!reconcileCanvasWithProject(project).edges.some(e=>e.id==='ref-shot'),'external unlink removes stale wire');
  const forbidden = reconcileCanvasWithProject(project);
  forbidden.edges.push({id:'bad',fromNode:'reference',fromPort:'image-out',toNode:shotId,toPort:'image-in',kind:'image',role:'asset'});
  assert.throws(()=>applyCanvasToProject(project,forbidden), /参考专用/);
});

test('audio and video connection changes preserve manual clip edits, unrelated tracks and policy', () => {
  let project=createProject('Tracks','','model_video');
  const shotId=project.shotOrder[0]!;
  project.assets=[
    {id:'audio',kind:'audio',name:'Audio',description:'',path:'assets/audio.wav',duration:2},
    {id:'video',kind:'video',name:'Video',description:'',path:'assets/video.mp4',duration:8,provenance:{origin:'user_import',usage:'production'}},
  ];
  project.audioClips=[{id:'global',assetId:'audio',role:'music',startSeconds:0,trimStart:0,volume:.3,fadeIn:0,fadeOut:0}];
  let canvas=reconcileCanvasWithProject(project);
  canvas.edges.push(
    {id:'audio-shot',fromNode:'audio',fromPort:'audio-out',toNode:shotId,toPort:'audio-in',kind:'audio',role:'asset'},
    {id:'video-shot',fromNode:'video',fromPort:'video-out',toNode:shotId,toPort:'video-in',kind:'video',role:'asset'},
  );
  assert.throws(()=>applyCanvasToProject(project,canvas),/制作许可/);
  project.productionPolicy!.allowImportedVideo=true;
  const policy=structuredClone(project.productionPolicy);
  project=applyCanvasToProject(project,canvas);
  assert.equal(project.audioClips?.length,2);
  assert.equal(project.videoClips?.length,1);
  assert.equal(project.target.audioMode,'mixed');
  assert.equal(project.shots[0]!.visual?.kind,'imported_video');
  assert.deepEqual(project.productionPolicy,policy);
  project.audioClips![1]!.volume=.42; project.videoClips![0]!.trimStart=.5;
  canvas=reconcileCanvasWithProject(project);
  const again=applyCanvasToProject(project,canvas);
  assert.deepEqual(again.audioClips,project.audioClips);
  assert.deepEqual(again.videoClips,project.videoClips);
  canvas.edges=canvas.edges.filter(e=>e.id!=='audio-shot'&&e.id!=='video-shot');
  const removed=applyCanvasToProject(again,canvas);
  assert.deepEqual(removed.audioClips,[project.audioClips![0]]);
  assert.deepEqual(removed.videoClips,[]);
  assert.equal(removed.assets.length,2);
  assert.deepEqual(removed.productionPolicy,policy);
});

test('adopting a prewired AI video reconciles to one input and can change the output asset', () => {
  let project = createProject('Prewired result', '', 'model_video');
  const [shotId, otherShotId] = project.shotOrder;
  const pending = reconcileCanvasWithProject(project);
  pending.nodes.push({ id: 'ai', type: CANVAS_NODE_TYPES.aiVideoGen, x: 0, y: 0, width: 200, height: 150, data: {} });
  pending.edges.push({ id: 'ai-video', fromNode: 'ai', fromPort: 'video-out', toNode: shotId!, toPort: 'video-in', kind: 'video', role: 'asset' });
  project = applyCanvasToProject(project, pending);

  for (const id of ['first', 'second']) {
    project.assets.push({ id, kind: 'video', name: id, description: '', path: `assets/${id}.mp4`, duration: 20,
      generation: { taskId: id, model: 'm', operation: 'text-to-video', prompt: 'test' },
      provenance: { origin: 'model_generation', usage: 'production' } });
  }
  project.extensions.mediaApplications = { first: { assetIds: ['first'] }, second: { assetIds: ['second'] } };
  const firstClip: VideoClip = { id: 'first-clip', shotId: shotId!, assetId: 'first', trimStart: 2, trimEnd: 18, speed: 1, fit: 'contain', audio: 'keep' };
  const otherClip: VideoClip = { ...firstClip, id: 'other-clip', shotId: otherShotId! };
  project.videoClips = [firstClip, otherClip];

  const select = (assetId: string) => {
    const canvas = reconcileCanvasWithProject(project);
    canvas.nodes.find(node => node.id === 'ai')!.data.outputAssetId = assetId;
    return applyCanvasToProject(project, canvas);
  };
  assert.throws(() => select('second'), /镜头已有视频片段/, 'an unrelated direct binding remains authoritative');
  project = select('first');
  assert.deepEqual(project.videoClips, [firstClip, otherClip]);
  assert.deepEqual(reconcileCanvasWithProject(project).edges.filter(edge => edge.toNode === shotId && edge.kind === 'video').map(edge => edge.id), ['ai-video']);
  project = select('second');
  assert.equal(project.videoClips?.find(clip => clip.shotId === shotId)?.assetId, 'second');
  assert.deepEqual(project.videoClips?.find(clip => clip.shotId === otherShotId), otherClip);
});

test('legacy audio scene references do not masquerade as clips or disappear on track unlink', () => {
  let project = createProject('Legacy audio', '', 'code_animation');
  const shotId = project.shotOrder[0]!;
  project.assets.push({ id: 'audio', kind: 'audio', name: 'Audio', description: '', path: 'assets/audio.wav', duration: 2 });
  project.shots[0]!.assetIds = ['audio'];
  let canvas = reconcileCanvasWithProject(project);
  assert.ok(!canvas.edges.some(edge => edge.kind === 'audio'));

  const wire = { id: 'audio-shot', fromNode: 'audio', fromPort: 'audio-out', toNode: shotId, toPort: 'audio-in', kind: 'audio', role: 'asset' } as const;
  project.extensions.canvas = { ...canvas, edges: [...canvas.edges, wire] };
  canvas = reconcileCanvasWithProject(project);
  assert.ok(!canvas.edges.some(edge => edge.id === wire.id));
  canvas.edges.push(wire);
  project = applyCanvasToProject(project, canvas);
  assert.deepEqual(project.audioClips?.map(clip => [clip.shotId, clip.assetId]), [[shotId, 'audio']]);
  assert.deepEqual(project.shots[0]!.assetIds, ['audio']);

  canvas = reconcileCanvasWithProject(project);
  canvas.edges = canvas.edges.filter(edge => edge.id !== wire.id);
  project = applyCanvasToProject(project, canvas);
  assert.deepEqual(project.audioClips, []);
  assert.deepEqual(project.shots[0]!.assetIds, ['audio']);
});

test('demote and promote draft shots keep sequence chain valid without losing shot content', () => {
  const project = createProject('Draft test', '', 'code_animation');
  const firstId = project.shotOrder[0]!;
  project.shots[0]!.title = 'Opening Variant';
  project.shots[0]!.durationFrames = 101;
  project.shots[0]!.composition = 'wide shot';
  project.shots[0]!.params.imageScale = 2;
  project.shots[0]!.narration = 'keep this narration';
  const original = structuredClone(project.shots[0]);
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
  assert.deepEqual(promoted.shots.find(s => s.id === firstId), original);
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

test('invalid pack replacement is atomic and duplicate ports are isolated', t => {
  t.mock.method(console, 'warn', () => {});
  const registry = new CanvasPluginRegistry();
  const project = createProject('Registry validation', '', 'code_animation');
  const canvas = readCanvasDocument(project);
  const port = { id: 'in', label: 'Text', direction: 'input' as const, kind: 'text' as const };
  const node = { type: 'test/invalid-ports', category: 'spatial' as const, title: () => 'Test', icon: 'doc',
    defaultSize: { width: 180, height: 120 }, ports: () => [port, port], renderCard: () => null };
  registry.registerPack({ id: 'test.pack', name: () => 'Test', nodes: [node] });
  const version = registry.getVersion();
  assert.throws(() => registry.registerPack({ id: 'test.pack', name: () => 'Broken', nodes: [node, node] }), /duplicate ID/);
  assert.throws(() => registry.registerPack({ id: 'test.pack', name: () => 'Sparse', nodes: Array(1) }), /node type/);
  assert.equal(registry.getVersion(), version);
  assert.equal(registry.listPacks()[0]?.name(), 'Test');
  assert.ok(registry.getNode(node.type));
  assert.deepEqual(registry.compatibleNodesForPort('text', 'output', canvas, project), []);
  assert.throws(() => registry.registerTool({ id: 'hand', label: () => 'Override', icon: 'doc', order: 0, onPointerDown: () => {} }), /reserved/);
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
