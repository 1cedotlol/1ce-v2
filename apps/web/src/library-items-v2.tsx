// 1CE v2 private library. Never requests v1 data.
import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {useNavigate} from 'react-router-dom';
import {ChevronLeft} from 'lucide-react';
import './library-items-v2.css';
import PlayerDockV2 from './player-dock-v2';
import {loadWaveform} from './player-waveform-v2';
import useProjectFlagsV2 from './project-flags-v2';
import ProjectContextMenuV2 from './project-context-menu-v2';
import {scrolledMenuV2} from './place-menu-v2';
import SingleBeatDetailV2 from './single-beat-detail-v2';
import {useProjectAuthorV2} from './pack-detail-metadata-v2';
import type {PackImportV2} from './library-upload-v1';
import {savedProjectKeyV2} from './project-identity-v2';
import {createProjectShareLinkV2} from './project-requests-v2';
import {fetchPlayableProjectV2,publicProjectLinkV2,downloadProjectTrackV2} from './public-project-actions-v2';
import {downloadOwnedProjectV2,type OwnedProjectV2} from './owner-download-v2';
import {DownloadRefusedErrorV2,hasContactDetailsV2,type ContactProjectV2} from './share-contact-v2';
import DownloadGateDialogV2,{appDownloadGateV2,DeleteDetailsDialogV2,type DownloadGateV2} from './share-download-gate-v2';
import OpenInBrowserDialogV2 from './open-in-browser-dialog-v2';
import {inAppBrowserV2,type InAppBrowserV2} from './in-app-browser-v2';
import {appendDistinctQueueV2,tracksFromPlayableProjectV2} from './playback-queue-v2';
import {accountListensPathV2,useListenReportV2,type ListenProjectV2} from './listen-report-v2';
import {homeProjectKeyV2} from './home-multi-selection-v2';
import {fetchLibraryPackTracksV2} from './library-home-api-v2';
import ProjectActionDialogV2,{isSongActionV2,type ContextProject,type ProjectAction,type ChangedProject,type SongAction} from './project-action-dialog-v2';
import SongLinkDialogV2 from './song-link-dialog-v2';
import BeatSongsSectionV2 from './beat-songs-section-v2';
import ProjectEditDialogV2,{type EditProjectV2,type EditResultV2} from './project-edit-dialog-v2';
import SharePanelV2,{type ShareProjectV2} from './share-panel-v2';
import FolderPickerV2,{type FolderTargetV2} from './folder-picker-v2';
import FolderPortalDialogV2 from './folder-portal-dialog-v2';
import BeatVersionsV2,{isVersionAudioFileV2,type VersionBeatV2} from './beat-versions-v2';
import BeatWaveToolsV2 from './beat-wave-tools-v2';
import {findOwnProjectV2,OwnedPackCacheV2} from './owned-pack-cache-v2';
import {notifyV2DataChanged} from './data-refresh-v2';
import {apiBase,apiFetch} from './api-client-v2';
import type {LibraryBeatV2,LibraryPackV2} from './project-read-v2';
import {useLibraryHomeDataV2} from './use-library-home-data-v2';
import {useLibraryPlayerV2,formatTime} from './use-library-player-v2';
import {useLibraryPackV2} from './use-library-pack-v2';
import {useLibraryMultiV2} from './use-library-multi-v2';
import LibraryPackDetailV2 from './library-pack-detail-v2';
import LibraryHomeGridV2 from './library-home-grid-v2';
import {useDetailHistoryV2} from './use-detail-history-v2';
import {useMissingOwnerProfileV2} from './use-missing-owner-profile-v2';
type BeatItem = LibraryBeatV2;
type PackItem = LibraryPackV2;
export default function LibraryItemsV2({onUpload,onPlayerVisibility,onPlaybackChange,userId,viewerName,active=true,packImport,playRequest,queueRequest,openRequest,profileRouteKey=null,onProfilePackVisibility,onProfileMissing,onHomePackVisibility}:{onUpload:()=>void;onPlayerVisibility?:(visible:boolean)=>void;onPlaybackChange?:(state:{ownerId:number;kind:'beat'|'pack';id:string;playing:boolean;trackOwnerId:number;trackId:string}|null)=>void;userId?:number;viewerName?:string;active?:boolean;packImport?:PackImportV2|null;playRequest?:{ownerId:number;kind:'beat'|'pack';id:string;nonce:number}|null;queueRequest?:{ownerId:number;kind:'beat'|'pack';id:string;nonce:number}|null;openRequest?:{ownerId:number;kind:'beat'|'pack';id:string;nonce:number}|null;profileRouteKey?:string|null;onProfilePackVisibility?:(visible:boolean)=>void;onProfileMissing?:(missing:boolean)=>void;onHomePackVisibility?:(visible:boolean)=>void}){
 const navigate=useNavigate();
 const [actionError,setActionError]=useState('');
 const [openedBeat,setOpenedBeat]=useState<BeatItem|null>(null);
 // Home owns one project-detail state, reused for Home, Catalog and Saves.
 const [detailOrigin,setDetailOrigin]=useState<'home'|'profile'|null>(null);
 const detailRequest=useRef<AbortController|null>(null);
 const [detailPending,setDetailPending]=useState(false);
 const [detailError,setDetailError]=useState('');
 const [contextBeat,setContextBeat]=useState<{beat:BeatItem;x:number;y:number;packId?:string}|null>(null);
 const [contextPack,setContextPack]=useState<{pack:PackItem;x:number;y:number}|null>(null);
 const [actionDialog,setActionDialog]=useState<{project:ContextProject;action:ProjectAction}|null>(null);
 const [songDialog,setSongDialog]=useState<{project:ContextProject;action:SongAction}|null>(null);
 const [editProject,setEditProject]=useState<EditProjectV2|null>(null);
 const [shareProject,setShareProject]=useState<ShareProjectV2|null>(null);
 const [folderPicker,setFolderPicker]=useState<FolderTargetV2|null>(null);
 const [portalFolder,setPortalFolder]=useState<{id:string;title:string}|null>(null);
 const [versionBeat,setVersionBeat]=useState<VersionBeatV2|null>(null);
 const ownPackCache=useRef(new OwnedPackCacheV2<BeatItem[]>());
 ownPackCache.current.setViewer(userId);
 const copyProjectLink=async(kind:'beat'|'pack',id:string,onError=(message:string)=>setActionError(message))=>{
  setContextBeat(null);setContextPack(null);setActionError('');
  try{
   const url=await createProjectShareLinkV2(kind,id);
   await navigator.clipboard.writeText(url);
   return true;
  }catch(e){onError(e instanceof Error?e.message:'Unable to copy link')}
  return false;
 };
 const home=useLibraryHomeDataV2({userId,active,onInvalidate:()=>ownPackCache.current.clear(),setActionError});
 const player=useLibraryPlayerV2({userId,openedBeat,setOpenedBeat,detailOrigin,openRequest,playRequest,queueRequest,detailRequest,setDetailPending,setDetailError,setActionError,onPlayerVisibility,onPlaybackChange});
 const pack=useLibraryPackV2({userId,viewerName,active,packImport,profileRouteKey,ownPackCache,detailOrigin,detailRequest,setDetailOrigin,setOpenedBeat,setDetailPending,setDetailError,setQueue:player.setQueue,copyProjectLink});
 // T199: the owner of a shared project sees how long this person listened. A track
 // opened from a pack belongs to that pack, also before the pack itself plays.
 const heard=userId&&player.current?.owner_id&&player.current.owner_id!==userId?player.current:null;
 const heardPackId=heard&&(heard.queue_pack_id??(pack.openedTracks.some(track=>track.id===heard.id&&track.owner_id===heard.owner_id)?pack.openedPack?.id:null));
 useListenReportV2<ListenProjectV2>({audioRef:player.audioRef,path:accountListensPathV2,viewer:userId,
  trackKey:heard&&[heard.owner_id,heard.id,heard.queue_pack_id,player.restarts].join(':'),
  target:heard&&{ownerId:heard.owner_id!,kind:heardPackId?'pack':'beat',projectId:heardPackId||heard.id,beatId:heard.id}});
 const {published,saved,status:flagsStatus,error:flagsError,refresh:retryFlags,toggleSaved,togglePublished}=useProjectFlagsV2();
 const packShown=Boolean(pack.openedPack&&(detailOrigin==='home'?active:detailOrigin==='profile'&&profileRouteKey!==null));
 const {multi}=useLibraryMultiV2({userId,active,openedPack:pack.openedPack,packShown,openedTracks:pack.openedTracks,openedBeat,loadedViewerId:home.loadedViewerId,shownPacks:home.shownPacks,shownBeats:home.shownBeats,allBeats:home.visibleData.beats,allPacks:home.visibleData.packs,flagsReady:flagsStatus==='ready',player,setOpenedTracks:pack.setOpenedTracks,setOpenedBeat,setOpenedPack:pack.setOpenedPack,setData:home.setData});
 const {data,setData,loadedViewerId,loading,error,reload,visibleData,standaloneBeats,folders,shownPacks,shownBeats,activeFolder,setActiveFolder,folderSize,empty,folderBusy,deleteFolder,removeFromFolder}=home;
 const {current,setCurrent,currentRef,queue,setQueue,playing,setPlaying,activePackId,setActivePackId,elapsed,setElapsed,duration,setDuration,playerError,setPlayerError,popup,setPopup,playerDock,audioRef,audioSrc,audioLoop,setAudioLoop,playerSurfaces,volume,setVolume,muted,setMuted,shuffle,setShuffle,repeat,setRepeat,preview,previewClock,waveBars,coverUrl,dockDiscColor,currentTrackKey,openedIsCurrent,openedCoverUrl,toggle,choose,addToQueue,next,previous,playPack,togglePreview,countPreview,canCountPreview,advanceAutomatically,replaceTrackAudio,reset:resetPlayer}=player;
 const {openedPack,setOpenedPack,openedTracks,setOpenedTracks,packLoading,packError,packMetadata,packCopyStatus,packUploading,packUploadProgress,packUploadError,packFileInput,packOrderPending,packOrderError,packRemoveError,packBusy,canEditOpenedPack,visibleImport,openPack,closePack,copyOpenedPackLink,removeBeatFromOpenedPack,reorderOpenedPack,addPackFiles,resetPanels}=pack;
 const savedPackIds=new Set([...saved].filter(key=>key.startsWith(userId+':pack:')).map(key=>key.slice((userId+':pack:').length)));
 const [downloadBusy,setDownloadBusy]=useState(false);
 const [downloadGate,setDownloadGate]=useState<DownloadGateV2|null>(null);
 const [detailsProject,setDetailsProject]=useState<ContactProjectV2|null>(null);
 const [outside,setOutside]=useState<{browser:InAppBrowserV2;page:string;here:()=>void}|null>(null);
 const downloadAbort=useRef<AbortController|null>(null);
 useEffect(()=>()=>downloadAbort.current?.abort(),[]);
 useEffect(()=>()=>downloadAbort.current?.abort(),[userId]);
 // A hidden, persistent Library must not retain another viewer's open metadata panels.
 useEffect(()=>{
  resetPanels();
  setOpenedBeat(null);
  setContextBeat(null);setContextPack(null);setActionDialog(null);setSongDialog(null);
  setEditProject(null);setShareProject(null);
  setFolderPicker(null);setPortalFolder(null);setActiveFolder(null);
  setVersionBeat(null);setDownloadGate(null);setDetailsProject(null);setOutside(null);
  detailRequest.current?.abort();setDetailOrigin(null);setDetailPending(false);setDetailError('');
  // Account switching must clear old private audio and queue state.
  resetPlayer();
 },[userId]);
 const showProjectAction=(action:ProjectAction,project:ContextProject)=>{
  setContextBeat(null);setContextPack(null);
  if(action==='edit'){setEditProject({kind:project.kind,id:project.id,title:project.title,cover_file_id:project.cover_file_id??null,cover_style:project.cover_style,author:project.author??null});return;}
  if(action==='share'){setShareProject({kind:project.kind,id:project.id,title:project.title});return;}
  if(action==='folder'){setFolderPicker({kind:project.kind,id:project.id,title:project.title});return;}
  if(action==='versions'){setVersionBeat({id:project.id,title:project.title});return;}
  if(isSongActionV2(action)){setSongDialog({action,project});return;}
  setActionDialog({action,project});
 };
 const onProjectChanged=(change:ChangedProject)=>{
  ownPackCache.current.clear();
  const {source,action}=change;
  if(action==='delete'){
   if(source.kind==='beat'){
    setOpenedBeat(previous=>previous?.id===source.id?null:previous);
    setOpenedTracks(previous=>previous.filter(item=>item.id!==source.id));
    setQueue(previous=>previous.filter(item=>!(item.id===source.id&&item.owner_id===userId)));
    if(current?.id===source.id&&current?.owner_id===userId){
     audioRef.current?.pause();setCurrent(null);setPlaying(false);setDuration(0);setElapsed(0);
    }
   }else{
    setOpenedPack(previous=>previous?.id===source.id?null:previous);
    if(activePackId===source.id)setActivePackId(null);
   }
  }else if(action==='rename'){
   if(source.kind==='beat'){
    setCurrent(previous=>previous?.id===source.id&&previous.owner_id===userId?{...previous,title:change.title!}:previous);
    setQueue(previous=>previous.map(item=>item.id===source.id&&item.owner_id===userId?{...item,title:change.title!}:item));
    setOpenedBeat(previous=>previous?.id===source.id?{...previous,title:change.title!}:previous);
    setOpenedTracks(previous=>previous.map(item=>item.id===source.id?{...item,title:change.title!}:item));
   }else{
    setOpenedPack(previous=>previous?.id===source.id?{...previous,title:change.title!}:previous);
   }
  }else if(action==='cover'){
   if(source.kind==='beat'){
    setCurrent(previous=>previous?.id===source.id&&previous.owner_id===userId?{...previous,cover_file_id:change.coverFileId!}:previous);
    setQueue(previous=>previous.map(item=>item.id===source.id&&item.owner_id===userId?{...item,cover_file_id:change.coverFileId!}:item));
    setOpenedBeat(previous=>previous?.id===source.id?{...previous,cover_file_id:change.coverFileId!}:previous);
    setOpenedTracks(previous=>previous.map(item=>item.id===source.id?{...item,cover_file_id:change.coverFileId!}:item));
   }else{
    setOpenedPack(previous=>previous?.id===source.id?{...previous,cover_file_id:change.coverFileId!}:previous);
    setCurrent(previous=>previous?.queue_pack_id===source.id&&previous.owner_id===userId?{...previous,queue_pack_cover_file_id:change.coverFileId!}:previous);
    setQueue(previous=>previous.map(item=>item.queue_pack_id===source.id&&item.owner_id===userId?{...item,queue_pack_cover_file_id:change.coverFileId!}:item));
   }
  }
  setActionDialog(null);
 };
 const onProjectEdited=(source:EditProjectV2,result:EditResultV2)=>{
  ownPackCache.current.clear();
  const {title,coverFileId,coverStyle}=result;
  if(source.kind==='beat'){
   setCurrent(previous=>previous?.id===source.id&&previous.owner_id===userId?{...previous,title,cover_file_id:coverFileId,cover_style:coverStyle}:previous);
   setQueue(previous=>previous.map(item=>item.id===source.id&&item.owner_id===userId?{...item,title,cover_file_id:coverFileId,cover_style:coverStyle}:item));
   setOpenedBeat(previous=>previous?.id===source.id?{...previous,title,cover_file_id:coverFileId,cover_style:coverStyle}:previous);
   setOpenedTracks(previous=>previous.map(item=>item.id===source.id?{...item,title,cover_file_id:coverFileId,cover_style:coverStyle}:item));
  }else{
   setOpenedPack(previous=>previous?.id===source.id?{...previous,title,cover_file_id:coverFileId,cover_style:coverStyle}:previous);
   setCurrent(previous=>previous?.queue_pack_id===source.id&&previous.owner_id===userId?{...previous,queue_pack_cover_file_id:coverFileId,queue_pack_cover_style:coverStyle}:previous);
   setQueue(previous=>previous.map(item=>item.queue_pack_id===source.id&&item.owner_id===userId?{...item,queue_pack_cover_file_id:coverFileId,queue_pack_cover_style:coverStyle}:item));
  }
  setEditProject(null);
 };
 const showBeatMenu=(event:React.MouseEvent,beat:BeatItem,packId?:string)=>{
  event.preventDefault();event.stopPropagation();
  setContextPack(null);
  setContextBeat({beat,x:event.clientX,y:event.clientY,packId});
 };
 const showPackMenu=(event:React.MouseEvent,pack:PackItem)=>{
  event.preventDefault();event.stopPropagation();
  setContextBeat(null);
  setContextPack({pack,x:event.clientX,y:event.clientY});
 };
 useEffect(()=>{
  if(!contextBeat&&!contextPack)return;
  const dismiss=()=>{setContextBeat(null);setContextPack(null)};
  const scroll=(event:Event)=>{if(!scrolledMenuV2(event))dismiss()};
  const key=(event:KeyboardEvent)=>{if(event.key==='Escape')dismiss()};
  document.addEventListener('pointerdown',dismiss);
  document.addEventListener('keydown',key);
  window.addEventListener('scroll',scroll,true);
  window.addEventListener('resize',dismiss);
  return()=>{document.removeEventListener('pointerdown',dismiss);document.removeEventListener('keydown',key);window.removeEventListener('scroll',scroll,true);window.removeEventListener('resize',dismiss)};
 },[contextBeat,contextPack]);

 const downloadOwnerProject=async(project:OwnedProjectV2)=>{
  if(downloadBusy)return;
  setContextBeat(null);setContextPack(null);setActionError('');setDownloadBusy(true);
  const controller=new AbortController();downloadAbort.current=controller;
  try{await downloadOwnedProjectV2(project,controller.signal)}
  catch(caught){if(!controller.signal.aborted)setActionError(caught instanceof Error?caught.message:'Unable to download project')}
  finally{if(downloadAbort.current===controller){downloadAbort.current=null;setDownloadBusy(false)}};
 };
 // A track of a shared pack is reached through the pack, not on its own.
 const sharedProjectOf=(beat:BeatItem,packId?:string):ContactProjectV2=>({ownerId:beat.owner_id,kind:packId?'pack':'beat',projectId:packId||beat.id});
 const downloadContextBeat=async(beat:BeatItem,packId?:string,here=false)=>{
  if(beat.owner_id===userId){await downloadOwnerProject({kind:'beat',id:beat.id,title:beat.title});return;}
  if(downloadBusy)return;
  const shared=sharedProjectOf(beat,packId);
  if(!here){
   // The browser inside Instagram and similar apps does not save files.
   const page=publicProjectLinkV2(window.location.origin,shared.ownerId,shared.kind,shared.projectId),browser=inAppBrowserV2(navigator.userAgent,page);
   if(browser){setContextBeat(null);setOutside({browser,page,here:()=>void downloadContextBeat(beat,packId,true)});return;}
  }
  setContextBeat(null);setActionError('');setDownloadBusy(true);
  const controller=new AbortController();downloadAbort.current=controller;
  try{
   const manifest=await fetchPlayableProjectV2(shared.ownerId,shared.kind,shared.projectId,controller.signal);
   if(controller.signal.aborted)return;
   await downloadProjectTrackV2(manifest,beat.id,controller.signal);
  }catch(error){
   if(controller.signal.aborted)return;
   if(error instanceof DownloadRefusedErrorV2)setDownloadGate(appDownloadGateV2(shared,error.access,()=>void downloadContextBeat(beat,packId,true),viewerName,beat.owner));
   else setActionError(error instanceof Error?error.message:'Unable to download MP3');
  }
  finally{if(downloadAbort.current===controller){downloadAbort.current=null;setDownloadBusy(false);}}
 };
 const saveContextBeat=async(beat:BeatItem)=>{
  setContextBeat(null);
  if(!userId){window.location.assign('/login');return;}
  try{await toggleSaved(beat.owner_id,'beat',beat.id);}
  catch(error){setActionError(error instanceof Error?error.message:'Unable to save');}
 };
 const shareContextBeat=async(beat:BeatItem)=>{
  if(beat.owner_id===userId){await copyProjectLink('beat',beat.id);return;}
  setContextBeat(null);
  try{await navigator.clipboard.writeText(publicProjectLinkV2(window.location.origin,beat.owner_id,'beat',beat.id));}
  catch(error){setActionError(error instanceof Error?error.message:'Unable to copy link');}
 };
 const publicationKey=(kind:'beat'|'pack',id:string)=>kind+':'+id;
 const togglePublish=async(kind:'beat'|'pack',id:string)=>{
  setContextBeat(null);setContextPack(null);setActionError('');
  try{await togglePublished(kind,id)}
  catch(error){setActionError(error instanceof Error?error.message:'Unable to update publication')}
 };
 const toggleSavedProject=async(kind:'beat'|'pack',id:string)=>{
  if(!userId){setActionError('Sign in to save public projects');return;}
  setActionError('');
  try{await toggleSaved(userId,kind,id)}
  catch(error){setActionError(error instanceof Error?error.message:'Unable to save')}
 };
 useEffect(()=>{
  if(!openedBeat||actionDialog||songDialog)return;
  const close=(event:KeyboardEvent)=>{if(event.key==='Escape')setOpenedBeat(null)};
  document.addEventListener('keydown',close);
  return()=>document.removeEventListener('keydown',close);
 },[openedBeat,actionDialog,songDialog]);
 // Opening a profile card resolves the original project under API authorization.
 useEffect(()=>{
  if(!openRequest||profileRouteKey===null)return;
  const {ownerId,kind,id}=openRequest,controller=new AbortController();
  detailRequest.current?.abort();detailRequest.current=controller;
  setContextBeat(null);setContextPack(null);
  const own=Boolean(userId&&ownerId===userId&&loadedViewerId===userId);
  const ownBeat=kind==='beat'?findOwnProjectV2(userId,loadedViewerId,ownerId,id,data.beats):undefined;
  const ownPack=kind==='pack'?findOwnProjectV2(userId,loadedViewerId,ownerId,id,data.packs):undefined;
  const cachedTracks=ownPack?ownPackCache.current.get(userId,ownerId,id):undefined;
  const generation=ownPackCache.current.token();
  setOpenedBeat(ownBeat??null);setOpenedPack(cachedTracks!==undefined?ownPack??null:null);setOpenedTracks(cachedTracks??[]);
  setDetailOrigin('profile');setDetailPending(!ownBeat&&cachedTracks===undefined);setDetailError('');
  void (async()=>{
   try{
    const project=await fetchPlayableProjectV2(ownerId,kind,id,controller.signal);
    const tracks=tracksFromPlayableProjectV2(project);
    if(controller.signal.aborted)return;
    if(own&&generation!==ownPackCache.current.token()){
     setOpenedBeat(null);setOpenedPack(null);setOpenedTracks([]);
     setDetailError('Project changed. Please open it again.');return;
    }
    if(kind==='beat'){
     if(tracks.length!==1)throw Error('Invalid beat detail');
     setOpenedBeat(tracks[0]);
    }else{
     setOpenedPack({ownerId,projectId:id,kind:'pack',id,owner_id:ownerId,title:project.title,
      cover_file_id:project.cover_file_id,cover_style:project.cover_style,track_count:tracks.length,created_at:'',owner:project.owner});
     setOpenedTracks(tracks);
     if(own)ownPackCache.current.put(userId,ownerId,id,tracks,generation);
    }
   }catch(error){
    if(!controller.signal.aborted){setOpenedBeat(null);setOpenedPack(null);setOpenedTracks([]);setDetailError(error instanceof Error?error.message:'Unable to open project')}
   }finally{if(!controller.signal.aborted)setDetailPending(false);}
  })();
  return()=>controller.abort();
 },[openRequest?.nonce]);
 useEffect(()=>{
  // Route/profile changes close stale details; they never reset the global player.
  detailRequest.current?.abort();resetPanels();
  setOpenedBeat(null);
  setDetailOrigin(null);setDetailPending(false);setDetailError('');
 },[profileRouteKey]);
 const closeProjectDetails=()=>{
  closePack();
  detailRequest.current?.abort();
  setOpenedBeat(null);
  setDetailOrigin(null);setDetailPending(false);setDetailError('');
 };
 const homeVisibility=(beat:BeatItem)=>visibleData.beats.find(b=>b.id===beat.id&&b.owner_id===beat.owner_id)?.library_visible??beat.library_visible;
 // T167: pack tracks and profile rows lack the song link; the owner's Home row has it.
 const ownedRow=(id:string|null|undefined)=>id&&userId?visibleData.beats.find(b=>b.id===id&&b.owner_id===userId):undefined;
 const withSongFields=(beat:BeatItem):BeatItem=>{
  const row=beat.owner_id===userId?ownedRow(beat.id):undefined;
  return row?{...beat,track_type:row.track_type,base_beat_id:row.base_beat_id,artist_name:row.artist_name,base_beat_title:row.base_beat_title,base_beat_in_trash:row.base_beat_in_trash,song_count:row.song_count}:beat;
 };
 const renderBeatActions=(beat:BeatItem,position:{x:number;y:number;packId?:string})=><ProjectContextMenuV2
  project={{...withSongFields(beat),kind:'beat'}} songActions={beat.owner_id===userId} x={position.x} y={position.y} owner={beat.owner_id===userId}
  published={published.has(publicationKey('beat',beat.id))} saved={saved.has(savedProjectKeyV2(beat.owner_id,'beat',beat.id))}
  onPublish={beat.owner_id===userId&&flagsStatus==='ready'?()=>void togglePublish('beat',beat.id):undefined}
  onSave={flagsStatus==='ready'||!userId?()=>void saveContextBeat(beat):undefined}
  onShare={()=>void shareContextBeat(beat)} onQueue={()=>addToQueue(beat)}
  onDownload={downloadBusy||beat.download===false?undefined:()=>void downloadContextBeat(beat,position.packId)}
  onDownloadWav={downloadBusy||beat.owner_id!==userId?undefined:()=>void downloadOwnerProject({kind:'beat',id:beat.id,title:beat.title,wav:true})}
  onDeleteDetails={hasContactDetailsV2(sharedProjectOf(beat,position.packId))?()=>{setContextBeat(null);setDetailsProject(sharedProjectOf(beat,position.packId));}:undefined}
  onHomeVisibility={beat.owner_id===userId&&(position.packId?homeVisibility(beat)===false:beat.pack_count>0)?()=>void setHomeVisibility(beat,Boolean(position.packId)):undefined}
  homeVisible={homeVisibility(beat)}
  onRemoveFromPack={position.packId===openedPack?.id&&canEditOpenedPack&&!packBusy&&openedTracks.some(item=>item.id===beat.id)?()=>{setContextBeat(null);void removeBeatFromOpenedPack(beat)}:undefined}
  onRemoveFromFolder={beat.owner_id===userId&&activeFolder&&!folderBusy?()=>void removeFromFolder('beat',beat.id):undefined}
  onSelect={multi.touchActive()?()=>{setContextBeat(null);multi.select(homeProjectKeyV2({kind:'beat',id:beat.id}))}:undefined}
  onAction={action=>{
   if(beat.owner_id!==userId)return;
   showProjectAction(action,{...withSongFields(beat),kind:'beat'});
  }}/>;
 const beatAuthor=useProjectAuthorV2(openedBeat?.owner_id,userId,viewerName,openedBeat?.owner);
 const playingTrack=current;
 const songsOnBeat=(beat:BeatItem)=>userId&&beat.owner_id===userId&&beat.track_type!=='song'&&(beat.song_count??0)>0
  ?<BeatSongsSectionV2 beatId={beat.id} beatTitle={beat.title} ownerId={userId}
   playingSongId={current&&playing&&(current.owner_id??userId)===userId?current.id:null}
   onPlay={song=>{const row=ownedRow(song.id)??song;choose(row,[row]);}}
   onOpen={song=>setOpenedBeat(ownedRow(song.id)??song)}/>:null;
 const renderSingleBeat=(opened:BeatItem)=>{
  const beat=withSongFields(opened);
  const base=beat.track_type==='song'?ownedRow(beat.base_beat_id):undefined;
  return <SingleBeatDetailV2 beat={beat} author={beatAuthor} songsSection={songsOnBeat(beat)} onOpenBaseBeat={base?()=>setOpenedBeat(base):undefined}
  coverUrl={openedIsCurrent?coverUrl:openedCoverUrl} activeRecord={openedIsCurrent} onClose={()=>setOpenedBeat(null)}
  tools={openedIsCurrent&&playingTrack&&currentTrackKey?<BeatWaveToolsV2 key={currentTrackKey} beat={{id:playingTrack.id,title:playingTrack.title,owner_id:playingTrack.owner_id??userId??0,audio_file_id:playingTrack.audio_file_id}}
   trackKey={currentTrackKey} owner={Boolean(userId)&&(playingTrack.owner_id??userId)===userId} viewerId={userId} bars={waveBars} elapsed={elapsed} duration={duration}
   audioRef={audioRef} loop={audioLoop} onLoop={setAudioLoop} onReplaced={audioFileId=>replaceTrackAudio(playingTrack.owner_id??userId??0,playingTrack.id,audioFileId)}
   onMakeVideo={range=>{audioRef.current?.pause();navigate('/app/upload',{state:{oneceFromPath:window.location.pathname,oneceVideo:{ownerId:playingTrack.owner_id??userId??0,audioFileId:playingTrack.audio_file_id,title:playingTrack.title,start:range.start,end:range.end}}});}}/>:null}/>;
 };
 const ownerProfileMissing=useMissingOwnerProfileV2({openRequest,profileRouteKey,viewerId:userId,open:Boolean(openedBeat||openedPack||detailPending||detailError),onChange:onProfileMissing});
 const backLabel=ownerProfileMissing?'Back to Home':'Back to Profile';
 const packDetail=openedPack?<LibraryPackDetailV2 pack={pack} player={player} multi={multi} detailOrigin={ownerProfileMissing?'home':detailOrigin} userId={userId} flagsStatus={flagsStatus} saved={saved}
  onBack={closeProjectDetails} onEdit={project=>showProjectAction('edit',{...project,kind:'pack'})}
  onShare={project=>{if(project.owner_id===userId)setShareProject({kind:'pack',id:project.id,title:project.title});else void copyOpenedPackLink(project);}}
  onSave={project=>{setActionError('');void toggleSaved(project.owner_id,'pack',project.id).catch(error=>setActionError(error instanceof Error?error.message:'Unable to save pack'));}}
  onOpenTrack={setOpenedBeat} onTrackMenu={(event,beat,packId)=>showBeatMenu(event,beat,packId)}/>:null;
 const profilePackPage=Boolean(profileRouteKey!==null&&detailOrigin==='profile'&&((openRequest?.kind==='pack'&&(detailPending||detailError))||openedPack));
 useEffect(()=>{onProfilePackVisibility?.(profilePackPage);return()=>onProfilePackVisibility?.(false)},[profilePackPage,onProfilePackVisibility]);
 const homePackPage=Boolean(active&&detailOrigin==='home'&&openedPack);
 useEffect(()=>{onHomePackVisibility?.(homePackPage);return()=>onHomePackVisibility?.(false)},[homePackPage,onHomePackVisibility]);
 const profileBeatPending=Boolean(detailOrigin==='profile'&&openRequest?.kind==='beat'&&(detailPending||detailError)&&!openedBeat);
 // T161: Back closes the open beat first, then the pack, then leaves the page.
 const packLayer=homePackPage||profilePackPage;
 const beatLayer=Boolean(openedBeat)||profileBeatPending;
 useDetailHistoryV2(active||profileRouteKey!==null,(packLayer?1:0)+(beatLayer?1:0),depth=>{
  setContextBeat(null);setContextPack(null);
  if(depth<1&&packLayer)closeProjectDetails();
  else if(openedBeat)setOpenedBeat(null);
  else if(profileBeatPending)closeProjectDetails();
 });
 const homeVisibilityRequest=useRef<AbortController|null>(null);
 useEffect(()=>()=>homeVisibilityRequest.current?.abort(),[userId]);
 const setHomeVisibility=async(beat:BeatItem,visible:boolean)=>{
  if(!userId||beat.owner_id!==userId||homeVisibilityRequest.current)return;
  const controller=new AbortController();homeVisibilityRequest.current=controller;
  setContextBeat(null);setActionError('');
  try{
   if(!apiBase)throw Error('API is not configured');
   await apiFetch('/api/library/projects/batch',{method:'POST',json:{action:visible?'show-home':'hide-home',projects:[{kind:'beat',id:beat.id}]},signal:controller.signal,error:'Unable to update Home visibility'});
   notifyV2DataChanged(['library'],userId);
   if(controller.signal.aborted)return;
   setData(previous=>({...previous,beats:previous.beats.map(b=>b.id===beat.id?{...b,library_visible:visible}:b)}));
   setOpenedTracks(previous=>previous.map(b=>b.owner_id===userId&&b.id===beat.id?{...b,library_visible:visible}:b));
   setOpenedBeat(previous=>previous?.id===beat.id&&previous.owner_id===userId?{...previous,library_visible:visible}:previous);
  }catch(err){if(!controller.signal.aborted)setActionError(err instanceof Error?err.message:'Unable to update Home visibility');}
  finally{if(homeVisibilityRequest.current===controller)homeVisibilityRequest.current=null;}
 };
 const profilePackMessage=profilePackPage&&!openedPack?<div className="library-pack-detail v2-pack-detail"><button type="button" className="library-pack-back" aria-label={backLabel} onClick={closeProjectDetails}><ChevronLeft size={20}/></button>{detailPending?<p role="status">Loading project?</p>:<p role="alert">{detailError}</p>}</div>:null;
 return <section className={"beat-profile library-page onece-v2-library"+(!active&&!profilePackPage?" onece-library-inactive":"")}><div className="beat-profile-content"><div className="library-items">
  {actionError&&!openedBeat&&<p role="alert" className="v2-library-status">{actionError}</p>}
  {flagsStatus==='loading'&&active&&<p className="v2-library-status">Loading Save and Publish actions…</p>}
  {flagsStatus==='error'&&active&&<div className="v2-library-status" role="alert">{flagsError}<button type="button" onClick={retryFlags}>Retry</button></div>}
  {error&&<div className="v2-library-status" role="alert">{error}<button type="button" onClick={reload}>Retry</button></div>}
  {profilePackPage?(packDetail||profilePackMessage):openedPack&&detailOrigin==='home'?packDetail:
   <LibraryHomeGridV2 home={home} player={player} multi={multi} userId={userId} active={active}
    onUpload={onUpload} onOpenPack={project=>void openPack(project)} onPlayPack={project=>void playPack(project)}
    onOpenBeat={beat=>{setDetailOrigin('home');setOpenedPack(null);setOpenedBeat(beat)}} onPlayBeat={beat=>choose(beat,[beat])}
    onShowPackMenu={showPackMenu} onShowBeatMenu={(event,beat)=>showBeatMenu(event,beat)}
    onVersionFile={(beat,file)=>{if(isVersionAudioFileV2(file))setVersionBeat({id:beat.id,title:beat.title,version:beat.version,file});else setActionError('Drop an MP3 or WAV file to add a version');}}
    onWarmWaveform={beat=>{if(userId)void loadWaveform(beat.audio_file_id,userId).catch(()=>{})}}
    onOpenPortal={folder=>setPortalFolder(folder)}/>}
 </div></div>
 {multi.ui}
 {profileBeatPending&&createPortal(
  <div className="v2-profile-project-detail-overlay" role="dialog" aria-modal="true" aria-label="Open project">
   <div className="v2-profile-project-detail-sheet">
    <button type="button" className="library-pack-back" aria-label={backLabel} onClick={closeProjectDetails}><ChevronLeft size={20}/></button>
    {detailPending?<p role="status">Loading project…</p>:<p role="alert">{detailError}</p>}
   </div>
  </div>,document.body)}
 {contextPack&&<ProjectContextMenuV2 project={{...contextPack.pack,kind:'pack'}} x={contextPack.x} y={contextPack.y} owner onSelect={multi.touchActive()?()=>{const key=homeProjectKeyV2({kind:'pack',id:contextPack.pack.id});setContextPack(null);multi.select(key)}:undefined}published={published.has(publicationKey('pack',contextPack.pack.id))} saved={savedPackIds.has(contextPack.pack.id)} onPublish={flagsStatus==='ready'?()=>void togglePublish('pack',contextPack.pack.id):undefined} onSave={flagsStatus==='ready'?()=>{const id=contextPack.pack.id;setContextPack(null);void toggleSavedProject('pack',id)}:undefined} onShare={()=>void copyProjectLink('pack',contextPack.pack.id)} onQueue={()=>{const pack=contextPack.pack;setContextPack(null);void (async()=>{try{const tracks=await fetchLibraryPackTracksV2(pack,undefined,'Unable to load pack tracks');if(!tracks.length)return;if(!current)choose(tracks[0],tracks,pack.id,pack.cover_file_id);else setQueue(previous=>appendDistinctQueueV2(previous,tracks.map(beat=>({...beat,queue_pack_id:pack.id,queue_pack_cover_file_id:pack.cover_file_id}))))}catch(error){setPlayerError(error instanceof Error?error.message:'Unable to add pack to queue')}})()}} onDownload={downloadBusy?undefined:()=>void downloadOwnerProject({kind:'pack',id:contextPack.pack.id,title:contextPack.pack.title})} onRemoveFromFolder={activeFolder&&!folderBusy?()=>void removeFromFolder('pack',contextPack.pack.id):undefined} onAction={action=>showProjectAction(action,{...contextPack.pack,kind:'pack'})}/>}
 {contextBeat&&renderBeatActions(contextBeat.beat,contextBeat)}
 {downloadGate&&createPortal(<DownloadGateDialogV2 gate={downloadGate} onClose={()=>setDownloadGate(null)}/>,document.body)}
 {outside&&createPortal(<OpenInBrowserDialogV2 browser={outside.browser} page={outside.page} onClose={()=>setOutside(null)} onHere={outside.here}/>,document.body)}
 {detailsProject&&createPortal(<DeleteDetailsDialogV2 project={detailsProject} onClose={()=>setDetailsProject(null)}/>,document.body)}
 {actionDialog&&<ProjectActionDialogV2
  key={actionDialog.action+':'+actionDialog.project.kind+':'+actionDialog.project.id}
  project={actionDialog.project} action={actionDialog.action} packs={visibleData.packs} userId={userId}
  onClose={()=>setActionDialog(null)} onChanged={onProjectChanged}/>}
 {songDialog&&<SongLinkDialogV2
  key={songDialog.action+':'+songDialog.project.id}
  project={songDialog.project} action={songDialog.action} beats={visibleData.beats} userId={userId}
  onClose={()=>setSongDialog(null)} onDone={()=>setSongDialog(null)}/>}
 {editProject&&<ProjectEditDialogV2 project={editProject} userId={userId}
  onClose={()=>setEditProject(null)} onSaved={result=>onProjectEdited(editProject,result)}/>}
 {shareProject&&<SharePanelV2 project={shareProject} onClose={()=>setShareProject(null)} onChanged={()=>notifyV2DataChanged(['library','shares'],userId)}/>}
 {folderPicker&&<FolderPickerV2 target={folderPicker} folders={folders} onClose={()=>setFolderPicker(null)} onChanged={()=>notifyV2DataChanged(['library'],userId)}/>}
 {portalFolder&&<FolderPortalDialogV2 folder={portalFolder} onClose={()=>{setPortalFolder(null);notifyV2DataChanged(['library'],userId);}}/>}
 {versionBeat&&<BeatVersionsV2 beat={versionBeat} onClose={()=>setVersionBeat(null)} onChanged={()=>{setOpenedBeat(null);notifyV2DataChanged(['library'],userId);reload();}}/>}
 {(openedBeat||current)&&createPortal(<div ref={playerSurfaces}>
 {openedBeat&&(active||profileRouteKey!==null)&&renderSingleBeat(openedBeat)}
 {current&&<div className="onece-player-dock v2-active-player" ref={playerDock} aria-label="Audio player">
  <PlayerDockV2 current={current} coverUrl={coverUrl} discColor={dockDiscColor} waveBars={waveBars} viewerId={userId} elapsed={elapsed} duration={duration} playing={playing} queue={queue} setQueue={setQueue} repeat={repeat} shuffle={shuffle} preview={preview} togglePreview={togglePreview} popup={popup} muted={muted} volume={volume} playerError={playerError} audioRef={audioRef} previous={previous} toggle={toggle} next={next} setShuffle={setShuffle} setRepeat={setRepeat} setPopup={setPopup} setMuted={setMuted} setVolume={setVolume} setCurrent={setCurrent} setActivePackId={setActivePackId} setElapsed={setElapsed} formatTime={formatTime} SkipBackIcon={V1SkipBack} SkipForwardIcon={V1SkipForward}/>
 </div>}
 </div>,document.body)}
 {playerError&&!current&&createPortal(<p className="v2-player-error v2-player-notice" role="alert">{playerError}</p>,document.body)}
 {current&&createPortal(<audio ref={audioRef} crossOrigin="use-credentials" preload="metadata" src={audioSrc??undefined}
  onTimeUpdate={event=>countPreview(event.currentTarget)}
  onLoadedMetadata={event=>setDuration(Number.isFinite(event.currentTarget.duration)?event.currentTarget.duration:0)}
  onEnded={event=>{if(event.currentTarget.ended)advanceAutomatically()}}
  onPlaying={event=>previewClock.resume(event.currentTarget.currentTime)}
  onWaiting={event=>previewClock.suspend(event.currentTarget.seeking?undefined:event.currentTarget.currentTime)}
  onSeeking={()=>previewClock.suspend()}
  onSeeked={event=>{if(canCountPreview(event.currentTarget))previewClock.resume(event.currentTarget.currentTime)}}
  onPause={event=>{previewClock.suspend(event.currentTarget.seeking?undefined:event.currentTarget.currentTime);setPlaying(false)}}
  onPlay={()=>setPlaying(true)}
  onError={()=>{previewClock.suspend();setPlaying(false);setPlayerError('Audio could not be loaded')}}/>,document.body)}
 </section>;
}

/* Lucide 1.x skip icon paths used by v1, kept local so v2's older Lucide
   dependency does not change unrelated icons. */
function V1SkipBack(){return <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M17.971 4.285A2 2 0 0 1 21 6v12a2 2 0 0 1-3.029 1.715l-9.997-5.998a2 2 0 0 1-.003-3.432z"/><path d="M3 20V4"/></svg>}
function V1SkipForward(){return <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 4v16"/><path d="M6.029 4.285A2 2 0 0 0 3 6v12a2 2 0 0 0 3.029 1.715l9.997-5.998a2 2 0 0 0 .003-3.432z"/></svg>}
