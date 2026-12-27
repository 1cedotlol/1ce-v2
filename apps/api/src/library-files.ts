// Private Cloudflare R2 uploads for 1CE v2 only. No v1 resources.
import { randomUUID, createHash } from 'node:crypto';
import {redactSensitiveLogText} from './safe-logs.js';
import { S3Client, PutObjectCommand, HeadObjectCommand, DeleteObjectCommand, CopyObjectCommand } from '@aws-sdk/client-s3';
import {verifyUploadedObject,InvalidMedia,VerificationUnavailable} from './upload-security.js';
import {rateLimitExceeded,uploadLimits} from './api-rate-limits.js';
import {accountStorageQuota} from './storage-plans.js';
import {acquireCompletionLease,releaseCompletionLease,promoteReadyWithLease,failPendingWithLease,discardPendingWithLease} from './upload-leases.js';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {handlePrivateLibraryMetadataRead} from './library-read-metadata.js';
import {handlePrivateLibraryStream} from './library-streaming.js';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {QueryableV2,DbQueryResultV2,MediaKindV2} from '../../../packages/shared/contracts.js';
import {sendJson as send,readJsonObject} from './http.js';
import {r2Storage} from './storage.js';
import {apiKeyOfRequestV2} from './api-keys.js';
import {desktopTokenOfRequestV2} from './desktop-login.js';
import {SONG_UUID,audioTrackTypeMismatch,checkBaseBeat,cleanArtistName,parseTrackType,trackTypeOf} from './song-tracks.js';

type AccountV2={id:number};
type CurrentUserV2=(req:IncomingMessage)=>Promise<AccountV2|null>;
type TransactionClientV2=QueryableV2&{release():void};
type TransactionPoolV2=QueryableV2&{connect():Promise<TransactionClientV2>};
type StorageV2={s3:S3Client|null;bucket:string};
type DependencyOverridesV2={
 storageFactory?:()=>StorageV2;
 signUrl?:typeof getSignedUrl;
 desktopUser?:CurrentUserV2;
};
type StoredPendingFileV2={
 id:number|string;
 kind:MediaKindV2;
 sha256:string;
 object_key:string;
 content_type:string;
 byte_size:number|string;
 status:string;
};
const isMediaKindV2=(value:unknown):value is MediaKindV2=>
 value==='audio'||value==='cover'||value==='stems';
const validStoredFileId=(value:unknown):value is number|string=>
 (typeof value==='number'&&Number.isSafeInteger(value)&&value>0)||
 (typeof value==='string'&&/^[1-9][0-9]*$/.test(value)&&Number.isSafeInteger(Number(value)));
const validStoredBytes=(value:unknown):value is number|string=>
 (typeof value==='number'&&Number.isSafeInteger(value)&&value>0)||
 (typeof value==='string'&&/^[1-9][0-9]*$/.test(value));
function decodePendingUploadRow(value:unknown,ownerId:number):StoredPendingFileV2{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid pending upload metadata');
 const row=value as Record<string,unknown>;
 if(!validStoredFileId(row.id)||!isMediaKindV2(row.kind)||
  typeof row.sha256!=='string'||!/^[0-9a-f]{64}$/i.test(row.sha256)||
  typeof row.object_key!=='string'||!row.object_key.startsWith('staging/users/'+ownerId+'/assets/'+row.kind+'/')||
  typeof row.content_type!=='string'||!row.content_type||!validStoredBytes(row.byte_size)||row.status!=='pending')
  throw Error('Invalid pending upload metadata');
 return {id:row.id,kind:row.kind,sha256:row.sha256,object_key:row.object_key,
  content_type:row.content_type,byte_size:row.byte_size,status:'pending'};
}

// T211: a video to publish has its own upload kind. The table only knows audio,
// cover and stems, so it is stored as 'stems' and told apart by its video/* type.
type UploadKindV2=MediaKindV2|'video';
const isUploadKindV2=(value:unknown):value is UploadKindV2=>value==='video'||isMediaKindV2(value);
const isVideoType=(value:unknown):boolean=>typeof value==='string'&&value.startsWith('video/');
const limits:Record<UploadKindV2,number>={audio:150*1024*1024,cover:15*1024*1024,stems:250*1024*1024,video:256*1024*1024};
const types:Record<UploadKindV2,Record<string,readonly string[]>>={
 audio:{'audio/mpeg':['mp3'],'audio/mp3':['mp3'],'audio/wav':['wav'],'audio/x-wav':['wav'],'audio/wave':['wav']},
 cover:{'image/jpeg':['jpg','jpeg'],'image/png':['png'],'image/webp':['webp']},
 stems:{'application/zip':['zip'],'application/x-zip-compressed':['zip']},
 video:{'video/mp4':['mp4'],'video/quicktime':['mov'],'video/webm':['webm']}
};
/** The private R2 bucket used for library media (null client when unconfigured). */
export const libraryStorageV2=():StorageV2=>r2Storage()??{s3:null,bucket:process.env.R2_BUCKET_NAME as string};
// Optional dependencies are for request-level regression tests; in production
// the exact same private R2 client and presigner are used as before.
export async function handleLibraryFiles(
 req:IncomingMessage,res:ServerResponse,pathname:string,
 pool:TransactionPoolV2,currentUser:CurrentUserV2,{
  storageFactory=libraryStorageV2,
  signUrl=getSignedUrl,desktopUser
 }:DependencyOverridesV2={}
):Promise<boolean>{
 if(!pathname.startsWith('/api/library/files'))return false;
 if(!['GET','POST'].includes(req.method||'')){send(res,405,{error:'Method not allowed'});return true;}
 // A personal API key (T163) or a 1CE Desktop session (T165) acts like the signed-in app;
 // any other token is a desktop upload token.
 const desktop=Boolean(req.headers.authorization)&&!apiKeyOfRequestV2(req)&&!desktopTokenOfRequestV2(req);
 const desktopRoute=req.method==='POST'&&/^\/api\/library\/files\/(init|beats|[1-9][0-9]*\/complete)$/.test(pathname);
 const user=desktop?(desktopRoute&&desktopUser?await desktopUser(req):null):await currentUser(req);
 if(!user){send(res,401,{error:'Not authenticated'});return true;}
 const {s3,bucket}=storageFactory(),cfg={bucket};
 if(!s3){send(res,503,{error:'Storage is not configured'});return true;}
 const segments=pathname.split('/').filter(Boolean);
 if(req.method==='POST'&&segments.length===4&&segments[3]==='beats'){
  const data=await readJsonObject(req,8192);if(!data){send(res,400,{error:'Invalid request'});return true;}
  const title=typeof data?.title==='string'?data.title.trim():'';
  if(!title||title.length>180||typeof data?.audioFileId!=='number'||!Number.isSafeInteger(data.audioFileId)||data.audioFileId<1){send(res,400,{error:'Invalid beat'});return true;}
  if(desktop&&data.coverFileId!=null){send(res,403,{error:'Desktop uploads cannot attach a cover'});return true;}
  const ids=[data.audioFileId,data.coverFileId,data.stemsFileId].filter(x=>x!=null);
  if(ids.some(x=>typeof x!=='number'||!Number.isSafeInteger(x)||x<1)){send(res,400,{error:'Invalid asset IDs'});return true;}
  // T167: trackType is optional ('beat' when absent). It sets the type of a new
  // item and must match a reused one; expectedTrackType is read the same way.
  // Only a song may name the beat it was made on and a featured artist.
  const requestedType=data.trackType??data.expectedTrackType;
  const trackType=requestedType==null?null:parseTrackType(requestedType);
  if(requestedType!=null&&!trackType||data.trackType!=null&&data.expectedTrackType!=null&&data.trackType!==data.expectedTrackType){
   send(res,400,{code:'invalid_track_type',error:'Invalid track type'});return true;
  }
  const baseBeatId=data.baseBeatId==null?null:typeof data.baseBeatId==='string'&&SONG_UUID.test(data.baseBeatId)?data.baseBeatId.toLowerCase():undefined;
  const artistName=data.artistName===undefined?null:cleanArtistName(data.artistName);
  if(baseBeatId===undefined||artistName===undefined){send(res,400,{code:'invalid_song_fields',error:'Invalid song details'});return true;}
  if(trackType!=='song'&&(baseBeatId||artistName)){send(res,400,{code:'invalid_song_fields',error:'Only a song with vocals can name its beat or artist'});return true;}
  // Take the same owner lock as Trash: a concurrent purge cannot retire a
  // verified media row between the READY check and linking a new beat.
  const db=await pool.connect();
  try{
   await db.query('BEGIN');
   await db.query('SELECT pg_advisory_xact_lock($1::bigint)',[user.id]);
   const q=await db.query("SELECT id,kind FROM library_files WHERE user_id=$1 AND status='ready' AND id=ANY($2::bigint[]) AND content_type NOT LIKE 'video/%'",[user.id,ids]);
   const valid=new Map(q.rows.map(x=>[Number(x.id),x.kind]));
   if(valid.get(data.audioFileId)!=='audio'||data.coverFileId!=null&&valid.get(data.coverFileId as number)!=='cover'||data.stemsFileId!=null&&valid.get(data.stemsFileId as number)!=='stems'){
    await db.query('ROLLBACK');send(res,400,{error:'Assets must be owned by you and ready'});return true;
   }
   const existing=desktop
    ?await db.query(`SELECT b.id,b.deleted_at,b.stems_file_id,b.track_type,EXISTS(
       SELECT 1 FROM v2_public_projects p WHERE p.user_id=b.user_id AND p.kind='beat' AND p.project_id=b.id
      ) AS published FROM library_beats b WHERE b.user_id=$1 AND b.audio_file_id=$2`,[user.id,data.audioFileId])
    :await db.query("SELECT id,deleted_at,track_type FROM library_beats WHERE user_id=$1 AND audio_file_id=$2",[user.id,data.audioFileId]);
   const beat=existing.rows[0];
   if(beat){
    await db.query('COMMIT');
    const actual=trackTypeOf(beat.track_type);
    if(beat.deleted_at){send(res,409,{error:'Beat is in Trash. Restore it first.'});return true;}
    // The reused item is never changed. A caller that sends stems without
    // asking for a song gets a 409 here, before any stems-attach follow-up.
    if(trackType?trackType!==actual:actual==='song'&&data.stemsFileId!=null){send(res,409,audioTrackTypeMismatch(actual,String(beat.id)));return true;}
    if(desktop&&beat.published){send(res,409,{error:'This audio already has a published beat'});return true;}
    if(desktop&&Number(beat.stems_file_id||0)!==Number(data.stemsFileId||0)){
     send(res,409,{error:'This audio already has a beat with different stems'});return true;
    }
    send(res,200,{id:beat.id,reused:true,trackType:actual});return true;
   }
   if(baseBeatId){
    const base=await checkBaseBeat(db,user.id,baseBeatId);
    if(base){await db.query('ROLLBACK');send(res,base.status,base.data);return true;}
   }
   const id=randomUUID(),type=trackType??'beat';
   await db.query("INSERT INTO library_beats(id,user_id,title,audio_file_id,cover_file_id,stems_file_id,track_type,base_beat_id,artist_name) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",[id,user.id,title,data.audioFileId,data.coverFileId||null,data.stemsFileId||null,type,baseBeatId,artistName]);
   await db.query('COMMIT');send(res,201,{id,trackType:type});return true;
  }catch(err){try{await db.query('ROLLBACK');}catch{}throw err;}
  finally{db.release();}
 }
 if(req.method==='POST'&&segments.length===4&&segments[3]==='packs'){
  const data=await readJsonObject(req,8192);if(!data){send(res,400,{error:'Invalid request'});return true;}
  const title=typeof data?.title==='string'?data.title.trim():'';
  const beatIds=data?.beatIds;
  const newBeatIds=data?.newBeatIds||[];
  const importId=data?.importId;
  const importing=typeof importId==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(importId);
  if(!title||title.length>180||!Array.isArray(beatIds)||(importId===undefined?beatIds.length<2:!importing||beatIds.length!==0||data?.coverFileId!=null)||beatIds.length>100||new Set(beatIds).size!==beatIds.length||beatIds.some(id=>typeof id!=='string'||!/^[a-f0-9-]{36}$/i.test(id))){send(res,400,{error:'Invalid pack'});return true;}
  if(!Array.isArray(newBeatIds)||new Set(newBeatIds).size!==newBeatIds.length||newBeatIds.some(id=>!beatIds.includes(id))){send(res,400,{error:'Invalid new beat IDs'});return true;}
  if(data?.coverFileId!=null&&(typeof data.coverFileId!=='number'||!Number.isSafeInteger(data.coverFileId)||data.coverFileId<1)){send(res,400,{error:'Invalid cover'});return true;}
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   await client.query('SELECT pg_advisory_xact_lock($1::bigint)',[user.id]);
   if(importing){
    const created=await client.query('INSERT INTO library_packs(id,user_id,title) VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING RETURNING id',[importId,user.id,title]);
    if(!created.rowCount){
     const existing=await client.query('SELECT id FROM library_packs WHERE id=$1 AND user_id=$2 AND title=$3 AND deleted_at IS NULL',[importId,user.id,title]);
     if(!existing.rowCount){await client.query('ROLLBACK');send(res,409,{error:'Unable to resume this pack'});return true;}
    }
    await client.query('COMMIT');send(res,created.rowCount?201:200,{id:importId});return true;
   }
   const owned=await client.query('SELECT id FROM library_beats WHERE user_id=$1 AND deleted_at IS NULL AND id=ANY($2::uuid[])',[user.id,beatIds]);
   if(owned.rowCount!==beatIds.length){await client.query('ROLLBACK');send(res,403,{error:'Beat not owned by you'});return true;}
   if(data?.coverFileId!=null){
    const cover=await client.query("SELECT id FROM library_files WHERE id=$1 AND user_id=$2 AND kind='cover' AND status='ready'",[data?.coverFileId,user.id]);
    if(!cover.rowCount){await client.query('ROLLBACK');send(res,403,{error:'Cover not owned by you'});return true;}
   }
   const id=randomUUID();
   await client.query('INSERT INTO library_packs(id,user_id,title,cover_file_id) VALUES($1,$2,$3,$4)',[id,user.id,title,data?.coverFileId||null]);
   for(let i=0;i<beatIds.length;i++)await client.query('INSERT INTO library_pack_beats(pack_id,beat_id,position) VALUES($1,$2,$3)',[id,beatIds[i],i]);
   if(newBeatIds.length)await client.query('UPDATE library_beats SET library_visible=FALSE WHERE user_id=$1 AND id=ANY($2::uuid[]) AND library_visible=TRUE',[user.id,newBeatIds]);
   await client.query('COMMIT');send(res,201,{id});return true;
  }catch(err){await client.query('ROLLBACK');throw err;}finally{client.release();}
 }
 // T203: keeps the WAV master next to the MP3 that plays. Repeating it is safe.
 if(req.method==='POST'&&segments.length===5&&segments[4]==='wav'&&validStoredFileId(segments[3])){
  const data=await readJsonObject(req,1024),audioFileId=Number(segments[3]),wavFileId=data?.wavFileId;
  if(typeof wavFileId!=='number'||!Number.isSafeInteger(wavFileId)||wavFileId<1||wavFileId===audioFileId){send(res,400,{error:'Specify the uploaded WAV'});return true;}
  const out=await attachWavV2(pool,user.id,audioFileId,wavFileId);
  send(res,out.status,out.data);return true;
 }
 // Streaming byte reads move as one unit; method/session/storage checks remain above.
 if(req.method==='GET'&&await handlePrivateLibraryStream(req,res,segments,pool,user.id,s3,cfg.bucket,send))return true;
 // Only metadata reads move; method/session/storage checks remain above.
 if(req.method==='GET'&&await handlePrivateLibraryMetadataRead(res,segments,pool,user.id,send))return true;
 if(req.method==='POST'&&segments.length===4&&segments[3]==='init'){
  const data=await readJsonObject(req,8192);if(!data){send(res,400,{error:'Invalid request'});return true;}
  const out=await initLibraryUploadV2({pool,s3,bucket:cfg.bucket,signUrl},user.id,data,{desktop,resume:desktop||Boolean(desktopTokenOfRequestV2(req))});
  send(res,out.status,out.data);return true;
 }
 if(req.method==='POST'&&segments.length===5&&segments[4]==='complete'&&/^\d+$/.test(segments[3])){
  const out=await completeLibraryUploadV2({pool,s3,bucket:cfg.bucket},user.id,segments[3],{desktop});
  send(res,out.status,out.data);return true;
 }
 send(res,404,{error:'Not found'});return true;
}

type UploadResultV2={status:number;data:Record<string,unknown>};
type UploadDepsV2={pool:TransactionPoolV2;s3:S3Client;bucket:string;signUrl?:typeof getSignedUrl};
/**
 * Per-owner budgets. The upload portal (T123) passes its own scopes so link
 * senders never use up the owner's own upload rate limits. allowReuse:false
 * (portal) never answers from the declared hash: no ready or pending row of
 * the owner is reused, every call reserves a new key and needs the bytes.
 * resume: the Desktop app sends an interrupted file again and gets the upload
 * it already started. The browser always starts a new one.
 */
type UploadOptionsV2={desktop?:boolean;resume?:boolean;initScope?:string;completeScope?:string;allowReuse?:boolean};
const uploadResult=(status:number,data:Record<string,unknown>):UploadResultV2=>({status,data});

const wavContentTypes=['audio/wav','audio/x-wav','audio/wave'];
/** Links an uploaded WAV to the current audio of one live beat of the owner. */
async function attachWavV2(pool:TransactionPoolV2,ownerId:number,audioFileId:number,wavFileId:number):Promise<UploadResultV2>{
 const db=await pool.connect();
 const refuse=async(status:number,data:Record<string,unknown>)=>{await db.query('ROLLBACK');return uploadResult(status,data);};
 try{
  await db.query('BEGIN');
  // Same owner lock as Trash and Trim: they retire a pair and its files together.
  await db.query('SELECT pg_advisory_xact_lock($1::bigint)',[ownerId]);
  const beat=(await db.query('SELECT b.id,b.deleted_at,a.content_type FROM library_beats b JOIN library_files a ON a.id=b.audio_file_id WHERE b.user_id=$1 AND b.audio_file_id=$2 ORDER BY b.deleted_at NULLS FIRST LIMIT 1',[ownerId,audioFileId])).rows[0];
  if(!beat)return await refuse(404,{error:'Beat not found'});
  if(beat.deleted_at)return await refuse(409,{error:'Beat is in Trash. Restore it first.'});
  if(wavContentTypes.includes(String(beat.content_type)))return await refuse(409,{error:'The audio of this beat is already a WAV'});
  const wav=await db.query("SELECT 1 FROM library_files WHERE id=$1 AND user_id=$2 AND kind='audio' AND status='ready' AND content_type=ANY($3::text[])",[wavFileId,ownerId,wavContentTypes]);
  if(!wav.rowCount)return await refuse(400,{error:'The WAV must be owned by you and ready'});
  const created=await db.query('INSERT INTO library_audio_wavs(audio_file_id,wav_file_id,user_id) VALUES($1,$2,$3) ON CONFLICT(audio_file_id) DO NOTHING RETURNING audio_file_id',[audioFileId,wavFileId,ownerId]);
  if(!created.rowCount){
   const existing=await db.query('SELECT 1 FROM library_audio_wavs WHERE audio_file_id=$1 AND wav_file_id=$2 AND user_id=$3',[audioFileId,wavFileId,ownerId]);
   if(!existing.rowCount)return await refuse(409,{error:'This beat already has a different WAV'});
  }
  await db.query('COMMIT');
  return uploadResult(200,{audioFileId,wavFileId,attached:Boolean(created.rowCount)});
 }catch(err){try{await db.query('ROLLBACK');}catch{}throw err;}
 finally{db.release();}
}

/**
 * Reserves a private staging key in the owner's account (owner quota) and
 * signs one PUT for it. Shared by owner uploads and the T123 upload portal.
 */
export async function initLibraryUploadV2({pool,s3,bucket,signUrl=getSignedUrl}:UploadDepsV2,ownerId:number,data:Record<string,unknown>|null,
 {desktop=false,resume=false,initScope='upload-init',allowReuse=true}:UploadOptionsV2={}):Promise<UploadResultV2>{
 const {kind:uploadKind,name,contentType,size,sha256}=data||{};
 const ext=typeof name==='string'?name.toLowerCase().split('.').pop()||'':'';
 if(!isUploadKindV2(uploadKind)||typeof name!=='string'||name.length>240||name.length<1||/[\\/\x00-\x1f]/.test(name)||
  typeof contentType!=='string'||!types[uploadKind]?.[contentType]?.includes(ext)||
  typeof size!=='number'||!Number.isSafeInteger(size)||size<=0||size>limits[uploadKind]||typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256)){
  return uploadResult(400,{error:'Unsupported file type or size'});
 }
 if(desktop&&uploadKind==='cover')return uploadResult(403,{error:'Desktop uploads cannot upload covers'});
 if(desktop&&uploadKind==='video')return uploadResult(403,{error:'Desktop uploads cannot upload videos'});
 const kind:MediaKindV2=uploadKind==='video'?'stems':uploadKind;
 // Serialize per-owner reservations across replicas. Only pending keys
 // receive signed PUT URLs; verified keys are never writable by clients.
 if(await rateLimitExceeded(pool,initScope,ownerId,uploadLimits.initPerHour,60)){
  return uploadResult(429,{error:'Upload rate limit reached'});
 }
 const db=await pool.connect();
 let inserted!:DbQueryResultV2,objectKey!:string;
 try{
  await db.query('BEGIN');
  await db.query('SELECT pg_advisory_xact_lock($1::bigint)',[ownerId]);
  const existing=allowReuse?await db.query("SELECT id FROM library_files WHERE user_id=$1 AND kind=$2 AND sha256=$3 AND status='ready' LIMIT 1",[ownerId,kind,sha256]):null;
  if(existing?.rows[0]){
   await db.query('COMMIT');return uploadResult(200,{id:existing.rows[0].id,reused:true});
  }
  const pending=resume&&allowReuse?await db.query(`SELECT id,object_key FROM library_files
   WHERE user_id=$1 AND kind=$2 AND sha256=$3 AND status='pending'
   AND content_type=$4 AND byte_size=$5 AND created_at>now()-interval '30 minutes'
   ORDER BY id LIMIT 1`,[ownerId,kind,sha256,contentType,size]):null;
  if(pending?.rows[0]){
   inserted=pending;
   objectKey=decodePendingUploadRow({...pending.rows[0],kind,sha256,content_type:contentType,byte_size:size,status:'pending'},ownerId).object_key;
  }else{
   const quota=await db.query(`SELECT
    count(*) FILTER (WHERE status='pending' AND created_at>now()-interval '30 minutes')::int AS pending_count,
    COALESCE(sum(byte_size) FILTER (WHERE status='ready' OR
      (status='pending' AND created_at>now()-interval '30 minutes')),0)::text AS reserved_bytes
    FROM library_files WHERE user_id=$1`,[ownerId]);
   const maxStoredBytes=await accountStorageQuota(db,ownerId);
   const count=Number(quota.rows[0]?.pending_count||0);
   const reserved=Number(quota.rows[0]?.reserved_bytes||0);
   if(count>=uploadLimits.maxPending||reserved+size>maxStoredBytes){
    await db.query('ROLLBACK');
    return uploadResult(429,{error:'Account upload quota reached'});
   }
   objectKey='staging/users/'+ownerId+'/assets/'+kind+'/'+randomUUID()+'.'+ext;
   inserted=await db.query("INSERT INTO library_files(user_id,kind,object_key,original_name,content_type,byte_size,status,sha256) VALUES($1,$2,$3,$4,$5,$6,'pending',$7) RETURNING id",[ownerId,kind,objectKey,name,contentType,size,sha256]);
  }
  await db.query('COMMIT');
 }catch(err){try{await db.query('ROLLBACK');}catch{}throw err;}
 finally{db.release();}
 try{
  const uploadUrl=await signUrl(s3,new PutObjectCommand({Bucket:bucket,Key:objectKey,ContentType:contentType,ContentLength:size}),{expiresIn:300});
  return uploadResult(200,{id:inserted.rows[0].id,uploadUrl,expiresIn:300});
 }catch(err){
  if(!resume)await pool.query("DELETE FROM library_files WHERE id=$1 AND user_id=$2 AND status='pending'",[inserted.rows[0].id,ownerId]);
  throw err;
 }
}

/**
 * Verifies a staged upload of the owner (size, type, magic bytes) and promotes
 * it to a never-signed final key. Shared by owner uploads and the T123 portal.
 */
export async function completeLibraryUploadV2({pool,s3,bucket}:UploadDepsV2,ownerId:number,id:string,
 {desktop=false,completeScope='upload-complete'}:UploadOptionsV2={}):Promise<UploadResultV2>{
 const send=(status:number,data:Record<string,unknown>)=>uploadResult(status,data);
 if(desktop&&!validStoredFileId(id))return send(404,{error:'File not found'});
 const q=await pool.query('SELECT id,kind,sha256,object_key,content_type,byte_size,status FROM library_files WHERE id=$1 AND user_id=$2',[id,ownerId]);
 const rawFile=q.rows[0];
 if(!rawFile)return send(404,{error:'File not found'});
 if(desktop&&(rawFile.kind!=='audio'&&rawFile.kind!=='stems'||isVideoType(rawFile.content_type)))return send(404,{error:'File not found'});
 if(rawFile.status==='ready'){
  if(!validStoredFileId(rawFile.id))throw Error('Invalid ready upload metadata');
  return send(200,{ok:true,id:rawFile.id});
 }
 if(rawFile.status!=='pending')return send(409,{error:'Invalid upload state'});
 // Corrupt staging metadata must not acquire a completion lease or reach R2.
 const file=decodePendingUploadRow(rawFile,ownerId);
 if(await rateLimitExceeded(pool,completeScope,ownerId,uploadLimits.completePerHour,60)){
  return send(429,{error:'Upload completion rate limit reached'});
 }
 const pending=await pool.query("SELECT created_at>now()-interval '30 minutes' AS valid FROM library_files WHERE id=$1 AND user_id=$2 AND status='pending'",[id,ownerId]);
 if(!pending.rows[0]?.valid)return send(410,{error:'Upload expired; start a new upload'});
 const leaseToken=await acquireCompletionLease(pool,id,ownerId);
 if(!leaseToken){
  // The first request still owns the finalization. Do not make redundant R2
  // HEAD, COPY or GET requests while it runs on another API replica.
  const current=await pool.query('SELECT status FROM library_files WHERE id=$1 AND user_id=$2',[id,ownerId]);
  if(current.rows[0]?.status==='ready')return send(200,{ok:true,id:file.id});
  return send(409,{error:'Upload finalization in progress; retry shortly'});
 }
 try{
 const stagingKey=file.object_key;
 const extension=stagingKey.split('.').pop();
 const finalKey='users/'+ownerId+'/assets/'+file.kind+'/verified/'+randomUUID()+'.'+extension;
 const deleteObject=async (key:string):Promise<void>=>{
  try{await s3.send(new DeleteObjectCommand({Bucket:bucket,Key:key}),{abortSignal:AbortSignal.timeout(15000)});}
  catch(err){console.error('R2 cleanup deferred',redactSensitiveLogText(String((err as {message?:string}|null)?.message||'')));}
 };
 const lostLease=async():Promise<UploadResultV2>=>{
  const current=await pool.query('SELECT status FROM library_files WHERE id=$1 AND user_id=$2',[id,ownerId]);
  if(current.rows[0]?.status==='ready')return send(200,{ok:true,id:file.id});
  return send(409,{error:'Upload finalization ownership changed; retry shortly'});
 };
 const rejectInvalid=async (error:string):Promise<UploadResultV2>=>{
  // A former owner may be resuming after its lease expired. Only the current
  // token may mark the row failed, and only then may staging be deleted.
  const failed=await failPendingWithLease(pool,{fileId:id,ownerId,token:leaseToken});
  if(!failed.rowCount)return lostLease();
  await deleteObject(stagingKey);
  return send(422,{error});
 };
 try{
  const head=await s3.send(new HeadObjectCommand({Bucket:bucket,Key:stagingKey}),{abortSignal:AbortSignal.timeout(15000)});
  if(Number(head.ContentLength)!==Number(file.byte_size)||head.ContentType!==file.content_type)
   return await rejectInvalid('Uploaded file metadata did not match');
  // Source-conditional copy must fail closed when HEAD lacks a usable ETag.
  if(typeof head.ETag!=='string'||!head.ETag.trim())
   throw new VerificationUnavailable('Storage ETag unavailable for conditional copy');
  // Source can change while a signed PUT remains live. Copy with server
  // credentials to a never-signed final key and verify FINAL bytes.
  await s3.send(new CopyObjectCommand({
   Bucket:bucket,Key:finalKey,CopySource:bucket+'/'+stagingKey,
   CopySourceIfMatch:head.ETag
  }),{abortSignal:AbortSignal.timeout(180000)});
  await verifyUploadedObject({s3,bucket,key:finalKey,file});
 }catch(err){
  const failure=err as {name?:string;$metadata?:{httpStatusCode?:number};code?:string}|null;
  await deleteObject(finalKey);
  if(err instanceof InvalidMedia)return await rejectInvalid(err.message);
  if(failure?.name==='NotFound'||failure?.$metadata?.httpStatusCode===404)return send(409,{error:'Upload not found in storage'});
  if(failure?.$metadata?.httpStatusCode===412)return send(409,{error:'Upload changed during verification; retry'});
  if(err instanceof VerificationUnavailable||failure?.name==='AbortError')return send(503,{error:'Storage verification unavailable; retry'});
  throw err;
 }
 try{
  const updated=await promoteReadyWithLease(pool,{
   fileId:id,ownerId,finalKey,token:leaseToken
  });
  if(!updated.rowCount){
   await deleteObject(finalKey);
   const current=await pool.query('SELECT id,status FROM library_files WHERE id=$1 AND user_id=$2',[id,ownerId]);
   if(current.rows[0]?.status==='ready')return send(200,{ok:true,id:file.id});
   return send(409,{error:'Upload state changed; retry'});
  }
 }catch(err){
  if((err as {code?:string}|null)?.code==='23505'){
   const existing=await pool.query("SELECT id FROM library_files WHERE user_id=$1 AND kind=$2 AND sha256=$3 AND status='ready'",[ownerId,file.kind,file.sha256]);
   if(existing.rows[0]){
    // The original lease may have expired while handling the 23505; never
    // delete a newer finalizer's pending DB row or its staging object.
    const discarded=await discardPendingWithLease(pool,{fileId:id,ownerId,token:leaseToken});
    await deleteObject(finalKey);
    if(!discarded.rowCount)return await lostLease();
    await deleteObject(stagingKey);
    return send(200,{ok:true,id:existing.rows[0].id,reused:true});
   }
  }
  // A committed DB write with a lost response must retain its final object.
  const current=await pool.query('SELECT object_key,status FROM library_files WHERE id=$1 AND user_id=$2',[id,ownerId]);
  if(current.rows[0]?.object_key!==finalKey)await deleteObject(finalKey);
  throw err;
 }
 // Staging can be recreated by a still-live PUT but cannot affect READY.
 await deleteObject(stagingKey);
 return send(200,{ok:true,id:file.id});
 }finally{
  await releaseCompletionLease(pool,id,leaseToken);
 }
}
