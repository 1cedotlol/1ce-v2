// T212: a link that is off, deleted or mistyped says so on its own dark page, instead of
// sending the visitor to sign in. The links that work open as before.
import React from 'react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MemoryRouter,Route,Routes,useLocation} from 'react-router-dom';
import SharedProjectPageV2 from '../../src/shared-project-page-v2';
import {saveContactKeyV2} from '../../src/share-contact-v2';
import {consumeSharedReturnV2} from '../../src/shared-project-navigation-v2';

const TOKEN='a'.repeat(43),KEY='k'.repeat(43),OWNER=7,PACK='11111111-1111-4111-8111-111111111111',ONE='44444444-4444-4444-8444-444444444444';
const REDEEM='/api/public/redeem/'+TOKEN,SHARED='/api/public/shared/'+TOKEN;
const gone='This link does not exist or is no longer available.',later='Unable to open this link right now. Try again later.';
const pack={project:{id:PACK,owner_id:OWNER,kind:'pack',title:'Summer Pack',cover_file_id:null,
 tracks:[{id:ONE,owner_id:OWNER,title:'Track One',audio_file_id:201,cover_file_id:null,stems_file_id:null}]},
 link:{downloads:'all',downloadAccess:'free',owner:{name:'Alice'},comments:false,protected:false}};

type Answer=[status:number,body?:unknown];
/** A visitor without an account gets 401 from redeem; `shared` answers the link itself. */
function serve(shared:(url:URL,method:string)=>Answer,redeem:Answer=[401,{error:'Not authenticated'}]){
 const paths:string[]=[];
 vi.stubGlobal('fetch',vi.fn(async(input:unknown,init:RequestInit={})=>{
  const url=new URL(String(input));paths.push(url.pathname);
  const [status,body={}]=url.pathname===REDEEM?redeem:shared(url,init.method??'GET');
  return new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
 }));
 return paths;
}
const Place=()=>{const {pathname,search}=useLocation();return <p>At {pathname+search}</p>;};
const open=(token=TOKEN)=>render(<MemoryRouter initialEntries={['/shared/'+token]}><Routes>
 <Route path="/shared/:token" element={<SharedProjectPageV2/>}/><Route path="*" element={<Place/>}/></Routes></MemoryRouter>);
const notice=async()=>{
 const alert=await screen.findByRole('alert');
 expect(alert.parentElement!.style.background).toBe('#0b0911');
 expect(screen.queryByText(/^At /)).toBeNull();
 return alert.textContent;
};
beforeEach(()=>{localStorage.clear();sessionStorage.clear();});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

describe('a link that cannot be opened',()=>{
 it('stays on the page and says that it is gone, without an account',async()=>{
  serve(()=>[404,{error:'Shared project not found'}]);
  open();
  expect(await notice()).toBe(gone);
  expect(screen.queryByRole('button',{name:'Delete my details'})).toBeNull();
  // Signing in later does not bring the visitor back to a dead link.
  expect(consumeSharedReturnV2()).toBe('/app/library');
 });

 it('says the same for an address with missing letters, without asking the server',async()=>{
  const paths=serve(()=>[404]);
  open('abc');
  expect(await notice()).toBe(gone);
  expect(paths).toEqual([]);
 });

 it('says the same to a signed-in person',async()=>{
  serve(()=>[404],[404,{error:'Invalid share link'}]);
  open();
  expect(await notice()).toBe(gone);
 });

 it('does not call a link gone when only the server failed',async()=>{
  serve(()=>[500,{error:'Internal error'}]);
  open();
  expect(await notice()).toBe(later);
  cleanup();
  vi.stubGlobal('fetch',vi.fn(async()=>{throw new TypeError('Failed to fetch');}));
  open();
  expect(await notice()).toBe(later);
 });

 it('still lets a visitor who left a name and an e-mail delete them',async()=>{
  saveContactKeyV2({ownerId:OWNER,kind:'pack',projectId:PACK},KEY,TOKEN);
  const paths=serve(url=>url.pathname==='/api/public/share-contact/delete'?[200,{ok:true}]:[404]);
  open();
  expect(await notice()).toBe(gone);
  fireEvent.click(screen.getByRole('button',{name:'Delete my details'}));
  fireEvent.click(screen.getByRole('button',{name:'Delete'}));
  expect((await screen.findByRole('status')).textContent).toContain('Your details were deleted');
  expect(paths).toContain('/api/public/share-contact/delete');
 });
});

describe('a link that works',()=>{
 it('opens and plays without an account',async()=>{
  serve(url=>url.pathname===SHARED?[200,pack]:[200,{ok:true}]);
  open();
  fireEvent.click(await screen.findByRole('button',{name:'Play Track One'}));
  await waitFor(()=>expect(document.querySelector('audio')?.getAttribute('src')).toBe('https://api.test'+SHARED+'/audio/201'));
  expect(screen.queryByRole('alert')).toBeNull();
 });

 it('asks for the password, then opens',async()=>{
  serve((url,method)=>url.pathname===SHARED+'/unlock'&&method==='POST'?[200,{key:KEY}]
   :url.pathname===SHARED?url.searchParams.get('k')===KEY?[200,pack]:[401,{error:'Password required',passwordRequired:true}]:[200,{ok:true}]);
  open();
  fireEvent.change(await screen.findByLabelText('Link password'),{target:{value:'secret'}});
  fireEvent.click(screen.getByRole('button',{name:'Open'}));
  expect(await screen.findByRole('button',{name:'Play Track One'})).toBeTruthy();
 });

 it('takes a signed-in person to the project',async()=>{
  serve(()=>[404],[200,{ok:true,owner_id:OWNER,kind:'pack',id:PACK}]);
  open();
  expect(await screen.findByText('At /u/7?project=pack%3A'+PACK)).toBeTruthy();
 });
});
