// T193 admin API (two-step sign-in, numbers, user search, audit log): the real
// compiled API over HTTP on a disposable PostgreSQL.
//  - CI: S2_TEST_DATABASE_URL (localhost, onece_s2_ci); a fresh onece_t193_ci is created.
//  - Local: T193_LOCAL_DATABASE_URL (localhost) pointing at an EMPTY database.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import pg from 'pg';
import {runMigrations} from '../dist/migrations.js';
import {totpAtV2} from '../dist/admin-two-factor.js';

const isLocalHost=url=>['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
let databaseUrl=process.env.T193_LOCAL_DATABASE_URL;
if(databaseUrl){if(!isLocalHost(new URL(databaseUrl)))throw Error('Refusing non-local T193 database');}
else{
 const ci=process.env.S2_TEST_DATABASE_URL,url=ci?new URL(ci):null;
 if(process.env.CI!=='true'||process.env.GITHUB_ACTIONS!=='true'||!url||!isLocalHost(url)||url.pathname!=='/onece_s2_ci')throw Error('Refusing non-disposable PostgreSQL T193 run');
 const admin=new pg.Client({connectionString:ci});
 await admin.connect();
 await admin.query('DROP DATABASE IF EXISTS onece_t193_ci');
 await admin.query('CREATE DATABASE onece_t193_ci');
 await admin.end();
 url.pathname='/onece_t193_ci';databaseUrl=url.toString();
}
const sha=value=>createHash('sha256').update(String(value)).digest('hex');
const db=new pg.Pool({connectionString:databaseUrl,max:4});
if((await db.query("SELECT to_regclass('public.account_users') AS t")).rows[0].t)throw Error('T193 needs an empty database');
await runMigrations(db,{log(){}});

async function session(id){
 const token=randomBytes(32).toString('hex');
 await db.query("INSERT INTO account_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 day')",[id,sha(token)]);
 return {id,token};
}
async function account(email,name,username=null,age='0 days'){
 const id=Number((await db.query('INSERT INTO account_users(email,email_verified,name,username,created_at) VALUES($1,true,$2,$3,now()-$4::interval) RETURNING id',[email,name,username,age])).rows[0].id);
 return {email,...await session(id)};
}
const owner=await account('owner@t193.invalid','Owner'),second=await account('second@t193.invalid','Second admin');
const lia=await account('lia@t193.invalid','Lia_Santos','liabeats','10 days'),max=await account('max@t193.invalid','Max 100%',null,'40 days');
const WEB='https://web.t193.invalid',ADMIN='https://admin.t193.invalid';
Object.assign(process.env,{DATABASE_URL:databaseUrl,WEB_ORIGIN:WEB,ADMIN_ORIGIN:ADMIN,ADMIN_USER_IDS:owner.id+','+second.id,ADMIN_EMAILS:'',ADMIN_2FA_REQUIRED:'',
 GOOGLE_CLIENT_ID:'t193-client',GOOGLE_CLIENT_SECRET:'t193-client-secret-not-real',GOOGLE_REDIRECT_URI:'https://api.t193.invalid/auth/google/callback'});
const {apiServer,apiPool}=await import('../dist/server.js');
await new Promise((ok,fail)=>{apiServer.once('error',fail);apiServer.listen(0,'127.0.0.1',ok);});
const base='http://127.0.0.1:'+apiServer.address().port;
async function call(who,method,path,body,origin=ADMIN){
 const headers={Cookie:'onece_v2_session='+who.token};
 if(origin)headers.Origin=origin;
 if(body!==undefined)headers['Content-Type']='application/json';
 const response=await fetch(base+'/api/admin/'+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
 return {status:response.status,json:await response.json()};
}
let checks=0;const eq=(...args)=>{assert.deepEqual(...args);checks++;};
const factor=(who,route,code)=>call(who,'POST','two-factor/'+route,code===undefined?{}:{code});
const now=()=>Math.floor(Date.now()/30000);
// Tests move the stored step back instead of waiting 30 s for the next code.
const nextCode=async(who,secret)=>{await db.query('UPDATE v2_admin_two_factor SET last_step=0 WHERE user_id=$1',[who.id]);return totpAtV2(secret,now());};
const resetAttempts=()=>db.query("DELETE FROM v2_api_rate_limits WHERE scope='admin-two-factor'");
const refused=(out,status,code)=>eq([out.status,out.json.code],[status,code]);
const log=async()=>(await db.query('SELECT admin_id,action,target_type,target_id::int,details FROM v2_admin_audit ORDER BY id')).rows;

// ---------- Not an admin: nothing exists ----------
for(const [method,path] of [['GET','me'],['GET','stats'],['GET','users'],['GET','audit'],['POST','two-factor/setup'],['POST','two-factor/verify']])
 eq((await call(lia,method,path,method==='POST'?{}:undefined)).status,404,path);
eq((await call(owner,'POST','two-factor/setup',{},null)).status,403,'writes need the Origin');

// ---------- Before setup an admin works as today ----------
eq((await call(owner,'GET','me')).json,{admin:true,userId:owner.id,twoFactor:{enabled:false,verified:false,required:false,recoveryCodesLeft:0}});
eq((await call(owner,'GET','beta-accounts')).status,200);
process.env.ADMIN_2FA_REQUIRED='true';
refused(await call(owner,'GET','stats'),403,'two_factor_setup_required');
eq((await call(owner,'GET','me')).json.twoFactor.required,true);
process.env.ADMIN_2FA_REQUIRED='';

// ---------- Setup ----------
refused(await factor(owner,'confirm','000000'),409,'two_factor_setup_missing');
refused(await factor(owner,'verify','000000'),409,'two_factor_not_enabled');
const discarded=(await factor(owner,'setup')).json.secret;
const setup=(await factor(owner,'setup')).json,secret=setup.secret;
assert.match(secret,/^[A-Z2-7]{32}$/);assert.notEqual(secret,discarded);
eq(new URL(setup.otpauthUrl).searchParams.get('secret'),secret);
eq((await db.query('SELECT secret_cipher LIKE $1 AS plain FROM v2_admin_two_factor',['%'+secret+'%'])).rows[0].plain,false,'encrypted at rest');
eq((await call(owner,'GET','stats')).status,200,'an unfinished setup locks nobody out');
await db.query("UPDATE v2_admin_two_factor SET created_at=now()-interval '16 minutes'");
refused(await factor(owner,'confirm',totpAtV2(secret,now())),409,'two_factor_setup_missing');
await db.query('UPDATE v2_admin_two_factor SET created_at=now()');
refused(await factor(owner,'confirm',totpAtV2(discarded,now())),400,'invalid_code');
const spent=totpAtV2(secret,now()),confirmed=await factor(owner,'confirm',spent);
eq(confirmed.status,200);eq(new Set(confirmed.json.recoveryCodes).size,10);
eq((await call(owner,'GET','me')).json.twoFactor,{enabled:true,verified:true,required:false,recoveryCodesLeft:10});
refused(await factor(owner,'setup'),409,'two_factor_enabled');
eq((await db.query("SELECT count(*)::int AS n FROM v2_admin_recovery_codes WHERE code_hash=ANY($1)",[confirmed.json.recoveryCodes])).rows[0].n,0,'only hashes');

// ---------- Another session of the same admin needs its own code ----------
const phone=await session(owner.id);
for(const [method,path,body] of [['GET','stats'],['GET','users'],['GET','audit'],['GET','beta-requests'],['GET','beta-accounts'],['POST','beta-accounts/revoke',{email:lia.email}],['PATCH','invite-codes/'+lia.id,{maxUses:9}]])
 refused(await call(phone,method,path,body),403,'two_factor_required');
eq((await db.query('SELECT count(*)::int AS n FROM v2_beta_revocations')).rows[0].n,0);
refused(await factor(phone,'verify',spent),400,'invalid_code'); // the code used in confirm works once
for(const route of ['disable','recovery-codes'])refused(await factor(phone,route,await nextCode(owner,secret)),403,'two_factor_required');
await resetAttempts();
const same=await nextCode(owner,secret),race=await Promise.all([1,2,3].map(()=>factor(phone,'verify',same)));
eq(race.map(out=>out.status).sort(),[200,400,400],'one code, one use, also at the same time');
eq((await call(phone,'GET','stats')).status,200);
await db.query("UPDATE v2_admin_verified_sessions SET verified_until=now() WHERE token_hash=$1",[sha(phone.token)]);
refused(await call(phone,'GET','stats'),403,'two_factor_required');
const recovery=confirmed.json.recoveryCodes[0];
await resetAttempts();
eq((await factor(phone,'verify',recovery.toLowerCase())).json.recoveryCodesLeft,9);
refused(await factor(phone,'verify',recovery),400,'invalid_code');
refused(await factor(phone,'disable',confirmed.json.recoveryCodes[1]),400,'invalid_code'); // recovery codes only sign in
// Another admin is on their own, and cannot use this admin's code.
eq((await call(second,'GET','stats')).status,200);
const renewed=await factor(phone,'recovery-codes',await nextCode(owner,secret));
eq(renewed.json.recoveryCodes.length,10);
refused(await factor(phone,'verify',confirmed.json.recoveryCodes[2]),400,'invalid_code');

// ---------- Attempts are limited, then the right code waits too ----------
await resetAttempts();
for(let i=0;i<10;i++)refused(await factor(phone,'verify','12345'),400,'invalid_code');
refused(await factor(phone,'verify',await nextCode(owner,secret)),429,'too_many_attempts');
await resetAttempts();

// ---------- Actions and their log ----------
const before=(await log()).length;
eq((await call(owner,'POST','beta-accounts/revoke',{email:lia.email})).status,200);
eq((await call(owner,'POST','beta-accounts/restore',{email:lia.email})).status,200);
eq((await call(owner,'PATCH','invite-codes/'+lia.id,{maxUses:7})).status,200);
eq((await call(owner,'POST','beta-accounts/revoke',{email:'nobody@t193.invalid'})).status,404);
const invite=Number((await db.query("INSERT INTO v2_beta_invites(email,name,about) VALUES('new@t193.invalid','New','x') RETURNING id")).rows[0].id);
eq((await call(owner,'POST','beta-requests/'+invite+'/approve',{})).status,200);
eq((await call(owner,'POST','beta-requests/'+invite+'/decline',{})).status,200);
eq((await call(owner,'POST','beta-requests/999999/approve',{})).status,404);
eq((await call(owner,'POST','beta-accounts/revoke',{email:'new@t193.invalid'})).status,200);
eq((await log()).slice(before),[
 {admin_id:owner.id,action:'account.revoke',target_type:'account',target_id:lia.id,details:{}},
 {admin_id:owner.id,action:'account.restore',target_type:'account',target_id:lia.id,details:{}},
 {admin_id:owner.id,action:'invite_limit.change',target_type:'account',target_id:lia.id,details:{from:3,to:7}},
 {admin_id:owner.id,action:'invite.approve',target_type:'invite',target_id:invite,details:{from:'pending'}},
 {admin_id:owner.id,action:'invite.decline',target_type:'invite',target_id:invite,details:{from:'approved'}},
 {admin_id:owner.id,action:'account.revoke',target_type:'invite',target_id:invite,details:{}}]);
for(const sql of ["UPDATE v2_admin_audit SET action='a.b'",'DELETE FROM v2_admin_audit','TRUNCATE v2_admin_audit'])await assert.rejects(db.query(sql),/append-only/);
// No entry, no action.
await db.query("ALTER TABLE v2_admin_audit ADD CONSTRAINT t193_block CHECK(action<>'account.revoke') NOT VALID");
eq((await call(owner,'POST','beta-accounts/revoke',{email:max.email})).status,500);
eq((await db.query('SELECT count(*)::int AS n FROM v2_beta_revocations')).rows[0].n,0);
await db.query('ALTER TABLE v2_admin_audit DROP CONSTRAINT t193_block');
const page=(await call(owner,'GET','audit?limit=2')).json,rest=(await call(owner,'GET','audit?limit=100&before='+page.next)).json;
eq(page.entries.map(row=>row.target.label),['new@t193.invalid','new@t193.invalid']);
eq(page.entries[0].admin,{userId:owner.id,name:'Owner',email:owner.email});
eq(page.entries.length+rest.entries.length,(await log()).length);eq(rest.next,null);
eq((await call(owner,'GET','audit?action=account.restore')).json.entries.length,1);
for(const bad of ['audit?action=x','audit?limit=0','audit?before=x','users?limit=101','users?status=x','users?q='+'x'.repeat(101),'users?q=%00','stats?days=8'])eq((await call(owner,'GET',bad)).status,400,bad);

// ---------- Numbers ----------
const beat=randomUUID(),link=(age,who=lia)=>db.query("INSERT INTO v2_project_share_links(token_hash,owner_id,kind,project_id,created_at) VALUES($1,$2,'beat',$3,now()-$4::interval)",[randomBytes(32).toString('hex'),who.id,beat,age]);
const event=(kind,age)=>db.query("INSERT INTO v2_share_events(owner_id,kind,project_id,event,created_at) VALUES($1,'beat',$2,$3,now()-$4::interval)",[lia.id,beat,kind,age]);
for(const age of ['0 days','0 days','8 days','200 days'])await link(age);
for(const age of ['0 days','9 days','9 days'])await event('open',age);
await event('play','0 days');
await call(owner,'POST','beta-accounts/revoke',{email:max.email});
const week=(await call(owner,'GET','stats?days=7')).json;
eq(week.users,{total:4,withAccess:3,revoked:1,inPeriod:2,previousPeriod:1,pendingRequests:0});
eq(week.sends,{total:4,inPeriod:2,previousPeriod:1});eq(week.opens,{total:3,inPeriod:1,previousPeriod:2});
eq(week.series.length,7);
const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo'}).format(new Date());
eq(week.series.at(-1),{date:today,users:2,sends:2,opens:1});
for(const days of [30,90]){
 const out=(await call(owner,'GET','stats?days='+days)).json;
 eq(out.series.length,days);
 for(const key of ['users','sends','opens'])eq(out.series.reduce((sum,row)=>sum+row[key],0),out[key].inPeriod);
}

// ---------- User search ----------
const find=async query=>(await call(owner,'GET','users?'+query)).json;
const names=out=>out.users.map(row=>row.email.split('@')[0]);
eq(names(await find('q=LIABEATS')),['lia']);eq(names(await find('q=%40liabeats')),['lia']);eq(names(await find('q='+max.id)),['max']);
eq(names(await find('q=a_s')),['lia'],'_ is literal');eq(names(await find('q=100%25')),['max'],'% is literal');
eq(names(await find('q='+encodeURIComponent("' OR 1=1 --"))),[]);
eq(names(await find('status=revoked')),['max']);eq(names(await find('status=active')),['lia','second','owner']);
const firstPage=await find('limit=3'),lastPage=await find('limit=3&before='+firstPage.next);
eq([firstPage.total,...names(firstPage),...names(lastPage)],[4,'max','lia','second','owner']);eq(lastPage.next,null);
const row=(await find('q=lia')).users[0];
eq([row.sends,row.opens,row.beats,row.invites,row.admin,row.status],[4,3,0,{maxUses:7,used:0},false,'active']);
eq((await find('q=owner')).users[0].admin,true);

// ---------- Turning it off, and log out ----------
process.env.ADMIN_2FA_REQUIRED='true';
refused(await factor(owner,'disable',await nextCode(owner,secret)),409,'two_factor_mandatory');
process.env.ADMIN_2FA_REQUIRED='';
await db.query('DELETE FROM account_sessions WHERE token_hash=$1',[sha(phone.token)]);
eq((await db.query('SELECT count(*)::int AS n FROM v2_admin_verified_sessions')).rows[0].n,1,'log out ends the second step');
// A changed server key answers clearly and does not let anyone in.
await db.query("UPDATE v2_admin_verified_sessions SET verified_until=now()");
process.env.GOOGLE_CLIENT_SECRET='another-secret-not-real';
refused(await factor(owner,'verify',totpAtV2(secret,now())),503,'two_factor_unavailable');
process.env.GOOGLE_CLIENT_SECRET='t193-client-secret-not-real';
eq((await factor(owner,'verify',await nextCode(owner,secret))).status,200);
eq((await factor(owner,'disable',await nextCode(owner,secret))).json,{ok:true});
eq((await call(owner,'GET','me')).json.twoFactor,{enabled:false,verified:false,required:false,recoveryCodesLeft:0});
const text=JSON.stringify(await log());
for(const hidden of [secret,recovery,lia.email])eq(text.includes(hidden),false,'the log keeps no secrets or e-mails');

apiServer.close();await apiPool.end();await db.end();
console.log('T193 admin ok: '+checks+' checks (two-step sign-in, attempts, audit log, numbers, user search)');
