import type { ProviderConnection, ModelDefinition } from '../contracts.ts';
import type { MediaArtifact, MediaOperation, RemoteJob } from '../../jobs/contracts.ts';
import { MediaCapabilityError, validateMediaRequest } from '../capabilities.ts';
import type { MediaReferenceInput } from '../capabilities.ts';

export interface AdapterInput {clientRequestId:string;model:ModelDefinition;operation:MediaOperation;prompt:string;inputs:(MediaReferenceInput&{dataUrl:string})[];parameters:Record<string,string|number|boolean>;referenceRoles?:string[];requiresAudio?:boolean}
export interface AdapterContext {connection:ProviderConnection;key?:string;signal:AbortSignal;fetch?:typeof fetch}
export function mediaEndpoint(connection:ProviderConnection,path:string):string {
  const base=connection.baseUrl.replace(/\/+$/,'');
  return base+(connection.protocol==='video-gateway'&&!/\/v1$/.test(base)?'/v1':'')+path;
}
function record(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('媒体接口返回无效对象');return value as Record<string,unknown>;}
function number(value:unknown):number|undefined{return typeof value==='number'&&Number.isFinite(value)?value:undefined;}
export function parseRemoteJob(value:unknown,expectedJobId?:string):RemoteJob {
  const data=record(value);
  if(typeof data.jobId!=='string'||!data.jobId||data.jobId.length>500||data.jobId==='.'||data.jobId==='..'||typeof data.status!=='string'||!['queued','running','succeeded','failed','cancelled'].includes(data.status))throw new Error('媒体网关任务 ID 或状态无效');
  if(expectedJobId!==undefined&&data.jobId!==expectedJobId)throw new Error('媒体网关回执任务 ID 与请求不一致');
  let artifacts:MediaArtifact[]|undefined;
  if(data.artifacts!==undefined){
    if(!Array.isArray(data.artifacts)||data.artifacts.length>8)throw new Error('媒体网关产物数量无效');
    artifacts=data.artifacts.map(raw=>{
      const {url,mimeType,name}=record(raw);
      const address=typeof url==='string'&&url.length<=16000&&/^https?:\/\//i.test(url)&&URL.canParse(url)?new URL(url):undefined;
      if(typeof url!=='string'||!address||address.username||address.password||mimeType!=='video/mp4'&&mimeType!=='video/webm')throw new Error('媒体网关产物地址或类型无效');
      return {url,mimeType,...(typeof name==='string'?{name:name.slice(0,200)}:{})};
    });
  }
  if(data.status==='succeeded'&&!artifacts?.length)throw new Error('媒体网关成功状态缺少产物');
  const progress=number(data.progress);if(data.progress!==undefined&&(progress===undefined||progress<0||progress>1))throw new Error('媒体网关进度应为 0–1');
  let usage:RemoteJob['usage'];
  if(data.usage!==undefined){
    const rawUsage=record(data.usage);
    usage={};
    for(const key of ['inputTokens','outputTokens','cost'] as const){
      const amount=rawUsage[key];
      if(amount===undefined)continue;
      if(typeof amount!=='number'||!Number.isFinite(amount)||amount<0)throw new Error('媒体网关用量无效：'+key);
      usage[key]=amount;
    }
    if(rawUsage.currency!==undefined){
      if(typeof rawUsage.currency!=='string'||!/^[A-Z]{3}$/.test(rawUsage.currency))throw new Error('媒体网关费用币种无效');
      usage.currency=rawUsage.currency;
    }
  }
  return {jobId:data.jobId,status:data.status as RemoteJob['status'],...(progress!==undefined?{progress}:{}),...(artifacts?{artifacts}:{}),...(typeof data.error==='string'?{error:data.error.slice(0,1000)}:{}),...(usage?{usage}:{})};
}
async function request(context:AdapterContext,path:string,body?:unknown,method=body===undefined?'GET':'POST'):Promise<Response>{
  if(context.connection.auth==='bearer'&&!context.key)throw Object.assign(new Error('媒体服务凭据不可用，请配置或解锁后重试'),{code:'NEEDS_CREDENTIALS'});
  return (context.fetch??fetch)(mediaEndpoint(context.connection,path),{method,redirect:'error',headers:{Accept:'application/json',...(body!==undefined?{'Content-Type':'application/json'}:{}),...(context.connection.auth==='bearer'?{Authorization:'Bearer '+context.key}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{}),signal:AbortSignal.any([context.signal,AbortSignal.timeout(context.connection.requestTimeoutMs)])});
}
async function json(response:Response):Promise<unknown>{
  if(!response.ok){
    void response.body?.cancel().catch(()=>{});
    throw Object.assign(new Error('媒体接口请求失败（HTTP '+response.status+'）'),{httpStatus:response.status});
  }
  if(!response.body)throw new Error('媒体接口响应为空');const reader=response.body.getReader();let size=0;const parts:Uint8Array[]=[];
  try{while(true){const next=await reader.read();if(next.done)break;size+=next.value.length;if(size>48*1024*1024)throw new Error('媒体接口 JSON 响应超过 48 MiB');parts.push(next.value);}}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  try{return JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{throw new Error('媒体接口返回无效 JSON');}
}
function parseImageDataUrl(dataUrl:string):{mime:string;base64:string}{
  const match=/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if(!match?.[1]||!match[2])throw new Error('参考图片必须是 PNG、JPEG 或 WebP');
  return {mime:match[1],base64:match[2]};
}
export async function generateImage(context:AdapterContext,input:AdapterInput):Promise<RemoteJob>{
  if(context.connection.protocol!=='images')throw new MediaCapabilityError('图片兼容接口协议不匹配');
  validateMediaRequest({connection:context.connection,model:input.model},input);
  const parameters=input.parameters;
  let response:Response;
  if(input.operation==='image-compose'){
    if(context.connection.auth==='bearer'&&!context.key)throw Object.assign(new Error('媒体服务凭据不可用，请配置或解锁后重试'),{code:'NEEDS_CREDENTIALS'});
    const form=new FormData();
    form.set('model',input.model.model);
    form.set('prompt',input.prompt);
    for(const [index,item] of input.inputs.entries()){
      const parsed=parseImageDataUrl(item.dataUrl);
      const ext=parsed.mime==='image/jpeg'?'jpg':parsed.mime==='image/webp'?'webp':'png';
      form.append('image[]',new Blob([Buffer.from(parsed.base64,'base64')],{type:parsed.mime}),`reference-${index+1}.${ext}`);
    }
    for(const [key,value] of Object.entries(parameters))form.set(key,String(value));
    response=await (context.fetch??fetch)(mediaEndpoint(context.connection,'/images/edits'),{method:'POST',redirect:'error',headers:{Accept:'application/json',...(context.connection.auth==='bearer'?{Authorization:'Bearer '+context.key}:{})},body:form,signal:AbortSignal.any([context.signal,AbortSignal.timeout(context.connection.requestTimeoutMs)])});
  }else{
    response=await request(context,'/images/generations',{...parameters,model:input.model.model,prompt:input.prompt});
  }
  const data=record(await json(response));
  if(!Array.isArray(data.data)||!data.data.length||data.data.length>4)throw new Error('生图接口没有返回有效产物');
  const outputFormat=typeof data.output_format==='string'?data.output_format:typeof parameters.output_format==='string'?parameters.output_format:'';
  const mimeType=outputFormat==='jpeg'||outputFormat==='jpg'?'image/jpeg':outputFormat==='webp'?'image/webp':'image/png';
  const artifacts=data.data.map(raw=>{const artifact=record(raw);if(typeof artifact.b64_json==='string'&&/^[A-Za-z0-9+/]+={0,2}$/.test(artifact.b64_json))return {base64:artifact.b64_json,mimeType};
    if(typeof artifact.url==='string')return {url:artifact.url,mimeType};throw new Error('生图产物缺少 URL 或 Base64');});
  return {jobId:input.clientRequestId,status:'succeeded',artifacts,...(data.usage&&typeof data.usage==='object'?{usage:Object.fromEntries(Object.entries(data.usage as Record<string,unknown>).filter(([key,value])=>['input_tokens','output_tokens','total_tokens','cost'].includes(key)&&typeof value==='number'&&Number.isFinite(value)&&value>=0||key==='currency'&&typeof value==='string'&&/^[A-Z]{3}$/.test(value)))}:{})};
}
function requireVideoGateway(context:AdapterContext):void {
  if(context.connection.protocol!=='video-gateway')throw new MediaCapabilityError('媒体网关协议不匹配');
}
function videoJobPath(context:AdapterContext,jobId:string):string {
  requireVideoGateway(context);
  if(typeof jobId!=='string'||!jobId||jobId.length>500||jobId==='.'||jobId==='..')throw new MediaCapabilityError('媒体网关任务 ID 无效');
  return '/media/jobs/'+encodeURIComponent(jobId);
}
export async function submitVideo(context:AdapterContext,input:AdapterInput):Promise<RemoteJob>{
  requireVideoGateway(context);
  validateMediaRequest({connection:context.connection,model:input.model},input);
  if(typeof input.clientRequestId!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(input.clientRequestId))throw new MediaCapabilityError('稳定生成请求 ID 无效');
  if(typeof input.model.model!=='string'||!input.model.model.trim()||Array.from(input.model.model).length>200)throw new MediaCapabilityError('媒体网关模型 ID 无效');
  if(typeof input.prompt!=='string'||!input.prompt.trim()||Array.from(input.prompt).length>20000)throw new MediaCapabilityError('媒体网关提示词须为 1–20000 字符');
  if(!Array.isArray(input.inputs)||!input.parameters)throw new MediaCapabilityError('媒体网关缺少参考素材列表或生成参数');
  // v1 wire format stays unchanged; role validation is local, not an undeclared gateway extension.
  const inputs=input.inputs.map(({type,dataUrl})=>({type,dataUrl}));
  return parseRemoteJob(await json(await request(context,'/media/jobs',{clientRequestId:input.clientRequestId,model:input.model.model,operation:input.operation,prompt:input.prompt,inputs,parameters:input.parameters})));
}
export async function getVideo(context:AdapterContext,jobId:string):Promise<RemoteJob>{return parseRemoteJob(await json(await request(context,videoJobPath(context,jobId))),jobId);}
export async function lookupVideo(context:AdapterContext,clientRequestId:string):Promise<RemoteJob|null>{
  requireVideoGateway(context);
  const response=await request(context,'/media/jobs?clientRequestId='+encodeURIComponent(clientRequestId));
  if(response.status===404){void response.body?.cancel().catch(()=>{});return null;}
  const data=await json(response);if(data===null)return null;return parseRemoteJob(data);
}
export async function cancelVideo(context:AdapterContext,jobId:string):Promise<RemoteJob>{return parseRemoteJob(await json(await request(context,videoJobPath(context,jobId)+'/cancel',{})),jobId);}
