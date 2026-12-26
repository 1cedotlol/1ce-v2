import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {FolderPlus,FolderInput,ListPlus,Eye,EyeOff,Download,Trash2,ChevronRight,Check,ArrowLeft,Pencil} from 'lucide-react';
import BulkVisualDialogV2 from './bulk-visual-dialog-v2';
import type {BulkVisualItemV2} from './bulk-visual-v2';
import {GlassDialogOverlayV2,GlassDialogSurfaceV2} from './glass-dialog-v2';
import ProjectCoverV2 from './project-cover-v2';
import type {LibraryBeatV2,LibraryPackV2} from './project-read-v2';
import {placeMenuV2,scrolledMenuV2} from './place-menu-v2';
import './home-multi-selection-v2.css';

export type HomeSelectionProjectV2=({kind:'beat'}&LibraryBeatV2)|({kind:'pack'}&LibraryPackV2);
export type MultiActionV2='create'|'add'|'queue'|'publish'|'download'|'delete'|'hide-home';
export const homeProjectKeyV2=(p:{kind:string;id:string})=>p.kind+':'+p.id;
type Point={x:number;y:number};
type Rect={left:number;top:number;width:number;height:number};
type Menu={x:number;y:number;projects:HomeSelectionProjectV2[]};
type Dialog={action:MultiActionV2;projects:HomeSelectionProjectV2[];target?:string};
const rect=(a:Point,b:Point):Rect=>({left:Math.min(a.x,b.x),top:Math.min(a.y,b.y),width:Math.abs(a.x-b.x),height:Math.abs(a.y-b.y)});
export function selectionRangeV2(keys:readonly string[],anchor:string|null,target:string){
 const a=anchor?keys.indexOf(anchor):-1,b=keys.indexOf(target);
 return b<0?[]:a<0?[target]:keys.slice(Math.min(a,b),Math.max(a,b)+1);
}
export const rectIntersectsV2=(a:Rect,b:Rect)=>a.left<b.left+b.width&&a.left+a.width>b.left&&a.top<b.top+b.height&&a.top+a.height>b.top;
// Keep the gesture's origin in content coordinates, not the moving viewport.
export function marqueeAreaV2(origin:Point,gridBounds:Pick<Rect,'left'|'top'>,pointer:Point,viewport:{top:number;bottom:number}):Rect{
 return rect({x:origin.x+gridBounds.left,y:origin.y+gridBounds.top},{x:pointer.x,y:Math.max(viewport.top,Math.min(viewport.bottom,pointer.y))});
}
export function marqueeScrollSpeedV2(y:number,top:number,bottom:number):number{
 const edge=Math.min(84,Math.max(0,(bottom-top)/3));
 if(!edge)return 0;
 const penetration=y<top+edge?-Math.min(1,(top+edge-y)/edge):y>bottom-edge?Math.min(1,(y-bottom+edge)/edge):0;
 return Math.sign(penetration)*1100*penetration*penetration;
}
function marqueeScrollRoot(element:HTMLElement):HTMLElement{
 for(let node=element.parentElement;node&&node!==document.body&&node!==document.documentElement;node=node.parentElement){
  if(/^(auto|scroll|overlay)$/.test(getComputedStyle(node).overflowY)&&node.scrollHeight>node.clientHeight)return node;
 }
 return (document.scrollingElement||document.documentElement) as HTMLElement;
}
function marqueeViewport(root:HTMLElement){
 const documentRoot=root===document.scrollingElement||root===document.documentElement||root===document.body;
 const bounds=root.getBoundingClientRect();
 let top=documentRoot?0:Math.max(0,bounds.top+root.clientTop),bottom=documentRoot?window.innerHeight:Math.min(window.innerHeight,bounds.top+root.clientTop+root.clientHeight);
 const header=document.querySelector<HTMLElement>('.onece-workspace-header');
 const dock=document.querySelector<HTMLElement>('.onece-player-dock.v2-active-player');
 if(header&&header.getClientRects().length){const box=header.getBoundingClientRect();if(box.top<=top+1&&box.bottom<bottom)top=Math.max(top,box.bottom);}
 if(dock&&dock.getClientRects().length){const box=dock.getBoundingClientRect();if(box.top>top&&box.top<bottom)bottom=box.top;}
 return {top,bottom:Math.max(top,bottom)};
}
const isControl=(target:EventTarget|null)=>target instanceof Element&&!!target.closest('input,textarea,select,button:not(.beat-track-play),a,[contenteditable=true]');
// T190: a row of the open pack. The track list owns its tap, hold and drag, and
// asks pressRow and menuRow whether the gesture belongs to the selection.
const isTrackRow=(target:EventTarget|null)=>target instanceof Element&&!!target.closest('.beat-track-list');
const cardKey=(target:EventTarget|null)=>target instanceof Element?target.closest<HTMLElement>('[data-v2-home-project]')?.dataset.v2HomeProject:undefined;

export function useHomeMultiSelectionV2({enabled,packId=null,viewerId,projects,packs,loadTracks,run,canPublish,onVisualSaved}:{enabled:boolean;/** The open pack when its tracks are the projects; null on Home. */packId?:string|null;viewerId?:number;projects:HomeSelectionProjectV2[];packs:LibraryPackV2[];loadTracks:(projects:HomeSelectionProjectV2[],signal:AbortSignal)=>Promise<LibraryBeatV2[]>;run:(action:MultiActionV2,projects:HomeSelectionProjectV2[],options:{title:string;target?:string;signal:AbortSignal;progress:(value:string)=>void})=>Promise<void>;canPublish:boolean;onVisualSaved:(items:BulkVisualItemV2[])=>void}){
 const [selected,setSelected]=useState<string[]>([]);
 const anchor=useRef<string|null>(null),grid=useRef<HTMLDivElement|null>(null);
 const [menu,setMenu]=useState<Menu|null>(null),[submenu,setSubmenu]=useState(false),[dialog,setDialog]=useState<Dialog|null>(null);
 const [title,setTitle]=useState('New pack'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[progress,setProgress]=useState('');
 const [trackCount,setTrackCount]=useState<number|null>(null),[marquee,setMarquee]=useState<Rect|null>(null),[dropTarget,setDropTarget]=useState<string|null>(null);
 const [notice,setNotice]=useState(''),[visualBeats,setVisualBeats]=useState<LibraryBeatV2[]|null>(null);
 const running=useRef<AbortController|null>(null),drag=useRef<HomeSelectionProjectV2[]|null>(null),dragImage=useRef<HTMLElement|null>(null);
 const pointerCleanup=useRef<(()=>void)|null>(null),touchCleanup=useRef<(()=>void)|null>(null),ignoreClick=useRef(0);
 const menuRef=useRef<HTMLDivElement|null>(null);
 const keys=projects.map(homeProjectKeyV2),keySet=new Set(keys);
 const chosen=selected.filter(k=>keySet.has(k));
 const snapshot=(ids:readonly string[])=>projects.filter(p=>ids.includes(homeProjectKeyV2(p)));
 const clear=()=>{setSelected([]);anchor.current=null;setMenu(null);setSubmenu(false)};
 const resetDrag=()=>{drag.current=null;dragImage.current?.remove();dragImage.current=null;setDropTarget(null)};
 const toggle=(key:string)=>{setSelected(prev=>prev.includes(key)?prev.filter(k=>k!==key):[...prev,key]);anchor.current=key;setMenu(null)};
 const openMenu=(items:HomeSelectionProjectV2[],x:number,y:number)=>{setMenu({projects:items,x,y});setSubmenu(false);setNotice('')};
 useEffect(()=>{
  clear();setDialog(null);setVisualBeats(null);setBusy(false);setError('');setProgress('');setNotice('');setMarquee(null);resetDrag();
  return()=>{running.current?.abort();running.current=null;pointerCleanup.current?.();touchCleanup.current?.();dragImage.current?.remove();};
 },[enabled,packId,viewerId]);
 useEffect(()=>{
  if(!enabled)return;
  const keydown=(event:KeyboardEvent)=>{
   if(isControl(event.target)||document.querySelector('[aria-modal=true]'))return;
   if(event.key==='Escape'){event.preventDefault();clear();return;}
   if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='a'){
    event.preventDefault();setSelected(keys);anchor.current=keys[0]??null;setMenu(null);
   }
  };
  document.addEventListener('keydown',keydown);
  return()=>document.removeEventListener('keydown',keydown);
 },[enabled,keys.join('|')]);
 useEffect(()=>{
  if(!menu)return;
  const dismiss=(event:PointerEvent)=>{if(!menuRef.current?.contains(event.target as Node)){setMenu(null);setSubmenu(false)}};
  const close=()=>{setMenu(null);setSubmenu(false)};
  const scroll=(event:Event)=>{if(!scrolledMenuV2(event))close()};
  document.addEventListener('pointerdown',dismiss);window.addEventListener('resize',close);window.addEventListener('scroll',scroll,true);
  menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
  return()=>{document.removeEventListener('pointerdown',dismiss);window.removeEventListener('resize',close);window.removeEventListener('scroll',scroll,true)};
 },[menu]);
 const countProjects=dialog?.projects??menu?.projects;
 useEffect(()=>{
  setTrackCount(null);
  if(!countProjects?.length)return;
  const controller=new AbortController();
  void loadTracks(countProjects,controller.signal).then(rows=>{if(!controller.signal.aborted)setTrackCount(new Set(rows.map(b=>b.id)).size)}).catch(()=>{});
  return()=>controller.abort();
 },[countProjects,viewerId]);
 const begin=(action:MultiActionV2,items:HomeSelectionProjectV2[],target?:string)=>{
  setMenu(null);setSubmenu(false);setTitle('New pack');setError('');setProgress('');setDialog({action,projects:items,target});
 };
 const close=()=>{if(!busy){setDialog(null);setError('')}};
 const submit=async()=>{
  if(!dialog||running.current||busy)return;
  if(['create','add','publish','delete','hide-home'].includes(dialog.action)&&dialog.projects.length>100){setError('Select up to 100 projects per batch.');return;}
  const controller=new AbortController();running.current=controller;setBusy(true);setError('');setProgress('');
  try{
   await run(dialog.action,dialog.projects,{title,target:dialog.target,signal:controller.signal,progress:value=>{if(!controller.signal.aborted)setProgress(value)}});
   if(controller.signal.aborted)return;
   setDialog(null);clear();setNotice(({create:'Pack created',add:'Tracks added',queue:'Added to queue',publish:'Projects published',download:'ZIP downloaded',delete:'Projects moved to Trash','hide-home':'Beats removed from Home'})[dialog.action]);
  }catch(err){if(!controller.signal.aborted)setError(err instanceof Error?err.message:'Unable to complete selection action')}
  finally{if(running.current===controller){running.current=null;setBusy(false)}}
 };
 const consume=(event:React.SyntheticEvent)=>{event.preventDefault();event.stopPropagation()};
 // True when the click changed the selection instead of opening the project.
 const press=(event:React.MouseEvent,key:string)=>{
  if(event.shiftKey){setSelected(selectionRangeV2(keys,anchor.current,key));setMenu(null);return true;}
  if(event.ctrlKey||event.metaKey){toggle(key);return true;}
  // A touch selection persists between taps; an ordinary desktop click
  // returns to the normal single-project open behavior.
  if(touchMode.current&&chosen.length){toggle(key);return true;}
  clear();return false;
 };
 const onClickCapture=(event:React.MouseEvent)=>{
  if(!enabled)return;
  if(Date.now()<ignoreClick.current){consume(event);return;}
  const key=cardKey(event.target);
  if(!key){if(!isControl(event.target))clear();return;}
  if(isControl(event.target)||isTrackRow(event.target))return;
  if(press(event,key))consume(event);
 };
 const pressRow=(event:React.MouseEvent,key:string)=>enabled&&keySet.has(key)&&press(event,key);
 // True when the selection answered a right click or a long press on a row.
 const menuRow=(event:React.MouseEvent,key:string)=>{
  if(!enabled||!keySet.has(key))return false;
  if(chosen.length>1&&chosen.includes(key)){consume(event);openMenu(snapshot(chosen),event.clientX,event.clientY);return true;}
  if(!touchMode.current)clear();
  else if(chosen.length&&!chosen.includes(key)){consume(event);toggle(key);return true;}
  return false;
 };
 const touchMode=useRef(false),ownContextMenu=useRef(false),longPressNow=useRef<(()=>void)|null>(null);
 // Touch long press with nothing selected opens the card's own menu (the same
 // one as a right click); the menu offers "Select" to start a selection.
 const openCardMenu=(target:Element,x:number,y:number)=>{
  ownContextMenu.current=true;
  try{target.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:x,clientY:y}));}
  finally{ownContextMenu.current=false;}
 };
 const onContextMenuCapture=(event:React.MouseEvent)=>{
  if(!enabled||isTrackRow(event.target))return;
  const key=cardKey(event.target);
  if(touchMode.current&&key){
   if(ownContextMenu.current)return; // Our own long press: let the card open its menu.
   consume(event); // The long-press gesture owns the Home touch context menu.
   longPressNow.current?.(); // Android sends its native long-press menu event: act on it right away.
   return;
  }
  if(key&&chosen.includes(key)&&chosen.length>1){consume(event);openMenu(snapshot(chosen),event.clientX,event.clientY);}
  else if(!touchMode.current){clear();}
 };
 const onPointerDownCapture=(event:React.PointerEvent<HTMLDivElement>)=>{
  if(!enabled||isControl(event.target))return;
  const key=cardKey(event.target);
  touchMode.current=event.pointerType==='touch';
  if(isTrackRow(event.target))return;
  if(event.pointerType==='touch'&&key){
   touchCleanup.current?.();
   const start={x:event.clientX,y:event.clientY},pid=event.pointerId;
   const target=event.target as Element;
   let timer:ReturnType<typeof setTimeout>,held=false;
   const clean=()=>{clearTimeout(timer);window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',end);window.removeEventListener('pointercancel',end);if(longPressNow.current===fire)longPressNow.current=null;touchCleanup.current=null};
   const move=(e:PointerEvent)=>{if(!held&&e.pointerId===pid&&Math.hypot(e.clientX-start.x,e.clientY-start.y)>10)clean()};
   const end=(e:PointerEvent)=>{if(e.pointerId===pid){if(held)ignoreClick.current=Date.now()+500;clean()}};
   const fire=()=>{
    if(held)return;
    held=true;clearTimeout(timer);ignoreClick.current=Date.now()+900;
    if(chosen.includes(key)&&chosen.length>1)openMenu(snapshot(chosen),start.x,start.y);
    else if(chosen.length&&!chosen.includes(key))toggle(key);
    else openCardMenu(target,start.x,start.y);
   };
   timer=setTimeout(fire,480);longPressNow.current=fire;
   window.addEventListener('pointermove',move);window.addEventListener('pointerup',end);window.addEventListener('pointercancel',end);touchCleanup.current=clean;
   return;
  }
  if(event.button!==0||event.pointerType==='touch'||key||event.target instanceof Element&&event.target.closest('[role=dialog]'))return;
  // In a pack the rectangle starts around the track list and scrolls with it.
  const surface=event.currentTarget,content=surface.querySelector<HTMLElement>('.beat-track-list')??surface;
  pointerCleanup.current?.();
  const start={x:event.clientX,y:event.clientY},pid=event.pointerId;
  const bounds=content.getBoundingClientRect();
  const origin={x:start.x-bounds.left,y:start.y-bounds.top};
  const root=marqueeScrollRoot(content);
  const initial=event.ctrlKey||event.metaKey?chosen:[];
  let moved=false,frame=0,lastTime=0,latest=start,lastSelection=initial,scrollRemainder=0;
  const refresh=()=>{
   const viewport=marqueeViewport(root);
   const area=marqueeAreaV2(origin,content.getBoundingClientRect(),latest,viewport);
   // Hit-test the full rectangle, including offscreen rows. Only the
   // visual overlay is clipped to the unobstructed scroll viewport.
   const top=Math.max(viewport.top,area.top),bottom=Math.min(viewport.bottom,area.top+area.height);
   setMarquee({...area,top,height:Math.max(0,bottom-top)});
   const hits=Array.from(content.querySelectorAll<HTMLElement>('[data-v2-home-project]')).filter(el=>rectIntersectsV2(area,el.getBoundingClientRect())).map(el=>el.dataset.v2HomeProject!);
   const next=[...new Set([...initial,...hits])];
   if(next.length!==lastSelection.length||next.some((key,index)=>key!==lastSelection[index])){
    lastSelection=next;setSelected(next);
   }
   anchor.current=hits[0]??null;
  };
  const tick=(time:number)=>{
   const elapsed=lastTime?Math.min(32,time-lastTime):16;lastTime=time;
   const viewport=marqueeViewport(root);
   const speed=marqueeScrollSpeedV2(latest.y,viewport.top,viewport.bottom);
   // Fractional steps accumulate so shallow edge penetration still scrolls.
   if(!speed||Math.sign(scrollRemainder)!==Math.sign(speed))scrollRemainder=0;
   scrollRemainder+=speed*elapsed/1000;
   const step=Math.trunc(scrollRemainder);scrollRemainder-=step;
   if(step)root.scrollTo({top:root.scrollTop+step,behavior:'instant'});
   refresh();
   frame=requestAnimationFrame(tick);
  };
  const clean=()=>{
   cancelAnimationFrame(frame);
   window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',end);window.removeEventListener('pointercancel',end);
   window.removeEventListener('blur',cancel);window.removeEventListener('keydown',escape,true);
   surface.classList.remove('v2-multi-selecting');
   pointerCleanup.current=null;setMarquee(null);
  };
  const move=(e:PointerEvent)=>{
   if(e.pointerId!==pid)return;
   latest={x:e.clientX,y:e.clientY};
   if(!moved&&Math.hypot(latest.x-start.x,latest.y-start.y)<5)return;
   e.preventDefault();
   if(!moved){moved=true;surface.classList.add('v2-multi-selecting');frame=requestAnimationFrame(tick);}
   refresh();
  };
  const cancel=()=>{if(moved)ignoreClick.current=Date.now()+250;clean()};
  const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();cancel();clear()}};
  const end=(e:PointerEvent)=>{if(e.pointerId!==pid)return;if(moved){ignoreClick.current=Date.now()+250;}else if(!initial.length)clear();clean()};
  window.addEventListener('pointermove',move,{passive:false});window.addEventListener('pointerup',end);window.addEventListener('pointercancel',end);
  window.addEventListener('blur',cancel);window.addEventListener('keydown',escape,true);pointerCleanup.current=clean;

 };
 const onDragStartCapture=(event:React.DragEvent)=>{
  if(!enabled)return;
  const key=cardKey(event.target);
  if(!key||!chosen.includes(key)||chosen.length<2){clear();return;}
  event.stopPropagation();drag.current=snapshot(chosen);
  event.dataTransfer.effectAllowed='copy';event.dataTransfer.setData('application/x-1ce-selection','selection');
  const card=event.target instanceof Element?event.target.closest<HTMLElement>('[data-v2-home-project]'):null;
  if(card){
   const image=document.createElement('div');image.className='v2-multi-drag-image';
   for(const k of chosen.slice(0,3)){
    const element=Array.from(grid.current?.querySelectorAll<HTMLElement>('[data-v2-home-project]')||[]).find(el=>el.dataset.v2HomeProject===k);
    const art=element?.querySelector('.beat-pack-art');
    if(art){const clone=art.cloneNode(true) as HTMLElement;clone.querySelectorAll('button').forEach(n=>n.remove());image.appendChild(clone)}
   }
   const count=document.createElement('span');count.textContent=String(chosen.length);image.appendChild(count);document.body.appendChild(image);dragImage.current=image;
   event.dataTransfer.setDragImage(image,48,48);
  }
 };
 const onDragOverCapture=(event:React.DragEvent)=>{
  if(!drag.current)return;
  event.stopPropagation();const key=cardKey(event.target);
  if(!key||drag.current.some(p=>homeProjectKeyV2(p)===key)){setDropTarget(null);return;}
  event.preventDefault();event.dataTransfer.dropEffect='copy';setDropTarget(key);
 };
 const onDropCapture=(event:React.DragEvent)=>{
  const items=drag.current;if(!items)return;
  consume(event);const target=projects.find(p=>homeProjectKeyV2(p)===cardKey(event.target));resetDrag();
  if(!target||items.some(p=>homeProjectKeyV2(p)===homeProjectKeyV2(target)))return;
  ignoreClick.current=Date.now()+350;
  if(target.kind==='pack')begin('add',items,target.id);
  else begin('create',[...items,target]);
 };
 const onDragEndCapture=(event:React.DragEvent)=>{if(drag.current){event.stopPropagation();resetDrag()}};
 const handlers={onClickCapture,onContextMenuCapture,onPointerDownCapture,onDragStartCapture,onDragOverCapture,onDropCapture,onDragEndCapture,
  onDragLeaveCapture:(event:React.DragEvent)=>{if(drag.current&&!event.currentTarget.contains(event.relatedTarget as Node|null))setDropTarget(null)},
  onTouchStartCapture:(event:React.TouchEvent)=>{if(enabled&&cardKey(event.target)&&!isTrackRow(event.target))event.stopPropagation()}};
 const menuItems=[{action:'create',group:0,label:'Create pack',Icon:FolderPlus},{action:'add',group:0,label:'Add to...',Icon:FolderInput},{action:'queue',group:0,label:'Add to queue',Icon:ListPlus},{action:'visual',group:1,label:'Edit',Icon:Pencil},{action:'publish',group:1,label:'Publish',Icon:Eye},{action:'download',group:1,label:'Download',Icon:Download},{action:'hide-home',group:2,label:'Remove from Home',Icon:EyeOff},{action:'delete',group:2,label:'Delete',Icon:Trash2}] as const;
 const editVisual=(items:HomeSelectionProjectV2[])=>{setMenu(null);setSubmenu(false);setVisualBeats(items.flatMap(p=>p.kind==='beat'?[p]:[]))};
 const available=menu?packs.filter(p=>p.id!==packId&&!menu.projects.some(q=>q.kind==='pack'&&q.id===p.id)):[];
 const ui=enabled&&createPortal(<>
  {marquee&&<div className="v2-multi-marquee" style={marquee} aria-hidden="true"/>}
  {menu&&<div ref={node=>{menuRef.current=node;placeMenuV2(node,menu.x,menu.y)}} className="v2-multi-menu" role="menu" aria-label="Selected project actions" style={{left:menu.x,top:menu.y}} onContextMenu={consume} onKeyDown={e=>{if(e.key==='Escape'){consume(e);setMenu(null)}if(e.key==='ArrowDown'||e.key==='ArrowUp'){consume(e);const nodes=Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')||[]),i=nodes.indexOf(document.activeElement as HTMLButtonElement);nodes[(i+(e.key==='ArrowDown'?1:-1)+nodes.length)%nodes.length]?.focus()}}}>
   <div className="v2-multi-menu-summary"><span className="v2-multi-stack"><Check size={14}/></span><div><strong>{menu.projects.length} projects</strong><small>{trackCount===null?'Selected projects':trackCount+' tracks selected'}</small></div></div>
   {submenu?<><button role="menuitem" type="button" onClick={()=>setSubmenu(false)}><ArrowLeft size={16}/> Existing packs</button><div className="v2-multi-pack-options">{available.map(p=><button key={p.id} role="menuitem" type="button" onClick={()=>begin('add',menu.projects,p.id)}><ProjectCoverV2 ownerId={viewerId} fileId={p.cover_file_id} title={p.title} className="v2-glass-pack-cover" fallbackPackLogo coverStyle={p.cover_style} kind="pack" projectId={p.id}/><span className="v2-glass-pack-meta"><strong>{p.title}</strong><small>{p.track_count} tracks</small></span></button>)}
   {!available.length&&<small>No other packs yet.</small>}</div></>:
   menuItems.filter(item=>item.action==='visual'?menu.projects.every(p=>p.kind==='beat'):item.action!=='hide-home'||!packId&&menu.projects.every(p=>p.kind==='beat'&&p.pack_count>0)).map(({action,group,label,Icon},i,shown)=><React.Fragment key={action}>{group!==shown[i-1]?.group&&<hr/>}<button type="button" role="menuitem" className={action==='delete'?'danger':''} disabled={action==='publish'&&!canPublish} onClick={()=>action==='add'?setSubmenu(true):action==='visual'?editVisual(menu.projects):begin(action,menu.projects)}><Icon size={16}/><span>{label}</span>{action==='add'&&<ChevronRight size={14}/>}</button></React.Fragment>)}
  </div>}
  {dialog&&<GlassDialogOverlayV2 className="v2-multi-overlay" onMouseDown={e=>{if(e.target===e.currentTarget)close()}}><GlassDialogSurfaceV2 as="form" busy={busy} onDismiss={close} role="dialog" aria-modal="true" aria-label={menuItems.find(i=>i.action===dialog.action)?.label} onSubmit={e=>{e.preventDefault();void submit()}}>
   <header><h2>{menuItems.find(i=>i.action===dialog.action)?.label}</h2><button type="button" disabled={busy} onClick={close} aria-label="Close">×</button></header>
   <p className="v2-multi-muted">{dialog.projects.length} projects{trackCount!==null?' · '+trackCount+' distinct tracks':''}</p>
   {dialog.action==='create'&&<input aria-label="Pack name" autoFocus onFocus={e=>e.currentTarget.select()} value={title} onChange={e=>setTitle(e.target.value)} maxLength={180} required disabled={busy}/>}
   {dialog.action==='add'&&<p className="v2-multi-muted">Add to {packs.find(p=>p.id===dialog.target)?.title??'selected pack'}.</p>}
   {dialog.action==='hide-home'&&<p className="v2-multi-muted">Remove these beats from the Home grid? They remain available in their packs. No files will be deleted.</p>}
   {dialog.action==='delete'&&<p className="v2-multi-muted">Move selected projects to Trash? Tracks exclusive to deleted packs are also moved. Shared tracks remain unless explicitly selected. Publishing and sharing are revoked. Restore from Trash within 30 days.</p>}
   {dialog.action==='publish'&&<p className="v2-multi-muted">Make these projects public on your profile. Already published projects stay published.</p>}
   {dialog.action==='download'&&<p className="v2-multi-muted">Download original tracks and stems in one ZIP, up to 750 MB.</p>}
   {progress&&<p role="status" className="v2-multi-muted">{progress}</p>}
   {error&&<p role="alert" className="v2-project-dialog-error">{error}</p>}
   <footer><button type="button" disabled={busy} onClick={close}>Cancel</button><button type="submit" className={dialog.action==='delete'?'danger':''} disabled={busy||dialog.action==='create'&&!title.trim()||dialog.action==='publish'&&!canPublish}>{busy?'Working…':dialog.action==='delete'?'Move to Trash':dialog.action==='create'?'Create':dialog.action==='add'?'Add':dialog.action==='queue'?'Add to queue':dialog.action==='publish'?'Publish':dialog.action==='hide-home'?'Remove':'Download'}</button></footer>
  </GlassDialogSurfaceV2></GlassDialogOverlayV2>}
  {visualBeats&&<BulkVisualDialogV2 beats={visualBeats} userId={viewerId} onClose={()=>setVisualBeats(null)} onSaved={onVisualSaved}
   onDone={()=>{setVisualBeats(null);clear();setNotice('Visuals updated')}}/>}
  {notice&&<div className="v2-merge-feedback" role="status"><span>{notice}</span><button type="button" aria-label="Dismiss" onClick={()=>setNotice('')}>×</button></div>}
 </>,document.body);
 // "Select" in a card's touch menu starts a selection with that project.
 const select=(key:string)=>{if(enabled&&keySet.has(key)&&!chosen.includes(key))toggle(key)};
 const touchActive=()=>enabled&&touchMode.current;
 return {grid,handlers,selected:new Set(chosen),dropTarget,count:chosen.length,ui,select,touchActive,pressRow,menuRow};
}
