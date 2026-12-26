// T199: what the players tell the owner about a visit. Only time really played
// counts, totals are cumulative and the listener never notices a failure.
import React,{useRef} from 'react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,render} from '@testing-library/react';
import {downloadProjectTrackV2} from '../../src/public-project-actions-v2';
import {ListenMeterV2,reportDownloadV2,useListenReportV2,visitIdV2,withVisitIdV2} from '../../src/listen-report-v2';

const PATH='/api/public/shared/'+'a'.repeat(43)+'/listens';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
type Item={playId:string;beatId:string;listened:number;heard:number;duration:number};
type Body={visitId:string;items:Item[]};

let now=0,status=200;
const sent=()=>vi.mocked(fetch).mock.calls.map(([url,init])=>({url:String(url),...JSON.parse(String(init?.body)) as Body}));
const settle=()=>vi.advanceTimersByTimeAsync(0);

beforeEach(()=>{
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
 now=0;status=200;sessionStorage.clear();
 vi.spyOn(performance,'now').mockImplementation(()=>now);
 vi.stubGlobal('fetch',vi.fn(async()=>new Response('{"ok":true}',{status})));
});
afterEach(()=>{cleanup();vi.useRealTimers();});

function Player({track}:{track:string|null}){
 const audioRef=useRef<HTMLAudioElement|null>(null);
 useListenReportV2({audioRef,path:PATH,trackKey:track,target:track?{beatId:track.split(':')[0]}:null});
 return <audio ref={audioRef}/>;
}
/** An audio element driven by hand: position, state and events. */
function player(track:string|null,duration=120){
 const view=render(<Player track={track}/>),audio=view.container.querySelector('audio')!;
 const state={paused:true,seeking:false};
 let at=0;
 Object.defineProperties(audio,{duration:{get:()=>duration},paused:{get:()=>state.paused},seeking:{get:()=>state.seeking},
  currentTime:{get:()=>at,set:(value:number)=>{at=value;}}});
 const fire=(type:string)=>audio.dispatchEvent(new Event(type));
 return {
  play(){state.paused=false;fire('play');fire('playing');},
  /** Plays `seconds` in steps, as a browser does. */
  run(seconds:number,step=1){for(let done=0;done<seconds;done+=step){at+=step;now+=step*1000;fire('timeupdate');}},
  seek(to:number){state.seeking=true;at=to;fire('seeking');fire('timeupdate');state.seeking=false;fire('seeked');},
  wait(seconds:number){now+=seconds*1000;},
  pause(){state.paused=true;fire('pause');},
  finish(){state.paused=true;fire('pause');fire('ended');},
  track:(next:string|null)=>view.rerender(<Player track={next}/>),
  leave:view.unmount
 };
}

describe('Listen meter',()=>{
 it('adds only what was played: not seeks, pauses or more than the real time',()=>{
  const meter=new ListenMeterV2();
  meter.sample(0,0);meter.sample(10,10_000);
  meter.drop();meter.sample(80,11_000);meter.sample(85,16_000);
  expect(meter.totals()).toEqual({listened:15,heard:15});
  // The position jumped 60 s in one real second without a seek event.
  meter.sample(145,17_000);
  expect(meter.listened).toBeCloseTo(16.5);
  // The clock moved, the position did not (buffering).
  meter.sample(145,60_000);
  expect(meter.listened).toBeCloseTo(16.5);
 });
 it('counts a part heard twice once in `heard`',()=>{
  const meter=new ListenMeterV2();
  for(const start of [0,100,5]){meter.drop();meter.sample(start,start*1000);meter.sample(start+10,(start+10)*1000);}
  expect(meter.totals()).toEqual({listened:30,heard:25});
 });
});

describe('Visit id',()=>{
 it('is one random id per tab and goes on the link address',()=>{
  const id=visitIdV2();
  expect(id).toMatch(uuid);
  expect(visitIdV2()).toBe(id);
  expect(withVisitIdV2('/open')).toBe('/open?v='+id);
  expect(withVisitIdV2('/open?k=1')).toBe('/open?k=1&v='+id);
 });
 it('still works when the browser blocks storage',()=>{
  vi.stubGlobal('sessionStorage',{getItem(){throw Error('blocked')},setItem(){throw Error('blocked')}});
  expect(visitIdV2()).toMatch(uuid);
  expect(visitIdV2()).toBe(visitIdV2());
 });
});

describe('Listen report',()=>{
 it('reports the time played, not the position, when the visitor skips ahead',async()=>{
  const p=player('beat-1');
  p.play();p.run(5);p.seek(100);p.run(4);p.pause();await settle();
  expect(sent()).toEqual([{url:'https://api.test'+PATH,visitId:visitIdV2(),items:[{beatId:'beat-1',playId:expect.stringMatching(uuid),listened:9,heard:9,duration:120}]}]);
 });
 it('sends every 20 s with the same play and growing totals, and nothing while paused',async()=>{
  const p=player('beat-1');
  p.play();p.run(20);await settle();p.run(20);await settle();p.pause();await settle();
  expect(sent().map(body=>body.items[0].listened)).toEqual([20,40]);
  expect(new Set(sent().map(body=>body.items[0].playId)).size).toBe(1);
  p.wait(300);p.play();p.pause();await settle();
  expect(sent()).toHaveLength(2);
 });
 it('does not report less than one second',async()=>{
  const p=player('beat-1');
  p.play();p.run(.5,.25);p.pause();p.track('beat-2');await settle();
  expect(fetch).not.toHaveBeenCalled();
 });
 it('reports nothing without a track to report',async()=>{
  const p=player(null);
  p.play();p.run(30);p.pause();await settle();
  expect(fetch).not.toHaveBeenCalled();
 });
 it('starts a new play for another track, a repeat and play after the end',async()=>{
  const p=player('beat-1:0');
  p.play();p.run(3);p.track('beat-1:1');await settle();
  p.run(4);p.track('beat-2:1');await settle();
  p.run(5);p.finish();await settle();
  p.play();p.run(6);p.pause();await settle();
  const items=sent().flatMap(body=>body.items);
  expect(items.map(item=>[item.beatId,item.listened])).toEqual([['beat-1',3],['beat-1',3],['beat-2',4],['beat-2',6]]);
  expect(new Set(items.map(item=>item.playId)).size).toBe(4);
 });
 it('sends the last seconds with a beacon when the page closes',async()=>{
  const beacon=vi.fn(()=>true);
  vi.stubGlobal('navigator',Object.assign(Object.create(navigator),{sendBeacon:beacon}));
  const p=player('beat-1');
  p.play();p.run(7);window.dispatchEvent(new Event('pagehide'));await settle();
  expect(fetch).not.toHaveBeenCalled();
  expect(beacon).toHaveBeenCalledTimes(1);
  const [url,text]=beacon.mock.calls[0] as unknown as [string,string];
  expect(url).toBe('https://api.test'+PATH);
  expect((JSON.parse(text) as Body).items[0]).toMatchObject({beatId:'beat-1',listened:7});
  window.dispatchEvent(new Event('pagehide'));
  expect(beacon).toHaveBeenCalledTimes(1);
 });
 it('waits one minute after "too many requests", then sends the newest totals',async()=>{
  status=429;
  const p=player('beat-1');
  p.play();p.run(20);await settle();
  p.run(20);p.pause();await settle();
  expect(sent()).toHaveLength(1);
  status=200;now+=60_000;await vi.advanceTimersByTimeAsync(60_000);
  expect(sent().map(body=>body.items[0].listened)).toEqual([20,40]);
 });
 it('repairs a lost request with the next totals',async()=>{
  vi.mocked(fetch).mockRejectedValueOnce(new TypeError('offline'));
  const p=player('beat-1');
  p.play();p.run(20);await settle();p.track('beat-2');await settle();p.run(2);p.pause();await settle();
  expect(sent().at(-1)?.items).toHaveLength(1);
  expect(sent().slice(1).flatMap(body=>body.items).map(item=>[item.beatId,item.listened])).toEqual([['beat-1',20],['beat-2',1]]);
 });
 it('never sends more than 10 plays in one request',async()=>{
  vi.mocked(fetch).mockRejectedValue(new TypeError('offline'));
  const p=player('beat-0');
  p.play();
  for(let index=1;index<=13;index++){p.run(3);p.track('beat-'+index);await settle();}
  vi.mocked(fetch).mockReset().mockImplementation(async()=>new Response('{"ok":true}'));
  p.run(3);p.pause();await settle();
  expect(sent().map(body=>body.items.length)).toEqual([10,4]);
 });
 it.each([400,401,404])('stops quietly when the server answers %i',async code=>{
  status=code;
  const p=player('beat-1');
  p.play();p.run(20);await settle();p.run(60);p.pause();await settle();
  expect(fetch).toHaveBeenCalledTimes(1);
 });
});

describe('Download report',()=>{
 const project={ownerId:9,kind:'pack' as const,projectId:'p',beatId:'b'};
 it('sends one download with its own id',async()=>{
  reportDownloadV2(project);await settle();
  expect(sent()).toEqual([{url:'https://api.test/api/activity/listens',visitId:visitIdV2(),items:[],downloads:[{...project,downloadId:expect.stringMatching(uuid)}]}]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetch).toHaveBeenCalledTimes(1);
 });
 it('reports the download of a published project, for signed-in people only',async()=>{
  vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:https://app.test/track');
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
  const urls:string[]=[];
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{urls.push(url);return new Response('audio',{headers:{'Content-Type':'audio/mpeg'}});}));
  const track={id:'b',owner_id:9,title:'Night Drive',audio_file_id:5,cover_file_id:null,stems_file_id:null};
  const published={id:'p',owner_id:9,kind:'pack' as const,title:'Pack',cover_file_id:null,tracks:[track]};
  await downloadProjectTrackV2(published,'b',false);await settle();
  expect(urls).toEqual(['https://api.test/api/public/audio/9/5']);
  await downloadProjectTrackV2(published,'b',true);await settle();
  expect(urls.slice(1)).toEqual(['https://api.test/api/public/audio/9/5','https://api.test/api/activity/listens']);
 });
 it('tries once more with the same id after a failure',async()=>{
  status=503;reportDownloadV2(project);await settle();await vi.advanceTimersByTimeAsync(180_000);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(sent()[0]).toEqual(sent()[1]);
 });
});
