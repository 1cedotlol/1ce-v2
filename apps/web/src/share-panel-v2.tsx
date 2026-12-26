import React,{useEffect,useState} from 'react';
import {Link2,Users,Activity,Download,Play,Eye,EyeOff,Copy,Check,Trash2,ChevronDown,LoaderCircle,Inbox} from 'lucide-react';
import {GlassDialogOverlayV2,GlassDialogSurfaceV2} from './glass-dialog-v2';
import {createProjectShareLinkV2} from './project-requests-v2';
import {apiBase,apiFetch} from './api-client-v2';
import ShareListensV2,{clock,line,timeAgo} from './share-listens-v2';
import ShareContactsV2 from './share-contacts-v2';
import type {DownloadAccessV2} from './share-contact-v2';
import './share-panel-v2.css';

type TabV2='link'|'people'|'activity';
type PermissionV2='listen'|'download'|'edit';
type TrackV2={id:string;title:string;download:boolean};
type PersonV2={userId:number;permission:PermissionV2;username:string|null;name:string|null;hasAvatar:boolean};
type StatsV2={plays:number;listeners:number;downloads:number;opens:number};
type SettingsV2={active:boolean;hasPassword:boolean;downloads:'all'|'none'|'custom';downloadAccess?:DownloadAccessV2;comments:boolean;notify:boolean};
type ViewV2={settings:SettingsV2;tracks:TrackV2[];people:PersonV2[];stats:StatsV2;
 /** T200: the modes this server offers, whether the project is also on the profile, and how many people left a name. */
 downloadAccessOptions?:DownloadAccessV2[];published?:boolean;contacts?:number};
type EventV2={id:string;event:string;beatTitle:string|null;viewer:{username:string|null;name:string|null}|null;recipient?:string|null;contact?:{name:string}|null;seconds:number|null;listenedSeconds?:number|null;duration:number|null;createdAt:string};
export type ShareProjectV2={kind:'beat'|'pack';id:string;title:string};

async function request(path:string,method='GET',body?:unknown){
 if(!apiBase)throw Error('API is not configured');
 return apiFetch(path,{method,cache:'no-store',json:body,error:'Unable to update sharing'});
}
const permissionLabel=(value:PermissionV2)=>value==='edit'?'Can edit':value==='download'?'Can download':'Can listen';
const accessLabel={free:'Everyone',contact:'Name and e-mail',account:'1CE account'} as const;
const accessHelp={
 free:'Anyone with the link can download.',
 contact:'People type a name and an e-mail before the first download. You see them in Activity. 1CE does not check them.',
 account:'People sign in to 1CE to download. 1CE is invite-only for now, so people without an invite cannot download.'
} as const;
const personName=(person:PersonV2)=>person.username?'@'+person.username:person.name||'1CE user';

// Owner-only Share window: control the revocable link, invite people by
// @username and review what the link produced. Sale stays hidden until a
// payment provider exists.
export default function SharePanelV2({project,onClose,onChanged}:{project:ShareProjectV2;onClose:()=>void;onChanged:()=>void}){
 const [tab,setTab]=useState<TabV2>('link');
 const [view,setView]=useState<ViewV2|null>(null);
 const [events,setEvents]=useState<EventV2[]>([]);
 const [revision,setRevision]=useState(0);
 const [link,setLink]=useState('');
 const [linkBusy,setLinkBusy]=useState(false);
 const [copied,setCopied]=useState(false);
 const [passwordOpen,setPasswordOpen]=useState(false);
 const [password,setPassword]=useState('');
 const [showPassword,setShowPassword]=useState(false);
 const [invite,setInvite]=useState('');
 const [invitePermission,setInvitePermission]=useState<PermissionV2>('listen');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const root='/api/sharing/'+project.kind+'/'+project.id;
 useEffect(()=>{
  let live=true;
  request(root).then(data=>{if(live)setView(data as ViewV2)}).catch(caught=>{if(live)setError(caught instanceof Error?caught.message:'Unable to load sharing')});
  return()=>{live=false};
 },[root]);
 // Entering Activity reads the totals again: they change while the window is open.
 // Only the counts are replaced, so a setting saved at the same time is kept.
 useEffect(()=>{
  if(tab!=='activity')return;
  let live=true;
  request(root).then((data:ViewV2)=>{if(live&&data.stats)setView(current=>current&&{...current,stats:data.stats,contacts:data.contacts})}).catch(()=>{});
  request(root+'/activity').then(data=>{if(live)setEvents(Array.isArray(data.items)?data.items:[])}).catch(()=>{});
  return()=>{live=false};
 },[tab,root,revision]);
 const patch=async(body:Record<string,unknown>)=>{
  if(busy)return;
  setBusy(true);setError('');
  try{
   const data=await request(root,'PATCH',body);
   setView(data as ViewV2);
   setPassword('');
   onChanged();
  }catch(caught){setError(caught instanceof Error?caught.message:'Unable to update sharing');}
  finally{setBusy(false);}
 };
 /** The link of this window, created on first use; empty when it could not be created. */
 const ensureLink=async()=>{
  if(link||linkBusy)return link;
  setLinkBusy(true);setError('');
  try{const created=await createProjectShareLinkV2(project.kind,project.id);setLink(created);return created;}
  catch(caught){setError(caught instanceof Error?caught.message:'Unable to create link');return '';}
  finally{setLinkBusy(false);}
 };
 const copy=async()=>{
  const value=await ensureLink();
  if(!value)return;
  try{await navigator.clipboard.writeText(value);setCopied(true);window.setTimeout(()=>setCopied(false),1600);}
  catch{setError('Copy the link manually');}
 };
 const toggleActive=async()=>{
  if(!view)return;
  if(!view.settings.active)await ensureLink();
  await patch({active:!view.settings.active});
 };
 const invitePerson=async(event:React.FormEvent)=>{
  event.preventDefault();
  const username=invite.trim().replace(/^@/,'');
  if(!username||busy)return;
  setBusy(true);setError('');
  try{
   const data=await request(root+'/people','POST',{username,permission:invitePermission});
   setView(data as ViewV2);setInvite('');onChanged();
  }catch(caught){setError(caught instanceof Error?caught.message:'Unable to invite person');}
  finally{setBusy(false);}
 };
 const changePerson=async(person:PersonV2,permission:PermissionV2)=>{
  if(busy)return;
  setBusy(true);setError('');
  try{setView(await request(root+'/people/'+person.userId,'PATCH',{permission}) as ViewV2);onChanged();}
  catch(caught){setError(caught instanceof Error?caught.message:'Unable to update person');}
  finally{setBusy(false);}
 };
 const removePerson=async(person:PersonV2)=>{
  if(busy)return;
  setBusy(true);setError('');
  try{setView(await request(root+'/people/'+person.userId,'DELETE') as ViewV2);onChanged();}
  catch(caught){setError(caught instanceof Error?caught.message:'Unable to remove person');}
  finally{setBusy(false);}
 };
 const setTrackDownload=(track:TrackV2,allowed:boolean)=>{
  const trackDownloads=Object.fromEntries((view?.tracks??[]).map(item=>[item.id,item.id===track.id?allowed:item.download]));
  void patch({downloads:'custom',trackDownloads});
 };
 const switchButton=(on:boolean,click:()=>void,label:string)=><button type="button" role="switch" aria-checked={on} aria-label={label} className={'v2-share-switch'+(on?' is-on':'')} disabled={busy} onClick={click}><span/></button>;
 if(!view)return <GlassDialogOverlayV2 className="v2-share-overlay" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget)onClose()}}>
  <GlassDialogSurfaceV2 className="v2-share-dialog" role="dialog" aria-modal="true" aria-label="Share">
   <header className="v2-share-header"><div><h2>Share</h2><p>{project.title} · {project.kind}</p></div><button type="button" aria-label="Close" onClick={onClose}>×</button></header>
   {error?<p role="alert" className="v2-share-error">{error}</p>:<p role="status" className="v2-share-help"><LoaderCircle size={15} className="v2-share-spin"/> Loading link settings…</p>}
  </GlassDialogSurfaceV2>
 </GlassDialogOverlayV2>;
 const access=view.settings.downloadAccess??'free',accessOptions=view.downloadAccessOptions??[];
 return <GlassDialogOverlayV2 className="v2-share-overlay" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget&&!busy)onClose()}}>
  <GlassDialogSurfaceV2 className="v2-share-dialog" role="dialog" aria-modal="true" aria-label="Share" busy={busy} onDismiss={onClose}>
   <header className="v2-share-header"><div><h2>Share</h2><p>{project.title} · {project.kind}</p></div><button type="button" aria-label="Close" disabled={busy} onClick={onClose}>×</button></header>
   <div className="v2-share-tabs" role="tablist" aria-label="Sharing sections">
    <button type="button" role="tab" aria-selected={tab==='link'} className={tab==='link'?'is-on':''} onClick={()=>setTab('link')}><Link2 size={15}/>Link</button>
    <button type="button" role="tab" aria-selected={tab==='people'} className={tab==='people'?'is-on':''} onClick={()=>setTab('people')}><Users size={15}/>People</button>
    <button type="button" role="tab" aria-selected={tab==='activity'} className={tab==='activity'?'is-on':''} onClick={()=>setTab('activity')}><Activity size={15}/>Activity</button>
   </div>
   {tab==='link'&&<div className="v2-share-body">
    <div className="v2-share-linkrow">
     <span className="v2-share-link">{link||(view.settings.active?'Create the link to copy it':'Link is off')}</span>
     <button type="button" className="v2-share-btn is-primary" disabled={linkBusy} onClick={()=>void copy()}>{copied?<Check size={15}/>:<Copy size={15}/>}{copied?'Copied':'Copy'}</button>
    </div>
    <div className="v2-share-opt"><div><b>Link active</b><small>Turn off to stop this link from opening for everyone.</small></div>{switchButton(view.settings.active,()=>void toggleActive(),'Link active')}</div>
    <div className="v2-share-opt"><div><b>Password</b><small>Only people with the password can open it.</small></div>{switchButton(view.settings.hasPassword,()=>setPasswordOpen(value=>!value),'Password')}</div>
    {passwordOpen&&<form className="v2-share-password" onSubmit={event=>{event.preventDefault();void patch({password:password||null});setPasswordOpen(false)}}>
     <div className="v2-share-linkrow"><input aria-label="Link password" type={showPassword?'text':'password'} minLength={4} maxLength={128} value={password} placeholder={view.settings.hasPassword?'New password (blank removes)':'Password (4+ characters)'} onChange={event=>setPassword(event.target.value)}/>
      <button type="button" className="v2-share-btn" onClick={()=>setShowPassword(value=>!value)}>{showPassword?<EyeOff size={15}/>:<Eye size={15}/>}</button>
      <button type="submit" className="v2-share-btn is-primary" disabled={busy||(password.length>0&&password.length<4)}>Save</button></div>
    </form>}
    <div className="v2-share-opt"><div><b>Comments</b><small>Let listeners leave notes at a point in the track.</small></div>{switchButton(view.settings.comments,()=>void patch({comments:!view.settings.comments}),'Comments')}</div>
    <div className="v2-share-opt is-column"><div><b>Downloads</b><small>For the whole {project.kind}, or choose track by track.</small></div>
     <div className="v2-share-seg" role="group" aria-label="Downloads">{(['all','custom','none'] as const).map(value=><button type="button" key={value} className={view.settings.downloads===value?'is-on':''} disabled={busy||(value==='custom'&&project.kind!=='pack')} onClick={()=>void patch({downloads:value})}>{value==='all'?'All':value==='custom'?'Custom':'None'}</button>)}</div>
    </div>
    {project.kind==='pack'&&view.settings.downloads==='custom'&&<div className="v2-share-tracks">{view.tracks.map(track=><div className="v2-share-track" key={track.id}>
     <span>{track.title}</span>
     <button type="button" className={'v2-share-dl'+(track.download?'':' is-off')} disabled={busy} onClick={()=>setTrackDownload(track,!track.download)}>{track.download?<Download size={14}/>:<Play size={14}/>}{track.download?'Download':'Listen only'}</button>
    </div>)}</div>}
    {accessOptions.length>1&&view.settings.downloads!=='none'&&<div className="v2-share-opt is-column"><div><b>Who can download</b><small>Listening stays free in every option.</small></div>
     <div className="v2-share-seg" role="group" aria-label="Who can download">{accessOptions.map(value=><button type="button" key={value} aria-pressed={access===value} className={access===value?'is-on':''} disabled={busy} onClick={()=>{if(access!==value)void patch({downloadAccess:value})}}>{accessLabel[value]}</button>)}</div>
     <small>{accessHelp[access]}{view.published&&access!=='free'&&' This '+project.kind+' is also on your profile, where anyone can still download it.'}</small>
    </div>}
   </div>}
   {tab==='people'&&<div className="v2-share-body">
    <form className="v2-share-linkrow" onSubmit={event=>void invitePerson(event)}>
     <input aria-label="Add by username" value={invite} placeholder="Add by @username" onChange={event=>setInvite(event.target.value)}/>
     <select aria-label="Permission" value={invitePermission} onChange={event=>setInvitePermission(event.target.value as PermissionV2)}>
      <option value="listen">Can listen</option><option value="download">Can download</option><option value="edit">Can edit</option>
     </select>
     <button type="submit" className="v2-share-btn is-primary" disabled={busy||!invite.trim().replace(/^@/,'')}>Invite</button>
    </form>
    <p className="v2-share-help">People you add sign in with their 1CE account. The link above keeps working for everyone else.</p>
    <div className="v2-share-people">{view.people.map(person=><div className="v2-share-person" key={person.userId}>
     <span className="v2-share-avatar" aria-hidden="true">{(person.username||person.name||'1').charAt(0).toUpperCase()}</span>
     <div className="v2-share-person-name"><b>{personName(person)}</b><small>{person.hasAvatar?'1CE member':'Artist'}</small></div>
     <div className="v2-share-permission">
      <select aria-label={'Permission for '+personName(person)} value={person.permission} disabled={busy} onChange={event=>void changePerson(person,event.target.value as PermissionV2)}>
       <option value="listen">Can listen</option><option value="download">Can download</option><option value="edit">Can edit</option>
      </select>
      <ChevronDown size={14} aria-hidden="true"/>
     </div>
     <button type="button" className="v2-share-remove" aria-label={'Remove '+personName(person)} disabled={busy} onClick={()=>void removePerson(person)}><Trash2 size={15}/></button>
    </div>)}
     {!view.people.length&&<p className="v2-share-help">No one has access yet. Invite a collaborator by @username.</p>}
    </div>
   </div>}
   {tab==='activity'&&<div className="v2-share-body">
    <div className="v2-share-stats"><div><b>{view.stats.plays}</b><small>plays</small></div><div><b>{view.stats.listeners}</b><small>listeners</small></div><div><b>{view.stats.downloads}</b><small>downloads</small></div><div><b>{view.stats.opens}</b><small>opens</small></div></div>
    <ShareListensV2 root={root} kind={project.kind} revision={revision} contacts={(access==='contact'||!!view.contacts)&&<ShareContactsV2 root={root} onDeleted={()=>setRevision(value=>value+1)}/>}><div className="v2-share-events">{events.map(event=>{
     const who=event.viewer?(event.viewer.username?'@'+event.viewer.username:event.viewer.name||'1CE user'):event.recipient?'Visitor via '+event.recipient+"'s link":'Visitor without account';
     const target=event.beatTitle||'the '+project.kind;
     const percent=event.seconds!==null&&event.duration?Math.min(100,Math.round(event.seconds/event.duration*100)):0;
     return <div className="v2-share-event" key={event.id}>
      <span className="v2-share-event-icon">{event.event==='play'?<Play size={14}/>:event.event==='download'?<Download size={14}/>:event.event==='upload'?<Inbox size={14}/>:<Eye size={14}/>}</span>
      <div className="v2-share-event-text"><span>{who} {event.event==='play'?'played':event.event==='download'?'downloaded':event.event==='comment'?'commented on':event.event==='upload'?'submitted':'opened'} <b>{event.event==='open'?'the link':event.event==='upload'?'the '+project.kind+' (upload link)':target}</b></span><small>{event.event!=='play'?'':event.listenedSeconds!=null?clock(event.listenedSeconds)+' listened · ':event.seconds!==null?clock(event.seconds)+' of '+clock(event.duration)+' · ':''}{line(event.contact&&'gave the name '+event.contact.name,timeAgo(event.createdAt))}</small>
       {event.event==='play'&&percent>0&&<div className="v2-share-bar"><i style={{width:percent+'%'}}/></div>}
      </div>
     </div>;
    })}
     {!events.length&&<p className="v2-share-help">No activity yet. Opens, plays and downloads will appear here.</p>}
    </div></ShareListensV2>
    <div className="v2-share-opt"><div><b>Notify me</b><small>Bell alert when someone opens, plays or downloads.</small></div>{switchButton(view.settings.notify,()=>void patch({notify:!view.settings.notify}),'Notify me')}</div>
   </div>}
   {error&&<p className="v2-share-error" role="alert">{error}</p>}
   <footer className="v2-share-footer"><button type="button" className="v2-share-btn is-primary" disabled={busy} onClick={onClose}>Done</button></footer>
  </GlassDialogSurfaceV2>
 </GlassDialogOverlayV2>;
}
