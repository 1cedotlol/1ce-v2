import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {handleLibraryFiles} from '../dist/library-files.js';

const checksum=bytes=>createHash('sha256').update(bytes).digest('hex');
const mp3Frame=()=>{
 const frame=Buffer.alloc(417,0);
 Buffer.from([0xff,0xfb,0x90,0x64]).copy(frame,0); // MPEG-1 Layer III, 128k/44.1k
 return frame;
};
const sample=Buffer.concat([
 Buffer.from([0x49,0x44,0x33,0x04,0,0,0,0,0,0]),mp3Frame(),mp3Frame()
]);
const uploaded=(bytes=sample)=>({kind:'audio',name:'original.mp3',contentType:'audio/mpeg',size:bytes.length,sha256:checksum(bytes)});

function setup(){
 const files=new Map(),objects=new Map(),queries=[],commands=[],signed=[],rates=new Map(),planBytes=new Map(),leases=new Map();
 const ownsLease=(id,token)=>{const lease=leases.get(Number(id));return lease?.token===token&&!lease.expired;};
 let onCopy=()=>{},onHead=()=>{};
 let nextId=100,forceUniqueCollision=false;
 const pool={async query(sql,args=[]){
  queries.push({sql,args});
  if(['BEGIN','COMMIT','ROLLBACK'].includes(sql)||sql.startsWith('SELECT pg_advisory_xact_lock'))return {rows:[],rowCount:0};
  if(sql.startsWith('INSERT INTO v2_api_rate_limits')){
   const key=args[0]+':'+args[1],hits=(rates.get(key)||0)+1;
   rates.set(key,hits);return {rows:[{hits}],rowCount:1};
  }
  if(sql.startsWith('INSERT INTO v2_upload_completion_leases')){
   const [id,token,owner]=args,file=files.get(Number(id)),current=leases.get(Number(id));
   if(!file||file.user_id!==owner||file.status!=='pending'||current&&!current.expired)
    return {rows:[],rowCount:0};
   leases.set(Number(id),{token,expired:false});
   return {rows:[{lease_token:token}],rowCount:1};
  }
  if(sql.startsWith('DELETE FROM v2_upload_completion_leases')){
   const current=leases.get(Number(args[0]));
   if(current?.token===args[1])leases.delete(Number(args[0]));
   return {rows:[],rowCount:1};
  }
  if(sql.startsWith('SELECT status FROM library_files')){
   const file=files.get(Number(args[0]));
   return {rows:file&&file.user_id===args[1]?[{status:file.status}]:[],rowCount:file?1:0};
  }
  if(sql.startsWith('SELECT storage_limit_bytes')){
   return {rows:[{storage_limit_bytes:String(planBytes.get(args[0])??10*1024*1024*1024)}],rowCount:1};
  }
  if(/^SELECT\s+count\(\*\) FILTER/.test(sql)){
   const owned=[...files.values()].filter(f=>f.user_id===args[0]);
   const pending=owned.filter(f=>f.status==='pending'&&f.pendingValid!==false);
   const reserved=owned.filter(f=>f.status==='ready'||f.status==='pending'&&f.pendingValid!==false).reduce((sum,f)=>sum+f.byte_size,0);
   return {rows:[{pending_count:pending.length,reserved_bytes:String(reserved)}],rowCount:1};
  }
  if(sql.startsWith("SELECT created_at>now()-interval '30 minutes'")){
   const file=files.get(Number(args[0]));
   return {rows:file&&file.user_id===args[1]?[{valid:file.pendingValid!==false}]:[],rowCount:file?1:0};
  }
  if(sql.startsWith('SELECT object_key,status FROM library_files')){
   const file=files.get(Number(args[0]));return {rows:file?[{object_key:file.object_key,status:file.status}]:[],rowCount:file?1:0};
  }
  if(sql.startsWith('SELECT id,status FROM library_files')){
   const file=files.get(Number(args[0]));return {rows:file?[{id:file.id,status:file.status}]:[],rowCount:file?1:0};
  }
  if(sql.startsWith('SELECT id FROM library_files WHERE user_id=$1 AND kind=$2 AND sha256=$3')){
   const row=[...files.values()].find(file=>file.user_id===args[0]&&file.kind===args[1]&&file.sha256===args[2]&&file.status==='ready');
   return {rows:row?[{id:row.id}]:[],rowCount:row?1:0};
  }
  if(sql.startsWith('SELECT id,object_key FROM library_files')){
   const [user_id,kind,sha256,content_type,byte_size]=args;
   const row=[...files.values()].find(file=>file.status==='pending'&&file.pendingValid!==false&&
    file.user_id===user_id&&file.kind===kind&&file.sha256===sha256&&file.content_type===content_type&&file.byte_size===byte_size);
   return {rows:row?[{id:row.id,object_key:row.object_key}]:[],rowCount:row?1:0};
  }
  if(sql.startsWith('INSERT INTO library_files(')){
   const [user_id,kind,object_key,original_name,content_type,byte_size,sha256]=args;
   const file={id:nextId++,user_id,kind,object_key,original_name,content_type,byte_size,sha256,status:'pending'};
   files.set(file.id,file);
   return {rows:[{id:file.id}],rowCount:1};
  }
  if(sql.startsWith('SELECT id,kind,sha256,object_key,content_type,byte_size,status FROM library_files')){
   const file=files.get(Number(args[0]));
   const rows=file&&file.user_id===args[1]?[file]:[];
   return {rows,rowCount:rows.length};
  }
  if(sql.includes("UPDATE library_files SET status='failed'")){
   const file=files.get(Number(args[0]));
   const allowed=file&&file.user_id===args[1]&&file.status==='pending'&&ownsLease(args[0],args[2]);
   if(allowed)file.status='failed';
   return {rowCount:allowed?1:0,rows:[]};
  }
  if(sql.includes("UPDATE library_files SET object_key=$3,status='ready'")){
   const file=files.get(Number(args[0]));
   const updated=file&&file.user_id===args[1]&&file.status==='pending'&&ownsLease(args[0],args[3]);
   if(!updated)return {rowCount:0,rows:[]};
   if(forceUniqueCollision){const err=new Error('duplicate ready sha');err.code='23505';throw err;}
   // Simulate the DB unique constraint only for rows actually promoted.
   if([...files.values()].some(other=>other.id!==file.id&&
    other.user_id===file.user_id&&other.kind===file.kind&&
    other.sha256===file.sha256&&other.status==='ready')){
    const err=new Error('duplicate ready sha');err.code='23505';throw err;
   }
   file.status='ready';file.object_key=args[2];
   return {rowCount:1,rows:[]};
  }
  if(sql.includes("DELETE FROM library_files")&&sql.includes("active_lease")){
   const file=files.get(Number(args[0]));
   const allowed=file&&file.user_id===args[1]&&file.status==='pending'&&ownsLease(args[0],args[2]);
   if(allowed){files.delete(file.id);leases.delete(file.id);}
   return {rowCount:allowed?1:0,rows:[]};
  }
  if(sql.startsWith("DELETE FROM library_files WHERE id=$1 AND user_id=$2 AND status='pending'")){
   const file=files.get(Number(args[0]));
   if(file&&file.user_id===args[1]&&file.status==='pending')files.delete(file.id);
   return {rowCount:1,rows:[]};
  }
  throw new Error('Unexpected query: '+sql);
 },async connect(){return {query:(...args)=>this.query(...args),release(){}};}};
 const s3={async send(command){
  commands.push(command);
  const key=command.input.Key, object=objects.get(key);
  if(command.constructor.name==='HeadObjectCommand'){
   if(!object){const err=new Error('Not found');err.name='NotFound';throw err;}
   const head={ContentLength:object.bytes.length,ContentType:object.type,ETag:'"'+checksum(object.bytes)+'"'};
    await onHead(key,objects,head);return head;
  }
  if(command.constructor.name==='GetObjectCommand'){
   if(!object){const err=new Error('Not found');err.name='NotFound';throw err;}
   const range=command.input.Range;
   if(range){
    const m=/^bytes=(\d+)-(\d+)$/.exec(range);if(!m)throw Error('Invalid mock range');
    const start=Number(m[1]),end=Number(m[2]),bytes=object.bytes.subarray(start,end+1);
    return {Body:Readable.from([bytes]),ContentLength:bytes.length,ContentRange:'bytes '+start+'-'+end+'/'+object.bytes.length};
   }
   return {Body:Readable.from([object.streamBytes||object.bytes]),ContentLength:object.bytes.length};
  }
  if(command.constructor.name==='CopyObjectCommand'){
    const source=command.input.CopySource.split('/').slice(1).join('/'),src=objects.get(source);
    if(!src){const err=Error('Not found');err.name='NotFound';throw err;}
    if(command.input.CopySourceIfMatch&&command.input.CopySourceIfMatch!=='"'+checksum(src.bytes)+'"'){
     const err=Error('Source changed');err.$metadata={httpStatusCode:412};throw err;
    }
    objects.set(key,{bytes:Buffer.from(src.bytes),type:src.type});await onCopy(source,key,objects);
    return {};
   }
   if(command.constructor.name==='DeleteObjectCommand'){objects.delete(key);return {};}
  throw new Error('Unexpected storage command: '+command.constructor.name);
 }};
 const options={
  storageFactory:()=>({s3,bucket:'isolated-v2-test'}),
  signUrl:async (signer,command,settings)=>{
   assert.equal(signer,s3);
   signed.push({input:command.input,settings});
   return 'https://r2-signature.invalid/upload';
  }
 };
 async function invoke(path,body,user={id:42},headers={}){
  const req=Readable.from(body===undefined?[]:[Buffer.from(typeof body==='string'?body:JSON.stringify(body))]);
  req.method='POST';req.headers=headers;
  const res={status:0,headers:{},body:null,
   writeHead(status,headers){this.status=status;this.headers=headers;},
   end(raw){this.body=raw?JSON.parse(raw):null;}};
  const handled=await handleLibraryFiles(req,res,path,pool,async()=>user,options);
  assert.equal(handled,true);
  return res;
 }
 const put=(file,bytes=sample,type=file.content_type)=>objects.set(file.object_key,{bytes,type});
 const addReady=(data,userId=42)=>{
  const file={id:nextId++,user_id:userId,kind:data.kind,sha256:data.sha256,object_key:'users/'+userId+'/assets/'+data.kind+'/ready',content_type:data.contentType,byte_size:data.size,status:'ready'};
  files.set(file.id,file);return file;
 };
 return {files,objects,queries,commands,signed,invoke,put,addReady,
  onCopy(fn){onCopy=fn;},onHead(fn){onHead=fn;},rates,planBytes,leases,
  setUniqueCollision(value){forceUniqueCollision=value},
  setDesktopUser(value){options.desktopUser=async()=>value},
  setSigningFailure(){options.signUrl=async()=>{throw Error('signer unavailable');}}
 };
}

test('upload init/complete require authentication and never allocate files or storage for anonymous users',async()=>{
 const h=setup();
 assert.equal((await h.invoke('/api/library/files/init',uploaded(),null)).status,401);
 assert.equal((await h.invoke('/api/library/files/100/complete',undefined,null)).status,401);
 assert.equal(h.files.size,0);
 assert.equal(h.commands.length,0);
 assert.equal(h.signed.length,0);
});

test('upload init rejects invalid metadata, hashes, MIME/extensions and file size before DB or signing',async()=>{
 const h=setup();
 const invalid=[
  {...uploaded(),kind:'script'},
  {...uploaded(),name:'../../original.mp3'},
  {...uploaded(),name:'track.zip'},
  {...uploaded(),contentType:'application/zip'},
  {...uploaded(),sha256:'deadbeef'},
  {...uploaded(),size:0},
  {...uploaded(),size:150*1024*1024+1},
  {...uploaded(),size:1.5},
  {...uploaded(),name:''}
 ];
 for(const body of invalid)assert.equal((await h.invoke('/api/library/files/init',body)).status,400,JSON.stringify(body));
 assert.equal(h.queries.length,0);
 assert.equal(h.signed.length,0);
 assert.equal(h.files.size,0);
});

test('valid init scopes object key to owner, signs 300-second URL and only deduplicates ready same-owner kind/hash',async()=>{
 const h=setup(),body=uploaded();
 const first=await h.invoke('/api/library/files/init',body);
 assert.equal(first.status,200);assert.equal(first.body.expiresIn,300);
 const file=h.files.get(first.body.id);
 assert.ok(file.object_key.startsWith('staging/users/42/assets/audio/'));
 assert.ok(file.object_key.endsWith('.mp3'));
 assert.equal(file.status,'pending');
 assert.equal(h.signed[0].settings.expiresIn,300);
 assert.equal(h.signed[0].input.Key,file.object_key);
 assert.equal(h.signed[0].input.ContentLength,body.size);
 assert.equal(h.signed[0].input.ContentType,body.contentType);
 // Pending uploads are not deduplicated, and another account cannot reuse this row.
 assert.equal((await h.invoke('/api/library/files/init',body)).body.reused,undefined);
 h.addReady(body,99);
 assert.equal((await h.invoke('/api/library/files/init',body)).body.reused,undefined);
 const ready=h.addReady(body);
 const sameOwner=await h.invoke('/api/library/files/init',body);
 assert.equal(sameOwner.status,200);
 assert.deepEqual(sameOwner.body,{id:ready.id,reused:true});
});

test('the signed-in Desktop app goes on with its interrupted upload, the browser starts a new one',async()=>{
 const h=setup(),body=uploaded(),init='/api/library/files/init';
 const desktop={authorization:'Bearer dsk_a_'+'A'.repeat(43)};
 const first=await h.invoke(init,body,{id:42},desktop);
 const again=await h.invoke(init,body,{id:42},desktop);
 assert.equal(first.status,200);assert.equal(again.status,200);
 assert.equal(again.body.id,first.body.id);
 assert.equal(again.body.reused,undefined); // the bytes are still needed
 assert.equal(h.signed[1].input.Key,h.signed[0].input.Key);
 assert.equal(h.files.size,1);
 // Another account, an expired upload and the browser never get that row.
 assert.notEqual((await h.invoke(init,body,{id:99},desktop)).body.id,first.body.id);
 assert.notEqual((await h.invoke(init,body)).body.id,first.body.id);
 h.files.get(first.body.id).pendingValid=false;
 assert.notEqual((await h.invoke(init,body,{id:42},desktop)).body.id,first.body.id);
});

test('a failed R2 presign removes the pending metadata row instead of leaving a dangling upload',async()=>{
 const h=setup();h.setSigningFailure();
 await assert.rejects(()=>h.invoke('/api/library/files/init',uploaded()),/signer unavailable/);
 assert.equal(h.files.size,0);
 assert.equal(h.queries.some(call=>call.sql.startsWith("DELETE FROM library_files WHERE id=$1 AND user_id=$2 AND status='pending'")),true);
});

test('complete never reads another owner file, accepts retries of ready, and reports missing upload',async()=>{
 const h=setup(),start=await h.invoke('/api/library/files/init',uploaded());
 assert.equal((await h.invoke('/api/library/files/'+start.body.id+'/complete',undefined,{id:99})).status,404);
 assert.equal((await h.invoke('/api/library/files/'+start.body.id+'/complete')).status,409);
 assert.equal(h.files.get(start.body.id).status,'pending');
 h.put(h.files.get(start.body.id));
 const first=await h.invoke('/api/library/files/'+start.body.id+'/complete');
 assert.equal(first.status,200);
 assert.equal(h.files.get(start.body.id).status,'ready');
 const reads=h.commands.length;
 const retry=await h.invoke('/api/library/files/'+start.body.id+'/complete');
 assert.equal(retry.status,200);
 assert.equal(retry.body.id,start.body.id);
 assert.equal(h.commands.length,reads);
});

test('complete rejects mismatched R2 content metadata and SHA, deletes unsafe object and marks DB failed',async()=>{
 const h=setup(),badMeta=await h.invoke('/api/library/files/init',uploaded());
 h.put(h.files.get(badMeta.body.id),sample,'image/png');
 let res=await h.invoke('/api/library/files/'+badMeta.body.id+'/complete');
 assert.equal(res.status,422);assert.equal(h.files.get(badMeta.body.id).status,'failed');
 assert.equal(h.objects.size,0);
 assert.equal((await h.invoke('/api/library/files/'+badMeta.body.id+'/complete')).status,409);
 const badHash=await h.invoke('/api/library/files/init',uploaded());
 h.put(h.files.get(badHash.body.id),Buffer.from('tampered'));
 res=await h.invoke('/api/library/files/'+badHash.body.id+'/complete');
 // The fake head sees a length mismatch first; use equal-size tampering to
 // verify the SHA path separately.
 assert.equal(res.status,422);
 const sameSize=await h.invoke('/api/library/files/init',uploaded());
 const bytes=Buffer.from(sample);bytes[bytes.length-1]^=0xff;
 h.put(h.files.get(sameSize.body.id),bytes);
 res=await h.invoke('/api/library/files/'+sameSize.body.id+'/complete');
 assert.equal(res.status,422);
 assert.equal(res.body.error,'File checksum mismatch');
 assert.equal(h.files.get(sameSize.body.id).status,'failed');
 assert.equal(h.objects.size,0);
});

test('complete resolves a concurrent same-owner ready duplicate and removes its promoted copy',async()=>{
 const h=setup(),body=uploaded(),start=await h.invoke('/api/library/files/init',body);
 const pending=h.files.get(start.body.id);h.put(pending);
 const ready=h.addReady(body);
 h.setUniqueCollision(true);
 const complete=await h.invoke('/api/library/files/'+pending.id+'/complete');
 assert.equal(complete.status,200);
 assert.equal(complete.body.id,ready.id);
 assert.equal(complete.body.reused,true);
 assert.equal(h.files.has(pending.id),false);
 assert.equal(h.objects.has(pending.object_key),false);
});

test('init malformed and excessive JSON is rejected without a DB write or signed URL',async()=>{
 const h=setup();
 for(const raw of ['{"kind":', 'x'.repeat(8200)]){
  const response=await h.invoke('/api/library/files/init',raw);
  assert.equal(response.status,400);
 }
 assert.equal(h.files.size,0);
 assert.equal(h.signed.length,0);
 assert.equal(h.queries.length,0);
});

test('parallel same-owner uploads with the same SHA converge to one ready asset',async()=>{
 const h=setup(),body=uploaded();
 // Independent inits are allowed to create distinct pending objects. The
 // completion constraint and dedup must retain only one approved reference.
 const [a,b]=await Promise.all([
  h.invoke('/api/library/files/init',body),
  h.invoke('/api/library/files/init',body)
 ]);
 assert.equal(a.status,200);assert.equal(b.status,200);
 assert.notEqual(a.body.id,b.body.id);
 const pendingA=h.files.get(a.body.id),pendingB=h.files.get(b.body.id);
 h.put(pendingA);h.put(pendingB);
 const [resultA,resultB]=await Promise.all([
  h.invoke('/api/library/files/'+a.body.id+'/complete'),
  h.invoke('/api/library/files/'+b.body.id+'/complete')
 ]);
 assert.deepEqual([resultA.status,resultB.status],[200,200]);
 const resultIds=[resultA.body.id,resultB.body.id];
 assert.equal(resultIds[0],resultIds[1]);
 assert.equal([resultA.body.reused===true,resultB.body.reused===true].filter(Boolean).length,1);
 const ready=[...h.files.values()].filter(file=>file.status==='ready');
 assert.equal(ready.length,1);
 assert.equal(h.objects.size,1);
 assert.equal(h.objects.has(ready[0].object_key),true);
 assert.equal(h.files.has(ready[0].id),true);
});

test('invalid complete IDs and failed uploads do not expose other users assets',async()=>{
 const h=setup();
 assert.equal((await h.invoke('/api/library/files/abc/complete')).status,404);
 assert.equal((await h.invoke('/api/library/files/77777/complete')).status,404);
 const start=await h.invoke('/api/library/files/init',uploaded());
 assert.equal(start.status,200);
 const before=h.commands.length;
 assert.equal((await h.invoke('/api/library/files/'+start.body.id+'/complete',undefined,{id:99})).status,404);
 assert.equal(h.commands.length,before);
 assert.equal(h.files.get(start.body.id).status,'pending');
});

// Deliberately unresolved P0 controls, tracked as TODO rather than false
// positive tests. These need a separate behavior-changing security batch.



test('well-formed ID3 tag plus arbitrary non-audio payload fails closed',async()=>{
 const h=setup(),bytes=Buffer.concat([sample.subarray(0,10),Buffer.alloc(sample.length-10,0x61)]);
 const start=await h.invoke('/api/library/files/init',uploaded(bytes));
 const file=h.files.get(start.body.id);h.put(file,bytes);
 const done=await h.invoke('/api/library/files/'+file.id+'/complete');
 assert.equal(done.status,422);
 assert.match(done.body.error,/MP3 first audio frame/);
 assert.equal(file.status,'failed');
 assert.equal(h.objects.size,0);
});

test('spoofed MP3 bytes with a matching declared SHA never become READY',async()=>{
 const h=setup(),bytes=Buffer.alloc(sample.length,0x61);
 const start=await h.invoke('/api/library/files/init',uploaded(bytes));
 assert.equal(start.status,200);
 const file=h.files.get(start.body.id);h.put(file,bytes);
 const response=await h.invoke('/api/library/files/'+file.id+'/complete');
 assert.equal(response.status,422);
 assert.match(response.body.error,/MP3 signature/);
 assert.equal(file.status,'failed');
 assert.equal(h.objects.size,0);
});

test('signed PUT can overwrite staging after copy but cannot modify immutable READY media',async()=>{
 const h=setup(),start=await h.invoke('/api/library/files/init',uploaded());
 const file=h.files.get(start.body.id),staging=file.object_key;
 h.put(file);
 h.onCopy((source,key,objects)=>{
  assert.equal(source,staging);
  objects.set(source,{bytes:Buffer.alloc(sample.length,0x42),type:'audio/mpeg'});
 });
 const done=await h.invoke('/api/library/files/'+file.id+'/complete');
 assert.equal(done.status,200);
 assert.notEqual(file.object_key,staging);
 assert.match(file.object_key,/\/verified\//);
 assert.equal(h.objects.get(file.object_key).bytes.equals(sample),true);
 // A leaked still-valid PUT only recreates disposable staging.
 h.objects.set(staging,{bytes:Buffer.alloc(sample.length,0x43),type:'audio/mpeg'});
 assert.equal(h.objects.get(file.object_key).bytes.equals(sample),true);
});

test('R2 stream exceeding declared byte size is rejected without buffering it into READY',async()=>{
 const h=setup(),start=await h.invoke('/api/library/files/init',uploaded());
 const file=h.files.get(start.body.id);h.put(file);
 h.onCopy((source,key,objects)=>{
  objects.get(key).streamBytes=Buffer.concat([sample,Buffer.from([0])]);
 });
 const response=await h.invoke('/api/library/files/'+file.id+'/complete');
 assert.equal(response.status,422);
 assert.match(response.body.error,/more bytes/);
 assert.equal(file.status,'failed');
 assert.equal(h.objects.size,0);
});

test('quota is owner-scoped and prevents the eleventh concurrent pending upload',async()=>{
 const h=setup();
 for(let i=0;i<10;i++){
  const bytes=Buffer.from(sample);bytes[bytes.length-1]=i;
  assert.equal((await h.invoke('/api/library/files/init',uploaded(bytes))).status,200);
 }
 assert.equal((await h.invoke('/api/library/files/init',uploaded())).status,429);
 assert.equal((await h.invoke('/api/library/files/init',uploaded(),{id:99})).status,200);
 assert.equal(h.files.size,11);
});

test('expired pending reservations cannot become READY',async()=>{
 const h=setup(),start=await h.invoke('/api/library/files/init',uploaded());
 const file=h.files.get(start.body.id);file.pendingValid=false;h.put(file);
 const response=await h.invoke('/api/library/files/'+file.id+'/complete');
 assert.equal(response.status,410);
 assert.equal(file.status,'pending');
 assert.equal(h.commands.some(c=>c.constructor.name==='CopyObjectCommand'),false);
});


test('shared upload init throttle rejects the 241st request without signing',async()=>{
 const h=setup(),body=uploaded();
 for(let i=0;i<240;i++)await h.invoke('/api/library/files/init',body);
 const before=h.signed.length;
 const denied=await h.invoke('/api/library/files/init',body);
 assert.equal(denied.status,429);
 assert.equal(denied.body.error,'Upload rate limit reached');
 assert.equal(h.signed.length,before);
});

test('shared completion throttle caps repeated R2 checks per owner',async()=>{
 const h=setup(),start=await h.invoke('/api/library/files/init',uploaded());
 for(let i=0;i<360;i++)
  assert.equal((await h.invoke('/api/library/files/'+start.body.id+'/complete')).status,409);
 const before=h.commands.length;
 const denied=await h.invoke('/api/library/files/'+start.body.id+'/complete');
 assert.equal(denied.status,429);
 assert.equal(h.commands.length,before);
});

test('per-account stored byte quota includes existing READY assets',async()=>{
 const h=setup(),ready=uploaded();
 h.addReady({...ready,sha256:checksum(Buffer.from('different existing asset')),size:10*1024*1024*1024});
 const denied=await h.invoke('/api/library/files/init',ready);
 assert.equal(denied.status,429);
 assert.match(denied.body.error,/quota/i);
});


test('conditional CopyObject rejects staging replaced between HEAD and promotion',async()=>{
 const h=setup(),start=await h.invoke('/api/library/files/init',uploaded());
 const file=h.files.get(start.body.id);h.put(file);
 h.onHead((key,objects)=>{
  const changed=Buffer.from(sample);changed[changed.length-1]^=0x01;
  objects.set(key,{bytes:changed,type:'audio/mpeg'});
 });
 const response=await h.invoke('/api/library/files/'+file.id+'/complete');
 assert.equal(response.status,409);
 assert.match(response.body.error,/changed during verification/);
 assert.equal(file.status,'pending');
 assert.equal(h.objects.has(file.object_key),true);
 assert.equal([...h.objects.keys()].some(k=>k.includes('/verified/')),false);
});


test('R2 HEAD without ETag fails closed before any server-side copy',async()=>{
 const h=setup(),start=await h.invoke('/api/library/files/init',uploaded());
 const file=h.files.get(start.body.id);h.put(file);
 h.onHead((key,objects,head)=>{delete head.ETag;});
 const response=await h.invoke('/api/library/files/'+file.id+'/complete');
 assert.equal(response.status,503);
 assert.match(response.body.error,/verification unavailable/i);
 assert.equal(file.status,'pending');
 assert.equal(h.commands.some(c=>c.constructor.name==='CopyObjectCommand'),false);
 assert.equal([...h.objects.keys()].some(k=>k.includes('/verified/')),false);
});


test('two simultaneous completions of the same file leave one READY R2 key',async()=>{
 const h=setup(),start=await h.invoke('/api/library/files/init',uploaded());
 const file=h.files.get(start.body.id);h.put(file);
 const [a,b]=await Promise.all([
  h.invoke('/api/library/files/'+file.id+'/complete'),
  h.invoke('/api/library/files/'+file.id+'/complete')
 ]);
 assert.equal([a.status,b.status].includes(200),true);
 assert.equal([a.status,b.status].every(status=>status===200||status===409),true);
 assert.equal(file.status,'ready');
 const finals=[...h.objects.keys()].filter(key=>key.includes('/verified/'));
 assert.deepEqual(finals,[file.object_key]);
 assert.equal(h.objects.get(file.object_key).bytes.equals(sample),true);
});



const barrier=()=>{
 let release;
 const promise=new Promise(resolve=>{release=resolve;});
 return {promise,release};
};

test('stale HEAD failure cannot mark another lease owner failed or delete its staging upload',async()=>{
 const h=setup(),start=await h.invoke('/api/library/files/init',uploaded());
 const file=h.files.get(start.body.id);h.put(file);
 const firstAtHead=barrier(),resumeFirst=barrier(),secondAtHead=barrier(),resumeSecond=barrier();
 let seen=0;
 h.onHead(async (_key,_objects,head)=>{
  if(++seen===1){
   head.ContentType='image/png'; // Only the first worker sees stale bad metadata.
   h.leases.get(file.id).expired=true; // Simulate 10-minute lease expiration.
   firstAtHead.release();
   await resumeFirst.promise;
  }else if(seen===2){
   secondAtHead.release();
   await resumeSecond.promise;
  }
 });
 const first=h.invoke('/api/library/files/'+file.id+'/complete');
 await firstAtHead.promise;
 const second=h.invoke('/api/library/files/'+file.id+'/complete');
 await secondAtHead.promise;
 // The first request has lost its lease, while the second is still working.
 resumeFirst.release();
 const stale=await first;
 assert.equal(stale.status,409);
 assert.equal(file.status,'pending');
 assert.equal(h.objects.has(file.object_key),true);
 assert.equal(h.leases.has(file.id),true);
 assert.equal(h.commands.filter(c=>c.constructor.name==='DeleteObjectCommand'&&c.input.Key===file.object_key).length,0);
 resumeSecond.release();
 const winner=await second;
 assert.equal(winner.status,200);
 assert.equal(file.status,'ready');
 assert.equal(h.objects.has(file.object_key),true); // The DB now points to the immutable READY key.
 assert.equal([...h.objects.keys()].filter(k=>k.includes('/verified/')).length,1);
});

test('stale invalid-media result after COPY cannot fail or delete staging owned by successor',async()=>{
 const h=setup(),start=await h.invoke('/api/library/files/init',uploaded());
 const file=h.files.get(start.body.id);h.put(file);
 const firstCopied=barrier(),resumeFirst=barrier(),secondAtHead=barrier(),resumeSecond=barrier();
 let copyCount=0,headCount=0;
 h.onCopy(async (_source,key,objects)=>{
  if(++copyCount!==1)return;
  const tampered=Buffer.from(sample);tampered[tampered.length-1]^=0x01;
  objects.set(key,{bytes:tampered,type:'audio/mpeg'});
  h.leases.get(file.id).expired=true;
  firstCopied.release();
  await resumeFirst.promise;
 });
 h.onHead(async()=>{
  if(++headCount===2){
   secondAtHead.release();
   await resumeSecond.promise;
  }
 });
 const first=h.invoke('/api/library/files/'+file.id+'/complete');
 await firstCopied.promise;
 const second=h.invoke('/api/library/files/'+file.id+'/complete');
 await secondAtHead.promise;
 resumeFirst.release();
 const stale=await first;
 assert.equal(stale.status,409);
 assert.equal(file.status,'pending');
 assert.equal(h.objects.has(file.object_key),true);
 assert.equal(h.leases.has(file.id),true);
 resumeSecond.release();
 const winner=await second;
 assert.equal(winner.status,200);
 assert.equal(file.status,'ready');
 assert.equal(h.objects.has(file.object_key),true);
 assert.equal([...h.objects.keys()].filter(k=>k.includes('/verified/')).length,1);
});

test('per-account storage plan quota changes without modifying other account entitlements',async()=>{
 const h=setup(),body=uploaded();
 // Each account has an existing 1 MiB READY asset (distinct SHA).
 const prior={...body,size:1024*1024,sha256:checksum(Buffer.from('prior media'))};
 h.addReady(prior,42);
 h.addReady(prior,99);
 h.planBytes.set(42,1024*1024);
 assert.equal((await h.invoke('/api/library/files/init',body)).status,429);
 h.planBytes.set(42,2*1024*1024);
 assert.equal((await h.invoke('/api/library/files/init',body)).status,200);
 h.planBytes.set(99,1024*1024);
 assert.equal((await h.invoke('/api/library/files/init',body,{id:99})).status,429);
 assert.equal(h.files.size,3);
});

test('pending upload metadata rejects corrupted or cross-owner staging fields before R2',async()=>{
 for(const corrupted of [
  {object_key:'staging/users/99/assets/audio/forged.mp3'},
  {kind:'video'},
  {byte_size:'invalid'},
  {sha256:'not-a-hash'},
  {content_type:null}
 ]){
  const h=setup(),response=await h.invoke('/api/library/files/init',uploaded());
  assert.equal(response.status,200);
  Object.assign(h.files.get(response.body.id),corrupted);
  await assert.rejects(()=>h.invoke('/api/library/files/'+response.body.id+'/complete'),/Invalid pending upload metadata/);
  assert.deepEqual(h.commands,[],'Invalid DB metadata must never start an R2 operation');
  assert.equal(h.leases.size,0,'Invalid DB metadata must never acquire an R2 completion lease');
 }
});

// T211: the user's own video to publish.
const mp4=Buffer.concat([Buffer.from([0,0,0,0x18]),Buffer.from('ftypisom'),Buffer.alloc(64)]);
const video=(bytes=mp4)=>({kind:'video',name:'clip.MP4',contentType:'video/mp4',size:bytes.length,sha256:checksum(bytes)});

test('T211: an MP4 goes up through the same upload steps and stays private to its owner',async()=>{
 const h=setup(),first=await h.invoke('/api/library/files/init',video());
 assert.equal(first.status,200);
 const file=h.files.get(first.body.id);
 assert.equal(file.kind,'stems');assert.equal(file.content_type,'video/mp4');
 assert.match(file.object_key,/^staging\/users\/42\/assets\/stems\/[0-9a-f-]{36}\.mp4$/);
 h.put(file,mp4);
 assert.equal((await h.invoke('/api/library/files/'+file.id+'/complete',undefined,{id:99})).status,404);
 const done=await h.invoke('/api/library/files/'+file.id+'/complete');
 assert.equal(done.status,200);assert.equal(done.body.id,file.id);
 assert.equal(file.status,'ready');assert.match(file.object_key,/^users\/42\/assets\/stems\/verified\/[0-9a-f-]{36}\.mp4$/);
 // The same file again needs no second upload.
 assert.deepEqual((await h.invoke('/api/library/files/init',video())).body,{id:file.id,reused:true});
});

test('T211: MP4, MOV and WebM up to 256 MiB are the only videos accepted',async()=>{
 const h=setup(),init=body=>h.invoke('/api/library/files/init',body),top=256*1024*1024;
 for(const [name,contentType] of [['a.mp4','video/mp4'],['a.mov','video/quicktime'],['a.webm','video/webm']])
  assert.equal((await init({...video(),name,contentType,size:top})).status,200,name);
 for(const change of [{size:top+1},{name:'a.avi',contentType:'video/x-msvideo'},{name:'a.mov'},{contentType:'application/zip'},{kind:'stems'},{kind:'audio'}])
  assert.equal((await init({...video(),...change})).status,400,JSON.stringify(change));
 // The other limits did not move.
 assert.equal((await init({...uploaded(),size:150*1024*1024+1})).status,400);
 assert.equal((await init({...uploaded(),kind:'stems',name:'a.zip',contentType:'application/zip',size:250*1024*1024+1})).status,400);
});

test('T211: another file named .mp4 is refused, and an upload-only Desktop token cannot send videos',async()=>{
 const h=setup(),fake=Buffer.from('not a video at all, only text in a file'),init='/api/library/files/init';
 const id=(await h.invoke(init,video(fake))).body.id;
 h.put(h.files.get(id),fake);
 assert.equal((await h.invoke('/api/library/files/'+id+'/complete')).status,422);
 assert.equal(h.files.get(id).status,'failed');
 const mine=(await h.invoke(init,video())).body.id;h.put(h.files.get(mine),mp4);
 const token={authorization:'Bearer fixture-upload-token'};h.setDesktopUser({id:42});
 assert.equal((await h.invoke(init,video(),null,token)).status,403);
 assert.equal((await h.invoke('/api/library/files/'+mine+'/complete',undefined,null,token)).status,404);
 assert.equal((await h.invoke(init,uploaded(),null,token)).status,200,'Its audio uploads go on');
});
