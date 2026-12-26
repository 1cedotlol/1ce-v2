// T205 one download for a whole share link: the compiled route over HTTP with a
// disposable PostgreSQL and a storage made of memory. What the file holds, who
// is refused, that a WAV never leaves (its MP3 copy does), and what the owner sees counted.
// Only runs against a throwaway database:
//  - CI: S2_TEST_DATABASE_URL (localhost, onece_s2_ci); a fresh onece_t205_ci is created.
//  - Local: T205_LOCAL_DATABASE_URL (localhost) pointing at an EMPTY database.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {createServer,request} from 'node:http';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import {Readable} from 'node:stream';
import pg from 'pg';

const local=process.env.T205_LOCAL_DATABASE_URL;
const ci=process.env.S2_TEST_DATABASE_URL;
const isLocalHost=url=>['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
let databaseUrl;
if(local){
 const url=new URL(local);
 if(!['postgres:','postgresql:'].includes(url.protocol)||!isLocalHost(url))throw Error('Refusing non-local T205 database');
 databaseUrl=local;
}else{
 const url=ci?new URL(ci):null;
 if(process.env.CI!=='true'||process.env.GITHUB_ACTIONS!=='true'||!url||!isLocalHost(url)||url.pathname!=='/onece_s2_ci')
  throw Error('Refusing non-disposable PostgreSQL T205 run');
 const admin=new pg.Client({connectionString:ci});
 await admin.connect();
 await admin.query('DROP DATABASE IF EXISTS onece_t205_ci');
 await admin.query('CREATE DATABASE onece_t205_ci');
 await admin.end();
 url.pathname='/onece_t205_ci';
 databaseUrl=url.toString();
}
const sha=value=>createHash('sha256').update(String(value)).digest('hex');
const db=new pg.Pool({connectionString:databaseUrl,max:4});
if((await db.query("SELECT to_regclass('public.account_users') AS t")).rows[0].t)throw Error('T205 needs an empty database');
const migrations=resolve(dirname(fileURLToPath(import.meta.url)),'../../../history/database');
for(const name of readdirSync(migrations).filter(name=>/^\d{3}_.*\.sql$/.test(name)&&!name.includes('safe_psql')).sort())
 await db.query(readFileSync(resolve(migrations,name),'utf8'));

const WEB='https://web.t205.invalid';
process.env.WEB_ORIGIN=WEB;
process.env.FFMPEG_PATH='t205-no-converter'; // a WAV without a saved copy cannot be converted here
const {handleProjectSharing,hashSharePasswordV2}=await import('../dist/project-sharing.js');
const {handlePrivateLibraryMetadataRead}=await import('../dist/library-read-metadata.js');

let checks=0;
const eq=(actual,expected,message)=>{checks++;assert.equal(actual,expected,message);};
const same=(actual,expected,message)=>{checks++;assert.deepEqual(actual,expected,message);};

// ---------- Seed ----------
const objects=new Map();let reads=0,open=0,hold=null;
const storage={bucket:'t205',s3:{async send(command){
 const bytes=objects.get(command.input.Key);reads++;
 if(hold?.key===command.input.Key)await hold.until;
 if(!bytes)throw Error('NoSuchKey');
 open++;
 return {Body:Readable.from((async function*(){try{for(let at=0;at<bytes.length;at+=65536)yield bytes.subarray(at,at+65536);}finally{open--;}})(),{objectMode:false})};
}}};
const account=async username=>Number((await db.query('INSERT INTO account_users(email,email_verified,name,username) VALUES($1,true,$2,$2) RETURNING id',[username+'@t205.invalid',username])).rows[0].id);
const owner=await account('alice_t205');
async function beat(title,{ext='mp3',bytes=randomBytes(150_000),user=owner}={}){
 const id=randomUUID(),key=`users/${user}/assets/audio/verified/${randomUUID()}.${ext}`;
 objects.set(key,bytes);
 const file=(await db.query(`INSERT INTO library_files(user_id,kind,object_key,original_name,content_type,byte_size,status,sha256)
  VALUES($1,'audio',$2,$3,$4,$5,'ready',$6) RETURNING id`,[user,key,'Test.'+ext,ext==='wav'?'audio/wav':'audio/mpeg',bytes.length,sha(key)])).rows[0].id;
 await db.query('INSERT INTO library_beats(id,user_id,title,audio_file_id) VALUES($1,$2,$3,$4)',[id,user,title,file]);
 return {id,key,bytes};
}
async function pack(title,beats){
 const id=randomUUID();
 await db.query('INSERT INTO library_packs(id,user_id,title) VALUES($1,$2,$3)',[id,owner,title]);
 for(const [position,item] of beats.entries())await db.query('INSERT INTO library_pack_beats(pack_id,beat_id,position) VALUES($1,$2,$3)',[id,item.id,position]);
 return id;
}
async function link(kind,id){
 const token=randomBytes(32).toString('base64url');
 await db.query('INSERT INTO v2_project_share_links(token_hash,owner_id,kind,project_id) VALUES($1,$2,$3,$4)',[sha(token),owner,kind,id]);
 return token;
}
async function settings(kind,id,values){
 const row={link_active:true,password_hash:null,password_version:1,downloads:'all',download_access:'free',...values};
 await db.query(`INSERT INTO v2_project_share_settings(owner_id,kind,project_id,link_active,password_hash,password_version,downloads,download_access) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
  ON CONFLICT(owner_id,kind,project_id) DO UPDATE SET link_active=EXCLUDED.link_active,password_hash=EXCLUDED.password_hash,downloads=EXCLUDED.downloads,download_access=EXCLUDED.download_access`,
  [owner,kind,id,row.link_active,row.password_hash,row.password_version,row.downloads,row.download_access]);
}
const night=await beat('Night Drive'),moon=await beat('Coração: lua 🌙',{bytes:randomBytes(300_001)}),master=await beat('Master',{ext:'wav'});
// A WAV with its MP3 copy already made (T206), and one that cannot be converted.
const copy={key:`users/${owner}/assets/audio/verified/${randomUUID()}.mp3`,bytes:randomBytes(90_000)};
objects.set(copy.key,copy.bytes);
await db.query('INSERT INTO library_public_mp3s(audio_file_id,user_id,object_key,byte_size) SELECT audio_file_id,user_id,$2,$3 FROM library_beats WHERE id=$1',[master.id,copy.key,copy.bytes.length]);
const broken=await beat('Broken',{ext:'wav'});
const winter=await pack('Winter / Loops',[night,master,moon]);
const token=await link('pack',winter);

let viewer=null;
const server=createServer((req,res)=>{
 const {pathname}=new URL(req.url,'http://localhost');
 handleProjectSharing(req,res,pathname,db,async()=>viewer===null?null:{id:viewer},{storageFactory:()=>storage,mp3WaitMs:300})
  .catch(()=>{if(res.headersSent)res.destroy();else{res.writeHead(503);res.end('{}');}});
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
const base='http://127.0.0.1:'+server.address().port;
const BROWSER={Accept:'text/html,application/xhtml+xml','User-Agent':'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Instagram 300.0'};
async function get(shared,query='',headers=BROWSER){
 const response=await fetch(`${base}/api/public/shared/${shared}/download${query}`,{headers,redirect:'manual'});
 const bytes=Buffer.from(await response.arrayBuffer());
 let json=null;try{json=JSON.parse(bytes.toString());}catch{}
 return {status:response.status,headers:response.headers,bytes,json};
}
const downloads=async()=>(await db.query("SELECT beat_id,token_hash FROM v2_share_events WHERE event='download' ORDER BY id")).rows;

// ---------- The ZIP ----------
const check=await get(token,'?check=1');
same(check.json,{kind:'pack',fileName:'Winter Loops.zip',size:check.json?.size,tracks:3,skipped:{downloadsOff:0,noMp3:0}});
eq(reads,0,'a check opens no file');eq((await downloads()).length,0,'and counts nothing');
const zip=await get(token);
eq(zip.status,200);
eq(zip.bytes.length,check.json.size);
eq(zip.headers.get('content-length'),String(check.json.size));
eq(zip.headers.get('content-type'),'application/zip');
eq(zip.headers.get('content-disposition'),"attachment; filename=\"Winter Loops.zip\"; filename*=UTF-8''Winter%20Loops.zip");
const names=[],bodies=[];
for(let at=zip.bytes.readUInt32LE(zip.bytes.length-6);zip.bytes.readUInt32LE(at)===0x02014b50;){
 const nameSize=zip.bytes.readUInt16LE(at+28),size=zip.bytes.readUInt32LE(at+24),start=zip.bytes.readUInt32LE(at+42)+30+nameSize;
 names.push(zip.bytes.toString('utf8',at+46,at+46+nameSize));bodies.push(sha(zip.bytes.subarray(start,start+size).toString('hex')));
 at+=46+nameSize;
}
same(names,['01 Night Drive.mp3','02 Master.mp3','03 Coração lua 🌙.mp3'],'pack order, names a phone can save');
same(bodies,[night,copy,moon].map(item=>sha(item.bytes.toString('hex'))),'the same bytes, and the copy instead of the WAV');
same(await downloads(),[night,master,moon].map(item=>({beat_id:item.id,token_hash:sha(token)})),'one download per track, on this link');
if(process.env.T205_SAVE_ZIP)writeFileSync(process.env.T205_SAVE_ZIP,zip.bytes);
await get(token,'',{...BROWSER,'User-Agent':'WhatsApp/2.24'});
eq((await downloads()).length,3,'a link preview is not a download');
viewer=owner;await get(token);viewer=null;
eq((await downloads()).length,3,'nor is the owner');
eq(open,0,'every storage read is closed');

// ---------- One beat ----------
const single=await get(await link('beat',night.id));
eq(single.headers.get('content-type'),'audio/mpeg');eq(sha(single.bytes.toString('hex')),sha(night.bytes.toString('hex')));
eq(single.headers.get('content-disposition').includes('"Night Drive.mp3"'),true);
const lone=await get(await link('pack',await pack('One',[moon,broken])),'?check=1');
same([lone.json.fileName,lone.json.skipped.noMp3],['Coração lua 🌙.mp3',1],'a pack with one MP3 needs no ZIP, and a WAV without a copy is reported');
const converted=await get(await link('beat',master.id));
same([converted.headers.get('content-type'),converted.bytes.equals(copy.bytes)],['audio/mpeg',true],'a beat that only has a WAV gives its MP3 copy');

// ---------- Refused: a person goes to the page, the app gets a code ----------
async function refused(shared,status,code,query=''){
 const app=await get(shared,(query?query+'&':'?')+'check=1');
 same([app.status,app.json.code],[status,code]);
 const person=await get(shared,query);
 same([person.status,person.headers.get('location'),person.bytes.length],[303,`${WEB}/shared/${shared}`,0],code);
}
await refused(await link('beat',broken.id),409,'share_no_mp3');
const slow=await beat('Slow',{ext:'wav'}),slowLink=await link('beat',slow.id);
let release;hold={key:slow.key,until:new Promise(done=>{release=done;})};
await refused(slowLink,503,'share_preparing');
release();hold=null;
const quiet=reads;
await refused(randomBytes(32).toString('base64url'),404,'share_not_found');
same([(await get('short')).status,(await get('short')).headers.get('location')],[404,null],'a broken address is never sent back');
await settings('pack',winter,{link_active:false});await refused(token,404,'share_not_found');
await settings('pack',winter,{downloads:'none'});await refused(token,403,'share_downloads_off');
await settings('pack',winter,{download_access:'account'});await refused(token,403,'share_download_access');
await settings('pack',winter,{download_access:'contact'});await refused(token,403,'share_download_access');
const contactKey=randomBytes(32).toString('base64url');
await db.query(`INSERT INTO v2_share_contacts(owner_id,kind,project_id,token_hash,name,email,key_hash,key_expires_at) VALUES($1,'pack',$2,$3,'Ana','ana@t205.invalid',$4,now()+interval '1 day')`,[owner,winter,sha(token),sha(contactKey)]);
eq((await get(token,'?d='+contactKey+'&check=1')).status,200,'after the name and e-mail form');
await settings('pack',winter,{password_hash:await hashSharePasswordV2('secret')});await refused(token,401,'share_locked');
const key=randomBytes(32).toString('base64url');
await db.query("INSERT INTO v2_share_unlocks(key_hash,token_hash,password_version,expires_at) VALUES($1,$2,1,now()+interval '1 day')",[sha(key),sha(token)]);
eq((await get(token,'?k='+key+'&check=1')).status,200,'after the password');
eq(reads,quiet,'a refused link reads nothing');
await settings('pack',winter,{downloads:'custom'});
await db.query('INSERT INTO v2_project_share_track_downloads(owner_id,pack_id,beat_id,allowed) VALUES($1,$2,$3,false)',[owner,winter,moon.id]);
same((await get(token,'?check=1')).json.skipped,{downloadsOff:1,noMp3:0});
await db.query('UPDATE library_packs SET deleted_at=now() WHERE id=$1',[winter]);
await refused(token,404,'share_not_found');
await db.query('UPDATE library_packs SET deleted_at=NULL WHERE id=$1',[winter]);
await settings('pack',winter,{});

// ---------- When something breaks ----------
const counted=(await downloads()).length;
objects.set(moon.key,moon.bytes.subarray(1));
await assert.rejects(get(token),'a track that changed cuts the connection: never a short file that looks whole');checks++;
objects.set(moon.key,moon.bytes);
const kept=objects.get(night.key);objects.delete(night.key);
eq((await get(token)).status,503,'a storage error before the first byte is an error');
eq((await downloads()).length,counted+3,'which is not counted');
objects.set(night.key,kept);
// Big enough not to fit in the network buffers: the server is still sending when the person leaves.
const big=await link('pack',await pack('Big',[await beat('Big A',{bytes:Buffer.alloc(60_000_000,1)}),await beat('Big B',{bytes:Buffer.alloc(60_000_000,2)})]));
const before=reads;
await new Promise((done,fail)=>{
 const call=request(`${base}/api/public/shared/${big}/download`,response=>{response.once('data',()=>{response.destroy();done();});response.on('error',()=>{});});
 call.on('error',()=>{});call.on('socket',socket=>socket.setTimeout(20_000,()=>fail(Error('no data'))));call.end();
});
for(let wait=0;wait<100&&open;wait++)await new Promise(done=>setTimeout(done,50));
same([open,reads-before],[0,2],'a person who leaves stops the reads');

// ---------- Limits, and what the app reads before sending ----------
const busy=await link('beat',night.id);
let limited=0;for(let n=0;n<61;n++)if((await get(busy)).status===429)limited++;
eq(limited,1,'60 an hour for each link');
eq((await get(busy,'?check=1')).status,200,'checks are not downloads');
const metadata=async(...path)=>{let out;await handlePrivateLibraryMetadataRead(null,['api','library','files',...path],db,owner,(_,status,data)=>{out=data;});return out;};
same((await metadata('pack-tracks',winter)).beats.map(row=>[row.title,Number(row.audio_size),row.audio_type]),
 [['Night Drive',150_000,'audio/mpeg'],['Master',150_000,'audio/wav'],['Coração: lua 🌙',300_001,'audio/mpeg']]);
eq((await metadata('items')).beats.find(row=>row.id===master.id).audio_type,'audio/wav');

server.close();server.closeAllConnections();await db.end();
console.log(`T205 one download per link: ${checks} checks passed`);
