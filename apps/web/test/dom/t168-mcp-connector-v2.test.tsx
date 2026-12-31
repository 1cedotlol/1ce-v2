// T168: the page where a person connects Claude, ChatGPT or Muse to 1CE (MCP OAuth consent)
// and Settings > Connected apps, in happy-dom; a fetch stub answers the API.
import React from 'react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import McpAuthorizeConsent from '../../src/mcp-authorize-consent';
import ConnectedAppsSettingsV2,{type ConnectedAppV2} from '../../src/connected-apps-settings-v2';
import AccountSettingsV2 from '../../src/account-settings-v2';
import type {AccountUserV2} from '../../src/account-identity-v2';

const OAUTH={client_id:'mcp_c_test',redirect_uri:'https://claude.ai/api/mcp/auth_callback',response_type:'code',
 code_challenge:'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',code_challenge_method:'S256',state:'st-1',scope:'read write',resource:'https://api.test/mcp'};
const ENTRY='/app/mcp-authorize?'+new URLSearchParams(OAUTH).toString();
const CONTEXT_URL='https://api.test/oauth/authorize/context?'+new URLSearchParams(OAUTH).toString();
const DECISION='https://api.test/oauth/authorize/decision';
const CONNECTIONS='https://api.test/api/account/mcp-connections';
const context=(options=['read','read_write'],name='Claude')=>({client:{name,redirectHost:'claude.ai',redirectLabel:'Claude'},
 account:{id:42,email:'owner@example.test',name:'Owner'},scope:{requested:'read_write',max:'read_write',options},share:{available:options.includes('read_write')},resource:'https://api.test/mcp'});
const CLAUDE:ConnectedAppV2={id:'b3c1e1f0-6a5e-4c55-9a33-1f2e3d4c5b6a',appName:'Claude',scope:'read_write',share:false,createdAt:'2026-12-01T10:00:00.000Z',lastUsedAt:'2026-12-18T10:00:00.000Z'};
const CHATGPT:ConnectedAppV2={...CLAUDE,id:'0a3c4b6d-1e2f-4a5b-8c7d-9e0f1a2b3c4d',appName:'ChatGPT',scope:'read'};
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
const consentApi=({ctx=()=>reply(context()),decide=()=>reply({redirect:'https://claude.ai/api/mcp/auth_callback?code=abc&state=st-1'})}:{ctx?:()=>Response;decide?:()=>Response}={})=>
 api((url,method)=>url===CONTEXT_URL&&method==='GET'?ctx():url===DECISION&&method==='POST'?decide():undefined);
const openConsent=(entry=ENTRY)=>render(<MemoryRouter initialEntries={[entry]}><McpAuthorizeConsent/></MemoryRouter>);
const stubReplace=()=>vi.spyOn(window.location,'replace').mockImplementation(()=>{});

afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();window.history.replaceState(null,'','/');});

describe('Connect an app (MCP consent)',()=>{
 it('starts on Read only and sends the picked permission apart from the app request',async()=>{
  const calls=consentApi(),replace=stubReplace();
  openConsent();
  expect(await screen.findByText('owner@example.test')).toBeTruthy();
  expect(screen.getByRole('heading',{name:'Connect Claude'})).toBeTruthy();
  expect((screen.getByRole('radio',{name:/Read only/}) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'Allow'}));
  await waitFor(()=>expect(replace).toHaveBeenCalledWith('https://claude.ai/api/mcp/auth_callback?code=abc&state=st-1'));
  expect(calls.find(call=>call.method==='POST')).toEqual({method:'POST',url:DECISION,body:{...OAUTH,decision:'approve',grant:'read',share:false},credentials:'include'});
  cleanup();

  const again=consentApi();stubReplace();
  openConsent();
  await screen.findByText('owner@example.test');
  fireEvent.click(screen.getByRole('radio',{name:/Read and organize/}));
  fireEvent.click(screen.getByRole('button',{name:'Allow'}));
  await waitFor(()=>expect(again.some(call=>call.method==='POST')).toBe(true));
  expect(again.find(call=>call.method==='POST')?.body).toEqual({...OAUTH,decision:'approve',grant:'read_write',share:false});
 });

 it('hides Read and organize when the app asked to read, and names a self-described app',async()=>{
  consentApi({ctx:()=>reply(context(['read'],'Totally Claude'))});
  openConsent();
  expect(await screen.findByText('owner@example.test')).toBeTruthy();
  expect(screen.queryByRole('radio',{name:/Read and organize/})).toBeNull();
  expect(screen.getByText('Totally Claude',{exact:false})).toBeTruthy();
 });

 it('names Muse, and Read and organize alone promises no links or MP3s',async()=>{
  consentApi({ctx:()=>reply({...context(undefined,'Muse'),client:{name:'Muse',redirectHost:'agent.meta.ai',redirectLabel:'Muse'}})});
  openConsent();
  expect(await screen.findByRole('heading',{name:'Connect Muse'})).toBeTruthy();
  expect(screen.queryByRole('radio',{name:/MP3|share links/})).toBeNull();
 });

 it('T229: Share and download is a separate choice, off by default, only with Read and organize',async()=>{
  const calls=consentApi();stubReplace();
  openConsent();
  await screen.findByText('owner@example.test');
  const box=()=>screen.queryByRole('checkbox',{name:/Share and download/}) as HTMLInputElement|null;
  expect(box()).toBeNull();
  fireEvent.click(screen.getByRole('radio',{name:/Read and organize/}));
  expect(box()!.checked).toBe(false);
  fireEvent.click(box()!);
  expect(box()!.checked).toBe(true);
  fireEvent.click(screen.getByRole('radio',{name:/Read only/}));
  expect(box()).toBeNull();
  fireEvent.click(screen.getByRole('radio',{name:/Read and organize/}));
  expect(box()!.checked).toBe(false);
  fireEvent.click(box()!);
  fireEvent.click(screen.getByRole('button',{name:'Allow'}));
  await waitFor(()=>expect(calls.some(call=>call.method==='POST')).toBe(true));
  expect(calls.find(call=>call.method==='POST')?.body).toEqual({...OAUTH,decision:'approve',grant:'read_write',share:true});
 });

 it('T229: an API that does not know Share and download is never offered it',async()=>{
  const {share:_,...old}=context();
  const calls=consentApi({ctx:()=>reply(old)});stubReplace();
  openConsent();
  await screen.findByText('owner@example.test');
  fireEvent.click(screen.getByRole('radio',{name:/Read and organize/}));
  expect(screen.queryByRole('checkbox')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Allow'}));
  await waitFor(()=>expect(calls.some(call=>call.method==='POST')).toBe(true));
  expect(calls.find(call=>call.method==='POST')?.body).toEqual({...OAUTH,decision:'approve',grant:'read_write'});
 });

 it('Cancel sends no permission, works signed out, and Sign in shows until the session is back',async()=>{
  let signedIn=false;
  const calls=consentApi({ctx:()=>signedIn?reply(context()):reply({error:'login_required'},401),
   decide:()=>reply({redirect:'https://claude.ai/api/mcp/auth_callback?error=access_denied&state=st-1'})}),replace=stubReplace();
  openConsent();
  const link=await screen.findByRole('link',{name:'Sign in'});
  expect(link.getAttribute('href')).toBe('/login');
  expect(screen.queryByRole('button',{name:'Allow'})).toBeNull();
  signedIn=true;
  fireEvent.focus(window);
  expect(await screen.findByText('owner@example.test')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
  await waitFor(()=>expect(replace).toHaveBeenCalledWith('https://claude.ai/api/mcp/auth_callback?error=access_denied&state=st-1'));
  expect(calls.find(call=>call.method==='POST')?.body).toEqual({...OAUTH,decision:'deny'});
 });

 it('stops on broken, refused or blocked requests without asking for a code',async()=>{
  for(const entry of [ENTRY.replace('client_id=mcp_c_test&',''),ENTRY.replace(/code_challenge=[^&]+&/,'')]){
   const calls=consentApi();
   openConsent(entry);
   expect(screen.getByText('This connection request is not valid anymore. Start again from the app.')).toBeTruthy();
   expect(screen.queryByRole('button')).toBeNull();
   expect(calls).toEqual([]);
   cleanup();
  }
  consentApi({ctx:()=>reply({error:'invalid_request'},400)});
  openConsent();
  expect(await screen.findByText('This connection request is not valid anymore. Start again from the app.')).toBeTruthy();
  cleanup();

  consentApi({ctx:()=>reply({error:'access_denied'},403)});
  openConsent();
  expect(await screen.findByText("This account can't connect apps to 1CE.")).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Allow'})).toBeNull();
  cleanup();

  const replace=stubReplace();
  consentApi({decide:()=>reply({error:'server_error'},500)});
  openConsent();
  await screen.findByText('owner@example.test');
  fireEvent.click(screen.getByRole('button',{name:'Allow'}));
  expect((await screen.findByRole('alert')).textContent).toBe('Unable to connect the app. Start again from the app.');
  expect(replace).not.toHaveBeenCalled();
 });
});

describe('Settings > Connected apps',()=>{
 const appsApi=(remove:()=>Response=()=>reply({ok:true}),list:()=>Response=()=>reply({serverUrl:'https://mcp.example.test/mcp',connections:[CLAUDE,CHATGPT],
  activity:[{id:'1',appName:'Claude',tool:'create_pack',summary:'Created pack “Summer”',itemCount:1,createdAt:'2026-12-18T10:00:00.000Z'}]}))=>
  api((url,method)=>url===CONNECTIONS&&method==='GET'?list():url.startsWith(CONNECTIONS+'/')&&method==='DELETE'?remove():undefined);

 it('lists apps with their permission and activity, and disconnects only after confirming',async()=>{
  const calls=appsApi();
  render(<ConnectedAppsSettingsV2 onBack={()=>{}}/>);
  expect(await screen.findByText('Read and organize · Connected Dec 01, 2026 · Last used Dec 18, 2026')).toBeTruthy();
  expect(screen.getByText('Read only · Connected Dec 01, 2026 · Last used Dec 18, 2026')).toBeTruthy();
  expect(screen.getByText('Claude · Created pack “Summer”')).toBeTruthy();
  expect(screen.getByText('https://mcp.example.test/mcp')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Disconnect Claude'}));
  expect(screen.getByText('Disconnect Claude? It loses access to your library at once.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
  expect(calls.some(call=>call.method==='DELETE')).toBe(false);
  fireEvent.click(screen.getByRole('button',{name:'Disconnect Claude'}));
  fireEvent.click(screen.getByRole('button',{name:'Disconnect'}));
  await waitFor(()=>expect(calls.filter(call=>call.method==='DELETE').map(call=>[call.url,call.credentials])).toEqual([[CONNECTIONS+'/'+CLAUDE.id,'include']]));
 });

 it('T229: turns Share and download on and off on the same connection, never on a Read only one',async()=>{
  let answer=(share:boolean)=>reply({ok:true,connection:{...CLAUDE,share}});
  const calls:Call[]=[];
  vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo,init:RequestInit={})=>{
   const url=String(input),method=init.method||'GET',body=init.body?JSON.parse(String(init.body)):null;
   calls.push({method,url,body,credentials:init.credentials});
   return method==='PATCH'?answer(body.share):reply({connections:[CLAUDE,CHATGPT],activity:[]});
  }));
  render(<ConnectedAppsSettingsV2 onBack={()=>{}}/>);
  const toggle=await screen.findByRole('switch',{name:'Share and download for Claude'}) as HTMLButtonElement;
  expect(screen.getAllByRole('switch')).toHaveLength(1);
  const press=async(on:boolean)=>{fireEvent.click(toggle);await waitFor(()=>{expect(toggle.getAttribute('aria-checked')).toBe(String(on));expect(toggle.disabled).toBe(false);});};
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  await press(true);await press(false);
  expect(calls.filter(call=>call.method==='PATCH')).toEqual([true,false].map(share=>({method:'PATCH',url:CONNECTIONS+'/'+CLAUDE.id,body:{share},credentials:'include'})));

  answer=()=>reply({error:'Database unavailable'},503);
  fireEvent.click(toggle);
  expect((await screen.findByRole('alert')).textContent).toBe('Database unavailable');
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  answer=()=>reply({error:'Connection not found'},404);
  fireEvent.click(toggle);
  await waitFor(()=>expect(screen.queryByText('Claude')).toBeNull());
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('ChatGPT')).toBeTruthy();
 });

 it('drops an app already disconnected, shows other errors and an empty list',async()=>{
  appsApi(()=>reply({error:'Connection not found'},404),()=>reply({connections:[CLAUDE],activity:[]}));
  render(<ConnectedAppsSettingsV2 onBack={()=>{}}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Disconnect Claude'}));
  fireEvent.click(screen.getByRole('button',{name:'Disconnect'}));
  await waitFor(()=>expect(screen.queryByRole('button',{name:'Disconnect'})).toBeNull());
  expect(screen.queryByRole('alert')).toBeNull();
  cleanup();

  appsApi(()=>reply({error:'Database unavailable'},503));
  render(<ConnectedAppsSettingsV2 onBack={()=>{}}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Disconnect Claude'}));
  fireEvent.click(screen.getByRole('button',{name:'Disconnect'}));
  expect((await screen.findByRole('alert')).textContent).toBe('Database unavailable');
  cleanup();

  appsApi(undefined,()=>reply({connections:[],activity:[]}));
  render(<ConnectedAppsSettingsV2 onBack={()=>{}}/>);
  expect(await screen.findByText('No apps are connected to your library.')).toBeTruthy();
  expect(screen.getByText('Nothing yet. Changes made by connected apps show up here.')).toBeTruthy();
  expect(screen.getByText('https://api.test/mcp')).toBeTruthy();
 });

 it('opens from Settings and from a ?section=connected-apps link',async()=>{
  appsApi();
  const user={id:42,email:'owner@example.test',name:'Owner',picture:null,username:'owner'} as AccountUserV2;
  const settings=()=><AccountSettingsV2 user={user} onUserChange={()=>{}} onViewProfile={()=>{}} onLogout={async()=>{}} theme="original" themeSaving={false} themeError="" onThemeChange={async()=>{}} onThemePreview={()=>{}} onThemePreviewEnd={()=>{}}/>;
  render(settings());
  fireEvent.click(screen.getByRole('button',{name:'Connected apps'}));
  expect(await screen.findByRole('button',{name:'Disconnect Claude'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Back to Settings'}));
  expect(screen.queryByRole('button',{name:'Disconnect Claude'})).toBeNull();
  cleanup();

  window.history.replaceState(null,'','/settings?section=connected-apps');
  render(settings());
  expect(await screen.findByRole('button',{name:'Disconnect Claude'})).toBeTruthy();
 });
});
