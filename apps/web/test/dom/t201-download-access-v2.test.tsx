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
  return new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
 }));
 return (method:string,path:string)=>calls.filter(call=>call.method===method&&call.path.startsWith(path));
}
/** The guest page asks this first; the browser then opens the same address without check=1. */
const ready={body:{ok:true,files:1,bytes:8}};
/** A `contact` link: only the given key opens the downloads. */
const contactServer=(valid:()=>string)=>serve(({method,path,query})=>
 method==='POST'&&path===SHARED+'/contact'?{status:201,body:{key:valid(),expiresAt:'2027-01-25T00:00:00Z'}}
 :path.startsWith(SHARED+'/download')?query.get('d')===valid()?ready:{status:403,body:{error:'Enter your name and e-mail to download',downloadAccess:'contact'}}
 :path==='/api/public/share-contact/delete'?{body:{ok:true}}:undefined);
const saved=()=>vi.mocked(URL.createObjectURL).mock.calls.length;
/** The addresses that the page opened, as [path after the link, key]. */
const opened=()=>vi.mocked(HTMLAnchorElement.prototype.click).mock.contexts.map(anchor=>{
 const url=new URL((anchor as HTMLAnchorElement).href);
 expect([url.origin,url.searchParams.has('check'),(anchor as HTMLAnchorElement).hasAttribute('download')]).toEqual(['https://api.test',false,false]);
 return [url.pathname.slice(SHARED.length),url.searchParams.get('d')];
});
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
  expect(calls('GET',SHARED+'/download')).toHaveLength(0);
  fillForm();
  await waitFor(()=>expect(opened()).toEqual([['/download/'+ONE,KEY]]));
  expect(dialog()).toBeNull();
  const [form]=calls('POST',SHARED+'/contact');
  expect(form.body).toEqual({name:'Nina',email:'nina@example.com',accepted:true,website:''});
  expect(form.query.get('v')).toMatch(/^[0-9a-f-]{36}$/);
  expect(calls('GET',SHARED+'/download').map(call=>[call.path.slice(-36),call.query.get('d'),call.query.get('check')])).toEqual([[ONE,KEY,'1']]);
  await waitFor(()=>expect(button('Download Track Two').hasAttribute('disabled')).toBe(false));
  fireEvent.click(button('Download Track Two'));
  await waitFor(()=>expect(opened()).toHaveLength(2));
  expect(opened()[1]).toEqual(['/download/'+TWO,KEY]);
  expect(calls('POST',SHARED+'/contact')).toHaveLength(1);
  // Only the key stays in the browser.
  expect(JSON.stringify({...localStorage})).not.toMatch(/nina/i);
 });

 it('opens the whole pack as one file with the key, and nothing is built in the page',async()=>{
  const calls=contactServer(()=>KEY);
  openGuest('contact');
  fireEvent.click(button('Download all'));
  fillForm();
  await waitFor(()=>expect(opened()).toEqual([['/download',KEY]]));
  expect(calls('GET',SHARED+'/download').map(call=>[call.path,call.query.get('d')])).toEqual([[SHARED+'/download',KEY]]);
  expect(saved()).toBe(0);
 });

 it('asks again when the server refuses an old key, and shows what the server says',async()=>{
  saveContactKeyV2(project,KEY,TOKEN);
  contactServer(()=>KEY2);
  openGuest('contact');
  fireEvent.click(button('Download Track One'));
  expect(await screen.findByRole('dialog',{name:'Name and e-mail to download'})).toBeTruthy();
  expect(contactKeyV2(project)).toBeNull();
  expect(opened()).toHaveLength(0);
  fillForm();
  await waitFor(()=>expect(opened()).toEqual([['/download/'+ONE,KEY2]]));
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
   <Route path="/shared/:token" element={<SharedProjectPageV2/>}/></Routes></MemoryRouter>);
  serve(({path})=>path.startsWith('/api/public/redeem/')?{status:401,body:{}}:undefined);
  open();
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Delete my details'})).toBeNull();
  cleanup();
  saveContactKeyV2(project,KEY,TOKEN);
  open();
  expect((await screen.findByRole('alert')).textContent).toBe('This link does not exist or is no longer available.');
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
  expect(calls('GET',SHARED+'/download')).toHaveLength(0);
 });

 it('downloads without a question when everyone can',async()=>{
  serve(({path})=>path.startsWith(SHARED+'/download')?ready:undefined);
  openGuest('free');
  fireEvent.click(button('Download Track One'));
  await waitFor(()=>expect(opened()).toEqual([['/download/'+ONE,null]]));
  expect(dialog()).toBeNull();
  expect(screen.queryByRole('button',{name:'Delete my details'})).toBeNull();
 });
});

describe('Download in the app',()=>{
 const FILE='/api/public/download/'+OWNER+'/pack/'+PACK+'/';
 const addresses=()=>vi.mocked(HTMLAnchorElement.prototype.click).mock.contexts.map(anchor=>new URL((anchor as HTMLAnchorElement).href));
 const linked:PlayableProjectV2={...manifest,link_downloads:'contact',tracks:[manifest.tracks[0],{...manifest.tracks[1],download:false}]};
 it('refuses before the request without a key, and sends the key when there is one',async()=>{
  const calls=serve(({path,query})=>path.startsWith(FILE)&&query.get('d')===KEY?ready:undefined);
  await expect(downloadProjectTrackV2(linked,ONE)).rejects.toMatchObject({access:'contact'});
  await expect(downloadProjectTrackV2(linked,TWO)).rejects.toThrow('Downloads are off for this track');
  expect(calls('GET',FILE)).toHaveLength(0);
  saveContactKeyV2(project,KEY);
  await downloadProjectTrackV2(linked,ONE);
  expect(calls('GET',FILE).map(call=>[call.path,call.query.get('d'),call.query.get('check')])).toEqual([[FILE+ONE,KEY,'1']]);
  // The browser opens the same address without check=1, and nothing is built in the page.
  expect(addresses().map(url=>[url.origin+url.pathname,url.searchParams.get('d'),url.searchParams.has('check')])).toEqual([['https://api.test'+FILE+ONE,KEY,false]]);
  expect(addresses()[0].searchParams.get('v')).toMatch(/^[0-9a-f-]{36}$/);
  expect(saved()).toBe(0);
 });
 it('keeps a refusal in the page: a used-up key is forgotten, and a cancelled download never opens',async()=>{
  saveContactKeyV2(project,KEY);
  serve(()=>({status:403,body:{error:'Enter your name and e-mail to download',downloadAccess:'contact'}}));
  await expect(downloadProjectTrackV2(linked,ONE)).rejects.toMatchObject({access:'contact'});
  expect(contactKeyV2(project)).toBeNull();
  serve(()=>({status:404,body:{error:'Track not found'}}));
  await expect(downloadProjectTrackV2(manifest,ONE)).rejects.toThrow('Track not found');
  const cancel=new AbortController();
  serve(()=>{cancel.abort();return ready;});
  await expect(downloadProjectTrackV2(manifest,ONE,cancel.signal)).rejects.toThrow('Download cancelled');
  expect(addresses()).toHaveLength(0);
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
