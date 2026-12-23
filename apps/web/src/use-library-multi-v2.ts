// Multi-selection glue for the Home grid and the user's own open pack (T190):
// turns the visible cards or tracks into the selection hook's projects, loads
// pack tracks and runs queue/download/batch.
import {useRef,type Dispatch,type MutableRefObject,type SetStateAction} from 'react';
import type {BulkVisualItemV2} from './bulk-visual-v2';
import {apiBase,apiFetch} from './api-client-v2';
import {notifyV2DataChanged} from './data-refresh-v2';
import {useHomeMultiSelectionV2,homeProjectKeyV2,type HomeSelectionProjectV2,type MultiActionV2} from './home-multi-selection-v2';
import {fetchLibraryPackTracksV2} from './library-home-api-v2';
import {downloadOwnedSelectionV2} from './owner-download-v2';
import {appendDistinctQueueV2,type PlaybackQueueTrackV2} from './playback-queue-v2';
import type {LibraryBeatV2,LibraryPackV2,LibraryProjectsV2} from './project-read-v2';

type BeatItem=LibraryBeatV2;

export function useLibraryMultiV2({userId,active,openedPack,packShown,openedTracks,openedBeat,loadedViewerId,shownPacks,shownBeats,allBeats,allPacks,flagsReady,player,setOpenedTracks,setOpenedBeat,setOpenedPack,setData}:{
 userId?:number;
 active:boolean;
 openedPack:LibraryPackV2|null;
 /** The open pack is on screen, on Home or on the profile. */
 packShown:boolean;
 openedTracks:BeatItem[];
 openedBeat:BeatItem|null;
 loadedViewerId:number|null;
 shownPacks:LibraryPackV2[];
 shownBeats:BeatItem[];
 /** Every beat of the user, also the ones that are only in packs. */
 allBeats:BeatItem[];
 allPacks:LibraryPackV2[];
 flagsReady:boolean;
 player:{
  currentRef:MutableRefObject<PlaybackQueueTrackV2|null>;
  choose:(beat:BeatItem,list:BeatItem[],packId?:string|null,packCoverId?:number|null)=>void;
  setQueue:Dispatch<SetStateAction<PlaybackQueueTrackV2[]>>;
  audioRef:MutableRefObject<HTMLAudioElement|null>;
  setCurrent:Dispatch<SetStateAction<PlaybackQueueTrackV2|null>>;
  setPlaying:Dispatch<SetStateAction<boolean>>;
  setDuration:Dispatch<SetStateAction<number>>;
  setElapsed:Dispatch<SetStateAction<number>>;
  setActivePackId:Dispatch<SetStateAction<string|null>>;
 };
 setOpenedTracks:Dispatch<SetStateAction<BeatItem[]>>;
 setOpenedBeat:Dispatch<SetStateAction<BeatItem|null>>;
 setOpenedPack:Dispatch<SetStateAction<LibraryPackV2|null>>;
 setData:Dispatch<SetStateAction<LibraryProjectsV2>>;
}){
 const multiViewer=useRef(userId);multiViewer.current=userId;
 // A pack opened from the profile lends its cover to tracks without one, so the
 // cover fields come from the user's own row.
 const ownCover=(track:BeatItem)=>{
  const row=allBeats.find(beat=>beat.id===track.id);
  return row?{...track,cover_file_id:row.cover_file_id,cover_style:row.cover_style}:track;
 };
 const ownPack=openedPack&&openedPack.owner_id===userId?openedPack:null;
 const multiProjects:HomeSelectionProjectV2[]=openedPack
  ?openedTracks.filter(b=>b.owner_id===userId).map(b=>({...ownCover(b),kind:'beat' as const}))
  :[...shownPacks.map(p=>({...p,kind:'pack' as const})),...shownBeats.map(b=>({...b,kind:'beat' as const}))];
 const loadMultiTracks=async(projects:HomeSelectionProjectV2[],signal:AbortSignal)=>{
  const beats:BeatItem[]=[];
  for(const project of projects){
   if(signal.aborted)throw new DOMException('Cancelled','AbortError');
   if(project.kind==='beat')beats.push(project);else beats.push(...await fetchLibraryPackTracksV2(project,signal,'Unable to load selected pack'));
  }
  return appendDistinctQueueV2([],beats);
 };
 const runMulti=async(action:MultiActionV2,projects:HomeSelectionProjectV2[],options:{title:string;target?:string;signal:AbortSignal;progress:(value:string)=>void})=>{
  const owner=userId;
  if(!owner||projects.some(p=>p.owner_id!==owner))throw Error('Selected projects are unavailable');
  const ensureViewer=()=>{if(options.signal.aborted||multiViewer.current!==owner)throw new DOMException('Cancelled','AbortError')};
  if(action==='queue'){
   const beats=await loadMultiTracks(projects,options.signal);ensureViewer();
   if(!beats.length)throw Error('No tracks available');
   const tracks=beats.map(b=>({...b,queue_pack_id:null}));
   if(!player.currentRef.current)player.choose(tracks[0],tracks);
   else player.setQueue(previous=>appendDistinctQueueV2(previous,tracks));
   return;
  }
  if(action==='download'){await downloadOwnedSelectionV2(projects,options.signal,options.progress);return;}
  if(!apiBase)throw Error('API is not configured');
  const payload=await apiFetch('/api/library/projects/batch',{method:'POST',json:{action,projects:projects.map(p=>({kind:p.kind,id:p.id})),title:options.title,targetPackId:options.target},signal:options.signal,error:'Unable to update projects'});
  notifyV2DataChanged(['library','publications','saves','shares'],owner);
  ensureViewer();
  if(action==='hide-home'){
   const ids=new Set(projects.map(p=>p.id));
   setData(previous=>({...previous,beats:previous.beats.map(b=>ids.has(b.id)?{...b,library_visible:false}:b)}));
  }
  if(action==='delete'){
   const removed=new Set<string>(Array.isArray(payload.trashedBeatIds)?payload.trashedBeatIds.filter((id:unknown)=>typeof id==='string'):[]);
   const packs=new Set(projects.filter(p=>p.kind==='pack').map(p=>p.id));
   player.setQueue(previous=>previous.filter(track=>track.owner_id!==owner||!removed.has(track.id)));
   setOpenedTracks(previous=>previous.filter(track=>!removed.has(track.id)));
   setOpenedBeat(previous=>previous&&removed.has(previous.id)?null:previous);
   setOpenedPack(previous=>previous&&packs.has(previous.id)?null:previous);
   player.setActivePackId(previous=>previous&&packs.has(previous)?null:previous);
   if(player.currentRef.current?.owner_id===owner&&removed.has(player.currentRef.current.id)){
    player.audioRef.current?.pause();player.setCurrent(null);player.setPlaying(false);player.setDuration(0);player.setElapsed(0);
   }
  }
 };
 // Bulk visual edit (T181): the grid, the open pack, the player and the queue change at once.
 const onVisualSaved=(items:BulkVisualItemV2[])=>{
  const saved=new Map(items.map(item=>[item.id,{cover_file_id:item.coverFileId,cover_style:item.style}]));
  const restyle=<T extends {id:string;owner_id:number}>(beat:T):T=>beat.owner_id===userId&&saved.has(beat.id)?{...beat,...saved.get(beat.id)}:beat;
  setData(previous=>({...previous,beats:previous.beats.map(restyle)}));
  setOpenedTracks(previous=>previous.map(restyle));
  player.setCurrent(previous=>previous&&restyle(previous));
  player.setQueue(previous=>previous.map(restyle));
 };
 const multi=useHomeMultiSelectionV2({enabled:Boolean(userId&&!openedBeat&&loadedViewerId===Number(userId)&&(openedPack?ownPack&&packShown:active)),packId:openedPack?.id??null,viewerId:userId,projects:multiProjects,packs:allPacks,loadTracks:loadMultiTracks,run:runMulti,canPublish:flagsReady,onVisualSaved});
 return {multi,multiProjects,loadMultiTracks,runMulti};
}
