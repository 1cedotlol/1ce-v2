// T200 who can download from a share link: the real compiled API over HTTP and
// a disposable PostgreSQL. The three modes on every download route, for a guest,
// a signed-in visitor, invited people, the owner and an unrelated account; plus
// what is stored, who reads it, and every way it is deleted.
// Only runs against a throwaway database:
//  - CI: S2_TEST_DATABASE_URL (localhost, onece_s2_ci); a fresh onece_t200_ci is created.
//  - Local: T200_LOCAL_DATABASE_URL (localhost) pointing at an EMPTY database.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import pg from 'pg';

const local=process.env.T200_LOCAL_DATABASE_URL;
const ci=process.env.S2_TEST_DATABASE_URL;
const isLocalHost=url=>['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
let databaseUrl;
if(local){
 const url=new URL(local);
 if(!['postgres:','postgresql:'].includes(url.protocol)||!isLocalHost(url))throw Error('Refusing non-local T200 database');
 databaseUrl=local;
}else{
 const url=ci?new URL(ci):null;
 if(process.env.CI!=='true'||process.env.GITHUB_ACTIONS!=='true'||!url||!isLocalHost(url)||url.pathname!=='/onece_s2_ci')
  throw Error('Refusing non-disposable PostgreSQL T200 run');
 const admin=new pg.Client({connectionString:ci});
 await admin.connect();
 await admin.query('DROP DATABASE IF EXISTS onece_t200_ci');
 await admin.query('CREATE DATABASE onece_t200_ci');
 await admin.end();
 url.pathname='/onece_t200_ci';
 databaseUrl=url.toString();
}

const sha=value=>createHash('sha256').update(String(value)).digest('hex');
const db=new pg.Pool({connectionString:databaseUrl,max:4});
if((await db.query("SELECT to_regclass('public.account_users') AS t")).rows[0].t)throw Error('T200 needs an empty database');
const migrations=resolve(dirname(fileURLToPath(import.meta.url)),'../../../history/database');
const migration=name=>db.query(readFileSync(resolve(migrations,name),'utf8'));
for(const file of readdirSync(migrations).filter(name=>/^\d{3}_.*\.sql$/.test(name)&&!name.includes('safe_psql')).sort())await migration(file);
await migration('045_share_download_access.sql'); // running it again changes nothing

const WEB='https://web.t200.invalid';
Object.assign(process.env,{
 DATABASE_URL:databaseUrl,WEB_ORIGIN:WEB,ADMIN_EMAILS:'',ADMIN_USER_IDS:'',
 GOOGLE_CLIENT_ID:'t200-client',GOOGLE_CLIENT_SECRET:'t200-client-secret-not-real',GOOGLE_REDIRECT_URI:'https://api.t200.invalid/auth/google/callback',
 R2_ACCOUNT_ID:'t200-fake-account',R2_ACCESS_KEY_ID:'t200-fake-key',R2_SECRET_ACCESS_KEY:'t200-fake-secret',R2_BUCKET_NAME:'t200-never-used'
});
const {apiServer,apiPool}=await import('../dist/server.js');
const {handleProjectSharing}=await import('../dist/project-sharing.js');
const {anonymizeOldVisitsV2}=await import('../dist/share-listens.js');
const {deleteOldShareContactsV2}=await import('../dist/share-download-access.js');
const {purgeTrashMetadata}=await import('../dist/trash.js');

let checks=0;
const eq=(actual,expected,message)=>{checks++;assert.equal(actual,expected,message);};
const same=(actual,expected,message)=>{checks++;assert.deepEqual(actual,expected,message);};
const ok=(value,message)=>{checks++;assert.ok(value,message);};

// ---------- Seed ----------
async function account(username,name){
 const id=Number((await db.query('INSERT INTO account_users(email,email_verified,name,username) VALUES($1,true,$2,$3) RETURNING id',[username+'@t200.invalid',name,username])).rows[0].id);
 const token=randomBytes(32).toString('hex');
 await db.query("INSERT INTO account_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 day')",[id,sha(token)]);
 return {id,token};
}
const owner=await account('alice_t200','Alice'),nina=await account('nina_t200','Nina'),stranger=await account('bob_t200','Bob');
async function beat(user,title){
 const file=(await db.query(`INSERT INTO library_files(user_id,kind,object_key,original_name,content_type,byte_size,status,sha256)
  VALUES($1,'audio',$2,$3,'audio/mpeg',4,'ready',$4) RETURNING id`,[user.id,'users/'+user.id+'/t200/'+randomUUID()+'.mp3',title+'.mp3',sha(randomUUID())])).rows[0].id;
 const id=randomUUID();
 await db.query('INSERT INTO library_beats(id,user_id,title,audio_file_id) VALUES($1,$2,$3,$4)',[id,user.id,title,file]);
 return id;
}
const first=await beat(owner,'First'),second=await beat(owner,'Second'),outside=await beat(owner,'Outside'),pack=randomUUID();
await db.query('INSERT INTO library_packs(id,user_id,title) VALUES($1,$2,$3)',[pack,owner.id,'The pack']);
await db.query('INSERT INTO library_pack_beats(pack_id,beat_id,position) VALUES($1,$2,0),($1,$3,1)',[pack,first,second]);

await new Promise((done,fail)=>{apiServer.once('error',fail);apiServer.listen(0,'127.0.0.1',done);});
const base='http://127.0.0.1:'+apiServer.address().port;
const PHONE='Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Instagram 350.0.0';
async function call(method,path,{who,body,agent=PHONE,type='application/json',at=base,ip}={}){
 const headers={Origin:WEB,'User-Agent':agent,...(ip?{'X-Forwarded-For':ip}:{}),...(who?{Cookie:'onece_v2_session='+who.token}:{}),...(body===undefined?{}:{'Content-Type':type})};
 const response=await fetch(at+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
 const text=await response.text();let json=null;try{json=JSON.parse(text);}catch{}
 return {status:response.status,text,json};
}
const rows=async(where,args=[])=>(await db.query('SELECT * FROM v2_share_events WHERE '+where+' ORDER BY id',args)).rows;
const contactRows=async()=>(await db.query('SELECT * FROM v2_share_contacts ORDER BY id')).rows;
// Downloads need storage: a second small server with the same handler and a fake one.
const storageFactory=()=>({bucket:'t200',s3:{async send(){return {Body:Readable.from([Buffer.from('ID3!')])};}}});
const people=new Map();
const files=createServer((req,res)=>{void handleProjectSharing(req,res,new URL(req.url,'http://x').pathname,db,async request=>people.get(request.headers.cookie)??null,{storageFactory});});
await new Promise(done=>files.listen(0,'127.0.0.1',done));
const at='http://127.0.0.1:'+files.address().port;
const ivan=await account('ivan_t200','Ivan'),lia=await account('lia_t200','Lia');
for(const person of [owner,nina,stranger,ivan,lia])people.set('onece_v2_session='+person.token,{id:person.id});

const token=(await call('POST','/api/public/share/pack/'+pack,{who:owner,body:{recipient:'DJ Ben'}})).json.token;
const settingsPath=`/api/sharing/pack/${pack}`;
const patch=(body,who=owner)=>call('PATCH',settingsPath,{who,body});
const settings=async()=>(await call('GET',settingsPath,{who:owner})).json;
const get=(query='',extra={})=>call('GET',`/api/public/shared/${token}/download/${extra.beat??first}${query}`,{at,...extra});
const inApp=(who,query='',beatId=first)=>call('GET',`/api/activity/download/${owner.id}/pack/${pack}/${beatId}${query}`,{at,who});
const page=async who=>(await call('GET',`/api/public/shared/${token}`,{who})).json;
const manifest=async who=>(await call('GET',`/api/public/play/${owner.id}/pack/${pack}`,{who})).json.project;
const person={name:'  Nina\n  Ray ',email:' Nina@Example.com ',accepted:true,website:''};
const form=(body=person,extra={})=>call('POST',`/api/public/shared/${token}/contact${extra.query??''}`,{body,...extra});
const refused=(out,mode,message)=>same([out.status,out.json?.downloadAccess],[403,mode],message);

// ---------- Existing links stay free, and the switch hides the other modes ----------
let view=await settings();
same([view.settings.downloadAccess,view.downloadAccessOptions,view.published,view.contacts],['free',['free'],false,0]);
same([(await page()).link.downloadAccess,(await page()).link.owner],['free',{name:'Alice'}]);
eq((await get()).text,'ID3!','no question asked');
eq((await form()).status,409,'a free link never takes a name');eq((await contactRows()).length,0);
for(const mode of ['contact','account'])eq((await patch({downloadAccess:mode})).status,409,'not before the screen is live');
for(const mode of ['x',null,true,['contact']])eq((await patch({downloadAccess:mode})).status,400);
eq((await patch({downloadAccess:'free'})).status,200);
process.env.SHARE_DOWNLOAD_ACCESS='on';
same((await settings()).downloadAccessOptions,['free','contact','account']);
eq((await patch({downloadAccess:'contact'},nina)).status,404,'only the owner');
eq((await patch({downloadAccess:'contact'})).json.settings.downloadAccess,'contact');
eq((await patch({comments:true})).json.settings.downloadAccess,'contact','another setting does not reset it');
delete process.env.SHARE_DOWNLOAD_ACCESS;
same((await settings()).downloadAccessOptions,['free','contact'],'a stored mode stays in the list');
refused(await get(),'contact','and stays enforced with the switch off');
process.env.SHARE_DOWNLOAD_ACCESS='on';

// ---------- Name and e-mail ----------
const opened=await page();
same([opened.link.downloadAccess,opened.project.tracks.every(track=>track.download)],['contact',true]);
eq((await call('GET',`/api/public/shared/${token}`)).status,200,'listening asks nothing');
const visit=randomUUID();
eq((await call('POST',`/api/public/shared/${token}/listens`,{body:{visitId:visit,items:[{playId:randomUUID(),beatId:first,listened:9,heard:9,duration:60}]}})).json.recorded,1,'plays count without a name');
for(const who of [undefined,nina])refused(await get('',{who}),'contact');
for(const query of ['?d=','?d=x','?d='+'z'.repeat(43)])refused(await get(query),'contact');
for(const body of [{},{...person,name:' '},{...person,name:'x'.repeat(81)},{...person,email:'nina'},{...person,email:'a@b'},{...person,accepted:false},{...person,accepted:'true'}]){
 const out=await form(body);eq(out.status,400,JSON.stringify(body).slice(0,60));ok(out.json.error);
}
eq((await contactRows()).length,0);
const given=await form(person,{ip:'203.0.113.7'});
eq(given.status,201);ok(/^[A-Za-z0-9_-]{43}$/.test(given.json.key));
const days=(new Date(given.json.expiresAt)-Date.now())/86400_000;ok(days>29.9&&days<30.1);
const saved=(await contactRows())[0];
same([saved.name,saved.email,saved.downloads],['Nina Ray','nina@example.com',0]);
eq(saved.key_hash,sha(given.json.key));
const storedText=JSON.stringify(await contactRows())+JSON.stringify((await db.query('SELECT * FROM v2_api_rate_limits')).rows);
ok(!storedText.includes(given.json.key)&&!storedText.includes('203.0.113.7')&&!storedText.includes(token),'no key, address or link in clear');
eq((await get(`?d=${given.json.key}&v=${visit}`)).text,'ID3!');
eq((await get(`?d=${given.json.key}&v=${visit}`,{beat:second})).status,200,'one form for the whole pack');
const trap=await form({...person,website:'https://spam.invalid'});
eq(trap.status,201,'a bot gets the normal answer');refused(await get('?d='+trap.json.key),'contact');eq((await contactRows()).length,1);
// The key belongs to this project only.
await db.query('INSERT INTO v2_project_share_settings(owner_id,kind,project_id,download_access) VALUES($1,$2,$3,$4)',[owner.id,'beat',outside,'contact']);
const beatToken=(await call('POST','/api/public/share/beat/'+outside,{who:owner})).json.token;
refused(await call('GET',`/api/public/shared/${beatToken}/download/${outside}?d=${given.json.key}`,{at}),'contact');
// Another link of the same pack has the same rule and accepts the key.
const secondToken=(await call('POST','/api/public/share/pack/'+pack,{who:owner})).json.token;
refused(await call('GET',`/api/public/shared/${secondToken}/download/${first}`,{at}),'contact');
eq((await call('GET',`/api/public/shared/${secondToken}/download/${first}?d=${given.json.key}`,{at})).status,200);
eq((await get('',{who:owner})).status,200,'the owner is never asked');

// ---------- What the owner reads, and nobody else ----------
const contacts=async(who=owner)=>call('GET',settingsPath+'/contacts',{who});
const list=(await contacts()).json;
same([list.retentionMonths,list.total,list.truncated,list.contacts.length],[12,1,false,1]);
const entry=list.contacts[0];
same([entry.name,entry.email,entry.downloads,entry.link],['Nina Ray','nina@example.com',3,{recipient:'DJ Ben'}]);ok(entry.lastDownloadAt&&entry.expiresAt);
eq((await settings()).contacts,1);
for(const who of [nina,stranger])for(const [method,path] of [['GET','/contacts'],['DELETE','/contacts'],['DELETE','/contacts/'+entry.id]])eq((await call(method,settingsPath+path,{who})).status,404);
eq((await call('GET',settingsPath+'/contacts')).status,401);
const visits=(await call('GET',settingsPath+'/listens',{who:owner})).json.visits,mine=visits.find(item=>item.id.startsWith(visit));
same(mine.contact,{id:entry.id,name:'Nina Ray',email:'nina@example.com'});
same(mine.visitor,{type:'recipient',name:'DJ Ben'},'a typed name is not an identity');
for(const path of [settingsPath+'/activity','/api/notifications']){
 const out=await call('GET',path,{who:owner}),item=out.json.items.find(row=>row.event==='download'&&row.contact);
 same(item?.contact,{name:'Nina Ray'},path);ok(!out.text.includes('nina@example.com'));
 eq(out.json.items.find(row=>row.event==='play').contact,null);
}
ok(!JSON.stringify(await page(nina)).includes('nina@example.com'),'visitors never see it');

// ---------- In the app: a link grant follows the link, an invite its permission ----------
eq((await inApp(nina)).status,404,'no access yet');
eq((await call('POST','/api/public/redeem/'+token,{who:nina})).status,200);
let inside=await manifest(nina);
same([inside.downloads,inside.tracks.map(track=>track.download)],[{access:'contact'},[true,true]]);
refused(await inApp(nina),'contact');
const appForm=(who,extra={})=>call('POST','/api/activity/contact',{who,body:{ownerId:owner.id,kind:'pack',projectId:pack,...person,email:'typed@example.com',...extra}});
eq((await appForm(undefined)).status,401);eq((await appForm(stranger)).status,404);eq((await appForm(nina,{projectId:'x'})).status,400);eq((await appForm(nina,{ownerId:'2'})).status,400);eq((await appForm(nina,{accepted:false})).status,400);
const appKey=(await appForm(nina)).json.key,appVisit=randomUUID();
eq((await inApp(nina,`?d=${appKey}&v=${appVisit}`)).text,'ID3!');
const event=(await rows('visit_id=$1',[appVisit]))[0];
same([event.viewer_id,event.event,event.token_hash],[nina.id,'download',sha(token)]);ok(event.contact_id);
ok(!JSON.stringify((await contacts()).json).includes('nina_t200@t200.invalid'),'the account e-mail is not given away');
const invite=(who,permission)=>db.query(`INSERT INTO v2_project_collaborators(owner_id,kind,project_id,user_id,permission) VALUES($1,'pack',$2,$3,$4)
 ON CONFLICT(owner_id,kind,project_id,user_id) DO UPDATE SET permission=EXCLUDED.permission`,[owner.id,pack,who.id,permission]);
await invite(ivan,'download');await invite(lia,'listen');
eq((await inApp(ivan)).status,200,'an invite with download is never asked');eq((await get('',{who:ivan})).status,200);
same([(await manifest(ivan)).downloads,(await manifest(ivan)).tracks[0].download],[{access:'free'},true]);
eq((await inApp(lia)).status,403,'listen only');eq((await manifest(lia)).tracks[0].download,false);
refused(await get('',{who:lia}),'contact');
eq((await manifest(owner)).downloads,null);

// ---------- 1CE account ----------
eq((await patch({downloadAccess:'account'})).status,200);
refused(await get(),'account');refused(await get('?d='+given.json.key),'account','a name does not replace the account');
eq((await form()).status,409);eq((await appForm(nina)).status,409);
const signed=randomUUID();
eq((await get('?v='+signed,{who:stranger})).status,200);
eq((await rows('visit_id=$1',[signed]))[0].viewer_id,stranger.id,'which account downloaded');
eq((await inApp(nina)).status,200);

// ---------- Downloads off win in every mode; the password comes first ----------
for(const mode of ['free','contact','account']){
 eq((await patch({downloadAccess:mode,downloads:'none'})).status,200);
 for(const out of [await get('?d='+given.json.key,{who:nina}),await inApp(nina,'?d='+appKey)])same([out.status,out.json.downloadAccess],[403,undefined],mode);
}
eq((await patch({downloadAccess:'contact',downloads:'custom',trackDownloads:{[second]:false}})).status,200);
eq((await get('?d='+given.json.key)).status,200);same((await get('?d='+given.json.key,{beat:second})).json.downloadAccess,undefined);
eq((await inApp(nina,'?d='+appKey,second)).status,403);same((await manifest(nina)).tracks.map(track=>track.download),[true,false]);
eq((await patch({password:'open sesame'})).status,200);
eq((await get('?d='+given.json.key)).status,401);eq((await form()).status,401);
eq((await inApp(nina,'?d='+appKey)).status,404,'the password ended the old access');
const k=(await call('POST',`/api/public/shared/${token}/unlock`,{body:{password:'open sesame'}})).json.key;
refused(await get('?k='+k),'contact','the password alone is not enough');eq((await get(`?k=${k}&d=${given.json.key}`)).status,200);
eq((await patch({password:null,active:false})).status,200);
eq((await get('?d='+given.json.key)).status,404);
eq((await patch({active:true,downloads:'all'})).status,200);

// ---------- A published project is downloaded from the profile as before ----------
await call('POST','/api/public/redeem/'+token,{who:nina});
await db.query("INSERT INTO v2_public_projects(user_id,kind,project_id) VALUES($1,'pack',$2)",[owner.id,pack]);
eq((await settings()).published,true);eq((await manifest(nina)).downloads,null);eq((await manifest(undefined)).downloads,null);
refused(await get(),'contact','the link keeps its rule');
await db.query('DELETE FROM v2_public_projects');

// ---------- Deleting: the visitor, the owner, time, the project ----------
const forget=body=>call('POST','/api/public/share-contact/delete',{body});
const total=(await rows("event='download'")).length;
await db.query("UPDATE v2_share_contacts SET key_expires_at=now()-interval '1 day' WHERE key_hash=$1",[sha(given.json.key)]);
refused(await get('?d='+given.json.key),'contact','an expired key asks again');
for(const body of [{},{key:7},{key:'z'.repeat(43)}])same([(await forget(body)).status,(await forget(body)).json],[200,{ok:true}]);
eq((await contactRows()).length,2);
same((await forget({key:given.json.key})).json,{ok:true},'works with an expired key');
eq((await contactRows()).length,1);
eq((await rows("event='download'")).length,total,'the count stays');
eq((await rows('contact_id IS NOT NULL AND viewer_id IS NULL')).length,0,'without the name');
const again=[];for(let i=0;i<3;i++)again.push((await form({...person,name:'Guest '+i},{ip:'198.51.100.'+i})).json.key);
const last=(await contacts()).json;eq(last.contacts[0].name,'Guest 2','newest first');
same((await call('DELETE',settingsPath+'/contacts/'+last.contacts[0].id,{who:owner})).json,{ok:true,deleted:1});
eq((await call('DELETE',settingsPath+'/contacts/'+last.contacts[0].id,{who:owner})).status,404);
refused(await get('?d='+again[2]),'contact');
await db.query("UPDATE v2_share_contacts SET created_at=now()-interval '12 months 1 day' WHERE key_hash=$1",[sha(again[0])]);
await db.query("UPDATE v2_share_contacts SET created_at=now()-interval '11 months' WHERE key_hash=$1",[sha(again[1])]);
eq(await deleteOldShareContactsV2(db,1),1);eq((await contactRows()).length,2);
eq((await get('?v='+randomUUID()+'&d='+again[1])).status,200);
await db.query("UPDATE v2_share_events SET created_at=now()-interval '91 days' WHERE contact_id IS NOT NULL");
ok(await anonymizeOldVisitsV2(db)>=1);eq((await rows('contact_id IS NOT NULL')).length,0,'an old visit loses the name');
same((await call('DELETE',settingsPath+'/contacts',{who:owner})).json,{ok:true,deleted:2});
eq((await form(person,{ip:'198.51.100.9'})).status,201);
await db.query('UPDATE library_packs SET deleted_at=now() WHERE id=$1',[pack]);
eq((await contacts()).status,404);eq((await contactRows()).length,1,'the Trash keeps it for a restore');
await purgeTrashMetadata(db,owner.id);eq((await contactRows()).length,0,'permanent deletion does not');

// ---------- Abuse limits ----------
const beatForm=ip=>call('POST',`/api/public/shared/${beatToken}/contact`,{body:person,ip});
for(let i=0;i<10;i++)eq((await beatForm('192.0.2.1')).status,201);
eq((await beatForm('192.0.2.1')).status,429);eq((await beatForm('192.0.2.2')).status,201,'another visitor is not blocked');
await db.query("UPDATE v2_api_rate_limits SET hits=500 WHERE scope='share-contact-link'");eq((await beatForm('192.0.2.3')).status,429);

files.close();files.closeAllConnections();apiServer.close();apiServer.closeAllConnections();await apiPool.end();await db.end();
console.log('T200 download access ok: '+checks+' checks (free, name and e-mail, 1CE account; guest and app routes, invites, downloads off, password, owner-only list, deletion, retention, abuse limits)');
