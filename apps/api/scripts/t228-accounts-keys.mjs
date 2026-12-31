// T228 accounts, limits and stored credentials: the real compiled API over HTTP on a disposable
// PostgreSQL. The connector's "Share and download" is in t168-mcp-connector.mjs.
//  - CI: S2_TEST_DATABASE_URL (localhost, onece_s2_ci); a fresh onece_t228_ci is created.
//  - Local: T228_LOCAL_DATABASE_URL (localhost) pointing at an EMPTY database.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID,scryptSync} from 'node:crypto';
import pg from 'pg';
import {runMigrations} from '../dist/migrations.js';
import {deleteOldGoogleLoginsV2,googleLoginLimitV2,loginLimitsV2} from '../dist/login-guard.js';
import {openWithV2,publishingConfig,sealPublishing} from '../dist/publishing-secrets.js';
import {sealAgainV2} from '../dist/publishing-rekey.js';
import {disconnectYouTube} from '../dist/youtube-connection.js';
import {handleGmailV2} from '../dist/gmail-connection.js';
import {handleGoogleDriveV2} from '../dist/google-drive-connection.js';

const isLocalHost=url=>['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
let databaseUrl=process.env.T228_LOCAL_DATABASE_URL;
if(databaseUrl){if(!isLocalHost(new URL(databaseUrl)))throw Error('Refusing non-local T228 database');}
else{
 const ci=process.env.S2_TEST_DATABASE_URL,url=ci?new URL(ci):null;
 if(process.env.CI!=='true'||process.env.GITHUB_ACTIONS!=='true'||!url||!isLocalHost(url)||url.pathname!=='/onece_s2_ci')throw Error('Refusing non-disposable PostgreSQL T228 run');
 const admin=new pg.Client({connectionString:ci});
 await admin.connect();
 await admin.query('DROP DATABASE IF EXISTS onece_t228_ci');
 await admin.query('CREATE DATABASE onece_t228_ci');
 await admin.end();
 url.pathname='/onece_t228_ci';databaseUrl=url.toString();
}
const sha=value=>createHash('sha256').update(String(value)).digest('hex');
const db=new pg.Pool({connectionString:databaseUrl,max:4});
if((await db.query("SELECT to_regclass('public.account_users') AS t")).rows[0].t)throw Error('T228 needs an empty database');
await runMigrations(db,{log(){}});

const RIGHT='right-password-t228',salt=randomBytes(16);
const passwordHash='scrypt$'+salt.toString('hex')+'$'+scryptSync(RIGHT,salt,64,{N:16384,r:8,p:1}).toString('hex');
async function account(name){
 const email=name+'@t228.invalid',token=randomBytes(32).toString('hex');
 const id=Number((await db.query('INSERT INTO account_users(email,email_verified,name,password_hash) VALUES($1,true,$2,$3) RETURNING id',[email,name,passwordHash])).rows[0].id);
 await db.query("INSERT INTO account_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 day')",[id,sha(token)]);
 return {id,email,cookie:'onece_v2_session='+token};
}
const owner=await account('owner'),revoked=await account('revoked');
const WEB='https://web.t228.invalid',GOOGLE_SECRET='t228-google-secret-not-real',NEW_KEY=randomBytes(32).toString('hex');
for(const name of ['PUBLISH_TOKEN_KEY','YOUTUBE_CLIENT_ID','YOUTUBE_CLIENT_SECRET','YOUTUBE_REDIRECT_URI','GMAIL_CLIENT_SECRET','GOOGLE_DRIVE_CLIENT_SECRET'])delete process.env[name];
Object.assign(process.env,{DATABASE_URL:databaseUrl,WEB_ORIGIN:WEB,ADMIN_ORIGIN:'https://admin.t228.invalid',ADMIN_USER_IDS:'',ADMIN_EMAILS:'',
 GOOGLE_CLIENT_ID:'t228-client',GOOGLE_CLIENT_SECRET:GOOGLE_SECRET,GOOGLE_REDIRECT_URI:'https://api.t228.invalid/auth/google/callback'});
const {apiServer,apiPool}=await import('../dist/server.js');
await new Promise((ok,fail)=>{apiServer.once('error',fail);apiServer.listen(0,'127.0.0.1',ok);});
const base='http://127.0.0.1:'+apiServer.address().port;
let checks=0;const eq=(...args)=>{assert.deepEqual(...args);checks++;};
async function call(method,path,{cookie,real,forwarded,body}={}){
 const headers={Origin:WEB};
 if(cookie)headers.Cookie=cookie;
 if(real)headers['X-Real-IP']=real;
 if(forwarded)headers['X-Forwarded-For']=forwarded;
 if(body)headers['Content-Type']='application/json';
 const response=await fetch(base+path,{method,headers,redirect:'manual',body:body?JSON.stringify(body):undefined});
 const text=await response.text();
 return {status:response.status,location:response.headers.get('location'),text,cookies:response.headers.getSetCookie()};
}
const count=async(sql,params=[])=>Number((await db.query('SELECT count(*) FROM '+sql,params)).rows[0].count);
const hits=async(scope,subject)=>Number((await db.query('SELECT hits FROM v2_api_rate_limits WHERE scope=$1 AND subject_hash=$2',[scope,sha(subject)])).rows[0]?.hits??0);
const fill=(scope,subject,used)=>db.query(`INSERT INTO v2_api_rate_limits(scope,subject_hash,window_started_at,hits) VALUES($1,$2,now(),$3)
 ON CONFLICT(scope,subject_hash) DO UPDATE SET hits=$3,window_started_at=now()`,[scope,sha(subject),used]);

// ---------- 1. Limits count one visitor ----------
const PROXY='100.64.0.9',stranger='203.0.113.50',visitor='198.51.100.60';
const login=(real,forwarded=PROXY)=>call('POST','/auth/login',{real,forwarded,body:{email:owner.email,password:RIGHT}});
await fill(loginLimitsV2.source.scope,stranger,loginLimitsV2.source.limit);
eq((await login(stranger)).status,429,'the stranger used up the own limit');
eq((await login(visitor)).status,200,'another visitor behind the same proxy still signs in');
eq([await hits(loginLimitsV2.source.scope,visitor),await hits(loginLimitsV2.source.scope,PROXY)],[1,0]);
eq((await login(stranger,'8.8.8.8, '+PROXY)).status,429,'the first hop is not used');
eq((await login(undefined,'8.8.8.8, '+stranger)).status,429,'without X-Real-IP: the last hop');
eq((await login('not-an-address','8.8.8.8, '+stranger)).status,429,'an invalid X-Real-IP is not a key');
const token='A'.repeat(43);
for(const real of [visitor,visitor,stranger])await call('GET','/api/public/portal/'+token,{real,forwarded:PROXY});
eq([await hits('portal-open-ip',visitor),await hits('portal-open-ip',stranger),await hits('portal-open-ip',PROXY)],[2,1,0]);

// ---------- 3. A revoked account loses what is already open ----------
const verifier=randomBytes(32).toString('base64url'),loginCode=randomBytes(32).toString('base64url');
const b64=value=>createHash('sha256').update(value).digest('base64url');
const attempt=(userId,code)=>db.query(`INSERT INTO account_google_login_attempts(state_hash,verifier_challenge,user_id,exchange_hash,callback_used_at,exchange_expires_at)
 VALUES($1,$2,$3,$4,now(),now()+interval '5 minutes')`,[sha(randomUUID()),b64(b64(verifier)),userId,sha(code)]);
const exchange=code=>call('POST','/auth/google/exchange',{body:{loginCode:code,verifier}});
const me=who=>call('GET','/auth/me',{cookie:who.cookie});
const connect=who=>call('POST','/auth/desktop-upload/authorize',{cookie:who.cookie,body:{accountId:who.id,codeChallenge:b64('t228')}});
eq([(await me(revoked)).status,(await connect(revoked)).status],[200,200]);
await attempt(revoked.id,loginCode);
await db.query('INSERT INTO v2_beta_revocations(user_id) VALUES($1)',[revoked.id]);
const sessionsBefore=await count('account_sessions WHERE user_id=$1',[revoked.id]);
eq([(await me(revoked)).status,(await connect(revoked)).status],[401,401],'the session that was open');
const refused=await exchange(loginCode);
eq([refused.status,JSON.parse(refused.text),refused.cookies],[403,{error:'This account does not have web beta access.'},[]]);
eq(await count('account_sessions WHERE user_id=$1',[revoked.id]),sessionsBefore,'no new session');
const goodCode=randomBytes(32).toString('base64url');
await attempt(owner.id,goodCode);
eq([(await me(owner)).status,(await exchange(goodCode)).status,(await exchange(goodCode)).status],[200,200,400],'everyone else as before, a code once');
await db.query('DELETE FROM v2_beta_revocations');
eq([(await me(revoked)).status,(await exchange(loginCode)).status],[200,200],'and back when the access returns');

// ---------- 4. Google sign-ins: a limit before the row, and old rows go away ----------
await db.query('DELETE FROM account_google_login_attempts');
const start=real=>call('GET','/auth/google?challenge='+b64('t228'),{real,forwarded:PROXY});
const rows=()=>count('account_google_login_attempts');
const many=await Promise.all(Array.from({length:googleLoginLimitV2.limit+10},()=>start(stranger)));
const over=many.filter(answer=>answer.location===WEB+'/app?login=error');
eq([over.length,over.every(answer=>answer.status===302&&!answer.cookies.length),await rows()],[10,true,googleLoginLimitV2.limit]);
const other=await start(visitor);
eq([other.status,new URL(other.location).host,await rows()],[302,'accounts.google.com',googleLoginLimitV2.limit+1],'another visitor');
eq([(await call('GET','/auth/google?challenge=bad',{real:visitor})).status,await hits(googleLoginLimitV2.scope,visitor)],[400,1]);
await db.query(`UPDATE account_google_login_attempts SET expires_at=now()-interval '61 minutes' WHERE id IN (SELECT id FROM account_google_login_attempts LIMIT 40)`);
await db.query(`UPDATE account_google_login_attempts SET expires_at=now()-interval '59 minutes' WHERE id IN (SELECT id FROM account_google_login_attempts WHERE expires_at>now() LIMIT 5)`);
eq([await deleteOldGoogleLoginsV2(db),await rows()],[40,googleLoginLimitV2.limit+1-40]);

// ---------- 7. Ten API keys ----------
const newKey=(who,name)=>call('POST','/api/account/api-keys',{cookie:who.cookie,body:{name,scope:'read'}});
const made=await Promise.all(Array.from({length:20},(_,i)=>newKey(owner,'Key '+i)));
eq([made.filter(a=>a.status===201).length,made.filter(a=>a.status===409).length],[10,10],made.map(a=>a.status).join());
eq(await count('account_api_keys WHERE user_id=$1',[owner.id]),10);
eq((await newKey(revoked,'Other')).status,201,'another account has its own ten');

// ---------- 2. A connection written by the API of before this change is off ----------
const client='mcp_c_'+'A'.repeat(43);
await db.query(`INSERT INTO account_mcp_clients(client_id,client_name,redirect_uris) VALUES($1,'App','["https://app.t228.invalid/cb"]')`,[client]);
const oldConnection=share=>db.query(`INSERT INTO account_mcp_connections(id,user_id,client_id,app_name,scope${share===undefined?'':',share'})
 VALUES($1,$2,$3,'App',$4${share===undefined?'':','+share}) RETURNING share`,[randomUUID(),owner.id,client,share===undefined?'read_write':'read']);
eq((await oldConnection()).rows,[{share:false}]);
await assert.rejects(oldConnection(true),/check constraint/);checks++;

// ---------- 6. PUBLISH_TOKEN_KEY: nothing is disconnected by the switch ----------
const generation=randomUUID(),job=randomUUID();
const target=(await db.query(`WITH j AS (INSERT INTO v2_publication_jobs(id,user_id,request_id,request_hash,title) VALUES($1,$2,$3,$4,'Beat') RETURNING id)
 INSERT INTO v2_publication_targets(job_id,platform,variant) SELECT id,'youtube','shorts' FROM j RETURNING id`,[job,owner.id,randomUUID(),sha('t228')])).rows[0].id;
const sealed=(label,secret=GOOGLE_SECRET)=>sealPublishing('value of '+label,label,secret);
const id=owner.id;
await db.query('INSERT INTO v2_youtube_connections(user_id,refresh_cipher,channel_id,channel_title,generation) VALUES($1,$2,$3,$3,$4)',[id,sealed('youtube-refresh:'+id),'Channel',generation]);
await db.query("INSERT INTO gmail_connections(user_id,google_account_id,account_email,refresh_cipher,scope,generation) VALUES($1,'1',$2,$3,'s',$4)",[id,owner.email,sealed('gmail-refresh:'+id),generation]);
await db.query("INSERT INTO google_drive_connections(user_id,google_account_id,refresh_cipher,scope,generation) VALUES($1,'1',$2,'s',$3)",[id,sealed('gdrive-refresh:'+id),generation]);
await db.query("INSERT INTO v2_instagram_connections(user_id,instagram_user_id,username,access_cipher,expires_at,generation) VALUES($1,'1','ig',$2,now()+interval '9 days',$3)",[id,sealed('instagram-access:'+id),generation]);
await db.query("INSERT INTO v2_tiktok_connections(user_id,open_id,access_cipher,refresh_cipher,access_expires_at,refresh_expires_at,generation) VALUES($1,'1',$2,$3,now()+interval '9 days',now()+interval '9 days',$4)",[id,sealed('tiktok-access:'+id),sealed('tiktok-refresh:'+id),generation]);
await db.query('INSERT INTO v2_admin_two_factor(user_id,secret_cipher) VALUES($1,$2)',[id,sealed('admin-two-factor:'+id)]);
await db.query("INSERT INTO v2_youtube_checkpoints(target_id,connection_generation,artifact_key,artifact_sha,artifact_bytes,session_cipher) VALUES($1,$2,'k',$3,1,$4)",[target,generation,sha('t228'),sealed('youtube-session:'+id+':'+target)]);
const stored=[['v2_youtube_connections','refresh_cipher','youtube-refresh:'+id],['gmail_connections','refresh_cipher','gmail-refresh:'+id],
 ['google_drive_connections','refresh_cipher','gdrive-refresh:'+id],['v2_instagram_connections','access_cipher','instagram-access:'+id],
 ['v2_tiktok_connections','access_cipher','tiktok-access:'+id],['v2_tiktok_connections','refresh_cipher','tiktok-refresh:'+id],
 ['v2_admin_two_factor','secret_cipher','admin-two-factor:'+id],['v2_youtube_checkpoints','session_cipher','youtube-session:'+id+':'+target]];
const read=async([table,column])=>String((await db.query(`SELECT ${column} AS cipher FROM ${table}`)).rows[0].cipher);
const all=()=>Promise.all(stored.map(read));
const opensWith=async secret=>{for(const [i,cipher] of (await all()).entries())eq(openWithV2(cipher,stored[i][2],secret),'value of '+stored[i][2],stored[i][0]);};
const before=await all();
eq(await sealAgainV2(db,publishingConfig().encryptionSecret),{sealed:0,unreadable:0},'without the variable nothing changes');
eq(await all(),before);await opensWith(GOOGLE_SECRET);
process.env.PUBLISH_TOKEN_KEY=NEW_KEY;
eq(publishingConfig().encryptionSecret,NEW_KEY);
// Every column of the database that holds something sealed is known to the pass (sign-in attempts live minutes).
eq((await db.query(`SELECT table_name||'.'||column_name AS name FROM information_schema.columns WHERE table_schema='public' AND column_name LIKE '%cipher%'
 AND table_name NOT LIKE '%oauth%' ORDER BY 1`)).rows.map(row=>row.name),stored.map(([table,column])=>table+'.'+column).sort());
eq(await sealAgainV2(db,NEW_KEY),{sealed:8,unreadable:0});
await opensWith(NEW_KEY);
const after=await all();
eq(await sealAgainV2(db,NEW_KEY),{sealed:0,unreadable:0},'a second pass has nothing to do');
eq(await all(),after);
eq((await db.query('SELECT generation FROM v2_youtube_connections')).rows,[{generation}],'still the same connection');

// Disconnecting while the pass seals the same row again: it still goes away.
const olden=()=>db.query("UPDATE v2_youtube_connections SET refresh_cipher=$1",[sealed('youtube-refresh:'+id)])
 .then(()=>db.query('UPDATE gmail_connections SET refresh_cipher=$1',[sealed('gmail-refresh:'+id)]))
 .then(()=>db.query('UPDATE google_drive_connections SET refresh_cipher=$1',[sealed('gdrive-refresh:'+id)]));
const revokedAtGoogle=[];
const google=async(url,{body})=>{ // Google's answer takes as long as the pass.
 revokedAtGoogle.push([url,new URLSearchParams(body).get('token')]);
 await sealAgainV2(db,NEW_KEY);
 return new Response('{}',{status:200});
};
const answered=async(handle,path)=>{
 let status=0;
 const res={setHeader(){return this;},writeHead(code){status=code;return this;},end(){return this;}};
 const config={clientId:'c',clientSecret:GOOGLE_SECRET,redirectUri:'https://api.t228.invalid/cb',encryptionSecret:NEW_KEY,users:'all'};
 await handle({method:'DELETE',url:path,headers:{}},res,path,db,id,WEB,async()=>null,{http:google,config});
 return status;
};
await olden();
await disconnectYouTube(db,id,publishingConfig(),google);
eq(await count('v2_youtube_connections'),0);
await olden();
eq([await answered(handleGoogleDriveV2,'/api/desktop/google-drive/connection'),await count('google_drive_connections')],[200,0]);
await olden();
eq([await answered(handleGmailV2,'/api/desktop/gmail/connection'),await count('gmail_connections')],[200,0]);
eq(revokedAtGoogle.map(([,sent])=>sent),['youtube','gdrive','gmail'].map(name=>'value of '+name+'-refresh:'+id));

await new Promise(ok=>apiServer.close(ok));
await apiPool.end();await db.end();
console.log('T228 accounts and keys: '+checks+' checks passed');
