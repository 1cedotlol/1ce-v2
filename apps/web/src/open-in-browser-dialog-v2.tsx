// T207: a download was asked for inside the browser of another app, which does
// not save files. Says so and offers every way out: a button, the link to copy
// and the menu of the app itself, because no button works in all of them.
import React,{useState} from 'react';
import {GlassDialogOverlayV2,GlassDialogSurfaceV2} from './glass-dialog-v2';
import './share-download-gate-v2.css';
import type {InAppBrowserV2} from './in-app-browser-v2';

type Props={browser:InAppBrowserV2;page:string;onClose:()=>void;
 /** Downloads here after all; offered only in an app the page does not know. */
 onHere:()=>void};
export default function OpenInBrowserDialogV2({browser,page,onClose,onHere}:Props){
 const [copy,setCopy]=useState<'copied'|'failed'|null>(null);
 const copyLink=async()=>{
  try{await navigator.clipboard.writeText(page);setCopy('copied');}
  catch{setCopy('failed');}
 };
 const copyLabel=copy==='copied'?'Link copied':'Copy link';
 return <GlassDialogOverlayV2 className="v2-download-gate"><GlassDialogSurfaceV2 onDismiss={onClose} role="dialog" aria-modal="true" aria-labelledby="v2-download-gate-title">
  <h2 id="v2-download-gate-title">Open in your browser to download</h2>
  <p className="v2-download-gate-lead">{browser.app?browser.app+' opened this page in its own browser, which does not save files.':'This page is open inside another app, which may not save files.'} Open it in Safari or Chrome and tap Download there.</p>
  <p className="v2-download-gate-notice">{browser.openUrl?'If the button does nothing, open':'Open'} the menu at the top of this screen (••• or ⋮) and choose your browser, or copy the link and paste it there.</p>
  {browser.openUrl&&<button type="button" className="v2-download-gate-more" onClick={()=>void copyLink()}>{copyLabel}</button>}
  {copy==='failed'&&<label>Copy this link<input readOnly value={page} onFocus={event=>event.currentTarget.select()}/></label>}
  {!browser.app&&<button type="button" className="v2-download-gate-more" onClick={()=>{onClose();onHere();}}>Download here anyway</button>}
  <footer><button type="button" onClick={onClose}>Not now</button>
   {browser.openUrl?<a className="v2-download-gate-open" href={browser.openUrl} target={browser.newWindow?'_blank':undefined} rel="noopener">Open in browser</a>
    :<button type="button" data-primary="" autoFocus onClick={()=>void copyLink()}>{copyLabel}</button>}</footer>
 </GlassDialogSurfaceV2></GlassDialogOverlayV2>;
}
