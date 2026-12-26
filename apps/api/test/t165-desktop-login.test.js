// T165: 1CE Desktop sign-in and Google Drive, without a database. The full flows
// run on PostgreSQL in scripts/t165-desktop-login-drive.mjs (CI database job).
import test from 'node:test';
import assert from 'node:assert/strict';
import {apiKeyOfRequestV2} from '../dist/api-keys.js';
import {desktopRouteAllowedV2,desktopTokenOfRequestV2} from '../dist/desktop-login.js';
import {googleDriveConfigV2} from '../dist/google-drive-connection.js';
import {apiServer,apiPool} from '../dist/server.js';

const request=authorization=>({headers:authorization===undefined?{}:{authorization}});
const ACCESS='dsk_a_'+'A'.repeat(43),REFRESH='dsk_r_'+'b'.repeat(43);

test('T165 desktop: only a well-formed dsk_ bearer token is read as a Desktop session token',()=>{
 assert.equal(desktopTokenOfRequestV2(request('Bearer '+ACCESS)),ACCESS);
 assert.equal(desktopTokenOfRequestV2(request('bearer '+REFRESH+' ')),REFRESH);
 for(const header of ['Bearer dsk_a_short','Bearer dsk_x_'+'A'.repeat(43),'Bearer dsk_a_'+'A'.repeat(44),'Bearer dsk_'])
  assert.equal(desktopTokenOfRequestV2(request(header)),'invalid',header);
 // No header, a cookie session, a personal API key, a desktop upload token (43 characters, even one starting with dsk_).
 for(const header of [undefined,'','Basic abc','Bearer '+'d'.repeat(43),'Bearer 1ce_'+'a1'.repeat(32),'Bearer dsk_'+'a'.repeat(39)])
  assert.equal(desktopTokenOfRequestV2(request(header)),null,String(header));
 assert.equal(apiKeyOfRequestV2(request('Bearer '+ACCESS)),null);
});

test('T165 desktop: an access token reaches GET /auth/me, the library, Google Drive and Gmail only',()=>{
 for(const [method,path] of [['GET','/auth/me'],['GET','/api/library/files/items'],['POST','/api/library/files/init'],['POST','/api/library/files/beats'],
  ['GET','/api/library/audio/7'],['GET','/api/library'],['POST','/api/desktop/google-drive/pick'],['GET','/api/desktop/google-drive/files/abc/content'],
  ['DELETE','/api/desktop/google-drive/connection'],
  // T205 Pitch tab: e-mails from the user's own Gmail.
  ['GET','/api/desktop/gmail/status'],['POST','/api/desktop/emails'],['POST','/api/desktop/emails/review'],
  // T170 Pitch tab: share links and their opens, POST only.
  ['POST','/api/public/share/beat/0b7c3a52-9f1e-4c2d-8a6b-1d2e3f4a5b6c'],['POST','/api/public/share/pack/0B7C3A52-9F1E-4C2D-8A6B-1D2E3F4A5B6C'],
  ['POST','/api/sharing/links/opens']])
  assert.equal(desktopRouteAllowedV2(method,path),true,method+' '+path);
 for(const [method,path] of [['POST','/auth/me'],['POST','/auth/logout'],['GET','/api/account/api-keys'],['GET','/api/account/desktop-sessions'],
  ['DELETE','/api/account/desktop-sessions/x'],['POST','/auth/desktop-upload/token'],['GET','/api/admin/users'],['GET','/api/libraryx'],
  ['GET','/api/desktop/google-drivex'],['GET','/api/desktop/gmailx'],['POST','/api/desktop/emailsx'],['GET','/api/profile'],['POST','/api/publishing/youtube/connect'],['PATCH','/api/theme'],
  ['GET','/api/public/share/beat/0b7c3a52-9f1e-4c2d-8a6b-1d2e3f4a5b6c'],['POST','/api/public/share/song/0b7c3a52-9f1e-4c2d-8a6b-1d2e3f4a5b6c'],
  ['POST','/api/public/share/beat/not-a-uuid'],['POST','/api/public/share/beat/0b7c3a52-9f1e-4c2d-8a6b-1d2e3f4a5b6c/x'],['POST','/api/public/redeem/abc'],
  ['POST','/api/public/publish/beat/0b7c3a52-9f1e-4c2d-8a6b-1d2e3f4a5b6c'],['GET','/api/sharing/links/opens'],['PATCH','/api/sharing/beat/0b7c3a52-9f1e-4c2d-8a6b-1d2e3f4a5b6c'],
  ['GET','/api/sharing/beat/0b7c3a52-9f1e-4c2d-8a6b-1d2e3f4a5b6c'],['POST','/api/sharing/links/opens/x']])
  assert.equal(desktopRouteAllowedV2(method,path),false,method+' '+path);
});

test('T165 drive: Google Drive stays off until its client and an HTTPS callback are set',()=>{
 const env={GOOGLE_DRIVE_CLIENT_ID:'client',GOOGLE_DRIVE_CLIENT_SECRET:'secret-of-16-chars',
  GOOGLE_DRIVE_REDIRECT_URI:'https://api.example.test/auth/google-drive/callback'};
 assert.deepEqual(googleDriveConfigV2(env),{clientId:'client',clientSecret:'secret-of-16-chars',redirectUri:env.GOOGLE_DRIVE_REDIRECT_URI,
  encryptionSecret:'secret-of-16-chars'});
 assert.equal(googleDriveConfigV2({...env,PUBLISH_TOKEN_KEY:'sealing-key-0123456789'}).encryptionSecret,'sealing-key-0123456789');
 for(const change of [{GOOGLE_DRIVE_CLIENT_ID:''},{GOOGLE_DRIVE_CLIENT_SECRET:undefined},{GOOGLE_DRIVE_CLIENT_SECRET:'short'},
  {GOOGLE_DRIVE_REDIRECT_URI:'http://api.example.test/auth/google-drive/callback'},{GOOGLE_DRIVE_REDIRECT_URI:'https://api.example.test/auth/google/callback'},
  {GOOGLE_DRIVE_REDIRECT_URI:'https://api.example.test/auth/google-drive/callback?x=1'},{GOOGLE_DRIVE_REDIRECT_URI:'not a url'}])
  assert.equal(googleDriveConfigV2({...env,...change}),null,JSON.stringify(change));
});

test('T165 desktop: through the API a Desktop token is checked before any account route',{timeout:10000},async()=>{
 const queries=[],originalQuery=apiPool.query;
 let live=true;
 apiPool.query=async(text,args=[])=>{
  const sql=String(text);queries.push(sql);
  if(sql.includes('WITH live AS'))return {rowCount:live?1:0,rows:live?[{user_id:42}]:[]};
  if(sql.includes('FROM account_users u WHERE u.id=$1'))
   return {rowCount:1,rows:[{id:args[0],email:'owner@example.test',name:'Owner',picture:null,username:'owner',has_avatar:false,avatar_updated_at:null,web_beta:false}]};
  return {rows:[],rowCount:0};
 };
 try{
  await new Promise((resolve,reject)=>{apiServer.once('error',reject);apiServer.listen(0,'127.0.0.1',resolve)});
  const base='http://127.0.0.1:'+apiServer.address().port;
  const send=(path,token,{method='GET',headers={}}={})=>fetch(base+path,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),...headers}});
  const read=async response=>[response.status,await response.json()];
  const FORBIDDEN={error:'1CE Desktop cannot use this route.',code:'desktop_route_forbidden'};
  const EXPIRED={error:'Desktop session expired. Sign in again.',code:'desktop_session_expired'};

  // A live access token acts as its account on the Desktop routes.
  const me=await send('/auth/me',ACCESS);
  assert.equal(me.status,200);
  assert.equal((await me.json()).user.id,42);
  assert.ok(!queries.some(q=>q.includes('account_sessions')),'the session cookie is not read');
  // Everything else is refused before its handler runs.
  for(const [method,path] of [['GET','/api/account/api-keys'],['GET','/api/account/desktop-sessions'],['POST','/auth/logout'],['GET','/api/admin/users']]){
   queries.length=0;
   assert.deepEqual(await read(await send(path,ACCESS,{method})),[403,FORBIDDEN],path);
   assert.deepEqual(queries.map(q=>q.includes('WITH live AS')),[true],'only the token lookup ran: '+path);
  }
  // A browser never sends one: refused with a cookie or the web Origin, before any lookup.
  queries.length=0;
  assert.deepEqual(await read(await send('/auth/me',ACCESS,{headers:{Cookie:'onece_v2_session='+'a'.repeat(64)}})),[403,FORBIDDEN]);
  assert.deepEqual(await read(await send('/auth/me',ACCESS,{headers:{Origin:process.env.WEB_ORIGIN||'http://localhost:5173'}})),[403,FORBIDDEN]);
  assert.equal(queries.length,0);
  // A malformed token is never looked up; an unknown or ended one is expired.
  assert.deepEqual(await read(await send('/auth/me','dsk_a_nope')),[401,EXPIRED]);
  assert.equal(queries.length,0);
  live=false;
  assert.deepEqual(await read(await send('/api/library/files/items',ACCESS)),[401,EXPIRED]);
  assert.deepEqual(await read(await send('/api/desktop/google-drive/status',ACCESS)),[401,EXPIRED]);
  live=true;
  // Google Drive answers the Desktop only.
  assert.deepEqual(await read(await send('/api/desktop/google-drive/files')),[401,EXPIRED]);
  assert.deepEqual(await read(await send('/api/desktop/google-drive/files',null,{headers:{Cookie:'onece_v2_session='+'a'.repeat(64)}})),[403,FORBIDDEN]);
  // A desktop upload token is not a Desktop session token: the request goes on as before.
  queries.length=0;
  assert.deepEqual(await read(await send('/auth/me','b'.repeat(43))),[401,{error:'Not authenticated'}]);
  assert.ok(!queries.some(q=>q.includes('WITH live AS')));
  // The token routes refuse browsers.
  const token=await fetch(base+'/auth/desktop/token',{method:'POST',headers:{'Content-Type':'application/json',Cookie:'theme=dark'},body:'{}'});
  assert.deepEqual(await read(token),[403,{error:'Origin not allowed',code:'desktop_route_forbidden'}]);
  assert.equal((await fetch(base+'/auth/desktop/refresh')).status,405);
 }finally{
  apiPool.query=originalQuery;
  if(apiServer.listening)await new Promise(resolve=>apiServer.close(resolve));
  await apiPool.end();
 }
});
