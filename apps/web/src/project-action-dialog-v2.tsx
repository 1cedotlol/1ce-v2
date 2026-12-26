import React,{useEffect,useState} from 'react';
import {notifyV2DataChanged} from './data-refresh-v2';
import {downloadOwnedStemsV2} from './owner-download-v2';
import {useOwnedStemsV2} from './use-owned-stems-v2';
import './project-action-dialog-v2.css';
import {GlassDialogOverlayV2,GlassDialogSurfaceV2,GlassFileInputV2} from './glass-dialog-v2';
import ProjectCoverV2 from './project-cover-v2';
import {Check,Plus} from 'lucide-react';
import {apiBase,apiFetch} from './api-client-v2';

export type ContextProject={kind:'beat'|'pack';id:string;title:string;cover_file_id?:number|null;cover_style?:unknown;author?:string|null;track_type?:'beat'|'song';base_beat_id?:string|null;artist_name?:string|null;wav_file_id?:number|null};
export type SongAction='song-add'|'mark-song'|'change-beat'|'mark-beat';
export type ProjectAction='add'|'folder'|'edit'|'share'|'versions'|'rename'|'cover'|'stems'|'delete'|SongAction;
export const isSongActionV2=(action:ProjectAction):action is SongAction=>action==='song-add'||action==='mark-song'||action==='change-beat'||action==='mark-beat';
export type ChangedProject={action:ProjectAction;source:ContextProject;title?:string;coverFileId?:number|null;targetPackId?:string;newPackId?:string};
type PackOption={id:string;title:string;track_count:number;cover_file_id?:number|null;cover_style?:unknown};

async function jsonRequest(path:string,method:string,body?:unknown){
 if(!apiBase)throw Error('API is not configured');
 return apiFetch(path,{method,cache:'no-store',json:body,error:'Unable to update project'});
}
export async function sendCover(file:File){
 const extension=file.name.toLowerCase().split('.').pop();
 const allowed:Record<string,string[]>={'image/jpeg':['jpg','jpeg'],'image/png':['png'],'image/webp':['webp']};
 if(!allowed[file.type]?.includes(extension||''))throw Error('Use a JPG, PNG or WebP image with the matching file extension');
 if(!file.size||file.size>15*1024*1024)throw Error('Cover must be between 1 byte and 15 MB');
 const bytes=await file.arrayBuffer();
 const digest=await crypto.subtle.digest('SHA-256',bytes);
 const sha256=Array.from(new Uint8Array(digest),value=>value.toString(16).padStart(2,'0')).join('');
 const init=await jsonRequest('/api/library/files/init','POST',{kind:'cover',name:file.name,contentType:file.type,size:file.size,sha256});
 if(init.reused)return Number(init.id);
 const result=await fetch(init.uploadUrl,{method:'PUT',headers:{'Content-Type':file.type},body:file});
 if(!result.ok)throw Error('Cover could not be uploaded to private storage');
 const complete=await jsonRequest('/api/library/files/'+init.id+'/complete','POST');
 return Number(complete.id);
}

async function sendStems(file:File):Promise<number>{
 if(!/\.zip$/i.test(file.name)||!file.size||file.size>250*1024*1024)throw Error('Use a ZIP up to 250 MB for stems');
 const bytes=await file.arrayBuffer();
 const digest=await crypto.subtle.digest('SHA-256',bytes);
 const sha256=Array.from(new Uint8Array(digest),value=>value.toString(16).padStart(2,'0')).join('');
 const mime='application/zip';
 const init=await jsonRequest('/api/library/files/init','POST',{
  kind:'stems',name:file.name,contentType:mime,size:file.size,sha256
 });
 const id=Number(init.id);
 if(!Number.isSafeInteger(id)||id<1)throw Error('Invalid stems upload reference');
 if(init.reused)return id;
 if(typeof init.uploadUrl!=='string'||!init.uploadUrl.startsWith('https://'))throw Error('Invalid upload URL');
 const put=await fetch(init.uploadUrl,{method:'PUT',headers:{'Content-Type':mime},body:file});
 if(!put.ok)throw Error('Could not upload stems to private storage');
 const complete=await jsonRequest('/api/library/files/'+id+'/complete','POST');
 const finalized=Number(complete.id);
 if(!Number.isSafeInteger(finalized)||finalized<1)throw Error('Stems upload could not be verified');
 return finalized;
}
export default function ProjectActionDialogV2({
 project,action,packs,userId,onClose,onChanged
}:{
 project:ContextProject;action:ProjectAction;packs:PackOption[];userId?:number;
 onClose:()=>void;onChanged:(change:ChangedProject)=>void;
}){
 const [title,setTitle]=useState(action==='rename'?project.title:project.title+' pack');
 const [destination,setDestination]=useState('');
 const [targetPackId,setTargetPackId]=useState('');
 const [file,setFile]=useState<File|null>(null);
 const [removeCover,setRemoveCover]=useState(false);
 const {state:stems,refresh:refreshStems}=useOwnedStemsV2(action==='stems'?project.id:undefined);
 const canUploadStems=stems.status==='ready'&&stems.fileId===null;
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const existing=packs.filter(p=>p.id!==project.id);
 const downloadStems=async()=>{
  if(busy||stems.status!=='ready'||stems.fileId===null)return;
  setBusy(true);setError('');
  try{await downloadOwnedStemsV2(stems.fileId,project.title)}
  catch(caught){
   setError(caught instanceof Error?caught.message:'Unable to download stems');
   refreshStems();
  }
  finally{setBusy(false)};
 };
 useEffect(()=>{
  const handler=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!busy)onClose()};
  document.addEventListener('keydown',handler);
  return()=>document.removeEventListener('keydown',handler);
 },[busy,onClose]);
 async function submit(event:React.FormEvent){
  event.preventDefault();
  if(busy||(action==='stems'&&(!canUploadStems||!file)))return;
  setBusy(true);setError('');
  try{
   const root='/api/library/projects/';
   let change:ChangedProject={action,source:project};
   if(action==='rename'){
    const name=title.trim();
    if(!name||name.length>180)throw Error('Name must be between 1 and 180 characters');
    await jsonRequest(root+project.kind+'/'+project.id,'PATCH',{title:name});
    change={...change,title:name};
   }else if(action==='cover'){
    if(!file&&!removeCover)throw Error('Choose an image or remove the existing cover');
    const coverFileId=removeCover?null:await sendCover(file!);
    await jsonRequest(root+project.kind+'/'+project.id,'PATCH',{coverFileId});
    change={...change,coverFileId};
   }else if(action==='stems'){
    const stemsFileId=await sendStems(file!);
    try{
     // T167: the server refuses stems when the item type changed meanwhile.
     await jsonRequest(root+'beat/'+project.id+'/stems-attach','POST',{stemsFileId,expectedTrackType:project.track_type==='song'?'song':'beat'});
    }finally{
     // Recheck before allowing another upload even if the response was lost.
     setFile(null);
     refreshStems();
    }
    notifyV2DataChanged(['library'],userId);
    return;
   }else if(action==='delete'){
    await jsonRequest(root+project.kind+'/'+project.id,'DELETE');
   }else if(destination==='new'){
    const name=title.trim();
    if(!name||name.length>180)throw Error('Name must be between 1 and 180 characters');
    const result=await jsonRequest(root+'packs/from','POST',{title:name,sourceKind:project.kind,sourceId:project.id});
    change={...change,newPackId:result.id};
   }else if(destination==='existing'){
    if(!targetPackId)throw Error('Choose an existing pack');
    await jsonRequest(root+'pack/'+targetPackId+'/add','POST',{sourceKind:project.kind,sourceId:project.id});
    change={...change,targetPackId};
   }else throw Error('Choose a destination');
   notifyV2DataChanged(['library','publications','saves','shares'],userId);
   onChanged(change);
  }catch(err){setError(err instanceof Error?err.message:'Unable to update project');}
  finally{setBusy(false);}
 }
 const stemsLabel=stems.status!=='ready'?'Stems':canUploadStems?'Upload Stems':'Download Stems';
 const actionLabel=action==='rename'?'Rename':action==='cover'?'Change cover':action==='stems'?stemsLabel:action==='delete'?(project.kind==='beat'?'Delete beat':'Delete pack'):action==='add'&&destination==='new'?'Create pack':'Add to';
 return <GlassDialogOverlayV2 className="v2-project-dialog-overlay" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget&&!busy)onClose()}}>
  <GlassDialogSurfaceV2 onDismiss={onClose} busy={busy} className="v2-project-dialog" role="dialog" aria-modal="true" aria-labelledby="v2-project-dialog-title">
   <header><h2 id="v2-project-dialog-title">{actionLabel}</h2><button type="button" aria-label="Close" onClick={onClose} disabled={busy}>×</button></header>
   {action!=='rename'&&<p className="v2-project-dialog-subtitle">{project.title}</p>}
   <form onSubmit={event=>void submit(event)}>
    {action==='rename'&&<label className="v2-project-dialog-field"><input aria-label="Project name" required autoFocus onFocus={event=>event.currentTarget.select()} maxLength={180} value={title} disabled={busy} onChange={event=>setTitle(event.target.value)}/></label>}
    {action==='add'&&<>
     {destination==='new'?<>
      <label className="v2-project-dialog-field"><input aria-label="Pack name" required autoFocus onFocus={event=>event.currentTarget.select()} maxLength={180} value={title} disabled={busy} onChange={event=>setTitle(event.target.value)}/></label>
      <button className="v2-project-dialog-back" type="button" disabled={busy} onClick={()=>setDestination('')}>Back to packs</button>
     </>:<>
      <button className="v2-project-dialog-new" type="button" disabled={busy} onClick={()=>{setDestination('new');setTargetPackId('')}}><Plus size={17}/> New pack</button>
      <div className="v2-glass-pack-list">{existing.map(pack=><button type="button" key={pack.id} disabled={busy} aria-pressed={targetPackId===pack.id} onClick={()=>{setDestination('existing');setTargetPackId(pack.id)}}>
       <ProjectCoverV2 ownerId={userId} fileId={pack.cover_file_id} title={pack.title} className="v2-glass-pack-cover" fallbackPackLogo coverStyle={pack.cover_style} kind="pack" projectId={pack.id}/>
       <span className="v2-glass-pack-meta"><strong>{pack.title}</strong><small>{pack.track_count} {pack.track_count===1?'track':'tracks'}</small></span>
       {targetPackId===pack.id&&<Check size={16}/>}
      </button>)}</div>
      {!existing.length&&<p className="v2-project-dialog-help">No other packs yet.</p>}
     </>}

    </>}
    {action==='cover'&&<>
     <GlassFileInputV2 kind="cover" file={file} disabled={busy||removeCover} onChange={setFile}/>
     {project.cover_file_id!=null&&<label className="v2-project-dialog-option"><input type="checkbox" checked={removeCover} disabled={busy} onChange={event=>{setRemoveCover(event.target.checked);if(event.target.checked)setFile(null)}}/> Remove current cover</label>}

    </>}
    {action==='stems'&&<>
     <p className="v2-project-dialog-help">Stems are private to you.</p>
     {project.track_type==='song'&&<p className="v2-project-dialog-help">These are the song's own stems. The beat's stems stay on the beat.</p>}
     {stems.status==='loading'&&<p className="v2-project-dialog-help" role="status">Checking stems…</p>}
     {stems.status==='error'&&<p className="v2-project-dialog-error" role="alert">{stems.message}</p>}
     {canUploadStems&&<>
      <GlassFileInputV2 kind="stems" file={file} disabled={busy} onChange={setFile}/>
     </>}
    </>}
    {action==='delete'&&<p className="v2-project-dialog-warning">
     {project.kind==='beat'
      ?'Move this beat to Trash? It will disappear from Home, Catalog, Saves, and playback. Other beats in its packs remain available.'
      :'Move this pack to Trash? Beats that exist only inside this pack move to Trash with it. Beats visible individually or used by other active packs are preserved.'}
     {' '}You can restore it in Settings → Trash for 30 days. Empty Trash permanently removes deleted projects and unreferenced media. Publishing and sharing are revoked.
    </p>}
    {error&&<p className="v2-project-dialog-error" role="alert">{error}</p>}
    <footer><button type="button" disabled={busy} onClick={onClose}>{action==='stems'&&!canUploadStems?'Close':'Cancel'}</button>
     {action==='stems'&&stems.status==='error'&&<button type="button" onClick={()=>{setError('');refreshStems()}}>Retry</button>}
     {action==='stems'&&stems.status==='ready'&&!canUploadStems&&<button type="button" data-primary="" disabled={busy} onClick={()=>void downloadStems()}>{busy?'Downloading…':'Download Stems'}</button>}
     {(action!=='stems'||canUploadStems)&&<button type="submit" className={action==='delete'?'danger':''} disabled={busy||(action==='add'&&!destination)||(action==='cover'&&!file&&!removeCover)||(action==='stems'&&!file)}>{busy?'Saving…':action==='delete'?'Move to Trash':action==='add'?(destination==='new'?'Create':'Add'):action==='cover'?'Save cover':action==='stems'?'Upload Stems':'Save'}</button>}
    </footer>
   </form>
  </GlassDialogSurfaceV2>
 </GlassDialogOverlayV2>;
}
