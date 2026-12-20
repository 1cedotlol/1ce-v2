// T167: songs with vocals in the private Library. The real component runs in
// happy-dom and a fetch stub answers the API, so these tests check only what
// the user sees and what the API receives.
import React from 'react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import LibraryItemsV2 from '../../src/library-items-v2';
import {ProjectCoverCacheProviderV2} from '../../src/project-cover-v2';
import {ProjectFlagsProviderV2} from '../../src/project-flags-v2';
import {ProjectMergeDragProviderV2} from '../../src/project-merge-drag-v2';

const OWNER=7;
const BEAT_ID='22222222-2222-4222-8222-222222222222';
const BEAT2_ID='33333333-3333-4333-8333-333333333333';
const SONG_ID='66666666-6666-4666-8666-666666666666';
const NEW_SONG_ID='77777777-7777-4777-8777-777777777777';
const SONG='Night Drive (feat. Ana)';

type Row=Record<string,unknown>;
const beatRow=(id:string,title:string,audio:number,extra:Row={})=>({id,title,audio_file_id:audio,cover_file_id:null,pack_count:0,
 created_at:'2026-11-02T10:00:00Z',track_type:'beat',base_beat_id:null,artist_name:null,base_beat_title:null,base_beat_in_trash:false,song_count:0,...extra});
const songRow=(extra:Row={})=>beatRow(SONG_ID,SONG,103,{track_type:'song',base_beat_id:BEAT_ID,artist_name:'Ana',base_beat_title:'Night Drive',...extra});
const homeBody=(song:Row|null=songRow())=>({packs:[],beats:[
 beatRow(BEAT_ID,'Night Drive',101,{song_count:song?1:0}),
 beatRow(BEAT2_ID,'Low Tide',102),
 ...(song?[song]:[])
]});

type Reply={status?:number;body?:unknown};
type ApiCall={method:string;url:URL;init:RequestInit;body:unknown};
type Route=Reply|((call:ApiCall)=>Reply|Promise<Reply>);

/** Answers fetch like the API would. Unknown routes (waveforms, covers, stems) get 404. */
function serveApi(overrides:Record<string,Route>={}){
 const routes:Record<string,Route>={
  'GET /api/library/files/items':{body:homeBody()},
  'GET /api/public/mine':{body:{saved:[],published:[]}},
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

function renderLibrary(){
 render(<MemoryRouter>
  <ProjectCoverCacheProviderV2 viewerId={OWNER}><ProjectFlagsProviderV2 viewerId={OWNER}><ProjectMergeDragProviderV2 viewerId={OWNER}>
   <LibraryItemsV2 userId={OWNER} viewerName="Test Owner" onUpload={vi.fn()} onPlayerVisibility={vi.fn()} onPlaybackChange={vi.fn()}
    onHomePackVisibility={vi.fn()} onProfilePackVisibility={vi.fn()}/>
  </ProjectMergeDragProviderV2></ProjectFlagsProviderV2></ProjectCoverCacheProviderV2>
 </MemoryRouter>);
}

const button=(name:string)=>screen.getByRole('button',{name});
const findButton=(name:string)=>screen.findByRole('button',{name});
const card=(name:string)=>button('Open beat '+name).closest('article')!;
const filterChip=(name:string)=>within(screen.getByRole('group',{name:'Show'})).getByRole('button',{name});
const openMenu=async(name:string)=>{
 fireEvent.contextMenu(card(name));
 return within(await screen.findByRole('menu',{name:'Actions for '+name}));
};
const chooseAction=async(name:string,action:string)=>fireEvent.click((await openMenu(name)).getByRole('menuitem',{name:action}));
const openDialog=async(name:string)=>within(await screen.findByRole('dialog',{name}));
const dialogClosed=(name:string)=>waitFor(()=>expect(screen.queryByRole('dialog',{name})).toBeNull());
const patches=(api:ReturnType<typeof serveApi>,id:string)=>api.calls('PATCH','/api/library/projects/beat/'+id).map(call=>call.body);
const pickFile=(input:HTMLElement,file:File)=>fireEvent.change(input,{target:{files:[file]}});

afterEach(cleanup);

describe('T167 songs with vocals: Home',()=>{
 it('marks a song with a badge and its beat, and filters Home by type',async()=>{
  serveApi();
  renderLibrary();
  await findButton('Open beat '+SONG);
  expect(within(card(SONG)).getByTitle('Song with vocals').textContent).toBe('Song');
  expect(within(card(SONG)).getByText('on Night Drive')).toBeTruthy();
  expect(within(card('Night Drive')).queryByTitle('Song with vocals')).toBeNull();
  expect(filterChip('All').getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(filterChip('Songs'));
  expect(filterChip('Songs').getAttribute('aria-pressed')).toBe('true');
  expect(screen.queryByRole('button',{name:'Open beat Night Drive'})).toBeNull();
  expect(button('Open beat '+SONG)).toBeTruthy();
  fireEvent.click(filterChip('Beats'));
  expect(screen.queryByRole('button',{name:'Open beat '+SONG})).toBeNull();
  expect(button('Open beat Night Drive')).toBeTruthy();
  expect(button('Open beat Low Tide')).toBeTruthy();
  fireEvent.click(filterChip('All'));
  expect(button('Open beat '+SONG)).toBeTruthy();
 });

 it('hides the type filter while Home has no songs',async()=>{
  serveApi({'GET /api/library/files/items':{body:homeBody(null)}});
  renderLibrary();
  await findButton('Open beat Night Drive');
  expect(screen.queryByRole('group',{name:'Show'})).toBeNull();
 });

 it('says when the beat of a song is in Trash',async()=>{
  serveApi({'GET /api/library/files/items':{body:{packs:[],beats:[beatRow(BEAT2_ID,'Low Tide',102),songRow({base_beat_in_trash:true})]}}});
  renderLibrary();
  fireEvent.click(await findButton('Open beat '+SONG));
  const page=await openDialog(SONG);
  expect(page.getByText('Beat is in Trash')).toBeTruthy();
  expect(page.queryByRole('button',{name:'Beat: Night Drive'})).toBeNull();
  expect(screen.queryByText('on Night Drive')).toBeNull();
 });
});

describe('T167 songs with vocals: actions',()=>{
 it('offers song actions on a beat and beat actions on a song',async()=>{
  serveApi();
  renderLibrary();
  await findButton('Open beat '+SONG);
  const beatMenu=await openMenu('Night Drive');
  expect(beatMenu.getByRole('menuitem',{name:'Add song with vocals'})).toBeTruthy();
  expect(beatMenu.getByRole('menuitem',{name:'Mark as song with vocals…'})).toBeTruthy();
  expect(beatMenu.queryByRole('menuitem',{name:'Change beat…'})).toBeNull();
  const songMenu=await openMenu(SONG);
  expect(songMenu.getByRole('menuitem',{name:'Change beat…'})).toBeTruthy();
  expect(songMenu.getByRole('menuitem',{name:'Mark as beat'})).toBeTruthy();
  expect(songMenu.queryByRole('menuitem',{name:'Add song with vocals'})).toBeNull();
 });

 it('marks a beat as a song on another beat with an artist',async()=>{
  const api=serveApi({['PATCH /api/library/projects/beat/'+BEAT2_ID]:{body:{id:BEAT2_ID}}});
  renderLibrary();
  await findButton('Open beat Low Tide');
  await chooseAction('Low Tide','Mark as song with vocals…');
  const dialog=await openDialog('Mark as song with vocals');
  const select=dialog.getByRole('combobox',{name:'Beat'}) as HTMLSelectElement;
  // Only beats are offered: never the item itself or a song.
  expect(Array.from(select.options,option=>option.textContent)).toEqual(['No beat linked','Night Drive']);
  fireEvent.change(select,{target:{value:BEAT_ID}});
  fireEvent.change(dialog.getByRole('textbox',{name:'Artist'}),{target:{value:' Ana '}});
  fireEvent.click(dialog.getByRole('button',{name:'Save'}));
  await dialogClosed('Mark as song with vocals');
  expect(patches(api,BEAT2_ID)).toEqual([{trackType:'song',baseBeatId:BEAT_ID,artistName:'Ana'}]);
  await waitFor(()=>expect(api.calls('GET','/api/library/files/items')).toHaveLength(2));
 });

 it('keeps the dialog open with the server message when the beat has songs',async()=>{
  const message='Songs with vocals are linked to this beat. Link them to another beat first';
  serveApi({['PATCH /api/library/projects/beat/'+BEAT_ID]:{status:409,body:{code:'beat_has_songs',error:message}}});
  renderLibrary();
  await findButton('Open beat Night Drive');
  await chooseAction('Night Drive','Mark as song with vocals…');
  const dialog=await openDialog('Mark as song with vocals');
  fireEvent.click(dialog.getByRole('button',{name:'Save'}));
  expect((await dialog.findByRole('alert')).textContent).toBe(message);
 });

 it('changes the beat of a song and sends only what changed',async()=>{
  const api=serveApi({['PATCH /api/library/projects/beat/'+SONG_ID]:{body:{id:SONG_ID}}});
  renderLibrary();
  await findButton('Open beat '+SONG);
  await chooseAction(SONG,'Change beat…');
  let dialog=await openDialog('Change beat');
  const select=dialog.getByRole('combobox',{name:'Beat'}) as HTMLSelectElement;
  expect(select.value).toBe(BEAT_ID);
  expect((dialog.getByRole('textbox',{name:'Artist'}) as HTMLInputElement).value).toBe('Ana');
  fireEvent.change(select,{target:{value:BEAT2_ID}});
  fireEvent.click(dialog.getByRole('button',{name:'Save'}));
  await dialogClosed('Change beat');
  expect(patches(api,SONG_ID)).toEqual([{baseBeatId:BEAT2_ID}]);
  // Saving without a change sends nothing.
  await chooseAction(SONG,'Change beat…');
  dialog=await openDialog('Change beat');
  fireEvent.click(dialog.getByRole('button',{name:'Save'}));
  await dialogClosed('Change beat');
  expect(patches(api,SONG_ID)).toHaveLength(1);
 });

 it('marks a song as a beat again',async()=>{
  const api=serveApi({['PATCH /api/library/projects/beat/'+SONG_ID]:{body:{id:SONG_ID}}});
  renderLibrary();
  await findButton('Open beat '+SONG);
  await chooseAction(SONG,'Mark as beat');
  const dialog=await openDialog('Mark as beat');
  expect(dialog.getByText('This song becomes a regular beat again. Its beat link and artist are removed.')).toBeTruthy();
  fireEvent.click(dialog.getByRole('button',{name:'Mark as beat'}));
  await dialogClosed('Mark as beat');
  expect(patches(api,SONG_ID)).toEqual([{trackType:'beat'}]);
 });

 it('adds a song with vocals on a beat',async()=>{
  const api=serveApi({
   'POST /api/library/files/init':{body:{id:301,reused:true}},
   'POST /api/library/files/beats':{status:201,body:{id:NEW_SONG_ID,trackType:'song'}}
  });
  renderLibrary();
  await findButton('Open beat Night Drive');
  await chooseAction('Night Drive','Add song with vocals');
  const dialog=await openDialog('Add song with vocals');
  expect(dialog.getByText('On Night Drive')).toBeTruthy();
  const add=dialog.getByRole('button',{name:'Add song'}) as HTMLButtonElement;
  expect(add.disabled).toBe(true);
  pickFile(dialog.getByLabelText('Audio file'),new File(['vocals'],'take 1.mp3',{type:'audio/mpeg'}));
  const title=dialog.getByRole('textbox',{name:'Song title'}) as HTMLInputElement;
  expect(title.placeholder).toBe('take 1');
  fireEvent.change(dialog.getByRole('textbox',{name:'Artist'}),{target:{value:'Ana'}});
  expect(title.placeholder).toBe(SONG);
  fireEvent.click(add);
  await dialogClosed('Add song with vocals');
  expect(api.calls('POST','/api/library/files/init')[0].body).toEqual({kind:'audio',name:'take 1.mp3',contentType:'audio/mpeg',size:6,sha256:expect.stringMatching(/^[0-9a-f]{64}$/)});
  expect(api.calls('POST','/api/library/files/beats').map(call=>call.body)).toEqual([{title:SONG,audioFileId:301,trackType:'song',baseBeatId:BEAT_ID,artistName:'Ana'}]);
 });

 it('says when the audio is already a song on this beat',async()=>{
  serveApi({
   'POST /api/library/files/init':{body:{id:303,reused:true}},
   'POST /api/library/files/beats':{body:{id:SONG_ID,reused:true,trackType:'song'}}
  });
  renderLibrary();
  await findButton('Open beat Night Drive');
  await chooseAction('Night Drive','Add song with vocals');
  const dialog=await openDialog('Add song with vocals');
  pickFile(dialog.getByLabelText('Audio file'),new File(['vocals'],'take 1.mp3',{type:'audio/mpeg'}));
  fireEvent.click(dialog.getByRole('button',{name:'Add song'}));
  expect(await dialog.findByText('This song is already on this beat.')).toBeTruthy();
 });

 it('uploads stems for a song as the song’s own stems',async()=>{
  const attach='/api/library/projects/beat/'+SONG_ID+'/stems-attach';
  const api=serveApi({
   ['GET /api/library/files/beat/'+SONG_ID]:{body:{beat:{id:SONG_ID,title:SONG,audio_file_id:103,stems_file_id:null}}},
   'POST /api/library/files/init':{body:{id:401,reused:true}},
   ['POST '+attach]:{body:{id:SONG_ID}}
  });
  renderLibrary();
  await findButton('Open beat '+SONG);
  fireEvent.click(await (await openMenu(SONG)).findByRole('menuitem',{name:'Upload Stems'}));
  const dialog=await openDialog('Upload Stems');
  expect(dialog.getByText('These are the song\'s own stems. The beat\'s stems stay on the beat.')).toBeTruthy();
  pickFile(dialog.getByLabelText('Stems ZIP'),new File(['zip'],'vocals.zip',{type:'application/zip'}));
  fireEvent.click(dialog.getByRole('button',{name:'Upload Stems'}));
  await waitFor(()=>expect(api.calls('POST',attach)).toHaveLength(1));
  expect(api.calls('POST',attach)[0].body).toEqual({stemsFileId:401,expectedTrackType:'song'});
 });
});

describe('T167 songs with vocals: pages',()=>{
 it('links a song page to its beat and lists the songs on the beat page',async()=>{
  const songs='/api/library/beats/'+BEAT_ID+'/songs';
  const api=serveApi({['GET '+songs]:{body:{beatId:BEAT_ID,songs:[{id:SONG_ID,title:SONG,artist_name:'Ana',audio_file_id:103,cover_file_id:null,cover_style:null,created_at:'2026-11-04T10:00:00Z'}]}}});
  // Reduced motion skips the cover slide between pages: happy-dom reports a
  // canceled animation as an unhandled rejection, browsers do not.
  const media=window.matchMedia.bind(window);
  vi.spyOn(window,'matchMedia').mockImplementation(query=>{
   const list=media(query);
   if(query.includes('prefers-reduced-motion'))Object.defineProperty(list,'matches',{value:true});
   return list;
  });
  renderLibrary();
  fireEvent.click(await findButton('Open beat '+SONG));
  const songPage=await openDialog(SONG);
  expect(songPage.getByText('Song with vocals')).toBeTruthy();
  expect(songPage.getByRole('button',{name:'Beat stems are on the beat page'})).toBeTruthy();
  fireEvent.click(songPage.getByRole('button',{name:'Beat: Night Drive'}));
  await openDialog('Night Drive');
  const list=within(await screen.findByRole('region',{name:'Songs on this beat'}));
  expect(api.calls('GET',songs)).toHaveLength(1);
  expect(api.calls('GET','/api/library/beats/'+SONG_ID+'/songs')).toHaveLength(0);
  expect(list.getByText('Ana')).toBeTruthy();
  fireEvent.click(list.getByRole('button',{name:'Play '+SONG}));
  await list.findByRole('button',{name:'Pause '+SONG});
  expect(document.body.querySelector('audio')?.getAttribute('src')).toBe('https://api.test/api/public/audio/'+OWNER+'/103');
  fireEvent.click(list.getByRole('button',{name:'Open song '+SONG}));
  expect(await screen.findByRole('dialog',{name:SONG})).toBeTruthy();
 });
});
