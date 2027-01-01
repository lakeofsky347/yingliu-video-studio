import test from 'node:test';
import assert from 'node:assert/strict';
import {createProject} from '../src/core/index.ts';
import {DshSceneGenerator} from '../src/host/generator.ts';
import {ProjectHub} from '../src/host/project-hub.ts';
import type {HostContext} from '../src/host/platform.ts';
import type {WorkflowRequest} from '../src/workflows/contracts.ts';

type StreamRequest=Parameters<HostContext['llm']['stream']>[0];
type StreamChunk={type:string;text?:string;reason?:{kind:string}};
const route={provider:'fixture-provider',model:'fixture-chat'};
const workflow:WorkflowRequest={projectId:'fixture-project',expectedRevision:1,prompt:'Describe the frame',visual:'code',narration:false,review:true,allowImageUpload:true,textRoute:route,ownerSessionId:'fixture-session'};
const frame={bytes:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jCZkAAAAASUVORK5CYII=','base64'),mime:'image/png'};
const stop={type:'finish',reason:{kind:'stop'}};
const delta=(text:string):StreamChunk=>({type:'text-delta',text});

function fixture(chunks:StreamChunk[],catalog?:string[],resolved?:string[]){
  const lists:string[]=[],streams:StreamRequest[]=[],saved:unknown[]=[];
  const ctx={llm:{
    listProviders:()=>[],
    async listModels(provider){lists.push(provider);return [{id:route.model,name:'Fixture',inputModalities:catalog}];},
    async resolveModelInfo(){return {inputModalities:resolved};},
    async *stream(request){streams.push(request);yield* chunks;},
  },get:name=>name==='attachments'?{async saveImage(image:unknown){saved.push(image);return {index:saved.length};}}:undefined,
  connection:{fetch:{register:()=>async()=>{}}},effect:()=>{}} satisfies HostContext;
  // Invoke the existing workflow callback without creating a project, initializing a service, or opening a socket.
  const workflowText=ProjectHub.prototype['workflowText'].bind({ctx} as unknown as ProjectHub);
  return {ctx,lists,streams,saved,workflowText};
}

test('explicit DSH route streams text and appends only the frames supplied for vision',async()=>{
  const h=fixture([delta('{"result":'),{type:'reasoning-delta',text:'internal'},delta('true}'),stop],['text'],['text','image']);
  const signal=new AbortController().signal;
  assert.equal(await h.workflowText('director',workflow.prompt,signal,workflow),'{"result":true}');
  assert.equal(await h.workflowText('vision',workflow.prompt,signal,workflow,[frame]),'{"result":true}');
  assert.deepEqual(h.lists,[route.provider,route.provider]);
  assert.equal(h.streams.length,2);
  assert.equal(h.streams[0]?.provider,route.provider);
  assert.equal(h.streams[1]?.model,route.model);
  assert.equal(h.streams[1]?.sessionId,workflow.ownerSessionId);
  assert.deepEqual((h.streams[0]?.messages[0] as {content:unknown[]}).content,[{type:'text',text:workflow.prompt}]);
  assert.deepEqual((h.streams[1]?.messages[0] as {content:unknown[]}).content,[{type:'text',text:workflow.prompt},{type:'image',attachment:{index:1}}]);
  assert.deepEqual(h.saved,[{data:frame.bytes,mediaType:frame.mime,name:'协作关键帧-1.png'}]);
});

test('missing routes and invalid vision consent or inputs stop before any DSH lookup',async()=>{
  const h=fixture([stop],['text','image'],['text','image']);
  const signal=new AbortController().signal;
  const requests:[WorkflowRequest,{bytes:Uint8Array;mime:string}[]][]=[
    [{...workflow,textRoute:undefined},[frame]],
    [{...workflow,allowImageUpload:false},[frame]],
    [workflow,[]],
    [workflow,[frame,frame,frame,frame]],
    [workflow,[{...frame,bytes:new Uint8Array()}]],
    [workflow,[{...frame,bytes:new Uint8Array(6*1024*1024+1)}]],
  ];
  for(const [request,images] of requests)await assert.rejects(h.workflowText('vision',workflow.prompt,signal,request,images),{submissionUncertain:false});
  await assert.rejects(h.workflowText('director',workflow.prompt,AbortSignal.abort(),workflow),{submissionUncertain:false});
  assert.deepEqual([h.lists.length,h.saved.length,h.streams.length],[0,0,0]);
});

test('vision requires declared image capability and text rejects explicit incompatible modalities',async()=>{
  const h=fixture([stop],['text','image'],['text']);
  await assert.rejects(h.workflowText('vision',workflow.prompt,new AbortController().signal,workflow,[frame]),/未声明图片理解能力/);
  const text=fixture([stop],['audio'],['audio']);
  await assert.rejects(text.workflowText('scene',workflow.prompt,new AbortController().signal,workflow),/未声明文本输入能力/);
  assert.deepEqual([h.saved.length,h.streams.length,text.saved.length,text.streams.length],[0,0,0,0]);
});

test('both text consumers require a natural stop with no subsequent content',async()=>{
  const project=createProject('Fixture');
  const body=JSON.stringify({shots:[{title:'Fixture',durationSeconds:30}]});
  const variants:[StreamChunk[],RegExp][]=[
    [[delta(body)],/没有返回完整结果/],
    [[delta(body),{type:'finish',reason:{kind:'max-tokens'}}],/上限|未完整结束/],
    [[delta(body),stop,delta('unexpected')],/结束后继续返回文本/],
    [[delta('a'.repeat(1_000_001)),stop],/输出超出工作流限制/],
  ];
  for(const [chunks,message] of variants){
    const h=fixture(chunks);
    const generator=new DshSceneGenerator(h.ctx,()=>'/unused');
    const signal=new AbortController().signal;
    await assert.rejects(generator.storyboard(project,route,signal),message);
    await assert.rejects(h.workflowText('director',workflow.prompt,signal,workflow),message);
  }
  const valid=fixture([delta(body),stop,{type:'usage'}]);
  const shots=await new DshSceneGenerator(valid.ctx,()=>'/unused').storyboard(project,route,new AbortController().signal);
  assert.equal(shots[0]?.title,'Fixture');
});

test('ordinary DSH vision generation rejects an out-of-project image before attachment or stream',async()=>{
  const h=fixture([stop],['text','image'],['text','image']);
  const project=createProject('Fixture');
  project.assets.push({id:'fixture-image',kind:'image',name:'Fixture',description:'',path:'../outside.png',mime:'image/png'});
  const generator=new DshSceneGenerator(h.ctx,()=>'/unused');
  await assert.rejects(generator.storyboard(project,route,new AbortController().signal),/Invalid project-relative path/);
  assert.deepEqual([h.saved.length,h.streams.length],[0,0]);
});
