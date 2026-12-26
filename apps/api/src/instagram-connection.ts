import {createHash,randomBytes,randomUUID} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {openPublishing,sealPublishing} from './publishing-secrets.js';
import {PublishingError} from './youtube-connection.js';
import type {PublishingPool} from './publishing-jobs.js';

export type InstagramConfig={appId:string;appSecret:string;redirectUri:string;webOrigin:string;encryptionSecret:string};
const MESSAGES_PERMISSION='instagram_business_manage_messages';
const cookieName='onece_v2_instagram_state';
const statePattern=/^igpub_[A-Za-z0-9_-]{43}$/;
const browserPattern=/^[A-Za-z0-9_-]{43}$/;
const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
// Preserve IDs above MAX_SAFE_INTEGER: OAuth "user_id" and /me "id" can
// differ for the SAME authorized account. Compare all returned identifiers.
function instagramIds(raw:string):string[]{
 return [...new Set([...raw.matchAll(/"(?:id|user_id)"\s*:\s*(?:"([0-9]{1,32})"|([0-9]{1,32}))(?=\s*[,}])/g)]
  .map(match=>match[1]||match[2]))];
}

export function instagramConfig():InstagramConfig|null{
 const {INSTAGRAM_REDIRECT_URI:redirectUri,WEB_ORIGIN:webOrigin}=process.env;
 // V1's existing Meta app uses CLIENT_ID / CLIENT_SECRET. Keep those names
 // canonical; APP_ID / APP_SECRET are accepted only for backwards compatibility
 // with the initial v2 PR proposal. Conflicting values fail closed.
 if(process.env.INSTAGRAM_CLIENT_ID&&process.env.INSTAGRAM_APP_ID&&
    process.env.INSTAGRAM_CLIENT_ID!==process.env.INSTAGRAM_APP_ID)return null;
 if(process.env.INSTAGRAM_CLIENT_SECRET&&process.env.INSTAGRAM_APP_SECRET&&
    process.env.INSTAGRAM_CLIENT_SECRET!==process.env.INSTAGRAM_APP_SECRET)return null;
 const appId=process.env.INSTAGRAM_CLIENT_ID||process.env.INSTAGRAM_APP_ID;
 const appSecret=process.env.INSTAGRAM_CLIENT_SECRET||process.env.INSTAGRAM_APP_SECRET;
 // Keep exactly the established YouTube/publishing encryption key; no rotation.
 const encryptionSecret=process.env.PUBLISH_TOKEN_KEY||process.env.YOUTUBE_CLIENT_SECRET||process.env.GOOGLE_CLIENT_SECRET;
 if(!appId||!appSecret||!redirectUri||!webOrigin||!encryptionSecret||encryptionSecret.length<16)return null;
 try{
  const callback=new URL(redirectUri),web=new URL(webOrigin);
  if(callback.protocol!=='https:'||web.protocol!=='https:'||callback.pathname!=='/auth/instagram/callback'||
   callback.search||callback.hash||callback.username||callback.password||web.pathname!=='/'||
   web.search||web.hash||web.username||web.password)return null;
 }catch{return null;}
 return {appId,appSecret,redirectUri,webOrigin,encryptionSecret};
}
export function instagramCallbackPath(config:InstagramConfig):string{
 return new URL(config.redirectUri).pathname;
}
async function instagramMutation<T>(pool:PublishingPool,owner:number,task:(db:QueryableV2)=>Promise<T>):Promise<T>{
 const db=await pool.connect();
 try{
  await db.query('BEGIN');await db.query('SELECT pg_advisory_xact_lock($1::bigint)',[owner]);
  const pending=await db.query(`SELECT 1 FROM v2_instagram_data_deletions
   WHERE completed_at IS NULL AND $1=ANY(owners) LIMIT 1`,[owner]);
  if(pending.rowCount)throw new PublishingError('instagram_data_deletion_pending',409);
  const result=await task(db);await db.query('COMMIT');return result;
 }catch(error){try{await db.query('ROLLBACK')}catch{}throw error;}finally{db.release();}
}
/** `desktopReturn` (T196): where the browser goes at the end when 1CE Desktop started this; null for the website. */
export async function beginInstagramConnection(db:PublishingPool,owner:number,config:InstagramConfig,messages=false,desktopReturn:string|null=null):Promise<{url:string}>{
 const state='igpub_'+randomBytes(32).toString('base64url');
 await instagramMutation(db,owner,async client=>{
  // Reconnecting to publish must not drop a DM permission the account already gave.
  const current=(await client.query('SELECT messages_granted FROM v2_instagram_connections WHERE user_id=$1',[owner])).rows[0];
  await client.query('DELETE FROM v2_instagram_oauth WHERE expires_at<clock_timestamp() OR user_id=$1',[owner]);
  await client.query(`INSERT INTO v2_instagram_oauth(state_hash,user_id,browser_hash,expires_at,messages_requested,desktop_return)
   VALUES($1,$2,'',clock_timestamp()+interval '10 minutes',$3,$4)`,[sha(state),owner,messages||current?.messages_granted===true,desktopReturn]);
 });
 return {url:new URL('/auth/instagram/start?state='+state,config.redirectUri).href};
}
export async function startInstagramConnection(db:PublishingPool,owner:number,state:string,config:InstagramConfig):Promise<{url:string;cookie:string}>{
 if(!statePattern.test(state))throw new PublishingError('instagram_state_expired',409);
 const browser=randomBytes(32).toString('base64url');
 const result=await instagramMutation(db,owner,client=>client.query(`UPDATE v2_instagram_oauth SET browser_hash=$3 WHERE state_hash=$1 AND user_id=$2
  AND browser_hash='' AND expires_at>clock_timestamp() RETURNING user_id,messages_requested`,[sha(state),owner,sha(browser)]));
 if(result.rowCount!==1)throw new PublishingError('instagram_state_expired',409);
 const url=new URL('https://www.instagram.com/oauth/authorize');
 for(const [k,v] of Object.entries({client_id:config.appId,redirect_uri:config.redirectUri,response_type:'code',
  scope:'instagram_business_basic,instagram_business_content_publish'+
   (result.rows[0]?.messages_requested===true?','+MESSAGES_PERMISSION:''),state,
  enable_fb_login:'0',force_authentication:'1'}))url.searchParams.set(k,v);
 return {url:url.href,cookie:`${cookieName}=${browser}; HttpOnly; Secure; SameSite=Lax; Path=/auth/instagram/callback; Max-Age=600`};
}
/** T196: the account and the return address of a sign-in 1CE Desktop started; null for one started on the website. */
async function desktopFlow(db:QueryableV2,state:string):Promise<{owner:number;url:string}|null>{
 if(!statePattern.test(state))return null;
 const row=(await db.query('SELECT user_id,desktop_return FROM v2_instagram_oauth WHERE state_hash=$1',[sha(state)])).rows[0];
 return typeof row?.desktop_return==='string'?{owner:Number(row.user_id),url:row.desktop_return}:null;
}
/** Back to 1CE Desktop on this computer: a result and a fixed reason, never a code or a token. */
function toDesktop(res:ServerResponse,flow:{url:string},result:Record<string,string>,cookie?:string):void{
 const url=new URL(flow.url);
 for(const [k,v] of Object.entries(result))url.searchParams.set(k,v);
 res.writeHead(302,{'Location':url.href,'Cache-Control':'no-store','Referrer-Policy':'no-referrer',...cookie?{'Set-Cookie':cookie}:{}});res.end();
}
/**
 * GET /auth/instagram/start for a sign-in 1CE Desktop started; false when it is not one. The browser must be
 * signed in to the same 1CE account: otherwise a link sent to somebody else would connect THEIR Instagram here.
 */
export async function startInstagramFromDesktop(res:ServerResponse,db:PublishingPool,owner:number|null,state:string,config:InstagramConfig):Promise<boolean>{
 const flow=await desktopFlow(db,state);
 if(!flow)return false;
 let reason=!owner?'instagram_session_missing':'instagram_other_account';
 if(owner===flow.owner)try{
  const {url,cookie}=await startInstagramConnection(db,owner,state,config);
  res.writeHead(302,{'Location':url,'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Set-Cookie':cookie});res.end();
  return true;
 }catch(error){
  if(!(error instanceof PublishingError))throw error;
  reason=error.code;
 }
 toDesktop(res,flow,{status:'error',reason});
 return true;
}
export async function finishInstagramConnection(req:IncomingMessage,res:ServerResponse,url:URL,db:PublishingPool,config:InstagramConfig,owner:number|null,http:typeof fetch=fetch):Promise<void>{
 const clear=`${cookieName}=; HttpOnly; Secure; SameSite=Lax; Path=/auth/instagram/callback; Max-Age=0`;
 let outcome='error';
 let stage='session';
 let reason='instagram_authorization_failed';
 let messagesGranted=false;
 const desktop=await desktopFlow(db,url.searchParams.get('state')||'').catch(()=>null);
 try{
  const state=url.searchParams.get('state')||'';
  const code=(url.searchParams.get('code')||'').replace(/#_$/,'');
  const browser=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(cookieName+'='))?.slice(cookieName.length+1)||'';
  if(!owner)throw new PublishingError('instagram_session_missing',401);
  if(desktop&&desktop.owner!==owner)throw new PublishingError('instagram_other_account',403);
  if(!statePattern.test(state)||!browserPattern.test(browser)||!code||code.length>4096||
   /[\s\r\n]/.test(code)||url.searchParams.has('error'))throw new PublishingError('instagram_consent_denied');
  stage='state';
  const oauthClaim=randomUUID();
  const used=await db.query(`UPDATE v2_instagram_oauth SET claim_token=$4::uuid WHERE state_hash=$1 AND browser_hash=$2
   AND user_id=$3 AND expires_at>clock_timestamp() AND claim_token IS NULL RETURNING user_id`,[sha(state),sha(browser),owner,oauthClaim]);
  if(used.rowCount!==1||Number(used.rows[0]?.user_id)!==owner)throw new PublishingError('instagram_state_expired',409);
  stage='short_token';
  const short=await http('https://api.instagram.com/oauth/access_token',{method:'POST',redirect:'error',
   headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({
    client_id:config.appId,client_secret:config.appSecret,grant_type:'authorization_code',
    redirect_uri:config.redirectUri,code}),signal:AbortSignal.timeout(15000)});
  const shortText=await short.text();
  const shortData:unknown=(()=>{try{return JSON.parse(shortText)}catch{return null}})();
  // The Instagram API can return the token object directly or in a single-item data list.
  const shortToken=record(shortData)&&Array.isArray(shortData.data)&&shortData.data.length===1
   &&record(shortData.data[0])?shortData.data[0]:shortData;
  if(!short.ok||!record(shortToken)||typeof shortToken.access_token!=='string'||
   !shortToken.access_token||shortToken.access_token.length>8192)
   throw new PublishingError('instagram_code_exchange_failed');
  const instagramId=instagramIds(shortText)[0]||'';
  if(!/^[0-9]{1,32}$/.test(instagramId))throw new PublishingError('instagram_code_exchange_failed');
  // The person may refuse the DM permission on Meta's screen and still connect.
  const permissions=Array.isArray(shortToken.permissions)?shortToken.permissions:String(shortToken.permissions||'').split(',');
  messagesGranted=permissions.some(p=>String(p).trim()===MESSAGES_PERMISSION);
  stage='long_token';
  // Meta documents this exchange as GET with client_secret/access_token query
  // parameters. Do not switch methods on an assumption: keep it server-only,
  // never log this URL, and suppress queries in external HTTP instrumentation.
  // https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login
  const longUrl=new URL('https://graph.instagram.com/access_token');
  longUrl.search=new URLSearchParams({grant_type:'ig_exchange_token',client_secret:config.appSecret,
   access_token:shortToken.access_token}).toString();
  const long=await http(longUrl.href,{redirect:'error',signal:AbortSignal.timeout(15000)});
  const longData:unknown=await long.json().catch(()=>null);
  const expires=record(longData)&&(typeof longData.expires_in==='number'||
   typeof longData.expires_in==='string'&&/^\d+$/.test(longData.expires_in))
   ?Number(longData.expires_in):NaN;
  if(!long.ok||!record(longData)||typeof longData.access_token!=='string'||
   !longData.access_token||longData.access_token.length>8192||
   !Number.isSafeInteger(expires)||expires<3600||expires>7776000)
   throw new PublishingError('instagram_long_token_failed');
  stage='profile';
  // These are the profile fields already used by the working v1 integration.
  const me=await http('https://graph.instagram.com/me?fields=id,user_id,username',{
   headers:{Authorization:'Bearer '+longData.access_token},redirect:'error',signal:AbortSignal.timeout(15000)});
  const profileText=await me.text();
  const profile:unknown=(()=>{try{return JSON.parse(profileText)}catch{return null}})();
  const meIds=instagramIds(profileText);
  if(!me.ok||!record(profile)||typeof profile.username!=='string'||
   !/^[A-Za-z0-9._]{1,180}$/.test(profile.username)||
   // Professional account access is enforced by Instagram Business Login.
   // Reject explicit PERSONAL if Meta includes account_type in a response,
   // but do not demand an undocumented field in the /me request.
   profile.account_type==='PERSONAL')
   throw new PublishingError('instagram_professional_account_required',409);
  if(!meIds.includes(instagramId))throw new PublishingError('instagram_identity_mismatch',409);
  stage='storage';
  const accessCipher=sealPublishing(longData.access_token,'instagram-access:'+owner,config.encryptionSecret);
  await instagramMutation(db,owner,async client=>{
   // Deletion/revocation removes this durable claim even while Meta is in
   // flight. A paused old callback cannot reconnect after cleanup completes.
   const claimed=await client.query(`DELETE FROM v2_instagram_oauth WHERE state_hash=$1 AND browser_hash=$2
    AND user_id=$3 AND claim_token=$4::uuid AND expires_at>clock_timestamp() RETURNING user_id`,
   [sha(state),sha(browser),owner,oauthClaim]);
   if(claimed.rowCount!==1)throw new PublishingError('instagram_state_expired',409);
   await client.query(`WITH connected AS (
    INSERT INTO v2_instagram_connections
     (user_id,instagram_user_id,username,access_cipher,expires_at,generation,messages_granted)
     VALUES($1,$2,$3,$4,clock_timestamp()+($5::int*interval '1 second'),$6::uuid,$8)
     ON CONFLICT(user_id) DO UPDATE SET instagram_user_id=EXCLUDED.instagram_user_id,
     username=EXCLUDED.username,access_cipher=EXCLUDED.access_cipher,expires_at=EXCLUDED.expires_at,
     generation=EXCLUDED.generation,messages_granted=EXCLUDED.messages_granted,updated_at=clock_timestamp() RETURNING user_id
   ) INSERT INTO v2_instagram_compliance_subjects(user_id,instagram_user_id_hash)
    SELECT user_id,$7 FROM connected ON CONFLICT(user_id,instagram_user_id_hash) DO NOTHING`,
   [owner,instagramId,profile.username,accessCipher,
    expires,randomUUID(),sha('instagram-meta-subject:'+instagramId),messagesGranted]);
  });
  outcome='connected';
 }catch(error){
  // Emit *only* a fixed internal stage/reason; never print provider response,
  // URLs, OAuth codes, cookies or access tokens into production logs.
  const stageReason:Record<string,string>={
   session:'instagram_session_missing',state:'instagram_state_expired',
   short_token:'instagram_code_exchange_failed',long_token:'instagram_long_token_failed',
   profile:'instagram_profile_unavailable',storage:'instagram_connection_save_failed'
  };
  const allowed=new Set(['instagram_session_missing','instagram_other_account','instagram_consent_denied','instagram_state_expired',
   'instagram_code_exchange_failed','instagram_long_token_failed','instagram_profile_unavailable',
   'instagram_professional_account_required','instagram_identity_mismatch','instagram_connection_save_failed','instagram_data_deletion_pending']);
  reason=error instanceof PublishingError&&allowed.has(error.code)?error.code:(stageReason[stage]||'instagram_authorization_failed');
  console.warn('Instagram connection not completed',{stage,reason});
 }
 if(desktop){
  const cancelled=outcome!=='connected'&&url.searchParams.get('error')==='access_denied';
  toDesktop(res,desktop,outcome==='connected'?{status:outcome,messages:messagesGranted?'1':'0'}:
   cancelled?{status:'cancelled'}:{status:'error',reason},clear);
  return;
 }
 const result='instagram-'+outcome+(outcome==='error'?'&reason='+encodeURIComponent(reason):'');
 res.writeHead(302,{'Location':config.webOrigin+'/app/upload?publishing='+result,
  'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Set-Cookie':clear});res.end();
}
export async function instagramConnectionStatus(db:QueryableV2,owner:number,config:InstagramConfig|null):
 Promise<{available:boolean;connected:boolean;username:string|null;publishingEnabled:false}>{
 const empty={available:!!config,connected:false,username:null,publishingEnabled:false as const};
 if(!config)return empty;
 const row=(await db.query('SELECT username,access_cipher,expires_at FROM v2_instagram_connections WHERE user_id=$1',[owner])).rows[0];
 if(!row||new Date(String(row.expires_at)).getTime()<=Date.now())return empty;
 try{openPublishing(String(row.access_cipher),'instagram-access:'+owner,config.encryptionSecret);}
 catch{return empty;}
 return {available:true,connected:true,username:String(row.username),publishingEnabled:false};
}
export async function disconnectInstagram(pool:PublishingPool,owner:number):Promise<void>{
 await instagramMutation(pool,owner,async db=>{
 await db.query('DELETE FROM v2_instagram_oauth WHERE user_id=$1',[owner]);
 const connection=(await db.query('SELECT instagram_user_id FROM v2_instagram_connections WHERE user_id=$1',[owner])).rows[0];
 if(connection&&/^[0-9]{1,32}$/.test(String(connection.instagram_user_id)))
  await db.query(`INSERT INTO v2_instagram_compliance_subjects(user_id,instagram_user_id_hash)
   VALUES($1,$2) ON CONFLICT(user_id,instagram_user_id_hash) DO NOTHING`,
  [owner,sha('instagram-meta-subject:'+String(connection.instagram_user_id))]);
 // This disconnects 1CE; users may additionally revoke the app from Instagram settings.
 await db.query('DELETE FROM v2_instagram_connections WHERE user_id=$1',[owner]);
 });
}
