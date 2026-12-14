// T163: Settings > API keys in happy-dom; a fetch stub answers the key routes.
import React from 'react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import ApiKeysSettingsV2,{type ApiKeyV2} from '../../src/api-keys-settings-v2';
import AccountSettingsV2 from '../../src/account-settings-v2';
import type {AccountUserV2} from '../../src/account-identity-v2';

const KEYS='https://api.test/api/account/api-keys';
const OLD:ApiKeyV2={id:3,name:'Old script',scope:'read',hint:'a1b2',createdAt:'2026-12-01T10:00:00.000Z',lastUsedAt:null};
const NEW_KEY='1ce_'+'c'.repeat(60)+'9f8e';
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});

function api(routes:{list?:()=>Response;create?:()=>Response;remove?:()=>Response}={}){
 const calls:Array<{method:string;url:string;body:unknown;credentials?:RequestCredentials}>=[];
 const fetch=vi.fn(async(input:RequestInfo,init:RequestInit={})=>{
  const url=String(input),method=init.method||'GET';
  calls.push({method,url,body:init.body?JSON.parse(String(init.body)):null,credentials:init.credentials});
  if(url===KEYS&&method==='GET')return routes.list?.()??reply({keys:[OLD],limit:10});
  if(url===KEYS&&method==='POST')return routes.create?.()??reply({key:NEW_KEY,apiKey:{id:4,name:'Upload script',scope:'read_write',hint:'9f8e',createdAt:'2026-12-14T10:00:00.000Z',lastUsedAt:null}},201);
  if(url===KEYS+'/3'&&method==='DELETE')return routes.remove?.()??reply({ok:true});
  return reply({error:'Not found'},404);
 });
 vi.stubGlobal('fetch',fetch);
 return calls;
}

afterEach(()=>{cleanup();window.history.replaceState(null,'','/');});

describe('Settings > API keys',()=>{
 it('lists keys, creates a Read & write key, shows it once and copies it',async()=>{
  const calls=api();
  const writeText=vi.spyOn(navigator.clipboard,'writeText').mockResolvedValue(undefined);
  render(<ApiKeysSettingsV2 onBack={()=>{}}/>);
  expect(await screen.findByText('Old script')).toBeTruthy();
  expect(screen.getByText('1 of 10')).toBeTruthy();
  expect(screen.getByText('1ce_…a1b2')).toBeTruthy();
  expect(screen.getByText('Read only',{selector:'small',exact:false})).toBeTruthy();
  expect(screen.getByText('Never used',{exact:false})).toBeTruthy();
  expect((screen.getByLabelText(/Read only/) as HTMLInputElement).checked).toBe(true);

  fireEvent.change(screen.getByLabelText('Name'),{target:{value:'  Upload script '}});
  fireEvent.click(screen.getByLabelText(/Read & write/));
  fireEvent.click(screen.getByRole('button',{name:'Create key'}));
  expect(await screen.findByText(NEW_KEY)).toBeTruthy();
  expect(screen.getByText('Upload script is ready')).toBeTruthy();
  const create=calls.find(call=>call.method==='POST');
  expect(create).toMatchObject({url:KEYS,body:{name:'Upload script',scope:'read_write'},credentials:'include'});
  expect(screen.getByText('2 of 10')).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Create key'})).toBeNull();

  fireEvent.click(screen.getByRole('button',{name:'Copy key'}));
  await waitFor(()=>expect(writeText).toHaveBeenCalledWith(NEW_KEY));
  expect(await screen.findByRole('button',{name:'Copied'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Done'}));
  expect(screen.queryByText(NEW_KEY)).toBeNull();
  expect(screen.getByRole('button',{name:'Create key'})).toBeTruthy();
  expect(screen.getByText('Read & write',{selector:'small',exact:false})).toBeTruthy();
 });

 it('deletes a key only after confirming',async()=>{
  const calls=api();
  render(<ApiKeysSettingsV2 onBack={()=>{}}/>);
  await screen.findByText('Old script');
  fireEvent.click(screen.getByRole('button',{name:'Delete Old script'}));
  fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
  expect(calls.some(call=>call.method==='DELETE')).toBe(false);
  fireEvent.click(screen.getByRole('button',{name:'Delete Old script'}));
  fireEvent.click(screen.getByRole('button',{name:'Delete key'}));
  await waitFor(()=>expect(screen.queryByText('Old script')).toBeNull());
  expect(calls.filter(call=>call.method==='DELETE').map(call=>call.url)).toEqual([KEYS+'/3']);
  expect(screen.getByText('No keys yet.')).toBeTruthy();
  expect(screen.getByText('0 of 10')).toBeTruthy();
 });

 it('needs a name, shows the API error and stops at the limit',async()=>{
  const calls=api({create:()=>reply({error:'Too many new keys. Try again in an hour.'},429)});
  render(<ApiKeysSettingsV2 onBack={()=>{}}/>);
  await screen.findByText('Old script');
  fireEvent.click(screen.getByRole('button',{name:'Create key'}));
  expect(screen.getByRole('alert').textContent).toBe('Give the key a name.');
  expect(calls.some(call=>call.method==='POST')).toBe(false);
  fireEvent.change(screen.getByLabelText('Name'),{target:{value:'Script'}});
  fireEvent.click(screen.getByRole('button',{name:'Create key'}));
  await waitFor(()=>expect(screen.getByRole('alert').textContent).toBe('Too many new keys. Try again in an hour.'));
  expect(screen.queryByText(NEW_KEY)).toBeNull();
  cleanup();

  const ten=Array.from({length:10},(_,index)=>({...OLD,id:index+10,name:'Key '+index}));
  api({list:()=>reply({keys:ten,limit:10})});
  render(<ApiKeysSettingsV2 onBack={()=>{}}/>);
  expect(await screen.findByText('10 of 10')).toBeTruthy();
  expect(screen.getByText(/Delete one to create another/)).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Create key'})).toBeNull();
 });

 it('opens from Settings and from a ?section=api-keys link',async()=>{
  api();
  const user={id:42,email:'owner@example.test',name:'Owner',picture:null,username:'owner'} as AccountUserV2;
  const settings=()=><AccountSettingsV2 user={user} onUserChange={()=>{}} onViewProfile={()=>{}} onLogout={async()=>{}} theme="original" themeSaving={false} themeError="" onThemeChange={async()=>{}} onThemePreview={()=>{}} onThemePreviewEnd={()=>{}}/>;
  render(settings());
  fireEvent.click(screen.getByRole('button',{name:'API keys'}));
  expect(await screen.findByText('Old script')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Back to Settings'}));
  expect(screen.queryByText('Old script')).toBeNull();
  expect(screen.getByRole('button',{name:'API keys'})).toBeTruthy();
  cleanup();

  window.history.replaceState(null,'','/settings?section=api-keys');
  render(settings());
  expect(await screen.findByText('Old script')).toBeTruthy();
 });
});
