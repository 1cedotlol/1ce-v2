import React, { lazy, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import './styles.css';
import './theme-v2.css';
import './app-styles-v2';
import {isAccountUserV2,type AccountUserV2} from './account-identity-v2';
import {normalizeThemeV2,readStoredThemeV2,storeThemeV2,type ThemeIdV2} from './theme-v2';
import {apiBase,apiRequest} from './api-client-v2';

// Every page is its own chunk, so the landing never downloads the app.
const TermsPage=lazy(()=>import('./legal').then(module=>({default:module.TermsPage})));
const PrivacyPage=lazy(()=>import('./legal').then(module=>({default:module.PrivacyPage})));
const DesktopUploadConsent=lazy(()=>import('./desktop-upload-consent'));
const DesktopLoginConsent=lazy(()=>import('./desktop-login-consent'));
const McpAuthorizeConsent=lazy(()=>import('./mcp-authorize-consent'));
const DesktopGoogleDrivePage=lazy(()=>import('./desktop-google-drive-page'));
const LoginPage=lazy(()=>import('./login').then(module=>({default:module.LoginPage})));
const loadWorkspace=()=>import('./workspace-v1');
const WorkspaceV2=lazy(loadWorkspace);
const SharedProjectPageV2=lazy(()=>import('./shared-project-page-v2'));
const UploadPortalPageV2=lazy(()=>import('./upload-portal-page-v2'));
const LandingPageV2=lazy(()=>import('./landing-v2'));
const RegisterPageV2=lazy(()=>import('./register-v2'));

// After a deploy, an open tab can ask for a chunk of the old build that no longer
// exists. Reload once to get the new build instead of a blank page.
const CHUNK_RELOAD_KEY='1ce:chunk-reload';
window.addEventListener('vite:preloadError',()=>{
 try{
  if(Date.now()-Number(sessionStorage.getItem(CHUNK_RELOAD_KEY)||0)<10_000)return;
  sessionStorage.setItem(CHUNK_RELOAD_KEY,String(Date.now()));
 }catch{return;}
 window.location.reload();
});

function UploadPortalRoute(){const {token}=useParams();return <UploadPortalPageV2 token={token}/>}

function Header() { return <header className="site-header"><Link to="/" className="brand"><img src="/1ce-logo.png" alt="1CE" className="brand-logo"/></Link><nav><Link to="/">Home</Link><Link to="/login" className="button">Log in</Link></nav></header> }
function Footer() { return <footer className="site-footer"><span>© 2026 1CE</span><nav><Link to="/terms">Terms of Service</Link><Link to="/privacy">Privacy Policy</Link></nav></footer> }
function PublicPage({children}:{children:React.ReactNode}) { return <div className="site"><Header/><main className="main">{children}</main><Footer/></div> }
function Landing() {
 const [enter,setEnter]=useState(false);
 useEffect(()=>{
  if(!apiBase)return;
  const controller=new AbortController();
  (async()=>{
   for(let attempt=0;attempt<2;attempt++){
    try{
     const response=await apiRequest('/auth/me',{signal:controller.signal,cache:'no-store'});
     if(response.ok){const result=await response.json();if(!controller.signal.aborted&&result?.user)setEnter(true);return;}
     if(response.status===401)return;
    }catch{if(controller.signal.aborted)return;}
    if(attempt===0)await new Promise(resolve=>setTimeout(resolve,800));
   }
  })();
  return()=>controller.abort();
 },[]);
 if(enter)return <Navigate to="/app/library" replace/>;
 return <LandingPageV2/>;
}
function WorkspaceRoute(){
 const {id}=useParams();
 const location=useLocation();
 const publicProfile=location.pathname.startsWith('/u/');
 const [session,setSession]=useState<{status:'checking'|'ready';viewer:AccountUserV2|null;theme:ThemeIdV2}>({status:'checking',viewer:null,theme:'original'});
 useEffect(()=>{
  // Download the app while the session is checked, not after.
  void loadWorkspace().catch(()=>{});
  if(!apiBase){setSession({status:'ready',viewer:null,theme:'original'});return;}
  const controller=new AbortController();
  // T134: fetch the saved theme in parallel with the session, so the first
  // paint of the app already uses it. If that call fails, the per-account
  // browser copy keeps the last theme instead of flashing Original.
  const fetchTheme=async():Promise<ThemeIdV2|null>=>{
   try{
    const response=await apiRequest('/api/theme',{signal:controller.signal,cache:'no-store'});
    if(!response.ok)return null;
    const data:unknown=await response.json().catch(()=>null);
    return normalizeThemeV2((data as {theme?:unknown}|null)?.theme);
   }catch{return null;}
  };
  const themePromise=fetchTheme();
  (async()=>{
   for(let attempt=0;attempt<2;attempt++){
    try{
     const response=await apiRequest('/auth/me',{signal:controller.signal,cache:'no-store'});
     if(response.ok||response.status===401){
      const result=response.ok?await response.json():null;
      const viewer=isAccountUserV2(result?.user)?result.user:null;
      let theme:ThemeIdV2='original';
      if(viewer){
       const saved=await themePromise;
       theme=saved??readStoredThemeV2(viewer.id);
       storeThemeV2(viewer.id,theme);
      }
      if(!controller.signal.aborted)setSession({status:'ready',viewer,theme});
      return;
     }
    }catch{if(controller.signal.aborted)return;}
    if(attempt===0)await new Promise(resolve=>setTimeout(resolve,800));
   }
   if(!controller.signal.aborted)setSession({status:'ready',viewer:null,theme:'original'});
  })();
  return()=>controller.abort();
 },[]);
 if(session.status==='checking')return null;
 if(!publicProfile&&!session.viewer)return <Navigate to="/login" replace/>;
 return <WorkspaceV2 user={session.viewer} profileId={publicProfile?id:undefined} initialTheme={session.theme}/>;
}

function App() { return <BrowserRouter><Suspense fallback={null}><Routes><Route path="/" element={<Landing/>}/><Route path="/login" element={<LoginPage/>}/><Route path="/register" element={<RegisterPageV2/>}/><Route path="/terms" element={<TermsPage/>}/><Route path="/privacy" element={<PrivacyPage/>}/><Route path="/app" element={<LoginPage/>}/><Route path="/app/desktop-upload" element={<PublicPage><DesktopUploadConsent/></PublicPage>}/><Route path="/app/desktop-login" element={<DesktopLoginConsent/>}/><Route path="/app/mcp-authorize" element={<McpAuthorizeConsent/>}/><Route path="/app/desktop-google-drive" element={<PublicPage><DesktopGoogleDrivePage/></PublicPage>}/><Route path="/app/library" element={<WorkspaceRoute/>}/><Route path="/app/discover" element={<WorkspaceRoute/>}/><Route path="/app/upload" element={<WorkspaceRoute/>}/><Route path="/app/settings" element={<WorkspaceRoute/>}/><Route path="/app/profile" element={<WorkspaceRoute/>}/><Route path="/app/profile/edit" element={<WorkspaceRoute/>}/><Route path="/u/:id" element={<WorkspaceRoute/>}/><Route path="/shared/:token" element={<SharedProjectPageV2/>}/><Route path="/send/:token" element={<UploadPortalRoute/>}/><Route path="*" element={<Navigate to="/" replace/>}/></Routes></Suspense></BrowserRouter> }
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
