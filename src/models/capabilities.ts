import type { Modality, ModelProtocol, ResolvedModel } from './contracts.ts';
import { hasImageInputs, mediaOutput, type MediaOperation } from '../jobs/contracts.ts';
import { protocolOutput } from './protocols.ts';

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
  resolutions?:string[];
  modes?:string[];
  sizes?:string[];
  imageSizes?:string[];
  allowCustomImageSize?:boolean;
  audio:{input:boolean;output:'unknown'|'native';controllable:boolean};
  verification:{level:'adapter-contract'|'documentation-checked';modelRecognized:boolean;realProviderTested:false;checkedAt:string;sources:string[];notes:string[]};
  recovery:{lookupByClientRequestId:boolean;automaticResubmit:false};
}
export interface SpeechModelProfile {
  kind:'openai-speech'|'mimo-preset'|'mimo-voicedesign'|'mimo-voiceclone';
  supportsVoice:boolean;
  requiresVoice:boolean;
  supportsInstructions:boolean;
  requiresInstructions:boolean;
  supportsSpeed:boolean;
  supportsCloneAudioDataUri?:boolean;
  presetVoices:readonly string[];
  note:string;
}
export class MediaCapabilityError extends Error {
  readonly code='UNSUPPORTED_MEDIA_CAPABILITY';
  readonly submissionUncertain=false;
  constructor(message:string){super(message);this.name='MediaCapabilityError';}
}

export const ALLOWED_IMAGE_PARAMETERS = ['size','quality','style','response_format','background','output_format','n','aspectRatio','imageSize','negativePrompt','seed','watermark','promptExtend'] as const;
export const ALLOWED_VIDEO_PARAMETERS = ['durationSeconds','width','height','fps','aspectRatio','resolution','mode','seed','negativePrompt','generateAudio','promptExtend','watermark','cfgScale','cameraFixed','promptOptimizer','fastPretreatment','personGeneration'] as const;

const IMAGE_PARAMETERS=['size','quality','style','response_format','background','output_format','n'];
const VIDEO_PARAMETERS=['durationSeconds','width','height','fps','aspectRatio','seed','negativePrompt'];
const BOOLEAN_PARAMETERS=new Set(['generateAudio','promptExtend','watermark','cameraFixed','promptOptimizer','fastPretreatment']);
const OPENAI_DOC='https://developers.openai.com/api/reference/resources/videos/methods/create';
const OPENAI_IMAGE_DOC='https://developers.openai.com/api/reference/resources/images/methods/create';
const OPENAI_IMAGE_EDITS_DOC='https://developers.openai.com/api/reference/resources/images/methods/edit';
const KLING_DOC='https://app.klingai.com/cn/dev/document-api/apiReference/model/textToVideo';
const MINIMAX_DOC='https://platform.minimax.io/docs/api-reference/video-generation-t2v';
const VOLC_DOC='https://docs.volcengine.com/docs/ark/video-generation-tutorial?lang=en&redirect=1';
const VOLC_IMAGE_DOC='https://docs.volcengine.com/docs/ark/images-generations';
const WAN_DOC='https://help.aliyun.com/en/model-studio/legacy-wan-text-to-video-api-reference';
const WAN_T2V_DOC='https://help.aliyun.com/en/model-studio/text-to-video-api-reference';
const WAN_I2V_DOC='https://help.aliyun.com/en/model-studio/image-to-video-api-reference';
const HAPPYWAN_DOC='https://help.aliyun.com/zh/model-studio/happywan-video-generation-api';
const DASHSCOPE_IMAGE_DOC='https://help.aliyun.com/zh/model-studio/qwen-image-generation-api';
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
const VOLC_IMAGE_MODELS=new Set([
  'doubao-seedream-5-0-pro-260628','seedream-5-0-pro-260628',
  'doubao-seedream-5-0-flash-260628','seedream-5-0-flash-260628',
  'doubao-seedream-4-5-251128','seedream-4-5-251128',
  'doubao-seedream-4-0-250828','seedream-4-0-250828',
  'doubao-seedream-3-0-t2i-250415','seedream-3-0-t2i-250415',
]);
const VOLC_IMAGE_T2I_ONLY=new Set(['doubao-seedream-3-0-t2i-250415','seedream-3-0-t2i-250415']);
const VOLC_IMAGE_SIZES=['1K','2K','3K','4K','1024x1024','2048x2048','2560x1440','1440x2560'];
const DASHSCOPE_IMAGE_MODELS=new Set([
  'wan2.7-image','wan2.7-image-pro','wan2.6-image',
  'qwen-image-3.0','qwen-image-3.0-pro','qwen-image-plus','qwen-image-max',
]);
const DASHSCOPE_IMAGE_SIZES=['1K','2K','4K','1024*1024','1280*720','720*1280','2048*2048'];
const GEMINI_IMAGE_RATIOS=['1:1','2:3','3:2','3:4','4:3','4:5','5:4','9:16','16:9','21:9'];
const GEMINI_IMAGE_EXTENDED_RATIOS=[...GEMINI_IMAGE_RATIOS,'1:4','4:1','1:8','8:1'];
const GEMINI_IMAGE_SIZES=['1K','2K','4K'];
const GEMINI_COMPOSE_MODELS=new Set([
  'gemini-nano-banana-3','gemini-nano-banana-2.1','gemini-3.1-flash-image','gemini-3-pro-image','gemini-2.5-flash-image',
  'gemini-3-pro-image-preview','gemini-3.1-flash-image-preview',
]);
const GEMINI_DEPRECATED_IMAGE_PREVIEWS=new Set(['gemini-3-pro-image-preview','gemini-3.1-flash-image-preview']);
const KLING_OMNI_MODELS=new Set(['kling-video-o1','kling-v3-omni']);
const KLING_STANDARD_LAST_FRAME=new Set(['kling-v1-5','kling-v1-6','kling-v2-5-turbo','kling-v2-6']);
const KLING_SINGLE_FRAME=new Set(['kling-v1','kling-v2-master','kling-v2-1-master']);
const KLING_PRO_BOOKENDS=new Set(['kling-v1-5','kling-v1-6','kling-v2-1']);
const DASHSCOPE_KF2V_MODELS=new Set(['wan2.2-kf2v-flash','wanx2.1-kf2v-plus']);
const MIMO_PRESET_VOICES=['mimo_default','冰糖','茉莉','苏打','白桦','Mia','Chloe','Milo','Dean'] as const;
const OPENAI_PRESET_VOICES=['alloy','ash','ballad','coral','echo','fable','nova','onyx','sage','shimmer'] as const;

export function isDashScopeHappyWan(model:string):boolean{return /^happywan(?:-(?:prime|prime-us))?$/i.test(model);}
export function isDashScopeHappyWanPrime(model:string):boolean{return /^happywan-prime(?:-us)?$/i.test(model);}
export function isDashScopeWan27T2v(model:string):boolean{return /^wan2\.7-t2v(?:-\d{4}-\d{2}-\d{2})?$/.test(model);}
export function isDashScopeWan27I2v(model:string):boolean{return /^wan2\.7-i2v(?:-\d{4}-\d{2}-\d{2})?$/.test(model);}
export function isDashScopeKf2v(model:string):boolean{return DASHSCOPE_KF2V_MODELS.has(model);}
export function isKlingOmni(model:string):boolean{return KLING_OMNI_MODELS.has(model);}
export function isGeminiOmniVideo(model:string):boolean{return /^gemini-omni-(?:1\.2|1\.1)-flash$/i.test(model);}
export function isMimoSpeechModel(model:string):boolean{return /^mimo-.*tts/i.test(model);}

export function getSpeechModelProfile(protocol:ModelProtocol,model:string):SpeechModelProfile {
  const isMimo=protocol==='mimo-speech'||isMimoSpeechModel(model);
  if(isMimo){
    if(/voicedesign/i.test(model)){
      return {
        kind:'mimo-voicedesign',
        supportsVoice:false,requiresVoice:false,
        supportsInstructions:true,requiresInstructions:true,
        supportsSpeed:false,presetVoices:[],
        note:'通过音色/风格描述动态设计音色；不传 audio.voice',
      };
    }
    if(/voiceclone/i.test(model)){
      return {
        kind:'mimo-voiceclone',
        supportsVoice:true,requiresVoice:true,
        supportsInstructions:true,requiresInstructions:false,
        supportsSpeed:false,supportsCloneAudioDataUri:true,presetVoices:[],
        note:'音色字段须填 WAV/MP3 Base64 Data URI 参考音频',
      };
    }
    return {
      kind:'mimo-preset',
      supportsVoice:true,requiresVoice:false,
      supportsInstructions:true,requiresInstructions:false,
      supportsSpeed:false,presetVoices:MIMO_PRESET_VOICES,
      note:'使用 MiMo 内置音色（留空默认 mimo_default），可选填写风格描述',
    };
  }
  return {
    kind:'openai-speech',
    supportsVoice:true,requiresVoice:true,
    supportsInstructions:true,requiresInstructions:false,
    supportsSpeed:true,presetVoices:OPENAI_PRESET_VOICES,
    note:'使用 OpenAI 兼容 /audio/speech 接口，填写音色 ID 与语速',
  };
}

export function recommendedInputModalities(protocol:ModelProtocol,model:string):Modality[] {
  if(protocol==='replicate-lipsync')return ['video','audio'];
  if(protocol==='speech'||protocol==='mimo-speech'||protocol==='chat-completions')return ['text'];
  const output=protocolOutput(protocol);
  const probe:ResolvedModel={
    connection:{id:'probe',name:'probe',protocol,baseUrl:'https://probe.invalid',auth:'none',credentialRef:'probe',enabled:true,revision:1,requestTimeoutMs:5000,concurrency:1},
    model:{id:'probe',connectionId:'probe',model,name:model,enabled:true,inputModalities:['text','image'],outputModalities:[output],parameters:{}},
  };
  return getMediaCapabilities(probe).operations.some(hasImageInputs)?['text','image']:['text'];
}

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
      result.operations=['text-to-image','image-compose'];
      result.references={max:3,roles:['reference'],defaultRole:'reference'};
      result.parameters=['size','quality','background','output_format','n'];
      result.sizes=['1024x1024','1536x1024','1024x1536','auto'];
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[OPENAI_IMAGE_DOC,OPENAI_IMAGE_EDITS_DOC];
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
    result.operations=['text-to-image'];
    result.parameters=['aspectRatio','imageSize'];
    result.aspectRatios=model==='gemini-nano-banana-3'||model==='gemini-3.1-flash-image'?[...GEMINI_IMAGE_EXTENDED_RATIOS]:[...GEMINI_IMAGE_RATIOS];
    result.imageSizes=[...GEMINI_IMAGE_SIZES];
    if(model==='gemini-nano-banana-3')result.allowCustomImageSize=true;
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
  if(protocol==='volc-image'){
    result.operations=VOLC_IMAGE_T2I_ONLY.has(model)?['text-to-image']:['text-to-image','image-compose'];
    if(!VOLC_IMAGE_T2I_ONLY.has(model))result.references={max:3,roles:['reference'],defaultRole:'reference'};
    result.parameters=['size','response_format','watermark','seed'];
    result.verification.sources=[VOLC_IMAGE_DOC];
    if(VOLC_IMAGE_MODELS.has(model)){
      result.sizes=[...VOLC_IMAGE_SIZES];
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';
    }
    return declaredCapabilities(result,resolved);
  }
  if(protocol==='dashscope-image'){
    result.operations=['text-to-image','image-compose'];
    result.references={max:3,roles:['reference'],defaultRole:'reference'};
    result.parameters=['size','n','negativePrompt','watermark','promptExtend','seed'];
    result.verification.sources=[DASHSCOPE_IMAGE_DOC];
    if(DASHSCOPE_IMAGE_MODELS.has(model)){
      result.sizes=[...DASHSCOPE_IMAGE_SIZES];
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';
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
    'video-gateway':VIDEO_PARAMETERS,
    'openai-videos':['durationSeconds','width','height','aspectRatio'],
    'kling-video':['durationSeconds','aspectRatio','negativePrompt','mode'],
    'minimax-video':['durationSeconds','resolution','promptOptimizer'],
    'volc-video':['durationSeconds','aspectRatio','resolution','seed','watermark','generateAudio'],
    'dashscope-video':['durationSeconds','seed','negativePrompt','promptExtend','watermark'],
    'gemini-video':['durationSeconds','aspectRatio','resolution','negativePrompt','seed','personGeneration'],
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
    result.modes=['std','pro'];
    if(isKlingOmni(model)){
      result.operations=['text-to-video','image-to-video','first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:3,max:model==='kling-v3-omni'?15:10};
      result.aspectRatios=['16:9','9:16','1:1'];
      result.parameters=model==='kling-v3-omni'?['durationSeconds','aspectRatio','mode','generateAudio']:['durationSeconds','aspectRatio','mode'];
      if(model==='kling-v3-omni')result.audio={input:false,output:'native',controllable:true};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[KLING_DOC];
      result.verification.notes.push('使用可灵 /v1/videos/omni-video 接口，支持文生、首帧与首尾帧。');
      return declaredCapabilities(result,resolved);
    }
    if(KLING_SINGLE_FRAME.has(model)){
      result.operations=['text-to-video','image-to-video'];
      result.references={max:1,roles:['first_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:5,max:10,values:[5,10]};
      result.aspectRatios=['16:9','9:16','1:1'];
      result.parameters=['durationSeconds','aspectRatio','negativePrompt','mode','cfgScale'];
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[KLING_DOC];
    }else if(model==='kling-v2-1'){
      result.operations=['image-to-video','first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:5,max:10,values:[5,10]};
      result.aspectRatios=['16:9','9:16','1:1'];
      result.parameters=['durationSeconds','aspectRatio','negativePrompt','mode','cfgScale'];
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[KLING_DOC];
    }else if(KLING_STANDARD_LAST_FRAME.has(model)){
      result.operations=['text-to-video','image-to-video','first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:5,max:10,values:[5,10]};
      result.aspectRatios=['16:9','9:16','1:1'];
      result.parameters=model==='kling-v2-6'
        ?['durationSeconds','aspectRatio','negativePrompt','mode','cfgScale','generateAudio']
        :['durationSeconds','aspectRatio','negativePrompt','mode','cfgScale'];
      if(model==='kling-v2-6')result.audio={input:false,output:'native',controllable:true};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[KLING_DOC];
    }else if(model==='kling-v3'){
      result.operations=['text-to-video','image-to-video','first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:3,max:15};
      result.aspectRatios=['16:9','9:16','1:1'];
      result.parameters=['durationSeconds','aspectRatio','negativePrompt','mode','generateAudio'];
      result.audio={input:false,output:'native',controllable:true};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[KLING_DOC];
    }
  }
  if(protocol==='minimax-video'){
    if(['T2V-01','T2V-01-Director'].includes(model)){
      result.operations=['text-to-video'];result.references={max:0,roles:[],defaultRole:'first_frame'};
      result.duration={integer:true,min:6,max:6,values:[6]};
      result.resolutions=['720P'];
      result.parameters=['durationSeconds','resolution','promptOptimizer'];
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[MINIMAX_DOC];
    }else if(['I2V-01','I2V-01-Director','I2V-01-live'].includes(model)){
      result.operations=['image-to-video'];result.references={max:1,roles:['first_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:6,max:6,values:[6]};
      result.resolutions=['720P'];
      result.parameters=['durationSeconds','resolution','promptOptimizer'];
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[MINIMAX_DOC];
    }else if(model==='MiniMax-Hailuo-2.3-Fast'){
      result.operations=['image-to-video'];result.references={max:1,roles:['first_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:6,max:10,values:[6,10]};
      result.resolutions=['768P','1080P'];
      result.parameters=['durationSeconds','resolution','promptOptimizer','fastPretreatment'];
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[MINIMAX_DOC];
    }else if(model==='MiniMax-Hailuo-2.3'){
      result.operations=['text-to-video','image-to-video'];result.references={max:1,roles:['first_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:6,max:10,values:[6,10]};
      result.resolutions=['768P','1080P'];
      result.parameters=['durationSeconds','resolution','promptOptimizer','fastPretreatment'];
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[MINIMAX_DOC];
    }else if(model==='MiniMax-Hailuo-02'){
      result.operations=['text-to-video','image-to-video','first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:6,max:10,values:[6,10]};
      result.resolutions=['512P','768P','1080P'];
      result.parameters=['durationSeconds','resolution','promptOptimizer','fastPretreatment'];
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[MINIMAX_DOC];
    }else if(model==='S2V-01'){
      result.operations=['image-to-video'];
      result.references={max:1,roles:['character'],defaultRole:'character'};
      result.duration={integer:true,min:6,max:6,values:[6]};
      result.resolutions=['720P'];
      result.parameters=['durationSeconds','resolution','promptOptimizer'];
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[MINIMAX_DOC];
      result.verification.notes.push('S2V-01 使用 subject_reference 主体参考协议（参考角色：character）。');
    }
  }
  if(protocol==='volc-video'){
    result.verification.sources=[VOLC_DOC];
    const seedanceProfiles:Record<string,{operations:MediaOperation[];duration:{min:number;max:number};aspectRatios:string[];resolutions:string[];audio?:boolean;cameraFixed?:boolean;references?:MediaCapabilities['references'];sources?:string[]}>={
      'doubao-seedance-1-0-lite-t2v-250428':{operations:['text-to-video'],duration:{min:2,max:12},aspectRatios:SEEDANCE_T2V_ONLY_RATIOS,resolutions:['480p','720p','1080p'],cameraFixed:true,references:{max:0,roles:[],defaultRole:'first_frame'}},
      'seedance-1-0-lite-t2v-250428':{operations:['text-to-video'],duration:{min:2,max:12},aspectRatios:SEEDANCE_T2V_ONLY_RATIOS,resolutions:['480p','720p','1080p'],cameraFixed:true,references:{max:0,roles:[],defaultRole:'first_frame'}},
      'doubao-seedance-1-0-lite-i2v-250428':{operations:['image-to-video','first-last-frame-video'],duration:{min:2,max:12},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p'],cameraFixed:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'seedance-1-0-lite-i2v-250428':{operations:['image-to-video','first-last-frame-video'],duration:{min:2,max:12},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p'],cameraFixed:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'doubao-seedance-1-0-pro-250528':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:2,max:12},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p'],cameraFixed:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'seedance-1-0-pro-250528':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:2,max:12},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p'],cameraFixed:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'doubao-seedance-1-0-pro-fast-251015':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:2,max:12},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p'],cameraFixed:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'seedance-1-0-pro-fast-251015':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:2,max:12},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p'],cameraFixed:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'doubao-seedance-1-5-pro-251215':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:12},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p'],audio:true,cameraFixed:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'seedance-1-5-pro-251215':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:12},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p'],audio:true,cameraFixed:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'doubao-seedance-2-0-260128':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:15},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p'],audio:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'seedance-2-0-260128':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:15},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p'],audio:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'doubao-seedance-2-0-fast-260128':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:15},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p'],audio:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'seedance-2-0-fast-260128':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:15},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p'],audio:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'doubao-seedance-2-0-mini-260615':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:15},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p'],audio:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'seedance-2-0-mini-260615':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:15},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p'],audio:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'doubao-seedance-2-5-260628':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:30},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p','4k'],audio:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'},sources:['https://docs.volcengine.com/docs/ark/seedance-2-5']},
      'seedance-2-5-260628':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:30},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p','4k'],audio:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'},sources:['https://docs.volcengine.com/docs/ark/seedance-2-5']},
      'doubao-seedance-2-5-flash-261115':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:30},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p','4k'],audio:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'seedance-2-5-flash-261115':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:30},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p','4k'],audio:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'doubao-seedance-2-6-261215':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:30},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p','4k'],audio:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
      'seedance-2-6-261215':{operations:['text-to-video','image-to-video','first-last-frame-video'],duration:{min:4,max:30},aspectRatios:SEEDANCE_RATIOS,resolutions:['480p','720p','1080p','4k'],audio:true,references:{max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'}},
    };
    const profile=seedanceProfiles[model];
    if(profile){
      result.operations=[...profile.operations];
      result.duration={integer:true,...profile.duration};
      result.aspectRatios=[...profile.aspectRatios];
      result.resolutions=[...profile.resolutions];
      result.parameters=['durationSeconds','aspectRatio','resolution','seed','watermark',...(profile.audio?['generateAudio']:[]),...(profile.cameraFixed?['cameraFixed']:[])];
      if(profile.audio)result.audio={input:false,output:'native',controllable:true};
      if(profile.references)result.references={max:profile.references.max,roles:[...profile.references.roles],defaultRole:profile.references.defaultRole};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';
      if(profile.sources)result.verification.sources.push(...profile.sources);
    }
  }
  if(protocol==='gemini-video'){
    if(isGeminiOmniVideo(model)){
      result.operations=['text-to-video','image-to-video','first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:3,max:15};
      result.aspectRatios=['16:9','9:16'];
      result.resolutions=['360p','720p','1080p','4k'];
      result.parameters=['durationSeconds','aspectRatio','resolution'];
      result.audio={input:false,output:'native',controllable:false};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';
      result.verification.sources=[GEMINI_OMNI_DOC];
      result.verification.notes.push('使用 Gemini Interactions API（/interactions）同步返回 MP4；首尾帧插值时长为 3–10 秒。');
      return declaredCapabilities(result,resolved);
    }
    if(/^gemini-omni-/i.test(model)){
      result.operations=[];result.references={max:0,roles:[],defaultRole:'first_frame'};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';
      result.verification.sources=[GEMINI_OMNI_DOC,GEMINI_DEPRECATIONS_DOC];
      result.verification.notes.push('此 Gemini Omni 型号已停用或未适配，请使用 gemini-omni-1.2-flash。');
      return result;
    }
    result.aspectRatios=['16:9','9:16'];
    if(['veo-3.1-generate-001','veo-3.1-fast-generate-001'].includes(model)){
      result.operations=['text-to-video','image-to-video','first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:4,max:8,values:[4,6,8]};
      result.resolutions=['720p','1080p'];
      result.parameters=['durationSeconds','aspectRatio','resolution','negativePrompt','seed','generateAudio','personGeneration'];
      result.audio={input:false,output:'native',controllable:true};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[VEO_DOC];
    }else if(['veo-3.1-generate-preview','veo-3.1-fast-generate-preview','veo-3.1-lite-generate-preview'].includes(model)){
      result.operations=['text-to-video','image-to-video','first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:4,max:8,values:[4,6,8]};
      result.resolutions=['720p','1080p','4k'];
      result.parameters=['durationSeconds','aspectRatio','resolution','negativePrompt','seed','generateAudio','personGeneration'];
      result.audio={input:false,output:'native',controllable:true};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[VEO_DOC,GEMINI_DEPRECATIONS_DOC];
      result.verification.notes.push('官方文档已将这些 Gemini API preview ID 标记停用；本地兼容端点是否可用未验证，不自动改用其他模型。');
    }else if(['veo-3.0-generate-001','veo-3.0-fast-generate-001'].includes(model)){
      result.operations=['text-to-video','image-to-video','first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:4,max:8,values:[4,6,8]};
      result.resolutions=['720p','1080p'];
      result.parameters=['durationSeconds','aspectRatio','resolution','negativePrompt','seed','generateAudio','personGeneration'];
      result.audio={input:false,output:'native',controllable:true};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[VEO_DOC,GEMINI_DEPRECATIONS_DOC];
      result.verification.notes.push('官方文档已将这些 Veo 3 型号在 Gemini API 标记停用；本地兼容端点是否可用未验证，不自动改用其他模型。');
    }else if(model==='veo-2.0-generate-001'){
      result.operations=['text-to-video','image-to-video'];
      result.references={max:1,roles:['first_frame'],defaultRole:'first_frame'};
      result.duration={integer:true,min:5,max:8,values:[5,6,7,8]};
      result.parameters=['durationSeconds','aspectRatio','negativePrompt','seed','personGeneration'];
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[VEO_DOC,GEMINI_DEPRECATIONS_DOC];
      result.verification.notes.push('官方文档已将 Veo 2 型号在 Gemini API 标记停用；本地兼容端点是否可用未验证，不自动改用其他模型。');
    }
  }
  if(protocol==='dashscope-video'){
    if(isDashScopeHappyWan(model)){
      result.operations=['text-to-video','image-to-video','first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.parameters=['durationSeconds','aspectRatio','resolution','seed','negativePrompt','promptExtend','watermark','generateAudio'];
      result.duration={integer:true,min:2,max:45};
      result.aspectRatios=['adaptive','21:9','16:9','4:3','1:1','3:4','9:16'];
      result.resolutions=isDashScopeHappyWanPrime(model)?['480P','720P','1080P','4K']:['480P','720P','1080P'];
      result.audio={input:false,output:'native',controllable:true};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';
      result.verification.sources=[HAPPYWAN_DOC];
      result.verification.notes.push('HappyWan 须使用百炼工作空间域名 https://{WorkspaceId}.{region}.maas.aliyuncs.com/api/v1。');
      return declaredCapabilities(result,resolved);
    }
    if(/^wan(?:x)?[\d.]+-(?:r2v|videoedit|s2v|vace)/i.test(model)){
      result.operations=[];result.references={max:0,roles:[],defaultRole:'first_frame'};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[WAN_I2V_DOC];
      result.verification.notes.push('此万相专项型号（r2v/videoedit/s2v/vace）使用独立多模态参考协议，当前适配器未实现。');
      return result;
    }
    const legacyT2vProfiles:Record<string,{duration:number[]|{min:number;max:number};sizes:string[];audio?:boolean}>={
      'wan2.6-t2v':{duration:{min:2,max:15},sizes:[...WAN_SIZES.medium,...WAN_SIZES.high],audio:true},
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
      result.parameters=['durationSeconds','aspectRatio','resolution','seed','negativePrompt','promptExtend','watermark'];
      result.aspectRatios=['16:9','9:16','1:1','4:3','3:4'];
      result.resolutions=['720P','1080P'];
      result.duration={integer:true,min:2,max:15};
      result.audio={input:false,output:'native',controllable:false};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[WAN_T2V_DOC];
    }else if(isDashScopeWan27I2v(model)){
      result.operations=['image-to-video','first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.parameters=['durationSeconds','resolution','seed','negativePrompt','promptExtend','watermark'];
      result.resolutions=['720P','1080P'];
      result.duration={integer:true,min:2,max:15};
      result.audio={input:false,output:'native',controllable:false};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[WAN_I2V_DOC];
    }else if(isDashScopeKf2v(model)){
      result.operations=['first-last-frame-video'];
      result.references={max:2,roles:['first_frame','last_frame'],defaultRole:'first_frame'};
      result.parameters=['resolution','seed','negativePrompt','promptExtend','watermark'];
      result.resolutions=['480P','720P','1080P'];
      result.duration=undefined;
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[WAN_I2V_DOC];
    }else if(i2vDuration){
      const isWan26=/^wan2\.6-i2v/.test(model);
      result.operations=['image-to-video'];
      result.references={max:1,roles:['first_frame'],defaultRole:'first_frame'};
      result.resolutions=isWan26?['720P','1080P']:['480P','720P','1080P'];
      result.parameters=['durationSeconds','resolution','seed','negativePrompt','promptExtend','watermark',...(isWan26?['generateAudio']:[])];
      if(isWan26)result.audio={input:false,output:'native',controllable:true};
      result.duration=Array.isArray(i2vDuration)?{integer:true,min:Math.min(...i2vDuration),max:Math.max(...i2vDuration),values:i2vDuration}:{integer:true,...i2vDuration};
      result.verification.modelRecognized=true;result.verification.level='documentation-checked';result.verification.sources=[WAN_I2V_DOC];
      result.verification.notes.push('旧 video-synthesis 不把宽高比写成未经验证的 ratio 字段；已识别文生视频型号只接受明确 width/height。');
    }else if(t2vProfile){
      result.operations=['text-to-video'];result.references.max=0;result.references.roles=[];
      result.parameters=['durationSeconds','width','height','seed','negativePrompt','promptExtend','watermark',...(t2vProfile.audio?['generateAudio']:[])];
      if(t2vProfile.audio)result.audio={input:false,output:'native',controllable:true};
      result.sizes=t2vProfile.sizes;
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
      request.operation==='image-to-video'&&cap.protocol!=='video-gateway'&&role!==cap.references.defaultRole)fail('当前适配器不支持参考角色：'+String(role));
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
    if(BOOLEAN_PARAMETERS.has(key)&&typeof value!=='boolean')fail('生成参数须为开关：'+key);
  }
  if(request.requiresAudio&&p.generateAudio===false)fail('生成参数冲突：要求原生音轨时不能关闭音频生成');
  if(output==='image'){
    for(const [key,value] of Object.entries(p)){
      if(key==='n'||key==='seed'||BOOLEAN_PARAMETERS.has(key))continue;
      if(typeof value!=='string')fail('生图参数须为文本：'+key);
    }
    if(p.n!==undefined&&(!Number.isSafeInteger(p.n)||Number(p.n)<1||Number(p.n)>4))fail('每次生图数量须为 1–4');
    if(p.seed!==undefined&&!Number.isSafeInteger(p.seed))fail('生成参数须为整数：seed');
    if(cap.protocol==='volc-image'&&p.seed!==undefined&&(Number(p.seed)<-1||Number(p.seed)>2147483647))fail('火山方舟 seed 须为 -1–2147483647');
    if(cap.protocol==='dashscope-image'&&p.seed!==undefined&&(Number(p.seed)<0||Number(p.seed)>2147483647))fail('万相 seed 须为 0–2147483647');
    if(cap.protocol==='gemini-image'){
      if(p.aspectRatio!==undefined&&cap.aspectRatios&&!cap.aspectRatios.includes(String(p.aspectRatio)))fail('画面比例不在当前模型支持范围');
      if(p.imageSize!==undefined){
        const raw=String(p.imageSize);
        const presetOk=cap.imageSizes?.includes(raw)??false;
        const customOk=cap.allowCustomImageSize===true&&/^\d+x\d+$/.test(raw);
        if(!presetOk&&!customOk)fail('分辨率不在当前模型支持范围');
        if(customOk&&p.aspectRatio!==undefined)fail('Gemini 自定义像素尺寸不能与画面比例同时指定');
      }
    }else if(cap.sizes&&p.size!==undefined){
      const normalized=cap.protocol==='dashscope-image'?String(p.size).replace(/^(\d+)x(\d+)$/i,'$1*$2'):String(p.size);
      if(!cap.sizes.includes(normalized))fail('分辨率不在当前模型支持范围');
    }
    if(cap.model==='dall-e-3'&&p.n!==undefined&&Number(p.n)!==1)fail('dall-e-3 每次仅支持生成 1 张图片');
    return cap;
  }
  if(p.negativePrompt!==undefined&&typeof p.negativePrompt!=='string')fail('负向提示须为文本');
  if(p.personGeneration!==undefined&&!['allow_adult','disallow'].includes(String(p.personGeneration)))fail('人物生成策略无效');
  if(p.cfgScale!==undefined&&(typeof p.cfgScale!=='number'||!Number.isFinite(p.cfgScale)||p.cfgScale<0||p.cfgScale>1))fail('cfgScale 须为 0–1 的数值');
  for(const key of ['width','height','seed'])if(p[key]!==undefined&&!Number.isSafeInteger(p[key]))fail('生成参数须为整数：'+key);
  for(const [key,limitKey,hardLimit]of [['durationSeconds','maxDurationSeconds',120],['width','maxWidth',8192],['height','maxHeight',8192],['fps','maxFps',120]] as const){
    const value=p[key],configured=resolved.model.parameters[limitKey];
    if(configured!==undefined&&(typeof configured!=='number'||!Number.isFinite(configured)||configured<=0))fail('模型参数上限无效：'+limitKey);
    if(value!==undefined&&(typeof value!=='number'||value<=0||value>Math.min(hardLimit,typeof configured==='number'?configured:hardLimit)))fail('生成参数超过模型范围：'+key);
  }
  if(p.durationSeconds!==undefined&&cap.duration){const d=cap.duration,v=Number(p.durationSeconds);if(d.integer&&!Number.isInteger(v)||v<d.min||v>d.max||d.values&&!d.values.includes(v))fail('时长不在当前模型支持范围；不会四舍五入或改用默认值');}
  if(p.aspectRatio!==undefined&&(typeof p.aspectRatio!=='string'||!p.aspectRatio||p.aspectRatio.length>32||cap.aspectRatios&&!cap.aspectRatios.includes(p.aspectRatio)))fail('画面比例不在当前模型支持范围');
  if(p.resolution!==undefined&&(typeof p.resolution!=='string'||!cap.resolutions||!cap.resolutions.includes(p.resolution)))fail('分辨率不在当前模型支持范围');
  if(p.mode!==undefined&&(typeof p.mode!=='string'||!cap.modes||!cap.modes.includes(p.mode)))fail('生成模式不在当前模型支持范围');
  if(cap.protocol!=='video-gateway'&&(p.width!==undefined)!==(p.height!==undefined))fail('宽度和高度必须同时指定');
  if(cap.sizes&&p.width!==undefined&&!cap.sizes.includes(p.width+'x'+p.height))fail('分辨率不在当前模型支持范围');
  if(cap.protocol==='openai-videos'&&p.aspectRatio!==undefined&&p.width!==undefined){const [w,h]=String(p.aspectRatio).split(':').map(Number);if(Number(p.width)*h! !==Number(p.height)*w!)fail('画幅与明确分辨率冲突，请只指定一致的尺寸');}
  if(cap.protocol==='kling-video'&&!isKlingOmni(cap.model)&&hasImageInputs(request.operation)&&p.aspectRatio!==undefined)fail('当前可灵图生视频适配器未验证画幅控制，请由首帧确定画幅');
  if(cap.protocol==='kling-video'&&KLING_PRO_BOOKENDS.has(cap.model)&&request.operation==='first-last-frame-video'&&p.mode==='std')fail('此可灵型号首尾帧仅支持 pro 模式');
  if(cap.protocol==='minimax-video'&&['MiniMax-Hailuo-02','MiniMax-Hailuo-2.3','MiniMax-Hailuo-2.3-Fast'].includes(cap.model)&&Number(p.durationSeconds)===10&&p.resolution==='1080P')fail('此 MiniMax 型号 10 秒视频不支持 1080P');
  if(cap.protocol==='volc-video'&&SEEDANCE_ADAPTIVE_I2V.has(cap.model)&&hasImageInputs(request.operation)&&p.aspectRatio!==undefined&&p.aspectRatio!=='adaptive')fail('Seedance 2.0/2.5/2.6 图生视频及首尾帧只支持 adaptive 画幅');
  if(cap.protocol==='dashscope-video'&&p.seed!==undefined&&(Number(p.seed)<0||Number(p.seed)>2147483647))fail('万相 seed 须为 0–2147483647');
  if(cap.protocol==='gemini-video'&&!isGeminiOmniVideo(cap.model)&&p.seed!==undefined&&(Number(p.seed)<0||Number(p.seed)>4294967295))fail('Veo seed 须为 0–4294967295');
  if(cap.protocol==='gemini-video'&&isGeminiOmniVideo(cap.model)&&request.operation==='first-last-frame-video'&&p.durationSeconds!==undefined&&Number(p.durationSeconds)>10)fail('Gemini Omni 首尾帧插值时长须为 3–10 秒');
  return cap;
}
