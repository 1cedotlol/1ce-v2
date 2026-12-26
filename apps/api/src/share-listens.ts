// T198: how long each visitor really listened, per track and visit, for the
// owner of the link. The player sends cumulative totals in small batches, so a
// repeated, late or lost request never counts twice. Nobody is identified by
// guessing: an account, the person the link was made for, or an anonymous visit.
import type {IncomingHttpHeaders,IncomingMessage} from 'node:http';
import type {ProjectKindV2,QueryableV2} from '../../../packages/shared/contracts.js';
import {rateLimitExceeded} from './api-rate-limits.js';
import {deleteOldShareContactsV2} from './share-download-access.js';

export const SHARE_VISIT_RETENTION_DAYS_V2=90;
const MAX_ITEMS=10,MAX_VISITS=100,MAX_SECONDS=36000,CLOCK_SLACK_SECONDS=60;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type ProjectRefV2={ownerId:number;kind:ProjectKindV2;projectId:string};
type ListenV2={playId:string;beatId:string;listened:number;heard:number;duration:number};
type DownloadV2={downloadId:string;beatId:string};
type ReplyV2={status:number;data:unknown};

// Link previews and crawlers. In-app browsers (Instagram, Facebook) are people.
// "Cubot" is a phone brand, not a robot.
const robotAgent=/(?<!cu)bot\b|crawl|spider|facebookexternalhit|facebot|meta-external|whatsapp\/|slack-imgproxy|skypeuripreview|vkshare|snap url preview|cardyb|mastodon|iframely|embedly|headlesschrome|lighthouse|^(?:curl|wget|python|go-http-client|node|axios|okhttp|java)\b/i;
export function isRobotRequestV2(headers:IncomingHttpHeaders):boolean{
 const purpose=String(headers['sec-purpose']??headers.purpose??headers['x-purpose']??'');
 return /prefetch|preview|prerender/i.test(purpose)||robotAgent.test(headers['user-agent']??'');
}
/** The visit of a request: `?v=`, a random id of one browser tab. */
export function visitIdOfV2(req:IncomingMessage):string|null{
 const value=new URL(req.url||'/','http://localhost').searchParams.get('v');
 return value&&uuid.test(value)?value.toLowerCase():null;
}
/** The person a new link is for. undefined = not a valid name. */
export function shareRecipientV2(value:unknown):string|null|undefined{
 if(value===undefined||value===null)return null;
 if(typeof value!=='string')return undefined;
 const name=value.replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim();
 return name&&[...name].length<=80?name:undefined;
}

const seconds=(value:unknown):number|null=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=MAX_SECONDS?Math.round(value):null;
const record=(value:unknown):Record<string,unknown>|null=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const id=(value:unknown):string|null=>typeof value==='string'&&uuid.test(value)?value.toLowerCase():null;
/** Null when any row is invalid or an id is repeated. */
function parseRows<T>(value:unknown,parse:(row:Record<string,unknown>)=>T|null,key:(row:T)=>string):T[]|null{
 if(value===undefined)return [];
 if(!Array.isArray(value)||value.length>MAX_ITEMS)return null;
 const rows:T[]=[];
 for(const raw of value){const item=record(raw),row=item&&parse(item);if(!row)return null;rows.push(row);}
 return new Set(rows.map(key)).size===rows.length?rows:null;
}
function parseListen(row:Record<string,unknown>):ListenV2|null{
 const playId=id(row.playId),beatId=id(row.beatId),listened=seconds(row.listened),heard=seconds(row.heard),duration=seconds(row.duration);
 return playId&&beatId&&listened!==null&&heard!==null&&duration!==null?{playId,beatId,listened,heard,duration}:null;
}
function parseProject(row:Record<string,unknown>):ProjectRefV2|null{
 const projectId=id(row.projectId),ownerId=row.ownerId;
 return typeof ownerId==='number'&&Number.isSafeInteger(ownerId)&&ownerId>0&&projectId&&(row.kind==='beat'||row.kind==='pack')?{ownerId,kind:row.kind,projectId}:null;
}

/** Which of these beats are live tracks of the project. */
async function liveTracks(db:QueryableV2,project:ProjectRefV2,beatIds:string[]):Promise<Set<string>>{
 const q=await db.query(`SELECT b.id FROM library_beats b WHERE b.id=ANY($1::uuid[]) AND b.user_id=$2 AND b.deleted_at IS NULL AND (
   ($3='beat' AND b.id=$4::uuid) OR
   ($3='pack' AND EXISTS(SELECT 1 FROM library_pack_beats pb JOIN library_packs p ON p.id=pb.pack_id AND p.user_id=$2 AND p.deleted_at IS NULL WHERE pb.pack_id=$4::uuid AND pb.beat_id=b.id)))`,
  [beatIds,project.ownerId,project.kind,project.projectId]);
 return new Set(q.rows.map(row=>String(row.id)));
}

type VisitV2={visitId:string;viewerId:number|null;tokenHash:string|null;newPlays:{scope:string;subject:string|number}};
/**
 * Stores the totals of a batch: one row per play. Listened time cannot grow
 * faster than the server's clock since the play was first seen.
 */
async function saveListens(db:QueryableV2,project:ProjectRefV2,visit:VisitV2,listens:ListenV2[]):Promise<number>{
 const played=listens.filter(item=>item.listened>=1);
 if(!played.length)return 0;
 const live=await liveTracks(db,project,played.map(item=>item.beatId));
 const items=played.filter(item=>live.has(item.beatId));
 if(!items.length)return 0;
 const known=await db.query(`UPDATE v2_share_events e SET
   listened=GREATEST(e.listened,LEAST(i.listened,EXTRACT(EPOCH FROM now()-e.created_at)::int+$6)),
   seconds=GREATEST(e.seconds,LEAST(i.heard,i.listened,EXTRACT(EPOCH FROM now()-e.created_at)::int+$6,CASE WHEN i.duration>0 THEN i.duration END)),
   duration=GREATEST(e.duration,i.duration),updated_at=now()
  FROM jsonb_to_recordset($1::jsonb) AS i("playId" uuid,"beatId" uuid,listened int,heard int,duration int)
  WHERE e.play_id=i."playId" AND e.beat_id=i."beatId" AND e.event='play' AND e.visit_id=$2 AND e.owner_id=$3 AND e.kind=$4 AND e.project_id=$5
  RETURNING e.play_id`,[JSON.stringify(items),visit.visitId,project.ownerId,project.kind,project.projectId,CLOCK_SLACK_SECONDS]);
 const seen=new Set(known.rows.map(row=>String(row.play_id)));
 const fresh:ListenV2[]=[];
 for(const item of items){
  if(seen.has(item.playId))continue;
  if(await rateLimitExceeded(db,visit.newPlays.scope,visit.newPlays.subject,1200,60))break;
  fresh.push(item);
 }
 if(!fresh.length)return seen.size;
 const added=await db.query(`INSERT INTO v2_share_events(owner_id,kind,project_id,viewer_id,event,beat_id,play_id,listened,seconds,duration,visit_id,token_hash,updated_at)
  SELECT $2,$3,$4,$5,'play',i."beatId",i."playId",LEAST(i.listened,$8),LEAST(i.heard,i.listened,$8,CASE WHEN i.duration>0 THEN i.duration END),i.duration,$6,$7,now()
  FROM jsonb_to_recordset($1::jsonb) AS i("playId" uuid,"beatId" uuid,listened int,heard int,duration int)
  ON CONFLICT (play_id) WHERE play_id IS NOT NULL DO NOTHING RETURNING play_id`,
  [JSON.stringify(fresh),project.ownerId,project.kind,project.projectId,visit.viewerId,visit.visitId,visit.tokenHash,CLOCK_SLACK_SECONDS]);
 return seen.size+added.rows.length;
}

const invalid:ReplyV2={status:400,data:{error:'Invalid listening report'}};
const busy:ReplyV2={status:429,data:{error:'Too many updates'}};
const done=(recorded:number):ReplyV2=>({status:200,data:{ok:true,recorded}});

/** POST /api/public/shared/:token/listens. The caller already checked the link. */
export async function recordLinkListensV2(db:QueryableV2,access:ProjectRefV2&{tokenHash:string},viewerId:number|null,robot:boolean,body:Record<string,unknown>|null):Promise<ReplyV2>{
 const visitId=id(body?.visitId),items=parseRows(body?.items,parseListen,item=>item.playId);
 if(!visitId||!items?.length)return invalid;
 if(robot||viewerId===access.ownerId)return done(0);
 if(await rateLimitExceeded(db,'share-listens',access.tokenHash,3000,60))return busy;
 return done(await saveListens(db,access,{visitId,viewerId,tokenHash:access.tokenHash,newPlays:{scope:'share-listens-new',subject:access.tokenHash}},items));
}

/** POST /api/activity/listens: a signed-in person in the app player. */
export async function recordAccountListensV2(db:QueryableV2,viewerId:number,body:Record<string,unknown>|null):Promise<ReplyV2>{
 const visitId=id(body?.visitId);
 const items=parseRows(body?.items,row=>{const project=parseProject(row),listen=parseListen(row);return project&&listen?{project,listen}:null;},row=>row.listen.playId);
 const downloads=parseRows(body?.downloads,row=>{
  const project=parseProject(row),beatId=id(row.beatId),downloadId=id(row.downloadId);
  return project&&beatId&&downloadId?{project,download:{beatId,downloadId} satisfies DownloadV2}:null;
 },row=>row.download.downloadId);
 if(!visitId||!items||!downloads||!items.length&&!downloads.length)return invalid;
 if(await rateLimitExceeded(db,'activity-listens',viewerId,600,60))return busy;
 const projects=new Map<string,{project:ProjectRefV2;listens:ListenV2[];downloads:DownloadV2[]}>();
 const group=(project:ProjectRefV2)=>{
  const key=project.ownerId+':'+project.kind+':'+project.projectId,found=projects.get(key)??{project,listens:[],downloads:[]};
  projects.set(key,found);return found;
 };
 for(const item of items)group(item.project).listens.push(item.listen);
 for(const item of downloads)group(item.project).downloads.push(item.download);
 let recorded=0;
 for(const {project,listens,downloads:files} of projects.values()){
  if(project.ownerId===viewerId)continue;
  // Only what the person got from the owner: a link they opened, or an @username invite.
  const grants=await db.query(`SELECT token_hash FROM v2_project_access WHERE owner_id=$1 AND viewer_id=$2 AND kind=$3 AND project_id=$4
   UNION ALL SELECT NULL FROM v2_project_collaborators WHERE owner_id=$1 AND user_id=$2 AND kind=$3 AND project_id=$4`,[project.ownerId,viewerId,project.kind,project.projectId]);
  if(!grants.rows.length)continue;
  const link=grants.rows.find(row=>typeof row.token_hash==='string')?.token_hash;
  const tokenHash=typeof link==='string'?link:null;
  recorded+=await saveListens(db,project,{visitId,viewerId,tokenHash,newPlays:{scope:'activity-listens-new',subject:viewerId}},listens);
  if(!files.length)continue;
  const live=await liveTracks(db,project,files.map(file=>file.beatId));
  for(const file of files){
   if(!live.has(file.beatId))continue;
   const added=await db.query(`INSERT INTO v2_share_events(owner_id,kind,project_id,viewer_id,event,beat_id,play_id,visit_id,token_hash)
    VALUES($1,$2,$3,$4,'download',$5,$6,$7,$8) ON CONFLICT (play_id) WHERE play_id IS NOT NULL DO NOTHING RETURNING id`,
    [project.ownerId,project.kind,project.projectId,viewerId,file.beatId,file.downloadId,visitId,tokenHash]);
   recorded+=added.rows.length;
  }
 }
 return done(recorded);
}

const recentVisits=`e.owner_id=$1 AND e.kind=$2 AND e.project_id=$3 AND e.visit_id IS NOT NULL
  AND e.created_at>now()-interval '${SHARE_VISIT_RETENTION_DAYS_V2} days' AND e.viewer_id IS DISTINCT FROM $1`;
const number=(value:unknown):number=>Number(value??0);
const text=(value:unknown):string|null=>value==null?null:String(value);
/** Share of the track that was heard; the last 2 s are the player's rounding. */
export function heardPercentV2(heard:number,duration:number):number|null{
 if(duration<1)return null;
 return heard>=duration-(duration>20?2:0)?100:Math.floor(heard/duration*100);
}
/** GET /api/sharing/:kind/:id/listens. The caller already checked the owner. */
export async function readShareListensV2(db:QueryableV2,project:ProjectRefV2):Promise<unknown>{
 const args=[project.ownerId,project.kind,project.projectId];
 const [totals,visits]=[
  await db.query(`SELECT e.beat_id,b.title,count(DISTINCT e.visit_id)::int AS visits,count(*) FILTER (WHERE e.event='play')::int AS plays,
    COALESCE(sum(e.listened),0)::int AS listened,count(*) FILTER (WHERE e.event='download')::int AS downloads
   FROM v2_share_events e LEFT JOIN library_beats b ON b.id=e.beat_id AND b.user_id=e.owner_id
   WHERE ${recentVisits} AND e.event IN ('play','download') AND e.beat_id IS NOT NULL
   GROUP BY e.beat_id,b.title ORDER BY listened DESC,plays DESC,e.beat_id`,args),
  await db.query(`SELECT v.*,u.username,u.name,(u.avatar_key IS NOT NULL) AS has_avatar,l.recipient,c.name AS contact_name,c.email AS contact_email FROM (
    SELECT e.visit_id,e.viewer_id,e.token_hash,min(e.created_at) AS started_at,max(COALESCE(e.updated_at,e.created_at)) AS last_at,bool_or(e.event='open') AS opened,max(e.contact_id) AS contact_id
    FROM v2_share_events e WHERE ${recentVisits} AND e.event IN ('open','play','download')
    GROUP BY e.visit_id,e.viewer_id,e.token_hash ORDER BY last_at DESC,e.visit_id LIMIT ${MAX_VISITS+1}) v
   LEFT JOIN account_users u ON u.id=v.viewer_id
   LEFT JOIN v2_project_share_links l ON l.token_hash=v.token_hash AND l.owner_id=$1
   LEFT JOIN v2_share_contacts c ON c.id=v.contact_id AND c.owner_id=$1
   ORDER BY v.last_at DESC,v.visit_id`,args)
 ];
 const shown=visits.rows.slice(0,MAX_VISITS);
 const heard=shown.length?await db.query(`SELECT e.visit_id,e.viewer_id,e.token_hash,e.beat_id,b.title,
   count(*) FILTER (WHERE e.event='play')::int AS plays,COALESCE(sum(e.listened),0)::int AS listened,
   COALESCE(max(e.seconds) FILTER (WHERE e.event='play'),0)::int AS heard,COALESCE(max(e.duration),0)::int AS duration,
   COALESCE(sum(e.listened-e.seconds),0)::int AS again,count(*) FILTER (WHERE e.event='download')::int AS downloads,
   max(COALESCE(e.updated_at,e.created_at)) AS last_at
  FROM v2_share_events e LEFT JOIN library_beats b ON b.id=e.beat_id AND b.user_id=e.owner_id
  WHERE ${recentVisits} AND e.visit_id=ANY($4::uuid[]) AND e.event IN ('play','download') AND e.beat_id IS NOT NULL
  GROUP BY e.visit_id,e.viewer_id,e.token_hash,e.beat_id,b.title ORDER BY min(e.id)`,[...args,shown.map(row=>row.visit_id)]):{rows:[]};
 // One tab that signed in half way is two entries: the anonymous part stays anonymous.
 const key=(row:Record<string,unknown>)=>[row.visit_id,row.viewer_id??0,typeof row.token_hash==='string'?row.token_hash.slice(0,12):0].join('.');
 const tracks=new Map<string,unknown[]>();
 for(const row of heard.rows){
  const list=tracks.get(key(row))??[];tracks.set(key(row),list);
  const plays=number(row.plays);
  list.push({beatId:String(row.beat_id),title:text(row.title),plays,listenedSeconds:number(row.listened),heardSeconds:number(row.heard),
   durationSeconds:number(row.duration)||null,percent:plays?heardPercentV2(number(row.heard),number(row.duration)):null,
   repeated:plays>=2||number(row.again)>=10,downloads:number(row.downloads),lastAt:row.last_at});
 }
 return {
  retentionDays:SHARE_VISIT_RETENTION_DAYS_V2,truncated:visits.rows.length>MAX_VISITS,
  tracks:totals.rows.map(row=>({beatId:String(row.beat_id),title:text(row.title),visits:number(row.visits),plays:number(row.plays),listenedSeconds:number(row.listened),downloads:number(row.downloads)})),
  visits:shown.map(row=>({
   id:key(row),
   visitor:row.viewer_id!=null?{type:'profile',userId:number(row.viewer_id),username:text(row.username),name:text(row.name),hasAvatar:row.has_avatar===true}
    :row.recipient?{type:'recipient',name:String(row.recipient)}:{type:'anonymous'},
   link:row.token_hash?{recipient:text(row.recipient)}:null,
   // T200: what the visitor typed before a download. Never proof of who it was.
   contact:row.contact_name==null?null:{id:String(row.contact_id),name:String(row.contact_name),email:String(row.contact_email)},
   startedAt:row.started_at,lastAt:row.last_at,opened:row.opened===true,tracks:tracks.get(key(row))??[]
  }))
 };
}

/** Retention: an old visit loses its account, visit id and typed name; the event stays as a count. */
export async function anonymizeOldVisitsV2(db:QueryableV2,batchSize=2000):Promise<number>{
 let total=0;
 for(;;){
  const q=await db.query(`UPDATE v2_share_events SET viewer_id=NULL,visit_id=NULL,contact_id=NULL WHERE id IN (
   SELECT id FROM v2_share_events WHERE (visit_id IS NOT NULL OR contact_id IS NOT NULL) AND created_at<now()-$1::int*interval '1 day' ORDER BY created_at LIMIT $2)`,[SHARE_VISIT_RETENTION_DAYS_V2,batchSize]);
  const changed=Number(q.rowCount||0);total+=changed;
  if(changed<batchSize)return total;
 }
}
/** Runs the retention at start and once a day; returns the stop function. */
export function startShareRetentionV2(db:QueryableV2):()=>void{
 const run=()=>{
  void anonymizeOldVisitsV2(db).catch(()=>console.error('v2 share visit retention failed'));
  void deleteOldShareContactsV2(db).catch(()=>console.error('v2 share contact retention failed'));
 };
 run();
 const timer=setInterval(run,24*60*60_000);timer.unref();
 return()=>clearInterval(timer);
}
