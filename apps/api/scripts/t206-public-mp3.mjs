// T206 only the owner receives a WAV: the real compiled API over HTTP, a
// disposable PostgreSQL and R2 in memory. Every way a track reaches someone
// else, what the owner still gets, failures, and what Trim and Trash remove.
// Only runs against a throwaway database:
//  - CI: S2_TEST_DATABASE_URL (localhost, onece_s2_ci); a fresh onece_t206_ci is created.
//  - Local: T206_LOCAL_DATABASE_URL (localhost) pointing at an EMPTY database.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {dirname,join,resolve} from 'node:path';
import {S3Client} from '@aws-sdk/client-s3';
import pg from 'pg';

const local=process.env.T206_LOCAL_DATABASE_URL;
const ci=process.env.S2_TEST_DATABASE_URL;
const isLocalHost=url=>['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
let databaseUrl;
if(local){
 const url=new URL(local);
 if(!['postgres:','postgresql:'].includes(url.protocol)||!isLocalHost(url))throw Error('Refusing non-local T206 database');
 databaseUrl=local;
}else{
 const url=ci?new URL(ci):null;
 if(process.env.CI!=='true'||process.env.GITHUB_ACTIONS!=='true'||!url||!isLocalHost(url)||url.pathname!=='/onece_s2_ci')
  throw Error('Refusing non-disposable PostgreSQL T206 run');
 const admin=new pg.Client({connectionString:ci});
 await admin.connect();
 await admin.query('DROP DATABASE IF EXISTS onece_t206_ci');
 await admin.query('CREATE DATABASE onece_t206_ci');
 await admin.end();
 url.pathname='/onece_t206_ci';
 databaseUrl=url.toString();
}

const sha=value=>createHash('sha256').update(value).digest('hex');
const db=new pg.Pool({connectionString:databaseUrl,max:4});
if((await db.query("SELECT to_regclass('public.account_users') AS t")).rows[0].t)throw Error('T206 needs an empty database');
const migrations=resolve(dirname(fileURLToPath(import.meta.url)),'../../../history/database');
const migration=name=>db.query(readFileSync(resolve(migrations,name),'utf8'));
for(const file of readdirSync(migrations).filter(name=>/^\d{3}_.*\.sql$/.test(name)&&!name.includes('safe_psql')).sort())await migration(file);
await migration('047_public_mp3s.sql'); // running it again changes nothing

// R2 in memory. This CI job has no ffmpeg, so a stand-in writes a marked "MP3";
// the real converter is tested in test/t206-public-mp3.test.js.
const temp=mkdtempSync(join(tmpdir(),'t206-'));
if(!process.env.FFMPEG_PATH){
 process.env.FFMPEG_PATH=join(temp,'ffmpeg');
 writeFileSync(process.env.FFMPEG_PATH,'#!/bin/sh\nfor last; do :; done\nprintf "ID3-copy-of-the-track" > "$last"\n',{mode:0o755});
}
const store=new Map();let puts=0,onPut=null;
S3Client.prototype.send=async command=>{
 const {Key,Body,Range}=command.input,name=command.constructor.name;
 if(name==='PutObjectCommand'){puts++;store.set(Key,Buffer.from(Body));const hook=onPut;onPut=null;await hook?.(Key);return {};}
 if(name==='DeleteObjectCommand'){store.delete(Key);return {};}
 if(name!=='GetObjectCommand'||!store.has(Key))throw Error('NoSuchKey');
 const range=/^bytes=(\d+)-(\d+)$/.exec(Range||'');
 return {Body:Readable.from([range?store.get(Key).subarray(Number(range[1]),Number(range[2])+1):store.get(Key)])};
};

const WEB='https://web.t206.invalid';
Object.assign(process.env,{
 DATABASE_URL:databaseUrl,WEB_ORIGIN:WEB,ADMIN_EMAILS:'',ADMIN_USER_IDS:'',
 GOOGLE_CLIENT_ID:'t206-client',GOOGLE_CLIENT_SECRET:'t206-client-secret-not-real',GOOGLE_REDIRECT_URI:'https://api.t206.invalid/auth/google/callback',
 R2_ACCOUNT_ID:'t206-fake-account',R2_ACCESS_KEY_ID:'t206-fake-key',R2_SECRET_ACCESS_KEY:'t206-fake-secret',R2_BUCKET_NAME:'t206-in-memory'
});
const {apiServer,apiPool}=await import('../dist/server.js');
const {moveProjectToTrash,purgeTrashMetadata}=await import('../dist/trash.js');

let checks=0;
const eq=(actual,expected,message)=>{checks++;assert.equal(actual,expected,message);};
const same=(actual,expected,message)=>{checks++;assert.deepEqual(actual,expected,message);};

// ---------- Seed ----------
async function account(username){
 const id=Number((await db.query('INSERT INTO account_users(email,email_verified,name,username) VALUES($1,true,$2,$2) RETURNING id',[username+'@t206.invalid',username])).rows[0].id);
 const token=randomBytes(32).toString('hex');
 await db.query("INSERT INTO account_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 day')",[id,sha(token)]);
 return {id,token};
}
const owner=await account('alice_t206'),grant=await account('bob_t206'),invited=await account('carl_t206'),stranger=await account('dan_t206');
function wavBytes(){
 const data=randomBytes(44100),head=Buffer.alloc(44);
 head.write('RIFF',0);head.writeUInt32LE(36+data.length,4);head.write('WAVEfmt ',8);head.writeUInt32LE(16,16);head.writeUInt16LE(1,20);head.writeUInt16LE(1,22);
 head.writeUInt32LE(44100,24);head.writeUInt32LE(88200,28);head.writeUInt16LE(2,32);head.writeUInt16LE(16,34);head.write('data',36);head.writeUInt32LE(data.length,40);
 return Buffer.concat([head,data]);
}
async function file(ext){
 const bytes=ext==='wav'?wavBytes():Buffer.from('ID3-original-'+randomUUID()),key=`users/${owner.id}/assets/audio/verified/${randomUUID()}.${ext}`;
 store.set(key,bytes);
 const id=Number((await db.query(`INSERT INTO library_files(user_id,kind,object_key,original_name,content_type,byte_size,status,sha256)
  VALUES($1,'audio',$2,$3,$4,$5,'ready',$6) RETURNING id`,[owner.id,key,'Test.'+ext,ext==='wav'?'audio/wav':'audio/mpeg',bytes.length,sha(bytes)])).rows[0].id);
 return {id,key,bytes};
}
async function beat(title,audio){
 const id=randomUUID();
 await db.query('INSERT INTO library_beats(id,user_id,title,audio_file_id) VALUES($1,$2,$3,$4)',[id,owner.id,title,audio.id]);
 return id;
}
const wav=await file('wav'),mp3=await file('mp3'),second=await file('wav');
const wavBeat=await beat('Wav beat',wav),mp3Beat=await beat('Mp3 beat',mp3),secondBeat=await beat('Second',second),pack=randomUUID();
await db.query('INSERT INTO library_packs(id,user_id,title) VALUES($1,$2,$3)',[pack,owner.id,'The pack']);
await db.query('INSERT INTO library_pack_beats(pack_id,beat_id,position) VALUES($1,$2,0),($1,$3,1)',[pack,wavBeat,mp3Beat]);

await new Promise((done,fail)=>{apiServer.once('error',fail);apiServer.listen(0,'127.0.0.1',done);});
const base='http://127.0.0.1:'+apiServer.address().port;
async function call(method,path,{who=null,body,range}={}){
 const headers={Origin:WEB,'User-Agent':'Mozilla/5.0 Chrome/130 Safari/537.36',...(who?{Cookie:'onece_v2_session='+who.token}:{}),...(range?{Range:range}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})};
 const response=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
 const bytes=Buffer.from(await response.arrayBuffer());let json=null;try{json=JSON.parse(bytes.toString());}catch{}
 return {status:response.status,type:response.headers.get('content-type'),headers:response.headers,bytes,json};
}
const count=async(table,where='true',args=[])=>Number((await db.query(`SELECT count(*) AS n FROM ${table} WHERE ${where}`,args)).rows[0].n);
const copyOf=async id=>(await db.query('SELECT object_key FROM library_public_mp3s WHERE audio_file_id=$1',[id])).rows[0]?.object_key??null;
const isMp3=(out,message)=>{same([out.status,out.type,out.bytes.toString('latin1',0,3)],[200,'audio/mpeg','ID3'],message);};
const until=async done=>{for(let i=0;i<100&&!await done();i++)await new Promise(next=>setTimeout(next,50));};
const link=async(kind,id)=>(await call('POST',`/api/public/share/${kind}/${id}`,{who:owner,body:{}})).json.token;

// ---------- Share link ----------
const token=await link('pack',pack),shared='/api/public/shared/'+token;
const filesBefore=await count('library_files');
const listens=await Promise.all([1,2,3,4].map(()=>call('GET',`${shared}/audio/${wav.id}`)));
for(const out of listens)isMp3(out,'a guest hears MP3');
eq(puts,1,'four listeners at once make one copy');
const copy=store.get(await copyOf(wav.id));
same(listens[0].bytes,copy);
const part=await call('GET',`${shared}/audio/${wav.id}`,{range:'bytes=4-9'});
same([part.status,part.type,part.headers.get('content-range'),part.bytes.toString('latin1')],[206,'audio/mpeg',`bytes 4-9/${copy.length}`,copy.toString('latin1',4,10)],'seeking works on the copy');
isMp3(await call('GET',`${shared}/audio/${wav.id}`,{who:owner}),'even the owner gets MP3 through a link');
const events=()=>count('v2_share_events',"event='download'");
const download=await call('GET',`${shared}/download/${wavBeat}`);
isMp3(download,'a guest downloads MP3');
eq(download.headers.get('content-disposition').includes('filename="Wav beat.mp3"'),true);
eq(Number(download.headers.get('content-length')),copy.length);
eq(await events(),1);
same((await call('GET',`${shared}/audio/${mp3.id}`)).bytes,mp3.bytes,'a stored MP3 goes out as it is');
same((await call('GET',`${shared}/download/${mp3Beat}`)).bytes,mp3.bytes);
eq(puts,1,'a stored MP3 is never converted');

// ---------- Opened link, invite and public profile ----------
await db.query("INSERT INTO v2_project_access(owner_id,kind,project_id,viewer_id,token_hash) VALUES($1,'pack',$2,$3,$4)",[owner.id,pack,grant.id,sha(token)]);
await db.query("INSERT INTO v2_project_collaborators(owner_id,kind,project_id,user_id,permission) VALUES($1,'pack',$2,$3,'edit')",[owner.id,pack,invited.id]);
const direct=(id,who)=>call('GET',`/api/public/audio/${owner.id}/${id}`,{who});
for(const [who,name] of [[grant,'opened link'],[invited,'invite']]){
 isMp3(await direct(wav.id,who),name+' listens');
 isMp3(await call('GET',`/api/activity/download/${owner.id}/pack/${pack}/${wavBeat}`,{who}),name+' downloads');
}
eq(await events(),4);
eq((await direct(wav.id,null)).status,404,'not published: nobody else hears it');
eq((await direct(second.id,stranger)).status,404);
eq((await call('POST','/api/public/publish/beat/'+secondBeat,{who:owner})).status,200);
isMp3(await direct(second.id,null),'public profile, no account');
eq((await call('POST',`/api/public/save/${owner.id}/beat/${secondBeat}`,{who:stranger})).status,200);
isMp3(await direct(second.id,stranger),'saved');
eq(puts,2);

// ---------- The owner keeps the WAV; quota and library do not see the copy ----------
for(const path of [`/api/public/audio/${owner.id}/${wav.id}`,`/api/library/files/audio/${wav.id}`]){
 const out=await call('GET',path,{who:owner});
 same([out.status,out.type],[200,'audio/wav'],path);same(out.bytes,wav.bytes,path);
}
same(store.get(wav.key),wav.bytes,'the original was not touched');
eq(await count('library_files'),filesBefore);
eq((await call('GET','/api/library/files/items',{who:owner})).json.beats.length,3);

// ---------- Opening the page prepares the copies ----------
const early=await file('wav'),earlyBeat=await beat('Early',early),earlyLink=await link('beat',earlyBeat);
eq((await call('GET','/api/public/shared/'+earlyLink+'/preview')).status,200);
eq(await copyOf(early.id),null,'a robot preview prepares nothing');
eq((await call('GET','/api/public/shared/'+earlyLink)).status,200);
await until(()=>copyOf(early.id));
eq(puts,3);
isMp3(await call('GET',`/api/public/shared/${earlyLink}/audio/${early.id}`));
eq(puts,3,'the prepared copy is used');

// ---------- When the copy cannot be made ----------
const log=console.error;console.error=()=>{};
const broken=await file('wav'),brokenBeat=await beat('Broken',broken),brokenLink=await link('beat',brokenBeat),converter=process.env.FFMPEG_PATH;
process.env.FFMPEG_PATH=join(temp,'missing');
for(const path of [`audio/${broken.id}`,`download/${brokenBeat}`]){
 const out=await call('GET',`/api/public/shared/${brokenLink}/${path}`);
 same([out.status,out.headers.get('retry-after'),typeof out.json.error],[503,'60','string'],path+' never falls back to the WAV');
}
eq(await events(),4,'a failed download is not counted');
process.env.FFMPEG_PATH=converter;

// Another process saves first: its copy stays and ours is removed.
const raced=await file('wav'),racedLink=await link('beat',await beat('Raced',raced)),winner=`users/${owner.id}/assets/audio/verified/${randomUUID()}.mp3`;
let loser;
onPut=async key=>{loser=key;store.set(winner,Buffer.from('ID3-winner'));await db.query('INSERT INTO library_public_mp3s(audio_file_id,user_id,object_key,byte_size) VALUES($1,$2,$3,10)',[raced.id,owner.id,winner]);};
eq((await call('GET',`/api/public/shared/${racedLink}/audio/${raced.id}`)).bytes.toString(),'ID3-winner');
same([store.has(loser),await copyOf(raced.id)],[false,winner]);

// The beat is deleted for good while its copy is being made: nothing is left behind.
const gone=await file('wav'),goneBeat=await beat('Gone',gone),goneLink=await link('beat',goneBeat);
onPut=async key=>{loser=key;await moveProjectToTrash(db,{owner:owner.id,kind:'beat',id:goneBeat});await purgeTrashMetadata(db,owner.id);};
eq((await call('GET',`/api/public/shared/${goneLink}/audio/${gone.id}`)).status,503);
same([store.has(loser),await copyOf(gone.id)],[false,null]);
console.error=log;

// ---------- Trim and Trash take the copy with the WAV ----------
const earlyCopy=await copyOf(early.id),cut=await file('mp3');
const trimmed=await call('POST',`/api/library/beats/${earlyBeat}/trim`,{who:owner,body:{audioFileId:cut.id,start:0,end:1}});
same([trimmed.status,trimmed.json.originalRemoved],[200,true]);
await until(()=>!store.has(early.key)&&!store.has(earlyCopy)); // R2 is cleaned right after the answer
same([await copyOf(early.id),store.has(early.key),store.has(earlyCopy)],[null,false,false],'the uncut WAV and its copy are gone');
await db.query('DELETE FROM v2_r2_delete_jobs');
const secondCopy=await copyOf(second.id);
await moveProjectToTrash(db,{owner:owner.id,kind:'beat',id:secondBeat});
eq(await copyOf(second.id),secondCopy,'Trash keeps everything until it is emptied');
await purgeTrashMetadata(db,owner.id);
same((await db.query('SELECT object_key FROM v2_r2_delete_jobs')).rows.map(row=>row.object_key).sort(),[second.key,secondCopy].sort());
same([await copyOf(second.id),await copyOf(wav.id)!==null],[null,true],'other copies stay');

apiServer.close();apiServer.closeAllConnections();await apiPool.end();await db.end();rmSync(temp,{recursive:true,force:true});
console.log(`T206 MP3 for everyone but the owner: ${checks} checks passed`);
