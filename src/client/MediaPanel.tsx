import {t, useLocale, systemMessage, formatDate} from './i18n.ts';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Asset, Shot, VideoClip, VideoProject } from '../shared/types.ts';
import {hasImageInputs,mediaOutput,mediaUploadDestination,type MediaOperation,type MediaRequest,type MediaTask} from '../jobs/contracts.ts';
import {assertProductionOperation} from '../core/production-policy.ts';
import {getMediaCapabilities,isDashScopeHappyWan,type MediaCapabilities} from '../models/capabilities.ts';
import type { ModelDefinition, RegistrySnapshot } from '../models/contracts.ts';
import { StudioController } from './controller.ts';
import {useMediaCatalog} from './media-catalog.ts';
import {supportsOrderedImages,videoChoices,taskCancellation,generationDefaults} from '../models/media-options.ts';
import {validateMediaRequest} from '../models/capabilities.ts';
import { ModelCenter } from './ModelCenter.tsx';
import { useConfirmAction } from './Feedback.tsx';
import { protocolInfo, protocolKind } from '../models/protocols.ts';

const phaseNames:Record<MediaTask['phase'],string>={pending:'等待执行',submitting:'正在提交',queued:'远端排队',running:'正在生成',downloading:'下载结果',validating:'检查媒体',ready:'待采用',applying:'正在采用',complete:'已采用',failed:'未完成',cancelled:'已取消',unknown:'提交结果待确认'};
const operationNames:Record<MediaOperation,string>={'text-to-image':'文字生成图片','text-to-video':'文字生成视频','image-to-video':'参考图片生成视频','first-last-frame-video':'首尾帧生成视频','image-compose':'图片编辑与多图融合','lip-sync-video':'视频口型同步'};
const errorMessage=(cause:unknown)=>cause instanceof Error?cause.message:"操作未完成";
export function sceneEntry(policy:VideoProject['productionPolicy']){
  return (policy?.baseMode??policy?.mode)==='model_video'
    ?{panel:'media',operation:'text-to-video'} as const
    :{panel:'source',operation:'text-to-image'} as const;
}
export function mediaModels(catalog:RegistrySnapshot,operation:MediaOperation):ModelDefinition[]{
  return catalog.models.filter(model=>model.enabled&&catalog.connections.some(connection=>connection.id===model.connectionId&&connection.enabled&&
    protocolKind(connection.protocol)===mediaOutput(operation)&&getMediaCapabilities({connection,model}).operations.includes(operation)));
}
export function mediaUsageLabel({usage}:Pick<MediaTask,'usage'>):string{
  const cost=typeof usage?.cost==='number'?`${usage.cost.toFixed(4)} ${usage.currency||t('（币种未提供）')}`:t('费用未知');
  return typeof usage?.output_video_duration==='number'&&Number.isFinite(usage.output_video_duration)
    ? t('服务商记录输出 {seconds} 秒',{seconds:usage.output_video_duration})+' · '+cost:cost;
}
export function mediaProgressLabel(task:Pick<MediaTask,'phase'|'createdAt'|'progress'>,now=Date.now()):string{
  if(['failed','unknown','cancelled'].includes(task.phase))return '';
  if(task.progress>0&&Number.isFinite(task.progress))return `${Math.round(Math.min(1,task.progress)*100)}%`;
  const seconds=Math.floor((now-Date.parse(task.createdAt))/1000);
  return Number.isFinite(seconds)&&seconds>=0?t('已用 {seconds} 秒',{seconds}):'';
}
function hasShotAsset(project:VideoProject,shot:Shot,assetId:string,kind:Asset['kind']):boolean{
  if(shot.assetIds.includes(assetId)||shot.referenceIds.includes(assetId))return true;
  if(kind==='video')return project.videoClips?.some(clip=>clip.shotId===shot.id&&clip.assetId===assetId)??false;
  if(kind==='audio')return project.audioClips?.some(clip=>(!clip.shotId||clip.shotId===shot.id)&&clip.assetId===assetId)??false;
  return false;
}
export function eligibleMediaBatchShots(project:VideoProject,operation:MediaOperation,references:Pick<MediaRequest,'imageAssetIds'|'videoAssetId'|'audioAssetId'>):Shot[]{
  const {imageAssetIds=[],videoAssetId,audioAssetId}=references;
  const output=mediaOutput(operation);
  return project.shots.filter(shot=>{
    if(hasImageInputs(operation)&&(!imageAssetIds.length||imageAssetIds.some(id=>!hasShotAsset(project,shot,id,'image'))))return false;
    if(operation==='lip-sync-video'&&(!videoAssetId||!audioAssetId||!hasShotAsset(project,shot,videoAssetId,'video')||!hasShotAsset(project,shot,audioAssetId,'audio')))return false;
    try{assertProductionOperation(project,output,[shot.id]);return true;}catch{return false;}
  });
}

type WanRole='first_frame'|'last_frame'|'reference';
export function bookendImageHint(imageCount:number,hasTarget:boolean){
  if(imageCount>=2)return '';
  return hasTarget?t("首尾帧需要两张不同的图片。请在镜头属性的“素材关联”中将两张图片设为“参考”。")
    :t("首尾帧需要两张不同的图片。请先将图片导入素材库。");
}
function happyWan(cap:MediaCapabilities|null){return cap?.protocol==='dashscope-video'&&isDashScopeHappyWan(cap.model);}
export function mediaImageSelection(cap:MediaCapabilities|null,operation:MediaOperation,ids:string[],role:WanRole){
  const wan=operation==='image-to-video'&&supportsOrderedImages(cap);
  const multiple=operation==='image-compose'||wan&&role==='reference'||operation==='image-to-video'&&cap?.protocol==='video-gateway';
  const bookends=operation==='first-last-frame-video';
  const limit=Math.min(cap?.references.max??0,bookends?2:multiple?3:1);
  const roles=bookends?['first_frame','last_frame'] as const:wan?ids.map(()=>role):undefined;
  const valid=!!cap?.operations.includes(operation)&&(!wan||role!=='last_frame'||happyWan(cap))&&ids.length>=(bookends?2:operation==='image-compose'?cap.references.min??2:1)&&ids.length<=limit&&
    ids.every(Boolean)&&new Set(ids).size===ids.length&&(!roles||roles.every(value=>cap.references.roles.includes(value)));
  return {limit,valid,referenceRoles:valid&&roles?[...roles]:undefined};
}
export function mediaVideoOptions(cap:MediaCapabilities|null,durationSeconds:string,returnLastFrame:boolean,defaultReturnLastFrame=false){
  return {
    ...(cap?.parameters.includes('durationSeconds')&&durationSeconds?{durationSeconds:Number(durationSeconds)}:{}),
    ...(cap?.parameters.includes('returnLastFrame')&&(returnLastFrame||defaultReturnLastFrame)?{returnLastFrame}:{}),
  };
}
export function happyWanDurations(cap:MediaCapabilities|null,model:ModelDefinition|undefined){
  if(!happyWan(cap)||!cap?.duration||!cap.parameters.includes('durationSeconds'))return;
  const {min,max,auto}=cap.duration;
  const upper=Math.min(max,Math.floor(Number(model?.parameters.maxDurationSeconds??max)));
  const values=Array.from({length:upper-min+1},(_,i)=>min+i);
  const preset=model?.parameters.durationSeconds;
  const optional=preset===undefined?auto!==undefined:typeof preset==='number'&&(preset===auto||values.includes(preset));
  return {values,auto,optional,preset,upper};
}
type ApplyCandidate=Pick<MediaTask,'phase'|'operation'|'shotId'|'id'|'productionPolicyFingerprint'>;
export function mediaCandidateSummary(task:Pick<MediaTask,'phase'|'operation'|'files'|'parameters'>){
  if(task.phase!=='ready'||mediaOutput(task.operation)!=='video'||!task.files?.length)return '';
  const metadata=task.files.find(file=>!file.role&&file.mimeType.startsWith('video/'))?.metadata;
  const details:string[]=[],duration=metadata?.duration;
  if(typeof duration==='number'&&Number.isFinite(duration)&&duration>0)details.push(t("实际时长 {duration} 秒",{duration:duration.toFixed(2)}));
  if(typeof metadata?.hasAudio==='boolean')details.push(metadata.hasAudio?t("含原声"):t("无原声"));
  if(task.files.some(file=>file.role==='last_frame'))details.push(t("已取得尾帧图片"));
  else if(task.parameters?.returnLastFrame===true)details.push(t("未取得尾帧图片"));
  return details.join(' · ');
}
export function canChooseMediaShot(task:ApplyCandidate){
  return task.phase==='ready'&&!task.shotId&&mediaOutput(task.operation)==='video';
}
export function mediaApplyTarget(task:ApplyCandidate,selectedId:string,project:Pick<VideoProject,'shots'|'videoClips'>){
  const chooseShot=canChooseMediaShot(task);
  const applyShot=chooseShot?selectedId:'';
  const effectiveShotId=task.shotId||applyShot;
  const video=task.phase==='ready'&&mediaOutput(task.operation)==='video';
  const target=video&&effectiveShotId?project.shots.find(shot=>shot.id===effectiveShotId):undefined;
  const deletedShot=video&&!!effectiveShotId&&!target;
  const replacing=!!target&&!!project.videoClips?.some(clip=>clip.shotId===effectiveShotId);
  return {chooseShot,applyShot,effectiveShotId,target,deletedShot,replacing};
}
export function mediaApplyPayload(task:ApplyCandidate,shotId:string){
  return {taskId:task.id,confirmLegacyPolicy:!task.productionPolicyFingerprint,...(shotId&&canChooseMediaShot(task)?{shotId}:{})};
}
export function canResumeMediaTask(task:Pick<MediaTask,'phase'|'observation'|'connection'|'model'|'remoteJobId'|'remoteStatus'>){
  if(['complete','cancelled','failed','ready','applying'].includes(task.phase))return false;
  if(task.phase!=='unknown'&&task.observation!=='paused')return false;
  return task.phase==='pending'||!!task.remoteJobId||task.remoteStatus==='succeeded'||getMediaCapabilities(task).recovery.lookupByClientRequestId;
}

type MediaConsent={uploadConsentId:string;expectedRevision:number;expiresAt:number};
type MediaAuthorization={signature:string;expectedRevision:number;text:string;expiresAt:number;manualCopy?:boolean};
export function currentMediaAuthorization(saved:MediaAuthorization|undefined,signature:string,revision:number){
  return saved?.signature===signature&&saved.expectedRevision===revision?saved:undefined;
}
export function MediaPanel({controller,project,selectedShot,mediaOnly=false}:{controller:StudioController;project:VideoProject;selectedShot?:Shot;mediaOnly?:boolean}){
  useLocale();
  const confirmAction=useConfirmAction();
  const state=useSyncExternalStore(controller.subscribe,controller.getSnapshot,controller.getSnapshot);
  const {catalog,error:catalogError}=useMediaCatalog(project.id,()=>controller.api.call<RegistrySnapshot>('models.list'));
  const [tasks,setTasks]=useState<MediaTask[]>([]);
  const [operation,setOperation]=useState<MediaOperation>(()=>sceneEntry(project.productionPolicy).operation),[modelId,setModelId]=useState(''),[prompt,setPrompt]=useState(''),[shotId,setShotId]=useState(selectedShot?.id||'');
  const [imageIds,setImageIds]=useState<string[]>([]),[allowUpload,setAllowUpload]=useState(false),[parameters,setParameters]=useState('{}');
  const [wanRole,setWanRole]=useState<WanRole>('first_frame'),[returnLastFrame,setReturnLastFrame]=useState<boolean>();
  const [applyShots,setApplyShots]=useState<Record<string,string>>({});
  const [localPath,setLocalPath]=useState(''),[size,setSize]=useState(''),[durationSeconds,setDurationSeconds]=useState(''),[width,setWidth]=useState(''),[height,setHeight]=useState('');
  const [aspectRatio,setAspectRatio]=useState(''),[resolution,setResolution]=useState(''),[mode,setMode]=useState(''),[imageSize,setImageSize]=useState('');
  const [quality,setQuality]=useState(''),[style,setStyle]=useState(''),[background,setBackground]=useState(''),[outputFormat,setOutputFormat]=useState(''),[countN,setCountN]=useState('');
  const [negativePrompt,setNegativePrompt]=useState(''),[seed,setSeed]=useState('');
  const [generateAudio,setGenerateAudio]=useState<'default'|'true'|'false'>('default');
  const [promptExtend,setPromptExtend]=useState<'default'|'true'|'false'>('default');
  const [watermark,setWatermark]=useState<'default'|'true'|'false'>('default');
  const [first,setFirst]=useState(''),[last,setLast]=useState(''),[videoId,setVideoId]=useState(''),[audioId,setAudioId]=useState('');
  const [batchShots,setBatchShots]=useState<string[]>([]),batchRequest=useRef<{signature:string;id:string}>();
  const [configOpen,setConfigOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [savedRequest,setDshRequest]=useState<MediaAuthorization>();
  const models=mediaModels(catalog,operation),selectedModel=models.find(model=>model.id===modelId);
  const targetShot=project.shots.find(shot=>shot.id===shotId),images=project.assets.filter(asset=>asset.kind==='image'&&(!targetShot||targetShot.assetIds.includes(asset.id)||targetShot.referenceIds.includes(asset.id)));
  const output=mediaOutput(operation),lip=operation==='lip-sync-video',bookends=operation==='first-last-frame-video',compose=operation==='image-compose';
  const needsUpload=bookends||compose||lip,hasReferences=hasImageInputs(operation)||lip;
  const selectedConnection=catalog.connections.find(connection=>connection.id===selectedModel?.connectionId);
  const capabilities=selectedConnection&&selectedModel?getMediaCapabilities({connection:selectedConnection,model:selectedModel}):null;
  const hasParam=(key:string)=>!!capabilities?.parameters.includes(key);
  const wanImages=operation==='image-to-video'&&supportsOrderedImages(capabilities);
  const wanDuration=happyWanDurations(capabilities,selectedModel);
  const defaultReturnLastFrame=selectedModel?.parameters.returnLastFrame===true;
  const durationReady=!wanDuration||(durationSeconds===''?wanDuration.optional:wanDuration.values.includes(Number(durationSeconds))||Number(durationSeconds)===wanDuration.auto);
  const choices=videoChoices(selectedConnection&&selectedModel?{connection:selectedConnection,model:selectedModel}:undefined,operation,
    durationSeconds?Number(durationSeconds):undefined,wanImages?[wanRole]:undefined,generateAudio==='default'?undefined:generateAudio==='true');
  const {ratios:availableAspectRatios,duration:durationRange}=choices;
  useEffect(()=>{if(resolution&&!choices.resolutions.includes(resolution))setResolution('');},[resolution,durationSeconds,operation,modelId]);
  useEffect(()=>{if(mode&&!choices.modes.includes(mode))setMode('');},[mode,generateAudio,operation,modelId,catalog]);
  const countLimit=capabilities?.imageCountMax??(capabilities?.model==='dall-e-3'?1:4);
  const noDuration=durationRange&&(durationRange.max<durationRange.min||durationRange.values?.length===0);
  const matchesShot=(asset:Asset)=>!targetShot||hasShotAsset(project,targetShot,asset.id,asset.kind);
  const videos=project.assets.filter(asset=>asset.kind==='video'&&(!lip||!asset.mime||asset.mime==='video/mp4')&&matchesShot(asset)),audio=project.assets.filter(asset=>asset.kind==='audio'&&(!lip||!asset.mime||asset.mime==='audio/wav')&&matchesShot(asset));
  const imageAssetIds=bookends?[first,last]:imageIds;
  const bookendHint=bookends?bookendImageHint(images.length,!!targetShot):'';
  const selection=mediaImageSelection(capabilities,operation,imageAssetIds,wanRole);
  const uploadTarget=selectedConnection&&selectedModel?mediaUploadDestination({connection:selectedConnection,model:selectedModel}):undefined;
  // Bind both the copy button and the manual fallback to the exact form, including unfinished JSON edits.
  const formSignature=JSON.stringify({
    projectId:project.id,operation,modelId,uploadTarget,defaults:selectedModel?.parameters,shotId,batchShots,
    prompt:lip?t("驱动口型同步"):prompt,imageAssetIds,referenceRoles:selection.referenceRoles,wanRole,allowUpload,videoId,audioId,
    parameters,size,durationSeconds,returnLastFrame,width,height,aspectRatio,resolution,mode,imageSize,quality,style,background,
    outputFormat,countN,negativePrompt,seed,generateAudio,promptExtend,watermark,
  });
  const dshRequest=currentMediaAuthorization(savedRequest,formSignature,project.revision);
  const readyInputs=lip?videos.some(a=>a.id===videoId)&&audio.some(a=>a.id===audioId):!hasImageInputs(operation)||selection.valid&&
    imageAssetIds.every(id=>images.some(asset=>asset.id===id))&&(operation!=='image-to-video'||allowUpload);
  const eligibleIds=new Set(readyInputs?eligibleMediaBatchShots(project,operation,{imageAssetIds,videoAssetId:videoId,audioAssetId:audioId}).map(shot=>shot.id):[]);
  const invalidBatch=batchShots.some(id=>!eligibleIds.has(id));
  const disabled=busy||state.pending,seen=useRef(new Map<string,number>());
  useEffect(()=>{setShotId(selectedShot?.id||'');setImageIds([]);setAllowUpload(false);},[project.id,selectedShot?.id]);
  async function refreshTasks(){const value=await controller.api.call<{tasks:MediaTask[]}>('media.list',{projectId:project.id});setTasks(value.tasks);}
  useEffect(()=>{let active=true,polling=false;setTasks([]);seen.current.clear();setError('');const poll=async()=>{if(polling)return;polling=true;try{const value=await controller.api.call<{tasks:MediaTask[]}>('media.list',{projectId:project.id});if(active){setTasks(value.tasks);for(const task of value.tasks){if(task.applied&&seen.current.get(task.id)!==task.applied.revision&&await controller.refreshMediaProject())seen.current.set(task.id,task.applied.revision);}}}catch(cause){if(active)setError(errorMessage(cause));}finally{polling=false;}};void poll();const timer=setInterval(()=>void poll(),2000);return()=>{active=false;clearInterval(timer);};},[controller,project.id]);
  useEffect(()=>{if(models.some(model=>model.id===modelId))return;const role=mediaOutput(operation),preferred=catalog.roles.find(binding=>binding.role===role)?.modelId;setModelId(models.find(model=>model.id===preferred)?.id||models[0]?.id||'');},[catalog,operation,modelId]);
  useEffect(()=>{setApplyShots({});},[project.id]);
  useEffect(()=>{setWanRole('first_frame');setReturnLastFrame(undefined);},[project.id,operation,modelId]);
  useEffect(()=>{setImageIds([]);setAllowUpload(false);setFirst('');setLast('');setVideoId('');setAudioId('');},[project.id,shotId,operation,modelId,wanRole]);
  useEffect(()=>{setBatchShots([]);batchRequest.current=undefined;},[project.id,operation]);
  useEffect(()=>{
    if(!savedRequest)return;
    if(!dshRequest){setDshRequest(undefined);return;}
    const expiry=setTimeout(()=>setDshRequest(undefined),Math.max(0,dshRequest.expiresAt-Date.now()));
    return ()=>clearTimeout(expiry);
  },[savedRequest,dshRequest]);
  useEffect(()=>{setSize('');setDurationSeconds('');setWidth('');setHeight('');setAspectRatio('');setResolution('');setMode('');setImageSize('');setQuality('');setStyle('');setBackground('');setOutputFormat('');setCountN('');setNegativePrompt('');setSeed('');setGenerateAudio('default');setPromptExtend('default');setWatermark('default');setParameters('{}');},[operation,modelId]);
  async function run(work:()=>Promise<void|boolean>,message:string){setBusy(true);setError('');setNotice('');try{if(await work()===false)return;await refreshTasks();setNotice(message);}catch(cause){setError(errorMessage(cause));}finally{setBusy(false);}}
  async function generate(forDsh=false){await run(async()=>{
    const value=JSON.parse(parameters||'{}');
    if(!value||typeof value!=='object'||Array.isArray(value))throw new Error("生成参数须为 JSON 对象");
    if(!readyInputs)throw new Error("请选择所需参考素材");
    if(invalidBatch)throw new Error("批次包含未关联全部参考素材或未获制作许可的镜头");
    if(forDsh&&(!hasReferences||batchShots.length))return false;
    const scoped=needsUpload||hasReferences&&(batchShots.length>0||forDsh);
    const destination=scoped?uploadTarget:undefined;
    const formParameters:Record<string,string|number|boolean>={
      ...(hasParam('size')&&size?{size}:{}),
      ...(hasParam('imageSize')&&imageSize?{imageSize}:{}),
      ...mediaVideoOptions(capabilities,durationSeconds,returnLastFrame??defaultReturnLastFrame,defaultReturnLastFrame),
      ...(hasParam('width')&&width?{width:Number(width)}:{}),
      ...(hasParam('height')&&height?{height:Number(height)}:{}),
      ...(hasParam('aspectRatio')&&aspectRatio?{aspectRatio}:{}),
      ...(hasParam('resolution')&&resolution?{resolution}:{}),
      ...(hasParam('mode')&&mode?{mode}:{}),
      ...(hasParam('syncMode')&&mode?{syncMode:mode}:{}),
      ...(hasParam('quality')&&quality?{quality}:{}),
      ...(hasParam('style')&&style?{style}:{}),
      ...(hasParam('background')&&background?{background}:{}),
      ...(hasParam('output_format')&&outputFormat?{output_format:outputFormat}:{}),
      ...(hasParam('n')&&countN?{n:Number(countN)}:{}),
      ...(hasParam('negativePrompt')&&negativePrompt.trim()?{negativePrompt:negativePrompt.trim()}:{}),
      ...(hasParam('seed')&&seed!==''?{seed:Number(seed)}:{}),
      ...(hasParam('generateAudio')&&generateAudio!=='default'?{generateAudio:generateAudio==='true'}:{}),
      ...(hasParam('promptExtend')&&promptExtend!=='default'?{promptExtend:promptExtend==='true'}:{}),
      ...(hasParam('promptOptimizer')&&promptExtend!=='default'?{promptOptimizer:promptExtend==='true'}:{}),
      ...(hasParam('watermark')&&watermark!=='default'?{watermark:watermark==='true'}:{}),
    };
    const request={operation,prompt:lip?t("驱动口型同步"):prompt.trim(),modelId,shotId:shotId||undefined,...(destination?{connectionId:destination.connectionId}:{}),
      parameters:{...formParameters,...value},
      ...(hasImageInputs(operation)?{imageAssetIds,allowImageUpload:allowUpload}:{}),
      ...(selection.referenceRoles?{referenceRoles:selection.referenceRoles}:{}),
      ...(lip?{videoAssetId:videoId,audioAssetId:audioId}:{}),
    };
    if(!selectedModel||!selectedConnection)throw new Error('请先在模型中心配置支持该操作的模型');
    validateMediaRequest({model:selectedModel,connection:selectedConnection},{...request,parameters:{...generationDefaults(selectedModel),...request.parameters}});
    if(scoped){
      const names=(lip?[videoId,audioId]:imageAssetIds).map(id=>project.assets.find(asset=>asset.id===id)?.name??id);
      if(!destination)return false;
      const confirmation={assets:names.join(' · '),destination:destination.baseUrl+' · '+destination.model};
      const body=forDsh?t("授权 DSH 将 {assets} 上传到 {destination}。请求只可使用一次，有效期为 5 分钟，请仅发到预期的 DSH 会话。",confirmation)
        :batchShots.length?t("为 {shots} 提交生成，每个镜头都会将 {assets} 上传到 {destination}。",{...confirmation,shots:batchShots.map(id=>project.shots.find(shot=>shot.id===id)?.title??id).join(' · ')})
          :t("将上传 {assets} 到 {destination} 用于本次生成。",confirmation);
      if(!await confirmAction({title:forDsh?t("确认授权 DSH 请求？"):t("确认上传参考素材？"),body,confirmLabel:forDsh?t("授权并准备请求"):t("确认上传并生成")}))return false;
    }
    if(controller.getSnapshot().snapshot?.project?.id!==project.id)return false;
    if(forDsh&&destination){
      const exact={...request,clientRequestId:crypto.randomUUID()};
      const grant=await controller.mediaCommand<MediaConsent>('media.authorize-upload',{...exact,destination});
      if(controller.getSnapshot().snapshot?.project?.id!==project.id)return false;
      const args={action:'generate',projectId:project.id,...exact,uploadConsentId:grant.uploadConsentId,expectedRevision:grant.expectedRevision};
      setDshRequest({signature:formSignature,expectedRevision:grant.expectedRevision,text:t("请用下方 JSON 原样调用 video_media。不要改写参数、重新申请授权或另发生成任务。\n{request}",{request:JSON.stringify(args,null,2)}),expiresAt:grant.expiresAt});
      return false;
    }
    if(batchShots.length){
      const signature=JSON.stringify([request,batchShots]);
      if(batchRequest.current?.signature!==signature)batchRequest.current={signature,id:crypto.randomUUID()};
      const batchId=batchRequest.current.id;
      const items=[];
      for(const shotId of batchShots){
        const item={...request,shotId};
        const grant=destination?await controller.mediaCommand<MediaConsent>('media.authorize-upload',{...item,destination}):undefined;
        if(controller.getSnapshot().snapshot?.project?.id!==project.id)return false;
        items.push({...item,...(grant?{uploadConsentId:grant.uploadConsentId}:{})});
      }
      await controller.mediaCommand('media.batch',{batchId,items});
      batchRequest.current=undefined;
    }else{
      const grant=destination?await controller.mediaCommand<MediaConsent>('media.authorize-upload',{...request,destination}):undefined;
      if(controller.getSnapshot().snapshot?.project?.id!==project.id)return false;
      await controller.mediaCommand('media.generate',{...request,...(grant?{uploadConsentId:grant.uploadConsentId}:{})});
    }
  },"生成任务已保存，可以继续编辑影片。完成后请采用结果。");}

  async function copyDshRequest(){
    if(!dshRequest||Date.now()>=dshRequest.expiresAt){setDshRequest(undefined);return;}
    try{await navigator.clipboard.writeText(dshRequest.text);setNotice("请求已复制。仅粘贴到预期的 DSH 会话。");}
    catch{setDshRequest(current=>current===dshRequest?{...dshRequest,manualCopy:true}:current);}
  }
  const canGenerate=!!selectedModel&&!noDuration&&(lip||!!prompt.trim())&&durationReady&&readyInputs&&!invalidBatch;

  return <section className="vs-media-panel" aria-label={t("素材生成")}>
    <div className="vs-media-heading"><div><h3>{t("模型与素材生成")}</h3><p>{t("生成图片或视频，再将检查通过的结果加入当前工程。")}</p></div><button disabled={disabled} onClick={()=>setConfigOpen(value=>!value)}>{configOpen?t("收起模型中心"):t("配置模型连接")}</button></div>
    {configOpen&&<ModelCenter api={controller.api} mediaOnly={mediaOnly} blocked={disabled}/>}
    {error&&<p className="vs-inline-error" role="alert">{systemMessage(error)}</p>}{notice&&<p className="vs-media-success" role="status">{systemMessage(notice)}</p>}
    <details className="vs-media-advanced"><summary>{t("从本地路径导入视频")}</summary><p className="vs-media-help">{t("填写当前电脑上的视频文件绝对路径。文件将直接复制到工程，适合较大的本地素材。")}</p><label className="vs-field"><span>{t("本地视频文件")}</span><input aria-label={t("本地视频文件路径")} value={localPath} disabled={disabled} onChange={event=>setLocalPath(event.target.value)} placeholder={t("/绝对路径/视频.mp4")}/></label><button disabled={disabled||!localPath.trim()} onClick={()=>void run(async()=>{await controller.mediaCommand('import',{path:localPath.trim()},true);setLocalPath('');},"本地视频已导入，请在镜头属性中安排视频片段。")}>{t("导入本地视频")}</button></details>
    <div className="vs-media-create-grid"><div>
      <div className="vs-field-pair"><label className="vs-field"><span>{t("生成方式")}</span><select aria-label={t("媒体生成方式")} value={operation} disabled={disabled} onChange={event=>setOperation(event.target.value as MediaOperation)}>{Object.entries(operationNames).map(([value,label])=><option key={value} value={value}>{t(label)}</option>)}</select></label><label className="vs-field"><span>{t("使用模型")}</span><select aria-label={t("素材生成模型")} value={modelId} disabled={disabled} onChange={event=>setModelId(event.target.value)}><option value="">{t("选择已配置模型")}</option>{catalog.connections.filter(connection=>models.some(model=>model.connectionId===connection.id)).map(connection=><optgroup key={connection.id} label={connection.name+' · '+t(protocolInfo(connection.protocol).label)}>{models.filter(model=>model.connectionId===connection.id).map(model=><option key={model.id} value={model.id}>{model.name}</option>)}</optgroup>)}</select></label></div>
      {catalogError?<p className="vs-inline-error" role="alert">{systemMessage(catalogError)}</p>:!models.length&&<p className="vs-media-help">{t("尚无支持此操作的模型，请在模型中心添加连接与模型。")}</p>}
      {capabilities&&<p className="vs-media-help">
        <strong>{capabilities.verification.level==='documentation-checked'?t("已对照官方文档"):t("协议契约")}</strong>
        {durationRange&&!noDuration?` · ${durationRange.values?.join('/')??`${durationRange.min}–${durationRange.max}`}s`:''}
        {choices.resolutions.length?` · ${choices.resolutions.join('/')}`:''}
        {capabilities.audio.output==='native'&&(!capabilities.audio.controllable||choices.canEnableAudio)?` · ${t("原生音轨")}`:''}
      </p>}
      {capabilities?.verification.notes.slice(1).map(note=><p key={note} className="vs-media-help">{systemMessage(note)}</p>)}
      {noDuration&&<p className="vs-inline-error" role="alert">{t("没有符合本地上限的时长，请检查模型设置。")}</p>}
      {!lip&&<label className="vs-field"><span>{t("画面描述")}</span><textarea aria-label={t("素材画面描述")} rows={4} value={prompt} disabled={disabled} onChange={event=>setPrompt(event.target.value)} placeholder={t("描述主体、环境、镜头运动、风格与需要保留的细节。")}/></label>}
      <label className="vs-field"><span>{t("采用时用于")}</span><select aria-label={t("生成素材目标镜头")} value={shotId} disabled={disabled} onChange={event=>setShotId(event.target.value)}><option value="">{t("加入素材库，稍后安排")}</option>{project.shots.map(shot=><option key={shot.id} value={shot.id}>{shot.title}</option>)}</select></label>
      {(operation==='image-to-video'||compose)&&<fieldset className="vs-media-images" disabled={disabled}>
        <legend>{t("本次参考图片")}</legend>
        {compose&&capabilities?.references.min===1&&<p className="vs-media-help">{capabilities.references.max===1?t("请选择一张图片进行编辑。"):t("可选一张图片编辑，或选择多张图片融合。")}</p>}
        {wanImages&&<div className="vs-field-pair">
          <label className="vs-field"><span>{t("图片用途")}</span><select value={wanRole} onChange={event=>{setWanRole(event.target.value as WanRole);setAspectRatio('');}}>
            {capabilities?.references.roles.includes('first_frame')&&<option value="first_frame">{t("单首帧")}</option>}
            {happyWan(capabilities)&&capabilities?.references.roles.includes('last_frame')&&<option value="last_frame">{t("单尾帧")}</option>}
            {capabilities?.references.roles.includes('reference')&&<option value="reference">{t("多张参考图")}</option>}
          </select></label>
          {wanRole!=='reference'&&<label className="vs-field"><span>{wanRole==='first_frame'?t("首帧图片"):t("尾帧图片")}</span>
            <select value={imageIds[0]||''} onChange={event=>{setImageIds(event.target.value?[event.target.value]:[]);setAllowUpload(false);}}>
              <option value="">{t("选择图片")}</option>{images.map(asset=><option key={asset.id} value={asset.id}>{asset.name}</option>)}
            </select></label>}
        </div>}
        {wanImages&&wanRole==='reference'&&<p className="vs-media-help">{t("按选择顺序编号，最多 {count} 张。可在画面描述中使用图1、图2、图3。",{count:selection.limit})}</p>}
        {(!wanImages||wanRole==='reference')&&images.map(asset=>{
          const index=imageIds.indexOf(asset.id),checked=index>=0;
          return <label key={asset.id}><input type="checkbox" checked={checked} disabled={!checked&&imageIds.length>=selection.limit} onChange={event=>{
            setImageIds(event.target.checked?[...imageIds,asset.id]:imageIds.filter(id=>id!==asset.id));setAllowUpload(false);
          }}/>{wanImages&&checked&&<strong>{t("图{index}",{index:index+1})}</strong>}{asset.name}</label>;
        })}
        {!images.length&&<p>{t("先导入图片，并绑定到所选镜头；选择“加入素材库”时可从工程图片中选择。")}</p>}
        {!compose&&<label className="vs-media-check"><input type="checkbox" checked={allowUpload} disabled={!selection.valid} onChange={event=>{setAllowUpload(event.target.checked);}}/>{t("允许将以上选中的图片上传到此模型，用于本次生成")}</label>}
      </fieldset>}
      {bookends&&<div className="vs-field-pair">
        <label className="vs-field"><span>{t("首帧图片")}</span><select disabled={disabled} value={first} onChange={event=>setFirst(event.target.value)}><option value="">{t("选择图片")}</option>{images.filter(asset=>asset.id!==last).map(asset=><option key={asset.id} value={asset.id}>{asset.name}</option>)}</select></label>
        <label className="vs-field"><span>{t("尾帧图片")}</span><select disabled={disabled} value={last} onChange={event=>setLast(event.target.value)}><option value="">{t("选择图片")}</option>{images.filter(asset=>asset.id!==first).map(asset=><option key={asset.id} value={asset.id}>{asset.name}</option>)}</select></label>
      </div>}
      {bookendHint&&<p className="vs-media-help" role="status">{bookendHint}</p>}
      {lip&&<p className="vs-media-help">{t("请选择 MP4 视频和 WAV 配音，合计不超过 32 MiB。")}</p>}
      {lip&&<div className="vs-field-pair">
        <label className="vs-field"><span>{t("源视频 MP4")}</span><select disabled={disabled} value={videoId} onChange={event=>setVideoId(event.target.value)}><option value="">{t("选择素材")}</option>{videos.map(asset=><option key={asset.id} value={asset.id}>{asset.name}</option>)}</select></label>
        <label className="vs-field"><span>{t("配音 WAV")}</span><select disabled={disabled} value={audioId} onChange={event=>setAudioId(event.target.value)}><option value="">{t("选择素材")}</option>{audio.map(asset=><option key={asset.id} value={asset.id}>{asset.name}</option>)}</select></label>
      </div>}
      {project.shots.length>1&&<details className="vs-media-advanced"><summary>{t("批量生成镜头")}</summary>
        {hasReferences&&<p className="vs-media-help">{t("批次使用同一组参考素材。选择已关联全部参考素材且获制作许可的镜头，每批最多 8 镜。")} </p>}
        <fieldset className="vs-media-images" disabled={disabled}>{project.shots.map(shot=>{const checked=batchShots.includes(shot.id);return <label key={shot.id}><input type="checkbox" checked={checked} disabled={!checked&&(!eligibleIds.has(shot.id)||batchShots.length>=8)} onChange={event=>setBatchShots(value=>event.target.checked?[...value,shot.id]:value.filter(id=>id!==shot.id))}/>{shot.title}</label>;})}</fieldset>
        {invalidBatch&&<p className="vs-inline-error">{t("批次包含未关联全部参考素材或未获制作许可的镜头")}</p>}
      </details>}
      {output==='image'?<div className="vs-field-pair">
        {hasParam('size')&&<label className="vs-field"><span>{t("图片尺寸（可留空使用默认值）")}</span><input aria-label={t("生成图片尺寸")} list={capabilities?.sizes?.length?'vs-image-sizes':undefined} placeholder={String(selectedModel?.parameters.size||t("例如 1024x1024"))} value={size} disabled={disabled} onChange={event=>setSize(event.target.value)}/>{capabilities?.sizes?.length?<datalist id="vs-image-sizes">{capabilities.sizes.map(v=><option key={v} value={v}/>)}</datalist>:null}</label>}
        {hasParam('aspectRatio')&&availableAspectRatios.length>0&&<label className="vs-field"><span>{t("画面比例（可留空）")}</span><select aria-label={t("生成画面比例")} value={aspectRatio} disabled={disabled} onChange={event=>setAspectRatio(event.target.value)}><option value="">{t("服务默认")}</option>{availableAspectRatios.map(v=><option key={v} value={v}>{v}</option>)}</select></label>}
        {hasParam('imageSize')&&capabilities?.imageSizes?.length?<label className="vs-field"><span>{t("尺寸档位（可留空）")}</span><input aria-label={t("生成尺寸档位")} list="vs-gemini-image-sizes" value={imageSize} disabled={disabled} placeholder={capabilities.imageSizes.join(" / ")} onChange={event=>setImageSize(event.target.value)}/><datalist id="vs-gemini-image-sizes">{capabilities.imageSizes.map(v=><option key={v} value={v}/>)}</datalist></label>:null}
        {hasParam('quality')&&<label className="vs-field"><span>{t("画质（可留空）")}</span><input aria-label={t("生成画质")} value={quality} disabled={disabled} placeholder={capabilities?.model==='dall-e-3'?'standard / hd':'auto / high / medium / low'} onChange={event=>setQuality(event.target.value)}/></label>}
        {hasParam('output_format')&&<label className="vs-field"><span>{t("输出格式（可留空）")}</span><select aria-label={t("输出图片格式")} value={outputFormat} disabled={disabled} onChange={event=>setOutputFormat(event.target.value)}><option value="">{t("服务默认")}</option><option value="png">PNG</option><option value="jpeg">JPEG</option>{capabilities?.protocol!=='volc-image'&&<option value="webp">WebP</option>}</select></label>}
        {hasParam('background')&&<label className="vs-field"><span>{t("背景（可留空）")}</span><select aria-label={t("生成背景")} value={background} disabled={disabled} onChange={event=>setBackground(event.target.value)}><option value="">{t("服务默认")}</option><option value="auto">auto</option><option value="opaque">opaque</option><option value="transparent">transparent</option></select></label>}
        {hasParam('style')&&<label className="vs-field"><span>{t("风格（可留空）")}</span><select aria-label={t("生成风格")} value={style} disabled={disabled} onChange={event=>setStyle(event.target.value)}><option value="">{t("服务默认")}</option><option value="vivid">vivid</option><option value="natural">natural</option></select></label>}
        {hasParam('n')&&<label className="vs-field"><span>{t("生成数量（1–{count}）",{count:countLimit})}</span><input aria-label={t("生成图片数量")} type="number" min="1" max={countLimit} value={countN} disabled={disabled} placeholder="1" onChange={event=>setCountN(event.target.value)}/></label>}
      </div>:<>
        <div className="vs-field-pair">
          {wanDuration?<label className="vs-field"><span>{t("生成视频时长")}</span>
            <select value={durationSeconds} disabled={disabled} onChange={event=>{setDurationSeconds(event.target.value);}}>
              <option value="" disabled={!wanDuration.optional}>{!wanDuration.optional?t("请选择时长"):wanDuration.preset===undefined||wanDuration.preset===wanDuration.auto?t("智能时长（留空使用服务默认）"):`${t("服务默认")} · ${wanDuration.preset}s`}</option>
              {wanDuration.auto!==undefined&&wanDuration.preset!==undefined&&wanDuration.preset!==wanDuration.auto&&<option value={wanDuration.auto}>{t("智能时长")}</option>}
              {wanDuration.values.map(value=><option key={value} value={value}>{value}s</option>)}
            </select>
          </label>:hasParam('durationSeconds')&&durationRange&&!noDuration&&<label className="vs-field"><span>{t("生成时长（秒，可留空）")}</span>{durationRange.values?<select aria-label={t("生成视频时长")} value={durationSeconds} disabled={disabled} onChange={event=>setDurationSeconds(event.target.value)}><option value="">{t("服务默认")}</option>{durationRange.values.map(v=><option key={v} value={v}>{v}s</option>)}</select>:<input aria-label={t("生成视频时长")} type="number" min={durationRange.min} max={durationRange.max} step={durationRange.integer?'1':'0.1'} value={durationSeconds} disabled={disabled} onChange={event=>setDurationSeconds(event.target.value)} placeholder={String(selectedModel?.parameters.durationSeconds||t("服务默认"))}/>}</label>}
          {hasParam('aspectRatio')&&availableAspectRatios.length>0&&<label className="vs-field"><span>{t("画面比例（可留空）")}</span><select aria-label={t("生成画面比例")} value={aspectRatio} disabled={disabled} onChange={event=>setAspectRatio(event.target.value)}><option value="">{t("服务默认")}</option>{availableAspectRatios.map(v=><option key={v} value={v}>{v}</option>)}</select></label>}
          {hasParam('resolution')&&choices.resolutions.length?<label className="vs-field"><span>{t("分辨率（可留空）")}</span><select aria-label={t("生成视频分辨率")} value={resolution} disabled={disabled} onChange={event=>setResolution(event.target.value)}><option value="">{t("服务默认")}</option>{choices.resolutions.map(v=><option key={v} value={v}>{v}</option>)}</select></label>:null}
          {(hasParam('mode')||hasParam('syncMode'))&&choices.modes.length?<label className="vs-field"><span>{t("生成模式（可留空）")}</span><select aria-label={t("生成模式")} value={mode} disabled={disabled} onChange={event=>setMode(event.target.value)}><option value="">{t("服务默认")}</option>{choices.modes.map(v=><option key={v} value={v}>{v}</option>)}</select></label>:null}
        </div>
        {(hasParam('width')||hasParam('height'))&&<div className="vs-field-pair"><label className="vs-field"><span>{t("视频宽度（可留空）")}</span><input aria-label={t("生成视频宽度")} type="number" min="1" max={Number(selectedModel?.parameters.maxWidth||8192)} value={width} disabled={disabled} onChange={event=>setWidth(event.target.value)}/></label><label className="vs-field"><span>{t("视频高度（可留空）")}</span><input aria-label={t("生成视频高度")} type="number" min="1" max={Number(selectedModel?.parameters.maxHeight||8192)} value={height} disabled={disabled} onChange={event=>setHeight(event.target.value)}/></label></div>}
        {(hasParam('generateAudio')||hasParam('promptExtend')||hasParam('promptOptimizer')||hasParam('watermark')||hasParam('returnLastFrame'))&&<div className="vs-field-pair">
          {hasParam('generateAudio')&&<label className="vs-field"><span>{t("原生音频")}</span><select aria-label={t("原生音频开关")} value={generateAudio} disabled={disabled} onChange={event=>setGenerateAudio(event.target.value as 'default'|'true'|'false')}><option value="default">{t("服务默认")}</option>{choices.canEnableAudio&&<option value="true">{t("开启")}</option>}<option value="false">{t("关闭")}</option></select></label>}
          {(hasParam('promptExtend')||hasParam('promptOptimizer'))&&<label className="vs-field"><span>{hasParam('promptOptimizer')?t("提示词优化"):t("提示词增强")}</span><select aria-label={t("提示词增强开关")} value={promptExtend} disabled={disabled} onChange={event=>setPromptExtend(event.target.value as 'default'|'true'|'false')}><option value="default">{t("服务默认")}</option><option value="true">{t("开启")}</option><option value="false">{t("关闭")}</option></select></label>}
          {hasParam('watermark')&&<label className="vs-field"><span>{t("服务商水印")}</span><select aria-label={t("水印开关")} value={watermark} disabled={disabled} onChange={event=>setWatermark(event.target.value as 'default'|'true'|'false')}><option value="default">{t("服务默认")}</option><option value="true">{t("开启")}</option><option value="false">{t("关闭")}</option></select></label>}
          {hasParam('returnLastFrame')&&<label className="vs-media-check"><input type="checkbox" checked={returnLastFrame??defaultReturnLastFrame} disabled={disabled} onChange={event=>{setReturnLastFrame(event.target.checked);}}/>{t("返回末帧图片")}</label>}
        </div>}
      </>}
      {!lip&&(hasParam('negativePrompt')||hasParam('seed'))&&<div className="vs-field-pair">
        {hasParam('negativePrompt')&&<label className="vs-field"><span>{t("负向提示（可留空）")}</span><input aria-label={t("负向提示")} value={negativePrompt} disabled={disabled} onChange={event=>setNegativePrompt(event.target.value)} placeholder={t("不想出现的画面元素")}/></label>}
        {hasParam('seed')&&<label className="vs-field"><span>{t("随机种子（可留空）")}</span><input aria-label={t("随机种子")} type="number" step="1" value={seed} disabled={disabled} onChange={event=>setSeed(event.target.value)}/></label>}
      </div>}
      <details className="vs-media-advanced"><summary>{t("本次生成参数")}</summary><label className="vs-field"><span>{t("覆盖模型默认参数（JSON 对象）")}</span><textarea aria-label={t("本次素材生成参数")} rows={4} spellCheck={false} value={parameters} disabled={disabled} onChange={event=>setParameters(event.target.value)}/><small>{selectedModel?t("当前默认参数：{value}", {value: JSON.stringify(selectedModel.parameters)}):t("先选择模型。")} {t(" 参数由适配器校验。")}</small></label></details>
      <div className="vs-media-actions"><button className="vs-primary" disabled={disabled||!canGenerate} onClick={()=>void generate()}>{busy?t("正在提交…"):t("开始生成素材")}</button>
        {hasReferences&&!batchShots.length&&<button type="button" disabled={disabled||!canGenerate} onClick={()=>void generate(true)}>{t("为 DSH 准备请求")}</button>}
      </div>
      {dshRequest&&<div className="vs-media-advanced"><p className="vs-media-help">{t("授权请求有效期为 5 分钟，只可使用一次。请仅分享给预期的 DSH 会话。")} </p><div className="vs-media-actions"><button type="button" onClick={()=>void copyDshRequest()}>{t("复制已授权请求")}</button><button type="button" onClick={()=>setDshRequest(undefined)}>{t("关闭")}</button></div>{dshRequest.manualCopy&&<textarea aria-label={t("复制已授权请求")} readOnly rows={5} value={dshRequest.text} onFocus={event=>event.target.select()}/>}</div>}
    </div><div className="vs-media-task-list"><div className="vs-media-heading"><h4>{t("生成任务")}</h4><button disabled={disabled} onClick={()=>void run(refreshTasks,"任务状态已刷新。")}>{t("刷新")}</button></div>{!tasks.length?<p className="vs-media-help">{t("此工程还没有素材生成任务。")}</p>:tasks.map(task=>{const cancellation=taskCancellation(task),inProgress=['pending','submitting','queued','running','downloading','validating','applying'].includes(task.phase);
      const {chooseShot,applyShot,effectiveShotId,target,deletedShot,replacing}=mediaApplyTarget(task,applyShots[task.id]||'',project);
      const resumable=canResumeMediaTask(task);
      const candidateSummary=mediaCandidateSummary(task);
      return <article className="vs-media-task" key={task.id} data-media-task-id={task.id}>
      <div className="vs-media-task-title"><strong>{t(operationNames[task.operation])} · {t(phaseNames[task.phase])}</strong><span>{task.observation==='paused'&&resumable?t("已停止等待"):mediaProgressLabel(task)}</span></div>
      {inProgress&&task.observation==='active'&&<progress aria-label={t(phaseNames[task.phase])} max={1} value={task.progress>0?task.progress:undefined}/>}
      <p>{task.prompt}</p><small>{task.model.name} · {formatDate(task.createdAt)} · {mediaUsageLabel(task)}</small><p>{systemMessage(task.message)}</p>{task.error&&<p className="vs-inline-error">{systemMessage(task.error)}</p>}
      {candidateSummary&&<p className="vs-media-help">{candidateSummary}</p>}
      {task.observation==='paused'&&resumable&&<p className="vs-media-help">{t("停止等待不会确认云端取消。恢复后查询原任务。")}</p>}
      {task.phase==='unknown'&&!resumable&&<p className="vs-media-help">{t("未收到远端任务编号，此模型无法按请求编号查询。请先核对服务商记录，避免重复计费。")}</p>}
      {task.phase==='ready'&&task.startRevision!==project.revision&&<p className="vs-media-help">{t("生成后工程已更新。采用会基于当前已保存版本重新检查目标镜头。")}</p>}
      {target&&!chooseShot&&<p className="vs-media-help">{t("采用到镜头")} · <strong>{target.title||effectiveShotId}</strong></p>}
      {deletedShot&&!chooseShot&&<p className="vs-inline-error">{t("生成目标镜头已删除，已有产物会保留")} · {effectiveShotId}</p>}
      {chooseShot&&<label className="vs-field"><span>{t("采用到镜头")}</span>
        <select value={applyShot} disabled={disabled} onChange={event=>{const id=event.target.value;setApplyShots(current=>({...current,[task.id]:id}));}}>
          <option value="">{t("加入素材库，稍后安排")}</option>
          {deletedShot&&<option value={applyShot} disabled>{t("生成目标镜头已删除，已有产物会保留")}</option>}
          {project.shots.map(shot=><option key={shot.id} value={shot.id}>{shot.title}</option>)}
        </select>
      </label>}
      {replacing&&<p className="vs-media-help">{t("采用后将替换此镜头的主视频。")}</p>}
      <div className="vs-media-actions">
        {task.phase==='ready'&&<button disabled={disabled||deletedShot} onClick={()=>void run(async()=>{
          const payload=mediaApplyPayload(task,applyShot);
          if(payload.confirmLegacyPolicy&&!await confirmAction({title:t("确认采用旧候选？"),body:t("这是升级前的候选，没有制作许可快照。确认已审看该素材，并按本工程当前模式采用？本操作不会重新生成。"),confirmLabel:t("采用结果")}))return false;
          if(controller.getSnapshot().snapshot?.project?.id!==project.id)return false;
          await controller.mediaCommand('media.apply',payload,true);
        },effectiveShotId?"结果已采用，已更新素材和镜头。":"结果已加入素材库。")}>{t("采用结果")}</button>}
        {resumable&&<button disabled={disabled} onClick={()=>void run(async()=>{await controller.mediaCommand('media.retry',{taskId:task.id});},"已恢复查询或结果获取。")}>{t("恢复／重试获取")}</button>}
        {inProgress&&task.observation==='active'&&<button disabled={disabled} onClick={()=>void run(async()=>{await controller.mediaCommand('media.pause',{taskId:task.id});},"已停止等待；云端状态仍保留。")}>{t("停止等待")}</button>}{cancellation&&<button disabled={disabled} onClick={()=>void run(async()=>{await controller.mediaCommand('media.cancel',{taskId:task.id});},"已处理取消请求，请查看任务状态。")}>{cancellation==='local'?t("取消待提交任务"):t("请求远端取消")}</button>}</div>
      {task.applied&&<small>{t("已加入 {count} 项素材 · 工程 v{revision}",{count:task.applied.assetIds.length,revision:task.applied.revision})}</small>}
    </article>;})}</div></div>
  </section>;
}

export function VideoClipEditor({controller,project,shot,assetUrl}:{controller:StudioController;project:VideoProject;shot:Shot;assetUrl:(asset:Asset)=>string}){
  useLocale();
  const clip=project.videoClips?.find(value=>value.shotId===shot.id),videos=project.assets.filter(asset=>asset.kind==='video');
  const [assetId,setAssetId]=useState(clip?.assetId||''),[trimStart,setTrimStart]=useState(clip?.trimStart||0),[trimEnd,setTrimEnd]=useState(clip?.trimEnd?.toString()||'');
  const [speed,setSpeed]=useState(clip?.speed||1),[fit,setFit]=useState<VideoClip['fit']>(clip?.fit||'cover'),[audio,setAudio]=useState<'mute'|'keep'>(clip?.audio==='keep'?'keep':'mute'),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const asset=videos.find(value=>value.id===assetId),state=useSyncExternalStore(controller.subscribe,controller.getSnapshot,controller.getSnapshot);
  useEffect(()=>{setAssetId(clip?.assetId||'');setTrimStart(clip?.trimStart||0);setTrimEnd(clip?.trimEnd?.toString()||'');setSpeed(clip?.speed||1);setFit(clip?.fit||'cover');setAudio(clip?.audio==='keep'?'keep':'mute');setError('');},[shot.id,clip?.id,clip?.assetId,clip?.trimStart,clip?.trimEnd,clip?.speed,clip?.fit,clip?.audio]);
  async function run(endpoint:string,payload:Record<string,unknown>){setBusy(true);setError('');try{await controller.mediaCommand(endpoint,payload,true);}catch(cause){setError(errorMessage(cause));}finally{setBusy(false);}}
  const disabled=busy||state.pending;
  return <details className="vs-video-clip" open={!!clip}><summary>{t("视频片段")}{clip?t(" · 已绑定"):''}</summary><fieldset disabled={disabled}>
    <label className="vs-field"><span>{t("镜头主视频")}</span><select aria-label={t("镜头主视频")} value={assetId} onChange={event=>setAssetId(event.target.value)}><option value="">{t("选择视频素材")}</option>{videos.map(value=><option key={value.id} value={value.id}>{value.name}</option>)}</select></label>
    {asset&&<><video className="vs-property-video" controls preload="metadata" src={assetUrl(asset)}/><small>{t("{width} × {height} · {duration} 秒",{width:asset.width,height:asset.height,duration:asset.duration?.toFixed(2)})}{asset.hasAudio?t(" · 含原声"):''}</small></>}
    <div className="vs-field-pair"><label className="vs-field"><span>{t("裁入（秒）")}</span><input aria-label={t("视频裁入")} type="number" min="0" step="0.01" value={trimStart} onChange={event=>setTrimStart(Number(event.target.value))}/></label><label className="vs-field"><span>{t("裁出（秒，留空到末尾）")}</span><input aria-label={t("视频裁出")} type="number" min="0" step="0.01" value={trimEnd} onChange={event=>setTrimEnd(event.target.value)}/></label></div>
    <div className="vs-field-pair"><label className="vs-field"><span>{t("播放速度")}</span><input aria-label={t("视频播放速度")} type="number" min="0.1" max="8" step="0.1" value={speed} onChange={event=>setSpeed(Number(event.target.value))}/></label><label className="vs-field"><span>{t("画面适应")}</span><select aria-label={t("视频画面适应")} value={fit} onChange={event=>setFit(event.target.value as VideoClip['fit'])}><option value="cover">{t("填满画面")}</option><option value="contain">{t("完整展示")}</option></select></label></div>
    <label className="vs-field"><span>{t("视频原声")}</span><select aria-label={t("视频原声")} value={audio} onChange={event=>setAudio(event.target.value as 'mute'|'keep')}><option value="mute">{t("静音")}</option><option value="keep" disabled={!asset?.hasAudio}>{t("保留原声")}</option></select></label>
    <div className="vs-media-actions"><button disabled={!assetId} onClick={()=>void run('video.clip.save',{clip:{...(clip?{id:clip.id}:{}),shotId:shot.id,assetId,trimStart,...(trimEnd!==''?{trimEnd:Number(trimEnd)}:{}),speed,fit,audio}})}>{t("保存视频片段")}</button>{clip&&<><button disabled={!project.assets.find(value=>value.id===clip.assetId)?.hasAudio} onClick={()=>void run('video.clip.extract',{clipId:clip.id})}>{t("提取原声为音轨")}</button><button onClick={()=>void run('video.clip.remove',{clipId:clip.id})}>{t("移除片段")}</button></>}</div>
    {error&&<p className="vs-inline-error" role="alert">{systemMessage(error)}</p>}<p className="vs-media-help">{t("每个镜头使用一段主视频。请确保片段能覆盖整个镜头，导出时不会自动冻结末帧补齐。")}</p>
  </fieldset></details>;
}
