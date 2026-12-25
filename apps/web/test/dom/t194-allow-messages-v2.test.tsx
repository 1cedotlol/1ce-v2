// T194: "Allow messages" under the Instagram destination of 1CE Upload; a fetch stub answers the API.
import React from 'react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import MultiPlatformUploadV2 from '../../src/multi-platform-upload-v2';

const AUTH='https://api.test/auth/instagram/start?state=igpub_'+'b'.repeat(43);
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
type Call={method:string;path:string;body:unknown;credentials?:RequestCredentials};
function api({inbox,connect=()=>reply({url:AUTH}),connected=true}:{inbox:()=>Response;connect?:()=>Response;connected?:boolean}){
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
const status=(o:object={})=>reply({available:true,connected:true,username:'demo.producer',messagesGranted:false,...o});
const allow=()=>screen.queryByRole('button',{name:'Allow messages'});
async function openPicker(calls:Call[]){
 render(<MultiPlatformUploadV2 userId={7} active initialAudio={null} initialTitle="" onBack={()=>{}}/>);
 await waitFor(()=>expect(calls.some(c=>c.path==='/api/instagram/inbox/status')).toBe(true));
 fireEvent.click(screen.getByRole('button',{name:/^Destinations/}));
 await screen.findByRole('button',{name:'Disconnect'}).catch(()=>null);
}

afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});

describe('Instagram messages permission',()=>{
 it('asks Instagram for the messages permission in the same tab',async()=>{
  const calls=api({inbox:()=>status()}),assign=vi.spyOn(window.location,'assign').mockImplementation(()=>{});
  await openPicker(calls);
  await waitFor(()=>expect(allow()).toBeTruthy());
  fireEvent.click(allow()!);
  await waitFor(()=>expect(assign).toHaveBeenCalledWith(AUTH));
  const post=calls.find(c=>c.path==='/api/publishing/instagram/connect')!;
  expect(post).toMatchObject({method:'POST',body:{messages:true},credentials:'include'});
 });

 it('says when messages are already allowed',async()=>{
  await openPicker(api({inbox:()=>status({messagesGranted:true})}));
  expect(await screen.findByText('Messages allowed')).toBeTruthy();
  expect(allow()).toBeNull();
 });

 it.each([
  ['the account is not in the test',()=>status({available:false})],
  ['the server does not have the route yet',()=>reply({error:'not_found'},404)],
  ['the answer is not valid',()=>new Response('<html>',{status:200})]
 ])('shows nothing when %s',async(_name,inbox)=>{
  await openPicker(api({inbox}));
  expect(screen.getByRole('button',{name:'Disconnect'})).toBeTruthy();
  expect(allow()).toBeNull();
  expect(screen.queryByText('Read your DMs in 1CE Desktop')).toBeNull();
 });

 it('explains a refused request and never leaves the page',async()=>{
  const calls=api({inbox:()=>status(),connect:()=>reply({error:'instagram_messages_unavailable'},403)});
  const assign=vi.spyOn(window.location,'assign').mockImplementation(()=>{});
  await openPicker(calls);
  await waitFor(()=>expect(allow()).toBeTruthy());
  fireEvent.click(allow()!);
  expect(await screen.findByText('Reading Instagram messages is not enabled for this account yet.')).toBeTruthy();
  expect(assign).not.toHaveBeenCalled();
 });

 it('does not follow a link outside 1CE',async()=>{
  const calls=api({inbox:()=>status(),connect:()=>reply({url:'https://evil.invalid/auth/instagram/start?state=igpub_'+'b'.repeat(43)})});
  const assign=vi.spyOn(window.location,'assign').mockImplementation(()=>{});
  await openPicker(calls);
  await waitFor(()=>expect(allow()).toBeTruthy());
  fireEvent.click(allow()!);
  expect(await screen.findByText('Invalid authorization URL')).toBeTruthy();
  expect(assign).not.toHaveBeenCalled();
 });
});
