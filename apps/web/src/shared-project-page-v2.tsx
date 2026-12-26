import {useEffect,useState} from 'react';
import {Link,Navigate,useParams} from 'react-router-dom';
import {notifyV2DataChanged} from './data-refresh-v2';
import {validShareTokenV2,sharedProjectDestinationV2,rememberSharedReturnV2} from './shared-project-navigation-v2';
import SharedPackPageV2 from './shared-pack-page-v2';
import {fetchSharedLinkV2,withShareKeyV2,SharedLinkLockedErrorV2,type SharedLinkV2} from './shared-link-v2';
import SharedUnlockV2 from './shared-unlock-v2';
import {apiBase,apiRequest} from './api-client-v2';
import {contactProjectOfLinkV2} from './share-contact-v2';
import {DeleteDetailsDialogV2} from './share-download-gate-v2';
import {withVisitIdV2} from './listen-report-v2';

// The /shared/:token route: a signed-in viewer redeems the link and moves to the
// shared project; a guest gets the public pack page (or the password form).
export default function SharedProjectPageV2(){
 const {token}=useParams();
 const [result,setResult]=useState<{token:string;destination?:string;error?:string}|null>(null);
 const [guest,setGuest]=useState<{token:string;shared:SharedLinkV2}|null>(null);
 const [locked,setLocked]=useState<string|null>(null);
 const [attempt,setAttempt]=useState(0);
 const [deletingDetails,setDeletingDetails]=useState(false);
 useEffect(()=>{
  if(!validShareTokenV2(token)||!apiBase)return;
  setGuest(null);setLocked(null);
  const controller=new AbortController();
  void (async()=>{
   try{
    // A password link needs this tab's unlock key for the grant as well.
    const response=await apiRequest(withVisitIdV2(withShareKeyV2('/api/public/redeem/'+encodeURIComponent(token),token)),{method:'POST',cache:'no-store',signal:controller.signal});
    const data:unknown=await response.json().catch(()=>null);
    if(controller.signal.aborted)return;
    if(response.status===401){
     // A guest opening a shared pack or beat needs no account. A password link
     // asks for the password first (signed in or not).
     try{
      const shared=await fetchSharedLinkV2(token,controller.signal);
      if(controller.signal.aborted)return;
      setGuest({token,shared});return;
     }catch(error){
      if(controller.signal.aborted)return;
      if(error instanceof SharedLinkLockedErrorV2){setLocked(token);return;}
      // Someone who gave a name here stays on this page to delete it, instead of going to sign in.
      if(contactProjectOfLinkV2(token)){setResult({token,error:error instanceof Error?error.message:'Unable to open shared project.'});return;}
     }
     if(rememberSharedReturnV2(token))setResult({token,destination:'/login'});
     else setResult({token,error:'Sign in, then open the original link again.'});
     return;
    }
    if(!response.ok)throw Error(response.status===404?'This shared project is no longer available.':'Unable to access this shared project.');
    const destination=sharedProjectDestinationV2(data);
    if(!destination)throw Error('Invalid shared project response.');
    notifyV2DataChanged(['shares']);
    setResult({token,destination});
   }catch(error){
    if(!controller.signal.aborted)setResult({token,error:error instanceof Error?error.message:'Unable to open shared project.'});
   }
  })();
  return()=>controller.abort();
 },[token,attempt]);
 const current=result?.token===token?result:null;
 const sharedPack=guest!==null&&guest.token===token?guest.shared:null;
 if(token&&locked===token)return <SharedUnlockV2 token={token} onUnlocked={()=>setAttempt(value=>value+1)}/>;
 if(sharedPack&&token)return <SharedPackPageV2 token={token} manifest={sharedPack.project} link={sharedPack.link} downloadable={sharedPack.downloadable}/>;
 if(current?.destination)return <Navigate to={current.destination} replace/>;
 const error=!validShareTokenV2(token)?'Invalid share link.':!apiBase?'Shared projects are unavailable.':current?.error;
 // A visitor who gave a name and an e-mail can delete them after the link is gone.
 const details=error&&token?contactProjectOfLinkV2(token):null;
 return <div style={{minHeight:'100vh',background:'#0b0911',color:'#f6f4fa',padding:'100px 24px',textAlign:'center'}}>
  {error?<><p role="alert">{error}</p><p><Link to="/login">Sign in</Link></p>{details&&<button type="button" className="onece-shared-details" style={{color:'inherit'/* this page is dark in every theme */}} onClick={()=>setDeletingDetails(true)}>Delete my details</button>}
   {details&&deletingDetails&&<DeleteDetailsDialogV2 project={details} onClose={()=>setDeletingDetails(false)}/>}</>:<p role="status">Opening project…</p>}
 </div>;
}
