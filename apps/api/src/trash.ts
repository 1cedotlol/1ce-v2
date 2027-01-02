// 1CE v2 only: soft Trash and user-confirmed permanent purge.
// Object deletion is driven by a transactional DB outbox, never a client key.
import {randomUUID} from 'node:crypto';
import {S3Client,DeleteObjectCommand} from '@aws-sdk/client-s3';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {readJsonObject} from './http.js';
import {r2Storage} from './storage.js';
import type {ProjectKindV2,QueryableV2} from '../../../packages/shared/contracts.js';

type TxClientV2=QueryableV2&{release():void};
type TxPoolV2=QueryableV2&{connect():Promise<TxClientV2>};
type AccountV2={id:number|string};
type CurrentUserV2=(req:IncomingMessage)=>Promise<AccountV2|null>;
type StorageV2={bucket:string;s3:S3Client};


const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const safeKey=/^users\/[1-9]\d*\/assets\/(audio|cover|stems)\/verified\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(mp3|wav|jpg|jpeg|png|webp|zip)$/i;
const tableFor=(kind:unknown):string|null=>kind==='beat'?'library_beats':kind==='pack'?'library_packs':null;
const respond=(res:ServerResponse,status:number,payload:unknown)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(payload));};

async function tx<T>(pool:TxPoolV2,fn:(db:TxClientV2)=>Promise<T>):Promise<T>{
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const result=await fn(db);
  await db.query('COMMIT');
  return result;
 }catch(err){try{await db.query('ROLLBACK');}catch{}throw err;}
 finally{db.release();}
}

// Must be called inside the existing project-actions transaction.
export async function moveProjectToTrash(db:QueryableV2,{owner,kind,id}:{owner:number;kind:ProjectKindV2;id:string}):Promise<boolean>{
 const table=tableFor(kind);
 if(!table||!uuid.test(id))return false;
 await db.query('SELECT pg_advisory_xact_lock($1::bigint)',[owner]);
 const moved=await db.query('UPDATE '+table+' SET deleted_at=now() WHERE user_id=$1 AND id=$2 AND deleted_at IS NULL RETURNING id',[owner,id]);
 if(!moved.rowCount)return false;
 // Pack-only beats have no standalone Home listing and must move with their
 // last active pack. Keep standalone beats and beats used by any other live pack.
 // Use the pack's exact deletion timestamp as the cascade marker so restore
 // can tell these apart from beats the owner deleted manually earlier.
 let cascadeIds:string[]=[];
 if(kind==='pack'){
  const cascaded=await db.query(`UPDATE library_beats b SET deleted_at=p.deleted_at
   FROM library_packs p JOIN library_pack_beats pb ON pb.pack_id=p.id
   WHERE p.id=$2 AND p.user_id=$1 AND pb.beat_id=b.id AND b.user_id=$1
     AND b.deleted_at IS NULL AND b.library_visible=FALSE
     AND NOT EXISTS(
      SELECT 1 FROM library_pack_beats shared
      JOIN library_packs other ON other.id=shared.pack_id
      WHERE shared.beat_id=b.id AND other.user_id=$1 AND other.deleted_at IS NULL
     )
   RETURNING b.id`,[owner,id]);
  cascadeIds=cascaded.rows.map(row=>row.id as string);
 }
 // Revoke every public, saved and shared edge for the pack AND its
 // automatically trashed members, atomically with the tombstones.
 // Collaborators and link settings (T121) are access edges too.
 for(const [edgeTable,column] of [
  ['v2_public_projects','user_id'],['v2_public_saves','owner_id'],
  ['v2_project_access','owner_id'],['v2_project_share_links','owner_id'],
  ['v2_project_collaborators','owner_id'],['v2_project_share_settings','owner_id']
 ]){
  await db.query('DELETE FROM '+edgeTable+' WHERE '+column+'=$1 AND kind=$2 AND project_id=$3',[owner,kind,id]);
  if(cascadeIds.length)await db.query('DELETE FROM '+edgeTable+" WHERE "+column+"=$1 AND kind='beat' AND project_id=ANY($2::uuid[])",[owner,cascadeIds]);
 }
 return true;
}

/** Drops the WAV pair of audio no beat or version uses any more; returns the WAV file ids. */
export async function unpairWavs(db:QueryableV2,owner:number,audioIds:readonly unknown[]):Promise<unknown[]>{
 const q=await db.query('DELETE FROM library_audio_wavs w WHERE w.user_id=$1 AND w.audio_file_id=ANY($2::bigint[]) AND NOT EXISTS (SELECT 1 FROM library_beats b WHERE b.audio_file_id=w.audio_file_id) AND NOT EXISTS (SELECT 1 FROM library_beat_versions v WHERE v.audio_file_id=w.audio_file_id) RETURNING w.wav_file_id',[owner,audioIds]);
 return q.rows.map(row=>row.wav_file_id);
}
/** What the API made from the retired files (T206 MP3s, T241 share pictures), read in the same statement because the rows go with the file. */
export const publicCopiesSql='copies AS (SELECT m.user_id,m.object_key FROM library_public_mp3s m JOIN retired r ON r.id=m.audio_file_id UNION ALL SELECT c.user_id,c.object_key FROM library_share_cards c JOIN retired r ON r.id=c.cover_file_id)';
/** Deletes unused verified media rows and queues their storage objects; returns how many were queued. */
export async function retireMedia(db:QueryableV2,owner:number,fileIds:readonly unknown[]):Promise<number>{
 const q=await db.query("WITH retired AS (DELETE FROM library_files f WHERE f.user_id=$1 AND f.id=ANY($2::bigint[]) AND f.status='ready' AND f.object_key ~ ('^users/' || $1::text || '/assets/(audio|cover|stems)/verified/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.](mp3|wav|jpg|jpeg|png|webp|zip)$') AND NOT EXISTS (SELECT 1 FROM library_beats b WHERE b.audio_file_id=f.id OR b.cover_file_id=f.id OR b.stems_file_id=f.id) AND NOT EXISTS (SELECT 1 FROM library_packs p WHERE p.cover_file_id=f.id) AND NOT EXISTS (SELECT 1 FROM library_beat_versions v WHERE v.audio_file_id=f.id) AND NOT EXISTS (SELECT 1 FROM library_audio_wavs w WHERE w.audio_file_id=f.id OR w.wav_file_id=f.id) RETURNING f.id,f.user_id,f.object_key), "+publicCopiesSql+", queued AS (INSERT INTO v2_r2_delete_jobs(user_id,object_key) SELECT user_id,object_key FROM retired UNION ALL SELECT user_id,object_key FROM copies ON CONFLICT (object_key) DO NOTHING RETURNING id) SELECT count(*)::int AS total FROM queued",[owner,fileIds]);
 return Number(q.rows[0]?.total||0);
}

export async function purgeTrashMetadata(db:QueryableV2,owner:number):Promise<{removedProjects:number;queuedMedia:number}>{
 // Serialize purges for this account. Concurrent project INSERTs are also
 // protected by the FK references to library_files at the final DELETE.
 await db.query('SELECT pg_advisory_xact_lock($1::bigint)',[owner]);
 const refs=await db.query("SELECT DISTINCT asset_id FROM (SELECT audio_file_id AS asset_id FROM library_beats WHERE user_id=$1 AND deleted_at IS NOT NULL UNION ALL SELECT cover_file_id FROM library_beats WHERE user_id=$1 AND deleted_at IS NOT NULL UNION ALL SELECT stems_file_id FROM library_beats WHERE user_id=$1 AND deleted_at IS NOT NULL UNION ALL SELECT cover_file_id FROM library_packs WHERE user_id=$1 AND deleted_at IS NOT NULL UNION ALL SELECT v.audio_file_id FROM library_beat_versions v JOIN library_beats vb ON vb.id=v.beat_id AND vb.user_id=$1 AND vb.deleted_at IS NOT NULL WHERE v.user_id=$1) candidate WHERE asset_id IS NOT NULL",[owner]);
 const assetIds=refs.rows.map(row=>row.asset_id);
 // Pack members are not owned copies. Other beats in each pack are preserved.
 await db.query('DELETE FROM library_pack_beats WHERE beat_id IN (SELECT id FROM library_beats WHERE user_id=$1 AND deleted_at IS NOT NULL)',[owner]);
 // Older versions of purged beats go with them (T121).
 await db.query('DELETE FROM library_beat_versions WHERE user_id=$1 AND beat_id IN (SELECT id FROM library_beats WHERE user_id=$1 AND deleted_at IS NOT NULL)',[owner]);
 const beats=await db.query('DELETE FROM library_beats WHERE user_id=$1 AND deleted_at IS NOT NULL RETURNING id',[owner]);
 const packs=await db.query('DELETE FROM library_packs WHERE user_id=$1 AND deleted_at IS NOT NULL RETURNING id',[owner]);
 const purgedIds=[...beats.rows,...packs.rows].map(row=>String(row.id));
 if(purgedIds.length){
  // Folder entries, link activity, comments, likes and per-track download
  // choices only describe the purged projects; nothing else references them.
  for(const statement of [
   'DELETE FROM library_folder_items WHERE user_id=$1 AND project_id=ANY($2::uuid[])',
   'DELETE FROM v2_share_events WHERE owner_id=$1 AND (project_id=ANY($2::uuid[]) OR beat_id=ANY($2::uuid[]))',
   'DELETE FROM v2_share_contacts WHERE owner_id=$1 AND project_id=ANY($2::uuid[])',
   'DELETE FROM v2_track_comments WHERE owner_id=$1 AND (project_id=ANY($2::uuid[]) OR beat_id=ANY($2::uuid[]))',
   'DELETE FROM v2_project_share_track_downloads WHERE owner_id=$1 AND (pack_id=ANY($2::uuid[]) OR beat_id=ANY($2::uuid[]))',
   'DELETE FROM v2_project_likes WHERE owner_id=$1 AND project_id=ANY($2::uuid[])',
   'DELETE FROM v2_project_comments WHERE owner_id=$1 AND project_id=ANY($2::uuid[])'
  ])await db.query(statement,[owner,purgedIds]);
 }
 let queuedMedia=0;
 if(assetIds.length){
  // FK ON DELETE RESTRICT prevents a concurrent beat/pack from acquiring a
  // reference while retiring media. The queue and DB retirement commit as one.
  // A purged audio takes its WAV master with it (T203).
  assetIds.push(...await unpairWavs(db,owner,assetIds));
  queuedMedia=await retireMedia(db,owner,assetIds);
 }
 return {removedProjects:(beats.rowCount??0)+(packs.rowCount??0),queuedMedia};
}

export async function processPendingTrashJobs(pool:QueryableV2,{owner,s3,bucket,max=12}:{owner:number;s3:S3Client;bucket:string;max?:number}):Promise<{deletedMedia:number;failedMedia:number;pendingMedia:number}>{
 if(!s3||!bucket)throw Error('Storage unavailable');
 let deletedMedia=0,failedMedia=0;
 for(let n=0;n<max;n++){
  const token=randomUUID();
  const claim=await pool.query("WITH next AS (SELECT id FROM v2_r2_delete_jobs WHERE user_id=$1 AND completed_at IS NULL AND (claim_until IS NULL OR claim_until<now()) ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED) UPDATE v2_r2_delete_jobs j SET claim_token=$2::uuid,claim_until=now()+interval '2 minutes',attempts=j.attempts+1 FROM next WHERE j.id=next.id RETURNING j.id,j.object_key",[owner,token]);
  const job=claim.rows[0] as {id:number|string;object_key:string}|undefined;
  if(!job)break;
  if(!safeKey.test(job.object_key)||!job.object_key.startsWith('users/'+owner+'/')){
   await pool.query("UPDATE v2_r2_delete_jobs SET claim_token=NULL,claim_until=NULL,last_error='Unsafe key refused' WHERE id=$1 AND user_id=$2 AND claim_token=$3::uuid",[job.id,owner,token]);
   failedMedia++;
   break;
  }
  try{
   await s3.send(new DeleteObjectCommand({Bucket:bucket,Key:job.object_key}),{abortSignal:AbortSignal.timeout(15000)});
   await pool.query("UPDATE v2_r2_delete_jobs SET completed_at=now(),claim_token=NULL,claim_until=NULL,last_error=NULL WHERE id=$1 AND user_id=$2 AND claim_token=$3::uuid",[job.id,owner,token]);
   deletedMedia++;
  }catch(err){
   await pool.query("UPDATE v2_r2_delete_jobs SET claim_token=NULL,claim_until=NULL,last_error='R2 delete failed; retry later' WHERE id=$1 AND user_id=$2 AND claim_token=$3::uuid",[job.id,owner,token]);
   failedMedia++;
   break;
  }
 }
 const pending=await pool.query('SELECT count(*)::int AS pending FROM v2_r2_delete_jobs WHERE user_id=$1 AND completed_at IS NULL',[owner]);
 return {deletedMedia,failedMedia,pendingMedia:Number(pending.rows[0]?.pending||0)};
}

// Shared restore semantics: revive only automatic pack cascades, not public grants.
async function restoreProjectV2(db:QueryableV2,owner:number,kind:ProjectKindV2,id:string):Promise<boolean>{
   if(kind==='pack'){
    // First verify that the parent is eligible. The cascade-marker comparison
    // must happen before the parent tombstone is cleared.
    const parent=await db.query("SELECT id FROM library_packs WHERE user_id=$1 AND id=$2 AND deleted_at>=now()-interval '30 days' FOR UPDATE",[owner,id]);
    if(!parent.rowCount)return false;
    // Restoring any pack revives only hidden beats automatically trashed when
    // their last live pack was deleted, never individually deleted beats.
    // This also handles a beat originally shared by two now-trashed packs.
    await db.query(`UPDATE library_beats b SET deleted_at=NULL
     WHERE b.user_id=$1 AND b.deleted_at IS NOT NULL AND b.library_visible=FALSE
       AND EXISTS(SELECT 1 FROM library_pack_beats pb WHERE pb.pack_id=$2 AND pb.beat_id=b.id)
       AND EXISTS(
        SELECT 1 FROM library_pack_beats source_pb
        JOIN library_packs source_p ON source_p.id=source_pb.pack_id AND source_p.user_id=$1
        WHERE source_pb.beat_id=b.id AND source_p.deleted_at=b.deleted_at
       )`,[owner,id]);
   }
   const q=await db.query('UPDATE '+tableFor(kind)+" SET deleted_at=NULL WHERE user_id=$1 AND id=$2 AND deleted_at>=now()-interval '30 days' RETURNING id",[owner,id]);
   return (q.rowCount??0)>0;
}
type RestoreItemV2={kind:ProjectKindV2;id:string};
async function parseRestoreSelectionV2(req:IncomingMessage):Promise<RestoreItemV2[]|null>{
 let raw='';
 for await(const chunk of req){raw+=chunk;if(raw.length>24576)return null;}
 try{
  const payload=JSON.parse(raw);
  if(!Array.isArray(payload?.projects)||payload.projects.length<1||payload.projects.length>300)return null;
  const items:RestoreItemV2[]=[],seen=new Set<string>();
  for(const p of payload.projects){
   if(!p||!tableFor(p.kind)||typeof p.id!=='string'||!uuid.test(p.id))return null;
   const id=p.id.toLowerCase(),key=p.kind+':'+id;
   if(seen.has(key))return null;
   seen.add(key);items.push({kind:p.kind,id});
  }
  return items;
 }catch{return null;}
}

export async function handleTrash(req:IncomingMessage,res:ServerResponse,pathname:string,pool:TxPoolV2,currentUser:CurrentUserV2,{storageFactory=r2Storage}:{storageFactory?:()=>StorageV2|null}={}):Promise<boolean>{
 if(!pathname.startsWith('/api/library/trash'))return false;
 if(!['GET','POST'].includes(req.method||'')){respond(res,405,{error:'Method not allowed'});return true;}
 const user=await currentUser(req);
 if(!user){respond(res,401,{error:'Not authenticated'});return true;}
 const owner=Number(user.id),parts=pathname.split('/').filter(Boolean);
 if(!Number.isSafeInteger(owner)||owner<1){respond(res,401,{error:'Not authenticated'});return true;}
 if(req.method==='GET'&&parts.length===3){
  const [beats,packs,pending]=await Promise.all([
   pool.query(`SELECT b.id,b.title,b.deleted_at FROM library_beats b
    WHERE b.user_id=$1 AND b.deleted_at IS NOT NULL
      AND NOT (b.library_visible=FALSE AND EXISTS(
       SELECT 1 FROM library_pack_beats pb
       JOIN library_packs p ON p.id=pb.pack_id AND p.user_id=b.user_id
       WHERE pb.beat_id=b.id AND p.deleted_at=b.deleted_at
      ))
    ORDER BY b.deleted_at DESC LIMIT 200`,[owner]),
   pool.query('SELECT id,title,deleted_at FROM library_packs WHERE user_id=$1 AND deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 100',[owner]),
   pool.query('SELECT count(*)::int AS pending FROM v2_r2_delete_jobs WHERE user_id=$1 AND completed_at IS NULL',[owner])
  ]);
  const items=[...beats.rows.map(x=>({...x,kind:'beat'})),...packs.rows.map(x=>({...x,kind:'pack'}))]
   .sort((a,b)=>new Date((b as Record<string,unknown>).deleted_at as string|Date).getTime()-new Date((a as Record<string,unknown>).deleted_at as string|Date).getTime());
  respond(res,200,{items,pendingMedia:Number(pending.rows[0]?.pending||0),retentionDays:30});return true;
 }
 if(req.method==='POST'&&parts.length===6&&tableFor(parts[3])&&uuid.test(parts[4])&&parts[5]==='restore'){
  const kind=parts[3] as ProjectKindV2,id=parts[4];
  const found=await tx(pool,async db=>{
   await db.query('SELECT pg_advisory_xact_lock($1::bigint)',[owner]);
   return restoreProjectV2(db,owner,kind,id);
  });
  respond(res,found?200:404,found?{restored:true,id,kind}:{error:'Project not found or recovery period ended'});return true;
 }
 if(req.method==='POST'&&parts.length===4&&parts[3]==='restore'){
  if(req.headers?.['content-type']?.split(';')[0]!=='application/json'){respond(res,415,{error:'Expected application/json'});return true;}
  const items=await parseRestoreSelectionV2(req);
  if(!items){respond(res,400,{error:'Select 1–300 distinct projects'});return true;}
  try{
   const restored=await tx(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock($1::bigint)',[owner]);
    // Check every requested tombstone before writing. The account lock also
    // serializes restore against Trash purge and project mutations.
    for(const p of items){
     const q=await db.query('SELECT id FROM '+tableFor(p.kind)+" WHERE user_id=$1 AND id=$2 AND deleted_at>=now()-interval '30 days' FOR UPDATE",[owner,p.id]);
     if(!q.rowCount)return false;
    }
    // Explicit beats first: a pack may also revive a cascade automatically.
    for(const p of [...items].sort((a,b)=>Number(a.kind==='pack')-Number(b.kind==='pack'))){
     if(!await restoreProjectV2(db,owner,p.kind,p.id))throw new Error('RESTORE_SELECTION_CHANGED');
    }
    // An explicitly recovered hidden beat whose packs remain in Trash must
    // still be accessible. Do not modify visibility of beats in live packs.
    const beatIds=items.filter(p=>p.kind==='beat').map(p=>p.id);
    if(beatIds.length)await db.query(`UPDATE library_beats b SET library_visible=TRUE
     WHERE b.user_id=$1 AND b.id=ANY($2::uuid[]) AND b.deleted_at IS NULL AND b.library_visible=FALSE
      AND NOT EXISTS(SELECT 1 FROM library_pack_beats pb JOIN library_packs p ON p.id=pb.pack_id
       WHERE pb.beat_id=b.id AND p.user_id=b.user_id AND p.deleted_at IS NULL)`,[owner,beatIds]);
    return true;
   });
   respond(res,restored?200:404,restored?{restored:items.length}:{error:'A selected project is unavailable or its recovery period ended'});return true;
  }catch(err){if(err instanceof Error&&err.message==='RESTORE_SELECTION_CHANGED'){respond(res,409,{error:'The selection changed. Reload Trash and retry.'});return true;}throw err;}
 }
 if(req.method==='POST'&&parts.length===4&&parts[3]==='empty'){
  const data=await readJsonObject(req,1024);
  if(!data){respond(res,400,{error:'Invalid confirmation'});return true;}
  if(data?.confirmation!=='EMPTY TRASH'){respond(res,400,{error:'Type EMPTY TRASH to delete permanently'});return true;}
  const r2=storageFactory();
  if(!r2){respond(res,503,{error:'Storage unavailable. Trash was not emptied.'});return true;}
  const result=await tx(pool,db=>purgeTrashMetadata(db,owner));
  const processed=await processPendingTrashJobs(pool,{owner,s3:r2.s3,bucket:r2.bucket});
  respond(res,processed.pendingMedia?202:200,{...result,...processed,done:processed.pendingMedia===0});return true;
 }
 respond(res,404,{error:'Not found'});return true;
}
