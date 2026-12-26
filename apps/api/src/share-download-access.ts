// T200: who can download from a share link. The owner picks one mode per
// project: free (default), contact (name and e-mail first) or account (signed
// in to 1CE). Listening is free in all of them. The name and e-mail are what a
// visitor typed: never verified, never e-mailed, visible to the owner only.
import {createHash,randomBytes} from 'node:crypto';
import type {ProjectKindV2,QueryableV2} from '../../../packages/shared/contracts.js';
import {normalizeBetaEmailV2} from './beta-invites.js';
import {rateLimitExceeded} from './api-rate-limits.js';

export type DownloadAccessV2='free'|'contact'|'account';
export const SHARE_CONTACT_RETENTION_MONTHS_V2=12;
const KEY_DAYS=30,MAX_CONTACTS=200;
const modes:readonly DownloadAccessV2[]=['free','contact','account'];
const contactKey=/^[A-Za-z0-9_-]{43}$/;
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
type ProjectRefV2={ownerId:number;kind:ProjectKindV2;projectId:string};
type ReplyV2={status:number;data:unknown};

export const isDownloadAccessV2=(value:unknown):value is DownloadAccessV2=>modes.includes(value as DownloadAccessV2);
/**
 * The modes the owner can choose now. Until the guest page has the form, only
 * `free`: SHARE_DOWNLOAD_ACCESS=on opens the others. A mode already stored is
 * always enforced and stays in the list.
 */
export function downloadAccessOptionsV2(current:DownloadAccessV2,env:NodeJS.ProcessEnv=process.env):DownloadAccessV2[]{
 return modes.filter(mode=>mode==='free'||mode===current||env.SHARE_DOWNLOAD_ACCESS==='on');
}

export type DownloadDecisionV2={ok:true;contactId:string|null}|{ok:false;refusal:ReplyV2};
/** The one rule of every link download route. Downloads being off is checked before. */
export async function authorizeShareDownloadV2(db:QueryableV2,project:ProjectRefV2&{access:DownloadAccessV2},viewerId:number|null,key:string|null):Promise<DownloadDecisionV2>{
 const free:DownloadDecisionV2={ok:true,contactId:null};
 if(project.access==='free'||viewerId===project.ownerId)return free;
 if(project.access==='account'&&viewerId!==null)return free;
 // People the owner added by @username with this right are never asked.
 if(viewerId!==null&&(await db.query(`SELECT 1 FROM v2_project_collaborators
   WHERE owner_id=$1 AND user_id=$2 AND kind=$3 AND project_id=$4 AND permission IN ('download','edit')`,
  [project.ownerId,viewerId,project.kind,project.projectId])).rows.length)return free;
 if(project.access==='contact'&&key&&contactKey.test(key)){
  const row=(await db.query(`SELECT id FROM v2_share_contacts WHERE key_hash=$1 AND owner_id=$2 AND kind=$3 AND project_id=$4 AND key_expires_at>now()`,
   [sha(key),project.ownerId,project.kind,project.projectId])).rows[0];
  if(row)return {ok:true,contactId:String(row.id)};
 }
 return {ok:false,refusal:{status:403,data:{error:project.access==='account'?'Sign in to 1CE to download':'Enter your name and e-mail to download',downloadAccess:project.access}}};
}

export function parseShareContactV2(body:Record<string,unknown>|null):{ok:true;name:string;email:string}|{ok:false;error:string}{
 const name=typeof body?.name==='string'?body.name.replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim():'';
 if(!name||[...name].length>80)return {ok:false,error:'Enter your name (up to 80 characters)'};
 const email=normalizeBetaEmailV2(body?.email);
 if(!email)return {ok:false,error:'Enter a valid e-mail address'};
 if(body?.accepted!==true)return {ok:false,error:'Accept how your name and e-mail are used'};
 return {ok:true,name,email};
}
/**
 * The form. `visitor` is the network and link (or the account) and is only used
 * inside the hash of the rate limit; `link` bounds the whole link or project.
 */
export async function createShareContactV2(db:QueryableV2,project:ProjectRefV2&{access:DownloadAccessV2;tokenHash:string|null},limits:{visitor:string;link:string},body:Record<string,unknown>|null):Promise<ReplyV2>{
 if(project.access!=='contact')return {status:409,data:{error:'This link no longer asks for a name and e-mail. Reload the page.'}};
 const parsed=parseShareContactV2(body);
 if(!parsed.ok)return {status:400,data:{error:parsed.error}};
 if(await rateLimitExceeded(db,'share-contact',limits.visitor,10,60)||await rateLimitExceeded(db,'share-contact-link',limits.link,100,60))
  return {status:429,data:{error:'Too many requests. Try again later.'}};
 const key=randomBytes(32).toString('base64url'),expiresAt=new Date(Date.now()+KEY_DAYS*86400_000);
 // Honeypot: people never see or fill "website". Bots get the normal answer and nothing is kept.
 if(!(typeof body?.website==='string'&&body.website.trim()))
  await db.query(`INSERT INTO v2_share_contacts(owner_id,kind,project_id,token_hash,name,email,key_hash,key_expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
   [project.ownerId,project.kind,project.projectId,project.tokenHash,parsed.name,parsed.email,sha(key),expiresAt]);
 return {status:201,data:{key,expiresAt:expiresAt.toISOString()}};
}
/** The visitor deletes their own details. The answer never says if the key existed. */
export async function deleteOwnShareContactV2(db:QueryableV2,body:Record<string,unknown>|null):Promise<ReplyV2>{
 if(typeof body?.key==='string'&&contactKey.test(body.key))await db.query('DELETE FROM v2_share_contacts WHERE key_hash=$1',[sha(body.key)]);
 return {status:200,data:{ok:true}};
}

/** GET /api/sharing/:kind/:id/contacts. The caller already checked the owner. */
export async function readShareContactsV2(db:QueryableV2,project:ProjectRefV2):Promise<unknown>{
 const q=await db.query(`SELECT c.id,c.name,c.email,c.created_at,c.created_at+$4::int*interval '1 month' AS expires_at,c.downloads,c.last_download_at,c.token_hash,l.recipient,
   count(*) OVER()::int AS total
  FROM v2_share_contacts c LEFT JOIN v2_project_share_links l ON l.token_hash=c.token_hash AND l.owner_id=c.owner_id
  WHERE c.owner_id=$1 AND c.kind=$2 AND c.project_id=$3 ORDER BY c.created_at DESC,c.id DESC LIMIT ${MAX_CONTACTS}`,
  [project.ownerId,project.kind,project.projectId,SHARE_CONTACT_RETENTION_MONTHS_V2]);
 const total=Number(q.rows[0]?.total??0);
 return {retentionMonths:SHARE_CONTACT_RETENTION_MONTHS_V2,total,truncated:total>q.rows.length,contacts:q.rows.map(row=>({
  id:String(row.id),name:String(row.name),email:String(row.email),createdAt:row.created_at,expiresAt:row.expires_at,
  downloads:Number(row.downloads),lastDownloadAt:row.last_download_at??null,
  link:row.token_hash?{recipient:row.recipient==null?null:String(row.recipient)}:null
 }))};
}
/** Deletes one contact, or all of the project. The downloads stay as a count. */
export async function deleteShareContactsV2(db:QueryableV2,project:ProjectRefV2,contactId:string|null):Promise<number>{
 const q=await db.query('DELETE FROM v2_share_contacts WHERE owner_id=$1 AND kind=$2 AND project_id=$3 AND ($4::bigint IS NULL OR id=$4::bigint)',
  [project.ownerId,project.kind,project.projectId,contactId]);
 return Number(q.rowCount||0);
}

/** Retention: contacts older than 12 months are deleted. */
export async function deleteOldShareContactsV2(db:QueryableV2,batchSize=2000):Promise<number>{
 let total=0;
 for(;;){
  const q=await db.query(`DELETE FROM v2_share_contacts WHERE id IN (
   SELECT id FROM v2_share_contacts WHERE created_at<now()-$1::int*interval '1 month' ORDER BY created_at LIMIT $2)`,[SHARE_CONTACT_RETENTION_MONTHS_V2,batchSize]);
  const deleted=Number(q.rowCount||0);total+=deleted;
  if(deleted<batchSize)return total;
 }
}
