// T241 the picture of a shared link, made by the API: the real compiled API over
// HTTP, the real drawing process, a disposable PostgreSQL and R2 in memory. Who
// may get the picture, when it is made, every failure, and what Trash removes.
// Only runs against a throwaway database:
//  - CI: S2_TEST_DATABASE_URL (localhost, onece_s2_ci); a fresh onece_t241_ci is created.
//  - Local: T241_LOCAL_DATABASE_URL (localhost) pointing at an EMPTY database.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import {S3Client} from '@aws-sdk/client-s3';
import pg from 'pg';
import sharp from 'sharp';

const local=process.env.T241_LOCAL_DATABASE_URL;
const ci=process.env.S2_TEST_DATABASE_URL;
const isLocalHost=url=>['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
let databaseUrl;
if(local){
 const url=new URL(local);
 if(!['postgres:','postgresql:'].includes(url.protocol)||!isLocalHost(url))throw Error('Refusing non-local T241 database');
 databaseUrl=local;
}else{
 const url=ci?new URL(ci):null;
 if(process.env.CI!=='true'||process.env.GITHUB_ACTIONS!=='true'||!url||!isLocalHost(url)||url.pathname!=='/onece_s2_ci')
  throw Error('Refusing non-disposable PostgreSQL T241 run');
 const admin=new pg.Client({connectionString:ci});
 await admin.connect();
 await admin.query('DROP DATABASE IF EXISTS onece_t241_ci');
 await admin.query('CREATE DATABASE onece_t241_ci');
 await admin.end();
 url.pathname='/onece_t241_ci';
 databaseUrl=url.toString();
}

const sha=value=>createHash('sha256').update(value).digest('hex');
const here=dirname(fileURLToPath(import.meta.url));
const db=new pg.Pool({connectionString:databaseUrl,max:4});
if((await db.query("SELECT to_regclass('public.account_users') AS t")).rows[0].t)throw Error('T241 needs an empty database');
const migrations=resolve(here,'../../../history/database');
const migration=name=>db.query(readFileSync(resolve(migrations,name),'utf8'));
for(const file of readdirSync(migrations).filter(name=>/^\d{3}_.*\.sql$/.test(name)&&!name.includes('safe_psql')).sort())await migration(file);
await migration('051_share_cards.sql'); // running it again changes nothing

const store=new Map(),sources=new Set();
let puts=0,reads=0,drawing=0,together=0,onPut=null,broken='';
S3Client.prototype.send=async command=>{
 const {Key,Body}=command.input,name=command.constructor.name;
 if(name==='PutObjectCommand'){
  drawing--;if(broken==='put')throw Error('storage is down');
  puts++;store.set(Key,Buffer.from(Body));const hook=onPut;onPut=null;await hook?.(Key);return {};
 }
 if(name==='DeleteObjectCommand'){store.delete(Key);return {};}
 if(sources.has(Key)){reads++;drawing++;together=Math.max(together,drawing);}
 if(name!=='GetObjectCommand'||broken==='get'||!store.has(Key)){if(sources.has(Key))drawing--;throw Error('NoSuchKey');}
 return {Body:Readable.from([store.get(Key)])};
};

const WEB='https://web.t241.invalid',PLAIN=WEB+'/landing/og-1200x630.jpg';
Object.assign(process.env,{
 DATABASE_URL:databaseUrl,WEB_ORIGIN:WEB,ADMIN_EMAILS:'',ADMIN_USER_IDS:'',
 GOOGLE_CLIENT_ID:'t241-client',GOOGLE_CLIENT_SECRET:'t241-client-secret-not-real',GOOGLE_REDIRECT_URI:'https://api.t241.invalid/auth/google/callback',
 R2_ACCOUNT_ID:'t241-fake-account',R2_ACCESS_KEY_ID:'t241-fake-key',R2_SECRET_ACCESS_KEY:'t241-fake-secret',R2_BUCKET_NAME:'t241-in-memory'
});
const {apiServer,apiPool}=await import('../dist/server.js');
const {moveProjectToTrash,purgeTrashMetadata}=await import('../dist/trash.js');

let checks=0;
const eq=(actual,expected,message)=>{checks++;assert.equal(actual,expected,message);};
const same=(actual,expected,message)=>{checks++;assert.deepEqual(actual,expected,message);};

// ---------- Seed ----------
const ownerId=Number((await db.query("INSERT INTO account_users(email,email_verified,name,username) VALUES('alice@t241.invalid',true,'Alice','alice_t241') RETURNING id")).rows[0].id);
const session=randomBytes(32).toString('hex');
await db.query("INSERT INTO account_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 day')",[ownerId,sha(session)]);
const photo=(r,g,b)=>sharp({create:{width:300,height:200,channels:3,background:{r,g,b}}}).png().toBuffer();
async function cover(bytes){
 const key=`users/${ownerId}/assets/cover/verified/${randomUUID()}.png`;
 store.set(key,bytes);sources.add(key);
 const id=Number((await db.query(`INSERT INTO library_files(user_id,kind,object_key,original_name,content_type,byte_size,status,sha256)
  VALUES($1,'cover',$2,'Cover.png','image/png',$3,'ready',$4) RETURNING id`,[ownerId,key,bytes.length,sha(bytes)])).rows[0].id);
 return {id,key};
}
async function beat(coverId){
 const id=randomUUID(),track=(await db.query(`INSERT INTO library_files(user_id,kind,object_key,original_name,content_type,byte_size,status,sha256)
  VALUES($1,'audio',$2,'Test.mp3','audio/mpeg',9,'ready',$3) RETURNING id`,[ownerId,`users/${ownerId}/assets/audio/verified/${randomUUID()}.mp3`,sha(id)])).rows[0].id;
 await db.query("INSERT INTO library_beats(id,user_id,title,audio_file_id,cover_file_id) VALUES($1,$2,'Night Drive',$3,$4)",[id,ownerId,track,coverId]);
 return id;
}

await new Promise((done,fail)=>{apiServer.once('error',fail);apiServer.listen(0,'127.0.0.1',done);});
const base='http://127.0.0.1:'+apiServer.address().port;
async function call(method,path,body){
 const response=await fetch(base+path,{method,headers:{Origin:WEB,Cookie:'onece_v2_session='+session,...(body?{'Content-Type':'application/json'}:{})},body:body&&JSON.stringify(body)});
 return {status:response.status,json:await response.json().catch(()=>null)};
}
const link=async(kind,id)=>(await call('POST',`/api/public/share/${kind}/${id}`,{})).json.token;
const settings=async(kind,id,body)=>eq((await call('PATCH',`/api/sharing/${kind}/${id}`,body)).status,200);
/** What a robot gets: no cookie and no Origin. */
async function ask(token,query=''){
 const response=await fetch(base+`/api/public/shared/${token}/card.jpg${query}`,{redirect:'manual'});
 const bytes=Buffer.from(await response.arrayBuffer());
 return {status:response.status,type:response.headers.get('content-type'),cache:response.headers.get('cache-control'),location:response.headers.get('location'),bytes};
}
async function isCard(out,message){
 same([out.status,out.type,out.cache],[200,'image/jpeg','no-store'],message);
 const {format,width,height}=await sharp(out.bytes).metadata();
 same([format,width,height],['jpeg',1200,630],message);
}
const isPlain=(out,message)=>same([out.status,out.location,out.cache,out.bytes.length],[302,PLAIN,'no-store',0],message);
const cardKeys=async id=>(await db.query('SELECT object_key FROM library_share_cards WHERE cover_file_id=$1 ORDER BY kind',[id])).rows.map(row=>row.object_key);

// ---------- Made once, kept, one per cover and kind ----------
const red=await cover(await photo(200,30,30)),one=await beat(red.id),token=await link('beat',one);
const first=await Promise.all([1,2,3,4].map(()=>ask(token)));
for(const out of first){await isCard(out,'a robot gets the card');same(out.bytes,first[0].bytes);}
same([puts,reads],[1,1],'four robots at once make one card');
const [kept]=await cardKeys(red.id);
eq(new RegExp(`^users/${ownerId}/assets/cover/verified/[0-9a-f-]{36}\\.jpg$`).test(kept),true,'a key Trash and the backup know');
same((await ask(token,'?v='+red.id)).bytes,first[0].bytes,'the kept card is the same');
same([puts,reads],[1,1],'and it is not drawn again');

const pack=randomUUID();
await db.query("INSERT INTO library_packs(id,user_id,title,cover_file_id) VALUES($1,$2,'The pack',$3)",[pack,ownerId,red.id]);
const packToken=await link('pack',pack),sleeve=await ask(packToken);
await isCard(sleeve,'a pack has its own card');
eq(sleeve.bytes.equals(first[0].bytes),false);eq((await cardKeys(red.id)).length,2);

const blue=await cover(await photo(20,40,200));
await db.query('UPDATE library_beats SET cover_file_id=$1 WHERE id=$2',[blue.id,one]);
const second=await ask(token);await isCard(second,'a new cover');
eq(second.bytes.equals(first[0].bytes),false,'a new cover gets a new card');
eq(puts,3);

// ---------- The link decides before the kept card ----------
await settings('beat',one,{password:'open sesame'});
isPlain(await ask(token),'a password hides the card');
const {key}=(await call('POST',`/api/public/shared/${token}/unlock`,{password:'open sesame'})).json;
eq(typeof key,'string');
isPlain(await ask(token,'?k='+key),'even with the key of someone who unlocked it');
await settings('beat',one,{password:null,active:false});
isPlain(await ask(token),'a link that is off');
await settings('beat',one,{active:true});
await isCard(await ask(token),'on again');
for(const odd of ['a'.repeat(43),'short','..%2F..%2Fadmin'])isPlain(await ask(odd),odd);
isPlain(await ask(await link('beat',await beat(null))),'no uploaded cover');
await moveProjectToTrash(db,{owner:ownerId,kind:'beat',id:one});
isPlain(await ask(token),'in the Trash');
eq(puts,3,'none of these made a card');

// ---------- Failures are the plain picture, and are not tried forever ----------
const log=console.error;console.error=()=>{};
const bad=await cover(Buffer.from('this is not an image')),badToken=await link('beat',await beat(bad.id));
reads=0;drawing=0;
for(let i=0;i<5;i++)isPlain(await ask(badToken),'a broken cover');
eq(reads,3,'three attempts, then none for a while');
const huge=await cover(Buffer.alloc(16*1024*1024+1)),hugeToken=await link('beat',await beat(huge.id));
isPlain(await ask(hugeToken),'over 16 MB');
const green=await cover(await photo(20,160,40)),greenToken=await link('beat',await beat(green.id));
broken='get';isPlain(await ask(greenToken),'the storage does not answer');
broken='put';await isCard(await ask(greenToken),'drawn but not kept');
same(await cardKeys(green.id),[]);
broken='';await isCard(await ask(greenToken),'kept now');
eq((await cardKeys(green.id)).length,1);
broken='get';isPlain(await ask(greenToken),'the kept card cannot be read');broken='';

// Another process keeps its card first: that one stays and ours is removed.
const raced=await cover(await photo(90,90,20)),racedToken=await link('beat',await beat(raced.id)),winner=`users/${ownerId}/assets/cover/verified/${randomUUID()}.jpg`;
let loser;
onPut=async key=>{loser=key;store.set(winner,Buffer.from('winner'));await db.query("INSERT INTO library_share_cards(cover_file_id,kind,user_id,object_key,byte_size) VALUES($1,'beat',$2,$3,6)",[raced.id,ownerId,winner]);};
await isCard(await ask(racedToken),'the answer is still the card');
same([store.has(loser),await cardKeys(raced.id)],[false,[winner]]);

// The beat is deleted for good while its card is drawn: nothing is left behind.
const gone=await cover(await photo(90,20,90)),goneBeat=await beat(gone.id),goneToken=await link('beat',goneBeat);
onPut=async key=>{loser=key;await moveProjectToTrash(db,{owner:ownerId,kind:'beat',id:goneBeat});await purgeTrashMetadata(db,ownerId);};
isPlain(await ask(goneToken),'deleted meanwhile');
same([store.has(loser),await cardKeys(gone.id)],[false,[]]);

// ---------- Twelve new covers at once: one at a time, a short queue, no error ----------
const crowd=await Promise.all(Array.from({length:12},async(_,i)=>link('beat',await beat((await cover(await photo(i*20,90,200-i*10))).id))));
drawing=0;together=0;
const answers=await Promise.all(crowd.map(each=>ask(each)));
eq(together,1,'one picture at a time');
eq(answers.every(out=>out.status===200||out.location===PLAIN),true);
eq(answers.filter(out=>out.status===302).length>=3,true,'the queue has a limit');
eq(answers.some(out=>out.status===200),true);
console.error=log;

// ---------- Trash and the orphan audit know the cards ----------
await db.query('DELETE FROM v2_r2_delete_jobs');
const audit=/query\('(SELECT object_key FROM library_files .*?)',\[keys\]\)/.exec(readFileSync(resolve(here,'s2-orphan-audit.mjs'),'utf8'))[1];
const greenKeys=[green.key,...await cardKeys(green.id)];
same((await db.query(audit,[greenKeys])).rows.map(row=>row.object_key).sort(),[...greenKeys].sort(),'the audit does not call a card an orphan');
const greenBeat=(await db.query('SELECT id FROM library_beats WHERE cover_file_id=$1',[green.id])).rows[0].id;
await moveProjectToTrash(db,{owner:ownerId,kind:'beat',id:greenBeat});
eq((await cardKeys(green.id)).length,1,'Trash keeps everything until it is emptied');
await purgeTrashMetadata(db,ownerId);
same((await db.query("SELECT object_key FROM v2_r2_delete_jobs WHERE object_key LIKE '%/cover/%'")).rows.map(row=>row.object_key).sort(),[...greenKeys].sort(),'emptying it removes the cover and its card');
same([await cardKeys(green.id),(await cardKeys(red.id)).length],[[],2],'the other cards stay');

apiServer.close();apiServer.closeAllConnections();await apiPool.end();await db.end();
console.log(`T241 picture of a shared link: ${checks} checks passed`);
