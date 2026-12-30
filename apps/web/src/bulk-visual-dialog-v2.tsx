import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {RotateCcw} from 'lucide-react';
import {apiBase,apiFetch} from './api-client-v2';
import {bulkVisualBodiesV2,saveBulkVisualV2,sharedStyleValueV2,type BulkVisualItemV2,type BulkVisualPatchV2} from './bulk-visual-v2';
import CoverTemplateV2 from './cover-template-v2';
import {
 COVER_PALETTE_V2,DEFAULT_COVER_STYLE_V2,coverColorCssV2,coverTemplatesForKindV2,
 coverTemplateKindForProjectV2,normalizeCoverStyleV2,resolveCoverColorV2
} from './cover-templates-v2';
import {canChooseTemplateV2,usePrivateTemplatesV2} from './private-templates-v2';
import {notifyV2DataChanged} from './data-refresh-v2';
import {GlassDialogOverlayV2,GlassDialogSurfaceV2,GlassFileInputV2} from './glass-dialog-v2';
import {sendCover} from './project-action-dialog-v2';
import ProjectCoverV2 from './project-cover-v2';
import {useDockSpace} from './project-edit-dialog-v2';
import type {LibraryBeatV2} from './project-read-v2';
import './bulk-visual-dialog-v2.css';

const PREVIEWS=6;
const templateKind=coverTemplateKindForProjectV2('beat');

// The Edit window for several beats at once (T181): same artwork controls, no
// name. A control with nothing marked means the beats differ there.
export default function BulkVisualDialogV2({beats,userId,onClose,onSaved,onDone}:{
 beats:LibraryBeatV2[];userId?:number;onClose:()=>void;
 /** Called with every beat that was really saved, also after a partial failure. */
 onSaved:(items:BulkVisualItemV2[])=>void;onDone:()=>void;
}){
 const [items,setItems]=useState<BulkVisualItemV2[]>(()=>beats.map(beat=>({id:beat.id,coverFileId:beat.cover_file_id,style:normalizeCoverStyleV2(beat.cover_style,templateKind)})));
 const [patch,setPatch]=useState<BulkVisualPatchV2>({});
 const [file,setFile]=useState<File|null>(null),[previewUrl,setPreviewUrl]=useState('');
 const [coverRemoved,setCoverRemoved]=useState(false);
 const [busy,setBusy]=useState(false),[progress,setProgress]=useState(''),[error,setError]=useState('');
 const alive=useRef(true);
 const dockSpace=useDockSpace();
 useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[]);
 useEffect(()=>{
  if(!file){setPreviewUrl('');return;}
  const url=URL.createObjectURL(file);setPreviewUrl(url);
  return()=>URL.revokeObjectURL(url);
 },[file]);
 const color=sharedStyleValueV2(items,patch,'color'),template=sharedStyleValueV2(items,patch,'template'),showTitle=sharedStyleValueV2(items,patch,'showTitle');
 const allowed=usePrivateTemplatesV2();
 const first=beats[0],templates=coverTemplatesForKindV2(templateKind).filter(entry=>canChooseTemplateV2(entry.id,allowed));
 const sampleColor=resolveCoverColorV2(color??'auto',first.id+':'+(userId??0),templateKind);
 const covers=items.filter(item=>item.coverFileId!==null).length;
 const changed=file!==null||items.some(item=>bulkVisualBodiesV2(item,patch,coverRemoved?null:undefined).length>0);
 const set=(value:BulkVisualPatchV2)=>setPatch(current=>({...current,...value}));
 const reset=()=>{setPatch({...DEFAULT_COVER_STYLE_V2});setFile(null);setCoverRemoved(false);setError('')};
 const save=async(event:React.FormEvent)=>{
  event.preventDefault();
  if(busy||!changed)return;
  setBusy(true);setError('');setProgress(file?'Uploading cover…':'');
  try{
   if(!apiBase)throw Error('API is not configured');
   const cover=file?await sendCover(file):coverRemoved?null:undefined;
   const result=await saveBulkVisualV2({items,patch,cover,cancelled:()=>!alive.current,
    send:(id,body)=>apiFetch('/api/library/projects/beat/'+id,{method:'PATCH',cache:'no-store',json:body,error:'Unable to update beat'}),
    onProgress:(done,total)=>{if(alive.current)setProgress('Saving '+done+' of '+total+'…')}});
   if(result.changedIds.length)notifyV2DataChanged(['library','publications','saves','shares'],userId);
   if(!alive.current)return;
   setItems(result.items);
   if(result.changedIds.length)onSaved(result.items.filter(item=>result.changedIds.includes(item.id)));
   if(result.failed)setError(result.failed+(result.failed===1?' beat was':' beats were')+' not fully updated. Apply again to retry. ('+result.error+')');
   else onDone();
  }catch(caught){if(alive.current)setError(caught instanceof Error?caught.message:'Unable to update beats');}
  finally{if(alive.current){setBusy(false);setProgress('');}}
 };
 return createPortal(<GlassDialogOverlayV2 className="v2-edit-overlay" role="presentation"
  style={{'--v2-edit-dock':dockSpace+'px'} as React.CSSProperties} onMouseDown={event=>{if(event.target===event.currentTarget&&!busy)onClose()}}>
  <GlassDialogSurfaceV2 onDismiss={onClose} busy={busy} className="v2-edit-dialog" role="dialog" aria-modal="true" aria-labelledby="v2-bulk-visual-title">
   <header className="v2-edit-header"><div><h2 id="v2-bulk-visual-title">Edit</h2><p>{beats.length} beats selected</p></div><button type="button" aria-label="Close" disabled={busy} onClick={onClose}>×</button></header>
   <form className="v2-edit-body" onSubmit={event=>void save(event)}>
    <div className="v2-edit-columns v2-edit-scroll">
    <div className="v2-edit-left v2-edit-scroll">
    <div className="v2-edit-preview">
     <div className="v2-bulk-visual-grid">
      {beats.slice(0,PREVIEWS).map((beat,index)=><figure key={beat.id}>
       <div className="v2-edit-art is-disc">
        {previewUrl?<img src={previewUrl} alt="Selected cover"/>
         :<ProjectCoverV2 ownerId={userId} fileId={coverRemoved?null:items[index].coverFileId} title={beat.title} className="v2-project-disc-media" fallbackLogo
           coverStyle={{...items[index].style,...patch}} kind="beat" projectId={beat.id} animateOnHover/>}
       </div>
       <figcaption title={beat.title}>{beat.title}</figcaption>
      </figure>)}
     </div>
     {beats.length>PREVIEWS&&<p className="v2-edit-hint">and {beats.length-PREVIEWS} more</p>}
     <div className="v2-edit-seg" role="group" aria-label="Title on artwork">
      <button type="button" aria-pressed={showTitle===true} className={showTitle===true?'is-on':''} disabled={busy} onClick={()=>set({showTitle:true})}>With title</button>
      <button type="button" aria-pressed={showTitle===false} className={showTitle===false?'is-on':''} disabled={busy} onClick={()=>set({showTitle:false})}>No title</button>
     </div>
     <p className="v2-edit-hint">Only what you change here is applied to every selected beat.</p>
    </div>
    <div className="v2-edit-controls">
     <div className="v2-edit-block"><span>Cover <em>one image for all, JPG, PNG or WebP</em></span>
      <GlassFileInputV2 kind="cover" file={file} disabled={busy} onChange={value=>{setFile(value);if(value)setCoverRemoved(false)}}/>
      {covers>0&&!file&&!coverRemoved&&<p className="v2-edit-note">{covers} of {beats.length} beats {covers===1?'has its':'have their'} own cover image, which hides the color and template.</p>}
      {(covers>0||file)&&!coverRemoved&&<button type="button" className="v2-edit-link" disabled={busy} onClick={()=>{setCoverRemoved(!file);setFile(null)}}>{file?'Clear image':covers===1?'Remove cover':'Remove covers'}</button>}
      {coverRemoved&&<><p className="v2-edit-note" role="status">{covers===1?'1 cover':covers+' covers'} will be removed.</p>
       <button type="button" className="v2-edit-link" disabled={busy} onClick={()=>setCoverRemoved(false)}>Keep covers</button></>}
     </div>
     <div className="v2-edit-block"><span>Color <em>{color===undefined?'mixed':'used when there is no cover'}</em></span>
      <div className="v2-edit-swatches" role="group" aria-label="Cover colour">
       <button type="button" className={'v2-edit-swatch is-auto'+(color==='auto'?' is-on':'')} title="Automatic" aria-label="Automatic colour" aria-pressed={color==='auto'} disabled={busy} onClick={()=>set({color:'auto'})}>Auto</button>
       {COVER_PALETTE_V2.map(entry=><button type="button" key={entry.id} className={'v2-edit-swatch'+(color===entry.id?' is-on':'')} style={{background:coverColorCssV2(entry)}} title={entry.name} aria-label={entry.name} aria-pressed={color===entry.id} disabled={busy} onClick={()=>set({color:entry.id})}/>)}
      </div>
     </div>
    </div>
    </div>
    <div className="v2-edit-right">
     <div className="v2-edit-block v2-edit-template-block"><span>Template <em>{template===undefined?'mixed':templates.length+' options'}</em></span>
      <button type="button" className={'v2-edit-template is-none'+(template===null?' is-on':'')} aria-pressed={template===null} disabled={busy} onClick={()=>set({template:null})}>
       <span className="v2-edit-template-art" style={{background:coverColorCssV2(sampleColor)}}><img src="/1ce-logo.png" alt=""/></span>
       <span>None (logo)</span>
      </button>
      <div className="v2-edit-templates v2-edit-scroll" role="group" aria-label="Cover templates">
       {templates.map(entry=>
        <button type="button" key={entry.id} className={'v2-edit-template'+(template===entry.id?' is-on':'')} aria-pressed={template===entry.id} disabled={busy} onClick={()=>set({template:entry.id})}>
         <span className="v2-edit-template-art">
          <CoverTemplateV2 kind={templateKind} templateId={entry.id} color={sampleColor} title={first.title} showTitle={showTitle??true} fit="full"/>
         </span>
         <span>{entry.name}</span>
        </button>)}
      </div>
     </div>
    </div>
    </div>
    {error&&<p className="v2-edit-error v2-bulk-visual-status" role="alert">{error}</p>}
    <footer className="v2-edit-footer">
     <button type="button" className="v2-edit-reset" disabled={busy} onClick={reset}><RotateCcw size={15}/> Reset</button>
     <div><button type="button" disabled={busy} onClick={onClose}>Cancel</button>
      <button type="submit" className="is-primary" disabled={busy||!changed}>{busy?progress||'Saving…':'Apply to '+beats.length+' beats'}</button></div>
    </footer>
   </form>
  </GlassDialogSurfaceV2>
 </GlassDialogOverlayV2>,document.body);
}
