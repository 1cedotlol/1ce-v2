// T193: read-only admin routes: panel numbers, user search and the audit log.
// T231: who is active, who stopped, sign-in alerts and storage; the sheet of one account (admin-user.ts).
// Contract: docs/admin-api.md. The caller has already checked admin and second step.
import type {ServerResponse} from 'node:http';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {adminActionsV2,SYSTEM_ADMIN_ID_V2} from './admin-audit.js';
import {ADMIN_TIME_ZONE_V2 as TIME_ZONE,accountColumnsV2,accountFromV2,accountRowsSqlV2,accountRowV2,accountSortsV2,countedFileSqlV2,personV2,quotaSqlV2,spanSqlV2,stoppedKnownV2,usageSqlV2,type IsAdminV2} from './admin-accounts.js';
import {handleAdminUserV2} from './admin-user.js';
import {loginAlertPolicyV2} from './login-alerts.js';
import {sendJson as send} from './http.js';

/** Active, stopped, sign-in alerts and storage. Four queries, however many accounts there are. */
async function activity(db:QueryableV2,days:number){
 const use=(await db.query(`WITH ${usageSqlV2(1)},total AS (SELECT (SELECT count(*) FROM seen WHERE in_period)::int AS in_period,(SELECT count(*) FROM seen WHERE previously)::int AS previous_period,
   (SELECT count(*) FROM touched t WHERE NOT EXISTS(SELECT 1 FROM seen s WHERE s.user_id=t.user_id AND s.in_period))::int AS last_use_only,(SELECT count(*) FROM stopped)::int AS stopped),
  people AS (SELECT u.id AS user_id,u.name,u.username,u.email,stopped.at FROM stopped JOIN account_users u ON u.id=stopped.user_id ORDER BY stopped.at DESC,u.id DESC LIMIT 10)
  SELECT * FROM total LEFT JOIN people ON true ORDER BY at DESC,user_id DESC`,[days])).rows;
 const actions=[loginAlertPolicyV2.account.action,loginAlertPolicyV2.total.action];
 const alerts=(await db.query(`WITH ${spanSqlV2(1)} SELECT count(*) FILTER(WHERE at>=since)::int AS in_period,count(*) FILTER(WHERE at<since)::int AS previous_period
  FROM v2_admin_audit,span WHERE action=ANY($2::text[]) AND at>=before`,[days,actions])).rows[0];
 const recent=(await db.query(`WITH ${spanSqlV2(1)} SELECT a.id,a.at,a.action,a.details,u.id AS user_id,u.name,u.username,u.email
  FROM span JOIN v2_admin_audit a ON a.at>=span.since LEFT JOIN account_users u ON a.target_type='account' AND u.id=a.target_id
  WHERE a.action=ANY($2::text[]) ORDER BY a.id DESC LIMIT 5`,[days,actions])).rows;
 const storage=(await db.query(`WITH counted AS (SELECT user_id,sum(byte_size) AS bytes,count(*) AS files FROM library_files WHERE ${countedFileSqlV2} GROUP BY user_id),
  total AS (SELECT COALESCE(sum(bytes),0)::text AS used_bytes,COALESCE(sum(files),0)::int AS files,(SELECT COALESCE(sum(byte_size),0) FROM library_public_mp3s)::text AS mp3_bytes FROM counted),
  top AS (SELECT user_id,bytes FROM counted ORDER BY bytes DESC,user_id LIMIT 5)
  SELECT total.*,u.id AS user_id,u.name,u.username,u.email,top.bytes::text AS bytes,${quotaSqlV2('u.id')}::text AS quota
  FROM total LEFT JOIN (top JOIN account_users u ON u.id=top.user_id) ON true ORDER BY top.bytes DESC,u.id`)).rows;
 const people=<T>(rows:Record<string,unknown>[],more:(row:Record<string,unknown>)=>T)=>rows.filter(row=>row.user_id!=null).map(row=>({...personV2(row),...more(row)}));
 return {active:{inPeriod:use[0].in_period,previousPeriod:use[0].previous_period,lastUseOnly:use[0].last_use_only},
  stopped:stoppedKnownV2(days)?{total:use[0].stopped,users:people(use,row=>({lastActiveAt:row.at}))}:null,
  loginAlerts:{inPeriod:alerts.in_period,previousPeriod:alerts.previous_period,recent:recent.map(row=>{
   const {moreThan,minutes}=row.details as {moreThan:number;minutes:number};
   return {id:String(row.id),at:row.at,reason:row.action===loginAlertPolicyV2.account.action?'account':'total',moreThan,minutes,account:personV2(row)};})},
  storage:{usedBytes:Number(storage[0].used_bytes),files:storage[0].files,publicMp3Bytes:Number(storage[0].mp3_bytes),
   topUsers:people(storage,row=>({usedBytes:Number(row.bytes),quotaBytes:row.quota==null?null:Number(row.quota)}))}};
}

async function stats(db:QueryableV2,days:number){
 // Every date is the owner's local day; $1 days ending today, and the same span before it.
 const bounds=`WITH ${spanSqlV2(1)}`;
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
  sends:totals.sends,opens:totals.opens,...await activity(db,days),
  series:series.rows.map(row=>({date:String(row.date),users:Number(row.users),sends:Number(row.sends),opens:Number(row.opens)}))};
}

/** LIKE pattern for "contains", with the user's %, _ and \ taken literally. */
export const containsPatternV2=(text:string)=>'%'+text.replace(/[\\%_]/g,'\\$&')+'%';

type UserListV2={q:string;status:string;days:number;sort:string;limit:number;before:string|null};
/** `next` is the id of the last account, or "key.id" when the list has another order. */
const userCursorV2=(sort:string,before:string)=>(accountSortsV2[sort]?/^\d{1,18}\.\d{1,9}$/:/^\d{1,18}$/).test(before);

async function users(db:QueryableV2,{q,status,days,sort,limit,before}:UserListV2,isAdmin:IsAdminV2){
 const text=q.replace(/^@/,''),id=/^\d{1,9}$/.test(text)?Number(text):null;
 // "stopped" is the same rule and the same days as the panel number, so its total matches.
 const stopped=status==='stopped',rule=stopped?usageSqlV2(4)+',':'';
 const where=`($1='' OR u.email ILIKE $2 OR u.name ILIKE $2 OR u.username ILIKE $2 OR u.id=$3::int) AND ${stopped?'u.id IN (SELECT user_id FROM stopped)':"($4='all' OR ($4='revoked')=(r.user_id IS NOT NULL))"}`;
 const match=[text,containsPatternV2(text),id,stopped?days:status];
 const total=Number((await db.query(`WITH ${rule}found AS (SELECT 1 ${accountFromV2} WHERE ${where}) SELECT count(*)::int AS n FROM found`,match)).rows[0].n);
 const order=accountSortsV2[sort];
 const rows=order?(await db.query(`WITH ${rule}${accountRowsSqlV2(`SELECT * FROM (SELECT ${accountColumnsV2},${order.key} AS sort_key ${accountFromV2} ${order.from} WHERE ${where}) u
  WHERE ($5::bigint IS NULL OR (u.sort_key,u.id)<($5::bigint,$6::bigint)) ORDER BY u.sort_key DESC,u.id DESC LIMIT $7`,'u.sort_key DESC,u.id DESC')}`,[...match,...(before?before.split('.'):[null,null]),limit+1])).rows
 :(await db.query(`WITH ${rule}${accountRowsSqlV2(`SELECT ${accountColumnsV2} ${accountFromV2}
  WHERE ${where} AND ($5::bigint IS NULL OR u.id<$5) ORDER BY u.id DESC LIMIT $6`)}`,[...match,before,limit+1])).rows;
 const page=rows.slice(0,limit),last=page[page.length-1];
 return {total,next:rows.length>limit?(order?String(last.sort_key)+'.':'')+String(last.id):null,users:page.map(row=>accountRowV2(row,isAdmin))};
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

/** GET /api/admin/stats, /users, /users/:id, its lists and /audit; `path` is what follows /api/admin/. False when the route is not one of them. */
export async function handleAdminPanelV2(res:ServerResponse,path:string[],params:URLSearchParams,db:QueryableV2,isAdmin:IsAdminV2):Promise<boolean>{
 const route=path[0];
 if(path.length>1)return route==='users'&&await handleAdminUserV2(res,path.slice(1),params,db,isAdmin);
 if(route==='stats'){
  const days=params.get('days')??'30';
  if(!['7','30','90'].includes(days))send(res,400,{error:'Days must be 7, 30 or 90.'});
  else send(res,200,await stats(db,Number(days)));
  return true;
 }
 if(route!=='users'&&route!=='audit')return false;
 const limit=params.get('limit')??'50',before=params.get('before')||null,sort=route==='users'&&params.get('sort')||'newest';
 if(!Object.hasOwn(accountSortsV2,sort)){send(res,400,{error:'Invalid sort'});return true;}
 if(!/^\d{1,3}$/.test(limit)||Number(limit)<1||Number(limit)>100||(before&&!userCursorV2(sort,before))){send(res,400,{error:'Invalid page'});return true;}
 if(route==='audit'){
  const action=params.get('action')||'';
  if(action&&!(adminActionsV2 as readonly string[]).includes(action))send(res,400,{error:'Invalid action'});
  else send(res,200,await audit(db,action,Number(limit),before));
  return true;
 }
 const q=(params.get('q')||'').trim(),status=params.get('status')||'all',days=params.get('days')??'30';
 if(q.length>100||q.includes('\0')||!['all','active','revoked','stopped'].includes(status)){send(res,400,{error:'Invalid search'});return true;}
 if(status==='stopped'&&!['30','90'].includes(days)){send(res,400,{error:'Days must be 30 or 90.'});return true;}
 send(res,200,await users(db,{q,status,days:Number(days),sort,limit:Number(limit),before},isAdmin));
 return true;
}
