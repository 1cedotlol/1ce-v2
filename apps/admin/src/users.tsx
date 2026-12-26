import {useCallback,useEffect,useRef,useState} from 'react';
import {Search} from 'lucide-react';
import {aborted,call,day,label,messageOf,post} from './api';

type Invites={maxUses:number;used:number};
type User={userId:number;email:string;name:string|null;username:string|null;createdAt:string;status:'active'|'revoked';revokedAt:string|null;admin:boolean;invites:Invites;beats:number;packs:number;sends:number;opens:number};
type Page={total:number;next:string|null;users:User[]};
type InvitedOnly={inviteId:string;email:string;name:string;approvedAt:string|null};
type Filter='all'|'active'|'revoked'|'invited';
const filters:Array<[Filter,string]>=[['all','All'],['active','With access'],['revoked','Revoked'],['invited','Not signed in yet']];
const count=(value:number,one:string)=>value.toLocaleString('en-US')+' '+one+(value===1?'':'s');

// Invites used / allowed for one account; the owner can change the allowance.
function InviteLimitV2({user,onSaved}:{user:User;onSaved:(invites:Invites)=>void}){
 const [value,setValue]=useState(String(user.invites.maxUses));
 const [state,setState]=useState<'idle'|'saving'|'error'>('idle');
 useEffect(()=>setValue(String(user.invites.maxUses)),[user.invites.maxUses]);
 const number=Number(value),valid=/^\d{1,4}$/.test(value)&&number<=1000,changed=valid&&number!==user.invites.maxUses;
 async function save(){
  if(!changed)return;
  setState('saving');
  try{const data=await call<{invites:Invites}>('/api/admin/invite-codes/'+user.userId,{method:'PATCH',body:JSON.stringify({maxUses:number})});setState('idle');onSaved(data.invites);}
  catch{setState('error');}
 }
 return <form className="ad-invites" onSubmit={event=>{event.preventDefault();void save();}}>
  <span>Invites {user.invites.used} /</span>
  <input aria-label={'Invites allowed for '+user.email} inputMode="numeric" value={value} onChange={event=>{setValue(event.target.value.trim());setState('idle');}} aria-invalid={!valid}/>
  {changed&&<button type="submit" className="ad-ghost" disabled={state==='saving'}>Save</button>}
  {state==='error'&&<span className="ad-error-inline">Not saved</span>}
 </form>;
}

export function UsersV2(){
 const [filter,setFilter]=useState<Filter>('all');
 const [text,setText]=useState('');
 const [query,setQuery]=useState('');
 const [page,setPage]=useState<Page|null>(null);
 const [invited,setInvited]=useState<InvitedOnly[]|null>(null);
 const [loading,setLoading]=useState(true);
 const [busy,setBusy]=useState<string|null>(null);
 const [error,setError]=useState('');
 const running=useRef<AbortController|null>(null);
 useEffect(()=>{const timer=setTimeout(()=>setQuery(text.trim()),300);return()=>clearTimeout(timer);},[text]);
 const load=useCallback((before:string|null=null)=>{
  running.current?.abort();const controller=new AbortController();running.current=controller;
  setLoading(true);setError('');
  const request=filter==='invited'?
   call<{invited:InvitedOnly[]}>('/api/admin/beta-accounts',{signal:controller.signal}).then(data=>setInvited(data.invited)):
   call<Page>('/api/admin/users?'+new URLSearchParams({q:query,status:filter,limit:'50',...(before?{before}:{})}),{signal:controller.signal})
    .then(data=>setPage(current=>before&&current?{...data,users:[...current.users,...data.users]}:data));
  request.catch(caught=>{if(!aborted(caught)&&!controller.signal.aborted)setError(messageOf(caught));}).finally(()=>{if(running.current===controller)setLoading(false);});
 },[filter,query]);
 useEffect(()=>{load();return()=>running.current?.abort();},[load]);
 const patch=(userId:number,change:Partial<User>)=>setPage(current=>current&&{...current,users:current.users.map(user=>user.userId===userId?{...user,...change}:user)});
 async function change(email:string,action:'revoke'|'restore',userId?:number){
  if(action==='revoke'&&!window.confirm('Revoke beta access for '+email+'? The account and its files stay; it can no longer log in and open sessions end now.'))return;
  setBusy(email);setError('');
  try{
   await post('/api/admin/beta-accounts/'+action,{email});
   // The row stays where it is, so a mistake can be undone right there.
   if(userId!==undefined)patch(userId,{status:action==='revoke'?'revoked':'active'});
   else setInvited(current=>current&&current.filter(row=>row.email!==email));
  }catch(caught){setError(messageOf(caught));}
  finally{setBusy(null);}
 }
 const wanted=query.toLowerCase(),waiting=(invited??[]).filter(row=>!wanted||row.email.toLowerCase().includes(wanted)||row.name.toLowerCase().includes(wanted));
 const total=filter==='invited'?invited&&waiting.length:page&&page.total;
 return <section aria-label="Users" aria-busy={loading}>
  <div className="ad-toolbar">
   <label className="ad-search"><Search size={16}/><input type="search" aria-label="Search users" placeholder="E-mail, name, @username or user id" maxLength={100} value={text} onChange={event=>setText(event.target.value)}/></label>
   <div className="ad-filters" role="group" aria-label="Status">{filters.map(([value,name])=><button type="button" key={value} className={filter===value?'is-on':''} aria-pressed={filter===value} onClick={()=>setFilter(value)}>{name}</button>)}</div>
  </div>
  {error&&<p className="ad-error" role="alert">{error}</p>}
  {total!==null&&<p className="ad-count" role="status">{total===0?(query?`No users found for “${query}”.`:'No users here.'):filter==='invited'?(total===1?'1 person':total+' people')+' approved, waiting for the first login':count(total,'user')}</p>}
  {filter==='invited'?
   <ul className={'ad-list'+(loading?' ad-loading':'')}>{waiting.map(row=><li key={row.inviteId} className="ad-row ad-account">
    <div className="ad-who"><b>{row.name}</b><span>{row.email}</span></div>
    <div className="ad-meta"><span className="ad-badge ad-approved">Invited</span><time>{day(row.approvedAt)}</time></div>
    <div className="ad-actions"><button type="button" className="ad-decline" disabled={busy===row.email} onClick={()=>void change(row.email,'revoke')}>Revoke</button></div>
   </li>)}</ul>:
   <ul className={'ad-list'+(loading?' ad-loading':'')}>{page?.users.map(row=><li key={row.userId} className="ad-row ad-account">
    <div className="ad-who"><b>{row.username?'@'+row.username:row.name||'No name'}</b><span>{row.email}</span></div>
    <div className="ad-meta"><span className={'ad-badge ad-'+(row.admin?'admin':row.status)}>{row.admin?'Admin':label(row.status)}</span><time>since {day(row.createdAt)}</time>
     <span className="ad-uses">{count(row.beats,'beat')}, {count(row.packs,'pack')}, {count(row.sends,'share link')}, {count(row.opens,'open')}</span></div>
    <InviteLimitV2 user={row} onSaved={invites=>patch(row.userId,{invites})}/>
    <div className="ad-actions">{!row.admin&&(row.status==='active'?
     <button type="button" className="ad-decline" disabled={busy===row.email} onClick={()=>void change(row.email,'revoke',row.userId)}>Revoke</button>:
     <button type="button" className="ad-approve" disabled={busy===row.email} onClick={()=>void change(row.email,'restore',row.userId)}>Restore</button>)}</div>
   </li>)}</ul>}
  {filter!=='invited'&&page?.next&&<button type="button" className="ad-more" disabled={loading} onClick={()=>load(page.next)}>{loading?'Loading…':'Show more'}</button>}
 </section>;
}
