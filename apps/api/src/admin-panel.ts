// T193: read-only admin routes: panel numbers, user search and the audit log.
// Contract: docs/admin-api.md. The caller has already checked admin and second step.
import type {ServerResponse} from 'node:http';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {adminActionsV2,SYSTEM_ADMIN_ID_V2} from './admin-audit.js';
import {INVITE_CODE_DEFAULT_USES_V2} from './invite-codes.js';
import {sendJson as send} from './http.js';

const TIME_ZONE='America/Sao_Paulo';
type IsAdminV2=(user:{id:number;email:string})=>boolean;

async function stats(db:QueryableV2,days:number){
 // Every date is the owner's local day; $1 days ending today, and the same span before it.
 const bounds=`WITH span AS (SELECT (now() AT TIME ZONE '${TIME_ZONE}')::date AS today,
   ((now() AT TIME ZONE '${TIME_ZONE}')::date-$1::int+1)::timestamp AT TIME ZONE '${TIME_ZONE}' AS since,
   ((now() AT TIME ZONE '${TIME_ZONE}')::date-2*$1::int+1)::timestamp AT TIME ZONE '${TIME_ZONE}' AS before)`;
 const counted=(table:string,where:string)=>`(SELECT json_build_object('total',count(*),'inPeriod',count(*) FILTER(WHERE created_at>=since),
   'previousPeriod',count(*) FILTER(WHERE created_at>=before AND created_at<since)) FROM ${table} WHERE ${where})`;
 const totals=(await db.query(`${bounds} SELECT ${counted('account_users','true')} AS users,${counted('v2_project_share_links','true')} AS sends,
   ${counted('v2_share_events',"event='open'")} AS opens,
   (SELECT count(*) FROM v2_beta_revocations)::int AS revoked,(SELECT count(*) FROM v2_beta_invites WHERE status='pending')::int AS pending FROM span`,[days])).rows[0];
 const byDay=(table:string,where:string)=>`(SELECT (created_at AT TIME ZONE '${TIME_ZONE}')::date AS day,count(*)::int AS n FROM ${table},span WHERE created_at>=since AND ${where} GROUP BY 1)`;
 const series=await db.query(`${bounds},u AS ${byDay('account_users','true')},s AS ${byDay('v2_project_share_links','true')},o AS ${byDay('v2_share_events',"event='open'")}
  SELECT to_char(today-back,'YYYY-MM-DD') AS date,coalesce(u.n,0) AS users,coalesce(s.n,0) AS sends,coalesce(o.n,0) AS opens
  FROM span CROSS JOIN generate_series($1::int-1,0,-1) AS back LEFT JOIN u ON u.day=today-back LEFT JOIN s ON s.day=today-back LEFT JOIN o ON o.day=today-back ORDER BY back DESC`,[days]);
 const users=totals.users as {total:number;inPeriod:number;previousPeriod:number},revoked=Number(totals.revoked);
 return {generatedAt:new Date().toISOString(),days,timeZone:TIME_ZONE,
  users:{total:users.total,withAccess:users.total-revoked,revoked,inPeriod:users.inPeriod,previousPeriod:users.previousPeriod,pendingRequests:Number(totals.pending)},
  sends:totals.sends,opens:totals.opens,
  series:series.rows.map(row=>({date:String(row.date),users:Number(row.users),sends:Number(row.sends),opens:Number(row.opens)}))};
}

/** LIKE pattern for "contains", with the user's %, _ and \ taken literally. */
export const containsPatternV2=(text:string)=>'%'+text.replace(/[\\%_]/g,'\\$&')+'%';

async function users(db:QueryableV2,q:string,status:string,limit:number,before:string|null,isAdmin:IsAdminV2){
 const text=q.replace(/^@/,''),id=/^\d{1,9}$/.test(text)?Number(text):null;
 const where=`($1='' OR u.email ILIKE $2 OR u.name ILIKE $2 OR u.username ILIKE $2 OR u.id=$3::int) AND ($4='all' OR ($4='revoked')=(r.user_id IS NOT NULL))`;
 const match=[text,containsPatternV2(text),id,status];
 const from='FROM account_users u LEFT JOIN v2_beta_revocations r ON r.user_id=u.id';
 const total=Number((await db.query(`SELECT count(*)::int AS n ${from} WHERE ${where}`,match)).rows[0].n);
 const rows=(await db.query(`SELECT u.id,u.email,u.name,u.username,u.created_at,r.revoked_at,c.max_uses,c.used,
   (SELECT count(*) FROM library_beats b WHERE b.user_id=u.id AND b.deleted_at IS NULL)::int AS beats,
   (SELECT count(*) FROM library_packs p WHERE p.user_id=u.id AND p.deleted_at IS NULL)::int AS packs,
   (SELECT count(*) FROM v2_project_share_links l WHERE l.owner_id=u.id)::int AS sends,
   (SELECT count(*) FROM v2_share_events e WHERE e.owner_id=u.id AND e.event='open')::int AS opens
  ${from} LEFT JOIN v2_invite_codes c ON c.user_id=u.id
  WHERE ${where} AND ($5::bigint IS NULL OR u.id<$5) ORDER BY u.id DESC LIMIT $6`,[...match,before,limit+1])).rows;
 const page=rows.slice(0,limit);
 return {total,next:rows.length>limit?String(page[page.length-1].id):null,users:page.map(row=>({
  userId:Number(row.id),email:String(row.email),name:row.name??null,username:row.username??null,createdAt:row.created_at,
  status:row.revoked_at?'revoked':'active',revokedAt:row.revoked_at??null,admin:isAdmin({id:Number(row.id),email:String(row.email)}),
  invites:{maxUses:Number(row.max_uses??INVITE_CODE_DEFAULT_USES_V2),used:Number(row.used??0)},
  beats:row.beats,packs:row.packs,sends:row.sends,opens:row.opens}))};
}

async function audit(db:QueryableV2,action:string,limit:number,before:string|null){
 const rows=(await db.query(`SELECT a.id,a.at,a.action,a.admin_id,a.target_type,a.target_id,a.details,who.name AS admin_name,who.email AS admin_email,
   CASE a.target_type WHEN 'account' THEN (SELECT email FROM account_users WHERE id=a.target_id) WHEN 'invite' THEN (SELECT email FROM v2_beta_invites WHERE id=a.target_id) END AS label
  FROM v2_admin_audit a LEFT JOIN account_users who ON who.id=a.admin_id
  WHERE ($1='' OR a.action=$1) AND ($2::bigint IS NULL OR a.id<$2) ORDER BY a.id DESC LIMIT $3`,[action,before,limit+1])).rows;
 const page=rows.slice(0,limit);
 return {next:rows.length>limit?String(page[page.length-1].id):null,entries:page.map(row=>({
  id:String(row.id),at:row.at,action:row.action,
  admin:Number(row.admin_id)===SYSTEM_ADMIN_ID_V2?null:{userId:Number(row.admin_id),name:row.admin_name??null,email:row.admin_email??null},
  target:row.target_type==null?null:{type:row.target_type,id:String(row.target_id),label:row.label??null},details:row.details}))};
}

/** GET /api/admin/stats, /users and /audit. False when the route is not one of them. */
export async function handleAdminPanelV2(res:ServerResponse,route:string,params:URLSearchParams,db:QueryableV2,isAdmin:IsAdminV2):Promise<boolean>{
 if(route==='stats'){
  const days=params.get('days')??'30';
  if(!['7','30','90'].includes(days))send(res,400,{error:'Days must be 7, 30 or 90.'});
  else send(res,200,await stats(db,Number(days)));
  return true;
 }
 if(route!=='users'&&route!=='audit')return false;
 const limit=params.get('limit')??'50',before=params.get('before')||null;
 if(!/^\d{1,3}$/.test(limit)||Number(limit)<1||Number(limit)>100||(before&&!/^\d{1,18}$/.test(before))){send(res,400,{error:'Invalid page'});return true;}
 if(route==='audit'){
  const action=params.get('action')||'';
  if(action&&!(adminActionsV2 as readonly string[]).includes(action))send(res,400,{error:'Invalid action'});
  else send(res,200,await audit(db,action,Number(limit),before));
  return true;
 }
 const q=(params.get('q')||'').trim(),status=params.get('status')||'all';
 if(q.length>100||q.includes('\0')||!['all','active','revoked'].includes(status)){send(res,400,{error:'Invalid search'});return true;}
 send(res,200,await users(db,q,status,Number(limit),before,isAdmin));
 return true;
}
