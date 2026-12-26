// T199: tells the owner of a shared project how long a visitor really listened.
// Both players (the share-link page and the app dock) use this module. Totals
// are cumulative, so a lost or repeated request never changes the result.
import {useEffect,useMemo,useRef,type RefObject} from 'react';
import {apiRequest,apiUrl} from './api-client-v2';

const SEND_EVERY_MS=20_000,BUSY_WAIT_MS=60_000,MAX_ITEMS=10,MAX_SECONDS=36_000;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** A random UUID; `crypto.randomUUID` is missing on pages without HTTPS. */
export function uuidV2():string{
 if(typeof crypto.randomUUID==='function')return crypto.randomUUID();
 const bytes=crypto.getRandomValues(new Uint8Array(16));
 bytes[6]=bytes[6]&15|64;bytes[8]=bytes[8]&63|128;
 return Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})/,'$1-$2-$3-$4-');
}

let tabVisit='';
/** One random id per browser tab. It says nothing about the person or the device. */
export function visitIdV2():string{
 const key='onece:visit';
 try{
  const saved=sessionStorage.getItem(key);
  if(saved&&uuid.test(saved))return saved;
  tabVisit||=uuidV2();
  sessionStorage.setItem(key,tabVisit);
 }catch{tabVisit||=uuidV2();/* private mode: this page only */}
 return tabVisit;
}
export const withVisitIdV2=(url:string):string=>url+(url.includes('?')?'&':'?')+'v='+visitIdV2();

/** Seconds really played: seeking, pausing and buffering add nothing. */
export class ListenMeterV2{
 listened=0;
 private ranges:[number,number][]=[];
 private from:{at:number;now:number}|null=null;

 /** `at` is the player position, `now` a clock in milliseconds. */
 sample(at:number,now:number){
  const from=this.from;
  this.from={at,now};
  if(!from)return;
  // Never more than the real time that passed.
  const played=Math.min(at-from.at,(now-from.now)/1000+.5);
  if(!(played>0))return;
  this.listened+=played;
  const end=from.at+played,joined=this.ranges.filter(range=>range[1]>=from.at&&range[0]<=end);
  this.ranges=[...this.ranges.filter(range=>!joined.includes(range)),
   [Math.min(from.at,...joined.map(range=>range[0])),Math.max(end,...joined.map(range=>range[1]))]];
 }
 drop(){this.from=null;}
 totals(){
  const listened=Math.min(MAX_SECONDS,Math.round(this.listened));
  return {listened,heard:Math.min(listened,Math.round(this.ranges.reduce((sum,[start,end])=>sum+end-start,0)))};
 }
}

type PlayV2<T>={playId:string;target:T;meter:ListenMeterV2;duration:number;ended:boolean;sent:string};
const stamp=(play:PlayV2<object>)=>{const {listened,heard}=play.meter.totals();return listened+'/'+heard+'/'+play.duration;};

/** `target` names the track in each item: the beat, plus its project in the app player. */
export class ListenReporterV2<T extends object>{
 private plays:PlayV2<T>[]=[];
 private current:PlayV2<T>|null=null;
 private sentAt=0;
 private waitUntil=0;
 private sending=false;
 private again=false;
 private stopped=false;
 constructor(private path:string){}

 /** A track starts from the top: a new play. */
 begin(target:T){
  this.current={playId:uuidV2(),target,meter:new ListenMeterV2(),duration:0,ended:false,sent:''};
  this.plays=[...this.due(),this.current];
 }
 end(){this.current=null;this.flush();}

 follow(type:string,audio:HTMLAudioElement){
  if(type==='play'){
   this.sentAt=performance.now();
   // Play again after the end.
   if(this.current?.ended)this.begin(this.current.target);
  }
  const play=this.current;
  if(!play)return;
  if(Number.isFinite(audio.duration))play.duration=Math.min(MAX_SECONDS,Math.round(audio.duration));
  if(audio.seeking)play.meter.drop();
  else if(!audio.paused||type==='pause')play.meter.sample(audio.currentTime,performance.now());
  if(['seeking','pause','waiting','ended'].includes(type))play.meter.drop();
  if(type==='ended')play.ended=true;
  if(type==='pause'||type==='ended'||type==='timeupdate'&&performance.now()-this.sentAt>=SEND_EVERY_MS)this.flush();
 }

 private due(){return this.plays.filter(play=>play.meter.listened>=1&&play.sent!==stamp(play));}

 flush(hiding=false){
  const due=this.due(),plays=due.slice(0,MAX_ITEMS);
  if(!plays.length||this.stopped||performance.now()<this.waitUntil)return;
  if(this.sending&&!hiding){this.again=true;return;}
  this.sentAt=performance.now();
  const stamps=plays.map(stamp);
  const body={visitId:visitIdV2(),items:plays.map(play=>({...play.target,playId:play.playId,...play.meter.totals(),duration:play.duration}))};
  const delivered=()=>{
   plays.forEach((play,index)=>{play.sent=stamps[index];});
   this.plays=this.plays.filter(play=>play===this.current||play.sent!==stamp(play));
  };
  // A plain string is sent without a preflight, which a closing page cannot wait for.
  if(hiding&&navigator.sendBeacon?.(apiUrl(this.path),JSON.stringify(body))){delivered();return;}
  this.sending=true;
  void apiRequest(this.path,{method:'POST',cache:'no-store',keepalive:true,json:body}).then(response=>{
   this.sending=false;
   if(response.ok){
    delivered();
    if(this.again||due.length>plays.length){this.again=false;this.flush();}
   }else if(response.status===429){
    this.waitUntil=performance.now()+BUSY_WAIT_MS;
    setTimeout(()=>{this.waitUntil=0;this.flush();},BUSY_WAIT_MS);
   }else if([400,401,404].includes(response.status))this.stopped=true;
  }).catch(()=>{this.sending=false;/* the next totals repair it */});
 }
}

const audioEvents=['play','playing','timeupdate','seeking','seeked','waiting','pause','ended'];
/**
 * Reports what this audio element plays. A new `trackKey` is a new play; null
 * reports nothing (nothing playing, own project or signed out). `viewer` starts over
 * for another account.
 */
export function useListenReportV2<T extends object>({audioRef,path,viewer,trackKey,target}:{audioRef:RefObject<HTMLAudioElement|null>;path:string;viewer?:number;trackKey:string|null;target:T|null}){
 const reporter=useMemo(()=>new ListenReporterV2<T>(path),[path,viewer]);
 const latest=useRef(target);
 latest.current=target;
 useEffect(()=>{
  const audio=audioRef.current,track=latest.current;
  if(!audio||!track||!trackKey)return;
  reporter.begin(track);
  const follow=(event:Event)=>reporter.follow(event.type,audio);
  const hide=(event:Event)=>{
   if(event.type!=='pagehide'&&document.visibilityState!=='hidden')return;
   reporter.follow(event.type,audio);reporter.flush(true);
  };
  for(const type of audioEvents)audio.addEventListener(type,follow);
  document.addEventListener('visibilitychange',hide);window.addEventListener('pagehide',hide);
  return()=>{
   for(const type of audioEvents)audio.removeEventListener(type,follow);
   document.removeEventListener('visibilitychange',hide);window.removeEventListener('pagehide',hide);
   reporter.end();
  };
 },[audioRef,reporter,trackKey]);
}

export type ListenProjectV2={ownerId:number;kind:'beat'|'pack';projectId:string;beatId:string};
export const accountListensPathV2='/api/activity/listens';
/** A signed-in person saved an MP3 of someone else's project. Tried twice; the id makes it count once. */
export function reportDownloadV2(project:ListenProjectV2){
 const body={visitId:visitIdV2(),items:[],downloads:[{...project,downloadId:uuidV2()}]};
 const send=()=>apiRequest(accountListensPathV2,{method:'POST',cache:'no-store',keepalive:true,json:body}).then(response=>response.status!==429&&response.status<500,()=>false);
 void send().then(done=>{if(!done)setTimeout(()=>void send(),BUSY_WAIT_MS);});
}
