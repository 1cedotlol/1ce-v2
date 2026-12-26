// T207 downloads from a share link: the real compiled API over HTTP, a
// disposable PostgreSQL and R2 in memory. One track and the whole pack as a
// ZIP, every rule of the link on both, what counts, and broken connections.
// Only runs against a throwaway database:
//  - CI: S2_TEST_DATABASE_URL (localhost, onece_s2_ci); a fresh onece_t207_ci is created.
//  - Local: T207_LOCAL_DATABASE_URL (localhost) pointing at an EMPTY database.
//    T207_ZIP_OUT saves the ZIP, to open it with other programs.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {get} from 'node:http';
import {tmpdir} from 'node:os';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {dirname,join,resolve} from 'node:path';
import {crc32} from 'node:zlib';
import {S3Client} from '@aws-sdk/client-s3';
import pg from 'pg';

const local=process.env.T207_LOCAL_DATABASE_URL;
const ci=process.env.S2_TEST_DATABASE_URL;
const isLocalHost=url=>['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
let databaseUrl;
if(local){
 const url=new URL(local);
 if(!['postgres:','postgresql:'].includes(url.protocol)||!isLocalHost(url))throw Error('Refusing non-local T207 database');
 databaseUrl=local;
}else{
 const url=ci?new URL(ci):null;
 if(process.env.CI!=='true'||process.env.GITHUB_ACTIONS!=='true'||!url||!isLocalHost(url)||url.pathname!=='/onece_s2_ci')
  throw Error('Refusing non-disposable PostgreSQL T207 run');
 const admin=new pg.Client({connectionString:ci});
 await admin.connect();
 await admin.query('DROP DATABASE IF EXISTS onece_t207_ci');
 await admin.query('CREATE DATABASE onece_t207_ci');
 await admin.end();
 url.pathname='/onece_t207_ci';
 databaseUrl=url.toString();
}

const sha=value=>createHash('sha256').update(value).digest('hex');
const db=new pg.Pool({connectionString:databaseUrl,max:4});
if((await db.query("SELECT to_regclass('public.account_users') AS t")).rows[0].t)throw Error('T207 needs an empty database');
const migrations=resolve(dirname(fileURLToPath(import.meta.url)),'../../../history/database');
for(const file of readdirSync(migrations).filter(name=>/^\d{3}_.*\.sql$/.test(name)&&!name.includes('safe_psql')).sort())
 await db.query(readFileSync(resolve(migrations,file),'utf8'));

// R2 in memory. This CI job has no ffmpeg, so a stand-in writes a marked "MP3".
const temp=mkdtempSync(join(tmpdir(),'t207-'));
process.env.FFMPEG_PATH||=join(temp,'ffmpeg');
if(process.env.FFMPEG_PATH.startsWith(temp))
 writeFileSync(process.env.FFMPEG_PATH,'#!/bin/sh\nfor last; do :; done\nprintf "ID3-copy-of-the-track" > "$last"\n',{mode:0o755});
const store=new Map(),failing=new Map();let open=0;
S3Client.prototype.send=async command=>{
 const {Key,Body}=command.input,name=command.constructor.name;
 if(name==='PutObjectCommand'){store.set(Key,Buffer.from(Body));return {};}
 if(name==='DeleteObjectCommand'){store.delete(Key);return {};}
 if(name!=='GetObjectCommand'||!store.has(Key))throw Error('NoSuchKey');
 const bytes=store.get(Key),reads=failing.get(Key);
 // `failing` counts the reads that still work; the next one breaks halfway.
 if(reads!==undefined)failing.set(Key,reads-1);
 open++;
 const body=Readable.from((async function*(){
  for(let at=0;at<bytes.length;at+=65536){
   if(reads===0&&at*2>=bytes.length)throw Error('R2 connection lost');
   yield bytes.subarray(at,at+65536);
  }
 })());
 body.once('close',()=>{open--;});
 return {Body:body};
};

const WEB='https://web.t207.invalid';
Object.assign(process.env,{
 DATABASE_URL:databaseUrl,WEB_ORIGIN:WEB,ADMIN_EMAILS:'',ADMIN_USER_IDS:'',SHARE_DOWNLOAD_ACCESS:'on',
 GOOGLE_CLIENT_ID:'t207-client',GOOGLE_CLIENT_SECRET:'t207-client-secret-not-real',GOOGLE_REDIRECT_URI:'https://api.t207.invalid/auth/google/callback',
 R2_ACCOUNT_ID:'t207-fake-account',R2_ACCESS_KEY_ID:'t207-fake-key',R2_SECRET_ACCESS_KEY:'t207-fake-secret',R2_BUCKET_NAME:'t207-in-memory'
});
const {apiServer,apiPool}=await import('../dist/server.js');

let checks=0;
const eq=(actual,expected,message)=>{checks++;assert.equal(actual,expected,message);};
const same=(actual,expected,message)=>{checks++;assert.deepEqual(actual,expected,message);};

// ---------- Seed ----------
async function account(username){
 const id=Number((await db.query('INSERT INTO account_users(email,email_verified,name,username) VALUES($1,true,$2,$2) RETURNING id',[username+'@t207.invalid',username])).rows[0].id);
 const token=randomBytes(32).toString('hex');
 await db.query("INSERT INTO account_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 day')",[id,sha(token)]);
 return {id,token};
}
const owner=await account('alice_t207'),guest=await account('bob_t207');
function wavBytes(){
 const data=randomBytes(44100),head=Buffer.alloc(44);
 head.write('RIFF',0);head.writeUInt32LE(36+data.length,4);head.write('WAVEfmt ',8);head.writeUInt32LE(16,16);head.writeUInt16LE(1,20);head.writeUInt16LE(1,22);
 head.writeUInt32LE(44100,24);head.writeUInt32LE(88200,28);head.writeUInt16LE(2,32);head.writeUInt16LE(16,34);head.write('data',36);head.writeUInt32LE(data.length,40);
 return Buffer.concat([head,data]);
}
async function beat(title,ext='mp3',size=200_000){
 const bytes=ext==='wav'?wavBytes():Buffer.concat([Buffer.from('ID3'),randomBytes(size)]),key=`users/${owner.id}/assets/audio/verified/${randomUUID()}.${ext}`,id=randomUUID();
 store.set(key,bytes);
 const audio=Number((await db.query(`INSERT INTO library_files(user_id,kind,object_key,original_name,content_type,byte_size,status,sha256)
  VALUES($1,'audio',$2,$3,$4,$5,'ready',$6) RETURNING id`,[owner.id,key,'Test.'+ext,ext==='wav'?'audio/wav':'audio/mpeg',bytes.length,sha(bytes)])).rows[0].id);
 await db.query('INSERT INTO library_beats(id,user_id,title,audio_file_id) VALUES($1,$2,$3,$4)',[id,owner.id,title,audio]);
 return {id,key,bytes,audio,title};
}
async function packOf(title,beats){
 const id=randomUUID();
 await db.query('INSERT INTO library_packs(id,user_id,title) VALUES($1,$2,$3)',[id,owner.id,title]);
 for(const [index,item] of beats.entries())await db.query('INSERT INTO library_pack_beats(pack_id,beat_id,position) VALUES($1,$2,$3)',[id,item.id,index]);
 return id;
}

await new Promise((done,fail)=>{apiServer.once('error',fail);apiServer.listen(0,'127.0.0.1',done);});
const base='http://127.0.0.1:'+apiServer.address().port,PHONE='Mozilla/5.0 Chrome/130 Safari/537.36';
async function call(method,path,{who=null,body,agent=PHONE}={}){
 const headers={Origin:WEB,'User-Agent':agent,...(who?{Cookie:'onece_v2_session='+who.token}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})};
 const response=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
 const bytes=Buffer.from(await response.arrayBuffer());let json=null;try{json=JSON.parse(bytes.toString());}catch{}
 return {status:response.status,type:response.headers.get('content-type'),headers:response.headers,bytes,json};
}
const link=async(kind,id)=>'/api/public/shared/'+(await call('POST',`/api/public/share/${kind}/${id}`,{who:owner,body:{}})).json.token;
const settings=async(kind,id,body)=>eq((await call('PATCH',`/api/sharing/${kind}/${id}`,{who:owner,body})).status,200,'settings '+JSON.stringify(body));
const number=async(sql,args=[])=>Number((await db.query(sql,args)).rows[0]?.n??0);
const events=()=>number("SELECT count(*) AS n FROM v2_share_events WHERE event='download'");
const hits=()=>number("SELECT COALESCE(sum(hits),0) AS n FROM v2_api_rate_limits WHERE scope='share-download'");
const until=async done=>{for(let i=0;i<100&&!await done();i++)await new Promise(next=>setTimeout(next,50));};
/** Reads a ZIP from its list of files and checks every checksum. */
function unzip(zip){
 const end=zip.length-22,out=[];
 assert.equal(zip.readUInt32LE(end),0x06054b50);
 for(let at=zip.readUInt32LE(end+16);at<end;){
  const size=zip.readUInt32LE(at+20),length=zip.readUInt16LE(at+28),offset=zip.readUInt32LE(at+42),from=offset+30+length,bytes=zip.subarray(from,from+size);
  assert.equal(crc32(bytes),zip.readUInt32LE(at+16));
  out.push([zip.toString('utf8',at+46,at+46+length),bytes]);at+=46+length;
 }
 assert.equal(out.length,zip.readUInt16LE(end+10));
 return out;
}

// ---------- A free link, no account ----------
const [one,two,three]=[await beat('Noite é 夜'),await beat('Same / name','wav'),await beat('Same / name')];
const pack=await packOf('Verão "26"',[three,one,two]),shared=await link('pack',pack);
const track=shared+'/download/'+one.id,whole=shared+'/download';
const asked=await call('GET',track+'?check=1');
same([asked.status,asked.json],[200,{ok:true,files:1,bytes:one.bytes.length}]);
const askedAll=await call('GET',whole+'?check=1');
same([askedAll.status,askedAll.json.ok,askedAll.json.files],[200,true,3]);
same([await events(),await hits(),open],[0,0,0],'asking counts nothing');
eq((await db.query('SELECT 1 FROM library_public_mp3s WHERE audio_file_id=$1',[two.audio])).rows.length,1,'asking already makes the MP3 of a WAV');

const mp3=await call('GET',track);
same([mp3.status,mp3.type,mp3.headers.get('content-length'),mp3.headers.get('cache-control')],[200,'audio/mpeg',String(one.bytes.length),'private, no-store']);
eq(mp3.headers.get('content-disposition'),"attachment; filename=\"Noite _ _.mp3\"; filename*=UTF-8''"+encodeURIComponent('Noite é 夜.mp3'));
same(mp3.bytes,one.bytes);
same([await events(),await hits()],[1,1]);

const zip=await call('GET',whole);
same([zip.status,zip.type,zip.headers.get('content-length'),zip.headers.get('cache-control'),zip.headers.get('x-content-type-options')],[200,'application/zip',String(askedAll.json.bytes),'private, no-store','nosniff']);
eq(zip.headers.get('content-disposition'),"attachment; filename=\"Ver_o 26.zip\"; filename*=UTF-8''"+encodeURIComponent('Verão 26.zip'));
eq(zip.bytes.length,askedAll.json.bytes);
if(process.env.T207_ZIP_OUT)writeFileSync(process.env.T207_ZIP_OUT,zip.bytes);
const files=unzip(zip.bytes);
same(files.map(([name])=>name),['01 Same name.mp3','02 Noite é 夜.mp3','03 Same name.mp3'],'the order of the pack, and no two equal names');
same([files[0][1],files[1][1]],[three.bytes,one.bytes]);
eq(files[2][1].toString('latin1',0,3),'ID3','a stored WAV goes in as MP3');
same([await events(),await hits()],[4,4],'one download per track');
same((await db.query("SELECT DISTINCT kind,project_id::text AS id,viewer_id,token_hash FROM v2_share_events WHERE event='download'")).rows,[{kind:'pack',id:pack,viewer_id:null,token_hash:sha(shared.split('/').pop())}]);
await call('GET',whole,{agent:'curl/8'});await call('GET',whole,{who:owner});
eq(await events(),4,'robots and the owner are not in Activity');
await call('GET',whole,{who:guest});
eq(await number("SELECT count(*) AS n FROM v2_share_events WHERE event='download' AND viewer_id=$1",[guest.id]),3,'a signed-in person has a name there');
eq((await call('POST',whole,{body:{}})).status,405);
const single=await link('beat',one.id);
same((await call('GET',single+'/download/'+one.id)).bytes,one.bytes);
same(unzip((await call('GET',single+'/download')).bytes).map(([name])=>name),['01 Noite é 夜.mp3'],'the link of one beat');
eq((await call('GET',single+'/download/'+two.id)).status,404,'only the shared beat');

// ---------- Every rule holds for the track, the ZIP and the question ----------
const all=async(expected,extra={},tail='')=>{
 for(const path of [track,whole])for(const query of ['','check=1']){
  const search=[tail,query].filter(Boolean).join('&'),out=await call('GET',path+(search?'?'+search:''),extra);
  eq(out.status,expected,path.slice(shared.length)+' '+search);
 }
};
const before=await events();
await settings('pack',pack,{downloads:'custom',trackDownloads:{[one.id]:false}});
eq((await call('GET',track)).status,403,'a blocked track');
same(unzip((await call('GET',whole)).bytes).map(([name])=>name),['01 Same name.mp3','02 Same name.mp3'],'is not in the ZIP');
await settings('pack',pack,{trackDownloads:{[two.id]:false,[three.id]:false}});
await all(403);
await settings('pack',pack,{downloads:'none'});await all(403);
await settings('pack',pack,{downloads:'all',password:'open sesame'});
await all(401);
const key='k='+(await call('POST',shared+'/unlock',{body:{password:'open sesame'}})).json.key;
await all(200,{},key);
await settings('pack',pack,{password:null,downloadAccess:'account'});
await all(403);await all(200,{who:guest});
await settings('pack',pack,{downloadAccess:'contact'});
await all(403);
same((await call('GET',whole)).json.downloadAccess,'contact','the page knows what to ask');
const person={name:'Nina',email:'nina@t207.invalid',accepted:true};
const contact='d='+(await call('POST',shared+'/contact',{body:person})).json.key;
await all(200,{},contact);
same((await call('GET',`/api/sharing/pack/${pack}/contacts`,{who:owner})).json.contacts.map(item=>[item.name,item.downloads]),[['Nina',4]],'one track and a ZIP of three');
await settings('pack',pack,{downloadAccess:'free',active:false});await all(404);
await settings('pack',pack,{active:true});await all(200);
await db.query('UPDATE library_beats SET deleted_at=now() WHERE id=$1',[three.id]);
same(unzip((await call('GET',whole)).bytes).map(([name])=>name),['01 Noite é 夜.mp3','02 Same name.mp3'],'a track in the Trash is out');
await db.query('UPDATE library_packs SET deleted_at=now() WHERE id=$1',[pack]);
for(const query of ['','?check=1'])eq((await call('GET',whole+query)).status,404,'a pack in the Trash');
await db.query('UPDATE library_packs SET deleted_at=NULL WHERE id=$1',[pack]);
eq(await events()-before,2+4+4+4+4+2,'only what was sent');

// ---------- The limit of the link ----------
const setHits=async n=>db.query("UPDATE v2_api_rate_limits SET hits=$1,window_started_at=now() WHERE scope='share-download' AND subject_hash=$2",[n,sha(sha(shared.split('/').pop()))]);
await setHits(198);
eq((await call('GET',whole+'?check=1')).status,200);
eq((await call('GET',whole)).status,200,'two tracks still fit');
const full=await call('GET',track+'?check=1');
same([full.status,full.json.error],[429,'Too many downloads. Try again later.'],'the question sees the limit');
eq((await call('GET',whole)).status,429);
await setHits(199);
eq((await call('GET',whole+'?check=1')).status,429,'one place left is not enough for two');
eq((await call('GET',track)).status,200);
await db.query("UPDATE v2_api_rate_limits SET window_started_at=now()-interval '61 minutes' WHERE scope='share-download'");
await all(200);

// ---------- Failures ----------
const log=console.error,logged=[];console.error=(...parts)=>logged.push(parts.join(' '));
const broken=await beat('Broken','wav'),brokenLink=await link('pack',await packOf('Broken pack',[one,broken])),converter=process.env.FFMPEG_PATH;
process.env.FFMPEG_PATH=join(temp,'missing');
for(const query of ['?check=1','']){
 const out=await call('GET',brokenLink+'/download'+query);
 same([out.status,out.headers.get('retry-after')],[503,'60'],'no MP3, no ZIP');
}
process.env.FFMPEG_PATH=converter;

// The storage breaks while the second file goes out: the download fails, the
// server goes on, and only the track that went out counts.
const big=[await beat('Big one','mp3',4_000_000),await beat('Big two','mp3',4_000_000)],bigLink=await link('pack',await packOf('Big pack',big));
for(const [reads,from] of [[1,'the ZIP'],[0,'the checksum']]){
 const counted=await events();
 failing.set(big[1].key,reads);
 await assert.rejects(call('GET',bigLink+'/download'),undefined,from);
 checks++;
 eq(await events()-counted,1,from);
}
const counted=await events();
failing.set(big[1].key,0);
await assert.rejects(call('GET',bigLink+'/download/'+big[1].id));
failing.clear();
eq(await events()-counted,1,'one track is counted when it starts, as before');
eq(logged.filter(line=>line.startsWith('Download stopped: R2 connection lost')).length,3);

// The person closes the page halfway.
const stopped=await events(),quiet=logged.length;
await new Promise((done,fail)=>{
 const request=get(base+bigLink+'/download',{headers:{'User-Agent':PHONE}},response=>{response.once('data',()=>{response.destroy();done();});});
 request.once('error',fail);
});
await until(()=>open===0);
same([open,logged.length-quiet],[0,0],'the file is closed and nothing is logged as an error');
eq(await events()-stopped<=1,true);
eq(unzip((await call('GET',bigLink+'/download')).bytes).length,2,'the server still works');
console.error=log;

apiServer.close();apiServer.closeAllConnections();await apiPool.end();await db.end();rmSync(temp,{recursive:true,force:true});
console.log(`T207 downloads from a share link: ${checks} checks passed`);
