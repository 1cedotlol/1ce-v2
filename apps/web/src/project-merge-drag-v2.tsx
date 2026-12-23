import React,{createContext,useCallback,useContext,useEffect,useRef,useState} from 'react';
import {notifyV2DataChanged} from './data-refresh-v2';
import ProjectCoverV2 from './project-cover-v2';
import {apiBase,apiFetch} from './api-client-v2';
import './project-merge-drag-v2.css';
import {GlassDialogOverlayV2,GlassDialogSurfaceV2} from './glass-dialog-v2';

export type MergeProjectV2={id:string;kind:'beat'|'pack';title:string;ownerId:number;coverFileId?:number|null;coverStyle?:unknown};
type MergePlanV2=
 |{type:'pair';firstBeatId:string;secondBeatId:string}
 |{type:'add';targetPackId:string;sourceKind:'beat'|'pack';sourceId:string};

export function planProjectMergeV2(source:MergeProjectV2,target:MergeProjectV2):MergePlanV2|null{
 if(source.ownerId!==target.ownerId||(source.kind===target.kind&&source.id===target.id))return null;
 if(source.kind==='beat'&&target.kind==='beat')
  return {type:'pair',firstBeatId:source.id,secondBeatId:target.id};
 if(target.kind==='pack')
  return {type:'add',targetPackId:target.id,sourceKind:source.kind,sourceId:source.id};
 // Dropping a pack onto a beat adds the beat to the dragged pack.
 return {type:'add',targetPackId:source.id,sourceKind:'beat',sourceId:target.id};
}
type MergeContextV2={
 viewerId:number|null;active:MergeProjectV2|null;targetKey:string|null;busy:boolean;
 begin:(project:MergeProjectV2,event:React.DragEvent<HTMLElement>)=>void;
 over:(project:MergeProjectV2,event:React.DragEvent<HTMLElement>)=>void;
 leave:(project:MergeProjectV2,event:React.DragEvent<HTMLElement>)=>void;
 drop:(project:MergeProjectV2,event:React.DragEvent<HTMLElement>)=>void;
 end:()=>void;touchStart:(project:MergeProjectV2,event:React.TouchEvent<HTMLElement>)=>void;
 suppressClick:()=>boolean;
};
const MergeContext=createContext<MergeContextV2|null>(null);
const key=(project:MergeProjectV2)=>project.kind+':'+project.id;
export function ProjectMergeDragProviderV2({viewerId,children}:{viewerId?:number|null;children:React.ReactNode}){
 const id=Number.isSafeInteger(viewerId)&&Number(viewerId)>0?Number(viewerId):null;
 const [active,setActive]=useState<MergeProjectV2|null>(null);
 const [targetKey,setTargetKey]=useState<string|null>(null);
 const [touchPreview,setTouchPreview]=useState<{x:number;y:number}|null>(null);
 const [pair,setPair]=useState<{source:MergeProjectV2;target:MergeProjectV2}|null>(null);
 const [pairName,setPairName]=useState('');
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState<{error:boolean;text:string}|null>(null);
 const sourceRef=useRef<MergeProjectV2|null>(null);
 const touchCleanup=useRef<(()=>void)|null>(null);
 const touchPreviewEl=useRef<HTMLDivElement|null>(null);
 const ignoreClickUntil=useRef(0);
 const busyRef=useRef(false);
 const resetDrag=useCallback(()=>{
  sourceRef.current=null;setActive(null);setTargetKey(null);setTouchPreview(null);
 },[]);
 const cancelTouch=useCallback(()=>{touchCleanup.current?.();touchCleanup.current=null;resetDrag();},[resetDrag]);
 useEffect(()=>()=>{touchCleanup.current?.();},[]);
 useEffect(()=>{cancelTouch();setPair(null);setMessage(null);},[id,cancelTouch]);
 useEffect(()=>{const keydown=(event:KeyboardEvent)=>{if(event.key==='Escape'){cancelTouch();if(!busyRef.current)setPair(null);}};window.addEventListener('keydown',keydown);return()=>window.removeEventListener('keydown',keydown);},[cancelTouch]);
 const request=async(path:string,payload:unknown)=>{
  if(!apiBase)throw Error('API is not configured');
  return apiFetch<{id?:string;added?:number;track_count?:number}>(path,{method:'POST',cache:'no-store',json:payload,error:'Unable to combine projects'});
 };
 const apply=async(plan:MergePlanV2,title?:string)=>{
  if(busyRef.current||!id)return;
  busyRef.current=true;setBusy(true);setMessage(null);
  try{
   if(plan.type==='pair'){
    const name=title?.trim()||'';
    if(!name||name.length>180)throw Error('Enter a pack name (1–180 characters)');
    await request('/api/library/projects/packs/pair',{...plan,title:name});
    setMessage({error:false,text:'Pack created with both beats'});
   }else{
    const data=await request('/api/library/projects/pack/'+plan.targetPackId+'/add',{
     sourceKind:plan.sourceKind,sourceId:plan.sourceId
    });
    setMessage({error:false,text:data.added?'Added '+data.added+' beat'+(data.added===1?'':'s')+' to pack':'All beats are already in this pack'});
   }
   notifyV2DataChanged(['library','publications','saves'],id);
   setPair(null);
  }catch(error){
   setMessage({error:true,text:error instanceof Error?error.message:'Unable to combine projects'});
  }finally{busyRef.current=false;setBusy(false);}
 };
 const finish=(source:MergeProjectV2|null,target:MergeProjectV2|null)=>{
  resetDrag();
  if(!id||!source||!target||source.ownerId!==id||target.ownerId!==id||busyRef.current)return;
  const plan=planProjectMergeV2(source,target);
  if(!plan)return;
  if(plan.type==='pair'){
   setPair({source,target});setPairName('New pack');setMessage(null);
  }else void apply(plan);
 };
 const begin=(project:MergeProjectV2,event:React.DragEvent<HTMLElement>)=>{
  if(!id||busyRef.current||project.ownerId!==id||event.target instanceof Element&&event.target.closest('button,input,a')){
   event.preventDefault();return;
  }
  cancelTouch();
  sourceRef.current=project;setActive(project);setTargetKey(null);setMessage(null);
  event.dataTransfer.effectAllowed='copy';
  event.dataTransfer.setData('application/x-1ce-merge',key(project));
  const source=event.currentTarget;
  event.dataTransfer.setDragImage(source,source.clientWidth/2,source.clientHeight/2);
 };
 const over=(project:MergeProjectV2,event:React.DragEvent<HTMLElement>)=>{
  const source=sourceRef.current;
  if(!source||!id||project.ownerId!==id||!planProjectMergeV2(source,project))return;
  event.preventDefault();event.dataTransfer.dropEffect='copy';
  setTargetKey(current=>current===key(project)?current:key(project));
 };
 const leave=(project:MergeProjectV2,event:React.DragEvent<HTMLElement>)=>{
  if(event.relatedTarget instanceof Node&&event.currentTarget.contains(event.relatedTarget))return;
  setTargetKey(current=>current===key(project)?null:current);
 };
 const drop=(project:MergeProjectV2,event:React.DragEvent<HTMLElement>)=>{
  const source=sourceRef.current;
  if(!source||event.dataTransfer.getData('application/x-1ce-merge')!==key(source))return;
  event.preventDefault();event.stopPropagation();
  ignoreClickUntil.current=Date.now()+650;
  finish(source,project);
 };
 const touchStart=(project:MergeProjectV2,event:React.TouchEvent<HTMLElement>)=>{
  if(!id||busyRef.current||project.ownerId!==id||event.target instanceof Element&&event.target.closest('button,input,a'))return;
  const point=event.touches[0];
  if(!point||event.touches.length!==1)return;
  touchCleanup.current?.();
  const finger=point.identifier,startX=point.clientX,startY=point.clientY;
  let lastX=startX,lastY=startY,started=false,cancelled=false;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const findTarget=(x:number,y:number):MergeProjectV2|null=>{
   const element=document.elementFromPoint(x,y)?.closest<HTMLElement>('[data-v2-merge-key]');
   const raw=element?.dataset.v2MergeKey;
   if(!raw||raw===key(project)||element?.dataset.v2MergeOwner!==String(id))return null;
   const kind=element?.dataset.v2MergeKind;
   if(kind!=='beat'&&kind!=='pack')return null;
   return {kind,id:raw.slice(kind.length+1),title:element?.dataset.v2MergeTitle||'',ownerId:id};
  };
  const move=(e:TouchEvent)=>{
   const current=Array.from(e.touches).find(t=>t.identifier===finger);
   if(!current)return;
   lastX=current.clientX;lastY=current.clientY;
   if(!started){
    if(Math.hypot(lastX-startX,lastY-startY)>10){cancelled=true;clearTimeout(timer);}
    return;
   }
   if(e.cancelable)e.preventDefault();
   if(touchPreviewEl.current){touchPreviewEl.current.style.left=lastX+'px';touchPreviewEl.current.style.top=lastY+'px';}
   const target=findTarget(lastX,lastY);
   setTargetKey(target&&planProjectMergeV2(project,target)?key(target):null);
  };
  const cleanup=()=>{
   clearTimeout(timer);window.removeEventListener('touchmove',move);
   window.removeEventListener('touchend',end);window.removeEventListener('touchcancel',cancel);
   touchCleanup.current=null;
  };
  const end=(e:TouchEvent)=>{
   if(!Array.from(e.changedTouches).some(t=>t.identifier===finger))return;
   if(started){
    if(e.cancelable)e.preventDefault();
    ignoreClickUntil.current=Date.now()+650;
    const target=findTarget(lastX,lastY);
    cleanup();finish(project,target);
   }else{cleanup();resetDrag();}
  };
  const cancel=()=>{cleanup();resetDrag();};
  timer=setTimeout(()=>{
   if(cancelled||busyRef.current)return;
   started=true;sourceRef.current=project;setActive(project);setMessage(null);
   setTouchPreview({x:lastX,y:lastY});
  },420);
  window.addEventListener('touchmove',move,{passive:false});
  window.addEventListener('touchend',end,{passive:false});
  window.addEventListener('touchcancel',cancel);
  touchCleanup.current=cleanup;
 };
 const suppressClick=()=>Date.now()<ignoreClickUntil.current;
 const context:MergeContextV2={viewerId:id,active,targetKey,busy,begin,over,leave,drop,end:resetDrag,touchStart,suppressClick};
 return <MergeContext.Provider value={context}>
  {children}
  {touchPreview&&active&&<div ref={touchPreviewEl} className="v2-merge-touch-preview" style={{left:touchPreview.x,top:touchPreview.y}} aria-hidden="true"><ProjectCoverV2 ownerId={active.ownerId} fileId={active.coverFileId} title={active.title} className={'v2-merge-touch-art'+(active.kind==='beat'?' is-beat':'')} fallbackLogo={active.kind==='beat'} fallbackPackLogo={active.kind==='pack'} coverStyle={active.coverStyle} kind={active.kind} projectId={active.id}/><strong>{active.title}</strong><small>{active.kind==='pack'?'Pack':'Beat'}</small></div>}
  {pair&&<GlassDialogOverlayV2 className="v2-merge-dialog-overlay" onMouseDown={e=>{if(e.target===e.currentTarget&&!busy){setPair(null);setMessage(null)}}}>
   <GlassDialogSurfaceV2 as="form" className="v2-merge-dialog" busy={busy} onDismiss={()=>{setPair(null);setMessage(null)}} role="dialog" aria-modal="true" aria-label="Create pack" onSubmit={e=>{
    e.preventDefault();void apply({type:'pair',firstBeatId:pair.source.id,secondBeatId:pair.target.id},pairName);
   }}>
    <header><h2>Create pack</h2><button type="button" aria-label="Close" disabled={busy} onClick={()=>{setPair(null);setMessage(null)}}>×</button></header><p title={pair.source.title+" + "+pair.target.title}>2 tracks selected</p>
    <label><input aria-label="Pack name" autoFocus onFocus={event=>event.currentTarget.select()} required maxLength={180} value={pairName} disabled={busy} onChange={e=>setPairName(e.target.value)}/></label>
    {message?.error&&<p className="v2-project-dialog-error" role="alert">{message.text}</p>}
    <footer><button type="button" disabled={busy} onClick={()=>{setPair(null);setMessage(null)}}>Cancel</button><button type="submit" disabled={busy||!pairName.trim()}>{busy?'Creating…':'Create'}</button></footer>
   </GlassDialogSurfaceV2></GlassDialogOverlayV2>}
  {message&&!(pair&&message.error)&&<div className={'v2-merge-feedback'+(message.error?' is-error':'')} role={message.error?'alert':'status'}>
   <span>{message.text}</span><button type="button" aria-label="Dismiss project merge message" onClick={()=>setMessage(null)}>×</button>
  </div>}
 </MergeContext.Provider>;
}

export function useProjectMergeCardV2(project:MergeProjectV2,enabled:boolean){
 const context=useContext(MergeContext);
 const canDrag=!!enabled&&context?.viewerId===project.ownerId&&!context.busy;
 const target=canDrag&&!!context?.active&&!!planProjectMergeV2(context.active,project);
 const isTarget=!!target&&context?.targetKey===key(project);
 return {
  draggable:canDrag,
  mergeKey:canDrag?key(project):undefined,
  owner:canDrag?project.ownerId:undefined,
  kind:canDrag?project.kind:undefined,
  title:canDrag?project.title:undefined,
  target:isTarget,source:!!canDrag&&context?.active?.id===project.id&&context.active.kind===project.kind,
  onDragStart:(event:React.DragEvent<HTMLElement>)=>{if(canDrag)context?.begin(project,event);},
  onDragOver:(event:React.DragEvent<HTMLElement>)=>{if(canDrag)context?.over(project,event);},
  onDragLeave:(event:React.DragEvent<HTMLElement>)=>{if(canDrag)context?.leave(project,event);},
  onDrop:(event:React.DragEvent<HTMLElement>)=>{if(canDrag)context?.drop(project,event);},
  onDragEnd:()=>context?.end(),
  onTouchStart:(event:React.TouchEvent<HTMLElement>)=>{if(canDrag)context?.touchStart(project,event);},
  suppressClick:()=>context?.suppressClick()||false
 };
}
