import React,{useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {RotateCcw} from 'lucide-react';
import ProjectCoverV2 from './project-cover-v2';
import CoverTemplateV2 from './cover-template-v2';
import {GlassDialogOverlayV2,GlassDialogSurfaceV2,GlassFileInputV2} from './glass-dialog-v2';
import {sendCover} from './project-action-dialog-v2';
import {
 COVER_PALETTE_V2,DEFAULT_COVER_STYLE_V2,coverColorCssV2,coverTemplatesForKindV2,
 coverTemplateKindForProjectV2,normalizeCoverStyleV2,resolveCoverColorV2,type CoverStyleV2
} from './cover-templates-v2';
import {canChooseTemplateV2,usePrivateTemplatesV2} from './private-templates-v2';
import {notifyV2DataChanged} from './data-refresh-v2';
import {apiBase,apiFetch} from './api-client-v2';
import './project-edit-dialog-v2.css';

export type EditProjectV2={kind:'beat'|'pack';id:string;title:string;cover_file_id:number|null;cover_style?:unknown;author?:string|null};
export type EditResultV2={title:string;coverFileId:number|null;coverStyle:CoverStyleV2|undefined};
type Props={project:EditProjectV2;userId?:number;onClose:()=>void;onSaved:(result:EditResultV2)=>void};

async function jsonRequest(path:string,method:string,body?:unknown){
 if(!apiBase)throw Error('API is not configured');
 return apiFetch(path,{method,cache:'no-store',json:body,error:'Unable to update project'});
}
const sameStyle=(a:CoverStyleV2,b:CoverStyleV2)=>a.color===b.color&&a.template===b.template&&a.showTitle===b.showTitle;
const styleKey=(style:CoverStyleV2)=>JSON.stringify(style);

/**
 * Space taken by the fixed player dock at the bottom of the screen (T127), so the
 * window fits above it with Save visible. Follows the dock as it appears, hides
 * or changes size.
 */
export function useDockSpace(){
 const [space,setSpace]=useState(0);
 useLayoutEffect(()=>{
  let frame=0,observed:Element|null=null;
  const resize=typeof ResizeObserver==='undefined'?null:new ResizeObserver(()=>schedule());
  const measure=()=>{
   frame=0;
   const dock=document.querySelector('.onece-player-dock');
   if(dock!==observed){if(observed)resize?.unobserve(observed);if(dock)resize?.observe(dock);observed=dock;}
   const top=dock?.getBoundingClientRect().top;
   const next=top===undefined||top>=window.innerHeight?0:Math.ceil(window.innerHeight-top);
   setSpace(current=>current===next?current:next);
  };
  function schedule(){if(!frame)frame=requestAnimationFrame(measure);}
  measure();
  const added=new MutationObserver(schedule);
  added.observe(document.body,{childList:true,subtree:true});
  window.addEventListener('resize',schedule);
  return()=>{cancelAnimationFrame(frame);added.disconnect();resize?.disconnect();window.removeEventListener('resize',schedule);};
 },[]);
 return space;
}

// One Edit window for a pack or a beat: name, cover, palette colour, cover
// template and with/without title. Rename and Change cover leave the context
// menu; this is the only place they live now.
export default function ProjectEditDialogV2({project,userId,onClose,onSaved}:Props){
 const templateKind=coverTemplateKindForProjectV2(project.kind);
 const originalStyle=useMemo(()=>normalizeCoverStyleV2(project.cover_style,templateKind),[project.cover_style,templateKind]);
 const [title,setTitle]=useState(project.title);
 const [style,setStyle]=useState<CoverStyleV2>(originalStyle);
 const [coverFileId,setCoverFileId]=useState<number|null>(project.cover_file_id);
 const [coverRemoved,setCoverRemoved]=useState(false);
 const [file,setFile]=useState<File|null>(null);
 const [previewUrl,setPreviewUrl]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const dockSpace=useDockSpace();
 useEffect(()=>{
  if(!file){setPreviewUrl('');return;}
  const url=URL.createObjectURL(file);setPreviewUrl(url);
  return()=>URL.revokeObjectURL(url);
 },[file]);
 const color=resolveCoverColorV2(style.color,project.id+':'+(userId??0),templateKind);
 const allowed=usePrivateTemplatesV2();
 // A project that already has a private template keeps it as a choice; the API accepts it there (T226).
 const templates=coverTemplatesForKindV2(templateKind).filter(entry=>entry.id===originalStyle.template||canChooseTemplateV2(entry.id,allowed));
 const changed=title.trim()!==project.title||file!==null||coverRemoved||!sameStyle(style,originalStyle);
 const reset=()=>{setTitle(project.title);setStyle({...DEFAULT_COVER_STYLE_V2});setCoverFileId(project.cover_file_id);setCoverRemoved(false);setFile(null);setError('')};
 const save=async(event:React.FormEvent)=>{
  event.preventDefault();
  if(busy)return;
  const name=title.trim();
  if(!name||name.length>180){setError('Name must be between 1 and 180 characters');return;}
  setBusy(true);setError('');
  try{
   let nextCover=coverFileId;
   if(file){nextCover=await sendCover(file);await jsonRequest('/api/library/projects/'+project.kind+'/'+project.id,'PATCH',{coverFileId:nextCover});}
   else if(coverRemoved){nextCover=null;await jsonRequest('/api/library/projects/'+project.kind+'/'+project.id,'PATCH',{coverFileId:null});}
   if(name!==project.title)await jsonRequest('/api/library/projects/'+project.kind+'/'+project.id,'PATCH',{title:name});
   if(!sameStyle(style,originalStyle))await jsonRequest('/api/library/projects/'+project.kind+'/'+project.id,'PATCH',{coverStyle:style});
   notifyV2DataChanged(['library','publications','saves','shares'],userId);
   onSaved({title:name,coverFileId:nextCover,coverStyle:styleKey(style)===styleKey(originalStyle)?project.cover_style as CoverStyleV2|undefined:style});
  }catch(caught){setError(caught instanceof Error?caught.message:'Unable to update project');}
  finally{setBusy(false);}
 };
 // On body, above the top bar, the cards and the open pack; it ends where the player starts.
 return createPortal(<GlassDialogOverlayV2 className="v2-edit-overlay" role="presentation"
  style={{'--v2-edit-dock':dockSpace+'px'} as React.CSSProperties} onMouseDown={event=>{if(event.target===event.currentTarget&&!busy)onClose()}}>
  <GlassDialogSurfaceV2 onDismiss={onClose} busy={busy} className="v2-edit-dialog" role="dialog" aria-modal="true" aria-labelledby="v2-edit-title">
   <header className="v2-edit-header"><div><h2 id="v2-edit-title">Edit</h2><p>{project.title} · {project.kind}</p></div><button type="button" aria-label="Close" disabled={busy} onClick={onClose}>×</button></header>
   <form className="v2-edit-body" onSubmit={event=>void save(event)}>
    <div className="v2-edit-columns v2-edit-scroll">
    <div className="v2-edit-left v2-edit-scroll">
    <div className="v2-edit-preview">
     <div className={'v2-edit-art'+(project.kind==='beat'?' is-disc':' is-frame')}>
      {previewUrl?<img src={previewUrl} alt="Selected cover"/>
       :<ProjectCoverV2 ownerId={userId} fileId={coverRemoved?null:coverFileId} title={title||project.title}
         className={project.kind==='beat'?'v2-project-disc-media':'v2-item-cover'} fallbackLogo={project.kind==='beat'}
         fallbackPackLogo={project.kind==='pack'} coverStyle={style} kind={project.kind} projectId={project.id}
         author={project.author} animateOnHover/>}
     </div>
     <div className="v2-edit-seg" role="group" aria-label="Title on artwork">
      <button type="button" aria-pressed={style.showTitle} className={style.showTitle?'is-on':''} disabled={busy} onClick={()=>setStyle(current=>({...current,showTitle:true}))}>With title</button>
      <button type="button" aria-pressed={!style.showTitle} className={!style.showTitle?'is-on':''} disabled={busy} onClick={()=>setStyle(current=>({...current,showTitle:false}))}>No title</button>
     </div>
     <p className="v2-edit-hint">The same artwork appears on Home, in the open pack, in the player and on the shared link.</p>
    </div>
    <div className="v2-edit-controls">
     <label className="v2-edit-block"><span>Name</span>
      <input aria-label="Project name" maxLength={180} value={title} disabled={busy} onChange={event=>setTitle(event.target.value)}/>
     </label>
     <div className="v2-edit-block"><span>Cover <em>JPG, PNG or WebP</em></span>
      <GlassFileInputV2 kind="cover" file={file} disabled={busy} onChange={value=>{setFile(value);if(value)setCoverRemoved(false)}}/>
      {(coverFileId!==null||file)&&<button type="button" className="v2-edit-link" disabled={busy} onClick={()=>{setFile(null);setCoverRemoved(true)}}>Remove cover</button>}
      {coverRemoved&&<p className="v2-edit-note" role="status">Cover will be removed.</p>}
     </div>
     <div className="v2-edit-block"><span>Color <em>used when there is no cover</em></span>
      <div className="v2-edit-swatches" role="group" aria-label="Cover colour">
       <button type="button" className={'v2-edit-swatch is-auto'+(style.color==='auto'?' is-on':'')} title="Automatic" aria-label="Automatic colour" aria-pressed={style.color==='auto'} disabled={busy} onClick={()=>setStyle(current=>({...current,color:'auto'}))}>Auto</button>
       {COVER_PALETTE_V2.map(entry=><button type="button" key={entry.id} className={'v2-edit-swatch'+(style.color===entry.id?' is-on':'')} style={{background:coverColorCssV2(entry)}} title={entry.name} aria-label={entry.name} aria-pressed={style.color===entry.id} disabled={busy} onClick={()=>setStyle(current=>({...current,color:entry.id}))}/>)}
      </div>
     </div>
     {error&&<p className="v2-edit-error" role="alert">{error}</p>}
    </div>
    </div>
    <div className="v2-edit-right">
     <div className="v2-edit-block v2-edit-template-block"><span>Template <em>{templates.length} options</em></span>
      <button type="button" className={'v2-edit-template is-none'+(style.template===null?' is-on':'')} aria-pressed={style.template===null} disabled={busy} onClick={()=>setStyle(current=>({...current,template:null}))}>
       <span className="v2-edit-template-art" style={{background:coverColorCssV2(color)}}><img src="/1ce-logo.png" alt=""/></span>
       <span>None (logo)</span>
      </button>
      <div className="v2-edit-templates v2-edit-scroll" role="group" aria-label="Cover templates">
       {templates.map(entry=>
        <button type="button" key={entry.id} className={'v2-edit-template'+(style.template===entry.id?' is-on':'')} aria-pressed={style.template===entry.id} disabled={busy} onClick={()=>setStyle(current=>({...current,template:entry.id}))}>
         <span className="v2-edit-template-art">
          <CoverTemplateV2 kind={templateKind} templateId={entry.id} color={color} title={title||project.title} author={project.author} showTitle={style.showTitle} fit="full"/>
         </span>
         <span>{entry.name}</span>
        </button>)}
      </div>
     </div>
    </div>
    </div>
    <footer className="v2-edit-footer">
     <button type="button" className="v2-edit-reset" disabled={busy} onClick={reset}><RotateCcw size={15}/> Reset</button>
     <div><button type="button" disabled={busy} onClick={onClose}>Cancel</button>
      <button type="submit" className="is-primary" disabled={busy||!changed}>{busy?'Saving…':'Save'}</button></div>
    </footer>
   </form>
  </GlassDialogSurfaceV2>
 </GlassDialogOverlayV2>,document.body);
}
