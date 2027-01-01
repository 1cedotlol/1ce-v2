// T133 beta invites and owner-only admin: the real compiled API over HTTP on a
// disposable PostgreSQL. Google's token/userinfo endpoints are faked in-process.
//  - CI: S2_TEST_DATABASE_URL (localhost, onece_s2_ci); a fresh onece_t133_ci is created.
//  - Local: T133_LOCAL_DATABASE_URL (localhost) pointing at an EMPTY database.
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import pg from 'pg';

const local=process.env.T133_LOCAL_DATABASE_URL;
const ci=process.env.S2_TEST_DATABASE_URL;
const isLocalHost=url=>['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
let databaseUrl;
if(local){
 const url=new URL(local);
 if(!['postgres:','postgresql:'].includes(url.protocol)||!isLocalHost(url))throw Error('Refusing non-local T133 database');
 databaseUrl=local;
}else{
 const url=ci?new URL(ci):null;
 if(process.env.CI!=='true'||process.env.GITHUB_ACTIONS!=='true'||!url||!isLocalHost(url)||url.pathname!=='/onece_s2_ci')
  throw Error('Refusing non-disposable PostgreSQL T133 run');
 const admin=new pg.Client({connectionString:ci});
 await admin.connect();
 await admin.query('DROP DATABASE IF EXISTS onece_t133_ci');
 await admin.query('CREATE DATABASE onece_t133_ci');
 await admin.end();
 url.pathname='/onece_t133_ci';
 databaseUrl=url.toString();
}
const sha=value=>createHash('sha256').update(String(value)).digest('hex');
const shaBase64=value=>createHash('sha256').update(value).digest('base64url');
const db=new pg.Pool({connectionString:databaseUrl,max:4});
if((await db.query("SELECT to_regclass('public.account_users') AS t")).rows[0].t)throw Error('T133 needs an empty database');
const migrations=resolve(dirname(fileURLToPath(import.meta.url)),'../../../history/database');
for(const file of readdirSync(migrations).filter(name=>/^\d{3}_.*\.sql$/.test(name)&&!name.includes('safe_psql')).sort())
 await db.query(readFileSync(resolve(migrations,file),'utf8'));
// 029 is idempotent: a second run changes nothing and does not fail.
await db.query(readFileSync(resolve(migrations,'029_t133_beta_invites.sql'),'utf8'));
await db.query(readFileSync(resolve(migrations,'031_invite_codes.sql'),'utf8'));

async function account(email,{googleId=null}={}){
 const id=Number((await db.query('INSERT INTO account_users(email,email_verified,name,google_id) VALUES($1,true,$2,$3) RETURNING id',[email,email.split('@')[0],googleId])).rows[0].id);
 const token=randomBytes(32).toString('hex');
 await db.query("INSERT INTO account_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 day')",[id,sha(token)]);
 return {id,email,token};
}
const owner=await account('owner@t133.invalid'),member=await account('member@t133.invalid',{googleId:'google-member'});
await db.query("INSERT INTO library_folders(id,user_id,title) VALUES(gen_random_uuid(),$1,'Member folder')",[member.id]);

const WEB='https://web.t133.invalid';
Object.assign(process.env,{
 DATABASE_URL:databaseUrl,WEB_ORIGIN:WEB,ADMIN_ORIGIN:'https://admin.t133.invalid',ADMIN_USER_IDS:String(owner.id),ADMIN_EMAILS:'',WEB_BETA_GOOGLE_EMAILS:'listed@t133.invalid',
 GOOGLE_CLIENT_ID:'t133-client',GOOGLE_CLIENT_SECRET:'t133-client-secret-not-real',GOOGLE_REDIRECT_URI:'https://api.t133.invalid/auth/google/callback'
});
const {apiServer,apiPool}=await import('../dist/server.js');
// Fake Google: the next callback signs in as this identity.
let google={sub:'none',email:'none@t133.invalid'};
const realFetch=globalThis.fetch;
globalThis.fetch=async(url,init)=>{
 const target=String(url);
 if(target.startsWith('https://oauth2.googleapis.com/token'))return new Response(JSON.stringify({access_token:'t133-fake-access'}),{status:200});
 if(target.startsWith('https://openidconnect.googleapis.com/v1/userinfo'))return new Response(JSON.stringify({sub:google.sub,email:google.email,email_verified:true,name:'Google '+google.email.split('@')[0]}),{status:200});
 return realFetch(url,init);
};
await new Promise((ok,fail)=>{apiServer.once('error',fail);apiServer.listen(0,'127.0.0.1',ok);});
const base='http://127.0.0.1:'+apiServer.address().port;
async function call(who,method,path,body,{ip='203.0.113.1',origin=WEB}={}){
 const headers={'X-Forwarded-For':ip};
 if(origin)headers.Origin=origin;
 if(who)headers.Cookie='onece_v2_session='+who.token;
 if(body!==undefined)headers['Content-Type']='application/json';
 const response=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
 const text=await response.text();
 return {status:response.status,text,json:text?JSON.parse(text):null};
}
async function googleLogin(identity){
 google=identity;
 const verifier=randomBytes(32).toString('base64url');
 const start=await fetch(base+'/auth/google?challenge='+shaBase64(verifier),{redirect:'manual'});
 const state=new URL(start.headers.get('location')).searchParams.get('state');
 const back=await fetch(base+'/auth/google/callback?state='+state+'&code=t133-code',{redirect:'manual',headers:{Cookie:'onece_v2_google_state='+state}});
 const location=new URL(back.headers.get('location'));
 const loginCode=location.searchParams.get('login_code');
 if(!loginCode)return {denied:location.searchParams.get('login')};
 const exchange=await fetch(base+'/auth/google/exchange',{method:'POST',headers:{Origin:WEB,'Content-Type':'application/json'},body:JSON.stringify({loginCode,verifier})});
 assert.equal(exchange.status,200);
 const token=exchange.headers.get('set-cookie').match(/onece_v2_session=([a-f0-9]{64})/)[1];
 return {token};
}
const invites=async()=>(await db.query('SELECT email,name,instagram,about,status FROM v2_beta_invites ORDER BY id')).rows;
const request=(email,extra={})=>({name:'Lia Santos',email,instagram:'@lia.beats',about:'I produce trap and drill beats in São Paulo.',website:'',...extra});
let checks=0;const ok=(...args)=>{assert.ok(...args);checks++;};const eq=(...args)=>{assert.equal(...args);checks++;};

// ---------- Public form ----------
const first=await call(null,'POST','/api/public/beta-requests',request('Lia@Example.TEST'),{ip:'198.51.100.1'});
eq(first.status,202);
assert.deepEqual(await invites(),[{email:'lia@example.test',name:'Lia Santos',instagram:'lia.beats',about:'I produce trap and drill beats in São Paulo.',status:'pending'}]);
// Same answer for an e-mail that already asked and for one that already has an account; nothing new is stored.
const again=await call(null,'POST','/api/public/beta-requests',request('lia@example.test',{name:'Other name'}),{ip:'198.51.100.2'});
const existing=await call(null,'POST','/api/public/beta-requests',request('member@t133.invalid'),{ip:'198.51.100.3'});
for(const out of [again,existing]){eq(out.status,first.status);eq(out.text,first.text);}
eq((await invites()).length,1);
// Honeypot: same answer, nothing stored.
const bot=await call(null,'POST','/api/public/beta-requests',request('bot@example.test',{website:'http://spam.example'}),{ip:'198.51.100.4'});
eq(bot.status,202);eq(bot.text,first.text);eq((await invites()).length,1);
// Server-side validation.
for(const [index,bad] of [{name:''},{email:'not-an-email'},{about:''},{about:'x'.repeat(301)},{instagram:'not a handle!'},{name:'n'.repeat(81)}].entries()){
 const out=await call(null,'POST','/api/public/beta-requests',request('valid@example.test',bad),{ip:index<5?'198.51.100.5':'198.51.100.12'});
 eq(out.status,400,JSON.stringify(bad));
}
eq((await invites()).length,1);
// Per-IP limit: 5 per hour, then 429 (198.51.100.5 used its 5 above).
eq((await call(null,'POST','/api/public/beta-requests',request('valid@example.test'),{ip:'198.51.100.5'})).status,429);
eq((await invites()).length,1);
// Per-e-mail limit: after 3 a day the answer is unchanged but nothing is stored (lia@ already used 2).
eq((await call(null,'POST','/api/public/beta-requests',request('fresh@example.test'),{ip:'198.51.100.6'})).status,202);
await db.query("DELETE FROM v2_beta_invites WHERE email='fresh@example.test'");
for(const ip of ['198.51.100.7','198.51.100.8'])eq((await call(null,'POST','/api/public/beta-requests',request('fresh@example.test'),{ip})).status,202);
eq((await invites()).filter(row=>row.email==='fresh@example.test').length,1,'second and third still store when the row is gone');
await db.query("DELETE FROM v2_beta_invites WHERE email='fresh@example.test'");
const limited=await call(null,'POST','/api/public/beta-requests',request('fresh@example.test'),{ip:'198.51.100.9'});
eq(limited.status,202);eq(limited.text,first.text);
eq((await invites()).filter(row=>row.email==='fresh@example.test').length,0,'fourth request of the day is not stored');
await call(null,'POST','/api/public/beta-requests',request('decline-me@example.test',{name:'Decline Me'}),{ip:'198.51.100.10'});

// ---------- Admin access ----------
eq((await call(owner,'GET','/api/admin/me')).status,200);
for(const who of [member,null])for(const path of ['/api/admin/me','/api/admin/beta-requests','/api/admin/beta-accounts'])eq((await call(who,'GET',path)).status,404,path);
// Bell: the owner sees new requests; the member does not.
const ownerBell=await call(owner,'GET','/api/notifications');
ok(ownerBell.json.items.some(item=>item.event==='beta-request'&&item.viewer.name==='Lia Santos'));
ok(!(await call(member,'GET','/api/notifications')).text.includes('Lia Santos'));
const pending=await call(owner,'GET','/api/admin/beta-requests');
eq(pending.status,200);eq(pending.json.requests.length,2);eq(pending.json.counts.pending,2);
const lia=pending.json.requests.find(row=>row.email==='lia@example.test');
const declineMe=pending.json.requests.find(row=>row.email==='decline-me@example.test');
// Writes need the web Origin (T129) and the owner.
eq((await call(owner,'POST','/api/admin/beta-requests/'+lia.id+'/approve',{},{origin:null})).status,403);
eq((await call(member,'POST','/api/admin/beta-requests/'+lia.id+'/approve',{})).status,404);
eq((await invites()).find(row=>row.email==='lia@example.test').status,'pending');

// ---------- Approve, decline, then sign in ----------
eq((await googleLogin({sub:'google-lia',email:'lia@example.test'})).denied,'beta_access','not approved yet');
const approved=await call(owner,'POST','/api/admin/beta-requests/'+lia.id+'/approve',{});
eq(approved.status,200);eq(approved.json.request.status,'approved');
ok(approved.json.message.includes('lia@example.test')&&approved.json.message.includes(WEB+'/login'));
// T235: the message again, without approving again, sending e-mail or writing anything.
const same=(...args)=>{assert.deepEqual(...args);checks++;};
const kept=async()=>(await db.query(`SELECT (SELECT json_agg(i ORDER BY i.id) FROM v2_beta_invites i) AS invites,(SELECT count(*)::int FROM v2_admin_audit) AS events`)).rows[0];
const messagePath=id=>'/api/admin/beta-requests/'+id+'/message',stored=await kept();
const reread=await call(owner,'GET',messagePath(lia.id));
same([reread.status,reread.json],[200,{email:'lia@example.test',message:approved.json.message}]);
same([(await call(owner,'GET',messagePath(declineMe.id))).status,(await call(owner,'GET',messagePath(declineMe.id))).json.code],[409,'not_approved']);
same([(await call(owner,'GET',messagePath(999999))).status,(await call(owner,'GET',messagePath(999999))).json.code],[404,'request_not_found']);
for(const who of [member,null])same((await call(who,'GET',messagePath(lia.id))).json,{error:'Not found'});
eq((await call(owner,'POST',messagePath(lia.id),{})).status,404,'the message is only read');
same(await kept(),stored,'reading the message changes nothing');
const declined=await call(owner,'POST','/api/admin/beta-requests/'+declineMe.id+'/decline',{});
eq(declined.status,200);eq(declined.json.request.status,'declined');eq(declined.json.message,null);
eq((await call(owner,'GET','/api/admin/beta-requests?status=declined')).json.requests[0].email,'decline-me@example.test');
eq((await googleLogin({sub:'google-decline',email:'decline-me@example.test'})).denied,'beta_access');
const liaLogin=await googleLogin({sub:'google-lia',email:'lia@example.test'});
const liaMe=await call({token:liaLogin.token},'GET','/auth/me');
eq(liaMe.status,200);eq(liaMe.json.user.email,'lia@example.test');eq(liaMe.json.user.web_beta,true);
// WEB_BETA_GOOGLE_EMAILS keeps working.
ok((await googleLogin({sub:'google-listed',email:'listed@t133.invalid'})).token);
const accounts=await call(owner,'GET','/api/admin/beta-accounts');
ok(accounts.json.accounts.some(row=>row.email==='lia@example.test'&&row.status==='active'));
ok(accounts.json.accounts.find(row=>row.userId===owner.id).admin);

// ---------- Revoke keeps the data, ends sessions and blocks sign-in ----------
const before=(await db.query('SELECT count(*)::int AS n FROM library_folders WHERE user_id=$1',[member.id])).rows[0].n;
eq((await call(owner,'POST','/api/admin/beta-accounts/revoke',{email:'owner@t133.invalid'})).status,400,'the admin cannot revoke itself');
eq((await call(owner,'POST','/api/admin/beta-accounts/revoke',{email:'member@t133.invalid'})).status,200);
eq((await call(member,'GET','/auth/me')).status,401,'open session ended');
eq((await googleLogin({sub:'google-member',email:'member@t133.invalid'})).denied,'beta_access');
eq((await db.query('SELECT count(*)::int AS n FROM account_users WHERE id=$1',[member.id])).rows[0].n,1,'account kept');
eq((await db.query('SELECT count(*)::int AS n FROM library_folders WHERE user_id=$1',[member.id])).rows[0].n,before,'data kept');
ok((await call(owner,'GET','/api/admin/beta-accounts')).json.accounts.some(row=>row.email==='member@t133.invalid'&&row.status==='revoked'));
// A revoked person asking again does not create a duplicate account path; restoring brings access back.
eq((await call(owner,'POST','/api/admin/beta-accounts/restore',{email:'member@t133.invalid'})).status,200);
ok((await googleLogin({sub:'google-member',email:'member@t133.invalid'})).token);
// Revoking an approved invite that never signed in blocks its first sign-in.
await call(null,'POST','/api/public/beta-requests',request('later@example.test',{name:'Later'}),{ip:'198.51.100.11'});
const later=(await call(owner,'GET','/api/admin/beta-requests')).json.requests.find(row=>row.email==='later@example.test');
await call(owner,'POST','/api/admin/beta-requests/'+later.id+'/approve',{});
ok((await call(owner,'GET','/api/admin/beta-accounts')).json.invited.some(row=>row.email==='later@example.test'));
eq((await call(owner,'POST','/api/admin/beta-accounts/revoke',{email:'later@example.test'})).status,200);
eq((await googleLogin({sub:'google-later',email:'later@example.test'})).denied,'beta_access');
// Approving again lifts it.
await call(owner,'POST','/api/admin/beta-requests/'+later.id+'/approve',{});
ok((await googleLogin({sub:'google-later',email:'later@example.test'})).token);

// ---------- Admin site origin: /api/admin/* only ----------
const ADMIN='https://admin.t133.invalid';
const fromAdmin=await call(owner,'GET','/api/admin/beta-accounts',undefined,{origin:ADMIN});
eq(fromAdmin.status,200);
eq((await fetch(base+'/api/admin/me',{headers:{Origin:ADMIN,Cookie:'onece_v2_session='+owner.token}})).headers.get('access-control-allow-origin'),ADMIN);
for(const path of ['/api/invites/me','/api/notifications','/auth/me'])eq((await call(owner,'GET',path,undefined,{origin:ADMIN})).status,403,'admin origin must not reach '+path);
eq((await call(owner,'GET','/api/admin/me',undefined,{origin:'https://evil.t133.invalid'})).status,403);

// ---------- Personal invite codes ----------
eq((await call(null,'GET','/api/invites/me')).status,401);
const host=await account('host@t133.invalid');
const mine=await call(host,'GET','/api/invites/me');
eq(mine.status,200);ok(/^[A-HJ-NP-Z2-9]{8}$/.test(mine.json.code));eq(mine.json.maxUses,3);eq(mine.json.remaining,3);eq(mine.json.invited.length,0);
eq((await call(host,'GET','/api/invites/me')).json.code,mine.json.code,'the code is stable');
const code=mine.json.code,typed=code.slice(0,4).toLowerCase()+'-'+code.slice(4);
// A code approves at once and the person can sign in with Google.
const joined=await call(null,'POST','/api/public/beta-requests',request('friend1@example.test',{name:'Friend One',invite:typed}),{ip:'198.51.100.20'});
eq(joined.status,200);eq(joined.json.approved,true);
eq((await db.query("SELECT status,invited_by FROM v2_beta_invites WHERE email='friend1@example.test'")).rows[0].invited_by,host.id);
ok((await googleLogin({sub:'google-friend1',email:'friend1@example.test'})).token);
// A pending request is upgraded by a code.
await call(null,'POST','/api/public/beta-requests',request('friend2@example.test',{name:'Friend Two'}),{ip:'198.51.100.21'});
eq((await call(null,'POST','/api/public/beta-requests',request('friend2@example.test',{name:'Friend Two',invite:code}),{ip:'198.51.100.22'})).json.approved,true);
eq((await db.query("SELECT status FROM v2_beta_invites WHERE email='friend2@example.test'")).rows[0].status,'approved');
// An e-mail that already has an account gets the same answer and spends no use.
const sameAnswer=await call(null,'POST','/api/public/beta-requests',request('member@t133.invalid',{invite:code}),{ip:'198.51.100.23'});
eq(sameAnswer.status,joined.status);eq(sameAnswer.text,joined.text);
eq((await call(host,'GET','/api/invites/me')).json.remaining,1);
// Concurrent requests never spend more uses than the code has.
const race=await Promise.all(['racer1','racer2','racer3'].map((who,index)=>call(null,'POST','/api/public/beta-requests',request(who+'@example.test',{name:who,invite:code}),{ip:'198.51.100.3'+index})));
eq(race.filter(out=>out.status===200).length,1);eq(race.filter(out=>out.status===400).length,2);
const after=(await call(host,'GET','/api/invites/me')).json;
eq(after.used,3);eq(after.remaining,0);eq(after.invited.length,3);
ok(after.invited.some(row=>row.name==='Friend One'&&row.joined)&&after.invited.every(row=>!('email' in row)));
// Used up, invalid and malformed codes are refused and store nothing.
for(const [index,bad] of [code,'ZZZZZZZZ','not a code'].entries()){
 const out=await call(null,'POST','/api/public/beta-requests',request('nope'+index+'@example.test',{invite:bad}),{ip:'198.51.100.4'+index});
 eq(out.status,400);
}
eq((await db.query("SELECT count(*)::int AS n FROM v2_beta_invites WHERE email LIKE 'nope%'")).rows[0].n,0);
// The admin can change one account's limit; nobody else can.
eq((await call(member,'PATCH','/api/admin/invite-codes/'+host.id,{maxUses:10})).status,404);
eq((await call(owner,'PATCH','/api/admin/invite-codes/'+host.id,{maxUses:-1})).status,400);
const raised=await call(owner,'PATCH','/api/admin/invite-codes/'+host.id,{maxUses:4},{origin:ADMIN});
eq(raised.status,200);eq(raised.json.invites.maxUses,4);
ok((await call(owner,'GET','/api/admin/beta-accounts')).json.accounts.some(row=>row.userId===host.id&&row.invites.maxUses===4&&row.invites.used===3));
eq((await call(null,'POST','/api/public/beta-requests',request('fourth@example.test',{name:'Fourth',invite:code}),{ip:'198.51.100.50'})).status,200);
ok((await call(owner,'GET','/api/admin/beta-requests?status=approved')).json.requests.some(row=>row.email==='fourth@example.test'&&row.invitedBy?.userId===host.id));
// A revoked account's code stops working.
await db.query('UPDATE v2_invite_codes SET max_uses=10 WHERE user_id=$1',[host.id]);
await call(owner,'POST','/api/admin/beta-accounts/revoke',{email:'host@t133.invalid'});
eq((await call(null,'POST','/api/public/beta-requests',request('fifth@example.test',{invite:code}),{ip:'198.51.100.51'})).status,400);

apiServer.close();await apiPool.end();await db.end();
console.log('T133 beta invites ok: '+checks+' checks (form, limits, honeypot, same answer, admin-only, admin origin, approve/decline, Google sign-in, revoke/restore, invite codes)');
