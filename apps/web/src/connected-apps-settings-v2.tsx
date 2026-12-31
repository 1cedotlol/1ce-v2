import {useEffect,useState} from 'react';
import {ArrowLeft,Check,Copy,Plug,Unplug} from 'lucide-react';
import {ApiError,apiBase,apiFetch} from './api-client-v2';
// The list, row and confirm styles are shared with Settings > API keys.
import './api-keys-settings-v2.css';
// The switch is the one of the Share panel.
import './share-panel-v2.css';

// Settings > Connected apps (T168): AI apps (Claude, ChatGPT, Muse) connected to this
// library over MCP, what they changed recently, and how to connect one.
// Disconnecting ends the app's access at once. Managed here only, with the web session.
export type ConnectedAppV2={id:string;appName:string;scope:'read'|'read_write';
 /** T229: create share links and get MP3s. Only with read_write; off until the owner turns it on. */
 share?:boolean;createdAt:string;lastUsedAt:string};
export type ConnectedAppActivityV2={id:string;appName:string;tool:string;summary:string;itemCount:number;createdAt:string};

const CONNECTIONS='/api/account/mcp-connections';
const dateLabel=(value:string)=>{const date=new Date(value);return Number.isFinite(date.getTime())?date.toLocaleDateString('en-US',{month:'short',day:'2-digit',year:'numeric'}):'';};
const timeLabel=(value:string)=>{const date=new Date(value);return Number.isFinite(date.getTime())?date.toLocaleString('en-US',{month:'short',day:'2-digit',hour:'numeric',minute:'2-digit'}):'';};
const message=(caught:unknown,fallback:string)=>caught instanceof Error&&caught.message?caught.message:fallback;
const permission=(scope:ConnectedAppV2['scope'])=>scope==='read_write'?'Read and organize':'Read only';

export default function ConnectedAppsSettingsV2({onBack}:{onBack:()=>void}){
 const [apps,setApps]=useState<ConnectedAppV2[]|null>(null);
 const [activity,setActivity]=useState<ConnectedAppActivityV2[]>([]);
 const [error,setError]=useState('');
 const [confirming,setConfirming]=useState<string|null>(null);
 const [removing,setRemoving]=useState<string|null>(null);
 const [saving,setSaving]=useState<string|null>(null);
 const [copied,setCopied]=useState(false);
 // The API names the address (its public MCP domain); until it answers, the API host is the fallback.
 const [serverUrl,setServerUrl]=useState(apiBase.replace(/\/+$/,'')+'/mcp');
 async function load(signal?:AbortSignal){
  const body=await apiFetch<{serverUrl?:string;connections:ConnectedAppV2[];activity:ConnectedAppActivityV2[]}>(CONNECTIONS,{cache:'no-store',signal,error:'Unable to load your connected apps.'});
  if(signal?.aborted)return;
  if(typeof body.serverUrl==='string'&&/^https?:\/\/[^\s]+\/mcp$/.test(body.serverUrl))setServerUrl(body.serverUrl);
  setApps(Array.isArray(body.connections)?body.connections:[]);
  setActivity(Array.isArray(body.activity)?body.activity:[]);
 }
 useEffect(()=>{
  const controller=new AbortController();
  load(controller.signal).catch(caught=>{if(!controller.signal.aborted)setError(message(caught,'Unable to load your connected apps.'));});
  return()=>controller.abort();
 },[]);
 async function disconnect(id:string){
  if(removing!==null)return;
  setRemoving(id);setError('');
  try{await apiFetch(CONNECTIONS+'/'+encodeURIComponent(id),{method:'DELETE',error:'Unable to disconnect the app.'});}
  catch(caught){
   // Already disconnected (elsewhere, or the app signed out): it just leaves the list.
   if(!(caught instanceof ApiError&&caught.status===404)){setError(message(caught,'Unable to disconnect the app.'));setRemoving(null);return;}
  }
  setApps(current=>current&&current.filter(app=>app.id!==id));setConfirming(null);setRemoving(null);
  await load().catch(()=>undefined);
 }
 async function changeShare(id:string,share:boolean){
  if(saving!==null)return;
  setSaving(id);setError('');
  try{
   const {connection}=await apiFetch<{connection:ConnectedAppV2}>(CONNECTIONS+'/'+encodeURIComponent(id),{method:'PATCH',json:{share},error:'Unable to change the permission.'});
   setApps(current=>current&&current.map(app=>app.id===id?{...app,scope:connection.scope,share:connection.share}:app));
  }catch(caught){
   // Disconnected elsewhere: it just leaves the list.
   if(caught instanceof ApiError&&caught.status===404)setApps(current=>current&&current.filter(app=>app.id!==id));
   else setError(message(caught,'Unable to change the permission.'));
  }finally{setSaving(null);}
 }
 async function copyUrl(){
  try{await navigator.clipboard.writeText(serverUrl);setCopied(true);window.setTimeout(()=>setCopied(false),2000);}
  catch{setError('Unable to copy. Select the address and copy it.');}
 }
 return <section className="onece-account-card onece-api-keys" aria-label="Connected apps">
  <header className="onece-trash-heading">
   <button type="button" onClick={onBack} className="onece-trash-back" aria-label="Back to Settings"><ArrowLeft size={17}/></button>
   <div><h2><Plug size={16} aria-hidden="true"/> Connected apps</h2><p>AI apps like Claude, ChatGPT and Muse that can use your library.</p></div>
  </header>
  {error&&<p className="onece-account-error onece-api-keys-error" role="alert">{error}</p>}
  {!apps&&!error&&<p className="onece-api-keys-muted" role="status">Loading your connected apps…</p>}
  {apps&&(apps.length?<ul className="onece-api-keys-list" aria-label="Apps">{apps.map(app=><li key={app.id}>
   <div className="onece-api-keys-row">
    <div>
     <strong>{app.appName}</strong>
     <small>{permission(app.scope)} · Connected {dateLabel(app.createdAt)} · Last used {dateLabel(app.lastUsedAt)}</small>
    </div>
    {confirming!==app.id&&<button type="button" className="onece-api-keys-delete" aria-label={'Disconnect '+app.appName} title="Disconnect" onClick={()=>{setConfirming(app.id);setError('');}}><Unplug size={14} aria-hidden="true"/></button>}
   </div>
   {app.scope==='read_write'&&typeof app.share==='boolean'&&<div className="v2-share-opt onece-connected-apps-share">
    <div><b>Share and download</b><small>Create share links and get the MP3 of your beats.</small></div>
    <button type="button" role="switch" aria-checked={app.share} aria-label={'Share and download for '+app.appName} className={'v2-share-switch'+(app.share?' is-on':'')} disabled={saving!==null||removing===app.id} onClick={()=>void changeShare(app.id,!app.share)}><span/></button>
   </div>}
   {confirming===app.id&&<div className="onece-api-keys-confirm">
    <p>Disconnect {app.appName}? It loses access to your library at once.</p>
    <div className="onece-api-keys-actions">
     <button type="button" className="onece-api-keys-button" disabled={removing===app.id} onClick={()=>setConfirming(null)}>Cancel</button>
     <button type="button" className="onece-api-keys-button is-danger" disabled={removing===app.id} onClick={()=>void disconnect(app.id)}>{removing===app.id?'Disconnecting…':'Disconnect'}</button>
    </div>
   </div>}
  </li>)}</ul>:<p className="onece-api-keys-muted">No apps are connected to your library.</p>)}
  <h3 className="onece-api-keys-title">How to connect</h3>
  <p className="onece-api-keys-muted">Add 1CE as a custom connector with this address, then sign in to 1CE and choose a permission.</p>
  <div className="onece-api-keys-actions onece-connected-apps-url">
   <code className="onece-api-keys-secret">{serverUrl}</code>
   <button type="button" className="onece-api-keys-button" onClick={()=>void copyUrl()}>{copied?<><Check size={13} aria-hidden="true"/> Copied</>:<><Copy size={13} aria-hidden="true"/> Copy</>}</button>
  </div>
  <ul className="onece-api-keys-muted onece-connected-apps-steps">
   <li><strong>Claude:</strong> Settings › Connectors › Add custom connector.</li>
   <li><strong>ChatGPT:</strong> Settings › Apps &amp; Connectors › Create (needs Developer mode).</li>
   <li><strong>Muse:</strong> Ask in the chat for a custom connector with this address, then press Connect.</li>
   <li>Apps can't publish, delete or empty Trash.</li>
  </ul>
  {apps&&<>
   <h3 className="onece-api-keys-title">Recent activity</h3>
   {activity.length?<ul className="onece-api-keys-list" aria-label="Recent activity">{activity.map(entry=><li key={entry.id}>
    <div className="onece-api-keys-row"><div>
     <strong>{entry.appName} · {entry.summary}</strong>
     <small>{timeLabel(entry.createdAt)}</small>
    </div></div>
   </li>)}</ul>:<p className="onece-api-keys-muted">Nothing yet. Changes made by connected apps show up here.</p>}
  </>}
 </section>;
}
