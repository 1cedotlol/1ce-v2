import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import { ACCESS_CHANGED, call, day, label, type AdminMe, type TwoFactor } from './api';
import { AuditV2 } from './audit';
import { OverviewV2 } from './overview';
import { RecoveryCodesV2, SecurityV2, SetupV2, VerifyV2 } from './two-factor';
import { UsersV2 } from './users';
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

function HeaderV2(){
 return <header className="ad-header"><a href={web+'/app/library'} className="ad-logo" aria-label="Open 1CE"><img src="/logo-450.webp" width={450} height={233} alt="1CE"/></a><span className="ad-site">Admin</span><a href={web+'/app/library'} className="ad-back">Open 1CE</a></header>;
}

const tabs=[['overview','Overview'],['requests','Requests'],['users','Users'],['audit','Audit log'],['security','Security']] as const;
type Tab=typeof tabs[number][0];
// Kept in the address, so a reload or the two-step screen comes back to the same tab.
const tabFromAddress=():Tab=>tabs.find(([id])=>'#'+id===window.location.hash)?.[0]??'overview';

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
 const [tab,setTab]=useState<Tab>(tabFromAddress);
 const bar=useRef<HTMLDivElement>(null);
 // On a narrow phone the row of tabs scrolls: keep the open one in sight.
 useEffect(()=>{bar.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({block:'nearest',inline:'nearest'});},[tab]);
 const open=(next:Tab)=>{setTab(next);window.history.replaceState(null,'','#'+next);};
 return <div className="ad">
  <HeaderV2/>
  <main className="ad-main">
   <h1>Admin</h1>
   <div className="ad-tabs" role="tablist" ref={bar}>{tabs.map(([id,name])=>
    <button type="button" role="tab" key={id} aria-selected={tab===id} onClick={()=>open(id)}>{name}</button>)}
   </div>
   {!twoFactor.enabled&&tab!=='security'&&<p className="ad-notice">This panel opens with your 1CE login alone. <button type="button" className="ad-link" onClick={()=>open('security')}>Turn on two-step sign-in</button></p>}
   {tab==='overview'&&<OverviewV2 onRequests={()=>open('requests')}/>}
   {tab==='requests'&&<RequestsV2/>}
   {tab==='users'&&<UsersV2/>}
   {tab==='audit'&&<AuditV2/>}
   {tab==='security'&&<SecurityV2 twoFactor={twoFactor} onCodes={onCodes} onChanged={onChanged}/>}
  </main>
 </div>;
}

function RequestsV2(){
 const [filter,setFilter]=useState<Status|'all'>('pending');
 const [rows,setRows]=useState<InviteRequest[]>([]);
 const [counts,setCounts]=useState<Record<string,number>>({});
 const [busy,setBusy]=useState<string|null>(null);
 const [error,setError]=useState('');
 const [approval,setApproval]=useState<{email:string;message:string}|null>(null);
 const [copied,setCopied]=useState(false);
 const load=useCallback(()=>{
  setError('');
  call<{requests:InviteRequest[];counts:Record<string,number>}>('/api/admin/beta-requests?status='+filter)
   .then(data=>{setRows(data.requests);setCounts(data.counts);}).catch(caught=>setError(caught.message));
 },[filter]);
 useEffect(load,[load]);
 async function decide(row:InviteRequest,action:'approve'|'decline'){
  setBusy(row.id);setError('');
  try{
   const data=await call<{request:InviteRequest;message:string|null}>('/api/admin/beta-requests/'+row.id+'/'+action,{method:'POST',body:'{}'});
   if(data.message){setApproval({email:data.request.email,message:data.message});setCopied(false);}
   load();
  }catch(caught){setError(caught instanceof Error?caught.message:'Request failed');}
  finally{setBusy(null);}
 }
 async function copy(){
  if(!approval)return;
  try{await navigator.clipboard.writeText(approval.message);setCopied(true);}catch{setCopied(false);}
 }
 return <section aria-label="Invite requests">
  <div className="ad-filters">{filters.map(value=><button type="button" key={value} className={filter===value?'is-on':''} onClick={()=>setFilter(value)}>
   {label(value)}{value!=='all'&&<span>{counts[value]??0}</span>}</button>)}</div>
  {approval&&<div className="ad-approval" role="status">
   <div><b>Approved {approval.email}.</b> No e-mail was sent. Copy this message and send it yourself:</div>
   <textarea readOnly value={approval.message} rows={3} onFocus={event=>event.currentTarget.select()}/>
   <div className="ad-approval-actions"><button type="button" onClick={()=>void copy()}><Copy size={15}/>{copied?'Copied':'Copy message'}</button><button type="button" className="ad-ghost" onClick={()=>setApproval(null)}>Close</button></div>
  </div>}
  {error&&<p className="ad-error" role="alert">{error}</p>}
  {rows.length===0?<p className="ad-empty">No {filter==='all'?'':filter+' '}requests.</p>:
  <ul className="ad-list">{rows.map(row=><li key={row.id} className="ad-row">
   <div className="ad-who"><b>{row.name}</b><span>{row.email}</span>{row.instagram&&<a href={'https://www.instagram.com/'+encodeURIComponent(row.instagram)+'/'} target="_blank" rel="noreferrer noopener">@{row.instagram}</a>}</div>
   <p className="ad-about">{row.about}</p>
   <div className="ad-meta"><span className={'ad-badge ad-'+row.status}>{label(row.status)}</span><time>{day(row.createdAt)}</time>{row.hasAccount&&<span className="ad-note">has an account</span>}{row.invitedBy&&<span className="ad-note">invited by {row.invitedBy.name}</span>}</div>
   <div className="ad-actions">
    {row.status!=='approved'&&<button type="button" className="ad-approve" disabled={busy===row.id} onClick={()=>void decide(row,'approve')}><Check size={15}/>Approve</button>}
    {row.status!=='declined'&&row.status!=='revoked'&&<button type="button" className="ad-decline" disabled={busy===row.id} onClick={()=>void decide(row,'decline')}><X size={15}/>Decline</button>}
   </div>
  </li>)}</ul>}
 </section>;
}
