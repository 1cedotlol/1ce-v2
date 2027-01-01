// T165 1CE Desktop sign-in (PKCE code, rotating refresh tokens) and Google Drive
// files picked with the drive.file scope, and T196 Instagram connected from 1CE Desktop:
// the real compiled API over HTTP on a disposable PostgreSQL. Google and Instagram are faked in-process.
//  - CI: S2_TEST_DATABASE_URL (localhost, onece_s2_ci); a fresh onece_t165_ci is created.
//  - Local: T165_LOCAL_DATABASE_URL (localhost) pointing at an EMPTY database.
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import pg from 'pg';

const local=process.env.T165_LOCAL_DATABASE_URL;
const ci=process.env.S2_TEST_DATABASE_URL;
const isLocalHost=url=>['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
let databaseUrl;
if(local){
 const url=new URL(local);
 if(!['postgres:','postgresql:'].includes(url.protocol)||!isLocalHost(url))throw Error('Refusing non-local T165 database');
 databaseUrl=local;
}else{
 const url=ci?new URL(ci):null;
 if(process.env.CI!=='true'||process.env.GITHUB_ACTIONS!=='true'||!url||!isLocalHost(url)||url.pathname!=='/onece_s2_ci')
  throw Error('Refusing non-disposable PostgreSQL T165 run');
 const admin=new pg.Client({connectionString:ci});
 await admin.connect();
 await admin.query('DROP DATABASE IF EXISTS onece_t165_ci');
 await admin.query('CREATE DATABASE onece_t165_ci');
 await admin.end();
 url.pathname='/onece_t165_ci';
 databaseUrl=url.toString();
}
const sha=value=>createHash('sha256').update(String(value)).digest('hex');
const s256=value=>createHash('sha256').update(value).digest('base64url');
const db=new pg.Pool({connectionString:databaseUrl,max:4});
if((await db.query("SELECT to_regclass('public.account_users') AS t")).rows[0].t)throw Error('T165 needs an empty database');
const migrations=resolve(dirname(fileURLToPath(import.meta.url)),'../../../history/database');
for(const file of readdirSync(migrations).filter(name=>/^\d{3}_.*\.sql$/.test(name)&&!name.includes('safe_psql')).sort())
 await db.query(readFileSync(resolve(migrations,file),'utf8'));
// 036 and 050 are idempotent: a second run changes nothing and does not fail.
for(const file of ['036_desktop_login_google_drive.sql','050_desktop_refresh_retry.sql'])await db.query(readFileSync(resolve(migrations,file),'utf8'));

async function account(email,{webBeta=false}={}){
 const id=Number((await db.query('INSERT INTO account_users(email,email_verified,name,web_beta) VALUES($1,true,$2,$3) RETURNING id',
  [email,email.split('@')[0],webBeta])).rows[0].id);
 const token=randomBytes(32).toString('hex');
 await db.query("INSERT INTO account_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 day')",[id,sha(token)]);
 return {id,email,token};
}
const alice=await account('alice@t165.invalid'),bob=await account('bob@t165.invalid'),carol=await account('carol@t165.invalid');
const dave=await account('dave@t165.invalid'),erin=await account('erin@t165.invalid'),beta=await account('beta@t165.invalid',{webBeta:true});

const WEB='https://web.t165.invalid',API='https://api.t165.invalid';
const SCOPE='https://www.googleapis.com/auth/drive.file';
const DRIVE_CLIENT='t165-drive-client',DRIVE_SECRET='t165-drive-secret-not-real',REDIRECT=API+'/auth/google-drive/callback';
Object.assign(process.env,{
 DATABASE_URL:databaseUrl,WEB_ORIGIN:WEB,ADMIN_ORIGIN:'https://admin.t165.invalid',ADMIN_USER_IDS:'',ADMIN_EMAILS:'',
 GOOGLE_DRIVE_CLIENT_ID:DRIVE_CLIENT,GOOGLE_DRIVE_CLIENT_SECRET:DRIVE_SECRET,GOOGLE_DRIVE_REDIRECT_URI:REDIRECT,
 PUBLISH_TOKEN_KEY:'t165-sealing-key-not-real-0123456789',
 INSTAGRAM_CLIENT_ID:'1000196',INSTAGRAM_CLIENT_SECRET:'t196-instagram-secret-not-real',
 INSTAGRAM_REDIRECT_URI:API+'/auth/instagram/callback',INSTAGRAM_MESSAGES_ACCOUNTS:[alice.id,bob.id].join(','),
 GMAIL_REDIRECT_URI:API+'/auth/gmail/callback',GMAIL_SEND_USERS:String(alice.id)
});
const {apiServer,apiPool}=await import('../dist/server.js');

// ---------- Fake Google ----------
const ACCOUNTS={
 one:{permissionId:'perm-one',emailAddress:'beats.one@example.test',displayName:'Beats One'},
 two:{permissionId:'perm-two',emailAddress:'beats.two@example.test',displayName:'Beats Two'}
};
const google={account:ACCOUNTS.one,scope:SCOPE,code:null,challenge:null,revokeStatus:200,tokenDown:false};
const driveFiles=new Map(),refreshTokens=new Map(),accessTokens=new Map(),revokedAtGoogle=[],issuedRefresh=[],unsafeCalls=[];
let serial=0,tokenRefreshes=0,mediaCalls=0,googleCalls=0;
function driveFile(id,name,mimeType,{owner=ACCOUNTS.one,bytes=randomBytes(64),...extra}={}){
 driveFiles.set(id,{owner:owner.permissionId,bytes,meta:{id,name,mimeType,size:String(bytes.length),modifiedTime:'2026-12-01T10:00:00.000Z',
  md5Checksum:createHash('md5').update(bytes).digest('hex'),trashed:false,...extra}});
 return bytes;
}
const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const realFetch=globalThis.fetch;
// ---------- Fake Instagram ----------
const instagram={permissions:'',professional:true,calls:0};
function instagramReply(target,init){
 instagram.calls++;
 if(target.hostname==='api.instagram.com')return new URLSearchParams(String(init.body)).get('code')==='ig-code'
  ?reply(200,{access_token:'IGAA-t196-short',user_id:'17840000000000196',permissions:instagram.permissions}):reply(400,{error_type:'OAuthException'});
 if(target.pathname==='/access_token')return reply(200,{access_token:'IGAA-t196-long',expires_in:5184000});
 return reply(200,{id:'17840000000000196',username:'fixture.beats',...instagram.professional?{}:{account_type:'PERSONAL'}});
}
globalThis.fetch=async(url,init={})=>{
 const target=new URL(String(url));
 if(['api.instagram.com','graph.instagram.com'].includes(target.hostname))return instagramReply(target,init);
 if(!/(^|\.)googleapis\.com$|^accounts\.google\.com$/.test(target.hostname))return realFetch(url,init);
 googleCalls++;
 const headers=new Headers(init.headers);
 // Checked at the end: an assertion thrown here would only look like Google failing.
 if(init.redirect!=='error')unsafeCalls.push('redirect '+target.pathname);
 if(target.href==='https://oauth2.googleapis.com/token'){
  if(headers.get('authorization'))unsafeCalls.push('authorization on the token endpoint');
  const form=new URLSearchParams(String(init.body));
  if(form.get('client_id')!==DRIVE_CLIENT||form.get('client_secret')!==DRIVE_SECRET)return reply(401,{error:'invalid_client'});
  if(form.get('grant_type')==='authorization_code'){
   const good=form.get('code')===google.code&&s256(form.get('code_verifier')||'')===google.challenge&&form.get('redirect_uri')===REDIRECT;
   google.code=null;
   if(!good)return reply(400,{error:'invalid_grant'});
   const access='ya29.t165-access-'+(++serial),refresh='1//t165-refresh-'+serial;
   accessTokens.set(access,google.account.permissionId);refreshTokens.set(refresh,google.account.permissionId);issuedRefresh.push(refresh);
   return reply(200,{access_token:access,refresh_token:refresh,expires_in:3599,scope:google.scope,token_type:'Bearer'});
  }
  if(form.get('grant_type')==='refresh_token'){
   tokenRefreshes++;
   const owner=refreshTokens.get(form.get('refresh_token'));
   if(!owner)return reply(400,{error:'invalid_grant'});
   if(google.tokenDown)return reply(500,{error:'internal_failure'});
   const access='ya29.t165-access-'+(++serial);
   accessTokens.set(access,owner);
   return reply(200,{access_token:access,expires_in:3599,scope:SCOPE,token_type:'Bearer'});
  }
  return reply(400,{error:'unsupported_grant_type'});
 }
 if(target.href==='https://oauth2.googleapis.com/revoke'){
  if(google.revokeStatus!==200)return reply(google.revokeStatus,{error:'backend_error'});
  const token=new URLSearchParams(String(init.body)).get('token');
  revokedAtGoogle.push(token);refreshTokens.delete(token);
  return reply(200,{});
 }
 const bearer=/^Bearer (.+)$/.exec(headers.get('authorization')||'')?.[1];
 const who=bearer?accessTokens.get(bearer):undefined;
 if(!who)return reply(401,{error:{code:401,message:'Invalid Credentials'}});
 if(target.pathname==='/drive/v3/about'){
  const user=Object.values(ACCOUNTS).find(item=>item.permissionId===who);
  return reply(200,{user});
 }
 const match=/^\/drive\/v3\/files\/([^/]+)$/.exec(target.pathname);
 const file=match?driveFiles.get(match[1]):undefined;
 if(!match)return reply(404,{error:{code:404}});
 if(!file||file.owner!==who)return reply(404,{error:{code:404,errors:[{reason:'notFound'}]}});
 if(file.forbidden)return reply(403,{error:{code:403,errors:[{reason:'insufficientFilePermissions'}]}});
 if(target.searchParams.get('alt')!=='media')return reply(200,file.meta);
 mediaCalls++;
 const range=/^bytes=(\d+)-(\d+)$/.exec(headers.get('range')||'');
 if(range){
  const part=file.bytes.subarray(Number(range[1]),Number(range[2])+1);
  return new Response(part,{status:206,headers:{'Content-Range':`bytes ${range[1]}-${range[2]}/${file.bytes.length}`,'Content-Length':String(part.length)}});
 }
 return new Response(file.bytes,{status:200,headers:{'Content-Length':String(file.bytes.length),'Content-Type':'application/octet-stream'}});
};

await new Promise((ok,fail)=>{apiServer.once('error',fail);apiServer.listen(0,'127.0.0.1',ok);});
const base='http://127.0.0.1:'+apiServer.address().port;
const seen=[];
async function call(method,path,{body,cookie,origin,bearer,headers={}}={}){
 const sent={...headers};
 if(origin)sent.Origin=origin;
 if(cookie)sent.Cookie=cookie;
 if(bearer)sent.Authorization='Bearer '+bearer;
 if(body!==undefined)sent['Content-Type']='application/json';
 const response=await realFetch(base+path,{method,headers:sent,redirect:'manual',
  body:body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body)});
 const bytes=Buffer.from(await response.arrayBuffer()),text=bytes.toString('utf8');
 seen.push(text,response.headers.get('location')||'');
 let json=null;
 try{json=text?JSON.parse(text):null;}catch{json=null;}
 return {status:response.status,headers:response.headers,bytes,text,json};
}
const web=user=>({cookie:'onece_v2_session='+user.token,origin:WEB});
let checks=0;const ok=(...args)=>{assert.ok(...args);checks++;};const eq=(...args)=>{assert.equal(...args);checks++;};
const same=(...args)=>{assert.deepEqual(...args);checks++;};
const pkce=()=>{const verifier=randomBytes(32).toString('base64url');return {verifier,challenge:s256(verifier)};};
async function consent(user,challenge){
 return call('POST','/auth/desktop/authorize',{...web(user),body:{codeChallenge:challenge,accountId:user.id}});
}
async function desktopLogin(user,deviceName='1CE Desktop (Windows)'){
 const {verifier,challenge}=pkce();
 const given=await consent(user,challenge);
 eq(given.status,200);
 const signedIn=await call('POST','/auth/desktop/token',{body:{code:given.json.code,codeVerifier:verifier,deviceName}});
 eq(signedIn.status,200);
 return signedIn.json;
}
const sessions=async user=>Number((await db.query('SELECT count(*)::int AS n FROM account_desktop_sessions WHERE user_id=$1',[user.id])).rows[0].n);

// ---------- Consent on the website ----------
const first=pkce();
eq((await call('POST','/auth/desktop/authorize',{origin:WEB,body:{codeChallenge:first.challenge,accountId:alice.id}})).status,401);
eq((await call('POST','/auth/desktop/authorize',{...web(alice),origin:'https://evil.t165.invalid',body:{codeChallenge:first.challenge,accountId:alice.id}})).status,403);
eq((await call('POST','/auth/desktop/authorize',{cookie:web(alice).cookie,body:{codeChallenge:first.challenge,accountId:alice.id}})).status,403);
eq((await call('GET','/auth/desktop/authorize',web(alice))).status,405);
eq((await call('POST','/auth/desktop/authorize',{...web(alice),body:{codeChallenge:'short',accountId:alice.id}})).status,400);
const otherTab=await call('POST','/auth/desktop/authorize',{...web(alice),body:{codeChallenge:first.challenge,accountId:bob.id}});
eq(otherTab.status,409);eq(otherTab.json.error,'Account changed. Reload before authorizing.');
eq((await consent(beta,pkce().challenge)).status,200); // a web beta account may sign in to the Desktop too
const given=await consent(alice,first.challenge);
eq(given.status,200);ok(/^[A-Za-z0-9_-]{43}$/.test(given.json.code));same(Object.keys(given.json),['code']);
same((await db.query('SELECT code_hash,challenge FROM account_desktop_login_codes WHERE user_id=$1',[alice.id])).rows,
 [{code_hash:sha(given.json.code),challenge:first.challenge}]);

// ---------- Code exchange by the Desktop ----------
// A browser never calls the Desktop routes (the session cookie without Origin is already refused by the CSRF rule).
eq((await call('POST','/auth/desktop/token',{cookie:web(alice).cookie,body:{code:given.json.code,codeVerifier:first.verifier}})).status,403);
for(const browser of [{origin:WEB},{cookie:'theme=dark'}]){
 const out=await call('POST','/auth/desktop/token',{...browser,body:{code:given.json.code,codeVerifier:first.verifier}});
 eq(out.status,403);eq(out.json.code,'desktop_route_forbidden');
}
const wrongVerifier=await call('POST','/auth/desktop/token',{body:{code:given.json.code,codeVerifier:pkce().verifier}});
eq(wrongVerifier.status,400);eq(wrongVerifier.json.code,'invalid_desktop_exchange');
eq((await call('POST','/auth/desktop/token',{body:{code:given.json.code,codeVerifier:first.verifier,deviceName:'bad\u0000name'}})).status,400);
eq((await call('POST','/auth/desktop/token',{body:'not json'})).status,400);
const pair=await call('POST','/auth/desktop/token',{body:{code:given.json.code,codeVerifier:first.verifier,deviceName:'1CE Desktop (Windows)'}});
eq(pair.status,200);
ok(/^dsk_a_[A-Za-z0-9_-]{43}$/.test(pair.json.accessToken));ok(/^dsk_r_[A-Za-z0-9_-]{43}$/.test(pair.json.refreshToken));
ok(pair.json.expiresIn>890&&pair.json.expiresIn<=900);ok(pair.json.refreshExpiresIn>30*86400-10&&pair.json.refreshExpiresIn<=30*86400);
eq(pair.json.tokenType,'Bearer');eq(pair.json.accountId,alice.id);ok(/^[0-9a-f-]{36}$/.test(pair.json.sessionId));
same(pair.json.user,{id:alice.id,email:'alice@t165.invalid',name:'alice',picture:null});
eq(pair.headers.get('cache-control'),'no-store');
const reused=await call('POST','/auth/desktop/token',{body:{code:given.json.code,codeVerifier:first.verifier}});
eq(reused.status,401);eq(reused.json.code,'desktop_code_expired');
// A code lasts two minutes.
const late=pkce(),lateCode=(await consent(alice,late.challenge)).json.code;
await db.query("UPDATE account_desktop_login_codes SET code_expires_at=now()-interval '1 second' WHERE code_hash=$1",[sha(lateCode)]);
eq((await call('POST','/auth/desktop/token',{body:{code:lateCode,codeVerifier:late.verifier}})).json.code,'desktop_code_expired');
// Only hashes are stored.
same((await db.query('SELECT device_name FROM account_desktop_sessions WHERE user_id=$1',[alice.id])).rows,[{device_name:'1CE Desktop (Windows)'}]);
eq((await db.query('SELECT count(*)::int AS n FROM account_desktop_access_tokens WHERE token_hash=$1',[sha(pair.json.accessToken)])).rows[0].n,1);
eq((await db.query('SELECT count(*)::int AS n FROM account_desktop_refresh_tokens WHERE token_hash=$1',[sha(pair.json.refreshToken)])).rows[0].n,1);

// ---------- The access token ----------
const me=await call('GET','/auth/me',{bearer:pair.json.accessToken});
eq(me.status,200);eq(me.json.user.email,'alice@t165.invalid');
const items=await call('GET','/api/library/files/items',{bearer:pair.json.accessToken});
// Past sign-in as the account; this disposable setup has no storage bucket.
eq(items.status,503);eq(items.json.error,'Storage is not configured');
for(const [method,path] of [['GET','/api/account/api-keys'],['GET','/api/account/desktop-sessions'],['POST','/auth/me'],['GET','/api/profile'],
 ['POST','/auth/desktop-upload/authorize'],['GET','/api/admin/beta-accounts']]){
 const out=await call(method,path,{bearer:pair.json.accessToken});
 eq(out.status,403,method+' '+path);eq(out.json.code,'desktop_route_forbidden');
}
for(const browser of [{origin:WEB},{cookie:web(bob).cookie}]){
 const out=await call('GET','/auth/me',{...browser,bearer:pair.json.accessToken});
 eq(out.status,403);eq(out.json.code,'desktop_route_forbidden');
}
for(const token of ['dsk_a_nope','dsk_a_'+'A'.repeat(43),pair.json.refreshToken]){
 const out=await call('GET','/auth/me',{bearer:token});
 eq(out.status,401);eq(out.json.code,'desktop_session_expired');
}

// ---------- Refresh: one use, a reused one ends the session ----------
eq((await call('POST','/auth/desktop/refresh',{body:{refreshToken:42}})).status,400);
eq((await call('POST','/auth/desktop/refresh',{body:{refreshToken:'dsk_r_short'}})).json.code,'desktop_session_expired');
eq((await call('POST','/auth/desktop/refresh',{origin:WEB,body:{refreshToken:pair.json.refreshToken}})).status,403);
const second=await call('POST','/auth/desktop/refresh',{body:{refreshToken:pair.json.refreshToken}});
eq(second.status,200);eq(second.json.sessionId,pair.json.sessionId);eq(second.json.user.email,'alice@t165.invalid');
ok(second.json.refreshToken!==pair.json.refreshToken&&second.json.accessToken!==pair.json.accessToken);
eq((await call('GET','/auth/me',{bearer:second.json.accessToken})).status,200);
const copied=await call('POST','/auth/desktop/refresh',{body:{refreshToken:pair.json.refreshToken}});
eq(copied.status,401);eq(copied.json.code,'desktop_session_revoked');
eq(await sessions(alice),0);
eq((await call('GET','/auth/me',{bearer:second.json.accessToken})).json.code,'desktop_session_expired');
eq((await call('POST','/auth/desktop/refresh',{body:{refreshToken:second.json.refreshToken}})).status,401);

// ---------- Renewing again after a lost answer (T239) ----------
// The Desktop still holds the token it sent: for an hour, and until the new pair is used, it gets that same pair.
{
const gail=await account('gail@t165.invalid');
const signIn=async()=>{await db.query("DELETE FROM v2_api_rate_limits WHERE scope='desktop-login-consent'");return desktopLogin(gail);};
const renew=token=>call('POST','/auth/desktop/refresh',{body:{refreshToken:token}});
const tokensOf=out=>[out.json.accessToken,out.json.refreshToken];
const meStatus=async token=>(await call('GET','/auth/me',{bearer:token})).status;
const sessionLeft=async id=>Number((await db.query('SELECT count(*)::int AS n FROM account_desktop_sessions WHERE id=$1',[id])).rows[0].n);
const stored=async id=>(await db.query(`SELECT (SELECT count(*)::int FROM account_desktop_refresh_tokens WHERE session_id=$1 AND consumed_at IS NULL) AS refresh,
 (SELECT count(*)::int FROM account_desktop_access_tokens WHERE session_id=$1) AS access`,[id])).rows[0];
const spentAgo=(token,age)=>db.query('UPDATE account_desktop_refresh_tokens SET consumed_at=now()-$2::interval WHERE token_hash=$1',[sha(token),age]);
// The reuse protection: the session ends and nothing of it works any more.
async function endsSession(token,session,...pairs){
 const out=await renew(token);
 eq(out.status,401);eq(out.json.code,'desktop_session_revoked');eq(await sessionLeft(session),0);
 for(const [access,refresh] of pairs){eq(await meStatus(access),401);eq((await renew(refresh)).json.code,'desktop_session_expired');}
}
const logged=[],realLog={error:console.error,warn:console.warn,log:console.log,info:console.info};
for(const name of Object.keys(realLog))console[name]=(...args)=>{logged.push(args.map(String).join(' '));realLog[name](...args);};

// Lost answer: asked again, the same pair comes back. There is never a second one.
const lost=await signIn(),lostFirst=await renew(lost.refreshToken),lostAgain=await renew(lost.refreshToken);
eq(lostFirst.status,200);eq(lostAgain.status,200);same(tokensOf(lostAgain),tokensOf(lostFirst));
same(Object.keys(lostAgain.json).sort(),Object.keys(lost).sort());eq(lostAgain.json.sessionId,lost.sessionId);same(lostAgain.json.user,lost.user);
ok(/^dsk_a_[A-Za-z0-9_-]{43}$/.test(lostFirst.json.accessToken)&&/^dsk_r_[A-Za-z0-9_-]{43}$/.test(lostFirst.json.refreshToken));
same(await stored(lost.sessionId),{refresh:1,access:2});
// The access token from before the renewal is not the new pair: using it changes nothing here.
await db.query("UPDATE account_desktop_sessions SET last_used_at=now()-interval '5 minutes' WHERE id=$1",[lost.sessionId]);
eq(await meStatus(lost.accessToken),200);
// Asking again never moves the deadline or the refresh token's expiry, and an access token that ran out unused gets its 15 minutes back.
await spentAgo(lost.refreshToken,'59 minutes');
const deadline=async()=>(await db.query(`SELECT t.consumed_at::text AS spent,n.expires_at::text AS ends FROM account_desktop_refresh_tokens t
 JOIN account_desktop_refresh_tokens n ON n.token_hash=t.replaced_by_hash WHERE t.token_hash=$1`,[sha(lost.refreshToken)])).rows[0];
const before=await deadline();
await db.query("UPDATE account_desktop_access_tokens SET expires_at=now()-interval '1 second' WHERE token_hash=$1",[sha(lostFirst.json.accessToken)]);
const lostLate=await renew(lost.refreshToken);
eq(lostLate.status,200);same(tokensOf(lostLate),tokensOf(lostFirst));ok(lostLate.json.expiresIn>890&&lostLate.json.expiresIn<=900);
same(await deadline(),before);same(await stored(lost.sessionId),{refresh:1,access:2});
// Neither the database nor the logs hold a token, in any part.
const kept=(await db.query(`SELECT row_to_json(s)::text AS row FROM account_desktop_sessions s UNION ALL SELECT row_to_json(a)::text FROM account_desktop_access_tokens a
 UNION ALL SELECT row_to_json(r)::text FROM account_desktop_refresh_tokens r`)).rows.map(item=>item.row).join('\n');
for(const token of [lost.accessToken,lost.refreshToken,...tokensOf(lostFirst)]){ok(!kept.includes(token.slice(6)));ok(kept.includes(sha(token)));}

// The first use of the new access token ends it.
eq(await meStatus(lostFirst.json.accessToken),200);
await endsSession(lost.refreshToken,lost.sessionId,tokensOf(lostFirst));
// So does the first use of the new refresh token, which then has its own hour; older tokens stay out.
const chain=await signIn(),chainTwo=await renew(chain.refreshToken),chainThree=await renew(chainTwo.json.refreshToken);
same(tokensOf(await renew(chainTwo.json.refreshToken)),tokensOf(chainThree));
await endsSession(chain.refreshToken,chain.sessionId,tokensOf(chainTwo),tokensOf(chainThree));
// Also when the new refresh token was spent by the API version before this one, during a deploy.
const deploy=await signIn(),deployTwo=await renew(deploy.refreshToken);
await spentAgo(deployTwo.json.refreshToken,'1 second');
await endsSession(deploy.refreshToken,deploy.sessionId,tokensOf(deployTwo));
// Past the hour.
const tooLate=await signIn(),tooLateTwo=await renew(tooLate.refreshToken);
await spentAgo(tooLate.refreshToken,'1 hour 1 second');
await endsSession(tooLate.refreshToken,tooLate.sessionId,tokensOf(tooLateTwo));

// Renewals at the same moment get one and the same pair, and it works.
for(let round=0;round<5;round++){
 const both=await signIn(),all=await Promise.all(Array.from({length:8},()=>renew(both.refreshToken)));
 same(all.map(out=>out.status),Array(8).fill(200));eq(new Set(all.map(out=>tokensOf(out).join())).size,1);
 same(await stored(both.sessionId),{refresh:1,access:2});
 eq(await meStatus(all[0].json.accessToken),200);eq((await renew(all[7].json.refreshToken)).status,200);
}
// Renewals, uses of the new pair and a sign-out at the same moment: always a known answer, and the sign-out wins.
for(let round=0;round<10;round++){
 const busy=await signIn(),next=await renew(busy.refreshToken);
 const work=[()=>renew(busy.refreshToken),()=>call('GET','/auth/me',{bearer:next.json.accessToken}),()=>renew(next.json.refreshToken),()=>call('GET','/auth/me',{bearer:busy.accessToken})];
 const leave=round%2?[()=>call('POST','/auth/desktop/revoke',{bearer:busy.refreshToken})]:[];
 const all=await Promise.all([...work,...leave,...work].map(run=>run()));
 for(const out of all)ok(out.status===200||out.status===401&&['desktop_session_expired','desktop_session_revoked'].includes(out.json.code),out.status+' '+out.text);
 ok((await stored(busy.sessionId)).refresh<=1);
 if(round%2){eq(await sessionLeft(busy.sessionId),0);eq((await renew(busy.refreshToken)).json.code,'desktop_session_expired');}
}

// Signing out ends the retry at once: from the Desktop with any token of the session, from the website, and with the account's access.
for(const pick of [(old,pair)=>old.refreshToken,(old,pair)=>pair[0],(old,pair)=>pair[1]]){
 const old=await signIn(),pair=tokensOf(await renew(old.refreshToken));
 eq((await call('POST','/auth/desktop/revoke',{bearer:pick(old,pair)})).status,200);
 eq((await renew(old.refreshToken)).json.code,'desktop_session_expired');
 eq(await meStatus(pair[0]),401);eq((await renew(pair[1])).status,401);
}
const device=await signIn(),devicePair=tokensOf(await renew(device.refreshToken));
eq((await call('DELETE','/api/account/desktop-sessions/'+device.sessionId,web(gail))).status,200);
eq((await renew(device.refreshToken)).json.code,'desktop_session_expired');eq(await meStatus(devicePair[0]),401);
const frank=await account('frank@t165.invalid'),frankOld=await desktopLogin(frank),frankPair=tokensOf(await renew(frankOld.refreshToken));
await db.query('INSERT INTO v2_beta_revocations(user_id) VALUES($1)',[frank.id]);
await endsSession(frankOld.refreshToken,frankOld.sessionId,frankPair);
const ended=await signIn();await renew(ended.refreshToken);
await db.query("UPDATE account_desktop_sessions SET expires_at=now()-interval '1 second' WHERE id=$1",[ended.sessionId]);
await endsSession(ended.refreshToken,ended.sessionId);
Object.assign(console,realLog);
ok(!logged.some(line=>/dsk_[ar]_/.test(line)),'no token in the logs');
await db.query('DELETE FROM account_desktop_sessions WHERE user_id=$1',[gail.id]);
}

// ---------- Expiry ----------
const timed=await desktopLogin(alice);
await db.query("UPDATE account_desktop_access_tokens SET expires_at=now()-interval '1 second' WHERE token_hash=$1",[sha(timed.accessToken)]);
eq((await call('GET','/auth/me',{bearer:timed.accessToken})).json.code,'desktop_session_expired');
const renewed=await call('POST','/auth/desktop/refresh',{body:{refreshToken:timed.refreshToken}});
eq(renewed.status,200);
await db.query("UPDATE account_desktop_sessions SET expires_at=now()-interval '1 second' WHERE id=$1",[timed.sessionId]);
eq((await call('GET','/auth/me',{bearer:renewed.json.accessToken})).status,401);
eq((await call('POST','/auth/desktop/refresh',{body:{refreshToken:renewed.json.refreshToken}})).json.code,'desktop_session_expired');

// ---------- Revoke from the Desktop ----------
for(const which of ['refreshToken','accessToken']){
 const signed=await desktopLogin(alice);
 const out=await call('POST','/auth/desktop/revoke',{bearer:signed[which]});
 eq(out.status,200);same(out.json,{ok:true});
 eq((await call('GET','/auth/me',{bearer:signed.accessToken})).status,401);
 eq((await call('POST','/auth/desktop/refresh',{body:{refreshToken:signed.refreshToken}})).status,401);
}
eq((await call('POST','/auth/desktop/revoke')).json.code,'desktop_session_expired');
eq((await call('POST','/auth/desktop/revoke',{bearer:'dsk_r_x'})).status,401);

// ---------- Settings > Desktop devices ----------
const laptop=await desktopLogin(alice,'Studio laptop'),studio=await desktopLogin(alice);
const listed=await call('GET','/api/account/desktop-sessions',web(alice));
eq(listed.status,200);
same(listed.json.sessions.map(item=>item.deviceName).sort(),['1CE Desktop (Windows)','Studio laptop']);
for(const item of listed.json.sessions){same(Object.keys(item).sort(),['createdAt','deviceName','expiresAt','id','lastUsedAt']);ok(Date.parse(item.expiresAt)>Date.now());}
same((await call('GET','/api/account/desktop-sessions',web(bob))).json,{sessions:[]});
eq((await call('GET','/api/account/desktop-sessions',{origin:WEB})).status,401);
eq((await call('DELETE','/api/account/desktop-sessions/'+laptop.sessionId,web(bob))).status,404);
eq((await call('DELETE','/api/account/desktop-sessions/not-a-uuid',web(alice))).status,404);
eq((await call('DELETE','/api/account/desktop-sessions/'+laptop.sessionId,{cookie:web(alice).cookie})).status,403);
same((await call('DELETE','/api/account/desktop-sessions/'+laptop.sessionId,web(alice))).json,{ok:true});
eq((await call('GET','/auth/me',{bearer:laptop.accessToken})).status,401);
eq((await call('DELETE','/api/account/desktop-sessions/'+laptop.sessionId,web(alice))).status,404);
same((await call('GET','/api/account/desktop-sessions',web(alice))).json.sessions.map(item=>item.id),[studio.sessionId]);

// ---------- At most 20 devices: the least recently used one signs out ----------
await db.query(`INSERT INTO account_desktop_sessions(id,user_id,device_name,created_at,last_used_at,expires_at)
 SELECT gen_random_uuid(),$1,'Old '||g,now()-g*interval '1 hour',now()-g*interval '1 hour',now()+interval '1 day' FROM generate_series(1,20) g`,[dave.id]);
await desktopLogin(dave);
eq(await sessions(dave),20);
same((await db.query("SELECT device_name FROM account_desktop_sessions WHERE user_id=$1 AND device_name IN ('Old 20','Old 19')",[dave.id])).rows,[{device_name:'Old 19'}]);

// ---------- Web beta accounts keep the Desktop; a revoked account loses it ----------
const betaPair=await desktopLogin(beta);
eq((await call('GET','/auth/me',{bearer:betaPair.accessToken})).status,200);
const carolPair=await desktopLogin(carol);
await db.query('UPDATE account_users SET web_beta=true WHERE id=$1',[carol.id]);
eq((await call('GET','/auth/me',{bearer:carolPair.accessToken})).status,200);
const carolRenewed=await call('POST','/auth/desktop/refresh',{body:{refreshToken:carolPair.refreshToken}});
eq(carolRenewed.status,200);
eq(await sessions(carol),1);
await db.query('INSERT INTO v2_beta_revocations(user_id) VALUES($1)',[carol.id]);
eq((await call('GET','/auth/me',{bearer:carolRenewed.json.accessToken})).status,401);
eq((await call('POST','/auth/desktop/refresh',{body:{refreshToken:carolRenewed.json.refreshToken}})).json.code,'desktop_session_expired');
eq(await sessions(carol),0);
eq((await consent(carol,pkce().challenge)).status,401,'the web session ended with the access (T228)');

// ---------- Google Drive: only with a Desktop access token ----------
const drive='/api/desktop/google-drive';
const desk=await desktopLogin(alice),bobDesk=await desktopLogin(bob);
for(const [method,path] of [['POST','/pick'],['GET','/status'],['GET','/files'],['DELETE','/connection']]){
 eq((await call(method,drive+path)).json.code,'desktop_session_expired');
 const browser=await call(method,drive+path,web(alice));
 eq(browser.status,403);eq(browser.json.code,'desktop_route_forbidden');
}
eq((await call('GET',drive+'/pick',{bearer:desk.accessToken})).status,405);
eq((await call('GET',drive+'/nope',{bearer:desk.accessToken})).status,404);
same((await call('GET',drive+'/status',{bearer:desk.accessToken})).json,{connected:false,account:null,filesCount:0,updatedAt:null});
eq((await call('GET',drive+'/files/x/content',{bearer:desk.accessToken})).json.code,'google_drive_connect_required');

async function pick(token=desk.accessToken){
 const out=await call('POST',drive+'/pick',{bearer:token});
 eq(out.status,200);eq(out.json.expiresIn,600);
 ok(/^[A-Za-z0-9_-]{43}$/.test(out.json.flowId));
 ok(out.json.authorizeUrl.startsWith(API+'/auth/google-drive/start?state='));
 return out.json;
}
/** Opens the link in a browser signed in to 1CE as `user` (null: nobody). */
const open=(flow,user=alice)=>{
 const link=new URL(flow.authorizeUrl);
 return call('GET',link.pathname+link.search,user?{cookie:web(user).cookie}:{});
};
/** Alice's browser: opens the link, "consents and picks" at Google, comes back to the callback, by then signed in as `returnAs`. */
async function browser(flow,{account=ACCOUNTS.one,picked=[],error=null,scope=SCOPE,withCookie=true,returnAs=alice}={}){
 const start=await open(flow);
 eq(start.status,302);
 const consentUrl=new URL(start.headers.get('location'));
 eq(consentUrl.origin+consentUrl.pathname,'https://accounts.google.com/o/oauth2/v2/auth');
 const cookie=/^onece_v2_gdrive_state=([A-Za-z0-9_-]{43}); HttpOnly; Secure; SameSite=Lax; Path=\/auth\/google-drive; Max-Age=600$/.exec(start.headers.get('set-cookie'));
 ok(cookie);
 Object.assign(google,{account,scope,code:'4/t165-code-'+(++serial),challenge:consentUrl.searchParams.get('code_challenge')});
 const back=new URLSearchParams({state:consentUrl.searchParams.get('state')});
 if(error)back.set('error',error);
 else{back.set('code',google.code);back.set('scope',scope);if(picked.length)back.set('picked_file_ids',picked.join(','));}
 const cookies=[withCookie&&'onece_v2_gdrive_state='+cookie[1],returnAs&&web(returnAs).cookie].filter(Boolean).join('; ');
 const finish=()=>call('GET','/auth/google-drive/callback?'+back,cookies?{cookie:cookies}:{});
 const done=await finish();
 eq(done.status,302);
 eq(done.headers.get('set-cookie'),'onece_v2_gdrive_state=; HttpOnly; Secure; SameSite=Lax; Path=/auth/google-drive; Max-Age=0');
 const page=new URL(done.headers.get('location'));
 eq(page.origin+page.pathname,WEB+'/app/desktop-google-drive');
 return {page:page.search,consentUrl,back,stateCookie:'onece_v2_gdrive_state='+cookie[1]};
}
const flowOf=async(flow,token=desk.accessToken)=>(await call('GET',drive+'/flows/'+flow.flowId,{bearer:token})).json;

// The picked files: one WAV (alias MIME), one MP3 Google calls octet-stream, one gone, one folder, one not shared.
const wav=driveFile('fileWav01','Night drive.wav','audio/x-wav');
const mp3=driveFile('fileMp302','beat.mp3','application/octet-stream');
driveFile('folder03','Beats','application/vnd.google-apps.folder');
driveFile('hidden04','private.wav','audio/wav',{owner:ACCOUNTS.two});
driveFile('trash05','old.wav','audio/wav',{trashed:true});
const firstFlow=await pick();
same(await flowOf(firstFlow),{flowId:firstFlow.flowId,status:'pending',error:null,files:[]});
eq((await call('GET',drive+'/flows/'+firstFlow.flowId,{bearer:bobDesk.accessToken})).json.code,'google_drive_flow_not_found');
const {page:connected,consentUrl}=await browser(firstFlow,{picked:['fileWav01','fileMp302','missing06','folder03','hidden04','trash05']});
eq(connected,'?status=connected',JSON.stringify(await flowOf(firstFlow)));
for(const [key,value] of Object.entries({client_id:DRIVE_CLIENT,redirect_uri:REDIRECT,response_type:'code',scope:SCOPE,access_type:'offline',
 prompt:'consent',trigger_onepick:'true',allow_multiple:'true',code_challenge_method:'S256',include_granted_scopes:'false'}))
 eq(consentUrl.searchParams.get(key),value,key);
ok(consentUrl.searchParams.get('mimetypes').split(',').includes('audio/mpeg'));
ok(!consentUrl.searchParams.has('allow_folder_selection'));
// The link works once; the callback is one use.
const reopened=await open(firstFlow);
eq(reopened.headers.get('location'),WEB+'/app/desktop-google-drive?status=error');
const done=await flowOf(firstFlow);
eq(done.status,'connected');eq(done.error,null);
same(done.files.map(file=>[file.id,file.name,file.mimeType,file.size]),[['fileMp302','beat.mp3','audio/mpeg',64],['fileWav01','Night drive.wav','audio/wav',64]]);
same(Object.keys(done.files[0]).sort(),['addedAt','id','mimeType','modifiedAt','name','size']);
eq(done.files[0].modifiedAt,'2026-12-01T10:00:00.000Z');
const status=(await call('GET',drive+'/status',{bearer:desk.accessToken})).json;
eq(status.connected,true);same(status.account,{email:'beats.one@example.test',name:'Beats One'});eq(status.filesCount,2);ok(Date.parse(status.updatedAt));
same((await call('GET',drive+'/files',{bearer:desk.accessToken})).json.files.map(file=>file.id),['fileMp302','fileWav01']);
same((await call('GET',drive+'/status',{bearer:bobDesk.accessToken})).json.connected,false);
same((await call('GET',drive+'/files',{bearer:bobDesk.accessToken})).json,{files:[]});
// The Google refresh token is sealed.
const stored=(await db.query('SELECT refresh_cipher,scope,google_account_id FROM google_drive_connections WHERE user_id=$1',[alice.id])).rows[0];
ok(stored.refresh_cipher.startsWith('v1.')&&!stored.refresh_cipher.includes('t165-refresh'));eq(stored.scope,SCOPE);eq(stored.google_account_id,'perm-one');

// ---------- File bytes, with Range ----------
const full=await call('GET',drive+'/files/fileWav01/content',{bearer:desk.accessToken});
eq(full.status,200);ok(full.bytes.equals(wav));
eq(full.headers.get('content-type'),'audio/wav');eq(full.headers.get('cache-control'),'private, no-store');
eq(full.headers.get('accept-ranges'),'bytes');eq(full.headers.get('x-content-type-options'),'nosniff');
const part=await call('GET',drive+'/files/fileMp302/content',{bearer:desk.accessToken,headers:{Range:'bytes=2-5'}});
eq(part.status,206);eq(part.headers.get('content-range'),'bytes 2-5/64');ok(part.bytes.equals(mp3.subarray(2,6)));
eq(part.headers.get('content-type'),'audio/mpeg');
const tail=await call('GET',drive+'/files/fileMp302/content',{bearer:desk.accessToken,headers:{Range:'bytes=-4'}});
eq(tail.status,206);ok(tail.bytes.equals(mp3.subarray(60)));
const outside=await call('GET',drive+'/files/fileMp302/content',{bearer:desk.accessToken,headers:{Range:'bytes=999-'}});
eq(outside.status,416);eq(outside.headers.get('content-range'),'bytes */64');
eq(tokenRefreshes,1,'one Google access token serves several reads');
// Google's access token expired: one refresh, one retry.
accessTokens.clear();
const retried=await call('GET',drive+'/files/fileWav01/content',{bearer:desk.accessToken});
eq(retried.status,200);ok(retried.bytes.equals(wav));eq(tokenRefreshes,2);
// Google is down: 503, the grant stays.
accessTokens.clear();google.tokenDown=true;
const down=await call('GET',drive+'/files/fileWav01/content',{bearer:desk.accessToken});
eq(down.status,503);eq(down.json.code,'google_drive_temporarily_unavailable');
google.tokenDown=false;
eq((await call('GET',drive+'/status',{bearer:desk.accessToken})).json.connected,true);
// Deleted in Drive, or no longer shared.
driveFiles.delete('fileMp302');
const gone=await call('GET',drive+'/files/fileMp302/content',{bearer:desk.accessToken});
eq(gone.status,404);eq(gone.json.code,'google_drive_file_unavailable');
driveFiles.get('fileWav01').forbidden=true;
eq((await call('GET',drive+'/files/fileWav01/content',{bearer:desk.accessToken})).json.code,'google_drive_file_unavailable');
driveFiles.get('fileWav01').forbidden=false;
eq((await call('GET',drive+'/files/unknown07/content',{bearer:desk.accessToken})).json.code,'google_drive_file_not_found');
eq((await call('GET',drive+'/files/bad%20id/content',{bearer:desk.accessToken})).status,404);
eq((await call('GET',drive+'/files/fileWav01/content',{bearer:bobDesk.accessToken})).json.code,'google_drive_connect_required');
const mediaBefore=mediaCalls;
eq((await call('GET',drive+'/files/fileWav01/content',{bearer:bobDesk.accessToken})).status,409);
eq(mediaCalls,mediaBefore);

// ---------- Forget one file ----------
eq((await call('DELETE',drive+'/files/fileWav01',{bearer:bobDesk.accessToken})).status,404);
same((await call('DELETE',drive+'/files/fileMp302',{bearer:desk.accessToken})).json,{ok:true});
eq((await call('DELETE',drive+'/files/fileMp302',{bearer:desk.accessToken})).json.code,'google_drive_file_not_found');
same((await call('GET',drive+'/files',{bearer:desk.accessToken})).json.files.map(file=>file.id),['fileWav01']);

// ---------- Flows that do not connect ----------
eq((await browser(await pick(),{error:'access_denied'})).page,'?status=cancelled');
const cancelled=await pick();await browser(cancelled,{error:'access_denied'});
same(await flowOf(cancelled),{flowId:cancelled.flowId,status:'cancelled',error:null,files:[]});
const denied=await pick();
eq((await browser(denied,{error:'server_error'})).page,'?status=error');
eq((await flowOf(denied)).error,'google_drive_denied');
const empty=await pick();await browser(empty,{picked:[]});
eq((await flowOf(empty)).error,'google_drive_no_files');
const folderOnly=await pick();await browser(folderOnly,{picked:['folder03']});
eq((await flowOf(folderOnly)).error,'google_drive_invalid_pick');
const narrow=await pick();await browser(narrow,{picked:['fileWav01'],scope:'openid'});
eq((await flowOf(narrow)).error,'google_drive_scope_missing');
const noCookie=await pick();
eq((await browser(noCookie,{picked:['fileWav01'],withCookie:false})).page,'?status=error');
eq((await flowOf(noCookie)).status,'pending');
const expired=await pick();
await db.query("UPDATE google_drive_oauth_states SET expires_at=now()-interval '1 second' WHERE flow_hash=$1",[sha(expired.flowId)]);
eq((await call('GET',drive+'/flows/'+expired.flowId,{bearer:desk.accessToken})).status,404);
eq((await open(expired)).headers.get('location'),WEB+'/app/desktop-google-drive?status=error');
eq((await call('GET','/auth/google-drive/start?state=nope')).headers.get('location'),WEB+'/app/desktop-google-drive?status=error');
eq((await call('GET','/auth/google-drive/callback?state=nope&code=x')).headers.get('location'),WEB+'/app/desktop-google-drive?status=error');
eq((await call('POST','/auth/google-drive/start')).status,405);
same((await call('GET',drive+'/files',{bearer:desk.accessToken})).json.files.map(file=>file.id),['fileWav01']);

// ---------- Only the browser of the same 1CE account ----------
// Ten picks per 10 minutes (tested last); this test starts a new window here and below.
const newPicks=()=>db.query("DELETE FROM v2_api_rate_limits WHERE scope='gdrive-pick'");
await newPicks();
const drivePage=response=>{
 eq(response.status,302);
 const url=new URL(response.headers.get('location'));eq(url.origin+url.pathname,WEB+'/app/desktop-google-drive');
 return url.search;
};
const driveRows=async()=>(await db.query(`SELECT to_jsonb(c) AS connection,(SELECT jsonb_agg(to_jsonb(f) ORDER BY drive_file_id) FROM google_drive_files f WHERE f.user_id=c.user_id) AS files
 FROM google_drive_connections c ORDER BY user_id`)).rows;
const linkRow=async flow=>(await db.query('SELECT browser_hash,status,completed_at FROM google_drive_oauth_states WHERE flow_hash=$1',[sha(flow.flowId)])).rows[0];
const kept=await driveRows(),callsBefore=googleCalls;
eq(kept.length,1);eq(kept[0].files.length,1);
// Refused at the start: Google is never opened and the link is not spent.
const mine=await pick();
await db.query("INSERT INTO account_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()-interval '1 second')",[alice.id,sha('e'.repeat(64))]);
for(const [user,page] of [[null,'?status=session_missing'],[bob,'?status=other_account'],[{token:'e'.repeat(64)},'?status=session_missing'],[{token:'nope'},'?status=session_missing']]){
 const refused=await open(mine,user);
 eq(drivePage(refused),page);eq(refused.headers.get('set-cookie'),null);
 same(await linkRow(mine),{browser_hash:'',status:'pending',completed_at:null});
}
// A Desktop token is not a browser session.
const minePath=new URL(mine.authorizeUrl).pathname+new URL(mine.authorizeUrl).search;
eq((await call('GET',minePath,{bearer:desk.accessToken})).status,403);
same(await linkRow(mine),{browser_hash:'',status:'pending',completed_at:null});
same(await flowOf(mine),{flowId:mine.flowId,status:'pending',error:null,files:[]});
// The session changed while Google was open: nothing is asked of Google or saved, for either account.
for(const [returnAs,reason] of [[null,'session_missing'],[bob,'other_account']]){
 const swapped=await pick(),{page,back,stateCookie}=await browser(swapped,{picked:['fileWav01'],returnAs});
 eq(page,'?status='+reason);
 same(await flowOf(swapped),{flowId:swapped.flowId,status:'error',error:'google_drive_'+reason,files:[]});
 // The right account cannot finish a refused return later.
 eq(drivePage(await call('GET','/auth/google-drive/callback?'+back,{cookie:stateCookie+'; '+web(alice).cookie})),'?status=error');
}
eq(googleCalls,callsBefore);
same(await driveRows(),kept,'the connection and its files are untouched');
eq((await call('GET',drive+'/status',{bearer:bobDesk.accessToken})).json.connected,false);
const stillReads=await call('GET',drive+'/files/fileWav01/content',{bearer:desk.accessToken});
eq(stillReads.status,200);ok(stillReads.bytes.equals(wav));
// The link refused above still works for its own account, once.
eq((await browser(mine,{picked:['fileWav01']})).page,'?status=connected');
same((await flowOf(mine)).files.map(file=>file.id),['fileWav01']);
eq(drivePage(await open(mine)),'?status=error');
// Gmail (t205-gmail-send.mjs) asks this server for the same browser session.
const gmailBegun=await call('POST','/api/desktop/gmail/connect',{bearer:desk.accessToken,body:{}});eq(gmailBegun.status,200);
for(const [user,location] of [[null,WEB+'/app/desktop-gmail?status=session_missing'],[bob,WEB+'/app/desktop-gmail?status=other_account']])
 eq((await open(gmailBegun.json,user)).headers.get('location'),location);
const gmailOpened=await open(gmailBegun.json),gmailConsent=new URL(gmailOpened.headers.get('location'));eq(gmailConsent.origin,'https://accounts.google.com');
eq((await call('GET','/auth/gmail/callback?'+new URLSearchParams({state:gmailConsent.searchParams.get('state'),code:'never-used'}),
 {cookie:gmailOpened.headers.get('set-cookie').split(';')[0]+'; '+web(bob).cookie})).headers.get('location'),WEB+'/app/desktop-gmail?status=other_account');
same((await call('GET','/api/desktop/gmail/flows/'+gmailBegun.json.flowId,{bearer:desk.accessToken})).json,{flowId:gmailBegun.json.flowId,status:'error',error:'gmail_other_account'});

// ---------- At most 500 files ----------
await newPicks();
await db.query(`INSERT INTO google_drive_files(user_id,google_account_id,drive_file_id,name,mime_type,byte_size)
 SELECT $1,'perm-one','filler'||g,'Filler '||g,'audio/wav',1 FROM generate_series(1,498) g`,[alice.id]);
driveFile('newOne08','new one.wav','audio/wav');driveFile('newTwo09','new two.wav','audio/wav');
const tooMany=await pick();await browser(tooMany,{picked:['newOne08','newTwo09']});
eq((await flowOf(tooMany)).error,'google_drive_file_limit');
eq((await call('GET',drive+'/status',{bearer:desk.accessToken})).json.filesCount,499);
const fits=await pick();await browser(fits,{picked:['newOne08','fileWav01']});
same((await flowOf(fits)).files.map(file=>file.id),['newOne08','fileWav01']);
eq((await call('GET',drive+'/status',{bearer:desk.accessToken})).json.filesCount,500);
await db.query("DELETE FROM google_drive_files WHERE user_id=$1 AND drive_file_id LIKE 'filler%'",[alice.id]);

// ---------- Another Google account replaces the first ----------
const firstGrant=issuedRefresh.at(-1);
driveFile('twoFile10','Alpha two.flac','audio/x-flac',{owner:ACCOUNTS.two});
const switched=await pick();await browser(switched,{account:ACCOUNTS.two,picked:['twoFile10']});
eq((await flowOf(switched)).status,'connected');
ok(revokedAtGoogle.includes(firstGrant),'the replaced grant is revoked at Google');
same((await call('GET',drive+'/status',{bearer:desk.accessToken})).json.account,{email:'beats.two@example.test',name:'Beats Two'});
same((await call('GET',drive+'/files',{bearer:desk.accessToken})).json.files.map(file=>[file.id,file.mimeType]),[['twoFile10','audio/flac']]);
eq((await db.query('SELECT count(*)::int AS n FROM google_drive_files WHERE user_id=$1',[alice.id])).rows[0].n,1);

// ---------- A grant Google no longer honours: connect again, same files ----------
accessTokens.clear();refreshTokens.clear();
const dead=await call('GET',drive+'/files/twoFile10/content',{bearer:desk.accessToken});
eq(dead.status,409);eq(dead.json.code,'google_drive_connect_required');
eq((await call('GET',drive+'/status',{bearer:desk.accessToken})).json.connected,false);
same((await call('GET',drive+'/files',{bearer:desk.accessToken})).json,{files:[]});
driveFile('twoFile11','Bravo two.wav','audio/wav',{owner:ACCOUNTS.two});
const back=await pick();await browser(back,{account:ACCOUNTS.two,picked:['twoFile11']});
same((await call('GET',drive+'/files',{bearer:desk.accessToken})).json.files.map(file=>file.id),['twoFile10','twoFile11']);

// ---------- Disconnect ----------
google.revokeStatus=503;
const retry=await call('DELETE',drive+'/connection',{bearer:desk.accessToken});
eq(retry.status,503);eq(retry.json.code,'google_drive_disconnect_retry');
eq((await call('GET',drive+'/status',{bearer:desk.accessToken})).json.connected,true);
google.revokeStatus=200;
const lastGrant=issuedRefresh.at(-1);
same((await call('DELETE',drive+'/connection',{bearer:desk.accessToken})).json,{ok:true});
ok(revokedAtGoogle.includes(lastGrant));
same((await call('GET',drive+'/status',{bearer:desk.accessToken})).json,{connected:false,account:null,filesCount:0,updatedAt:null});
eq((await db.query('SELECT count(*)::int AS n FROM google_drive_files WHERE user_id=$1',[alice.id])).rows[0].n,0);
same((await call('DELETE',drive+'/connection',{bearer:desk.accessToken})).json,{ok:true});

// ---------- Not configured, and the pick limit ----------
delete process.env.GOOGLE_DRIVE_CLIENT_ID;
const off=await call('POST',drive+'/pick',{bearer:desk.accessToken});
eq(off.status,503);eq(off.json.code,'google_drive_not_configured');
process.env.GOOGLE_DRIVE_CLIENT_ID=DRIVE_CLIENT;
const erinDesk=await desktopLogin(erin);
for(let i=0;i<10;i++)eq((await call('POST',drive+'/pick',{bearer:erinDesk.accessToken})).status,200);
const limited=await call('POST',drive+'/pick',{bearer:erinDesk.accessToken});
eq(limited.status,429);eq(limited.headers.get('retry-after'),'600');
eq((await call('POST',drive+'/pick',{bearer:erinDesk.accessToken,body:'[1]'})).status,400);

// ---------- T196: Instagram connected from 1CE Desktop ----------
const igConnect='/api/desktop/instagram/connect',igStatus='/api/instagram/inbox/status';
const igNone={available:true,connected:false,username:null,messagesGranted:false,expired:false};
const igFlow=async(token=desk.accessToken)=>{
 const state=randomBytes(32).toString('base64url'),out=await call('POST',igConnect,{bearer:token,body:{port:8795,state}});
 eq(out.status,200);eq(out.json.expiresIn,600);
 const link=new URL(out.json.authorizeUrl);eq(link.origin+link.pathname,API+'/auth/instagram/start');
 return {state,path:link.pathname+link.search};
};
// The Desktop gets its own state back, and only a result.
const igBack=(response,flow)=>{
 eq(response.status,302);
 const url=new URL(response.headers.get('location'));
 eq(url.origin+url.pathname,'http://127.0.0.1:8795/instagram');eq(url.searchParams.get('state'),flow.state);
 url.searchParams.delete('state');return Object.fromEntries(url.searchParams);
};
const igOpen=(flow,user=alice)=>call('GET',flow.path,user?{cookie:web(user).cookie}:{});
async function igFinish(flow,query,user=alice){
 const opened=await igOpen(flow);eq(opened.status,302);
 const meta=new URL(opened.headers.get('location'));eq(meta.origin,'https://www.instagram.com');
 ok(meta.searchParams.get('scope').split(',').includes('instagram_business_manage_messages'));
 const cookie=/^onece_v2_instagram_state=[A-Za-z0-9_-]{43}/.exec(opened.headers.get('set-cookie'))[0];
 return call('GET','/auth/instagram/callback?'+new URLSearchParams({state:meta.searchParams.get('state'),...query}),
  {cookie:cookie+(user?'; '+web(user).cookie:'')});
}
const igState=async()=>(await call('GET',igStatus,{bearer:desk.accessToken})).json;
same(await igState(),igNone);
// Who may start it: a 1CE Desktop session of a listed account, with a port and a state of its own.
const igBody={port:8795,state:'s'.repeat(43)};
eq((await call('POST',igConnect,{...web(alice),body:igBody})).status,403);
eq((await call('POST',igConnect,{body:igBody})).status,401);
eq((await call('GET',igConnect,{bearer:desk.accessToken})).status,403);
for(const bad of [{},{port:80,state:igBody.state},{port:70000,state:igBody.state},{port:'8795',state:igBody.state},{port:8795,state:'short'},{port:8795,state:'s'.repeat(42)+'&'}])
 eq((await call('POST',igConnect,{bearer:desk.accessToken,body:bad})).status,400);
const notListed=await call('POST',igConnect,{bearer:erinDesk.accessToken,body:igBody});
eq(notListed.status,403);eq(notListed.json.error,'instagram_messages_unavailable');
// The browser must be signed in to the same 1CE account, at the start and at the end.
let flow=await igFlow();
same(igBack(await igOpen(flow,null),flow),{status:'error',reason:'instagram_session_missing'});
same(igBack(await igOpen(flow,bob),flow),{status:'error',reason:'instagram_other_account'});
same(igBack(await igFinish(flow,{code:'ig-code'},bob),flow),{status:'error',reason:'instagram_other_account'});
flow=await igFlow();same(igBack(await igFinish(flow,{code:'ig-code'},null),flow),{status:'error',reason:'instagram_session_missing'});
eq(instagram.calls,0);same(await igState(),igNone);
// Connected, but the person did not allow messages; then allowed.
instagram.permissions='instagram_business_basic,instagram_business_content_publish';
flow=await igFlow();same(igBack(await igFinish(flow,{code:'ig-code'}),flow),{status:'connected',messages:'0'});
same(await igState(),{...igNone,connected:true,username:'fixture.beats'});
instagram.permissions+=',instagram_business_manage_messages';
flow=await igFlow();same(igBack(await igFinish(flow,{code:'ig-code'}),flow),{status:'connected',messages:'1'});
const igReady={...igNone,connected:true,username:'fixture.beats',messagesGranted:true};
same(await igState(),igReady);
// A refusal, a failure, a personal account and an expired link leave the connection as it was.
flow=await igFlow();same(igBack(await igFinish(flow,{error:'access_denied',error_reason:'user_denied'}),flow),{status:'cancelled'});
flow=await igFlow();same(igBack(await igFinish(flow,{code:'wrong'}),flow),{status:'error',reason:'instagram_code_exchange_failed'});
instagram.professional=false;
flow=await igFlow();same(igBack(await igFinish(flow,{code:'ig-code'}),flow),{status:'error',reason:'instagram_professional_account_required'});
instagram.professional=true;
flow=await igFlow();
await db.query("UPDATE v2_instagram_oauth SET expires_at=now()-interval '1 second' WHERE user_id=$1",[alice.id]);
same(igBack(await igOpen(flow),flow),{status:'error',reason:'instagram_state_expired'});
same(await igState(),igReady);
// The website: same return as before, and reconnecting without the option keeps asking for messages.
const site=await call('POST','/api/publishing/instagram/connect',{...web(alice),body:{}});eq(site.status,200);
const siteFlow={path:new URL(site.json.url).pathname+new URL(site.json.url).search};
eq((await igFinish(siteFlow,{code:'ig-code'})).headers.get('location'),WEB+'/app/upload?publishing=instagram-connected');
same(await igState(),igReady);
// Never connected and expired are told apart.
await db.query("UPDATE v2_instagram_connections SET expires_at=now()-interval '1 second' WHERE user_id=$1",[alice.id]);
same(await igState(),{...igNone,expired:true});
// The database itself refuses any return address that is not this computer.
await assert.rejects(db.query("INSERT INTO v2_instagram_oauth(state_hash,user_id,browser_hash,expires_at,desktop_return) VALUES($1,$2,'',now(),$3)",
 [sha('x'),alice.id,'https://evil.example/instagram?state='+'s'.repeat(43)]),/check constraint/);checks++;
await db.query("DELETE FROM v2_api_rate_limits WHERE scope='instagram-desktop'");
for(let i=0;i<10;i++)await igFlow();
const igLimited=await call('POST',igConnect,{bearer:desk.accessToken,body:igBody});
eq(igLimited.status,429);eq(igLimited.json.error,'instagram_rate_limited');

// ---------- Nothing secret leaves the API ----------
const secrets=[DRIVE_SECRET,...issuedRefresh,...[...accessTokens.keys()],'code_verifier','client_secret','ya29.','IGAA-','ig-code','t196-instagram-secret'];
same(secrets.filter(secret=>seen.some(text=>text.includes(secret))),[],'no response or redirect carries a token or secret');
ok(googleCalls>0);same(unsafeCalls,[]);

apiServer.close();apiServer.closeAllConnections();await apiPool.end();await db.end();
console.log('T165 desktop login + Google Drive ok: '+checks+' checks (consent, PKCE exchange, refresh rotation, retry and reuse, expiry, revoke, devices, '+
 'device cap, account access, Instagram from the Desktop, Drive pick/callback/flows, same account in the browser, files, Range content, retries, file limit, account switch, dead grant, disconnect, limits, no leaks)');
