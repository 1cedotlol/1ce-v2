// T123 upload portal: a folder owner shares a link; people without an account
// send MP3/WAV into that folder. Files go to the owner's private R2 storage
// through the same reserve -> signed PUT -> verify path as owner uploads, so
// type checks (extension, MIME, magic bytes) and the owner's quota apply.
// A ZIP is opened in the sender's browser; only its MP3/WAV tracks arrive here.
// Owner routes (session, folder owner only):
//   GET|PATCH /api/library/folders/:id/portal
//   POST|DELETE /api/library/folders/:id/portal/links
// Public routes (no account; link token + per-submission ticket):
//   GET  /api/public/portal/:token
//   POST /api/public/portal/:token/submissions
//   POST /api/public/portal/:token/submissions/:sid/files
//   POST /api/public/portal/:token/submissions/:sid/files/:fileId/complete
//   POST /api/public/portal/:token/submissions/:sid/finish
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {isIP} from 'node:net';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {S3Client} from '@aws-sdk/client-s3';
import type {getSignedUrl} from '@aws-sdk/s3-request-presigner';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {rateLimitExceeded} from './api-rate-limits.js';
import {accountStorageQuota} from './storage-plans.js';
import {initLibraryUploadV2,completeLibraryUploadV2,libraryStorageV2} from './library-files.js';
import {sendJson as send,readJsonObject} from './http.js';

type TxClientV2=QueryableV2&{release():void};
type TxPoolV2=QueryableV2&{connect():Promise<TxClientV2>};
type AccountV2={id:number};
type CurrentUserV2=(req:IncomingMessage)=>Promise<AccountV2|null>;
type ResultV2={status:number;data:Record<string,unknown>};
type StorageV2={s3:S3Client|null;bucket:string};
type PortalDepsV2={storageFactory?:()=>StorageV2;signUrl?:typeof getSignedUrl};
type PortalV2={folderId:string;ownerId:number;folderTitle:string;tokenHash:string;maxFileMb:number;maxSubmissionMb:number};

const MIB=1024*1024;
export const portalLimitsV2=Object.freeze({
 maxFileMb:150,maxSubmissionMb:2000,defaultFileMb:150,defaultSubmissionMb:500,
 maxFiles:50,openHours:3,maxPendingPerOwner:4,maxLinksPerFolder:20,
 // Per link token and per client IP, per hour.
 tokenSubmissions:30,ipSubmissions:10,tokenFiles:300,ipFiles:100,ipOpens:240
});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const secret=/^[A-Za-z0-9_-]{43}$/;
const email=/^[^\s@<>()"',;:]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}$/;
const audioTypes:Record<string,string>={mp3:'audio/mpeg',wav:'audio/wav'};
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
const result=(status:number,data:Record<string,unknown>):ResultV2=>({status,data});
const cleanText=(value:unknown,max:number)=>{
 if(typeof value!=='string')return '';
 const text=value.replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim();
 return text.length>max?'':text;
};
const titleFromName=(name:string)=>cleanText(name.replace(/\.[A-Za-z0-9]{1,5}$/,'').replace(/[_]+/g,' '),400).slice(0,180).trim()||'Untitled';
const gone={error:'This upload link is off or no longer exists.'};
// Senders never learn whether the owner already had a file.
const received=Object.freeze({ok:true,received:true});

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

/** One whole address as a limit key (IPv6 by /64, so one host cannot rotate inside its prefix); null when it is not one. */
function addressKey(value:string|undefined):string|null{
 const text=(value||'').trim().replace(/%.*$/,''),version=isIP(text);
 if(version!==6)return version?text:null;
 const [head,tail]=new URL('http://['+text+']/').hostname.slice(1,-1).split('::');
 const left=head?head.split(':'):[],right=tail?tail.split(':'):[];
 const groups=tail===undefined?left:[...left,...Array(8-left.length-right.length).fill('0'),...right];
 if(groups.slice(0,6).join(':')==='0:0:0:0:0:ffff') // An IPv4 address written as IPv6.
  return groups.slice(6).flatMap(group=>{const pair=parseInt(group,16);return [pair>>8,pair&255];}).join('.');
 return groups.slice(0,4).join(':')+'::/64';
}
/**
 * Client address for rate limits. X-Real-IP is the header Railway documents for
 * the visitor's address (T228). Without a usable one: the last X-Forwarded-For
 * hop, then the connection. The first hops are never used.
 */
export function portalClientIpV2(req:Pick<IncomingMessage,'headers'>&{socket?:{remoteAddress?:string}}):string{
 const real=req.headers['x-real-ip'],header=req.headers['x-forwarded-for'];
 const lastHop=(Array.isArray(header)?header.join(','):header||'').split(',').pop();
 return addressKey(Array.isArray(real)?undefined:real)||addressKey(lastHop)||addressKey(req.socket?.remoteAddress)||'unknown';
}

// ---------- Owner routes ----------
async function portalView(db:QueryableV2,owner:number,folderId:string){
 const portal=(await db.query('SELECT active,max_file_mb,max_submission_mb,(SELECT count(*)::int FROM v2_folder_portal_links l WHERE l.folder_id=p.folder_id) AS links FROM v2_folder_portals p WHERE p.folder_id=$1 AND p.owner_id=$2',[folderId,owner])).rows[0];
 const received=await db.query(`SELECT s.id,s.sender_name,s.sender_email,s.title,s.kind,s.project_id,s.status,s.created_at,
   (SELECT count(*)::int FROM v2_portal_submission_files f WHERE f.submission_id=s.id AND f.outcome='added') AS files
  FROM v2_portal_submissions s WHERE s.owner_id=$1 AND s.folder_id=$2 AND s.project_id IS NOT NULL ORDER BY s.created_at DESC LIMIT 30`,[owner,folderId]);
 return {
  portal:portal?{active:portal.active!==false,maxFileMb:Number(portal.max_file_mb),maxSubmissionMb:Number(portal.max_submission_mb),links:Number(portal.links||0)}:null,
  limits:{maxFileMb:portalLimitsV2.maxFileMb,maxSubmissionMb:portalLimitsV2.maxSubmissionMb,maxFiles:portalLimitsV2.maxFiles},
  received:received.rows.map(row=>({id:String(row.id),name:String(row.sender_name),email:row.sender_email??null,title:String(row.title),
   kind:row.kind,projectId:row.project_id,files:Number(row.files||0),status:row.status,createdAt:row.created_at}))
 };
}
const mbSetting=(value:unknown,max:number)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=1&&value<=max?value:null;

async function ownerRoutes(req:IncomingMessage,res:ServerResponse,parts:string[],pool:TxPoolV2,currentUser:CurrentUserV2):Promise<void>{
 // parts: api library folders :id portal [links]
 const user=await currentUser(req);
 if(!user){send(res,401,{error:'Not authenticated'});return;}
 const owner=Number(user.id),folderId=parts[3].toLowerCase();
 const owned=async(db:QueryableV2,lock=false)=>(await db.query('SELECT id FROM library_folders WHERE id=$1 AND user_id=$2'+(lock?' FOR UPDATE':''),[folderId,owner])).rowCount===1;
 if(parts.length===5&&req.method==='GET'){
  if(!await owned(pool)){send(res,404,{error:'Folder not found'});return;}
  send(res,200,await portalView(pool,owner,folderId));return;
 }
 if(parts.length===5&&req.method==='PATCH'){
  const body=await readBody(req);
  const active=body?.active,fileMb=body?.maxFileMb,submissionMb=body?.maxSubmissionMb;
  if(!body||(active!==undefined&&typeof active!=='boolean')||
   (fileMb!==undefined&&mbSetting(fileMb,portalLimitsV2.maxFileMb)===null)||
   (submissionMb!==undefined&&mbSetting(submissionMb,portalLimitsV2.maxSubmissionMb)===null)){
   send(res,400,{error:'Invalid portal settings'});return;
  }
  const out=await ownerTx(pool,owner,async db=>{
   if(!await owned(db,true))return result(404,{error:'Folder not found'});
   const current=(await db.query('SELECT active,max_file_mb,max_submission_mb FROM v2_folder_portals WHERE folder_id=$1 AND owner_id=$2',[folderId,owner])).rows[0];
   const next={
    active:typeof active==='boolean'?active:current?current.active!==false:true,
    file:typeof fileMb==='number'?fileMb:current?Number(current.max_file_mb):portalLimitsV2.defaultFileMb,
    submission:typeof submissionMb==='number'?submissionMb:current?Number(current.max_submission_mb):portalLimitsV2.defaultSubmissionMb
   };
   if(next.submission<next.file)return result(400,{error:'The limit per send must be at least the limit per file'});
   await db.query(`INSERT INTO v2_folder_portals(folder_id,owner_id,active,max_file_mb,max_submission_mb,updated_at) VALUES($1,$2,$3,$4,$5,now())
    ON CONFLICT(folder_id) DO UPDATE SET active=EXCLUDED.active,max_file_mb=EXCLUDED.max_file_mb,max_submission_mb=EXCLUDED.max_submission_mb,updated_at=now()
    WHERE v2_folder_portals.owner_id=EXCLUDED.owner_id`,[folderId,owner,next.active,next.file,next.submission]);
   return result(200,await portalView(db,owner,folderId));
  });
  send(res,out.status,out.data);return;
 }
 if(parts.length===6&&parts[5]==='links'&&req.method==='POST'){
  if(await rateLimitExceeded(pool,'portal-link',owner,60,60)){send(res,429,{error:'Too many new links. Try again later.'});return;}
  const token=randomBytes(32).toString('base64url');
  const out=await ownerTx(pool,owner,async db=>{
   if(!await owned(db,true))return result(404,{error:'Folder not found'});
   await db.query(`INSERT INTO v2_folder_portals(folder_id,owner_id,active,max_file_mb,max_submission_mb) VALUES($1,$2,true,$3,$4) ON CONFLICT(folder_id) DO NOTHING`,
    [folderId,owner,portalLimitsV2.defaultFileMb,portalLimitsV2.defaultSubmissionMb]);
   // Keep the newest links only; older ones stop working.
   await db.query(`DELETE FROM v2_folder_portal_links WHERE folder_id=$1 AND owner_id=$2 AND token_hash IN (
     SELECT token_hash FROM v2_folder_portal_links WHERE folder_id=$1 AND owner_id=$2 ORDER BY created_at DESC OFFSET $3)`,[folderId,owner,portalLimitsV2.maxLinksPerFolder-1]);
   await db.query('INSERT INTO v2_folder_portal_links(token_hash,folder_id,owner_id) VALUES($1,$2,$3)',[sha(token),folderId,owner]);
   return result(201,{token,...await portalView(db,owner,folderId)});
  });
  send(res,out.status,out.data);return;
 }
 if(parts.length===6&&parts[5]==='links'&&req.method==='DELETE'){
  if(!await owned(pool)){send(res,404,{error:'Folder not found'});return;}
  const removed=await pool.query('DELETE FROM v2_folder_portal_links WHERE folder_id=$1 AND owner_id=$2',[folderId,owner]);
  send(res,200,{ok:true,removed:Number(removed.rowCount||0)});return;
 }
 send(res,405,{error:'Method not allowed'});
}

// ---------- Public routes ----------
/** The single gate for senders: the link exists, the portal is on and the folder is the owner's. */
export async function resolvePortalTokenV2(db:QueryableV2,token:string):Promise<PortalV2|null>{
 if(!secret.test(token))return null;
 const tokenHash=sha(token);
 const row=(await db.query(`SELECT p.folder_id,p.owner_id,p.max_file_mb,p.max_submission_mb,f.title
  FROM v2_folder_portal_links l
  JOIN v2_folder_portals p ON p.folder_id=l.folder_id AND p.owner_id=l.owner_id AND p.active=true
  JOIN library_folders f ON f.id=p.folder_id AND f.user_id=p.owner_id
  WHERE l.token_hash=$1`,[tokenHash])).rows[0];
 const ownerId=Number(row?.owner_id);
 if(!row||!Number.isSafeInteger(ownerId)||ownerId<1)return null;
 return {folderId:String(row.folder_id),ownerId,folderTitle:String(row.title),tokenHash,
  maxFileMb:Number(row.max_file_mb)||portalLimitsV2.defaultFileMb,maxSubmissionMb:Number(row.max_submission_mb)||portalLimitsV2.defaultSubmissionMb};
}
async function limited(pool:QueryableV2,res:ServerResponse,scope:string,portal:PortalV2,ip:string,perToken:number,perIp:number):Promise<boolean>{
 if(await rateLimitExceeded(pool,scope+'-token',portal.tokenHash,perToken,60)||await rateLimitExceeded(pool,scope+'-ip',ip,perIp,60)){
  send(res,429,{error:'Too many uploads from here. Try again later.'});return true;
 }
 return false;
}
type SubmissionV2={id:string;title:string;declaredFiles:number;declaredBytes:number;kind:'beat'|'pack'|null;projectId:string|null;status:string;open:boolean};
async function openSubmission(db:QueryableV2,portal:PortalV2,submissionId:string,ticket:unknown):Promise<SubmissionV2|null>{
 if(!uuid.test(submissionId)||typeof ticket!=='string'||!secret.test(ticket))return null;
 const row=(await db.query(`SELECT id,title,declared_files,declared_bytes,kind,project_id,status,
   created_at>now()-($4::int * interval '1 hour') AS fresh
  FROM v2_portal_submissions WHERE id=$1 AND owner_id=$2 AND ticket_hash=$3 AND folder_id IS NOT DISTINCT FROM $5`,
  [submissionId,portal.ownerId,sha(ticket),portalLimitsV2.openHours,portal.folderId])).rows[0];
 if(!row)return null;
 return {id:String(row.id),title:String(row.title),declaredFiles:Number(row.declared_files),declaredBytes:Number(row.declared_bytes),
  kind:row.kind==='beat'||row.kind==='pack'?row.kind:null,projectId:row.project_id?String(row.project_id):null,
  status:String(row.status),open:row.status==='open'&&row.fresh===true};
}

/**
 * Puts one verified file into the submission's item, under the owner lock:
 * a single-file submission becomes a beat; 2+ files become a pack (created on
 * the first file). The item joins the folder and notifies the owner once.
 * Audio the owner already has (only reachable by uploading the very same
 * bytes) stays where it is: never relabeled, never added to the sender's pack.
 * The outcome is for the owner only; senders always get the same answer.
 */
async function attachFile(db:TxClientV2,portal:PortalV2,submission:SubmissionV2,file:{fileId:string;position:number;title:string}):Promise<ResultV2>{
 const owner=portal.ownerId;
 const done=(await db.query('SELECT beat_id,outcome FROM v2_portal_submission_files WHERE submission_id=$1 AND file_id=$2 FOR UPDATE',[submission.id,file.fileId])).rows[0];
 if(!done)return result(404,{error:'File not found'});
 if(done.outcome)return result(200,{ok:true,outcome:done.outcome,item:submission.projectId?{kind:submission.kind,id:submission.projectId}:null});
 const ready=await db.query("SELECT 1 FROM library_files WHERE id=$1 AND user_id=$2 AND kind='audio' AND status='ready'",[file.fileId,owner]);
 if(!ready.rowCount)return result(409,{error:'The file is not verified yet'});
 const pack=submission.declaredFiles>1;
 let kind=submission.kind,projectId=submission.projectId;
 if(projectId){
  const live=await db.query('SELECT 1 FROM '+(kind==='pack'?'library_packs':'library_beats')+' WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL',[projectId,owner]);
  if(!live.rowCount)return result(409,{error:'The owner removed this upload. Start a new one.'});
 }
 const existing=(await db.query('SELECT id,deleted_at FROM library_beats WHERE user_id=$1 AND audio_file_id=$2',[owner,file.fileId])).rows[0];
 let beatId:string|null=null,outcome:'added'|'duplicate'='added';
 if(existing){
  outcome='duplicate';
 }else{
  beatId=randomUUID();
  await db.query('INSERT INTO library_beats(id,user_id,title,audio_file_id,library_visible) VALUES($1,$2,$3,$4,$5)',[beatId,owner,file.title,file.fileId,!pack]);
 }
 let created=false;
 if(pack&&beatId){
  if(!projectId){
   projectId=randomUUID();kind='pack';created=true;
   await db.query('INSERT INTO library_packs(id,user_id,title) VALUES($1,$2,$3)',[projectId,owner,submission.title]);
  }
  await db.query('INSERT INTO library_pack_beats(pack_id,beat_id,position) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[projectId,beatId,file.position]);
 }else if(!pack&&outcome==='added'&&beatId){
  projectId=beatId;kind='beat';created=true;
 }
 if(created&&projectId&&kind){
  await db.query('UPDATE v2_portal_submissions SET kind=$2,project_id=$3 WHERE id=$1',[submission.id,kind,projectId]);
  const folder=await db.query('SELECT 1 FROM library_folders WHERE id=$1 AND user_id=$2',[portal.folderId,owner]);
  if(folder.rowCount)await db.query('INSERT INTO library_folder_items(folder_id,user_id,kind,project_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[portal.folderId,owner,kind,projectId]);
  await db.query("INSERT INTO v2_share_events(owner_id,kind,project_id,viewer_id,event) VALUES($1,$2,$3,NULL,'upload')",[owner,kind,projectId]);
  submission.kind=kind;submission.projectId=projectId;
 }
 await db.query('UPDATE v2_portal_submission_files SET beat_id=$3,outcome=$4 WHERE submission_id=$1 AND file_id=$2',[submission.id,file.fileId,beatId,outcome]);
 return result(200,{ok:true,outcome,item:projectId?{kind,id:projectId}:null});
}

async function publicRoutes(req:IncomingMessage,res:ServerResponse,parts:string[],pool:TxPoolV2,deps:PortalDepsV2):Promise<void>{
 // parts: api public portal :token [submissions [:sid [files [:fileId complete]|finish]]]
 const ip=portalClientIpV2(req as IncomingMessage&{socket?:{remoteAddress?:string}});
 const portal=await resolvePortalTokenV2(pool,parts[3]);
 if(parts.length===4&&req.method==='GET'){
  if(await rateLimitExceeded(pool,'portal-open-ip',ip,portalLimitsV2.ipOpens,60)){send(res,429,{error:'Too many requests. Try again later.'});return;}
  if(!portal){send(res,404,gone);return;}
  const owner=(await pool.query('SELECT username,name FROM account_users WHERE id=$1',[portal.ownerId])).rows[0];
  send(res,200,{folder:{title:portal.folderTitle},owner:{username:owner?.username??null,name:owner?.name??null},
   limits:{maxFileMb:portal.maxFileMb,maxSubmissionMb:portal.maxSubmissionMb,maxFiles:portalLimitsV2.maxFiles,types:['mp3','wav','zip']}});
  return;
 }
 if(req.method!=='POST'||parts[4]!=='submissions'){send(res,404,{error:'Not found'});return;}
 if(!portal){send(res,404,gone);return;}
 const body=await readBody(req);
 if(!body){send(res,400,{error:'Invalid request'});return;}
 const maxFile=portal.maxFileMb*MIB,maxSubmission=portal.maxSubmissionMb*MIB;

 if(parts.length===5){
  const name=cleanText(body.name,60),mail=body.email==null||body.email===''?null:cleanText(body.email,254);
  if(!name){send(res,400,{error:'Enter your name (up to 60 characters)'});return;}
  if(mail!==null&&!email.test(mail)){send(res,400,{error:'Enter a valid e-mail or leave it empty'});return;}
  const files=Array.isArray(body.files)?body.files:null;
  if(!files||files.length<1||files.length>portalLimitsV2.maxFiles){send(res,400,{error:'Send 1 to '+portalLimitsV2.maxFiles+' MP3/WAV files'});return;}
  let total=0;
  for(const value of files){
   const item=value&&typeof value==='object'?value as Record<string,unknown>:{};
   const ext=typeof item.name==='string'?item.name.toLowerCase().split('.').pop()||'':'';
   if(!audioTypes[ext]){send(res,415,{error:'Only MP3 and WAV files (or a ZIP with them)'});return;}
   if(typeof item.size!=='number'||!Number.isSafeInteger(item.size)||item.size<=0){send(res,400,{error:'Invalid file size'});return;}
   if(item.size>maxFile){send(res,413,{error:'Each file can have up to '+portal.maxFileMb+' MB'});return;}
   total+=item.size;
  }
  if(total>maxSubmission){send(res,413,{error:'One send can have up to '+portal.maxSubmissionMb+' MB'});return;}
  if(await limited(pool,res,'portal-submission',portal,ip,portalLimitsV2.tokenSubmissions,portalLimitsV2.ipSubmissions))return;
  // Fail early, without saying how much space the owner has, when it cannot fit.
  const used=await pool.query(`SELECT COALESCE(sum(byte_size) FILTER (WHERE status='ready' OR
    (status='pending' AND created_at>now()-interval '30 minutes')),0)::text AS reserved FROM library_files WHERE user_id=$1`,[portal.ownerId]);
  if(Number(used.rows[0]?.reserved||0)+total>await accountStorageQuota(pool,portal.ownerId)){
   send(res,507,{error:'This folder cannot receive files right now. Ask the owner to free up space.'});return;
  }
  const fallback=files.length===1?'':'Files from '+name;
  const title=cleanText(body.title,180)||fallback||titleFromName(String((files[0] as {name:string}).name));
  const id=randomUUID(),ticket=randomBytes(32).toString('base64url');
  await pool.query(`INSERT INTO v2_portal_submissions(id,folder_id,owner_id,ticket_hash,sender_name,sender_email,title,declared_files,declared_bytes)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[id,portal.folderId,portal.ownerId,sha(ticket),name,mail,title,files.length,total]);
  send(res,201,{id,ticket,expiresInHours:portalLimitsV2.openHours});return;
 }

 const submission=await openSubmission(pool,portal,parts[5],body.ticket);
 if(!submission){send(res,404,{error:'Upload not found. Start again.'});return;}
 if(!submission.open){send(res,410,{error:'This upload is closed. Start a new one.'});return;}
 const storage=(deps.storageFactory||libraryStorageV2)();
 if(!storage.s3){send(res,503,{error:'Storage is not configured'});return;}
 const uploadDeps={pool,s3:storage.s3,bucket:storage.bucket,signUrl:deps.signUrl};

 if(parts.length===7&&parts[6]==='files'){
  const name=typeof body.name==='string'?body.name:'';
  const ext=name.toLowerCase().split('.').pop()||'';
  const size=body.size,position=body.position;
  if(!audioTypes[ext]||body.contentType!==audioTypes[ext]){send(res,415,{error:'Only MP3 and WAV files'});return;}
  if(typeof size!=='number'||!Number.isSafeInteger(size)||size<=0){send(res,400,{error:'Invalid file size'});return;}
  if(size>maxFile){send(res,413,{error:'Each file can have up to '+portal.maxFileMb+' MB'});return;}
  if(typeof position!=='number'||!Number.isSafeInteger(position)||position<0||position>=submission.declaredFiles){send(res,400,{error:'Invalid file position'});return;}
  if(await limited(pool,res,'portal-file',portal,ip,portalLimitsV2.tokenFiles,portalLimitsV2.ipFiles))return;
  const sent=(await pool.query(`SELECT count(*)::int AS files,COALESCE(sum(byte_size),0)::text AS bytes,bool_or(position=$2) AS taken
   FROM v2_portal_submission_files WHERE submission_id=$1`,[submission.id,position])).rows[0];
  if(sent?.taken){send(res,409,{error:'This file was already sent'});return;}
  if(Number(sent?.files||0)>=submission.declaredFiles){send(res,413,{error:'This upload already has all its files'});return;}
  if(Number(sent?.bytes||0)+size>Math.min(submission.declaredBytes,maxSubmission)){send(res,413,{error:'One send can have up to '+portal.maxSubmissionMb+' MB'});return;}
  // Leave room for the owner's own uploads: senders share a few pending slots.
  const pending=await pool.query(`SELECT count(*)::int AS total FROM v2_portal_submission_files sf JOIN library_files f ON f.id=sf.file_id
   WHERE f.user_id=$1 AND f.status='pending' AND f.created_at>now()-interval '30 minutes'`,[portal.ownerId]);
  if(Number(pending.rows[0]?.total||0)>=portalLimitsV2.maxPendingPerOwner){send(res,429,{error:'Many people are sending files right now. Try again in a minute.'});return;}
  const out=await initLibraryUploadV2(uploadDeps,portal.ownerId,{kind:'audio',name:name.slice(-240),contentType:body.contentType,size,sha256:body.sha256},{initScope:'portal-upload-init',allowReuse:false});
  if(out.status===429&&out.data.error==='Account upload quota reached'){send(res,507,{error:'This folder cannot receive files right now. Ask the owner to free up space.'});return;}
  if(out.status!==200){send(res,out.status,out.data);return;}
  const fileId=String(out.data.id);
  const claimed=await pool.query(`INSERT INTO v2_portal_submission_files(submission_id,file_id,position,title,byte_size) VALUES($1,$2,$3,$4,$5)
   ON CONFLICT DO NOTHING RETURNING file_id`,[submission.id,fileId,position,titleFromName(name),size]);
  if(!claimed.rowCount){send(res,409,{error:'This file is already in this upload'});return;}
  // Always a fresh reservation: the sender must PUT the bytes, whatever the hash.
  if(typeof out.data.uploadUrl!=='string')throw Error('Portal upload reservation without a signed URL');
  send(res,200,{fileId,uploadUrl:out.data.uploadUrl,expiresIn:out.data.expiresIn??null});return;
 }

 if(parts.length===9&&parts[6]==='files'&&/^[1-9]\d{0,15}$/.test(parts[7])&&parts[8]==='complete'){
  const fileId=parts[7];
  const row=(await pool.query('SELECT position,title,byte_size FROM v2_portal_submission_files WHERE submission_id=$1 AND file_id=$2',[submission.id,fileId])).rows[0];
  if(!row){send(res,404,{error:'File not found'});return;}
  const verified=await completeLibraryUploadV2(uploadDeps,portal.ownerId,fileId,{completeScope:'portal-upload-complete'});
  if(verified.status!==200){send(res,verified.status,verified.data);return;}
  // Identical audio finished by another upload resolves to that file's id (the
  // pending row, and with it this claim, is discarded): claim the ready file.
  const readyId=String(verified.data.id);
  if(readyId!==fileId){
   await pool.query('DELETE FROM v2_portal_submission_files WHERE submission_id=$1 AND file_id=$2',[submission.id,fileId]);
   const moved=await pool.query(`INSERT INTO v2_portal_submission_files(submission_id,file_id,position,title,byte_size) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT DO NOTHING RETURNING file_id`,[submission.id,readyId,Number(row.position),String(row.title),Number(row.byte_size)]);
   if(!moved.rowCount){send(res,200,received);return;}
  }
  const out=await ownerTx(pool,portal.ownerId,db=>attachFile(db,portal,submission,{fileId:readyId,position:Number(row.position),title:String(row.title)}));
  // New or already in the owner's library: the sender sees the same answer.
  send(res,out.status,out.status===200?received:out.data);return;
 }

 if(parts.length===7&&parts[6]==='finish'){
  const counts=(await pool.query(`SELECT count(*) FILTER (WHERE outcome IS NOT NULL)::int AS received
   FROM v2_portal_submission_files WHERE submission_id=$1`,[submission.id])).rows[0];
  await pool.query("UPDATE v2_portal_submissions SET status='done',finished_at=now() WHERE id=$1 AND status='open'",[submission.id]);
  send(res,200,{ok:true,received:Number(counts?.received||0)});return;
 }
 send(res,404,{error:'Not found'});
}

export async function handleUploadPortal(req:IncomingMessage,res:ServerResponse,pathname:string,pool:TxPoolV2,currentUser:CurrentUserV2,deps:PortalDepsV2={}):Promise<boolean>{
 const parts=pathname.split('/').filter(Boolean);
 const owner=parts[0]==='api'&&parts[1]==='library'&&parts[2]==='folders'&&uuid.test(parts[3]||'')&&parts[4]==='portal'&&(parts.length===5||(parts.length===6&&parts[5]==='links'));
 const visitor=parts[0]==='api'&&parts[1]==='public'&&parts[2]==='portal'&&parts.length>=4;
 if(!owner&&!visitor)return false;
 if(owner)await ownerRoutes(req,res,parts,pool,currentUser);
 else await publicRoutes(req,res,parts,pool,deps);
 return true;
}
