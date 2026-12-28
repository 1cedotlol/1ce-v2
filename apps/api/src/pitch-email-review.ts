// T205: what an e-mail from Pitch would carry, before anything is sent: the
// addresses, the MP3 of each chosen beat (never a WAV, T206) and whether they go
// attached or as one download link per track. The review and the worker
// (pitch-email-worker.ts) read the same rules here. Nothing in this file sends.
import {createHash,createHmac} from 'node:crypto';
import type {ProjectKindV2,QueryableV2} from '../../../packages/shared/contracts.js';
import {attachmentSize} from './email-message.js';
import {EMAIL_CONNECT_REQUIRED,EMAIL_NOT_READY,EmailFailure,gmailAccountV2,gmailOpenFor,type GmailConfigV2} from './gmail-connection.js';
import {EMAIL_LIMITS,emailsLeftToday} from './pitch-email-limits.js';
import {downloadableTracksV2,readShareSettingsV2,safeFileName} from './project-sharing.js';
import {publicMp3} from './public-audio.js';
import type {R2Storage} from './storage.js';

export type TxPoolV2=QueryableV2&{connect():Promise<QueryableV2&{release():void}>};
export type EmailModeV2='attachments'|'links';
type ItemV2={kind:ProjectKindV2;id:string};
export type EmailTrackV2={beatId:string;title:string;fileName:string;bytes:number;objectKey:string;audioFileId:number;kind:ProjectKindV2;projectId:string};
export type EmailReviewV2={account:{accountId:string;email:string};fromName:string;to:string[];mode:EmailModeV2;tracks:EmailTrackV2[];
 leftOut:string[];subject:string;message:string;revision:string};

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const word="[a-z0-9!#$%&'*+/=?^_`{|}~-]+";
const address=new RegExp(`^(?=.{1,64}@)${word}(?:\\.${word})*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$`);
/** iCloud Mail refuses anything above 20 MB; Gmail and Outlook take a little more. */
const MAX_EMAIL_BYTES=20_000_000,TEXT_BYTES=65_536;
const REVIEW_WAIT_MS=2_000;

export const sha256=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const fail=(status:number,code:string,error:string)=>new EmailFailure(status,{error,code});
export const invalid=(error:string)=>fail(400,'email_invalid',error);
export const oneLine=(value:unknown,limit:number)=>[...String(value??'').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g,' ').replace(/\s+/g,' ').trim()].slice(0,limit).join('');
export const uuidOf=(value:unknown)=>{const id=typeof value==='string'?value.toLowerCase():'';return uuid.test(id)?id:null;};

/** Lower case, each address once, in the order they were typed. */
export function emailAddresses(value:unknown):string[]{
 if(!Array.isArray(value)||value.length>100)throw invalid('Check the e-mail addresses.');
 const out=new Set<string>();
 for(const item of value){
  const email=typeof item==='string'?item.trim().toLowerCase():'';
  if(email.length>254||!address.test(email))throw invalid(`"${oneLine(item,80)}" is not a valid e-mail address.`);
  out.add(email);
 }
 if(out.size>EMAIL_LIMITS.recipients)throw invalid(`Send to up to ${EMAIL_LIMITS.recipients} addresses at a time.`);
 return [...out];
}
export function emailItems(value:unknown):ItemV2[]{
 if(!Array.isArray(value)||!value.length)throw invalid('Choose at least one beat or pack.');
 if(value.length>EMAIL_LIMITS.items)throw invalid(`Choose up to ${EMAIL_LIMITS.items} beats and packs at a time.`);
 const out=new Map<string,ItemV2>();
 for(const item of value as {kind?:unknown;id?:unknown}[]){
  const id=uuidOf(item?.id),kind=item?.kind;
  if(!id||(kind!=='beat'&&kind!=='pack'))throw invalid('Choose beats and packs from your library.');
  out.set(kind+id,{kind,id});
 }
 return [...out.values()];
}
export function emailText(body:Record<string,unknown>):{subject:string;message:string}{
 const {subject,message}=body;
 if(typeof subject!=='string'||!subject.trim())throw invalid('Write a subject.');
 if(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(subject.trim()))throw invalid('The subject must be one line.');
 if([...subject.trim()].length>EMAIL_LIMITS.subject)throw invalid(`Use up to ${EMAIL_LIMITS.subject} characters in the subject.`);
 if(typeof message!=='string')throw invalid('Check the message.');
 const text=message.replace(/\r\n?/g,'\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g,'').trim();
 if([...text].length>EMAIL_LIMITS.message)throw invalid(`Use up to ${EMAIL_LIMITS.message} characters in the message.`);
 return {subject:subject.trim(),message:text};
}

type FoundV2=Omit<EmailTrackV2,'fileName'|'bytes'|'objectKey'>&{file:{object_key:string;content_type:string;byte_size:string}|null;copied:boolean};
/** The live beats of the chosen items, in order and each one once. */
async function chosenTracks(db:QueryableV2,owner:number,items:readonly ItemV2[]):Promise<{names:Map<string,string>;found:FoundV2[]}>{
 const kinds=items.map(item=>item.kind),ids=items.map(item=>item.id);
 const projects=(await db.query(`SELECT 'beat' AS kind,id,title FROM library_beats WHERE user_id=$1 AND deleted_at IS NULL AND id=ANY($2::uuid[])
  UNION ALL SELECT 'pack',id,title FROM library_packs WHERE user_id=$1 AND deleted_at IS NULL AND id=ANY($2::uuid[])`,[owner,ids])).rows;
 const names=new Map(projects.map(row=>[String(row.kind)+String(row.id),oneLine(row.title,120)||'Untitled']));
 if(items.some(item=>!names.has(item.kind+item.id)))throw fail(404,'email_item_missing','One of the beats or packs is no longer in your library. Choose again.');
 const rows=(await db.query(`WITH members AS (
   SELECT c.n,0 AS position,c.kind,c.id AS project_id,c.id AS beat_id FROM unnest($2::text[],$3::uuid[]) WITH ORDINALITY AS c(kind,id,n) WHERE c.kind='beat'
   UNION ALL
   SELECT c.n,pb.position,c.kind,c.id,pb.beat_id FROM unnest($2::text[],$3::uuid[]) WITH ORDINALITY AS c(kind,id,n) JOIN library_pack_beats pb ON pb.pack_id=c.id WHERE c.kind='pack')
  SELECT m.kind,m.project_id,b.id,b.title,b.audio_file_id,f.object_key,f.content_type,f.byte_size,copy.object_key AS copy_key,copy.byte_size AS copy_size
  FROM members m JOIN library_beats b ON b.id=m.beat_id AND b.user_id=$1 AND b.deleted_at IS NULL
  LEFT JOIN library_files f ON f.id=b.audio_file_id AND f.user_id=$1 AND f.kind='audio' AND f.status='ready'
  LEFT JOIN library_public_mp3s copy ON copy.audio_file_id=f.id AND copy.user_id=$1
  ORDER BY m.n,m.position,b.id`,[owner,kinds,ids])).rows;
 const found=new Map<string,FoundV2>();
 for(const row of rows){
  const beatId=String(row.id);
  if(found.has(beatId))continue;
  found.set(beatId,{beatId,title:oneLine(row.title,120)||'Untitled',audioFileId:Number(row.audio_file_id),kind:row.kind as ProjectKindV2,projectId:String(row.project_id),copied:row.copy_key!=null,
   file:row.object_key==null?null:row.copy_key!=null?{object_key:String(row.copy_key),content_type:'audio/mpeg',byte_size:String(row.copy_size)}
    :{object_key:String(row.object_key),content_type:String(row.content_type),byte_size:String(row.byte_size)}});
 }
 return {names,found:[...found.values()]};
}

/** The owner's own share rules apply to the links too, and are never changed here. */
export async function checkLinks(db:QueryableV2,owner:number,tracks:readonly Pick<EmailTrackV2,'kind'|'projectId'|'beatId'|'title'>[],nameOf:(track:Pick<EmailTrackV2,'kind'|'projectId'|'title'>)=>string):Promise<void>{
 for(const project of new Map(tracks.map(track=>[track.kind+track.projectId,track])).values()){
  const settings=await readShareSettingsV2(db,owner,project.kind,project.projectId);
  const inside=tracks.filter(track=>track.kind===project.kind&&track.projectId===project.projectId).map(track=>track.beatId);
  const allowed=await downloadableTracksV2(db,{ownerId:owner,kind:project.kind,projectId:project.projectId,settings},inside);
  const change=!settings.active?'turn on its share link':settings.passwordHash?'remove the password of its share link'
   :inside.some(id=>!allowed[id])?'turn on downloads in its share settings':settings.downloadAccess!=='free'?'let anyone with the link download it':null;
  if(change)throw fail(409,'email_links_blocked',`Too big to attach, so "${nameOf(project)}" needs a download link: ${change}, or choose fewer beats.`);
 }
}

/** One link per address and project. The same e-mail always makes the same link, so a retry adds none. */
export const emailLinkToken=(secret:string,owner:number,emailId:string,to:string,track:Pick<EmailTrackV2,'kind'|'projectId'>)=>
 createHmac('sha256',secret).update(JSON.stringify(['pitch-email-link',owner,emailId,to,track.kind,track.projectId])).digest('base64url');

function suggestion(items:readonly ItemV2[],names:ReadonlyMap<string,string>,tracks:readonly EmailTrackV2[],fromName:string){
 const count=tracks.length===1?'1 beat':tracks.length+' beats',only=items.length===1?names.get(items[0].kind+items[0].id)??'':'';
 const title=only||(tracks.length===1?tracks[0].title:'');
 const what=items.length===1&&items[0].kind==='pack'?`the pack "${title}" in MP3 (${count})`:title?`"${title}" in MP3`:`${count} in MP3`;
 return {subject:oneLine(title||(fromName?count+' from '+fromName:count),EMAIL_LIMITS.subject),
  message:`Hey, here ${title?'is':'are'} ${what}. Let me know what you think.${fromName?'\n\n'+fromName:''}`};
}

type EmailMp3sV2={names:Map<string,string>;tracks:EmailTrackV2[];leftOut:string[];attachable:boolean};
/** The MP3 of each chosen beat and whether they fit in one e-mail, or how many are ready while the missing ones are being made. */
export async function emailMp3s(pool:TxPoolV2,storage:R2Storage|null,owner:number,items:readonly ItemV2[],waitMs=REVIEW_WAIT_MS):Promise<EmailMp3sV2|{ready:number;total:number}>{
 const {names,found}=await chosenTracks(pool,owner,items);
 const usable=found.filter((track):track is FoundV2&{file:NonNullable<FoundV2['file']>}=>track.file!==null);
 if(!usable.length)throw fail(409,'email_no_tracks','There is no MP3 to send in this selection.');
 if(usable.length>EMAIL_LIMITS.tracks)throw fail(409,'email_too_many_tracks',`Send up to ${EMAIL_LIMITS.tracks} beats at a time.`);
 if(!storage)throw fail(503,'email_track_unavailable','The files are not available now. Try again in a minute.');
 let ready=0;
 const making=Promise.all(usable.map(async track=>{const file=track.copied?track.file:await publicMp3(pool,storage,owner,track.audioFileId,track.file);ready++;return file;}));
 // The copies keep being made after the answer: the next review goes on from there.
 let timer:NodeJS.Timeout|undefined;
 const files=await Promise.race([making,new Promise<null>(done=>{timer=setTimeout(done,waitMs,null);})]).finally(()=>clearTimeout(timer));
 if(!files)return {ready,total:usable.length};
 const used=new Set<string>();
 const tracks=usable.map(({beatId,title,audioFileId,kind,projectId},index):EmailTrackV2=>{
  const file=files[index];
  if(!file)throw fail(503,'email_track_unavailable',`"${title}" could not become an MP3 now. Try again in a minute.`);
  const short=[...title].slice(0,60).join('');
  let fileName=safeFileName(short,'mp3');
  for(let n=2;used.has(fileName.toLowerCase());n++)fileName=safeFileName(short+` (${n})`,'mp3');
  used.add(fileName.toLowerCase());
  return {beatId,title,fileName,bytes:Number(file.byte_size),objectKey:file.object_key,audioFileId,kind,projectId};
 });
 return {names,tracks,leftOut:found.filter(track=>!track.file).map(track=>track.title),
  attachable:tracks.reduce((total,track)=>total+attachmentSize(track.bytes),TEXT_BYTES)<=MAX_EMAIL_BYTES};
}

/** The whole review, or how many MP3s are ready while the missing ones are being made. */
export async function reviewEmail(pool:TxPoolV2,storage:R2Storage|null,config:GmailConfigV2|null,owner:number,items:readonly ItemV2[],to:string[],waitMs=REVIEW_WAIT_MS):Promise<EmailReviewV2|{ready:number;total:number}>{
 if(!gmailOpenFor(config,owner))throw new EmailFailure(503,EMAIL_NOT_READY);
 const account=await gmailAccountV2(pool,owner);
 if(!account)throw new EmailFailure(409,EMAIL_CONNECT_REQUIRED);
 const mp3s=await emailMp3s(pool,storage,owner,items,waitMs);
 if(!('tracks' in mp3s))return mp3s;
 const {names,tracks,leftOut}=mp3s,mode:EmailModeV2=mp3s.attachable?'attachments':'links';
 if(mode==='links')await checkLinks(pool,owner,tracks,track=>names.get(track.kind+track.projectId)??track.title);
 const fromName=oneLine((await pool.query('SELECT name FROM account_users WHERE id=$1',[owner])).rows[0]?.name,80);
 return {account,fromName,to,mode,tracks,leftOut,...suggestion(items,names,tracks,fromName),
  revision:sha256([account,fromName,to,mode,tracks])};
}

/** The same beats already sent to these addresses in the last 30 days, one line per address. */
export async function recentEmails(db:QueryableV2,owner:number,to:readonly string[],beatIds:readonly string[]):Promise<{email:string;at:string;titles:string[]}[]>{
 if(!to.length)return [];
 return (await db.query(`SELECT r.email,max(r.status_at) AS at,array_agg(DISTINCT t.track->>'title') AS titles
  FROM v2_pitch_email_recipients r JOIN v2_pitch_emails e ON e.owner_id=r.owner_id AND e.id=r.email_id
  CROSS JOIN LATERAL jsonb_array_elements(e.tracks) AS t(track)
  WHERE r.owner_id=$1 AND r.email=ANY($2::text[]) AND r.status IN ('queued','sending','sent','unknown') AND r.queued_at>now()-interval '30 days'
   AND e.beat_ids && $3::uuid[] AND t.track->>'beatId'=ANY($3::text[])
  GROUP BY r.email ORDER BY at DESC`,[owner,to,beatIds])).rows
  .map(row=>({email:String(row.email),at:new Date(row.at as string|Date).toISOString(),titles:row.titles as string[]}));
}

export async function reviewView(db:QueryableV2,owner:number,review:EmailReviewV2){
 return {status:'ready',from:{name:review.fromName,email:review.account.email},to:review.to,mode:review.mode,
  tracks:review.tracks.map(({beatId,title,fileName,bytes})=>({id:beatId,title,fileName,bytes})),bytes:review.tracks.reduce((total,track)=>total+track.bytes,0),
  leftOut:review.leftOut.map(title=>({title,reason:'no_audio'})),subject:review.subject,message:review.message,
  recent:await recentEmails(db,owner,review.to,review.tracks.map(track=>track.beatId)),remainingToday:await emailsLeftToday(db,owner),revision:review.revision};
}
