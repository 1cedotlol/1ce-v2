// T205: the user's own Gmail, only to send the e-mails they review in Pitch.
// Only the gmail.send scope: 1CE cannot read, list or delete any mail.
//  GET    /api/desktop/gmail/status              -> {available,reason,connected,account,suggested,limits,remainingToday}
//  POST   /api/desktop/gmail/connect  {other}    -> {flowId,authorizeUrl,expiresIn}
//  GET    /auth/gmail/start?state=               browser: consent at Google
//  GET    /auth/gmail/callback                   browser: back from Google -> the web page
//  GET    /api/desktop/gmail/flows/:flowId       the Desktop polls the result
//  DELETE /api/desktop/gmail/connection          forgets the account (and revokes it at Google)
// The /api routes take a 1CE Desktop access token only (server.ts). The Google
// refresh token is sealed and never leaves the API.
// Off until GMAIL_REDIRECT_URI is set, and then only for GMAIL_SEND_USERS.
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {rateLimitExceeded} from './api-rate-limits.js';
import {DESKTOP_ROUTE_FORBIDDEN_V2,DESKTOP_SESSION_EXPIRED_V2} from './desktop-login.js';
import {FLOW_SECONDS,OPAQUE,REVOKE_URL,TOKEN_URL,browserAccount,browserRefusal,callbackUriOk,cookieOf,credential,form,googleJson,hash,randomToken,record,type BrowserRefusalV2,type SessionUserV2} from './google-oauth.js';
import {sendJson as send,readJsonObject} from './http.js';
import {EMAIL_LIMITS,emailsLeftToday} from './pitch-email-limits.js';
import {openPublishing,sealPublishing} from './publishing-secrets.js';

type TxClientV2=QueryableV2&{release():void};
type TxPoolV2=QueryableV2&{connect():Promise<TxClientV2>};
type ErrorBodyV2={error:string;code:string};
type FlowEndV2={status:'connected'|'cancelled'|'error';error:string|null};
export type GmailConfigV2={clientId:string;clientSecret:string;redirectUri:string;encryptionSecret:string;users:'all'|ReadonlySet<number>};
export type GmailDepsV2={http?:typeof fetch;config?:GmailConfigV2|null};
export type GmailAccessV2={token:string;accountId:string;email:string};

const SCOPE='https://www.googleapis.com/auth/gmail.send';
const API='/api/desktop/gmail';
const START_PATH='/auth/gmail/start',CALLBACK_PATH='/auth/gmail/callback';
const COOKIE='onece_v2_gmail_state';
const USERINFO_URL='https://openidconnect.googleapis.com/v1/userinfo';

export const EMAIL_NOT_READY={error:'E-mail is not available yet.',code:'email_not_ready'};
export const EMAIL_CONNECT_REQUIRED={error:'Connect Gmail to send.',code:'email_connect_required'};
const FLOW_NOT_FOUND={error:'Flow not found',code:'gmail_flow_not_found'};
const TEMPORARY={error:'Gmail is not responding. Try again.',code:'gmail_unavailable'};
const DISCONNECT_RETRY={error:'Gmail could not be disconnected. Try again.',code:'gmail_disconnect_retry'};

export class EmailFailure extends Error{
 constructor(public status:number,public body:ErrorBodyV2){super(body.code);this.name='EmailFailure';}
}
/** Short-lived Google access tokens, per account; a new grant (generation or sealed token) misses. */
const accessCache=new Map<number,{generation:string;cipher:string;token:string;expiresAt:number}>();
const flowCookie=(value:string,maxAge:number)=>`${COOKIE}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/auth/gmail; Max-Age=${maxAge}`;

/**
 * Null until GMAIL_REDIRECT_URI is set (HTTPS, on /auth/gmail/callback). The
 * client is the Google Drive one unless GMAIL_CLIENT_ID/SECRET say otherwise.
 * GMAIL_SEND_USERS: 1CE account ids separated by commas, or "all"; empty is nobody.
 */
export function gmailConfigV2(env:NodeJS.ProcessEnv=process.env):GmailConfigV2|null{
 const own=Boolean(env.GMAIL_CLIENT_ID||env.GMAIL_CLIENT_SECRET);
 const clientId=own?env.GMAIL_CLIENT_ID:env.GOOGLE_DRIVE_CLIENT_ID,clientSecret=own?env.GMAIL_CLIENT_SECRET:env.GOOGLE_DRIVE_CLIENT_SECRET;
 const redirectUri=env.GMAIL_REDIRECT_URI,encryptionSecret=env.PUBLISH_TOKEN_KEY||clientSecret;
 if(!clientId||!clientSecret||!redirectUri||!encryptionSecret||encryptionSecret.length<16||!callbackUriOk(redirectUri,CALLBACK_PATH))return null;
 const list=(env.GMAIL_SEND_USERS||'').split(',').map(id=>id.trim()).filter(Boolean);
 const users=list.length===1&&list[0]==='all'?'all':new Set(list.filter(id=>/^[1-9]\d{0,9}$/.test(id)).map(Number));
 return {clientId,clientSecret,redirectUri,encryptionSecret,users};
}
export const gmailOpenFor=(config:GmailConfigV2|null,owner:number):config is GmailConfigV2=>
 config!==null&&(config.users==='all'||config.users.has(owner));

/** A Google account 1CE already knows: the Google Drive one, else the one used to sign in. */
async function suggestedEmail(db:QueryableV2,owner:number):Promise<string|null>{
 const row=(await db.query(`SELECT CASE WHEN u.google_id IS NOT NULL THEN u.email END AS login,
   (SELECT c.account_email FROM google_drive_connections c WHERE c.user_id=u.id) AS drive
  FROM account_users u WHERE u.id=$1`,[owner])).rows[0];
 return [row?.drive,row?.login].find((email):email is string=>typeof email==='string'&&email.includes('@'))??null;
}

export async function gmailAccountV2(db:QueryableV2,owner:number):Promise<{accountId:string;email:string}|null>{
 const row=(await db.query('SELECT google_account_id,account_email FROM gmail_connections WHERE user_id=$1',[owner])).rows[0];
 return row?{accountId:String(row.google_account_id),email:String(row.account_email)}:null;
}

async function status(res:ServerResponse,pool:QueryableV2,owner:number,config:GmailConfigV2|null){
 const open=gmailOpenFor(config,owner),account=open?await gmailAccountV2(pool,owner):null;
 const suggested=open&&!account?await suggestedEmail(pool,owner):null;
 send(res,200,{available:open,reason:open?null:'not_ready',connected:account!==null,account:account&&{email:account.email},
  suggested:suggested&&{email:suggested},limits:EMAIL_LIMITS,remainingToday:await emailsLeftToday(pool,owner)});
}

async function connectRequest(req:IncomingMessage,res:ServerResponse,pool:QueryableV2,owner:number,config:GmailConfigV2|null){
 if(!gmailOpenFor(config,owner)){send(res,503,EMAIL_NOT_READY);return;}
 const body=await readJsonObject(req,1024);
 if(!body){send(res,400,{error:'Invalid request'});return;}
 if(await rateLimitExceeded(pool,'gmail-connect',owner,10,10)){
  send(res,429,{error:'Too many tries. Try again in a few minutes.'},{'Retry-After':'600'});return;
 }
 await pool.query('DELETE FROM gmail_oauth_states WHERE expires_at<=now()');
 const state=randomToken(),flowId=randomToken(),verifier=randomBytes(48).toString('base64url');
 await pool.query(`INSERT INTO gmail_oauth_states(state_hash,flow_hash,user_id,verifier_cipher,use_suggested,expires_at)
  VALUES($1,$2,$3,$4,$5,now()+ $6::int * interval '1 second')`,
 [hash(state),hash(flowId),owner,sealPublishing(verifier,'gmail-state:'+owner,config.encryptionSecret),body.other!==true,FLOW_SECONDS]);
 send(res,200,{flowId,authorizeUrl:new URL(START_PATH+'?state='+state,config.redirectUri).href,expiresIn:FLOW_SECONDS});
}

function toPage(res:ServerResponse,webOrigin:string,status:string,cookie?:string){
 res.writeHead(302,{Location:webOrigin+'/app/desktop-gmail?status='+status,'Cache-Control':'no-store',
  'Referrer-Policy':'no-referrer',...cookie?{'Set-Cookie':cookie}:{}});
 res.end();
}

/** The browser that opens the link is the one that may finish it (cookie); then Google asks the user. */
async function start(req:IncomingMessage,res:ServerResponse,url:URL,pool:QueryableV2,config:GmailConfigV2|null,webOrigin:string,sessionUser:SessionUserV2){
 const state=url.searchParams.get('state')||'';
 if(!config||!OPAQUE.test(state)){toPage(res,webOrigin,'error');return;}
 const unopened="browser_hash='' AND status='pending' AND completed_at IS NULL AND expires_at>now()";
 const link=(await pool.query(`SELECT user_id FROM gmail_oauth_states WHERE state_hash=$1 AND ${unopened}`,[hash(state)])).rows[0];
 if(!link){toPage(res,webOrigin,'error');return;}
 // Refused before the link is spent: it still opens once the right account is signed in.
 const account=await browserAccount(req,sessionUser),refusal=browserRefusal(account,Number(link.user_id));
 if(refusal){toPage(res,webOrigin,refusal);return;}
 const browser=randomToken();
 const row=(await pool.query(`UPDATE gmail_oauth_states SET browser_hash=$2 WHERE state_hash=$1 AND user_id=$3 AND ${unopened}
  RETURNING user_id,verifier_cipher,use_suggested`,[hash(state),hash(browser),account])).rows[0];
 let verifier:string|null=null;
 try{if(row)verifier=openPublishing(String(row.verifier_cipher),'gmail-state:'+Number(row.user_id),config.encryptionSecret);}catch{verifier=null;}
 if(!row||!verifier){toPage(res,webOrigin,'error');return;}
 const hint=row.use_suggested===true?await suggestedEmail(pool,Number(row.user_id)):null;
 const google=new URL('https://accounts.google.com/o/oauth2/v2/auth');
 for(const [key,value] of Object.entries({client_id:config.clientId,redirect_uri:config.redirectUri,response_type:'code',
  scope:'openid email '+SCOPE,access_type:'offline',prompt:hint?'consent':'select_account consent',include_granted_scopes:'false',
  ...hint?{login_hint:hint}:{},state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),
  code_challenge_method:'S256'}))google.searchParams.set(key,value);
 res.writeHead(302,{Location:google.href,'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Set-Cookie':flowCookie(browser,FLOW_SECONDS)});
 res.end();
}

async function endFlow(db:QueryableV2,stateHash:string,end:FlowEndV2){
 await db.query(`UPDATE gmail_oauth_states SET status=$2,error_code=$3,expires_at=now()+ $4::int * interval '1 second'
  WHERE state_hash=$1 AND status='pending'`,[stateHash,end.status,end.error,FLOW_SECONDS]);
}
const failed=(code:string):FlowEndV2=>({status:'error',error:code});

/**
 * Revoking one token of a Google account can end the other permissions it gave
 * 1CE. While Drive (same address) or YouTube is connected, 1CE only forgets the token.
 */
async function sharesGrant(db:QueryableV2,owner:number,email:string):Promise<boolean>{
 return Boolean((await db.query(`SELECT 1 WHERE EXISTS(SELECT 1 FROM google_drive_connections WHERE user_id=$1 AND lower(account_email)=lower($2))
  OR EXISTS(SELECT 1 FROM v2_youtube_connections WHERE user_id=$1)`,[owner,email])).rows[0]);
}

/** Everything after Google answers: exchange, checks, then the connection. */
async function finish(url:URL,pool:TxPoolV2,owner:number,stateHash:string,verifierCipher:string,config:GmailConfigV2,http:typeof fetch):Promise<FlowEndV2>{
 const error=url.searchParams.get('error');
 if(error)return error==='access_denied'?{status:'cancelled',error:null}:failed('gmail_denied');
 const code=url.searchParams.get('code')||'';
 if(!code||code.length>4096)return failed('gmail_unavailable');
 let verifier:string;
 try{verifier=openPublishing(verifierCipher,'gmail-state:'+owner,config.encryptionSecret);}catch{return failed('gmail_unavailable');}
 const tokens=await googleJson(http,TOKEN_URL,form({client_id:config.clientId,client_secret:config.clientSecret,
  redirect_uri:config.redirectUri,code,code_verifier:verifier,grant_type:'authorization_code'}));
 if(!tokens?.ok||!record(tokens.body))return failed('gmail_unavailable');
 // The person can untick the permission on Google's page.
 const scopes=typeof tokens.body.scope==='string'?tokens.body.scope.split(/\s+/).filter(Boolean):[];
 if(!scopes.includes(SCOPE))return failed('gmail_scope_missing');
 const access=credential(tokens.body.access_token),refresh=credential(tokens.body.refresh_token);
 if(!access||!refresh)return failed('gmail_unavailable');
 const user=await googleJson(http,USERINFO_URL,{headers:{Authorization:'Bearer '+access}});
 const info=user?.ok&&record(user.body)?user.body:{};
 const accountId=typeof info.sub==='string'&&/^[\x21-\x7e]{1,255}$/.test(info.sub)?info.sub:null;
 const email=typeof info.email==='string'&&/^[\x21-\x7e]+@[\x21-\x7e]+$/.test(info.email)&&info.email.length<=254?info.email:null;
 if(!accountId||!email||info.email_verified===false)return failed('gmail_unavailable');
 const db=await pool.connect();
 let replaced:{cipher:string;email:string}|null=null;
 try{
  await db.query('BEGIN');
  await db.query('SELECT pg_advisory_xact_lock(205,$1::int)',[owner]);
  const current=(await db.query('SELECT google_account_id,account_email,refresh_cipher FROM gmail_connections WHERE user_id=$1',[owner])).rows[0];
  if(current&&String(current.google_account_id)!==accountId)replaced={cipher:String(current.refresh_cipher),email:String(current.account_email)};
  await db.query(`INSERT INTO gmail_connections(user_id,google_account_id,account_email,refresh_cipher,scope,generation)
   VALUES($1,$2,$3,$4,$5,$6::uuid) ON CONFLICT(user_id) DO UPDATE SET google_account_id=EXCLUDED.google_account_id,
    account_email=EXCLUDED.account_email,refresh_cipher=EXCLUDED.refresh_cipher,scope=EXCLUDED.scope,generation=EXCLUDED.generation,
    connected_at=now(),updated_at=now()`,
  [owner,accountId,email,sealPublishing(refresh,'gmail-refresh:'+owner,config.encryptionSecret),scopes.join(' ').slice(0,2000),randomUUID()]);
  await endFlow(db,stateHash,{status:'connected',error:null});
  await db.query('COMMIT');
 }catch(error){
  try{await db.query('ROLLBACK');}catch{}
  throw error;
 }finally{db.release();}
 accessCache.delete(owner);
 if(replaced){
  // Best effort: the other account is already gone from 1CE.
  try{
   if(!await sharesGrant(pool,owner,replaced.email)){
    const token=openPublishing(replaced.cipher,'gmail-refresh:'+owner,config.encryptionSecret);
    await http(REVOKE_URL,{...form({token}),redirect:'error',signal:AbortSignal.timeout(5000)});
   }
  }catch{}
 }
 return {status:'connected',error:null};
}

async function callback(req:IncomingMessage,res:ServerResponse,url:URL,pool:TxPoolV2,config:GmailConfigV2|null,webOrigin:string,sessionUser:SessionUserV2,http:typeof fetch){
 let status:FlowEndV2['status']|BrowserRefusalV2='error';
 try{
  const state=url.searchParams.get('state')||'',browser=cookieOf(req.headers.cookie,COOKIE);
  if(config&&OPAQUE.test(state)&&OPAQUE.test(browser)){
   const stateHash=hash(state),account=await browserAccount(req,sessionUser);
   const claimed=(await pool.query(`UPDATE gmail_oauth_states SET completed_at=now() WHERE state_hash=$1 AND browser_hash=$2
    AND status='pending' AND completed_at IS NULL AND expires_at>now() RETURNING user_id,verifier_cipher`,[stateHash,hash(browser)])).rows[0];
   if(claimed){
    const owner=Number(claimed.user_id),refusal=browserRefusal(account,owner);
    let end:FlowEndV2;
    // Another account since the link was opened: the Google code is never used.
    if(refusal)end=failed('gmail_'+refusal);
    else try{end=await finish(url,pool,owner,stateHash,String(claimed.verifier_cipher),config,http);}
    catch{end=failed('gmail_unavailable');}
    if(end.status!=='connected')await endFlow(pool,stateHash,end);
    status=refusal??end.status;
   }
  }
 }catch{/* No Google code, token or payload reaches logs or the redirect. */}
 toPage(res,webOrigin,status,flowCookie('',0));
}

async function flow(res:ServerResponse,pool:QueryableV2,owner:number,flowId:string){
 const row=OPAQUE.test(flowId)?(await pool.query(`SELECT status,error_code FROM gmail_oauth_states
  WHERE flow_hash=$1 AND user_id=$2 AND expires_at>now()`,[hash(flowId),owner])).rows[0]:undefined;
 if(!row){send(res,404,FLOW_NOT_FOUND);return;}
 const status=String(row.status);
 send(res,200,{flowId,status,error:status==='error'?String(row.error_code||'gmail_unavailable'):null});
}

/** A Google access token for the connected Gmail; a dead grant is removed (409, connect again). */
export async function gmailAccessV2(pool:QueryableV2,owner:number,config:GmailConfigV2,http:typeof fetch,fresh=false):Promise<GmailAccessV2>{
 const row=(await pool.query('SELECT google_account_id,account_email,refresh_cipher,generation FROM gmail_connections WHERE user_id=$1',[owner])).rows[0];
 if(!row)throw new EmailFailure(409,EMAIL_CONNECT_REQUIRED);
 const account={accountId:String(row.google_account_id),email:String(row.account_email)};
 const generation=String(row.generation),cipher=String(row.refresh_cipher);
 const cached=accessCache.get(owner);
 if(!fresh&&cached&&cached.generation===generation&&cached.cipher===cipher&&cached.expiresAt>Date.now())return {...account,token:cached.token};
 accessCache.delete(owner);
 const drop=async()=>{
  await pool.query('DELETE FROM gmail_connections WHERE user_id=$1 AND generation=$2::uuid AND refresh_cipher=$3',[owner,generation,cipher]);
  return new EmailFailure(409,EMAIL_CONNECT_REQUIRED);
 };
 let refresh:string;
 try{refresh=openPublishing(cipher,'gmail-refresh:'+owner,config.encryptionSecret);}catch{throw await drop();}
 const reply=await googleJson(http,TOKEN_URL,form({client_id:config.clientId,client_secret:config.clientSecret,
  refresh_token:refresh,grant_type:'refresh_token'}));
 const body=record(reply?.body)?reply.body:{};
 // Google ends the permission by itself after a password change or six months without use.
 if(reply?.status===400&&body.error==='invalid_grant')throw await drop();
 if(!reply?.ok)throw new EmailFailure(503,TEMPORARY);
 if(typeof body.scope==='string'&&!body.scope.split(/\s+/).includes(SCOPE))throw await drop();
 const token=credential(body.access_token);
 if(!token)throw new EmailFailure(503,TEMPORARY);
 let current=cipher;
 const rotated=credential(body.refresh_token);
 if(rotated){
  const sealed=sealPublishing(rotated,'gmail-refresh:'+owner,config.encryptionSecret);
  const updated=await pool.query(`UPDATE gmail_connections SET refresh_cipher=$3,updated_at=now()
   WHERE user_id=$1 AND generation=$2::uuid AND refresh_cipher=$4`,[owner,generation,sealed,cipher]);
  if(updated.rowCount===1)current=sealed;
 }
 const seconds=typeof body.expires_in==='number'&&body.expires_in>=60&&body.expires_in<=86400?body.expires_in:300;
 if(accessCache.size>=1000)accessCache.delete(accessCache.keys().next().value!);
 accessCache.set(owner,{generation,cipher:current,token,expiresAt:Date.now()+(seconds-60)*1000});
 return {...account,token};
}

async function disconnect(res:ServerResponse,pool:QueryableV2,owner:number,config:GmailConfigV2|null,http:typeof fetch){
 const row=(await pool.query('SELECT account_email,refresh_cipher,generation FROM gmail_connections WHERE user_id=$1',[owner])).rows[0];
 if(row){
  if(!config){send(res,503,EMAIL_NOT_READY);return;}
  let token:string|null=null;
  try{token=openPublishing(String(row.refresh_cipher),'gmail-refresh:'+owner,config.encryptionSecret);}catch{token=null;}
  if(token&&!await sharesGrant(pool,owner,String(row.account_email))){
   let answer:Response|null=null;
   try{answer=await http(REVOKE_URL,{...form({token}),redirect:'error',signal:AbortSignal.timeout(15000)});}catch{answer=null;}
   await answer?.body?.cancel().catch(()=>{});
   // 400: Google no longer knows the token (already revoked or expired).
   if(!answer||(!answer.ok&&answer.status!==400)){send(res,503,DISCONNECT_RETRY);return;}
  }
  // By generation: a new connection has another one, the same connection sealed again (T228) does not.
  await pool.query('DELETE FROM gmail_connections WHERE user_id=$1 AND generation=$2::uuid',[owner,row.generation]);
 }
 accessCache.delete(owner);
 send(res,200,{ok:true});
}

/** Refuses anything but a live Desktop access token. */
export function desktopOnly(req:IncomingMessage,res:ServerResponse,desktopUserId:number|null):desktopUserId is number{
 if(desktopUserId)return true;
 const browser=Boolean(req.headers.cookie||req.headers.origin);
 send(res,browser?403:401,browser?DESKTOP_ROUTE_FORBIDDEN_V2:DESKTOP_SESSION_EXPIRED_V2);
 return false;
}

/**
 * The browser routes (start, callback) and the Desktop routes. `desktopUserId` is
 * the account of a live Desktop access token (server.ts), else null; `sessionUser` is
 * who is signed in to 1CE in the browser.
 */
export async function handleGmailV2(
 req:IncomingMessage,res:ServerResponse,pathname:string,pool:TxPoolV2,desktopUserId:number|null,webOrigin:string,
 sessionUser:SessionUserV2,{http=fetch,config=gmailConfigV2()}:GmailDepsV2={}
):Promise<boolean>{
 if(pathname===START_PATH||pathname===CALLBACK_PATH){
  if(req.method!=='GET'){send(res,405,{error:'Method not allowed'});return true;}
  const url=new URL(req.url||pathname,'http://localhost');
  if(pathname===START_PATH)await start(req,res,url,pool,config,webOrigin,sessionUser);
  else await callback(req,res,url,pool,config,webOrigin,sessionUser,http);
  return true;
 }
 if(pathname!==API&&!pathname.startsWith(API+'/'))return false;
 if(!desktopOnly(req,res,desktopUserId))return true;
 const owner=desktopUserId,method=req.method||'GET',route=pathname.slice(API.length);
 const only=(allowed:string)=>{if(method===allowed)return true;send(res,405,{error:'Method not allowed'});return false;};
 const flowId=/^\/flows\/([^/]+)$/.exec(route)?.[1];
 if(route==='/status'){if(only('GET'))await status(res,pool,owner,config);}
 else if(route==='/connect'){if(only('POST'))await connectRequest(req,res,pool,owner,config);}
 else if(route==='/connection'){if(only('DELETE'))await disconnect(res,pool,owner,config,http);}
 else if(flowId){if(only('GET'))await flow(res,pool,owner,flowId);}
 else send(res,404,{error:'Not found'});
 return true;
}
