import type { ClientRpc } from '../shared/types.ts';
import { RpcStudioApi, StudioController } from './controller.ts';
import { Studio } from './Studio.tsx';
import { VideoStudioIcon } from './VideoStudioIcon.tsx';
import css from './styles.css?inline';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { sessionDirectory, sessionTarget, type HostSessionList, type HostWorkspaceList, type Observable, type SessionTarget } from './session-host-adapter.ts';
import {assertClientContract} from '../shared/host-contract.ts';
import {setLocale,useLocale,systemMessage,t as uiText} from './i18n.ts';
import {defaultCanvasRegistry} from './canvas/registry.ts';
import {registerBuiltinCanvasPacks} from './canvas/packs/index.ts';

declare global {
  // Expose the live registry so third-party DSH plugins can register custom canvas packs.
  // eslint-disable-next-line no-var
  var __YINGLIU_CANVAS_REGISTRY__: typeof defaultCanvasRegistry | undefined;
}

type RecordValue=Record<string,unknown>;
function object(value:unknown):RecordValue{return value!==null&&typeof value==='object'&&!Array.isArray(value)?value as RecordValue:{};}
interface VideoCardProps {toolName:string;phase:'preparing'|'start'|'result';sessionId:string;block:{meta?:unknown;argsRaw?:string;call?:{argsRaw:string}|null;content?:readonly {type:string;text?:string}[];isError?:boolean};}
interface DockContext extends ClientContext {
  sidebarRight:{openTab(kind:string):void};
  sidebarRightTabs:{register(definition:{id:string;kind:string;title:()=>string;guide:readonly {id:string;order:number;title:()=>string;icon:typeof VideoStudioIcon}[]}):()=>void};
}

interface ClientContext {
  connection:{rpc:ClientRpc};
  slots:{inject(name:string,setup:()=>unknown):unknown;register(options:object,component:unknown):unknown};
  locale:{register(namespace:string,dictionaries:object):()=>void;bind(namespace:string):(key:string)=>string;getSnapshot?():{active:string};subscribe?(listener:()=>void):()=>void};
  theme?:{getTheme():{active:{colorScheme:'light'|'dark'}}};
  layout:{selectPanel(id:string|null):void;panelInfo:Observable<{activePanelId:string|null}>};
  uiWorkspace:{openSession(target:SessionTarget):void};
  sessions:{list:Observable<HostSessionList>;refresh():Promise<void>;refreshProjections(id:string):Promise<void>;subagentAddress(id:string):SessionTarget|undefined};
  workspaces:{list:Observable<HostWorkspaceList>};
  effect(setup:()=>void|(()=>void),label?:string):unknown;
  inject?(services:readonly string[],setup:(scope:DockContext)=>void):unknown;
  on(event:string,listener:()=>void):()=>void;
}
const panelId='video-studio';
const dockId='yingliu-video-studio';
const entryCopy={
  zh:{language:'zh',view:'映流',dockOpen:'在右侧打开映流',dockError:'无法打开右侧工作台'},
  en:{language:'en',view:'Video Studio',dockOpen:'Open Video Studio in the right sidebar',dockError:'Unable to open Video Studio in the right sidebar'},
};
export const inject=['slots','locale','connection','theme','layout','uiWorkspace','sessions','workspaces'];
export function apply(ctx:ClientContext):void {
  assertClientContract(ctx);
  registerBuiltinCanvasPacks(defaultCanvasRegistry);
  globalThis.__YINGLIU_CANVAS_REGISTRY__=defaultCanvasRegistry;
  ctx.effect(()=>()=>{if(globalThis.__YINGLIU_CANVAS_REGISTRY__===defaultCanvasRegistry)delete globalThis.__YINGLIU_CANVAS_REGISTRY__;},'video-studio: canvas registry lifetime');
  const abort=new AbortController();
  const controller=new StudioController(new RpcStudioApi(ctx.connection.rpc,abort.signal));
  let directEntry=false;
  ctx.effect(()=>{
    let previous=ctx.layout.panelInfo.getSnapshot().activePanelId;
    return ctx.layout.panelInfo.subscribe(()=>{
      const panel=ctx.layout.panelInfo.getSnapshot().activePanelId;
      if(panel===panelId&&previous!==panelId){
        if(directEntry)directEntry=false;
        else void controller.showProjects();
      }
      previous=panel;
    });
  },'video-studio: explicit navigation entry');
  ctx.effect(()=>()=>{void controller.dispose().finally(()=>abort.abort());},'video-studio: plugin lifetime');
  ctx.effect(()=>{const flush=()=>{controller.persistDrafts();void controller.flush();};window.addEventListener('pagehide',flush);window.addEventListener('blur',flush);return()=>{window.removeEventListener('pagehide',flush);window.removeEventListener('blur',flush);};},'video-studio: save on leaving');
  ctx.effect(()=>ctx.locale.register('video-studio',{zh:{...entryCopy.zh,panel:'映流 · 视频工作台',project:'视频工程',update:'更新视频',inspect:'检查镜头与帧',render:'渲染视频',audio:'制作音频',canvas:'无限画布',locateNode:'定位画布节点',preparing:'准备调用',running:'正在执行',submitted:'已提交后台任务',complete:'已完成',failed:'执行失败',open:'打开工作台',frame:'查看指定帧',return:'返回会话',details:'查看调用记录'},en:{...entryCopy.en,panel:'Video Studio',project:'Video project',update:'Update video',inspect:'Inspect shots and frames',render:'Render video',audio:'Produce audio',canvas:'Infinite canvas',locateNode:'Locate canvas node',preparing:'Preparing',running:'Running',submitted:'Submitted to background job',complete:'Completed',failed:'Failed',open:'Open studio',frame:'View frame',return:'Return to session',details:'Call details'}}),'video-studio: copy');
  const t=ctx.locale.bind('video-studio');
  const syncLocale=()=>setLocale(ctx.locale.getSnapshot?.().active??t('language'));
  syncLocale();
  ctx.effect(()=>ctx.locale.subscribe?.(syncLocale)??ctx.on('locale/change',syncLocale),'video-studio: language');
  const syncTheme=()=>controller.setScheme(ctx.theme?.getTheme().active.colorScheme||(document.body.hasAttribute('data-ds-dark-theme')?'dark':'light'));
  syncTheme();ctx.effect(()=>ctx.on('theme/change',syncTheme),'video-studio: theme');
  ctx.effect(()=>{const style=document.createElement('style');style.dataset.plugin='dsh-video-studio';style.textContent=css;document.head.append(style);return()=>style.remove();},'video-studio: styles');
  function SessionStudio({sessionId}:{sessionId?:string}){
    const locale=useLocale();
    const list=useSyncExternalStore(listener=>ctx.sessions.list.subscribe(listener),()=>ctx.sessions.list.getSnapshot(),()=>ctx.sessions.list.getSnapshot());
    const workspaces=useSyncExternalStore(listener=>ctx.workspaces.list.subscribe(listener),()=>ctx.workspaces.list.getSnapshot(),()=>ctx.workspaces.list.getSnapshot());
    const [sessionsLoading,setSessionsLoading]=useState(false),[sessionsError,setSessionsError]=useState('');
    const current=sessionId??Object.values(list.byId).find(row=>(row.retainedBy?.mainView??0)>0)?.id;
    const sessions=useMemo(()=>sessionDirectory(list,workspaces),[list,workspaces,locale]);
    const refresh=async(requestedId?:string)=>{
      setSessionsLoading(true);setSessionsError('');
      try{
        await ctx.sessions.refresh();
        const roots=new Set([requestedId,current,...Object.keys(controller.getSnapshot().sessionBindings)].filter((id):id is string=>!!id));
        const directory=ctx.sessions.list.getSnapshot();
        for(const id of roots){const parent=directory.byId[id]?.origin==='subagent'?directory.byId[id]?.parentId:undefined;if(parent)roots.add(parent);}
        await Promise.all([...roots].map(id=>ctx.sessions.refreshProjections(id)));
      }catch(error){setSessionsError(error instanceof Error?error.message:'会话目录读取失败');}
      finally{setSessionsLoading(false);}
    };
    useEffect(()=>{void refresh();},[]);
    useEffect(()=>{if(sessionId)void controller.refreshProjects();},[sessionId]);
    return <Studio controller={controller} currentSessionId={current} sessions={sessions} sessionsLoading={sessionsLoading} sessionsError={sessionsError} onRefreshSessions={refresh} onOpenSession={id=>ctx.uiWorkspace.openSession(sessionTarget(id,ctx.sessions.list.getSnapshot(),value=>ctx.sessions.subagentAddress(value)))}/>;
  }
  function MainStudio(){
    return <div className="vs-embedded-surface" data-video-studio-surface="main"><SessionStudio/></div>;
  }
  function ConversationStudio({sessionId}:{sessionId:string}){
    return <div className="vs-embedded-surface" data-video-studio-surface="conversation"><SessionStudio sessionId={sessionId}/></div>;
  }
  function DockStudio({sessionId}:{sessionId:string}){
    return <div className="vs-embedded-surface" data-video-studio-surface="right"><SessionStudio sessionId={sessionId}/></div>;
  }
  function VideoCard({toolName,phase,sessionId,block}:VideoCardProps){
    useLocale();
    const [error,setError]=useState('');let args:RecordValue={};
    try{args=object(JSON.parse(block.argsRaw??block.call?.argsRaw??'{}'));}catch{/* A preparing stream may not contain complete JSON yet. */}
    let meta=object(block.meta);
    if(meta.kind!=='video-studio')for(const content of block.content??[]){try{const value=object(JSON.parse(content.text??''));if(value.kind==='video-studio'){meta=value;break;}}catch{/* Other tools and interrupted calls keep their raw record below. */}}
    const inspection=object(meta.inspection),inspectionFrame=object(inspection.frame);
    const projectId=typeof meta.projectId==='string'?meta.projectId:typeof args.projectId==='string'?args.projectId:undefined;
    const shotId=typeof meta.shotId==='string'?meta.shotId:typeof inspectionFrame.shotId==='string'?inspectionFrame.shotId:typeof args.shotId==='string'?args.shotId:undefined;
    const focusNodeId=typeof meta.focusNodeId==='string'?meta.focusNodeId:undefined;
    const frame=typeof meta.frame==='number'?meta.frame:typeof inspectionFrame.frame==='number'?inspectionFrame.frame:typeof args.frame==='number'?args.frame:undefined;
    const linkedSession=typeof meta.callerSessionId==='string'?meta.callerSessionId:typeof meta.sessionId==='string'?meta.sessionId:sessionId;
    const title=t(({video_project:'project',video_update:'update',video_inspect:'inspect',video_render:'render',video_audio:'audio',video_canvas:'canvas'} as Record<string,string>)[toolName]??'project');
    const state=t(phase==='preparing'?'preparing':phase==='start'?'running':block.isError?'failed':meta.status==='running'&&typeof meta.jobId==='string'?'submitted':'complete');
    const open=async(nodeId?:string)=>{if(!projectId)return;try{await controller.focusProject(projectId,{shotId,frame,nodeId,sessionId:linkedSession});directEntry=ctx.layout.panelInfo.getSnapshot().activePanelId!=='video-studio';ctx.layout.selectPanel('video-studio');setError('');}catch(cause){directEntry=false;setError(cause instanceof Error?cause.message:String(cause));}};
    const returnToSession=()=>{try{ctx.uiWorkspace.openSession(sessionTarget(linkedSession,ctx.sessions.list.getSnapshot(),value=>ctx.sessions.subagentAddress(value)));setError('');}catch(cause){setError(cause instanceof Error?cause.message:String(cause));}};
    return <section data-video-tool={toolName} data-video-project={projectId} data-video-caller-session={linkedSession} data-video-owner-session={typeof meta.ownerSessionId==='string'?meta.ownerSessionId:undefined} className="vs-toolcard">
      <div className="vs-toolcard-title"><strong>{title}</strong><small>{state}</small></div>
      {typeof meta.title==='string'&&<p>{meta.title} · v{String(meta.revision??'')}</p>}
      {typeof meta.jobId==='string'&&<p>Job · {meta.jobId}</p>}
      {meta.routingSource==='subagent-ancestor'&&<p>{uiText('子代理 / 团队调用 · 使用上级会话影片')}</p>}
      {projectId&&<div className="vs-toolcard-actions"><button type="button" onClick={()=>void open()}>{frame===undefined?t('open'):t('frame')+(frame===undefined?'':` · ${frame}`)}</button>{focusNodeId&&<button type="button" onClick={()=>void open(focusNodeId)}>{t('locateNode')}</button>}<button type="button" onClick={returnToSession}>{t('return')}</button></div>}
      {error&&<p role="alert">{systemMessage(error)}</p>}
      <details className="vs-toolcard-details"><summary>{t('details')}</summary><pre>{(block.content??[]).map(content=>content.text??'').join('\n')||JSON.stringify(args,null,2)}</pre></details>
    </section>;
  }
  ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:panelId,locale:'video-studio'},MainStudio));
  ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({name:'sidebar.panellist',id:panelId,order:35,label:()=>t('panel'),locale:'video-studio'},VideoStudioIcon));
  ctx.slots.inject('conversation.view',()=>ctx.slots.register({name:'conversation.view',id:panelId,order:35,label:()=>t('view'),locale:'video-studio'},ConversationStudio));
  // Keep the global panel available when the optional DSH right-sidebar plugin is absent.
  ctx.inject?.(['sidebarRight','sidebarRightTabs'],scope=>{
    function OpenDock(){
      useLocale();
      const [error,setError]=useState('');
      const open=()=>{
        try{scope.sidebarRight.openTab(panelId);setError('');}
        catch(cause){setError(cause instanceof Error?cause.message:entryCopy.zh.dockError);}
      };
      return <span className="vs-dock-entry">
        <button type="button" className="vs-dock-entry-button" aria-label={t('dockOpen')} title={t('dockOpen')} onClick={open}><VideoStudioIcon size={16}/></button>
        {error&&<span role="alert" className="vs-dock-entry-error">{t('dockError')} · {systemMessage(error)}</span>}
      </span>;
    }
    scope.effect(()=>scope.sidebarRightTabs.register({
      id:dockId,kind:panelId,title:()=>t('panel'),
      guide:[{id:panelId,order:45,title:()=>t('panel'),icon:VideoStudioIcon}],
    }),'video-studio: right sidebar tab');
    scope.slots.inject('sidebar.right.pane.tab',()=>scope.slots.register({name:'sidebar.right.pane.tab',key:dockId,locale:'video-studio'},DockStudio));
    scope.slots.inject('conversation.session.header.utilities',()=>scope.slots.register({name:'conversation.session.header.utilities',id:dockId,order:35,locale:'video-studio'},OpenDock));
  });
  ctx.slots.inject('tool.call.toolview',function*(){for(const key of ['video_project','video_update','video_inspect','video_render','video_audio','video_canvas'])yield ctx.slots.register({name:'tool.call.toolview',key,locale:'video-studio'},VideoCard);});
  ctx.effect(()=>ctx.on('connection/reset',()=>{void controller.load();}),'video-studio: reconnect');
  void controller.load();
}
