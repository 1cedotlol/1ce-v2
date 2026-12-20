// T165: Google Drive files in 1CE Desktop, without Google Drive for desktop.
// Only the drive.file scope: 1CE reaches the files the user picks in Google's
// own picker, nothing else in the Drive.
//  POST   /api/desktop/google-drive/pick                      -> {flowId,authorizeUrl,expiresIn}
//  GET    /auth/google-drive/start?state=                     browser: consent + picker at Google
//  GET    /auth/google-drive/callback                         browser: back from Google -> the web page
//  GET    /api/desktop/google-drive/flows/:flowId             the Desktop polls the result
//  GET    /api/desktop/google-drive/status | /files
//  DELETE /api/desktop/google-drive/files/:driveFileId        forgets one file in 1CE
//  GET    /api/desktop/google-drive/files/:driveFileId/content   the file's bytes (Range)
//  DELETE /api/desktop/google-drive/connection                revokes the Google grant
// The /api routes take a 1CE Desktop access token only (server.ts). The Google
// refresh token is sealed and never leaves the API.
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import type {ReadableStream as WebReadableStream} from 'node:stream/web';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {rateLimitExceeded} from './api-rate-limits.js';
import {audioRange} from './audio-stream.js';
import {DESKTOP_ROUTE_FORBIDDEN_V2,DESKTOP_SESSION_EXPIRED_V2} from './desktop-login.js';
import {sendJson as send,readJsonObject} from './http.js';
import {openPublishing,sealPublishing} from './publishing-secrets.js';

type TxClientV2=QueryableV2&{release():void};
type TxPoolV2=QueryableV2&{connect():Promise<TxClientV2>};
type ErrorBodyV2={error:string;code:string};
type FlowEndV2={status:'connected'|'cancelled'|'error';error:string|null};
type DriveFileV2={id:string;name:string;mimeType:string;size:number;modifiedAt:string|null;md5:string|null};
export type GoogleDriveConfigV2={clientId:string;clientSecret:string;redirectUri:string;encryptionSecret:string};
export type GoogleDriveDepsV2={http?:typeof fetch;config?:GoogleDriveConfigV2|null};

const SCOPE='https://www.googleapis.com/auth/drive.file';
const API='/api/desktop/google-drive';
const START_PATH='/auth/google-drive/start',CALLBACK_PATH='/auth/google-drive/callback';
const COOKIE='onece_v2_gdrive_state';
const TOKEN_URL='https://oauth2.googleapis.com/token',REVOKE_URL='https://oauth2.googleapis.com/revoke';
const DRIVE_URL='https://www.googleapis.com/drive/v3';
const FLOW_SECONDS=600;
const MAX_PICK=100,MAX_FILES=500,MAX_BYTES=500*1024*1024;
const OPAQUE=/^[A-Za-z0-9_-]{43}$/;
const FILE_ID=/^[A-Za-z0-9_-]{1,256}$/;
/** What the picker shows; only a filter: every pick is checked again with files.get. */
const PICKER_MIME_TYPES=['audio/mpeg','audio/mp3','audio/wav','audio/x-wav','audio/wave','audio/vnd.wave','audio/flac',
 'audio/x-flac','audio/aiff','audio/x-aiff','audio/mp4','audio/x-m4a','audio/m4a','audio/aac','audio/ogg','audio/opus',
 'application/zip','application/x-zip-compressed','application/octet-stream'];
const MIME_ALIASES:Record<string,string>={'audio/x-wav':'audio/wav','audio/wave':'audio/wav','audio/vnd.wave':'audio/wav',
 'audio/mp3':'audio/mpeg','audio/x-flac':'audio/flac','audio/x-aiff':'audio/aiff','audio/x-m4a':'audio/mp4','audio/m4a':'audio/mp4',
 'application/x-zip-compressed':'application/zip'};
/** A file Google calls application/octet-stream counts only with one of these extensions. */
const MIME_BY_EXTENSION:Record<string,string>={wav:'audio/wav',wave:'audio/wav',mp3:'audio/mpeg',flac:'audio/flac',aif:'audio/aiff',
 aiff:'audio/aiff',m4a:'audio/mp4',aac:'audio/aac',ogg:'audio/ogg',oga:'audio/ogg',opus:'audio/opus',wma:'audio/x-ms-wma',zip:'application/zip'};

const NOT_CONFIGURED={error:'Google Drive is not available yet.',code:'google_drive_not_configured'};
const FLOW_NOT_FOUND={error:'Flow not found',code:'google_drive_flow_not_found'};
const FILE_NOT_FOUND={error:'File not found',code:'google_drive_file_not_found'};
const FILE_UNAVAILABLE={error:'This file is no longer available in Google Drive.',code:'google_drive_file_unavailable'};
const CONNECT_REQUIRED={error:'Connect Google Drive again.',code:'google_drive_connect_required'};
const TEMPORARY={error:'Google Drive is not responding. Try again.',code:'google_drive_temporarily_unavailable'};
const DISCONNECT_RETRY={error:'Google Drive could not be disconnected. Try again.',code:'google_drive_disconnect_retry'};

class DriveFailure extends Error{
 constructor(public status:number,public body:ErrorBodyV2){super(body.code);this.name='DriveFailure';}
}
/** Short-lived Google access tokens, per account; a new grant (generation or sealed token) misses. */
const accessCache=new Map<number,{generation:string;cipher:string;token:string;expiresAt:number}>();

const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const randomToken=()=>randomBytes(32).toString('base64url');
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const iso=(value:unknown)=>value==null?null:value instanceof Date?value.toISOString():new Date(String(value)).toISOString();
const credential=(value:unknown)=>typeof value==='string'&&value.length>0&&value.length<=8192&&!/\s/.test(value)?value:null;
const form=(fields:Record<string,string>):RequestInit=>({method:'POST',
 headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(fields)});
const cookieOf=(header:string|undefined,name:string)=>
 (header||'').split(';').map(part=>part.trim()).find(part=>part.startsWith(name+'='))?.slice(name.length+1)||'';
const flowCookie=(value:string,maxAge:number)=>`${COOKIE}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/auth/google-drive; Max-Age=${maxAge}`;

/** Null until GOOGLE_DRIVE_CLIENT_ID/SECRET/REDIRECT_URI are set (HTTPS, on /auth/google-drive/callback). */
export function googleDriveConfigV2(env:NodeJS.ProcessEnv=process.env):GoogleDriveConfigV2|null{
 const clientId=env.GOOGLE_DRIVE_CLIENT_ID,clientSecret=env.GOOGLE_DRIVE_CLIENT_SECRET,redirectUri=env.GOOGLE_DRIVE_REDIRECT_URI;
 const encryptionSecret=env.PUBLISH_TOKEN_KEY||clientSecret;
 if(!clientId||!clientSecret||!redirectUri||!encryptionSecret||encryptionSecret.length<16)return null;
 try{
  const callback=new URL(redirectUri);
  if(callback.protocol!=='https:'||callback.pathname!==CALLBACK_PATH||callback.search||callback.hash)return null;
 }catch{return null;}
 return {clientId,clientSecret,redirectUri,encryptionSecret};
}

/** A Google JSON call; null when Google cannot be reached in 15 seconds. */
async function googleJson(http:typeof fetch,url:string,init:RequestInit):Promise<{status:number;ok:boolean;body:unknown}|null>{
 try{
  const response=await http(url,{...init,redirect:'error',signal:AbortSignal.timeout(15000)});
  return {status:response.status,ok:response.ok,body:await response.json().catch(()=>null)};
 }catch{return null;}
}

/** Google's 403 for quotas and rate limits is temporary; any other 403 means no access to the file. */
function rateLimited(body:unknown):boolean{
 const errors=record(body)&&record(body.error)&&Array.isArray(body.error.errors)?body.error.errors:[];
 return errors.some(item=>record(item)&&typeof item.reason==='string'&&/limit|quota/i.test(item.reason));
}

/** The files.get answer as a 1CE file, or null when it is not an audio or ZIP file 1CE can use. */
function driveFileOf(value:unknown,id:string):DriveFileV2|null{
 if(!record(value)||value.id!==id||value.trashed===true)return null;
 const name=typeof value.name==='string'?[...value.name.replace(/[\p{Cc}\p{Cf}]/gu,'').trim()].slice(0,255).join(''):'';
 if(!name)return null;
 const mime=typeof value.mimeType==='string'?value.mimeType.toLowerCase().split(';')[0].trim():'';
 const extension=/\.([a-z0-9]{1,5})$/i.exec(name)?.[1].toLowerCase()??'';
 const mimeType=/^audio\/[a-z0-9][a-z0-9.+-]{0,100}$/.test(mime)?MIME_ALIASES[mime]??mime:
  mime==='application/zip'||mime==='application/x-zip-compressed'?'application/zip':
  mime==='application/octet-stream'?MIME_BY_EXTENSION[extension]??null:null;
 const size=typeof value.size==='string'&&/^[1-9][0-9]{0,15}$/.test(value.size)?Number(value.size):0;
 if(!mimeType||!Number.isSafeInteger(size)||size<1||size>MAX_BYTES)return null;
 const modified=typeof value.modifiedTime==='string'?Date.parse(value.modifiedTime):NaN;
 const md5=typeof value.md5Checksum==='string'&&/^[a-f0-9]{32}$/i.test(value.md5Checksum)?value.md5Checksum.toLowerCase():null;
 return {id,name,mimeType,size,modifiedAt:Number.isNaN(modified)?null:new Date(modified).toISOString(),md5};
}

const fileJson=(row:Record<string,unknown>)=>({id:String(row.drive_file_id),name:String(row.name),mimeType:String(row.mime_type),
 size:Number(row.byte_size),modifiedAt:iso(row.modified_at),addedAt:iso(row.added_at)});
/** Files count while the Google account that granted them is connected. */
const LIVE_FILES=`google_drive_files f JOIN google_drive_connections c ON c.user_id=f.user_id AND c.google_account_id=f.google_account_id`;
const FILE_COLUMNS='f.drive_file_id,f.name,f.mime_type,f.byte_size,f.modified_at,f.added_at';
const FILE_ORDER='ORDER BY lower(f.name),f.name,f.drive_file_id';

async function pick(req:IncomingMessage,res:ServerResponse,pool:QueryableV2,owner:number,config:GoogleDriveConfigV2|null){
 if(!config){send(res,503,NOT_CONFIGURED);return;}
 if(!await readJsonObject(req,1024)){send(res,400,{error:'Invalid request'});return;}
 if(await rateLimitExceeded(pool,'gdrive-pick',owner,10,10)){
  send(res,429,{error:'Too many Google Drive requests. Try again in a few minutes.'},{'Retry-After':'600'});return;
 }
 await pool.query('DELETE FROM google_drive_oauth_states WHERE expires_at<=now()');
 const state=randomToken(),flowId=randomToken(),verifier=randomBytes(48).toString('base64url');
 await pool.query(`INSERT INTO google_drive_oauth_states(state_hash,flow_hash,user_id,verifier_cipher,expires_at)
  VALUES($1,$2,$3,$4,now()+ $5::int * interval '1 second')`,
 [hash(state),hash(flowId),owner,sealPublishing(verifier,'gdrive-state:'+owner,config.encryptionSecret),FLOW_SECONDS]);
 send(res,200,{flowId,authorizeUrl:new URL(START_PATH+'?state='+state,config.redirectUri).href,expiresIn:FLOW_SECONDS});
}

function toPage(res:ServerResponse,webOrigin:string,status:string,cookie?:string){
 res.writeHead(302,{Location:webOrigin+'/app/desktop-google-drive?status='+status,'Cache-Control':'no-store',
  'Referrer-Policy':'no-referrer',...cookie?{'Set-Cookie':cookie}:{}});
 res.end();
}

/** The browser that opens the link is the one that may finish it (cookie); then Google shows consent and the picker. */
async function start(res:ServerResponse,url:URL,pool:QueryableV2,config:GoogleDriveConfigV2|null,webOrigin:string){
 const state=url.searchParams.get('state')||'';
 if(!config||!OPAQUE.test(state)){toPage(res,webOrigin,'error');return;}
 const browser=randomToken();
 const row=(await pool.query(`UPDATE google_drive_oauth_states SET browser_hash=$2 WHERE state_hash=$1 AND browser_hash=''
  AND status='pending' AND completed_at IS NULL AND expires_at>now() RETURNING user_id,verifier_cipher`,[hash(state),hash(browser)])).rows[0];
 let verifier:string|null=null;
 try{if(row)verifier=openPublishing(String(row.verifier_cipher),'gdrive-state:'+Number(row.user_id),config.encryptionSecret);}catch{verifier=null;}
 if(!verifier){toPage(res,webOrigin,'error');return;}
 const google=new URL('https://accounts.google.com/o/oauth2/v2/auth');
 for(const [key,value] of Object.entries({client_id:config.clientId,redirect_uri:config.redirectUri,response_type:'code',
  scope:SCOPE,access_type:'offline',prompt:'consent',include_granted_scopes:'false',trigger_onepick:'true',allow_multiple:'true',
  mimetypes:PICKER_MIME_TYPES.join(','),state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),
  code_challenge_method:'S256'}))google.searchParams.set(key,value);
 res.writeHead(302,{Location:google.href,'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Set-Cookie':flowCookie(browser,FLOW_SECONDS)});
 res.end();
}

async function endFlow(db:QueryableV2,stateHash:string,end:FlowEndV2,fileIds:string[]=[]){
 await db.query(`UPDATE google_drive_oauth_states SET status=$2,error_code=$3,result_file_ids=$4::jsonb,
  expires_at=now()+ $5::int * interval '1 second' WHERE state_hash=$1 AND status='pending'`,
 [stateHash,end.status,end.error,JSON.stringify(fileIds),FLOW_SECONDS]);
}
const failed=(code:string):FlowEndV2=>({status:'error',error:code});

/** Everything after Google answers: exchange, checks, then the connection and files in one transaction. */
async function connect(url:URL,pool:TxPoolV2,owner:number,stateHash:string,verifierCipher:string,config:GoogleDriveConfigV2,http:typeof fetch):Promise<FlowEndV2>{
 const error=url.searchParams.get('error');
 if(error)return error==='access_denied'?{status:'cancelled',error:null}:failed('google_drive_denied');
 const code=url.searchParams.get('code')||'';
 if(!code||code.length>4096)return failed('google_drive_unavailable');
 const sent=[...new Set((url.searchParams.get('picked_file_ids')||'').split(',').map(id=>id.trim()).filter(Boolean))];
 if(!sent.length)return failed('google_drive_no_files');
 const picked=sent.filter(id=>FILE_ID.test(id));
 if(sent.length>MAX_PICK||!picked.length)return failed('google_drive_invalid_pick');
 let verifier:string;
 try{verifier=openPublishing(verifierCipher,'gdrive-state:'+owner,config.encryptionSecret);}catch{return failed('google_drive_unavailable');}
 const tokens=await googleJson(http,TOKEN_URL,form({client_id:config.clientId,client_secret:config.clientSecret,
  redirect_uri:config.redirectUri,code,code_verifier:verifier,grant_type:'authorization_code'}));
 if(!tokens?.ok||!record(tokens.body))return failed('google_drive_unavailable');
 const scopes=typeof tokens.body.scope==='string'?tokens.body.scope.split(/\s+/).filter(Boolean):[];
 if(!scopes.includes(SCOPE))return failed('google_drive_scope_missing');
 const access=credential(tokens.body.access_token),refresh=credential(tokens.body.refresh_token);
 if(!access||!refresh)return failed('google_drive_unavailable');
 const auth={headers:{Authorization:'Bearer '+access}};
 const about=await googleJson(http,DRIVE_URL+'/about?fields='+encodeURIComponent('user(permissionId,emailAddress,displayName)'),auth);
 const user=about?.ok&&record(about.body)&&record(about.body.user)?about.body.user:null;
 const accountId=typeof user?.permissionId==='string'&&/^[\x21-\x7e]{1,256}$/.test(user.permissionId)?user.permissionId:null;
 if(!accountId)return failed('google_drive_unavailable');
 const email=typeof user?.emailAddress==='string'&&user.emailAddress.length<=254?user.emailAddress:'';
 const name=typeof user?.displayName==='string'?[...user.displayName].slice(0,180).join(''):'';
 const files:DriveFileV2[]=[];
 const fields=encodeURIComponent('id,name,mimeType,size,modifiedTime,md5Checksum,trashed');
 for(let i=0;i<picked.length;i+=10){
  const replies=await Promise.all(picked.slice(i,i+10).map(id=>
   googleJson(http,`${DRIVE_URL}/files/${id}?fields=${fields}&supportsAllDrives=true`,auth).then(reply=>({id,reply}))));
  for(const {id,reply} of replies){
   if(reply&&(reply.status===404||(reply.status===403&&!rateLimited(reply.body))))continue;
   if(!reply?.ok)return failed('google_drive_unavailable');
   const file=driveFileOf(reply.body,id);
   if(file)files.push(file);
  }
 }
 if(!files.length)return failed('google_drive_invalid_pick');
 const db=await pool.connect();
 let replaced:string|null=null;
 try{
  await db.query('BEGIN');
  await db.query('SELECT pg_advisory_xact_lock(165,$1::int)',[owner]);
  const current=(await db.query('SELECT google_account_id,refresh_cipher FROM google_drive_connections WHERE user_id=$1',[owner])).rows[0];
  if(current&&String(current.google_account_id)!==accountId){
   // Another Google account: its grant goes, with the files it gave.
   replaced=String(current.refresh_cipher);
   await db.query('DELETE FROM google_drive_connections WHERE user_id=$1',[owner]);
  }
  await db.query('DELETE FROM google_drive_files WHERE user_id=$1 AND google_account_id<>$2',[owner,accountId]);
  const ids=files.map(file=>file.id);
  const kept=(await db.query(`SELECT count(*)::int AS n FROM google_drive_files WHERE user_id=$1 AND NOT (drive_file_id=ANY($2::text[]))`,
   [owner,ids])).rows[0];
  if(Number(kept?.n)+files.length>MAX_FILES){await db.query('ROLLBACK');return failed('google_drive_file_limit');}
  await db.query(`INSERT INTO google_drive_connections(user_id,google_account_id,account_email,account_name,refresh_cipher,scope,generation)
   VALUES($1,$2,$3,$4,$5,$6,$7::uuid) ON CONFLICT(user_id) DO UPDATE SET google_account_id=EXCLUDED.google_account_id,
    account_email=EXCLUDED.account_email,account_name=EXCLUDED.account_name,refresh_cipher=EXCLUDED.refresh_cipher,
    scope=EXCLUDED.scope,generation=EXCLUDED.generation,updated_at=now()`,
  [owner,accountId,email,name,sealPublishing(refresh,'gdrive-refresh:'+owner,config.encryptionSecret),scopes.join(' ').slice(0,2000),randomUUID()]);
  await db.query(`INSERT INTO google_drive_files(user_id,google_account_id,drive_file_id,name,mime_type,byte_size,modified_at,md5_checksum)
   SELECT $1,$2,f.id,f.name,f.mime,f.size,f.modified,f.md5
   FROM unnest($3::text[],$4::text[],$5::text[],$6::bigint[],$7::timestamptz[],$8::text[]) AS f(id,name,mime,size,modified,md5)
   ON CONFLICT(user_id,drive_file_id) DO UPDATE SET google_account_id=EXCLUDED.google_account_id,name=EXCLUDED.name,
    mime_type=EXCLUDED.mime_type,byte_size=EXCLUDED.byte_size,modified_at=EXCLUDED.modified_at,
    md5_checksum=EXCLUDED.md5_checksum,updated_at=now()`,
  [owner,accountId,ids,files.map(f=>f.name),files.map(f=>f.mimeType),files.map(f=>f.size),files.map(f=>f.modifiedAt),files.map(f=>f.md5)]);
  await endFlow(db,stateHash,{status:'connected',error:null},ids);
  await db.query('COMMIT');
 }catch(error){
  try{await db.query('ROLLBACK');}catch{}
  throw error;
 }finally{db.release();}
 accessCache.delete(owner);
 if(replaced){
  // Best effort: the old account's grant is already gone from 1CE.
  try{
   const token=openPublishing(replaced,'gdrive-refresh:'+owner,config.encryptionSecret);
   await http(REVOKE_URL,{...form({token}),redirect:'error',signal:AbortSignal.timeout(5000)});
  }catch{}
 }
 return {status:'connected',error:null};
}

async function callback(req:IncomingMessage,res:ServerResponse,url:URL,pool:TxPoolV2,config:GoogleDriveConfigV2|null,webOrigin:string,http:typeof fetch){
 let status:FlowEndV2['status']='error';
 try{
  const state=url.searchParams.get('state')||'',browser=cookieOf(req.headers.cookie,COOKIE);
  if(config&&OPAQUE.test(state)&&OPAQUE.test(browser)){
   const stateHash=hash(state);
   const claimed=(await pool.query(`UPDATE google_drive_oauth_states SET completed_at=now() WHERE state_hash=$1 AND browser_hash=$2
    AND status='pending' AND completed_at IS NULL AND expires_at>now() RETURNING user_id,verifier_cipher`,[stateHash,hash(browser)])).rows[0];
   if(claimed){
    let end:FlowEndV2;
    try{end=await connect(url,pool,Number(claimed.user_id),stateHash,String(claimed.verifier_cipher),config,http);}
    catch{end=failed('google_drive_unavailable');}
    if(end.status!=='connected')await endFlow(pool,stateHash,end);
    status=end.status;
   }
  }
 }catch{/* No Google code, token or payload reaches logs or the redirect. */}
 toPage(res,webOrigin,status,flowCookie('',0));
}

async function flow(res:ServerResponse,pool:QueryableV2,owner:number,flowId:string){
 const row=OPAQUE.test(flowId)?(await pool.query(`SELECT status,error_code,result_file_ids FROM google_drive_oauth_states
  WHERE flow_hash=$1 AND user_id=$2 AND expires_at>now()`,[hash(flowId),owner])).rows[0]:undefined;
 if(!row){send(res,404,FLOW_NOT_FOUND);return;}
 const status=String(row.status);
 const ids=Array.isArray(row.result_file_ids)?row.result_file_ids.filter((id:unknown)=>typeof id==='string'):[];
 const files=status==='connected'&&ids.length?(await pool.query(`SELECT ${FILE_COLUMNS} FROM ${LIVE_FILES}
  WHERE f.user_id=$1 AND f.drive_file_id=ANY($2::text[]) ${FILE_ORDER}`,[owner,ids])).rows.map(fileJson):[];
 send(res,200,{flowId,status,error:status==='error'?String(row.error_code||'google_drive_unavailable'):null,files});
}

async function status(res:ServerResponse,pool:QueryableV2,owner:number){
 const row=(await pool.query(`SELECT c.account_email,c.account_name,c.updated_at,(SELECT count(*)::int FROM google_drive_files f
   WHERE f.user_id=c.user_id AND f.google_account_id=c.google_account_id) AS files_count
  FROM google_drive_connections c WHERE c.user_id=$1`,[owner])).rows[0];
 send(res,200,row?{connected:true,account:{email:String(row.account_email),name:String(row.account_name)},
  filesCount:Number(row.files_count),updatedAt:iso(row.updated_at)}:{connected:false,account:null,filesCount:0,updatedAt:null});
}

/** A Google access token for the account's grant; a dead grant is removed (409, connect again). */
async function driveAccess(pool:QueryableV2,owner:number,config:GoogleDriveConfigV2,http:typeof fetch,fresh:boolean):Promise<string>{
 const row=(await pool.query('SELECT refresh_cipher,generation FROM google_drive_connections WHERE user_id=$1',[owner])).rows[0];
 if(!row)throw new DriveFailure(409,CONNECT_REQUIRED);
 const generation=String(row.generation),cipher=String(row.refresh_cipher);
 const cached=accessCache.get(owner);
 if(!fresh&&cached&&cached.generation===generation&&cached.cipher===cipher&&cached.expiresAt>Date.now())return cached.token;
 accessCache.delete(owner);
 const drop=async()=>{
  await pool.query('DELETE FROM google_drive_connections WHERE user_id=$1 AND generation=$2::uuid AND refresh_cipher=$3',[owner,generation,cipher]);
  return new DriveFailure(409,CONNECT_REQUIRED);
 };
 let refresh:string;
 try{refresh=openPublishing(cipher,'gdrive-refresh:'+owner,config.encryptionSecret);}catch{throw await drop();}
 const reply=await googleJson(http,TOKEN_URL,form({client_id:config.clientId,client_secret:config.clientSecret,
  refresh_token:refresh,grant_type:'refresh_token'}));
 if(!reply)throw new DriveFailure(503,TEMPORARY);
 const body=record(reply.body)?reply.body:{};
 if(!reply.ok){
  if(reply.status===400&&body.error==='invalid_grant')throw await drop();
  throw new DriveFailure(503,TEMPORARY);
 }
 if(typeof body.scope==='string'&&!body.scope.split(/\s+/).includes(SCOPE))throw await drop();
 const access=credential(body.access_token);
 if(!access)throw new DriveFailure(503,TEMPORARY);
 let current=cipher;
 const rotated=credential(body.refresh_token);
 if(rotated){
  const sealed=sealPublishing(rotated,'gdrive-refresh:'+owner,config.encryptionSecret);
  const updated=await pool.query(`UPDATE google_drive_connections SET refresh_cipher=$3,updated_at=now()
   WHERE user_id=$1 AND generation=$2::uuid AND refresh_cipher=$4`,[owner,generation,sealed,cipher]);
  if(updated.rowCount===1)current=sealed;
 }
 const seconds=typeof body.expires_in==='number'&&body.expires_in>=60&&body.expires_in<=86400?body.expires_in:300;
 if(accessCache.size>=1000)accessCache.delete(accessCache.keys().next().value!);
 accessCache.set(owner,{generation,cipher:current,token:access,expiresAt:Date.now()+(seconds-60)*1000});
 return access;
}

const MEDIA_HEADERS={'Accept-Ranges':'bytes','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};

async function content(req:IncomingMessage,res:ServerResponse,pool:QueryableV2,owner:number,fileId:string,config:GoogleDriveConfigV2|null,http:typeof fetch){
 const row=(await pool.query(`SELECT f.mime_type,f.byte_size FROM google_drive_connections c
  LEFT JOIN google_drive_files f ON f.user_id=c.user_id AND f.google_account_id=c.google_account_id AND f.drive_file_id=$2
  WHERE c.user_id=$1`,[owner,fileId])).rows[0];
 if(!row){send(res,409,CONNECT_REQUIRED);return;}
 if(row.mime_type==null){send(res,404,FILE_NOT_FOUND);return;}
 if(!config){send(res,503,NOT_CONFIGURED);return;}
 if(await rateLimitExceeded(pool,'gdrive-content',owner,300,1)){send(res,429,{error:'Too many requests. Wait a minute.'},{'Retry-After':'60'});return;}
 const size=Number(row.byte_size),range=audioRange(req.headers.range,size);
 if(!range){res.writeHead(416,{...MEDIA_HEADERS,'Content-Range':'bytes */'+size});res.end();return;}
 const controller=new AbortController(),abort=()=>controller.abort();
 res.once('close',abort);
 let upstream:Response|null=null;
 for(let attempt=0;attempt<2;attempt++){
  let token:string;
  try{token=await driveAccess(pool,owner,config,http,attempt>0);}
  catch(error){if(error instanceof DriveFailure){send(res,error.status,error.body);return;}throw error;}
  const headers:Record<string,string>={Authorization:'Bearer '+token};
  if(range.status===206)headers.Range=`bytes=${range.start}-${range.end}`;
  const timer=setTimeout(abort,15000);
  try{upstream=await http(`${DRIVE_URL}/files/${fileId}?alt=media&supportsAllDrives=true`,{headers,redirect:'error',signal:controller.signal});}
  catch{upstream=null;}
  finally{clearTimeout(timer);}
  if(!upstream){if(!res.destroyed)send(res,503,TEMPORARY);return;}
  if(upstream.status!==401||attempt>0)break;
  await upstream.body?.cancel().catch(()=>{});
 }
 if(!upstream)return;
 if(upstream.status===200||upstream.status===206){
  const headers:Record<string,string>={...MEDIA_HEADERS,'Content-Type':String(row.mime_type)};
  const length=upstream.headers.get('content-length'),contentRange=upstream.headers.get('content-range');
  if(length&&/^\d{1,16}$/.test(length))headers['Content-Length']=length;
  if(upstream.status===206){
   if(!contentRange||!/^bytes \d+-\d+\/(\d+|\*)$/.test(contentRange)){await upstream.body?.cancel().catch(()=>{});send(res,503,TEMPORARY);return;}
   headers['Content-Range']=contentRange;
  }
  res.writeHead(upstream.status,headers);
  if(!upstream.body){res.end();return;}
  try{await pipeline(Readable.fromWeb(upstream.body as WebReadableStream<Uint8Array>),res);}
  catch{res.destroy();}
  return;
 }
 const body=upstream.status===403?await upstream.json().catch(()=>null):null;
 if(upstream.status!==403)await upstream.body?.cancel().catch(()=>{});
 if(upstream.status===404||upstream.status===410||(upstream.status===403&&!rateLimited(body)))send(res,404,FILE_UNAVAILABLE);
 else if(upstream.status===416){res.writeHead(416,{...MEDIA_HEADERS,'Content-Range':'bytes */'+size});res.end();}
 else send(res,503,TEMPORARY);
}

/** Revokes the grant at Google, then forgets the connection and every picked file. */
async function disconnect(res:ServerResponse,pool:QueryableV2,owner:number,config:GoogleDriveConfigV2|null,http:typeof fetch){
 const row=(await pool.query('SELECT refresh_cipher FROM google_drive_connections WHERE user_id=$1',[owner])).rows[0];
 if(row){
  if(!config){send(res,503,NOT_CONFIGURED);return;}
  let token:string|null=null;
  try{token=openPublishing(String(row.refresh_cipher),'gdrive-refresh:'+owner,config.encryptionSecret);}catch{token=null;}
  if(token){
   let answer:Response|null=null;
   try{answer=await http(REVOKE_URL,{...form({token}),redirect:'error',signal:AbortSignal.timeout(15000)});}catch{answer=null;}
   await answer?.body?.cancel().catch(()=>{});
   // 400: Google no longer knows the token (already revoked or expired).
   if(!answer||(!answer.ok&&answer.status!==400)){send(res,503,DISCONNECT_RETRY);return;}
  }
  await pool.query('DELETE FROM google_drive_connections WHERE user_id=$1 AND refresh_cipher=$2',[owner,row.refresh_cipher]);
 }
 // A Google account connected again meanwhile keeps its files.
 await pool.query(`DELETE FROM google_drive_files f WHERE f.user_id=$1 AND NOT EXISTS (SELECT 1 FROM google_drive_connections c
  WHERE c.user_id=f.user_id AND c.google_account_id=f.google_account_id)`,[owner]);
 accessCache.delete(owner);
 send(res,200,{ok:true});
}

/**
 * The browser routes (start, callback) and the Desktop routes. `desktopUserId` is
 * the account of a live Desktop access token (server.ts), else null.
 */
export async function handleGoogleDriveV2(
 req:IncomingMessage,res:ServerResponse,pathname:string,pool:TxPoolV2,desktopUserId:number|null,webOrigin:string,
 {http=fetch,config=googleDriveConfigV2()}:GoogleDriveDepsV2={}
):Promise<boolean>{
 if(pathname===START_PATH||pathname===CALLBACK_PATH){
  if(req.method!=='GET'){send(res,405,{error:'Method not allowed'});return true;}
  const url=new URL(req.url||pathname,'http://localhost');
  if(pathname===START_PATH)await start(res,url,pool,config,webOrigin);
  else await callback(req,res,url,pool,config,webOrigin,http);
  return true;
 }
 if(pathname!==API&&!pathname.startsWith(API+'/'))return false;
 if(!desktopUserId){
  const browser=Boolean(req.headers.cookie||req.headers.origin);
  send(res,browser?403:401,browser?DESKTOP_ROUTE_FORBIDDEN_V2:DESKTOP_SESSION_EXPIRED_V2);return true;
 }
 const owner=desktopUserId,method=req.method||'GET',route=pathname.slice(API.length);
 const only=(allowed:string)=>{if(method===allowed)return true;send(res,405,{error:'Method not allowed'});return false;};
 let match:RegExpExecArray|null;
 if(route==='/pick'){if(only('POST'))await pick(req,res,pool,owner,config);}
 else if(route==='/status'){if(only('GET'))await status(res,pool,owner);}
 else if(route==='/files'){
  if(only('GET'))send(res,200,{files:(await pool.query(`SELECT ${FILE_COLUMNS} FROM ${LIVE_FILES} WHERE f.user_id=$1 ${FILE_ORDER}`,[owner])).rows.map(fileJson)});
 }
 else if(route==='/connection'){if(only('DELETE'))await disconnect(res,pool,owner,config,http);}
 else if((match=/^\/flows\/([^/]+)$/.exec(route))){if(only('GET'))await flow(res,pool,owner,match[1]);}
 else if((match=/^\/files\/([^/]+)\/content$/.exec(route))){
  if(!only('GET'))return true;
  if(!FILE_ID.test(match[1])){send(res,404,FILE_NOT_FOUND);return true;}
  await content(req,res,pool,owner,match[1],config,http);
 }
 else if((match=/^\/files\/([^/]+)$/.exec(route))){
  if(!only('DELETE'))return true;
  const deleted=FILE_ID.test(match[1])?await pool.query(`DELETE FROM google_drive_files f USING google_drive_connections c
   WHERE f.user_id=$1 AND f.drive_file_id=$2 AND c.user_id=f.user_id AND c.google_account_id=f.google_account_id
   RETURNING f.drive_file_id`,[owner,match[1]]):null;
  if(deleted?.rows[0])send(res,200,{ok:true});else send(res,404,FILE_NOT_FOUND);
 }
 else send(res,404,{error:'Not found'});
 return true;
}
