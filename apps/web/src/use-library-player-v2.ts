// Playback state for the Library: the audio element, queue, A-B loop, preview
// clock and the requests that arrive from Profile/Catalog. The page renders it.
import {useEffect,useLayoutEffect,useRef,useState,type Dispatch,type MutableRefObject,type SetStateAction} from 'react';
import {apiBase,apiUrl} from './api-client-v2';
import {useAudioLoopV2,type AudioLoopV2} from './beat-wave-tools-v2';
import {preloadNearEndV2,useNextTrackPreloadV2} from './next-track-preload-v2';
import {fetchPlayableProjectV2} from './public-project-actions-v2';
import {useProjectCoverUrlV2,useRecordDiscColorV2} from './project-cover-v2';
import type {LibraryBeatV2,LibraryPackV2} from './project-read-v2';
import {PlayerPreviewV2} from './player-preview-v2';
import {useWaveform} from './player-waveform-v2';
import {appendDistinctQueueV2,queueTrackKeyV2,nextQueueTrackV2,nextPreviewQueueTrackV2,tracksFromPlayableProjectV2,upcomingTrackToPreloadV2,type PlaybackQueueTrackV2} from './playback-queue-v2';

type BeatItem=LibraryBeatV2;
type PackItem=LibraryPackV2;
type PlaybackRequest={ownerId:number;kind:'beat'|'pack';id:string;nonce:number};
type PlaybackState={ownerId:number;kind:'beat'|'pack';id:string;playing:boolean;trackOwnerId:number;trackId:string};

export function useLibraryPlayerV2({userId,openedBeat,setOpenedBeat,detailOrigin,openRequest,playRequest,queueRequest,detailRequest,setDetailPending,setDetailError,setActionError,onPlayerVisibility,onPlaybackChange}:{
 userId?:number;
 openedBeat:BeatItem|null;
 setOpenedBeat:Dispatch<SetStateAction<BeatItem|null>>;
 detailOrigin:'home'|'profile'|null;
 openRequest?:PlaybackRequest|null;
 playRequest?:PlaybackRequest|null;
 queueRequest?:PlaybackRequest|null;
 detailRequest:MutableRefObject<AbortController|null>;
 setDetailPending:(pending:boolean)=>void;
 setDetailError:(message:string)=>void;
 setActionError:(message:string)=>void;
 onPlayerVisibility?:(visible:boolean)=>void;
 onPlaybackChange?:(state:PlaybackState|null)=>void;
}){
 const [current,setCurrent]=useState<PlaybackQueueTrackV2|null>(null);
 const currentRef=useRef<PlaybackQueueTrackV2|null>(null);
 currentRef.current=current;
 const [queue,setQueue]=useState<PlaybackQueueTrackV2[]>([]);
 const [playing,setPlaying]=useState(false);
 const [activePackId,setActivePackId]=useState<string|null>(null);
 const [elapsed,setElapsed]=useState(0);
 const [duration,setDuration]=useState(0);
 const [playerError,setPlayerError]=useState('');
 const [popup,setPopup]=useState<'queue'|'volume'|null>(null);
 const playerDock=useRef<HTMLDivElement|null>(null);
 const audioRef=useRef<HTMLAudioElement|null>(null);
 // T121: A-B loop of the playing track (set on the beat's waveform). A new track clears it.
 const [audioLoop,setAudioLoop]=useState<AudioLoopV2|null>(null);
 const playerSurfaces=useRef<HTMLDivElement|null>(null);
 const preparedTrack=useRef<string|null>(null);
 const [volume,setVolume]=useState(1);
 const [muted,setMuted]=useState(false);
 const [shuffle,setShuffle]=useState(false);
 const [repeat,setRepeat]=useState<'off'|'all'|'one'>('off');
 const [preview,setPreview]=useState(false);
 const [previewClock]=useState(()=>new PlayerPreviewV2());
 // Times a track went back to the top without changing: each one is a new play (T199).
 const [restarts,setRestarts]=useState(0);
 const waveBars=useWaveform(current?.audio_file_id??null,current?.owner_id??userId??null,userId);
 const coverUrl=useProjectCoverUrlV2(current?.owner_id??userId??null,current?.cover_file_id??null);
 // A pack's disc must use its own cover, not the currently playing member's
 // independent artwork. Explicit null means a coverless pack (neutral hue).
 const dockPackCoverUrl=useProjectCoverUrlV2(activePackId?current?.owner_id:null,activePackId?current?.queue_pack_cover_file_id:null);
 const dockDiscColor=useRecordDiscColorV2(activePackId?dockPackCoverUrl:coverUrl);
 const currentTrackKey=current?queueTrackKeyV2(current):null;
 const lastTrackKey=useRef(currentTrackKey);
 const audioUrlFor=(track:PlaybackQueueTrackV2)=>apiUrl('/api/public/audio/'+(track.owner_id??userId)+'/'+track.audio_file_id);
 const {src:audioSrc,preloader}=useNextTrackPreloadV2(current?audioUrlFor(current):null);
 useEffect(()=>{
  if(popup!=='volume')return;
  const closeOutside=(event:PointerEvent)=>{
   if(event.target instanceof Node&&!playerDock.current?.contains(event.target))setPopup(mode=>mode==='volume'?null:mode);
  };
  document.addEventListener('pointerdown',closeOutside,true);
  return()=>document.removeEventListener('pointerdown',closeOutside,true);
 },[popup]);
 useEffect(()=>{if(audioRef.current){audioRef.current.volume=volume;audioRef.current.muted=muted}},[volume,muted,current?.id]);
 useEffect(()=>{if(!popup)return;const key=(e:KeyboardEvent)=>{if(e.key==='Escape')setPopup(null)};document.addEventListener('keydown',key);return()=>document.removeEventListener('keydown',key)},[popup]);
 useEffect(()=>{setAudioLoop(previous=>previous&&previous.key!==currentTrackKey?null:previous)},[currentTrackKey]);
 useAudioLoopV2(audioRef,audioLoop,currentTrackKey);
 useLayoutEffect(()=>{
  const audio=audioRef.current;
  const surfaces=playerSurfaces.current;
  if(!audio||!surfaces)return;
  let frame=0;
  const recordTurnSeconds=75;
  // Single source of rotation for the dock, beat detail, Home and Profile cards.
  // All views read the same angle from the actual HTMLAudioElement.currentTime.
  const paint=()=>{
   const angle=((audio.currentTime%recordTurnSeconds)*360/recordTurnSeconds)+'deg';
   surfaces.style.setProperty('--v2-record-rotation',angle);
   document.documentElement.style.setProperty('--v2-record-rotation',angle);
  };
  const tick=()=>{paint();frame=requestAnimationFrame(tick);};
  paint();
  if(playing)frame=requestAnimationFrame(tick);
  audio.addEventListener('timeupdate',paint);
  return()=>{cancelAnimationFrame(frame);audio.removeEventListener('timeupdate',paint);document.documentElement.style.removeProperty('--v2-record-rotation');};
 },[current?.owner_id,current?.id,current?.audio_file_id,playing]);
 useEffect(()=>{onPlayerVisibility?.(Boolean(current));return ()=>onPlayerVisibility?.(false)},[Boolean(current),onPlayerVisibility]);
 useLayoutEffect(()=>{
  if(lastTrackKey.current===currentTrackKey)return;
  lastTrackKey.current=currentTrackKey;
  if(!openedBeat||!current||queueTrackKeyV2(openedBeat)===currentTrackKey)return;
  if(detailOrigin==='profile'&&openRequest?.kind==='beat'){
   detailRequest.current?.abort();setDetailPending(false);setDetailError('');
  }
  setOpenedBeat(current);setActionError('');
 },[current,currentTrackKey,openedBeat,detailOrigin,openRequest?.kind]);
 useEffect(()=>{
  if(!openedBeat||current)return;
  const track={...openedBeat,queue_pack_id:null};
  preparedTrack.current=queueTrackKeyV2(track);
  setPlayerError('');setQueue([track]);setCurrent(track);
 },[openedBeat,current]);
 useEffect(()=>{
  previewClock.resetTrack();
  const audio=audioRef.current;
  if(!audio||!current){preparedTrack.current=null;return;}
  audio.load();
  if(preparedTrack.current===queueTrackKeyV2(current))return;
  preparedTrack.current=null;
  audio.play().then(()=>setPlaying(true)).catch(()=>{setPlaying(false);setPlayerError('Unable to play audio')});
 },[current?.owner_id,current?.id,current?.audio_file_id,previewClock]);
 const toggle=()=>{const a=audioRef.current;if(!a)return;if(a.paused)a.play().then(()=>setPlaying(true)).catch(()=>setPlayerError('Unable to play audio'));else{a.pause();setPlaying(false)}};
 const choose=(beat:BeatItem,list:BeatItem[],packId:string|null=null,packCoverId:number|null=null,packCoverStyle:unknown=null)=>{
  // T164: the pack's cover style travels with its tracks so the dock disc can
  // wear the pack template and colour instead of a grey placeholder.
  const packFields={queue_pack_id:packId,queue_pack_cover_file_id:packId?packCoverId:null,queue_pack_cover_style:packId?packCoverStyle:null};
  const tracks:PlaybackQueueTrackV2[]=list.map(item=>({...item,...packFields}));
  const selected=tracks.find(item=>item.id===beat.id&&item.owner_id===beat.owner_id)||{...beat,...packFields};
  setPlayerError('');
  if(current?.id===selected.id&&current?.owner_id===selected.owner_id&&activePackId===packId){toggle();return;}
  setActivePackId(packId);setQueue(appendDistinctQueueV2([],tracks));setCurrent(selected);
  if(preparedTrack.current===queueTrackKeyV2(selected)&&current?.audio_file_id===selected.audio_file_id){
   if(audioRef.current?.paused)toggle();
   return;
  }
  setElapsed(0);setDuration(0);
 };
 const addToQueue=(beat:BeatItem)=>{
  if(!current){choose(beat,[beat])}
  else setQueue(previous=>appendDistinctQueueV2(previous,[{...beat,queue_pack_id:null}]));
 };
 const advance=(selectNext:typeof nextQueueTrackV2)=>{
  if(!current)return;
  const target=selectNext(queue,current,repeat,shuffle);
  if(!target){
   previewClock.resetTrack();
   if(audioRef.current?.ended)setPlaying(false);
   return;
  }
  if(!previewClock.claimTransition())return;
  if(queueTrackKeyV2(target)===queueTrackKeyV2(current)){
   const audio=audioRef.current;
   if(audio){setRestarts(count=>count+1);audio.currentTime=0;setElapsed(0);audio.play().catch(()=>{});}
   previewClock.resetTrack();
   return;
  }
  setCurrent(target);setActivePackId(target.queue_pack_id??null);setElapsed(0);
 };
 const next=()=>advance(nextQueueTrackV2);
 const advanceAutomatically=()=>advance(preview?nextPreviewQueueTrackV2:nextQueueTrackV2);
 const previous=()=>{if(!current)return;const index=queue.findIndex(b=>b.id===current.id&&b.owner_id===current.owner_id);if(index>0){setCurrent(queue[index-1]);setActivePackId(queue[index-1].queue_pack_id??null);setElapsed(0)}else if(audioRef.current){previewClock.resetTrack();setRestarts(count=>count+1);audioRef.current.currentTime=0}};
 const canCountPreview=(audio:HTMLAudioElement)=>!audio.paused&&!audio.ended&&!audio.seeking&&audio.readyState>=HTMLMediaElement.HAVE_FUTURE_DATA;
 const togglePreview=()=>{
  const audio=audioRef.current;
  previewClock.setEnabled(!preview,audio&&canCountPreview(audio)?audio.currentTime:null);
  setPreview(!preview);
 };
 const countPreview=(audio:HTMLAudioElement)=>{
  setElapsed(audio.currentTime);
  if(canCountPreview(audio)&&previewClock.sample(audio.currentTime)){advanceAutomatically();return;}
  const upcoming=current&&upcomingTrackToPreloadV2(queue,current,repeat,shuffle,preview);
  preloadNearEndV2(preloader,audio,upcoming?audioUrlFor(upcoming):null);
 };
 const playPack=async(p:PackItem)=>{if(activePackId===p.id&&current?.owner_id===p.owner_id){toggle();return;}try{setPlayerError('');const project=await fetchPlayableProjectV2(p.owner_id,'pack',p.id);const beats=tracksFromPlayableProjectV2(project);if(!beats.length)throw Error('Pack has no playable beats');choose(beats[0],beats,p.id,project.cover_file_id,project.cover_style)}catch(e){setPlayerError(e instanceof Error?e.message:'Unable to load pack')}};
 // A Profile/Catalog/Saves play request resolves the original owner's project.
 // The owner-only Library list must never be used for cross-user playback.
 useEffect(()=>{
  if(!playRequest||!apiBase)return;
  const {ownerId,kind,id}=playRequest;
  const sameProject=!!current&&current.owner_id===ownerId&&
   (kind==='pack'?activePackId===id:activePackId===null&&current.id===id);
  if(sameProject){toggle();return;}
  const controller=new AbortController();
  setPlayerError('');
  void (async()=>{
   try{
    // Home and Profile share the validated, server-authorized playback manifest.
    const project=await fetchPlayableProjectV2(ownerId,kind,id,controller.signal);
    const tracks=tracksFromPlayableProjectV2(project);
    if(!tracks.length)throw Error('Project has no playable audio');
    if(!controller.signal.aborted)choose(tracks[0],tracks,kind==='pack'?id:null,project.cover_file_id,project.cover_style);
   }catch(error){if(!controller.signal.aborted)setPlayerError(error instanceof Error?error.message:'Unable to play this project');}
  })();
  return()=>controller.abort();
 },[playRequest?.nonce]);
 // Queue-only requests never replace the playing track. Playback manifests
 // remain server-authorized; packs append their member beats in original order.
 useEffect(()=>{
  if(!queueRequest)return;
  const controller=new AbortController();
  const {ownerId,kind,id}=queueRequest;
  setPlayerError('');
  void (async()=>{
   try{
    const project=await fetchPlayableProjectV2(ownerId,kind,id,controller.signal);
    const tracks=tracksFromPlayableProjectV2(project).map(beat=>({...beat,queue_pack_id:kind==='pack'?id:null,queue_pack_cover_file_id:kind==='pack'?project.cover_file_id:null,queue_pack_cover_style:kind==='pack'?project.cover_style:null}));
    if(!tracks.length)throw Error('No playable tracks to queue');
    if(controller.signal.aborted)return;
    if(!currentRef.current){choose(tracks[0],tracks,kind==='pack'?id:null,project.cover_file_id,project.cover_style);}
    else setQueue(previous=>appendDistinctQueueV2(previous,tracks));
   }catch(error){
    if(!controller.signal.aborted)setPlayerError(error instanceof Error?error.message:'Unable to add to queue');
   }
  })();
  return()=>controller.abort();
 },[queueRequest?.nonce]);
 useEffect(()=>{
  if(!current){onPlaybackChange?.(null);return;}
  onPlaybackChange?.({ownerId:current.owner_id??userId!,kind:activePackId?'pack':'beat',
   id:activePackId||current.id,playing,trackOwnerId:current.owner_id??userId!,trackId:current.id});
 },[current?.owner_id,current?.id,activePackId,playing,onPlaybackChange,userId]);
 const openedIsCurrent=Boolean(openedBeat&&current&&queueTrackKeyV2(openedBeat)===queueTrackKeyV2(current));
 const openedCoverUrl=useProjectCoverUrlV2(openedIsCurrent?null:openedBeat?.owner_id,openedIsCurrent?null:openedBeat?.cover_file_id);
 // T146: a trimmed beat keeps its id; every place holding it gets the new audio.
 const replaceTrackAudio=(ownerId:number,beatId:string,audioFileId:number)=>{
  const swap=<T extends LibraryBeatV2>(track:T):T=>track.id===beatId&&track.owner_id===ownerId?{...track,audio_file_id:audioFileId}:track;
  setCurrent(track=>track?swap(track):track);
  setQueue(tracks=>tracks.map(swap));
  setOpenedBeat(track=>track?swap(track):track);
 };
 const reset=()=>{
  audioRef.current?.pause();setCurrent(null);setQueue([]);setPlaying(false);
  setActivePackId(null);setPopup(null);setPlayerError('');
 };
 return {
  current,setCurrent,currentRef,queue,setQueue,playing,setPlaying,activePackId,setActivePackId,
  elapsed,setElapsed,duration,setDuration,playerError,setPlayerError,popup,setPopup,
  playerDock,audioRef,audioSrc,audioLoop,setAudioLoop,playerSurfaces,
  volume,setVolume,muted,setMuted,shuffle,setShuffle,repeat,setRepeat,preview,
  previewClock,restarts,waveBars,coverUrl,dockPackCoverUrl,dockDiscColor,currentTrackKey,
  openedIsCurrent,openedCoverUrl,toggle,choose,addToQueue,next,previous,playPack,
  togglePreview,countPreview,canCountPreview,advanceAutomatically,replaceTrackAudio,reset
 };
}

export function formatTime(n:number){if(!Number.isFinite(n))return '00:00';const t=Math.floor(n);return String(Math.floor(t/60)).padStart(2,'0')+':'+String(t%60).padStart(2,'0')}
