// T121 share controls for packs and beats. Every rule is enforced here, on the
// server: a disabled link, a missing password unlock or a listen-only track
// never reaches R2, whatever the web page shows.
// Owner routes:   /api/sharing/:kind/:id[...]      (session, owner only)
//                 POST /api/sharing/links/opens    (session or 1CE Desktop: opens, plays, downloads per link)
// Viewer routes:  /api/notifications, /api/activity/*  (session)
//                 GET /api/sharing/:kind/:id/listens  (owner: who listened, share-listens.ts)
//                 GET|DELETE /api/sharing/:kind/:id/contacts[/:id]  (owner: who left a name, share-download-access.ts)
// Link routes:    /api/public/shared/:token/(unlock|download|contact|play|listens|comments)
//                 GET /api/public/shared/:token/download: the whole project in one MP3 or ZIP (T205, https://1ce.lol/d/:token)
import {randomBytes,createHash,scrypt as scryptCallback,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {S3Client,GetObjectCommand} from '@aws-sdk/client-s3';
import type {ProjectKindV2,QueryableV2} from '../../../packages/shared/contracts.js';
import {betaRequestNotificationsV2} from './beta-invites.js';
import {rateLimitExceeded} from './api-rate-limits.js';
import {resolveAuthorizedMediaFile} from './project-media.js';
import {isR2ReadableBody} from './r2-body.js';
import {sendJson as send,readJsonObject} from './http.js';
import {r2Storage} from './storage.js';
import {publicMp3,sendMp3Unavailable} from './public-audio.js';
import {authorizeShareDownloadV2,createShareContactV2,deleteShareContactsV2,downloadAccessOptionsV2,isDownloadAccessV2,readShareContactsV2,type DownloadAccessV2} from './share-download-access.js';
import {portalClientIpV2} from './upload-portal.js';
import {exactBytesV2,zipSizeV2,zipStreamV2,type ZipFileV2} from './share-zip.js';
import {isRobotRequestV2,readShareListensV2,recordAccountListensV2,recordLinkListensV2,visitIdOfV2} from './share-listens.js';

type TxClientV2=QueryableV2&{release():void};
type TxPoolV2=QueryableV2&{connect():Promise<TxClientV2>};
type AccountV2={id:number;email?:string|null};
type CurrentUserV2=(req:IncomingMessage)=>Promise<AccountV2|null>;
type ResultV2={status:number;data:unknown};
export type DownloadModeV2='all'|'none'|'custom';
export type ShareSettingsV2={active:boolean;passwordHash:string|null;passwordVersion:number;downloads:DownloadModeV2;downloadAccess:DownloadAccessV2;comments:boolean;notify:boolean};
export type ShareAccessV2={tokenHash:string;ownerId:number;kind:ProjectKindV2;projectId:string;settings:ShareSettingsV2};
export type ShareResolutionV2={status:'ok';access:ShareAccessV2}|{status:'missing'}|{status:'locked'};
type StorageFactoryV2=()=>{s3:Pick<S3Client,'send'>;bucket:string}|null;

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const shareToken=/^[A-Za-z0-9_-]{43}$/;
const unlockKey=/^[A-Za-z0-9_-]{43}$/;
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
const result=(status:number,data:unknown):ResultV2=>({status,data});
const scrypt=promisify(scryptCallback) as (password:string,salt:Buffer,size:number,options:{N:number;r:number;p:number})=>Promise<Buffer>;
export const defaultShareSettingsV2:ShareSettingsV2=Object.freeze({active:true,passwordHash:null,passwordVersion:0,downloads:'all',downloadAccess:'free',comments:true,notify:true});
const UNLOCK_DAYS=7;

export async function hashSharePasswordV2(password:string):Promise<string>{
 const salt=randomBytes(16);
 const derived=await scrypt(password,salt,64,{N:16384,r:8,p:1});
 return 'scrypt$'+salt.toString('hex')+'$'+derived.toString('hex');
}
export async function verifySharePasswordV2(password:string,stored:string|null):Promise<boolean>{
 const parts=(stored||'').split('$');
 if(parts.length!==3||parts[0]!=='scrypt'||!/^[a-f0-9]{32}$/.test(parts[1])||!/^[a-f0-9]{128}$/.test(parts[2]))return false;
 const expected=Buffer.from(parts[2],'hex');
 const derived=await scrypt(password,Buffer.from(parts[1],'hex'),expected.length,{N:16384,r:8,p:1});
 return timingSafeEqual(derived,expected);
}

function decodeSettings(row:Record<string,unknown>|undefined):ShareSettingsV2{
 if(!row)return {...defaultShareSettingsV2};
 const downloads=row.downloads==='none'||row.downloads==='custom'?row.downloads:'all';
 return {
  active:row.link_active!==false,
  passwordHash:typeof row.password_hash==='string'&&row.password_hash?row.password_hash:null,
  passwordVersion:Number.isSafeInteger(Number(row.password_version))?Number(row.password_version):0,
  downloads,downloadAccess:isDownloadAccessV2(row.download_access)?row.download_access:'free',
  comments:row.comments_enabled!==false,notify:row.notify!==false
 };
}
export async function readShareSettingsV2(db:QueryableV2,owner:number,kind:ProjectKindV2,projectId:string):Promise<ShareSettingsV2>{
 const q=await db.query('SELECT link_active,password_hash,password_version,downloads,download_access,comments_enabled,notify FROM v2_project_share_settings WHERE owner_id=$1 AND kind=$2 AND project_id=$3',[owner,kind,projectId]);
 return decodeSettings(q.rows[0]);
}

/**
 * The single gate for link visitors: the token row must exist, the project's
 * link must be active, and a password-protected link needs a live unlock key
 * bound to the current password version.
 */
export async function resolveShareTokenV2(db:QueryableV2,token:string,key?:string|null):Promise<ShareResolutionV2>{
 if(!shareToken.test(token))return {status:'missing'};
 const tokenHash=sha(token);
 const link=(await db.query('SELECT owner_id,kind,project_id FROM v2_project_share_links WHERE token_hash=$1',[tokenHash])).rows[0];
 if(!link||(link.kind!=='beat'&&link.kind!=='pack')||typeof link.project_id!=='string')return {status:'missing'};
 const ownerId=Number(link.owner_id);
 if(!Number.isSafeInteger(ownerId)||ownerId<1)return {status:'missing'};
 const settings=await readShareSettingsV2(db,ownerId,link.kind,link.project_id);
 if(!settings.active)return {status:'missing'};
 if(settings.passwordHash){
  if(typeof key!=='string'||!unlockKey.test(key))return {status:'locked'};
  const unlocked=await db.query('SELECT 1 FROM v2_share_unlocks WHERE key_hash=$1 AND token_hash=$2 AND password_version=$3 AND expires_at>now()',[sha(key),tokenHash,settings.passwordVersion]);
  if(!unlocked.rowCount)return {status:'locked'};
 }
 return {status:'ok',access:{tokenHash,ownerId,kind:link.kind,projectId:link.project_id,settings}};
}

/** Track IDs of the shared project (the beat itself, or the pack's live members). */
async function sharedTrackIds(db:QueryableV2,access:Pick<ShareAccessV2,'ownerId'|'kind'|'projectId'>):Promise<string[]>{
 if(access.kind==='beat')return [access.projectId];
 const q=await db.query(`SELECT b.id FROM library_pack_beats pb JOIN library_beats b ON b.id=pb.beat_id AND b.user_id=$2 AND b.deleted_at IS NULL
  WHERE pb.pack_id=$1 ORDER BY pb.position`,[access.projectId,access.ownerId]);
 return q.rows.map(row=>String(row.id));
}
/** Which tracks a link visitor may download, per the owner's settings. */
export async function downloadableTracksV2(db:QueryableV2,access:Pick<ShareAccessV2,'ownerId'|'kind'|'projectId'|'settings'>,trackIds:readonly string[]):Promise<Record<string,boolean>>{
 const allowed:Record<string,boolean>={};
 if(access.settings.downloads!=='custom'){for(const id of trackIds)allowed[id]=access.settings.downloads==='all';return allowed;}
 const custom=new Map<string,boolean>();
 if(access.kind==='pack'){
  const q=await db.query('SELECT beat_id,allowed FROM v2_project_share_track_downloads WHERE owner_id=$1 AND pack_id=$2',[access.ownerId,access.projectId]);
  for(const row of q.rows)custom.set(String(row.beat_id),row.allowed===true);
 }
 for(const id of trackIds)allowed[id]=custom.get(id)??true;
 return allowed;
}

async function recordEvent(db:QueryableV2,event:{ownerId:number;kind:ProjectKindV2;projectId:string;viewerId:number|null;event:'open'|'play'|'download'|'comment';beatId?:string|null;tokenHash?:string|null;visitId?:string|null;contactId?:string|null}){
 if(event.viewerId===event.ownerId)return;
 const values=[event.ownerId,event.kind,event.projectId,event.viewerId,event.event,event.beatId??null,event.tokenHash??null,event.visitId??null];
 // T200: a download with a contact also counts on that contact. One deleted a moment ago leaves the event without a name.
 if(event.contactId)await db.query(`WITH contact AS (UPDATE v2_share_contacts SET downloads=downloads+1,last_download_at=now() WHERE id=$9::bigint AND owner_id=$1::integer RETURNING id)
  INSERT INTO v2_share_events(owner_id,kind,project_id,viewer_id,event,beat_id,token_hash,visit_id,contact_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,(SELECT id FROM contact))`,[...values,event.contactId]);
 else await db.query('INSERT INTO v2_share_events(owner_id,kind,project_id,viewer_id,event,beat_id,token_hash,visit_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',values);
}
/**
 * T200: what a signed-in person may download in the app. null = the project is
 * their own, published or only saved: the app downloads it as before.
 */
export async function appDownloadsV2(db:QueryableV2,project:Pick<ShareAccessV2,'ownerId'|'kind'|'projectId'>,viewerId:number,trackIds:readonly string[]):Promise<{access:DownloadAccessV2;tokenHash:string|null;published:boolean;tracks:Record<string,boolean>}|null>{
 if(viewerId===project.ownerId)return null;
 const row=(await db.query(`SELECT
   EXISTS(SELECT 1 FROM v2_public_projects p WHERE p.user_id=$1 AND p.kind=$3 AND p.project_id=$4) AS published,
   (SELECT c.permission FROM v2_project_collaborators c WHERE c.owner_id=$1 AND c.user_id=$2 AND c.kind=$3 AND c.project_id=$4) AS permission,
   EXISTS(SELECT 1 FROM v2_project_access a WHERE a.owner_id=$1 AND a.viewer_id=$2 AND a.kind=$3 AND a.project_id=$4) AS linked,
   (SELECT a.token_hash FROM v2_project_access a WHERE a.owner_id=$1 AND a.viewer_id=$2 AND a.kind=$3 AND a.project_id=$4) AS token_hash`,
  [project.ownerId,viewerId,project.kind,project.projectId])).rows[0]??{};
 const tokenHash=typeof row.token_hash==='string'?row.token_hash:null,published=row.published===true;
 const every=(value:boolean)=>Object.fromEntries(trackIds.map(id=>[id,value]));
 if(row.permission==='download'||row.permission==='edit')return {access:'free',tokenHash,published,tracks:every(true)};
 if(row.linked===true){
  const settings=await readShareSettingsV2(db,project.ownerId,project.kind,project.projectId);
  return {access:settings.downloadAccess,tokenHash,published,tracks:settings.active?await downloadableTracksV2(db,{...project,settings},trackIds):every(false)};
 }
 return row.permission?{access:'free',tokenHash,published,tracks:every(false)}:null;
}
export async function recordShareOpenV2(db:QueryableV2,access:ShareAccessV2,viewerId:number|null,req:IncomingMessage):Promise<void>{
 if(viewerId===access.ownerId||viewerId===null&&isRobotRequestV2(req.headers))return;
 // Bounded growth: at most 300 recorded opens per link per hour.
 if(await rateLimitExceeded(db,'share-open',access.tokenHash,300,60))return;
 await recordEvent(db,{ownerId:access.ownerId,kind:access.kind,projectId:access.projectId,viewerId,event:'open',tokenHash:access.tokenHash,visitId:visitIdOfV2(req)});
}

const readBody=(req:IncomingMessage)=>readJsonObject(req,4096);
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
async function ownedProject(db:QueryableV2,owner:number,kind:ProjectKindV2,id:string,lock=false):Promise<{id:string;title:string}|null>{
 const table=kind==='beat'?'library_beats':'library_packs';
 const row=(await db.query('SELECT id,title FROM '+table+' WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL'+(lock?' FOR UPDATE':''),[id,owner])).rows[0];
 return row?{id:String(row.id),title:String(row.title)}:null;
}
/** Owner's view of the link settings and per-track downloads. */
async function ownerSettingsView(db:QueryableV2,owner:number,kind:ProjectKindV2,id:string){
 const settings=await readShareSettingsV2(db,owner,kind,id);
 const tracks=kind==='pack'?(await db.query(`SELECT b.id,b.title,d.allowed FROM library_pack_beats pb
   JOIN library_beats b ON b.id=pb.beat_id AND b.user_id=$2 AND b.deleted_at IS NULL
   LEFT JOIN v2_project_share_track_downloads d ON d.owner_id=$2 AND d.pack_id=pb.pack_id AND d.beat_id=b.id
   WHERE pb.pack_id=$1 ORDER BY pb.position`,[id,owner])).rows.map(row=>({id:String(row.id),title:String(row.title),download:row.allowed!==false})):[];
 const people=(await db.query(`SELECT c.user_id,c.permission,u.username,u.name,(u.avatar_key IS NOT NULL) AS has_avatar
   FROM v2_project_collaborators c JOIN account_users u ON u.id=c.user_id
   WHERE c.owner_id=$1 AND c.kind=$2 AND c.project_id=$3 ORDER BY c.added_at`,[owner,kind,id])).rows.map(row=>({
  userId:Number(row.user_id),permission:String(row.permission),username:row.username??null,name:row.name??null,hasAvatar:row.has_avatar===true
 }));
 const stats=(await db.query(`SELECT
   count(*) FILTER (WHERE event='play')::int AS plays,
   count(DISTINCT COALESCE(viewer_id::text,visit_id::text,play_id::text)) FILTER (WHERE event='play')::int AS listeners,
   count(*) FILTER (WHERE event='download')::int AS downloads,
   count(*) FILTER (WHERE event='open')::int AS opens
   FROM v2_share_events WHERE owner_id=$1 AND kind=$2 AND project_id=$3`,[owner,kind,id])).rows[0]||{};
 const extra=(await db.query(`SELECT EXISTS(SELECT 1 FROM v2_public_projects WHERE user_id=$1 AND kind=$2 AND project_id=$3) AS published,
   (SELECT count(*)::int FROM v2_share_contacts WHERE owner_id=$1 AND kind=$2 AND project_id=$3) AS contacts`,[owner,kind,id])).rows[0]||{};
 return {
  settings:{active:settings.active,hasPassword:!!settings.passwordHash,downloads:settings.downloads,downloadAccess:settings.downloadAccess,comments:settings.comments,notify:settings.notify},
  downloadAccessOptions:downloadAccessOptionsV2(settings.downloadAccess),published:extra.published===true,contacts:Number(extra.contacts||0),
  tracks,people,
  stats:{plays:Number(stats.plays||0),listeners:Number(stats.listeners||0),downloads:Number(stats.downloads||0),opens:Number(stats.opens||0)}
 };
}
/** Link-derived grants (redeemed by signed-in visitors) end with the link. */
async function revokeLinkGrants(db:QueryableV2,owner:number,kind:ProjectKindV2,id:string){
 await db.query('DELETE FROM v2_project_access WHERE owner_id=$1 AND kind=$2 AND project_id=$3',[owner,kind,id]);
 // A private project could only be saved through its link: those saves go too.
 // Published projects stay public; people added by @username keep their access.
 await db.query(`DELETE FROM v2_public_saves s WHERE s.owner_id=$1 AND s.kind=$2 AND s.project_id=$3
  AND NOT EXISTS(SELECT 1 FROM v2_public_projects pub WHERE pub.user_id=s.owner_id AND pub.kind=s.kind AND pub.project_id=s.project_id)
  AND NOT EXISTS(SELECT 1 FROM v2_project_collaborators c WHERE c.owner_id=s.owner_id AND c.kind=s.kind AND c.project_id=s.project_id AND c.user_id=s.user_id)`,[owner,kind,id]);
 await db.query('DELETE FROM v2_share_unlocks WHERE token_hash IN (SELECT token_hash FROM v2_project_share_links WHERE owner_id=$1 AND kind=$2 AND project_id=$3)',[owner,kind,id]);
}

async function patchSettings(pool:TxPoolV2,owner:number,kind:ProjectKindV2,id:string,body:Record<string,unknown>):Promise<ResultV2>{
 const has=(field:string)=>Object.hasOwn(body,field);
 const active=has('active')?body.active:undefined;
 const downloads=has('downloads')?body.downloads:undefined;
 const downloadAccess=has('downloadAccess')?body.downloadAccess:undefined;
 const comments=has('comments')?body.comments:undefined;
 const notify=has('notify')?body.notify:undefined;
 const password=has('password')?body.password:undefined;
 const trackDownloads=has('trackDownloads')?body.trackDownloads:undefined;
 if((active!==undefined&&typeof active!=='boolean')||(comments!==undefined&&typeof comments!=='boolean')||
  (notify!==undefined&&typeof notify!=='boolean')||
  (downloads!==undefined&&!['all','none','custom'].includes(downloads as string))||
  (downloadAccess!==undefined&&!isDownloadAccessV2(downloadAccess))||
  (password!==undefined&&password!==null&&(typeof password!=='string'||password.length<4||password.length>128))||
  (trackDownloads!==undefined&&(kind!=='pack'||!trackDownloads||typeof trackDownloads!=='object'||Array.isArray(trackDownloads)||
   Object.keys(trackDownloads).length>100||!Object.entries(trackDownloads).every(([beat,value])=>uuid.test(beat)&&typeof value==='boolean'))))
  return result(400,{error:'Invalid link settings'});
 const passwordHash=typeof password==='string'?await hashSharePasswordV2(password):null;
 return ownerTx(pool,owner,async db=>{
  if(!await ownedProject(db,owner,kind,id,true))return result(404,{error:'Project not found'});
  const current=await readShareSettingsV2(db,owner,kind,id);
  const next={...current};
  if(active!==undefined)next.active=active as boolean;
  if(downloads!==undefined)next.downloads=downloads as DownloadModeV2;
  if(isDownloadAccessV2(downloadAccess)){
   if(!downloadAccessOptionsV2(current.downloadAccess).includes(downloadAccess))return result(409,{error:'This download option is not available yet'});
   next.downloadAccess=downloadAccess;
  }
  if(comments!==undefined)next.comments=comments as boolean;
  if(notify!==undefined)next.notify=notify as boolean;
  if(password!==undefined){next.passwordHash=passwordHash;next.passwordVersion=current.passwordVersion+1;}
  await db.query(`INSERT INTO v2_project_share_settings(owner_id,kind,project_id,link_active,password_hash,password_version,downloads,comments_enabled,notify,download_access,updated_at)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())
   ON CONFLICT(owner_id,kind,project_id) DO UPDATE SET link_active=EXCLUDED.link_active,password_hash=EXCLUDED.password_hash,
    password_version=EXCLUDED.password_version,downloads=EXCLUDED.downloads,comments_enabled=EXCLUDED.comments_enabled,
    notify=EXCLUDED.notify,download_access=EXCLUDED.download_access,updated_at=now()`,
   [owner,kind,id,next.active,next.passwordHash,next.passwordVersion,next.downloads,next.comments,next.notify,next.downloadAccess]);
  // Turning the link off, or setting/changing/removing its password, ends
  // every access obtained through it until the link is opened again.
  if((current.active&&!next.active)||password!==undefined)await revokeLinkGrants(db,owner,kind,id);
  if(trackDownloads&&typeof trackDownloads==='object'){
   const members=new Set(await sharedTrackIds(db,{ownerId:owner,kind,projectId:id}));
   for(const [beat,allowed] of Object.entries(trackDownloads as Record<string,boolean>)){
    if(!members.has(beat.toLowerCase()))return result(409,{error:'A track is no longer in this pack'});
    await db.query(`INSERT INTO v2_project_share_track_downloads(owner_id,pack_id,beat_id,allowed) VALUES($1,$2,$3,$4)
     ON CONFLICT(owner_id,pack_id,beat_id) DO UPDATE SET allowed=EXCLUDED.allowed`,[owner,id,beat.toLowerCase(),allowed]);
   }
  }
  return result(200,await ownerSettingsView(db,owner,kind,id));
 });
}

async function addCollaborator(pool:TxPoolV2,owner:number,kind:ProjectKindV2,id:string,body:Record<string,unknown>):Promise<ResultV2>{
 const username=typeof body.username==='string'?body.username.trim().replace(/^@/,'').toLowerCase():'';
 const permission=body.permission;
 if(!/^[a-z0-9][a-z0-9._]{1,22}[a-z0-9]$/.test(username)||!['listen','download','edit'].includes(permission as string))
  return result(400,{error:'Enter a valid @username and permission'});
 return ownerTx(pool,owner,async db=>{
  if(!await ownedProject(db,owner,kind,id,true))return result(404,{error:'Project not found'});
  const person=(await db.query('SELECT id FROM account_users WHERE username=$1',[username])).rows[0];
  if(!person)return result(404,{error:'No 1CE account with that @username'});
  if(Number(person.id)===owner)return result(400,{error:'You already own this project'});
  const count=await db.query('SELECT count(*)::int AS total FROM v2_project_collaborators WHERE owner_id=$1 AND kind=$2 AND project_id=$3',[owner,kind,id]);
  if(Number(count.rows[0]?.total||0)>=50)return result(400,{error:'Up to 50 people per project'});
  await db.query(`INSERT INTO v2_project_collaborators(owner_id,kind,project_id,user_id,permission) VALUES($1,$2,$3,$4,$5)
   ON CONFLICT(owner_id,kind,project_id,user_id) DO UPDATE SET permission=EXCLUDED.permission`,[owner,kind,id,person.id,permission]);
  return result(200,await ownerSettingsView(db,owner,kind,id));
 });
}

const safeFileName=(title:string,extension:string)=>(title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g,' ').replace(/\s+/g,' ').trim().slice(0,120)||'beat')+'.'+extension;
const attachmentHeaders=(name:string,type:string,size:number|string)=>({'Content-Type':type,'Content-Length':String(size),
 'Content-Disposition':"attachment; filename=\""+name.replace(/[^\x20-\x7e]/g,'_')+"\"; filename*=UTF-8''"+encodeURIComponent(name),
 'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
/** Streams an authorized track as an MP3 attachment, never the owner's WAV (T206). */
async function sendAttachment(res:ServerResponse,storage:NonNullable<ReturnType<StorageFactoryV2>>,file:{object_key:string;content_type:string;byte_size:number|string},title:string){
 const object=await storage.s3.send(new GetObjectCommand({Bucket:storage.bucket,Key:file.object_key}));
 const body=(object as {Body?:unknown}).Body;
 if(!isR2ReadableBody(body)){send(res,503,{error:'Storage unavailable'});return;}
 res.writeHead(200,attachmentHeaders(safeFileName(title,'mp3'),file.content_type,file.byte_size));
 for await(const chunk of body)res.write(chunk);
 res.end();
}
/** The beat must be the shared beat, or a live member of the shared pack. */
async function sharedBeat(db:QueryableV2,access:Pick<ShareAccessV2,'ownerId'|'kind'|'projectId'>,beatId:string):Promise<{id:string;title:string;audio_file_id:number}|null>{
 if(!uuid.test(beatId))return null;
 const row=(await db.query(`SELECT b.id,b.title,b.audio_file_id FROM library_beats b
  WHERE b.id=$1 AND b.user_id=$2 AND b.deleted_at IS NULL AND (
   ($3='beat' AND b.id=$4::uuid) OR
   ($3='pack' AND EXISTS(SELECT 1 FROM library_pack_beats pb JOIN library_packs p ON p.id=pb.pack_id AND p.user_id=$2 AND p.deleted_at IS NULL WHERE pb.pack_id=$4::uuid AND pb.beat_id=b.id))
  )`,[beatId,access.ownerId,access.kind,access.projectId])).rows[0];
 return row?{id:String(row.id),title:String(row.title),audio_file_id:Number(row.audio_file_id)}:null;
}
const validOwner=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0&&value<=2147483647;
const querySearch=(req:IncomingMessage)=>new URL(req.url||'/','http://localhost').searchParams;

type MediaFileV2=NonNullable<Awaited<ReturnType<typeof resolveAuthorizedMediaFile>>>;
type RefuseV2=(status:number,data:Record<string,unknown>)=>void;
// Shorter than what a browser or a proxy waits for a first answer.
const MP3_WAIT_MS=40_000;
/**
 * T205: everything a link gives, in one file and without a page: the MP3 of a
 * beat, or a ZIP with the MP3s of a pack. A beat that only has a WAV goes as its
 * MP3 copy (T206); without a copy it stays out and is counted in `noMp3`.
 * `?check=1` answers what the file would be and sends or counts nothing.
 */
async function downloadWholeLink(req:IncomingMessage,res:ServerResponse,pool:TxPoolV2,access:ShareAccessV2,viewerId:number|null,storage:ReturnType<StorageFactoryV2>,mp3WaitMs:number,refuse:RefuseV2):Promise<void>{
 const project=await ownedProject(pool,access.ownerId,access.kind,access.projectId);
 if(!project)return refuse(404,{error:'Shared project not found',code:'share_not_found'});
 const ids=await sharedTrackIds(pool,access),allowed=await downloadableTracksV2(pool,access,ids);
 const found:{id:string;title:string;fileId:number;file:MediaFileV2}[]=[];
 let off=0;
 for(const id of ids){
  if(!allowed[id]){off++;continue;}
  const beat=await sharedBeat(pool,access,id);
  const file=beat&&await resolveAuthorizedMediaFile(pool,{ownerId:access.ownerId,viewerId,fileId:beat.audio_file_id,kind:'audio',shareTokenHash:access.tokenHash});
  if(!beat||!file)continue;
  found.push({id:beat.id,title:beat.title,fileId:beat.audio_file_id,file});
 }
 if(!found.length)return off?refuse(403,{error:'Downloads are off for this link',code:'share_downloads_off'}):refuse(409,{error:'There is no MP3 to download',code:'share_no_mp3'});
 const query=querySearch(req);
 const decision=await authorizeShareDownloadV2(pool,{ownerId:access.ownerId,kind:access.kind,projectId:access.projectId,access:access.settings.downloadAccess},viewerId,query.get('d'));
 if(!decision.ok)return refuse(decision.refusal.status,{...decision.refusal.data as Record<string,unknown>,code:'share_download_access'});
 if(!storage){send(res,503,{error:'Storage unavailable'});return;}
 // The copies keep being made after the answer: asking again goes on from there.
 const copies=await Promise.race([Promise.all(found.map(track=>publicMp3(pool,storage,access.ownerId,track.fileId,track.file))),
  new Promise<null>(done=>{setTimeout(done,mp3WaitMs,null).unref();})]);
 if(!copies)return refuse(503,{error:'The MP3s are being prepared. Try again in a minute.',code:'share_preparing'});
 const tracks=found.flatMap((track,index)=>{const file=copies[index];return file?[{...track,file}]:[];}),noMp3=found.length-tracks.length;
 if(!tracks.length)return refuse(409,{error:'There is no MP3 to download',code:'share_no_mp3'});
 const digits=Math.max(2,String(tracks.length).length);
 const files:ZipFileV2[]=tracks.map(({title,file},index)=>({name:String(index+1).padStart(digits,'0')+' '+safeFileName([...title].slice(0,60).join(''),'mp3'),size:Number(file.byte_size),
  open:async()=>{
   const body=(await storage.s3.send(new GetObjectCommand({Bucket:storage.bucket,Key:file.object_key})) as {Body?:unknown}).Body;
   if(!isR2ReadableBody(body))throw Error('Storage unavailable');
   return body;
  }}));
 // One MP3 needs no ZIP: phones play it right away.
 const single=tracks.length===1?tracks[0]:null;
 const size=single?Number(single.file.byte_size):zipSizeV2(files);
 if(size===null)return refuse(413,{error:'This pack is too big for one file',code:'share_too_big'});
 const name=safeFileName(single?single.title:project.title,single?'mp3':'zip');
 if(query.get('check')==='1'){send(res,200,{kind:access.kind,fileName:name,size,tracks:tracks.length,skipped:{downloadsOff:off,noMp3}});return;}
 if(await rateLimitExceeded(pool,'share-download-all',access.tokenHash,60,60)){send(res,429,{error:'Too many downloads. Try again later.'});return;}
 // The first bytes come before the headers: a storage error is still an error, not a broken file.
 const chunks=single?exactBytesV2(files[0]):zipStreamV2(files),first=await chunks.next();
 if(viewerId!==null||!isRobotRequestV2(req.headers))for(const track of tracks)
  await recordEvent(pool,{ownerId:access.ownerId,kind:access.kind,projectId:access.projectId,viewerId,event:'download',beatId:track.id,tokenHash:access.tokenHash,visitId:visitIdOfV2(req),contactId:decision.contactId});
 res.writeHead(200,attachmentHeaders(name,single?single.file.content_type:'application/zip',size));
 // An error or a closed tab cuts the connection: the browser shows a failed download, never a short file.
 try{await pipeline(Readable.from((async function*(){if(!first.done)yield first.value;yield* chunks;})(),{objectMode:false}),res);}
 catch{res.destroy();}
 finally{await chunks.return(undefined);}
}

async function publicLinkRoute(req:IncomingMessage,res:ServerResponse,parts:string[],pool:TxPoolV2,currentUser:CurrentUserV2,storage:StorageFactoryV2,mp3WaitMs:number):Promise<boolean>{
 // parts: api public shared :token action [:beatId]
 const token=parts[3],action=parts[4];
 if(!['unlock','download','contact','play','listens','comments'].includes(action))return false;
 const viewer=await currentUser(req);
 if(action==='unlock'&&parts.length===5&&req.method==='POST'){
  const body=await readBody(req);
  const password=typeof body?.password==='string'?body.password:'';
  if(!shareToken.test(token)||!password||password.length>128){send(res,400,{error:'Enter the password'});return true;}
  const tokenHash=sha(token);
  const link=(await pool.query('SELECT owner_id,kind,project_id FROM v2_project_share_links WHERE token_hash=$1',[tokenHash])).rows[0];
  if(!link||(link.kind!=='beat'&&link.kind!=='pack')){send(res,404,{error:'Shared project not found'});return true;}
  const settings=await readShareSettingsV2(pool,Number(link.owner_id),link.kind,String(link.project_id));
  if(!settings.active){send(res,404,{error:'Shared project not found'});return true;}
  if(!settings.passwordHash){send(res,200,{key:null});return true;}
  if(await rateLimitExceeded(pool,'share-unlock',tokenHash,10,15)){send(res,429,{error:'Too many attempts. Try again later.'});return true;}
  if(!await verifySharePasswordV2(password,settings.passwordHash)){send(res,403,{error:'Wrong password'});return true;}
  const key=randomBytes(32).toString('base64url');
  await pool.query("DELETE FROM v2_share_unlocks WHERE expires_at<now()");
  await pool.query("INSERT INTO v2_share_unlocks(key_hash,token_hash,password_version,expires_at) VALUES($1,$2,$3,now()+($4::int * interval '1 day'))",[sha(key),tokenHash,settings.passwordVersion,UNLOCK_DAYS]);
  send(res,200,{key});return true;
 }
 const key=querySearch(req).get('k');
 const share=await resolveShareTokenV2(pool,token,key);
 if(action==='download'&&parts.length===5&&req.method==='GET'){
  // A person who clicked goes to the link's page: it has the password or name form, or says what happened.
  const refuse:RefuseV2=(status,data)=>{
   if(shareToken.test(token)&&querySearch(req).get('check')!=='1'&&/text\/html/i.test(String(req.headers.accept??''))){
    res.writeHead(303,{Location:(process.env.WEB_ORIGIN||'http://localhost:5173')+'/shared/'+token,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});res.end();
   }else send(res,status,data);
  };
  if(share.status==='locked')refuse(401,{error:'Password required',passwordRequired:true,code:'share_locked'});
  else if(share.status!=='ok')refuse(404,{error:'Shared project not found',code:'share_not_found'});
  else await downloadWholeLink(req,res,pool,share.access,viewer?.id??null,storage(),mp3WaitMs,refuse);
  return true;
 }
 if(share.status!=='ok'){send(res,share.status==='locked'?401:404,share.status==='locked'?{error:'Password required',passwordRequired:true}:{error:'Shared project not found'});return true;}
 const access=share.access;
 if(action==='download'&&parts.length===6&&req.method==='GET'){
  const beat=await sharedBeat(pool,access,parts[5]);
  if(!beat){send(res,404,{error:'Track not found'});return true;}
  const allowed=(await downloadableTracksV2(pool,access,[beat.id]))[beat.id];
  if(!allowed){send(res,403,{error:'Downloads are off for this track'});return true;}
  const decision=await authorizeShareDownloadV2(pool,{ownerId:access.ownerId,kind:access.kind,projectId:access.projectId,access:access.settings.downloadAccess},viewer?.id??null,querySearch(req).get('d'));
  if(!decision.ok){send(res,decision.refusal.status,decision.refusal.data);return true;}
  const file=await resolveAuthorizedMediaFile(pool,{ownerId:access.ownerId,viewerId:viewer?.id??null,fileId:beat.audio_file_id,kind:'audio',shareTokenHash:access.tokenHash});
  if(!file){send(res,404,{error:'Track not found'});return true;}
  if(await rateLimitExceeded(pool,'share-download',access.tokenHash,200,60)){send(res,429,{error:'Too many downloads. Try again later.'});return true;}
  const r2=storage();
  if(!r2){send(res,503,{error:'Storage unavailable'});return true;}
  const mp3=await publicMp3(pool,r2,access.ownerId,beat.audio_file_id,file);
  if(!mp3){sendMp3Unavailable(res);return true;}
  if(viewer||!isRobotRequestV2(req.headers))await recordEvent(pool,{ownerId:access.ownerId,kind:access.kind,projectId:access.projectId,viewerId:viewer?.id??null,event:'download',beatId:beat.id,tokenHash:access.tokenHash,visitId:visitIdOfV2(req),contactId:decision.contactId});
  await sendAttachment(res,r2,mp3,beat.title);return true;
 }
 // T200: the name and e-mail some links ask for before a download.
 if(action==='contact'&&parts.length===5&&req.method==='POST'){
  const ip=portalClientIpV2(req as IncomingMessage&{socket?:{remoteAddress?:string}});
  // The raw token is never stored, so the hashed limit cannot be turned back into an address.
  const out=await createShareContactV2(pool,{ownerId:access.ownerId,kind:access.kind,projectId:access.projectId,access:access.settings.downloadAccess,tokenHash:access.tokenHash},{visitor:ip+' '+token,link:access.tokenHash},await readBody(req));
  send(res,out.status,out.data);return true;
 }
 // T198: seconds really played, per track and visit (share-listens.ts).
 if(action==='listens'&&parts.length===5&&req.method==='POST'){
  const out=await recordLinkListensV2(pool,access,viewer?.id??null,!viewer&&isRobotRequestV2(req.headers),await readBody(req));
  send(res,out.status,out.data);return true;
 }
 // Before T198 the page reported the player position here; tabs still open use it.
 if(action==='play'&&parts.length===5&&req.method==='POST'){
  const body=await readBody(req);
  const beatId=typeof body?.beatId==='string'?body.beatId:'';
  const playId=typeof body?.playId==='string'?body.playId:'';
  const seconds=Number(body?.seconds),duration=Number(body?.duration);
  if(!uuid.test(beatId)||!uuid.test(playId)||!Number.isFinite(seconds)||seconds<0||seconds>36000||!Number.isFinite(duration)||duration<0||duration>36000){
   send(res,400,{error:'Invalid play'});return true;
  }
  if(!await sharedBeat(pool,access,beatId)){send(res,404,{error:'Track not found'});return true;}
  if(viewer?.id===access.ownerId){send(res,200,{ok:true});return true;}
  if(await rateLimitExceeded(pool,'share-play',access.tokenHash,600,60)){send(res,429,{error:'Too many updates'});return true;}
  await pool.query(`INSERT INTO v2_share_events(owner_id,kind,project_id,viewer_id,event,beat_id,play_id,seconds,duration,token_hash)
   VALUES($1,$2,$3,$4,'play',$5,$6,$7,$8,$9)
   ON CONFLICT (play_id) WHERE play_id IS NOT NULL DO UPDATE SET seconds=GREATEST(v2_share_events.seconds,EXCLUDED.seconds),duration=EXCLUDED.duration
   WHERE v2_share_events.owner_id=EXCLUDED.owner_id AND v2_share_events.beat_id=EXCLUDED.beat_id AND v2_share_events.event='play'`,
   [access.ownerId,access.kind,access.projectId,viewer?.id??null,beatId,playId,Math.round(seconds),Math.round(duration),access.tokenHash]);
  send(res,200,{ok:true});return true;
 }
 if(action==='comments'&&parts.length===6){
  const beat=await sharedBeat(pool,access,parts[5]);
  if(!beat){send(res,404,{error:'Track not found'});return true;}
  if(!access.settings.comments){send(res,req.method==='GET'?200:403,req.method==='GET'?{enabled:false,comments:[]}:{error:'Comments are off for this link'});return true;}
  if(req.method==='GET'){
   const q=await pool.query(`SELECT id,author_name,at_seconds,body,created_at FROM v2_track_comments
    WHERE owner_id=$1 AND beat_id=$2 ORDER BY at_seconds,id LIMIT 300`,[access.ownerId,beat.id]);
   send(res,200,{enabled:true,comments:q.rows.map(row=>({id:String(row.id),name:String(row.author_name),at:Number(row.at_seconds),body:String(row.body),createdAt:row.created_at}))});return true;
  }
  if(req.method==='POST'){
   const body=await readBody(req);
   const name=typeof body?.name==='string'?body.name.trim().replace(/\s+/g,' '):'';
   const text=typeof body?.body==='string'?body.body.trim():'';
   const at=Number(body?.at);
   if(!name||name.length>40||!text||text.length>500||!Number.isFinite(at)||at<0||at>36000){send(res,400,{error:'Enter your name, a comment (up to 500 characters) and a time'});return true;}
   if(await rateLimitExceeded(pool,'share-comment',access.tokenHash,30,60)){send(res,429,{error:'Too many comments. Try again later.'});return true;}
   const inserted=await pool.query(`INSERT INTO v2_track_comments(owner_id,kind,project_id,beat_id,author_name,author_id,at_seconds,body)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,created_at`,[access.ownerId,access.kind,access.projectId,beat.id,name,viewer?.id??null,Math.round(at*100)/100,text]);
   await recordEvent(pool,{ownerId:access.ownerId,kind:access.kind,projectId:access.projectId,viewerId:viewer?.id??null,event:'comment',beatId:beat.id});
   send(res,201,{comment:{id:String(inserted.rows[0]?.id),name,at:Math.round(at*100)/100,body:text,createdAt:inserted.rows[0]?.created_at}});return true;
  }
 }
 send(res,405,{error:'Method not allowed'});return true;
}

const eventSql=`SELECT e.id,e.event,e.kind,e.project_id,e.beat_id,e.seconds,e.duration,e.listened,e.created_at,
  u.username AS viewer_username,u.name AS viewer_name,
  COALESCE(pk.title,bp.title) AS project_title,bt.title AS beat_title,ps.sender_name,
  CASE WHEN e.visit_id IS NOT NULL THEN sl.recipient END AS recipient,sc.name AS contact_name
 FROM v2_share_events e
 LEFT JOIN account_users u ON u.id=e.viewer_id
 LEFT JOIN library_packs pk ON e.kind='pack' AND pk.id=e.project_id
 LEFT JOIN library_beats bp ON e.kind='beat' AND bp.id=e.project_id
 LEFT JOIN library_beats bt ON bt.id=e.beat_id
 LEFT JOIN v2_project_share_links sl ON sl.token_hash=e.token_hash AND sl.owner_id=e.owner_id
 LEFT JOIN v2_share_contacts sc ON sc.id=e.contact_id AND sc.owner_id=e.owner_id
 LEFT JOIN LATERAL (SELECT s.sender_name FROM v2_portal_submissions s
  WHERE e.event='upload' AND s.owner_id=e.owner_id AND s.kind=e.kind AND s.project_id=e.project_id LIMIT 1) ps ON true`;
const decodeEvent=(row:Record<string,unknown>)=>({
 id:String(row.id),event:String(row.event),kind:String(row.kind),projectId:String(row.project_id),
 projectTitle:row.project_title==null?null:String(row.project_title),
 beatId:row.beat_id==null?null:String(row.beat_id),beatTitle:row.beat_title==null?null:String(row.beat_title),
 seconds:row.seconds==null?null:Number(row.seconds),duration:row.duration==null?null:Number(row.duration),
 listenedSeconds:row.listened==null?null:Number(row.listened),
 // T198: the person the link was created for (never proof that it was them).
 recipient:row.recipient==null?null:String(row.recipient),
 // T200: the name typed before a download, never verified.
 contact:row.contact_name==null?null:{name:String(row.contact_name)},
 // Upload portal (T123) senders have no account: show the name they gave.
 viewer:row.viewer_username||row.viewer_name?{username:row.viewer_username??null,name:row.viewer_name??null}
  :row.sender_name?{username:null,name:String(row.sender_name)}:null,
 createdAt:row.created_at
});

export async function handleProjectSharing(req:IncomingMessage,res:ServerResponse,pathname:string,pool:TxPoolV2,currentUser:CurrentUserV2,{storageFactory=r2Storage,mp3WaitMs=MP3_WAIT_MS}:{storageFactory?:StorageFactoryV2;mp3WaitMs?:number}={}):Promise<boolean>{
 const parts=pathname.split('/').filter(Boolean);
 if(parts[0]!=='api')return false;
 if(parts[1]==='public'&&parts[2]==='shared'&&parts.length>=5)return publicLinkRoute(req,res,parts,pool,currentUser,storageFactory,mp3WaitMs);
 if(!['sharing','notifications','activity'].includes(parts[1]))return false;
 const user=await currentUser(req);
 if(!user){send(res,401,{error:'Not authenticated'});return true;}
 const owner=Number(user.id);

 if(parts[1]==='notifications'){
  if(parts.length===2&&req.method==='GET'){
   const seen=(await pool.query('SELECT seen_at FROM v2_notification_reads WHERE user_id=$1',[owner])).rows[0]?.seen_at??null;
   const q=await pool.query(eventSql+` WHERE e.owner_id=$1 AND e.created_at>now()-interval '30 days'
    AND (e.viewer_id IS NULL OR e.viewer_id<>$1)
    AND NOT EXISTS(SELECT 1 FROM v2_project_share_settings s WHERE s.owner_id=e.owner_id AND s.kind=e.kind AND s.project_id=e.project_id AND s.notify=false)
    ORDER BY e.created_at DESC LIMIT 40`,[owner]);
   // The owner (admin) also sees new beta invite requests (T133); nobody else does.
   const items=[...q.rows.map(decodeEvent),...await betaRequestNotificationsV2(pool,user)]
    .sort((a,b)=>new Date(String(b.createdAt)).getTime()-new Date(String(a.createdAt)).getTime()).slice(0,40);
   const unread=seen?items.filter(item=>new Date(String(item.createdAt))>new Date(String(seen))).length:items.length;
   send(res,200,{unread,items});return true;
  }
  if(parts.length===3&&parts[2]==='seen'&&req.method==='POST'){
   await pool.query('INSERT INTO v2_notification_reads(user_id,seen_at) VALUES($1,now()) ON CONFLICT(user_id) DO UPDATE SET seen_at=now()',[owner]);
   send(res,200,{ok:true});return true;
  }
  send(res,404,{error:'Not found'});return true;
 }

 if(parts[1]==='activity'){
  // T198: the app player reports listening time and downloads of shared projects.
  if(parts.length===3&&parts[2]==='listens'&&req.method==='POST'){
   const out=await recordAccountListensV2(pool,owner,await readJsonObject(req,8192));
   send(res,out.status,out.data);return true;
  }
  // In-app plays of someone else's project the viewer can access (link grant or collaborator).
  if(parts.length===3&&parts[2]==='play'&&req.method==='POST'){
   const body=await readBody(req);
   const ownerId=Number(body?.ownerId),kind=body?.kind,projectId=typeof body?.projectId==='string'?body.projectId:'';
   const beatId=typeof body?.beatId==='string'?body.beatId:'',playId=typeof body?.playId==='string'?body.playId:'';
   const seconds=Number(body?.seconds),duration=Number(body?.duration);
   if(!Number.isSafeInteger(ownerId)||ownerId<1||(kind!=='beat'&&kind!=='pack')||!uuid.test(projectId)||!uuid.test(beatId)||!uuid.test(playId)||
    !Number.isFinite(seconds)||seconds<0||seconds>36000||!Number.isFinite(duration)||duration<0||duration>36000){send(res,400,{error:'Invalid play'});return true;}
   if(ownerId===owner){send(res,200,{ok:true,recorded:false});return true;}
   const access=await pool.query(`SELECT 1 WHERE EXISTS(SELECT 1 FROM v2_project_access a WHERE a.owner_id=$1 AND a.viewer_id=$2 AND a.kind=$3 AND a.project_id=$4)
    OR EXISTS(SELECT 1 FROM v2_project_collaborators c WHERE c.owner_id=$1 AND c.user_id=$2 AND c.kind=$3 AND c.project_id=$4)`,[ownerId,owner,kind,projectId]);
   if(!access.rowCount||!await sharedBeat(pool,{ownerId,kind,projectId},beatId)){send(res,200,{ok:true,recorded:false});return true;}
   if(await rateLimitExceeded(pool,'activity-play',owner,600,60)){send(res,429,{error:'Too many updates'});return true;}
   await pool.query(`INSERT INTO v2_share_events(owner_id,kind,project_id,viewer_id,event,beat_id,play_id,seconds,duration)
    VALUES($1,$2,$3,$4,'play',$5,$6,$7,$8)
    ON CONFLICT (play_id) WHERE play_id IS NOT NULL DO UPDATE SET seconds=GREATEST(v2_share_events.seconds,EXCLUDED.seconds),duration=EXCLUDED.duration
    WHERE v2_share_events.owner_id=EXCLUDED.owner_id AND v2_share_events.viewer_id=EXCLUDED.viewer_id AND v2_share_events.beat_id=EXCLUDED.beat_id`,
    [ownerId,kind,projectId,owner,beatId,playId,Math.round(seconds),Math.round(duration)]);
   send(res,200,{ok:true,recorded:true});return true;
  }
  // In-app download: an @username invite with download (or edit), or a link the
  // person opened, with that link's own rules (T200).
  if(parts.length===7&&parts[2]==='download'&&/^\d+$/.test(parts[3])&&(parts[4]==='beat'||parts[4]==='pack')&&uuid.test(parts[5])&&req.method==='GET'){
   const project={ownerId:Number(parts[3]),kind:parts[4] as ProjectKindV2,projectId:parts[5].toLowerCase()};
   const beat=validOwner(project.ownerId)?await sharedBeat(pool,project,parts[6]):null;
   const rule=beat?await appDownloadsV2(pool,project,owner,[beat.id]):null;
   if(!beat||!rule){send(res,404,{error:'Track not found'});return true;}
   if(!rule.tracks[beat.id]){send(res,403,{error:'Downloads are off for this track'});return true;}
   const decision=await authorizeShareDownloadV2(pool,{...project,access:rule.access},owner,querySearch(req).get('d'));
   if(!decision.ok){send(res,decision.refusal.status,decision.refusal.data);return true;}
   const file=await resolveAuthorizedMediaFile(pool,{ownerId:project.ownerId,viewerId:owner,fileId:beat.audio_file_id,kind:'audio'});
   if(!file){send(res,404,{error:'Track not found'});return true;}
   if(await rateLimitExceeded(pool,'activity-download',owner,200,60)){send(res,429,{error:'Too many downloads. Try again later.'});return true;}
   const r2=storageFactory();
   if(!r2){send(res,503,{error:'Storage unavailable'});return true;}
   const mp3=await publicMp3(pool,r2,project.ownerId,beat.audio_file_id,file);
   if(!mp3){sendMp3Unavailable(res);return true;}
   await recordEvent(pool,{...project,viewerId:owner,event:'download',beatId:beat.id,tokenHash:rule.tokenHash,visitId:visitIdOfV2(req),contactId:decision.contactId});
   await sendAttachment(res,r2,mp3,beat.title);return true;
  }
  // The same form as the guest page, for a signed-in person who came through a link.
  if(parts.length===3&&parts[2]==='contact'&&req.method==='POST'){
   const body=await readBody(req),ownerId=body?.ownerId,kind=body?.kind,projectId=typeof body?.projectId==='string'?body.projectId.toLowerCase():'';
   if(!validOwner(ownerId)||(kind!=='beat'&&kind!=='pack')||!uuid.test(projectId)){send(res,400,{error:'Invalid project'});return true;}
   const project={ownerId,kind:kind as ProjectKindV2,projectId};
   const rule=await ownedProject(pool,ownerId,project.kind,projectId)?await appDownloadsV2(pool,project,owner,[]):null;
   if(!rule){send(res,404,{error:'Project not found'});return true;}
   const out=await createShareContactV2(pool,{...project,access:rule.access,tokenHash:rule.tokenHash},{visitor:'account '+owner,link:[ownerId,kind,projectId].join(' ')},body);
   send(res,out.status,out.data);return true;
  }
  send(res,404,{error:'Not found'});return true;
 }

 // /api/sharing/comments/:beatId (owner list) and /api/sharing/comments/item/:id (owner delete)
 if(parts[2]==='comments'){
  if(parts.length===4&&uuid.test(parts[3])&&req.method==='GET'){
   const owned=await pool.query('SELECT 1 FROM library_beats WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL',[parts[3],owner]);
   if(!owned.rowCount){send(res,404,{error:'Beat not found'});return true;}
   const q=await pool.query('SELECT id,author_name,at_seconds,body,created_at FROM v2_track_comments WHERE owner_id=$1 AND beat_id=$2 ORDER BY at_seconds,id LIMIT 300',[owner,parts[3]]);
   send(res,200,{comments:q.rows.map(row=>({id:String(row.id),name:String(row.author_name),at:Number(row.at_seconds),body:String(row.body),createdAt:row.created_at}))});return true;
  }
  if(parts.length===5&&parts[3]==='item'&&/^[1-9]\d{0,15}$/.test(parts[4])&&req.method==='DELETE'){
   const removed=await pool.query('DELETE FROM v2_track_comments WHERE id=$1 AND owner_id=$2 RETURNING id',[parts[4],owner]);
   send(res,removed.rowCount?200:404,removed.rowCount?{ok:true}:{error:'Comment not found'});return true;
  }
  send(res,404,{error:'Not found'});return true;
 }

 // T170: what happened on the owner's own links (the 1CE Desktop Pitch tab sends one per person).
 // A link of another account reads exactly like an unknown one.
 if(parts.length===4&&parts[2]==='links'&&parts[3]==='opens'){
  if(req.method!=='POST'){send(res,405,{error:'Method not allowed'});return true;}
  const body=await readJsonObject(req,8192);
  const tokens:unknown[]|null=Array.isArray(body?.tokens)?body.tokens:null;
  if(!tokens||tokens.length<1||tokens.length>100||!tokens.every(token=>typeof token==='string'&&shareToken.test(token))||new Set(tokens).size!==tokens.length){
   send(res,400,{error:'Send 1 to 100 different share link tokens.'});return true;
  }
  if(await rateLimitExceeded(pool,'share-link-opens',owner,120,1)){send(res,429,{error:'Too many requests. Wait a minute.'});return true;}
  const hashes=(tokens as string[]).map(sha);
  const q=await pool.query(`SELECT l.token_hash,l.kind,l.project_id,
    CASE WHEN l.kind='beat' THEN (SELECT b.title FROM library_beats b WHERE b.id=l.project_id AND b.user_id=l.owner_id)
     ELSE (SELECT p.title FROM library_packs p WHERE p.id=l.project_id AND p.user_id=l.owner_id) END AS title,
    COALESCE(s.link_active,true) AND CASE WHEN l.kind='beat'
     THEN EXISTS(SELECT 1 FROM library_beats b WHERE b.id=l.project_id AND b.user_id=l.owner_id AND b.deleted_at IS NULL)
     ELSE EXISTS(SELECT 1 FROM library_packs p WHERE p.id=l.project_id AND p.user_id=l.owner_id AND p.deleted_at IS NULL) END AS active,
    count(e.id) FILTER (WHERE e.event='open')::int AS opens,max(e.created_at) FILTER (WHERE e.event='open') AS last_opened_at,
    count(e.id) FILTER (WHERE e.event='play')::int AS plays,max(e.created_at) FILTER (WHERE e.event='play') AS last_played_at,
    count(e.id) FILTER (WHERE e.event='download')::int AS downloads
   FROM v2_project_share_links l
   LEFT JOIN v2_project_share_settings s ON s.owner_id=l.owner_id AND s.kind=l.kind AND s.project_id=l.project_id
   LEFT JOIN v2_share_events e ON e.owner_id=l.owner_id AND e.token_hash=l.token_hash
   WHERE l.owner_id=$1 AND l.token_hash=ANY($2::text[])
   GROUP BY l.token_hash,l.owner_id,l.kind,l.project_id,s.link_active`,[owner,hashes]);
  const rows=new Map(q.rows.map(row=>[String(row.token_hash),row]));
  send(res,200,{links:(tokens as string[]).map((token,index)=>{
   const row=rows.get(hashes[index]);
   return {token,found:Boolean(row),active:row?.active===true,opens:Number(row?.opens??0),lastOpenedAt:row?.last_opened_at??null,
    plays:Number(row?.plays??0),lastPlayedAt:row?.last_played_at??null,downloads:Number(row?.downloads??0),
    item:row?{kind:row.kind,id:row.project_id,title:row.title}:null};
  })});return true;
 }

 if(parts.length<4||(parts[2]!=='beat'&&parts[2]!=='pack')||!uuid.test(parts[3])){send(res,404,{error:'Not found'});return true;}
 const kind=parts[2] as ProjectKindV2,id=parts[3].toLowerCase();
 if(parts.length===4&&req.method==='GET'){
  if(!await ownedProject(pool,owner,kind,id)){send(res,404,{error:'Project not found'});return true;}
  send(res,200,await ownerSettingsView(pool,owner,kind,id));return true;
 }
 if(parts.length===4&&req.method==='PATCH'){
  const body=await readBody(req);
  if(!body){send(res,400,{error:'Invalid link settings'});return true;}
  const out=await patchSettings(pool,owner,kind,id,body);
  send(res,out.status,out.data);return true;
 }
 if(parts.length===5&&parts[4]==='activity'&&req.method==='GET'){
  if(!await ownedProject(pool,owner,kind,id)){send(res,404,{error:'Project not found'});return true;}
  const q=await pool.query(eventSql+' WHERE e.owner_id=$1 AND e.kind=$2 AND e.project_id=$3 ORDER BY e.created_at DESC LIMIT 100',[owner,kind,id]);
  send(res,200,{items:q.rows.map(decodeEvent)});return true;
 }
 if(parts.length===5&&parts[4]==='listens'&&req.method==='GET'){
  if(!await ownedProject(pool,owner,kind,id)){send(res,404,{error:'Project not found'});return true;}
  send(res,200,await readShareListensV2(pool,{ownerId:owner,kind,projectId:id}));return true;
 }
 // T200: names and e-mails left before a download. Only the owner, only on request.
 if(parts[4]==='contacts'&&(parts.length===5&&['GET','DELETE'].includes(req.method||'')||parts.length===6&&/^[1-9]\d{0,17}$/.test(parts[5])&&req.method==='DELETE')){
  if(!await ownedProject(pool,owner,kind,id)){send(res,404,{error:'Project not found'});return true;}
  const project={ownerId:owner,kind,projectId:id};
  if(req.method==='GET'){send(res,200,await readShareContactsV2(pool,project));return true;}
  const deleted=await deleteShareContactsV2(pool,project,parts[5]??null);
  if(parts[5]&&!deleted){send(res,404,{error:'Contact not found'});return true;}
  send(res,200,{ok:true,deleted});return true;
 }
 if(parts.length===5&&parts[4]==='people'&&req.method==='POST'){
  const body=await readBody(req);
  const out=await addCollaborator(pool,owner,kind,id,body||{});
  send(res,out.status,out.data);return true;
 }
 if(parts.length===6&&parts[4]==='people'&&/^[1-9]\d{0,9}$/.test(parts[5])&&(req.method==='PATCH'||req.method==='DELETE')){
  const body=req.method==='PATCH'?await readBody(req):{};
  const permission=body?.permission;
  if(req.method==='PATCH'&&!['listen','download','edit'].includes(permission as string)){send(res,400,{error:'Invalid permission'});return true;}
  const out=await ownerTx(pool,owner,async db=>{
   if(!await ownedProject(db,owner,kind,id,true))return result(404,{error:'Project not found'});
   const changed=req.method==='PATCH'
    ?await db.query('UPDATE v2_project_collaborators SET permission=$5 WHERE owner_id=$1 AND kind=$2 AND project_id=$3 AND user_id=$4 RETURNING user_id',[owner,kind,id,Number(parts[5]),permission])
    :await db.query('DELETE FROM v2_project_collaborators WHERE owner_id=$1 AND kind=$2 AND project_id=$3 AND user_id=$4 RETURNING user_id',[owner,kind,id,Number(parts[5])]);
   if(!changed.rowCount)return result(404,{error:'Person not found'});
   if(req.method==='DELETE'){
    // Removing someone also removes a save that only their access allowed.
    await db.query(`DELETE FROM v2_public_saves s WHERE s.owner_id=$1 AND s.kind=$2 AND s.project_id=$3 AND s.user_id=$4
     AND NOT EXISTS(SELECT 1 FROM v2_public_projects pub WHERE pub.user_id=s.owner_id AND pub.kind=s.kind AND pub.project_id=s.project_id)
     AND NOT EXISTS(SELECT 1 FROM v2_project_access a WHERE a.owner_id=s.owner_id AND a.kind=s.kind AND a.project_id=s.project_id AND a.viewer_id=s.user_id)`,[owner,kind,id,Number(parts[5])]);
   }
   return result(200,await ownerSettingsView(db,owner,kind,id));
  });
  send(res,out.status,out.data);return true;
 }
 send(res,404,{error:'Not found'});return true;
}
