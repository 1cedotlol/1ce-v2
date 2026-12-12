// T162: on mobile data a beat started late because the player asked the server
// for it only when it became current. Near the end of the playing track the next
// one in the queue is downloaded once, in full, when it is small enough (a
// typical MP3), and then plays from memory. The audio routes answer "no-store"
// on purpose (a revoked share must stop at once), so an ordinary request could
// not be reused: the copy lives in a Blob URL until it is played past or the
// player closes.
import {useEffect,useRef,useState} from 'react';

/** Download the next track when this little of the current one is left. */
export const preloadLeadSecondsV2=30;
/** Bigger files (a long WAV) keep streaming: fetching them early costs too much data. */
export const preloadMaxBytesV2=12*1024*1024;

type NetworkInfoV2={saveData?:boolean;effectiveType?:string};
type LoaderV2=(url:string,init:RequestInit)=>Promise<Response>;
type NextDownloadV2={url:string;controller:AbortController;blobUrl:string|null};
type MediaClockV2=Pick<HTMLMediaElement,'currentTime'|'duration'|'paused'>;

/** Data Saver and 2G connections never download ahead. */
export function networkAllowsPreloadV2(connection?:NetworkInfoV2|null):boolean{
 if(!connection)return true;
 return !connection.saveData&&connection.effectiveType!=='2g'&&connection.effectiveType!=='slow-2g';
}

export class NextTrackPreloaderV2{
 private playing:string|null=null;
 private next:NextDownloadV2|null=null;
 // Too large or failed: asked once per session, then left to stream.
 private readonly skipped=new Set<string>();
 private readonly load:LoaderV2;
 private readonly createUrl:(blob:Blob)=>string;
 private readonly revokeUrl:(url:string)=>void;

 constructor(load:LoaderV2=(url,init)=>fetch(url,init),createUrl=(blob:Blob)=>URL.createObjectURL(blob),revokeUrl=(url:string)=>URL.revokeObjectURL(url)){
  this.load=load;this.createUrl=createUrl;this.revokeUrl=revokeUrl;
 }

 /** What the player loads for `url`: the downloaded copy once complete, else the server. */
 source(url:string):string{
  return this.next?.url===url&&this.next.blobUrl?this.next.blobUrl:url;
 }

 /** The player switched to `src` (null: it closed). A copy it no longer plays is
     freed, and a download still running stops so it cannot slow the new track. */
 use(src:string|null){
  if(this.playing!==src&&this.playing?.startsWith('blob:'))this.revokeUrl(this.playing);
  this.playing=src;
  const next=this.next;
  if(!next)return;
  if(next.blobUrl!==null&&next.blobUrl===src)this.next=null;
  else if(next.blobUrl===null||src===null)this.dropNext();
 }

 /** Downloads the track after the current one, once. */
 prefetch(url:string){
  if(this.next?.url===url||this.skipped.has(url))return;
  this.dropNext();
  const entry:NextDownloadV2={url,controller:new AbortController(),blobUrl:null};
  this.next=entry;
  const settle=(blob:Blob|null)=>{
   if(this.next!==entry)return;
   if(blob)entry.blobUrl=this.createUrl(blob);
   else{this.next=null;this.skipped.add(url);}
  };
  this.download(url,entry.controller.signal).then(settle,()=>settle(null));
 }

 dispose(){this.use(null);}

 private dropNext(){
  const next=this.next;
  this.next=null;
  if(!next)return;
  next.controller.abort();
  if(next.blobUrl)this.revokeUrl(next.blobUrl);
 }

 private async download(url:string,signal:AbortSignal):Promise<Blob|null>{
  const init:RequestInit&{priority?:'low'}={credentials:'include',signal,priority:'low'};
  const response=await this.load(url,init);
  const size=Number(response.headers.get('content-length'));
  if(response.status!==200||!(size>0&&size<=preloadMaxBytesV2)){
   void response.body?.cancel().catch(()=>{});
   return null;
  }
  const blob=await response.blob();
  return blob.size>0?blob:null;
 }
}

/** On each time update: near the end of a playing track, download `nextUrl`. */
export function preloadNearEndV2(preloader:NextTrackPreloaderV2,media:MediaClockV2,nextUrl:string|null,
 connection=(globalThis.navigator as (Navigator&{connection?:NetworkInfoV2})|undefined)?.connection){
 if(!nextUrl||media.paused||!(media.duration-media.currentTime<=preloadLeadSecondsV2))return;
 if(networkAllowsPreloadV2(connection))preloader.prefetch(nextUrl);
}

/** The address the audio element plays for `url`. It is chosen once per track:
    changing it while the track plays would restart the track. */
export function useNextTrackPreloadV2(url:string|null){
 const [preloader]=useState(()=>new NextTrackPreloaderV2());
 const chosen=useRef<{url:string;src:string}|null>(null);
 if(!url)chosen.current=null;
 else if(chosen.current?.url!==url)chosen.current={url,src:preloader.source(url)};
 const src=chosen.current?.src??null;
 useEffect(()=>{preloader.use(src);},[preloader,src]);
 useEffect(()=>()=>preloader.dispose(),[preloader]);
 return {src,preloader};
}
