// T195: the admin panel (apps/admin) over the contract in docs/admin-api.md. Invented data only.
import React from 'react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import AdminAppV2 from '../../../admin/src/admin';

type Reply={status?:number;body:unknown};
type Routes=Record<string,(url:URL,body:any)=>Reply>;
const off={enabled:false,verified:false,required:false,recoveryCodesLeft:0},on={enabled:true,verified:true,required:false,recoveryCodesLeft:10};
const me=(twoFactor:object=off):Reply=>({body:{admin:true,userId:1,twoFactor}});
const series=(days:number)=>Array.from({length:days},(_,i)=>({date:new Date(Date.UTC(2026,11,26-days+1+i)).toISOString().slice(0,10),users:i%2,sends:i,opens:0}));
const stats=(days:number)=>({generatedAt:'2026-12-26T12:00:00Z',days,timeZone:'America/Sao_Paulo',
 users:{total:1234,withAccess:1200,revoked:34,inPeriod:days,previousPeriod:3,pendingRequests:2},
 sends:{total:50,inPeriod:20,previousPeriod:10},opens:{total:0,inPeriod:0,previousPeriod:0},series:series(days)});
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
const tab=(name:string)=>fireEvent.click(screen.getByRole('tab',{name}));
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
 expect(screen.queryByRole('tab')).toBeNull();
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
 fireEvent.click(screen.getByRole('button',{name:'2 invite requests are waiting for you'}));
 expect(screen.getByRole('tab',{name:'Requests'}).getAttribute('aria-selected')).toBe('true');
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
 expect(screen.getByText('u7@example.com, 3 to 8 invites')).toBeTruthy();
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
 const row=async(text:string)=>(await screen.findByText(text)).closest('li')!;
 const account=await row('u7@example.com, more than 50 in 60 minutes'),total=await row('more than 200 in 60 minutes');
 expect(account.querySelector('b')?.textContent).toBe('Many failed sign-ins on one account');
 expect(total.querySelector('b')?.textContent).toBe('Many failed sign-ins across all accounts');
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
 fireEvent.click(await screen.findByRole('button',{name:'Turn on two-step sign-in'}));
 fireEvent.click(screen.getByRole('button',{name:'Set up'}));
 expect((await screen.findByRole('img',{name:/^QR code/})).tagName.toLowerCase()).toBe('svg');
 expect(document.querySelectorAll('img[src^="http"]').length).toBe(0);
 expect(screen.getByText('ABCD EFGH IJKL MNOP QRST UVWX YZ23 4567')).toBeTruthy();
 typeCode('000 000','Turn on');
 expect((await screen.findByRole('alert')).textContent).toBe('This code is not valid.');
 typeCode('123 456','Turn on');
 expect(await screen.findByRole('heading',{name:'Save your recovery codes'})).toBeTruthy();
 expect(document.querySelectorAll('.ad-codes li').length).toBe(10);
 expect(screen.queryByRole('tab')).toBeNull();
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
 expect(screen.queryByRole('tab')).toBeNull();
 typeCode('111111','Continue');
 expect((await screen.findByRole('alert')).textContent).toBe('Too many attempts. Try again in 15 minutes.');
 fireEvent.click(screen.getByRole('button',{name:'Use a recovery code'}));
 typeCode('abcde-fghjk','Continue','Recovery code');
 expect((await screen.findByRole('tab',{name:'Audit log'})).getAttribute('aria-selected')).toBe('true');
 expect(await screen.findByText('Nothing recorded yet.')).toBeTruthy();
});

it('when the server makes it mandatory, nothing opens before the setup',async()=>{
 open({...base,'GET /api/admin/me':()=>me({...off,required:true})});
 expect(await screen.findByRole('heading',{name:'Set up two-step sign-in'})).toBeTruthy();
 expect(screen.queryByRole('tab')).toBeNull();
 expect(calls.map(call=>call.url.pathname)).toEqual(['/api/admin/me']);
});

it('keeps the open panel when the server fails for a moment',async()=>{
 let broken=false;
 open({...base,'GET /api/admin/me':()=>broken?{status:503,body:{error:'x'}}:me(),'GET /api/admin/audit':()=>(broken=true,{status:404,body:{error:'Not found'}})});
 await screen.findByRole('heading',{name:'New accounts'});
 tab('Audit log');
 expect((await screen.findByRole('alert')).textContent).toBe('Not found');
 await waitFor(()=>expect(calls.filter(call=>call.url.pathname==='/api/admin/me').length).toBe(2));
 expect(screen.getByRole('tab',{name:'Audit log'})).toBeTruthy();
});
