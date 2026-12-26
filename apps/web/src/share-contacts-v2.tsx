// T201: the names and e-mails people gave to download from a share link.
// Owner only; it is the Contacts view of the Activity tab in the Share window.
import React,{useEffect,useState} from 'react';
import {Trash2} from 'lucide-react';
import {apiFetch} from './api-client-v2';
import {count,line,timeAgo} from './share-listens-v2';

type ContactV2={id:string;name:string;email:string;createdAt:string;downloads:number;link:{recipient:string|null}|null};
type ContactsV2={retentionMonths:number;total:number;truncated:boolean;contacts:ContactV2[]};

export default function ShareContactsV2({root,onDeleted}:{root:string;onDeleted:()=>void}){
 const [data,setData]=useState<ContactsV2|null>(null);
 const [failed,setFailed]=useState(false),[attempt,setAttempt]=useState(0);
 /** The contact id, or 'all', that waits for a yes. */
 const [asking,setAsking]=useState<string|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const url=root+'/contacts';
 useEffect(()=>{
  let live=true;
  setFailed(false);
  apiFetch<ContactsV2>(url,{cache:'no-store'}).then(value=>{
   if(!live)return;
   if(!Array.isArray(value.contacts))throw Error('Invalid contacts');
   setData(value);
  }).catch(()=>{if(live)setFailed(true)});
  return()=>{live=false};
 },[url,attempt]);
 const remove=async(id:string)=>{
  if(busy)return;
  setBusy(true);setError('');
  try{
   await apiFetch(id==='all'?url:url+'/'+id,{method:'DELETE'});
   setAsking(null);setAttempt(attempt+1);onDeleted();
  }catch{setError('Unable to delete. Try again.');}
  finally{setBusy(false);}
 };
 const confirm=(id:string,label:string)=><span className="v2-share-confirm" role="group" aria-label={label}>
  <button type="button" className="v2-share-dl is-off" disabled={busy} onClick={()=>setAsking(null)}>Cancel</button>
  <button type="button" className="v2-share-dl is-danger" autoFocus disabled={busy} onClick={()=>void remove(id)}>{busy?'Deleting…':'Delete'}</button>
 </span>;
 if(failed)return <p className="v2-share-help" role="alert">Unable to load the contacts. <button type="button" className="v2-share-dl" onClick={()=>setAttempt(attempt+1)}>Try again</button></p>;
 if(!data)return <p className="v2-share-help" role="status">Loading…</p>;
 if(!data.contacts.length)return <p className="v2-share-help">No contacts. People who give a name and e-mail to download appear here.</p>;
 return <>
  <p className="v2-share-help">Not verified: anyone can type any name or e-mail.{data.truncated&&' Showing the latest '+data.contacts.length+' of '+data.total+'.'}</p>
  <div className="v2-share-events">{data.contacts.map(contact=><div className="v2-share-person" key={contact.id}>
   <span className="v2-share-avatar" aria-hidden="true">{contact.name.charAt(0).toUpperCase()}</span>
   <div className="v2-share-person-name"><b>{contact.name}</b><small className="v2-share-email">{contact.email}</small>
    <small>{line(contact.downloads>0?count(contact.downloads,'download'):'no downloads yet',contact.link?.recipient&&'via '+contact.link.recipient+"'s link",timeAgo(contact.createdAt))}</small></div>
   {asking===contact.id?confirm(contact.id,'Delete '+contact.name+'?')
    :<button type="button" className="v2-share-remove" aria-label={'Delete '+contact.name} disabled={busy} onClick={()=>{setError('');setAsking(contact.id)}}><Trash2 size={15}/></button>}
  </div>)}</div>
  {error&&<p className="v2-share-error" role="alert">{error}</p>}
  <div className="v2-share-contacts-foot"><p className="v2-share-help">Names and e-mails are deleted after {data.retentionMonths} months. The download count stays.</p>
   {asking==='all'?confirm('all','Delete all contacts?')
    :<button type="button" className="v2-share-dl is-danger" disabled={busy} onClick={()=>{setError('');setAsking('all')}}>Delete all</button>}</div>
 </>;
}
