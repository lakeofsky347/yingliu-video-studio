import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createProject} from '../src/core/index.ts';
import {synthesizeCanvasDocument} from '../src/core/canvas.ts';
import {ProjectStore,type CommitOptions} from '../src/host/store.ts';
import {CANVAS_NODE_TYPES,type CanvasDocumentV1} from '../src/shared/canvas-types.ts';
import type {VideoProject} from '../src/shared/types.ts';

const nodeId='ai-node';
const canvas=(project:VideoProject)=>project.extensions.canvas as CanvasDocumentV1;
const node=(project:VideoProject)=>canvas(project).nodes.find(item=>item.id===nodeId)!;
const reservation=(project:VideoProject,requestId:string)=>({
  version:1,nodeId,requestId,input:{projectId:project.id,operation:'text-to-image',prompt:requestId},
});

async function fixture(t:TestContext){
  const baseDirectory=await mkdtemp(join(tmpdir(),'dsh-canvas-media-'));
  t.after(()=>rm(baseDirectory,{recursive:true,force:true}));
  const store=new ProjectStore({baseDirectory});
  const project=createProject('生成回执历史','');
  const graph=synthesizeCanvasDocument(project);
  graph.nodes.push({id:nodeId,type:CANVAS_NODE_TYPES.aiImageGen,x:0,y:0,width:200,height:160,data:{}});
  project.extensions.canvas=graph;
  const created=await store.create(project);
  const edit=(project:VideoProject,update:(draft:VideoProject)=>void,options:CommitOptions={})=>{
    const next=structuredClone(project);
    next.revision++;
    update(next);
    return store.commit(created.root,next,{},{expectedRevision:project.revision,...options});
  };
  return {...created,store,edit,reopen:async()=>new ProjectStore({baseDirectory}).open(created.root)};
}

test('undo and redo preserve the latest reservation and restore editable content',async t=>{
  const f=await fixture(t);
  const first=await f.edit(f.project,next=>{node(next).data={prompt:'first',mediaRequest:reservation(next,'request-1')};});
  const second=await f.edit(first,next=>{node(next).data={prompt:'second',mediaRequest:reservation(next,'request-2')};});
  const undone=await f.store.moveHistory(f.root,'undo',second.revision);
  assert.equal(node(undone).data.prompt,'first');
  assert.deepEqual(node(undone).data.mediaRequest,reservation(undone,'request-2'));
  const beforeFirst=await f.store.moveHistory(f.root,'undo',undone.revision);
  assert.equal(node(beforeFirst).data.prompt,undefined);
  assert.deepEqual(node(await f.reopen()).data.mediaRequest,reservation(beforeFirst,'request-2'));
  const redone=await f.store.moveHistory(f.root,'redo',beforeFirst.revision);
  assert.equal(node(redone).data.prompt,'first');
  assert.deepEqual(node(redone).data.mediaRequest,reservation(redone,'request-2'));
});

test('deleting a node preserves its reservation for undo and after a new history branch',async t=>{
  const f=await fixture(t);
  const first=await f.edit(f.project,next=>{node(next).data.mediaRequest=reservation(next,'request-1');});
  const second=await f.edit(first,next=>{node(next).data.mediaRequest=reservation(next,'request-2');});
  const deleted=await f.edit(second,next=>{canvas(next).nodes=canvas(next).nodes.filter(item=>item.id!==nodeId);});
  const restored=await f.store.moveHistory(f.root,'undo',deleted.revision);
  assert.deepEqual(node(restored).data.mediaRequest,reservation(restored,'request-2'));
  await f.store.moveHistory(f.root,'redo',restored.revision);
  const reopened=await f.reopen();
  assert.equal(node(reopened),undefined);
  const added=await f.edit(reopened,next=>{canvas(next).nodes.push(structuredClone(node(first)));});
  assert.deepEqual(node(added).data.mediaRequest,reservation(added,'request-2'));
  const omitted=await f.edit(added,next=>{delete node(next).data.mediaRequest;});
  assert.deepEqual(node(omitted).data.mediaRequest,reservation(omitted,'request-2'));
  const duplicate=await f.store.duplicate(f.root);
  assert.notEqual(duplicate.project.id,omitted.id);
  assert.equal(node(duplicate.project).data.mediaRequest,undefined);
});

test('only a trusted matching release clears a request and history preserves the clear',async t=>{
  const f=await fixture(t);
  const queued=await f.edit(f.project,next=>{node(next).data.mediaRequest=reservation(next,'request-1');});
  const clear=(next:VideoProject)=>{node(next).data.mediaRequest=null;};
  await assert.rejects(f.edit(queued,clear),/普通编辑不能撤销/);
  await assert.rejects(f.edit(queued,clear,{releaseCanvasMediaRequest:{nodeId,requestId:'older'}}),{code:'REVISION_CONFLICT'});
  const cleared=await f.edit(queued,clear,{releaseCanvasMediaRequest:{nodeId,requestId:'request-1'}});
  assert.equal(node(await f.reopen()).data.mediaRequest,null);
  const undone=await f.store.moveHistory(f.root,'undo',cleared.revision);
  assert.equal(node(undone).data.mediaRequest,null);
  const accepted=await f.edit(undone,next=>{node(next).data.mediaRequest=reservation(next,'request-2');});
  assert.deepEqual(node(accepted).data.mediaRequest,reservation(accepted,'request-2'));
});

test('competing reservations commit one request with the project revision',async t=>{
  const f=await fixture(t);
  const attempts=await Promise.allSettled([
    f.edit(f.project,next=>{node(next).data.mediaRequest=reservation(next,'request-1');}),
    f.edit(f.project,next=>{node(next).data.mediaRequest=reservation(next,'request-2');}),
  ]);
  assert.equal(attempts[0].status,'fulfilled');
  assert.equal(attempts[1].status,'rejected');
  assert.equal(attempts[1].reason.code,'REVISION_CONFLICT');
  const reopened=await f.reopen();
  assert.equal(reopened.revision,f.project.revision+1);
  assert.deepEqual(node(reopened).data.mediaRequest,reservation(reopened,'request-1'));
});
