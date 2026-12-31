import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {API_KEYS_PER_ACCOUNT_V2,apiKeyOfRequestV2,apiKeyRefusalV2,handleApiKeysV2,hashApiKeyV2,newApiKeyV2} from '../dist/api-keys.js';
import {apiServer,apiPool} from '../dist/server.js';

const sha=text=>createHash('sha256').update(text).digest('hex');
const bearer=token=>({headers:{authorization:'Bearer '+token}});
const ROUTE_REFUSED='API keys cannot use this route. Use the 1CE app.';

test('T163 keys: only a well-formed 1ce_ bearer token is read as a key',()=>{
 const key=newApiKeyV2();
 assert.match(key,/^1ce_[a-f0-9]{64}$/);
 assert.notEqual(newApiKeyV2(),key);
 assert.equal(hashApiKeyV2(key),sha(key));
 assert.equal(apiKeyOfRequestV2(bearer(key)),key);
 assert.equal(apiKeyOfRequestV2({headers:{authorization:'bearer  '+key+' '}}),key);
 for(const token of ['1ce_','1ce_'+'a'.repeat(63),'1ce_'+'a'.repeat(65),'1ce_'+'A'.repeat(64),'1ce_'+'g'.repeat(64),'1ce_not-a-key'])
  assert.equal(apiKeyOfRequestV2(bearer(token)),'invalid',token);
 // Desktop upload tokens (43 base64url characters) keep their own path, even one that starts with 1ce_.
 for(const token of ['b'.repeat(43),'1ce_'+'a'.repeat(39)])assert.equal(apiKeyOfRequestV2(bearer(token)),null,token);
 for(const headers of [{},{cookie:'onece_v2_session='+'a'.repeat(64)},{authorization:'Basic '+key},{authorization:key}])
  assert.equal(apiKeyOfRequestV2({headers}),null);
});

test('T163 keys: a key reaches only the account routes, and a read-only key only reads',()=>{
 for(const scope of ['read','read_write']){
  for(const path of ['/auth/me','/auth/me/avatar','/api/library','/api/library/files/items','/api/library/folders/x','/api/sharing/x','/api/notifications','/api/activity','/api/collab/x','/api/world/x','/api/public/shared/x','/api/theme','/api/invites/me','/api/publishing/status'])
   assert.equal(apiKeyRefusalV2('GET',path,scope),null,path);
  for(const path of ['/auth/login','/auth/logout','/auth/google','/auth/google/callback','/auth/desktop-upload/token','/auth/meow','/api/admin/users','/api/account/api-keys','/api/account/api-keys/1','/api/publishing/jobs','/api/instagram/connect','/api/tiktok/connect','/api/libraryx','/api/theme/x','/api/invites'])
   assert.equal(apiKeyRefusalV2('GET',path,scope),ROUTE_REFUSED,path);
 }
 assert.equal(apiKeyRefusalV2('HEAD','/api/library/files/items','read'),null);
 for(const method of ['POST','PATCH','PUT','DELETE']){
  assert.equal(apiKeyRefusalV2(method,'/api/library/folders','read'),'This API key is read-only.');
  assert.equal(apiKeyRefusalV2(method,'/api/library/folders','read_write'),null);
 }
});

function request(method,{body=null,headers={}}={}){
 const text=body===null?'':JSON.stringify(body);
 const req=Readable.from(text?[Buffer.from(text)]:[]);
 req.method=method;
 req.headers={...(text?{'content-type':'application/json','content-length':String(Buffer.byteLength(text))}:{}),...headers};
 return req;
}
function response(){
 const result={status:0,headers:{},chunks:[]};
 result.writeHead=(status,headers={})=>{result.status=status;result.headers=headers;};
 result.setHeader=(name,value)=>{result.headers[name]=value;};
 result.write=chunk=>result.chunks.push(Buffer.from(chunk));
 result.end=chunk=>{if(chunk)result.chunks.push(Buffer.from(chunk));};
 result.json=()=>JSON.parse(Buffer.concat(result.chunks).toString('utf8'));
 return result;
}
function fakeKeys({hits=1}={}){
 const state={keys:[],queries:[],hits};
 let nextId=1;
 const pool={async query(sql,args=[]){
  state.queries.push(sql);
  if(sql.includes('INSERT INTO v2_api_rate_limits'))return {rowCount:1,rows:[{hits:state.hits}]};
  if(sql.includes('INSERT INTO account_api_keys')){
   const [userId,name,scope,tokenHash,hint,limit]=args;
   if(state.keys.filter(k=>k.user_id===userId).length>=limit)return {rowCount:0,rows:[]};
   const row={id:nextId++,user_id:userId,name,scope,token_hash:tokenHash,token_hint:hint,created_at:'2026-12-14T10:00:00.000Z',last_used_at:null};
   state.keys.push(row);return {rowCount:1,rows:[row]};
  }
  if(sql.includes('FROM account_api_keys WHERE user_id=$1 ORDER BY')){
   const rows=state.keys.filter(k=>k.user_id===args[0]).reverse();
   return {rowCount:rows.length,rows};
  }
  if(sql.startsWith('DELETE FROM account_api_keys')){
   const index=state.keys.findIndex(k=>String(k.id)===args[0]&&k.user_id===args[1]);
   if(index<0)return {rowCount:0,rows:[]};
   state.keys.splice(index,1);return {rowCount:1,rows:[]};
  }
  if(sql==='BEGIN'||sql==='COMMIT'||sql==='ROLLBACK'||sql.startsWith('SELECT pg_advisory_xact_lock('))return {rowCount:0,rows:[]};
  throw Error('Unexpected query: '+sql);
 },async connect(){return {query:pool.query,release(){state.released=(state.released||0)+1;}};}};
 return {state,pool};
}
async function call(pool,method,path,{body=null,headers={},user={id:42}}={}){
 const res=response();
 const handled=await handleApiKeysV2(request(method,{body,headers}),res,path,pool,async()=>user);
 return {handled,status:res.status,body:res.chunks.length?res.json():null};
}
const KEYS='/api/account/api-keys';

test('T163 keys: Settings lists keys, shows a new key once and deletes keys',async()=>{
 const {state,pool}=fakeKeys();
 for(const path of ['/api/account','/api/account/api-keysx','/api/account/api-keys/1/x'])
  assert.equal((await call(pool,'GET',path)).handled,false,path);
 assert.equal((await call(pool,'GET',KEYS,{user:null})).status,401);
 // A request that carries a key (or any token) cannot manage keys.
 let out=await call(pool,'POST',KEYS,{headers:{authorization:'Bearer '+newApiKeyV2()},body:{name:'x',scope:'read'}});
 assert.deepEqual([out.status,out.body],[403,{error:'API keys are managed in the 1CE app.'}]);
 assert.equal(state.queries.length,0);

 for(const name of ['','   ','x'.repeat(61),'bad\u0007name',42,null]){
  out=await call(pool,'POST',KEYS,{body:{name,scope:'read'}});
  assert.deepEqual([out.status,out.body],[400,{error:'Give the key a name of up to 60 characters.'}],String(name));
 }
 for(const scope of [undefined,'write','admin','READ']){
  out=await call(pool,'POST',KEYS,{body:{name:'Script',scope}});
  assert.deepEqual([out.status,out.body],[400,{error:'Choose Read only or Read & write.'}],String(scope));
 }
 assert.equal(state.keys.length,0);

 out=await call(pool,'POST',KEYS,{body:{name:'  My \t script ',scope:'read'}});
 assert.equal(out.status,201);
 const key=out.body.key;
 assert.match(key,/^1ce_[a-f0-9]{64}$/);
 const listed={id:1,name:'My script',scope:'read',hint:key.slice(-4),createdAt:'2026-12-14T10:00:00.000Z',lastUsedAt:null};
 assert.deepEqual(out.body.apiKey,listed);
 assert.equal(state.keys[0].token_hash,sha(key),'only the hash is stored');
 assert.ok(!JSON.stringify(state.keys).includes(key));
 // T228: count and insert happen one request at a time per account.
 const steps=state.queries.map(sql=>/^(BEGIN|COMMIT|SELECT pg_advisory_xact_lock|INSERT INTO account_api_keys)/.exec(sql)?.[1]).filter(Boolean);
 assert.deepEqual(steps,['BEGIN','SELECT pg_advisory_xact_lock','INSERT INTO account_api_keys','COMMIT']);
 assert.equal(state.released,1);

 out=await call(pool,'GET',KEYS);
 assert.deepEqual([out.status,out.body],[200,{keys:[listed],limit:API_KEYS_PER_ACCOUNT_V2}]);
 assert.ok(!JSON.stringify(out.body).includes(key.slice(4,-4)),'the list never sends the key again');

 for(let i=2;i<=API_KEYS_PER_ACCOUNT_V2;i++)
  assert.equal((await call(pool,'POST',KEYS,{body:{name:'Key '+i,scope:'read_write'}})).status,201);
 out=await call(pool,'POST',KEYS,{body:{name:'One more',scope:'read'}});
 assert.deepEqual([out.status,out.body],[409,{error:'You can have up to 10 API keys. Delete one first.'}]);
 assert.equal((await call(pool,'POST',KEYS,{body:{name:'Other account',scope:'read'},user:{id:7}})).status,201,'the limit is per account');

 assert.equal((await call(pool,'DELETE',KEYS+'/1',{user:{id:7}})).status,404,'another account cannot delete it');
 assert.deepEqual(await call(pool,'DELETE',KEYS+'/1'),{handled:true,status:200,body:{ok:true}});
 assert.equal((await call(pool,'DELETE',KEYS+'/1')).status,404);
 assert.ok(!state.keys.some(k=>k.id===1));
 const before=state.queries.length;
 for(const id of ['0','abc','1.5','01','12345678901234567'])
  assert.equal((await call(pool,'DELETE',KEYS+'/'+id)).status,404,id);
 assert.equal(state.queries.length,before,'bad ids never reach the database');
 assert.equal((await call(pool,'PUT',KEYS)).status,405);
 assert.equal((await call(pool,'GET',KEYS+'/2')).status,405);
});

test('T163 keys: creating keys is rate limited per account',async()=>{
 const {state,pool}=fakeKeys({hits:21});
 const out=await call(pool,'POST',KEYS,{body:{name:'Script',scope:'read'}});
 assert.deepEqual([out.status,out.body],[429,{error:'Too many new keys. Try again in an hour.'}]);
 assert.equal(state.keys.length,0);
});

test('T163 keys: through the API a key acts as its account, within its access',{timeout:10000},async()=>{
 const readKey='1ce_'+'a1'.repeat(32),writeKey='1ce_'+'b2'.repeat(32);
 const keys=new Map([[sha(readKey),{id:7,user_id:42,scope:'read'}],[sha(writeKey),{id:8,user_id:42,scope:'read_write'}]]);
 const queries=[],originalQuery=apiPool.query;
 let keyHits=1;
 apiPool.query=async(text,args=[])=>{
  const sql=String(text);queries.push(sql);
  if(sql.includes('WITH found AS')){const row=keys.get(args[0]);return {rowCount:row?1:0,rows:row?[row]:[]};}
  if(sql.includes('INSERT INTO v2_api_rate_limits'))return {rowCount:1,rows:[{hits:args[0]==='api-key'?keyHits:1}]};
  if(sql.includes('FROM account_users u WHERE u.id=$1'))
   return {rowCount:1,rows:[{id:args[0],email:'owner@example.test',name:'Key owner',picture:null,username:'keyowner',has_avatar:false,avatar_updated_at:null,web_beta:true}]};
  if(sql.startsWith('UPDATE account_users SET theme='))return {rowCount:args[1]===42?1:0,rows:[]};
  return {rows:[],rowCount:0};
 };
 try{
  await new Promise((resolve,reject)=>{apiServer.once('error',reject);apiServer.listen(0,'127.0.0.1',resolve)});
  const base='http://127.0.0.1:'+apiServer.address().port;
  const send=(path,token,{method='GET',headers={},body}={})=>fetch(base+path,{method,body,headers:{...(token?{Authorization:'Bearer '+token}:{}),...headers}});
  const theme=token=>send('/api/theme',token,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({theme:'gold'})});

  // A key reads as its account; a session cookie next to it is not looked at.
  let out=await send('/auth/me',readKey,{headers:{Cookie:'onece_v2_session='+'a'.repeat(64)}});
  assert.equal(out.status,200);
  assert.equal((await out.json()).user.id,42);
  assert.ok(!queries.some(q=>q.includes('account_sessions')));
  // The library treats a key as the signed-in app, not as the desktop uploader.
  assert.notEqual((await send('/api/library/files/items',readKey)).status,401);
  assert.equal((await send('/api/library/files/items','b'.repeat(43))).status,401,'a desktop token still cannot read the library');

  // A read-only key cannot write; a read & write key writes as its account.
  out=await theme(readKey);
  assert.deepEqual([out.status,await out.json()],[403,{error:'This API key is read-only.'}]);
  out=await theme(writeKey);
  assert.deepEqual([out.status,await out.json()],[200,{theme:'gold'}]);

  // Sign-in, sign-out, admin, desktop upload, publishing and key management stay in the app.
  for(const [method,path] of [['POST','/auth/logout'],['POST','/auth/login'],['GET','/api/account/api-keys'],['POST','/api/account/api-keys'],['GET','/api/admin/users'],['POST','/auth/desktop-upload/token']]){
   queries.length=0;
   out=await send(path,writeKey,{method});
   assert.deepEqual([out.status,await out.json()],[403,{error:ROUTE_REFUSED}],path);
   assert.ok(!queries.some(q=>/account_sessions|INSERT INTO account_api_keys/.test(q)),path);
  }

  // Unknown (or deleted) and malformed keys are refused; a malformed one is never looked up.
  queries.length=0;
  out=await send('/auth/me','1ce_'+'c'.repeat(64));
  assert.deepEqual([out.status,await out.json()],[401,{error:'Invalid API key'}]);
  out=await send('/auth/me','1ce_not-a-key');
  assert.deepEqual([out.status,await out.json()],[401,{error:'Invalid API key'}]);
  assert.equal(queries.length,1);

  // 300 requests a minute per key.
  keyHits=301;
  out=await send('/auth/me',readKey);
  assert.equal(out.status,429);
  assert.equal(out.headers.get('retry-after'),'60');
  keyHits=1;

  // A desktop upload token is not a key: the request goes on as before.
  queries.length=0;
  out=await send('/auth/me','b'.repeat(43));
  assert.deepEqual([out.status,await out.json()],[401,{error:'Not authenticated'}]);
  assert.ok(!queries.some(q=>q.includes('WITH found AS')));

  // A browser on another site cannot use a key either.
  assert.equal((await send('/auth/me',readKey,{headers:{Origin:'https://evil.example'}})).status,403);
 }finally{
  apiPool.query=originalQuery;
  if(apiServer.listening)await new Promise(resolve=>apiServer.close(resolve));
  await apiPool.end();
 }
});
