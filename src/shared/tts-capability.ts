import {getSpeechModelProfile} from '../models/capabilities.ts';
import type {ModelDefinition, ProviderConnection} from '../models/contracts.ts';
import type {EnvironmentInfo, SpeechResponseFormat, TtsSettings} from './types.ts';

const CLONE_AUDIO_DATA_URI=/^data:audio\/(?:wav|mpeg|mp3);base64,([A-Za-z0-9+/]+={0,2})$/;
const OPENAI_FORMATS:readonly SpeechResponseFormat[]=['wav','mp3','opus','aac','flac'];
const MIMO_FORMATS:readonly SpeechResponseFormat[]=['wav','mp3'];
const OPENAI_MODELS=new Set(['tts-1','tts-1-hd','gpt-4o-mini-tts','gpt-4o-mini-tts-2025-03-20','gpt-4o-mini-tts-2025-12-15']);
const SPEECH_PARAMETERS=new Set(['voice','instructions','speed','responseFormat','response_format']);

export function defaultTtsSettings(environment:Pick<EnvironmentInfo,'localSpeechAvailable'>):TtsSettings {
  return {endpoint:environment.localSpeechAvailable?'local:say':'',model:'',voice:'',speed:1,enabled:false};
}

/** Describe the configured speech capability without changing saved settings. */
export function ttsCapability(settings:Pick<TtsSettings,'endpoint'>|undefined,environment:Pick<EnvironmentInfo,'localSpeechAvailable'>):{available:boolean;message:string} {
  if(settings?.endpoint==='local:say'&&!environment.localSpeechAvailable)return {available:false,message:'当前系统没有可用的本机语音服务。可导入音频，或配置自己的语音接口。'};
  if(!settings?.endpoint.trim())return {available:false,message:'请填写自己的语音接口地址；导入音频无需配音服务。'};
  return {available:true,message:''};
}

export function speechEndpoint(endpoint:string,kind:'openai-speech'|'mimo'):URL {
  let url:URL;
  try{url=new URL(endpoint);}catch{throw new Error('语音端点须为有效的 HTTP 或 HTTPS 地址');}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.hash)throw new Error('语音端点须为无凭据或片段的 HTTP(S) 地址');
  const route=kind==='mimo'?'/chat/completions':'/audio/speech';
  const pathname=url.pathname.replace(/\/+$/,'');
  if(!pathname.endsWith(route)&&/(?:\/chat\/completions|\/audio\/speech)$/.test(pathname))throw new Error('语音端点与配音模型协议不匹配');
  url.pathname=pathname.endsWith(route)?pathname:pathname+route;
  return url;
}

export function speechSettingsForBinding(connection:ProviderConnection,model:ModelDefinition):TtsSettings {
  if(!model.inputModalities.includes('text')||!model.outputModalities.includes('audio'))throw new Error('配音模型需要声明文本输入和音频输出');
  const profile=getSpeechModelProfile(connection.protocol,model.model);
  if(profile.kind==='mimo-voiceclone')throw new Error('模型中心暂无专用的参考音频存储，无法绑定 MiMo 音色克隆模型。');
  const p=model.parameters;
  if(Object.keys(p).some(key=>!SPEECH_PARAMETERS.has(key)))throw new Error('配音模型包含当前适配器不支持的参数');
  if(p.voice!==undefined&&typeof p.voice!=='string')throw new Error('配音音色须为文本');
  if(Object.values(p).some(value=>typeof value==='string'&&/^data:audio\//i.test(value.trim())))throw new Error('模型参数不可包含参考音频。');
  if(p.instructions!==undefined&&typeof p.instructions!=='string')throw new Error('配音风格指令须为文本');
  if(p.speed!==undefined&&typeof p.speed!=='number')throw new Error('配音速度须为数字');
  if(p.responseFormat!==undefined&&p.response_format!==undefined&&p.responseFormat!==p.response_format)throw new Error('配音参数 responseFormat 与 response_format 的值冲突');
  const responseFormat=p.responseFormat??p.response_format;
  const allowed=profile.kind==='openai-speech'?OPENAI_FORMATS:MIMO_FORMATS;
  if(responseFormat!==undefined&&!allowed.includes(responseFormat as SpeechResponseFormat))throw new Error('配音输出格式须为 '+allowed.join('、'));
  const settings:TtsSettings={endpoint:connection.baseUrl,model:model.model,voice:p.voice??'',instructions:p.instructions,
    speed:p.speed??1,responseFormat:responseFormat as SpeechResponseFormat|undefined,
    protocol:profile.kind==='openai-speech'?'speech':'mimo-speech',enabled:true,requestTimeoutMs:connection.requestTimeoutMs};
  validateTtsSettings(settings,{localSpeechAvailable:false});
  return settings;
}

export function validateTtsSettings(settings:TtsSettings,environment:Pick<EnvironmentInfo,'localSpeechAvailable'>):void {
  if(typeof settings.endpoint!=='string'||typeof settings.model!=='string'||typeof settings.voice!=='string'||typeof settings.enabled!=='boolean')throw new Error('配音服务配置无效');
  if(!Number.isFinite(settings.speed)||settings.speed<.25||settings.speed>4)throw new Error('配音速度须为 0.25–4');
  if(settings.requestTimeoutMs!==undefined&&(!Number.isSafeInteger(settings.requestTimeoutMs)||settings.requestTimeoutMs<1||settings.requestTimeoutMs>900000))throw new Error('配音超时须为 1–900000 毫秒');
  if(!settings.enabled)return;
  const capability=ttsCapability(settings,environment);if(!capability.available)throw new Error(capability.message);
  if(settings.endpoint==='local:say')return;
  if(settings.protocol!==undefined&&settings.protocol!=='speech'&&settings.protocol!=='mimo-speech')throw new Error('配音协议无效');
  if(!settings.model.trim())throw new Error('请填写配音模型和声音 ID');
  if(settings.instructions!==undefined&&typeof settings.instructions!=='string')throw new Error('配音风格指令须为文本');
  const model=settings.model.trim(),voice=settings.voice.trim(),instructions=settings.instructions?.trim();
  const profile=getSpeechModelProfile(settings.protocol??'speech',model);
  speechEndpoint(settings.endpoint,profile.kind==='openai-speech'?'openai-speech':'mimo');
  const allowed=profile.kind==='openai-speech'?OPENAI_FORMATS:MIMO_FORMATS;
  if(settings.responseFormat!==undefined&&!allowed.includes(settings.responseFormat))throw new Error('配音输出格式须为 '+allowed.join('、'));
  if(!profile.supportsSpeed&&settings.speed!==1)throw new Error('MiMo 配音接口不支持独立语速参数，请使用风格指令');
  if(!profile.supportsInstructions&&instructions)throw new Error('此配音模型不支持风格指令');
  if(OPENAI_MODELS.has(model)&&instructions&&Array.from(instructions).length>4096)throw new Error('配音风格指令不能超过 4096 个字符');
  if(profile.kind==='mimo-voicedesign'){
    if(!instructions&&!voice)throw new Error('MiMo 音色设计模型需要填写音色/风格描述');
    if(instructions&&voice&&instructions!==voice)throw new Error('MiMo 音色设计请只填写风格指令或旧版音色描述');
  }else if(profile.kind==='mimo-voiceclone'){
    const base64=CLONE_AUDIO_DATA_URI.exec(voice)?.[1];
    if(!base64||base64.length%4===1||(base64.endsWith('=')&&base64.length%4!==0))throw new Error('MiMo 音色克隆需要 WAV/MP3 Base64 Data URI 参考音频');
    if(base64.length>10_000_000)throw new Error('MiMo 音色克隆样本的 Base64 编码不能超过 10 MB');
  }else if(profile.kind==='mimo-preset'&&model==='mimo-v2.5-tts'&&voice&&!profile.presetVoices.includes(voice)){
    throw new Error('MiMo V2.5 预置音色无效');
  }else if(profile.requiresVoice&&!voice){
    throw new Error('请填写配音模型和声音 ID');
  }
}

export function validateSpeechText(text:string,settings:Pick<TtsSettings,'endpoint'|'model'|'protocol'>):void {
  if(typeof text!=='string'||!text.trim())throw new Error('配音文本不能为空');
  if(settings.endpoint!=='local:say'&&getSpeechModelProfile(settings.protocol??'speech',settings.model.trim()).kind==='openai-speech'&&OPENAI_MODELS.has(settings.model.trim())&&Array.from(text).length>4096){
    throw new Error('配音文本不能超过 4096 个字符');
  }
}
