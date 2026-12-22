import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import { ProjectHub } from '../src/host/project-hub.ts';
import { VideoRenderer } from '../src/host/renderer.ts';
import { createSessionTools } from '../src/host/session-tools.ts';
import { StudioService } from '../src/host/service.ts';
import type { HostContext } from '../src/host/platform.ts';
import type { StudioSnapshot, VideoProject } from '../src/shared/types.ts';

const context: HostContext = {
  llm: {
    listProviders: () => [],
    listModels: async () => [],
    async *stream() {
      throw new Error('Canvas tool tests must not call a provider');
    },
  },
  connection: { fetch: { register: () => async () => {} } },
  effect: () => {},
};

function localRenderer(t: TestContext) {
  t.mock.method(VideoRenderer.prototype, 'assetBaseUrl', async () => 'http://127.0.0.1:1/fixture/');
  t.mock.method(VideoRenderer.prototype, 'preview', async (_root: string, project: VideoProject) => `http://127.0.0.1:1/fixture/index.html?revision=${project.revision}`);
  t.mock.method(VideoRenderer.prototype, 'audioPreview', async () => null);
}

async function rpc<T = StudioSnapshot>(service: StudioService, endpoint: string, payload: unknown = {}): Promise<T> {
  const result = await service.rpc(endpoint, payload);
  assert.equal(result.ok, true, result.ok ? '' : result.error.message);
  return (result.ok ? result.value : undefined) as T;
}

function makeExec(agentId: string, callId = 'call-1'): ToolRunContext {
  return {
    agent: { id: agentId },
    callId,
    signal: new AbortController().signal,
  } as unknown as ToolRunContext;
}

test('canvas.inspect paginates nodes and canvas.mutate enforces CAS, protects system nodes, and skips preview rebuild on spatial edits', async t => {
  localRenderer(t);
  const base = await mkdtemp(join(tmpdir(), 'canvas-service-'));
  const service = new StudioService(context, { baseDirectory: base });
  try {
    let snapshot = await rpc(service, 'create', { productionMode: 'code_animation', title: '画布工具测试' });
    const project = snapshot.project!;
    const initialPreviewRev = snapshot.previewRevision;
    assert.ok(initialPreviewRev !== null);

    // Paginate inspect
    const page1 = await rpc<{ totalNodes: number; nodes: { id: string }[]; nextOffset: number | null }>(service, 'canvas.inspect', { offset: 0, limit: 1 });
    assert.equal(page1.nodes.length, 1);
    assert.ok(page1.totalNodes >= 2);
    assert.equal(page1.nextOffset, 1);

    // Reject stale revision
    const stale = await service.rpc('canvas.mutate', {
      expectedRevision: project.revision - 1,
      upsertNodes: [{ id: 'note-stale', type: 'spatial/note', data: { text: 'stale' } }],
    });
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.error.code, 'REVISION_CONFLICT');

    // Protect main shot & film-output from raw deletion
    const shotId = project.shotOrder[0]!;
    const malformed = await service.rpc('canvas.mutate', {expectedRevision:project.revision,upsertNodes:[{id:'bad',type:'spatial/note',data:[]}]});
    assert.equal(malformed.ok,false);
    const dangling = await service.rpc('canvas.mutate', {expectedRevision:project.revision,upsertEdges:[{fromNode:'missing',toNode:shotId}]});
    assert.equal(dangling.ok,false);
    const cycle = await service.rpc('canvas.mutate', {expectedRevision:project.revision,upsertEdges:[{fromNode:project.shotOrder[1],toNode:shotId}]});
    assert.equal(cycle.ok,false);
    const fakeShot = await service.rpc('canvas.mutate', {expectedRevision:project.revision,upsertNodes:[{id:'fake-shot',type:'storyboard/shot',refId:shotId}]});
    assert.equal(fakeShot.ok,false);
    const stalePage = await service.rpc('canvas.inspect', {expectedRevision:project.revision-1,offset:1});
    assert.equal(stalePage.ok,false);
    const protectShot = await service.rpc('canvas.mutate', {
      expectedRevision: project.revision,
      removeNodeIds: [shotId],
    });
    assert.equal(protectShot.ok, false);
    const protectOutput = await service.rpc('canvas.mutate', {
      expectedRevision: project.revision,
      removeNodeIds: ['film-output'],
    });
    assert.equal(protectOutput.ok, false);

    // Mutate note + draft + frame (layout-only -> keeps previewRevision fresh)
    const mutated = await rpc<{ focusNodeId?: string; revision: number }>(service, 'canvas.mutate', {
      expectedRevision: project.revision,
      upsertNodes: [
        { id: 'note-1', type: 'spatial/note', x: 100, y: 420, data: { text: '开场构图 notes', tint: 'blue' } },
        { id: 'draft-1', type: 'storyboard/draft-shot', x: 380, y: 420, data: { title: '备选开场', text: '远景推近' } },
      ],
      upsertFrames: [{ id: 'frame-1', title: '备选区', x: 80, y: 380, width: 600, height: 260, color: 'blue' }],
    });
    assert.equal(mutated.revision, project.revision + 1);
    assert.ok(mutated.focusNodeId);

    snapshot = await rpc(service, 'current');
    assert.equal(snapshot.previewRevision, snapshot.project!.revision, 'spatial note/draft/frame mutation keeps previewRevision fresh');

    // Prevent rewriting type/refId on system-backed shot node
    const shotAttempt = await rpc<{ revision: number }>(service, 'canvas.mutate', {
      expectedRevision: snapshot.project!.revision,
      upsertNodes: [{ id: shotId, type: 'spatial/note', refId: 'spoof', x: 520, y: 140 }],
    });
    const inspected = await rpc<{ nodes: { id: string; type: string; refId?: string; x: number }[] }>(service, 'canvas.inspect', { offset: 0, limit: 20 });
    const updatedShotNode = inspected.nodes.find(n => n.id === shotId)!;
    assert.equal(updatedShotNode.type, 'storyboard/shot');
    assert.equal(updatedShotNode.refId, shotId);
    assert.equal(updatedShotNode.x, 520);

    // Layout: align, group, arrange (all preserve previewRevision)
    const aligned = await rpc<{ revision: number }>(service, 'canvas.layout', {
      expectedRevision: shotAttempt.revision,
      action: 'align',
      mode: 'top',
      nodeIds: ['note-1', 'draft-1'],
    });
    const grouped = await rpc<{ focusNodeId?: string; revision: number }>(service, 'canvas.layout', {
      expectedRevision: aligned.revision,
      action: 'group',
      nodeIds: ['note-1', 'draft-1'],
      title: '第二幕参考',
    });
    assert.ok(grouped.focusNodeId?.startsWith('frame-'));
    const arranged = await rpc<{ revision: number }>(service, 'canvas.layout', {
      expectedRevision: grouped.revision,
      action: 'arrange',
    });
    snapshot = await rpc(service, 'current');
    assert.equal(snapshot.previewRevision, arranged.revision, 'canvas.layout preserves previewRevision');
    assert.equal(snapshot.previewContentRevision, initialPreviewRev, 'layout keeps the actual published preview revision');

    // Promote draft shot into sequence
    const promoted = await rpc<{ focusNodeId?: string; revision: number }>(service, 'canvas.mutate', {
      expectedRevision: snapshot.project!.revision,
      promoteDraftNodeId: 'draft-1',
    });
    assert.ok(promoted.focusNodeId);
    snapshot = await rpc(service, 'current');
    assert.equal(snapshot.project!.shotOrder.length, project.shotOrder.length + 1);
    assert.equal(snapshot.previewContentRevision, snapshot.project!.revision, 'a promoted shot publishes a new preview');

    // Round trip a custom scene through the draft shelf.
    const source={html:'<div>Original custom scene</div>',css:'div{color:red}',js:'export function render(ctx) {}'};
    snapshot=await rpc(service,'saveSource',{expectedRevision:snapshot.project!.revision,shotId,source,check:false});
    const demoted=await rpc<{focusNodeId:string;revision:number}>(service,'canvas.mutate',{expectedRevision:snapshot.project!.revision,demoteShotId:shotId});
    assert.ok(demoted.focusNodeId);
    await rpc(service,'canvas.mutate',{expectedRevision:demoted.revision,promoteDraftNodeId:demoted.focusNodeId});
    assert.deepEqual(await rpc(service,'source',{shotId}),source);

    snapshot=await rpc(service,'current');
    const demotedBeforeModeChange=await rpc<{focusNodeId:string;revision:number}>(service,'canvas.mutate',{expectedRevision:snapshot.project!.revision,demoteShotId:shotId});
    const modeChanged=await service.setProductionPolicy({expectedRevision:demotedBeforeModeChange.revision,mode:'model_video'});
    await rpc(service,'canvas.mutate',{expectedRevision:modeChanged.project!.revision,promoteDraftNodeId:demotedBeforeModeChange.focusNodeId});
    snapshot=await rpc(service,'current');
    assert.equal(snapshot.project!.shots.find(s=>s.id===shotId)?.visual?.kind,'model_video');
    assert.equal((await service.rpc('source',{shotId})).ok,false,'model-video promotion must not restore executable animation source');
  } finally {
    await service.dispose();
    await rm(base, { recursive: true, force: true });
  }
});

test('video_canvas session tool runs inspect/mutate/layout through ProjectHub and publishes activeAgents presence', async t => {
  localRenderer(t);
  const base = await mkdtemp(join(tmpdir(), 'canvas-hub-'));
  const hub = new ProjectHub(context, { baseDirectory: base });
  try {
    const tools = createSessionTools(context, hub);
    const projectTool = tools.find(tool => tool.name === 'video_project')!;
    const canvasTool = tools.find(tool => tool.name === 'video_canvas')!;
    assert.ok(canvasTool, 'video_canvas tool is registered');

    const created = (await projectTool.execute(
      { action: 'create', title: '协同画布影片', productionMode: 'code_animation' },
      makeExec('session-agent-alpha', 'c1'),
    )) as { projectId: string; revision: number };

    const inspected = (await canvasTool.execute(
      { action: 'inspect', projectId: created.projectId, offset: 0, limit: 10 },
      makeExec('session-agent-alpha', 'c2'),
    )) as { totalNodes: number; nodes: unknown[] };
    assert.ok(inspected.totalNodes >= 2);
    assert.ok(inspected.nodes.length >= 2);

    const mutated = (await canvasTool.execute(
      {
        action: 'mutate',
        projectId: created.projectId,
        expectedRevision: created.revision,
        upsertNodes: [{ id: 'agent-note', type: 'spatial/note', x: 240, y: 400, data: { text: 'Agent added note' } }],
      },
      makeExec('session-agent-alpha', 'c3'),
    )) as { revision: number; focusNodeId?: string };
    assert.equal(mutated.focusNodeId, 'agent-note');
    assert.equal(mutated.revision, created.revision + 1);

    // Check activeAgents presence on hub snapshot
    const current = await hub.route('current', { projectId: created.projectId });
    assert.equal(current.ok, true);
    if (current.ok) {
      const snap = current.value as StudioSnapshot;
      assert.ok(snap.activeAgents && snap.activeAgents.length >= 1, 'activeAgents presence is published');
      const alpha = snap.activeAgents!.find(a => a.sessionId === 'session-agent-alpha');
      assert.ok(alpha);
      assert.deepEqual(alpha.nodeIds, ['agent-note']);
    }

    const laidOut = (await canvasTool.execute(
      {
        action: 'layout',
        projectId: created.projectId,
        expectedRevision: mutated.revision,
        layoutAction: 'arrange',
      },
      makeExec('session-agent-alpha', 'c4'),
    )) as { revision: number };
    assert.equal(laidOut.revision, mutated.revision + 1);
  } finally {
    await hub.dispose();
    await rm(base, { recursive: true, force: true });
  }
});

test('the workbench may discard an unsubmitted canvas request without reviving it on undo',async t=>{
  localRenderer(t);
  const base=await mkdtemp(join(tmpdir(),'canvas-request-hub-')),hub=new ProjectHub(context,{baseDirectory:base});
  try{
    const created=await hub.call<StudioSnapshot>('create',{title:'生成请求',productionMode:'code_animation'});
    const projectId=created.project!.id,nodeId='ai-image',requestId='unsubmitted';
    const mediaRequest={version:1,nodeId,requestId,input:{projectId,prompt:'太阳',operation:'text-to-image'}};
    const added=await hub.call<StudioSnapshot>('canvas.mutate',{projectId,expectedRevision:created.project!.revision,upsertNodes:[{id:nodeId,type:'ai/image-gen'}]});
    const saved=await hub.call<StudioSnapshot>('canvas.mutate',{projectId,expectedRevision:added.project!.revision,upsertNodes:[{id:nodeId,type:'ai/image-gen',data:{mediaRequest}}]});
    await hub.call('media.discard-canvas-request',{projectId,nodeId,clientRequestId:requestId,expectedRevision:saved.project!.revision});
    const current=await hub.call<StudioSnapshot>('current',{projectId});
    const inspect=async()=>(await hub.call<{nodes:{id:string;data:Record<string,unknown>}[]}>('canvas.inspect',{projectId})).nodes.find(node=>node.id===nodeId);
    assert.ok(!(await inspect())?.data.mediaRequest);
    await hub.call('undo',{projectId,expectedRevision:current.project!.revision});
    assert.ok(!(await inspect())?.data.mediaRequest);
  }finally{await hub.dispose();await rm(base,{recursive:true,force:true});}
});
