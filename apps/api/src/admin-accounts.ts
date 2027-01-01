// T231: the rules the admin numbers, the user list and the user sheet share, so the
// same account gives the same answer in all three: active, stopped, last use, storage.
// Contract: docs/admin-api.md. Read-only. Names, dates, counts and sizes only.
import {INVITE_CODE_DEFAULT_USES_V2} from './invite-codes.js';

export const ADMIN_TIME_ZONE_V2='America/Sao_Paulo';
export type IsAdminV2=(user:{id:number;email:string})=>boolean;
type RowV2=Record<string,unknown>;

/** CTE "span": the owner's local days. $n days ending today, and the same number of days before it. */
export const spanSqlV2=(n:number)=>`span AS (SELECT (now() AT TIME ZONE '${ADMIN_TIME_ZONE_V2}')::date AS today,
   ((now() AT TIME ZONE '${ADMIN_TIME_ZONE_V2}')::date-$${n}::int+1)::timestamp AT TIME ZONE '${ADMIN_TIME_ZONE_V2}' AS since,
   ((now() AT TIME ZONE '${ADMIN_TIME_ZONE_V2}')::date-2*$${n}::int+1)::timestamp AT TIME ZONE '${ADMIN_TIME_ZONE_V2}' AS before)`;

/** Beats and packs that came through an upload link are someone else's action, not the owner's. */
export const beatFromPortalV2=(b:string)=>`EXISTS(SELECT 1 FROM v2_portal_submission_files f WHERE f.file_id=${b}.audio_file_id AND f.beat_id=${b}.id)`;
export const packFromPortalV2=(p:string)=>`EXISTS(SELECT 1 FROM v2_portal_submissions s WHERE s.owner_id=${p}.user_id AND s.kind='pack' AND s.project_id=${p}.id)`;

/**
 * CTEs that say who used 1CE. 1CE keeps no visits, so this reads what it does keep:
 *  - "dated": records with their own date, equally good for both periods;
 *  - "touched": places that keep only the latest use, so only good for the current period.
 * "seen" has one row per account with a dated record. "stopped" has the accounts with
 * access that were seen in the previous period and left no trace at all in this one, and
 * "at", their last use: the same date as "used.at" below, without reading every table again.
 */
export const usageSqlV2=(n:number)=>`${spanSqlV2(n)},
  dated AS (
   SELECT user_id,created_at AS at FROM account_sessions,span WHERE created_at>=before
   UNION ALL SELECT user_id,created_at FROM account_desktop_sessions,span WHERE created_at>=before
   UNION ALL SELECT b.user_id,b.created_at FROM library_beats b,span WHERE b.created_at>=before AND NOT ${beatFromPortalV2('b')}
   UNION ALL SELECT p.user_id,p.created_at FROM library_packs p,span WHERE p.created_at>=before AND NOT ${packFromPortalV2('p')}
   UNION ALL SELECT owner_id,created_at FROM v2_project_share_links,span WHERE created_at>=before
   UNION ALL SELECT user_id,created_at FROM v2_publication_jobs,span WHERE created_at>=before
   UNION ALL SELECT user_id,created_at FROM account_mcp_activity,span WHERE created_at>=before),
  seen AS (SELECT user_id,bool_or(at>=since) AS in_period,bool_or(at<since) AS previously,max(at) AS last_at FROM dated,span GROUP BY user_id),
  touched AS (
   SELECT user_id FROM account_desktop_sessions,span WHERE last_used_at>=since
   UNION SELECT user_id FROM account_api_keys,span WHERE last_used_at>=since
   UNION SELECT user_id FROM account_mcp_connections,span WHERE last_used_at>=since),
  stopped AS (SELECT s.user_id,GREATEST(s.last_at,(SELECT max(x.last_used_at) FROM account_desktop_sessions x WHERE x.user_id=s.user_id),
    (SELECT max(x.last_used_at) FROM account_api_keys x WHERE x.user_id=s.user_id),(SELECT max(x.last_used_at) FROM account_mcp_connections x WHERE x.user_id=s.user_id)) AS at
   FROM seen s WHERE s.previously AND NOT s.in_period
   AND NOT EXISTS(SELECT 1 FROM touched t WHERE t.user_id=s.user_id)
   AND NOT EXISTS(SELECT 1 FROM v2_beta_revocations r WHERE r.user_id=s.user_id))`;
/** A web sign-in lasts 7 days and leaves no new record, so 7 silent days prove nothing. */
export const stoppedKnownV2=(days:number)=>days>7;

/** Lateral "used" for the account `u`: every kind of last use that is still stored, and the latest of them. */
const lastUseSql=`LATERAL (SELECT *,GREATEST(web_sign_in,desktop,api_key,connected_app,action) AS at FROM (SELECT
    (SELECT max(x.created_at) FROM account_sessions x WHERE x.user_id=u.id) AS web_sign_in,
    (SELECT max(x.last_used_at) FROM account_desktop_sessions x WHERE x.user_id=u.id) AS desktop,
    (SELECT max(x.last_used_at) FROM account_api_keys x WHERE x.user_id=u.id) AS api_key,
    GREATEST((SELECT max(x.last_used_at) FROM account_mcp_connections x WHERE x.user_id=u.id),
     (SELECT max(x.created_at) FROM account_mcp_activity x WHERE x.user_id=u.id)) AS connected_app,
    GREATEST((SELECT b.created_at FROM library_beats b WHERE b.user_id=u.id AND NOT ${beatFromPortalV2('b')} ORDER BY b.created_at DESC LIMIT 1),
     (SELECT p.created_at FROM library_packs p WHERE p.user_id=u.id AND NOT ${packFromPortalV2('p')} ORDER BY p.created_at DESC LIMIT 1),
     l.last_link,(SELECT max(x.created_at) FROM v2_publication_jobs x WHERE x.user_id=u.id)) AS action) kinds) used`;
const linksSql=`LATERAL (SELECT count(*)::int AS sends,max(x.created_at) AS last_link FROM v2_project_share_links x WHERE x.owner_id=u.id) l`;

/** The upload limit counts these files (same rule as library-files.ts), the trash included. */
export const countedFileSqlV2=`(status='ready' OR (status='pending' AND created_at>now()-interval '30 minutes'))`;
/** The account's own limit; null if its plan is missing. */
export const quotaSqlV2=(id:string)=>`(SELECT storage_limit_bytes FROM v2_storage_plans WHERE code=COALESCE((SELECT plan_code FROM v2_account_storage_plans WHERE user_id=${id}),'default'))`;

/** Columns a page of accounts needs; wrap them with accountRowsSqlV2. */
export const accountColumnsV2='u.id,u.email,u.name,u.username,u.created_at,r.revoked_at';
export const accountFromV2='FROM account_users u LEFT JOIN v2_beta_revocations r ON r.user_id=u.id';
/**
 * T235: orders of the user list besides the newest account first. `key` is a whole number,
 * biggest first, and the account id settles equal keys, so a page can go on from "key.id".
 * An account without any stored use, or without files, has key 0 and comes last.
 */
export const accountSortsV2:Readonly<Record<string,{from:string;key:string}|null>>=Object.freeze({
 newest:null,
 last_use:{from:`CROSS JOIN ${linksSql} CROSS JOIN ${lastUseSql}`,key:'COALESCE((extract(epoch FROM used.at)*1000000)::bigint,0)'},
 storage:{from:`LEFT JOIN (SELECT user_id,sum(byte_size)::bigint AS bytes FROM library_files WHERE ${countedFileSqlV2} GROUP BY user_id) held ON held.user_id=u.id`,key:'COALESCE(held.bytes,0)'}
});
/** The page is cut first; only its accounts are then counted, all in one query. */
export const accountRowsSqlV2=(page:string,order='u.id DESC')=>`people AS (${page})
  SELECT u.*,c.max_uses,c.used AS code_used,l.sends,used.web_sign_in,used.desktop,used.api_key,used.connected_app,used.action,used.at AS last_active_at,
   (SELECT count(*) FROM library_beats b WHERE b.user_id=u.id AND b.deleted_at IS NULL)::int AS beats,
   (SELECT count(*) FROM library_packs p WHERE p.user_id=u.id AND p.deleted_at IS NULL)::int AS packs,
   (SELECT count(*) FROM v2_share_events e WHERE e.owner_id=u.id AND e.event='open')::int AS opens,
   (SELECT COALESCE(sum(f.byte_size),0) FROM library_files f WHERE f.user_id=u.id AND ${countedFileSqlV2})::text AS used_bytes
  FROM people u LEFT JOIN v2_invite_codes c ON c.user_id=u.id CROSS JOIN ${linksSql} CROSS JOIN ${lastUseSql} ORDER BY ${order}`;
export const accountRowV2=(row:RowV2,isAdmin:IsAdminV2)=>({
 userId:Number(row.id),email:String(row.email),name:row.name??null,username:row.username??null,createdAt:row.created_at,
 status:row.revoked_at?'revoked':'active',revokedAt:row.revoked_at??null,admin:isAdmin({id:Number(row.id),email:String(row.email)}),
 invites:{maxUses:Number(row.max_uses??INVITE_CODE_DEFAULT_USES_V2),used:Number(row.code_used??0)},
 beats:row.beats,packs:row.packs,sends:row.sends,opens:row.opens,usedBytes:Number(row.used_bytes),lastActiveAt:row.last_active_at??null});
/** Who an entry is about, with the same fields as the user list. Null without an id. */
export const personV2=(row:RowV2)=>row.user_id==null?null:
 {userId:Number(row.user_id),name:row.name??null,username:row.username??null,email:String(row.email)};
