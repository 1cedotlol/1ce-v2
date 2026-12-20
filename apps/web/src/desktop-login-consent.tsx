import {useEffect,useState} from 'react';
import {Link,useSearchParams} from 'react-router-dom';
import {isAccountUserV2,type AccountUserV2} from './account-identity-v2';
import {apiBase,apiRequest} from './api-client-v2';
import './desktop-login-consent.css';

// T165: signing in to 1CE Desktop. The Desktop opens this page in the default
// browser with a PKCE challenge, a state and the port it listens on. With the web
// session already here, one click asks the API for a short single-use code and
// hands it to http://127.0.0.1:<port>/callback; the Desktop trades it for its own
// session. Cancel tells the Desktop with error=access_denied. No token is shown.
const codePattern=/^[A-Za-z0-9_-]{43}$/;
const FAILED='Unable to authorize 1CE Desktop.';

export default function DesktopLoginConsent(){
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

 function returnToDesktop(result:{code:string}|{error:'access_denied'}){
  const callback=new URL('http://127.0.0.1:'+port+'/callback');
  for(const [key,value] of Object.entries(result))callback.searchParams.set(key,value);
  callback.searchParams.set('state',state);
  window.location.replace(callback.href);
 }

 async function authorize(){
  if(!valid||!apiBase||!account||account.web_beta||sending)return;
  setSending(true);
  setNotice('');
  try{
   const response=await apiRequest('/auth/desktop/authorize',{
    method:'POST',json:{codeChallenge:challenge,accountId:account.id}
   });
   const data=await response.json().catch(()=>({}));
   if(response.status===401){setAccount(null);throw Error('Your session ended. Sign in and return to this tab.');}
   if(!response.ok||typeof data?.code!=='string'||!codePattern.test(data.code)){
    throw Error(typeof data?.error==='string'&&data.error?data.error:FAILED);
   }
   returnToDesktop({code:data.code});
  }catch(error){
   setNotice(error instanceof Error&&error.message?error.message:FAILED);
   setSending(false);
  }
 }

 const usable=valid&&!!apiBase;
 return <section className="auth-card">
  <h1>{account?.web_beta?'1CE Desktop unavailable':'Sign in to 1CE Desktop'}</h1>
  {!usable?<p>Open sign-in again from 1CE Desktop.</p>:<>
   {account?.web_beta
    ?<p>1CE Desktop sign-in is not available for beta accounts yet. <Link to="/app/library">Go to library</Link></p>
    :<p>1CE Desktop will be able to open and change your library. It can't publish, manage your account or create API keys. Sign it out at any time in Settings.</p>}
   {account===null&&<p><Link to="/login" target="_blank" rel="noopener noreferrer">Sign in</Link> and return to this tab.</p>}
   {account&&!account.web_beta&&<p>Signing in as <strong>{account.email}</strong></p>}
   <div className="desktop-login-actions">
    {account&&!account.web_beta&&<button className="button" type="button" disabled={sending} onClick={()=>void authorize()}>
     {sending?'Authorizing…':'Authorize 1CE Desktop'}
    </button>}
    <button className="button is-secondary" type="button" disabled={sending} onClick={()=>returnToDesktop({error:'access_denied'})}>Cancel</button>
   </div>
   {notice&&<p role="alert">{notice}</p>}
  </>}
 </section>;
}
