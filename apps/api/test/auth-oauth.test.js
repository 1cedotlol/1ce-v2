import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,scryptSync} from 'node:crypto';
import {Readable} from 'node:stream';
import {apiServer,apiPool} from '../dist/server.js';
import {passwordWorkPolicy} from '../dist/login-admission.js';
import {googleLoginLimitV2} from '../dist/login-guard.js';

const hash=value=>createHash('sha256').update(value).digest('hex');
const shaBase64=value=>createHash('sha256').update(value).digest('base64url');
const salt=Buffer.alloc(16,7);
const passwordHash='scrypt$'+salt.toString('hex')+'$'+scryptSync('correct-secret',salt,64,{N:16384,r:8,p:1}).toString('hex');

function fixture(){
 const user={id:42,email:'producer@example.test',name:'Producer',picture:null,username:'producer',
  password_hash:passwordHash,email_verified:true,google_id:'google-sub-42',web_beta:false};
 const googleUser={sub:user.google_id,email:user.email,email_verified:true,name:user.name,picture:null};
 const sessions=new Map(),attempts=new Map(),queries=[],googleFetches=[],rates=new Map(),approvedInvites=new Set(),revoked=new Set();
 let nextAttempt=1;
 const db={user,googleUser,sessions,attempts,queries,googleFetches,rates,approvedInvites,revoked,async query(sql,args=[]){
  queries.push({sql,args});
  if(sql==='BEGIN'||sql==='COMMIT'||sql==='ROLLBACK'||/^CREATE (TABLE|INDEX) IF NOT EXISTS/.test(sql))return {rowCount:0,rows:[]};
  // T133: approved invites and revoked accounts.
  if(sql.startsWith("SELECT 1 FROM v2_beta_invites WHERE email=$1 AND status='approved'")){const ok=approvedInvites.has(args[0]);return {rowCount:ok?1:0,rows:ok?[{}]:[]};}
  if(sql.startsWith('SELECT 1 FROM v2_beta_revocations WHERE user_id=$1')){const r=revoked.has(args[0]);return {rowCount:r?1:0,rows:r?[{}]:[]};}
  if(sql.startsWith('INSERT INTO v2_api_rate_limits')){
   const key=args[0]+':'+args[1],hits=(rates.get(key)||0)+1;
   rates.set(key,hits);return {rowCount:1,rows:[{hits}]};
  }
  if(sql.startsWith('SELECT hits,ceil(')){
   const hits=rates.get(args[0]+':'+args[1]);return {rowCount:hits?1:0,rows:hits?[{hits,wait:300}]:[]};
  }
  if(sql.startsWith('DELETE FROM v2_api_rate_limits WHERE scope=$1 AND subject_hash=$2'))return {rowCount:Number(rates.delete(args[0]+':'+args[1])),rows:[]};
  if(sql==='SELECT 1')return {rowCount:1,rows:[{'?column?':1}]};
  if(sql.includes('FROM account_sessions s JOIN account_users u')){
   const s=sessions.get(args[0]);
   const active=s&&s.userId===user.id&&s.expiresAt==='mock-future'&&!(sql.includes('v2_beta_revocations')&&revoked.has(s.userId));
   return {rowCount:active?1:0,rows:active?[{id:user.id,email:user.email,name:user.name,picture:user.picture,username:user.username,has_avatar:false,avatar_updated_at:null,web_beta:user.web_beta}]:[]};
  }
  if(sql.startsWith('SELECT id,email,name,picture,password_hash,email_verified FROM account_users')){
   return {rowCount:args[0]===user.email?1:0,rows:args[0]===user.email?[user]:[]};
  }
  if(sql.startsWith('INSERT INTO account_sessions(')){
   sessions.set(args[1],{userId:args[0],expiresAt:'mock-future'});
   return {rowCount:1,rows:[]};
  }
  if(sql.startsWith('DELETE FROM account_sessions WHERE token_hash=$1')){
   const had=sessions.delete(args[0]);return {rowCount:had?1:0,rows:[]};
  }
  if(sql.startsWith('INSERT INTO account_google_login_attempts(')){
   const a={id:nextAttempt++,stateHash:args[0],verifierChallenge:args[1],callbackUsed:false,exchanged:false,callbackExpired:false,exchangeExpired:false};
   attempts.set(a.id,a);return {rowCount:1,rows:[]};
  }
  if(sql.startsWith('UPDATE account_google_login_attempts SET callback_used_at=')){
   const a=[...attempts.values()].find(a=>a.stateHash===args[0]&&!a.callbackUsed&&!a.callbackExpired);
   if(a)a.callbackUsed=true;
   return {rowCount:a?1:0,rows:a?[{id:a.id}]:[]};
  }
  if(sql.startsWith('SELECT id,email,google_id,email_verified FROM account_users WHERE google_id=$1 FOR UPDATE')){
   return {rowCount:args[0]===user.google_id?1:0,rows:args[0]===user.google_id?[user]:[]};
  }
  if(sql.startsWith('SELECT id FROM account_users WHERE lower(email)=$1 AND id<>$2'))return {rowCount:0,rows:[]};
  if(sql.startsWith('UPDATE account_users SET email='))return {rowCount:1,rows:[]};
  if(sql.startsWith('SELECT id,google_id,email_verified FROM account_users WHERE lower(email)=')){
   return {rowCount:0,rows:[]};
  }
  if(sql.startsWith('INSERT INTO account_users(google_id,email,email_verified,name,picture,web_beta)')&&sql.includes('VALUES($1,$2,true,$3,$4,true)')){
   Object.assign(user,{id:43,google_id:args[0],email:args[1],name:args[2],picture:args[3],web_beta:true});
   return {rowCount:1,rows:[{id:user.id}]};
  }
  if(sql.startsWith('UPDATE account_google_login_attempts SET user_id=$1,')){
   const a=attempts.get(args[2]);
   if(!a)throw Error('No attempt to link');
   a.userId=args[0];a.exchangeHash=args[1];return {rowCount:1,rows:[]};
  }
  if(sql.startsWith('SELECT id,user_id,verifier_challenge FROM account_google_login_attempts WHERE exchange_hash=$1')){
   const a=[...attempts.values()].find(a=>a.exchangeHash===args[0]&&a.callbackUsed&&!a.exchanged&&!a.exchangeExpired);
   return {rowCount:a?1:0,rows:a?[{id:a.id,user_id:a.userId,verifier_challenge:a.verifierChallenge}]:[]};
  }
  if(sql.startsWith('UPDATE account_google_login_attempts SET exchanged_at=')){
   const a=attempts.get(args[0]);if(a)a.exchanged=true;
   return {rowCount:a?1:0,rows:[]};
  }
  throw Error('Unexpected auth query: '+sql);
 }};
 return db;
}

async function send(method,path,body,headers={},remoteAddress='198.51.100.72'){
 const chunks=body===undefined?[]:[Buffer.from(typeof body==='string'?body:JSON.stringify(body))];
 const req=Readable.from(chunks);
 req.method=method;req.url=path;req.headers=headers;req.socket={remoteAddress};
 return new Promise((resolve,reject)=>{
  const response={status:0,headers:{},chunks:[],
   setHeader(name,value){this.headers[name]=value;},
   writeHead(status,headers={}){this.status=status;Object.assign(this.headers,headers);},
   write(value){this.chunks.push(Buffer.from(value));},
   end(value){
    if(value)this.chunks.push(Buffer.from(value));
    const text=Buffer.concat(this.chunks).toString('utf8');
    let json=null;if(text){try{json=JSON.parse(text)}catch{return reject(Error('Non-JSON response: '+text));}}
    resolve({status:this.status,headers:this.headers,json,text});
   }};
  try{apiServer.emit('request',req,response);}catch(err){reject(err);}
 });
}
const cookieValue=(value,name)=>{
 const found=String(value||'').match(new RegExp('(?:^|; )'+name+'=([^;]*)'));
 return found?.[1]||null;
};

const originalQuery=apiPool.query,originalConnect=apiPool.connect,originalFetch=globalThis.fetch;
const envKeys=['GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET','GOOGLE_REDIRECT_URI','WEB_BETA_GOOGLE_EMAILS'];
const originalEnv=Object.fromEntries(envKeys.map(k=>[k,process.env[k]]));
let h;
test.beforeEach(()=>{
 h=fixture();
 apiPool.query=(...args)=>h.query(...args);
 apiPool.connect=async()=>({query:(...args)=>h.query(...args),release(){}});
 process.env.GOOGLE_CLIENT_ID='test-client-id';
 process.env.GOOGLE_CLIENT_SECRET='mock-not-real';
 process.env.GOOGLE_REDIRECT_URI='https://example.test/auth/google/callback';
 delete process.env.WEB_BETA_GOOGLE_EMAILS;
 globalThis.fetch=async(url)=>{
  h.googleFetches.push(String(url));
  return {ok:true,json:async()=>String(url).includes('/token')?{access_token:'mock-only-access-token'}:
   h.googleUser};
 };
});
test.after(()=>{
 apiPool.query=originalQuery;apiPool.connect=originalConnect;globalThis.fetch=originalFetch;
 for(const key of envKeys){if(originalEnv[key]===undefined)delete process.env[key];else process.env[key]=originalEnv[key];}
});

test('unauthenticated, malformed and unknown sessions cannot read private identity',async()=>{
 assert.equal((await send('GET','/auth/me')).status,401);
 assert.equal((await send('GET','/auth/me',undefined,{cookie:'onece_v2_session=not-a-token'})).status,401);
 assert.equal((await send('GET','/auth/me',undefined,{cookie:'onece_v2_session='+'a'.repeat(64)})).status,401);
 assert.equal(h.sessions.size,0);
});

test('valid email password login creates only a hashed seven-day session; logout revokes it',async()=>{
 const res=await send('POST','/auth/login',{email:' Producer@Example.Test ',password:'correct-secret'});
 assert.equal(res.status,200);
 assert.equal(res.json.user.id,42);
 const cookie=res.headers['Set-Cookie'];
 assert.match(cookie,/^onece_v2_session=[a-f0-9]{64}; HttpOnly; Secure; SameSite=None; Path=\/; Max-Age=604800$/);
 const token=cookieValue(cookie,'onece_v2_session');
 assert.equal(h.sessions.has(hash(token)),true);
 assert.equal(h.sessions.has(token),false);
 assert.equal((await send('GET','/auth/me',undefined,{cookie:'onece_v2_session='+token})).json.user.id,42);
 // T129: a cookie write without the web Origin is refused (CSRF); the web app sends it.
 assert.equal((await send('POST','/auth/logout',undefined,{cookie:'onece_v2_session='+token})).status,403);
 assert.equal(h.sessions.size,1);
 const logout=await send('POST','/auth/logout',undefined,{cookie:'onece_v2_session='+token,origin:process.env.WEB_ORIGIN||'http://localhost:5173'});
 assert.equal(logout.status,200);
 assert.match(logout.headers['Set-Cookie'],/Max-Age=0$/);
 assert.equal(h.sessions.size,0);
 assert.equal((await send('GET','/auth/me',undefined,{cookie:'onece_v2_session='+token})).status,401);
});

test('wrong password, malformed JSON, invalid identity and unverified email never create a session',async()=>{
 assert.equal((await send('POST','/auth/login','{not-json')).status,400);
 assert.equal((await send('POST','/auth/login',{email:'not-an-email',password:'abc'})).status,400);
 assert.equal((await send('POST','/auth/login',{email:h.user.email,password:'wrong-secret'})).status,401);
 assert.equal((await send('POST','/auth/login',{email:'missing@example.test',password:'wrong-secret'})).status,401);
 h.user.email_verified=false;
 assert.equal((await send('POST','/auth/login',{email:h.user.email,password:'correct-secret'})).status,403);
 assert.equal(h.sessions.size,0);
});

test('one address rotating unknown identities is limited; other addresses are not',async()=>{
 h.rates.set('login-source:'+hash('192.0.2.251'),39);
 const attempt=(i,ip)=>send('POST','/auth/login',{email:'unknown'+i+'@example.test',password:'wrong'},{},ip);
 assert.equal((await attempt(1,'192.0.2.251')).status,401);
 const blocked=await attempt(2,'192.0.2.251');
 assert.equal(blocked.status,429);
 assert.equal(blocked.json.error,'Too many attempts. Please try later.');
 assert.equal((await attempt(3,'192.0.2.252')).status,401);
});
test('valid credentials work even if an attacker exhausted the known account failure window',async()=>{
 for(let i=0;i<20;i++){
  assert.equal((await send('POST','/auth/login',{email:h.user.email,password:'wrong'})).status,401);
 }
 // T223: from the guessing address nothing is checked any more, not even the right password.
 for(const password of ['wrong','correct-secret']){
  const denied=await send('POST','/auth/login',{email:h.user.email,password});
  assert.equal(denied.status,429);
  assert.equal(denied.headers['Retry-After'],'300');
 }
 assert.equal(h.sessions.size,0);
 const owner=await send('POST','/auth/login',{email:h.user.email,password:'correct-secret'},{},'198.51.100.73');
 assert.equal(owner.status,200);
 assert.equal(owner.json.user.id,h.user.id);
 assert.equal(h.sessions.size,1);
});

test('shared password work budget rejects costly verification before scrypt with no session creation',async()=>{
 const subject='login-work:'+hash('all-identities');
 h.rates.set(subject,passwordWorkPolicy.sharedPerMinute);
 const req={email:h.user.email,password:'correct-secret'};
 const denied=await send('POST','/auth/login',req,{'x-forwarded-for':'192.0.2.22'});
 assert.equal(denied.status,429);
 assert.equal(denied.json.error,'Login temporarily busy. Please retry.');
 assert.equal(h.sessions.size,0);
 assert.equal(h.rates.get(subject),passwordWorkPolicy.sharedPerMinute+1);
 assert.equal(denied.headers['Retry-After'],'10');
 // Changing a supplied IP header or socket address cannot bypass the global budget.
 const another=await send('POST','/auth/login',req,{'x-forwarded-for':'203.0.113.90'},'203.0.113.57');
 assert.equal(another.status,429);
 assert.equal(h.sessions.size,0);
 // A refused guess uses up nothing of the account.
 assert.deepEqual([...new Set([...h.rates.keys()].map(key=>key.split(':')[0]))].sort(),['login-source','login-work']);
});

test('a missing account takes the same path as an existing one, so neither answer nor budget tells them apart',async()=>{
 const seen=[];
 for(const email of [h.user.email,'missing@example.test']){
  h.rates.clear();
  const wrong=await send('POST','/auth/login',{email,password:'wrong'});
  const work=h.rates.get('login-work:'+hash('all-identities'));
  h.rates.set('login-origin:'+hash('198.51.100.72 '+email),20);
  seen.push([wrong,work,await send('POST','/auth/login',{email,password:'wrong'})]);
 }
 assert.deepEqual([seen[0][0].status,seen[0][1],seen[0][2].status],[401,1,429]);
 assert.deepEqual(seen[0],seen[1]);
});

test('malformed login input cannot fill hashed account rate-limit storage',async()=>{
 for(let i=0;i<25;i++)
  assert.equal((await send('POST','/auth/login',{email:'bad',password:'x'})).status,400);
 assert.equal(h.rates.size,0);
});

test('Google login requires a valid client challenge and binds random state to HttpOnly cookie',async()=>{
 const invalid=await send('GET','/auth/google?challenge=short');
 assert.equal(invalid.status,400);assert.equal(h.attempts.size,0);
 const verifier=Buffer.alloc(32,11).toString('base64url');
 const challenge=shaBase64(verifier);
 const start=await send('GET','/auth/google?challenge='+challenge);
 assert.equal(start.status,302);
 const location=new URL(start.headers.Location);
 assert.equal(location.host,'accounts.google.com');
 assert.equal(location.searchParams.get('client_id'),'test-client-id');
 assert.equal(location.searchParams.get('response_type'),'code');
 const state=location.searchParams.get('state');
 assert.match(state,/^[A-Za-z0-9_-]{43}$/);
 assert.match(start.headers['Set-Cookie'],/^onece_v2_google_state=[A-Za-z0-9_-]{43}; HttpOnly; Secure; SameSite=Lax; Path=\/auth\/google; Max-Age=600$/);
 const attempt=[...h.attempts.values()][0];
 assert.equal(attempt.stateHash,hash(state));
 assert.equal(attempt.verifierChallenge,shaBase64(challenge));
 assert.equal(h.googleFetches.length,0);
});

test('Google callback rejects missing/mismatched state before any token request',async()=>{
 const state=Buffer.alloc(32,8).toString('base64url');
 const wrong=Buffer.alloc(32,9).toString('base64url');
 const result=await send('GET','/auth/google/callback?state='+state+'&code=mock-code',undefined,{cookie:'onece_v2_google_state='+wrong});
 assert.equal(result.status,302);
 assert.match(result.headers.Location,/\/app\?login=error$/);
 assert.equal(h.googleFetches.length,0);
});

test('Google callback and verifier exchange are single-use; wrong verifier and replay cannot open a session',async()=>{
 const verifier=Buffer.alloc(32,17).toString('base64url');
 const challenge=shaBase64(verifier);
 const start=await send('GET','/auth/google?challenge='+challenge);
 const state=new URL(start.headers.Location).searchParams.get('state');
 const boundCookie='onece_v2_google_state='+state;
 const callback=await send('GET','/auth/google/callback?state='+state+'&code=mock-code',undefined,{cookie:boundCookie});
 assert.equal(callback.status,302);
 const loginCode=new URL(callback.headers.Location).searchParams.get('login_code');
 assert.match(loginCode,/^[A-Za-z0-9_-]{43}$/);
 assert.equal(h.googleFetches.length,2);
 assert.equal(h.sessions.size,0);
 const reusedCallback=await send('GET','/auth/google/callback?state='+state+'&code=mock-code',undefined,{cookie:boundCookie});
 assert.equal(reusedCallback.status,302);
 assert.match(reusedCallback.headers.Location,/\/app\?login=error$/);
 assert.equal(h.googleFetches.length,2);
 const wrong=Buffer.alloc(32,18).toString('base64url');
 assert.equal((await send('POST','/auth/google/exchange',{loginCode,verifier:wrong})).status,400);
 assert.equal(h.sessions.size,0);
 const good=await send('POST','/auth/google/exchange',{loginCode,verifier});
 assert.equal(good.status,200);assert.equal(good.json.ok,true);
 assert.match(good.headers['Set-Cookie'],/^onece_v2_session=[a-f0-9]{64}; HttpOnly; Secure/);
 assert.equal(h.sessions.size,1);
 assert.equal((await send('POST','/auth/google/exchange',{loginCode,verifier})).status,400);
 assert.equal(h.sessions.size,1);
 assert.equal([...h.attempts.values()][0].exchanged,true);
});

test('Google exchange rejects malformed codes without reaching database',async()=>{
 const res=await send('POST','/auth/google/exchange',{loginCode:'bad',verifier:'bad'});
 assert.equal(res.status,400);
 assert.equal(h.attempts.size,0);
 assert.equal(h.sessions.size,0);
});

test('new Google sign-ins require a listed verified identity and retain the web beta marker in session',async()=>{
 h.googleUser.sub='new-google-sub';
 h.googleUser.email='new-producer@example.test';
 const verifier=Buffer.alloc(32,11).toString('base64url');
 async function callback(){
  const start=await send('GET','/auth/google?challenge='+shaBase64(verifier));
  const state=new URL(start.headers.Location).searchParams.get('state');
  return send('GET','/auth/google/callback?state='+state+'&code=mock-code',undefined,{cookie:'onece_v2_google_state='+state});
 }
 for(const allowed of ['', 'other@example.test, not-new-producer@example.test']){
  process.env.WEB_BETA_GOOGLE_EMAILS=allowed;
  assert.match((await callback()).headers.Location,/\/app\?login=beta_access$/);
 }
 assert.equal(h.queries.some(({sql})=>sql.startsWith('INSERT INTO account_users')),false);
 assert.equal(h.sessions.size,0);

 process.env.WEB_BETA_GOOGLE_EMAILS='other@example.test, NEW-PRODUCER@EXAMPLE.TEST ';
 const loginCode=new URL((await callback()).headers.Location).searchParams.get('login_code');
 const exchange=await send('POST','/auth/google/exchange',{loginCode,verifier});
 assert.equal(exchange.status,200);
 const cookie=exchange.headers['Set-Cookie'].split(';')[0];
 assert.equal((await send('GET','/auth/me',undefined,{cookie})).json.user.web_beta,true);
});

test('T133 an invite approved in the admin opens a new Google account; a revoked account cannot sign in',async()=>{
 const verifier=Buffer.alloc(32,12).toString('base64url');
 async function callback(){
  const start=await send('GET','/auth/google?challenge='+shaBase64(verifier));
  const state=new URL(start.headers.Location).searchParams.get('state');
  return send('GET','/auth/google/callback?state='+state+'&code=mock-code',undefined,{cookie:'onece_v2_google_state='+state});
 }
 // Existing account (by Google id) whose access was revoked: no login code, no session.
 h.revoked.add(42);
 assert.match((await callback()).headers.Location,/\/app\?login=beta_access$/);
 assert.equal((await send('POST','/auth/login',{email:h.user.email,password:'correct-secret'})).status,403);
 assert.equal(h.sessions.size,0);
 h.revoked.delete(42);
 assert.match((await callback()).headers.Location,/login_code=/);
 // New e-mail, not in WEB_BETA_GOOGLE_EMAILS: only an approved invite lets it in.
 h.googleUser.sub='invited-google-sub';h.googleUser.email='invited@example.test';
 assert.match((await callback()).headers.Location,/\/app\?login=beta_access$/);
 h.approvedInvites.add('invited@example.test');
 const loginCode=new URL((await callback()).headers.Location).searchParams.get('login_code');
 const exchange=await send('POST','/auth/google/exchange',{loginCode,verifier});
 assert.equal(exchange.status,200);
 assert.equal((await send('GET','/auth/me',undefined,{cookie:exchange.headers['Set-Cookie'].split(';')[0]})).json.user.web_beta,true);
});

test('T228 revoking an account ends a session that is already open and a sign-in that is halfway',async()=>{
 const login=await send('POST','/auth/login',{email:h.user.email,password:'correct-secret'});
 const cookie=login.headers['Set-Cookie'].split(';')[0];
 assert.equal((await send('GET','/auth/me',undefined,{cookie})).status,200);
 const verifier=Buffer.alloc(32,14).toString('base64url');
 const start=await send('GET','/auth/google?challenge='+shaBase64(verifier));
 const state=new URL(start.headers.Location).searchParams.get('state');
 const callback=await send('GET','/auth/google/callback?state='+state+'&code=mock-code',undefined,{cookie:'onece_v2_google_state='+state});
 const loginCode=new URL(callback.headers.Location).searchParams.get('login_code');
 assert.ok(loginCode);
 h.revoked.add(42);
 assert.equal((await send('GET','/auth/me',undefined,{cookie})).status,401);
 const sessions=h.sessions.size,refused=await send('POST','/auth/google/exchange',{loginCode,verifier});
 assert.deepEqual([refused.status,refused.json],[403,{error:'This account does not have web beta access.'}]);
 assert.equal(refused.headers['Set-Cookie'],undefined);
 assert.equal(h.sessions.size,sessions,'no new session');
 assert.equal(h.queries.at(-1).sql,'ROLLBACK');
});

test('T228 one address may start only so many Google sign-ins; nothing is stored past the limit',async()=>{
 const start=(ip,challenge=shaBase64('verifier'))=>send('GET','/auth/google?challenge='+challenge,undefined,{'x-real-ip':ip,'x-forwarded-for':ip+', 152.233.0.9'});
 for(let i=0;i<googleLoginLimitV2.limit;i++)assert.equal(new URL((await start('203.0.113.5')).headers.Location).host,'accounts.google.com');
 assert.equal(h.attempts.size,googleLoginLimitV2.limit);
 const refused=await start('203.0.113.5');
 assert.equal(refused.status,302);
 assert.match(refused.headers.Location,/\/app\?login=error$/);
 assert.equal(refused.headers['Set-Cookie'],undefined);
 assert.equal(h.attempts.size,googleLoginLimitV2.limit,'no row past the limit');
 // Someone else behind the same proxy still signs in. A wrong request is refused before it counts.
 assert.equal(new URL((await start('203.0.113.6')).headers.Location).host,'accounts.google.com');
 const counted=h.queries.length;
 assert.equal((await start('203.0.113.7','short')).status,400);
 assert.equal(h.queries.length,counted);
});

test('untrusted browser Origin is denied before auth/database work',async()=>{
 const denied=await send('GET','/auth/me',undefined,{origin:'https://untrusted.example.test'});
 assert.equal(denied.status,403);
 assert.equal(denied.json.error,'Origin not allowed');
 assert.equal(h.queries.length,0);
});

test('Google token/userinfo verification failure never creates a session or redeemable login code',async()=>{
 const verifier=Buffer.alloc(32,21).toString('base64url');
 const challenge=shaBase64(verifier);
 const start=await send('GET','/auth/google?challenge='+challenge);
 const state=new URL(start.headers.Location).searchParams.get('state');
 globalThis.fetch=async url=>{
  h.googleFetches.push(String(url));
  return {ok:true,json:async()=>String(url).includes('/token')?
   {access_token:'only-a-fake-token'}:
   {sub:h.user.google_id,email:h.user.email,email_verified:false}};
 };
 const failed=await send('GET','/auth/google/callback?state='+state+'&code=mock-code',undefined,{cookie:'onece_v2_google_state='+state});
 assert.equal(failed.status,302);
 assert.match(failed.headers.Location,/\/app\?login=error$/);
 assert.equal(h.sessions.size,0);
 assert.equal([...h.attempts.values()][0].exchanged,false);
 assert.equal((await send('GET','/auth/google/callback?state='+state+'&code=mock-code',undefined,{cookie:'onece_v2_google_state='+state})).status,302);
 assert.equal(h.googleFetches.length,2);
});

test('imported API request handler does not bind a production port during tests',()=>{
 assert.equal(apiServer.listening,false);
});


test('expired session is denied even when its hashed token remains stored',async()=>{
 const login=await send('POST','/auth/login',{email:h.user.email,password:'correct-secret'});
 assert.equal(login.status,200);
 const token=cookieValue(login.headers['Set-Cookie'],'onece_v2_session');
 const record=h.sessions.get(hash(token));
 assert.ok(record);
 record.expiresAt='mock-expired';
 const me=await send('GET','/auth/me',undefined,{cookie:'onece_v2_session='+token});
 assert.equal(me.status,401);
 assert.equal(me.json.error,'Not authenticated');
 assert.equal(h.sessions.has(hash(token)),true); // Rejected by expires_at query, not deleted by GET.
 assert.equal(h.queries.some(x=>x.sql.includes('s.expires_at>now()')),true);
});

test('auth rejects oversized payloads and malformed OAuth JSON without creating sessions',async()=>{
 assert.equal((await send('POST','/auth/login','x'.repeat(8200))).status,413);
 assert.equal((await send('POST','/auth/google/exchange','x'.repeat(8200))).status,413);
 assert.equal((await send('POST','/auth/google/exchange','{"loginCode":')).status,400);
 assert.equal(h.sessions.size,0);
});

test('expired Google callback state rejects before token exchange',async()=>{
 const verifier=Buffer.alloc(32,31).toString('base64url');
 const begin=await send('GET','/auth/google?challenge='+shaBase64(verifier));
 assert.equal(begin.status,302);
 const state=new URL(begin.headers.Location).searchParams.get('state');
 const attempt=[...h.attempts.values()][0];
 attempt.callbackExpired=true;
 const callback=await send('GET','/auth/google/callback?state='+state+'&code=mock-code',undefined,{cookie:'onece_v2_google_state='+state});
 assert.equal(callback.status,302);
 assert.match(callback.headers.Location,/\/app\?login=error$/);
 assert.equal(h.googleFetches.length,0);
 assert.equal(h.sessions.size,0);
 assert.equal(h.queries.some(x=>x.sql.includes('callback_used_at IS NULL AND expires_at>now()')),true);
});

test('expired Google exchange authorization cannot create a session',async()=>{
 const verifier=Buffer.alloc(32,32).toString('base64url');
 const begin=await send('GET','/auth/google?challenge='+shaBase64(verifier));
 const state=new URL(begin.headers.Location).searchParams.get('state');
 const callback=await send('GET','/auth/google/callback?state='+state+'&code=mock-code',undefined,{cookie:'onece_v2_google_state='+state});
 const loginCode=new URL(callback.headers.Location).searchParams.get('login_code');
 assert.ok(loginCode);
 const attempt=[...h.attempts.values()][0];
 attempt.exchangeExpired=true;
 assert.equal((await send('POST','/auth/google/exchange',{loginCode,verifier})).status,400);
 assert.equal(h.sessions.size,0);
 assert.equal(attempt.exchanged,false);
 assert.equal(h.queries.some(x=>x.sql.includes('exchange_expires_at>now()')),true);
});

test('health endpoints are isolated from authentication; DB health is verified through the fixture',async()=>{
 const health=await send('GET','/health');
 assert.equal(health.status,200);
 assert.equal(health.json.ok,true);
 assert.equal(health.json.service,'1ce-v2-api');
 assert.equal(health.headers['Cache-Control'],'no-store');
 const db=await send('GET','/health/db');
 assert.equal(db.status,200);
 assert.deepEqual(db.json,{ok:true,database:'connected'});
});

test('CORS preflight is restricted to configured web origin without database work',async()=>{
 const allowed=process.env.WEB_ORIGIN||'http://localhost:5173';
 const ok=await send('OPTIONS','/auth/me',undefined,{origin:allowed});
 assert.equal(ok.status,204);
 assert.equal(ok.headers['Access-Control-Allow-Origin'],allowed);
 assert.equal(ok.headers['Access-Control-Allow-Credentials'],'true');
 const blocked=await send('OPTIONS','/auth/me',undefined,{origin:'https://unauthorized.invalid'});
 assert.equal(blocked.status,403);
 assert.equal(blocked.headers['Access-Control-Allow-Origin'],undefined);
 assert.equal(h.queries.length,0);
});
