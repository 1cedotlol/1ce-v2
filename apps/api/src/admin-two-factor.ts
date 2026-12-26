// T193: two-step sign-in for admins (RFC 6238 codes, any authenticator app).
// Contract: docs/admin-api.md. The secret is encrypted at rest, recovery codes are
// stored as SHA-256, and a passed second step belongs to one web session.
import type {IncomingMessage,ServerResponse} from 'node:http';
import {createHash,createHmac,randomBytes,randomInt,timingSafeEqual} from 'node:crypto';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {rateLimitExceeded} from './api-rate-limits.js';
import {adminTxV2,recordAdminActionV2,type AdminPoolV2} from './admin-audit.js';
import {publishingConfig,sealPublishing,openPublishing} from './publishing-secrets.js';
import {sendJson as send,readJsonObject} from './http.js';

const STEP_SECONDS=30,VERIFIED_HOURS=12,SETUP_MINUTES=15,ATTEMPTS=10,ATTEMPT_MINUTES=15,RECOVERY_CODES=10;
const BASE32='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const RECOVERY_ALPHABET='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');

export function base32V2(bytes:Uint8Array):string{
 let bits=0,value=0,out='';
 for(const byte of bytes){
  value=(value<<8)|byte;bits+=8;
  while(bits>=5){out+=BASE32[(value>>>(bits-5))&31];bits-=5;}
  value&=(1<<bits)-1;
 }
 return bits?out+BASE32[(value<<(5-bits))&31]:out;
}
function fromBase32(text:string):Buffer{
 let bits=0,value=0;const out:number[]=[];
 for(const char of text){
  const digit=BASE32.indexOf(char);
  if(digit<0)throw Error('Invalid authenticator secret');
  value=(value<<5)|digit;bits+=5;
  if(bits>=8){out.push((value>>>(bits-8))&255);bits-=8;}
  value&=(1<<bits)-1;
 }
 return Buffer.from(out);
}
export function totpAtV2(secret:string,step:number):string{
 const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(step));
 const digest=createHmac('sha1',fromBase32(secret)).update(counter).digest();
 const offset=digest[digest.length-1]&15;
 return String((digest.readUInt32BE(offset)&0x7fffffff)%1_000_000).padStart(6,'0');
}
/** The time step a code belongs to (one step of clock drift either way), or null. */
export function matchTotpV2(secret:string,code:string,now=Date.now()):number|null{
 if(!/^\d{6}$/.test(code))return null;
 const current=Math.floor(now/1000/STEP_SECONDS);
 let found:number|null=null;
 for(const step of [current-1,current,current+1])if(timingSafeEqual(Buffer.from(totpAtV2(secret,step)),Buffer.from(code)))found=step;
 return found;
}
export function normalizeRecoveryCodeV2(value:string):string|null{
 const code=value.toUpperCase().replace(/[\s-]/g,'');
 return code.length===10&&[...code].every(char=>RECOVERY_ALPHABET.includes(char))?code:null;
}
const newRecoveryCode=()=>Array.from({length:10},()=>RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]).join('');

export type AdminSecondStepV2={enabled:boolean;verified:boolean;required:boolean;recoveryCodesLeft:number};
const required=()=>process.env.ADMIN_2FA_REQUIRED==='true';

export async function adminSecondStepV2(db:QueryableV2,adminId:number,sessionHash:string|undefined):Promise<AdminSecondStepV2>{
 const row=(await db.query(`SELECT EXISTS(SELECT 1 FROM v2_admin_verified_sessions s WHERE s.user_id=t.user_id AND s.token_hash=$2 AND s.verified_until>now()) AS verified,
   (SELECT count(*) FROM v2_admin_recovery_codes r WHERE r.user_id=t.user_id AND r.used_at IS NULL)::int AS codes
  FROM v2_admin_two_factor t WHERE t.user_id=$1 AND t.confirmed_at IS NOT NULL`,[adminId,sessionHash??''])).rows[0];
 return {enabled:!!row,verified:row?.verified===true,required:required(),recoveryCodesLeft:Number(row?.codes??0)};
}
/** Null when the admin may go on; otherwise the refusal to send. */
export function secondStepRefusalV2(state:AdminSecondStepV2):{error:string;code:string}|null{
 if(state.enabled)return state.verified?null:{error:'Enter the code from your authenticator app.',code:'two_factor_required'};
 return state.required?{error:'Set up two-step sign-in to use the admin.',code:'two_factor_setup_required'}:null;
}

class Refusal extends Error{constructor(readonly status:number,readonly code:string,message:string){super(message);}}
const invalidCode=()=>new Refusal(400,'invalid_code','This code is not valid. Wait for the next one and try again.');
const notEnabled=()=>new Refusal(409,'two_factor_not_enabled','Two-step sign-in is off.');
const context=(adminId:number)=>'admin-two-factor:'+adminId;
function encryptionSecret():string{
 const secret=publishingConfig()?.encryptionSecret;
 if(!secret)throw new Refusal(503,'two_factor_unavailable','Two-step sign-in is not available right now.');
 return secret;
}
function openSecret(cipher:string,adminId:number):string{
 const key=encryptionSecret();
 try{return openPublishing(cipher,context(adminId),key);}
 catch{throw new Refusal(503,'two_factor_unavailable','Two-step sign-in is not available right now.');}
}

async function secretRow(db:QueryableV2,adminId:number):Promise<{cipher:string;confirmed:boolean;fresh:boolean;lastStep:number}|null>{
 const row=(await db.query(`SELECT secret_cipher,confirmed_at IS NOT NULL AS confirmed,created_at>now()-($2::int*interval '1 minute') AS fresh,last_step
  FROM v2_admin_two_factor WHERE user_id=$1 FOR UPDATE`,[adminId,SETUP_MINUTES])).rows[0];
 return row?{cipher:String(row.secret_cipher),confirmed:row.confirmed===true,fresh:row.fresh===true,lastStep:Number(row.last_step)}:null;
}
/** Accepts an app code once: the row is locked, and a step at or before the last one is refused. */
async function spendAppCode(db:QueryableV2,adminId:number,row:{cipher:string;lastStep:number},code:string):Promise<boolean>{
 const step=matchTotpV2(openSecret(row.cipher,adminId),code);
 if(step===null||step<=row.lastStep)return false;
 await db.query('UPDATE v2_admin_two_factor SET last_step=$2 WHERE user_id=$1',[adminId,step]);
 return true;
}
async function verifySession(db:QueryableV2,adminId:number,sessionHash:string):Promise<string>{
 const row=(await db.query(`INSERT INTO v2_admin_verified_sessions(token_hash,user_id,verified_until) VALUES($1,$2,now()+($3::int*interval '1 hour'))
  ON CONFLICT(token_hash) DO UPDATE SET user_id=EXCLUDED.user_id,verified_until=EXCLUDED.verified_until RETURNING verified_until`,[sessionHash,adminId,VERIFIED_HOURS])).rows[0];
 return new Date(row.verified_until as string).toISOString();
}
async function replaceRecoveryCodes(db:QueryableV2,adminId:number):Promise<string[]>{
 const codes=new Set<string>();while(codes.size<RECOVERY_CODES)codes.add(newRecoveryCode());
 await db.query('DELETE FROM v2_admin_recovery_codes WHERE user_id=$1',[adminId]);
 await db.query('INSERT INTO v2_admin_recovery_codes(user_id,code_hash) SELECT $1,unnest($2::text[])',[adminId,[...codes].map(sha)]);
 return [...codes].map(code=>code.slice(0,5)+'-'+code.slice(5));
}

async function run(route:string,body:Record<string,unknown>|null,pool:AdminPoolV2,admin:{id:number;email:string},sessionHash:string):Promise<unknown>{
 const adminId=admin.id;
 if(route==='setup'){
  const key=encryptionSecret(),secret=base32V2(randomBytes(20));
  // Starting over is allowed only until the setup is confirmed.
  const saved=await pool.query(`INSERT INTO v2_admin_two_factor(user_id,secret_cipher) VALUES($1,$2)
   ON CONFLICT(user_id) DO UPDATE SET secret_cipher=EXCLUDED.secret_cipher,created_at=now(),last_step=0
   WHERE v2_admin_two_factor.confirmed_at IS NULL RETURNING user_id`,[adminId,sealPublishing(secret,context(adminId),key)]);
  if(!saved.rowCount)throw new Refusal(409,'two_factor_enabled','Two-step sign-in is already on.');
  return {secret,otpauthUrl:`otpauth://totp/${encodeURIComponent('1CE Admin:'+admin.email)}?secret=${secret}&issuer=${encodeURIComponent('1CE Admin')}&algorithm=SHA1&digits=6&period=${STEP_SECONDS}`};
 }
 const code=typeof body?.code==='string'&&body.code.length<=40?body.code.trim():'';
 if(await rateLimitExceeded(pool,'admin-two-factor',adminId,ATTEMPTS,ATTEMPT_MINUTES))
  throw new Refusal(429,'too_many_attempts','Too many attempts. Try again in 15 minutes.');
 const appCode=code.replace(/\s/g,'');
 return adminTxV2(pool,async db=>{
  const row=await secretRow(db,adminId);
  if(route==='confirm'){
   if(row?.confirmed)throw new Refusal(409,'two_factor_enabled','Two-step sign-in is already on.');
   if(!row?.fresh)throw new Refusal(409,'two_factor_setup_missing','Start the setup again.');
   if(!await spendAppCode(db,adminId,row,appCode))throw invalidCode();
   await db.query('UPDATE v2_admin_two_factor SET confirmed_at=now() WHERE user_id=$1',[adminId]);
   const recoveryCodes=await replaceRecoveryCodes(db,adminId),verifiedUntil=await verifySession(db,adminId,sessionHash);
   await recordAdminActionV2(db,adminId,'two_factor.enable');
   return {verifiedUntil,recoveryCodes};
  }
  if(!row?.confirmed)throw notEnabled();
  if(route==='verify'){
   let method='app';
   if(!await spendAppCode(db,adminId,row,appCode)){
    const recovery=normalizeRecoveryCodeV2(code);
    const used=recovery?await db.query('UPDATE v2_admin_recovery_codes SET used_at=now() WHERE user_id=$1 AND code_hash=$2 AND used_at IS NULL',[adminId,sha(recovery)]):null;
    if(!used?.rowCount)throw invalidCode();
    method='recovery';
   }
   const verifiedUntil=await verifySession(db,adminId,sessionHash);
   await recordAdminActionV2(db,adminId,'two_factor.verify',null,{method});
   return {verifiedUntil,recoveryCodesLeft:(await adminSecondStepV2(db,adminId,sessionHash)).recoveryCodesLeft};
  }
  // Changing the protection itself needs a verified session and a fresh app code.
  const refusal=secondStepRefusalV2(await adminSecondStepV2(db,adminId,sessionHash));
  if(refusal)throw new Refusal(403,refusal.code,refusal.error);
  if(route==='disable'&&required())throw new Refusal(409,'two_factor_mandatory','Two-step sign-in is mandatory for admins.');
  if(!await spendAppCode(db,adminId,row,appCode))throw invalidCode();
  if(route==='disable'){
   await db.query('DELETE FROM v2_admin_two_factor WHERE user_id=$1',[adminId]);
   await recordAdminActionV2(db,adminId,'two_factor.disable');
   return {ok:true};
  }
  const recoveryCodes=await replaceRecoveryCodes(db,adminId);
  await recordAdminActionV2(db,adminId,'two_factor.recovery_codes');
  return {recoveryCodes};
 });
}

const routes=['setup','confirm','verify','recovery-codes','disable'];
/** POST /api/admin/two-factor/*. The caller has already checked that this is an admin. */
export async function handleAdminTwoFactorV2(req:IncomingMessage,res:ServerResponse,route:string,pool:AdminPoolV2,admin:{id:number;email:string},sessionHash:string|undefined):Promise<void>{
 if(!routes.includes(route)||!sessionHash){send(res,404,{error:'Not found'});return;}
 if(req.method!=='POST'){send(res,405,{error:'Method not allowed'});return;}
 try{send(res,200,await run(route,await readJsonObject(req,4096),pool,admin,sessionHash));}
 catch(error){
  if(!(error instanceof Refusal))throw error;
  if(error.code==='invalid_code')await recordAdminActionV2(pool,admin.id,'two_factor.failed');
  send(res,error.status,{error:error.message,code:error.code},error.status===429?{'Retry-After':String(ATTEMPT_MINUTES*60)}:{});
 }
}
