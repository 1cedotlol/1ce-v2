// T165: signing in to 1CE Desktop with the 1CE account.
//  POST /auth/desktop/authorize  web session + web Origin, {codeChallenge,accountId} -> {code}: one use,
//                                2 minutes; the /app/desktop-login page hands it to the Desktop
//  POST /auth/desktop/token      {code,codeVerifier,deviceName?} -> a Desktop session: an access token
//                                (15 minutes) and a refresh token (30 days)
//  POST /auth/desktop/refresh    {refreshToken} -> a new pair. A refresh token works once: a spent one
//                                used again ends the whole session (someone may have copied it).
//                                One exception (T239): if the answer was lost, the token just spent
//                                gets the same pair again, for an hour and until that pair is used.
//  POST /auth/desktop/revoke     Authorization: Bearer <access or refresh token> -> ends the session
//  GET    /api/account/desktop-sessions      Settings > Desktop devices (web session only)
//  DELETE /api/account/desktop-sessions/:id  signs that device out at once
// A session lasts at most 90 days. The Desktop routes refuse cookies and Origin:
// a browser never calls them. Codes and tokens are stored only as SHA-256 hashes.
// An access token (dsk_a_...) acts as its account on desktopRouteAllowedV2 routes only.
import {createHash,createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {rateLimitExceeded} from './api-rate-limits.js';
import {sendJson as send,readJsonObject} from './http.js';

type TxClientV2=QueryableV2&{release():void};
type TxPoolV2=QueryableV2&{connect():Promise<TxClientV2>};
type SessionUserV2=(req:IncomingMessage)=>Promise<{id:number|string}|null>;
type OutcomeV2={status:number;data:unknown;commit:boolean};
type TokensV2={accessToken:string;refreshToken:string};
type PairV2=TokensV2&{expiresIn:number;refreshExpiresIn:number};

const CODE_SECONDS=120;
export const DESKTOP_ACCESS_SECONDS_V2=900;
export const DESKTOP_REFRESH_SECONDS_V2=30*24*3600;
export const DESKTOP_SESSION_SECONDS_V2=90*24*3600;
/**
 * How long a renewal can be asked for again, counted from the first time. It covers
 * a dropped connection, a crash and a restart of the PC; asking again never extends it.
 */
export const DESKTOP_RETRY_SECONDS_V2=3600;
/** Signing in on one more device signs out the least recently used one. */
export const DESKTOP_SESSIONS_PER_ACCOUNT_V2=20;
const DEFAULT_DEVICE='1CE Desktop';

const CODE=/^[A-Za-z0-9_-]{43}$/;
const VERIFIER=/^[A-Za-z0-9._~-]{43,128}$/;
const ACCESS=/^dsk_a_[A-Za-z0-9_-]{43}$/;
const REFRESH=/^dsk_r_[A-Za-z0-9_-]{43}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A desktop upload token (desktop-upload-auth.ts) is never read as a session token, whatever it starts with. */
const UPLOAD_TOKEN=/^[A-Za-z0-9_-]{43}$/;
/** What a Desktop access token may reach besides GET /auth/me. */
const DESKTOP_ROUTES_V2=[/^\/api\/library(?:\/|$)/,/^\/api\/desktop\/google-drive(?:\/|$)/,/^\/api\/desktop\/(?:agent|jobs|gmail|emails)(?:\/|$)/];
/** Pitch tab, POST only: connect Instagram (T196), make a share link for one beat or pack, read whether links were opened (T170). */
const DESKTOP_POSTS_V2=[/^\/api\/desktop\/instagram\/connect$/,/^\/api\/public\/share\/(?:beat|pack)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,/^\/api\/sharing\/links\/opens$/];
/** Who may use 1CE Desktop (`u` is account_users): any account whose beta access was not revoked, web beta accounts included. */
const ACCOUNT_ALLOWED='NOT EXISTS (SELECT 1 FROM v2_beta_revocations r WHERE r.user_id=u.id)';
/** T191 Pitch tab: read the account's Instagram DMs. GET only. */
const DESKTOP_GETS_V2=[/^\/api\/instagram\/inbox\//];

export const DESKTOP_SESSION_EXPIRED_V2={error:'Desktop session expired. Sign in again.',code:'desktop_session_expired'};
export const DESKTOP_ROUTE_FORBIDDEN_V2={error:'1CE Desktop cannot use this route.',code:'desktop_route_forbidden'};
const BROWSER_REFUSED={error:'Origin not allowed',code:'desktop_route_forbidden'};
const INVALID_EXCHANGE={error:'Invalid sign-in request',code:'invalid_desktop_exchange'};
const CODE_EXPIRED={error:'This sign-in expired. Sign in again.',code:'desktop_code_expired'};
const UNAVAILABLE={error:'1CE Desktop sign-in is not available for this account.',code:'desktop_unavailable'};
const REVOKED={error:'This Desktop session was signed out to keep the account safe. Sign in again.',code:'desktop_session_revoked'};

const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const randomToken=()=>randomBytes(32).toString('base64url');
const randomPair=():TokensV2=>({accessToken:'dsk_a_'+randomToken(),refreshToken:'dsk_r_'+randomToken()});
/**
 * The pair that replaces a refresh token. The same token and salt always give the
 * same pair, so a repeated renewal needs no stored token and never makes a second
 * pair. The salt alone (all the database has) gives nothing.
 */
function nextPair(refreshToken:string,salt:string):TokensV2{
 const derive=(kind:string)=>createHmac('sha256',refreshToken).update('1ce-desktop-'+kind+':'+salt).digest('base64url');
 return {accessToken:'dsk_a_'+derive('access'),refreshToken:'dsk_r_'+derive('refresh')};
}
const secondsLeft=(column:string)=>`GREATEST(0,FLOOR(EXTRACT(EPOCH FROM (${column}-now()))))::int`;
const iso=(value:unknown)=>value instanceof Date?value.toISOString():String(value);
const outcome=(status:number,data:unknown,commit=true):OutcomeV2=>({status,data,commit});

/**
 * The Desktop session token (access or refresh) a request carries; 'invalid' when
 * its Authorization header starts like one but is not one; null when it carries
 * none (a session cookie, an API key or a desktop upload token).
 */
export function desktopTokenOfRequestV2(req:{headers:IncomingMessage['headers']}):string|null{
 const header=req.headers.authorization;
 const token=typeof header==='string'?/^Bearer\s+(dsk_\S*)\s*$/i.exec(header)?.[1]:undefined;
 if(!token||UPLOAD_TOKEN.test(token))return null;
 return ACCESS.test(token)||REFRESH.test(token)?token:'invalid';
}

/** Publishing, social connections, admin, API keys, account settings and web sessions stay on the website. */
export function desktopRouteAllowedV2(method:string,pathname:string):boolean{
 if(pathname==='/auth/me')return method==='GET';
 if(DESKTOP_POSTS_V2.some(route=>route.test(pathname)))return method==='POST';
 if(DESKTOP_GETS_V2.some(route=>route.test(pathname)))return method==='GET';
 return DESKTOP_ROUTES_V2.some(route=>route.test(pathname));
}

/**
 * The account of a live access token, or null (unknown, expired, session ended,
 * or the account may no longer use the Desktop). Marks the session used, at most
 * once a minute, in the same statement; the first use of a renewed pair also ends
 * the retry of the renewal that made it.
 */
export async function resolveDesktopAccessV2(pool:QueryableV2,token:string):Promise<number|null>{
 if(!ACCESS.test(token))return null;
 const result=await pool.query(`WITH live AS (
   SELECT s.id,s.user_id,s.last_used_at FROM account_desktop_access_tokens a
   JOIN account_desktop_sessions s ON s.id=a.session_id
   JOIN account_users u ON u.id=s.user_id
   WHERE a.token_hash=$1 AND a.expires_at>now() AND s.expires_at>now() AND ${ACCOUNT_ALLOWED}
  ),touched AS (
   UPDATE account_desktop_sessions s SET last_used_at=now(),
    retry_salt=CASE WHEN s.retry_access_hash=$1 THEN NULL ELSE s.retry_salt END FROM live
   WHERE s.id=live.id AND (live.last_used_at<now()-interval '1 minute' OR (s.retry_access_hash=$1 AND s.retry_salt IS NOT NULL))
  )
  SELECT user_id FROM live`,[hash(token)]);
 const id=Number(result.rows[0]?.user_id);
 return Number.isSafeInteger(id)&&id>0?id:null;
}

async function transaction(pool:TxPoolV2,work:(db:TxClientV2)=>Promise<OutcomeV2>):Promise<OutcomeV2>{
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const out=await work(db);
  await db.query(out.commit?'COMMIT':'ROLLBACK');
  return out;
 }catch(error){try{await db.query('ROLLBACK');}catch{}throw error;}
 finally{db.release();}
}

/** Stores a new access + refresh token for the session; neither outlives it. */
async function issuePair(db:QueryableV2,sessionId:string,{accessToken,refreshToken}:TokensV2):Promise<PairV2>{
 const issued=await db.query(`WITH a AS (
   INSERT INTO account_desktop_access_tokens(token_hash,session_id,expires_at)
   SELECT $2,s.id,LEAST(s.expires_at,now()+ $4::int * interval '1 second') FROM account_desktop_sessions s WHERE s.id=$1
   RETURNING expires_at
  ),r AS (
   INSERT INTO account_desktop_refresh_tokens(token_hash,session_id,expires_at)
   SELECT $3,s.id,LEAST(s.expires_at,now()+ $5::int * interval '1 second') FROM account_desktop_sessions s WHERE s.id=$1
   RETURNING expires_at
  )
  SELECT ${secondsLeft('a.expires_at')} AS expires_in,${secondsLeft('r.expires_at')} AS refresh_expires_in FROM a CROSS JOIN r`,
 [sessionId,hash(accessToken),hash(refreshToken),DESKTOP_ACCESS_SECONDS_V2,DESKTOP_REFRESH_SECONDS_V2]);
 const row=issued.rows[0];
 if(!row)throw new Error('Desktop session missing');
 return {accessToken,refreshToken,expiresIn:Number(row.expires_in),refreshExpiresIn:Number(row.refresh_expires_in)};
}

/**
 * The pair of a renewal asked for again: the access token gets its 15 minutes back,
 * the refresh token keeps its first expiry. Null once the refresh token was used.
 */
async function repeatPair(db:QueryableV2,sessionId:string,{accessToken,refreshToken}:TokensV2):Promise<PairV2|null>{
 const row=(await db.query(`WITH r AS (
   SELECT expires_at FROM account_desktop_refresh_tokens
   WHERE token_hash=$3 AND session_id=$1 AND consumed_at IS NULL AND expires_at>now()
  ),a AS (
   UPDATE account_desktop_access_tokens x SET expires_at=LEAST(s.expires_at,now()+ $4::int * interval '1 second')
   FROM account_desktop_sessions s,r WHERE x.token_hash=$2 AND x.session_id=$1 AND s.id=x.session_id
   RETURNING x.expires_at
  )
  SELECT ${secondsLeft('a.expires_at')} AS expires_in,${secondsLeft('r.expires_at')} AS refresh_expires_in FROM a CROSS JOIN r`,
 [sessionId,hash(accessToken),hash(refreshToken),DESKTOP_ACCESS_SECONDS_V2])).rows[0];
 return row?{accessToken,refreshToken,expiresIn:Number(row.expires_in),refreshExpiresIn:Number(row.refresh_expires_in)}:null;
}

const signedIn=(pair:PairV2,user:Record<string,unknown>,sessionId:string)=>({
 ...pair,tokenType:'Bearer',accountId:Number(user.id),sessionId,
 user:{id:Number(user.id),email:String(user.email),name:user.name??null,picture:user.picture??null}
});

/** 1-80 printable characters; null when the Desktop sent something else. */
function deviceNameOf(value:unknown):string|null{
 if(value===undefined||value===null)return DEFAULT_DEVICE;
 if(typeof value!=='string')return null;
 const name=value.replace(/\s+/g,' ').trim();
 if(!name)return DEFAULT_DEVICE;
 return [...name].length<=80&&!/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name)?name:null;
}

function challengeMatches(challenge:string,verifier:string):boolean{
 const expected=Buffer.from(challenge),actual=Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
 return expected.length===actual.length&&timingSafeEqual(expected,actual);
}

async function authorize(req:IncomingMessage,res:ServerResponse,pool:QueryableV2,webOrigin:string,sessionUser:SessionUserV2){
 if(req.headers.origin!==webOrigin){send(res,403,{error:'Origin not allowed'});return;}
 const data=req.headers['content-type']?.split(';')[0]==='application/json'?await readJsonObject(req,2048):null;
 const user=await sessionUser(req);
 if(!user){send(res,401,{error:'Not authenticated'});return;}
 const challenge=data?.codeChallenge,accountId=data?.accountId;
 if(typeof challenge!=='string'||!CODE.test(challenge)||typeof accountId!=='number'||!Number.isSafeInteger(accountId)||
  accountId<1||accountId>2147483647){
  send(res,400,{error:'Invalid authorization request'});return;
 }
 const owner=Number(user.id);
 if(accountId!==owner){send(res,409,{error:'Account changed. Reload before authorizing.'});return;}
 if(await rateLimitExceeded(pool,'desktop-login-consent',owner,30,1)){
  send(res,429,{error:'Too many sign-in requests. Wait a minute.'},{'Retry-After':'60'});return;
 }
 await pool.query('DELETE FROM account_desktop_login_codes WHERE user_id=$1 AND (consumed_at IS NOT NULL OR code_expires_at<=now())',[owner]);
 const code=randomToken();
 const inserted=await pool.query(`INSERT INTO account_desktop_login_codes(code_hash,user_id,challenge,code_expires_at)
  SELECT $1,u.id,$3,now()+ $4::int * interval '1 second' FROM account_users u WHERE u.id=$2 AND ${ACCOUNT_ALLOWED}
  RETURNING user_id`,[hash(code),owner,challenge,CODE_SECONDS]);
 if(!inserted.rows[0]){send(res,403,UNAVAILABLE);return;}
 send(res,200,{code});
}

async function exchange(res:ServerResponse,pool:TxPoolV2,data:Record<string,unknown>){
 const code=data.code,verifier=data.codeVerifier,deviceName=deviceNameOf(data.deviceName);
 if(typeof code!=='string'||!CODE.test(code)||typeof verifier!=='string'||!VERIFIER.test(verifier)||deviceName===null){
  send(res,400,INVALID_EXCHANGE);return;
 }
 const out=await transaction(pool,async db=>{
  const found=await db.query(`SELECT user_id,challenge,(consumed_at IS NULL AND code_expires_at>now()) AS live
   FROM account_desktop_login_codes WHERE code_hash=$1 FOR UPDATE`,[hash(code)]);
  const row=found.rows[0];
  if(!row||row.live!==true)return outcome(401,CODE_EXPIRED,false);
  // A wrong verifier leaves the code alone: only the Desktop that asked for it can finish.
  if(!challengeMatches(String(row.challenge),verifier))return outcome(400,INVALID_EXCHANGE,false);
  await db.query('UPDATE account_desktop_login_codes SET consumed_at=now() WHERE code_hash=$1',[hash(code)]);
  const owner=Number(row.user_id);
  const user=(await db.query(`SELECT u.id,u.email,u.name,u.picture FROM account_users u WHERE u.id=$1 AND ${ACCOUNT_ALLOWED}`,[owner])).rows[0];
  if(!user)return outcome(403,UNAVAILABLE);
  await db.query('DELETE FROM account_desktop_sessions WHERE user_id=$1 AND expires_at<=now()',[owner]);
  const sessionId=randomUUID();
  await db.query(`INSERT INTO account_desktop_sessions(id,user_id,device_name,expires_at)
   VALUES($1,$2,$3,now()+ $4::int * interval '1 second')`,[sessionId,owner,deviceName,DESKTOP_SESSION_SECONDS_V2]);
  await db.query(`DELETE FROM account_desktop_sessions WHERE id IN (SELECT id FROM account_desktop_sessions
   WHERE user_id=$1 ORDER BY last_used_at DESC,created_at DESC,id OFFSET $2::int)`,[owner,DESKTOP_SESSIONS_PER_ACCOUNT_V2]);
  return outcome(200,signedIn(await issuePair(db,sessionId,randomPair()),user,sessionId));
 });
 send(res,out.status,out.data);
}

async function rotate(res:ServerResponse,pool:TxPoolV2,data:Record<string,unknown>){
 const token=data.refreshToken;
 if(typeof token!=='string'){send(res,400,INVALID_EXCHANGE);return;}
 if(!REFRESH.test(token)){send(res,401,DESKTOP_SESSION_EXPIRED_V2);return;}
 const out=await transaction(pool,async db=>{
  // The session is locked before its token is read: of two renewals at once, the
  // second sees what the first one did.
  const locked=await db.query(`SELECT s.id FROM account_desktop_sessions s
   WHERE s.id=(SELECT session_id FROM account_desktop_refresh_tokens WHERE token_hash=$1) FOR UPDATE`,[hash(token)]);
  const row=locked.rows[0]&&(await db.query(`SELECT t.session_id,t.replaced_by_hash,s.retry_salt,(t.consumed_at IS NOT NULL) AS spent,
    (t.consumed_at>now()-$2::int * interval '1 second') AS recent,
    (t.expires_at>now() AND s.expires_at>now() AND ${ACCOUNT_ALLOWED}) AS live
   FROM account_desktop_refresh_tokens t JOIN account_desktop_sessions s ON s.id=t.session_id
   JOIN account_users u ON u.id=s.user_id WHERE t.token_hash=$1`,[hash(token),DESKTOP_RETRY_SECONDS_V2])).rows[0];
  if(!row)return outcome(401,DESKTOP_SESSION_EXPIRED_V2,false);
  const sessionId=String(row.session_id);
  let pair:PairV2|null=null;
  if(row.live===true&&row.spent!==true){
   const salt=randomToken(),next=nextPair(token,salt);
   pair=await issuePair(db,sessionId,next);
   await db.query('UPDATE account_desktop_refresh_tokens SET consumed_at=now(),replaced_by_hash=$2 WHERE token_hash=$1',
    [hash(token),hash(next.refreshToken)]);
   await db.query('UPDATE account_desktop_sessions SET retry_salt=$2,retry_access_hash=$3 WHERE id=$1',
    [sessionId,salt,hash(next.accessToken)]);
  }else if(row.live===true&&row.recent===true&&typeof row.retry_salt==='string'){
   // The salt belongs to the last renewal only: an older token gives another pair here.
   const next=nextPair(token,row.retry_salt);
   if(hash(next.refreshToken)===row.replaced_by_hash)pair=await repeatPair(db,sessionId,next);
  }
  if(!pair){
   await db.query('DELETE FROM account_desktop_sessions WHERE id=$1',[sessionId]);
   return outcome(401,row.spent===true?REVOKED:DESKTOP_SESSION_EXPIRED_V2);
  }
  const user=(await db.query(`UPDATE account_desktop_sessions s SET last_used_at=now() FROM account_users u
   WHERE s.id=$1 AND u.id=s.user_id RETURNING u.id,u.email,u.name,u.picture`,[sessionId])).rows[0];
  if(!user)return outcome(401,DESKTOP_SESSION_EXPIRED_V2,false);
  // Spent refresh tokens stay until they expire, so a copied one is still caught.
  await db.query('DELETE FROM account_desktop_access_tokens WHERE session_id=$1 AND expires_at<=now()',[sessionId]);
  await db.query('DELETE FROM account_desktop_refresh_tokens WHERE session_id=$1 AND expires_at<=now()',[sessionId]);
  return outcome(200,signedIn(pair,user,sessionId));
 });
 send(res,out.status,out.data);
}

async function revoke(req:IncomingMessage,res:ServerResponse,pool:QueryableV2){
 const token=desktopTokenOfRequestV2(req);
 if(!token||token==='invalid'){send(res,401,DESKTOP_SESSION_EXPIRED_V2);return;}
 await pool.query(`DELETE FROM account_desktop_sessions WHERE id IN (
   SELECT session_id FROM account_desktop_access_tokens WHERE token_hash=$1
   UNION ALL SELECT session_id FROM account_desktop_refresh_tokens WHERE token_hash=$1)`,[hash(token)]);
 send(res,200,{ok:true});
}

export async function handleDesktopLoginV2(
 req:IncomingMessage,res:ServerResponse,pathname:string,pool:TxPoolV2,webOrigin:string,sessionUser:SessionUserV2
):Promise<boolean>{
 const route=/^\/auth\/desktop\/(authorize|token|refresh|revoke)$/.exec(pathname)?.[1];
 if(!route)return false;
 if(req.method!=='POST'){send(res,405,{error:'Method not allowed'});return true;}
 if(route==='authorize'){await authorize(req,res,pool,webOrigin,sessionUser);return true;}
 if(req.headers.origin||req.headers.cookie){send(res,403,BROWSER_REFUSED);return true;}
 if(route==='revoke'){await revoke(req,res,pool);return true;}
 const data=await readJsonObject(req,4096);
 if(!data){send(res,400,INVALID_EXCHANGE);return true;}
 if(route==='token')await exchange(res,pool,data);
 else await rotate(res,pool,data);
 return true;
}

/** Settings > Desktop devices: the signed-in website lists and signs out Desktop sessions. */
export async function handleDesktopSessionsV2(
 req:IncomingMessage,res:ServerResponse,pathname:string,pool:QueryableV2,sessionUser:SessionUserV2
):Promise<boolean>{
 const match=/^\/api\/account\/desktop-sessions(?:\/([^/]+))?$/.exec(pathname);
 if(!match)return false;
 if(req.headers.authorization){send(res,403,{error:'Desktop devices are managed on the 1CE website.',code:'desktop_route_forbidden'});return true;}
 const user=await sessionUser(req);
 if(!user){send(res,401,{error:'Not authenticated'});return true;}
 const owner=Number(user.id),id=match[1];
 if(id===undefined&&req.method==='GET'){
  // A session is listed while its refresh token still works; expiresAt is when it stops.
  const sessions=await pool.query(`SELECT s.id,s.device_name,s.created_at,s.last_used_at,live.expires_at
   FROM account_desktop_sessions s
   JOIN LATERAL (SELECT max(t.expires_at) AS expires_at FROM account_desktop_refresh_tokens t
    WHERE t.session_id=s.id AND t.consumed_at IS NULL AND t.expires_at>now()) live ON live.expires_at IS NOT NULL
   WHERE s.user_id=$1 AND s.expires_at>now() ORDER BY s.created_at DESC,s.id`,[owner]);
  send(res,200,{sessions:sessions.rows.map(row=>({
   id:String(row.id),deviceName:String(row.device_name),createdAt:iso(row.created_at),
   lastUsedAt:iso(row.last_used_at),expiresAt:iso(row.expires_at)
  }))});
  return true;
 }
 if(id!==undefined&&req.method==='DELETE'){
  const deleted=UUID.test(id)?await pool.query('DELETE FROM account_desktop_sessions WHERE id=$1::uuid AND user_id=$2 RETURNING id',
   [id.toLowerCase(),owner]):null;
  if(!deleted?.rows[0]){send(res,404,{error:'Session not found'});return true;}
  send(res,200,{ok:true});return true;
 }
 send(res,405,{error:'Method not allowed'});return true;
}
