// T205: sends the e-mails the person reviewed (pitch-emails.ts), one message per
// address, from their own Gmail. Each address is claimed in the database before
// its message leaves, so two servers or a restart never send it twice. When it is
// not certain whether Gmail took a message the result is `unknown`, and only the
// person can ask for it again.
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {GetObjectCommand} from '@aws-sdk/client-s3';
import {buildEmail,encodeAttachments,type EmailLinkV2,type EncodedAttachmentsV2} from './email-message.js';
import {EmailFailure,gmailAccessV2,gmailConfigV2,gmailOpenFor,type GmailConfigV2} from './gmail-connection.js';
import {hash,rateLimited,record} from './google-oauth.js';
import {emailLinkToken,type EmailTrackV2,type TxPoolV2} from './pitch-email-review.js';
import {isR2ReadableBody} from './r2-body.js';
import {redactSensitiveLogText} from './safe-logs.js';
import {r2Storage,type R2Storage} from './storage.js';
import {exactly} from './zip-stream.js';

export type EmailWorkerDepsV2={config:GmailConfigV2|null;webOrigin:string;http?:typeof fetch;storage?:()=>R2Storage|null};
type JobV2={ownerId:number;id:string;accountId:string;from:{name:string;email:string};subject:string;message:string;tracks:EmailTrackV2[];attachments:EncodedAttachmentsV2|null};
type ResultV2={status:'sent'|'failed'|'unknown';code:string|null;messageId?:string|null};

const SEND_URL='https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media';
const SEND_MS=120_000,LANES=2;
const ERRORS:Record<string,string>={
 email_rejected:'Gmail did not accept this address. Check it.',
 gmail_limit:"Gmail's sending limit was reached. Try again later.",
 gmail_unavailable:'Gmail is not responding. Try again.',
 email_connect_required:'Connect Gmail again, then try again.',
 email_file_missing:'One of the beats changed or was deleted. Review and send it again.',
 email_expired:'It waited too long and was not sent. Try again.',
 email_unconfirmed:'We could not confirm this one. Look in Gmail > Sent before sending again.'
};
/** The text for the screen of one address' result. */
export const emailErrorText=(code:string|null)=>code===null?null:ERRORS[code]??ERRORS.gmail_unavailable;

const failed=(code:string):ResultV2=>({status:'failed',code});
const UNCONFIRMED:ResultV2={status:'unknown',code:'email_unconfirmed'};
const logFailure=(what:string,error:unknown)=>console.error(what,redactSensitiveLogText(error instanceof Error?error.message:String(error)));

/** Nothing reached Google: the connection itself was never made. */
function neverLeft(error:unknown):boolean{
 for(let at:unknown=error,depth=0;at instanceof Error&&depth<4;at=at.cause,depth++)
  if(['ENOTFOUND','EAI_AGAIN','ECONNREFUSED','EHOSTUNREACH','ENETUNREACH','UND_ERR_CONNECT_TIMEOUT'].includes(String((at as NodeJS.ErrnoException).code)))return true;
 return false;
}
function reasonIs(body:unknown,reason:RegExp):boolean{
 const errors=record(body)&&record(body.error)&&Array.isArray(body.error.errors)?body.error.errors:[];
 return errors.some(item=>record(item)&&typeof item.reason==='string'&&reason.test(item.reason));
}
/** One upload to Gmail; `retryToken` when Google says the access token ended. */
async function upload(http:typeof fetch,token:string,raw:Buffer):Promise<ResultV2|'retryToken'>{
 let response:Response;
 try{response=await http(SEND_URL,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'message/rfc822'},body:raw as Uint8Array<ArrayBuffer>,redirect:'error',signal:AbortSignal.timeout(SEND_MS)});}
 catch(error){return neverLeft(error)?failed('gmail_unavailable'):UNCONFIRMED;}
 const body:unknown=await response.json().catch(()=>null);
 if(response.ok)return {status:'sent',code:null,messageId:record(body)&&typeof body.id==='string'?body.id.slice(0,200):null};
 if(response.status>=500)return UNCONFIRMED;
 if(response.status===401)return 'retryToken';
 if(response.status===400)return failed(reasonIs(body,/^failedPrecondition$/)?'gmail_unavailable':'email_rejected');
 if(response.status===429||response.status===403&&rateLimited(body))return failed('gmail_limit');
 return failed(response.status===403&&reasonIs(body,/insufficientPermissions/)?'email_connect_required':'gmail_unavailable');
}

async function loadJob(pool:TxPoolV2,storage:R2Storage|null,ownerId:number,id:string):Promise<JobV2|ResultV2>{
 const row=(await pool.query('SELECT google_account_id,from_email,from_name,subject,message,mode,tracks FROM v2_pitch_emails WHERE owner_id=$1 AND id=$2',[ownerId,id])).rows[0];
 if(!row)return failed('email_file_missing');
 const tracks=row.tracks as EmailTrackV2[];
 let attachments:EncodedAttachmentsV2|null=null;
 if(row.mode==='attachments'){
  if(!storage)return failed('email_file_missing');
  try{
   const files=[];
   for(const track of tracks){
    const chunks:Uint8Array[]=[];
    for await(const chunk of exactly({size:track.bytes,open:async()=>{
     const body=(await storage.s3.send(new GetObjectCommand({Bucket:storage.bucket,Key:track.objectKey})) as {Body?:unknown}).Body;
     if(!isR2ReadableBody(body))throw Error('Storage unavailable');
     return body;
    }}))chunks.push(chunk);
    files.push({fileName:track.fileName,bytes:Buffer.concat(chunks)});
   }
   attachments=encodeAttachments(files);
  }catch(error){logFailure('Pitch e-mail files were not read:',error);return failed('email_file_missing');}
 }
 return {ownerId,id,accountId:String(row.google_account_id),from:{name:String(row.from_name),email:String(row.from_email)},subject:String(row.subject),message:String(row.message),tracks,attachments};
}
/** Every beat is still in the library with the audio that was reviewed. */
async function stillThere(db:QueryableV2,job:JobV2):Promise<boolean>{
 const live=(await db.query(`SELECT count(*)::int AS n FROM library_beats b JOIN unnest($2::uuid[],$3::bigint[]) AS t(id,audio) ON t.id=b.id AND t.audio=b.audio_file_id
  WHERE b.user_id=$1 AND b.deleted_at IS NULL`,[job.ownerId,job.tracks.map(track=>track.beatId),job.tracks.map(track=>track.audioFileId)])).rows[0];
 return Number(live?.n)===job.tracks.length;
}
/** One download link per track; null when a project is no longer in the library. */
async function trackLinks(pool:TxPoolV2,job:JobV2,to:string,config:GmailConfigV2,webOrigin:string):Promise<EmailLinkV2[]|null>{
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  // Same lock as Trash, so a link is never left for a deleted project.
  await db.query('SELECT pg_advisory_xact_lock($1::bigint)',[job.ownerId]);
  for(const track of new Map(job.tracks.map(item=>[item.kind+item.projectId,item])).values()){
   const token=hash(emailLinkToken(config.encryptionSecret,job.ownerId,job.id,to,track));
   await db.query(`INSERT INTO v2_project_share_links(token_hash,owner_id,kind,project_id,recipient)
    SELECT $1,$2,$3,p.id,$5 FROM ${track.kind==='pack'?'library_packs':'library_beats'} p WHERE p.id=$4 AND p.user_id=$2 AND p.deleted_at IS NULL
    ON CONFLICT(token_hash) DO NOTHING`,[token,job.ownerId,track.kind,track.projectId,to.slice(0,80)]);
   if(!(await db.query('SELECT 1 FROM v2_project_share_links WHERE token_hash=$1 AND owner_id=$2',[token,job.ownerId])).rows[0]){await db.query('ROLLBACK');return null;}
  }
  await db.query('COMMIT');
 }catch(error){
  try{await db.query('ROLLBACK');}catch{}
  throw error;
 }finally{db.release();}
 return job.tracks.map(track=>({title:track.title,url:`${webOrigin}/d/${emailLinkToken(config.encryptionSecret,job.ownerId,job.id,to,track)}/${track.beatId}`}));
}

async function deliver(pool:TxPoolV2,job:JobV2,to:string,config:GmailConfigV2,{http=fetch,webOrigin}:EmailWorkerDepsV2):Promise<ResultV2>{
 if(!gmailOpenFor(config,job.ownerId))return failed('gmail_unavailable');
 if(!await stillThere(pool,job))return failed('email_file_missing');
 const links=job.attachments?undefined:await trackLinks(pool,job,to,config,webOrigin);
 if(links===null)return failed('email_file_missing');
 const raw=buildEmail({from:job.from,to,subject:job.subject,message:job.message,links},job.attachments);
 for(const fresh of [false,true]){
  let access;
  try{access=await gmailAccessV2(pool,job.ownerId,config,http,fresh);}
  catch(error){
   if(!(error instanceof EmailFailure))throw error;
   return failed(error.status===409?'email_connect_required':'gmail_unavailable');
  }
  // The person reviewed one sender: another account never sends in its place.
  if(access.accountId!==job.accountId)return failed('email_connect_required');
  const result=await upload(http,access.token,raw);
  if(result!=='retryToken')return result;
 }
 return failed('email_connect_required');
}

type ClaimV2={ownerId:number;id:string;email:string;attempts:number};
/** Takes the next address, first of the e-mail whose files are already loaded. */
async function claim(db:QueryableV2,current:JobV2|null):Promise<ClaimV2|null>{
 const row=(await db.query(`UPDATE v2_pitch_email_recipients r SET status='sending',status_at=now() FROM (
   SELECT owner_id,email_id,email FROM v2_pitch_email_recipients WHERE status='queued' AND queued_at>now()-interval '15 minutes'
   ORDER BY (owner_id=$1::int AND email_id=$2::uuid) DESC NULLS LAST,queued_at,position LIMIT 1 FOR UPDATE SKIP LOCKED) next
  WHERE r.owner_id=next.owner_id AND r.email_id=next.email_id AND r.email=next.email RETURNING r.owner_id,r.email_id,r.email,r.attempts`,[current?.ownerId??null,current?.id??null])).rows[0];
 return row?{ownerId:Number(row.owner_id),id:String(row.email_id),email:String(row.email),attempts:Number(row.attempts)}:null;
}
/** The result must not be lost: without it the person cannot know what was sent. */
async function save(db:QueryableV2,taken:ClaimV2,result:ResultV2):Promise<void>{
 for(let left=3;;left--){
  try{
   await db.query(`UPDATE v2_pitch_email_recipients SET status=$5,error_code=$6,gmail_message_id=$7,status_at=now()
    WHERE owner_id=$1 AND email_id=$2 AND email=$3 AND attempts=$4 AND status IN ('sending','unknown')`,
   [taken.ownerId,taken.id,taken.email,taken.attempts,result.status,result.code,result.messageId??null]);
   return;
  }catch(error){
   if(left<=1)throw error;
   await new Promise(next=>setTimeout(next,1000));
  }
 }
}

/** Sends everything that waits, one address at a time. */
export async function runPitchEmails(pool:TxPoolV2,deps:EmailWorkerDepsV2):Promise<number>{
 const {config}=deps;let job:JobV2|null=null,done=0;
 if(!config)return 0;
 for(let taken=await claim(pool,null);taken;taken=await claim(pool,job)){
  let result:ResultV2;
  try{
   if(job?.id!==taken.id||job.ownerId!==taken.ownerId){
    job=null;
    const loaded=await loadJob(pool,(deps.storage??r2Storage)(),taken.ownerId,taken.id);
    if('status' in loaded){await save(pool,taken,loaded);done++;continue;}
    job=loaded;
   }
   result=await deliver(pool,job,taken.email,config,deps);
  }catch(error){
   // `upload` never throws, so nothing was sent.
   logFailure('Pitch e-mail was not sent:',error);result=failed('gmail_unavailable');
  }
  await save(pool,taken,result);done++;
 }
 return done;
}

/** Ends what waited too long, says when a send was cut in the middle, and forgets e-mails after 90 days. */
export async function sweepPitchEmails(db:QueryableV2):Promise<void>{
 await db.query(`UPDATE v2_pitch_email_recipients SET status='failed',error_code='email_expired',status_at=now() WHERE status='queued' AND queued_at<=now()-interval '15 minutes'`);
 await db.query(`UPDATE v2_pitch_email_recipients SET status='unknown',error_code='email_unconfirmed',status_at=now() WHERE status='sending' AND status_at<now()-interval '10 minutes'`);
 await db.query(`DELETE FROM v2_pitch_emails WHERE created_at<now()-interval '90 days'`);
}

const lanes=new Set<()=>void>();
/** Called right after a send is saved; the timer below finds anything it misses. */
export const wakePitchEmailWorker=()=>{for(const wake of lanes)wake();};
/** Runs at start, once a minute and when an e-mail is created; returns the stop function. */
export function startPitchEmailWorker(pool:TxPoolV2,deps:EmailWorkerDepsV2={config:gmailConfigV2(),webOrigin:process.env.WEB_ORIGIN||'http://localhost:5173'}):()=>void{
 const own=Array.from({length:LANES},()=>{
  let busy=false,again=false;
  return async function wake():Promise<void>{
   if(busy){again=true;return;}
   busy=true;
   try{do{again=false;await runPitchEmails(pool,deps);}while(again);}
   catch(error){logFailure('Pitch e-mail worker failed:',error);}
   finally{busy=false;}
  };
 });
 const run=()=>{void sweepPitchEmails(pool).catch(error=>logFailure('Pitch e-mail retention failed:',error)).then(()=>{for(const wake of own)void wake();});};
 for(const wake of own)lanes.add(wake);
 run();
 const timer=setInterval(run,60_000);timer.unref();
 return()=>{clearInterval(timer);for(const wake of own)lanes.delete(wake);};
}
