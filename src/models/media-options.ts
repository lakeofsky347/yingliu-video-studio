import {hasImageInputs,type MediaOperation,type MediaTask} from '../jobs/contracts.ts';
import type {ModelDefinition,ResolvedModel} from './contracts.ts';
import {getMediaCapabilities,isKlingOmni,seedanceAdaptiveOnly,validateMediaRequest,type MediaCapabilities} from './capabilities.ts';

export function generationDefaults(model:ModelDefinition):ModelDefinition['parameters']{
  return Object.fromEntries(Object.entries(model.parameters).filter(([key])=>!['maxDurationSeconds','maxWidth','maxHeight','maxFps','supportsCancel'].includes(key)));
}

export function supportsOrderedImages(cap:MediaCapabilities|null){
  return !!cap&&cap.references.roles.includes('reference')&&cap.references.roles.includes('first_frame');
}

export function aspectChoices(cap:MediaCapabilities|null,operation:MediaOperation,roles?:readonly string[]){
  if(!cap?.parameters.includes('aspectRatio'))return [];
  if(hasImageInputs(operation)){
    if(cap.protocol==='kling-video'&&!isKlingOmni(cap.model))return [];
    if(cap.protocol==='volc-video'&&seedanceAdaptiveOnly(cap.model)&&roles?.[0]!=='reference')return ['adaptive'];
  }
  return cap.aspectRatios??[];
}

export type SegmentOperation='text-to-video'|'image-to-video'|'first-last-frame-video';
/** Synthetic IDs only. Probe the same validator used for real submissions, without files or credentials. */
function operationProbe(cap:MediaCapabilities,operation:MediaOperation){
  if(operation==='first-last-frame-video')return {operation,imageAssetIds:['first','last'],referenceRoles:['first_frame','last_frame']};
  if(operation==='image-to-video')return {operation,imageAssetIds:['image'],referenceRoles:[cap.references.defaultRole]};
  if(operation==='lip-sync-video')return {operation,videoAssetId:'video',audioAssetId:'audio'};
  return {operation};
}

export function segmentDurations(model:ResolvedModel,operation:SegmentOperation,upper:number){
  const cap=getMediaCapabilities(model),defaults=generationDefaults(model.model);
  if(!cap.operations.includes(operation))throw new Error('所选模型/协议不支持此生成操作：'+operation);
  if(!cap.parameters.includes('durationSeconds')||!cap.duration)throw new Error('所选模型不支持指定生成时长');
  const probe=operationProbe(cap,operation);
  const values:number[]=[];let reason='';
  for(let seconds=2;seconds<=Math.min(upper,45);seconds++){
    try{validateMediaRequest(model,{...probe,parameters:{...defaults,durationSeconds:seconds}});values.push(seconds);}
    catch(error){reason=error instanceof Error?error.message:String(error);}
  }
  if(!values.length)throw new Error('当前模型及上限没有可用的整秒时长。'+reason);
  return values;
}

/** Exclude combinations that the selected operation would reject, including local limits. */
export function videoChoices(resolved:ResolvedModel|undefined,operation:MediaOperation,seconds?:number,roles?:readonly string[],generateAudio?:boolean){
  if(!resolved)return {ratios:[],resolutions:[],modes:[],duration:undefined,canEnableAudio:false};
  const cap=getMediaCapabilities(resolved),probe=operationProbe(cap,operation);
  if(operation==='image-to-video'&&roles?.length)probe.referenceRoles=[roles[0]];
  const accepts=(parameters:ModelDefinition['parameters'])=>{
    try{validateMediaRequest(resolved,{...probe,parameters});return true;}catch{return false;}
  };
  const ratios=aspectChoices(cap,operation,roles);
  const d=cap.duration;
  const configured=resolved.model.parameters.maxDurationSeconds??120;
  const upper=typeof configured==='number'&&Number.isFinite(configured)?Math.min(d?.max??120,configured,120):0;
  const duration=d&&cap.parameters.includes('durationSeconds')?{...d,max:d.integer?Math.floor(upper):upper}:undefined;
  if(duration?.values)duration.values=duration.values.filter(durationSeconds=>durationSeconds<=upper&&accepts({durationSeconds}));
  if(duration?.integer&&!duration.values){
    while(duration.max>=duration.min&&!accepts({durationSeconds:duration.max}))duration.max--;
  }
  const selected=seconds??resolved.model.parameters.durationSeconds;
  const timing:ModelDefinition['parameters']=typeof selected==='number'&&accepts({durationSeconds:selected})?{durationSeconds:selected}:{};
  const resolutions=(cap.resolutions??[]).filter(resolution=>accepts({...timing,resolution}));
  const canEnableAudio=cap.audio.controllable&&accepts({...(cap.duration?{durationSeconds:cap.duration.min}:{}),generateAudio:true});
  const withAudio=canEnableAudio&&(generateAudio??resolved.model.parameters.generateAudio)===true;
  const modes=(cap.modes??[]).filter(mode=>accepts(operation==='lip-sync-video'?{syncMode:mode}:withAudio?{mode,generateAudio:true}:{mode}));
  return {ratios,resolutions,modes,duration,canEnableAudio};
}

export function taskCancellation(task:Pick<MediaTask,'phase'|'remoteJobId'|'remoteStatus'|'connection'|'model'>){
  if(task.phase==='pending'&&!task.remoteJobId)return 'local';
  if(!task.remoteJobId||!['queued','running','unknown','submitting'].includes(task.phase)||
    task.model.parameters.supportsCancel===false||['succeeded','failed','cancelled'].includes(task.remoteStatus??''))return;
  if(['video-gateway','replicate-lipsync','volc-video'].includes(task.connection.protocol))return 'remote';
}
