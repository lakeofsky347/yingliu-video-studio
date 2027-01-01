import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {createProject,validateProject} from '../src/core/index.ts';
import {AudioMixer,compileAudioPlan} from '../src/host/audio.ts';
import {detectEnvironment} from '../src/host/renderer.ts';
import type {AudioClip,AudioMixSettings} from '../src/shared/types.ts';

test('video ducking is optional and accepts only booleans',()=>{
  const project=createProject('视频原声');
  project.target.audioMode='mixed';
  for(const duckVideoAudio of [undefined,false,true]){
    project.audioMix={autoDucking:true,duckVideoAudio};
    assert.equal(validateProject(project).ok,true);
    assert.deepEqual(compileAudioPlan(project).audioMix,project.audioMix);
  }
  for(const value of [null,'false',1,{}]){
    project.audioMix={duckVideoAudio:value as unknown as boolean};
    assert.throws(()=>compileAudioPlan(project),/压低视频原声须为开关/);
  }
});

// Measure each test tone separately over a 250 ms window of the decoded mix.
function level(pcm:Buffer,hz:number,start:number){
  let sine=0,cosine=0;
  for(let i=start*48000;i<(start+.25)*48000;i++){
    const angle=2*Math.PI*hz*i/48000,sample=pcm.readFloatLE(i*4);
    sine+=sample*Math.sin(angle);cosine+=sample*Math.cos(angle);
  }
  return Math.hypot(sine,cosine)/12000;
}

const env=detectEnvironment(),exec=promisify(execFile);
test('speech ducks retained video with or without music, leaving independent effects untouched',{skip:!env.ffmpegAvailable,timeout:30000},async()=>{
  const root=await mkdtemp(join(tmpdir(),'yingliu-video-duck-')),mixer=new AudioMixer();
  try{
    const project=createProject('原声与音效'),shot=project.shots[0]!;
    project.target={width:64,height:64,fps:{num:30,den:1},audioMode:'mixed'};
    shot.durationFrames=120;project.shots=[shot];project.shotOrder=[shot.id];
    const tone=(hz:number,duration:number)=>['-f','lavfi','-i',`sine=frequency=${hz}:sample_rate=48000:duration=${duration}`];
    const ffmpeg=(...args:string[])=>exec(env.ffmpegPath,['-v','error','-nostdin',...args]);
    await ffmpeg('-f','lavfi','-i','color=s=64x64:r=30:d=4',...tone(440,4),'-c:v','mpeg4','-c:a','aac',join(root,'native.mp4'));
    project.assets=[{id:'native',kind:'video',name:'原声',description:'',path:'native.mp4',width:64,height:64,fps:project.target.fps,duration:4,hasAudio:true}];
    project.videoClips=[{id:'video',shotId:shot.id,assetId:'native',audio:'keep',trimStart:0,speed:1,fit:'contain'}];
    const addTone=async(role:AudioClip['role'],hz:number,duration:number,startSeconds=0)=>{
      const path=role+'.wav';await ffmpeg(...tone(hz,duration),join(root,path));
      project.assets.push({id:role,kind:'audio',name:role,description:'',path,duration});
      project.audioClips!.push({id:role,assetId:role,role,startSeconds,trimStart:0,volume:1,fadeIn:0,fadeOut:0});
    };
    project.audioClips=[];await addTone('voice',1000,1,1);await addTone('sfx',720,4);
    // A stray field on an imported audio clip must not turn it into a retained video track.
    Object.assign(project.audioClips[1]!,{sourceVideoClipId:'video'});
    const render=async(audioMix:AudioMixSettings)=>{
      project.audioMix=audioMix;const mix=await mixer.mix(root,project,env);assert.ok(mix);
      const {stdout}=await exec(env.ffmpegPath,['-v','error','-i',mix.path,'-ac','1','-ar','48000','-f','f32le','pipe:1'],{encoding:'buffer'});
      assert.equal(stdout.length,4*48000*4);return stdout;
    };
    const enabled={autoDucking:true,duckVideoAudio:true};
    const plain=await render({autoDucking:true});
    assert.ok(level(plain,440,1.5)>.02);
    assert.ok(plain.equals(await render({autoDucking:false,duckVideoAudio:true})));
    assert.ok(plain.equals(await render({...enabled,duckingDb:0})));
    const checkVideo=(pcm:Buffer)=>{
      assert.ok(level(pcm,440,1.5)<level(plain,440,1.5)*.6);
      for(const [hz,time] of [[440,.25],[440,3.5],[720,1.5],[1000,1.5]]){
        const ratio=level(pcm,hz,time)/level(plain,hz,time);
        assert.ok(Math.abs(ratio-1)<.05,`${hz} Hz at ${time}s, ratio ${ratio}`);
      }
    };
    checkVideo(await render(enabled));
    await addTone('music',260,4);
    const legacy=await render({autoDucking:true}),both=await render(enabled);
    assert.ok(Math.abs(level(legacy,440,1.5)/level(plain,440,1.5)-1)<.05);
    for(const mix of [legacy,both]){
      assert.ok(level(mix,260,.25)>.02);
      assert.ok(level(mix,260,1.5)<level(mix,260,.25)*.6);
    }
    checkVideo(both);
    project.audioClips=project.audioClips.filter(clip=>clip.role!=='voice');
    assert.ok((await render(enabled)).equals(await render({autoDucking:false})));
  }finally{await mixer.close();await rm(root,{recursive:true,force:true});}
});
