import type { ModelProtocol, ResolvedModel } from './contracts.ts';
import { hasImageInputs,mediaOutput,type MediaOperation } from '../jobs/contracts.ts';

export type MediaReferenceRole = 'reference' | 'first_frame' | 'last_frame' | 'character' | 'style' | 'layout';
export interface MediaReferenceInput { type:'image'|'video'|'audio'; dataUrl?:string; role?:string }
export interface MediaCapabilityRequest {
  operation:MediaOperation;
  /** Effective parameters after merging model defaults; never silently filter request parameters. */
  parameters?:Record<string,string|number|boolean>;
  imageAssetIds?:readonly string[];
  inputs?:readonly MediaReferenceInput[];
  referenceRoles?:readonly string[];
  videoAssetId?:string;audioAssetId?:string;
  /** A requirement, not a provider toggle. Unknown native audio support fails closed. */
  requiresAudio?:boolean;
}
export interface MediaCapabilities {
  protocol:ModelProtocol; model:string; operations:MediaOperation[];
  references:{max:number;roles:MediaReferenceRole[];defaultRole:MediaReferenceRole};
  parameters:string[];
  duration?:{integer:boolean;min:number;max:number;values?:number[]};
  aspectRatios?:string[];
  sizes?:string[];
  audio:{input:boolean;output:'unknown'|'native';controllable:false};
  verification:{level:'adapter-contract'|'documentation-checked';modelRecognized:boolean;realProviderTested:false;checkedAt:string;sources:string[];notes:string[]};
  recovery:{lookupByClientRequestId:boolean;automaticResubmit:false};
}
export class MediaCapabilityError extends Error {
  readonly code='UNSUPPORTED_MEDIA_CAPABILITY';
  readonly submissionUncertain=false;
  constructor(message:string){super(message);this.name='MediaCapabilityError';}
}
const IMAGE_PARAMETERS=['size','quality','style','response_format','background','output_format','n'];
const VIDEO_PARAMETERS=['durationSeconds','width','height','fps','aspectRatio','seed','negativePrompt'];
const OPENAI_DOC='https://developers.openai.com/api/reference/resources/videos/methods/create';
const OPENAI_IMAGE_DOC='https://developers.openai.com/api/reference/resources/images/methods/create';
const KLING_DOC='https://app.klingai.com/cn/dev/document-api/apiReference/model/textToVideo';
const MINIMAX_DOC='https://platform.minimax.io/docs/api-reference/video-generation-t2v';
const VOLC_DOC='https://docs.volcengine.com/docs/ark/video-generation-tutorial?lang=en&redirect=1';
const WAN_DOC='https://help.aliyun.com/en/model-studio/legacy-wan-text-to-video-api-reference';
const WAN_T2V_DOC='https://help.aliyun.com/en/model-studio/text-to-video-api-reference';
const WAN_I2V_DOC='https://help.aliyun.com/en/model-studio/image-to-video-api-reference';
const VEO_DOC='https://ai.google.dev/gemini-api/docs/veo';
const GEMINI_IMAGE_DOC='https://ai.google.dev/gemini-api/docs/image-generation';
const GEMINI_DEPRECATIONS_DOC='https://ai.google.dev/gemini-api/docs/deprecations';
const GEMINI_OMNI_DOC='https://ai.google.dev/gemini-api/docs/omni';
const WAN_SIZES={low:['832x480','480x832','624x624'],medium:['1280x720','720x1280','960x960','1088x832','832x1088'],high:['1920x1080','1080x1920','1440x1440','1632x1248','1248x1632']};
const SEEDANCE_RATIOS=['16:9','4:3','1:1','3:4','9:16','21:9','adaptive'];
const SEEDANCE_T2V_ONLY_RATIOS=['16:9','4:3','1:1','3:4','9:16','21:9'];
const SEEDANCE_ADAPTIVE_I2V=new Set([
  'doubao-seedance-2-0-260128','doubao-seedance-2-0-fast-260128','doubao-seedance-2-0-mini-260615',
  'seedance-2-0-260128','seedance-2-0-fast-260128','seedance-2-0-mini-260615',
  'doubao-seedance-2-5-260628','doubao-seedance-2-5-flash-261115','doubao-seedance-2-6-261215',
  'seedance-2-5-260628','seedance-2-5-flash-261115','seedance-2-6-261215',
]);
const GEMINI_COMPOSE_MODELS=new Set([
  'gemini-nano-banana-3','gemini-nano-banana-2.1','gemini-3.1-flash-image','gemini-3-pro-image','gemini-2.5-flash-image',
  'gemini-3-pro-image-preview','gemini-3.1-flash-image-preview',
]);
const GEMINI_DEPRECATED_IMAGE_PREVIEWS=new Set(['gemini-3-pro-image-preview','gemini-3.1-flash-image-preview']);
const KLING_OMNI_MODELS=new Set(['kling-video-o1','kling-v3-omni']);
const KLING_STANDARD_LAST_FRAME=new Set(['kling-v1-5','kling-v1-6','kling-v2-5-turbo','kling-v2-6']);
const KLING_SINGLE_FRAME=new Set(['kling-v1','kling-v2-master','kling-v2-1-master']);
const DASHSCOPE_KF2V_MODELS=new Set(['wan2.2-kf2v-flash','wanx2.1-kf2v-plus']);
export function isDashScopeWan27T2v(model:string):boolean{return /^wan2\.7-t2v(?:-\d{4}-\d{2}-\d{2})?$/.test(model);}
export function isDashScopeWan27I2v(model:string):boolean{return /^wan2\.7-i2v(?:-\d{4}-\d{2}-\d{2})?$/.test(model);}
export function isDashScopeKf2v(model:string):boolean{return DASHSCOPE_KF2V_MODELS.has(model);}
function declaredCapabilities(cap:MediaCapabilities,resolved:ResolvedModel):MediaCapabilities {
  const input=resolved.model.inputModalities;
  cap.operations=cap.operations.filter(op=>resolved.model.outputModalities.includes(mediaOutput(op))&&
    (op==='lip-sync-video'?input.includes('video')&&input.includes('audio'):input.includes('text')&&(!hasImageInputs(op)||input.includes('image'))));
  if(!cap.operations.some(hasImageInputs)){cap.references.max=0;cap.references.roles=[];}
  return cap;
}

/** Adapter-supported intersection, not a claim that every model of a vendor supports it. */
export function getMediaCapabilities(resolved:ResolvedModel):MediaCapabilities {
  const {protocol}=resolved.connection,model=resolved.model.model;
  const result:MediaCapabilities={protocol,model,operations:[],references:{max:0,roles:[],defaultRole:'first_frame'},parameters:[],audio:{input:false,output:'unknown',controllable:false},verification:{level:'adapter-contract',modelRecognized:false,realProviderTested:false,checkedAt:'2026-12-31',sources:[],notes:['仅声明适配器可编码的请求；未验证当前账号、地区、端点或真实生成质量。']},recovery:{lookupByClientRequestId:protocol==='video-gateway',automaticResubmit:false}};
  if(protocol==='images'){
    result.operations=['text-to-image'];result.parameters=[...IMAGE_PARAMETERS];
    if(['gpt-image-1','gpt-image-1-mini','gpt-image-1.5'].includes(model)){
      result.parameters=['size','quality','background','output_format','n'];
      result.sizes=['1024x1024','1536x1024','1024x1536','auto'];
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[OPENAI_IMAGE_DOC];
    }else if(model==='dall-e-3'){
      result.parameters=['size','quality','style','response_format','n'];
      result.sizes=['1024x1024','1792x1024','1024x1792'];
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[OPENAI_IMAGE_DOC];
    }else if(model==='dall-e-2'){
      result.parameters=['size','response_format','n'];
      result.sizes=['256x256','512x512','1024x1024'];
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[OPENAI_IMAGE_DOC];
    }
    return declaredCapabilities(result,resolved);
  }
  if(protocol==='gemini-image'){
    if(/^imagen-/i.test(model)){
      result.operations=[];result.verification.modelRecognized=true;result.verification.level='documentation-checked';
      result.verification.sources=[GEMINI_DEPRECATIONS_DOC];
      result.verification.notes.push('Imagen 型号使用 :predict 协议（非 :generateContent），且已在 Gemini API 停用；当前适配器不支持。');
      return result;
    }
    result.operations=['text-to-image'];result.parameters=[];
    if(GEMINI_COMPOSE_MODELS.has(model)){
      result.operations.push('image-compose');result.references={max:3,roles:['reference'],defaultRole:'reference'};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';
      result.verification.sources=[GEMINI_IMAGE_DOC];
      if(GEMINI_DEPRECATED_IMAGE_PREVIEWS.has(model)){
        result.verification.sources.push(GEMINI_DEPRECATIONS_DOC);
        result.verification.notes.push('官方文档已将此 Gemini 图像 preview ID 标记停用；本地兼容端点是否可用未验证，不自动改用其他模型。');
      }
    }else if(model==='gemini-3.1-flash-lite-image'){
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';
      result.verification.sources=[GEMINI_IMAGE_DOC];
    }
    return declaredCapabilities(result,resolved);
  }
  if(protocol==='replicate-lipsync'){
    if(model==='sync/lipsync-2'){
      result.operations=['lip-sync-video'];result.audio={input:true,output:'native',controllable:false};
      result.verification.sources=['https://replicate.com/sync/lipsync-2'];
    }
    return declaredCapabilities(result,resolved);
  }
  if(!['video-gateway','openai-videos','kling-video','minimax-video','volc-video','dashscope-video','gemini-video'].includes(protocol))return result;
  result.operations=['text-to-video','image-to-video'];
  result.references={max:protocol==='video-gateway'?3:1,roles:protocol==='video-gateway'?['reference']:['first_frame'],defaultRole:protocol==='video-gateway'?'reference':'first_frame'};
  result.duration={integer:protocol!=='video-gateway',min:protocol==='video-gateway'?0:1,max:120};
  const params:Partial<Record<ModelProtocol,string[]>>={
    'video-gateway':VIDEO_PARAMETERS,'openai-videos':['durationSeconds','width','height','aspectRatio'],
    'kling-video':['durationSeconds','aspectRatio','negativePrompt'],'minimax-video':['durationSeconds'],
    'volc-video':['durationSeconds','aspectRatio','seed'],'dashscope-video':['durationSeconds'],
    'gemini-video':['durationSeconds','aspectRatio'],
  };
  result.parameters=[...(params[protocol]??[])];
  if(protocol==='openai-videos'){
    result.aspectRatios=['16:9','9:16'];
    // API reference is stricter than the cookbook. Use their common supported subset.
    result.duration={integer:true,min:4,max:12,values:[4,8,12]};
    result.sizes=['720x1280','1280x720','1024x1792','1792x1024'];
    if(['sora-2','sora-2-2025-10-06','sora-2-2025-12-08','sora-2-pro','sora-2-pro-2025-10-06'].includes(model)){
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[OPENAI_DOC,'https://developers.openai.com/cookbook/examples/sora/sora2_prompting_guide'];
      result.audio.output='native';
      result.verification.sources.push('https://developers.openai.com/api/docs/models/'+(model.startsWith('sora-2-pro')?'sora-2-pro':'sora-2'),'https://developers.openai.com/api/docs/deprecations');
      result.verification.notes.push('官方 Videos API 与 Sora 2 型号已于 2026-09-24 退役；历史能力不代表当前端点可用，兼容端点须独立验证。');
      if(!model.startsWith('sora-2-pro'))result.sizes=['720x1280','1280x720'];
    }
  }
  if(protocol==='kling-video'){
    if(KLING_OMNI_MODELS.has(model)){
      result.operations=[];result.references={max:0,roles:[],defaultRole:'first_frame'};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[KLING_DOC];
      result.verification.notes.push('可灵 Omni 型号使用 /v1/videos/omni-video 协议，不兼容当前 text2video/image2video 适配器。');
      return result;
    }
    if(KLING_SINGLE_FRAME.has(model)){
      result.operations=['text-to-video','image-to-video'];
      result.references={max:1,roles:['first_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:5,max:10,values:[5,10]};
      result.aspectRatios=['16:9','9:16','1:1'];
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[KLING_DOC];
    }else if(model==='kling-v2-1'){
      result.operations=['image-to-video','first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:5,max:10,values:[5,10]};
      result.aspectRatios=['16:9','9:16','1:1'];
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[KLING_DOC];
    }else if(KLING_STANDARD_LAST_FRAME.has(model)){
      result.operations=['text-to-video','image-to-video','first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:5,max:10,values:[5,10]};
      result.aspectRatios=['16:9','9:16','1:1'];
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[KLING_DOC];
    }else if(model==='kling-v3'){
      result.operations=['text-to-video','image-to-video','first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:3,max:15};
      result.aspectRatios=['16:9','9:16','1:1'];
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[KLING_DOC];
    }
  }
  if(protocol==='minimax-video'){
    if(['T2V-01','T2V-01-Director'].includes(model)){
      result.operations=['text-to-video'];result.references={max:0,roles:[],defaultRole:'first_frame'};
      result.duration={integer:true,min:6,max:6,values:[6]};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[MINIMAX_DOC];
    }else if(['I2V-01','I2V-01-Director','I2V-01-live'].includes(model)){
      result.operations=['image-to-video'];result.references={max:1,roles:['first_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:6,max:6,values:[6]};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[MINIMAX_DOC];
    }else if(model==='MiniMax-Hailuo-2.3-Fast'){
      result.operations=['image-to-video'];result.references={max:1,roles:['first_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:6,max:10,values:[6,10]};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[MINIMAX_DOC];
    }else if(model==='MiniMax-Hailuo-2.3'){
      result.operations=['text-to-video','image-to-video'];result.references={max:1,roles:['first_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:6,max:10,values:[6,10]};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[MINIMAX_DOC];
    }else if(model==='MiniMax-Hailuo-02'){
      result.operations=['text-to-video','image-to-video','first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:6,max:10,values:[6,10]};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[MINIMAX_DOC];
    }else if(model==='S2V-01'){
      result.operations=[];result.references={max:0,roles:[],defaultRole:'first_frame'};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[MINIMAX_DOC];
      result.verification.notes.push('S2V-01 需要 subject_reference 主体参考协议，当前适配器未实现。');
      return result;
    }
  }
  if(protocol==='volc-video'){
    result.verification.sources=[VOLC_DOC];
    const seedanceProfiles:Record<string,{operations:MediaOperation[];duration:{min:number;max:number};aspectRatios:string[];references?:MediaCapabilities['references'];sources?:string[]}>={
      'doubao-seedance-1-0-lite-t2v-250428':{operations:['text-to-video'],duration:{min:2,max:12},aspectRatios:SEEDANCE_T2V_ONLY_RATIOS,references:{max:0,roles:[],defaultRole:'first_frame'}},
      'seedance-1-0-lite-t2v-250428':{operations:['text-to-video'],duration:{min:2,max:12},aspectRatios:SEEDANCE_T2V_ONLY_RATIOS,references:{max:0,roles:[],defaultRole:'first_frame'}},
      'doubao-seedance-1-0-lite-i2v-250428':{operations:['image-to-video','first-last-frame-video'],duration:{min:2,max:12},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'seedance-1-0-lite-i2v-250428':{operations:['image-to-video','first-last-frame-video'],duration:{min:2,max:12},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'doubao-seedance-1-0-pro-250528':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:2,max:12},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'seedance-1-0-pro-250528':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:2,max:12},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'doubao-seedance-1-0-pro-fast-251015':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:2,max:12},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'seedance-1-0-pro-fast-251015':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:2,max:12},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'doubao-seedance-1-5-pro-251215':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:12},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'seedance-1-5-pro-251215':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:12},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'doubao-seedance-2-0-260128':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:15},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'seedance-2-0-260128':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:15},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'doubao-seedance-2-0-fast-260128':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:15},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'seedance-2-0-fast-260128':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:15},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'doubao-seedance-2-0-mini-260615':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:15},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'seedance-2-0-mini-260615':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:15},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'doubao-seedance-2-5-260628':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:30},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'},sources:['https://docs.volcengine.com/docs/ark/seedance-2-5']},
      'seedance-2-5-260628':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:30},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'},sources:['https://docs.volcengine.com/docs/ark/seedance-2-5']},
      'doubao-seedance-2-5-flash-261115':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:30},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'seedance-2-5-flash-261115':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:30},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'doubao-seedance-2-6-261215':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:30},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'seedance-2-6-261215':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:30},aspectRatios:SEEDANCE_RATIOS,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
    };
    const profile=seedanceProfiles[model];
    if(profile){
      result.operations=[...profile.operations];
      result.duration={integer:true,...profile.duration};
      result.aspectRatios=[...profile.aspectRatios];
      if(profile.references)result.references={max:profile.references.max,roles:[...profile.references.roles],defaultRole:profile.references.defaultRole};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';
      if(profile.sources)result.verification.sources.push(...profile.sources);
    }
  }
  if(protocol==='gemini-video'){
    if(/^gemini-omni-/i.test(model)){
      result.operations=[];result.references={max:0,roles:[],defaultRole:'first_frame'};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';
      result.verification.sources=[GEMINI_OMNI_DOC];
      result.verification.notes.push('Gemini Omni Flash 使用 Interactions API（/interactions），不兼容当前 Veo predictLongRunning 适配器。');
      return result;
    }
    result.aspectRatios=['16:9','9:16'];
    if(['veo-3.1-generate-001','veo-3.1-fast-generate-001'].includes(model)){
      result.operations=['text-to-video','image-to-video','first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:4,max:8,values:[4,6,8]};result.audio.output='native';
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[VEO_DOC];
    }else if(['veo-3.1-generate-preview','veo-3.1-fast-generate-preview','veo-3.1-lite-generate-preview'].includes(model)){
      result.operations=['text-to-video','image-to-video','first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:4,max:8,values:[4,6,8]};result.audio.output='native';
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[VEO_DOC,GEMINI_DEPRECATIONS_DOC];
      result.verification.notes.push('官方文档已将这些 Gemini API preview ID 标记停用；本地兼容端点是否可用未验证，不自动改用其他模型。');
    }else if(['veo-3.0-generate-001','veo-3.0-fast-generate-001'].includes(model)){
      result.operations=['text-to-video','image-to-video','first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:4,max:8,values:[4,6,8]};result.audio.output='native';
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[VEO_DOC,GEMINI_DEPRECATIONS_DOC];
      result.verification.notes.push('官方文档已将这些 Veo 3 型号在 Gemini API 标记停用；本地兼容端点是否可用未验证，不自动改用其他模型。');
    }else if(model==='veo-2.0-generate-001'){
      result.operations=['text-to-video','image-to-video'];
      result.references={max:1,roles:['first_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:5,max:8,values:[5,6,7,8]};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[VEO_DOC,GEMINI_DEPRECATIONS_DOC];
      result.verification.notes.push('官方文档已将 Veo 2 型号在 Gemini API 标记停用；本地兼容端点是否可用未验证，不自动改用其他模型。');
    }
  }
  if(protocol==='dashscope-video'){
    if(/^wan(?:x)?[\d.]+-(?:r2v|videoedit|s2v|vace)/i.test(model)){
      result.operations=[];result.references={max:0,roles:[],defaultRole:'first_frame'};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[WAN_I2V_DOC];
      result.verification.notes.push('此万相专项型号（r2v/videoedit/s2v/vace）使用独立多模态参考协议，当前适配器未实现。');
      return result;
    }
    const legacyT2vProfiles:Record<string,{duration:number[]|{min:number;max:number};sizes:string[]}>={
      'wan2.6-t2v':{duration:{min:2,max:15},sizes:[...WAN_SIZES.medium,...WAN_SIZES.high]},
      'wan2.5-t2v-preview':{duration:[5,10],sizes:[...WAN_SIZES.low,...WAN_SIZES.medium,...WAN_SIZES.high]},
      'wan2.2-t2v-plus':{duration:[5],sizes:[...WAN_SIZES.low,...WAN_SIZES.high]},
      'wanx2.1-t2v-turbo':{duration:[5],sizes:[...WAN_SIZES.low,...WAN_SIZES.medium]},
      'wanx2.1-t2v-plus':{duration:[5],sizes:[...WAN_SIZES.medium]},
    };
    const legacyI2vDurations:Record<string,number[]|{min:number;max:number}>={
      'wan2.6-i2v':{min:2,max:15},
      'wan2.6-i2v-flash':{min:2,max:15},
      'wan2.5-i2v-preview':[5,10],
      'wan2.2-i2v-plus':[5],
      'wan2.2-i2v-flash':[5],
      'wanx2.1-i2v-turbo':[3,4,5],
      'wan2.1-i2v-turbo':[3,4,5],
      'wanx2.1-i2v-plus':[3,4,5],
      'wan2.1-i2v-plus':[3,4,5],
    };
    const t2vProfile=legacyT2vProfiles[model];
    const i2vDuration=legacyI2vDurations[model];
    if(isDashScopeWan27T2v(model)){
      result.operations=['text-to-video'];result.references={max:0,roles:[],defaultRole:'first_frame'};
      result.parameters=['durationSeconds','aspectRatio','seed','negativePrompt'];
      result.aspectRatios=['16:9','9:16','1:1','4:3','3:4'];
      result.duration={integer:true,min:2,max:15};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[WAN_T2V_DOC];
    }else if(isDashScopeWan27I2v(model)){
      result.operations=['image-to-video','first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.parameters=['durationSeconds','seed','negativePrompt'];
      result.duration={integer:true,min:2,max:15};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[WAN_I2V_DOC];
    }else if(isDashScopeKf2v(model)){
      result.operations=['first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.parameters=['seed','negativePrompt'];
      result.duration=undefined;
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[WAN_I2V_DOC];
    }else if(i2vDuration){
      result.operations=['image-to-video'];
      result.references={max:1,roles:['first_frame'],defaultRole:'first_frame'};
      result.parameters=['durationSeconds','seed','negativePrompt'];
      result.duration=Array.isArray(i2vDuration)?{integer:true,min:Math.min(...i2vDuration),max:Math.max(...i2vDuration),values:i2vDuration}:{integer:true,...i2vDuration};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[WAN_I2V_DOC];
      result.verification.notes.push('旧 video-synthesis 不把宽高比写成未经验证的 ratio 字段；已识别文生视频型号只接受明确 width/height。');
    }else if(t2vProfile){
      result.operations=['text-to-video'];result.references.max=0;result.references.roles=[];
      result.parameters=['durationSeconds','width','height','seed','negativePrompt'];result.sizes=t2vProfile.sizes;
      const d=t2vProfile.duration;result.duration=Array.isArray(d)?{integer:true,min:Math.min(...d),max:Math.max(...d),values:d}:{integer:true,...d};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[WAN_DOC];
      result.verification.notes.push('旧 video-synthesis 不把宽高比写成未经验证的 ratio 字段；已识别文生视频型号只接受明确 width/height。');
    }else{
      result.verification.notes.push('旧 video-synthesis 不把宽高比写成未经验证的 ratio 字段；已识别文生视频型号只接受明确 width/height。');
    }
  }
  return declaredCapabilities(result,resolved);
}

/** Pure preflight: call before journaling a new task and immediately before HTTP submission. */
export function validateMediaRequest(resolved:ResolvedModel,request:MediaCapabilityRequest):MediaCapabilities {
  const cap=getMediaCapabilities(resolved),fail=(message:string):never=>{throw new MediaCapabilityError(message);};
  if(!resolved.connection.enabled||!resolved.model.enabled||resolved.model.connectionId!==resolved.connection.id)fail('模型连接已停用或与模型不匹配');
  if(!cap.operations.includes(request.operation))fail('所选模型/协议不支持此生成操作：'+request.operation);
  const output=mediaOutput(request.operation);
  if(request.inputs!==undefined&&!Array.isArray(request.inputs)||request.imageAssetIds!==undefined&&!Array.isArray(request.imageAssetIds))fail('参考素材列表无效');
  if(request.imageAssetIds&&(request.imageAssetIds.some(id=>typeof id!=='string'||!id)||new Set(request.imageAssetIds).size!==request.imageAssetIds.length))fail('参考资产 ID 必须有效且不重复');
  const lipSync=request.operation==='lip-sync-video';
  const count=lipSync?request.imageAssetIds?.length??0:request.inputs?.length??request.imageAssetIds?.length??0;
  if(lipSync){
    if(count||request.referenceRoles?.length)fail('口型同步仅接受视频和配音');
    if(request.inputs){
      if(request.inputs.length!==2||request.inputs[0]?.type!=='video'||request.inputs[1]?.type!=='audio'||
        !/^data:video\/mp4;base64,[A-Za-z0-9+/]+={0,2}$/.test(request.inputs[0].dataUrl??'')||
        !/^data:audio\/wav;base64,[A-Za-z0-9+/]+={0,2}$/.test(request.inputs[1].dataUrl??''))fail('口型同步需要有效的 MP4 视频和 WAV 配音');
    }else if(!request.videoAssetId||!request.audioAssetId||request.videoAssetId===request.audioAssetId)fail('口型同步需要选择视频与配音');
  }else if(request.videoAssetId!==undefined||request.audioAssetId!==undefined)fail('此操作不支持视频或音频参考');
  if(!lipSync&&request.inputs&&request.imageAssetIds&&request.inputs.length!==request.imageAssetIds.length)fail('参考素材数量与资产列表不一致');
  const max=request.operation==='image-to-video'&&cap.protocol!=='video-gateway'?1:cap.references.max;
  if(count>max)fail('当前适配器最多支持 '+max+' 张参考图片；不会只取首图');
  if(hasImageInputs(request.operation)&&!count)fail('请选择参考图片');
  if(!hasImageInputs(request.operation)&&count)fail('此操作不支持参考图片');
  if(request.operation==='image-compose'&&count<2)fail('多图融合需要至少两张参考图片');
  if(request.operation==='first-last-frame-video'&&count!==2)fail('首尾帧生成需要恰好两张参考图片');
  if(request.referenceRoles!==undefined&&(!Array.isArray(request.referenceRoles)||request.referenceRoles.length!==count))fail('参考图片角色必须与图片逐项对应');
  for(let i=0;i<count;i++){
    const input=request.inputs?.[i];
    if(request.inputs&&(!input||typeof input!=='object'||input.type!=='image'))fail('当前适配器只支持有效的图片参考输入，不支持视频或音频参考');
    if(input?.role&&request.referenceRoles?.[i]&&input.role!==request.referenceRoles[i])fail('参考图片角色声明冲突');
    const role=input?.role??request.referenceRoles?.[i]??cap.references.defaultRole;
    if(typeof role!=='string'||!cap.references.roles.includes(role as MediaReferenceRole)||
      request.operation==='first-last-frame-video'&&role!==(i===0?'first_frame':'last_frame')||
      request.operation==='image-to-video'&&cap.protocol!=='video-gateway'&&role!=='first_frame')fail('当前适配器不支持参考角色：'+String(role));
    if(input&&(typeof input.dataUrl!=='string'||!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(input.dataUrl)))fail('参考图片必须是 PNG、JPEG 或 WebP Data URL');
  }
  if(request.requiresAudio!==undefined&&typeof request.requiresAudio!=='boolean')fail('音频要求须为开关');
  if(request.requiresAudio&&cap.audio.output!=='native')fail('此具体模型的原生音频输出未验证，不能承诺带音频生成');
  if(request.parameters!==undefined&&(request.parameters===null||typeof request.parameters!=='object'||Array.isArray(request.parameters)))fail('生成参数须为对象');
  const p=request.parameters??{};
  if(!p||typeof p!=='object'||Array.isArray(p))fail('生成参数须为对象');
  for(const [key,value] of Object.entries(p)){
    if(!cap.parameters.includes(key))fail('当前适配器不支持生成参数：'+key+'；不会静默忽略');
    if(!['string','number','boolean'].includes(typeof value)||typeof value==='number'&&!Number.isFinite(value)||typeof value==='string'&&value.length>4000)fail('生成参数无效：'+key);
  }
  if(output==='image'){
    for(const [key,value] of Object.entries(p))if(key!=='n'&&typeof value!=='string')fail('生图参数须为文本：'+key);
    if(p.n!==undefined&&(!Number.isSafeInteger(p.n)||Number(p.n)<1||Number(p.n)>4))fail('每次生图数量须为 1–4');
    if(cap.sizes&&p.size!==undefined&&!cap.sizes.includes(String(p.size)))fail('分辨率不在当前模型支持范围');
    if(cap.model==='dall-e-3'&&p.n!==undefined&&Number(p.n)!==1)fail('dall-e-3 每次仅支持生成 1 张图片');
    return cap;
  }
  if(p.negativePrompt!==undefined&&typeof p.negativePrompt!=='string')fail('负向提示须为文本');
  for(const key of ['width','height','seed'])if(p[key]!==undefined&&!Number.isSafeInteger(p[key]))fail('生成参数须为整数：'+key);
  for(const [key,limitKey,hardLimit]of [['durationSeconds','maxDurationSeconds',120],['width','maxWidth',8192],['height','maxHeight',8192],['fps','maxFps',120]] as const){
    const value=p[key],configured=resolved.model.parameters[limitKey];
    if(configured!==undefined&&(typeof configured!=='number'||!Number.isFinite(configured)||configured<=0))fail('模型参数上限无效：'+limitKey);
    if(value!==undefined&&(typeof value!=='number'||value<=0||value>Math.min(hardLimit,typeof configured==='number'?configured:hardLimit)))fail('生成参数超过模型范围：'+key);
  }
  if(p.durationSeconds!==undefined&&cap.duration){const d=cap.duration,v=Number(p.durationSeconds);if(d.integer&&!Number.isInteger(v)||v<d.min||v>d.max||d.values&&!d.values.includes(v))fail('时长不在当前模型支持范围；不会四舍五入或改用默认值');}
  if(p.aspectRatio!==undefined&&(typeof p.aspectRatio!=='string'||!p.aspectRatio||p.aspectRatio.length>32||cap.aspectRatios&&!cap.aspectRatios.includes(p.aspectRatio)))fail('画面比例不在当前模型支持范围');
  if(cap.protocol!=='video-gateway'&&(p.width!==undefined)!==(p.height!==undefined))fail('宽度和高度必须同时指定');
  if(cap.sizes&&p.width!==undefined&&!cap.sizes.includes(p.width+'x'+p.height))fail('分辨率不在当前模型支持范围');
  if(cap.protocol==='openai-videos'&&p.aspectRatio!==undefined&&p.width!==undefined){const [w,h]=String(p.aspectRatio).split(':').map(Number);if(Number(p.width)*h! !==Number(p.height)*w!)fail('画幅与明确分辨率冲突，请只指定一致的尺寸');}
  if(cap.protocol==='kling-video'&&hasImageInputs(request.operation)&&p.aspectRatio!==undefined)fail('当前可灵图生视频适配器未验证画幅控制，请由首帧确定画幅');
  if(cap.protocol==='volc-video'&&SEEDANCE_ADAPTIVE_I2V.has(cap.model)&&hasImageInputs(request.operation)&&p.aspectRatio!==undefined&&p.aspectRatio!=='adaptive')fail('Seedance 2.0/2.5/2.6 图生视频及首尾帧只支持 adaptive 画幅');
  if(cap.protocol==='dashscope-video'&&p.seed!==undefined&&(Number(p.seed)<0||Number(p.seed)>2147483647))fail('万相 seed 须为 0–2147483647');
  return cap;
}
