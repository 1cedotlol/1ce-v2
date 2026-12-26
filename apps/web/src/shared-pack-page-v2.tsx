import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Pause,Play,Download,LoaderCircle,Shuffle} from 'lucide-react';
import './workspace-v1.css';
import './library-items-v2.css';
import './shared-pack-page-v2.css';
import {saveDownloadV2,type PlayableProjectV2} from './public-project-actions-v2';
import {contactKeyV2,downloadFailureV2,DownloadRefusedErrorV2,hasContactDetailsV2,type ContactProjectV2} from './share-contact-v2';
import DownloadGateDialogV2,{DeleteDetailsDialogV2,type DownloadGateV2} from './share-download-gate-v2';
import {sharedContactPathV2,sharedMediaUrlV2,sharedDownloadAllUrlV2,sharedDownloadUrlV2,sharedWaveformUrlV2,sharedListensPathV2,type SharedLinkInfoV2} from './shared-link-v2';
import SharedCommentsPanelV2,{useSharedTrackCommentsV2} from './shared-track-comments-v2';
import ProjectCoverV2,{ProjectCoverCacheProviderV2,useProjectCoverUrlV2,useRecordDiscColorV2} from './project-cover-v2';
import PackTrackListV2 from './pack-track-list-v2';
import PlayerDockV2 from './player-dock-v2';
import CopyLinkIconV2 from './copy-link-icon-v2';
import {useWaveformUrlV2} from './player-waveform-v2';
import {PlayerPreviewV2} from './player-preview-v2';
import {formatPackDurationV2,readMediaDurationV2} from './pack-detail-metadata-v2';
import {appendDistinctQueueV2,nextPreviewQueueTrackV2,nextQueueTrackV2,queueTrackKeyV2,tracksFromPlayableProjectV2,upcomingTrackToPreloadV2,type PlaybackQueueTrackV2} from './playback-queue-v2';
import {preloadNearEndV2,useNextTrackPreloadV2} from './next-track-preload-v2';
import {useListenReportV2} from './listen-report-v2';

type Props={token:string;manifest:PlayableProjectV2;link?:SharedLinkInfoV2;downloadable?:ReadonlySet<string>};
/** The server answers with an attachment, so the page stays open. */
const followDownload=(url:string)=>{
 const anchor=document.createElement('a');
 anchor.href=url;anchor.rel='noopener';
 document.body.appendChild(anchor);anchor.click();anchor.remove();
};
/** The browser inside a social app: many of them do not save files. */
export const inAppBrowserV2=(agent:string)=>/Instagram|FBAN|FBAV|FB_IAB|musical_ly|BytedanceWebview|TikTok|Snapchat|Twitter|Line\//i.test(agent);
const allLink:SharedLinkInfoV2={downloads:'all',downloadAccess:'free',ownerName:null,comments:true,protected:false};

// Anonymous view opened from a revocable share link (T144): the same opened
// pack and bottom player as the app. Playback, covers, waveforms, downloads and
// comments use token-scoped URLs (plus the unlock key of a password link);
// nothing from the owner's library is listed and no account screen is shown.
export default function SharedPackPageV2(props:Props){
 const {token}=props;
 const loader=useCallback(async(_ownerId:number,fileId:number,signal:AbortSignal)=>{
  const response=await fetch(sharedMediaUrlV2(token,'cover',fileId),{credentials:'include',cache:'no-store',signal});
  if(!response.ok)throw Error('Cover unavailable');
  return response.blob();
 },[token]);
 return <ProjectCoverCacheProviderV2 viewerId={null} loader={loader}><SharedPackViewV2 {...props}/></ProjectCoverCacheProviderV2>;
}

function SharedPackViewV2({token,manifest,link=allLink,downloadable}:Props){
 const audioRef=useRef<HTMLAudioElement|null>(null);
 const abortRef=useRef<AbortController|null>(null);
 const playerDock=useRef<HTMLDivElement|null>(null);
 const [tracks]=useState(()=>tracksFromPlayableProjectV2(manifest).map(track=>({...track,queue_pack_id:manifest.id,queue_pack_cover_file_id:manifest.cover_file_id,queue_pack_cover_style:manifest.cover_style})));
 const [current,setCurrent]=useState<PlaybackQueueTrackV2|null>(null);
 const [queue,setQueue]=useState<PlaybackQueueTrackV2[]>([]);
 const [,setActivePackId]=useState<string|null>(null);
 const [playing,setPlaying]=useState(false);
 const [elapsed,setElapsed]=useState(0);
 const [duration,setDuration]=useState(0);
 const [popup,setPopup]=useState<'queue'|'volume'|null>(null);
 const [volume,setVolume]=useState(1);
 const [muted,setMuted]=useState(false);
 const [shuffle,setShuffle]=useState(false);
 const [repeat,setRepeat]=useState<'off'|'all'|'one'>('off');
 const [preview,setPreview]=useState(false);
 const [previewClock]=useState(()=>new PlayerPreviewV2());
 const [restarts,setRestarts]=useState(0);
 const [playerError,setPlayerError]=useState('');
 const [commentsOpen,setCommentsOpen]=useState(false);
 const [focusedComment,setFocusedComment]=useState<string|null>(null);
 // The track that downloads now, or 'all'.
 const [busy,setBusy]=useState<string|null>(null);
 const [gate,setGate]=useState<DownloadGateV2|null>(null);
 const [deletingDetails,setDeletingDetails]=useState(false);
 const [copyStatus,setCopyStatus]=useState('');
 const [total,setTotal]=useState<string|null>(null);
 const canDownload=(trackId:string)=>downloadable?downloadable.has(trackId):link.downloads!=='none';
 const anyDownload=tracks.some(track=>canDownload(track.id));
 const packCoverUrl=useProjectCoverUrlV2(manifest.owner_id,manifest.cover_file_id);
 const coverUrl=useProjectCoverUrlV2(current?manifest.owner_id:null,current?.cover_file_id??null);
 const discColor=useRecordDiscColorV2(packCoverUrl);
 const waveBars=useWaveformUrlV2(current?sharedWaveformUrlV2(token,current.audio_file_id):null);
 const comments=useSharedTrackCommentsV2(token,link.comments&&current?current.id:null);
 const isBeat=manifest.kind==='beat';
 const audioUrlFor=(track:PlaybackQueueTrackV2)=>sharedMediaUrlV2(token,'audio',track.audio_file_id);
 const {src:audioSrc,preloader}=useNextTrackPreloadV2(current?audioUrlFor(current):null);

 useEffect(()=>{document.title=manifest.title+' — 1CE'},[manifest.title]);
 useEffect(()=>()=>{abortRef.current?.abort()},[]);
 useEffect(()=>{if(audioRef.current){audioRef.current.volume=volume;audioRef.current.muted=muted}},[volume,muted,current?.id]);
 useEffect(()=>{if(popup)setCommentsOpen(false)},[popup]);
 useEffect(()=>{setFocusedComment(null)},[current?.id]);
 useEffect(()=>{
  if(!popup&&!commentsOpen)return;
  const key=(event:KeyboardEvent)=>{if(event.key==='Escape'){setPopup(null);setCommentsOpen(false);}};
  document.addEventListener('keydown',key);
  return()=>document.removeEventListener('keydown',key);
 },[popup,commentsOpen]);
 useEffect(()=>{
  if(popup!=='volume')return;
  const closeOutside=(event:PointerEvent)=>{
   if(event.target instanceof Node&&!playerDock.current?.contains(event.target))setPopup(mode=>mode==='volume'?null:mode);
  };
  document.addEventListener('pointerdown',closeOutside,true);
  return()=>document.removeEventListener('pointerdown',closeOutside,true);
 },[popup]);
 // Total length for the metadata row, read from audio metadata only (never plays).
 useEffect(()=>{
  const controller=new AbortController();
  void (async()=>{
   let sum=0;
   for(const track of tracks){
    const seconds=await readMediaDurationV2(sharedMediaUrlV2(token,'audio',track.audio_file_id),controller.signal);
    if(controller.signal.aborted)return;
    if(seconds===null){setTotal(null);return;}
    sum+=seconds;
   }
   setTotal(formatPackDurationV2(sum));
  })();
  return()=>controller.abort();
 },[token,tracks]);

 // How long the visitor listened goes to the owner's Activity (best effort).
 // A new track, or the same one from the top again, is a new play.
 useListenReportV2({audioRef,path:sharedListensPathV2(token),trackKey:current?current.id+':'+restarts:null,target:current?{beatId:current.id}:null});
 useEffect(()=>{
  const audio=audioRef.current;
  if(!current||!audio)return;
  previewClock.resetTrack();
  audio.load();
  audio.play().then(()=>setPlaying(true)).catch(()=>{setPlaying(false);setPlayerError('Unable to play audio')});
 },[current?.id,previewClock]);

 const toggle=()=>{const a=audioRef.current;if(!a)return;if(a.paused)a.play().then(()=>setPlaying(true)).catch(()=>setPlayerError('Unable to play audio'));else{a.pause();setPlaying(false)}};
 const choose=(beat:PlaybackQueueTrackV2,list:PlaybackQueueTrackV2[])=>{
  setPlayerError('');
  if(current?.id===beat.id){toggle();return;}
  setQueue(appendDistinctQueueV2([],list));setCurrent(beat);setActivePackId(manifest.id);setElapsed(0);setDuration(0);
 };
 const playPack=()=>{if(current)toggle();else if(tracks.length)choose(tracks[0],tracks);};
 const advance=(selectNext:typeof nextQueueTrackV2)=>{
  if(!current)return;
  const target=selectNext(queue,current,repeat,shuffle);
  if(!target){previewClock.resetTrack();if(audioRef.current?.ended)setPlaying(false);return;}
  if(!previewClock.claimTransition())return;
  if(queueTrackKeyV2(target)===queueTrackKeyV2(current)){
   const audio=audioRef.current;
   if(audio){setRestarts(count=>count+1);audio.currentTime=0;setElapsed(0);audio.play().catch(()=>{});}
   previewClock.resetTrack();
   return;
  }
  setCurrent(target);setElapsed(0);
 };
 const next=()=>advance(nextQueueTrackV2);
 const advanceAutomatically=()=>advance(preview?nextPreviewQueueTrackV2:nextQueueTrackV2);
 const previous=()=>{if(!current)return;const index=queue.findIndex(b=>b.id===current.id);if(index>0){setCurrent(queue[index-1]);setElapsed(0)}else if(audioRef.current){previewClock.resetTrack();setRestarts(count=>count+1);audioRef.current.currentTime=0}};
 const canCountPreview=(audio:HTMLAudioElement)=>!audio.paused&&!audio.ended&&!audio.seeking&&audio.readyState>=HTMLMediaElement.HAVE_FUTURE_DATA;
 const togglePreview=()=>{
  const audio=audioRef.current;
  previewClock.setEnabled(!preview,audio&&canCountPreview(audio)?audio.currentTime:null);
  setPreview(!preview);
 };
 const seek=(seconds:number)=>{
  const audio=audioRef.current;
  if(!audio)return;
  audio.currentTime=seconds;setElapsed(seconds);
  if(audio.paused)void audio.play().then(()=>setPlaying(true)).catch(()=>{});
 };
 const copyLink=async()=>{
  try{await navigator.clipboard.writeText(location.origin+location.pathname);setCopyStatus('Link copied');}
  catch{setCopyStatus('Could not copy the link');}
 };
 // T201: the owner may ask for a name and an e-mail, or a 1CE account, first.
 const details:ContactProjectV2={ownerId:manifest.owner_id,kind:manifest.kind,projectId:manifest.id};
 const ask=(access:'contact'|'account',resume:()=>void)=>setGate({access,project:details,owner:link.ownerName,path:sharedContactPathV2(token),link:token,resume});
 const download=async(what:string,work:(signal:AbortSignal)=>Promise<void>,retry:()=>void)=>{
  if(busy)return;
  if(link.downloadAccess==='account'||link.downloadAccess==='contact'&&!contactKeyV2(details)){ask(link.downloadAccess,retry);return;}
  const controller=new AbortController();
  abortRef.current?.abort();
  abortRef.current=controller;
  setBusy(what);setPlayerError('');
  try{await work(controller.signal);}
  catch(e){
   if(controller.signal.aborted)return;
   if(e instanceof DownloadRefusedErrorV2)ask(e.access,retry);
   else setPlayerError(e instanceof Error?e.message:'Unable to download');
  }finally{if(abortRef.current===controller){abortRef.current=null;setBusy(null);}}
 };
 const fetchTrack=async(track:PlaybackQueueTrackV2,signal:AbortSignal)=>{
  const response=await fetch(sharedDownloadUrlV2(token,track.id,details),{credentials:'include',cache:'no-store',signal});
  if(response.ok)return response;
  const failure=await downloadFailureV2(response,details,'Unable to download '+track.title);
  throw response.status===403&&!(failure instanceof DownloadRefusedErrorV2)?Error('Downloads are off for '+track.title):failure;
 };
 const downloadTrack=(track:PlaybackQueueTrackV2):void=>{
  if(link.downloadAccess!=='free'){
   void download(track.id,async signal=>saveDownloadV2(await fetchTrack(track,signal),track.title,signal),()=>downloadTrack(track));
   return;
  }
  // The server checks the per-track rule.
  followDownload(sharedDownloadUrlV2(token,track.id));
 };
 // T205: the server makes the file (one MP3, or a ZIP of MP3s). A file built in the page
 // may not be saved by the browser of a social app, and a phone has to hold it in memory.
 const downloadAll=():void=>void download('all',async signal=>{
  // Beats that only have a WAV are converted once: the server holds each answer while it works.
  let response:Response;
  for(let tries=1;;tries++){
   response=await fetch(sharedDownloadAllUrlV2(token,details,true),{credentials:'include',cache:'no-store',signal});
   if(response.status!==503||tries>=10||(await response.clone().json().catch(()=>null))?.code!=='share_preparing')break;
  }
  if(!response.ok)throw await downloadFailureV2(response,details,'Unable to download');
  const plan=await response.json().catch(()=>null),left=Number(plan?.skipped?.noMp3)||0;
  followDownload(sharedDownloadAllUrlV2(token,details));
  if(left)setPlayerError(left===1?'1 track could not be made into an MP3 and is not in the download.':left+' tracks could not be made into MP3s and are not in the download.');
 },downloadAll);
 const at=Math.max(0,Math.min(elapsed,duration||elapsed));
 const dockComments=link.comments&&current?{
  markers:comments.comments,focused:focusedComment,open:commentsOpen,
  onToggle:()=>{const open=!commentsOpen;setCommentsOpen(open);if(open)setPopup(null);},
  onMarker:(comment:{id:string;at:number})=>{setFocusedComment(comment.id);seek(comment.at);},
  panel:<SharedCommentsPanelV2 comments={comments.comments} loading={comments.loading} enabled={comments.enabled} error={comments.error}
   at={at} focused={focusedComment} onFocus={setFocusedComment} onSeek={seek} onPost={comments.post}/>
 }:undefined;
 const packActive=Boolean(current);
 return <div className={'onece-workspace-shell onece-pack-scroll-contained onece-shared-shell'+(current?' onece-pack-player-visible':'')}>
  <div className="v2-pack-header-surface" aria-hidden="true"/>
  <main className="onece-v2-workspace-main">
   <section className="beat-profile library-page onece-v2-library"><div className="beat-profile-content"><div className="library-items">
    <div className="library-pack-detail v2-pack-detail">
     <a className="library-pack-back onece-shared-home" href="/" aria-label="1CE home" title="1CE"><img src="/1ce-logo.png" alt=""/></a>
     <div className="v2-pack-copy-link">
      <button type="button" className="library-settings onece-profile-nav-copy" aria-label={isBeat?'Copy beat link':'Copy pack link'} title={isBeat?'Copy beat link':'Copy pack link'} onClick={()=>void copyLink()}><CopyLinkIconV2 size={22}/></button>
      {copyStatus&&<span className="onece-profile-copy-status" role="status">{copyStatus}</span>}
     </div>
     <div className={'library-pack-cover beat-art-0 v2-pack-sleeve'+(packActive?' is-current':'')+(packActive&&playing?' is-playing':'')}>
      <span className="v2-pack-sleeve-record" aria-hidden="true"><span className="v2-pack-sleeve-vinyl"/></span>
      <ProjectCoverV2 ownerId={manifest.owner_id} fileId={manifest.cover_file_id} title={manifest.title} className="v2-item-cover" fallbackPackLogo coverStyle={manifest.cover_style} kind="pack" projectId={manifest.id}/>
     </div>
     <div className="v2-pack-right" role="region" aria-label={isBeat?'Beat':'Pack tracks'} tabIndex={0}>
      <header className="library-pack-info"><div className="library-pack-title-row"><div className="library-pack-title-block"><h2>{manifest.title}</h2><p className="v2-pack-metadata"><span>{tracks.length} {tracks.length===1?'track':'tracks'}</span><span aria-hidden="true"> · </span><span title={total===null?'Total duration unavailable':'Total duration'}>{total??'—:—'}</span></p></div><div className="library-pack-play-controls"><button type="button" className="library-pack-shuffle" aria-label={isBeat?'Shuffle':'Shuffle pack'} onClick={()=>{if(tracks.length){const mixed=[...tracks].sort(()=>Math.random()-.5);choose(mixed[0],mixed)}}}><Shuffle size={19}/></button><button type="button" className="library-pack-play" aria-label={(packActive&&playing?'Pause ':'Play ')+manifest.title} onClick={playPack}>{packActive&&playing?<Pause/>:<Play/>}</button></div></div>
       {anyDownload&&<button type="button" className="library-pack-add" onClick={downloadAll} disabled={busy!==null}>
        <span>{busy==='all'?<LoaderCircle size={16} className="onece-shared-spin" aria-hidden="true"/>:<Download size={16} aria-hidden="true"/>}</span>
        <span>{busy==='all'?'Preparing':tracks.length>1?'Download all':'Download'}</span>
       </button>}
      </header>
      {anyDownload&&inAppBrowserV2(navigator.userAgent)&&<p className="onece-shared-browser-hint" role="note">If the download does not start here, open this page in your browser: tap the menu at the top and choose “Open in browser”.</p>}
      <PackTrackListV2 tracks={tracks} current={current} playing={playing} reorderDisabled
       onPlay={beat=>choose(beat as PlaybackQueueTrackV2,tracks)} onOpen={()=>{}} onMenu={()=>{}}
       renderAction={beat=>canDownload(beat.id)?<button type="button" className="onece-shared-track-download" aria-label={'Download '+beat.title} title="Download" disabled={busy!==null} onClick={()=>downloadTrack(beat as PlaybackQueueTrackV2)}>{busy===beat.id?<LoaderCircle size={16} className="onece-shared-spin" aria-hidden="true"/>:<Download size={16} aria-hidden="true"/>}</button>:null}/>
      {hasContactDetailsV2(details)&&<button type="button" className="onece-shared-details" onClick={()=>setDeletingDetails(true)}>Delete my details</button>}
     </div>
    </div>
   </div></div></section>
  </main>
  {current&&<div className="onece-player-dock v2-active-player" ref={playerDock} aria-label="Audio player">
   <PlayerDockV2 current={current} coverUrl={coverUrl} discColor={discColor} waveBars={waveBars} elapsed={elapsed} duration={duration} playing={playing} queue={queue} setQueue={setQueue} repeat={repeat} shuffle={shuffle} preview={preview} togglePreview={togglePreview} popup={popup} muted={muted} volume={volume} playerError={playerError} audioRef={audioRef} previous={previous} toggle={toggle} next={next} setShuffle={setShuffle} setRepeat={setRepeat} setPopup={setPopup} setMuted={setMuted} setVolume={setVolume} setCurrent={setCurrent} setActivePackId={setActivePackId} setElapsed={setElapsed} formatTime={formatTime} SkipBackIcon={SkipBackIcon} SkipForwardIcon={SkipForwardIcon} comments={dockComments}/>
  </div>}
  {playerError&&!current&&<p className="v2-player-error v2-player-notice" role="alert">{playerError}</p>}
  {gate&&<DownloadGateDialogV2 gate={gate} onClose={()=>setGate(null)}/>}
  {deletingDetails&&<DeleteDetailsDialogV2 project={details} onClose={()=>setDeletingDetails(false)}/>}
  <audio ref={audioRef} preload="metadata" src={audioSrc??undefined} aria-label={isBeat?'Beat player':'Pack player'}
   onTimeUpdate={event=>{
    const audio=event.currentTarget;setElapsed(audio.currentTime);
    if(canCountPreview(audio)&&previewClock.sample(audio.currentTime)){advanceAutomatically();return;}
    const upcoming=current&&upcomingTrackToPreloadV2(queue,current,repeat,shuffle,preview);
    preloadNearEndV2(preloader,audio,upcoming?audioUrlFor(upcoming):null);
   }}
   onLoadedMetadata={event=>setDuration(Number.isFinite(event.currentTarget.duration)?event.currentTarget.duration:0)}
   onEnded={event=>{if(event.currentTarget.ended)advanceAutomatically()}}
   onPlaying={event=>previewClock.resume(event.currentTarget.currentTime)}
   onWaiting={event=>previewClock.suspend(event.currentTarget.seeking?undefined:event.currentTarget.currentTime)}
   onSeeking={()=>previewClock.suspend()}
   onSeeked={event=>{if(canCountPreview(event.currentTarget))previewClock.resume(event.currentTarget.currentTime)}}
   onPause={event=>{previewClock.suspend(event.currentTarget.seeking?undefined:event.currentTarget.currentTime);setPlaying(false);}}
   onPlay={()=>{setPlaying(true);setPlayerError('');}}
   onError={()=>{if(!current)return;previewClock.suspend();setPlaying(false);setPlayerError('Audio could not be loaded')}}/>
 </div>;
}

function formatTime(n:number){if(!Number.isFinite(n))return '00:00';const t=Math.floor(n);return String(Math.floor(t/60)).padStart(2,'0')+':'+String(t%60).padStart(2,'0')}
// Same skip icons as the app's dock (library-items-v2).
function SkipBackIcon(){return <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M17.971 4.285A2 2 0 0 1 21 6v12a2 2 0 0 1-3.029 1.715l-9.997-5.998a2 2 0 0 1-.003-3.432z"/><path d="M3 20V4"/></svg>}
function SkipForwardIcon(){return <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 4v16"/><path d="M6.029 4.285A2 2 0 0 0 3 6v12a2 2 0 0 0 3.029 1.715l9.997-5.998a2 2 0 0 0 .003-3.432z"/></svg>}
