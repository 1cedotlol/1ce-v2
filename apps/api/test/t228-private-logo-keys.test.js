// T228: the private logo route, and the switch of the stored credentials to
// PUBLISH_TOKEN_KEY. The logo here is a made-up square, never the artist's.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {forgetPrivateLogoV2,handlePrivateLogoV2,PRIVATE_LOGO_KEY_V2,privateLogoV2} from '../dist/private-logo.js';
import {olderSecretsV2,openPublishing,openWithV2,publishingConfig,sealPublishing} from '../dist/publishing-secrets.js';
import {sealAgainV2,startSealAgainV2} from '../dist/publishing-rekey.js';
import {deleteOldGoogleLoginsV2,knownBrowserCookieV2,knownBrowserV2} from '../dist/login-guard.js';

const originalError=console.error;
let logs=[];
test.beforeEach(()=>{logs=[];console.error=(...parts)=>{logs.push(parts.join(' '));};forgetPrivateLogoV2();});
test.after(()=>{console.error=originalError;});

// ---------- 5) The private logo ----------
const square={units:100,shapes:[{rings:[[0,0,10,0,10,10,0,10]],tris:[0,1,2,0,2,3]},{rings:[[0,0,4,0,2,4],[1,1,2,1,2,2]],tris:[0,1,5]}],repeat:{shape:1,scale:.5,x:-3,y:2.5}};
const ROUTE='/api/private-templates/piropo-logo';
function store(content=JSON.stringify(square)){
 const reads=[];
 return {reads,factory:()=>({bucket:'unit',s3:{async send(command){
  reads.push(command.input);
  if(content instanceof Error)throw content;
  const body=Buffer.from(content);
  return {Body:Readable.from([body.subarray(0,7),body.subarray(7)])};
 }}})};
}
async function get(storage,{user={id:42},method='GET',path=ROUTE,headers={}}={}){
 const req=Object.assign(Readable.from([]),{method,headers}),chunks=[];
 const res={status:0,headers:{},writeHead(status,headers={}){this.status=status;this.headers=headers;},setHeader(name,value){this.headers[name]=value;},end(part){if(part)chunks.push(Buffer.from(part));}};
 const handled=await handlePrivateLogoV2(req,res,path,async()=>user,storage);
 return {handled,status:res.status,headers:res.headers,text:Buffer.concat(chunks).toString('utf8')};
}
async function withEnv(values,run){
 const before=Object.fromEntries(Object.keys(values).map(name=>[name,process.env[name]]));
 const set=entries=>{for(const [name,value] of Object.entries(entries))if(value===undefined)delete process.env[name];else process.env[name]=value;};
 set(values);
 try{return await run();}finally{set(before);}
}

test('the logo goes only to an account of PIROPO_USER_IDS, with a private cache',()=>withEnv({PIROPO_USER_IDS:' 42 , 43',ADMIN_USER_IDS:'9'},async()=>{
 const {reads,factory}=store();
 assert.equal((await get(factory,{path:ROUTE+'/x'})).handled,false);
 assert.equal((await get(factory,{method:'POST'})).status,405);
 const out=await get(factory,{user:null});
 assert.deepEqual([out.status,JSON.parse(out.text)],[401,{error:'Authentication required'}]);
 // Another account, an admin and look-alike ids: refused before the storage is read.
 for(const id of [7,9,4,2,420]){
  const refused=await get(factory,{user:{id}});
  assert.deepEqual([refused.status,JSON.parse(refused.text)],[403,{error:'This template is not available for your account'}],String(id));
 }
 assert.equal(reads.length,0);
 const good=await get(factory);
 assert.equal(good.status,200);
 assert.deepEqual(JSON.parse(good.text),square);
 assert.equal(good.headers['Cache-Control'],'private, no-cache');
 assert.match(good.headers['Content-Type'],/^application\/json/);
 assert.deepEqual(reads,[{Bucket:'unit',Key:PRIVATE_LOGO_KEY_V2}]);
 // The same copy answers the next request; the browser's copy is confirmed, but only to who may use it.
 for(const tag of [good.headers.ETag,'W/'+good.headers.ETag,'"other", '+good.headers.ETag]){
  const again=await get(factory,{user:{id:'43'},headers:{'if-none-match':tag}});
  assert.deepEqual([again.status,again.text],[304,''],tag);
 }
 assert.equal((await get(factory,{user:{id:7},headers:{'if-none-match':good.headers.ETag}})).status,403);
 assert.equal((await get(factory,{headers:{'if-none-match':'"other"'}})).status,200);
 assert.equal(reads.length,1);
}));

test('without the variable nobody gets the logo',()=>withEnv({PIROPO_USER_IDS:undefined},async()=>{
 const {reads,factory}=store();
 assert.equal((await get(factory)).status,403);
 assert.equal(reads.length,0);
}));

test('a missing, broken or huge logo file answers "try again" and is not kept',()=>withEnv({PIROPO_USER_IDS:'42'},async()=>{
 const cases=[Object.assign(Error('secret detail'),{name:'NoSuchKey'}),'{not json','{}',JSON.stringify({...square,padding:'x'.repeat(600*1024)})];
 for(const content of cases){
  const out=await get(store(content).factory);
  assert.deepEqual([out.status,JSON.parse(out.text),out.headers['Retry-After']],[503,{error:'This template is unavailable. Please try again.'},'60']);
 }
 assert.equal((await get(()=>null)).status,503,'storage not configured');
 assert.equal(logs.length,cases.length+1);
 assert.ok(!logs.join().includes('secret detail'));
 assert.equal((await get(store().factory)).status,200,'it works again at once');
}));

test('the logo file holds outlines and nothing else',()=>{
 assert.deepEqual(privateLogoV2({...square,note:'x',shapes:square.shapes.map(shape=>({...shape,name:'x'}))}),square);
 const [first]=square.shapes,bad=[null,[],'x',{},{...square,units:0},{...square,units:'100'},{...square,shapes:[]},{...square,repeat:null},
  {...square,repeat:{...square.repeat,shape:2}},{...square,repeat:{...square.repeat,scale:null}},
  ...[{rings:[]},{rings:[[0,0,1,1]]},{rings:[[0,0,1,1,2,2,3]]},{rings:[[0,0,1,1,2,'2']]},{tris:[]},{tris:[0,1]},{tris:[0,1,4]},{tris:[0,1,-1]},{tris:[0,1,1.5]}]
   .map(change=>({...square,shapes:[{...first,...change},square.shapes[1]]}))];
 for(const value of bad)assert.equal(privateLogoV2(value),null,JSON.stringify(value));
});

// ---------- 6) PUBLISH_TOKEN_KEY ----------
const GOOGLE='t228-google-secret-not-real',GMAIL='t228-gmail-secret-not-real',NEW='t228-publish-key-not-real-0123456789';
const app={GOOGLE_CLIENT_ID:'t228',GOOGLE_CLIENT_SECRET:GOOGLE,GOOGLE_REDIRECT_URI:'https://api.t228.invalid/cb',WEB_ORIGIN:'https://web.t228.invalid',
 YOUTUBE_CLIENT_ID:undefined,YOUTUBE_CLIENT_SECRET:undefined,YOUTUBE_REDIRECT_URI:undefined,GMAIL_CLIENT_SECRET:GMAIL,GOOGLE_DRIVE_CLIENT_SECRET:undefined,PUBLISH_TOKEN_KEY:undefined};

test('without PUBLISH_TOKEN_KEY everything stays as it was',()=>withEnv(app,async()=>{
 assert.equal(publishingConfig().encryptionSecret,GOOGLE);
 assert.deepEqual(olderSecretsV2(GOOGLE),[]);assert.deepEqual(olderSecretsV2(''),[]);
 assert.equal(openPublishing(sealPublishing('token','ctx',GOOGLE),'ctx',GOOGLE),'token');
 assert.throws(()=>openPublishing(sealPublishing('token','ctx',GMAIL),'ctx',GOOGLE));
 const never={query(){throw Error('no query expected');}};
 assert.deepEqual(await sealAgainV2(never,GOOGLE),{sealed:0,unreadable:0});
 startSealAgainV2(never)();
}));

test('with it, the new key seals and the older ones still open',()=>withEnv({...app,PUBLISH_TOKEN_KEY:NEW},async()=>{
 const secret=publishingConfig().encryptionSecret;
 assert.equal(secret,NEW);
 assert.deepEqual(olderSecretsV2(NEW),[GOOGLE,GMAIL]);
 for(const older of [GOOGLE,GMAIL])assert.equal(openPublishing(sealPublishing('token','ctx',older),'ctx',secret),'token');
 const fresh=sealPublishing('token','ctx',secret);
 assert.equal(openWithV2(fresh,'ctx',NEW),'token');
 assert.throws(()=>openWithV2(fresh,'ctx',GOOGLE),'an app secret alone does not open what the new key sealed');
 // The older keys open only their own seals, for the same account and purpose.
 assert.throws(()=>openPublishing(sealPublishing('token','ctx',GOOGLE),'other',secret));
 assert.throws(()=>openPublishing(sealPublishing('token','ctx','another-secret-not-real'),'ctx',secret));
 assert.throws(()=>openPublishing(sealPublishing('token','ctx',NEW),'ctx',GOOGLE));
}));

test('a browser known before the switch stays known and gets a new cookie',async()=>{
 const now=Date.parse('2026-12-30T12:00:00Z'),valueOf=cookie=>/^onece_v2_browser=([^;]+)/.exec(cookie)[1];
 const old=await withEnv(app,()=>valueOf(knownBrowserCookieV2(undefined,42,now)));
 await withEnv({...app,PUBLISH_TOKEN_KEY:NEW},()=>{
  assert.equal(knownBrowserV2(old,42,now),true);
  assert.equal(knownBrowserV2(old,43,now),false,'another account');
  const fresh=valueOf(knownBrowserCookieV2(old,42,now));
  assert.notEqual(fresh,old);
  assert.equal(knownBrowserCookieV2(fresh,42,now),null,'signed with the new key: nothing to renew');
  process.env.GOOGLE_CLIENT_SECRET='t228-replaced-google-secret';
  assert.equal(knownBrowserV2(old,42,now),false);
  assert.equal(knownBrowserV2(fresh,42,now),true,'the Google secret can change later');
 });
});

test('what was stored is sealed again once, without overwriting a change made meanwhile',()=>withEnv({...app,PUBLISH_TOKEN_KEY:NEW},async()=>{
 const seal=(label,secret)=>sealPublishing('value of '+label,label,secret);
 const tables={
  'v2_youtube_connections.refresh_cipher':[{id:1,owner:1,cipher:seal('youtube-refresh:1',GOOGLE)},{id:2,owner:2,cipher:seal('youtube-refresh:2',NEW)},{id:3,owner:3,cipher:seal('youtube-refresh:3','a-secret-nobody-has-now')}],
  'gmail_connections.refresh_cipher':[{id:1,owner:1,cipher:seal('gmail-refresh:1',GMAIL)}],
  'google_drive_connections.refresh_cipher':[{id:1,owner:1,cipher:seal('gdrive-refresh:1',GOOGLE)}],
  'v2_instagram_connections.access_cipher':[{id:1,owner:1,cipher:seal('instagram-access:1',GOOGLE)}],
  'v2_tiktok_connections.access_cipher':[{id:1,owner:1,cipher:seal('tiktok-access:1',GOOGLE)}],
  'v2_tiktok_connections.refresh_cipher':[{id:1,owner:1,cipher:seal('tiktok-refresh:1',GOOGLE)}],
  'v2_admin_two_factor.secret_cipher':[{id:1,owner:1,cipher:seal('admin-two-factor:1',GOOGLE)}],
  'v2_youtube_checkpoints.session_cipher':[{id:'t-1',owner:1,cipher:seal('youtube-session:1:t-1',GOOGLE)}]
 };
 const labels={'v2_youtube_connections.refresh_cipher':'youtube-refresh:1','v2_youtube_checkpoints.session_cipher':'youtube-session:1:t-1','v2_admin_two_factor.secret_cipher':'admin-two-factor:1'};
 let raced=false;
 const db={async query(sql,args=[]){
  const update=/^UPDATE (\w+) SET (\w+)=\$1 WHERE \w+=\$2 AND \2=\$3$/.exec(sql);
  if(update){
   const row=tables[update[1]+'.'+update[2]].find(item=>item.id===args[1]);
   if(update[1]==='gmail_connections'&&!raced){raced=true;row.cipher=seal('gmail-refresh:1',NEW);} // The person connects again right now.
   if(row.cipher!==args[2])return {rowCount:0,rows:[]};
   row.cipher=args[0];return {rowCount:1,rows:[]};
  }
  const table=/FROM (\w+)/.exec(sql)[1],column=/(\w+_cipher) AS cipher/.exec(sql)[1];
  return {rows:tables[table+'.'+column].map(row=>({...row}))};
 }};
 const lost=tables['v2_youtube_connections.refresh_cipher'][2].cipher;
 assert.deepEqual(await sealAgainV2(db,NEW),{sealed:7,unreadable:1});
 for(const [name,label] of Object.entries(labels))assert.equal(openWithV2(tables[name][0].cipher,label,NEW),'value of '+label);
 assert.equal(openWithV2(tables['gmail_connections.refresh_cipher'][0].cipher,'gmail-refresh:1',NEW),'value of gmail-refresh:1');
 assert.equal(tables['v2_youtube_connections.refresh_cipher'][2].cipher,lost,'what no key opens is left as it is');
 assert.deepEqual(await sealAgainV2(db,NEW),{sealed:0,unreadable:1},'a second pass changes nothing');
}));

test('Google sign-ins that ended are deleted; the ones in use are not',async()=>{
 let seen;
 assert.equal(await deleteOldGoogleLoginsV2({async query(sql){seen=sql;return {rowCount:3,rows:[]};}}),3);
 assert.equal(seen,"DELETE FROM account_google_login_attempts WHERE expires_at<now()-interval '1 hour'");
});
