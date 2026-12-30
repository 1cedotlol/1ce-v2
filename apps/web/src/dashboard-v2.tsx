// T222: the owner's dashboard at /app/dashboard. Everything here comes from
// /api/dashboard (contract T221): actions on share links, invites and upload
// links. Nothing is estimated; a value that was not measured shows as a dash.
import React,{useEffect,useRef,useState} from 'react';
import {ArrowLeft} from 'lucide-react';
import {ApiError,apiFetch} from './api-client-v2';
import {notifyV2DataChanged} from './data-refresh-v2';
import {iconFor,verbFor,whoFor,type NotificationV2} from './notifications-bell-v2';
import {clock,count,line,timeAgo} from './share-listens-v2';
import './dashboard-v2.css';

type KindV2='beat'|'pack';
type TotalsV2={opens:number;plays:number;listenedSeconds:number|null;downloads:number;comments:number;uploads:number;contacts:number};
type DayV2={date:string;opens:number;plays:number;downloads:number};
type ActiveProjectV2={kind:KindV2;id:string;title:string;active:boolean;notify:boolean;opens:number;plays:number;downloads:number;comments:number;uploads:number;lastAt:string};
export type DashboardSummaryV2={days:number;timeZone:string;totals:TotalsV2;previous:TotalsV2;daily:DayV2[];projects:ActiveProjectV2[]};
type ActivityPageV2={items:NotificationV2[];nextCursor:string|null};
type OpenProjectV2=(kind:KindV2,id:string)=>void;

const PERIODS=[7,30,90] as const;
const METRICS=['opens','plays','downloads'] as const;
const METRIC_LABEL={opens:'Opens',plays:'Plays',downloads:'Downloads'} as const;
const TYPES=[['','All'],['open','Opens'],['play','Plays'],['download','Downloads'],['comment','Comments'],['upload','Uploads']] as const;
const EMPTY_FOR={'':'No activity yet. Opens, plays, downloads, comments and uploads on your links show up here.',open:'No opens yet.',play:'No plays yet.',download:'No downloads yet.',comment:'No comments yet.',upload:'No uploads yet.'} as const;
/** The first day with a real listening time; earlier plays have none. */
const LISTENED_SINCE='2026-12-26';

const number=(value:number)=>value.toLocaleString('en-US');
// The API sends calendar days, so they are shown as they are, in any time zone.
const dayLabel=(date:string)=>new Date(date+'T00:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
const duration=(seconds:number)=>{
 if(seconds<60)return Math.round(seconds)+' s';
 const minutes=Math.round(seconds/60);
 return minutes<60?minutes+' min':Math.floor(minutes/60)+' h '+minutes%60+' min';
};
const compare=(now:number,before:number)=>{
 if(!before)return '0 before';
 const change=Math.round((now-before)/before*100);
 return (change>0?'+':'')+change+'% · '+number(before)+' before';
};
const messageOf=(error:unknown,fallback:string)=>error instanceof Error&&error.message?error.message:fallback;

function Failure({text,onRetry}:{text:string;onRetry:()=>void}){
 return <div className="onece-dash-note" role="alert"><span>{text}</span><button type="button" className="onece-dash-button" onClick={onRetry}>Try again</button></div>;
}

function Totals({data}:{data:DashboardSummaryV2}){
 const {totals,previous}=data;
 const listened=totals.listenedSeconds;
 const partial=Boolean(data.daily[0]&&data.daily[0].date<LISTENED_SINCE);
 const cards:[string,string,string][]=[
  ['Opens',number(totals.opens),compare(totals.opens,previous.opens)],
  ['Plays',number(totals.plays),compare(totals.plays,previous.plays)],
  ['Time listened',listened===null?'—':duration(listened),partial?'Measured since '+dayLabel(LISTENED_SINCE):listened===null?'Not measured':''],
  ['Downloads',number(totals.downloads),compare(totals.downloads,previous.downloads)],
  ['Comments',number(totals.comments),compare(totals.comments,previous.comments)],
  ['Contacts',number(totals.contacts),compare(totals.contacts,previous.contacts)]
 ];
 return <>
  <dl className="onece-dash-totals">{cards.map(([label,value,note])=><div key={label}><dt>{label}</dt><dd><b>{value}</b>{note&&<small>{note}</small>}</dd></div>)}</dl>
  <p className="onece-dash-hint">Compared with the {data.days} days before. Today is still counting. A pack downloaded as a ZIP counts once per track.</p>
 </>;
}

/** One bar per day. It is a slider, so arrow keys and touch read each day too. */
function DailyChart({daily}:{daily:DayV2[]}){
 const [metric,setMetric]=useState<(typeof METRICS)[number]>('plays');
 const [picked,setPicked]=useState<number|null>(null);
 const plot=useRef<HTMLDivElement|null>(null);
 useEffect(()=>setPicked(null),[daily]);
 const last=daily.length-1;
 const peak=daily.reduce((best,day,index)=>day[metric]>daily[best][metric]?index:best,0);
 const max=daily[peak]?.[metric]||0;
 const read=(index:number)=>dayLabel(daily[index].date)+' · '+count(daily[index][metric],metric.slice(0,-1));
 const pick=(event:React.PointerEvent)=>{
  const box=plot.current?.getBoundingClientRect();
  if(box?.width)setPicked(Math.max(0,Math.min(last,Math.floor((event.clientX-box.left)/box.width*daily.length))));
 };
 const keys=(event:React.KeyboardEvent)=>{
  const at=picked??last;
  const next=event.key==='ArrowLeft'||event.key==='ArrowDown'?at-1:event.key==='ArrowRight'||event.key==='ArrowUp'?at+1:event.key==='Home'?0:event.key==='End'?last:null;
  if(next===null)return;
  event.preventDefault();setPicked(Math.max(0,Math.min(last,next)));
 };
 const shown=picked!==null&&picked<=last?picked:null;
 return <section className="onece-dash-card" aria-label="Activity per day">
  <header className="onece-dash-card-head"><h3>Per day</h3>
   <div className="onece-theme-mode" role="group" aria-label="Chart data">{METRICS.map(value=><button type="button" key={value} aria-pressed={metric===value} onClick={()=>setMetric(value)}>{METRIC_LABEL[value]}</button>)}</div>
  </header>
  {!max?<p className="onece-dash-note">No {metric} in this period.</p>:<>
   <p className="onece-dash-readout">{shown===null?'Busiest day: '+read(peak):read(shown)}</p>
   <div ref={plot} className="onece-dash-plot" role="slider" tabIndex={0} aria-label={METRIC_LABEL[metric]+' per day'} aria-valuemin={1} aria-valuemax={daily.length} aria-valuenow={(shown??last)+1} aria-valuetext={read(shown??last)}
    onPointerDown={pick} onPointerMove={pick} onPointerLeave={()=>setPicked(null)} onKeyDown={keys} onFocus={()=>setPicked(value=>value??last)} onBlur={()=>setPicked(null)}>
    {daily.map((day,index)=><span key={day.date} className={index===shown?'is-on':''}><i style={{height:day[metric]/max*100+'%'}}/></span>)}
   </div>
   <div className="onece-dash-axis" aria-hidden="true"><span>{dayLabel(daily[0].date)}</span><span>{dayLabel(daily[Math.floor(last/2)].date)}</span><span>Today</span></div>
  </>}
 </section>;
}

function ProjectRow({project,onOpen,onSaved}:{project:ActiveProjectV2;onOpen:OpenProjectV2;onSaved:(settings:{active:boolean;notify:boolean})=>void}){
 const [busy,setBusy]=useState(false);
 const [asking,setAsking]=useState(false);
 const [error,setError]=useState('');
 const cancel=useRef<HTMLButtonElement|null>(null);
 useEffect(()=>{if(asking)cancel.current?.focus()},[asking]);
 const save=async(body:{active:boolean}|{notify:boolean})=>{
  if(busy)return;
  setBusy(true);setError('');setAsking(false);
  try{
   const {settings}=await apiFetch('/api/sharing/'+project.kind+'/'+project.id,{method:'PATCH',json:body,cache:'no-store',error:'Unable to save this change.'});
   if(typeof settings?.active!=='boolean'||typeof settings?.notify!=='boolean')throw Error('Unable to confirm this change. Reload the page.');
   onSaved({active:settings.active,notify:settings.notify});
  }catch(caught){setError(messageOf(caught,'Unable to save this change.'));}
  finally{setBusy(false);}
 };
 const toggle=(label:string,on:boolean,click:()=>void)=><span className="onece-dash-toggle"><span aria-hidden="true">{label}</span>
  <button type="button" role="switch" aria-checked={on} aria-label={label+' for '+project.title} className={'v2-share-switch'+(on?' is-on':'')} disabled={busy} onClick={click}><span/></button></span>;
 return <li className="onece-dash-project">
  <div className="onece-dash-project-text">
   <button type="button" className="onece-dash-link" onClick={()=>onOpen(project.kind,project.id)}>{project.title}</button>
   <small>{line(project.kind==='pack'?'Pack':'Beat',project.opens>0&&count(project.opens,'open'),project.plays>0&&count(project.plays,'play'),project.downloads>0&&count(project.downloads,'download'),
    project.comments>0&&count(project.comments,'comment'),project.uploads>0&&count(project.uploads,'upload'),timeAgo(project.lastAt))}</small>
  </div>
  <div className="onece-dash-toggles">
   {toggle('Link',project.active,()=>project.active?setAsking(true):void save({active:true}))}
   {toggle('Notifications',project.notify,()=>void save({notify:!project.notify}))}
  </div>
  {asking&&<div className="onece-dash-confirm" role="group" aria-label={'Turn off the link of '+project.title} onKeyDown={event=>{if(event.key==='Escape')setAsking(false)}}>
   <p><b>Turn off this link?</b> Everyone who came in through it loses access now. Turning it on again does not give access back: they need to open the link again.</p>
   <div><button type="button" className="onece-dash-button is-danger" onClick={()=>void save({active:false})}>Turn off</button><button type="button" ref={cancel} className="onece-dash-button" onClick={()=>setAsking(false)}>Cancel</button></div>
  </div>}
  {error&&<p className="onece-dash-error" role="alert">{error}</p>}
 </li>;
}

function ActivityRow({item,current,onOpen}:{item:NotificationV2;current:boolean;onOpen:OpenProjectV2}){
 const {kind,projectId}=item;
 const title=item.projectTitle||item.beatTitle||'your project';
 const date=new Date(item.createdAt);
 return <li id={current?'dashboard-event':undefined} tabIndex={current?-1:undefined} aria-current={current||undefined} className={'onece-dash-event'+(current?' is-current':'')}>
  <span className="v2-notification-icon" aria-hidden="true">{iconFor(item.event)}</span>
  <div><p><b>{whoFor(item)}</b> {verbFor(item.event)} {kind&&projectId?<button type="button" className="onece-dash-link" onClick={()=>onOpen(kind,projectId)}>{title}</button>:<b>{title}</b>}</p>
   <small>{line(item.projectTitle&&item.beatTitle!==item.projectTitle&&item.beatTitle,item.event==='play'&&item.listenedSeconds!=null&&clock(item.listenedSeconds)+' listened',item.contact&&'gave the name '+item.contact.name)}</small></div>
  <time dateTime={item.createdAt} title={Number.isFinite(date.getTime())?date.toLocaleString('en-US'):undefined}>{timeAgo(item.createdAt)}</time>
 </li>;
}

const isPage=(value:any):value is ActivityPageV2=>Array.isArray(value?.items)&&(value.nextCursor===null||typeof value.nextCursor==='string');

/** `eventKey` changes on each notification click, also for the same event. */
function Activity({eventId,eventKey,settled,onOpen}:{eventId:string|null;eventKey:string;settled:boolean;onOpen:OpenProjectV2}){
 const [type,setType]=useState<(typeof TYPES)[number][0]>('');
 const [attempt,setAttempt]=useState(0);
 const [status,setStatus]=useState<'loading'|'ready'|'error'>('loading');
 const [error,setError]=useState('');
 const [items,setItems]=useState<NotificationV2[]>([]);
 const [cursor,setCursor]=useState<string|null>(null);
 const [more,setMore]=useState<'idle'|'loading'|'error'>('idle');
 // The clicked event when it is older than the first page, or why it is not here.
 const [pinned,setPinned]=useState<NotificationV2|null>(null);
 const [lost,setLost]=useState<''|'gone'|'failed'>('');
 const generation=useRef(0);
 const eventSeen=useRef(eventKey);
 const load=(from:string|null,kind:string)=>apiFetch<ActivityPageV2>('/api/dashboard/activity?'+new URLSearchParams({...(kind&&{type:kind}),...(from&&{cursor:from}),limit:'20'}),{cache:'no-store',error:'Unable to load your activity.'})
  .then(page=>{if(!isPage(page))throw Error('Unable to load your activity.');return page;});
 useEffect(()=>{
  // A new notification is shown among all events, whatever filter was on.
  if(eventSeen.current!==eventKey){eventSeen.current=eventKey;if(eventId&&type){setType('');return;}}
  const run=++generation.current;
  setStatus('loading');setError('');setMore('idle');setPinned(null);setLost('');
  void (async()=>{
   try{
    const page=await load(null,type);
    let found:NotificationV2|null=null,problem:''|'gone'|'failed'='';
    if(eventId&&!type&&!page.items.some(item=>item.id===eventId)){
     try{found=(await apiFetch<{item:NotificationV2}>('/api/dashboard/activity/'+encodeURIComponent(eventId),{cache:'no-store'})).item??null;if(!found)problem='failed';}
     catch(caught){problem=caught instanceof ApiError&&(caught.status===404||caught.status===400)?'gone':'failed';}
    }
    if(run!==generation.current)return;
    setItems(page.items);setCursor(page.nextCursor);setPinned(found);setLost(problem);setStatus('ready');
   }catch(caught){if(run===generation.current){setError(messageOf(caught,'Unable to load your activity.'));setStatus('error');}}
  })();
  return()=>{generation.current++};
 },[type,attempt,eventId,eventKey]);
 // Wait for the summary above, or it would push the event out of view.
 useEffect(()=>{
  if(!eventId||status!=='ready'||!settled)return;
  const row=document.getElementById('dashboard-event');
  row?.focus({preventScroll:true});row?.scrollIntoView({block:'center'});
 },[eventId,eventKey,status,settled]);
 const loadMore=async()=>{
  if(!cursor||more==='loading')return;
  const run=generation.current;
  setMore('loading');
  try{
   const page=await load(cursor,type);
   if(run!==generation.current)return;
   setItems(previous=>{const known=new Set(previous.map(item=>item.id));return [...previous,...page.items.filter(item=>!known.has(item.id))];});
   setCursor(page.nextCursor);setMore('idle');
  }catch{if(run===generation.current)setMore('error');}
 };
 const row=(item:NotificationV2)=><ActivityRow key={item.id} item={item} current={item.id===eventId} onOpen={onOpen}/>;
 const list=pinned?items.filter(item=>item.id!==pinned.id):items;
 return <section className="onece-dash-card" aria-label="Activity">
  <header className="onece-dash-card-head"><h3>Activity</h3>
   <div className="onece-theme-mode" role="group" aria-label="Activity type">{TYPES.map(([value,label])=><button type="button" key={value||'all'} aria-pressed={type===value} onClick={()=>setType(value)}>{label}</button>)}</div>
  </header>
  {status==='error'?<Failure text={error} onRetry={()=>setAttempt(attempt+1)}/>:
   status==='loading'?<p className="onece-dash-note" role="status">Loading…</p>:<>
   {lost==='gone'&&<p id="dashboard-event" tabIndex={-1} className="onece-dash-missing" role="status">This activity no longer exists. The project may have been deleted.</p>}
   {lost==='failed'&&<div id="dashboard-event" tabIndex={-1} className="onece-dash-missing"><Failure text="Unable to load the activity you opened." onRetry={()=>setAttempt(attempt+1)}/></div>}
   {pinned&&<ul className="onece-dash-list is-pinned" aria-label="From your notification">{row(pinned)}</ul>}
   {list.length?<ul className="onece-dash-list">{list.map(row)}</ul>:!pinned&&<p className="onece-dash-note">{EMPTY_FOR[type]}</p>}
   {more==='error'&&<p className="onece-dash-error" role="alert">Unable to load more. Try again.</p>}
   {cursor&&<button type="button" className="onece-dash-button onece-dash-more" disabled={more==='loading'} onClick={()=>void loadMore()}>{more==='loading'?'Loading…':'Load more'}</button>}
  </>}
 </section>;
}

export default function DashboardV2({userId,eventId,eventKey,onBack,onOpenProject}:{userId:number;eventId:string|null;eventKey:string;onBack:()=>void;onOpenProject:OpenProjectV2}){
 const [days,setDays]=useState<(typeof PERIODS)[number]>(30);
 const [attempt,setAttempt]=useState(0);
 const [data,setData]=useState<DashboardSummaryV2|null>(null);
 const [status,setStatus]=useState<'loading'|'ready'|'error'>('loading');
 const [error,setError]=useState('');
 useEffect(()=>{
  let live=true;
  setStatus('loading');setError('');
  apiFetch<DashboardSummaryV2>('/api/dashboard?days='+days,{cache:'no-store',error:'Unable to load your dashboard.'}).then(value=>{
   if(!live)return;
   if(!value?.totals||!value.previous||!Array.isArray(value.daily)||!Array.isArray(value.projects))throw Error('Unable to load your dashboard.');
   setData(value);setStatus('ready');
  }).catch(caught=>{if(live){setError(messageOf(caught,'Unable to load your dashboard.'));setStatus('error');}});
  return()=>{live=false};
 },[days,attempt,userId]);
 const saved=(project:ActiveProjectV2,settings:{active:boolean;notify:boolean})=>{
  setData(current=>current&&{...current,projects:current.projects.map(item=>item.kind===project.kind&&item.id===project.id?{...item,...settings}:item)});
  notifyV2DataChanged(['shares'],userId);
 };
 return <section className="onece-account-settings" aria-label="Dashboard"><div className="onece-dash">
  <header className="onece-customize-head onece-dash-head">
   <button type="button" onClick={onBack} className="onece-trash-back" aria-label="Go back"><ArrowLeft size={17}/></button>
   <div><h2>Dashboard</h2><p>Activity on your share links, invites and upload links. Plays and downloads from your public profile are not counted here.</p></div>
   <div className="onece-theme-mode" role="group" aria-label="Period">{PERIODS.map(value=><button type="button" key={value} aria-pressed={days===value} onClick={()=>setDays(value)}>{value} days</button>)}</div>
  </header>
  {status==='error'?<section className="onece-dash-card" aria-label="Summary"><Failure text={error} onRetry={()=>setAttempt(attempt+1)}/></section>:
   !data?<section className="onece-dash-card" aria-label="Summary"><p className="onece-dash-note" role="status">Loading…</p></section>:
   <div className="onece-dash-summary" aria-busy={status==='loading'}>
    <Totals data={data}/>
    <DailyChart daily={data.daily}/>
    <section className="onece-dash-card" aria-label="Most active projects">
     <header className="onece-dash-card-head"><h3>Most active projects</h3></header>
     {data.projects.length?<ul className="onece-dash-list">{data.projects.map(project=><ProjectRow key={project.kind+project.id} project={project} onOpen={onOpenProject} onSaved={settings=>saved(project,settings)}/>)}</ul>
      :<p className="onece-dash-note">No project had activity in this period.</p>}
    </section>
   </div>}
  <Activity eventId={eventId} eventKey={eventKey} settled={status!=='loading'} onOpen={onOpenProject}/>
 </div></section>;
}
