// T225: failed sign-in alerts in the bell. The server sends `alerts` to admins only.
import React from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import NotificationsBellV2 from '../../src/notifications-bell-v2';

const ago=(minutes:number)=>new Date(Date.now()-minutes*60000).toISOString();
const play=(id:string,minutes:number)=>({id,event:'play',kind:'pack',projectId:'p',projectTitle:'Sample Pack',beatTitle:null,seconds:null,viewer:{username:'listener'+id,name:null},createdAt:ago(minutes)});
const alert=(id:string,reason:string,moreThan:number,minutes:number,unread:boolean)=>({id,reason,moreThan,minutes:60,createdAt:ago(minutes),unread});
function serve(body:object){
 const calls:string[]=[];
 vi.stubGlobal('fetch',vi.fn(async(input:unknown,init:RequestInit={})=>{
  calls.push((init.method??'GET')+' '+new URL(String(input)).pathname);
  return new Response(JSON.stringify(body),{status:200,headers:{'Content-Type':'application/json'}});
 }));
 render(<NotificationsBellV2 userId={1} onNavigate={()=>{}}/>);
 return calls;
}
const rows=()=>[...document.querySelectorAll('.v2-notification')];
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it('admin: alerts join the list by time, add to the count, and open the audit log',async()=>{
 const calls=serve({unread:2,items:[play('1',5),play('2',30)],alerts:[alert('login-9','account',50,10,true),alert('login-8','total',200,600,false)]});
 fireEvent.click(await screen.findByRole('button',{name:'Notifications, 3 unread'}));
 expect(rows().map(row=>row.querySelector('.v2-notification-body')!.textContent)).toEqual(['@listener1 played Sample Pack',
  'Many failed sign-ins on one accountMore than 50 in 60 minutes','@listener2 played Sample Pack','Many failed sign-ins across all accountsMore than 200 in 60 minutes']);
 expect(rows()[1].getAttribute('href')).toBe('https://admin.1ce.lol/#audit');
 expect(calls).toContain('POST /api/notifications/seen');
 expect(screen.getByRole('button',{name:'Notifications'})).toBeTruthy();
});

it('admin: an unread alert alone still counts, shows and is marked as seen',async()=>{
 const calls=serve({unread:0,items:[],alerts:[alert('login-9','total',200,1,true)]});
 fireEvent.click(await screen.findByRole('button',{name:'Notifications, 1 unread'}));
 expect(rows().length).toBe(1);
 expect(screen.queryByText('No activity yet')).toBeNull();
 expect(calls).toContain('POST /api/notifications/seen');
});

it('everyone else: no field, same count, order and list as before',async()=>{
 serve({unread:1,items:[play('2',30),play('1',5)]});
 fireEvent.click(await screen.findByRole('button',{name:'Notifications, 1 unread'}));
 expect(rows().map(row=>row.querySelector('b')!.textContent)).toEqual(['@listener2','@listener1']);
 expect(document.body.textContent).not.toContain('failed sign-ins');
});
