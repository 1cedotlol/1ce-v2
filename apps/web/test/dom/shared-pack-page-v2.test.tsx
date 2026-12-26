// T162: a shared-link listener gets the next track from memory as well. The
// real page runs in happy-dom; a fetch stub answers the token-scoped routes.
import React from 'react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import SharedPackPageV2 from '../../src/shared-pack-page-v2';
import type {PlayableProjectV2} from '../../src/playable-manifest-v2';

const TOKEN='a'.repeat(43);
const OWNER=7;
const manifest:PlayableProjectV2={id:'11111111-1111-4111-8111-111111111111',owner_id:OWNER,kind:'pack',title:'Summer Pack',cover_file_id:null,tracks:[
 {id:'44444444-4444-4444-8444-444444444444',owner_id:OWNER,title:'Track One',audio_file_id:201,cover_file_id:null,stems_file_id:null},
 {id:'55555555-5555-4555-8555-555555555555',owner_id:OWNER,title:'Track Two',audio_file_id:202,cover_file_id:null,stems_file_id:null}
]};
const sharedAudio=(fileId:number)=>'https://api.test/api/public/shared/'+TOKEN+'/audio/'+fileId;
const audio=()=>document.body.querySelector('audio');

afterEach(cleanup);

describe('Shared pack page: listening report',()=>{
 it('tells the owner how long each track really played, not the position',async()=>{
  const fetch=vi.fn(async(_input:RequestInfo,_init?:RequestInit)=>new Response('{"ok":true}',{status:200}));
  vi.stubGlobal('fetch',fetch);
  let now=0;
  vi.spyOn(performance,'now').mockImplementation(()=>now);
  render(<SharedPackPageV2 token={TOKEN} manifest={manifest}/>);
  fireEvent.click(screen.getByRole('button',{name:'Play Track One'}));
  await waitFor(()=>expect(audio()?.getAttribute('src')).toBe(sharedAudio(201)));
  const player=audio()!;
  await waitFor(()=>expect(player.paused).toBe(false));
  Object.defineProperty(player,'duration',{configurable:true,value:120});
  const run=(from:number,to:number)=>{for(let at=from;at<=to;at++){player.currentTime=at;now+=1000;fireEvent.timeUpdate(player);}};
  run(0,6);
  fireEvent.seeking(player);run(100,104);
  const dock=within(screen.getByLabelText('Audio player'));
  fireEvent.click(dock.getByRole('button',{name:'Next'}));
  await waitFor(()=>expect(audio()?.getAttribute('src')).toBe(sharedAudio(202)));
  run(0,3);
  fireEvent.click(dock.getByRole('button',{name:'Pause'}));
  const reports=()=>fetch.mock.calls.filter(([input])=>String(input)==='https://api.test/api/public/shared/'+TOKEN+'/listens').map(([,init])=>JSON.parse(String(init?.body)).items);
  await waitFor(()=>expect(reports()).toHaveLength(2));
  expect(reports().map(items=>items.map((item:{beatId:string;listened:number;heard:number})=>[item.beatId,item.listened,item.heard]))).toEqual([[[manifest.tracks[0].id,10,10]],[[manifest.tracks[1].id,3,3]]]);
  expect(fetch.mock.calls.some(([input])=>String(input).endsWith('/play'))).toBe(false);
 });
});

describe('Shared pack page: downloads',()=>{
 const [ONE,TWO]=manifest.tracks.map(track=>track.id),PAGE='https://app.test/shared/'+TOKEN;
 const INSTAGRAM='Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22F76 Instagram 390.0.0.28.85';
 const WEBVIEW='Mozilla/5.0 (Linux; Android 15; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36';
 const button=(name:string)=>screen.getByRole('button',{name});
 /** Renders the page in the given browser; returns the requests and the addresses that were opened. */
 function open(agent:string|null,answer=()=>new Response('{"ok":true,"files":2,"bytes":16}'),downloadable?:ReadonlySet<string>){
  vi.stubGlobal('location',new URL(PAGE));
  if(agent)vi.spyOn(navigator,'userAgent','get').mockReturnValue(agent);
  const opened:string[]=[],checks:string[]=[];
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(function(this:HTMLAnchorElement){opened.push(new URL(this.href).pathname);});
  vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo)=>{
   const url=new URL(String(input));
   if(!url.pathname.includes('/download'))return new Response('{}',{status:404});
   checks.push(url.pathname+' '+url.searchParams.get('check'));
   return answer();
  }));
  render(<SharedPackPageV2 token={TOKEN} manifest={manifest} downloadable={downloadable}/>);
  return {opened,checks};
 }
 const shared='/api/public/shared/'+TOKEN+'/download';

 it('opens the address of the server for one track and for the pack',async()=>{
  const {opened,checks}=open(null);
  fireEvent.click(button('Download Track Two'));
  await waitFor(()=>expect(opened).toEqual([shared+'/'+TWO]));
  await waitFor(()=>expect(button('Download all').hasAttribute('disabled')).toBe(false));
  fireEvent.click(button('Download all'));
  await waitFor(()=>expect(opened).toEqual([shared+'/'+TWO,shared]));
  expect(checks).toEqual([shared+'/'+TWO+' 1',shared+' 1']);
 });

 it('sends the only track that is allowed as it is, not in a ZIP',async()=>{
  const {opened}=open(null,undefined,new Set([ONE]));
  expect(screen.queryByRole('button',{name:'Download Track Two'})).toBeNull();
  fireEvent.click(button('Download'));
  await waitFor(()=>expect(opened).toEqual([shared+'/'+ONE]));
 });

 it('shows what the server says and does not leave the page',async()=>{
  const {opened}=open(null,()=>new Response('{"error":"Too many downloads. Try again later."}',{status:429}));
  fireEvent.click(button('Download all'));
  expect((await screen.findByRole('alert')).textContent).toBe('Too many downloads. Try again later.');
  expect(opened).toEqual([]);
  expect(button('Download all').hasAttribute('disabled')).toBe(false);
 });

 it('says to open the browser inside Instagram instead of failing in silence',async()=>{
  const {opened,checks}=open(INSTAGRAM);
  const writeText=vi.fn(async()=>{throw Error('blocked');});
  vi.stubGlobal('navigator',Object.create(navigator,{clipboard:{value:{writeText}},userAgent:{value:INSTAGRAM}}));
  fireEvent.click(button('Download all'));
  const asked=within(screen.getByRole('dialog',{name:'Open in your browser to download'}));
  expect(asked.getByText(/^Instagram opened this page in its own browser/)).toBeTruthy();
  expect(asked.getByRole('link',{name:'Open in browser'}).getAttribute('href')).toBe('instagram://extbrowser/?url='+encodeURIComponent(PAGE));
  expect(asked.queryByRole('button',{name:'Download here anyway'})).toBeNull();
  fireEvent.click(asked.getByRole('button',{name:'Copy link'}));
  expect(((await asked.findByLabelText('Copy this link')) as HTMLInputElement).value).toBe(PAGE);
  expect(writeText).toHaveBeenCalledWith(PAGE);
  fireEvent.click(asked.getByRole('button',{name:'Not now'}));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect([opened,checks]).toEqual([[],[]]);
 });

 it('still lets an app it does not know try the download',async()=>{
  const {opened}=open(WEBVIEW);
  fireEvent.click(button('Download Track One'));
  const asked=within(screen.getByRole('dialog',{name:'Open in your browser to download'}));
  expect(asked.queryByRole('link')).toBeNull();
  fireEvent.click(asked.getByRole('button',{name:'Download here anyway'}));
  await waitFor(()=>expect(opened).toEqual([shared+'/'+ONE]));
  expect(screen.queryByRole('dialog')).toBeNull();
 });
});

describe('Shared pack page: next track preload',()=>{
 it('downloads the next track near the end of the current one and plays it from memory',async()=>{
  const fetch=vi.fn(async(input:RequestInfo)=>String(input)===sharedAudio(202)
   ?new Response(new Uint8Array(64),{status:200,headers:{'Content-Type':'audio/mpeg','Content-Length':'64'}})
   :new Response(JSON.stringify({error:'Not found'}),{status:404,headers:{'Content-Type':'application/json'}}));
  vi.stubGlobal('fetch',fetch);
  const copy='blob:https://app.test/shared-two';
  vi.spyOn(URL,'createObjectURL').mockReturnValue(copy);
  render(<SharedPackPageV2 token={TOKEN} manifest={manifest}/>);
  fireEvent.click(screen.getByRole('button',{name:'Play Track One'}));
  await waitFor(()=>expect(audio()?.getAttribute('src')).toBe(sharedAudio(201)));
  const player=audio()!;
  Object.defineProperty(player,'duration',{configurable:true,value:120});
  player.currentTime=100;
  fireEvent.timeUpdate(player);
  await waitFor(()=>expect(URL.createObjectURL).toHaveBeenCalledTimes(1));
  expect(fetch.mock.calls.filter(([input])=>String(input)===sharedAudio(202))).toHaveLength(1);
  fireEvent.click(within(screen.getByLabelText('Audio player')).getByRole('button',{name:'Next'}));
  await waitFor(()=>expect(audio()?.getAttribute('src')).toBe(copy));
 });
});
