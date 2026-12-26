// T199: who listened to a shared project, for how long, and what they saved.
// Owner only; it lives in the Activity tab of the Share window.
import React,{useEffect,useState} from 'react';
import {ChevronDown,Download,Eye,Play} from 'lucide-react';
import {ApiError,apiFetch} from './api-client-v2';

type HeardTrackV2={beatId:string;title:string|null;plays:number;listenedSeconds:number;percent:number|null;repeated:boolean;downloads:number};
type VisitV2={id:string;visitor:{type:'profile';username:string|null;name:string|null}|{type:'recipient';name:string}|{type:'anonymous'};
 link:{recipient:string|null}|null;contact?:{name:string}|null;lastAt:string;tracks:HeardTrackV2[]};
type TrackTotalV2={beatId:string;title:string|null;visits:number;plays:number;listenedSeconds:number;downloads:number};
type ListensV2={retentionDays:number;truncated:boolean;tracks:TrackTotalV2[];visits:VisitV2[]};

export const timeAgo=(iso:string)=>{
 const then=new Date(iso).getTime();
 if(!Number.isFinite(then))return '';
 const minutes=Math.max(0,Math.round((Date.now()-then)/60000));
 if(minutes<1)return 'now';
 if(minutes<60)return minutes+' min ago';
 const hours=Math.round(minutes/60);
 if(hours<24)return hours+' h ago';
 const days=Math.round(hours/24);
 return days+' d ago';
};
export const clock=(seconds:number|null)=>seconds===null?'':Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0');
export const count=(value:number,word:string)=>value+' '+word+(value===1?'':'s');
export const line=(...parts:(string|false|null|undefined)[])=>parts.filter(Boolean).join(' · ');
const trackTitle=(title:string|null)=>title||'Removed track';

function HeardTrack({track}:{track:HeardTrackV2}){
 const played=track.plays>0;
 return <div className="v2-share-heard">
  <span>{trackTitle(track.title)}</span>
  <small>{line(played&&clock(track.listenedSeconds)+' listened',track.percent!==null&&track.percent+'% heard',
   track.plays>1?'played '+track.plays+' times':track.repeated&&'replayed a part')}
   {track.downloads>0&&<>{played&&' · '}<em><Download size={11} aria-hidden="true"/> Downloaded</em></>}</small>
  {played&&track.percent!==null&&<div className="v2-share-bar"><i style={{width:track.percent+'%'}}/></div>}
 </div>;
}

function Visit({visit,first}:{visit:VisitV2;first:boolean}){
 const [open,setOpen]=useState(first);
 const {visitor,link,tracks}=visit;
 const named=visitor.type==='profile'?visitor.username||visitor.name||'1CE user':visitor.type==='recipient'?visitor.name:'';
 const who=visitor.type==='profile'?(visitor.username?'@':'')+named:visitor.type==='recipient'?'Via '+named+"'s link":'Visitor without account';
 const downloads=tracks.reduce((sum,track)=>sum+track.downloads,0),listened=tracks.reduce((sum,track)=>sum+track.listenedSeconds,0);
 // One track needs no summary: its own line already says everything.
 const many=tracks.length>1;
 const text=<>
  {named?<span className="v2-share-avatar" aria-hidden="true">{named.charAt(0).toUpperCase()}</span>
   :<span className="v2-share-event-icon">{listened?<Play size={14}/>:downloads?<Download size={14}/>:<Eye size={14}/>}</span>}
  <span className="v2-share-event-text"><span><b>{who}</b></span><small>{line(
   visit.contact&&'gave the name '+visit.contact.name,
   visitor.type==='profile'&&(link?link.recipient&&'via '+link.recipient+"'s link":'invited'),
   tracks.length?many&&count(tracks.length,'track'):'opened, did not play',many&&listened>0&&clock(listened)+' listened',
   many&&downloads>0&&count(downloads,'download'),timeAgo(visit.lastAt))}</small></span>
 </>;
 return <div className="v2-share-visit">
  {many?<button type="button" className="v2-share-visit-head" aria-expanded={open} onClick={()=>setOpen(!open)}>{text}<ChevronDown size={15} aria-hidden="true"/></button>
   :<div className="v2-share-visit-head">{text}</div>}
  {(open||!many)&&tracks.map(track=><HeardTrack key={track.beatId} track={track}/>)}
 </div>;
}

/** `children` is the full event history; servers without the listens route show only that.
 *  `contacts` is the list of names, when there is one. A new `revision` loads the visits again. */
export default function ShareListensV2({root,kind,contacts,revision=0,children}:{root:string;kind:'beat'|'pack';contacts?:React.ReactNode;revision?:number;children:React.ReactNode}){
 const [data,setData]=useState<ListensV2|null>(null);
 const [state,setState]=useState<'loading'|'ready'|'failed'|'missing'>('loading');
 const [chosen,setView]=useState<'listeners'|'tracks'|'history'|'contacts'>('listeners');
 const view=chosen==='contacts'&&!contacts?'listeners':chosen;
 const [attempt,setAttempt]=useState(0);
 useEffect(()=>{
  let live=true;
  setState('loading');
  apiFetch<ListensV2>(root+'/listens',{cache:'no-store'}).then(value=>{
   if(!live)return;
   if(!Array.isArray(value.visits)||!Array.isArray(value.tracks))throw Error('Invalid listens');
   setData(value);setState('ready');
  }).catch(error=>{if(live)setState(error instanceof ApiError&&error.status===404?'missing':'failed')});
  return()=>{live=false};
 },[root,attempt,revision]);
 if(state==='missing')return <>{children}</>;
 const views=(['listeners','tracks','history','contacts'] as const).filter(value=>value==='tracks'?kind==='pack':value!=='contacts'||contacts);
 return <>
  <div className="v2-share-seg v2-share-views" role="group" aria-label="Activity view">{views.map(value=>
   <button type="button" key={value} aria-pressed={view===value} className={view===value?'is-on':''} onClick={()=>setView(value)}>{value==='listeners'?'Listeners':value==='tracks'?'Tracks':value==='history'?'History':'Contacts'}</button>)}</div>
  {view==='history'?children:view==='contacts'?contacts
   :state==='loading'?<p className="v2-share-help" role="status">Loading…</p>
   :state==='failed'||!data?<p className="v2-share-help" role="alert">Unable to load who listened. <button type="button" className="v2-share-dl" onClick={()=>setAttempt(attempt+1)}>Try again</button></p>
   :view==='listeners'?<>
    <div className="v2-share-events">{data.visits.map((visit,index)=><Visit key={visit.id} visit={visit} first={index===0}/>)}
     {!data.visits.length&&<p className="v2-share-help">No one yet. New visits appear here with the time really listened. Earlier activity is in History.</p>}</div>
    {data.visits.length>0&&<p className="v2-share-help">{data.truncated&&'Showing the latest '+data.visits.length+' visits. '}Who listened stays here for {data.retentionDays} days. After that, only the totals remain.</p>}
   </>
   :<div className="v2-share-events">{data.tracks.map(track=><div className="v2-share-visit" key={track.beatId}><div className="v2-share-heard is-total">
     <span>{trackTitle(track.title)}</span>
     <small>{line(count(track.visits,'visit'),count(track.plays,'play'),clock(track.listenedSeconds)+' listened',track.downloads>0&&count(track.downloads,'download'))}</small>
    </div></div>)}
    {!data.tracks.length&&<p className="v2-share-help">No plays yet. Each track shows its total listening time here.</p>}</div>}
 </>;
}
