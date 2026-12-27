import {tiktokConnectionStatus,type TikTokConfig} from './tiktok-connection.js';
import {parseTikTokDraftConsent,deliveryEndpoint} from './tiktok-draft-upload.js';
import {createHash} from 'node:crypto';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {parsePublicationDraft,publicationRequestHash} from './publication-queue.js';
import {PublishingError} from './youtube-connection.js';
import {rateLimitExceeded} from './api-rate-limits.js';
import {isSongAudio} from './song-tracks.js';
import {maxPublicationVideoBytes,videoFileSql} from './publication-video.js';
export type PublishingPool=QueryableV2&{connect():Promise<QueryableV2&{release():void}>};
/**
 * T211: the id of the user's own video when the request publishes one, else null.
 * Only the video's own sound is offered; replacing it is refused.
 */
function parsePublicationVideo(raw:Record<string,unknown>,targets:readonly {platform:string}[]):number|null{
 if(raw.videoFileId==null&&raw.videoAudio==null)return null;
 if(!Number.isSafeInteger(raw.videoFileId)||Number(raw.videoFileId)<1)throw new PublishingError('video_required');
 if(raw.videoAudio!=='original')throw new PublishingError('video_audio_replace_unavailable');
 if(raw.audioFileId!=null||raw.coverFileId!=null)throw new PublishingError('video_with_separate_media');
 // Both formats would send the same file to the same channel twice.
 if(targets.filter(t=>t.platform==='youtube').length>1)throw new PublishingError('choose_one_youtube_format');
 return Number(raw.videoFileId);
}
export function parsePublicationInput(input:unknown){
 let draft:ReturnType<typeof parsePublicationDraft>;
 try{draft=parsePublicationDraft(input)}catch{throw new PublishingError('invalid_publication_request');}
 const raw=input as Record<string,unknown>;
 const hasInstagram=draft.targets.some(t=>t.platform==='instagram');
 const hasTikTok=draft.targets.some(t=>t.platform==='tiktok');
 const tiktok=hasTikTok?parseTikTokDraftConsent(raw.tiktok):null;
 if(draft.targets.some(t=>!['youtube','instagram','tiktok'].includes(t.platform))||draft.targets.length>4)
  throw new PublishingError('destination_not_available');
 if(hasInstagram&&raw.instagramPublicConsent!==true)throw new PublishingError('instagram_public_consent_required');
 if(/[<>]/.test(draft.title))throw new PublishingError('invalid_youtube_title');
 const videoFileId=parsePublicationVideo(raw,draft.targets);
 if(videoFileId===null)for(const field of ['audioFileId','coverFileId'])if(!Number.isSafeInteger(raw[field])||Number(raw[field])<1)throw new PublishingError('audio_and_cover_required');
 if(!['private','unlisted','public'].includes(String(raw.privacy)))throw new PublishingError('invalid_privacy');
 // A video job keeps the same id in both columns: that is how the workers know it.
 const media={audioFileId:videoFileId??Number(raw.audioFileId),coverFileId:videoFileId??Number(raw.coverFileId),privacy:String(raw.privacy)};
 const fingerprint=createHash('sha256').update(publicationRequestHash(draft)+JSON.stringify(media)+(videoFileId===null?'':':original-video-v1')+
  (hasInstagram?':instagram-public-confirmed-v1':'')+(tiktok?JSON.stringify(tiktok):'')).digest('hex');
 return {draft,...media,videoFileId,hasInstagram,tiktok,fingerprint};
}
export async function enqueuePublication(pool:PublishingPool,owner:number,input:unknown,tiktokConfig?:TikTokConfig):Promise<{id:string;state:string}>{
 const data=parsePublicationInput(input);
 const existingJob=async(db:QueryableV2)=>{
  const row=(await db.query('SELECT id,state,request_hash FROM v2_publication_jobs WHERE user_id=$1 AND request_id=$2::uuid',[owner,data.draft.requestId])).rows[0];
  if(!row)return null;
  if(row.request_hash!==data.fingerprint)throw new PublishingError('request_id_conflict',409);
  return {id:String(row.id),state:String(row.state)};
 };
 const db=await pool.connect();
 try{
  await db.query('BEGIN');await db.query('SELECT pg_advisory_xact_lock($1::bigint)',[owner]);
  const existing=await existingJob(db);
  if(existing){await db.query('COMMIT');return existing;}
  if(data.tiktok){
   if(!deliveryEndpoint()||!tiktokConfig)throw new PublishingError('tiktok_draft_upload_disabled',503);
   const connection=await tiktokConnectionStatus(db,owner,tiktokConfig);
   if(!connection.connected)throw new PublishingError('tiktok_reconnect_required',409);
   if(connection.connectionId!==data.tiktok.connectionId)throw new PublishingError('tiktok_connection_changed',409);
  }
  const requiresYouTube=data.draft.targets.some(t=>t.platform==='youtube');
  if(data.hasInstagram&&(await db.query(`SELECT 1 FROM v2_instagram_data_deletions
   WHERE completed_at IS NULL AND $1=ANY(owners) LIMIT 1`,[owner])).rowCount)
   throw new PublishingError('instagram_data_deletion_pending',409);
  const youtube=requiresYouTube
   ?(await db.query('SELECT user_id,generation FROM v2_youtube_connections WHERE user_id=$1 FOR SHARE',[owner])).rows[0]
   :null;
  if(requiresYouTube&&!youtube)throw new PublishingError('youtube_reconnect_required',409);
  if(data.hasInstagram&&process.env.INSTAGRAM_REELS_ENABLED!=='true')
   throw new PublishingError('instagram_reels_not_enabled',503);
  const instagram=data.hasInstagram
   ?(await db.query(`SELECT user_id,generation FROM v2_instagram_connections
      WHERE user_id=$1 AND expires_at>clock_timestamp()+interval '30 minutes' FOR SHARE`,[owner])).rows[0]
   :null;
  if(data.hasInstagram&&!instagram)throw new PublishingError('instagram_reconnect_required',409);
  const pending=await db.query("SELECT count(*)::int AS total FROM v2_publication_jobs WHERE user_id=$1 AND state IN ('ready','running')",[owner]);
  if(Number(pending.rows[0]?.total)>=10)throw new PublishingError('publication_queue_full',429);
  if(data.videoFileId!==null){
   const video=(await db.query(`SELECT byte_size FROM library_files WHERE user_id=$1 AND id=$2 AND status='ready'
    AND ${videoFileSql} FOR KEY SHARE`,[owner,data.videoFileId])).rows[0];
   if(!video||Number(video.byte_size)>maxPublicationVideoBytes)throw new PublishingError('owned_ready_media_required',404);
  }else{
   const assets=await db.query(`SELECT id,kind,byte_size FROM library_files WHERE user_id=$1 AND status='ready'
    AND ((id=$2 AND kind='audio') OR (id=$3 AND kind='cover')) FOR KEY SHARE`,[owner,data.audioFileId,data.coverFileId]);
   const audio=assets.rows.find(r=>String(r.id)===String(data.audioFileId)&&r.kind==='audio');
   const cover=assets.rows.find(r=>String(r.id)===String(data.coverFileId)&&r.kind==='cover');
   if(!audio||!cover||Number(audio.byte_size)>150*1024*1024||Number(cover.byte_size)>15*1024*1024)throw new PublishingError('owned_ready_media_required',404);
   // T167: songs with vocals are share-link only in v1.
   if(await isSongAudio(db,owner,data.audioFileId))throw new PublishingError('song_publish_unavailable',409);
  }
  if(await rateLimitExceeded(db,'publication-enqueue',owner,30,60))throw new PublishingError('publication_hourly_limit',429);
  const job=(await db.query(`INSERT INTO v2_publication_jobs
   (user_id,request_id,request_hash,title,description,hashtags,state,audio_file_id,cover_file_id,
    privacy,youtube_generation,instagram_generation,instagram_public_confirmed,tiktok_preferences)
   VALUES($1,$2::uuid,$3,$4,$5,$6,'ready',$7,$8,$9,$10::uuid,$11::uuid,$12,$13::jsonb) RETURNING id`,
  [owner,data.draft.requestId,data.fingerprint,data.draft.title,data.draft.description,data.draft.hashtags,
   data.audioFileId,data.coverFileId,data.privacy,youtube?.generation||null,instagram?.generation||null,data.hasInstagram,data.tiktok?JSON.stringify(data.tiktok):null])).rows[0];
  for(const target of data.draft.targets)await db.query(`INSERT INTO v2_publication_targets(job_id,platform,variant,state)
   VALUES($1::uuid,$2,$3,'queued')`,[job.id,target.platform,target.variant]);
  await db.query('COMMIT');return {id:String(job.id),state:'queued'};
 }catch(error){try{await db.query('ROLLBACK')}catch{}throw error;}finally{db.release();}
}
export async function listPublications(db:QueryableV2,owner:number){
 const rows=(await db.query(`SELECT j.id,j.request_id,j.title,j.state AS job_state,t.id AS target_id,t.platform,t.variant,t.state,COALESCE(t.remote_id,cp.publish_id) AS remote_id,t.last_error_code
  FROM (SELECT * FROM v2_publication_jobs WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 30) j
  JOIN v2_publication_targets t ON t.job_id=j.id LEFT JOIN v2_tiktok_checkpoints cp ON cp.target_id=t.id ORDER BY j.created_at DESC,j.id,t.id`,[owner])).rows;
 const jobs=new Map<string,{id:string;requestId:string;title:string;state:string;targets:Array<{id:string;platform:string;variant:string;state:string;remoteId:string|null;errorCode:string|null}>}>();
 for(const row of rows){
  const id=String(row.id);let job=jobs.get(id);
  if(!job){job={id,requestId:String(row.request_id),title:String(row.title),state:String(row.job_state),targets:[]};jobs.set(id,job);}
  job.targets.push({id:String(row.target_id),platform:String(row.platform),variant:String(row.variant),state:String(row.state),
   remoteId:typeof row.remote_id==='string'?row.remote_id:null,errorCode:typeof row.last_error_code==='string'?row.last_error_code:null});
 }
 for(const job of jobs.values()){
  const states=job.targets.map(t=>t.state);
  job.state=states.every(s=>s==='succeeded')?'succeeded':states.includes('running')?'running':states.includes('needs_review')?'needs_review':
   states.some(s=>['queued','retryable'].includes(s))?'queued':states.includes('failed')?'failed':job.state;
 }
 return [...jobs.values()];
}
export async function retryPublication(db:QueryableV2,owner:number,targetId:string):Promise<boolean>{
 // Ambiguous/completed targets can never be blindly published again.
 const result=await db.query(`WITH changed AS (UPDATE v2_publication_targets t SET state='retryable',next_attempt_at=clock_timestamp(),last_error_code=NULL
  FROM v2_publication_jobs j WHERE j.id=t.job_id AND j.user_id=$1 AND t.id=$2::bigint
   AND t.state IN ('failed','retryable') AND t.attempts<30 AND t.remote_id IS NULL
   AND ((t.platform='youtube' AND EXISTS
     (SELECT 1 FROM v2_youtube_connections c WHERE c.user_id=j.user_id AND c.generation=j.youtube_generation))
    OR (t.platform='tiktok' AND $4::boolean AND EXISTS
     (SELECT 1 FROM v2_tiktok_connections c WHERE c.user_id=j.user_id
      AND j.tiktok_preferences=jsonb_build_object('connectionId',c.generation::text,'consent',true)
      AND 'video.upload'=ANY(regexp_split_to_array(trim(c.scope),'[[:space:]]*,[[:space:]]*')) AND c.refresh_expires_at>clock_timestamp())
     AND NOT EXISTS (SELECT 1 FROM v2_tiktok_checkpoints cp WHERE cp.target_id=t.id))
    OR (t.platform='instagram' AND $3::boolean=true AND j.instagram_public_confirmed=true
     AND EXISTS (SELECT 1 FROM v2_instagram_connections c WHERE c.user_id=j.user_id
       AND c.generation=j.instagram_generation AND c.expires_at>clock_timestamp()+interval '30 minutes')
     AND NOT EXISTS (SELECT 1 FROM v2_instagram_checkpoints cp
       WHERE cp.target_id=t.id AND cp.publish_started_at IS NOT NULL)))
   AND j.audio_file_id IS NOT NULL AND j.cover_file_id IS NOT NULL RETURNING t.id,t.job_id)
  UPDATE v2_publication_jobs j SET state='ready',updated_at=clock_timestamp() FROM changed c
   WHERE j.id=c.job_id RETURNING c.id`,[owner,targetId,process.env.INSTAGRAM_REELS_ENABLED==='true',!!deliveryEndpoint()]);
 return result.rowCount===1;
}
