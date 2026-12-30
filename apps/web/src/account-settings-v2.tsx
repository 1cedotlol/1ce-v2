import React,{useEffect,useRef,useState} from 'react';
import {profilePictureV2} from './profile-picture-v2';
import {isAccountUserV2,type AccountUserV2} from './account-identity-v2';
import './account-settings-v2.css';
import {notifyV2DataChanged} from './data-refresh-v2';
import TrashSettingsV2 from './trash-settings-v2';
import {ArrowUpRight,ChevronRight,LogOut,ShieldCheck,Trash2,UserRound,Palette,LayoutDashboard,Ticket,KeyRound,Monitor,Plug} from 'lucide-react';
import {themeByIdV2,type ThemeIdV2} from './theme-v2';
import CustomizeSettingsV2 from './customize-settings-v2';
import InvitesSettingsV2 from './invites-settings-v2';
import ApiKeysSettingsV2 from './api-keys-settings-v2';
import DesktopDevicesSettingsV2 from './desktop-devices-settings-v2';
import ConnectedAppsSettingsV2 from './connected-apps-settings-v2';
import {apiBase,apiFetch,type ApiInit} from './api-client-v2';

async function request(path:string,options:ApiInit):Promise<AccountUserV2>{
 const data=await apiFetch(path,{...options,cache:'no-store',error:'Unable to save your account changes.'});
 if(!isAccountUserV2(data.user))throw new Error('Account update was not confirmed.');
 return data.user;
}
function isValidUsername(value:string){
 return /^[a-z0-9][a-z0-9._]{1,22}[a-z0-9]$/.test(value)&&!value.includes('..')&&!/^[0-9]+$/.test(value);
}
type SettingsPanelV2='list'|'trash'|'invites'|'api-keys'|'desktop-devices'|'connected-apps'|'customize';
export default function AccountSettingsV2({user,onUserChange,onViewProfile,onOpenDashboard,onLogout,theme,themeSaving,themeError,onThemeChange,onThemePreview,onThemePreviewEnd}:{user:AccountUserV2;onUserChange:(user:AccountUserV2)=>void;onViewProfile:()=>void;onOpenDashboard?:()=>void;onLogout:()=>Promise<void>;theme:ThemeIdV2;themeSaving:boolean;themeError:string;onThemeChange:(theme:ThemeIdV2)=>Promise<void>;onThemePreview:(theme:ThemeIdV2)=>void;onThemePreviewEnd:()=>void}){
 const [editing,setEditing]=useState(false);
 // Trash, Invites, API keys, Desktop devices, Connected apps and Customize open as pages inside Settings (Customize uses the full width).
 const [panel,setPanel]=useState<SettingsPanelV2>('list');
 useEffect(()=>{
  const params=new URLSearchParams(window.location.search);
  if(params.get('edit')==='profile')setEditing(true);
  const section=params.get('section');
  if(section==='customize'||section==='invites'||section==='api-keys'||section==='desktop-devices'||section==='connected-apps')setPanel(section);
 },[]);
 const [draft,setDraft]=useState(user.username||'');
 const [file,setFile]=useState<File|null>(null);
 const [removePhoto,setRemovePhoto]=useState(false);
 const [preview,setPreview]=useState('');
 const [error,setError]=useState('');
 const [saving,setSaving]=useState(false);
 const [loggingOut,setLoggingOut]=useState(false);
 const input=useRef<HTMLInputElement>(null);
 const fileInput=useRef<HTMLInputElement>(null);
 const busy=useRef(false);
 useEffect(()=>setDraft(user.username||''),[user.id,user.username]);
 useEffect(()=>{
  if(!file){setPreview('');return;}
  const url=URL.createObjectURL(file);setPreview(url);
  return()=>URL.revokeObjectURL(url);
 },[file]);
 useEffect(()=>{if(editing)input.current?.focus()},[editing]);
 const photo=editing&&preview?preview:editing&&removePhoto?(user.picture||''):profilePictureV2(user);
 function begin(){setDraft(user.username||'');setFile(null);setRemovePhoto(false);setError('');setEditing(true);}
 function cancel(){if(busy.current)return;setEditing(false);setDraft(user.username||'');setFile(null);setRemovePhoto(false);setError('');}
 function choosePhoto(event:React.ChangeEvent<HTMLInputElement>){
  const candidate=event.target.files?.[0];event.target.value='';
  if(!candidate)return;
  if(!['image/jpeg','image/png','image/webp'].includes(candidate.type)){setError('Use a JPEG, PNG or WebP image.');return;}
  if(candidate.size>5*1024*1024||candidate.size===0){setError('Choose a photo smaller than 5 MB.');return;}
  setFile(candidate);setRemovePhoto(false);setError('');
 }
 async function save(event:React.FormEvent<HTMLFormElement>){
  event.preventDefault();if(busy.current)return;
  const normalized=draft.trim().replace(/^@/,'').toLowerCase();
  if(!isValidUsername(normalized)){setError('Use 3–24 characters, without spaces. Start and end with a letter or number; no repeated dots or numbers-only usernames.');input.current?.focus();return;}
  if(!apiBase){setError('API is not configured.');return;}
  busy.current=true;setSaving(true);setError('');
  let latest=user;
  let changed=false;
  try{
   if(file){
    latest=await request('/auth/me/avatar',{method:'POST',headers:{'Content-Type':file.type},body:file});
    onUserChange(latest);changed=true;setFile(null);
   }else if(removePhoto){
    latest=await request('/auth/me/avatar',{method:'DELETE'});
    onUserChange(latest);changed=true;setRemovePhoto(false);
   }
   if(normalized!==(latest.username||'')){
    latest=await request('/auth/me',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:normalized})});
    onUserChange(latest);changed=true;
   }
   setEditing(false);setDraft(latest.username||'');
  }catch(caught){setError(caught instanceof Error?caught.message:'Unable to save changes.');}
  finally{if(changed)notifyV2DataChanged(['identity'],latest.id);busy.current=false;setSaving(false);}
 }
 async function logout(){
  if(loggingOut)return;
  setLoggingOut(true);
  try{await onLogout();}catch(caught){setError(caught instanceof Error?caught.message:'Unable to log out.');setLoggingOut(false);}
 }
 if(panel==='customize')return <section className="onece-account-settings" aria-label="Account settings">
  <CustomizeSettingsV2 theme={theme} saving={themeSaving} error={themeError} onBack={()=>setPanel('list')} onChange={onThemeChange} onPreview={onThemePreview} onPreviewEnd={onThemePreviewEnd}/>
 </section>;
 return <section className="onece-account-settings" aria-label="Account settings">
  <div className="onece-account-layout">
   <aside className="onece-account-left">
    <section className="onece-account-card onece-account-user-card" aria-label="Your account">
     <div className="onece-account-avatar-wrap">
      <button type="button" className="onece-account-avatar" disabled={!editing||saving} aria-label={editing?'Change profile photo':'Profile photo'} onClick={()=>fileInput.current?.click()}>
       {photo?<img src={photo} alt="" referrerPolicy="no-referrer"/>:<span className="onece-account-avatar-initials" aria-hidden="true">{(user.username||user.name||'1CE').slice(0,2).toUpperCase()}</span>}
      </button>
      {editing&&(file||user.has_avatar)&&<button type="button" className="onece-account-avatar-remove" disabled={saving} title="Remove photo" aria-label="Remove photo" onClick={()=>{if(file)setFile(null);else setRemovePhoto(true);}}>×</button>}
      <input ref={fileInput} type="file" hidden accept="image/jpeg,image/png,image/webp" onChange={choosePhoto}/>
     </div>
     {editing?<form className="onece-account-form" onSubmit={event=>void save(event)}>
      <input ref={input} aria-label="Username" aria-invalid={!!error} value={draft} maxLength={25} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={saving} onChange={event=>setDraft(event.target.value)} onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();cancel();}}}/>
      <button type="submit" className="onece-account-confirm" disabled={saving} aria-label="Save changes" title="Save changes">{saving?'…':'✓'}</button>
      <button type="button" className="onece-account-cancel" disabled={saving} aria-label="Cancel editing" title="Cancel editing" onClick={cancel}>×</button>
     </form>:<div className="onece-account-identity">
      <h2>{user.username||'Choose username'}</h2>
      <p className="onece-account-membership-label">Your 1CE account</p>
      <button type="button" className="onece-account-edit" onClick={begin}>Edit info</button>
     </div>}
     {error&&<p className="onece-account-error" role="alert">{error}</p>}
    </section>
   </aside>
   <div className="onece-account-right">
    <section className="onece-account-card onece-account-profile-card">
     <div><h2>Profile</h2><p>Your projects, saved tracks and public links in one place.</p></div>
     <button type="button" className="onece-account-view" onClick={onViewProfile}>View <ArrowUpRight size={14} aria-hidden="true"/></button>
    </section>
    {panel==='trash'?<TrashSettingsV2 userId={user.id} onBack={()=>setPanel('list')}/>:
     panel==='invites'?<InvitesSettingsV2 onBack={()=>setPanel('list')}/>:
     panel==='api-keys'?<ApiKeysSettingsV2 onBack={()=>setPanel('list')}/>:
     panel==='desktop-devices'?<DesktopDevicesSettingsV2 onBack={()=>setPanel('list')}/>:
     panel==='connected-apps'?<ConnectedAppsSettingsV2 onBack={()=>setPanel('list')}/>:
    <>
     <section className="onece-account-card onece-account-links-card" aria-label="App">
      <h2 className="onece-account-group-heading">App</h2>
      <button type="button" className="onece-account-dashboard-link" onClick={onOpenDashboard}><span className="onece-account-option-label"><LayoutDashboard size={17} aria-hidden="true"/> Dashboard</span><ChevronRight size={16} aria-hidden="true"/></button>
      <button type="button" className="onece-account-invites-link" onClick={()=>setPanel('invites')}><span className="onece-account-option-label"><Ticket size={17} aria-hidden="true"/> Invites</span><ChevronRight size={16} aria-hidden="true"/></button>
      <button type="button" className="onece-account-customize-link" onClick={()=>setPanel('customize')}><span className="onece-account-option-label"><Palette size={17} aria-hidden="true"/> Themes</span><span className="onece-account-option-value">{themeByIdV2(theme).name}<ChevronRight size={16} aria-hidden="true"/></span></button>
      <button type="button" className="onece-account-api-keys-link" onClick={()=>setPanel('api-keys')}><span className="onece-account-option-label"><KeyRound size={17} aria-hidden="true"/> API keys</span><ChevronRight size={16} aria-hidden="true"/></button>
      <button type="button" className="onece-account-desktop-devices-link" onClick={()=>setPanel('desktop-devices')}><span className="onece-account-option-label"><Monitor size={17} aria-hidden="true"/> Desktop devices</span><ChevronRight size={16} aria-hidden="true"/></button>
      <button type="button" className="onece-account-connected-apps-link" onClick={()=>setPanel('connected-apps')}><span className="onece-account-option-label"><Plug size={17} aria-hidden="true"/> Connected apps</span><ChevronRight size={16} aria-hidden="true"/></button>
     </section>
     <section className="onece-account-card onece-account-links-card" aria-label="Storage">
      <h2 className="onece-account-group-heading">Storage</h2>
      <button type="button" className="onece-account-trash-link" onClick={()=>setPanel('trash')}><span className="onece-account-option-label"><Trash2 size={17} aria-hidden="true"/> Trash</span><ChevronRight size={16} aria-hidden="true"/></button>
     </section>
     <section className="onece-account-card onece-account-links-card" aria-label="Information">
      <h2 className="onece-account-group-heading">Information</h2>
      <a href="/terms"><span className="onece-account-option-label"><ShieldCheck size={17} aria-hidden="true"/> Terms of Service</span><ArrowUpRight size={15} aria-hidden="true"/></a>
      <a href="/privacy"><span className="onece-account-option-label"><UserRound size={17} aria-hidden="true"/> Privacy Policy</span><ArrowUpRight size={15} aria-hidden="true"/></a>
     </section>
     <section className="onece-account-card onece-account-links-card onece-account-session-card" aria-label="Session">
      <button type="button" className="onece-account-logout" disabled={loggingOut} onClick={()=>void logout()}><span className="onece-account-option-label"><LogOut size={17} aria-hidden="true"/>{loggingOut?'Logging out…':'Log out'}</span><ChevronRight size={16} aria-hidden="true"/></button>
     </section>
    </>}
   </div>
   </div>
  </section>;
}
