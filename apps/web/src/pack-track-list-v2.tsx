import React,{useEffect,useRef,useState} from 'react';
import {Mic} from 'lucide-react';
import type {LibraryBeatV2} from './project-read-v2';
import {packTrackDragPositionV2,packTrackRowOffsetV2,type PackTrackBoxV2} from './pack-track-order-v2';

type Props={
 tracks:LibraryBeatV2[];
 current:LibraryBeatV2|null;
 playing:boolean;
 reorderDisabled:boolean;
 onPlay:(beat:LibraryBeatV2)=>void;
 onOpen:(beat:LibraryBeatV2)=>void;
 onMenu:(event:React.MouseEvent,beat:LibraryBeatV2)=>void;
 onReorder?:(fromId:string,toId:string)=>void;
 /** T190: selected tracks as 'beat:<id>'. */
 selected?:ReadonlySet<string>;
 /** T190: true when the click selects the track instead of playing it. */
 onSelect?:(event:React.MouseEvent,beat:LibraryBeatV2)=>boolean;
 /** T144: replaces the "•••" open button (share link page: per-track download). */
 renderAction?:(beat:LibraryBeatV2)=>React.ReactNode;
};
type Drag={
 pointerId:number;startY:number;from:number;to:number;row:HTMLLIElement;
 tracks:LibraryBeatV2[];boxes:PackTrackBoxV2[]|null;
 /** Touch drags start lifted; one released without moving opens the track menu. */
 touch:boolean;moved:boolean;
};
/** A touch or pen press that becomes a drag only after holdMs without moving. */
type Hold={
 pointerId:number;x:number;y:number;pageY:number;from:number;row:HTMLLIElement;
 button:HTMLButtonElement;tracks:LibraryBeatV2[];timer:number;menu:boolean;
};
type Preview={tracks:LibraryBeatV2[];boxes:PackTrackBoxV2[];from:number;to:number;settling:boolean};
const dragThreshold=6;
// T161: on touch screens a track lifts only after the finger rests on it for a
// second, so scrolling through a pack never reorders it by accident.
const holdMs=1000;
const holdSlop=10;
const measureRows=(list:HTMLOListElement)=>Array.from(list.children,row=>{
 const rect=row.getBoundingClientRect();
 return {top:rect.top,height:rect.height};
});

export default function PackTrackListV2({tracks,current,playing,reorderDisabled,onPlay,onOpen,onMenu,onReorder,selected,onSelect,renderAction}:Props){
 const list=useRef<HTMLOListElement|null>(null);
 const drag=useRef<Drag|null>(null);
 const hold=useRef<Hold|null>(null);
 const longPress=useRef(false);
 const suppressClick=useRef(false);
 const [preview,setPreview]=useState<Preview|null>(null);
 const visiblePreview=preview?.tracks===tracks?preview:null;
 const reorderable=Boolean(onReorder&&tracks.length>1&&!reorderDisabled);
 useEffect(()=>{
  if(!reorderDisabled&&!drag.current)setPreview(null);
 },[tracks,reorderDisabled]);
 const cancelHold=()=>{
  const pending=hold.current;
  if(pending){hold.current=null;window.clearTimeout(pending.timer);}
  return pending;
 };
 // A pending hold belongs to the tracks it started on.
 useEffect(()=>()=>{cancelHold();},[tracks,reorderable]);
 // Once a track is lifted, the finger moves the track instead of the page.
 useEffect(()=>{
  const element=list.current;
  if(!element)return;
  const keepTouchDrag=(event:TouchEvent)=>{if(drag.current?.touch&&event.cancelable)event.preventDefault();};
  element.addEventListener('touchmove',keepTouchDrag,{passive:false});
  return()=>element.removeEventListener('touchmove',keepTouchDrag);
 },[]);

 const finishPointer=(pointerId:number,drop:boolean)=>{
  const active=drag.current;
  if(active?.pointerId!==pointerId)return;
  drag.current=null;
  const {row,boxes,from,to}=active;
  if(!boxes)return;
  suppressClick.current=true;
  row.style.removeProperty('--v2-track-pointer-offset');
  if(!drop||!reorderable||active.tracks!==tracks||from===to){setPreview(null);return;}
  setPreview({tracks,boxes,from,to,settling:true});
  onReorder?.(tracks[from].id,tracks[to].id);
 };
 const lift=(pointerId:number)=>{
  const pending=hold.current;
  if(pending?.pointerId!==pointerId||!list.current)return;
  hold.current=null;
  try{pending.button.setPointerCapture(pointerId);}catch{return;}
  const boxes=measureRows(list.current);
  drag.current={pointerId,startY:pending.pageY,from:pending.from,to:pending.from,row:pending.row,tracks:pending.tracks,boxes,touch:true,moved:false};
  suppressClick.current=true;
  longPress.current=true;
  setPreview({tracks:pending.tracks,boxes,from:pending.from,to:pending.from,settling:false});
  try{navigator.vibrate?.(12);}catch{/* haptics are optional */}
 };
 const movePointer=(event:React.PointerEvent<HTMLButtonElement>)=>{
  const active=drag.current;
  if(active?.pointerId!==event.pointerId||!list.current||!reorderable||active.tracks!==tracks)return;
  const delta=event.pageY-active.startY;
  if(Math.abs(delta)>=dragThreshold)active.moved=true;
  const starting=!active.boxes;
  if(starting&&!active.moved)return;
  const boxes=active.boxes??measureRows(list.current);
  active.boxes=boxes;
  const {offset,to}=packTrackDragPositionV2(boxes,active.from,delta);
  active.row.style.setProperty('--v2-track-pointer-offset',offset+'px');
  if(starting||to!==active.to){
   active.to=to;
   setPreview({tracks,boxes,from:active.from,to,settling:false});
  }
 };

 return <ol className={'beat-track-list'+(visiblePreview?' v2-track-reordering':'')} ref={list}>{tracks.map((beat,index)=>{
  const active=current?.id===beat.id&&current?.owner_id===beat.owner_id;
  const chosen=Boolean(selected?.has('beat:'+beat.id));
  const lifted=visiblePreview?.from===index;
  const followingPointer=lifted&&!visiblePreview.settling;
  const offset=visiblePreview?packTrackRowOffsetV2(visiblePreview.boxes,visiblePreview.from,visiblePreview.to,index):0;
  const rowClass=[active?'beat-track-active':'',chosen?'v2-multi-selected':'',lifted?'v2-track-lifted':'',followingPointer?'v2-track-following-pointer':''].filter(Boolean).join(' ');
  return <li key={beat.id} className={rowClass} data-v2-home-project={onSelect?'beat:'+beat.id:undefined} data-v2-selected={chosen?'true':undefined}
   onContextMenu={event=>{
    // A long press during a touch hold opens the menu only when the finger lifts in place.
    if(hold.current||drag.current?.touch){
     event.preventDefault();
     if(hold.current)hold.current.menu=true;
     longPress.current=true;
     return;
    }
    onMenu(event,beat);
   }}
   style={visiblePreview?{'--v2-track-offset':offset+'px'} as React.CSSProperties:undefined}>
   <button type="button" className={'beat-track-play'+(reorderable?' v2-track-title-draggable':'')}
    aria-label={(active&&playing?'Pause ':'Play ')+beat.title}
    aria-keyshortcuts={reorderable?'ArrowUp ArrowDown':undefined}
    title={reorderable?'Drag to reorder or use the arrow keys':undefined}
    onClick={event=>{
     if(suppressClick.current&&event.detail>0){suppressClick.current=false;return;}
     if(!onSelect?.(event,beat))onPlay(beat);
    }}
    onKeyDown={event=>{
     if(event.key==='Escape'&&drag.current){
      const {pointerId}=drag.current;
      finishPointer(pointerId,false);
      if(event.currentTarget.hasPointerCapture(pointerId))event.currentTarget.releasePointerCapture(pointerId);
      return;
     }
     if(!reorderable||(event.key!=='ArrowUp'&&event.key!=='ArrowDown'))return;
     event.preventDefault();
     const next=tracks[index+(event.key==='ArrowUp'?-1:1)];
     if(next)onReorder?.(beat.id,next.id);
    }}
    onPointerDown={event=>{
     // A drag whose pointer ended unseen must not keep blocking the page scroll.
     if(event.isPrimary&&drag.current)finishPointer(drag.current.pointerId,false);
     cancelHold();
     suppressClick.current=false;
     longPress.current=false;
     const row=event.currentTarget.closest('li');
     if(!reorderable||event.button!==0||!event.isPrimary||!row)return;
     const {pointerId,pageY}=event;
     if(event.pointerType==='touch'||event.pointerType==='pen'){
      hold.current={pointerId,x:event.clientX,y:event.clientY,pageY,from:index,row,button:event.currentTarget,tracks,menu:false,
       timer:window.setTimeout(()=>lift(pointerId),holdMs)};
      return;
     }
     event.currentTarget.setPointerCapture(pointerId);
     drag.current={pointerId,startY:pageY,from:index,to:index,row,tracks,boxes:null,touch:false,moved:false};
    }}
    onPointerMove={event=>{
     const pending=hold.current;
     if(pending?.pointerId!==event.pointerId){movePointer(event);return;}
     // Moving before the hold completes is a scroll or a swipe, never a drag.
     if(Math.hypot(event.clientX-pending.x,event.clientY-pending.y)>holdSlop)cancelHold();
     else pending.pageY=event.pageY;
    }}
    onPointerUp={event=>{
     const pending=cancelHold();
     if(pending?.pointerId===event.pointerId){
      // Android reports the long press before the hold ends; show its menu now.
      if(pending.menu){suppressClick.current=true;onMenu(event,beat);}
      return;
     }
     const active=drag.current;
     movePointer(event);
     if(active?.pointerId===event.pointerId&&active.touch&&!active.moved){
      finishPointer(event.pointerId,false);
      onMenu(event,beat);
      return;
     }
     finishPointer(event.pointerId,true);
    }}
    onPointerCancel={event=>{cancelHold();finishPointer(event.pointerId,false);}}
    onLostPointerCapture={event=>finishPointer(event.pointerId,false)}
    onTouchEnd={event=>{
     // A long press never taps the track or the menu that opens under the finger.
     if(longPress.current&&event.cancelable)event.preventDefault();
     longPress.current=false;
    }}>
    <span className="beat-track-number">{active&&playing
     ?<span className="v2-track-mini-wave" aria-hidden="true"><span/><span/><span/><span/></span>
     :index+1}</span><span><strong>{beat.title}</strong>{beat.track_type==='song'&&<span className="v2-song-badge" title="Song with vocals"><Mic size={11} aria-hidden="true"/>Song</span>}{Number(beat.version)>1&&<span className="v2-version-badge" title={'Version '+beat.version}>v{beat.version}</span>}</span>
   </button>
   <div className="beat-track-menu">{renderAction?renderAction(beat):<button type="button" aria-label={'Open '+beat.title} onClick={()=>onOpen(beat)}>•••</button>}</div>
  </li>;
 })}</ol>;
}
