// T222: the owner's Dashboard. The order in Settings, where a notification
// goes, and the states of the page, against a stub of the T221 contract.
import React from 'react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {MemoryRouter,useLocation} from 'react-router-dom';
import AccountSettingsV2 from '../../src/account-settings-v2';
import DashboardV2 from '../../src/dashboard-v2';
import NotificationsBellV2 from '../../src/notifications-bell-v2';
import WorkspaceV2 from '../../src/workspace-v1';
import type {AccountUserV2} from '../../src/account-identity-v2';

const user={id:7,name:'Sample Artist',username:'sample.artist',email:null,picture:null,role:'user'} as unknown as AccountUserV2;
const PACK='11111111-1111-4111-8111-111111111111';
const totals=(value:number,listenedSeconds:number|null=null)=>({opens:value,plays:value,listenedSeconds,downloads:value,comments:value,uploads:0,contacts:value});
const project={kind:'pack',id:PACK,title:'Sample Pack',active:true,notify:true,opens:4,plays:3,downloads:1,comments:0,uploads:2,lastAt:'2026-12-29T12:00:00Z'};
const summary=(days=30)=>({days,timeZone:'America/Sao_Paulo',totals:totals(6),previous:totals(4),projects:[project],
 daily:Array.from({length:days},(_,index)=>({date:new Date(Date.UTC(2026,11,30-days+1+index)).toISOString().slice(0,10),opens:0,plays:index===days-1?3:index===0?1:0,downloads:0}))});
const event=(id:string,more={})=>({id,event:'play',kind:'pack',projectId:PACK,projectTitle:'Sample Pack',beatId:null,beatTitle:'Sample Beat '+id,seconds:40,duration:90,listenedSeconds:31,recipient:null,contact:null,viewer:{username:'listener'+id,name:null},createdAt:'2026-12-29T12:00:00Z',...more});

type Call={method:string;path:string;query:URLSearchParams;body:any};
type Answer={status?:number;body:unknown};
/** `answer` replaces the default reply of a route. */
function serve(answer:(call:Call)=>Answer|undefined=()=>undefined){
 const calls:Call[]=[];
 vi.stubGlobal('fetch',vi.fn(async(input:unknown,init:RequestInit={})=>{
  const url=new URL(String(input)),call={method:(init.method??'GET').toUpperCase(),path:url.pathname,query:url.searchParams,body:typeof init.body==='string'?JSON.parse(init.body):undefined};
  calls.push(call);
  const {status=200,body}=answer(call)??(call.path==='/api/dashboard'?{body:summary(Number(call.query.get('days')))}
   :call.path==='/api/dashboard/activity'?{body:{items:[event('1'),event('2')],nextCursor:null}}
   :call.path==='/api/notifications'?{body:{items:[event('2'),event('beta-9',{event:'beta-request',kind:null,projectId:null,projectTitle:null,beatTitle:null})],unread:0}}
   :{status:404,body:{error:'Not found'}});
  return new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
 }));
 return (path:string)=>calls.filter(call=>call.path===path);
}
const page=(eventId:string|null=null,onOpenProject=vi.fn())=>{render(<DashboardV2 userId={7} eventId={eventId} eventKey="a" onBack={()=>{}} onOpenProject={onOpenProject}/>);return onOpenProject;};
const activity=()=>within(screen.getByRole('region',{name:'Activity'}));
const button=(name:string|RegExp)=>screen.getByRole('button',{name});

beforeEach(()=>{Element.prototype.scrollIntoView=vi.fn();});
afterEach(cleanup);

describe('Ways to the Dashboard',()=>{
 it('is the first item of Settings > App, and Themes comes after Invites',()=>{
  const open=vi.fn(),none=async()=>{};
  render(<AccountSettingsV2 user={user} onUserChange={()=>{}} onViewProfile={()=>{}} onOpenDashboard={open} onLogout={none} theme="original" themeSaving={false} themeError="" onThemeChange={none} onThemePreview={()=>{}} onThemePreviewEnd={()=>{}}/>);
  const labels=within(screen.getByRole('region',{name:'App'})).getAllByRole('button').map(item=>item.querySelector('.onece-account-option-label')?.textContent?.trim());
  expect(labels).toEqual(['Dashboard','Invites','Themes','API keys','Desktop devices','Connected apps']);
  fireEvent.click(button('Dashboard'));
  expect(open).toHaveBeenCalledTimes(1);
 });

 it('gives the clicked notification, opens all without one, and keeps beta requests in the admin',async()=>{
  serve();
  const go=vi.fn();
  render(<NotificationsBellV2 userId={7} onNavigate={go}/>);
  fireEvent.click(button('Notifications'));
  expect((await screen.findByRole('link',{name:/asked to join the beta/})).getAttribute('href')).toBe('https://admin.1ce.lol/');
  fireEvent.click(button(/@listener2/));
  expect(go).toHaveBeenLastCalledWith('2');
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(button('Notifications'));
  fireEvent.click(button('View all'));
  expect(go).toHaveBeenLastCalledWith();
 });

 it('goes from the bell to /app/dashboard with the event highlighted, and Back returns',async()=>{
  serve();
  const Where=()=>{const at=useLocation();return <output>{at.pathname+at.search}</output>;};
  render(<MemoryRouter initialEntries={['/app/settings']}><WorkspaceV2 user={user} initialTheme="original"/><Where/></MemoryRouter>);
  fireEvent.click(button('Notifications'));
  fireEvent.click(await screen.findByRole('button',{name:/@listener2/}));
  expect(await screen.findByText('/app/dashboard?event=2')).toBeTruthy();
  await waitFor(()=>expect(document.activeElement?.id).toBe('dashboard-event'));
  expect(document.activeElement?.textContent).toContain('@listener2');
  expect(document.title).toBe('Dashboard — 1CE');
  fireEvent.click(button('Go back'));
  expect(await screen.findByText('/app/settings')).toBeTruthy();
 });
});

describe('Summary',()=>{
 it('shows the numbers of the period, and a dash for a time that was not measured',async()=>{
  const calls=serve();
  page();
  expect(screen.getAllByText('Loading…').length).toBe(2);
  const plays=(await screen.findByText('Plays',{selector:'dt'})).parentElement!;
  expect(plays.textContent).toBe('Plays6+50% · 4 before');
  expect(screen.getByText('Time listened').parentElement!.textContent).toBe('Time listened—Measured since Dec 26');
  expect(calls('/api/dashboard')[0].query.get('days')).toBe('30');
  fireEvent.click(button('7 days'));
  await screen.findByText(/Compared with the 7 days before/);
 });

 it('reads each day of the chart with the keyboard',async()=>{
  serve();page();
  const chart=await screen.findByRole('slider',{name:'Plays per day'});
  expect(screen.getByText('Busiest day: Dec 30 · 3 plays')).toBeTruthy();
  fireEvent.keyDown(chart,{key:'Home'});
  expect(chart.getAttribute('aria-valuetext')).toBe('Dec 1 · 1 play');
  fireEvent.click(within(screen.getByRole('group',{name:'Chart data'})).getByRole('button',{name:'Opens'}));
  expect(screen.getByText('No opens in this period.')).toBeTruthy();
 });

 it('tries again after an error, without hiding the activity',async()=>{
  let fail=true;
  serve(({path})=>path==='/api/dashboard'&&fail?{status:500,body:{error:'Server is resting'}}:undefined);
  page();
  expect(await screen.findByText('Server is resting')).toBeTruthy();
  expect(await screen.findByText('@listener1')).toBeTruthy();
  fail=false;
  fireEvent.click(button('Try again'));
  expect(await screen.findByText('Most active projects')).toBeTruthy();
 });

 it('says when there is nothing yet',async()=>{
  serve(({path})=>path==='/api/dashboard'?{body:{...summary(),totals:totals(0,0),previous:totals(0,0),projects:[],daily:summary().daily.map(day=>({...day,plays:0}))}}
   :path==='/api/dashboard/activity'?{body:{items:[],nextCursor:null}}:undefined);
  page();
  expect(await screen.findByText('No project had activity in this period.')).toBeTruthy();
  expect(screen.getByText('No plays in this period.')).toBeTruthy();
  expect(screen.getByText(/^No activity yet/)).toBeTruthy();
 });
});

describe('Most active projects',()=>{
 it('asks before it turns the link off, and silences notifications at once',async()=>{
  const settings={active:true,notify:true};
  const calls=serve(({method,body})=>method==='PATCH'?{body:{settings:Object.assign(settings,body)}}:undefined);
  const open=page();
  const link=await screen.findByRole('switch',{name:'Link for Sample Pack'}),path='/api/sharing/pack/'+PACK;
  fireEvent.click(link);
  expect(screen.getByText(/Turning it on again does not give access back/)).toBeTruthy();
  expect(calls(path)).toEqual([]);
  fireEvent.click(button('Cancel'));
  expect(link.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(link);fireEvent.click(button('Turn off'));
  await waitFor(()=>expect(link.getAttribute('aria-checked')).toBe('false'));
  const notify=screen.getByRole('switch',{name:'Notifications for Sample Pack'});
  fireEvent.click(notify);
  await waitFor(()=>expect(notify.getAttribute('aria-checked')).toBe('false'));
  expect(calls(path).map(call=>call.body)).toEqual([{active:false},{notify:false}]);
  fireEvent.click(within(screen.getByRole('region',{name:'Most active projects'})).getByRole('button',{name:'Sample Pack'}));
  expect(open).toHaveBeenCalledWith('pack',PACK);
 });

 it('keeps the switch as it was when the change fails',async()=>{
  serve(({method})=>method==='PATCH'?{status:500,body:{error:'Not saved'}}:undefined);
  page();
  const notify=await screen.findByRole('switch',{name:'Notifications for Sample Pack'});
  fireEvent.click(notify);
  expect(await screen.findByText('Not saved')).toBeTruthy();
  expect(notify.getAttribute('aria-checked')).toBe('true');
 });
});

describe('Activity',()=>{
 it('filters by type and loads more with the same filter',async()=>{
  const calls=serve(({path,query})=>path!=='/api/dashboard/activity'?undefined
   :{body:query.get('cursor')?{items:[event('2'),event('3',{viewer:null})],nextCursor:null}:{items:[event('1'),event('2')],nextCursor:'next=1'}});
  page();
  await screen.findByText('@listener1');
  fireEvent.click(activity().getByRole('button',{name:'Plays'}));
  fireEvent.click(await activity().findByRole('button',{name:'Load more'}));
  expect(await activity().findByText('Someone')).toBeTruthy();
  expect(activity().getAllByRole('listitem')).toHaveLength(3);
  expect(activity().queryByRole('button',{name:'Load more'})).toBeNull();
  expect(calls('/api/dashboard/activity').map(call=>[call.query.get('type'),call.query.get('cursor')])).toEqual([[null,null],['play',null],['play','next=1']]);
 });

 it('brings an event that is older than the first page',async()=>{
  serve(({path})=>path==='/api/dashboard/activity/50'?{body:{item:event('50')}}:undefined);
  page('50');
  const row=(await screen.findByText('@listener50')).closest('li')!;
  expect(row.getAttribute('aria-current')).toBe('true');
  await waitFor(()=>expect(document.activeElement).toBe(row));
  expect(activity().getAllByRole('listitem')).toHaveLength(3);
 });

 it('tells a deleted event from one that failed to load',async()=>{
  let status=500;
  serve(({path})=>path==='/api/dashboard/activity/51'?{status,body:{error:'Activity not found'}}:undefined);
  page('51');
  expect(await screen.findByText('Unable to load the activity you opened.')).toBeTruthy();
  status=404;
  fireEvent.click(button('Try again'));
  expect(await screen.findByText(/This activity no longer exists/)).toBeTruthy();
  expect(screen.getByText('@listener1')).toBeTruthy();
 });
});
