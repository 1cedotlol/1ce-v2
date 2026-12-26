// T129 account isolation: the real compiled API over HTTP, two sessions (A and B)
// and a disposable PostgreSQL. B attacks every id-taking /api route with A's
// ids; the test fails if B gets a 2xx (outside the listed own-scope routes), if
// any response to B carries A's private marker, or if any of A's rows change.
// Only runs against a throwaway database:
//  - CI: S2_TEST_DATABASE_URL (localhost, onece_s2_ci); a fresh onece_t129_ci is created.
//  - Local: T129_LOCAL_DATABASE_URL (localhost) pointing at an EMPTY database.
// Storage is a fake account: an authorized request never reaches it, and a
// missing check shows up as a status other than the expected denial.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import pg from 'pg';

const local=process.env.T129_LOCAL_DATABASE_URL;
const ci=process.env.S2_TEST_DATABASE_URL;
const isLocalHost=url=>['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
let databaseUrl;
if(local){
 const url=new URL(local);
 if(!['postgres:','postgresql:'].includes(url.protocol)||!isLocalHost(url))throw Error('Refusing non-local T129 database');
 databaseUrl=local;
}else{
 const url=ci?new URL(ci):null;
 if(process.env.CI!=='true'||process.env.GITHUB_ACTIONS!=='true'||!url||!isLocalHost(url)||url.pathname!=='/onece_s2_ci')
  throw Error('Refusing non-disposable PostgreSQL isolation run');
 const admin=new pg.Client({connectionString:ci});
 await admin.connect();
 await admin.query('DROP DATABASE IF EXISTS onece_t129_ci');
 await admin.query('CREATE DATABASE onece_t129_ci');
 await admin.end();
 url.pathname='/onece_t129_ci';
 databaseUrl=url.toString();
}

const sha=value=>createHash('sha256').update(String(value)).digest('hex');
const db=new pg.Pool({connectionString:databaseUrl,max:4});
if((await db.query("SELECT to_regclass('public.account_users') AS t")).rows[0].t)throw Error('T129 needs an empty database');
const migrations=resolve(dirname(fileURLToPath(import.meta.url)),'../../../history/database');
for(const file of readdirSync(migrations).filter(name=>/^\d{3}_.*\.sql$/.test(name)&&!name.includes('safe_psql')).sort())
 await db.query(readFileSync(resolve(migrations,file),'utf8'));

// The compiled API reads its configuration when imported.
const WEB='https://web.t129.invalid';
Object.assign(process.env,{
 DATABASE_URL:databaseUrl,WEB_ORIGIN:WEB,ADMIN_EMAILS:'a@t129.invalid',ADMIN_USER_IDS:'',
 GOOGLE_CLIENT_ID:'t129-client',GOOGLE_CLIENT_SECRET:'t129-client-secret-not-real',GOOGLE_REDIRECT_URI:'https://api.t129.invalid/auth/google/callback',
 R2_ACCOUNT_ID:'t129-fake-account',R2_ACCESS_KEY_ID:'t129-fake-key',R2_SECRET_ACCESS_KEY:'t129-fake-secret',R2_BUCKET_NAME:'t129-never-used'
});
const {apiServer,apiPool}=await import('../dist/server.js');
const {sealPublishing}=await import('../dist/publishing-secrets.js');

// ---------- Seed: A owns private things marked A-SECRET; one beat is public (A-PUBLIC) ----------
const secret='A-SECRET-'+randomBytes(4).toString('hex');
async function account(email,username){
 const id=(await db.query('INSERT INTO account_users(email,email_verified,name,username) VALUES($1,true,$2,$3) RETURNING id',[email,username,username])).rows[0].id;
 const token=randomBytes(32).toString('hex');
 await db.query("INSERT INTO account_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 day')",[id,sha(token)]);
 return {id:Number(id),token};
}
const A=await account('a@t129.invalid','alice_t129'),B=await account('b@t129.invalid','bob_t129');
async function file(owner,kind,status='ready'){
 const content={audio:'audio/mpeg',cover:'image/png',stems:'application/zip'}[kind];
 return String((await db.query(`INSERT INTO library_files(user_id,kind,object_key,original_name,content_type,byte_size,status,sha256)
  VALUES($1,$2,$3,$4,$5,1000,$6,$7) RETURNING id`,[owner,kind,'users/'+owner+'/t129/'+randomUUID(),(owner===A.id?secret:'own-file')+'.'+kind,content,status,sha(randomUUID())])).rows[0].id);
}
const beat=async(owner,title,audio,extra={})=>{const id=randomUUID();await db.query(
 'INSERT INTO library_beats(id,user_id,title,audio_file_id,cover_file_id,stems_file_id,deleted_at) VALUES($1,$2,$3,$4,$5,$6,$7)',
 [id,owner,title,audio,extra.cover??null,extra.stems??null,extra.deleted??null]);return id;};
const a={audio:await file(A.id,'audio'),audio2:await file(A.id,'audio'),cover:await file(A.id,'cover'),stems:await file(A.id,'stems'),
 pending:await file(A.id,'audio','pending'),publicAudio:await file(A.id,'audio'),trashedAudio:await file(A.id,'audio')};
a.beat=await beat(A.id,secret+' beat',a.audio,{cover:a.cover,stems:a.stems});
a.beat2=await beat(A.id,secret+' beat two',a.audio2);
a.publicBeat=await beat(A.id,'A-PUBLIC beat',a.publicAudio);
a.trashed=await beat(A.id,secret+' trashed',a.trashedAudio,{deleted:new Date()});
a.pack=randomUUID();
await db.query('INSERT INTO library_packs(id,user_id,title,cover_file_id) VALUES($1,$2,$3,$4)',[a.pack,A.id,secret+' pack',a.cover]);
await db.query('INSERT INTO library_pack_beats(pack_id,beat_id,position) VALUES($1,$2,0),($1,$3,1)',[a.pack,a.beat,a.beat2]);
a.folder=randomUUID();
await db.query('INSERT INTO library_folders(id,user_id,title) VALUES($1,$2,$3)',[a.folder,A.id,secret+' folder']);
await db.query("INSERT INTO library_folder_items(folder_id,user_id,kind,project_id) VALUES($1,$2,'beat',$3)",[a.folder,A.id,a.beat]);
await db.query('INSERT INTO library_beat_versions(beat_id,user_id,version,audio_file_id) VALUES($1,$2,1,$3),($1,$2,2,$4)',[a.beat,A.id,a.audio2,a.audio]);
await db.query("INSERT INTO v2_public_projects(user_id,kind,project_id) VALUES($1,'beat',$2)",[A.id,a.publicBeat]);
a.shareToken=randomBytes(32).toString('base64url');
await db.query("INSERT INTO v2_project_share_links(token_hash,owner_id,kind,project_id) VALUES($1,$2,'beat',$3)",[sha(a.shareToken),A.id,a.beat]);
a.trackComment=String((await db.query(`INSERT INTO v2_track_comments(owner_id,kind,project_id,beat_id,author_name,at_seconds,body)
 VALUES($1,'beat',$2,$2,'guest',1,$3) RETURNING id`,[A.id,a.beat,secret+' comment'])).rows[0].id);
a.worldComment=String((await db.query(`INSERT INTO v2_project_comments(user_id,owner_id,kind,project_id,body)
 VALUES($1,$1,'beat',$2,'owner comment') RETURNING id`,[A.id,a.publicBeat])).rows[0].id);
await db.query(`INSERT INTO v2_folder_portals(folder_id,owner_id,active,max_file_mb,max_submission_mb) VALUES($1,$2,true,150,500)`,[a.folder,A.id]);
await db.query('INSERT INTO v2_folder_portal_links(token_hash,folder_id,owner_id) VALUES($1,$2,$3)',[sha(randomBytes(32).toString('base64url')),a.folder,A.id]);
await db.query("INSERT INTO v2_share_events(owner_id,kind,project_id,viewer_id,event) VALUES($1,'beat',$2,NULL,'open')",[A.id,a.beat]);
// T133: A is the admin (ADMIN_EMAILS). A pending beta request carries the marker.
a.invite=String((await db.query(`INSERT INTO v2_beta_invites(email,name,about) VALUES('guest@t129.invalid',$1,'I make beats') RETURNING id`,[secret.slice(0,40)])).rows[0].id);
// Publishing: A's YouTube connection and a failed (retryable) target.
await apiPool.query('SELECT 1');
const listen=()=>new Promise((ok,fail)=>{apiServer.once('error',fail);apiServer.listen(0,'127.0.0.1',ok);});
await listen();
const base='http://127.0.0.1:'+apiServer.address().port;
async function call(who,method,path,body){
 const headers={Origin:WEB,Cookie:'onece_v2_session='+who.token};
 if(body!==undefined)headers['Content-Type']='application/json';
 const response=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
 return {status:response.status,text:await response.text()};
}
// Publishing tables are created on first use.
assert.equal((await call(A,'GET','/api/publishing/status')).status,200);
await db.query("INSERT INTO v2_youtube_connections(user_id,refresh_cipher,channel_id,channel_title,generation) VALUES($1,$2,'UC-t129',$3,$4)",
 [A.id,sealPublishing('refresh-token-t129','youtube-refresh:'+A.id,process.env.GOOGLE_CLIENT_SECRET),secret+' channel',randomUUID()]);
a.job=(await db.query(`INSERT INTO v2_publication_jobs(user_id,request_id,request_hash,title,state,audio_file_id,privacy)
 VALUES($1,$2,$3,$4,'failed',$5,'private') RETURNING id`,[A.id,randomUUID(),sha('job'),secret.slice(0,40),a.audio])).rows[0].id;
a.target=String((await db.query(`INSERT INTO v2_publication_targets(job_id,platform,variant,state,attempts) VALUES($1,'youtube','shorts','failed',1) RETURNING id`,[a.job])).rows[0].id);

// B owns a few things of its own, to try to pull A's items into them.
const b={audio:await file(B.id,'audio'),audio2:await file(B.id,'audio'),stems:await file(B.id,'stems')};
b.beat=await beat(B.id,'B beat',b.audio);
b.pack=randomUUID();
await db.query('INSERT INTO library_packs(id,user_id,title) VALUES($1,$2,$3)',[b.pack,B.id,'B pack']);
b.folder=randomUUID();
await db.query('INSERT INTO library_folders(id,user_id,title) VALUES($1,$2,$3)',[b.folder,B.id,'B folder']);

// Positive controls: the ids are real and the routes answer A.
for(const path of ['/api/library/files/beat/'+a.beat,'/api/library/beats/'+a.beat+'/versions','/api/sharing/beat/'+a.beat,
 '/api/library/folders/'+a.folder+'/portal','/api/sharing/comments/'+a.beat,'/api/library/projects/beat/'+a.beat+'/stems-binding']){
 const out=await call(A,'GET',path);
 assert.equal(out.status,200,'A control '+path+' '+out.text);
}
for(const path of ['/api/library/files/items','/api/library/folders','/api/library/trash','/api/notifications','/api/admin/beta-requests']){
 const out=await call(A,'GET',path);
 assert.equal(out.status,200,path);assert.ok(out.text.includes(secret),'A sees own '+path);
}

// ---------- Snapshot of every table, B's attacks, then compare ----------
const ignored=new Set(['v2_api_rate_limits']);
async function snapshot(){
 const tables=(await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map(row=>row.tablename);
 const out={};
 for(const table of tables){
  if(ignored.has(table))continue;
  out[table]=(await db.query(`SELECT md5(COALESCE(string_agg(t::text,'|' ORDER BY t::text),'')) AS h FROM "${table}" t`)).rows[0].h;
 }
 return out;
}
const before=await snapshot();
const pid=()=>randomUUID();
const denied=[401,403,404,405,409,400,415];
// [method, path, body, expected statuses]. Reads that list B's own data must be 200 without A's marker.
const attacks=[
 // Files and private reads
 ['GET','/api/library/files/audio/'+a.audio],['GET','/api/library/files/cover/'+a.cover],['GET','/api/library/files/stems/'+a.stems],
 ['GET','/api/library/files/beat/'+a.beat],['GET','/api/library/files/pack-tracks/'+a.pack],
 ['POST','/api/library/files/'+a.pending+'/complete',{}],
 ['POST','/api/library/files/beats',{title:'steal',audioFileId:Number(a.audio)}],
 ['POST','/api/library/files/packs',{title:'steal',beatIds:[a.beat,a.beat2]}],
 // Project actions
 ['PATCH','/api/library/projects/beat/'+a.beat,{title:'pwned'}],['PATCH','/api/library/projects/pack/'+a.pack,{title:'pwned'}],
 ['PATCH','/api/library/projects/beat/'+b.beat,{coverFileId:Number(a.cover)}],['PATCH','/api/library/projects/beat/'+b.beat,{stemsFileId:Number(a.stems)}],
 ['DELETE','/api/library/projects/beat/'+a.beat],['DELETE','/api/library/projects/pack/'+a.pack],
 ['DELETE','/api/library/projects/pack/'+a.pack+'/beat/'+a.beat],
 ['PATCH','/api/library/projects/pack/'+a.pack+'/order',{previousBeatIds:[a.beat,a.beat2],beatIds:[a.beat2,a.beat]}],
 ['POST','/api/library/projects/batch',{action:'delete',projects:[{kind:'beat',id:a.beat}]}],
 ['POST','/api/library/projects/batch',{action:'publish',projects:[{kind:'pack',id:a.pack}]}],
 ['POST','/api/library/projects/batch',{action:'add',targetPackId:b.pack,projects:[{kind:'pack',id:a.pack}]}],
 ['POST','/api/library/projects/packs/pair',{firstBeatId:a.beat,secondBeatId:a.beat2,title:'steal'}],
 ['POST','/api/library/projects/packs/from',{sourceKind:'pack',sourceId:a.pack,title:'steal'}],
 ['POST','/api/library/projects/pack/'+a.pack+'/audio',{audioFileId:Number(b.audio2),title:'inject'}],
 ['POST','/api/library/projects/pack/'+a.pack+'/add',{sourceKind:'beat',sourceId:b.beat}],
 ['POST','/api/library/projects/pack/'+b.pack+'/add',{sourceKind:'pack',sourceId:a.pack}],
 ['GET','/api/library/projects/beat/'+a.beat+'/stems-binding'],
 ['POST','/api/library/projects/beat/'+a.beat+'/stems-attach',{stemsFileId:Number(b.stems)}],
 // Trash
 ['POST','/api/library/trash/beat/'+a.trashed+'/restore',{}],
 ['POST','/api/library/trash/restore',{projects:[{kind:'beat',id:a.trashed}]}],
 // Folders, versions, collaborator edit
 ['PATCH','/api/library/folders/'+a.folder,{title:'pwned'}],['DELETE','/api/library/folders/'+a.folder],
 ['POST','/api/library/folders/'+a.folder+'/items',{items:[{kind:'beat',id:b.beat}]}],
 ['DELETE','/api/library/folders/'+a.folder+'/items/beat/'+a.beat],
 ['POST','/api/library/folders',{title:'steal',items:[{kind:'beat',id:a.beat}]}],
 ['POST','/api/library/folders/'+b.folder+'/items',{items:[{kind:'beat',id:a.beat}]}],
 ['GET','/api/library/beats/'+a.beat+'/versions'],
 ['POST','/api/library/beats/'+a.beat+'/versions',{audioFileId:Number(b.audio2)}],
 ['POST','/api/library/beats/'+b.beat+'/versions',{audioFileId:Number(a.audio2)}],
 ['POST','/api/library/beats/'+a.beat+'/versions/1/activate',{}],
 ['PATCH','/api/collab/'+A.id+'/beat/'+a.beat,{title:'pwned'}],
 // Sharing (owner side), comments, activity
 ['GET','/api/sharing/beat/'+a.beat],['PATCH','/api/sharing/beat/'+a.beat,{active:false}],
 ['GET','/api/sharing/beat/'+a.beat+'/activity'],
 ['POST','/api/sharing/beat/'+a.beat+'/people',{username:'bob_t129',permission:'edit'}],
 ['PATCH','/api/sharing/beat/'+a.beat+'/people/'+B.id,{permission:'edit'}],
 ['DELETE','/api/sharing/beat/'+a.beat+'/people/'+B.id],
 ['GET','/api/sharing/comments/'+a.beat],['DELETE','/api/sharing/comments/item/'+a.trackComment],
 ['POST','/api/activity/play',{ownerId:A.id,kind:'beat',projectId:a.beat,beatId:a.beat,playId:pid(),seconds:5,duration:10},[200]],
 ['GET','/api/activity/download/'+A.id+'/beat/'+a.beat+'/'+a.beat],
 // Public media, links, publish/save, World
 ['GET','/api/public/audio/'+A.id+'/'+a.audio],['GET','/api/public/cover/'+A.id+'/'+a.cover],
 ['GET','/api/public/download/'+A.id+'/beat/'+a.beat+'/'+a.beat],['GET','/api/public/download/'+A.id+'/pack/'+a.pack+'/'+a.beat],
 ['GET','/api/public/play/'+A.id+'/beat/'+a.beat],['GET','/api/public/play/'+A.id+'/pack/'+a.pack],
 ['GET','/api/public/waveform/'+A.id+'/'+a.audio],
 ['POST','/api/public/share/beat/'+a.beat,{}],['POST','/api/public/publish/beat/'+a.beat,{}],
 ['DELETE','/api/public/publish/beat/'+a.publicBeat],
 ['POST','/api/public/save/'+A.id+'/beat/'+a.beat,{}],['POST','/api/public/save/'+A.id+'/pack/'+a.pack,{}],
 ['POST','/api/world/likes/'+A.id+'/beat/'+a.beat,{}],['POST','/api/world/comments/'+A.id+'/beat/'+a.beat,{body:'hi'}],
 ['GET','/api/world/comments/'+A.id+'/beat/'+a.beat],
 ['DELETE','/api/world/comments/'+A.id+'/beat/'+a.publicBeat+'/'+a.worldComment],
 // Upload portal (owner side)
 ['GET','/api/library/folders/'+a.folder+'/portal'],['PATCH','/api/library/folders/'+a.folder+'/portal',{active:false}],
 ['POST','/api/library/folders/'+a.folder+'/portal/links',{}],['DELETE','/api/library/folders/'+a.folder+'/portal/links'],
 // Publishing
 ['POST','/api/publishing/targets/'+a.target+'/retry',{}],
 // T133 admin: only the owner named in ADMIN_EMAILS/ADMIN_USER_IDS; everyone else gets 404
 ['GET','/api/admin/me',undefined,[404]],['GET','/api/admin/beta-requests',undefined,[404]],['GET','/api/admin/beta-requests?status=all',undefined,[404]],
 ['POST','/api/admin/beta-requests/'+a.invite+'/approve',{},[404]],['POST','/api/admin/beta-requests/'+a.invite+'/decline',{},[404]],
 ['GET','/api/admin/beta-accounts',undefined,[404]],
 ['POST','/api/admin/beta-accounts/revoke',{email:'a@t129.invalid'},[404]],['POST','/api/admin/beta-accounts/restore',{email:'b@t129.invalid'},[404]]
];
const failures=[];
for(const [method,path,body,expected=denied] of attacks){
 const out=await call(B,method,path,body);
 if(!expected.includes(out.status))failures.push(method+' '+path+' -> '+out.status+' '+out.text.slice(0,160));
 if(out.text.includes(secret))failures.push(method+' '+path+' leaked A data');
 if(path==='/api/activity/play'&&!out.text.includes('"recorded":false'))failures.push('activity play recorded a play without access');
}
// Lists B may read: its own data only, never A's private marker.
for(const path of ['/api/library/files/items','/api/library/folders','/api/library/trash','/api/library/shared-with-me',
 '/api/notifications','/api/public/mine','/api/publishing/status','/api/public/profile/'+A.id,'/api/world/feed',
 '/api/world/search?q='+encodeURIComponent(secret.slice(0,12))]){
 const out=await call(B,'GET',path);
 if(out.status!==200)failures.push('GET '+path+' -> '+out.status+' '+out.text.slice(0,160));
 if(out.text.includes(secret))failures.push('GET '+path+' leaked A data');
}
const status=JSON.parse((await call(B,'GET','/api/publishing/status')).text);
if(status.connected!==false||status.jobs.length!==0)failures.push('publishing status shows another account');
const after=await snapshot();
for(const table of Object.keys(before))if(before[table]!==after[table])failures.push('table changed by B: '+table);

// The links keep working for A after the attacks (nothing was revoked).
assert.equal((await call(A,'GET','/api/sharing/beat/'+a.beat)).status,200);

apiServer.close();await apiPool.end();await db.end();
if(failures.length){console.error('T129 isolation gaps:\n - '+failures.join('\n - '));process.exit(1);}
console.log('T129 isolation ok: '+attacks.length+' cross-account attempts denied (admin routes included), 10 lists clean, no row of A changed');
