// T167: songs with vocals. Add a song on a beat, mark a beat as a song, change a
// song's beat or mark it as a beat again. The server checks every rule.
import React,{useEffect,useMemo,useState} from 'react';
import {GlassDialogOverlayV2,GlassDialogSurfaceV2,GlassFileInputV2} from './glass-dialog-v2';
import {apiBase,apiFetch} from './api-client-v2';
import {notifyV2DataChanged} from './data-refresh-v2';
import type {ContextProject,SongAction} from './project-action-dialog-v2';
import type {LibraryBeatV2} from './project-read-v2';
import './project-action-dialog-v2.css';

type SongPatchV2={trackType?:'beat'|'song';baseBeatId?:string|null;artistName?:string|null};

async function songRequest(path:string,method:string,body?:unknown){
 if(!apiBase)throw Error('API is not configured');
 return apiFetch(path,{method,cache:'no-store',json:body,error:'Unable to update the song'});
}

async function sendSongAudio(file:File):Promise<number>{
 const mime=/\.mp3$/i.test(file.name)?'audio/mpeg':/\.wav$/i.test(file.name)?'audio/wav':'';
 if(!mime||!file.size||file.size>150*1024*1024)throw Error('Use an MP3 or WAV up to 150 MB');
 const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
 const sha256=Array.from(new Uint8Array(digest),value=>value.toString(16).padStart(2,'0')).join('');
 const init=await songRequest('/api/library/files/init','POST',{kind:'audio',name:file.name,contentType:mime,size:file.size,sha256});
 const id=Number(init.id);
 if(!Number.isSafeInteger(id)||id<1)throw Error('Invalid audio upload reference');
 if(init.reused)return id;
 if(typeof init.uploadUrl!=='string'||!init.uploadUrl.startsWith('https://'))throw Error('Invalid upload URL');
 const put=await fetch(init.uploadUrl,{method:'PUT',headers:{'Content-Type':mime},body:file});
 if(!put.ok)throw Error('Could not upload the audio to private storage');
 const complete=await songRequest('/api/library/files/'+id+'/complete','POST');
 const finalized=Number(complete.id);
 if(!Number.isSafeInteger(finalized)||finalized<1)throw Error('Audio upload could not be verified');
 return finalized;
}

const headings:Record<SongAction,string>={'song-add':'Add song with vocals','mark-song':'Mark as song with vocals','change-beat':'Change beat','mark-beat':'Mark as beat'};

export default function SongLinkDialogV2({project,action,beats,userId,onClose,onDone}:{
 project:ContextProject;action:SongAction;beats:LibraryBeatV2[];userId?:number;
 onClose:()=>void;onDone:()=>void;
}){
 const row=beats.find(beat=>beat.id===project.id);
 const initialBase=action==='change-beat'?row?.base_beat_id??project.base_beat_id??'':'';
 const initialArtist=action==='change-beat'?row?.artist_name??project.artist_name??'':'';
 const [baseBeatId,setBaseBeatId]=useState(initialBase);
 const [artist,setArtist]=useState(initialArtist);
 const [title,setTitle]=useState('');
 const [file,setFile]=useState<File|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 // A song can only sit on a beat: never on itself or on another song.
 const options=useMemo(()=>beats.filter(beat=>beat.track_type!=='song'&&beat.id!==project.id).sort((a,b)=>a.title.localeCompare(b.title)),[beats,project.id]);
 const keepsHiddenBase=Boolean(initialBase)&&!options.some(beat=>beat.id===initialBase);
 const hiddenBaseLabel=(row?.base_beat_title||'Current beat')+(row?.base_beat_in_trash?' (in Trash)':'');
 const fileTitle=file?file.name.replace(/\.[^.]+$/,'').trim():'';
 const suggestedTitle=(artist.trim()?project.title+' (feat. '+artist.trim()+')':fileTitle).slice(0,180);
 useEffect(()=>{
  const handler=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!busy)onClose()};
  document.addEventListener('keydown',handler);
  return()=>document.removeEventListener('keydown',handler);
 },[busy,onClose]);
 async function submit(event:React.FormEvent){
  event.preventDefault();
  if(busy)return;
  setBusy(true);setError('');setNotice('');
  try{
   const root='/api/library/projects/beat/'+project.id;
   const artistName=artist.trim()||null;
   if(action==='song-add'){
    if(!file)throw Error('Choose an MP3 or WAV file');
    const name=title.trim()||suggestedTitle;
    if(!name)throw Error('Name must be between 1 and 180 characters');
    const audioFileId=await sendSongAudio(file);
    const created=await songRequest('/api/library/files/beats','POST',{title:name,audioFileId,trackType:'song',baseBeatId:project.id,artistName});
    // The same audio already exists as a song: the server keeps it unchanged.
    if(created?.reused){
     const existing=beats.find(beat=>beat.id===created.id);
     setNotice(existing?.base_beat_id===project.id?'This song is already on this beat.':'This audio is already a song in your library. Open it and use Change beat… to link it to this beat.');
     setFile(null);
     return;
    }
   }else if(action==='mark-beat'){
    await songRequest(root,'PATCH',{trackType:'beat'});
   }else if(action==='mark-song'){
    await songRequest(root,'PATCH',{trackType:'song',baseBeatId:baseBeatId||null,artistName});
   }else{
    // Without trackType the server only updates an item that is still a song.
    const body:SongPatchV2={};
    if(baseBeatId!==initialBase)body.baseBeatId=baseBeatId||null;
    if((artistName??'')!==initialArtist)body.artistName=artistName;
    if(!Object.keys(body).length){onDone();return;}
    await songRequest(root,'PATCH',body);
   }
   notifyV2DataChanged(['library'],userId);
   onDone();
  }catch(caught){setError(caught instanceof Error?caught.message:'Unable to update the song');}
  finally{setBusy(false);}
 }
 const picksBeat=action==='mark-song'||action==='change-beat';
 return <GlassDialogOverlayV2 className="v2-project-dialog-overlay" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget&&!busy)onClose()}}>
  <GlassDialogSurfaceV2 onDismiss={onClose} busy={busy} className="v2-project-dialog v2-song-dialog" role="dialog" aria-modal="true" aria-labelledby="v2-song-dialog-title">
   <header><h2 id="v2-song-dialog-title">{headings[action]}</h2><button type="button" aria-label="Close" onClick={onClose} disabled={busy}>×</button></header>
   <p className="v2-project-dialog-subtitle">{action==='song-add'?'On '+project.title:project.title}</p>
   <form onSubmit={event=>void submit(event)}>
    {action==='song-add'&&<>
     <GlassFileInputV2 kind="audio" file={file} disabled={busy} onChange={next=>{setFile(next);setNotice('')}}/>
     <label className="v2-project-dialog-field"><span className="v2-project-dialog-help">Title</span>
      <input aria-label="Song title" maxLength={180} value={title} placeholder={suggestedTitle||'Song title'} disabled={busy} onChange={event=>setTitle(event.target.value)}/></label>
    </>}
    {picksBeat&&<label className="v2-project-dialog-field"><span className="v2-project-dialog-help">Beat</span>
     <select aria-label="Beat" value={baseBeatId} disabled={busy} onChange={event=>setBaseBeatId(event.target.value)}>
      <option value="">No beat linked</option>
      {keepsHiddenBase&&<option value={initialBase}>{hiddenBaseLabel}</option>}
      {options.map(beat=><option key={beat.id} value={beat.id}>{beat.title}</option>)}
     </select></label>}
    {(action==='song-add'||picksBeat)&&<label className="v2-project-dialog-field"><span className="v2-project-dialog-help">Artist (optional)</span>
     <input aria-label="Artist" maxLength={80} value={artist} disabled={busy} onChange={event=>setArtist(event.target.value)}/></label>}
    {action==='mark-beat'
     ?<p className="v2-project-dialog-warning">This song becomes a regular beat again. Its beat link and artist are removed.</p>
     :<p className="v2-project-dialog-help">Songs with vocals stay private for now: they can't be published yet.</p>}
    {notice&&<p className="v2-project-dialog-help" role="status">{notice}</p>}
    {error&&<p className="v2-project-dialog-error" role="alert">{error}</p>}
    <footer><button type="button" disabled={busy} onClick={onClose}>{notice?'Close':'Cancel'}</button>
     <button type="submit" disabled={busy||(action==='song-add'&&!file)}>{busy?(action==='song-add'?'Uploading…':'Saving…'):action==='song-add'?'Add song':action==='mark-beat'?'Mark as beat':'Save'}</button>
    </footer>
   </form>
  </GlassDialogSurfaceV2>
 </GlassDialogOverlayV2>;
}
