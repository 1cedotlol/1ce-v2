// T123: public page of an upload portal (/send/:token). No account needed.
import React,{useEffect,useRef,useState} from 'react';
import {Upload,Check,X,LoaderCircle,Music2} from 'lucide-react';
import {fetchPortalV2,collectPortalTracksV2,portalLimitProblemV2,sendPortalTracksV2,formatPortalSizeV2,validPortalTokenV2,PortalGoneErrorV2,
 type PortalInfoV2,type PortalTrackV2,type PortalTrackStateV2,type PortalResultV2} from './upload-portal-v2';
import {apiBase} from './api-client-v2';
import './upload-portal-page-v2.css';

type Phase='edit'|'reading'|'sending'|'done';

export default function UploadPortalPageV2({token}:{token:string|undefined}){
 const [info,setInfo]=useState<PortalInfoV2|null>(null);
 const [loadError,setLoadError]=useState('');
 const [name,setName]=useState('');
 const [email,setEmail]=useState('');
 const [tracks,setTracks]=useState<PortalTrackV2[]>([]);
 const [title,setTitle]=useState<string|null>(null);
 const [skipped,setSkipped]=useState(0);
 const [states,setStates]=useState<PortalTrackStateV2[]>([]);
 const [phase,setPhase]=useState<Phase>('edit');
 const [error,setError]=useState('');
 const [result,setResult]=useState<PortalResultV2|null>(null);
 const [over,setOver]=useState(false);
 const input=useRef<HTMLInputElement|null>(null);
 const abort=useRef<AbortController|null>(null);

 useEffect(()=>{
  if(!validPortalTokenV2(token)){setLoadError('This upload link is not valid.');return;}
  if(!apiBase){setLoadError('Uploads are unavailable right now.');return;}
  const controller=new AbortController();
  fetchPortalV2(apiBase,token,controller.signal).then(setInfo).catch(caught=>{
   if(controller.signal.aborted)return;
   setLoadError(caught instanceof PortalGoneErrorV2?caught.message:'Unable to open this upload link. Try again later.');
  });
  return()=>controller.abort();
 },[token]);
 useEffect(()=>()=>abort.current?.abort(),[]);

 const busy=phase==='reading'||phase==='sending';
 const choose=async(list:FileList|File[]|null)=>{
  if(!list||busy)return;
  const files=Array.from(list);
  if(!files.length)return;
  setPhase('reading');setError('');setResult(null);
  try{
   const read=await collectPortalTracksV2(files);
   const merged=[...tracks,...read.tracks];
   setTracks(merged);setStates(merged.map(()=>({status:'waiting'})));
   setSkipped(value=>value+read.skipped);
   setTitle(tracks.length?null:read.title);
   if(!read.tracks.length)setError('No MP3 or WAV files found'+(read.skipped?' (skipped '+read.skipped+' other file'+(read.skipped===1?'':'s')+').':'.'));
  }catch(caught){setError(caught instanceof Error?caught.message:'Unable to read these files');}
  finally{setPhase('edit');if(input.current)input.current.value='';}
 };
 const remove=(index:number)=>{
  const next=tracks.filter((_,i)=>i!==index);
  setTracks(next);setStates(next.map(()=>({status:'waiting'})));
  if(!next.length){setTitle(null);setSkipped(0);}
 };
 const total=tracks.reduce((sum,track)=>sum+track.size,0);
 const problem=info?portalLimitProblemV2(tracks,info.limits):null;
 const send=async(event:React.FormEvent)=>{
  event.preventDefault();
  if(!info||!apiBase||!token||busy)return;
  if(!name.trim()){setError('Enter your name.');return;}
  if(problem){setError(problem);return;}
  const controller=new AbortController();abort.current=controller;
  setPhase('sending');setError('');setStates(tracks.map(()=>({status:'waiting'})));
  try{
   const outcome=await sendPortalTracksV2({api:apiBase,token,sender:{name:name.trim(),email},title,tracks,signal:controller.signal,
    onTrack:(index,state)=>setStates(current=>current.map((value,i)=>i===index?state:value))});
   setResult(outcome);setPhase('done');
  }catch(caught){
   if(controller.signal.aborted){setError('Upload cancelled. Files already sent stay with the owner.');setPhase('edit');return;}
   if(caught instanceof PortalGoneErrorV2){setInfo(null);setLoadError(caught.message);return;}
   setError(caught instanceof Error?caught.message:'Unable to send the files');setPhase('edit');
  }finally{abort.current=null;}
 };
 const again=()=>{setTracks([]);setStates([]);setTitle(null);setSkipped(0);setResult(null);setError('');setPhase('edit');};
 const owner=info?.owner.username?'@'+info.owner.username:info?.owner.name||'the owner';
 const progress=Math.min(tracks.length,states.filter(state=>state.status==='sent'||state.status==='failed').length+1);

 return <main className="v2-portal-page">
  <header className="v2-portal-top"><a href="/" aria-label="1CE home"><img src="/1ce-logo.png" alt="1CE"/></a></header>
  <section className="v2-portal-card" aria-live="polite">
   {!info?<div className="v2-portal-state">
     {loadError?<><X size={22} aria-hidden="true"/><h1>Link unavailable</h1><p role="alert">{loadError}</p></>
      :<><LoaderCircle className="v2-portal-spin" size={22} aria-hidden="true"/><p role="status">Opening…</p></>}
    </div>
   :phase==='done'&&result?<div className="v2-portal-state">
     <Check size={24} aria-hidden="true"/>
     <h1>{result.sent?'Sent!':'Nothing was sent'}</h1>
     <p>{result.sent?result.sent+' file'+(result.sent===1?'':'s')+' sent to “'+info.folder.title+'” for '+owner+'.':''}
      {result.failed?' '+result.failed+' file'+(result.failed===1?'':'s')+' could not be sent.':''}</p>
     {result.failed>0&&<ul className="v2-portal-list">{tracks.map((track,index)=>states[index]?.status==='failed'?<li key={index} className="is-failed"><Music2 size={15} aria-hidden="true"/><span>{track.name}</span><small>{states[index].message}</small></li>:null)}</ul>}
     <button type="button" className="v2-portal-primary" onClick={again}>Send more files</button>
    </div>
   :<form onSubmit={event=>void send(event)} noValidate>
     <p className="v2-portal-eyebrow">Send files to</p>
     <h1>{info.folder.title}</h1>
     <p className="v2-portal-sub">{owner} will receive them in their 1CE folder. No account needed.</p>
     <div className="v2-portal-fields">
      <label><span>Your name</span><input value={name} maxLength={60} autoComplete="name" required disabled={busy} onChange={event=>setName(event.target.value)}/></label>
      <label><span>E-mail <small>(optional)</small></span><input type="email" value={email} maxLength={254} autoComplete="email" disabled={busy} onChange={event=>setEmail(event.target.value)}/></label>
     </div>
     <div className={'v2-portal-drop'+(over?' is-over':'')} role="button" tabIndex={0} aria-disabled={busy}
      onClick={()=>!busy&&input.current?.click()} onKeyDown={event=>{if(!busy&&(event.key==='Enter'||event.key===' ')){event.preventDefault();input.current?.click();}}}
      onDragOver={event=>{event.preventDefault();if(!busy)setOver(true);}} onDragLeave={()=>setOver(false)}
      onDrop={event=>{event.preventDefault();setOver(false);void choose(event.dataTransfer.files);}}>
      {phase==='reading'?<LoaderCircle className="v2-portal-spin" size={22} aria-hidden="true"/>:<Upload size={22} aria-hidden="true"/>}
      <b>{phase==='reading'?'Reading files…':'Drop MP3, WAV or ZIP here'}</b>
      <small>or click to choose · up to {info.limits.maxFileMb} MB per file · {info.limits.maxSubmissionMb} MB per send · {info.limits.maxFiles} files</small>
      <input ref={input} type="file" hidden multiple accept=".mp3,.wav,.zip,audio/mpeg,audio/wav,application/zip" onChange={event=>void choose(event.target.files)}/>
     </div>
     {tracks.length>0&&<>
      <ul className="v2-portal-list">
       {tracks.map((track,index)=>{const state=states[index]||{status:'waiting'};return <li key={index} className={'is-'+state.status}>
        {state.status==='sending'?<LoaderCircle className="v2-portal-spin" size={15} aria-hidden="true"/>:state.status==='sent'?<Check size={15} aria-hidden="true"/>:state.status==='failed'?<X size={15} aria-hidden="true"/>:<Music2 size={15} aria-hidden="true"/>}
        <span>{track.name}</span><small>{state.message||formatPortalSizeV2(track.size)}</small>
        {!busy&&<button type="button" aria-label={'Remove '+track.name} onClick={()=>remove(index)}><X size={13}/></button>}
       </li>;})}
      </ul>
      <p className="v2-portal-summary">{tracks.length} file{tracks.length===1?'':'s'} · {formatPortalSizeV2(total)}{title?' · pack “'+title+'”':tracks.length>1?' · sent as one pack':''}{skipped?' · skipped '+skipped+' non-audio file'+(skipped===1?'':'s'):''}</p>
     </>}
     {(error||problem&&tracks.length>0)&&<p className="v2-portal-error" role="alert">{error||problem}</p>}
     <div className="v2-portal-actions">
      {phase==='sending'?<button type="button" className="v2-portal-secondary" onClick={()=>abort.current?.abort()}>Cancel</button>:null}
      <button type="submit" className="v2-portal-primary" disabled={busy||!tracks.length||Boolean(problem)||!name.trim()}>
       {phase==='sending'?<><LoaderCircle className="v2-portal-spin" size={15} aria-hidden="true"/>Sending {progress} of {tracks.length}</>:<><Upload size={15} aria-hidden="true"/>Send</>}
      </button>
     </div>
     <p className="v2-portal-note">Your name{email.trim()?' and e-mail go':' goes'} only to the folder owner. ZIP files are opened on this device; only the MP3/WAV inside are sent.</p>
    </form>}
  </section>
 </main>;
}
