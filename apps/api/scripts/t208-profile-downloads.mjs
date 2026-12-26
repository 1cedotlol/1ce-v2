// T208 downloads in the app and on a public profile: the real compiled API over
// HTTP, a disposable PostgreSQL and R2 in memory. One MP3 that the browser saves
// by itself, who may have it, and what counts for the owner.
// Only runs against a throwaway database:
//  - CI: S2_TEST_DATABASE_URL (localhost, onece_s2_ci); a fresh onece_t208_ci is created.
//  - Local: T208_LOCAL_DATABASE_URL (localhost) pointing at an EMPTY database.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {dirname,join,resolve} from 'node:path';
import {S3Client} from '@aws-sdk/client-s3';
import pg from 'pg';

const local=process.env.T208_LOCAL_DATABASE_URL;
const ci=process.env.S2_TEST_DATABASE_URL;
const isLocalHost=url=>['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
let databaseUrl;
if(local){
 const url=new URL(local);
 if(!['postgres:','postgresql:'].includes(url.protocol)||!isLocalHost(url))throw Error('Refusing non-local T208 database');
 databaseUrl=local;
}else{
 const url=ci?new URL(ci):null;
 if(process.env.CI!=='true'||process.env.GITHUB_ACTIONS!=='true'||!url||!isLocalHost(url)||url.pathname!=='/onece_s2_ci')
  throw Error('Refusing non-disposable PostgreSQL T208 run');
 const admin=new pg.Client({connectionString:ci});
 await admin.connect();
 await admin.query('DROP DATABASE IF EXISTS onece_t208_ci');
 await admin.query('CREATE DATABASE onece_t208_ci');
 await admin.end();
 url.pathname='/onece_t208_ci';
 databaseUrl=url.toString();
}

const sha=value=>createHash('sha256').update(value).digest('hex');
const db=new pg.Pool({connectionString:databaseUrl,max:4});
if((await db.query("SELECT to_regclass('public.account_users') AS t")).rows[0].t)throw Error('T208 needs an empty database');
const migrations=resolve(dirname(fileURLToPath(import.meta.url)),'../../../history/database');
for(const file of readdirSync(migrations).filter(name=>/^\d{3}_.*\.sql$/.test(name)&&!name.includes('safe_psql')).sort())
 await db.query(readFileSync(resolve(migrations,file),'utf8'));

// R2 in memory. This CI job has no ffmpeg, so a stand-in writes a marked "MP3".
const temp=mkdtempSync(join(tmpdir(),'t208-'));
process.env.FFMPEG_PATH||=join(temp,'ffmpeg');
if(process.env.FFMPEG_PATH.startsWith(temp))
 writeFileSync(process.env.FFMPEG_PATH,'#!/bin/sh\nfor last; do :; done\nprintf "ID3-copy-of-the-track" > "$last"\n',{mode:0o755});
const store=new Map();
S3Client.prototype.send=async command=>{
 const {Key,Body}=command.input,name=command.constructor.name;
 if(name==='PutObjectCommand'){store.set(Key,Buffer.from(Body));return {};}
 if(name==='DeleteObjectCommand'){store.delete(Key);return {};}
 if(name!=='GetObjectCommand'||!store.has(Key))throw Error('NoSuchKey');
 return {Body:Readable.from([store.get(Key)])};
};

const WEB='https://web.t208.invalid';
Object.assign(process.env,{
 DATABASE_URL:databaseUrl,WEB_ORIGIN:WEB,ADMIN_EMAILS:'',ADMIN_USER_IDS:'',SHARE_DOWNLOAD_ACCESS:'on',
 GOOGLE_CLIENT_ID:'t208-client',GOOGLE_CLIENT_SECRET:'t208-client-secret-not-real',GOOGLE_REDIRECT_URI:'https://api.t208.invalid/auth/google/callback',
 R2_ACCOUNT_ID:'t208-fake-account',R2_ACCESS_KEY_ID:'t208-fake-key',R2_SECRET_ACCESS_KEY:'t208-fake-secret',R2_BUCKET_NAME:'t208-in-memory'
});
const {apiServer,apiPool}=await import('../dist/server.js');

let checks=0;
const eq=(actual,expected,message)=>{checks++;assert.equal(actual,expected,message);};
const same=(actual,expected,message)=>{checks++;assert.deepEqual(actual,expected,message);};

// ---------- Seed ----------
async function account(username){
 const id=Number((await db.query('INSERT INTO account_users(email,email_verified,name,username) VALUES($1,true,$2,$2) RETURNING id',[username+'@t208.invalid',username])).rows[0].id);
 const token=randomBytes(32).toString('hex');
 await db.query("INSERT INTO account_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 day')",[id,sha(token)]);
 return {id,token};
}
const [owner,fan,guest,friend,stranger]=[await account('alice_t208'),await account('fan_t208'),await account('guest_t208'),await account('friend_t208'),await account('eve_t208')];
function wavBytes(){
 const data=randomBytes(44100),head=Buffer.alloc(44);
 head.write('RIFF',0);head.writeUInt32LE(36+data.length,4);head.write('WAVEfmt ',8);head.writeUInt32LE(16,16);head.writeUInt16LE(1,20);head.writeUInt16LE(1,22);
 head.writeUInt32LE(44100,24);head.writeUInt32LE(88200,28);head.writeUInt16LE(2,32);head.writeUInt16LE(16,34);head.write('data',36);head.writeUInt32LE(data.length,40);
 return Buffer.concat([head,data]);
}
async function beat(title,ext='mp3'){
 const bytes=ext==='wav'?wavBytes():Buffer.concat([Buffer.from('ID3'),randomBytes(100_000)]),key=`users/${owner.id}/assets/audio/verified/${randomUUID()}.${ext}`,id=randomUUID();
 store.set(key,bytes);
 const audio=Number((await db.query(`INSERT INTO library_files(user_id,kind,object_key,original_name,content_type,byte_size,status,sha256)
  VALUES($1,'audio',$2,$3,$4,$5,'ready',$6) RETURNING id`,[owner.id,key,'Test.'+ext,ext==='wav'?'audio/wav':'audio/mpeg',bytes.length,sha(bytes)])).rows[0].id);
 await db.query('INSERT INTO library_beats(id,user_id,title,audio_file_id) VALUES($1,$2,$3,$4)',[id,owner.id,title,audio]);
 return {id,bytes,audio};
}
async function packOf(title,beats){
 const id=randomUUID();
 await db.query('INSERT INTO library_packs(id,user_id,title) VALUES($1,$2,$3)',[id,owner.id,title]);
 for(const [index,item] of beats.entries())await db.query('INSERT INTO library_pack_beats(pack_id,beat_id,position) VALUES($1,$2,$3)',[id,item.id,index]);
 return id;
}

await new Promise((done,fail)=>{apiServer.once('error',fail);apiServer.listen(0,'127.0.0.1',done);});
const base='http://127.0.0.1:'+apiServer.address().port;
async function call(method,path,{who=null,body}={}){
 const headers={Origin:WEB,'User-Agent':'Mozilla/5.0 Chrome/140 Safari/537.36',...(who?{Cookie:'onece_v2_session='+who.token}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})};
 const response=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
 const bytes=Buffer.from(await response.arrayBuffer());let json=null;try{json=JSON.parse(bytes.toString());}catch{}
 return {status:response.status,type:response.headers.get('content-type'),headers:response.headers,bytes,json};
}
const done=async(method,path,options)=>{const out=await call(method,path,options);eq(out.status,200,path);return out;};
const publish=(kind,id)=>done('POST',`/api/public/publish/${kind}/${id}`,{who:owner});
const settings=body=>done('PATCH','/api/sharing/pack/'+linked,{who:owner,body});
const events=async()=>(await db.query("SELECT kind,project_id::text AS project,beat_id::text AS beat,viewer_id AS viewer,token_hash,visit_id::text AS visit FROM v2_share_events WHERE event='download' ORDER BY id")).rows;
const hits=async()=>Number((await db.query("SELECT COALESCE(sum(hits),0) AS n FROM v2_api_rate_limits WHERE scope='activity-download'")).rows[0].n);
const file=(kind,project,item,scope='public')=>`/api/${scope}/download/${owner.id}/${kind}/${project}/${item.id}`;
/** Asks first and then downloads, as the page does; both must give the same answer. */
async function get(path,who,query=''){
 const before=[(await events()).length,await hits()],asked=await call('GET',path+'?check=1'+(query&&'&'+query),{who});
 same([(await events()).length,await hits()],before,'asking counts nothing');
 const out=await call('GET',path+(query&&'?'+query),{who});
 eq(asked.status,out.status,path);
 if(out.status===200)same(asked.json,{ok:true,files:1,bytes:out.bytes.length});else same(asked.json,out.json);
 return out;
}
const refusal=async(status,path,who,query)=>{const out=await get(path,who,query);eq(out.status,status,path);return out.json;};
/** An MP3 that the browser saves with the name of the track. */
function saved(out,title,bytes){
 same([out.status,out.type,out.headers.get('cache-control'),out.headers.get('x-content-type-options')],[200,'audio/mpeg','private, no-store','nosniff'],title);
 eq(out.headers.get('content-disposition').split("filename*=UTF-8''")[1],encodeURIComponent(title+'.mp3'));
 assert.match(out.headers.get('content-disposition'),/^attachment; /);
 if(bytes)same(out.bytes,bytes,title);else eq(out.bytes.toString('latin1',0,3),'ID3','a stored WAV goes out as MP3');
}

// ---------- A public profile, with and without an account ----------
const [song,wav,hidden]=[await beat('Noite é 夜'),await beat('Takeoff','wav'),await beat('Hidden')];
const pack=await packOf('On the profile',[song,wav]),secret=await packOf('Secret',[song,hidden]);
for(const who of [null,stranger])for(const path of [file('pack',pack,song),file('beat',song.id,song)])
 same(await refusal(404,path,who),{error:'Track not found'},'nothing is published yet');
await publish('pack',pack);await publish('beat',hidden.id);
for(const who of [null,fan]){
 saved(await get(file('pack',pack,song),who),'Noite é 夜',song.bytes);
 saved(await get(file('pack',pack,wav),who),'Takeoff');
 saved(await get(file('beat',hidden.id,hidden),who),'Hidden',hidden.bytes);
 await refusal(404,file('pack',pack,hidden),who);
 await refusal(404,file('pack',secret,song),who);
 await refusal(404,file('beat',song.id,song),who);
}
saved(await get(file('pack',pack.toUpperCase(),{id:song.id.toUpperCase()}),null),'Noite é 夜',song.bytes);
saved(await get(file('pack',pack,wav),owner),'Takeoff');
same([await events(),await hits()],[[],0],'a profile never counted downloads, and still does not');

// Only this shape and only GET.
for(const path of [file('pack',pack,song)+'/x',file('song',pack,song),file('pack','x',song),file('pack',pack,{id:'x'}),`/api/public/download/99999999999/pack/${pack}/${song.id}`])
 eq((await call('GET',path,{who:stranger})).status,404,path);
eq((await call('POST',file('pack',pack,song),{who:stranger,body:{}})).status,404);

// Saved projects stay with the person after Unpublish; for the others they are gone.
await done('POST',`/api/public/save/${owner.id}/beat/${hidden.id}`,{who:fan});
await done('DELETE','/api/public/publish/beat/'+hidden.id,{who:owner});
saved(await get(file('beat',hidden.id,hidden),fan),'Hidden',hidden.bytes);
await refusal(404,file('beat',hidden.id,hidden),null);await refusal(404,file('beat',hidden.id,hidden),stranger);
same(await events(),[],'a saved project neither');

// ---------- Opened through a link: the rules of the link, and it counts ----------
const [one,two]=[await beat('One'),await beat('Two')],linked=await packOf('Linked',[one,two]);
const token=(await done('POST','/api/public/share/pack/'+linked,{who:owner,body:{}})).json.token,first=file('pack',linked,one),second=file('pack',linked,two);
await refusal(404,first,guest);
await done('POST','/api/public/redeem/'+token,{who:guest});
const visit=randomUUID();
saved(await get(first,guest,'v='+visit),'One',one.bytes);
same([await events(),await hits()],[[{kind:'pack',project:linked,beat:one.id,viewer:guest.id,token_hash:sha(token),visit}],1]);
await refusal(404,first,null);await refusal(404,first,stranger);
eq((await call('GET',`/api/public/audio/${owner.id}/${one.audio}`,{who:guest})).status,200);
await refusal(404,file('beat',one.id,one),guest);
await settings({downloads:'custom',trackDownloads:{[two.id]:false}});
same(await refusal(403,second,guest),{error:'Downloads are off for this track'});
eq((await get(first,guest)).status,200);
await settings({downloads:'none'});await refusal(403,first,guest);
await settings({downloads:'all',downloadAccess:'account'});eq((await get(first,guest)).status,200);
await settings({downloadAccess:'contact'});
eq((await refusal(403,first,guest)).downloadAccess,'contact','the page knows what to ask');
const key=(await call('POST','/api/activity/contact',{who:guest,body:{ownerId:owner.id,kind:'pack',projectId:linked,name:'Nina',email:'nina@t208.invalid',accepted:true}})).json.key;
eq((await get(first,guest,'d='+key)).status,200);
same((await done('GET',`/api/sharing/pack/${linked}/contacts`,{who:owner})).json.contacts.map(item=>[item.name,item.downloads]),[['Nina',1]],'the question is not a download');

// ---------- Invited by @username ----------
const invite=permission=>done('POST',`/api/sharing/pack/${linked}/people`,{who:owner,body:{username:'friend_t208',permission}});
await invite('listen');await refusal(403,first,friend);
await invite('download');saved(await get(first,friend),'One',one.bytes);
eq((await events()).at(-1).viewer,friend.id,'without the form of the link');

// Pages opened before T208 use the address of the app, with the same answers.
eq((await get(file('pack',linked,one,'activity'),friend)).status,200);
await refusal(403,file('pack',linked,one,'activity'),guest);
await refusal(404,file('pack',linked,one,'activity'),stranger);
eq((await call('GET',file('pack',linked,one,'activity'))).status,401);
eq((await events()).length,6);

// Published as well: free for everyone, and a person of the link still counts.
await settings({downloads:'none'});await publish('pack',linked);
for(const who of [null,stranger,guest])saved(await get(first,who),'One',one.bytes);
eq((await events()).length,7);eq((await events()).at(-1).viewer,guest.id);

// ---------- The limit of a person, and a conversion that fails ----------
await db.query("UPDATE v2_api_rate_limits SET hits=199,window_started_at=now() WHERE scope='activity-download' AND subject_hash=$1",[sha(String(guest.id))]);
eq((await get(first,guest)).status,200,'the last one of the hour');
for(const query of ['?check=1','']){
 const full=await call('GET',first+query,{who:guest});
 same([full.status,full.json.error],[429,'Too many downloads. Try again later.'],'the question sees the limit');
}
eq((await call('GET',first,{who:friend})).status,200,'each person has their own');
const broken=await beat('Broken','wav'),converter=process.env.FFMPEG_PATH;
await publish('beat',broken.id);
const log=console.error;console.error=()=>{};
process.env.FFMPEG_PATH=join(temp,'missing');
for(const query of ['?check=1','']){
 const out=await call('GET',file('beat',broken.id,broken)+query);
 same([out.status,out.headers.get('retry-after')],[503,'60'],'never the WAV');
}
process.env.FFMPEG_PATH=converter;console.error=log;

// ---------- Trash ----------
await db.query('UPDATE library_beats SET deleted_at=now() WHERE id=$1',[wav.id]);
await refusal(404,file('pack',pack,wav),null);
await db.query('UPDATE library_packs SET deleted_at=now() WHERE id=$1',[pack]);
await refusal(404,file('pack',pack,song),null);await refusal(404,file('pack',pack,song),owner);

apiServer.close();apiServer.closeAllConnections();await apiPool.end();await db.end();rmSync(temp,{recursive:true,force:true});
console.log(`T208 downloads in the app and on a public profile: ${checks} checks passed`);
