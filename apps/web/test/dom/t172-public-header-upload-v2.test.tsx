// T172: the public page header follows the session, and the 1CE Desktop upload page
// has the new look without the old header. A fetch stub answers the API.
import React from 'react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import PublicPage from '../../src/public-page';
import DesktopUploadConsent from '../../src/desktop-upload-consent';

const CHALLENGE='E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',STATE='st'+'A'.repeat(40)+'_',CODE='k'.repeat(43);
const UPLOAD='/app/desktop-upload?code_challenge='+CHALLENGE+'&state='+STATE+'&port=8795';
const OWNER={id:42,email:'owner@example.test',name:'Owner',picture:null,username:'owner',web_beta:false};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});

type Call={method:string;url:string;body:unknown};
function api({me=()=>reply({user:OWNER}),authorize=()=>reply({code:CODE})}:{me?:()=>Response|Promise<Response>;authorize?:()=>Response}={}){
 const calls:Call[]=[];
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo,init:RequestInit={})=>{
  const url=String(input),method=init.method||'GET';
  calls.push({method,url,body:init.body?JSON.parse(String(init.body)):null});
  if(url==='https://api.test/auth/me'&&method==='GET')return me();
  if(url==='https://api.test/auth/desktop-upload/authorize'&&method==='POST')return authorize();
  return reply({error:'Not found'},404);
 }));
 return calls;
}
const openPublic=()=>render(<MemoryRouter><PublicPage><p>Body</p></PublicPage></MemoryRouter>);
const openUpload=(entry=UPLOAD)=>render(<MemoryRouter initialEntries={[entry]}><DesktopUploadConsent/></MemoryRouter>);

afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});

describe('public page header',()=>{
 it('offers the library, not Log in, to a signed-in visitor',async()=>{
  let answer:(response:Response)=>void=()=>{};
  api({me:()=>new Promise<Response>(resolve=>{answer=resolve;})});
  openPublic();
  expect(screen.queryByRole('link',{name:'Log in'})).toBeNull();
  answer(reply({user:OWNER}));
  const library=await screen.findByRole('link',{name:'Open library'});
  expect(library.getAttribute('href')).toBe('/app/library');
  expect(screen.queryByRole('link',{name:'Log in'})).toBeNull();
  expect(screen.getByText('Body')).toBeTruthy();
 });

 it('offers Log in when signed out or when the session cannot be checked',async()=>{
  for(const me of [()=>reply({error:'Not authenticated'},401),()=>reply({error:'Down'},503),()=>{throw TypeError('offline');}]){
   api({me});
   openPublic();
   expect((await screen.findByRole('link',{name:'Log in'})).getAttribute('href')).toBe('/login');
   expect(screen.getByRole('link',{name:'Home'})).toBeTruthy();
   expect(screen.queryByRole('link',{name:'Open library'})).toBeNull();
   cleanup();
  }
 });
});

describe('1CE Desktop upload page',()=>{
 it('shows the account without the old header and hands a single-use code to the Desktop',async()=>{
  const calls=api(),replace=vi.spyOn(window.location,'replace').mockImplementation(()=>{});
  openUpload();
  expect(await screen.findByText('owner@example.test')).toBeTruthy();
  expect(screen.getByRole('heading',{name:'Authorize desktop upload'})).toBeTruthy();
  expect(screen.queryByRole('link',{name:'Log in'})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Authorize upload'}));
  await waitFor(()=>expect(replace).toHaveBeenCalledWith('http://127.0.0.1:8795/callback?code='+CODE+'&state='+STATE));
  expect(calls.filter(call=>call.method==='POST')).toEqual([{method:'POST',url:'https://api.test/auth/desktop-upload/authorize',
   body:{codeChallenge:CHALLENGE,accountId:42}}]);
 });

 it('asks a signed-out visitor to sign in and picks the account up on focus',async()=>{
  let signedIn=false;
  api({me:()=>signedIn?reply({user:OWNER}):reply({error:'Not authenticated'},401)});
  openUpload();
  expect((await screen.findByRole('link',{name:'Sign in'})).getAttribute('href')).toBe('/login');
  expect(screen.queryByRole('button',{name:'Authorize upload'})).toBeNull();
  signedIn=true;
  fireEvent.focus(window);
  expect(await screen.findByRole('button',{name:'Authorize upload'})).toBeTruthy();
  expect(screen.queryByRole('link',{name:'Sign in'})).toBeNull();
 });

 it('shows the API refusal and keeps the Desktop waiting',async()=>{
  const replace=vi.spyOn(window.location,'replace').mockImplementation(()=>{});
  api({authorize:()=>reply({error:'Too many desktop upload requests.'},429)});
  openUpload();
  fireEvent.click(await screen.findByRole('button',{name:'Authorize upload'}));
  expect((await screen.findByRole('alert')).textContent).toBe('Too many desktop upload requests.');
  expect(screen.getByRole('button',{name:'Authorize upload'})).toBeTruthy();
  expect(replace).not.toHaveBeenCalled();
 });

 it('keeps beta accounts on the web upload and refuses broken links without calling the API',async()=>{
  const beta=api({me:()=>reply({user:{...OWNER,web_beta:true}})});
  openUpload();
  expect(await screen.findByRole('heading',{name:'Desktop upload unavailable'})).toBeTruthy();
  expect(screen.getByRole('link',{name:'Go to library'}).getAttribute('href')).toBe('/app/library');
  expect(screen.queryByRole('button')).toBeNull();
  expect(beta.some(call=>call.method==='POST')).toBe(false);
  cleanup();

  for(const entry of [UPLOAD.replace('&state='+STATE,''),UPLOAD.replace('port=8795','port=80'),UPLOAD.replace(CHALLENGE,CHALLENGE.slice(1))]){
   const calls=api();
   openUpload(entry);
   expect(screen.getByText('Open a new upload from the 1CE menu in Windows.')).toBeTruthy();
   expect(screen.queryByRole('button')).toBeNull();
   expect(calls).toEqual([]);
   cleanup();
  }
 });
});
