import {useCallback,useEffect,useRef,useState} from 'react';
import {Search} from 'lucide-react';
import {aborted,call,day,label,messageOf,post} from './api';
import {CopyInviteV2,InviteMessagesV2,type Approved} from './invite-messages';
import {Failure,Head,Loading,ago,count,line,size,userHref,type StoppedDays} from './ui';

export type Invites={maxUses:number;used:number};
export type Person={userId:number;name:string|null;username:string|null;email:string};
// lastActiveAt is the last recorded use. Null: nothing recorded. It and usedBytes are missing when an older API answered.
export type User=Person&{lastActiveAt?:string|null;usedBytes?:number;createdAt:string;status:'active'|'revoked';revokedAt:string|null;admin:boolean;invites:Invites;beats:number;packs:number;sends:number;opens:number};
export type UserChange={userId:number;change:Partial<Pick<User,'status'|'revokedAt'|'invites'>>};
type Page={total:number;next:string|null;users:User[]};
type InvitedOnly={inviteId:string;email:string;name:string;approvedAt:string|null};
type Filter='all'|'active'|'stopped'|'revoked'|'invited';
const filters:Array<[Filter,string]>=[['all','All'],['active','With access'],['stopped','Stopped using'],['revoked','Revoked'],['invited','Not signed in yet']];
type Sort='newest'|'last_use'|'storage';
const sorts:Array<[Sort,string]>=[['newest','Newest'],['last_use','Last use'],['storage','Space used']];
export const nameOf=(user:{username:string|null;name:string|null})=>user.username?'@'+user.username:user.name||'No name';

// Invites used / allowed for one account; the owner can change the allowance.
export function InviteLimitV2({user,onSaved}:{user:{userId:number;email:string;invites:Invites};onSaved:(invites:Invites)=>void}){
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
  {changed&&<button type="submit" disabled={state==='saving'}>Save</button>}
  {state==='error'&&<span className="ad-error-inline" role="alert">Not saved</span>}
 </form>;
}

/** False when the owner changes their mind. */
export async function changeAccess(email:string,action:'revoke'|'restore'){
 if(action==='revoke'&&!window.confirm('Revoke beta access for '+email+'? The account and its files stay; it can no longer log in and open sessions end now.'))return false;
 await post('/api/admin/beta-accounts/'+action,{email});
 return true;
}

/** stopped comes from the address, so the overview can open that list. The other filters stay here. */
export function UsersV2({hidden,stopped,onStopped,change,onOpen}:{hidden:boolean;stopped:StoppedDays|null;onStopped:(days:StoppedDays|null)=>void;change:UserChange|null;onOpen:(userId:number)=>void}){
 const [picked,setPicked]=useState<Exclude<Filter,'stopped'>>('all');
 const filter:Filter=stopped?'stopped':picked;
 const [sort,setSort]=useState<Sort>('newest');
 const [message,setMessage]=useState<Approved|null>(null);
 const [text,setText]=useState('');
 const [query,setQuery]=useState('');
 const [page,setPage]=useState<Page|null>(null);
 const [invited,setInvited]=useState<InvitedOnly[]|null>(null);
 const [loading,setLoading]=useState(true);
 const [busy,setBusy]=useState<string|null>(null);
 const [error,setError]=useState('');
 const [failed,setFailed]=useState('');
 // Opened straight on one user: the list is only asked for when it is shown.
 const [shown,setShown]=useState(!hidden);
 const running=useRef<AbortController|null>(null);
 useEffect(()=>{if(!hidden)setShown(true);},[hidden]);
 useEffect(()=>{const timer=setTimeout(()=>setQuery(text.trim()),300);return()=>clearTimeout(timer);},[text]);
 const load=useCallback((before:string|null=null)=>{
  running.current?.abort();const controller=new AbortController();running.current=controller;
  setLoading(true);setFailed('');
  const request=filter==='invited'?
   call<{invited:InvitedOnly[]}>('/api/admin/beta-accounts',{signal:controller.signal}).then(data=>setInvited(data.invited)):
   call<Page>('/api/admin/users?'+new URLSearchParams({q:query,status:filter,limit:'50',...(sort==='newest'?{}:{sort}),...(stopped?{days:String(stopped)}:{}),...(before?{before}:{})}),{signal:controller.signal})
    // Last use and space change while someone pages, so a person can come back on a later page.
    .then(data=>setPage(current=>before&&current?{...data,users:[...current.users,...data.users.filter(user=>!current.users.some(known=>known.userId===user.userId))]}:data));
  request.catch(caught=>{
   if(aborted(caught)||controller.signal.aborted)return;
   setFailed(messageOf(caught));
   // The rows on screen belong to the filter before this one.
   if(!before)setPage(null);
  }).finally(()=>{if(running.current===controller)setLoading(false);});
 },[filter,stopped,query,sort]);
 useEffect(()=>{if(!shown)return;load();return()=>running.current?.abort();},[load,shown]);
 const patch=(userId:number,next:UserChange['change'])=>setPage(current=>current&&{...current,users:current.users.map(user=>user.userId===userId?{...user,...next}:user)});
 useEffect(()=>{if(change)patch(change.userId,change.change);},[change]);
 async function access(email:string,action:'revoke'|'restore',userId?:number){
  setBusy(email);setError('');
  try{
   if(!await changeAccess(email,action))return;
   // The row stays where it is, so a mistake can be undone right there.
   if(userId!==undefined)patch(userId,{status:action==='revoke'?'revoked':'active'});
   else setInvited(current=>current&&current.filter(row=>row.email!==email));
  }catch(caught){setError(messageOf(caught));}
  finally{setBusy(null);}
 }
 const wanted=query.toLowerCase(),waiting=(invited??[]).filter(row=>!wanted||row.email.toLowerCase().includes(wanted)||row.name.toLowerCase().includes(wanted));
 // An API from before T235 always answers the newest first: no choice to offer.
 const sortable=filter!=='invited'&&!page?.users.some(user=>user.usedBytes===undefined);
 const pick=(value:Filter)=>{setMessage(null);if(value==='stopped')onStopped(stopped??30);else{setPicked(value);if(stopped)onStopped(null);}};
 const total=filter==='invited'?invited&&waiting.length:page&&page.total;
 return <section aria-label="Users" aria-busy={loading} hidden={hidden}>
  <Head title="Users">{sortable&&<label className="ad-select"><span>Sort by</span><select value={sort} onChange={event=>setSort(event.target.value as Sort)}>{sorts.map(([value,name])=><option key={value} value={value}>{name}</option>)}</select></label>}</Head>
  <div className="ad-toolbar">
   <label className="ad-search"><Search size={16} aria-hidden="true"/><input type="search" aria-label="Search users" placeholder="E-mail, name, @username or user id" maxLength={100} value={text} onChange={event=>setText(event.target.value)}/></label>
   <div className="ad-filters" role="group" aria-label="Status">{filters.map(([value,name])=><button type="button" key={value} aria-pressed={filter===value} onClick={()=>pick(value)}>{name}</button>)}</div>
  </div>
  {stopped&&<div className="ad-filters ad-days" role="group" aria-label="Period without use">{([30,90] as StoppedDays[]).map(days=><button type="button" key={days} aria-pressed={stopped===days} onClick={()=>onStopped(days)}>{days} days</button>)}</div>}
  {message&&<InviteMessagesV2 key={message.id} items={[message]} onClose={()=>setMessage(null)}/>}
  {error&&<p className="ad-error" role="alert">{error}</p>}
  {failed&&<Failure text={failed} onRetry={()=>load()}/>}
  {total===null?loading&&<Loading/>:<div className="ad-card">
   <p className="ad-count" role="status">{total===0?(query?`No users found for “${query}”.`:'No users here.'):filter==='invited'?(total===1?'1 person':total+' people')+' approved, waiting for the first login':count(total,'user')+(stopped?` with no recorded use in the last ${stopped} days`:'')}</p>
   {filter==='invited'?
    <ul className={'ad-list ad-accounts ad-invited'+(loading?' ad-loading':'')}>{waiting.map(row=><li key={row.inviteId}>
     <div className="ad-who"><b>{row.name}</b><span title={row.email}>{row.email}</span></div>
     <small className="ad-dates">approved {day(row.approvedAt)}</small>
     <div className="ad-actions"><CopyInviteV2 id={row.inviteId} email={row.email} onShow={item=>{setError('');setMessage(item);}} onRefused={(text,changed)=>{setError(text);if(changed)load();}}/><button type="button" className="ad-decline" disabled={busy===row.email} onClick={()=>void access(row.email,'revoke')}>Revoke</button></div>
    </li>)}</ul>:
    <ul className={'ad-list ad-accounts'+(loading?' ad-loading':'')}>{page?.users.map(row=><li key={row.userId}>
     <div className="ad-who"><div><b><a className="ad-cover" href={userHref(row.userId)} onClick={()=>onOpen(row.userId)}>{nameOf(row)}</a></b>{(row.admin||row.status==='revoked')&&<span className={'ad-badge ad-'+(row.admin?'admin':row.status)}>{row.admin?'Admin':label(row.status)}</span>}</div><span title={row.email}>{row.email}</span></div>
     <small className="ad-counts">{line(count(row.beats,'beat'),count(row.packs,'pack'),count(row.sends,'share link'),count(row.opens,'open'),row.usedBytes!==undefined&&size(row.usedBytes)+' used')}</small>
     <small className="ad-dates">{line('since '+day(row.createdAt),row.lastActiveAt!==undefined&&(row.lastActiveAt?'last use '+ago(row.lastActiveAt):'no recorded use'))}</small>
     <InviteLimitV2 user={row} onSaved={invites=>patch(row.userId,{invites})}/>
     <div className="ad-actions">{!row.admin&&(row.status==='active'?
      <button type="button" className="ad-decline" disabled={busy===row.email} onClick={()=>void access(row.email,'revoke',row.userId)}>Revoke</button>:
      <button type="button" className="ad-approve" disabled={busy===row.email} onClick={()=>void access(row.email,'restore',row.userId)}>Restore</button>)}</div>
    </li>)}</ul>}
   {filter!=='invited'&&page?.next&&<button type="button" className="ad-more" disabled={loading} onClick={()=>load(page.next)}>{loading?'Loading…':'Show more'}</button>}
  </div>}
 </section>;
}
