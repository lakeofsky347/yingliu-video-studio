import { defineTool, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools';
import { createHash } from 'node:crypto';
import type { FileAttachmentRef, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment';
import type { JsonValue } from '@deepseek-ai/dsh-util-values';
import type { JobOutcome } from '@deepseek-ai/dsh-jobs';
import type { StudioSnapshot } from '../shared/types.ts';
import {MEDIA_OPERATIONS,type MediaTask} from '../jobs/contracts.ts';
import type { DirectorDocument } from '../director/contracts.ts';
import type { HostContext } from './platform.ts';
import { ProjectHub, type ProjectRouting } from './project-hub.ts';
import {directorReadSections,isPagedRead,pagedDirector,pagedProject,projectReadSections} from './tool-pages.ts';

declare module '@deepseek-ai/dsh-jobs/view' {interface JobKindMap { video:'video' }}
type Input=Record<string,unknown>;
const pause=(signal?:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  signal?.throwIfAborted();const timer=setTimeout(done,180);function done(){signal?.removeEventListener('abort',abort);resolve();}
  function abort(){clearTimeout(timer);reject(signal?.reason);}signal?.addEventListener('abort',abort,{once:true});
});
function record(value:unknown):Input {return value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Input:{};}
function json(value:unknown):Record<string,JsonValue> {return JSON.parse(JSON.stringify(value));}
function owner(exec:ToolRunContext):string {if(!exec.agent)throw new Error('视频工具需要在 DSH 会话中调用');return exec.agent.id;}
function requiredRevision(value:unknown):number {if(!Number.isSafeInteger(value)||Number(value)<0)throw Object.assign(new Error('修改工程需要 expectedRevision，请先 video_project get 后合并修改'),{code:'REVISION_REQUIRED'});return Number(value);}
function importRequestId(exec:ToolRunContext,input:unknown,index:number,provided?:string):string {
  if(provided!==undefined){if(typeof provided!=='string'||!provided.trim())throw new Error('导入 requestId 须为非空字符串');return provided+'.'+index;}
  return 'dsh-import-'+createHash('sha256').update(JSON.stringify([owner(exec),exec.callId,input,index])).digest('hex');
}
function routeMeta(routing:ProjectRouting):Input{return {...routing,sessionId:routing.ownerSessionId??routing.callerSessionId};}
const pageParameters={offset:{type:'integer',description:'分页起点，从 0 开始；后续使用 nextOffset'},limit:{type:'integer',description:'每页最多条数，1–60'},textOffset:{type:'integer',description:'超长条目续读位置，使用 nextTextOffset'},shotIds:{type:'array',items:{type:'string'},description:'镜头栏目中按稳定 ID 读取特定镜头'}} as const;
function projectReadiness(snapshot:StudioSnapshot){
  const project=snapshot.project!;
  const attached=new Set(project.videoClips?.map(clip=>clip.shotId));
  const pending=project.shots.filter(s=>s.visual?.kind==='model_video'&&!attached.has(s.id));
  const speech=snapshot.speechModel;
  return {audioMix:project.audioMix,pendingVideoCount:pending.length,pendingVideoShotIds:pending.slice(0,20).map(s=>s.id),
    ...(speech?{speechModel:{model:speech.model,ready:speech.ready,message:speech.message}}:{})};
}
function receipt(snapshot:StudioSnapshot,extra:Input={}):Record<string,JsonValue>{
  const project=snapshot.project;if(!project)throw new Error('视频工程尚未创建');
  return json({kind:'video-studio',projectId:project.id,title:project.title,revision:project.revision,root:snapshot.root,target:project.target,
    ...projectReadiness(snapshot),topic:project.topic,shotCount:project.shots.length,assets:project.assets,productionPolicy:project.productionPolicy,videoClips:project.videoClips??[],
    shots:project.shots,shotOrder:project.shotOrder,audioClips:project.audioClips??[],
    task:snapshot.task,outputs:project.outputs,history:snapshot.history,sessionIds:snapshot.relatedSessionIds??[],...extra});
}
const output={schema:{type:'object',additionalProperties:true} as const,
  render:(_args:unknown,value:Record<string,JsonValue>)=>[{type:'text' as const,text:JSON.stringify(value)}],
  presentationMeta:(_args:unknown,value:Record<string,JsonValue>)=>value};
const projectParameter={type:'string' as const,description:'稳定的工程 ID。省略时使用调用会话当前工程；subagent / agent team 成员继承最近的已绑定委派祖先。fork 不继承。显式 ID 可用于团队协作。'};

/** Bridge session image and verbatim file references into the portable project directory. */
async function importAttachment(ctx:HostContext,hub:ProjectHub,projectId:string,item:Input,sessionId:string,signal:AbortSignal,audio=false,expectedRevision?:number,requestId?:string){
  const attachment=record(item.attachment);let input:Input={...item};delete input.attachment;
  if(typeof attachment.attachmentId==='string'){
    if(!ctx.attachments)throw new Error('DSH 附件服务尚未加载');
    if(typeof attachment.mediaType==='string'&&attachment.mediaType.startsWith('image/')){
      if(!['image/png','image/jpeg','image/webp'].includes(attachment.mediaType)||typeof attachment.bytes!=='number'||typeof attachment.width!=='number'||typeof attachment.height!=='number')throw new Error('请传入会话已保存的完整图片附件引用');
      const reference:ImageAttachmentRef={attachmentId:attachment.attachmentId,mediaType:attachment.mediaType as ImageAttachmentRef['mediaType'],bytes:attachment.bytes,width:attachment.width,height:attachment.height,...(typeof attachment.name==='string'?{name:attachment.name}:{})};
      const stored=await ctx.attachments.readImage(reference,signal);input={...input,name:item.name??reference.name??'会话图片',mime:reference.mediaType,dataBase64:Buffer.from(stored.data).toString('base64')};
    }else{
      if(typeof attachment.name!=='string'||typeof attachment.bytes!=='number')throw new Error('请传入会话已保存的完整文件附件引用');
      const reference:FileAttachmentRef={attachmentId:attachment.attachmentId,name:attachment.name,bytes:attachment.bytes},path=ctx.attachments.fileHostPath(reference);
      if(!path)throw new Error('当前 DSH 附件服务无法提供文件路径');input={...input,path,name:item.name??reference.name};
    }
  }
  signal.throwIfAborted();return hub.call<StudioSnapshot>(audio?'audio':'import',{...input,projectId,sessionId,expectedRevision,requestId,...(audio?{action:'import'}:{})});
}

/** Reuse the DSH job roster, cancellation and durable result notices for slow local rendering. */
function startRender(ctx:HostContext,hub:ProjectHub,projectId:string,sessionId:string,endpoint:string,input:Input,exec:ToolRunContext,routing:ProjectRouting){
  if(!ctx.jobs)throw new Error('DSH 后台任务服务尚未加载');exec.signal.throwIfAborted();
  const jobId=ctx.jobs.start({kind:'video',owner:exec.agent!.id,label:typeof input.label==='string'?input.label:`视频${endpoint==='export'?'导出':'检查'} · ${projectId}`,
    run(job){
      const controller=new AbortController();let ownedTaskId:string|undefined;
      const cancelOwned=async()=>{if(!ownedTaskId)return;const snapshot=await hub.call<StudioSnapshot>('current',{projectId});if(snapshot.task?.id===ownedTaskId&&snapshot.task.status==='running')await hub.call('cancel',{projectId});};
      const done=(async():Promise<JobOutcome>=>{
        try{
          controller.signal.throwIfAborted();let snapshot=await hub.call<StudioSnapshot>(endpoint,{...input,projectId,sessionId});
          ownedTaskId=snapshot.task?.id;if(controller.signal.aborted)await cancelOwned();
          const taskId=ownedTaskId;
          while(snapshot.task?.status==='running'){
            job.updateProgress(`${Math.round(snapshot.task.progress*100)}% · ${snapshot.task.message}`);
            await pause();if(controller.signal.aborted)await cancelOwned();
            snapshot=await hub.call<StudioSnapshot>('current',{projectId,sessionId});
            if(taskId&&snapshot.task?.id!==taskId)throw new Error('视频任务已被另一任务替换');
          }
          const value=receipt(snapshot,{...routeMeta(routing),jobId:job.id,operation:endpoint});job.append(JSON.stringify(value)+'\n');
          if(snapshot.task?.status==='failed')return {status:'failed',detail:snapshot.task.error??snapshot.task.message,result:JSON.stringify(value)};
          if(controller.signal.aborted||snapshot.task?.status==='cancelled')return {status:'killed',detail:'已取消',result:JSON.stringify(value)};
          return {status:'completed',result:JSON.stringify(value)};
        }catch(error){return {status:controller.signal.aborted?'killed':'failed',detail:error instanceof Error?error.message:String(error)};}
      })();
      return {done,cancel(reason){controller.abort(new Error(reason??'用户已取消'));void cancelOwned().catch(()=>{});}};
    }});
  return json({kind:'video-studio',projectId,...routeMeta(routing),jobId,status:'running',operation:endpoint});
}

/** The host preflights a session-owned Job before any paid provider submission can start. */
async function startMedia(ctx:HostContext,hub:ProjectHub,request:Input,exec:ToolRunContext){
  if(!ctx.jobs)throw new Error('DSH 后台任务服务尚未加载');exec.signal.throwIfAborted();
  const sessionId=owner(exec),context={callerSessionId:sessionId},controller=new AbortController();
  const batch=Array.isArray(request.items),operation=batch?'media.batch':'media.generate';
  let taskIds:string[]=[];
  let acquired!:(tasks:MediaTask[])=>void,rejected!:(error:unknown)=>void;
  const acquisition=new Promise<MediaTask[]>((resolve,reject)=>{acquired=resolve;rejected=reject;});
  const pauseOwned=async()=>{await Promise.all(taskIds.map(taskId=>hub.call('media.pause',{taskId},context)));};
  const jobId=ctx.jobs.start({kind:'video',owner:exec.agent!.id,label:'生成媒体 · '+String(request.projectId),run(job){
    const done=(async():Promise<JobOutcome>=>{
      try{
        controller.signal.throwIfAborted();
        let tasks=batch?(await hub.call<{tasks:MediaTask[]}>(operation,request,context)).tasks:[await hub.call<MediaTask>(operation,request,context)];
        taskIds=tasks.map(task=>task.id);acquired(tasks);
        if(controller.signal.aborted)await pauseOwned();
        const active=(task:MediaTask)=>!['ready','complete','failed','cancelled','unknown'].includes(task.phase)&&task.observation==='active';
        while(tasks.some(active)){
          job.updateProgress(batch?`${tasks.filter(task=>!active(task)).length} / ${tasks.length}`:`${tasks[0]!.progress>0?Math.round(tasks[0]!.progress*100)+'% · ':''}${tasks[0]!.message} · ${Math.max(0,Math.floor((Date.now()-Date.parse(tasks[0]!.createdAt))/1000))}s`);
          await pause(controller.signal);
          tasks=await Promise.all(tasks.map(task=>active(task)?hub.call<MediaTask>('media.get',{taskId:task.id},context):task));
        }
        const task=tasks[0]!,value={kind:'video-studio',operation,projectId:task.projectId,jobId:job.id,...(batch?{taskIds,tasks}:{taskId:task.id,task})};
        job.append(JSON.stringify(value)+'\n');
        const detail=batch?tasks.map(item=>item.id+' · '+item.message).join('\n'):task.message;
        if(controller.signal.aborted||tasks.every(item=>item.phase==='cancelled'))return {status:'killed',detail,result:JSON.stringify(value)};
        if(tasks.some(item=>item.phase!=='ready'&&item.phase!=='complete'))return {status:'failed',detail,result:JSON.stringify(value)};
        return {status:'completed',detail,result:JSON.stringify(value)};
      }catch(error){
        rejected(error);if(controller.signal.aborted)await pauseOwned().catch(()=>{});
        return {status:controller.signal.aborted?'killed':'failed',detail:controller.signal.aborted?'已停止本地等待；云端可能仍在执行，请用 video_media get 查询或 cancel 请求云端取消':error instanceof Error?error.message:String(error)};
      }
    })();
    return {done,cancel(reason){controller.abort(new Error(reason??'用户停止等待'));void pauseOwned().catch(()=>{});}};
  }});
  const tasks=await acquisition,task=tasks[0]!;
  return json({kind:'video-studio',operation,projectId:task.projectId,...(batch?{taskIds:tasks.map(item=>item.id)}:{taskId:task.id}),jobId,status:task.phase,message:'DSH job_kill 只停止本地等待；video_media cancel 请求云端取消'});
}

/** Model-facing tools accept the current conversation model's decisions and code; they do not start a second chat. */
export function createSessionTools(ctx:HostContext,hub:ProjectHub):ToolDefinition[]{
  return [
    defineTool({name:'video_director',description:'读取导演规则，校验/编译/局部修改结构化导演计划，或读取和保存工程的导演文档。validate 带 projectId 时检查工程引用；segments 返回可编辑分镜草案，不写入工程。百镜计划用 document_get + section 分页读取；previousApproved 只查看历史版本。document_save 须携带当前工程 expectedRevision 和文档 expectedVersion；只保存草案。计划批准由用户在工作台完成。',
      parameters:{action:{type:'string',enum:['rules','validate','compile','segments','patch','document_get','document_save'],required:true},projectId:projectParameter,modelId:{type:'string',description:'segments 可指定已注册的视频模型 ID，仅按该模型允许的时长编排。'},operation:{type:'string',enum:['text-to-video','image-to-video','first-last-frame-video'],description:'segments 指定模型后默认按文生视频限制，可选图生或首尾帧。'},maxSegmentSeconds:{type:'integer',description:'segments 按工程帧率只读编排整秒生成片段，每段最长 2–45 秒，默认 15。'},plan:{type:'object',additionalProperties:true},expectedRevision:{type:'integer'},expectedVersion:{type:'integer'},expectedHash:{type:'string',description:'分页时用前页哈希固定同一计划内容'},shotId:{type:'string'},changes:{type:'object',additionalProperties:true},
        section:{type:'string',enum:[...directorReadSections]},documentVersion:{type:'string',enum:['current','previousApproved']},...pageParameters},output,
      async execute(args,exec){exec.signal.throwIfAborted();const sessionId=owner(exec);
        if(args.action==='document_get'||args.action==='document_save'){
          if(args.action==='document_save'){requiredRevision(args.expectedRevision);if(!Number.isSafeInteger(args.expectedVersion)||Number(args.expectedVersion)<0)throw new Error('保存导演文档需要 expectedVersion，请先 document_get');}
          const located=await hub.resolveProject({...args,signal:exec.signal},sessionId),endpoint=args.action==='document_get'?'director.document.get':'director.document.save';
          const value=await hub.call<{document?:DirectorDocument;previousApprovedDocument?:DirectorDocument}>(endpoint,{...args,projectId:located.projectId},{callerSessionId:sessionId});
          if(args.action==='document_get'&&(isPagedRead(args)||args.documentVersion!==undefined)){
            const document=args.documentVersion==='previousApproved'?value.previousApprovedDocument:value.document;
            return json({kind:'video-director',projectId:located.projectId,documentVersion:args.documentVersion??'current',...pagedDirector(document,args)});
          }
          const previous=value.previousApprovedDocument;
          const previousApprovedDocument=previous?{version:previous.version,hash:previous.hash,approvedAt:previous.approvedAt}:undefined;
          return json({kind:'video-director',projectId:located.projectId,document:value.document,previousApprovedDocument});
        }
        if(!['rules','validate','compile','segments','patch'].includes(args.action))throw new Error('导演工具不能批准计划或执行此操作');
        return json({kind:'video-director',...await hub.call<Input>('director.'+args.action,args,{callerSessionId:sessionId})});}}),
    defineTool({name:'video_workflow',description:'在工程已确认的制作模式内执行导演计划、生成候选并检查。先 video_project get 读取制作策略；mode 仍为 unresolved 时先用 video_project setMode 确认代码动画或模型视频，不要执行，也不要要求用户去工作台面板。代码与模型视频禁止自动互换。可传 video_director 校验后的 directorPlan；使用原生对白选 native，明确后配音选 external。maxTasks 为生成次数上限；maxCost 无可靠预报价时停止提交。apply 不代签人工审看；未检查的时序/对白必须在原工作台审看确认。返回稳定 workflow id，通过 get 查询。',
      parameters:{action:{type:'string',enum:['run','list','get','pause','retry','apply'],required:true},projectId:projectParameter,workflowId:{type:'string'},expectedRevision:{type:'integer'},prompt:{type:'string'},visual:{type:'string',enum:['code','image','video']},shotIds:{type:'array',items:{type:'string'}},narration:{type:'boolean'},review:{type:'boolean'},allowImageUpload:{type:'boolean'},imageAssetIds:{type:'array',items:{type:'string'}},maxTasks:{type:'integer'},maxCost:{type:'number'},filmKind:{type:'string',enum:['general','suspense_short','product','explainer','lyrical']},audioStrategy:{type:'string',enum:['native','external','silent']},directorPlan:{type:'object',additionalProperties:true}},output,
      async execute(args,exec){const sessionId=owner(exec),located=await hub.resolveProject({...args,signal:exec.signal},sessionId);exec.signal.throwIfAborted();
        if(['run','apply'].includes(args.action)&&!Number.isSafeInteger(args.expectedRevision))throw new Error('请先读取工程并提供 expectedRevision');
        const value=await hub.call('workflows.'+args.action,{...args,projectId:located.projectId,textRoute:{provider:exec.agent!.options.provider,model:exec.agent!.options.model}},{callerSessionId:sessionId});return json({kind:'video-studio',projectId:located.projectId,workflow:value});}}),
    defineTool({name:'video_media',description:'使用工作台已配置的生图/生视频模型生成候选素材，或查询、恢复、停止等待、请求云端取消和采用结果。preflight 需要当前 expectedRevision，仅检查本地参数、素材和配置，不上传或提交。generate 先注册 DSH 后台 Job，返回稳定 taskId；job_kill 仅停止本地等待，不保证云端取消。retry 仅恢复查询/获取结果，不重新计费提交。apply 必须提供当前 expectedRevision，失败时保留候选素材。仅使用模型注册 ID，不接收接口 URL、密钥、请求头或文件路径。',
      parameters:{action:{type:'string',enum:['capabilities','preflight','generate','batch','list','get','cancel','pause','retry','apply'],required:true},projectId:projectParameter,taskId:{type:'string'},shotId:{type:'string',description:'生成时指定目标，或在 apply 时为尚无目标的候选选择镜头。省略则沿用原目标或仅加入素材库。'},expectedRevision:{type:'integer'},operation:{type:'string',enum:[...MEDIA_OPERATIONS]},prompt:{type:'string'},modelId:{type:'string'},connectionId:{type:'string'},imageAssetIds:{type:'array',items:{type:'string'}},videoAssetId:{type:'string'},audioAssetId:{type:'string'},uploadConsentId:{type:'string',description:'只能由用户在工作台确认生成'},batchId:{type:'string'},items:{type:'array',items:{type:'object',additionalProperties:true}},referenceRoles:{type:'array',items:{type:'string'},description:'与图片逐项对应的用途；先查 capabilities，不支持时不得偷偷改成普通参考'},requiresAudio:{type:'boolean',description:'要求实际产物有原生音轨；未知能力或无声结果拒绝采用'},clientRequestId:{type:'string',description:'同一步骤使用稳定 ID，重试不得用新 ID 偷偷重复付费'},allowImageUpload:{type:'boolean',description:'只有用户明确允许本次上传所选图片时才为 true'},parameters:{type:'object',additionalProperties:true}},output,
      async execute(args,exec){
        const sessionId=owner(exec),context={callerSessionId:sessionId};exec.signal.throwIfAborted();
        if(['generate','batch','list','capabilities','preflight'].includes(args.action)){
          const located=await hub.resolveProject({...args,signal:exec.signal},sessionId);
          if(args.action==='preflight')return json({kind:'video-studio',...await hub.call<Input>('media.preflight',{...args,projectId:located.projectId},context)});
          if(args.action==='capabilities')return json({kind:'video-studio',projectId:located.projectId,capabilities:await hub.call('media.capabilities',{...args,projectId:located.projectId},context)});
          if(args.action==='list')return json({kind:'video-studio',projectId:located.projectId,...await hub.call<Input>('media.list',{projectId:located.projectId},context)});
          if(!Number.isSafeInteger(args.expectedRevision))throw new Error('生成媒体需要 expectedRevision，请先读取工程');
          return startMedia(ctx,hub,args.action==='batch'?{projectId:located.projectId,expectedRevision:args.expectedRevision,batchId:args.batchId,items:args.items}:{...args,projectId:located.projectId},exec);
        }
        if(!['get','cancel','pause','retry','apply'].includes(args.action))throw new Error('媒体任务操作无效');
        const task=await hub.call<MediaTask>('media.'+args.action,{taskId:args.taskId,...(args.projectId?{projectId:args.projectId}:{}),...(args.action==='apply'&&args.shotId!==undefined?{shotId:args.shotId}:{}),expectedRevision:args.expectedRevision},context);
        return json({kind:'video-studio',operation:'media.'+args.action,projectId:task.projectId,taskId:task.id,task});
      }}),
    defineTool({name:'video_project',description:'在当前 DSH 会话创建、打开、绑定或查看视频工程，并可确认基础制作模式。大型工程用 get + section 按摘要、镜头或素材分页。productionPolicy.mode 为 unresolved 时，先确认基础模式再写源码或导出：用户已明确要代码动画或模型视频时，create 带 productionMode，或对已有工程调用 setMode；没说明时先在对话里问一次，不要让用户去工作台制作要求面板点选。已确认的模式只有用户明确要求更换才调用 setMode，代码失败或配置了视频模型都不是更换理由。代码与模型视频禁止自动互换。混合范围、生成图片和导入未知视频仍只能由用户在工作台确认，不要自行推定。对话模型负责导演决策，在已确认的基础模式内通过 video_update 提交分镜和源码；插件负责保存、渲染和检查。用户可随时从工具卡片打开工作台看镜头与帧。',
      parameters:{action:{type:'string',enum:['create','open','get','list','bind','setMode'],required:true},projectId:projectParameter,blank:{type:'boolean',description:'create 时从空时间线开始，省略则提供三个初始镜头。'},forceNew:{type:'boolean',description:'子代理已继承工程时，默认 create 返回该工程，防止团队重复创建；明确需要独立工程时设为 true。'},path:{type:'string',description:'open 时的本地工程目录'},title:{type:'string'},topic:{type:'string'},targetDuration:{type:'number'},target:{type:'object',additionalProperties:true,description:'输出 width、height、fps:{num,den}、音频模式等；可在之后更新。'},
        productionMode:{type:'string',enum:['code_animation','model_video'],description:'create 与 setMode 的基础制作模式。只接受代码动画或模型视频；混合、生图和导入视频不能在这里授权。'},
        section:{type:'string',enum:[...projectReadSections]},expectedRevision:{type:'integer',description:'setMode 必填，须为 video_project get 的 revision。读取分页时也可用来固定快照。'},...pageParameters},output,
      async execute(args,exec){
        const sessionId=owner(exec);exec.signal.throwIfAborted();
        if((args.action==='create'||args.action==='setMode')&&args.productionMode!==undefined&&args.productionMode!=='code_animation'&&args.productionMode!=='model_video')throw new Error('会话只能确认代码动画或模型视频');
        if(args.action==='setMode'){
          if(args.productionMode!=='code_animation'&&args.productionMode!=='model_video')throw new Error('会话只能确认代码动画或模型视频');
          const expectedRevision=requiredRevision(args.expectedRevision);
          const located=await hub.resolveProject({...args,signal:exec.signal},sessionId);exec.signal.throwIfAborted();
          if(expectedRevision!==located.snapshot.project!.revision)throw Object.assign(new Error('视频工程已被用户修改，请先 video_project get 后合并修改'),{code:'REVISION_CONFLICT'});
          const snapshot=await hub.call<StudioSnapshot>('production.set',{projectId:located.projectId,expectedRevision,mode:args.productionMode,sessionId},{callerSessionId:sessionId});
          return receipt(snapshot,routeMeta(located.routing));
        }
        if(args.action==='list'){const routed=await hub.sessionRouting(sessionId,exec.signal);return json({...await hub.call<Input>('list',{sessionId}),...routeMeta(routed.routing),projectId:routed.projectId});}
        if(args.action==='get'){
          const located=await hub.resolveProject({...args,signal:exec.signal},sessionId);
          if(isPagedRead(args))return json({kind:'video-studio',...pagedProject(located.snapshot.project!,args),...projectReadiness(located.snapshot),...routeMeta(located.routing)});
          return receipt(located.snapshot,routeMeta(located.routing));
        }
        if(args.action==='create'&&!args.forceNew){
          try{const inherited=await hub.resolveProject({signal:exec.signal},sessionId);if(inherited.routing.ownerSessionId!==sessionId)return receipt(inherited.snapshot,{...routeMeta(inherited.routing),reusedInheritedProject:true});}
          catch(error){if(!(error instanceof Error&&'code' in error&&error.code==='PROJECT_UNBOUND'))throw error;}
        }
        const snapshot=await hub.call<StudioSnapshot>(args.action,{...args,sessionId,select:false},{callerSessionId:sessionId});
        return receipt(snapshot,routeMeta({callerSessionId:sessionId,ownerSessionId:sessionId,routingSource:'session-binding'}));
      }}),
    defineTool({name:'video_update',description:'把本会话已讨论的制作要求写入视频工程，不另调模型。update 支持 title/topic/targetDuration/target、audioMix、shots(全量替换，按 id 继承，省略 id 新建)、shotOrder、shotPatches:[{id,patch}]、sources:[{shotId,source:{html,css,js}}]。源码是 ES 模块，导出 render(ctx)，可导出 async ready(ctx)；用 ctx.root/canvas/ctx2d/params/assets/localFrame/progress/time/width/height 按帧计算，不用 Date.now 或自行播放动画，保留已有镜头 ID 和可编辑参数。imports 可接收当前会话的 durable attachment 引用、已有本地图片文件或文字；先读工程取得素材和镜头 ID，再做局部修改。',
      parameters:{projectId:projectParameter,update:{type:'object',additionalProperties:true,required:true},imports:{type:'array',items:{type:'object',additionalProperties:true}},requestId:{type:'string',description:'导入的稳定请求 ID，多文件按顺序派生子 ID；相同导入重试应复用。'},expectedRevision:{type:'integer',required:true,description:'video_project get 返回的 revision；所有修改必须填写。版本过期时先读取最新内容，再合并修改。'}},output,
      async execute(args,exec){
        const expectedRevision=requiredRevision(args.expectedRevision);
        const sessionId=owner(exec),located=await hub.resolveProject({...args,signal:exec.signal},sessionId);exec.signal.throwIfAborted();
        if(expectedRevision!==located.snapshot.project!.revision)throw Object.assign(new Error('视频工程已被用户修改，请先 video_project get 后合并修改'),{code:'REVISION_CONFLICT'});
        let revision=expectedRevision;
        for(const [index,item] of (args.imports??[]).entries()){
          const requestId=typeof item.requestId==='string'?item.requestId:importRequestId(exec,item,index,args.requestId);
          const imported=await importAttachment(ctx,hub,located.projectId,item,sessionId,exec.signal,false,revision,requestId),nextRevision=imported.project?.revision;
          // A local append may retry its CAS and preserve another writer's edits.
          // That does not authorize rebasing the caller's remaining mutations.
          if(imported.project?.id!==located.projectId||(nextRevision!==revision&&nextRevision!==revision+1))throw Object.assign(new Error('导入素材已保留，但工程在导入时另有修改；已停止后续导入和更新。请先 video_project get 后合并修改，并复用相同导入 requestId'),{code:'REVISION_CONFLICT',expectedRevision:revision,actualRevision:nextRevision,requestId});
          revision=nextRevision;
        }
        const snapshot=await hub.call<StudioSnapshot>('apply',{...args.update,projectId:located.projectId,sessionId,expectedRevision:revision});return receipt(snapshot,routeMeta(located.routing));
      }}),
    defineTool({name:'video_inspect',description:'读取具体制作要求、源码或实际渲染的指定帧，帮助在会话中检查镜头；frame 是全片零起始整数帧。工具卡片可直接把工作台定位到工程、镜头及帧。仅检查，不会重新创作或改片。',
      parameters:{projectId:projectParameter,shotId:{type:'string'},frame:{type:'integer'},includeSource:{type:'boolean'}},output,
      async execute(args,exec){
        const sessionId=owner(exec),located=await hub.resolveProject({...args,signal:exec.signal},sessionId);exec.signal.throwIfAborted();
        const value=await hub.call('inspect',{...args,projectId:located.projectId,sessionId,signal:exec.signal});return json({kind:'video-studio',projectId:located.projectId,...routeMeta(located.routing),shotId:args.shotId,frame:args.frame,inspection:value});
      }}),
    defineTool({name:'video_render',description:'检查镜头源码、创建实际代码预览，或以当前工程快照导出 MP4。默认后台任务立即返回 jobId，使用 DSH job_output 取进度/结果、job_kill 取消；不会启动新的聊天模型。foreground:true 可等待本次运行完成。',
      parameters:{projectId:projectParameter,action:{type:'string',enum:['preview','check','export'],required:true},foreground:{type:'boolean'}},output,
      async execute(args,exec){
        if(!['preview','check','export'].includes(args.action))throw new Error('会话工具仅支持预览、检查和导出 MP4');
        const sessionId=owner(exec),located=await hub.resolveProject({...args,signal:exec.signal},sessionId),endpoint=args.action==='check'?'preview':args.action;
        if(!args.foreground)return startRender(ctx,hub,located.projectId,sessionId,endpoint,{...args,expectedRevision:located.snapshot.project!.revision},exec,located.routing);
        let ownedTaskId:string|undefined;
        const cancelOwned=async()=>{if(!ownedTaskId)return;const current=await hub.call<StudioSnapshot>('current',{projectId:located.projectId});if(current.task?.id===ownedTaskId&&current.task.status==='running')await hub.call('cancel',{projectId:located.projectId});};
        const cancel=()=>{void cancelOwned().catch(()=>{});};exec.signal.addEventListener('abort',cancel,{once:true});
        try{
          exec.signal.throwIfAborted();let snapshot=await hub.call<StudioSnapshot>(endpoint,{projectId:located.projectId,sessionId,expectedRevision:located.snapshot.project!.revision});
          ownedTaskId=snapshot.task?.id;if(exec.signal.aborted)await cancelOwned();
          while(snapshot.task?.status==='running'){await pause();if(exec.signal.aborted)await cancelOwned();snapshot=await hub.call<StudioSnapshot>('current',{projectId:located.projectId,sessionId});if(ownedTaskId&&snapshot.task?.id!==ownedTaskId)throw new Error('视频任务已被另一任务替换');}
          exec.signal.throwIfAborted();if(snapshot.task?.status==='failed')throw new Error(snapshot.task.error??snapshot.task.message);return receipt(snapshot,{...routeMeta(located.routing),operation:endpoint});
        }finally{exec.signal.removeEventListener('abort',cancel);}
      }}),
    defineTool({name:'video_audio',description:'导入用户配音/音效、编辑音频片段，或使用明确配置的配音提供器合成。local_sfx 用确定性代码在本地合成 tone/sweep/chime/noise/whoosh/click，不调用模型；把 spec、shotId、startSeconds、volume 放在 request。所有写入都必须提供 expectedRevision。import 接收 durable attachment 或本地 path。',
      parameters:{projectId:projectParameter,action:{type:'string',enum:['import','add','update','remove','synthesize','local_sfx'],required:true},attachment:{type:'object',additionalProperties:true},path:{type:'string'},name:{type:'string'},requestId:{type:'string'},request:{type:'object',additionalProperties:true},expectedRevision:{type:'integer',required:true,description:'读取到的工程版本；所有音轨修改前先 get 并填写，版本过期需合并修改。'}},output,
      async execute(args,exec){
        const expectedRevision=requiredRevision(args.expectedRevision);
        const sessionId=owner(exec),located=await hub.resolveProject({...args,signal:exec.signal},sessionId);exec.signal.throwIfAborted();
        if(expectedRevision!==located.snapshot.project!.revision)throw Object.assign(new Error('视频工程已被用户修改，请先 video_project get 后合并修改'),{code:'REVISION_CONFLICT'});
        if(args.action==='synthesize')return startRender(ctx,hub,located.projectId,sessionId,'audio',{...args.request,expectedRevision,action:'synthesize',label:'生成视频配音'},exec,located.routing);
        const requestId=importRequestId(exec,args.request??{attachment:args.attachment,path:args.path,name:args.name},0,args.requestId??(typeof args.request?.requestId==='string'?args.request.requestId:undefined));
        const snapshot=args.action==='local_sfx'?await hub.call<StudioSnapshot>('audio.sfx',{...args.request,name:args.name??args.request?.name,projectId:located.projectId,sessionId,expectedRevision,requestId}):args.action==='import'?await importAttachment(ctx,hub,located.projectId,{...args,...args.request},sessionId,exec.signal,true,expectedRevision,requestId):
          await hub.call<StudioSnapshot>('audio',{...args.request,action:args.action,projectId:located.projectId,sessionId,expectedRevision});
        return receipt(snapshot,{...routeMeta(located.routing),audioClips:snapshot.project?.audioClips});
      }}),
    defineTool({name:'video_quality',description:'读取当前工程的本地质检报告或执行检查。check 检查可测的画面/音频/字幕/时长等条件，last 读取上次报告；不替代人工完整审看、不批准候选、不调用视觉生成模型。',
      parameters:{projectId:projectParameter,action:{type:'string',enum:['check','last'],required:true},expectedRevision:{type:'integer'}},output,
      async execute(args,exec){const sessionId=owner(exec);exec.signal.throwIfAborted();if(!['check','last'].includes(args.action))throw new Error('质检操作无效');const located=await hub.resolveProject({...args,signal:exec.signal},sessionId);
        const report=await hub.call('quality.'+args.action,{projectId:located.projectId,...(args.expectedRevision!==undefined?{expectedRevision:args.expectedRevision}:{})},{callerSessionId:sessionId});return json({kind:'video-studio',projectId:located.projectId,quality:report});}}),
    defineTool({name:'video_canvas',description:'在无限画布上分页查看节点/连线/分组，增改便签、批注、备选草稿镜头、子流程与分组框，或执行自动整理/对齐/分组布局。mutate 与 layout 必须携带 expectedRevision；仅布局或便签编辑不会触发预览重建。不能绕过制作策略直接修改成片授权或删除主镜头/资产。',
      parameters:{
        action:{type:'string',enum:['inspect','mutate','layout'],required:true},
        projectId:projectParameter,
        expectedRevision:{type:'integer',description:'mutate 与 layout 必填，须为读取到的工程 revision'},
        offset:{type:'integer',description:'inspect 分页起点（>=0）'},
        limit:{type:'integer',description:'inspect 每页节点数（1–60，默认 30）'},
        upsertNodes:{type:'array',items:{type:'object',additionalProperties:true}},
        removeNodeIds:{type:'array',items:{type:'string'}},
        upsertEdges:{type:'array',items:{type:'object',additionalProperties:true}},
        removeEdgeIds:{type:'array',items:{type:'string'}},
        upsertFrames:{type:'array',items:{type:'object',additionalProperties:true}},
        removeFrameIds:{type:'array',items:{type:'string'}},
        promoteDraftNodeId:{type:'string'},
        demoteShotId:{type:'string'},
        layoutAction:{type:'string',enum:['arrange','align','group'],description:'layout 子操作'},
        mode:{type:'string',enum:['left','center','right','top','middle','bottom','distribute-h','distribute-v']},
        nodeIds:{type:'array',items:{type:'string'}},
        title:{type:'string'},
        color:{type:'string',enum:['neutral','blue','violet','amber','green','rose']},
      },output,
      async execute(args,exec){
        const sessionId=owner(exec);exec.signal.throwIfAborted();
        if(!['inspect','mutate','layout'].includes(args.action))throw new Error('画布操作无效');
        const located=await hub.resolveProject({...args,signal:exec.signal},sessionId);
        if(args.action==='inspect'){
          const value=await hub.call<Input>('canvas.inspect',{projectId:located.projectId,offset:args.offset,limit:args.limit,expectedRevision:args.expectedRevision},{callerSessionId:sessionId});
          return json({kind:'video-studio',operation:'canvas.inspect',...routeMeta(located.routing),...value});
        }
        const expectedRevision=requiredRevision(args.expectedRevision);
        if(expectedRevision!==located.snapshot.project!.revision)throw Object.assign(new Error('视频工程已被用户修改，请先 video_project get 后合并修改'),{code:'REVISION_CONFLICT'});
        if(args.action==='mutate'){
          const result=await hub.call<StudioSnapshot&{focusNodeId?:string}>('canvas.mutate',{
            projectId:located.projectId,sessionId,expectedRevision,
            upsertNodes:args.upsertNodes,removeNodeIds:args.removeNodeIds,
            upsertEdges:args.upsertEdges,removeEdgeIds:args.removeEdgeIds,
            upsertFrames:args.upsertFrames,removeFrameIds:args.removeFrameIds,
            promoteDraftNodeId:args.promoteDraftNodeId,demoteShotId:args.demoteShotId,
          },{callerSessionId:sessionId});
          return receipt(result,{...routeMeta(located.routing),operation:'canvas.mutate',...(result.focusNodeId?{focusNodeId:result.focusNodeId}:{})});
        }
        const result=await hub.call<StudioSnapshot&{focusNodeId?:string}>('canvas.layout',{
          projectId:located.projectId,sessionId,expectedRevision,
          action:args.layoutAction??'arrange',mode:args.mode,nodeIds:args.nodeIds,title:args.title,color:args.color,
        },{callerSessionId:sessionId});
        return receipt(result,{...routeMeta(located.routing),operation:'canvas.layout',...(result.focusNodeId?{focusNodeId:result.focusNodeId}:{})});
      }})
  ];
}

export function registerSessionTools(ctx:HostContext,hub:ProjectHub){
  if(!ctx.tools)throw new Error('DSH 工具服务尚未加载');
  for(const tool of createSessionTools(ctx,hub))ctx.effect(()=>ctx.tools!.register(tool),`video-studio tool ${tool.name}`);
}
