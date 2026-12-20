import {useEffect,useState} from 'react';
import {ArrowLeft,LogOut,Monitor} from 'lucide-react';
import {ApiError,apiFetch} from './api-client-v2';
// The list, row and confirm styles are shared with Settings > API keys.
import './api-keys-settings-v2.css';

// Settings > Desktop devices (T165): the computers signed in to 1CE Desktop with
// this account. Signing one out ends its session at once; 1CE Desktop there must
// sign in again. Managed here only, with the web session.
export type DesktopDeviceV2={id:string;deviceName:string;createdAt:string;lastUsedAt:string;expiresAt:string};

const SESSIONS='/api/account/desktop-sessions';
const dateLabel=(value:string)=>{const date=new Date(value);return Number.isFinite(date.getTime())?date.toLocaleDateString('en-US',{month:'short',day:'2-digit',year:'numeric'}):'';};
const message=(caught:unknown,fallback:string)=>caught instanceof Error&&caught.message?caught.message:fallback;

export default function DesktopDevicesSettingsV2({onBack}:{onBack:()=>void}){
 const [devices,setDevices]=useState<DesktopDeviceV2[]|null>(null);
 const [error,setError]=useState('');
 const [confirming,setConfirming]=useState<string|null>(null);
 const [removing,setRemoving]=useState<string|null>(null);
 useEffect(()=>{
  const controller=new AbortController();
  apiFetch<{sessions:DesktopDeviceV2[]}>(SESSIONS,{cache:'no-store',signal:controller.signal,error:'Unable to load your devices.'})
   .then(body=>setDevices(Array.isArray(body.sessions)?body.sessions:[]))
   .catch(caught=>{if(!controller.signal.aborted)setError(message(caught,'Unable to load your devices.'));});
  return()=>controller.abort();
 },[]);
 const drop=(id:string)=>setDevices(current=>current&&current.filter(device=>device.id!==id));
 async function signOut(id:string){
  if(removing!==null)return;
  setRemoving(id);setError('');
  try{await apiFetch(SESSIONS+'/'+encodeURIComponent(id),{method:'DELETE',error:'Unable to sign out the device.'});drop(id);setConfirming(null);}
  catch(caught){
   // Already signed out (elsewhere, or its session ended): just take it off the list.
   if(caught instanceof ApiError&&caught.status===404){drop(id);setConfirming(null);}
   else setError(message(caught,'Unable to sign out the device.'));
  }
  finally{setRemoving(null);}
 }
 return <section className="onece-account-card onece-api-keys" aria-label="Desktop devices">
  <header className="onece-trash-heading">
   <button type="button" onClick={onBack} className="onece-trash-back" aria-label="Back to Settings"><ArrowLeft size={17}/></button>
   <div><h2><Monitor size={16} aria-hidden="true"/> Desktop devices</h2><p>Computers signed in to 1CE Desktop with your account.</p></div>
  </header>
  {error&&<p className="onece-account-error onece-api-keys-error" role="alert">{error}</p>}
  {!devices&&!error&&<p className="onece-api-keys-muted" role="status">Loading your devices…</p>}
  {devices&&(devices.length?<ul className="onece-api-keys-list">{devices.map(device=><li key={device.id}>
   <div className="onece-api-keys-row">
    <div>
     <strong>{device.deviceName}</strong>
     <small>Signed in {dateLabel(device.createdAt)} · Last used {dateLabel(device.lastUsedAt)}</small>
    </div>
    {confirming!==device.id&&<button type="button" className="onece-api-keys-delete" aria-label={'Sign out '+device.deviceName} title="Sign out" onClick={()=>{setConfirming(device.id);setError('');}}><LogOut size={14} aria-hidden="true"/></button>}
   </div>
   {confirming===device.id&&<div className="onece-api-keys-confirm">
    <p>Sign out this computer? 1CE Desktop on it must sign in again.</p>
    <div className="onece-api-keys-actions">
     <button type="button" className="onece-api-keys-button" disabled={removing===device.id} onClick={()=>setConfirming(null)}>Cancel</button>
     <button type="button" className="onece-api-keys-button is-danger" disabled={removing===device.id} onClick={()=>void signOut(device.id)}>{removing===device.id?'Signing out…':'Sign out'}</button>
    </div>
   </div>}
  </li>)}</ul>:<p className="onece-api-keys-muted">No computers are signed in to 1CE Desktop.</p>)}
 </section>;
}
