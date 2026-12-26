// T121: link on/off, password, per-track downloads, collaborators, versions,
// folders and Trash cleanup. Mock database only; no PostgreSQL, R2 or users.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {Readable,Writable} from 'node:stream';
import {handlePublicProfiles} from '../dist/public-profiles.js';
import {handleProjectSharing,hashSharePasswordV2,verifySharePasswordV2} from '../dist/project-sharing.js';
import {handleLibraryOrganization} from '../dist/library-organization.js';
import {resolveAuthorizedMediaFile} from '../dist/project-media.js';
import {moveProjectToTrash,purgeTrashMetadata} from '../dist/trash.js';
import {parseCoverStyleV2,COVER_CD_TEMPLATE_IDS_V2,COVER_PACK_TEMPLATE_IDS_V2,COVER_PALETTE_IDS_V2} from '../dist/cover-style.js';

const OWNER=7,VISITOR=9,OTHER=11;
const token='T'.repeat(43);
const tokenHash=createHash('sha256').update(token).digest('hex');
const packId='e2c0e2e6-2e40-4cdf-a207-1ba6cc66cc2a';
const beatOne='bbf80bde-7b6a-4b18-8b1f-4e52eb98f776';
const beatTwo='aa01aa01-7b6a-4b18-8b1f-4e52eb98f776';
const outsider='cc02cc02-7b6a-4b18-8b1f-4e52eb98f776';
const sha=value=>createHash('sha256').update(value).digest('hex');

// A small programmable database: the first handler returning rows wins.
function fakeDb(handlers=[]){
 const calls=[];
 const db={calls,
  async query(sql,args=[]){
   calls.push({sql,args});
   for(const handler of handlers){
    const rows=handler(sql,args);
    if(rows!==undefined)return {rows,rowCount:rows.length};
   }
   return {rows:[],rowCount:0};
  },
  async connect(){return {query:(sql,args)=>db.query(sql,args),release(){}};}
 };
 return db;
}
// A shared pack (two live members) with optional link settings and unlocks.
function sharedPackDb({settings=null,trackDownloads={},unlocks=[],collaborators=[]}={}){
 return fakeDb([
  (sql)=>sql.startsWith('SELECT owner_id,kind,project_id FROM v2_project_share_links')?[{owner_id:OWNER,kind:'pack',project_id:packId}]:undefined,
  (sql)=>sql.startsWith('SELECT owner_id FROM v2_project_share_links')?[{owner_id:OWNER}]:undefined,
  (sql)=>sql.startsWith('SELECT link_active,password_hash')?(settings?[settings]:[]):undefined,
  (sql,args)=>sql.startsWith('SELECT 1 FROM v2_share_unlocks')?unlocks.filter(u=>u.key_hash===args[0]&&u.token_hash===args[1]&&u.password_version===args[2]).map(()=>({'?column?':1})):undefined,
  (sql)=>sql.startsWith('SELECT beat_id,allowed FROM v2_project_share_track_downloads')?Object.entries(trackDownloads).map(([beat_id,allowed])=>({beat_id,allowed})):undefined,
  (sql,args)=>sql.startsWith('SELECT b.id,b.title,b.audio_file_id FROM library_beats b')?[{id:beatOne,title:'First',audio_file_id:11},{id:beatTwo,title:'Second',audio_file_id:21}].filter(b=>b.id===args[0]):undefined,
  (sql,args)=>sql.startsWith('SELECT p.id,p.title,p.user_id AS owner_id')?[{id:packId,title:'Private pack',owner_id:OWNER,cover_file_id:null}].filter(()=>args[3]===tokenHash||[OWNER,...collaborators.map(c=>c.user_id)].includes(args[2])):undefined,
  (sql)=>sql.includes('FROM library_pack_beats pb')&&sql.includes('stems_file_id')?[
   {id:beatOne,title:'First',owner_id:OWNER,audio_file_id:11,cover_file_id:null,stems_file_id:null},
   {id:beatTwo,title:'Second',owner_id:OWNER,audio_file_id:21,cover_file_id:null,stems_file_id:null}
  ]:undefined,
  (sql,args)=>sql.startsWith('SELECT f.object_key')?[{object_key:'users/7/assets/audio/verified/x.mp3',content_type:'audio/mpeg',byte_size:4}].filter(()=>[11,21].includes(Number(args[0]))):undefined,
  (sql)=>sql.startsWith('SELECT 1 FROM (')?[{'?column?':1}]:undefined,
  // T200: one lookup answers how the signed-in person got the project.
  (sql,args)=>sql.includes('AS permission')&&sql.includes('FROM v2_project_collaborators c')?[{published:false,linked:false,token_hash:null,permission:collaborators.find(c=>c.user_id===args[1])?.permission??null}]:undefined
 ]);
}
async function call(handler,db,path,{method='GET',viewer=null,body,search=''}={}){
 const req=Readable.from(body===undefined?[]:[JSON.stringify(body)]);
 req.method=method;req.headers={};req.url=path+search;
 const chunks=[];
 const res=Object.assign(new Writable({write(chunk,_encoding,done){chunks.push(Buffer.from(chunk));done();}}),
  {status:0,headers:{},writeHead(status,headers={}){this.status=status;this.headers=headers;}});
 const handled=await handler(req,res,path,db,async()=>viewer===null?null:{id:viewer},{storageFactory:()=>({bucket:'unit',s3:{async send(){return {Body:Readable.from([Buffer.from('ID3!')])};}}})});
 const text=Buffer.concat(chunks).toString('utf8');
 let json=null;try{json=JSON.parse(text);}catch{}
 return {handled,status:res.status,headers:res.headers,text,body:json};
}
const publicRoute=(db,path,options)=>call(handlePublicProfiles,db,path,options);
const sharingRoute=(db,path,options)=>call(handleProjectSharing,db,path,options);
const organizationRoute=(db,path,options)=>call(handleLibraryOrganization,db,path,options);

test('server cover style vocabulary matches the web catalog and palette',async()=>{
 const catalog=await readFile(new URL('../../web/src/cover-templates-catalog-v2.ts',import.meta.url),'utf8');
 const entries=[...catalog.matchAll(/\{"id":"([^"]+)","name":"[^"]*","kind":"(cd|pack-frame)"/g)];
 assert.equal(entries.length,50);
 // Merged still twins left the picker but stay valid on the server for saved covers.
 const merged=JSON.parse(catalog.match(/COVER_TEMPLATE_MERGED_IDS_V2:[^=]+=(\{[^}]*\})/)[1]);
 assert.equal(Object.keys(merged).length,6);
 const kindOf=new Map(entries.map(e=>[e[1],e[2]]));
 const all=[...entries.map(e=>[e[1],e[2]]),...Object.entries(merged).map(([still,kept])=>[still,kindOf.get(kept)])];
 assert.deepEqual([...COVER_CD_TEMPLATE_IDS_V2].sort(),all.filter(e=>e[1]==='cd').map(e=>e[0]).sort());
 assert.deepEqual([...COVER_PACK_TEMPLATE_IDS_V2].sort(),all.filter(e=>e[1]==='pack-frame').map(e=>e[0]).sort());
 const palette=await readFile(new URL('../../web/src/cover-templates-v2.ts',import.meta.url),'utf8');
 assert.deepEqual([...COVER_PALETTE_IDS_V2],[...palette.matchAll(/\{id:'([a-z]+)',name:/g)].map(m=>m[1]));
 assert.deepEqual(parseCoverStyleV2({color:'auto',template:'boss-cd-fosco',showTitle:false},'beat'),{color:'auto',template:'boss-cd-fosco',showTitle:false});
 assert.equal(parseCoverStyleV2({color:'auto',template:'boss-pack-fosco',showTitle:true},'beat'),null,'pack frame on a beat');
 assert.equal(parseCoverStyleV2({color:'#fff',template:null,showTitle:true},'pack'),null,'only palette ids');
 assert.equal(parseCoverStyleV2({color:'auto',template:null,showTitle:true,extra:1},'pack'),null,'no extra keys');
});

test('a deactivated link stops the page, media, downloads and redeem for everyone',async()=>{
 const db=sharedPackDb({settings:{link_active:false,password_hash:null,password_version:0,downloads:'all',comments_enabled:true,notify:true}});
 for(const path of ['/api/public/shared/'+token,'/api/public/shared/'+token+'/audio/11']){
  const res=await publicRoute(db,path);
  assert.equal(res.status,404,path);
 }
 assert.equal((await sharingRoute(db,'/api/public/shared/'+token+'/download/'+beatOne)).status,404);
 const redeem=await publicRoute(db,'/api/public/redeem/'+token,{method:'POST',viewer:VISITOR});
 assert.equal(redeem.status,404);
 assert.equal(db.calls.some(c=>c.sql.startsWith('INSERT INTO v2_project_access')),false,'no grant from an inactive link');
 assert.equal(db.calls.some(c=>c.sql.startsWith('SELECT f.object_key')),false,'media never resolved');
});

test('media authorization re-checks link state and accepts collaborators on every request',async()=>{
 const db=fakeDb([(sql)=>sql.startsWith('SELECT f.object_key')?[{object_key:'k',content_type:'audio/mpeg',byte_size:4}]:undefined]);
 await resolveAuthorizedMediaFile(db,{ownerId:OWNER,viewerId:VISITOR,fileId:11,kind:'audio',shareTokenHash:tokenHash});
 const access=db.calls[1].sql;
 assert.match(access,/v2_project_share_settings link_off/);
 assert.match(access,/link_off\.link_active=false/);
 assert.match(access,/v2_project_collaborators collaborator/);
 assert.deepEqual(db.calls[1].args,[11,OWNER,'audio',VISITOR,tokenHash]);
});

test('a password link needs an unlock key bound to the current password version',async()=>{
 const passwordHash=await hashSharePasswordV2('open sesame');
 assert.match(passwordHash,/^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/);
 assert.equal(await verifySharePasswordV2('open sesame',passwordHash),true);
 assert.equal(await verifySharePasswordV2('wrong',passwordHash),false);
 const settings={link_active:true,password_hash:passwordHash,password_version:2,downloads:'all',comments_enabled:true,notify:true};
 const unlocks=[];
 const db=sharedPackDb({settings,unlocks});
 const locked=await publicRoute(db,'/api/public/shared/'+token);
 assert.equal(locked.status,401);
 assert.deepEqual(locked.body,{error:'Password required',passwordRequired:true});
 assert.equal((await publicRoute(db,'/api/public/shared/'+token+'/audio/11')).status,401,'media is locked too');
 const wrong=await sharingRoute(db,'/api/public/shared/'+token+'/unlock',{method:'POST',body:{password:'nope'}});
 assert.equal(wrong.status,403);
 assert.ok(db.calls.some(c=>c.sql.includes('v2_api_rate_limits')),'unlock attempts are rate limited');
 const right=await sharingRoute(db,'/api/public/shared/'+token+'/unlock',{method:'POST',body:{password:'open sesame'}});
 assert.equal(right.status,200);
 assert.match(right.body.key,/^[A-Za-z0-9_-]{43}$/);
 const stored=db.calls.find(c=>c.sql.startsWith('INSERT INTO v2_share_unlocks'));
 assert.equal(stored.args[0],sha(right.body.key),'only the key hash is stored');
 assert.equal(stored.args[2],2,'bound to the password version');
 unlocks.push({key_hash:stored.args[0],token_hash:stored.args[1],password_version:stored.args[2]});
 const open=await publicRoute(db,'/api/public/shared/'+token,{search:'?k='+right.body.key});
 assert.equal(open.status,200);
 assert.equal(open.body.link.protected,true);
 // The owner changes the password: the old unlock no longer matches.
 settings.password_version=3;
 assert.equal((await publicRoute(db,'/api/public/shared/'+token,{search:'?k='+right.body.key})).status,401);
 assert.equal((await publicRoute(db,'/api/public/redeem/'+token,{method:'POST',viewer:VISITOR})).status,401,'no grant without the password');
});

test('downloads are enforced on the server per link and per track',async()=>{
 const custom=sharedPackDb({settings:{link_active:true,password_hash:null,password_version:0,downloads:'custom',comments_enabled:true,notify:true},trackDownloads:{[beatTwo]:false}});
 const manifest=await publicRoute(custom,'/api/public/shared/'+token);
 assert.deepEqual(manifest.body.project.tracks.map(t=>[t.id,t.download]),[[beatOne,true],[beatTwo,false]]);
 const allowed=await sharingRoute(custom,'/api/public/shared/'+token+'/download/'+beatOne);
 assert.equal(allowed.status,200);
 assert.match(allowed.headers['Content-Disposition'],/^attachment; filename="First\.mp3"/);
 assert.equal(allowed.headers['Cache-Control'],'private, no-store');
 assert.ok(custom.calls.some(c=>c.sql.startsWith('INSERT INTO v2_share_events')&&c.args[4]==='download'),'download is logged');
 const listenOnly=await sharingRoute(custom,'/api/public/shared/'+token+'/download/'+beatTwo);
 assert.equal(listenOnly.status,403);
 assert.equal((await sharingRoute(custom,'/api/public/shared/'+token+'/download/'+outsider)).status,404,'a beat outside the pack');
 const none=sharedPackDb({settings:{link_active:true,password_hash:null,password_version:0,downloads:'none',comments_enabled:true,notify:true}});
 assert.equal((await sharingRoute(none,'/api/public/shared/'+token+'/download/'+beatOne)).status,403);
 // Listening stays available while downloads are off.
 assert.equal((await publicRoute(none,'/api/public/shared/'+token)).status,200);
});

test('only the owner changes link settings; turning off or changing the password revokes link grants',async()=>{
 const owned=(sql,args)=>sql.startsWith('SELECT id,title FROM library_packs WHERE id=$1 AND user_id=$2')?(args[1]===OWNER?[{id:packId,title:'Pack'}]:[]):undefined;
 let stored=null;
 const settingsRow=(sql,args)=>{
  if(sql.startsWith('INSERT INTO v2_project_share_settings')){
   stored={link_active:args[3],password_hash:args[4],password_version:args[5],downloads:args[6],comments_enabled:args[7],notify:args[8]};return [];
  }
  if(sql.startsWith('SELECT link_active,password_hash'))return stored?[stored]:[];
 };
 const db=fakeDb([owned,settingsRow]);
 const stranger=await sharingRoute(db,'/api/sharing/pack/'+packId,{method:'PATCH',viewer:OTHER,body:{active:false}});
 assert.equal(stranger.status,404);
 assert.equal(db.calls.some(c=>c.sql.startsWith('INSERT INTO v2_project_share_settings')),false);
 const off=await sharingRoute(db,'/api/sharing/pack/'+packId,{method:'PATCH',viewer:OWNER,body:{active:false}});
 assert.equal(off.status,200);
 assert.equal(off.body.settings.active,false);
 assert.ok(db.calls.some(c=>c.sql.startsWith('DELETE FROM v2_project_access')&&c.args[0]===OWNER&&c.args[2]===packId));
 assert.ok(db.calls.some(c=>c.sql.startsWith('DELETE FROM v2_share_unlocks')));
 assert.ok(db.calls.some(c=>c.sql.includes('DELETE FROM v2_public_saves s')),'private saves made through the link go too');
 const before=db.calls.length;
 const password=await sharingRoute(db,'/api/sharing/pack/'+packId,{method:'PATCH',viewer:OWNER,body:{password:'s3cret'}});
 assert.equal(password.status,200);
 const upsert=db.calls.slice(before).find(c=>c.sql.startsWith('INSERT INTO v2_project_share_settings'));
 assert.match(upsert.args[4],/^scrypt\$/,'password stored hashed');
 assert.equal(upsert.args[5],1,'password version bumped');
 assert.equal(password.body.settings.hasPassword,true);
 assert.equal(JSON.stringify(password.body).includes('scrypt'),false,'hash never returned');
 assert.ok(db.calls.slice(before).some(c=>c.sql.startsWith('DELETE FROM v2_project_access')));
 for(const body of [{active:'no'},{downloads:'some'},{password:'abc'},{trackDownloads:{[beatOne]:'yes'}}]){
  assert.equal((await sharingRoute(db,'/api/sharing/pack/'+packId,{method:'PATCH',viewer:OWNER,body})).status,400,JSON.stringify(body));
 }
 assert.equal((await sharingRoute(db,'/api/sharing/pack/'+packId,{method:'PATCH',viewer:null,body:{active:true}})).status,401);
});

test('T193: the owner reads which project each own link belongs to, and nothing about other links',async()=>{
 const other='U'.repeat(43);
 const db=fakeDb([(sql,args)=>sql.includes('v2_share_events e ON')?(assert.equal(args[0],OWNER),[{token_hash:tokenHash,kind:'pack',project_id:packId,title:'Private pack',active:true,opens:2}]):undefined]);
 const r=await call(handleProjectSharing,db,'/api/sharing/links/opens',{method:'POST',viewer:OWNER,body:{tokens:[token,other]}});
 assert.equal(r.status,200);
 assert.deepEqual(r.body.links.map(l=>[l.found,l.opens,l.item]),[[true,2,{kind:'pack',id:packId,title:'Private pack'}],[false,0,null]]);
});
test('collaborators are added by @username and their permission is enforced for downloads',async()=>{
 const db=fakeDb([
  (sql,args)=>sql.startsWith('SELECT id,title FROM library_packs WHERE id=$1 AND user_id=$2')?(args[1]===OWNER?[{id:packId,title:'Pack'}]:[]):undefined,
  (sql,args)=>sql.startsWith('SELECT id FROM account_users WHERE username=$1')?(args[0]==='belinelson'?[{id:VISITOR}]:[]):undefined
 ]);
 const added=await sharingRoute(db,'/api/sharing/pack/'+packId+'/people',{method:'POST',viewer:OWNER,body:{username:'@Belinelson',permission:'download'}});
 assert.equal(added.status,200);
 const insert=db.calls.find(c=>c.sql.startsWith('INSERT INTO v2_project_collaborators'));
 assert.deepEqual(insert.args,[OWNER,'pack',packId,VISITOR,'download']);
 assert.equal((await sharingRoute(db,'/api/sharing/pack/'+packId+'/people',{method:'POST',viewer:OWNER,body:{username:'ghost_user',permission:'listen'}})).status,404);
 assert.equal((await sharingRoute(db,'/api/sharing/pack/'+packId+'/people',{method:'POST',viewer:OWNER,body:{username:'belinelson',permission:'admin'}})).status,400);
 assert.equal((await sharingRoute(db,'/api/sharing/pack/'+packId+'/people',{method:'POST',viewer:OTHER,body:{username:'belinelson',permission:'edit'}})).status,404,'only the owner invites');
 const path='/api/activity/download/'+OWNER+'/pack/'+packId+'/'+beatOne;
 const listener=sharedPackDb({collaborators:[{user_id:VISITOR,permission:'listen'}]});
 assert.equal((await sharingRoute(listener,path,{viewer:VISITOR})).status,403,'listen cannot download');
 assert.equal((await sharingRoute(listener,path,{viewer:OTHER})).status,404,'no access, no sign that the pack exists');
 const downloader=sharedPackDb({collaborators:[{user_id:VISITOR,permission:'download'}]});
 const file=await sharingRoute(downloader,path,{viewer:VISITOR});
 assert.equal(file.status,200);
 assert.match(file.headers['Content-Disposition'],/attachment/);
});

test('collaborator edits need "can edit" and take the owner lock',async()=>{
 const editors=[];
 const db=fakeDb([
  (sql,args)=>sql.startsWith("SELECT 1 FROM v2_project_collaborators WHERE owner_id=$1 AND kind=$2 AND project_id=$3 AND user_id=$4 AND permission='edit'")?editors.filter(id=>id===args[3]).map(()=>({'?column?':1})):undefined,
  (sql)=>sql.startsWith('UPDATE library_packs SET title=$1')?[{id:packId,title:'Renamed',cover_style:null}]:undefined
 ]);
 const path='/api/collab/'+OWNER+'/pack/'+packId;
 assert.equal((await organizationRoute(db,path,{method:'PATCH',viewer:VISITOR,body:{title:'Renamed'}})).status,404);
 editors.push(VISITOR);
 const ok=await organizationRoute(db,path,{method:'PATCH',viewer:VISITOR,body:{title:'Renamed'}});
 assert.equal(ok.status,200);
 assert.ok(db.calls.some(c=>c.sql.startsWith('SELECT pg_advisory_xact_lock')&&c.args[0]===OWNER),'owner lock, not the editor');
 assert.equal((await organizationRoute(db,path,{method:'PATCH',viewer:VISITOR,body:{coverStyle:{color:'red',template:null,showTitle:true}}})).status,400);
});

test('a new beat version keeps the beat (and its links) and records v1 + v2',async()=>{
 const beat={id:beatOne,audio_file_id:11,created_at:'2026-01-01'};
 const versions=[];
 const db=fakeDb([
  (sql,args)=>sql.startsWith('SELECT id,audio_file_id,created_at FROM library_beats WHERE id=$1 AND user_id=$2')?(args[1]===OWNER?[beat]:[]):undefined,
  (sql,args)=>sql.startsWith("SELECT id FROM library_files WHERE id=$1 AND user_id=$2 AND kind='audio'")?([31,32,21].includes(args[0])&&args[1]===OWNER?[{id:args[0]}]:[]):undefined,
  (sql,args)=>sql.startsWith('SELECT id FROM library_beats WHERE user_id=$1 AND audio_file_id=$2 AND id<>$3')?(args[1]===21?[{id:beatTwo}]:[]):undefined,
  (sql)=>sql.startsWith('SELECT version,audio_file_id FROM library_beat_versions')?versions.map(v=>({...v})):undefined,
  (sql,args)=>{
   if(!sql.startsWith('INSERT INTO library_beat_versions'))return;
   // v1 is recorded with a literal version and the beat's original date.
   versions.push(sql.includes('VALUES($1,$2,1,$3,$4)')?{version:1,audio_file_id:args[2]}:{version:args[2],audio_file_id:args[3]});
   return [];
  },
  (sql,args)=>{if(sql.startsWith('UPDATE library_beats SET audio_file_id=$1')){beat.audio_file_id=args[0];return [];}},
  (sql)=>sql.includes('FROM library_beat_versions v LEFT JOIN library_files f')?versions.map(v=>({...v,created_at:'now',original_name:null,byte_size:null})).reverse():undefined
 ]);
 const path='/api/library/beats/'+beatOne+'/versions';
 const created=await organizationRoute(db,path,{method:'POST',viewer:OWNER,body:{audioFileId:31}});
 assert.equal(created.status,200);
 assert.deepEqual(versions,[{version:1,audio_file_id:11},{version:2,audio_file_id:31}]);
 assert.equal(beat.audio_file_id,31,'active version is the beat audio');
 assert.equal(created.body.active,2);
 assert.equal((await organizationRoute(db,path,{method:'POST',viewer:OWNER,body:{audioFileId:21}})).status,409,'audio of another beat');
 assert.equal((await organizationRoute(db,path,{method:'POST',viewer:OWNER,body:{audioFileId:99}})).status,400,'not ready or not owned');
 assert.equal((await organizationRoute(db,path,{method:'POST',viewer:OTHER,body:{audioFileId:32}})).status,404,'not the owner');
 assert.equal((await organizationRoute(db,path,{viewer:null})).status,401);
});

test('folders are owner-scoped and only list live projects the owner has',async()=>{
 const folderId='ffffffff-ffff-4fff-8fff-ffffffffffff';
 const db=fakeDb([
  (sql,args)=>sql.startsWith('SELECT id FROM library_folders WHERE id=$1 AND user_id=$2')?(args[1]===OWNER?[{id:folderId}]:[]):undefined,
  (sql,args)=>sql.startsWith('SELECT 1 FROM library_beats WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL')?(args[0]===beatOne&&args[1]===OWNER?[{'?column?':1}]:[]):undefined
 ]);
 const add=(viewer,items)=>organizationRoute(db,'/api/library/folders/'+folderId+'/items',{method:'POST',viewer,body:{items}});
 assert.equal((await add(OWNER,[{kind:'beat',id:beatOne}])).status,200);
 assert.equal((await add(OWNER,[{kind:'beat',id:beatTwo}])).status,404,'not in the library');
 assert.equal((await add(OTHER,[{kind:'beat',id:beatOne}])).status,404,'someone else\'s folder');
 assert.equal((await organizationRoute(db,'/api/library/folders',{method:'POST',viewer:OWNER,body:{title:''}})).status,400);
 assert.equal(db.calls.filter(c=>c.sql.startsWith('INSERT INTO library_folder_items')).length,1);
});

test('Trash revokes collaborators and link settings, and purge retires old versions safely',async()=>{
 const db=fakeDb([(sql)=>sql.startsWith('UPDATE library_beats SET deleted_at=now()')?[{id:beatOne}]:undefined]);
 assert.equal(await moveProjectToTrash(db,{owner:OWNER,kind:'beat',id:beatOne}),true);
 for(const table of ['v2_project_collaborators','v2_project_share_settings','v2_project_share_links','v2_project_access'])
  assert.ok(db.calls.some(c=>c.sql.startsWith('DELETE FROM '+table)),table);
 const purge=fakeDb([
  (sql)=>sql.startsWith('SELECT DISTINCT asset_id')?[{asset_id:31}]:undefined,
  (sql)=>sql.startsWith('DELETE FROM library_beats WHERE user_id=$1 AND deleted_at IS NOT NULL')?[{id:beatOne}]:undefined
 ]);
 await purgeTrashMetadata(purge,OWNER);
 const order=purge.calls.map(c=>c.sql);
 const versionsAt=order.findIndex(sql=>sql.startsWith('DELETE FROM library_beat_versions'));
 const beatsAt=order.findIndex(sql=>sql.startsWith('DELETE FROM library_beats WHERE'));
 assert.ok(versionsAt>=0&&versionsAt<beatsAt,'versions removed before their beat');
 assert.match(order.find(sql=>sql.startsWith('SELECT DISTINCT asset_id')),/library_beat_versions/,'old version audio is a purge candidate');
 assert.match(order.find(sql=>sql.startsWith('WITH retired')),/NOT EXISTS \(SELECT 1 FROM library_beat_versions v WHERE v.audio_file_id=f.id\)/);
 for(const table of ['library_folder_items','v2_share_events','v2_track_comments','v2_project_likes','v2_project_comments'])
  assert.ok(order.some(sql=>sql.startsWith('DELETE FROM '+table)),table);
});

test('World likes and comments only reach published projects',async()=>{
 const published=new Set();
 const db=fakeDb([(sql,args)=>sql.includes('FROM v2_public_projects pub')&&sql.includes('WHERE pub.user_id=$1 AND pub.kind=$2 AND pub.project_id=$3')?(published.has(args[2])?[{'?column?':1}]:[]):undefined]);
 const path='/api/world/likes/'+OWNER+'/pack/'+packId;
 assert.equal((await organizationRoute(db,path,{method:'POST',viewer:null})).status,401);
 assert.equal((await organizationRoute(db,path,{method:'POST',viewer:VISITOR})).status,404,'private project');
 published.add(packId);
 assert.equal((await organizationRoute(db,path,{method:'POST',viewer:VISITOR})).status,200);
 assert.equal((await organizationRoute(db,'/api/world/comments/'+OWNER+'/pack/'+packId,{method:'POST',viewer:VISITOR,body:{body:'x'.repeat(301)}})).status,400);
});
