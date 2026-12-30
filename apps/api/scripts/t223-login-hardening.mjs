// T223 password guesses, look-ups by account number and failed sign-in alerts: the
// real compiled API over HTTP on a disposable PostgreSQL. T224: the author's name on a
// project that was shared in private.
//  - CI: S2_TEST_DATABASE_URL (localhost, onece_s2_ci); a fresh onece_t223_ci is created.
//  - Local: T223_LOCAL_DATABASE_URL (localhost) pointing at an EMPTY database.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID,scryptSync} from 'node:crypto';
import pg from 'pg';
import {runMigrations} from '../dist/migrations.js';
import {loginLimitsV2} from '../dist/login-guard.js';
import {loginAlertPolicyV2} from '../dist/login-alerts.js';

const isLocalHost=url=>['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
let databaseUrl=process.env.T223_LOCAL_DATABASE_URL;
if(databaseUrl){if(!isLocalHost(new URL(databaseUrl)))throw Error('Refusing non-local T223 database');}
else{
 const ci=process.env.S2_TEST_DATABASE_URL,url=ci?new URL(ci):null;
 if(process.env.CI!=='true'||process.env.GITHUB_ACTIONS!=='true'||!url||!isLocalHost(url)||url.pathname!=='/onece_s2_ci')throw Error('Refusing non-disposable PostgreSQL T223 run');
 const admin=new pg.Client({connectionString:ci});
 await admin.connect();
 await admin.query('DROP DATABASE IF EXISTS onece_t223_ci');
 await admin.query('CREATE DATABASE onece_t223_ci');
 await admin.end();
 url.pathname='/onece_t223_ci';databaseUrl=url.toString();
}
const sha=value=>createHash('sha256').update(String(value)).digest('hex');
const db=new pg.Pool({connectionString:databaseUrl,max:4});
if((await db.query("SELECT to_regclass('public.account_users') AS t")).rows[0].t)throw Error('T223 needs an empty database');
await runMigrations(db,{log(){}});

const RIGHT='right-password-t223',WRONG='wrong-password-t223',salt=randomBytes(16);
const passwordHash='scrypt$'+salt.toString('hex')+'$'+scryptSync(RIGHT,salt,64,{N:16384,r:8,p:1}).toString('hex');
async function account(name,username=null,password=null){
 const email=name+'@t223.invalid',token=randomBytes(32).toString('hex');
 const id=Number((await db.query('INSERT INTO account_users(email,email_verified,name,username,password_hash) VALUES($1,true,$2,$3,$4) RETURNING id',[email,name,username,password])).rows[0].id);
 await db.query("INSERT INTO account_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 day')",[id,sha(token)]);
 return {id,email,cookie:'onece_v2_session='+token};
}
const admin=await account('admin','adminbeats'),owner=await account('owner','ownerbeats',passwordHash);
const hidden=await account('hidden'),withBeat=await account('withbeat'),withPack=await account('withpack'),withTrash=await account('withtrash');
const WEB='https://web.t223.invalid';
Object.assign(process.env,{DATABASE_URL:databaseUrl,WEB_ORIGIN:WEB,ADMIN_ORIGIN:'https://admin.t223.invalid',ADMIN_USER_IDS:String(admin.id),ADMIN_EMAILS:'',ADMIN_2FA_REQUIRED:'',
 GOOGLE_CLIENT_ID:'t223-client',GOOGLE_CLIENT_SECRET:'t223-client-secret-not-real',GOOGLE_REDIRECT_URI:'https://api.t223.invalid/auth/google/callback'});
const {apiServer,apiPool}=await import('../dist/server.js');
await new Promise((ok,fail)=>{apiServer.once('error',fail);apiServer.listen(0,'127.0.0.1',ok);});
const base='http://127.0.0.1:'+apiServer.address().port;
let checks=0;const eq=(...args)=>{assert.deepEqual(...args);checks++;};
async function call(method,path,{cookie,ip,body}={}){
 const headers={Origin:WEB};
 if(cookie)headers.Cookie=cookie;
 if(ip)headers['X-Forwarded-For']=ip;
 if(body)headers['Content-Type']='application/json';
 const response=await fetch(base+path,{method,headers,body:body?JSON.stringify(body):undefined});
 const shown=Object.fromEntries([...response.headers].filter(([name])=>name!=='date'));
 return {status:response.status,headers:shown,text:await response.text(),cookies:response.headers.getSetCookie()};
}
const login=(email,password,ip,cookie)=>call('POST','/auth/login',{ip,cookie,body:{email,password}});
const bucket=async(scope,subject)=>Number((await db.query('SELECT hits FROM v2_api_rate_limits WHERE scope=$1 AND subject_hash=$2',[scope,sha(subject)])).rows[0]?.hits??0);
const fill=(scope,subject,hits,age='0 minutes')=>db.query(`INSERT INTO v2_api_rate_limits(scope,subject_hash,window_started_at,hits) VALUES($1,$2,now()-$4::interval,$3)
 ON CONFLICT(scope,subject_hash) DO UPDATE SET hits=$3,window_started_at=now()-$4::interval`,[scope,sha(subject),hits,age]);
const sessions=async id=>Number((await db.query('SELECT count(*) FROM account_sessions WHERE user_id=$1',[id])).rows[0].count);
// The count for the alerts is written after the answer.
async function until(read,expected,message){
 for(let i=0;i<100&&await read()!==expected;i++)await new Promise(ok=>setTimeout(ok,20));
 eq(await read(),expected,message);
}

// ---------- 1. Past the limit nothing is checked, not even the right password ----------
const attacker='203.0.113.7',missing='missing@t223.invalid';
const tries=loginLimitsV2.origin.limit;
const answers=async email=>{
 const out=[];
 for(let i=0;i<tries;i++)out.push(await login(email,WRONG,attacker));
 return out;
};
const known=await answers(owner.email);
await fill(loginLimitsV2.source.scope,attacker,1); // 40 a minute for one address; this loop is about one e-mail.
const unknown=await answers(missing);
eq(known.map(a=>a.status),Array(tries).fill(401));
eq(unknown,known,'an e-mail without an account gets the same answers');
await fill(loginLimitsV2.source.scope,attacker,1);
const work=await bucket('login-work','all-identities');
const late=await login(owner.email,RIGHT,attacker),lateMissing=await login(missing,RIGHT,attacker);
eq([late.status,JSON.parse(late.text)],[429,{error:'Too many attempts. Please try later.'}],'the right password from the guessing address');
assert.ok(Number(late.headers['retry-after'])>0&&Number(late.headers['retry-after'])<=loginLimitsV2.origin.minutes*60);checks++;
const withoutWait=answer=>({...answer,headers:{...answer.headers,'retry-after':'n'}});
eq(withoutWait(lateMissing),withoutWait(late),'the same answer at the limit');
eq(await bucket('login-work','all-identities'),work,'no password work past the limit');
eq(await sessions(owner.id),1,'no session for the attacker');

// ---------- A stranger does not lock the owner out ----------
const ownerIp='198.51.100.20';
const first=await login(owner.email,RIGHT,ownerIp);
eq([first.status,first.cookies.length],[200,2],'the owner, from another address, during the attack');
const browser=first.cookies.find(c=>c.startsWith('onece_v2_browser='));
assert.match(browser,/^onece_v2_browser=\d{10}\.[A-Za-z0-9_-]{43}; HttpOnly; Secure; SameSite=None; Path=\/; Max-Age=15552000$/);checks++;
const browserCookie=browser.split(';')[0];
// Guesses from many addresses use up the account's ceiling and the shared budget.
await fill(loginLimitsV2.account.scope,owner.email,loginLimitsV2.account.limit);
await fill('login-work','all-identities',100000);
eq((await login(owner.email,RIGHT,'198.51.100.21')).status,429,'an unknown browser waits');
eq((await login(owner.email,RIGHT,attacker,browserCookie)).status,200,'the owner\'s browser does not, even on the attacker\'s network');
const forged=browserCookie.slice(0,-4)+(browserCookie.endsWith('AAAA')?'BBBB':'AAAA');
eq((await login(owner.email,RIGHT,attacker,forged)).status,429,'a forged cookie is an unknown browser');
eq((await login(admin.email,RIGHT,attacker,browserCookie)).status,429,'the cookie is for one account only');
// A known browser has a limit too (a stolen laptop still cannot guess for ever).
await fill(loginLimitsV2.browser.scope,owner.id,loginLimitsV2.browser.limit);
eq((await login(owner.email,RIGHT,ownerIp,browserCookie)).status,429);
await fill(loginLimitsV2.browser.scope,owner.id,loginLimitsV2.browser.limit,'16 minutes');
eq((await login(owner.email,RIGHT,ownerIp,browserCookie)).status,200,'the window ends by itself');
// Someone signed in with Google also makes the browser a known one.
const me=await call('GET','/auth/me',{cookie:owner.cookie});
eq([me.status,me.cookies.length],[200,1]);
eq((await call('GET','/auth/me',{cookie:owner.cookie+'; '+browserCookie})).cookies,[],'a good cookie is not sent again');
await db.query("DELETE FROM v2_api_rate_limits WHERE scope LIKE 'login-%'");
// Guesses sent at the same time do not slip through the limit.
const burst=await Promise.all(Array.from({length:40},()=>login(owner.email,WRONG,'203.0.113.9')));
assert.ok(burst.filter(a=>a.status===401).length<=tries&&burst.every(a=>[401,429].includes(a.status)));checks++;

// ---------- 2. Alerts ----------
const {account:perAccount,total,minutes}=loginAlertPolicyV2;
const alertRows=async()=>(await db.query('SELECT admin_id,action,target_type,target_id::int,details FROM v2_admin_audit ORDER BY action')).rows;
const alertCount=async()=>(await alertRows()).length;
await until(()=>bucket(total.scope,'all-accounts'),burst.filter(a=>a.status===401||a.text.includes('Too many')).length,'every refused guess is counted');
eq(await alertCount(),0,'a few failures raise nothing');
await fill(perAccount.scope,owner.id,perAccount.moreThan);await fill(total.scope,'all-accounts',total.moreThan);
await fill(loginLimitsV2.origin.scope,attacker+' '+owner.email,tries); // refused guesses count as failures
await Promise.all(Array.from({length:8},()=>login(owner.email,WRONG,attacker)));
await until(()=>bucket(total.scope,'all-accounts'),total.moreThan+8);
await until(alertCount,2);
eq(await alertRows(),[
 {admin_id:0,action:'login.account_failures',target_type:'account',target_id:owner.id,details:{moreThan:50,minutes:60}},
 {admin_id:0,action:'login.total_failures',target_type:null,target_id:null,details:{moreThan:200,minutes:60}}
],'one per reason, with no e-mail, address or password');
await login(owner.email,WRONG,attacker);await until(()=>bucket(total.scope,'all-accounts'),total.moreThan+9);
eq(await alertCount(),2,'not again in the same hour');
await fill('login-alert','account',5,(minutes+1)+' minutes');
await login(owner.email,WRONG,attacker);await until(alertCount,3,'again after an hour');
const bell=JSON.parse((await call('GET','/api/notifications',{cookie:admin.cookie})).text);
eq([bell.unread,bell.items,bell.alerts.length],[0,[],3]);
eq(Object.keys(bell.alerts[0]),['id','reason','moreThan','minutes','createdAt','unread']);
eq([bell.alerts[0].reason,bell.alerts[0].moreThan,bell.alerts[0].minutes,bell.alerts[0].unread],['account',50,60,true]);
await call('POST','/api/notifications/seen',{cookie:admin.cookie});
eq(JSON.parse((await call('GET','/api/notifications',{cookie:admin.cookie})).text).alerts.map(a=>a.unread),[false,false,false]);
eq('alerts' in JSON.parse((await call('GET','/api/notifications',{cookie:owner.cookie})).text),false,'admins only');
const log=JSON.parse((await call('GET','/api/admin/audit?action=login.account_failures',{cookie:admin.cookie})).text).entries;
eq(log.map(e=>[e.admin,e.target]),Array(2).fill([null,{type:'account',id:String(owner.id),label:owner.email}]));

// ---------- 3. An account number alone gives nothing ----------
async function publish(user,kind,deleted=false){
 const id=randomUUID();
 if(kind==='pack')await db.query('INSERT INTO library_packs(id,user_id,title) VALUES($1,$2,$3)',[id,user.id,'Item']);
 else{
  const audio=(await db.query(`INSERT INTO library_files(user_id,kind,object_key,original_name,content_type,byte_size,status,sha256)
   VALUES($1,'audio',$2,'Item.mp3','audio/mpeg',9,'ready',$3) RETURNING id`,[user.id,'t223/'+id,sha(id)])).rows[0].id;
  await db.query('INSERT INTO library_beats(id,user_id,title,audio_file_id,deleted_at) VALUES($1,$2,$3,$4,$5)',[id,user.id,'Item',audio,deleted?new Date():null]);
 }
 await db.query('INSERT INTO v2_public_projects(user_id,kind,project_id) VALUES($1,$2,$3)',[user.id,kind,id]);
}
await publish(withBeat,'beat');await publish(withPack,'pack');await publish(withTrash,'beat',true);
await db.query("UPDATE account_users SET avatar_key='users/'||id||'/avatar/t223.jpg',avatar_updated_at=now()");
const NOBODY=2000000000;
for(const route of ['profile','avatar','follows']){
 const read=(id,cookie)=>call('GET','/api/public/'+route+'/'+id,{cookie});
 const none=await read(NOBODY);
 eq(none.status,404,route);
 eq(await read(hidden.id),none,route+': the same answer as an account that does not exist');
 eq(await read(withTrash.id),none,route+': a published item in the trash is not published');
 eq(await read(hidden.id,owner.cookie),none,route+': also for another signed-in account');
 eq(await read(99999999999),none,route+': a number too large for an account');
 // This run has no storage, so an avatar that may be seen answers 503.
 const seen=route==='avatar'?503:200;
 for(const [id,cookie] of [[hidden.id,hidden.cookie],[owner.id],[withBeat.id],[withPack.id]])eq((await read(id,cookie)).status,seen,route);
}
eq((await call('GET','/api/public/profile/ownerbeats')).status,200,'@username links');
eq(JSON.parse((await call('GET','/api/public/profile/'+hidden.id,{cookie:hidden.cookie})).text).profile.name,'hidden','the owner sees the own profile');
// Follows: a hidden account is not listed by the ones that follow it, and can still be unfollowed.
await db.query('INSERT INTO v2_profile_follows(follower_id,followed_id) VALUES($1,$2),($1,$3)',[owner.id,hidden.id,withBeat.id]);
const list=JSON.parse((await call('GET','/api/public/follows/'+owner.id)).text);
eq([list.followingCount,list.followingUsers.map(u=>u.id)],[1,[withBeat.id]]);
eq((await call('POST','/api/public/follows/'+hidden.id,{cookie:withPack.cookie})).status,404);
eq((await call('DELETE','/api/public/follows/'+hidden.id,{cookie:withPack.cookie})).status,404);
eq((await call('DELETE','/api/public/follows/'+hidden.id,{cookie:owner.cookie})).status,200);

// ---------- 4. T224: who may open a project reads who made it, and nobody else ----------
const song=(await db.query(`INSERT INTO library_files(user_id,kind,object_key,original_name,content_type,byte_size,status,sha256)
 VALUES($1,'audio','t224/song','Song.mp3','audio/mpeg',9,'ready',$2) RETURNING id`,[hidden.id,sha('t224')])).rows[0].id;
const project={beat:randomUUID(),pack:randomUUID()};
await db.query('INSERT INTO library_beats(id,user_id,title,audio_file_id) VALUES($1,$2,$3,$4)',[project.beat,hidden.id,'Private beat',song]);
await db.query('INSERT INTO library_packs(id,user_id,title) VALUES($1,$2,$3)',[project.pack,hidden.id,'Private pack']);
await db.query('INSERT INTO library_pack_beats(pack_id,beat_id,position) VALUES($1,$2,0)',[project.pack,project.beat]);
const linked=await account('linked'),invited=await account('invited','invitedbeats'),stranger=await account('stranger');
const as=who=>({cookie:who?.cookie}),json=answer=>JSON.parse(answer.text);
const nameOf=async name=>db.query('UPDATE account_users SET name=$1 WHERE id=$2',[name,hidden.id]);
for(const kind of ['beat','pack']){
 const play=who=>call('GET',['/api/public/play',hidden.id,kind,project[kind]].join('/'),as(who));
 const refused=async(who,message)=>{const out=await play(who);eq([out.status,json(out)],[404,{error:'Project not available for playback'}],kind+': '+message);};
 const named=async(who,message)=>{
  const out=await play(who);
  eq([out.status,json(out).project?.owner],[200,{name:'hidden',username:null}],kind+': '+message);
  assert.ok(!/@t223|avatar|picture/.test(out.text),kind+': no e-mail or photo');checks++;
 };
 await named(hidden,'the owner');
 for(const [who,message] of [[undefined,'a guest'],[linked,'before the link'],[invited,'before the invite'],[stranger,'another account']])await refused(who,message);
 const {token}=json(await call('POST','/api/public/share/'+kind+'/'+project[kind],{...as(hidden),body:{}}));
 eq((await call('POST','/api/public/redeem/'+token,as(linked))).status,200);
 const people='/api/sharing/'+kind+'/'+project[kind]+'/people';
 const added=await call('POST',people,{...as(hidden),body:{username:'invitedbeats',permission:'listen'}});
 assert.ok(added.status<300,added.text);checks++;
 await named(linked,'came through the link');await named(invited,'was invited');
 await refused(stranger,'another account, after both');await refused(undefined,'a guest, after both');
 eq((await call('GET','/api/public/profile/'+hidden.id,as(linked))).status,404,'the profile stays closed');
 await nameOf('hidden@t223.invalid');
 eq(json(await play(linked)).project.owner,{name:null,username:null},'an e-mail used as a name is not shown');
 await nameOf('hidden');
 eq((await call('DELETE',people+'/'+invited.id,as(hidden))).status,200);
 await refused(invited,'the invite was taken back');
}
await db.query("UPDATE account_users SET username='hiddenbeats' WHERE id=$1",[hidden.id]);
eq(json(await call('GET','/api/public/play/'+hidden.id+'/beat/'+project.beat,as(linked))).project.owner,{name:'hidden',username:'hiddenbeats'});

await new Promise(ok=>apiServer.close(ok));
await apiPool.end();await db.end();
console.log('T223 login hardening: '+checks+' checks passed');
