// T199: the Activity tab of the Share window tells the owner who listened.
import React from 'react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import SharePanelV2 from '../../src/share-panel-v2';

const ID='11111111-1111-4111-8111-111111111111';
const ago=(minutes:number)=>new Date(Date.now()-minutes*60_000).toISOString();
const view={settings:{active:true,hasPassword:false,downloads:'all',comments:true,notify:true},tracks:[],people:[],stats:{plays:9,listeners:4,downloads:2,opens:12}};
const track=(title:string|null,extra={})=>({beatId:'beat-'+title,title,plays:1,listenedSeconds:60,heardSeconds:60,durationSeconds:120,percent:50,repeated:false,downloads:0,lastAt:ago(5),...extra});
const listens={retentionDays:90,truncated:false,
 tracks:[{beatId:'a',title:'Night Drive',visits:3,plays:4,listenedSeconds:245,downloads:1},{beatId:'b',title:null,visits:1,plays:1,listenedSeconds:9,downloads:0}],
 visits:[
  {id:'1',visitor:{type:'recipient',name:'Leo'},link:{recipient:'Leo'},startedAt:ago(9),lastAt:ago(5),opened:true,tracks:[
   track('Night Drive',{plays:2,listenedSeconds:181,percent:100,repeated:true}),track(null,{listenedSeconds:12,percent:null,downloads:1})]},
  {id:'2',visitor:{type:'profile',userId:3,username:'nina',name:'Nina',hasAvatar:false},link:{recipient:'Leo'},startedAt:ago(80),lastAt:ago(60),opened:true,tracks:[track('Low Tide'),track('Red Line')]},
  {id:'3',visitor:{type:'profile',userId:4,username:null,name:'Marco',hasAvatar:false},link:null,startedAt:ago(200),lastAt:ago(180),opened:false,tracks:[track('Saved Only',{plays:0,listenedSeconds:0,percent:null,downloads:1})]},
  {id:'4',visitor:{type:'anonymous'},link:{recipient:null},startedAt:ago(3000),lastAt:ago(2880),opened:true,tracks:[]}
 ]};
const activity={items:[
 {id:'1',event:'play',beatTitle:'Night Drive',viewer:null,recipient:'Leo',seconds:60,listenedSeconds:75,duration:120,createdAt:ago(5)},
 {id:'2',event:'play',beatTitle:'Old Play',viewer:null,recipient:null,seconds:98,listenedSeconds:null,duration:113,createdAt:ago(9000)}
]};

function serve(kind:'beat'|'pack',answer:()=>{status?:number;body:unknown}){
 const root='https://api.test/api/sharing/'+kind+'/'+ID,asked:string[]=[];
 vi.stubGlobal('fetch',vi.fn(async(input:unknown)=>{
  const url=String(input);asked.push(url);
  const {status=200,body}=url===root+'/listens'?answer():url===root+'/activity'?{body:activity}:{body:view};
  return new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
 }));
 return ()=>asked.filter(url=>url.endsWith('/listens')).length;
}
async function openActivity(kind:'beat'|'pack'='pack'){
 render(<SharePanelV2 project={{kind,id:ID,title:'Summer Pack'}} onClose={()=>{}} onChanged={()=>{}}/>);
 fireEvent.click(await screen.findByRole('tab',{name:'Activity'}));
}
/** Text as a person reads it: the icon spacing does not count. */
const text=(node:Element)=>(node.textContent??'').replace(/\s+/g,' ');
const visits=()=>Array.from(document.querySelectorAll<HTMLElement>('.v2-share-visit'));
const views=()=>within(screen.getByRole('group',{name:'Activity view'})).getAllByRole('button').map(node=>node.textContent);
const choose=(name:string)=>fireEvent.click(screen.getByRole('button',{name}));

afterEach(cleanup);

describe('Share window: who listened',()=>{
 it('shows each visit with the time really listened, repeats and downloads',async()=>{
  serve('pack',()=>({body:listens}));
  await openActivity();
  await waitFor(()=>expect(visits()).toHaveLength(4));
  const [leo,nina,marco,visitor]=visits();
  expect(within(leo).getByRole('button').getAttribute('aria-expanded')).toBe('true');
  expect(text(leo)).toContain("Via Leo's link");
  expect(text(leo)).toContain('2 tracks · 3:13 listened · 1 download · 5 min ago');
  expect(text(leo)).toContain('3:01 listened · 100% heard · played 2 times');
  expect(text(leo)).toContain('Removed track0:12 listened · Downloaded');
  expect(leo.querySelectorAll('.v2-share-bar')).toHaveLength(1);
  expect(text(nina)).toContain("@ninavia Leo's link · 2 tracks");
  expect(text(nina)).not.toContain('Low Tide');
  fireEvent.click(within(nina).getByRole('button'));
  expect(text(nina)).toContain('Low Tide1:00 listened · 50% heard');
  // One track is shown at once, without a summary to open.
  expect(within(marco).queryByRole('button')).toBeNull();
  expect(text(marco)).toBe('MMarcoinvited · 3 h agoSaved Only Downloaded');
  expect(text(visitor)).toBe('Visitor without accountopened, did not play · 2 d ago');
  expect(screen.getByText(/stays here for 90 days/).textContent).toBe('Who listened stays here for 90 days. After that, only the totals remain.');
 });

 it('totals each track of a pack and keeps the full history',async()=>{
  serve('pack',()=>({body:{...listens,truncated:true}}));
  await openActivity();
  await screen.findByText(/^Showing the latest 4 visits\./);
  expect(views()).toEqual(['Listeners','Tracks','History']);
  choose('Tracks');
  expect(visits().map(text)).toEqual(['Night Drive3 visits · 4 plays · 4:05 listened · 1 download','Removed track1 visit · 1 play · 0:09 listened']);
  choose('History');
  const rows=Array.from(document.querySelectorAll('.v2-share-event')).map(node=>node.textContent);
  expect(rows).toEqual(["Visitor via Leo's link played Night Drive1:15 listened · 5 min ago",'Visitor without account played Old Play1:38 of 1:53 · 6 d ago']);
 });

 it('has no Tracks view for one beat and explains an empty list',async()=>{
  serve('beat',()=>({body:{retentionDays:90,truncated:false,tracks:[],visits:[]}}));
  await openActivity('beat');
  expect(await screen.findByText(/^No one yet\./)).toBeTruthy();
  expect(views()).toEqual(['Listeners','History']);
  expect(screen.queryByText(/90 days/)).toBeNull();
 });

 it('shows only the history while the server does not have the new route',async()=>{
  serve('pack',()=>({status:404,body:{error:'Not found'}}));
  await openActivity();
  expect(await screen.findByText('Old Play')).toBeTruthy();
  expect(screen.queryByRole('group',{name:'Activity view'})).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
 });

 it('offers another try after a failure and keeps the history reachable',async()=>{
  let fail=true;
  const asked=serve('pack',()=>fail?{status:500,body:{error:'Broken'}}:{body:listens});
  await openActivity();
  expect((await screen.findByRole('alert')).textContent).toContain('Unable to load who listened.');
  choose('History');
  expect(screen.getByText('Old Play')).toBeTruthy();
  choose('Listeners');
  fail=false;choose('Try again');
  await waitFor(()=>expect(visits()).toHaveLength(4));
  expect(asked()).toBe(2);
 });
});
