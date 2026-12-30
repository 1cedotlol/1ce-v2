// T193: log of admin actions. The entry is written in the action's own transaction,
// so an action never happens without its entry. Ids only; the table is append-only.
import type {QueryableV2} from '../../../packages/shared/contracts.js';

export type AdminTxClientV2=QueryableV2&{release():void};
export type AdminPoolV2=QueryableV2&{connect():Promise<AdminTxClientV2>};
export const adminActionsV2=['invite.approve','invite.decline','account.revoke','account.restore','invite_limit.change',
 'two_factor.enable','two_factor.disable','two_factor.recovery_codes','two_factor.verify','two_factor.failed',
 'login.account_failures','login.total_failures'] as const;
/** The author of entries no admin caused, such as the login alerts (T223). Accounts start at 1. */
export const SYSTEM_ADMIN_ID_V2=0;
export type AdminActionV2=typeof adminActionsV2[number];
export type AdminTargetV2={type:'account'|'invite';id:number|string};

export async function recordAdminActionV2(db:QueryableV2,adminId:number,action:AdminActionV2,target:AdminTargetV2|null=null,details:Record<string,unknown>={}):Promise<void>{
 await db.query('INSERT INTO v2_admin_audit(admin_id,action,target_type,target_id,details) VALUES($1,$2,$3,$4,$5::jsonb)',
  [adminId,action,target?.type??null,target?.id??null,JSON.stringify(details)]);
}

export async function adminTxV2<T>(pool:AdminPoolV2,work:(db:QueryableV2)=>Promise<T>):Promise<T>{
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const out=await work(db);
  await db.query('COMMIT');
  return out;
 }catch(error){try{await db.query('ROLLBACK');}catch{}throw error;}
 finally{db.release();}
}
