// Home data for the private Library: the payload, refresh triggers, folder
// filter and the derived lists the grid shows. UI state stays in the page.
import {useEffect,useMemo,useRef,useState} from 'react';
import {apiBase,apiFetch} from './api-client-v2';
import {notifyV2DataChanged,subscribeV2DataChanges,subscribeV2Resume} from './data-refresh-v2';
import {fetchLibraryHomePayloadV2} from './library-home-api-v2';
import {loadWaveform} from './player-waveform-v2';
import {normalizeLibraryProjectsV2,type LibraryBeatV2,type LibraryPackV2,type LibraryProjectsV2} from './project-read-v2';

type BeatItem=LibraryBeatV2;
type LibraryData=LibraryProjectsV2;

export function useLibraryHomeDataV2({userId,active,onInvalidate,setActionError}:{
 userId?:number;
 active:boolean;
 /** Clears caches that the fresh payload makes stale, such as opened pack tracks. */
 onInvalidate:()=>void;
 setActionError:(message:string)=>void;
}){
 const [data,setData]=useState<LibraryData>({beats:[],packs:[]});
 const [loadedViewerId,setLoadedViewerId]=useState<number|null>(null);
 const [libraryRevision,setLibraryRevision]=useState(0);
 const lastLibraryFetch=useRef(0);
 const wasActive=useRef(active);
 useEffect(()=>subscribeV2DataChanges(['library'],()=>{onInvalidate();setLibraryRevision(v=>v+1)},userId),[userId]);
 useEffect(()=>subscribeV2Resume(()=>{
  onInvalidate();
  if(!active)return;
  if(Date.now()-lastLibraryFetch.current>3000)setLibraryRevision(v=>v+1);
 }),[active,userId]);
 // Opening Library after browsing other screens must revalidate, even when
 // the tab never lost focus. Suppress an extra fetch right after Upload.
 useEffect(()=>{
  if(active&&!wasActive.current){
   if(Date.now()-lastLibraryFetch.current>1500)setLibraryRevision(v=>v+1);
  }
  wasActive.current=active;
 },[active]);
 const [loading,setLoading]=useState(true);
 const [error,setError]=useState('');
 useEffect(()=>{
  const controller=new AbortController();
  if(!userId){setData({beats:[],packs:[]});setLoadedViewerId(null);setLoading(false);return;}
  if(!apiBase){setError('Home is unavailable');setLoading(false);return;}
  setError('');setLoading(true);
  lastLibraryFetch.current=Date.now();
  fetchLibraryHomePayloadV2(controller.signal)
   .then(({ok,status,body})=>{
    if(!ok){
     // Expired/revoked session cannot keep displaying old private Home metadata.
     if(!controller.signal.aborted&&(status===401||status===403)){
      setData({beats:[],packs:[]});setLoadedViewerId(null);
     }
     throw Error(body.error||'Unable to load Home');
    }
    return body;
   })
   .then(body=>{if(!controller.signal.aborted){setData(normalizeLibraryProjectsV2(body,Number(userId)));setLoadedViewerId(Number(userId));}})
   .catch(e=>{if(e.name!=='AbortError')setError(e.message||'Unable to load Library')})
   .finally(()=>{if(!controller.signal.aborted)setLoading(false)});
  return ()=>controller.abort();
 },[userId,libraryRevision]);
 const reload=()=>setLibraryRevision(v=>v+1);
 // Folder filter for the Home grid (chips at the top of Home).
 const [activeFolder,setActiveFolder]=useState<string|null>(null);
 const [folderBusy,setFolderBusy]=useState(false);
 // T167: All · Beats · Songs. Packs stay with beats; Songs shows only songs.
 const [trackFilter,setTrackFilter]=useState<'all'|'beat'|'song'>('all');
 useEffect(()=>{setTrackFilter('all')},[userId]);
 const visibleData=loadedViewerId===Number(userId)?data:{beats:[],packs:[]};
 const standaloneBeats=visibleData.beats.filter(b=>b.library_visible!==false);
 const folders=visibleData.folders??[];
 const inFolder=(item:{folder_ids?:string[]})=>!activeFolder||Boolean(item.folder_ids?.includes(activeFolder));
 // Home shows every item; a folder chip filters the grid and a second click on it shows everything again.
 const shownPacks=trackFilter==='song'?[]:visibleData.packs.filter(inFolder);
 const shownBeats=standaloneBeats.filter(inFolder).filter(beat=>trackFilter==='all'||(trackFilter==='song')===(beat.track_type==='song'));
 const shownFolders=folders;
 const activeFolderItem=activeFolder?folders.find(folder=>folder.id===activeFolder)??null:null;
 const folderSize=(folderId:string)=>[...visibleData.packs,...standaloneBeats].filter(item=>item.folder_ids?.includes(folderId)).length;
 // Warm the first standalone waveform while the user browses the Library.
 useEffect(()=>{const first=visibleData.beats.find(b=>b.library_visible!==false);if(first&&userId)void loadWaveform(first.audio_file_id,userId).catch(()=>{})},[data.beats,loadedViewerId,userId]);
 const empty=!standaloneBeats.length&&!visibleData.packs.length;
 const folderRequest=async(path:string,method:string,body?:unknown)=>{
  if(!apiBase)throw Error('API is not configured');
  await apiFetch(path,{method,cache:'no-store',json:body,error:'Unable to update folder'});
 };
 const deleteFolder=async(folder:{id:string;title:string})=>{
  if(folderBusy)return;
  setFolderBusy(true);setActionError('');
  try{await folderRequest('/api/library/folders/'+folder.id,'DELETE');if(activeFolder===folder.id)setActiveFolder(null);notifyV2DataChanged(['library'],userId);}
  catch(error){setActionError(error instanceof Error?error.message:'Unable to delete folder');}
  finally{setFolderBusy(false);}
 };
 const removeFromFolder=async(kind:'beat'|'pack',id:string)=>{
  if(!activeFolder||folderBusy)return;
  setFolderBusy(true);setActionError('');
  try{await folderRequest('/api/library/folders/'+activeFolder+'/items/'+kind+'/'+id,'DELETE');notifyV2DataChanged(['library'],userId);}
  catch(error){setActionError(error instanceof Error?error.message:'Unable to remove from folder');}
  finally{setFolderBusy(false);}
 };
 return {
  data,setData,loadedViewerId,loading,error,reload,
  visibleData,standaloneBeats,folders,
  shownPacks,shownBeats,shownFolders,
  activeFolder,setActiveFolder,activeFolderItem,folderSize,empty,
  trackFilter,setTrackFilter,
  folderBusy,deleteFolder,removeFromFolder
 };
}
