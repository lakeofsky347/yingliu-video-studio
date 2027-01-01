import {t, useLocale, systemMessage} from './i18n.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { StudioApi } from '../shared/types.ts';
import type { ConnectionInput, ModelDefinition, ModelDiscoveryResult, ModelProtocol, ModelRole, ProviderConnection, RegistrySnapshot } from '../models/contracts.ts';
import { protocolInfo, protocolKind, protocolOutput, protocolsOf, roleKind, type MediaKind } from '../models/protocols.ts';
import { getMediaCapabilities, getSpeechModelProfile, recommendedInputModalities } from '../models/capabilities.ts';
import type { MediaOperation } from '../jobs/contracts.ts';
import { StudioRequestError } from './controller.ts';

const roleNames:Record<ModelRole,string>={director:'导演与讨论',scene:'场景代码',vision:'关键帧视觉检查',image:'图片生成',video:'视频生成',speech:'配音'};
const kindNames:Record<MediaKind,string>={image:'图片',video:'视频',speech:'配音',text:'文本与视觉'};
const operationLabels:Record<MediaOperation,string>={'text-to-image':'文生图','image-compose':'图片编辑与多图融合','text-to-video':'文生视频','image-to-video':'图生视频','first-last-frame-video':'首尾帧','lip-sync-video':'口型同步'};
const emptyCatalog:RegistrySnapshot={version:1,connections:[],models:[],roles:[]};
const freshConnection=(kind:MediaKind):ConnectionInput=>{const protocol=protocolsOf(kind)[0]?.id??'images';return {name:'',protocol,baseUrl:protocolInfo(protocol).baseUrl,auth:'bearer',enabled:true,requestTimeoutMs:90000,concurrency:2};};
const connectionForm=({id,name,protocol,baseUrl,auth,enabled,requestTimeoutMs,concurrency}:ProviderConnection):ConnectionInput=>({id,name,protocol,baseUrl,auth,enabled,requestTimeoutMs,concurrency});
import {modelsChanged} from './media-catalog.ts';
const discoveryErrorCodes=new Set(['MODEL_DISCOVERY_UNSUPPORTED','MODEL_CONNECTION_CHANGED','MODEL_DISCOVERY_AUTH','MODEL_DISCOVERY_FAILED','MODEL_DISCOVERY_TIMEOUT']);
type DiscoveryState={connectionId:string;revision:number}&(
  {status:'loading'}|{status:'ready';result:ModelDiscoveryResult}|{status:'error';message:string}
);

function parseParamsObject(raw:string):Record<string,string|number|boolean>|null{
  try{
    const parsed=JSON.parse(raw||'{}');
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return null;
    return parsed as Record<string,string|number|boolean>;
  }catch{
    return null;
  }
}

export interface ModelCenterProps {api:StudioApi;blocked?:boolean;onChanged?:()=>Promise<void>;mediaOnly?:boolean}
/** Only non-secret configuration is read back. A key is an explicit one-way form field. */
export function ModelCenter({api,blocked=false,onChanged,mediaOnly=false}:ModelCenterProps){
  useLocale();
  const [kind,setKind]=useState<MediaKind>('image');
  const [catalog,setCatalog]=useState<RegistrySnapshot>(emptyCatalog),[connection,setConnection]=useState<ConnectionInput>(()=>freshConnection('image'));
  const [apiKey,setApiKey]=useState(''),[modelId,setModelId]=useState(''),[modelName,setModelName]=useState(''),[displayName,setDisplayName]=useState('');
  const [vision,setVision]=useState(false),[visionTouched,setVisionTouched]=useState(false),[imageSending,setImageSending]=useState(false),[modelEnabled,setModelEnabled]=useState(true),[parameters,setParameters]=useState('{}');
  const [busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [discovery,setDiscovery]=useState<DiscoveryState|null>(null);
  const lifecycle=useRef(0),listRequest=useRef(0),discoveryRequest=useRef(0),source=useRef(Symbol());
  const selected=catalog.connections.find(value=>value.id===connection.id),disabled=blocked||busy;
  const activeProtocol:ModelProtocol=connection.protocol??'images';
  const activeKind=protocolKind(activeProtocol);
  const isSpeech=activeKind==='speech';
  const canClearKey=selected?.hasKey||selected?.credentialStatus?.hasStoredKey||selected?.auth==='none';
  const supportsDiscovery=!!protocolInfo(activeProtocol).modelDiscovery;
  const changedEndpoint=!!selected&&(selected.baseUrl!==connection.baseUrl||selected.auth!==connection.auth||!!apiKey.trim());
  const canDiscover=!!selected&&supportsDiscovery&&!changedEndpoint&&(selected.auth==='none'||selected.hasKey);
  const directory=discovery&&discovery.connectionId===selected?.id&&discovery.revision===selected.revision&&!changedEndpoint?discovery:null;
  const kinds=(Object.keys(kindNames) as MediaKind[]).filter(item=>!mediaOnly||item!=='text');
  const connections=catalog.connections.filter(value=>protocolKind(value.protocol)===kind);
  const models=catalog.models.filter(value=>value.connectionId===connection.id);
  const pool=catalog.models.filter(model=>catalog.connections.some(item=>item.id===model.connectionId&&protocolKind(item.protocol)===kind));
  const roles=(Object.keys(roleNames) as ModelRole[]).filter(role=>roleKind(role)===kind);

  const parsedParams=useMemo(()=>parseParamsObject(parameters),[parameters]);
  const previewCap=useMemo(()=>{
    if(isSpeech||activeProtocol==='chat-completions'||!modelName.trim())return null;
    const output=protocolOutput(activeProtocol);
    const inputModalities=activeProtocol==='replicate-lipsync'?['video','audio'] as const:vision?['text','image'] as const:['text'] as const;
    return getMediaCapabilities({
      connection:{id:connection.id||'preview',name:connection.name||'preview',protocol:activeProtocol,baseUrl:connection.baseUrl||'https://preview.invalid',auth:connection.auth??'bearer',credentialRef:'preview',enabled:true,revision:1,requestTimeoutMs:90000,concurrency:2},
      model:{id:modelId||'preview',connectionId:connection.id||'preview',model:modelName.trim(),name:displayName.trim()||modelName.trim(),enabled:true,inputModalities:[...inputModalities],outputModalities:[output],parameters:parsedParams??{}},
    });
  },[isSpeech,activeProtocol,modelName,connection.id,connection.name,connection.baseUrl,connection.auth,modelId,displayName,vision,parsedParams]);
  const speechProfile=useMemo(()=>isSpeech?getSpeechModelProfile(activeProtocol,modelName.trim()):null,[isSpeech,activeProtocol,modelName]);
  const modeKey=previewCap?.parameters.includes('syncMode')?'syncMode':'mode';
  const supportsImageInput=activeProtocol==='chat-completions'||activeKind==='image'||(activeKind==='video'&&activeProtocol!=='replicate-lipsync');

  function patchParam(key:string,value:string|number|boolean|undefined){
    const next={...(parsedParams??{})};
    if(value===undefined||value==='')delete next[key];
    else next[key]=value;
    setParameters(JSON.stringify(next,null,2));
  }
  function applyRecommendedVision(protocol:ModelProtocol,name:string){
    if(modelId||visionTouched)return;
    setVision(recommendedInputModalities(protocol,name.trim()).includes('image'));
  }

  async function refresh(){
    const request=++listRequest.current;
    const next=await api.call<RegistrySnapshot>('models.list');
    if(request===listRequest.current)setCatalog(next);
  }
  useEffect(()=>{
    const current=lifecycle.current;
    void refresh().catch(cause=>{if(current===lifecycle.current)setError(cause instanceof Error?cause.message:"读取模型配置失败");})
      .finally(()=>{if(current===lifecycle.current)setLoading(false);});
    const changed=(event:Event)=>{
      if((event as CustomEvent).detail!==source.current)void refresh().catch(()=>{});
    };
    window.addEventListener(modelsChanged,changed);
    return()=>{
      window.removeEventListener(modelsChanged,changed);
      lifecycle.current++;
      listRequest.current++;
      discoveryRequest.current++;
    };
  },[api]);
  function resetDiscovery(){discoveryRequest.current++;setDiscovery(null);}
  async function discover(saved:ProviderConnection){
    const request=++discoveryRequest.current;
    const entry={connectionId:saved.id,revision:saved.revision};
    setDiscovery({...entry,status:'loading'});
    try{
      const result=await api.call<ModelDiscoveryResult>('models.discover',{connectionId:saved.id,expectedRevision:saved.revision});
      if(request===discoveryRequest.current)setDiscovery({...entry,status:'ready',result});
    }catch(cause){
      if(request!==discoveryRequest.current)return;
      const detail=cause instanceof StudioRequestError&&discoveryErrorCodes.has(cause.code)?cause.message:"请检查地址、API Key 和目录权限，或手动填写模型 ID。";
      setDiscovery({...entry,status:'error',message:detail});
    }
  }
  function resetModel(protocol:ModelProtocol=activeProtocol){
    setModelId('');setModelName('');setDisplayName('');
    setVision(recommendedInputModalities(protocol,'').includes('image'));
    setVisionTouched(false);
    setImageSending(false);setModelEnabled(true);setParameters('{}');
  }
  function chooseConnection(id:string){
    const current=catalog.connections.find(value=>value.id===id);
    resetDiscovery();
    const nextConn=current?connectionForm(current):freshConnection(kind);
    setConnection(nextConn);setApiKey('');setError('');setNotice('');
    resetModel(nextConn.protocol??'images');
  }
  function chooseKind(next:MediaKind){
    setKind(next);
    if(!connection.id||protocolKind(connection.protocol??'images')!==next){
      resetDiscovery();
      const nextConn=freshConnection(next);
      setConnection(nextConn);setApiKey('');
      resetModel(nextConn.protocol??'images');
    }
  }
  async function perform(work:()=>Promise<void>,message:string){
    const current=lifecycle.current;
    setBusy(true);setError('');setNotice('');
    try{
      await work();
      window.dispatchEvent(new CustomEvent(modelsChanged,{detail:source.current}));
      if(current!==lifecycle.current)return;
      await refresh();
      if(current!==lifecycle.current)return;
      await onChanged?.();
      if(current===lifecycle.current)setNotice(message);
    }catch(cause){
      if(current!==lifecycle.current)return;
      let text=cause instanceof Error?cause.message:"配置操作失败";
      const key=apiKey.trim();
      if(key)text=text.split(key).join('[redacted]');
      setError(text);
    }finally{if(current===lifecycle.current)setBusy(false);}
  }
  async function saveConnection(){
    const current=lifecycle.current;
    await perform(async()=>{
      const key=connection.auth==='bearer'?apiKey.trim():'';
      const saved=await api.call<ProviderConnection>('models.connection.save',{...connection,...(key?{apiKey:key}:{})});
      if(current!==lifecycle.current)return;
      const keylessChanged=saved.auth==='none'&&(!selected||selected.auth!==saved.auth||selected.baseUrl!==saved.baseUrl);
      setConnection(connectionForm(saved));setApiKey('');
      if(protocolInfo(saved.protocol).modelDiscovery&&(key||keylessChanged))void discover(saved);
      else if(selected?.id===saved.id&&selected.baseUrl===saved.baseUrl&&selected.auth===saved.auth&&directory?.status==='ready')setDiscovery({...directory,revision:saved.revision});
      else resetDiscovery();
    },"连接已保存。");
  }
  function editModel(model:ModelDefinition){setModelId(model.id);setModelName(model.model);setDisplayName(model.name);setVision(model.inputModalities.includes('image'));setVisionTouched(true);setImageSending(model.parameters.enableVision===true);setModelEnabled(model.enabled);setParameters(JSON.stringify(model.parameters,null,2));}
  function chooseDiscovered(id:string){
    if(directory?.status!=='ready')return;
    const candidate=directory.result.models.find(model=>model.id===id);
    if(!candidate)return;
    const registered=models.find(model=>model.model===id);
    if(registered){editModel(registered);return;}
    setModelId('');setModelName(candidate.id);setDisplayName(candidate.name);
    setVision(recommendedInputModalities(activeProtocol,candidate.id).includes('image'));
    setVisionTouched(false);setImageSending(false);setModelEnabled(true);setParameters('{}');
  }
  async function saveModel(){await perform(async()=>{if(!connection.id)throw new Error("请先保存连接");const config=JSON.parse(parameters||'{}');if(!config||typeof config!=='object'||Array.isArray(config))throw new Error("模型参数须为 JSON 对象");const output=protocolOutput(activeProtocol);const saved=await api.call<ModelDefinition>('models.model.save',{...(modelId?{id:modelId}:{}),connectionId:connection.id,model:modelName.trim(),name:displayName.trim()||modelName.trim(),enabled:modelEnabled,inputModalities:activeProtocol==='replicate-lipsync'?['video','audio']:vision?['text','image']:['text'],outputModalities:[output],parameters:{...config,...(activeProtocol==='chat-completions'?{enableVision:vision&&imageSending}:{})}});editModel(saved);},"模型已保存。");}
  async function checkConnection(){if(!connection.id)return;setBusy(true);setError('');setNotice('');try{const result=await api.call<{ok:boolean;message:string}>('models.check',{connectionId:connection.id});if(result.ok)setNotice(result.message);else setError(result.message);}catch(cause){setError(cause instanceof Error?cause.message:"连接检查失败");}finally{setBusy(false);}}
  const voiceListId=`vs-voices-${activeProtocol}`;
  return <section className="vs-model-center" aria-label={t("模型中心")}>
    <div className="vs-media-heading"><div><h3>{mediaOnly?t("媒体模型池"):t("模型中心")}</h3><p>{mediaOnly?t("按图片、视频、配音分类接入多个服务商。文本创作仍使用 DSH 模型。"):t("按类型管理多个服务商和模型，再为每个角色指定默认模型。")}</p></div><button disabled={disabled} onClick={()=>chooseConnection('')}>{t("新增连接")}</button></div>
    {loading&&<p role="status">{t("正在读取模型连接…")}</p>}
    {error&&<p className="vs-inline-error" role="alert">{systemMessage(error)}</p>}{notice&&<p className="vs-media-success" role="status">{systemMessage(notice)}</p>}
    <div className="vs-model-kinds" role="tablist" aria-label={t("模型类型")}>{kinds.map(item=><button key={item} type="button" role="tab" aria-selected={kind===item} className={kind===item?'is-active':''} disabled={disabled} onClick={()=>chooseKind(item)}>{t(kindNames[item])}</button>)}</div>
    <div className="vs-provider-list" aria-label={t("服务商列表")}>{connections.map(item=><button key={item.id} type="button" className={connection.id===item.id?'is-active':''} disabled={disabled} onClick={()=>chooseConnection(item.id)}><span>{item.name}{item.enabled?'':t("（已停用）")}</span><small>{t(protocolInfo(item.protocol).label)}</small></button>)}{!connections.length&&<p className="vs-model-pool-note">{t("这个类型还没有服务商。可以新增多个连接，模型会进入同一类型的池。")}</p>}</div>
    <section className="vs-model-pool" aria-label={t("模型池")}><div className="vs-media-heading"><div><h4>{t("{kind}模型池 · {count}",{kind:t(kindNames[kind]),count:pool.length})}</h4><p className="vs-model-pool-note">{t("生成时可以改选池中的其他模型。默认模型只在没有指定时使用。")}</p></div></div>{pool.map(model=>{const provider=catalog.connections.find(item=>item.id===model.connectionId);return <div className="vs-pool-row" key={model.id}><span><strong>{model.name}</strong><small>{provider?.name} · {model.model}{model.enabled?'':t(" · 已停用")}</small></span><button type="button" disabled={disabled} onClick={()=>{if(!provider)return;chooseConnection(provider.id);editModel(model);}}>{t("编辑")}</button></div>;})}{!pool.length&&<p className="vs-model-pool-note">{t("池里还没有{kind}模型。先保存服务商，再添加模型 ID。",{kind:t(kindNames[kind])})}</p>}</section>
    <div className="vs-model-center-grid"><div>
      <label className="vs-field"><span>{t("已保存的连接")}</span><select aria-label={t("已保存的模型连接")} value={connection.id||''} disabled={disabled} onChange={event=>chooseConnection(event.target.value)}><option value="">{t("新连接")}</option>{connections.map(value=><option key={value.id} value={value.id}>{value.name}{value.enabled?'':t("（已停用）")}</option>)}</select></label>
      <div className="vs-field-pair"><label className="vs-field"><span>{t("连接名称")}</span><input aria-label={t("连接名称")} value={connection.name||''} disabled={disabled} onChange={event=>setConnection({...connection,name:event.target.value})}/></label><label className="vs-field"><span>{t("接口协议")}</span><select aria-label={t("接口协议")} value={connection.protocol} disabled={disabled||!!connection.id} onChange={event=>{const protocol=event.target.value as ModelProtocol;const previous=connection.protocol?protocolInfo(connection.protocol).baseUrl:'';setConnection({...connection,protocol,baseUrl:!connection.baseUrl||connection.baseUrl===previous?protocolInfo(protocol).baseUrl:connection.baseUrl});setApiKey('');resetDiscovery();resetModel(protocol);}}>{protocolsOf(kind).map(protocol=><option key={protocol.id} value={protocol.id}>{t(protocol.vendor)} · {t(protocol.label)}</option>)}</select></label></div>
      <label className="vs-field"><span>API Base URL</span><input aria-label={t("模型连接地址")} type="url" placeholder="https://your-service.example/v1" value={connection.baseUrl||''} disabled={disabled} onChange={event=>{setConnection({...connection,baseUrl:event.target.value});resetDiscovery();}}/><small>{connection.protocol?t(protocolInfo(connection.protocol).summary):t("选择协议后会填入该服务的官方根地址，区域域名可以改。")}</small></label>
      <div className="vs-field-pair"><label className="vs-field"><span>{t("认证方式")}</span><select aria-label={t("模型认证方式")} value={connection.auth} disabled={disabled} onChange={event=>{setConnection({...connection,auth:event.target.value as 'bearer'|'none'});setApiKey('');resetDiscovery();}}><option value="bearer">API Key</option><option value="none">{t("无需密钥")}</option></select></label><label className="vs-field"><span>API Key{selected?.hasKey?t("（已保存）"):''}</span><input aria-label={t("模型连接 API Key")} type="password" autoComplete="new-password" value={apiKey} disabled={disabled||connection.auth==='none'||selected?.credentialStatus?.available===false} placeholder={selected?.hasKey?t("留空保留原密钥"):t("仅在保存时提交，不回显")} onChange={event=>{setApiKey(event.target.value);resetDiscovery();}}/></label></div>
      {selected?.credentialStatus?.error&&<p className="vs-inline-error">{systemMessage(selected.credentialStatus.error)}</p>}
      <div className="vs-field-pair"><label className="vs-field"><span>{t("请求超时（秒）")}</span><input aria-label={t("连接请求超时")} type="number" min="5" max="900" value={(connection.requestTimeoutMs??90000)/1000} disabled={disabled} onChange={event=>setConnection({...connection,requestTimeoutMs:Number(event.target.value)*1000})}/></label><label className="vs-field"><span>{t("最大并发任务")}</span><input aria-label={t("连接最大并发")} type="number" min="1" max="16" value={connection.concurrency??2} disabled={disabled} onChange={event=>setConnection({...connection,concurrency:Number(event.target.value)})}/></label></div>
      <label className="vs-media-check"><input type="checkbox" checked={connection.enabled!==false} disabled={disabled} onChange={event=>setConnection({...connection,enabled:event.target.checked})}/>{t("启用此连接")}</label>
      <div className="vs-media-actions"><button disabled={disabled||!connection.name?.trim()||!connection.baseUrl?.trim()} onClick={()=>void saveConnection()}>{t("保存连接")}</button><button disabled={disabled||!connection.id} onClick={()=>void checkConnection()}>{t("检查已保存连接")}</button>{connection.id&&<><button disabled={disabled||!canClearKey} onClick={()=>{resetDiscovery();void perform(async()=>{await api.call('models.connection.save',{id:connection.id,apiKey:''});setApiKey('');},"密钥已清除。");}}>{t("清除密钥")}</button><button className="vs-danger" disabled={disabled} onClick={()=>{resetDiscovery();void perform(async()=>{await api.call('models.connection.remove',{id:connection.id});chooseConnection('');},"连接及其模型配置已删除。");}}>{t("删除连接")}</button></>}</div>
      <p className="vs-media-help">{t("连接检查不会执行模型生成。正在使用的连接由任务服务保护。")}</p>
    </div><div>
      <div className="vs-media-heading"><h4>{t("连接中的模型")}</h4><button disabled={disabled||!connection.id} onClick={()=>resetModel(activeProtocol)}>{t("新增模型")}</button></div>
      {!connection.id?<p className="vs-media-help">{supportsDiscovery?t("填入 API Key 并保存连接后，会自动拉取模型列表。"):t("先保存连接，再手动填写模型 ID。")}</p>:<>
        <section className="vs-model-discovery" aria-label={t("服务商模型目录")}>
          {supportsDiscovery?<>
            <div className="vs-media-actions"><button type="button" disabled={disabled||!canDiscover||directory?.status==='loading'} onClick={()=>{if(canDiscover)void discover(selected);}}>{t("拉取模型列表")}</button></div>
            {changedEndpoint&&<p className="vs-media-help">{t("请先保存地址或凭据的更改。")}</p>}
            {!changedEndpoint&&selected?.auth==='bearer'&&!selected.hasKey&&<p className="vs-media-help">{t("填入 API Key 并保存连接后即可拉取。")}</p>}
            {directory?.status==='ready'&&<p className="vs-media-help">{t("目录仅列出候选型号。请核对生成方式、参数和账号权限。")}</p>}
            {directory?.status==='loading'&&<p role="status">{t("正在拉取模型列表…")}</p>}
            {directory?.status==='error'&&<p className="vs-inline-error" role="alert">{t("拉取模型列表失败。{detail}",{detail:systemMessage(directory.message)})}</p>}
            {directory?.status==='ready'&&(directory.result.models.length?<label className="vs-field">
              <span>{t("从服务商列表选择模型")}</span>
              <select aria-label={t("从服务商列表选择模型")} value={directory.result.models.some(model=>model.id===modelName)?modelName:''} disabled={disabled} onChange={event=>chooseDiscovered(event.target.value)}>
                <option value="">{t("选择模型…")}</option>
                {directory.result.models.map(model=><option key={model.id} value={model.id}>{model.name===model.id?model.id:`${model.name} · ${model.id}`}</option>)}
              </select>
              <small>{directory.result.truncated?t("当前显示目录的部分结果。"):''}{t("请选择适用于当前协议的模型，然后保存。")}</small>
            </label>:<p role="status" className="vs-media-help">{t("服务商未返回可选模型，可手动填写模型 ID。")}</p>)}
          </>:<p className="vs-media-help">{t("此接口协议需手动填写模型 ID。")}</p>}
        </section>
        <label className="vs-field"><span>{t("选择要编辑的模型")}</span><select aria-label={t("编辑已保存模型")} value={modelId} disabled={disabled} onChange={event=>{const model=models.find(value=>value.id===event.target.value);model?editModel(model):resetModel(activeProtocol);}}><option value="">{t("新模型")}</option>{models.map(model=><option key={model.id} value={model.id}>{model.name}</option>)}</select></label>
        <div className="vs-field-pair"><label className="vs-field"><span>{t("服务端模型 ID")}</span><input aria-label={t("服务端模型 ID")} value={modelName} disabled={disabled} onChange={event=>{const next=event.target.value;setModelName(next);applyRecommendedVision(activeProtocol,next);}}/></label><label className="vs-field"><span>{t("显示名称")}</span><input aria-label={t("模型显示名称")} value={displayName} disabled={disabled} onChange={event=>setDisplayName(event.target.value)}/></label></div>
        {supportsImageInput&&<label className="vs-media-check"><input type="checkbox" checked={vision} disabled={disabled} onChange={event=>{setVisionTouched(true);setVision(event.target.checked);}}/>{activeKind==='video'?t("支持参考图片输入（图生视频）"):activeKind==='image'?t("支持图片编辑或多图融合输入"):t("支持图片理解")}</label>}
        {activeProtocol==='chat-completions'&&<label className="vs-media-check"><input type="checkbox" checked={imageSending&&vision} disabled={disabled||!vision} onChange={event=>setImageSending(event.target.checked)}/>{t("允许向此模型发送本轮明确选择的图片")}</label>}
        <label className="vs-media-check"><input type="checkbox" checked={modelEnabled} disabled={disabled} onChange={event=>setModelEnabled(event.target.checked)}/>{t("启用此模型")}</label>
        {previewCap&&<div className="vs-media-advanced" aria-label={t("模型能力预览")}>
          <p className="vs-media-help">
            <strong>{previewCap.verification.level==='documentation-checked'?t("已对照官方文档"):t("协议契约")}</strong>
            {' · '}
            {previewCap.operations.length?previewCap.operations.map(op=>t(operationLabels[op])).join(' / '):t("无可用生成操作")}
            {previewCap.duration?` · ${previewCap.duration.min}–${previewCap.duration.max}s`:''}
            {previewCap.resolutions?.length?` · ${previewCap.resolutions.join('/')}`:''}
            {previewCap.audio.output==='native'?` · ${t("原生音轨")}`:''}
          </p>
          {previewCap.verification.notes.slice(1).map((note,index)=><p key={index} className="vs-media-help">{systemMessage(note)}</p>)}
        </div>}
        {speechProfile&&<p className="vs-media-help">{speechProfile.supportsCloneAudioDataUri?t("模型中心暂不支持存储克隆音频，请勿在参数中填写参考音频。"):systemMessage(speechProfile.note)}</p>}
        <details className="vs-media-advanced" open={!!speechProfile}><summary>{t("模型参数")}</summary>
          {speechProfile&&!speechProfile.supportsCloneAudioDataUri&&parsedParams&&<>
            {speechProfile.supportsVoice&&<label className="vs-field"><span>{t("默认音色")}</span><input aria-label={t("默认音色")} list={speechProfile.presetVoices.length?voiceListId:undefined} value={typeof parsedParams.voice==='string'?parsedParams.voice:''} disabled={disabled} placeholder={speechProfile.requiresVoice?t("音色 ID"):t("留空使用默认音色")} onChange={event=>patchParam('voice',event.target.value)}/>{speechProfile.presetVoices.length>0&&<datalist id={voiceListId}>{speechProfile.presetVoices.map(v=><option key={v} value={v}/>)}</datalist>}</label>}
            {speechProfile.supportsInstructions&&<label className="vs-field"><span>{speechProfile.requiresInstructions?t("音色与风格描述（必填）"):t("音色与风格描述（可选）")}</span><textarea aria-label={t("音色与风格描述")} rows={2} value={typeof parsedParams.instructions==='string'?parsedParams.instructions:''} disabled={disabled} placeholder={t("描述音色年龄、性别、语气与语速…")} onChange={event=>patchParam('instructions',event.target.value)}/></label>}
            <div className="vs-field-pair">
              {speechProfile.supportsSpeed&&<label className="vs-field"><span>{t("默认语速")}</span><input aria-label={t("默认语速")} type="number" min="0.25" max="4" step="0.05" value={typeof parsedParams.speed==='number'?parsedParams.speed:''} disabled={disabled} placeholder="1" onChange={event=>patchParam('speed',event.target.value===''?undefined:Number(event.target.value))}/></label>}
              <label className="vs-field"><span>{t("输出音频格式")}</span><select aria-label={t("输出音频格式")} value={typeof parsedParams.responseFormat==='string'?parsedParams.responseFormat:''} disabled={disabled} onChange={event=>patchParam('responseFormat',event.target.value||undefined)}><option value="">{t("默认（WAV）")}</option><option value="wav">WAV</option><option value="mp3">MP3</option>{speechProfile.kind==='openai-speech'&&<><option value="opus">OPUS</option><option value="aac">AAC</option><option value="flac">FLAC</option></>}</select></label>
            </div>
          </>}
          {previewCap&&parsedParams&&<>
            <div className="vs-field-pair">
              {previewCap.parameters.includes('durationSeconds')&&<label className="vs-field"><span>{t("默认时长（秒）")}</span>{previewCap.duration?.values?<select aria-label={t("默认时长")} value={parsedParams.durationSeconds!==undefined?String(parsedParams.durationSeconds):''} disabled={disabled} onChange={event=>patchParam('durationSeconds',event.target.value===''?undefined:Number(event.target.value))}><option value="">{t("服务默认")}</option>{previewCap.duration.values.filter(v=>v<=Number(parsedParams.maxDurationSeconds??120)).map(v=><option key={v} value={v}>{v}s</option>)}</select>:<input aria-label={t("默认时长")} type="number" min={previewCap.duration?.min??1} max={Math.min(previewCap.duration?.max??120,Number(parsedParams.maxDurationSeconds??120))} value={typeof parsedParams.durationSeconds==='number'?parsedParams.durationSeconds:''} disabled={disabled} placeholder={t("服务默认")} onChange={event=>patchParam('durationSeconds',event.target.value===''?undefined:Number(event.target.value))}/>}</label>}
              {previewCap.parameters.includes('aspectRatio')&&previewCap.aspectRatios?.length?<label className="vs-field"><span>{t("默认画面比例")}</span><select aria-label={t("默认画面比例")} value={typeof parsedParams.aspectRatio==='string'?parsedParams.aspectRatio:''} disabled={disabled} onChange={event=>patchParam('aspectRatio',event.target.value||undefined)}><option value="">{t("服务默认")}</option>{previewCap.aspectRatios.map(v=><option key={v} value={v}>{v}</option>)}</select></label>:null}
              {previewCap.parameters.includes('resolution')&&previewCap.resolutions?.length?<label className="vs-field"><span>{t("默认分辨率")}</span><select aria-label={t("默认分辨率")} value={typeof parsedParams.resolution==='string'?parsedParams.resolution:''} disabled={disabled} onChange={event=>patchParam('resolution',event.target.value||undefined)}><option value="">{t("服务默认")}</option>{previewCap.resolutions.map(v=><option key={v} value={v}>{v}</option>)}</select></label>:null}
              {previewCap.parameters.includes('imageSize')&&previewCap.imageSizes?.length?<label className="vs-field"><span>{t("默认尺寸档位")}</span><select aria-label={t("默认尺寸档位")} value={typeof parsedParams.imageSize==='string'?parsedParams.imageSize:''} disabled={disabled} onChange={event=>patchParam('imageSize',event.target.value||undefined)}><option value="">{t("服务默认")}</option>{previewCap.imageSizes.map(v=><option key={v} value={v}>{v}</option>)}</select></label>:null}
              {previewCap.parameters.includes(modeKey)&&previewCap.modes?.length?<label className="vs-field"><span>{t("默认生成模式")}</span><select aria-label={t("默认生成模式")} value={String(parsedParams[modeKey]??'')} disabled={disabled} onChange={event=>patchParam(modeKey,event.target.value||undefined)}><option value="">{t("服务默认")}</option>{previewCap.modes.map(v=><option key={v} value={v}>{v}</option>)}</select></label>:null}
              {previewCap.parameters.includes('durationSeconds')&&<label className="vs-field"><span>{t("最大时长上限（秒）")}</span><input aria-label={t("最大时长上限")} type="number" min="1" max="120" value={typeof parsedParams.maxDurationSeconds==='number'?parsedParams.maxDurationSeconds:''} disabled={disabled} placeholder={String(previewCap.duration?.max??120)} onChange={event=>patchParam('maxDurationSeconds',event.target.value===''?undefined:Number(event.target.value))}/></label>}
            </div>
            <div className="vs-field-pair">
              {previewCap.parameters.includes('generateAudio')&&<label className="vs-media-check"><input type="checkbox" checked={parsedParams.generateAudio===true} disabled={disabled} onChange={event=>patchParam('generateAudio',event.target.checked?true:undefined)}/>{t("默认生成原生音频")}</label>}
              {previewCap.parameters.includes('promptExtend')&&<label className="vs-media-check"><input type="checkbox" checked={parsedParams.promptExtend===true} disabled={disabled} onChange={event=>patchParam('promptExtend',event.target.checked?true:undefined)}/>{t("启用提示词增强")}</label>}
              {previewCap.parameters.includes('promptOptimizer')&&<label className="vs-media-check"><input type="checkbox" checked={parsedParams.promptOptimizer===true} disabled={disabled} onChange={event=>patchParam('promptOptimizer',event.target.checked?true:undefined)}/>{t("启用提示词优化")}</label>}
              {previewCap.parameters.includes('watermark')&&<label className="vs-media-check"><input type="checkbox" checked={parsedParams.watermark===true} disabled={disabled} onChange={event=>patchParam('watermark',event.target.checked?true:undefined)}/>{t("添加服务商水印")}</label>}
            </div>
          </>}
          <label className="vs-field"><span>{t("默认参数（JSON 对象）")}</span><textarea aria-label={t("模型默认参数")} rows={5} spellCheck={false} value={parameters} disabled={disabled} onChange={event=>setParameters(event.target.value)}/><small>{t("填写服务接受的参数，不填写密钥或请求头。视频网关可声明 supportsCancel、maxDurationSeconds 等能力。")}</small></label>
        </details>
        <div className="vs-media-actions"><button disabled={disabled||!modelName.trim()||speechProfile?.supportsCloneAudioDataUri} onClick={()=>void saveModel()}>{t("保存模型")}</button>{modelId&&<button className="vs-danger" disabled={disabled} onClick={()=>void perform(async()=>{await api.call('models.model.remove',{id:modelId});resetModel(activeProtocol);},"模型已删除。")}>{t("删除模型")}</button>}</div>
      </>}
      <h4>{t("此类型的默认模型")}</h4><div className="vs-model-roles">{roles.map(role=>{const choices=catalog.models.filter(model=>model.enabled&&catalog.connections.some(value=>value.id===model.connectionId&&value.enabled&&protocolKind(value.protocol)===roleKind(role))&&(role!=='vision'||model.inputModalities.includes('image')));return <label className="vs-field" key={role}><span>{t(roleNames[role])}</span><select aria-label={t("{value}模型", {value: t(roleNames[role])})} value={catalog.roles.find(binding=>binding.role===role)?.modelId||''} disabled={disabled} onChange={event=>void perform(async()=>{await api.call('models.role.bind',{role,modelId:event.target.value||null});},"角色模型已保存。")}><option value="">{t("未指定")}</option>{choices.map(model=><option key={model.id} value={model.id}>{catalog.connections.find(value=>value.id===model.connectionId)?.name} · {model.name}</option>)}</select></label>;})}</div>
    </div></div>
  </section>;
}
