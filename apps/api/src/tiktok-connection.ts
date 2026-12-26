// TikTok Login Kit (web) connection, deliberately separated from Content Posting.
// Connecting a TikTok account NEVER creates or publishes a video.
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import type {PublishingPool} from './publishing-jobs.js';
import {openPublishing,sealPublishing} from './publishing-secrets.js';
import {PublishingError} from './youtube-connection.js';

export type TikTokConfig={clientKey:string;clientSecret:string;redirectUri:string;webOrigin:string;encryptionSecret:string};
const stateCookie='onece_v2_tiktok_state';
const statePattern=/^ttpub_[A-Za-z0-9_-]{43}$/;
const browserPattern=/^[A-Za-z0-9_-]{43}$/;
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const hasUploadScope=(scope:string)=>scope.split(',').map(x=>x.trim()).includes('video.upload');

export function tiktokConfig():TikTokConfig|null{
 const clientKey=process.env.TIKTOK_CLIENT_KEY,clientSecret=process.env.TIKTOK_CLIENT_SECRET;
 const redirectUri=process.env.TIKTOK_REDIRECT_URI,webOrigin=process.env.WEB_ORIGIN;
 // Reuse the publishing key hierarchy: changing it without migration breaks
 // already-encrypted YouTube and Instagram credentials.
 const encryptionSecret=process.env.PUBLISH_TOKEN_KEY||process.env.YOUTUBE_CLIENT_SECRET||process.env.GOOGLE_CLIENT_SECRET;
 if(!clientKey||!clientSecret||!redirectUri||!webOrigin||!encryptionSecret||encryptionSecret.length<16)return null;
 try{
  const callback=new URL(redirectUri),web=new URL(webOrigin);
  if(callback.protocol!=='https:'||callback.pathname!=='/auth/tiktok/callback'||callback.search||
   callback.hash||callback.username||callback.password||web.protocol!=='https:'||
   web.pathname!=='/'||web.search||web.hash||web.username||web.password)return null;
 }catch{return null;}
 return {clientKey,clientSecret,redirectUri,webOrigin,encryptionSecret};
}
export const tiktokCallbackPath=(config:TikTokConfig)=>new URL(config.redirectUri).pathname;

type TokenPair={access:string;refresh:string;openId:string;scope:string;accessSeconds:number;refreshSeconds:number};
function tokenPair(data:unknown):TokenPair{
 if(!record(data))throw new PublishingError('tiktok_token_exchange_failed',409);
 const validToken=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=8192;
 const validId=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=200&&
  !/[\x00-\x20\x7f]/.test(v);
 const accessSeconds=Number(data.expires_in),refreshSeconds=Number(data.refresh_expires_in);
 if(!validToken(data.access_token)||!validToken(data.refresh_token)||!validId(data.open_id)||
  typeof data.scope!=='string'||data.scope.length>500||
  !Number.isSafeInteger(accessSeconds)||accessSeconds<60||accessSeconds>86400||
  !Number.isSafeInteger(refreshSeconds)||refreshSeconds<1||refreshSeconds>366*86400)
  throw new PublishingError('tiktok_token_exchange_failed',409);
 return {access:data.access_token,refresh:data.refresh_token,openId:data.open_id,
  scope:data.scope,accessSeconds,refreshSeconds};
}
// Error codes documented by TikTok for the token endpoint. Only these reach the log.
const oauthErrors=new Set(['access_denied','invalid_client','invalid_grant','invalid_request','invalid_scope',
 'server_error','temporarily_unavailable','unauthorized_client','unsupported_grant_type','unsupported_response_type']);
function tokenError(data:unknown):{reason:string;provider:string}|null{
 if(!record(data)||typeof data.error!=='string'||!data.error)return null;
 const provider=oauthErrors.has(data.error)?data.error:'unknown';
 // TikTok reports a different callback URL as invalid_request, and names it only in the description.
 const redirect=typeof data.error_description==='string'&&/redirect/i.test(data.error_description);
 return {provider,reason:provider==='invalid_client'?'tiktok_client_rejected':
  provider==='invalid_grant'||redirect?'tiktok_redirect_mismatch':'tiktok_token_exchange_failed'};
}
async function mutating<T>(pool:PublishingPool,owner:number,task:(db:QueryableV2)=>Promise<T>):Promise<T>{
 const db=await pool.connect();
 try{
  await db.query('BEGIN');await db.query('SELECT pg_advisory_xact_lock($1::bigint)',[owner]);
  const result=await task(db);await db.query('COMMIT');return result;
 }catch(error){try{await db.query('ROLLBACK')}catch{}throw error;}finally{db.release();}
}
export async function beginTikTokConnection(pool:PublishingPool,owner:number,config:TikTokConfig):Promise<{url:string}>{
 const state='ttpub_'+randomBytes(32).toString('base64url');
 await mutating(pool,owner,async db=>{
  await db.query('DELETE FROM v2_tiktok_oauth WHERE user_id=$1 OR expires_at<clock_timestamp()',[owner]);
  await db.query(`INSERT INTO v2_tiktok_oauth(state_hash,user_id,browser_hash,expires_at)
   VALUES($1,$2,'',clock_timestamp()+interval '10 minutes')`,[hash(state),owner]);
 });
 return {url:new URL('/auth/tiktok/start?state='+state,config.redirectUri).href};
}
export async function startTikTokConnection(pool:PublishingPool,owner:number,state:string,config:TikTokConfig):
 Promise<{url:string;cookie:string}>{
 if(!statePattern.test(state))throw new PublishingError('tiktok_state_expired',409);
 const browser=randomBytes(32).toString('base64url');
 const used=await mutating(pool,owner,db=>db.query(`UPDATE v2_tiktok_oauth SET browser_hash=$3
  WHERE state_hash=$1 AND user_id=$2 AND browser_hash='' AND expires_at>clock_timestamp()
  AND claim_token IS NULL RETURNING user_id`,[hash(state),owner,hash(browser)]));
 if(used.rowCount!==1)throw new PublishingError('tiktok_state_expired',409);
 const url=new URL('https://www.tiktok.com/v2/auth/authorize/');
 for(const [key,value] of Object.entries({client_key:config.clientKey,response_type:'code',
  scope:'user.info.basic,video.upload',redirect_uri:config.redirectUri,state}))
  url.searchParams.set(key,value);
 return {url:url.href,cookie:`${stateCookie}=${browser}; HttpOnly; Secure; SameSite=Lax; Path=/auth/tiktok/callback; Max-Age=600`};
}
export async function finishTikTokConnection(req:IncomingMessage,res:ServerResponse,url:URL,pool:PublishingPool,
 config:TikTokConfig,owner:number|null,http:typeof fetch=fetch):Promise<void>{
 const clear=`${stateCookie}=; HttpOnly; Secure; SameSite=Lax; Path=/auth/tiktok/callback; Max-Age=0`;
 let outcome='error',reason='tiktok_authorization_failed',step='session',provider='none';
 try{
  const state=url.searchParams.get('state')||'',code=url.searchParams.get('code')||'';
  const browser=(req.headers.cookie||'').split(';').map(v=>v.trim())
   .find(v=>v.startsWith(stateCookie+'='))?.slice(stateCookie.length+1)||'';
  if(!owner)throw new PublishingError('tiktok_session_missing',401);
  if(!statePattern.test(state)||!browserPattern.test(browser))throw new PublishingError('tiktok_consent_denied',409);
  step='state';
  const claim=randomUUID();
  const used=await pool.query(`UPDATE v2_tiktok_oauth SET claim_token=$4::uuid
   WHERE state_hash=$1 AND browser_hash=$2 AND user_id=$3 AND claim_token IS NULL
    AND expires_at>clock_timestamp() RETURNING user_id`,[hash(state),hash(browser),owner,claim]);
  if(used.rowCount!==1||Number(used.rows[0]?.user_id)!==owner)
   throw new PublishingError('tiktok_state_expired',409);
  if(!code||code.length>4096||/\s/.test(code)||url.searchParams.has('error'))
   throw new PublishingError('tiktok_consent_denied',409);
  step='token';
  const response=await http('https://open.tiktokapis.com/v2/oauth/token/',{
   method:'POST',redirect:'error',headers:{'Content-Type':'application/x-www-form-urlencoded'},
   body:new URLSearchParams({client_key:config.clientKey,client_secret:config.clientSecret,
    code,grant_type:'authorization_code',redirect_uri:config.redirectUri}),
   signal:AbortSignal.timeout(15000)
  });
  const data:unknown=await response.json().catch(()=>null);
  // The docs give no HTTP status for an error body, so read it before the status.
  const failure=tokenError(data);
  if(failure){provider=failure.provider;throw new PublishingError(failure.reason,409);}
  if(!response.ok)throw new PublishingError('tiktok_token_exchange_failed',409);
  const token=tokenPair(data);
  if(!hasUploadScope(token.scope))
   throw new PublishingError('tiktok_scope_not_approved',409);
  step='identity';
  const identityResponse=await http('https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name',{
   headers:{Authorization:'Bearer '+token.access},redirect:'error',signal:AbortSignal.timeout(15000)
  });
  const profile=await identityResponse.json().catch(()=>null);
  const user=profile?.data?.user;
  if(!identityResponse.ok||profile?.error?.code!=='ok'||user?.open_id!==token.openId||
   typeof user.display_name!=='string'||!user.display_name.trim()||user.display_name.length>256)
   throw new PublishingError('tiktok_identity_mismatch',409);
  step='storage';
  await mutating(pool,owner,async db=>{
   // Disconnect deletes the state; a callback that loses its claim cannot
   // resurrect a connection after a later unlink.
   const redeemed=await db.query(`DELETE FROM v2_tiktok_oauth
    WHERE state_hash=$1 AND browser_hash=$2 AND user_id=$3 AND claim_token=$4::uuid
     AND expires_at>clock_timestamp() RETURNING user_id`,[hash(state),hash(browser),owner,claim]);
   if(redeemed.rowCount!==1)throw new PublishingError('tiktok_state_expired',409);
   await db.query(`INSERT INTO v2_tiktok_connections
    (user_id,open_id,scope,access_cipher,refresh_cipher,access_expires_at,refresh_expires_at,generation,nickname)
    VALUES($1,$2,$3,$4,$5,clock_timestamp()+($6::int*interval '1 second'),
     clock_timestamp()+($7::int*interval '1 second'),$8::uuid,$9)
    ON CONFLICT(user_id) DO UPDATE SET open_id=EXCLUDED.open_id,scope=EXCLUDED.scope,
     access_cipher=EXCLUDED.access_cipher,refresh_cipher=EXCLUDED.refresh_cipher,
     access_expires_at=EXCLUDED.access_expires_at,refresh_expires_at=EXCLUDED.refresh_expires_at,
     generation=EXCLUDED.generation,username=NULL,nickname=EXCLUDED.nickname,updated_at=clock_timestamp()`,[
    owner,token.openId,token.scope,
    sealPublishing(token.access,'tiktok-access:'+owner,config.encryptionSecret),
    sealPublishing(token.refresh,'tiktok-refresh:'+owner,config.encryptionSecret),
    token.accessSeconds,token.refreshSeconds,randomUUID(),user.display_name
   ]);
  });
  outcome='connected';
 }catch(error){
  // Never log provider body, code, callback URL, token or cookie.
  const allowed=new Set(['tiktok_session_missing','tiktok_consent_denied','tiktok_state_expired',
   'tiktok_client_rejected','tiktok_redirect_mismatch','tiktok_token_exchange_failed',
   'tiktok_scope_not_approved','tiktok_identity_mismatch']);
  reason=error instanceof PublishingError&&allowed.has(error.code)?error.code:
   step==='token'?'tiktok_token_exchange_failed':step==='state'?'tiktok_state_expired':'tiktok_authorization_failed';
  console.warn('TikTok account connection failed',{step,reason,provider});
 }
 res.writeHead(302,{'Location':config.webOrigin+'/app/upload?publishing=tiktok-'+outcome+
  (outcome==='error'?'&reason='+encodeURIComponent(reason):''),
  'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Set-Cookie':clear});res.end();
}
export async function tiktokConnectionStatus(db:QueryableV2,owner:number,config:TikTokConfig|null):
 Promise<{available:boolean;connected:boolean;publishingEnabled:false;connectionId?:string;nickname?:string}>{
 const empty={available:!!config,connected:false,publishingEnabled:false as const};
 if(!config)return empty;
 const row=(await db.query(`SELECT refresh_cipher,refresh_expires_at,scope,generation,nickname FROM v2_tiktok_connections
  WHERE user_id=$1`,[owner])).rows[0];
 if(!row||!(new Date(String(row.refresh_expires_at)).getTime()>Date.now())||
  !hasUploadScope(String(row.scope)))return empty;
 try{openPublishing(String(row.refresh_cipher),'tiktok-refresh:'+owner,config.encryptionSecret);}
 catch{return empty;}
 return {available:true,connected:true,publishingEnabled:false,connectionId:String(row.generation),...(row.nickname?{nickname:String(row.nickname)}:{})};
}
export async function disconnectTikTok(pool:PublishingPool,owner:number,config:TikTokConfig,
 http:typeof fetch=fetch):Promise<{providerRevoked:boolean}>{
 const cipher=await mutating(pool,owner,async db=>{
  const old=(await db.query('SELECT access_cipher FROM v2_tiktok_connections WHERE user_id=$1',[owner])).rows[0];
  await db.query('DELETE FROM v2_tiktok_oauth WHERE user_id=$1',[owner]);
  await db.query('DELETE FROM v2_tiktok_connections WHERE user_id=$1',[owner]);
  return typeof old?.access_cipher==='string'?old.access_cipher:null;
 });
 if(!cipher)return {providerRevoked:true};
 let revoked=false;
 try{
  const token=openPublishing(cipher,'tiktok-access:'+owner,config.encryptionSecret);
  const response=await http('https://open.tiktokapis.com/v2/oauth/revoke/',{
   method:'POST',redirect:'error',headers:{'Content-Type':'application/x-www-form-urlencoded'},
   body:new URLSearchParams({client_key:config.clientKey,client_secret:config.clientSecret,token}),
   signal:AbortSignal.timeout(12000)
  });
  revoked=response.ok;
 }catch{/* Local credentials are removed, but remote revocation needs user review. */}
 return {providerRevoked:revoked};
}

export async function tikTokAccess(pool:PublishingPool,owner:number,config:TikTokConfig,http:typeof fetch,
 expectedGeneration?:string) {
 return mutating(pool,owner,db=>tikTokAccessLocked(db,owner,config,http,expectedGeneration));
}
// Caller holds the existing owner transaction lock (also serializes refresh-token rotation).
async function tikTokAccessLocked(db:QueryableV2,owner:number,config:TikTokConfig,http:typeof fetch,
 expectedGeneration?:string) {
  const row=(await db.query('SELECT * FROM v2_tiktok_connections WHERE user_id=$1 FOR UPDATE',[owner])).rows[0];
  if(!row||!hasUploadScope(String(row.scope))||!(new Date(String(row.refresh_expires_at)).getTime()>Date.now()))
   throw new PublishingError('tiktok_reconnect_required',409);
  const generation=String(row.generation);
  if(expectedGeneration && expectedGeneration!==generation)throw new PublishingError('tiktok_connection_changed',409);
  if(new Date(String(row.access_expires_at)).getTime()>Date.now()+60000)
   return {generation,token:openPublishing(String(row.access_cipher),'tiktok-access:'+owner,config.encryptionSecret)};
  const response=await http('https://open.tiktokapis.com/v2/oauth/token/',{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
   headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({
    grant_type:'refresh_token',client_key:config.clientKey,client_secret:config.clientSecret,
    refresh_token:openPublishing(String(row.refresh_cipher),'tiktok-refresh:'+owner,config.encryptionSecret)
   })});
  if(!response.ok)throw new PublishingError(response.status===429?'tiktok_rate_limited':'tiktok_refresh_failed',response.status===429?429:response.status>=500?503:409);
  const refreshed=tokenPair(await response.json());
  if(refreshed.openId!==row.open_id||!hasUploadScope(refreshed.scope))throw new PublishingError('tiktok_reconnect_required',409);
  await db.query(`UPDATE v2_tiktok_connections SET scope=$2,access_cipher=$3,refresh_cipher=$4,
   access_expires_at=clock_timestamp()+$5::int*interval '1 second',
   refresh_expires_at=clock_timestamp()+$6::int*interval '1 second',updated_at=clock_timestamp()
   WHERE user_id=$1`,[owner,refreshed.scope,sealPublishing(refreshed.access,'tiktok-access:'+owner,config.encryptionSecret),
    sealPublishing(refreshed.refresh,'tiktok-refresh:'+owner,config.encryptionSecret),refreshed.accessSeconds,refreshed.refreshSeconds]);
  return {generation,token:refreshed.access};
}
