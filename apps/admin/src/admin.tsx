import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, X } from 'lucide-react';
import { ACCESS_CHANGED, AdminError, aborted, call, day, label, messageOf, type AdminMe, type TwoFactor } from './api';
import { AuditV2 } from './audit';
import { OverviewV2 } from './overview';
import { RecoveryCodesV2, SecurityV2, SetupV2, VerifyV2 } from './two-factor';
import { CopyInviteV2, InviteMessagesV2, type Approved } from './invite-messages';
import { Failure, Head, Loading, count, userHref, usersHref, type StoppedDays } from './ui';
import { UserV2 } from './user';
import { UsersV2, type UserChange } from './users';
import './admin.css';

// 1CE admin panel: its own site (admin.1ce.lol), apart from the app. The server
// decides who is admin (ADMIN_USER_IDS / ADMIN_EMAILS on Railway), accepts this
// site's origin on /api/admin/* only (ADMIN_ORIGIN) and answers 404 to everyone
// else; this page mirrors that answer and shows nothing before the server confirms.
// The routes and the two-step sign-in are described in docs/admin-api.md.
const api=import.meta.env.VITE_API_URL;
const web=(import.meta.env.VITE_WEB_URL||'https://1ce.lol').replace(/\/+$/,'');
type Status='pending'|'approved'|'declined'|'revoked';
type InviteRequest={id:string;email:string;name:string;instagram:string|null;about:string;status:Status;createdAt:string;decidedAt:string|null;hasAccount:boolean;invitedBy:{userId:number;name:string}|null};
const filters:Array<Status|'all'>=['pending','approved','declined','revoked','all'];
const twoFactorOff:TwoFactor={enabled:false,verified:false,required:false,recoveryCodesLeft:0};

/** Signed-in owner only; the server answers 404 to anyone else. Asked again when a call is refused. */
export function useBetaAdminV2(enabled=true){
 const [state,setState]=useState<'checking'|'no'|AdminMe>('checking');
 const [turn,setTurn]=useState(0);
 const recheck=useCallback(()=>setTurn(value=>value+1),[]);
 useEffect(()=>{
  if(!enabled||!api){setState('no');return;}
  const controller=new AbortController();
  // A passing server or network problem never closes a panel that is already open.
  const keep=()=>{if(!controller.signal.aborted)setState(current=>current==='checking'?'no':current);};
  fetch(api+'/api/admin/me',{credentials:'include',cache:'no-store',signal:controller.signal}).then(async response=>{
   if(response.status>=500){keep();return;}
   const me=response.ok?await response.json() as AdminMe:null;
   if(!controller.signal.aborted)setState(me?.admin?{...me,twoFactor:me.twoFactor??twoFactorOff}:'no');
  }).catch(keep);
  return()=>controller.abort();
 },[enabled,turn]);
 useEffect(()=>{window.addEventListener(ACCESS_CHANGED,recheck);return()=>window.removeEventListener(ACCESS_CHANGED,recheck);},[recheck]);
 return {state,recheck};
}

function HeaderV2({children}:{children?:ReactNode}){
 return <header className="ad-header"><div><a href={web+'/app/library'} className="ad-logo" aria-label="Open 1CE"><img src="/logo-450.webp" width={450} height={233} alt="1CE"/></a><span className="ad-site">Admin</span>{children}<a href={web+'/app/library'} className="ad-back">Open 1CE</a></div></header>;
}

const tabs=[['overview','Overview'],['requests','Requests'],['users','Users'],['audit','Audit log'],['security','Security']] as const;
type Tab=typeof tabs[number][0];
type Place={tab:Tab;userId:number|null;stopped:StoppedDays|null};
// #users, #users?stopped=30 or #users/42: a reload, Back or the two-step screen comes back to the same place. The app's bell opens #audit too.
function placeFromAddress():Place{
 const path=window.location.hash.slice(1);
 const user=/^users\/([1-9]\d{0,8})$/.exec(path);
 if(user)return {tab:'users',userId:Number(user[1]),stopped:null};
 const stopped=/^users\?stopped=(30|90)$/.exec(path);
 if(stopped)return {tab:'users',userId:null,stopped:stopped[1]==='30'?30:90};
 return {tab:tabs.find(([id])=>id===path)?.[0]??'overview',userId:null,stopped:null};
}

export default function AdminAppV2(){
 const {state,recheck}=useBetaAdminV2();
 const [codes,setCodes]=useState<string[]|null>(null);
 if(state==='checking')return <div className="ad"><HeaderV2/></div>;
 // Not signed in, or not the owner: nothing about the data, only the way in.
 if(state==='no')return <div className="ad"><HeaderV2/><main className="ad-main ad-gate">
  <h1>Admin</h1><p>Log in to 1CE with the owner account, then come back to this page.</p>
  <a className="ad-approve" href={web+'/login'}>Log in to 1CE</a>
 </main></div>;
 const {twoFactor}=state;
 // First of all: these codes are shown only once.
 if(codes)return <div className="ad"><HeaderV2/><main className="ad-main"><RecoveryCodesV2 codes={codes} onDone={()=>{setCodes(null);recheck();}}/></main></div>;
 if(twoFactor.enabled&&!twoFactor.verified)return <div className="ad"><HeaderV2/><main className="ad-main"><VerifyV2 onDone={recheck}/></main></div>;
 if(!twoFactor.enabled&&twoFactor.required)return <div className="ad"><HeaderV2/><main className="ad-main"><section className="ad-step ad-step-wide" aria-labelledby="ad-setup"><h1 id="ad-setup">Set up two-step sign-in</h1><SetupV2 onCodes={setCodes} onChanged={recheck}/></section></main></div>;
 return <AdminPageV2 twoFactor={twoFactor} onCodes={setCodes} onChanged={recheck}/>;
}

function AdminPageV2({twoFactor,onCodes,onChanged}:{twoFactor:TwoFactor;onCodes:(codes:string[])=>void;onChanged:()=>void}){
 const [place,setPlace]=useState<Place>(placeFromAddress);
 const [change,setChange]=useState<UserChange|null>(null);
 const {tab,userId,stopped}=place;
 const main=useRef<HTMLElement>(null),list=useRef({top:0,userId:0}),before=useRef(place);
 useEffect(()=>{
  // The list behind an open user keeps its filter.
  const read=()=>setPlace(current=>{const next=placeFromAddress();return next.userId!==null&&current.tab==='users'?{...next,stopped:current.stopped}:next;});
  window.addEventListener('hashchange',read);return()=>window.removeEventListener('hashchange',read);
 },[]);
 // A new screen starts at its title. Back from a user returns to that row of the list.
 useLayoutEffect(()=>{
  const from=before.current;before.current=place;
  if(from.tab===tab&&from.userId===userId)return;
  const row=from.userId&&tab==='users'&&!userId?main.current?.querySelector<HTMLElement>(`a[href="${userHref(from.userId)}"]`):null;
  if(row&&list.current.userId===from.userId){window.scrollTo(0,list.current.top);row.focus({preventScroll:true});return;}
  window.scrollTo(0,0);main.current?.querySelector<HTMLElement>('section:not([hidden]) h1')?.focus({preventScroll:true});
 },[place]);
 const showStopped=(days:StoppedDays|null)=>{window.history.replaceState(null,'',usersHref(days));setPlace(current=>({...current,stopped:days}));};
 return <div className="ad">
  <HeaderV2><nav className="ad-nav" aria-label="Admin">{tabs.map(([id,name])=><a key={id} href={'#'+id} aria-current={tab===id?'page':undefined}>{name}</a>)}</nav></HeaderV2>
  <main className="ad-main" ref={main}>
   {!twoFactor.enabled&&tab!=='security'&&<p className="ad-notice">This panel opens with your 1CE login alone. <a className="ad-link" href="#security">Turn on two-step sign-in</a></p>}
   {tab==='overview'&&<OverviewV2/>}
   {tab==='requests'&&<RequestsV2/>}
   {/* The list stays as it was (search, pages) while one user is open. */}
   {tab==='users'&&<div className="ad-page"><UsersV2 hidden={userId!==null} stopped={stopped} onStopped={showStopped} change={change} onOpen={id=>{list.current={top:window.scrollY,userId:id};}}/>
    {userId!==null&&<UserV2 key={userId} userId={userId} stopped={stopped} onChange={setChange}/>}</div>}
   {tab==='audit'&&<AuditV2/>}
   {tab==='security'&&<div><Head title="Security"/><SecurityV2 twoFactor={twoFactor} onCodes={onCodes} onChanged={onChanged}/></div>}
  </main>
 </div>;
}

function RequestsV2(){
 const [filter,setFilter]=useState<Status|'all'>('pending');
 const [rows,setRows]=useState<InviteRequest[]|null>(null);
 const [counts,setCounts]=useState<Record<string,number>>({});
 const [busy,setBusy]=useState<string|null>(null);
 const [error,setError]=useState('');
 const [approved,setApproved]=useState<Approved[]>([]);
 const [selected,setSelected]=useState<ReadonlySet<string>>(new Set());
 const [progress,setProgress]=useState<{at:number;of:number}|null>(null);
 const [refused,setRefused]=useState<Array<{id:string;email:string;reason:string}>>([]);
 const [loading,setLoading]=useState(true);
 const [failed,setFailed]=useState('');
 const running=useRef<AbortController|null>(null);
 const load=useCallback(()=>{
  running.current?.abort();const controller=new AbortController();running.current=controller;
  setLoading(true);setFailed('');
  call<{requests:InviteRequest[];counts:Record<string,number>}>('/api/admin/beta-requests?status='+filter,{signal:controller.signal})
   .then(data=>{if(!controller.signal.aborted){setRows(data.requests);setCounts(data.counts);}})
   .catch(caught=>{if(!aborted(caught)&&!controller.signal.aborted)setFailed(messageOf(caught));}).finally(()=>{if(running.current===controller)setLoading(false);});
 },[filter]);
 useEffect(()=>{load();return()=>running.current?.abort();},[load]);
 // The filter can change while a decision is on its way: reload the list on screen.
 const reload=useRef(load);reload.current=load;
 const open=useRef(true);
 useEffect(()=>{open.current=true;return()=>{open.current=false;};},[]);
 const send=(row:InviteRequest,action:'approve'|'decline')=>call<{request:InviteRequest;message:string|null}>('/api/admin/beta-requests/'+row.id+'/'+action,{method:'POST',body:'{}'});
 async function decide(row:InviteRequest,action:'approve'|'decline'){
  setBusy(row.id);setError('');setRefused([]);
  try{
   const data=await send(row,action);
   if(data.message)setApproved([{id:row.id,email:data.request.email,message:data.message}]);
   reload.current();
  }catch(caught){setError(caught instanceof Error?caught.message:'Request failed');}
  finally{setBusy(null);}
 }
 const picking=filter==='pending'&&!!rows?.length;
 const chosen=picking?rows.filter(row=>selected.has(row.id)):[];
 const pick=(ids:string[],on:boolean)=>setSelected(current=>{const next=new Set(current);for(const id of ids)if(on)next.add(id);else next.delete(id);return next;});
 // T235: one request at a time. What fails is named and stays selected for another try.
 async function approveChosen(){
  const list=chosen;
  if(progress||!list.length||!window.confirm('Approve '+count(list.length,'request')+'? '+(list.length===1?'This person':'These people')+' can sign in to 1CE right away. No e-mail is sent.'))return;
  const done:Approved[]=[],failures:typeof refused=[];
  setError('');setRefused([]);setApproved([]);
  for(const [index,row] of list.entries()){
   if(!open.current)return; // the rest stays pending
   setProgress({at:index+1,of:list.length});
   try{const data=await send(row,'approve');if(data.message)done.push({id:row.id,email:data.request.email,message:data.message});}
   catch(caught){
    failures.push({id:row.id,email:row.email,reason:messageOf(caught)});
    // The sign-in ended: the next ones would be refused as well.
    if(caught instanceof AdminError&&(caught.status===401||caught.status===403)){failures.push(...list.slice(index+1).map(({id,email})=>({id,email,reason:'not sent'})));break;}
   }
  }
  setProgress(null);setApproved(done);setRefused(failures);setSelected(new Set(failures.map(row=>row.id)));
  reload.current();
 }
 return <section className="ad-page" aria-label="Invite requests" aria-busy={loading}>
  <Head title="Requests"><div className="ad-filters" role="group" aria-label="Status">{filters.map(value=><button type="button" key={value} aria-pressed={filter===value} onClick={()=>{setRows(null);setSelected(new Set());setRefused([]);setFilter(value);}}>
   {label(value)}{value!=='all'&&counts[value]!==undefined&&<span>{counts[value]}</span>}</button>)}</div></Head>
  {approved.length>0&&<InviteMessagesV2 key={approved.map(row=>row.id).join()} items={approved} onClose={()=>setApproved([])}/>}
  {refused.length>0&&<div className="ad-error ad-refused" role="alert"><b>{count(refused.length,'request')} not approved. {refused.length===1?'It is':'They are'} still selected:</b><ul>{refused.map(row=><li key={row.id}>{row.email}: {row.reason}</li>)}</ul></div>}
  {error&&<p className="ad-error" role="alert">{error}</p>}
  {failed&&<Failure text={failed} onRetry={load}/>}
  {!rows?loading&&<Loading/>:<div className="ad-card">{rows.length===0?<p className="ad-empty">No {filter==='all'?'':filter+' '}requests.</p>:
  <>{picking&&<div className="ad-bulk">
   <label><input type="checkbox" checked={chosen.length===rows.length} ref={box=>{if(box)box.indeterminate=chosen.length>0&&chosen.length<rows.length;}} disabled={progress!==null} onChange={event=>pick(rows.map(row=>row.id),event.target.checked)}/>Select all</label>
   <span role="status">{progress?`Approving ${progress.at} of ${progress.of}…`:chosen.length>0&&chosen.length+' selected'}</span>
   <button type="button" className="ad-approve" disabled={!chosen.length||busy!==null} aria-disabled={progress!==null} onClick={()=>void approveChosen()}><Check size={15}/>Approve selected</button>
  </div>}
  <ul className={'ad-list ad-requests'+(picking?' ad-picking':'')+(loading?' ad-loading':'')}>{rows.map(row=><li key={row.id}>
   {picking&&<label className="ad-pick"><input type="checkbox" aria-label={'Select '+row.email} checked={selected.has(row.id)} disabled={progress!==null} onChange={event=>pick([row.id],event.target.checked)}/></label>}
   <div className="ad-who"><b>{row.name}</b><span title={row.email}>{row.email}</span>{row.instagram&&<a href={'https://www.instagram.com/'+encodeURIComponent(row.instagram)+'/'} target="_blank" rel="noreferrer noopener">@{row.instagram}</a>}</div>
   <div><p className="ad-about">{row.about}</p>
    <div className="ad-meta"><span className={'ad-badge ad-'+row.status}>{label(row.status)}</span><time dateTime={row.createdAt}>{day(row.createdAt)}</time>{row.hasAccount&&<span>has an account</span>}{row.invitedBy&&<span>invited by <a href={userHref(row.invitedBy.userId)}>{row.invitedBy.name}</a></span>}</div></div>
   <div className="ad-actions">
    {row.status!=='approved'&&<button type="button" className="ad-approve" disabled={busy===row.id||progress!==null} onClick={()=>void decide(row,'approve')}><Check size={15}/>Approve</button>}
    {row.status==='approved'&&!row.hasAccount&&<CopyInviteV2 id={row.id} email={row.email} onShow={item=>{setError('');setRefused([]);setApproved([item]);}} onRefused={(text,changed)=>{setError(text);if(changed)reload.current();}}/>}
    {row.status!=='declined'&&row.status!=='revoked'&&<button type="button" className="ad-decline" disabled={busy===row.id||progress!==null} onClick={()=>void decide(row,'decline')}><X size={15}/>Decline</button>}
   </div>
  </li>)}</ul></>}</div>}
 </section>;
}
