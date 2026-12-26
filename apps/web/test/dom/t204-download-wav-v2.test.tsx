// T204: "Download WAV" in the owner's beat menu. The WAV master (T203) belongs
// to the owner only: visitors never see the item and shared links do not change.
import React from 'react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import LibraryItemsV2 from '../../src/library-items-v2';
import PublicProfileV2 from '../../src/public-profile-v2';
import BeatWaveToolsV2 from '../../src/beat-wave-tools-v2';
import {ProjectCoverCacheProviderV2} from '../../src/project-cover-v2';
import {ProjectFlagsProviderV2} from '../../src/project-flags-v2';
import {ProjectMergeDragProviderV2} from '../../src/project-merge-drag-v2';

const OWNER=7,VISITOR=8,MP3=101,WAV=901;
const BEAT_ID='22222222-2222-4222-8222-222222222222';
const row={id:BEAT_ID,title:'Night Drive',audio_file_id:MP3,cover_file_id:null,stems_file_id:null,pack_count:0,created_at:'2026-11-02T10:00:00Z'};
const FILES='/api/library/files/';

/** `listed` is the WAV in the Home list; `current` is the WAV in the beat's own read. */
function serveApi({listed,current,held}:{listed?:number|null;current?:number|null;held?:Promise<void>}={}){
 const calls:string[]=[];
 const json=(body:unknown)=>new Response(JSON.stringify(body),{headers:{'Content-Type':'application/json'}});
 vi.stubGlobal('fetch',vi.fn(async(input:unknown)=>{
  const {pathname}=new URL(String(input));
  calls.push(pathname);
  if(pathname===FILES+'items')return json({packs:[],beats:[{...row,...(listed===undefined?{}:{wav_file_id:listed})}]});
  if(pathname==='/api/public/mine')return json({saved:[],published:[]});
  if(pathname===FILES+'beat/'+BEAT_ID){await held;return json({beat:{...row,...(current===undefined?{}:{wav_file_id:current})}});}
  if(pathname===FILES+'audio/'+MP3)return new Response('mp3',{headers:{'Content-Type':'audio/mpeg'}});
  if(pathname===FILES+'audio/'+WAV)return new Response('wav',{headers:{'Content-Type':'audio/wav'}});
  if(pathname==='/api/public/profile/'+OWNER)return json({profile:{id:OWNER,username:'owner',name:'Owner'},
   catalog:[{id:BEAT_ID,kind:'beat',owner_id:OWNER,title:'Night Drive',cover_file_id:null,wav_file_id:WAV}],saves:[]});
  return new Response('{}',{status:404,headers:{'Content-Type':'application/json'}});
 }));
 const saved:string[]=[];
 vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:https://app.test/file');
 vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(function(this:HTMLAnchorElement){saved.push(this.download);});
 return {calls,saved};
}
const page=(viewer:number,children:React.ReactNode)=>render(<MemoryRouter>
 <ProjectCoverCacheProviderV2 viewerId={viewer}><ProjectFlagsProviderV2 viewerId={viewer}><ProjectMergeDragProviderV2 viewerId={viewer}>
  {children}
 </ProjectMergeDragProviderV2></ProjectFlagsProviderV2></ProjectCoverCacheProviderV2>
</MemoryRouter>);
const home=()=>page(OWNER,<LibraryItemsV2 userId={OWNER} viewerName="Owner" onUpload={vi.fn()} onPlayerVisibility={vi.fn()}
 onPlaybackChange={vi.fn()} onHomePackVisibility={vi.fn()} onProfilePackVisibility={vi.fn()}/>);
const profile=(viewer:number)=>page(viewer,<PublicProfileV2 user={{id:viewer,username:'viewer'} as React.ComponentProps<typeof PublicProfileV2>['user']} profileId={String(OWNER)}
 onIdentityUpdated={vi.fn()} onBack={vi.fn()} onLogin={vi.fn()} onOpenProfile={vi.fn()}/>);
const openMenu=async(find:()=>Promise<HTMLElement>)=>{fireEvent.contextMenu(await find());await screen.findByRole('menu',{name:'Actions for Night Drive'});};
const homeBeat=()=>screen.findByRole('button',{name:'Open beat Night Drive'});
const profileBeat=async()=>(await screen.findAllByText('Night Drive'))[0];
const item=(name:string)=>screen.queryByRole('menuitem',{name});

afterEach(cleanup);

describe('Download WAV',()=>{
 it('is in the menu at once and saves the WAV, while Download MP3 still saves the MP3',async()=>{
  let answer=()=>{};
  const {calls,saved}=serveApi({listed:WAV,current:WAV,held:new Promise<void>(resolve=>{answer=resolve;})});
  home();
  await openMenu(homeBeat);
  // The beat's own read has not answered yet: the item must not appear late.
  expect(item('Checking stems…')).toBeTruthy();
  expect(item('Download WAV')).toBeTruthy();
  await act(async()=>answer());
  fireEvent.click(screen.getByRole('menuitem',{name:'Download WAV'}));
  await waitFor(()=>expect(saved).toEqual(['Night Drive.wav']));
  expect(calls).toContain(FILES+'audio/'+WAV);
  expect(calls).not.toContain(FILES+'audio/'+MP3);
  expect(screen.queryByRole('menu')).toBeNull();
  await openMenu(homeBeat);
  fireEvent.click(screen.getByRole('menuitem',{name:'Download MP3'}));
  await waitFor(()=>expect(saved).toEqual(['Night Drive.wav','Night Drive.mp3']));
 });

 it.each([['the API does not send the field yet',undefined],['the beat has no WAV',null]])('is hidden when %s',async(_,wav)=>{
  serveApi({listed:wav,current:wav});
  home();
  await openMenu(homeBeat);
  expect(await screen.findByRole('menuitem',{name:'Upload Stems'})).toBeTruthy();
  expect(item('Download MP3')).toBeTruthy();
  expect(item('Download WAV')).toBeNull();
 });

 it('follows the current files when the list is old',async()=>{
  serveApi({listed:WAV,current:null});
  home();
  await openMenu(homeBeat);
  await waitFor(()=>expect(item('Download WAV')).toBeNull());
  cleanup();
  serveApi({listed:null,current:WAV});
  home();
  await openMenu(homeBeat);
  expect(await screen.findByRole('menuitem',{name:'Download WAV'})).toBeTruthy();
 });

 it('saves the WAV from the owner\'s own profile',async()=>{
  const {saved}=serveApi({current:WAV});
  profile(OWNER);
  await openMenu(profileBeat);
  fireEvent.click(await screen.findByRole('menuitem',{name:'Download WAV'}));
  await waitFor(()=>expect(saved).toEqual(['Night Drive.wav']));
 });

 it('never shows to a visitor, even if the file id leaked into the answer',async()=>{
  const {calls}=serveApi({current:WAV});
  profile(VISITOR);
  await openMenu(profileBeat);
  expect(item('Download MP3')).toBeTruthy();
  expect(item('Download WAV')).toBeNull();
  expect(calls).not.toContain(FILES+'beat/'+BEAT_ID);
 });
});

describe('Trim confirmation',()=>{
 const line=/The WAV of this beat is also removed from 1CE/;
 const tools=(owner=true)=>render(<BeatWaveToolsV2 beat={{id:BEAT_ID,title:'Night Drive',owner_id:OWNER,audio_file_id:MP3}} trackKey="7:101" owner={owner} viewerId={OWNER}
  bars={[.5]} elapsed={0} duration={60} audioRef={{current:null}} loop={{key:'7:101',start:10,end:20,on:true}} onLoop={vi.fn()} onReplaced={vi.fn()}/>);

 it('says that the WAV goes too, only when the beat has one',async()=>{
  const {calls}=serveApi({current:WAV});
  tools();
  fireEvent.click(screen.getByRole('button',{name:'Trim'}));
  expect(await screen.findByText(line)).toBeTruthy();
  expect(calls.filter(path=>path===FILES+'beat/'+BEAT_ID)).toHaveLength(1);
  cleanup();
  const none=serveApi({current:null});
  tools();
  fireEvent.click(screen.getByRole('button',{name:'Trim'}));
  await waitFor(()=>expect(none.calls).toContain(FILES+'beat/'+BEAT_ID));
  await act(async()=>{});
  expect(screen.getByRole('alertdialog',{name:'Trim audio'}).textContent).toMatch(/can't be undone\.$|can't be undone\.Trim/);
  expect(screen.queryByText(line)).toBeNull();
 });

 it('does not read the files of a beat that is not yours',async()=>{
  const {calls}=serveApi({current:WAV});
  tools(false);
  await act(async()=>{});
  expect(screen.queryByRole('button',{name:'Trim'})).toBeNull();
  expect(calls).not.toContain(FILES+'beat/'+BEAT_ID);
 });
});
