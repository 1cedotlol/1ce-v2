// T223: who may have a password checked now, decided BEFORE the costly check.
//
// Every guess is counted first and refused past the limit, so nothing past the
// limit is ever verified, not even the right password.
//
// A stranger must not be able to lock the owner out:
//  - A browser where this account already signed in carries a signed cookie and has
//    its own allowance. Guesses from other browsers never spend it, and it does not
//    depend on the client address or on the shared password budget.
//  - From a browser the account does not know, guesses count per address + e-mail.
//    One address can put at most 99 of its guesses in any account window, so it never
//    reaches the per-account ceiling (120) alone. The ceiling exists for guesses
//    spread over many addresses, and only then can a NEW browser of the owner have to
//    wait (or sign in with Google, which none of this touches).
//
// Subjects are the e-mail as typed, never whether it exists: a missing account
// passes the same gates, spends the same budget and gets the same answers.
import {createHmac,hkdfSync,timingSafeEqual} from 'node:crypto';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {clearRateLimit,rateLimitExceeded,rateLimitWaitSeconds} from './api-rate-limits.js';
import {passwordWorkLimiter,passwordWorkPolicy} from './login-admission.js';
import {olderSecretsV2,publishingConfig} from './publishing-secrets.js';

export const loginLimitsV2=Object.freeze({
 /** One address, any e-mail. Below the burst of 48, so one address cannot drain the shared budget. */
 source:{scope:'login-source',limit:40,minutes:1},
 /** One address on one e-mail. */
 origin:{scope:'login-origin',limit:20,minutes:15},
 /** One e-mail, all unknown browsers. Holds even if the address could be forged. */
 account:{scope:'login-account',limit:120,minutes:60},
 /** One account, all its known browsers. */
 browser:{scope:'login-browser',limit:20,minutes:15}
});
/** Sign-ins with Google one address may start (T228). Each one stores a row until it expires. */
export const googleLoginLimitV2=Object.freeze({scope:'login-google',limit:60,minutes:15});
/** `knownUserId`: the account, only when this browser proved it signed in to it before. */
export type PasswordGuessV2={email:string;ip:string;knownUserId:number|null};
export type GuessAdmissionV2={ok:true}|{ok:false;reason:'limited'|'busy';retryAfter:number};
export const LOGIN_BUSY_SECONDS_V2=10;

const originSubject=(guess:PasswordGuessV2)=>guess.ip+' '+guess.email;

/** Counts one guess and says whether its password may be checked. Guesses refused by a used-up limit are not counted. */
export async function admitPasswordGuessV2(pool:QueryableV2,guess:PasswordGuessV2):Promise<GuessAdmissionV2>{
 const stranger=guess.knownUserId===null;
 const limits=stranger
  ?[{...loginLimitsV2.source,subject:guess.ip},{...loginLimitsV2.origin,subject:originSubject(guess)},{...loginLimitsV2.account,subject:guess.email}]
  :[{...loginLimitsV2.browser,subject:String(guess.knownUserId)}];
 const waitTime=async()=>Math.max(...await Promise.all(limits.map(l=>rateLimitWaitSeconds(pool,l.scope,l.subject,l.limit,l.minutes))));
 const limited=(seconds:number):GuessAdmissionV2=>({ok:false,reason:'limited',retryAfter:Math.max(1,seconds)});
 const wait=await waitTime();
 if(wait)return limited(wait);
 // Counted before the check, so guesses sent in parallel cannot all slip through, and
 // one after the other: what an address's own limit stops never reaches the account's.
 for(const [index,l] of limits.entries()){
  if(await rateLimitExceeded(pool,l.scope,l.subject,l.limit,l.minutes))return limited(await waitTime());
  // The shared budget (login-admission.ts) bounds the work strangers can cause. A
  // known browser skips it: a flood of guesses must not lock out the account's owner.
  if(stranger&&index===0&&(!passwordWorkLimiter.take()||
   await rateLimitExceeded(pool,'login-work','all-identities',passwordWorkPolicy.sharedPerMinute,1)))
   return {ok:false,reason:'busy',retryAfter:LOGIN_BUSY_SECONDS_V2};
 }
 return {ok:true};
}
/** The right password: signing in often is not guessing. The account ceiling keeps its count. */
export async function forgetPasswordGuessesV2(pool:QueryableV2,guess:PasswordGuessV2):Promise<void>{
 if(guess.knownUserId!==null)await clearRateLimit(pool,loginLimitsV2.browser.scope,String(guess.knownUserId));
 else await clearRateLimit(pool,loginLimitsV2.origin.scope,originSubject(guess));
}

// The known-browser cookie: an expiry and a signature over account + expiry. It
// opens nothing, holds no account data and only selects which limit applies.
export const browserCookieNameV2='onece_v2_browser';
const LIFETIME_SECONDS=180*24*60*60;
function browserSignature(secret:string,userId:number,expires:number):Buffer{
 const key=Buffer.from(hkdfSync('sha256',secret,'1ce-v2-login','known-browser-v1',32));
 return createHmac('sha256',key).update(userId+'.'+expires).digest();
}
// Same server secret as the connected accounts, under its own label. Without one
// there is no cookie and every browser counts as unknown.
const browserSecret=()=>publishingConfig()?.encryptionSecret||null;
function browserSecondsLeft(value:string|undefined,userId:number,now:number,secrets:readonly string[]):number{
 const match=/^(\d{10})\.([A-Za-z0-9_-]{43})$/.exec(value||'');
 if(!match)return 0;
 const expires=Number(match[1]),given=Buffer.from(match[2],'base64url');
 if(!secrets.some(secret=>timingSafeEqual(given,browserSignature(secret,userId,expires))))return 0;
 return Math.max(0,expires-Math.floor(now/1000));
}
/** A cookie signed before PUBLISH_TOKEN_KEY existed still counts (T228). */
export function knownBrowserV2(value:string|undefined,userId:number,now=Date.now()):boolean{
 const secret=browserSecret();
 return secret!==null&&browserSecondsLeft(value,userId,now,[secret,...olderSecretsV2(secret)])>0;
}
/** The Set-Cookie value for a browser signed in to this account; null while its cookie is still good and signed with today's key. */
export function knownBrowserCookieV2(value:string|undefined,userId:number,now=Date.now()):string|null{
 const secret=browserSecret();
 if(!secret||browserSecondsLeft(value,userId,now,[secret])>LIFETIME_SECONDS/2)return null;
 const expires=Math.floor(now/1000)+LIFETIME_SECONDS,signature=browserSignature(secret,userId,expires).toString('base64url');
 return `${browserCookieNameV2}=${expires}.${signature}; HttpOnly; Secure; SameSite=None; Path=/; Max-Age=${LIFETIME_SECONDS}`;
}

/** Hourly: drops sign-in counters whose windows are over (the longest is one hour) and Google sign-ins that ended. */
export function startLoginLimitCleanupV2(db:QueryableV2):()=>void{
 const run=()=>{
  void deleteOldLoginLimitsV2(db).catch(()=>console.error('v2 login limit cleanup failed'));
  void deleteOldGoogleLoginsV2(db).catch(()=>console.error('v2 google login cleanup failed'));
 };
 run();
 const timer=setInterval(run,60*60_000);timer.unref();
 return()=>clearInterval(timer);
}
export async function deleteOldLoginLimitsV2(db:QueryableV2):Promise<number>{
 const result=await db.query("DELETE FROM v2_api_rate_limits WHERE scope LIKE 'login-%' AND window_started_at<now()-interval '2 hours'");
 return Number(result.rowCount||0);
}
/** An attempt lives 10 minutes, and its login code 5 more after Google answers; an hour later nothing can use it. */
export async function deleteOldGoogleLoginsV2(db:QueryableV2):Promise<number>{
 const result=await db.query("DELETE FROM account_google_login_attempts WHERE expires_at<now()-interval '1 hour'");
 return Number(result.rowCount||0);
}
