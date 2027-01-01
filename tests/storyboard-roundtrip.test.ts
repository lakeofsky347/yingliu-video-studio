import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createProject,assertProductionComposition} from '../src/core/index.ts';
import {StudioService} from '../src/host/service.ts';
import {pagedProject} from '../src/host/tool-pages.ts';
import type {HostContext} from '../src/host/platform.ts';
import type {Shot,StudioSnapshot,VideoProject} from '../src/shared/types.ts';

const source={html:'<main>retained</main>',css:'',js:'export function render(ctx) {}'};
async function fixture(t:TestContext){
  const baseDirectory=await mkdtemp(join(tmpdir(),'yingliu-shots-'));
  const service=new StudioService({} as HostContext,{baseDirectory,restoreRecent:false});
  t.after(async()=>{await service.dispose();await rm(baseDirectory,{recursive:true,force:true});});
  service.renderer.assetBaseUrl=async()=> 'http://127.0.0.1:1/';
  const previews:number[]=[];
  service.renderer.preview=async(_root,project)=>{
    previews.push(project.revision);assertProductionComposition(project);
    return `http://127.0.0.1:1/?revision=${project.revision}`;
  };
  service.renderer.audioPreview=async()=>null;
  async function rpc(endpoint:string,input:object):Promise<StudioSnapshot>{
    const result=await service.rpc(endpoint,input);
    if(!result.ok)assert.fail(result.error.message);
    return result.value as StudioSnapshot;
  }
  return {service,rpc,previews};
}

test('paged shots round-trip by ID, including legacy source paths, custom params and scene contents',async t=>{
  const {service,rpc}=await fixture(t);
  const project=createProject('roundtrip','','code_animation');
  const [a,b,c]=project.shots;
  a.sourcePath='shots/legacy/intro';a.params.custom=23;a.narration='voice';
  project.assets=[{id:'copy',name:'text',description:'',kind:'text',text:'x'}];
  a.assetIds=['copy'];a.referenceIds=['copy'];
  const {root}=await service.store.create({project,sources:[{shotId:a.id,source}]});
  const opened=(await rpc('open',{path:root})).project!;
  const rows=opened.shots.flatMap((_,offset)=>{
    const page=pagedProject(opened,{section:'shots',offset,limit:1,expectedRevision:opened.revision});
    assert.ok('items' in page);return page.items as Omit<Shot,'sourcePath'>[];
  });
  assert.ok(rows.every(row=>!('sourcePath' in row)));
  const edited=await rpc('apply',{expectedRevision:opened.revision,shots:[rows[2],{...rows[0],title:'new'},rows[1]]});
  assert.deepEqual(edited.project!.shots.map(shot=>shot.sourcePath),[c.sourcePath,a.sourcePath,b.sourcePath]);
  const saved=await rpc('apply',{expectedRevision:edited.project!.revision,
    shots:[{id:a.id,params:{text:'edited'}},{id:'story-new',title:'added',params:{alpha:0.3}},{id:b.id,sourcePath:b.sourcePath}],
    shotOrder:['story-new',a.id,b.id],shotPatches:[{id:a.id,patch:{params:{accent:'red'}}},{shotId:a.id,patch:{transition:'fade'}}]});
  const actual=await service.store.open(root);
  assert.deepEqual(actual.shotOrder,['story-new',a.id,b.id]);
  assert.deepEqual(actual.shots[0],{...a,title:'new',transition:'fade',params:{...a.params,text:'edited',accent:'red'}});
  assert.deepEqual(await service.store.readSource(root,actual.shots[0]),source);
  assert.equal(actual.shots[1].sourcePath,'shots/story-new');assert.deepEqual(actual.shots[1].assetIds,[]);
  assert.deepEqual(actual.shots[1].referenceIds,[]);assert.equal(actual.shots[1].params.alpha,0.3);
  assert.equal(actual.shots[1].visual?.kind,'code');assert.equal(saved.previewRevision,actual.revision);
  const stale=await service.rpc('apply',{expectedRevision:opened.revision,shots:rows});
  assert.ok(!stale.ok&&stale.error.code==='REVISION_CONFLICT');
});

test('malformed edits and redirected source folders reject atomically with validation diagnostics',async t=>{
  const {service,rpc}=await fixture(t);
  const opened=await rpc('create',{productionMode:'code_animation'}),initial=opened.project!;
  const {id}=initial.shots[0];
  for(const input of [{shots:null},{shots:[null]},{shots:[{id:null}]},{shots:[{id:'../x'}]},{shots:[{id},{id}]},
    {shots:[{sourcePath:'shots/custom'}]},{videoClips:{}},{videoClips:[null]},{audioClips:{}},{audioMix:{duckingDb:31}},
    {shots:[{id,sourcePath:'shots/other'}]},{shots:[{id:'new',sourcePath:'shots/unrelated'}]},
    {shotPatches:[{id,patch:{sourcePath:'shots/out'}}]},{shotPatches:[{id,patch:{id:'different'}}]},
    {shotPatches:{}},{shotPatches:[null]},{shotPatches:[{id,patch:{assetIds:42}}]},
    {shots:[{id,assetIds:null}]},{shots:[{id,referenceIds:[null]}]},{shots:[{id,intent:{}}]},
    {shots:[{id,params:{fontSize:-1}}]},{shots:[{id,params:[]}]},{shots:[{id,params:{x:{}}}]},
    {shots:[{id,visual:{kind:'bad'}}]},{shots:[{id,visual:{kind:'model_video'}}]},{sources:[null]}]){
    const result=await service.rpc('apply',{...input,title:'must not commit',expectedRevision:initial.revision});
    assert.ok(!result.ok,JSON.stringify(input));
    assert.doesNotMatch(result.error.message,/TypeError|not iterable|Cannot read|not a function/);
  }
  assert.deepEqual((await service.snapshot()).project,initial);
  assert.deepEqual(await service.store.open(opened.root!),initial);
});

test('host assigns stable IDs to draft rows and persists conversation mix settings',async t=>{
  const {service,rpc}=await fixture(t);
  const initial=await rpc('create',{productionMode:'model_video'});
  const audioMix={autoDucking:true,duckingDb:12,targetLufs:-16};
  const added=await rpc('apply',{expectedRevision:initial.project!.revision,audioMix,
    shots:[{title:'intro',durationFrames:90},{title:'end',durationFrames:24}]});
  const reopened=await service.store.open(added.root!);
  assert.deepEqual(reopened.audioMix,audioMix);assert.equal(new Set(reopened.shotOrder).size,2);
  assert.deepEqual(reopened.shots.map(shot=>shot.durationFrames),[90,24]);
  for(const shot of reopened.shots){
    assert.equal(shot.sourcePath,`shots/${shot.id}`);assert.equal(shot.visual?.kind,'model_video');
  }
  const page=pagedProject(reopened,{section:'shots'});assert.ok('items' in page);
  const result=await rpc('apply',{expectedRevision:reopened.revision,shots:page.items});
  assert.deepEqual(result.project!.shots,reopened.shots);assert.deepEqual(result.project!.audioMix,audioMix);
});

test('model storyboards and new shots stay source-free while automatic preview waits for media',async t=>{
  const {service,rpc,previews}=await fixture(t);
  const created=await rpc('create',{productionMode:'model_video',blank:true});
  const proposed=await rpc('apply',{expectedRevision:created.project!.revision,storyboard:{shots:[{title:'start',visual:{kind:'code'},sourcePath:'bad'}]}});
  const first=proposed.project!.shots[0];
  assert.equal(first.visual?.kind,'model_video');
  const edited=await rpc('apply',{expectedRevision:proposed.project!.revision,shots:[{id:first.id},{id:'model-2',sourcePath:'shots/model-2'}]});
  const prepared=await rpc('preview',{prepareOnly:true,expectedRevision:edited.project!.revision});
  for(const snapshot of [created,proposed,edited,prepared]){
    assert.equal(snapshot.previewUrl,null);assert.equal(snapshot.previewRevision,null);assert.equal(snapshot.task,null);
  }
  assert.deepEqual(previews,[]);
  const downgrade=await service.rpc('apply',{expectedRevision:edited.project!.revision,shots:[{id:first.id,visual:{kind:'unresolved'}}]});
  assert.equal(downgrade.ok,false);
  for(const shot of edited.project!.shots){
    assert.equal(shot.visual?.kind,'model_video');
    await assert.rejects(service.store.readSource(edited.root!,shot),{code:'ENOENT'});
  }
  for(const update of [{sources:[{shotId:first.id,source}]},{shotPatches:[{id:first.id,patch:{visual:{kind:'code'}}}]}]){
    const result=await service.rpc('apply',{expectedRevision:edited.project!.revision,...update});
    assert.ok(!result.ok&&result.error.code==='PRODUCTION_POLICY_VIOLATION');
  }
  const result=await service.rpc('export',{expectedRevision:edited.project!.revision});
  assert.ok(!result.ok&&result.error.code==='PRODUCTION_POLICY_VIOLATION');
});

async function modelFixture(service:StudioService,referenceOnly=false){
  const project:VideoProject=createProject('partial','','model_video');
  const path='assets/fixture.mp4';
  project.assets=[{id:'clip',name:'clip',description:'',kind:'video',path,width:1280,height:720,duration:10,hasAudio:false,
    fps:project.target.fps,provenance:{origin:'model_generation',usage:referenceOnly?'reference_only':'production'}}];
  project.videoClips=project.shots.slice(0,2).map(shot=>({id:'binding-'+shot.id,shotId:shot.id,assetId:'clip',trimStart:0,speed:1,fit:'cover',audio:'mute'}));
  return service.store.create({project,assetFiles:[{path,dataBase64:Buffer.from('offline fixture').toString('base64')}]});
}

test('partial model projects resume preview after the last binding and retain real renderer failures',async t=>{
  const {service,rpc,previews}=await fixture(t);
  const {root,project}=await modelFixture(service);
  const partial=await rpc('open',{path:root});assert.equal(partial.task,null);assert.deepEqual(previews,[]);
  const refused=await service.rpc('export',{expectedRevision:project.revision});
  assert.ok(!refused.ok&&refused.error.code==='PRODUCTION_POLICY_VIOLATION');
  const videoClips=[...project.videoClips!,{...project.videoClips![0],id:'final',shotId:project.shots[2].id}];
  const complete=await rpc('apply',{expectedRevision:project.revision,videoClips});
  assert.deepEqual(previews,[complete.project!.revision]);assert.equal(complete.previewRevision,complete.project!.revision);
  const waiting=await rpc('apply',{expectedRevision:complete.project!.revision,videoClips:project.videoClips});
  assert.equal(waiting.previewUrl,null);assert.equal(waiting.previewContentRevision,null);assert.equal(waiting.audioUrl,null);
  service.renderer.preview=async()=>{throw new Error('preview fixture failure');};
  const failed=await rpc('apply',{expectedRevision:waiting.project!.revision,videoClips});
  assert.equal(failed.task?.status,'failed');assert.equal(failed.task?.error,'preview fixture failure');
});

test('missing media does not conceal invalid provenance in an adopted shot',async t=>{
  const {service,rpc}=await fixture(t);
  const {root}=await modelFixture(service,true);
  const failed=await rpc('open',{path:root});
  assert.equal(failed.task?.status,'failed');assert.match(failed.task?.error??'',/参考专用/);
});

test('switching to a pending model project revokes old playback even without publishing new frames',async t=>{
  const baseDirectory=await mkdtemp(join(tmpdir(),'yingliu-policy-'));
  const service=new StudioService({} as HostContext,{baseDirectory,restoreRecent:false});
  t.after(async()=>{await service.dispose();await rm(baseDirectory,{recursive:true,force:true});});
  const result=await service.rpc('create',{productionMode:'code_animation'});
  if(!result.ok)assert.fail(result.error.message);
  const initial=result.value as StudioSnapshot;
  assert.ok(initial.previewUrl,initial.task?.message);
  assert.equal(new URL(initial.previewUrl).hostname,'127.0.0.1');
  const before=await fetch(initial.previewUrl,{method:'HEAD'});assert.equal(before.status,200);
  const pending=await service.setProductionPolicy({expectedRevision:initial.project!.revision,mode:'model_video'});
  assert.equal(pending.task,null);assert.equal(pending.previewUrl,null);
  assert.equal((await fetch(initial.previewUrl,{method:'HEAD'})).status,403);
  await assert.rejects(service.renderer.preview(initial.root!,initial.project!),/permission has expired/);
});

test('two 361-frame MP4 files with sound and an optional tail survive adoption and reopen as exactly 720 frames',async t=>{
  const {detectEnvironment}=await import('../src/host/renderer.ts');
  const env=detectEnvironment();
  if(!env.ffmpegAvailable||!env.ffprobeAvailable)return t.skip('FFmpeg and ffprobe are required');
  const {execFile}=await import('node:child_process'),{promisify}=await import('node:util');
  const {compileSpec}=await import('../src/core/index.ts'),{compileAudioPlan}=await import('../src/host/audio.ts');
  const {readFile,writeFile}=await import('node:fs/promises'),{createHash}=await import('node:crypto');
  const {pngFixture}=await import('./media-gateway.ts');
  const dir=await mkdtemp(join(tmpdir(),'yingliu-two-clips-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const {service,rpc,previews}=await fixture(t);const project=createProject('two clips','','model_video');
  project.shots=project.shots.slice(0,2);project.shots.forEach(s=>s.durationFrames=360);project.shotOrder=project.shots.map(s=>s.id);
  project.target={width:160,height:90,fps:{num:24,den:1},audioMode:'mixed'};project.targetDuration=30;
  const {root}=await service.store.create({project});let snapshot=await rpc('open',{path:root});
  async function generated(path:string,mimeType:string){
    const data=await readFile(path);return {path,mimeType,name:path.split('/').at(-1)!,bytes:data.byteLength,sha256:createHash('sha256').update(data).digest('hex'),metadata:{}};
  }
  const end=join(dir,'tail.png');await writeFile(end,pngFixture);
  for(const [i,shot] of project.shots.entries()){
    const path=join(dir,`clip-${i}.mp4`);
    await promisify(execFile)(env.ffmpegPath,['-v','error','-f','lavfi','-i',`color=c=${i?'blue':'green'}:size=160x90:rate=24`,
      '-f','lavfi','-i','anullsrc=r=48000:cl=stereo','-t',String(361/24),'-c:v','libx264','-c:a','aac',path],{timeout:20000});
    const taskId='fixture-'+i,operation='text-to-video' as const;
    const productionPolicyFingerprint=await service.authorizeMediaOperation(operation,shot.id);
    const args={projectId:project.id,shotId:shot.id,expectedRevision:snapshot.project!.revision,productionPolicyFingerprint,
      provenance:{taskId,connectionId:'offline',model:'fixture',operation,prompt:'色块',inputHashes:[]},
      files:[await generated(path,'video/mp4'),...(i?[]:[{...await generated(end,'image/png'),role:'last_frame' as const}])]};
    const receipt=await service.applyMediaResult(args);
    assert.deepEqual(await service.applyMediaResult(args),receipt);
    await assert.rejects(service.applyMediaResult({...args,shotId:project.shots[1-i]!.id}),/重复绑定/);
    snapshot=await rpc('open',{path:root});
    if(!i)assert.deepEqual(previews,[]);
  }
  const saved=snapshot.project!;assert.equal(saved.assets.length,3);
  assert.equal(saved.assets.find(a=>a.kind==='image')?.provenance?.usage,'reference_only');
  assert.deepEqual(saved.shots.map(s=>s.assetIds),[[],[]]);
  assert.deepEqual(saved.assets.filter(a=>a.kind==='video').map(a=>a.frameCount),[361,361]);
  assertProductionComposition(saved,{forExport:true});
  const spec=compileSpec(saved);assert.equal(spec.durationFrames,720);
  assert.deepEqual(spec.shots.map(s=>[s.startFrame,s.endFrame]),[[0,360],[360,720]]);
  assert.deepEqual(compileAudioPlan(saved).clips.map(c=>[c.start,c.duration]),[[0,15],[15,15]]);
});
