import type {DirectorShot} from '../director/contracts.ts';
import {requiresNativeAudio} from '../director/index.ts';
import type {ResolvedModel} from '../models/contracts.ts';
import {getMediaCapabilities,isDashScopeHappyWan,validateMediaRequest} from '../models/capabilities.ts';
import {aspectChoices,generationDefaults} from '../models/media-options.ts';
import type {MediaRequest} from '../jobs/contracts.ts';
import type {VideoProject} from '../shared/types.ts';
import type {WorkflowRequest} from './contracts.ts';

type Input=Pick<MediaRequest,'operation'|'imageAssetIds'|'referenceRoles'|'requiresAudio'|'allowImageUpload'|'modelId'|'connectionId'|'parameters'>;

/** Resolve the entire batch before any visual request spends a task slot. */
export function workflowVideoInput(project:VideoProject,direction:DirectorShot,request:WorkflowRequest,model?:ResolvedModel):Input{
  const shot=project.shots.find(item=>item.id===direction.shotId);
  if(!shot)throw new Error('生成目标镜头已删除，已有产物会保留');
  const attached=new Set([...shot.assetIds,...shot.referenceIds]);
  const references=direction.references;
  const ids=references.length?references.map(r=>r.assetId):(request.imageAssetIds??[]).filter(id=>attached.has(id));
  if(ids.some(id=>!attached.has(id)||!request.imageAssetIds?.includes(id)))throw new Error('导演不能自行增加本轮未授权的上传参考：'+shot.id);
  if(ids.length&&!request.allowImageUpload)throw new Error('图生视频需要选择图片并明确允许本次上传');
  const happy=model?.connection.protocol==='dashscope-video'&&isDashScopeHappyWan(model.model.model);
  const generic=model&&getMediaCapabilities(model).references.roles.includes('reference');
  const roles=references.map(({purpose})=>{
    if(purpose==='first_frame'||purpose==='last_frame')return purpose;
    if(generic)return 'reference';
    if(purpose==='identity')return 'character';
    if(purpose==='world_layout'||purpose==='blocking')return 'layout';
    return purpose==='style'?'style':'reference';
  });
  if(generic&&!roles.length&&ids.length>1)roles.push(...ids.map(()=> 'reference' as const));
  if(roles.length===2&&roles[0]==='first_frame'&&roles[1]==='last_frame')
    throw new Error('首尾帧组合需要逐次确认上传，请在模型与素材生成中选择首尾帧生成视频');
  const input:Input={operation:ids.length?'image-to-video':'text-to-video',imageAssetIds:ids,allowImageUpload:request.allowImageUpload,
    ...(roles.length?{referenceRoles:roles}:{}),requiresAudio:requiresNativeAudio(direction)};
  if(!model)return input;
  input.modelId=model.model.id;input.connectionId=model.connection.id;
  const cap=getMediaCapabilities(model),defaults=generationDefaults(model.model);
  if(cap.verification.modelRecognized||cap.protocol==='video-gateway'){
    const {fps,width,height}=project.target;
    const durationSeconds=shot.durationFrames*fps.den/fps.num;
    const parameters:NonNullable<Input['parameters']>={};
    if(cap.parameters.includes('durationSeconds')){
      if(cap.duration?.integer&&!Number.isInteger(durationSeconds))throw new Error(`镜头 ${shot.id} 需要整秒时长，请先按模型允许的时长分段`);
      parameters.durationSeconds=durationSeconds;
    }
    const hasPixels=defaults.width!==undefined||defaults.height!==undefined;
    if(cap.protocol==='video-gateway'){
      if(!hasPixels&&defaults.aspectRatio===undefined)Object.assign(parameters,{width,height});
      if(defaults.fps===undefined)parameters.fps=fps.num/fps.den;
    }else if(defaults.aspectRatio===undefined&&!hasPixels){
      const ratios=aspectChoices(cap,input.operation,roles);
      const ratio=ratios.find(value=>{const [w,h]=value.split(':').map(Number);return w&&h&&width*h===height*w;});
      if(cap.parameters.includes('width')&&cap.parameters.includes('height')&&cap.sizes?.includes(`${width}x${height}`)){
        Object.assign(parameters,{width,height});
      }else if(ratios.includes('adaptive')&&(!ratio||happy&&ids.length))parameters.aspectRatio='adaptive';
      else if(ratio)parameters.aspectRatio=ratio;
    }
    if(defaults.resolution===undefined&&cap.parameters.includes('resolution')){
      const edge=Math.min(width,height);
      const resolution=cap.resolutions?.find(value=>value.toLowerCase()===(edge===2160?'4k':edge+'p'));
      if(resolution)parameters.resolution=resolution;
    }
    if(cap.audio.controllable&&cap.parameters.includes('generateAudio')){
      if(direction.audioStrategy!=='native')parameters.generateAudio=false;
      else if(defaults.generateAudio===undefined)parameters.generateAudio=true;
    }
    input.parameters=parameters;
  }
  try{validateMediaRequest(model,{...input,parameters:{...defaults,...input.parameters}});}
  catch(error){throw new Error(`镜头 ${shot.id}（${cap.model}）${error instanceof Error?error.message:String(error)}`);}
  return input;
}
