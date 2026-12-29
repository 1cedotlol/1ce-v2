// T219: on every route that sends a file, R2 stopping or the person leaving ends
// one response, frees the R2 connection and leaves the API up. The real server
// runs here against a tiny R2 on this machine: no real database, bucket or users.
// Nothing catches stray errors: node:test fails a test for each one that would
// have ended the process.
import test,{after,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request} from 'node:http';
import {crc32} from 'node:zlib';
import {S3Client} from '@aws-sdk/client-s3';

const OWNER=7,MB=1024*1024;
const session='ab'.repeat(32),token='T'.repeat(43);
const packId='e2c0e2e6-2e40-4cdf-a207-1ba6cc66cc2a';
const beatOne='bbf80bde-7b6a-4b18-8b1f-4e52eb98f776',beatTwo='aa01aa01-7b6a-4b18-8b1f-4e52eb98f776';
/** Waits for an event; unlike events.once, an 'error' before it does not matter. */
const seen=(emitter,name)=>new Promise(done=>emitter.once(name,done));
/** A request that never gets an answer fails its test instead of holding the suite. */
const check=(name,run)=>test(name,{timeout:20_000},run);
const listen=async server=>{server.listen(0,'127.0.0.1');await seen(server,'listening');return server.address().port;};
async function until(done,what,ms=8000){
 for(const end=Date.now()+ms;Date.now()<end;await new Promise(next=>setTimeout(next,10)))if(done())return;
 assert.fail('Timed out: '+what);
}

// ---- R2: every object has the same size and a known content; `plan` decides how each read goes.
const pattern=Buffer.from(Array.from({length:65521},(_,at)=>at*31+(at>>7)&255));
function* content(start,end){for(let at=start;at<=end;){const from=at%pattern.length,part=pattern.subarray(from,Math.min(pattern.length,from+end-at+1));yield part;at+=part.length;}}
const bytesOf=(start,end)=>Buffer.concat([...content(start,end)]);
const bucket={size:0,reads:[],plan:()=>({})};
const bucketServer=createServer(async(req,res)=>{
 const range=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range??'');
 const [start,end]=range?[Number(range[1]),Number(range[2])]:[0,bucket.size-1];
 const read={range:range?.[0]??null,sent:0,closed:false};
 const closed=seen(res,'close').then(()=>{read.closed=true;});
 const {answerAfter,cutAfter=Infinity,stallAfter=Infinity}=bucket.plan(bucket.reads.push(read)-1);
 await answerAfter;
 if(res.destroyed)return;
 res.writeHead(range?206:200,{'Content-Length':end-start+1,...(range?{'Content-Range':`bytes ${start}-${end}/${bucket.size}`}:{})});
 for(const part of content(start,end)){
  read.sent+=part.length;
  if(read.sent>=cutAfter)return res.write(part,()=>res.socket.destroy());
  if(!res.write(part))await Promise.race([seen(res,'drain'),closed]);
  if(read.sent>=stallAfter)await closed;
  if(res.destroyed)return;
 }
 res.end();
});

Object.assign(process.env,{DATABASE_URL:'postgres://test:test@127.0.0.1:1/test',DATABASE_SSL:'false',
 R2_ACCOUNT_ID:'test',R2_ACCESS_KEY_ID:'test',R2_SECRET_ACCESS_KEY:'test',R2_BUCKET_NAME:'test'});
const {apiServer,apiPool}=await import('../dist/server.js');
const {r2Storage}=await import('../dist/storage.js');
const localR2=new S3Client({region:'auto',endpoint:'http://127.0.0.1:'+await listen(bucketServer),forcePathStyle:true,maxAttempts:1,
 credentials:{accessKeyId:'test',secretAccessKey:'test'}});
r2Storage().s3.send=(...args)=>localR2.send(...args);
const port=await listen(apiServer);
const logs=[];
console.error=(...parts)=>{logs.push(parts.join(' '));};

// ---- The rows the file routes read.
const objects={11:['audio/one.mp3','audio/mpeg'],21:['audio/two.mp3','audio/mpeg'],31:['cover/art.png','image/png'],41:['stems/all.zip','application/zip']};
const beats=[{id:beatOne,title:'First',audio_file_id:11},{id:beatTwo,title:'Second',audio_file_id:21}];
const rows=(sql,args)=>
 sql.includes('FROM account_sessions s JOIN account_users u')?[{id:OWNER,email:'test@example.com',name:'Test'}]:
 sql.startsWith('SELECT avatar_key')?[{avatar_key:'users/7/avatar/me.png'}]:
 sql.startsWith('SELECT owner_id,kind,project_id FROM v2_project_share_links')?[{owner_id:OWNER,kind:'pack',project_id:packId}]:
 sql.startsWith('SELECT f.object_key')?[args[0]].map(id=>({object_key:'users/7/assets/'+objects[id][0],content_type:objects[id][1],byte_size:String(bucket.size)})):
 sql.startsWith('SELECT 1 FROM (')?[{ok:1}]:
 sql.startsWith('SELECT b.id,b.title,b.audio_file_id FROM library_packs p')?beats:
 sql.startsWith('SELECT b.id,b.title,b.audio_file_id FROM library_beats b')?beats.filter(beat=>beat.id===args[0]):
 sql.startsWith('SELECT id,title FROM library_packs')?[{id:packId,title:'Pack'}]:
 sql.startsWith('SELECT p.id,p.title,p.user_id AS owner_id')?[{id:packId,title:'Pack',owner_id:OWNER,cover_file_id:null}]:
 sql.includes('FROM library_pack_beats pb')&&sql.includes('stems_file_id')?beats.map(beat=>({...beat,owner_id:OWNER,cover_file_id:null,stems_file_id:null})):[];
function useFiles(size,plan=()=>({})){
 Object.assign(bucket,{size,plan,reads:[]});
 apiPool.query=async(sql,args=[])=>{const found=rows(sql,args);return {rows:found,rowCount:found.length};};
}
const mine={headers:{Cookie:'onece_v2_session='+session}};
const zipRoute='/api/public/shared/'+token+'/download';
const fileRoutes=[
 ['own audio','/api/library/files/audio/11',mine],
 ['own stems','/api/library/files/stems/41',mine],
 ['own cover','/api/library/files/cover/31',mine],
 ['avatar','/api/public/avatar/7'],
 ['published audio','/api/public/audio/7/11'],
 ['published cover','/api/public/cover/7/31'],
 ['shared audio','/api/public/shared/'+token+'/audio/11'],
 ['shared cover','/api/public/shared/'+token+'/cover/31'],
 ['shared MP3 download',zipRoute+'/'+beatOne],
 ['published MP3 download','/api/public/download/7/pack/'+packId+'/'+beatOne],
 ['shared pack ZIP',zipRoute]
];

/** Sends a request and gives the answer before its body, on a connection of its own. */
async function open(path,options={}){
 const req=request({host:'127.0.0.1',port,path,agent:false,...options});
 req.on('error',()=>{});req.end(options.body);
 const res=await seen(req,'response');
 res.on('error',()=>{});
 return {req,res};
}
async function get(path,options){
 const {res}=await open(path,options),parts=[];
 res.on('data',part=>parts.push(part));
 await seen(res,'close');
 return {status:res.statusCode,headers:res.headers,body:Buffer.concat(parts),complete:res.complete};
}
async function stillUp(){
 const {status,body}=await get('/health');
 assert.equal(status,200);
 assert.deepEqual(JSON.parse(body),{ok:true,service:'1ce-v2-api'});
}

afterEach(()=>{delete apiPool.query;logs.length=0;});
after(async()=>{
 await apiPool.end();localR2.destroy();
 for(const server of [apiServer,bucketServer]){server.closeAllConnections();server.close();}
});

for(const [name,path,options] of fileRoutes){
 // The ZIP reads each track twice and sends the second read.
 const sent=path===zipRoute?1:0;
 check('R2 stops halfway: '+name,async()=>{
  useFiles(4*MB,read=>read===sent?{cutAfter:MB}:{});
  const answer=await get(path,options);
  assert.equal(answer.status,200);
  assert.equal(answer.complete,false,'the person can tell the file is not whole');
  assert.ok(answer.body.length<4*MB);
  await until(()=>logs.length,'the failure is logged');
  assert.equal(logs.length,1);
  assert.match(logs[0],/^(v2 api error|Download stopped:) /);
  await stillUp();
 });
 check('the person leaves halfway: '+name,async()=>{
  useFiles(4*MB,read=>read===sent?{stallAfter:MB}:{});
  const {req,res}=await open(path,options);
  await seen(res,'readable');
  await until(()=>bucket.reads[sent]?.sent>=MB,'R2 is sending');
  const read=bucket.reads[sent];
  assert.equal(read.closed,false);
  req.destroy();
  await until(()=>read.closed,'the R2 connection is freed');
  await stillUp();
  assert.deepEqual(logs,[],'leaving is not a failure');
 });
 check('the person leaves before R2 answers: '+name,async()=>{
  let answer;
  useFiles(4*MB,()=>({answerAfter:new Promise(go=>{answer=go;}),stallAfter:MB}));
  const req=request({host:'127.0.0.1',port,path,agent:false,...options});
  req.on('error',()=>{});req.end();
  await until(()=>answer,'R2 was asked');
  req.destroy();
  await seen(req,'close');
  await stillUp(); // by then the API has seen the person leave
  answer();
  await until(()=>bucket.reads[0].closed,'the R2 connection is freed');
  await stillUp();
  assert.equal(bucket.reads.length,1);
  assert.deepEqual(logs,[]);
 });
}

check('leaving while the ZIP is still checking a track frees the R2 connection',async()=>{
 useFiles(4*MB,()=>({stallAfter:MB}));
 const req=request({host:'127.0.0.1',port,path:zipRoute,agent:false});
 req.on('error',()=>{});req.end();
 await until(()=>bucket.reads[0]?.sent>=MB,'the first read is on');
 req.destroy();
 await until(()=>bucket.reads[0].closed,'the R2 connection is freed');
 await stillUp();
 assert.equal(bucket.reads.length,1);
 assert.deepEqual(logs,[]);
});

check('playing with Range is unchanged',async()=>{
 const size=300_007;
 useFiles(size);
 for(const [name,path,options] of fileRoutes.filter(([kind])=>/audio|stems/.test(kind))){
  for(const [asked,start,end] of [['bytes=0-1',0,1],['bytes=1000-200000',1000,200000],['bytes=299000-',299000,size-1],['bytes=-7',size-7,size-1]]){
   const answer=await get(path,{headers:{...options?.headers,Range:asked}});
   assert.equal(answer.status,206,name);
   assert.equal(answer.headers['content-range'],`bytes ${start}-${end}/${size}`);
   assert.equal(answer.headers['content-length'],String(end-start+1));
   assert.equal(answer.headers['accept-ranges'],'bytes');
   assert.equal(bucket.reads.at(-1).range,`bytes=${start}-${end}`,'only the asked part leaves R2');
   assert.ok(answer.body.equals(bytesOf(start,end)));
  }
  const beyond=await get(path,{headers:{...options?.headers,Range:'bytes='+size+'-'}});
  assert.equal(beyond.status,416);
  assert.equal(beyond.headers['content-range'],'bytes */'+size);
 }
});

check('whole files keep their size, type and bytes',async()=>{
 const size=300_007,whole=bytesOf(0,size-1);
 useFiles(size);
 for(const [name,path,options] of fileRoutes.filter(([,route])=>route!==zipRoute)){
  const answer=await get(path,options);
  assert.equal(answer.status,200,name);
  assert.ok(answer.complete,name);
  assert.ok(answer.body.equals(whole),name);
  assert.equal(answer.headers['content-type'],/cover|avatar/.test(name)?'image/png':/stems/.test(name)?'application/zip':'audio/mpeg',name);
  // Images never had a length; audio, stems and downloads always do.
  assert.equal(answer.headers['content-length'],/cover|avatar/.test(name)?undefined:String(size),name);
  if(/download/.test(name))assert.match(answer.headers['content-disposition'],/^attachment; filename="First\.mp3"/);
 }
 assert.deepEqual(logs,[]);
});

check('the pack ZIP keeps its size and tracks',async()=>{
 const size=300_007,whole=bytesOf(0,size-1);
 useFiles(size);
 const answer=await get(zipRoute);
 assert.equal(answer.status,200);
 assert.ok(answer.complete);
 assert.equal(answer.headers['content-length'],String(answer.body.length));
 assert.match(answer.headers['content-disposition'],/^attachment; filename="Pack\.zip"/);
 let at=0;
 for(const name of ['01 First.mp3','02 Second.mp3']){
  assert.equal(answer.body.readUInt32LE(at+14),crc32(whole),name);
  assert.equal(answer.body.readUInt32LE(at+18),size,name);
  assert.equal(answer.body.toString('utf8',at+30,at+30+name.length),name);
  at+=30+name.length;
  assert.ok(answer.body.subarray(at,at+size).equals(whole),name);
  at+=size;
 }
 assert.deepEqual(logs,[]);
});
