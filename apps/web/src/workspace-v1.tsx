// Ported from v1 src/workspace/WorkspaceShell.jsx and src/playback.jsx.
// Deliberately isolated from all v1 services, storage keys and databases.
import React,{useEffect,useLayoutEffect,useState,useRef} from 'react';
import {House} from 'lucide-react';
import {ChevronLeft} from 'lucide-react';
import {useNavigate,useLocation} from 'react-router-dom';
import './workspace-v1.css';
import LibraryUploadV2,{type PackImportV2} from './library-upload-v1';
import {subscribeV2DataChanges,subscribeV2Resume} from './data-refresh-v2';
import LibraryItemsV2 from './library-items-v2';
import {parseProjectDeepLinkV2} from './shared-project-navigation-v2';
import PublicProfileV2 from './public-profile-v2';
import WorldV2 from './world-v2';
import NotificationsBellV2 from './notifications-bell-v2';
import {ProjectFlagsProviderV2} from './project-flags-v2';
import {ProjectCoverCacheProviderV2} from './project-cover-v2';
import {ProjectMergeDragProviderV2} from './project-merge-drag-v2';
import AccountSettingsV2 from './account-settings-v2';
import DashboardV2 from './dashboard-v2';
import {profilePictureV2} from './profile-picture-v2';
import {isAccountUserV2,type AccountUserV2} from './account-identity-v2';
import {PrivateTemplatesProviderV2} from './private-templates-v2';
import {clearVideoLogoMeshV2} from './video-logo-mesh-v2';
import {applyThemeV2,clearThemeV2,normalizeThemeV2,storeThemeV2,themeLogoV2,type ThemeIdV2} from './theme-v2';
import {apiBase,apiFetch,apiRequest} from './api-client-v2';
type WorkspaceView='library'|'discover'|'upload'|'account'|'dashboard'|'edit-profile'|'profile';
function HomeMark() {
  // Home navigation uses a house. The Catalog tab retains its own 3-stroke glyph.
  return <House className="w-5 h-5" size={22} strokeWidth={1.7} aria-hidden="true"/>;
}
function GlobeMark({ className = 'w-5 h-5' }:{className?:string}) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><ellipse cx="12" cy="12" rx="4" ry="9" /><path d="M3 12h18" /></svg>
}
function UploadMark() {
  return <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 16V3" /><path d="m7 8 5-5 5 5" /><path d="M4 16v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" /></svg>
}
function AdjustMark() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 3v3m0 4v11M12 3v9m0 4v5M18 3v3m0 4v11" /><path d="M4 6h4v4H4zM10 12h4v4h-4zM16 6h4v4h-4z" /></svg>
}

function SettingsMark(){return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831 2.34 2.34 0 0 1 2.33-4.033 2.34 2.34 0 0 0 3.32-1.915" /><circle cx="12" cy="12" r="3" /></svg>}

function CompactWorkspaceNav({ view, disabled, onNavigate }:{view:WorkspaceView;disabled:boolean;onNavigate:(next:WorkspaceView)=>void}) {
  const [open, setOpen] = useState(false)
  const root = React.useRef<HTMLElement|null>(null)
  const trigger = React.useRef<HTMLButtonElement|null>(null)
  const options = React.useRef<Array<HTMLButtonElement|null>>([])
  const items: Array<{id:WorkspaceView;label:string;icon:React.ReactNode}> = [
    { id: 'library', label: 'Home', icon: <HomeMark /> },
    { id: 'discover', label: 'World', icon: <GlobeMark /> },
    { id: 'upload', label: 'Upload', icon: <UploadMark /> },
    { id: 'account', label: 'Settings', icon: <SettingsMark /> }
  ]
  // The Dashboard is opened from Settings, so Settings stays the current item.
  const current = items.find(item => item.id === (view === 'dashboard' ? 'account' : view)) || items[0]
  const listId = React.useId()
  const pointerInside = React.useRef(false)
  const suppressHover = React.useRef(false)

  useEffect(() => { setOpen(false) }, [view])
  useEffect(() => { if (disabled) setOpen(false) }, [disabled])
  useEffect(() => {
    if (!open) return
    const outside = (event:PointerEvent) => {
      if (!(event.target instanceof Node) || !root.current?.contains(event.target)) setOpen(false)
    }
    const escape = (event:KeyboardEvent) => {
      if (event.key === 'Escape' && root.current?.contains(document.activeElement)) {
        event.preventDefault()
        suppressHover.current = true
        setOpen(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  const focusOption = (index:number) => {
    setOpen(true)
    requestAnimationFrame(() => options.current[index]?.focus())
  }
  const select = (id:WorkspaceView) => {
    onNavigate(id)
    suppressHover.current = true
    setOpen(false)
    trigger.current?.focus()
  }

  return (
    <nav
      ref={root}
      className={'onece-compact-nav' + (open ? ' is-open' : '')}
      aria-label="Main navigation"
      onPointerEnter={event => {
        if (event.pointerType === 'mouse') {
          pointerInside.current = true
          if (!disabled && !suppressHover.current) setOpen(true)
        }
      }}
      onPointerLeave={event => {
        if (event.pointerType === 'mouse') {
          pointerInside.current = false
          suppressHover.current = false
          if (!root.current?.contains(document.activeElement)) setOpen(false)
        }
      }}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget) && !pointerInside.current) setOpen(false)
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="library-settings onece-nav-trigger"
        title={current.label + ' — Open navigation'}
        aria-label={current.label + ' — Open navigation'}
        aria-expanded={open}
        aria-controls={listId}
        disabled={disabled}
        tabIndex={open ? -1 : 0}
        onClick={event => {
          if (open) {
            setOpen(false)
            suppressHover.current = true
          } else if (event.detail === 0) {
            // Keyboard/assistive activation: move focus into the expanded menu.
            focusOption(items.indexOf(current))
          } else {
            // Touch/click: open without moving focus during the reveal.
            // A focus transfer here can blur the nav and close it on mobile.
            setOpen(true)
          }
        }}
        onKeyDown={event => {
          if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault()
            focusOption(event.key === 'End' || event.key === 'ArrowUp' ? items.length - 1 : 0)
          }
        }}
      >
        {current.icon}
      </button>
      <div className="onece-nav-reveal" id={listId} aria-hidden={!open}>
        <div className="onece-nav-list">
          {items.map((item, index) => (
            <button
              key={item.id}
              ref={element => { options.current[index] = element }}
              type="button"
              className="library-settings"
              title={item.label}
              aria-label={item.label}
              aria-current={item.id === view ? 'page' : undefined}
              disabled={disabled}
              tabIndex={open ? 0 : -1}
              onClick={() => select(item.id)}
              onKeyDown={event => {
                let next
                if (event.key === 'ArrowDown') next = (index + 1) % items.length
                else if (event.key === 'ArrowUp') next = (index + 2) % items.length
                else if (event.key === 'Home') next = 0
                else if (event.key === 'End') next = items.length - 1
                else return
                event.preventDefault()
                options.current[next]?.focus()
              }}
            >
              {item.icon}
            </button>
          ))}
        </div>
      </div>
    </nav>
  )
}


function HeaderV2({view,user,onNavigate,onOpenNotification,showBack,onBack,logoSrc}:{view:WorkspaceView;user:AccountUserV2|null;onNavigate:(next:WorkspaceView)=>void;onOpenNotification:(eventId?:string)=>void;showBack:boolean;onBack:()=>void;logoSrc:string}){
 const picture=profilePictureV2(user);
 return <>
 <style>{`.onece-workspace-header {
  position: fixed;
  inset: 0 0 auto;
  z-index: 50;
  box-sizing: border-box;
  height: calc(80px + env(safe-area-inset-top));
  padding: calc(18px + env(safe-area-inset-top)) max(64px, env(safe-area-inset-right)) 18px max(64px, env(safe-area-inset-left));
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  background: transparent;
  isolation: isolate;
}
.onece-workspace-header::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  background: color-mix(in srgb, var(--1ce-background) 94%, transparent);
  -webkit-mask-image: linear-gradient(to bottom, #000 0%, #000 calc(100% - 20px), rgba(0, 0, 0, .85) calc(100% - 14px), rgba(0, 0, 0, .3) calc(100% - 7px), transparent 100%);
  mask-image: linear-gradient(to bottom, #000 0%, #000 calc(100% - 20px), rgba(0, 0, 0, .85) calc(100% - 14px), rgba(0, 0, 0, .3) calc(100% - 7px), transparent 100%);
}
@supports ((backdrop-filter: blur(10px)) or (-webkit-backdrop-filter: blur(10px))) {
  .onece-workspace-header::before {
    background: linear-gradient(to bottom, color-mix(in srgb, var(--1ce-background) 92%, transparent) 0%, color-mix(in srgb, var(--1ce-background) 82%, transparent) calc(100% - 20px));
    -webkit-backdrop-filter: blur(10px);
    backdrop-filter: blur(10px);
  }
}
.onece-workspace-brand { display: flex; align-items: center; gap: 14px; width: auto; height: 48px; min-width: 0; flex: 0 1 auto; transform: translateY(6px); }
.onece-workspace-brand img { display: block; width: 120px; height: 44px; max-width: 100%; object-fit: contain; object-position: left center; }
.onece-workspace-logo-home { display: flex; align-items: center; justify-content: flex-start; width: 120px; max-width: min(120px, 30vw); height: 48px; padding: 0; margin: 0; border: 0; background: transparent; color: inherit; cursor: pointer; }
.onece-workspace-logo-home:focus-visible { outline: 2px solid var(--1ce-accent); outline-offset: 4px; border-radius: 4px; }
.onece-workspace-actions { display: flex; align-items: center; flex: 0 0 auto; gap: 12px; height: 48px; transform: translateY(6px); }
 .onece-workspace-header .onece-workspace-back { color:var(--1ce-text-1); }
 .onece-workspace-header .onece-workspace-back svg { width:19px;height:19px; }
.onece-workspace-header .library-profile-trigger > img { display: block; flex-shrink: 0; width: 22px; height: 22px; border-radius: 50%; object-fit: cover; }
.onece-compact-nav { position: relative; flex: 0 0 44px; width: 44px; height: 44px; }
.onece-compact-nav.is-open > .onece-nav-trigger { opacity: 0; pointer-events: none; }
.onece-nav-reveal { position: absolute; z-index: 1; inset: 0 auto auto 0; width: 44px; display: grid; grid-template-rows: 0fr; opacity: 0; visibility: hidden; pointer-events: none; border-radius: 14px; background: transparent; transition: grid-template-rows 220ms ease, opacity 160ms ease, visibility 220ms; }
.onece-compact-nav.is-open .onece-nav-reveal { grid-template-rows: 1fr; opacity: 1; visibility: visible; pointer-events: auto; }
.onece-nav-list { min-height: 0; overflow: hidden; display: flex; flex-direction: column; gap: 12px; }
.onece-workspace-shell .library-page > .library-header { visibility: hidden; pointer-events: none; }
.onece-workspace-shell:not(.onece-library-view) > main { padding-top: calc(80px + env(safe-area-inset-top)); }
/* Apply the approved Profile reference geometry to all desktop workspaces. */
@media (min-width: 681px) {
  .onece-workspace-header {
    padding-left: max(80px, env(safe-area-inset-left));
    padding-right: max(80px, env(safe-area-inset-right));
  }
  .onece-workspace-brand, .onece-workspace-actions { transform: translateY(18px); }
  .onece-workspace-actions { gap: 8px; }
}
@media (max-width: 600px) {
  .onece-workspace-header { height: calc(76px + env(safe-area-inset-top)); padding: calc(16px + env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) 16px max(16px, env(safe-area-inset-left)); gap: 12px; }
  .onece-workspace-shell:not(.onece-library-view) > main { padding-top: calc(76px + env(safe-area-inset-top)); }
  .onece-workspace-brand, .onece-workspace-actions { transform: translateY(4px); }
}
@media (prefers-reduced-motion: reduce) {
  .onece-nav-reveal { transition: none; }
}
`}</style>
 {view==='profile'?null:<header className="onece-workspace-header" aria-label="Workspace header">
 <div className="onece-workspace-brand">{view==='edit-profile'&&showBack&&<button type="button" className="library-settings onece-workspace-back" aria-label="Go back" title="Back" onClick={onBack}><ChevronLeft aria-hidden="true"/></button>}<button type="button" className="onece-workspace-logo-home" aria-label="Go to Home" title="Home" onClick={()=>onNavigate('library')}><img src={logoSrc} alt="1CE"/></button></div>
 <div className="onece-workspace-actions">
 {/* T125: the original top bar; the bell is its only addition, next to Profile. */}
 <NotificationsBellV2 userId={user?.id} onNavigate={onOpenNotification}/>
 {view!=='account'&&<button type="button" className="library-settings library-profile-trigger" title="My Profile" aria-label="My Profile" onClick={()=>onNavigate('profile')}>
 {picture ? <img src={picture} alt="" referrerPolicy="no-referrer"/> : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="7" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2Z"/></svg>}
 </button>}
 <CompactWorkspaceNav view={view} disabled={false} onNavigate={onNavigate}/></div></header>}</>;
}
function EmptyLibrary({onUpload}:{onUpload:()=>void}){
 return <section className="beat-profile library-page onece-v2-library">
  <div className="beat-profile-content">
   <div className="library-items">
    <div className="library-empty"><svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M4 4v16M9 4v16M14 4l4 16"/></svg><h2>Your Home is empty</h2><button type="button" className="library-add-audio" onClick={onUpload}>Add Audio</button></div>
   </div>
  </div>
 </section>;
}
export default function WorkspaceV2({user,profileId,initialTheme}:{user:AccountUserV2|null;profileId?:string;initialTheme:ThemeIdV2}){
 const navigate=useNavigate();const location=useLocation();
 const [account,setAccount]=useState<AccountUserV2|null>(user);
 useEffect(()=>setAccount(user),[user?.id]);
 // T229: a private template never stays in memory for the next account.
 useEffect(()=>clearVideoLogoMeshV2,[account?.id]);
 // Profile and photo updates answer without privateTemplates: keep the last GET /auth/me.
 const updateAccount=(updated:AccountUserV2)=>setAccount(current=>current?.id===updated.id?{...updated,privateTemplates:updated.privateTemplates??current.privateTemplates}:updated);
 // T134: WorkspaceRoute already resolved the saved theme (server, then the
 // per-account browser copy), so the app never paints the wrong theme first.
 const [theme,setTheme]=useState<ThemeIdV2>(initialTheme);
 const [themeSaving,setThemeSaving]=useState(false);
 const [themeError,setThemeError]=useState('');
 useLayoutEffect(()=>{
  if(account?.id)applyThemeV2(theme);else clearThemeV2();
  return()=>clearThemeV2();
 },[account?.id,theme]);
 const chooseTheme=async(next:ThemeIdV2)=>{
  const id=account?.id;
  if(!id||themeSaving)return;
  const previous=theme;
  const selected=normalizeThemeV2(next);
  setTheme(selected);storeThemeV2(id,selected);setThemeError('');setThemeSaving(true);
  try{
   if(!apiBase)throw Error('API is not configured.');
   const data=await apiFetch('/api/theme',{method:'PATCH',cache:'no-store',json:{theme:selected},error:'Unable to save your theme.'});
   const saved=normalizeThemeV2(data.theme);
   setTheme(saved);storeThemeV2(id,saved);
  }catch(error){
   setTheme(previous);storeThemeV2(id,previous);
   setThemeError(error instanceof Error?error.message:'Unable to save your theme.');
  }finally{setThemeSaving(false);}
 };
 // Hover in Customize previews the theme app-wide, the header logo included.
 const [themePreview,setThemePreview]=useState<ThemeIdV2|null>(null);
 const previewTheme=(next:ThemeIdV2)=>{setThemePreview(next);applyThemeV2(next);};
 const endThemePreview=()=>{setThemePreview(null);applyThemeV2(theme);};
 useEffect(()=>{if(!location.pathname.endsWith('/settings')&&themePreview){setThemePreview(null);if(account?.id)applyThemeV2(theme);}},[location.pathname]);
 // Revalidate identity when another tab updates the avatar/username, or
 // after returning from a different browser window. Never overwrite a
 // different signed-in account during an in-flight request.
 useEffect(()=>{
  const id=account?.id;
  if(!id)return;
  if(!apiBase)return;
  let alive=true;
  let generation=0;
  const refresh=async()=>{
   const request=++generation;
   try{
    const response=await apiRequest('/auth/me',{cache:'no-store'});
    if(!response.ok)return;
    const data=await response.json();
    const updated=data.user||data;
    if(alive&&request===generation&&isAccountUserV2(updated)&&updated.id===id){
     setAccount(current=>current?.id===id?updated:current);
    }
   }catch{ /* leave previous identity visible until the next revalidation */ }
  };
  const unsubscribe=subscribeV2DataChanges(['identity'],()=>void refresh(),id);
  const unsubscribeFocus=subscribeV2Resume(()=>void refresh());
  return()=>{alive=false;generation++;unsubscribe();unsubscribeFocus();};
 },[account?.id]);
 const logout=async()=>{if(!apiBase)throw Error('API is not configured');const response=await apiRequest('/auth/logout',{method:'POST'});if(!response.ok)throw Error('Could not log out');window.location.assign('/login');};
 const [playerVisible,setPlayerVisible]=useState(false);
 const [profilePackVisible,setProfilePackVisible]=useState(false);
 const [profileMissing,setProfileMissing]=useState(false);
 const [homePackVisible,setHomePackVisible]=useState(false);
 const [packImport,setPackImport]=useState<PackImportV2|null>(null);
 const [playRequest,setPlayRequest]=useState<{ownerId:number;kind:'beat'|'pack';id:string;nonce:number}|null>(null);
 const [queueRequest,setQueueRequest]=useState<{ownerId:number;kind:'beat'|'pack';id:string;nonce:number}|null>(null);
 const [openRequest,setOpenRequest]=useState<{ownerId:number;kind:'beat'|'pack';id:string;nonce:number}|null>(null);
 const [playback,setPlayback]=useState<{ownerId:number;kind:'beat'|'pack';id:string;playing:boolean;trackOwnerId:number;trackId:string}|null>(null);
 const requestPlayback=(ownerId:number,kind:'beat'|'pack',id:string)=>setPlayRequest(previous=>({ownerId,kind,id,nonce:(previous?.nonce||0)+1}));
 const requestQueue=(ownerId:number,kind:'beat'|'pack',id:string)=>setQueueRequest(previous=>({ownerId,kind,id,nonce:(previous?.nonce||0)+1}));
 const requestOpen=(ownerId:number,kind:'beat'|'pack',id:string)=>setOpenRequest(previous=>({ownerId,kind,id,nonce:(previous?.nonce||0)+1}));
 // Cancel stale cross-page commands when a different account signs in.
 useEffect(()=>{setPlayRequest(null);setQueueRequest(null);setOpenRequest(null);setPlayback(null);setPackImport(null);},[account?.id]);
 const view:WorkspaceView=profileId?'profile':location.pathname==='/app/library'?'library':location.pathname.endsWith('/discover')?'discover':location.pathname.endsWith('/upload')?'upload':location.pathname.endsWith('/settings')?'account':location.pathname==='/app/dashboard'?'dashboard':location.pathname.endsWith('/profile/edit')?'edit-profile':'profile';
 // Open links through the exact same authorized manifest path as card clicks.
 // Runs after the account reset effect, never relies on Catalog visibility.
 useEffect(()=>{
  const project=parseProjectDeepLinkV2(profileId,location.search);
  if(project)setOpenRequest(previous=>({...project,nonce:(previous?.nonce||0)+1}));
 },[profileId,location.key,location.search,account?.id]);
 const ownedImport=packImport?.pack.owner_id===account?.id?packImport:null;
 // Keep up to three recent profile read-models mounted, but without offscreen
 // cards/image leases. The one Workspace cover cache supplies immediate URLs
 // on Back; each returned profile still refetches authorized metadata.
 const activeProfileKey=view==='profile'?(profileId?'public:'+profileId:'own'):null;
 const [recentProfiles,setRecentProfiles]=useState<string[]>(()=>activeProfileKey?[activeProfileKey]:[]);
 useEffect(()=>{
  if(!activeProfileKey)return;
  setRecentProfiles(previous=>{
   if(previous[previous.length-1]===activeProfileKey)return previous;
   return [...previous.filter(key=>key!==activeProfileKey),activeProfileKey].slice(-3);
  });
 },[activeProfileKey]);
 useEffect(()=>{
  // A different authenticated account must not retain earlier private metadata.
  setRecentProfiles(activeProfileKey?[activeProfileKey]:[]);
 },[account?.id]);
 const visibleProfileKeys=activeProfileKey&&!recentProfiles.includes(activeProfileKey)?
  [...recentProfiles.slice(-2),activeProfileKey]:recentProfiles;
 // The logo already returns Home, so an extra Back arrow adds no value
 // when this history entry was opened directly from Home.
 const previousWorkspacePath=typeof location.state?.oneceFromPath==='string'?location.state.oneceFromPath:null;
 const showContextBack=previousWorkspacePath!=='/app/library';
 const onNavigate=(next:WorkspaceView)=>navigate(next==='library'?'/app/library':next==='account'?'/app/settings':next==='edit-profile'?'/app/profile/edit':'/app/'+next,{state:{oneceFromPath:location.pathname}});
 // From the Dashboard itself, only the highlighted event changes.
 const openNotification=(eventId?:string)=>navigate('/app/dashboard'+(eventId?'?event='+encodeURIComponent(eventId):''),
  view==='dashboard'?{replace:true,state:location.state}:{state:{oneceFromPath:location.pathname}});
 const onWorkspaceBack=()=>{
  if(previousWorkspacePath&&typeof window.history.state?.idx==='number'&&window.history.state.idx>0)navigate(-1);
  else onNavigate('library');
 };
 useEffect(()=>{document.title=({library:'Home',discover:'World',upload:'Upload',account:'Settings',dashboard:'Dashboard',profile:'Profile','edit-profile':'Edit Profile'}[view]||'Home')+' — 1CE'},[view]);
 const packDetailVisible=(view==='library'&&homePackVisible)||(view==='profile'&&profilePackVisible);
 return <PrivateTemplatesProviderV2 value={account?.privateTemplates}><ProjectCoverCacheProviderV2 viewerId={Number(account?.id)||null}><ProjectFlagsProviderV2 viewerId={Number(account?.id)||null}><ProjectMergeDragProviderV2 viewerId={account?.id}><div className={'onece-workspace-shell'+(view==='library'&&!homePackVisible?' onece-library-view':'')+(packDetailVisible?' onece-pack-scroll-contained':'')+(packDetailVisible&&playerVisible?' onece-pack-player-visible':'')}>
 <style>{`.onece-library-inactive{position:static!important;padding:0!important;margin:0!important;min-height:0!important;height:0!important;overflow:visible!important}.onece-library-inactive>.beat-profile-content{display:none!important}`}</style>
 {!(view==='library'&&homePackVisible)&&<HeaderV2 view={view} user={account} onNavigate={onNavigate} showBack={showContextBack} onBack={onWorkspaceBack} onOpenNotification={openNotification} logoSrc={themeLogoV2(themePreview??theme)}/>}
 {packDetailVisible&&<div className="v2-pack-header-surface" aria-hidden="true"/>}
 <main className="onece-v2-workspace-main">
 <LibraryItemsV2 active={view==='library'} packImport={ownedImport} playRequest={playRequest} queueRequest={queueRequest} openRequest={openRequest} profileRouteKey={view==='profile'?(profileId||'own'):null} onProfilePackVisibility={setProfilePackVisible} onProfileMissing={setProfileMissing} onHomePackVisibility={setHomePackVisible} userId={account?.id} viewerName={account?.username?'@'+account.username:account?.name||undefined} onUpload={()=>onNavigate('upload')} onPlayerVisibility={setPlayerVisible} onPlaybackChange={setPlayback}/>
 {visibleProfileKeys.map(profileKey=><PublicProfileV2 key={String(account?.id||'anonymous')+':'+profileKey}
  active={activeProfileKey===profileKey&&!profilePackVisible&&!profileMissing} user={account} showBack profileId={profileKey==='own'?undefined:profileKey.slice('public:'.length)}
  playback={playback} onPlayProject={requestPlayback} onQueueProject={requestQueue} onOpenProject={requestOpen}
  onIdentityUpdated={updated=>{
   if(!isAccountUserV2(updated))return;
    const oldHandle=String(account?.username||'').toLowerCase();
    updateAccount(updated);
    if(profileId&&oldHandle&&profileId.toLowerCase()===oldHandle&&updated?.username&&
       String(updated.username).toLowerCase()!==oldHandle){
      navigate('/u/'+encodeURIComponent(updated.username),{replace:true});
    }
   }}
  onBack={()=>{const index=window.history.state?.idx;if(typeof index==='number'&&index>0)navigate(-1);else navigate(account?.id?'/app/library':'/');}}
  onLogin={()=>navigate('/login')}
  onOpenProfile={identifier=>navigate('/u/'+encodeURIComponent(identifier),{state:{oneceFromPath:location.pathname}})}/>)}
 <WorldV2 active={view==='discover'} userId={account?.id} onOpenProfile={identifier=>navigate('/u/'+encodeURIComponent(identifier),{state:{oneceFromPath:location.pathname}})} onOpenProject={({ownerId,kind,id})=>{onNavigate('library');requestOpen(ownerId,kind,id);}}/>
 {(view==='upload'||ownedImport?.pending||ownedImport?.retry)&&<LibraryUploadV2 active={view==='upload'} userId={account?.id} key={account?.id||'anonymous'} onPackImport={(value,open)=>{
  setPackImport(value);
  if(open)navigate('/app/library',{replace:true});
 }}/>}
 {view==='library'||view==='profile'||view==='discover'||view==='upload'?null:
 view==='account'&&account?<AccountSettingsV2 user={account} onUserChange={updateAccount} onViewProfile={()=>onNavigate('profile')} onOpenDashboard={()=>onNavigate('dashboard')} onLogout={logout} theme={theme} themeSaving={themeSaving} themeError={themeError} onThemeChange={chooseTheme} onThemePreview={previewTheme} onThemePreviewEnd={endThemePreview}/>:
view==='dashboard'&&account?<DashboardV2 key={account.id} userId={account.id} eventId={new URLSearchParams(location.search).get('event')} eventKey={location.key}
  onBack={()=>previousWorkspacePath&&window.history.state?.idx>0?navigate(-1):onNavigate('account')}
  onOpenProject={(kind,id)=>navigate('/u/'+account.id+'?project='+kind+':'+id,{state:{oneceFromPath:location.pathname}})}/>:
view==='edit-profile'?<section className="onece-workspace-placeholder"><h1>Edit Profile</h1><p>Profile editing is not yet available in v2.</p></section>:
 <section className="onece-workspace-placeholder"><h1>Settings</h1><p>Sign in to manage account settings.</p></section>}
 </main>
 {view==='library'&&!playerVisible&&<div className="onece-player-dock" aria-label="Add audio"><button type="button" className="onece-global-player" style={{display:'flex',justifyContent:'center',gap:10,width:'fit-content',maxWidth:'100%',marginInline:'auto',padding:'7px 26px',color:'inherit',font:'inherit',fontSize:13,cursor:'pointer'}} onClick={()=>onNavigate('upload')}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg><span>Add file</span></button></div>}
 </div></ProjectMergeDragProviderV2></ProjectFlagsProviderV2></ProjectCoverCacheProviderV2></PrivateTemplatesProviderV2>;
}
