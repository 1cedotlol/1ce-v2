import React,{useEffect,useRef,useState} from 'react';
import {Repeat,Scissors,ScissorsLineDashed,Trash2,LoaderCircle,X,Clapperboard} from 'lucide-react';
import {encodeWavV2,normalizeRegionV2,editRegionV2,cutTitleV2,MAX_CUT_SECONDS_V2,type RegionEditV2} from './audio-cut-v2';
import {trimAudioV2} from './audio-trim-v2';
import {uploadPublishingFile} from './upload-file-v2';
import {notifyV2DataChanged} from './data-refresh-v2';
import {parseCommentsV2,formatCommentTimeV2,type SharedCommentV2} from './shared-link-v2';
import {apiBase,apiFetch,apiRequest} from './api-client-v2';
import {useOwnedStemsV2} from './use-owned-stems-v2';

export type AudioLoopV2={key:string;start:number;end:number;on:boolean};

/** Keeps the one player inside [start,end) while the loop is on. */
export function useAudioLoopV2(audioRef:React.RefObject<HTMLAudioElement|null>,loop:AudioLoopV2|null,trackKey:string|null){
 useEffect(()=>{
  const audio=audioRef.current;
  if(!audio||!loop?.on||loop.key!==trackKey)return;
  let frame=0;
  const check=()=>{
   if(audio.currentTime>=loop.end||audio.currentTime<loop.start-0.25)audio.currentTime=loop.start;
   cancelAnimationFrame(frame);
   if(!audio.paused)frame=requestAnimationFrame(check);
  };
  audio.addEventListener('play',check);audio.addEventListener('seeked',check);
  check();
  return()=>{cancelAnimationFrame(frame);audio.removeEventListener('play',check);audio.removeEventListener('seeked',check);};
 },[audioRef,loop,trackKey]);
}

type Beat={id:string;title:string;owner_id:number;audio_file_id:number};
type Props={
 beat:Beat;trackKey:string;owner:boolean;viewerId?:number;bars:number[];elapsed:number;duration:number;
 audioRef:React.RefObject<HTMLAudioElement|null>;loop:AudioLoopV2|null;onLoop:(loop:AudioLoopV2|null)=>void;
 onReplaced?:(audioFileId:number)=>void;
 /** T149: opens 1CE Upload's video editor with this loop as the segment. */
 onMakeVideo?:(range:{start:number;end:number})=>void;
};

// Waveform of the playing beat: drag selects a part that loops in the player,
// the owner can save that part as a new beat, trim the beat to it (T146:
// replaces the original audio, no copy) and read/delete link comments.
// T149: the loop can be dragged left/right and its edges resized; the bars
// use the dock player's look.
export default function BeatWaveToolsV2({beat,trackKey,owner,viewerId,bars,elapsed,duration,audioRef,loop,onLoop,onReplaced,onMakeVideo}:Props){
 const surface=useRef<HTMLDivElement|null>(null);
 const drag=useRef<{pointer:number;from:number;x:number;mode:'create'|RegionEditV2;moved:boolean}|null>(null);
 const [draft,setDraft]=useState<{start:number;end:number}|null>(null);
 const [busy,setBusy]=useState(false);
 const [confirmTrim,setConfirmTrim]=useState(false);
 const [status,setStatus]=useState('');
 const [error,setError]=useState('');
 const [comments,setComments]=useState<SharedCommentV2[]>([]);
 const abort=useRef<AbortController|null>(null);
 useEffect(()=>()=>abort.current?.abort(),[]);
 useEffect(()=>{
  setComments([]);
  if(!owner||!apiBase)return;
  const controller=new AbortController();
  apiRequest('/api/sharing/comments/'+beat.id,{cache:'no-store',signal:controller.signal})
   .then(response=>response.ok?response.json():null)
   .then(payload=>{if(!controller.signal.aborted)setComments(parseCommentsV2(payload?.comments));})
   .catch(()=>{});
  return()=>controller.abort();
 },[owner,beat.id]);
 const region=loop?.key===trackKey?loop:null;
 // Trim also removes the WAV of the uncut audio (T203). Read with the selection, so the confirmation says it at once.
 const {state:files}=useOwnedStemsV2(region&&owner&&onReplaced?beat.id:undefined);
 const shown=draft??region;
 const timeAt=(clientX:number)=>{
  const box=surface.current?.getBoundingClientRect();
  if(!box||!box.width||!duration)return 0;
  return Math.max(0,Math.min(duration,(clientX-box.left)/box.width*duration));
 };
 const seek=(seconds:number)=>{const audio=audioRef.current;if(audio)audio.currentTime=seconds;};
 const percent=(seconds:number)=>duration?Math.max(0,Math.min(100,seconds/duration*100)):0;
 const save=async()=>{
  if(!region||busy||!apiBase||!owner)return;
  const controller=new AbortController();abort.current=controller;
  setBusy(true);setError('');setStatus('Reading audio…');
  try{
   const response=await apiRequest('/api/public/audio/'+beat.owner_id+'/'+beat.audio_file_id,{cache:'no-store',signal:controller.signal});
   if(!response.ok)throw Error('Unable to read the audio');
   const bytes=await response.arrayBuffer();
   setStatus('Cutting…');
   const AudioContextClass=window.AudioContext||(window as unknown as {webkitAudioContext?:typeof AudioContext}).webkitAudioContext;
   if(!AudioContextClass)throw Error('This browser cannot cut audio');
   const context=new AudioContextClass();
   let decoded:AudioBuffer;
   try{decoded=await context.decodeAudioData(bytes);}finally{void context.close();}
   const channels=Array.from({length:Math.min(2,decoded.numberOfChannels)},(_,index)=>decoded.getChannelData(index));
   const wav=encodeWavV2(channels,decoded.sampleRate,region.start,region.end);
   const title=cutTitleV2(beat.title,region.start,region.end);
   const file=new File([wav],title.replace(/[\\/:*?"<>|\x00-\x1f]/g,'').slice(0,120)+'.wav',{type:'audio/wav'});
   const audioFileId=await uploadPublishingFile(apiBase,file,'audio',controller.signal,setStatus);
   setStatus('Creating beat…');
   await apiFetch('/api/library/files/beats',{method:'POST',signal:controller.signal,json:{title,audioFileId},error:'Unable to create the beat'});
   notifyV2DataChanged(['library'],viewerId);
   setStatus('Saved “'+title+'” to Home.');
  }catch(caught){
   if(!controller.signal.aborted){setStatus('');setError(caught instanceof Error?caught.message:'Unable to save the cut');}
  }finally{if(abort.current===controller){abort.current=null;setBusy(false);}}
 };
 const trim=async()=>{
  setConfirmTrim(false);
  if(!region||busy||!apiBase||!owner||!onReplaced)return;
  const controller=new AbortController();abort.current=controller;
  setBusy(true);setError('');setStatus('Reading audio…');
  try{
   const response=await apiRequest('/api/public/audio/'+beat.owner_id+'/'+beat.audio_file_id,{cache:'no-store',signal:controller.signal});
   if(!response.ok)throw Error('Unable to read the audio');
   const bytes=await response.arrayBuffer();
   setStatus('Trimming…');
   // Lossless: same format and quality as the original, only shorter.
   const cut=trimAudioV2(bytes,region.start,region.end);
   const name=beat.title.replace(/[\\/:*?"<>|\x00-\x1f]/g,'').trim().slice(0,120)||'Beat';
   const audioFileId=await uploadPublishingFile(apiBase,new File([cut.bytes.slice().buffer],name+'.'+cut.ext,{type:cut.type}),'audio',controller.signal,setStatus);
   setStatus('Replacing the original…');
   const payload=await apiFetch('/api/library/beats/'+beat.id+'/trim',{method:'POST',signal:controller.signal,json:{audioFileId,start:cut.start,end:cut.end},error:'Unable to trim the audio'});
   if(typeof payload.audioFileId!=='number')throw Error(typeof payload.error==='string'?payload.error:'Unable to trim the audio');
   onLoop(null);
   onReplaced(payload.audioFileId);
   notifyV2DataChanged(['library'],viewerId);
   setStatus('Trimmed. The original audio was replaced.');
  }catch(caught){
   if(!controller.signal.aborted){setStatus('');setError(caught instanceof Error?caught.message:'Unable to trim the audio');}
  }finally{if(abort.current===controller){abort.current=null;setBusy(false);}}
 };
 const remove=async(comment:SharedCommentV2)=>{
  if(!apiBase)return;
  setError('');
  try{
   const response=await apiRequest('/api/sharing/comments/item/'+comment.id,{method:'DELETE'});
   if(!response.ok)throw Error('Unable to delete the comment');
   setComments(previous=>previous.filter(item=>item.id!==comment.id));
  }catch(caught){setError(caught instanceof Error?caught.message:'Unable to delete the comment');}
 };
 // Arrow keys move an edge by 0.1 s (Shift: 1 s).
 const nudge=(event:React.KeyboardEvent,mode:RegionEditV2)=>{
  if(!region||(event.key!=='ArrowLeft'&&event.key!=='ArrowRight'))return;
  event.preventDefault();
  const step=(event.shiftKey?1:0.1)*(event.key==='ArrowLeft'?-1:1);
  onLoop({...region,...editRegionV2(region,mode,step,duration)});
 };
 const length=region?region.end-region.start:0;
 return <section className="v2-beat-wave" aria-label="Waveform">
  <div ref={surface} className={'v2-beat-wave-surface'+(duration?'':' is-waiting')+(drag.current&&drag.current.mode!=='create'&&draft?' is-dragging':'')} aria-label="Drag to select a part to loop" title="Drag to select a part to loop"
   onPointerDown={event=>{
    if(!duration||event.button!==0)return;
    const edge=(event.target as HTMLElement).dataset?.edit as RegionEditV2|undefined;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current={pointer:event.pointerId,from:timeAt(event.clientX),x:event.clientX,mode:region&&edge?edge:'create',moved:false};
   }}
   onPointerMove={event=>{
    const active=drag.current;
    if(!active||active.pointer!==event.pointerId)return;
    if(!active.moved&&Math.abs(event.clientX-active.x)<4)return;
    active.moved=true;
    const to=timeAt(event.clientX);
    setDraft(active.mode==='create'||!region?{start:Math.min(active.from,to),end:Math.max(active.from,to)}:editRegionV2(region,active.mode,to-active.from,duration));
   }}
   onPointerUp={event=>{
    const active=drag.current;drag.current=null;setDraft(null);
    if(!active||active.pointer!==event.pointerId)return;
    if(!active.moved){seek(active.from);return;}
    const to=timeAt(event.clientX);
    if(active.mode!=='create'&&region){
     const next=editRegionV2(region,active.mode,to-active.from,duration);
     onLoop({...region,...next});
     if(active.mode!=='end')seek(next.start);
     return;
    }
    const next=normalizeRegionV2(active.from,to,duration);
    if(!next)return;
    onLoop({key:trackKey,...next,on:true});seek(next.start);
   }}
   onPointerCancel={()=>{drag.current=null;setDraft(null);}}>
   <div className="v2-beat-wave-bars" aria-hidden="true">{bars.map((height,index)=><span key={index} className={index/bars.length*100<=percent(elapsed)?'is-played':''} style={{height:Math.max(4,height*100)+'%'}}/>)}</div>
   {shown&&<span className={'v2-beat-wave-region'+(region?.on||draft?' is-on':'')+(region?' is-editable':'')} style={{left:percent(shown.start)+'%',width:(percent(shown.end)-percent(shown.start))+'%'}}
    data-edit={region?'move':undefined} title={region?'Drag to move the loop':undefined}>
    {region&&<><span className="v2-beat-wave-handle is-start" data-edit="start" role="slider" tabIndex={0} aria-label="Loop start" aria-valuemin={0} aria-valuemax={Math.round(region.end)} aria-valuenow={Math.round(region.start)} aria-valuetext={formatCommentTimeV2(region.start)}
      onKeyDown={event=>nudge(event,'start')}/>
     <span className="v2-beat-wave-handle is-end" data-edit="end" role="slider" tabIndex={0} aria-label="Loop end" aria-valuemin={Math.round(region.start)} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(region.end)} aria-valuetext={formatCommentTimeV2(region.end)}
      onKeyDown={event=>nudge(event,'end')}/></>}
   </span>}
   <span className="v2-beat-wave-head" style={{left:percent(elapsed)+'%'}} aria-hidden="true"/>
   {comments.map(comment=><button key={comment.id} type="button" className="v2-beat-wave-marker" style={{left:percent(comment.at)+'%'}}
    title={comment.name+': '+comment.body} aria-label={'Comment by '+comment.name+' at '+formatCommentTimeV2(comment.at)}
    onPointerDown={event=>event.stopPropagation()} onClick={()=>seek(comment.at)}/>)}
  </div>
  <div className="v2-beat-wave-row">
   <span className="v2-beat-wave-range">{region?formatCommentTimeV2(region.start)+' – '+formatCommentTimeV2(region.end)+' · '+Math.round(length)+'s':'Drag on the waveform to loop a part'}</span>
   {region&&<button type="button" className={'v2-beat-wave-button'+(region.on?' is-on':'')} aria-pressed={region.on} onClick={()=>onLoop({...region,on:!region.on})}><Repeat size={14} aria-hidden="true"/>Loop</button>}
   {region&&<button type="button" className="v2-beat-wave-button" aria-label="Clear selection" title="Clear selection" onClick={()=>onLoop(null)}><X size={14} aria-hidden="true"/></button>}
   {region&&owner&&<button type="button" className="v2-beat-wave-button" disabled={busy||length>MAX_CUT_SECONDS_V2} title={length>MAX_CUT_SECONDS_V2?'Select up to 10 minutes':'Creates a new beat with this part'} onClick={()=>void save()}>{busy?<LoaderCircle size={14} className="v2-beat-wave-spin" aria-hidden="true"/>:<Scissors size={14} aria-hidden="true"/>}Save cut copy</button>}
   {region&&owner&&onReplaced&&<button type="button" className="v2-beat-wave-button" disabled={busy} aria-expanded={confirmTrim} title="Keep only this part and replace the original audio" onClick={()=>setConfirmTrim(value=>!value)}><ScissorsLineDashed size={14} aria-hidden="true"/>Trim</button>}
   {region&&owner&&onMakeVideo&&<button type="button" className="v2-beat-wave-button is-video" disabled={busy} title={length>60?'Opens 1CE Upload with the first 60 s of this loop':'Opens 1CE Upload with this loop'} onClick={()=>onMakeVideo({start:region.start,end:region.end})}><Clapperboard size={14} aria-hidden="true"/>Make video</button>}
  </div>
  {confirmTrim&&region&&<div className="v2-beat-wave-confirm" role="alertdialog" aria-label="Trim audio">
   <p>Replace the original audio with only the selected part? This removes everything outside {formatCommentTimeV2(region.start)} – {formatCommentTimeV2(region.end)} and can't be undone.{files.status==='ready'&&files.wavFileId!==null&&<><br/>The WAV of this beat is also removed from 1CE.</>}</p>
   <button type="button" className="v2-beat-wave-button is-on" onClick={()=>void trim()}>Trim</button>
   <button type="button" className="v2-beat-wave-button" onClick={()=>setConfirmTrim(false)}>Cancel</button>
  </div>}
  {(status||error)&&<p className={'v2-beat-wave-status'+(error?' is-error':'')} role={error?'alert':'status'}>{error||status}</p>}
  {owner&&comments.length>0&&<ol className="v2-beat-comments" aria-label="Comments from your links">
   {comments.map(comment=><li key={comment.id}>
    <button type="button" className="v2-beat-comment-time" onClick={()=>seek(comment.at)}>{formatCommentTimeV2(comment.at)}</button>
    <span><b>{comment.name}</b> {comment.body}</span>
    <button type="button" className="v2-beat-comment-delete" aria-label={'Delete comment by '+comment.name} title="Delete" onClick={()=>void remove(comment)}><Trash2 size={13} aria-hidden="true"/></button>
   </li>)}
  </ol>}
 </section>;
}
