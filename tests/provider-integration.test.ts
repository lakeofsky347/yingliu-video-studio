import test from 'node:test';
import assert from 'node:assert/strict';
import {mediaImageSelection} from '../src/client/MediaPanel.tsx';
import {getMediaCapabilities,validateMediaRequest} from '../src/models/capabilities.ts';
import type {ModelProtocol,ResolvedModel} from '../src/models/contracts.ts';
import {segmentDurations,taskCancellation,videoChoices} from '../src/models/media-options.ts';
import {workflowVideoInput} from '../src/workflows/video-input.ts';
import {createProject} from '../src/core/index.ts';
import type {DirectorShot} from '../src/director/contracts.ts';
import type {WorkflowRequest} from '../src/workflows/contracts.ts';

function fixture(protocol:ModelProtocol,model:string,parameters:ResolvedModel['model']['parameters']={}):ResolvedModel{
  return {connection:{id:'conn',name:'fixture',protocol,baseUrl:'https://fixture.invalid',auth:'none',credentialRef:'test',enabled:true,revision:1,requestTimeoutMs:5000,concurrency:1},
    model:{id:'registered',connectionId:'conn',model,name:model,enabled:true,parameters,
      inputModalities:protocol==='replicate-lipsync'?['video','audio']:['text','image'],outputModalities:[protocol.endsWith('-image')||protocol==='images'?'image':'video']}};
}
const frames='first-last-frame-video';
test('studio and canvas expose only choices valid for each operation',()=>{
  assert.ok(videoChoices(fixture('kling-video','kling-video-o1'),frames).ratios.includes('9:16'));
  const standard=videoChoices(fixture('kling-video','kling-v2-6'),frames);
  assert.deepEqual(standard.ratios,[]);assert.deepEqual(standard.modes,['pro']);
  assert.equal(standard.canEnableAudio,false);
  const sound=videoChoices(fixture('kling-video','kling-v2-6'),'text-to-video',5,undefined,true);
  assert.equal(sound.canEnableAudio,true);assert.deepEqual(sound.modes,['pro']);
  assert.equal(videoChoices(fixture('gemini-video','gemini-omni-1.2-flash'),frames).duration?.max,10);
  const veo=fixture('gemini-video','veo-3.1-generate-preview',{maxDurationSeconds:7});
  assert.deepEqual(videoChoices(veo,'text-to-video',6).duration?.values,[4,6]);
  assert.deepEqual(videoChoices(veo,'text-to-video',6).resolutions,['720p']);
  assert.deepEqual(segmentDurations(veo,frames,15),[4,6]);
  const h=fixture('minimax-video','MiniMax-Hailuo-02');
  assert.deepEqual(videoChoices(h,frames,10).resolutions,['768P']);
  assert.ok(videoChoices(h,'image-to-video',6).resolutions.includes('512P'));
  assert.equal(videoChoices(fixture('minimax-video','S2V-01'),'image-to-video').duration,undefined);
});

test('lip sync modes use the syncMode key and cancellation reflects the actual provider',()=>{
  const lip=fixture('replicate-lipsync','sync/lipsync-2');
  assert.deepEqual(videoChoices(lip,'lip-sync-video').modes,['loop','bounce','cut_off','silence','remap']);
  assert.equal(taskCancellation({...lip,phase:'pending'}),'local');
  assert.equal(taskCancellation({...lip,phase:'running',remoteJobId:'remote'}),'remote');
  assert.equal(taskCancellation({...fixture('minimax-video','MiniMax-Hailuo-02'),phase:'running',remoteJobId:'remote'}),undefined);
  lip.model.parameters.supportsCancel=false;
  assert.equal(taskCancellation({...lip,phase:'running',remoteJobId:'remote'}),undefined);
});

test('one-image edits and ordered references agree with submission validation',()=>{
  for(const model of [fixture('gemini-image','gemini-3.1-flash-lite-image'),fixture('images','gpt-image-2'),fixture('volc-image','doubao-seedream-5-0-pro-260628'),fixture('dashscope-image','qwen-image-3.5')]){
    const cap=getMediaCapabilities(model);
    assert.ok(mediaImageSelection(cap,'image-compose',['a'],'first_frame').valid,cap.model);
    validateMediaRequest(model,{operation:'image-compose',imageAssetIds:['a'],parameters:{}});
    if(cap.protocol==='gemini-image')assert.equal(mediaImageSelection(cap,'image-compose',['a','b'],'first_frame').valid,false);
  }
  const model=fixture('volc-video','dreamina-seedance-2-5-260628'),cap=getMediaCapabilities(model);
  const choice=mediaImageSelection(cap,'image-to-video',['a','b','c'],'reference');
  assert.deepEqual(choice.referenceRoles,['reference','reference','reference']);
  assert.equal(mediaImageSelection(cap,'image-to-video',['a'],'last_frame').valid,false);
  assert.deepEqual(videoChoices(model,'image-to-video',6,['first_frame']).ratios,['adaptive']);
  assert.ok(videoChoices(model,'image-to-video',6,choice.referenceRoles).ratios.includes('16:9'));
  validateMediaRequest(model,{operation:'image-to-video',imageAssetIds:['a','b','c'],referenceRoles:choice.referenceRoles,parameters:{aspectRatio:'16:9'}});
});

test('video workflow uses shot timing, output size and only controllable audio flags',()=>{
  const project=createProject('offline','','model_video'),shot=project.shots[0];
  Object.assign(project.target,{width:1920,height:1080,fps:{num:24,den:1}});shot.durationFrames=192;
  const direction:DirectorShot={shotId:shot.id,title:'shot',visualPrompt:'water',durationSeconds:8,narration:'',
    references:[],audioStrategy:'silent',events:[],dialogue:[],acceptance:[],performance:[]};
  const request={visual:'video'} as WorkflowRequest;
  const veo=fixture('gemini-video','veo-3.1-generate-preview');
  const input=(model:ResolvedModel)=>workflowVideoInput(project,direction,request,model);
  assert.deepEqual(input(veo).parameters,{durationSeconds:8,aspectRatio:'16:9',resolution:'1080p'});
  assert.deepEqual(input(fixture('video-gateway','private')).parameters,{durationSeconds:8,width:1920,height:1080,fps:24});
  assert.equal(input(fixture('kling-video','kling-v3')).parameters?.generateAudio,false);
  shot.durationFrames=144;assert.throws(()=>input(veo),/1080p/);
  shot.durationFrames=145;assert.throws(()=>input(veo),/整秒/);
});
