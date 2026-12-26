// T165: the 1CE Desktop sign-in page, the Google Drive and Gmail return pages and Settings >
// Desktop devices, in happy-dom; a fetch stub answers the API.
import React from 'react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import DesktopLoginConsent from '../../src/desktop-login-consent';
import DesktopGmailPage from '../../src/desktop-gmail-page';
import DesktopGoogleDrivePage from '../../src/desktop-google-drive-page';
import DesktopDevicesSettingsV2,{type DesktopDeviceV2} from '../../src/desktop-devices-settings-v2';
import AccountSettingsV2 from '../../src/account-settings-v2';
import type {AccountUserV2} from '../../src/account-identity-v2';

const CHALLENGE='E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',STATE='st'+'A'.repeat(40)+'_',CODE='k'.repeat(43);
const LOGIN='/app/desktop-login?code_challenge='+CHALLENGE+'&state='+STATE+'&port=8795';
const OWNER={id:42,email:'owner@example.test',name:'Owner',picture:null,username:'owner',web_beta:false};
const SESSIONS='https://api.test/api/account/desktop-sessions';
const STUDIO:DesktopDeviceV2={id:'7d0b8a52-34f4-4b8e-9d55-3c0d0e7e1a11',deviceName:'Studio PC',createdAt:'2026-12-01T10:00:00.000Z',lastUsedAt:'2026-12-18T10:00:00.000Z',expiresAt:'2027-03-01T10:00:00.000Z'};
const LAPTOP:DesktopDeviceV2={...STUDIO,id:'0a3c4b6d-1e2f-4a5b-8c7d-9e0f1a2b3c4d',deviceName:'1CE Desktop (Windows)'};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});

type Call={method:string;url:string;body:unknown;credentials?:RequestCredentials};
function api(answer:(url:string,method:string)=>Response|undefined){
 const calls:Call[]=[];
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo,init:RequestInit={})=>{
  const url=String(input),method=init.method||'GET';
  calls.push({method,url,body:init.body?JSON.parse(String(init.body)):null,credentials:init.credentials});
  return answer(url,method)??reply({error:'Not found'},404);
 }));
 return calls;
}
const loginApi=({me=()=>reply({user:OWNER}),authorize=()=>reply({code:CODE})}:{me?:()=>Response;authorize?:()=>Response}={})=>api((url,method)=>
 url==='https://api.test/auth/me'&&method==='GET'?me():url==='https://api.test/auth/desktop/authorize'&&method==='POST'?authorize():undefined);
const openLogin=(entry=LOGIN)=>render(<MemoryRouter initialEntries={[entry]}><DesktopLoginConsent/></MemoryRouter>);
const stubReplace=()=>vi.spyOn(window.location,'replace').mockImplementation(()=>{});

afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();window.history.replaceState(null,'','/');});

describe('1CE Desktop sign-in page',()=>{
 it('shows the account and hands a single-use code to the Desktop',async()=>{
  const calls=loginApi(),replace=stubReplace();
  openLogin();
  expect(await screen.findByText('owner@example.test')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Authorize 1CE Desktop'}));
  await waitFor(()=>expect(replace).toHaveBeenCalledTimes(1));
  expect(replace).toHaveBeenCalledWith('http://127.0.0.1:8795/callback?code='+CODE+'&state='+STATE);
  expect(calls.find(call=>call.method==='POST')).toEqual({method:'POST',url:'https://api.test/auth/desktop/authorize',
   body:{codeChallenge:CHALLENGE,accountId:42},credentials:'include'});
  expect(screen.getByRole('button',{name:'Authorizing…'})).toBeTruthy();
 });

 it('Cancel tells the Desktop without asking the API for a code',async()=>{
  const calls=loginApi(),replace=stubReplace();
  openLogin();
  await screen.findByText('owner@example.test');
  fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
  expect(replace).toHaveBeenCalledWith('http://127.0.0.1:8795/callback?error=access_denied&state='+STATE);
  expect(calls.some(call=>call.method==='POST')).toBe(false);
 });

 it('asks a signed-out visitor to sign in, then picks the account up when the tab is back in focus',async()=>{
  let signedIn=false;
  loginApi({me:()=>signedIn?reply({user:OWNER}):reply({error:'Not authenticated'},401)});
  openLogin();
  const link=await screen.findByRole('link',{name:'Sign in'});
  expect(link.getAttribute('href')).toBe('/login');
  expect(screen.queryByRole('button',{name:'Authorize 1CE Desktop'})).toBeNull();
  signedIn=true;
  fireEvent.focus(window);
  expect(await screen.findByText('owner@example.test')).toBeTruthy();
  expect(screen.queryByRole('link',{name:'Sign in'})).toBeNull();
 });

 it('shows the API refusal and keeps the Desktop waiting',async()=>{
  const replace=stubReplace();
  loginApi({authorize:()=>reply({error:'Account changed. Reload before authorizing.'},409)});
  openLogin();
  await screen.findByText('owner@example.test');
  fireEvent.click(screen.getByRole('button',{name:'Authorize 1CE Desktop'}));
  expect((await screen.findByRole('alert')).textContent).toBe('Account changed. Reload before authorizing.');
  expect(screen.getByRole('button',{name:'Authorize 1CE Desktop'})).toBeTruthy();
  expect(replace).not.toHaveBeenCalled();
  cleanup();

  loginApi({authorize:()=>reply({error:'Not authenticated'},401)});
  openLogin();
  await screen.findByText('owner@example.test');
  fireEvent.click(screen.getByRole('button',{name:'Authorize 1CE Desktop'}));
  expect((await screen.findByRole('alert')).textContent).toBe('Your session ended. Sign in and return to this tab.');
  expect(screen.getByRole('link',{name:'Sign in'})).toBeTruthy();
  expect(replace).not.toHaveBeenCalled();
 });

 it('lets a beta account authorize and refuses broken links without asking for a code',async()=>{
  const beta=loginApi({me:()=>reply({user:{...OWNER,web_beta:true}})}),replace=stubReplace();
  openLogin();
  expect(await screen.findByText('owner@example.test')).toBeTruthy();
  expect(screen.getByRole('heading',{name:'Sign in to 1CE Desktop'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Authorize 1CE Desktop'}));
  await waitFor(()=>expect(replace).toHaveBeenCalledWith('http://127.0.0.1:8795/callback?code='+CODE+'&state='+STATE));
  expect(beta.filter(call=>call.method==='POST')).toHaveLength(1);
  cleanup();

  for(const entry of [LOGIN.replace('&state='+STATE,''),LOGIN.replace('port=8795','port=80'),LOGIN.replace('port=8795','port=65536'),
   LOGIN.replace(CHALLENGE,CHALLENGE.slice(1)),LOGIN.replace(STATE,STATE.slice(0,-1)+'!')]){
   const calls=loginApi();
   openLogin(entry);
   expect(screen.getByText('Open sign-in again from 1CE Desktop.')).toBeTruthy();
   expect(screen.queryByRole('button')).toBeNull();
   expect(calls).toEqual([]);
   cleanup();
  }
 });
});

describe('Google Drive return page',()=>{
 it('only says how the picker ended and where to go next',()=>{
  for(const [status,title] of [['connected','Google Drive connected'],['cancelled','No files added'],['error','Google Drive could not connect'],
   ['session_missing','Sign in to 1CE first'],['other_account','Another 1CE account is signed in'],
   ['','Google Drive'],['other','Google Drive'],['constructor','Google Drive']]){
   render(<MemoryRouter initialEntries={['/app/desktop-google-drive'+(status?'?status='+status:'')]}><DesktopGoogleDrivePage/></MemoryRouter>);
   expect(screen.getByRole('heading').textContent).toBe(title);
   expect(screen.getByText('Return to 1CE Desktop. You can close this tab.')).toBeTruthy();
   cleanup();
  }
 });
});

describe('Gmail return page (T205)',()=>{
 it('only says how connecting ended and where to go next',()=>{
  for(const [status,title] of [['connected','Gmail connected'],['cancelled','Gmail not connected'],['error','Gmail could not connect'],
   ['session_missing','Sign in to 1CE first'],['other_account','Another 1CE account is signed in'],
   ['','Gmail'],['other','Gmail'],['constructor','Gmail']]){
   render(<MemoryRouter initialEntries={['/app/desktop-gmail'+(status?'?status='+status:'')]}><DesktopGmailPage/></MemoryRouter>);
   expect(screen.getByRole('heading').textContent).toBe(title);
   expect(screen.getByText('Return to 1CE Desktop. You can close this tab.')).toBeTruthy();
   cleanup();
  }
 });
});

describe('Connecting from a browser with no session or another account (T205)',()=>{
 it('offers to sign in only when nobody is signed in',()=>{
  for(const Page of [DesktopGoogleDrivePage,DesktopGmailPage])for(const [status,link] of [['session_missing','/login'],['other_account',null],['error',null]]){
   render(<MemoryRouter initialEntries={['/app/desktop-return?status='+status]}><Page/></MemoryRouter>);
   expect(screen.queryByRole('link')?.getAttribute('href')??null).toBe(link);
   cleanup();
  }
 });
});

describe('Settings > Desktop devices',()=>{
 const devicesApi=(remove:()=>Response=()=>reply({ok:true}),list:()=>Response=()=>reply({sessions:[STUDIO,LAPTOP]}))=>api((url,method)=>
  url===SESSIONS&&method==='GET'?list():url.startsWith(SESSIONS+'/')&&method==='DELETE'?remove():undefined);

 it('lists the signed-in computers and signs one out only after confirming',async()=>{
  const calls=devicesApi();
  render(<DesktopDevicesSettingsV2 onBack={()=>{}}/>);
  expect(await screen.findByText('Studio PC')).toBeTruthy();
  expect(screen.getByText('1CE Desktop (Windows)')).toBeTruthy();
  expect(screen.getAllByText('Signed in Dec 01, 2026 · Last used Dec 18, 2026')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button',{name:'Sign out Studio PC'}));
  fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
  expect(calls.some(call=>call.method==='DELETE')).toBe(false);
  fireEvent.click(screen.getByRole('button',{name:'Sign out Studio PC'}));
  fireEvent.click(screen.getByRole('button',{name:'Sign out'}));
  await waitFor(()=>expect(screen.queryByText('Studio PC')).toBeNull());
  expect(calls.filter(call=>call.method==='DELETE').map(call=>[call.url,call.credentials])).toEqual([[SESSIONS+'/'+STUDIO.id,'include']]);
  expect(screen.getByText('1CE Desktop (Windows)')).toBeTruthy();
 });

 it('drops a device already signed out and shows other errors',async()=>{
  devicesApi(()=>reply({error:'Session not found'},404));
  render(<DesktopDevicesSettingsV2 onBack={()=>{}}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Sign out Studio PC'}));
  fireEvent.click(screen.getByRole('button',{name:'Sign out'}));
  await waitFor(()=>expect(screen.queryByText('Studio PC')).toBeNull());
  expect(screen.queryByRole('alert')).toBeNull();
  cleanup();

  devicesApi(()=>reply({error:'Database unavailable'},503));
  render(<DesktopDevicesSettingsV2 onBack={()=>{}}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Sign out Studio PC'}));
  fireEvent.click(screen.getByRole('button',{name:'Sign out'}));
  expect((await screen.findByRole('alert')).textContent).toBe('Database unavailable');
  expect(screen.getByText('Studio PC')).toBeTruthy();
  cleanup();

  devicesApi(undefined,()=>reply({sessions:[]}));
  render(<DesktopDevicesSettingsV2 onBack={()=>{}}/>);
  expect(await screen.findByText('No computers are signed in to 1CE Desktop.')).toBeTruthy();
 });

 it('opens from Settings and from a ?section=desktop-devices link',async()=>{
  devicesApi();
  const user={id:42,email:'owner@example.test',name:'Owner',picture:null,username:'owner'} as AccountUserV2;
  const settings=()=><AccountSettingsV2 user={user} onUserChange={()=>{}} onViewProfile={()=>{}} onLogout={async()=>{}} theme="original" themeSaving={false} themeError="" onThemeChange={async()=>{}} onThemePreview={()=>{}} onThemePreviewEnd={()=>{}}/>;
  render(settings());
  fireEvent.click(screen.getByRole('button',{name:'Desktop devices'}));
  expect(await screen.findByText('Studio PC')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Back to Settings'}));
  expect(screen.queryByText('Studio PC')).toBeNull();
  cleanup();

  window.history.replaceState(null,'','/settings?section=desktop-devices');
  render(settings());
  expect(await screen.findByText('Studio PC')).toBeTruthy();
 });
});
