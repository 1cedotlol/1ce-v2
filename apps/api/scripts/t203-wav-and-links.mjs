// T203 WAV next to the MP3 and share links that can be repeated: the real
// compiled API over HTTP and a disposable PostgreSQL. Who may attach, what each
// route shows, that guests never get the WAV, and what Trim and Trash remove.
// Only runs against a throwaway database:
//  - CI: S2_TEST_DATABASE_URL (localhost, onece_s2_ci); a fresh onece_t203_ci is created.
//  - Local: T203_LOCAL_DATABASE_URL (localhost) pointing at an EMPTY database.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import pg from 'pg';

const local=process.env.T203_LOCAL_DATABASE_URL;
const ci=process.env.S2_TEST_DATABASE_URL;
const isLocalHost=url=>['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
let databaseUrl;
if(local){
 const url=new URL(local);
 if(!['postgres:','postgresql:'].includes(url.protocol)||!isLocalHost(url))throw Error('Refusing non-local T203 database');
 databaseUrl=local;
}else{
 const url=ci?new URL(ci):null;
 if(process.env.CI!=='true'||process.env.GITHUB_ACTIONS!=='true'||!url||!isLocalHost(url)||url.pathname!=='/onece_s2_ci')
  throw Error('Refusing non-disposable PostgreSQL T203 run');
 const admin=new pg.Client({connectionString:ci});
 await admin.connect();
 await admin.query('DROP DATABASE IF EXISTS onece_t203_ci');
 await admin.query('CREATE DATABASE onece_t203_ci');
 await admin.end();
 url.pathname='/onece_t203_ci';
 databaseUrl=url.toString();
}

const sha=value=>createHash('sha256').update(String(value)).digest('hex');
const db=new pg.Pool({connectionString:databaseUrl,max:4});
if((await db.query("SELECT to_regclass('public.account_users') AS t")).rows[0].t)throw Error('T203 needs an empty database');
const migrations=resolve(dirname(fileURLToPath(import.meta.url)),'../../../history/database');
const migration=name=>db.query(readFileSync(resolve(migrations,name),'utf8'));
for(const file of readdirSync(migrations).filter(name=>/^\d{3}_.*\.sql$/.test(name)&&!name.includes('safe_psql')).sort())await migration(file);
await migration('046_audio_wavs.sql'); // running it again changes nothing

const WEB='https://web.t203.invalid';
Object.assign(process.env,{
 DATABASE_URL:databaseUrl,WEB_ORIGIN:WEB,ADMIN_EMAILS:'',ADMIN_USER_IDS:'',
 GOOGLE_CLIENT_ID:'t203-client',GOOGLE_CLIENT_SECRET:'t203-client-secret-not-real',GOOGLE_REDIRECT_URI:'https://api.t203.invalid/auth/google/callback',
 R2_ACCOUNT_ID:'t203-fake-account',R2_ACCESS_KEY_ID:'t203-fake-key',R2_SECRET_ACCESS_KEY:'t203-fake-secret',R2_BUCKET_NAME:'t203-never-used'
});
const {apiServer,apiPool}=await import('../dist/server.js');
const {resolveAuthorizedMediaFile}=await import('../dist/project-media.js');
const {moveProjectToTrash,purgeTrashMetadata}=await import('../dist/trash.js');

let checks=0;
const eq=(actual,expected,message)=>{checks++;assert.equal(actual,expected,message);};
const same=(actual,expected,message)=>{checks++;assert.deepEqual(actual,expected,message);};

// ---------- Seed ----------
async function account(username){
 const id=Number((await db.query('INSERT INTO account_users(email,email_verified,name,username) VALUES($1,true,$2,$2) RETURNING id',[username+'@t203.invalid',username])).rows[0].id);
 const token=randomBytes(32).toString('hex');
 await db.query("INSERT INTO account_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 day')",[id,sha(token)]);
 return {id,token};
}
const owner=await account('alice_t203'),other=await account('bob_t203');
async function file(user,ext,{kind='audio',status='ready',size=4}={}){
 const type={mp3:'audio/mpeg',wav:'audio/wav',zip:'application/zip'}[ext];
 return Number((await db.query(`INSERT INTO library_files(user_id,kind,object_key,original_name,content_type,byte_size,status,sha256)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,[user.id,kind,`users/${user.id}/assets/${kind}/verified/${randomUUID()}.${ext}`,'Test.'+ext,type,size,status,sha(randomUUID())])).rows[0].id);
}
async function beat(user,title,audio){
 const id=randomUUID();
 await db.query('INSERT INTO library_beats(id,user_id,title,audio_file_id) VALUES($1,$2,$3,$4)',[id,user.id,title,audio]);
 return id;
}
const mp3=await file(owner,'mp3'),wav=await file(owner,'wav',{size:99}),wavTwo=await file(owner,'wav');
const first=await beat(owner,'First',mp3),plain=await beat(owner,'Plain',await file(owner,'mp3')),pack=randomUUID();
await db.query('INSERT INTO library_packs(id,user_id,title) VALUES($1,$2,$3)',[pack,owner.id,'The pack']);
await db.query('INSERT INTO library_pack_beats(pack_id,beat_id,position) VALUES($1,$2,0),($1,$3,1)',[pack,first,plain]);

await new Promise((done,fail)=>{apiServer.once('error',fail);apiServer.listen(0,'127.0.0.1',done);});
const base='http://127.0.0.1:'+apiServer.address().port;
async function call(method,path,{who=owner,body,bearer}={}){
 const headers={Origin:WEB,...(bearer?{Authorization:'Bearer '+bearer}:who?{Cookie:'onece_v2_session='+who.token}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})};
 const response=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
 const text=await response.text();let json=null;try{json=JSON.parse(text);}catch{}
 return {status:response.status,json};
}
const attach=(audio,wavFileId,extra={})=>call('POST',`/api/library/files/${audio}/wav`,{body:{wavFileId},...extra});
const count=async(table,where='true',args=[])=>Number((await db.query(`SELECT count(*) AS n FROM ${table} WHERE ${where}`,args)).rows[0].n);

// ---------- Attaching the WAV ----------
eq((await attach(mp3,wav,{who:null})).status,401);
eq((await attach(mp3,wav,{bearer:'x'.repeat(43)})).status,401,'an old upload token cannot use it');
eq((await attach(mp3,wav,{who:other})).status,404,'someone else\'s beat');
for(const bad of [undefined,null,0,-1,1.5,'2',mp3])eq((await attach(mp3,bad)).status,400,String(bad));
eq((await attach(mp3,await file(other,'wav'))).status,400,'someone else\'s WAV');
eq((await attach(mp3,await file(owner,'wav',{status:'pending'}))).status,400,'an unfinished upload');
eq((await attach(mp3,await file(owner,'mp3'))).status,400,'an MP3 is not a WAV');
eq((await attach(mp3,await file(owner,'zip',{kind:'stems'}))).status,400,'stems are not a WAV');
eq((await attach(await file(owner,'mp3'),wav)).status,404,'audio without a beat');
eq(await count('library_audio_wavs'),0);
const twice=await Promise.all([attach(mp3,wav),attach(mp3,wav)]);
same(twice.map(out=>out.status),[200,200]);
same(twice.map(out=>out.json.attached).sort(),[false,true],'two calls at once make one pair');
same((await attach(mp3,wav)).json,{audioFileId:mp3,wavFileId:wav,attached:false});
eq((await attach(mp3,wavTwo)).status,409,'never replaced silently');
const wavOnly=await file(owner,'wav');await beat(owner,'WAV only',wavOnly);
eq((await attach(wavOnly,wavTwo)).status,409,'the audio is already a WAV');

// ---------- What the owner and everyone else see ----------
const items=(await call('GET','/api/library/files/items')).json.beats;
same(items.filter(item=>item.wav_file_id!=null).map(item=>[item.id,Number(item.wav_file_id),Number(item.wav_size)]),[[first,wav,99]]);
eq(items.length,3,'the pair never repeats or hides a beat');
const one=async id=>(await call('GET','/api/library/files/beat/'+id)).json.beat;
same([Number((await one(first)).wav_file_id),Number((await one(first)).wav_size)],[wav,99]);
same([(await one(plain)).wav_file_id,(await one(plain)).wav_size],[null,null]);
same((await call('GET','/api/library/files/pack-tracks/'+pack)).json.beats.map(track=>[track.id,track.wav_file_id==null?null:Number(track.wav_file_id)]),[[first,wav],[plain,null]]);
const share=async(kind,id,body,who=owner)=>call('POST',`/api/public/share/${kind}/${id}`,{who,body});
const link=(await share('pack',pack,{recipient:'DJ Ben'})).json.token;
const shared=await call('GET','/api/public/shared/'+link,{who:null});
eq(shared.status,200);eq(JSON.stringify(shared.json).includes('wav'),false,'a shared link says nothing about the WAV');
await db.query("INSERT INTO v2_project_access(owner_id,kind,project_id,viewer_id) VALUES($1,'pack',$2,$3)",[owner.id,pack,other.id]);
const media=(viewerId,fileId,shareTokenHash=null)=>resolveAuthorizedMediaFile(db,{ownerId:owner.id,viewerId,fileId,kind:'audio',shareTokenHash});
same([Boolean(await media(other.id,mp3)),Boolean(await media(other.id,wav)),Boolean(await media(null,mp3,sha(link))),Boolean(await media(null,wav,sha(link)))],[true,false,true,false],'guests hear the MP3 and never reach the WAV');
eq(Boolean(await media(owner.id,wav)),true,'the owner downloads it');

// ---------- Links that can be repeated ----------
const saved=randomBytes(32).toString('base64url');
const links=()=>count('v2_project_share_links','token_hash=$1',[sha(saved)]);
same((await share('beat',first,{recipient:'DJ Ben',token:saved})).json,{token:saved});
same((await share('beat',first,{recipient:'DJ Ben',token:saved})).json,{token:saved},'a repeat returns the same link');
same(await Promise.all([share('beat',first,{token:saved}),share('beat',first,{token:saved})]).then(list=>list.map(out=>out.json.token)),[saved,saved]);
eq(await links(),1);
eq((await db.query('SELECT recipient FROM v2_project_share_links WHERE token_hash=$1',[sha(saved)])).rows[0].recipient,'DJ Ben','the person stays the first one');
eq((await share('beat',plain,{token:saved})).status,409,'another project');
eq((await share('pack',pack,{token:saved})).status,409,'another kind');
const foreign=await beat(other,'Bob',await file(other,'mp3'));
eq((await share('beat',foreign,{token:saved},other)).status,409,'another account');
for(const bad of ['short','x'.repeat(44),'!'.repeat(43),7,['a']])eq((await share('beat',first,{token:bad})).status,400);
const fresh=[(await share('beat',first,{})).json.token,(await share('beat',first,{token:null})).json.token];
eq(new Set([...fresh,saved]).size,3,'without a token every call is a new link, as before');

// ---------- Trim and Trash ----------
const queued=async()=>(await db.query('SELECT object_key FROM v2_r2_delete_jobs ORDER BY id')).rows.map(row=>row.object_key.split('.').pop());
const cut=await file(owner,'mp3');
const trimmed=await call('POST',`/api/library/beats/${first}/trim`,{body:{audioFileId:cut,start:0,end:10}});
eq(trimmed.status,200);eq(trimmed.json.originalRemoved,true);
same([(await one(first)).wav_file_id,await count('library_audio_wavs'),await count('library_files','id=ANY($1::bigint[])',[[mp3,wav]])],[null,0,0],'the cut never shows the uncut WAV');
same((await queued()).sort(),['mp3','wav']);

same((await attach(cut,wavTwo)).json.attached,true);
const version=await file(owner,'mp3');
eq((await call('POST',`/api/library/beats/${first}/versions`,{body:{audioFileId:version}})).status,200);
eq((await one(first)).wav_file_id,null,'a new version starts without a WAV');
eq((await call('POST',`/api/library/beats/${first}/versions/1/activate`,{body:{}})).status,200);
eq(Number((await one(first)).wav_file_id),wavTwo,'going back shows it again');

// A WAV that is also the audio of another beat outlives the pair, and the other way round.
const solo=await beat(owner,'Solo',wavTwo);
await moveProjectToTrash(db,{owner:owner.id,kind:'beat',id:solo});
await purgeTrashMetadata(db,owner.id);
eq(await count('library_files','id=$1',[wavTwo]),1,'still the WAV of First');
await db.query("DELETE FROM v2_r2_delete_jobs");
await moveProjectToTrash(db,{owner:owner.id,kind:'beat',id:first});
eq((await attach(cut,wavTwo)).status,409,'a beat in Trash is not changed');
eq(await count('library_audio_wavs'),1,'Trash keeps everything until it is emptied');
const purged=await purgeTrashMetadata(db,owner.id);
eq(purged.removedProjects,1);eq(purged.queuedMedia,3,'both versions and the WAV');
same((await queued()).sort(),['mp3','mp3','wav']);
same([await count('library_audio_wavs'),await count('library_files','id=ANY($1::bigint[])',[[cut,version,wavTwo]])],[0,0]);
eq(await count('library_beats','id=$1',[plain]),1,'other beats stay');

apiServer.close();apiServer.closeAllConnections();await apiPool.end();await db.end();
console.log(`T203 WAV and links: ${checks} checks passed`);
