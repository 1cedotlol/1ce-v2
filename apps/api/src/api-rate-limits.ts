// PostgreSQL-backed, atomic per-subject rolling windows. Shared by all API
// replicas; never use process-local maps as a security boundary.
import {createHash} from 'node:crypto';
import type {QueryableV2} from '../../../packages/shared/contracts.js';

function checkedSubject(scope:string,subject:string|number,limit:number,windowMinutes:number,hits:number):string{
 if(!/^[a-z][a-z0-9-]{0,39}$/.test(scope)||
  !Number.isSafeInteger(limit)||limit<1||
  !Number.isSafeInteger(windowMinutes)||windowMinutes<1||windowMinutes>1440||
  !Number.isSafeInteger(hits)||hits<1||hits>limit)
  throw new Error('Invalid rate-limit configuration');
 return createHash('sha256').update(String(subject)).digest('hex');
}
/** `hits`: how many times this request counts, such as a ZIP with that many tracks. */
export async function rateLimitExceeded(pool:QueryableV2,scope:string,subject:string|number,limit:number,windowMinutes:number,hits=1):Promise<boolean>{
 const subjectHash=checkedSubject(scope,subject,limit,windowMinutes,hits);
 const result=await pool.query(`INSERT INTO v2_api_rate_limits(scope,subject_hash,window_started_at,hits)
  VALUES($1,$2,now(),$4::int)
  ON CONFLICT (scope,subject_hash) DO UPDATE SET
   hits=CASE WHEN v2_api_rate_limits.window_started_at < now()-($3::int * interval '1 minute')
    THEN $4::int ELSE v2_api_rate_limits.hits+$4::int END,
   window_started_at=CASE WHEN v2_api_rate_limits.window_started_at < now()-($3::int * interval '1 minute')
    THEN now() ELSE v2_api_rate_limits.window_started_at END
  RETURNING hits`,[scope,subjectHash,windowMinutes,hits]);
 return Number(result.rows[0]?.hits)>limit;
}
/** The answer rateLimitExceeded would give now, without counting. */
export async function rateLimitWouldExceed(pool:QueryableV2,scope:string,subject:string|number,limit:number,windowMinutes:number,hits=1):Promise<boolean>{
 const subjectHash=checkedSubject(scope,subject,limit,windowMinutes,hits);
 const result=await pool.query(`SELECT hits FROM v2_api_rate_limits
  WHERE scope=$1 AND subject_hash=$2 AND window_started_at>=now()-($3::int * interval '1 minute')`,[scope,subjectHash,windowMinutes]);
 return Number(result.rows[0]?.hits??0)+hits>limit;
}

export const uploadLimits=Object.freeze({
 maxPending:10,
 initPerHour:240,
 completePerHour:360,
 pendingMinutes:30
});

export async function pruneExpiredRateLimits(pool:QueryableV2,{batchSize=500}:{batchSize?:number}={}):Promise<number>{
 if(!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>2000)
  throw new Error('Invalid rate-limit maintenance batch');
 const result=await pool.query(`WITH old AS (
   SELECT scope,subject_hash FROM v2_api_rate_limits
   WHERE window_started_at<now()-interval '7 days'
   ORDER BY window_started_at
   LIMIT $1
   FOR UPDATE SKIP LOCKED
  )
  DELETE FROM v2_api_rate_limits t USING old
   WHERE t.scope=old.scope AND t.subject_hash=old.subject_hash`,[batchSize]);
 return Number(result.rowCount||0);
}
