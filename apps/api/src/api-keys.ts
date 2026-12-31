// T163: personal API keys, created in Settings > API keys.
//  GET    /api/account/api-keys      -> the account's keys: name, access, last 4 characters, dates
//  POST   /api/account/api-keys      {name, scope:'read'|'read_write'} -> 201 {key, apiKey}; the only time the key is sent
//  DELETE /api/account/api-keys/:id  -> the key stops working at once
// Keys are managed only from the signed-in app: a request that carries a key is
// refused here.
//
// Using a key: `Authorization: Bearer 1ce_<64 hex>` from a script or a server.
// The request acts as the key's account, only on the routes in KEY_ROUTES_V2: a
// 'read' key may only read, a 'read_write' key may also change data. Sign-in,
// admin, desktop upload, social connections, publishing and key management stay
// in the app. Only the SHA-256 of a key is stored.
import {createHash,randomBytes} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {rateLimitExceeded} from './api-rate-limits.js';
import {sendJson as send,readJsonObject} from './http.js';

type TxPoolV2=QueryableV2&{connect():Promise<QueryableV2&{release():void}>};
type CurrentUserV2=(req:IncomingMessage)=>Promise<{id:number|string}|null>;
export type ApiKeyScopeV2='read'|'read_write';
export type ApiKeyAccessV2={keyId:number;userId:number;scope:ApiKeyScopeV2};

export const API_KEYS_PER_ACCOUNT_V2=10;
export const API_KEY_REQUESTS_PER_MINUTE_V2=300;
const SCOPES:readonly string[]=['read','read_write'];
const KEY=/^1ce_[a-f0-9]{64}$/;
/** A desktop upload token (desktop-upload-auth.ts) is never read as a key, whatever it starts with. */
const DESKTOP_TOKEN=/^[A-Za-z0-9_-]{43}$/;

/** What a key may reach. Anything else (sign-in, admin, keys, publishing) needs the app. */
const KEY_ROUTES_V2=[
 /^\/auth\/me(?:\/avatar)?$/,
 /^\/api\/(?:library|sharing|notifications|activity|collab|world|public)(?:\/|$)/,
 /^\/api\/(?:theme|invites\/me|publishing\/status)$/
];

export const newApiKeyV2=()=>'1ce_'+randomBytes(32).toString('hex');
export const hashApiKeyV2=(key:string)=>createHash('sha256').update(key).digest('hex');

/**
 * The key a request carries; 'invalid' when its Authorization header holds
 * something that starts like a 1CE key but is not one; null when it carries no
 * key (a session cookie or a desktop upload token).
 */
export function apiKeyOfRequestV2(req:{headers:IncomingMessage['headers']}):string|null{
 const header=req.headers.authorization;
 const token=typeof header==='string'?/^Bearer\s+(1ce_\S*)\s*$/i.exec(header)?.[1]:undefined;
 if(!token||DESKTOP_TOKEN.test(token))return null;
 return KEY.test(token)?token:'invalid';
}

/** Null when a key with this access may make the request; otherwise the reason it may not. */
export function apiKeyRefusalV2(method:string,pathname:string,scope:ApiKeyScopeV2):string|null{
 if(!KEY_ROUTES_V2.some(route=>route.test(pathname)))return 'API keys cannot use this route. Use the 1CE app.';
 if(scope==='read'&&method!=='GET'&&method!=='HEAD')return 'This API key is read-only.';
 return null;
}

/**
 * The key's account and access, or null when no such key exists (never created,
 * deleted, or its account lost beta access). Marks the key used, at most once a
 * minute, in the same statement.
 */
export async function resolveApiKeyV2(pool:QueryableV2,key:string):Promise<ApiKeyAccessV2|null>{
 const result=await pool.query(`WITH found AS (
   SELECT k.id,k.user_id,k.scope,k.last_used_at FROM account_api_keys k
   WHERE k.token_hash=$1 AND NOT EXISTS (SELECT 1 FROM v2_beta_revocations r WHERE r.user_id=k.user_id)
  ),touched AS (
   UPDATE account_api_keys k SET last_used_at=now() FROM found
   WHERE k.id=found.id AND (found.last_used_at IS NULL OR found.last_used_at<now()-interval '1 minute')
  )
  SELECT id,user_id,scope FROM found`,[hashApiKeyV2(key)]);
 const row=result.rows[0];
 if(!row||!SCOPES.includes(String(row.scope)))return null;
 return {keyId:Number(row.id),userId:Number(row.user_id),scope:row.scope as ApiKeyScopeV2};
}

const listed=(row:Record<string,unknown>)=>({
 id:Number(row.id),name:String(row.name),scope:String(row.scope),hint:String(row.token_hint),
 createdAt:row.created_at,lastUsedAt:row.last_used_at??null
});
const KEY_COLUMNS='id,name,scope,token_hint,created_at,last_used_at';

/** The new key's row, or null at the limit. One create per account at a time (T228). */
async function createKey(pool:TxPoolV2,owner:number,name:string,scope:unknown,key:string):Promise<Record<string,unknown>|null>{
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  await db.query('SELECT pg_advisory_xact_lock($1::bigint)',[owner]);
  const created=await db.query(`INSERT INTO account_api_keys(user_id,name,scope,token_hash,token_hint)
   SELECT $1::int,$2::text,$3::text,$4::text,$5::text
   WHERE (SELECT count(*) FROM account_api_keys WHERE user_id=$1::int)<$6::int
   RETURNING ${KEY_COLUMNS}`,[owner,name,scope,hashApiKeyV2(key),key.slice(-4),API_KEYS_PER_ACCOUNT_V2]);
  await db.query('COMMIT');
  return created.rows[0]??null;
 }catch(error){try{await db.query('ROLLBACK');}catch{}throw error;}
 finally{db.release();}
}

export async function handleApiKeysV2(req:IncomingMessage,res:ServerResponse,pathname:string,pool:TxPoolV2,currentUser:CurrentUserV2):Promise<boolean>{
 const match=/^\/api\/account\/api-keys(?:\/([^/]+))?$/.exec(pathname);
 if(!match)return false;
 if(req.headers.authorization){send(res,403,{error:'API keys are managed in the 1CE app.'});return true;}
 const user=await currentUser(req);
 if(!user){send(res,401,{error:'Not authenticated'});return true;}
 const owner=Number(user.id);
 const id=match[1];
 if(id===undefined&&req.method==='GET'){
  const keys=await pool.query(`SELECT ${KEY_COLUMNS} FROM account_api_keys WHERE user_id=$1 ORDER BY created_at DESC,id DESC`,[owner]);
  send(res,200,{keys:keys.rows.map(listed),limit:API_KEYS_PER_ACCOUNT_V2});return true;
 }
 if(id===undefined&&req.method==='POST'){
  const data=await readJsonObject(req,2048);
  const name=typeof data?.name==='string'?data.name.trim().replace(/\s+/g,' '):'';
  if(!name||name.length>60||/[\u0000-\u001f\u007f]/.test(name)){send(res,400,{error:'Give the key a name of up to 60 characters.'});return true;}
  if(!SCOPES.includes(data?.scope as string)){send(res,400,{error:'Choose Read only or Read & write.'});return true;}
  if(await rateLimitExceeded(pool,'api-key-create',owner,20,60)){send(res,429,{error:'Too many new keys. Try again in an hour.'});return true;}
  const key=newApiKeyV2();
  const created=await createKey(pool,owner,name,data!.scope,key);
  if(!created){send(res,409,{error:`You can have up to ${API_KEYS_PER_ACCOUNT_V2} API keys. Delete one first.`});return true;}
  send(res,201,{key,apiKey:listed(created)});return true;
 }
 if(id!==undefined&&req.method==='DELETE'){
  if(!/^[1-9]\d{0,15}$/.test(id)){send(res,404,{error:'Key not found'});return true;}
  const deleted=await pool.query('DELETE FROM account_api_keys WHERE id=$1::bigint AND user_id=$2::int',[id,owner]);
  if(!deleted.rowCount){send(res,404,{error:'Key not found'});return true;}
  send(res,200,{ok:true});return true;
 }
 send(res,405,{error:'Method not allowed'});return true;
}
