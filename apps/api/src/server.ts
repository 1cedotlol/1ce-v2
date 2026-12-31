import { createServer } from 'node:http';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {PoolClient} from 'pg';
import { pathToFileURL } from 'node:url';
import { randomBytes, createHash, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import pg from 'pg';
import {desktopUploadUser,handleDesktopUploadAuth} from './desktop-upload-auth.js';
import { handleLibraryFiles } from './library-files.js';
import {handleAudioWaveform} from './audio-waveform.js';
import {handlePublishing} from './publishing-api.js';
import {handleInstagramInbox} from './instagram-inbox.js';
import {handleInstagramDesktop} from './instagram-desktop.js';
import {redactSensitiveLogText} from './safe-logs.js';
import {startPublicationWorker} from './publication-worker.js';
import {startSealAgainV2} from './publishing-rekey.js';
import {MIGRATIONS_DIR,runMigrations} from './migrations.js';
import {sendJson as json,readBodyBytes} from './http.js';
import {existsSync} from 'node:fs';
import {rateLimitExceeded} from './api-rate-limits.js';
import {admitPasswordGuessV2,browserCookieNameV2,forgetPasswordGuessesV2,knownBrowserCookieV2,knownBrowserV2,googleLoginLimitV2,LOGIN_BUSY_SECONDS_V2,startLoginLimitCleanupV2} from './login-guard.js';
import {noteFailedLoginV2} from './login-alerts.js';
import {handleProjectActions} from './project-actions.js';
import {handleTrash} from './trash.js';
import { handlePublicProfiles } from './public-profiles.js';
import {handleProjectSharing} from './project-sharing.js';
import {handleUserDashboardV2} from './user-dashboard.js';
import {handleLibraryOrganization} from './library-organization.js';
import {handleUploadPortal,portalClientIpV2} from './upload-portal.js';
import {startShareRetentionV2} from './share-listens.js';
import {handleGmailV2} from './gmail-connection.js';
import {handlePitchEmailsV2} from './pitch-emails.js';
import {startPitchEmailWorker} from './pitch-email-worker.js';
import {ACCOUNT_ALLOWED_V2,handleBetaInvites,betaEmailAllowedV2,betaRevokedV2,adminOriginAllowedV2} from './beta-invites.js';
import {handleInviteCodes} from './invite-codes.js';
import {handleThemePreferences} from './theme-preferences.js';
import { handleProfileFollows } from './profile-follows.js';
import { handleProfileIdentity } from './profile-identity.js';
import {withPrivateTemplatesV2} from './private-templates.js';
import {handlePrivateLogoV2} from './private-logo.js';
import {parseGoogleAccessToken,parseVerifiedGoogleUser,type VerifiedGoogleV2} from './google-identity.js';
import {API_KEY_REQUESTS_PER_MINUTE_V2,apiKeyOfRequestV2,apiKeyRefusalV2,handleApiKeysV2,resolveApiKeyV2} from './api-keys.js';
import {DESKTOP_ROUTE_FORBIDDEN_V2,DESKTOP_SESSION_EXPIRED_V2,desktopRouteAllowedV2,desktopTokenOfRequestV2,handleDesktopLoginV2,handleDesktopSessionsV2,resolveDesktopAccessV2} from './desktop-login.js';
import {handleGoogleDriveV2} from './google-drive-connection.js';
import {handleDesktopJobsV2} from './desktop-jobs.js';
import {handleMcpOAuthV2} from './mcp-oauth.js';
import {handleMcpServerV2} from './mcp-server.js';
type AccountV2={id:number;email:string;name:string|null;picture:string|null;username?:string|null;has_avatar?:boolean;avatar_updated_at?:string|null;web_beta:boolean};
type GoogleConfigV2={clientId:string|undefined;clientSecret:string|undefined;redirectUri:string|undefined};
const scrypt=promisify(scryptCallback) as (password:string,salt:Buffer,size:number,options:{N:number;r:number;p:number})=>Promise<Buffer>;
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.DATABASE_SSL==='true'?{rejectUnauthorized:true}:undefined});
// Postgres can close a connection at any time (restart, maintenance). Without a
// listener that event would stop the process. The query that was using the
// connection still fails, and the pool opens a new connection for the next one.
pool.on('connect',client=>{client.on('error',err=>console.error('v2 database connection lost',redactSensitiveLogText(String(err?.message||''))));});
pool.on('error',()=>{}); // An idle connection: logged by the listener above.
const origin=process.env.WEB_ORIGIN || 'http://localhost:5173';
const cookieName='onece_v2_session';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const parseCookies=(s:string|undefined):Record<string,string>=>Object.fromEntries((s||'').split(';').map(x=>x.trim().split('=').slice(0,2)).filter(x=>x.length===2));
let activePasswordChecks=0;
const MAX_PARALLEL_PASSWORD_CHECKS=8;
class LoginCapacityExceeded extends Error {}
// Checked when there is no password to check, so a missing account costs the same time. Matches nothing.
const noPasswordHash='scrypt$'+randomBytes(16).toString('hex')+'$'+randomBytes(64).toString('hex');
async function verify(password:string,stored:string|undefined|null):Promise<boolean>{
 const p=(stored||'').split('$');
 if(p.length!==3||p[0]!=='scrypt'||!/^[a-f0-9]{32}$/i.test(p[1])||!/^[a-f0-9]{128}$/i.test(p[2]))return false;
 if(activePasswordChecks>=MAX_PARALLEL_PASSWORD_CHECKS)throw new LoginCapacityExceeded('Password verification busy');
 activePasswordChecks++;
 try{
  const expected=Buffer.from(p[2],'hex');
  const derived=await scrypt(password,Buffer.from(p[1],'hex'),expected.length,{N:16384,r:8,p:1});
  return timingSafeEqual(derived,expected);
 }finally{activePasswordChecks--;}
}
function cookie(token:string,maxAge:number){return cookieName+'='+token+'; HttpOnly; Secure; SameSite=None; Path=/; Max-Age='+maxAge;}
const accountColumns='u.id,u.email,u.name,u.picture,u.username,(u.avatar_key IS NOT NULL) AS has_avatar,u.avatar_updated_at,u.web_beta';
async function sessionUser(req:IncomingMessage):Promise<AccountV2|null>{const token=parseCookies(req.headers.cookie)[cookieName];if(!token||!/^[a-f0-9]{64}$/.test(token))return null;const q=await pool.query('SELECT '+accountColumns+' FROM account_sessions s JOIN account_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND '+ACCOUNT_ALLOWED_V2,[hash(token)]);return q.rows[0]||null;}

const googleStateCookie='onece_v2_google_state';
const shaBase64=(s:string)=>createHash('sha256').update(s).digest('base64url');
const validCode=(s:unknown):s is string=>typeof s==='string'&&/^[A-Za-z0-9_-]{43}$/.test(s);
const googleConfig=()=>({clientId:process.env.GOOGLE_CLIENT_ID,clientSecret:process.env.GOOGLE_CLIENT_SECRET,redirectUri:process.env.GOOGLE_REDIRECT_URI});
const redirect=(res:ServerResponse,url:string,headers:Record<string,string>={})=>{res.writeHead(302,{'Location':url,'Cache-Control':'no-store',...headers});res.end();};
const googleError=(res:ServerResponse,reason:'error'|'beta_access'='error')=>redirect(res,origin+'/app?login='+reason,{'Set-Cookie':googleStateCookie+'=; HttpOnly; Secure; SameSite=Lax; Path=/auth/google; Max-Age=0'});
class GoogleBetaAccessRequired extends Error {}
async function requestGoogleUser(code:string,config:GoogleConfigV2):Promise<VerifiedGoogleV2>{
 const tokenResponse=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({code,client_id:config.clientId!,client_secret:config.clientSecret!,redirect_uri:config.redirectUri!,grant_type:'authorization_code'}),signal:AbortSignal.timeout(10000)});
 if(!tokenResponse.ok)throw new Error('Google token exchange failed');
 const tokenPayload:unknown=await tokenResponse.json();
 const accessToken=parseGoogleAccessToken(tokenPayload);
 const userResponse=await fetch('https://openidconnect.googleapis.com/v1/userinfo',{headers:{Authorization:'Bearer '+accessToken},signal:AbortSignal.timeout(10000)});
 if(!userResponse.ok)throw new Error('Google userinfo failed');
 const userPayload:unknown=await userResponse.json();
 return parseVerifiedGoogleUser(userPayload);
}
async function linkGoogleUser(client:PoolClient,profile:VerifiedGoogleV2):Promise<number>{
 const email=profile.email.trim().toLowerCase();
 if(!email||email.length>254)throw new Error('Invalid Google email');
 const byGoogle=await client.query('SELECT id,email,google_id,email_verified FROM account_users WHERE google_id=$1 FOR UPDATE',[profile.sub]);
 if(byGoogle.rows.length){
  const existing=byGoogle.rows[0];
  const collision=await client.query('SELECT id FROM account_users WHERE lower(email)=$1 AND id<>$2',[email,existing.id]);
  if(collision.rowCount)throw new Error('Google email collision');
  if(await betaRevokedV2(client,existing.id))throw new GoogleBetaAccessRequired();
  await client.query('UPDATE account_users SET email=$1,name=COALESCE($2,name),picture=COALESCE($3,picture),email_verified=true,updated_at=now() WHERE id=$4',[email,profile.name||null,profile.picture||null,existing.id]);
  return existing.id;
 }
 const byEmail=await client.query('SELECT id,google_id,email_verified FROM account_users WHERE lower(email)=$1 FOR UPDATE',[email]);
 if(byEmail.rows.length){
  const existing=byEmail.rows[0];
  if(existing.google_id&&existing.google_id!==profile.sub)throw new Error('Email already linked to another Google identity');
  if(await betaRevokedV2(client,existing.id))throw new GoogleBetaAccessRequired();
  if(!existing.email_verified){
   await client.query('DELETE FROM account_sessions WHERE user_id=$1',[existing.id]);
   await client.query('DELETE FROM account_api_keys WHERE user_id=$1',[existing.id]);
   await client.query('DELETE FROM account_desktop_sessions WHERE user_id=$1',[existing.id]);
   await client.query('DELETE FROM account_desktop_login_codes WHERE user_id=$1',[existing.id]);
   await client.query('DELETE FROM account_mcp_connections WHERE user_id=$1',[existing.id]);
   await client.query('DELETE FROM account_mcp_authorization_codes WHERE user_id=$1',[existing.id]);
   // Additional verification/reset token tables must be cleared if introduced later.
  }
  await client.query('UPDATE account_users SET google_id=$1,password_hash=CASE WHEN email_verified THEN password_hash ELSE NULL END,email_verified=true,name=COALESCE($2,name),picture=COALESCE($3,picture),updated_at=now() WHERE id=$4',[profile.sub,profile.name||null,profile.picture||null,existing.id]);
  return existing.id;
 }
 // New accounts: an e-mail in WEB_BETA_GOOGLE_EMAILS, or an invite approved in the admin (T133).
 if(!await betaEmailAllowedV2(client,email))throw new GoogleBetaAccessRequired();
 const created=await client.query('INSERT INTO account_users(google_id,email,email_verified,name,picture,web_beta) VALUES($1,$2,true,$3,$4,true) RETURNING id',[profile.sub,email,profile.name||null,profile.picture||null]);
 return created.rows[0].id;
}

const server=createServer(async(req,res)=>{
 try{
 if(!URL.canParse(req.url||'','http://localhost'))return json(res,400,{error:'Invalid request'});
 const pathname=new URL(req.url!,'http://localhost').pathname;
 // The admin panel (its own site, ADMIN_ORIGIN) may call /api/admin/* only; every
 // other route keeps answering the web app alone.
 const allowed=req.headers.origin===origin||adminOriginAllowedV2(req.headers.origin,pathname);
 if(allowed){res.setHeader('Access-Control-Allow-Origin',req.headers.origin!);res.setHeader('Access-Control-Allow-Credentials','true');res.setHeader('Vary','Origin');}
 if(req.method==='OPTIONS'){res.writeHead(allowed?204:403,{'Access-Control-Allow-Methods':'GET,POST,PATCH,DELETE,OPTIONS','Access-Control-Allow-Headers':'Content-Type'});return res.end();}
 if(pathname==='/health'&&req.method==='GET')return json(res,200,{ok:true,service:'1ce-v2-api'});
 if(pathname==='/health/db'&&req.method==='GET'){
  try{await pool.query('SELECT 1');return json(res,200,{ok:true,database:'connected'});}
   catch(err){console.error('v2 database health check failed',redactSensitiveLogText(String((err as Error)?.message||'')));return json(res,503,{ok:false,database:'unavailable'});}
 }
 if(!allowed && req.headers.origin)return json(res,403,{error:'Origin not allowed'});
 // CSRF (T129): the session cookie is SameSite=None (web and API are different
 // sites), so a write that carries it must come from the web app. Browsers send
 // Origin on every cross-origin fetch; a cookie-carrying write without it is
 // refused. Unaffected: the desktop app (Bearer token, no cookie), provider and
 // Meta/TikTok server calls (no cookie) and the public /send portal (web Origin).
 if(!allowed&&!['GET','HEAD','OPTIONS'].includes(req.method||'GET')&&parseCookies(req.headers.cookie)[cookieName])
  return json(res,403,{error:'Origin not allowed'});
  // T168: MCP connector (Claude, ChatGPT). OAuth discovery/consent/token routes
  // and POST /mcp authenticate with their own mcp_ tokens (mcp-oauth.ts, mcp-server.ts).
  if(await handleMcpOAuthV2(req,res,pathname,pool,origin,sessionUser))return;
  if(await handleMcpServerV2(req,res,pathname,pool,origin))return;
  // T163: a personal API key acts as its account, only on the routes and with
  // the access it was given (api-keys.ts). currentUser is then the key's
  // account and the session cookie is not read.
  let currentUser=sessionUser;
  const apiKey=apiKeyOfRequestV2(req);
  if(apiKey){
   const access=apiKey==='invalid'?null:await resolveApiKeyV2(pool,apiKey);
   if(!access)return json(res,401,{error:'Invalid API key'});
   const refusal=apiKeyRefusalV2(req.method||'GET',pathname,access.scope);
   if(refusal)return json(res,403,{error:refusal});
   if(await rateLimitExceeded(pool,'api-key',access.keyId,API_KEY_REQUESTS_PER_MINUTE_V2,1))
    return json(res,429,{error:'Too many requests with this API key. Wait a minute.'},{'Retry-After':'60'});
   const account=(await pool.query('SELECT '+accountColumns+' FROM account_users u WHERE u.id=$1',[access.userId])).rows[0] as AccountV2|undefined;
   if(!account)return json(res,401,{error:'Invalid API key'});
   currentUser=async()=>account;
  }

  // T165: 1CE Desktop sign-in. A Desktop access token (dsk_a_) acts as its
  // account on the Desktop routes only (desktop-login.ts); a browser never
  // sends one, so it is refused with a cookie or an Origin.
  if(await handleDesktopLoginV2(req,res,pathname,pool,origin,sessionUser))return;
  let desktopAccount:AccountV2|null=null;
  const desktopToken=desktopTokenOfRequestV2(req);
  if(desktopToken){
   if(req.headers.cookie||req.headers.origin)return json(res,403,DESKTOP_ROUTE_FORBIDDEN_V2);
   const userId=desktopToken==='invalid'?null:await resolveDesktopAccessV2(pool,desktopToken);
   if(!userId)return json(res,401,DESKTOP_SESSION_EXPIRED_V2);
   if(!desktopRouteAllowedV2(req.method||'GET',pathname))return json(res,403,DESKTOP_ROUTE_FORBIDDEN_V2);
   const account=(await pool.query('SELECT '+accountColumns+' FROM account_users u WHERE u.id=$1',[userId])).rows[0] as AccountV2|undefined;
   if(!account)return json(res,401,DESKTOP_SESSION_EXPIRED_V2);
   currentUser=async()=>account;
   desktopAccount=account;
  }
  if(await handleGoogleDriveV2(req,res,pathname,pool,desktopAccount?.id??null,origin,sessionUser))return;
  // T205: Pitch sends beats by e-mail from the user's own Gmail.
  if(await handleGmailV2(req,res,pathname,pool,desktopAccount?.id??null,origin,sessionUser))return;
  if(await handlePitchEmailsV2(req,res,pathname,pool,desktopAccount?.id??null))return;
  if(await handleInstagramDesktop(req,res,pathname,pool,desktopAccount?.id??null))return;
  // T169: 1CE Desktop picks up the exports a connected app asked for (desktop-jobs.ts).
  if(await handleDesktopJobsV2(req,res,pathname,pool,desktopAccount?.id??null,desktopToken))return;

  const desktopSession=parseCookies(req.headers.cookie)[cookieName];
  const desktopSessionHash=desktopSession&&/^[a-f0-9]{64}$/.test(desktopSession)?hash(desktopSession):undefined;
  if(await handleDesktopUploadAuth(req,res,pathname,pool,origin,desktopSessionHash))return;

  if(await handleApiKeysV2(req,res,pathname,pool,sessionUser))return;
  if(await handlePrivateLogoV2(req,res,pathname,sessionUser))return;
  if(await handleDesktopSessionsV2(req,res,pathname,pool,sessionUser))return;
  if(await handleBetaInvites(req,res,pathname,pool,currentUser,{webOrigin:origin,sessionHash:desktopSessionHash}))return;
  if(await handleInviteCodes(req,res,pathname,pool,currentUser))return;
  if(await handleThemePreferences(req,res,pathname,pool,currentUser))return;
  if(await handleInstagramInbox(req,res,pathname,pool,currentUser))return;
  if(await handlePublishing(req,res,pathname,pool,currentUser))return;
  if(await handleProfileIdentity(req,res,pathname,pool,currentUser))return;
  if(await handleProfileFollows(req,res,pathname,pool,currentUser))return;
  if(await handleAudioWaveform(req,res,pathname,pool,currentUser))return;
  if(await handleProjectSharing(req,res,pathname,pool,currentUser))return;
  if(await handleUserDashboardV2(req,res,pathname,pool,sessionUser))return;
  if(await handleUploadPortal(req,res,pathname,pool,currentUser))return;
  if(await handleLibraryOrganization(req,res,pathname,pool,currentUser))return;
  if(await handlePublicProfiles(req,res,pathname,pool,currentUser))return;
  if(await handleTrash(req,res,pathname,pool,currentUser))return;
  if(await handleProjectActions(req,res,pathname,pool,currentUser))return;
  if(await handleLibraryFiles(req,res,pathname,pool,currentUser,{desktopUser:request=>desktopUploadUser(request,pool)}))return;

  if(pathname==='/auth/google'&&req.method==='GET'){
   const config=googleConfig();
   if(!config.clientId||!config.clientSecret||!config.redirectUri)return json(res,503,{error:'Google login is not configured'});
   const challenge=new URL(req.url!,'http://localhost').searchParams.get('challenge');
   if(!validCode(challenge))return json(res,400,{error:'Invalid challenge'});
   // T228: counted per address before the row is stored. This is a page navigation: the
   // answer is the app's sign-in page, and a sign-in already open is not touched.
   if(await rateLimitExceeded(pool,googleLoginLimitV2.scope,portalClientIpV2(req),googleLoginLimitV2.limit,googleLoginLimitV2.minutes))
    return redirect(res,origin+'/app?login=error');
   const state=randomBytes(32).toString('base64url');
   await pool.query('INSERT INTO account_google_login_attempts(state_hash,verifier_challenge) VALUES($1,$2)',[hash(state),shaBase64(challenge)]);
   const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
   for(const [k,v] of Object.entries({client_id:config.clientId,redirect_uri:config.redirectUri,response_type:'code',scope:'openid email profile',state,access_type:'online',prompt:'select_account'}))url.searchParams.set(k,v);
   return redirect(res,url.toString(),{'Set-Cookie':googleStateCookie+'='+state+'; HttpOnly; Secure; SameSite=Lax; Path=/auth/google; Max-Age=600'});
  }
  if(pathname==='/auth/google/callback'&&req.method==='GET'){
   const params=new URL(req.url!,'http://localhost').searchParams;
   const state=params.get('state'),code=params.get('code'),cookieState=parseCookies(req.headers.cookie)[googleStateCookie];
   if(!validCode(state)||!validCode(cookieState)||!code||code.length>4096||!timingSafeEqual(Buffer.from(state),Buffer.from(cookieState)))return googleError(res);
   const client=await pool.connect();
   let loginCode:string;
   try{
    await client.query('BEGIN');
    const transaction=await client.query('UPDATE account_google_login_attempts SET callback_used_at=now() WHERE state_hash=$1 AND callback_used_at IS NULL AND expires_at>now() RETURNING id',[hash(state)]);
    if(!transaction.rowCount){await client.query('ROLLBACK');return googleError(res);}
    await client.query('COMMIT');
    const profile=await requestGoogleUser(code,googleConfig());
    await client.query('BEGIN');
    const userId=await linkGoogleUser(client,profile);
    loginCode=randomBytes(32).toString('base64url');
    await client.query("UPDATE account_google_login_attempts SET user_id=$1,exchange_hash=$2,exchange_expires_at=now()+interval '5 minutes' WHERE id=$3",[userId,hash(loginCode),transaction.rows[0].id]);
    await client.query('COMMIT');
   }catch(err){
    try{await client.query('ROLLBACK');}catch{}
    if(err instanceof GoogleBetaAccessRequired)return googleError(res,'beta_access');
    console.error('Google callback failed:',redactSensitiveLogText(String((err as Error)?.message||'')));
    return googleError(res);
   }finally{client.release();}
   return redirect(res,origin+'/app?login_code='+encodeURIComponent(loginCode),{'Set-Cookie':googleStateCookie+'=; HttpOnly; Secure; SameSite=Lax; Path=/auth/google; Max-Age=0'});
  }
  if(pathname==='/auth/google/exchange'&&req.method==='POST'){
   const body=await readBodyBytes(req,8192);if(!body)return json(res,413,{error:'Request too large'});
   let data:{loginCode?:unknown;verifier?:unknown};try{data=JSON.parse(body.toString('utf8')) as {loginCode?:unknown;verifier?:unknown}}catch{return json(res,400,{error:'Invalid request'});}
   if(!validCode(data.loginCode)||!validCode(data.verifier))return json(res,400,{error:'Invalid exchange'});
   const client=await pool.connect();
   try{
    await client.query('BEGIN');
    const result=await client.query('SELECT id,user_id,verifier_challenge FROM account_google_login_attempts WHERE exchange_hash=$1 AND callback_used_at IS NOT NULL AND exchanged_at IS NULL AND exchange_expires_at>now() AND user_id IS NOT NULL FOR UPDATE',[hash(data.loginCode)]);
    const attempt=result.rows[0];
    if(!attempt||!timingSafeEqual(Buffer.from(attempt.verifier_challenge),Buffer.from(shaBase64(shaBase64(data.verifier))))){await client.query('ROLLBACK');return json(res,400,{error:'Invalid exchange'});}
    // T228: access can be revoked between the callback and this request.
    if(await betaRevokedV2(client,attempt.user_id)){await client.query('ROLLBACK');return json(res,403,{error:'This account does not have web beta access.'});}
    const token=randomBytes(32).toString('hex');
    await client.query("INSERT INTO account_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '7 days')",[attempt.user_id,hash(token)]);
    await client.query('UPDATE account_google_login_attempts SET exchanged_at=now() WHERE id=$1',[attempt.id]);
    await client.query('COMMIT');
    return json(res,200,{ok:true},{'Set-Cookie':cookie(token,604800)});
   }catch(err){try{await client.query('ROLLBACK');}catch{}throw err;}finally{client.release();}
  }

  if(pathname==='/auth/me'&&req.method==='GET'){
   const user=await currentUser(req);
   if(!user)return json(res,401,{error:'Not authenticated'});
   // T223: a browser that is signed in, however it did, is a known one for this account's password login.
   const browser=currentUser===sessionUser?knownBrowserCookieV2(parseCookies(req.headers.cookie)[browserCookieNameV2],user.id):null;
   if(browser)res.setHeader('Set-Cookie',browser);
   return json(res,200,{user:withPrivateTemplatesV2(user)});
  }
  if(pathname==='/auth/logout'&&req.method==='POST'){const token=parseCookies(req.headers.cookie)[cookieName];if(token)await pool.query('DELETE FROM account_sessions WHERE token_hash=$1',[hash(token)]);return json(res,200,{ok:true},{'Set-Cookie':cookie('',0)});}
  if(pathname==='/auth/login'&&req.method==='POST'){
   const body=await readBodyBytes(req,8192);if(!body)return json(res,413,{error:'Request too large'});
   let data:{email?:unknown;password?:unknown};try{data=JSON.parse(body.toString('utf8')) as {email?:unknown;password?:unknown}}catch{return json(res,400,{error:'Invalid request'})}
   const email=String(data.email||'').trim().toLowerCase();const password=data.password;
   if(email.length>254||!email.includes('@')||typeof password!=='string'||password.length>1024||!password)return json(res,400,{error:'Invalid email or password'});
   const q=await pool.query('SELECT id,email,name,picture,password_hash,email_verified FROM account_users WHERE lower(email)=$1 LIMIT 1',[email]);
   const user=q.rows[0];
   // T223: limited before the password is checked (login-guard.ts). An account that
   // does not exist, or has no password, takes the same path and the same time.
   const browser=parseCookies(req.headers.cookie)[browserCookieNameV2];
   const guess={email,ip:portalClientIpV2(req),knownUserId:user&&knownBrowserV2(browser,user.id)?user.id as number:null};
   const busy=(seconds:number)=>json(res,429,{error:'Login temporarily busy. Please retry.'},{'Retry-After':String(seconds)});
   const admission=await admitPasswordGuessV2(pool,guess);
   if(!admission.ok&&admission.reason==='busy')return busy(admission.retryAfter);
   let validPassword=false;
   if(admission.ok){
    try{validPassword=await verify(password,user?.password_hash||noPasswordHash)&&Boolean(user?.password_hash);}
    catch(err){if(err instanceof LoginCapacityExceeded)return busy(LOGIN_BUSY_SECONDS_V2);throw err;}
   }
   if(!validPassword){
    if(admission.ok)json(res,401,{error:'Invalid email or password'});
    else json(res,429,{error:'Too many attempts. Please try later.'},{'Retry-After':String(admission.retryAfter)});
    // After the answer, so its time does not tell whether the account exists.
    return await noteFailedLoginV2(pool,user?.id??null);
   }
   await forgetPasswordGuessesV2(pool,guess);
   if(!user.email_verified)return json(res,403,{error:'Please verify your email before logging in'});
   if(await betaRevokedV2(pool,user.id))return json(res,403,{error:'This account does not have web beta access.'});
   const token=randomBytes(32).toString('hex');await pool.query("INSERT INTO account_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '7 days')",[user.id,hash(token)]);
   const known=knownBrowserCookieV2(browser,user.id);
   res.setHeader('Set-Cookie',known?[cookie(token,604800),known]:cookie(token,604800));
   return json(res,200,{user:{id:user.id,email:user.email,name:user.name,picture:user.picture}});
  }
  return json(res,404,{error:'Not found'});
 }catch(err){console.error('v2 api error',redactSensitiveLogText(String((err as Error)?.message||'')));
  // A reply that already started cannot become an error: only its connection ends.
  if(res.headersSent){res.destroy();return;}
  return json(res,500,{error:'Service unavailable'});}
});
// Importing the router in isolated tests must not bind a live port. Direct
// "node src/server.js" / Railway starts exactly as before.
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 // T156: the schema is applied before the first request. A failed migration
 // stops the start: serving on an unknown schema is worse than not serving.
 // A deploy without the SQL folder keeps serving the existing schema, loudly.
 if(process.env.DATABASE_URL&&!existsSync(MIGRATIONS_DIR))console.error('v2 api migrations folder missing; schema not checked');
 else if(process.env.DATABASE_URL){
  try{await runMigrations(pool);}
  catch(error){console.error('v2 api migrations failed',redactSensitiveLogText(String((error as Error)?.message||'')));process.exit(1);}
 }
 server.listen(Number(process.env.PORT||3001),()=>console.log('1CE v2 API listening'));
 if(process.env.DATABASE_URL){const stopPublishing=startPublicationWorker(pool);server.once('close',stopPublishing);
  server.once('close',startShareRetentionV2(pool));
  server.once('close',startLoginLimitCleanupV2(pool));
  server.once('close',startPitchEmailWorker(pool));
  server.once('close',startSealAgainV2(pool));}
}
export {server as apiServer,pool as apiPool};
