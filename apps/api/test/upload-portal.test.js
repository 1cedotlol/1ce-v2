// T123: upload portal per folder. In-memory database only; no PostgreSQL, R2 or users.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import {handleUploadPortal,portalClientIpV2,portalLimitsV2} from '../dist/upload-portal.js';
import {handleProjectSharing} from '../dist/project-sharing.js';

const OWNER=7,OTHER=11,MB=1024*1024,GIB=1024*MB;
const FOLDER='f0f0f0f0-1111-4222-8333-444455556666';
const sha=value=>createHash('sha256').update(value).digest('hex');
const hex=char=>char.repeat(64);

function portalDb({active=true,fileMb=150,submissionMb=500,quota=10*GIB,reserved=0}={}){
 const s={folders:[{id:FOLDER,user_id:OWNER,title:'Demos'}],portals:[],links:[],submissions:[],subFiles:[],
  files:[],beats:[],packs:[],packBeats:[],folderItems:[],events:[],rate:new Map(),quota,reserved,nextFile:500,
  objects:new Map(),leases:new Map()};
 const fileById=id=>s.files.find(f=>String(f.id)===String(id));
 if(active!==null)s.portals.push({folder_id:FOLDER,owner_id:OWNER,active,max_file_mb:fileMb,max_submission_mb:submissionMb});
 const rows=list=>({rows:list,rowCount:list.length});
 const sub=id=>s.submissions.find(x=>x.id===id);
 const db={state:s,calls:[],
  async query(sql,a=[]){
   db.calls.push({sql,args:a});
   const q=sql.replace(/\s+/g,' ').trim();
   if(/^(BEGIN|COMMIT|ROLLBACK|SELECT pg_advisory_xact_lock|CREATE )/.test(q))return rows([]);
   if(q.startsWith('INSERT INTO v2_api_rate_limits')){const key=a[0]+':'+a[1];const hits=(s.rate.get(key)||0)+1;s.rate.set(key,hits);return rows([{hits}]);}
   // Upload completion (same lease protocol as owner uploads)
   if(q.startsWith('INSERT INTO v2_upload_completion_leases')){
    const f=fileById(a[0]);if(!f||f.user_id!==a[2]||f.status!=='pending'||s.leases.has(String(a[0])))return rows([]);
    s.leases.set(String(a[0]),a[1]);return rows([{lease_token:a[1]}]);
   }
   if(q.startsWith('DELETE FROM v2_upload_completion_leases')){if(s.leases.get(String(a[0]))===a[1])s.leases.delete(String(a[0]));return rows([]);}
   if(q.startsWith("SELECT created_at>now()-interval '30 minutes' AS valid"))return rows(fileById(a[0])?.status==='pending'?[{valid:true}]:[]);
   if(q.startsWith('SELECT status FROM library_files'))return rows(fileById(a[0])?[{status:fileById(a[0]).status}]:[]);
   if(q.startsWith('SELECT object_key,status FROM library_files'))return rows(fileById(a[0])?[fileById(a[0])]:[]);
   if(q.startsWith('SELECT id,status FROM library_files'))return rows(fileById(a[0])?[fileById(a[0])]:[]);
   if(q.includes("UPDATE library_files SET object_key=$3,status='ready'")){
    const f=fileById(a[0]);if(!f||f.status!=='pending'||s.leases.get(String(a[0]))!==a[3])return rows([]);
    if(s.files.some(o=>o!==f&&o.user_id===f.user_id&&o.kind===f.kind&&o.sha256===f.sha256&&o.status==='ready')){const e=Error('duplicate ready sha');e.code='23505';throw e;}
    Object.assign(f,{status:'ready',object_key:a[2]});return rows([{id:f.id}]);
   }
   if(q.includes("UPDATE library_files SET status='failed'")){const f=fileById(a[0]);if(f&&s.leases.get(String(a[0]))===a[2]){f.status='failed';return rows([{id:f.id}]);}return rows([]);}
   if(q.includes('DELETE FROM library_files')&&q.includes('active_lease')){
    const f=fileById(a[0]);if(!f||s.leases.get(String(a[0]))!==a[2])return rows([]);
    s.files=s.files.filter(o=>o!==f);s.subFiles=s.subFiles.filter(x=>x.file_id!==String(f.id));// ON DELETE CASCADE
    return rows([{id:f.id}]);
   }
   if(q.startsWith('SELECT p.folder_id,p.owner_id,p.max_file_mb')){
    const link=s.links.find(l=>l.token_hash===a[0]);const p=link&&s.portals.find(x=>x.folder_id===link.folder_id&&x.active);
    const f=p&&s.folders.find(x=>x.id===p.folder_id&&x.user_id===p.owner_id);
    return rows(f?[{folder_id:p.folder_id,owner_id:p.owner_id,max_file_mb:p.max_file_mb,max_submission_mb:p.max_submission_mb,title:f.title}]:[]);
   }
   if(q.startsWith('SELECT username,name FROM account_users'))return rows([{username:'owner',name:'Owner'}]);
   if(q.startsWith('SELECT COALESCE(sum(byte_size)'))return rows([{reserved:String(s.reserved)}]);
   if(q.startsWith('SELECT storage_limit_bytes'))return rows([{storage_limit_bytes:s.quota}]);
   if(q.startsWith('SELECT count(*) FILTER (WHERE status=\'pending\''))return rows([{pending_count:s.files.filter(f=>f.status==='pending').length,reserved_bytes:String(s.reserved)}]);
   if(q.startsWith('INSERT INTO v2_portal_submissions')){
    s.submissions.push({id:a[0],folder_id:a[1],owner_id:a[2],ticket_hash:a[3],sender_name:a[4],sender_email:a[5],title:a[6],declared_files:a[7],declared_bytes:a[8],kind:null,project_id:null,status:'open'});
    return rows([]);
   }
   if(q.startsWith('SELECT id,title,declared_files')){
    const x=s.submissions.find(x=>x.id===a[0]&&x.owner_id===a[1]&&x.ticket_hash===a[2]&&x.folder_id===a[4]);
    return rows(x?[{...x,fresh:true}]:[]);
   }
   if(q.startsWith('SELECT count(*)::int AS files')){
    const mine=s.subFiles.filter(f=>f.submission_id===a[0]);
    return rows([{files:mine.length,bytes:String(mine.reduce((t,f)=>t+f.byte_size,0)),taken:mine.some(f=>f.position===a[1])}]);
   }
   if(q.startsWith('SELECT count(*)::int AS total FROM v2_portal_submission_files sf JOIN library_files'))
    return rows([{total:s.subFiles.filter(sf=>s.files.find(f=>f.id===Number(sf.file_id)&&f.status==='pending')).length}]);
   if(q.startsWith("SELECT id FROM library_files WHERE user_id=$1 AND kind=$2 AND sha256=$3 AND status='ready'"))
    return rows(s.files.filter(f=>f.user_id===a[0]&&f.kind===a[1]&&f.sha256===a[2]&&f.status==='ready').map(f=>({id:f.id})));
   if(q.startsWith('INSERT INTO library_files')){
    const id=s.nextFile++;s.files.push({id,user_id:a[0],kind:a[1],object_key:a[2],original_name:a[3],content_type:a[4],byte_size:a[5],status:'pending',sha256:a[6]});
    return rows([{id}]);
   }
   if(q.startsWith('INSERT INTO v2_portal_submission_files')){
    if(s.subFiles.some(f=>f.submission_id===a[0]&&(String(f.file_id)===String(a[1])||f.position===a[2])))return rows([]);
    s.subFiles.push({submission_id:a[0],file_id:String(a[1]),position:a[2],title:a[3],byte_size:a[4],beat_id:null,outcome:null});
    return rows([{file_id:a[1]}]);
   }
   if(q.startsWith('SELECT position,title,byte_size FROM v2_portal_submission_files'))
    return rows(s.subFiles.filter(f=>f.submission_id===a[0]&&f.file_id===String(a[1])));
   if(q.startsWith('SELECT id,kind,sha256,object_key,content_type,byte_size,status FROM library_files'))
    return rows(s.files.filter(f=>String(f.id)===String(a[0])&&f.user_id===a[1]));
   if(q.startsWith('SELECT beat_id,outcome FROM v2_portal_submission_files'))
    return rows(s.subFiles.filter(f=>f.submission_id===a[0]&&f.file_id===String(a[1])));
   if(q.startsWith("SELECT 1 FROM library_files WHERE id=$1 AND user_id=$2 AND kind='audio' AND status='ready'"))
    return rows(s.files.filter(f=>String(f.id)===String(a[0])&&f.user_id===a[1]&&f.status==='ready'));
   if(q.startsWith('SELECT 1 FROM library_packs WHERE id=$1'))return rows(s.packs.filter(p=>p.id===a[0]&&!p.deleted_at));
   if(q.startsWith('SELECT 1 FROM library_beats WHERE id=$1'))return rows(s.beats.filter(b=>b.id===a[0]&&!b.deleted_at));
   if(q.startsWith('SELECT id,deleted_at FROM library_beats WHERE user_id=$1 AND audio_file_id=$2'))
    return rows(s.beats.filter(b=>b.user_id===a[0]&&String(b.audio_file_id)===String(a[1])));
   if(q.startsWith('INSERT INTO library_beats')){s.beats.push({id:a[0],user_id:a[1],title:a[2],audio_file_id:a[3],library_visible:a[4]});return rows([]);}
   if(q.startsWith('INSERT INTO library_packs')){s.packs.push({id:a[0],user_id:a[1],title:a[2]});return rows([]);}
   if(q.startsWith('INSERT INTO library_pack_beats')){s.packBeats.push({pack_id:a[0],beat_id:a[1],position:a[2]});return rows([]);}
   if(q.startsWith('UPDATE v2_portal_submissions SET kind')){Object.assign(sub(a[0]),{kind:a[1],project_id:a[2]});return rows([]);}
   if(q.startsWith('SELECT 1 FROM library_folders WHERE id=$1 AND user_id=$2')||q.startsWith('SELECT id FROM library_folders WHERE id=$1 AND user_id=$2'))
    return rows(s.folders.filter(f=>f.id===a[0]&&f.user_id===a[1]).map(f=>({id:f.id})));
   if(q.startsWith('INSERT INTO library_folder_items')){s.folderItems.push({folder_id:a[0],user_id:a[1],kind:a[2],project_id:a[3]});return rows([]);}
   if(q.startsWith('INSERT INTO v2_share_events')){s.events.push({owner_id:a[0],kind:a[1],project_id:a[2],event:'upload'});return rows([]);}
   if(q.startsWith('UPDATE v2_portal_submission_files SET beat_id')){
    const f=s.subFiles.find(f=>f.submission_id===a[0]&&f.file_id===String(a[1]));Object.assign(f,{beat_id:a[2],outcome:a[3]});return rows([]);
   }
   if(q.startsWith('SELECT count(*) FILTER (WHERE outcome IS NOT NULL)::int AS received'))
    return rows([{received:s.subFiles.filter(f=>f.submission_id===a[0]&&f.outcome).length}]);
   if(q.startsWith('DELETE FROM v2_portal_submission_files WHERE submission_id=$1 AND file_id=$2')){
    s.subFiles=s.subFiles.filter(f=>!(f.submission_id===a[0]&&f.file_id===String(a[1])));return rows([]);
   }
   if(q.startsWith("UPDATE v2_portal_submissions SET status='done'")){sub(a[0]).status='done';return rows([]);}
   // Owner routes
   if(q.startsWith('SELECT active,max_file_mb,max_submission_mb,(SELECT count(*)'))
    return rows(s.portals.filter(p=>p.folder_id===a[0]&&p.owner_id===a[1]).map(p=>({...p,links:s.links.filter(l=>l.folder_id===p.folder_id).length})));
   if(q.startsWith('SELECT s.id,s.sender_name'))return rows(s.submissions.filter(x=>x.owner_id===a[0]&&x.folder_id===a[1]&&x.project_id).map(x=>({...x,files:1})));
   if(q.startsWith('SELECT active,max_file_mb,max_submission_mb FROM v2_folder_portals'))return rows(s.portals.filter(p=>p.folder_id===a[0]&&p.owner_id===a[1]));
   if(q.startsWith('INSERT INTO v2_folder_portals')){
    const current=s.portals.find(p=>p.folder_id===a[0]);
    if(!current)s.portals.push({folder_id:a[0],owner_id:a[1],active:a.length===5?a[2]:true,max_file_mb:a.length===5?a[3]:a[2],max_submission_mb:a.length===5?a[4]:a[3]});
    else if(q.includes('DO UPDATE')&&current.owner_id===a[1])Object.assign(current,{active:a[2],max_file_mb:a[3],max_submission_mb:a[4]});
    return rows([]);
   }
   if(q.startsWith('DELETE FROM v2_folder_portal_links WHERE folder_id=$1 AND owner_id=$2 AND token_hash IN')){
    const mine=s.links.filter(l=>l.folder_id===a[0]&&l.owner_id===a[1]).reverse().slice(a[2]);
    s.links=s.links.filter(l=>!mine.includes(l));return rows([]);
   }
   if(q.startsWith('INSERT INTO v2_folder_portal_links')){s.links.push({token_hash:a[0],folder_id:a[1],owner_id:a[2]});return rows([]);}
   if(q.startsWith('DELETE FROM v2_folder_portal_links')){const before=s.links.length;s.links=s.links.filter(l=>!(l.folder_id===a[0]&&l.owner_id===a[1]));return {rows:[],rowCount:before-s.links.length};}
   throw Error('Unexpected SQL in test: '+q.slice(0,120));
  },
  async connect(){return {query:(sql,args)=>db.query(sql,args),release(){}};}
 };
 return db;
}
const signUrl=async(_s3,command)=>'https://acct.r2.cloudflarestorage.com/unit/'+command.input.Key+'?sig=1';
// Private bucket fake: HEAD, conditional COPY, ranged GET (magic bytes + SHA-256 check) and DELETE.
function fakeS3(objects){
 const missing=()=>{const e=Error('Not found');e.name='NotFound';return e;};
 return {async send(command){
  const kind=command.constructor.name,key=command.input.Key,object=objects.get(key);
  if(kind==='HeadObjectCommand'){if(!object)throw missing();return {ContentLength:object.bytes.length,ContentType:object.type,ETag:'"'+sha(object.bytes)+'"'};}
  if(kind==='CopyObjectCommand'){const src=objects.get(command.input.CopySource.split('/').slice(1).join('/'));if(!src)throw missing();objects.set(key,{...src});return {};}
  if(kind==='GetObjectCommand'){
   if(!object)throw missing();
   const range=/^bytes=(\d+)-(\d+)$/.exec(command.input.Range||'');
   const bytes=range?object.bytes.subarray(Number(range[1]),Number(range[2])+1):object.bytes;
   return {Body:Readable.from([bytes]),ContentLength:bytes.length,ContentRange:range?'bytes '+range[1]+'-'+range[2]+'/'+object.bytes.length:undefined};
  }
  if(kind==='DeleteObjectCommand'){objects.delete(key);return {};}
  throw Error('Unexpected storage command '+kind);
 }};
}
// A small valid MP3 (empty ID3 tag + two MPEG-1 Layer III frames); n makes the bytes unique.
const mp3Bytes=n=>{const frame=()=>{const f=Buffer.alloc(417,0);Buffer.from([0xff,0xfb,0x90,0x64]).copy(f,0);return f;};const one=frame();one[200]=n;return Buffer.concat([Buffer.from([0x49,0x44,0x33,4,0,0,0,0,0,0]),one,frame()]);};
async function call(db,path,{method='GET',viewer=null,body,ip='203.0.113.5'}={}){
 const req=Readable.from(body===undefined?[]:[JSON.stringify(body)]);
 req.method=method;req.headers={'x-forwarded-for':ip};req.url=path;
 const res={status:0,chunks:[],writeHead(status){this.status=status;},end(chunk){if(chunk)this.chunks.push(Buffer.from(chunk));}};
 const handled=await handleUploadPortal(req,res,path,db,async()=>viewer===null?null:{id:viewer},{storageFactory:()=>({s3:fakeS3(db.state.objects),bucket:'unit'}),signUrl});
 let json=null;try{json=JSON.parse(Buffer.concat(res.chunks).toString('utf8'));}catch{}
 return {handled,status:res.status,body:json};
}
async function openPortal(db){
 const link=await call(db,'/api/library/folders/'+FOLDER+'/portal/links',{method:'POST',viewer:OWNER});
 assert.equal(link.status,201);
 return '/api/public/portal/'+link.body.token;
}
const mp3=(name,size)=>({name,size});
async function startSubmission(db,base,files,extra={}){
 return call(db,base+'/submissions',{method:'POST',body:{name:'Ana Lima',email:'ana@example.com',files,...extra},...extra.options});
}

test('only the folder owner manages the portal; off or reset links stop senders',async()=>{
 const db=portalDb({active:null});
 assert.equal((await call(db,'/api/library/folders/'+FOLDER+'/portal')).status,401);
 assert.equal((await call(db,'/api/library/folders/'+FOLDER+'/portal',{viewer:OTHER})).status,404);
 assert.equal((await call(db,'/api/library/folders/'+FOLDER+'/portal/links',{method:'POST',viewer:OTHER})).status,404);
 assert.equal((await call(db,'/api/library/folders/'+FOLDER+'/portal',{method:'PATCH',viewer:OTHER,body:{active:false}})).status,404);
 assert.equal(db.state.links.length,0);
 const base=await openPortal(db);
 const open=await call(db,base);
 assert.equal(open.status,200);
 assert.equal(open.body.folder.title,'Demos');
 assert.deepEqual(open.body.limits.types,['mp3','wav','zip']);
 assert.equal((await call(db,'/api/library/folders/'+FOLDER+'/portal',{method:'PATCH',viewer:OWNER,body:{active:false}})).status,200);
 assert.equal((await call(db,base)).status,404,'portal off');
 assert.equal((await startSubmission(db,base,[mp3('a.mp3',MB)])).status,404,'portal off refuses sends');
 assert.equal(db.state.submissions.length,0);
 assert.equal((await call(db,'/api/library/folders/'+FOLDER+'/portal',{method:'PATCH',viewer:OWNER,body:{active:true}})).status,200);
 assert.equal((await call(db,base)).status,200);
 assert.equal((await call(db,'/api/library/folders/'+FOLDER+'/portal',{method:'PATCH',viewer:OWNER,body:{maxFileMb:200}})).status,400,'above the 150 MB file cap');
 assert.equal((await call(db,'/api/library/folders/'+FOLDER+'/portal',{method:'PATCH',viewer:OWNER,body:{maxFileMb:100,maxSubmissionMb:50}})).status,400,'per send below per file');
 assert.equal((await call(db,'/api/library/folders/'+FOLDER+'/portal/links',{method:'DELETE',viewer:OWNER})).status,200);
 assert.equal((await call(db,base)).status,404,'reset links');
 assert.equal((await call(db,'/api/public/portal/short')).status,404);
});

test('senders can send only MP3/WAV, within the per-file and per-send limits',async()=>{
 const db=portalDb({fileMb:10,submissionMb:25});
 const base=await openPortal(db);
 const refuse=async(files,status,extra)=>assert.equal((await startSubmission(db,base,files,extra)).status,status,JSON.stringify(files).slice(0,80));
 await refuse([mp3('setup.exe',MB)],415);
 await refuse([mp3('beats.zip',MB)],415);
 await refuse([mp3('cover.png',MB)],415);
 await refuse([mp3('big.wav',11*MB)],413);
 await refuse([mp3('a.mp3',9*MB),mp3('b.mp3',9*MB),mp3('c.mp3',9*MB)],413);
 await refuse(Array.from({length:51},(_,i)=>mp3(i+'.mp3',1000)),400);
 await refuse([mp3('a.mp3',MB)],400,{name:'  '});
 await refuse([mp3('a.mp3',MB)],400,{email:'not-an-email'});
 assert.equal(db.state.submissions.length,0);
 const started=await startSubmission(db,base,[mp3('a.mp3',8*MB),mp3('b.wav',8*MB)],{email:''});
 assert.equal(started.status,201);
 assert.equal(db.state.submissions[0].sender_email,null);
 assert.notEqual(db.state.submissions[0].ticket_hash,started.body.ticket,'only the ticket hash is stored');
 const files=base+'/submissions/'+started.body.id+'/files';
 const send=(body)=>call(db,files,{method:'POST',body:{ticket:started.body.ticket,sha256:hex('a'),...body}});
 assert.equal((await send({name:'a.mp3',contentType:'audio/wav',size:MB,position:0})).status,415,'MIME must match the extension');
 assert.equal((await send({name:'a.zip',contentType:'application/zip',size:MB,position:0})).status,415);
 assert.equal((await send({name:'a.mp3',contentType:'audio/mpeg',size:11*MB,position:0})).status,413);
 assert.equal((await send({name:'a.mp3',contentType:'audio/mpeg',size:MB,position:2})).status,400,'only the declared files');
 const first=await send({name:'a.mp3',contentType:'audio/mpeg',size:9*MB,position:0});
 assert.equal(first.status,200);
 assert.match(first.body.uploadUrl,/r2\.cloudflarestorage\.com/);
 const pending=db.state.files[0];
 assert.equal(pending.user_id,OWNER,'stored in the owner account');
 assert.match(pending.object_key,new RegExp('^staging/users/'+OWNER+'/assets/audio/'));
 assert.equal((await send({name:'b.wav',contentType:'audio/wav',size:9*MB,position:1,sha256:hex('b')})).status,413,'more than declared for this send');
 assert.equal((await call(db,files,{method:'POST',body:{ticket:'x'.repeat(43),name:'b.wav',contentType:'audio/wav',size:MB,position:1,sha256:hex('b')}})).status,404,'wrong ticket');
});

test('rate limits apply per link token and per client IP (last proxy hop)',async()=>{
 const db=portalDb();
 const base=await openPortal(db);
 const one=[mp3('a.mp3',MB)];
 for(let i=0;i<portalLimitsV2.ipSubmissions;i++)assert.equal((await startSubmission(db,base,one,{options:{ip:'198.51.100.7'}})).status,201);
 assert.equal((await startSubmission(db,base,one,{options:{ip:'198.51.100.7'}})).status,429,'per IP');
 assert.equal((await startSubmission(db,base,one,{options:{ip:'10.0.0.1, 198.51.100.7'}})).status,429,'a spoofed first hop does not reset the limit');
 assert.equal((await startSubmission(db,base,one,{options:{ip:'198.51.100.8'}})).status,201,'another IP still sends');
 // Fresh IPs every time: only the per-token budget can stop them.
 let status=201,ip=20;
 while(status===201&&ip<200)status=(await startSubmission(db,base,one,{options:{ip:'192.0.2.'+(ip++)}})).status;
 assert.equal(status,429,'per token');
 assert.ok(db.state.submissions.length<=portalLimitsV2.tokenSubmissions);
 assert.equal(portalClientIpV2({headers:{'x-forwarded-for':'2001:db8:1:2:3:4:5:6'}}),'2001:db8:1:2::/64');
 assert.equal(portalClientIpV2({headers:{'x-forwarded-for':'2001:db8::9'}}),'2001:db8:0:0::/64');
 assert.equal(portalClientIpV2({headers:{},socket:{remoteAddress:'::ffff:203.0.113.9'}}),'203.0.113.9');
});

test('T228 the limit key is X-Real-IP, with a safe fallback and never the first hop',()=>{
 const socket={remoteAddress:'100.64.0.2'},of=headers=>portalClientIpV2({headers,socket});
 // Two visitors behind the same proxy have their own limits; the same visitor behind two proxies has one.
 assert.equal(of({'x-real-ip':'203.0.113.5','x-forwarded-for':'203.0.113.5, 152.233.0.9'}),'203.0.113.5');
 assert.equal(of({'x-real-ip':'203.0.113.5','x-forwarded-for':'203.0.113.5, 152.233.0.10'}),'203.0.113.5');
 assert.equal(of({'x-real-ip':'203.0.113.6','x-forwarded-for':'203.0.113.6, 152.233.0.9'}),'203.0.113.6');
 assert.equal(of({'x-real-ip':' 203.0.113.5 ','x-forwarded-for':'198.51.100.1, 152.233.0.9'}),'203.0.113.5','what the caller wrote is not used');
 // IPv6 by /64, in any spelling; an IPv4 address written as IPv6 is that IPv4 address.
 for(const value of ['2001:db8:1:2:3:4:5:6','2001:DB8:1:2::9','2001:0db8:0001:0002:ffff::'])assert.equal(of({'x-real-ip':value}),'2001:db8:1:2::/64',value);
 assert.equal(of({'x-real-ip':'2001:db8:1:3::1'}),'2001:db8:1:3::/64');
 for(const value of ['::ffff:203.0.113.5','::ffff:cb00:7105','::FFFF:203.0.113.5'])assert.equal(of({'x-real-ip':value}),'203.0.113.5',value);
 // Missing, broken or more than one: the last hop, then the connection. Never the first hop.
 for(const value of [undefined,'','unknown','203.0.113.5, 203.0.113.6','203.0.113.5:443','203.0.113.500','[2001:db8::1]',"1' OR 1=1",['203.0.113.5','203.0.113.6']]){
  assert.equal(of({'x-real-ip':value,'x-forwarded-for':'198.51.100.1, 152.233.0.9'}),'152.233.0.9',String(value));
  assert.equal(of({'x-real-ip':value,'x-forwarded-for':'198.51.100.1, not-an-address'}),'100.64.0.2',String(value));
  assert.equal(of({'x-real-ip':value}),'100.64.0.2',String(value));
 }
 assert.equal(portalClientIpV2({headers:{'x-real-ip':'nope'}}),'unknown');
});

test('a full owner quota refuses the send before anything is stored',async()=>{
 const db=portalDb({quota:GIB,reserved:GIB-MB});
 const base=await openPortal(db);
 const denied=await startSubmission(db,base,[mp3('a.mp3',2*MB)]);
 assert.equal(denied.status,507);
 assert.doesNotMatch(denied.body.error,/\d/,'does not reveal the owner storage numbers');
 assert.equal(db.state.submissions.length,0);
 // Quota filled while the send runs: the file reservation is refused too.
 db.state.reserved=0;
 const started=await startSubmission(db,base,[mp3('a.mp3',2*MB)]);
 assert.equal(started.status,201);
 db.state.reserved=GIB-MB;
 const file=await call(db,base+'/submissions/'+started.body.id+'/files',{method:'POST',body:{ticket:started.body.ticket,name:'a.mp3',contentType:'audio/mpeg',size:2*MB,position:0,sha256:hex('c')}});
 assert.equal(file.status,507);
 assert.equal(db.state.files.length,0);
});

test('senders share a few pending slots so the owner can still upload',async()=>{
 const db=portalDb();
 const base=await openPortal(db);
 const started=await startSubmission(db,base,Array.from({length:6},(_,i)=>mp3(i+'.mp3',MB)));
 const send=i=>call(db,base+'/submissions/'+started.body.id+'/files',{method:'POST',body:{ticket:started.body.ticket,name:i+'.mp3',contentType:'audio/mpeg',size:MB,position:i,sha256:hex(String(i))}});
 for(let i=0;i<portalLimitsV2.maxPendingPerOwner;i++)assert.equal((await send(i)).status,200);
 assert.equal((await send(5)).status,429);
});

const OWNER_BEAT='b0b0b0b0-1111-4222-8333-444455556666';
// Audio the owner already has: verified (ready, with its beat) or still uploading (pending).
function ownerFile(db,bytes,{status='ready'}={}){
 const id=db.state.nextFile++;
 const object_key=status==='ready'?'users/'+OWNER+'/assets/audio/verified/'+randomUUID()+'.mp3':'staging/users/'+OWNER+'/assets/audio/'+randomUUID()+'.mp3';
 db.state.files.push({id,user_id:OWNER,kind:'audio',object_key,original_name:'mine.mp3',content_type:'audio/mpeg',byte_size:bytes.length,status,sha256:sha(bytes)});
 db.state.objects.set(object_key,{bytes,type:'audio/mpeg'});
 if(status==='ready')db.state.beats.push({id:OWNER_BEAT,user_id:OWNER,title:'Mine',audio_file_id:id,library_visible:true});
 return {...db.state.files.at(-1)};
}
const initFile=(db,base,started,file,position)=>call(db,base+'/submissions/'+started.body.id+'/files',{method:'POST',
 body:{ticket:started.body.ticket,name:file.name,contentType:'audio/mpeg',size:file.bytes.length,position,sha256:sha(file.bytes)}});
const putBytes=(db,fileId,bytes)=>db.state.objects.set(db.state.files.find(f=>String(f.id)===String(fileId)).object_key,{bytes,type:'audio/mpeg'});
const completeFile=(db,base,started,fileId)=>call(db,base+'/submissions/'+started.body.id+'/files/'+fileId+'/complete',{method:'POST',body:{ticket:started.body.ticket}});
// What the browser does for each file: reserve, PUT the real bytes to the signed key, complete; then finish.
async function sendFiles(db,base,files){
 const started=await startSubmission(db,base,files.map(f=>mp3(f.name,f.bytes.length)));
 assert.equal(started.status,201);
 const inits=[],out=[];
 for(const [index,file] of files.entries()){
  const init=await initFile(db,base,started,file,index);
  assert.equal(init.status,200,JSON.stringify(init.body));inits.push(init.body);
  putBytes(db,init.body.fileId,file.bytes);
  const done=await completeFile(db,base,started,init.body.fileId);
  assert.equal(done.status,200,JSON.stringify(done.body));out.push(done.body);
 }
 const finish=await call(db,base+'/submissions/'+started.body.id+'/finish',{method:'POST',body:{ticket:started.body.ticket}});
 assert.equal(finish.status,200);
 return {started,inits,out,finish};
}
const outcomes=(db,started)=>db.state.subFiles.filter(f=>f.submission_id===started.body.id).sort((x,y)=>x.position-y.position).map(f=>f.outcome);

test('one file becomes a beat in the folder, submitted by the sender, with one notification',async()=>{
 const db=portalDb();
 const base=await openPortal(db);
 const {started,out,finish}=await sendFiles(db,base,[{name:'Night_drive.mp3',bytes:mp3Bytes(1)}]);
 assert.deepEqual(out[0],{ok:true,received:true});
 assert.deepEqual(outcomes(db,started),['added']);
 assert.equal(db.state.files[0].status,'ready');
 assert.match(db.state.files[0].object_key,new RegExp('^users/'+OWNER+'/assets/audio/verified/'),'verified bytes moved to a never-signed key');
 assert.equal(db.state.beats.length,1);
 assert.equal(db.state.beats[0].title,'Night drive');
 assert.equal(db.state.beats[0].library_visible,true);
 assert.deepEqual(db.state.folderItems,[{folder_id:FOLDER,user_id:OWNER,kind:'beat',project_id:db.state.beats[0].id}]);
 assert.equal(db.state.events.length,1);
 assert.equal(db.state.submissions[0].project_id,db.state.beats[0].id,'"Submitted by" reads this row');
 assert.deepEqual(finish.body,{ok:true,received:1});
 assert.equal(db.state.submissions[0].status,'done');
 const closed=await call(db,base+'/submissions/'+started.body.id+'/files',{method:'POST',body:{ticket:started.body.ticket,name:'b.mp3',contentType:'audio/mpeg',size:MB,position:0,sha256:hex('z')}});
 assert.equal(closed.status,410,'a finished send takes no more files');
});

test('several files become one pack with hidden tracks; owner audio never joins it',async()=>{
 const db=portalDb();
 const base=await openPortal(db);
 const mine=ownerFile(db,mp3Bytes(1));
 const {started,out,finish}=await sendFiles(db,base,[{name:'one.mp3',bytes:mp3Bytes(1)},{name:'two.mp3',bytes:mp3Bytes(2)},{name:'three.mp3',bytes:mp3Bytes(3)}]);
 assert.ok(out.every(x=>x.ok===true&&x.received===true&&Object.keys(x).length===2));
 assert.deepEqual(outcomes(db,started),['duplicate','added','added'],'outcome is kept for the owner only');
 assert.equal(db.state.packs.length,1);
 assert.equal(db.state.packs[0].title,'Files from Ana Lima');
 assert.equal(db.state.beats.length,3,'the owner beat stays, two are new');
 assert.equal(db.state.beats.find(b=>b.id===OWNER_BEAT).library_visible,true,'owner beat unchanged');
 assert.ok(db.state.beats.filter(b=>b.id!==OWNER_BEAT).every(b=>b.library_visible===false));
 assert.ok(db.state.packBeats.every(x=>x.beat_id!==OWNER_BEAT),'owner beat is not in the sender pack');
 assert.deepEqual(db.state.packBeats.map(x=>x.position),[1,2]);
 assert.equal(db.state.files.filter(f=>f.sha256===mine.sha256).length,1,'the duplicate upload was discarded');
 assert.equal(db.state.folderItems.length,1);
 assert.equal(db.state.folderItems[0].kind,'pack');
 assert.equal(db.state.events.length,1);
 assert.deepEqual(finish.body,{ok:true,received:3});
});

test('a single file the owner already has adds nothing and notifies nobody',async()=>{
 const db=portalDb();
 const base=await openPortal(db);
 ownerFile(db,mp3Bytes(1));
 const {started,out,finish}=await sendFiles(db,base,[{name:'one.mp3',bytes:mp3Bytes(1)}]);
 assert.deepEqual(out[0],{ok:true,received:true});
 assert.deepEqual(outcomes(db,started),['duplicate']);
 assert.equal(db.state.beats.length,1);
 assert.equal(db.state.folderItems.length,0);
 assert.equal(db.state.events.length,0);
 assert.deepEqual(finish.body,{ok:true,received:1});
});

test('the hash of an owner READY file never reuses it: new reservation, bytes required',async()=>{
 const db=portalDb();
 const base=await openPortal(db);
 const mine=ownerFile(db,mp3Bytes(7));
 const started=await startSubmission(db,base,[mp3('copy.mp3',mine.byte_size)]);
 const init=await initFile(db,base,started,{name:'copy.mp3',bytes:mp3Bytes(7)},0);
 assert.equal(init.status,200);
 assert.deepEqual(Object.keys(init.body).sort(),['expiresIn','fileId','uploadUrl'],'no reused flag, no owner id');
 assert.notEqual(init.body.fileId,String(mine.id));
 const reserved=db.state.files.find(f=>String(f.id)===init.body.fileId);
 assert.equal(reserved.status,'pending');
 assert.match(reserved.object_key,new RegExp('^staging/users/'+OWNER+'/assets/audio/'));
 assert.ok(init.body.uploadUrl.includes(reserved.object_key)&&!init.body.uploadUrl.includes(mine.object_key),'signed for the new staging key only');
 // Only the declared hash, no bytes: nothing completes.
 const noBytes=await completeFile(db,base,started,init.body.fileId);
 assert.equal(noBytes.status,409);
 assert.equal(outcomes(db,started)[0],null);
 // Other bytes under the owner's hash: rejected by the checksum.
 putBytes(db,init.body.fileId,mp3Bytes(8));
 const wrong=await completeFile(db,base,started,init.body.fileId);
 assert.equal(wrong.status,422);
 assert.equal(reserved.status,'failed');
 assert.equal(db.state.files.find(f=>f.id===mine.id).status,'ready','owner file untouched');
 assert.equal(db.state.beats.length,1);
 assert.equal(db.state.events.length,0);
});

test('the hash of an owner PENDING file never reuses it: another key and its own PUT',async()=>{
 const db=portalDb();
 const base=await openPortal(db);
 const mine=ownerFile(db,mp3Bytes(9),{status:'pending'});
 const bytes=mp3Bytes(9);
 const started=await startSubmission(db,base,[mp3('same.mp3',bytes.length)]);
 const init=await initFile(db,base,started,{name:'same.mp3',bytes},0);
 assert.equal(init.status,200);
 assert.deepEqual(Object.keys(init.body).sort(),['expiresIn','fileId','uploadUrl']);
 assert.notEqual(init.body.fileId,String(mine.id));
 const reserved=db.state.files.find(f=>String(f.id)===init.body.fileId);
 assert.notEqual(reserved.object_key,mine.object_key);
 assert.ok(!init.body.uploadUrl.includes(mine.object_key),'the owner staging key is never signed for a sender');
 assert.deepEqual(db.state.files.find(f=>f.id===mine.id),{...mine},'owner pending row untouched');
 putBytes(db,init.body.fileId,bytes);
 const done=await completeFile(db,base,started,init.body.fileId);
 assert.deepEqual(done.body,{ok:true,received:true});
 assert.equal(reserved.status,'ready');
 assert.equal(db.state.files.find(f=>f.id===mine.id).status,'pending');
});

test('senders get the same answers for new audio and audio the owner already has',async()=>{
 const run=async(ownerHasIt)=>{
  const db=portalDb();
  const base=await openPortal(db);
  if(ownerHasIt)ownerFile(db,mp3Bytes(5));
  const result=await sendFiles(db,base,[{name:'track.mp3',bytes:mp3Bytes(5)}]);
  return {db,...result};
 };
 const fresh=await run(false),dup=await run(true);
 assert.deepEqual(outcomes(fresh.db,fresh.started),['added']);
 assert.deepEqual(outcomes(dup.db,dup.started),['duplicate']);
 const shape=body=>Object.fromEntries(Object.entries(body).map(([key,value])=>[key,key==='fileId'||key==='uploadUrl'?typeof value:value]));
 assert.deepEqual(dup.inits.map(shape),fresh.inits.map(shape),'init');
 assert.deepEqual(dup.out,fresh.out,'complete');
 assert.deepEqual(dup.finish.body,fresh.finish.body,'finish');
 assert.deepEqual(fresh.out,[{ok:true,received:true}]);
});

test('the bell and Activity show the sender name for portal uploads',async()=>{
 const rows=[{id:1,event:'upload',kind:'beat',project_id:'b1',beat_id:null,seconds:null,duration:null,created_at:'2026-12-05T10:00:00Z',viewer_username:null,viewer_name:null,project_title:'Night drive',beat_title:null,sender_name:'Ana Lima'}];
 const db={async query(sql){if(sql.includes('FROM v2_share_events e'))return {rows,rowCount:1};return {rows:[],rowCount:0};},async connect(){return {query:this.query,release(){}};}};
 const req=Readable.from([]);req.method='GET';req.headers={};req.url='/api/notifications';
 const res={status:0,chunks:[],writeHead(status){this.status=status;},end(chunk){if(chunk)this.chunks.push(Buffer.from(chunk));}};
 await handleProjectSharing(req,res,'/api/notifications',db,async()=>({id:OWNER}));
 const body=JSON.parse(Buffer.concat(res.chunks).toString('utf8'));
 assert.equal(res.status,200);
 assert.deepEqual(body.items[0].viewer,{username:null,name:'Ana Lima'});
 assert.equal(body.items[0].event,'upload');
});
