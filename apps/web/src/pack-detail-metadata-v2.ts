import {useEffect,useRef,useState} from 'react';
import type {LibraryBeatV2,LibraryPackV2,ProjectOwnerV2} from './project-read-v2';
import {apiBase,apiFetch,apiUrl} from './api-client-v2';

const audioKey=(track:Pick<LibraryBeatV2,'owner_id'|'audio_file_id'>)=>track.owner_id+':'+track.audio_file_id;
const validDuration=(n:number)=>Number.isFinite(n)&&n>0;

function readAudioDuration(track:Pick<LibraryBeatV2,'owner_id'|'audio_file_id'>,signal:AbortSignal):Promise<number|null>{
 if(!apiBase)return Promise.resolve(null);
 return readMediaDurationV2(apiUrl('/api/public/audio/'+track.owner_id+'/'+track.audio_file_id),signal,'use-credentials');
}
// Metadata only (never plays). T144: the share link page probes its token URLs.
export function readMediaDurationV2(src:string,signal:AbortSignal,crossOrigin:string|null=null):Promise<number|null>{
 return new Promise(resolve=>{
  if(signal.aborted){resolve(null);return;}
  const media=document.createElement('audio');
  let settled=false;
  let timer:ReturnType<typeof setTimeout>;
  const finish=(value:number|null)=>{
   if(settled)return;settled=true;clearTimeout(timer);
   signal.removeEventListener('abort',cancel);
   media.onloadedmetadata=null;media.onerror=null;
   media.removeAttribute('src');media.load();
   resolve(value);
  };
  const cancel=()=>finish(null);
  if(crossOrigin)media.crossOrigin=crossOrigin;
  media.preload='metadata';
  media.onloadedmetadata=()=>finish(validDuration(media.duration)?media.duration:null);
  media.onerror=cancel;
  signal.addEventListener('abort',cancel,{once:true});
  timer=setTimeout(cancel,12000);
  media.src=src;
 });
}

export function formatPackDurationV2(seconds:number):string{
 const t=Math.floor(seconds);
 const hours=Math.floor(t/3600),minutes=Math.floor(t/60)%60;
 return (hours?hours+':'+String(minutes).padStart(2,'0'):String(minutes))+':'+String(t%60).padStart(2,'0');
}

// Read only the existing authorized public profile and media routes. Probe
// metadata sequentially (never play or decode audio); cancel on navigation.
export function usePackDetailMetadataV2(pack:LibraryPackV2|null,tracks:LibraryBeatV2[],loading:boolean,viewerId?:number,viewerName?:string){
 const author=useProjectAuthorV2(pack?.owner_id,viewerId,viewerName,pack?.owner);
 const [result,setResult]=useState<{key:string;total:number|null;viewerId?:number}|null>(null);
 const durationCache=useRef(new Map<string,number>());
 const trackKey=tracks.map(audioKey).sort().join(',');
 const key=pack?pack.owner_id+':'+pack.id+':'+trackKey:'';
 useEffect(()=>{durationCache.current.clear();},[viewerId]);
 useEffect(()=>{
  if(!pack||loading)return;
  const controller=new AbortController();
  void (async()=>{
   let total=0,complete=true;
   for(const track of tracks){
    if(controller.signal.aborted)return;
    const k=audioKey(track);
    let duration=durationCache.current.get(k);
    if(duration===undefined){
     const loaded=await readAudioDuration(track,controller.signal);
     if(controller.signal.aborted)return;
     if(loaded===null){complete=false;continue;}
     duration=loaded;
     if(durationCache.current.size>=300)durationCache.current.delete(durationCache.current.keys().next().value!);
     durationCache.current.set(k,duration);
    }
    total+=duration;
   }
   if(!controller.signal.aborted)setResult({key,viewerId,total:complete?total:null});
  })();
  return()=>controller.abort();
 // The key includes the original owner, pack and sorted audio identities.
 },[key,loading,viewerId]);
 return {
  author,
  duration:!loading&&result&&result.key===key&&result.viewerId===viewerId&&result.total!==null?formatPackDurationV2(result.total):null
 };
}

export const projectOwnerLabelV2=(owner:ProjectOwnerV2):string|null=>owner.username?'@'+owner.username:owner.name;

// Resolve the original project author without using another viewer's stale name.
// T225: the project names its owner, also when that account has no public profile.
export function useProjectAuthorV2(ownerId?:number,viewerId?:number,viewerName?:string,owner?:ProjectOwnerV2){
 const named=owner!==undefined;
 const [author,setAuthor]=useState<{ownerId:number;viewerId?:number;name:string}|null>(null);
 useEffect(()=>{
  if(!ownerId||named||ownerId===viewerId&&viewerName||!apiBase)return;
  const controller=new AbortController();
  void apiFetch('/api/public/profile/'+ownerId,{cache:'no-store',signal:controller.signal})
   .then(data=>{
    const p=data?.profile;
    if(!controller.signal.aborted&&Number(p?.id)===ownerId){
     const name=typeof p.username==='string'&&p.username?'@'+p.username:typeof p.name==='string'?p.name:'';
     if(name)setAuthor({ownerId,viewerId,name});
    }
   }).catch(()=>{});
  return()=>controller.abort();
 },[ownerId,viewerId,viewerName,named]);
 if(ownerId===viewerId&&viewerName)return viewerName;
 if(owner)return projectOwnerLabelV2(owner);
 return author&&author.ownerId===ownerId&&author.viewerId===viewerId?author.name:null;
}
