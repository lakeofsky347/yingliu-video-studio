import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModelProtocol, ResolvedModel } from '../src/models/contracts.ts';
import { getMediaCapabilities, MediaCapabilityError, validateMediaRequest } from '../src/models/capabilities.ts';
import { cancelGeneration, submitGeneration, pollGeneration } from '../src/models/adapters/official.ts';
import { generateImage, submitVideo } from '../src/models/adapters/media.ts';
import type { AdapterContext, AdapterInput } from '../src/models/adapters/media.ts';

const image={type:'image' as const,dataUrl:'data:image/png;base64,YWJj'};
const native:ModelProtocol[]=['openai-videos','kling-video','minimax-video','volc-video','dashscope-video','gemini-video'];
function resolved(protocol:ModelProtocol,model='test-model'):ResolvedModel {
  return {connection:{id:'connection',name:'fixture',protocol,baseUrl:'https://fixture.invalid/v1',auth:'none',credentialRef:'none',enabled:true,revision:1,requestTimeoutMs:5000,concurrency:1},model:{id:'model',connectionId:'connection',model,name:model,enabled:true,inputModalities:['text','image'],outputModalities:['images','gemini-image','volc-image','dashscope-image'].includes(protocol)?['image']:['video'],parameters:{}}};
}
function request(value:ResolvedModel,patch:Partial<AdapterInput>={}):AdapterInput {
  return {model:value.model,clientRequestId:'fixture-request',operation:'text-to-video',prompt:'纸船',inputs:[],parameters:{},...patch};
}
function harness(value:ResolvedModel,response:unknown={id:'task',status:'queued'}) {
  const calls:{url:string;init:RequestInit|undefined}[]=[];
  const context:AdapterContext={connection:value.connection,signal:new AbortController().signal,fetch:async(url,init)=>{calls.push({url:String(url),init});return new Response(JSON.stringify(response),{status:200});}};
  return {context,calls,body:()=>JSON.parse(String(calls[0]?.init?.body))};
}
const safelyRejected=(error:unknown)=>error instanceof MediaCapabilityError&&error.code==='UNSUPPORTED_MEDIA_CAPABILITY'&&error.submissionUncertain===false;

test('Seedance encodes ordered first and last frames and gateway v1 rejects the new operation',async()=>{
  const value=resolved('volc-video','doubao-seedance-2-5-260628'),h=harness(value);
  const input=request(value,{operation:'first-last-frame-video',inputs:[image,{...image,dataUrl:'data:image/png;base64,ZGVm'}],referenceRoles:['first_frame','last_frame']});
  await assert.rejects(submitGeneration(h.context,{...input,referenceRoles:['last_frame','first_frame']}),safelyRejected);
  await submitGeneration(h.context,input);
  assert.deepEqual(h.body().content.slice(1).map((part:{role:string})=>part.role),['first_frame','last_frame']);
  const gateway=resolved('video-gateway'),legacy=harness(gateway);
  await assert.rejects(submitGeneration(legacy.context,{...input,model:gateway.model}),safelyRejected);
  assert.equal(legacy.calls.length,0);
});

test('Gemini image composition sends all images as ordered inline parts',async()=>{
  const value=resolved('gemini-image','gemini-3.1-flash-image'),h=harness(value,{candidates:[{content:{parts:[{inlineData:{data:'YWJj',mimeType:'image/png'}}]}}]});
  const output=await submitGeneration(h.context,request(value,{operation:'image-compose',inputs:[image,{...image,dataUrl:'data:image/png;base64,ZGVm'}]}));
  assert.equal(output.status,'succeeded');
  assert.deepEqual(h.body().contents[0].parts.slice(1).map((part:{inlineData:{data:string}})=>part.inlineData.data),['YWJj','ZGVm']);
});

test('Replicate lip sync accepts one MP4 and one WAV and creates a pollable prediction',async()=>{
  const value=resolved('replicate-lipsync','sync/lipsync-2');
  value.model.inputModalities=['video','audio'];
  const uploads:string[]=[];
  const context:AdapterContext={connection:value.connection,signal:new AbortController().signal,
    fetch:async(raw,init)=>{
      const url=new URL(String(raw));
      if(url.pathname.endsWith('/files')){
        const file=(init?.body as FormData).get('content') as File;
        uploads.push(file.type);
        return Response.json({urls:{get:'https://files.fixture.invalid/'+file.name}});
      }
      if(url.pathname.endsWith('/models/sync/lipsync-2/predictions')){
        assert.deepEqual(JSON.parse(String(init?.body)),{input:{video:'https://files.fixture.invalid/video.mp4',audio:'https://files.fixture.invalid/voice.wav'}});
        return Response.json({id:'clip',status:'starting'});
      }
      assert.equal(url.pathname,'/v1/predictions/clip');
      return Response.json({id:'clip',status:'succeeded',output:'https://files.fixture.invalid/final.mp4'});
    }};
  const inputs=[{type:'video',dataUrl:'data:video/mp4;base64,YWJj'},{type:'audio',dataUrl:'data:audio/wav;base64,YWJj'}] as AdapterInput['inputs'];
  await assert.rejects(submitGeneration(context,request(value,{operation:'lip-sync-video',inputs:[inputs[0]!]})),safelyRejected);
  assert.equal(uploads.length,0);
  const queued=await submitGeneration(context,request(value,{operation:'lip-sync-video',inputs}));
  assert.equal(queued.status,'queued');
  assert.deepEqual(uploads,['video/mp4','audio/wav']);
  assert.equal((await pollGeneration(context,value.connection.protocol,'lip-sync-video',queued.jobId,'request'))?.artifacts?.[0]?.mimeType,'video/mp4');
});

for(const protocol of native)test(protocol+' rejects multiple references before HTTP rather than taking the first',async()=>{
  const value=resolved(protocol),h=harness(value);
  await assert.rejects(submitGeneration(h.context,request(value,{operation:'image-to-video',inputs:[image,image]})),safelyRejected);
  assert.equal(h.calls.length,0);
});

test('explicit reference roles, unsupported modalities, missing images and audio requirements fail closed',async()=>{
  const value=resolved('volc-video'),h=harness(value);
  for(const patch of [
    {inputs:[image],referenceRoles:['last_frame']},
    {inputs:[image],referenceRoles:['character']},
    {inputs:[image],referenceRoles:['style']},
    {inputs:[image],referenceRoles:['layout']},
    {inputs:[image],referenceRoles:['unrecognized-role']},
    {inputs:[image],referenceRoles:[]},
    {inputs:[{...image,role:'first_frame'}],referenceRoles:['last_frame']},
    {inputs:[{...image,type:'audio' as const}]},
    {inputs:[{...image,type:'video' as const}]},
    {inputs:[{...image,dataUrl:'https://unapproved.invalid/image.png'}]},
    {inputs:[]},
  ])await assert.rejects(submitGeneration(h.context,request(value,{operation:'image-to-video',...patch})),safelyRejected);
  await assert.rejects(submitGeneration(h.context,request(value,{requiresAudio:true})),safelyRejected);
  assert.equal(h.calls.length,0);
});

test('effective capabilities identify exact model evidence without claiming live-provider validation',()=>{
  const sora=getMediaCapabilities(resolved('openai-videos','sora-2'));
  const pro=getMediaCapabilities(resolved('openai-videos','sora-2-pro'));
  const unknown=getMediaCapabilities(resolved('openai-videos','custom-sora-alias'));
  assert.equal(sora.verification.modelRecognized,true);assert.equal(sora.verification.realProviderTested,false);
  assert.equal(sora.verification.level,'documentation-checked');assert.equal(unknown.verification.level,'adapter-contract');
  assert.ok(!sora.sizes!.includes('1792x1024'));assert.ok(pro.sizes!.includes('1792x1024'));
  assert.equal(pro.recovery.automaticResubmit,false);
  assert.equal(getMediaCapabilities(resolved('video-gateway')).recovery.lookupByClientRequestId,true);
  const changed=getMediaCapabilities(resolved('openai-videos','sora-2'));changed.parameters.push('fps');
  assert.equal(getMediaCapabilities(resolved('openai-videos','sora-2')).parameters.includes('fps'),false);
  const textOnly=resolved('openai-videos','sora-2');textOnly.model.inputModalities=['text'];
  assert.deepEqual(getMediaCapabilities(textOnly).operations,['text-to-video']);assert.equal(getMediaCapabilities(textOnly).references.max,0);
});

test('unsupported parameters and fractional native durations are rejected with zero HTTP',async()=>{
  for(const [protocol,parameters] of [
    ['openai-videos',{fps:24}],['kling-video',{width:1280,height:720}],
    ['minimax-video',{aspectRatio:'16:9'}],['volc-video',{fps:24}],
    ['dashscope-video',{aspectRatio:'16:9'}],['gemini-video',{fps:24}],
    ['gemini-image',{size:'1024x1024'}],['images',{unknown:'value'}],
  ] as [ModelProtocol,Record<string,string|number|boolean>][]){
    const value=resolved(protocol),h=harness(value);
    await assert.rejects(submitGeneration(h.context,request(value,{operation:protocol==='images'||protocol==='gemini-image'?'text-to-image':'text-to-video',parameters})),safelyRejected);
    assert.equal(h.calls.length,0,protocol);
  }
  for(const protocol of native)assert.throws(()=>validateMediaRequest(resolved(protocol),{operation:'text-to-video',parameters:{durationSeconds:4.4}}),safelyRejected);
});

test('Sora maps aspect ratio to a supported size and preserves duration without rounding',async()=>{
  const value=resolved('openai-videos','sora-2'),h=harness(value);
  await submitGeneration(h.context,request(value,{parameters:{durationSeconds:8,aspectRatio:'16:9'}}));
  assert.equal(h.body().size,'1280x720');assert.equal(h.body().seconds,'8');
  for(const parameters of [{durationSeconds:5},{width:1920,height:1080},{width:720},{aspectRatio:'1:1'},{width:720,height:1280,aspectRatio:'16:9'}] as Record<string,string|number|boolean>[])assert.throws(()=>validateMediaRequest(value,{operation:'text-to-video',parameters}),safelyRejected);
  validateMediaRequest(value,{operation:'text-to-video',parameters:{width:1280,height:720,aspectRatio:'16:9'}});
});

test('Sora image-to-video sends exactly one validated first frame as multipart',async()=>{
  const value=resolved('openai-videos','sora-2'),h=harness(value);
  await submitGeneration(h.context,request(value,{operation:'image-to-video',inputs:[image],referenceRoles:['first_frame'],parameters:{durationSeconds:4,aspectRatio:'9:16'}}));
  const form=h.calls[0]!.init!.body as FormData;
  assert.ok(form instanceof FormData);assert.equal(form.get('size'),'720x1280');assert.equal(form.get('seconds'),'4');assert.ok(form.get('input_reference') instanceof Blob);
});

test('Seedance maps duration, ratio, seed and first-frame role and applies exact model constraints',async()=>{
  const value=resolved('volc-video','doubao-seedance-2-5-260628'),h=harness(value);
  await submitGeneration(h.context,request(value,{operation:'image-to-video',inputs:[image],referenceRoles:['first_frame'],parameters:{durationSeconds:10,aspectRatio:'adaptive',seed:0}}));
  assert.equal(h.body().duration,10);assert.equal(h.body().ratio,'adaptive');assert.equal(h.body().seed,0);
  assert.equal(h.body().content[1].role,'first_frame');assert.equal(h.body().content[1].image_url.url,image.dataUrl);
  assert.throws(()=>validateMediaRequest(value,{operation:'image-to-video',imageAssetIds:['one'],parameters:{aspectRatio:'16:9'}}),safelyRejected);
  assert.throws(()=>validateMediaRequest(value,{operation:'text-to-video',parameters:{durationSeconds:31}}),safelyRejected);
  assert.throws(()=>validateMediaRequest(resolved('volc-video','doubao-seedance-2-0-260128'),{operation:'text-to-video',parameters:{durationSeconds:20}}),safelyRejected);
});

test('documented Wan t2v models encode exact dimensions instead of an invalid ratio field',async()=>{
  const value=resolved('dashscope-video','wan2.6-t2v'),h=harness(value,{output:{task_id:'wan-task',task_status:'PENDING'}});
  await submitGeneration(h.context,request(value,{parameters:{durationSeconds:8,width:1280,height:720,seed:0,negativePrompt:'blur'}}));
  assert.deepEqual(h.body().parameters,{duration:8,size:'1280*720',seed:0});assert.equal(h.body().input.negative_prompt,'blur');
  assert.equal(h.body().parameters.ratio,undefined);
  assert.throws(()=>validateMediaRequest(value,{operation:'image-to-video',imageAssetIds:['one']}),safelyRejected);
  assert.throws(()=>validateMediaRequest(resolved('dashscope-video','wan2.2-t2v-plus'),{operation:'text-to-video',parameters:{durationSeconds:10}}),safelyRejected);
});

test('gateway retains all three untyped v1 references and every legacy parameter unchanged',async()=>{
  const value=resolved('video-gateway'),h=harness(value,{jobId:'gateway-task',status:'queued'});
  const parameters={durationSeconds:0.5,width:777,height:555,fps:29.97,aspectRatio:'custom',seed:-1,negativePrompt:'blur'};
  const input=request(value,{operation:'image-to-video',inputs:[image,image,image],referenceRoles:['reference','reference','reference'],parameters});
  await submitGeneration(h.context,input);
  assert.deepEqual(h.body(),{clientRequestId:input.clientRequestId,model:value.model.model,operation:input.operation,prompt:input.prompt,inputs:[image,image,image],parameters});
  assert.equal(h.body().referenceRoles,undefined);assert.equal(h.body().requiresAudio,undefined);
});

test('public adapter entry points cannot bypass operation, protocol, input or parameter checks',async()=>{
  const images=resolved('images'),ih=harness(images),video=resolved('video-gateway'),vh=harness(video);
  await assert.rejects(generateImage(ih.context,request(images,{operation:'text-to-image',inputs:[image]})),safelyRejected);
  await assert.rejects(generateImage(ih.context,request(images,{operation:'text-to-image',parameters:{model:'override'}})),safelyRejected);
  await assert.rejects(submitVideo(ih.context,request(images,{operation:'text-to-image'})),safelyRejected);
  await assert.rejects(generateImage(vh.context,request(video,{operation:'text-to-image'})),safelyRejected);
  await assert.rejects(submitVideo(vh.context,request(video,{operation:'image-to-video',inputs:[image],referenceRoles:['last_frame']})),safelyRejected);
  assert.equal(ih.calls.length+vh.calls.length,0);
});

test('native unknown submissions never POST again and submission transport failures are not labelled safely unsubmitted',async()=>{
  for(const protocol of native){
    const value=resolved(protocol),h=harness(value);
    assert.equal(await pollGeneration(h.context,protocol,'text-to-video',undefined,'same-request'),null);
    assert.equal(h.calls.length,0);
  }
  const value=resolved('openai-videos','sora-2');let posts=0;
  const context:AdapterContext={connection:value.connection,signal:new AbortController().signal,fetch:async()=>{posts++;throw new TypeError('response lost');}};
  await assert.rejects(submitGeneration(context,request(value)),e=>e instanceof TypeError&&(e as TypeError&{submissionUncertain?:boolean}).submissionUncertain!==false);
  assert.equal(posts,1);
});

test('malformed native response cannot manufacture a pollable Kling task ID',async()=>{
  const value=resolved('kling-video'),h=harness(value,{data:{task_status:'submitted'}});
  await assert.rejects(submitGeneration(h.context,request(value)),/任务 ID/);assert.equal(h.calls.length,1);
});

test('audio output requirements use concrete model evidence rather than arbitrary output modality claims',()=>{
  const unknown=resolved('gemini-video');unknown.model.outputModalities.push('audio');
  assert.throws(()=>validateMediaRequest(unknown,{operation:'text-to-video',requiresAudio:true}),safelyRejected);
  const known=resolved('gemini-video','veo-3.1-generate-preview');
  assert.equal(validateMediaRequest(known,{operation:'text-to-video',requiresAudio:true}).audio.output,'native');
  assert.ok(getMediaCapabilities(known).verification.notes.some(n=>n.includes('停用')));
});

test('OpenAI Images enforces model-specific parameters, sizes, and b64_json MIME type',async()=>{
  const gpt=resolved('images','gpt-image-1'),gh=harness(gpt,{data:[{b64_json:'YWJj'}]});
  await assert.rejects(submitGeneration(gh.context,request(gpt,{operation:'text-to-image',parameters:{response_format:'url'}})),safelyRejected);
  await assert.rejects(submitGeneration(gh.context,request(gpt,{operation:'text-to-image',parameters:{style:'vivid'}})),safelyRejected);
  assert.equal(gh.calls.length,0);
  const webp=await generateImage(gh.context,request(gpt,{operation:'text-to-image',parameters:{output_format:'webp',size:'1536x1024'}}));
  assert.equal(webp.artifacts?.[0]?.mimeType,'image/webp');
  const jpegH=harness(gpt,{output_format:'jpeg',data:[{b64_json:'YWJj'}]});
  assert.equal((await generateImage(jpegH.context,request(gpt,{operation:'text-to-image'}))).artifacts?.[0]?.mimeType,'image/jpeg');
  const d3=resolved('images','dall-e-3'),d3h=harness(d3,{data:[{url:'https://img.invalid/a.png'}]});
  for(const parameters of [{output_format:'png'},{background:'transparent'},{n:2},{size:'512x512'}] as Record<string,string|number|boolean>[])
    await assert.rejects(submitGeneration(d3h.context,request(d3,{operation:'text-to-image',parameters})),safelyRejected);
  assert.equal(d3h.calls.length,0);
  const d2=resolved('images','dall-e-2');
  assert.throws(()=>validateMediaRequest(d2,{operation:'text-to-image',parameters:{quality:'hd'}}),safelyRejected);
  assert.throws(()=>validateMediaRequest(d2,{operation:'text-to-image',parameters:{style:'natural'}}),safelyRejected);
});

test('Gemini image supports GA compose models, rejects Imagen, and skips thought parts',async()=>{
  for(const model of ['gemini-nano-banana-3','gemini-3-pro-image'])
    assert.ok(getMediaCapabilities(resolved('gemini-image',model)).operations.includes('image-compose'));
  assert.ok(getMediaCapabilities(resolved('gemini-image','gemini-3.1-flash-lite-image')).operations.includes('image-compose'));
  const imagen=resolved('gemini-image','imagen-4.0-generate-001'),ih=harness(imagen);
  await assert.rejects(submitGeneration(ih.context,request(imagen,{operation:'text-to-image'})),safelyRejected);
  assert.equal(ih.calls.length,0);
  const preview=getMediaCapabilities(resolved('gemini-image','gemini-3-pro-image-preview'));
  assert.ok(preview.verification.notes.some(n=>n.includes('停用')));
  const banana=resolved('gemini-image','gemini-nano-banana-3');
  const bh=harness(banana,{candidates:[{content:{parts:[
    {thought:true,inlineData:{data:'VEhPVUdIVA==',mimeType:'image/jpeg'}},
    {inline_data:{data:'RklOQUw=',mime_type:'image/webp'}},
  ]}}]});
  const result=await submitGeneration(bh.context,request(banana,{operation:'text-to-image'}));
  assert.deepEqual(result.artifacts,[{base64:'RklOQUw=',mimeType:'image/webp'}]);
});

test('DashScope routes Wan 2.7, legacy I2V, KF2V, specialized refusals, and UNKNOWN status accurately',async()=>{
  const w27t=resolved('dashscope-video','wan2.7-t2v'),t27h=harness(w27t,{output:{task_id:'t27',task_status:'PENDING'}});
  await assert.rejects(submitGeneration(t27h.context,request(w27t,{operation:'image-to-video',inputs:[image]})),safelyRejected);
  await assert.rejects(submitGeneration(t27h.context,request(w27t,{parameters:{width:1280,height:720}})),safelyRejected);
  await submitGeneration(t27h.context,request(w27t,{parameters:{durationSeconds:6,aspectRatio:'16:9'}}));
  assert.equal(t27h.body().parameters.ratio,'16:9');
  assert.equal(t27h.body().parameters.size,undefined);

  const w27i=resolved('dashscope-video','wan2.7-i2v'),i27h=harness(w27i,{output:{task_id:'i27',task_status:'PENDING'}});
  await assert.rejects(submitGeneration(i27h.context,request(w27i,{operation:'text-to-video'})),safelyRejected);
  await submitGeneration(i27h.context,request(w27i,{operation:'first-last-frame-video',inputs:[image,{...image,dataUrl:'data:image/png;base64,ZGVm'}],referenceRoles:['first_frame','last_frame']}));
  assert.deepEqual(i27h.body().input.media.map((m:{type:string})=>m.type),['first_frame','last_frame']);

  const w26i=resolved('dashscope-video','wan2.6-i2v'),i26h=harness(w26i,{output:{task_id:'i26',task_status:'PENDING'}});
  await assert.rejects(submitGeneration(i26h.context,request(w26i,{operation:'text-to-video'})),safelyRejected);
  await submitGeneration(i26h.context,request(w26i,{operation:'image-to-video',inputs:[image],parameters:{durationSeconds:8,seed:7,negativePrompt:'blur'}}));
  assert.equal(i26h.body().input.img_url,image.dataUrl);
  assert.equal(i26h.body().input.negative_prompt,'blur');
  assert.equal(i26h.body().parameters.seed,7);
  assert.throws(()=>validateMediaRequest(resolved('dashscope-video','wan2.2-i2v-plus'),{operation:'image-to-video',imageAssetIds:['one'],parameters:{durationSeconds:10}}),safelyRejected);

  const kf=resolved('dashscope-video','wan2.2-kf2v-flash'),kfh=harness(kf,{output:{task_id:'kf',task_status:'PENDING'}});
  await assert.rejects(submitGeneration(kfh.context,request(kf,{operation:'text-to-video'})),safelyRejected);
  await assert.rejects(submitGeneration(kfh.context,request(kf,{operation:'image-to-video',inputs:[image]})),safelyRejected);
  await submitGeneration(kfh.context,request(kf,{operation:'first-last-frame-video',inputs:[image,{...image,dataUrl:'data:image/png;base64,ZGVm'}],referenceRoles:['first_frame','last_frame']}));
  assert.match(kfh.calls[0]!.url,/\/services\/aigc\/image2video\/video-synthesis$/);
  assert.equal(kfh.body().input.first_frame_url,image.dataUrl);
  assert.equal(kfh.body().input.last_frame_url,'data:image/png;base64,ZGVm');

  const r2v=resolved('dashscope-video','wan2.6-r2v'),r2vh=harness(r2v);
  await assert.rejects(submitGeneration(r2vh.context,request(r2v,{operation:'text-to-video'})),safelyRejected);
  assert.equal(r2vh.calls.length,0);

  const unknownPoll=harness(w27t,{output:{task_id:'t27',task_status:'UNKNOWN',message:'task expired'}});
  const polled=await pollGeneration(unknownPoll.context,'dashscope-video','text-to-video','t27','req');
  assert.equal(polled?.status,'failed');
  assert.equal(polled?.error,'task expired');
});

test('Seedance enforces model-specific operations, expired polling, and DELETE cancel',async()=>{
  assert.deepEqual(getMediaCapabilities(resolved('volc-video','doubao-seedance-1-0-lite-t2v-250428')).operations,['text-to-video']);
  assert.deepEqual(getMediaCapabilities(resolved('volc-video','doubao-seedance-1-0-lite-i2v-250428')).operations,['image-to-video','first-last-frame-video']);
  assert.equal(getMediaCapabilities(resolved('volc-video','doubao-seedance-2-6-261215')).duration?.max,30);
  const s20=resolved('volc-video','doubao-seedance-2-0-260128');
  assert.ok(getMediaCapabilities(s20).operations.includes('first-last-frame-video'));
  validateMediaRequest(s20,{operation:'image-to-video',imageAssetIds:['one'],parameters:{aspectRatio:'16:9'}});
  const expired=harness(s20,{id:'task-1',status:'expired'});
  const polled=await pollGeneration(expired.context,'volc-video','text-to-video','task-1','req');
  assert.equal(polled?.status,'failed');
  assert.ok(polled?.error);
  const cancelCalls:{url:string;method?:string}[]=[];
  const cancelled=await cancelGeneration({connection:s20.connection,signal:new AbortController().signal,fetch:async(url,init)=>{
    cancelCalls.push({url:String(url),method:init?.method});
    return new Response(null,{status:204});
  }},'volc-video','task-1');
  assert.equal(cancelled.status,'cancelled');
  assert.deepEqual(cancelCalls,[{url:'https://fixture.invalid/v1/contents/generations/tasks/task-1',method:'DELETE'}]);
});

test('Kling enforces model matrix, image_tail, mode pro, code errors, and /v1 normalization',async()=>{
  const v21=resolved('kling-video','kling-v2-1'),vh=harness(v21,{code:0,data:{task_id:'k1',task_status:'submitted'}});
  await assert.rejects(submitGeneration(vh.context,request(v21,{operation:'text-to-video'})),safelyRejected);
  await submitGeneration(vh.context,request(v21,{operation:'first-last-frame-video',inputs:[image,{...image,dataUrl:'data:image/png;base64,ZGVm'}],referenceRoles:['first_frame','last_frame']}));
  assert.equal(vh.calls[0]!.url,'https://fixture.invalid/v1/videos/image2video');
  assert.equal(vh.body().image_tail,'ZGVm');
  assert.equal(vh.body().mode,'pro');
  assert.equal(getMediaCapabilities(resolved('kling-video','kling-v3')).duration?.max,15);
  assert.throws(()=>validateMediaRequest(resolved('kling-video','kling-v2-6'),{operation:'text-to-video',parameters:{durationSeconds:7}}),safelyRejected);
  for(const omni of ['kling-video-o1','kling-v3-omni']){
    const modelVal=resolved('kling-video',omni);
    const oh=harness(modelVal,{code:0,data:{task_id:'ko1',task_status:'submitted'}});
    const submitted=await submitGeneration(oh.context,request(modelVal,{operation:'first-last-frame-video',inputs:[image,{...image,dataUrl:'data:image/png;base64,ZGVm'}],referenceRoles:['first_frame','last_frame'],parameters:{durationSeconds:5,mode:'pro',aspectRatio:'16:9',...(omni==='kling-v3-omni'?{generateAudio:true}:{})}}));
    assert.equal(oh.calls[0]!.url,'https://fixture.invalid/v1/videos/omni-video');
    assert.deepEqual(oh.body().image_list,[{image_url:'YWJj',type:'first_frame'},{image_url:'ZGVm',type:'end_frame'}]);
    assert.equal(submitted.jobId,'omni-video:ko1');
    if(omni==='kling-v3-omni')assert.equal(oh.body().sound,'on');
  }
  const errH=harness(v21,{code:1100,message:'bad key',data:{task_id:'k1',task_status:'submitted'}});
  await assert.rejects(submitGeneration(errH.context,request(v21,{operation:'image-to-video',inputs:[image]})),/bad key/);
  const pollErr=harness(v21,{code:1201,message:'task missing'});
  await assert.rejects(pollGeneration(pollErr.context,'kling-video','image-to-video','image2video:k1','req'),/task missing/);
});

test('MiniMax enforces model matrix, last_frame_image, base_resp checks, and /v1 normalization',async()=>{
  const t2v=resolved('minimax-video','T2V-01');
  assert.throws(()=>validateMediaRequest(t2v,{operation:'image-to-video',imageAssetIds:['one']}),safelyRejected);
  assert.throws(()=>validateMediaRequest(t2v,{operation:'text-to-video',parameters:{durationSeconds:10}}),safelyRejected);
  assert.throws(()=>validateMediaRequest(resolved('minimax-video','MiniMax-Hailuo-2.3-Fast'),{operation:'text-to-video'}),safelyRejected);
  assert.throws(()=>validateMediaRequest(resolved('minimax-video','MiniMax-Hailuo-2.3'),{operation:'first-last-frame-video',imageAssetIds:['a','b']}),safelyRejected);
  const s2v=resolved('minimax-video','S2V-01'),sh=harness(s2v,{task_id:'s1',base_resp:{status_code:0}});
  await submitGeneration(sh.context,request(s2v,{operation:'image-to-video',inputs:[image],referenceRoles:['character'],parameters:{promptOptimizer:true}}));
  assert.deepEqual(sh.body().subject_reference,[{type:'character',image:[image.dataUrl]}]);
  assert.equal(sh.body().prompt_optimizer,true);
  assert.throws(()=>validateMediaRequest(resolved('minimax-video','MiniMax-Hailuo-2.3'),{operation:'text-to-video',parameters:{durationSeconds:10,resolution:'1080P'}}),safelyRejected);
  const h02=resolved('minimax-video','MiniMax-Hailuo-02'),hh=harness(h02,{task_id:'m1',base_resp:{status_code:0}});
  await submitGeneration(hh.context,request(h02,{operation:'first-last-frame-video',inputs:[image,{...image,dataUrl:'data:image/png;base64,ZGVm'}],referenceRoles:['first_frame','last_frame']}));
  assert.equal(hh.calls[0]!.url,'https://fixture.invalid/v1/video_generation');
  assert.equal(hh.body().last_frame_image,'data:image/png;base64,ZGVm');
  const queryErr=harness(h02,{base_resp:{status_code:1004,status_msg:'invalid token'}});
  await assert.rejects(pollGeneration(queryErr.context,'minimax-video','text-to-video','m1','req'),/invalid token/);
  const failStatus=harness(h02,{status:'Fail',base_resp:{status_code:0,status_msg:'content blocked'}});
  const failedJob=await pollGeneration(failStatus.context,'minimax-video','text-to-video','m1','req');
  assert.equal(failedJob?.status,'failed');
  assert.equal(failedJob?.error,'content blocked');
  let step=0;
  const fileErrContext:AdapterContext={connection:h02.connection,signal:new AbortController().signal,fetch:async()=>{
    step++;
    return Response.json(step===1?{status:'Success',file_id:'f1',base_resp:{status_code:0}}:{base_resp:{status_code:2013,status_msg:'file missing'}});
  }};
  await assert.rejects(pollGeneration(fileErrContext,'minimax-video','text-to-video','m1','req'),/file missing/);
});

test('Veo supports lastFrame, inline base64, RAI reasons, Veo 2 no-audio, and rejects Gemini Omni',async()=>{
  const veo=resolved('gemini-video','veo-3.1-generate-001'),vh=harness(veo,{name:'operations/v1'});
  await submitGeneration(vh.context,request(veo,{operation:'first-last-frame-video',inputs:[image,{...image,dataUrl:'data:image/png;base64,ZGVm'}],referenceRoles:['first_frame','last_frame']}));
  assert.deepEqual(vh.body().instances[0].lastFrame,{bytesBase64Encoded:'ZGVm',mimeType:'image/png'});
  const veo2=resolved('gemini-video','veo-2.0-generate-001');
  assert.throws(()=>validateMediaRequest(veo2,{operation:'text-to-video',requiresAudio:true}),safelyRejected);
  assert.throws(()=>validateMediaRequest(veo2,{operation:'text-to-video',parameters:{durationSeconds:4}}),safelyRejected);
  const omni=resolved('gemini-video','gemini-omni-1.2-flash'),oh=harness(omni,{id:'v1_omni',status:'completed',steps:[{type:'model_output',content:[{type:'video',mime_type:'video/mp4',data:'T01OSQ=='}]}]});
  const omniResult=await submitGeneration(oh.context,request(omni,{operation:'first-last-frame-video',inputs:[image,{...image,dataUrl:'data:image/png;base64,ZGVm'}],referenceRoles:['first_frame','last_frame'],parameters:{durationSeconds:8,aspectRatio:'9:16',resolution:'1080p'}}));
  assert.equal(oh.calls[0]!.url,'https://fixture.invalid/v1/interactions');
  assert.deepEqual(oh.body().response_format,{type:'video',aspect_ratio:'9:16',resolution:'1080p',duration:'8s'});
  assert.deepEqual(omniResult.artifacts,[{base64:'T01OSQ==',mimeType:'video/mp4'}]);
  assert.throws(()=>validateMediaRequest(omni,{operation:'first-last-frame-video',imageAssetIds:['a','b'],referenceRoles:['first_frame','last_frame'],parameters:{durationSeconds:12}}),safelyRejected);
  const retiredOmni=resolved('gemini-video','gemini-omni-flash-preview'),roh=harness(retiredOmni);
  await assert.rejects(submitGeneration(roh.context,request(retiredOmni)),safelyRejected);
  assert.equal(roh.calls.length,0);
  const b64Poll=harness(veo,{name:'operations/v1',done:true,response:{generateVideoResponse:{videos:[{bytesBase64Encoded:'VkVE',mimeType:'video/mp4'}]}}});
  const b64Job=await pollGeneration(b64Poll.context,'gemini-video','text-to-video','operations/v1','req');
  assert.deepEqual(b64Job?.artifacts,[{base64:'VkVE',mimeType:'video/mp4'}]);
  const raiPoll=harness(veo,{name:'operations/v1',done:true,response:{generateVideoResponse:{raiMediaFilteredReasons:['Safety policy violation']}}});
  const raiJob=await pollGeneration(raiPoll.context,'gemini-video','text-to-video','operations/v1','req');
  assert.equal(raiJob?.status,'failed');
  assert.equal(raiJob?.error,'Safety policy violation');
});

test('OpenAI Videos cancel refuses unsupported endpoint and Replicate propagates error text',async()=>{
  const sora=resolved('openai-videos','sora-2'),sh=harness(sora);
  await assert.rejects(cancelGeneration(sh.context,'openai-videos','vid_1'),/不能确认远端取消/);
  assert.equal(sh.calls.length,0);
  const rep=resolved('replicate-lipsync','sync/lipsync-2'),rh=harness(rep,{id:'p1',status:'failed',error:'Audio unreadable'});
  const failed=await pollGeneration(rh.context,'replicate-lipsync','lip-sync-video','p1','req');
  assert.equal(failed?.status,'failed');
  assert.equal(failed?.error,'Audio unreadable');
});

test('HappyWan advertises documented controls and encodes ordered bookends',async()=>{
  const hw=resolved('dashscope-video','happywan'),h=harness(hw,{output:{task_id:'hw-1',task_status:'PENDING'}});
  const cap=getMediaCapabilities(hw);
  assert.deepEqual(cap.operations,['text-to-video','image-to-video','first-last-frame-video']);
  assert.deepEqual(cap.verification.sources,['https://help.aliyun.com/zh/model-studio/happywan-video-generation-api-reference']);
  assert.deepEqual(cap.references,{max:3,roles:['first_frame','last_frame','reference'],defaultRole:'first_frame'});
  assert.deepEqual(cap.parameters,['durationSeconds','aspectRatio','resolution','watermark','generateAudio','returnLastFrame']);
  assert.deepEqual(cap.duration,{integer:true,min:2,max:45,auto:-1});
  assert.equal(cap.audio.output,'native');
  assert.equal(cap.audio.controllable,true);
  assert.throws(()=>validateMediaRequest(hw,{operation:'text-to-video',parameters:{resolution:'4K'}}),safelyRejected);
  assert.throws(()=>validateMediaRequest(hw,{operation:'text-to-video',requiresAudio:true,parameters:{generateAudio:false}}),safelyRejected);
  assert.ok(getMediaCapabilities(resolved('dashscope-video','happywan-prime')).resolutions?.includes('4K'));
  await submitGeneration(h.context,request(hw,{operation:'first-last-frame-video',inputs:[image,{...image,dataUrl:'data:image/png;base64,ZGVm'}],referenceRoles:['first_frame','last_frame'],parameters:{durationSeconds:45,aspectRatio:'adaptive',resolution:'1080P',generateAudio:true,returnLastFrame:true,watermark:false}}));
  assert.match(h.calls[0]!.url,/\/services\/aigc\/video-generation\/video-synthesis$/);
  assert.deepEqual(h.body().input.media,[{type:'first_frame',url:image.dataUrl},{type:'last_frame',url:'data:image/png;base64,ZGVm'}]);
  assert.deepEqual(h.body().parameters,{reference_task_type:'auto',duration:45,ratio:'adaptive',resolution:'1080P',watermark:false,audio:true,return_last_frame:true});
});

test('HappyWan distinguishes default first frame, explicit last frame and ordered reference images',async()=>{
  const hw=resolved('dashscope-video','happywan-prime-us');
  const images=[image,{...image,dataUrl:'data:image/png;base64,ZGVm'},{...image,dataUrl:'data:image/png;base64,Z2hp'}];
  for(const referenceRoles of [undefined,['first_frame'],['last_frame'],['reference'],['reference','reference'],['reference','reference','reference']]){
    const h=harness(hw,{output:{task_id:'hw-2'}}),inputs=images.slice(0,referenceRoles?.length??1);
    const role=referenceRoles?.[0]??'first_frame';
    validateMediaRequest(hw,{operation:'image-to-video',imageAssetIds:inputs.map((_,i)=>String(i)),referenceRoles});
    await submitGeneration(h.context,request(hw,{operation:'image-to-video',inputs,referenceRoles,parameters:{durationSeconds:-1,resolution:'4K',returnLastFrame:false}}));
    assert.deepEqual(h.body().input.media,inputs.map(({dataUrl})=>({type:role==='reference'?'reference_image':role,url:dataUrl})));
    assert.deepEqual(h.body().parameters,{reference_task_type:role==='reference'?'reference':'auto',duration:-1,resolution:'4K',return_last_frame:false});
  }
});

test('HappyWan rejects mixed, implicit, incorrect or conflicting reference roles before HTTP',async()=>{
  const hw=resolved('dashscope-video','happywan'),h=harness(hw);
  for(const patch of [
    {inputs:[image,image]},
    {inputs:[image,image],referenceRoles:['reference']},
    {inputs:[image,image],referenceRoles:['first_frame','last_frame']},
    {inputs:[image,image],referenceRoles:['reference','last_frame']},
    {inputs:[image,image],referenceRoles:['first_frame','reference']},
    {inputs:[image,image],referenceRoles:['last_frame','last_frame']},
    {inputs:[image,image,image,image],referenceRoles:Array(4).fill('reference')},
    {inputs:[image],referenceRoles:['character']},
    {inputs:[{...image,role:'reference'}]},
    {inputs:[{...image,role:'first_frame'}],referenceRoles:['reference']},
  ])await assert.rejects(submitGeneration(h.context,request(hw,{operation:'image-to-video',...patch})),safelyRejected);
  await assert.rejects(submitGeneration(h.context,request(hw,{operation:'first-last-frame-video',inputs:[image,image],referenceRoles:['reference','reference']})),safelyRejected);
  assert.equal(h.calls.length,0);
});

test('HappyWan smart duration respects configured limits and does not change other Wan models',async()=>{
  const hw=resolved('dashscope-video','happywan-prime'),h=harness(hw,{output:{task_id:'hw-3'}});
  const invalid:AdapterInput['parameters'][]=[{promptExtend:false},{negativePrompt:'blur'},{seed:0},{returnLastFrame:'true'},...[-2,0,1,2.5,46,'-1'].map(durationSeconds=>({durationSeconds}))];
  for(const parameters of invalid)await assert.rejects(submitGeneration(h.context,request(hw,{parameters})),safelyRejected);
  hw.model.parameters.maxDurationSeconds=30;
  assert.equal(getMediaCapabilities(hw).duration?.auto,undefined);
  for(const parameters of [{},{durationSeconds:-1},{durationSeconds:31}] as AdapterInput['parameters'][]){
    await assert.rejects(submitGeneration(h.context,request(hw,{parameters})),safelyRejected);
  }
  assert.equal(h.calls.length,0);
  validateMediaRequest(hw,{operation:'text-to-video',parameters:{durationSeconds:2}});
  hw.model.parameters.maxDurationSeconds=45;
  await submitGeneration(h.context,request(hw,{parameters:{durationSeconds:-1}}));
  assert.deepEqual(h.body().input,{prompt:'纸船'});
  assert.deepEqual(h.body().parameters,{reference_task_type:'auto',duration:-1});
  const wan=resolved('dashscope-video','wan2.7-i2v'),w=harness(wan,{output:{task_id:'wan'}});
  const input=request(wan,{operation:'image-to-video',inputs:[image]});
  const unsupported:Partial<AdapterInput>[]=[{parameters:{durationSeconds:-1}},{parameters:{returnLastFrame:true}},{referenceRoles:['reference']},{referenceRoles:['last_frame']}];
  for(const patch of unsupported)await assert.rejects(submitGeneration(w.context,{...input,...patch}),safelyRejected);
  assert.equal(w.calls.length,0);
  await submitGeneration(w.context,{...input,parameters:{promptExtend:true,seed:0,negativePrompt:'blur'}});
  assert.equal(w.body().input.negative_prompt,'blur');
  assert.deepEqual(w.body().parameters,{seed:0,prompt_extend:true});
});

test('DashScope poll preserves primary video, optional JPEG and safe usage fields only',async()=>{
  const hw=resolved('dashscope-video','happywan');
  const output={task_id:'hw',task_status:'SUCCEEDED',video_url:'https://cdn.invalid/v.mp4',last_frame_url:'https://cdn.invalid/end.jpg'};
  const usage={video_count:1,duration:5.5,input_video_duration:0,output_video_duration:5.5,fps:24,SR:720,dynamic_range:'sdr',ratio:'1259:540',cost:1.2,currency:'CNY'};
  const poll=(response:unknown)=>pollGeneration(harness(hw,response).context,'dashscope-video','text-to-video','hw','req');
  const done=await poll({output,usage:{...usage,prompt:'private',nested:{url:'private'},inputTokens:-1,outputTokens:'123'}});
  assert.deepEqual(done?.artifacts?.[0],{url:output.video_url,mimeType:'video/mp4'});
  assert.equal(done?.artifacts?.[1]?.role,'last_frame');
  assert.equal(done?.artifacts?.[1]?.mimeType,'image/jpeg');
  assert.equal(done?.artifacts?.[1]?.url,output.last_frame_url);
  assert.deepEqual(done?.usage,usage);
  const videoOnly=await poll({output:{...output,last_frame_url:undefined},usage:{duration:-1,ratio:'bad',dynamic_range:'secret',currency:'private',cost:'free'}});
  assert.equal(videoOnly?.artifacts?.length,1);
  assert.equal(videoOnly?.usage,undefined);
  await assert.rejects(poll({output:{...output,video_url:undefined}}),/缺少视频地址/);
});

test('OpenAI image-compose uses /images/edits multipart image[] and Gemini imageConfig validates custom sizes',async()=>{
  const gpt=resolved('images','gpt-image-1'),gh=harness(gpt,{data:[{b64_json:'YWJj'}]});
  await submitGeneration(gh.context,request(gpt,{operation:'image-compose',inputs:[image,{...image,dataUrl:'data:image/png;base64,ZGVm'}],parameters:{size:'1024x1024',quality:'high'}}));
  assert.equal(gh.calls[0]!.url,'https://fixture.invalid/v1/images/edits');
  const form=gh.calls[0]!.init!.body as FormData;
  assert.ok(form instanceof FormData);
  assert.equal(form.getAll('image[]').length,2);
  const nb3=resolved('gemini-image','gemini-nano-banana-3'),nh=harness(nb3,{candidates:[{content:{parts:[{inlineData:{data:'YWJj',mimeType:'image/png'}}]}}]});
  await submitGeneration(nh.context,request(nb3,{operation:'text-to-image',parameters:{aspectRatio:'16:9',imageSize:'2K'}}));
  assert.deepEqual(nh.body().generationConfig.imageConfig,{aspectRatio:'16:9',imageSize:'2K'});
  assert.throws(()=>validateMediaRequest(nb3,{operation:'text-to-image',parameters:{aspectRatio:'16:9',imageSize:'1920x1080'}}),safelyRejected);
  assert.throws(()=>validateMediaRequest(nb3,{operation:'text-to-image',parameters:{imageSize:'1920x1080'}}),safelyRejected);
});

test('Volcengine Seedream and DashScope Image encode multimodal compose and native flags',async()=>{
  const volc=resolved('volc-image','doubao-seedream-5-0-pro-260628'),vh=harness(volc,{data:[{url:'https://img.invalid/seedream.png'}]});
  assert.deepEqual(getMediaCapabilities(resolved('volc-image','doubao-seedream-3-0-t2i-250415')).operations,['text-to-image']);
  const volcOut=await submitGeneration(vh.context,request(volc,{operation:'image-compose',inputs:[image,{...image,dataUrl:'data:image/png;base64,ZGVm'}],parameters:{size:'2K',watermark:false,output_format:'png'}}));
  assert.equal(vh.calls[0]!.url,'https://fixture.invalid/v1/images/generations');
  assert.deepEqual(vh.body().image,[image.dataUrl,'data:image/png;base64,ZGVm']);
  assert.equal(vh.body().watermark,false);
  assert.equal(vh.body().output_format,'png');
  assert.equal(volcOut.artifacts?.[0]?.url,'https://img.invalid/seedream.png');

  const dash=resolved('dashscope-image','wan2.7-image-pro'),dh=harness(dash,{output:{choices:[{message:{content:[{image:'data:image/png;base64,YWJj'}]}}]}});
  const dashOut=await submitGeneration(dh.context,request(dash,{operation:'image-compose',inputs:[image,{...image,dataUrl:'data:image/png;base64,ZGVm'}],parameters:{size:'1024x1024',n:1,watermark:false,seed:1}}));
  assert.match(dh.calls[0]!.url,/\/services\/aigc\/multimodal-generation\/generation$/);
  assert.equal(dh.body().parameters.size,'1024*1024');
  assert.equal(dh.body().parameters.prompt_extend,undefined);
  assert.equal(dh.body().parameters.watermark,false);
  assert.deepEqual(dashOut.artifacts,[{base64:'YWJj',mimeType:'image/png'}]);
});
