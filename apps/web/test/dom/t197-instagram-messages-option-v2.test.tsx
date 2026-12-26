// T197: the optional DM permission inside "Connect" for Instagram in 1CE Upload; a fetch stub answers the API.
import React from 'react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import MultiPlatformUploadV2 from '../../src/multi-platform-upload-v2';

const AUTH='https://api.test/auth/instagram/start?state=igpub_'+'b'.repeat(43);
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
type Call={method:string;path:string;body:unknown;credentials?:RequestCredentials};
function api({inbox=()=>status(),connect=()=>reply({url:AUTH}),connected=false}:{inbox?:()=>Response|Promise<Response>;connect?:()=>Response;connected?:boolean}={}){
 const calls:Call[]=[];
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo,init:RequestInit={})=>{
  const path=String(input).replace('https://api.test',''),method=init.method||'GET';
  calls.push({method,path,body:init.body?JSON.parse(String(init.body)):null,credentials:init.credentials});
  if(path==='/api/publishing/status')return reply({available:true,connected:false,jobs:[],
   instagram:{available:true,connected,username:connected?'demo.producer':null,publishingEnabled:true}});
  if(path==='/api/instagram/inbox/status')return inbox();
  if(path==='/api/publishing/instagram/connect')return connect();
  return reply({error:'not_found'},404);
 }));
 return calls;
}
const status=(o:object={})=>reply({available:true,connected:false,username:null,messagesGranted:false,...o});
const option=()=>screen.queryByRole('checkbox',{name:/Also read my DMs in 1CE Desktop/});
const asked=(calls:Call[])=>calls.filter(c=>c.path==='/api/instagram/inbox/status').length;
const connects=(calls:Call[])=>calls.filter(c=>c.path==='/api/publishing/instagram/connect');
const account=()=>[...document.querySelectorAll('.onece-multi-destination-row')].find(x=>x.textContent?.includes('Instagram'))!
 .querySelector<HTMLButtonElement>('.onece-multi-destination-account')!;
async function openPicker(){
 const assign=vi.spyOn(window.location,'assign').mockImplementation(()=>{});
 render(<MultiPlatformUploadV2 userId={7} active initialAudio={null} initialTitle="" onBack={()=>{}}/>);
 fireEvent.click(screen.getByRole('button',{name:/^Destinations/}));
 await waitFor(()=>expect(account().disabled).toBe(false));
 return assign;
}

afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});

describe('Instagram messages option',()=>{
 it('opens unchecked after Connect and asks for the messages only when checked',async()=>{
  const calls=api(),assign=await openPicker();
  expect(option()).toBeNull();
  expect(asked(calls)).toBe(0);
  fireEvent.click(account());
  await waitFor(()=>expect(option()).toBeTruthy());
  expect(option()!.getAttribute('aria-checked')).toBe('false');
  expect(connects(calls)).toHaveLength(0);
  fireEvent.click(option()!);
  expect(option()!.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(screen.getByRole('button',{name:'Continue'}));
  await waitFor(()=>expect(assign).toHaveBeenCalledWith(AUTH));
  expect(connects(calls)).toMatchObject([{method:'POST',body:{messages:true},credentials:'include'}]);
 });

 it('connects as before when it stays unchecked',async()=>{
  const calls=api(),assign=await openPicker();
  fireEvent.click(account());
  await waitFor(()=>expect(option()).toBeTruthy());
  fireEvent.click(screen.getByRole('button',{name:'Continue'}));
  await waitFor(()=>expect(assign).toHaveBeenCalledWith(AUTH));
  expect(connects(calls).map(c=>c.body)).toEqual([{}]);
 });

 it('forgets the choice when the list closes',async()=>{
  api();await openPicker();
  fireEvent.click(account());
  await waitFor(()=>expect(option()).toBeTruthy());
  fireEvent.click(option()!);
  fireEvent.keyDown(document,{key:'Escape'});
  fireEvent.click(screen.getByRole('button',{name:/^Destinations/}));
  expect(option()).toBeNull();
  fireEvent.click(account());
  await waitFor(()=>expect(option()).toBeTruthy());
  expect(option()!.getAttribute('aria-checked')).toBe('false');
 });

 it('does nothing when the list closes before the answer',async()=>{
  let answer=(_:Response)=>{};
  const calls=api({inbox:()=>new Promise(resolve=>{answer=resolve;})}),assign=await openPicker();
  fireEvent.click(account());
  await waitFor(()=>expect(asked(calls)).toBe(1));
  fireEvent.keyDown(document,{key:'Escape'});
  answer(status({available:false}));
  await new Promise(resolve=>setTimeout(resolve,20));
  expect(connects(calls)).toHaveLength(0);
  expect(assign).not.toHaveBeenCalled();
 });

 it.each([
  ['the account is not in the test',()=>status({available:false})],
  ['the server does not have the route yet',()=>reply({error:'not_found'},404)],
  ['the answer is not valid',()=>new Response('<html>',{status:200})]
 ])('goes straight to Instagram when %s',async(_name,inbox)=>{
  const calls=api({inbox}),assign=await openPicker();
  fireEvent.click(account());
  await waitFor(()=>expect(assign).toHaveBeenCalledWith(AUTH));
  expect(connects(calls).map(c=>c.body)).toEqual([{}]);
  expect(option()).toBeNull();
 });

 it('shows nothing new to someone already connected',async()=>{
  const calls=api({connected:true,inbox:()=>status({connected:true})});
  await openPicker();
  expect(account().textContent).toBe('Disconnect');
  expect(option()).toBeNull();
  expect(document.body.textContent).not.toMatch(/DMs|Allow messages/);
  expect(asked(calls)).toBe(0);
 });

 it('explains a refused request and never leaves the page',async()=>{
  api({connect:()=>reply({error:'instagram_messages_unavailable'},403)});
  const assign=await openPicker();
  fireEvent.click(account());
  await waitFor(()=>expect(option()).toBeTruthy());
  fireEvent.click(option()!);
  fireEvent.click(screen.getByRole('button',{name:'Continue'}));
  expect(await screen.findByText('Reading Instagram messages is not enabled for this account yet.')).toBeTruthy();
  expect(assign).not.toHaveBeenCalled();
 });

 it('does not follow a link outside 1CE',async()=>{
  api({connect:()=>reply({url:'https://evil.invalid/auth/instagram/start?state=igpub_'+'b'.repeat(43)})});
  const assign=await openPicker();
  fireEvent.click(account());
  await waitFor(()=>expect(option()).toBeTruthy());
  fireEvent.click(screen.getByRole('button',{name:'Continue'}));
  expect(await screen.findByText('Invalid authorization URL')).toBeTruthy();
  expect(assign).not.toHaveBeenCalled();
 });
});
