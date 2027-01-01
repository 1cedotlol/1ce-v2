// T133: beta invite requests (public /register form) and the owner-only admin.
//  Public:  POST /api/public/beta-requests                  (no account; rate limited, honeypot)
//  Admin:   GET  /api/admin/me
//           GET  /api/admin/beta-requests?status=pending|approved|declined|revoked|all
//           POST /api/admin/beta-requests/:id/approve | /decline
//           GET  /api/admin/beta-requests/:id/message        (T235: the text again, nothing changes)
//           GET  /api/admin/beta-accounts
//           POST /api/admin/beta-accounts/revoke | /restore  {email}
//           PATCH /api/admin/invite-codes/:userId  {maxUses}
//           T193: /two-factor/*, /stats, /users, /audit (docs/admin-api.md)
// The admin panel is its own site (apps/admin, ADMIN_ORIGIN); server.ts lets that
// origin reach /api/admin/* only.
// The admin is whoever ADMIN_USER_IDS or ADMIN_EMAILS (Railway variables) name.
// Every /api/admin route checks it on the server and answers 404 to anyone else.
// Writes pass the T129 Origin check in server.ts before reaching this module.
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {rateLimitExceeded} from './api-rate-limits.js';
import {portalClientIpV2} from './upload-portal.js';
import {normalizeInviteCodeV2,redeemInviteCodeV2,ensureInviteCodeV2,INVITE_CODE_DEFAULT_USES_V2} from './invite-codes.js';
import {sendJson as send,readJsonObject} from './http.js';
import {adminTxV2,recordAdminActionV2,type AdminPoolV2} from './admin-audit.js';
import {adminSecondStepV2,secondStepRefusalV2,handleAdminTwoFactorV2} from './admin-two-factor.js';
import {handleAdminPanelV2} from './admin-panel.js';

type AdminCandidateV2={id:number|string;email?:string|null};
type CurrentUserV2=(req:IncomingMessage)=>Promise<AdminCandidateV2|null>;

export const betaRequestLimitsV2=Object.freeze({perIpPerHour:5,perEmailPerDay:3,allPerHour:300,aboutMax:300,nameMax:80});

const list=(value:string|undefined)=>(value||'').split(',').map(item=>item.trim().toLowerCase()).filter(Boolean);
/** True only for accounts named in ADMIN_USER_IDS or ADMIN_EMAILS. Empty variables: nobody. */
export function betaAdminV2(user:AdminCandidateV2|null|undefined):boolean{
 if(!user)return false;
 if(list(process.env.ADMIN_USER_IDS).includes(String(user.id)))return true;
 const email=String(user.email||'').trim().toLowerCase();
 return !!email&&list(process.env.ADMIN_EMAILS).includes(email);
}

/** The admin site (ADMIN_ORIGIN, an exact https origin) may reach /api/admin/* and nothing else. */
export function adminOriginAllowedV2(requestOrigin:string|undefined,pathname:string):boolean{
 const adminOrigin=(process.env.ADMIN_ORIGIN||'').trim();
 if(!adminOrigin||!requestOrigin||requestOrigin!==adminOrigin)return false;
 return pathname==='/api/admin'||pathname.startsWith('/api/admin/');
}

const readBody=(req:IncomingMessage)=>readJsonObject(req,4096);
const emailPattern=/^[^\s@<>()",;:]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
export function normalizeBetaEmailV2(value:unknown):string|null{
 const email=typeof value==='string'?value.trim().toLowerCase():'';
 return email.length>=3&&email.length<=254&&emailPattern.test(email)?email:null;
}
const oneLine=(value:unknown)=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim():'';

export type BetaRequestInputV2={name:string;email:string;instagram:string|null;about:string};
/** Server-side validation of the public form. Returns an error message or the clean values. */
export function parseBetaRequestV2(body:Record<string,unknown>|null):{ok:true;value:BetaRequestInputV2}|{ok:false;error:string}{
 if(!body)return {ok:false,error:'Invalid request'};
 const name=oneLine(body.name);
 if(!name||[...name].length>betaRequestLimitsV2.nameMax)return {ok:false,error:'Enter your name (up to 80 characters).'};
 const email=normalizeBetaEmailV2(body.email);
 if(!email)return {ok:false,error:'Enter a valid e-mail.'};
 const rawInstagram=oneLine(body.instagram).replace(/^@+/,'').replace(/^https?:\/\/(www\.)?instagram\.com\//i,'').replace(/\/+$/,'').toLowerCase();
 if(rawInstagram&&!/^[a-z0-9._]{1,30}$/.test(rawInstagram))return {ok:false,error:'Enter a valid Instagram handle, or leave it empty.'};
 const about=oneLine(body.about);
 if(!about||[...about].length>betaRequestLimitsV2.aboutMax)return {ok:false,error:'Tell us what you do in one sentence (up to 300 characters).'};
 return {ok:true,value:{name,email,instagram:rawInstagram||null,about}};
}

/** Text the owner copies after approving. No e-mail is sent automatically. */
export function approvalMessageV2(name:string,email:string,webOrigin:string){
 const first=name.split(' ')[0]||name;
 return `Hi ${first}! Your 1CE beta access is approved. Log in at ${webOrigin.replace(/\/+$/,'')}/login with "Continue with Google", using this Google account: ${email}. Welcome to 1CE!`;
}

const requestRow=(row:Record<string,unknown>)=>({
 id:String(row.id),email:String(row.email),name:String(row.name),instagram:row.instagram==null?null:String(row.instagram),
 about:String(row.about),status:String(row.status),createdAt:row.created_at,decidedAt:row.decided_at??null,hasAccount:row.has_account===true,
 invitedBy:row.invited_by_id==null?null:{userId:Number(row.invited_by_id),name:String(row.invited_by_name)}
});
const statuses=['pending','approved','declined','revoked'];

async function publicRequest(req:IncomingMessage,res:ServerResponse,pool:QueryableV2){
 const ip=portalClientIpV2(req as IncomingMessage&{socket?:{remoteAddress?:string}});
 if(await rateLimitExceeded(pool,'beta-request-ip',ip,betaRequestLimitsV2.perIpPerHour,60)||
  await rateLimitExceeded(pool,'beta-request-all','all',betaRequestLimitsV2.allPerHour,60)){
  send(res,429,{error:'Too many requests. Please try again later.'});return;
 }
 const body=await readBody(req);
 // Honeypot: people never see or fill "website". Bots get the normal answer and nothing is kept.
 if(body&&typeof body.website==='string'&&body.website.trim()){send(res,202,{ok:true});return;}
 const parsed=parseBetaRequestV2(body);
 if(!parsed.ok){send(res,400,{error:parsed.error});return;}
 const {name,email,instagram,about}=parsed.value;
 // With a personal invite code the request is approved at once (up to the code's uses).
 const rawInvite=typeof body?.invite==='string'?body.invite.trim():'';
 if(rawInvite){
  const code=normalizeInviteCodeV2(rawInvite);
  if(await rateLimitExceeded(pool,'beta-request-email',email,betaRequestLimitsV2.perEmailPerDay,1440)){send(res,429,{error:'Too many requests. Please try again later.'});return;}
  if(!code||await redeemInviteCodeV2(pool,code,parsed.value)==='invalid'){send(res,400,{error:'This invite code is not valid or has no invites left.'});return;}
  send(res,200,{ok:true,approved:true});return;
 }
 // Same answer whether the e-mail is new, already asked or already has an account,
 // so the form never tells anyone which accounts exist.
 if(!await rateLimitExceeded(pool,'beta-request-email',email,betaRequestLimitsV2.perEmailPerDay,1440)){
  await pool.query(`INSERT INTO v2_beta_invites(email,name,instagram,about)
   SELECT $1,$2,$3,$4 WHERE NOT EXISTS(
    SELECT 1 FROM account_users u WHERE lower(u.email)=$1 AND NOT EXISTS(SELECT 1 FROM v2_beta_revocations r WHERE r.user_id=u.id))
   ON CONFLICT (email) DO NOTHING`,[email,name,instagram,about]);
 }
 send(res,202,{ok:true});
}

export async function handleBetaInvites(req:IncomingMessage,res:ServerResponse,pathname:string,pool:AdminPoolV2,currentUser:CurrentUserV2,{webOrigin='http://localhost:5173',sessionHash}:{webOrigin?:string;sessionHash?:string}={}):Promise<boolean>{
 const parts=pathname.split('/').filter(Boolean);
 if(parts[0]!=='api')return false;
 if(parts[1]==='public'&&parts[2]==='beta-requests'&&parts.length===3){
  if(req.method!=='POST'){send(res,405,{error:'Method not allowed'});return true;}
  await publicRequest(req,res,pool);return true;
 }
 if(parts[1]!=='admin')return false;
 const user=await currentUser(req);
 // Not signed in, or not the owner: the admin area does not exist.
 if(!betaAdminV2(user)){send(res,404,{error:'Not found'});return true;}
 const adminId=Number(user!.id);

 // T193: the second step comes before everything else in the admin.
 if(parts[2]==='two-factor'&&parts.length===4){await handleAdminTwoFactorV2(req,res,parts[3],pool,{id:adminId,email:String(user!.email||adminId)},sessionHash);return true;}
 const secondStep=await adminSecondStepV2(pool,adminId,sessionHash);
 if(parts.length===3&&parts[2]==='me'&&req.method==='GET'){send(res,200,{admin:true,userId:adminId,twoFactor:secondStep});return true;}
 const refusal=secondStepRefusalV2(secondStep);
 if(refusal){send(res,403,refusal);return true;}
 if(parts.length>2&&req.method==='GET'&&await handleAdminPanelV2(res,parts.slice(2),new URL(req.url||'/','http://localhost').searchParams,pool,betaAdminV2))return true;

 if(parts[2]==='beta-requests'){
  if(parts.length===3&&req.method==='GET'){
   const wanted=new URL(req.url||'/','http://localhost').searchParams.get('status')||'pending';
   if(wanted!=='all'&&!statuses.includes(wanted)){send(res,400,{error:'Invalid status'});return true;}
   const rows=await pool.query(`SELECT i.id,i.email,i.name,i.instagram,i.about,i.status,i.created_at,i.decided_at,
     EXISTS(SELECT 1 FROM account_users u WHERE lower(u.email)=i.email) AS has_account,
     inv.id AS invited_by_id,coalesce(nullif(inv.name,''),inv.email) AS invited_by_name
    FROM v2_beta_invites i LEFT JOIN account_users inv ON inv.id=i.invited_by WHERE ($1='all' OR i.status=$1) ORDER BY i.created_at DESC,i.id DESC LIMIT 500`,[wanted]);
   const counts=await pool.query('SELECT status,count(*)::int AS n FROM v2_beta_invites GROUP BY status');
   const totals=Object.fromEntries(statuses.map(status=>[status,0]));
   for(const row of counts.rows)totals[String(row.status)]=Number(row.n);
   send(res,200,{requests:rows.rows.map(requestRow),counts:totals});return true;
  }
  // T235: the message of someone already approved. Reading it approves nothing and sends nothing.
  if(parts.length===5&&/^\d{1,18}$/.test(parts[3])&&parts[4]==='message'&&req.method==='GET'){
   const row=(await pool.query('SELECT email,name,status FROM v2_beta_invites WHERE id=$1',[parts[3]])).rows[0];
   if(!row)send(res,404,{error:'Request not found',code:'request_not_found'});
   else if(row.status!=='approved')send(res,409,{error:'This request is not approved.',code:'not_approved'});
   else send(res,200,{email:String(row.email),message:approvalMessageV2(String(row.name),String(row.email),webOrigin)});
   return true;
  }
  if(parts.length===5&&/^\d{1,18}$/.test(parts[3])&&(parts[4]==='approve'||parts[4]==='decline')&&req.method==='POST'){
   const status=parts[4]==='approve'?'approved':'declined';
   // Approving again also lifts an earlier revocation of that e-mail's account.
   const row=await adminTxV2(pool,async db=>{
    const from=(await db.query('SELECT status FROM v2_beta_invites WHERE id=$1 FOR UPDATE',[parts[3]])).rows[0]?.status;
    if(!from)return null;
    await recordAdminActionV2(db,adminId,status==='approved'?'invite.approve':'invite.decline',{type:'invite',id:parts[3]},{from});
    return (await db.query(`WITH changed AS (
     UPDATE v2_beta_invites SET status=$2,decided_at=now(),decided_by=$3 WHERE id=$1
     RETURNING id,email,name,instagram,about,status,created_at,decided_at),
    lifted AS (
     DELETE FROM v2_beta_revocations r USING account_users u,changed c
     WHERE $2='approved' AND r.user_id=u.id AND lower(u.email)=c.email RETURNING r.user_id)
    SELECT c.*,EXISTS(SELECT 1 FROM account_users u WHERE lower(u.email)=c.email) AS has_account,(SELECT count(*) FROM lifted)::int AS lifted
    FROM changed c`,[parts[3],status,adminId])).rows[0];
   });
   if(!row){send(res,404,{error:'Request not found'});return true;}
   send(res,200,{request:requestRow(row),message:status==='approved'?approvalMessageV2(String(row.name),String(row.email),webOrigin):null});return true;
  }
 }

 if(parts[2]==='beta-accounts'){
  if(parts.length===3&&req.method==='GET'){
   const accounts=await pool.query(`SELECT u.id,u.email,u.name,u.username,u.created_at,r.revoked_at,c.max_uses,c.used
    FROM account_users u LEFT JOIN v2_beta_revocations r ON r.user_id=u.id LEFT JOIN v2_invite_codes c ON c.user_id=u.id ORDER BY u.created_at DESC,u.id DESC LIMIT 1000`);
   const invited=await pool.query(`SELECT i.id,i.email,i.name,i.decided_at FROM v2_beta_invites i
    WHERE i.status='approved' AND NOT EXISTS(SELECT 1 FROM account_users u WHERE lower(u.email)=i.email) ORDER BY i.decided_at DESC NULLS LAST LIMIT 500`);
   send(res,200,{
    accounts:accounts.rows.map(row=>({userId:Number(row.id),email:String(row.email),name:row.name==null?null:String(row.name),username:row.username==null?null:String(row.username),
     createdAt:row.created_at,status:row.revoked_at?'revoked':'active',revokedAt:row.revoked_at??null,admin:betaAdminV2({id:Number(row.id),email:String(row.email)}),
     invites:{maxUses:row.max_uses==null?INVITE_CODE_DEFAULT_USES_V2:Number(row.max_uses),used:row.used==null?0:Number(row.used)}})),
    invited:invited.rows.map(row=>({inviteId:String(row.id),email:String(row.email),name:String(row.name),approvedAt:row.decided_at??null}))
   });return true;
  }
  if(parts.length===4&&(parts[3]==='revoke'||parts[3]==='restore')&&req.method==='POST'){
   const body=await readBody(req);
   const email=normalizeBetaEmailV2(body?.email);
   if(!email){send(res,400,{error:'Invalid e-mail'});return true;}
   const account=(await pool.query('SELECT id,email FROM account_users WHERE lower(email)=$1 LIMIT 1',[email])).rows[0];
   if(parts[3]==='revoke'){
    if(account&&betaAdminV2({id:Number(account.id),email:String(account.email)})){send(res,400,{error:'An admin account cannot be revoked.'});return true;}
    const found=await adminTxV2(pool,async db=>{
     const invite=(await db.query("UPDATE v2_beta_invites SET status='revoked',decided_at=now(),decided_by=$2 WHERE email=$1 RETURNING id",[email,adminId])).rows[0];
     if(!account&&!invite)return false;
     if(account){
      // The account and its data stay; it can no longer sign in, and open sessions end now.
      await db.query('INSERT INTO v2_beta_revocations(user_id,revoked_by) VALUES($1,$2) ON CONFLICT (user_id) DO NOTHING',[account.id,adminId]);
      await db.query('DELETE FROM account_sessions WHERE user_id=$1',[account.id]);
     }
     await recordAdminActionV2(db,adminId,'account.revoke',account?{type:'account',id:Number(account.id)}:{type:'invite',id:String(invite.id)});
     return true;
    });
    if(!found){send(res,404,{error:'No account or invite for this e-mail'});return true;}
    send(res,200,{ok:true,status:'revoked'});return true;
   }
   if(!account){send(res,404,{error:'No account for this e-mail'});return true;}
   await adminTxV2(pool,async db=>{
    await db.query('DELETE FROM v2_beta_revocations WHERE user_id=$1',[account.id]);
    await db.query("UPDATE v2_beta_invites SET status='approved',decided_at=now(),decided_by=$2 WHERE email=$1 AND status='revoked'",[email,adminId]);
    await recordAdminActionV2(db,adminId,'account.restore',{type:'account',id:Number(account.id)});
   });
   send(res,200,{ok:true,status:'active'});return true;
  }
 }
 if(parts[2]==='invite-codes'&&parts.length===4&&/^\d{1,9}$/.test(parts[3])&&req.method==='PATCH'){
  const body=await readBody(req);
  const maxUses=body?.maxUses;
  if(typeof maxUses!=='number'||!Number.isInteger(maxUses)||maxUses<0||maxUses>1000){send(res,400,{error:'Invites must be a whole number from 0 to 1000.'});return true;}
  const userId=Number(parts[3]);
  if(!(await pool.query('SELECT 1 FROM account_users WHERE id=$1',[userId])).rowCount){send(res,404,{error:'Account not found'});return true;}
  await ensureInviteCodeV2(pool,userId);
  const row=await adminTxV2(pool,async db=>{
   const from=Number((await db.query('SELECT max_uses FROM v2_invite_codes WHERE user_id=$1 FOR UPDATE',[userId])).rows[0].max_uses);
   await recordAdminActionV2(db,adminId,'invite_limit.change',{type:'account',id:userId},{from,to:maxUses});
   return (await db.query('UPDATE v2_invite_codes SET max_uses=$2 WHERE user_id=$1 RETURNING max_uses,used',[userId,maxUses])).rows[0];
  });
  send(res,200,{userId,invites:{maxUses:Number(row.max_uses),used:Number(row.used)}});return true;
 }
 send(res,404,{error:'Not found'});return true;
}

/** Google sign-in: may this e-mail create a new account? (WEB_BETA_GOOGLE_EMAILS keeps working.) */
export async function betaEmailAllowedV2(db:QueryableV2,email:string):Promise<boolean>{
 if(list(process.env.WEB_BETA_GOOGLE_EMAILS).includes(email))return true;
 return !!(await db.query("SELECT 1 FROM v2_beta_invites WHERE email=$1 AND status='approved'",[email])).rowCount;
}
/** SQL: the account `u` still has its beta access. For every query that turns a session or a grant into an account. */
export const ACCOUNT_ALLOWED_V2='NOT EXISTS (SELECT 1 FROM v2_beta_revocations r WHERE r.user_id=u.id)';
/** Revoked accounts keep their data but cannot sign in. */
export async function betaRevokedV2(db:QueryableV2,userId:number):Promise<boolean>{
 return !!(await db.query('SELECT 1 FROM v2_beta_revocations WHERE user_id=$1',[userId])).rowCount;
}
/** Pending requests shown in the admin's bell (last 30 days). Empty for everyone else. */
export async function betaRequestNotificationsV2(db:QueryableV2,user:AdminCandidateV2):Promise<Array<Record<string,unknown>>>{
 if(!betaAdminV2(user))return [];
 const rows=await db.query(`SELECT id,name,created_at FROM v2_beta_invites
  WHERE status='pending' AND created_at>now()-interval '30 days' ORDER BY created_at DESC LIMIT 20`);
 return rows.rows.map(row=>({id:'beta-'+String(row.id),event:'beta-request',kind:null,projectId:null,projectTitle:null,beatId:null,beatTitle:null,
  seconds:null,duration:null,viewer:{username:null,name:String(row.name)},createdAt:row.created_at}));
}
