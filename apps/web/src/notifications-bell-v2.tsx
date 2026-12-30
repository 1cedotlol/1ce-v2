import React,{useEffect,useRef,useState} from 'react';
import {Bell,Play,Eye,Download,MessageCircle,UserPlus,Inbox,ShieldAlert} from 'lucide-react';
import {subscribeV2DataChanges} from './data-refresh-v2';
import {apiBase,apiFetch,apiRequest} from './api-client-v2';
import './notifications-bell-v2.css';

// The admin panel is its own site; only the owner ever gets beta-request items.
const adminUrl=(import.meta.env?.VITE_ADMIN_URL||'https://admin.1ce.lol').replace(/\/+$/,'');
export type NotificationV2={id:string;event:string;kind:'beat'|'pack'|null;projectId:string|null;projectTitle:string|null;beatTitle:string|null;seconds:number|null;listenedSeconds?:number|null;viewer:{username:string|null;name:string|null}|null;recipient?:string|null;contact?:{name:string}|null;createdAt:string};
// T225: only admins receive these, apart from `items` and `unread` (docs/admin-api.md).
type LoginAlertV2={id:string;reason:'account'|'total';moreThan:number;minutes:number;createdAt:string;unread:boolean};
export const iconFor=(event:string)=>event==='beta-request'?<UserPlus size={15}/>:event==='upload'?<Inbox size={15}/>:event.includes('download')?<Download size={15}/>:event.includes('comment')?<MessageCircle size={15}/>:event.includes('collabor')||event.includes('invite')?<UserPlus size={15}/>:event.includes('play')?<Play size={15}/>:<Eye size={15}/>;
export const verbFor=(event:string)=>event==='upload'?'submitted':event.includes('download')?'downloaded':event.includes('comment')?'commented on':event.includes('collabor')||event.includes('invite')?'was added to':event.includes('play')?'played':'opened';
export const whoFor=(item:NotificationV2)=>item.viewer?.username?'@'+item.viewer.username:item.viewer?.name||(item.recipient?'Visitor via '+item.recipient+"'s link":'Someone');
const when=(iso:string)=>{const date=new Date(iso);if(!Number.isFinite(date.getTime()))return '';const minutes=Math.max(1,Math.round((Date.now()-date.getTime())/60000));if(minutes<60)return minutes+'m';const hours=Math.round(minutes/60);if(hours<24)return hours+'h';const days=Math.round(hours/24);return days+'d';};
const timeOf=(entry:{createdAt:string})=>new Date(entry.createdAt).getTime()||0;

// Notifications surface share activity for the signed-in owner. Nothing is
// invented: the list is exactly what /api/notifications returns. T222: an item
// opens the Dashboard on that event; "View all" opens it without one.
export default function NotificationsBellV2({userId,onNavigate}:{userId?:number;onNavigate:(eventId?:string)=>void}){
 const [open,setOpen]=useState(false);
 const [items,setItems]=useState<NotificationV2[]>([]);
 const [alerts,setAlerts]=useState<LoginAlertV2[]>([]);
 const [unread,setUnread]=useState(0);
 const [status,setStatus]=useState<'idle'|'loading'|'error'>('idle');
 const [error,setError]=useState('');
 const root=useRef<HTMLDivElement|null>(null);
 const load=()=>{
  if(!apiBase||!userId)return;
  setStatus('loading');setError('');
  apiFetch('/api/notifications',{cache:'no-store',error:'Unable to load notifications'})
   .then(data=>{
    const nextAlerts:LoginAlertV2[]=Array.isArray(data.alerts)?data.alerts:[];
    setItems(Array.isArray(data.items)?data.items:[]);setAlerts(nextAlerts);
    setUnread((Number(data.unread)||0)+nextAlerts.filter(alert=>alert.unread).length);setStatus('idle');
   })
   .catch(caught=>{setError(caught instanceof Error?caught.message:'Unable to load notifications');setStatus('error');});
 };
 useEffect(()=>{if(userId)load();},[userId]);
 useEffect(()=>{if(!userId)return;return subscribeV2DataChanges(['shares','library'],()=>load(),userId)},[userId]);
 useEffect(()=>{
  if(!open)return;
  const dismiss=(event:MouseEvent)=>{if(!root.current?.contains(event.target as Node))setOpen(false)};
  document.addEventListener('mousedown',dismiss);
  return()=>document.removeEventListener('mousedown',dismiss);
 },[open]);
 const toggle=()=>{
  const next=!open;setOpen(next);
  if(next&&unread&&apiBase){
   setUnread(0);
   void apiRequest('/api/notifications/seen',{method:'POST'}).catch(()=>{});
  }
 };
 if(!userId)return null;
 const entries:Array<NotificationV2|LoginAlertV2>=alerts.length?[...alerts,...items].sort((a,b)=>timeOf(b)-timeOf(a)):items;
 return <div className="v2-notifications" ref={root}>
  <button type="button" className="library-settings v2-notifications-trigger" aria-label={unread?'Notifications, '+unread+' unread':'Notifications'} aria-expanded={open} onClick={toggle}>
   <Bell size={21}/>{unread>0&&<span className="v2-notifications-badge" aria-hidden="true">{unread>9?'9+':unread}</span>}
  </button>
  {open&&<div className="v2-notifications-panel" role="dialog" aria-label="Notifications">
   <header><h2>Notifications</h2><button type="button" aria-label="Close notifications" onClick={()=>setOpen(false)}>×</button></header>
   {status==='loading'&&!entries.length?<p className="v2-notifications-note" role="status">Loading…</p>:
    status==='error'?<div className="v2-notifications-note" role="alert">{error}<button type="button" onClick={load}>Retry</button></div>:
    entries.length?<div className="v2-notifications-list">{entries.map(item=>{
     // Which account it was is only in the audit log of the admin panel.
     if('reason' in item)return <a key={item.id} className="v2-notification" href={adminUrl+'/#audit'} target="_blank" rel="noopener noreferrer" onClick={()=>setOpen(false)}>
      <span className="v2-notification-icon"><ShieldAlert size={15}/></span>
      <span className="v2-notification-body"><b>Many failed sign-ins</b> {item.reason==='account'?'on one account':'across all accounts'}<small>More than {item.moreThan} in {item.minutes} minutes</small></span>
      <span className="v2-notification-time">{when(item.createdAt)}</span>
     </a>;
     const who=whoFor(item);
     // T133: only the admin receives these; they open the invite requests.
     if(item.event==='beta-request')return <a key={item.id} className="v2-notification" href={adminUrl+'/'} target="_blank" rel="noopener noreferrer" onClick={()=>setOpen(false)}>
      <span className="v2-notification-icon">{iconFor(item.event)}</span>
      <span className="v2-notification-body"><b>{who}</b> asked to join the beta</span>
      <span className="v2-notification-time">{when(item.createdAt)}</span>
     </a>;
     const target=item.projectTitle||item.beatTitle||'your project';
     return <button type="button" key={item.id} className="v2-notification" onClick={()=>{setOpen(false);onNavigate(item.id);}}>
      <span className="v2-notification-icon">{iconFor(item.event)}</span>
      <span className="v2-notification-body"><b>{who}</b> {verbFor(item.event)} <b>{target}</b>{item.beatTitle&&item.projectTitle?<small>{item.beatTitle}</small>:null}{item.contact?<small>Gave the name {item.contact.name}</small>:null}</span>
      <span className="v2-notification-time">{when(item.createdAt)}</span>
     </button>;
    })}</div>:<div className="v2-notifications-empty"><Bell size={24} strokeWidth={1.5}/><p>No activity yet</p><small>Plays, downloads and comments on your links show up here.</small></div>}
   <footer><button type="button" onClick={()=>{setOpen(false);onNavigate();}}>View all</button></footer>
  </div>}
 </div>;
}
