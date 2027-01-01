import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createProject} from '../src/core/index.ts';
import {assetBindingState} from '../src/client/PropertiesPanel.tsx';
import {
  bookendImageHint,canChooseMediaShot,canResumeMediaTask,currentMediaAuthorization,eligibleMediaBatchShots,happyWanDurations,
  mediaApplyPayload,mediaApplyTarget,mediaCandidateSummary,mediaImageSelection,mediaVideoOptions,sceneEntry,
} from '../src/client/MediaPanel.tsx';
import {getMediaCapabilities,validateMediaRequest} from '../src/models/capabilities.ts';
import type {ResolvedModel} from '../src/models/contracts.ts';

function fixture(model='happywan',parameters:ResolvedModel['model']['parameters']={}):ResolvedModel{
  return {
    connection:{id:'hw',name:'Test',protocol:'dashscope-video',baseUrl:'https://example.invalid',auth:'none',credentialRef:'unused',enabled:true,revision:1,requestTimeoutMs:5000,concurrency:1},
    model:{id:'hw-model',connectionId:'hw',model,name:model,enabled:true,inputModalities:['text','image'],outputModalities:['video'],parameters},
  };
}

test('model video and hybrid projects use the base mode for scene entry and the first operation',()=>{
  const policy=createProject('Model','','model_video').productionPolicy!;
  const media={panel:'media',operation:'text-to-video'},source={panel:'source',operation:'text-to-image'};
  assert.equal(policy.baseMode,undefined);
  assert.deepEqual(sceneEntry(policy),media);
  assert.deepEqual(sceneEntry({...policy,mode:'hybrid',baseMode:'model_video'}),media);
  assert.deepEqual(sceneEntry({...policy,mode:'hybrid',baseMode:'code_animation'}),source);
  assert.deepEqual(sceneEntry({...policy,mode:'code_animation'}),source);
  assert.deepEqual(sceneEntry(undefined),source);
});

test('reference-only images block new production bindings but allow legacy removal and references',()=>{
  const item={id:'tail',provenance:{origin:'model_generation',usage:'reference_only'}} as const;
  const shot={assetIds:[],referenceIds:[item.id]};
  assert.deepEqual(assetBindingState(shot,item),{referenceOnly:true,used:false,referenced:true,disableUse:true});
  assert.deepEqual(assetBindingState({...shot,assetIds:[item.id]},item),{referenceOnly:true,used:true,referenced:true,disableUse:false});
  assert.equal(assetBindingState(shot,{id:item.id}).disableUse,false);
  assert.equal(assetBindingState(shot,{...item,provenance:{...item.provenance,usage:'production'}}).disableUse,false);
});

test('first and last frames explain how to obtain two distinct selectable pictures',()=>{
  for(const count of [0,1]){
    assert.match(bookendImageHint(count,true),/素材关联.*参考/);
    assert.match(bookendImageHint(count,false),/导入素材库/);
  }
  assert.equal(bookendImageHint(2,true),'');
  assert.equal(bookendImageHint(3,false),'');
});

test('ready candidate details use validated video metadata and the actual last-frame artifact',()=>{
  const video={path:'movie.mp4',name:'movie',sha256:'abc',bytes:1,mimeType:'video/mp4',metadata:{duration:4.25,hasAudio:false}};
  const tail={...video,role:'last_frame' as const,mimeType:'image/png',metadata:{}};
  const task={phase:'ready' as const,operation:'text-to-video' as const,files:[tail,video],parameters:{durationSeconds:8,generateAudio:true,returnLastFrame:true}};
  assert.equal(mediaCandidateSummary(task),'实际时长 4.25 秒 · 无原声 · 已取得尾帧图片');
  assert.equal(mediaCandidateSummary({...task,files:[{...video,metadata:{hasAudio:true}}]}),'含原声 · 未取得尾帧图片');
  assert.equal(mediaCandidateSummary({...task,parameters:{},files:[{...video,metadata:{duration:NaN,hasAudio:'false'}}]}),'');
  assert.equal(mediaCandidateSummary({...task,files:[]}), '');
  assert.equal(mediaCandidateSummary({...task,operation:'text-to-image'}),'');
  assert.equal(mediaCandidateSummary({...task,phase:'running'}),'');
});

test('HappyWan separates single frame roles and the first-last operation',()=>{
  const resolved=fixture(),cap=getMediaCapabilities(resolved);
  for(const role of ['first_frame','last_frame','reference'] as const){
    const selection=mediaImageSelection(cap,'image-to-video',['one'],role);
    assert.equal(selection.valid,true);
    assert.deepEqual(selection.referenceRoles,[role]);
    validateMediaRequest(resolved,{operation:'image-to-video',imageAssetIds:['one'],referenceRoles:selection.referenceRoles});
    assert.equal(mediaImageSelection(cap,'image-to-video',['one','two'],role).valid,role==='reference');
  }
  const pair=mediaImageSelection(cap,'first-last-frame-video',['one','two'],'reference');
  assert.deepEqual(pair.referenceRoles,['first_frame','last_frame']);
  validateMediaRequest(resolved,{operation:'first-last-frame-video',imageAssetIds:['one','two'],referenceRoles:pair.referenceRoles});
  assert.equal(mediaImageSelection(cap,'first-last-frame-video',['one','one'],'first_frame').valid,false);
});

test('ordered HappyWan references apply to eligible batch shots only',()=>{
  const resolved=fixture('happywan-prime-us'),cap=getMediaCapabilities(resolved);
  const imageAssetIds=['third','first','second'];
  const selection=mediaImageSelection(cap,'image-to-video',imageAssetIds,'reference');
  assert.equal(selection.limit,3);
  assert.deepEqual(selection.referenceRoles,['reference','reference','reference']);
  assert.deepEqual(imageAssetIds,['third','first','second']);
  const project=createProject('Batch','','model_video'),[a,b]=project.shots;
  a.referenceIds=[...imageAssetIds];b.referenceIds=['first','third'];
  const request={operation:'image-to-video' as const,imageAssetIds,referenceRoles:selection.referenceRoles,allowImageUpload:true};
  assert.deepEqual(eligibleMediaBatchShots(project,request.operation,request).map(shot=>shot.id),[a.id]);
  validateMediaRequest(resolved,request);
  for(const ids of [[],['a','a'],['a','b','c','d']])assert.equal(mediaImageSelection(cap,'image-to-video',ids,'reference').valid,false);
  const legacy=getMediaCapabilities(fixture('wan2.7-i2v'));
  assert.equal(mediaImageSelection(legacy,'image-to-video',imageAssetIds,'reference').valid,false);
  assert.equal(mediaImageSelection(legacy,'image-to-video',['a'],'last_frame').referenceRoles,undefined);
});

test('duration omission, smart duration and final-frame output follow model limits',()=>{
  const resolved=fixture(),cap=getMediaCapabilities(resolved),duration=happyWanDurations(cap,resolved.model)!;
  assert.equal(duration.optional,true);assert.equal(duration.auto,-1);
  assert.equal(duration.values[0],2);assert.equal(duration.values.at(-1),45);
  assert.deepEqual(mediaVideoOptions(cap,'',false),{});
  assert.deepEqual(mediaVideoOptions(cap,'',false,true),{returnLastFrame:false});
  const parameters=mediaVideoOptions(cap,'-1',true);
  assert.deepEqual(parameters,{durationSeconds:-1,returnLastFrame:true});
  validateMediaRequest(resolved,{operation:'text-to-video',parameters});
  assert.deepEqual(mediaVideoOptions(getMediaCapabilities(fixture('wan2.7-i2v')),'4',true),{durationSeconds:4});
  const limited=fixture('happywan-prime',{maxDurationSeconds:12});
  const limits=happyWanDurations(getMediaCapabilities(limited),limited.model)!;
  assert.equal(limits.optional,false);assert.equal(limits.auto,undefined);assert.equal(limits.values.at(-1),12);
  limited.model.parameters.durationSeconds=6;
  assert.equal(happyWanDurations(getMediaCapabilities(limited),limited.model)?.optional,true);
});

test('only ready unbound video tasks can select a shot during adoption',()=>{
  const task={id:'candidate',operation:'image-to-video' as const,phase:'ready' as const,productionPolicyFingerprint:'known'};
  const defaults={taskId:'candidate',confirmLegacyPolicy:false};
  assert.equal(canChooseMediaShot(task),true);
  assert.deepEqual(mediaApplyPayload(task,''),defaults);
  assert.deepEqual(mediaApplyPayload(task,'shot-b'),{...defaults,shotId:'shot-b'});
  assert.deepEqual(mediaApplyPayload({...task,shotId:'shot-a'},'shot-b'),defaults);
  assert.deepEqual(mediaApplyPayload({...task,operation:'text-to-image'},'shot-b'),defaults);
  assert.equal(canChooseMediaShot({...task,phase:'complete'}),false);
  assert.equal(mediaApplyPayload({...task,productionPolicyFingerprint:undefined},'shot-b').confirmLegacyPolicy,true);
});

test('ready batch videos and newly selected targets share deletion and replacement checks',()=>{
  const project=createProject('Targets','','model_video'),[a,b]=project.shots;
  project.videoClips=[{id:'clip',shotId:a.id,assetId:'video',trimStart:0,speed:1,fit:'cover',audio:'mute'}];
  const task={id:'batch-item',operation:'text-to-video' as const,phase:'ready' as const};
  const bound={...task,shotId:a.id};
  const locked=mediaApplyTarget(bound,b.id,project);
  assert.equal(locked.target?.title,a.title);assert.equal(locked.effectiveShotId,a.id);
  assert.equal(locked.replacing,true);assert.equal(locked.chooseShot,false);
  assert.equal('shotId' in mediaApplyPayload(bound,locked.applyShot),false);
  const chosen=mediaApplyTarget(task,a.id,project);
  assert.equal(chosen.replacing,true);assert.equal(chosen.chooseShot,true);
  assert.equal(mediaApplyPayload(task,chosen.applyShot).shotId,a.id);
  assert.equal(mediaApplyTarget(task,b.id,project).replacing,false);
  project.shots=[b];
  for(const candidate of [bound,task]){
    const removed=mediaApplyTarget(candidate,a.id,project);
    assert.equal(removed.deletedShot,true);assert.equal(removed.replacing,false);
  }
  assert.equal(mediaApplyTarget(task,'',project).deletedShot,false);
});

test('DSH copy and manual fallback require the original form and acknowledged revision',()=>{
  const form={imageAssetIds:['first','last'],prompt:'pan',durationSeconds:'5',parameters:'{}',batchShots:[]};
  const saved={text:'grant',expiresAt:123456,signature:JSON.stringify(form),expectedRevision:9,manualCopy:true};
  assert.equal(currentMediaAuthorization(saved,JSON.stringify(form),9),saved);
  assert.equal(currentMediaAuthorization(saved,JSON.stringify(form),10),undefined);
  for(const change of [{imageAssetIds:['new','last']},{imageAssetIds:['first','new']},{imageAssetIds:['last','first']},
    {prompt:'zoom'},{durationSeconds:'6'},{parameters:'{'},{returnLastFrame:true},{batchShots:['shot']}]){
    assert.equal(currentMediaAuthorization(saved,JSON.stringify({...form,...change}),9),undefined);
  }
});

test('resumption uses the original provider lookup capability and excludes terminal failures',()=>{
  const task={...fixture(),observation:'paused' as const,phase:'unknown' as const};
  assert.equal(canResumeMediaTask(task),false);
  assert.equal(canResumeMediaTask({...task,remoteJobId:'remote'}),true);
  assert.equal(canResumeMediaTask({...task,phase:'failed',remoteJobId:'remote'}),false);
  assert.equal(canResumeMediaTask({...task,phase:'validating',remoteStatus:'succeeded'}),true);
  assert.equal(canResumeMediaTask({...task,connection:{...task.connection,protocol:'video-gateway'}}),true);
});
