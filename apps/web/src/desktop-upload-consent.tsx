import {useEffect,useState} from 'react';
import {Link,useSearchParams} from 'react-router-dom';
import {Check,Clock,X} from 'lucide-react';
import {isAccountUserV2,type AccountUserV2} from './account-identity-v2';
import {apiBase,apiRequest} from './api-client-v2';
import './landing-v2.css';
import './register-v2.css';
import './desktop-login-consent.css';

const codePattern=/^[A-Za-z0-9_-]{43}$/;
const FAILED='Unable to authorize desktop upload.';

export default function DesktopUploadConsent(){
 const [params]=useSearchParams();
 const challenge=params.get('code_challenge')||'';
 const state=params.get('state')||'';
 const port=params.get('port')||'';
 const valid=window.self===window.top&&codePattern.test(challenge)&&codePattern.test(state)&&/^[1-9]\d{0,4}$/.test(port)
  &&Number(port)>=1024&&Number(port)<=65535;
 const [account,setAccount]=useState<AccountUserV2|null>();
 const [notice,setNotice]=useState('');
 const [sending,setSending]=useState(false);

 useEffect(()=>{
  if(!valid||!apiBase)return;
  let request:AbortController|undefined;
  async function checkAccount(){
   request?.abort();
   const controller=new AbortController();
   request=controller;
   try{
    const response=await apiRequest('/auth/me',{signal:controller.signal,cache:'no-store'});
    if(controller.signal.aborted)return;
    if(response.status===401){setNotice('');setAccount(null);return;}
    if(!response.ok)throw Error('Unable to check your session.');
    const data=await response.json();
    if(!controller.signal.aborted){setNotice('');setAccount(isAccountUserV2(data?.user)?data.user:null);}
   }catch{
    if(!controller.signal.aborted){setAccount(undefined);setNotice('Unable to check your session. Reload to retry.');}
   }
  }
  void checkAccount();
  window.addEventListener('focus',checkAccount);
  return()=>{request?.abort();window.removeEventListener('focus',checkAccount);};
 },[valid]);

 async function authorize(){
  if(!valid||!apiBase||!account||account.web_beta||sending)return;
  setSending(true);
  setNotice('');
  try{
   const response=await apiRequest('/auth/desktop-upload/authorize',{
    method:'POST',json:{codeChallenge:challenge,accountId:account.id}
   });
   const data=await response.json().catch(()=>({}));
   if(!response.ok||typeof data?.code!=='string'||!codePattern.test(data.code)){
    throw Error(typeof data?.error==='string'&&data.error?data.error:FAILED);
   }
   const callback=new URL('http://127.0.0.1:'+port+'/callback');
   callback.searchParams.set('code',data.code);
   callback.searchParams.set('state',state);
   window.location.replace(callback.href);
  }catch(error){
   setNotice(error instanceof Error&&error.message?error.message:FAILED);
   setSending(false);
  }
 }

 const usable=valid&&!!apiBase;
 // T172: the same look as the 1CE Desktop sign-in page (T166), without the old site
 // header, so a signed-in visitor is never offered "Log in".
 return <div className="lp rg dl">
  <header className="lp-header">
   <span className="rg-home"><img src="/landing/logo-450.webp" width={450} height={233} alt="1CE"/></span>
   <span className="lp-pill"><i/>Desktop upload</span>
  </header>
  <main className="rg-main">
   <section className="rg-intro">
    <img className="rg-disc rg-disc-1" src="/landing/disc-18.webp" width={202} height={202} alt="" aria-hidden="true"/>
    <img className="rg-disc rg-disc-2" src="/landing/disc-04.webp" width={202} height={202} alt="" aria-hidden="true"/>
    <h1 className="lp-cond">Send it up.</h1>
    <p>Let 1CE Desktop on this computer upload your beats to your 1CE library.</p>
   </section>
   <section className="rg-card" aria-live="polite">
    {account?.web_beta?<>
     <h2 className="lp-cond">Desktop upload unavailable</h2>
     <p className="dl-text">Upload audio from your web library during the beta.</p>
     <div className="dl-actions"><Link className="lp-btn rg-submit" to="/app/library">Go to library</Link></div>
    </>:<>
     <h2 className="lp-cond">Authorize desktop upload</h2>
     {!usable?<p className="dl-text">Open a new upload from the 1CE menu in Windows.</p>:<>
      {account===undefined&&!notice&&<p className="dl-text dl-muted">Checking your session…</p>}
      {account===null&&<p className="dl-text">Sign in to 1CE in a new tab, then come back here.</p>}
      {account&&<div className="dl-account">
       <span className="dl-avatar" aria-hidden="true">{Array.from((account.name||account.email||'').trim())[0]?.toUpperCase()}</span>
       <p>Uploading as <strong>{account.email}</strong></p>
      </div>}
      <ul className="dl-scope">
       <li className="is-yes"><span className="dl-mark" aria-hidden="true"><Check size={14} strokeWidth={3}/></span>Can upload audio and stems as private beats</li>
       <li><span className="dl-mark" aria-hidden="true"><X size={14} strokeWidth={3}/></span>Can't open your library, publish or manage your account</li>
       <li><span className="dl-mark" aria-hidden="true"><Clock size={13} strokeWidth={2.5}/></span>Access ends on its own within 30 minutes</li>
      </ul>
      {account!==undefined&&<div className="dl-actions">
       {account===null?<Link className="lp-btn rg-submit" to="/login" target="_blank" rel="noopener noreferrer">Sign in</Link>
       :<button className="lp-btn rg-submit" type="button" disabled={sending} onClick={()=>void authorize()}>
        {sending?'Authorizing…':'Authorize upload'}
       </button>}
      </div>}
      {notice&&<p role="alert" className="rg-error dl-notice">{notice}</p>}
     </>}
    </>}
   </section>
  </main>
  <footer className="lp-footer"><span>© 2026 1CE</span><nav>
   <Link to="/terms" target="_blank" rel="noopener noreferrer">Terms of Service</Link>
   <Link to="/privacy" target="_blank" rel="noopener noreferrer">Privacy Policy</Link>
  </nav><div className="lp-bars" aria-hidden="true"/></footer>
 </div>;
}
