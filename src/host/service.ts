import {defaultTtsSettings,validateTtsSettings} from '../shared/tts-capability.ts';
import {createHash,randomUUID} from 'node:crypto';
import {readFile,mkdir,readdir,rename,open,rm} from 'node:fs/promises';
import {resolve,join,relative,isAbsolute} from 'node:path';
import {homedir} from 'node:os';
import {createProject,compileSpec,defaultSceneSource,updateShot,updateTarget,validateProject,validateGraph,reorderShots} from '../core/index.ts';
import {applyCanvasToProject,assertCanvasDocument,demoteShotToDraftNode,hasCycle,isLayoutOnlyProjectDiff,promoteDraftShotToSequence,reconcileCanvasWithProject} from '../core/canvas.ts';
import {alignNodes,autoArrangeCanvas} from '../client/canvas/snap.ts';
import type {CanvasDocumentV1,CanvasEdgeRecord,CanvasFrameRecord,CanvasNodeRecord} from '../shared/canvas-types.ts';
import {formatAss,formatSrt,projectSubtitles} from '../core/subtitles.ts';
import type {VideoProject,StudioSnapshot,TaskState,TimelineExchangeRecord,EnvironmentSettings,ProviderGroup,RpcResult,SceneSource,Shot,ModelRoute,TtsSettings,AudioClip,VideoClip} from '../shared/types.ts';
import type {HostContext} from './platform.ts';
import {ProjectStore,projectPath,validateStoredProject,validateSources} from './store.ts';
import {exportProjectArchive,importProjectArchive} from './project-archive.ts';
import {exportTimelineExchange} from './timeline-exchange.ts';
import {VideoRenderer,detectEnvironment,renderCheckError} from './renderer.ts';
import {DshSceneGenerator,parseSceneSource,normalizeStoryboard,replaceStoryboard,patchStoryboard} from './generator.ts';
import {SpeechSynthesizer,extractVideoAudio} from './audio.ts';
import {ProjectFileOpener} from './file-opener.ts';
import type {MediaProjectPort} from '../jobs/contracts.ts';
import type {MediaTask,GeneratedFile} from '../jobs/contracts.ts';
import {inspectGeneratedMedia,readProjectImage} from '../media/inspect.ts';
import {deconstructReferenceVideo} from '../media/deconstruct.ts';
import {applyProductionPolicy,assertProductionOperation,assertProductionComposition,productionPolicyFingerprint,productionMode,defaultProductionPolicy,assetOrigin,usesVideoVisual,usesCodeVisual} from '../core/production-policy.ts';
import type {ProductionPolicy} from '../shared/types.ts';
import {mediaOutput,type MediaOperation} from '../jobs/contracts.ts';
import {mediaSignature} from '../jobs/download.ts';
import {writeDurableFile} from '../shared/durable-file.ts';
import {taskFailure,sanitizeTaskFailure} from '../shared/task-diagnostic.ts';
import {readDirectorDocument,readPreviousDirectorApproval,saveDirectorDocument,approveDirectorDocument,validateProjectDirectorPlan} from '../director/document.ts';
import {approvedPrevizScope,matchingPrevizRecord,PREVIZ_EXTENSION,previewAssets,projectPrevizRecords} from '../director/previz.ts';
import {previzAssetIds,type PrevizRecord,type PrevizScope,type PrevizStatus} from '../shared/previz.ts';
import {renderBlenderPreviz} from './blender.ts';
import {localQualityFrames,localExportQuality,localQualityHash,type LocalQualityReport,type LocalQualityFrame} from '../workflows/local-quality.ts';
import {synthesizeLocalSfx} from '../media/local-sfx.ts';
import {syncDirectory} from './directory-sync.ts';
import {hashMediaFile} from '../media/video.ts';
import {freezeImport,freezeLocalVideo,importDigest,retryLocalAppend} from './local-import.ts';

interface TaskRequest { endpoint:'preview'|'export'|'generate'|'timeline.exchange'; payload:Record<string,string> }
interface RecordedTask extends TaskState { recordVersion?:1; revision?:number; request?:TaskRequest; retryOf?:string }
function timelineExchangeRecord(input:unknown,revision:number|undefined):TimelineExchangeRecord|undefined{
  if(!input||typeof input!=='object')return;
  const value=input as Partial<TimelineExchangeRecord>;
  if(typeof value.folder!=='string'||!/^exports\/timeline-\d+-[a-f0-9-]{36}$/.test(value.folder)||!value.folder.startsWith(`exports/timeline-${revision}-`))return;
  const formats=(['otio','fcpxml','edl'] as const).filter(format=>Array.isArray(value.formats)&&value.formats.includes(format));
  if(formats.length<2||!formats.includes('otio')||!formats.includes('fcpxml'))return;
  const notes=Array.isArray(value.notes)?value.notes.filter(note=>typeof note==='string').slice(0,8).map(note=>note.slice(0,400)):[];
  return {folder:value.folder,formats,notes};
}
function assertTimelineWorkbench(callerSessionId?:string):void{
  if(callerSessionId)throw Object.assign(new Error('请在工作台导出时间轴交换包'),{code:'TIMELINE_EXPORT_REQUIRES_WORKBENCH'});
}
const legacySpeechKey='DSH_VIDEO_STUDIO_TTS_API_KEY';
function speechOrigin(endpoint:string):string|undefined {
  try{const url=new URL(endpoint);return ['http:','https:'].includes(url.protocol)?url.origin:undefined;}
  catch{return undefined;}
}
function failedShotIds(value:unknown):string[]|undefined {
  if(!Array.isArray(value))return;
  const ids=[...new Set(value.filter((id):id is string=>typeof id==='string'&&!!id))];
  return ids.length?ids:undefined;
}

/** Only failures before synthesize() is called are safe to retry without submission ambiguity. */
export function speechPreflightFailure(error:unknown):Error&{submissionUncertain:false}{
  return Object.assign(new Error(error instanceof Error?error.message:String(error),{cause:error}),{submissionUncertain:false as const});
}

export class StudioService {
  readonly store:ProjectStore;readonly renderer:VideoRenderer;
  private static speechSettingsQueues=new Map<string,Promise<void>>();
  private project:VideoProject|null=null;private root:string|null=null;
  private task:RecordedTask|null=null;private controller?:AbortController;private job?:Promise<void>;
  private previzRun?:{projectId:string;shotId:string;controller:AbortController;result:Promise<PrevizRecord>};
  private commands:Promise<unknown>=Promise.resolve();
  private providers:ProviderGroup[]=[];private previewUrl:string|null=null;private previewRevision:number|null=null;private assetBaseUrl:string|null=null;
  private previewContentRevision:number|null=null;
  private settings:EnvironmentSettings;private initialized:Promise<void>;private disposed=false;
  private readonly baseDirectory:string;
  private readonly restoreRecent:boolean;
  private readonly speech=new SpeechSynthesizer();
  private readonly fileOpener:ProjectFileOpener;
  private audioUrl:string|null=null;
  private readonly resolveSpeechModel?:()=>Promise<{settings:TtsSettings;release?:()=>void}|undefined>;
  private tts:TtsSettings={endpoint:'local:say',model:'',voice:'',speed:1,enabled:false};
  constructor(private ctx:HostContext,config:{baseDirectory?:string;restoreRecent?:boolean;fileOpener?:ProjectFileOpener;resolveSpeechModel?:()=>Promise<{settings:TtsSettings;release?:()=>void}|undefined>}={}){
    this.fileOpener=config.fileOpener??new ProjectFileOpener();
    this.resolveSpeechModel=config.resolveSpeechModel;
    this.baseDirectory=resolve(config.baseDirectory??process.env.DSH_VIDEO_PROJECTS??join(homedir(),'Documents','DSHVideoProjects'));
    this.restoreRecent=config.restoreRecent!==false;
    this.store=new ProjectStore({baseDirectory:this.baseDirectory});
    this.renderer=new VideoRenderer(this.store);
    const env=detectEnvironment();this.tts=defaultTtsSettings(env);this.settings={browserPath:env.browserPath,ffmpegPath:env.ffmpegPath,ffprobePath:env.ffprobePath};
    this.initialized=this.initialize();
  }
  private async initialize(){
    try{this.settings={...this.settings,...JSON.parse(await readFile(join(this.baseDirectory,'environment.json'),'utf8'))};}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    await this.readSpeechSettings();
    const recent=this.restoreRecent?await this.store.recent():[];
    if(recent[0])try{this.project=await this.store.open(recent[0].path);this.root=recent[0].path;await this.recoverTask();await this.refreshAfterCommit();}catch{/* Recent path may have been moved; keep the picker usable. */}
  }
  async snapshot():Promise<StudioSnapshot>{await this.initialized;const credentials=this.credentials();return structuredClone({project:this.project,root:this.root,task:this.task,previewUrl:this.previewUrl,previewRevision:this.previewRevision,previewContentRevision:this.previewContentRevision,assetBaseUrl:this.assetBaseUrl,audioUrl:this.audioUrl,tts:{...this.tts,apiKey:undefined},ttsConfigured:!!(await credentials?.resolve('DSH_VIDEO_STUDIO_TTS_API_KEY')),providers:this.providers,environment:detectEnvironment(this.settings),recent:await this.store.recent()});}
  /** Trusted host port: generated paths never cross the public RPC or model tool surface. */
  async inspectMediaProject(){await this.initialized;const {project}=this.required();return {revision:project.revision,shotIds:project.shots.map(shot=>shot.id)};}
  async authorizeMediaOperation(operation:MediaOperation,shotId?:string,expectedFingerprint?:string):Promise<string>{
    await this.initialized;const {project}=this.required();
    assertProductionOperation(project,mediaOutput(operation),shotId?[shotId]:undefined);
    const fingerprint=productionPolicyFingerprint(project);
    if(expectedFingerprint!==undefined&&expectedFingerprint!==fingerprint)throw Object.assign(new Error('制作模式或许可已变化，旧任务不能继续提交或自动采用'),{code:'PRODUCTION_POLICY_CHANGED',submissionUncertain:false});
    return fingerprint;
  }
  async submitAuthorizedMedia<T>(operation:MediaOperation,shotId:string|undefined,fingerprint:string|undefined,submit:()=>Promise<T>):Promise<T>{
    await this.initialized;return this.enqueue(async()=>{
      if(!fingerprint)throw Object.assign(new Error('旧排队任务没有制作许可快照，请核对后新建任务'),{code:'PRODUCTION_POLICY_REQUIRED',submissionUncertain:false});
      await this.authorizeMediaOperation(operation,shotId,fingerprint);return submit();
    });
  }
  /** Workbench may set the full policy. A session may set only the base mode and cannot grant hybrid scope or media permissions. */
  async setProductionPolicy(data:{expectedRevision:number;mode:ProductionPolicy['mode'];baseMode?:'code_animation'|'model_video';allowGeneratedImages?:boolean;allowImportedVideo?:boolean;shotIds?:string[];operations?:('code'|'video')[];source?:'session'}):Promise<StudioSnapshot>{
    await this.initialized;return this.enqueue(async()=>{
      this.assertIdle();this.assertRevision(data,true);const {project}=this.required();
      if(data.source==='session'){
        if(data.mode!=='code_animation'&&data.mode!=='model_video')throw new Error('会话只能确认代码动画或模型视频');
        if(data.allowGeneratedImages===true||data.allowImportedVideo===true||data.baseMode!==undefined||data.shotIds!==undefined||data.operations!==undefined)throw Object.assign(new Error('混合范围、生成图片和导入未知视频须由用户在工作台的制作要求中确认，智能体不能自行授权'),{code:'PRODUCTION_CONFIRMATION_REQUIRED'});
        if(productionMode(project)===data.mode)return this.snapshot();
        data={...data,allowGeneratedImages:project.productionPolicy?.allowGeneratedImages===true,allowImportedVideo:project.productionPolicy?.allowImportedVideo===true};
      }
      const policy:ProductionPolicy={...defaultProductionPolicy(data.mode),allowGeneratedImages:data.allowGeneratedImages===true,allowImportedVideo:data.allowImportedVideo===true};
      if(data.mode==='hybrid'){
        const prior=productionMode(project);policy.baseMode=data.baseMode??project.productionPolicy?.baseMode??(prior==='code_animation'||prior==='model_video'?prior:undefined);
        if(policy.baseMode!=='code_animation'&&policy.baseMode!=='model_video')throw new Error('请明确未授权镜头继续使用的基线制作方式');
        if(!Array.isArray(data.shotIds)||!data.shotIds.length||new Set(data.shotIds).size!==data.shotIds.length||data.shotIds.some(id=>!project.shots.some(shot=>shot.id===id)))throw new Error('请明确选择允许混合的现有镜头');
        if(!Array.isArray(data.operations)||!data.operations.length||data.operations.some(op=>op!=='code'&&op!=='video'))throw new Error('请明确允许的代码/视频操作');
        policy.hybridGrants=[{id:randomUUID(),projectId:project.id,shotIds:[...data.shotIds],operations:[...new Set(data.operations)],confirmedAt:new Date().toISOString()}];
      }
      const next=applyProductionPolicy(project,policy);await this.persist(next,{},data.source==='session'?'会话确认制作模式':'用户设置制作模式');return this.snapshot();
    });
  }
  async readMediaImage(assetId:string,shotId?:string){await this.initialized;const {root,project}=this.required();return readProjectImage(root,project,assetId,shotId);}
  async readLipSyncAsset(assetId:string,kind:'video'|'audio',shotId?:string){
    await this.initialized;
    const {root,project}=this.required(),asset=project.assets.find(item=>item.id===assetId&&item.kind===kind);
    if(!asset?.path)throw new Error('口型同步素材不属于当前工程');
    if(shotId){
      const shot=project.shots.find(item=>item.id===shotId);
      const attached=shot?.assetIds.includes(assetId)||shot?.referenceIds.includes(assetId)||
        project.videoClips?.some(clip=>clip.shotId===shotId&&clip.assetId===assetId)||
        project.audioClips?.some(clip=>(!clip.shotId||clip.shotId===shotId)&&clip.assetId===assetId);
      if(!shot||!attached)throw new Error('口型同步素材未绑定到本轮镜头');
    }
    const file=await open(await projectPath(root,asset.path),'r');
    const limit=32*1024*1024;
    try{
      const info=await file.stat();
      if(!info.isFile()||info.size<12||info.size>limit)throw new Error('口型同步素材大小超出限制');
      const bytes=Buffer.alloc(info.size+1);
      let length=0;
      while(length<bytes.length){
        const {bytesRead}=await file.read(bytes,length,bytes.length-length,length);
        if(!bytesRead)break;
        length+=bytesRead;
      }
      if(length!==info.size)throw new Error('口型同步素材在读取期间发生变化');
      const mime=kind==='video'&&mediaSignature(bytes)==='video/mp4'?'video/mp4'
        :kind==='audio'&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WAVE'?'audio/wav':undefined;
      if(!mime)throw new Error('口型同步需要 MP4 视频和 WAV 配音');
      return {bytes:bytes.subarray(0,length),mime};
    }finally{await file.close();}
  }
  async validateMediaArtifact(path:string,mimeType:string,signal?:AbortSignal){await this.initialized;return inspectGeneratedMedia(path,mimeType,this.settings,signal);}
  async applyMediaResult(input:Parameters<MediaProjectPort['applyResult']>[0]):Promise<{assetIds:string[];revision:number}>{
    await this.initialized;
    return this.enqueue(async()=>{
      if(this.disposed)throw new Error('插件服务已停止');this.assertIdle();const {root,project}=this.required();
      if(input.projectId!==project.id)throw new Error('媒体任务工程不匹配');
      const applications=(project.extensions.mediaApplications??{}) as Record<string,{assetIds:string[];revision:number;shotId?:string|null}>;
      const prior=applications[input.provenance.taskId];
      if(prior){
        if(prior.shotId!==undefined&&prior.shotId!==(input.shotId??null))throw new Error('素材已采用，不能重复绑定到其他镜头');
        return {assetIds:[...prior.assetIds],revision:prior.revision};
      }
      this.assertRevision(input,true);if(input.shotId&&!project.shots.some(shot=>shot.id===input.shotId))throw new Error('媒体任务镜头已不存在');
      if(!input.productionPolicyFingerprint)throw new Error('采用媒体必须有宿主记录的制作许可快照');
      await this.authorizeMediaOperation(input.provenance.operation,input.shotId,input.productionPolicyFingerprint);
      const next=structuredClone(project),assetIds:string[]=[];
      for(const file of input.files){
        const asset=await this.store.importAsset(root,{path:file.path,mime:file.mimeType,name:file.name,description:input.provenance.prompt},this.settings);
        Object.assign(asset,{generation:structuredClone(input.provenance),provenance:{origin:'model_generation',usage:file.role==='last_frame'?'reference_only':'production'}});next.assets.push(asset);assetIds.push(asset.id);next.graph.positions[asset.id]=[60,80+(next.assets.length-1)*180];
      }
      if(!assetIds.length)throw new Error('媒体任务没有可采用的结果');
      const shot=next.shots.find(item=>item.id===input.shotId);
      if(shot){
        const imageIds=next.assets.filter(asset=>assetIds.includes(asset.id)&&asset.kind==='image'&&asset.provenance?.usage!=='reference_only').map(asset=>asset.id);shot.assetIds=[...new Set([...shot.assetIds,...imageIds])];
        const video=next.assets.find(asset=>assetIds.includes(asset.id)&&asset.kind==='video');
        if(video){next.schemaVersion=3;shot.visual={kind:'model_video'};next.videoClips=[...(next.videoClips??[]).filter(clip=>clip.shotId!==shot.id),{id:randomUUID(),shotId:shot.id,assetId:video.id,trimStart:0,trimEnd:video.duration,speed:1,fit:'cover',audio:video.hasAudio?'keep':'mute'}];if(video.hasAudio)next.target.audioMode='mixed';}
      }
      const applied={assetIds,revision:project.revision+1};next.extensions.mediaApplications={...applications,[input.provenance.taskId]:{...applied,shotId:input.shotId??null}};
      await this.persist(next,{},'采用生成媒体');return structuredClone(applied);
    });
  }
  async workflowSource(shotId:string):Promise<SceneSource>{await this.initialized;const {root,project}=this.required(),shot=project.shots.find(item=>item.id===shotId);if(!shot)throw new Error('镜头不存在');return this.store.readSource(root,shot);}
  async commitWorkflow(expectedRevision:number,next:VideoProject,sources:Record<string,SceneSource>,label:string):Promise<StudioSnapshot>{
    await this.initialized;return this.enqueue(async()=>{
      if(this.disposed)throw new Error('插件服务已停止');this.assertIdle();const current=this.required().project;
      if(next.id!==current.id)throw new Error('协作任务工程不匹配');
      const applications=next.extensions.workflowApplications as Record<string,number>|undefined,existing=current.extensions.workflowApplications as Record<string,number>|undefined;
      if(applications&&Object.keys(applications).some(id=>applications[id]===expectedRevision+1&&existing?.[id]===applications[id]))return this.snapshot();
      this.assertRevision({expectedRevision},true);if(productionPolicyFingerprint(current)!==productionPolicyFingerprint(next))throw new Error('协作候选不能更改制作许可');this.assertActiveVisuals(next);await this.persist(next,sources,label);return this.snapshot();
    });
  }
  async stageWorkflowMedia(task:MediaTask,files:GeneratedFile[],signal:AbortSignal){
    await this.initialized;signal.throwIfAborted();if(this.disposed)throw new Error('插件服务已停止');
    const {root,project}=this.required();if(task.projectId!==project.id)throw new Error('媒体任务工程不匹配');
    const environment=structuredClone(this.settings),assets=[];
    for(const file of files){signal.throwIfAborted();const asset=await this.store.importAsset(root,{path:file.path,mime:file.mimeType,name:file.name,description:task.prompt},environment,signal);
      asset.generation={taskId:task.id,connectionId:task.connection.id,model:task.model.model,operation:task.operation,prompt:task.prompt,inputHashes:task.inputHashes};asset.provenance={origin:'model_generation',usage:'production'};assets.push(asset);}
    return assets;
  }
  async workflowVoiceSettings(){return this.speechSettings();}
  async workflowVoiceIdentity(){const settings=await this.speechSettings();return createHash('sha256').update(JSON.stringify({endpoint:settings.endpoint,model:settings.model,voice:settings.voice,speed:settings.speed,enabled:settings.enabled})).digest('hex');}
  async stageWorkflowVoice(shotId:string,text:string,signal:AbortSignal,settings?:TtsSettings){
    let root:string,shot:Shot,speech:TtsSettings,environment:EnvironmentSettings;
    try{
      await this.initialized;if(this.disposed)throw new Error('插件服务已停止');signal.throwIfAborted();
      const current=this.required();root=current.root;const target=current.project.shots.find(item=>item.id===shotId);if(!target)throw new Error('配音目标镜头不存在');shot=target;
      if(typeof text!=='string'||!text.trim())throw new Error('配音文本不能为空');
      speech=structuredClone(settings??await this.speechSettings());if(!speech.enabled)throw new Error('请先启用并配置配音提供方');
      environment=structuredClone(this.settings);validateTtsSettings(speech,detectEnvironment(environment));signal.throwIfAborted();
    }catch(error){throw speechPreflightFailure(error);}
    return this.speech.synthesize(root,{text,name:shot.title+' · 配音'},speech,environment,signal);
  }
  async captureWorkflowFrame(frame:number,signal:AbortSignal,candidate?:import('../workflows/contracts.ts').WorkflowCandidate){
    await this.initialized;signal.throwIfAborted();const {root,project}=this.required();if(candidate){if(candidate.project.id!==project.id)throw new Error('候选工程不匹配');return this.renderer.captureCandidate(root,candidate.project,candidate.sources,this.settings,frame,signal);}
    return this.enqueue(async()=>{signal.throwIfAborted();const {root,project}=this.required(),capture=await this.renderer.capture(root,project,this.settings,frame,signal);return {bytes:await readFile(capture.path),mime:'image/png',sha256:capture.sha256};});
  }
  /** A trusted review requests the actual candidate, never the currently adopted live preview. */
  async previewWorkflowCandidate(candidate:import('../workflows/contracts.ts').WorkflowCandidate&{expectedRevision?:number},candidateHash:string,shotIds?:string[],signal?:AbortSignal){
    await this.initialized;signal?.throwIfAborted();const {root,project}=this.required(),pinned=structuredClone(candidate);
    const expectedRevision=pinned.expectedRevision??pinned.project.revision,policyFingerprint=productionPolicyFingerprint(pinned.project);
    if(createHash('sha256').update(JSON.stringify(pinned)).digest('hex')!==candidateHash)throw new Error('候选 hash 与实际内容不一致');
    const assertAuthorized=()=>{
      if(this.disposed)throw new Error('插件服务已停止');const current=this.required();
      if(current.root!==root||current.project.id!==project.id||pinned.project.id!==project.id)throw new Error('候选工程不匹配');
      if(current.project.revision!==expectedRevision||pinned.project.revision!==expectedRevision)throw Object.assign(new Error('候选审看版本已过期，请重新生成当前版本的审看片'),{code:'REVISION_CONFLICT'});
      if(productionPolicyFingerprint(current.project)!==policyFingerprint)throw Object.assign(new Error('制作模式或许可已变化，旧候选不能继续审看'),{code:'PRODUCTION_POLICY_CHANGED'});
    };
    assertAuthorized();return this.renderer.previewCandidate(root,pinned,this.settings,{candidateHash,shotIds,assertAuthorized},signal);
  }
  private required(){if(!this.project||!this.root)throw new Error('请先新建或打开项目');return {project:this.project,root:this.root};}
  private assertIdle(){if(this.task?.status==='running')throw new Error('已有任务运行，请等待或取消');}
  private async refreshPreview(automatic=false){
    if(!this.project||!this.root)return;
    if(automatic)await this.renderer.syncPreviewPolicy(this.root,this.project);
    this.assetBaseUrl=await this.renderer.assetBaseUrl(this.root);
    for(const output of this.project.outputs){output.path=join(this.root,'exports',output.id,'video.mp4');output.url=new URL(`exports/${encodeURIComponent(output.id)}/video.mp4`,this.assetBaseUrl).href;}
    this.previewUrl=null;this.previewRevision=null;this.previewContentRevision=null;this.audioUrl=null;
    if(automatic&&!validateGraph(this.project).ok)return;
    const spec=compileSpec(this.project);
    if(automatic&&productionMode(this.project)==='model_video'){
      // Pending shots have no frames yet. Still check the rest for policy or provenance errors.
      const ready=spec.shots.filter(shot=>shot.videoClip||shot.visual?.kind!=='model_video'&&shot.visual?.kind!=='imported_video');
      if(ready.length!==spec.shots.length){
        assertProductionComposition({...this.project,shotOrder:ready.map(shot=>shot.id)});
        return;
      }
    }
    this.previewUrl=await this.renderer.preview(this.root,this.project);this.previewRevision=this.project.revision;this.previewContentRevision=this.previewRevision;
    this.audioUrl=await this.renderer.audioPreview(this.root,this.project,this.settings);
    for(const output of this.project.outputs){output.path=join(this.root,'exports',output.id,'video.mp4');output.url=new URL(`exports/${encodeURIComponent(output.id)}/video.mp4`,this.assetBaseUrl).href;}
  }
  private async refreshAfterCommit():Promise<void>{
    try{await this.refreshPreview(true);}catch(error){
      this.previewUrl=null;this.previewRevision=null;this.previewContentRevision=null;this.audioUrl=null;
      const message=await this.redact(error instanceof Error?error.message:String(error)),now=new Date().toISOString();
      const failed:RecordedTask={id:randomUUID(),kind:'preview',status:'failed',progress:0,message:'工程已保存，预览准备失败：'+message,error:message,startedAt:now,finishedAt:now,revision:this.required().project.revision,failure:taskFailure(error,'preview_refresh'),recordVersion:1,request:this.recordedRequest('preview',{})};
      // Saving during export must still acknowledge the committed edit and keep the export owner.
      if(this.task?.status!=='running')this.task=failed;
      try{await this.writeTaskJournal(this.required().root,failed);}catch{failed.message+='；任务日志写入失败，请检查工程目录权限';}
    }
  }
  private async persist(next:VideoProject,sources:Record<string,SceneSource>={},label='编辑工程',historyGroup?:string,options:{skipPreviewRefresh?:boolean;releaseCanvasMediaRequest?:{nodeId:string;requestId:string}}={}){
    const {root,project:current}=this.required();const previousRevision=current.revision;next=structuredClone(next);next.revision=current.revision+1;this.fitAudio(next);
    // Preserve the existing scene when a shot is moved out of the main cut, and
    // restore it on promotion. The draft travels with the project archive.
    const nextCanvas=next.extensions.canvas as CanvasDocumentV1|undefined;
    const priorCanvas=current.extensions.canvas as CanvasDocumentV1|undefined;
    if(Array.isArray(nextCanvas?.nodes)){
      for(const node of nextCanvas.nodes){
        if(node?.type!=='storyboard/draft-shot'||!node.data?.sourceShot)continue;
        const previous=current.shots.find(s=>s.id===node.data.sourceShotId);
        if(!previous||next.shots.some(s=>s.id===previous.id))continue;
        try{node.data.sourceScene=await this.store.readSource(root,previous,current.revision);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
      }
      for(const node of Array.isArray(priorCanvas?.nodes)?priorCanvas.nodes:[]){
        if(node?.type!=='storyboard/draft-shot'||!node.data?.sourceScene||nextCanvas.nodes.some(n=>n?.id===node.id))continue;
        const restored=next.shots.find(s=>s.id===node.data.sourceShotId&&!current.shots.some(old=>old.id===s.id));
        if(restored&&usesCodeVisual(restored)&&sources[restored.id]===undefined)sources={...sources,[restored.id]:parseSceneSource(JSON.stringify(node.data.sourceScene))};
      }
    }
    if(Object.keys(sources).length)assertProductionOperation(next,'code',Object.keys(sources));
    this.project=await this.store.commit(root,next,sources,{expectedRevision:current.revision,label,historyGroup,releaseCanvasMediaRequest:options.releaseCanvasMediaRequest});
    if(options.skipPreviewRefresh){
      // Spatial-only canvas edits keep an already-fresh preview valid without re-rendering frames.
      if(this.previewUrl&&this.previewRevision===previousRevision)this.previewRevision=this.project.revision;
      return;
    }
    // Rendering follows the durable commit. A preview failure leaves the new version undoable.
    await this.refreshAfterCommit();
  }
  private async apply(data:any){
    this.assertIdle();const {project:current}=this.required();let project=structuredClone(current);
    const incoming=data.project??{};
    const metadata={...incoming,...data};
    for(const key of ['title','topic'] as const)if(typeof metadata[key]==='string')project[key]=metadata[key];
    if(metadata.targetDuration!==undefined)project.targetDuration=Number(metadata.targetDuration);
    if(metadata.target)project=updateTarget(project,metadata.target);
    if(metadata.graph)project.graph=structuredClone(metadata.graph);
    if(metadata.assets!==undefined){
      if(!Array.isArray(metadata.assets))throw new Error('assets须为数组');
      if(metadata.assets.some((asset:unknown)=>!asset||typeof asset!=='object'||Array.isArray(asset)))throw new Error('镜头与资产必须是对象');
      project.assets=structuredClone(metadata.assets);
    }
    if(metadata.shots!==undefined||metadata.storyboard!==undefined){
      project.shots=metadata.shots!==undefined?replaceStoryboard(project,metadata.shots):normalizeStoryboard(metadata.storyboard,project);
      project.shotOrder=project.shots.map(s=>s.id);delete project.extensions.graphEdges;
    }
    if(metadata.shotOrder!==undefined){
      if(!Array.isArray(metadata.shotOrder))throw new Error('镜头、资产和镜头顺序须为数组');
      project=reorderShots(project,metadata.shotOrder);
    }
    if(metadata.shotPatches!==undefined)project.shots=patchStoryboard(project.shots,metadata.shotPatches);
    if(metadata.audioClips!==undefined)project.audioClips=structuredClone(metadata.audioClips);
    if(metadata.audioMix!==undefined)project.audioMix=structuredClone(metadata.audioMix);
    if(metadata.sessionIds)project.sessionIds=[...new Set<string>(metadata.sessionIds)];
    if(metadata.productionPolicy!==undefined||metadata.schemaVersion!==undefined)throw new Error('制作模式只能由用户在制作要求中确认，普通更新不能修改');
    if(metadata.videoClips!==undefined)project.videoClips=structuredClone(metadata.videoClips);
    if(metadata.storyboard||metadata.shots){
      const shotIds=new Set(project.shots.map(shot=>shot.id));
      if(project.subtitles)project.subtitles=project.subtitles.filter(cue=>!cue.shotId||shotIds.has(cue.shotId));
    }
    if(metadata.extensions)project.extensions={...project.extensions,...metadata.extensions};
    this.assertPublicProjectUpdate(current,project);
    this.fitAudio(project);
    if(metadata.sources!==undefined&&!Array.isArray(metadata.sources))throw new Error('sources 须为数组');
    const sources=(metadata.sources??[]).map((item:any)=>{
      if(!item?.source)throw new Error('场景源码需要 html、css、js 三个字符串');
      return {shotId:item.shotId,source:parseSceneSource(JSON.stringify(item.source))};
    });
    await this.persist(project,validateSources(project,sources),String(data.label??'应用分镜与源码变更'));
  }
  private assertActiveVisuals(project:VideoProject):void{
    for(const shot of project.shots){
      if(usesCodeVisual(shot)&&productionMode(project)!=='unresolved')assertProductionOperation(project,'code',[shot.id]);
      if(usesVideoVisual(shot)){
        assertProductionOperation(project,'video',[shot.id]);
        if(project.videoClips?.some(clip=>clip.shotId===shot.id))assertProductionComposition({...project,shotOrder:[shot.id]});
      }
      for(const id of shot.assetIds){const asset=project.assets.find(item=>item.id===id);if(asset?.kind==='video'||asset?.provenance?.usage==='reference_only')throw new Error('动态视频或参考专用资产不能直接暴露给场景源码');}
    }
  }
  /** Edits may change content, never the host's authority or the origin of an existing file. */
  private assertPublicProjectUpdate(current:VideoProject,next:VideoProject):void{
    if(!Array.isArray(next.shots)||!Array.isArray(next.assets)||!Array.isArray(next.shotOrder))throw new Error('镜头、资产和镜头顺序须为数组');
    if(next.audioClips!==undefined&&(!Array.isArray(next.audioClips)||next.audioClips.some(clip=>!clip)))throw new Error('音频片段引用无效');
    if(next.videoClips!==undefined&&!Array.isArray(next.videoClips))throw new Error('视频片段须为数组');
    if(next.videoClips?.some(clip=>!clip))throw new Error('视频片段无效');
    if(next.extensions?.canvas!==undefined&&JSON.stringify(current.extensions.canvas)!==JSON.stringify(next.extensions.canvas))assertCanvasDocument(next.extensions.canvas);
    if(next.schemaVersion!==current.schemaVersion||productionPolicyFingerprint(current)!==productionPolicyFingerprint(next))throw new Error('普通保存不能更改制作模式、许可或工程格式');
    for(const key of ['mediaApplications','workflowApplications','workflowInitializations','importApplications','directorDocument','directorApprovedDocument','previzApprovals'])if(JSON.stringify(current.extensions[key])!==JSON.stringify(next.extensions[key]))throw new Error('普通编辑不能伪造媒体任务或协作采用回执');
    for(const asset of next.assets){
      const previous=current.assets.find(item=>item.id===asset.id);
      if(!previous){if(asset.kind!=='text'||asset.path||asset.originalPath||asset.generation||asset.provenance)throw new Error('新媒体必须通过导入或候选采用入口写入');continue;}
      const oldFields=previous as unknown as Record<string,unknown>,newFields=asset as unknown as Record<string,unknown>;
      for(const key of new Set([...Object.keys(oldFields),...Object.keys(newFields)]))if(!['name','description','text'].includes(key)&&JSON.stringify(oldFields[key])!==JSON.stringify(newFields[key]))throw new Error('普通编辑不能修改媒体来源、用途、文件身份或探测元数据');
    }
    const priorShots=new Map(current.shots.map(shot=>[shot.id,shot]));
    for(const shot of next.shots){
      if(!shot||typeof shot!=='object'||Array.isArray(shot))throw new Error('镜头与资产必须是对象');
      const previous=priorShots.get(shot.id);
      if(previous&&shot.sourcePath!==previous.sourcePath)throw new Error('镜头源码路径由宿主管理，不能改写');
      for(const key of ['assetIds','referenceIds'] as const)if(!Array.isArray(shot[key]))throw new Error(`镜头 ${shot.id} 的 ${key} 须为数组`);
      if(!shot.visual)shot.visual=previous?.visual??{kind:productionMode(next)==='code_animation'?'code':productionMode(next)==='model_video'?'model_video':'unresolved'};
    }
    this.assertActiveVisuals(next);const document=readDirectorDocument(next);if(document)validateProjectDirectorPlan(next,document.plan);
  }
  private fitAudio(project:VideoProject,fitDuration=true):void{
    const check=validateProject(project);if(!check.ok)throw new Error(check.errors.join('\n'));
    if(project.target.audioMode==='none')return;
    const fps=project.target.fps.num/project.target.fps.den;
    for(const clip of project.audioClips??[]){
      if(clip.role!=='voice'||clip.loop)continue;
      const asset=project.assets.find(a=>a.id===clip.assetId)!;
      const end=clip.startSeconds+Math.min(clip.trimEnd??asset.duration!,asset.duration!)-clip.trimStart;
      if(clip.trimStart>=asset.duration!)throw new Error('旁白裁剪起点超出音频长度');
      if(clip.shotId){
        const shot=project.shots.find(s=>s.id===clip.shotId)!;
        if(end>shot.durationFrames/fps+1e-6){
          if(project.extensions.lockDuration===true||!fitDuration)throw new Error(`旁白超出镜头时长 ${(end-shot.durationFrames/fps).toFixed(2)} 秒，请调整裁剪、旁白或解除时长锁定`);
          shot.durationFrames=Math.ceil((end+.25)*fps);
        }
      }else if(end>project.shots.reduce((sum,s)=>sum+s.durationFrames/fps,0)+1e-6)throw new Error('全片旁白超出成片时长，请延长镜头或裁剪音频');
    }
  }
  private withAudioClip(project:VideoProject,assetId:string,data:any):VideoProject{
    const asset=project.assets.find(a=>a.id===assetId&&a.kind==='audio');if(!asset)throw new Error('请选择音频资产');
    const clip:AudioClip={id:randomUUID(),assetId,role:data.role??'voice',shotId:data.shotId,startSeconds:Number(data.startSeconds??0),trimStart:Number(data.trimStart??0),trimEnd:data.trimEnd,volume:Number(data.volume??1),fadeIn:Number(data.fadeIn??0),fadeOut:Number(data.fadeOut??0),loop:!!data.loop};
    project.audioClips=[...(project.audioClips??[]).filter(c=>!data.replaceVoice||c.role!=='voice'||c.shotId!==clip.shotId),clip];project.target.audioMode='mixed';
    this.fitAudio(project,data.fitDuration!==false);project.revision++;return project;
  }
  private async importLocal(data:any,audio:boolean):Promise<void>{
    const {root}=this.required(),temporary=await projectPath(root,`.studio/imports/input-${randomUUID()}.video`),video=await freezeLocalVideo(data,temporary,this.settings.maxVideoBytes??512*1024*1024);
    try{
    const input=video?.input??await freezeImport(data,this.settings.maxVideoBytes),placement:Record<string,unknown>={};
    if(audio)for(const key of ['role','shotId','startSeconds','trimStart','trimEnd','volume','fadeIn','fadeOut','loop','replaceVoice','fitDuration'])if(data[key]!==undefined)placement[key]=data[key];
    const digest=importDigest(video?{...input,path:undefined,dataBase64:'sha256:'+video.sha256}:input,audio?placement:undefined),requestId=data.requestId??randomUUID();
    if(typeof requestId!=='string'||requestId.length<1||requestId.length>300)throw new Error('导入 requestId 须为 1–300 字符');
    const key=createHash('sha256').update(requestId).digest('hex'),receiptFile=await projectPath(root,`.studio/imports/${key}.json`);
    type Receipt={version:1;projectId:string;digest:string;asset:import('../shared/types.ts').Asset;assetHash:string;fileHash?:string};
    const prior=()=>{
      const record=(this.required().project.extensions.importApplications as Record<string,{digest:string;assetId:string}>|undefined)?.[key];
      if(record&&record.digest!==digest)throw Object.assign(new Error('相同导入请求 ID 不能用于不同内容'),{code:'IMPORT_REQUEST_CONFLICT'});return record;
    };
    if(prior())return;
    let receipt:Receipt;
    try{receipt=JSON.parse(await readFile(receiptFile,'utf8')) as Receipt;
      if(receipt.version!==1||receipt.projectId!==this.required().project.id||receipt.digest!==digest||!receipt.asset||createHash('sha256').update(JSON.stringify(receipt.asset)).digest('hex')!==receipt.assetHash)throw Object.assign(new Error('导入回执损坏或请求内容变化；未重新导入'),{code:'IMPORT_RECEIPT_INVALID'});
      if(receipt.asset.path&&await hashMediaFile(await projectPath(root,receipt.asset.path))!==receipt.fileHash)throw new Error('导入回执的媒体内容已变化');
    }catch(error){
      if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
      // A missing artifact behind an existing receipt is corruption, not a new request.
      try{await readFile(receiptFile);throw new Error('导入回执引用的素材文件缺失');}catch(check){if((check as NodeJS.ErrnoException).code!=='ENOENT')throw check;}
      const asset=await this.store.importAsset(root,input,this.settings);let fileHash:string|undefined;
      // Imported files are plugin-owned; fsync needs a writable handle on Windows.
      if(asset.path){const file=await projectPath(root,asset.path),handle=await open(file,'r+');try{await handle.sync();fileHash=await hashMediaFile(file);}finally{await handle.close();}}
      if(asset.path)await syncDirectory(join(root,'assets'));
      receipt={version:1,projectId:this.required().project.id,digest,asset,assetHash:createHash('sha256').update(JSON.stringify(asset)).digest('hex'),fileHash};
      await writeDurableFile(receiptFile,JSON.stringify(receipt)+'\n');
    }
    let attempts=0;
    const nonAppendConflict=()=>Object.assign(new Error('工程在导入时已变化；替换音轨或调整现有时长不能自动合并。已保留导入素材，请读取最新工程后确认修改并复用原 requestId'),{code:'REVISION_CONFLICT'});
    await retryLocalAppend(async()=>{
      if(prior())return;
      const current=this.required().project,next=structuredClone(current);next.assets.push(structuredClone(receipt.asset));next.graph.positions[receipt.asset.id]=[60,80+(next.assets.length-1)*180];
      if(audio)this.withAudioClip(next,receipt.asset.id,placement);
      // Replacing a voice or fitting audio can remove/modify existing content.
      // Only a pure append may be rebased after another writer wins the CAS.
      const appendOnly=!audio||!placement.replaceVoice&&JSON.stringify(next.shots)===JSON.stringify(current.shots)&&JSON.stringify(next.target)===JSON.stringify(current.target);
      if(attempts++>0&&!appendOnly)throw nonAppendConflict();
      next.extensions.importApplications={...(next.extensions.importApplications as object??{}),[key]:{digest,assetId:receipt.asset.id}};
      try{await this.persist(next,{},audio?'导入本地音频':'导入素材');}
      catch(error){const failure=error as {code?:string;localWriteNotStarted?:boolean};if(!appendOnly&&failure?.code==='REVISION_CONFLICT'&&failure.localWriteNotStarted===true){this.project=await this.store.open(root);throw nonAppendConflict();}throw error;}
    },async()=>{this.project=await this.store.open(root);});
    }finally{if(video)await rm(temporary,{force:true});}
  }
  private async checkLocalQuality(project:VideoProject,signal?:AbortSignal):Promise<LocalQualityReport>{
    const {root}=this.required(),sources:Record<string,SceneSource>={},missing:string[]=[];
    for(const shot of project.shots.filter(usesCodeVisual))try{sources[shot.id]=await this.store.readSource(root,shot,project.revision);}catch{missing.push('镜头源码不可读：'+shot.id);}
    for(const asset of project.assets)if(asset.path)try{const handle=await open(await projectPath(root,asset.path),'r');try{if(!(await handle.stat()).isFile())throw new Error('不是文件');}finally{await handle.close();}}catch{missing.push('媒体文件不可读：'+asset.id);}
    const samples:LocalQualityFrame[]=[];
    // The structure pass avoids launching Chromium for a known invalid composition.
    const structural=localExportQuality(project,sources,[]);
    if(!missing.length&&structural.decision!=='fail')for(const frame of localQualityFrames(project)){
      signal?.throwIfAborted();try{const captured=await this.renderer.captureCandidate(root,project,sources,this.settings,frame.frame,signal);samples.push({...frame,bytes:captured.bytes});}
      catch(error){signal?.throwIfAborted();samples.push({...frame,error:taskFailure(error,'render_frame').category});}
    }
    const audio=!missing.length&&structural.decision!=='fail'?await this.renderer.analyzeAudio(root,project,this.settings,signal):undefined;
    const report=localExportQuality(project,sources,samples,{audio});
    for(const [i,message]of missing.entries())report.checks.push({id:'file:'+i,category:'structure',severity:'hard',status:'fail',message,evidence:[{kind:'structural'}]});
    if(missing.length)report.decision='fail';
    if(report.candidateHash!==localQualityHash(project,sources))throw new Error('质检内容身份不一致');
    await writeDurableFile(await projectPath(root,'.studio/quality/last.json'),JSON.stringify(report,null,2)+'\n');return report;
  }
  private assertRevision(data:any,required=false):void {
    const current=this.required().project;
    if(data.expectedRevision===undefined){
      if(required)throw Object.assign(new Error('修改需要 expectedRevision，请先读取最新工程'),{code:'REVISION_REQUIRED'});
      return;
    }
    if(!Number.isSafeInteger(data.expectedRevision)||data.expectedRevision!==current.revision)
      throw Object.assign(new Error(`工程版本冲突：期望 v${data.expectedRevision}，当前 v${current.revision}；请读取最新工程后合并修改`),{code:'REVISION_CONFLICT'});
  }
  /** Every externally requested mutation and background commit shares one project queue. */
  private enqueue<T>(work:()=>Promise<T>):Promise<T>{
    const result=this.commands.then(work);this.commands=result.then(()=>undefined,()=>undefined);return result;
  }
  private credentials(){return this.ctx.get?.('credentials') as {set(ref:string,value:string):Promise<void>;unset?(ref:string):Promise<void>;resolve(ref:string):Promise<{value:string}|undefined>}|undefined;}
  private get speechSettingsFile(){return join(this.baseDirectory,'tts.json');}
  private async readSpeechSettings():Promise<void>{
    try{this.tts={...this.tts,...JSON.parse(await readFile(this.speechSettingsFile,'utf8'))};delete this.tts.apiKey;}
    catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  }
  private queueSpeechSettings<T>(work:()=>Promise<T>):Promise<T>{
    const queues=StudioService.speechSettingsQueues;
    const result=(queues.get(this.speechSettingsFile)??Promise.resolve()).then(work);
    const settled=result.then(()=>undefined,()=>undefined);
    queues.set(this.speechSettingsFile,settled);
    void settled.then(()=>{if(queues.get(this.speechSettingsFile)===settled)queues.delete(this.speechSettingsFile);});
    return result;
  }
  private speechSettings():Promise<TtsSettings>{
    return this.queueSpeechSettings(async()=>{
      await this.readSpeechSettings();
      const key=this.tts.endpoint==='local:say'?undefined:await this.credentials()?.resolve(legacySpeechKey);
      return {...this.tts,apiKey:key?.value};
    });
  }
  private saveSpeechSettings(data:Partial<TtsSettings>):Promise<void>{
    return this.queueSpeechSettings(async()=>{
      await this.readSpeechSettings();
      const options:Partial<TtsSettings>={};
      if(data.endpoint!==undefined)options.endpoint=data.endpoint;
      if(data.model!==undefined)options.model=data.model;
      if(data.voice!==undefined)options.voice=data.voice;
      if(data.speed!==undefined)options.speed=data.speed;
      if(data.enabled!==undefined)options.enabled=data.enabled;
      const next={...this.tts,...options};
      const onlyClearingKey=data.apiKey===''&&!Object.keys(options).length;
      if(!onlyClearingKey)validateTtsSettings(next,detectEnvironment(this.settings));
      const credentials=this.credentials();
      const nextOrigin=speechOrigin(next.endpoint);
      if(data.apiKey===undefined){
        if(nextOrigin&&nextOrigin!==speechOrigin(this.tts.endpoint)&&await credentials?.resolve(legacySpeechKey))throw new Error('更换语音接口域名时，请输入新接口的 API Key，或先清除原语音密钥');
        await writeDurableFile(this.speechSettingsFile,JSON.stringify(next,null,2)+'\n');
      }else{
        if(data.apiKey&&!credentials)throw new Error('宿主凭据服务不可用，请使用本地配音或无密钥端点');
        if(!data.apiKey&&!credentials?.unset)throw new Error('宿主凭据服务无法清除密钥，请在 DSH 凭据设置中清除');
        const previousKey=(await credentials!.resolve(legacySpeechKey))?.value;
        if(data.apiKey)await credentials!.set(legacySpeechKey,String(data.apiKey));
        else await credentials!.unset!(legacySpeechKey);
        try{await writeDurableFile(this.speechSettingsFile,JSON.stringify(next,null,2)+'\n');}
        catch(error){
          if(previousKey)await credentials!.set(legacySpeechKey,previousKey);
          else if(credentials!.unset)await credentials!.unset(legacySpeechKey);
          throw error;
        }
      }
      this.tts=next;
    });
  }
  private async redact(text:string):Promise<string>{
    const key=(await this.credentials()?.resolve('DSH_VIDEO_STUDIO_TTS_API_KEY'))?.value;if(key)text=text.split(key).join('[redacted]');
    return text.replace(/Bearer\s+[^\s"',;]+/gi,'Bearer [redacted]').replace(/\bsk-[a-zA-Z0-9_-]{8,}/g,'[redacted]');
  }
  private async writeTaskJournal(root:string,task:RecordedTask):Promise<void>{
    const folder=await projectPath(root,'.studio/tasks');await mkdir(folder,{recursive:true});
    const file=await projectPath(root,`.studio/tasks/${task.id}.json`),temporary=file+'.tmp-'+randomUUID();
    task.failure=sanitizeTaskFailure(task.failure);task.logPath=file;task.message=await this.redact(task.message);if(task.error)task.error=await this.redact(task.error);
    if(task.request){task.request=this.recordedRequest(task.request.endpoint,task.request.payload);if(task.request)for(const key of Object.keys(task.request.payload))task.request.payload[key]=await this.redact(task.request.payload[key]!);}
    try{
      const handle=await open(temporary,'w');try{await handle.writeFile(JSON.stringify(task,null,2)+'\n');await handle.sync();}finally{await handle.close();}
      await rename(temporary,file);const directory=await open(folder,'r');try{await directory.sync();}catch(error){if(!['EINVAL','ENOTSUP','EISDIR','EPERM'].includes((error as NodeJS.ErrnoException).code??''))throw error;}finally{await directory.close();}
    }finally{await rm(temporary,{force:true});}
  }
  private recordedRequest(endpoint:string,data:any):TaskRequest|undefined{
    if(!data||typeof data!=='object'||Array.isArray(data))return;
    if(!['preview','export','generate','timeline.exchange'].includes(endpoint))return;
    const payload:Record<string,string>={};
    if(endpoint==='generate'){
      if(!['storyboard','scenes','modify'].includes(data.kind)||typeof data.provider!=='string'||typeof data.model!=='string')return;
      for(const key of ['kind','provider','model','shotId','instruction'])if(typeof data[key]==='string')payload[key]=data[key].slice(0,key==='instruction'?100000:200);
    }
    return {endpoint:endpoint as TaskRequest['endpoint'],payload};
  }
  private async taskRecords():Promise<RecordedTask[]>{
    const {root}=this.required();let names:string[];
    try{names=await readdir(await projectPath(root,'.studio/tasks'));}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error;}
    const tasks:RecordedTask[]=[];
    for(const name of names.filter(name=>/^[a-zA-Z0-9_-]+\.json$/.test(name))){
      try{const value=JSON.parse(await readFile(await projectPath(root,'.studio/tasks/'+name),'utf8')) as RecordedTask;
        if(!value||typeof value!=='object'||value.id+'.json'!==name||typeof value.startedAt!=='string'||!['storyboard','scenes','modify','preview','export','audio','timeline'].includes(value.kind)||!['running','complete','failed','cancelled','interrupted'].includes(value.status))continue;
        const task:RecordedTask={id:value.id,kind:value.kind,status:value.status,startedAt:value.startedAt,progress:Number.isFinite(value.progress)?value.progress:0,message:await this.redact(String(value.message??'')),logPath:await projectPath(root,'.studio/tasks/'+name),finishedAt:typeof value.finishedAt==='string'?value.finishedAt:undefined,error:typeof value.error==='string'?await this.redact(value.error):undefined,shotId:typeof value.shotId==='string'?value.shotId:undefined,recordVersion:value.recordVersion===1?1:undefined,revision:Number.isSafeInteger(value.revision)?value.revision:undefined,failure:sanitizeTaskFailure(value.failure),retryOf:typeof value.retryOf==='string'?value.retryOf:undefined};
        if(task.status==='failed')task.failedShotIds=failedShotIds(value.failedShotIds);
        if(task.kind==='timeline'&&task.status==='complete')task.timelineExchange=timelineExchangeRecord(value.timelineExchange,task.revision);
        const request=value.recordVersion===1&&value.request?this.recordedRequest(value.request.endpoint,value.request.payload):undefined;
        const kind=request?.endpoint==='generate'?request.payload.kind:request?.endpoint==='timeline.exchange'?'timeline':request?.endpoint;
        if(request&&kind===value.kind){
          for(const key of Object.keys(request.payload))request.payload[key]=await this.redact(request.payload[key]!);task.request=request;
        }
        if(this.task?.id===task.id&&this.task.status==='running'){task.progress=this.task.progress;task.message=await this.redact(this.task.message);}
        tasks.push(task);
      }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}
    }
    return tasks.sort((a,b)=>b.startedAt.localeCompare(a.startedAt)||b.id.localeCompare(a.id));
  }
  private async recoverTask():Promise<void>{
    if(!this.root)return;const records=await this.taskRecords();
    for(const task of records)if(task.status==='running'){
      const timeline=await this.recoverTimelineExchange(task);
      if(timeline){
        task.status='complete';task.progress=1;task.message='已完成';task.timelineExchange=timeline;delete task.error;
      }else{
        task.status='interrupted';task.message='上次任务已中断 · 请读取当前工程后明确重试';task.error='TASK_INTERRUPTED: 插件退出前任务未完成；配音任务请明确重新生成';
      }
      task.finishedAt=new Date().toISOString();await this.writeTaskJournal(this.root,task);
    }
    this.task=records[0]??null;
  }
  private async recoverTimelineExchange(task:RecordedTask):Promise<TimelineExchangeRecord|undefined>{
    if(task.kind!=='timeline'||task.revision===undefined||!/^[a-f0-9-]{36}$/.test(task.id))return;
    const {root,project}=this.required(),folder=`exports/timeline-${task.revision}-${task.id}`;
    try{
      const manifest=JSON.parse(await readFile(await projectPath(root,`${folder}/manifest.json`),'utf8'));
      if(manifest?.format!=='yingliu-timeline-exchange'||manifest.version!==1||manifest.projectId!==project.id||manifest.revision!==task.revision)return;
      return timelineExchangeRecord({folder,formats:manifest.formats,notes:manifest.notes},task.revision);
    }catch(error){
      if((error as NodeJS.ErrnoException).code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;
    }
  }
  private async start(kind:TaskState['kind'],work:(signal:AbortSignal,task:RecordedTask)=>Promise<void>,shotId?:string,request?:TaskRequest,retryOf?:string):Promise<void>{
    this.assertIdle();const root=this.required().root;
    const task:RecordedTask={id:randomUUID(),kind,status:'running',progress:0,message:'准备中',startedAt:new Date().toISOString(),shotId,recordVersion:1,revision:this.required().project.revision,request,retryOf};
    const controller=new AbortController();this.controller=controller;this.task=task;
    try{await this.writeTaskJournal(root,task);}catch(error){task.status='failed';task.failure=taskFailure(error,'task_journal_start');task.error='任务记录保存失败：'+String(error);task.message=task.error;throw error;}
    this.job=(async()=>{
      let status:TaskState['status']='complete',error:string|undefined;
      try{await work(controller.signal,task);if(!task.timelineExchange)controller.signal.throwIfAborted();}
      catch(failure){
        task.failure=taskFailure(failure,'task_work');status=controller.signal.aborted?'cancelled':'failed';error=failure instanceof Error?failure.message:String(failure);
        if(status==='failed'&&failure instanceof Error&&'failedShotIds' in failure)task.failedShotIds=failedShotIds(failure.failedShotIds);
      }
      finally{
        const finished:RecordedTask={...task,status,error:error?await this.redact(error):undefined,progress:status==='complete'?1:task.progress,message:status==='complete'?'已完成':status==='cancelled'?'已取消':await this.redact(error??'任务失败'),finishedAt:new Date().toISOString()};
        // Readers observe terminal completion only after its durable journal is written.
        try{await this.writeTaskJournal(root,finished);Object.assign(task,finished);}catch(failure){task.status='failed';task.finishedAt=finished.finishedAt;task.failure=taskFailure(failure,'task_journal_finish');task.error='任务结束记录保存失败：'+String(failure);task.message=task.error;}
      }
    })();
  }
  private progress(progress:number,message:string){if(this.task?.status==='running'){this.task.progress=progress;this.task.message=message;}}
  private generator(root:string){return new DshSceneGenerator(this.ctx,()=>root,text=>{if(this.task?.status==='running')this.task.message=`正在生成 · 已收到 ${text.length.toLocaleString()} 字符`;});}
  private patched(project:VideoProject,shotId:string,patch:Partial<Shot>|undefined):VideoProject{
    if(!patch)return project;
    const current=project.shots.find(s=>s.id===shotId);if(!current)return project;
    const safe:Partial<Shot>={};
    for(const key of ['title','intent','composition','action','narration'] as const)if(typeof patch[key]==='string')safe[key]=patch[key];
    if(Number.isInteger(patch.durationFrames)&&patch.durationFrames!>0)safe.durationFrames=patch.durationFrames;
    if(patch.transition==='cut'||patch.transition==='fade')safe.transition=patch.transition;
    const ids=new Set(project.assets.map(a=>a.id));for(const key of ['assetIds','referenceIds'] as const)if(Array.isArray(patch[key]))safe[key]=patch[key]!.filter(id=>ids.has(id));
    if(patch.params&&typeof patch.params==='object')safe.params={...current.params,...patch.params};
    return updateShot(project,shotId,safe);
  }
  private async generateScene(root:string,shotId:string,route:ModelRoute,signal:AbortSignal,instruction?:string){
    const generator=this.generator(root),initial=structuredClone(this.required().project),shot=initial.shots.find(s=>s.id===shotId);if(!shot)throw new Error('镜头已不存在');
    assertProductionOperation(initial,'code',[shotId]);
    const old=await this.store.readSource(root,shot);const source=await generator.scene(initial,shot,route,signal,instruction?old:undefined,instruction);
    signal.throwIfAborted();await this.enqueue(async()=>{signal.throwIfAborted();this.assertRevision({expectedRevision:initial.revision});const next=this.patched(structuredClone(this.required().project),shotId,source.shotPatch);await this.persist(next,{[shotId]:{html:source.html,css:source.css,js:source.js}},'模型生成镜头',this.task?.id);});
    let checkedProject=this.required().project;
    let checked=await this.renderer.check(root,checkedProject,this.settings,signal);
    signal.throwIfAborted();
    if(!checked.ok){
      const errors=checked.errors.filter(issue=>issue.shotId===shotId);
      if(!errors.length)throw renderCheckError(checked);
      this.progress(this.task?.progress??0,'发现代码错误，正在修复');
      const repaired=await generator.scene(checkedProject,checkedProject.shots.find(s=>s.id===shotId)!,route,signal,source,`修复运行错误，保留当前设计和可编辑参数：${JSON.stringify(errors)}`);
      signal.throwIfAborted();
      await this.enqueue(async()=>{signal.throwIfAborted();this.assertRevision({expectedRevision:checkedProject.revision});await this.persist(checkedProject,{[shotId]:{html:repaired.html,css:repaired.css,js:repaired.js}},'模型修复镜头',this.task?.id);});
      checkedProject=this.required().project;
      checked=await this.renderer.check(root,checkedProject,this.settings,signal);
      signal.throwIfAborted();
    }
    if(!checked.ok)throw renderCheckError(checked,checked.errors.map(e=>e.shotId?`镜头 ${e.shotId} 帧 ${e.frame??'?'}：${e.message}`:e.message).join('\n'));
    await this.enqueue(()=>{signal.throwIfAborted();this.assertRevision({expectedRevision:checkedProject.revision});return this.store.markSourceGood(root,shot);});
  }
  private async previzHashes(root:string,assets:VideoProject['assets'],signal?:AbortSignal):Promise<PrevizRecord['mediaHashes']>{
    return Promise.all(assets.map(async asset=>{
      const main=await hashMediaFile(await projectPath(root,asset.path!),signal);
      const original=asset.originalPath?await hashMediaFile(await projectPath(root,asset.originalPath),signal):undefined;
      return {main,...(original?{original}:{})};
    }));
  }
  private async getPrevizStatus(shotId:string):Promise<PrevizStatus>{
    const {root,project}=this.required(),scope=approvedPrevizScope(project,shotId);
    const record=scope&&matchingPrevizRecord(project,scope);
    const rendering=this.previzRun?.projectId===project.id&&this.previzRun.shotId===shotId;
    if(!record)return {scope,record:null,rendering};
    const hashes=await this.previzHashes(root,previewAssets(project,record)!).catch(()=>null);
    return {scope,record:hashes&&JSON.stringify(hashes)===JSON.stringify(record.mediaHashes)?record:null,rendering};
  }
  private assertPrevizScope(scope:PrevizScope|null,data:Partial<PrevizScope>):asserts scope is PrevizScope{
    if(!scope)throw new Error('请先批准包含该镜头的导演计划');
    if(scope.documentHash!==data.documentHash||scope.documentVersion!==data.documentVersion)throw Object.assign(new Error('导演计划已变化，请重新选择镜头'),{code:'REVISION_CONFLICT'});
  }
  private async runPreviz(data:Partial<PrevizScope>&{projectId?:string;expectedRevision?:number;spec?:unknown;signal?:AbortSignal}):Promise<PrevizRecord>{
    const job=await this.enqueue(async()=>{
      if(this.disposed)throw new Error('插件服务已停止');
      if(this.previzRun)throw new Error('本工程已有白模预演正在渲染');
      this.assertIdle();this.assertRevision(data,true);
      const {root,project}=this.required();
      if(data.projectId!==project.id)throw new Error('预演工程不匹配');
      const scope=approvedPrevizScope(project,data.shotId??'');
      this.assertPrevizScope(scope,data);
      const controller=new AbortController();
      const signal=data.signal instanceof AbortSignal?AbortSignal.any([data.signal,controller.signal]):controller.signal;
      const settings={...this.settings};
      const result=renderBlenderPreviz(data.spec,settings,signal).then(rendered=>this.enqueue(async()=>{
        signal.throwIfAborted();
        this.assertIdle();this.assertRevision(data,true);
        const current=this.required();
        if(current.root!==root||current.project.id!==project.id)throw new Error('预演工程不匹配');
        this.assertPrevizScope(approvedPrevizScope(current.project,scope.shotId),scope);
        const next=structuredClone(current.project),imported:VideoProject['assets']=[];
        const label=next.shots.find(shot=>shot.id===scope.shotId)!.title.slice(0,100);
        const add=async(bytes:Uint8Array,mime:string,name:string)=>{
          signal.throwIfAborted();
          const asset=await this.store.importAsset(root,{mime,name:label+' · '+name,dataBase64:Buffer.from(bytes).toString('base64')},settings,signal);
          imported.push(asset);
          asset.provenance={origin:'code_render',usage:'reference_only'};
          next.assets.push(asset);
          next.graph.positions[asset.id]=[60,80+(next.assets.length-1)*180];
          return asset.id;
        };
        try{
          const imageAssetId=await add(rendered.keyframePng,'image/png','白模关键帧.png');
          const depthAssetId=rendered.depthPng?await add(rendered.depthPng,'image/png','深度参考.png'):undefined;
          const videoAssetId=rendered.videoMp4?await add(rendered.videoMp4,'video/mp4','白模预演.mp4'):undefined;
          const mediaHashes=await this.previzHashes(root,imported,signal);
          const record:PrevizRecord={...scope,id:randomUUID(),projectId:project.id,imageAssetId,depthAssetId,videoAssetId,mediaHashes,
            width:rendered.width,height:rendered.height,fps:rendered.fps,frameCount:rendered.frameCount,renderedAt:new Date().toISOString()};
          next.extensions[PREVIZ_EXTENSION]=[...projectPrevizRecords(next).filter(item=>item.shotId!==scope.shotId),record];
          signal.throwIfAborted();
          await this.persist(next,{},'Blender 白模预演');
          return record;
        }catch(error){
          const paths=imported.flatMap(asset=>[asset.path,asset.originalPath]).filter((path):path is string=>!!path);
          await Promise.allSettled(paths.map(async path=>rm(await projectPath(root,path),{force:true})));
          throw error;
        }
      }));
      this.previzRun={projectId:project.id,shotId:scope.shotId,controller,result};
      return this.previzRun;
    });
    try{return await job.result;}finally{if(this.previzRun===job)this.previzRun=undefined;}
  }
  async rpc(endpoint:string,payload:unknown,callerSessionId?:string):Promise<RpcResult>{
    await this.initialized;
    if(endpoint==='cancel'){
      const requested=(payload as {taskId?:unknown}|null)?.taskId;
      if(requested===undefined||requested===this.task?.id)this.controller?.abort(new Error('用户已取消'));
      return {ok:true,value:await this.snapshot()};
    }
    if(endpoint==='previz.cancel'){
      const {projectId,shotId}=(payload??{}) as {projectId?:string;shotId?:string};
      const run=this.previzRun;
      if(run&&run.projectId===projectId&&run.shotId===shotId)run.controller.abort(new Error('Blender 预演已取消'));
      return {ok:true,value:null};
    }
    if(endpoint==='previz.render'){
      try{return {ok:true,value:await this.runPreviz((payload??{}) as Parameters<StudioService['runPreviz']>[0])};}
      catch(error){return {ok:false,error:{code:error instanceof Error&&'code' in error?String(error.code):'PREVIZ_FAILED',message:error instanceof Error?error.message:String(error)}};}
    }
    return this.enqueue(()=>this.performRpc(endpoint,payload,callerSessionId));
  }
  private async performRpc(endpoint:string,payload:unknown,callerSessionId?:string):Promise<RpcResult>{
    try{
      await this.initialized;if(this.disposed)throw new Error('插件服务已停止');const data=(payload??{}) as any;
      if(endpoint==='timeline.exchange')assertTimelineWorkbench(callerSessionId);
      if(['save','apply','saveSource','restoreSource','undo','redo','rename','retry','job.retry','import','audio','audio.sfx','generate','duplicate','director.document.save','director.document.approve','timeline.exchange'].includes(endpoint))this.assertRevision(data,true);
      else if(['export','preview','quality.check'].includes(endpoint)&&data.expectedRevision!==undefined)this.assertRevision(data);
      if(endpoint.startsWith('video.clip.'))this.assertRevision(data,true);
      switch(endpoint){
        case 'catalog':this.providers=await Promise.all(this.ctx.llm.listProviders().map(async p=>{try{return {...p,models:await this.ctx.llm.listModels(p.id)};}catch(error){return {...p,models:[],error:error instanceof Error?error.message:'模型目录读取失败'};}}));break;
        case 'current':break;
        case 'create':{
          this.assertIdle();let project:VideoProject;
          if(data.project){project=structuredClone(data.project);validateStoredProject(project);validateSources(project,data.sources??[]);for(const item of data.sources??[])parseSceneSource(JSON.stringify(item.source));project=applyProductionPolicy(project,defaultProductionPolicy());for(const asset of project.assets){delete asset.generation;asset.provenance={origin:'unknown',usage:asset.provenance?.usage==='reference_only'?'reference_only':'production'};}project.outputs=[];for(const key of ['mediaApplications','workflowApplications','workflowInitializations','importApplications','directorDocument','directorApprovedDocument','previzApprovals'])delete project.extensions[key];}
          else{
            project=createProject(String(data.title||''),String(data.topic||''),data.productionMode==='code_animation'||data.productionMode==='model_video'?data.productionMode:'unresolved',data.uiLocale==='en'?'en':'zh');if(data.target)project=updateTarget(project,data.target);if(data.targetDuration!==undefined)project.targetDuration=Number(data.targetDuration);
            if(data.videoStyle&&typeof data.videoStyle==='object'&&typeof data.videoStyle.name==='string'&&typeof data.videoStyle.prompt==='string')project.videoStyle=structuredClone(data.videoStyle);
            if(data.blank===true){project.shots=[];project.shotOrder=[];project.graph={positions:{'film-output':[375,140]},groups:[]};project.extensions.graphEdges=[];}
            project.extensions.brief={profile:String(data.profile??''),preset:String(data.preset??'')};
          }
          this.fitAudio(project);const created=await this.store.create({project,sources:data.sources??[],assetFiles:data.assetFiles??[]});this.root=created.root;this.project=created.project;this.task=null;
          if(!data.project)for(const shot of this.project.shots)await this.store.markSourceGood(this.root,shot).catch(()=>{});await this.refreshAfterCommit();break;
        }
        case 'open':{this.assertIdle();const root=resolve(String(data.path)),project=await this.store.open(root);this.root=root;this.project=project;this.task=null;await this.recoverTask();await this.refreshAfterCommit();break;}
        case 'project.unpack':{
          this.assertIdle();
          const created=await importProjectArchive(this.store,String(data.path??''),data.signal);
          this.root=created.root;this.project=created.project;this.task=null;await this.refreshAfterCommit();break;
        }
        case 'project.pack':{
          this.assertRevision(data,true);
          const {root,project}=this.required();
          return {ok:true,value:await exportProjectArchive(this.store,root,project,data.signal)};
        }
        case 'save':{
          if(this.task?.status==='running'&&this.task.kind!=='export')this.assertIdle();
          const {project}=this.required();
          if(!data.project||data.project.id!==project.id)throw new Error('项目已切换，请刷新后重试');
          const next=structuredClone(data.project) as VideoProject;
          this.assertPublicProjectUpdate(project,next);
          this.fitAudio(next);
          const layoutOnly=isLayoutOnlyProjectDiff(project,next);
          await this.persist({...next,outputs:project.outputs},{},layoutOnly?'调整画布布局':'保存工程',layoutOnly?'canvas-layout':undefined,{skipPreviewRefresh:layoutOnly});
          break;
        }
        case 'apply':await this.apply(data);break;
        case 'import':{this.assertIdle();await this.importLocal(data,false);break;}
        case 'tts':this.assertIdle();await this.saveSpeechSettings(data);break;
        case 'audio':{
          this.assertIdle();const {root,project}=this.required(),operation=data.operation??data.action;
          if(operation==='synthesize'||operation==='tts'){
            const shot=project.shots.find(s=>s.id===data.shotId);const text=String(data.text??shot?.narration??'').trim();if(!text)throw new Error('请先填写旁白');
            await this.start('audio',async signal=>{
              this.progress(.1,'生成配音');
              const bound=await this.resolveSpeechModel?.();
              try{
                const speechSettings=bound?.settings??await this.speechSettings();
                const asset=await this.speech.synthesize(root,{text,name:shot?shot.title+' · 配音':'配音'},speechSettings,this.settings,signal);
                signal.throwIfAborted();
                await this.enqueue(async()=>{signal.throwIfAborted();const next=structuredClone(this.required().project);next.assets.push(asset);const currentShot=next.shots.find(s=>s.id===data.shotId);if(currentShot)currentShot.narration=text;await this.persist(this.withAudioClip(next,asset.id,{...data,role:'voice',replaceVoice:true}),{},'生成配音');});
              }finally{bound?.release?.();}
            },data.shotId);
          }else if(operation==='add'||operation==='bind'){await this.persist(this.withAudioClip(structuredClone(project),data.assetId??data.clip?.assetId,{...data,...data.clip}),{},'添加音轨');}
          else if(operation==='update'){const next=structuredClone(project),clip=next.audioClips?.find(c=>c.id===data.clipId);if(!clip)throw new Error('音频片段不存在');Object.assign(clip,data.patch);this.fitAudio(next,data.fitDuration!==false);await this.persist(next,{},operation==='update'?'修改音轨':'删除音轨');}
          else if(operation==='remove'){const next=structuredClone(project);next.audioClips=next.audioClips?.filter(c=>c.id!==data.clipId);await this.persist(next,{},operation==='update'?'修改音轨':'删除音轨');}
          else if(operation==='import'){await this.importLocal(data,true);}
          else throw new Error('音频操作无效');break;
        }
        case 'audio.sfx':{
          this.assertIdle();const bytes=synthesizeLocalSfx(data.spec);
          await this.importLocal({...data,mime:'audio/wav',name:String(data.name||'本地音效')+'.wav',dataBase64:Buffer.from(bytes).toString('base64'),role:'sfx'},data.assetOnly!==true);
          break;
        }
        case 'director.document.get':{
          const {project}=this.required();
          return {ok:true,value:{document:readDirectorDocument(project),previousApprovedDocument:readPreviousDirectorApproval(project)}};
        }
        case 'director.document.save':case 'director.document.approve':{
          this.assertIdle();
          const {project}=this.required(),next=structuredClone(project),saving=endpoint.endsWith('.save');
          const document=saving?saveDirectorDocument(project,data.plan,{expectedVersion:data.expectedVersion}):approveDirectorDocument(project,{expectedVersion:data.expectedVersion,expectedHash:data.expectedHash});
          if(saving){
            const prior=readDirectorDocument(project);
            if(prior?.status==='approved')next.extensions.directorApprovedDocument=prior;
            delete next.extensions.previzApprovals;
          }
          next.extensions.directorDocument=document;
          const previousApprovedDocument=readPreviousDirectorApproval(next);
          await this.persist(next,{},saving?'保存工程导演计划':'批准工程导演计划');
          return {ok:true,value:{document,previousApprovedDocument}};
        }
        case 'previz.get':return {ok:true,value:await this.getPrevizStatus(String(data.shotId??''))};
        case 'previz.approve':{
          this.assertIdle();this.assertRevision(data,true);
          const {project}=this.required();
          if(data.projectId!==project.id)throw new Error('预演工程不匹配');
          const {scope,record}=await this.getPrevizStatus(String(data.shotId??''));
          this.assertPrevizScope(scope,data);
          if(!record||record.id!==data.renderId||JSON.stringify(previzAssetIds(record))!==JSON.stringify(data.assetIds))throw Object.assign(new Error('预演产物已变化，请重新审阅'),{code:'REVISION_CONFLICT'});
          if(record.approvedAt)return {ok:true,value:record};
          const next=structuredClone(project),approved={...record,approvedAt:new Date().toISOString()};
          next.extensions[PREVIZ_EXTENSION]=projectPrevizRecords(next).map(item=>item.id===record.id?approved:item);
          await this.persist(next,{},'确认镜头预演');
          return {ok:true,value:approved};
        }
        case 'quality.check':{this.assertIdle();return {ok:true,value:await this.checkLocalQuality(structuredClone(this.required().project))};}
        case 'quality.last':{
          const {root,project}=this.required();try{const report=JSON.parse(await readFile(await projectPath(root,'.studio/quality/last.json'),'utf8')) as LocalQualityReport;
            if(report.projectId!==project.id||report.revision!==project.revision)return {ok:true,value:null};return {ok:true,value:report};
          }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return {ok:true,value:null};throw error;}
        }
        case 'video.clip.save':{
          this.assertIdle();const next=structuredClone(this.required().project),value=data.clip;
          if(!value||typeof value!=='object'||!['mute','keep'].includes(value.audio))throw new Error('请提供有效视频片段，原声模式须为静音或保留');
          const previous=(next.videoClips??[]).find(clip=>clip.id===value.id);
          if(value.id&&!previous)throw new Error('视频片段不存在，请刷新工程');
          const clip:VideoClip={id:previous?.id??randomUUID(),shotId:value.shotId,assetId:value.assetId,trimStart:value.trimStart,speed:value.speed,fit:value.fit,audio:value.audio,...(value.trimEnd!==undefined?{trimEnd:value.trimEnd}:{})};
          assertProductionOperation(next,'video',[clip.shotId]);const shot=next.shots.find(item=>item.id===clip.shotId),asset=next.assets.find(item=>item.id===clip.assetId);if(!shot||!asset)throw new Error('视频镜头或资产不存在');
          shot.visual={kind:data.overlayCode===true?'hybrid':assetOrigin(asset)==='model_generation'?'model_video':'imported_video'};
          next.schemaVersion=3;next.videoClips=[...(next.videoClips??[]).filter(item=>item.id!==clip.id&&item.shotId!==clip.shotId),clip];this.assertActiveVisuals(next);
          if(clip.audio==='keep')next.target.audioMode='mixed';await this.persist(next,{},'设置视频片段');break;
        }
        case 'video.clip.remove':{
          this.assertIdle();const next=structuredClone(this.required().project);if(!(next.videoClips??[]).some(clip=>clip.id===data.clipId))throw new Error('视频片段不存在');
          next.videoClips=next.videoClips!.filter(clip=>clip.id!==data.clipId);await this.persist(next,{},'移除视频片段');break;
        }
        case 'video.clip.extract':{
          this.assertIdle();const {root,project}=this.required(),next=structuredClone(project),clip=next.videoClips?.find(item=>item.id===data.clipId);
          if(!clip)throw new Error('视频片段不存在');const source=next.assets.find(asset=>asset.id===clip.assetId);if(!source)throw new Error('视频素材不存在');
          const asset=await extractVideoAudio(root,source,clip,this.settings);next.assets.push(asset);clip.audio='mute';
          const shot=next.shots.find(item=>item.id===clip.shotId);if(!shot)throw new Error('视频片段镜头不存在');
          next.audioClips=[...(next.audioClips??[]),{id:randomUUID(),assetId:asset.id,shotId:clip.shotId,role:'sfx',startSeconds:0,trimStart:0,trimEnd:Math.min(asset.duration!,shot.durationFrames*next.target.fps.den/next.target.fps.num),volume:1,fadeIn:0,fadeOut:0}];next.target.audioMode='mixed';
          await this.persist(next,{},'提取视频原声');break;
        }
        case 'inspect':{const {root,project}=this.required();const spec=compileSpec(project);const shot=project.shots.find(s=>s.id===data.shotId);const source=shot&&data.includeSource?await this.store.readSource(root,shot):undefined;let frame;
          if(data.frame!==undefined)frame=await this.renderer.capture(root,project,this.settings,Number(data.frame),data.signal instanceof AbortSignal?data.signal:undefined);
          return {ok:true,value:{projectId:project.id,revision:project.revision,spec,source,frame}};
        }
        case 'review.frames':{
          this.assertRevision(data,true);
          const {root,project}=this.required();
          const frames=await this.renderer.reviewFrames(root,project,this.settings,String(data.shotId??''),data.signal);
          return {ok:true,value:{projectId:project.id,revision:project.revision,frames:frames.map(({frame,shotId,url})=>({frame,shotId,url}))}};
        }
        case 'review.cuts':{
          this.assertRevision(data,true);
          const {root,project}=this.required(),asset=project.assets.find(item=>item.id===data.assetId&&item.kind==='video');
          if(!asset?.path)throw new Error('请选择工程中的参考视频');
          const analysis=await deconstructReferenceVideo(await projectPath(root,asset.originalPath??asset.path),this.settings,{signal:data.signal});
          const cuts=analysis.shots.filter(shot=>shot.cutScore!==undefined).map(shot=>({seconds:shot.endSeconds,score:shot.cutScore}));
          return {ok:true,value:{projectId:project.id,revision:project.revision,shotCount:analysis.shotCount,cuts}};
        }
        case 'subtitles.export':{
          this.assertRevision(data,true);
          const {root,project}=this.required(),format=data.format;
          if(format!=='srt'&&format!=='ass')throw new Error('请选择 SRT 或 ASS 字幕格式');
          compileSpec(project);
          const cues=projectSubtitles(project);
          if(!cues.length)throw new Error('工程没有可导出的字幕');
          const folder=await projectPath(root,'exports/subtitles-'+project.revision+'-'+randomUUID());
          const file=join(folder,'subtitles.'+format);
          await writeDurableFile(file,format==='srt'?formatSrt(cues):formatAss(cues,project.target));
          return {ok:true,value:{revision:project.revision,path:file}};
        }
        case 'thumbnails':{this.assertRevision(data,true);const {root,project}=this.required();const frames=await this.renderer.thumbnails(root,project,this.settings,data.frames);return {ok:true,value:{projectId:project.id,revision:project.revision,frames}};}
        case 'canvas.inspect':{
          this.assertRevision(data);
          const {project}=this.required();
          const canvas=reconcileCanvasWithProject(project);
          const offset=typeof data.offset==='number'&&Number.isFinite(data.offset)?Math.max(0,Math.floor(data.offset)):0;
          const limit=typeof data.limit==='number'&&Number.isFinite(data.limit)?Math.min(60,Math.max(1,Math.floor(data.limit))):30;
          const nodes=canvas.nodes.slice(offset,offset+limit);
          const nextOffset=offset+nodes.length<canvas.nodes.length?offset+nodes.length:null;
          return {ok:true,value:{projectId:project.id,revision:project.revision,offset,limit,totalNodes:canvas.nodes.length,nextOffset,nodes,edges:canvas.edges,frames:canvas.frames,sequenceNodeId:canvas.sequenceNodeId,viewport:canvas.viewport}};
        }
        case 'canvas.discard-media-request':{
          if(callerSessionId)throw new Error('请在工作台放弃未受理的画布生成请求');
          this.assertIdle();this.assertRevision(data,true);
          const {project}=this.required(),canvas=reconcileCanvasWithProject(project);
          const node=canvas.nodes.find(node=>node.id===data.nodeId);
          if(!node||node.locked||typeof data.clientRequestId!=='string')throw new Error('节点生成请求已变化，请刷新后继续');
          node.data.mediaRequest=null;
          const next=applyCanvasToProject(project,canvas,{syncSequence:false,syncBindings:false});
          await this.persist(next,{},'放弃未受理的画布生成请求','canvas-layout',{skipPreviewRefresh:true,releaseCanvasMediaRequest:{nodeId:node.id,requestId:data.clientRequestId}});
          return {ok:true,value:{discarded:true}};
        }
        case 'canvas.mutate':{
          this.assertIdle();
          this.assertRevision(data,true);
          const {project}=this.required();
          let nextProject=structuredClone(project);
          let focusNodeId:string|undefined;
          if(data.promoteDraftNodeId!==undefined&&data.demoteShotId!==undefined)throw new Error('一次只能提升或移出一个镜头');
          if(typeof data.promoteDraftNodeId==='string'){
            nextProject=promoteDraftShotToSequence(nextProject,data.promoteDraftNodeId);
            focusNodeId=nextProject.shotOrder.at(-1);
          }
          if(typeof data.demoteShotId==='string'){
            const existingDraftIds=new Set(reconcileCanvasWithProject(nextProject).nodes.map(n=>n.id));
            nextProject=demoteShotToDraftNode(nextProject,data.demoteShotId);
            focusNodeId=reconcileCanvasWithProject(nextProject).nodes.find(n=>n.type==='storyboard/draft-shot'&&!existingDraftIds.has(n.id))?.id;
          }
          const canvas=reconcileCanvasWithProject(nextProject);
          if(Array.isArray(data.removeNodeIds)){
            const remove=new Set(data.removeNodeIds.filter((id:unknown):id is string=>typeof id==='string'));
            // Guard: only plugin/draft/note nodes can be removed directly via canvas.mutate.
            for(const id of remove){
              if(nextProject.shots.some(s=>s.id===id)||nextProject.assets.some(a=>a.id===id)||id===canvas.sequenceNodeId){
                throw new Error('镜头、资产与成片输出节点请使用专用命令删除或移至草稿区');
              }
            }
            canvas.nodes=canvas.nodes.filter(n=>!remove.has(n.id));
            canvas.edges=canvas.edges.filter(e=>!remove.has(e.fromNode)&&!remove.has(e.toNode));
          }
          if(Array.isArray(data.upsertNodes)){
            for(const raw of data.upsertNodes){
              if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('画布节点无效');
              const node=raw as Partial<CanvasNodeRecord>;
              if(typeof node.id!=='string'||!node.id.trim()||typeof node.type!=='string'||!node.type.trim())throw new Error('画布节点 ID 或类型无效');
              const existingIdx=canvas.nodes.findIndex(n=>n.id===node.id);
              const existing=existingIdx>=0?canvas.nodes[existingIdx]!:undefined;
              const isSystemBacked=!!existing&&(nextProject.shots.some(s=>s.id===existing.id)||nextProject.assets.some(a=>a.id===existing.id)||existing.id===canvas.sequenceNodeId);
              if(!isSystemBacked&&['storyboard/shot','storyboard/film-output','asset/image','asset/text','asset/audio','asset/video'].includes(node.type))throw new Error('不能创建伪造的镜头、资产或输出节点');
              for(const key of ['x','y','width','height'] as const)if(node[key]!==undefined&&(!Number.isFinite(node[key])||((key==='width'||key==='height')&&node[key]!<=0)))throw new Error('画布节点位置或尺寸无效');
              if(node.data!==undefined&&(!node.data||typeof node.data!=='object'||Array.isArray(node.data)))throw new Error('画布节点 data 必须为对象');
              if(callerSessionId&&node.data&&Object.hasOwn(node.data,'mediaRequest'))throw new Error('节点生成请求由工作台管理');
              if(node.data&&['sourceShotId','sourceShot','sourceClips','sourceScene'].some(key=>Object.hasOwn(node.data!,key)))throw new Error('备选镜头的原始内容须通过移至草稿命令保存');
              const merged:CanvasNodeRecord=existing?{
                ...existing,
                ...node,
                ...(isSystemBacked?{type:existing.type,refId:existing.refId}:{}),
                data:{...existing.data,...(node.data&&typeof node.data==='object'?node.data:{})},
              }:{
                id:node.id,
                type:node.type,
                x:typeof node.x==='number'&&Number.isFinite(node.x)?node.x:240,
                y:typeof node.y==='number'&&Number.isFinite(node.y)?node.y:240,
                width:typeof node.width==='number'&&Number.isFinite(node.width)?Math.max(120,node.width):240,
                height:typeof node.height==='number'&&Number.isFinite(node.height)?Math.max(80,node.height):156,
                ...(node.frameId?{frameId:node.frameId}:{}),
                ...(node.refId?{refId:node.refId}:{}),
                data:node.data&&typeof node.data==='object'?node.data:{},
              };
              if(existingIdx>=0)canvas.nodes[existingIdx]=merged;
              else canvas.nodes.push(merged);
              focusNodeId=merged.id;
            }
          }
          const previousEdges=structuredClone(canvas.edges);
          if(Array.isArray(data.removeEdgeIds)){
            const remove=new Set(data.removeEdgeIds.filter((id:unknown):id is string=>typeof id==='string'));
            canvas.edges=canvas.edges.filter(e=>!remove.has(e.id));
          }
          if(Array.isArray(data.upsertEdges)){
            for(const raw of data.upsertEdges){
              if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('画布连线无效');
              const edge=raw as Partial<CanvasEdgeRecord>;
              if(typeof edge.fromNode!=='string'||typeof edge.toNode!=='string')throw new Error('画布连线端点无效');
              const id=typeof edge.id==='string'&&edge.id?edge.id:`edge-${edge.fromNode}-${edge.toNode}-${randomUUID().slice(0,8)}`;
              const record:CanvasEdgeRecord={
                id,fromNode:edge.fromNode,fromPort:typeof edge.fromPort==='string'?edge.fromPort:'out',
                toNode:edge.toNode,toPort:typeof edge.toPort==='string'?edge.toPort:'in',
                kind:edge.kind??'any',...(edge.role?{role:edge.role}:{}),
              };
              const idx=canvas.edges.findIndex(e=>e.id===id);
              if(record.role==='sequence'&&(!nextProject.shots.some(s=>s.id===record.fromNode)||!(nextProject.shots.some(s=>s.id===record.toNode)||record.toNode===canvas.sequenceNodeId)))throw new Error('主链连线只能连接镜头与成片输出');
              if(hasCycle(canvas.edges.filter(e=>e.id!==id),record.fromNode,record.toNode))throw new Error('画布连线不能形成循环');
              if(idx>=0)canvas.edges[idx]=record;else canvas.edges.push(record);
            }
          }
          if(Array.isArray(data.removeFrameIds)){
            const remove=new Set(data.removeFrameIds.filter((id:unknown):id is string=>typeof id==='string'));
            canvas.frames=canvas.frames.filter(f=>!remove.has(f.id));
            canvas.nodes=canvas.nodes.map(n=>n.frameId&&remove.has(n.frameId)?{...n,frameId:undefined}:n);
          }
          if(Array.isArray(data.upsertFrames)){
            for(const raw of data.upsertFrames){
              if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('画布分组无效');
              const frame=raw as Partial<CanvasFrameRecord>;
              if(typeof frame.id!=='string'||!frame.id.trim())throw new Error('画布分组 ID 无效');
              const idx=canvas.frames.findIndex(f=>f.id===frame.id);
              const merged:CanvasFrameRecord=idx>=0?{...canvas.frames[idx]!,...frame}:{
                id:frame.id,title:typeof frame.title==='string'?frame.title:'分组',
                x:typeof frame.x==='number'?frame.x:0,y:typeof frame.y==='number'?frame.y:0,
                width:typeof frame.width==='number'?Math.max(120,frame.width):360,
                height:typeof frame.height==='number'?Math.max(100,frame.height):260,
                color:frame.color??'neutral',
              };
              if(idx>=0)canvas.frames[idx]=merged;else canvas.frames.push(merged);
              if(!focusNodeId)focusNodeId=merged.id;
            }
          }
          const edgeChanged=(roles:string[])=>JSON.stringify(previousEdges.filter(e=>roles.includes(e.role??''))) !== JSON.stringify(canvas.edges.filter(e=>roles.includes(e.role??'')));
          const updated=applyCanvasToProject(nextProject,canvas,{syncSequence:edgeChanged(['sequence']),syncBindings:true});
          this.assertPublicProjectUpdate(project,updated);
          const layoutOnly=isLayoutOnlyProjectDiff(project,updated);
          await this.persist({...updated,outputs:project.outputs},{},'智能体更新画布',layoutOnly?'canvas-layout':undefined,{skipPreviewRefresh:layoutOnly});
          return {ok:true,value:{focusNodeId,revision:this.required().project.revision,snapshot:await this.snapshot()}};
        }
        case 'canvas.layout':{
          this.assertIdle();
          this.assertRevision(data,true);
          const {project}=this.required();
          const canvas=reconcileCanvasWithProject(project);
          const action=String(data.action??'arrange');
          let nextCanvas=canvas;
          let focusNodeId:string|undefined;
          if(action==='arrange'){
            nextCanvas=autoArrangeCanvas(canvas,project.shotOrder);
            focusNodeId=project.shotOrder[0]??canvas.nodes[0]?.id;
          }else if(action==='align'){
            const mode=String(data.mode??'top') as Parameters<typeof alignNodes>[2];
            if(!['left','center','right','top','middle','bottom','distribute-h','distribute-v'].includes(mode))throw new Error('未知画布对齐方式');
            const nodeIds=Array.isArray(data.nodeIds)?data.nodeIds.filter((id:unknown):id is string=>typeof id==='string'):[];
            if(canvas.nodes.filter(n=>nodeIds.includes(n.id)).length<(mode.startsWith('distribute-')?3:2))throw new Error('有效画布节点数量不足');
            const moved=alignNodes(canvas.nodes,new Set(nodeIds),mode);
            nextCanvas={...canvas,nodes:canvas.nodes.map(n=>moved[n.id]?{...n,x:moved[n.id]!.x,y:moved[n.id]!.y}:n)};
            focusNodeId=nodeIds[0];
          }else if(action==='group'){
            const nodeIds=Array.isArray(data.nodeIds)?data.nodeIds.filter((id:unknown):id is string=>typeof id==='string'):[];
            const chosen=canvas.nodes.filter(n=>nodeIds.includes(n.id));
            if(!chosen.length)throw new Error('请指定至少 1 个要分组的节点');
            const pad=32;
            const minX=Math.min(...chosen.map(n=>n.x))-pad;
            const minY=Math.min(...chosen.map(n=>n.y))-pad-16;
            const maxX=Math.max(...chosen.map(n=>n.x+n.width))+pad;
            const maxY=Math.max(...chosen.map(n=>n.y+n.height))+pad;
            const frameId=`frame-${randomUUID().slice(0,8)}`;
            const frame:CanvasFrameRecord={id:frameId,title:typeof data.title==='string'&&data.title.trim()?data.title.trim():'分组',x:minX,y:minY,width:maxX-minX,height:maxY-minY,color:(data.color as CanvasFrameRecord['color'])??'blue'};
            nextCanvas={
              ...canvas,
              frames:[...canvas.frames,frame],
              nodes:canvas.nodes.map(n=>nodeIds.includes(n.id)?{...n,frameId}:n),
            };
            focusNodeId=frameId;
          }else throw new Error('未知画布布局操作');
          const updated=applyCanvasToProject(structuredClone(project),nextCanvas,{syncSequence:false,syncBindings:false});
          await this.persist({...updated,outputs:project.outputs},{},'整理画布布局','canvas-layout',{skipPreviewRefresh:true});
          return {ok:true,value:{focusNodeId,revision:this.required().project.revision,snapshot:await this.snapshot()}};
        }
        case 'source':{const {root,project}=this.required();const shot=project.shots.find(s=>s.id===data.shotId);if(!shot)throw new Error('镜头已不存在');return {ok:true,value:await this.store.readSource(root,shot)};}
        case 'saveSource':{this.assertIdle();const {root,project}=this.required();const shot=project.shots.find(s=>s.id===data.shotId);if(!shot)throw new Error('镜头已不存在');const source=parseSceneSource(JSON.stringify(data.source));await this.persist(project,{[shot.id]:source},'保存镜头源码');if(data.check!==false)await this.start('preview',async signal=>{const checked=await this.renderer.check(root,this.required().project,this.settings,signal);if(!checked.ok)throw renderCheckError(checked);await this.store.markSourceGood(root,shot);},shot.id,this.recordedRequest('preview',data));break;}
        case 'restoreSource':{this.assertIdle();const {root,project}=this.required();const shot=project.shots.find(s=>s.id===data.shotId);if(!shot)throw new Error('镜头已不存在');const source=await this.store.restorationSource(root,shot);await this.persist(project,{[shot.id]:source},'恢复镜头源码');break;}
        case 'preview':{
          if(data.prepareOnly===true){this.assertRevision(data,true);this.assertIdle();await this.refreshPreview(true);break;}
          const {root,project}=this.required();compileSpec(project);
          await this.start('preview',async signal=>{await this.refreshPreview();signal.throwIfAborted();this.progress(.1,'检查资源与关键帧');const checked=await this.renderer.check(root,this.required().project,this.settings,signal);if(!checked.ok)throw renderCheckError(checked);for(const shot of this.required().project.shots)await this.store.markSourceGood(root,shot);},undefined,this.recordedRequest('preview',data),data._retryOf);break;
        }
        case 'generate':{
          const {root,project}=this.required(),route={provider:String(data.provider??''),model:String(data.model??'')},kind=data.kind as 'storyboard'|'scenes'|'modify';if(!['storyboard','scenes','modify'].includes(kind))throw new Error('生成类型无效');
          if(kind!=='storyboard')assertProductionOperation(project,'code',data.shotId?[String(data.shotId)]:project.shotOrder);
          await this.start(kind,async signal=>{
            if(kind==='storyboard'){
              const shots=await this.generator(root).storyboard(structuredClone(project),route,signal);signal.throwIfAborted();await this.enqueue(async()=>{signal.throwIfAborted();this.assertRevision({expectedRevision:project.revision});const current=structuredClone(this.required().project);
              current.shots=shots;current.shotOrder=shots.map(s=>s.id);delete current.extensions.graphEdges;current.revision++;
              if(current.subtitles)current.subtitles=current.subtitles.filter(cue=>!cue.shotId||current.shotOrder.includes(cue.shotId));
              for(let i=0;i<shots.length;i++)current.graph.positions[shots[i]!.id]=[420+i*340,160];current.graph.positions['film-output']=[420+shots.length*340,160];await this.persist(current,productionMode(current)==='code_animation'?Object.fromEntries(shots.map(s=>[s.id,defaultSceneSource()])):{},'模型生成分镜',this.task?.id);});
            }else{
              compileSpec(this.required().project);const ids=data.shotId?[String(data.shotId)]:[...this.required().project.shotOrder];
              for(let i=0;i<ids.length;i++){signal.throwIfAborted();this.progress(i/ids.length,`生成镜头 ${i+1}/${ids.length}`);await this.generateScene(root,ids[i]!,route,signal,kind==='modify'?String(data.instruction??'改进画面与动作，保留内容'):undefined);}
            }
          },data.shotId,this.recordedRequest('generate',data),data._retryOf);break;
        }
        case 'export':{const {root,project}=this.required();assertProductionComposition(project,{forExport:true});compileSpec(project);const snapshot=structuredClone(project);await this.start('export',async signal=>{this.progress(.01,'导出前本地质检');const quality=await this.checkLocalQuality(snapshot,signal);if(quality.decision==='fail')throw Object.assign(new Error('本地质检发现硬失败：'+quality.checks.filter(check=>check.severity==='hard'&&check.status==='fail').map(check=>check.message).join('；')),{code:'LOCAL_QUALITY_FAILED'});signal.throwIfAborted();const result=await this.renderer.export(root,snapshot,this.settings,signal,(p,m)=>this.progress(p,m));result.localQuality=quality;await writeDurableFile(await projectPath(root,`.studio/quality/exports/${result.id}.json`),JSON.stringify(quality,null,2)+'\n');signal.throwIfAborted();await this.enqueue(async()=>{signal.throwIfAborted();const current=structuredClone(this.required().project);current.outputs.push(result);await this.persist(current,{},'导出成片记录');if(!result.url)result.url=new URL(relative(root,result.path).replaceAll('\\','/').split('/').map(encodeURIComponent).join('/'),this.assetBaseUrl??await this.renderer.assetBaseUrl(root)).href;});},undefined,this.recordedRequest('export',data),data._retryOf);break;}
        case 'timeline.exchange':{
          const {root,project}=this.required();assertProductionComposition(project,{forExport:true});
          if(!compileSpec(project).shots.length)throw new Error('没有可交换的主链镜头');
          const snapshot=structuredClone(project),settings=structuredClone(this.settings);
          await this.start('timeline',async(signal,task)=>{
            const result=await exportTimelineExchange(root,snapshot,settings,signal,(progress,message)=>this.progress(progress,message),task.id);
            task.timelineExchange={folder:result.folder,formats:result.formats,notes:result.notes};
          },undefined,this.recordedRequest(endpoint,data),data._retryOf);
          break;
        }
        case 'history':return {ok:true,value:await this.store.history(this.required().root)};
        case 'undo':case 'redo':{this.assertIdle();this.project=await this.store.moveHistory(this.required().root,endpoint,data.expectedRevision??this.required().project.revision);await this.refreshAfterCommit();break;}
        case 'rename':{this.assertIdle();if(typeof data.title!=='string'||!data.title.trim())throw new Error('工程名称不能为空');const next=structuredClone(this.required().project);next.title=data.title.trim();await this.persist(next,{},'重命名工程');break;}
        case 'duplicate':{this.assertIdle();if(data.expectedRevision!==undefined)this.assertRevision(data);return {ok:true,value:await this.store.duplicate(this.required().root,data.title)};}
        case 'tasks':case 'jobs':{const tasks=await this.taskRecords();return {ok:true,value:{tasks:tasks.map(task=>({...task,retryable:!!task.request&&task.status!=='running'}))}};}
        case 'retry':case 'job.retry':{
          this.assertIdle();const task=(await this.taskRecords()).find(task=>task.id===data.taskId);
          if(!task||!task.request||task.status==='running')throw new Error('此任务没有可重试的插件请求记录；配音请明确重新生成');
          return this.performRpc(task.request.endpoint,{...task.request.payload,expectedRevision:data.expectedRevision,_retryOf:task.id},callerSessionId);
        }
        case 'cancel':this.controller?.abort(new Error('用户已取消'));break;
        case 'environment':{
          this.assertIdle();
          const settings={...this.settings};
          if(data.maxVideoBytes!==undefined){
            if(!Number.isSafeInteger(data.maxVideoBytes)||data.maxVideoBytes<1||data.maxVideoBytes>512*1024*1024)throw new Error('单个视频文件上限须为 1 字节至 512 MiB');
            settings.maxVideoBytes=data.maxVideoBytes;
          }
          for(const key of ['browserPath','ffmpegPath','ffprobePath','blenderPath'] as const){
            const value=data[key];
            if(value===undefined)continue;
            if(typeof value!=='string')throw new Error('执行文件路径须为字符串');
            if(key==='blenderPath'&&value&&!isAbsolute(value))throw new Error('Blender 路径须为空或使用绝对路径');
            settings[key]=value;
          }
          await writeDurableFile(join(this.baseDirectory,'environment.json'),JSON.stringify(settings,null,2));
          this.settings=settings;
          break;
        }
        case 'reveal':{await this.fileOpener.open(this.required().root,data.path==null?undefined:String(data.path));break;}
        default:throw new Error('未找到插件操作');
      }
      return {ok:true,value:await this.snapshot()};
    }catch(error){return {ok:false,error:{code:error instanceof Error&&'code' in error?String(error.code):'STUDIO_ERROR',message:error instanceof Error?error.message:String(error)}};}
  }
  async dispose(){this.disposed=true;const stopped=new Error('插件已停止');this.controller?.abort(stopped);this.previzRun?.controller.abort(stopped);await this.fileOpener.close();await this.commands;await this.job;await this.previzRun?.result.catch(()=>{});await this.commands;await this.speech.close();await this.renderer.close();}
}
