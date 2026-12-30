// T223: tells the admins about many failed sign-ins, on one account or in total.
// At most one alert per reason per hour. An alert is an admin audit entry (written
// by the system, admin id 0) and `alerts` in the admin's GET /api/notifications.
// It never holds a password, a token, an address or an e-mail.
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {adminTxV2,recordAdminActionV2,SYSTEM_ADMIN_ID_V2,type AdminPoolV2} from './admin-audit.js';
import {rateLimitExceeded,rateLimitWaitSeconds} from './api-rate-limits.js';
import {betaAdminV2} from './beta-invites.js';
import {redactSensitiveLogText} from './safe-logs.js';

export const loginAlertPolicyV2=Object.freeze({
 minutes:60,
 /** More failures than this in one hour, wrong or refused past the limit, raise the alert. */
 account:{action:'login.account_failures',scope:'login-failed-account',moreThan:50},
 total:{action:'login.total_failures',scope:'login-failed-total',moreThan:200}
} as const);
type ReasonV2='account'|'total';

async function count(pool:AdminPoolV2,reason:ReasonV2,subject:string,accountId:number|null):Promise<void>{
 const {minutes}=loginAlertPolicyV2,{action,scope,moreThan}=loginAlertPolicyV2[reason];
 if(!await rateLimitExceeded(pool,scope,subject,moreThan,minutes))return;
 // Read first: during an attack almost every failure ends here, without a transaction.
 if(await rateLimitWaitSeconds(pool,'login-alert',reason,1,minutes))return;
 // The hourly mark and the entry are saved together; of parallel failures one writes.
 await adminTxV2(pool,async db=>{
  if(await rateLimitExceeded(db,'login-alert',reason,1,minutes))return;
  await recordAdminActionV2(db,SYSTEM_ADMIN_ID_V2,action,accountId===null?null:{type:'account',id:accountId},{moreThan,minutes});
 });
}
/** Counts one failed sign-in; `accountId` is null when the e-mail has no account. Never throws. */
export async function noteFailedLoginV2(pool:AdminPoolV2,accountId:number|null):Promise<void>{
 try{
  if(accountId!==null)await count(pool,'account',String(accountId),accountId);
  await count(pool,'total','all-accounts',null);
 }catch(error){console.error('v2 login alert failed',redactSensitiveLogText(String((error as Error)?.message||'')));}
}

export type LoginAlertV2={id:string;reason:ReasonV2;moreThan:number;minutes:number;createdAt:unknown;unread:boolean};
/** Newest first, last 30 days. Null for everyone who is not an admin. */
export async function loginAlertsV2(db:QueryableV2,user:{id:number;email?:string|null},seen:unknown):Promise<LoginAlertV2[]|null>{
 if(!betaAdminV2(user))return null;
 const rows=await db.query(`SELECT id,action,details,at FROM v2_admin_audit
  WHERE action=ANY($1::text[]) AND at>now()-interval '30 days' ORDER BY id DESC LIMIT 20`,[[loginAlertPolicyV2.account.action,loginAlertPolicyV2.total.action]]);
 return rows.rows.map(row=>{
  const details=row.details as {moreThan:number;minutes:number};
  return {id:'login-'+String(row.id),reason:row.action===loginAlertPolicyV2.account.action?'account':'total',
   moreThan:details.moreThan,minutes:details.minutes,createdAt:row.at,unread:!seen||new Date(String(row.at))>new Date(String(seen))};
 });
}
