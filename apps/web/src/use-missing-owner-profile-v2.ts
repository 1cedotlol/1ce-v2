// T225: a project shared in private opens over its owner's profile address, but
// since T223 the profile of an account that is not public answers 404. Closing
// such a project goes Home, never to a page that cannot load.
import {useEffect,useState} from 'react';
import {useNavigate} from 'react-router-dom';
import {apiBase,apiRequest} from './api-client-v2';
import {detailEntryDepthV2} from './use-detail-history-v2';

type OpenRequestV2={ownerId:number;kind:'beat'|'pack';id:string;nonce:number};

/** True when the open project's owner has no profile page to go back to. */
export function useMissingOwnerProfileV2({openRequest,profileRouteKey,viewerId,open,onChange}:{
 openRequest?:OpenRequestV2|null;profileRouteKey:string|null;viewerId?:number;
 /** A project detail is on screen. */
 open:boolean;onChange?:(missing:boolean)=>void;
}){
 const navigate=useNavigate();
 const [missing,setMissing]=useState(false);
 useEffect(()=>setMissing(false),[profileRouteKey]);
 useEffect(()=>{
  setMissing(false);
  // Only a link to /u/<number>?project= can stand on a profile that is not public.
  if(!apiBase||!openRequest||openRequest.ownerId===viewerId||profileRouteKey!==String(openRequest.ownerId))return;
  const controller=new AbortController();
  void apiRequest('/api/public/profile/'+openRequest.ownerId,{cache:'no-store',signal:controller.signal})
   .then(response=>{if(!controller.signal.aborted)setMissing(response.status===404)}).catch(()=>{});
  return()=>controller.abort();
 },[openRequest?.nonce]);
 useEffect(()=>{onChange?.(missing);return()=>onChange?.(false)},[missing,onChange]);
 useEffect(()=>{
  if(!missing||open)return;
  const leave=()=>navigate(viewerId?'/app/library':'/',{replace:true});
  // The closed detail may still be giving back its own history entry.
  if(!detailEntryDepthV2()){leave();return;}
  window.addEventListener('popstate',leave,{once:true});
  return()=>window.removeEventListener('popstate',leave);
 },[missing,open]);
 return missing;
}
