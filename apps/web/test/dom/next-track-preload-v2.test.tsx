// T162: the next beat is downloaded near the end of the current one, once and
// only when small, then played from memory; everything else keeps streaming.
import {describe,expect,it,vi} from 'vitest';
import {NextTrackPreloaderV2,networkAllowsPreloadV2,preloadLeadSecondsV2,preloadMaxBytesV2,preloadNearEndV2} from '../../src/next-track-preload-v2';
import {upcomingTrackToPreloadV2} from '../../src/playback-queue-v2';

const NEXT='https://api.test/api/public/audio/7/202';
const OTHER='https://api.test/api/public/audio/7/203';
const audioReply=(bytes:number,declared=bytes)=>new Response(new Uint8Array(bytes),{status:200,headers:{'Content-Type':'audio/mpeg','Content-Length':String(declared)}});
const hanging=(_url:string,init:RequestInit)=>new Promise<Response>((_resolve,reject)=>{
 init.signal?.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')));
});

function setup(reply:(url:string,init:RequestInit)=>Promise<Response>){
 let made=0;
 const load=vi.fn(reply);
 const create=vi.fn((_blob:Blob)=>'blob:copy-'+(++made));
 const revoke=vi.fn((_url:string)=>{});
 return {load,create,revoke,preloader:new NextTrackPreloaderV2(load,create,revoke)};
}
const settle=()=>new Promise(resolve=>setTimeout(resolve,0));

describe('NextTrackPreloaderV2',()=>{
 it('downloads a small next track once and hands it to the player',async()=>{
  const {load,create,revoke,preloader}=setup(async()=>audioReply(64));
  preloader.prefetch(NEXT);
  preloader.prefetch(NEXT);
  await vi.waitFor(()=>expect(preloader.source(NEXT)).toBe('blob:copy-1'));
  expect(load).toHaveBeenCalledTimes(1);
  expect(load.mock.calls[0][0]).toBe(NEXT);
  expect(load.mock.calls[0][1]).toMatchObject({credentials:'include'});
  expect(create.mock.calls[0][0].size).toBe(64);
  preloader.use('blob:copy-1');
  expect(revoke).not.toHaveBeenCalled();
  preloader.use(OTHER);
  expect(revoke).toHaveBeenCalledWith('blob:copy-1');
 });

 it('leaves a file over the limit to stream and does not ask for it again',async()=>{
  const {load,create,preloader}=setup(async()=>audioReply(8,preloadMaxBytesV2+1));
  preloader.prefetch(NEXT);
  await settle();
  preloader.prefetch(NEXT);
  await settle();
  expect(preloader.source(NEXT)).toBe(NEXT);
  expect(load).toHaveBeenCalledTimes(1);
  expect(create).not.toHaveBeenCalled();
 });

 it('does not retry a download that failed',async()=>{
  const {load,preloader}=setup(async()=>{throw new TypeError('Network down');});
  preloader.prefetch(NEXT);
  await settle();
  preloader.prefetch(NEXT);
  expect(load).toHaveBeenCalledTimes(1);
  expect(preloader.source(NEXT)).toBe(NEXT);
 });

 it('stops an unfinished download when its track starts, so the track streams',async()=>{
  const {load,create,preloader}=setup(hanging);
  preloader.prefetch(NEXT);
  const src=preloader.source(NEXT);
  expect(src).toBe(NEXT);
  preloader.use(src);
  expect(load.mock.calls[0][1].signal?.aborted).toBe(true);
  await settle();
  expect(create).not.toHaveBeenCalled();
 });

 it('swaps the copy when a different track becomes next',async()=>{
  const {load,revoke,preloader}=setup(async()=>audioReply(64));
  preloader.prefetch(NEXT);
  await vi.waitFor(()=>expect(preloader.source(NEXT)).toBe('blob:copy-1'));
  preloader.prefetch(OTHER);
  expect(revoke).toHaveBeenCalledWith('blob:copy-1');
  await vi.waitFor(()=>expect(preloader.source(OTHER)).toBe('blob:copy-2'));
  expect(preloader.source(NEXT)).toBe(NEXT);
  expect(load).toHaveBeenCalledTimes(2);
 });

 it('keeps a finished copy while another track plays and frees it when the player closes',async()=>{
  const {revoke,preloader}=setup(async()=>audioReply(64));
  preloader.prefetch(NEXT);
  await vi.waitFor(()=>expect(preloader.source(NEXT)).toBe('blob:copy-1'));
  preloader.use(OTHER);
  expect(preloader.source(NEXT)).toBe('blob:copy-1');
  expect(revoke).not.toHaveBeenCalled();
  preloader.dispose();
  expect(revoke).toHaveBeenCalledWith('blob:copy-1');
  expect(preloader.source(NEXT)).toBe(NEXT);
 });
});

describe('preloadNearEndV2',()=>{
 const clock=(currentTime:number,duration=180,paused=false)=>({currentTime,duration,paused});
 const spy=()=>{const preloader=new NextTrackPreloaderV2(hanging);return {preloader,prefetch:vi.spyOn(preloader,'prefetch')};};

 it('waits for the last seconds of a playing track',()=>{
  const {preloader,prefetch}=spy();
  preloadNearEndV2(preloader,clock(180-preloadLeadSecondsV2-1),NEXT,undefined);
  expect(prefetch).not.toHaveBeenCalled();
  preloadNearEndV2(preloader,clock(180-preloadLeadSecondsV2),NEXT,undefined);
  expect(prefetch).toHaveBeenCalledWith(NEXT);
 });

 it('does nothing while paused, before the length is known or without a next track',()=>{
  const {preloader,prefetch}=spy();
  preloadNearEndV2(preloader,clock(170,180,true),NEXT,undefined);
  preloadNearEndV2(preloader,clock(0,Number.NaN),NEXT,undefined);
  preloadNearEndV2(preloader,clock(170),null,undefined);
  expect(prefetch).not.toHaveBeenCalled();
 });

 it('respects Data Saver and 2G connections',()=>{
  const {preloader,prefetch}=spy();
  preloadNearEndV2(preloader,clock(170),NEXT,{saveData:true});
  preloadNearEndV2(preloader,clock(170),NEXT,{effectiveType:'2g'});
  expect(prefetch).not.toHaveBeenCalled();
  expect(networkAllowsPreloadV2({effectiveType:'slow-2g'})).toBe(false);
  expect(networkAllowsPreloadV2({effectiveType:'4g',saveData:false})).toBe(true);
  expect(networkAllowsPreloadV2(undefined)).toBe(true);
 });
});

describe('upcomingTrackToPreloadV2',()=>{
 const [a,b,c]=['a','b','c'].map(id=>({owner_id:7,id}));
 const queue=[a,b,c];

 it('follows the queue order and Repeat all',()=>{
  expect(upcomingTrackToPreloadV2(queue,a,'off',false,false)).toBe(b);
  expect(upcomingTrackToPreloadV2(queue,c,'off',false,false)).toBeNull();
  expect(upcomingTrackToPreloadV2(queue,c,'all',false,false)).toBe(a);
  expect(upcomingTrackToPreloadV2([a],a,'all',false,false)).toBeNull();
 });

 it('skips shuffle, preview and Repeat one',()=>{
  expect(upcomingTrackToPreloadV2(queue,a,'off',true,false)).toBeNull();
  expect(upcomingTrackToPreloadV2(queue,a,'off',false,true)).toBeNull();
  expect(upcomingTrackToPreloadV2(queue,a,'one',false,false)).toBeNull();
 });
});
