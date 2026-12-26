// T201: who can download from a share link. The visitor side (name and e-mail,
// or an account, before a download) and the owner side (the choice and the list
// of contacts). A small fake server answers with the T200 contract.
import React from 'react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {MemoryRouter,Route,Routes} from 'react-router-dom';
import SharedPackPageV2 from '../../src/shared-pack-page-v2';
import SharedProjectPageV2 from '../../src/shared-project-page-v2';
import SharePanelV2 from '../../src/share-panel-v2';
import NotificationsBellV2 from '../../src/notifications-bell-v2';
import {downloadProjectTrackV2} from '../../src/public-project-actions-v2';
import {contactKeyV2,hasContactDetailsV2,saveContactKeyV2} from '../../src/share-contact-v2';
import type {PlayableProjectV2} from '../../src/playable-manifest-v2';

const TOKEN='a'.repeat(43),KEY='k'.repeat(43),KEY2='q'.repeat(43),OWNER=7,PACK='11111111-1111-4111-8111-111111111111';
const ONE='44444444-4444-4444-8444-444444444444',TWO='55555555-5555-4555-8555-555555555555';
const project={ownerId:OWNER,kind:'pack' as const,projectId:PACK};
const track=(id:string,title:string,file:number)=>({id,owner_id:OWNER,title,audio_file_id:file,cover_file_id:null,stems_file_id:null});
const manifest:PlayableProjectV2={id:PACK,owner_id:OWNER,kind:'pack',title:'Summer Pack',cover_file_id:null,tracks:[track(ONE,'Track One',201),track(TWO,'Track Two',202)]};
const SHARED='/api/public/shared/'+TOKEN;

type Call={method:string;path:string;query:URLSearchParams;body:any};
type Answer={status?:number;body:unknown};
/** `answer` gives a reply, or nothing for 404. */
function serve(answer:(call:Call)=>Answer|undefined){
 const calls:Call[]=[];
 vi.stubGlobal('fetch',vi.fn(async(input:unknown,init:RequestInit={})=>{
  const url=new URL(String(input)),call={method:(init.method??'GET').toUpperCase(),path:url.pathname,query:url.searchParams,body:typeof init.body==='string'?JSON.parse(init.body):undefined};
  calls.push(call);
  const {status=200,body}=answer(call)??{status:404,body:{error:'Not found'}};
  return body instanceof Uint8Array?new Response(body as BodyInit,{status,headers:{'Content-Type':'audio/mpeg'}}):new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
 }));
 return (method:string,path:string)=>calls.filter(call=>call.method===method&&call.path.startsWith(path));
}
const file={body:new Uint8Array(8)};
/** What `?check=1` says about the whole-link download (T205). */
const plan=(noMp3=0):Answer=>({body:{kind:'pack',fileName:'Summer Pack.zip',size:900,tracks:2-noMp3,skipped:{downloadsOff:0,noMp3}}});
/** A `contact` link: only the given key opens the downloads. */
const contactServer=(valid:()=>string)=>serve(({method,path,query})=>
 method==='POST'&&path===SHARED+'/contact'?{status:201,body:{key:valid(),expiresAt:'2027-01-25T00:00:00Z'}}
 :path===SHARED+'/download'?query.get('d')===valid()?plan():{status:403,body:{error:'Enter your name and e-mail to download',downloadAccess:'contact',code:'share_download_access'}}
 :path.startsWith(SHARED+'/download/')?query.get('d')===valid()?file:{status:403,body:{error:'Enter your name and e-mail to download',downloadAccess:'contact'}}
 :path==='/api/public/share-contact/delete'?{body:{ok:true}}:undefined);
const saved=()=>vi.mocked(URL.createObjectURL).mock.calls.length;
/** The addresses the page followed: the server sends each one as a file. */
const followed=()=>vi.mocked(HTMLAnchorElement.prototype.click).mock.contexts.map(anchor=>new URL((anchor as HTMLAnchorElement).href));
const button=(name:string|RegExp)=>screen.getByRole('button',{name});
const dialog=()=>screen.queryByRole('dialog');
const link=(downloadAccess:'free'|'contact'|'account')=>({downloads:'all' as const,downloadAccess,ownerName:'Alice',comments:false,protected:false});
const openGuest=(access:'free'|'contact'|'account')=>render(<SharedPackPageV2 token={TOKEN} manifest={manifest} link={link(access)}/>);
function fillForm(){
 fireEvent.change(screen.getByLabelText('Name'),{target:{value:'Nina'}});
 fireEvent.change(screen.getByLabelText('E-mail'),{target:{value:'nina@example.com'}});
 fireEvent.click(screen.getByRole('checkbox'));
 fireEvent.submit(screen.getByRole('dialog'));
}

beforeEach(()=>{
 localStorage.clear();sessionStorage.clear();
 vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:https://app.test/file');
 vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
});
afterEach(cleanup);

describe('Guest page of a link that asks for a name and an e-mail',()=>{
 it('asks once, then downloads the track that was asked for and the next ones',async()=>{
  const calls=contactServer(()=>KEY);
  openGuest('contact');
  fireEvent.click(button('Download Track One'));
  expect(dialog()?.textContent).toContain('Alice asks who is downloading');
  expect(dialog()?.textContent).toContain('go to Alice, who made this link,');
  expect(calls('GET',SHARED+'/download/')).toHaveLength(0);
  fillForm();
  await waitFor(()=>expect(saved()).toBe(1));
  expect(dialog()).toBeNull();
  const [form]=calls('POST',SHARED+'/contact');
  expect(form.body).toEqual({name:'Nina',email:'nina@example.com',accepted:true,website:''});
  expect(form.query.get('v')).toMatch(/^[0-9a-f-]{36}$/);
  expect(calls('GET',SHARED+'/download/').map(call=>[call.path.slice(-36),call.query.get('d')])).toEqual([[ONE,KEY]]);
  fireEvent.click(button('Download Track Two'));
  await waitFor(()=>expect(saved()).toBe(2));
  expect(calls('POST',SHARED+'/contact')).toHaveLength(1);
  // Only the key stays in the browser.
  expect(JSON.stringify({...localStorage})).not.toMatch(/nina/i);
 });

 it('sends the key with Download all, and asks again for a refused key',async()=>{
  saveContactKeyV2(project,KEY2,TOKEN);
  const calls=contactServer(()=>KEY);
  openGuest('contact');
  fireEvent.click(button('Download all'));
  expect(await screen.findByRole('dialog',{name:'Name and e-mail to download'})).toBeTruthy();
  expect(followed()).toHaveLength(0);
  fillForm();
  await waitFor(()=>expect(followed()).toHaveLength(1));
  expect([followed()[0].pathname,followed()[0].searchParams.get('d'),followed()[0].searchParams.has('check')]).toEqual([SHARED+'/download',KEY,false]);
  expect(calls('GET',SHARED+'/download').map(call=>[call.query.get('check'),call.query.get('d')])).toEqual([['1',KEY2],['1',KEY]]);
 });

 it('asks again when the server refuses an old key, and shows what the server says',async()=>{
  saveContactKeyV2(project,KEY,TOKEN);
  contactServer(()=>KEY2);
  openGuest('contact');
  fireEvent.click(button('Download Track One'));
  expect(await screen.findByRole('dialog',{name:'Name and e-mail to download'})).toBeTruthy();
  expect(contactKeyV2(project)).toBeNull();
  fillForm();
  await waitFor(()=>expect(saved()).toBe(1));
  cleanup();localStorage.clear();
  serve(({path})=>path===SHARED+'/contact'?{status:400,body:{error:'Enter a valid e-mail address'}}:undefined);
  openGuest('contact');
  fireEvent.click(button('Download Track One'));
  fillForm();
  expect((await screen.findByRole('alert')).textContent).toBe('Enter a valid e-mail address');
  expect(dialog()).toBeTruthy();
 });

 it('deletes the details with every key it has, and only then forgets them',async()=>{
  saveContactKeyV2(project,KEY,TOKEN);saveContactKeyV2(project,KEY2,TOKEN);
  let online=false;
  const calls=serve(({path})=>path==='/api/public/share-contact/delete'?online?{body:{ok:true}}:{status:500,body:{}}:undefined);
  openGuest('contact');
  fireEvent.click(button('Delete my details'));
  fireEvent.click(button('Delete'));
  expect((await screen.findByRole('alert')).textContent).toBe('Unable to delete your details. Try again.');
  expect(hasContactDetailsV2(project)).toBe(true);
  online=true;
  fireEvent.click(button('Delete'));
  expect((await screen.findByRole('status')).textContent).toContain('Your details were deleted');
  expect(calls('POST','/api/public/share-contact/delete').slice(1).map(call=>call.body.key)).toEqual([KEY,KEY2]);
  expect(hasContactDetailsV2(project)).toBe(false);
  fireEvent.click(button('Done'));
  expect(screen.queryByRole('button',{name:'Delete my details'})).toBeNull();
 });

 it('can still delete the details when the link is gone',async()=>{
  const open=()=>render(<MemoryRouter initialEntries={['/shared/'+TOKEN]}><Routes>
   <Route path="/shared/:token" element={<SharedProjectPageV2/>}/><Route path="/login" element={<p>Login page</p>}/></Routes></MemoryRouter>);
  serve(({path})=>path.startsWith('/api/public/redeem/')?{status:401,body:{}}:undefined);
  open();
  expect(await screen.findByText('Login page')).toBeTruthy();
  cleanup();
  saveContactKeyV2(project,KEY,TOKEN);
  open();
  expect((await screen.findByRole('alert')).textContent).toBe('This shared project is no longer available.');
  expect(button('Delete my details')).toBeTruthy();
 });
});

describe('Guest page of the other modes',()=>{
 it('asks for a 1CE account and says that it is invite-only',()=>{
  const calls=serve(()=>undefined);
  openGuest('account');
  fireEvent.click(button('Download all'));
  const asked=within(screen.getByRole('dialog',{name:'Sign in to download'}));
  expect(asked.getByText(/invite-only/)).toBeTruthy();
  expect(asked.getByRole('link',{name:'Request an invite'}).getAttribute('href')).toBe('/register');
  fireEvent.click(asked.getByRole('button',{name:'Not now'}));
  expect(dialog()).toBeNull();
  expect(calls('GET',SHARED+'/download/')).toHaveLength(0);
 });

 it('downloads as before when everyone can',()=>{
  serve(()=>undefined);
  openGuest('free');
  const clicked=vi.mocked(HTMLAnchorElement.prototype.click);
  fireEvent.click(button('Download Track One'));
  expect(clicked).toHaveBeenCalledTimes(1);
  expect(dialog()).toBeNull();
  expect(screen.queryByRole('button',{name:'Delete my details'})).toBeNull();
 });

 it('lets the server make the file of Download all: nothing is built in the page (T205)',async()=>{
  let asked=0;
  const calls=serve(({path})=>path!==SHARED+'/download'?undefined:++asked===1?{status:503,body:{error:'The MP3s are being prepared. Try again in a minute.',code:'share_preparing'}}:plan(1));
  sessionStorage.setItem('onece:share-key:'+TOKEN,KEY);
  openGuest('free');
  fireEvent.click(button('Download all'));
  await waitFor(()=>expect(followed()).toHaveLength(1));
  expect(followed()[0].pathname).toBe(SHARED+'/download');
  expect(followed()[0].searchParams.get('k')).toBe(KEY);
  expect(followed()[0].searchParams.get('v')).toMatch(/^[0-9a-f-]{36}$/);
  expect(calls('GET',SHARED+'/download')).toHaveLength(2);
  expect(saved()).toBe(0);
  expect((await screen.findByRole('alert')).textContent).toBe('1 track could not be made into an MP3 and is not in the download.');
 });

 it('says why Download all is refused and stays on the page (T205)',async()=>{
  serve(({path})=>path===SHARED+'/download'?{status:413,body:{error:'This pack is too big for one file',code:'share_too_big'}}:undefined);
  openGuest('free');
  fireEvent.click(button('Download all'));
  expect((await screen.findByRole('alert')).textContent).toBe('This pack is too big for one file');
  expect(followed()).toHaveLength(0);
  expect((button('Download all') as HTMLButtonElement).disabled).toBe(false);
 });

 it('tells how to leave the browser of a social app, and only there (T205)',()=>{
  serve(()=>undefined);
  openGuest('free');
  expect(screen.queryByRole('note')).toBeNull();
  cleanup();
  vi.spyOn(navigator,'userAgent','get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 Instagram 361.0.0.35.82');
  openGuest('free');
  expect(screen.getByRole('note').textContent).toContain('open this page in your browser');
 });
});

describe('Download in the app',()=>{
 const FILE='/api/activity/download/'+OWNER+'/pack/'+PACK+'/';
 const linked:PlayableProjectV2={...manifest,link_downloads:'contact',tracks:[manifest.tracks[0],{...manifest.tracks[1],download:false}]};
 it('refuses before the request without a key, and sends the key when there is one',async()=>{
  const calls=serve(({path,query})=>path.startsWith(FILE)&&query.get('d')===KEY?file:undefined);
  await expect(downloadProjectTrackV2(linked,ONE,true)).rejects.toMatchObject({access:'contact'});
  await expect(downloadProjectTrackV2(linked,TWO,true)).rejects.toThrow('Downloads are off for this track');
  expect(calls('GET',FILE)).toHaveLength(0);
  saveContactKeyV2(project,KEY);
  await downloadProjectTrackV2(linked,ONE,true);
  expect(calls('GET',FILE)[0].query.get('d')).toBe(KEY);
  expect(saved()).toBe(1);
 });
});

describe('Share window of the owner',()=>{
 const ROOT='/api/sharing/pack/'+PACK,ago=(minutes:number)=>new Date(Date.now()-minutes*60_000).toISOString();
 const person=(id:string,name:string,extra={})=>({id,name,email:name.toLowerCase()+'@example.com',createdAt:ago(5),expiresAt:ago(-9),downloads:2,lastDownloadAt:ago(4),link:{recipient:null},...extra});
 function openPanel({options=['free','contact','account'],access='free',downloads='all',published=false,contacts=[] as ReturnType<typeof person>[]}={}){
  let mode=access,people=contacts;
  const view=()=>({settings:{active:true,hasPassword:false,downloads,downloadAccess:mode,comments:true,notify:true},tracks:[],people:[],
   stats:{plays:1,listeners:1,downloads:2,opens:1},downloadAccessOptions:options,published,contacts:people.length});
  const visitors=()=>[{id:'1',visitor:{type:'anonymous'},link:{recipient:null},contact:people[0]?{id:people[0].id,name:people[0].name,email:people[0].email}:null,startedAt:ago(9),lastAt:ago(5),opened:true,tracks:[]}];
  const calls=serve(({method,path,body})=>{
   if(path===ROOT+'/contacts'&&method==='GET')return {body:{retentionMonths:12,total:people.length,truncated:false,contacts:people}};
   if(path.startsWith(ROOT+'/contacts')&&method==='DELETE'){const id=path.slice((ROOT+'/contacts/').length);people=id?people.filter(item=>item.id!==id):[];return {body:{ok:true,deleted:1}};}
   if(path===ROOT+'/listens')return {body:{retentionDays:90,truncated:false,tracks:[],visits:visitors()}};
   if(path===ROOT+'/activity')return {body:{items:[{id:'1',event:'download',beatTitle:'Track One',viewer:null,recipient:null,contact:people[0]?{name:people[0].name}:null,seconds:null,duration:null,createdAt:ago(5)}]}};
   if(path===ROOT){if(method==='PATCH')mode=body.downloadAccess;return {body:view()};}
   return undefined;
  });
  render(<SharePanelV2 project={{kind:'pack',id:PACK,title:'Summer Pack'}} onClose={()=>{}} onChanged={()=>{}}/>);
  return calls;
 }
 const group=()=>screen.queryByRole('group',{name:'Who can download'});
 const showActivity=async(view?:string)=>{fireEvent.click(await screen.findByRole('tab',{name:'Activity'}));if(view)fireEvent.click(await screen.findByRole('button',{name:view}));};

 it('offers the choice only when the server has more than one mode and downloads are on',async()=>{
  openPanel({options:['free']});
  await screen.findByText('Downloads');
  expect(group()).toBeNull();
  cleanup();openPanel({downloads:'none'});
  await screen.findByText('Downloads');
  expect(group()).toBeNull();
 });

 it('saves the choice and explains it',async()=>{
  const calls=openPanel({published:true});
  await screen.findByText('Who can download');
  expect(within(group()!).getAllByRole('button').map(node=>node.textContent)).toEqual(['Everyone','Name and e-mail','1CE account']);
  expect(screen.queryByText(/also on your profile/)).toBeNull();
  fireEvent.click(button('1CE account'));
  expect(await screen.findByText(/people without an invite cannot download.*also on your profile/)).toBeTruthy();
  expect(calls('PATCH',ROOT).map(call=>call.body)).toEqual([{downloadAccess:'account'}]);
  expect(button('1CE account').getAttribute('aria-pressed')).toBe('true');
 });

 it('shows the names in Listeners, History and Contacts, and asks before deleting',async()=>{
  const calls=openPanel({access:'contact',contacts:[person('17','Nina'),person('18','Leo',{downloads:0,link:{recipient:'Marco'}})]});
  await showActivity();
  expect(await screen.findByText(/gave the name Nina/)).toBeTruthy();
  fireEvent.click(button('History'));
  expect(await screen.findByText(/gave the name Nina/)).toBeTruthy();
  fireEvent.click(button('Contacts'));
  expect(await screen.findByText('nina@example.com')).toBeTruthy();
  expect(screen.getByText(/Not verified/)).toBeTruthy();
  expect(screen.getByText("no downloads yet · via Marco's link · 5 min ago")).toBeTruthy();
  fireEvent.click(button('Delete Nina'));
  expect(calls('DELETE',ROOT)).toHaveLength(0);
  fireEvent.click(button('Delete'));
  await waitFor(()=>expect(screen.queryByText('nina@example.com')).toBeNull());
  expect(calls('DELETE',ROOT).map(call=>call.path)).toEqual([ROOT+'/contacts/17']);
  fireEvent.click(button('Delete all'));
  fireEvent.click(button('Delete'));
  expect(await screen.findByText(/^No contacts/)).toBeTruthy();
  fireEvent.click(button('Listeners'));
  await screen.findByText('Visitor without account');
  expect(screen.queryByText(/gave the name/)).toBeNull();
 });

 it('has no Contacts view when nobody was ever asked',async()=>{
  openPanel();
  await showActivity('History');
  expect(screen.queryByRole('button',{name:'Contacts'})).toBeNull();
 });
});

describe('Notifications',()=>{
 it('say the name given with a download',async()=>{
  serve(({path})=>path==='/api/notifications'?{body:{unread:1,items:[{id:'1',event:'download',kind:'pack',projectId:PACK,projectTitle:'Summer Pack',beatTitle:'Track One',seconds:null,viewer:null,recipient:null,contact:{name:'Nina'},createdAt:new Date().toISOString()}]}}:{body:{unread:1,items:[]}});
  render(<NotificationsBellV2 userId={OWNER} onNavigate={()=>{}}/>);
  fireEvent.click(button(/^Notifications/));
  expect(await screen.findByText('Gave the name Nina')).toBeTruthy();
 });
});
