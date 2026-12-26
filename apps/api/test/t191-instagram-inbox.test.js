// T191: the account's Instagram DMs, read only, for the Pitch tab. Meta is simulated.
import test from 'node:test';
import assert from 'node:assert/strict';
import {handleInstagramInbox,instagramMessagesAllowed} from '../dist/instagram-inbox.js';
import {beginInstagramConnection,startInstagramConnection,finishInstagramConnection} from '../dist/instagram-connection.js';
import {handlePublishing} from '../dist/publishing-api.js';
import {desktopRouteAllowedV2} from '../dist/desktop-login.js';
import {apiKeyRefusalV2} from '../dist/api-keys.js';
import {sealPublishing} from '../dist/publishing-secrets.js';

const config={appId:'123456',appSecret:'fixture-meta-secret',redirectUri:'https://api.invalid/auth/instagram/callback',
 webOrigin:'https://1ce.lol',encryptionSecret:'fixture-existing-publishing-master-key'};
const TOKEN='long-token-fixture',ROOT='/api/instagram/inbox/';
const connected={generation:'8f3e3a52-0000-4000-8000-000000000001',username:'Producer.Fixture',instagram_user_id:'17841405309211844',
 messages_granted:true,live:true,expires_at:new Date(Date.now()+50*86400000).toISOString(),
 access_cipher:sealPublishing(TOKEN,'instagram-access:42',config.encryptionSecret)};

async function call(path,{row=connected,reply={data:[]},status=200,accounts='42',user={id:42},method='GET',hits=1,cfg=config,raw,fail}={}){
 const sql=[],urls=[],res={headers:{},writeHead(s,h){this.status=s;Object.assign(this.headers,h)},setHeader(k,v){this.headers[k]=v},end(b){this.body=b?JSON.parse(String(b)):null}};
 const db={async query(q,args){sql.push({q,args});
  if(q.includes('v2_api_rate_limits'))return{rowCount:1,rows:[{hits}]};
  return row?{rowCount:1,rows:[row]}:{rowCount:0,rows:[]};}};
 const http=async(url,init)=>{urls.push(new URL(String(url)));assert.equal(init.headers.Authorization,'Bearer '+TOKEN);
  if(fail)throw Error('network');return new Response(raw??JSON.stringify(reply),{status});};
 const url=ROOT+path;
 const handled=await handleInstagramInbox({method,url,headers:{}},res,url.split('?')[0],db,async()=>user,{config:cfg,accounts,http});
 return {handled,res,sql,urls};
}
const me={id:'17841405309211844',username:'producer.fixture'},artist={id:'5551',username:'artist.fixture'};

test('only listed 1CE accounts may read DMs',async()=>{
 assert.equal(instagramMessagesAllowed(42,''),false);assert.equal(instagramMessagesAllowed(4,'42'),false);
 assert.equal(instagramMessagesAllowed(42,' 7, 42 '),true);assert.equal(instagramMessagesAllowed(9,'all'),true);
 const off=await call('conversations',{accounts:'7'});
 assert.equal(off.res.status,403);assert.equal(off.res.body.error,'instagram_messages_unavailable');assert.equal(off.urls.length,0);
 assert.deepEqual((await call('status',{accounts:'7'})).res.body,{available:false,connected:false,username:null,messagesGranted:false,expired:false});
});
test('status tells apart no connection, an expired one, no permission and ready, without calling Meta',async()=>{
 const s=async row=>{const r=await call('status',{row});assert.equal(r.urls.length,0);return r.res.body};
 assert.deepEqual(await s(null),{available:true,connected:false,username:null,messagesGranted:false,expired:false});
 assert.deepEqual(await s({...connected,live:false}),{available:true,connected:false,username:null,messagesGranted:false,expired:true});
 assert.deepEqual(await s({...connected,messages_granted:false}),{available:true,connected:true,username:'Producer.Fixture',messagesGranted:false,expired:false});
 assert.deepEqual(await s(connected),{available:true,connected:true,username:'Producer.Fixture',messagesGranted:true,expired:false});
});
test('sign-in, method, id, cursor and connection problems stop before Meta',async()=>{
 for(const [path,options,status,error] of [
  ['conversations',{user:null},401,'not_authenticated'],['conversations',{method:'POST'},405,'method_not_allowed'],
  ['conversations/a%2Fb',{},404,'not_found'],['other',{},404,'not_found'],['conversations?after=a%26b',{},400,'invalid_cursor'],
  ['conversations',{row:null},409,'instagram_not_connected'],['conversations',{row:{...connected,live:false}},409,'instagram_reconnect_required'],
  ['conversations',{row:{...connected,messages_granted:false}},409,'instagram_messages_permission_required'],
  ['conversations',{hits:61},429,'instagram_rate_limited'],['conversations',{cfg:null},403,'instagram_messages_unavailable']]){
  const r=await call(path,options);assert.equal(r.res.status,status,path+' '+error);assert.equal(r.res.body.error,error);assert.equal(r.urls.length,0);
 }
});
test('the list names the other person, the last message and a cursor, never the token',async()=>{
 const r=await call('conversations?after=QVFI',{reply:{data:[
  {id:'aWdfZAG06',updated_time:'2026-12-24T19:11:07+0000',participants:{data:[me,artist]},
   messages:{data:[{id:'m1',created_time:'2026-12-24T19:11:07+0000',from:artist,message:'send more'}]}},
  {id:'aWdfZAG07',updated_time:1798139467,participants:{data:[me]}}],
  paging:{cursors:{after:'NEXT_1'},next:'https://graph.instagram.com/x?access_token='+TOKEN}}});
 assert.equal(r.res.status,200);assert.equal(r.res.headers['Cache-Control'],'private, no-store');
 assert.equal(r.res.body.next,'NEXT_1');
 assert.deepEqual(r.res.body.conversations[0],{id:'aWdfZAG06',updatedAt:'2026-12-24T19:11:07.000Z',participant:artist,
  last:{id:'m1',at:'2026-12-24T19:11:07.000Z',mine:false,text:'send more',attachments:[],unsupported:false}});
 assert.deepEqual(r.res.body.conversations[1],{id:'aWdfZAG07',updatedAt:new Date(1798139467000).toISOString(),participant:null,last:null});
 assert.equal(r.urls[0].origin+r.urls[0].pathname,'https://graph.instagram.com/v27.0/me/conversations');
 assert.equal(r.urls[0].searchParams.get('platform'),'instagram');assert.equal(r.urls[0].searchParams.get('after'),'QVFI');
 assert.equal(r.urls[0].searchParams.has('access_token'),false);assert.doesNotMatch(JSON.stringify(r.res),/long-token/);
 assert.equal((await call('conversations',{reply:{data:[],paging:{cursors:{after:'LAST'}}}})).res.body.next,null);
});
test('a conversation comes oldest first, keeps long ids and links only Meta media',async()=>{
 const r=await call('conversations/aWdfZAG06==',{raw:`{"id":"aWdfZAG06==","updated_time":"2026-12-24T19:11:07+0000",
  "participants":{"data":[{"id":17841405309211844,"username":"producer.fixture"},{"id":28621378697485455,"username":"artist.fixture"}]},
  "messages":{"data":[
   {"id":"m2","created_time":"2026-12-24T19:11:07+0000","from":{"id":"17841405309211844","username":"renamed"},"message":"here"},
   {"id":"m1","created_time":"2026-12-24T18:00:00+0000","from":{"id":28621378697485455,"username":"artist.fixture"},"message":"",
    "attachments":{"data":[{"image_data":{"url":"https://scontent.cdninstagram.com/a.jpg"}},{"video_data":{"url":"https://evil.example/cdninstagram.com"}},
     {"file_url":"javascript:alert(1)"}]},"shares":{"data":[{"link":"https://lookaside.fbsbx.com/r"}]},"story":{"link":"https://x.fbcdn.net/s","id":"1"}},
   {"id":"m0","created_time":"2026-12-24T17:00:00+0000","from":{"id":"28621378697485455"},"is_unsupported":true}]}}`});
 assert.equal(r.res.status,200);
 assert.deepEqual(r.res.body.participant,{id:'28621378697485455',username:'artist.fixture'});
 assert.deepEqual(r.res.body.messages.map(m=>[m.id,m.mine,m.unsupported]),[['m0',false,true],['m1',false,false],['m2',true,false]]);
 assert.deepEqual(r.res.body.messages[1].attachments,[{kind:'image',url:'https://scontent.cdninstagram.com/a.jpg'},{kind:'video',url:null},
  {kind:'file',url:null},{kind:'share',url:'https://lookaside.fbsbx.com/r'},{kind:'story',url:'https://x.fbcdn.net/s'}]);
});
test('T194: a profile photo is only a Meta link, and a person Meta hides has none',async()=>{
 const ok=await call('people/28621378697485455',{reply:{profile_pic:'https://scontent.cdninstagram.com/p.jpg?oe=1',id:'28621378697485455'}});
 assert.equal(ok.res.status,200);assert.deepEqual(ok.res.body,{id:'28621378697485455',photo:'https://scontent.cdninstagram.com/p.jpg?oe=1'});
 assert.equal(ok.urls[0].pathname,'/v27.0/28621378697485455');assert.equal(ok.urls[0].searchParams.get('fields'),'profile_pic');
 for(const options of [{reply:{id:'5551'}},{reply:{profile_pic:'https://evil.example/p.jpg'}},
  {status:403,reply:{error:{code:230}}},{status:400,reply:{error:{code:100}}}]){
  const r=await call('people/5551',options);assert.equal(r.res.status,200);assert.deepEqual(r.res.body,{id:'5551',photo:null});
 }
 assert.equal((await call('people/5551',{status:400,reply:{error:{code:190}}})).res.body.error,'instagram_reconnect_required');
 assert.equal((await call('people/5551',{status:403,reply:{error:{code:10}}})).res.body.error,'instagram_messages_permission_required');
 assert.equal((await call('conversations/abc',{status:403,reply:{error:{code:230}}})).res.status,409);
 assert.equal((await call('people/5551',{hits:61})).res.status,429);
 for(const bad of ['people/me','people/5551%2Fx','people/'])assert.equal((await call(bad)).res.status,404,bad);
});
test('Meta errors become fixed codes and nothing private is logged or stored',async t=>{
 const logs=[];t.mock.method(console,'warn',(...a)=>logs.push(a));
 for(const [status,code,expected,error] of [[400,190,409,'instagram_reconnect_required'],[403,10,409,'instagram_messages_permission_required'],
  [400,613,429,'instagram_rate_limited'],[400,100,404,'instagram_conversation_not_found'],[500,2,502,'instagram_unavailable']]){
  const r=await call('conversations/abc',{status,reply:{error:{code,message:'private text '+TOKEN}}});
  assert.equal(r.res.status,expected);assert.deepEqual(r.res.body,{error});
  assert.ok(r.sql.every(s=>/^SELECT|v2_api_rate_limits/.test(s.q.trim())));
 }
 assert.equal((await call('conversations',{status:400,reply:{error:{code:100}}})).res.status,502);
 assert.equal((await call('conversations',{raw:'<html>'})).res.status,502);
 assert.equal((await call('conversations',{fail:true})).res.status,502);
 assert.doesNotMatch(JSON.stringify(logs),/private text|long-token/);
});
test('Desktop may only read the inbox and connect; API keys may not reach it',()=>{
 assert.equal(desktopRouteAllowedV2('GET',ROOT+'conversations'),true);
 for(const [m,p] of [['POST',ROOT+'conversations'],['GET','/api/instagram/meta-compliance'],['POST','/api/publishing/instagram/connect']])
  assert.equal(desktopRouteAllowedV2(m,p),false,m+p);
 assert.equal(desktopRouteAllowedV2('POST','/api/desktop/instagram/connect'),true);
 assert.equal(desktopRouteAllowedV2('GET','/api/desktop/instagram/connect'),false);
 assert.ok(apiKeyRefusalV2('GET',ROOT+'conversations','read_write'));
 assert.ok(apiKeyRefusalV2('POST','/api/desktop/instagram/connect','read_write'));
});

function oauthDb({granted=false,requested=false}={}){
 const sql=[];
 const query=async(q,args)=>{sql.push({q,args});
  if(q.startsWith('SELECT 1 FROM v2_instagram_data_deletions'))return{rowCount:0,rows:[]};
  if(q.startsWith('SELECT messages_granted'))return{rowCount:1,rows:[{messages_granted:granted}]};
  return{rowCount:1,rows:[{user_id:42,messages_requested:requested}]};};
 return {sql,query,connect:async()=>({query,release(){}})};
}
test('the DM permission is asked only when requested, and kept on a later reconnect',async()=>{
 for(const [granted,messages,expected] of [[false,false,false],[false,true,true],[true,false,true]]){
  const db=oauthDb({granted});await beginInstagramConnection(db,42,config,messages);
  assert.equal(db.sql.find(s=>s.q.startsWith('INSERT INTO v2_instagram_oauth')).args[2],expected);
 }
 for(const requested of [false,true]){
  const {url}=await startInstagramConnection(oauthDb({requested}),42,'igpub_'+'a'.repeat(43),config);
  assert.equal(new URL(url).searchParams.get('scope').split(',').includes('instagram_business_manage_messages'),requested);
 }
});
test('what Meta granted is saved, not what was asked',async()=>{
 for(const [permissions,expected] of [['instagram_business_basic,instagram_business_manage_messages',true],
  [['instagram_business_manage_messages'],true],['instagram_business_basic',false],[undefined,false]]){
  const db=oauthDb({requested:true}),res={writeHead(s,h){this.headers=h},end(){}};
  const http=async url=>String(url).startsWith('https://api.instagram.com/')?Response.json({data:[{access_token:'short',user_id:'123456789',permissions}]})
   :String(url).includes('/access_token')?Response.json({access_token:'long',expires_in:5184000}):Response.json({id:'123456789',username:'fixture'});
  await finishInstagramConnection({headers:{cookie:'onece_v2_instagram_state='+'b'.repeat(43)}},res,
   new URL(config.redirectUri+'?state=igpub_'+'a'.repeat(43)+'&code=c'),db,config,42,http);
  assert.match(res.headers.Location,/instagram-connected$/);
  assert.equal(db.sql.find(s=>s.q.includes('INSERT INTO v2_instagram_connections')).args[7],expected);
 }
});
test('connect refuses the DM permission for an account that is not listed',async()=>{
 const before=process.env.INSTAGRAM_MESSAGES_ACCOUNTS;
 try{
  for(const [accounts,status] of [['7',403],['42',200]]){
   process.env.INSTAGRAM_MESSAGES_ACCOUNTS=accounts;
   const res={writeHead(s){this.status=s},setHeader(){},end(b){this.body=String(b)}};
   const req=Object.assign((await import('node:stream')).Readable.from([Buffer.from('{"messages":true}')]),{method:'POST',url:'/api/publishing/instagram/connect',headers:{origin:config.webOrigin}});
   await handlePublishing(req,res,req.url,oauthDb(),async()=>({id:42}),{config:null,instagram:config,tiktok:null,metaInstagram:null});
   assert.equal(res.status,status,res.body);
  }
 }finally{if(before===undefined)delete process.env.INSTAGRAM_MESSAGES_ACCOUNTS;else process.env.INSTAGRAM_MESSAGES_ACCOUNTS=before;}
});
