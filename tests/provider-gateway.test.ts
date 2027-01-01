import assert from 'node:assert/strict';
import test from 'node:test';
import type { AdapterContext, AdapterInput } from '../src/models/adapters/media.ts';
import { parseRemoteJob } from '../src/models/adapters/media.ts';
import { cancelGeneration, pollGeneration, submitGeneration } from '../src/models/adapters/official.ts';
import { ALLOWED_VIDEO_PARAMETERS, getMediaCapabilities, MediaCapabilityError } from '../src/models/capabilities.ts';
import type { ResolvedModel } from '../src/models/contracts.ts';

function fixture(protocol:'video-gateway'|'replicate-lipsync',responses: (() => Response)[] = []) {
  const replicate=protocol==='replicate-lipsync';
  const model=replicate?'sync/lipsync-2':'configured-gateway-model';
  const resolved:ResolvedModel={
    connection:{id:'provider',name:'fixture',protocol,baseUrl:replicate?'https://replicate.invalid/v1':'https://gateway.invalid/',auth:'bearer',credentialRef:'fixture',enabled:true,revision:1,requestTimeoutMs:1000,concurrency:1},
    model:{id:'model',connectionId:'provider',model,name:model,enabled:true,inputModalities:replicate?['video','audio']:['text','image'],outputModalities:['video'],parameters:{}},
  };
  const calls:{url:string;init?:RequestInit}[]=[];
  const context:AdapterContext={connection:resolved.connection,key:'fixture-token',signal:new AbortController().signal,fetch:async(url,init)=>{
    calls.push({url:String(url),init});
    const reply=responses.shift();
    assert.ok(reply,'unexpected HTTP request');
    return reply();
  }};
  const input:AdapterInput={clientRequestId:'take:01',model:resolved.model,prompt:'fixture',operation:replicate?'lip-sync-video':'text-to-video',parameters:{},inputs:replicate?[
    {type:'video',dataUrl:'data:video/mp4;base64,YWJj'},
    {type:'audio',dataUrl:'data:audio/wav;base64,ZGVm'},
  ]:[]};
  return {resolved,input,context,calls};
}

const queued=()=>Response.json({jobId:'render/1',status:'queued'});
const unsupported=(error:unknown)=>error instanceof MediaCapabilityError&&error.submissionUncertain===false;

test('gateway v1 keeps parameters and references and recovers by GET without repeating submission',async()=>{
  const output={url:'https://gateway.invalid/result.webm',mimeType:'video/webm'};
  const f=fixture('video-gateway',[()=>{throw new TypeError('lost submit response');},queued,()=>Response.json({jobId:'render/1',status:'succeeded',artifacts:[output],usage:{cost:0,currency:'USD'}})]);
  const inputs=['YWJj','ZGVm','Z2hp'].map(base64=>({type:'image' as const,dataUrl:'data:image/png;base64,'+base64}));
  const parameters={durationSeconds:0.5,width:777,fps:29.97,seed:-1,aspectRatio:'custom',negativePrompt:'blur'};
  await assert.rejects(submitGeneration(f.context,{...f.input,operation:'image-to-video',inputs,referenceRoles:['reference','reference','reference'],parameters}),{name:'TypeError'});
  assert.deepEqual(JSON.parse(String(f.calls[0]?.init?.body)),{clientRequestId:f.input.clientRequestId,model:f.input.model.model,operation:'image-to-video',prompt:f.input.prompt,inputs,parameters});
  assert.deepEqual(await pollGeneration(f.context,'video-gateway','image-to-video',undefined,f.input.clientRequestId),{jobId:'render/1',status:'queued'});
  const final=await pollGeneration(f.context,'video-gateway','image-to-video','render/1',f.input.clientRequestId);
  assert.deepEqual(final?.artifacts,[output]);
  assert.deepEqual(final?.usage,{cost:0,currency:'USD'});
  assert.deepEqual(f.calls.map(({url,init})=>[init?.method,url]),[
    ['POST','https://gateway.invalid/v1/media/jobs'],
    ['GET','https://gateway.invalid/v1/media/jobs?clientRequestId=take%3A01'],
    ['GET','https://gateway.invalid/v1/media/jobs/render%2F1'],
  ]);
});

test('gateway returns lookup misses and distinguishes cancellation acknowledgment from rejection',async()=>{
  const f=fixture('video-gateway',[()=>Response.json({error:'missing'},{status:404}),()=>Response.json(null),()=>Response.json({jobId:'render/1',status:'running'}),()=>new Response(null,{status:405}),()=>Response.json({jobId:'render/1',status:'cancelled'})]);
  f.context.connection.baseUrl='https://gateway.invalid/v1/';
  assert.equal(await pollGeneration(f.context,'video-gateway','text-to-video',undefined,'take-01'),null);
  assert.equal(await pollGeneration(f.context,'video-gateway','text-to-video',undefined,'take-01'),null);
  assert.equal((await cancelGeneration(f.context,'video-gateway','render/1')).status,'running');
  await assert.rejects(cancelGeneration(f.context,'video-gateway','render/1'),{httpStatus:405});
  assert.equal((await cancelGeneration(f.context,'video-gateway','render/1')).status,'cancelled');
  assert.equal(f.calls[2]?.url,'https://gateway.invalid/v1/media/jobs/render%2F1/cancel');
});

test('gateway rejects malformed mapped fields and mismatched poll or cancel receipts',async()=>{
  for(const patch of [
    {status:['queued']},{status:'succeeded'},{progress:2},{usage:{cost:-1}},{usage:{currency:'usd'}},
    {artifacts:[{url:'file:///tmp/demo.mp4',mimeType:'video/mp4'}]},
    {artifacts:[{url:'https://user:pw@gateway.invalid/demo.mp4',mimeType:'video/mp4'}]},
    {artifacts:[{url:'https://gateway.invalid/demo.png',mimeType:'image/png'}]},
  ])assert.throws(()=>parseRemoteJob({jobId:'x',status:'queued',...patch}));
  const f=fixture('video-gateway',[queued,queued]);
  await assert.rejects(pollGeneration(f.context,'video-gateway','text-to-video','other','take'),/任务 ID 与请求不一致/);
  await assert.rejects(cancelGeneration(f.context,'video-gateway','other'),/任务 ID 与请求不一致/);
});

test('gateway validates submit fields and unsupported parameters before HTTP',async()=>{
  const f=fixture('video-gateway');
  const invalid:Partial<AdapterInput>[]=[{clientRequestId:'?.bad'},{prompt:' '},{prompt:'字'.repeat(20001)},{parameters:{temperature:0}},{parameters:{width:12.5}},{parameters:{durationSeconds:0}}];
  for(const patch of invalid){
    await assert.rejects(submitGeneration(f.context,{...f.input,...patch}),unsupported);
  }
  await assert.rejects(pollGeneration(f.context,'video-gateway','text-to-video','..','take'),unsupported);
  assert.equal(f.calls.length,0);
});

const upload=(name:string)=>()=>Response.json({urls:{get:'https://files.invalid/'+name}});

test('Replicate sends official mode, expressiveness and active speaker fields and tracks the returned id',async()=>{
  const f=fixture('replicate-lipsync',[upload('video.mp4'),upload('voice.wav'),()=>Response.json({id:'prediction',status:'starting'}),()=>Response.json({id:'prediction',status:'processing'}),()=>Response.json({id:'prediction',status:'succeeded',output:'https://delivery.invalid/out.mp4'})]);
  const cap=getMediaCapabilities(f.resolved);
  assert.equal(cap.verification.level,'documentation-checked');
  assert.deepEqual(cap.parameters,['syncMode','temperature','activeSpeaker']);
  assert.ok(cap.parameters.every(key=>(ALLOWED_VIDEO_PARAMETERS as readonly string[]).includes(key)));
  assert.deepEqual(cap.recovery,{lookupByClientRequestId:false,automaticResubmit:false});
  assert.equal((await submitGeneration(f.context,{...f.input,parameters:{syncMode:'remap',temperature:0,activeSpeaker:false}})).status,'queued');
  assert.deepEqual(f.calls.slice(0,2).map(({init})=>((init?.body as FormData).get('content') as File).type),['video/mp4','audio/wav']);
  assert.equal(f.calls[2]?.url,'https://replicate.invalid/v1/models/sync/lipsync-2/predictions');
  assert.deepEqual(JSON.parse(String(f.calls[2]?.init?.body)),{input:{video:'https://files.invalid/video.mp4',audio:'https://files.invalid/voice.wav',sync_mode:'remap',temperature:0,active_speaker:false}});
  assert.equal(await pollGeneration(f.context,'replicate-lipsync','lip-sync-video',undefined,f.input.clientRequestId),null);
  assert.equal(f.calls.length,3);
  assert.equal((await pollGeneration(f.context,'replicate-lipsync','lip-sync-video','prediction',f.input.clientRequestId))?.status,'running');
  assert.deepEqual((await pollGeneration(f.context,'replicate-lipsync','lip-sync-video','prediction',f.input.clientRequestId))?.artifacts,[{url:'https://delivery.invalid/out.mp4',mimeType:'video/mp4'}]);
});

test('Replicate rejects unsupported or out-of-range input before file uploads',async()=>{
  const f=fixture('replicate-lipsync');
  const invalid:AdapterInput['parameters'][]=[{syncMode:'invalid'},{temperature:-0.1},{temperature:1.1},{temperature:'0.5'},{activeSpeaker:'true'},{mode:'loop'},{durationSeconds:4}];
  for(const parameters of invalid){
    await assert.rejects(submitGeneration(f.context,{...f.input,parameters}),unsupported);
  }
  await assert.rejects(submitGeneration(f.context,{...f.input,inputs:[...f.input.inputs].reverse()}),unsupported);
  await assert.rejects(submitGeneration(f.context,{...f.input,model:{...f.input.model,model:'sync/unverified-model'}}),unsupported);
  assert.equal(f.calls.length,0);
});

test('Replicate reports remote failure and cancellation, and rejects unusable or mismatched receipts',async()=>{
  const f=fixture('replicate-lipsync',[
    ()=>Response.json({id:'prediction',status:'failed',error:'Unreadable audio'}),
    ()=>Response.json({id:'prediction',status:'succeeded',output:['https://delivery.invalid/legacy.mp4']}),
    ()=>Response.json({id:'prediction',status:'succeeded',output:'file:///nope.mp4'}),
    ()=>Response.json({id:'different',status:'canceled'}),
    ()=>Response.json({id:'prediction',status:'canceled'}),
  ]);
  const poll=()=>pollGeneration(f.context,'replicate-lipsync','lip-sync-video','prediction','take');
  assert.deepEqual(await poll(),{jobId:'prediction',status:'failed',error:'Unreadable audio'});
  assert.equal((await poll())?.artifacts?.[0]?.url,'https://delivery.invalid/legacy.mp4');
  await assert.rejects(poll(),/有效视频地址/);
  await assert.rejects(cancelGeneration(f.context,'replicate-lipsync','prediction'),/任务 ID 与请求不一致/);
  assert.equal((await cancelGeneration(f.context,'replicate-lipsync','prediction')).status,'cancelled');
  assert.equal(f.calls[4]?.url,'https://replicate.invalid/v1/predictions/prediction/cancel');
  assert.equal(f.calls[4]?.init?.method,'POST');
  assert.equal(f.calls[4]?.init?.body,undefined);
});

test('Replicate distinguishes upload failure from losing the prediction submission response',async()=>{
  const before=fixture('replicate-lipsync',[()=>new Response(null,{status:400})]);
  await assert.rejects(submitGeneration(before.context,before.input),{httpStatus:400,submissionUncertain:false});
  assert.equal(before.calls.length,1);
  const after=fixture('replicate-lipsync',[upload('video.mp4'),upload('voice.wav'),()=>{throw new TypeError('lost');}]);
  await assert.rejects(submitGeneration(after.context,after.input),(error:unknown)=>error instanceof TypeError&&!('submissionUncertain' in error));
  assert.equal(await pollGeneration(after.context,'replicate-lipsync','lip-sync-video',undefined,after.input.clientRequestId),null);
  assert.equal(after.calls.length,3);
});
