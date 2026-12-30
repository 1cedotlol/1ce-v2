// T221 user dashboard: the real compiled API over HTTP and a disposable
// PostgreSQL. Two accounts with their own links; each one reads only its own
// numbers and events. Only runs against a throwaway database:
//  - CI: S2_TEST_DATABASE_URL (localhost, onece_s2_ci); a fresh onece_t221_ci is created.
//  - Local: T221_LOCAL_DATABASE_URL (localhost) pointing at an EMPTY database.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import pg from 'pg';

const local=process.env.T221_LOCAL_DATABASE_URL;
const ci=process.env.S2_TEST_DATABASE_URL;
const isLocalHost=url=>['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
let databaseUrl;
if(local){
 const url=new URL(local);
 if(!['postgres:','postgresql:'].includes(url.protocol)||!isLocalHost(url))throw Error('Refusing non-local T221 database');
 databaseUrl=local;
}else{
 const url=ci?new URL(ci):null;
 if(process.env.CI!=='true'||process.env.GITHUB_ACTIONS!=='true'||!url||!isLocalHost(url)||url.pathname!=='/onece_s2_ci')
  throw Error('Refusing non-disposable PostgreSQL T221 run');
 const admin=new pg.Client({connectionString:ci});
 await admin.connect();
 await admin.query('DROP DATABASE IF EXISTS onece_t221_ci');
 await admin.query('CREATE DATABASE onece_t221_ci');
 await admin.end();
 url.pathname='/onece_t221_ci';
 databaseUrl=url.toString();
}

const sha=value=>createHash('sha256').update(String(value)).digest('hex');
const db=new pg.Pool({connectionString:databaseUrl,max:4});
if((await db.query("SELECT to_regclass('public.account_users') AS t")).rows[0].t)throw Error('T221 needs an empty database');
const migrations=resolve(dirname(fileURLToPath(import.meta.url)),'../../../history/database');
for(const file of readdirSync(migrations).filter(name=>/^\d{3}_.*\.sql$/.test(name)&&!name.includes('safe_psql')).sort())await db.query(readFileSync(resolve(migrations,file),'utf8'));

const WEB='https://web.t221.invalid';
Object.assign(process.env,{
 DATABASE_URL:databaseUrl,WEB_ORIGIN:WEB,ADMIN_EMAILS:'alice_t221@t221.invalid',ADMIN_USER_IDS:'',
 GOOGLE_CLIENT_ID:'t221-client',GOOGLE_CLIENT_SECRET:'t221-client-secret-not-real',GOOGLE_REDIRECT_URI:'https://api.t221.invalid/auth/google/callback',
 R2_ACCOUNT_ID:'t221-fake-account',R2_ACCESS_KEY_ID:'t221-fake-key',R2_SECRET_ACCESS_KEY:'t221-fake-secret',R2_BUCKET_NAME:'t221-never-used'
});
const {apiServer,apiPool}=await import('../dist/server.js');
let checks=0;
const eq=(actual,expected,message)=>{checks++;assert.equal(actual,expected,message);};
const same=(actual,expected,message)=>{checks++;assert.deepEqual(actual,expected,message);};
const ok=(value,message)=>{checks++;assert.ok(value,message);};

// ---------- Seed ----------
async function account(username,name){
 const id=Number((await db.query('INSERT INTO account_users(email,email_verified,name,username) VALUES($1,true,$2,$3) RETURNING id',[username+'@t221.invalid',name,username])).rows[0].id);
 const token=randomBytes(32).toString('hex');
 await db.query("INSERT INTO account_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 day')",[id,sha(token)]);
 return {id,token};
}
const alice=await account('alice_t221','Alice'),bob=await account('bob_t221','Bob'),nina=await account('nina_t221','Nina');
async function beat(user,title){
 const file=(await db.query(`INSERT INTO library_files(user_id,kind,object_key,original_name,content_type,byte_size,status,sha256)
  VALUES($1,'audio',$2,$3,'audio/mpeg',4,'ready',$4) RETURNING id`,[user.id,'users/'+user.id+'/t221/'+randomUUID()+'.mp3',title+'.mp3',sha(randomUUID())])).rows[0].id;
 const id=randomUUID();
 await db.query('INSERT INTO library_beats(id,user_id,title,audio_file_id) VALUES($1,$2,$3,$4)',[id,user.id,title,file]);
 return id;
}
const single=await beat(alice,'Single'),inPack=await beat(alice,'In the pack'),thrown=await beat(alice,'Thrown away'),pack=randomUUID();
await db.query('INSERT INTO library_packs(id,user_id,title) VALUES($1,$2,$3)',[pack,alice.id,'The pack']);
await db.query('INSERT INTO library_pack_beats(pack_id,beat_id,position) VALUES($1,$2,0)',[pack,inPack]);
await db.query('UPDATE library_beats SET deleted_at=now() WHERE id=$1',[thrown]);
const bobs=await beat(bob,'Bob secret');

// The first moment of the São Paulo day that is `back` days ago, moved by `shift`.
const at=(back,shift='0 seconds')=>`(((now() AT TIME ZONE 'America/Sao_Paulo')::date-${back})::timestamp AT TIME ZONE 'America/Sao_Paulo'+interval '${shift}')`;
async function event(user,kind,project,type,when,extra={}){
 const fields={owner_id:user.id,kind,project_id:project,event:type,...extra},names=Object.keys(fields);
 return String((await db.query(`INSERT INTO v2_share_events(${names.join(',')},created_at) VALUES(${names.map((_,index)=>'$'+(index+1)).join(',')},${when}) RETURNING id`,Object.values(fields))).rows[0].id);
}
await new Promise((done,fail)=>{apiServer.once('error',fail);apiServer.listen(0,'127.0.0.1',done);});
const base='http://127.0.0.1:'+apiServer.address().port;
async function call(path,who=alice,{method='GET',body}={}){
 const response=await fetch(base+path,{method,headers:{Origin:WEB,...(who?{Cookie:'onece_v2_session='+who.token}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body&&JSON.stringify(body)});
 const text=await response.text();
 // Nobody's e-mail leaves through any answer of this run.
 ok(!text.includes('.invalid'),path+' has no e-mail');
 return {status:response.status,json:JSON.parse(text),cache:response.headers.get('cache-control')};
}
const D='/api/dashboard',A=D+'/activity';
const zero={opens:0,plays:0,listenedSeconds:0,downloads:0,comments:0,uploads:0,contacts:0};

// ---------- Access and parameters ----------
for(const path of [D,A,A+'/1']){eq((await call(path,null)).status,401,path);eq((await call(path,alice,{method:'POST',body:{}})).status,405,path);}
for(const path of [D+'/other',A+'/1/2'])eq((await call(path)).status,404,path);
for(const query of ['?days=1','?days=31','?days=x','?days=-7'])eq((await call(D+query)).status,400,query);
for(const query of ['?type=beta-request','?kind=folder','?projectId='+pack,'?kind=pack&projectId=1','?limit=0','?limit=51','?limit=x','?cursor=x','?cursor=1','?cursor=1.0','?cursor=1.2.3',"?type=open'"])eq((await call(A+query)).status,400,query);

// ---------- Empty account ----------
let out=await call(D);
eq(out.status,200);eq(out.cache,'no-store');eq(out.json.days,30);eq(out.json.timeZone,'America/Sao_Paulo');
same(out.json.totals,zero);same(out.json.previous,zero);same(out.json.projects,[]);eq(out.json.daily.length,30);
same((await call(A)).json,{items:[],nextCursor:null});

// ---------- Numbers, days and the two periods ----------
const visit=randomUUID();
const contact=(await db.query(`INSERT INTO v2_share_contacts(owner_id,kind,project_id,name,email,key_hash,key_expires_at) VALUES($1,'pack',$2,'Leo','leo@secret.invalid',$3,now()) RETURNING id`,[alice.id,pack,sha('leo')])).rows[0].id;
await db.query(`INSERT INTO v2_share_contacts(owner_id,kind,project_id,name,email,key_hash,key_expires_at,created_at) VALUES($1,'pack',$2,'Old','old@secret.invalid',$3,now(),${at(8)})`,[alice.id,pack,sha('old')]);
await event(alice,'pack',pack,'open',at(6));                          // first moment of the 7 days
await event(alice,'pack',pack,'open',at(6,'-1 microsecond'));          // last moment of the period before
await event(alice,'pack',pack,'open',at(13));                          // first moment of the period before
await event(alice,'pack',pack,'open',at(13,'-1 microsecond'));         // in neither
await event(alice,'pack',pack,'play',at(0),{beat_id:inPack,viewer_id:nina.id,play_id:randomUUID(),seconds:50,listened:70,duration:100,visit_id:visit});
await event(alice,'pack',pack,'play',at(1),{beat_id:inPack,play_id:randomUUID(),seconds:30,duration:100}); // before T198: no measured time
await event(alice,'pack',pack,'play',at(9),{beat_id:inPack,play_id:randomUUID(),seconds:30,duration:100});
const named=await event(alice,'pack',pack,'download',at(1),{beat_id:inPack,contact_id:contact,visit_id:visit});
await event(alice,'beat',single,'comment',at(2),{beat_id:single});
await event(alice,'beat',single,'upload',at(3));
const inTrash=await event(alice,'beat',thrown,'open',at(4));
const gone=await event(alice,'pack',randomUUID(),'open',at(5));        // no such project any more
const mine=await event(alice,'pack',pack,'open',at(0),{viewer_id:alice.id}); // the owner never counts
const secret=await event(bob,'beat',bobs,'play',at(0),{beat_id:bobs,viewer_id:alice.id,play_id:randomUUID(),listened:9});

out=(await call(D+'?days=7')).json;
same(out.totals,{opens:3,plays:2,listenedSeconds:70,downloads:1,comments:1,uploads:1,contacts:1});
same(out.previous,{opens:2,plays:1,listenedSeconds:null,downloads:0,comments:0,uploads:0,contacts:1},'a play without a measured time is not 0 seconds');
eq(out.daily.length,7);
same(out.daily.map(day=>[day.opens,day.plays,day.downloads]),[[1,0,0],[1,0,0],[1,0,0],[0,0,0],[0,0,0],[0,1,1],[0,1,0]]);
const today=(await db.query("SELECT to_char(now() AT TIME ZONE 'America/Sao_Paulo','YYYY-MM-DD') AS day")).rows[0].day;
eq(out.daily[6].date,today);
same(out.projects.map(({lastAt,...project})=>project),[
 {kind:'pack',id:pack,title:'The pack',active:true,notify:true,opens:1,plays:2,downloads:1,comments:0,uploads:0},
 {kind:'beat',id:single,title:'Single',active:true,notify:true,opens:0,plays:0,downloads:0,comments:1,uploads:1}
],'projects in the trash and the ones that are gone stay out of the list');
eq(new Date(out.projects[0].lastAt).getTime(),(await db.query(`SELECT ${at(0)} AS t`)).rows[0].t.getTime());
eq((await call(D+'?days=30')).json.totals.opens,6);
eq((await call(D+'?days=90')).json.daily.length,90);

// ---------- Two accounts ----------
out=(await call(D,bob)).json;
same(out.totals,{...zero,plays:1,listenedSeconds:9});same(out.projects.map(project=>project.id),[bobs]);
same((await call(A,bob)).json.items.map(item=>item.id),[secret]);
const all=(await call(A+'?limit=50')).json.items;
eq(all.length,12);ok(!all.some(item=>item.id===secret||item.id===mine));
same((await call(A+'?kind=beat&projectId='+bobs)).json,{items:[],nextCursor:null},"someone else's project is only empty");
const missing=await call(A+'/999999999');
eq(missing.status,404);
for(const id of [secret,mine,'0','x','beta-1','9'.repeat(19),'1%27'])same(await call(A+'/'+id),missing,id);
same((await call(A+'/'+secret,bob)).json.item.id,secret);
for(const id of all.map(item=>item.id))eq((await call(A+'/'+id,bob)).status,404);
eq((await call(D,nina)).json.totals.plays,0,"a visitor's own plays are the owner's numbers");

// ---------- Items ----------
const keys=['beatId','beatTitle','contact','createdAt','duration','event','id','kind','listenedSeconds','projectId','projectTitle','recipient','seconds','viewer'];
for(const item of all)same(Object.keys(item).sort(),keys);
same(all.find(item=>item.id===named).contact,{name:'Leo'},'the name only');
eq(all.find(item=>item.id===inTrash).projectTitle,'Thrown away');
eq(all.find(item=>item.id===gone).projectTitle,null);eq((await call(A+'/'+gone)).status,200);
same((await call(A+'?type=download')).json.items.map(item=>item.id),[named]);
same((await call(A+'?kind=beat')).json.items.map(item=>item.event),['comment','upload','open']);
same((await call(A+'?type=upload&kind=beat&projectId='+single.toUpperCase())).json.items.map(item=>item.projectId),[single]);
same((await call(A+'?type=&kind=&projectId=&cursor=&limit=')).json.items,all,'empty filters are no filters');

// ---------- The bell keeps its format, and each of its events opens here ----------
await db.query("INSERT INTO v2_beta_invites(name,email,about,status) VALUES('Ana','ana@secret.invalid','beats','pending')");
let bell=(await call('/api/notifications')).json;
same(Object.keys(bell).sort(),['alerts','items','unread']);same(bell.alerts,[],'T223: admins also get the failed sign-in alerts');eq(bell.items.length,13);
eq(bell.items.filter(item=>item.event==='beta-request').length,1,'the admin still sees requests in the bell');
eq((await call(A+'?limit=50')).json.items.length,12,'and never here');
for(const item of bell.items.filter(item=>item.event!=='beta-request'))same((await call(A+'/'+item.id)).json,{item});

// ---------- The switches that already exist ----------
eq((await call('/api/sharing/pack/'+pack,alice,{method:'PATCH',body:{active:false,notify:false}})).status,200);
out=(await call(D+'?days=7')).json;
eq(out.projects[0].active,false);eq(out.projects[0].notify,false);eq(out.totals.plays,2,'a silent project still counts');
bell=(await call('/api/notifications')).json;ok(!bell.items.some(item=>item.projectId===pack));
eq((await call(A+'?kind=pack&projectId='+pack)).json.items.length,8);

// ---------- Pages: same instant, neighbouring microseconds, new events in between ----------
const expected=[];
for(let index=0;index<12;index++)expected.unshift(await event(bob,'beat',bobs,'open',at(3,Math.floor(index/4)+' microseconds'),{beat_id:bobs}));
const seen=[];let cursor='',pages=0;
do{
 const page=(await call(A+'?type=open&limit=5'+(cursor&&'&cursor='+encodeURIComponent(cursor)),bob)).json;
 seen.push(...page.items.map(item=>item.id));cursor=page.nextCursor;pages++;
 await event(bob,'beat',bobs,'open','now()');
}while(cursor);
same(seen,expected,'no item twice, none missing');eq(pages,3);
eq((await call(A+'?type=open&limit=15',bob)).json.nextCursor,null,'a last page that is exactly full has no next one');

// ---------- At most 20 projects, busiest first ----------
for(let index=0;index<21;index++){
 const id=await beat(nina,'Beat '+index);
 for(let times=0;times<=index;times++)await event(nina,'beat',id,'open',at(0));
}
out=(await call(D,nina)).json;
eq(out.projects.length,20);same(out.projects.map(project=>project.opens),Array.from({length:20},(_,index)=>21-index));eq(out.totals.opens,231);

// ---------- After 90 days the person is gone, the numbers are not ----------
const {anonymizeOldVisitsV2}=await import('../dist/share-listens.js');
const old=await event(alice,'pack',pack,'download',at(100),{beat_id:inPack,viewer_id:nina.id,contact_id:contact,visit_id:randomUUID()});
eq((await call(A+'/'+old)).json.item.viewer.username,'nina_t221');
await anonymizeOldVisitsV2(db);
const {item}=(await call(A+'/'+old)).json;eq(item.viewer,null);eq(item.contact,null);
eq((await call(D+'?days=90')).json.previous.downloads,1);

console.log(`T221 user dashboard: ${checks} checks passed`);
await new Promise(done=>{apiServer.close(done);apiServer.closeAllConnections?.();});
await apiPool.end();await db.end();
