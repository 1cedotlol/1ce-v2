import {useEffect,useState} from 'react';
import {Link,useSearchParams} from 'react-router-dom';
import {Check,LogOut,X} from 'lucide-react';
import {apiBase,apiRequest} from './api-client-v2';
import './landing-v2.css';
import './register-v2.css';
import './desktop-login-consent.css';
import './mcp-authorize-consent.css';

// T168: connecting an AI app (Claude, ChatGPT, Muse) to 1CE over MCP. The API checks the
// OAuth request and sends the browser here; the person picks Read only or Read and
// organize (with or without Share and download, T229), and the API answers with the app's registered callback (a one-use code,
// or access_denied on Cancel). No token is shown on this page.
type ScopeV2='read'|'read_write';
type ContextV2={
 client:{name:string;redirectHost:string;redirectLabel:string};
 account:{id:number;email:string;name:string|null};
 scope:{options:ScopeV2[]};
 /** T229: the app may also get share links and MP3s. Missing means no. */
 share?:{available:boolean};
};
const OAUTH_KEYS=['client_id','redirect_uri','response_type','code_challenge','code_challenge_method','state','scope','resource'];
const FAILED='Unable to connect the app. Start again from the app.';
const INVALID='This connection request is not valid anymore. Start again from the app.';

function isContext(value:unknown):value is ContextV2{
 const data=value as ContextV2|null;
 return !!data&&typeof data.client?.name==='string'&&typeof data.client?.redirectLabel==='string'&&
  typeof data.account?.email==='string'&&Array.isArray(data.scope?.options);
}
function safeRedirect(value:unknown):string|null{
 if(typeof value!=='string')return null;
 try{const url=new URL(value);return url.protocol==='https:'||url.protocol==='http:'?url.href:null;}catch{return null;}
}

export default function McpAuthorizeConsent(){
 const [params]=useSearchParams();
 const oauth:Record<string,string>={};
 for(const key of OAUTH_KEYS){const value=params.get(key);if(value!==null)oauth[key]=value;}
 const query=new URLSearchParams(oauth).toString();
 const valid=window.self===window.top&&!!oauth.client_id&&!!oauth.redirect_uri&&!!oauth.code_challenge;
 // undefined: checking; null: signed out; 'invalid'/'blocked': cannot continue.
 const [context,setContext]=useState<ContextV2|null|'invalid'|'blocked'>();
 const [grant,setGrant]=useState<ScopeV2>('read');
 const [share,setShare]=useState(false);
 const [notice,setNotice]=useState('');
 const [sending,setSending]=useState(false);

 useEffect(()=>{
  if(!valid||!apiBase)return;
  let request:AbortController|undefined;
  async function check(){
   request?.abort();
   const controller=new AbortController();
   request=controller;
   try{
    const response=await apiRequest('/oauth/authorize/context?'+query,{signal:controller.signal,cache:'no-store'});
    if(controller.signal.aborted)return;
    if(response.status===401){setNotice('');setContext(null);return;}
    if(response.status===403){setNotice('');setContext('blocked');return;}
    if(response.status===400){setNotice('');setContext('invalid');return;}
    const data=await response.json().catch(()=>null);
    if(!response.ok||!isContext(data))throw Error('context');
    if(!controller.signal.aborted){setNotice('');setContext(data);}
   }catch{
    if(!controller.signal.aborted){setContext(undefined);setNotice('Unable to check your session. Reload to retry.');}
   }
  }
  void check();
  window.addEventListener('focus',check);
  return()=>{request?.abort();window.removeEventListener('focus',check);};
 },[valid,query]);

 const ready=typeof context==='object'&&context!==null?context:null;
 const canOrganize=!!ready&&ready.scope.options.includes('read_write');
 const canShare=canOrganize&&grant==='read_write'&&ready?.share?.available===true;

 async function decide(decision:'approve'|'deny'){
  if(!valid||!apiBase||sending)return;
  setSending(true);setNotice('');
  try{
   const response=await apiRequest('/oauth/authorize/decision',{method:'POST',json:{...oauth,decision,...(decision==='approve'?{grant,...(ready?.share?{share:canShare&&share}:{})}:{})}});
   const data=await response.json().catch(()=>({}));
   if(response.status===401){setContext(null);throw Error('Your session ended. Sign in and return to this tab.');}
   const target=safeRedirect(data?.redirect);
   if(!response.ok||!target)throw Error(response.status===400&&decision==='deny'?INVALID:FAILED);
   window.location.replace(target);
  }catch(error){
   setNotice(error instanceof Error&&error.message?error.message:FAILED);
   setSending(false);
  }
 }

 const usable=valid&&!!apiBase;
 const app=ready?(['Claude','ChatGPT','Muse'].includes(ready.client.redirectLabel)?ready.client.redirectLabel:'an app on this computer'):'the app';
 return <div className="lp rg dl mc">
  <header className="lp-header">
   <span className="rg-home"><img src="/landing/logo-450.webp" width={450} height={233} alt="1CE"/></span>
   <span className="lp-pill"><i/>Connect an app</span>
  </header>
  <main className="rg-main">
   <section className="rg-intro">
    <img className="rg-disc rg-disc-1" src="/landing/disc-25.webp" width={202} height={202} alt="" aria-hidden="true"/>
    <img className="rg-disc rg-disc-2" src="/landing/disc-06.webp" width={202} height={202} alt="" aria-hidden="true"/>
    <h1 className="lp-cond">Bring your library.</h1>
    <p>Let your AI assistant find and organize your beats, songs and packs.</p>
   </section>
   <section className="rg-card" aria-live="polite">
    <h2 className="lp-cond">{ready?'Connect '+app:'Connect an app'}</h2>
    {!usable||context==='invalid'?<p className="dl-text">{INVALID}</p>:context==='blocked'?<p className="dl-text">This account can't connect apps to 1CE.</p>:<>
     {context===undefined&&!notice&&<p className="dl-text dl-muted">Checking your session…</p>}
     {context===null&&<p className="dl-text">Sign in to 1CE in a new tab, then come back here.</p>}
     {ready&&<>
      <div className="dl-account">
       <span className="dl-avatar" aria-hidden="true">{Array.from((ready.account.name||ready.account.email||'').trim())[0]?.toUpperCase()}</span>
       <p>Connecting <strong>{ready.account.email}</strong></p>
      </div>
      {ready.client.name!==ready.client.redirectLabel&&<p className="mc-client">Sends you back to <strong>{ready.client.redirectHost}</strong> · Calls itself “{ready.client.name}”</p>}
      <fieldset className="mc-options">
       <legend>Permission</legend>
       <label className={grant==='read'?'is-picked':''}>
        <input type="radio" name="grant" value="read" checked={grant==='read'} disabled={sending} onChange={()=>{setGrant('read');setShare(false);}}/>
        <span><strong>Read only</strong><small>Find and read your beats, songs, packs and folders.</small></span>
       </label>
       {canOrganize&&<label className={grant==='read_write'?'is-picked':''}>
        <input type="radio" name="grant" value="read_write" checked={grant==='read_write'} disabled={sending} onChange={()=>setGrant('read_write')}/>
        <span><strong>Read and organize</strong><small>Also rename, create packs and folders, set song details and ask 1CE Desktop to export and upload your projects.</small></span>
       </label>}
       {canShare&&<label className={'mc-extra'+(share?' is-picked':'')}>
        <input type="checkbox" name="share" checked={share} disabled={sending} onChange={event=>setShare(event.target.checked)}/>
        <span><strong>Share and download</strong><small>Create share links and get the MP3 of your beats. You can change this later in Settings › Connected apps.</small></span>
       </label>}
      </fieldset>
     </>}
     <ul className="dl-scope">
      <li className="is-yes"><span className="dl-mark" aria-hidden="true"><Check size={14} strokeWidth={3}/></span>Only your own library, nothing else in your account</li>
      <li><span className="dl-mark" aria-hidden="true"><X size={14} strokeWidth={3}/></span>Can't publish, delete or empty Trash</li>
      <li><span className="dl-mark" aria-hidden="true"><LogOut size={13} strokeWidth={2.5}/></span>Disconnect it at any time in Settings › Connected apps</li>
     </ul>
     <div className="dl-actions">
      {context===null&&<Link className="lp-btn rg-submit" to="/login" target="_blank" rel="noopener noreferrer">Sign in</Link>}
      {ready&&<button className="lp-btn rg-submit" type="button" disabled={sending} onClick={()=>void decide('approve')}>
       {sending?'Connecting…':'Allow'}
      </button>}
      <button className="lp-btn rg-btn-outline dl-cancel" type="button" disabled={sending} onClick={()=>void decide('deny')}>Cancel</button>
     </div>
     {notice&&<p role="alert" className="rg-error dl-notice">{notice}</p>}
    </>}
   </section>
  </main>
  <footer className="lp-footer"><span>© 2026 1CE</span><nav>
   <Link to="/terms" target="_blank" rel="noopener noreferrer">Terms of Service</Link>
   <Link to="/privacy" target="_blank" rel="noopener noreferrer">Privacy Policy</Link>
  </nav><div className="lp-bars" aria-hidden="true"/></footer>
 </div>;
}
