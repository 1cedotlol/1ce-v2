// Visual/interaction port of v1 src/upload/LibraryUploadPage.jsx.
// NO v1 backend, bearer session, uploads or external video publishing.
import React,{lazy,Suspense,useEffect,useMemo,useRef,useState} from 'react';
import {Globe2} from 'lucide-react';
import {useLocation,useNavigate} from 'react-router-dom';
import './library-upload-v1.css';
import {notifyV2DataChanged} from './data-refresh-v2';
import {fetchLibraryPackTracksV2} from './library-home-api-v2';
import {apiBase,apiFetch,apiRequest} from './api-client-v2';
import type {LibraryBeatV2,LibraryPackV2} from './project-read-v2';
import {importPackTrackV2,type PackImportTrackV2} from './pack-import-tracks-v2';
// The multi-platform upload and its video editor download only when the Upload tab opens.
const MultiPlatformUploadV2=lazy(()=>import('./multi-platform-upload-v2'));
const audioPattern=/\.(mp3|wav)$/i;
const fileTitle=(file:File)=>file.name.replace(/\.[^.]+$/,'').replace(/[-_]+/g,' ').trim();
const formatSize=(file:File)=>(file.size/1024/1024).toFixed(2)+' MB';
export type PackImportV2={
 pack:LibraryPackV2;tracks:LibraryBeatV2[];pending:boolean;progress:string;errors:string[];
 notices:string[];retry?:()=>void;
};
type LibraryUploadRequest={
 signal:AbortSignal;
 apiWrite:(path:string,body:object,method?:string)=>Promise<Record<string,unknown>>;
 upload:(file:File,kind:'audio'|'cover'|'stems')=>Promise<number>;
};
export type VideoHandoffV2={ownerId:number;audioFileId:number;title:string;start:number;end:number};
export function readVideoHandoffV2(state:unknown):VideoHandoffV2|null{
 const value=(state as {oneceVideo?:Partial<VideoHandoffV2>}|null)?.oneceVideo;
 if(!value)return null;
 const {ownerId,audioFileId,title,start,end}=value;
 if(!Number.isInteger(ownerId)||!Number.isInteger(audioFileId)||typeof start!=='number'||typeof end!=='number'||!(end>start)||start<0)return null;
 return {ownerId:ownerId!,audioFileId:audioFileId!,title:typeof title==='string'&&title.trim()?title.trim():'Beat',start,end};
}

export default function LibraryUploadV2({userId,active=true,onPackImport}:{userId?:number;active?:boolean;onPackImport:(value:PackImportV2,open?:boolean)=>void}){
 const navigate=useNavigate();
 const [audioFiles,setAudioFiles]=useState<File[]>([]);
 const [cover,setCover]=useState<File|null>(null);
 const [stemsByAudio,setStemsByAudio]=useState<Record<string,File>>({});
 const [itemName,setItemName]=useState('');
 const [dragging,setDragging]=useState(false);
 const [error,setError]=useState('');
 const audioInput=useRef<HTMLInputElement|null>(null);
 const coverInput=useRef<HTMLInputElement|null>(null);
 const stemsInput=useRef<HTMLInputElement|null>(null);
 const [stemsTarget,setStemsTarget]=useState<string|null>(null);
 const [saving,setSaving]=useState(false);
 const [stage,setStage]=useState('');
 const uploadRequest=useRef<AbortController|null>(null);
 const importId=useRef<{title:string;id:string}|null>(null);
 useEffect(()=>()=>uploadRequest.current?.abort(),[]);
 const [multiPlatform,setMultiPlatform]=useState(()=>new URLSearchParams(window.location.search).has('publishing'));
 // T149: "Make video" on an open beat sends its loop here; the audio is fetched
 // and the video editor opens on that segment, without adding it to this upload.
 const location=useLocation();
 const videoRequest=readVideoHandoffV2(location.state);
 const [handoff,setHandoff]=useState<{id:string;file:File;title:string;segment:{start:number;length:number}}|null>(null);
 const [handoffStatus,setHandoffStatus]=useState('');
 useEffect(()=>{
  if(!videoRequest)return;
  const request=videoRequest;
  navigate(location.pathname+location.search,{replace:true,state:{oneceFromPath:(location.state as {oneceFromPath?:unknown}|null)?.oneceFromPath}});
  if(!apiBase){setError('Upload API is not configured');return;}
  setHandoffStatus('Loading the loop…');
  void apiRequest('/api/public/audio/'+request.ownerId+'/'+request.audioFileId,{cache:'no-store'})
   .then(async response=>{
    if(!response.ok)throw new Error('Unable to load this beat');
    const blob=await response.blob();
    const type=blob.type||'audio/mpeg';
    const file=new File([blob],request.title.replace(/[\\/:*?"<>|]+/g,' ').trim()+(type.includes('wav')?'.wav':'.mp3'),{type});
    setHandoff({id:location.key,file,title:request.title,segment:{start:request.start,length:Math.min(60,Math.max(1,request.end-request.start))}});
    setMultiPlatform(true);setHandoffStatus('');
   })
   .catch(()=>setHandoffStatus('Unable to load this beat for the video. Try again from the beat page.'));
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[location.key]);
 // T209: a loop sent by "Make video" is used once; it is not there when this page opens again.
 useEffect(()=>{if(!active)setHandoff(null);},[active]);
 const isPack=audioFiles.length>1;
 const coverUrl=useMemo(()=>cover?URL.createObjectURL(cover):'',[cover]);
 useEffect(()=>()=>{if(coverUrl)URL.revokeObjectURL(coverUrl)},[coverUrl]);
 const addFiles=(selected:FileList|File[]|null)=>{
  const valid:File[]=[],invalid:File[]=[];
  for(const file of selected||[]){if(audioPattern.test(file.name))valid.push(file);else invalid.push(file)}
  setError(invalid.length?invalid.length+' file(s) skipped. Use MP3 or WAV audio.':'');
  if(!valid.length)return;
  setAudioFiles(current=>{const known=new Set(current.map(file=>file.name+':'+file.size));return [...current,...valid.filter(file=>!known.has(file.name+':'+file.size))]});
  if(!itemName&&valid.length===1)setItemName(fileTitle(valid[0]));
 };
 const fileKey=(file:File)=>file.name+':'+file.size;
 const removeFile=(file:File)=>{setAudioFiles(current=>current.filter(item=>item!==file));setStemsByAudio(current=>{const next={...current};delete next[fileKey(file)];return next;});setError('')};
 const chooseStems=(file:File)=>{setStemsTarget(fileKey(file));stemsInput.current?.click()};
 const runUpload=async(work:(request:LibraryUploadRequest)=>Promise<void>)=>{
  if(uploadRequest.current)return;
  if(!apiBase){setError('Upload API is not configured');return;}
  const controller=new AbortController();
  const {signal}=controller;
  uploadRequest.current=controller;
  setSaving(true);setError('');
  const apiWrite=(path:string,body:object,method='POST')=>apiFetch(path,{method,signal,json:body,error:'Unable to save to your library'});
  const upload=async(file:File,kind:'audio'|'cover'|'stems'):Promise<number>=>{
   const mime=kind==='audio'?(file.name.toLowerCase().endsWith('.mp3')?'audio/mpeg':'audio/wav'):
    kind==='stems'?'application/zip':file.type;
   setStage('Checking existing '+kind+'…');
   const bytes=await file.arrayBuffer();
   const digest=await crypto.subtle.digest('SHA-256',bytes);
   const sha256=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
   signal.throwIfAborted();
   const data=await apiWrite('/api/library/files/init',{kind,name:file.name,contentType:mime,size:file.size,sha256});
   if(data.reused)return Number(data.id);
   if(typeof data.uploadUrl!=='string')throw Error('Upload location was not returned');
   const put=await fetch(data.uploadUrl,{method:'PUT',signal,headers:{'Content-Type':mime},body:file});
   if(!put.ok)throw new Error('Storage upload failed ('+put.status+'). Check R2 CORS settings.');
   const completion=await apiFetch('/api/library/files/'+data.id+'/complete',{method:'POST',signal,error:'Unable to finalize upload'});
   return Number(completion.id);
  };
  try{await work({signal,apiWrite,upload})}
  catch(e){if(!signal.aborted)setError(e instanceof Error?e.message:'Upload failed');}
  finally{uploadRequest.current=null;if(!signal.aborted){setSaving(false);setStage('');}}
 };
 const save=()=>{
  if(!audioFiles.length||!userId)return;
  if(isPack&&audioFiles.length>100){setError('A pack cannot contain more than 100 beats');return;}
  void runUpload(async({signal,apiWrite,upload})=>{
   if(isPack){
    const title=itemName.trim()||'New pack';
    if(importId.current?.title!==title)importId.current={title,id:crypto.randomUUID()};
    const id=importId.current.id;
    setStage('Creating pack…');
    const created=await apiWrite('/api/library/files/packs',{title,beatIds:[],importId:id});
    if(created.id!==id)throw Error('Invalid pack response');
    signal.throwIfAborted();
    let pack:LibraryPackV2={id,projectId:id,kind:'pack',ownerId:userId,owner_id:userId,title,cover_file_id:null,track_count:0,created_at:''};
    let tracks:LibraryBeatV2[]=[];
    const notices:string[]=[];
    let coverError='';
    const importTracks=async(request:LibraryUploadRequest,entries:PackImportTrackV2[],open=false)=>{
     const {signal,apiWrite,upload}=request;
     const failed:PackImportTrackV2[]=[];
     const errors:string[]=[];
     const progress=(message:string,opening=false)=>{
      if(!signal.aborted)onPackImport({pack,tracks,pending:true,progress:message,errors:[...errors],notices:[...notices]},opening);
     };
     progress(open?'Preparing beats…':'Retrying failed beats…',open);
     for(const [index,entry] of entries.entries()){
      progress('Adding beat '+(index+1)+' of '+entries.length+': '+fileTitle(entry.audio));
      try{
       const outcome=await importPackTrackV2(entry,tracks,{
        signal,upload,read:()=>fetchLibraryPackTracksV2(pack,signal,'Unable to refresh tracks'),
        attach:async(audioFileId,stemsFileId)=>{
         const value=await apiWrite('/api/library/projects/pack/'+id+'/audio',{title:fileTitle(entry.audio),audioFileId,stemsFileId});
         if(value.added!==0&&value.added!==1)throw Error('Unable to confirm beat attachment');
         return value.added;
        }
       });
       tracks=outcome.tracks;
       if(outcome.notice)notices.push(outcome.notice);
       pack={...pack,track_count:tracks.length};
       progress('Added '+tracks.length+' beats');
      }catch(e){
       if(signal.aborted)return;
       failed.push(entry);
       errors.push(entry.audio.name+': '+(e instanceof Error?e.message:'Upload failed'));
      }
     }
     if(open&&cover){
      progress('Adding pack cover…');
      try{
       const coverFileId=await upload(cover,'cover');
       await apiWrite('/api/library/projects/pack/'+id,{coverFileId},'PATCH');
       pack={...pack,cover_file_id:coverFileId};
       tracks=tracks.map(beat=>({...beat,cover_file_id:beat.cover_file_id??coverFileId}));
      }catch(e){
       if(signal.aborted)return;
       coverError='Cover: '+(e instanceof Error?e.message:'Upload failed');
      }
     }
     signal.throwIfAborted();
     onPackImport({pack,tracks,pending:false,progress:'',errors:coverError?[...errors,coverError]:errors,notices:[...notices],
      retry:failed.length?()=>void runUpload(next=>importTracks(next,failed)):undefined});
     notifyV2DataChanged(['library'],userId);
    };
    await importTracks({signal,apiWrite,upload},audioFiles.map(audio=>({audio,stems:stemsByAudio[fileKey(audio)]})),true);
    importId.current=null;
   }else{
    const coverFileId=cover?await upload(cover,'cover'):null;
    const audio=audioFiles[0];
    const audioFileId=await upload(audio,'audio');
    const stems=stemsByAudio[fileKey(audio)];
    const stemsFileId=stems?await upload(stems,'stems'):null;
    await apiWrite('/api/library/files/beats',{title:itemName.trim()||fileTitle(audio),coverFileId,audioFileId,stemsFileId});
    notifyV2DataChanged(['library'],userId);
    navigate('/app/library',{replace:true});
   }
   setAudioFiles([]);setCover(null);setStemsByAudio({});setItemName('');
  });
 };
   return (
    <>
    {active&&handoffStatus&&<p className="library-upload-handoff" role="status">{handoffStatus}</p>}
    {active&&<section className="library-upload" aria-label="Upload audio" hidden={multiPlatform}>
      <div className="library-upload-card">
        <header className="library-upload-heading">
          <div>
            <h1>{isPack ? 'Create pack' : 'Add file'}</h1>
            <p>
              {audioFiles.length
                ? (isPack
                  ? audioFiles.length + ' audio files will be saved as a pack.'
                  : 'One audio file will be saved as a beat.')
                : 'Add one or more MP3 or WAV files.'}
            </p>
          </div>
        </header>

        <div className="library-upload-grid">
          <div className="library-upload-cover">
            <button
              type="button"
              className={'upload-cover-drop' + (dragging ? ' is-dragging' : '')}
              onClick={() => coverInput.current?.click()}
              onDragOver={event => { event.preventDefault(); setDragging(true) }}
              onDragLeave={() => setDragging(false)}
              onDrop={event => {
                event.preventDefault()
                setDragging(false)
                const file = event.dataTransfer.files?.[0]
                if (file && /image\//.test(file.type)) setCover(file)
              }}
            >
              {coverUrl
                ? <img src={coverUrl} alt="Cover preview" />
                : <span className="upload-cover-placeholder">Add cover</span>}
            </button>
            <input
              ref={coverInput}
              type="file"
              accept="image/*"
              hidden
              onChange={event => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) setCover(file)
              }}
            />
            {cover && (
              <button type="button" className="upload-secondary-action" onClick={() => setCover(null)}>
                Remove cover
              </button>
            )}
          </div>

          <div className="library-upload-form">
            <button
              type="button"
              className={'upload-audio-drop' + (dragging ? ' is-dragging' : '')}
              onClick={() => audioInput.current?.click()}
              onDragOver={event => { event.preventDefault(); setDragging(true) }}
              onDragLeave={() => setDragging(false)}
              onDrop={event => {
                event.preventDefault()
                setDragging(false)
                addFiles(event.dataTransfer.files)
              }}
            >
              <strong>{audioFiles.length ? 'Add more audio' : 'Drop MP3 or WAV files'}</strong>
              <span>Select one file for a beat, or several files for a pack.</span>
            </button>
            <input
              ref={audioInput}
              type="file"
              accept=".mp3,.wav"
              multiple
              hidden
              onChange={event => {
                addFiles(event.target.files)
                event.target.value = ''
              }}
            />

            {audioFiles.length > 0 && (
              <ul className="upload-file-list">
                {audioFiles.map(file => (
                  <li key={file.name + ':' + file.size}>
                    <div>
                      <strong>{file.name}</strong>
                      <span>{formatSize(file)}</span>
                    </div>
                    <div className="upload-file-actions">
                      <button type="button" disabled={saving} onClick={()=>chooseStems(file)}>
                        {stemsByAudio[fileKey(file)] ? 'Stems: '+stemsByAudio[fileKey(file)].name : 'Add stems'}
                      </button>
                    <button
                      type="button"
                      aria-label={'Remove ' + file.name}
                      disabled={saving}
                      onClick={() => removeFile(file)}
                    >
                      Remove
                    </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <label className="upload-field">
              <span>{isPack ? 'Pack name' : 'Beat title'}</span>
              <input
                type="text"
                value={itemName}
                placeholder={isPack ? 'New pack' : 'Beat title'}
                onChange={event => setItemName(event.target.value)}
              />
            </label>

            <input ref={stemsInput} type="file" accept=".zip" hidden onChange={event=>{
              const file=event.target.files?.[0];event.target.value='';
              if(file&&stemsTarget){
               if(!/\.zip$/i.test(file.name)){setError('Stems must be a ZIP file');return;}
               setStemsByAudio(current=>({...current,[stemsTarget]:file}));
              }
            }}/>

            {error && <p className="upload-error" role="alert">{error}</p>}
            {stage && <p className="upload-stage" role="status">{stage}</p>}


            <div className="upload-actions">
              <button
                type="button"
                className="upload-primary-action"
                disabled={!audioFiles.length || saving}
                onClick={save}
              >
                {saving ? "Saving…" : "Save to Home"}
              </button>
              {!isPack && audioFiles.length === 1 && (
                <button
                  type="button"
                  className="upload-secondary-action"
                  disabled
                  title="Video creation is coming soon"
                >
                  Create video
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
      <div className="onece-upload-mode-entry">
        <button type="button" className="onece-upload-mode-button" disabled={saving} onClick={()=>setMultiPlatform(true)}>
          <Globe2 size={19}/>
          <span>1CE Upload</span>
          <small>Multi-platform</small>
        </button>
      </div>
    </section>}
    {active&&<Suspense fallback={null}><MultiPlatformUploadV2 active={multiPlatform} userId={userId} key={(userId||'anonymous')+(handoff?':'+handoff.id:'')} initialAudio={handoff?.file||null} initialTitle={handoff?.title||''} initialSegment={handoff?.segment||null} onBack={()=>{setMultiPlatform(false);setHandoff(null);}}/></Suspense>}
    </>
  )
}
