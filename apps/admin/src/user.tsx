import {useCallback,useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {ArrowLeft} from 'lucide-react';
import {AdminError,aborted,call,day,label,messageOf,moment} from './api';
import {Failure,Loading,Tiles,ago,count,line,number,size,userHref,usersHref,type StoppedDays} from './ui';
import {InviteLimitV2,changeAccess,nameOf,type Person,type User,type UserChange} from './users';

// One account: GET /api/admin/users/:id, and /:id/<list> for the next pages (docs/admin-api.md).
// A null total was not counted.
type Page<T>={total:number|null;next:string|null;items:T[]};
type Lists={
 activity:{type:string;at:string;title:string|null;kind:'beat'|'pack'|null;projectId:string|null};
 beats:{id:string;title:string;type:'beat'|'song';createdAt:string;fromPortal:boolean;audioBytes:number|null;stemsBytes:number|null};
 packs:{id:string;title:string;createdAt:string;fromPortal:boolean;beats:number};
 links:{kind:'beat'|'pack';projectId:string;title:string|null;links:number;lastLinkAt:string;active:boolean;opens:number};
 invited:{name:string;invitedAt:string|null;status:string;joined:boolean;userId:number|null}};
type ListName=keyof Lists;
type LastUse={at:string|null;webSignIn:string|null;desktop:string|null;apiKey:string|null;connectedApp:string|null;action:string|null};
type Detail={user:User;invitedBy:Person|null;lastUse:LastUse;
 storage:{usedBytes:number|null;quotaBytes:number|null;files:number|null;publicMp3Bytes:number|null};
 totals:{sharedProjects:number;plays:number;downloads:number;comments:number;posts:number;invited:number;trash:{beats:number;packs:number}}}
 &{[name in ListName]:Page<Lists[name]>};

// 1CE stores sign-ins, not visits: each date says what it really is.
const uses:Array<[Exclude<keyof LastUse,'at'>,string]>=[['webSignIn','Last sign-in on the site'],['desktop','1CE Desktop open and connected'],['action','Last beat, pack, link or post'],['connectedApp','Connected app'],['apiKey','API key']];
const actions:Record<string,string>={web_sign_in:'Signed in on the site',desktop_sign_in:'Signed in on 1CE Desktop',beat_added:'Added a beat',pack_created:'Created a pack',link_created:'Created a share link',post_created:'Created a post',app_used:'Used a connected app'};
const empty:Record<ListName,string>={activity:'No recorded activity.',beats:'No beats.',packs:'No packs.',links:'No shared projects.',invited:'Has not invited anyone.'};

const Row=({title,note,at,children}:{title:ReactNode;note?:string;at:string|null;children?:ReactNode})=><li>
 <div className="ad-who"><div><b>{title}</b>{children}</div>{note&&<small>{note}</small>}</div>
 {at&&<time dateTime={at} title={moment(at)}>{day(at)}</time>}</li>;
const rows:{[name in ListName]:(item:Lists[name],key:number)=>ReactNode}={
 activity:(item,key)=><li key={key}><div className="ad-who"><div><b>{actions[item.type]??item.type}</b></div>{item.title&&<small>{item.title}</small>}</div><time dateTime={item.at} title={moment(item.at)}>{ago(item.at)}</time></li>,
 beats:item=><Row key={item.id} title={item.title} at={item.createdAt} note={line(label(item.type),item.audioBytes!=null&&size(item.audioBytes)+' audio',Boolean(item.stemsBytes)&&size(item.stemsBytes)+' stems',item.fromPortal&&'sent by someone through an upload link')}/>,
 packs:item=><Row key={item.id} title={item.title} at={item.createdAt} note={line(count(item.beats,'beat'),item.fromPortal&&'sent by someone through an upload link')}/>,
 links:item=><Row key={item.kind+item.projectId} title={item.title??'Deleted project'} at={item.lastLinkAt} note={line(label(item.kind),count(item.links,'link'),count(item.opens,'open'))}>{!item.active&&<span className="ad-badge">Links off</span>}</Row>,
 invited:(item,key)=><Row key={key} title={item.userId?<a className="ad-cover" href={userHref(item.userId)}>{item.name}</a>:item.name} at={item.invitedAt} note={item.joined?'Joined':'Not signed in yet'}><span className={'ad-badge ad-'+item.status}>{label(item.status)}</span></Row>};

function ListV2<N extends ListName>({name,page,userId,onMore}:{name:N;page:Page<Lists[N]>;userId:number;onMore:(page:Page<Lists[N]>)=>void}){
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState('');
 const running=useRef<AbortController|null>(null);
 useEffect(()=>()=>running.current?.abort(),[]);
 async function more(){
  const controller=new AbortController();running.current=controller;
  setLoading(true);setError('');
  try{
   const data=await call<Page<Lists[N]>>(`/api/admin/users/${userId}/${name}?`+new URLSearchParams({limit:'50',before:page.next!}),{signal:controller.signal});
   onMore({total:data.total,next:data.next,items:[...page.items,...data.items]});
  }catch(caught){if(!aborted(caught)&&!controller.signal.aborted)setError(messageOf(caught));}
  finally{if(!controller.signal.aborted)setLoading(false);}
 }
 if(!page.items.length)return <p className="ad-empty">{empty[name]}</p>;
 return <><ul className="ad-list ad-things">{page.items.map(rows[name])}</ul>
  {error?<Failure text={error} onRetry={()=>void more()}/>:page.next&&<button type="button" className="ad-more" disabled={loading} onClick={()=>void more()}>{loading?'Loading…':'Show more'}</button>}</>;
}

export function UserV2({userId,stopped,onChange}:{userId:number;stopped:StoppedDays|null;onChange:(change:UserChange)=>void}){
 const [detail,setDetail]=useState<Detail|null>(null);
 const [open,setOpen]=useState<ListName>('activity');
 const [busy,setBusy]=useState(false);
 const [failed,setFailed]=useState('');
 const [missing,setMissing]=useState(false);
 const [error,setError]=useState('');
 const running=useRef<AbortController|null>(null);
 const title=useRef<HTMLHeadingElement>(null),held=useRef(false);
 const load=useCallback(()=>{
  running.current?.abort();const controller=new AbortController();running.current=controller;setFailed('');
  call<Detail>('/api/admin/users/'+userId,{signal:controller.signal}).then(data=>{if(controller.signal.aborted)return;held.current=document.activeElement===title.current;setDetail(data);}).catch(caught=>{
   if(aborted(caught)||controller.signal.aborted)return;
   if(caught instanceof AdminError&&caught.code==='account_not_found')setMissing(true);else setFailed(messageOf(caught));
  });
 },[userId]);
 useEffect(()=>{load();return()=>running.current?.abort();},[load]);
 // The title is drawn again with the account: whoever was on it stays on it.
 const loaded=detail!==null;
 useLayoutEffect(()=>{if(loaded&&held.current)title.current?.focus({preventScroll:true});},[loaded]);
 const patch=(change:UserChange['change'])=>{setDetail(current=>current&&{...current,user:{...current.user,...change}});onChange({userId,change});};
 async function access(user:User,action:'revoke'|'restore'){
  setBusy(true);setError('');
  // The button changes name under the finger, so the focus goes to the title.
  try{if(await changeAccess(user.email,action)){patch({status:action==='revoke'?'revoked':'active',revokedAt:null});title.current?.focus();}}
  catch(caught){setError(messageOf(caught));}
  finally{setBusy(false);}
 }
 const back=<a className="ad-crumb" href={usersHref(stopped)}><ArrowLeft size={15} aria-hidden="true"/>Users</a>;
 if(!detail)return <section aria-label="User" aria-busy={!failed&&!missing}>{back}<h1 tabIndex={-1} ref={title}>{missing?'This account does not exist':'User '+userId}</h1>
  {missing?<p className="ad-hint">It may have been deleted.</p>:failed?<Failure text={failed} onRetry={load}/>:<Loading/>}</section>;
 const {user,invitedBy,lastUse,storage,totals}=detail;
 const lists:Array<[ListName,string]>=[['activity','Activity'],['beats','Beats'],['packs','Packs'],['links','Links'],['invited','Invites']];
 const trash=(amount:number)=>amount>0&&number(amount)+' more in the trash';
 const list=<N extends ListName,>(name:N)=><ListV2 key={name} name={name} page={detail[name] as Page<Lists[N]>} userId={userId} onMore={page=>setDetail(current=>current&&{...current,[name]:page})}/>;
 return <section aria-label="User">
  {back}
  <div className="ad-card ad-person">
   <div className="ad-who"><div><h1 tabIndex={-1} ref={title}>{nameOf(user)}</h1><span className={'ad-badge ad-'+(user.admin?'admin':user.status)}>{user.admin?'Admin':label(user.status)}</span></div>
    <span>{line(user.username&&user.name,user.email)}</span>
    <span>{line('User '+user.userId,'since '+day(user.createdAt),user.revokedAt&&'revoked '+day(user.revokedAt))}{invitedBy&&<> · invited by <a href={userHref(invitedBy.userId)}>{nameOf(invitedBy)}</a></>}</span></div>
   <div className="ad-person-actions"><InviteLimitV2 user={user} onSaved={invites=>patch({invites})}/>
    {!user.admin&&<div className="ad-actions">{user.status==='active'?
     <button type="button" className="ad-decline" disabled={busy} onClick={()=>void access(user,'revoke')}>Revoke access</button>:
     <button type="button" className="ad-approve" disabled={busy} onClick={()=>void access(user,'restore')}>Restore access</button>}</div>}</div>
  </div>
  {error&&<p className="ad-error" role="alert">{error}</p>}
  <Tiles items={[
   {title:'Last recorded use',value:ago(lastUse.at),note:lastUse.at?moment(lastUse.at):'Nothing recorded'},
   {title:'Storage used',value:size(storage.usedBytes),note:line(storage.quotaBytes!=null&&'of '+size(storage.quotaBytes),storage.files!=null&&count(storage.files,'file'),Boolean(storage.publicMp3Bytes)&&'plus '+size(storage.publicMp3Bytes)+' of MP3 copies')},
   {title:'Beats',value:number(user.beats),note:trash(totals.trash.beats)},
   {title:'Packs',value:number(user.packs),note:trash(totals.trash.packs)},
   {title:'Share links',value:number(user.sends),note:'on '+count(totals.sharedProjects,'project')},
   {title:'Link opens',value:number(user.opens),note:line(count(totals.plays,'play'),count(totals.downloads,'download'),count(totals.comments,'comment'))}]}/>
  <div className="ad-columns">
   <div className="ad-card"><div className="ad-filters" role="group" aria-label="Show">{lists.map(([name,text])=><button type="button" key={name} aria-pressed={open===name} onClick={()=>setOpen(name)}>{text}{detail[name].total!==null&&<span>{number(detail[name].total)}</span>}</button>)}</div>{list(open)}</div>
   <div className="ad-card"><h2>Last use</h2><dl className="ad-uses">{uses.map(([id,text])=><div key={id}><dt>{text}</dt><dd title={moment(lastUse[id])}>{ago(lastUse[id])}</dd></div>)}</dl><p className="ad-hint">Only recorded dates. 1CE does not record visits to the site.</p></div>
  </div>
 </section>;
}
