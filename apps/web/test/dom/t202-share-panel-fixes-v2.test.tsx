// T202: three faults found while testing share links: Copy made two links, the
// Activity totals stayed as they were when the window opened, and a tall
// right-click menu passed the bottom of the screen.
import React from 'react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import SharePanelV2 from '../../src/share-panel-v2';
import LibraryItemsV2 from '../../src/library-items-v2';
import {ProjectCoverCacheProviderV2} from '../../src/project-cover-v2';
import {ProjectFlagsProviderV2} from '../../src/project-flags-v2';
import {ProjectMergeDragProviderV2} from '../../src/project-merge-drag-v2';

const PACK='11111111-1111-4111-8111-111111111111',ONE='22222222-2222-4222-8222-222222222222',TWO='33333333-3333-4333-8333-333333333333';
type Answer={status?:number;body:unknown};
/** `answer` gives a reply for "METHOD /path", or nothing for 404. */
function serve(answer:(route:string)=>Answer|undefined){
 const routes:string[]=[];
 vi.stubGlobal('fetch',vi.fn(async(input:unknown,init:RequestInit={})=>{
  const route=(init.method??'GET').toUpperCase()+' '+new URL(String(input)).pathname;
  routes.push(route);
  const {status=200,body}=answer(route)??{status:404,body:{error:'Not found'}};
  return new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
 }));
 return (route:string)=>routes.filter(item=>item===route).length;
}
beforeEach(()=>{localStorage.clear();sessionStorage.clear()});
afterEach(cleanup);

describe('Share window',()=>{
 const ROOT='/api/sharing/pack/'+PACK,LINK='POST /api/public/share/pack/'+PACK;
 const settings={active:true,hasPassword:false,downloads:'all',comments:false,notify:false};
 let stats={plays:1,listeners:1,downloads:0,opens:2},shared:Answer[]=[];
 const serveShare=()=>serve(route=>route==='GET '+ROOT?{body:{settings,tracks:[],people:[],stats}}
  :route==='PATCH '+ROOT?{body:{settings:{...settings,comments:true},tracks:[],people:[],stats}}
  :route.startsWith('GET '+ROOT+'/')?{body:{items:[]}}
  :route===LINK?shared.shift():undefined);
 const open=async()=>{
  render(<SharePanelV2 project={{kind:'pack',id:PACK,title:'Summer Pack'}} onClose={()=>{}} onChanged={()=>{}}/>);
  await screen.findByRole('switch',{name:'Link active'});
 };
 const copyButton=()=>screen.getAllByRole('button').find(item=>/^(Copy|Creating|Copied)/.test(item.textContent??''))!;
 const written=()=>vi.mocked(navigator.clipboard.writeText).mock.calls.map(([value])=>value);
 beforeEach(()=>{
  stats={plays:1,listeners:1,downloads:0,opens:2};
  shared=['first','second'].map(name=>({body:{token:name.padEnd(43,'x')}}));
  vi.spyOn(navigator.clipboard,'writeText').mockResolvedValue();
 });

 it('creates one link on the first Copy and copies the same link again after that',async()=>{
  const count=serveShare();
  await open();
  fireEvent.click(copyButton());
  await waitFor(()=>expect(written()).toHaveLength(1));
  await waitFor(()=>expect((copyButton() as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(copyButton());
  await waitFor(()=>expect(written()).toHaveLength(2));
  expect(count(LINK)).toBe(1);
  expect(written()[0]).toMatch(/\/shared\/firstx+$/);
  expect(written()[1]).toBe(written()[0]);
 });

 it('says that the link could not be created without trying a second time',async()=>{
  shared.unshift({status:500,body:{error:'Unable to create link'}});
  const count=serveShare();
  await open();
  fireEvent.click(copyButton());
  await screen.findByRole('alert');
  expect(count(LINK)).toBe(1);
  expect(written()).toEqual([]);
 });

 it('reads the totals again each time Activity opens and keeps the settings',async()=>{
  serveShare();
  await open();
  fireEvent.click(screen.getByRole('switch',{name:/comments/i}));
  await waitFor(()=>expect(screen.getByRole('switch',{name:/comments/i}).getAttribute('aria-checked')).toBe('true'));
  const total=(name:string)=>screen.getAllByText(new RegExp('^'+name+'$','i'))[0].parentElement!.textContent;
  stats={plays:41,listeners:32,downloads:23,opens:54};
  fireEvent.click(screen.getByRole('tab',{name:/Activity/}));
  await waitFor(()=>expect(total('plays')).toContain('41'));
  expect(total('listeners')).toContain('32');expect(total('downloads')).toContain('23');expect(total('opens')).toContain('54');
  fireEvent.click(screen.getByRole('tab',{name:/Link/}));
  // The server above still answers comments:false; the choice made here stays.
  expect(screen.getByRole('switch',{name:/comments/i}).getAttribute('aria-checked')).toBe('true');
  stats={...stats,plays:42};
  fireEvent.click(screen.getByRole('tab',{name:/Activity/}));
  await waitFor(()=>expect(total('plays')).toContain('42'));
 });
});

describe('Right-click menus',()=>{
 const OWNER=7;
 let height=583;
 const openLibrary=async()=>{
  const beat=(id:string,title:string,file:number)=>({id,title,audio_file_id:file,cover_file_id:null,pack_count:0,created_at:'2026-11-02T10:00:00Z'});
  serve(route=>route==='GET /api/library/files/items'?{body:{packs:[],beats:[beat(ONE,'Night Drive',101),beat(TWO,'Low Tide',102)]}}
   :route==='GET /api/public/mine'?{body:{saved:[],published:[]}}:undefined);
  render(<MemoryRouter><ProjectFlagsProviderV2 viewerId={OWNER}><ProjectCoverCacheProviderV2 viewerId={OWNER}><ProjectMergeDragProviderV2 viewerId={OWNER}>
   <LibraryItemsV2 userId={OWNER} viewerName="Test Owner" onUpload={()=>{}}/>
  </ProjectMergeDragProviderV2></ProjectCoverCacheProviderV2></ProjectFlagsProviderV2></MemoryRouter>);
  return screen.findByRole('button',{name:'Open beat Night Drive'});
 };
 beforeEach(()=>{
  height=583;
  vi.stubGlobal('innerWidth',1280);vi.stubGlobal('innerHeight',800);
  vi.spyOn(HTMLElement.prototype,'offsetWidth','get').mockReturnValue(230);
  vi.spyOn(HTMLElement.prototype,'offsetHeight','get').mockImplementation(()=>height);
 });
 const box=()=>{const {left,top}=screen.getByRole('menu').style;return [left,top]};

 it('keeps the real height of the menu on screen',async()=>{
  const card=await openLibrary();
  fireEvent.contextMenu(card,{clientX:300,clientY:120});
  expect(box()).toEqual(['300px','120px']);
  fireEvent.contextMenu(card,{clientX:1200,clientY:700});
  expect(box()).toEqual([1280-230-8+'px',800-583-8+'px']);
 });

 it('starts at the top when the menu is as tall as the window, and scrolls without closing',async()=>{
  height=784;
  const card=await openLibrary();
  fireEvent.contextMenu(card,{clientX:300,clientY:700});
  expect(box()).toEqual(['300px','8px']);
  fireEvent.scroll(screen.getByRole('menu'));
  expect(screen.queryByRole('menu')).not.toBeNull();
  fireEvent.scroll(document);
  expect(screen.queryByRole('menu')).toBeNull();
 });

 it('places the menu of several projects the same way',async()=>{
  height=420;
  const card=await openLibrary();
  fireEvent.click(card,{ctrlKey:true});
  fireEvent.click(screen.getByRole('button',{name:'Open beat Low Tide'}),{ctrlKey:true});
  fireEvent.contextMenu(card,{clientX:300,clientY:700});
  expect(screen.getByRole('menu',{name:'Selected project actions'})).toBeTruthy();
  expect(box()).toEqual(['300px',800-420-8+'px']);
  fireEvent.scroll(screen.getByRole('menu'));
  expect(screen.queryByRole('menu')).not.toBeNull();
 });
});
