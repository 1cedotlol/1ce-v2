// T208: a download on someone else's public profile. The browser saves the MP3
// straight from the server; nothing is put together in the page.
import React from 'react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import PublicProfileV2 from '../../src/public-profile-v2';
import {ProjectCoverCacheProviderV2} from '../../src/project-cover-v2';
import {ProjectFlagsProviderV2} from '../../src/project-flags-v2';
import {ProjectMergeDragProviderV2} from '../../src/project-merge-drag-v2';

const OWNER=7,KEY='k'.repeat(43);
const BEAT='22222222-2222-4222-8222-222222222222',PACK='11111111-1111-4111-8111-111111111111',SONG='33333333-3333-4333-8333-333333333333';
const FILES='/api/public/download/'+OWNER+'/';
const INSTAGRAM='Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22F76 Instagram 390.0.0.28.85';
const UNKNOWN_APP='Mozilla/5.0 (Linux; Android 15; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36';
const track=(id:string,title:string,audio_file_id:number)=>({id,owner_id:OWNER,title,audio_file_id,cover_file_id:null,stems_file_id:null});
const project=(kind:'beat'|'pack',id:string,title:string,tracks:ReturnType<typeof track>[],access?:string)=>({project:{id,owner_id:OWNER,kind,title,cover_file_id:null,tracks,...(access?{downloads:{access}}:{})}});

/** `access` is what the owner asks for on the beat, for a person who came through a link. */
function openProfile({agent,access}:{agent?:string;access?:'contact'}={}){
 const asked:string[]=[],opened:string[]=[];
 localStorage.clear();sessionStorage.clear();
 if(agent)vi.spyOn(navigator,'userAgent','get').mockReturnValue(agent);
 vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:https://app.test/file');
 vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(function(this:HTMLAnchorElement){opened.push(this.href);});
 vi.stubGlobal('fetch',vi.fn(async(input:unknown)=>{
  const url=new URL(String(input)),path=url.pathname;
  const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
  if(path==='/api/public/profile/'+OWNER)return json({profile:{id:OWNER,username:'owner',name:'Owner'},saves:[],catalog:[
   {id:BEAT,kind:'beat',owner_id:OWNER,title:'Night Drive',cover_file_id:null},{id:PACK,kind:'pack',owner_id:OWNER,title:'Summer Pack',cover_file_id:null}]});
  if(path==='/api/public/play/'+OWNER+'/beat/'+BEAT)return json(project('beat',BEAT,'Night Drive',[track(BEAT,'Night Drive',101)],access));
  if(path==='/api/public/play/'+OWNER+'/pack/'+PACK)return json(project('pack',PACK,'Summer Pack',[track(BEAT,'Night Drive',101),track(SONG,'Sunset',102)]));
  if(path==='/api/activity/contact')return json({key:KEY,expiresAt:'2027-12-25T00:00:00Z'},201);
  if(path.startsWith(FILES)){asked.push(url.href);return json({ok:true,files:1,bytes:8});}
  return json({},404);
 }));
 render(<MemoryRouter><ProjectCoverCacheProviderV2 viewerId={8}><ProjectFlagsProviderV2 viewerId={8}><ProjectMergeDragProviderV2 viewerId={8}>
  <PublicProfileV2 user={{id:8,username:'viewer'} as React.ComponentProps<typeof PublicProfileV2>['user']} profileId={String(OWNER)}
   onIdentityUpdated={vi.fn()} onBack={vi.fn()} onLogin={vi.fn()} onOpenProfile={vi.fn()}/>
 </ProjectMergeDragProviderV2></ProjectFlagsProviderV2></ProjectCoverCacheProviderV2></MemoryRouter>);
 return {asked,opened};
}
const download=async(title:string)=>{
 fireEvent.contextMenu((await screen.findAllByText(title))[0]);
 fireEvent.click(await screen.findByRole('menuitem',{name:'Download MP3'}));
};
const outside=()=>screen.findByRole('dialog',{name:'Open in your browser to download'});
const pathOf=(address:string)=>new URL(address).pathname;

afterEach(cleanup);

describe('Download on a public profile',()=>{
 it('asks the server first, then lets the browser save a beat',async()=>{
  const {asked,opened}=openProfile();
  await download('Night Drive');
  await waitFor(()=>expect(opened).toHaveLength(1));
  expect(pathOf(opened[0])).toBe(FILES+'beat/'+BEAT+'/'+BEAT);
  expect(asked).toEqual([opened[0]+'&check=1']);
  expect(URL.createObjectURL).not.toHaveBeenCalled();
 });

 it('saves one track of a pack through the pack',async()=>{
  const {opened}=openProfile();
  await download('Summer Pack');
  fireEvent.click(await screen.findByRole('button',{name:/Sunset/}));
  await waitFor(()=>expect(opened.map(pathOf)).toEqual([FILES+'pack/'+PACK+'/'+SONG]));
 });

 it('says inside Instagram that the page has to open in the real browser',async()=>{
  const {asked,opened}=openProfile({agent:INSTAGRAM});
  await download('Summer Pack');
  expect((await outside()).textContent).toContain('Instagram');
  expect(screen.queryByRole('menu')).toBeNull();
  expect(screen.queryByRole('dialog',{name:'Choose MP3 from pack'})).toBeNull();
  expect([asked,opened]).toEqual([[],[]]);
 });

 it('can still try in an app it does not know, and is not asked again after the form',async()=>{
  const {opened}=openProfile({agent:UNKNOWN_APP,access:'contact'});
  await download('Night Drive');
  await outside();
  fireEvent.click(screen.getByRole('button',{name:'Download here anyway'}));
  const form=await screen.findByRole('dialog',{name:'Name and e-mail to download'});
  fireEvent.change(screen.getByLabelText('Name'),{target:{value:'Nina'}});
  fireEvent.change(screen.getByLabelText('E-mail'),{target:{value:'nina@example.com'}});
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.submit(form);
  await waitFor(()=>expect(opened).toHaveLength(1));
  expect(new URL(opened[0]).searchParams.get('d')).toBe(KEY);
  expect(screen.queryByRole('dialog')).toBeNull();
 });
});
