// The opened pack: tracks, metadata, upload/drop, ordering, removal and the
// copy-link status. It owns every request that belongs to one pack.
import {useEffect,useRef,useState,type Dispatch,type MutableRefObject,type SetStateAction} from 'react';
import {apiFetch} from './api-client-v2';
import {notifyV2DataChanged,subscribeV2DataChanges} from './data-refresh-v2';
import {fetchLibraryPackTracksV2} from './library-home-api-v2';
import type {PackImportV2} from './library-upload-v1';
import {usePackDetailMetadataV2} from './pack-detail-metadata-v2';
import {addFilesToOwnedPack} from './pack-drop-upload-v2';
import {movePackTrackV2,savePackTrackOrderV2,syncPackPlaybackOrderV2} from './pack-track-order-v2';
import type {OwnedPackCacheV2} from './owned-pack-cache-v2';
import type {PlaybackQueueTrackV2} from './playback-queue-v2';
import {publicProjectLinkV2} from './public-project-actions-v2';
import type {LibraryBeatV2,LibraryPackV2} from './project-read-v2';

type BeatItem=LibraryBeatV2;
type PackItem=LibraryPackV2;

export function useLibraryPackV2({userId,viewerName,active,packImport,profileRouteKey,ownPackCache,detailOrigin,detailRequest,setDetailOrigin,setOpenedBeat,setDetailPending,setDetailError,setQueue,copyProjectLink}:{
 userId?:number;
 viewerName?:string;
 active:boolean;
 packImport?:PackImportV2|null;
 profileRouteKey:string|null;
 ownPackCache:MutableRefObject<OwnedPackCacheV2<BeatItem[]>>;
 detailOrigin:'home'|'profile'|null;
 detailRequest:MutableRefObject<AbortController|null>;
 setDetailOrigin:(origin:'home'|'profile'|null)=>void;
 setOpenedBeat:Dispatch<SetStateAction<BeatItem|null>>;
 setDetailPending:(pending:boolean)=>void;
 setDetailError:(message:string)=>void;
 setQueue:Dispatch<SetStateAction<PlaybackQueueTrackV2[]>>;
 copyProjectLink:(kind:'beat'|'pack',id:string,onError?:(message:string)=>void)=>Promise<boolean>;
}){
 const [openedPack,setOpenedPack]=useState<PackItem|null>(null);
 const [openedTracks,setOpenedTracks]=useState<BeatItem[]>([]);
 const appliedImport=useRef<PackImportV2|null>(null);
 const [packCopyStatus,setPackCopyStatus]=useState<{packId:string;message:string}|null>(null);
 const [packLoading,setPackLoading]=useState(false);
 const [packError,setPackError]=useState('');
 const packMetadata=usePackDetailMetadataV2(active||profileRouteKey!==null?openedPack:null,openedTracks,packLoading||Boolean(packError),userId,viewerName);
 const packRequest=useRef<AbortController|null>(null);
 const [packUploading,setPackUploading]=useState(false);
 const [packUploadProgress,setPackUploadProgress]=useState('');
 const [packUploadError,setPackUploadError]=useState('');
 const packUploadRef=useRef<AbortController|null>(null);
 const packFileInput=useRef<HTMLInputElement|null>(null);
 useEffect(()=>()=>packUploadRef.current?.abort(),[userId]);
 useEffect(()=>()=>packRequest.current?.abort(),[]);
 const packOrderRequest=useRef<AbortController|null>(null);
 const [packOrderPending,setPackOrderPending]=useState(false);
 const [packOrderError,setPackOrderError]=useState<{packId:string;message:string}|null>(null);
 useEffect(()=>{
  setPackOrderError(null);
  return ()=>{
   if(!packOrderRequest.current)return;
   ownPackCache.current.clear();
   packOrderRequest.current.abort();
  };
 },[openedPack?.id,openedPack?.owner_id,userId]);
 const packRemoveRequest=useRef<AbortController|null>(null);
 const [packRemovingBeatId,setPackRemovingBeatId]=useState<string|null>(null);
 const [packRemoveError,setPackRemoveError]=useState<{packId:string;message:string}|null>(null);
 useEffect(()=>{
  setPackRemoveError(null);
  return()=>packRemoveRequest.current?.abort();
 },[openedPack?.id,openedPack?.owner_id,userId]);
 const canEditOpenedPack=Boolean(openedPack&&userId&&openedPack.owner_id===userId);
 const visibleImport=openedPack&&packImport?.pack.id===openedPack.id?packImport:null;
 const packBusy=packUploading||visibleImport?.pending||packOrderPending||Boolean(packRemovingBeatId);
 /** Reads the tracks of the open pack. A quiet read keeps the current list when it fails. */
 const readTracks=async(pack:PackItem,quiet:boolean)=>{
  packRequest.current?.abort();
  const controller=new AbortController();
  packRequest.current=controller;
  const generation=ownPackCache.current.token();
  try{
   const tracks=await fetchLibraryPackTracksV2(pack,controller.signal,'Unable to load pack');
   if(controller.signal.aborted)return;
   // The cache refuses a read that is older than its last clear; the page still shows it.
   ownPackCache.current.put(userId,pack.owner_id,pack.id,tracks,generation);
   // An equal list keeps its identity, so a refresh never cancels a drag.
   setOpenedTracks(previous=>JSON.stringify(previous)===JSON.stringify(tracks)?previous:tracks);setPackError('');
  }catch(e){if(!controller.signal.aborted&&!quiet){setOpenedTracks([]);setPackError(e instanceof Error?e.message:'Unable to load pack')}}
  finally{if(!controller.signal.aborted)setPackLoading(false)}
 };
 const openPack=async(pack:PackItem)=>{
  packUploadRef.current?.abort();setPackUploadError('');
  setDetailOrigin('home');setOpenedBeat(null);setDetailPending(false);setDetailError('');
  const cached=ownPackCache.current.get(userId,pack.owner_id,pack.id);
  setOpenedPack(pack);setOpenedTracks(cached??[]);setPackError('');setPackLoading(cached===undefined);
  await readTracks(pack,false);
 };
 // A library change (this screen, another tab or an upload) can alter the open
 // pack. Local edits already update the list themselves, so they are not re-read.
 const refreshOpenedPack=useRef(()=>{});
 refreshOpenedPack.current=()=>{
  if(!openedPack||!canEditOpenedPack||visibleImport?.pending||packUploadRef.current||packOrderRequest.current||packRemoveRequest.current)return;
  void readTracks(openedPack,!packLoading&&!packError);
 };
 useEffect(()=>subscribeV2DataChanges(['library'],()=>refreshOpenedPack.current(),userId),[userId]);
 const closePack=()=>{
  packUploadRef.current?.abort();packRequest.current?.abort();
  setOpenedPack(null);setOpenedTracks([]);setPackLoading(false);setPackError('');
 };
 const copyOpenedPackLink=async(pack:PackItem)=>{
  setPackCopyStatus(null);
  const showStatus=(message:string)=>setPackCopyStatus({packId:pack.id,message});
  const showCopyError=()=>showStatus('Could not copy the pack link');
  if(pack.owner_id===userId){
   if(await copyProjectLink('pack',pack.id,showCopyError))showStatus('Link copied');
   return;
  }
  try{
   await navigator.clipboard.writeText(publicProjectLinkV2(window.location.origin,pack.owner_id,'pack',pack.id));
   showStatus('Link copied');
  }catch{showCopyError()}
 };
 const removeBeatFromOpenedPack=async(beat:BeatItem)=>{
  const pack=openedPack;
  if(!pack||!canEditOpenedPack||packBusy||packRemoveRequest.current||
   beat.owner_id!==pack.owner_id||!openedTracks.some(item=>item.id===beat.id))return;
  const controller=new AbortController();
  packRemoveRequest.current=controller;
  setPackRemovingBeatId(beat.id);setPackRemoveError(null);
  try{
   await apiFetch('/api/library/projects/pack/'+pack.id+'/beat/'+beat.id,{
    method:'DELETE',cache:'no-store',signal:controller.signal,error:'Unable to remove beat from pack'
   });
   if(controller.signal.aborted)return;
   // Only unlink the membership. Preserve the active audio and its playback queue.
   // A read that started before the removal would bring the track back.
   packRequest.current?.abort();
   ownPackCache.current.clear();
   setOpenedTracks(previous=>previous.filter(item=>item.id!==beat.id));
   setOpenedBeat(previous=>previous?.id===beat.id?null:previous);
   notifyV2DataChanged(['library','publications','saves'],userId);
  }catch(error){
   if(!controller.signal.aborted)setPackRemoveError({packId:pack.id,message:error instanceof Error?error.message:'Unable to remove beat from pack'});
  }finally{
   if(packRemoveRequest.current===controller){packRemoveRequest.current=null;setPackRemovingBeatId(null);}
  }
 };
 const reorderOpenedPack=async(fromId:string,toId:string)=>{
  const pack=openedPack;
  if(!pack||!canEditOpenedPack||packBusy||packOrderRequest.current||packUploadRef.current)return;
  const next=movePackTrackV2(openedTracks,fromId,toId);
  if(next===openedTracks)return;
  const ids=next.map(track=>track.id);
  const controller=new AbortController();
  packOrderRequest.current=controller;
  setPackOrderPending(true);setPackOrderError(null);
  const applyOrder=(tracks:BeatItem[])=>{
   if(controller.signal.aborted)return;
   // A cached pack can already be open while its original read is in flight.
   packRequest.current?.abort();
   if(detailOrigin==='profile')detailRequest.current?.abort();
   ownPackCache.current.clear();
   ownPackCache.current.put(userId,pack.owner_id,pack.id,tracks,ownPackCache.current.token());
   setOpenedTracks(tracks);
   setQueue(queue=>syncPackPlaybackOrderV2(queue,pack.owner_id,pack.id,tracks.map(track=>track.id)));
  };
  try{
   await savePackTrackOrderV2(pack.id,openedTracks.map(track=>track.id),ids,controller.signal);
   applyOrder(next);
  }catch(error){
   if(controller.signal.aborted)return;
   ownPackCache.current.clear();
   const refreshed=await fetchLibraryPackTracksV2(pack,controller.signal).catch(()=>null);
   if(controller.signal.aborted)return;
   if(refreshed){
    applyOrder(refreshed);
    if(refreshed.length===ids.length&&refreshed.every((beat,index)=>beat.id===ids[index]))return;
   }
   setPackOrderError({packId:pack.id,message:error instanceof Error?error.message:'Unable to save the track order'});
  }finally{
   if(packOrderRequest.current===controller){packOrderRequest.current=null;setPackOrderPending(false);}
  }
 };
 const addPackFiles=async(files:File[])=>{
  const pack=openedPack;
  if(!pack||!canEditOpenedPack||packBusy||packUploadRef.current||!files.length)return;
  const controller=new AbortController();packUploadRef.current=controller;
  setPackUploading(true);setPackUploadError('');setPackUploadProgress('');
  try{
   const result=await addFilesToOwnedPack(pack.id,files,controller.signal,setPackUploadProgress);
   if(controller.signal.aborted)return;
   if(result.added){
    ownPackCache.current.clear();
    const tracks=await fetchLibraryPackTracksV2(pack,controller.signal,'Unable to refresh pack');
    if(!controller.signal.aborted){packRequest.current?.abort();setPackLoading(false);setOpenedTracks(tracks);notifyV2DataChanged(['library'],userId);}
   }
   if(result.errors.length)setPackUploadError(result.errors.join(' | '));
  }catch(error){if(!controller.signal.aborted)setPackUploadError(error instanceof Error?error.message:'Unable to add tracks')}
  finally{if(packUploadRef.current===controller){packUploadRef.current=null;setPackUploading(false);setPackUploadProgress('')}}
 };
 useEffect(()=>{
  if(!active||!packImport||packImport.pack.owner_id!==userId||appliedImport.current===packImport)return;
  const firstUpdate=appliedImport.current?.pack.id!==packImport.pack.id;
  appliedImport.current=packImport;
  if(!firstUpdate&&openedPack?.id!==packImport.pack.id)return;
  packRequest.current?.abort();detailRequest.current?.abort();
  setDetailOrigin('home');setDetailPending(false);setDetailError('');setOpenedBeat(null);
  setOpenedPack(packImport.pack);setOpenedTracks(packImport.tracks);setPackLoading(false);setPackError('');
  if(firstUpdate){setPackUploadError('')}
 },[active,packImport,openedPack?.id,userId]);
 useEffect(()=>setPackCopyStatus(null),[openedPack?.id,userId]);
 const resetPanels=()=>{
  packRequest.current?.abort();packUploadRef.current?.abort();
  setOpenedPack(null);setOpenedTracks([]);setPackLoading(false);setPackError('');
 };
 return {
  openedPack,setOpenedPack,openedTracks,setOpenedTracks,packLoading,setPackLoading,packError,setPackError,
  packMetadata,packCopyStatus,packUploading,packUploadProgress,packUploadError,setPackUploadError,
  packFileInput,packOrderPending,packOrderError,packRemovingBeatId,packRemoveError,
  packBusy,canEditOpenedPack,visibleImport,openPack,closePack,copyOpenedPackLink,
  removeBeatFromOpenedPack,reorderOpenedPack,addPackFiles,resetPanels
 };
}
