// T168: OAuth 2.1 authorization for the 1CE MCP connector.
//  Discovery: /.well-known/oauth-protected-resource, /.well-known/oauth-authorization-server
//             and /.well-known/openid-configuration
//  POST /register                      dynamic client registration (redirect URIs restricted)
//  GET  /oauth/authorize               validates the request and sends the browser to the 1CE consent page
//  GET  /oauth/authorize/context       client + account for the signed-in consent page
//  POST /oauth/authorize/decision      {decision, grant, share, ...} -> one-use PKCE code (or access_denied)
//  POST /oauth/token                   form or JSON; authorization_code and rotating refresh_token
//  POST /oauth/revoke                  disconnects a connection
//  GET    /api/account/mcp-connections      Settings > Connected apps (web session only)
//  PATCH  /api/account/mcp-connections/:id  {share} turns "Share and download" on or off, at once
//  DELETE /api/account/mcp-connections/:id  disconnects the app
// "Share and download" (T228) is a permission of its own, only next to Read and organize and off
// unless the owner turns it on: without it an app cannot create share links or get MP3 files.
// Codes and tokens are stored only as SHA-256 hashes. An access token lasts
// 15 minutes; a refresh token lasts 30 days, is replaced at every use and a
// reused refresh token ends the whole connection.
import {createHash,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {QueryableV2} from '../../../packages/shared/contracts.js';
import {readBodyBytes,readJsonObject,sendJson as send} from './http.js';
import {rateLimitExceeded} from './api-rate-limits.js';

export type McpScopeV2='read'|'read_write';
export const MCP_ACCESS_SECONDS_V2=900;
export const MCP_REFRESH_SECONDS_V2=30*24*3600;
export const MCP_SCOPE_OFFLINE='offline_access';
export const MCP_CONNECTION_REQUESTS_PER_MINUTE_V2=300;
const MCP_REGISTRATIONS_PER_HOUR_V2=200;
const MCP_ACTIVITY_SHOWN_V2=20;

type TxClientV2=QueryableV2&{release():void};
type TxPoolV2=QueryableV2&{connect():Promise<TxClientV2>};
type SessionUserV2=(req:IncomingMessage)=>Promise<{id:number|string}|null>;
type OutcomeV2={status:number;data:unknown;commit:boolean};
type ClientRowV2={client_id:string;client_name:string;redirect_uris:unknown;token_endpoint_auth_method:string;secret_hash:string|null};
type AuthRequestV2={clientId:string;clientName:string;redirectUri:string;state:string|undefined;codeChallenge:string;resource:string;requestedScope:string|undefined;maxScope:McpScopeV2};
type InvalidAuthV2={status:number;error:string;description:string;redirectUri?:string;state?:string};

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const codePattern=/^[A-Za-z0-9_-]{43}$/;
const verifierPattern=/^[A-Za-z0-9._~-]{43,128}$/;
const clientIdPattern=/^mcp_c_[A-Za-z0-9_-]{43}$/;
const secretPattern=/^mcp_s_[A-Za-z0-9_-]{43}$/;
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const iso=(value:unknown)=>value instanceof Date?value.toISOString():String(value);
const outcome=(status:number,data:unknown,commit=true):OutcomeV2=>({status,data,commit});
const ACCOUNT_ALLOWED='NOT EXISTS (SELECT 1 FROM v2_beta_revocations r WHERE r.user_id=u.id)';

/** Base public URL of the API/MCP server (no trailing slash). MCP_PUBLIC_URL wins; otherwise the request host. */
export function mcpIssuerV2(req:{headers:IncomingMessage['headers'];socket?:object|null}):string{
 const configured=(process.env.MCP_PUBLIC_URL||'').trim();
 if(configured){
  try{
   const url=new URL(configured);
   if((url.protocol==='https:'||url.protocol==='http:')&&!url.username&&!url.password&&!url.search&&!url.hash){
    const base=url.origin+(url.pathname==='/'?'':url.pathname.replace(/\/+$/,''));
    return base;
   }
  }catch{}
 }
 const rawHost=req.headers['x-forwarded-host']||req.headers.host;
 const host=(Array.isArray(rawHost)?rawHost[0]:rawHost||'').split(',')[0].trim();
 const safeHost=host&&/^[A-Za-z0-9.\-:\[\]]+$/.test(host)?host:'localhost';
 const forwarded=String(req.headers['x-forwarded-proto']||'').split(',')[0].trim().toLowerCase();
 const encrypted=!!req.socket&&(req.socket as {encrypted?:unknown}).encrypted===true;
 const proto=forwarded==='https'||forwarded==='http'?forwarded:(encrypted?'https':'http');
 return proto+'://'+safeHost;
}

export const mcpResourceV2=(issuer:string)=>issuer.replace(/\/+$/,'')+'/mcp';
/** A client may send the resource with or without a trailing slash. */
const sameResource=(value:string,expected:string)=>value.replace(/\/+$/,'')===expected;

/** The resource metadata URL uses the issuer of this request, not a fallback host. */
export function mcpBearerChallengeForIssuerV2(issuer:string,invalid=false):string{
 const metadata=issuer.replace(/\/+$/,'')+'/.well-known/oauth-protected-resource';
 return invalid?`Bearer error="invalid_token", resource_metadata="${metadata}"`:`Bearer resource_metadata="${metadata}"`;
}

export function protectedResourceMetadataV2(issuer:string){
 const base=issuer.replace(/\/+$/,'');
 return {
  resource:mcpResourceV2(base),
  authorization_servers:[base],
  bearer_methods_supported:['header'],
  scopes_supported:['read','read_write',MCP_SCOPE_OFFLINE],
  resource_name:'1CE'
 };
}

export function authorizationServerMetadataV2(issuer:string){
 const base=issuer.replace(/\/+$/,'');
 return {
  issuer:base,
  authorization_endpoint:base+'/oauth/authorize',
  token_endpoint:base+'/oauth/token',
  registration_endpoint:base+'/register',
  revocation_endpoint:base+'/oauth/revoke',
  scopes_supported:['read','read_write',MCP_SCOPE_OFFLINE],
  response_types_supported:['code'],
  grant_types_supported:['authorization_code','refresh_token'],
  token_endpoint_auth_methods_supported:['none','client_secret_post','client_secret_basic'],
  revocation_endpoint_auth_methods_supported:['none','client_secret_post','client_secret_basic'],
  code_challenge_methods_supported:['S256']
 };
}

/** Requested scope can only narrow the choice: read-only asks for read; absent/unknown asks for both. */
export function mcpRequestedScopeV2(raw:unknown):McpScopeV2{
 if(typeof raw!=='string'||!raw.trim())return 'read_write';
 const scopes=raw.toLowerCase().split(/\s+/).filter(Boolean);
 const write=['read_write','write','organize'];
 const read=['read'];
 if(scopes.some(scope=>write.includes(scope)))return 'read_write';
 if(scopes.some(scope=>read.includes(scope)))return 'read';
 return 'read_write';
}

// Meta names no callback in its connector guide. Muse is reported to register the
// first address, which redirects to the second one (T215, seen on 2026-12-28).
const MUSE_CALLBACKS=['https://agent.meta.ai/api/hatch/oauth/callback','https://muse.ai/api/hatch/oauth/callback'];
/** Only the official Claude/ChatGPT/Muse callbacks and loopback /callback URIs are accepted. */
export function mcpRedirectAllowedV2(value:unknown):value is string{
 if(typeof value!=='string'||value.length>2048||value!==value.trim()||/[\u0000-\u001f\u007f\s]/.test(value))return false;
 if(value==='https://claude.ai/api/mcp/auth_callback'||value==='https://claude.com/api/mcp/auth_callback'||value==='https://chatgpt.com/connector_platform_oauth_redirect'||MUSE_CALLBACKS.includes(value))return true;
 if(/^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{1,128}$/.test(value))return true;
 const loopback=/^http:\/\/(127\.0\.0\.1|localhost):(\d{1,5})\/callback$/.exec(value);
 if(!loopback)return false;
 const port=Number(loopback[2]);
 try{const url=new URL(value);return url.hostname===loopback[1]&&url.pathname==='/callback'&&port>=1&&port<=65535;}catch{return false;}
}

export function mcpRedirectDisplayV2(redirectUri:string):{host:string;label:string}{
 try{
  const url=new URL(redirectUri);
  if(url.hostname==='claude.ai'||url.hostname==='claude.com')return {host:url.hostname,label:'Claude'};
  if(url.hostname==='chatgpt.com')return {host:'chatgpt.com',label:'ChatGPT'};
  if(MUSE_CALLBACKS.includes(redirectUri))return {host:url.hostname,label:'Muse'};
  return {host:url.host,label:url.host};
 }catch{return {host:'unknown',label:'Unknown app'};}
}

const sha256Base64=(value:string)=>createHash('sha256').update(value).digest('base64url');
function verifierMatches(challenge:string,verifier:string):boolean{
 const expected=Buffer.from(challenge),actual=Buffer.from(sha256Base64(verifier));
 return expected.length===actual.length&&timingSafeEqual(expected,actual);
}
function secretMatches(stored:string|null,provided:string):boolean{
 if(!stored)return false;
 const a=Buffer.from(stored),b=Buffer.from(hash(provided));
 return a.length===b.length&&timingSafeEqual(a,b);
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

function oauthError(res:ServerResponse,status:number,error:string,description?:string,headers:Record<string,string>={}){
 send(res,status,description?{error,error_description:description}:{error},{...headers,'Cache-Control':'no-store'});
}
function postErrorHeaders(extra:Record<string,string>={}){return {'Cache-Control':'no-store','Pragma':'no-cache',...extra};}

function paramOf(source:Record<string,unknown>,key:string):string|undefined{
 const value=source[key];
 return typeof value==='string'?value:undefined;
}
function searchRecord(url:string):Record<string,string>{
 const out:Record<string,string>={};
 for(const [key,value] of new URL(url,'http://localhost').searchParams)if(!(key in out))out[key]=value;
 return out;
}

async function readOAuthBody(req:IncomingMessage):Promise<Record<string,unknown>|null>{
 const type=(req.headers['content-type']||'').split(';')[0].trim().toLowerCase();
 if(type==='application/x-www-form-urlencoded'){
  const raw=await readBodyBytes(req,16384);
  if(raw===null)return null;
  const params=new URLSearchParams(raw.toString('utf8'));
  const out:Record<string,string>={};
  for(const [key,value] of params)if(!(key in out))out[key]=value;
  return out;
 }
 if(type==='application/json'){
  return await readJsonObject(req,16384);
 }
 return null;
}

/** Validate an OAuth authorization request against a registered client. */
async function validateAuthorize(pool:QueryableV2,input:Record<string,unknown>,issuer:string):Promise<{ok:true;request:AuthRequestV2}|{ok:false;invalid:InvalidAuthV2}>{
 const clientId=paramOf(input,'client_id');
 if(!clientId||!clientIdPattern.test(clientId))return {ok:false,invalid:{status:400,error:'invalid_request',description:'Missing or invalid client_id.'}};
 const found=await pool.query('SELECT client_id,client_name,redirect_uris,token_endpoint_auth_method,secret_hash FROM account_mcp_clients WHERE client_id=$1',[clientId]);
 const client=found.rows[0] as ClientRowV2|undefined;
 if(!client)return {ok:false,invalid:{status:400,error:'invalid_client',description:'Unknown client_id.'}};
 const redirectUri=paramOf(input,'redirect_uri');
 const allowedRedirects=Array.isArray(client.redirect_uris)?client.redirect_uris.map(String):[];
 if(!redirectUri||!allowedRedirects.includes(redirectUri)||!mcpRedirectAllowedV2(redirectUri))
  return {ok:false,invalid:{status:400,error:'invalid_request',description:'Invalid redirect_uri.'}};
 const rawState=input.state;
 if(rawState!==undefined&&rawState!==null&&(typeof rawState!=='string'||rawState.length>512||/[\u0000-\u001f\u007f]/.test(rawState)))
  return {ok:false,invalid:{status:400,error:'invalid_request',description:'Invalid state.'}};
 const state=typeof rawState==='string'?rawState:undefined;
 const redirectError=(error:string,description:string):{ok:false;invalid:InvalidAuthV2}=>({ok:false,invalid:{status:400,error,description,redirectUri,state}});
 if(paramOf(input,'response_type')!=='code')return redirectError('unsupported_response_type','response_type must be code.');
 const challenge=paramOf(input,'code_challenge'),method=paramOf(input,'code_challenge_method');
 if(!challenge||!codePattern.test(challenge)||method!=='S256')return redirectError('invalid_request','PKCE with S256 is required.');
 const expectedResource=mcpResourceV2(issuer);
 const rawResource=input.resource;
 if(rawResource!==undefined&&rawResource!==null&&rawResource!==''&&(typeof rawResource!=='string'||!sameResource(rawResource,expectedResource)))
  return redirectError('invalid_target',`resource must be ${expectedResource}.`);
 const rawScope=paramOf(input,'scope');
 if(rawScope!==undefined&&rawScope.length>512)return redirectError('invalid_scope','scope is too long.');
 const maxScope=mcpRequestedScopeV2(rawScope);
 return {ok:true,request:{clientId:client.client_id,clientName:client.client_name,redirectUri,state,codeChallenge:challenge,resource:expectedResource,requestedScope:rawScope,maxScope}};
}

function appendRedirect(redirectUri:string,values:Record<string,string|undefined>):string{
 const url=new URL(redirectUri);
 for(const [key,value] of Object.entries(values))if(value!==undefined)url.searchParams.set(key,value);
 return url.toString();
}

function redirect(res:ServerResponse,location:string){
 res.writeHead(302,{'Location':location,'Cache-Control':'no-store'});
 res.end();
}

async function accountAllowedUrl(pool:QueryableV2,userId:number|string){
 return pool.query(`SELECT u.id,u.email,u.name FROM account_users u WHERE u.id=$1 AND ${ACCOUNT_ALLOWED}`,[userId]);
}

function clientAuthParams(req:IncomingMessage,data:Record<string,unknown>){
 const header=req.headers.authorization;
 let basic:{id:string;secret:string}|null|'invalid'=null;
 if(header!==undefined){
  const match=/^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header);
  if(!match)basic='invalid';
  else{
   try{
    const decoded=Buffer.from(match[1],'base64').toString('utf8'),at=decoded.indexOf(':');
    if(at<0)basic='invalid';
    else basic={id:decodeURIComponent(decoded.slice(0,at).replace(/\+/g,' ')),secret:decodeURIComponent(decoded.slice(at+1).replace(/\+/g,' '))};
   }catch{basic='invalid';}
  }
 }
 const bodyId=paramOf(data,'client_id'),bodySecret=paramOf(data,'client_secret');
 if(basic==='invalid')return {invalid:true as const};
 if(basic&&bodyId&&basic.id!==bodyId)return {invalid:true as const};
 const clientId=basic?basic.id:bodyId;
 const secret=basic?basic.secret:bodySecret;
 return {invalid:false as const,clientId,secret,basic:!!basic};
}

async function authenticateClient(req:IncomingMessage,data:Record<string,unknown>,pool:QueryableV2):Promise<{ok:true;client:ClientRowV2}|{ok:false}>{
 const auth=clientAuthParams(req,data);
 if(auth.invalid||!auth.clientId||!clientIdPattern.test(auth.clientId))return {ok:false};
 const found=await pool.query('SELECT client_id,client_name,redirect_uris,token_endpoint_auth_method,secret_hash FROM account_mcp_clients WHERE client_id=$1',[auth.clientId]);
 const client=found.rows[0] as ClientRowV2|undefined;
 if(!client)return {ok:false};
 const method=client.token_endpoint_auth_method;
 if(method==='client_secret_post'){
  if(auth.basic||typeof auth.secret!=='string'||!secretMatches(client.secret_hash,auth.secret))return {ok:false};
 }else if(method==='client_secret_basic'){
  if(!auth.basic||typeof auth.secret!=='string'||!secretMatches(client.secret_hash,auth.secret))return {ok:false};
 }else if(method!=='none')return {ok:false};
 return {ok:true,client};
}

async function registerClient(req:IncomingMessage,res:ServerResponse,pool:QueryableV2){
 const data=await readJsonObject(req,16384);
 if(!data){oauthError(res,400,'invalid_client_metadata','Expected a JSON object.');return;}
 const redirects=data.redirect_uris;
 if(!Array.isArray(redirects)||redirects.length<1||redirects.length>10||!redirects.every(mcpRedirectAllowedV2)||new Set(redirects).size!==redirects.length){
  oauthError(res,400,'invalid_redirect_uri','Register an official Claude/ChatGPT/Muse callback or a localhost/127.0.0.1 callback.');return;
 }
 const rawName=data.client_name;
 let clientName='MCP client';
 if(rawName!==undefined&&rawName!==null){
  if(typeof rawName!=='string'){oauthError(res,400,'invalid_client_metadata','Invalid client_name.');return;}
  const cleaned=rawName.replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim();
  if(!cleaned){oauthError(res,400,'invalid_client_metadata','Invalid client_name.');return;}
  clientName=cleaned.slice(0,120);
 }
 const authMethod=data.token_endpoint_auth_method??'none';
 if(authMethod!=='none'&&authMethod!=='client_secret_post'&&authMethod!=='client_secret_basic'){
  oauthError(res,400,'invalid_client_metadata','Unsupported token_endpoint_auth_method.');return;
 }
 const grantTypes=data.grant_types;
 if(grantTypes!==undefined&&(!Array.isArray(grantTypes)||!grantTypes.includes('authorization_code')||grantTypes.some(value=>value!=='authorization_code'&&value!=='refresh_token'))){
  oauthError(res,400,'invalid_client_metadata','Only authorization_code and refresh_token are supported.');return;
 }
 const responseTypes=data.response_types;
 if(responseTypes!==undefined&&(!Array.isArray(responseTypes)||responseTypes.length!==1||responseTypes[0]!=='code')){
  oauthError(res,400,'invalid_client_metadata','Only response_type code is supported.');return;
 }
 const clientId='mcp_c_'+randomBytes(32).toString('base64url');
 let clientSecret:string|null=null;
 if(authMethod!=='none')clientSecret='mcp_s_'+randomBytes(32).toString('base64url');
 if(clientSecret!==null&&!secretPattern.test(clientSecret))throw Error('Invalid generated secret');
 try{
  await pool.query(`INSERT INTO account_mcp_clients(client_id,client_name,redirect_uris,token_endpoint_auth_method,secret_hash,grant_types,scope)
   VALUES($1,$2,$3::jsonb,$4,$5,$6::jsonb,$7)`,[clientId,clientName,JSON.stringify(redirects),authMethod,clientSecret?hash(clientSecret):null,
   JSON.stringify(['authorization_code','refresh_token']),mcpRequestedScopeV2(data.scope)]);
 }catch(error){throw error;}
 const body:Record<string,unknown>={client_id:clientId,client_id_issued_at:Math.floor(Date.now()/1000),client_name:clientName,
  redirect_uris:redirects,grant_types:['authorization_code','refresh_token'],response_types:['code'],
  token_endpoint_auth_method:authMethod,scope:'read read_write offline_access'};
 if(authMethod!=='none'){
  body.client_secret=clientSecret;body.client_secret_expires_at=0;
 }
 send(res,201,body);
}

function tokenResponse(scope:McpScopeV2,accessToken:string,refreshToken:string){
 return {
  access_token:accessToken,token_type:'Bearer',expires_in:MCP_ACCESS_SECONDS_V2,
  refresh_token:refreshToken,refresh_expires_in:MCP_REFRESH_SECONDS_V2,
  scope:`${scope} ${MCP_SCOPE_OFFLINE}`
 };
}

async function issueTokens(db:QueryableV2,connectionId:string,scope:McpScopeV2){
 const accessToken='mcp_a_'+randomBytes(32).toString('base64url');
 const refreshToken='mcp_r_'+randomBytes(32).toString('base64url');
 await db.query("INSERT INTO account_mcp_access_tokens(token_hash,connection_id,expires_at) VALUES($1,$2,now()+interval '900 seconds')",[hash(accessToken),connectionId]);
 await db.query("INSERT INTO account_mcp_refresh_tokens(token_hash,connection_id,expires_at) VALUES($1,$2,now()+interval '30 days')",[hash(refreshToken),connectionId]);
 return tokenResponse(scope,accessToken,refreshToken);
}

async function tokenExchange(req:IncomingMessage,res:ServerResponse,pool:QueryableV2){
 const data=await readOAuthBody(req);
 if(!data){oauthError(res,400,'invalid_request','Expected a form or JSON token request.');return;}
 const auth=await authenticateClient(req,data,pool);
 if(!auth.ok){oauthError(res,401,'invalid_client','Client authentication failed.',{'WWW-Authenticate':'Basic realm="1CE"'});return;}
 const client=auth.client;
 const grantType=paramOf(data,'grant_type');
 if(grantType==='authorization_code'){
  const code=paramOf(data,'code'),redirectUri=paramOf(data,'redirect_uri'),verifier=paramOf(data,'code_verifier');
  if(!code||!codePattern.test(code)||!redirectUri||!verifier||!verifierPattern.test(verifier)){
   oauthError(res,400,'invalid_grant','Invalid authorization code or verifier.',postErrorHeaders());return;
  }
  const issuerCurrent=mcpResourceV2(mcpIssuerV2(req));
  const suppliedResource=paramOf(data,'resource');
  if(suppliedResource!==undefined&&suppliedResource!==''&&!sameResource(suppliedResource,issuerCurrent)){
   oauthError(res,400,'invalid_target',`resource must be ${issuerCurrent}.`,postErrorHeaders());return;
  }
  const out=await transaction(pool as TxPoolV2,async db=>{
   const found=await db.query(`SELECT c.client_id,c.user_id,c.redirect_uri,c.scope,c.share,c.code_challenge,c.resource,
    (c.consumed_at IS NOT NULL) AS consumed,(c.expires_at>now()) AS live,
    (NOT EXISTS (SELECT 1 FROM v2_beta_revocations r WHERE r.user_id=c.user_id)) AS allowed
    FROM account_mcp_authorization_codes c WHERE c.code_hash=$1 FOR UPDATE`,[hash(code)]);
   const row=found.rows[0];
   if(!row||row.client_id!==client.client_id||row.consumed===true||row.live!==true||row.allowed!==true||
    row.redirect_uri!==redirectUri||!verifierMatches(String(row.code_challenge),verifier)||row.resource!==issuerCurrent){
    return outcome(400,{error:'invalid_grant',error_description:'Invalid or expired authorization code.'},false);
   }
   const scope=row.scope==='read_write'?'read_write':'read',share=row.share===true;
   await db.query('UPDATE account_mcp_authorization_codes SET consumed_at=now() WHERE code_hash=$1',[hash(code)]);
   const connectionId=randomUUID();
   await db.query('INSERT INTO account_mcp_connections(id,user_id,client_id,app_name,scope,share) VALUES($1,$2,$3,$4,$5,$6)',
    [connectionId,row.user_id,client.client_id,client.client_name,scope,share]);
   await logConnectionActivity(db,Number(row.user_id),connectionId,client.client_name,'connect',
    scope==='read_write'?'Connected with Read and organize'+(share?', and Share and download':''):'Connected with Read only');
   const tokens=await issueTokens(db,connectionId,scope);
   return outcome(200,tokens,true);
  });
  if(out.status>=400)oauthError(res,out.status,String((out.data as Record<string,unknown>).error),String((out.data as Record<string,unknown>).error_description||''),postErrorHeaders());
  else send(res,out.status,out.data,postErrorHeaders());
  return;
 }
 if(grantType==='refresh_token'){
  const refreshToken=paramOf(data,'refresh_token');
  if(!refreshToken||!codePattern.test(refreshToken.replace(/^mcp_r_/,''))||!refreshToken.startsWith('mcp_r_')){
   oauthError(res,400,'invalid_grant','Invalid refresh token.',postErrorHeaders());return;
  }
  const out=await transaction(pool as TxPoolV2,async db=>{
   const found=await db.query(`SELECT t.connection_id,(t.consumed_at IS NOT NULL) AS spent,(t.expires_at>now()) AS live,
     c.client_id,c.scope,c.revoked_at,(c.revoked_at IS NULL AND NOT EXISTS (SELECT 1 FROM v2_beta_revocations r WHERE r.user_id=c.user_id)) AS allowed
     FROM account_mcp_refresh_tokens t JOIN account_mcp_connections c ON c.id=t.connection_id
     WHERE t.token_hash=$1 FOR UPDATE OF t,c`,[hash(refreshToken)]);
   const row=found.rows[0];
   if(!row||row.client_id!==client.client_id)return outcome(400,{error:'invalid_grant',error_description:'Invalid refresh token.'},false);
   if(row.spent===true){
    // Reusing an already rotated refresh token ends the connection immediately.
    await db.query('UPDATE account_mcp_connections SET revoked_at=COALESCE(revoked_at,now()) WHERE id=$1',[row.connection_id]);
    return outcome(400,{error:'invalid_grant',error_description:'Refresh token was already used; this connection was disconnected.'},true);
   }
   if(row.live!==true||row.revoked_at!==null||row.allowed!==true)
    return outcome(400,{error:'invalid_grant',error_description:'Refresh token is expired or revoked.'},false);
   const scope=row.scope==='read_write'?'read_write':'read';
   const tokens=await issueTokens(db,String(row.connection_id),scope);
   await db.query('UPDATE account_mcp_refresh_tokens SET consumed_at=now(),replaced_by_hash=$2 WHERE token_hash=$1',
    [hash(refreshToken),hash(tokens.refresh_token)]);
   await db.query('UPDATE account_mcp_connections SET last_used_at=now() WHERE id=$1',[row.connection_id]);
   await db.query("DELETE FROM account_mcp_access_tokens WHERE connection_id=$1 AND expires_at<=now()",[row.connection_id]);
   await db.query("DELETE FROM account_mcp_refresh_tokens WHERE connection_id=$1 AND expires_at<=now()",[row.connection_id]);
   return outcome(200,tokens,true);
  });
  if(out.status>=400)oauthError(res,out.status,String((out.data as Record<string,unknown>).error),String((out.data as Record<string,unknown>).error_description||''),postErrorHeaders());
  else send(res,out.status,out.data,postErrorHeaders());
  return;
 }
 oauthError(res,400,'unsupported_grant_type','Only authorization_code and refresh_token are supported.');
}

async function revoke(req:IncomingMessage,res:ServerResponse,pool:QueryableV2){
 const data=await readOAuthBody(req);
 if(!data){oauthError(res,400,'invalid_request','Expected a form or JSON revoke request.');return;}
 const token=paramOf(data,'token');
 if(!token){oauthError(res,400,'invalid_request','Missing token.');return;}
 let clientId:string|undefined=paramOf(data,'client_id');
 if(req.headers.authorization){
  const auth=clientAuthParams(req,data);
  if(auth.invalid){oauthError(res,401,'invalid_client','Client authentication failed.',{'WWW-Authenticate':'Basic realm="1CE"'});return;}
  if(auth.clientId&&clientIdPattern.test(auth.clientId)){
   const found=await pool.query('SELECT client_id,client_name,redirect_uris,token_endpoint_auth_method,secret_hash FROM account_mcp_clients WHERE client_id=$1',[auth.clientId]);
   const client=found.rows[0] as ClientRowV2|undefined;
   if(!client)return void oauthError(res,401,'invalid_client','Client authentication failed.');
   if(client.token_endpoint_auth_method==='client_secret_basic'&&(!auth.basic||!auth.secret||!secretMatches(client.secret_hash,auth.secret)))
    return void oauthError(res,401,'invalid_client','Client authentication failed.',{'WWW-Authenticate':'Basic realm="1CE"'});
   clientId=client.client_id;
  }
 }
 const tokenHash=/^mcp_[ar]_[A-Za-z0-9_-]{43}$/.test(token)?hash(token):null;
 if(tokenHash&&clientId&&clientIdPattern.test(clientId)){
  await pool.query(`WITH ids AS (
    SELECT connection_id FROM account_mcp_access_tokens WHERE token_hash=$1
    UNION ALL SELECT connection_id FROM account_mcp_refresh_tokens WHERE token_hash=$1
   ) UPDATE account_mcp_connections c SET revoked_at=COALESCE(c.revoked_at,now()) FROM ids
   WHERE c.id=ids.connection_id AND c.client_id=$2`,[tokenHash,clientId]);
 }else if(tokenHash&&!clientId){
  await pool.query(`WITH ids AS (
    SELECT connection_id FROM account_mcp_access_tokens WHERE token_hash=$1
    UNION ALL SELECT connection_id FROM account_mcp_refresh_tokens WHERE token_hash=$1
   ) UPDATE account_mcp_connections c SET revoked_at=COALESCE(c.revoked_at,now()) FROM ids WHERE c.id=ids.connection_id`,[tokenHash]);
 }
 send(res,200,{ok:true},postErrorHeaders());
}

async function logConnectionActivity(db:QueryableV2,userId:number|string,connectionId:string,appName:string,tool:'connect'|'disconnect'|'permission',summary:string){
 await db.query('INSERT INTO account_mcp_activity(user_id,connection_id,app_name,tool,summary,item_count) VALUES($1,$2,$3,$4,$5,0)',
  [Number(userId),connectionId,appName,tool,summary]);
}

const connectionView=(row:Record<string,unknown>)=>({
 id:String(row.id),appName:String(row.app_name),scope:row.scope==='read_write'?'read_write':'read',share:row.share===true,
 createdAt:iso(row.created_at),lastUsedAt:iso(row.last_used_at)
});

async function settingsConnections(req:IncomingMessage,res:ServerResponse,pathname:string,match:RegExpExecArray,pool:QueryableV2,webOrigin:string,sessionUser:SessionUserV2){
 if(req.headers.authorization){send(res,403,{error:'Connected apps are managed in the 1CE app.'});return;}
 if(req.headers.origin&&req.headers.origin!==webOrigin){send(res,403,{error:'Origin not allowed'});return;}
 const user=await sessionUser(req);
 if(!user){send(res,401,{error:'Not authenticated'});return;}
 const owner=Number(user.id),id=match[1];
 if(id===undefined&&req.method==='GET'){
  const rows=await pool.query(`SELECT c.id,c.app_name,c.scope,c.share,c.created_at,c.last_used_at
   FROM account_mcp_connections c JOIN account_users u ON u.id=c.user_id
   WHERE c.user_id=$1 AND c.revoked_at IS NULL AND ${ACCOUNT_ALLOWED}
   ORDER BY c.created_at DESC,c.id`,[owner]);
  const activity=await pool.query(`SELECT a.id,a.app_name,a.tool,a.summary,a.item_count,a.created_at
   FROM account_mcp_activity a WHERE a.user_id=$1 ORDER BY a.created_at DESC,a.id DESC LIMIT $2`,[owner,MCP_ACTIVITY_SHOWN_V2]);
  send(res,200,{
   // The address to paste in Claude or ChatGPT: it must match the issuer (MCP_PUBLIC_URL when set).
   serverUrl:mcpResourceV2(mcpIssuerV2(req)),
   connections:rows.rows.map(connectionView),
   activity:activity.rows.map(row=>({
    id:String(row.id),appName:String(row.app_name),tool:String(row.tool),summary:String(row.summary),
    itemCount:Number(row.item_count)||0,createdAt:iso(row.created_at)
   }))
  });return;
 }
 if(id!==undefined&&req.method==='PATCH'){
  if(!uuid.test(id)){send(res,404,{error:'Connection not found'});return;}
  const data=await readJsonObject(req,1024);
  if(typeof data?.share!=='boolean'){send(res,400,{error:'Turn Share and download on or off.'});return;}
  const found=(await pool.query('SELECT scope FROM account_mcp_connections WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL',[id.toLowerCase(),owner])).rows[0];
  if(!found){send(res,404,{error:'Connection not found'});return;}
  if(found.scope!=='read_write'){send(res,409,{error:'This app is connected as Read only. Connect it again with Read and organize to use Share and download.'});return;}
  const changed=(await pool.query(`WITH old AS (SELECT id,share FROM account_mcp_connections WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL FOR UPDATE)
   UPDATE account_mcp_connections c SET share=$3 FROM old WHERE c.id=old.id
   RETURNING c.id,c.app_name,c.scope,c.share,c.created_at,c.last_used_at,old.share AS before`,[id.toLowerCase(),owner,data.share])).rows[0];
  if(!changed){send(res,404,{error:'Connection not found'});return;}
  if(changed.before!==changed.share)
   await logConnectionActivity(pool,owner,String(changed.id),String(changed.app_name),'permission',changed.share?'Turned on Share and download':'Turned off Share and download');
  send(res,200,{ok:true,connection:connectionView(changed)});return;
 }
 if(id!==undefined&&req.method==='DELETE'){
  if(!uuid.test(id)){send(res,404,{error:'Connection not found'});return;}
  const revoked=await pool.query('UPDATE account_mcp_connections SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING id,app_name',[id.toLowerCase(),owner]);
  if(!revoked.rowCount){send(res,404,{error:'Connection not found'});return;}
  await logConnectionActivity(pool,owner,String(revoked.rows[0].id),String(revoked.rows[0].app_name),'disconnect','Disconnected in Settings');
  send(res,200,{ok:true});return;
 }
 send(res,405,{error:'Method not allowed'});
}

/** Handles discovery, registration, consent, token and Connected apps routes. */
export async function handleMcpOAuthV2(
 req:IncomingMessage,res:ServerResponse,pathname:string,pool:QueryableV2,webOrigin:string,sessionUser:SessionUserV2
):Promise<boolean>{
 const method=req.method||'GET';
 const issuer=mcpIssuerV2(req);
 if(pathname==='/.well-known/oauth-protected-resource'||pathname==='/.well-known/oauth-protected-resource/mcp'){
  if(method!=='GET'){send(res,405,{error:'Method not allowed'});return true;}
  send(res,200,protectedResourceMetadataV2(issuer));return true;
 }
 if(pathname==='/.well-known/oauth-authorization-server'||pathname==='/.well-known/openid-configuration'){
  if(method!=='GET'){send(res,405,{error:'Method not allowed'});return true;}
  send(res,200,authorizationServerMetadataV2(issuer));return true;
 }
 if(pathname==='/register'){
  if(method!=='POST'){send(res,405,{error:'Method not allowed'});return true;}
  // Registration is open by design (MCP clients register themselves); a global hourly cap stops floods.
  if(await rateLimitExceeded(pool,'mcp-register','all',MCP_REGISTRATIONS_PER_HOUR_V2,60)){
   oauthError(res,429,'temporarily_unavailable','Too many registrations. Try again later.',{'Retry-After':'3600'});return true;
  }
  await registerClient(req,res,pool);return true;
 }
 if(pathname==='/oauth/authorize'){
  if(method!=='GET'){send(res,405,{error:'Method not allowed'});return true;}
  const input=searchRecord(req.url||'/');
  const checked=await validateAuthorize(pool,input,issuer);
  if(!checked.ok){
   const invalid=checked.invalid;
   if(invalid.redirectUri)redirect(res,appendRedirect(invalid.redirectUri,{error:invalid.error,error_description:invalid.description,state:invalid.state}));
   else oauthError(res,invalid.status,invalid.error,invalid.description);
   return true;
  }
  const value=checked.request;
  const target=new URL(webOrigin.replace(/\/+$/,'')+'/app/mcp-authorize');
  target.searchParams.set('client_id',value.clientId);
  target.searchParams.set('redirect_uri',value.redirectUri);
  target.searchParams.set('response_type','code');
  target.searchParams.set('code_challenge',value.codeChallenge);
  target.searchParams.set('code_challenge_method','S256');
  if(value.state!==undefined)target.searchParams.set('state',value.state);
  if(value.requestedScope!==undefined)target.searchParams.set('scope',value.requestedScope);
  target.searchParams.set('resource',value.resource);
  redirect(res,target.toString());return true;
 }
 if(pathname==='/oauth/authorize/context'){
  if(method!=='GET'){send(res,405,{error:'Method not allowed'});return true;}
  if(req.headers.authorization){send(res,403,{error:'Connectors are managed in the 1CE app.'});return true;}
  const input=searchRecord(req.url||'/');
  const checked=await validateAuthorize(pool,input,issuer);
  if(!checked.ok){const invalid=checked.invalid;oauthError(res,invalid.status,invalid.error,invalid.description);return true;}
  const user=await sessionUser(req);
  if(!user){oauthError(res,401,'login_required','Sign in to 1CE to continue.');return true;}
  const account=(await accountAllowedUrl(pool,user.id)).rows[0];
  if(!account){oauthError(res,403,'access_denied','This account cannot use 1CE connectors.');return true;}
  const value=checked.request,display=mcpRedirectDisplayV2(value.redirectUri);
  send(res,200,{
   client:{name:value.clientName,redirectHost:display.host,redirectLabel:display.label},
   account:{id:Number(account.id),email:String(account.email||''),name:account.name??null},
   scope:{requested:value.requestedScope??null,max:value.maxScope,options:value.maxScope==='read_write'?['read','read_write']:['read']},
   share:{available:value.maxScope==='read_write'},
   resource:value.resource
  });return true;
 }
 if(pathname==='/oauth/authorize/decision'){
  if(method!=='POST'){send(res,405,{error:'Method not allowed'});return true;}
  if(req.headers.authorization){send(res,403,{error:'Connectors are managed in the 1CE app.'});return true;}
  if(req.headers.origin!==webOrigin){oauthError(res,403,'invalid_request','Origin not allowed.');return true;}
  const data=await readJsonObject(req,16384);
  if(!data){oauthError(res,400,'invalid_request','Expected a JSON consent decision.');return true;}
  const input:Record<string,unknown>={...data,response_type:data.response_type??'code'};
  const checked=await validateAuthorize(pool,input,issuer);
  if(!checked.ok){const invalid=checked.invalid;oauthError(res,invalid.status,invalid.error,invalid.description);return true;}
  const value=checked.request;
  const decision=paramOf(data,'decision');
  // Cancel grants nothing and only returns the app's registered callback, so it works signed out too.
  if(decision==='deny'){
   send(res,200,{redirect:appendRedirect(value.redirectUri,{error:'access_denied',state:value.state})});return true;
  }
  if(decision!=='approve'){oauthError(res,400,'invalid_request','decision must be approve or deny.');return true;}
  const user=await sessionUser(req);
  if(!user){oauthError(res,401,'login_required','Sign in to 1CE to continue.');return true;}
  const account=(await accountAllowedUrl(pool,user.id)).rows[0];
  if(!account){oauthError(res,403,'access_denied','This account cannot use 1CE connectors.');return true;}
  // `scope` stays the app's OAuth request; `grant` is the permission the person picked.
  const picked=paramOf(data,'grant');
  if(picked!=='read'&&picked!=='read_write'){oauthError(res,400,'invalid_scope','Choose Read only or Read and organize.');return true;}
  if(value.maxScope==='read'&&picked==='read_write'){
   oauthError(res,400,'invalid_scope','This app only requested read access.');return true;
  }
  const granted:McpScopeV2=picked==='read_write'?'read_write':'read';
  // Its own choice, and only a clear yes counts: a consent page that does not send it gives nothing.
  if(data.share!==undefined&&typeof data.share!=='boolean'){oauthError(res,400,'invalid_request','share must be true or false.');return true;}
  const share=data.share===true;
  if(share&&granted!=='read_write'){oauthError(res,400,'invalid_scope','Share and download needs Read and organize.');return true;}
  const codeValue=randomBytes(32).toString('base64url');
  if(!codePattern.test(codeValue))throw Error('Invalid generated authorization code');
  await pool.query("DELETE FROM account_mcp_authorization_codes WHERE user_id=$1 AND (consumed_at IS NOT NULL OR expires_at<=now())",[Number(user.id)]);
  await pool.query(`INSERT INTO account_mcp_authorization_codes(code_hash,client_id,user_id,redirect_uri,scope,code_challenge,resource,share,expires_at)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,now()+interval '2 minutes')`,
   [hash(codeValue),value.clientId,Number(user.id),value.redirectUri,granted,value.codeChallenge,value.resource,share]);
  send(res,200,{redirect:appendRedirect(value.redirectUri,{code:codeValue,state:value.state})});return true;
 }
 if(pathname==='/oauth/token'){
  if(method!=='POST'){oauthError(res,405,'invalid_request','Method not allowed.');return true;}
  await tokenExchange(req,res,pool);return true;
 }
 if(pathname==='/oauth/revoke'){
  if(method!=='POST'){oauthError(res,405,'invalid_request','Method not allowed.');return true;}
  await revoke(req,res,pool);return true;
 }
 const settings=/^\/api\/account\/mcp-connections(?:\/([^/]+))?$/.exec(pathname);
 if(settings){
  await settingsConnections(req,res,pathname,settings,pool as TxPoolV2,webOrigin,sessionUser);return true;
 }
 return false;
}

/** Resolve a live MCP access token; marks the connection used at most once a minute. */
export async function resolveMcpAccessV2(pool:QueryableV2,token:string):Promise<{connectionId:string;userId:number;scope:McpScopeV2;share:boolean;appName:string}|null>{
 if(!/^mcp_a_[A-Za-z0-9_-]{43}$/.test(token))return null;
 const result=await pool.query(`WITH found AS (
   SELECT t.connection_id,t.expires_at,c.user_id,c.scope,c.share,c.app_name,c.last_used_at,c.revoked_at,
    (NOT EXISTS (SELECT 1 FROM v2_beta_revocations r WHERE r.user_id=c.user_id)) AS allowed
   FROM account_mcp_access_tokens t
   JOIN account_mcp_connections c ON c.id=t.connection_id
   WHERE t.token_hash=$1
  ),live AS (
   SELECT * FROM found WHERE expires_at>now() AND revoked_at IS NULL AND allowed=true
  ),touched AS (
   UPDATE account_mcp_connections c SET last_used_at=now() FROM live
   WHERE c.id=live.connection_id AND live.last_used_at<now()-interval '1 minute'
  )
  SELECT connection_id,user_id,scope,share,app_name FROM live`,[hash(token)]);
 const row=result.rows[0];
 if(!row)return null;
 const userId=Number(row.user_id);
 if(!Number.isSafeInteger(userId)||userId<1)return null;
 return {connectionId:String(row.connection_id),userId,scope:row.scope==='read_write'?'read_write':'read',share:row.share===true,appName:String(row.app_name)};
}

/** Resolve any access or refresh token (used by /oauth/revoke tests and helpers). */
export async function resolveMcpRefreshV2(pool:QueryableV2,token:string):Promise<{connectionId:string;userId:number;clientId:string;scope:McpScopeV2;revoked:boolean;consumed:boolean;expired:boolean}|null>{
 if(!/^mcp_r_[A-Za-z0-9_-]{43}$/.test(token))return null;
 const result=await pool.query(`SELECT t.connection_id,t.consumed_at,t.expires_at,c.user_id,c.client_id,c.scope,c.revoked_at
  FROM account_mcp_refresh_tokens t JOIN account_mcp_connections c ON c.id=t.connection_id WHERE t.token_hash=$1`,[hash(token)]);
 const row=result.rows[0];
 if(!row)return null;
 return {connectionId:String(row.connection_id),userId:Number(row.user_id),clientId:String(row.client_id),
  scope:row.scope==='read_write'?'read_write':'read',revoked:row.revoked_at!==null,consumed:row.consumed_at!==null,
  expired:new Date(String(row.expires_at)).getTime()<=Date.now()};
}
