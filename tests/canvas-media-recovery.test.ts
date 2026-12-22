import test from 'node:test';
import assert from 'node:assert/strict';
import { StudioController, StudioRequestError } from '../src/client/controller.ts';
import { canvasMediaRequest, findCanvasMediaTask } from '../src/client/canvas/packs/media-request.ts';
import { createProject } from '../src/core/index.ts';
import { synthesizeCanvasDocument, reconcileCanvasWithProject } from '../src/core/canvas.ts';
import { CANVAS_NODE_TYPES } from '../src/shared/canvas-types.ts';
import type { StudioApi, StudioSnapshot } from '../src/shared/types.ts';
import type { MediaTask } from '../src/jobs/contracts.ts';

function fixture(){
  const project=createProject('任务恢复','画布');
  const canvas=synthesizeCanvasDocument(project);
  canvas.nodes.push({id:'ai-node',type:CANVAS_NODE_TYPES.aiImageGen,x:0,y:0,width:200,height:200,data:{prompt:'海'}});
  project.extensions.canvas=canvas;
  let current:StudioSnapshot={project,root:'/test',task:null,previewUrl:null,previewRevision:null,providers:[],recent:[],environment:{browserPath:'',ffmpegPath:'',ffprobePath:'',browserAvailable:false,ffmpegAvailable:false,ffprobeAvailable:false}};
  let loseResponse=false, loseSaveResponse=false, failBeforeSave=false, failAuthorization=false;
  const tasks:MediaTask[]=[],calls:string[]=[];
  const api={async call(endpoint:string,payload:any){
    if(['catalog','current'].includes(endpoint))return structuredClone(current);
    if(['history','list','styles.list'].includes(endpoint))return {};
    calls.push(endpoint);
    if(endpoint==='save'){
      if(failBeforeSave||current.project!.revision!==payload.expectedRevision)throw new StudioRequestError('revision conflict','REVISION_CONFLICT');
      current={...current,project:structuredClone(payload.project)};
      if(loseSaveResponse)throw new Error('save response lost');
      return structuredClone(current);
    }
    if(endpoint==='media.list')return {tasks:structuredClone(tasks)};
    if(endpoint==='media.authorize-upload'){
      if(failAuthorization)throw new Error('authorization failed');
      assert.equal(payload.expectedRevision,current.project!.revision);return {uploadConsentId:'grant'};
    }
    if(endpoint==='media.generate'){
      const node=reconcileCanvasWithProject(current.project!).nodes.find(item=>item.id==='ai-node')!;
      assert.equal(canvasMediaRequest(node,project.id)?.requestId,payload.clientRequestId);
      assert.equal(payload.expectedRevision,current.project!.revision);
      const task={id:'task-'+tasks.length,projectId:project.id,clientRequestId:payload.clientRequestId,phase:'queued'} as MediaTask;
      tasks.push(task);
      if(loseResponse)throw new Error('network response lost');
      return structuredClone(task);
    }
    throw new Error(endpoint);
  }} as StudioApi;
  const input={projectId:project.id,prompt:'海',operation:'text-to-image',modelId:'model',connectionId:'conn'};
  const submission={projectId:project.id,nodeId:'ai-node',requestId:'request-1',input};
  return {api,project,tasks,calls,submission,setLoseResponse:()=>{loseResponse=true;},setLoseSaveResponse:()=>{loseSaveResponse=true;},setFailBeforeSave:()=>{failBeforeSave=true;},setFailAuthorization:()=>{failAuthorization=true;}};
}

test('lost generate response restores the same durable request in a reopened controller',async()=>{
  const f=fixture();f.setLoseResponse();const first=new StudioController(f.api);await first.load();
  await assert.rejects(()=>first.mediaCommand('canvas.media.generate',f.submission),/network response lost/);
  assert.deepEqual(f.calls,['save','media.generate']);await first.dispose();
  const reopened=new StudioController(f.api);await reopened.load();
  const project=reopened.getSnapshot().snapshot!.project!;
  const node=reconcileCanvasWithProject(project).nodes.find(node=>node.id==='ai-node')!;
  const request=canvasMediaRequest(node,project.id)!;
  assert.equal(request.requestId,'request-1');
  assert.equal(findCanvasMediaTask(f.tasks,request)?.id,'task-0');
  assert.equal(canvasMediaRequest({...node,id:'duplicated'},project.id),undefined);
  assert.equal(canvasMediaRequest(node,'another-project'),undefined);
  const recovered=await reopened.mediaCommand<MediaTask>('canvas.media.generate',{...f.submission,previousRequestId:request.requestId});
  assert.equal(recovered.id,'task-0');assert.equal(f.tasks.length,1);
  await assert.rejects(()=>reopened.mediaCommand('canvas.media.generate',{...f.submission,previousRequestId:request.requestId,requestId:'request-2'}),/上一轮/);
  await reopened.dispose();
});

test('a stale workbench cannot commit a competing request or dispatch it',async()=>{
  const f=fixture();const first=new StudioController(f.api),second=new StudioController(f.api);
  await Promise.all([first.load(),second.load()]);
  await first.mediaCommand('canvas.media.generate',f.submission);
  await assert.rejects(()=>second.mediaCommand('canvas.media.generate',{...f.submission,requestId:'request-2'}),/revision conflict/);
  assert.equal(f.tasks.length,1);assert.deepEqual(f.calls,['save','media.generate','save']);
  await Promise.all([first.dispose(),second.dispose()]);
});

test('a lost reservation save response reveals the reserved request without submitting it',async()=>{
  const f=fixture(),controller=new StudioController(f.api);
  f.setLoseSaveResponse();await controller.load();
  try{
    await assert.rejects(()=>controller.mediaCommand('canvas.media.generate',f.submission),/save response lost/);
    assert.deepEqual(f.calls,['save']);
    const project=controller.getSnapshot().snapshot!.project!;
    const node=reconcileCanvasWithProject(project).nodes.find(node=>node.id==='ai-node')!;
    const request=canvasMediaRequest(node,project.id)!;
    assert.equal(request.requestId,f.submission.requestId);
    await controller.mediaCommand('canvas.media.generate',{...f.submission,previousRequestId:request.requestId});
    assert.equal(f.tasks.length,1);
    assert.deepEqual(f.calls,['save','media.list','media.generate']);
  }finally{await controller.dispose();}
});

test('authorization comes after the reservation and before generation; failed saves or grants do not submit',async()=>{
  const f=fixture(),controller=new StudioController(f.api);await controller.load();
  f.setFailAuthorization();
  await assert.rejects(()=>controller.mediaCommand('canvas.media.generate',{...f.submission,destination:{model:'test'}}),/未提交生成/);
  assert.deepEqual(f.calls,['save','media.authorize-upload']);assert.equal(f.tasks.length,0);
  const g=fixture(),blocked=new StudioController(g.api);await blocked.load();g.setFailBeforeSave();
  await assert.rejects(()=>blocked.mediaCommand('canvas.media.generate',{...g.submission,destination:{model:'test'}}),/revision conflict/);
  assert.deepEqual(g.calls,['save']);assert.equal(g.tasks.length,0);
  await Promise.all([controller.dispose(),blocked.dispose()]);
});

test('reconnect while reading history cannot submit a reservation against a newer revision',async()=>{
  const f=fixture();
  let pauseHistory=false,external:StudioSnapshot|undefined,enter!:()=>void,release!:()=>void;
  const entered=new Promise<void>(resolve=>{enter=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});
  const api={async call(endpoint:string,payload?:unknown){
    if(endpoint==='history'&&pauseHistory){pauseHistory=false;enter();await gate;}
    if(endpoint==='catalog'&&external)return structuredClone(external);
    return f.api.call(endpoint,payload);
  }} as StudioApi;
  const controller=new StudioController(api);await controller.load();
  try{
    pauseHistory=true;
    const submission=assert.rejects(controller.mediaCommand('canvas.media.generate',f.submission),/版本已变化/);
    await entered;
    external=structuredClone(controller.getSnapshot().snapshot!);
    external.project!.revision++;
    const canvas=reconcileCanvasWithProject(external.project!);
    canvas.nodes=canvas.nodes.filter(node=>node.id!==f.submission.nodeId);
    external.project!.extensions.canvas=canvas;
    await controller.load();
    release();
    await submission;
    assert.equal(f.tasks.length,0);
    assert.deepEqual(f.calls,['save']);
  }finally{release();await controller.dispose();}
});

test('a delayed media refresh cannot restore the previous visible project after reconnect',async()=>{
  const f=fixture();
  let replacement:StudioSnapshot|undefined,enter!:()=>void,release!:()=>void;
  const entered=new Promise<void>(resolve=>{enter=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});
  const api={async call(endpoint:string,payload?:unknown){
    if(endpoint==='media.apply')return {phase:'complete'};
    if(endpoint==='current'){enter();await gate;}
    if(endpoint==='catalog'&&replacement)return structuredClone(replacement);
    return f.api.call(endpoint,payload);
  }} as StudioApi;
  const controller=new StudioController(api);await controller.load();
  try{
    const adoption=controller.mediaCommand<{phase:string}>('media.apply',{projectId:f.project.id},true);
    await entered;
    replacement={...controller.getSnapshot().snapshot!,project:createProject('另一工程')};
    await controller.load();
    release();
    assert.equal((await adoption).phase,'complete');
    assert.equal(controller.getSnapshot().snapshot?.project?.id,replacement.project?.id);
  }finally{release();await controller.dispose();}
});
