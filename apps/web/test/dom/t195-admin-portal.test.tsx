// T195: the admin panel (apps/admin) over the contract in docs/admin-api.md. Invented data only.
import React from 'react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import AdminAppV2 from '../../../admin/src/admin';

type Reply={status?:number;body:unknown};
type Routes=Record<string,(url:URL,body:any)=>Reply>;
const off={enabled:false,verified:false,required:false,recoveryCodesLeft:0},on={enabled:true,verified:true,required:false,recoveryCodesLeft:10};
const me=(twoFactor:object=off):Reply=>({body:{admin:true,userId:1,twoFactor}});
const series=(days:number)=>Array.from({length:days},(_,i)=>({date:new Date(Date.UTC(2026,11,26-days+1+i)).toISOString().slice(0,10),users:i%2,sends:i,opens:0}));
const person=(userId:number)=>({userId,name:'User '+userId,username:null,email:`u${userId}@example.com`});
const stats=(days:number)=>({generatedAt:'2026-12-26T12:00:00Z',days,timeZone:'America/Sao_Paulo',
 users:{total:1234,withAccess:1200,revoked:34,inPeriod:days,previousPeriod:3,pendingRequests:2},
 sends:{total:50,inPeriod:20,previousPeriod:10},opens:{total:0,inPeriod:0,previousPeriod:0},series:series(days),
 active:{inPeriod:8,previousPeriod:6,lastUseOnly:1},stopped:days===7?null:{total:12,users:[{...person(6),lastActiveAt:'2026-11-01T12:00:00Z'}]},
 loginAlerts:{inPeriod:0,previousPeriod:1,recent:[]},storage:{usedBytes:4.2*1024**3,files:12,publicMp3Bytes:0,topUsers:[{...person(5),usedBytes:4.2*1024**3,quotaBytes:10*1024**3}]}});
const user=(userId:number,extra:object={})=>({userId,email:`u${userId}@example.com`,name:'User '+userId,username:null,createdAt:'2026-12-01T12:00:00Z',status:'active',revokedAt:null,admin:false,invites:{maxUses:3,used:1},beats:1,packs:2,sends:3,opens:4,...extra});
const refuse=(status:number,code:string,error:string):Reply=>({status,body:{error,code}});

let calls:Array<{method:string;url:URL;body:any;credentials?:string}>=[];
function open(routes:Routes,hash=''){
 window.history.replaceState(null,'','/'+hash);
 vi.stubGlobal('fetch',vi.fn(async(input:string,init:RequestInit={})=>{
  const url=new URL(input),method=init.method??'GET',body=init.body?JSON.parse(String(init.body)):undefined;
  calls.push({method,url,body,credentials:init.credentials});
  const reply=(routes[method+' '+url.pathname]??(()=>({status:500,body:{error:'No stub for '+url.pathname}})))(url,body);
  return new Response(JSON.stringify(reply.body),{status:reply.status??200,headers:{'Content-Type':'application/json'}});
 }));
 return render(<AdminAppV2/>);
}
// The sections are links: the address changes, and the page follows it.
const go=(hash:string)=>act(()=>{window.location.hash=hash;window.dispatchEvent(new Event('hashchange'));});
const nav=()=>screen.queryByRole('navigation',{name:'Admin'});
const section=(name:string)=>within(nav()!).getByRole('link',{name});
const tab=(name:string)=>go(section(name).getAttribute('href')!);
const typeCode=(text:string,button:string,field='6-digit code')=>{fireEvent.change(screen.getByLabelText(field),{target:{value:text}});fireEvent.click(screen.getByRole('button',{name:button}));};
const base:Routes={
 'GET /api/admin/me':()=>me(),
 'GET /api/admin/stats':url=>({body:stats(Number(url.searchParams.get('days')))}),
 'GET /api/admin/users':()=>({body:{total:1,next:null,users:[user(5)]}}),
 'GET /api/admin/audit':()=>({body:{next:null,entries:[]}})};

beforeEach(()=>{calls=[];});
afterEach(()=>{
 // The session cookie and the data go to the API and nowhere else.
 expect(calls.every(call=>call.url.origin==='https://api.test'&&call.credentials==='include')).toBe(true);
 cleanup();vi.unstubAllGlobals();window.history.replaceState(null,'','/');
});

it('shows only the way in to anyone who is not the owner',async()=>{
 open({'GET /api/admin/me':()=>({status:404,body:{error:'Not found'}})});
 expect((await screen.findByRole('link',{name:'Log in to 1CE'})).getAttribute('href')).toBe('https://1ce.lol/login');
 expect(nav()).toBeNull();
 expect(calls.map(call=>call.url.pathname)).toEqual(['/api/admin/me']);
});

it('overview: numbers, bars per day, period, and the pending requests',async()=>{
 open({...base,'GET /api/admin/beta-requests':()=>({body:{requests:[],counts:{}}})});
 const accounts=(await screen.findByRole('heading',{name:'New accounts'})).closest('article')!;
 expect(accounts.querySelector('.ad-number')?.textContent).toBe('30');
 expect(accounts.textContent).toContain('3 in the 30 days before');
 expect(accounts.textContent).toContain('1,234 accounts in all, 1,200 with access, 34 revoked');
 expect(accounts.querySelectorAll('.ad-bars i').length).toBe(30);
 // Days with nothing draw nothing, and an empty period does not break the chart.
 const heights=[...screen.getByRole('heading',{name:'Link opens'}).closest('article')!.querySelectorAll<HTMLElement>('.ad-bars b')].map(bar=>bar.style.height);
 expect(new Set(heights)).toEqual(new Set(['0px']));
 fireEvent.click(screen.getByRole('button',{name:'Last 7 days'}));
 await waitFor(()=>expect(accounts.querySelectorAll('.ad-bars i').length).toBe(7));
 const chart=within(accounts).getByRole('img');
 expect(chart.getAttribute('aria-label')).toBe('New accounts per day, from 20 Dec to 26 Dec. Highest day: 1.');
 fireEvent.keyDown(chart,{key:'ArrowLeft'});
 expect(accounts.querySelector('.ad-tip')?.textContent).toBe('1 25 Dec');
 const pending=screen.getByRole('link',{name:'Pending requests'});
 expect(pending.closest('li')!.textContent).toContain('2Waiting for you');
 go(pending.getAttribute('href')!);
 expect(section('Requests').getAttribute('aria-current')).toBe('page');
 expect(await screen.findByText('No pending requests.')).toBeTruthy();
});

it('users: search, more pages, and access changed on the row itself',async()=>{
 vi.stubGlobal('confirm',vi.fn(()=>true));
 open({...base,
  'GET /api/admin/users':url=>url.searchParams.get('q')?{body:{total:0,next:null,users:[]}}:
   url.searchParams.get('before')?{body:{total:3,next:null,users:[user(1,{admin:true,username:'boss'})]}}:{body:{total:3,next:'8',users:[user(9),user(8)]}},
  'POST /api/admin/beta-accounts/revoke':()=>({body:{ok:true}}),
  'PATCH /api/admin/invite-codes/9':(_,body)=>({body:{invites:{maxUses:body.maxUses,used:1}}})},'#users');
 expect(await screen.findByText('3 users')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Show more'}));
 const mine=(await screen.findByText('@boss')).closest('li')!;
 expect(screen.getAllByRole('listitem').length).toBe(3);
 expect(within(mine).queryByRole('button')).toBeNull(); // nobody revokes an admin here
 expect(screen.queryByRole('button',{name:'Show more'})).toBeNull();
 const row=screen.getByText('u9@example.com').closest('li')!;
 fireEvent.change(within(row).getByLabelText('Invites allowed for u9@example.com'),{target:{value:'7'}});
 fireEvent.click(within(row).getByRole('button',{name:'Save'}));
 await waitFor(()=>expect(within(row).queryByRole('button',{name:'Save'})).toBeNull());
 fireEvent.click(within(row).getByRole('button',{name:'Revoke'}));
 expect(await within(row).findByRole('button',{name:'Restore'})).toBeTruthy();
 expect(calls.filter(call=>call.method!=='GET').map(call=>[call.url.pathname,call.body])).toEqual([['/api/admin/invite-codes/9',{maxUses:7}],['/api/admin/beta-accounts/revoke',{email:'u9@example.com'}]]);
 fireEvent.change(screen.getByLabelText('Search users'),{target:{value:' 100% & me '}});
 expect(await screen.findByText('No users found for “100% & me”.')).toBeTruthy();
 expect(calls.at(-1)!.url.searchParams.get('q')).toBe('100% & me');
});

it('audit log: empty at first, then readable actions, filter and text kept as text',async()=>{
 const entry=(id:string,action:string,target:object|null,details:object={})=>({id,at:'2026-12-26T12:00:00Z',action,admin:{userId:1,name:'Owner',email:'owner@example.com'},target,details});
 let full=false;
 open({...base,'GET /api/admin/audit':url=>({body:!full?{next:null,entries:[]}:url.searchParams.get('action')?{next:null,entries:[entry('1','two_factor.failed',null)]}:{next:null,entries:[
  entry('5','account.revoke',{type:'account',id:'7',label:'<b>x</b>@example.com'}),entry('4','invite_limit.change',{type:'account',id:'7',label:'u7@example.com'},{from:3,to:8}),
  entry('3','account.restore',{type:'account',id:'9',label:null}),entry('2','some.new_action',null)]}})},'#audit');
 expect(await screen.findByText('Nothing recorded yet.')).toBeTruthy();
 full=true;tab('Overview');tab('Audit log');
 expect(await screen.findByText('Revoked access')).toBeTruthy();
 expect(screen.getByText('<b>x</b>@example.com')).toBeTruthy();
 expect(screen.getByRole('link',{name:'u7@example.com'})).toBeTruthy();
 expect(screen.getByRole('link',{name:'u7@example.com'}).parentElement!.textContent).toBe('u7@example.com, 3 to 8 invites');
 expect(screen.getByRole('link',{name:'u7@example.com'}).getAttribute('href')).toBe('#users/7');
 expect(screen.getByText('Deleted account 9')).toBeTruthy();
 expect(screen.getByText('some.new_action')).toBeTruthy(); // an action this page does not know yet
 fireEvent.change(screen.getByLabelText('Show'),{target:{value:'two_factor.failed'}});
 await waitFor(()=>expect(document.querySelectorAll('.ad-log li').length).toBe(1));
 expect(calls.at(-1)!.url.searchParams.get('action')).toBe('two_factor.failed');
});

it('T225 audit log: failed sign-in alerts have a name, a filter and the system as author',async()=>{
 const entry=(id:string,action:string,target:object|null,moreThan:number)=>({id,at:'2026-12-30T12:00:00Z',action,admin:null,target,details:{moreThan,minutes:60}});
 open({...base,'GET /api/admin/audit':()=>({body:{next:null,entries:[entry('3','login.account_failures',{type:'account',id:'7',label:'u7@example.com'},50),
  entry('2','login.total_failures',null,200),{...entry('1','account.revoke',null,0),details:{}}]}})},'#audit');
 const row=async(text:string)=>(await screen.findAllByRole('listitem')).find(item=>item.querySelector('b')?.textContent===text)!;
 const account=await row('Many failed sign-ins on one account'),total=await row('Many failed sign-ins across all accounts');
 expect(account.textContent).toContain('u7@example.com, more than 50 in 60 minutes');
 expect(total.textContent).toContain('more than 200 in 60 minutes');
 for(const item of [account,total]){expect(within(item).getByText('System')).toBeTruthy();expect(within(item).queryByText('Unknown')).toBeNull();}
 expect(within(screen.getAllByRole('listitem')[2]).getByText('Unknown')).toBeTruthy(); // not written by the system
 for(const action of ['login.account_failures','login.total_failures']){
  fireEvent.change(screen.getByLabelText('Show'),{target:{value:action}});
  await waitFor(()=>expect(calls.at(-1)!.url.searchParams.get('action')).toBe(action));
 }
});

it('two steps: QR drawn here, wrong code, recovery codes once, then the panel',async()=>{
 let state:object=off;const codes=Array.from({length:10},(_,i)=>'ABCD'+i%8+'-EFGHJ');
 open({...base,'GET /api/admin/me':()=>me(state),
  'POST /api/admin/two-factor/setup':()=>({body:{secret:'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',otpauthUrl:'otpauth://totp/1CE%20Admin%3Aowner%40example.com?secret=ABCDEFGHIJKLMNOPQRSTUVWXYZ234567&issuer=1CE%20Admin'}}),
  'POST /api/admin/two-factor/confirm':(_,body)=>body.code==='123456'?(state=on,{body:{verifiedUntil:'2026-12-27T00:00:00Z',recoveryCodes:codes}}):refuse(400,'invalid_code','This code is not valid.')});
 go((await screen.findByRole('link',{name:'Turn on two-step sign-in'})).getAttribute('href')!);
 fireEvent.click(screen.getByRole('button',{name:'Set up'}));
 expect((await screen.findByRole('img',{name:/^QR code/})).tagName.toLowerCase()).toBe('svg');
 expect(document.querySelectorAll('img[src^="http"]').length).toBe(0);
 expect(screen.getByText('ABCD EFGH IJKL MNOP QRST UVWX YZ23 4567')).toBeTruthy();
 typeCode('000 000','Turn on');
 expect((await screen.findByRole('alert')).textContent).toBe('This code is not valid.');
 typeCode('123 456','Turn on');
 expect(await screen.findByRole('heading',{name:'Save your recovery codes'})).toBeTruthy();
 expect(document.querySelectorAll('.ad-codes li').length).toBe(10);
 expect(nav()).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'I saved them'}));
 expect(await screen.findByText('10 recovery codes left.')).toBeTruthy();
 expect(document.body.textContent).not.toContain('EFGHJ');
 expect(document.querySelector('.ad-notice')).toBeNull();
 expect(JSON.stringify({...localStorage})+JSON.stringify({...sessionStorage})+window.location.href).not.toMatch(/ABCD/);
});

it('asks for the code when the 12 hours end in the middle of the work, and comes back to the same tab',async()=>{
 let state:object=on;
 open({...base,'GET /api/admin/me':()=>me(state),
  'GET /api/admin/audit':()=>(state=(state as {verified:boolean}).verified&&calls.filter(call=>call.url.pathname.endsWith('/verify')).length===0?{...on,verified:false}:state,(state as {verified:boolean}).verified?{body:{next:null,entries:[]}}:refuse(403,'two_factor_required','Enter the code from your authenticator app.')),
  'POST /api/admin/two-factor/verify':(_,body)=>body.code==='ABCDE-FGHJK'?(state={...on,recoveryCodesLeft:9},{body:{verifiedUntil:'2026-12-27T00:00:00Z',recoveryCodesLeft:9}}):refuse(429,'too_many_attempts','Too many attempts. Try again in 15 minutes.')});
 await screen.findByRole('heading',{name:'New accounts'});
 tab('Audit log');
 expect(await screen.findByRole('heading',{name:'Two-step sign-in'})).toBeTruthy();
 expect(nav()).toBeNull();
 typeCode('111111','Continue');
 expect((await screen.findByRole('alert')).textContent).toBe('Too many attempts. Try again in 15 minutes.');
 fireEvent.click(screen.getByRole('button',{name:'Use a recovery code'}));
 typeCode('abcde-fghjk','Continue','Recovery code');
 await waitFor(()=>expect(section('Audit log').getAttribute('aria-current')).toBe('page'));
 expect(await screen.findByText('Nothing recorded yet.')).toBeTruthy();
});

it('when the server makes it mandatory, nothing opens before the setup',async()=>{
 open({...base,'GET /api/admin/me':()=>me({...off,required:true})});
 expect(await screen.findByRole('heading',{name:'Set up two-step sign-in'})).toBeTruthy();
 expect(nav()).toBeNull();
 expect(calls.map(call=>call.url.pathname)).toEqual(['/api/admin/me']);
});

it('keeps the open panel when the server fails for a moment',async()=>{
 let broken=false;
 open({...base,'GET /api/admin/me':()=>broken?{status:503,body:{error:'x'}}:me(),'GET /api/admin/audit':()=>(broken=true,{status:404,body:{error:'Not found'}})});
 await screen.findByRole('heading',{name:'New accounts'});
 tab('Audit log');
 expect((await screen.findByRole('alert')).textContent).toBe('Not found');
 await waitFor(()=>expect(calls.filter(call=>call.url.pathname==='/api/admin/me').length).toBe(2));
 expect(section('Audit log')).toBeTruthy();
});

// T232: the page of one user, the new overview numbers and the list of who stopped.
const page=(items:unknown[],total:number|null=items.length,next:string|null=null)=>({total,limit:10,next,items});
const beat=(n:number)=>({id:'beat-'+n,title:'Beat '+n,type:'beat',createdAt:'2026-12-20T12:00:00Z',fromPortal:n===2,audioBytes:5e6,stemsBytes:null});
const detail=(userId:number,extra:object={})=>({generatedAt:'2026-12-26T12:00:00Z',timeZone:'America/Sao_Paulo',user:user(userId,{beats:3,lastActiveAt:null}),invitedBy:person(5),
 lastUse:{at:null,webSignIn:null,desktop:null,apiKey:null,connectedApp:null,action:null},storage:{usedBytes:1.5*1024**3,quotaBytes:10*1024**3,files:7,publicMp3Bytes:0},
 totals:{sharedProjects:1,plays:2,downloads:0,comments:0,posts:0,invited:1,trash:{beats:0,packs:0}},
 beats:page([beat(1),beat(2)],3,'opaque=='),packs:page([]),links:page([{kind:'beat',projectId:'p',title:null,links:2,lastLinkAt:'2026-12-20T12:00:00Z',active:false,opens:9}]),
 invited:page([{name:'Friend',invitedAt:null,status:'approved',joined:true,userId:77}]),activity:page([{type:'web_sign_in',at:'2026-12-20T12:00:00Z',title:null,kind:null,projectId:null},{type:'new_kind',at:'2026-12-19T12:00:00Z',title:'X',kind:null,projectId:null}],null),...extra});
const tile=(name:string)=>screen.getAllByText(name).find(item=>item.closest('.ad-tiles'))!.closest('li')!;

it('T232 overview: each number leads to its list, and what was not measured is a dash',async()=>{
 open({...base,'GET /api/admin/stats':url=>{const all=stats(Number(url.searchParams.get('days')));if(all.days!==90)return {body:all};const {active,stopped,loginAlerts,storage,...old}=all;return {body:old};}});
 await screen.findByText('Active accounts');
 expect(tile('Active accounts').textContent).toBe('Active accounts86 in the 30 days before+1 only through the Desktop or API');
 expect(within(tile('Stopped using')).getByRole('link').getAttribute('href')).toBe('#users?stopped=30');
 expect(screen.getByRole('link',{name:'See all 12'}).getAttribute('href')).toBe('#users?stopped=30');
 expect(screen.getByRole('link',{name:'User 6'}).getAttribute('href')).toBe('#users/6');
 expect(tile('Sign-in alerts').querySelector('b')!.textContent).toBe('0'); // measured, and none
 expect(screen.getByText('No alerts in this period.')).toBeTruthy();
 fireEvent.click(within(tile('Storage used')).getByRole('button'));
 expect(document.activeElement?.textContent).toBe('Most storage');
 fireEvent.click(screen.getByRole('button',{name:'Last 7 days'}));
 await waitFor(()=>expect(tile('Stopped using').querySelector('b')!.textContent).toBe('—'));
 expect(within(tile('Stopped using')).queryByRole('link')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Last 90 days'})); // an API from before T231
 await waitFor(()=>expect(tile('Storage used').querySelector('b')!.textContent).toBe('—'));
 for(const name of ['Active accounts','Stopped using','Sign-in alerts'])expect(tile(name).querySelector('b')!.textContent).toBe('—');
});

it('T232 user page: own address, lists with more pages, actions, and back to the same list',async()=>{
 vi.stubGlobal('confirm',vi.fn(()=>true));
 open({...base,'GET /api/admin/users':()=>({body:{total:2,next:null,users:[user(9,{lastActiveAt:null}),user(8)]}}),'GET /api/admin/users/9':()=>({body:detail(9)}),
  'GET /api/admin/users/9/beats':()=>({body:{...page([beat(3)],3),limit:50}}),'POST /api/admin/beta-accounts/revoke':()=>({body:{ok:true}})},'#users?stopped=90');
 const link=await screen.findByRole('link',{name:'User 9'});
 expect(Object.fromEntries(calls.at(-1)!.url.searchParams)).toEqual({q:'',status:'stopped',limit:'50',days:'90'});
 expect(screen.getByText('2 users with no recorded use in the last 90 days')).toBeTruthy();
 expect(link.closest('li')!.textContent).toContain('no recorded use');
 fireEvent.click(link);go('#users/9');
 expect(document.activeElement?.tagName).toBe('H1');
 const title=await screen.findByRole('heading',{level:1,name:'User 9'});
 await screen.findByText('Signed in on the site');
 expect(document.activeElement).toBe(screen.getByRole('heading',{level:1,name:'User 9'})); // still on the title once it loads
 expect(title).toBeTruthy();
 expect(screen.getByText('new_kind')).toBeTruthy(); // an action this page does not know yet
 expect(tile('Last recorded use').querySelector('b')!.textContent).toBe('—');
 expect(tile('Storage used').textContent).toContain('1.5 GBof 10 GB · 7 files');
 expect(screen.getByRole('link',{name:'User 5'}).getAttribute('href')).toBe('#users/5');
 fireEvent.click(screen.getByRole('button',{name:/^Beats/}));
 expect(screen.getByText(/sent by someone through an upload link/)).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Show more'}));
 expect(await screen.findByText('Beat 3')).toBeTruthy();
 expect(Object.fromEntries(calls.at(-1)!.url.searchParams)).toEqual({limit:'50',before:'opaque=='});
 expect(screen.queryByRole('button',{name:'Show more'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:/^Packs/}));expect(screen.getByText('No packs.')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:/^Links/}));expect(screen.getByText('Deleted project')).toBeTruthy();expect(screen.getByText('Links off')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:/^Invites/}));expect(screen.getByRole('link',{name:'Friend'}).getAttribute('href')).toBe('#users/77');
 fireEvent.click(screen.getByRole('button',{name:'Revoke access'}));
 expect(await screen.findByRole('button',{name:'Restore access'})).toBeTruthy();
 const lists=()=>calls.filter(call=>call.url.pathname==='/api/admin/users').length,before=lists();
 const back=screen.getAllByRole('link',{name:'Users'}).find(item=>item.className==='ad-crumb')!;
 expect(back.getAttribute('href')).toBe('#users?stopped=90');
 go(back.getAttribute('href')!);
 const row=screen.getByRole('link',{name:'User 9'});
 expect(document.activeElement).toBe(row);
 expect(within(row.closest('li')!).getByRole('button',{name:'Restore'})).toBeTruthy(); // the list knows
 expect(lists()).toBe(before);
 fireEvent.click(screen.getByRole('button',{name:'All'}));
 await waitFor(()=>expect(calls.at(-1)!.url.searchParams.get('status')).toBe('all'));
 expect(window.location.hash).toBe('#users');
});

it('T232 with an API from before T231: the lists and the user page say what failed, and the panel stays open',async()=>{
 open({...base,'GET /api/admin/users':url=>url.searchParams.get('status')==='stopped'?{status:400,body:{error:'Invalid search'}}:{body:{total:1,next:null,users:[user(5)]}},
  'GET /api/admin/users/5':()=>({status:404,body:{error:'Not found'}})},'#users');
 expect((await screen.findByRole('link',{name:'User 5'})).closest('li')!.textContent).not.toContain('use');
 fireEvent.click(screen.getByRole('button',{name:'Stopped using'}));
 expect((await screen.findByRole('alert')).textContent).toContain('Invalid search');
 expect(screen.queryByText(/no recorded use/)).toBeNull(); // the list of the filter before is gone
 expect(screen.queryByRole('link',{name:'User 5'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'All'}));
 expect(await screen.findByRole('link',{name:'User 5'})).toBeTruthy();
 go('#users/5');
 expect((await screen.findByRole('alert')).textContent).toContain('Not found');
 await waitFor(()=>expect(calls.filter(call=>call.url.pathname==='/api/admin/me').length).toBe(2));
 expect(section('Users')).toBeTruthy();
});

it('T232 user page opened by its address: try again after an error, and an account that does not exist',async()=>{
 let broken=true;
 open({...base,'GET /api/admin/users/9':()=>broken?{status:500,body:{error:'Server busy'}}:{body:detail(9)},'GET /api/admin/users/404':()=>refuse(404,'account_not_found','Account not found')},'#users/9');
 expect((await screen.findByRole('alert')).textContent).toBe('Server busy');
 broken=false;fireEvent.click(screen.getByRole('button',{name:'Try again'}));
 expect(await screen.findByText('Signed in on the site')).toBeTruthy();
 go('#users/404');
 expect(await screen.findByRole('heading',{name:'This account does not exist'})).toBeTruthy();
 expect(calls.filter(call=>call.url.pathname==='/api/admin/me').length).toBe(1); // not a lost access
 expect(calls.some(call=>call.url.pathname==='/api/admin/users')).toBe(false); // the hidden list waits
});

// T235: several requests at once, the invite message again, and the order of the list.
const request=(id:string,status='pending',extra:object={})=>({id,email:`r${id}@example.com`,name:'Request '+id,instagram:null,about:'Beats',status,createdAt:'2026-12-20T12:00:00Z',decidedAt:null,hasAccount:false,invitedBy:null,...extra});
const clipboard=(writeText:(text:string)=>Promise<void>)=>{const spy=vi.fn(writeText);vi.stubGlobal('navigator',Object.create(navigator,{clipboard:{value:{writeText:spy}}}));return spy;};
function requests(ids:string[],refusals:Record<string,Reply>={}){
 const rows=ids.map(id=>request(id));
 const routes:Routes={...base,'GET /api/admin/beta-requests':url=>{const status=url.searchParams.get('status');return {body:{requests:rows.filter(row=>row.status===status),counts:{pending:rows.filter(row=>row.status==='pending').length}}};}};
 for(const row of rows)routes['POST /api/admin/beta-requests/'+row.id+'/approve']=()=>refusals[row.id]??(row.status='approved',{body:{request:row,message:'Hi '+row.name}});
 return routes;
}
const approvals=()=>calls.filter(call=>call.method==='POST').map(call=>call.url.pathname.split('/')[4]);
const box=(id:string)=>screen.getByLabelText<HTMLInputElement>('Select r'+id+'@example.com');

it('T235 requests: approves the selected ones in order, names what failed and keeps it selected',async()=>{
 const ask=vi.fn(()=>false);vi.stubGlobal('confirm',ask);const copy=clipboard(async()=>{});
 const refusals:Record<string,Reply>={2:{status:500,body:{error:'Server busy'}}};
 open(requests(['1','2','3','4'],refusals),'#requests');
 const go=await screen.findByRole<HTMLButtonElement>('button',{name:'Approve selected'}),all=screen.getByLabelText<HTMLInputElement>('Select all');
 expect(go.disabled).toBe(true);
 fireEvent.click(all);expect(screen.getByText('4 selected')).toBeTruthy();
 fireEvent.click(box('4'));expect(screen.getByText('3 selected')).toBeTruthy();
 expect([all.checked,all.indeterminate]).toEqual([false,true]);
 fireEvent.click(go);
 expect(ask.mock.calls[0]).toEqual(['Approve 3 requests? These people can sign in to 1CE right away. No e-mail is sent.']);
 expect(approvals()).toEqual([]); // the owner changed their mind
 ask.mockReturnValue(true);fireEvent.click(go);
 expect((await screen.findByRole('alert')).textContent).toBe('1 request not approved. It is still selected:r2@example.com: Server busy');
 expect(approvals()).toEqual(['1','2','3']);
 const done=screen.getByText('Approved 2 people.').closest<HTMLElement>('.ad-approval')!;
 expect(document.activeElement).toBe(done);
 expect(within(done).getAllByRole<HTMLTextAreaElement>('textbox').map(item=>[item.getAttribute('aria-label'),item.value])).toEqual([['Invite message for r1@example.com','Hi Request 1'],['Invite message for r3@example.com','Hi Request 3']]);
 fireEvent.click(within(done).getByRole('button',{name:'Copy message for r3@example.com'}));
 await waitFor(()=>expect(copy.mock.calls).toEqual([['Hi Request 3']]));
 await waitFor(()=>expect(screen.queryByLabelText('Select r1@example.com')).toBeNull());
 expect([box('2').checked,box('4').checked]).toEqual([true,false]);
 delete refusals[2];fireEvent.click(screen.getByRole('button',{name:'Approve selected'}));
 expect(await screen.findByText('Approved r2@example.com.')).toBeTruthy();
 expect(ask.mock.lastCall).toEqual(['Approve 1 request? This person can sign in to 1CE right away. No e-mail is sent.']);
 expect(screen.queryByRole('alert')).toBeNull();
});

it('T235 requests: waits for each answer, and stops when the sign-in ends',async()=>{
 vi.stubGlobal('confirm',vi.fn(()=>true));
 const routes=requests(['1','2','3'],{2:refuse(403,'two_factor_required','Enter the code.')});
 open(routes,'#requests');
 fireEvent.click(await screen.findByLabelText('Select all'));
 const answer=globalThis.fetch;let release=()=>{};
 vi.stubGlobal('fetch',vi.fn(async(...args:Parameters<typeof fetch>)=>{if(String(args[0]).endsWith('/1/approve'))await new Promise<void>(done=>{release=done;});return answer(...args);}));
 fireEvent.click(screen.getByRole('button',{name:'Approve selected'}));
 expect(await screen.findByText('Approving 1 of 3…')).toBeTruthy();
 expect([box('1').disabled,(screen.getAllByRole<HTMLButtonElement>('button',{name:'Decline'})[0]).disabled]).toEqual([true,true]);
 expect(approvals()).toEqual([]);
 await act(async()=>release());
 expect((await screen.findByRole('alert')).textContent).toBe('2 requests not approved. They are still selected:r2@example.com: Enter the code.r3@example.com: not sent');
 expect(approvals()).toEqual(['1','2']);
});

it('T235 invite message again: only without an account, in both lists, and with an API that does not have it',async()=>{
 const copy=clipboard(async()=>{}),rows=[request('1','approved'),request('2','approved',{hasAccount:true})];
 let answer:Reply={body:{email:'r1@example.com',message:'Hi again'}};
 open({...base,'GET /api/admin/beta-requests':url=>({body:{requests:url.searchParams.get('status')==='approved'?rows:[],counts:{}}}),
  'GET /api/admin/beta-requests/1/message':()=>answer,'GET /api/admin/beta-accounts':()=>({body:{invited:[{inviteId:'1',email:'r1@example.com',name:'Request 1',approvedAt:null}]}})},'#requests');
 fireEvent.click(await screen.findByRole('button',{name:/^Approved/}));
 const again=()=>screen.findByRole('button',{name:'Copy invite message for r1@example.com'});
 fireEvent.click(await again());
 expect(await screen.findByRole('button',{name:'Copied the invite message for r1@example.com'})).toBeTruthy();
 expect(copy.mock.calls).toEqual([['Hi again']]);
 expect(screen.queryByRole('button',{name:/r2@example.com/})).toBeNull();
 tab('Users');fireEvent.click(await screen.findByRole('button',{name:'Not signed in yet'}));
 answer={status:404,body:{error:'Not found'}};fireEvent.click(await again());
 expect((await screen.findByRole('alert')).textContent).toBe('The server cannot give this message yet. Try again later.');
 clipboard(async()=>{throw Error('blocked');});answer={body:{email:'r1@example.com',message:'Hi again'}};
 fireEvent.click(await again());
 expect((await screen.findByLabelText<HTMLTextAreaElement>('Invite message')).value).toBe('Hi again');
 expect(screen.queryByRole('alert')).toBeNull();
 const lists=()=>calls.filter(call=>call.url.pathname==='/api/admin/beta-accounts').length,before=lists();
 answer=refuse(409,'not_approved','This request is not approved.');fireEvent.click(await again());
 expect((await screen.findByRole('alert')).textContent).toBe('This request is not approved.');
 await waitFor(()=>expect(lists()).toBe(before+1));
 expect(calls.every(call=>call.method==='GET')).toBe(true); // nothing is approved again
});

it('T235 users: sorts on the server, sends the cursor as it came, and nobody is listed twice',async()=>{
 const row=(id:number)=>user(id,{usedBytes:id*1024**2,lastActiveAt:null});
 open({...base,'GET /api/admin/users':url=>{const sort=url.searchParams.get('sort'),before=url.searchParams.get('before');
  return {body:!sort?{total:3,next:'8',users:[row(9),row(8)]}:before?{total:3,next:null,users:[row(8),row(7)]}:{total:3,next:'1767225600000000.8',users:[row(9),row(8)]}};}},'#users');
 expect((await screen.findByText('u9@example.com')).closest('li')!.textContent).toContain('9.0 MB used');
 expect(calls.at(-1)!.url.searchParams.has('sort')).toBe(false);
 const sort=screen.getByLabelText<HTMLSelectElement>('Sort by');
 expect([...sort.options].map(option=>option.text)).toEqual(['Newest','Last use','Space used']);
 fireEvent.change(sort,{target:{value:'last_use'}});
 await waitFor(()=>expect(Object.fromEntries(calls.at(-1)!.url.searchParams)).toEqual({q:'',status:'all',limit:'50',sort:'last_use'}));
 await waitFor(()=>expect(screen.getByRole<HTMLButtonElement>('button',{name:'Show more'}).disabled).toBe(false));
 fireEvent.click(screen.getByRole('button',{name:'Show more'}));
 expect(await screen.findByText('u7@example.com')).toBeTruthy();
 expect(calls.at(-1)!.url.searchParams.get('before')).toBe('1767225600000000.8');
 expect(screen.getAllByRole('listitem').length).toBe(3);
});

it('T235 users with an API from before: no order to choose, and the list as it was',async()=>{
 open(base,'#users');
 expect((await screen.findByText('u5@example.com')).closest('li')!.textContent).not.toContain('used');
 expect(screen.queryByLabelText('Sort by')).toBeNull();
});
