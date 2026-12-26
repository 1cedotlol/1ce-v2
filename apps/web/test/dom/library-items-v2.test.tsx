// Behavior tests for the private Library (Home): load, open a pack, play,
// select and the error states. The real component runs in happy-dom and a
// fetch stub answers the API, so these tests do not depend on how the code is
// written, only on what the user sees and what the API receives.
import React from 'react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import LibraryItemsV2 from '../../src/library-items-v2';
import {ProjectCoverCacheProviderV2} from '../../src/project-cover-v2';
import {ProjectFlagsProviderV2} from '../../src/project-flags-v2';
import {ProjectMergeDragProviderV2} from '../../src/project-merge-drag-v2';
import {notifyV2DataChanged} from '../../src/data-refresh-v2';

const OWNER=7;
const PACK_ID='11111111-1111-4111-8111-111111111111';
const BEAT_ID='22222222-2222-4222-8222-222222222222';
const BEAT2_ID='33333333-3333-4333-8333-333333333333';
const TRACK1_ID='44444444-4444-4444-8444-444444444444';
const TRACK2_ID='55555555-5555-4555-8555-555555555555';

const homeBody=()=>({
 packs:[{id:PACK_ID,title:'Summer Pack',cover_file_id:null,track_count:2,created_at:'2026-11-01T10:00:00Z'}],
 beats:[
  {id:BEAT_ID,title:'Night Drive',audio_file_id:101,cover_file_id:null,pack_count:0,created_at:'2026-11-02T10:00:00Z'},
  {id:BEAT2_ID,title:'Low Tide',audio_file_id:102,cover_file_id:null,pack_count:0,created_at:'2026-11-03T10:00:00Z'}
 ]
});
const packTracks=[
 {id:TRACK1_ID,title:'Track One',audio_file_id:201,cover_file_id:null,pack_count:1},
 {id:TRACK2_ID,title:'Track Two',audio_file_id:202,cover_file_id:null,pack_count:1}
];
const addedTrack={id:BEAT_ID,title:'Night Drive',audio_file_id:101,cover_file_id:null,pack_count:1};
const manifest=(kind:'beat'|'pack',id:string,title:string,tracks:{id:string;title:string;audio_file_id:number}[])=>({
 project:{id,kind,owner_id:OWNER,title,cover_file_id:null,
  tracks:tracks.map(({id,title,audio_file_id})=>({id,title,audio_file_id,owner_id:OWNER,cover_file_id:null}))}
});

type Reply={status?:number;body?:unknown};
type ApiCall={method:string;url:URL;init:RequestInit;body:unknown};
type Route=Reply|((call:ApiCall)=>Reply|Promise<Reply>);

/** Answers fetch like the API would. Unknown routes (waveforms, covers) get 404. */
function serveApi(overrides:Record<string,Route>={}){
 const routes:Record<string,Route>={
  'GET /api/library/files/items':{body:homeBody()},
  'GET /api/public/mine':{body:{saved:[],published:[]}},
  ['GET /api/library/files/pack-tracks/'+PACK_ID]:{body:{beats:packTracks}},
  ['GET /api/public/play/'+OWNER+'/pack/'+PACK_ID]:{body:manifest('pack',PACK_ID,'Summer Pack',packTracks)},
  ['GET /api/public/play/'+OWNER+'/beat/'+BEAT_ID]:{body:manifest('beat',BEAT_ID,'Night Drive',[{id:BEAT_ID,title:'Night Drive',audio_file_id:101}])},
  ...overrides
 };
 const log:ApiCall[]=[];
 vi.stubGlobal('fetch',vi.fn(async(input:unknown,init:RequestInit={})=>{
  const url=new URL(String(input));
  const method=(init.method??'GET').toUpperCase();
  const call={method,url,init,body:typeof init.body==='string'?JSON.parse(init.body):undefined};
  log.push(call);
  const route=routes[method+' '+url.pathname];
  const {status=200,body={}}=route===undefined?{status:404,body:{error:'Not found'}}:typeof route==='function'?await route(call):route;
  return new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
 }));
 return {calls:(method:string,path:string)=>log.filter(call=>call.method===method&&call.url.pathname===path)};
}

/** A route that answers only when the test says so. */
function heldRoute(){
 let release:(reply:Reply)=>void=()=>{};
 const reply=new Promise<Reply>(resolve=>{release=resolve;});
 return {route:()=>reply,release:(answer:Reply)=>act(async()=>{release(answer);await reply;})};
}

type LibraryProps=React.ComponentProps<typeof LibraryItemsV2>;
function renderLibrary(props:Partial<LibraryProps>={}){
 const callbacks={onUpload:vi.fn(),onPlayerVisibility:vi.fn(),onPlaybackChange:vi.fn(),onHomePackVisibility:vi.fn(),onProfilePackVisibility:vi.fn()};
 const tree=(extra:Partial<LibraryProps>)=><MemoryRouter>
  <ProjectCoverCacheProviderV2 viewerId={OWNER}><ProjectFlagsProviderV2 viewerId={OWNER}><ProjectMergeDragProviderV2 viewerId={OWNER}>
   <LibraryItemsV2 userId={OWNER} viewerName="Test Owner" {...callbacks} {...props} {...extra}/>
  </ProjectMergeDragProviderV2></ProjectFlagsProviderV2></ProjectCoverCacheProviderV2>
 </MemoryRouter>;
 const view=render(tree({}));
 return {...callbacks,update:(extra:Partial<LibraryProps>)=>view.rerender(tree(extra))};
}

const lastArg=(mock:{mock:{calls:unknown[][]}})=>mock.mock.calls.at(-1)?.[0];
const button=(name:string)=>screen.getByRole('button',{name});
const findButton=(name:string)=>screen.findByRole('button',{name});
const card=(name:string)=>button(name).closest('article');
const audio=()=>document.body.querySelector('audio');
const audioSource=(fileId:number)=>'https://api.test/api/public/audio/'+OWNER+'/'+fileId;
const selection=()=>screen.queryByText('selected')?.closest('p')?.textContent??null;
const trackOrder=()=>Array.from(document.querySelectorAll('.beat-track-list .beat-track-play')).map(node=>node.getAttribute('aria-label'));

afterEach(cleanup);

describe('Library Home: load',()=>{
 it('loads Home through the API client and shows its packs and beats',async()=>{
  const home=heldRoute();
  const api=serveApi({'GET /api/library/files/items':home.route});
  renderLibrary();
  expect(screen.getByText('Loading your Home…')).toBeTruthy();
  await home.release({body:homeBody()});
  await findButton('Open pack Summer Pack');
  expect(button('Open beat Night Drive')).toBeTruthy();
  expect(button('Open beat Low Tide')).toBeTruthy();
  expect(screen.getByText('2 beats')).toBeTruthy();
  expect(screen.queryByText('Loading your Home…')).toBeNull();
  const [load]=api.calls('GET','/api/library/files/items');
  expect(load.url.origin).toBe('https://api.test');
  expect(load.init.credentials).toBe('include');
 });

 it('shows the empty Home with an Add Audio action',async()=>{
  serveApi({'GET /api/library/files/items':{body:{beats:[],packs:[]}}});
  const view=renderLibrary();
  expect(await screen.findByText('Your Home is empty')).toBeTruthy();
  fireEvent.click(button('Add Audio'));
  expect(view.onUpload).toHaveBeenCalledTimes(1);
 });

 it('reloads Home when the library changes',async()=>{
  let title='Summer Pack';
  const api=serveApi({'GET /api/library/files/items':()=>({body:{...homeBody(),packs:[{...homeBody().packs[0],title}]}})});
  renderLibrary();
  await findButton('Open pack Summer Pack');
  title='Winter Pack';
  act(()=>notifyV2DataChanged(['library'],OWNER));
  await findButton('Open pack Winter Pack');
  expect(api.calls('GET','/api/library/files/items')).toHaveLength(2);
 });
});

describe('Library Home: errors',()=>{
 it('shows the API error and loads Home again on Retry',async()=>{
  let fail=true;
  serveApi({'GET /api/library/files/items':()=>fail?{status:500,body:{error:'Home is temporarily unavailable'}}:{body:homeBody()}});
  renderLibrary();
  const alert=await screen.findByRole('alert');
  expect(alert.textContent).toContain('Home is temporarily unavailable');
  expect(screen.queryByText('Loading your Home…')).toBeNull();
  fail=false;
  fireEvent.click(within(alert).getByRole('button',{name:'Retry'}));
  await findButton('Open pack Summer Pack');
  expect(screen.queryByRole('alert')).toBeNull();
 });

 it('drops the old Home when the session expires',async()=>{
  let status=200;
  serveApi({'GET /api/library/files/items':()=>status===200?{body:homeBody()}:{status,body:{error:'Sign in again'}}});
  renderLibrary();
  await findButton('Open pack Summer Pack');
  status=401;
  act(()=>notifyV2DataChanged(['library'],OWNER));
  expect((await screen.findByRole('alert')).textContent).toContain('Sign in again');
  expect(screen.queryByRole('button',{name:'Open pack Summer Pack'})).toBeNull();
 });

 it('shows an error when the pack tracks cannot load',async()=>{
  serveApi({['GET /api/library/files/pack-tracks/'+PACK_ID]:{status:500}});
  renderLibrary();
  fireEvent.click(await findButton('Open pack Summer Pack'));
  expect((await screen.findByRole('alert')).textContent).toBe('Unable to load pack');
 });

 it('shows the player error when a project cannot play',async()=>{
  serveApi({['GET /api/public/play/'+OWNER+'/pack/'+PACK_ID]:{status:404,body:{error:'Project not available'}}});
  renderLibrary();
  fireEvent.click(await findButton('Play Summer Pack'));
  expect((await screen.findByRole('alert')).textContent).toBe('Project not available');
  expect(audio()).toBeNull();
 });

 it('reports audio that cannot be loaded',async()=>{
  serveApi();
  renderLibrary();
  fireEvent.click(await findButton('Play Night Drive'));
  await findButton('Pause Night Drive');
  fireEvent.error(audio()!);
  expect((await screen.findByRole('alert')).textContent).toBe('Audio could not be loaded');
  expect(button('Play Night Drive')).toBeTruthy();
 });
});

describe('Library Home: open a pack',()=>{
 it('opens a pack, lists its tracks and returns to Home',async()=>{
  const tracks=heldRoute();
  serveApi({['GET /api/library/files/pack-tracks/'+PACK_ID]:tracks.route});
  const view=renderLibrary();
  fireEvent.click(await findButton('Open pack Summer Pack'));
  expect(screen.getByRole('heading',{level:2}).textContent).toBe('Summer Pack');
  expect(screen.getByText('Loading beats…')).toBeTruthy();
  expect(lastArg(view.onHomePackVisibility)).toBe(true);
  await tracks.release({body:{beats:packTracks}});
  expect(trackOrder()).toEqual(['Play Track One','Play Track Two']);
  expect(screen.getByText('2 tracks')).toBeTruthy();
  fireEvent.click(button('Back to Home'));
  await findButton('Open pack Summer Pack');
  expect(lastArg(view.onHomePackVisibility)).toBe(false);
 });

 it('shows the tracks when the library changes while the pack is loading',async()=>{
  const first=heldRoute();
  let reads=0;
  serveApi({['GET /api/library/files/pack-tracks/'+PACK_ID]:()=>++reads===1?first.route():{body:{beats:[...packTracks,addedTrack]}}});
  renderLibrary();
  fireEvent.click(await findButton('Open pack Summer Pack'));
  act(()=>notifyV2DataChanged(['library'],OWNER));
  await findButton('Play Night Drive');
  await first.release({body:{beats:packTracks}});
  expect(trackOrder()).toEqual(['Play Track One','Play Track Two','Play Night Drive']);
  expect(screen.getByText('3 tracks')).toBeTruthy();
 });

 it('shows the tracks when the window gets focus while the pack is loading',async()=>{
  const tracks=heldRoute();
  serveApi({['GET /api/library/files/pack-tracks/'+PACK_ID]:tracks.route});
  renderLibrary();
  fireEvent.click(await findButton('Open pack Summer Pack'));
  act(()=>{window.dispatchEvent(new Event('focus'));});
  await tracks.release({body:{beats:packTracks}});
  expect(trackOrder()).toEqual(['Play Track One','Play Track Two']);
 });

 it('keeps the tracks when the Home reload ends after the pack read',async()=>{
  const reload=heldRoute();
  let reads=0;
  serveApi({
   'GET /api/library/files/items':()=>++reads===1?{body:homeBody()}:reload.route(),
   ['GET /api/library/files/pack-tracks/'+PACK_ID]:{body:{beats:[...packTracks,addedTrack]}}
  });
  renderLibrary();
  await findButton('Open pack Summer Pack');
  act(()=>notifyV2DataChanged(['library'],OWNER));
  fireEvent.click(button('Open pack Summer Pack'));
  await findButton('Play Night Drive');
  await reload.release({body:{...homeBody(),beats:homeBody().beats.filter(beat=>beat.id!==BEAT_ID)}});
  expect(trackOrder()).toEqual(['Play Track One','Play Track Two','Play Night Drive']);
 });

 it('adds a new track to the pack that is already open and keeps the list if the read fails',async()=>{
  let reply:Reply={body:{beats:packTracks}};
  const api=serveApi({['GET /api/library/files/pack-tracks/'+PACK_ID]:()=>reply});
  renderLibrary();
  fireEvent.click(await findButton('Open pack Summer Pack'));
  await findButton('Play Track One');
  reply={body:{beats:[...packTracks,addedTrack]}};
  act(()=>notifyV2DataChanged(['library'],OWNER));
  await findButton('Play Night Drive');
  reply={status:500};
  act(()=>notifyV2DataChanged(['library'],OWNER));
  await waitFor(()=>expect(api.calls('GET','/api/library/files/pack-tracks/'+PACK_ID)).toHaveLength(3));
  await act(async()=>{});
  expect(trackOrder()).toEqual(['Play Track One','Play Track Two','Play Night Drive']);
  expect(screen.queryByText('Unable to load pack')).toBeNull();
 });

 it('does not bring a removed track back when an older read ends later',async()=>{
  const older=heldRoute();
  let reads=0;
  serveApi({
   ['GET /api/library/files/pack-tracks/'+PACK_ID]:()=>++reads===2?older.route():{body:{beats:reads===1?packTracks:[packTracks[1]]}},
   ['DELETE /api/library/projects/pack/'+PACK_ID+'/beat/'+TRACK1_ID]:{body:{ok:true}}
  });
  renderLibrary();
  fireEvent.click(await findButton('Open pack Summer Pack'));
  await findButton('Play Track One');
  act(()=>notifyV2DataChanged(['library'],OWNER));
  fireEvent.contextMenu(button('Play Track One'));
  fireEvent.click(await screen.findByRole('menuitem',{name:'Remove from pack'}));
  await waitFor(()=>expect(trackOrder()).toEqual(['Play Track Two']));
  await older.release({body:{beats:packTracks}});
  expect(trackOrder()).toEqual(['Play Track Two']);
 });

 it('moves a pack track with the keyboard and saves the new order',async()=>{
  const api=serveApi({['PATCH /api/library/projects/pack/'+PACK_ID+'/order']:({body})=>({body:{beatIds:(body as {beatIds:string[]}).beatIds}})});
  renderLibrary();
  fireEvent.click(await findButton('Open pack Summer Pack'));
  fireEvent.keyDown(await findButton('Play Track One'),{key:'ArrowDown'});
  await waitFor(()=>expect(trackOrder()).toEqual(['Play Track Two','Play Track One']));
  expect(api.calls('PATCH','/api/library/projects/pack/'+PACK_ID+'/order')[0].body).toEqual({previousBeatIds:[TRACK1_ID,TRACK2_ID],beatIds:[TRACK2_ID,TRACK1_ID]});
 });

 it('shows the drop hint over an open pack and rejects a file that is not audio',async()=>{
  serveApi();
  renderLibrary();
  fireEvent.click(await findButton('Open pack Summer Pack'));
  await findButton('Play Track One');
  const tracks=screen.getByRole('region',{name:'Pack tracks'});
  const file=new File(['notes'],'notes.txt',{type:'text/plain'});
  fireEvent.dragEnter(tracks,{dataTransfer:{types:['Files'],files:[file]}});
  expect(screen.getByText('Drop MP3 or WAV files to add tracks')).toBeTruthy();
  fireEvent.drop(tracks,{dataTransfer:{types:['Files'],files:[file]}});
  expect((await screen.findByRole('alert')).textContent).toBe('notes.txt: MP3 or WAV required');
  expect(screen.queryByText('Drop MP3 or WAV files to add tracks')).toBeNull();
 });
});

describe('Library Home: Back',()=>{
 // The phone or browser Back closes one open layer at a time (T161).
 const depth=()=>(window.history.state as {oneceDetailDepth?:number}|null)?.oneceDetailDepth??0;
 const back=()=>act(()=>{window.history.back();});
 beforeEach(()=>window.history.replaceState(null,''));

 it('closes the open track first, then the pack',async()=>{
  serveApi();
  renderLibrary();
  fireEvent.click(await findButton('Open pack Summer Pack'));
  fireEvent.click(await findButton('Open Track Two'));
  expect(await screen.findByRole('dialog',{name:'Track Two'})).toBeTruthy();
  expect(depth()).toBe(2);
  back();
  await waitFor(()=>expect(screen.queryByRole('dialog',{name:'Track Two'})).toBeNull());
  expect(button('Back to Home')).toBeTruthy();
  expect(trackOrder()).toEqual(['Play Track One','Play Track Two']);
  expect(depth()).toBe(1);
  back();
  await findButton('Open pack Summer Pack');
  expect(screen.queryByRole('button',{name:'Back to Home'})).toBeNull();
  expect(depth()).toBe(0);
 });

 it('drops the history entries of a track and a pack closed in the app',async()=>{
  serveApi();
  renderLibrary();
  fireEvent.click(await findButton('Open pack Summer Pack'));
  fireEvent.click(await findButton('Open Track Two'));
  await screen.findByRole('dialog',{name:'Track Two'});
  fireEvent.keyDown(document.body,{key:'Escape'});
  await waitFor(()=>expect(screen.queryByRole('dialog',{name:'Track Two'})).toBeNull());
  expect(depth()).toBe(1);
  fireEvent.click(button('Back to Home'));
  await findButton('Open pack Summer Pack');
  expect(depth()).toBe(0);
 });
});

describe('Library Home: play',()=>{
 it('plays a beat from its card and pauses it again',async()=>{
  serveApi();
  const view=renderLibrary();
  fireEvent.click(await findButton('Play Night Drive'));
  await findButton('Pause Night Drive');
  expect(audio()?.getAttribute('src')).toBe(audioSource(101));
  expect(screen.getByLabelText('Audio player')).toBeTruthy();
  expect(lastArg(view.onPlayerVisibility)).toBe(true);
  expect(lastArg(view.onPlaybackChange)).toEqual({ownerId:OWNER,kind:'beat',id:BEAT_ID,playing:true,trackOwnerId:OWNER,trackId:BEAT_ID});
  fireEvent.click(button('Pause Night Drive'));
  await findButton('Play Night Drive');
  expect(audio()?.paused).toBe(true);
  expect(lastArg(view.onPlaybackChange)).toMatchObject({id:BEAT_ID,playing:false});
 });

 it('plays a pack through its playback manifest and skips to the next track',async()=>{
  const api=serveApi();
  const view=renderLibrary();
  fireEvent.click(await findButton('Play Summer Pack'));
  await findButton('Pause Summer Pack');
  expect(api.calls('GET','/api/public/play/'+OWNER+'/pack/'+PACK_ID)).toHaveLength(1);
  expect(audio()?.getAttribute('src')).toBe(audioSource(201));
  expect(lastArg(view.onPlaybackChange)).toEqual({ownerId:OWNER,kind:'pack',id:PACK_ID,playing:true,trackOwnerId:OWNER,trackId:TRACK1_ID});
  fireEvent.click(within(screen.getByLabelText('Audio player')).getByRole('button',{name:'Next'}));
  await waitFor(()=>expect(audio()?.getAttribute('src')).toBe(audioSource(202)));
  await waitFor(()=>expect(lastArg(view.onPlaybackChange)).toMatchObject({kind:'pack',id:PACK_ID,trackId:TRACK2_ID,playing:true}));
 });

 it('plays a track from the open pack',async()=>{
  serveApi();
  renderLibrary();
  fireEvent.click(await findButton('Open pack Summer Pack'));
  fireEvent.click(await findButton('Play Track Two'));
  await findButton('Pause Track Two');
  expect(audio()?.getAttribute('src')).toBe(audioSource(202));
  expect(button('Pause Summer Pack')).toBeTruthy();
 });

 it('opens a beat in the player without starting playback',async()=>{
  serveApi();
  const play=vi.spyOn(window.HTMLMediaElement.prototype,'play');
  renderLibrary();
  fireEvent.click(await findButton('Open beat Night Drive'));
  expect(await screen.findByRole('dialog',{name:'Night Drive'})).toBeTruthy();
  await waitFor(()=>expect(audio()?.getAttribute('src')).toBe(audioSource(101)));
  expect(play).not.toHaveBeenCalled();
  fireEvent.keyDown(document.body,{key:'Escape'});
  await waitFor(()=>expect(screen.queryByRole('dialog',{name:'Night Drive'})).toBeNull());
 });

 it('plays a project when the Profile sends a play request',async()=>{
  const api=serveApi();
  const view=renderLibrary();
  await findButton('Play Night Drive');
  view.update({playRequest:{ownerId:OWNER,kind:'beat',id:BEAT_ID,nonce:1}});
  await findButton('Pause Night Drive');
  expect(api.calls('GET','/api/public/play/'+OWNER+'/beat/'+BEAT_ID)).toHaveLength(1);
  expect(audio()?.getAttribute('src')).toBe(audioSource(101));
 });

 it('downloads the next pack track near the end of the current one and plays it from memory',async()=>{
  const api=serveApi({['GET /api/public/audio/'+OWNER+'/202']:{body:{}}});
  const served=globalThis.fetch;
  vi.stubGlobal('fetch',(input:RequestInfo,init?:RequestInit)=>String(input)===audioSource(202)
   ?served(input,init).then(()=>new Response(new Uint8Array(64),{status:200,headers:{'Content-Type':'audio/mpeg','Content-Length':'64'}}))
   :served(input,init));
  const copy='blob:https://app.test/track-two';
  vi.spyOn(URL,'createObjectURL').mockReturnValue(copy);
  const revoke=vi.spyOn(URL,'revokeObjectURL').mockImplementation(()=>{});
  const downloads=()=>api.calls('GET','/api/public/audio/'+OWNER+'/202');
  renderLibrary();
  fireEvent.click(await findButton('Play Summer Pack'));
  await findButton('Pause Summer Pack');
  const player=audio()!;
  Object.defineProperty(player,'duration',{configurable:true,value:180});
  player.currentTime=100;
  fireEvent.timeUpdate(player);
  expect(downloads()).toHaveLength(0);
  player.currentTime=160;
  fireEvent.timeUpdate(player);
  fireEvent.timeUpdate(player);
  await waitFor(()=>expect(URL.createObjectURL).toHaveBeenCalledTimes(1));
  expect(downloads()).toHaveLength(1);
  expect(downloads()[0].init.credentials).toBe('include');
  expect(audio()?.getAttribute('src')).toBe(audioSource(201));
  fireEvent.click(within(screen.getByLabelText('Audio player')).getByRole('button',{name:'Next'}));
  await waitFor(()=>expect(audio()?.getAttribute('src')).toBe(copy));
  expect(revoke).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByLabelText('Audio player')).getByRole('button',{name:'Previous'}));
  await waitFor(()=>expect(audio()?.getAttribute('src')).toBe(audioSource(201)));
  await waitFor(()=>expect(revoke).toHaveBeenCalledWith(copy));
 });
});

describe('Listening report to the owner of a shared project',()=>{
 const ARTIST=9,LISTENS='/api/activity/listens';
 const shared=(tracks=packTracks)=>{const {project}=manifest('pack',PACK_ID,'Artist Pack',tracks);return {project:{...project,owner_id:ARTIST,tracks:project.tracks.map(track=>({...track,owner_id:ARTIST}))}};};
 const clock=()=>{let now=0;vi.spyOn(performance,'now').mockImplementation(()=>now);return (seconds:number)=>{const player=audio()!;for(let at=0;at<=seconds;at++){player.currentTime=at;now+=1000;fireEvent.timeUpdate(player);}};};

 it("reports the time listened in someone else's pack",async()=>{
  const run=clock();
  const api=serveApi({['GET /api/public/play/'+ARTIST+'/pack/'+PACK_ID]:{body:shared()},['POST '+LISTENS]:{body:{ok:true,recorded:1}}});
  const view=renderLibrary();
  await findButton('Play Night Drive');
  view.update({playRequest:{ownerId:ARTIST,kind:'pack',id:PACK_ID,nonce:1}});
  await waitFor(()=>expect(audio()?.getAttribute('src')).toBe('https://api.test/api/public/audio/'+ARTIST+'/201'));
  await waitFor(()=>expect(audio()?.paused).toBe(false));
  run(8);
  fireEvent.click(within(screen.getByLabelText('Audio player')).getByRole('button',{name:'Next'}));
  await waitFor(()=>expect(api.calls('POST',LISTENS)).toHaveLength(1));
  expect(api.calls('POST',LISTENS)[0].body).toEqual({visitId:expect.any(String),items:[{ownerId:ARTIST,kind:'pack',projectId:PACK_ID,beatId:TRACK1_ID,playId:expect.any(String),listened:8,heard:8,duration:expect.any(Number)}]});
 });

 it('downloads a track of a linked pack through the link rules, which count it',async()=>{
  const pack=shared(),FILE='/api/public/download/'+ARTIST+'/pack/'+PACK_ID+'/';
  vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:https://app.test/track');
  const opened:string[]=[];
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(function(this:HTMLAnchorElement){opened.push(this.href);});
  const api=serveApi({['GET /api/public/play/'+ARTIST+'/pack/'+PACK_ID]:{body:{project:{...pack.project,downloads:{access:'free'}}}},
   ['GET '+FILE+TRACK1_ID]:{body:{ok:true,files:1,bytes:8}},['GET '+FILE+TRACK2_ID]:{status:403,body:{error:'Downloads are off for this track'}}});
  const view=renderLibrary({profileRouteKey:'artist'});
  view.update({openRequest:{ownerId:ARTIST,kind:'pack',id:PACK_ID,nonce:1}});
  const download=async(title:string)=>{fireEvent.contextMenu(await findButton('Play '+title));fireEvent.click(await screen.findByRole('menuitem',{name:/^Download/}));};
  await download('Track One');
  await waitFor(()=>expect(opened).toHaveLength(1));
  const [asked]=api.calls('GET',FILE+TRACK1_ID);
  expect(asked.url.searchParams.get('v')).toMatch(/^[0-9a-f-]{36}$/);
  expect(asked.url.href).toBe(opened[0]+'&check=1');
  await download('Track Two');
  expect(await screen.findByText('Downloads are off for this track')).toBeTruthy();
  expect(opened).toHaveLength(1);
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(api.calls('POST',LISTENS)).toHaveLength(0);
  // Inside Instagram nothing can be saved: the page says so before it asks the server.
  vi.spyOn(navigator,'userAgent','get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22F76 Instagram 390.0.0.28.85');
  await download('Track One');
  expect(await screen.findByRole('dialog',{name:'Open in your browser to download'})).toBeTruthy();
  expect(api.calls('GET',FILE+TRACK1_ID)).toHaveLength(1);
  expect(opened).toHaveLength(1);
 });

 it('reports nothing for your own projects',async()=>{
  const run=clock();
  const api=serveApi();
  renderLibrary();
  fireEvent.click(await findButton('Play Night Drive'));
  await findButton('Pause Night Drive');
  run(30);
  fireEvent.click(button('Pause Night Drive'));
  await findButton('Play Night Drive');
  expect(api.calls('POST',LISTENS)).toHaveLength(0);
 });
});

describe('Project opened from a Profile',()=>{
 const packStyle={template:'boss-pack-acrilico-brilho',color:'moss'};
 const discStyle={template:'edu-cd-ponto-vermelho',color:'wine'};
 const styled=(kind:'beat'|'pack',id:string,title:string,tracks:{id:string;title:string;audio_file_id:number}[],style:unknown)=>{
  const body=manifest(kind,id,title,tracks);
  return {project:{...body.project,cover_style:style,tracks:body.project.tracks.map(track=>({...track,cover_style:discStyle}))}};
 };
 const template=(selector:string)=>document.querySelector(selector+' [data-tpl]')?.getAttribute('data-tpl');

 it('keeps the chosen pack cover',async()=>{
  serveApi({['GET /api/public/play/'+OWNER+'/pack/'+PACK_ID]:{body:styled('pack',PACK_ID,'Summer Pack',packTracks,packStyle)}});
  const {update}=renderLibrary({profileRouteKey:'owner'});
  update({openRequest:{ownerId:OWNER,kind:'pack',id:PACK_ID,nonce:1}});
  await waitFor(()=>expect(template('.library-pack-cover')).toBe(packStyle.template));
 });

 it('keeps the chosen beat disc',async()=>{
  serveApi({['GET /api/public/play/'+OWNER+'/beat/'+BEAT_ID]:{body:styled('beat',BEAT_ID,'Night Drive',[{id:BEAT_ID,title:'Night Drive',audio_file_id:101}],discStyle)}});
  const {update}=renderLibrary({profileRouteKey:'owner'});
  update({openRequest:{ownerId:OWNER,kind:'beat',id:BEAT_ID,nonce:1}});
  await waitFor(()=>expect(template('.v2-beat-template')).toBe(discStyle.template));
 });
});

describe('Library Home: Add to',()=>{
 const packStyle={template:'boss-pack-acrilico-brilho',color:'moss'};
 const styledHome=()=>({...homeBody(),packs:[{...homeBody().packs[0],cover_style:packStyle}]});
 const thumbnail=(row:HTMLElement)=>row.querySelector('.v2-glass-pack-cover [data-tpl]')?.getAttribute('data-tpl');

 it('shows the chosen cover of each pack',async()=>{
  serveApi({'GET /api/library/files/items':{body:styledHome()}});
  renderLibrary();
  fireEvent.contextMenu(await findButton('Open beat Night Drive'));
  fireEvent.click(await screen.findByRole('menuitem',{name:/^Add to\.\.\./}));
  const dialog=await screen.findByRole('dialog',{name:'Add to'});
  expect(thumbnail(within(dialog).getByRole('button',{name:/Summer Pack/}))).toBe(packStyle.template);
 });

 it('shows the chosen cover of each pack for several selected beats',async()=>{
  serveApi({'GET /api/library/files/items':{body:styledHome()}});
  renderLibrary();
  fireEvent.click(await findButton('Open beat Night Drive'),{ctrlKey:true});
  fireEvent.click(button('Open beat Low Tide'),{ctrlKey:true});
  fireEvent.contextMenu(button('Open beat Low Tide'));
  fireEvent.click(await screen.findByRole('menuitem',{name:/^Add to\.\.\./}));
  expect(thumbnail(screen.getByRole('menuitem',{name:/Summer Pack/}))).toBe(packStyle.template);
 });
});

describe('Library Home: select',()=>{
 it('selects cards with Ctrl+click and clears the selection with Escape',async()=>{
  const api=serveApi();
  renderLibrary();
  fireEvent.click(await findButton('Open pack Summer Pack'),{ctrlKey:true});
  fireEvent.click(button('Open beat Night Drive'),{ctrlKey:true});
  expect(selection()).toBe('2 selected');
  expect(card('Open pack Summer Pack')?.getAttribute('data-v2-selected')).toBe('true');
  expect(card('Open beat Night Drive')?.getAttribute('data-v2-selected')).toBe('true');
  expect(card('Open beat Low Tide')?.getAttribute('data-v2-selected')).toBeNull();
  fireEvent.click(button('Open beat Night Drive'),{ctrlKey:true});
  expect(selection()).toBe('1 selected');
  fireEvent.keyDown(document.body,{key:'Escape'});
  expect(selection()).toBeNull();
  expect(api.calls('GET','/api/library/files/pack-tracks/'+PACK_ID)).toHaveLength(0);
 });

 it('selects every card with Ctrl+A',async()=>{
  serveApi();
  renderLibrary();
  await findButton('Open pack Summer Pack');
  fireEvent.keyDown(document.body,{key:'a',ctrlKey:true});
  expect(selection()).toBe('3 selected');
 });
});

describe('Open pack: select',()=>{
 const row=(title:string)=>button('Play '+title).closest('li');
 const packSelection=()=>document.querySelector('.v2-pack-selected strong')?.textContent??null;
 const openSummerPack=async()=>{
  fireEvent.click(await findButton('Open pack Summer Pack'));
  await findButton('Play Track One');
 };
 const hiddenTracks=packTracks.map(track=>({...track,library_visible:false}));

 it('selects tracks with Ctrl+click, without playing, also the ones that are not on Home',async()=>{
  serveApi({['GET /api/library/files/pack-tracks/'+PACK_ID]:{body:{beats:hiddenTracks}}});
  const {onPlaybackChange}=renderLibrary();
  await openSummerPack();
  onPlaybackChange.mockClear();
  fireEvent.click(button('Play Track One'),{ctrlKey:true});
  expect(packSelection()).toBe('1');
  fireEvent.click(button('Play Track Two'),{shiftKey:true});
  expect(packSelection()).toBe('2');
  expect(row('Track One')?.getAttribute('data-v2-selected')).toBe('true');
  expect(row('Track Two')?.getAttribute('data-v2-selected')).toBe('true');
  expect(audio()?.getAttribute('src')??null).toBeNull();
  fireEvent.keyDown(button('Play Track Two'),{key:'Escape'});
  expect(packSelection()).toBeNull();
  fireEvent.keyDown(button('Play Track Two'),{key:'a',ctrlKey:true});
  expect(packSelection()).toBe('2');
 });

 it('plays on a plain click and clears the selection',async()=>{
  serveApi();
  renderLibrary();
  await openSummerPack();
  fireEvent.click(button('Play Track One'),{ctrlKey:true});
  fireEvent.click(button('Play Track Two'));
  expect(packSelection()).toBeNull();
  await waitFor(()=>expect(audio()?.getAttribute('src')).toBe(audioSource(202)));
 });

 it('never carries a selection between Home and a pack',async()=>{
  serveApi();
  renderLibrary();
  fireEvent.click(await findButton('Open beat Night Drive'),{ctrlKey:true});
  await openSummerPack();
  expect(packSelection()).toBeNull();
  fireEvent.click(button('Play Track One'),{ctrlKey:true});
  fireEvent.click(button('Back to Home'));
  await findButton('Open pack Summer Pack');
  expect(selection()).toBeNull();
  await openSummerPack();
  expect(packSelection()).toBeNull();
 });

 it('edits the selected tracks together and updates the open list',async()=>{
  const color='moss';
  let saved=false;
  const patch:Route=()=>{saved=true;return {body:{ok:true}};};
  const api=serveApi({
   ['GET /api/library/files/pack-tracks/'+PACK_ID]:()=>({body:{beats:hiddenTracks.map(track=>({...track,cover_style:saved?{color,template:null,showTitle:true}:null}))}}),
   ['PATCH /api/library/projects/beat/'+TRACK1_ID]:patch,
   ['PATCH /api/library/projects/beat/'+TRACK2_ID]:patch
  });
  renderLibrary();
  await openSummerPack();
  fireEvent.click(button('Play Track One'),{ctrlKey:true});
  fireEvent.click(button('Play Track Two'),{ctrlKey:true});
  fireEvent.contextMenu(button('Play Track Two'));
  const menu=await screen.findByRole('menu',{name:'Selected project actions'});
  expect(within(menu).getAllByRole('menuitem').map(item=>item.textContent)).toEqual(['Create pack','Add to...','Add to queue','Edit','Publish','Download','Delete']);
  fireEvent.click(within(menu).getByRole('menuitem',{name:'Edit'}));
  const dialog=await screen.findByRole('dialog',{name:'Edit'});
  expect(within(dialog).getByText('2 beats selected')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button',{name:'Moss'}));
  fireEvent.click(within(dialog).getByRole('button',{name:'Apply to 2 beats'}));
  await waitFor(()=>expect(screen.queryByRole('dialog',{name:'Edit'})).toBeNull());
  for(const id of [TRACK1_ID,TRACK2_ID]){
   const calls=api.calls('PATCH','/api/library/projects/beat/'+id);
   expect(calls).toHaveLength(1);
   expect(JSON.stringify(calls[0].body)).toContain(color);
  }
  expect(packSelection()).toBeNull();
  expect(trackOrder()).toEqual(['Play Track One','Play Track Two']);
  // The next Edit starts from what was just saved.
  fireEvent.keyDown(button('Play Track Two'),{key:'a',ctrlKey:true});
  fireEvent.contextMenu(button('Play Track One'));
  fireEvent.click(await screen.findByRole('menuitem',{name:'Edit'}));
  expect(within(await screen.findByRole('dialog',{name:'Edit'})).getByRole('button',{name:'Moss'}).getAttribute('aria-pressed')).toBe('true');
 });

 it('keeps the menu of one track for a right click outside the selection',async()=>{
  serveApi();
  renderLibrary();
  await openSummerPack();
  fireEvent.click(button('Play Track One'),{ctrlKey:true});
  fireEvent.contextMenu(button('Play Track Two'));
  expect(screen.queryByRole('menu',{name:'Selected project actions'})).toBeNull();
  expect(await screen.findByRole('menuitem',{name:/^Remove from pack/i})).toBeTruthy();
  expect(packSelection()).toBeNull();
 });

 it('starts a touch selection from the track menu and then taps toggle tracks',async()=>{
  serveApi();
  renderLibrary();
  await openSummerPack();
  const touch=(target:Element)=>{
   for(const type of ['pointerdown','pointerup'])fireEvent(target,new PointerEvent(type,{bubbles:true,cancelable:true,pointerId:1,pointerType:'touch',isPrimary:true,button:0}));
  };
  touch(button('Play Track One'));
  fireEvent.contextMenu(button('Play Track One'));
  fireEvent.click(await screen.findByRole('menuitem',{name:'Select'}));
  expect(packSelection()).toBe('1');
  touch(button('Play Track Two'));
  fireEvent.click(button('Play Track Two'),{detail:1});
  expect(packSelection()).toBe('2');
  touch(button('Play Track One'));
  fireEvent.click(button('Play Track One'),{detail:1});
  expect(packSelection()).toBe('1');
  expect(audio()?.getAttribute('src')??null).toBeNull();
 });
});
