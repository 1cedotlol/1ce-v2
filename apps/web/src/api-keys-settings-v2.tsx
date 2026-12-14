import React,{useEffect,useRef,useState} from 'react';
import {ArrowLeft,Check,Copy,KeyRound,Trash2} from 'lucide-react';
import {ApiError,apiBase,apiFetch} from './api-client-v2';
import './api-keys-settings-v2.css';

// Settings > API keys (T163): personal keys that let the account's own scripts
// and apps use 1CE. A key is Read only or Read & write. The API sends a new key
// once and keeps only its hash; keys are made and deleted here, never with a key.
export type ApiKeyScopeV2='read'|'read_write';
export type ApiKeyV2={id:number;name:string;scope:ApiKeyScopeV2;hint:string;createdAt:string;lastUsedAt:string|null};
type ApiKeysV2={keys:ApiKeyV2[];limit:number};

const KEYS='/api/account/api-keys';
const ACCESS:Array<{scope:ApiKeyScopeV2;label:string;detail:string}>=[
 {scope:'read',label:'Read only',detail:'View your library, profile, shares and notifications.'},
 {scope:'read_write',label:'Read & write',detail:'Also upload, edit, organize, share and delete.'}
];
export const apiKeyAccessLabelV2=(scope:ApiKeyScopeV2)=>scope==='read_write'?'Read & write':'Read only';
const dateLabel=(value:string)=>{const date=new Date(value);return Number.isFinite(date.getTime())?date.toLocaleDateString('en-US',{month:'short',day:'2-digit',year:'numeric'}):'';};
const message=(caught:unknown,fallback:string)=>caught instanceof Error&&caught.message?caught.message:fallback;

export default function ApiKeysSettingsV2({onBack}:{onBack:()=>void}){
 const [data,setData]=useState<ApiKeysV2|null>(null);
 const [error,setError]=useState('');
 const [name,setName]=useState('');
 const [scope,setScope]=useState<ApiKeyScopeV2>('read');
 const [creating,setCreating]=useState(false);
 const [created,setCreated]=useState<{key:string;name:string}|null>(null);
 const [copied,setCopied]=useState(false);
 const [confirming,setConfirming]=useState<number|null>(null);
 const [deleting,setDeleting]=useState<number|null>(null);
 const nameInput=useRef<HTMLInputElement>(null);
 const copyButton=useRef<HTMLButtonElement>(null);
 useEffect(()=>{
  const controller=new AbortController();
  apiFetch<ApiKeysV2>(KEYS,{cache:'no-store',signal:controller.signal,error:'Unable to load your API keys.'})
   .then(body=>setData({keys:Array.isArray(body.keys)?body.keys:[],limit:Number(body.limit)||10}))
   .catch(caught=>{if(!controller.signal.aborted)setError(message(caught,'Unable to load your API keys.'));});
  return()=>controller.abort();
 },[]);
 useEffect(()=>{if(created)copyButton.current?.focus();},[created]);
 const full=!!data&&data.keys.length>=data.limit;
 const drop=(id:number)=>setData(current=>current&&{...current,keys:current.keys.filter(key=>key.id!==id)});
 async function create(event:React.FormEvent<HTMLFormElement>){
  event.preventDefault();
  if(creating||!data||full)return;
  const trimmed=name.trim();
  if(!trimmed){setError('Give the key a name.');nameInput.current?.focus();return;}
  setCreating(true);setError('');
  try{
   const body=await apiFetch<{key:string;apiKey:ApiKeyV2}>(KEYS,{method:'POST',json:{name:trimmed,scope},error:'Unable to create the key.'});
   setData(current=>current&&{...current,keys:[body.apiKey,...current.keys]});
   setCreated({key:body.key,name:body.apiKey.name});setCopied(false);setName('');setConfirming(null);
  }catch(caught){setError(message(caught,'Unable to create the key.'));}
  finally{setCreating(false);}
 }
 async function copy(){
  if(!created)return;
  try{await navigator.clipboard.writeText(created.key);setCopied(true);}
  catch{setError('Copy is blocked in this browser. Select the key and copy it by hand.');}
 }
 async function remove(id:number){
  if(deleting!==null)return;
  setDeleting(id);setError('');
  try{await apiFetch(KEYS+'/'+id,{method:'DELETE',error:'Unable to delete the key.'});drop(id);setConfirming(null);}
  catch(caught){
   // Already gone (deleted in another tab): just take it off the list.
   if(caught instanceof ApiError&&caught.status===404){drop(id);setConfirming(null);}
   else setError(message(caught,'Unable to delete the key.'));
  }
  finally{setDeleting(null);}
 }
 const base=(apiBase||'https://your-1ce-api').replace(/\/+$/,'');
 return <section className="onece-account-card onece-api-keys" aria-label="API keys">
  <header className="onece-trash-heading">
   <button type="button" onClick={onBack} className="onece-trash-back" aria-label="Back to Settings"><ArrowLeft size={17}/></button>
   <div><h2><KeyRound size={16} aria-hidden="true"/> API keys</h2><p>Let your own scripts and apps use your 1CE account.</p></div>
  </header>
  {error&&<p className="onece-account-error onece-api-keys-error" role="alert">{error}</p>}
  {created&&<div className="onece-api-keys-new" aria-label="New API key">
   <h3>{created.name} is ready</h3>
   <p>Copy your key now. You won't see it again.</p>
   <code className="onece-api-keys-secret">{created.key}</code>
   <div className="onece-api-keys-actions">
    <button ref={copyButton} type="button" className="onece-api-keys-button is-primary" onClick={()=>void copy()}>{copied?<Check size={15} aria-hidden="true"/>:<Copy size={15} aria-hidden="true"/>} {copied?'Copied':'Copy key'}</button>
    <button type="button" className="onece-api-keys-button" onClick={()=>{setCreated(null);setCopied(false);}}>Done</button>
   </div>
  </div>}
  {!data&&!error&&<p className="onece-api-keys-muted" role="status">Loading your API keys…</p>}
  {data&&<>
   {!created&&(full
    ?<p className="onece-api-keys-muted">You have {data.limit} keys, the most an account can have. Delete one to create another.</p>
    :<form className="onece-api-keys-form" aria-label="Create an API key" onSubmit={event=>void create(event)}>
     <label className="onece-api-keys-field">Name
      <input ref={nameInput} value={name} maxLength={60} placeholder="e.g. Upload script" autoComplete="off" spellCheck={false} disabled={creating} onChange={event=>setName(event.target.value)}/>
     </label>
     <fieldset className="onece-api-keys-scopes" disabled={creating}>
      <legend>Access</legend>
      {ACCESS.map(option=><label key={option.scope} className={'onece-api-keys-scope'+(scope===option.scope?' is-selected':'')}>
       <input type="radio" name="api-key-access" value={option.scope} checked={scope===option.scope} onChange={()=>setScope(option.scope)}/>
       <span><strong>{option.label}</strong><small>{option.detail}</small></span>
      </label>)}
     </fieldset>
     <button type="submit" className="onece-api-keys-button is-primary" disabled={creating}>{creating?'Creating…':'Create key'}</button>
    </form>)}
   <h3 className="onece-api-keys-title">Your keys <span>{data.keys.length} of {data.limit}</span></h3>
   {data.keys.length?<ul className="onece-api-keys-list">{data.keys.map(key=><li key={key.id}>
    <div className="onece-api-keys-row">
     <div>
      <strong>{key.name}</strong>
      <small>{apiKeyAccessLabelV2(key.scope)} · <code>1ce_…{key.hint}</code></small>
      <small>Created {dateLabel(key.createdAt)} · {key.lastUsedAt?'Last used '+dateLabel(key.lastUsedAt):'Never used'}</small>
     </div>
     {confirming!==key.id&&<button type="button" className="onece-api-keys-delete" aria-label={'Delete '+key.name} title="Delete key" onClick={()=>{setConfirming(key.id);setError('');}}><Trash2 size={14} aria-hidden="true"/></button>}
    </div>
    {confirming===key.id&&<div className="onece-api-keys-confirm">
     <p>Delete this key? Anything that uses it stops working right away.</p>
     <div className="onece-api-keys-actions">
      <button type="button" className="onece-api-keys-button" disabled={deleting===key.id} onClick={()=>setConfirming(null)}>Cancel</button>
      <button type="button" className="onece-api-keys-button is-danger" disabled={deleting===key.id} onClick={()=>void remove(key.id)}>{deleting===key.id?'Deleting…':'Delete key'}</button>
     </div>
    </div>}
   </li>)}</ul>:<p className="onece-api-keys-muted">No keys yet.</p>}
   <h3 className="onece-api-keys-title">How to use</h3>
   <p className="onece-api-keys-muted">Send the key in the Authorization header:</p>
   <pre className="onece-api-keys-code"><code>{'curl '+base+'/auth/me \\\n  -H "Authorization: Bearer YOUR_KEY"'}</code></pre>
   <p className="onece-api-keys-muted">Your library is at <code>/api/library/files/items</code>. Keys can't sign in, manage keys or publish posts. Keep them secret, like a password.</p>
  </>}
 </section>;
}
