// T121 library organization and World social routes. Owner writes take the
// same per-account advisory lock as Trash and project actions, and re-check
// live project state inside it. Nothing here copies R2 media; only a trim
// retires the original audio it replaces.
//  /api/library/folders[...]                 folders above packs and beats
//  /api/library/beats/:id/versions[...]      beat versions (active = library_beats.audio_file_id)
//  /api/library/beats/:id/trim               replace the audio with a trimmed upload; retires the original (T146)
//  /api/library/shared-with-me               projects other people shared with me
//  /api/collab/:owner/:kind/:id              rename / artwork for "can edit" collaborators
//  /api/world/(feed|search|likes|comments)   public beats/packs and profiles
import {randomUUID} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {ProjectKindV2,QueryableV2} from '../../../packages/shared/contracts.js';
import {rateLimitExceeded} from './api-rate-limits.js';
import {parseCoverStyleV2} from './cover-style.js';
import {coverStyleAllowedV2,TEMPLATE_NOT_AVAILABLE_V2} from './private-templates.js';
import {libraryStorageV2} from './library-files.js';
import {processPendingTrashJobs,publicCopiesSql,retireMedia,unpairWavs} from './trash.js';
import {sendJson as send,readJsonObject} from './http.js';

type TxClientV2=QueryableV2&{release():void};
type TxPoolV2=QueryableV2&{connect():Promise<TxClientV2>};
type AccountV2={id:number};
type CurrentUserV2=(req:IncomingMessage)=>Promise<AccountV2|null>;
type ResultV2={status:number;data:unknown};
type TrimStorageV2={s3:Parameters<typeof processPendingTrashJobs>[1]['s3']|null;bucket:string};

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const result=(status:number,data:unknown):ResultV2=>({status,data});
const isKind=(value:unknown):value is ProjectKindV2=>value==='beat'||value==='pack';
const tableFor=(kind:ProjectKindV2)=>kind==='beat'?'library_beats':'library_packs';
const positiveInt=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0;
export const MAX_FOLDERS_V2=200;
export const MAX_BEAT_VERSIONS_V2=50;

const readBody=(req:IncomingMessage)=>readJsonObject(req,16384);
async function ownerTx(pool:TxPoolV2,owner:number,work:(db:TxClientV2)=>Promise<ResultV2>):Promise<ResultV2>{
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  await db.query('SELECT pg_advisory_xact_lock($1::bigint)',[owner]);
  const out=await work(db);
  await db.query(out.status>=400?'ROLLBACK':'COMMIT');
  return out;
 }catch(error){try{await db.query('ROLLBACK');}catch{}throw error;}
 finally{db.release();}
}
const cleanTitle=(value:unknown,max:number)=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim():'';

// ---------- Folders ----------
async function folderRoutes(req:IncomingMessage,res:ServerResponse,parts:string[],pool:TxPoolV2,owner:number):Promise<void>{
 // parts: api library folders [:id [items [:kind :projectId]]]
 if(parts.length===3&&req.method==='GET'){
  const q=await pool.query(`SELECT f.id,f.title,f.created_at,
    (SELECT count(*)::int FROM library_folder_items fi
      LEFT JOIN library_beats b ON fi.kind='beat' AND b.id=fi.project_id AND b.user_id=fi.user_id AND b.deleted_at IS NULL
      LEFT JOIN library_packs p ON fi.kind='pack' AND p.id=fi.project_id AND p.user_id=fi.user_id AND p.deleted_at IS NULL
      WHERE fi.folder_id=f.id AND (b.id IS NOT NULL OR p.id IS NOT NULL)) AS item_count
   FROM library_folders f WHERE f.user_id=$1 ORDER BY f.created_at ASC LIMIT ${MAX_FOLDERS_V2}`,[owner]);
  send(res,200,{folders:q.rows});return;
 }
 if(parts.length===3&&req.method==='POST'){
  const body=await readBody(req);
  const title=cleanTitle(body?.title,80);
  if(!title||title.length>80){send(res,400,{error:'Folder name must be 1-80 characters'});return;}
  const items=body?.items;
  const out=await ownerTx(pool,owner,async db=>{
   const count=await db.query('SELECT count(*)::int AS total FROM library_folders WHERE user_id=$1',[owner]);
   if(Number(count.rows[0]?.total||0)>=MAX_FOLDERS_V2)return result(400,{error:'Up to '+MAX_FOLDERS_V2+' folders'});
   const id=randomUUID();
   await db.query('INSERT INTO library_folders(id,user_id,title) VALUES($1,$2,$3)',[id,owner,title]);
   if(items!==undefined){
    const added=await addFolderItems(db,owner,id,items);
    if(added.status>=400)return added;
   }
   return result(201,{folder:{id,title,item_count:Array.isArray(items)?items.length:0}});
  });
  send(res,out.status,out.data);return;
 }
 const folderId=parts[3];
 if(!folderId||!uuid.test(folderId)){send(res,404,{error:'Folder not found'});return;}
 if(parts.length===4&&req.method==='PATCH'){
  const body=await readBody(req);
  const title=cleanTitle(body?.title,80);
  if(!title||title.length>80){send(res,400,{error:'Folder name must be 1-80 characters'});return;}
  const q=await pool.query('UPDATE library_folders SET title=$3 WHERE id=$1 AND user_id=$2 RETURNING id,title',[folderId,owner,title]);
  send(res,q.rowCount?200:404,q.rowCount?{folder:q.rows[0]}:{error:'Folder not found'});return;
 }
 if(parts.length===4&&req.method==='DELETE'){
  // Deleting a folder never touches the beats and packs it listed.
  const q=await pool.query('DELETE FROM library_folders WHERE id=$1 AND user_id=$2 RETURNING id',[folderId,owner]);
  send(res,q.rowCount?200:404,q.rowCount?{ok:true}:{error:'Folder not found'});return;
 }
 if(parts.length===5&&parts[4]==='items'&&req.method==='POST'){
  const body=await readBody(req);
  const out=await ownerTx(pool,owner,async db=>{
   const folder=await db.query('SELECT id FROM library_folders WHERE id=$1 AND user_id=$2 FOR UPDATE',[folderId,owner]);
   if(!folder.rowCount)return result(404,{error:'Folder not found'});
   return addFolderItems(db,owner,folderId,body?.items);
  });
  send(res,out.status,out.data);return;
 }
 if(parts.length===7&&parts[4]==='items'&&isKind(parts[5])&&uuid.test(parts[6])&&req.method==='DELETE'){
  const q=await pool.query('DELETE FROM library_folder_items WHERE folder_id=$1 AND user_id=$2 AND kind=$3 AND project_id=$4 RETURNING folder_id',[folderId,owner,parts[5],parts[6]]);
  send(res,q.rowCount?200:404,q.rowCount?{ok:true}:{error:'Item not in this folder'});return;
 }
 send(res,404,{error:'Not found'});
}
async function addFolderItems(db:QueryableV2,owner:number,folderId:string,items:unknown):Promise<ResultV2>{
 if(!Array.isArray(items)||items.length<1||items.length>100)return result(400,{error:'Choose 1-100 items'});
 const seen=new Set<string>();
 const parsed:{kind:ProjectKindV2;id:string}[]=[];
 for(const item of items){
  const value=item&&typeof item==='object'?item as Record<string,unknown>:{};
  if(!isKind(value.kind)||typeof value.id!=='string'||!uuid.test(value.id))return result(400,{error:'Invalid item'});
  const key=value.kind+':'+value.id.toLowerCase();
  if(seen.has(key))continue;
  seen.add(key);parsed.push({kind:value.kind,id:value.id.toLowerCase()});
 }
 for(const item of parsed){
  const owned=await db.query('SELECT 1 FROM '+tableFor(item.kind)+' WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL',[item.id,owner]);
  if(!owned.rowCount)return result(404,{error:'An item is no longer in your library'});
  await db.query('INSERT INTO library_folder_items(folder_id,user_id,kind,project_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[folderId,owner,item.kind,item.id]);
 }
 return result(200,{ok:true,added:parsed.length});
}

// ---------- Beat versions ----------
async function versionList(db:QueryableV2,owner:number,beatId:string){
 const beat=(await db.query('SELECT id,audio_file_id,created_at FROM library_beats WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL',[beatId,owner])).rows[0];
 if(!beat)return null;
 const q=await db.query(`SELECT v.version,v.audio_file_id,v.created_at,f.original_name,f.byte_size
  FROM library_beat_versions v LEFT JOIN library_files f ON f.id=v.audio_file_id AND f.user_id=v.user_id
  WHERE v.beat_id=$1 AND v.user_id=$2 ORDER BY v.version DESC`,[beatId,owner]);
 const active=String(beat.audio_file_id);
 const versions=q.rows.length?q.rows.map(row=>({
  version:Number(row.version),audioFileId:Number(row.audio_file_id),createdAt:row.created_at,
  name:row.original_name??null,size:row.byte_size==null?null:Number(row.byte_size),active:String(row.audio_file_id)===active
 })):[{version:1,audioFileId:Number(beat.audio_file_id),createdAt:beat.created_at,name:null,size:null,active:true}];
 return {beatId,versions,active:versions.find(item=>item.active)?.version??null};
}
async function versionRoutes(req:IncomingMessage,res:ServerResponse,parts:string[],pool:TxPoolV2,owner:number):Promise<void>{
 // parts: api library beats :id versions [:n activate]
 const beatId=parts[3].toLowerCase();
 if(parts.length===5&&req.method==='GET'){
  const list=await versionList(pool,owner,beatId);
  send(res,list?200:404,list??{error:'Beat not found'});return;
 }
 if(parts.length===5&&req.method==='POST'){
  const body=await readBody(req);
  const audioFileId=body?.audioFileId;
  if(!positiveInt(audioFileId)){send(res,400,{error:'Specify the uploaded audio'});return;}
  const out=await ownerTx(pool,owner,async db=>{
   const beat=(await db.query('SELECT id,audio_file_id,created_at FROM library_beats WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE',[beatId,owner])).rows[0];
   if(!beat)return result(404,{error:'Beat not found'});
   const file=await db.query("SELECT id FROM library_files WHERE id=$1 AND user_id=$2 AND kind='audio' AND status='ready'",[audioFileId,owner]);
   if(!file.rowCount)return result(400,{error:'Audio must be owned by you and ready'});
   if(String(beat.audio_file_id)===String(audioFileId))return result(409,{error:'This is already the current version'});
   const other=await db.query('SELECT id FROM library_beats WHERE user_id=$1 AND audio_file_id=$2 AND id<>$3',[owner,audioFileId,beatId]);
   if(other.rowCount)return result(409,{error:'This audio is already another beat in your library'});
   const rows=(await db.query('SELECT version,audio_file_id FROM library_beat_versions WHERE beat_id=$1 AND user_id=$2 ORDER BY version',[beatId,owner])).rows;
   if(!rows.length){
    await db.query('INSERT INTO library_beat_versions(beat_id,user_id,version,audio_file_id,created_at) VALUES($1,$2,1,$3,$4)',[beatId,owner,beat.audio_file_id,beat.created_at]);
    rows.push({version:1,audio_file_id:beat.audio_file_id});
   }
   const existing=rows.find(row=>String(row.audio_file_id)===String(audioFileId));
   let version:number;
   if(existing)version=Number(existing.version);
   else{
    if(rows.length>=MAX_BEAT_VERSIONS_V2)return result(400,{error:'Up to '+MAX_BEAT_VERSIONS_V2+' versions per beat'});
    version=Math.max(...rows.map(row=>Number(row.version)))+1;
    await db.query('INSERT INTO library_beat_versions(beat_id,user_id,version,audio_file_id) VALUES($1,$2,$3,$4)',[beatId,owner,version,audioFileId]);
   }
   await db.query('UPDATE library_beats SET audio_file_id=$1 WHERE id=$2 AND user_id=$3',[audioFileId,beatId,owner]);
   return result(200,await versionList(db,owner,beatId));
  });
  send(res,out.status,out.data);return;
 }
 if(parts.length===7&&parts[6]==='activate'&&/^[1-9]\d{0,3}$/.test(parts[5])&&req.method==='POST'){
  const out=await ownerTx(pool,owner,async db=>{
   const beat=(await db.query('SELECT id,audio_file_id FROM library_beats WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE',[beatId,owner])).rows[0];
   if(!beat)return result(404,{error:'Beat not found'});
   const row=(await db.query(`SELECT v.audio_file_id FROM library_beat_versions v
    JOIN library_files f ON f.id=v.audio_file_id AND f.user_id=v.user_id AND f.kind='audio' AND f.status='ready'
    WHERE v.beat_id=$1 AND v.user_id=$2 AND v.version=$3`,[beatId,owner,Number(parts[5])])).rows[0];
   if(!row)return result(404,{error:'Version not found'});
   if(String(row.audio_file_id)!==String(beat.audio_file_id)){
    const other=await db.query('SELECT id FROM library_beats WHERE user_id=$1 AND audio_file_id=$2 AND id<>$3',[owner,row.audio_file_id,beatId]);
    if(other.rowCount)return result(409,{error:'That version is now a separate beat in your library'});
    await db.query('UPDATE library_beats SET audio_file_id=$1 WHERE id=$2 AND user_id=$3',[row.audio_file_id,beatId,owner]);
   }
   return result(200,await versionList(db,owner,beatId));
  });
  send(res,out.status,out.data);return;
 }
 send(res,404,{error:'Not found'});
}

// ---------- Songs with vocals on a beat (T167) ----------
// Owner only. Lists the live songs whose base_beat_id is this beat.
async function songsOnBeat(req:IncomingMessage,res:ServerResponse,pool:TxPoolV2,owner:number,beatId:string):Promise<void>{
 if(req.method!=='GET'){send(res,405,{error:'Method not allowed'});return;}
 const beat=await pool.query('SELECT id FROM library_beats WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL',[beatId,owner]);
 if(!beat.rowCount){send(res,404,{error:'Beat not found'});return;}
 const q=await pool.query(`SELECT s.id,s.title,s.artist_name,s.audio_file_id,s.cover_file_id,s.cover_style,s.created_at
  FROM library_beats s
  JOIN library_files a ON a.id=s.audio_file_id AND a.user_id=s.user_id AND a.kind='audio' AND a.status='ready'
  WHERE s.user_id=$1 AND s.base_beat_id=$2 AND s.track_type='song' AND s.deleted_at IS NULL
  ORDER BY s.created_at ASC,s.id ASC LIMIT 200`,[owner,beatId]);
 send(res,200,{beatId,songs:q.rows});
}

// ---------- Trim (T146) ----------
// The browser cuts the original losslessly (same format) and uploads it; this
// swaps the beat to that file in place (links, packs and the active version
// keep pointing at the beat), moves link comments with the cut, and retires
// the original so the trim never leaves a second copy in storage.
const trimSeconds=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=86400;
async function trimRoute(req:IncomingMessage,res:ServerResponse,beatId:string,pool:TxPoolV2,owner:number,storageFactory:()=>TrimStorageV2|null):Promise<void>{
 if(req.method!=='POST'){send(res,405,{error:'Method not allowed'});return;}
 const body=await readBody(req);
 const audioFileId=body?.audioFileId,start=body?.start,end=body?.end;
 if(!positiveInt(audioFileId)){send(res,400,{error:'Specify the trimmed audio'});return;}
 if(!trimSeconds(start)||!trimSeconds(end)||(end as number)-(start as number)<0.5){send(res,400,{error:'Select at least half a second'});return;}
 let retired=false;
 const out=await ownerTx(pool,owner,async db=>{
  const beat=(await db.query('SELECT id,audio_file_id FROM library_beats WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE',[beatId,owner])).rows[0];
  if(!beat)return result(404,{error:'Beat not found'});
  const file=await db.query("SELECT id FROM library_files WHERE id=$1 AND user_id=$2 AND kind='audio' AND status='ready'",[audioFileId,owner]);
  if(!file.rowCount)return result(400,{error:'Audio must be owned by you and ready'});
  const original=String(beat.audio_file_id);
  if(original===String(audioFileId))return result(409,{error:'This is already the beat audio'});
  const used=await db.query('SELECT 1 FROM library_beats WHERE audio_file_id=$1 UNION ALL SELECT 1 FROM library_beat_versions WHERE audio_file_id=$1',[audioFileId]);
  if(used.rowCount)return result(409,{error:'This audio is already used in your library'});
  await db.query('UPDATE library_beats SET audio_file_id=$1 WHERE id=$2 AND user_id=$3',[audioFileId,beatId,owner]);
  await db.query('UPDATE library_beat_versions SET audio_file_id=$1 WHERE beat_id=$2 AND user_id=$3 AND audio_file_id=$4',[audioFileId,beatId,owner,original]);
  await db.query('DELETE FROM v2_track_comments WHERE owner_id=$1 AND beat_id=$2 AND (at_seconds<$3 OR at_seconds>$4)',[owner,beatId,start,end]);
  await db.query('UPDATE v2_track_comments SET at_seconds=GREATEST(0,at_seconds-$3) WHERE owner_id=$1 AND beat_id=$2',[owner,beatId,start]);
  // Same guarded retirement as Trash. Anything else still holding the
  // original (another beat, a version, a queued publication) keeps it.
  await db.query('SAVEPOINT trim_retire');
  try{
   // The WAV master belongs to the uncut audio (T203): it goes with it.
   const wavs=await unpairWavs(db,owner,[original]);
   const q=await db.query("WITH retired AS (DELETE FROM library_files f WHERE f.user_id=$1 AND f.id=$2 AND f.status='ready' AND f.object_key ~ ('^users/' || $1::text || '/assets/audio/verified/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.](mp3|wav)$') AND NOT EXISTS (SELECT 1 FROM library_beats b WHERE b.audio_file_id=f.id) AND NOT EXISTS (SELECT 1 FROM library_beat_versions v WHERE v.audio_file_id=f.id) AND NOT EXISTS (SELECT 1 FROM library_audio_wavs w WHERE w.audio_file_id=f.id OR w.wav_file_id=f.id) RETURNING f.id,f.user_id,f.object_key), "+publicCopiesSql+" INSERT INTO v2_r2_delete_jobs(user_id,object_key) SELECT user_id,object_key FROM retired UNION ALL SELECT user_id,object_key FROM copies ON CONFLICT (object_key) DO NOTHING RETURNING id",[owner,original]);
   retired=(q.rowCount??0)>0;
   if(wavs.length)await retireMedia(db,owner,wavs);
   await db.query('RELEASE SAVEPOINT trim_retire');
  }catch{await db.query('ROLLBACK TO SAVEPOINT trim_retire');}
  return result(200,{beatId,audioFileId,originalRemoved:retired});
 });
 send(res,out.status,out.data);
 if(out.status!==200||!retired)return;
 // Best effort: a failed R2 delete stays queued and Trash retries it.
 const storage=storageFactory();
 if(!storage?.s3)return;
 try{await processPendingTrashJobs(pool,{owner,s3:storage.s3,bucket:storage.bucket,max:3});}catch{}
}

// ---------- Shared with me / collaborator edit ----------
const sharedWithMeSql=`SELECT s.owner_id,s.kind,s.project_id AS id,s.permission,
  COALESCE(b.title,p.title) AS title,COALESCE(b.cover_file_id,p.cover_file_id) AS cover_file_id,
  COALESCE(b.cover_style,p.cover_style) AS cover_style,
  CASE WHEN s.kind='pack' THEN (SELECT count(*)::int FROM library_pack_beats pb JOIN library_beats m ON m.id=pb.beat_id AND m.deleted_at IS NULL WHERE pb.pack_id=p.id) ELSE NULL END AS track_count,
  u.username AS owner_username,u.name AS owner_name,s.shared_at
 FROM (
  SELECT owner_id,kind,project_id,permission,added_at AS shared_at FROM v2_project_collaborators WHERE user_id=$1
  UNION ALL
  SELECT a.owner_id,a.kind,a.project_id,'link' AS permission,a.granted_at AS shared_at FROM v2_project_access a
  WHERE a.viewer_id=$1 AND NOT EXISTS(SELECT 1 FROM v2_project_collaborators c WHERE c.user_id=$1 AND c.owner_id=a.owner_id AND c.kind=a.kind AND c.project_id=a.project_id)
 ) s
 JOIN account_users u ON u.id=s.owner_id
 LEFT JOIN library_beats b ON s.kind='beat' AND b.id=s.project_id AND b.user_id=s.owner_id AND b.deleted_at IS NULL
 LEFT JOIN library_packs p ON s.kind='pack' AND p.id=s.project_id AND p.user_id=s.owner_id AND p.deleted_at IS NULL
 WHERE s.owner_id<>$1 AND (b.id IS NOT NULL OR p.id IS NOT NULL)
 ORDER BY s.shared_at DESC NULLS LAST LIMIT 200`;

async function collaboratorEdit(req:IncomingMessage,res:ServerResponse,parts:string[],pool:TxPoolV2,viewer:number):Promise<void>{
 // parts: api collab :owner :kind :id
 const ownerId=Number(parts[2]),kind=parts[3],id=parts[4];
 if(!/^[1-9]\d{0,9}$/.test(parts[2])||!isKind(kind)||!uuid.test(id)||req.method!=='PATCH'){send(res,404,{error:'Not found'});return;}
 const body=await readBody(req);
 const hasTitle=Object.hasOwn(body||{},'title'),hasStyle=Object.hasOwn(body||{},'coverStyle');
 const title=cleanTitle(body?.title,180);
 const style=hasStyle&&body?.coverStyle!==null?parseCoverStyleV2(body?.coverStyle,kind):null;
 if(Number(hasTitle)+Number(hasStyle)!==1||(hasTitle&&(!title||title.length>180))||(hasStyle&&body?.coverStyle!==null&&!style)){
  send(res,400,{error:'Specify one valid title or coverStyle'});return;
 }
 // The owner's lock: collaborator edits serialize with the owner's own writes and Trash.
 const out=await ownerTx(pool,ownerId,async db=>{
  const allowed=await db.query("SELECT 1 FROM v2_project_collaborators WHERE owner_id=$1 AND kind=$2 AND project_id=$3 AND user_id=$4 AND permission='edit'",[ownerId,kind,id,viewer]);
  if(!allowed.rowCount)return result(404,{error:'Project not found'});
  // The editor's own access counts, not the owner's.
  if(!await coverStyleAllowedV2(db,{id:viewer},style,{kind,id,ownerId}))return result(403,TEMPLATE_NOT_AVAILABLE_V2);
  const changed=await db.query('UPDATE '+tableFor(kind)+' SET '+(hasTitle?'title=$1':'cover_style=$1::jsonb')+' WHERE id=$2 AND user_id=$3 AND deleted_at IS NULL RETURNING id,title,cover_style',
   [hasTitle?title:(style?JSON.stringify(style):null),id,ownerId]);
  if(!changed.rowCount)return result(404,{error:'Project not found'});
  return result(200,{project:changed.rows[0],kind});
 });
 send(res,out.status,out.data);
}

// ---------- World ----------
const publicCardSql=`SELECT pub.user_id AS owner_id,pub.kind,pub.project_id AS id,pub.published_at,
  COALESCE(b.title,p.title) AS title,COALESCE(b.cover_file_id,p.cover_file_id) AS cover_file_id,
  COALESCE(b.cover_style,p.cover_style) AS cover_style,
  CASE WHEN pub.kind='pack' THEN (SELECT count(*)::int FROM library_pack_beats pb JOIN library_beats m ON m.id=pb.beat_id AND m.deleted_at IS NULL WHERE pb.pack_id=p.id) ELSE NULL END AS track_count,
  u.username AS owner_username,u.name AS owner_name,(u.avatar_key IS NOT NULL) AS owner_has_avatar,u.picture AS owner_picture,u.avatar_updated_at AS owner_avatar_updated_at,
  (SELECT count(*)::int FROM v2_project_likes l WHERE l.owner_id=pub.user_id AND l.kind=pub.kind AND l.project_id=pub.project_id) AS like_count,
  (SELECT count(*)::int FROM v2_project_comments c WHERE c.owner_id=pub.user_id AND c.kind=pub.kind AND c.project_id=pub.project_id) AS comment_count,
  ($1::integer IS NOT NULL AND EXISTS(SELECT 1 FROM v2_project_likes l WHERE l.user_id=$1 AND l.owner_id=pub.user_id AND l.kind=pub.kind AND l.project_id=pub.project_id)) AS liked
 FROM v2_public_projects pub
 JOIN account_users u ON u.id=pub.user_id
 LEFT JOIN library_beats b ON pub.kind='beat' AND b.id=pub.project_id AND b.user_id=pub.user_id AND b.deleted_at IS NULL
 LEFT JOIN library_packs p ON pub.kind='pack' AND p.id=pub.project_id AND p.user_id=pub.user_id AND p.deleted_at IS NULL
 WHERE (b.id IS NOT NULL OR p.id IS NOT NULL)`;
const likePattern=(text:string)=>'%'+text.replace(/[\\%_]/g,'\\$&')+'%';
async function isPublished(db:QueryableV2,owner:number,kind:ProjectKindV2,id:string){
 const q=await db.query(`SELECT 1 FROM v2_public_projects pub
  LEFT JOIN library_beats b ON pub.kind='beat' AND b.id=pub.project_id AND b.user_id=pub.user_id AND b.deleted_at IS NULL
  LEFT JOIN library_packs p ON pub.kind='pack' AND p.id=pub.project_id AND p.user_id=pub.user_id AND p.deleted_at IS NULL
  WHERE pub.user_id=$1 AND pub.kind=$2 AND pub.project_id=$3 AND (b.id IS NOT NULL OR p.id IS NOT NULL)`,[owner,kind,id]);
 return (q.rowCount??0)>0;
}
async function worldRoutes(req:IncomingMessage,res:ServerResponse,parts:string[],pool:TxPoolV2,currentUser:CurrentUserV2):Promise<void>{
 const viewer=await currentUser(req);
 const viewerId=viewer?Number(viewer.id):null;
 const search=new URL(req.url||'/','http://localhost').searchParams;
 if(parts.length===3&&parts[2]==='feed'&&req.method==='GET'){
  // Newest public beats and packs from other producers. "before" pages back.
  const before=search.get('before');
  const beforeDate=before&&!Number.isNaN(Date.parse(before))?new Date(before).toISOString():null;
  const q=await pool.query(publicCardSql+` AND ($1::integer IS NULL OR pub.user_id<>$1)
   AND ($2::timestamptz IS NULL OR pub.published_at<$2) ORDER BY pub.published_at DESC LIMIT 30`,[viewerId,beforeDate]);
  send(res,200,{items:q.rows});return;
 }
 if(parts.length===3&&parts[2]==='search'&&req.method==='GET'){
  const text=(search.get('q')||'').trim().slice(0,60);
  if(text.length<2){send(res,200,{profiles:[],projects:[]});return;}
  // Keyed by account (never by a claimed IP); signed-out visitors share one budget.
  if(await rateLimitExceeded(pool,'world-search',viewerId??'anonymous',viewerId?120:600,1)){send(res,429,{error:'Too many searches'});return;}
  const pattern=likePattern(text.toLowerCase());
  const [profiles,projects]=await Promise.all([
   pool.query(`SELECT u.id,u.username,u.name,(u.avatar_key IS NOT NULL) AS has_avatar,u.picture,u.avatar_updated_at,
     (SELECT count(*)::int FROM v2_public_projects pub WHERE pub.user_id=u.id) AS public_count
    FROM account_users u WHERE u.username IS NOT NULL AND (lower(u.username) LIKE $1 ESCAPE '\\' OR lower(COALESCE(u.name,'')) LIKE $1 ESCAPE '\\')
    ORDER BY (lower(u.username)=$2) DESC,public_count DESC,u.id LIMIT 12`,[pattern,text.toLowerCase().replace(/^@/,'')]),
   pool.query(publicCardSql+` AND lower(COALESCE(b.title,p.title)) LIKE $2 ESCAPE '\\' ORDER BY pub.published_at DESC LIMIT 24`,[viewerId,pattern])
  ]);
  send(res,200,{profiles:profiles.rows,projects:projects.rows});return;
 }
 // likes|comments /:owner/:kind/:id
 const ownerId=Number(parts[3]),kind=parts[4],id=parts[5];
 if(parts.length<6||!/^[1-9]\d{0,9}$/.test(parts[3]||'')||!isKind(kind)||!uuid.test(id||'')){send(res,404,{error:'Not found'});return;}
 if(parts[2]==='likes'&&parts.length===6&&(req.method==='POST'||req.method==='DELETE')){
  if(!viewerId){send(res,401,{error:'Sign in to like'});return;}
  if(!await isPublished(pool,ownerId,kind,id)){send(res,404,{error:'Project not found'});return;}
  if(req.method==='POST'){
   if(await rateLimitExceeded(pool,'world-like',viewerId,120,10)){send(res,429,{error:'Too many likes'});return;}
   await pool.query('INSERT INTO v2_project_likes(user_id,owner_id,kind,project_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[viewerId,ownerId,kind,id]);
  }else await pool.query('DELETE FROM v2_project_likes WHERE user_id=$1 AND owner_id=$2 AND kind=$3 AND project_id=$4',[viewerId,ownerId,kind,id]);
  const count=await pool.query('SELECT count(*)::int AS total FROM v2_project_likes WHERE owner_id=$1 AND kind=$2 AND project_id=$3',[ownerId,kind,id]);
  send(res,200,{liked:req.method==='POST',likeCount:Number(count.rows[0]?.total||0)});return;
 }
 if(parts[2]==='comments'&&parts.length===6&&req.method==='GET'){
  if(!await isPublished(pool,ownerId,kind,id)){send(res,404,{error:'Project not found'});return;}
  const q=await pool.query(`SELECT c.id,c.body,c.created_at,c.user_id,u.username,u.name FROM v2_project_comments c
   JOIN account_users u ON u.id=c.user_id WHERE c.owner_id=$1 AND c.kind=$2 AND c.project_id=$3 ORDER BY c.created_at DESC LIMIT 100`,[ownerId,kind,id]);
  send(res,200,{comments:q.rows.map(row=>({id:String(row.id),body:String(row.body),createdAt:row.created_at,
   author:{id:Number(row.user_id),username:row.username??null,name:row.name??null},
   canDelete:viewerId!==null&&(viewerId===Number(row.user_id)||viewerId===ownerId)}))});return;
 }
 if(parts[2]==='comments'&&parts.length===6&&req.method==='POST'){
  if(!viewerId){send(res,401,{error:'Sign in to comment'});return;}
  const body=await readBody(req);
  const text=typeof body?.body==='string'?body.body.trim():'';
  if(!text||text.length>300){send(res,400,{error:'Comments are 1-300 characters'});return;}
  if(!await isPublished(pool,ownerId,kind,id)){send(res,404,{error:'Project not found'});return;}
  if(await rateLimitExceeded(pool,'world-comment',viewerId,20,10)){send(res,429,{error:'Too many comments. Try again later.'});return;}
  const q=await pool.query('INSERT INTO v2_project_comments(user_id,owner_id,kind,project_id,body) VALUES($1,$2,$3,$4,$5) RETURNING id,created_at',[viewerId,ownerId,kind,id,text]);
  send(res,201,{comment:{id:String(q.rows[0]?.id),body:text,createdAt:q.rows[0]?.created_at,author:{id:viewerId},canDelete:true}});return;
 }
 if(parts[2]==='comments'&&parts.length===7&&/^[1-9]\d{0,15}$/.test(parts[6])&&req.method==='DELETE'){
  if(!viewerId){send(res,401,{error:'Not authenticated'});return;}
  // The author or the project's owner may delete a comment.
  const q=await pool.query('DELETE FROM v2_project_comments WHERE id=$1 AND owner_id=$2 AND kind=$3 AND project_id=$4 AND (user_id=$5 OR owner_id=$5) RETURNING id',[parts[6],ownerId,kind,id,viewerId]);
  send(res,q.rowCount?200:404,q.rowCount?{ok:true}:{error:'Comment not found'});return;
 }
 send(res,404,{error:'Not found'});
}

export async function handleLibraryOrganization(req:IncomingMessage,res:ServerResponse,pathname:string,pool:TxPoolV2,currentUser:CurrentUserV2,{storageFactory=libraryStorageV2}:{storageFactory?:()=>TrimStorageV2|null}={}):Promise<boolean>{
 const parts=pathname.split('/').filter(Boolean);
 if(parts[0]!=='api')return false;
 const folders=parts[1]==='library'&&parts[2]==='folders';
 const versions=parts[1]==='library'&&parts[2]==='beats'&&uuid.test(parts[3]||'')&&parts[4]==='versions';
 const trim=parts[1]==='library'&&parts[2]==='beats'&&uuid.test(parts[3]||'')&&parts[4]==='trim'&&parts.length===5;
 const songs=parts[1]==='library'&&parts[2]==='beats'&&uuid.test(parts[3]||'')&&parts[4]==='songs'&&parts.length===5;
 const shared=parts[1]==='library'&&parts[2]==='shared-with-me'&&parts.length===3;
 const collab=parts[1]==='collab'&&parts.length===5;
 const world=parts[1]==='world';
 if(!folders&&!versions&&!trim&&!songs&&!shared&&!collab&&!world)return false;
 if(world){await worldRoutes(req,res,parts,pool,currentUser);return true;}
 const user=await currentUser(req);
 if(!user){send(res,401,{error:'Not authenticated'});return true;}
 const owner=Number(user.id);
 if(folders){await folderRoutes(req,res,parts,pool,owner);return true;}
 if(versions){await versionRoutes(req,res,parts,pool,owner);return true;}
 if(trim){await trimRoute(req,res,parts[3].toLowerCase(),pool,owner,storageFactory);return true;}
 if(songs){await songsOnBeat(req,res,pool,owner,parts[3].toLowerCase());return true;}
 if(collab){await collaboratorEdit(req,res,parts,pool,owner);return true;}
 if(req.method!=='GET'){send(res,405,{error:'Method not allowed'});return true;}
 const q=await pool.query(sharedWithMeSql,[owner]);
 send(res,200,{items:q.rows});return true;
}
