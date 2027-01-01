import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {AudioPanel,editAudioClip} from '../src/client/AudioPanel.tsx';
import type {StudioController} from '../src/client/controller.ts';
import {createProject} from '../src/core/index.ts';
import {compileAudioPlan} from '../src/host/audio.ts';
import type {StudioSnapshot} from '../src/shared/types.ts';

const updatedAt='2027-01-01T00:00:00.000Z';
function projectWithVoice(){
  const project=createProject('配音与原声');
  project.assets.push({id:'voice',kind:'audio',name:'旁白',description:'',path:'voice.wav',duration:2});
  project.audioClips=[{id:'narration',assetId:'voice',role:'voice',startSeconds:0,trimStart:0,volume:1,fadeIn:0,fadeOut:0}];
  return project;
}

test('removing the last voiceover keeps retained video audio in the mix',()=>{
  const project=projectWithVoice();
  project.target.audioMode='mixed';
  project.assets.push({id:'video',kind:'video',name:'原声',description:'',path:'video.mp4',duration:10,width:1920,height:1080,fps:project.target.fps,hasAudio:true});
  project.videoClips=[{id:'source',assetId:'video',shotId:project.shots[0]!.id,audio:'keep',trimStart:0,speed:1,fit:'contain'}];
  const next=editAudioClip(project,'narration',null,updatedAt);
  assert.deepEqual(next.audioClips,[]);
  assert.equal(next.target.audioMode,'mixed');
  assert.deepEqual(compileAudioPlan(next).clips.map(clip=>clip.sourceVideoClipId),['source']);
  assert.equal(project.audioClips?.length,1);
  assert.equal(next.revision,project.revision+1);
  assert.equal(next.updatedAt,updatedAt);
});

test('adjusting clip volume and deleting one of several clips preserve explicit mute',()=>{
  const project=projectWithVoice();
  project.target.audioMode='none';
  project.audioClips!.push({...project.audioClips![0]!,id:'second',startSeconds:3});
  const edited=editAudioClip(project,'second',{volume:.25},updatedAt);
  assert.deepEqual(edited.audioClips?.map(clip=>clip.volume),[1,.25]);
  assert.equal(project.audioClips![1]!.volume,1);
  assert.equal(edited.target.audioMode,'none');
  const removed=editAudioClip(edited,'narration',null,updatedAt);
  assert.deepEqual(removed.audioClips?.map(clip=>clip.id),['second']);
  assert.equal(removed.target.audioMode,'none');
  assert.deepEqual(compileAudioPlan(removed).clips,[]);
});

test('the ducking control identifies which background sources it affects',()=>{
  const project=projectWithVoice();
  const snapshot:StudioSnapshot={project,root:null,task:null,previewUrl:null,previewRevision:null,providers:[],recent:[],
    environment:{browserPath:'',ffmpegPath:'',ffprobePath:'',browserAvailable:false,ffmpegAvailable:false,ffprobeAvailable:false}};
  const html=renderToStaticMarkup(createElement(AudioPanel,{project,snapshot,controller:{} as StudioController,assetUrl:()=>'',busy:false}));
  const helpId=html.match(/aria-describedby="([^"]+)"[^>]*>配音播放时自动压低背景声/)?.[1];
  assert.ok(helpId);
  assert.ok(html.includes(`id="${helpId}">默认只压低背景音乐，也可压低保留的视频原声。独立音效不受影响。`));
});
