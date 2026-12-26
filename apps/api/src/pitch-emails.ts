// T205: 1CE Desktop > Pitch sends beats by e-mail from the user's own Gmail.
//  POST /api/desktop/emails/review     {items,to} -> what would be sent, or {status:'preparing',ready,total}
//  POST /api/desktop/emails            {id,items,to,subject,message,revision,repeat} -> the send
//  GET  /api/desktop/emails            -> {sends}: the last 50
//  GET  /api/desktop/emails/:id        -> the send, with the result of each address
//  POST /api/desktop/emails/:id/retry  {emails,confirm} -> the send
// Nothing leaves without `revision`, the proof of exactly what the person
// reviewed. The Desktop makes `id` once per review and the same id never sends
// twice. pitch-email-worker.ts sends; answers have the shape the Studio shows.
// A Desktop access token only (server.ts).
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {rateLimitExceeded} from './api-rate-limits.js';
import {EMAIL_CONNECT_REQUIRED,EMAIL_NOT_READY,EmailFailure,desktopOnly,gmailAccountV2,gmailConfigV2,gmailOpenFor,type GmailConfigV2} from './gmail-connection.js';
import {sendJson as send,readJsonObject} from './http.js';
import {EMAIL_LIMITS,emailsLeftToday} from './pitch-email-limits.js';
import {checkLinks,emailAddresses,emailItems,emailText,fail,invalid,recentEmails,reviewEmail,reviewView,sha256,uuidOf,type EmailTrackV2,type TxPoolV2} from './pitch-email-review.js';
import {emailErrorText,wakePitchEmailWorker} from './pitch-email-worker.js';
import {r2Storage,type R2Storage} from './storage.js';

export type PitchEmailDepsV2={config?:GmailConfigV2|null;storage?:()=>R2Storage|null;reviewWaitMs?:number};
const API='/api/desktop/emails';
const notFound=()=>fail(404,'email_not_found','This e-mail was not found.');
const changed=(error='Something changed since the review. Review it again.')=>fail(409,'review_changed',error);

async function sendsOf(db:QueryableV2,owner:number,id:string|null){
 const rows=(await db.query(`SELECT e.id,e.created_at,e.from_email,e.subject,e.mode,e.content_hash,
   ARRAY(SELECT t.track->>'title' FROM jsonb_array_elements(e.tracks) WITH ORDINALITY AS t(track,n) ORDER BY t.n) AS titles,
   (SELECT json_agg(json_build_object('email',r.email,'status',r.status,'at',r.status_at,'code',r.error_code) ORDER BY r.position)
    FROM v2_pitch_email_recipients r WHERE r.owner_id=e.owner_id AND r.email_id=e.id) AS recipients
  FROM v2_pitch_emails e WHERE e.owner_id=$1 AND ($2::uuid IS NULL OR e.id=$2::uuid) ORDER BY e.created_at DESC,e.id LIMIT 50`,[owner,id])).rows;
 return rows.map(row=>{
  const recipients=((row.recipients??[]) as {email:string;status:string;at:string;code:string|null}[])
   .map(({email,status,at,code})=>({email,status,at:new Date(at).toISOString(),code,error:emailErrorText(code)}));
  return {hash:String(row.content_hash),view:{id:String(row.id),createdAt:new Date(row.created_at as string|Date).toISOString(),from:String(row.from_email),subject:String(row.subject),
   mode:String(row.mode),titles:row.titles as string[],done:!recipients.some(({status})=>status==='queued'||status==='sending'),recipients}};
 });
}
async function oneSend(db:QueryableV2,owner:number,id:string){
 const found=(await sendsOf(db,owner,id))[0];
 if(!found)throw notFound();
 return found.view;
}

/** One change at a time per account: the daily limit and "already sent" are read and written together. */
async function locked<T>(pool:TxPoolV2,owner:number,work:(db:QueryableV2)=>Promise<T>):Promise<T>{
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  await db.query('SELECT pg_advisory_xact_lock(205,$1::int)',[owner]);
  const value=await work(db);
  await db.query('COMMIT');
  return value;
 }catch(error){
  try{await db.query('ROLLBACK');}catch{}
  throw error;
 }finally{db.release();}
}
async function underDailyLimit(db:QueryableV2,owner:number,count:number){
 const left=await emailsLeftToday(db,owner);
 if(count>left)throw fail(429,'email_limit',left?`You can send ${left} more e-mail${left===1?'':'s'} today.`:`You reached the limit of ${EMAIL_LIMITS.perDay} e-mails in 24 hours. Try again later.`);
}
async function notTooFast(pool:QueryableV2,scope:string,owner:number,limit:number){
 if(await rateLimitExceeded(pool,scope,owner,limit,10))throw new EmailFailure(429,{error:'Too many tries. Wait a few minutes.',code:'too_many_requests'});
}

async function create(pool:TxPoolV2,owner:number,body:Record<string,unknown>,deps:Required<PitchEmailDepsV2>){
 const id=uuidOf(body.id),items=emailItems(body.items),to=emailAddresses(body.to),{subject,message}=emailText(body);
 if(!id)throw invalid('Review the e-mail before sending.');
 if(!to.length)throw invalid('Type at least one e-mail address.');
 const revision=typeof body.revision==='string'&&/^[0-9a-f]{64}$/.test(body.revision)?body.revision:null;
 if(!revision)throw invalid('Review the e-mail before sending.');
 const hash=sha256([items,to,subject,message,revision]);
 // A double click or a repeated call after a lost answer finds the same send.
 const same=async(db:QueryableV2)=>{
  const found=(await sendsOf(db,owner,id))[0];
  if(found&&found.hash!==hash)throw fail(409,'email_id_used','This e-mail was already sent with other content. Review it again.');
  return found?.view??null;
 };
 const sent=await same(pool);
 if(sent)return sent;
 await notTooFast(pool,'email-send',owner,30);
 const review=await reviewEmail(pool,deps.storage(),deps.config,owner,items,to,deps.reviewWaitMs);
 if('ready' in review||review.revision!==revision)throw changed();
 const beatIds=review.tracks.map(track=>track.beatId);
 await locked(pool,owner,async db=>{
  if(await same(db))return;
  if(body.repeat!==true){
   const recent=(await recentEmails(db,owner,to,beatIds))[0];
   if(recent)throw fail(409,'already_sent',`You already sent "${recent.titles[0]}"${recent.titles.length>1?` and ${recent.titles.length-1} more`:''} to ${recent.email} in the last 30 days.`);
  }
  await underDailyLimit(db,owner,to.length);
  await db.query(`INSERT INTO v2_pitch_emails(owner_id,id,content_hash,google_account_id,from_email,from_name,subject,message,mode,tracks,beat_ids)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::uuid[])`,
  [owner,id,hash,review.account.accountId,review.account.email,review.fromName,subject,message,review.mode,JSON.stringify(review.tracks),beatIds]);
  await db.query(`INSERT INTO v2_pitch_email_recipients(owner_id,email_id,position,email)
   SELECT $1,$2,t.n,t.email FROM unnest($3::text[]) WITH ORDINALITY AS t(email,n)`,[owner,id,to]);
 });
 wakePitchEmailWorker();
 return oneSend(pool,owner,id);
}

/** Only what was not sent; an address Gmail may have taken needs the person's own confirmation. */
async function retry(pool:TxPoolV2,owner:number,id:string,body:Record<string,unknown>,{config}:Required<PitchEmailDepsV2>){
 const emails=emailAddresses(body.emails);
 if(!emails.length)throw invalid('Choose at least one address.');
 if(!gmailOpenFor(config,owner))throw new EmailFailure(503,EMAIL_NOT_READY);
 await notTooFast(pool,'email-send',owner,30);
 await locked(pool,owner,async db=>{
  const job=(await db.query('SELECT google_account_id,mode,tracks FROM v2_pitch_emails WHERE owner_id=$1 AND id=$2 FOR UPDATE',[owner,id])).rows[0];
  if(!job)throw notFound();
  const rows=(await db.query('SELECT email,status FROM v2_pitch_email_recipients WHERE owner_id=$1 AND email_id=$2 AND email=ANY($3::text[]) FOR UPDATE',[owner,id,emails])).rows;
  if(rows.length!==emails.length)throw invalid('One of the addresses is not in this e-mail.');
  const again=rows.filter(row=>row.status==='failed'||row.status==='unknown');
  if(!again.length)return;
  if(body.confirm!==true&&again.some(row=>row.status==='unknown'))
   throw fail(409,'email_unconfirmed','This one may have been sent. Look in Gmail > Sent, then confirm to send it again.');
  const account=await gmailAccountV2(db,owner);
  if(!account)throw new EmailFailure(409,EMAIL_CONNECT_REQUIRED);
  if(account.accountId!==job.google_account_id)throw changed('Another Gmail is connected now. Review and send it again.');
  if(job.mode==='links')await checkLinks(db,owner,job.tracks as EmailTrackV2[],track=>track.title);
  await underDailyLimit(db,owner,again.length);
  await db.query(`UPDATE v2_pitch_email_recipients SET status='queued',error_code=NULL,attempts=attempts+1,queued_at=now(),status_at=now()
   WHERE owner_id=$1 AND email_id=$2 AND email=ANY($3::text[])`,[owner,id,again.map(row=>row.email)]);
 });
 wakePitchEmailWorker();
 return oneSend(pool,owner,id);
}

async function route(req:IncomingMessage,path:string,pool:TxPoolV2,owner:number,deps:Required<PitchEmailDepsV2>):Promise<unknown>{
 const [id,action]=path.split('/').slice(1),known=path===''||path==='/review'||uuidOf(id)!==null&&(path==='/'+id||action==='retry'&&path===`/${id}/retry`);
 if(!known)throw fail(404,'email_not_found','Not found');
 const post=path==='/review'||action==='retry';
 if(req.method==='GET'&&!post)return id?oneSend(pool,owner,uuidOf(id)!):{sends:(await sendsOf(pool,owner,null)).map(({view})=>view)};
 if(req.method!=='POST'||(id&&!post))throw new EmailFailure(405,{error:'Method not allowed',code:'method_not_allowed'});
 const body=await readJsonObject(req,65_536);
 if(!body)throw invalid('Invalid request');
 if(path==='')return create(pool,owner,body,deps);
 if(action==='retry')return retry(pool,owner,uuidOf(id)!,body,deps);
 const items=emailItems(body.items),to=emailAddresses(body.to??[]);
 await notTooFast(pool,'email-review',owner,300);
 const review=await reviewEmail(pool,deps.storage(),deps.config,owner,items,to,deps.reviewWaitMs);
 return 'ready' in review?{status:'preparing',...review}:reviewView(pool,owner,review);
}

/** `desktopUserId` is the account of a live Desktop access token (server.ts), else null. */
export async function handlePitchEmailsV2(
 req:IncomingMessage,res:ServerResponse,pathname:string,pool:TxPoolV2,desktopUserId:number|null,
 {config=gmailConfigV2(),storage=r2Storage,reviewWaitMs=2_000}:PitchEmailDepsV2={}
):Promise<boolean>{
 if(pathname!==API&&!pathname.startsWith(API+'/'))return false;
 if(!desktopOnly(req,res,desktopUserId))return true;
 try{send(res,200,await route(req,pathname.slice(API.length),pool,desktopUserId,{config,storage,reviewWaitMs}));}
 catch(error){
  if(!(error instanceof EmailFailure))throw error;
  send(res,error.status,error.body);
 }
 return true;
}
