// T205: limits of the e-mails sent from Pitch (pitch-emails.ts), also shown by the Gmail status.
import type {QueryableV2} from '../../../packages/shared/contracts.js';

export const EMAIL_LIMITS=Object.freeze({recipients:10,items:20,tracks:100,subject:150,message:2000,perDay:50});

/** How many addresses the account may still send to; every try in the last 24 hours counts. */
export async function emailsLeftToday(db:QueryableV2,owner:number):Promise<number>{
 const used=(await db.query(`SELECT COALESCE(sum(attempts),0)::int AS n FROM v2_pitch_email_recipients
  WHERE owner_id=$1 AND queued_at>now()-interval '24 hours'`,[owner])).rows[0];
 return Math.max(0,EMAIL_LIMITS.perDay-Number(used?.n));
}
