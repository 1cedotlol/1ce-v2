import {useCallback,useEffect,useRef,useState} from 'react';
import {aborted,call,messageOf,moment} from './api';

type Entry={id:string;at:string;action:string;admin:{userId:number;name:string|null;email:string|null}|null;target:{type:string;id:string;label:string|null}|null;details:Record<string,unknown>};
type Page={next:string|null;entries:Entry[]};
const actions:Record<string,string>={
 'invite.approve':'Approved request','invite.decline':'Declined request',
 'account.revoke':'Revoked access','account.restore':'Restored access',
 'invite_limit.change':'Changed invite limit',
 'two_factor.enable':'Turned on two-step sign-in','two_factor.disable':'Turned off two-step sign-in',
 'two_factor.recovery_codes':'Created recovery codes','two_factor.verify':'Passed two-step sign-in','two_factor.failed':'Wrong two-step code',
 'login.account_failures':'Many failed sign-ins on one account','login.total_failures':'Many failed sign-ins across all accounts'};
// Written by the system, not by an admin.
const isAlert=(action:string)=>action.startsWith('login.');
function detail({action,details}:Entry){
 const {from,to,method,moreThan,minutes}=details??{};
 if(action==='invite_limit.change'&&from!=null&&to!=null)return `${String(from)} to ${String(to)} invites`;
 if(action.startsWith('invite.')&&typeof from==='string')return 'was '+from;
 if(action==='two_factor.verify')return method==='recovery'?'with a recovery code':'';
 if(isAlert(action)&&moreThan!=null&&minutes!=null)return `more than ${String(moreThan)} in ${String(minutes)} minutes`;
 return '';
}

export function AuditV2(){
 const [action,setAction]=useState('');
 const [page,setPage]=useState<Page|null>(null);
 const [loading,setLoading]=useState(true);
 const [error,setError]=useState('');
 const running=useRef<AbortController|null>(null);
 const load=useCallback((before:string|null=null)=>{
  running.current?.abort();const controller=new AbortController();running.current=controller;
  setLoading(true);setError('');
  call<Page>('/api/admin/audit?'+new URLSearchParams({limit:'50',...(action?{action}:{}),...(before?{before}:{})}),{signal:controller.signal})
   .then(data=>setPage(current=>before&&current?{...data,entries:[...current.entries,...data.entries]}:data))
   .catch(caught=>{if(!aborted(caught)&&!controller.signal.aborted)setError(messageOf(caught));}).finally(()=>{if(running.current===controller)setLoading(false);});
 },[action]);
 useEffect(()=>{load();return()=>running.current?.abort();},[load]);
 return <section aria-label="Audit log" aria-busy={loading}>
  <div className="ad-toolbar"><label className="ad-select"><span>Show</span><select value={action} onChange={event=>setAction(event.target.value)}><option value="">All actions</option>{Object.entries(actions).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label></div>
  {error&&<p className="ad-error" role="alert">{error}</p>}
  {page&&page.entries.length===0&&<p className="ad-empty">Nothing recorded yet.</p>}
  <ul className={'ad-list ad-log'+(loading?' ad-loading':'')}>{page?.entries.map(entry=>{const more=detail(entry);return <li key={entry.id} className={entry.action==='two_factor.failed'||isAlert(entry.action)?'ad-failed':undefined}>
   <div className="ad-who"><b>{actions[entry.action]??entry.action}</b>{entry.target&&<span>{entry.target.label??`Deleted ${entry.target.type==='account'?'account':'request'} ${entry.target.id}`}{more&&`, ${more}`}</span>}{!entry.target&&more&&<span>{more}</span>}</div>
   <div className="ad-meta"><span>{entry.admin?entry.admin.name||entry.admin.email||'Admin '+entry.admin.userId:isAlert(entry.action)?'System':'Unknown'}</span><time dateTime={entry.at}>{moment(entry.at)}</time></div>
  </li>;})}</ul>
  {page?.next&&<button type="button" className="ad-more" disabled={loading} onClick={()=>load(page.next)}>{loading?'Loading…':'Show more'}</button>}
 </section>;
}
