import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,readdir,rename,open,rm,stat,realpath} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {join,resolve,sep} from 'node:path';
import type { AdapterContext, AdapterInput } from '../models/adapters/media.ts';
import { artifactAuth, cancelGeneration, pollGeneration, submitGeneration } from '../models/adapters/official.ts';
import { protocolKind } from '../models/protocols.ts';
import { ALLOWED_IMAGE_PARAMETERS, ALLOWED_VIDEO_PARAMETERS, isDashScopeHappyWan, validateMediaRequest } from '../models/capabilities.ts';
import {downloadArtifact,mediaSignature} from './download.ts';
import {writeDurableFile} from '../shared/durable-file.ts';
import {MEDIA_OPERATIONS,hasImageInputs,mediaOutput,mediaUploadDestination,type MediaTask,type MediaRequest,type MediaRegistryPort,type MediaProjectPort,type MediaTaskOptions,type RemoteJob} from './contracts.ts';

const needsConsent=(operation:MediaRequest['operation'])=>['first-last-frame-video','image-compose','lip-sync-video'].includes(operation);
const canAuthorizeUpload=(operation:MediaRequest['operation'])=>hasImageInputs(operation)||operation==='lip-sync-video';
const terminal=new Set(['complete','failed','cancelled']);
const safeId=/^[a-zA-Z0-9_-]{1,100}$/;
function errorText(error:unknown){return error instanceof Error?error.message:String(error);}
function wait(ms:number,signal:AbortSignal):Promise<void>{return new Promise((accept,reject)=>{const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);accept();},ms);const abort=()=>{clearTimeout(timer);reject(signal.reason);};signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();});}
function imageDimensions(bytes:Uint8Array):{width:number;height:number}|undefined {
  const b=Buffer.from(bytes);const mime=mediaSignature(b);
  if(mime==='image/png'&&b.length>=24)return {width:b.readUInt32BE(16),height:b.readUInt32BE(20)};
  if(mime==='image/jpeg'){let offset=2;while(offset+9<b.length){if(b[offset]!==255)return;const marker=b[offset+1];offset+=2;if(marker===217||marker===218)break;const length=b.readUInt16BE(offset);if(length<2||offset+length>b.length)return;if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker))return {height:b.readUInt16BE(offset+3),width:b.readUInt16BE(offset+5)};offset+=length;}}
  if(mime==='image/webp'&&b.length>=30){const kind=b.subarray(12,16).toString();if(kind==='VP8X')return {width:1+b.readUIntLE(24,3),height:1+b.readUIntLE(27,3)};if(kind==='VP8 ')return {width:b.readUInt16LE(26)&16383,height:b.readUInt16LE(28)&16383};if(kind==='VP8L'){const bits=b.readUInt32LE(21);return {width:1+(bits&16383),height:1+((bits>>>14)&16383)};}}
}
/** Independent durable jobs. Remote generation and local observation have separate lifetimes. */
export class MediaTaskService {
  private readonly uploadConsents=new Map<string,{fingerprint:string;expires:number;clientRequestId?:string}>();
  private readonly directory:string;private tasks=new Map<string,MediaTask>();private running=new Map<string,{controller:AbortController;promise:Promise<void>}>();
  private journal=Promise.resolve();private submissions:Promise<unknown>=Promise.resolve();private initialized?:Promise<void>;private stopped=false;private applying=new Set<string>();private adoptions=new Set<Promise<MediaTask>>();
  constructor(dataDirectory:string,private registry:MediaRegistryPort,private projects:MediaProjectPort,private options:MediaTaskOptions={}){
    this.directory=join(resolve(dataDirectory),'media-tasks');
    registry.setUsageGuard?.((connectionId,modelId)=>this.hasUnfinished(connectionId,modelId));
  }
  async initialize():Promise<void>{return this.initialized??=(async()=>{await mkdir(this.directory,{recursive:true});
    const names=await readdir(this.directory);
    for(const name of names){if(!/^[a-zA-Z0-9_-]{1,100}\.json$/.test(name))continue;
      const task=JSON.parse(await readFile(join(this.directory,name),'utf8')) as MediaTask;
      if(task.version!==1||!safeId.test(task.id)||name!==task.id+'.json'||!task.connection||!task.model||!task.projectId||!Array.isArray(task.files))throw new Error('媒体任务日志格式无效');
      for(const file of task.files)if(!resolve(file.path).startsWith(join(this.directory,task.id)+sep))throw new Error('媒体任务产物路径越界');
      if(task.phase==='applying'){task.phase='ready';task.message='上次采用回执未完成，可重新采用并核对已有结果';}
      this.tasks.set(task.id,task);
    }
    for(const name of names){
      if(!/^batch-[a-f0-9]{64}\.receipt$/.test(name))continue;
      const receipt=JSON.parse(await readFile(join(this.directory,name),'utf8')) as {version:number;tasks:MediaTask[]};
      if(receipt.version!==1||!Array.isArray(receipt.tasks)||receipt.tasks.length>8)throw new Error('媒体批次回执格式无效');
      for(const task of receipt.tasks){
        if(task.version!==1||!safeId.test(task.id)||task.phase!=='pending'||task.files?.length!==0||
          !MEDIA_OPERATIONS.includes(task.operation)||!task.connection||!task.model||!task.projectId)throw new Error('媒体批次任务格式无效');
        if(!this.tasks.has(task.id))this.tasks.set(task.id,task);
      }
    }
  })();}
  private public(task:MediaTask):MediaTask {const copy=structuredClone(task);copy.connection.credentialRef='';delete copy.artifacts;return copy;}
  private async persist(task:MediaTask):Promise<void>{task.updatedAt=new Date().toISOString();const copy=structuredClone(task);const work=this.journal.then(async()=>{const destination=join(this.directory,copy.id+'.json'),temporary=destination+'.tmp-'+randomUUID();try{const handle=await open(temporary,'wx',0o600);try{await handle.writeFile(JSON.stringify(copy,null,2)+'\n');await handle.sync();}finally{await handle.close();}await rename(temporary,destination);try{const directory=await open(this.directory,'r');try{await directory.sync();}finally{await directory.close();}}catch(error){if(!['EINVAL','ENOTSUP','EISDIR','EPERM'].includes((error as NodeJS.ErrnoException).code??''))throw error;}}finally{await rm(temporary,{force:true});}});this.journal=work.catch(()=>{});await work;this.options.onChange?.(this.public(task));}
  private async required(id:string){await this.initialize();if(!safeId.test(id))throw new Error('媒体任务 ID 无效');const task=this.tasks.get(id);if(!task)throw new Error('媒体任务不存在');return task;}
  async list(projectId?:string,clientRequestId?:string):Promise<MediaTask[]>{await this.initialize();return [...this.tasks.values()].filter(task=>(!projectId||task.projectId===projectId)&&(!clientRequestId||task.clientRequestId===clientRequestId)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).map(task=>this.public(task));}
  async get(taskId:string):Promise<MediaTask>{return this.public(await this.required(taskId));}
  async hasUnfinished(connectionId:string,modelId?:string):Promise<boolean>{await this.initialize();return [...this.tasks.values()].some(task=>task.connection.id===connectionId&&(!modelId||task.model.id===modelId)&&!terminal.has(task.phase));}
  private submit<T>(work:()=>Promise<T>):Promise<T>{
    const next=this.submissions.then(work);this.submissions=next.then(()=>undefined,()=>undefined);return next;
  }
  generate(input:MediaRequest):Promise<MediaTask>{const captured=structuredClone(input);return this.submit(async()=>{
    const task=await this.prepareTask(captured);await this.registerTask(task,captured.uploadConsentId);this.schedule();return this.public(task);
  });}
  discardUnsubmittedRequest<T>(projectId:string,requestId:string,discard:()=>Promise<T>):Promise<T>{
    return this.submit(async()=>{
      await this.initialize();
      if([...this.tasks.values()].some(task=>task.projectId===projectId&&task.clientRequestId===requestId))throw new Error('生成请求已受理，请打开生成任务查看');
      return discard();
    });
  }
  /** Run the same local validation without reserving a slot, consuming consent or submitting. */
  async preflight(request:MediaRequest){
    const task=await this.prepareTask(structuredClone(request));
    return {ok:true,operation:task.operation,projectId:task.projectId,revision:task.startRevision,model:task.model.model,
      imageCount:task.imageAssetIds.length,referenceRoles:task.referenceRoles,requiresAudio:task.requiresAudio,
      durationSeconds:task.parameters.durationSeconds,resolution:task.parameters.resolution,aspectRatio:task.parameters.aspectRatio,
      ...(this.tasks.has(task.id)?{existingTaskId:task.id}:{})};
  }
  generateBatch(batchId:string,items:MediaRequest[]):Promise<MediaTask[]>{
    const captured=structuredClone(items);
    return this.submit(async()=>{
      if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(batchId)||!Array.isArray(captured)||captured.length<1||captured.length>8||
        captured.some(item=>!item.shotId||item.projectId!==captured[0]!.projectId||item.ownerSessionId!==captured[0]!.ownerSessionId)||
        new Set(captured.map(item=>item.shotId)).size!==captured.length)throw new Error('一批需要选择同一工程中的 1–8 个不同镜头');
      const pending:MediaTask[]=[];
      const batchKey=createHash('sha256').update(JSON.stringify([captured[0]!.projectId,captured[0]!.ownerSessionId??'',batchId])).digest('hex');
      for(const [index,item] of captured.entries()){
        pending.push(await this.prepareTask({...item,clientRequestId:`batch.${batchKey}.${index}`},{requireScopedConsent:canAuthorizeUpload(item.operation)}));
      }
      const fresh=pending.filter(task=>!this.tasks.has(task.id));
      if(fresh.length){
        // The receipt commits the whole batch before any item can reach its provider.
        const file=join(this.directory,'batch-'+batchKey+'.receipt');
        try{await stat(file);throw new Error('稳定批次 ID 已用于不同的镜头数量');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
        await writeDurableFile(file,JSON.stringify({version:1,tasks:fresh})+'\n');
        for(const task of fresh)this.tasks.set(task.id,task);
        for(const item of captured)if(item.uploadConsentId)this.uploadConsents.delete(item.uploadConsentId);
      }
      const prior=[...this.tasks.values()].filter(task=>task.clientRequestId.startsWith('batch.'+batchKey+'.'));
      if(prior.length!==captured.length)throw new Error('稳定批次 ID 已用于不同的镜头数量');
      this.schedule();
      return pending.map(task=>this.public(task));
    });
  }
  private async registerTask(task:MediaTask,uploadConsentId?:string){
    if(this.tasks.has(task.id))return;
    await this.persist(task);
    this.tasks.set(task.id,task);
    if(uploadConsentId)this.uploadConsents.delete(uploadConsentId);
  }
  private consentFingerprint(task:MediaTask):string{
    return createHash('sha256').update(JSON.stringify([task.projectId,task.startRevision,task.productionPolicyFingerprint,task.shotId,task.operation,task.connection.id,task.connection.baseUrl,
      task.connection.revision,task.model.id,task.model.model,task.inputHashes,task.referenceRoles,task.prompt,task.parameters,task.requiresAudio])).digest('hex');
  }
  /** Called by the trusted workbench after the user confirms the actual inputs and destination. */
  async authorizeUpload(input:MediaRequest,shownDestination:unknown):Promise<{uploadConsentId:string;expectedRevision:number;expiresAt:number}>{
    const captured=structuredClone(input),confirmed=structuredClone(shownDestination);
    return this.submit(async()=>{
      if(!canAuthorizeUpload(captured.operation))throw new Error('此生成方式无需额外上传确认');
      const task=await this.prepareTask(captured,{confirmation:{destination:confirmed}});
      const now=Date.now();
      for(const [id,grant] of this.uploadConsents)if(grant.expires<=now)this.uploadConsents.delete(id);
      if(this.uploadConsents.size>=128)this.uploadConsents.delete(this.uploadConsents.keys().next().value!);
      const uploadConsentId=randomUUID(),expiresAt=now+300_000;
      this.uploadConsents.set(uploadConsentId,{fingerprint:this.consentFingerprint(task),expires:expiresAt,clientRequestId:captured.clientRequestId});
      return {uploadConsentId,expectedRevision:task.startRevision,expiresAt};
    });
  }
  private async prepareTask(input:MediaRequest,options:{confirmation?:{destination:unknown};requireScopedConsent?:boolean}={}):Promise<MediaTask>{
    await this.initialize();if(this.stopped)throw new Error('媒体任务服务正在关闭');
    if(!input||!MEDIA_OPERATIONS.includes(input.operation)||typeof input.projectId!=='string'||typeof input.prompt!=='string'||!input.prompt.trim())throw new Error('请填写有效的工程、生成类型和提示词');
    if(input.prompt.length>50000)throw new Error('提示词超过模型允许的字符数');
    if(input.clientRequestId!==undefined){
      if(typeof input.clientRequestId!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(input.clientRequestId))throw new Error('稳定生成请求 ID 无效');
      const existing=options.confirmation?undefined:[...this.tasks.values()].find(task=>task.clientRequestId===input.clientRequestId);
      if(existing){const changed=existing.projectId!==input.projectId||existing.shotId!==input.shotId||existing.operation!==input.operation||existing.prompt!==input.prompt.trim()||input.modelId!==undefined&&existing.model.id!==input.modelId||input.connectionId!==undefined&&existing.connection.id!==input.connectionId||JSON.stringify(existing.imageAssetIds)!==JSON.stringify(input.imageAssetIds??[])||Object.entries(input.parameters??{}).some(([key,value])=>existing.parameters[key]!==value)||input.ownerSessionId!==undefined&&existing.ownerSessionId!==input.ownerSessionId||JSON.stringify(existing.referenceRoles??[])!==JSON.stringify(input.referenceRoles??[])||existing.requiresAudio!==input.requiresAudio||existing.videoAssetId!==input.videoAssetId||existing.audioAssetId!==input.audioAssetId;
        if(changed)throw new Error('稳定请求 ID 已用于不同的生成内容或工程');return existing;
      }
    }
    const project=await this.projects.inspect(input.projectId);if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==project.revision)throw Object.assign(new Error('工程版本已变化，请刷新后生成'),{code:'REVISION_CONFLICT'});
    if(input.shotId&&!project.shotIds.includes(input.shotId))throw new Error('生成目标镜头不存在');
    const productionPolicyFingerprint=await this.projects.authorizeOperation?.(input.projectId,input.operation,input.shotId);
    const resolved=await this.registry.resolve({role:mediaOutput(input.operation),...(input.modelId?{modelId:input.modelId}:{}),...(input.connectionId?{connectionId:input.connectionId}:{})});
    const happyWan=resolved.connection.protocol==='dashscope-video'&&isDashScopeHappyWan(resolved.model.model);
    if(happyWan?[...input.prompt.trim()].length>25000:input.prompt.length>20000)throw new Error('提示词超过模型允许的字符数');
    if(options.confirmation){
      const shown=options.confirmation.destination;
      if(!shown||typeof shown!=='object'||Object.entries(mediaUploadDestination(resolved)).some(([key,value])=>(shown as Record<string,unknown>)[key]!==value)){
        throw Object.assign(new Error('确认期间接收服务或模型已变化，请刷新模型列表后重新确认上传'),{code:'MEDIA_DESTINATION_CHANGED'});
      }
    }
    const release=this.registry.acquire?.(resolved.connection.id,resolved.model.id);try {
    const output=mediaOutput(input.operation);if(protocolKind(resolved.connection.protocol)!==output||!resolved.model.outputModalities.includes(output))throw new Error('所选模型不支持此生成操作');
    if(input.operation!=='lip-sync-video'&&!resolved.model.inputModalities.includes('text'))throw new Error('所选模型不支持文字提示输入');
    if(hasImageInputs(input.operation)&&!resolved.model.inputModalities.includes('image'))throw new Error('所选模型不支持图片输入');
    // Resolve now to reject unavailable credentials before registering work. Resolve again per HTTP operation.
    await this.registry.credential(resolved.connection);
    const ids=input.imageAssetIds??[];if(!Array.isArray(ids)||ids.some(id=>typeof id!=='string')||new Set(ids).size!==ids.length||ids.length>3)throw new Error('每次最多选择 3 张不同参考图片');
    if(input.operation==='image-to-video'&&(!input.allowImageUpload||ids.length===0))throw new Error('图生视频需要选择图片并明确允许本次上传');
    if(!hasImageInputs(input.operation)&&ids.length)throw new Error('此操作不支持参考图片');
    const allowed:readonly string[]=output==='image'?ALLOWED_IMAGE_PARAMETERS:ALLOWED_VIDEO_PARAMETERS;
    if(input.parameters&&Object.keys(input.parameters).some(key=>!allowed.includes(key)))throw new Error('请求包含当前协议不支持的生成参数');
    const parameters:Record<string,string|number|boolean>={};for(const [key,value]of Object.entries({...resolved.model.parameters,...input.parameters})){if(['maxDurationSeconds','maxWidth','maxHeight','maxFps','supportsCancel'].includes(key))continue;if(!['string','number','boolean'].includes(typeof value)||typeof value==='number'&&!Number.isFinite(value)||typeof value==='string'&&value.length>4000)throw new Error('生成参数无效：'+key);parameters[key]=value;}
    if(parameters.negativePrompt!==undefined&&typeof parameters.negativePrompt!=='string')throw new Error('负向提示须为文本');
    for(const key of ['width','height','seed'])if(parameters[key]!==undefined&&!Number.isSafeInteger(parameters[key]))throw new Error('生成参数须为整数：'+key);
    if(parameters.aspectRatio!==undefined&&(typeof parameters.aspectRatio!=='string'||parameters.aspectRatio.length>32))throw new Error('画面比例参数无效');
    for(const [key,limitKey]of [['durationSeconds','maxDurationSeconds'],['width','maxWidth'],['height','maxHeight'],['fps','maxFps']] as const){const value=parameters[key],hardLimit={durationSeconds:120,width:8192,height:8192,fps:120}[key],configured=resolved.model.parameters[limitKey];if(configured!==undefined&&(typeof configured!=='number'||!Number.isFinite(configured)||configured<=0))throw new Error('模型参数上限无效：'+limitKey);const limit=Math.min(hardLimit,typeof configured==='number'?configured:hardLimit);if(key==='durationSeconds'&&value===-1&&happyWan)continue;if(value!==undefined&&(typeof value!=='number'||value<=0||value>limit))throw new Error('生成参数超过模型范围：'+key);}
    validateMediaRequest(resolved,{operation:input.operation,parameters,imageAssetIds:ids,referenceRoles:input.referenceRoles,requiresAudio:input.requiresAudio,videoAssetId:input.videoAssetId,audioAssetId:input.audioAssetId});
    const now=new Date().toISOString(),task:MediaTask={version:1,id:randomUUID(),clientRequestId:input.clientRequestId??randomUUID(),projectId:input.projectId,...(input.shotId?{shotId:input.shotId}:{}),startRevision:project.revision,operation:input.operation,prompt:input.prompt.trim(),imageAssetIds:[...ids],inputHashes:[],connection:structuredClone(resolved.connection),model:structuredClone(resolved.model),parameters,phase:'pending',observation:'active',progress:0,message:'等待生成',createdAt:now,updatedAt:now,files:[],resumeOnStart:true,...(input.ownerSessionId?{ownerSessionId:input.ownerSessionId}:{})};
    task.productionPolicyFingerprint=productionPolicyFingerprint;
    if(input.referenceRoles)task.referenceRoles=[...input.referenceRoles];if(input.requiresAudio!==undefined)task.requiresAudio=input.requiresAudio;
    task.videoAssetId=input.videoAssetId;task.audioAssetId=input.audioAssetId;
    await this.inputs(task,false);
    if((needsConsent(task.operation)||options.requireScopedConsent||input.uploadConsentId!==undefined)&&!options.confirmation){
      const grant=this.uploadConsents.get(input.uploadConsentId??'');
      if(!grant||grant.expires<=Date.now()||grant.clientRequestId!==undefined&&grant.clientRequestId!==task.clientRequestId||grant.fingerprint!==this.consentFingerprint(task))throw new Error('所选素材或接收服务已变化，请重新确认上传');
    }
    return task;
    }finally{release?.();}
  }
  private async inputs(task:MediaTask,verify=true):Promise<AdapterInput['inputs']>{let total=0;const inputs:AdapterInput['inputs']=[],hashes:MediaTask['inputHashes']=[];
    if(task.operation==='lip-sync-video'){
      for(const [kind,assetId] of [['video',task.videoAssetId],['audio',task.audioAssetId]] as const){
        if(!assetId||!this.projects.readLipSyncAsset)throw new Error('口型同步素材不可用');
        const asset=await this.projects.readLipSyncAsset(task.projectId,assetId,kind,task.shotId);
        total+=asset.bytes.byteLength;
        if(total>32*1024*1024||asset.mime!==(kind==='video'?'video/mp4':'audio/wav'))throw new Error('口型同步仅支持合计不超过 32 MiB 的 MP4 和 WAV');
        hashes.push({assetId,sha256:createHash('sha256').update(asset.bytes).digest('hex')});
        inputs.push({type:kind,dataUrl:`data:${asset.mime};base64,${Buffer.from(asset.bytes).toString('base64')}`});
      }
    }
    for(const assetId of task.imageAssetIds){const image=await this.projects.readImage(task.projectId,assetId,task.shotId);total+=image.bytes.byteLength;const mime=mediaSignature(image.bytes),dimensions=imageDimensions(image.bytes);if(total>6*1024*1024||!dimensions||dimensions.width<1||dimensions.height<1||Math.max(dimensions.width,dimensions.height)>4096||dimensions.width*dimensions.height>16_777_216||mime!==image.mime||!mime?.startsWith('image/'))throw new Error('参考图片格式、像素尺寸或总大小超出限制');
      const sha256=createHash('sha256').update(image.bytes).digest('hex');hashes.push({assetId,sha256});inputs.push({type:'image',dataUrl:`data:${mime};base64,${Buffer.from(image.bytes).toString('base64')}`});}
    if(verify&&JSON.stringify(hashes)!==JSON.stringify(task.inputHashes))throw Object.assign(new Error('参考媒体已变化，请重新确认上传'),{submissionUncertain:false});task.inputHashes=hashes;return inputs;
  }
  private schedule():void {if(this.stopped)return;for(const task of this.tasks.values()){
    if(this.running.size>=(this.options.maxConcurrent??4))break;
    if(this.running.has(task.id)||task.observation!=='active'||terminal.has(task.phase)||['ready','applying','unknown'].includes(task.phase))continue;
    const active=[...this.running.keys()].filter(id=>this.tasks.get(id)?.connection.id===task.connection.id).length;if(active>=Math.max(1,task.connection.concurrency??2))continue;
    const controller=new AbortController();const promise=Promise.resolve().then(()=>this.run(task,controller.signal)).finally(()=>{this.running.delete(task.id);this.schedule();});this.running.set(task.id,{controller,promise});void promise.catch(()=>{});
  }}
  private async context(task:MediaTask,signal:AbortSignal):Promise<AdapterContext>{return {connection:task.connection,key:await this.registry.credential(task.connection),signal,fetch:this.options.fetch};}
  private applyRemote(task:MediaTask,remote:RemoteJob):void {task.remoteJobId=remote.jobId;task.remoteStatus=remote.status;task.progress=remote.progress??task.progress;task.usage=remote.usage??task.usage;task.artifacts=remote.artifacts??task.artifacts;
    if(remote.status==='failed'){task.phase='failed';task.message='远程生成失败';task.error='远程生成失败，请检查服务端任务记录';}
    else if(remote.status==='cancelled'){task.phase='cancelled';task.message='云端已确认取消';}
    else if(remote.status==='succeeded'){task.metrics??={};task.metrics.remoteCompletedAt??=new Date().toISOString();if(task.metrics.submittedAt)task.metrics.generationMs=Date.parse(task.metrics.remoteCompletedAt)-Date.parse(task.metrics.submittedAt);task.phase='downloading';task.message='生成完成，正在获取素材';}
    else {task.phase=remote.status;task.message=remote.status==='queued'?'云端排队中':'云端生成中';}
  }
  private canReuseSuccessfulResult(task:MediaTask):boolean {
    // Embedded bytes are already durable; local validation failure must not poll
    // a synchronous receipt as though it were a remote job. URL artifacts may
    // expire, so real asynchronous jobs retain their existing refresh path.
    return task.remoteStatus==='succeeded'&&!!task.artifacts?.length&&task.artifacts.every(artifact=>typeof artifact.base64==='string');
  }
  private async run(task:MediaTask,signal:AbortSignal):Promise<void>{try{
    signal.throwIfAborted();let remote:RemoteJob|null=null;
    if(task.phase==='pending'){
      const submit=async()=>{
        await this.projects.authorizeOperation?.(task.projectId,task.operation,task.shotId,task.productionPolicyFingerprint);
        validateMediaRequest({connection:task.connection,model:task.model},{operation:task.operation,parameters:task.parameters,imageAssetIds:task.imageAssetIds,referenceRoles:task.referenceRoles,requiresAudio:task.requiresAudio,videoAssetId:task.videoAssetId,audioAssetId:task.audioAssetId});
        const inputs=await this.inputs(task),context=await this.context(task,signal);task.phase='submitting';task.metrics??={};task.metrics.submittedAt??=new Date().toISOString();task.message='正在提交生成请求';await this.persist(task);signal.throwIfAborted();
        const input:AdapterInput={clientRequestId:task.clientRequestId,model:task.model,operation:task.operation,prompt:task.prompt,inputs,parameters:task.parameters,referenceRoles:task.referenceRoles,requiresAudio:task.requiresAudio};
        return submitGeneration(context,input);
      };
      remote=this.projects.submitAuthorized?await this.projects.submitAuthorized(task.projectId,task.operation,task.shotId,task.productionPolicyFingerprint,submit):await submit();
      this.applyRemote(task,remote);await this.persist(task);
    }else if(!this.canReuseSuccessfulResult(task)&&mediaOutput(task.operation)!=='image'){
      remote=await pollGeneration(await this.context(task,signal),task.connection.protocol,task.operation,task.remoteJobId,task.clientRequestId);
      if(!remote){task.phase='unknown';task.observation='paused';task.message='未查到提交结果；没有重新发起计费请求';await this.persist(task);return;}this.applyRemote(task,remote);await this.persist(task);
    }else if(!task.artifacts?.length){task.phase='unknown';task.observation='paused';task.message='生图提交结果未确认，兼容接口不支持查单；请核对服务记录';await this.persist(task);return;}
    while(task.remoteStatus==='queued'||task.remoteStatus==='running'){
      await wait(this.options.pollIntervalMs??1500,signal);remote=await pollGeneration(await this.context(task,signal),task.connection.protocol,task.operation,task.remoteJobId,task.clientRequestId);if(!remote)throw new Error('没有查到生成任务');this.applyRemote(task,remote);await this.persist(task);
    }
    signal.throwIfAborted();if(task.remoteStatus!=='succeeded')return;
    let total=0;const files:MediaTask['files']=[];
    const wantTail=task.parameters.returnLastFrame===true&&(task.connection.protocol==='volc-video'||
      task.connection.protocol==='dashscope-video'&&isDashScopeHappyWan(task.model.model));
    for(const [index,artifact] of (task.artifacts??[]).entries()){
      const tail=artifact.role==='last_frame';
      if(tail&&!wantTail)continue;
      task.phase='downloading';task.message='下载生成素材 '+(index+1);await this.persist(task);
      try{
        const file=await downloadArtifact(artifact,join(this.directory,task.id),index,{signal,fetch:this.options.fetch,
          maxBytes:Math.min(this.options.maxArtifactBytes??512*1024*1024,(this.options.maxTaskBytes??1024*1024*1024)-total),expected:tail?'image':mediaOutput(task.operation),
          ...(artifact.sameOriginAuth?{authorization:artifactAuth(task.connection,await this.registry.credential(task.connection))}:{})});
        total+=file.bytes;
        task.phase='validating';task.message='检查真实媒体格式';await this.persist(task);
        const metadata=await this.projects.validateArtifact(file.path,file.mimeType,task.projectId,signal);signal.throwIfAborted();
        if(!tail&&(task.requiresAudio||task.operation==='lip-sync-video')&&metadata.hasAudio!==true)throw new Error('生成视频缺少要求的原生音轨，保留结果但不能作为合格候选采用');
        files.push({...file,metadata,...(tail?{role:'last_frame' as const}:{})});
      }catch(error){
        // A missing optional image must not discard the validated paid video.
        if(!tail||signal.aborted)throw error;
      }
    }
    if(!files.some(file=>!file.role))throw new Error('生成结果没有可采用素材');
    const tailMissing=wantTail&&!files.some(file=>file.role==='last_frame');
    task.files=files;task.metrics??={};task.metrics.readyAt=new Date().toISOString();task.metrics.downloadBytes=total;
    if(task.metrics.remoteCompletedAt)task.metrics.downloadMs=Date.parse(task.metrics.readyAt)-Date.parse(task.metrics.remoteCompletedAt);
    task.phase='ready';task.progress=1;task.message=tailMissing?'视频已就绪，未取得尾帧图片':'素材已就绪，等待采用';task.observation='paused';delete task.error;await this.persist(task);
  }catch(error){
    task.observation='paused';task.error=await this.redact(task,errorText(error));if(signal.aborted){task.message='已停止本地等待，云端状态以查询结果为准';}
    else if(error instanceof Error&&'submissionUncertain' in error&&error.submissionUncertain===false){task.phase='failed';task.usage={...task.usage,cost:0};task.message='提交前校验失败，未发起生成请求';}
    else if(task.phase==='submitting'){task.phase='unknown';task.message='提交结果待确认；没有重新提交';}
    else {task.message=task.remoteStatus==='succeeded'?'素材获取或检查失败，可重试获取':'任务已暂停，可恢复查询';}
    await this.persist(task);
  }}
  private async redact(task:MediaTask,value:string):Promise<string>{try{const key=await this.registry.credential(task.connection);return (key?value.split(key).join('[redacted]'):value).slice(0,2000);}catch{return value.slice(0,2000);}}
  async recover():Promise<void>{await this.initialize();for(const task of this.tasks.values())if(task.resumeOnStart!==false&&!terminal.has(task.phase)&&!['ready','applying'].includes(task.phase)){task.observation='active';if(task.phase==='unknown')task.phase='submitting';}this.schedule();}
  async retry(taskId:string):Promise<MediaTask>{const task=await this.required(taskId);if(this.stopped)throw new Error('媒体任务服务正在关闭');const finishing=this.running.get(taskId);if(finishing){if(task.observation==='active')return this.public(task);await finishing.promise;}if(terminal.has(task.phase))throw new Error('已结束的生成不能重投；如需新结果请明确新建生成任务');if(task.phase==='ready')return this.public(task);task.observation='active';task.resumeOnStart=true;if(task.phase==='unknown')task.phase='submitting';delete task.error;task.message='恢复查询或素材获取';await this.persist(task);this.schedule();return this.public(task);}
  async pause(taskId:string):Promise<MediaTask>{const task=await this.required(taskId);task.observation='paused';task.resumeOnStart=false;const running=this.running.get(taskId);running?.controller.abort(new Error('用户已停止本地等待'));await running?.promise;task.message=terminal.has(task.phase)||task.phase==='ready'?task.message:'已停止本地等待，云端任务可能仍在执行';await this.persist(task);return this.public(task);}
  async cancel(taskId:string):Promise<MediaTask>{const task=await this.required(taskId);await this.pause(taskId);if(task.remoteStatus==='succeeded'||terminal.has(task.phase)||task.phase==='ready')return this.public(task);
    task.cancelRequested=true;if(task.phase==='pending'&&!task.remoteJobId){task.phase='cancelled';task.usage={...task.usage,cost:0};task.message='已取消尚未提交的本地任务';await this.persist(task);return this.public(task);}if(mediaOutput(task.operation)==='image'||!task.remoteJobId||task.model.parameters.supportsCancel===false){task.message='已停止等待；此任务尚不能确认云端取消';await this.persist(task);return this.public(task);}
    try{
      const remote=await cancelGeneration(await this.context(task,new AbortController().signal),task.connection.protocol,task.remoteJobId);
      this.applyRemote(task,remote);
      task.message=remote.status==='cancelled'?'云端已确认取消':remote.status==='succeeded'?'云端已完成，可恢复获取素材':'已请求云端取消，尚未确认';
      if(remote.status==='queued'||remote.status==='running'){task.observation='active';task.resumeOnStart=true;}
    }catch(error){task.error=await this.redact(task,errorText(error));task.message='云端取消未确认；可恢复查询';}
    await this.persist(task);this.schedule();return this.public(task);
  }
  /** Trusted host-only staging hook; never expose raw paths as client apply inputs. */
  async prepare(taskId:string):Promise<MediaTask['files']>{const task=await this.required(taskId);if(!['ready','complete'].includes(task.phase))throw new Error('生成素材尚未就绪');
      for(const file of task.files){const actual=await realpath(file.path),base=await realpath(join(this.directory,task.id));if(!actual.startsWith(base+sep))throw new Error('生成素材路径越界');const info=await stat(actual);if(!info.isFile()||info.size!==file.bytes)throw new Error('生成素材已变化');const hash=createHash('sha256');for await(const chunk of createReadStream(actual))hash.update(chunk);if(hash.digest('hex')!==file.sha256)throw new Error('生成素材校验失败');await this.projects.validateArtifact(actual,file.mimeType,task.projectId);}
    return structuredClone(task.files);
  }
  apply(taskId:string,expectedRevision:number,confirmLegacyPolicy=false,shotId?:string):Promise<MediaTask>{
    if(this.stopped)return Promise.reject(new Error('媒体任务服务正在关闭'));
    const work=this.applyTask(taskId,expectedRevision,confirmLegacyPolicy,shotId);this.adoptions.add(work);
    void work.finally(()=>this.adoptions.delete(work)).catch(()=>{});return work;
  }
  private async applyTask(taskId:string,expectedRevision:number,confirmLegacyPolicy:boolean,target?:string):Promise<MediaTask>{
    const task=await this.required(taskId);
    if(target!==undefined&&(typeof target!=='string'||!target.trim()))throw new Error('生成目标镜头不存在');
    if(target!==undefined&&task.shotId!==undefined&&target!==task.shotId)throw new Error('已指定生成镜头，不能在采用时改投其他镜头');
    const shotId=target??task.shotId;
    if(task.phase==='complete'){
      if(target!==undefined&&target!==(task.applied?.shotId??task.shotId))throw new Error('素材已采用，不能重复绑定到其他镜头');
      return this.public(task);
    }
    if(task.phase!=='ready'||this.applying.has(taskId))throw new Error('素材尚未就绪或正在采用');
    if(!Number.isSafeInteger(expectedRevision))throw new Error('采用素材需要当前工程版本');
    this.applying.add(taskId);try{
      const project=await this.projects.inspect(task.projectId);
      if(project.revision!==expectedRevision)throw Object.assign(new Error('工程版本已变化，生成素材仍保留为待采用'),{code:'REVISION_CONFLICT'});
      if(shotId&&!project.shotIds.includes(shotId))throw new Error('目标镜头已删除，生成素材仍保留；可复制或重新关联镜头后采用');
      if(this.projects.authorizeOperation&&!task.productionPolicyFingerprint){
        if(!confirmLegacyPolicy)throw Object.assign(new Error('旧候选缺少制作许可快照，请由用户在工作台明确确认采用范围；不会重新生成'),{code:'PRODUCTION_CONFIRMATION_REQUIRED'});
        task.productionPolicyFingerprint=await this.projects.authorizeOperation(task.projectId,task.operation,shotId);await this.persist(task);
      }
      await this.projects.authorizeOperation?.(task.projectId,task.operation,shotId,task.productionPolicyFingerprint);
      await this.prepare(taskId);
      task.phase='applying';task.message='正在采用生成素材';await this.persist(task);
      const receipt=await this.projects.applyResult({projectId:task.projectId,shotId,expectedRevision,files:structuredClone(task.files),productionPolicyFingerprint:task.productionPolicyFingerprint,
        provenance:{taskId:task.id,connectionId:task.connection.id,model:task.model.model,operation:task.operation,prompt:task.prompt,inputHashes:task.inputHashes}});
      task.applied={...receipt,...(shotId?{shotId}:{})};
      task.phase='complete';task.metrics??={};task.metrics.appliedAt=new Date().toISOString();task.message='素材已采用';delete task.error;await this.persist(task);return this.public(task);
    }catch(error){task.phase='ready';task.error=await this.redact(task,errorText(error));task.message='素材仍可采用，请处理工程冲突或检查错误';await this.persist(task);throw error;}finally{this.applying.delete(taskId);}
  }
  async dispose():Promise<void>{this.stopped=true;await this.submissions;for(const item of this.running.values())item.controller.abort(new Error('应用正在关闭'));await Promise.allSettled([...this.running.values()].map(item=>item.promise));await Promise.allSettled([...this.adoptions]);await this.journal;}
}
