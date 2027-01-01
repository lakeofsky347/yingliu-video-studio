import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MODEL_PROTOCOLS, MODEL_ROLES } from './contracts.ts';
import type { ConnectionInput, ModelDefinition, ModelDiscoveryResult, ModelInput, ModelProtocol, ModelRole, ModelSecrets, ModelSelection, Modality, ProviderConnection, RegistrySeed, RegistrySnapshot, RegistryState, ResolvedModel, RoleBinding } from './contracts.ts';
import { protocolInfo, protocolMatchesRole, protocolOutput } from './protocols.ts';
import { discoverProviderModels, ModelDiscoveryError } from './adapters/official.ts';

const modalities:readonly Modality[]=['text','image','video','audio'];
const empty=():RegistryState=>({version:1,connections:[],models:[],roles:[]});
const validId=(value:unknown):value is string=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value);
function required(value:unknown,label:string,max=200):string {if(typeof value!=='string'||!value.trim()||value.trim().length>max)throw new Error(label+'无效');return value.trim();}
function integer(value:unknown,min:number,max:number,label:string):number {if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)throw new Error(`${label}须为 ${min}–${max} 的整数`);return value;}
function address(value:unknown):string {const url=new URL(required(value,'接口地址',2048));if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw new Error('模型地址须为无凭据、查询参数或片段的 HTTP(S) 地址');return url.href.replace(/\/$/,'');}
function checkModalities(value:unknown,label:string):Modality[] {if(!Array.isArray(value)||!value.length||value.some(item=>!modalities.includes(item)))throw new Error(label+'无效');return [...new Set(value)] as Modality[];}
function parameters(value:unknown):ModelDefinition['parameters'] {if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('模型参数须为对象');const result:ModelDefinition['parameters']={};for(const [key,item] of Object.entries(value)){if(!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(key)||/key|secret|token$|authorization|credential|password|header/i.test(key)&&!['maxTokens','max_tokens'].includes(key))throw new Error('模型参数不能保存凭据或请求头');if(!['string','number','boolean'].includes(typeof item)||typeof item==='number'&&!Number.isFinite(item)||typeof item==='string'&&item.length>2000)throw new Error('模型参数只支持有限长度的文本、数字和开关');result[key]=item as string|number|boolean;}return result;}

/** One registry per app/plugin; every mutation is serialized and atomically persisted. */
export class ModelRegistry {
  private state:RegistryState=empty();private initialized?:Promise<void>;private writes:Promise<void>=Promise.resolve();
  private usageGuard:(connectionId:string,modelId?:string)=>boolean|Promise<boolean>=()=>false;
  private leases=new Map<string,number>();
  constructor(private directory:string,private secrets:ModelSecrets,private options:{filename?:string;namespace?:string;credentialRefFactory?:(connectionId:string)=>string}={}){}
  private get file(){return join(this.directory,this.options.filename??'model-registry.json');}
  initialize(seed?:RegistrySeed):Promise<void>{return this.initialized??=(async()=>{
    try{const value=JSON.parse(await readFile(this.file,'utf8')) as RegistryState;this.validate(value);this.state=value;}
    catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;const next:RegistryState=seed?{version:1,...structuredClone(seed)}:empty();this.validate(next);await this.persist(next);}
  })();}
  /** Non-secret cached state for synchronous host catalog adapters; initialize first. */
  snapshot():RegistryState{return structuredClone(this.state);}
  setUsageGuard(guard:(connectionId:string,modelId?:string)=>boolean|Promise<boolean>):void{this.usageGuard=guard;}
  /** Protect an in-flight request independently of longer-lived remote-job guards. */
  acquire(connectionId:string,modelId?:string):()=>void{const keys=[connectionId,...(modelId?[connectionId+':'+modelId]:[])];for(const key of keys)this.leases.set(key,(this.leases.get(key)??0)+1);let released=false;return()=>{if(released)return;released=true;for(const key of keys){const count=(this.leases.get(key)??1)-1;if(count)this.leases.set(key,count);else this.leases.delete(key);}};}
  async assertUnused(connectionId:string,modelId?:string){if(this.leases.has(modelId?connectionId+':'+modelId:connectionId)||await this.usageGuard(connectionId,modelId))throw new Error('此模型连接仍有任务使用，请先结束任务再删除或修改');}
  private async assertCredentialOrigin(previous:ProviderConnection|undefined,next:ProviderConnection,apiKey?:string):Promise<void>{
    if(!previous||new URL(previous.baseUrl).origin===new URL(next.baseUrl).origin||apiKey!==undefined)return;
    const status=await this.secrets.status?.(previous.credentialRef);
    const hasKey=status?.hasStoredKey??(status?.available===false||!!await this.secrets.get(previous.credentialRef));
    if(hasKey)throw new Error('更换接口域名时，请输入新接口的 API Key，或先清除原连接的密钥');
  }
  private async persist(next:RegistryState){await mkdir(this.directory,{recursive:true});const temporary=this.file+'.tmp-'+randomUUID();try{await writeFile(temporary,JSON.stringify(next,null,2)+'\n',{mode:0o600});await rename(temporary,this.file);this.state=next;}finally{await rm(temporary,{force:true});}}
  private mutate<T>(work:()=>Promise<T>):Promise<T>{const result=this.writes.then(async()=>{await this.initialize();return work();});this.writes=result.then(()=>undefined,()=>undefined);return result;}
  private validate(value:RegistryState){
    if(value?.version!==1||!Array.isArray(value.connections)||!Array.isArray(value.models)||!Array.isArray(value.roles))throw new Error('模型配置文件版本或格式无效');
    const connections=new Set<string>(),models=new Set<string>(),roles=new Set<string>();
    for(const c of value.connections){if(!validId(c.id)||connections.has(c.id)||!MODEL_PROTOCOLS.includes(c.protocol)||!['bearer','none'].includes(c.auth)||typeof c.enabled!=='boolean')throw new Error('模型连接配置无效');required(c.name,'连接名称');address(c.baseUrl);required(c.credentialRef,'凭据引用');integer(c.revision,1,Number.MAX_SAFE_INTEGER,'连接版本');integer(c.requestTimeoutMs,5000,900000,'超时');integer(c.concurrency,1,16,'并发数');connections.add(c.id);}
    for(const model of value.models){if(!validId(model.id)||models.has(model.id)||!connections.has(model.connectionId)||typeof model.enabled!=='boolean')throw new Error('模型定义无效');required(model.model,'模型 ID');required(model.name,'模型名称');checkModalities(model.inputModalities,'输入类型');checkModalities(model.outputModalities,'输出类型');parameters(model.parameters);models.add(model.id);}
    for(const binding of value.roles){if(!MODEL_ROLES.includes(binding.role)||roles.has(binding.role))throw new Error('模型角色配置无效');this.validateBinding(value,binding.role,binding.modelId);roles.add(binding.role);}
  }
  private validateBinding(state:RegistryState,role:ModelRole,modelId:string){const model=state.models.find(m=>m.id===modelId),connection=state.connections.find(c=>c.id===model?.connectionId);if(!model||!connection||!protocolMatchesRole(connection.protocol,role))throw new Error('模型协议与所选角色不匹配');const output:Modality=role==='image'?'image':role==='video'?'video':role==='speech'?'audio':'text';if(!model.outputModalities.includes(output)||role==='vision'&&!model.inputModalities.includes('image'))throw new Error('模型能力与所选角色不匹配');}
  async list():Promise<RegistrySnapshot>{await this.initialize();await this.writes;const state=this.snapshot();
    // Keep any legacy inline voice sample inside the registry, never send it to a catalog view.
    for(const model of state.models)for(const [key,value] of Object.entries(model.parameters)){
      if(typeof value==='string'&&/^data:audio\//i.test(value.trim()))delete model.parameters[key];
    }
    const connections=await Promise.all(state.connections.map(async connection=>{if(connection.auth==='none')return {...connection,hasKey:false};let credentialStatus;try{credentialStatus=await this.secrets.status?.(connection.credentialRef);if(credentialStatus&&!credentialStatus.available)return {...connection,hasKey:false,credentialStatus};return {...connection,hasKey:credentialStatus?.hasStoredKey??!!await this.secrets.get(connection.credentialRef),...(credentialStatus?{credentialStatus}:{})};}catch(error){return {...connection,hasKey:false,credentialStatus:{available:false,backend:credentialStatus?.backend??'unknown',error:'凭据暂不可用，请检查当前应用的安全存储'}};}}));return {...state,connections};}
  async saveConnection(input:ConnectionInput):Promise<ProviderConnection>{const captured=structuredClone(input);return this.mutate(async()=>{
    const id=captured.id??randomUUID();if(!validId(id))throw new Error('连接 ID 无效');const previous=this.state.connections.find(c=>c.id===id);const protocol=captured.protocol??previous?.protocol??'chat-completions';if(!MODEL_PROTOCOLS.includes(protocol))throw new Error('模型协议无效');
    const next:ProviderConnection={id,name:required(captured.name??previous?.name??'自定义接口','连接名称'),protocol,baseUrl:address(captured.baseUrl??previous?.baseUrl),auth:captured.auth??previous?.auth??'bearer',credentialRef:previous?.credentialRef??this.options.credentialRefFactory?.(id)??`${this.options.namespace??'yingliu.models'}.${id}.api-key`,enabled:captured.enabled??previous?.enabled??true,revision:(previous?.revision??0)+1,requestTimeoutMs:integer(captured.requestTimeoutMs??previous?.requestTimeoutMs??90000,5000,900000,'超时'),concurrency:integer(captured.concurrency??previous?.concurrency??2,1,16,'并发数')};
    if(!['bearer','none'].includes(next.auth)||typeof next.enabled!=='boolean')throw new Error('连接认证或启用设置无效');if(previous&&(previous.protocol!==next.protocol||previous.baseUrl!==next.baseUrl||previous.auth!==next.auth||previous.enabled!==next.enabled))await this.assertUnused(id);
    await this.assertCredentialOrigin(previous,next,captured.apiKey);
    const state=this.snapshot();state.connections=state.connections.filter(c=>c.id!==id).concat(next);this.validate(state);const commit=()=>this.persist(state);
    if(captured.apiKey===undefined)await commit();else{if(typeof captured.apiKey!=='string'||captured.apiKey.length>16000)throw new Error('API Key 无效');await this.updateCredential(next.credentialRef,captured.apiKey.trim()||undefined,commit);}return structuredClone(next);
  });}
  /** Migrate/update a legacy connection and model as one unit; a failed legacy projection rolls back. */
  async saveBundle(connection:ProviderConnection,model:ModelDefinition,defaultRoles:RoleBinding[],project?:()=>Promise<void>):Promise<void>{return this.mutate(async()=>{
    const previous=this.snapshot(),state=this.snapshot();await this.assertUnused(connection.id);
    const existing=state.connections.find(c=>c.id===connection.id);const next={...structuredClone(connection),revision:(existing?.revision??0)+1,credentialRef:existing?.credentialRef??connection.credentialRef};
    await this.assertCredentialOrigin(existing,next);
    state.connections=state.connections.filter(c=>c.id!==next.id).concat(next);state.models=state.models.filter(m=>m.id!==model.id).concat(structuredClone(model));
    for(const role of defaultRoles)if(!state.roles.some(r=>r.role===role.role))state.roles.push(structuredClone(role));this.validate(state);
    await this.persist(state);try{await project?.();}catch(error){try{await this.persist(previous);}catch{throw new Error('兼容配置保存失败，原模型配置恢复也失败，请检查数据目录权限');}throw error;}
  });}
  async removeConnection(id:string):Promise<void>{return this.mutate(async()=>{const connection=this.state.connections.find(c=>c.id===id);if(!connection)throw new Error('模型连接不存在');await this.assertUnused(id);const state=this.snapshot(),removed=new Set(state.models.filter(m=>m.connectionId===id).map(m=>m.id));state.connections=state.connections.filter(c=>c.id!==id);state.models=state.models.filter(m=>m.connectionId!==id);state.roles=state.roles.filter(r=>!removed.has(r.modelId));let hasCredential=connection.auth==='bearer';if(connection.auth==='none'){try{const status=await this.secrets.status?.(connection.credentialRef);hasCredential=status?.hasStoredKey??(status?.available===false?false:!!await this.secrets.get(connection.credentialRef));}catch{hasCredential=false;}}if(hasCredential)await this.updateCredential(connection.credentialRef,undefined,()=>this.persist(state));else await this.persist(state);});}
  async saveModel(input:ModelInput):Promise<ModelDefinition>{const captured=structuredClone(input);return this.mutate(async()=>{const id=captured.id??randomUUID();if(!validId(id))throw new Error('模型注册 ID 无效');const previous=this.state.models.find(m=>m.id===id);const connection=this.state.connections.find(c=>c.id===captured.connectionId);if(!connection)throw new Error('请先保存模型连接');if(previous)await this.assertUnused(previous.connectionId,id);
    const requestedParameters=captured.parameters??previous?.parameters??{};
    if((connection.protocol==='speech'||connection.protocol==='mimo-speech')&&Object.values(requestedParameters).some(value=>typeof value==='string'&&/^data:audio\//i.test(value.trim())))throw new Error('模型参数不可保存参考音频。');
    const output:Modality=protocolOutput(connection.protocol);const model:ModelDefinition={id,connectionId:connection.id,model:required(captured.model,'模型 ID'),name:required(captured.name??previous?.name??captured.model,'模型名称'),enabled:captured.enabled??previous?.enabled??true,inputModalities:checkModalities(captured.inputModalities??previous?.inputModalities??['text'],'输入类型'),outputModalities:checkModalities(captured.outputModalities??previous?.outputModalities??[output],'输出类型'),parameters:parameters(requestedParameters)};
    const state=this.snapshot();if(state.models.some(m=>m.id!==id&&m.connectionId===model.connectionId&&m.model===model.model))throw new Error('此连接已注册相同模型 ID，请编辑已有模型');state.models=state.models.filter(m=>m.id!==id).concat(model);this.validate(state);await this.persist(state);return structuredClone(model);
  });}
  async removeModel(id:string):Promise<void>{return this.mutate(async()=>{const model=this.state.models.find(m=>m.id===id);if(!model)throw new Error('模型不存在');await this.assertUnused(model.connectionId,id);const state=this.snapshot();state.models=state.models.filter(m=>m.id!==id);state.roles=state.roles.filter(r=>r.modelId!==id);await this.persist(state);});}
  async bindRole(role:ModelRole,modelId:string|null):Promise<void>{return this.mutate(async()=>{if(!MODEL_ROLES.includes(role))throw new Error('模型角色无效');const state=this.snapshot();if(modelId!==null)this.validateBinding(state,role,modelId);state.roles=state.roles.filter(r=>r.role!==role);if(modelId!==null)state.roles.push({role,modelId});await this.persist(state);});}
  async resolve(selection:ModelSelection):Promise<ResolvedModel>{await this.initialize();await this.writes;const input=typeof selection==='string'?{role:selection}:selection;const role=input.role;const id=input.modelId??(role?this.state.roles.find(r=>r.role===role)?.modelId:undefined);const provider=input.connectionId??input.provider;const model=id?this.state.models.find(m=>m.id===id):this.state.models.find(m=>m.connectionId===provider&&(m.id===input.model||m.model===input.model));if(!model)throw new Error(role?'请先配置 '+role+' 角色的模型':'所选模型不存在或已变更');const connection=this.state.connections.find(c=>c.id===model.connectionId);if(!connection||!connection.enabled||!model.enabled)throw new Error('所选模型连接已停用');if(provider&&provider!==connection.id)throw new Error('模型与连接不匹配');if(input.protocol&&input.protocol!==connection.protocol)throw new Error('模型协议不匹配');if(role)this.validateBinding(this.state,role,model.id);return structuredClone({connection,model});}
  private async readCredential(connection:ProviderConnection|string):Promise<string|undefined>{
    const current=this.state.connections.find(item=>item.id===(typeof connection==='string'?connection:connection.id));
    if(!current)throw new Error('模型连接不存在');
    if(typeof connection!=='string'&&(current.auth!==connection.auth||current.credentialRef!==connection.credentialRef||new URL(current.baseUrl).origin!==new URL(connection.baseUrl).origin))throw new Error('模型连接已变更，请重新选择模型后重试');
    if(current.auth==='none')return undefined;
    const key=await this.secrets.get(current.credentialRef);
    if(!key)throw new Error('此模型连接未配置 API Key');
    return key;
  }
  credential(connection:ProviderConnection|string):Promise<string|undefined>{
    const captured=structuredClone(connection);
    return this.mutate(()=>this.readCredential(captured));
  }
  async discoverModels(id:string,expectedRevision:unknown,signal=new AbortController().signal):Promise<ModelDiscoveryResult>{
    const current=()=>{
      const connection=this.state.connections.find(value=>value.id===id);
      if(!connection||connection.revision!==expectedRevision)throw new ModelDiscoveryError('MODEL_CONNECTION_CHANGED','已保存的连接有变更，请重新选择连接后再拉取模型。');
      return connection;
    };
    // Capture the address and credential in the same registry turn as configuration writes.
    const discovered=await this.mutate(async()=>{
      const connection=structuredClone(current());
      if(!protocolInfo(connection.protocol).modelDiscovery)throw new ModelDiscoveryError('MODEL_DISCOVERY_UNSUPPORTED','此协议暂不支持查询模型目录，可手动填写模型 ID。');
      try{return {connection,key:await this.readCredential(connection)};}
      catch{throw new ModelDiscoveryError('MODEL_DISCOVERY_AUTH','此连接的 API Key 不可用，请保存或解锁凭据后重试。');}
    });
    try{return await discoverProviderModels({...discovered,signal});}
    finally{await this.writes;current();}
  }
  private async updateCredential(ref:string,value:string|undefined,commit:()=>Promise<void>){if(this.secrets.withUpdate)return this.secrets.withUpdate(ref,value,commit);const previous=await this.secrets.get(ref);if(value===undefined)await this.secrets.delete(ref);else await this.secrets.set(ref,value);try{await commit();}catch(error){if(previous===undefined)await this.secrets.delete(ref);else await this.secrets.set(ref,previous);throw error;}}
}
