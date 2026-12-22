import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { t, useLocale } from './i18n.ts';
import { Icon } from './icons.tsx';
import { Dialog } from './Dialog.tsx';
import { createToastStore } from './toast-store.ts';

const reducedMotion=()=>typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches;

export function Toasts({store}:{store:ReturnType<typeof createToastStore>}){
  useLocale();
  const items=useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
  return <div className="vs-toasts" role="region" aria-label={t("通知")}>
    {items.map(item=><div key={item.id} className={`vs-toast is-${item.tone} ${item.leaving?'is-leaving':''}`} role={item.tone==='error'?'alert':'status'}
      onMouseEnter={()=>store.hold(item.id,true)} onMouseLeave={()=>store.hold(item.id,false)}>
      <span className="vs-toast-icon"><Icon name={item.tone==='success'?'check':item.tone==='error'?'warning':item.tone==='warning'?'warning':'info'}/></span>
      <div className="vs-toast-body"><span>{item.message}</span>{item.detail&&<small>{item.detail}</small>}</div>
      {item.action&&<button type="button" className="vs-toast-action" disabled={item.leaving} onClick={()=>{if(item.action?.available?.()!==false)item.action?.run();store.dismiss(item.id);}}>{item.action.label}</button>}
      <button type="button" className="vs-toast-close" aria-label={t("关闭提示")} onClick={()=>store.dismiss(item.id)}><Icon name="close"/></button>
    </div>)}
  </div>;
}

interface ConfirmOptions { title:string; body?:string; confirmLabel?:string; cancelLabel?:string; tone?:'danger'|'default' }
interface ConfirmRequest extends ConfirmOptions { id:number; leaving?:boolean; resolve:(value:boolean)=>void }
function createConfirmStore(){
  let pending:ConfirmRequest|null=null;
  let serial=0;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const listeners=new Set<()=>void>();
  function emit():void{for(const listener of [...listeners])listener();}
  function finish(requestId:number,value:boolean):void{
    if(!pending||pending.id!==requestId)return;
    const {resolve}=pending;
    clearTimeout(timer);timer=undefined;pending=null;emit();resolve(value);
  }
  function cancel():void{if(pending)finish(pending.id,false);}
  return {
    getSnapshot:()=>pending,
    subscribe(listener:()=>void):()=>void{listeners.add(listener);return()=>listeners.delete(listener);},
    ask(input:ConfirmOptions):Promise<boolean>{
      cancel();
      return new Promise(resolve=>{pending={...input,id:++serial,resolve};emit();});
    },
    settle(requestId:number,value:boolean):void{
      if(!pending||pending.id!==requestId||pending.leaving)return;
      if(reducedMotion()){finish(requestId,value);return;}
      pending={...pending,leaving:true};emit();
      timer=setTimeout(()=>finish(requestId,value),150);
    },
    cancel,
    finish,
  };
}

interface PopoverEntry {
  id:number;
  label:string;
  align:'start'|'end';
  leaving:boolean;
  anchor:RefObject<HTMLButtonElement>;
  getRender:()=>((close:()=>void)=>ReactNode);
}
function createPopoverStore(){
  let entry:PopoverEntry|null=null;
  let serial=0;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const listeners=new Set<()=>void>();
  const emit=()=>{for(const fn of [...listeners])fn();};
  const closeNow=(id?:number)=>{
    if(!entry||(id!==undefined&&entry.id!==id))return;
    clearTimeout(timer);timer=undefined;entry=null;emit();
  };
  const close=(id?:number)=>{
    if(!entry||(id!==undefined&&entry.id!==id)||entry.leaving)return;
    if(reducedMotion()){closeNow(entry.id);return;}
    const targetId=entry.id;
    entry={...entry,leaving:true};emit();
    timer=setTimeout(()=>closeNow(targetId),140);
  };
  return {
    getSnapshot:()=>entry,
    subscribe(fn:()=>void):()=>void{listeners.add(fn);return()=>listeners.delete(fn);},
    open(spec:Omit<PopoverEntry,'id'|'leaving'>):number{
      clearTimeout(timer);timer=undefined;
      entry={...spec,id:++serial,leaving:false};
      emit();
      return entry.id;
    },
    refresh(id:number){
      if(entry&&entry.id===id)emit();
    },
    close,
    closeNow,
  };
}

const ConfirmationContext=createContext<ReturnType<typeof createConfirmStore>|null>(null);
const PopoverContext=createContext<ReturnType<typeof createPopoverStore>|null>(null);

export function ConfirmationScope({children}:{children:ReactNode}){
  const [store]=useState(createConfirmStore);
  const [popovers]=useState(createPopoverStore);
  useEffect(()=>()=>{store.cancel();popovers.closeNow();},[store,popovers]);
  return <ConfirmationContext.Provider value={store}><PopoverContext.Provider value={popovers}>{children}</PopoverContext.Provider></ConfirmationContext.Provider>;
}
const nativeConfirm=async(input:ConfirmOptions):Promise<boolean>=>typeof window!=='undefined'&&typeof window.confirm==='function'&&window.confirm(input.body?`${input.title}\n\n${input.body}`:input.title);
export function useConfirmAction(){return useContext(ConfirmationContext)?.ask??nativeConfirm;}
export function useCancelConfirmation(){return useContext(ConfirmationContext)?.cancel;}
export function ConfirmHost(){
  useLocale();
  const store=useContext(ConfirmationContext);
  return store&&<ConfirmPanel store={store}/>;
}
function ConfirmPanel({store}:{store:ReturnType<typeof createConfirmStore>}){
  const request=useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
  if(!request)return null;
  return <Dialog key={request.id} label={request.title} leaving={!!request.leaving} onClose={()=>store.finish(request.id,false)} className={`vs-confirm ${request.tone==='danger'?'is-danger':''}`}>
    <div className="vs-confirm-icon"><Icon name={request.tone==='danger'?'warning':'info'}/></div>
    <h2>{request.title}</h2>
    {request.body&&<p>{request.body}</p>}
    <div className="vs-modal-actions">
      <button type="button" disabled={request.leaving} onClick={()=>store.settle(request.id,false)}>{request.cancelLabel||t("取消")}</button>
      <button type="button" data-dialog-autofocus disabled={request.leaving} className={request.tone==='danger'?'vs-btn-danger-solid':'vs-primary'} onClick={()=>store.settle(request.id,true)}>{request.confirmLabel||t("确认")}</button>
    </div>
  </Dialog>;
}

/**
 * Renders the active popover directly under `.vs-studio` so it escapes every
 * overflow-clipped panel without pulling in `react-dom` (keeping DSH seed
 * compatibility at react + react/jsx-runtime only) and without leaking across
 * dual main/right workbenches.
 */
export function PopoverHost(){
  const store=useContext(PopoverContext);
  return store&&<PopoverLayer store={store}/>;
}
function PopoverLayer({store}:{store:ReturnType<typeof createPopoverStore>}){
  const [,force]=useState(0);
  useEffect(()=>store.subscribe(()=>force(n=>n+1)),[store]);
  const entry=store.getSnapshot();
  const panelRef=useRef<HTMLDivElement>(null);
  const [coords,setCoords]=useState<{top?:number;bottom?:number;left:number;placement:'top'|'bottom';ready:boolean}>({left:0,placement:'bottom',ready:false});

  useLayoutEffect(()=>{
    if(!entry)return;
    const anchor=entry.anchor.current,layer=panelRef.current;
    const container=layer?.closest<HTMLElement>('.vs-studio');
    if(!anchor||!layer||!container){store.closeNow(entry.id);return;}
    const place=()=>{
      if(!anchor.isConnected||!anchor.getClientRects().length){store.closeNow(entry.id);return;}
      const ar=anchor.getBoundingClientRect();
      const cr=container.getBoundingClientRect();
      const lw=layer.offsetWidth||220;
      const lh=layer.offsetHeight||120;
      const gap=6,margin=8;
      const spaceBelow=cr.bottom-ar.bottom-margin;
      const spaceAbove=ar.top-cr.top-margin;
      const flip=spaceBelow<lh+gap&&spaceAbove>spaceBelow;
      const rawLeft=entry.align==='end'?ar.right-cr.left-lw:ar.left-cr.left;
      const maxLeft=Math.max(margin,cr.width-lw-margin);
      const left=Math.max(margin,Math.min(maxLeft,rawLeft));
      if(flip)setCoords({bottom:Math.max(margin,cr.bottom-ar.top+gap),left,placement:'top',ready:true});
      else setCoords({top:Math.max(margin,ar.bottom-cr.top+gap),left,placement:'bottom',ready:true});
    };
    place();
    const observer=typeof ResizeObserver!=='undefined'?new ResizeObserver(place):null;
    observer?.observe(container);observer?.observe(anchor);observer?.observe(layer);
    window.addEventListener('resize',place);
    window.addEventListener('scroll',place,true);
    return()=>{observer?.disconnect();window.removeEventListener('resize',place);window.removeEventListener('scroll',place,true);};
  },[entry?.id,entry?.align,store]);

  useEffect(()=>{
    if(!entry)return;
    const id=entry.id;
    const away=(event:PointerEvent)=>{
      const target=event.target as Node;
      if(!panelRef.current?.contains(target)&&!entry.anchor.current?.contains(target))store.close(id);
    };
    const key=(event:KeyboardEvent)=>{
      const target=event.target as Node|null;
      const studio=panelRef.current?.closest('.vs-studio');
      if(event.key==='Escape'&&target&&studio?.contains(target)){event.preventDefault();event.stopPropagation();store.close(id);entry.anchor.current?.focus();}
    };
    document.addEventListener('pointerdown',away,true);
    document.addEventListener('keydown',key,true);
    const frame=requestAnimationFrame(()=>{
      const first=panelRef.current?.querySelector<HTMLElement>('button:not(:disabled),select,input,textarea');
      first?.focus({preventScroll:true});
    });
    return()=>{
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown',away,true);
      document.removeEventListener('keydown',key,true);
    };
  },[entry?.id,store]);

  if(!entry)return null;
  const style:CSSProperties={
    position:'absolute',
    top:coords.top!==undefined?`${coords.top}px`:undefined,
    bottom:coords.bottom!==undefined?`${coords.bottom}px`:undefined,
    left:`${coords.left}px`,
    right:'auto',
    visibility:coords.ready?'visible':'hidden',
  };
  return <div
    ref={panelRef}
    key={entry.id}
    data-menu-material=""
    style={style}
    className={`vs-popover-panel vs-popover-portal is-${entry.align} is-place-${coords.placement} ${entry.leaving?'is-leaving':''}`.trim()}
    role="dialog"
    aria-label={entry.label}
  >{entry.getRender()(()=>store.close(entry.id))}</div>;
}

/** Small popover anchored to its trigger; escapes overflow containers via Studio-scoped PopoverHost. */
export function Popover({trigger,children,align='end',className='',label}:{trigger:(props:{open:boolean;toggle:()=>void;ref:RefObject<HTMLButtonElement>})=>ReactNode;children:(close:()=>void)=>ReactNode;align?:'start'|'end';className?:string;label:string}){
  const store=useContext(PopoverContext);
  const button=useRef<HTMLButtonElement>(null);
  const activeId=useRef<number|null>(null);
  const renderRef=useRef(children);
  renderRef.current=children;
  const [fallbackOpen,setFallbackOpen]=useState(false);
  const isOpen=useSyncExternalStore(
    fn=>store?store.subscribe(fn):()=>{},
    ()=>store?(store.getSnapshot()!==null&&store.getSnapshot()!.id===activeId.current&&!store.getSnapshot()!.leaving):fallbackOpen,
    ()=>false,
  );

  useEffect(()=>{
    if(store&&activeId.current!==null&&store.getSnapshot()?.id===activeId.current){
      store.refresh(activeId.current);
    }
  });
  useEffect(()=>()=>{if(store&&activeId.current!==null)store.closeNow(activeId.current);},[store]);

  const toggle=()=>{
    if(!store){setFallbackOpen(v=>!v);return;}
    const current=store.getSnapshot();
    if(current&&current.id===activeId.current&&!current.leaving){store.close(current.id);return;}
    activeId.current=store.open({label,align,anchor:button,getRender:()=>renderRef.current});
  };

  return <div className={`vs-popover ${isOpen?'is-open':''} ${className}`}>
    {trigger({open:isOpen,toggle,ref:button})}
    {!store&&fallbackOpen&&<div data-menu-material="" className={`vs-popover-panel is-${align} is-place-bottom`} role="dialog" aria-label={label}>{children(()=>setFallbackOpen(false))}</div>}
  </div>;
}
