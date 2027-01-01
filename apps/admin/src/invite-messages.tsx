import {useEffect,useRef,useState} from 'react';
import {Check,Copy} from 'lucide-react';
import {AdminError,call,messageOf} from './api';

export type Approved={id:string;email:string;message:string};
/** The messages to send by hand, one per person. Takes the focus: the button that led here is gone. */
export function InviteMessagesV2({items,onClose}:{items:Approved[];onClose:()=>void}){
 const box=useRef<HTMLDivElement>(null);
 const [copied,setCopied]=useState<string|null>(null);
 useEffect(()=>{box.current?.focus();},[]);
 async function copy(item:Approved){
  try{await navigator.clipboard.writeText(item.message);setCopied(item.id);}catch{setCopied(null);}
 }
 const one=items.length===1;
 return <div className="ad-approval" role="status" tabIndex={-1} ref={box}>
  <div><b>Approved {one?items[0].email:items.length+' people'}.</b> No e-mail was sent. {one?'Copy this message and send it yourself:':'Copy each message and send it yourself:'}</div>
  {items.map(item=><div className="ad-message" key={item.id}>
   {!one&&<b>{item.email}</b>}
   <textarea readOnly aria-label={one?'Invite message':'Invite message for '+item.email} value={item.message} rows={3} onFocus={event=>event.currentTarget.select()}/>
   <div className="ad-approval-actions"><button type="button" className="ad-approve" aria-label={one?undefined:'Copy message for '+item.email} onClick={()=>void copy(item)}><Copy size={15}/>{copied===item.id?'Copied':'Copy message'}</button>{one&&<button type="button" className="ad-ghost-button" onClick={onClose}>Close</button>}</div>
  </div>)}
  {!one&&<div className="ad-approval-actions"><button type="button" className="ad-ghost-button" onClick={onClose}>Close</button></div>}
 </div>;
}

/** T235: the message of someone already approved, straight to the clipboard. Where the browser refuses that, onShow opens it. */
export function CopyInviteV2({id,email,onShow,onRefused}:{id:string;email:string;onShow:(item:Approved)=>void;onRefused:(text:string,changed:boolean)=>void}){
 const [state,setState]=useState<'idle'|'busy'|'copied'>('idle');
 async function copy(){
  if(state==='busy')return;
  setState('busy');
  try{
   const data=await call<{email:string;message:string}>('/api/admin/beta-requests/'+id+'/message');
   try{await navigator.clipboard.writeText(data.message);setState('copied');}
   catch{setState('idle');onShow({id,email:data.email,message:data.message});}
  }catch(caught){
   setState('idle');
   const known=caught instanceof AdminError?caught:null;
   // Without a code, 404 is an API from before this route.
   onRefused(known?.status===404&&!known.code?'The server cannot give this message yet. Try again later.':messageOf(caught),known?.code==='not_approved'||known?.code==='request_not_found');
  }
 }
 return <button type="button" className="ad-ghost-button" aria-label={(state==='copied'?'Copied the invite message for ':'Copy invite message for ')+email} aria-disabled={state==='busy'} onClick={()=>void copy()}>{state==='copied'?<Check size={15}/>:<Copy size={15}/>}{state==='copied'?'Copied':'Copy message'}</button>;
}
