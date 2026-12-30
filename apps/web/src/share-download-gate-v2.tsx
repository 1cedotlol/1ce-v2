// T201: what a visitor sees when the owner asks for something before a download:
// a name and an e-mail, or a 1CE account. The same dialogs serve the share-link
// page and the app; listening is never asked for anything.
import React,{useState} from 'react';
import {GlassDialogOverlayV2,GlassDialogSurfaceV2} from './glass-dialog-v2';
import './share-download-gate-v2.css';
import {projectOwnerLabelV2,useProjectAuthorV2} from './pack-detail-metadata-v2';
import type {ProjectOwnerV2} from './project-read-v2';
import {rememberSharedReturnV2} from './shared-project-navigation-v2';
import {deleteContactDetailsV2,saveContactKeyV2,sendContactV2,type ContactProjectV2} from './share-contact-v2';

export type DownloadGateV2={
 access:'contact'|'account';project:ContactProjectV2;
 /** Who made the link; undefined looks the name up in the public profile. */
 owner?:string|null;
 /** Where the form goes, and what goes with it. */
 path:string;body?:Record<string,unknown>;
 name?:string;
 /** The share token on the guest page, to come back after signing in. */
 link?:string;
 /** Runs the download that was asked for. */
 resume:()=>void;
};
/** The gate of a signed-in person, who has the project open in the app. */
export const appDownloadGateV2=(project:ContactProjectV2,access:'contact'|'account',resume:()=>void,name?:string,owner?:ProjectOwnerV2):DownloadGateV2=>
 ({access,project,owner:owner&&projectOwnerLabelV2(owner),path:'/api/activity/contact',body:{...project},name,resume});

export default function DownloadGateDialogV2({gate,onClose}:{gate:DownloadGateV2;onClose:()=>void}){
 const known=gate.owner!==undefined,author=useProjectAuthorV2(known?undefined:gate.project.ownerId);
 const owner=known?gate.owner:author;
 return gate.access==='account'?<SignInFirst gate={gate} owner={owner} onClose={onClose}/>:<ContactForm gate={gate} owner={owner} onClose={onClose}/>;
}

type StepV2={gate:DownloadGateV2;owner?:string|null;onClose:()=>void};
function ContactForm({gate,owner,onClose}:StepV2){
 const [name,setName]=useState(gate.name??''),[email,setEmail]=useState(''),[website,setWebsite]=useState('');
 const [accepted,setAccepted]=useState(false);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const submit=async(event:React.FormEvent)=>{
  event.preventDefault();
  if(busy)return;
  setBusy(true);setError('');
  try{
   saveContactKeyV2(gate.project,await sendContactV2(gate.path,{...gate.body,name,email,website}),gate.link);
   onClose();gate.resume();
  }catch(caught){setError(caught instanceof Error?caught.message:'Unable to send your name and e-mail');setBusy(false);}
 };
 return <GlassDialogOverlayV2 className="v2-download-gate"><GlassDialogSurfaceV2 as="form" busy={busy} onDismiss={onClose}
  role="dialog" aria-modal="true" aria-labelledby="v2-download-gate-title" onSubmit={event=>void submit(event as React.FormEvent)}>
  <h2 id="v2-download-gate-title">Name and e-mail to download</h2>
  <p className="v2-download-gate-lead">{owner||'The person who made this link'} asks who is downloading. Listening stays free.</p>
  <label>Name<input name="name" autoComplete="name" autoFocus required maxLength={80} value={name} disabled={busy} onChange={event=>setName(event.target.value)}/></label>
  <label className="v2-download-gate-trap" aria-hidden="true">Website<input name="website" tabIndex={-1} autoComplete="off" value={website} onChange={event=>setWebsite(event.target.value)}/></label>
  <label>E-mail<input name="email" type="email" autoComplete="email" required maxLength={254} value={email} disabled={busy} onChange={event=>setEmail(event.target.value)}/></label>
  <p className="v2-download-gate-notice">Your name and e-mail go to {owner?owner+', who made this link,':'the person who made this link'} to know who downloaded and to contact you. 1CE does not check them and does not e-mail you. They are deleted after 12 months, or earlier if you delete them here. Backup copies are gone within 28 days after that.</p>
  <label className="v2-download-gate-accept"><input type="checkbox" required checked={accepted} disabled={busy} onChange={event=>setAccepted(event.target.checked)}/><span>I accept this use of my name and e-mail</span></label>
  {error&&<p className="v2-download-gate-error" role="alert">{error}</p>}
  <footer><button type="button" disabled={busy} onClick={onClose}>Not now</button><button type="submit" disabled={busy}>{busy?'Sending…':'Send and download'}</button></footer>
 </GlassDialogSurfaceV2></GlassDialogOverlayV2>;
}

function SignInFirst({gate,owner,onClose}:StepV2){
 return <GlassDialogOverlayV2 className="v2-download-gate"><GlassDialogSurfaceV2 onDismiss={onClose} role="dialog" aria-modal="true" aria-labelledby="v2-download-gate-title">
  <h2 id="v2-download-gate-title">Sign in to download</h2>
  <p className="v2-download-gate-lead">{owner||'The person who made this link'} asks for a 1CE account to download. Listening stays free.</p>
  <p className="v2-download-gate-notice">New to 1CE? It is invite-only for now. <a href="/register">Request an invite</a></p>
  <footer><button type="button" onClick={onClose}>Not now</button>
   <button type="button" data-primary="" autoFocus onClick={()=>{if(gate.link)rememberSharedReturnV2(gate.link);window.location.assign('/login');}}>Sign in</button></footer>
 </GlassDialogSurfaceV2></GlassDialogOverlayV2>;
}

/** The visitor deletes the name and the e-mail they gave for a project. */
export function DeleteDetailsDialogV2({project,onClose}:{project:ContactProjectV2;onClose:()=>void}){
 const [state,setState]=useState<'ask'|'busy'|'done'>('ask'),[error,setError]=useState('');
 const remove=async()=>{
  setState('busy');setError('');
  try{await deleteContactDetailsV2(project);setState('done');}
  catch{setState('ask');setError('Unable to delete your details. Try again.');}
 };
 return <GlassDialogOverlayV2 className="v2-download-gate"><GlassDialogSurfaceV2 busy={state==='busy'} onDismiss={onClose} role="dialog" aria-modal="true" aria-labelledby="v2-download-gate-title">
  <h2 id="v2-download-gate-title">Delete my details</h2>
  {state==='done'?<><p role="status">Your details were deleted. The next download asks again.</p>
   <footer><button type="button" data-primary="" autoFocus onClick={onClose}>Done</button></footer></>
  :<><p>This deletes the name and e-mail you gave to download this project.</p>
   {error&&<p className="v2-download-gate-error" role="alert">{error}</p>}
   <footer><button type="button" disabled={state==='busy'} onClick={onClose}>Cancel</button><button type="button" className="danger" disabled={state==='busy'} onClick={()=>void remove()}>{state==='busy'?'Deleting…':'Delete'}</button></footer></>}
 </GlassDialogSurfaceV2></GlassDialogOverlayV2>;
}
